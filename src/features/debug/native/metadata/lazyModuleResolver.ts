/**
 * Zero-scan startup, O(1) on-demand `.bsl` ↔ `RdbgModuleId` resolver for:
 * - 1C:EDT projects (`Configuration/Configuration.mdo` or `src/Configuration/Configuration.mdo`)
 * - Designer XML dumps (`Configuration.xml`)
 * - CFE extensions (EDT & Designer XML)
 * - External processors/reports (`.epf`/`.erf` matched by build URL)
 *
 * Optionally hooks into a warm `WorkspaceMetadataIndex` lookup for 0 disk reads on EDT objects.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module lazyModuleResolver
 */

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { NULL_UUID, type RdbgModuleId, type RdbgModuleType } from '../rdbg/rdbgTypes';
import {
	MODULE_PROPERTY_IDS,
	defaultEdtBslFileName,
	metadataFolderFromPresentationKind,
	resolveModulePropertyId,
} from './modulePropertyIds';

export type ProjectSourceFormat = 'edt' | 'designer';

export interface ExternalMetadataIndexHit {
	readonly sourceId: string;
	readonly sourceKind: string;
	readonly objectType: string;
	readonly name: string;
	readonly relativePath: string;
	readonly uuid: string;
}

/** Optional warm L1/L2 index lookup (wired to `WorkspaceMetadataIndex` inside VS Code). */
export interface ExternalMetadataIndexLookup {
	findByUuid(uuid: string): ExternalMetadataIndexHit | undefined;
	findByRelativePath(relativePath: string): ExternalMetadataIndexHit | undefined;
}

export interface LazyModuleResolverOptions {
	readonly rootProject: string;
	readonly extensions?: readonly string[];
	readonly externalFilesSrc?: readonly string[];
	readonly externalFilesBuilds?: readonly string[];
	readonly metadataIndexLookup?: ExternalMetadataIndexLookup;
	readonly onTrace?: (message: string) => void;
}

interface SourceRootEntry {
	readonly kind: 'main' | 'extension';
	readonly format: ProjectSourceFormat;
	readonly projectRoot: string;
	readonly sourcesDir: string;
	readonly normalizedSourcesDir: string;
	readonly configUuid: string;
	readonly extensionName?: string;
}

interface ExternalArtifactEntry {
	readonly format: ProjectSourceFormat;
	readonly name: string;
	readonly descriptorPath: string;
	readonly baseDir: string;
	readonly normalizedBaseDir: string;
	readonly url: string;
	readonly objectUuid: string;
	readonly forms: ReadonlyMap<string, string>;
	readonly commands: ReadonlyMap<string, string>;
}

interface CachedDescriptor {
	readonly mtimeMs: number;
	readonly objectUuid: string;
	readonly forms: Map<string, string>;
	readonly commands: Map<string, string>;
	readonly nested: Map<string, string>;
}

interface PresentationHint {
	readonly folder: string;
	readonly objectName: string;
	readonly childKind?: 'form' | 'command' | 'table' | 'cube' | 'dimensionTable';
	readonly childName?: string;
}

const UUID_ATTR_RE = /\buuid\s*=\s*"([0-9a-fA-F-]{36})"/;
const NAME_TAG_RE = /<name>([^<]+)<\/name>/;
const DESIGNER_NAME_TAG_RE = /<Name>([^<]+)<\/Name>/;
const HEADER_READ_BYTES = 4096;

function normalizePathKey(rawPath: string): string {
	let p = rawPath;
	if (p.startsWith('git:')) {
		try {
			const parsed = new URL(p);
			if (parsed.search) {
				const q = new URLSearchParams(parsed.search);
				const qPath = q.get('path');
				if (qPath) {
					p = qPath;
				} else {
					p = decodeURIComponent(parsed.pathname);
				}
			} else {
				p = decodeURIComponent(parsed.pathname);
			}
		} catch {
			// keep raw
		}
	} else if (p.startsWith('file://')) {
		try {
			const u = new URL(p);
			p = decodeURIComponent(u.pathname);
			if (/^\/[A-Za-z]:/.test(p)) {
				p = p.slice(1);
			}
		} catch {
			p = p.slice(7);
		}
	}
	const resolved = path.resolve(p).replace(/\\/g, '/');
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function toFileUrl(filePath: string): string {
	const normalized = path.resolve(filePath).replace(/\\/g, '/');
	return normalized.startsWith('/') ? `file://${normalized}` : `file://${normalized}`;
}

function readHeaderSync(filePath: string, bytes = HEADER_READ_BYTES): string | undefined {
	let fd: number | undefined;
	try {
		fd = fsSync.openSync(filePath, 'r');
		const buf = Buffer.allocUnsafe(bytes);
		const read = fsSync.readSync(fd, buf, 0, bytes, 0);
		return buf.subarray(0, read).toString('utf8');
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) {
			try {
				fsSync.closeSync(fd);
			} catch {
				// ignore close error
			}
		}
	}
}

function parseEdtHeaderMeta(filePath: string): { uuid: string; name: string } | undefined {
	const header = readHeaderSync(filePath);
	if (!header) {
		return undefined;
	}
	const uuidMatch = UUID_ATTR_RE.exec(header);
	const nameMatch = NAME_TAG_RE.exec(header);
	return {
		uuid: (uuidMatch?.[1] ?? NULL_UUID).toLowerCase(),
		name: nameMatch?.[1]?.trim() ?? '',
	};
}

function parseDesignerHeaderMeta(filePath: string): { uuid: string; name: string } | undefined {
	const header = readHeaderSync(filePath, 8192);
	if (!header) {
		return undefined;
	}
	const uuidMatch = UUID_ATTR_RE.exec(header);
	const nameMatch = DESIGNER_NAME_TAG_RE.exec(header);
	return {
		uuid: (uuidMatch?.[1] ?? NULL_UUID).toLowerCase(),
		name: nameMatch?.[1]?.trim() ?? '',
	};
}

/**
 * Extracts root `uuid` and top-level `<forms>`/`<commands>`/`<tables>`/`<cubes>`/`<dimensionTables>`
 * UUID maps from a single EDT `.mdo` file without building a DOM tree.
 */
function parseEdtDescriptorFull(filePath: string): CachedDescriptor | undefined {
	let stat: fsSync.Stats;
	let content: string;
	try {
		stat = fsSync.statSync(filePath);
		content = fsSync.readFileSync(filePath, 'utf8');
	} catch {
		return undefined;
	}
	const rootMatch = UUID_ATTR_RE.exec(content.slice(0, 2048));
	const objectUuid = (rootMatch?.[1] ?? NULL_UUID).toLowerCase();
	const forms = new Map<string, string>();
	const commands = new Map<string, string>();
	const nested = new Map<string, string>();

	const sectionRe = /<(forms|commands|tables|cubes|dimensionTables)\b[^>]*\buuid\s*=\s*"([0-9a-fA-F-]{36})"[^>]*>([\s\S]*?)<\/\1>/g;
	let match: RegExpExecArray | null;
	while ((match = sectionRe.exec(content)) !== null) {
		const tag = match[1];
		const uuid = match[2].toLowerCase();
		const body = match[3];
		const nameMatch = NAME_TAG_RE.exec(body);
		if (!nameMatch) {
			continue;
		}
		const name = nameMatch[1].trim();
		const key = name.toLowerCase();
		if (tag === 'forms') {
			forms.set(key, uuid);
		} else if (tag === 'commands') {
			commands.set(key, uuid);
		} else {
			nested.set(`${tag.toLowerCase()}:${key}`, uuid);
		}
	}

	return { mtimeMs: stat.mtimeMs, objectUuid, forms, commands, nested };
}

/**
 * Extracts root `uuid` and `<ChildObjects><Command>` UUIDs from a Designer XML metadata file
 * without building an XML DOM.
 */
function parseDesignerDescriptorFull(filePath: string): CachedDescriptor | undefined {
	let stat: fsSync.Stats;
	let content: string;
	try {
		stat = fsSync.statSync(filePath);
		content = fsSync.readFileSync(filePath, 'utf8');
	} catch {
		return undefined;
	}
	const rootMatch = UUID_ATTR_RE.exec(content.slice(0, 2048));
	const objectUuid = (rootMatch?.[1] ?? NULL_UUID).toLowerCase();
	const forms = new Map<string, string>();
	const commands = new Map<string, string>();
	const nested = new Map<string, string>();

	const cmdRe = /<Command\b[^>]*\buuid\s*=\s*"([0-9a-fA-F-]{36})"[^>]*>([\s\S]*?)<\/Command>/g;
	let match: RegExpExecArray | null;
	while ((match = cmdRe.exec(content)) !== null) {
		const uuid = match[1].toLowerCase();
		const nameMatch = DESIGNER_NAME_TAG_RE.exec(match[2]);
		if (nameMatch) {
			commands.set(nameMatch[1].trim().toLowerCase(), uuid);
		}
	}

	return { mtimeMs: stat.mtimeMs, objectUuid, forms, commands, nested };
}

function moduleKey(mod: RdbgModuleId): string {
	const ext = (mod.extensionName ?? '').toLowerCase();
	const url = (mod.url ?? '').toLowerCase();
	return `${mod.type}|${ext}|${url}|${mod.objectID.toLowerCase()}|${mod.propertyID.toLowerCase()}`;
}

function parsePresentationHint(presentation: string): PresentationHint | undefined {
	if (!presentation) {
		return undefined;
	}
	const cleaned = presentation.split(':')[0]?.trim() ?? '';
	if (!cleaned) {
		return undefined;
	}
	const parts = cleaned.split('.').map((s) => s.trim()).filter(Boolean);
	if (parts.length < 2) {
		return undefined;
	}
	const folder = metadataFolderFromPresentationKind(parts[0]);
	if (!folder) {
		return undefined;
	}
	const objectName = parts[1];
	if (parts.length >= 4) {
		const subKind = parts[2].toLowerCase();
		if (subKind === 'форма' || subKind === 'form') {
			return { folder, objectName, childKind: 'form', childName: parts[3] };
		}
		if (subKind === 'команда' || subKind === 'command') {
			return { folder, objectName, childKind: 'command', childName: parts[3] };
		}
		if (subKind === 'таблица' || subKind === 'table') {
			return { folder, objectName, childKind: 'table', childName: parts[3] };
		}
		if (subKind === 'куб' || subKind === 'cube') {
			return { folder, objectName, childKind: 'cube', childName: parts[3] };
		}
		if (subKind === 'таблицаизмерения' || subKind === 'dimensiontable') {
			return { folder, objectName, childKind: 'dimensionTable', childName: parts[3] };
		}
	}
	return { folder, objectName };
}

function detectSourceRoot(dir: string, kind: 'main' | 'extension'): SourceRootEntry | undefined {
	const resolved = path.resolve(dir);
	const edtCandidates = [
		path.join(resolved, 'src', 'Configuration', 'Configuration.mdo'),
		path.join(resolved, 'Configuration', 'Configuration.mdo'),
	];
	for (const candidate of edtCandidates) {
		if (fsSync.existsSync(candidate)) {
			const meta = parseEdtHeaderMeta(candidate);
			const sourcesDir = path.dirname(path.dirname(candidate));
			return {
				kind,
				format: 'edt',
				projectRoot: resolved,
				sourcesDir,
				normalizedSourcesDir: normalizePathKey(sourcesDir),
				configUuid: meta?.uuid ?? NULL_UUID,
				...(kind === 'extension' && meta?.name ? { extensionName: meta.name } : {}),
			};
		}
	}
	const designerCfg = path.join(resolved, 'Configuration.xml');
	if (fsSync.existsSync(designerCfg)) {
		const meta = parseDesignerHeaderMeta(designerCfg);
		return {
			kind,
			format: 'designer',
			projectRoot: resolved,
			sourcesDir: resolved,
			normalizedSourcesDir: normalizePathKey(resolved),
			configUuid: meta?.uuid ?? NULL_UUID,
			...(kind === 'extension' && meta?.name ? { extensionName: meta.name } : {}),
		};
	}
	return undefined;
}

/**
 * O(1) lazy module resolver with zero full-disk startup scan.
 */
export class LazyModuleResolver {
	private readonly sourceRoots: SourceRootEntry[] = [];
	private readonly mainRoot?: SourceRootEntry;
	private readonly extensionRoots: SourceRootEntry[] = [];
	private readonly externalArtifacts: ExternalArtifactEntry[] = [];
	private readonly descriptorCache = new Map<string, CachedDescriptor>();
	private readonly forwardCache = new Map<string, { mtimeMs: number; moduleID: RdbgModuleId }>();
	private readonly reverseCache = new Map<string, string>();
	private readonly reverseExternalUrlCache = new Map<string, string>();
	private readonly counterpartCache = new Map<string, string[]>();
	private readonly lookup?: ExternalMetadataIndexLookup;
	private readonly onTrace?: (message: string) => void;
	private reverseScanPromise?: Promise<void>;
	private reverseScanComplete = false;

	constructor(options: LazyModuleResolverOptions) {
		this.lookup = options.metadataIndexLookup;
		this.onTrace = options.onTrace;

		const main = detectSourceRoot(options.rootProject, 'main');
		if (main) {
			this.mainRoot = main;
			this.sourceRoots.push(main);
		}
		for (const extDir of options.extensions ?? []) {
			const ext = detectSourceRoot(extDir, 'extension');
			if (ext) {
				this.extensionRoots.push(ext);
				this.sourceRoots.push(ext);
			}
		}
		// Match deepest source root prefix first.
		this.sourceRoots.sort((a, b) => b.normalizedSourcesDir.length - a.normalizedSourcesDir.length);

		this.initExternalArtifacts(options.externalFilesSrc ?? [], options.externalFilesBuilds ?? []);
	}

	get hasMainConfiguration(): boolean {
		return this.mainRoot !== undefined;
	}

	get mainFormat(): ProjectSourceFormat | undefined {
		return this.mainRoot?.format;
	}

	get extensionNames(): string[] {
		return this.extensionRoots.map((e) => e.extensionName).filter((n): n is string => Boolean(n));
	}

	/** Normalizes a `.bsl` path (handles `file://`, `git:`, Windows slashes/casing). */
	static normalizePath(rawPath: string): string {
		return normalizePathKey(rawPath);
	}

	/**
	 * Resolves a local `.bsl` path to its RDBG `RdbgModuleId` on demand in O(1) (< 1 ms).
	 * Reads ONLY the owning `.mdo`/`.xml` file when not already cached.
	 */
	resolveModuleId(filePath: string): RdbgModuleId | undefined {
		const normPath = normalizePathKey(filePath);
		const fileMtime = safeMtimeMs(filePath);
		const cached = this.forwardCache.get(normPath);
		if (cached && cached.mtimeMs === fileMtime) {
			return cached.moduleID;
		}

		// 1) Check external artifacts first (usually deepest/explicit).
		const extHit = this.matchExternalArtifact(normPath);
		if (extHit) {
			const mod = this.resolveExternalModuleId(extHit, filePath, normPath);
			if (mod) {
				this.registerMapping(filePath, normPath, fileMtime, mod);
				return mod;
			}
		}

		// 2) Match main configuration or CFE extension.
		const root = this.matchSourceRoot(normPath);
		if (!root) {
			return undefined;
		}
		const mod =
			root.format === 'edt'
				? this.resolveEdtModuleId(root, filePath, normPath)
				: this.resolveDesignerModuleId(root, filePath, normPath);
		if (mod) {
			this.registerMapping(filePath, normPath, fileMtime, mod);
		}
		return mod;
	}

	/**
	 * Resolves an RDBG `RdbgModuleId` back to a local `.bsl` path.
	 * Uses: (1) in-memory map, (2) external URL map, (3) optional L1/L2 index,
	 * (4) `presentation` hint deterministic path lookup.
	 */
	resolveSourcePath(moduleID: RdbgModuleId, presentation = ''): string | undefined {
		if (moduleID.type === 'ExtMDModule' && moduleID.url) {
			const urlKey = `${moduleID.url.toLowerCase()}|${moduleID.propertyID.toLowerCase()}`;
			const byUrl = this.reverseExternalUrlCache.get(urlKey);
			if (byUrl) {
				return byUrl;
			}
		}

		const key = moduleKey(moduleID);
		const direct = this.reverseCache.get(key);
		if (direct) {
			return direct;
		}

		// Try configuration root modules directly (fast O(1)).
		const candidateRoot = this.selectRootForModule(moduleID);
		if (candidateRoot && moduleID.objectID.toLowerCase() === candidateRoot.configUuid) {
			const cfgFile = defaultEdtBslFileName(moduleID.propertyID);
			if (cfgFile) {
				const candidate =
					candidateRoot.format === 'edt'
						? path.join(candidateRoot.sourcesDir, 'Configuration', cfgFile)
						: path.join(candidateRoot.sourcesDir, 'Ext', cfgFile);
				if (fsSync.existsSync(candidate)) {
					this.reverseCache.set(key, candidate);
					return candidate;
				}
			}
		}

		// Try warm L1/L2 WorkspaceMetadataIndex lookup (0 disk scan!).
		if (this.lookup && candidateRoot?.format === 'edt') {
			const hit = this.lookup.findByUuid(moduleID.objectID);
			if (hit) {
				const fileName = defaultEdtBslFileName(moduleID.propertyID);
				if (fileName) {
					const relDir = hit.relativePath.replace(/\\/g, '/').replace(/\/[^/]+\.mdo$/i, '');
					const candidate = path.resolve(candidateRoot.projectRoot, relDir, fileName);
					if (fsSync.existsSync(candidate)) {
						this.reverseCache.set(key, candidate);
						return candidate;
					}
				}
			}
		}

		// Try deterministic path from StackItemViewInfoData.presentation hint (< 0.5 ms!).
		if (candidateRoot && presentation) {
			const hinted = this.resolveFromPresentationHint(candidateRoot, moduleID, presentation);
			if (hinted) {
				this.reverseCache.set(key, hinted);
				return hinted;
			}
		}

		return undefined;
	}

	/**
	 * Async variant of `resolveSourcePath`: if fast O(1) lookups miss, triggers a lazy
	 * bounded-concurrency header scan once in the background and re-checks.
	 */
	async resolveSourcePathAsync(moduleID: RdbgModuleId, presentation = ''): Promise<string | undefined> {
		const fast = this.resolveSourcePath(moduleID, presentation);
		if (fast) {
			return fast;
		}
		if (!this.reverseScanComplete) {
			await this.ensureReverseIndexBuilt();
			return this.resolveSourcePath(moduleID, presentation);
		}
		return undefined;
	}

	/** O(1) lookup for CFE extension counterparts sharing the same relative path as a base `.bsl`. */
	findExtensionCounterparts(baseBslPath: string): string[] {
		if (!this.mainRoot || this.extensionRoots.length === 0) {
			return [];
		}
		const normBase = normalizePathKey(baseBslPath);
		const cached = this.counterpartCache.get(normBase);
		if (cached) {
			return cached;
		}
		if (!normBase.startsWith(`${this.mainRoot.normalizedSourcesDir}/`)) {
			return [];
		}
		const rel = path.relative(this.mainRoot.sourcesDir, path.resolve(baseBslPath));
		const result: string[] = [];
		for (const ext of this.extensionRoots) {
			const candidate = path.join(ext.sourcesDir, rel);
			if (fsSync.existsSync(candidate)) {
				result.push(candidate);
			}
		}
		this.counterpartCache.set(normBase, result);
		return result;
	}

	/** Invalidates cached state when a metadata descriptor changes on disk. */
	clearCaches(): void {
		this.descriptorCache.clear();
		this.forwardCache.clear();
		this.counterpartCache.clear();
	}

	private registerMapping(filePath: string, normPath: string, mtimeMs: number, mod: RdbgModuleId): void {
		this.forwardCache.set(normPath, { mtimeMs, moduleID: mod });
		this.reverseCache.set(moduleKey(mod), path.resolve(filePath));
		if (mod.type === 'ExtMDModule' && mod.url) {
			this.reverseExternalUrlCache.set(
				`${mod.url.toLowerCase()}|${mod.propertyID.toLowerCase()}`,
				path.resolve(filePath)
			);
		}
	}

	private matchSourceRoot(normPath: string): SourceRootEntry | undefined {
		for (const root of this.sourceRoots) {
			if (normPath.startsWith(`${root.normalizedSourcesDir}/`)) {
				return root;
			}
		}
		return undefined;
	}

	private matchExternalArtifact(normPath: string): ExternalArtifactEntry | undefined {
		for (const art of this.externalArtifacts) {
			if (normPath.startsWith(`${art.normalizedBaseDir}/`)) {
				return art;
			}
		}
		return undefined;
	}

	private selectRootForModule(moduleID: RdbgModuleId): SourceRootEntry | undefined {
		if (moduleID.type === 'ExtensionModule' && moduleID.extensionName) {
			const lower = moduleID.extensionName.toLowerCase();
			return this.extensionRoots.find((e) => (e.extensionName ?? '').toLowerCase() === lower);
		}
		if (moduleID.type === 'ConfigModule') {
			return this.mainRoot;
		}
		return undefined;
	}

	private resolveExternalModuleId(
		art: ExternalArtifactEntry,
		filePath: string,
		normPath: string
	): RdbgModuleId | undefined {
		const rel = path.relative(art.baseDir, path.resolve(filePath)).replace(/\\/g, '/');
		const segs = rel.split('/');
		const fileName = segs[segs.length - 1] ?? '';

		const formIdx = segs.findIndex((s) => s.toLowerCase() === 'forms');
		if (formIdx >= 0 && formIdx + 1 < segs.length) {
			const formName = segs[formIdx + 1];
			let formUuid = art.forms.get(formName.toLowerCase());
			if (!formUuid && art.format === 'designer') {
				const formXml = path.join(art.baseDir, 'Forms', `${formName}.xml`);
				formUuid = parseDesignerHeaderMeta(formXml)?.uuid;
			}
			return {
				type: 'ExtMDModule',
				url: art.url,
				objectID: formUuid ?? art.objectUuid,
				propertyID: MODULE_PROPERTY_IDS.formModule,
			};
		}

		const cmdIdx = segs.findIndex((s) => s.toLowerCase() === 'commands');
		if (cmdIdx >= 0 && cmdIdx + 1 < segs.length) {
			const cmdName = segs[cmdIdx + 1];
			const cmdUuid = art.commands.get(cmdName.toLowerCase()) ?? art.objectUuid;
			return {
				type: 'ExtMDModule',
				url: art.url,
				objectID: cmdUuid,
				propertyID: MODULE_PROPERTY_IDS.commandModule,
			};
		}

		const propId = resolveModulePropertyId(fileName, undefined, normPath.includes('/forms/'), false);
		if (!propId) {
			return undefined;
		}
		return {
			type: 'ExtMDModule',
			url: art.url,
			objectID: art.objectUuid,
			propertyID: propId,
		};
	}

	private resolveEdtModuleId(
		root: SourceRootEntry,
		filePath: string,
		_normPath: string
	): RdbgModuleId | undefined {
		const rel = path.relative(root.sourcesDir, path.resolve(filePath)).replace(/\\/g, '/');
		const segs = rel.split('/').filter(Boolean);
		if (segs.length < 2) {
			return undefined;
		}
		const folder = segs[0];
		const fileName = segs[segs.length - 1];
		const moduleType: RdbgModuleType = root.kind === 'extension' ? 'ExtensionModule' : 'ConfigModule';
		const extField = root.kind === 'extension' && root.extensionName ? { extensionName: root.extensionName } : {};

		// Configuration root modules (`Configuration/SessionModule.bsl`, etc.)
		if (folder.toLowerCase() === 'configuration') {
			const propId = resolveModulePropertyId(fileName, folder, false, false);
			if (!propId) {
				return undefined;
			}
			return { type: moduleType, objectID: root.configUuid, propertyID: propId, ...extField };
		}

		if (segs.length < 3) {
			return undefined;
		}

		const objectName = segs[1];
		const mdoPath = path.join(root.sourcesDir, folder, objectName, `${objectName}.mdo`);
		const desc = this.getCachedEdtDescriptor(mdoPath);
		if (!desc) {
			return undefined;
		}

		// Nested ExternalDataSources: `ExternalDataSources/<EDS>/Tables/<Table>/ObjectModule.bsl`
		if (folder.toLowerCase() === 'externaldatasources' && segs.length >= 5) {
			const nestedKind = segs[2].toLowerCase();
			const nestedName = segs[3].toLowerCase();
			const nestedUuid = desc.nested.get(`${nestedKind}:${nestedName}`) ?? desc.objectUuid;
			const isForm = segs.length >= 7 && segs[4].toLowerCase() === 'forms';
			const propId = resolveModulePropertyId(fileName, folder, isForm, false);
			if (!propId) {
				return undefined;
			}
			return { type: moduleType, objectID: nestedUuid, propertyID: propId, ...extField };
		}

		// Object Form: `<Folder>/<Object>/Forms/<Form>/Module.bsl`
		if (segs.length >= 5 && segs[2].toLowerCase() === 'forms') {
			const formName = segs[3];
			const formUuid = desc.forms.get(formName.toLowerCase());
			if (!formUuid) {
				return undefined;
			}
			return {
				type: moduleType,
				objectID: formUuid,
				propertyID: MODULE_PROPERTY_IDS.formModule,
				...extField,
			};
		}

		// Object Command: `<Folder>/<Object>/Commands/<Command>/CommandModule.bsl`
		if (segs.length >= 5 && segs[2].toLowerCase() === 'commands') {
			const cmdName = segs[3];
			const cmdUuid = desc.commands.get(cmdName.toLowerCase());
			if (!cmdUuid) {
				return undefined;
			}
			return {
				type: moduleType,
				objectID: cmdUuid,
				propertyID: MODULE_PROPERTY_IDS.commandModule,
				...extField,
			};
		}

		// CommonForm / CommonCommand / ObjectModule / ManagerModule / RecordSetModule / CommonModule / etc.
		const isCommonForm = folder.toLowerCase() === 'commonforms';
		const isCommonCmd = folder.toLowerCase() === 'commoncommands';
		const propId = resolveModulePropertyId(fileName, folder, isCommonForm, isCommonCmd);
		if (!propId) {
			return undefined;
		}
		return {
			type: moduleType,
			objectID: desc.objectUuid,
			propertyID: propId,
			...extField,
		};
	}

	private resolveDesignerModuleId(
		root: SourceRootEntry,
		filePath: string,
		_normPath: string
	): RdbgModuleId | undefined {
		const rel = path.relative(root.sourcesDir, path.resolve(filePath)).replace(/\\/g, '/');
		const segs = rel.split('/').filter(Boolean);
		if (segs.length < 2) {
			return undefined;
		}
		const folder = segs[0];
		const fileName = segs[segs.length - 1];
		const moduleType: RdbgModuleType = root.kind === 'extension' ? 'ExtensionModule' : 'ConfigModule';
		const extField = root.kind === 'extension' && root.extensionName ? { extensionName: root.extensionName } : {};

		// Configuration root modules (`Ext/SessionModule.bsl`, etc.)
		if (folder.toLowerCase() === 'ext') {
			const propId = resolveModulePropertyId(fileName, folder, false, false);
			if (!propId) {
				return undefined;
			}
			return { type: moduleType, objectID: root.configUuid, propertyID: propId, ...extField };
		}

		if (segs.length < 3) {
			return undefined;
		}

		const objectName = segs[1];
		const xmlPath = path.join(root.sourcesDir, folder, `${objectName}.xml`);
		const desc = this.getCachedDesignerDescriptor(xmlPath);
		if (!desc) {
			return undefined;
		}

		// Object Form: `<Folder>/<Object>/Forms/<Form>/Ext/Form/Module.bsl`
		if (segs.length >= 5 && segs[2].toLowerCase() === 'forms') {
			const formName = segs[3];
			const formXml = path.join(root.sourcesDir, folder, objectName, 'Forms', `${formName}.xml`);
			const formMeta = parseDesignerHeaderMeta(formXml);
			if (!formMeta) {
				return undefined;
			}
			return {
				type: moduleType,
				objectID: formMeta.uuid,
				propertyID: MODULE_PROPERTY_IDS.formModule,
				...extField,
			};
		}

		// Object Command: `<Folder>/<Object>/Commands/<Command>/Ext/CommandModule.bsl`
		if (segs.length >= 5 && segs[2].toLowerCase() === 'commands') {
			const cmdName = segs[3];
			const cmdUuid = desc.commands.get(cmdName.toLowerCase());
			if (!cmdUuid) {
				return undefined;
			}
			return {
				type: moduleType,
				objectID: cmdUuid,
				propertyID: MODULE_PROPERTY_IDS.commandModule,
				...extField,
			};
		}

		const isCommonForm = folder.toLowerCase() === 'commonforms';
		const isCommonCmd = folder.toLowerCase() === 'commoncommands';
		const propId = resolveModulePropertyId(fileName, folder, isCommonForm, isCommonCmd);
		if (!propId) {
			return undefined;
		}
		return {
			type: moduleType,
			objectID: desc.objectUuid,
			propertyID: propId,
			...extField,
		};
	}

	private resolveFromPresentationHint(
		root: SourceRootEntry,
		moduleID: RdbgModuleId,
		presentation: string
	): string | undefined {
		const hint = parsePresentationHint(presentation);
		if (!hint) {
			return undefined;
		}
		const targetUuid = moduleID.objectID.toLowerCase();
		const propFile = defaultEdtBslFileName(moduleID.propertyID);
		if (!propFile) {
			return undefined;
		}

		if (root.format === 'edt') {
			let candidate: string;
			if (hint.childKind === 'form' && hint.childName) {
				candidate = path.join(root.sourcesDir, hint.folder, hint.objectName, 'Forms', hint.childName, 'Module.bsl');
			} else if (hint.childKind === 'command' && hint.childName) {
				candidate = path.join(
					root.sourcesDir,
					hint.folder,
					hint.objectName,
					'Commands',
					hint.childName,
					'CommandModule.bsl'
				);
			} else if (hint.childKind === 'table' && hint.childName) {
				candidate = path.join(root.sourcesDir, hint.folder, hint.objectName, 'Tables', hint.childName, propFile);
			} else if (hint.childKind === 'cube' && hint.childName) {
				candidate = path.join(root.sourcesDir, hint.folder, hint.objectName, 'Cubes', hint.childName, propFile);
			} else {
				candidate = path.join(root.sourcesDir, hint.folder, hint.objectName, propFile);
			}
			if (fsSync.existsSync(candidate)) {
				const resolved = this.resolveModuleId(candidate);
				if (!resolved || resolved.objectID.toLowerCase() === targetUuid) {
					return candidate;
				}
			}
		} else {
			let candidate: string;
			if (hint.childKind === 'form' && hint.childName) {
				candidate = path.join(
					root.sourcesDir,
					hint.folder,
					hint.objectName,
					'Forms',
					hint.childName,
					'Ext',
					'Form',
					'Module.bsl'
				);
			} else if (hint.childKind === 'command' && hint.childName) {
				candidate = path.join(
					root.sourcesDir,
					hint.folder,
					hint.objectName,
					'Commands',
					hint.childName,
					'Ext',
					'CommandModule.bsl'
				);
			} else {
				candidate = path.join(root.sourcesDir, hint.folder, hint.objectName, 'Ext', propFile);
			}
			if (fsSync.existsSync(candidate)) {
				return candidate;
			}
		}
		return undefined;
	}

	private getCachedEdtDescriptor(mdoPath: string): CachedDescriptor | undefined {
		const norm = normalizePathKey(mdoPath);
		const mtime = safeMtimeMs(mdoPath);
		if (mtime < 0) {
			return undefined;
		}
		const cached = this.descriptorCache.get(norm);
		if (cached && cached.mtimeMs === mtime) {
			return cached;
		}
		const parsed = parseEdtDescriptorFull(mdoPath);
		if (parsed) {
			this.descriptorCache.set(norm, parsed);
		}
		return parsed;
	}

	private getCachedDesignerDescriptor(xmlPath: string): CachedDescriptor | undefined {
		const norm = normalizePathKey(xmlPath);
		const mtime = safeMtimeMs(xmlPath);
		if (mtime < 0) {
			return undefined;
		}
		const cached = this.descriptorCache.get(norm);
		if (cached && cached.mtimeMs === mtime) {
			return cached;
		}
		const parsed = parseDesignerDescriptorFull(xmlPath);
		if (parsed) {
			this.descriptorCache.set(norm, parsed);
		}
		return parsed;
	}

	private initExternalArtifacts(srcDirs: readonly string[], buildDirs: readonly string[]): void {
		if (srcDirs.length === 0 || buildDirs.length === 0) {
			return;
		}
		const buildUrlByName = new Map<string, string>();
		for (const buildDir of buildDirs) {
			try {
				if (!fsSync.existsSync(buildDir)) {
					continue;
				}
				for (const entry of fsSync.readdirSync(buildDir, { withFileTypes: true })) {
					if (!entry.isFile()) {
						continue;
					}
					const lower = entry.name.toLowerCase();
					if (!lower.endsWith('.epf') && !lower.endsWith('.erf')) {
						continue;
					}
					const stem = entry.name.slice(0, -4).toLowerCase();
					buildUrlByName.set(stem, toFileUrl(path.join(buildDir, entry.name)));
				}
			} catch {
				// skip unreadable build dir
			}
		}
		if (buildUrlByName.size === 0) {
			return;
		}

		for (const srcDir of srcDirs) {
			if (!fsSync.existsSync(srcDir)) {
				continue;
			}
			this.scanExternalSrcDir(srcDir, buildUrlByName);
		}
	}

	private scanExternalSrcDir(srcDir: string, buildUrlByName: ReadonlyMap<string, string>): void {
		// EDT layout: <srcDir>/src/ExternalDataProcessors/<Name>/<Name>.mdo
		const edtFolders = ['ExternalDataProcessors', 'ExternalReports'];
		for (const baseCandidate of [path.join(srcDir, 'src'), srcDir]) {
			for (const folder of edtFolders) {
				const folderPath = path.join(baseCandidate, folder);
				if (!fsSync.existsSync(folderPath)) {
					continue;
				}
				try {
					for (const entry of fsSync.readdirSync(folderPath, { withFileTypes: true })) {
						if (!entry.isDirectory()) {
							continue;
						}
						const mdoPath = path.join(folderPath, entry.name, `${entry.name}.mdo`);
						if (!fsSync.existsSync(mdoPath)) {
							continue;
						}
						const url = buildUrlByName.get(entry.name.toLowerCase());
						const desc = parseEdtDescriptorFull(mdoPath);
						if (!url || !desc) {
							continue;
						}
						const baseDir = path.dirname(mdoPath);
						this.externalArtifacts.push({
							format: 'edt',
							name: entry.name,
							descriptorPath: mdoPath,
							baseDir,
							normalizedBaseDir: normalizePathKey(baseDir),
							url,
							objectUuid: desc.objectUuid,
							forms: desc.forms,
							commands: desc.commands,
						});
					}
				} catch {
					// skip unreadable dir
				}
			}
		}

		// Designer XML layout: <srcDir>/<Name>.xml + <srcDir>/<Name>/...
		try {
			for (const entry of fsSync.readdirSync(srcDir, { withFileTypes: true })) {
				if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.xml')) {
					continue;
				}
				const stem = entry.name.slice(0, -4);
				const url = buildUrlByName.get(stem.toLowerCase());
				if (!url) {
					continue;
				}
				const xmlPath = path.join(srcDir, entry.name);
				const header = readHeaderSync(xmlPath, 4096);
				if (!header || (!header.includes('<ExternalDataProcessor') && !header.includes('<ExternalReport'))) {
					continue;
				}
				const desc = parseDesignerDescriptorFull(xmlPath);
				const baseDir = path.join(srcDir, stem);
				if (!desc || !fsSync.existsSync(baseDir)) {
					continue;
				}
				this.externalArtifacts.push({
					format: 'designer',
					name: stem,
					descriptorPath: xmlPath,
					baseDir,
					normalizedBaseDir: normalizePathKey(baseDir),
					url,
					objectUuid: desc.objectUuid,
					forms: desc.forms,
					commands: desc.commands,
				});
			}
		} catch {
			// skip unreadable dir
		}
	}

	/** Lazy fallback scan (only runs when O(1) lookups and presentation hint both miss). */
	private ensureReverseIndexBuilt(): Promise<void> {
		if (this.reverseScanComplete) {
			return Promise.resolve();
		}
		this.reverseScanPromise ??= this.buildReverseIndexAsync().finally(() => {
			this.reverseScanComplete = true;
		});
		return this.reverseScanPromise;
	}

	private async buildReverseIndexAsync(): Promise<void> {
		const startedAt = performance.now();
		const CONCURRENCY = 64;
		for (const root of this.sourceRoots) {
			let collections: fsSync.Dirent[];
			try {
				collections = await fs.readdir(root.sourcesDir, { withFileTypes: true });
			} catch {
				continue;
			}
			const tasks: Array<() => Promise<void>> = [];
			for (const col of collections) {
				if (!col.isDirectory()) {
					continue;
				}
				const colName = col.name;
				if (colName.toLowerCase() === 'configuration' || colName.toLowerCase() === 'ext') {
					continue;
				}
				const colPath = path.join(root.sourcesDir, colName);
				let items: fsSync.Dirent[];
				try {
					items = await fs.readdir(colPath, { withFileTypes: true });
				} catch {
					continue;
				}
				for (const item of items) {
					if (root.format === 'edt' && item.isDirectory()) {
						const objDir = path.join(colPath, item.name);
						const mdoPath = path.join(objDir, `${item.name}.mdo`);
						tasks.push(async () => {
							await this.indexEdtObjectAsync(root, colName, objDir, mdoPath);
						});
					} else if (root.format === 'designer' && item.isFile() && item.name.toLowerCase().endsWith('.xml')) {
						const objName = item.name.slice(0, -4);
						const xmlPath = path.join(colPath, item.name);
						const objDir = path.join(colPath, objName);
						tasks.push(async () => {
							await this.indexDesignerObjectAsync(root, colName, objDir, xmlPath);
						});
					}
				}
			}
			await runBounded(tasks, CONCURRENCY);
		}
		this.onTrace?.(`lazy reverse index built in ${(performance.now() - startedAt).toFixed(1)} ms`);
	}

	private async indexEdtObjectAsync(
		root: SourceRootEntry,
		colName: string,
		objDir: string,
		mdoPath: string
	): Promise<void> {
		let content: string;
		try {
			content = await fs.readFile(mdoPath, 'utf8');
		} catch {
			return;
		}
		const rootUuid = UUID_ATTR_RE.exec(content.slice(0, 2048))?.[1]?.toLowerCase();
		if (!rootUuid) {
			return;
		}
		const moduleType: RdbgModuleType = root.kind === 'extension' ? 'ExtensionModule' : 'ConfigModule';
		const extField = root.kind === 'extension' && root.extensionName ? { extensionName: root.extensionName } : {};

		let entries: fsSync.Dirent[];
		try {
			entries = await fs.readdir(objDir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.isFile() && entry.name.toLowerCase().endsWith('.bsl')) {
				const propId = resolveModulePropertyId(
					entry.name,
					colName,
					colName.toLowerCase() === 'commonforms',
					colName.toLowerCase() === 'commoncommands'
				);
				if (propId) {
					this.reverseCache.set(
						moduleKey({ type: moduleType, objectID: rootUuid, propertyID: propId, ...extField }),
						path.join(objDir, entry.name)
					);
				}
			}
		}

		// Also index Forms and Commands UUIDs from the already-read `.mdo` content.
		const sectionRe = /<(forms|commands)\b[^>]*\buuid\s*=\s*"([0-9a-fA-F-]{36})"[^>]*>([\s\S]*?)<\/\1>/g;
		let match: RegExpExecArray | null;
		while ((match = sectionRe.exec(content)) !== null) {
			const tag = match[1];
			const uuid = match[2].toLowerCase();
			const name = NAME_TAG_RE.exec(match[3])?.[1]?.trim();
			if (!name) {
				continue;
			}
			const isForm = tag === 'forms';
			const bsl = isForm
				? path.join(objDir, 'Forms', name, 'Module.bsl')
				: path.join(objDir, 'Commands', name, 'CommandModule.bsl');
			const propId = isForm ? MODULE_PROPERTY_IDS.formModule : MODULE_PROPERTY_IDS.commandModule;
			this.reverseCache.set(
				moduleKey({ type: moduleType, objectID: uuid, propertyID: propId, ...extField }),
				bsl
			);
		}
	}

	private async indexDesignerObjectAsync(
		root: SourceRootEntry,
		colName: string,
		objDir: string,
		xmlPath: string
	): Promise<void> {
		const header = readHeaderSync(xmlPath, 4096);
		const rootUuid = header ? UUID_ATTR_RE.exec(header)?.[1]?.toLowerCase() : undefined;
		if (!rootUuid) {
			return;
		}
		const moduleType: RdbgModuleType = root.kind === 'extension' ? 'ExtensionModule' : 'ConfigModule';
		const extField = root.kind === 'extension' && root.extensionName ? { extensionName: root.extensionName } : {};
		const extDir = path.join(objDir, 'Ext');
		try {
			const entries = await fs.readdir(extDir, { withFileTypes: true });
			for (const entry of entries) {
				if (entry.isFile() && entry.name.toLowerCase().endsWith('.bsl')) {
					const propId = resolveModulePropertyId(
						entry.name,
						colName,
						colName.toLowerCase() === 'commonforms',
						colName.toLowerCase() === 'commoncommands'
					);
					if (propId) {
						this.reverseCache.set(
							moduleKey({ type: moduleType, objectID: rootUuid, propertyID: propId, ...extField }),
							path.join(extDir, entry.name)
						);
					}
				}
			}
		} catch {
			// no Ext dir
		}
	}
}

function safeMtimeMs(filePath: string): number {
	try {
		return fsSync.statSync(filePath).mtimeMs;
	} catch {
		return -1;
	}
}

async function runBounded(tasks: ReadonlyArray<() => Promise<void>>, concurrency: number): Promise<void> {
	let idx = 0;
	const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
		while (idx < tasks.length) {
			const current = idx;
			idx += 1;
			await tasks[current]();
		}
	});
	await Promise.all(workers);
}
