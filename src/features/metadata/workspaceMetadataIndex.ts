/**
 * Pure Node L1 + L2 + L3 SWR-фасад индекса метаданных проекта 1C:EDT.
 *
 * - L1: оперативный кэш в памяти (`manifest`, `catalogSnapshot`, `supportBySource`, `commandsBySource`, `shardsBySource`).
 * - L2: локальное шардированное хранилище (`IMetadataIndexStore`, по умолчанию `LocalShardedIndexStore`).
 * - L3: асинхронный сканер `edtFastScanner` (4 КБ шапки, `CONC = 64`, `node:worker_threads`).
 *
 * ВАЖНО: модуль НЕ должен импортировать `vscode` ни прямо, ни косвенно.
 *
 * @module workspaceMetadataIndex
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { resolveGitDirectory } from '../../shared/runtime/envConfigStore';
import type {
	CommandsIndexSnapshot,
	CompactCatalogItem,
	CompactCatalogSnapshot,
	CompactCatalogSource,
	IMetadataIndexReader,
	IMetadataIndexStore,
	MetadataIndexDeltaEvent,
	MetadataIndexManifest,
	MetadataIndexSourceManifestEntry,
	ObjectStructureSummary,
} from '../../shared/metadataIndexContract';
import { METADATA_INDEX_FORMAT_VERSION } from '../../shared/metadataIndexContract';
import {
	EDT_COLLECTION_MAPPINGS,
	discoverEdtExternalFoldersAsync,
	discoverEdtSourcesAsync,
	extractObjectStructureSummary,
	normalizePosixRel,
	readMdoHeaderAsync,
	resolveDeterministicOpenDescriptor,
	runWithBoundedConcurrency,
	scanCommandsIndexAsync,
	scanEdtProjectCompactAsync,
	scanExternalArtifactsCompactAsync,
	type DiscoveredEdtSourceAsync,
} from './edtFastScanner';
import type { ProjectMetadataTreeDto } from './edtMetadataTree';
import {
	EDT_SUPPORT_RULES_FILE,
	invalidateEdtSupportRulesCache,
	parseEdtSupportRulesXml,
	type EdtSupportRulesModel,
} from './edtSupportRules';
import {
	compactCatalogToProjectTree,
	LocalShardedIndexStore,
} from './localShardedIndexStore';

const execFileAsync = promisify(execFile);

const GIT_CMD_TIMEOUT_MS = 1500;
const SWR_THROTTLE_MS = 30_000;
const SWR_BACKGROUND_DELAY_MS = 2_500;
const NON_GIT_DEEP_STAT_OBJECT_LIMIT = 2_000;
const STAT_FALLBACK_CONCURRENCY = 16;
const DELTA_FULL_REBUILD_THRESHOLD = 50;

const MAPPING_BY_FOLDER = new Map(EDT_COLLECTION_MAPPINGS.map((m) => [m.folder.toLowerCase(), m]));

export interface WorkspaceMetadataIndexOptions {
	readonly projectRoot: string;
	readonly indexRoot: string;
	readonly store?: IMetadataIndexStore;
	readonly externalFolders?: readonly string[];
	readonly supportEnabled?: boolean;
	readonly useWorkers?: boolean;
	readonly backgroundRevalidate?: boolean;
}

export interface DisposableLike {
	dispose(): void;
}

function normalizePathKey(p: string): string {
	const resolved = path.resolve(p);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function normalizeRelKey(relPath: string): string {
	const normalized = relPath.replace(/\\/g, '/');
	return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function configSourcesMatchManifest(
	projectRoot: string,
	manifestSources: readonly MetadataIndexSourceManifestEntry[],
	discoveredSources: readonly DiscoveredEdtSourceAsync[]
): boolean {
	const manifestConfigEntries = manifestSources.filter(
		(s) => s.kind !== 'external' && s.kind !== 'externalErf' && s.kind !== 'externalEpf'
	);
	if (discoveredSources.length !== manifestConfigEntries.length) {
		return false;
	}
	return discoveredSources.every((disc) => {
		const expectedRel = normalizeRelKey(normalizePosixRel(projectRoot, disc.configMdoPath));
		return manifestConfigEntries.some(
			(entry) =>
				entry.id === disc.id &&
				entry.kind === disc.kind &&
				normalizeRelKey(entry.configMdoRelPath) === expectedRel
		);
	});
}

function externalSourcesEqual(
	a: CompactCatalogSource | undefined,
	b: CompactCatalogSource | undefined
): boolean {
	if (!a && !b) {
		return true;
	}
	if (!a || !b) {
		return false;
	}
	for (const objType of ['ExternalReport', 'ExternalDataProcessor'] as const) {
		const listA = [...(a.itemsByType[objType] ?? [])].sort((x, y) =>
			normalizeRelKey(x.relativePath).localeCompare(normalizeRelKey(y.relativePath))
		);
		const listB = [...(b.itemsByType[objType] ?? [])].sort((x, y) =>
			normalizeRelKey(x.relativePath).localeCompare(normalizeRelKey(y.relativePath))
		);
		if (listA.length !== listB.length) {
			return false;
		}
		for (let i = 0; i < listA.length; i += 1) {
			if (!itemsEqual(listA[i], listB[i])) {
				return false;
			}
		}
	}
	return true;
}

function externalCatalogKeysEqual(
	a: CompactCatalogSource | undefined,
	b: CompactCatalogSource | undefined
): boolean {
	if (!a && !b) {
		return true;
	}
	if (!a || !b) {
		return false;
	}
	for (const objType of ['ExternalReport', 'ExternalDataProcessor'] as const) {
		const keysA = (a.itemsByType[objType] ?? [])
			.map((x) => normalizeRelKey(x.relativePath))
			.sort((x, y) => x.localeCompare(y));
		const keysB = (b.itemsByType[objType] ?? [])
			.map((x) => normalizeRelKey(x.relativePath))
			.sort((x, y) => x.localeCompare(y));
		if (keysA.length !== keysB.length) {
			return false;
		}
		for (let i = 0; i < keysA.length; i += 1) {
			if (keysA[i] !== keysB[i]) {
				return false;
			}
		}
	}
	return true;
}

function toPosixRelative(projectRoot: string, targetPath: string): string {
	const abs = path.isAbsolute(targetPath) ? targetPath : path.resolve(projectRoot, targetPath);
	return path.relative(projectRoot, abs).replace(/\\/g, '/');
}

function isUnderProjectRoot(projectRoot: string, targetPath: string): boolean {
	const rel = path.relative(path.resolve(projectRoot), path.resolve(targetPath));
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function statOrUndefined(filePath: string): Promise<{ mtimeMs: number; size: number } | undefined> {
	try {
		const st = await fs.stat(filePath);
		return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : undefined;
	} catch {
		return undefined;
	}
}

async function readCurrentGitHeadSha(projectRoot: string): Promise<string | undefined> {
	const gitDir = resolveGitDirectory(projectRoot);
	if (!gitDir) {
		return undefined;
	}
	try {
		const headContent = (await fs.readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim();
		if (!headContent) {
			return undefined;
		}
		if (!headContent.startsWith('ref:')) {
			return headContent;
		}
		const refRel = headContent.slice(4).trim();
		const refFile = path.join(gitDir, ...refRel.split('/'));
		try {
			return (await fs.readFile(refFile, 'utf8')).trim();
		} catch {
			const packed = await fs.readFile(path.join(gitDir, 'packed-refs'), 'utf8').catch(() => '');
			for (const line of packed.split(/\r?\n/)) {
				if (!line || line.startsWith('#') || line.startsWith('^')) {
					continue;
				}
				const sp = line.indexOf(' ');
				if (sp > 0 && line.slice(sp + 1).trim() === refRel) {
					return line.slice(0, sp).trim();
				}
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function unquoteGitPorcelainPath(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
		return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
	}
	return trimmed;
}

function parseGitPorcelainPaths(stdout: string): string[] {
	const paths: string[] = [];
	for (const line of stdout.split(/\r?\n/)) {
		if (line.length < 4) {
			continue;
		}
		const body = line.slice(3);
		const arrow = body.indexOf(' -> ');
		if (arrow >= 0) {
			paths.push(unquoteGitPorcelainPath(body.slice(0, arrow)));
			paths.push(unquoteGitPorcelainPath(body.slice(arrow + 4)));
		} else {
			paths.push(unquoteGitPorcelainPath(body));
		}
	}
	return paths;
}

function isRelevantMetadataFile(relOrAbsPath: string): boolean {
	const lower = relOrAbsPath.toLowerCase();
	return lower.endsWith('.mdo') || lower.endsWith('.distr');
}

function itemsEqual(a: CompactCatalogItem, b: CompactCatalogItem): boolean {
	return (
		a.objectType === b.objectType &&
		a.name === b.name &&
		a.relativePath === b.relativePath &&
		a.uuid === b.uuid &&
		a.synonym === b.synonym &&
		a.objectBelonging === b.objectBelonging &&
		a.support === b.support &&
		a.templateKind === b.templateKind &&
		a.moduleRelPath === b.moduleRelPath &&
		a.formRelPath === b.formRelPath &&
		a.mtimeMs === b.mtimeMs &&
		a.size === b.size
	);
}

export class WorkspaceMetadataIndex implements IMetadataIndexReader {
	public readonly projectRoot: string;
	public readonly indexRoot: string;
	private readonly store: IMetadataIndexStore;
	private readonly defaultExternalFolders: readonly string[];
	private readonly defaultSupportEnabled: boolean;
	private readonly useWorkers: boolean;
	private readonly backgroundRevalidate: boolean;

	// L1 кэш в памяти
	private manifest?: MetadataIndexManifest;
	private catalogSnapshot?: CompactCatalogSnapshot;
	private projectTreeCache?: ProjectMetadataTreeDto;
	private projectTreeCacheSupportEnabled?: boolean;
	private readonly supportBySource = new Map<string, EdtSupportRulesModel>();
	private readonly commandsBySource = new Map<string, CommandsIndexSnapshot>();
	private readonly shardsBySource = new Map<string, Map<string, Record<string, ObjectStructureSummary>>>();

	private inflightRebuild?: Promise<CompactCatalogSnapshot>;
	private inflightRevalidate?: Promise<boolean>;
	private writeChain: Promise<unknown> = Promise.resolve();
	private lastSwrCheckAt = 0;
	private swrDelayTimer?: NodeJS.Timeout;
	private disposed = false;

	private readonly deltaListeners = new Set<(event: MetadataIndexDeltaEvent) => void>();

	constructor(options: WorkspaceMetadataIndexOptions) {
		this.projectRoot = path.resolve(options.projectRoot);
		this.indexRoot = path.resolve(options.indexRoot);
		this.store = options.store ?? new LocalShardedIndexStore(this.indexRoot);
		this.defaultExternalFolders = options.externalFolders ?? [];
		this.defaultSupportEnabled = options.supportEnabled !== false;
		this.useWorkers = options.useWorkers !== false;
		this.backgroundRevalidate = options.backgroundRevalidate !== false;
	}

	onDidChangeDelta(listener: (event: MetadataIndexDeltaEvent) => void): DisposableLike {
		this.deltaListeners.add(listener);
		return {
			dispose: () => {
				this.deltaListeners.delete(listener);
			},
		};
	}

	private emitDelta(event: MetadataIndexDeltaEvent): void {
		if (this.disposed) {
			return;
		}
		for (const listener of [...this.deltaListeners]) {
			try {
				listener(event);
			} catch {
				// Изолируем ошибки подписчиков
			}
		}
	}

	private runSerializedWrite<T>(task: () => Promise<T>): Promise<T> {
		const next = this.writeChain.then(task, task);
		this.writeChain = next.then(
			() => undefined,
			() => undefined
		);
		return next;
	}

	// ---- Реализация IMetadataIndexReader ----

	async readManifest(): Promise<MetadataIndexManifest | undefined> {
		if (this.manifest) {
			return this.manifest;
		}
		const loaded = await this.store.readManifest();
		if (loaded) {
			this.manifest = loaded;
		}
		return loaded;
	}

	async readCatalog(sourceId: string): Promise<CompactCatalogSource | undefined> {
		const inMem = this.catalogSnapshot?.sources.find((s) => s.id === sourceId);
		if (inMem) {
			return inMem;
		}
		return this.store.readCatalog(sourceId);
	}

	async readSupportRules(sourceId: string): Promise<EdtSupportRulesModel | undefined> {
		return this.getSupportRules(sourceId);
	}

	async readCommands(sourceId: string): Promise<CommandsIndexSnapshot | undefined> {
		const inMem = this.commandsBySource.get(sourceId);
		if (inMem) {
			return inMem;
		}
		const fromStore = await this.store.readCommands(sourceId);
		if (fromStore) {
			this.commandsBySource.set(sourceId, fromStore);
		}
		return fromStore;
	}

	async readShard(
		sourceId: string,
		kind: string
	): Promise<Readonly<Record<string, ObjectStructureSummary>> | undefined> {
		const memKind = this.shardsBySource.get(sourceId)?.get(kind);
		if (memKind) {
			return memKind;
		}
		const loaded = await this.store.readShard(sourceId, kind);
		if (loaded) {
			let srcMap = this.shardsBySource.get(sourceId);
			if (!srcMap) {
				srcMap = new Map();
				this.shardsBySource.set(sourceId, srcMap);
			}
			srcMap.set(kind, { ...loaded });
		}
		return loaded;
	}

	// ---- Высокоуровневый SWR-фасад ----

	async getCatalogSnapshot(options?: {
		readonly forceRevalidate?: boolean;
		readonly externalFolders?: readonly string[];
	}): Promise<CompactCatalogSnapshot> {
		if (options?.forceRevalidate) {
			if (!this.catalogSnapshot) {
				const loaded = await this.ensureLoadedFromL2OrBuild(options?.externalFolders);
				if (loaded.fromL2) {
					await this.revalidateNow();
				}
			} else {
				await this.revalidateNow();
			}
			return this.catalogSnapshot ?? (await this.rebuildFull(options?.externalFolders));
		}

		if (this.catalogSnapshot) {
			this.scheduleBackgroundVerify();
			return this.catalogSnapshot;
		}

		const loaded = await this.ensureLoadedFromL2OrBuild(options?.externalFolders);
		if (loaded.fromL2) {
			this.scheduleBackgroundVerify();
		}
		return loaded.snapshot;
	}

	async getProjectMetadataTree(options?: {
		readonly forceRevalidate?: boolean;
		readonly supportEnabled?: boolean;
		readonly externalFolders?: readonly string[];
	}): Promise<ProjectMetadataTreeDto> {
		const supportEnabled = options?.supportEnabled ?? this.defaultSupportEnabled;
		const snapshot = await this.getCatalogSnapshot({
			forceRevalidate: options?.forceRevalidate,
			externalFolders: options?.externalFolders,
		});
		if (this.projectTreeCache && this.projectTreeCacheSupportEnabled === supportEnabled) {
			return this.projectTreeCache;
		}
		const tree = compactCatalogToProjectTree(snapshot, this.projectRoot, {
			normalizeExternalSources: true,
			supportEnabled,
		});
		this.projectTreeCache = tree;
		this.projectTreeCacheSupportEnabled = supportEnabled;
		return tree;
	}

	/**
	 * Читает правила поддержки для источника, всегда проверяя актуальность `Configuration.distr`
	 * по `(mtimeMs, size)` относительно `manifest.json` перед возвратом `support.v1.bin`.
	 */
	async getSupportRules(sourceId = 'main'): Promise<EdtSupportRulesModel | undefined> {
		const manifest = await this.readManifest();
		const entry = manifest?.sources.find((s) => s.id === sourceId);
		if (!entry || !entry.configMdoRelPath) {
			return this.supportBySource.get(sourceId);
		}

		const distrAbs = path.join(path.dirname(path.join(this.projectRoot, entry.configMdoRelPath)), EDT_SUPPORT_RULES_FILE);
		const diskStat = await statOrUndefined(distrAbs);

		// Проверяем, не изменился ли Configuration.distr между сессиями
		const matchesManifest =
			diskStat !== undefined &&
			entry.distrMtimeMs === diskStat.mtimeMs &&
			entry.distrSize === diskStat.size;

		if (!diskStat) {
			if (entry.distrSize !== undefined || this.supportBySource.has(sourceId)) {
				await this.syncSourceDistrState(sourceId, undefined, undefined);
			}
			return undefined;
		}

		if (matchesManifest) {
			const cached = this.supportBySource.get(sourceId);
			if (cached) {
				return cached;
			}
			const fromBin = await this.store.readSupportRules(sourceId);
			if (fromBin) {
				this.supportBySource.set(sourceId, fromBin);
				return fromBin;
			}
		}

		// Файл .distr новый, изменён или отсутствует в L2 -> перечитываем и синхронизируем L1/L2
		try {
			invalidateEdtSupportRulesCache(distrAbs);
			const bytes = await fs.readFile(distrAbs);
			const model = parseEdtSupportRulesXml(bytes);
			await this.syncSourceDistrState(sourceId, model, diskStat);
			return model;
		} catch {
			return undefined;
		}
	}

	/**
	 * Неблокирующее чтение `CompactCatalogSnapshot` только из L1-памяти (0 дисковых операций).
	 */
	tryGetCatalogSnapshot(): CompactCatalogSnapshot | undefined {
		return this.catalogSnapshot;
	}

	/**
	 * Неблокирующее чтение `CommandsIndexSnapshot` только из L1-памяти (0 дисковых операций).
	 */
	tryGetCommandsSnapshot(edtSrcRoot?: string): CommandsIndexSnapshot | undefined {
		if (!edtSrcRoot) {
			return this.commandsBySource.get('main');
		}
		const targetKey = normalizePathKey(edtSrcRoot);
		const sources = this.catalogSnapshot?.sources ?? [];
		for (const src of sources) {
			const srcAbs = path.resolve(this.projectRoot, src.metadataRootRelativePath);
			if (normalizePathKey(srcAbs) === targetKey) {
				return this.commandsBySource.get(src.id);
			}
		}
		if (sources.length === 0 && this.commandsBySource.size === 1) {
			return this.commandsBySource.values().next().value;
		}
		return undefined;
	}

	async getCommandsIndex(sourceId = 'main'): Promise<CommandsIndexSnapshot | undefined> {
		const inMem = this.commandsBySource.get(sourceId);
		if (inMem) {
			return inMem;
		}
		const snapshot = await this.getCatalogSnapshot();
		const src = snapshot.sources.find((s) => s.id === sourceId);
		if (!src || src.metadataRootRelativePath === undefined || src.kind === 'external') {
			return undefined;
		}

		const manifest = await this.readManifest();
		const entry = manifest?.sources.find((s) => s.id === sourceId);
		const configAbs = entry?.configMdoRelPath
			? path.join(this.projectRoot, entry.configMdoRelPath)
			: path.join(this.projectRoot, src.configurationXmlRelativePath);
		const configStat = await statOrUndefined(configAbs);
		const fromStore = await this.store.readCommands(sourceId);
		const commandsFresh =
			fromStore !== undefined &&
			(!entry?.commandsInvalidatedAt || fromStore.generatedAt >= entry.commandsInvalidatedAt);
		if (
			commandsFresh &&
			(!entry || !configStat || (entry.configMdoMtimeMs === configStat.mtimeMs && entry.configMdoSize === configStat.size))
		) {
			this.commandsBySource.set(sourceId, fromStore);
			return fromStore;
		}

		const edtSrcRoot = path.resolve(this.projectRoot, src.metadataRootRelativePath);
		const built = await scanCommandsIndexAsync(edtSrcRoot, sourceId, { useWorkers: this.useWorkers });
		this.commandsBySource.set(sourceId, built);
		await this.runSerializedWrite(async () => {
			await this.store.writeCommands(sourceId, built);
		});
		return built;
	}

	async getObjectStructure(
		sourceId: string,
		kind: string,
		internalName: string,
		mdoAbsPath?: string
	): Promise<ObjectStructureSummary | undefined> {
		let srcShards = this.shardsBySource.get(sourceId);
		if (!srcShards) {
			srcShards = new Map();
			this.shardsBySource.set(sourceId, srcShards);
		}

		let shard = srcShards.get(kind);
		if (!shard) {
			const loaded = await this.store.readShard(sourceId, kind);
			shard = loaded ? { ...loaded } : {};
			srcShards.set(kind, shard);
		}

		const existing = shard[internalName];
		const resolvedMdoPath = mdoAbsPath ?? (existing?.mdoRelPath ? path.join(this.projectRoot, existing.mdoRelPath) : undefined);

		if (existing && resolvedMdoPath) {
			const st = await statOrUndefined(resolvedMdoPath);
			if (st && existing.mtimeMs === st.mtimeMs && existing.size === st.size) {
				return existing;
			}
			if (!st) {
				return undefined;
			}
		} else if (existing) {
			return existing;
		}

		if (!resolvedMdoPath) {
			return undefined;
		}

		try {
			const [st, xml] = await Promise.all([fs.stat(resolvedMdoPath), fs.readFile(resolvedMdoPath, 'utf8')]);
			const summary = extractObjectStructureSummary(xml, {
				fallbackName: internalName,
				mdoRelPath: normalizePosixRel(this.projectRoot, resolvedMdoPath),
				mtimeMs: st.mtimeMs,
				size: st.size,
			});
			shard[internalName] = summary;
			const snapshotToSave = { ...shard };
			await this.runSerializedWrite(async () => {
				await this.store.writeShard(sourceId, kind, snapshotToSave);
			});
			return summary;
		} catch {
			return undefined;
		}
	}

	// ---- Внутренние методы загрузки, SWR и дельт ----

	private mergeExternalFolders(
		discoveredExtFolders: readonly string[],
		extraFolders?: readonly string[]
	): string[] {
		const mergedExtMap = new Map<string, string>();
		for (const folder of [
			...discoveredExtFolders,
			...(extraFolders ?? this.defaultExternalFolders).map((f) =>
				path.normalize(path.isAbsolute(f) ? f : path.resolve(this.projectRoot, f))
			),
		]) {
			if (!folder) {
				continue;
			}
			const key = normalizePathKey(folder);
			if (!mergedExtMap.has(key)) {
				mergedExtMap.set(key, folder);
			}
		}
		return Array.from(mergedExtMap.values());
	}

	private async ensureLoadedFromL2OrBuild(
		externalFolders?: readonly string[]
	): Promise<{ readonly snapshot: CompactCatalogSnapshot; readonly fromL2: boolean }> {
		if (this.inflightRebuild) {
			return { snapshot: await this.inflightRebuild, fromL2: false };
		}

		const manifest = await this.store.readManifest();
		if (manifest && normalizePathKey(manifest.projectRoot) === normalizePathKey(this.projectRoot)) {
			const [discoveredSources, discoveredExtFolders] = await Promise.all([
				discoverEdtSourcesAsync(this.projectRoot),
				discoverEdtExternalFoldersAsync(this.projectRoot),
			]);
			const sourceSetMatches = configSourcesMatchManifest(this.projectRoot, manifest.sources, discoveredSources);
			const hasManifestExternal = manifest.sources.some(
				(s) => s.kind === 'external' || s.kind === 'externalErf' || s.kind === 'externalEpf'
			);
			const mergedExtFolders = this.mergeExternalFolders(discoveredExtFolders, externalFolders);
			let externalPresenceMatches = true;
			let preloadedExtCat: CompactCatalogSource | undefined;
			if (sourceSetMatches) {
				if (mergedExtFolders.length === 0) {
					externalPresenceMatches = !hasManifestExternal;
				} else {
					const [diskExt, l2ExtCat] = await Promise.all([
						scanExternalArtifactsCompactAsync(this.projectRoot, mergedExtFolders),
						hasManifestExternal ? this.store.readCatalog('external') : Promise.resolve(undefined),
					]);
					preloadedExtCat = l2ExtCat;
					externalPresenceMatches = externalCatalogKeysEqual(l2ExtCat, diskExt);
				}
			}

			if (sourceSetMatches && externalPresenceMatches) {
				const loadedSources: CompactCatalogSource[] = [];
				let allCatalogsPresent = true;
				let mainSchemaVersion = '8.3.24';
				let mainSchemaVersionFlag = 'Version8_3_24';
				let supportDirty = false;
				const updatedEntries: MetadataIndexSourceManifestEntry[] = [];

				for (const entry of manifest.sources) {
					const cat =
						entry.id === 'external' && preloadedExtCat !== undefined
							? preloadedExtCat
							: await this.store.readCatalog(entry.id);
					if (!cat) {
						allCatalogsPresent = false;
						break;
					}
					let nextEntry = entry;
					let effectiveCat = cat;

					// Проверка актуальности .distr при загрузке из L2 (R3/M2)
					if (entry.configMdoRelPath) {
						const distrAbs = path.join(
							path.dirname(path.join(this.projectRoot, entry.configMdoRelPath)),
							EDT_SUPPORT_RULES_FILE
						);
						const diskStat = await statOrUndefined(distrAbs);
						const distrChanged =
							(diskStat === undefined && entry.distrSize !== undefined) ||
							(diskStat !== undefined &&
								(diskStat.mtimeMs !== entry.distrMtimeMs || diskStat.size !== entry.distrSize));

						if (distrChanged) {
							supportDirty = true;
							if (diskStat) {
								const bytes = await fs.readFile(distrAbs).catch(() => undefined);
								if (bytes) {
									const model = parseEdtSupportRulesXml(bytes);
									this.supportBySource.set(entry.id, model);
									await this.store.writeSupportRules(entry.id, model);
									effectiveCat = this.applySupportModelToCatalogSource(cat, model);
									await this.store.writeCatalog(entry.id, effectiveCat);
									nextEntry = {
										...entry,
										distrRelPath: normalizePosixRel(this.projectRoot, distrAbs),
										distrMtimeMs: diskStat.mtimeMs,
										distrSize: diskStat.size,
										distrGenerationId: model.generationId,
									};
								}
							} else {
								this.supportBySource.delete(entry.id);
								effectiveCat = this.applySupportModelToCatalogSource(cat, undefined);
								await this.store.writeCatalog(entry.id, effectiveCat);
								nextEntry = {
									...entry,
									distrRelPath: undefined,
									distrMtimeMs: undefined,
									distrSize: undefined,
									distrGenerationId: undefined,
								};
							}
						} else if (diskStat) {
							// Не декодируем support.v1.bin синхронно при старте: catalog.v1.json.gz уже содержит support,
							// а полная карта правил подгрузится лениво при первом getSupportRules() или applyDelta().
						}
					}

					updatedEntries.push(nextEntry);
					loadedSources.push(effectiveCat);
					if (effectiveCat.kind === 'main') {
						mainSchemaVersion = effectiveCat.schemaVersion || mainSchemaVersion;
						mainSchemaVersionFlag = effectiveCat.compatMode || mainSchemaVersionFlag;
					}
				}

				if (allCatalogsPresent) {
					const finalManifest: MetadataIndexManifest = supportDirty
						? {
							...manifest,
							updatedAt: Date.now(),
							sources: updatedEntries,
						}
						: manifest;
					if (supportDirty) {
						await this.runSerializedWrite(async () => {
							await this.store.writeManifest(finalManifest);
						});
					}
					const snapshot: CompactCatalogSnapshot = {
						version: METADATA_INDEX_FORMAT_VERSION,
						projectRoot: this.projectRoot,
						mainSchemaVersion,
						mainSchemaVersionFlag,
						generatedAt: finalManifest.updatedAt,
						sources: loadedSources,
					};
					this.manifest = finalManifest;
					this.catalogSnapshot = snapshot;
					this.projectTreeCache = undefined;
					return { snapshot, fromL2: true };
				}
			}
		}

		const rebuilt = await this.rebuildFull(externalFolders);
		return { snapshot: rebuilt, fromL2: false };
	}

	private applySupportModelToCatalogSource(
		source: CompactCatalogSource,
		rules: EdtSupportRulesModel | undefined
	): CompactCatalogSource {
		const rootSupport = rules && !rules.isEmpty() ? rules.configurationState() : undefined;
		const nextItemsByType: Record<string, readonly CompactCatalogItem[]> = {};
		for (const [objType, items] of Object.entries(source.itemsByType)) {
			nextItemsByType[objType] = items.map((item) => {
				const nextSupport = rules && item.uuid ? rules.effectiveState(item.uuid) : undefined;
				if (nextSupport === item.support) {
					return item;
				}
				const copy: { -readonly [K in keyof CompactCatalogItem]: CompactCatalogItem[K] } = { ...item };
				if (nextSupport) {
					copy.support = nextSupport;
				} else {
					delete copy.support;
				}
				return copy;
			});
		}

		return {
			kind: source.kind,
			id: source.id,
			label: source.label,
			configurationXmlRelativePath: source.configurationXmlRelativePath,
			metadataRootRelativePath: source.metadataRootRelativePath,
			...(source.schemaVersion ? { schemaVersion: source.schemaVersion } : {}),
			...(source.compatMode ? { compatMode: source.compatMode } : {}),
			...(source.version ? { version: source.version } : {}),
			...(source.schemaSupported !== undefined ? { schemaSupported: source.schemaSupported } : {}),
			...(rootSupport ? { support: rootSupport } : {}),
			...(rules && !rules.isEmpty()
				? { supportEditingEnabled: rules.editingEnabled, supportGeneration: rules.generationId }
				: {}),
			itemsByType: nextItemsByType,
		};
	}

	private async syncSourceDistrState(
		sourceId: string,
		model: EdtSupportRulesModel | undefined,
		diskStat: { mtimeMs: number; size: number } | undefined
	): Promise<boolean> {
		if (model) {
			this.supportBySource.set(sourceId, model);
		} else {
			this.supportBySource.delete(sourceId);
		}

		return this.runSerializedWrite(async () => {
			let changed = false;
			if (model) {
				await this.store.writeSupportRules(sourceId, model);
			}
			if (this.catalogSnapshot) {
				const nextSources = this.catalogSnapshot.sources.map((s) => {
					if (s.id !== sourceId) {
						return s;
					}
					changed = true;
					return this.applySupportModelToCatalogSource(s, model);
				});
				if (changed) {
					this.catalogSnapshot = {
						...this.catalogSnapshot,
						generatedAt: Date.now(),
						sources: nextSources,
					};
					this.projectTreeCache = undefined;
					const updatedSource = nextSources.find((s) => s.id === sourceId);
					if (updatedSource) {
						await this.store.writeCatalog(sourceId, updatedSource);
					}
				}
			}
			if (this.manifest) {
				const nextEntries = this.manifest.sources.map((e) => {
					if (e.id !== sourceId) {
						return e;
					}
					if (diskStat && model) {
						return {
							...e,
							distrRelPath:
								e.distrRelPath ??
								normalizePosixRel(
									this.projectRoot,
									path.join(path.dirname(path.join(this.projectRoot, e.configMdoRelPath)), EDT_SUPPORT_RULES_FILE)
								),
							distrMtimeMs: diskStat.mtimeMs,
							distrSize: diskStat.size,
							distrGenerationId: model.generationId,
						};
					}
					return {
						...e,
						distrRelPath: undefined,
						distrMtimeMs: undefined,
						distrSize: undefined,
						distrGenerationId: undefined,
					};
				});
				this.manifest = {
					...this.manifest,
					updatedAt: Date.now(),
					sources: nextEntries,
				};
				await this.store.writeManifest(this.manifest);
			}
			return changed;
		});
	}

	async rebuildFull(externalFolders?: readonly string[]): Promise<CompactCatalogSnapshot> {
		if (this.inflightRebuild) {
			return this.inflightRebuild;
		}
		const folders = externalFolders ?? this.defaultExternalFolders;
		this.inflightRebuild = (async () => {
			const [scanResult, gitHead] = await Promise.all([
				scanEdtProjectCompactAsync(this.projectRoot, {
					useWorkers: this.useWorkers,
					externalFolders: folders,
				}),
				readCurrentGitHeadSha(this.projectRoot),
			]);

			const manifestEntries = scanResult.manifestEntries.map((entry) => ({
				...entry,
				...(gitHead ? { gitHead } : {}),
			}));
			const manifest: MetadataIndexManifest = {
				formatVersion: METADATA_INDEX_FORMAT_VERSION,
				projectRoot: this.projectRoot,
				updatedAt: scanResult.snapshot.generatedAt,
				sources: manifestEntries,
			};

			await this.runSerializedWrite(async () => {
				for (const src of scanResult.snapshot.sources) {
					await this.store.writeCatalog(src.id, src);
					const rules = scanResult.supportBySource.get(src.id);
					if (rules) {
						await this.store.writeSupportRules(src.id, rules);
					}
				}
				await this.store.writeManifest(manifest);
			});

			this.supportBySource.clear();
			for (const [id, model] of scanResult.supportBySource.entries()) {
				this.supportBySource.set(id, model);
			}
			this.commandsBySource.clear();
			this.shardsBySource.clear();
			this.manifest = manifest;
			this.catalogSnapshot = scanResult.snapshot;
			this.projectTreeCache = undefined;
			this.lastSwrCheckAt = Date.now();

			return scanResult.snapshot;
		})();

		try {
			return await this.inflightRebuild;
		} finally {
			this.inflightRebuild = undefined;
		}
	}

	private scheduleBackgroundVerify(): void {
		if (this.disposed || !this.backgroundRevalidate) {
			return;
		}
		if (this.inflightRevalidate || this.inflightRebuild || this.swrDelayTimer) {
			return;
		}
		if (Date.now() - this.lastSwrCheckAt < SWR_THROTTLE_MS) {
			return;
		}
		this.swrDelayTimer = setTimeout(() => {
			this.swrDelayTimer = undefined;
			if (!this.disposed && !this.inflightRevalidate && !this.inflightRebuild) {
				void this.revalidateNow({ deep: false }).catch(() => undefined);
			}
		}, SWR_BACKGROUND_DELAY_MS);
		this.swrDelayTimer.unref?.();
	}

	/**
	 * Немедленно проверяет актуальность индекса на диске (`Configuration.mdo`/`.distr` + `git` / `stat` fallback),
	 * подавляя ложные срабатывания (no-op suppression) при неизменённых отпечатках.
	 */
	async revalidateNow(options?: { readonly deep?: boolean }): Promise<boolean> {
		if (this.disposed) {
			return false;
		}
		if (this.inflightRevalidate) {
			return this.inflightRevalidate;
		}
		const deep = options?.deep !== false;

		this.inflightRevalidate = (async () => {
			this.lastSwrCheckAt = Date.now();
			const manifest = await this.readManifest();
			if (!manifest || !this.catalogSnapshot) {
				await this.rebuildFull();
				this.emitDelta({
					projectRoot: this.projectRoot,
					kind: 'full',
					changedPaths: [],
					timestamp: Date.now(),
				});
				return true;
			}

			// 0. Проверка актуальности набора конфигураций и расширений (добавление, удаление, переклассификация CFE)
			const discoveredSources = await discoverEdtSourcesAsync(this.projectRoot);
			if (!configSourcesMatchManifest(this.projectRoot, manifest.sources, discoveredSources)) {
				await this.rebuildFull();
				this.emitDelta({
					projectRoot: this.projectRoot,
					kind: 'full',
					changedPaths: discoveredSources.map((s) => normalizePosixRel(this.projectRoot, s.configMdoPath)),
					timestamp: Date.now(),
				});
				return true;
			}

			// 1. Быстрая проверка Configuration.mdo и Configuration.distr
			let configMdoChanged = false;
			const distrChangedPaths: string[] = [];

			for (const entry of manifest.sources) {
				if (entry.configMdoRelPath) {
					const cfgAbs = path.join(this.projectRoot, entry.configMdoRelPath);
					const cfgStat = await statOrUndefined(cfgAbs);
					if (!cfgStat || cfgStat.mtimeMs !== entry.configMdoMtimeMs || cfgStat.size !== entry.configMdoSize) {
						configMdoChanged = true;
						break;
					}
					const distrAbs = path.join(path.dirname(cfgAbs), EDT_SUPPORT_RULES_FILE);
					const distrStat = await statOrUndefined(distrAbs);
					const distrChanged =
						(distrStat === undefined && entry.distrSize !== undefined) ||
						(distrStat !== undefined &&
							(distrStat.mtimeMs !== entry.distrMtimeMs || distrStat.size !== entry.distrSize));
					if (distrChanged) {
						distrChangedPaths.push(distrAbs);
					}
				}
			}

			if (configMdoChanged) {
				await this.rebuildFull();
				this.emitDelta({
					projectRoot: this.projectRoot,
					kind: 'full',
					changedPaths: manifest.sources.map((s) => s.configMdoRelPath).filter(Boolean),
					timestamp: Date.now(),
				});
				return true;
			}

			// 1.5. При явном обновлении (deep === true) проверяем внешние отчёты/обработки (включая вложенные .git-репозитории epf/erf)
			if (deep) {
				const discoveredExtFolders = await discoverEdtExternalFoldersAsync(this.projectRoot);
				const mergedExtMap = new Map<string, string>();
				for (const folder of [
					...discoveredExtFolders,
					...this.defaultExternalFolders.map((f) =>
						path.normalize(path.isAbsolute(f) ? f : path.resolve(this.projectRoot, f))
					),
				]) {
					if (!folder) {
						continue;
					}
					const key = normalizePathKey(folder);
					if (!mergedExtMap.has(key)) {
						mergedExtMap.set(key, folder);
					}
				}
				const freshExt = await scanExternalArtifactsCompactAsync(
					this.projectRoot,
					Array.from(mergedExtMap.values())
				);
				const currentExt = this.catalogSnapshot.sources.find((s) => s.kind === 'external');
				if (!externalSourcesEqual(currentExt, freshExt)) {
					await this.rebuildFull();
					const changedExtPaths = [
						...Object.values(freshExt?.itemsByType ?? {}).flat().map((it) => it.relativePath),
						...Object.values(currentExt?.itemsByType ?? {}).flat().map((it) => it.relativePath),
					];
					this.emitDelta({
						projectRoot: this.projectRoot,
						kind: 'full',
						changedPaths: Array.from(new Set(changedExtPaths)),
						timestamp: Date.now(),
					});
					return true;
				}
			}

			// 2. Поиск изменённых .mdo / .distr через git (1500 мс timeout) или async stat fallback
			const candidatePaths = await this.detectCandidateChangedPaths(manifest, deep);
			for (const dp of distrChangedPaths) {
				candidatePaths.add(dp);
			}

			if (candidatePaths.size === 0) {
				return false;
			}

			// Фильтруем кандидатов реальным сравнением stat (подавление no-op при грязном git working tree)
			const indexedItemsByPath = this.buildIndexedItemsMap();
			const actuallyChanged: string[] = [];
			for (const absPath of candidatePaths) {
				if (absPath.toLowerCase().endsWith('.distr')) {
					if (distrChangedPaths.some((p) => normalizePathKey(p) === normalizePathKey(absPath))) {
						actuallyChanged.push(absPath);
					}
					continue;
				}
				const key = normalizePathKey(absPath);
				const indexed = indexedItemsByPath.get(key);
				const st = await statOrUndefined(absPath);
				if (!indexed) {
					if (st) {
						actuallyChanged.push(absPath);
					}
				} else if (!st || st.mtimeMs !== indexed.mtimeMs || st.size !== indexed.size) {
					actuallyChanged.push(absPath);
				}
			}

			if (actuallyChanged.length === 0) {
				return false;
			}

			if (actuallyChanged.length > DELTA_FULL_REBUILD_THRESHOLD) {
				await this.rebuildFull();
				this.emitDelta({
					projectRoot: this.projectRoot,
					kind: 'full',
					changedPaths: actuallyChanged,
					timestamp: Date.now(),
				});
				return true;
			}

			const deltaEvt = await this.applyDelta(actuallyChanged);
			return Boolean(deltaEvt);
		})();

		try {
			return await this.inflightRevalidate;
		} finally {
			this.inflightRevalidate = undefined;
		}
	}

	private buildIndexedItemsMap(): Map<string, CompactCatalogItem> {
		const map = new Map<string, CompactCatalogItem>();
		if (!this.catalogSnapshot) {
			return map;
		}
		for (const src of this.catalogSnapshot.sources) {
			for (const items of Object.values(src.itemsByType)) {
				for (const item of items) {
					const abs = path.join(this.projectRoot, item.relativePath);
					map.set(normalizePathKey(abs), item);
				}
			}
		}
		return map;
	}

	private async detectCandidateChangedPaths(manifest: MetadataIndexManifest, deep: boolean): Promise<Set<string>> {
		const candidates = new Set<string>();
		const gitDir = resolveGitDirectory(this.projectRoot);
		if (gitDir) {
			try {
				const { stdout } = await execFileAsync(
					'git',
					['-C', this.projectRoot, 'status', '--porcelain', '-uall'],
					{ timeout: GIT_CMD_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
				);
				for (const rel of parseGitPorcelainPaths(stdout)) {
					if (isRelevantMetadataFile(rel)) {
						candidates.add(path.resolve(this.projectRoot, rel));
					}
				}
				const prevHead = manifest.sources.find((s) => s.gitHead)?.gitHead;
				const currHead = await readCurrentGitHeadSha(this.projectRoot);
				if (prevHead && currHead && prevHead !== currHead) {
					const diffRes = await execFileAsync(
						'git',
						['-C', this.projectRoot, 'diff', '--name-only', prevHead, currHead],
						{ timeout: GIT_CMD_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
					).catch(() => ({ stdout: '' }));
					for (const rel of diffRes.stdout.split(/\r?\n/)) {
						const trimmed = rel.trim();
						if (trimmed && isRelevantMetadataFile(trimmed)) {
							candidates.add(path.resolve(this.projectRoot, trimmed));
						}
					}
				}
				return candidates;
			} catch {
				// Fallback к асинхронному stat ниже
			}
		}

		// Fallback для проектов без Git или при таймауте git: при фоновом SWR не блокируем Extension Host
		// обходом десятков тысяч файлов (актуальность .mdo отслеживает FileSystemWatcher, а полный stat идёт по Refresh).
		const indexedItems = this.buildIndexedItemsMap();
		if (!deep && indexedItems.size > NON_GIT_DEEP_STAT_OBJECT_LIMIT) {
			return candidates;
		}
		const entries = Array.from(indexedItems.entries());
		let processed = 0;
		await runWithBoundedConcurrency(entries, STAT_FALLBACK_CONCURRENCY, async ([normKey, item]) => {
			if (this.disposed) {
				return;
			}
			const abs = path.join(this.projectRoot, item.relativePath);
			const st = await statOrUndefined(abs);
			if (!st || st.mtimeMs !== item.mtimeMs || st.size !== item.size) {
				candidates.add(abs);
			}
			processed += 1;
			if (processed % 64 === 0) {
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
			void normKey;
		});
		return candidates;
	}

	/**
	 * Инкрементально применяет изменения набора `.mdo` / `.distr` файлов в L1 и L2 (< 10 мс на 1 `.mdo`).
	 */
	async applyDelta(changedPaths: readonly string[]): Promise<MetadataIndexDeltaEvent | undefined> {
		if (this.disposed || changedPaths.length === 0) {
			return undefined;
		}
		const relevantAbs: string[] = [];
		const seenKeys = new Set<string>();
		for (const raw of changedPaths) {
			if (!raw || !isRelevantMetadataFile(raw)) {
				continue;
			}
			const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(this.projectRoot, raw);
			if (!isUnderProjectRoot(this.projectRoot, abs)) {
				continue;
			}
			const key = normalizePathKey(abs);
			if (!seenKeys.has(key)) {
				seenKeys.add(key);
				relevantAbs.push(abs);
			}
		}
		if (relevantAbs.length === 0) {
			return undefined;
		}

		if (!this.catalogSnapshot || !this.manifest) {
			await this.ensureLoadedFromL2OrBuild();
		}
		const snapshot = this.catalogSnapshot;
		const manifest = this.manifest;
		if (!snapshot || !manifest) {
			return undefined;
		}

		// Проверяем, не затронут ли Configuration.mdo какого-либо источника
		for (const abs of relevantAbs) {
			const relPosix = toPosixRelative(this.projectRoot, abs);
			if (
				path.basename(abs).toLowerCase() === 'configuration.mdo' ||
				snapshot.sources.some((s) => s.configurationXmlRelativePath === relPosix)
			) {
				await this.rebuildFull();
				const fullEvt: MetadataIndexDeltaEvent = {
					projectRoot: this.projectRoot,
					kind: 'full',
					changedPaths: relevantAbs,
					timestamp: Date.now(),
				};
				this.emitDelta(fullEvt);
				return fullEvt;
			}
		}

		const modifiedSourceIds = new Set<string>();
		const distrModifiedSourceIds = new Set<string>();
		const commandsInvalidatedSourceIds = new Set<string>();
		const actuallyChangedPaths: string[] = [];
		const nextSources = snapshot.sources.map((src) => ({
			...src,
			itemsByType: { ...src.itemsByType },
		}));
		let nextManifestEntries = [...manifest.sources];

		for (const abs of relevantAbs) {
			const relPosix = toPosixRelative(this.projectRoot, abs);

			// 1. Обработка Configuration.distr
			if (path.basename(abs).toLowerCase() === EDT_SUPPORT_RULES_FILE.toLowerCase()) {
				const targetIdx = nextSources.findIndex(
					(s) =>
						s.configurationXmlRelativePath &&
						path.posix.dirname(s.configurationXmlRelativePath) === path.posix.dirname(relPosix)
				);
				if (targetIdx >= 0) {
					const targetSrc = nextSources[targetIdx];
					invalidateEdtSupportRulesCache(abs);
					const st = await statOrUndefined(abs);
					if (st) {
						const bytes = await fs.readFile(abs).catch(() => undefined);
						if (bytes) {
							const model = parseEdtSupportRulesXml(bytes);
							this.supportBySource.set(targetSrc.id, model);
							nextSources[targetIdx] = this.applySupportModelToCatalogSource(targetSrc, model);
							nextManifestEntries = nextManifestEntries.map((e) =>
								e.id === targetSrc.id
									? {
										...e,
										distrRelPath: relPosix,
										distrMtimeMs: st.mtimeMs,
										distrSize: st.size,
										distrGenerationId: model.generationId,
									}
									: e
							);
							modifiedSourceIds.add(targetSrc.id);
							distrModifiedSourceIds.add(targetSrc.id);
							actuallyChangedPaths.push(abs);
						}
					} else {
						this.supportBySource.delete(targetSrc.id);
						nextSources[targetIdx] = this.applySupportModelToCatalogSource(targetSrc, undefined);
						nextManifestEntries = nextManifestEntries.map((e) =>
							e.id === targetSrc.id
								? {
									...e,
									distrRelPath: undefined,
									distrMtimeMs: undefined,
									distrSize: undefined,
									distrGenerationId: undefined,
								}
								: e
						);
						modifiedSourceIds.add(targetSrc.id);
						distrModifiedSourceIds.add(targetSrc.id);
						actuallyChangedPaths.push(abs);
					}
				}
				continue;
			}

			// 2. Обработка объектного .mdo
			const matchedSourceIdx = this.findOwningSourceIndex(nextSources, relPosix);
			if (matchedSourceIdx < 0) {
				continue;
			}
			const ownerSrc = nextSources[matchedSourceIdx];
			const relFromSrc =
				ownerSrc.metadataRootRelativePath === '' || ownerSrc.metadataRootRelativePath === '.'
					? relPosix
					: relPosix.slice(ownerSrc.metadataRootRelativePath.length + 1);
			const segments = relFromSrc.split('/');
			if (segments.length !== 3) {
				// Например, вложенная форма/команда (<Folder>/<Obj>/Forms/<Form>/<Form>.mdo или Commands)
				// Для Commands сбрасываем L1 и помечаем L2 команды источника как устаревшие
				if (
					segments.includes('Commands') ||
					segments[0] === 'CommonCommands' ||
					segments[0] === 'CommandGroups' ||
					segments[0] === 'Subsystems'
				) {
					this.commandsBySource.delete(ownerSrc.id);
					commandsInvalidatedSourceIds.add(ownerSrc.id);
					actuallyChangedPaths.push(abs);
				}
				continue;
			}

			const [folderName, objDirName, fileName] = segments;
			if (fileName.toLowerCase() !== `${objDirName}.mdo`.toLowerCase()) {
				continue;
			}
			const mapping = MAPPING_BY_FOLDER.get(folderName.toLowerCase());
			const objectType =
				mapping?.objectType ??
				(folderName === 'ExternalDataProcessors'
					? 'ExternalDataProcessor'
					: folderName === 'ExternalReports'
						? 'ExternalReport'
						: undefined);
			if (!objectType) {
				continue;
			}

			const header = await readMdoHeaderAsync(abs);
			const existingList = [...(ownerSrc.itemsByType[objectType] ?? [])];
			const existingIdx = existingList.findIndex(
				(it) => it.relativePath.toLowerCase() === relPosix.toLowerCase() || it.name === objDirName
			);

			if (!header.exists) {
				if (existingIdx >= 0) {
					existingList.splice(existingIdx, 1);
					ownerSrc.itemsByType[objectType] = existingList;
					modifiedSourceIds.add(ownerSrc.id);
					commandsInvalidatedSourceIds.add(ownerSrc.id);
					actuallyChangedPaths.push(abs);
					this.invalidateObjectDerivations(ownerSrc.id, objectType, objDirName, true);
				}
				continue;
			}

			const rules = this.supportBySource.get(ownerSrc.id) ?? (await this.getSupportRules(ownerSrc.id));
			const support = rules && header.uuid ? rules.effectiveState(header.uuid) : undefined;
			const objDirAbs = path.dirname(abs);
			const openInfo = resolveDeterministicOpenDescriptor(this.projectRoot, objectType, objDirAbs, relPosix);
			const updatedItem: CompactCatalogItem = {
				objectType,
				name: objDirName,
				relativePath: relPosix,
				...(header.uuid ? { uuid: header.uuid } : {}),
				...(header.synonym ? { synonym: header.synonym } : {}),
				...(header.objectBelonging ? { objectBelonging: header.objectBelonging } : {}),
				...(support ? { support } : {}),
				...(header.templateKind ? { templateKind: header.templateKind } : {}),
				...(openInfo.moduleRelativePath ? { moduleRelPath: openInfo.moduleRelativePath } : {}),
				...(openInfo.formRelPath ? { formRelPath: openInfo.formRelPath } : {}),
				...(header.mtimeMs !== undefined ? { mtimeMs: header.mtimeMs } : {}),
				...(header.size !== undefined ? { size: header.size } : {}),
			};

			if (existingIdx >= 0) {
				if (itemsEqual(existingList[existingIdx], updatedItem)) {
					continue;
				}
				existingList[existingIdx] = updatedItem;
			} else {
				existingList.push(updatedItem);
			}
			ownerSrc.itemsByType[objectType] = existingList;
			modifiedSourceIds.add(ownerSrc.id);
			commandsInvalidatedSourceIds.add(ownerSrc.id);
			actuallyChangedPaths.push(abs);
			this.invalidateObjectDerivations(ownerSrc.id, objectType, objDirName, false);
		}

		if ((modifiedSourceIds.size === 0 && commandsInvalidatedSourceIds.size === 0) || actuallyChangedPaths.length === 0) {
			return undefined;
		}

		const now = Date.now();
		const nextSnapshot: CompactCatalogSnapshot = {
			...snapshot,
			generatedAt: now,
			sources: nextSources,
		};
		nextManifestEntries = nextManifestEntries.map((entry) => {
			const catalogModified = modifiedSourceIds.has(entry.id);
			const commandsInvalidated = commandsInvalidatedSourceIds.has(entry.id);
			if (!catalogModified && !commandsInvalidated) {
				return entry;
			}
			const src = nextSources.find((s) => s.id === entry.id);
			if (!src) {
				return commandsInvalidated ? { ...entry, commandsInvalidatedAt: now } : entry;
			}
			const count = Object.values(src.itemsByType).reduce((acc, list) => acc + list.length, 0);
			return {
				...entry,
				objectCount: count,
				shardKinds: Object.keys(src.itemsByType),
				...(commandsInvalidated ? { commandsInvalidatedAt: now } : {}),
			};
		});
		const nextManifest: MetadataIndexManifest = {
			...manifest,
			updatedAt: now,
			sources: nextManifestEntries,
		};

		this.catalogSnapshot = nextSnapshot;
		this.manifest = nextManifest;
		this.projectTreeCache = undefined;

		await this.runSerializedWrite(async () => {
			for (const srcId of modifiedSourceIds) {
				const src = nextSources.find((s) => s.id === srcId);
				if (src) {
					await this.store.writeCatalog(srcId, src);
				}
				if (distrModifiedSourceIds.has(srcId)) {
					const rules = this.supportBySource.get(srcId);
					if (rules) {
						await this.store.writeSupportRules(srcId, rules);
					}
				}
			}
			await this.store.writeManifest(nextManifest);
		});

		const eventSourceIds = new Set([...modifiedSourceIds, ...commandsInvalidatedSourceIds]);
		const event: MetadataIndexDeltaEvent = {
			projectRoot: this.projectRoot,
			sourceId: eventSourceIds.size === 1 ? Array.from(eventSourceIds)[0] : undefined,
			kind: 'delta',
			changedPaths: actuallyChangedPaths,
			timestamp: now,
		};
		this.emitDelta(event);
		return event;
	}

	private findOwningSourceIndex(sources: readonly CompactCatalogSource[], relPosix: string): number {
		let bestIdx = -1;
		let bestScore = -1;
		const lowerRel = relPosix.toLowerCase();
		const isExtArtifactPath =
			lowerRel.startsWith('externaldataprocessors/') || lowerRel.startsWith('externalreports/');
		for (let i = 0; i < sources.length; i += 1) {
			const src = sources[i];
			const rootRel = src.metadataRootRelativePath;
			if (rootRel === undefined) {
				continue;
			}
			if (rootRel === '' || rootRel === '.') {
				const rootScore = (src.kind === 'external') === isExtArtifactPath ? 1 : 0;
				if (rootScore > bestScore) {
					bestIdx = i;
					bestScore = rootScore;
				}
				continue;
			}
			const prefix = `${rootRel.toLowerCase()}/`;
			if (lowerRel.startsWith(prefix)) {
				const score = prefix.length + 1;
				if (score > bestScore) {
					bestIdx = i;
					bestScore = score;
				}
			}
		}
		return bestIdx;
	}

	private invalidateObjectDerivations(
		sourceId: string,
		objectType: string,
		objName: string,
		_removed: boolean
	): void {
		const lowerKind = objectType.charAt(0).toLowerCase() + objectType.slice(1);
		const srcShards = this.shardsBySource.get(sourceId);
		const shard = srcShards?.get(lowerKind) ?? srcShards?.get(objectType);
		if (shard) {
			delete shard[objName];
		}
		this.commandsBySource.delete(sourceId);
	}

	dispose(): void {
		this.disposed = true;
		if (this.swrDelayTimer) {
			clearTimeout(this.swrDelayTimer);
			this.swrDelayTimer = undefined;
		}
		this.deltaListeners.clear();
		this.supportBySource.clear();
		this.commandsBySource.clear();
		this.shardsBySource.clear();
		this.projectTreeCache = undefined;
		this.catalogSnapshot = undefined;
		this.manifest = undefined;
	}
}
