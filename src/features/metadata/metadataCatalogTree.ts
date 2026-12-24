/**
 * Асинхронная служба чтения дерева метаданных проекта 1C:EDT поверх индекса `WorkspaceMetadataIndex` (`0 sync_fs`).
 *
 * @module metadata/metadataCatalogTree
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	detectedSourceDirs,
	directoryKey,
	resolveProjectLayout,
} from '../../shared/workspace/layoutScanner';
import { discoverEdtExternalFoldersAsync, discoverEdtSourcesAsync } from './edtFastScanner';
import { buildEdtProjectMetadataTreeAsync } from './edtMetadataTree';
import {
	cacheFilePath,
	readCachedEntry,
	runtimeSalt,
	sourceFingerprint,
	writeCached,
} from './metadataCache';
import { resolveMetadataSolutionRoot } from './metadataSolutionRoot';
import { WorkspaceMetadataIndexHost } from './workspaceMetadataIndexHost';

export { resolveMetadataSolutionRoot } from './metadataSolutionRoot';

const catalogLog = logger.scope('metadata');

export interface ProjectMetadataTreeDto {
	readonly projectRoot: string;
	readonly mainSchemaVersion: string;
	readonly mainSchemaVersionFlag: string;
	readonly sources: MetadataSourceDto[];
}

export interface MetadataSourceDto {
	readonly kind: string;
	readonly id: string;
	readonly label: string;
	readonly configurationXmlRelativePath: string;
	readonly metadataRootRelativePath: string;
	readonly schemaVersion?: string;
	readonly version?: string;
	readonly schemaSupported?: boolean;
	readonly support?: string;
	readonly supportEditingEnabled?: boolean;
	readonly supportGeneration?: string;
	readonly groups: MetadataGroupDto[];
}

export interface MetadataSubgroupDto {
	readonly id: string;
	readonly label: string;
	readonly iconHint: string;
	readonly items: MetadataItemDto[];
}

export interface MetadataGroupDto {
	readonly id: string;
	readonly label: string;
	readonly iconHint: string;
	readonly items: MetadataItemDto[];
	readonly subgroups?: MetadataSubgroupDto[];
}

export type MetadataOpenAction = 'form' | 'module' | 'properties';

export interface MetadataItemOpenDto {
	readonly action: MetadataOpenAction;
	readonly relativePath?: string;
	readonly moduleRelativePath?: string;
}

export interface MetadataItemDto {
	readonly objectType: string;
	readonly name: string;
	readonly relativePath: string;
	readonly objectBelonging?: string;
	readonly support?: string;
	readonly synonym?: string;
	readonly open?: MetadataItemOpenDto;
}

export interface MetadataObjectOpen {
	readonly action: MetadataOpenAction;
	readonly fsPath?: string;
	readonly moduleFsPath?: string;
}

export interface LoadProjectMetadataTreeOptions {
	readonly forceRevalidate?: boolean;
}

const solutionRootByKey = new Map<string, string>();
const observedIndexes = new WeakSet<object>();

function supportEnabledSetting(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('metadata.supportEnabled') !== false;
}

/** Преобразует относительные пути открытия из DTO в абсолютные пути внутри рабочей области. */
export function resolveMetadataOpen(
	dto: MetadataItemOpenDto | undefined,
	workspaceRoot: string
): MetadataObjectOpen | undefined {
	if (!dto) {
		return undefined;
	}
	if (dto.action === 'properties') {
		return { action: 'properties' };
	}
	if ((dto.action !== 'form' && dto.action !== 'module') || !dto.relativePath) {
		return undefined;
	}
	return {
		action: dto.action,
		fsPath: path.join(workspaceRoot, dto.relativePath),
		moduleFsPath: dto.moduleRelativePath ? path.join(workspaceRoot, dto.moduleRelativePath) : undefined,
	};
}

function cacheKeyFor(requestedAbs: string, workspaceFolders: readonly string[]): string {
	const foldersPart = workspaceFolders.map((dir) => directoryKey(dir)).sort().join('\0');
	return `${directoryKey(requestedAbs)}\0${foldersPart}`;
}

function invalidateSolutionRoot(targetAbs: string): void {
	const keyTarget = directoryKey(targetAbs);
	for (const [key, solutionAbs] of solutionRootByKey.entries()) {
		const sep = key.indexOf('\0');
		const requested = sep >= 0 ? key.slice(0, sep) : key;
		if (requested === keyTarget || directoryKey(solutionAbs) === keyTarget) {
			solutionRootByKey.delete(key);
		}
	}
}

function subscribeDeltaInvalidation(index: {
	onDidChangeDelta: (
		listener: (event: { projectRoot: string; kind: 'full' | 'delta' | 'invalidated' }) => void
	) => unknown;
}): void {
	if (observedIndexes.has(index)) {
		return;
	}
	observedIndexes.add(index);
	index.onDidChangeDelta((event) => {
		if (event.kind === 'full' || event.kind === 'invalidated') {
			invalidateSolutionRoot(event.projectRoot);
		}
	});
}

/** Сбрасывает кэш соответствия `configRoot -> solutionRoot`. */
export function clearMetadataSolutionRootCache(): void {
	solutionRootByKey.clear();
}

async function detectFormatsAndExternals(solutionRootAbs: string): Promise<{
	hasDesigner: boolean;
	hasEdt: boolean;
	edtExternalFolders: string[];
}> {
	const [layout, edtSources, discoveredExt] = await Promise.all([
		resolveProjectLayout(solutionRootAbs),
		discoverEdtSourcesAsync(solutionRootAbs),
		discoverEdtExternalFoldersAsync(solutionRootAbs),
	]);

	const roots = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.extensions,
		...layout.testExtensions,
		...layout.others,
		...layout.processors,
		...layout.reports,
		...layout.testProcessors,
	];

	const hasDesigner = roots.some((entry) => entry.format === 'designer');
	const rawExternals = [
		...discoveredExt,
		...layout.externals,
		...layout.externals.map((dir) => path.join(dir, 'src')),
		...layout.processors.filter((entry) => entry.format === 'edt').map((entry) => entry.dir),
		...layout.reports.filter((entry) => entry.format === 'edt').map((entry) => entry.dir),
		...layout.testProcessors.filter((entry) => entry.format === 'edt').map((entry) => entry.dir),
	];

	const unique = new Map<string, string>();
	for (const folder of rawExternals) {
		if (!folder) {
			continue;
		}
		const resolved = path.normalize(path.resolve(folder));
		const key = directoryKey(resolved);
		if (!unique.has(key)) {
			unique.set(key, resolved);
		}
	}
	const edtExternalFolders = Array.from(unique.values());
	const hasEdt =
		edtSources.length > 0 ||
		edtExternalFolders.length > 0 ||
		roots.some((entry) => entry.format === 'edt');

	return { hasDesigner, hasEdt, edtExternalFolders };
}

function splitExternalSources(tree: ProjectMetadataTreeDto): ProjectMetadataTreeDto {
	const out: MetadataSourceDto[] = [];
	for (const source of tree.sources) {
		if (source.kind !== 'external') {
			out.push(source);
			continue;
		}
		const reports = source.groups.find((g) => g.id === 'reports');
		if (reports && reports.items.length > 0) {
			out.push({
				...source,
				kind: 'externalErf',
				id: 'externalErf',
				label: 'Внешние отчёты',
				groups: [{ id: 'content', label: 'Внешние отчёты', iconHint: 'report', items: reports.items }],
			});
		}
		const processors = source.groups.find((g) => g.id === 'dataProcessors');
		if (processors && processors.items.length > 0) {
			out.push({
				...source,
				kind: 'externalEpf',
				id: 'externalEpf',
				label: 'Внешние обработки',
				groups: [{ id: 'content', label: 'Внешние обработки', iconHint: 'processor', items: processors.items }],
			});
		}
	}
	return { ...tree, sources: out };
}

function isTreeDto(value: unknown): value is ProjectMetadataTreeDto {
	if (value === null || typeof value !== 'object') {
		return false;
	}
	const rec = value as Record<string, unknown>;
	return (
		typeof rec.projectRoot === 'string' &&
		typeof rec.mainSchemaVersion === 'string' &&
		typeof rec.mainSchemaVersionFlag === 'string' &&
		Array.isArray(rec.sources)
	);
}

/** Загружает дерево метаданных проекта или решения 1C:EDT. */
export async function loadProjectMetadataTree(
	context: vscode.ExtensionContext,
	projectRoot: string,
	options?: LoadProjectMetadataTreeOptions
): Promise<ProjectMetadataTreeDto> {
	const requestedAbs = path.normalize(path.resolve(projectRoot));
	const workspaceFolders = (vscode.workspace.workspaceFolders ?? [])
		.filter((folder) => folder.uri.scheme === 'file')
		.map((folder) => folder.uri.fsPath);
	const key = cacheKeyFor(requestedAbs, workspaceFolders);
	const supportEnabled = supportEnabledSetting();

	if (options?.forceRevalidate === true) {
		invalidateSolutionRoot(requestedAbs);
	} else {
		const cachedRoot = solutionRootByKey.get(key);
		if (cachedRoot) {
			const warm = WorkspaceMetadataIndexHost.tryGet(cachedRoot);
			if (warm) {
				subscribeDeltaInvalidation(warm);
				return splitExternalSources(await warm.getProjectMetadataTree({ supportEnabled }));
			}
		}
	}

	const solutionRootAbs = await resolveMetadataSolutionRoot(requestedAbs, workspaceFolders);

	if (options?.forceRevalidate !== true) {
		const warm = WorkspaceMetadataIndexHost.tryGet(solutionRootAbs);
		if (warm) {
			solutionRootByKey.set(key, solutionRootAbs);
			subscribeDeltaInvalidation(warm);
			return splitExternalSources(await warm.getProjectMetadataTree({ supportEnabled }));
		}
	}

	const { hasDesigner, hasEdt, edtExternalFolders } = await detectFormatsAndExternals(solutionRootAbs);
	if (!hasEdt) {
		if (hasDesigner) {
			catalogLog.info('дерево метаданных: выгрузка конфигуратора без 1C:EDT (.mdo) не поддерживается');
		}
		solutionRootByKey.set(key, solutionRootAbs);
		return {
			projectRoot: solutionRootAbs,
			mainSchemaVersion: '',
			mainSchemaVersionFlag: '',
			sources: [],
		};
	}

	try {
		const index = await WorkspaceMetadataIndexHost.getOrCreate(context, solutionRootAbs, {
			externalFolders: edtExternalFolders,
			supportEnabled,
		});
		subscribeDeltaInvalidation(index);
		if (options?.forceRevalidate === true) {
			await WorkspaceMetadataIndexHost.revalidate(solutionRootAbs);
		}
		solutionRootByKey.set(key, solutionRootAbs);
		const tree = await index.getProjectMetadataTree({
			supportEnabled,
			externalFolders: edtExternalFolders,
		});
		return splitExternalSources(tree);
	} catch (error) {
		catalogLog.warn(
			`индекс метаданных недоступен, откат на прямое чтение: ${
				error instanceof Error ? error.message : String(error)
			}`
		);
	}

	solutionRootByKey.set(key, solutionRootAbs);

	const dirs = await detectedSourceDirs(solutionRootAbs);
	const cacheFile = cacheFilePath(context, 'project-metadata-tree', solutionRootAbs, dirs.cf);
	const salt = [
		'project-metadata-tree-edt-native',
		await runtimeSalt(),
		`поддержка:${supportEnabled}`,
		JSON.stringify(edtExternalFolders),
	];
	const [cached, fingerprint] = await Promise.all([
		readCachedEntry(cacheFile, isTreeDto),
		sourceFingerprint(solutionRootAbs, salt),
	]);
	if (cached && fingerprint === cached.fingerprint) {
		catalogLog.debug('дерево метаданных (EDT) из кэша');
		return cached.payload;
	}

	const raw = await buildEdtProjectMetadataTreeAsync(solutionRootAbs, {
		externalFolders: edtExternalFolders,
	});
	const tree = splitExternalSources(raw);
	await writeCached(cacheFile, fingerprint, tree);
	return tree;
}
