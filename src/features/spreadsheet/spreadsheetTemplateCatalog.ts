/**
 * Асинхронный каталог и классификатор файлов содержимого макетов 1С (`0 sync_fs`).
 *
 * @module spreadsheet/spreadsheetTemplateCatalog
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { objectDirectoryOf } from '../../shared/workspace/metadataPaths';
import type { TemplateMenuToken } from '../metadata/edtTemplateScaffold';

export type TemplateContentKind = 'spreadsheet' | 'dcs' | 'text' | 'binary';
export type { TemplateMenuToken };

const EXTENSION_ORDER: readonly string[] = [
	'.mxlx',
	'.dcs',
	'.dcsat',
	'.dcat',
	'.htmldoc',
	'.xml',
	'.txt',
	'.html',
	'.htm',
	'.grs',
	'.geo',
	'.mxl',
	'.bin',
	'.addin',
];

const BINARY_EXTS = new Set(['.mxl', '.bin', '.addin']);
const PROBE_SIZE_BYTES = 8192;

/** Каталог макета на диске (для общего макета — каталог самого объекта). */
export function templateFolderOf(
	objectFile: string,
	templateName?: string,
	relativeTemplateDir?: string
): string {
	const base = objectDirectoryOf(objectFile);
	if (relativeTemplateDir) {
		return path.join(base, relativeTemplateDir);
	}
	return templateName === undefined ? base : path.join(base, 'Templates', templateName);
}

/** Ищет файл содержимого макета: сначала `Ext/`, затем корень каталога макета. */
export async function findTemplateContent(
	objectFile: string,
	templateName?: string,
	relativeTemplateDir?: string
): Promise<string | undefined> {
	const dir = templateFolderOf(objectFile, templateName, relativeTemplateDir);
	return (await pickFirstTemplateFile(path.join(dir, 'Ext'))) ?? pickFirstTemplateFile(dir);
}

/** Определяет тип содержимого макета по расширению или началу XML. */
export async function classifyTemplateContent(filePath: string): Promise<TemplateContentKind> {
	const ext = path.extname(filePath).toLowerCase();
	if (ext === '.mxlx') {
		return 'spreadsheet';
	}
	if (ext === '.dcs') {
		return 'dcs';
	}
	if (BINARY_EXTS.has(ext)) {
		return 'binary';
	}
	if (ext !== '.xml') {
		return 'text';
	}
	const head = await readUtf8Prefix(filePath);
	return detectXmlContentKind(head);
}

/** Асинхронно вычисляет токен контекстного меню дерева метаданных для макета. */
export async function templateMenuTokenAsync(
	objectFile: string,
	templateName?: string,
	relativeTemplateDir?: string
): Promise<TemplateMenuToken | undefined> {
	try {
		const contentPath = await findTemplateContent(objectFile, templateName, relativeTemplateDir);
		if (!contentPath) {
			return undefined;
		}
		const kind = await classifyTemplateContent(contentPath);
		return mapContentToMenuToken(contentPath, kind);
	} catch {
		return undefined;
	}
}

/** Находит локализованный HTML-файл для макета `.htmldoc`. */
export async function resolveHtmldocHtmlFileAsync(
	templateDir: string,
	htmldocPath?: string
): Promise<string | undefined> {
	const descriptor = htmldocPath ?? path.join(templateDir, 'Template.htmldoc');
	const langs = await parseHtmldocLanguages(descriptor);

	for (const lang of langs) {
		const probes = [
			path.join(templateDir, `${lang}.html`),
			path.join(templateDir, 'Template', `${lang}.html`),
		];
		for (const candidate of probes) {
			if (await existsAsync(candidate)) {
				return candidate;
			}
		}
	}

	for (const dir of [templateDir, path.join(templateDir, 'Template')]) {
		try {
			const entries = await fs.readdir(dir, { withFileTypes: true });
			const html = entries.find((item) => item.isFile() && item.name.toLowerCase().endsWith('.html'));
			if (html) {
				return path.join(dir, html.name);
			}
		} catch {
			// Каталог не существует
		}
	}
	return undefined;
}

function mapContentToMenuToken(filePath: string, kind: TemplateContentKind): TemplateMenuToken | undefined {
	if (kind === 'spreadsheet') {
		return 'mdSpreadsheet';
	}
	if (kind === 'dcs') {
		return 'mdDcs';
	}
	if (kind === 'binary') {
		return undefined;
	}
	const ext = path.extname(filePath).toLowerCase();
	if (ext === '.html' || ext === '.htm' || ext === '.htmldoc') {
		return 'mdHtml';
	}
	if (ext === '.dcsat' || ext === '.dcat') {
		return 'mdDcsat';
	}
	if (ext === '.grs') {
		return 'mdGrs';
	}
	if (ext === '.geo') {
		return 'mdGeo';
	}
	return 'mdText';
}

function detectXmlContentKind(head: string): TemplateContentKind {
	if (head.includes('8.2/data/spreadsheet')) {
		return 'spreadsheet';
	}
	if (head.includes('DataCompositionSchema') || head.includes('data-composition-system/schema')) {
		return 'dcs';
	}
	return 'text';
}

function rankExtension(fileName: string): number {
	const idx = EXTENSION_ORDER.indexOf(path.extname(fileName).toLowerCase());
	return idx < 0 ? EXTENSION_ORDER.length : idx;
}

async function pickFirstTemplateFile(directory: string): Promise<string | undefined> {
	let names: string[];
	try {
		names = await fs.readdir(directory);
	} catch {
		return undefined;
	}
	const sorted = names
		.filter((name) => name.toLowerCase().startsWith('template.'))
		.sort((left, right) => rankExtension(left) - rankExtension(right));

	const chosen = sorted[0];
	if (chosen === undefined) {
		return undefined;
	}
	const full = path.join(directory, chosen);
	if (chosen.toLowerCase().endsWith('.htmldoc')) {
		return (await resolveHtmldocHtmlFileAsync(directory, full)) ?? full;
	}
	return full;
}

async function readUtf8Prefix(filePath: string): Promise<string> {
	const fh = await fs.open(filePath, 'r');
	try {
		const buf = Buffer.allocUnsafe(PROBE_SIZE_BYTES);
		const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
		return buf.subarray(0, bytesRead).toString('utf8');
	} finally {
		await fh.close();
	}
}

async function parseHtmldocLanguages(htmldocPath: string): Promise<string[]> {
	try {
		const xml = await fs.readFile(htmldocPath, 'utf8');
		const found: string[] = [];
		const rx = /<pages\b[^>]*\blang=["']([^"']+)["']/gi;
		let m: RegExpExecArray | null;
		while ((m = rx.exec(xml)) !== null) {
			const code = m[1].trim();
			if (code && !found.includes(code)) {
				found.push(code);
			}
		}
		return found.length > 0 ? found : ['ru'];
	} catch {
		return ['ru'];
	}
}

async function existsAsync(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}
