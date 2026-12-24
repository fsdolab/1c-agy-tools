/**
 * Асинхронный движок сканирования комментариев-меток (`TODO`, `FIXME`, `XXX`, `HACK`, `BUG`)
 * с пакетным чтением (`TODO_READ_BATCH_SIZE = 16`), кэшем по `mtimeMs`+`size`+`tagsKey`
 * и поддержкой `AbortSignal` (`0 *Sync(` вызовов).
 *
 * @module todo/todoEngine
 */

import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import type { ProjectScanRoot } from '../../shared/workspace/projectDiscovery';
import {
	detectedScanRoots,
	findProjectFiles,
	isOutsideScanRoot,
	matchesProjectGlob,
	searchExcludeGlob,
} from '../artifacts/artifactsCore';

const log = logger.scope('todo');

export interface TodoEntry {
	uri: vscode.Uri;
	line: number;
	tag: string;
	message: string;
	lineContent: string;
	root: string;
}

export interface TodoScanResult {
	roots: string[];
	entries: TodoEntry[];
}

export interface TodoPathChange {
	uri: vscode.Uri;
	tree: boolean;
}

const DEFAULT_TAGS = ['TODO', 'FIXME', 'XXX', 'HACK', 'BUG'];
export const DEFAULT_INCLUDE = ['**/*.bsl', '**/*.md', '**/*.feature'];
export const DEFAULT_EXCLUDE = [
	'.agt',
	'docs/metadata',
	'node_modules',
	'backups',
	'out',
	'.git',
	'vendor',
	'build',
	'oscript_modules',
];
export const TODO_READ_BATCH_SIZE = 16;

interface TodoCacheEntry {
	readonly mtimeMs: number;
	readonly size: number;
	readonly tagsKey: string;
	readonly entries: TodoEntry[];
}

const todoFileCache = new Map<string, TodoCacheEntry>();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function toCacheKey(uri: vscode.Uri | string): string {
	if (typeof uri === 'string') {
		return uri.includes('://') ? uri : vscode.Uri.file(uri).toString();
	}
	return uri.toString();
}

export function invalidateTodoCacheForUri(uri: vscode.Uri | string): void {
	const key = toCacheKey(uri);
	if (todoFileCache.delete(key)) {
		return;
	}
	const prefix = key.endsWith('/') ? key : `${key}/`;
	for (const cachedKey of todoFileCache.keys()) {
		if (cachedKey.startsWith(prefix)) {
			todoFileCache.delete(cachedKey);
		}
	}
}

export const invalidateFile = invalidateTodoCacheForUri;

export function clearTodoCache(): void {
	todoFileCache.clear();
}

export const clearCache = clearTodoCache;

function normalizeTags(tags: readonly string[]): string[] {
	const seen = new Set<string>();
	const normalized: string[] = [];
	for (const raw of tags) {
		const tag = raw.trim().toUpperCase();
		if (tag && !seen.has(tag)) {
			seen.add(tag);
			normalized.push(tag);
		}
	}
	return normalized;
}

function buildTagRegex(tags: readonly string[]): RegExp {
	if (tags.length === 0) {
		return /(?!)/;
	}
	const escaped = tags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
	return new RegExp(String.raw`\b(${escaped})\b\s*:?\s*(.*)`, 'i');
}

function isCommentLine(uri: vscode.Uri, line: string, tagMatchIndex: number): boolean {
	const ext = (uri.fsPath.split('.').pop() ?? '').toLowerCase();
	if (ext === 'md') {
		return true;
	}
	if (ext === 'feature') {
		if (!line.trimStart().startsWith('#')) {
			return false;
		}
		const before = line.slice(0, tagMatchIndex).trim();
		return before === '' || before === '#' || before.startsWith('# ');
	}
	const before = line.slice(0, tagMatchIndex).trim();
	return before.endsWith('//') || before.startsWith('//') || before.includes('<!--');
}

function scanFileContent(uri: vscode.Uri, content: string, regex: RegExp, root: string): TodoEntry[] {
	const entries: TodoEntry[] = [];
	const lines = content.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const match = regex.exec(line);
		if (match && isCommentLine(uri, line, line.indexOf(match[1]))) {
			entries.push({
				uri,
				line: i + 1,
				tag: match[1].toUpperCase(),
				message: (match[2] ?? '').trim(),
				lineContent: line.trimEnd(),
				root,
			});
		}
	}
	return entries;
}

async function collectProjectFiles(
	scanRoot: ProjectScanRoot,
	includePatterns: readonly string[],
	excludeSegments: readonly string[],
	signal?: AbortSignal
): Promise<vscode.Uri[]> {
	const extFromPattern = (p: string): string | null => {
		const m = p.match(/^\*\*\/\*\.(\w+)$/);
		return m ? m[1].toLowerCase() : null;
	};
	const exts = includePatterns.map(extFromPattern).filter((e): e is string => e !== null);
	const globs = exts.length === includePatterns.length && exts.length > 0
		? [`**/*.{${exts.join(',')}}`]
		: includePatterns;
	const found = new Map<string, vscode.Uri>();
	for (const glob of globs) {
		if (signal?.aborted) {
			return [];
		}
		const uris = await findProjectFiles(scanRoot, glob, excludeSegments, signal).catch((err) => {
			if (err instanceof vscode.CancellationError || signal?.aborted) {
				return [] as vscode.Uri[];
			}
			throw err;
		});
		for (const uri of uris) {
			found.set(uri.fsPath, uri);
		}
	}
	return [...found.values()];
}

export function configuredTodoTags(roots: readonly string[]): string[] {
	const sources = roots.length > 0 ? roots : [undefined];
	const tags = sources.flatMap((root) => projectConfiguration(root).get<string[]>('todo.tags') ?? DEFAULT_TAGS);
	return [...new Set(tags)];
}

function todoSettings(root: string): {
	includePatterns: string[];
	excludeSegments: string[];
	regex: RegExp;
	tagsKey: string;
} {
	const config = projectConfiguration(root);
	const includePatterns = config.get<string[]>('todo.include') ?? DEFAULT_INCLUDE;
	const configuredExclude = config.get<string[]>('todo.exclude');
	const excludeSegments = configuredExclude
		? [...new Set([...DEFAULT_EXCLUDE, ...configuredExclude])]
		: [...DEFAULT_EXCLUDE];
	const normalizedTags = normalizeTags(config.get<string[]>('todo.tags') ?? DEFAULT_TAGS);
	return {
		includePatterns,
		excludeSegments,
		regex: buildTagRegex(normalizedTags),
		tagsKey: normalizedTags.join('\0'),
	};
}

export function compareTodoEntries(a: TodoEntry, b: TodoEntry): number {
	const pathCompare = a.uri.fsPath.localeCompare(b.uri.fsPath);
	return pathCompare === 0 ? a.line - b.line : pathCompare;
}

function isIncluded(root: string, includePatterns: readonly string[], uri: vscode.Uri): boolean {
	return includePatterns.some((glob) => matchesProjectGlob(root, glob, uri));
}

async function fileStatMeta(uri: vscode.Uri): Promise<{ mtimeMs: number; size: number } | undefined> {
	if (uri.scheme === 'file') {
		const stat = await fs.stat(uri.fsPath).catch(() => undefined);
		return stat?.isFile() ? { mtimeMs: stat.mtimeMs, size: stat.size } : undefined;
	}
	try {
		const stat = await vscode.workspace.fs.stat(uri);
		return { mtimeMs: stat.mtime, size: stat.size };
	} catch {
		return undefined;
	}
}

async function readTodos(
	uri: vscode.Uri,
	regex: RegExp,
	tagsKey: string,
	root: string,
	knownStat?: { mtimeMs: number; size: number },
	signal?: AbortSignal
): Promise<TodoEntry[]> {
	if (!tagsKey || signal?.aborted) {
		return [];
	}
	const cacheKey = toCacheKey(uri);
	try {
		const stat = knownStat ?? (await fileStatMeta(uri));
		if (!stat || signal?.aborted) {
			if (!stat) {
				todoFileCache.delete(cacheKey);
			}
			return [];
		}
		const cached = todoFileCache.get(cacheKey);
		if (
			cached &&
			cached.mtimeMs === stat.mtimeMs &&
			cached.size === stat.size &&
			cached.tagsKey === tagsKey
		) {
			return cached.entries.length === 0 || cached.entries[0].root === root
				? cached.entries
				: cached.entries.map((entry) => ({ ...entry, root }));
		}
		const bytes = await vscode.workspace.fs.readFile(uri);
		if (signal?.aborted) {
			return [];
		}
		const entries = scanFileContent(uri, utf8Decoder.decode(bytes), regex, root);
		todoFileCache.set(cacheKey, {
			mtimeMs: stat.mtimeMs,
			size: stat.size,
			tagsKey,
			entries,
		});
		return entries;
	} catch (error) {
		todoFileCache.delete(cacheKey);
		log.debug(`Не удалось прочитать файл ${uri.fsPath}: ${String(error)}`);
		return [];
	}
}

async function readTodosBatch(
	uris: readonly vscode.Uri[],
	regex: RegExp,
	tagsKey: string,
	root: string,
	signal?: AbortSignal
): Promise<TodoEntry[]> {
	if (uris.length === 0 || !tagsKey || signal?.aborted) {
		return [];
	}
	const entries: TodoEntry[] = [];
	for (let i = 0; i < uris.length; i += TODO_READ_BATCH_SIZE) {
		if (signal?.aborted) {
			return entries;
		}
		const batch = uris.slice(i, i + TODO_READ_BATCH_SIZE);
		const results = await Promise.all(batch.map((uri) => readTodos(uri, regex, tagsKey, root, undefined, signal)));
		for (const fileEntries of results) {
			entries.push(...fileEntries);
		}
	}
	return entries;
}

export function scanTodoDocument(scanRoot: ProjectScanRoot, document: vscode.TextDocument): TodoEntry[] | undefined {
	const { includePatterns, excludeSegments, regex, tagsKey } = todoSettings(scanRoot.root);
	if (isOutsideScanRoot(scanRoot, document.uri.fsPath, excludeSegments)) {
		return undefined;
	}
	if (!isIncluded(scanRoot.root, includePatterns, document.uri)) {
		return undefined;
	}
	return tagsKey ? scanFileContent(document.uri, document.getText(), regex, scanRoot.root) : [];
}

export async function scanTodoPaths(
	scanRoot: ProjectScanRoot,
	changes: readonly TodoPathChange[],
	signal?: AbortSignal
): Promise<TodoEntry[]> {
	const { includePatterns, excludeSegments, regex, tagsKey } = todoSettings(scanRoot.root);
	const entries: TodoEntry[] = [];
	for (const { uri, tree } of changes) {
		if (signal?.aborted) {
			return entries;
		}
		if (isOutsideScanRoot(scanRoot, uri.fsPath, excludeSegments)) {
			continue;
		}
		const included = isIncluded(scanRoot.root, includePatterns, uri);
		if (!included && !tree) {
			continue;
		}
		const stat = await fs.stat(uri.fsPath).catch(() => undefined);
		if (included && stat?.isFile()) {
			entries.push(
				...(await readTodos(uri, regex, tagsKey, scanRoot.root, { mtimeMs: stat.mtimeMs, size: stat.size }, signal))
			);
		} else if (tree && stat?.isDirectory()) {
			const files = await vscode.workspace.findFiles(
				new vscode.RelativePattern(uri, '**/*'),
				searchExcludeGlob(uri.fsPath, scanRoot, excludeSegments)
			);
			if (signal?.aborted) {
				return entries;
			}
			const matchingFiles = files.filter(
				(file) => !isOutsideScanRoot(scanRoot, file.fsPath, excludeSegments) && isIncluded(scanRoot.root, includePatterns, file)
			);
			entries.push(...(await readTodosBatch(matchingFiles, regex, tagsKey, scanRoot.root, signal)));
		}
	}
	return entries;
}

export async function scanProjectTodos(scanRoot: ProjectScanRoot, signal?: AbortSignal): Promise<TodoEntry[]> {
	if (signal?.aborted) {
		return [];
	}
	const { includePatterns, excludeSegments, regex, tagsKey } = todoSettings(scanRoot.root);
	const uris = await collectProjectFiles(scanRoot, includePatterns, excludeSegments, signal);
	if (signal?.aborted) {
		return [];
	}
	return readTodosBatch(uris, regex, tagsKey, scanRoot.root, signal);
}

export async function scanWorkspaceForTodos(
	roots?: readonly ProjectScanRoot[],
	signal?: AbortSignal
): Promise<TodoScanResult> {
	if (signal?.aborted) {
		return { roots: [], entries: [] };
	}
	const scanRoots = roots ?? (await detectedScanRoots());
	const entries: TodoEntry[] = [];
	for (const scanRoot of scanRoots) {
		if (signal?.aborted) {
			break;
		}
		entries.push(...(await scanProjectTodos(scanRoot, signal)));
	}
	entries.sort(compareTodoEntries);
	return { roots: scanRoots.map((scanRoot) => scanRoot.root), entries };
}
