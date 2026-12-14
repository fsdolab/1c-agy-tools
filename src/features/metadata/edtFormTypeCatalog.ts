/**
 * Каталог типов платформы и конфигурации для диалога «Редактирование типа данных» 1C:EDT.
 * @module edtFormTypeCatalog
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CompactCatalogSnapshot } from '../../shared/metadataIndexContract';
import type { MetadataRefTypeDictionary } from './edtObjectFieldTypes';
import {
	DYNAMIC_LIST_STATIC_SUB_NODES,
	VALUE_LIST_STATIC_SUB_NODES,
	extractSelectFieldsFromQuery,
	normalizeEdtTypeName,
} from './edtFormAttributeSpec';
import type { TableColumnSeed } from './edtFormItemMutator';
import { queryTableNameToEdtMainTable } from './edtQueryBuilder';

export type EdtTypeQualifierKind = 'string' | 'number' | 'date' | 'binary';

export interface EdtFormTypeItem {
	/** Имя типа в XML EDT `Form.form` (например `String`, `CatalogRef.Контрагенты`). */
	readonly value: string;
	/** Отображаемое имя по-русски (как в EDT: `Строка`, `СправочникСсылка.Контрагенты`). */
	readonly label: string;
	/** Вид квалификаторов, если применимо. */
	readonly qualifierKind?: EdtTypeQualifierKind;
}

export interface EdtFormTypeCategory {
	readonly id: string;
	readonly label: string;
	readonly prefix: string;
	readonly items: readonly EdtFormTypeItem[];
}

export interface EdtFormTypeCatalog {
	readonly primitives: readonly EdtFormTypeItem[];
	readonly categories: readonly EdtFormTypeCategory[];
}

export const EDT_PRIMITIVE_TYPES: readonly EdtFormTypeItem[] = [
	{ value: 'String', label: 'Строка', qualifierKind: 'string' },
	{ value: 'Number', label: 'Число', qualifierKind: 'number' },
	{ value: 'Date', label: 'Дата', qualifierKind: 'date' },
	{ value: 'Boolean', label: 'Булево' },
	{ value: 'UUID', label: 'УникальныйИдентификатор' },
	{ value: 'DynamicList', label: 'ДинамическийСписок' },
	{ value: 'ValueTree', label: 'ДеревоЗначений' },
	{ value: 'ValueTable', label: 'ТаблицаЗначений' },
	{ value: 'ValueList', label: 'СписокЗначений' },
	{ value: 'FormattedString', label: 'ФорматированнаяСтрока' },
	{ value: 'SpreadsheetDocument', label: 'ТабличныйДокумент' },
	{ value: 'FormattedDocument', label: 'ФорматированныйДокумент' },
	{ value: 'TextDocument', label: 'ТекстовыйДокумент' },
	{ value: 'PDFDocument', label: 'ДокументPDF' },
	{ value: 'Chart', label: 'Диаграмма' },
	{ value: 'GanttChart', label: 'ДиаграммаГанта' },
	{ value: 'Dendrogram', label: 'Дендрограмма' },
	{ value: 'GeographicalSchema', label: 'ГеографическаяСхема' },
	{ value: 'GraphicalSchema', label: 'ГрафическаяСхема' },
	{ value: 'Planner', label: 'Планировщик' },
	{ value: 'BinaryData', label: 'ДвоичныеДанные', qualifierKind: 'binary' },
	{ value: 'ValueStorage', label: 'ХранилищеЗначения' },
	{ value: 'Picture', label: 'Картинка' },
	{ value: 'Color', label: 'Цвет' },
	{ value: 'Font', label: 'Шрифт' },
	{ value: 'TypeDescription', label: 'ОписаниеТипов' },
	{ value: 'StandardPeriod', label: 'СтандартныйПериод' },
	{ value: 'StandardBeginningDate', label: 'СтандартнаяДатаНачала' },
	{ value: 'DataCompositionSettingsComposer', label: 'КомпоновщикНастроекКомпоновкиДанных' },
	{ value: 'ConstantsSet', label: 'КонстантыНабор' },
	{ value: 'Null', label: 'Null' },
];

const PRIMITIVE_LABEL_BY_VALUE: ReadonlyMap<string, string> = new Map(
	EDT_PRIMITIVE_TYPES.map((item) => [item.value, item.label])
);

const CATEGORY_ORDER: readonly { readonly prefix: string; readonly label: string; readonly edtDir?: string }[] = [
	{ prefix: 'CatalogRef', label: 'СправочникСсылка', edtDir: 'Catalogs' },
	{ prefix: 'DocumentRef', label: 'ДокументСсылка', edtDir: 'Documents' },
	{ prefix: 'EnumRef', label: 'ПеречислениеСсылка', edtDir: 'Enums' },
	{ prefix: 'ChartOfCharacteristicTypesRef', label: 'ПланВидовХарактеристикСсылка', edtDir: 'ChartsOfCharacteristicTypes' },
	{ prefix: 'ChartOfAccountsRef', label: 'ПланСчетовСсылка', edtDir: 'ChartsOfAccounts' },
	{ prefix: 'ChartOfCalculationTypesRef', label: 'ПланВидовРасчетаСсылка', edtDir: 'ChartsOfCalculationTypes' },
	{ prefix: 'BusinessProcessRef', label: 'БизнесПроцессСсылка', edtDir: 'BusinessProcesses' },
	{ prefix: 'BusinessProcessRoutePointRef', label: 'ТочкаМаршрутаБизнесПроцессаСсылка' },
	{ prefix: 'TaskRef', label: 'ЗадачаСсылка', edtDir: 'Tasks' },
	{ prefix: 'ExchangePlanRef', label: 'ПланОбменаСсылка', edtDir: 'ExchangePlans' },
	{ prefix: 'DefinedType', label: 'ОпределяемыйТип', edtDir: 'DefinedTypes' },
	{ prefix: 'CatalogObject', label: 'СправочникОбъект', edtDir: 'Catalogs' },
	{ prefix: 'DocumentObject', label: 'ДокументОбъект', edtDir: 'Documents' },
	{ prefix: 'ChartOfCharacteristicTypesObject', label: 'ПланВидовХарактеристикОбъект', edtDir: 'ChartsOfCharacteristicTypes' },
	{ prefix: 'ChartOfAccountsObject', label: 'ПланСчетовОбъект', edtDir: 'ChartsOfAccounts' },
	{ prefix: 'ChartOfCalculationTypesObject', label: 'ПланВидовРасчетаОбъект', edtDir: 'ChartsOfCalculationTypes' },
	{ prefix: 'BusinessProcessObject', label: 'БизнесПроцессОбъект', edtDir: 'BusinessProcesses' },
	{ prefix: 'TaskObject', label: 'ЗадачаОбъект', edtDir: 'Tasks' },
	{ prefix: 'ExchangePlanObject', label: 'ПланОбменаОбъект', edtDir: 'ExchangePlans' },
	{ prefix: 'InformationRegisterRecordManager', label: 'РегистрСведенийМенеджерЗаписи', edtDir: 'InformationRegisters' },
	{ prefix: 'InformationRegisterRecordSet', label: 'РегистрСведенийНаборЗаписей', edtDir: 'InformationRegisters' },
	{ prefix: 'AccumulationRegisterRecordSet', label: 'РегистрНакопленияНаборЗаписей', edtDir: 'AccumulationRegisters' },
	{ prefix: 'AccountingRegisterRecordSet', label: 'РегистрБухгалтерииНаборЗаписей', edtDir: 'AccountingRegisters' },
	{ prefix: 'CalculationRegisterRecordSet', label: 'РегистрРасчетаНаборЗаписей', edtDir: 'CalculationRegisters' },
	{ prefix: 'DataProcessorObject', label: 'ОбработкаОбъект', edtDir: 'DataProcessors' },
	{ prefix: 'ReportObject', label: 'ОтчетОбъект', edtDir: 'Reports' },
];

const CATEGORY_LABEL_BY_PREFIX: ReadonlyMap<string, string> = new Map(
	CATEGORY_ORDER.map((c) => [c.prefix, c.label])
);

/** Переводит внутреннее имя типа EDT (`String`, `CatalogRef.Валюты`) в русское представление (`Строка`, `СправочникСсылка.Валюты`). */
export function formatEdtTypeLabel(rawType: string): string {
	const cleaned = rawType.trim().replace(/^cfg:/, '');
	if (!cleaned) {
		return '';
	}
	const primitive = PRIMITIVE_LABEL_BY_VALUE.get(cleaned);
	if (primitive) {
		return primitive;
	}
	const dot = cleaned.indexOf('.');
	if (dot > 0) {
		const prefix = cleaned.slice(0, dot);
		const name = cleaned.slice(dot + 1);
		const ruPrefix = CATEGORY_LABEL_BY_PREFIX.get(prefix);
		return ruPrefix ? `${ruPrefix}.${name}` : cleaned;
	}
	return cleaned;
}

/** Возвращает человекочитаемое представление списка типов (в том числе составного). */
export function formatEdtTypesSummary(types: readonly string[] | undefined): string {
	if (!types || types.length === 0) {
		return 'Произвольный';
	}
	return types.map((t) => formatEdtTypeLabel(t)).filter(Boolean).join(', ') || 'Произвольный';
}

/** Определяет вид квалификаторов по XML-имени типа. */
export function qualifierKindForType(rawType: string): EdtTypeQualifierKind | undefined {
	const cleaned = rawType.trim().replace(/^cfg:/, '');
	return EDT_PRIMITIVE_TYPES.find((p) => p.value === cleaned)?.qualifierKind;
}

export interface BuildEdtFormTypeCatalogOptions {
	readonly catalogSnapshot?: CompactCatalogSnapshot;
}

const DIR_TO_OBJECT_TYPE: Readonly<Record<string, string>> = {
	Catalogs: 'Catalog',
	Documents: 'Document',
	Enums: 'Enum',
	ChartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartsOfAccounts: 'ChartOfAccounts',
	ChartsOfCalculationTypes: 'ChartOfCalculationTypes',
	BusinessProcesses: 'BusinessProcess',
	Tasks: 'Task',
	ExchangePlans: 'ExchangePlan',
	DefinedTypes: 'DefinedType',
	InformationRegisters: 'InformationRegister',
	AccumulationRegisters: 'AccumulationRegister',
	AccountingRegisters: 'AccountingRegister',
	CalculationRegisters: 'CalculationRegister',
	DataProcessors: 'DataProcessor',
	Reports: 'Report',
};

const TYPE_CATALOG_CONCURRENCY = 32;
const MAX_TYPE_CATALOG_CACHE_ENTRIES = 16;

interface CachedDirScanEntry {
	readonly size: number;
	readonly mtimeMs: number;
	readonly dirCache: ReadonlyMap<string, readonly string[]>;
}

const typeCatalogDirCache = new Map<string, CachedDirScanEntry>();

function normalizeTypeCatalogRootKey(edtSrcRoot: string): string {
	const resolved = path.resolve(edtSrcRoot);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Сбрасывает кэш сканирования каталога типов для `edtSrcRoot` или всех корней. */
export function invalidateEdtFormTypeCatalogCache(edtSrcRoot?: string): void {
	if (edtSrcRoot) {
		typeCatalogDirCache.delete(normalizeTypeCatalogRootKey(edtSrcRoot));
		return;
	}
	typeCatalogDirCache.clear();
}

async function runWithConcurrency<T>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<void>
): Promise<void> {
	if (items.length === 0) {
		return;
	}
	const limit = Math.max(1, Math.min(concurrency, items.length));
	let nextIdx = 0;
	const runners = Array.from({ length: limit }, async () => {
		while (true) {
			const idx = nextIdx;
			nextIdx += 1;
			if (idx >= items.length) {
				return;
			}
			await worker(items[idx], idx);
		}
	});
	await Promise.all(runners);
}

async function scanEdtTypeDirsFromDisk(edtSrcRoot: string): Promise<Map<string, string[]>> {
	const dirCache = new Map<string, string[]>();
	const uniqueDirs = [...new Set(CATEGORY_ORDER.map((c) => c.edtDir).filter((d): d is string => Boolean(d)))];
	await runWithConcurrency(uniqueDirs, TYPE_CATALOG_CONCURRENCY, async (edtDir) => {
		try {
			const dirents = await fs.readdir(path.join(edtSrcRoot, edtDir), { withFileTypes: true });
			dirCache.set(
				edtDir,
				dirents.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name)
			);
		} catch {
			dirCache.set(edtDir, []);
		}
	});
	return dirCache;
}

async function loadEdtTypeDirsCached(edtSrcRoot: string): Promise<ReadonlyMap<string, readonly string[]>> {
	const rootKey = normalizeTypeCatalogRootKey(edtSrcRoot);
	const configMdoPath = path.join(edtSrcRoot, 'Configuration', 'Configuration.mdo');
	let cfgStat: { size: number; mtimeMs: number } | undefined;
	try {
		const st = await fs.stat(configMdoPath);
		cfgStat = { size: st.size, mtimeMs: st.mtimeMs };
	} catch {
		cfgStat = undefined;
	}

	if (cfgStat) {
		const cached = typeCatalogDirCache.get(rootKey);
		if (cached && cached.size === cfgStat.size && cached.mtimeMs === cfgStat.mtimeMs) {
			return cached.dirCache;
		}
	}

	const dirCache = await scanEdtTypeDirsFromDisk(edtSrcRoot);
	if (cfgStat) {
		if (typeCatalogDirCache.size >= MAX_TYPE_CATALOG_CACHE_ENTRIES) {
			const firstKey = typeCatalogDirCache.keys().next().value;
			if (firstKey !== undefined) {
				typeCatalogDirCache.delete(firstKey);
			}
		}
		typeCatalogDirCache.set(rootKey, {
			size: cfgStat.size,
			mtimeMs: cfgStat.mtimeMs,
			dirCache,
		});
	}
	return dirCache;
}

/**
 * Собирает каталог типов для UI выбора типов из словаря `cf-list-ref-types`,
 * предзагруженного `CompactCatalogSnapshot` (без чтения диска)
 * и/или прямого сканирования каталога `src/` проекта EDT.
 */
export async function buildEdtFormTypeCatalog(
	edtSrcRoot?: string,
	refTypes?: MetadataRefTypeDictionary,
	options?: BuildEdtFormTypeCatalogOptions
): Promise<EdtFormTypeCatalog> {
	const byPrefix = new Map<string, Map<string, string>>();

	const registerType = (raw: string): void => {
		const cleaned = raw.trim().replace(/^cfg:/, '');
		const dot = cleaned.indexOf('.');
		if (dot <= 0) {
			return;
		}
		const prefix = cleaned.slice(0, dot);
		const objName = cleaned.slice(dot + 1);
		if (!objName) {
			return;
		}
		let bucket = byPrefix.get(prefix);
		if (!bucket) {
			bucket = new Map<string, string>();
			byPrefix.set(prefix, bucket);
		}
		const ruPrefix = CATEGORY_LABEL_BY_PREFIX.get(prefix) ?? prefix;
		bucket.set(cleaned, `${ruPrefix}.${objName}`);
	};

	if (refTypes) {
		for (const entries of Object.values(refTypes)) {
			for (const entry of entries) {
				registerType(entry);
			}
		}
	}

	if (options?.catalogSnapshot) {
		const snapshot = options.catalogSnapshot;
		const nonExternal = snapshot.sources.filter((s) => s.kind !== 'external');
		let targetSources = nonExternal;
		if (edtSrcRoot) {
			const targetKey = normalizeTypeCatalogRootKey(edtSrcRoot);
			const matched = nonExternal.find(
				(s) =>
					s.metadataRootRelativePath &&
					normalizeTypeCatalogRootKey(path.resolve(snapshot.projectRoot, s.metadataRootRelativePath)) === targetKey
			);
			if (matched) {
				if (matched.kind === 'main') {
					targetSources = [matched];
				} else {
					const mainSrc = nonExternal.find((s) => s.kind === 'main');
					targetSources = mainSrc && mainSrc !== matched ? [mainSrc, matched] : [matched];
				}
			}
		}
		for (const src of targetSources) {
			for (const cat of CATEGORY_ORDER) {
				if (!cat.edtDir) {
					continue;
				}
				const objType = DIR_TO_OBJECT_TYPE[cat.edtDir];
				const items = objType ? src.itemsByType[objType] : undefined;
				if (!items) {
					continue;
				}
				for (const item of items) {
					registerType(`${cat.prefix}.${item.name}`);
				}
			}
		}
	} else if (edtSrcRoot) {
		const dirCache = await loadEdtTypeDirsCached(edtSrcRoot);
		for (const cat of CATEGORY_ORDER) {
			if (!cat.edtDir) {
				continue;
			}
			for (const name of dirCache.get(cat.edtDir) ?? []) {
				registerType(`${cat.prefix}.${name}`);
			}
		}
	}

	const categories: EdtFormTypeCategory[] = [];
	const seenPrefixes = new Set<string>();
	for (const cat of CATEGORY_ORDER) {
		const bucket = byPrefix.get(cat.prefix);
		if (!bucket || bucket.size === 0) {
			continue;
		}
		seenPrefixes.add(cat.prefix);
		const items: EdtFormTypeItem[] = [...bucket.entries()]
			.sort((a, b) => a[1].localeCompare(b[1], 'ru'))
			.map(([value, label]) => ({ value, label }));
		categories.push({ id: cat.prefix, label: cat.label, prefix: cat.prefix, items });
	}
	for (const [prefix, bucket] of byPrefix.entries()) {
		if (seenPrefixes.has(prefix) || bucket.size === 0) {
			continue;
		}
		const items: EdtFormTypeItem[] = [...bucket.entries()]
			.sort((a, b) => a[1].localeCompare(b[1], 'ru'))
			.map(([value, label]) => ({ value, label }));
		categories.push({
			id: prefix,
			label: CATEGORY_LABEL_BY_PREFIX.get(prefix) ?? prefix,
			prefix,
			items,
		});
	}

	return {
		primitives: EDT_PRIMITIVE_TYPES,
		categories,
	};
}

export interface EdtRefAttributeNode {
	readonly name: string;
	readonly displayName?: string;
	readonly synonym?: string;
	readonly type?: string;
	readonly refType?: string;
	readonly expandable?: boolean;
	readonly kind: 'standard' | 'attribute' | 'tabularSection';
	readonly children?: readonly EdtRefAttributeNode[];
}

export interface StandardAttrMeta {
	readonly ruName: string;
	readonly synonym: string;
	readonly type: string;
	readonly isSelfRef?: boolean;
}

export const STANDARD_ATTR_META: Readonly<Record<string, StandardAttrMeta>> = {
	Ref: { ruName: 'Ссылка', synonym: 'Ссылка', type: 'Произвольный', isSelfRef: true },
	Code: { ruName: 'Код', synonym: 'Код', type: 'Строка' },
	Description: { ruName: 'Наименование', synonym: 'Наименование', type: 'Строка' },
	DeletionMark: { ruName: 'ПометкаУдаления', synonym: 'Пометка удаления', type: 'Булево' },
	Number: { ruName: 'Номер', synonym: 'Номер', type: 'Строка' },
	Date: { ruName: 'Дата', synonym: 'Дата', type: 'Дата' },
	Posted: { ruName: 'Проведен', synonym: 'Проведен', type: 'Булево' },
	IsFolder: { ruName: 'ЭтоГруппа', synonym: 'Это группа', type: 'Булево' },
	Parent: { ruName: 'Родитель', synonym: 'Родитель', type: 'ЛюбаяСсылка', isSelfRef: true },
	Owner: { ruName: 'Владелец', synonym: 'Владелец', type: 'ЛюбаяСсылка' },
	Predefined: { ruName: 'Предопределенный', synonym: 'Предопределенный', type: 'Булево' },
	PredefinedDataName: { ruName: 'ИмяПредопределенныхДанных', synonym: 'Имя предопределенных данных', type: 'Строка' },
	Order: { ruName: 'Порядок', synonym: 'Порядок', type: 'Число' },
	LineNumber: { ruName: 'НомерСтроки', synonym: 'Номер строки', type: 'Число' },
	RegisterRecords: { ruName: 'Движения', synonym: 'Движения', type: 'КоллекцияДвижений' },
	Recorder: { ruName: 'Регистратор', synonym: 'Регистратор', type: 'ЛюбаяСсылка' },
	Period: { ruName: 'Период', synonym: 'Период', type: 'Дата' },
	Active: { ruName: 'Активность', synonym: 'Активность', type: 'Булево' },
	Started: { ruName: 'Стартован', synonym: 'Стартован', type: 'Булево' },
	Completed: { ruName: 'Завершен', synonym: 'Завершен', type: 'Булево' },
	HeadTask: { ruName: 'ВедущаяЗадача', synonym: 'Ведущая задача', type: 'ЗадачаСсылка' },
	BusinessProcess: { ruName: 'БизнесПроцесс', synonym: 'Бизнес-процесс', type: 'БизнесПроцессСсылка' },
	RoutePoint: { ruName: 'ТочкаМаршрута', synonym: 'Точка маршрута', type: 'ТочкаМаршрутаБизнесПроцессаСсылка' },
	Executed: { ruName: 'Выполнена', synonym: 'Выполнена', type: 'Булево' },
	SentNo: { ruName: 'НомерОтправленного', synonym: 'Номер отправленного', type: 'Число' },
	ReceivedNo: { ruName: 'НомерПринятого', synonym: 'Номер принятого', type: 'Число' },
	ValueType: { ruName: 'ТипЗначения', synonym: 'Тип значения', type: 'ОписаниеТипов' },
	Type: { ruName: 'Тип', synonym: 'Тип', type: 'ВидСчета' },
};

const STANDARD_ATTR_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries(STANDARD_ATTR_META).map(([k, v]) => [k, v.synonym])
);

const OBJECT_PREFIX_TO_REF: Readonly<Record<string, string>> = {
	CatalogObject: 'CatalogRef',
	Catalog: 'CatalogRef',
	DocumentObject: 'DocumentRef',
	Document: 'DocumentRef',
	ChartOfCharacteristicTypesObject: 'ChartOfCharacteristicTypesRef',
	ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypesRef',
	ChartOfAccountsObject: 'ChartOfAccountsRef',
	ChartOfAccounts: 'ChartOfAccountsRef',
	ChartOfCalculationTypesObject: 'ChartOfCalculationTypesRef',
	ChartOfCalculationTypes: 'ChartOfCalculationTypesRef',
	BusinessProcessObject: 'BusinessProcessRef',
	BusinessProcess: 'BusinessProcessRef',
	TaskObject: 'TaskRef',
	Task: 'TaskRef',
	ExchangePlanObject: 'ExchangePlanRef',
	ExchangePlan: 'ExchangePlanRef',
	Enum: 'EnumRef',
};

/** Извлекает ссылочный тип первого пригодного для раскрытия узла (`CatalogRef.Контрагенты`, ...). */
export function resolveExpandableRefType(types: readonly string[] | undefined): string | undefined {
	for (const raw of types ?? []) {
		const cleaned = raw.trim().replace(/^cfg:/, '');
		const dot = cleaned.indexOf('.');
		if (dot <= 0) {
			continue;
		}
		const prefix = cleaned.slice(0, dot);
		const folder = REF_PREFIX_TO_MDO[prefix];
		if (folder && prefix !== 'DataProcessorObject' && prefix !== 'ReportObject') {
			return cleaned;
		}
	}
	return undefined;
}

/** Возвращает тип ссылки (`DocumentRef.Заказ`) по типу основного реквизита или объекта. */
export function resolveOwnerRefType(rawOwnerType: string | undefined): string | undefined {
	const cleaned = (rawOwnerType ?? '').trim().replace(/^cfg:/, '');
	const dot = cleaned.indexOf('.');
	if (dot <= 0) {
		return undefined;
	}
	const prefix = cleaned.slice(0, dot);
	const objName = cleaned.slice(dot + 1);
	const mappedRefPrefix = OBJECT_PREFIX_TO_REF[prefix] ?? (REF_PREFIX_TO_MDO[prefix] ? prefix : undefined);
	return mappedRefPrefix && objName ? `${mappedRefPrefix}.${objName}` : undefined;
}

/** Определяет имя, синоним и тип стандартного реквизита по-русски. */
export function resolveStandardAttributeDisplay(
	stdName: string,
	rawSynonym?: string,
	ownerType?: string
): { displayName: string; synonym: string; type: string; refType?: string } {
	const meta = STANDARD_ATTR_META[stdName];
	const selfRef = meta?.isSelfRef ? resolveOwnerRefType(ownerType) : undefined;
	const displayName = meta?.ruName ?? stdName;
	const synonym = rawSynonym?.trim() || meta?.synonym || displayName;
	const type = selfRef ? formatEdtTypeLabel(selfRef) : meta?.type ?? 'Стандартный реквизит';
	return {
		displayName,
		synonym,
		type,
		...(selfRef && stdName !== 'Ref' ? { refType: selfRef } : {}),
	};
}

const REF_PREFIX_TO_MDO: Readonly<Record<string, string>> = {
	CatalogRef: 'Catalogs',
	CatalogObject: 'Catalogs',
	DocumentRef: 'Documents',
	DocumentObject: 'Documents',
	EnumRef: 'Enums',
	ChartOfCharacteristicTypesRef: 'ChartsOfCharacteristicTypes',
	ChartOfCharacteristicTypesObject: 'ChartsOfCharacteristicTypes',
	ChartOfAccountsRef: 'ChartsOfAccounts',
	ChartOfAccountsObject: 'ChartsOfAccounts',
	ChartOfCalculationTypesRef: 'ChartsOfCalculationTypes',
	BusinessProcessRef: 'BusinessProcesses',
	BusinessProcessObject: 'BusinessProcesses',
	TaskRef: 'Tasks',
	TaskObject: 'Tasks',
	ExchangePlanRef: 'ExchangePlans',
	ExchangePlanObject: 'ExchangePlans',
	DataProcessorObject: 'DataProcessors',
	ReportObject: 'Reports',
	Catalog: 'Catalogs',
	Document: 'Documents',
	Enum: 'Enums',
	InformationRegister: 'InformationRegisters',
	AccumulationRegister: 'AccumulationRegisters',
	AccountingRegister: 'AccountingRegisters',
	CalculationRegister: 'CalculationRegisters',
	ChartOfCharacteristicTypes: 'ChartsOfCharacteristicTypes',
	ChartOfAccounts: 'ChartsOfAccounts',
	ChartOfCalculationTypes: 'ChartsOfCalculationTypes',
	BusinessProcess: 'BusinessProcesses',
	Task: 'Tasks',
	ExchangePlan: 'ExchangePlans',
	DocumentJournal: 'DocumentJournals',
	FilterCriterion: 'FilterCriteria',
};

const MDO_PREFIX_TO_STD_FIELDS: Readonly<Record<string, readonly string[]>> = {
	Catalogs: ['Code', 'Description', 'Parent', 'Owner', 'IsFolder', 'DeletionMark', 'Ref'],
	Documents: ['Date', 'Number', 'Posted', 'DeletionMark', 'Ref'],
	ChartsOfCharacteristicTypes: ['Code', 'Description', 'Parent', 'IsFolder', 'DeletionMark', 'Ref'],
	ChartsOfAccounts: ['Code', 'Description', 'Parent', 'Order', 'Type', 'DeletionMark', 'Ref'],
	ChartsOfCalculationTypes: ['Code', 'Description', 'DeletionMark', 'Ref'],
	BusinessProcesses: ['Date', 'Number', 'Started', 'Completed', 'HeadTask', 'DeletionMark', 'Ref'],
	Tasks: ['Date', 'Number', 'Description', 'BusinessProcess', 'RoutePoint', 'Executed', 'DeletionMark', 'Ref'],
	ExchangePlans: ['Code', 'Description', 'SentNo', 'ReceivedNo', 'DeletionMark', 'Ref'],
	InformationRegisters: ['Period', 'Recorder', 'LineNumber', 'Active'],
	AccumulationRegisters: ['Period', 'Recorder', 'LineNumber', 'Active'],
	AccountingRegisters: ['Period', 'Recorder', 'LineNumber', 'Active'],
	CalculationRegisters: ['Period', 'Recorder', 'LineNumber', 'Active'],
	DocumentJournals: ['Date', 'Number', 'Posted', 'DeletionMark', 'Type', 'Ref'],
};

function extractMdoRuSynonym(block: string): string {
	return /<synonym>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?<\/synonym>/.exec(block)?.[1]?.trim() ?? '';
}

function parseRefAttributesFromMdo(
	mdoXml: string,
	isEnum: boolean,
	ownerType?: string,
	folder?: string
): EdtRefAttributeNode[] {
	const nodes: EdtRefAttributeNode[] = [];
	if (isEnum) {
		nodes.push({
			name: 'Ссылка',
			displayName: 'Ссылка',
			synonym: 'Ссылка',
			type: 'Произвольный',
			kind: 'standard',
		});
		return nodes;
	}
	const stdSet = new Set<string>();
	for (const m of mdoXml.matchAll(/<standardAttributes>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<\/standardAttributes>/g)) {
		const rawName = m[1].trim();
		if (rawName && rawName !== 'PredefinedDataName') {
			stdSet.add(rawName);
		}
	}
	if (stdSet.size === 0 && folder && MDO_PREFIX_TO_STD_FIELDS[folder]) {
		for (const f of MDO_PREFIX_TO_STD_FIELDS[folder]) {
			stdSet.add(f);
		}
	} else if (stdSet.has('Ref') || !mdoXml) {
		stdSet.add('Ref');
	}
	if (stdSet.has('Ref')) {
		const info = resolveStandardAttributeDisplay('Ref', undefined, ownerType);
		nodes.push({
			name: 'Ref',
			displayName: info.displayName,
			synonym: info.synonym,
			type: info.type,
			kind: 'standard',
		});
	}
	for (const stdName of stdSet) {
		if (stdName === 'Ref') {
			continue;
		}
		const info = resolveStandardAttributeDisplay(stdName, STANDARD_ATTR_LABELS[stdName], ownerType);
		nodes.push({
			name: stdName,
			displayName: info.displayName,
			synonym: info.synonym,
			type: info.type,
			...(info.refType ? { refType: info.refType, expandable: true } : {}),
			kind: 'standard',
		});
	}
	// Верхнеуровневые <dimensions>, <resources>, <attributes> вне <tabularSections>
	const xmlWithoutTabular = mdoXml.replace(/<tabularSections\b[^>]*>[\s\S]*?<\/tabularSections>/g, '');
	const seenFields = new Set<string>(nodes.map((n) => n.name.toLowerCase()));
	for (const tag of ['dimensions', 'resources', 'attributes'] as const) {
		const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g');
		for (const m of xmlWithoutTabular.matchAll(re)) {
			const block = m[1];
			const name = /<name>([^<]+)<\/name>/.exec(block)?.[1]?.trim();
			if (!name || seenFields.has(name.toLowerCase())) {
				continue;
			}
			seenFields.add(name.toLowerCase());
			const types = [...block.matchAll(/<types>([^<]+)<\/types>/g)].map((t) => t[1].trim());
			const refType = resolveExpandableRefType(types);
			nodes.push({
				name,
				synonym: extractMdoRuSynonym(block) || name,
				type: formatEdtTypesSummary(types),
				...(refType ? { refType, expandable: true } : {}),
				kind: 'attribute',
			});
		}
	}
	for (const m of mdoXml.matchAll(/<tabularSections\b[^>]*>([\s\S]*?)<\/tabularSections>/g)) {
		const tsBlock = m[1];
		const tsName = /<name>([^<]+)<\/name>/.exec(tsBlock)?.[1]?.trim();
		if (!tsName) {
			continue;
		}
		const cols: EdtRefAttributeNode[] = [];
		cols.push({
			name: 'LineNumber',
			displayName: 'НомерСтроки',
			synonym: 'Номер строки',
			type: 'Число',
			kind: 'standard',
		});
		for (const cm of tsBlock.matchAll(/<attributes\b[^>]*>([\s\S]*?)<\/attributes>/g)) {
			const cName = /<name>([^<]+)<\/name>/.exec(cm[1])?.[1]?.trim();
			if (!cName) {
				continue;
			}
			const cTypes = [...cm[1].matchAll(/<types>([^<]+)<\/types>/g)].map((t) => t[1].trim());
			const cRefType = resolveExpandableRefType(cTypes);
			cols.push({
				name: cName,
				synonym: extractMdoRuSynonym(cm[1]) || cName,
				type: formatEdtTypesSummary(cTypes),
				...(cRefType ? { refType: cRefType, expandable: true } : {}),
				kind: 'attribute',
			});
		}
		nodes.push({
			name: tsName,
			synonym: extractMdoRuSynonym(tsBlock) || tsName,
			type: 'Табличная часть',
			kind: 'tabularSection',
			children: cols,
		});
	}
	return nodes;
}

/** Лениво читает дочерние поля одного ссылочного/табличного типа из `.mdo` файла EDT. */
export async function readRefChildrenByType(
	edtSrcRoot: string | undefined,
	rawType: string
): Promise<EdtRefAttributeNode[]> {
	const cleaned = rawType.trim().replace(/^cfg:/, '');
	const dot = cleaned.indexOf('.');
	if (dot <= 0) {
		return [];
	}
	const prefix = cleaned.slice(0, dot);
	const objName = cleaned.slice(dot + 1);
	const folder = REF_PREFIX_TO_MDO[prefix];
	if (!folder || !objName) {
		return [];
	}
	const isEnum = prefix === 'EnumRef' || prefix === 'Enum';
	let mdoXml = '';
	if (edtSrcRoot) {
		try {
			mdoXml = await fs.readFile(path.join(edtSrcRoot, folder, objName, `${objName}.mdo`), 'utf8');
		} catch {
			mdoXml = '';
		}
	}
	return parseRefAttributesFromMdo(mdoXml, isEnum, cleaned, folder);
}

/**
 * Читает поля основной таблицы динамического списка (`Catalog.X`, `Document.Заказ`, `Document.Заказ.Товары`, ...).
 */
export async function readEdtMainTableFields(
	edtSrcRoot: string | undefined,
	mainTable: string
): Promise<EdtRefAttributeNode[]> {
	const cleaned = mainTable.trim().replace(/^cfg:/, '');
	const parts = cleaned.split('.');
	if (parts.length < 2) {
		return [];
	}
	const [prefix, objName, tsName] = parts;
	const fields = await readRefChildrenByType(edtSrcRoot, `${prefix}.${objName}`);
	if (tsName) {
		const tsNode = fields.find((n) => n.kind === 'tabularSection' && n.name === tsName);
		return [...(tsNode?.children ?? [])];
	}
	return fields;
}

/**
 * Формирует дерево вложенных узлов для реквизита с типом `ДинамическийСписок`:
 * поля таблицы / запроса + `СтандартнаяКартинка` + ровно 6 статических узлов настроек СКД.
 */
export async function buildDynamicListSubtree(
	edtSrcRoot: string | undefined,
	mainTable?: string,
	customQuery?: boolean,
	queryText?: string
): Promise<EdtRefAttributeNode[]> {
	const dataFields: EdtRefAttributeNode[] = [];
	const trimmedMainTable = mainTable?.trim() ?? '';
	if (customQuery && queryText?.trim()) {
		for (const f of extractSelectFieldsFromQuery(queryText)) {
			dataFields.push({ name: f.name, type: 'Произвольный', kind: 'attribute' });
		}
	} else if (trimmedMainTable) {
		dataFields.push(...(await readEdtMainTableFields(edtSrcRoot, trimmedMainTable)));
	}
	const isEnumOrFilter = /^(?:Enum|FilterCriterion)\./.test(trimmedMainTable);
	if (trimmedMainTable && !isEnumOrFilter && !customQuery) {
		dataFields.push({
			name: 'DefaultPicture',
			displayName: 'СтандартнаяКартинка',
			synonym: 'Стандартная картинка',
			type: 'Картинка',
			kind: 'standard',
		});
	}
	const staticNodes: EdtRefAttributeNode[] = DYNAMIC_LIST_STATIC_SUB_NODES.map((spec) => ({
		name: spec.name,
		type: spec.type,
		kind: 'attribute',
	}));
	return [...dataFields, ...staticNodes];
}

/**
 * Формирует дерево вложенных узлов для реквизита с типом `СписокЗначений`
 * по модели управляемых форм 1C:EDT.
 */
export function buildValueListSubtree(itemValueTypes?: readonly string[]): EdtRefAttributeNode[] {
	const valueTypeLabel = itemValueTypes && itemValueTypes.length > 0
		? formatEdtTypesSummary(itemValueTypes)
		: 'Произвольный';
	return VALUE_LIST_STATIC_SUB_NODES.map((spec) => ({
		name: spec.name,
		type: spec.name === 'Значение' ? valueTypeLabel : spec.type,
		kind: 'attribute',
	}));
}

/**
 * Строит раскрываемое дерево вложенных полей (`Ссылка`, реквизиты, ТЧ, узлы `DynamicList` / `ValueList`)
 * для реквизитов формы.
 */
export async function buildReferenceAttributesForEdt(
	edtSrcRoot: string | undefined,
	formAttributes: readonly {
		name?: string;
		main?: boolean;
		type?: { types?: string[] };
		mainTable?: string;
		customQuery?: boolean;
		queryText?: string;
		valueListItemTypes?: readonly string[];
	}[]
): Promise<Record<string, EdtRefAttributeNode[]>> {
	const result: Record<string, EdtRefAttributeNode[]> = {};
	await Promise.all(
		formAttributes.map(async (attr) => {
			if (!attr.name) {
				return;
			}
			const normalized = normalizeEdtTypeName(attr.type?.types?.[0] ?? '');
			if (normalized === 'DynamicList') {
				result[attr.name] = await buildDynamicListSubtree(
					edtSrcRoot,
					attr.mainTable,
					attr.customQuery,
					attr.queryText
				);
				return;
			}
			if (normalized === 'ValueList') {
				result[attr.name] = buildValueListSubtree(attr.valueListItemTypes);
				return;
			}
			if (attr.main) {
				return;
			}
			const nodes = await readRefChildrenByType(edtSrcRoot, attr.type?.types?.[0] ?? '');
			if (nodes.length > 0) {
				result[attr.name] = nodes;
			}
		})
	);
	return result;
}

export interface EdtMainTableEntry {
	readonly value: string;
	readonly name: string;
	readonly synonym: string;
	readonly ruLabel: string;
	readonly tabularSections?: readonly EdtMainTableEntry[];
}

export interface EdtMainTableGroup {
	readonly id: string;
	readonly label: string;
	readonly items: readonly EdtMainTableEntry[];
}

export interface EdtNamedMetaEntry {
	readonly name: string;
	readonly synonym: string;
	readonly fullName: string;
}

const MAIN_TABLE_GROUPS: readonly { readonly dir: string; readonly prefix: string; readonly ruPrefix: string; readonly label: string }[] = [
	{ dir: 'Catalogs', prefix: 'Catalog', ruPrefix: 'Справочник', label: 'Справочники' },
	{ dir: 'Documents', prefix: 'Document', ruPrefix: 'Документ', label: 'Документы' },
	{ dir: 'InformationRegisters', prefix: 'InformationRegister', ruPrefix: 'РегистрСведений', label: 'Регистры сведений' },
	{ dir: 'AccumulationRegisters', prefix: 'AccumulationRegister', ruPrefix: 'РегистрНакопления', label: 'Регистры накопления' },
	{ dir: 'AccountingRegisters', prefix: 'AccountingRegister', ruPrefix: 'РегистрБухгалтерии', label: 'Регистры бухгалтерии' },
	{ dir: 'CalculationRegisters', prefix: 'CalculationRegister', ruPrefix: 'РегистрРасчета', label: 'Регистры расчета' },
	{ dir: 'ChartsOfCharacteristicTypes', prefix: 'ChartOfCharacteristicTypes', ruPrefix: 'ПланВидовХарактеристик', label: 'Планы видов характеристик' },
	{ dir: 'ChartsOfAccounts', prefix: 'ChartOfAccounts', ruPrefix: 'ПланСчетов', label: 'Планы счетов' },
	{ dir: 'ChartsOfCalculationTypes', prefix: 'ChartOfCalculationTypes', ruPrefix: 'ПланВидовРасчета', label: 'Планы видов расчета' },
	{ dir: 'BusinessProcesses', prefix: 'BusinessProcess', ruPrefix: 'БизнесПроцесс', label: 'Бизнес-процессы' },
	{ dir: 'Tasks', prefix: 'Task', ruPrefix: 'Задача', label: 'Задачи' },
	{ dir: 'ExchangePlans', prefix: 'ExchangePlan', ruPrefix: 'ПланОбмена', label: 'Планы обмена' },
	{ dir: 'DocumentJournals', prefix: 'DocumentJournal', ruPrefix: 'ЖурналДокументов', label: 'Журналы документов' },
	{ dir: 'FilterCriteria', prefix: 'FilterCriterion', ruPrefix: 'КритерийОтбора', label: 'Критерии отбора' },
	{ dir: 'Enums', prefix: 'Enum', ruPrefix: 'Перечисление', label: 'Перечисления' },
];

const RU_PREFIX_BY_MAIN_TABLE_PREFIX = new Map(MAIN_TABLE_GROUPS.map((g) => [g.prefix, g.ruPrefix]));

/** Переводит путь основной таблицы EDT (`Document.Заказ.Товары`) в русское представление (`Документ.Заказ.Товары`). */
export function formatMainTableLabel(mainTable: string | undefined): string {
	const cleaned = (mainTable ?? '').trim().replace(/^cfg:/, '');
	if (!cleaned) {
		return '';
	}
	const parts = cleaned.split('.');
	if (parts.length < 2) {
		return cleaned;
	}
	const ru = RU_PREFIX_BY_MAIN_TABLE_PREFIX.get(parts[0]);
	return ru ? [ru, ...parts.slice(1)].join('.') : cleaned;
}

/** Сканирует дерево доступных основных таблиц динамического списка в проекте EDT. */
export async function listEdtMainTableCatalog(edtSrcRoot: string | undefined): Promise<EdtMainTableGroup[]> {
	if (!edtSrcRoot) {
		return [];
	}
	const groups: EdtMainTableGroup[] = [];
	for (const groupSpec of MAIN_TABLE_GROUPS) {
		const dirPath = path.join(edtSrcRoot, groupSpec.dir);
		let names: string[] = [];
		try {
			const dirents = await fs.readdir(dirPath, { withFileTypes: true });
			names = dirents
				.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
				.map((d) => d.name)
				.sort((a, b) => a.localeCompare(b, 'ru'));
		} catch {
			continue;
		}
		if (names.length === 0) {
			continue;
		}
		const items = await Promise.all(
			names.map(async (objName): Promise<EdtMainTableEntry> => {
				let synonym = objName;
				const tabularSections: EdtMainTableEntry[] = [];
				try {
					const mdoXml = await fs.readFile(path.join(dirPath, objName, `${objName}.mdo`), 'utf8');
					const topXml = mdoXml.replace(/<tabularSections\b[^>]*>[\s\S]*?<\/tabularSections>/g, '');
					synonym = extractMdoRuSynonym(topXml) || objName;
					for (const tsMatch of mdoXml.matchAll(/<tabularSections\b[^>]*>([\s\S]*?)<\/tabularSections>/g)) {
						const tsBlock = tsMatch[1];
						const tsName = /<name>([^<]+)<\/name>/.exec(tsBlock)?.[1]?.trim();
						if (!tsName) {
							continue;
						}
						const tsSyn = extractMdoRuSynonym(tsBlock) || tsName;
						tabularSections.push({
							value: `${groupSpec.prefix}.${objName}.${tsName}`,
							name: tsName,
							synonym: tsSyn,
							ruLabel: `${groupSpec.ruPrefix}.${objName}.${tsName}`,
						});
					}
				} catch {
					// .mdo отсутствует — используем только имя
				}
				return {
					value: `${groupSpec.prefix}.${objName}`,
					name: objName,
					synonym,
					ruLabel: `${groupSpec.ruPrefix}.${objName}`,
					...(tabularSections.length > 0 ? { tabularSections } : {}),
				};
			})
		);
		groups.push({ id: groupSpec.prefix, label: groupSpec.label, items });
	}
	return groups;
}

async function listNamedMdoEntries(
	edtSrcRoot: string | undefined,
	folder: string,
	fullPrefix: string
): Promise<EdtNamedMetaEntry[]> {
	if (!edtSrcRoot) {
		return [];
	}
	const dirPath = path.join(edtSrcRoot, folder);
	let names: string[] = [];
	try {
		const dirents = await fs.readdir(dirPath, { withFileTypes: true });
		names = dirents
			.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
			.map((d) => d.name)
			.sort((a, b) => a.localeCompare(b, 'ru'));
	} catch {
		return [];
	}
	return Promise.all(
		names.map(async (name) => {
			let synonym = name;
			try {
				const xml = await fs.readFile(path.join(dirPath, name, `${name}.mdo`), 'utf8');
				synonym = extractMdoRuSynonym(xml) || name;
			} catch {
				// оставляем имя
			}
			return { name, synonym, fullName: `${fullPrefix}.${name}` };
		})
	);
}

/** Читает список ролей конфигурации (`src/Roles`) для настройки «Просмотр» / «Редактировать». */
export async function listEdtRoles(edtSrcRoot: string | undefined): Promise<EdtNamedMetaEntry[]> {
	return listNamedMdoEntries(edtSrcRoot, 'Roles', 'Role');
}

/** Читает список функциональных опций конфигурации (`src/FunctionalOptions`). */
export async function listEdtFunctionalOptions(edtSrcRoot: string | undefined): Promise<EdtNamedMetaEntry[]> {
	return listNamedMdoEntries(edtSrcRoot, 'FunctionalOptions', 'FunctionalOption');
}

export interface EdtQueryDbVirtualTable {
	readonly queryTable: string;
	readonly name: string;
	readonly paramsHint: string;
}

export interface EdtQueryDbTable {
	readonly queryTable: string;
	readonly edtMainTable: string;
	readonly name: string;
	readonly synonym: string;
	readonly tabularSections?: readonly { queryTable: string; name: string; synonym: string }[];
	readonly virtualTables?: readonly EdtQueryDbVirtualTable[];
}

export interface EdtQueryDbCategory {
	readonly id: string;
	readonly label: string;
	readonly ruPrefix: string;
	readonly tables: readonly EdtQueryDbTable[];
}

export interface EdtQueryTableField {
	readonly name: string;
	readonly synonym: string;
	readonly type: string;
	readonly refType?: string;
	readonly isTabularSection?: boolean;
	readonly children?: readonly EdtQueryTableField[];
}

const QUERY_DB_CATEGORIES: readonly {
	readonly dir: string;
	readonly prefix: string;
	readonly ruPrefix: string;
	readonly label: string;
}[] = [
	{ dir: 'FilterCriteria', prefix: 'FilterCriterion', ruPrefix: 'КритерийОтбора', label: 'Критерии отбора' },
	{ dir: 'Constants', prefix: 'Constant', ruPrefix: 'Константа', label: 'Константы' },
	{ dir: 'Catalogs', prefix: 'Catalog', ruPrefix: 'Справочник', label: 'Справочники' },
	{ dir: 'Documents', prefix: 'Document', ruPrefix: 'Документ', label: 'Документы' },
	{ dir: 'DocumentJournals', prefix: 'DocumentJournal', ruPrefix: 'ЖурналДокументов', label: 'Журналы документов' },
	{ dir: 'Enums', prefix: 'Enum', ruPrefix: 'Перечисление', label: 'Перечисления' },
	{ dir: 'ChartsOfCharacteristicTypes', prefix: 'ChartOfCharacteristicTypes', ruPrefix: 'ПланВидовХарактеристик', label: 'Планы видов характеристик' },
	{ dir: 'ChartsOfAccounts', prefix: 'ChartOfAccounts', ruPrefix: 'ПланСчетов', label: 'Планы счетов' },
	{ dir: 'ChartsOfCalculationTypes', prefix: 'ChartOfCalculationTypes', ruPrefix: 'ПланВидовРасчета', label: 'Планы видов расчета' },
	{ dir: 'InformationRegisters', prefix: 'InformationRegister', ruPrefix: 'РегистрСведений', label: 'Регистры сведений' },
	{ dir: 'AccumulationRegisters', prefix: 'AccumulationRegister', ruPrefix: 'РегистрНакопления', label: 'Регистры накопления' },
	{ dir: 'AccountingRegisters', prefix: 'AccountingRegister', ruPrefix: 'РегистрБухгалтерии', label: 'Регистры бухгалтерии' },
	{ dir: 'CalculationRegisters', prefix: 'CalculationRegister', ruPrefix: 'РегистрРасчета', label: 'Регистры расчета' },
	{ dir: 'BusinessProcesses', prefix: 'BusinessProcess', ruPrefix: 'БизнесПроцесс', label: 'Бизнес-процессы' },
	{ dir: 'Tasks', prefix: 'Task', ruPrefix: 'Задача', label: 'Задачи' },
	{ dir: 'ExchangePlans', prefix: 'ExchangePlan', ruPrefix: 'ПланОбмена', label: 'Планы обмена' },
];

/**
 * Собирает дерево объектов «База данных» для Конструктора запросов
 * (включая табличные части документов/справочников и виртуальные таблицы регистров).
 */
export async function listEdtQueryDbCatalog(edtSrcRoot: string | undefined): Promise<EdtQueryDbCategory[]> {
	if (!edtSrcRoot) {
		return [];
	}
	const out: EdtQueryDbCategory[] = [];
	for (const cat of QUERY_DB_CATEGORIES) {
		const dirPath = path.join(edtSrcRoot, cat.dir);
		let names: string[] = [];
		try {
			const dirents = await fs.readdir(dirPath, { withFileTypes: true });
			names = dirents
				.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
				.map((d) => d.name)
				.sort((a, b) => a.localeCompare(b, 'ru'));
		} catch {
			continue;
		}
		if (names.length === 0) {
			continue;
		}
		if (cat.dir === 'Constants') {
			out.push({
				id: cat.prefix,
				label: cat.label,
				ruPrefix: cat.ruPrefix,
				tables: [
					{
						queryTable: 'Константы',
						edtMainTable: '',
						name: 'Константы',
						synonym: 'Константы',
					},
				],
			});
			continue;
		}
		const tables = await Promise.all(
			names.map(async (objName): Promise<EdtQueryDbTable> => {
				let synonym = objName;
				let mdoXml = '';
				const tabularSections: { queryTable: string; name: string; synonym: string }[] = [];
				try {
					mdoXml = await fs.readFile(path.join(dirPath, objName, `${objName}.mdo`), 'utf8');
					const topXml = mdoXml.replace(/<tabularSections\b[^>]*>[\s\S]*?<\/tabularSections>/g, '');
					synonym = extractMdoRuSynonym(topXml) || objName;
					for (const tsMatch of mdoXml.matchAll(/<tabularSections\b[^>]*>([\s\S]*?)<\/tabularSections>/g)) {
						const tsBlock = tsMatch[1];
						const tsName = /<name>([^<]+)<\/name>/.exec(tsBlock)?.[1]?.trim();
						if (!tsName) {continue;}
						tabularSections.push({
							queryTable: `${cat.ruPrefix}.${objName}.${tsName}`,
							name: tsName,
							synonym: extractMdoRuSynonym(tsBlock) || tsName,
						});
					}
				} catch {
					// оставляем имя объекта
				}
				const queryTable = `${cat.ruPrefix}.${objName}`;
				const virtualTables: EdtQueryDbVirtualTable[] = [];
				if (cat.prefix === 'InformationRegister') {
					const isPeriodic = /<informationRegisterPeriodicity>(?!Nonperiodical)/.test(mdoXml);
					if (isPeriodic) {
						virtualTables.push(
							{ queryTable: `${queryTable}.СрезПоследних`, name: 'СрезПоследних', paramsHint: 'Период, Условие' },
							{ queryTable: `${queryTable}.СрезПервых`, name: 'СрезПервых', paramsHint: 'Период, Условие' }
						);
					}
				} else if (cat.prefix === 'AccumulationRegister') {
					const isTurnoversOnly = /<registerType>Turnovers<\/registerType>/.test(mdoXml);
					if (!isTurnoversOnly) {
						virtualTables.push(
							{ queryTable: `${queryTable}.Остатки`, name: 'Остатки', paramsHint: 'Период, Условие' },
							{ queryTable: `${queryTable}.ОстаткиИОбороты`, name: 'ОстаткиИОбороты', paramsHint: 'НачалоПериода, КонецПериода, Периодичность, МетодДополнения, Условие' }
						);
					}
					virtualTables.push({
						queryTable: `${queryTable}.Обороты`,
						name: 'Обороты',
						paramsHint: 'НачалоПериода, КонецПериода, Периодичность, Условие',
					});
				} else if (cat.prefix === 'AccountingRegister') {
					virtualTables.push(
						{ queryTable: `${queryTable}.Остатки`, name: 'Остатки', paramsHint: 'Период, Условие' },
						{ queryTable: `${queryTable}.Обороты`, name: 'Обороты', paramsHint: 'НачалоПериода, КонецПериода, Периодичность' },
						{ queryTable: `${queryTable}.ДвиженияССубконто`, name: 'ДвиженияССубконто', paramsHint: 'НачалоПериода, КонецПериода, Условие' }
					);
				}
				return {
					queryTable,
					edtMainTable: `${cat.prefix}.${objName}`,
					name: objName,
					synonym,
					...(tabularSections.length > 0 ? { tabularSections } : {}),
					...(virtualTables.length > 0 ? { virtualTables } : {}),
				};
			})
		);
		out.push({ id: cat.prefix, label: cat.label, ruPrefix: cat.ruPrefix, tables });
	}
	return out;
}

/** Читает поля таблицы запроса 1С (`Справочник.Товары`, `Документ.Заказ.Товары`, `РегистрНакопления.ОстаткиТоваров.Остатки`, `Константы`). */
export async function readEdtQueryTableFields(
	edtSrcRoot: string | undefined,
	queryTableName: string
): Promise<EdtQueryTableField[]> {
	const cleaned = String(queryTableName || '')
		.trim()
		.replace(/\([\s\S]*\)$/, '')
		.trim();
	if (!cleaned) {
		return [];
	}
	if (cleaned === 'Константы' || cleaned === 'Constants') {
		const constants = await listNamedMdoEntries(edtSrcRoot, 'Constants', 'Constant');
		return constants.map((c) => ({
			name: c.name,
			synonym: c.synonym,
			type: 'Константа',
		}));
	}
	const parts = cleaned.split('.').filter(Boolean);
	const edtMain = queryTableNameToEdtMainTable(cleaned);
	if (!edtMain) {
		return [];
	}
	const rawFields = await readEdtMainTableFields(edtSrcRoot, edtMain);
	const vtSuffix = parts.length >= 3 ? parts[2] : '';

	const mapNode = (node: EdtRefAttributeNode): EdtQueryTableField => {
		const ruName = node.displayName || node.name;
		return {
			name: ruName,
			synonym: node.synonym || ruName,
			type: node.type || 'Произвольный',
			...(node.refType ? { refType: node.refType } : {}),
			...(node.kind === 'tabularSection' ? { isTabularSection: true } : {}),
			...(node.children && node.children.length > 0 ? { children: node.children.map(mapNode) } : {}),
		};
	};

	const mapped = rawFields
		.filter((f) => f.name !== 'PredefinedDataName' && f.name !== 'DefaultPicture')
		.map(mapNode);

	// Для виртуальных таблиц регистров накопления/бухгалтерии добавляем агрегированные поля ресурсов
	if (vtSuffix === 'Остатки' || vtSuffix === 'Balance' || vtSuffix === 'Обороты' || vtSuffix === 'Turnovers' || vtSuffix === 'ОстаткиИОбороты' || vtSuffix === 'BalanceAndTurnovers') {
		const edtParts = edtMain.split('.');
		const folder = edtParts[0] ? REF_PREFIX_TO_MDO[edtParts[0]] : undefined;
		if (edtSrcRoot && folder && edtParts[1]) {
			try {
				const mdoXml = await fs.readFile(path.join(edtSrcRoot, folder, edtParts[1], `${edtParts[1]}.mdo`), 'utf8');
				const resNames = [...mdoXml.matchAll(/<resources\b[^>]*>[\s\S]*?<name>([^<]+)<\/name>[\s\S]*?<\/resources>/g)].map((m) => m[1].trim());
				const extras: EdtQueryTableField[] = [];
				for (const r of resNames) {
					if (!r) {continue;}
					if (vtSuffix === 'Остатки' || vtSuffix === 'Balance') {
						extras.push({ name: `${r}Остаток`, synonym: `${r} остаток`, type: 'Число' });
					} else if (vtSuffix === 'Обороты' || vtSuffix === 'Turnovers') {
						extras.push(
							{ name: `${r}Оборот`, synonym: `${r} оборот`, type: 'Число' },
							{ name: `${r}Приход`, synonym: `${r} приход`, type: 'Число' },
							{ name: `${r}Расход`, synonym: `${r} расход`, type: 'Число' }
						);
					} else {
						extras.push(
							{ name: `${r}НачальныйОстаток`, synonym: `${r} начальный остаток`, type: 'Число' },
							{ name: `${r}Приход`, synonym: `${r} приход`, type: 'Число' },
							{ name: `${r}Расход`, synonym: `${r} расход`, type: 'Число' },
							{ name: `${r}КонечныйОстаток`, synonym: `${r} конечный остаток`, type: 'Число' }
						);
					}
				}
				const baseDims = mapped.filter((f) => !resNames.includes(f.name) && f.name !== 'Регистратор' && f.name !== 'НомерСтроки' && f.name !== 'Активность');
				return [...baseDims, ...extras];
			} catch {
				// игнорируем ошибку чтения .mdo
			}
		}
	}

	return mapped;
}

export interface TableSourceColumnsResolution {
	readonly sourceKind: 'DynamicList' | 'ValueTable' | 'ValueTree' | 'TabularSection' | 'None';
	readonly sourceLabel: string;
	readonly columns: readonly TableColumnSeed[];
}

const EXCLUDED_AUTO_TABLE_COLUMNS = new Set([
	'Presentation',
	'Представление',
	'DataVersion',
	'ВерсияДанных',
	'DefaultPicture',
	'СтандартнаяКартинка',
	'PredefinedDataName',
	'ИмяПредопределенныхДанных',
]);

/**
 * Определяет набор колонок источника данных (`DynamicList`, `ValueTable`, `ValueTree`
 * или табличная часть основного реквизита `Объект.<ТЧ>`) для автоматического заполнения колонок таблицы формы.
 */
export async function resolveTableSourceColumns(
	contentAttributes: readonly {
		name?: string;
		title?: string;
		type?: { types?: string[] };
		columns?: readonly { name?: string; title?: string; type?: { types?: string[] } }[];
		mainTable?: string;
		customQuery?: boolean;
		queryText?: string;
	}[],
	tableDataPath: string,
	edtSrcRoot: string | undefined
): Promise<TableSourceColumnsResolution> {
	const cleanedPath = (tableDataPath ?? '').trim();
	if (!cleanedPath) {
		return { sourceKind: 'None', sourceLabel: '', columns: [] };
	}
	const parts = cleanedPath.split('.').filter(Boolean);
	if (parts.length === 1) {
		const attr = contentAttributes.find((a) => a.name === parts[0]);
		if (!attr) {
			return { sourceKind: 'None', sourceLabel: cleanedPath, columns: [] };
		}
		const normalized = normalizeEdtTypeName(attr.type?.types?.[0] ?? '');
		if (normalized === 'DynamicList') {
			const cols: TableColumnSeed[] = [];
			if (attr.customQuery && attr.queryText?.trim()) {
				const fieldTypesByName = new Map<string, string>();
				if (attr.mainTable) {
					for (const mf of await readEdtMainTableFields(edtSrcRoot, attr.mainTable)) {
						const key = (mf.displayName || mf.name).toLowerCase();
						fieldTypesByName.set(key, mf.refType || mf.type || '');
					}
				}
				for (const qf of extractSelectFieldsFromQuery(attr.queryText)) {
					if (EXCLUDED_AUTO_TABLE_COLUMNS.has(qf.name)) {continue;}
					const inferredType = fieldTypesByName.get(qf.name.toLowerCase());
					cols.push({
						name: qf.name,
						...(inferredType === 'Булево' ? { types: ['Boolean'] } : inferredType === 'Картинка' ? { types: ['Picture'] } : {}),
					});
				}
			} else if (attr.mainTable) {
				const tableFields = await readEdtMainTableFields(edtSrcRoot, attr.mainTable);
				for (const tf of tableFields) {
					if (tf.kind === 'tabularSection') {continue;}
					const colName = tf.displayName || tf.name;
					if (!colName || EXCLUDED_AUTO_TABLE_COLUMNS.has(tf.name) || EXCLUDED_AUTO_TABLE_COLUMNS.has(colName)) {
						continue;
					}
					const isBool = tf.type === 'Булево';
					const isPic = tf.type === 'Картинка';
					cols.push({
						name: colName,
						title: tf.synonym && tf.synonym !== colName ? tf.synonym : undefined,
						...(isBool ? { types: ['Boolean'] } : isPic ? { types: ['Picture'] } : {}),
					});
				}
			}
			return { sourceKind: 'DynamicList', sourceLabel: attr.name ?? cleanedPath, columns: cols };
		}
		if (normalized === 'ValueTable' || normalized === 'ValueTree') {
			const cols: TableColumnSeed[] = (attr.columns ?? [])
				.filter((c) => Boolean(c.name))
				.map((c) => ({
					name: c.name!,
					...(c.title && c.title !== c.name ? { title: c.title } : {}),
					...(c.type?.types ? { types: c.type.types } : {}),
				}));
			return {
				sourceKind: normalized === 'ValueTree' ? 'ValueTree' : 'ValueTable',
				sourceLabel: attr.name ?? cleanedPath,
				columns: cols,
			};
		}
		return { sourceKind: 'None', sourceLabel: cleanedPath, columns: [] };
	}

	// Табличная часть объекта (<ОсновнойРеквизит>.<ИмяТЧ>)
	const rootAttr = contentAttributes.find((a) => a.name === parts[0]);
	const ownerRawType = rootAttr?.type?.types?.[0] ?? '';
	const refNodes = await readRefChildrenByType(edtSrcRoot, ownerRawType);
	const tsNode = refNodes.find((n) => n.kind === 'tabularSection' && n.name === parts[1]);
	if (tsNode) {
		const cols: TableColumnSeed[] = (tsNode.children ?? [])
			.filter((c) => c.name !== 'LineNumber' && c.displayName !== 'НомерСтроки')
			.map((c) => ({
				name: c.name,
				...(c.synonym && c.synonym !== c.name ? { title: c.synonym } : {}),
				...(c.type === 'Булево' ? { types: ['Boolean'] } : {}),
			}));
		return { sourceKind: 'TabularSection', sourceLabel: cleanedPath, columns: cols };
	}

	return { sourceKind: 'None', sourceLabel: cleanedPath, columns: [] };
}
