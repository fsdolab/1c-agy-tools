/**
 * Загрузка нативного дерева метаданных проекта 1C:EDT (`project-metadata-tree`).
 * @module metadataTreeService
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { detectedSourceDirs } from '../../shared/sourcePaths';
import { directoryKey, resolveProjectLayout } from '../../shared/projectLayout';
import { discoverEdtExternalFoldersAsync, discoverEdtSourcesAsync } from './edtFastScanner';
import { buildEdtProjectMetadataTreeAsync } from './edtMetadataTree';
import { cacheFilePath, readCachedEntry, runtimeSalt, sourceFingerprint, writeCached } from './metadataCache';
import { resolveMetadataSolutionRoot } from './metadataSolutionRoot';
import { WorkspaceMetadataIndexHost } from './workspaceMetadataIndexHost';

export { resolveMetadataSolutionRoot } from './metadataSolutionRoot';

const log = logger.scope('metadata');

function supportEnabled(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('metadata.supportEnabled') !== false;
}

/** Структура дерева метаданных проекта. */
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
	/** Версия совместимости или выгрузки источника; у внешних файлов пусто. */
	readonly schemaVersion?: string;
	/** Версия конфигурации или расширения (`Version`). Пусто у внешних отчётов и обработок. */
	readonly version?: string;
	/** Формат поддерживается нативным анализатором; `false` у неподдерживаемого источника: состав пуст. */
	readonly schemaSupported?: boolean;
	/** Правило поддержки самого корня конфигурации: locked либо editable. */
	readonly support?: string;
	/** Возможность изменения включена: без неё правила не правятся. */
	readonly supportEditingEnabled?: boolean;
	/** Отпечаток правил поддержки на момент чтения дерева. */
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

/** Что открывать по клику: форма, модуль или свойства объекта. */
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
	/** Принадлежность объекта расширения: `Adopted` у заимствованного; у конфигурации пусто. */
	readonly objectBelonging?: string;
	/** Поддержка поставщика: locked - изменение запрещено, editable - разрешено. */
	readonly support?: string;
	/** Синоним объекта: участвует в поиске по дереву. */
	readonly synonym?: string;
	/** Необязательная цель открытия; клик в IDE работает и без неё. */
	readonly open?: MetadataItemOpenDto;
}

/** Абсолютные пути цели открытия: relativePath из дерева склеивается с корнем проекта. */
export interface MetadataObjectOpen {
	readonly action: MetadataOpenAction;
	readonly fsPath?: string;
	readonly moduleFsPath?: string;
}

/**
 * Переводит цель открытия из DTO дерева в абсолютные пути.
 *
 * @param dto Поле {@code open} объекта из дерева метаданных.
 * @param workspaceRoot Корень проекта.
 * @returns Цель с абсолютными путями или {@code undefined}, если открывать нечего.
 */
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

async function detectWorkspaceFormats(projectRootAbs: string): Promise<{
	hasDesigner: boolean;
	hasEdt: boolean;
	edtExternalFolders: string[];
}> {
	const [layout, edtConfigSources, discoveredExternalFolders] = await Promise.all([
		resolveProjectLayout(projectRootAbs),
		discoverEdtSourcesAsync(projectRootAbs),
		discoverEdtExternalFoldersAsync(projectRootAbs),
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
	const hasDesigner = roots.some((root) => root.format === 'designer');
	const rawExternalFolders = [
		...discoveredExternalFolders,
		...layout.externals,
		...layout.externals.map((d) => path.join(d, 'src')),
		...layout.processors.filter((r) => r.format === 'edt').map((r) => r.dir),
		...layout.reports.filter((r) => r.format === 'edt').map((r) => r.dir),
		...layout.testProcessors.filter((r) => r.format === 'edt').map((r) => r.dir),
	];
	const extFolderMap = new Map<string, string>();
	for (const folder of rawExternalFolders) {
		if (!folder) {
			continue;
		}
		const normalized = path.normalize(path.resolve(folder));
		const key = directoryKey(normalized);
		if (!extFolderMap.has(key)) {
			extFolderMap.set(key, normalized);
		}
	}
	const edtExternalFolders = Array.from(extFolderMap.values());
	const hasEdt =
		edtConfigSources.length > 0 ||
		edtExternalFolders.length > 0 ||
		roots.some((root) => root.format === 'edt');
	return { hasDesigner, hasEdt, edtExternalFolders };
}

const solutionRootMemo = new Map<string, string>();
const memoSubscribedIndexes = new WeakSet<object>();

function buildSolutionRootMemoKey(requestedAbs: string, workspaceFolders: readonly string[]): string {
	const foldersKey = workspaceFolders.map((f) => directoryKey(f)).sort().join('\0');
	return `${directoryKey(requestedAbs)}\0${foldersKey}`;
}

function invalidateSolutionRootMemoForRoot(targetAbs: string): void {
	const targetKey = directoryKey(targetAbs);
	for (const [memoKey, resolvedRoot] of solutionRootMemo.entries()) {
		const sepIdx = memoKey.indexOf('\0');
		const requestedKey = sepIdx >= 0 ? memoKey.slice(0, sepIdx) : memoKey;
		if (requestedKey === targetKey || directoryKey(resolvedRoot) === targetKey) {
			solutionRootMemo.delete(memoKey);
		}
	}
}

function ensureMemoDeltaInvalidation(index: {
	onDidChangeDelta: (listener: (event: { projectRoot: string; kind: 'full' | 'delta' | 'invalidated' }) => void) => unknown;
}): void {
	if (memoSubscribedIndexes.has(index)) {
		return;
	}
	memoSubscribedIndexes.add(index);
	index.onDidChangeDelta((event) => {
		if (event.kind === 'full' || event.kind === 'invalidated') {
			invalidateSolutionRootMemoForRoot(event.projectRoot);
		}
	});
}

/** Очищает in-memory кэш соответствия `configRoot -> solutionRoot`. */
export function clearMetadataSolutionRootCache(): void {
	solutionRootMemo.clear();
}

function normalizeEdtTreeSources(tree: ProjectMetadataTreeDto): ProjectMetadataTreeDto {
	const sources: MetadataSourceDto[] = [];
	for (const src of tree.sources) {
		if (src.kind !== 'external') {
			sources.push(src);
			continue;
		}
		const reportsGroup = src.groups.find((g) => g.id === 'reports');
		const processorsGroup = src.groups.find((g) => g.id === 'dataProcessors');
		if (reportsGroup && reportsGroup.items.length > 0) {
			sources.push({
				...src,
				kind: 'externalErf',
				id: 'externalErf',
				label: 'Внешние отчёты',
				groups: [{ id: 'content', label: 'Внешние отчёты', iconHint: 'report', items: reportsGroup.items }],
			});
		}
		if (processorsGroup && processorsGroup.items.length > 0) {
			sources.push({
				...src,
				kind: 'externalEpf',
				id: 'externalEpf',
				label: 'Внешние обработки',
				groups: [{ id: 'content', label: 'Внешние обработки', iconHint: 'processor', items: processorsGroup.items }],
			});
		}
	}
	return { ...tree, sources };
}

export interface LoadProjectMetadataTreeOptions {
	readonly forceRevalidate?: boolean;
}

/**
 * Дерево метаданных корня рабочей области (нативный разбор 1C:EDT без Java).
 * Для выгрузок конфигуратора без `.mdo` возвращает пустой список источников.
 */
export async function loadProjectMetadataTree(
	context: vscode.ExtensionContext,
	projectRoot: string,
	options?: LoadProjectMetadataTreeOptions
): Promise<ProjectMetadataTreeDto> {
	const requestedAbs = path.normalize(path.resolve(projectRoot));
	const workspaceFolders = (vscode.workspace.workspaceFolders ?? [])
		.filter((f) => f.uri.scheme === 'file')
		.map((f) => f.uri.fsPath);
	const memoKey = buildSolutionRootMemoKey(requestedAbs, workspaceFolders);
	const useSupport = supportEnabled();

	if (options?.forceRevalidate === true) {
		invalidateSolutionRootMemoForRoot(requestedAbs);
	} else {
		const memoRoot = solutionRootMemo.get(memoKey);
		if (memoRoot) {
			const existingIndex = WorkspaceMetadataIndexHost.tryGet(memoRoot);
			if (existingIndex) {
				ensureMemoDeltaInvalidation(existingIndex);
				const rawTree = await existingIndex.getProjectMetadataTree({
					supportEnabled: useSupport,
				});
				return normalizeEdtTreeSources(rawTree);
			}
		}
	}

	const abs = await resolveMetadataSolutionRoot(requestedAbs, workspaceFolders);

	if (options?.forceRevalidate !== true) {
		const existingIndex = WorkspaceMetadataIndexHost.tryGet(abs);
		if (existingIndex) {
			solutionRootMemo.set(memoKey, abs);
			ensureMemoDeltaInvalidation(existingIndex);
			const rawTree = await existingIndex.getProjectMetadataTree({
				supportEnabled: useSupport,
			});
			return normalizeEdtTreeSources(rawTree);
		}
	}

	const { hasDesigner, hasEdt, edtExternalFolders } = await detectWorkspaceFormats(abs);

	if (!hasEdt) {
		if (hasDesigner) {
			log.info('дерево метаданных: выгрузка конфигуратора без 1C:EDT (.mdo) не поддерживается');
		}
		solutionRootMemo.set(memoKey, abs);
		return {
			projectRoot: abs,
			mainSchemaVersion: '',
			mainSchemaVersionFlag: '',
			sources: [],
		};
	}

	try {
		const index = await WorkspaceMetadataIndexHost.getOrCreate(context, abs, {
			externalFolders: edtExternalFolders,
			supportEnabled: useSupport,
		});
		ensureMemoDeltaInvalidation(index);
		if (options?.forceRevalidate === true) {
			await WorkspaceMetadataIndexHost.revalidate(abs);
		}
		solutionRootMemo.set(memoKey, abs);
		const rawTree = await index.getProjectMetadataTree({
			supportEnabled: useSupport,
			externalFolders: edtExternalFolders,
		});
		return normalizeEdtTreeSources(rawTree);
	} catch (err) {
		log.warn(`индекс метаданных недоступен, откат на прямое чтение: ${err instanceof Error ? err.message : String(err)}`);
	}

	solutionRootMemo.set(memoKey, abs);

	const dirs = await detectedSourceDirs(abs);
	const cacheFile = cacheFilePath(context, 'project-metadata-tree', abs, dirs.cf);
	const salt = [
		'project-metadata-tree-edt-native',
		await runtimeSalt(),
		`поддержка:${useSupport}`,
		JSON.stringify(edtExternalFolders),
	];
	const [entry, fingerprint] = await Promise.all([
		readCachedEntry(cacheFile, isProjectMetadataTreeDto),
		sourceFingerprint(abs, salt),
	]);
	if (entry && fingerprint === entry.fingerprint) {
		log.debug('дерево метаданных (EDT) из кэша');
		return entry.payload;
	}
	const rawTree = await buildEdtProjectMetadataTreeAsync(abs, { externalFolders: edtExternalFolders });
	const tree = normalizeEdtTreeSources(rawTree);
	await writeCached(cacheFile, fingerprint, tree);
	return tree;
}

function isProjectMetadataTreeDto(v: unknown): v is ProjectMetadataTreeDto {
	if (v === null || typeof v !== 'object') {
		return false;
	}
	const o = v as Record<string, unknown>;
	return (
		typeof o.projectRoot === 'string' &&
		typeof o.mainSchemaVersion === 'string' &&
		typeof o.mainSchemaVersionFlag === 'string' &&
		Array.isArray(o.sources)
	);
}
