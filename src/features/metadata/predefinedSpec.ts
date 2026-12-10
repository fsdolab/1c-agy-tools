/**
 * Спецификация, парсер, lossless-мутатор `.mdo`, сериализатор `Ext/Predefined.xml`
 * и валидатор предопределённых элементов 1С.
 *
 * Поддерживаемые виды объектов:
 * - `Catalog` (Справочники)
 * - `ChartOfCharacteristicTypes` (Планы видов характеристик)
 * - `ChartOfAccounts` (Планы счетов)
 * - `ChartOfCalculationTypes` (Планы видов расчёта)
 *
 * Чистый модуль без зависимости от `vscode`: используется как в панели редактора,
 * так и в Node unit-тестах.
 * @module predefinedSpec
 */

import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';

/** Поддерживаемые виды объектов метаданных с предопределёнными элементами. */
export type PredefinedOwnerKind =
	| 'Catalog'
	| 'ChartOfCharacteristicTypes'
	| 'ChartOfAccounts'
	| 'ChartOfCalculationTypes';

/** Вид счёта для плана счетов. */
export type PredefinedAccountType = 'Active' | 'Passive' | 'ActivePassive';

/** Запись вида субконто предопределённого счёта. */
export interface PredefinedExtDimensionEntry {
	readonly name: string;
	readonly turnoversOnly?: boolean;
	readonly accountingFlags?: readonly string[];
}

/** Элемент дерева предопределённых данных. */
export interface PredefinedItemDto {
	id: string;
	name: string;
	description: string;
	code: string;
	/** Только для Catalog и ChartOfCharacteristicTypes. */
	isFolder?: boolean;
	/** Только для ChartOfCharacteristicTypes (например `['String', 'CatalogRef.Товары']`). */
	types?: string[];
	/** Только для ChartOfAccounts. */
	accountType?: PredefinedAccountType;
	/** Только для ChartOfAccounts. */
	offBalance?: boolean;
	/** Только для ChartOfAccounts. */
	order?: string;
	/** Только для ChartOfAccounts — имена включённых признаков учёта. */
	accountingFlags?: string[];
	/** Только для ChartOfAccounts — виды субконто счёта. */
	extDimensionTypes?: PredefinedExtDimensionEntry[];
	/** Только для ChartOfCalculationTypes. */
	actionPeriodIsBase?: boolean;
	/** Только для ChartOfCalculationTypes. */
	base?: string[];
	/** Только для ChartOfCalculationTypes. */
	leading?: string[];
	/** Только для ChartOfCalculationTypes. */
	displaced?: string[];
	/** Дочерние элементы (`<content>` для Catalog/ChartOfCharacteristicTypes, `<childItems>` для ChartOfAccounts). */
	children: PredefinedItemDto[];
}

/** Метаданные объекта-владельца, влияющие на состав полей и валидацию предопределённых элементов. */
export interface PredefinedOwnerMeta {
	kind: PredefinedOwnerKind;
	objectName: string;
	format: 'edt' | 'xml';
	codeLength: number;
	codeType: 'String' | 'Number';
	codeAllowedLength: 'Variable' | 'Fixed';
	descriptionLength: number;
	checkUnique: boolean;
	hierarchical: boolean;
	hierarchyType?: 'HierarchyFoldersAndItems' | 'HierarchyOfItems';
	limitLevelCount?: boolean;
	levelCount?: number;
	maxExtDimensionCount?: number;
	availableAccountingFlags?: string[];
	availableExtDimensionAccountingFlags?: string[];
	/** Версия формата XML Конфигуратора (`Ext/Predefined.xml`), если была прочитана. */
	xmlVersion?: string;
}

/** Полный документ предопределённых элементов с метаданными владельца. */
export interface PredefinedDocument {
	meta: PredefinedOwnerMeta;
	items: PredefinedItemDto[];
}

/** Замечание валидации предопределённых элементов. */
export interface PredefinedValidationIssue {
	readonly itemId?: string;
	readonly itemName?: string;
	readonly field?: string;
	readonly message: string;
	readonly severity: 'error' | 'warning';
}

const SUPPORTED_KINDS = new Set<PredefinedOwnerKind>([
	'Catalog',
	'ChartOfCharacteristicTypes',
	'ChartOfAccounts',
	'ChartOfCalculationTypes',
]);

/** Русские названия поддерживаемых видов метаданных. */
export const PREDEFINED_KIND_LABELS_RU: Readonly<Record<PredefinedOwnerKind, string>> = {
	Catalog: 'Справочник',
	ChartOfCharacteristicTypes: 'План видов характеристик',
	ChartOfAccounts: 'План счетов',
	ChartOfCalculationTypes: 'План видов расчёта',
};

/** Допустимый идентификатор 1С. */
export const IDENTIFIER_1C_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;

const EDT_ARRAY_TAGS = new Set([
	'items',
	'content',
	'childItems',
	'types',
	'accountingFlags',
	'extDimensionTypes',
	'extDimensionAccountingFlags',
	'base',
	'leading',
	'displaced',
]);

const XML_ARRAY_TAGS = new Set([
	'Item',
	'v8:Type',
	'v8:TypeSet',
	'Flag',
	'ExtDimensionType',
	'CalculationType',
]);

const XML_ENTITY_RE = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;

/**
 * Проверяет, поддерживает ли указанный вид объекта метаданных предопределённые элементы.
 */
export function isPredefinedSupportedKind(kind: string): kind is PredefinedOwnerKind {
	return SUPPORTED_KINDS.has(kind as PredefinedOwnerKind);
}

/**
 * Определяет формат проекта (`edt` | `xml`) и пути к файлу описания объекта и файлу предопределённых данных.
 *
 * - Для EDT `.mdo`: `metaFilePath === dataFilePath === <Obj>.mdo`.
 * - Для Конфигуратора XML: `metaFilePath === <Obj>.xml`, `dataFilePath === <Dir>/<Obj>/Ext/Predefined.xml`.
 */
export function resolvePredefinedFileTarget(objectDescriptorPath: string): {
	format: 'edt' | 'xml';
	metaFilePath: string;
	dataFilePath: string;
} {
	const base = path.basename(objectDescriptorPath).toLowerCase();
	const ext = path.extname(objectDescriptorPath).toLowerCase();
	if (ext === '.mdo') {
		return {
			format: 'edt',
			metaFilePath: objectDescriptorPath,
			dataFilePath: objectDescriptorPath,
		};
	}
	if (base === 'predefined.xml' && path.basename(path.dirname(objectDescriptorPath)).toLowerCase() === 'ext') {
		const objDir = path.dirname(path.dirname(objectDescriptorPath));
		const objName = path.basename(objDir);
		const parentDir = path.dirname(objDir);
		return {
			format: 'xml',
			metaFilePath: path.join(parentDir, `${objName}.xml`),
			dataFilePath: objectDescriptorPath,
		};
	}
	const objName = ext ? path.basename(objectDescriptorPath, path.extname(objectDescriptorPath)) : path.basename(objectDescriptorPath);
	return {
		format: 'xml',
		metaFilePath: objectDescriptorPath,
		dataFilePath: path.join(path.dirname(objectDescriptorPath), objName, 'Ext', 'Predefined.xml'),
	};
}

function createXmlParser(arrayTags: ReadonlySet<string>): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: false,
		processEntities: false,
		isArray: (tagName) => arrayTags.has(tagName),
	});
}

function decodeXmlEntities(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text.replace(XML_ENTITY_RE, (full, entity: string) => {
		switch (entity) {
			case 'lt':
				return '<';
			case 'gt':
				return '>';
			case 'amp':
				return '&';
			case 'quot':
				return '"';
			case 'apos':
				return "'";
			default: {
				if (entity.startsWith('#x') || entity.startsWith('#X')) {
					const code = Number.parseInt(entity.slice(2), 16);
					return Number.isFinite(code) ? String.fromCodePoint(code) : full;
				}
				if (entity.startsWith('#')) {
					const code = Number.parseInt(entity.slice(1), 10);
					return Number.isFinite(code) ? String.fromCodePoint(code) : full;
				}
				return full;
			}
		}
	});
}

function escapeXmlText(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

function escapeXmlAttr(text: string): string {
	return escapeXmlText(text).replaceAll('"', '&quot;');
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asArray(value: unknown): unknown[] {
	if (Array.isArray(value)) {
		return value;
	}
	return value !== undefined && value !== null ? [value] : [];
}

function rawTextOf(node: unknown, trim = true): string {
	let raw = '';
	if (typeof node === 'string') {
		raw = node;
	} else if (typeof node === 'number' || typeof node === 'boolean') {
		raw = String(node);
	} else {
		const rec = asRecord(node);
		if (rec && '#text' in rec) {
			const txt = rec['#text'];
			raw = typeof txt === 'string' ? txt : String(txt ?? '');
		}
	}
	const decoded = decodeXmlEntities(raw);
	return trim ? decoded.trim() : decoded;
}

function parseBool(node: unknown, fallback = false): boolean {
	const txt = rawTextOf(node).toLowerCase();
	if (txt === 'true') {
		return true;
	}
	if (txt === 'false') {
		return false;
	}
	return fallback;
}

function parseIntOrUndefined(node: unknown): number | undefined {
	const txt = rawTextOf(node);
	if (!txt) {
		return undefined;
	}
	const n = Number.parseInt(txt, 10);
	return Number.isFinite(n) ? n : undefined;
}

function findRootByLocalName(parsed: Record<string, unknown>, expectedLocalName: string): Record<string, unknown> | undefined {
	for (const [key, value] of Object.entries(parsed)) {
		if (key.startsWith('?')) {
			continue;
		}
		const local = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
		if (local === expectedLocalName) {
			return asRecord(value);
		}
	}
	return undefined;
}

function extractFlagShortName(ref: string, marker: string): string {
	const trimmed = ref.trim();
	const dotMarker = `.${marker}.`;
	const idx = trimmed.indexOf(dotMarker);
	if (idx >= 0) {
		return trimmed.slice(idx + dotMarker.length);
	}
	const prefix = `${marker}.`;
	if (trimmed.startsWith(prefix)) {
		return trimmed.slice(prefix.length);
	}
	return trimmed;
}

function formatEdtFlagRef(objectName: string, marker: 'AccountingFlag' | 'ExtDimensionAccountingFlag', flagName: string): string {
	const trimmed = flagName.trim();
	if (trimmed.includes(`.${marker}.`)) {
		return trimmed;
	}
	const shortName = extractFlagShortName(trimmed, marker);
	return `ChartOfAccounts.${objectName}.${marker}.${shortName}`;
}

function formatXmlFlagRef(marker: 'AccountingFlag' | 'ExtDimensionAccountingFlag', flagName: string): string {
	const shortName = extractFlagShortName(flagName, marker);
	return `${marker}.${shortName}`;
}

function normalizeAccountType(raw: string): PredefinedAccountType {
	switch (raw.trim()) {
		case 'Passive':
			return 'Passive';
		case 'ActivePassive':
			return 'ActivePassive';
		case 'Active':
		default:
			return 'Active';
	}
}

function normalizeXmlTypeToEdt(rawType: string): string {
	const trimmed = rawType.trim();
	switch (trimmed) {
		case 'xs:string':
			return 'String';
		case 'xs:decimal':
			return 'Number';
		case 'xs:dateTime':
			return 'Date';
		case 'xs:boolean':
			return 'Boolean';
		case 'v8:UUID':
			return 'UUID';
		case 'v8:ValueStorage':
			return 'ValueStorage';
		case 'v8:Null':
			return 'Null';
		default:
			if (trimmed.startsWith('cfg:')) {
				return trimmed.slice(4);
			}
			if (trimmed.startsWith('v8:')) {
				return trimmed.slice(3);
			}
			return trimmed;
	}
}

const XML_PRIMITIVE_TYPES: Readonly<Record<string, { tag: 'v8:Type' | 'v8:TypeSet'; value: string }>> = {
	String: { tag: 'v8:Type', value: 'xs:string' },
	Number: { tag: 'v8:Type', value: 'xs:decimal' },
	Date: { tag: 'v8:Type', value: 'xs:dateTime' },
	Boolean: { tag: 'v8:Type', value: 'xs:boolean' },
	UUID: { tag: 'v8:Type', value: 'v8:UUID' },
	ValueStorage: { tag: 'v8:Type', value: 'v8:ValueStorage' },
	Null: { tag: 'v8:Type', value: 'v8:Null' },
};

function edtTypeToXmlElement(edtType: string): { tag: 'v8:Type' | 'v8:TypeSet'; value: string } {
	const trimmed = edtType.trim();
	const primitive = XML_PRIMITIVE_TYPES[trimmed];
	if (primitive) {
		return primitive;
	}
	if (trimmed.startsWith('xs:') || trimmed.startsWith('v8:') || trimmed.startsWith('cfg:')) {
		if (trimmed.startsWith('cfg:DefinedType.')) {
			return { tag: 'v8:TypeSet', value: trimmed };
		}
		return { tag: 'v8:Type', value: trimmed };
	}
	if (trimmed.startsWith('DefinedType.')) {
		return { tag: 'v8:TypeSet', value: `cfg:${trimmed}` };
	}
	if (trimmed.includes('.')) {
		return { tag: 'v8:Type', value: `cfg:${trimmed}` };
	}
	return { tag: 'v8:Type', value: `v8:${trimmed}` };
}

function extractEdtCode(codeNode: unknown): string {
	if (codeNode === undefined || codeNode === null) {
		return '';
	}
	const rec = asRecord(codeNode);
	if (rec) {
		if ('value' in rec) {
			return rawTextOf(rec.value, false);
		}
		return rawTextOf(rec, false);
	}
	return rawTextOf(codeNode, false);
}

function parseEdtPredefinedItemNode(
	node: Record<string, unknown>,
	kind: PredefinedOwnerKind
): PredefinedItemDto {
	const id = typeof node['@_id'] === 'string' ? node['@_id'].trim() : '';
	const name = rawTextOf(node.name);
	const description = rawTextOf(node.description);
	const code = extractEdtCode(node.code);

	const childrenRaw =
		kind === 'ChartOfAccounts'
			? asArray(node.childItems)
			: kind === 'Catalog' || kind === 'ChartOfCharacteristicTypes'
				? asArray(node.content)
				: [];

	const children = childrenRaw
		.map((entry) => asRecord(entry))
		.filter((entry): entry is Record<string, unknown> => Boolean(entry))
		.map((entry) => parseEdtPredefinedItemNode(entry, kind));

	const dto: PredefinedItemDto = {
		id,
		name,
		description,
		code,
		children,
	};

	if (kind === 'Catalog') {
		if ('isFolder' in node) {
			dto.isFolder = parseBool(node.isFolder);
		}
	} else if (kind === 'ChartOfCharacteristicTypes') {
		if ('isFolder' in node) {
			dto.isFolder = parseBool(node.isFolder);
		}
		const typeRec = asRecord(node.type);
		const typesList = typeRec
			? asArray(typeRec.types).map((t) => rawTextOf(t)).filter(Boolean)
			: [];
		if (typesList.length > 0) {
			dto.types = typesList;
		}
	} else if (kind === 'ChartOfAccounts') {
		dto.accountType = normalizeAccountType(rawTextOf(node.accountType));
		dto.offBalance = parseBool(node.offBalance, false);
		if ('order' in node) {
			dto.order = rawTextOf(node.order);
		}
		const flags = asArray(node.accountingFlags)
			.map((f) => extractFlagShortName(rawTextOf(f), 'AccountingFlag'))
			.filter(Boolean);
		if (flags.length > 0) {
			dto.accountingFlags = flags;
		}
		const extDims: PredefinedExtDimensionEntry[] = [];
		for (const rawDim of asArray(node.extDimensionTypes)) {
			const dimRec = asRecord(rawDim);
			if (!dimRec) {
				continue;
			}
			const dimName = rawTextOf(dimRec.characteristicType);
			if (!dimName) {
				continue;
			}
			const turnoversOnly =
				'turnover' in dimRec
					? parseBool(dimRec.turnover, false)
					: 'turnoversOnly' in dimRec
						? parseBool(dimRec.turnoversOnly, false)
						: undefined;
			const dimFlags = asArray(dimRec.extDimensionAccountingFlags)
				.map((f) => extractFlagShortName(rawTextOf(f), 'ExtDimensionAccountingFlag'))
				.filter(Boolean);
			extDims.push({
				name: dimName,
				...(turnoversOnly !== undefined ? { turnoversOnly } : {}),
				...(dimFlags.length > 0 ? { accountingFlags: dimFlags } : {}),
			});
		}
		if (extDims.length > 0) {
			dto.extDimensionTypes = extDims;
		}
	} else if (kind === 'ChartOfCalculationTypes') {
		if ('actionPeriodIsBase' in node) {
			dto.actionPeriodIsBase = parseBool(node.actionPeriodIsBase, false);
		}
		const base = asArray(node.base).map((v) => rawTextOf(v)).filter(Boolean);
		const leading = asArray(node.leading).map((v) => rawTextOf(v)).filter(Boolean);
		const displaced = asArray(node.displaced).map((v) => rawTextOf(v)).filter(Boolean);
		if (base.length > 0) {
			dto.base = base;
		}
		if (leading.length > 0) {
			dto.leading = leading;
		}
		if (displaced.length > 0) {
			dto.displaced = displaced;
		}
	}

	return dto;
}

function collectEdtNamedChildren(node: Record<string, unknown>, fieldName: string): string[] {
	const result: string[] = [];
	for (const entry of asArray(node[fieldName])) {
		const rec = asRecord(entry);
		const name = rec ? rawTextOf(rec.name) : rawTextOf(entry);
		if (name) {
			result.push(name);
		}
	}
	return result;
}

/**
 * Разбирает файл `.mdo` формата 1C:EDT и извлекает метаданные объекта-владельца
 * и дерево предопределённых элементов из блока `<predefined>`.
 */
export function parseEdtMdoPredefined(
	mdoXmlText: string,
	kind: PredefinedOwnerKind,
	objectName: string
): PredefinedDocument {
	const parser = createXmlParser(EDT_ARRAY_TAGS);
	const parsed = parser.parse(mdoXmlText.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const root = findRootByLocalName(parsed, kind) ?? {};

	const parsedName = rawTextOf(root.name) || objectName;
	const codeLength = parseIntOrUndefined(root.codeLength) ?? 0;
	const rawCodeType = rawTextOf(root.codeType);
	const codeType: 'String' | 'Number' = rawCodeType === 'Number' ? 'Number' : 'String';
	const rawAllowed = rawTextOf(root.codeAllowedLength);
	const codeAllowedLength: 'Variable' | 'Fixed' =
		kind === 'ChartOfAccounts'
			? rawAllowed === 'Variable'
				? 'Variable'
				: 'Fixed'
			: rawAllowed === 'Fixed'
				? 'Fixed'
				: 'Variable';
	const descriptionLength = parseIntOrUndefined(root.descriptionLength) ?? 0;
	const checkUnique = parseBool(root.checkUnique, false);
	const hierarchical = kind === 'ChartOfAccounts' ? true : parseBool(root.hierarchical, false);

	let hierarchyType: 'HierarchyFoldersAndItems' | 'HierarchyOfItems' | undefined;
	if (kind === 'ChartOfAccounts') {
		hierarchyType = 'HierarchyOfItems';
	} else if (kind === 'ChartOfCharacteristicTypes') {
		hierarchyType = 'HierarchyFoldersAndItems';
	} else if (kind === 'Catalog') {
		const rawHierarchyType = rawTextOf(root.hierarchyType);
		if (rawHierarchyType === 'HierarchyOfItems') {
			hierarchyType = 'HierarchyOfItems';
		} else if (rawHierarchyType === 'HierarchyFoldersAndItems' || hierarchical) {
			hierarchyType = 'HierarchyFoldersAndItems';
		}
	}

	const limitLevelCount = 'limitLevelCount' in root ? parseBool(root.limitLevelCount, false) : undefined;
	const levelCount = parseIntOrUndefined(root.levelCount);
	const maxExtDimensionCount = parseIntOrUndefined(root.maxExtDimensionCount);
	const availableAccountingFlags =
		kind === 'ChartOfAccounts' ? collectEdtNamedChildren(root, 'accountingFlags') : undefined;
	const availableExtDimensionAccountingFlags =
		kind === 'ChartOfAccounts' ? collectEdtNamedChildren(root, 'extDimensionAccountingFlags') : undefined;

	const meta: PredefinedOwnerMeta = {
		kind,
		objectName: parsedName,
		format: 'edt',
		codeLength,
		codeType,
		codeAllowedLength,
		descriptionLength,
		checkUnique,
		hierarchical,
		...(hierarchyType ? { hierarchyType } : {}),
		...(limitLevelCount !== undefined ? { limitLevelCount } : {}),
		...(levelCount !== undefined ? { levelCount } : {}),
		...(maxExtDimensionCount !== undefined ? { maxExtDimensionCount } : {}),
		...(availableAccountingFlags && availableAccountingFlags.length > 0 ? { availableAccountingFlags } : {}),
		...(availableExtDimensionAccountingFlags && availableExtDimensionAccountingFlags.length > 0
			? { availableExtDimensionAccountingFlags }
			: {}),
	};

	const predefinedRec = asRecord(root.predefined);
	const rawItems = predefinedRec ? asArray(predefinedRec.items) : [];
	const items = rawItems
		.map((entry) => asRecord(entry))
		.filter((entry): entry is Record<string, unknown> => Boolean(entry))
		.map((entry) => parseEdtPredefinedItemNode(entry, kind));

	return { meta, items };
}

/**
 * Извлекает метаданные объекта-владельца из XML-описания Конфигуратора (`<Obj>.xml`).
 */
export function parseConfiguratorObjectMeta(
	objectXmlText: string,
	kind: PredefinedOwnerKind,
	objectName: string
): PredefinedOwnerMeta {
	const parser = createXmlParser(new Set(['AccountingFlag', 'ExtDimensionAccountingFlag']));
	const parsed = parser.parse(objectXmlText.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const metaObj = findRootByLocalName(parsed, 'MetaDataObject') ?? parsed;
	const objNode = findRootByLocalName(metaObj, kind) ?? {};
	const props = asRecord(objNode.Properties) ?? {};
	const childObjects = asRecord(objNode.ChildObjects) ?? {};

	const parsedName = rawTextOf(props.Name) || objectName;
	const codeLength = parseIntOrUndefined(props.CodeLength) ?? 0;
	const codeType: 'String' | 'Number' = rawTextOf(props.CodeType) === 'Number' ? 'Number' : 'String';
	const rawAllowed = rawTextOf(props.CodeAllowedLength);
	const codeAllowedLength: 'Variable' | 'Fixed' =
		kind === 'ChartOfAccounts'
			? rawAllowed === 'Variable'
				? 'Variable'
				: 'Fixed'
			: rawAllowed === 'Fixed'
				? 'Fixed'
				: 'Variable';
	const descriptionLength = parseIntOrUndefined(props.DescriptionLength) ?? 0;
	const checkUnique = parseBool(props.CheckUnique, false);
	const hierarchical = kind === 'ChartOfAccounts' ? true : parseBool(props.Hierarchical, false);

	let hierarchyType: 'HierarchyFoldersAndItems' | 'HierarchyOfItems' | undefined;
	if (kind === 'ChartOfAccounts') {
		hierarchyType = 'HierarchyOfItems';
	} else if (kind === 'ChartOfCharacteristicTypes') {
		hierarchyType = 'HierarchyFoldersAndItems';
	} else if (kind === 'Catalog') {
		const rawHierarchyType = rawTextOf(props.HierarchyType);
		if (rawHierarchyType === 'HierarchyOfItems') {
			hierarchyType = 'HierarchyOfItems';
		} else if (rawHierarchyType === 'HierarchyFoldersAndItems' || hierarchical) {
			hierarchyType = 'HierarchyFoldersAndItems';
		}
	}

	const limitLevelCount = 'LimitLevelCount' in props ? parseBool(props.LimitLevelCount, false) : undefined;
	const levelCount = parseIntOrUndefined(props.LevelCount);
	const maxExtDimensionCount = parseIntOrUndefined(props.MaxExtDimensionCount);

	const readChildNames = (tagName: string): string[] =>
		asArray(childObjects[tagName])
			.map((entry) => {
				const rec = asRecord(entry);
				const entryProps = rec ? asRecord(rec.Properties) : undefined;
				return entryProps ? rawTextOf(entryProps.Name) : '';
			})
			.filter(Boolean);

	const availableAccountingFlags =
		kind === 'ChartOfAccounts' ? readChildNames('AccountingFlag') : undefined;
	const availableExtDimensionAccountingFlags =
		kind === 'ChartOfAccounts' ? readChildNames('ExtDimensionAccountingFlag') : undefined;

	return {
		kind,
		objectName: parsedName,
		format: 'xml',
		codeLength,
		codeType,
		codeAllowedLength,
		descriptionLength,
		checkUnique,
		hierarchical,
		...(hierarchyType ? { hierarchyType } : {}),
		...(limitLevelCount !== undefined ? { limitLevelCount } : {}),
		...(levelCount !== undefined ? { levelCount } : {}),
		...(maxExtDimensionCount !== undefined ? { maxExtDimensionCount } : {}),
		...(availableAccountingFlags && availableAccountingFlags.length > 0 ? { availableAccountingFlags } : {}),
		...(availableExtDimensionAccountingFlags && availableExtDimensionAccountingFlags.length > 0
			? { availableExtDimensionAccountingFlags }
			: {}),
	};
}

function serializeEdtPredefinedItemLines(
	item: PredefinedItemDto,
	tagName: 'items' | 'content' | 'childItems',
	indentUnit: string,
	level: number,
	meta: PredefinedOwnerMeta
): string[] {
	const indent = indentUnit.repeat(level);
	const innerIndent = indentUnit.repeat(level + 1);
	const lines: string[] = [];
	lines.push(`${indent}<${tagName} id="${escapeXmlAttr(item.id)}">`);
	lines.push(`${innerIndent}<name>${escapeXmlText(item.name)}</name>`);
	if (item.description !== '') {
		lines.push(`${innerIndent}<description>${escapeXmlText(item.description)}</description>`);
	}

	if (item.code !== '') {
		if (meta.kind === 'Catalog' || meta.kind === 'ChartOfCalculationTypes') {
			const codeTypeAttr = meta.codeType === 'Number' ? 'core:NumberValue' : 'core:StringValue';
			lines.push(`${innerIndent}<code xsi:type="${codeTypeAttr}">`);
			lines.push(`${indentUnit.repeat(level + 2)}<value>${escapeXmlText(item.code)}</value>`);
			lines.push(`${innerIndent}</code>`);
		} else {
			lines.push(`${innerIndent}<code>${escapeXmlText(item.code)}</code>`);
		}
	}

	if (meta.kind === 'Catalog') {
		if (item.isFolder) {
			lines.push(`${innerIndent}<isFolder>true</isFolder>`);
		}
		for (const child of item.children) {
			lines.push(...serializeEdtPredefinedItemLines(child, 'content', indentUnit, level + 1, meta));
		}
	} else if (meta.kind === 'ChartOfCharacteristicTypes') {
		if (item.types && item.types.length > 0) {
			lines.push(`${innerIndent}<type>`);
			for (const typeName of item.types) {
				if (typeName.trim()) {
					lines.push(`${indentUnit.repeat(level + 2)}<types>${escapeXmlText(typeName.trim())}</types>`);
				}
			}
			lines.push(`${innerIndent}</type>`);
		}
		if (item.isFolder) {
			lines.push(`${innerIndent}<isFolder>true</isFolder>`);
		}
		for (const child of item.children) {
			lines.push(...serializeEdtPredefinedItemLines(child, 'content', indentUnit, level + 1, meta));
		}
	} else if (meta.kind === 'ChartOfAccounts') {
		if (item.accountType) {
			lines.push(`${innerIndent}<accountType>${escapeXmlText(item.accountType)}</accountType>`);
		}
		if (item.offBalance) {
			lines.push(`${innerIndent}<offBalance>true</offBalance>`);
		}
		if (item.order !== undefined && item.order !== '') {
			lines.push(`${innerIndent}<order>${escapeXmlText(item.order)}</order>`);
		}
		if (item.accountingFlags) {
			for (const flag of item.accountingFlags) {
				if (flag.trim()) {
					lines.push(
						`${innerIndent}<accountingFlags>${escapeXmlText(formatEdtFlagRef(meta.objectName, 'AccountingFlag', flag))}</accountingFlags>`
					);
				}
			}
		}
		if (item.extDimensionTypes) {
			for (const dim of item.extDimensionTypes) {
				if (!dim.name.trim()) {
					continue;
				}
				const dimIndent = indentUnit.repeat(level + 2);
				lines.push(`${innerIndent}<extDimensionTypes>`);
				lines.push(`${dimIndent}<characteristicType>${escapeXmlText(dim.name.trim())}</characteristicType>`);
				if (dim.turnoversOnly) {
					lines.push(`${dimIndent}<turnover>true</turnover>`);
				}
				if (dim.accountingFlags) {
					for (const flag of dim.accountingFlags) {
						if (flag.trim()) {
							lines.push(
								`${dimIndent}<extDimensionAccountingFlags>${escapeXmlText(formatEdtFlagRef(meta.objectName, 'ExtDimensionAccountingFlag', flag))}</extDimensionAccountingFlags>`
							);
						}
					}
				}
				lines.push(`${innerIndent}</extDimensionTypes>`);
			}
		}
		for (const child of item.children) {
			lines.push(...serializeEdtPredefinedItemLines(child, 'childItems', indentUnit, level + 1, meta));
		}
	} else if (meta.kind === 'ChartOfCalculationTypes') {
		if (item.actionPeriodIsBase) {
			lines.push(`${innerIndent}<actionPeriodIsBase>true</actionPeriodIsBase>`);
		}
		for (const ref of item.base ?? []) {
			if (ref.trim()) {
				lines.push(`${innerIndent}<base>${escapeXmlText(ref.trim())}</base>`);
			}
		}
		for (const ref of item.leading ?? []) {
			if (ref.trim()) {
				lines.push(`${innerIndent}<leading>${escapeXmlText(ref.trim())}</leading>`);
			}
		}
		for (const ref of item.displaced ?? []) {
			if (ref.trim()) {
				lines.push(`${innerIndent}<displaced>${escapeXmlText(ref.trim())}</displaced>`);
			}
		}
	}

	lines.push(`${indent}</${tagName}>`);
	return lines;
}

function serializeEdtPredefinedBlock(
	items: readonly PredefinedItemDto[],
	meta: PredefinedOwnerMeta,
	indentUnit: string,
	nl: string
): string {
	const lines: string[] = [`${indentUnit}<predefined>`];
	for (const item of items) {
		lines.push(...serializeEdtPredefinedItemLines(item, 'items', indentUnit, 2, meta));
	}
	lines.push(`${indentUnit}</predefined>`);
	return lines.join(nl);
}

/** Теги верхнего уровня `.mdo`, которые по схеме EDT идут после `<predefined>`. */
const MDO_TAGS_AFTER_PREDEFINED: readonly string[] = [
	'predefinedDataUpdate',
	'editType',
	'quickChoice',
	'choiceMode',
	'choiceHistoryOnInput',
	'defaultObjectForm',
	'defaultFolderForm',
	'defaultListForm',
	'defaultChoiceForm',
	'defaultFolderChoiceForm',
	'auxiliaryObjectForm',
	'auxiliaryFolderForm',
	'auxiliaryListForm',
	'auxiliaryChoiceForm',
	'auxiliaryFolderChoiceForm',
	'autoOrderByCode',
	'orderLength',
	'dependenceOnCalculationTypes',
	'baseCalculationTypes',
	'actionPeriodUse',
	'standardTabularSections',
	'updateDataHistoryImmediatelyAfterWrite',
	'executeAfterWriteDataHistoryVersionProcessing',
	'attributes',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'tabularSections',
	'forms',
	'templates',
	'commands',
];

function detectLineEnding(text: string): string {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectRootChildIndent(text: string): string {
	const match = /\r?\n([ \t]+)<(?:producedTypes|name|synonym|defaultPresentation|predefined|editType|attributes)\b/.exec(
		text
	);
	return match?.[1] ?? '  ';
}

function findTopLevelPredefinedSpan(
	text: string,
	rootIndent: string
): { start: number; end: number; hasTrailingNewline: boolean } | undefined {
	const escapedIndent = rootIndent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const startRe = new RegExp(`(^|\\r?\\n)(${escapedIndent}<predefined(?:\\s[^>]*)?(?:/>|>))`);
	const match = startRe.exec(text);
	if (!match || match.index === undefined) {
		return undefined;
	}
	const blockStart = match.index + match[1].length;
	const openToken = match[2];
	if (openToken.endsWith('/>')) {
		const afterSelf = blockStart + openToken.length;
		const nlMatch = /^\r?\n/.exec(text.slice(afterSelf));
		return {
			start: blockStart,
			end: afterSelf + (nlMatch ? nlMatch[0].length : 0),
			hasTrailingNewline: Boolean(nlMatch),
		};
	}

	const closeRe = new RegExp(`(^|\\r?\\n)${escapedIndent}</predefined>`);
	const rest = text.slice(blockStart + openToken.length);
	const closeMatch = closeRe.exec(rest);
	if (!closeMatch || closeMatch.index === undefined) {
		return undefined;
	}
	const closeEnd = blockStart + openToken.length + closeMatch.index + closeMatch[0].length;
	const nlMatch = /^\r?\n/.exec(text.slice(closeEnd));
	return {
		start: blockStart,
		end: closeEnd + (nlMatch ? nlMatch[0].length : 0),
		hasTrailingNewline: Boolean(nlMatch),
	};
}

function findInsertOffsetInMdo(text: string, rootIndent: string): number {
	const escapedIndent = rootIndent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	for (const tag of MDO_TAGS_AFTER_PREDEFINED) {
		const tagRe = new RegExp(`(^|\\r?\\n)(${escapedIndent}<${tag}(?:\\s|>|/>))`);
		const m = tagRe.exec(text);
		if (m && m.index !== undefined) {
			return m.index + m[1].length;
		}
	}
	const closingRootRe = /(^|\r?\n)([ \t]*<\/mdclass:[A-Za-z0-9_]+>)/;
	const closeMatch = closingRootRe.exec(text);
	if (closeMatch && closeMatch.index !== undefined) {
		return closeMatch.index + closeMatch[1].length;
	}
	return text.length;
}

/**
 * Точечно обновляет, вставляет или удаляет только блок `<predefined>...</predefined>`
 * внутри исходного `.mdo`, сохраняя нетронутыми все остальные теги, отступы и переводы строк.
 *
 * Если `items.length === 0`, существующий блок `<predefined>` удаляется.
 */
export function updateEdtMdoPredefined(
	originalMdoXmlText: string,
	items: readonly PredefinedItemDto[],
	meta: PredefinedOwnerMeta
): string {
	const nl = detectLineEnding(originalMdoXmlText);
	const indentUnit = detectRootChildIndent(originalMdoXmlText);
	const existingSpan = findTopLevelPredefinedSpan(originalMdoXmlText, indentUnit);

	if (items.length === 0) {
		if (!existingSpan) {
			return originalMdoXmlText;
		}
		return (
			originalMdoXmlText.slice(0, existingSpan.start) +
			originalMdoXmlText.slice(existingSpan.end)
		);
	}

	const block = serializeEdtPredefinedBlock(items, meta, indentUnit, nl);
	if (existingSpan) {
		const replacement = existingSpan.hasTrailingNewline ? `${block}${nl}` : block;
		return (
			originalMdoXmlText.slice(0, existingSpan.start) +
			replacement +
			originalMdoXmlText.slice(existingSpan.end)
		);
	}

	const insertAt = findInsertOffsetInMdo(originalMdoXmlText, indentUnit);
	const prefix = originalMdoXmlText.slice(0, insertAt);
	const suffix = originalMdoXmlText.slice(insertAt);
	const needsLeadingNl = prefix.length > 0 && !prefix.endsWith('\n') && !prefix.endsWith('\r');
	const needsTrailingNl = suffix.length > 0;
	return (
		prefix +
		(needsLeadingNl ? nl : '') +
		block +
		(needsTrailingNl ? nl : '') +
		suffix
	);
}

function parseXmlPredefinedItemNode(
	node: Record<string, unknown>,
	kind: PredefinedOwnerKind
): PredefinedItemDto {
	const id = typeof node['@_id'] === 'string' ? node['@_id'].trim() : '';
	const name = rawTextOf(node.Name);
	const description = rawTextOf(node.Description);
	const code = rawTextOf(node.Code, false);

	const childItemsRec = asRecord(node.ChildItems);
	const children = childItemsRec
		? asArray(childItemsRec.Item)
				.map((entry) => asRecord(entry))
				.filter((entry): entry is Record<string, unknown> => Boolean(entry))
				.map((entry) => parseXmlPredefinedItemNode(entry, kind))
		: [];

	const dto: PredefinedItemDto = {
		id,
		name,
		description,
		code,
		children,
	};

	if (kind === 'Catalog') {
		if ('IsFolder' in node) {
			dto.isFolder = parseBool(node.IsFolder);
		}
	} else if (kind === 'ChartOfCharacteristicTypes') {
		if ('IsFolder' in node) {
			dto.isFolder = parseBool(node.IsFolder);
		}
		const typeRec = asRecord(node.Type);
		if (typeRec) {
			const rawTypes = [
				...asArray(typeRec['v8:Type']),
				...asArray(typeRec.Type),
				...asArray(typeRec['v8:TypeSet']),
				...asArray(typeRec.TypeSet),
			];
			const types = rawTypes.map((t) => normalizeXmlTypeToEdt(rawTextOf(t))).filter(Boolean);
			if (types.length > 0) {
				dto.types = types;
			}
		}
	} else if (kind === 'ChartOfAccounts') {
		dto.accountType = normalizeAccountType(rawTextOf(node.AccountType));
		dto.offBalance = parseBool(node.OffBalance, false);
		if ('Order' in node) {
			dto.order = rawTextOf(node.Order);
		}
		const flagsRec = asRecord(node.AccountingFlags);
		if (flagsRec) {
			const enabledFlags: string[] = [];
			for (const rawFlag of asArray(flagsRec.Flag)) {
				const flagRec = asRecord(rawFlag);
				const ref = flagRec && typeof flagRec['@_ref'] === 'string' ? flagRec['@_ref'] : '';
				if (ref && parseBool(rawFlag, false)) {
					enabledFlags.push(extractFlagShortName(ref, 'AccountingFlag'));
				}
			}
			if (enabledFlags.length > 0) {
				dto.accountingFlags = enabledFlags;
			}
		}
		const dimsRec = asRecord(node.ExtDimensionTypes);
		if (dimsRec) {
			const extDims: PredefinedExtDimensionEntry[] = [];
			for (const rawDim of asArray(dimsRec.ExtDimensionType)) {
				const dimRec = asRecord(rawDim);
				if (!dimRec) {
					continue;
				}
				const dimName = typeof dimRec['@_name'] === 'string' ? dimRec['@_name'].trim() : '';
				if (!dimName) {
					continue;
				}
				const turnoversOnly = 'Turnover' in dimRec ? parseBool(dimRec.Turnover, false) : undefined;
				const dimFlagsRec = asRecord(dimRec.AccountingFlags);
				const dimFlags: string[] = [];
				if (dimFlagsRec) {
					for (const rawFlag of asArray(dimFlagsRec.Flag)) {
						const flagRec = asRecord(rawFlag);
						const ref = flagRec && typeof flagRec['@_ref'] === 'string' ? flagRec['@_ref'] : '';
						if (ref && parseBool(rawFlag, false)) {
							dimFlags.push(extractFlagShortName(ref, 'ExtDimensionAccountingFlag'));
						}
					}
				}
				extDims.push({
					name: dimName,
					...(turnoversOnly !== undefined ? { turnoversOnly } : {}),
					...(dimFlags.length > 0 ? { accountingFlags: dimFlags } : {}),
				});
			}
			if (extDims.length > 0) {
				dto.extDimensionTypes = extDims;
			}
		}
	} else if (kind === 'ChartOfCalculationTypes') {
		if ('ActionPeriodIsBase' in node) {
			dto.actionPeriodIsBase = parseBool(node.ActionPeriodIsBase, false);
		}
		const readCalcRefs = (containerNode: unknown): string[] => {
			const rec = asRecord(containerNode);
			if (!rec) {
				return [];
			}
			return asArray(rec.CalculationType).map((v) => rawTextOf(v)).filter(Boolean);
		};
		const base = readCalcRefs(node.Base);
		const leading = readCalcRefs(node.Leading);
		const displaced = readCalcRefs(node.Displaced);
		if (base.length > 0) {
			dto.base = base;
		}
		if (leading.length > 0) {
			dto.leading = leading;
		}
		if (displaced.length > 0) {
			dto.displaced = displaced;
		}
	}

	return dto;
}

/**
 * Разбирает содержимое файла `Ext/Predefined.xml` формата Конфигуратора 1С.
 */
export function parseConfiguratorPredefinedXml(
	predefinedXmlText: string,
	meta: PredefinedOwnerMeta
): PredefinedItemDto[] {
	if (!predefinedXmlText.trim()) {
		return [];
	}
	const parser = createXmlParser(XML_ARRAY_TAGS);
	const parsed = parser.parse(predefinedXmlText.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const root = findRootByLocalName(parsed, 'PredefinedData');
	if (!root) {
		return [];
	}
	if (typeof root['@_version'] === 'string' && root['@_version'].trim()) {
		meta.xmlVersion = root['@_version'].trim();
	}
	return asArray(root.Item)
		.map((entry) => asRecord(entry))
		.filter((entry): entry is Record<string, unknown> => Boolean(entry))
		.map((entry) => parseXmlPredefinedItemNode(entry, meta.kind));
}

function getConfiguratorXsiType(kind: PredefinedOwnerKind): string {
	switch (kind) {
		case 'Catalog':
			return 'CatalogPredefinedItems';
		case 'ChartOfAccounts':
			return 'ChartOfAccountsPredefinedItems';
		case 'ChartOfCharacteristicTypes':
			return 'PlanOfCharacteristicKindPredefinedItems';
		case 'ChartOfCalculationTypes':
			return 'CalculationTypePredefinedItems';
	}
}

function serializeXmlPredefinedItemLines(
	item: PredefinedItemDto,
	level: number,
	meta: PredefinedOwnerMeta
): string[] {
	const indent = '\t'.repeat(level);
	const innerIndent = '\t'.repeat(level + 1);
	const lines: string[] = [];
	lines.push(`${indent}<Item id="${escapeXmlAttr(item.id)}">`);
	lines.push(`${innerIndent}<Name>${escapeXmlText(item.name)}</Name>`);

	if (item.code !== '') {
		if (meta.codeType === 'Number') {
			lines.push(`${innerIndent}<Code xsi:type="xs:decimal">${escapeXmlText(item.code)}</Code>`);
		} else {
			lines.push(`${innerIndent}<Code>${escapeXmlText(item.code)}</Code>`);
		}
	} else {
		lines.push(`${innerIndent}<Code/>`);
	}

	lines.push(`${innerIndent}<Description>${escapeXmlText(item.description)}</Description>`);

	if (meta.kind === 'Catalog') {
		lines.push(`${innerIndent}<IsFolder>${item.isFolder ? 'true' : 'false'}</IsFolder>`);
		if (item.children.length > 0) {
			lines.push(`${innerIndent}<ChildItems>`);
			for (const child of item.children) {
				lines.push(...serializeXmlPredefinedItemLines(child, level + 2, meta));
			}
			lines.push(`${innerIndent}</ChildItems>`);
		}
	} else if (meta.kind === 'ChartOfCharacteristicTypes') {
		if (item.types && item.types.length > 0) {
			lines.push(`${innerIndent}<Type>`);
			for (const typeName of item.types) {
				if (!typeName.trim()) {
					continue;
				}
				const mapped = edtTypeToXmlElement(typeName);
				lines.push(`${'\t'.repeat(level + 2)}<${mapped.tag}>${escapeXmlText(mapped.value)}</${mapped.tag}>`);
			}
			lines.push(`${innerIndent}</Type>`);
		} else {
			lines.push(`${innerIndent}<Type/>`);
		}
		lines.push(`${innerIndent}<IsFolder>${item.isFolder ? 'true' : 'false'}</IsFolder>`);
		if (item.children.length > 0) {
			lines.push(`${innerIndent}<ChildItems>`);
			for (const child of item.children) {
				lines.push(...serializeXmlPredefinedItemLines(child, level + 2, meta));
			}
			lines.push(`${innerIndent}</ChildItems>`);
		}
	} else if (meta.kind === 'ChartOfAccounts') {
		lines.push(`${innerIndent}<AccountType>${escapeXmlText(item.accountType ?? 'Active')}</AccountType>`);
		lines.push(`${innerIndent}<OffBalance>${item.offBalance ? 'true' : 'false'}</OffBalance>`);
		if (item.order !== undefined && item.order !== '') {
			lines.push(`${innerIndent}<Order>${escapeXmlText(item.order)}</Order>`);
		} else {
			lines.push(`${innerIndent}<Order/>`);
		}

		const enabledSet = new Set((item.accountingFlags ?? []).map((f) => extractFlagShortName(f, 'AccountingFlag')));
		const allFlags = meta.availableAccountingFlags && meta.availableAccountingFlags.length > 0
			? meta.availableAccountingFlags
			: Array.from(enabledSet);
		if (allFlags.length === 0) {
			lines.push(`${innerIndent}<AccountingFlags/>`);
		} else {
			lines.push(`${innerIndent}<AccountingFlags>`);
			for (const flag of allFlags) {
				const shortName = extractFlagShortName(flag, 'AccountingFlag');
				const enabled = enabledSet.has(shortName);
				lines.push(
					`${'\t'.repeat(level + 2)}<Flag ref="${escapeXmlAttr(formatXmlFlagRef('AccountingFlag', shortName))}">${enabled ? 'true' : 'false'}</Flag>`
				);
			}
			lines.push(`${innerIndent}</AccountingFlags>`);
		}

		const dims = (item.extDimensionTypes ?? []).filter((d) => d.name.trim());
		if (dims.length === 0) {
			lines.push(`${innerIndent}<ExtDimensionTypes/>`);
		} else {
			lines.push(`${innerIndent}<ExtDimensionTypes>`);
			for (const dim of dims) {
				const dimIndent = '\t'.repeat(level + 2);
				const dimInner = '\t'.repeat(level + 3);
				lines.push(`${dimIndent}<ExtDimensionType name="${escapeXmlAttr(dim.name.trim())}">`);
				lines.push(`${dimInner}<Turnover>${dim.turnoversOnly ? 'true' : 'false'}</Turnover>`);
				const dimEnabledSet = new Set(
					(dim.accountingFlags ?? []).map((f) => extractFlagShortName(f, 'ExtDimensionAccountingFlag'))
				);
				const allDimFlags =
					meta.availableExtDimensionAccountingFlags && meta.availableExtDimensionAccountingFlags.length > 0
						? meta.availableExtDimensionAccountingFlags
						: Array.from(dimEnabledSet);
				if (allDimFlags.length === 0) {
					lines.push(`${dimInner}<AccountingFlags/>`);
				} else {
					lines.push(`${dimInner}<AccountingFlags>`);
					for (const flag of allDimFlags) {
						const shortName = extractFlagShortName(flag, 'ExtDimensionAccountingFlag');
						const enabled = dimEnabledSet.has(shortName);
						lines.push(
							`${'\t'.repeat(level + 4)}<Flag ref="${escapeXmlAttr(formatXmlFlagRef('ExtDimensionAccountingFlag', shortName))}">${enabled ? 'true' : 'false'}</Flag>`
						);
					}
					lines.push(`${dimInner}</AccountingFlags>`);
				}
				lines.push(`${dimIndent}</ExtDimensionType>`);
			}
			lines.push(`${innerIndent}</ExtDimensionTypes>`);
		}

		if (item.children.length > 0) {
			lines.push(`${innerIndent}<ChildItems>`);
			for (const child of item.children) {
				lines.push(...serializeXmlPredefinedItemLines(child, level + 2, meta));
			}
			lines.push(`${innerIndent}</ChildItems>`);
		}
	} else if (meta.kind === 'ChartOfCalculationTypes') {
		lines.push(`${innerIndent}<ActionPeriodIsBase>${item.actionPeriodIsBase ? 'true' : 'false'}</ActionPeriodIsBase>`);
		const serializeCalcList = (tag: 'Base' | 'Leading' | 'Displaced', refs: readonly string[] | undefined): void => {
			const clean = (refs ?? []).map((r) => r.trim()).filter(Boolean);
			if (clean.length === 0) {
				return;
			}
			lines.push(`${innerIndent}<${tag}>`);
			for (const ref of clean) {
				lines.push(`${'\t'.repeat(level + 2)}<CalculationType>${escapeXmlText(ref)}</CalculationType>`);
			}
			lines.push(`${innerIndent}</${tag}>`);
		};
		serializeCalcList('Base', item.base);
		serializeCalcList('Leading', item.leading);
		serializeCalcList('Displaced', item.displaced);
	}

	lines.push(`${indent}</Item>`);
	return lines;
}

/**
 * Сериализует дерево предопределённых элементов в формат `Ext/Predefined.xml` Конфигуратора 1С.
 */
export function serializeConfiguratorPredefinedXml(
	items: readonly PredefinedItemDto[],
	meta: PredefinedOwnerMeta
): string {
	const versionAttr = meta.xmlVersion?.trim() ? ` version="${escapeXmlAttr(meta.xmlVersion.trim())}"` : '';
	const xsiType = getConfiguratorXsiType(meta.kind);
	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<PredefinedData xmlns="http://v8.1c.ru/8.3/xcf/predef" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="${xsiType}"${versionAttr}>`,
	];

	for (const item of items) {
		lines.push(...serializeXmlPredefinedItemLines(item, 1, meta));
	}

	lines.push('</PredefinedData>');
	return `${lines.join('\n')}\n`;
}

/**
 * Проверяет дерево предопределённых элементов по правилам 1С и ограничениям объекта метаданных.
 */
export function validatePredefinedDocument(
	items: readonly PredefinedItemDto[],
	meta: PredefinedOwnerMeta
): PredefinedValidationIssue[] {
	const issues: PredefinedValidationIssue[] = [];
	const seenNames = new Map<string, string>();
	const seenCodes = new Map<string, string>();

	const supportsFolders =
		meta.hierarchical &&
		(meta.kind === 'Catalog' || meta.kind === 'ChartOfCharacteristicTypes') &&
		meta.hierarchyType !== 'HierarchyOfItems';

	const visit = (list: readonly PredefinedItemDto[], level: number): void => {
		for (const item of list) {
			const trimmedName = item.name.trim();
			if (!trimmedName) {
				issues.push({
					itemId: item.id,
					itemName: item.name,
					field: 'name',
					message: 'Имя предопределённого элемента не может быть пустым.',
					severity: 'error',
				});
			} else {
				if (!IDENTIFIER_1C_RE.test(trimmedName)) {
					issues.push({
						itemId: item.id,
						itemName: trimmedName,
						field: 'name',
						message: `Имя «${trimmedName}» не является допустимым идентификатором 1С.`,
						severity: 'error',
					});
				}
				const nameKey = trimmedName.toLowerCase();
				const firstOwner = seenNames.get(nameKey);
				if (firstOwner !== undefined) {
					issues.push({
						itemId: item.id,
						itemName: trimmedName,
						field: 'name',
						message: `Дублирующееся имя предопределённого элемента: «${trimmedName}» (совпадает без учёта регистра с «${firstOwner}»).`,
						severity: 'error',
					});
				} else {
					seenNames.set(nameKey, trimmedName);
				}
			}

			if (meta.descriptionLength > 0 && item.description.length > meta.descriptionLength) {
				issues.push({
					itemId: item.id,
					itemName: trimmedName || item.id,
					field: 'description',
					message: `Длина наименования (${item.description.length}) превышает допустимую (${meta.descriptionLength}).`,
					severity: 'error',
				});
			}

			const code = item.code ?? '';
			if (meta.codeLength > 0 && code.length > meta.codeLength) {
				issues.push({
					itemId: item.id,
					itemName: trimmedName || item.id,
					field: 'code',
					message: `Длина кода (${code.length}) превышает допустимую (${meta.codeLength}).`,
					severity: 'error',
				});
			}

			if (meta.codeType === 'Number' && code.length > 0 && !/^\d+$/.test(code)) {
				issues.push({
					itemId: item.id,
					itemName: trimmedName || item.id,
					field: 'code',
					message: `Код «${code}» должен содержать только цифры (тип кода — Число).`,
					severity: 'error',
				});
			}

			if (meta.checkUnique && code.trim().length > 0) {
				const codeKey = meta.codeType === 'Number' ? String(Number.parseInt(code, 10)) : code.trim();
				const prev = seenCodes.get(codeKey);
				if (prev !== undefined) {
					issues.push({
						itemId: item.id,
						itemName: trimmedName || item.id,
						field: 'code',
						message: `Неуникальный код «${code}»: уже используется элементом «${prev}».`,
						severity: 'error',
					});
				} else {
					seenCodes.set(codeKey, trimmedName || item.id);
				}
			}

			if (item.isFolder && !supportsFolders) {
				issues.push({
					itemId: item.id,
					itemName: trimmedName || item.id,
					field: 'isFolder',
					message: `Группа (папка) запрещена для объекта «${meta.objectName}» с текущими настройками иерархии.`,
					severity: 'error',
				});
			}

			if (meta.limitLevelCount && meta.levelCount && meta.levelCount > 0 && level > meta.levelCount) {
				issues.push({
					itemId: item.id,
					itemName: trimmedName || item.id,
					field: 'children',
					message: `Глубина иерархии (${level}) превышает ограничение уровней (${meta.levelCount}).`,
					severity: 'error',
				});
			}

			if (item.children.length > 0) {
				if (!meta.hierarchical) {
					issues.push({
						itemId: item.id,
						itemName: trimmedName || item.id,
						field: 'children',
						message: `У неиерархического объекта «${meta.objectName}» не допускаются дочерние элементы.`,
						severity: 'error',
					});
				} else if (supportsFolders && !item.isFolder) {
					issues.push({
						itemId: item.id,
						itemName: trimmedName || item.id,
						field: 'children',
						message: `Дочерние элементы допустимы только внутри группы (папки).`,
						severity: 'error',
					});
				}
				visit(item.children, level + 1);
			}
		}
	};

	visit(items, 1);
	return issues;
}

/** Подсчитывает общее количество элементов в дереве предопределённых элементов. */
export function countPredefinedItems(items: readonly PredefinedItemDto[]): number {
	let total = 0;
	for (const item of items) {
		total += 1 + countPredefinedItems(item.children);
	}
	return total;
}
