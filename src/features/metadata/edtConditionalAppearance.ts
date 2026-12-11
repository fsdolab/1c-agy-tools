/**
 * Нативный TypeScript-парсер, сериализатор и мутатор условного оформления формы 1C:EDT
 * (`ConditionalAppearance.dcssca` + fallback для встроенной секции `<conditionalAppearance>` в `Form.form`).
 *
 * Clean-room реализация спецификации `DcsV8Serializer` / `FormAppearanceParameters` 1C:EDT 2026.2.
 * @module edtConditionalAppearance
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const DCS_SETTINGS_NS = 'http://v8.1c.ru/8.1/data-composition-system/settings';
export const DCS_CORE_NS = 'http://v8.1c.ru/8.1/data-composition-system/core';

export const CONDITIONAL_APPEARANCE_ROOT_OPEN_TAG =
	'<ConditionalAppearance xmlns="http://v8.1c.ru/8.1/data-composition-system/settings"' +
	' xmlns:xs="http://www.w3.org/2001/XMLSchema"' +
	' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
	' xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core"' +
	' xmlns:style="http://v8.1c.ru/8.1/data/ui/style"' +
	' xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system"' +
	' xmlns:v8="http://v8.1c.ru/8.1/data/core"' +
	' xmlns:v8ui="http://v8.1c.ru/8.1/data/ui"' +
	' xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web"' +
	' xmlns:ent="http://v8.1c.ru/8.1/data/enterprise"' +
	' xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows">';

export const DATA_COMPOSITION_COMPARISON_TYPES = [
	'Equal',
	'NotEqual',
	'Less',
	'LessOrEqual',
	'Greater',
	'GreaterOrEqual',
	'Contains',
	'InList',
	'InListByHierarchy',
	'InHierarchy',
	'NotContains',
	'NotInList',
	'NotInListByHierarchy',
	'NotInHierarchy',
	'Filled',
	'NotFilled',
	'BeginsWith',
	'NotBeginsWith',
	'Like',
	'NotLike',
] as const;

export type DataCompositionComparisonType = (typeof DATA_COMPOSITION_COMPARISON_TYPES)[number];

export type DcsFilterItemsGroupType = 'AndGroup' | 'OrGroup' | 'NotGroup';

export type DcsViewMode = 'Normal' | 'QuickAccess' | 'Inaccessible' | string;

export type DcsConditionalAppearanceUse = 'Use' | 'DontUse' | 'Auto' | string;

export type CanonicalAppearanceParameterKey =
	| 'BackColor'
	| 'TextColor'
	| 'Font'
	| 'Format'
	| 'Visible'
	| 'Enabled'
	| 'ReadOnly'
	| 'Title'
	| 'Text'
	| 'MarkIncomplete'
	| 'MarkNegatives'
	| 'Show';

export const APPEARANCE_PARAMETER_SPEC: ReadonlyArray<{
	readonly canonical: CanonicalAppearanceParameterKey;
	readonly ru: string;
	readonly en: string;
	readonly aliases: readonly string[];
	readonly valueKind: 'color' | 'font' | 'localString' | 'boolean';
}> = [
	{ canonical: 'BackColor', ru: 'ЦветФона', en: 'BackColor', aliases: ['ЦветФона', 'BackColor'], valueKind: 'color' },
	{ canonical: 'TextColor', ru: 'ЦветТекста', en: 'TextColor', aliases: ['ЦветТекста', 'TextColor'], valueKind: 'color' },
	{ canonical: 'Font', ru: 'Шрифт', en: 'Font', aliases: ['Шрифт', 'Font'], valueKind: 'font' },
	{ canonical: 'Format', ru: 'Формат', en: 'Format', aliases: ['Формат', 'Format'], valueKind: 'localString' },
	{ canonical: 'Visible', ru: 'Видимость', en: 'Visible', aliases: ['Видимость', 'Visible'], valueKind: 'boolean' },
	{ canonical: 'Enabled', ru: 'Доступность', en: 'Enabled', aliases: ['Доступность', 'Enabled'], valueKind: 'boolean' },
	{ canonical: 'ReadOnly', ru: 'ТолькоПросмотр', en: 'ReadOnly', aliases: ['ТолькоПросмотр', 'ReadOnly'], valueKind: 'boolean' },
	{ canonical: 'Title', ru: 'Заголовок', en: 'Title', aliases: ['Заголовок', 'Title'], valueKind: 'localString' },
	{ canonical: 'Text', ru: 'Текст', en: 'Text', aliases: ['Текст', 'Text'], valueKind: 'localString' },
	{
		canonical: 'MarkIncomplete',
		ru: 'ОтметкаНезаполненного',
		en: 'MarkIncomplete',
		aliases: ['ОтметкаНезаполненного', 'MarkIncomplete'],
		valueKind: 'boolean',
	},
	{
		canonical: 'MarkNegatives',
		ru: 'ОтметкаОтрицательных',
		en: 'MarkNegatives',
		aliases: ['ОтметкаОтрицательных', 'ВыделятьОтрицательные', 'MarkNegatives'],
		valueKind: 'boolean',
	},
	{ canonical: 'Show', ru: 'Отображать', en: 'Show', aliases: ['Отображать', 'Show'], valueKind: 'boolean' },
];

export interface DcsLocalStringItemDto {
	readonly lang: string;
	readonly content: string;
}

export interface DcsLocalStringValueDto {
	readonly format?: 'localString' | 'string' | 'localFormattedString';
	readonly text: string;
	readonly items?: readonly DcsLocalStringItemDto[];
}

export interface DcsValueListItemDto {
	readonly value?: DcsValueDto;
	readonly presentation?: string;
	readonly checkState?: number;
	readonly id?: number;
	readonly formatPresentationSpecified?: boolean;
	readonly formatPresentation?: string;
	readonly rawXml?: string;
}

export type DcsValueDto =
	| { readonly kind: 'field'; readonly value: string }
	| { readonly kind: 'parameter'; readonly value: string }
	| { readonly kind: 'boolean'; readonly value: boolean }
	| { readonly kind: 'decimal'; readonly value: number | string }
	| { readonly kind: 'string'; readonly value: string }
	| { readonly kind: 'dateTime'; readonly value: string }
	| { readonly kind: 'designTimeValue'; readonly value: string }
	| { readonly kind: 'color'; readonly value: string }
	| {
			readonly kind: 'font';
			readonly ref?: string;
			readonly faceName?: string;
			readonly height?: number;
			readonly bold?: boolean;
			readonly italic?: boolean;
			readonly underline?: boolean;
			readonly strikeout?: boolean;
			readonly fontKind?: string;
			readonly scale?: number;
			readonly rawAttributes?: Readonly<Record<string, string>>;
	  }
	| {
			readonly kind: 'localString';
			readonly text: string;
			readonly items: readonly DcsLocalStringItemDto[];
			readonly formatted?: boolean;
	  }
	| {
			readonly kind: 'valueList';
			readonly valueTypeXml?: string;
			readonly availableValuesXml?: string;
			readonly lastId?: number;
			readonly items: readonly DcsValueListItemDto[];
			readonly rawXml?: string;
	  }
	| {
			readonly kind: 'standardPeriod';
			readonly variant: string;
			readonly startDate?: string;
			readonly endDate?: string;
	  }
	| {
			readonly kind: 'standardBeginningDate';
			readonly variant: string;
			readonly date?: string;
	  }
	| { readonly kind: 'nil' }
	| { readonly kind: 'enum'; readonly xsiType: string; readonly value: string }
	| { readonly kind: 'raw'; readonly xsiType?: string; readonly rawXml: string; readonly text?: string };

export interface DcsFilterItemComparisonDto {
	readonly kind: 'comparison';
	readonly use?: boolean;
	readonly left?: DcsValueDto;
	readonly comparisonType: DataCompositionComparisonType | string;
	readonly right?: DcsValueDto;
	readonly extraRightValues?: readonly DcsValueDto[];
	readonly presentation?: DcsLocalStringValueDto;
	readonly application?: string;
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export interface DcsFilterItemGroupDto {
	readonly kind: 'group';
	readonly use?: boolean;
	readonly groupType: DcsFilterItemsGroupType;
	readonly items: readonly DcsFilterItemDto[];
	readonly presentation?: DcsLocalStringValueDto;
	readonly application?: string;
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export type DcsFilterItemDto = DcsFilterItemComparisonDto | DcsFilterItemGroupDto;

export interface DcsFilterSectionDto {
	readonly items: readonly DcsFilterItemDto[];
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export interface AppearanceSelectionFieldDto {
	readonly use?: boolean;
	readonly field: string;
	readonly unknownXml?: readonly string[];
}

export interface AppearanceParameterValueDto {
	readonly use?: boolean;
	/** Точный ключ параметра из XML (`ЦветФона`, `BackColor`, `ОтметкаНезаполненного`, ...). */
	readonly parameter: string;
	/** Канонический ключ (`BackColor`, `MarkIncomplete`, `MarkNegatives`, ...) при наличии сопоставления. */
	readonly canonicalKey?: CanonicalAppearanceParameterKey;
	readonly value?: DcsValueDto;
	readonly nestedItemsRawXml?: readonly string[];
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly unknownXml?: readonly string[];
}

export interface ConditionalAppearanceItemDto {
	readonly use?: boolean;
	readonly selection: readonly AppearanceSelectionFieldDto[];
	readonly filter?: DcsFilterSectionDto;
	readonly appearance: readonly AppearanceParameterValueDto[];
	readonly presentation?: DcsLocalStringValueDto;
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly useInGroup?: DcsConditionalAppearanceUse;
	readonly useInHierarchicalGroup?: DcsConditionalAppearanceUse;
	readonly useInOverall?: DcsConditionalAppearanceUse;
	readonly useInFieldsHeader?: DcsConditionalAppearanceUse;
	readonly useInHeader?: DcsConditionalAppearanceUse;
	readonly useInParameters?: DcsConditionalAppearanceUse;
	readonly useInFilter?: DcsConditionalAppearanceUse;
	readonly useInResourceFieldsHeader?: DcsConditionalAppearanceUse;
	readonly useInOverallHeader?: DcsConditionalAppearanceUse;
	readonly useInOverallResourceFieldsHeader?: DcsConditionalAppearanceUse;
	readonly unknownXml?: readonly string[];
}

export interface ConditionalAppearanceDocumentDto {
	readonly items: readonly ConditionalAppearanceItemDto[];
	readonly viewMode?: DcsViewMode;
	readonly userSettingID?: string;
	readonly userSettingPresentation?: DcsLocalStringValueDto;
	readonly rootOpenTag?: string;
	readonly unknownXml?: readonly string[];
	readonly source?: 'dcssca' | 'inline' | 'none';
}

export interface XmlElementSlice {
	readonly tagName: string;
	readonly localName: string;
	readonly attrsText: string;
	readonly start: number;
	readonly end: number;
	readonly openTagEnd: number;
	readonly closeTagStart: number;
	readonly selfClosing: boolean;
}

const USE_IN_TAG_NAMES = [
	'useInGroup',
	'useInHierarchicalGroup',
	'useInOverall',
	'useInFieldsHeader',
	'useInHeader',
	'useInParameters',
	'useInFilter',
	'useInResourceFieldsHeader',
	'useInOverallHeader',
	'useInOverallResourceFieldsHeader',
] as const;

/** Экранирует спецсимволы XML в текстовом содержимом. */
export function escapeXmlText(value: string): string {
	return String(value ?? '')
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

/** Экранирует спецсимволы XML в значении атрибута. */
export function escapeXmlAttr(value: string): string {
	return escapeXmlText(value).replaceAll('"', '&quot;');
}

/** Декодирует XML-сущности (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`, `&#...;`). */
export function unescapeXmlText(value: string): string {
	return String(value ?? '').replace(
		/&(lt|gt|quot|apos|amp|#x[0-9a-fA-F]+|#[0-9]+);/g,
		(full, entity: string) => {
			if (entity === 'lt') {return '<';}
			if (entity === 'gt') {return '>';}
			if (entity === 'quot') {return '"';}
			if (entity === 'apos') {return "'";}
			if (entity === 'amp') {return '&';}
			if (entity.startsWith('#x')) {
				const cp = Number.parseInt(entity.slice(2), 16);
				return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
			}
			if (entity.startsWith('#')) {
				const cp = Number.parseInt(entity.slice(1), 10);
				return Number.isFinite(cp) ? String.fromCodePoint(cp) : full;
			}
			return full;
		}
	);
}

export function localXmlTagName(tagName: string): string {
	const colon = tagName.indexOf(':');
	return colon >= 0 ? tagName.slice(colon + 1) : tagName;
}

function findTagEndOutsideQuotes(xml: string, openStart: number): { endIdx: number; selfClosing: boolean } {
	let inQuote: '"' | "'" | null = null;
	for (let i = openStart + 1; i < xml.length; i += 1) {
		const ch = xml[i];
		if (inQuote) {
			if (ch === inQuote) {
				inQuote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			inQuote = ch;
			continue;
		}
		if (ch === '>') {
			const selfClosing = i > openStart && xml[i - 1] === '/';
			return { endIdx: i, selfClosing };
		}
	}
	return { endIdx: -1, selfClosing: false };
}

/**
 * Сканирует только прямых дочерних XML-элементов внутри диапазона `[rangeStart, rangeEnd)`.
 * Корректно пропускает комментарии, CDATA и инструкции обработки.
 */
export function scanDirectXmlChildren(xml: string, rangeStart: number, rangeEnd: number): XmlElementSlice[] {
	const result: XmlElementSlice[] = [];
	const stack: Array<{
		tagName: string;
		localName: string;
		attrsText: string;
		start: number;
		openTagEnd: number;
	}> = [];
	let i = rangeStart;
	while (i < rangeEnd) {
		const lt = xml.indexOf('<', i);
		if (lt < 0 || lt >= rangeEnd) {
			break;
		}
		if (xml.startsWith('<!--', lt)) {
			const commentEnd = xml.indexOf('-->', lt + 4);
			i = commentEnd < 0 ? rangeEnd : commentEnd + 3;
			continue;
		}
		if (xml.startsWith('<![CDATA[', lt)) {
			const cdataEnd = xml.indexOf(']]>', lt + 9);
			i = cdataEnd < 0 ? rangeEnd : cdataEnd + 3;
			continue;
		}
		if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
			const piEnd = xml.indexOf('>', lt + 2);
			i = piEnd < 0 ? rangeEnd : piEnd + 1;
			continue;
		}
		if (xml[lt + 1] === '/') {
			const closeEnd = xml.indexOf('>', lt + 2);
			if (closeEnd < 0 || closeEnd >= rangeEnd) {
				break;
			}
			const closeName = xml.slice(lt + 2, closeEnd).trim();
			const top = stack.pop();
			if (top && stack.length === 0 && (top.tagName === closeName || top.localName === localXmlTagName(closeName))) {
				result.push({
					tagName: top.tagName,
					localName: top.localName,
					attrsText: top.attrsText,
					start: top.start,
					end: closeEnd + 1,
					openTagEnd: top.openTagEnd,
					closeTagStart: lt,
					selfClosing: false,
				});
			}
			i = closeEnd + 1;
			continue;
		}
		const { endIdx, selfClosing } = findTagEndOutsideQuotes(xml, lt);
		if (endIdx < 0 || endIdx >= rangeEnd) {
			break;
		}
		const headerEnd = selfClosing ? endIdx - 1 : endIdx;
		const header = xml.slice(lt + 1, headerEnd).trim();
		const wsMatch = /\s/.exec(header);
		const tagName = wsMatch ? header.slice(0, wsMatch.index) : header;
		const attrsText = wsMatch ? header.slice(wsMatch.index + 1).trim() : '';
		const localName = localXmlTagName(tagName);
		if (selfClosing) {
			if (stack.length === 0) {
				result.push({
					tagName,
					localName,
					attrsText,
					start: lt,
					end: endIdx + 1,
					openTagEnd: endIdx + 1,
					closeTagStart: lt,
					selfClosing: true,
				});
			}
		} else {
			stack.push({
				tagName,
				localName,
				attrsText,
				start: lt,
				openTagEnd: endIdx + 1,
			});
		}
		i = endIdx + 1;
	}
	return result;
}

export function parseXmlAttributes(attrsText: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(attrsText)) !== null) {
		attrs[m[1]] = unescapeXmlText(m[2] ?? m[3] ?? '');
	}
	return attrs;
}

export function getElementInnerText(xml: string, el: XmlElementSlice): string {
	if (el.selfClosing) {
		return '';
	}
	return unescapeXmlText(xml.slice(el.openTagEnd, el.closeTagStart));
}

export function getElementRawXml(xml: string, el: XmlElementSlice): string {
	return xml.slice(el.start, el.end);
}

export function normalizeAppearanceParameterKey(parameter: string): CanonicalAppearanceParameterKey | undefined {
	const trimmed = parameter.trim();
	for (const spec of APPEARANCE_PARAMETER_SPEC) {
		if (spec.aliases.includes(trimmed)) {
			return spec.canonical;
		}
	}
	return undefined;
}

export function toRussianAppearanceParameterKey(key: CanonicalAppearanceParameterKey | string): string {
	for (const spec of APPEARANCE_PARAMETER_SPEC) {
		if (spec.canonical === key || spec.aliases.includes(key)) {
			return spec.ru;
		}
	}
	return key;
}

export function toEnglishAppearanceParameterKey(key: CanonicalAppearanceParameterKey | string): string {
	for (const spec of APPEARANCE_PARAMETER_SPEC) {
		if (spec.canonical === key || spec.aliases.includes(key)) {
			return spec.en;
		}
	}
	return key;
}

export function resolveConditionalAppearancePath(formPath: string): string {
	return path.join(path.dirname(formPath), 'ConditionalAppearance.dcssca');
}

export function detectXmlEol(xml: string): '\r\n' | '\n' {
	return xml.includes('\r\n') ? '\r\n' : '\n';
}

function getXsiType(attrs: Record<string, string>): string | undefined {
	return attrs['xsi:type'] ?? attrs.type;
}

function stripNsPrefix(typeName: string): string {
	const idx = typeName.indexOf(':');
	return idx >= 0 ? typeName.slice(idx + 1) : typeName;
}

export function parseLocalStringValue(xml: string, el: XmlElementSlice): DcsLocalStringValueDto | undefined {
	const attrs = parseXmlAttributes(el.attrsText);
	const xsiType = getXsiType(attrs);
	const localType = xsiType ? stripNsPrefix(xsiType) : '';

	if (localType === 'string') {
		const text = getElementInnerText(xml, el);
		return { format: 'string', text };
	}

	if (el.selfClosing) {
		return { format: 'localString', text: '', items: [] };
	}

	const children = scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);

	if (localType === 'LocalFormattedStringType') {
		const lwsEl = children.find((c) => c.localName === 'lws');
		const items = lwsEl ? readLocalStringItems(xml, lwsEl) : [];
		const text = pickBestLocalText(items);
		return { format: 'localFormattedString', text, items };
	}

	if (children.length === 0) {
		const text = getElementInnerText(xml, el).trim();
		if (!text && localType === 'LocalStringType') {
			return { format: 'localString', text: '', items: [] };
		}
		return text ? { format: 'string', text } : undefined;
	}

	const items = readLocalStringItems(xml, el);
	if (items.length > 0) {
		return {
			format: 'localString',
			text: pickBestLocalText(items),
			items,
		};
	}

	const fallback = getElementInnerText(xml, el).trim();
	return fallback ? { format: 'string', text: fallback } : undefined;
}

function readLocalStringItems(xml: string, container: XmlElementSlice): DcsLocalStringItemDto[] {
	if (container.selfClosing) {
		return [];
	}
	const children = scanDirectXmlChildren(xml, container.openTagEnd, container.closeTagStart);
	const items: DcsLocalStringItemDto[] = [];
	for (const ch of children) {
		if (ch.localName === 'item') {
			const sub = ch.selfClosing ? [] : scanDirectXmlChildren(xml, ch.openTagEnd, ch.closeTagStart);
			const langEl = sub.find((s) => s.localName === 'lang' || s.localName === 'key');
			const contentEl = sub.find((s) => s.localName === 'content' || s.localName === 'value');
			const lang = langEl ? getElementInnerText(xml, langEl) : '';
			const content = contentEl ? getElementInnerText(xml, contentEl) : '';
			if (lang || content) {
				items.push({ lang, content });
			}
		}
	}
	if (items.length === 0) {
		let pendingLang: string | undefined;
		for (const ch of children) {
			if (ch.localName === 'key') {
				pendingLang = getElementInnerText(xml, ch);
			} else if (ch.localName === 'value') {
				items.push({ lang: pendingLang ?? 'ru', content: getElementInnerText(xml, ch) });
				pendingLang = undefined;
			}
		}
	}
	return items;
}

function pickBestLocalText(items: readonly DcsLocalStringItemDto[]): string {
	return (
		items.find((i) => i.lang === 'ru')?.content ??
		items.find((i) => i.lang === 'en')?.content ??
		items.find((i) => i.lang === '')?.content ??
		items[0]?.content ??
		''
	);
}

export function serializeLocalStringElement(
	tagName: string,
	value: DcsLocalStringValueDto | undefined,
	indent: string,
	eol: string,
	skipIfEmpty = false
): string {
	if (!value) {
		return '';
	}
	const items =
		value.items && value.items.length > 0
			? value.items
			: value.text
				? [{ lang: 'ru', content: value.text }]
				: [];

	if (value.format === 'string' && (!value.items || value.items.length === 0)) {
		if (skipIfEmpty && !value.text) {
			return '';
		}
		return `${indent}<${tagName} xsi:type="xs:string">${escapeXmlText(value.text)}</${tagName}>`;
	}

	if (value.format === 'localFormattedString') {
		const innerIndent = `${indent}\t`;
		const lines = [`${indent}<${tagName} xsi:type="v8:LocalFormattedStringType">`];
		if (items.length === 0) {
			lines.push(`${innerIndent}<v8:lws/>`);
		} else {
			lines.push(`${innerIndent}<v8:lws>`);
			for (const item of items) {
				lines.push(`${innerIndent}\t<v8:item>`);
				lines.push(`${innerIndent}\t\t<v8:lang>${escapeXmlText(item.lang)}</v8:lang>`);
				lines.push(`${innerIndent}\t\t<v8:content>${escapeXmlText(item.content)}</v8:content>`);
				lines.push(`${innerIndent}\t</v8:item>`);
			}
			lines.push(`${innerIndent}</v8:lws>`);
		}
		lines.push(`${innerIndent}<v8:formatted>true</v8:formatted>`);
		lines.push(`${indent}</${tagName}>`);
		return lines.join(eol);
	}

	if (items.length === 0 || items.every((i) => !i.content)) {
		if (skipIfEmpty) {
			return '';
		}
		return `${indent}<${tagName} xsi:type="v8:LocalStringType"/>`;
	}

	const lines = [`${indent}<${tagName} xsi:type="v8:LocalStringType">`];
	for (const item of items) {
		lines.push(`${indent}\t<v8:item>`);
		lines.push(`${indent}\t\t<v8:lang>${escapeXmlText(item.lang)}</v8:lang>`);
		lines.push(`${indent}\t\t<v8:content>${escapeXmlText(item.content)}</v8:content>`);
		lines.push(`${indent}\t</v8:item>`);
	}
	lines.push(`${indent}</${tagName}>`);
	return lines.join(eol);
}

export function parseDcsValue(xml: string, el: XmlElementSlice): DcsValueDto {
	const attrs = parseXmlAttributes(el.attrsText);
	if (attrs['xsi:nil'] === 'true') {
		return { kind: 'nil' };
	}
	const xsiType = getXsiType(attrs) ?? '';
	const localType = stripNsPrefix(xsiType);

	if (localType === 'Field') {
		return { kind: 'field', value: getElementInnerText(xml, el) };
	}
	if (localType === 'Parameter') {
		return { kind: 'parameter', value: getElementInnerText(xml, el) };
	}
	if (localType === 'boolean') {
		return { kind: 'boolean', value: getElementInnerText(xml, el).trim() === 'true' };
	}
	if (localType === 'decimal') {
		const raw = getElementInnerText(xml, el).trim();
		const num = Number(raw);
		return { kind: 'decimal', value: raw !== '' && Number.isFinite(num) ? num : raw };
	}
	if (localType === 'string') {
		return { kind: 'string', value: getElementInnerText(xml, el) };
	}
	if (localType === 'dateTime') {
		return { kind: 'dateTime', value: getElementInnerText(xml, el).trim() };
	}
	if (localType === 'DesignTimeValue') {
		return { kind: 'designTimeValue', value: getElementInnerText(xml, el) };
	}
	if (localType === 'Color') {
		return { kind: 'color', value: getElementInnerText(xml, el).trim() };
	}
	if (localType === 'Font') {
		const rawAttributes = { ...attrs };
		delete rawAttributes['xsi:type'];
		delete rawAttributes.type;
		const parsedHeight = attrs.height !== undefined ? Number(attrs.height) : undefined;
		const parsedScale = attrs.scale !== undefined ? Number(attrs.scale) : undefined;
		return {
			kind: 'font',
			...(attrs.ref !== undefined ? { ref: attrs.ref } : {}),
			...(attrs.faceName !== undefined ? { faceName: attrs.faceName } : {}),
			...(parsedHeight !== undefined && Number.isFinite(parsedHeight) ? { height: parsedHeight } : {}),
			...(attrs.bold !== undefined ? { bold: attrs.bold === 'true' } : {}),
			...(attrs.italic !== undefined ? { italic: attrs.italic === 'true' } : {}),
			...(attrs.underline !== undefined ? { underline: attrs.underline === 'true' } : {}),
			...(attrs.strikeout !== undefined ? { strikeout: attrs.strikeout === 'true' } : {}),
			...(attrs.kind !== undefined ? { fontKind: attrs.kind } : {}),
			...(parsedScale !== undefined && Number.isFinite(parsedScale) ? { scale: parsedScale } : {}),
			rawAttributes,
		};
	}
	if (localType === 'LocalStringType' || localType === 'LocalFormattedStringType') {
		const parsed = parseLocalStringValue(xml, el);
		return {
			kind: 'localString',
			text: parsed?.text ?? '',
			items: parsed?.items ?? [],
			...(localType === 'LocalFormattedStringType' ? { formatted: true } : {}),
		};
	}
	if (localType === 'ValueListType') {
		const children = el.selfClosing ? [] : scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);
		const valueTypeEl = children.find((c) => c.localName === 'valueType');
		const availEl = children.find((c) => c.localName === 'availableValues');
		const lastIdEl = children.find((c) => c.localName === 'lastId');
		const listItems: DcsValueListItemDto[] = [];
		for (const itemEl of children.filter((c) => c.localName === 'item')) {
			const sub = itemEl.selfClosing ? [] : scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart);
			const valEl = sub.find((s) => s.localName === 'value');
			const presEl = sub.find((s) => s.localName === 'presentation');
			const chkEl = sub.find((s) => s.localName === 'checkState');
			const idEl = sub.find((s) => s.localName === 'id');
			const fmtSpecEl = sub.find((s) => s.localName === 'formatPresentationSpecified');
			const fmtPresEl = sub.find((s) => s.localName === 'formatPresentation');
			listItems.push({
				...(valEl ? { value: parseDcsValue(xml, valEl) } : {}),
				...(presEl ? { presentation: getElementInnerText(xml, presEl) } : {}),
				...(chkEl ? { checkState: Number(getElementInnerText(xml, chkEl)) } : {}),
				...(idEl ? { id: Number(getElementInnerText(xml, idEl)) } : {}),
				...(fmtSpecEl ? { formatPresentationSpecified: getElementInnerText(xml, fmtSpecEl) === 'true' } : {}),
				...(fmtPresEl ? { formatPresentation: getElementInnerText(xml, fmtPresEl) } : {}),
				rawXml: getElementRawXml(xml, itemEl),
			});
		}
		const lastIdParsed = lastIdEl ? Number(getElementInnerText(xml, lastIdEl)) : undefined;
		return {
			kind: 'valueList',
			...(valueTypeEl ? { valueTypeXml: getElementRawXml(xml, valueTypeEl) } : {}),
			...(availEl ? { availableValuesXml: getElementRawXml(xml, availEl) } : {}),
			...(lastIdParsed !== undefined && Number.isFinite(lastIdParsed) ? { lastId: lastIdParsed } : {}),
			items: listItems,
			rawXml: getElementRawXml(xml, el),
		};
	}
	if (localType === 'StandardPeriod') {
		const children = el.selfClosing ? [] : scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);
		const variantEl = children.find((c) => c.localName === 'variant');
		const startEl = children.find((c) => c.localName === 'startDate');
		const endEl = children.find((c) => c.localName === 'endDate');
		return {
			kind: 'standardPeriod',
			variant: variantEl ? getElementInnerText(xml, variantEl) : 'Custom',
			...(startEl ? { startDate: getElementInnerText(xml, startEl) } : {}),
			...(endEl ? { endDate: getElementInnerText(xml, endEl) } : {}),
		};
	}
	if (localType === 'StandardBeginningDate') {
		const children = el.selfClosing ? [] : scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);
		const variantEl = children.find((c) => c.localName === 'variant');
		const dateEl = children.find((c) => c.localName === 'date');
		return {
			kind: 'standardBeginningDate',
			variant: variantEl ? getElementInnerText(xml, variantEl) : 'Custom',
			...(dateEl ? { date: getElementInnerText(xml, dateEl) } : {}),
		};
	}
	if (
		xsiType.startsWith('v8ui:') ||
		xsiType.startsWith('ent:') ||
		xsiType.startsWith('dcsset:') ||
		xsiType.startsWith('dcscor:') ||
		xsiType.startsWith('mxl:')
	) {
		const children = el.selfClosing ? [] : scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);
		if (children.length === 0) {
			return { kind: 'enum', xsiType, value: getElementInnerText(xml, el).trim() };
		}
	}

	return {
		kind: 'raw',
		...(xsiType ? { xsiType } : {}),
		rawXml: getElementRawXml(xml, el),
		...(el.selfClosing ? {} : { text: getElementInnerText(xml, el) }),
	};
}

export function serializeDcsValue(
	tagName: string,
	value: DcsValueDto,
	indent: string,
	eol: string
): string {
	switch (value.kind) {
		case 'nil':
			return `${indent}<${tagName} xsi:nil="true"/>`;
		case 'field':
			return value.value
				? `${indent}<${tagName} xsi:type="dcscor:Field">${escapeXmlText(value.value)}</${tagName}>`
				: `${indent}<${tagName} xsi:type="dcscor:Field"/>`;
		case 'parameter':
			return `${indent}<${tagName} xsi:type="dcscor:Parameter">${escapeXmlText(value.value)}</${tagName}>`;
		case 'boolean':
			return `${indent}<${tagName} xsi:type="xs:boolean">${value.value ? 'true' : 'false'}</${tagName}>`;
		case 'decimal':
			return `${indent}<${tagName} xsi:type="xs:decimal">${escapeXmlText(String(value.value))}</${tagName}>`;
		case 'string':
			return value.value
				? `${indent}<${tagName} xsi:type="xs:string">${escapeXmlText(value.value)}</${tagName}>`
				: `${indent}<${tagName} xsi:type="xs:string"/>`;
		case 'dateTime':
			return `${indent}<${tagName} xsi:type="xs:dateTime">${escapeXmlText(value.value)}</${tagName}>`;
		case 'designTimeValue':
			return `${indent}<${tagName} xsi:type="dcscor:DesignTimeValue">${escapeXmlText(value.value)}</${tagName}>`;
		case 'color':
			return `${indent}<${tagName} xsi:type="v8ui:Color">${escapeXmlText(value.value || 'auto')}</${tagName}>`;
		case 'font': {
			const attrs: string[] = ['xsi:type="v8ui:Font"'];
			const used = new Set<string>();
			if (value.ref !== undefined) {
				attrs.push(`ref="${escapeXmlAttr(value.ref)}"`);
				used.add('ref');
			}
			if (value.faceName !== undefined) {
				attrs.push(`faceName="${escapeXmlAttr(value.faceName)}"`);
				used.add('faceName');
			}
			if (value.height !== undefined) {
				attrs.push(`height="${escapeXmlAttr(String(value.height))}"`);
				used.add('height');
			}
			if (value.bold !== undefined) {
				attrs.push(`bold="${value.bold ? 'true' : 'false'}"`);
				used.add('bold');
			}
			if (value.italic !== undefined) {
				attrs.push(`italic="${value.italic ? 'true' : 'false'}"`);
				used.add('italic');
			}
			if (value.underline !== undefined) {
				attrs.push(`underline="${value.underline ? 'true' : 'false'}"`);
				used.add('underline');
			}
			if (value.strikeout !== undefined) {
				attrs.push(`strikeout="${value.strikeout ? 'true' : 'false'}"`);
				used.add('strikeout');
			}
			if (value.fontKind !== undefined) {
				attrs.push(`kind="${escapeXmlAttr(value.fontKind)}"`);
				used.add('kind');
			}
			if (value.scale !== undefined) {
				attrs.push(`scale="${escapeXmlAttr(String(value.scale))}"`);
				used.add('scale');
			}
			if (value.rawAttributes) {
				for (const [k, v] of Object.entries(value.rawAttributes)) {
					if (!used.has(k) && k !== 'xsi:type' && k !== 'type') {
						attrs.push(`${k}="${escapeXmlAttr(v)}"`);
					}
				}
			}
			return `${indent}<${tagName} ${attrs.join(' ')}/>`;
		}
		case 'localString':
			return serializeLocalStringElement(
				tagName,
				{
					format: value.formatted ? 'localFormattedString' : 'localString',
					text: value.text,
					items: value.items,
				},
				indent,
				eol,
				false
			);
		case 'valueList': {
			const sub = `${indent}\t`;
			const lines = [`${indent}<${tagName} xsi:type="v8:ValueListType">`];
			if (value.valueTypeXml) {
				lines.push(reindentBlock(value.valueTypeXml, sub, eol));
			} else {
				lines.push(`${sub}<v8:valueType/>`);
			}
			if (value.availableValuesXml) {
				lines.push(reindentBlock(value.availableValuesXml, sub, eol));
			}
			const lastId = value.lastId ?? (value.items.length > 0 ? value.items.length - 1 : -1);
			lines.push(`${sub}<v8:lastId xsi:type="xs:decimal">${lastId}</v8:lastId>`);
			for (let idx = 0; idx < value.items.length; idx += 1) {
				const item = value.items[idx];
				if (item.rawXml && item.value === undefined) {
					lines.push(reindentBlock(item.rawXml, sub, eol));
				} else {
					lines.push(`${sub}<v8:item>`);
					if (item.value) {
						lines.push(serializeDcsValue('v8:value', item.value, `${sub}\t`, eol));
					}
					if (item.presentation) {
						lines.push(`${sub}\t<v8:presentation>${escapeXmlText(item.presentation)}</v8:presentation>`);
					}
					if (item.checkState !== undefined && item.checkState !== 0) {
						lines.push(`${sub}\t<v8:checkState>${item.checkState}</v8:checkState>`);
					}
					lines.push(`${sub}\t<v8:id xsi:type="xs:decimal">${item.id ?? idx}</v8:id>`);
					if (item.formatPresentationSpecified) {
						lines.push(`${sub}\t<v8:formatPresentationSpecified>true</v8:formatPresentationSpecified>`);
					}
					if (item.formatPresentation) {
						lines.push(`${sub}\t<v8:formatPresentation>${escapeXmlText(item.formatPresentation)}</v8:formatPresentation>`);
					}
					lines.push(`${sub}</v8:item>`);
				}
			}
			lines.push(`${indent}</${tagName}>`);
			return lines.join(eol);
		}
		case 'standardPeriod': {
			const sub = `${indent}\t`;
			const lines = [
				`${indent}<${tagName} xsi:type="v8:StandardPeriod">`,
				`${sub}<v8:variant xsi:type="v8:StandardPeriodVariant">${escapeXmlText(value.variant)}</v8:variant>`,
			];
			if (value.startDate) {
				lines.push(`${sub}<v8:startDate>${escapeXmlText(value.startDate)}</v8:startDate>`);
			}
			if (value.endDate) {
				lines.push(`${sub}<v8:endDate>${escapeXmlText(value.endDate)}</v8:endDate>`);
			}
			lines.push(`${indent}</${tagName}>`);
			return lines.join(eol);
		}
		case 'standardBeginningDate': {
			const sub = `${indent}\t`;
			const lines = [
				`${indent}<${tagName} xsi:type="v8:StandardBeginningDate">`,
				`${sub}<v8:variant xsi:type="v8:StandardBeginningDateVariant">${escapeXmlText(value.variant)}</v8:variant>`,
			];
			if (value.date) {
				lines.push(`${sub}<v8:date>${escapeXmlText(value.date)}</v8:date>`);
			}
			lines.push(`${indent}</${tagName}>`);
			return lines.join(eol);
		}
		case 'enum':
			return `${indent}<${tagName} xsi:type="${escapeXmlAttr(value.xsiType)}">${escapeXmlText(value.value)}</${tagName}>`;
		case 'raw':
			return rewriteRawTagName(value.rawXml, tagName, indent, eol);
	}
}

export function reindentBlock(rawXml: string, targetIndent: string, eol: string): string {
	const lines = rawXml.replace(/\r\n/g, '\n').split('\n');
	if (lines.length === 0) {
		return '';
	}
	const nonEmpty = lines.slice(1).filter((l) => l.trim().length > 0);
	const minIndent = nonEmpty.reduce((min, line) => {
		const m = /^[\t ]*/.exec(line);
		const len = m ? m[0].length : 0;
		return Math.min(min, len);
	}, Number.POSITIVE_INFINITY);
	const stripLen = Number.isFinite(minIndent) ? minIndent : 0;
	return lines
		.map((line, idx) => {
			if (idx === 0) {
				return `${targetIndent}${line.trimStart()}`;
			}
			if (!line.trim()) {
				return '';
			}
			const stripped = line.slice(Math.min(stripLen, line.search(/\S|$/)));
			return `${targetIndent}${stripped}`;
		})
		.join(eol);
}

function rewriteRawTagName(rawXml: string, expectedTagName: string, targetIndent: string, eol: string): string {
	const trimmed = rawXml.trim();
	const openMatch = /^<([^\s/>]+)/.exec(trimmed);
	if (!openMatch) {
		return `${targetIndent}${trimmed}`;
	}
	const actualTag = openMatch[1];
	let rewritten = trimmed;
	if (actualTag !== expectedTagName) {
		rewritten = rewritten.replace(new RegExp(`^<${escapeRegExp(actualTag)}\\b`), `<${expectedTagName}`);
		if (!rewritten.endsWith('/>')) {
			rewritten = rewritten.replace(new RegExp(`</${escapeRegExp(actualTag)}>$`), `</${expectedTagName}>`);
		}
	}
	return reindentBlock(rewritten, targetIndent, eol);
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseFilterItem(xml: string, el: XmlElementSlice): DcsFilterItemDto {
	const attrs = parseXmlAttributes(el.attrsText);
	const xsiType = stripNsPrefix(getXsiType(attrs) ?? '');
	const children = el.selfClosing ? [] : scanDirectXmlChildren(xml, el.openTagEnd, el.closeTagStart);

	if (xsiType === 'FilterItemGroup') {
		let use: boolean | undefined;
		let groupType: DcsFilterItemsGroupType = 'AndGroup';
		const nested: DcsFilterItemDto[] = [];
		let presentation: DcsLocalStringValueDto | undefined;
		let application: string | undefined;
		let viewMode: DcsViewMode | undefined;
		let userSettingID: string | undefined;
		let userSettingPresentation: DcsLocalStringValueDto | undefined;
		const unknownXml: string[] = [];

		for (const ch of children) {
			switch (ch.localName) {
				case 'use':
					use = getElementInnerText(xml, ch).trim() !== 'false';
					break;
				case 'groupType': {
					const raw = getElementInnerText(xml, ch).trim();
					if (raw === 'OrGroup' || raw === 'NotGroup' || raw === 'AndGroup') {
						groupType = raw;
					}
					break;
				}
				case 'item':
				case 'items':
					nested.push(parseFilterItem(xml, ch));
					break;
				case 'presentation':
					presentation = parseLocalStringValue(xml, ch);
					break;
				case 'application':
					application = getElementInnerText(xml, ch).trim();
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}

		return {
			kind: 'group',
			...(use === false ? { use: false } : {}),
			groupType,
			items: nested,
			...(presentation ? { presentation } : {}),
			...(application ? { application } : {}),
			...(viewMode ? { viewMode } : {}),
			...(userSettingID ? { userSettingID } : {}),
			...(userSettingPresentation ? { userSettingPresentation } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		};
	}

	let use: boolean | undefined;
	let left: DcsValueDto | undefined;
	let comparisonType: string = 'Equal';
	const rights: DcsValueDto[] = [];
	let presentation: DcsLocalStringValueDto | undefined;
	let application: string | undefined;
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	for (const ch of children) {
		switch (ch.localName) {
			case 'use':
				use = getElementInnerText(xml, ch).trim() !== 'false';
				break;
			case 'left':
				left = parseDcsValue(xml, ch);
				break;
			case 'comparisonType':
				comparisonType = getElementInnerText(xml, ch).trim() || 'Equal';
				break;
			case 'right':
				rights.push(parseDcsValue(xml, ch));
				break;
			case 'presentation':
				presentation = parseLocalStringValue(xml, ch);
				break;
			case 'application':
				application = getElementInnerText(xml, ch).trim();
				break;
			case 'viewMode':
				viewMode = getElementInnerText(xml, ch).trim();
				break;
			case 'userSettingID':
				userSettingID = getElementInnerText(xml, ch).trim();
				break;
			case 'userSettingPresentation':
				userSettingPresentation = parseLocalStringValue(xml, ch);
				break;
			default:
				unknownXml.push(getElementRawXml(xml, ch));
				break;
		}
	}

	return {
		kind: 'comparison',
		...(use === false ? { use: false } : {}),
		...(left ? { left } : {}),
		comparisonType,
		...(rights.length > 0 ? { right: rights[0] } : {}),
		...(rights.length > 1 ? { extraRightValues: rights.slice(1) } : {}),
		...(presentation ? { presentation } : {}),
		...(application ? { application } : {}),
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

export function parseDcsFilterSection(xml: string, filterEl: XmlElementSlice): DcsFilterSectionDto {
	const items: DcsFilterItemDto[] = [];
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	if (!filterEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, filterEl.openTagEnd, filterEl.closeTagStart)) {
			switch (ch.localName) {
				case 'item':
				case 'items':
					items.push(parseFilterItem(xml, ch));
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
	}

	return {
		items,
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

function serializeFilterItem(item: DcsFilterItemDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	if (item.kind === 'group') {
		const lines = [
			`${indent}<item xsi:type="FilterItemGroup">`,
			...(item.use === false ? [`${sub}<use>false</use>`] : []),
			`${sub}<groupType>${escapeXmlText(item.groupType)}</groupType>`,
			...item.items.map((nested) => serializeFilterItem(nested, sub, eol)),
		];
		if (item.presentation) {
			const pres = serializeLocalStringElement('presentation', item.presentation, sub, eol, true);
			if (pres) {
				lines.push(pres);
			}
		}
		if (item.application && item.application !== 'Items') {
			lines.push(`${sub}<application>${escapeXmlText(item.application)}</application>`);
		}
		if (item.viewMode && item.viewMode !== 'QuickAccess') {
			lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
		}
		if (item.userSettingID) {
			lines.push(`${sub}<userSettingID>${escapeXmlText(item.userSettingID)}</userSettingID>`);
		}
		if (item.userSettingPresentation) {
			const usp = serializeLocalStringElement('userSettingPresentation', item.userSettingPresentation, sub, eol, true);
			if (usp) {
				lines.push(usp);
			}
		}
		for (const raw of item.unknownXml ?? []) {
			lines.push(reindentBlock(raw, sub, eol));
		}
		lines.push(`${indent}</item>`);
		return lines.join(eol);
	}

	const lines = [
		`${indent}<item xsi:type="FilterItemComparison">`,
		...(item.use === false ? [`${sub}<use>false</use>`] : []),
	];
	if (item.left) {
		lines.push(serializeDcsValue('left', item.left, sub, eol));
	}
	lines.push(`${sub}<comparisonType>${escapeXmlText(item.comparisonType)}</comparisonType>`);
	const allRights: DcsValueDto[] = [
		...(item.right ? [item.right] : []),
		...(item.extraRightValues ?? []),
	];
	if (allRights.length > 0) {
		for (const r of allRights) {
			lines.push(serializeDcsValue('right', r, sub, eol));
		}
	} else if (item.comparisonType === 'InList' || item.comparisonType === 'NotInList') {
		lines.push(
			serializeDcsValue('right', { kind: 'valueList', lastId: -1, items: [] }, sub, eol)
		);
	}
	if (item.presentation) {
		const pres = serializeLocalStringElement('presentation', item.presentation, sub, eol, true);
		if (pres) {
			lines.push(pres);
		}
	}
	if (item.application && item.application !== 'Items') {
		lines.push(`${sub}<application>${escapeXmlText(item.application)}</application>`);
	}
	if (item.viewMode && item.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
	}
	if (item.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(item.userSettingID)}</userSettingID>`);
	}
	if (item.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', item.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

export function serializeDcsFilterSection(
	filter: DcsFilterSectionDto | undefined,
	indent: string,
	eol: string,
	emitEmptyElement = false
): string {
	const hasMeta =
		Boolean(filter?.viewMode && filter.viewMode !== 'QuickAccess') ||
		Boolean(filter?.userSettingID) ||
		Boolean(filter?.userSettingPresentation?.text || filter?.userSettingPresentation?.items?.length) ||
		Boolean(filter?.unknownXml?.length);
	if (!filter || (filter.items.length === 0 && !hasMeta)) {
		return emitEmptyElement ? `${indent}<filter/>` : '';
	}
	const sub = `${indent}\t`;
	const lines = [`${indent}<filter>`];
	for (const item of filter.items) {
		lines.push(serializeFilterItem(item, sub, eol));
	}
	if (filter.viewMode && filter.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(filter.viewMode)}</viewMode>`);
	}
	if (filter.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(filter.userSettingID)}</userSettingID>`);
	}
	if (filter.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', filter.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of filter.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</filter>`);
	return lines.join(eol);
}

function parseAppearanceSelection(xml: string, selEl: XmlElementSlice): AppearanceSelectionFieldDto[] {
	if (selEl.selfClosing) {
		return [];
	}
	const result: AppearanceSelectionFieldDto[] = [];
	for (const itemEl of scanDirectXmlChildren(xml, selEl.openTagEnd, selEl.closeTagStart)) {
		if (itemEl.localName !== 'item' && itemEl.localName !== 'items') {
			continue;
		}
		if (itemEl.selfClosing) {
			continue;
		}
		let use: boolean | undefined;
		let field = '';
		const unknownXml: string[] = [];
		for (const ch of scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart)) {
			if (ch.localName === 'use') {
				use = getElementInnerText(xml, ch).trim() !== 'false';
			} else if (ch.localName === 'field') {
				field = getElementInnerText(xml, ch).trim();
			} else {
				unknownXml.push(getElementRawXml(xml, ch));
			}
		}
		if (field || unknownXml.length > 0) {
			result.push({
				...(use === false ? { use: false } : {}),
				field,
				...(unknownXml.length > 0 ? { unknownXml } : {}),
			});
		}
	}
	return result;
}

function parseAppearanceSection(xml: string, appEl: XmlElementSlice): AppearanceParameterValueDto[] {
	if (appEl.selfClosing) {
		return [];
	}
	const result: AppearanceParameterValueDto[] = [];
	for (const itemEl of scanDirectXmlChildren(xml, appEl.openTagEnd, appEl.closeTagStart)) {
		if (itemEl.localName !== 'item' && itemEl.localName !== 'items') {
			continue;
		}
		if (itemEl.selfClosing) {
			continue;
		}
		let use: boolean | undefined;
		let parameter = '';
		let value: DcsValueDto | undefined;
		const nestedItemsRawXml: string[] = [];
		let viewMode: DcsViewMode | undefined;
		let userSettingID: string | undefined;
		let userSettingPresentation: DcsLocalStringValueDto | undefined;
		const unknownXml: string[] = [];

		for (const ch of scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart)) {
			switch (ch.localName) {
				case 'use':
					use = getElementInnerText(xml, ch).trim() !== 'false';
					break;
				case 'parameter':
					parameter = getElementInnerText(xml, ch).trim();
					break;
				case 'value':
					value = parseDcsValue(xml, ch);
					break;
				case 'item':
					nestedItemsRawXml.push(getElementRawXml(xml, ch));
					break;
				case 'viewMode':
					viewMode = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingID':
					userSettingID = getElementInnerText(xml, ch).trim();
					break;
				case 'userSettingPresentation':
					userSettingPresentation = parseLocalStringValue(xml, ch);
					break;
				default:
					unknownXml.push(getElementRawXml(xml, ch));
					break;
			}
		}
		const canonicalKey = normalizeAppearanceParameterKey(parameter);
		result.push({
			...(use === false ? { use: false } : {}),
			parameter,
			...(canonicalKey ? { canonicalKey } : {}),
			...(value ? { value } : {}),
			...(nestedItemsRawXml.length > 0 ? { nestedItemsRawXml } : {}),
			...(viewMode ? { viewMode } : {}),
			...(userSettingID ? { userSettingID } : {}),
			...(userSettingPresentation ? { userSettingPresentation } : {}),
			...(unknownXml.length > 0 ? { unknownXml } : {}),
		});
	}
	return result;
}

function parseConditionalAppearanceItem(xml: string, itemEl: XmlElementSlice): ConditionalAppearanceItemDto {
	if (itemEl.selfClosing) {
		return { selection: [], appearance: [] };
	}
	let use: boolean | undefined;
	let selection: AppearanceSelectionFieldDto[] = [];
	let filter: DcsFilterSectionDto | undefined;
	let appearance: AppearanceParameterValueDto[] = [];
	let presentation: DcsLocalStringValueDto | undefined;
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const useInFlags: Record<string, string> = {};
	const unknownXml: string[] = [];

	for (const ch of scanDirectXmlChildren(xml, itemEl.openTagEnd, itemEl.closeTagStart)) {
		if (ch.localName === 'use') {
			use = getElementInnerText(xml, ch).trim() !== 'false';
		} else if (ch.localName === 'selection') {
			selection = parseAppearanceSelection(xml, ch);
		} else if (ch.localName === 'filter') {
			filter = parseDcsFilterSection(xml, ch);
		} else if (ch.localName === 'appearance') {
			appearance = parseAppearanceSection(xml, ch);
		} else if (ch.localName === 'presentation') {
			presentation = parseLocalStringValue(xml, ch);
		} else if (ch.localName === 'viewMode') {
			viewMode = getElementInnerText(xml, ch).trim();
		} else if (ch.localName === 'userSettingID') {
			userSettingID = getElementInnerText(xml, ch).trim();
		} else if (ch.localName === 'userSettingPresentation') {
			userSettingPresentation = parseLocalStringValue(xml, ch);
		} else if ((USE_IN_TAG_NAMES as readonly string[]).includes(ch.localName)) {
			useInFlags[ch.localName] = getElementInnerText(xml, ch).trim();
		} else {
			unknownXml.push(getElementRawXml(xml, ch));
		}
	}

	return {
		...(use === false ? { use: false } : {}),
		selection,
		...(filter ? { filter } : {}),
		appearance,
		...(presentation ? { presentation } : {}),
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...useInFlags,
		...(unknownXml.length > 0 ? { unknownXml } : {}),
	};
}

/**
 * Разбирает содержимое `<ConditionalAppearance>` (из `.dcssca` или встроенного `<conditionalAppearance>`).
 */
export function parseConditionalAppearanceElement(
	xml: string,
	rootEl: XmlElementSlice,
	source: 'dcssca' | 'inline' = 'dcssca'
): ConditionalAppearanceDocumentDto {
	const rootOpenTag = xml.slice(rootEl.start, rootEl.openTagEnd);
	const items: ConditionalAppearanceItemDto[] = [];
	let viewMode: DcsViewMode | undefined;
	let userSettingID: string | undefined;
	let userSettingPresentation: DcsLocalStringValueDto | undefined;
	const unknownXml: string[] = [];

	if (!rootEl.selfClosing) {
		for (const ch of scanDirectXmlChildren(xml, rootEl.openTagEnd, rootEl.closeTagStart)) {
			if (ch.localName === 'item' || ch.localName === 'items') {
				items.push(parseConditionalAppearanceItem(xml, ch));
			} else if (ch.localName === 'viewMode') {
				viewMode = getElementInnerText(xml, ch).trim();
			} else if (ch.localName === 'userSettingID') {
				userSettingID = getElementInnerText(xml, ch).trim();
			} else if (ch.localName === 'userSettingPresentation') {
				userSettingPresentation = parseLocalStringValue(xml, ch);
			} else {
				unknownXml.push(getElementRawXml(xml, ch));
			}
		}
	}

	return {
		items,
		...(viewMode ? { viewMode } : {}),
		...(userSettingID ? { userSettingID } : {}),
		...(userSettingPresentation ? { userSettingPresentation } : {}),
		...(source === 'dcssca' && !rootEl.selfClosing ? { rootOpenTag } : {}),
		...(unknownXml.length > 0 ? { unknownXml } : {}),
		source,
	};
}

/** Разбирает файл `ConditionalAppearance.dcssca`. */
export function parseConditionalAppearanceXml(dcsscaXml: string): ConditionalAppearanceDocumentDto {
	const top = scanDirectXmlChildren(dcsscaXml, 0, dcsscaXml.length);
	const root = top.find((el) => el.localName === 'ConditionalAppearance' || el.localName === 'conditionalAppearance');
	if (!root) {
		return { items: [], source: 'none' };
	}
	return parseConditionalAppearanceElement(dcsscaXml, root, 'dcssca');
}

/** Fallback: читает встроенный `<conditionalAppearance>` из `Form.form` (если нет `.dcssca`). */
export function parseInlineConditionalAppearanceFromFormXml(formXml: string): ConditionalAppearanceDocumentDto {
	const top = scanDirectXmlChildren(formXml, 0, formXml.length);
	const formRoot = top.find((el) => el.localName === 'Form') ?? top[0];
	if (!formRoot || formRoot.selfClosing) {
		return { items: [], source: 'none' };
	}
	const children = scanDirectXmlChildren(formXml, formRoot.openTagEnd, formRoot.closeTagStart);
	const caEl = children.find((el) => el.localName === 'conditionalAppearance' || el.localName === 'ConditionalAppearance');
	if (!caEl) {
		return { items: [], source: 'none' };
	}
	return parseConditionalAppearanceElement(formXml, caEl, 'inline');
}

function serializeAppearanceParameterValue(param: AppearanceParameterValueDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	const paramKey =
		param.parameter.trim() ||
		(param.canonicalKey ? toRussianAppearanceParameterKey(param.canonicalKey) : '');
	const lines = [
		`${indent}<dcscor:item xsi:type="SettingsParameterValue">`,
		...(param.use === false ? [`${sub}<dcscor:use>false</dcscor:use>`] : []),
		`${sub}<dcscor:parameter>${escapeXmlText(paramKey)}</dcscor:parameter>`,
	];
	if (param.value) {
		lines.push(serializeDcsValue('dcscor:value', param.value, sub, eol));
	}
	for (const nested of param.nestedItemsRawXml ?? []) {
		lines.push(reindentBlock(nested, sub, eol));
	}
	if (param.viewMode && param.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(param.viewMode)}</viewMode>`);
	}
	if (param.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(param.userSettingID)}</userSettingID>`);
	}
	if (param.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', param.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of param.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</dcscor:item>`);
	return lines.join(eol);
}

function serializeConditionalAppearanceItem(item: ConditionalAppearanceItemDto, indent: string, eol: string): string {
	const sub = `${indent}\t`;
	const lines = [`${indent}<item>`];
	// 1. <use>false</use> (omitted when true)
	if (item.use === false) {
		lines.push(`${sub}<use>false</use>`);
	}
	// 2. <selection>
	if (item.selection.length === 0) {
		lines.push(`${sub}<selection/>`);
	} else {
		lines.push(`${sub}<selection>`);
		for (const sel of item.selection) {
			lines.push(`${sub}\t<item>`);
			if (sel.use === false) {
				lines.push(`${sub}\t\t<use>false</use>`);
			}
			lines.push(`${sub}\t\t<field>${escapeXmlText(sel.field)}</field>`);
			for (const raw of sel.unknownXml ?? []) {
				lines.push(reindentBlock(raw, `${sub}\t\t`, eol));
			}
			lines.push(`${sub}\t</item>`);
		}
		lines.push(`${sub}</selection>`);
	}
	// 3. <filter>
	lines.push(serializeDcsFilterSection(item.filter, sub, eol, true));
	// 4. <appearance>
	if (item.appearance.length === 0) {
		lines.push(`${sub}<appearance/>`);
	} else {
		lines.push(`${sub}<appearance>`);
		for (const p of item.appearance) {
			lines.push(serializeAppearanceParameterValue(p, `${sub}\t`, eol));
		}
		lines.push(`${sub}</appearance>`);
	}
	// 5. <presentation>
	if (item.presentation) {
		const pres = serializeLocalStringElement('presentation', item.presentation, sub, eol, true);
		if (pres) {
			lines.push(pres);
		}
	}
	// 6. <viewMode>, <userSettingID>, <userSettingPresentation>
	if (item.viewMode && item.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(item.viewMode)}</viewMode>`);
	}
	if (item.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(item.userSettingID)}</userSettingID>`);
	}
	if (item.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', item.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	// 7. <useIn*> (omitted when default 'Use' or undefined)
	for (const tag of USE_IN_TAG_NAMES) {
		const val = item[tag];
		if (val && val !== 'Use') {
			lines.push(`${sub}<${tag}>${escapeXmlText(val)}</${tag}>`);
		}
	}
	// 8. Unknown preserved elements
	for (const raw of item.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</item>`);
	return lines.join(eol);
}

/**
 * Сериализует внутренний блок `<conditionalAppearance>...</conditionalAppearance>` (для `ListSettings.dcss`).
 */
export function serializeConditionalAppearanceSection(
	doc: ConditionalAppearanceDocumentDto | undefined,
	indent: string,
	eol: string,
	emitEmptyElement = false
): string {
	const hasMeta =
		Boolean(doc?.viewMode && doc.viewMode !== 'QuickAccess') ||
		Boolean(doc?.userSettingID) ||
		Boolean(doc?.userSettingPresentation?.text || doc?.userSettingPresentation?.items?.length) ||
		Boolean(doc?.unknownXml?.length);
	if (!doc || (doc.items.length === 0 && !hasMeta)) {
		return emitEmptyElement ? `${indent}<conditionalAppearance/>` : '';
	}
	const sub = `${indent}\t`;
	const lines = [`${indent}<conditionalAppearance>`];
	for (const item of doc.items) {
		lines.push(serializeConditionalAppearanceItem(item, sub, eol));
	}
	if (doc.viewMode && doc.viewMode !== 'QuickAccess') {
		lines.push(`${sub}<viewMode>${escapeXmlText(doc.viewMode)}</viewMode>`);
	}
	if (doc.userSettingID) {
		lines.push(`${sub}<userSettingID>${escapeXmlText(doc.userSettingID)}</userSettingID>`);
	}
	if (doc.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', doc.userSettingPresentation, sub, eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of doc.unknownXml ?? []) {
		lines.push(reindentBlock(raw, sub, eol));
	}
	lines.push(`${indent}</conditionalAppearance>`);
	return lines.join(eol);
}

/** Сериализует полный XML файла `ConditionalAppearance.dcssca`. */
export function serializeConditionalAppearanceXml(
	doc: ConditionalAppearanceDocumentDto,
	options?: { readonly eol?: '\n' | '\r\n' }
): string {
	const eol = options?.eol ?? '\r\n';
	const openTag = doc.rootOpenTag?.trim().startsWith('<ConditionalAppearance')
		? doc.rootOpenTag.trim()
		: CONDITIONAL_APPEARANCE_ROOT_OPEN_TAG;

	const lines = ['<?xml version="1.0" encoding="UTF-8"?>', openTag];
	for (const item of doc.items) {
		lines.push(serializeConditionalAppearanceItem(item, '\t', eol));
	}
	if (doc.viewMode && doc.viewMode !== 'QuickAccess') {
		lines.push(`\t<viewMode>${escapeXmlText(doc.viewMode)}</viewMode>`);
	}
	if (doc.userSettingID) {
		lines.push(`\t<userSettingID>${escapeXmlText(doc.userSettingID)}</userSettingID>`);
	}
	if (doc.userSettingPresentation) {
		const usp = serializeLocalStringElement('userSettingPresentation', doc.userSettingPresentation, '\t', eol, true);
		if (usp) {
			lines.push(usp);
		}
	}
	for (const raw of doc.unknownXml ?? []) {
		lines.push(reindentBlock(raw, '\t', eol));
	}
	lines.push('</ConditionalAppearance>');
	return lines.join(eol) + eol;
}

function normalizeNewAppearanceRule(rule: ConditionalAppearanceItemDto): ConditionalAppearanceItemDto {
	return {
		...rule,
		appearance: rule.appearance.map((param) => {
			if (param.parameter.trim()) {
				return param;
			}
			const ruKey = param.canonicalKey ? toRussianAppearanceParameterKey(param.canonicalKey) : '';
			return { ...param, parameter: ruKey };
		}),
	};
}

/** Добавляет новое правило условного оформления (ключи новых правил по умолчанию пишутся в русском каноне). */
export function addConditionalAppearanceRule(
	doc: ConditionalAppearanceDocumentDto,
	rule: ConditionalAppearanceItemDto,
	insertAt?: number
): ConditionalAppearanceDocumentDto {
	const normalized = normalizeNewAppearanceRule(rule);
	const next = [...doc.items];
	if (insertAt !== undefined && insertAt >= 0 && insertAt <= next.length) {
		next.splice(insertAt, 0, normalized);
	} else {
		next.push(normalized);
	}
	return { ...doc, items: next };
}

/** Обновляет правило условного оформления по индексу с сохранением неизвестных XML-блоков и ключей. */
export function updateConditionalAppearanceRule(
	doc: ConditionalAppearanceDocumentDto,
	index: number,
	updater:
		| Partial<ConditionalAppearanceItemDto>
		| ((current: ConditionalAppearanceItemDto) => ConditionalAppearanceItemDto)
): ConditionalAppearanceDocumentDto {
	if (index < 0 || index >= doc.items.length) {
		return doc;
	}
	const current = doc.items[index];
	const updated =
		typeof updater === 'function'
			? updater(current)
			: normalizeNewAppearanceRule({ ...current, ...updater });
	const next = [...doc.items];
	next[index] = normalizeNewAppearanceRule(updated);
	return { ...doc, items: next };
}

/** Удаляет правило условного оформления по индексу. */
export function deleteConditionalAppearanceRule(
	doc: ConditionalAppearanceDocumentDto,
	index: number
): ConditionalAppearanceDocumentDto {
	if (index < 0 || index >= doc.items.length) {
		return doc;
	}
	const next = doc.items.filter((_, idx) => idx !== index);
	return { ...doc, items: next };
}

/** Перемещает правило условного оформления вверх (`up`) или вниз (`down`). */
export function moveConditionalAppearanceRule(
	doc: ConditionalAppearanceDocumentDto,
	index: number,
	direction: 'up' | 'down'
): ConditionalAppearanceDocumentDto {
	const target = direction === 'up' ? index - 1 : index + 1;
	if (index < 0 || index >= doc.items.length || target < 0 || target >= doc.items.length) {
		return doc;
	}
	const next = [...doc.items];
	const [moved] = next.splice(index, 1);
	next.splice(target, 0, moved);
	return { ...doc, items: next };
}

/** Переключает флаг `<use>` у правила условного оформления. */
export function toggleConditionalAppearanceRuleUse(
	doc: ConditionalAppearanceDocumentDto,
	index: number,
	use?: boolean
): ConditionalAppearanceDocumentDto {
	if (index < 0 || index >= doc.items.length) {
		return doc;
	}
	const current = doc.items[index];
	const nextUse = use !== undefined ? use : current.use === false;
	const updated: ConditionalAppearanceItemDto = nextUse
		? {
				selection: current.selection,
				...(current.filter ? { filter: current.filter } : {}),
				appearance: current.appearance,
				...(current.presentation ? { presentation: current.presentation } : {}),
				...(current.viewMode ? { viewMode: current.viewMode } : {}),
				...(current.userSettingID ? { userSettingID: current.userSettingID } : {}),
				...(current.userSettingPresentation ? { userSettingPresentation: current.userSettingPresentation } : {}),
				...(current.useInGroup ? { useInGroup: current.useInGroup } : {}),
				...(current.useInHierarchicalGroup ? { useInHierarchicalGroup: current.useInHierarchicalGroup } : {}),
				...(current.useInOverall ? { useInOverall: current.useInOverall } : {}),
				...(current.useInFieldsHeader ? { useInFieldsHeader: current.useInFieldsHeader } : {}),
				...(current.useInHeader ? { useInHeader: current.useInHeader } : {}),
				...(current.useInParameters ? { useInParameters: current.useInParameters } : {}),
				...(current.useInFilter ? { useInFilter: current.useInFilter } : {}),
				...(current.useInResourceFieldsHeader ? { useInResourceFieldsHeader: current.useInResourceFieldsHeader } : {}),
				...(current.useInOverallHeader ? { useInOverallHeader: current.useInOverallHeader } : {}),
				...(current.useInOverallResourceFieldsHeader
					? { useInOverallResourceFieldsHeader: current.useInOverallResourceFieldsHeader }
					: {}),
				...(current.unknownXml ? { unknownXml: current.unknownXml } : {}),
		  }
		: { ...current, use: false };
	const next = [...doc.items];
	next[index] = updated;
	return { ...doc, items: next };
}

/** Читает условное оформление формы: сперва `ConditionalAppearance.dcssca`, затем inline `<conditionalAppearance>` из `Form.form`. */
export async function readFormConditionalAppearance(
	formPath: string,
	formXml?: string
): Promise<{ readonly document: ConditionalAppearanceDocumentDto; readonly filePath: string; readonly exists: boolean }> {
	const dcsscaPath = resolveConditionalAppearancePath(formPath);
	try {
		const raw = await fs.readFile(dcsscaPath, 'utf8');
		return {
			document: parseConditionalAppearanceXml(raw),
			filePath: dcsscaPath,
			exists: true,
		};
	} catch (err) {
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code !== 'ENOENT') {
			throw err;
		}
	}

	let effectiveFormXml = formXml;
	if (effectiveFormXml === undefined) {
		try {
			effectiveFormXml = await fs.readFile(formPath, 'utf8');
		} catch {
			effectiveFormXml = undefined;
		}
	}
	if (effectiveFormXml) {
		const inlineDoc = parseInlineConditionalAppearanceFromFormXml(effectiveFormXml);
		if (inlineDoc.source === 'inline') {
			return {
				document: inlineDoc,
				filePath: dcsscaPath,
				exists: false,
			};
		}
	}

	return {
		document: { items: [], source: 'none' },
		filePath: dcsscaPath,
		exists: false,
	};
}

/**
 * Сохраняет условное оформление формы в `<formDir>/ConditionalAppearance.dcssca`.
 * Если правил не осталось и файла ранее не было, лишний пустой файл не создаётся.
 */
export async function writeFormConditionalAppearance(
	formPath: string,
	docOrItems: ConditionalAppearanceDocumentDto | readonly ConditionalAppearanceItemDto[],
	options?: { readonly eol?: '\n' | '\r\n' }
): Promise<{ readonly filePath: string; readonly written: boolean }> {
	const dcsscaPath = resolveConditionalAppearancePath(formPath);
	let existingEol: '\r\n' | '\n' | undefined;
	let existingParsed: ConditionalAppearanceDocumentDto | undefined;
	let fileExists = false;
	try {
		const existing = await fs.readFile(dcsscaPath, 'utf8');
		fileExists = true;
		existingEol = detectXmlEol(existing);
		if (Array.isArray(docOrItems)) {
			existingParsed = parseConditionalAppearanceXml(existing);
		}
	} catch {
		fileExists = false;
	}

	const rawDoc: ConditionalAppearanceDocumentDto = Array.isArray(docOrItems)
		? {
				items: docOrItems.map(normalizeNewAppearanceRule),
				...(existingParsed?.viewMode ? { viewMode: existingParsed.viewMode } : {}),
				...(existingParsed?.userSettingID ? { userSettingID: existingParsed.userSettingID } : {}),
				...(existingParsed?.userSettingPresentation
					? { userSettingPresentation: existingParsed.userSettingPresentation }
					: {}),
				...(existingParsed?.rootOpenTag ? { rootOpenTag: existingParsed.rootOpenTag } : {}),
				...(existingParsed?.unknownXml ? { unknownXml: existingParsed.unknownXml } : {}),
		  }
		: {
				...(docOrItems as ConditionalAppearanceDocumentDto),
				items: (docOrItems as ConditionalAppearanceDocumentDto).items.map(normalizeNewAppearanceRule),
		  };

	const isEmpty =
		rawDoc.items.length === 0 &&
		!rawDoc.viewMode &&
		!rawDoc.userSettingID &&
		!rawDoc.userSettingPresentation &&
		(!rawDoc.unknownXml || rawDoc.unknownXml.length === 0);

	if (isEmpty && !fileExists) {
		return { filePath: dcsscaPath, written: false };
	}

	const serialized = serializeConditionalAppearanceXml(rawDoc, {
		eol: options?.eol ?? existingEol ?? '\r\n',
	});
	await fs.mkdir(path.dirname(dcsscaPath), { recursive: true });
	await fs.writeFile(dcsscaPath, serialized, 'utf8');
	return { filePath: dcsscaPath, written: true };
}
