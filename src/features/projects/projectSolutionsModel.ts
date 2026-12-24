/**
 * Чистая Node-модель решений 1С (без зависимости от `vscode`).
 *
 * Отвечает за:
 * - асинхронное кэшированное (`mtimeMs`) чтение `.project`, `DT-INF/PROJECT.PMF`,
 *   `.agt/infobase-links.json`, `.env` и заголовков `Configuration.mdo` / `Configuration.xml`;
 * - быстрое обнаружение вложенных проектов глубиной 0..3;
 * - схлопывание контейнера `A` и единственной основной конфигурации `B` в единый {@link ProjectSolutionGroup};
 * - группировку дочерних расширений CFE и внешних обработок/отчётов (`EPF`/`ERF`);
 * - дедупликацию решений между окном и диском;
 * - безопасный выбор действия открытия/переключения проекта {@link decideProjectOpenAction}.
 *
 * @module projects/projectSolutionsModel
 */

import * as fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { parseInfobaseLinksJson, type InfobaseLinkEntry, type InfobaseLinksFile } from '../../shared/infobaseLinksContract';
import {
	describeMarker,
	parseDotProjectXml,
	parseProjectPmf,
	type EdtProjectNature,
} from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { isHiddenRoot, normalizeHiddenRoots } from './projectRemovalCore';

const HEAD_SIZE = 16384;
const MAX_SCAN_DEPTH = 3;
const PMF_REL_PATH = path.join('DT-INF', 'PROJECT.PMF');
const EDT_CFG_MARKER = path.join('src', 'Configuration', 'Configuration.mdo');
const DIRECT_EDT_CFG_MARKER = path.join('Configuration', 'Configuration.mdo');
const DESIGNER_CFG_MARKER = 'Configuration.xml';
const DESIGNER_SRC_CF_MARKER = path.join('src', 'cf', 'Configuration.xml');

const SCAN_SKIP_DIRS = new Set([
	'src',
	'.git',
	'.metadata',
	'.agt',
	'node_modules',
	'oscript_modules',
	'Ext',
	'docs',
	'knowledge_base',
	'reports',
	'backups',
	'articles',
	'SRC',
	'out',
	'build',
	'dist',
	'target',
	'coverage',
]);

/** Входное описание проекта окна (совместимо с `WorkspaceProject` без импорта `vscode`). */
export interface WindowProjectInput {
	readonly root: string;
	readonly name: string;
	readonly folder: string;
	readonly parent?: string;
	readonly subProject?: boolean;
	readonly configuration?: {
		readonly dir: string;
		readonly format: 'designer' | 'edt';
		readonly name: string;
		readonly version?: string;
		readonly isExtension: boolean;
	};
	readonly kind?: 'designer' | 'edt' | 'onec';
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
	readonly edtProjectName?: string;
}

export interface LinkedInfobaseSummary {
	readonly name: string;
	readonly connect: string;
}

export interface ProjectExtensionItem {
	readonly id: string;
	readonly root: string;
	readonly srcDir?: string;
	readonly name: string;
	readonly edtProjectName?: string;
	readonly configurationName?: string;
	readonly version?: string;
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
	readonly format: 'edt' | 'designer';
	readonly isCurrent: boolean;
	readonly isFavorite: boolean;
	readonly linkedInfobase?: LinkedInfobaseSummary;
}

export interface ProjectExternalItem {
	readonly id: string;
	readonly root: string;
	readonly name: string;
	readonly kind: 'processor' | 'report' | 'mixed';
	readonly format: 'edt' | 'designer';
	readonly runtimeVersion?: string;
}

export interface ProjectSolutionGroup {
	readonly id: string;
	readonly solutionRoot: string;
	readonly configRoot: string;
	readonly srcDir?: string;
	readonly name: string;
	readonly configurationName?: string;
	readonly edtProjectName?: string;
	readonly kind: 'edt' | 'designer' | 'onec';
	readonly version?: string;
	readonly runtimeVersion?: string;
	readonly linkedInfobase?: LinkedInfobaseSummary;
	readonly inWindow: boolean;
	readonly isCurrent: boolean;
	readonly hasCurrentChild?: boolean;
	readonly isFavorite: boolean;
	readonly isFlatEdtProject: boolean;
	readonly workspaceFolderRoot?: string;
	readonly extensions: readonly ProjectExtensionItem[];
	readonly externals: readonly ProjectExternalItem[];
}

export interface BuildSolutionsModelInput {
	readonly windowProjects: readonly WindowProjectInput[];
	readonly diskProjectRoots: readonly string[];
	readonly workspaceFolderRoots: readonly string[];
	readonly currentProjectRoot?: string;
	readonly favoriteRoots: readonly string[];
	readonly hiddenRoots?: readonly string[];
}

export interface HiddenProjectSummary {
	readonly solutionRoot: string;
	readonly configRoot: string;
	readonly name: string;
}

export interface SolutionsModelSnapshot {
	readonly allSolutions: readonly ProjectSolutionGroup[];
	readonly windowSolutions: readonly ProjectSolutionGroup[];
	readonly diskSolutions: readonly ProjectSolutionGroup[];
	readonly hiddenSolutions: readonly HiddenProjectSummary[];
	readonly hiddenCount: number;
	readonly totalCount: number;
	readonly windowCount: number;
	readonly favoriteCount: number;
	readonly extensionCount: number;
	readonly buildDurationMs: number;
}

export type ProjectOpenDecision =
	| { readonly action: 'selectInWindow'; readonly targetRoot: string }
	| { readonly action: 'promptUntitledMultiRoot'; readonly folderUriPath: string }
	| { readonly action: 'openFolder'; readonly folderUriPath: string; readonly forceNewWindow: boolean };

export interface WindowSolutionTarget {
	readonly projectRoot: string;
	readonly solutionRoot?: string;
	readonly configRoot?: string;
}

// ============================================================================
// Нормализация путей (без vscode)
// ============================================================================

export function normalizeSolutionPath(target: string): string {
	const resolved = path.resolve(target);
	return process.platform === 'win32'
		? resolved.replace(/^[A-Z](?=:)/, (drive) => drive.toLowerCase())
		: resolved;
}

export function solutionPathKey(target: string): string {
	const resolved = path.resolve(target);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function sameSolutionPath(left: string, right: string): boolean {
	return solutionPathKey(left) === solutionPathKey(right);
}

export function isSameOrUnderPath(candidate: string, ancestor: string): boolean {
	const rel = path.relative(path.resolve(ancestor), path.resolve(candidate));
	if (rel === '') {
		return true;
	}
	return !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel);
}

function isStrictlyUnderPath(candidate: string, ancestor: string): boolean {
	return !sameSolutionPath(candidate, ancestor) && isSameOrUnderPath(candidate, ancestor);
}

// ============================================================================
// Асинхронный mtimeMs-кэш чтения метаданных
// ============================================================================

interface CachedEntry<T> {
	readonly mtimeMs: number;
	readonly value: T;
}

interface DotProjectParsed {
	readonly projectName?: string;
	readonly natures: readonly EdtProjectNature[];
	readonly hasEdtNature: boolean;
}

interface PmfParsed {
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
}

interface MarkerHeadParsed {
	readonly name: string;
	readonly version: string;
	readonly isExtension: boolean;
}

interface ExternalInspectResult {
	readonly hasExternal: boolean;
	readonly kind?: 'processor' | 'report' | 'mixed';
	readonly format?: 'edt' | 'designer';
	readonly name?: string;
}

interface CachedDirScan {
	readonly mtimeMs: number;
	readonly children: readonly string[];
	readonly hasDotProject: boolean;
	readonly hasDtInf: boolean;
	readonly hasSrc: boolean;
	readonly hasDesignerXml: boolean;
	readonly hasAgt: boolean;
	readonly hasDotEnv: boolean;
	readonly hasMetadataDir: boolean;
}

const dotProjectCache = new Map<string, CachedEntry<DotProjectParsed | undefined>>();
const pmfCache = new Map<string, CachedEntry<PmfParsed | undefined>>();
const infobaseLinksCache = new Map<string, CachedEntry<LinkedInfobaseSummary | undefined>>();
const dotEnvCache = new Map<string, CachedEntry<Map<string, string>>>();
const markerHeadCache = new Map<string, CachedEntry<MarkerHeadParsed | undefined>>();
const dirScanCache = new Map<string, CachedDirScan>();
const externalCache = new Map<string, CachedEntry<ExternalInspectResult>>();

type StatMemo = Map<string, Promise<number | undefined>>;

/** Сбрасывает внутренний mtimeMs-кэш модели решений (для тестов). */
export function clearProjectSolutionsModelCache(): void {
	dotProjectCache.clear();
	pmfCache.clear();
	infobaseLinksCache.clear();
	dotEnvCache.clear();
	markerHeadCache.clear();
	dirScanCache.clear();
	externalCache.clear();
}

function statMtimeMs(filePath: string, statMemo?: StatMemo): Promise<number | undefined> {
	if (!statMemo) {
		return fs.stat(filePath).then(
			(st) => st.mtimeMs,
			() => undefined
		);
	}
	const key = solutionPathKey(filePath);
	const cached = statMemo.get(key);
	if (cached) {
		return cached;
	}
	const pending = fs.stat(filePath).then(
		(st) => st.mtimeMs,
		() => undefined
	);
	statMemo.set(key, pending);
	return pending;
}

async function readHeadAsync(filePath: string): Promise<string | undefined> {
	try {
		const handle = await fs.open(filePath, 'r');
		try {
			const buf = Buffer.alloc(HEAD_SIZE);
			const { bytesRead } = await handle.read(buf, 0, HEAD_SIZE, 0);
			return buf.subarray(0, bytesRead).toString('utf8');
		} finally {
			await handle.close();
		}
	} catch {
		return undefined;
	}
}

async function readDotProjectCached(dir: string, statMemo?: StatMemo): Promise<DotProjectParsed | undefined> {
	const file = path.join(dir, '.project');
	const key = solutionPathKey(file);
	const mtimeMs = await statMtimeMs(file, statMemo);
	if (mtimeMs === undefined) {
		dotProjectCache.delete(key);
		return undefined;
	}
	const hit = dotProjectCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit.value;
	}
	const raw = await fs.readFile(file, 'utf8').catch(() => undefined);
	const value = raw !== undefined ? parseDotProjectXml(raw) : undefined;
	dotProjectCache.set(key, { mtimeMs, value });
	return value;
}

async function readPmfCached(dir: string, statMemo?: StatMemo): Promise<PmfParsed | undefined> {
	const file = path.join(dir, PMF_REL_PATH);
	const key = solutionPathKey(file);
	const mtimeMs = await statMtimeMs(file, statMemo);
	if (mtimeMs === undefined) {
		pmfCache.delete(key);
		return undefined;
	}
	const hit = pmfCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit.value;
	}
	const raw = await fs.readFile(file, 'utf8').catch(() => undefined);
	const value = raw !== undefined ? parseProjectPmf(raw) : undefined;
	pmfCache.set(key, { mtimeMs, value });
	return value;
}

function pickDefaultLink(linksFile: InfobaseLinksFile): LinkedInfobaseSummary | undefined {
	if (linksFile.links.length === 0) {
		return undefined;
	}
	const chosen: InfobaseLinkEntry | undefined =
		(linksFile.defaultLinkId
			? linksFile.links.find((item) => item.id === linksFile.defaultLinkId)
			: undefined) ??
		linksFile.links.find((item) => item.isDefault === true) ??
		linksFile.links[0];
	if (!chosen) {
		return undefined;
	}
	return { name: chosen.name, connect: chosen.connect };
}

async function readInfobaseLinkCached(dir: string, statMemo?: StatMemo): Promise<LinkedInfobaseSummary | undefined> {
	const file = path.join(dir, AGT_INFOBASE_LINKS_REL_PATH);
	const key = solutionPathKey(file);
	const mtimeMs = await statMtimeMs(file, statMemo);
	if (mtimeMs === undefined) {
		infobaseLinksCache.delete(key);
		return undefined;
	}
	const hit = infobaseLinksCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit.value;
	}
	const raw = await fs.readFile(file, 'utf8').catch(() => undefined);
	const value = raw !== undefined ? pickDefaultLink(parseInfobaseLinksJson(raw)) : undefined;
	infobaseLinksCache.set(key, { mtimeMs, value });
	return value;
}

async function readDotEnvCached(dir: string, statMemo?: StatMemo): Promise<Map<string, string> | undefined> {
	const file = path.join(dir, '.env');
	const key = solutionPathKey(file);
	const mtimeMs = await statMtimeMs(file, statMemo);
	if (mtimeMs === undefined) {
		dotEnvCache.delete(key);
		return undefined;
	}
	const hit = dotEnvCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit.value;
	}
	const raw = await fs.readFile(file, 'utf8').catch(() => undefined);
	if (raw === undefined) {
		dotEnvCache.delete(key);
		return undefined;
	}
	const value = parseDotEnv(raw);
	dotEnvCache.set(key, { mtimeMs, value });
	return value;
}

async function readMarkerHeadCached(
	file: string,
	format: 'edt' | 'designer',
	statMemo?: StatMemo
): Promise<MarkerHeadParsed | undefined> {
	const key = solutionPathKey(file);
	const mtimeMs = await statMtimeMs(file, statMemo);
	if (mtimeMs === undefined) {
		markerHeadCache.delete(key);
		return undefined;
	}
	const hit = markerHeadCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit.value;
	}
	const head = await readHeadAsync(file);
	const value = head !== undefined ? describeMarker(head, format) : undefined;
	markerHeadCache.set(key, { mtimeMs, value });
	return value;
}

async function inspectDirCached(dir: string, statMemo?: StatMemo): Promise<CachedDirScan | undefined> {
	const key = solutionPathKey(dir);
	const mtimeMs = await statMtimeMs(dir, statMemo);
	if (mtimeMs === undefined) {
		dirScanCache.delete(key);
		return undefined;
	}
	const hit = dirScanCache.get(key);
	if (hit && hit.mtimeMs === mtimeMs) {
		return hit;
	}
	let entries: Dirent[];
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch {
		dirScanCache.delete(key);
		return undefined;
	}

	const children: string[] = [];
	let hasDotProject = false;
	let hasDtInf = false;
	let hasSrc = false;
	let hasDesignerXml = false;
	let hasAgt = false;
	let hasDotEnv = false;
	let hasMetadataDir = false;

	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (entry.name === 'DT-INF') {
				hasDtInf = true;
			} else if (entry.name === 'src') {
				hasSrc = true;
			} else if (entry.name === '.agt') {
				hasAgt = true;
			} else if (entry.name === '.metadata') {
				hasMetadataDir = true;
			}
			if (!entry.name.startsWith('.') && !SCAN_SKIP_DIRS.has(entry.name)) {
				children.push(normalizeSolutionPath(path.join(dir, entry.name)));
			}
		} else if (entry.isFile()) {
			if (entry.name === '.project') {
				hasDotProject = true;
			} else if (entry.name === DESIGNER_CFG_MARKER) {
				hasDesignerXml = true;
			} else if (entry.name === '.env') {
				hasDotEnv = true;
			}
		}
	}

	children.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
	const result: CachedDirScan = {
		mtimeMs,
		children,
		hasDotProject,
		hasDtInf,
		hasSrc,
		hasDesignerXml,
		hasAgt,
		hasDotEnv,
		hasMetadataDir,
	};
	dirScanCache.set(key, result);
	return result;
}

async function inspectExternalObjectsCached(
	dir: string,
	dirScan: CachedDirScan,
	statMemo?: StatMemo
): Promise<ExternalInspectResult> {
	const key = solutionPathKey(dir);
	const hit = externalCache.get(key);
	if (hit && hit.mtimeMs === dirScan.mtimeMs) {
		return hit.value;
	}

	let result: ExternalInspectResult = { hasExternal: false };

	if (dirScan.hasSrc) {
		const epDir = path.join(dir, 'src', 'ExternalDataProcessors');
		const erDir = path.join(dir, 'src', 'ExternalReports');
		const [epEntries, erEntries] = await Promise.all([
			fs.readdir(epDir, { withFileTypes: true }).catch(() => [] as Dirent[]),
			fs.readdir(erDir, { withFileTypes: true }).catch(() => [] as Dirent[]),
		]);
		const epNames: string[] = [];
		for (const e of epEntries) {
			if (e.isDirectory()) {
				const mtime = await statMtimeMs(path.join(epDir, e.name, `${e.name}.mdo`), statMemo);
				if (mtime !== undefined) {
					epNames.push(e.name);
				}
			}
		}
		const erNames: string[] = [];
		for (const e of erEntries) {
			if (e.isDirectory()) {
				const mtime = await statMtimeMs(path.join(erDir, e.name, `${e.name}.mdo`), statMemo);
				if (mtime !== undefined) {
					erNames.push(e.name);
				}
			}
		}
		if (epNames.length > 0 || erNames.length > 0) {
			const kind: 'processor' | 'report' | 'mixed' =
				epNames.length > 0 && erNames.length > 0 ? 'mixed' : epNames.length > 0 ? 'processor' : 'report';
			result = {
				hasExternal: true,
				kind,
				format: 'edt',
				name: epNames.length + erNames.length === 1 ? (epNames[0] ?? erNames[0]) : path.basename(dir),
			};
			externalCache.set(key, { mtimeMs: dirScan.mtimeMs, value: result });
			return result;
		}
	}

	// Проверка внешнего объекта Конфигуратора (<Name>.xml)
	const baseName = path.basename(dir);
	const candidateXml = path.join(dir, `${baseName}.xml`);
	const xmlMtime = await statMtimeMs(candidateXml, statMemo);
	if (xmlMtime !== undefined) {
		const head = await readHeadAsync(candidateXml);
		if (head) {
			if (/<(?:[\w.-]+:)?ExternalDataProcessor[\s>]/.test(head)) {
				result = { hasExternal: true, kind: 'processor', format: 'designer', name: baseName };
			} else if (/<(?:[\w.-]+:)?ExternalReport[\s>]/.test(head)) {
				result = { hasExternal: true, kind: 'report', format: 'designer', name: baseName };
			}
		}
	}

	externalCache.set(key, { mtimeMs: dirScan.mtimeMs, value: result });
	return result;
}

// ============================================================================
// Извлечение и классификация узла проекта
// ============================================================================

interface RawProjectRecord {
	readonly root: string;
	readonly key: string;
	readonly kind: 'edt' | 'designer' | 'onec';
	readonly role: 'mainConfig' | 'extension' | 'external' | 'container';
	readonly hasDirectConfig: boolean;
	readonly hasDotProject: boolean;
	readonly hasPmf: boolean;
	readonly hasMetadataDir: boolean;
	readonly srcDir?: string;
	readonly edtProjectName?: string;
	readonly configurationName?: string;
	readonly version?: string;
	readonly runtimeVersion?: string;
	readonly baseProject?: string;
	readonly linkedInfobase?: LinkedInfobaseSummary;
	readonly externalKind?: 'processor' | 'report' | 'mixed';
	readonly externalFormat?: 'edt' | 'designer';
	readonly envProjectRoot?: string;
	readonly inWindow: boolean;
	readonly isCurrent: boolean;
	readonly hasCurrentChild?: boolean;
	readonly isFavorite: boolean;
	readonly workspaceFolderRoot?: string;
}

async function resolveEnvProjectRoot(
	dir: string,
	envMap: Map<string, string>,
	statMemo?: StatMemo
): Promise<string | undefined> {
	const raw = envMap.get('EDT_PROJECT_SRC')?.trim() || envMap.get('SYNC_CFG_EDT_DIR')?.trim();
	if (!raw) {
		return undefined;
	}
	const resolved = normalizeSolutionPath(path.isAbsolute(raw) ? raw : path.resolve(dir, raw));
	if ((await statMtimeMs(path.join(resolved, DIRECT_EDT_CFG_MARKER), statMemo)) !== undefined) {
		return path.basename(resolved).toLowerCase() === 'src' ? normalizeSolutionPath(path.dirname(resolved)) : resolved;
	}
	if ((await statMtimeMs(path.join(resolved, EDT_CFG_MARKER), statMemo)) !== undefined) {
		return resolved;
	}
	if ((await statMtimeMs(path.join(resolved, DESIGNER_CFG_MARKER), statMemo)) !== undefined) {
		const parent = path.dirname(resolved);
		if (path.basename(resolved) === 'cf' && path.basename(parent) === 'src') {
			return normalizeSolutionPath(path.dirname(parent));
		}
		return resolved;
	}
	return undefined;
}

async function inspectProjectRoot(
	rawRoot: string,
	context: {
		readonly windowByKey: ReadonlyMap<string, WindowProjectInput>;
		readonly favoriteKeys: ReadonlySet<string>;
		readonly currentKey: string | undefined;
		readonly workspaceFolders: readonly string[];
	},
	statMemo?: StatMemo
): Promise<RawProjectRecord | undefined> {
	const root = normalizeSolutionPath(rawRoot);
	const key = solutionPathKey(root);
	const dirScan = await inspectDirCached(root, statMemo);
	if (!dirScan) {
		return undefined;
	}

	const [dotProject, pmf, linkedInfobase, envMap, edtCfgHead, designerHead, designerSrcCfHead] = await Promise.all([
		dirScan.hasDotProject ? readDotProjectCached(root, statMemo) : Promise.resolve(undefined),
		dirScan.hasDtInf ? readPmfCached(root, statMemo) : Promise.resolve(undefined),
		dirScan.hasAgt ? readInfobaseLinkCached(root, statMemo) : Promise.resolve(undefined),
		dirScan.hasDotEnv ? readDotEnvCached(root, statMemo) : Promise.resolve(undefined),
		dirScan.hasSrc ? readMarkerHeadCached(path.join(root, EDT_CFG_MARKER), 'edt', statMemo) : Promise.resolve(undefined),
		dirScan.hasDesignerXml ? readMarkerHeadCached(path.join(root, DESIGNER_CFG_MARKER), 'designer', statMemo) : Promise.resolve(undefined),
		dirScan.hasSrc ? readMarkerHeadCached(path.join(root, DESIGNER_SRC_CF_MARKER), 'designer', statMemo) : Promise.resolve(undefined),
	]);

	const envProjectRoot = envMap ? await resolveEnvProjectRoot(root, envMap, statMemo) : undefined;
	const winProj = context.windowByKey.get(key);
	const hasDirectEdtMarker = Boolean(edtCfgHead || dotProject?.hasEdtNature || pmf !== undefined);
	const hasDirectDesignerMarker = Boolean(designerHead || designerSrcCfHead);

	const extInspect = !hasDirectEdtMarker && !hasDirectDesignerMarker
		? await inspectExternalObjectsCached(root, dirScan, statMemo)
		: dotProject?.natures.includes('externalObjects')
			? await inspectExternalObjectsCached(root, dirScan, statMemo)
			: { hasExternal: false };

	const isExternal =
		Boolean(dotProject?.natures.includes('externalObjects') && !edtCfgHead) ||
		Boolean(extInspect.hasExternal && !edtCfgHead && !designerHead && !designerSrcCfHead);

	const hasDirectConfig = Boolean(edtCfgHead || designerHead || designerSrcCfHead || dotProject?.hasEdtNature || pmf !== undefined);

	// Классификация: расширение vs основная конфигурация vs внешний объект vs контейнер
	const natures = dotProject?.natures ?? [];
	const hasConfigNature = natures.includes('configuration');
	const hasExtensionNature = natures.includes('extension');

	let isExtension = false;
	if (edtCfgHead) {
		isExtension =
			hasExtensionNature ||
			Boolean(pmf?.baseProject) ||
			(!hasConfigNature && edtCfgHead.isExtension);
	} else if (designerHead || designerSrcCfHead) {
		isExtension = Boolean((designerHead ?? designerSrcCfHead)?.isExtension);
	} else if (hasExtensionNature || Boolean(pmf?.baseProject)) {
		isExtension = true;
	}

	let kind: 'edt' | 'designer' | 'onec';
	if (hasDirectEdtMarker || (isExternal && extInspect.format === 'edt')) {
		kind = 'edt';
	} else if (hasDirectDesignerMarker || (isExternal && extInspect.format === 'designer')) {
		kind = 'designer';
	} else if (winProj?.kind) {
		kind = winProj.kind;
	} else if (linkedInfobase || envMap) {
		kind = 'onec';
	} else {
		return undefined;
	}

	let role: RawProjectRecord['role'];
	if (isExternal) {
		role = 'external';
	} else if (isExtension) {
		role = 'extension';
	} else if (hasDirectConfig || Boolean(edtCfgHead || designerHead || designerSrcCfHead)) {
		role = 'mainConfig';
	} else {
		role = 'container';
	}

	let srcDir: string | undefined;
	if (edtCfgHead) {
		srcDir = normalizeSolutionPath(path.join(root, 'src'));
	} else if (designerHead) {
		srcDir = root;
	} else if (designerSrcCfHead) {
		srcDir = normalizeSolutionPath(path.join(root, 'src', 'cf'));
	}

	const markerMeta = edtCfgHead ?? designerHead ?? designerSrcCfHead;
	const configurationName = markerMeta?.name?.trim() || winProj?.configuration?.name?.trim() || undefined;
	const version = markerMeta?.version?.trim() || winProj?.configuration?.version?.trim() || undefined;
	const edtProjectName = dotProject?.projectName || winProj?.edtProjectName;
	const runtimeVersion = pmf?.runtimeVersion || winProj?.runtimeVersion;
	const baseProject = pmf?.baseProject || winProj?.baseProject;

	const workspaceFolderRoot = context.workspaceFolders.find((wf) => sameSolutionPath(wf, root));
	const inWindow = winProj !== undefined || workspaceFolderRoot !== undefined;
	const isCurrent = context.currentKey === key;
	const isFavorite = context.favoriteKeys.has(key);

	return {
		root,
		key,
		kind,
		role,
		hasDirectConfig: Boolean(edtCfgHead || designerHead || designerSrcCfHead || hasConfigNature || hasExtensionNature || pmf !== undefined),
		hasDotProject: dirScan.hasDotProject,
		hasPmf: pmf !== undefined,
		hasMetadataDir: dirScan.hasMetadataDir,
		...(srcDir ? { srcDir } : {}),
		...(edtProjectName ? { edtProjectName } : {}),
		...(configurationName ? { configurationName } : {}),
		...(version ? { version } : {}),
		...(runtimeVersion ? { runtimeVersion } : {}),
		...(baseProject ? { baseProject } : {}),
		...(linkedInfobase ? { linkedInfobase } : {}),
		...(extInspect.kind ? { externalKind: extInspect.kind } : {}),
		...(extInspect.format ? { externalFormat: extInspect.format } : {}),
		...(envProjectRoot ? { envProjectRoot } : {}),
		inWindow,
		isCurrent,
		isFavorite,
		...(workspaceFolderRoot ? { workspaceFolderRoot: normalizeSolutionPath(workspaceFolderRoot) } : {}),
	};
}

/**
 * Быстро проверяет наличие вложенных проектов внутри каталога `root` на глубине `1..3`
 * (и `src/cfe/*` у корневого проекта), не заходя внутрь `src/`, `.git`, `.metadata`, `node_modules` и т.д.
 */
async function discoverNestedRoots(root: string, statMemo?: StatMemo): Promise<string[]> {
	const discovered: string[] = [];
	const seen = new Set<string>();

	const addRoot = (candidate: string): void => {
		const norm = normalizeSolutionPath(candidate);
		const k = solutionPathKey(norm);
		if (!seen.has(k)) {
			seen.add(k);
			discovered.push(norm);
		}
	};

	const isDirectProject = async (dir: string, scan: CachedDirScan): Promise<boolean> => {
		if (scan.hasDesignerXml) {
			return true;
		}
		if (scan.hasDtInf && (await statMtimeMs(path.join(dir, PMF_REL_PATH), statMemo)) !== undefined) {
			return true;
		}
		if (scan.hasDotProject) {
			const dot = await readDotProjectCached(dir, statMemo);
			if (dot?.hasEdtNature) {
				return true;
			}
		}
		if (scan.hasSrc) {
			if ((await statMtimeMs(path.join(dir, EDT_CFG_MARKER), statMemo)) !== undefined) {
				return true;
			}
			if ((await statMtimeMs(path.join(dir, DESIGNER_SRC_CF_MARKER), statMemo)) !== undefined) {
				return true;
			}
			const ext = await inspectExternalObjectsCached(dir, scan, statMemo);
			if (ext.hasExternal) {
				return true;
			}
		}
		const extRoot = await inspectExternalObjectsCached(dir, scan, statMemo);
		return extRoot.hasExternal;
	};

	const walk = async (dir: string, depth: number): Promise<void> => {
		const scan = await inspectDirCached(dir, statMemo);
		if (!scan) {
			return;
		}
		if (depth > 0) {
			const direct = await isDirectProject(dir, scan);
			if (direct) {
				addRoot(dir);
				// Если проект сам содержит `src/cfe`, подхватить вложенные CFE (на глубине +2)
				if (scan.hasSrc && depth + 2 <= MAX_SCAN_DEPTH) {
					const cfeDir = path.join(dir, 'src', 'cfe');
					const cfeScan = await inspectDirCached(cfeDir, statMemo);
					if (cfeScan) {
						for (const cfeChild of cfeScan.children) {
							addRoot(cfeChild);
						}
					}
				}
				return;
			}
		} else if (scan.hasSrc) {
			// Для корня самого решения тоже проверяем `src/cfe`
			const cfeDir = path.join(dir, 'src', 'cfe');
			const cfeScan = await inspectDirCached(cfeDir, statMemo);
			if (cfeScan) {
				for (const cfeChild of cfeScan.children) {
					addRoot(cfeChild);
				}
			}
		}

		if (depth >= MAX_SCAN_DEPTH) {
			return;
		}

		for (const child of scan.children) {
			await walk(child, depth + 1);
		}
	};

	await walk(root, 0);
	return discovered;
}

function resolveBaseProjectMatch(
	ext: RawProjectRecord,
	candidates: readonly ProjectSolutionGroup[]
): ProjectSolutionGroup | undefined {
	const baseName = ext.baseProject?.trim();
	if (baseName) {
		const identifiers = (sol: ProjectSolutionGroup): string[] =>
			[
				sol.edtProjectName,
				sol.configurationName,
				path.basename(sol.configRoot),
				path.basename(sol.solutionRoot),
				sol.name,
			]
				.map((v) => v?.trim() ?? '')
				.filter((v) => v.length > 0);

		const exact = candidates.find((sol) => identifiers(sol).includes(baseName));
		if (exact) {
			return exact;
		}
		const lower = baseName.toLowerCase();
		const ci = candidates.find((sol) => identifiers(sol).some((id) => id.toLowerCase() === lower));
		if (ci) {
			return ci;
		}
	}

	// Физическая вложенность в solutionRoot (если Base-Project не указывает на другое известное решение)
	const containing = candidates
		.filter((sol) => isStrictlyUnderPath(ext.root, sol.solutionRoot))
		.sort((a, b) => b.solutionRoot.length - a.solutionRoot.length);

	if (containing.length > 0) {
		if (!baseName) {
			return containing[0];
		}
		// Если Base-Project указан, но ни одно решение не совпало, всё равно привязываем к физическому родителю-контейнеру
		// только если нет конфликта — иначе остаётся привязанным к родительскому решению контейнера
		return containing[0];
	}

	return undefined;
}

function makeExtensionItem(ext: RawProjectRecord): ProjectExtensionItem {
	return {
		id: ext.key,
		root: ext.root,
		...(ext.srcDir ? { srcDir: ext.srcDir } : {}),
		name: ext.edtProjectName || ext.configurationName || path.basename(ext.root),
		...(ext.edtProjectName ? { edtProjectName: ext.edtProjectName } : {}),
		...(ext.configurationName ? { configurationName: ext.configurationName } : {}),
		...(ext.version ? { version: ext.version } : {}),
		...(ext.runtimeVersion ? { runtimeVersion: ext.runtimeVersion } : {}),
		...(ext.baseProject ? { baseProject: ext.baseProject } : {}),
		format: ext.kind === 'designer' ? 'designer' : 'edt',
		isCurrent: ext.isCurrent,
		isFavorite: ext.isFavorite,
		...(ext.linkedInfobase ? { linkedInfobase: ext.linkedInfobase } : {}),
	};
}

function makeExternalItem(ext: RawProjectRecord): ProjectExternalItem {
	return {
		id: ext.key,
		root: ext.root,
		name: ext.edtProjectName || ext.configurationName || path.basename(ext.root),
		kind: ext.externalKind ?? 'processor',
		format: ext.externalFormat ?? (ext.kind === 'designer' ? 'designer' : 'edt'),
		...(ext.runtimeVersion ? { runtimeVersion: ext.runtimeVersion } : {}),
	};
}

async function computeIsFlatEdtProject(
	solutionRoot: string,
	configRoot: string,
	hasDotProject: boolean,
	hasPmf: boolean,
	hasMetadataDir: boolean,
	hasNestedSubProjects: boolean,
	statMemo?: StatMemo
): Promise<boolean> {
	if (!hasDotProject) {
		return false;
	}
	const hasDirectMarker =
		hasPmf || (await statMtimeMs(path.join(solutionRoot, EDT_CFG_MARKER), statMemo)) !== undefined;
	if (!hasDirectMarker) {
		return false;
	}
	if (hasMetadataDir) {
		return true;
	}
	if (sameSolutionPath(solutionRoot, configRoot) && !hasNestedSubProjects) {
		const parentDir = path.dirname(path.resolve(solutionRoot));
		const parentHasMetadata =
			parentDir !== path.resolve(solutionRoot) &&
			(await statMtimeMs(path.join(parentDir, '.metadata'), statMemo)) !== undefined;
		return !parentHasMetadata;
	}
	return false;
}

function compareSolutions(a: ProjectSolutionGroup, b: ProjectSolutionGroup): number {
	const aActive = a.isCurrent || a.hasCurrentChild === true;
	const bActive = b.isCurrent || b.hasCurrentChild === true;
	if (aActive !== bActive) {
		return aActive ? -1 : 1;
	}
	if (a.isCurrent !== b.isCurrent) {
		return a.isCurrent ? -1 : 1;
	}
	if (a.inWindow !== b.inWindow) {
		return a.inWindow ? -1 : 1;
	}
	if (a.isFavorite !== b.isFavorite) {
		return a.isFavorite ? -1 : 1;
	}
	const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
	if (byName !== 0) {
		return byName;
	}
	return a.solutionRoot.localeCompare(b.solutionRoot, undefined, { sensitivity: 'base' });
}

/**
 * Строит дедуплицированную иерархическую модель решений 1С из проектов окна и корней на диске.
 */
export async function buildProjectSolutionsModel(
	input: BuildSolutionsModelInput
): Promise<SolutionsModelSnapshot> {
	const startedAt = performance.now();

	const windowByKey = new Map<string, WindowProjectInput>();
	for (const proj of input.windowProjects) {
		const key = solutionPathKey(proj.root);
		if (!windowByKey.has(key)) {
			windowByKey.set(key, proj);
		}
	}

	const favoriteKeys = new Set(input.favoriteRoots.map(solutionPathKey));
	const currentKey = input.currentProjectRoot ? solutionPathKey(input.currentProjectRoot) : undefined;
	const workspaceFolders = input.workspaceFolderRoots.map(normalizeSolutionPath);

	// 1. Сбор исходных корней (окно + диск + вложенные глубины 1..3 + .env)
	const seedRoots = new Map<string, string>();
	for (const proj of input.windowProjects) {
		const norm = normalizeSolutionPath(proj.root);
		seedRoots.set(solutionPathKey(norm), norm);
	}
	for (const root of input.diskProjectRoots) {
		if (!root) {
			continue;
		}
		const norm = normalizeSolutionPath(root);
		seedRoots.set(solutionPathKey(norm), norm);
	}

	const statMemo: StatMemo = new Map();
	const allCandidateRoots = new Map<string, string>(seedRoots);
	const nestedBatches = await Promise.all(
		[...seedRoots.values()].map(async (root) => {
			const nested = await discoverNestedRoots(root, statMemo);
			const rootScan = await inspectDirCached(root, statMemo);
			if (!rootScan?.hasDotEnv) {
				return nested;
			}
			const envMap = await readDotEnvCached(root, statMemo);
			const envTarget = envMap ? await resolveEnvProjectRoot(root, envMap, statMemo) : undefined;
			return envTarget ? [...nested, envTarget] : nested;
		})
	);
	for (const batch of nestedBatches) {
		for (const root of batch) {
			const key = solutionPathKey(root);
			if (!allCandidateRoots.has(key)) {
				allCandidateRoots.set(key, root);
			}
		}
	}

	// 2. Асинхронная инспекция всех кандидатов
	const inspected = await Promise.all(
		[...allCandidateRoots.values()].map((root) =>
			inspectProjectRoot(
				root,
				{
					windowByKey,
					favoriteKeys,
					currentKey,
					workspaceFolders,
				},
				statMemo
			)
		)
	);
	const records = inspected.filter((item): item is RawProjectRecord => item !== undefined);

	// Дополнительно добавить корни из .env, если они ещё не в списке
	const recordByKey = new Map<string, RawProjectRecord>(records.map((r) => [r.key, r]));
	const extraEnvRoots = records
		.map((r) => r.envProjectRoot)
		.filter((p): p is string => typeof p === 'string' && p.length > 0)
		.filter((p) => !recordByKey.has(solutionPathKey(p)));
	if (extraEnvRoots.length > 0) {
		const extraInspected = await Promise.all(
			extraEnvRoots.map((root) =>
				inspectProjectRoot(
					root,
					{
						windowByKey,
						favoriteKeys,
						currentKey,
						workspaceFolders,
					},
					statMemo
				)
			)
		);
		for (const r of extraInspected) {
			if (r && !recordByKey.has(r.key)) {
				recordByKey.set(r.key, r);
				records.push(r);
			}
		}
	}

	const containers = records.filter((r) => r.role === 'container');
	const mainConfigs = records.filter((r) => r.role === 'mainConfig');
	const extensions = records.filter((r) => r.role === 'extension');
	const externals = records.filter((r) => r.role === 'external');

	// 3. Схлопывание: Контейнер A + единственная вложенная основная конфигурация B
	const collapsedConfigKeys = new Set<string>();
	const collapsedContainerKeys = new Set<string>();

	interface MutableSolution {
		solutionRoot: string;
		configRoot: string;
		srcDir?: string;
		name: string;
		configurationName?: string;
		edtProjectName?: string;
		kind: 'edt' | 'designer' | 'onec';
		version?: string;
		runtimeVersion?: string;
		linkedInfobase?: LinkedInfobaseSummary;
		inWindow: boolean;
		isCurrent: boolean;
		hasCurrentChild?: boolean;
		isFavorite: boolean;
		hasDotProject: boolean;
		hasPmf: boolean;
		hasMetadataDir: boolean;
		workspaceFolderRoot?: string;
		extensions: ProjectExtensionItem[];
		externals: ProjectExternalItem[];
	}

	const solutions: MutableSolution[] = [];

	// Сортируем контейнеры от самого глубокого к более общему, чтобы внутренние контейнеры схлопнулись первыми
	const sortedContainers = [...containers].sort((a, b) => b.root.length - a.root.length);
	for (const container of sortedContainers) {
		const nestedConfigs = mainConfigs.filter(
			(cfg) => !collapsedConfigKeys.has(cfg.key) && isStrictlyUnderPath(cfg.root, container.root)
		);
		if (nestedConfigs.length === 1) {
			const cfg = nestedConfigs[0];
			collapsedConfigKeys.add(cfg.key);
			collapsedContainerKeys.add(container.key);

			const isCurrent =
				container.isCurrent ||
				cfg.isCurrent ||
				(currentKey !== undefined && (container.key === currentKey || cfg.key === currentKey));
			const inWindow =
				container.inWindow ||
				cfg.inWindow ||
				workspaceFolders.some(
					(wf) => sameSolutionPath(wf, container.root) || sameSolutionPath(wf, cfg.root)
				);

			solutions.push({
				solutionRoot: container.root,
				configRoot: cfg.root,
				...(cfg.srcDir ? { srcDir: cfg.srcDir } : {}),
				name: cfg.edtProjectName || path.basename(cfg.root) || cfg.configurationName || path.basename(container.root),
				...(cfg.configurationName ? { configurationName: cfg.configurationName } : {}),
				...(cfg.edtProjectName ? { edtProjectName: cfg.edtProjectName } : {}),
				kind: cfg.kind,
				...(cfg.version ? { version: cfg.version } : {}),
				...(cfg.runtimeVersion ? { runtimeVersion: cfg.runtimeVersion } : {}),
				...(cfg.linkedInfobase ?? container.linkedInfobase
					? { linkedInfobase: cfg.linkedInfobase ?? container.linkedInfobase }
					: {}),
				inWindow,
				isCurrent,
				isFavorite: container.isFavorite || cfg.isFavorite,
				hasDotProject: container.hasDotProject,
				hasPmf: container.hasPmf,
				hasMetadataDir: container.hasMetadataDir,
				workspaceFolderRoot: cfg.workspaceFolderRoot ?? container.workspaceFolderRoot,
				extensions: [],
				externals: [],
			});
		}
	}

	// Оставшиеся основные конфигурации (не схлопнутые с контейнером, включая монорепозитории)
	for (const cfg of mainConfigs) {
		if (collapsedConfigKeys.has(cfg.key)) {
			continue;
		}
		solutions.push({
			solutionRoot: cfg.root,
			configRoot: cfg.root,
			...(cfg.srcDir ? { srcDir: cfg.srcDir } : {}),
			name: cfg.edtProjectName || path.basename(cfg.root) || cfg.configurationName || cfg.root,
			...(cfg.configurationName ? { configurationName: cfg.configurationName } : {}),
			...(cfg.edtProjectName ? { edtProjectName: cfg.edtProjectName } : {}),
			kind: cfg.kind,
			...(cfg.version ? { version: cfg.version } : {}),
			...(cfg.runtimeVersion ? { runtimeVersion: cfg.runtimeVersion } : {}),
			...(cfg.linkedInfobase ? { linkedInfobase: cfg.linkedInfobase } : {}),
			inWindow: cfg.inWindow,
			isCurrent: cfg.isCurrent,
			isFavorite: cfg.isFavorite,
			hasDotProject: cfg.hasDotProject,
			hasPmf: cfg.hasPmf,
			hasMetadataDir: cfg.hasMetadataDir,
			workspaceFolderRoot: cfg.workspaceFolderRoot,
			extensions: [],
			externals: [],
		});
	}

	// Оставшиеся чистые `onec`-контейнеры без вложенных конфигураций (например, проект только с .agt/infobase-links.json)
	for (const container of containers) {
		if (collapsedContainerKeys.has(container.key)) {
			continue;
		}
		const hasAnyNestedConfig = mainConfigs.some((cfg) => isStrictlyUnderPath(cfg.root, container.root));
		if (hasAnyNestedConfig) {
			continue;
		}
		solutions.push({
			solutionRoot: container.root,
			configRoot: container.root,
			name: path.basename(container.root) || container.root,
			kind: container.kind,
			...(container.linkedInfobase ? { linkedInfobase: container.linkedInfobase } : {}),
			inWindow: container.inWindow,
			isCurrent: container.isCurrent,
			isFavorite: container.isFavorite,
			hasDotProject: container.hasDotProject,
			hasPmf: container.hasPmf,
			hasMetadataDir: container.hasMetadataDir,
			workspaceFolderRoot: container.workspaceFolderRoot,
			extensions: [],
			externals: [],
		});
	}

	// 4. Группировка CFE-расширений под решениями (или создание самостоятельного узла для сиротских CFE)
	const provisionalSolutions: ProjectSolutionGroup[] = solutions.map((s) => ({
		id: solutionPathKey(s.configRoot),
		solutionRoot: s.solutionRoot,
		configRoot: s.configRoot,
		...(s.srcDir ? { srcDir: s.srcDir } : {}),
		name: s.name,
		...(s.configurationName ? { configurationName: s.configurationName } : {}),
		...(s.edtProjectName ? { edtProjectName: s.edtProjectName } : {}),
		kind: s.kind,
		...(s.version ? { version: s.version } : {}),
		...(s.runtimeVersion ? { runtimeVersion: s.runtimeVersion } : {}),
		...(s.linkedInfobase ? { linkedInfobase: s.linkedInfobase } : {}),
		inWindow: s.inWindow,
		isCurrent: s.isCurrent,
		isFavorite: s.isFavorite,
		isFlatEdtProject: false,
		...(s.workspaceFolderRoot ? { workspaceFolderRoot: s.workspaceFolderRoot } : {}),
		extensions: s.extensions,
		externals: s.externals,
	}));

	for (const ext of extensions) {
		const target = resolveBaseProjectMatch(ext, provisionalSolutions);
		const extItem = makeExtensionItem(ext);
		if (target) {
			const idx = provisionalSolutions.indexOf(target);
			const mutable = solutions[idx];
			mutable.extensions.push(extItem);
			if (ext.inWindow) {
				mutable.inWindow = true;
			}
			if (ext.isCurrent) {
				mutable.hasCurrentChild = true;
			}
		} else {
			// Самостоятельное расширение (без найденной базовой конфигурации)
			solutions.push({
				solutionRoot: ext.root,
				configRoot: ext.root,
				...(ext.srcDir ? { srcDir: ext.srcDir } : {}),
				name: ext.edtProjectName || path.basename(ext.root) || ext.configurationName || ext.root,
				...(ext.configurationName ? { configurationName: ext.configurationName } : {}),
				...(ext.edtProjectName ? { edtProjectName: ext.edtProjectName } : {}),
				kind: ext.kind,
				...(ext.version ? { version: ext.version } : {}),
				...(ext.runtimeVersion ? { runtimeVersion: ext.runtimeVersion } : {}),
				...(ext.linkedInfobase ? { linkedInfobase: ext.linkedInfobase } : {}),
				inWindow: ext.inWindow,
				isCurrent: ext.isCurrent,
				isFavorite: ext.isFavorite,
				hasDotProject: ext.hasDotProject,
				hasPmf: ext.hasPmf,
				hasMetadataDir: ext.hasMetadataDir,
				workspaceFolderRoot: ext.workspaceFolderRoot,
				extensions: [extItem],
				externals: [],
			});
		}
	}

	// 5. Группировка внешних обработок и отчётов (EPF/ERF)
	for (const extObj of externals) {
		const containing = solutions
			.filter((s) => isStrictlyUnderPath(extObj.root, s.solutionRoot) || sameSolutionPath(extObj.root, s.solutionRoot))
			.sort((a, b) => b.solutionRoot.length - a.solutionRoot.length)[0];
		const extItem = makeExternalItem(extObj);
		if (containing) {
			containing.externals.push(extItem);
			if (extObj.inWindow) {
				containing.inWindow = true;
			}
			if (extObj.isCurrent) {
				containing.hasCurrentChild = true;
			}
		} else {
			solutions.push({
				solutionRoot: extObj.root,
				configRoot: extObj.root,
				name: extItem.name,
				kind: extObj.kind,
				...(extObj.runtimeVersion ? { runtimeVersion: extObj.runtimeVersion } : {}),
				...(extObj.linkedInfobase ? { linkedInfobase: extObj.linkedInfobase } : {}),
				inWindow: extObj.inWindow,
				isCurrent: extObj.isCurrent,
				isFavorite: extObj.isFavorite,
				hasDotProject: extObj.hasDotProject,
				hasPmf: extObj.hasPmf,
				hasMetadataDir: extObj.hasMetadataDir,
				workspaceFolderRoot: extObj.workspaceFolderRoot,
				extensions: [],
				externals: [extItem],
			});
		}
	}

	// 6. Финализация групп: сортировка дочерних списков, флаг isFlatEdtProject, дедупликация window vs disk
	const finalized: ProjectSolutionGroup[] = await Promise.all(
		solutions.map(async (s): Promise<ProjectSolutionGroup> => {
			const sortedExts = [...s.extensions].sort((a, b) =>
				a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
			);
			const sortedExternals = [...s.externals].sort((a, b) =>
				a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
			);
			const hasNestedSubProjects = !sameSolutionPath(s.solutionRoot, s.configRoot);
			const isFlat = await computeIsFlatEdtProject(
				s.solutionRoot,
				s.configRoot,
				s.hasDotProject,
				s.hasPmf,
				s.hasMetadataDir,
				hasNestedSubProjects,
				statMemo
			);
			return {
				id: solutionPathKey(s.configRoot),
				solutionRoot: s.solutionRoot,
				configRoot: s.configRoot,
				...(s.srcDir ? { srcDir: s.srcDir } : {}),
				name: s.name,
				...(s.configurationName ? { configurationName: s.configurationName } : {}),
				...(s.edtProjectName ? { edtProjectName: s.edtProjectName } : {}),
				kind: s.kind,
				...(s.version ? { version: s.version } : {}),
				...(s.runtimeVersion ? { runtimeVersion: s.runtimeVersion } : {}),
				...(s.linkedInfobase ? { linkedInfobase: s.linkedInfobase } : {}),
				inWindow: s.inWindow,
				isCurrent: s.isCurrent,
				...(s.hasCurrentChild ? { hasCurrentChild: true } : {}),
				isFavorite: s.isFavorite,
				isFlatEdtProject: isFlat,
				...(s.workspaceFolderRoot ? { workspaceFolderRoot: s.workspaceFolderRoot } : {}),
				extensions: sortedExts,
				externals: sortedExternals,
			};
		})
	);

	// Дедупликация по configRoot / solutionRoot
	const dedupedByKey = new Map<string, ProjectSolutionGroup>();
	for (const sol of finalized) {
		const k = solutionPathKey(sol.configRoot);
		const prev = dedupedByKey.get(k);
		if (!prev || (sol.inWindow && !prev.inWindow)) {
			dedupedByKey.set(k, sol);
		}
	}

	const dedupedSolutions = [...dedupedByKey.values()];
	const visibleWindow = dedupedSolutions.filter((s) => s.inWindow);
	const windowConfigKeys = new Set(visibleWindow.map((s) => solutionPathKey(s.configRoot)));
	const windowSolutionKeys = new Set(visibleWindow.map((s) => solutionPathKey(s.solutionRoot)));

	const diskCandidates = dedupedSolutions.filter(
		(s) =>
			!s.inWindow &&
			!windowConfigKeys.has(solutionPathKey(s.configRoot)) &&
			!windowSolutionKeys.has(solutionPathKey(s.solutionRoot))
	);

	const normalizedHidden = normalizeHiddenRoots(input.hiddenRoots);
	interface MutableHiddenSummary {
		solutionRoot: string;
		configRoot: string;
		name: string;
	}
	const hiddenEntries: MutableHiddenSummary[] = [];
	const hiddenSolutionKeys = new Set<string>();
	const visibleDisk: ProjectSolutionGroup[] = [];

	for (const sol of diskCandidates) {
		const isHidden =
			isHiddenRoot(sol.solutionRoot, normalizedHidden) ||
			isHiddenRoot(sol.configRoot, normalizedHidden) ||
			normalizedHidden.some((hr) => isStrictlyUnderPath(sol.solutionRoot, hr));
		if (isHidden) {
			const solKey = solutionPathKey(sol.solutionRoot);
			if (!hiddenSolutionKeys.has(solKey)) {
				hiddenSolutionKeys.add(solKey);
				hiddenEntries.push({
					solutionRoot: sol.solutionRoot,
					configRoot: sol.configRoot,
					name: sol.name,
				});
			}
		} else {
			visibleDisk.push(sol);
		}
	}

	const allSolutions = [...visibleWindow, ...visibleDisk].sort(compareSolutions);
	const windowSolutions = allSolutions.filter((s) => s.inWindow);
	const diskSolutions = allSolutions.filter((s) => !s.inWindow);

	const sortedHidden = [...normalizedHidden].sort((a, b) => a.length - b.length);
	for (const hr of sortedHidden) {
		if (windowSolutions.some((s) => sameSolutionPath(s.solutionRoot, hr) || sameSolutionPath(s.configRoot, hr))) {
			continue;
		}
		const existingMatch = hiddenEntries.find(
			(h) =>
				sameSolutionPath(h.solutionRoot, hr) ||
				sameSolutionPath(h.configRoot, hr) ||
				isStrictlyUnderPath(hr, h.solutionRoot)
		);
		if (existingMatch) {
			if (
				isStrictlyUnderPath(hr, existingMatch.solutionRoot) &&
				sameSolutionPath(existingMatch.configRoot, existingMatch.solutionRoot)
			) {
				existingMatch.configRoot = hr;
			}
			continue;
		}
		hiddenEntries.push({
			solutionRoot: hr,
			configRoot: hr,
			name: path.basename(hr) || hr,
		});
	}
	hiddenEntries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

	const hiddenSolutions: readonly HiddenProjectSummary[] = hiddenEntries.map((h) => ({
		solutionRoot: h.solutionRoot,
		configRoot: h.configRoot,
		name: h.name,
	}));

	const uniqueExtKeys = new Set<string>();
	for (const sol of allSolutions) {
		for (const ext of sol.extensions) {
			uniqueExtKeys.add(solutionPathKey(ext.root));
		}
	}

	const favoriteCount = allSolutions.filter((s) => s.isFavorite).length;

	return {
		allSolutions,
		windowSolutions,
		diskSolutions,
		hiddenSolutions,
		hiddenCount: hiddenSolutions.length,
		totalCount: allSolutions.length,
		windowCount: windowSolutions.length,
		favoriteCount,
		extensionCount: uniqueExtKeys.size,
		buildDurationMs: Math.round((performance.now() - startedAt) * 100) / 100,
	};
}

// ============================================================================
// Безопасное решение открытия / переключения проекта
// ============================================================================

/**
 * Принимает решение, как открыть/переключить выбранный проект `targetPath` без
 * ложного вызова `vscode.openFolder` (который провоцирует диалог сохранения workspace)
 * и без ложного срабатывания по общей родительской папке `workspaceFolders`.
 */
export function decideProjectOpenAction(params: {
	readonly targetPath: string;
	readonly workspaceFolderRoots: readonly string[];
	readonly windowProjectRoots: readonly string[];
	readonly windowSolutions?: readonly WindowSolutionTarget[];
	readonly hasWorkspaceFile: boolean;
	readonly forceNewWindow?: boolean;
}): ProjectOpenDecision {
	const target = normalizeSolutionPath(params.targetPath);

	if (params.forceNewWindow === true) {
		return {
			action: 'openFolder',
			folderUriPath: target,
			forceNewWindow: true,
		};
	}

	const windowProjectSet = new Map<string, string>();
	for (const raw of params.windowProjectRoots) {
		const norm = normalizeSolutionPath(raw);
		windowProjectSet.set(solutionPathKey(norm), norm);
	}

	// 1. Точное или схлопнутое совпадение по windowSolutions (приоритет solutionRoot над configRoot)
	for (const sol of params.windowSolutions ?? []) {
		const configNorm = sol.configRoot ? normalizeSolutionPath(sol.configRoot) : undefined;
		const projectNorm = normalizeSolutionPath(sol.projectRoot);
		const solutionNorm = sol.solutionRoot ? normalizeSolutionPath(sol.solutionRoot) : undefined;

		const matchesConfig = configNorm !== undefined && sameSolutionPath(target, configNorm);
		const matchesProject = sameSolutionPath(target, projectNorm);
		const matchesSolution = solutionNorm !== undefined && sameSolutionPath(target, solutionNorm);

		if (matchesConfig || matchesProject || matchesSolution) {
			const preferred =
				(solutionNorm && windowProjectSet.get(solutionPathKey(solutionNorm))) ??
				(configNorm && windowProjectSet.get(solutionPathKey(configNorm))) ??
				windowProjectSet.get(solutionPathKey(projectNorm)) ??
				solutionNorm ??
				configNorm ??
				projectNorm;
			return {
				action: 'selectInWindow',
				targetRoot: preferred,
			};
		}
	}

	// 2. Прямое совпадение с одним из зарегистрированных проектов окна (включая дочерние CFE и solutionRoot)
	const exactWindowMatch = windowProjectSet.get(solutionPathKey(target));
	if (exactWindowMatch) {
		return { action: 'selectInWindow', targetRoot: exactWindowMatch };
	}

	// 3. Целевой путь является контейнером, внутри которого лежат реальные проекты из windowProjectRoots
	// (только если target не выше всех открытых папок рабочей области — иначе клик по родителю из окна
	//  дочернего CFE ошибочно оставил бы выбранным расширение вместо открытия родительского решения).
	const targetInsideWorkspaceFolder = params.workspaceFolderRoots.some((wf) => isSameOrUnderPath(target, wf));
	const nestedWindowProjects = targetInsideWorkspaceFolder
		? [...windowProjectSet.values()]
				.filter((winRoot) => isStrictlyUnderPath(winRoot, target))
				.sort((a, b) => a.length - b.length)
		: [];
	if (nestedWindowProjects.length > 0) {
		// Предпочитаем solutionRoot (если в windowProjectRoots), иначе configRoot, иначе projectRoot
		const matchingSol = (params.windowSolutions ?? []).find((sol) => {
			const candidates = [sol.solutionRoot, sol.configRoot, sol.projectRoot]
				.filter((p): p is string => Boolean(p))
				.map((p) => normalizeSolutionPath(p));
			return candidates.some((c) => isSameOrUnderPath(c, target) && windowProjectSet.has(solutionPathKey(c)));
		});
		let chosen: string | undefined;
		if (matchingSol) {
			for (const rawCandidate of [matchingSol.solutionRoot, matchingSol.configRoot, matchingSol.projectRoot]) {
				if (!rawCandidate) {
					continue;
				}
				const normCandidate = normalizeSolutionPath(rawCandidate);
				if (!isSameOrUnderPath(normCandidate, target)) {
					continue;
				}
				const winMatch = windowProjectSet.get(solutionPathKey(normCandidate));
				if (winMatch) {
					chosen = winMatch;
					break;
				}
			}
		}
		return {
			action: 'selectInWindow',
			targetRoot: chosen ?? nestedWindowProjects[0],
		};
	}

	// 4. В окне открыт несохранённый Untitled Multi-Root Workspace
	if (params.workspaceFolderRoots.length > 1 && !params.hasWorkspaceFile) {
		return {
			action: 'promptUntitledMultiRoot',
			folderUriPath: target,
		};
	}

	// 5. Иначе — стандартное открытие папки
	return {
		action: 'openFolder',
		folderUriPath: target,
		forceNewWindow: false,
	};
}
