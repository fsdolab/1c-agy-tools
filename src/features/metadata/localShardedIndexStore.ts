/**
 * Pure Node 3-уровневое шардированное хранилище индекса метаданных (`.agt/metadata-index/v1/`).
 *
 * Формат файлов под `<indexRoot>`:
 * - `manifest.json`
 * - `sources/<slug>/catalog.v1.json.gz` (gzip, `Z_BEST_SPEED`)
 * - `sources/<slug>/support.v1.bin` (`AGYSUP01`)
 * - `sources/<slug>/commands.v1.json.gz` (gzip, `Z_BEST_SPEED`)
 * - `sources/<slug>/shards/<Kind>.v1.json.gz` (gzip, `Z_BEST_SPEED`)
 *
 * ВАЖНО: модуль НЕ должен импортировать `vscode` ни прямо, ни косвенно.
 *
 * @module localShardedIndexStore
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import type {
	CommandsIndexSnapshot,
	CompactCatalogItem,
	CompactCatalogSnapshot,
	CompactCatalogSource,
	IMetadataIndexStore,
	MetadataIndexManifest,
	ObjectStructureSummary,
} from '../../shared/metadataIndexContract';
import { METADATA_INDEX_FORMAT_VERSION } from '../../shared/metadataIndexContract';
import { EDT_COLLECTION_MAPPINGS } from './edtFastScanner';
import type {
	MetadataGroupDto,
	MetadataItemDto,
	MetadataItemOpenDto,
	MetadataSourceDto,
	MetadataSubgroupDto,
	ProjectMetadataTreeDto,
} from './edtMetadataTree';
import {
	decodeSupportRulesBinary,
	encodeSupportRulesBinary,
	type EdtSupportRulesModel,
} from './edtSupportRules';

const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

const GZIP_OPTIONS: zlib.ZlibOptions = {
	level: zlib.constants.Z_BEST_SPEED,
};

const RENAME_MAX_RETRIES = 4;

const COMMON_SUBGROUP_DEFS: ReadonlyArray<{ readonly id: string; readonly label: string; readonly iconHint: string }> = [
	{ id: 'common_subsystem', label: 'Подсистемы', iconHint: 'subsystem' },
	{ id: 'common_commonmodule', label: 'Общие модули', iconHint: 'commonModule' },
	{ id: 'common_sessionparam', label: 'Параметры сеанса', iconHint: 'sessionParameter' },
	{ id: 'common_role', label: 'Роли', iconHint: 'role' },
	{ id: 'common_commonattribute', label: 'Общие реквизиты', iconHint: 'commonAttribute' },
	{ id: 'common_exchangeplan', label: 'Планы обмена', iconHint: 'exchangePlan' },
	{ id: 'common_filtercriterion', label: 'Критерии отбора', iconHint: 'filterCriterion' },
	{ id: 'common_eventsubscription', label: 'Подписки на события', iconHint: 'eventSubscription' },
	{ id: 'common_scheduledjob', label: 'Регламентные задания', iconHint: 'scheduledJob' },
	{ id: 'common_bot', label: 'Боты', iconHint: 'bot' },
	{ id: 'common_functionaloption', label: 'Функциональные опции', iconHint: 'functionalOption' },
	{ id: 'common_functionaloptionsparam', label: 'Параметры функциональных опций', iconHint: 'functionalOptionsParameter' },
	{ id: 'common_definedtype', label: 'Определяемые типы', iconHint: 'definedType' },
	{ id: 'common_settingsstorage', label: 'Хранилища настроек', iconHint: 'settingsStorage' },
	{ id: 'common_commoncommand', label: 'Общие команды', iconHint: 'commonCommand' },
	{ id: 'common_commandgroup', label: 'Группы команд', iconHint: 'commandGroup' },
	{ id: 'common_commonform', label: 'Общие формы', iconHint: 'commonForm' },
	{ id: 'common_commontemplate', label: 'Общие макеты', iconHint: 'commonTemplate' },
	{ id: 'common_commonpicture', label: 'Общие картинки', iconHint: 'commonPicture' },
	{ id: 'common_xdtopackage', label: 'Пакеты XDTO', iconHint: 'xdtoPackage' },
	{ id: 'common_webservice', label: 'Web-сервисы', iconHint: 'webService' },
	{ id: 'common_httpservice', label: 'HTTP-сервисы', iconHint: 'httpService' },
	{ id: 'common_interface', label: 'Интерфейсы', iconHint: 'interface' },
	{ id: 'common_wsreference', label: 'WS-ссылки', iconHint: 'wsReference' },
	{ id: 'common_websocketclient', label: 'WebSocket-клиенты', iconHint: 'webSocketClient' },
	{ id: 'common_integrationservice', label: 'Сервисы интеграции', iconHint: 'integrationService' },
	{ id: 'common_styleitem', label: 'Элементы стиля', iconHint: 'styleItem' },
	{ id: 'common_style', label: 'Стили', iconHint: 'style' },
	{ id: 'common_language', label: 'Языки', iconHint: 'language' },
	{ id: 'common_palettecolor', label: 'Цвета палитры', iconHint: 'paletteColor' },
	{ id: 'common_queue', label: 'Очереди', iconHint: 'queue' },
];

const DOCUMENT_SUBGROUP_DEFS: ReadonlyArray<{ readonly id: string; readonly label: string; readonly iconHint: string }> = [
	{ id: 'documentNumerators', label: 'Нумераторы', iconHint: 'documentNumerator' },
	{ id: 'sequences', label: 'Последовательности', iconHint: 'sequence' },
];

const TOP_GROUP_DEFS: ReadonlyArray<{
	readonly id: string;
	readonly label: string;
	readonly iconHint: string;
	readonly subgroupIds?: readonly string[];
}> = [
	{ id: 'common', label: 'Общие', iconHint: 'common', subgroupIds: COMMON_SUBGROUP_DEFS.map((s) => s.id) },
	{ id: 'constants', label: 'Константы', iconHint: 'constant' },
	{ id: 'catalogs', label: 'Справочники', iconHint: 'catalog' },
	{ id: 'documents', label: 'Документы', iconHint: 'document', subgroupIds: ['documentNumerators', 'sequences'] },
	{ id: 'documentJournals', label: 'Журналы документов', iconHint: 'documentJournal' },
	{ id: 'enums', label: 'Перечисления', iconHint: 'enum' },
	{ id: 'reports', label: 'Отчеты', iconHint: 'report' },
	{ id: 'dataProcessors', label: 'Обработки', iconHint: 'dataProcessor' },
	{ id: 'chartOfCharacteristicTypes', label: 'Планы видов характеристик', iconHint: 'chartOfCharacteristicTypes' },
	{ id: 'chartOfAccounts', label: 'Планы счетов', iconHint: 'chartOfAccounts' },
	{ id: 'chartOfCalculationTypes', label: 'Планы видов расчета', iconHint: 'chartOfCalculationTypes' },
	{ id: 'informationRegisters', label: 'Регистры сведений', iconHint: 'informationRegister' },
	{ id: 'accumulationRegisters', label: 'Регистры накопления', iconHint: 'accumulationRegister' },
	{ id: 'accountingRegisters', label: 'Регистры бухгалтерии', iconHint: 'accountingRegister' },
	{ id: 'calculationRegisters', label: 'Регистры расчета', iconHint: 'calculationRegister' },
	{ id: 'businessProcesses', label: 'Бизнес-процессы', iconHint: 'businessProcess' },
	{ id: 'tasks', label: 'Задачи', iconHint: 'task' },
	{ id: 'externalDataSources', label: 'Внешние источники данных', iconHint: 'externalDataSource' },
];

const GROUP_BY_OBJECT_TYPE: ReadonlyMap<string, { readonly groupId: string; readonly subgroupId?: string }> = new Map(
	EDT_COLLECTION_MAPPINGS.map((m) => [m.objectType, { groupId: m.groupId, subgroupId: m.subgroupId }])
);

/**
 * Безопасный slug каталога источника для Windows NTFS / POSIX:
 * `main` -> `main`, `external` -> `external`, `ext:Name` -> `ext_Name_<sha1_8>` (без `:`).
 */
export function sanitizeSourceId(sourceId: string): string {
	if (sourceId === 'main' || sourceId === 'external' || sourceId === 'externalErf' || sourceId === 'externalEpf') {
		return sourceId;
	}
	const cleaned = sourceId
		.replace(/[:/\\<>|?*"]/g, '_')
		.replace(/[^A-Za-z0-9._-]/g, '_')
		.replace(/_+/g, '_')
		.replace(/^[._-]+|[._-]+$/g, '')
		.slice(0, 48);
	const hash8 = crypto.createHash('sha1').update(sourceId, 'utf8').digest('hex').slice(0, 8);
	return cleaned ? `${cleaned}_${hash8}` : `src_${hash8}`;
}

function sanitizeShardKind(kind: string): string {
	const cleaned = kind.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._-]+|[._-]+$/g, '');
	return cleaned || 'unknown';
}

function delayMs(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function renameWithWindowsRetry(tmpPath: string, targetPath: string): Promise<void> {
	let backoff = 15;
	for (let attempt = 0; attempt <= RENAME_MAX_RETRIES; attempt += 1) {
		try {
			await fs.rename(tmpPath, targetPath);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException | undefined)?.code;
			if ((code === 'EPERM' || code === 'EBUSY') && attempt < RENAME_MAX_RETRIES) {
				await delayMs(backoff);
				backoff *= 2;
				continue;
			}
			throw err;
		}
	}
}

/**
 * Атомарная запись через `tmp.${pid}.${rand}` -> `rename` с повторами при Windows `EPERM`/`EBUSY`.
 */
export async function atomicWriteFile(targetPath: string, data: Buffer | string): Promise<void> {
	await fs.mkdir(path.dirname(targetPath), { recursive: true });
	const rand = Math.random().toString(36).slice(2, 10);
	const tmpPath = `${targetPath}.tmp.${process.pid}.${rand}`;
	try {
		await fs.writeFile(tmpPath, data);
		await renameWithWindowsRetry(tmpPath, targetPath);
	} catch (err) {
		await fs.unlink(tmpPath).catch(() => undefined);
		throw err;
	}
}

async function writeGzipJson(targetPath: string, value: unknown): Promise<void> {
	const jsonBytes = Buffer.from(JSON.stringify(value), 'utf8');
	const compressed = await gzipAsync(jsonBytes, GZIP_OPTIONS);
	await atomicWriteFile(targetPath, compressed);
}

async function readGzipJson<T>(targetPath: string): Promise<T | undefined> {
	try {
		const compressed = await fs.readFile(targetPath);
		const raw = await gunzipAsync(compressed);
		return JSON.parse(raw.toString('utf8')) as T;
	} catch {
		return undefined;
	}
}

export class LocalShardedIndexStore implements IMetadataIndexStore {
	constructor(public readonly indexRoot: string) {}

	private manifestPath(): string {
		return path.join(this.indexRoot, 'manifest.json');
	}

	private sourceDir(sourceId: string): string {
		return path.join(this.indexRoot, 'sources', sanitizeSourceId(sourceId));
	}

	private catalogPath(sourceId: string): string {
		return path.join(this.sourceDir(sourceId), 'catalog.v1.json.gz');
	}

	private supportPath(sourceId: string): string {
		return path.join(this.sourceDir(sourceId), 'support.v1.bin');
	}

	private commandsPath(sourceId: string): string {
		return path.join(this.sourceDir(sourceId), 'commands.v1.json.gz');
	}

	private shardPath(sourceId: string, kind: string): string {
		return path.join(this.sourceDir(sourceId), 'shards', `${sanitizeShardKind(kind)}.v1.json.gz`);
	}

	async readManifest(): Promise<MetadataIndexManifest | undefined> {
		try {
			const raw = await fs.readFile(this.manifestPath(), 'utf8');
			const parsed = JSON.parse(raw) as Partial<MetadataIndexManifest>;
			if (
				parsed.formatVersion === METADATA_INDEX_FORMAT_VERSION &&
				typeof parsed.projectRoot === 'string' &&
				Array.isArray(parsed.sources)
			) {
				return parsed as MetadataIndexManifest;
			}
		} catch {
			// not found or corrupt
		}
		return undefined;
	}

	async writeManifest(manifest: MetadataIndexManifest): Promise<void> {
		await atomicWriteFile(this.manifestPath(), JSON.stringify(manifest));
	}

	async readCatalog(sourceId: string): Promise<CompactCatalogSource | undefined> {
		const parsed = await readGzipJson<CompactCatalogSource>(this.catalogPath(sourceId));
		if (parsed && typeof parsed.id === 'string' && parsed.itemsByType && typeof parsed.itemsByType === 'object') {
			return parsed;
		}
		return undefined;
	}

	async writeCatalog(sourceId: string, catalog: CompactCatalogSource): Promise<void> {
		await writeGzipJson(this.catalogPath(sourceId), catalog);
	}

	async readSupportRules(sourceId: string): Promise<EdtSupportRulesModel | undefined> {
		try {
			const buf = await fs.readFile(this.supportPath(sourceId));
			return decodeSupportRulesBinary(buf);
		} catch {
			return undefined;
		}
	}

	async writeSupportRules(sourceId: string, model: EdtSupportRulesModel): Promise<void> {
		const buf = encodeSupportRulesBinary(model);
		await atomicWriteFile(this.supportPath(sourceId), buf);
	}

	async readCommands(sourceId: string): Promise<CommandsIndexSnapshot | undefined> {
		const parsed = await readGzipJson<CommandsIndexSnapshot>(this.commandsPath(sourceId));
		if (
			parsed &&
			parsed.version === METADATA_INDEX_FORMAT_VERSION &&
			Array.isArray(parsed.commands) &&
			Array.isArray(parsed.subsystems)
		) {
			return parsed;
		}
		return undefined;
	}

	async writeCommands(sourceId: string, commands: CommandsIndexSnapshot): Promise<void> {
		await writeGzipJson(this.commandsPath(sourceId), commands);
	}

	async readShard(
		sourceId: string,
		kind: string
	): Promise<Readonly<Record<string, ObjectStructureSummary>> | undefined> {
		const parsed = await readGzipJson<Record<string, ObjectStructureSummary>>(this.shardPath(sourceId, kind));
		if (parsed && typeof parsed === 'object') {
			return parsed;
		}
		return undefined;
	}

	async writeShard(
		sourceId: string,
		kind: string,
		entries: Readonly<Record<string, ObjectStructureSummary>>
	): Promise<void> {
		await writeGzipJson(this.shardPath(sourceId, kind), entries);
	}

	async clear(): Promise<void> {
		await fs.rm(this.indexRoot, { recursive: true, force: true });
	}
}

function buildOpenDtoFromCompactItem(item: CompactCatalogItem): MetadataItemOpenDto {
	if (item.objectType === 'CommonForm') {
		return {
			action: 'form',
			relativePath: item.formRelPath || item.relativePath,
			...(item.moduleRelPath ? { moduleRelativePath: item.moduleRelPath } : {}),
		};
	}
	if (
		item.objectType === 'CommonModule' ||
		item.objectType === 'HTTPService' ||
		item.objectType === 'WebService' ||
		item.objectType === 'IntegrationService' ||
		item.objectType === 'Bot' ||
		item.objectType === 'CommonCommand'
	) {
		return {
			action: 'module',
			relativePath: item.relativePath,
			...(item.moduleRelPath ? { moduleRelativePath: item.moduleRelPath } : {}),
		};
	}
	return {
		action: 'properties',
		relativePath: item.relativePath,
		...(item.moduleRelPath ? { moduleRelativePath: item.moduleRelPath } : {}),
	};
}

function compactItemToMetadataItemDto(item: CompactCatalogItem, supportEnabled: boolean): MetadataItemDto {
	return {
		objectType: item.objectType,
		name: item.name,
		relativePath: item.relativePath,
		...(item.objectBelonging ? { objectBelonging: item.objectBelonging } : {}),
		...(supportEnabled && item.support ? { support: item.support } : {}),
		...(item.synonym ? { synonym: item.synonym } : {}),
		...(item.templateKind ? { templateKind: item.templateKind } : {}),
		open: buildOpenDtoFromCompactItem(item),
	};
}

export interface CompactToTreeExtras {
	readonly normalizeExternalSources?: boolean;
	readonly supportEnabled?: boolean;
	readonly includeEmptyGroups?: boolean;
	readonly edtExternalFolders?: readonly string[];
}

/**
 * Конвертирует `CompactCatalogSnapshot` обратно в `ProjectMetadataTreeDto` со 100%
 * совместимостью по группам, подгруппам, `open`-дескрипторам, правилам поддержки и
 * нормализации `external` -> `externalErf` / `externalEpf`.
 */
export function compactCatalogToProjectTree(
	snapshot: CompactCatalogSnapshot,
	projectRoot?: string,
	extras?: CompactToTreeExtras
): ProjectMetadataTreeDto {
	const resolvedRoot = path.resolve(projectRoot ?? snapshot.projectRoot);
	const supportEnabled = extras?.supportEnabled !== false;
	const includeEmpty = extras?.includeEmptyGroups !== false;
	const normalizeExternals = extras?.normalizeExternalSources !== false;

	const sources: MetadataSourceDto[] = [];

	for (const src of snapshot.sources) {
		if (src.kind === 'externalErf') {
			const items = (src.itemsByType.ExternalReport ?? []).map((it) =>
				compactItemToMetadataItemDto(it, supportEnabled)
			);
			if (items.length > 0) {
				sources.push({
					kind: 'externalErf',
					id: src.id,
					label: src.label,
					configurationXmlRelativePath: src.configurationXmlRelativePath,
					metadataRootRelativePath: src.metadataRootRelativePath,
					schemaSupported: src.schemaSupported ?? true,
					groups: [{ id: 'content', label: 'Внешние отчёты', iconHint: 'report', items }],
				});
			}
			continue;
		}
		if (src.kind === 'externalEpf') {
			const items = (src.itemsByType.ExternalDataProcessor ?? []).map((it) =>
				compactItemToMetadataItemDto(it, supportEnabled)
			);
			if (items.length > 0) {
				sources.push({
					kind: 'externalEpf',
					id: src.id,
					label: src.label,
					configurationXmlRelativePath: src.configurationXmlRelativePath,
					metadataRootRelativePath: src.metadataRootRelativePath,
					schemaSupported: src.schemaSupported ?? true,
					groups: [{ id: 'content', label: 'Внешние обработки', iconHint: 'processor', items }],
				});
			}
			continue;
		}
		if (src.kind === 'external') {
			const repItems = (src.itemsByType.ExternalReport ?? []).map((it) =>
				compactItemToMetadataItemDto(it, supportEnabled)
			);
			const procItems = (src.itemsByType.ExternalDataProcessor ?? []).map((it) =>
				compactItemToMetadataItemDto(it, supportEnabled)
			);
			if (normalizeExternals) {
				if (repItems.length > 0) {
					sources.push({
						kind: 'externalErf',
						id: 'externalErf',
						label: 'Внешние отчёты',
						configurationXmlRelativePath: src.configurationXmlRelativePath,
						metadataRootRelativePath: src.metadataRootRelativePath,
						schemaSupported: src.schemaSupported ?? true,
						groups: [{ id: 'content', label: 'Внешние отчёты', iconHint: 'report', items: repItems }],
					});
				}
				if (procItems.length > 0) {
					sources.push({
						kind: 'externalEpf',
						id: 'externalEpf',
						label: 'Внешние обработки',
						configurationXmlRelativePath: src.configurationXmlRelativePath,
						metadataRootRelativePath: src.metadataRootRelativePath,
						schemaSupported: src.schemaSupported ?? true,
						groups: [{ id: 'content', label: 'Внешние обработки', iconHint: 'processor', items: procItems }],
					});
				}
			} else {
				const groups: MetadataGroupDto[] = [];
				if (repItems.length > 0) {
					groups.push({ id: 'reports', label: 'Внешние отчеты', iconHint: 'report', items: repItems });
				}
				if (procItems.length > 0) {
					groups.push({ id: 'dataProcessors', label: 'Внешние обработки', iconHint: 'dataProcessor', items: procItems });
				}
				if (groups.length > 0) {
					sources.push({
						kind: src.kind,
						id: src.id,
						label: src.label,
						configurationXmlRelativePath: src.configurationXmlRelativePath,
						metadataRootRelativePath: src.metadataRootRelativePath,
						schemaSupported: src.schemaSupported ?? true,
						groups,
					});
				}
			}
			continue;
		}

		const groupItems = new Map<string, MetadataItemDto[]>();
		const subgroupItems = new Map<string, MetadataItemDto[]>();
		for (const g of TOP_GROUP_DEFS) {
			groupItems.set(g.id, []);
		}
		for (const sg of [...COMMON_SUBGROUP_DEFS, ...DOCUMENT_SUBGROUP_DEFS]) {
			subgroupItems.set(sg.id, []);
		}

		for (const [objectType, items] of Object.entries(src.itemsByType)) {
			const target = GROUP_BY_OBJECT_TYPE.get(objectType);
			if (!target) {
				continue;
			}
			for (const rawItem of items) {
				const dto = compactItemToMetadataItemDto(rawItem, supportEnabled);
				if (target.subgroupId) {
					subgroupItems.get(target.subgroupId)?.push(dto);
				} else {
					groupItems.get(target.groupId)?.push(dto);
				}
			}
		}

		const groups: MetadataGroupDto[] = [];
		for (const def of TOP_GROUP_DEFS) {
			const items = groupItems.get(def.id) ?? [];
			let subgroups: MetadataSubgroupDto[] | undefined;
			if (def.subgroupIds) {
				const subDefs = def.id === 'common' ? COMMON_SUBGROUP_DEFS : DOCUMENT_SUBGROUP_DEFS;
				const builtSubs: MetadataSubgroupDto[] = [];
				for (const sDef of subDefs) {
					const sItems = subgroupItems.get(sDef.id) ?? [];
					if (includeEmpty || sItems.length > 0) {
						builtSubs.push({
							id: sDef.id,
							label: sDef.label,
							iconHint: sDef.iconHint,
							items: sItems,
						});
					}
				}
				subgroups = builtSubs;
			}
			const hasAnySubItems = subgroups?.some((sg) => sg.items.length > 0) ?? false;
			if (includeEmpty || items.length > 0 || hasAnySubItems) {
				groups.push({
					id: def.id,
					label: def.label,
					iconHint: def.iconHint,
					items,
					...(subgroups ? { subgroups } : {}),
				});
			}
		}

		sources.push({
			kind: src.kind,
			id: src.id,
			label: src.label,
			configurationXmlRelativePath: src.configurationXmlRelativePath,
			metadataRootRelativePath: src.metadataRootRelativePath,
			...(src.schemaVersion ? { schemaVersion: src.schemaVersion } : {}),
			...(src.version ? { version: src.version } : {}),
			...(src.schemaSupported !== undefined ? { schemaSupported: src.schemaSupported } : {}),
			...(supportEnabled && src.support ? { support: src.support } : {}),
			...(supportEnabled && src.supportEditingEnabled !== undefined ? { supportEditingEnabled: src.supportEditingEnabled } : {}),
			...(supportEnabled && src.supportGeneration ? { supportGeneration: src.supportGeneration } : {}),
			groups,
		});
	}

	return {
		projectRoot: resolvedRoot,
		mainSchemaVersion: snapshot.mainSchemaVersion,
		mainSchemaVersionFlag: snapshot.mainSchemaVersionFlag,
		sources,
	};
}

/**
 * Конвертирует `ProjectMetadataTreeDto` в `CompactCatalogSnapshot` для сохранения в L2-индексе.
 */
export function projectTreeToCompactCatalog(
	tree: ProjectMetadataTreeDto,
	projectRoot?: string
): CompactCatalogSnapshot {
	const resolvedRoot = path.resolve(projectRoot ?? tree.projectRoot);
	const sources: CompactCatalogSource[] = tree.sources.map((src) => {
		const itemsByType: Record<string, CompactCatalogItem[]> = {};
		const collectItems = (items: readonly MetadataItemDto[]): void => {
			for (const it of items) {
				const compactItem: CompactCatalogItem = {
					objectType: it.objectType,
					name: it.name,
					relativePath: it.relativePath,
					...(it.synonym ? { synonym: it.synonym } : {}),
					...(it.objectBelonging ? { objectBelonging: it.objectBelonging } : {}),
					...(it.support ? { support: it.support } : {}),
					...(it.templateKind ? { templateKind: it.templateKind } : {}),
					...(it.open?.moduleRelativePath ? { moduleRelPath: it.open.moduleRelativePath } : {}),
					...(it.open?.action === 'form' && it.open.relativePath && it.open.relativePath !== it.relativePath
						? { formRelPath: it.open.relativePath }
						: {}),
				};
				let bucket = itemsByType[it.objectType];
				if (!bucket) {
					bucket = [];
					itemsByType[it.objectType] = bucket;
				}
				bucket.push(compactItem);
			}
		};

		for (const grp of src.groups) {
			collectItems(grp.items);
			if (grp.subgroups) {
				for (const sg of grp.subgroups) {
					collectItems(sg.items);
				}
			}
		}

		return {
			kind: src.kind,
			id: src.id,
			label: src.label,
			configurationXmlRelativePath: src.configurationXmlRelativePath,
			metadataRootRelativePath: src.metadataRootRelativePath,
			...(src.schemaVersion ? { schemaVersion: src.schemaVersion } : {}),
			...(src.kind === 'main' && tree.mainSchemaVersionFlag ? { compatMode: tree.mainSchemaVersionFlag } : {}),
			...(src.version ? { version: src.version } : {}),
			...(src.schemaSupported !== undefined ? { schemaSupported: src.schemaSupported } : {}),
			...(src.support ? { support: src.support } : {}),
			...(src.supportEditingEnabled !== undefined ? { supportEditingEnabled: src.supportEditingEnabled } : {}),
			...(src.supportGeneration ? { supportGeneration: src.supportGeneration } : {}),
			itemsByType,
		};
	});

	return {
		version: METADATA_INDEX_FORMAT_VERSION,
		projectRoot: resolvedRoot,
		mainSchemaVersion: tree.mainSchemaVersion,
		mainSchemaVersionFlag: tree.mainSchemaVersionFlag,
		generatedAt: Date.now(),
		sources,
	};
}
