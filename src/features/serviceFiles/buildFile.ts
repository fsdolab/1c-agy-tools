/**
 * Запись служебных и конфигурационных файлов, которые создаёт панель.
 *
 * Существующий файл не перезаписывается.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
} from '../../shared/projectStateDir';
import { DEFAULT_VRD_TEMPLATE, HOOKS_DEFAULTS, PIPELINES_DEFAULTS } from './envDefaults';
import { buildInfobaseLinksJson, buildVscodeLaunchJson } from './envJsonBuilder';
import { readTemplate } from './templates';

const VA_TEMPLATE = 'tools/VAParams.json.template';
const YAXUNIT_TEMPLATE = 'tools/yaxunit.json.template';
const SYNTAX_TEMPLATE = 'tools/syntax-check-excludes.txt.template';

/**
 * Создаёт файл настроек тестирования/синтаксиса или служебный конфиг проекта, если его ещё нет.
 *
 * @param root - Корень проекта
 * @param relPath - Путь от корня
 * @param extensionPath - Каталог расширения, откуда читаются шаблоны
 */
export async function writeBuildFile(
	root: string,
	relPath: string,
	extensionPath: string | undefined
): Promise<void> {
	const normalized = relPath.replace(/\\/g, '/');
	const name = path.posix.basename(normalized);
	if (normalized === AGT_INFOBASE_LINKS_REL_PATH) {
		await writeIfMissing(root, normalized, buildInfobaseLinksJson());
		return;
	}
	if (normalized === '.vscode/launch.json') {
		const content = await buildVscodeLaunchJson(true);
		if (content !== undefined) {
			await writeIfMissing(root, normalized, content);
		}
		return;
	}
	if (normalized === AGT_HOOKS_REL_PATH) {
		await writeIfMissing(root, normalized, `${JSON.stringify(HOOKS_DEFAULTS, null, 4)}\n`);
		return;
	}
	if (normalized === AGT_PIPELINES_REL_PATH) {
		await writeIfMissing(root, normalized, `${JSON.stringify(PIPELINES_DEFAULTS, null, 4)}\n`);
		return;
	}
	if (name.toLowerCase() === 'default.vrd') {
		await writeIfMissing(root, normalized, DEFAULT_VRD_TEMPLATE);
		return;
	}
	if (name === '.gitignore') {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, 'gitignore.template'));
		return;
	}
	if (name === '.gitattributes') {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, 'gitattributes.template'));
		return;
	}
	const template = buildFileTemplate(name);
	if (template) {
		await writeIfMissing(root, normalized, await templateOrEmpty(extensionPath, template));
	}
}

/**
 * Шаблон файла сборки по имени файла.
 *
 * @param name - Имя файла без каталога
 * @returns Имя шаблона в resources/templates или undefined, если шаблона нет
 */
export function buildFileTemplate(name: string): string | undefined {
	if (/^VAParams\.init\.json$/i.test(name)) {
		return 'tools/VAParams.init.json.template';
	}
	if (/^VAParams(?:\.[A-Za-z0-9_.-]+)?\.json$/i.test(name)) {
		return VA_TEMPLATE;
	}
	if (/^yaxunit(?:\.[A-Za-z0-9_.-]+)?\.json$/i.test(name)) {
		return YAXUNIT_TEMPLATE;
	}
	if (name === 'syntax-check-excludes.txt') {
		return SYNTAX_TEMPLATE;
	}
	return undefined;
}

async function templateOrEmpty(extensionPath: string | undefined, templateName: string): Promise<string> {
	if (!extensionPath) {
		return '';
	}
	return readTemplate(extensionPath, templateName);
}

async function writeIfMissing(root: string, relPath: string, content: string): Promise<void> {
	const fullPath = path.join(root, relPath);
	try {
		await fs.access(fullPath);
		return;
	} catch {
		// Файла нет — создаём
	}
	await fs.mkdir(path.dirname(fullPath), { recursive: true });
	await fs.writeFile(fullPath, content, 'utf8');
}
