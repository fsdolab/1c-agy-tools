/**
 * Загрузка JSON-дерева метаданных из md-sparrow (`project-metadata-tree`).
 * @module metadataTreeService
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { clearMdSparrowJarCache, ensureMdSparrowRuntime } from './mdSparrowBootstrap';
import { isMdSparrowUnknownCommandError, MdSparrowOutdatedError } from './mdSparrowErrors';
import { logger } from '../../shared/logger';
import { detectedSourceDirs } from '../../shared/sourcePaths';
import { resolveProjectLayout } from '../../shared/projectLayout';
import { buildEdtProjectMetadataTree, discoverEdtSources } from './edtMetadataTree';
import { runMdSparrowParamsRead, supportEnabled, type MdSparrowParams } from './mdSparrowParams';
import { cacheFilePath, readCachedEntry, runtimeSalt, sourceFingerprint, writeCached } from './mdSparrowCache';

const log = logger.scope('metadata');

/** Контракт с md-sparrow {@link io.github.yellowhammer.designerxml.cf.ProjectMetadataTreeDto}. */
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
	/** Версия выгрузки источника (`MetaDataObject/@version`); у внешних файлов пусто. */
	readonly schemaVersion?: string;
	/** Версия конфигурации или расширения (`Version`). Пусто у внешних отчётов и обработок. */
	readonly version?: string;
	/** Формат выгрузки читается md-sparrow; `false` у расширения чужого формата: состав пуст. */
	readonly schemaSupported?: boolean;
	/** Правило поддержки самого корня конфигурации: locked либо editable. */
	readonly support?: string;
	/** Возможность изменения включена конфигуратором: без неё правила не правятся. */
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

/** Что открывать по клику: контракт {@code MdObjectOpen.Target} из md-sparrow. */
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
	/** Необязательная цель открытия из md-sparrow; клик в IDE работает и без неё. */
	readonly open?: MetadataItemOpenDto;
}

/** Абсолютные пути цели открытия: relativePath из дерева склеивается с корнем проекта. */
export interface MetadataObjectOpen {
	readonly action: MetadataOpenAction;
	readonly fsPath?: string;
	readonly moduleFsPath?: string;
}

/**
 * Переводит цель открытия из JSON дерева в абсолютные пути.
 *
 * @param dto Поле {@code open} объекта из md-sparrow.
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
	const [layout, edtConfigSources] = await Promise.all([
		resolveProjectLayout(projectRootAbs),
		discoverEdtSources(projectRootAbs),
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
	const edtExternalFolders = Array.from(
		new Set([
			...layout.externals,
			...layout.externals.map((d) => path.join(d, 'src')),
			...layout.processors.filter((r) => r.format === 'edt').map((r) => r.dir),
			...layout.reports.filter((r) => r.format === 'edt').map((r) => r.dir),
			...layout.testProcessors.filter((r) => r.format === 'edt').map((r) => r.dir),
		])
	);
	const hasEdt =
		edtConfigSources.length > 0 ||
		edtExternalFolders.length > 0 ||
		roots.some((root) => root.format === 'edt');
	return { hasDesigner, hasEdt, edtExternalFolders };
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

function mergeMetadataTrees(primary: ProjectMetadataTreeDto, secondary: ProjectMetadataTreeDto): ProjectMetadataTreeDto {
	const seenIds = new Set<string>();
	const seenConfigs = new Set<string>();
	const seenExternalPaths = new Set<string>();
	for (const src of primary.sources) {
		if (src.kind === 'externalErf' || src.kind === 'externalEpf') {
			for (const g of src.groups) {
				for (const item of g.items) {
					if (item.relativePath) {
						seenExternalPaths.add(item.relativePath.replaceAll('\\', '/').toLowerCase());
					}
				}
			}
		}
	}
	const sources: MetadataSourceDto[] = [];
	const pushUnique = (src: MetadataSourceDto, prefix: string): void => {
		const cfgKey = src.configurationXmlRelativePath.replaceAll('\\', '/').toLowerCase();
		if (cfgKey.length > 0 && seenConfigs.has(cfgKey)) {
			return;
		}
		if (cfgKey.length > 0) {
			seenConfigs.add(cfgKey);
		}
		let nextSrc = src;
		if (prefix === 'designer' && (src.kind === 'externalErf' || src.kind === 'externalEpf')) {
			const filteredGroups = src.groups
				.map((g) => ({
					...g,
					items: g.items.filter((item) => {
						const rel = item.relativePath.replaceAll('\\', '/').toLowerCase();
						return !rel.endsWith('.mdo') && !seenExternalPaths.has(rel);
					}),
				}))
				.filter((g) => g.items.length > 0);
			if (filteredGroups.length === 0) {
				return;
			}
			nextSrc = { ...src, groups: filteredGroups };
		}
		let id = nextSrc.id;
		if (seenIds.has(id)) {
			id = `${prefix}:${nextSrc.id}`;
			let suffix = 2;
			while (seenIds.has(id)) {
				id = `${prefix}:${nextSrc.id}:${suffix}`;
				suffix += 1;
			}
		}
		seenIds.add(id);
		sources.push(id === nextSrc.id ? nextSrc : { ...nextSrc, id });
	};
	for (const src of primary.sources) {
		pushUnique(src, 'edt');
	}
	for (const src of secondary.sources) {
		pushUnique(src, 'designer');
	}
	return { ...primary, sources };
}

/**
 * Дерево метаданных корня рабочей области: нативно для 1C:EDT и через md-sparrow для выгрузок конфигуратора.
 */
export async function loadProjectMetadataTree(
	context: vscode.ExtensionContext,
	projectRoot: string
): Promise<ProjectMetadataTreeDto> {
	const abs = path.normalize(path.resolve(projectRoot));
	const params = await projectMetadataTreeParams(abs);
	const cacheFile = cacheFilePath(context, 'project-metadata-tree', abs, params.cfDir);
	const { hasDesigner, hasEdt, edtExternalFolders } = await detectWorkspaceFormats(abs);

	if (!hasDesigner && hasEdt) {
		const salt = [
			'project-metadata-tree-edt-native',
			`поддержка:${supportEnabled()}`,
			JSON.stringify(params),
		];
		const entry = await readCachedEntry(cacheFile, isProjectMetadataTreeDto);
		if (entry && (await sourceFingerprint(abs, salt)) === entry.fingerprint) {
			log.debug('дерево метаданных (EDT) из кэша');
			return entry.payload;
		}
		const [rawTree, fingerprint] = await Promise.all([
			buildEdtProjectMetadataTree(abs, { externalFolders: edtExternalFolders }),
			sourceFingerprint(abs, salt),
		]);
		const tree = normalizeEdtTreeSources(rawTree);
		await writeCached(cacheFile, fingerprint, tree);
		return tree;
	}

	const runtime = await ensureMdSparrowRuntime(context, abs);
	const salt = async () => [
		await runtimeSalt(runtime),
		hasEdt ? 'with-edt-native' : 'designer-only',
		`поддержка:${supportEnabled()}`,
		JSON.stringify(params),
	];
	const entry = await readCachedEntry(cacheFile, isProjectMetadataTreeDto);
	if (entry) {
		if ((await sourceFingerprint(abs, await salt())) === entry.fingerprint) {
			log.debug('дерево метаданных из кэша');
			return entry.payload;
		}
	}
	// Отпечаток берётся одновременно с чтением: обход не задерживает первый ответ,
	// а правка во время чтения меняет отпечаток и кэш не переживёт её
	const [res, edtTreeRaw, fingerprint] = await Promise.all([
		runProjectMetadataTreeWithRepair(context, abs),
		hasEdt ? buildEdtProjectMetadataTree(abs, { externalFolders: edtExternalFolders }) : Promise.resolve(undefined),
		salt().then((items) => sourceFingerprint(abs, items)),
	]);
	
	if (res.exitCode !== 0) {
		const errText = res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`;
		if (isMdSparrowUnknownCommandError(res.stderr, res.stdout)) {
			throw new MdSparrowOutdatedError();
		}
		throw new Error(errText);
	}
	const line = res.stdout.trim();
	let parsed: unknown;
	try {
		parsed = JSON.parse(line) as unknown;
	} catch {
		throw new Error(`Ожидался JSON, получено: ${line.slice(0, 200)}`);
	}
	if (!isProjectMetadataTreeDto(parsed)) {
		log.error('дерево: неожиданная форма JSON ответа md-sparrow');
		throw new Error('Не удалось разобрать ответ md-sparrow.');
	}
	const merged = edtTreeRaw ? mergeMetadataTrees(normalizeEdtTreeSources(edtTreeRaw), parsed) : parsed;
	await writeCached(cacheFile, fingerprint, merged);
	return merged;
}

/** Параметры project-metadata-tree с каталогами исходного кода из раскладки. */
export async function projectMetadataTreeParams(projectRootAbs: string): Promise<MdSparrowParams> {
	const dirs = await detectedSourceDirs(projectRootAbs);
	return {
		op: 'project-metadata-tree',
		projectRoot: projectRootAbs,
		cfDir: dirs.cf,
		cfeDir: dirs.cfe,
		epfDir: dirs.epf,
		erfDir: dirs.erf,
		cfeDirs: dirs.cfeDirs,
		epfDirs: dirs.epfDirs,
		erfDirs: dirs.erfDirs,
	};
}

async function runProjectMetadataTreeWithRepair(context: vscode.ExtensionContext, abs: string) {
	const initialRes = await runMdSparrowParamsRead(
		await ensureMdSparrowRuntime(context, abs),
		await projectMetadataTreeParams(abs),
		{ cwd: abs }
	);
	if (initialRes.exitCode !== 0 && shouldRepairJarAndRetry(initialRes.stderr, initialRes.stdout)) {
		log.warn('ошибка загрузки классов md-sparrow: очищаем кэш JAR и повторяем запуск');
		await clearMdSparrowJarCache(context);
		const repairedRuntime = await ensureMdSparrowRuntime(context, abs);
		return runMdSparrowParamsRead(repairedRuntime, await projectMetadataTreeParams(abs), {
			cwd: abs,
		});
	}
	return initialRes;
}

function shouldRepairJarAndRetry(stderr: string, stdout: string): boolean {
	const text = `${stderr}\n${stdout}`;
	return /NoClassDefFoundError|ClassNotFoundException/i.test(text);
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
