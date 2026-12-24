/**
 * Ядро сканирования проектов и артефактов 1С (конфигурации, расширения,
 * внешние обработки/отчёты, бинарные `.cf`/`.cfe`/`.epf`/`.erf`) с поддержкой
 * `AbortSignal` и `vscode.CancellationToken` (`0 *Sync(` вызовов).
 *
 * @module artifacts/artifactsCore
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	currentRoot,
	listProjects,
	outsideProject,
	projectByRoot,
	projectDisplayName,
	projectScanRoots,
} from '../../shared/workspace/activeProjectState';
import {
	externalDirectory,
	externalEntry,
	resolveProjectLayout,
	sameOrUnder,
	sourceEntry,
	type ProjectKind,
	type ProjectLayout,
	type SourceFormat,
	type SourceRoot,
} from '../../shared/workspace/layoutScanner';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import { sameProjectRoot, type ProjectScanRoot } from '../../shared/workspace/projectDiscovery';

// ---------------------------------------------------------------------------
// Binary artifact kinds & formatting
// ---------------------------------------------------------------------------

export interface BinaryArtifactKind {
	label: string;
	icon?: string;
}

const BINARY_KINDS: Readonly<Record<string, BinaryArtifactKind>> = {
	'.cf': {
		label: 'Конфигурация',
		icon: 'configuration.svg',
	},
	'.cfe': {
		label: 'Расширение конфигурации',
		icon: 'extension.svg',
	},
	'.epf': {
		label: 'Внешняя обработка',
		icon: 'dataProcessor.svg',
	},
	'.erf': {
		label: 'Внешний отчёт',
		icon: 'report.svg',
	},
};

export function binaryArtifactKind(filePath: string): BinaryArtifactKind | undefined {
	return BINARY_KINDS[path.extname(filePath).toLowerCase()];
}

export function formatBytes(value: string): string {
	const bytes = Number(value);
	if (!Number.isFinite(bytes) || value.trim() === '') {
		return value;
	}
	const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
	let size = Math.abs(bytes);
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}
	const sign = bytes < 0 ? '-' : '';
	const formatted = unit === 0 ? String(Math.round(size)) : size.toFixed(size < 10 ? 1 : 0);
	return `${sign}${formatted} ${units[unit]}`;
}

// ---------------------------------------------------------------------------
// Cancellation helpers (AbortSignal + CancellationToken)
// ---------------------------------------------------------------------------

export type ScanCancelInput =
	| vscode.CancellationToken
	| AbortSignal
	| { token?: vscode.CancellationToken; signal?: AbortSignal }
	| undefined;

function isAbortSignal(value: unknown): value is AbortSignal {
	return typeof value === 'object' && value !== null && 'aborted' in value && typeof (value as AbortSignal).addEventListener === 'function';
}

function isCancellationToken(value: unknown): value is vscode.CancellationToken {
	return (
		typeof value === 'object' &&
		value !== null &&
		'isCancellationRequested' in value &&
		typeof (value as vscode.CancellationToken).onCancellationRequested === 'function'
	);
}

function unpackCancel(input: ScanCancelInput): {
	token?: vscode.CancellationToken;
	signal?: AbortSignal;
} {
	if (!input) {
		return {};
	}
	if (isAbortSignal(input)) {
		return { signal: input };
	}
	if (isCancellationToken(input)) {
		return { token: input };
	}
	return input;
}

export function isScanCancelled(input: ScanCancelInput): boolean {
	const { token, signal } = unpackCancel(input);
	return Boolean(token?.isCancellationRequested || signal?.aborted);
}

export function throwIfScanCancelled(input: ScanCancelInput): void {
	if (isScanCancelled(input)) {
		throw new vscode.CancellationError();
	}
}

async function withBridgedToken<T>(
	input: ScanCancelInput,
	fn: (token: vscode.CancellationToken | undefined) => Thenable<T>
): Promise<T> {
	const { token, signal } = unpackCancel(input);
	throwIfScanCancelled(input);
	if (!signal) {
		return await fn(token);
	}
	const cts = new vscode.CancellationTokenSource();
	const onAbort = (): void => cts.cancel();
	signal.addEventListener('abort', onAbort, { once: true });
	const tokenSub = token?.onCancellationRequested(() => cts.cancel());
	try {
		return await fn(cts.token);
	} finally {
		signal.removeEventListener('abort', onAbort);
		tokenSub?.dispose();
		cts.dispose();
	}
}

// ---------------------------------------------------------------------------
// Project scan roots & glob utilities
// ---------------------------------------------------------------------------

export const CURRENT_PROJECT_DESCRIPTION = 'текущий';

const GLOB_SYNTAX = /[*?[\]{}!,]/;

export async function detectedScanRoots(): Promise<ProjectScanRoot[]> {
	await listProjects();
	return projectScanRoots();
}

export async function projectScanRootOf(root: string): Promise<ProjectScanRoot> {
	return (await detectedScanRoots()).find((scanRoot) => sameProjectRoot(scanRoot.root, root)) ?? { root, excludeDirs: [] };
}

export function projectRelativePath(root: string, file: string): string {
	const relative = path.relative(root, file);
	return relative === '' ? '.' : relative.split(/[\\/]/).join('/');
}

export function isOutsideScanRoot(scanRoot: ProjectScanRoot, file: string, segments: readonly string[]): boolean {
	if (!sameOrUnder(file, scanRoot.root) || scanRoot.excludeDirs.some((dir) => sameOrUnder(file, dir))) {
		return true;
	}
	const relative = `/${projectRelativePath(scanRoot.root, file)}/`;
	return segments.some((segment) => segment.length > 0 && relative.includes(`/${segment}/`));
}

export function splitGlobBase(glob: string): { base: string; pattern: string } {
	let normalized = glob.replaceAll('\\', '/');
	while (normalized.startsWith('./')) {
		normalized = normalized.slice(2);
	}
	const segments = normalized.split('/');
	let fixed = 0;
	while (fixed < segments.length - 1 && segments[fixed] !== '' && !GLOB_SYNTAX.test(segments[fixed])) {
		fixed += 1;
	}
	return { base: segments.slice(0, fixed).join('/'), pattern: segments.slice(fixed).join('/') };
}

export function searchExcludeGlob(
	base: string,
	scanRoot: ProjectScanRoot,
	segments: readonly string[]
): string | undefined {
	const bySegment = segments
		.filter((segment) => /^[^/\\]+(?:\/[^/\\]+)*$/.test(segment) && !GLOB_SYNTAX.test(segment))
		.map((segment) => `**/${segment}/**`);
	const byDirectory = scanRoot.excludeDirs
		.map((dir) => path.relative(base, dir))
		.filter((relative) => relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative))
		.map((relative) => relative.split(path.sep).join('/'))
		.filter((relative) => !GLOB_SYNTAX.test(relative))
		.map((relative) => `${relative}/**`);
	const patterns = [...new Set([...bySegment, ...byDirectory])];
	return patterns.length === 0 ? undefined : `{${patterns.join(',')}}`;
}

export function projectGlobPattern(root: string, glob: string): vscode.RelativePattern {
	const { base, pattern } = splitGlobBase(glob);
	return new vscode.RelativePattern(vscode.Uri.file(path.resolve(root, base)), pattern);
}

export function matchesProjectGlob(root: string, glob: string, uri: vscode.Uri): boolean {
	const candidate = { uri, languageId: '' } as vscode.TextDocument;
	return vscode.languages.match({ pattern: projectGlobPattern(root, glob) }, candidate) > 0;
}

export async function findProjectFiles(
	scanRoot: ProjectScanRoot,
	glob: string,
	segments: readonly string[],
	cancel?: ScanCancelInput
): Promise<vscode.Uri[]> {
	throwIfScanCancelled(cancel);
	const include = projectGlobPattern(scanRoot.root, glob);
	const directory = include.baseUri.fsPath;
	if (isOutsideScanRoot(scanRoot, directory, segments)) {
		return [];
	}
	const stat = await fs.stat(directory).catch(() => undefined);
	if (!stat?.isDirectory()) {
		return [];
	}
	const uris = await withBridgedToken(cancel, (token) =>
		vscode.workspace.findFiles(include, searchExcludeGlob(directory, scanRoot, segments), undefined, token)
	);
	throwIfScanCancelled(cancel);
	return uris.filter((uri) => !isOutsideScanRoot(scanRoot, uri.fsPath, segments));
}

export function selectedRoot(): string | undefined {
	return outsideProject(() => currentRoot());
}

export function isSelectedRoot(root: string): boolean {
	const selected = selectedRoot();
	return selected !== undefined && sameProjectRoot(root, selected);
}

export function selectedFirst<T>(items: readonly T[], rootOf: (item: T) => string): T[] {
	const selected = selectedRoot();
	const index = selected === undefined ? -1 : items.findIndex((item) => sameProjectRoot(rootOf(item), selected));
	return index <= 0 ? [...items] : [items[index], ...items.slice(0, index), ...items.slice(index + 1)];
}

export function projectLabel(root: string): string {
	const project = projectByRoot(root);
	return project ? projectDisplayName(project) : path.basename(root);
}

export function sameScanRoots(scanned: readonly string[], roots: readonly ProjectScanRoot[]): boolean {
	return scanned.length === roots.length && scanned.every((root, index) => sameProjectRoot(root, roots[index].root));
}

// ---------------------------------------------------------------------------
// Artifacts scanning
// ---------------------------------------------------------------------------

export type ArtifactType = 'configuration' | 'extension' | 'processor' | 'report';

const BINARY_GLOB = '**/*.{cf,cfe,epf,erf}';
const ALWAYS_EXCLUDED = ['.git', '.metadata', 'node_modules'];
const BINARY_TYPES: ReadonlyMap<string, ArtifactType> = new Map([
	['.cf', 'configuration'],
	['.cfe', 'extension'],
	['.epf', 'processor'],
	['.erf', 'report'],
]);

export interface Artifact {
	type: ArtifactType;
	uri: vscode.Uri;
	name: string;
	relativePath: string;
	kind: 'source' | 'binary';
	format?: SourceFormat;
	sourceEntryUri?: vscode.Uri;
}

export interface ArtifactsScanResult {
	configurations: Artifact[];
	extensions: Artifact[];
	processors: Artifact[];
	reports: Artifact[];
}

export interface ProjectArtifacts extends ArtifactsScanResult {
	root: string;
}

function excludeSegments(root: string): string[] {
	const config = projectConfiguration(root);
	const configured = config.get<string[]>('artifacts.exclude');
	const segments = Array.isArray(configured)
		? configured
		: config.inspect<string[]>('artifacts.exclude')?.defaultValue ?? [];
	const own = segments.filter((segment): segment is string => typeof segment === 'string' && segment.length > 0);
	return [...new Set([...ALWAYS_EXCLUDED, ...own])];
}

function sourceArtifact(
	root: string,
	type: ArtifactType,
	dir: string,
	name: string,
	format: SourceFormat,
	entry: string
): Artifact {
	return {
		type,
		uri: vscode.Uri.file(dir),
		name: name || path.basename(dir),
		relativePath: projectRelativePath(root, dir),
		kind: 'source',
		format,
		sourceEntryUri: vscode.Uri.file(entry),
	};
}

function sourcesOf(scanRoot: ProjectScanRoot, layout: ProjectLayout): Artifact[] {
	const root = scanRoot.root;
	const configurations = [layout.configuration, ...layout.others].filter((source): source is SourceRoot => source !== undefined);
	const extensions = [...layout.extensions, ...layout.testExtensions];
	const externals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	const ofRoot = (type: ArtifactType, source: SourceRoot) =>
		sourceArtifact(root, type, source.dir, source.name, source.format, sourceEntry(source));
	return [
		...configurations.map((source) => ofRoot('configuration', source)),
		...extensions.map((source) => ofRoot('extension', source)),
		...externals.map((source) =>
			sourceArtifact(root, source.kind, externalDirectory(source), source.name, source.format, externalEntry(source))
		),
	].filter((artifact) => !isOutsideScanRoot(scanRoot, artifact.uri.fsPath, []));
}

async function binariesIn(
	scanRoot: ProjectScanRoot,
	glob: string,
	exclude: readonly string[],
	cancel: ScanCancelInput
): Promise<Artifact[]> {
	const files = await findProjectFiles(scanRoot, glob, exclude, cancel);
	const found: Artifact[] = [];
	for (const uri of files) {
		const type = BINARY_TYPES.get(path.extname(uri.fsPath).toLowerCase());
		if (!type) {
			continue;
		}
		found.push({
			type,
			uri,
			name: path.basename(uri.fsPath),
			relativePath: projectRelativePath(scanRoot.root, uri.fsPath),
			kind: 'binary',
		});
	}
	return found;
}

export async function scanProjectArtifacts(
	scanRoot: ProjectScanRoot,
	cancel?: ScanCancelInput,
	_kind: ProjectKind | undefined = projectByRoot(scanRoot.root)?.kind
): Promise<ProjectArtifacts> {
	throwIfScanCancelled(cancel);
	const exclude = excludeSegments(scanRoot.root);
	const layout = await resolveProjectLayout(scanRoot.root);
	throwIfScanCancelled(cancel);
	const sources = sourcesOf(scanRoot, layout);
	const binaries = await binariesIn(scanRoot, BINARY_GLOB, exclude, cancel);
	const found = [...sources, ...binaries];
	const ofType = (type: ArtifactType) => found.filter((artifact) => artifact.type === type);
	return {
		root: scanRoot.root,
		configurations: ofType('configuration'),
		extensions: ofType('extension'),
		processors: ofType('processor'),
		reports: ofType('report'),
	};
}

export async function scanArtifacts(
	cancel?: ScanCancelInput,
	roots?: readonly ProjectScanRoot[]
): Promise<ProjectArtifacts[]> {
	throwIfScanCancelled(cancel);
	const scanRoots = roots ?? (await detectedScanRoots());
	const result: ProjectArtifacts[] = [];
	for (const scanRoot of scanRoots) {
		throwIfScanCancelled(cancel);
		result.push(await scanProjectArtifacts(scanRoot, cancel));
	}
	throwIfScanCancelled(cancel);
	return result;
}
