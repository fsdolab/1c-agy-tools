/**
 * Типы полей, контролов, примитивов, локализованных строк и состояний свойств
 * нативного движка метаданных 1C:EDT 2026.2 (Pure Node, без зависимости от `vscode`).
 *
 * @module edtObjectFieldTypes
 */

import type { EdtLocalStringEntry, EdtTypeDescriptionDto } from './edtMdoParser';
import { toConstantName, toEdtEnumLiteral } from './edtEnumCatalog';

/** Виды контролов редактора свойств 1C-AGY Studio и Палитры свойств. */
export type MetadataEditControl =
	| 'text'
	| 'textarea'
	| 'number'
	| 'check'
	| 'select'
	| 'multiEnum'
	| 'staticList'
	| 'type'
	| 'ref'
	| 'refList'
	| 'localString'
	| 'codePreview'
	| 'childTable'
	| 'contentMatrix'
	| 'standardAttributes'
	| 'moduleLink'
	| 'action';

export type EdtEditControlKind = MetadataEditControl;

/** Состояние заимствованного свойства в модели расширения (CFE) 1C:EDT. */
export type MdPropertyState = 'None' | 'Checked' | 'Extended' | 'Notify';

/** Отметка состояния свойства заимствованного узла для Палитры свойств. */
export interface MetadataEditPropertyState {
	readonly label: string;
	readonly hint: string;
	/** Значение задано расширением, а не сверяется с расширяемой конфигурацией. */
	readonly changed: boolean;
}

/** Локализованная строка в виде словаря `{ язык: текст }`. */
export type LocalString = Record<string, string>;

/** Ключи секций редактора 1C:EDT (`MdEditorSection`). */
export type EdtSectionKey =
	| 'Main'
	| 'Data'
	| 'Presentation'
	| 'Hierarchy'
	| 'Numbering'
	| 'InputField'
	| 'Other'
	| 'Compatibility'
	| 'Development'
	| 'Help'
	| 'Attributes'
	| 'TabularSections'
	| 'CommonAttributes'
	| 'StandardAttributes'
	| 'Code'
	| 'ExtraDimensions'
	| 'AddressingAttributes'
	| 'Recalculations'
	| 'Calculation'
	| 'BaseChartsOfCalculationTypes'
	| 'Registers'
	| 'Posting'
	| 'BasedOn'
	| 'BasisFor'
	| 'Commands'
	| 'Forms'
	| 'Templates'
	| 'Content'
	| 'Owners'
	| 'Sequences'
	| 'Graphs'
	| 'EnumValues'
	| 'Characteristics'
	| 'Predefined'
	| 'Operations'
	| 'UrlTemplates'
	| 'Use'
	| 'Journals'
	| 'Tables'
	| 'Functions'
	| 'DimensionTables'
	| 'NameInDataSource'
	| 'Fields'
	| 'IntegrationServiceChannels';

/** Вариант выбора в выпадающем списке или списке ссылок. */
export interface MetadataEditOption {
	readonly value: string;
	readonly label: string;
	readonly hint?: string;
}

export type SelectOption = MetadataEditOption;

/** Условие активности поля в зависимости от значения другого поля DTO. */
export interface EnabledCondition {
	readonly path: string;
	readonly equals?: unknown;
	readonly notEquals?: unknown;
	readonly truthy?: boolean;
}

export type MetadataEditCondition = EnabledCondition;

/** Сообщение валидации объекта или свойства метаданных. */
export interface EdtValidationIssue {
	readonly code: string;
	readonly severity: 'error' | 'warning' | 'info';
	readonly message: string;
	readonly path?: string;
	readonly section?: string;
}

/** Спецификация коллекции дочерних элементов для табличного редактора. */
export interface MdChildSectionSpec {
	readonly kind: string;
	readonly collectionKey: string;
	readonly title: string;
	readonly itemTitle: string;
	readonly nestedCollectionKey?: string;
	readonly hasType?: boolean;
	readonly reorderable?: boolean;
	readonly supportsCfeState?: boolean;
}

/** Описание поля редактирования в спецификации 1C:EDT. */
export interface MetadataEditField {
	readonly path: string;
	readonly feature?: string;
	readonly label: string;
	readonly control: MetadataEditControl;
	readonly options?: readonly MetadataEditOption[];
	readonly refKinds?: readonly string[];
	readonly clearable?: boolean;
	readonly readonly?: boolean;
	readonly enabled?: boolean;
	readonly visible?: boolean;
	readonly disabledReason?: string;
	readonly enabledWhen?: readonly EnabledCondition[];
	readonly items?: readonly unknown[];
	readonly itemsKind?: string;
	readonly rebuilds?: boolean;
	readonly state?: MetadataEditPropertyState;
	readonly propertyState?: MdPropertyState;
	readonly extendable?: boolean;
	readonly diagnostic?: EdtValidationIssue;
}

/** Группа полей внутри вкладки редактора. */
export interface MetadataEditGroup {
	readonly id?: string;
	readonly title: string;
	readonly collapsed?: boolean;
	readonly fields: readonly MetadataEditField[];
}

/** Вкладка редактора объекта/конфигурации/узла. */
export interface MetadataEditTabSpec {
	readonly id: string;
	readonly title: string;
	readonly sectionKey?: EdtSectionKey;
	readonly kind?:
		| 'scalar'
		| 'children'
		| 'content'
		| 'standardAttributes'
		| 'rights'
		| 'predefined'
		| 'dcs'
		| 'templates'
		| 'source';
	readonly groups: readonly MetadataEditGroup[];
	readonly childSection?: MdChildSectionSpec;
}

/** Словарь допустимых значений перечислимых свойств. */
export type MetadataEnumDictionary = Readonly<Record<string, readonly string[]>>;

/** Словарь подписей значений, прав и видов объектов. */
export interface EnumValueLabels {
	readonly values?: Readonly<Record<string, string>>;
	readonly byProperty?: Readonly<Record<string, Readonly<Record<string, string>>>>;
	readonly rights?: Readonly<Record<string, string>>;
	readonly rightsByKind?: Readonly<Record<string, readonly string[]>>;
	readonly commandGroups?: Readonly<Record<string, string>>;
	readonly objectStandardCommands?: Readonly<Record<string, string>>;
	readonly objectKinds?: Readonly<Record<string, string>>;
}

/** Словарь ссылочных типов конфигурации (ключ — категория ссылки, например `CatalogRef`). */
export type MetadataRefTypeDictionary = Readonly<Record<string, readonly string[]>>;

/** Совместимое описание типа для UI-пикера и Палитры свойств. */
export interface UiTypeValue extends Record<string, unknown> {
	readonly types: string[];
	readonly stringQualifiers?: {
		readonly length: number | string;
		readonly allowedLength: string;
	};
	readonly numberQualifiers?: {
		readonly digits: number | string;
		readonly fractionDigits: number | string;
		readonly allowedSign: string;
	};
	readonly dateQualifiers?: {
		readonly dateFractions: string;
	};
	readonly binaryDataQualifiers?: Record<string, unknown>;
}

/** Значки состояний заимствованных свойств. */
export const PROPERTY_STATE_MARKS: Readonly<Record<string, MetadataEditPropertyState>> = {
	None: { label: 'обычное', hint: 'Свойство не контролируется и не изменено расширением', changed: false },
	Checked: { label: 'контролируется', hint: 'Значение сверяется с расширяемой конфигурацией', changed: false },
	Extended: { label: 'изменено', hint: 'Значение задано расширением', changed: true },
	Notify: { label: 'предупреждение', hint: 'Изменение значения в расширяемой конфигурации вызывает предупреждение', changed: false },
	MultiState: { label: 'дополнено', hint: 'Тип дополнен расширением', changed: true },
};

/** Преобразует состояние `MdPropertyState` в сводную отметку Палитры свойств. */
export function toPalettePropertyState(state: MdPropertyState | string | undefined): MetadataEditPropertyState | undefined {
	if (!state || state === 'None') {
		return undefined;
	}
	return PROPERTY_STATE_MARKS[state];
}

const STATE_KEYS_BY_FIELD: Readonly<Record<string, string>> = {
	object: 'objectModule',
	manager: 'managerModule',
	recordSet: 'recordSetModule',
	valueManager: 'valueManagerModule',
	toolTip: 'tooltip',
};

/** Ключ состояния свойства по пути поля (например `catalog.hierarchical` -> `hierarchical`). */
export function propertyStateKey(fieldPath: string): string {
	const last = fieldPath.slice(fieldPath.lastIndexOf('.') + 1);
	const known = STATE_KEYS_BY_FIELD[last];
	if (known) {
		return known;
	}
	return last.charAt(0).toLowerCase() + last.slice(1);
}

/** Извлекает словарь состояний заимствованных свойств из DTO узла/объекта. */
export function propertyStatesOf(node: unknown): Readonly<Record<string, string>> | undefined {
	const states = (node as { propertyStates?: unknown } | null | undefined)?.propertyStates;
	if (typeof states !== 'object' || states === null || Array.isArray(states)) {
		return undefined;
	}
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(states as Record<string, unknown>)) {
		if (typeof value === 'string') {
			out[key] = value;
		}
	}
	return out;
}

/** Извлекает список свойств, доступных расширению у заимствованного узла/объекта. */
export function extendableOf(node: unknown): readonly string[] | undefined {
	const rec = node as { extendable?: unknown; extendableProperties?: unknown } | null | undefined;
	if (Array.isArray(rec?.extendableProperties)) {
		return rec.extendableProperties.filter((item): item is string => typeof item === 'string');
	}
	if (Array.isArray(rec?.extendable)) {
		return rec.extendable.filter((item): item is string => typeof item === 'string');
	}
	return undefined;
}

/** Накладывает состояния CFE (`propertyStates`) и ограничения `extendable` на вкладки спеки. */
export function withPropertyStates(
	tabs: readonly MetadataEditTabSpec[],
	states: Readonly<Record<string, string>> | undefined,
	extendable?: readonly string[],
): MetadataEditTabSpec[] {
	const hasStates = states !== undefined && Object.keys(states).length > 0;
	if (!hasStates && extendable === undefined) {
		return [...tabs];
	}
	const allowed = extendable === undefined ? undefined : new Set([...extendable, 'comment']);
	return tabs.map((tab) => ({
		...tab,
		groups: tab.groups.map((group) => ({
			...group,
			fields: group.fields.map((field) => {
				const key = propertyStateKey(field.feature ?? field.path);
				const rawState = hasStates ? states[key] : undefined;
				const paletteState = toPalettePropertyState(rawState);
				const isValidMdState: MdPropertyState | undefined =
					rawState === 'None' || rawState === 'Checked' || rawState === 'Extended' || rawState === 'Notify'
						? rawState
						: undefined;
				const isExtendable = allowed === undefined ? field.extendable : allowed.has(key);
				const locked = allowed !== undefined && !allowed.has(key) && !field.readonly;
				if (!paletteState && !isValidMdState && !locked && isExtendable === undefined) {
					return field;
				}
				return {
					...field,
					...(paletteState ? { state: paletteState } : {}),
					...(isValidMdState ? { propertyState: isValidMdState } : {}),
					...(isExtendable !== undefined ? { extendable: isExtendable } : {}),
					...(locked ? { readonly: true } : {}),
				};
			}),
		})),
	}));
}

/** Примитивные типы в XML-совместимом виде (для Палитры свойств и дочерних узлов). */
export const XML_PRIMITIVE_TYPES: readonly MetadataEditOption[] = [
	{ value: 'xs:string', label: 'Строка' },
	{ value: 'xs:decimal', label: 'Число' },
	{ value: 'xs:dateTime', label: 'Дата' },
	{ value: 'xs:boolean', label: 'Булево' },
	{ value: 'v8:ValueStorage', label: 'Хранилище значения' },
	{ value: 'v8:UUID', label: 'Уникальный идентификатор' },
];

/** Канонические примитивные типы формата 1C:EDT. */
export const EDT_PRIMITIVE_TYPES: readonly MetadataEditOption[] = [
	{ value: 'String', label: 'Строка' },
	{ value: 'Number', label: 'Число' },
	{ value: 'Date', label: 'Дата' },
	{ value: 'Boolean', label: 'Булево' },
	{ value: 'UUID', label: 'Уникальный идентификатор' },
	{ value: 'ValueStorage', label: 'Хранилище значения' },
	{ value: 'BinaryData', label: 'Двоичные данные' },
	{ value: 'Arbitrary', label: 'Произвольный' },
	{ value: 'FixedArray', label: 'Фиксированный массив' },
	{ value: 'FixedStructure', label: 'Фиксированная структура' },
	{ value: 'Picture', label: 'Картинка' },
	{ value: 'StandardPeriod', label: 'Стандартный период' },
	{ value: 'Null', label: 'Null' },
];

/**
 * Примитивные типы для редактора объектов и пикеров (сохраняет XML-значения
 * и поддерживает EDT-имена через маппинг).
 */
export const PRIMITIVE_TYPES: readonly MetadataEditOption[] = XML_PRIMITIVE_TYPES;

const EDT_PRIMITIVE_TO_XS: Readonly<Record<string, string>> = {
	String: 'xs:string',
	Number: 'xs:decimal',
	Date: 'xs:dateTime',
	Boolean: 'xs:boolean',
	ValueStorage: 'v8:ValueStorage',
	UUID: 'v8:UUID',
	Null: 'v8:Null',
};

const XS_TO_EDT_PRIMITIVE: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries(EDT_PRIMITIVE_TO_XS).map(([edtName, xmlName]) => [xmlName, edtName]),
);

/** Преобразует имя примитивного типа (`xs:string` -> `String`). */
export function toEdtPrimitiveType(typeName: string): string {
	return XS_TO_EDT_PRIMITIVE[typeName] ?? (typeName.startsWith('cfg:') ? typeName.slice(4) : typeName);
}

/** Преобразует имя примитивного типа EDT в XML-совместимый формат (`String` -> `xs:string`). */
export function toXmlPrimitiveType(typeName: string): string {
	if (EDT_PRIMITIVE_TO_XS[typeName]) {
		return EDT_PRIMITIVE_TO_XS[typeName];
	}
	if (typeName.includes(':') || !typeName.includes('.')) {
		return typeName;
	}
	return `cfg:${typeName}`;
}

/** Квалификаторы по умолчанию (поддерживает и канонические имена EDT, и `xs:*`). */
export const TYPE_DEFAULT_QUALIFIERS: Readonly<Record<string, Record<string, unknown>>> = {
	String: { stringQualifiers: { length: 10, allowedLength: 'Variable' } },
	Number: { numberQualifiers: { precision: 10, scale: 0, nonNegative: false } },
	Date: { dateQualifiers: { dateFractions: 'Date' } },
	Boolean: {},
	UUID: {},
	ValueStorage: {},
	BinaryData: {},
	Arbitrary: {},
	FixedArray: {},
	FixedStructure: {},
	Picture: {},
	StandardPeriod: {},
	'xs:string': { stringQualifiers: { length: '10', allowedLength: 'VARIABLE' } },
	'xs:decimal': { numberQualifiers: { digits: '10', fractionDigits: '0', allowedSign: 'ANY' } },
	'xs:dateTime': { dateQualifiers: { dateFractions: 'DATE' } },
	'v8:ValueStorage': {},
	'v8:UUID': {},
	'xs:boolean': {},
};

const PRIMITIVE_LABEL_MAP: ReadonlyMap<string, string> = new Map([
	...XML_PRIMITIVE_TYPES.map((o) => [o.value, o.label] as const),
	...EDT_PRIMITIVE_TYPES.map((o) => [o.value, o.label] as const),
]);

/** Подпись перечислимого значения из словаря; без подписи возвращается само значение. */
export function labelOf(labels: EnumValueLabels, property: string, value: string): string {
	return labels.byProperty?.[property]?.[value] ?? labels.values?.[value] ?? value;
}

/** Короткое имя типа без префикса (`cfg:CatalogRef.Валюты` -> `Валюты`, `CatalogRef.Валюты` -> `Валюты`). */
export function refTypeName(type: string): string {
	const cleaned = type.startsWith('cfg:') ? type.slice(4) : type;
	const dot = cleaned.indexOf('.');
	return dot < 0 ? cleaned : cleaned.slice(dot + 1);
}

/**
 * Человекочитаемое представление типа или описания типов (`EdtTypeDescriptionDto` или строка).
 */
export function typeDisplayText(
	typeOrDesc: string | EdtTypeDescriptionDto | { readonly types?: readonly string[] } | undefined,
	kindLabels: Readonly<Record<string, string>> = {},
): string {
	if (!typeOrDesc) {
		return '';
	}
	if (typeof typeOrDesc !== 'string') {
		const list = Array.isArray(typeOrDesc.types) ? typeOrDesc.types : [];
		return list.map((item) => typeDisplayText(item, kindLabels)).filter(Boolean).join(', ');
	}
	const primitiveLabel = PRIMITIVE_LABEL_MAP.get(typeOrDesc);
	if (primitiveLabel) {
		return primitiveLabel;
	}
	const stripped = typeOrDesc.startsWith('cfg:') ? typeOrDesc.slice(4) : typeOrDesc;
	const dot = stripped.indexOf('.');
	if (dot < 0) {
		return stripped;
	}
	const prefix = stripped.slice(0, dot);
	const name = stripped.slice(dot + 1);
	const kindLabel = kindLabels[prefix];
	return kindLabel ? `${kindLabel}: ${name}` : name;
}

/** Преобразует литерал EDT (`DontUse`, `Version8_3_27`, `8.3.27`) в константу (`DONT_USE`, `VERSION_8_3_27`). */
export function edtLiteralToConst(raw: unknown, kind?: 'string' | 'number' | 'boolean'): string | number | boolean {
	if (kind === 'boolean') {
		if (typeof raw === 'boolean') {
			return raw;
		}
		const s = String(raw ?? '').trim().toLowerCase();
		return s === 'true' || s === '1';
	}
	if (kind === 'number') {
		if (typeof raw === 'number' && Number.isFinite(raw)) {
			return raw;
		}
		const n = Number(raw);
		return Number.isFinite(n) ? n : 0;
	}
	const trimmed = typeof raw === 'string' ? raw.trim() : String(raw ?? '').trim();
	if (!trimmed) {
		return '';
	}
	const verMdo = /^Version(\d+)_(\d+)(?:_(\d+))?$/.exec(trimmed);
	if (verMdo) {
		return verMdo[3]
			? `VERSION_${verMdo[1]}_${verMdo[2]}_${verMdo[3]}`
			: `VERSION_${verMdo[1]}_${verMdo[2]}`;
	}
	return toConstantName(trimmed);
}

/** Преобразует константу (`DONT_USE`, `VERSION_8_3_27`) обратно в литерал EDT (`DontUse`, `8.3.27` / `Version8_3_27`). */
export function constToEdtLiteral(val: unknown, existingRaw?: unknown): string {
	if (typeof val === 'boolean') {
		return val ? 'true' : 'false';
	}
	if (typeof val === 'number') {
		return String(val);
	}
	const trimmed = typeof val === 'string' ? val.trim() : String(val ?? '').trim();
	if (!trimmed) {
		return '';
	}
	const verConst = /^VERSION_(\d+)_(\d+)(?:_(\d+))?$/.exec(trimmed);
	if (verConst) {
		if (typeof existingRaw === 'string' && existingRaw.startsWith('Version')) {
			return verConst[3]
				? `Version${verConst[1]}_${verConst[2]}_${verConst[3]}`
				: `Version${verConst[1]}_${verConst[2]}`;
		}
		return toEdtEnumLiteral(trimmed);
	}
	if (/^[A-Z][A-Z0-9_]*$/.test(trimmed)) {
		return toEdtEnumLiteral(trimmed);
	}
	return trimmed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Преобразует `EdtTypeDescriptionDto` из `.mdo` в UI-совместимый DTO (с `xs:*` и строковыми квалификаторами). */
export function edtTypeToUiType(rawType: unknown): UiTypeValue | undefined {
	if (!isPlainObject(rawType)) {
		return undefined;
	}
	const types = Array.isArray(rawType.types)
		? rawType.types
			.filter((t): t is string => typeof t === 'string' && t.length > 0)
			.map((t) => toXmlPrimitiveType(t))
		: [];
	const out: Record<string, unknown> = { types };
	if (isPlainObject(rawType.stringQualifiers)) {
		const sq = rawType.stringQualifiers;
		out.stringQualifiers = {
			length: typeof sq.length === 'number' ? sq.length : Number(sq.length ?? 10),
			allowedLength:
				typeof sq.allowedLength === 'string' && sq.allowedLength
					? String(edtLiteralToConst(sq.allowedLength))
					: 'VARIABLE',
		};
	}
	if (isPlainObject(rawType.numberQualifiers)) {
		const nq = rawType.numberQualifiers;
		out.numberQualifiers = {
			digits: typeof nq.precision === 'number' ? nq.precision : Number(nq.digits ?? nq.precision ?? 10),
			fractionDigits: typeof nq.scale === 'number' ? nq.scale : Number(nq.fractionDigits ?? nq.scale ?? 0),
			allowedSign:
				nq.nonNegative === true || String(nq.allowedSign ?? '').toUpperCase() === 'NONNEGATIVE'
					? 'NONNEGATIVE'
					: 'ANY',
		};
	}
	if (isPlainObject(rawType.dateQualifiers)) {
		const dq = rawType.dateQualifiers;
		out.dateQualifiers = {
			dateFractions:
				typeof dq.dateFractions === 'string' && dq.dateFractions
					? String(edtLiteralToConst(dq.dateFractions))
					: 'DATE_TIME',
		};
	}
	if (isPlainObject(rawType.binaryDataQualifiers)) {
		out.binaryDataQualifiers = { ...rawType.binaryDataQualifiers };
	}
	return out as UiTypeValue;
}

/** Преобразует UI-описание типа обратно в канонический `EdtTypeDescriptionDto` для записи в `.mdo`. */
export function uiTypeToEdtType(uiType: unknown): EdtTypeDescriptionDto {
	if (!isPlainObject(uiType)) {
		return { types: [] };
	}
	const types = Array.isArray(uiType.types)
		? uiType.types
			.filter((t): t is string => typeof t === 'string' && t.length > 0)
			.map((t) => toEdtPrimitiveType(t))
		: [];
	const out: EdtTypeDescriptionDto = { types };
	if (isPlainObject(uiType.stringQualifiers)) {
		const sq = uiType.stringQualifiers;
		out.stringQualifiers = {
			length: typeof sq.length === 'number' ? sq.length : Number(sq.length ?? 10),
			allowedLength:
				typeof sq.allowedLength === 'string' && sq.allowedLength
					? constToEdtLiteral(sq.allowedLength)
					: 'Variable',
		};
	}
	if (isPlainObject(uiType.numberQualifiers)) {
		const nq = uiType.numberQualifiers;
		out.numberQualifiers = {
			precision: typeof nq.digits === 'number' ? nq.digits : Number(nq.precision ?? nq.digits ?? 10),
			scale: typeof nq.fractionDigits === 'number' ? nq.fractionDigits : Number(nq.scale ?? nq.fractionDigits ?? 0),
			nonNegative:
				String(nq.allowedSign ?? '').toUpperCase() === 'NONNEGATIVE' || nq.nonNegative === true,
		};
	}
	if (isPlainObject(uiType.dateQualifiers)) {
		const dq = uiType.dateQualifiers;
		out.dateQualifiers = {
			dateFractions:
				typeof dq.dateFractions === 'string' && dq.dateFractions
					? constToEdtLiteral(dq.dateFractions)
					: 'DateTime',
		};
	}
	if (isPlainObject(uiType.binaryDataQualifiers)) {
		out.binaryDataQualifiers = { ...uiType.binaryDataQualifiers };
	}
	return out;
}

/** Преобразует массив `EdtLocalStringEntry[]` в словарь `{ lang: text }`. */
export function localStringEntriesToMap(entries: readonly EdtLocalStringEntry[] | undefined): LocalString {
	const out: LocalString = {};
	for (const entry of entries ?? []) {
		if (entry.key) {
			out[entry.key] = entry.value ?? '';
		}
	}
	return out;
}

/** Преобразует словарь `{ lang: text }` в массив `EdtLocalStringEntry[]`. */
export function mapToLocalStringEntries(map: LocalString | undefined): EdtLocalStringEntry[] {
	if (!map) {
		return [];
	}
	return Object.entries(map)
		.filter(([k, v]) => k.trim().length > 0 && v !== undefined)
		.map(([k, v]) => ({ key: k.trim(), value: String(v) }));
}

/** Возвращает текст из `LocalString` по предпочитаемому коду языка. */
export function pickLocalString(map: LocalString | undefined, languageCode = 'ru'): string {
	if (!map) {
		return '';
	}
	if (typeof map[languageCode] === 'string') {
		return map[languageCode];
	}
	const lower = languageCode.toLowerCase();
	for (const [k, v] of Object.entries(map)) {
		if (k.toLowerCase() === lower) {
			return v;
		}
	}
	if (typeof map.ru === 'string') {
		return map.ru;
	}
	const first = Object.values(map)[0];
	return typeof first === 'string' ? first : '';
}
