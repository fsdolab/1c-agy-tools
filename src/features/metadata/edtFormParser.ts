/**
 * Нативный Clean-Room парсер управляемой формы 1C:EDT (`Form.form`).
 *
 * Нативно разбирает `Form.form` в TypeScript без запуска Java/JRE.
 * Возвращает точный контракт `FormContentDto` для `formViewerPanel.ts`.
 *
 * @module edtFormParser
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { ConditionalAppearanceDocumentDto } from './edtConditionalAppearance';
import {
	normalizeEdtFormPropertyValue,
	resolveEdtFormPropertyByEdtName,
} from './edtFormPropertyDict';

/** Обработчик события формы или элемента. */
export interface EdtFormEventDto {
	name?: string;
	handler?: string;
	callType?: string;
	cfeState?: string;
}

/** Элемент формы (контракт с `FormItemDto`). */
export interface EdtFormItemDto {
	type?: string;
	name?: string;
	id?: string;
	title?: string;
	dataPath?: string;
	group?: string;
	showTitle?: string;
	titleLocation?: string;
	representation?: string;
	visible?: boolean;
	enabled?: boolean;
	readOnly?: boolean;
	width?: string;
	height?: string;
	horizontalStretch?: string;
	verticalStretch?: string;
	choicePresentation?: string;
	objectBelonging?: string;
	events?: EdtFormEventDto[];
	items?: EdtFormItemDto[];
	properties?: Record<string, string>;
	cfeState?: string;
	userChangedProperties?: string[];
	baseProperties?: Record<string, string>;
}

/** Реквизит формы или колонка таблицы (контракт с `FormAttributeDto`). */
export interface EdtFormAttributeDto {
	name?: string;
	title?: string;
	type?: { types?: string[] };
	main?: boolean;
	columns?: EdtFormAttributeDto[];
	mainTable?: string;
	customQuery?: boolean;
	queryText?: string;
	valueListItemTypes?: string[];
	extInfo?: Record<string, unknown>;
	cfeState?: string;
}

/** Команда формы (контракт с `FormCommandDto`). */
export interface EdtFormCommandDto {
	name?: string;
	title?: string;
	action?: string;
	id?: number;
	toolTip?: string;
	use?: string;
	shortcut?: string;
	picture?: string;
	representation?: string;
	modifiesStoredData?: boolean;
	currentRowUse?: string;
	selectedRowsUse?: string;
	comment?: string;
	callType?: string;
	cfeState?: string;
}

/** Параметр формы. */
export interface EdtFormParameterDto {
	name?: string;
	type?: { types?: string[] };
	key?: boolean;
	comment?: string;
	cfeState?: string;
}

/** Полная модель содержимого формы (контракт с `FormContentDto`). */
export interface EdtFormContentDto {
	title?: string;
	properties?: Record<string, string>;
	excludedCommands?: string[];
	items?: EdtFormItemDto[];
	attributes?: EdtFormAttributeDto[];
	commands?: EdtFormCommandDto[];
	parameters?: EdtFormParameterDto[];
	events?: EdtFormEventDto[];
	sourceFormat?: 'edt' | 'configurator';
	objectBelonging?: 'Adopted' | 'Own';
	isExtensionForm?: boolean;
	baseFormPath?: string;
	conditionalAppearance?: ConditionalAppearanceDocumentDto;
	conditionalAppearancePath?: string;
	dynamicListSettings?: Record<string, unknown>;
	commandInterface?: unknown;
	cfeDiff?: unknown;
	warnings?: string[];
}

/** Опциональные внешние резолверы для 3A/3B/3C (передаются на уровне интеграции M6). */
export interface EdtFormParseOptions {
	readonly lang?: string;
	readonly formPath?: string;
	readonly parseConditionalAppearance?: (caXml: string | undefined, inlineXmlNode?: unknown) => ConditionalAppearanceDocumentDto | undefined;
	readonly parseListSettings?: (dcssXml: string) => unknown;
	readonly parseCommandInterface?: (formXml: string) => unknown | Promise<unknown>;
	readonly resolveCfeExtension?: (formPath: string, formXml: string, dto: EdtFormContentDto) => Promise<Partial<EdtFormContentDto> | undefined>;
}

const ARRAY_TAGS = new Set([
	'items',
	'autoCommandBar',
	'commandBar',
	'extendedTooltip',
	'contextMenu',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
	'attributes',
	'columns',
	'formCommands',
	'parameters',
	'handlers',
	'segments',
	'types',
	'typeSet',
	'excludedCommands',
	'title',
	'synonym',
	'toolTip',
	'inputHint',
	'dropListHint',
	'footerText',
	'warningOnEdit',
	'choiceButtonTitle',
	'collapsedRepresentationTitle',
	'nonselectedPictureText',
	'format',
	'editFormat',
	'headerFormat',
	'fields',
	'keyFields',
	'functionalOptions',
	'userChangedProperties',
	'cmiFragmentRecord',
	'for',
	'values',
	'item',
	'choiceList',
	'choiceParameters',
	'choiceParameterLinks',
	'availableTypes',
]);

const ITEM_CONTAINERS = [
	'items',
	'autoCommandBar',
	'commandBar',
	'extendedTooltip',
	'contextMenu',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
] as const;

const STRUCTURAL_ITEM_KEYS = new Set<string>([
	...ITEM_CONTAINERS,
	'handlers',
	'extInfo',
	'type',
	'objectBelonging',
	'userChangedProperties',
	'extendedConfigurationObject',
]);

const STRUCTURAL_FORM_KEYS = new Set<string>([
	...ITEM_CONTAINERS,
	'attributes',
	'formCommands',
	'parameters',
	'handlers',
	'extInfo',
	'commandInterface',
	'conditionalAppearance',
	'baseForm',
	'excludedCommands',
	'objectBelonging',
	'extendedConfigurationObject',
]);

const DEFAULT_KIND_BY_XSI: Readonly<Record<string, string>> = {
	FormField: 'InputField',
	FormGroup: 'UsualGroup',
	Decoration: 'LabelDecoration',
	Addition: 'SearchStringAddition',
	Button: 'Button',
	Table: 'Table',
};

const PRIMITIVE_TO_DESIGNER: Readonly<Record<string, string>> = {
	String: 'xs:string',
	Number: 'xs:decimal',
	Boolean: 'xs:boolean',
	Date: 'xs:dateTime',
	BinaryData: 'xs:base64Binary',
	AnyRef: 'cfg:AnyIBRef',
	ValueList: 'v8:ValueListType',
	ValueTable: 'v8:ValueTable',
	ValueTree: 'v8:ValueTree',
	UUID: 'v8:UUID',
	ValueStorage: 'v8:ValueStorage',
	FormattedString: 'v8:FormattedString',
	TypeDescription: 'v8:TypeDescription',
	StandardPeriod: 'v8:StandardPeriod',
	StandardBeginningDate: 'v8:StandardBeginningDate',
	Picture: 'v8ui:Picture',
	Color: 'v8ui:Color',
	Font: 'v8ui:Font',
	SpreadsheetDocument: 'mxl:SpreadsheetDocument',
	FormattedDocument: 'v8:FormattedDocument',
	TextDocument: 'v8:TextDocument',
	GraphicalSchema: 'v8:GraphicalSchema',
	GeographicalSchema: 'v8:GeographicalSchema',
	Chart: 'v8:Chart',
	GanttChart: 'v8:GanttChart',
	Dendrogram: 'v8:Dendrogram',
	Planner: 'v8:Planner',
	DataCompositionSettingsComposer: 'dcsset:DataCompositionSettingsComposer',
};

const XML_ENTITY_RE = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;

function decodeEntities(text: string): string {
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
					const cp = Number.parseInt(entity.slice(2), 16);
					return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
				}
				if (entity.startsWith('#')) {
					const cp = Number.parseInt(entity.slice(1), 10);
					return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
				}
				return full;
			}
		}
	});
}

const FORM_XML_PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	trimValues: false,
	processEntities: false,
	isArray: (tagName) => ARRAY_TAGS.has(tagName),
});

function asArray<T = Record<string, unknown>>(value: unknown): T[] {
	if (Array.isArray(value)) {
		return value as T[];
	}
	if (value !== undefined && value !== null) {
		return [value as T];
	}
	return [];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return undefined;
}

function rawText(node: unknown): string {
	if (typeof node === 'string') {
		return decodeEntities(node);
	}
	if (typeof node === 'number' || typeof node === 'boolean') {
		return String(node);
	}
	if (Array.isArray(node)) {
		return node.length > 0 ? rawText(node[0]) : '';
	}
	const rec = asRecord(node);
	if (rec && '#text' in rec) {
		return rawText(rec['#text']);
	}
	return '';
}

function trimmedText(node: unknown): string {
	return rawText(node).trim();
}

/**
 * Извлекает локализованную строку из массива/узла `{ key, value }` или `{ v8:item }`.
 */
export function pickLocalizedValue(node: unknown, preferredLang = 'ru'): string | undefined {
	const entries = asArray<unknown>(node);
	if (entries.length === 0) {
		return undefined;
	}
	const byLang = new Map<string, string>();
	let firstNonEmpty: string | undefined;

	for (const entry of entries) {
		if (typeof entry === 'string') {
			const val = decodeEntities(entry);
			if (val && firstNonEmpty === undefined) {
				firstNonEmpty = val;
			}
			continue;
		}
		const rec = asRecord(entry);
		if (!rec) {
			continue;
		}
		if ('v8:item' in rec || 'item' in rec) {
			for (const sub of asArray(rec['v8:item'] ?? rec.item)) {
				const subRec = asRecord(sub);
				if (!subRec) {
					continue;
				}
				const lang = trimmedText(subRec['v8:lang'] ?? subRec.lang);
				const content = rawText(subRec['v8:content'] ?? subRec.content);
				if (lang) {
					byLang.set(lang, content);
				}
				if (content && firstNonEmpty === undefined) {
					firstNonEmpty = content;
				}
			}
			continue;
		}
		const key = trimmedText(rec.key);
		const value = rawText(rec.value);
		if (key) {
			byLang.set(key, value);
		} else if (value && firstNonEmpty === undefined) {
			firstNonEmpty = value;
		}
		if (!byLang.has('') && value && !key) {
			byLang.set('', value);
		}
	}

	for (const lang of [preferredLang, 'ru', 'en', '']) {
		if (byLang.has(lang)) {
			const found = byLang.get(lang);
			if (found !== undefined && found !== '') {
				return found;
			}
		}
	}
	for (const v of byLang.values()) {
		if (v !== '') {
			return v;
		}
	}
	return firstNonEmpty;
}

/**
 * Преобразует имя типа EDT (`String`, `CatalogObject.Товары`, `DynamicList`) в канонический вид контракта (`xs:string`, `cfg:CatalogObject.Товары`, `cfg:DynamicList`).
 */
export function toDesignerTypeName(edtType: string): string {
	const cleaned = edtType.trim();
	if (!cleaned) {
		return '';
	}
	if (cleaned.includes(':')) {
		return cleaned;
	}
	if (PRIMITIVE_TO_DESIGNER[cleaned]) {
		return PRIMITIVE_TO_DESIGNER[cleaned];
	}
	if (cleaned.includes('.')) {
		return `cfg:${cleaned}`;
	}
	return `cfg:${cleaned}`;
}

function parseTypes(typeNode: unknown): { types: string[] } {
	const rec = asRecord(Array.isArray(typeNode) ? typeNode[0] : typeNode);
	if (!rec) {
		return { types: [] };
	}
	const types: string[] = [];
	for (const t of asArray(rec.types)) {
		const raw = trimmedText(t);
		if (raw) {
			types.push(toDesignerTypeName(raw));
		}
	}
	return { types };
}

function parseDataPath(node: Record<string, unknown>): string | undefined {
	const dp = node.dataPath ?? node.datapath;
	if (!dp) {
		return undefined;
	}
	if (typeof dp === 'string') {
		const t = dp.trim();
		return t || undefined;
	}
	const rec = asRecord(Array.isArray(dp) ? dp[0] : dp);
	if (!rec) {
		return undefined;
	}
	const segs = asArray(rec.segments).map((s) => trimmedText(s)).filter(Boolean);
	if (segs.length > 0) {
		return segs.join('.');
	}
	const text = trimmedText(rec);
	return text || undefined;
}

function parseColorValue(node: Record<string, unknown>): string | undefined {
	const xsi = String(node['@_xsi:type'] ?? '').trim();
	if (xsi === 'core:AutoColor' || xsi.endsWith(':AutoColor')) {
		return 'Auto';
	}
	const colorRef = trimmedText(node.color);
	if (colorRef) {
		return colorRef;
	}
	if (xsi.includes('ColorRef') || xsi.includes('Color')) {
		const red = trimmedText(node.red);
		const green = trimmedText(node.green);
		const blue = trimmedText(node.blue);
		if (red || green || blue || xsi.endsWith(':ColorDef')) {
			const r = Number.parseInt(red || '0', 10) || 0;
			const g = Number.parseInt(green || '0', 10) || 0;
			const b = Number.parseInt(blue || '0', 10) || 0;
			const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0').toUpperCase();
			return `#${hex(r)}${hex(g)}${hex(b)}`;
		}
	}
	const direct = trimmedText(node);
	return direct || undefined;
}

function parsePictureValue(node: Record<string, unknown>): string | undefined {
	const pic = trimmedText(node.picture);
	if (pic) {
		return pic;
	}
	const ref = trimmedText(node.ref);
	if (ref) {
		return ref;
	}
	const direct = trimmedText(node);
	return direct || undefined;
}

function parseFontValue(node: Record<string, unknown>): string | undefined {
	const fontRef = trimmedText(node.font);
	if (fontRef) {
		return fontRef;
	}
	const attrs: string[] = [];
	for (const k of ['faceName', 'name', 'height', 'scale', 'bold', 'italic', 'underline', 'strikeout']) {
		const v = trimmedText(node[k] ?? node[`@_${k}`]);
		if (v) {
			attrs.push(`${k}=${v}`);
		}
	}
	if (attrs.length > 0) {
		return attrs.join(',');
	}
	const direct = trimmedText(node);
	return direct || undefined;
}

function parseShortcutValue(node: unknown): string | undefined {
	if (typeof node === 'string') {
		return node.trim() || undefined;
	}
	const rec = asRecord(Array.isArray(node) ? node[0] : node);
	if (!rec) {
		return undefined;
	}
	const key = trimmedText(rec.key ?? rec['@_key']);
	if (!key) {
		const direct = trimmedText(rec);
		return direct || undefined;
	}
	const parts: string[] = [];
	if (trimmedText(rec.ctrl ?? rec['@_ctrl']) === 'true') {
		parts.push('Ctrl');
	}
	if (trimmedText(rec.shift ?? rec['@_shift']) === 'true') {
		parts.push('Shift');
	}
	if (trimmedText(rec.alt ?? rec['@_alt']) === 'true') {
		parts.push('Alt');
	}
	parts.push(key);
	return parts.join('+');
}

function parseUserVisible(node: unknown): string | undefined {
	if (node === undefined || node === null) {
		return undefined;
	}
	const raw = Array.isArray(node) ? node[0] : node;
	if (raw === undefined || raw === null) {
		return undefined;
	}
	if (typeof raw === 'string') {
		const t = raw.trim();
		if (t === '') {
			return 'false';
		}
		if (t === 'true' || t === 'false') {
			return t;
		}
		return t;
	}
	if (typeof raw === 'boolean') {
		return raw ? 'true' : 'false';
	}
	const rec = asRecord(raw);
	if (!rec) {
		return undefined;
	}
	const common = trimmedText(rec.common);
	if (common) {
		return common;
	}
	return 'false';
}

function parseBorderValue(node: Record<string, unknown>): string | undefined {
	const style = trimmedText(node.style);
	const width = trimmedText(node.width);
	if (!style) {
		const direct = trimmedText(node);
		return direct || undefined;
	}
	return width ? `${style} (${width})` : style;
}

function parseTypeLinkValue(node: Record<string, unknown>): string | undefined {
	const dp = parseDataPath(node) ?? trimmedText(node.dataPath);
	const linkItem = trimmedText(node.linkItem);
	if (!dp) {
		return undefined;
	}
	return linkItem ? `${dp} (${linkItem})` : dp;
}

function parseTypedInnerValue(valNode: unknown): string {
	if (typeof valNode === 'string' || typeof valNode === 'number' || typeof valNode === 'boolean') {
		return String(valNode).trim();
	}
	const rec = asRecord(Array.isArray(valNode) ? valNode[0] : valNode);
	if (!rec) {
		return '';
	}
	if ('value' in rec) {
		return parseTypedInnerValue(rec.value);
	}
	return trimmedText(rec);
}

function parseChoiceListEntries(rawVal: unknown, lang: string): string | undefined {
	const entries: string[] = [];
	const pushItem = (itemRec: Record<string, unknown>): void => {
		const val = parseTypedInnerValue(itemRec.value);
		const pres = pickLocalizedValue(itemRec.presentation, lang) ?? trimmedText(itemRec.presentation);
		if (val && pres) {
			entries.push(`${val}=${pres}`);
		} else if (pres || val) {
			entries.push(pres || val);
		}
	};
	for (const entry of asArray(rawVal)) {
		const rec = asRecord(entry);
		if (!rec) {
			continue;
		}
		if ('items' in rec) {
			for (const sub of asArray(rec.items)) {
				const subRec = asRecord(sub);
				if (subRec) {
					pushItem(subRec);
				}
			}
		} else if ('value' in rec || 'presentation' in rec) {
			pushItem(rec);
		}
	}
	return entries.length > 0 ? entries.join('; ') : undefined;
}

function parseRowFilterValue(node: Record<string, unknown>): string | undefined {
	const xsi = String(node['@_xsi:type'] ?? '').trim();
	if (xsi === 'core:UndefinedValue' || xsi.endsWith(':UndefinedValue')) {
		return 'Undefined';
	}
	const pairs: string[] = [];
	for (const item of asArray(node.items ?? node.item)) {
		const rec = asRecord(item);
		if (!rec) {
			continue;
		}
		const name = trimmedText(rec.name ?? rec.field);
		const val = parseTypedInnerValue(rec.value);
		if (name) {
			pairs.push(`${name}=${val}`);
		}
	}
	if (pairs.length > 0) {
		return pairs.join('; ');
	}
	const direct = trimmedText(node);
	return direct || undefined;
}

function parseTypeRestrictionOrAvailable(rawVal: unknown): string | undefined {
	const types: string[] = [];
	for (const entry of asArray(rawVal)) {
		const rec = asRecord(entry);
		if (!rec) {
			const s = trimmedText(entry);
			if (s) {
				types.push(s);
			}
			continue;
		}
		for (const t of asArray(rec.types)) {
			const s = trimmedText(t);
			if (s) {
				types.push(s);
			}
		}
	}
	return types.length > 0 ? types.join(', ') : undefined;
}

function parseChoiceParamList(rawVal: unknown): string | undefined {
	const pairs: string[] = [];
	for (const entry of asArray(rawVal)) {
		const rec = asRecord(entry);
		if (!rec) {
			continue;
		}
		const name = trimmedText(rec.name);
		if (!name) {
			continue;
		}
		const valNode = Array.isArray(rec.value) ? rec.value[0] : rec.value;
		const valRec = asRecord(valNode);
		const valXsi = String(valRec?.['@_xsi:type'] ?? '').trim();
		let val = '';
		if (valXsi === 'core:UndefinedValue' || valXsi.endsWith(':UndefinedValue')) {
			val = 'Undefined';
		} else {
			val = parseTypedInnerValue(rec.value);
			if (val === '') {
				val = parseDataPath({ dataPath: rec.datapath ?? rec.dataPath }) ?? trimmedText(rec.datapath ?? rec.dataPath);
			}
		}
		pairs.push(val !== '' ? `${name}=${val}` : name);
	}
	return pairs.length > 0 ? pairs.join('; ') : undefined;
}

function parseMinMaxInnerValue(rawVal: unknown): string | undefined {
	const item = Array.isArray(rawVal) ? rawVal[0] : rawVal;
	if (item === undefined || item === null) {
		return undefined;
	}
	const rec = asRecord(item);
	if (rec) {
		const xsi = String(rec['@_xsi:type'] ?? '').trim();
		if (xsi === 'core:UndefinedValue' || xsi.endsWith(':UndefinedValue')) {
			return 'Undefined';
		}
		if ('value' in rec) {
			const inner = parseTypedInnerValue(rec.value);
			return inner !== '' ? inner : undefined;
		}
		const scalar = trimmedText(rec);
		return scalar !== '' ? scalar : undefined;
	}
	const scalar = trimmedText(item);
	return scalar !== '' ? scalar : undefined;
}

function collectNodeProperties(
	node: Record<string, unknown>,
	itemType: string,
	lang: string,
	skipKeys: ReadonlySet<string>,
	out: Record<string, string>
): void {
	for (const rawKey in node) {
		if (!Object.prototype.hasOwnProperty.call(node, rawKey)) {
			continue;
		}
		if (rawKey.startsWith('@_') || rawKey === '#text' || skipKeys.has(rawKey)) {
			continue;
		}
		const rawVal = node[rawKey];
		if (rawKey === 'dataPath') {
			const dp = parseDataPath(node);
			if (dp !== undefined && out.DataPath === undefined) {
				out.DataPath = dp;
			}
			continue;
		}
		if (rawKey === 'userVisible') {
			const uv = parseUserVisible(rawVal);
			if (uv !== undefined && out.UserVisible === undefined) {
				out.UserVisible = uv;
			}
			continue;
		}
		if (rawKey === 'shortcut') {
			const sc = parseShortcutValue(rawVal);
			if (sc !== undefined && out.Shortcut === undefined) {
				out.Shortcut = sc;
			}
			continue;
		}
		if (rawKey === 'border') {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const borderVal = rec ? parseBorderValue(rec) : trimmedText(rawVal);
			if (borderVal && out.Border === undefined) {
				out.Border = borderVal;
			}
			continue;
		}
		if (rawKey === 'choiceList') {
			const clVal = parseChoiceListEntries(rawVal, lang);
			if (clVal && out.ChoiceList === undefined) {
				out.ChoiceList = clVal;
			}
			continue;
		}
		if (rawKey === 'typeLink') {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const tlVal = rec ? parseTypeLinkValue(rec) : trimmedText(rawVal);
			if (tlVal && out.TypeLink === undefined) {
				out.TypeLink = tlVal;
			}
			continue;
		}
		if (rawKey === 'rowFilter') {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const rfVal = rec ? parseRowFilterValue(rec) : trimmedText(rawVal);
			if (rfVal && out.RowFilter === undefined) {
				out.RowFilter = rfVal;
			}
			continue;
		}
		if (rawKey === 'functionalOptions') {
			const foList = asArray(rawVal).map((v) => trimmedText(v)).filter(Boolean);
			if (foList.length > 0 && out.FunctionalOptions === undefined) {
				out.FunctionalOptions = foList.join(', ');
			}
			continue;
		}
		if (rawKey === 'minValue' || rawKey === 'maxValue') {
			const propKey = rawKey === 'minValue' ? 'MinValue' : 'MaxValue';
			const mmVal = parseMinMaxInnerValue(rawVal);
			if (mmVal !== undefined && out[propKey] === undefined) {
				out[propKey] = mmVal;
			}
			continue;
		}
		if (rawKey === 'availableTypes' || rawKey === 'typeRestriction') {
			const propKey = rawKey === 'availableTypes' ? 'AvailableTypes' : 'TypeRestriction';
			const atVal = parseTypeRestrictionOrAvailable(rawVal);
			if (atVal && out[propKey] === undefined) {
				out[propKey] = atVal;
			}
			continue;
		}
		if (rawKey === 'choiceParameters' || rawKey === 'choiceParameterLinks') {
			const propKey = rawKey === 'choiceParameters' ? 'ChoiceParameters' : 'ChoiceParameterLinks';
			const cpVal = parseChoiceParamList(rawVal);
			if (cpVal && out[propKey] === undefined) {
				out[propKey] = cpVal;
			}
			continue;
		}

		const spec = resolveEdtFormPropertyByEdtName(itemType, rawKey);
		const propName = spec?.name ?? (rawKey.charAt(0).toUpperCase() + rawKey.slice(1));

		if (spec?.kind === 'localString' || spec?.kind === 'formattedString') {
			const localized = pickLocalizedValue(rawVal, lang);
			if (localized !== undefined && localized !== '' && out[propName] === undefined) {
				out[propName] = localized;
			}
			continue;
		}

		const lowerKey = rawKey.toLowerCase();
		if (lowerKey.endsWith('color')) {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const colorVal = rec ? parseColorValue(rec) : trimmedText(rawVal);
			if (colorVal && out[propName] === undefined) {
				out[propName] = colorVal;
			}
			continue;
		}
		if (lowerKey.endsWith('picture')) {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const picVal = rec ? parsePictureValue(rec) : trimmedText(rawVal);
			if (picVal && out[propName] === undefined) {
				out[propName] = picVal;
			}
			continue;
		}
		if (lowerKey.endsWith('font')) {
			const rec = asRecord(Array.isArray(rawVal) ? rawVal[0] : rawVal);
			const fontVal = rec ? parseFontValue(rec) : trimmedText(rawVal);
			if (fontVal && out[propName] === undefined) {
				out[propName] = fontVal;
			}
			continue;
		}

		if (Array.isArray(rawVal)) {
			if (rawVal.length === 1) {
				const first = rawVal[0];
				const rec = asRecord(first);
				if (rec && ('key' in rec || 'value' in rec)) {
					const localized = pickLocalizedValue(rawVal, lang);
					if (localized !== undefined && localized !== '' && out[propName] === undefined) {
						out[propName] = localized;
					}
					continue;
				}
				if (!rec) {
					const text = trimmedText(first);
					if (text !== '' && out[propName] === undefined) {
						out[propName] = normalizeEdtFormPropertyValue(spec, text);
					}
				}
			} else if (rawVal.length > 1) {
				const joined = rawVal
					.filter((item) => !asRecord(item))
					.map((item) => trimmedText(item))
					.filter(Boolean)
					.join(', ');
				if (joined && out[propName] === undefined) {
					out[propName] = joined;
				}
			}
			continue;
		}

		const recVal = asRecord(rawVal);
		if (recVal) {
			if ('key' in recVal || 'value' in recVal) {
				const localized = pickLocalizedValue(recVal, lang);
				if (localized !== undefined && localized !== '' && out[propName] === undefined) {
					out[propName] = localized;
				}
			} else if ('segments' in recVal) {
				const segs = asArray(recVal.segments).map((s) => trimmedText(s)).filter(Boolean);
				if (segs.length > 0 && out[propName] === undefined) {
					out[propName] = segs.join('.');
				}
			}
			continue;
		}

		const scalar = trimmedText(rawVal);
		if (scalar !== '' && out[propName] === undefined) {
			out[propName] = normalizeEdtFormPropertyValue(spec, scalar);
		}
	}
}

function parseEvents(node: Record<string, unknown>): EdtFormEventDto[] {
	const events: EdtFormEventDto[] = [];
	const pushHandlers = (container: Record<string, unknown> | undefined): void => {
		if (!container) {
			return;
		}
		for (const h of asArray(container.handlers)) {
			const rec = asRecord(h);
			if (!rec) {
				continue;
			}
			const evName = trimmedText(rec.event);
			const handler = trimmedText(rec.name);
			const callType = trimmedText(rec.callType);
			if (!evName && !handler) {
				continue;
			}
			const dto: EdtFormEventDto = {
				...(evName ? { name: evName } : {}),
				...(handler ? { handler } : {}),
				...(callType ? { callType } : {}),
			};
			events.push(dto);
		}
	};
	pushHandlers(node);
	const extInfo = asRecord(Array.isArray(node.extInfo) ? node.extInfo[0] : node.extInfo);
	pushHandlers(extInfo);
	return events;
}

function determineItemType(node: Record<string, unknown>, containerTag: string): string {
	if (containerTag !== 'items') {
		return containerTag.charAt(0).toUpperCase() + containerTag.slice(1);
	}
	const xsiRaw = String(node['@_xsi:type'] ?? '').trim();
	const xsiKind = xsiRaw.startsWith('form:') ? xsiRaw.slice('form:'.length) : xsiRaw;
	if (xsiKind === 'Table' || xsiKind === 'Button') {
		return xsiKind;
	}
	const explicitType = trimmedText(node.type);
	if (explicitType) {
		if (xsiKind === 'Decoration' && !explicitType.endsWith('Decoration')) {
			return `${explicitType}Decoration`;
		}
		return explicitType;
	}
	return DEFAULT_KIND_BY_XSI[xsiKind] ?? xsiKind;
}

function optionalBool(raw: string | undefined): boolean | undefined {
	if (raw === 'true') {
		return true;
	}
	if (raw === 'false') {
		return false;
	}
	return undefined;
}

function parseItems(owner: Record<string, unknown>, lang: string): EdtFormItemDto[] {
	const result: EdtFormItemDto[] = [];
	for (const containerTag of ITEM_CONTAINERS) {
		for (const rawChild of asArray(owner[containerTag])) {
			const node = asRecord(rawChild);
			if (!node) {
				continue;
			}
			const itemType = determineItemType(node, containerTag);
			const name = trimmedText(node.name ?? node['@_name']);
			const id = trimmedText(node.id ?? node['@_id']);
			const title = pickLocalizedValue(node.title, lang);
			const dataPath = parseDataPath(node);
			const properties: Record<string, string> = {};
			if (name) {
				properties.name = name;
			}
			if (id) {
				properties.id = id;
			}
			const objectBelonging = trimmedText(node.objectBelonging);
			if (objectBelonging) {
				properties.objectBelonging = objectBelonging;
			}
			collectNodeProperties(node, itemType, lang, STRUCTURAL_ITEM_KEYS, properties);
			const extInfo = asRecord(Array.isArray(node.extInfo) ? node.extInfo[0] : node.extInfo);
			if (extInfo) {
				collectNodeProperties(extInfo, itemType, lang, STRUCTURAL_ITEM_KEYS, properties);
			}

			const userChangedProperties = asArray(node.userChangedProperties)
				.map((v) => trimmedText(v))
				.filter(Boolean);

			const widthRaw = properties.Width;
			const heightRaw = properties.Height;
			const visible = optionalBool(properties.Visible);
			const enabled = optionalBool(properties.Enabled);
			const readOnly = optionalBool(properties.ReadOnly);

			const item: EdtFormItemDto = {
				type: itemType,
				...(name ? { name } : {}),
				...(id ? { id } : {}),
				...(title !== undefined && title !== '' ? { title } : {}),
				...(dataPath ? { dataPath } : {}),
				...(properties.Group ? { group: properties.Group } : {}),
				...(properties.ShowTitle ? { showTitle: properties.ShowTitle } : {}),
				...(properties.TitleLocation ? { titleLocation: properties.TitleLocation } : {}),
				...(properties.Representation ? { representation: properties.Representation } : {}),
				...(visible !== undefined ? { visible } : {}),
				...(enabled !== undefined ? { enabled } : {}),
				...(readOnly !== undefined ? { readOnly } : {}),
				...(widthRaw && widthRaw !== '0' ? { width: widthRaw } : {}),
				...(heightRaw && heightRaw !== '0' ? { height: heightRaw } : {}),
				...(properties.HorizontalStretch ? { horizontalStretch: properties.HorizontalStretch } : {}),
				...(properties.VerticalStretch ? { verticalStretch: properties.VerticalStretch } : {}),
				...(properties.ChoicePresentation ? { choicePresentation: properties.ChoicePresentation } : {}),
				...(objectBelonging ? { objectBelonging } : {}),
				events: parseEvents(node),
				items: parseItems(node, lang),
				properties,
				...(userChangedProperties.length > 0 ? { userChangedProperties } : {}),
			};
			result.push(item);
		}
	}
	return result;
}

function parseAttributes(formNode: Record<string, unknown>, lang: string): EdtFormAttributeDto[] {
	const out: EdtFormAttributeDto[] = [];
	for (const rawAttr of asArray(formNode.attributes)) {
		const node = asRecord(rawAttr);
		if (!node) {
			continue;
		}
		const name = trimmedText(node.name);
		const title = pickLocalizedValue(node.title, lang);
		const type = parseTypes(node.valueType ?? node.type);
		const main = trimmedText(node.main) === 'true';

		const columns: EdtFormAttributeDto[] = [];
		for (const rawCol of asArray(node.columns)) {
			const colNode = asRecord(rawCol);
			if (!colNode) {
				continue;
			}
			const colName = trimmedText(colNode.name);
			const colTitle = pickLocalizedValue(colNode.title, lang);
			const colType = parseTypes(colNode.valueType ?? colNode.type);
			columns.push({
				name: colName,
				...(colTitle ? { title: colTitle } : {}),
				type: colType,
			});
		}

		const extInfo = asRecord(Array.isArray(node.extInfo) ? node.extInfo[0] : node.extInfo);
		const extXsi = String(extInfo?.['@_xsi:type'] ?? '').trim();
		const mainTable = extInfo ? trimmedText(extInfo.mainTable) : '';
		const customQuery = extInfo ? trimmedText(extInfo.customQuery) === 'true' : undefined;
		const queryText = extInfo ? rawText(extInfo.queryText) : '';

		let valueListItemTypes: string[] | undefined;
		if (extInfo && (extXsi.endsWith('ValueListExtInfo') || extInfo.itemValueType !== undefined || extInfo.valueType !== undefined)) {
			const itemTypes = parseTypes(extInfo.itemValueType ?? extInfo.valueType).types;
			if (itemTypes.length > 0) {
				valueListItemTypes = itemTypes;
			}
		}

		let extInfoDto: Record<string, unknown> | undefined;
		if (extInfo && extXsi.endsWith('DynamicListExtInfo')) {
			const fields: Array<{ dataPath: string; field: string; title?: string }> = [];
			for (const rawField of asArray(extInfo.fields)) {
				const fRec = asRecord(rawField);
				if (!fRec) {
					continue;
				}
				const dp = trimmedText(fRec.dataPath);
				const fld = trimmedText(fRec.field) || dp;
				const fTitle = pickLocalizedValue(fRec.title, lang);
				if (dp || fld) {
					fields.push({ dataPath: dp, field: fld, ...(fTitle ? { title: fTitle } : {}) });
				}
			}
			const keyFields = asArray(extInfo.keyFields).map((k) => trimmedText(k)).filter(Boolean);
			extInfoDto = {
				xsiType: extXsi,
				...(mainTable ? { mainTable } : {}),
				...(customQuery !== undefined ? { customQuery } : {}),
				...(queryText ? { queryText } : {}),
				...(trimmedText(extInfo.dynamicDataRead) ? { dynamicDataRead: trimmedText(extInfo.dynamicDataRead) === 'true' } : {}),
				...(trimmedText(extInfo.autoFillAvailableFields) ? { autoFillAvailableFields: trimmedText(extInfo.autoFillAvailableFields) === 'true' } : {}),
				...(trimmedText(extInfo.autoSaveUserSettings) ? { autoSaveUserSettings: trimmedText(extInfo.autoSaveUserSettings) === 'true' } : {}),
				...(trimmedText(extInfo.getInvisibleFieldPresentations) ? { getInvisibleFieldPresentations: trimmedText(extInfo.getInvisibleFieldPresentations) === 'true' } : {}),
				...(keyFields.length > 0 ? { keyFields } : {}),
				...(fields.length > 0 ? { fields } : {}),
			};
		}

		out.push({
			name,
			...(title ? { title } : {}),
			type,
			main,
			...(columns.length > 0 ? { columns } : { columns: [] }),
			mainTable,
			...(customQuery !== undefined ? { customQuery } : {}),
			...(queryText ? { queryText } : {}),
			...(valueListItemTypes ? { valueListItemTypes } : {}),
			...(extInfoDto ? { extInfo: extInfoDto } : {}),
		});
	}
	return out;
}

function parseCommands(formNode: Record<string, unknown>, lang: string): EdtFormCommandDto[] {
	const out: EdtFormCommandDto[] = [];
	for (const rawCmd of asArray(formNode.formCommands)) {
		const node = asRecord(rawCmd);
		if (!node) {
			continue;
		}
		const name = trimmedText(node.name);
		const title = pickLocalizedValue(node.title, lang);
		const toolTip = pickLocalizedValue(node.toolTip, lang);
		const rawId = trimmedText(node.id);
		const idNum = rawId && /^-?\d+$/.test(rawId) ? Number.parseInt(rawId, 10) : undefined;

		let action = '';
		let callType = '';
		const actionNode = asRecord(Array.isArray(node.action) ? node.action[0] : node.action);
		if (actionNode) {
			const handlerNode = asRecord(Array.isArray(actionNode.handler) ? actionNode.handler[0] : actionNode.handler);
			if (handlerNode) {
				action = trimmedText(handlerNode.name);
				callType = trimmedText(handlerNode.callType);
			} else {
				action = trimmedText(actionNode.name);
			}
		} else {
			action = trimmedText(node.action);
		}

		const use = parseUserVisible(node.use);
		const shortcut = parseShortcutValue(node.shortcut);
		const picNode = asRecord(Array.isArray(node.picture) ? node.picture[0] : node.picture);
		const picture = picNode ? parsePictureValue(picNode) : trimmedText(node.picture) || undefined;
		const representation = trimmedText(node.representation) || undefined;
		const modifiesStoredDataRaw = trimmedText(node.modifiesStoredData);
		const modifiesStoredData = modifiesStoredDataRaw ? modifiesStoredDataRaw === 'true' : undefined;
		const currentRowUse = trimmedText(node.currentRowUse) || undefined;
		const selectedRowsUse = trimmedText(node.selectedRowsUse) || undefined;
		const comment = rawText(node.comment).trim() || undefined;

		out.push({
			name,
			...(title !== undefined ? { title } : {}),
			...(action ? { action } : {}),
			...(idNum !== undefined ? { id: idNum } : {}),
			...(toolTip !== undefined ? { toolTip } : {}),
			...(use !== undefined ? { use } : {}),
			...(shortcut ? { shortcut } : {}),
			...(picture ? { picture } : {}),
			...(representation ? { representation } : {}),
			...(modifiesStoredData !== undefined ? { modifiesStoredData } : {}),
			...(currentRowUse ? { currentRowUse } : {}),
			...(selectedRowsUse ? { selectedRowsUse } : {}),
			...(comment ? { comment } : {}),
			...(callType ? { callType } : {}),
		});
	}
	return out;
}

function parseParameters(formNode: Record<string, unknown>): EdtFormParameterDto[] {
	const out: EdtFormParameterDto[] = [];
	for (const rawParam of asArray(formNode.parameters)) {
		const node = asRecord(rawParam);
		if (!node) {
			continue;
		}
		const name = trimmedText(node.name);
		const type = parseTypes(node.valueType ?? node.type);
		const key = trimmedText(node.keyParameter) === 'true';
		const comment = rawText(node.comment).trim() || undefined;
		out.push({
			name,
			type,
			key,
			...(comment ? { comment } : {}),
		});
	}
	return out;
}

/**
 * Синхронно разбирает XML-содержимое `Form.form` в `EdtFormContentDto`.
 */
export function parseEdtFormXml(xmlText: string, options: EdtFormParseOptions = {}): EdtFormContentDto {
	const lang = options.lang ?? 'ru';
	const cleaned = xmlText.replace(/^\uFEFF/, '');
	if (!cleaned.trim()) {
		return { sourceFormat: 'edt', items: [], attributes: [], commands: [], parameters: [], events: [] };
	}

	const parsed = FORM_XML_PARSER.parse(cleaned) as Record<string, unknown>;
	const formNode = asRecord(parsed['form:Form'] ?? parsed.Form) ?? {};

	const title = pickLocalizedValue(formNode.title, lang);
	const properties: Record<string, string> = {};
	collectNodeProperties(formNode, 'Form', lang, STRUCTURAL_FORM_KEYS, properties);
	const rootExtInfo = asRecord(Array.isArray(formNode.extInfo) ? formNode.extInfo[0] : formNode.extInfo);
	if (rootExtInfo) {
		collectNodeProperties(rootExtInfo, 'Form', lang, STRUCTURAL_FORM_KEYS, properties);
	}

	const excludedCommands = asArray(formNode.excludedCommands).map((c) => trimmedText(c)).filter(Boolean);
	const items = parseItems(formNode, lang);
	const attributes = parseAttributes(formNode, lang);
	const commands = parseCommands(formNode, lang);
	const parameters = parseParameters(formNode);
	const events = parseEvents(formNode);

	const hasBaseFormElement = 'baseForm' in formNode;
	const rawBelonging = trimmedText(formNode.objectBelonging);
	const objectBelonging: 'Adopted' | 'Own' | undefined =
		rawBelonging === 'Adopted' ? 'Adopted' : rawBelonging === 'Own' ? 'Own' : undefined;

	const dto: EdtFormContentDto = {
		...(title !== undefined ? { title } : {}),
		properties,
		...(excludedCommands.length > 0 ? { excludedCommands } : {}),
		items,
		attributes,
		commands,
		parameters,
		events,
		sourceFormat: 'edt',
		...(objectBelonging ? { objectBelonging } : {}),
		...(hasBaseFormElement ? { isExtensionForm: true } : {}),
	};

	if (options.parseConditionalAppearance && formNode.conditionalAppearance !== undefined) {
		dto.conditionalAppearance = options.parseConditionalAppearance(undefined, formNode.conditionalAppearance);
	}
	if (options.parseCommandInterface && formNode.commandInterface !== undefined) {
		const parsedCi = options.parseCommandInterface(xmlText);
		if (parsedCi && typeof (parsedCi as Promise<unknown>).then !== 'function') {
			dto.commandInterface = parsedCi;
		}
	}

	return dto;
}

async function enrichEdtFormSiblingsFromDisk(
	formFsPath: string,
	dto: EdtFormContentDto,
	xmlText: string,
	options: EdtFormParseOptions = {}
): Promise<EdtFormContentDto> {
	const formDir = path.dirname(formFsPath);

	const caPath = path.join(formDir, 'ConditionalAppearance.dcssca');
	try {
		await fs.access(caPath);
		dto.conditionalAppearancePath = caPath;
		if (options.parseConditionalAppearance) {
			const caXml = await fs.readFile(caPath, 'utf8');
			dto.conditionalAppearance = options.parseConditionalAppearance(caXml, undefined);
		}
	} catch {
		// Нет файла условного оформления
	}

	if (options.parseListSettings && dto.attributes && dto.attributes.length > 0) {
		const listSettings: Record<string, unknown> = {};
		await Promise.all(
			dto.attributes.map(async (attr) => {
				if (!attr.name) {
					return;
				}
				const isDynamicList = attr.type?.types?.some((t) => t === 'DynamicList' || t === 'cfg:DynamicList');
				if (!isDynamicList) {
					return;
				}
				const dcssPath = path.join(formDir, 'Attributes', attr.name, 'ExtInfo', 'ListSettings.dcss');
				try {
					const dcssXml = await fs.readFile(dcssPath, 'utf8');
					listSettings[attr.name] = options.parseListSettings!(dcssXml);
				} catch {
					// Нет файла настроек списка
				}
			})
		);
		if (Object.keys(listSettings).length > 0) {
			dto.dynamicListSettings = listSettings;
		}
	}

	if (options.parseCommandInterface && dto.commandInterface === undefined) {
		dto.commandInterface = await options.parseCommandInterface(xmlText);
	}

	const baseFormPath = path.join(formDir, 'BaseForm', 'Form.form');
	try {
		await fs.access(baseFormPath);
		dto.isExtensionForm = true;
		dto.baseFormPath = baseFormPath;
		if (!dto.objectBelonging) {
			dto.objectBelonging = 'Adopted';
		}
	} catch {
		// Не заимствована через BaseForm/Form.form
	}

	if (options.resolveCfeExtension) {
		const patch = await options.resolveCfeExtension(formFsPath, xmlText, dto);
		if (patch) {
			Object.assign(dto, patch);
		}
	}

	return dto;
}

/**
 * Разбирает уже прочитанный XML `Form.form` вместе с соседними файлами на диске (`ConditionalAppearance.dcssca`,
 * `Attributes/<Attr>/ExtInfo/ListSettings.dcss`, `BaseForm/Form.form`) без повторного чтения `Form.form`.
 */
export async function parseEdtFormXmlWithSiblings(
	formFsPath: string,
	xmlText: string,
	options: EdtFormParseOptions = {}
): Promise<EdtFormContentDto> {
	const dto = parseEdtFormXml(xmlText, { ...options, formPath: formFsPath });
	return enrichEdtFormSiblingsFromDisk(formFsPath, dto, xmlText, options);
}

/**
 * Читает и разбирает `Form.form` с диска вместе с соседними файлами, возвращая также исходный буфер `formXml`.
 */
export async function parseEdtFormFileWithXml(
	formFsPath: string,
	options: EdtFormParseOptions = {}
): Promise<{ readonly dto: EdtFormContentDto; readonly formXml: string }> {
	const formXml = await fs.readFile(formFsPath, 'utf8');
	const dto = await parseEdtFormXmlWithSiblings(formFsPath, formXml, options);
	return { dto, formXml };
}

/**
 * Разбирает `Form.form` с диска вместе с соседними файлами (`ConditionalAppearance.dcssca`,
 * `Attributes/<Attr>/ExtInfo/ListSettings.dcss`, `BaseForm/Form.form`) нативно без вызова Java/JRE.
 */
export async function parseEdtFormFile(
	formFsPath: string,
	options: EdtFormParseOptions = {}
): Promise<EdtFormContentDto> {
	const { dto } = await parseEdtFormFileWithXml(formFsPath, options);
	return dto;
}
