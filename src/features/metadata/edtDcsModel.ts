/**
 * Нативный TypeScript-парсер, валидатор, сериализатор и точечный XML-мутатор
 * схемы компоновки данных (СКД / DCS) для формата 1C:EDT (`Template.dcs`)
 * и выгрузки Конфигуратора (`Ext/Template.xml`).
 *
 * Clean-room реализация спецификации XSD/EMF DataCompositionSchema без внешних зависимостей.
 * @module edtDcsModel
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { extractQueryParameters, extractQuerySelectedFields } from './edtQueryBuilder';

export type DcsDataSetType = 'DataSetQuery' | 'DataSetObject' | 'DataSetUnion';

export interface DcsLocalString {
	readonly lang: string;
	readonly content: string;
}

export interface DcsTitleValue {
	readonly format: 'localString' | 'string';
	readonly text: string;
	readonly localStrings?: readonly DcsLocalString[];
}

export interface DcsDataSourceDto {
	readonly name: string;
	readonly dataSourceType: string;
	readonly connectionString?: string;
}

export interface DcsRawXmlMeta {
	readonly titleXml?: string;
	readonly parsedTitle?: string;
	readonly valueTypeXml?: string;
	readonly parsedValueType?: readonly string[];
	readonly valuesXml?: readonly string[];
	readonly parsedValues?: readonly string[];
	readonly nestedExtrasXml?: readonly string[];
}

export interface DcsDataSetFieldDto {
	readonly xsiType?: 'DataSetFieldField' | 'DataSetFieldNestedDataSet' | string;
	readonly dataPath: string;
	readonly field: string;
	readonly title?: string;
	readonly titleValue?: DcsTitleValue;
	readonly useRestriction?: {
		readonly field?: boolean;
		readonly condition?: boolean;
		readonly group?: boolean;
		readonly order?: boolean;
	};
	readonly valueType?: readonly string[];
	readonly roleXml?: string;
	readonly extraXml?: string;
	readonly rawXmlMeta?: DcsRawXmlMeta;
}

export interface DcsDataSetQueryDto {
	readonly kind: 'DataSetQuery';
	readonly name: string;
	readonly dataSource?: string;
	readonly fields: readonly DcsDataSetFieldDto[];
	readonly query: string;
	readonly autoFillFields?: boolean;
	readonly extraXml?: string;
}

export interface DcsDataSetObjectDto {
	readonly kind: 'DataSetObject';
	readonly name: string;
	readonly dataSource?: string;
	readonly objectName: string;
	readonly fields: readonly DcsDataSetFieldDto[];
	readonly extraXml?: string;
}

export interface DcsDataSetUnionDto {
	readonly kind: 'DataSetUnion';
	readonly name: string;
	readonly fields: readonly DcsDataSetFieldDto[];
	readonly items: readonly DcsDataSetDto[];
	readonly extraXml?: string;
}

export type DcsDataSetDto = DcsDataSetQueryDto | DcsDataSetObjectDto | DcsDataSetUnionDto;

export interface DcsDataSetLinkDto {
	readonly sourceDataSet: string;
	readonly destinationDataSet: string;
	readonly sourceExpression: string;
	readonly destinationExpression: string;
	readonly parameter?: string;
	readonly parameterListAllowed?: boolean;
	readonly required?: boolean;
	readonly linkConditionExpression?: string;
	readonly startExpression?: string;
}

export interface DcsCalculatedFieldDto {
	readonly dataPath: string;
	readonly expression: string;
	readonly title?: string;
	readonly presentationExpression?: string;
	readonly valueType?: readonly string[];
	readonly useRestriction?: DcsDataSetFieldDto['useRestriction'];
	readonly extraXml?: string;
	readonly rawXmlMeta?: DcsRawXmlMeta;
}

export interface DcsTotalFieldDto {
	readonly dataPath: string;
	readonly expression: string;
	readonly groups: readonly string[];
}

export interface DcsParameterDto {
	readonly name: string;
	readonly title?: string;
	readonly valueType?: readonly string[];
	readonly values?: readonly string[];
	readonly expression?: string;
	readonly useRestriction?: boolean;
	readonly valueListAllowed?: boolean;
	readonly availableAsField?: boolean;
	readonly denyIncompleteValues?: boolean;
	readonly use?: 'Auto' | 'Always' | 'Never';
	readonly extraXml?: string;
	readonly rawXmlMeta?: DcsRawXmlMeta;
}

export interface DcsSettingsVariantDto {
	readonly name: string;
	readonly presentation?: string;
	readonly rawXml: string;
}

export interface DcsNestedSchemaDto {
	readonly name: string;
	readonly schema: DcsSchemaDto;
	readonly rawXmlMeta?: DcsRawXmlMeta;
}

export interface DcsSchemaDto {
	readonly format: 'edt-dcs' | 'configurator-dcs';
	readonly dataSources: readonly DcsDataSourceDto[];
	readonly dataSets: readonly DcsDataSetDto[];
	readonly dataSetLinks: readonly DcsDataSetLinkDto[];
	readonly calculatedFields: readonly DcsCalculatedFieldDto[];
	readonly totalFields: readonly DcsTotalFieldDto[];
	readonly parameters: readonly DcsParameterDto[];
	readonly preservedSections: {
		readonly templatesXml: readonly string[];
		readonly defaultSettingsXml?: string;
	};
	readonly nestedSchemas: readonly DcsNestedSchemaDto[];
	readonly settingsVariants: readonly DcsSettingsVariantDto[];
}

export interface DcsSchemaValidationResult {
	readonly ok: boolean;
	readonly errors: string[];
	readonly warnings: string[];
}

export interface ResolvedDcsTemplatePath {
	readonly dcsFsPath: string;
	readonly format: 'edt-dcs' | 'configurator-dcs';
	readonly title: string;
}

interface XmlElementSlice {
	readonly tagName: string;
	readonly localName: string;
	readonly attrsText: string;
	readonly start: number;
	readonly end: number;
	readonly openTagEnd: number;
	readonly closeTagStart: number;
	readonly selfClosing: boolean;
}

function getRawMeta(target: { readonly rawXmlMeta?: DcsRawXmlMeta } | undefined): DcsRawXmlMeta | undefined {
	return target?.rawXmlMeta;
}

function parseTitleValueFromRawXml(titleXml: string): DcsTitleValue | undefined {
	const top = scanDirectChildElements(titleXml, 0, titleXml.length);
	const el = top.find((c) => c.localName === 'title');
	if (!el) {
		return undefined;
	}
	return parseTitleElement(titleXml, el);
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	if (a === b) {
		return true;
	}
	if (!a || !b || a.length !== b.length) {
		return false;
	}
	for (let i = 0; i < a.length; i += 1) {
		if (a[i] !== b[i]) {
			return false;
		}
	}
	return true;
}

const TEMPLATE_SECTION_TAGS = new Set([
	'template',
	'fieldTemplate',
	'groupTemplate',
	'groupHeaderTemplate',
	'totalFieldsTemplate',
]);

const XSD_TOP_LEVEL_ORDER: readonly string[] = [
	'dataSource',
	'dataSet',
	'dataSetLink',
	'calculatedField',
	'totalField',
	'parameter',
	'template',
	'fieldTemplate',
	'groupTemplate',
	'groupHeaderTemplate',
	'totalFieldsTemplate',
	'defaultSettings',
	'nestedSchema',
	'settingsVariant',
];

const DCS_ROOT_OPEN_TAG =
	'<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema"' +
	' xmlns:dcscom="http://v8.1c.ru/8.1/data-composition-system/common"' +
	' xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core"' +
	' xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings"' +
	' xmlns:v8="http://v8.1c.ru/8.1/data/core"' +
	' xmlns:v8ui="http://v8.1c.ru/8.1/data/ui"' +
	' xmlns:xs="http://www.w3.org/2001/XMLSchema"' +
	' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">';

/** Экранирует спецсимволы XML в текстовом содержимом элементов СКД (`&`, `<`, `>`). */
export function escapeDcsText(value: string): string {
	return String(value ?? '')
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

function escapeDcsAttr(value: string): string {
	return escapeDcsText(value).replaceAll('"', '&quot;');
}

/** Декодирует XML-сущности (`&lt;`, `&gt;`, `&amp;`, `&quot;`, `&apos;`, `&#...;`). */
export function unescapeDcsText(value: string): string {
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

function localTagName(tagName: string): string {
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
			const selfClosing = i > openStart + 1 && xml[i - 1] === '/';
			return { endIdx: i, selfClosing };
		}
	}
	return { endIdx: xml.length - 1, selfClosing: false };
}

function scanDirectChildElements(xml: string, rangeStart: number, rangeEnd: number): XmlElementSlice[] {
	const children: XmlElementSlice[] = [];
	interface Frame {
		tagName: string;
		localName: string;
		attrsText: string;
		start: number;
		openTagEnd: number;
	}
	const stack: Frame[] = [];
	let i = rangeStart;

	while (i < rangeEnd) {
		const lt = xml.indexOf('<', i);
		if (lt === -1 || lt >= rangeEnd) {
			break;
		}
		if (xml.startsWith('<!--', lt)) {
			const endComment = xml.indexOf('-->', lt + 4);
			i = endComment === -1 ? rangeEnd : endComment + 3;
			continue;
		}
		if (xml.startsWith('<![CDATA[', lt)) {
			const endCdata = xml.indexOf(']]>', lt + 9);
			i = endCdata === -1 ? rangeEnd : endCdata + 3;
			continue;
		}
		if (xml.startsWith('<?', lt)) {
			const endPi = xml.indexOf('?>', lt + 2);
			i = endPi === -1 ? rangeEnd : endPi + 2;
			continue;
		}
		if (xml.startsWith('<!', lt)) {
			const endDecl = xml.indexOf('>', lt + 2);
			i = endDecl === -1 ? rangeEnd : endDecl + 1;
			continue;
		}

		if (xml[lt + 1] === '/') {
			const gt = xml.indexOf('>', lt + 2);
			if (gt === -1 || gt >= rangeEnd) {
				break;
			}
			const closeName = xml.slice(lt + 2, gt).trim();
			if (stack.length > 0) {
				// Pop matching frame (tolerant to minor mismatches)
				let matchIdx = stack.length - 1;
				while (matchIdx > 0 && stack[matchIdx].tagName !== closeName && stack[matchIdx].localName !== localTagName(closeName)) {
					matchIdx -= 1;
				}
				const popped = stack.splice(matchIdx)[0];
				if (stack.length === 0 && popped) {
					children.push({
						tagName: popped.tagName,
						localName: popped.localName,
						attrsText: popped.attrsText,
						start: popped.start,
						end: gt + 1,
						openTagEnd: popped.openTagEnd,
						closeTagStart: lt,
						selfClosing: false,
					});
				}
			}
			i = gt + 1;
			continue;
		}

		const { endIdx, selfClosing } = findTagEndOutsideQuotes(xml, lt);
		const insideLen = selfClosing ? endIdx - 1 : endIdx;
		const header = xml.slice(lt + 1, insideLen).trim();
		const wsMatch = /^([^\s/>]+)([\s\S]*)$/.exec(header);
		if (!wsMatch) {
			i = endIdx + 1;
			continue;
		}
		const tagName = wsMatch[1];
		const attrsText = wsMatch[2].trim();
		const localName = localTagName(tagName);
		const openTagEnd = endIdx + 1;

		if (selfClosing) {
			if (stack.length === 0) {
				children.push({
					tagName,
					localName,
					attrsText,
					start: lt,
					end: openTagEnd,
					openTagEnd,
					closeTagStart: openTagEnd,
					selfClosing: true,
				});
			}
		} else {
			stack.push({
				tagName,
				localName,
				attrsText,
				start: lt,
				openTagEnd,
			});
		}
		i = openTagEnd;
	}

	return children;
}

function findRootSchemaSlice(xmlText: string): XmlElementSlice | undefined {
	const top = scanDirectChildElements(xmlText, 0, xmlText.length);
	return top.find(
		(el) => el.localName === 'DataCompositionSchema' || el.localName === 'schema'
	);
}

function getXmlAttr(attrsText: string, attrName: string): string | undefined {
	const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
	const m = re.exec(attrsText);
	if (!m) {
		return undefined;
	}
	return unescapeDcsText(m[1] ?? m[2] ?? '');
}

function readElementInnerRaw(xmlText: string, el: XmlElementSlice): string {
	if (el.selfClosing) {
		return '';
	}
	return xmlText.slice(el.openTagEnd, el.closeTagStart);
}

function readElementText(xmlText: string, el: XmlElementSlice): string {
	if (el.selfClosing) {
		return '';
	}
	const raw = xmlText.slice(el.openTagEnd, el.closeTagStart);
	const cdataMatch = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
	if (cdataMatch) {
		return cdataMatch[1];
	}
	return unescapeDcsText(raw);
}

function readBooleanElement(xmlText: string, el: XmlElementSlice): boolean | undefined {
	const text = readElementText(xmlText, el).trim().toLowerCase();
	if (text === 'true' || text === '1') {
		return true;
	}
	if (text === 'false' || text === '0') {
		return false;
	}
	return undefined;
}

function parseTitleElement(xmlText: string, el: XmlElementSlice): DcsTitleValue {
	const xsiType = getXmlAttr(el.attrsText, 'xsi:type') ?? '';
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	const itemEls = children.filter((c) => c.localName === 'item');
	if (xsiType.includes('LocalStringType') || itemEls.length > 0) {
		const localStrings: DcsLocalString[] = [];
		for (const itemEl of itemEls) {
			const sub = scanDirectChildElements(xmlText, itemEl.openTagEnd, itemEl.closeTagStart);
			const langEl = sub.find((s) => s.localName === 'lang');
			const contentEl = sub.find((s) => s.localName === 'content');
			const lang = langEl ? readElementText(xmlText, langEl).trim() : '';
			const content = contentEl ? readElementText(xmlText, contentEl) : '';
			if (lang || content) {
				localStrings.push({ lang: lang || 'ru', content });
			}
		}
		const ruEntry = localStrings.find((ls) => ls.lang.toLowerCase() === 'ru');
		const text = ruEntry?.content ?? localStrings[0]?.content ?? '';
		return {
			format: 'localString',
			text,
			...(localStrings.length > 0 ? { localStrings } : {}),
		};
	}
	return {
		format: 'string',
		text: readElementText(xmlText, el),
	};
}

function parseUseRestrictionElement(
	xmlText: string,
	el: XmlElementSlice
): DcsDataSetFieldDto['useRestriction'] | undefined {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	const out: { field?: boolean; condition?: boolean; group?: boolean; order?: boolean } = {};
	for (const c of children) {
		const b = readBooleanElement(xmlText, c);
		if (b === undefined) {
			continue;
		}
		if (c.localName === 'field') {out.field = b;}
		else if (c.localName === 'condition') {out.condition = b;}
		else if (c.localName === 'group') {out.group = b;}
		else if (c.localName === 'order') {out.order = b;}
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

function parseValueTypeElement(xmlText: string, el: XmlElementSlice): string[] {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	const types: string[] = [];
	for (const c of children) {
		if (c.localName === 'Type') {
			const t = readElementText(xmlText, c).trim();
			if (t) {
				types.push(t);
			}
		}
	}
	return types;
}

function parseDataSetFieldElement(xmlText: string, el: XmlElementSlice): DcsDataSetFieldDto {
	const xsiType = getXmlAttr(el.attrsText, 'xsi:type') || 'DataSetFieldField';
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);

	let dataPath = '';
	let field = '';
	let titleValue: DcsTitleValue | undefined;
	let useRestriction: DcsDataSetFieldDto['useRestriction'];
	let valueType: string[] | undefined;
	let valueTypeXml: string | undefined;
	let roleXml: string | undefined;
	const extraChunks: string[] = [];

	for (const c of children) {
		if (c.localName === 'dataPath') {
			dataPath = readElementText(xmlText, c).trim();
		} else if (c.localName === 'field') {
			field = readElementText(xmlText, c).trim();
		} else if (c.localName === 'title') {
			titleValue = parseTitleElement(xmlText, c);
		} else if (c.localName === 'useRestriction') {
			useRestriction = parseUseRestrictionElement(xmlText, c);
		} else if (c.localName === 'valueType') {
			valueType = parseValueTypeElement(xmlText, c);
			valueTypeXml = xmlText.slice(c.start, c.end);
		} else if (c.localName === 'role') {
			roleXml = xmlText.slice(c.start, c.end);
		} else {
			extraChunks.push(xmlText.slice(c.start, c.end));
		}
	}

	const rawXmlMeta: DcsRawXmlMeta | undefined =
		valueTypeXml && valueType ? { valueTypeXml, parsedValueType: valueType } : undefined;

	return {
		xsiType,
		dataPath,
		field,
		...(titleValue !== undefined ? { title: titleValue.text, titleValue } : {}),
		...(useRestriction ? { useRestriction } : {}),
		...(valueType && valueType.length > 0 ? { valueType } : {}),
		...(roleXml ? { roleXml } : {}),
		...(extraChunks.length > 0 ? { extraXml: extraChunks.join('\n') } : {}),
		...(rawXmlMeta ? { rawXmlMeta } : {}),
	};
}

function parseDataSetElement(xmlText: string, el: XmlElementSlice): DcsDataSetDto {
	const rawXsi = getXmlAttr(el.attrsText, 'xsi:type') ?? 'DataSetQuery';
	const kindPart = localTagName(rawXsi);
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);

	let name = '';
	let dataSource: string | undefined;
	let query = '';
	let autoFillFields: boolean | undefined;
	let objectName = '';
	const fields: DcsDataSetFieldDto[] = [];
	const unionItems: DcsDataSetDto[] = [];
	const extraChunks: string[] = [];

	for (const c of children) {
		if (c.localName === 'name') {
			name = readElementText(xmlText, c).trim();
		} else if (c.localName === 'dataSource') {
			dataSource = readElementText(xmlText, c).trim();
		} else if (c.localName === 'query') {
			query = readElementText(xmlText, c);
		} else if (c.localName === 'autoFillFields') {
			autoFillFields = readBooleanElement(xmlText, c);
		} else if (c.localName === 'objectName') {
			objectName = readElementText(xmlText, c).trim();
		} else if (c.localName === 'field') {
			fields.push(parseDataSetFieldElement(xmlText, c));
		} else if (c.localName === 'item') {
			unionItems.push(parseDataSetElement(xmlText, c));
		} else {
			extraChunks.push(xmlText.slice(c.start, c.end));
		}
	}

	const extraXml = extraChunks.length > 0 ? extraChunks.join('\n') : undefined;

	if (kindPart === 'DataSetUnion') {
		return {
			kind: 'DataSetUnion',
			name,
			fields,
			items: unionItems,
			...(extraXml ? { extraXml } : {}),
		};
	}

	if (kindPart === 'DataSetObject') {
		return {
			kind: 'DataSetObject',
			name,
			...(dataSource !== undefined ? { dataSource } : {}),
			objectName,
			fields,
			...(extraXml ? { extraXml } : {}),
		};
	}

	return {
		kind: 'DataSetQuery',
		name,
		...(dataSource !== undefined ? { dataSource } : {}),
		fields,
		query,
		...(autoFillFields !== undefined ? { autoFillFields } : {}),
		...(extraXml ? { extraXml } : {}),
	};
}

function parseDataSourceElement(xmlText: string, el: XmlElementSlice): DcsDataSourceDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let name = '';
	let dataSourceType = 'Local';
	let connectionString: string | undefined;

	for (const c of children) {
		if (c.localName === 'name') {
			name = readElementText(xmlText, c).trim();
		} else if (c.localName === 'dataSourceType') {
			dataSourceType = readElementText(xmlText, c).trim();
		} else if (c.localName === 'connectionString') {
			connectionString = readElementText(xmlText, c);
		}
	}

	return {
		name,
		dataSourceType,
		...(connectionString !== undefined ? { connectionString } : {}),
	};
}

function parseDataSetLinkElement(xmlText: string, el: XmlElementSlice): DcsDataSetLinkDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let sourceDataSet = '';
	let destinationDataSet = '';
	let sourceExpression = '';
	let destinationExpression = '';
	let parameter: string | undefined;
	let parameterListAllowed: boolean | undefined;
	let required: boolean | undefined;
	let linkConditionExpression: string | undefined;
	let startExpression: string | undefined;

	for (const c of children) {
		if (c.localName === 'sourceDataSet') {sourceDataSet = readElementText(xmlText, c).trim();}
		else if (c.localName === 'destinationDataSet') {destinationDataSet = readElementText(xmlText, c).trim();}
		else if (c.localName === 'sourceExpression') {sourceExpression = readElementText(xmlText, c).trim();}
		else if (c.localName === 'destinationExpression') {destinationExpression = readElementText(xmlText, c).trim();}
		else if (c.localName === 'parameter') {parameter = readElementText(xmlText, c).trim();}
		else if (c.localName === 'parameterListAllowed') {parameterListAllowed = readBooleanElement(xmlText, c);}
		else if (c.localName === 'required') {required = readBooleanElement(xmlText, c);}
		else if (c.localName === 'linkConditionExpression') {linkConditionExpression = readElementText(xmlText, c).trim();}
		else if (c.localName === 'startExpression') {startExpression = readElementText(xmlText, c).trim();}
	}

	return {
		sourceDataSet,
		destinationDataSet,
		sourceExpression,
		destinationExpression,
		...(parameter !== undefined ? { parameter } : {}),
		...(parameterListAllowed !== undefined ? { parameterListAllowed } : {}),
		...(required !== undefined ? { required } : {}),
		...(linkConditionExpression !== undefined ? { linkConditionExpression } : {}),
		...(startExpression !== undefined ? { startExpression } : {}),
	};
}

function parseCalculatedFieldElement(xmlText: string, el: XmlElementSlice): DcsCalculatedFieldDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let dataPath = '';
	let expression = '';
	let title: string | undefined;
	let titleXml: string | undefined;
	let presentationExpression: string | undefined;
	let valueType: string[] | undefined;
	let valueTypeXml: string | undefined;
	let useRestriction: DcsDataSetFieldDto['useRestriction'];
	const extraChunks: string[] = [];

	for (const c of children) {
		if (c.localName === 'dataPath') {
			dataPath = readElementText(xmlText, c).trim();
		} else if (c.localName === 'expression') {
			expression = readElementText(xmlText, c).trim();
		} else if (c.localName === 'title') {
			title = parseTitleElement(xmlText, c).text;
			titleXml = xmlText.slice(c.start, c.end);
		} else if (c.localName === 'presentationExpression') {
			presentationExpression = readElementText(xmlText, c).trim();
		} else if (c.localName === 'valueType') {
			valueType = parseValueTypeElement(xmlText, c);
			valueTypeXml = xmlText.slice(c.start, c.end);
		} else if (c.localName === 'useRestriction') {
			useRestriction = parseUseRestrictionElement(xmlText, c);
		} else {
			extraChunks.push(xmlText.slice(c.start, c.end));
		}
	}

	const rawXmlMeta: DcsRawXmlMeta | undefined =
		titleXml || (valueTypeXml && valueType)
			? {
					...(titleXml ? { titleXml, parsedTitle: title } : {}),
					...(valueTypeXml && valueType ? { valueTypeXml, parsedValueType: valueType } : {}),
				}
			: undefined;

	return {
		dataPath,
		expression,
		...(title !== undefined ? { title } : {}),
		...(presentationExpression !== undefined ? { presentationExpression } : {}),
		...(valueType && valueType.length > 0 ? { valueType } : {}),
		...(useRestriction ? { useRestriction } : {}),
		...(extraChunks.length > 0 ? { extraXml: extraChunks.join('\n') } : {}),
		...(rawXmlMeta ? { rawXmlMeta } : {}),
	};
}

function parseTotalFieldElement(xmlText: string, el: XmlElementSlice): DcsTotalFieldDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let dataPath = '';
	let expression = '';
	const groups: string[] = [];

	for (const c of children) {
		if (c.localName === 'dataPath') {
			dataPath = readElementText(xmlText, c).trim();
		} else if (c.localName === 'expression') {
			expression = readElementText(xmlText, c).trim();
		} else if (c.localName === 'group') {
			const g = readElementText(xmlText, c).trim();
			if (g) {
				groups.push(g);
			}
		}
	}

	return { dataPath, expression, groups };
}

function parseParameterElement(xmlText: string, el: XmlElementSlice): DcsParameterDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let name = '';
	let title: string | undefined;
	let titleXml: string | undefined;
	let valueType: string[] | undefined;
	let valueTypeXml: string | undefined;
	const values: string[] = [];
	const valuesXml: string[] = [];
	let expression: string | undefined;
	let useRestriction: boolean | undefined;
	let valueListAllowed: boolean | undefined;
	let availableAsField: boolean | undefined;
	let denyIncompleteValues: boolean | undefined;
	let use: 'Auto' | 'Always' | 'Never' | undefined;
	const extraChunks: string[] = [];

	for (const c of children) {
		if (c.localName === 'name') {
			name = readElementText(xmlText, c).trim();
		} else if (c.localName === 'title') {
			title = parseTitleElement(xmlText, c).text;
			titleXml = xmlText.slice(c.start, c.end);
		} else if (c.localName === 'valueType') {
			valueType = parseValueTypeElement(xmlText, c);
			valueTypeXml = xmlText.slice(c.start, c.end);
		} else if (c.localName === 'value') {
			valuesXml.push(xmlText.slice(c.start, c.end));
			const isNil = getXmlAttr(c.attrsText, 'xsi:nil') === 'true';
			if (!isNil) {
				const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
				if (sub.length === 0) {
					values.push(readElementText(xmlText, c).trim());
				} else {
					values.push(readElementInnerRaw(xmlText, c).trim());
				}
			}
		} else if (c.localName === 'expression') {
			expression = readElementText(xmlText, c).trim();
		} else if (c.localName === 'useRestriction') {
			useRestriction = readBooleanElement(xmlText, c);
		} else if (c.localName === 'valueListAllowed') {
			valueListAllowed = readBooleanElement(xmlText, c);
		} else if (c.localName === 'availableAsField') {
			availableAsField = readBooleanElement(xmlText, c);
		} else if (c.localName === 'denyIncompleteValues') {
			denyIncompleteValues = readBooleanElement(xmlText, c);
		} else if (c.localName === 'use') {
			const u = readElementText(xmlText, c).trim();
			if (u === 'Auto' || u === 'Always' || u === 'Never') {
				use = u;
			}
		} else {
			extraChunks.push(xmlText.slice(c.start, c.end));
		}
	}

	const rawXmlMeta: DcsRawXmlMeta | undefined =
		titleXml || (valueTypeXml && valueType) || valuesXml.length > 0
			? {
					...(titleXml ? { titleXml, parsedTitle: title } : {}),
					...(valueTypeXml && valueType ? { valueTypeXml, parsedValueType: valueType } : {}),
					...(valuesXml.length > 0 ? { valuesXml, parsedValues: values } : {}),
				}
			: undefined;

	return {
		name,
		...(title !== undefined ? { title } : {}),
		...(valueType && valueType.length > 0 ? { valueType } : {}),
		...(values.length > 0 ? { values } : {}),
		...(expression !== undefined ? { expression } : {}),
		...(useRestriction !== undefined ? { useRestriction } : {}),
		...(valueListAllowed !== undefined ? { valueListAllowed } : {}),
		...(availableAsField !== undefined ? { availableAsField } : {}),
		...(denyIncompleteValues !== undefined ? { denyIncompleteValues } : {}),
		...(use !== undefined ? { use } : {}),
		...(extraChunks.length > 0 ? { extraXml: extraChunks.join('\n') } : {}),
		...(rawXmlMeta ? { rawXmlMeta } : {}),
	};
}

function parseSettingsVariantElement(xmlText: string, el: XmlElementSlice): DcsSettingsVariantDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	const nameEl = children.find((c) => c.localName === 'name');
	const presEl = children.find((c) => c.localName === 'presentation');
	const name = nameEl ? readElementText(xmlText, nameEl).trim() : '';
	const presentation = presEl ? parseTitleElement(xmlText, presEl).text : undefined;
	return {
		name,
		...(presentation !== undefined ? { presentation } : {}),
		rawXml: xmlText.slice(el.start, el.end),
	};
}

function parseNestedSchemaElement(
	xmlText: string,
	el: XmlElementSlice,
	format: 'edt-dcs' | 'configurator-dcs'
): DcsNestedSchemaDto {
	const children = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
	let name = '';
	let innerSchema = emptyDcsSchema(format);
	const nestedExtrasXml: string[] = [];

	for (const c of children) {
		if (c.localName === 'name') {
			name = readElementText(xmlText, c).trim();
		} else if (c.localName === 'schema') {
			innerSchema = parseSchemaRange(xmlText, c.openTagEnd, c.closeTagStart, format);
		} else {
			nestedExtrasXml.push(xmlText.slice(c.start, c.end));
		}
	}

	return {
		name,
		schema: innerSchema,
		...(nestedExtrasXml.length > 0 ? { rawXmlMeta: { nestedExtrasXml } } : {}),
	};
}

function emptyDcsSchema(format: 'edt-dcs' | 'configurator-dcs'): DcsSchemaDto {
	return {
		format,
		dataSources: [],
		dataSets: [],
		dataSetLinks: [],
		calculatedFields: [],
		totalFields: [],
		parameters: [],
		preservedSections: { templatesXml: [] },
		nestedSchemas: [],
		settingsVariants: [],
	};
}

function parseSchemaRange(
	xmlText: string,
	rangeStart: number,
	rangeEnd: number,
	format: 'edt-dcs' | 'configurator-dcs'
): DcsSchemaDto {
	const children = scanDirectChildElements(xmlText, rangeStart, rangeEnd);
	const dataSources: DcsDataSourceDto[] = [];
	const dataSets: DcsDataSetDto[] = [];
	const dataSetLinks: DcsDataSetLinkDto[] = [];
	const calculatedFields: DcsCalculatedFieldDto[] = [];
	const totalFields: DcsTotalFieldDto[] = [];
	const parameters: DcsParameterDto[] = [];
	const templatesXml: string[] = [];
	let defaultSettingsXml: string | undefined;
	const nestedSchemas: DcsNestedSchemaDto[] = [];
	const settingsVariants: DcsSettingsVariantDto[] = [];

	for (const el of children) {
		if (el.localName === 'dataSource') {
			dataSources.push(parseDataSourceElement(xmlText, el));
		} else if (el.localName === 'dataSet') {
			dataSets.push(parseDataSetElement(xmlText, el));
		} else if (el.localName === 'dataSetLink') {
			dataSetLinks.push(parseDataSetLinkElement(xmlText, el));
		} else if (el.localName === 'calculatedField') {
			calculatedFields.push(parseCalculatedFieldElement(xmlText, el));
		} else if (el.localName === 'totalField') {
			totalFields.push(parseTotalFieldElement(xmlText, el));
		} else if (el.localName === 'parameter') {
			parameters.push(parseParameterElement(xmlText, el));
		} else if (TEMPLATE_SECTION_TAGS.has(el.localName)) {
			templatesXml.push(xmlText.slice(el.start, el.end));
		} else if (el.localName === 'defaultSettings') {
			defaultSettingsXml = xmlText.slice(el.start, el.end);
		} else if (el.localName === 'nestedSchema') {
			nestedSchemas.push(parseNestedSchemaElement(xmlText, el, format));
		} else if (el.localName === 'settingsVariant') {
			settingsVariants.push(parseSettingsVariantElement(xmlText, el));
		}
	}

	return {
		format,
		dataSources,
		dataSets,
		dataSetLinks,
		calculatedFields,
		totalFields,
		parameters,
		preservedSections: {
			templatesXml,
			...(defaultSettingsXml !== undefined ? { defaultSettingsXml } : {}),
		},
		nestedSchemas,
		settingsVariants,
	};
}

/** Определяет формат файла схемы компоновки данных (EDT `.dcs` vs Конфигуратор `Ext/Template.xml`). */
export function detectDcsFormat(fsPath: string, xmlText: string): 'edt-dcs' | 'configurator-dcs' {
	const lowerPath = String(fsPath || '').trim().toLowerCase();
	if (lowerPath.endsWith('.dcs')) {
		return 'edt-dcs';
	}
	if (lowerPath.endsWith('.xml')) {
		return 'configurator-dcs';
	}
	if (xmlText.includes('\ufeff')) {
		return 'configurator-dcs';
	}
	return 'edt-dcs';
}

/** Разбирает XML схемы компоновки данных (`DataCompositionSchema`) в структурированную DTO-модель. */
export function parseDcsXml(
	xmlText: string,
	format?: 'edt-dcs' | 'configurator-dcs'
): DcsSchemaDto {
	const resolvedFormat = format ?? detectDcsFormat('', xmlText);
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing) {
		return emptyDcsSchema(resolvedFormat);
	}
	return parseSchemaRange(xmlText, root.openTagEnd, root.closeTagStart, resolvedFormat);
}

// ============================================================================
// Сериализация XML (Clean-Room XSD sequence order)
// ============================================================================

function reindentRawBlock(rawXml: string, indent: string): string {
	const trimmed = rawXml.replace(/^\s*\n/, '').trimEnd();
	const lines = trimmed.split(/\r?\n/);
	if (lines.length === 0) {
		return '';
	}
	// If first line already has no indent (common when sliced from el.start), add `indent` to first line
	// and adjust subsequent lines relative to the minimum non-empty indent of lines[1..].
	const firstLine = `${indent}${lines[0].replace(/^\s*/, '')}`;
	if (lines.length === 1) {
		return firstLine;
	}
	// Detect existing indent on the closing line (usually matches original element indent)
	const lastMatch = /^([ \t]*)/.exec(lines[lines.length - 1]);
	const origBaseIndent = lastMatch ? lastMatch[1] : '';
	const rest = lines.slice(1).map((line) => {
		if (!line.trim()) {
			return '';
		}
		if (origBaseIndent && line.startsWith(origBaseIndent)) {
			return `${indent}${line.slice(origBaseIndent.length)}`;
		}
		return `${indent}${line}`;
	});
	return [firstLine, ...rest].join('\n');
}

function serializeTitleLines(
	title: string | undefined,
	titleValue: DcsTitleValue | undefined,
	indent: string,
	tagName = 'title'
): string[] {
	if (titleValue) {
		// Определяем актуальный основной текст: поддерживаем правку как `title`, так и `titleValue.text`
		const ruEntry = titleValue.localStrings?.find((ls) => ls.lang.toLowerCase() === 'ru');
		const basePrimary =
			titleValue.format === 'localString'
				? (ruEntry?.content ?? titleValue.localStrings?.[0]?.content ?? '')
				: titleValue.text;
		let effectiveText = titleValue.text;
		if (title !== undefined && title !== titleValue.text) {
			if (titleValue.text !== basePrimary && title === basePrimary) {
				effectiveText = titleValue.text;
			} else {
				effectiveText = title;
			}
		}

		if (titleValue.format === 'string') {
			if (effectiveText === '' && title === '') {
				return [];
			}
			return [`${indent}<${tagName} xsi:type="xs:string">${escapeDcsText(effectiveText)}</${tagName}>`];
		}

		const baseStrings = titleValue.localStrings ?? [];
		let entries: DcsLocalString[];
		if (effectiveText === '') {
			// При очистке основного заголовка удаляем 'ru', сохраняя все не-ru локали
			entries = baseStrings.filter((ls) => ls.lang.toLowerCase() !== 'ru');
			if (entries.length === 0) {
				return [];
			}
		} else {
			const hasRu = baseStrings.some((ls) => ls.lang.toLowerCase() === 'ru');
			if (hasRu) {
				entries = baseStrings.map((ls) =>
					ls.lang.toLowerCase() === 'ru' ? { lang: ls.lang, content: effectiveText } : ls
				);
			} else if (baseStrings.length > 0 && effectiveText === baseStrings[0].content && title === undefined) {
				entries = [...baseStrings];
			} else if (baseStrings.length > 0 && effectiveText === baseStrings[0].content && title === baseStrings[0].content) {
				entries = [...baseStrings];
			} else {
				entries = [{ lang: 'ru', content: effectiveText }, ...baseStrings];
			}
		}

		const lines = [`${indent}<${tagName} xsi:type="v8:LocalStringType">`];
		for (const item of entries) {
			lines.push(`${indent}\t<v8:item>`);
			lines.push(`${indent}\t\t<v8:lang>${escapeDcsText(item.lang)}</v8:lang>`);
			lines.push(`${indent}\t\t<v8:content>${escapeDcsText(item.content)}</v8:content>`);
			lines.push(`${indent}\t</v8:item>`);
		}
		lines.push(`${indent}</${tagName}>`);
		return lines;
	}
	if (title !== undefined && title !== '') {
		return [
			`${indent}<${tagName} xsi:type="v8:LocalStringType">`,
			`${indent}\t<v8:item>`,
			`${indent}\t\t<v8:lang>ru</v8:lang>`,
			`${indent}\t\t<v8:content>${escapeDcsText(title)}</v8:content>`,
			`${indent}\t</v8:item>`,
			`${indent}</${tagName}>`,
		];
	}
	return [];
}

function serializeUseRestrictionLines(
	ur: DcsDataSetFieldDto['useRestriction'],
	indent: string
): string[] {
	if (!ur) {
		return [];
	}
	const inner: string[] = [];
	if (ur.field !== undefined) {inner.push(`${indent}\t<field>${ur.field}</field>`);}
	if (ur.condition !== undefined) {inner.push(`${indent}\t<condition>${ur.condition}</condition>`);}
	if (ur.group !== undefined) {inner.push(`${indent}\t<group>${ur.group}</group>`);}
	if (ur.order !== undefined) {inner.push(`${indent}\t<order>${ur.order}</order>`);}
	if (inner.length === 0) {
		return [];
	}
	return [`${indent}<useRestriction>`, ...inner, `${indent}</useRestriction>`];
}

function serializeValueTypeLines(
	valueType: readonly string[] | undefined,
	rawMeta: DcsRawXmlMeta | undefined,
	indent: string
): string[] {
	if (rawMeta?.valueTypeXml && sameStringArray(valueType, rawMeta.parsedValueType)) {
		return [reindentRawBlock(rawMeta.valueTypeXml, indent)];
	}
	if (!valueType || valueType.length === 0) {
		return [];
	}
	const lines = [`${indent}<valueType>`];
	for (const vt of valueType) {
		lines.push(`${indent}\t<v8:Type>${escapeDcsText(vt)}</v8:Type>`);
	}
	lines.push(`${indent}</valueType>`);
	return lines;
}

function serializeDataSetField(field: DcsDataSetFieldDto, indent: string): string {
	const rawMeta = getRawMeta(field);
	const xsiType = field.xsiType || 'DataSetFieldField';
	const lines: string[] = [
		`${indent}<field xsi:type="${escapeDcsAttr(xsiType)}">`,
		`${indent}\t<dataPath>${escapeDcsText(field.dataPath)}</dataPath>`,
	];
	if (xsiType !== 'DataSetFieldFolder' && (field.field !== '' || xsiType === 'DataSetFieldField')) {
		lines.push(`${indent}\t<field>${escapeDcsText(field.field)}</field>`);
	}
	lines.push(...serializeTitleLines(field.title, field.titleValue, `${indent}\t`));
	lines.push(...serializeUseRestrictionLines(field.useRestriction, `${indent}\t`));
	if (field.roleXml?.trim()) {
		lines.push(reindentRawBlock(field.roleXml, `${indent}\t`));
	}
	lines.push(...serializeValueTypeLines(field.valueType, rawMeta, `${indent}\t`));
	if (field.extraXml?.trim()) {
		lines.push(reindentRawBlock(field.extraXml, `${indent}\t`));
	}
	lines.push(`${indent}</field>`);
	return lines.join('\n');
}

function serializeDataSource(ds: DcsDataSourceDto, indent: string): string {
	const lines: string[] = [
		`${indent}<dataSource>`,
		`${indent}\t<name>${escapeDcsText(ds.name)}</name>`,
		`${indent}\t<dataSourceType>${escapeDcsText(ds.dataSourceType)}</dataSourceType>`,
	];
	if (ds.connectionString !== undefined && ds.connectionString !== '') {
		lines.push(`${indent}\t<connectionString>${escapeDcsText(ds.connectionString)}</connectionString>`);
	}
	lines.push(`${indent}</dataSource>`);
	return lines.join('\n');
}

function serializeDataSet(ds: DcsDataSetDto, indent: string, tagName: 'dataSet' | 'item' = 'dataSet'): string {
	const lines: string[] = [
		`${indent}<${tagName} xsi:type="${ds.kind}">`,
		`${indent}\t<name>${escapeDcsText(ds.name)}</name>`,
	];
	for (const f of ds.fields) {
		lines.push(serializeDataSetField(f, `${indent}\t`));
	}
	if (ds.kind === 'DataSetQuery') {
		if (ds.dataSource !== undefined && ds.dataSource !== '') {
			lines.push(`${indent}\t<dataSource>${escapeDcsText(ds.dataSource)}</dataSource>`);
		}
		lines.push(`${indent}\t<query>${escapeDcsText(ds.query)}</query>`);
		if (ds.autoFillFields !== undefined) {
			lines.push(`${indent}\t<autoFillFields>${ds.autoFillFields}</autoFillFields>`);
		}
		if (ds.extraXml?.trim()) {
			lines.push(reindentRawBlock(ds.extraXml, `${indent}\t`));
		}
	} else if (ds.kind === 'DataSetObject') {
		if (ds.dataSource !== undefined && ds.dataSource !== '') {
			lines.push(`${indent}\t<dataSource>${escapeDcsText(ds.dataSource)}</dataSource>`);
		}
		lines.push(`${indent}\t<objectName>${escapeDcsText(ds.objectName)}</objectName>`);
		if (ds.extraXml?.trim()) {
			lines.push(reindentRawBlock(ds.extraXml, `${indent}\t`));
		}
	} else {
		for (const item of ds.items) {
			lines.push(serializeDataSet(item, `${indent}\t`, 'item'));
		}
		if (ds.extraXml?.trim()) {
			lines.push(reindentRawBlock(ds.extraXml, `${indent}\t`));
		}
	}
	lines.push(`${indent}</${tagName}>`);
	return lines.join('\n');
}

function serializeDataSetLink(link: DcsDataSetLinkDto, indent: string): string {
	const lines: string[] = [
		`${indent}<dataSetLink>`,
		`${indent}\t<sourceDataSet>${escapeDcsText(link.sourceDataSet)}</sourceDataSet>`,
		`${indent}\t<destinationDataSet>${escapeDcsText(link.destinationDataSet)}</destinationDataSet>`,
		`${indent}\t<sourceExpression>${escapeDcsText(link.sourceExpression)}</sourceExpression>`,
		`${indent}\t<destinationExpression>${escapeDcsText(link.destinationExpression)}</destinationExpression>`,
	];
	if (link.parameter !== undefined && link.parameter !== '') {
		lines.push(`${indent}\t<parameter>${escapeDcsText(link.parameter)}</parameter>`);
		if (link.parameterListAllowed !== undefined) {
			lines.push(`${indent}\t<parameterListAllowed>${link.parameterListAllowed}</parameterListAllowed>`);
		}
	} else if (link.parameterListAllowed !== undefined) {
		lines.push(`${indent}\t<parameterListAllowed>${link.parameterListAllowed}</parameterListAllowed>`);
	}
	if (link.linkConditionExpression !== undefined && link.linkConditionExpression !== '') {
		lines.push(`${indent}\t<linkConditionExpression>${escapeDcsText(link.linkConditionExpression)}</linkConditionExpression>`);
	}
	if (link.startExpression !== undefined && link.startExpression !== '') {
		lines.push(`${indent}\t<startExpression>${escapeDcsText(link.startExpression)}</startExpression>`);
	}
	if (link.required !== undefined) {
		lines.push(`${indent}\t<required>${link.required}</required>`);
	}
	lines.push(`${indent}</dataSetLink>`);
	return lines.join('\n');
}

function serializeTitleWithMetaLines(
	title: string | undefined,
	rawMeta: DcsRawXmlMeta | undefined,
	indent: string
): string[] {
	if (rawMeta?.titleXml) {
		if (title === rawMeta.parsedTitle) {
			return [reindentRawBlock(rawMeta.titleXml, indent)];
		}
		const parsedFromMeta = parseTitleValueFromRawXml(rawMeta.titleXml);
		if (parsedFromMeta) {
			return serializeTitleLines(title, parsedFromMeta, indent);
		}
	}
	return serializeTitleLines(title, undefined, indent);
}

function serializeCalculatedField(cf: DcsCalculatedFieldDto, indent: string): string {
	const rawMeta = getRawMeta(cf);
	const lines: string[] = [
		`${indent}<calculatedField>`,
		`${indent}\t<dataPath>${escapeDcsText(cf.dataPath)}</dataPath>`,
		`${indent}\t<expression>${escapeDcsText(cf.expression)}</expression>`,
	];
	lines.push(...serializeTitleWithMetaLines(cf.title, rawMeta, `${indent}\t`));
	lines.push(...serializeUseRestrictionLines(cf.useRestriction, `${indent}\t`));
	if (cf.presentationExpression !== undefined && cf.presentationExpression !== '') {
		lines.push(`${indent}\t<presentationExpression>${escapeDcsText(cf.presentationExpression)}</presentationExpression>`);
	}
	lines.push(...serializeValueTypeLines(cf.valueType, rawMeta, `${indent}\t`));
	if (cf.extraXml?.trim()) {
		lines.push(reindentRawBlock(cf.extraXml, `${indent}\t`));
	}
	lines.push(`${indent}</calculatedField>`);
	return lines.join('\n');
}

function serializeTotalField(tf: DcsTotalFieldDto, indent: string): string {
	const lines: string[] = [
		`${indent}<totalField>`,
		`${indent}\t<dataPath>${escapeDcsText(tf.dataPath)}</dataPath>`,
		`${indent}\t<expression>${escapeDcsText(tf.expression)}</expression>`,
	];
	for (const g of tf.groups) {
		if (g.trim()) {
			lines.push(`${indent}\t<group>${escapeDcsText(g)}</group>`);
		}
	}
	lines.push(`${indent}</totalField>`);
	return lines.join('\n');
}

function serializeParameter(param: DcsParameterDto, indent: string): string {
	const rawMeta = getRawMeta(param);
	const lines: string[] = [
		`${indent}<parameter>`,
		`${indent}\t<name>${escapeDcsText(param.name)}</name>`,
	];
	lines.push(...serializeTitleWithMetaLines(param.title, rawMeta, `${indent}\t`));
	lines.push(...serializeValueTypeLines(param.valueType, rawMeta, `${indent}\t`));

	if (rawMeta?.valuesXml && sameStringArray(param.values, rawMeta.parsedValues)) {
		for (const vXml of rawMeta.valuesXml) {
			lines.push(reindentRawBlock(vXml, `${indent}\t`));
		}
	} else if (param.values && param.values.length > 0) {
		const primaryType = param.valueType?.[0] ?? 'xs:string';
		for (const v of param.values) {
			if (v.startsWith('<')) {
				lines.push(`${indent}\t<value xsi:type="${escapeDcsAttr(primaryType)}">\n${reindentRawBlock(v, `${indent}\t\t`)}\n${indent}\t</value>`);
			} else {
				lines.push(`${indent}\t<value xsi:type="${escapeDcsAttr(primaryType)}">${escapeDcsText(v)}</value>`);
			}
		}
	} else {
		lines.push(`${indent}\t<value xsi:nil="true"/>`);
	}

	if (param.useRestriction !== undefined) {
		lines.push(`${indent}\t<useRestriction>${param.useRestriction}</useRestriction>`);
	}
	if (param.expression !== undefined && param.expression !== '') {
		lines.push(`${indent}\t<expression>${escapeDcsText(param.expression)}</expression>`);
	}
	if (param.valueListAllowed !== undefined) {
		lines.push(`${indent}\t<valueListAllowed>${param.valueListAllowed}</valueListAllowed>`);
	}
	if (param.availableAsField !== undefined) {
		lines.push(`${indent}\t<availableAsField>${param.availableAsField}</availableAsField>`);
	}
	if (param.denyIncompleteValues !== undefined) {
		lines.push(`${indent}\t<denyIncompleteValues>${param.denyIncompleteValues}</denyIncompleteValues>`);
	}
	if (param.use !== undefined) {
		lines.push(`${indent}\t<use>${param.use}</use>`);
	}
	if (param.extraXml?.trim()) {
		lines.push(reindentRawBlock(param.extraXml, `${indent}\t`));
	}
	lines.push(`${indent}</parameter>`);
	return lines.join('\n');
}

function serializeSchemaBodyLines(schema: DcsSchemaDto, indent: string): string[] {
	const lines: string[] = [];

	// Strict Top-Level XSD Sequence Order (1..10)
	for (const ds of schema.dataSources) {
		lines.push(serializeDataSource(ds, indent));
	}
	for (const dset of schema.dataSets) {
		lines.push(serializeDataSet(dset, indent, 'dataSet'));
	}
	for (const link of schema.dataSetLinks) {
		lines.push(serializeDataSetLink(link, indent));
	}
	for (const cf of schema.calculatedFields) {
		lines.push(serializeCalculatedField(cf, indent));
	}
	for (const tf of schema.totalFields) {
		lines.push(serializeTotalField(tf, indent));
	}
	for (const p of schema.parameters) {
		lines.push(serializeParameter(p, indent));
	}
	for (const tmpl of schema.preservedSections.templatesXml) {
		if (tmpl.trim()) {
			lines.push(reindentRawBlock(tmpl, indent));
		}
	}
	if (schema.preservedSections.defaultSettingsXml?.trim()) {
		lines.push(reindentRawBlock(schema.preservedSections.defaultSettingsXml, indent));
	}
	for (const ns of schema.nestedSchemas) {
		lines.push(`${indent}<nestedSchema>`);
		lines.push(`${indent}\t<name>${escapeDcsText(ns.name)}</name>`);
		const rawMeta = getRawMeta(ns);
		if (rawMeta?.nestedExtrasXml) {
			for (const ex of rawMeta.nestedExtrasXml) {
				lines.push(reindentRawBlock(ex, `${indent}\t`));
			}
		}
		lines.push(`${indent}\t<schema>`);
		lines.push(...serializeSchemaBodyLines(ns.schema, `${indent}\t\t`));
		lines.push(`${indent}\t</schema>`);
		lines.push(`${indent}</nestedSchema>`);
	}
	for (const sv of schema.settingsVariants) {
		if (sv.rawXml.trim()) {
			lines.push(reindentRawBlock(sv.rawXml, indent));
		}
	}

	return lines;
}

/** Сериализует DTO-модель `DcsSchemaDto` в XML схемы компоновки данных в строгом порядке XSD. */
export function serializeDcsXml(schema: DcsSchemaDto): string {
	const eol = schema.format === 'configurator-dcs' ? '\r\n' : '\n';
	const bodyLines = serializeSchemaBodyLines(schema, '\t');
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		DCS_ROOT_OPEN_TAG,
		...bodyLines,
		'</DataCompositionSchema>',
	];
	return lines.join(eol);
}

// ============================================================================
// Валидация модели
// ============================================================================

function collectDataSetNamesRecursive(
	dataSets: readonly DcsDataSetDto[],
	allNames: Map<string, number>
): void {
	for (const ds of dataSets) {
		const trimmed = ds.name.trim();
		if (trimmed) {
			const key = trimmed.toLowerCase();
			allNames.set(key, (allNames.get(key) ?? 0) + 1);
		}
		if (ds.kind === 'DataSetUnion') {
			collectDataSetNamesRecursive(ds.items, allNames);
		}
	}
}

function validateDataSetsRecursive(
	dataSets: readonly DcsDataSetDto[],
	dataSourceNames: Set<string>,
	errors: string[],
	warnings: string[]
): void {
	for (const ds of dataSets) {
		const dsName = ds.name.trim();
		if (!dsName) {
			errors.push(`Набор данных (${ds.kind}) не имеет имени (<name>).`);
		}

		if (ds.kind === 'DataSetQuery') {
			if (!ds.query.trim()) {
				warnings.push(`Набор данных «${dsName || '?'}» содержит пустой текст запроса.`);
			}
			if (ds.dataSource?.trim() && dataSourceNames.size > 0 && !dataSourceNames.has(ds.dataSource.trim().toLowerCase())) {
				warnings.push(`Набор данных «${dsName || '?'}» ссылается на неизвестный источник данных «${ds.dataSource}».`);
			}
		} else if (ds.kind === 'DataSetObject') {
			if (!ds.objectName.trim()) {
				warnings.push(`Набор данных «${dsName || '?'}» (DataSetObject) не задаёт objectName.`);
			}
			if (ds.dataSource?.trim() && dataSourceNames.size > 0 && !dataSourceNames.has(ds.dataSource.trim().toLowerCase())) {
				warnings.push(`Набор данных «${dsName || '?'}» ссылается на неизвестный источник данных «${ds.dataSource}».`);
			}
		} else if (ds.kind === 'DataSetUnion') {
			if (ds.items.length === 0) {
				warnings.push(`Набор-объединение «${dsName || '?'}» не содержит вложенных наборов (<item>).`);
			}
			validateDataSetsRecursive(ds.items, dataSourceNames, errors, warnings);
		}

		const seenPaths = new Set<string>();
		for (const f of ds.fields) {
			const dp = f.dataPath.trim();
			if (!dp) {
				errors.push(`В наборе «${dsName || '?'}» есть поле с пустым <dataPath>.`);
				continue;
			}
			const key = dp.toLowerCase();
			if (seenPaths.has(key)) {
				errors.push(`В наборе «${dsName || '?'}» дублируется поле dataPath «${dp}».`);
			}
			seenPaths.add(key);
			if (f.xsiType !== 'DataSetFieldFolder' && !f.field.trim()) {
				warnings.push(`В наборе «${dsName || '?'}» у поля «${dp}» пустой <field>.`);
			}
		}
	}
}

/** Выполняет структурную и семантическую валидацию схемы компоновки данных. */
export function validateDcsSchema(schema: DcsSchemaDto): DcsSchemaValidationResult {
	const errors: string[] = [];
	const warnings: string[] = [];

	const dataSourceNames = new Set<string>();
	for (const src of schema.dataSources) {
		const name = src.name.trim();
		if (!name) {
			errors.push('Источник данных не имеет имени (<name>).');
			continue;
		}
		const key = name.toLowerCase();
		if (dataSourceNames.has(key)) {
			errors.push(`Дублируется имя источника данных «${name}».`);
		}
		dataSourceNames.add(key);
	}

	const dataSetNameCounts = new Map<string, number>();
	collectDataSetNamesRecursive(schema.dataSets, dataSetNameCounts);
	for (const [key, count] of dataSetNameCounts.entries()) {
		if (count > 1) {
			errors.push(`Дублируется имя набора данных «${key}».`);
		}
	}

	validateDataSetsRecursive(schema.dataSets, dataSourceNames, errors, warnings);

	for (let i = 0; i < schema.dataSetLinks.length; i += 1) {
		const link = schema.dataSetLinks[i];
		const src = link.sourceDataSet.trim();
		const dst = link.destinationDataSet.trim();
		if (!src || !dst) {
			errors.push(`Связь #${i + 1}: не указан sourceDataSet или destinationDataSet.`);
		} else {
			if (!dataSetNameCounts.has(src.toLowerCase())) {
				errors.push(`Связь #${i + 1}: источник «${src}» отсутствует в наборах данных.`);
			}
			if (!dataSetNameCounts.has(dst.toLowerCase())) {
				errors.push(`Связь #${i + 1}: приёмник «${dst}» отсутствует в наборах данных.`);
			}
		}
		if (!link.sourceExpression.trim() || !link.destinationExpression.trim()) {
			errors.push(`Связь #${i + 1}: не заполнены выражения связи.`);
		}
	}

	const calcPaths = new Set<string>();
	for (const cf of schema.calculatedFields) {
		const dp = cf.dataPath.trim();
		if (!dp) {
			errors.push('Вычисляемое поле не имеет <dataPath>.');
		} else {
			const key = dp.toLowerCase();
			if (calcPaths.has(key)) {
				errors.push(`Дублируется вычисляемое поле «${dp}».`);
			}
			calcPaths.add(key);
		}
		if (!cf.expression.trim()) {
			errors.push(`Вычисляемое поле «${dp || '?'}» имеет пустое выражение.`);
		}
	}

	for (const tf of schema.totalFields) {
		const dp = tf.dataPath.trim();
		if (!dp) {
			errors.push('Ресурс (итоговое поле) не имеет <dataPath>.');
		}
		if (!tf.expression.trim()) {
			errors.push(`Ресурс «${dp || '?'}» имеет пустое выражение.`);
		}
	}

	const paramNames = new Set<string>();
	for (const p of schema.parameters) {
		const name = p.name.trim();
		if (!name) {
			errors.push('Параметр схемы не имеет имени (<name>).');
			continue;
		}
		const key = name.toLowerCase();
		if (paramNames.has(key)) {
			errors.push(`Дублируется параметр «${name}».`);
		}
		paramNames.add(key);
	}

	return {
		ok: errors.length === 0,
		errors,
		warnings,
	};
}

// ============================================================================
// Разрешение путей к файлам макетов СКД (EDT .dcs и Конфигуратор Ext/Template.xml)
// ============================================================================

async function fileExists(fsPath: string): Promise<boolean> {
	try {
		const st = await fs.stat(fsPath);
		return st.isFile();
	} catch {
		return false;
	}
}

async function readHeadSafe(fsPath: string): Promise<string> {
	try {
		const content = await fs.readFile(fsPath, 'utf8');
		return content;
	} catch {
		return '';
	}
}

function extractMdoDcsTemplateNames(mdoXml: string): string[] {
	const names: string[] = [];
	const mainMatch = /<mainDataCompositionSchema>\s*[^<]*\.Template\.([^<\s]+)\s*<\/mainDataCompositionSchema>/i.exec(mdoXml);
	if (mainMatch?.[1]) {
		names.push(mainMatch[1].trim());
	}
	const tmplBlocks = mdoXml.matchAll(/<templates\b[^>]*>([\s\S]*?)<\/templates>/g);
	for (const m of tmplBlocks) {
		const body = m[1];
		if (!body.includes('DataCompositionSchema')) {
			continue;
		}
		const nm = /<name>([^<]+)<\/name>/.exec(body);
		if (nm?.[1]) {
			const val = nm[1].trim();
			if (!names.includes(val)) {
				names.push(val);
			}
		}
	}
	return names;
}

/**
 * Находит файл содержимого СКД (`Template.dcs` в EDT или `Ext/Template.xml` в выгрузке Конфигуратора)
 * по пути к `.dcs`, `.xml`, `.mdo` или каталогу макета.
 */
export async function resolveDcsTemplatePath(
	inputPath: string
): Promise<ResolvedDcsTemplatePath | undefined> {
	const cleaned = String(inputPath || '').trim();
	if (!cleaned) {
		return undefined;
	}
	const resolved = path.resolve(cleaned);
	const ext = path.extname(resolved).toLowerCase();

	if (ext === '.dcs') {
		if (!(await fileExists(resolved))) {
			return undefined;
		}
		const parentDir = path.dirname(resolved);
		const parentName = path.basename(parentDir);
		const grandParentName = path.basename(path.dirname(parentDir));
		const title =
			grandParentName === 'Templates'
				? `${path.basename(path.dirname(path.dirname(parentDir)))}.${parentName}`
				: parentName;
		return {
			dcsFsPath: resolved,
			format: 'edt-dcs',
			title,
		};
	}

	if (ext === '.xml') {
		if (await fileExists(resolved)) {
			const content = await readHeadSafe(resolved);
			if (content.includes('DataCompositionSchema') || content.includes('data-composition-system/schema')) {
				const dir = path.dirname(resolved);
				const base = path.basename(dir);
				const titleBase = base.toLowerCase() === 'ext' ? path.basename(path.dirname(dir)) : path.basename(resolved, '.xml');
				return {
					dcsFsPath: resolved,
					format: 'configurator-dcs',
					title: titleBase,
				};
			}
			// Возможно это дескриптор макета Конфигуратора: `Templates/<Name>.xml` -> `<Name>/Ext/Template.xml`
			const dir = path.dirname(resolved);
			const tmplName = path.basename(resolved, '.xml');
			const candidate = path.join(dir, tmplName, 'Ext', 'Template.xml');
			if (await fileExists(candidate)) {
				const cText = await readHeadSafe(candidate);
				if (cText.includes('DataCompositionSchema') || cText.includes('data-composition-system/schema')) {
					return {
						dcsFsPath: candidate,
						format: 'configurator-dcs',
						title: tmplName,
					};
				}
			}
		}
		return undefined;
	}

	if (ext === '.mdo') {
		if (!(await fileExists(resolved))) {
			return undefined;
		}
		const objDir = path.dirname(resolved);
		const objName = path.basename(resolved, '.mdo');
		const mdoXml = await readHeadSafe(resolved);

		// CommonTemplate: Template.dcs лежит прямо рядом с <Name>.mdo
		const directDcs = path.join(objDir, 'Template.dcs');
		if (mdoXml.includes('CommonTemplate') || (await fileExists(directDcs))) {
			if (await fileExists(directDcs)) {
				return {
					dcsFsPath: directDcs,
					format: 'edt-dcs',
					title: objName,
				};
			}
		}

		// Report / DataProcessor: Templates/<TemplateName>/Template.dcs
		const tmplNames = extractMdoDcsTemplateNames(mdoXml);
		for (const tmplName of tmplNames) {
			const candidate = path.join(objDir, 'Templates', tmplName, 'Template.dcs');
			if (await fileExists(candidate)) {
				return {
					dcsFsPath: candidate,
					format: 'edt-dcs',
					title: `${objName}.${tmplName}`,
				};
			}
		}

		// Fallback: первый найденный Templates/*/Template.dcs
		try {
			const templatesDir = path.join(objDir, 'Templates');
			const entries = await fs.readdir(templatesDir, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isDirectory()) {
					continue;
				}
				const candidate = path.join(templatesDir, entry.name, 'Template.dcs');
				if (await fileExists(candidate)) {
					return {
						dcsFsPath: candidate,
						format: 'edt-dcs',
						title: `${objName}.${entry.name}`,
					};
				}
			}
		} catch {
			// no Templates dir
		}
		return undefined;
	}

	// Каталог: проверяем Template.dcs или Ext/Template.xml
	const edtInDir = path.join(resolved, 'Template.dcs');
	if (await fileExists(edtInDir)) {
		return {
			dcsFsPath: edtInDir,
			format: 'edt-dcs',
			title: path.basename(resolved),
		};
	}
	const cfgInDir = path.join(resolved, 'Ext', 'Template.xml');
	if (await fileExists(cfgInDir)) {
		const content = await readHeadSafe(cfgInDir);
		if (content.includes('DataCompositionSchema') || content.includes('data-composition-system/schema')) {
			return {
				dcsFsPath: cfgInDir,
				format: 'configurator-dcs',
				title: path.basename(resolved),
			};
		}
	}

	return undefined;
}

// ============================================================================
// Точечные XML-мутаторы (сохраняют форматирование, комментарии, settingsVariant и др.)
// ============================================================================

function detectIndentAt(xml: string, pos: number, fallback = '\t'): string {
	const lineStart = xml.lastIndexOf('\n', pos) + 1;
	const m = /^([ \t]*)/.exec(xml.slice(lineStart, pos));
	return m ? m[1] : fallback;
}

function detectEol(xml: string): string {
	return xml.includes('\r\n') ? '\r\n' : '\n';
}

function normalizeEol(text: string, eol: string): string {
	return eol === '\r\n' ? text.replace(/\r?\n/g, '\r\n') : text.replace(/\r\n/g, '\n');
}

function removeSliceWithLine(xml: string, start: number, end: number): string {
	let cutStart = start;
	const lineStart = xml.lastIndexOf('\n', start - 1);
	const beforeOnLine = xml.slice(lineStart + 1, start);
	if (/^[ \t]*$/.test(beforeOnLine)) {
		cutStart = lineStart >= 0 ? (lineStart > 0 && xml[lineStart - 1] === '\r' ? lineStart - 1 : lineStart) : 0;
	}
	return xml.slice(0, cutStart) + xml.slice(end);
}

function insertTopLevelElement(xmlText: string, localTag: string, blockXml: string): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	const rootIndent = detectIndentAt(xmlText, root.start, '');
	const childIndent = children[0] ? detectIndentAt(xmlText, children[0].start, `${rootIndent}\t`) : `${rootIndent}\t`;
	const formattedBlock = normalizeEol(reindentRawBlock(blockXml, childIndent), eol);

	if (root.selfClosing) {
		const openTag = xmlText.slice(root.start, root.openTagEnd - 2) + '>';
		return (
			xmlText.slice(0, root.start) +
			openTag +
			eol +
			formattedBlock +
			eol +
			`${rootIndent}</${root.tagName}>` +
			xmlText.slice(root.end)
		);
	}

	// Вставляем сразу после последнего соседа того же тега
	let lastSame: XmlElementSlice | undefined;
	for (const c of children) {
		if (c.localName === localTag) {
			lastSame = c;
		}
	}
	if (lastSame) {
		return xmlText.slice(0, lastSame.end) + eol + formattedBlock + xmlText.slice(lastSame.end);
	}

	// Иначе — перед первым элементом последующих секций XSD
	const targetOrderIdx = XSD_TOP_LEVEL_ORDER.indexOf(localTag);
	if (targetOrderIdx >= 0) {
		for (const c of children) {
			const cIdx = XSD_TOP_LEVEL_ORDER.indexOf(c.localName);
			if (cIdx > targetOrderIdx) {
				const lineStart = xmlText.lastIndexOf('\n', c.start) + 1;
				const insertPos = /^[ \t]*$/.test(xmlText.slice(lineStart, c.start)) ? lineStart : c.start;
				return xmlText.slice(0, insertPos) + formattedBlock + eol + xmlText.slice(insertPos);
			}
		}
	}

	// Иначе — перед закрывающим </DataCompositionSchema>
	const closeLineStart = xmlText.lastIndexOf('\n', root.closeTagStart) + 1;
	const insertPos = /^[ \t]*$/.test(xmlText.slice(closeLineStart, root.closeTagStart))
		? closeLineStart
		: root.closeTagStart;
	const prefix = insertPos > 0 && xmlText[insertPos - 1] !== '\n' ? eol : '';
	return xmlText.slice(0, insertPos) + prefix + formattedBlock + eol + xmlText.slice(insertPos);
}

interface DataSetXmlMatch {
	readonly slice: XmlElementSlice;
	readonly children: XmlElementSlice[];
}

function findDataSetElementRecursive(
	xmlText: string,
	children: XmlElementSlice[],
	targetName: string
): DataSetXmlMatch | undefined {
	const targetLower = targetName.trim().toLowerCase();
	for (const el of children) {
		if (el.localName !== 'dataSet' && el.localName !== 'item') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, el.openTagEnd, el.closeTagStart);
		const nameEl = sub.find((s) => s.localName === 'name');
		const dsName = nameEl ? readElementText(xmlText, nameEl).trim() : '';
		if (dsName.toLowerCase() === targetLower) {
			return { slice: el, children: sub };
		}
		const nested = findDataSetElementRecursive(xmlText, sub, targetName);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function findTopLevelDataSetElement(xmlText: string, targetName: string): DataSetXmlMatch | undefined {
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing) {
		return undefined;
	}
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	return findDataSetElementRecursive(xmlText, children, targetName);
}

function insertChildInsideDataSet(
	xmlText: string,
	dsMatch: DataSetXmlMatch,
	afterLocalTags: readonly string[],
	beforeLocalTags: readonly string[],
	blockXml: string
): string {
	const eol = detectEol(xmlText);
	const dsIndent = detectIndentAt(xmlText, dsMatch.slice.start, '\t');
	const childIndent = dsMatch.children[0]
		? detectIndentAt(xmlText, dsMatch.children[0].start, `${dsIndent}\t`)
		: `${dsIndent}\t`;
	const formattedBlock = normalizeEol(reindentRawBlock(blockXml, childIndent), eol);

	let lastAfter: XmlElementSlice | undefined;
	for (const c of dsMatch.children) {
		if (afterLocalTags.includes(c.localName)) {
			lastAfter = c;
		}
	}
	if (lastAfter) {
		return xmlText.slice(0, lastAfter.end) + eol + formattedBlock + xmlText.slice(lastAfter.end);
	}

	for (const c of dsMatch.children) {
		if (beforeLocalTags.includes(c.localName)) {
			const lineStart = xmlText.lastIndexOf('\n', c.start) + 1;
			const insertPos = /^[ \t]*$/.test(xmlText.slice(lineStart, c.start)) ? lineStart : c.start;
			return xmlText.slice(0, insertPos) + formattedBlock + eol + xmlText.slice(insertPos);
		}
	}

	const closeLineStart = xmlText.lastIndexOf('\n', dsMatch.slice.closeTagStart) + 1;
	const insertPos = /^[ \t]*$/.test(xmlText.slice(closeLineStart, dsMatch.slice.closeTagStart))
		? closeLineStart
		: dsMatch.slice.closeTagStart;
	return xmlText.slice(0, insertPos) + formattedBlock + eol + xmlText.slice(insertPos);
}

/**
 * Точечно обновляет `<query>` указанного набора данных (`DataSetQuery`) с экранированием `&`, `<`, `>`,
 * опционально добавляет недостающие `<field xsi:type="DataSetFieldField">` и `<parameter>`.
 */
export function setDcsDataSetQuery(
	xmlText: string,
	dataSetName: string,
	queryText: string,
	options?: {
		readonly autoFillFields?: boolean;
		readonly autoFillParameters?: boolean;
		readonly selectedFields?: readonly { dataPath: string; field: string; title?: string }[];
	}
): string {
	let result = xmlText;
	const dsMatch = findTopLevelDataSetElement(result, dataSetName);
	if (!dsMatch) {
		return result;
	}

	const escapedQuery = escapeDcsText(queryText);
	const queryEl = dsMatch.children.find((c) => c.localName === 'query');
	if (queryEl) {
		if (queryEl.selfClosing) {
			result =
				result.slice(0, queryEl.start) +
				`<query>${escapedQuery}</query>` +
				result.slice(queryEl.end);
		} else {
			result =
				result.slice(0, queryEl.openTagEnd) +
				escapedQuery +
				result.slice(queryEl.closeTagStart);
		}
	} else {
		result = insertChildInsideDataSet(
			result,
			dsMatch,
			['dataSource', 'field', 'name'],
			['autoFillFields', 'useQueryGroupIfPossible'],
			`<query>${escapedQuery}</query>`
		);
	}

	if (options?.autoFillFields) {
		const desiredFields =
			options.selectedFields ??
			extractQuerySelectedFields(queryText).map((f) => ({
				dataPath: f.dataPath,
				field: f.field,
				...(f.title ? { title: f.title } : {}),
			}));

		for (const f of desiredFields) {
			const currentDs = findTopLevelDataSetElement(result, dataSetName);
			if (!currentDs) {
				break;
			}
			const existingField = currentDs.children.find((c) => {
				if (c.localName !== 'field') {
					return false;
				}
				const sub = scanDirectChildElements(result, c.openTagEnd, c.closeTagStart);
				const dpEl = sub.find((s) => s.localName === 'dataPath');
				const dp = dpEl ? readElementText(result, dpEl).trim() : '';
				return dp.toLowerCase() === f.dataPath.trim().toLowerCase();
			});
			// Сохраняем существующие настроенные поля нетронутыми
			if (!existingField) {
				const fieldBlock = serializeDataSetField(
					{
						xsiType: 'DataSetFieldField',
						dataPath: f.dataPath,
						field: f.field,
						...(f.title ? { title: f.title } : {}),
					},
					''
				);
				result = insertChildInsideDataSet(
					result,
					currentDs,
					['field', 'name'],
					['dataSource', 'query', 'autoFillFields'],
					fieldBlock
				);
			}
		}
	}

	if (options?.autoFillParameters) {
		const queryParams = extractQueryParameters(queryText);
		for (const pName of queryParams) {
			const root = findRootSchemaSlice(result);
			if (!root || root.selfClosing) {
				break;
			}
			const topChildren = scanDirectChildElements(result, root.openTagEnd, root.closeTagStart);
			const exists = topChildren.some((c) => {
				if (c.localName !== 'parameter') {
					return false;
				}
				const sub = scanDirectChildElements(result, c.openTagEnd, c.closeTagStart);
				const nm = sub.find((s) => s.localName === 'name');
				return (nm ? readElementText(result, nm).trim() : '').toLowerCase() === pName.toLowerCase();
			});
			if (!exists) {
				const paramXml = serializeParameter(
					{
						name: pName,
						title: pName,
						useRestriction: false,
					},
					''
				);
				result = insertTopLevelElement(result, 'parameter', paramXml);
			}
		}
	}

	return result;
}

/** Точечно добавляет или заменяет `<dataSet>` (включая вложенные `<item>` внутри `DataSetUnion`) в XML схемы СКД. */
export function upsertDcsDataSetXml(
	xmlText: string,
	dataSet: DcsDataSetDto,
	prevName?: string
): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const targetName = prevName ?? dataSet.name;
	const existing = findTopLevelDataSetElement(xmlText, targetName);
	if (existing) {
		const tagName: 'dataSet' | 'item' = existing.slice.localName === 'item' ? 'item' : 'dataSet';
		const indent = detectIndentAt(xmlText, existing.slice.start, tagName === 'item' ? '\t\t' : '\t');
		const block = normalizeEol(serializeDataSet(dataSet, indent, tagName), eol);
		return xmlText.slice(0, existing.slice.start) + block.trimStart() + xmlText.slice(existing.slice.end);
	}

	return insertTopLevelElement(xmlText, 'dataSet', serializeDataSet(dataSet, '', 'dataSet'));
}

/** Точечно удаляет `<dataSet>` (включая вложенные `<item>` внутри `DataSetUnion`) по имени из XML схемы СКД. */
export function deleteDcsDataSetXml(xmlText: string, name: string): string {
	const existing = findTopLevelDataSetElement(xmlText, name);
	if (!existing) {
		return xmlText;
	}
	return removeSliceWithLine(xmlText, existing.slice.start, existing.slice.end);
}

/** Точечно добавляет или обновляет `<field>` внутри указанного набора данных. */
export function upsertDcsDataSetFieldXml(
	xmlText: string,
	dataSetName: string,
	field: DcsDataSetFieldDto,
	prevDataPath?: string
): string {
	const dsMatch = findTopLevelDataSetElement(xmlText, dataSetName);
	if (!dsMatch) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const targetPath = (prevDataPath ?? field.dataPath).trim().toLowerCase();

	for (const c of dsMatch.children) {
		if (c.localName !== 'field') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const dpEl = sub.find((s) => s.localName === 'dataPath');
		const dp = dpEl ? readElementText(xmlText, dpEl).trim().toLowerCase() : '';
		if (dp === targetPath) {
			const indent = detectIndentAt(xmlText, c.start, '\t\t');
			const block = normalizeEol(serializeDataSetField(field, indent), eol);
			return xmlText.slice(0, c.start) + block.trimStart() + xmlText.slice(c.end);
		}
	}

	return insertChildInsideDataSet(
		xmlText,
		dsMatch,
		['field', 'name'],
		['dataSource', 'query', 'objectName', 'item', 'autoFillFields'],
		serializeDataSetField(field, '')
	);
}

/** Точечно удаляет `<field>` по `dataPath` из указанного набора данных. */
export function deleteDcsDataSetFieldXml(
	xmlText: string,
	dataSetName: string,
	dataPath: string
): string {
	const dsMatch = findTopLevelDataSetElement(xmlText, dataSetName);
	if (!dsMatch) {
		return xmlText;
	}
	const targetPath = dataPath.trim().toLowerCase();
	for (const c of dsMatch.children) {
		if (c.localName !== 'field') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const dpEl = sub.find((s) => s.localName === 'dataPath');
		const dp = dpEl ? readElementText(xmlText, dpEl).trim().toLowerCase() : '';
		if (dp === targetPath) {
			return removeSliceWithLine(xmlText, c.start, c.end);
		}
	}
	return xmlText;
}

/** Точечно добавляет или обновляет `<dataSetLink>` по индексу в XML схемы СКД. */
export function upsertDcsDataSetLinkXml(
	xmlText: string,
	link: DcsDataSetLinkDto,
	index?: number
): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const children = root.selfClosing
		? []
		: scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	const links = children.filter((c) => c.localName === 'dataSetLink');

	if (index !== undefined && index >= 0 && index < links.length) {
		const target = links[index];
		const indent = detectIndentAt(xmlText, target.start, '\t');
		const block = normalizeEol(serializeDataSetLink(link, indent), eol);
		return xmlText.slice(0, target.start) + block.trimStart() + xmlText.slice(target.end);
	}

	return insertTopLevelElement(xmlText, 'dataSetLink', serializeDataSetLink(link, ''));
}

/** Точечно удаляет `<dataSetLink>` по индексу из XML схемы СКД. */
export function deleteDcsDataSetLinkXml(xmlText: string, index: number): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing || index < 0) {
		return xmlText;
	}
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	const links = children.filter((c) => c.localName === 'dataSetLink');
	if (index >= links.length) {
		return xmlText;
	}
	const target = links[index];
	return removeSliceWithLine(xmlText, target.start, target.end);
}

/** Точечно добавляет или обновляет `<calculatedField>` в XML схемы СКД. */
export function upsertDcsCalculatedFieldXml(
	xmlText: string,
	field: DcsCalculatedFieldDto,
	prevDataPath?: string
): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const targetPath = (prevDataPath ?? field.dataPath).trim().toLowerCase();
	const children = root.selfClosing
		? []
		: scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);

	for (const c of children) {
		if (c.localName !== 'calculatedField') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const dpEl = sub.find((s) => s.localName === 'dataPath');
		const dp = dpEl ? readElementText(xmlText, dpEl).trim().toLowerCase() : '';
		if (dp === targetPath) {
			const indent = detectIndentAt(xmlText, c.start, '\t');
			const block = normalizeEol(serializeCalculatedField(field, indent), eol);
			return xmlText.slice(0, c.start) + block.trimStart() + xmlText.slice(c.end);
		}
	}

	return insertTopLevelElement(xmlText, 'calculatedField', serializeCalculatedField(field, ''));
}

/** Точечно удаляет `<calculatedField>` по `dataPath` из XML схемы СКД. */
export function deleteDcsCalculatedFieldXml(xmlText: string, dataPath: string): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing) {
		return xmlText;
	}
	const targetPath = dataPath.trim().toLowerCase();
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	for (const c of children) {
		if (c.localName !== 'calculatedField') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const dpEl = sub.find((s) => s.localName === 'dataPath');
		const dp = dpEl ? readElementText(xmlText, dpEl).trim().toLowerCase() : '';
		if (dp === targetPath) {
			return removeSliceWithLine(xmlText, c.start, c.end);
		}
	}
	return xmlText;
}

/** Точечно добавляет или обновляет `<totalField>` (ресурс) по индексу или `dataPath` в XML схемы СКД. */
export function upsertDcsTotalFieldXml(
	xmlText: string,
	total: DcsTotalFieldDto,
	index?: number
): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const children = root.selfClosing
		? []
		: scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	const totals = children.filter((c) => c.localName === 'totalField');

	if (index !== undefined && index >= 0 && index < totals.length) {
		const target = totals[index];
		const indent = detectIndentAt(xmlText, target.start, '\t');
		const block = normalizeEol(serializeTotalField(total, indent), eol);
		return xmlText.slice(0, target.start) + block.trimStart() + xmlText.slice(target.end);
	}

	return insertTopLevelElement(xmlText, 'totalField', serializeTotalField(total, ''));
}

/** Точечно удаляет `<totalField>` по индексу из XML схемы СКД. */
export function deleteDcsTotalFieldXml(xmlText: string, index: number): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing || index < 0) {
		return xmlText;
	}
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	const totals = children.filter((c) => c.localName === 'totalField');
	if (index >= totals.length) {
		return xmlText;
	}
	const target = totals[index];
	return removeSliceWithLine(xmlText, target.start, target.end);
}

/** Точечно добавляет или обновляет `<parameter>` в XML схемы СКД. */
export function upsertDcsParameterXml(
	xmlText: string,
	param: DcsParameterDto,
	prevName?: string
): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root) {
		return xmlText;
	}
	const eol = detectEol(xmlText);
	const targetName = (prevName ?? param.name).trim().toLowerCase();
	const children = root.selfClosing
		? []
		: scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);

	for (const c of children) {
		if (c.localName !== 'parameter') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const nmEl = sub.find((s) => s.localName === 'name');
		const nm = nmEl ? readElementText(xmlText, nmEl).trim().toLowerCase() : '';
		if (nm === targetName) {
			const indent = detectIndentAt(xmlText, c.start, '\t');
			const block = normalizeEol(serializeParameter(param, indent), eol);
			return xmlText.slice(0, c.start) + block.trimStart() + xmlText.slice(c.end);
		}
	}

	return insertTopLevelElement(xmlText, 'parameter', serializeParameter(param, ''));
}

/** Точечно удаляет `<parameter>` по имени из XML схемы СКД. */
export function deleteDcsParameterXml(xmlText: string, name: string): string {
	const root = findRootSchemaSlice(xmlText);
	if (!root || root.selfClosing) {
		return xmlText;
	}
	const targetName = name.trim().toLowerCase();
	const children = scanDirectChildElements(xmlText, root.openTagEnd, root.closeTagStart);
	for (const c of children) {
		if (c.localName !== 'parameter') {
			continue;
		}
		const sub = scanDirectChildElements(xmlText, c.openTagEnd, c.closeTagStart);
		const nmEl = sub.find((s) => s.localName === 'name');
		const nm = nmEl ? readElementText(xmlText, nmEl).trim().toLowerCase() : '';
		if (nm === targetName) {
			return removeSliceWithLine(xmlText, c.start, c.end);
		}
	}
	return xmlText;
}

// ============================================================================
// Чистые DTO CRUD-хелперы
// ============================================================================

function upsertDataSetRecursive(
	dataSets: readonly DcsDataSetDto[],
	dataSet: DcsDataSetDto,
	targetLower: string
): { updated: DcsDataSetDto[]; replaced: boolean } {
	let replaced = false;
	const updated = dataSets.map((ds): DcsDataSetDto => {
		if (ds.name.trim().toLowerCase() === targetLower) {
			replaced = true;
			return dataSet;
		}
		if (ds.kind === 'DataSetUnion') {
			const nested = upsertDataSetRecursive(ds.items, dataSet, targetLower);
			if (nested.replaced) {
				replaced = true;
				return { ...ds, items: nested.updated };
			}
		}
		return ds;
	});
	return { updated, replaced };
}

function deleteDataSetRecursive(
	dataSets: readonly DcsDataSetDto[],
	targetLower: string
): DcsDataSetDto[] {
	const out: DcsDataSetDto[] = [];
	for (const ds of dataSets) {
		if (ds.name.trim().toLowerCase() === targetLower) {
			continue;
		}
		if (ds.kind === 'DataSetUnion') {
			out.push({ ...ds, items: deleteDataSetRecursive(ds.items, targetLower) });
		} else {
			out.push(ds);
		}
	}
	return out;
}

/** Добавляет или обновляет набор данных (включая вложенные в `DataSetUnion`) в DTO `DcsSchemaDto`. */
export function upsertDcsDataSet(
	schema: DcsSchemaDto,
	dataSet: DcsDataSetDto,
	prevName?: string
): DcsSchemaDto {
	const target = (prevName ?? dataSet.name).trim().toLowerCase();
	const res = upsertDataSetRecursive(schema.dataSets, dataSet, target);
	if (res.replaced) {
		return { ...schema, dataSets: res.updated };
	}
	return { ...schema, dataSets: [...schema.dataSets, dataSet] };
}

/** Удаляет набор данных по имени (включая вложенные в `DataSetUnion`) из DTO `DcsSchemaDto`. */
export function deleteDcsDataSet(schema: DcsSchemaDto, name: string): DcsSchemaDto {
	const target = name.trim().toLowerCase();
	return {
		...schema,
		dataSets: deleteDataSetRecursive(schema.dataSets, target),
	};
}

function mapDataSetFieldsRecursive(
	dataSets: readonly DcsDataSetDto[],
	dataSetName: string,
	transform: (fields: readonly DcsDataSetFieldDto[]) => readonly DcsDataSetFieldDto[]
): { updated: DcsDataSetDto[]; changed: boolean } {
	const target = dataSetName.trim().toLowerCase();
	let changed = false;
	const updated = dataSets.map((ds): DcsDataSetDto => {
		if (ds.name.trim().toLowerCase() === target) {
			changed = true;
			return { ...ds, fields: transform(ds.fields) };
		}
		if (ds.kind === 'DataSetUnion') {
			const nested = mapDataSetFieldsRecursive(ds.items, dataSetName, transform);
			if (nested.changed) {
				changed = true;
				return { ...ds, items: nested.updated };
			}
		}
		return ds;
	});
	return { updated, changed };
}

/** Добавляет или обновляет поле в наборе данных DTO `DcsSchemaDto`. */
export function upsertDcsDataSetField(
	schema: DcsSchemaDto,
	dataSetName: string,
	field: DcsDataSetFieldDto,
	prevDataPath?: string
): DcsSchemaDto {
	const targetPath = (prevDataPath ?? field.dataPath).trim().toLowerCase();
	const res = mapDataSetFieldsRecursive(schema.dataSets, dataSetName, (fields) => {
		const idx = fields.findIndex((f) => f.dataPath.trim().toLowerCase() === targetPath);
		const next = [...fields];
		if (idx >= 0) {
			next[idx] = field;
		} else {
			next.push(field);
		}
		return next;
	});
	return res.changed ? { ...schema, dataSets: res.updated } : schema;
}

/** Удаляет поле по `dataPath` из набора данных DTO `DcsSchemaDto`. */
export function deleteDcsDataSetField(
	schema: DcsSchemaDto,
	dataSetName: string,
	dataPath: string
): DcsSchemaDto {
	const targetPath = dataPath.trim().toLowerCase();
	const res = mapDataSetFieldsRecursive(schema.dataSets, dataSetName, (fields) =>
		fields.filter((f) => f.dataPath.trim().toLowerCase() !== targetPath)
	);
	return res.changed ? { ...schema, dataSets: res.updated } : schema;
}

/** Добавляет или обновляет связь наборов данных в DTO `DcsSchemaDto`. */
export function upsertDcsDataSetLink(
	schema: DcsSchemaDto,
	link: DcsDataSetLinkDto,
	index?: number
): DcsSchemaDto {
	const next = [...schema.dataSetLinks];
	if (index !== undefined && index >= 0 && index < next.length) {
		next[index] = link;
	} else {
		next.push(link);
	}
	return { ...schema, dataSetLinks: next };
}

/** Удаляет связь наборов данных по индексу из DTO `DcsSchemaDto`. */
export function deleteDcsDataSetLink(schema: DcsSchemaDto, index: number): DcsSchemaDto {
	if (index < 0 || index >= schema.dataSetLinks.length) {
		return schema;
	}
	return {
		...schema,
		dataSetLinks: schema.dataSetLinks.filter((_, i) => i !== index),
	};
}

/** Добавляет или обновляет вычисляемое поле в DTO `DcsSchemaDto`. */
export function upsertDcsCalculatedField(
	schema: DcsSchemaDto,
	field: DcsCalculatedFieldDto,
	prevDataPath?: string
): DcsSchemaDto {
	const target = (prevDataPath ?? field.dataPath).trim().toLowerCase();
	const idx = schema.calculatedFields.findIndex((cf) => cf.dataPath.trim().toLowerCase() === target);
	const next = [...schema.calculatedFields];
	if (idx >= 0) {
		next[idx] = field;
	} else {
		next.push(field);
	}
	return { ...schema, calculatedFields: next };
}

/** Удаляет вычисляемое поле по `dataPath` из DTO `DcsSchemaDto`. */
export function deleteDcsCalculatedField(schema: DcsSchemaDto, dataPath: string): DcsSchemaDto {
	const target = dataPath.trim().toLowerCase();
	return {
		...schema,
		calculatedFields: schema.calculatedFields.filter((cf) => cf.dataPath.trim().toLowerCase() !== target),
	};
}

/** Добавляет или обновляет ресурс (итоговое поле) в DTO `DcsSchemaDto`. */
export function upsertDcsTotalField(
	schema: DcsSchemaDto,
	total: DcsTotalFieldDto,
	index?: number
): DcsSchemaDto {
	const next = [...schema.totalFields];
	if (index !== undefined && index >= 0 && index < next.length) {
		next[index] = total;
	} else {
		next.push(total);
	}
	return { ...schema, totalFields: next };
}

/** Удаляет ресурс (итоговое поле) по индексу из DTO `DcsSchemaDto`. */
export function deleteDcsTotalField(schema: DcsSchemaDto, index: number): DcsSchemaDto {
	if (index < 0 || index >= schema.totalFields.length) {
		return schema;
	}
	return {
		...schema,
		totalFields: schema.totalFields.filter((_, i) => i !== index),
	};
}

/** Добавляет или обновляет параметр в DTO `DcsSchemaDto`. */
export function upsertDcsParameter(
	schema: DcsSchemaDto,
	param: DcsParameterDto,
	prevName?: string
): DcsSchemaDto {
	const target = (prevName ?? param.name).trim().toLowerCase();
	const idx = schema.parameters.findIndex((p) => p.name.trim().toLowerCase() === target);
	const next = [...schema.parameters];
	if (idx >= 0) {
		next[idx] = param;
	} else {
		next.push(param);
	}
	return { ...schema, parameters: next };
}

/** Удаляет параметр по имени из DTO `DcsSchemaDto`. */
export function deleteDcsParameter(schema: DcsSchemaDto, name: string): DcsSchemaDto {
	const target = name.trim().toLowerCase();
	return {
		...schema,
		parameters: schema.parameters.filter((p) => p.name.trim().toLowerCase() !== target),
	};
}
