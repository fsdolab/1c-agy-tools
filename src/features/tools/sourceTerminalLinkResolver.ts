/**
 * Резолвер ссылок в терминале на исходники и модули метаданных 1С (`0 *Sync(`).
 *
 * Для путей по метаданным (`ОбщийМодуль.Имя.Модуль`, `Справочник.Имя.Форма.Ф.Форма`)
 * сначала выполняет O(1)-поиск в `tryGetWorkspaceMetadataIndex(root)` (`CompactCatalogSnapshot`),
 * а при холодном индексе или выгрузке Конфигуратора откатывается к `resolveMetadataInRoots`.
 *
 * @module tools/sourceTerminalLinkResolver
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { CompactCatalogSnapshot } from '../../shared/metadataIndexContract';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { logger } from '../../shared/runtime/structuredLogger';
import { resolveProjectLayout, type SourceRoot } from '../../shared/workspace/layoutScanner';
import { sourcePath } from '../../shared/workspace/metadataPaths';
import {
	buildMetadataTargetIndex,
	METADATA_TYPE_NAMES,
	resolveBslPathFromMetadata,
	resolveMetadataFromIndex,
	type MetadataTargetIndex,
} from '../diagnostics/syntaxCheckEngine';
import { tryGetWorkspaceMetadataIndex } from '../metadata/workspaceMetadataIndexHost';
import { terminalProjectRoot } from '../tasks/taskSignalManager';

const log = logger.scope('tools');

const LINKED_EXTENSIONS = ['bsl', 'feature', 'xml', 'mdo', 'json', 'md', 'txt'];

export type TerminalLinkTarget =
	| { kind: 'file'; file: string; line?: number }
	| { kind: 'metadata'; metadataPath: string; line?: number };

export interface TerminalLinkMatch {
	startIndex: number;
	length: number;
	target: TerminalLinkTarget;
}

interface ResolvedTerminalLink extends vscode.TerminalLink {
	target: TerminalLinkTarget;
	root: string | undefined;
}

const FILE_RE = new RegExp(
	String.raw`(?<![^\s"'(\[<>|])(?<file>[^\s"'<>|]+\.(?:${LINKED_EXTENSIONS.join('|')}))` +
	String.raw`(?:\((?<paren>\d+)\)|:(?<colon>\d+))?`,
	'g'
);

const METADATA_RE = new RegExp(
	String.raw`(?<![A-Za-zА-Яа-яЁё0-9_.])` +
	String.raw`(?<path>(?:${METADATA_TYPE_NAMES.join('|')})(?:\.[A-Za-zА-Яа-яЁё0-9_]+){2,4})` +
	String.raw`(?:\((?<line>\d+)\))?`,
	'g'
);

const snapshotIndexCache = new WeakMap<CompactCatalogSnapshot, MetadataTargetIndex>();

function getTargetIndex(snapshot: CompactCatalogSnapshot): MetadataTargetIndex {
	let cached = snapshotIndexCache.get(snapshot);
	if (!cached) {
		cached = buildMetadataTargetIndex(snapshot);
		snapshotIndexCache.set(snapshot, cached);
	}
	return cached;
}

function parseLineNumber(value: string | undefined): number | undefined {
	if (!value) {
		return undefined;
	}
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function overlapsExisting(found: readonly TerminalLinkMatch[], start: number, length: number): boolean {
	return found.some((item) => start < item.startIndex + item.length && item.startIndex < start + length);
}

/**
 * Находит в строке вывода терминала ссылки на файлы и модули метаданных.
 */
export function findTerminalLinkMatches(line: string): TerminalLinkMatch[] {
	const found: TerminalLinkMatch[] = [];

	for (const match of line.matchAll(FILE_RE)) {
		const file = match.groups?.file;
		if (!file || match.index === undefined || overlapsExisting(found, match.index, match[0].length)) {
			continue;
		}
		found.push({
			startIndex: match.index,
			length: match[0].length,
			target: {
				kind: 'file',
				file,
				line: parseLineNumber(match.groups?.paren ?? match.groups?.colon),
			},
		});
	}

	for (const match of line.matchAll(METADATA_RE)) {
		const metadataPath = match.groups?.path;
		if (!metadataPath || match.index === undefined || overlapsExisting(found, match.index, match[0].length)) {
			continue;
		}
		found.push({
			startIndex: match.index,
			length: match[0].length,
			target: {
				kind: 'metadata',
				metadataPath,
				line: parseLineNumber(match.groups?.line),
			},
		});
	}

	return found.sort((left, right) => left.startIndex - right.startIndex);
}

/**
 * Провайдер ссылок терминала для перехода к исходникам 1С и тестам.
 */
export class SourceTerminalLinkProvider implements vscode.TerminalLinkProvider<ResolvedTerminalLink> {
	constructor(private readonly runtime: ProjectRuntimeContext = ProjectRuntimeContext.getInstance()) {}

	provideTerminalLinks(context: vscode.TerminalLinkContext): ResolvedTerminalLink[] {
		const root = terminalProjectRoot(context.terminal) ?? this.runtime.getWorkspaceRoot();
		return findTerminalLinkMatches(context.line).map((match) => ({
			startIndex: match.startIndex,
			length: match.length,
			target: match.target,
			root,
			tooltip: match.target.kind === 'metadata' ? 'Открыть модуль' : 'Открыть файл',
		}));
	}

	async handleTerminalLink(link: ResolvedTerminalLink): Promise<void> {
		const file = await resolveTerminalLinkTarget(link.target, link.root);
		if (!file) {
			const targetLabel = link.target.kind === 'file' ? link.target.file : link.target.metadataPath;
			log.debug(`исходник не найден: ${targetLabel}`);
			return;
		}
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
		const editor = await vscode.window.showTextDocument(document);
		if (link.target.line !== undefined) {
			const position = new vscode.Position(Math.max(0, link.target.line - 1), 0);
			editor.selection = new vscode.Selection(position, position);
			editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
		}
	}
}

/**
 * Разрешает цель ссылки терминала в существующий файл проекта.
 */
export async function resolveTerminalLinkTarget(
	target: TerminalLinkTarget,
	root: string | undefined
): Promise<string | undefined> {
	if (target.kind === 'file') {
		const candidate = path.isAbsolute(target.file)
			? target.file
			: root
				? path.resolve(root, target.file)
				: undefined;
		return candidate && (await fileExists(candidate)) ? candidate : undefined;
	}
	return root ? resolveMetadataInProject(target.metadataPath, root) : undefined;
}

async function resolveMetadataInProject(metadataPath: string, root: string): Promise<string | undefined> {
	// Быстрый путь: O(1)-поиск по горячему CompactCatalogSnapshot
	const snapshot = tryGetWorkspaceMetadataIndex(root)?.tryGetCatalogSnapshot();
	if (snapshot) {
		const indexedMatch = await resolveMetadataFromIndex(metadataPath, getTargetIndex(snapshot));
		if (indexedMatch) {
			return indexedMatch;
		}
	}

	let roots: SourceRoot[];
	try {
		const layout = await resolveProjectLayout(root);
		roots = [
			...(layout.configuration ? [layout.configuration] : []),
			...layout.extensions,
			...layout.testExtensions,
			...layout.others,
		];
	} catch (error) {
		log.info(`раскладка проекта не прочиталась: ${String(error)}`);
		return undefined;
	}

	return resolveMetadataInRoots(metadataPath, roots);
}

/**
 * Ищет файл модуля по пути метаданных в заданных корнях конфигурации и расширений.
 */
export async function resolveMetadataInRoots(
	metadataPath: string,
	roots: readonly Pick<SourceRoot, 'dir' | 'format'>[]
): Promise<string | undefined> {
	for (const root of roots) {
		const relative = resolveBslPathFromMetadata(metadataPath, root.format);
		if (!relative) {
			continue;
		}
		const candidate = sourcePath(root as SourceRoot, relative);
		if (await fileExists(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		const stat = await fs.stat(filePath);
		return stat.isFile();
	} catch {
		return false;
	}
}
