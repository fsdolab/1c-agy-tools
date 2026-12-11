/**
 * Безопасное добавление, редактирование и удаление реквизитов формы (`<attributes>`)
 * и их колонок (`<columns>`) в формате 1C:EDT `Form.form`.
 * @module edtFormAttributeMutator
 */

import {
	canBeMainAttribute,
	getFormAttributeTypeProfile,
	resolveFormAttributeExtInfoType,
} from './edtFormAttributeSpec';
import { ensureXmlNamespace } from './edtFormItemMutator';

export interface ValueTypeQualifiers {
	readonly stringLength?: number;
	readonly stringFixed?: boolean;
	readonly numberPrecision?: number;
	readonly numberScale?: number;
	readonly numberNonNegative?: boolean;
	readonly dateFractions?: 'Date' | 'Time' | 'DateTime';
	readonly binaryLength?: number;
	readonly binaryFixed?: boolean;
}

export interface ParsedValueType {
	readonly types: string[];
	readonly qualifiers: ValueTypeQualifiers;
}

export type DynamicListKeyTypeValue = 'Auto' | 'FieldValue' | 'RowKey' | 'RowNumber';

export interface DynamicListFieldDto {
	readonly dataPath: string;
	readonly field: string;
	readonly title?: string;
	readonly useRestrictionField?: boolean;
	readonly useRestrictionCondition?: boolean;
	readonly useRestrictionGroup?: boolean;
	readonly useRestrictionOrder?: boolean;
}

export interface DynamicListCalculatedFieldDto {
	readonly dataPath: string;
	readonly expression: string;
	readonly title?: string;
}

export interface DynamicListParameterDto {
	readonly name: string;
	readonly title?: string;
	readonly expression?: string;
	readonly useRestriction?: boolean;
}

export interface DynamicListSettingsSummary {
	readonly filterCount: number;
	readonly orderCount: number;
	readonly groupCount: number;
	readonly appearanceCount: number;
}

export interface DynamicListExtInfoDto {
	readonly mainTable?: string;
	readonly customQuery?: boolean;
	readonly dynamicDataRead?: boolean;
	readonly autoFillAvailableFields?: boolean;
	readonly autoSaveUserSettings?: boolean;
	readonly getInvisibleFieldPresentations?: boolean;
	readonly queryText?: string;
	readonly keyType?: DynamicListKeyTypeValue;
	readonly keyField?: readonly string[];
	readonly fields?: readonly DynamicListFieldDto[];
	readonly calculatedFields?: readonly DynamicListCalculatedFieldDto[];
	readonly parameters?: readonly DynamicListParameterDto[];
	readonly listSettingsSummary?: DynamicListSettingsSummary;
	readonly hasXmlExtInfo?: boolean;
}

export interface ValueListExtInfoDto {
	readonly itemValueType: ParsedValueType;
	readonly hasXmlExtInfo?: boolean;
}

export interface RoleAccessOverride {
	readonly role: string;
	readonly value: boolean;
}

export interface AdjustableBooleanDto {
	readonly common: boolean;
	readonly forRoles: readonly RoleAccessOverride[];
}

export interface EdtFormAttributeDetails {
	readonly name: string;
	readonly title: string;
	readonly id?: number;
	readonly main: boolean;
	readonly savedData: boolean;
	readonly fillChecking: string;
	readonly valueType: ParsedValueType;
	readonly extInfoXsiType?: string;
	readonly hasXmlExtInfo?: boolean;
	readonly dynamicList?: DynamicListExtInfoDto;
	readonly valueList?: ValueListExtInfoDto;
	readonly view: AdjustableBooleanDto;
	readonly edit: AdjustableBooleanDto;
	readonly functionalOptions: readonly string[];
}

export interface FormAttributeInput {
	readonly name: string;
	readonly title?: string;
	readonly type?: string;
	readonly types?: readonly string[];
	readonly qualifiers?: ValueTypeQualifiers;
	readonly length?: number;
	readonly fixed?: boolean;
	readonly precision?: number;
	readonly scale?: number;
	readonly nonNegative?: boolean;
	readonly dateFractions?: 'Date' | 'Time' | 'DateTime';
	readonly main?: boolean;
	readonly savedData?: boolean;
	readonly fillChecking?: string;
	readonly dynamicList?: DynamicListExtInfoDto;
	readonly valueList?: { readonly itemValueType?: ParsedValueType };
	readonly view?: AdjustableBooleanDto;
	readonly edit?: AdjustableBooleanDto;
	readonly functionalOptions?: readonly string[];
}

export interface FormAttributeUpdate {
	readonly name?: string;
	readonly title?: string;
	readonly type?: string;
	readonly types?: readonly string[];
	readonly qualifiers?: ValueTypeQualifiers;
	readonly length?: number;
	readonly fixed?: boolean;
	readonly precision?: number;
	readonly scale?: number;
	readonly nonNegative?: boolean;
	readonly dateFractions?: 'Date' | 'Time' | 'DateTime';
	readonly main?: boolean;
	readonly savedData?: boolean;
	readonly fillChecking?: string;
	readonly dynamicList?: DynamicListExtInfoDto;
	readonly valueList?: { readonly itemValueType?: ParsedValueType };
	readonly view?: AdjustableBooleanDto;
	readonly edit?: AdjustableBooleanDto;
	readonly functionalOptions?: readonly string[];
	readonly repairExtInfo?: boolean;
	readonly cascadeDataPath?: boolean;
}

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function findTopLevelAttributeBlocks(formXml: string): Array<{ start: number; end: number; name: string; id: number; main: boolean }> {
	const blocks: Array<{ start: number; end: number; name: string; id: number; main: boolean }> = [];
	const openRe = /<attributes\b[^>]*>/g;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(formXml)) !== null) {
		const start = match.index;
		const closeIdx = formXml.indexOf('</attributes>', start);
		if (closeIdx === -1) {
			break;
		}
		const end = closeIdx + '</attributes>'.length;
		const block = formXml.slice(start, end);
		const lineStart = formXml.lastIndexOf('\n', start) + 1;
		const indent = formXml.slice(lineStart, start);
		if (indent.length <= 4) {
			const nameMatch = /<name>([^<]+)<\/name>/.exec(block);
			const idMatch = /<id>(\d+)<\/id>/.exec(block);
			const main = /<main>true<\/main>/.test(block);
			blocks.push({
				start,
				end,
				name: nameMatch ? nameMatch[1] : '',
				id: idMatch ? Number(idMatch[1]) : 0,
				main,
			});
		}
		openRe.lastIndex = end;
	}
	return blocks;
}

function readTitleFromBlock(block: string): string {
	const match = /<title>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?<\/title>/.exec(block);
	return match ? match[1] : '';
}

/** Разбирает `<valueType>...</valueType>` (или `<itemValueType>...</itemValueType>`) из фрагмента XML EDT. */
export function parseValueTypeXml(blockXml: string, tagName: 'valueType' | 'itemValueType' = 'valueType'): ParsedValueType {
	const re = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`);
	const vtMatch = re.exec(blockXml);
	if (!vtMatch) {
		return { types: [], qualifiers: {} };
	}
	const inner = vtMatch[1];
	const types = [...inner.matchAll(/<types>([^<]+)<\/types>/g)].map((m) => m[1].trim()).filter(Boolean);

	const strBlock = /<stringQualifiers(?:\s*\/>|>([\s\S]*?)<\/stringQualifiers>)/.exec(inner)?.[1] ?? '';
	const strLenMatch = /<length>(\d+)<\/length>/.exec(strBlock);
	const stringFixed = /<fixed>true<\/fixed>/.test(strBlock);

	const numBlock = /<numberQualifiers(?:\s*\/>|>([\s\S]*?)<\/numberQualifiers>)/.exec(inner)?.[1] ?? '';
	const precisionMatch = /<precision>(\d+)<\/precision>/.exec(numBlock);
	const scaleMatch = /<scale>(\d+)<\/scale>/.exec(numBlock);
	const numberNonNegative = /<nonNegative>true<\/nonNegative>/.test(numBlock);

	const dateBlock = /<dateQualifiers(?:\s*\/>|>([\s\S]*?)<\/dateQualifiers>)/.exec(inner)?.[1] ?? '';
	const dateFractionsMatch = /<dateFractions>(Date|Time|DateTime)<\/dateFractions>/.exec(dateBlock);

	const binBlock = /<binaryDataQualifiers(?:\s*\/>|>([\s\S]*?)<\/binaryDataQualifiers>)/.exec(inner)?.[1] ?? '';
	const binLenMatch = /<length>(\d+)<\/length>/.exec(binBlock);
	const binaryFixed = /<fixed>true<\/fixed>/.test(binBlock);

	const qualifiers: ValueTypeQualifiers = {
		...(types.includes('String') || strBlock || strLenMatch
			? {
					stringLength: strLenMatch ? Number(strLenMatch[1]) : 0,
					stringFixed,
				}
			: {}),
		...(types.includes('Number') || numBlock || precisionMatch || scaleMatch
			? {
					numberPrecision: precisionMatch ? Number(precisionMatch[1]) : 10,
					numberScale: scaleMatch ? Number(scaleMatch[1]) : 0,
					numberNonNegative,
				}
			: {}),
		...(types.includes('Date') || dateBlock || dateFractionsMatch
			? {
					dateFractions: (dateFractionsMatch?.[1] as 'Date' | 'Time' | 'DateTime' | undefined) ?? 'DateTime',
				}
			: {}),
		...(types.includes('BinaryData') || binBlock || binLenMatch
			? {
					binaryLength: binLenMatch ? Number(binLenMatch[1]) : 0,
					binaryFixed,
				}
			: {}),
	};

	return { types, qualifiers };
}

function unescapeXml(value: string): string {
	return value
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&amp;', '&');
}

function readBoolTag(block: string, tag: string, defaultValue: boolean): boolean {
	const m = new RegExp(`<${tag}>(true|false)</${tag}>`).exec(block);
	if (!m) {
		return defaultValue;
	}
	return m[1] === 'true';
}

function readTextTag(block: string, tag: string): string {
	const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
	return m ? unescapeXml(m[1]).trim() : '';
}

function isDynamicListTypes(types: readonly string[]): boolean {
	return getFormAttributeTypeProfile(types, false).objectSectionKind === 'dynamicList';
}

function isValueListTypes(types: readonly string[]): boolean {
	return getFormAttributeTypeProfile(types, false).objectSectionKind === 'valueList';
}

export function parseAdjustableBooleanXml(scopeBlock: string, tag: 'view' | 'edit'): AdjustableBooleanDto {
	const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(scopeBlock);
	if (!m) {
		return { common: true, forRoles: [] };
	}
	const inner = m[1];
	const common = /<common>(true|false)<\/common>/.exec(inner)?.[1] !== 'false';
	const forRoles: RoleAccessOverride[] = [];
	for (const fm of inner.matchAll(/<for>([\s\S]*?)<\/for>/g)) {
		const fBlock = fm[1];
		const role = /<role>([^<]+)<\/role>/.exec(fBlock)?.[1]?.trim() ?? '';
		if (!role) {
			continue;
		}
		const valMatch = /<value>(true|false)<\/value>/.exec(fBlock);
		const value = valMatch ? valMatch[1] === 'true' : false;
		forRoles.push({ role, value });
	}
	return { common, forRoles };
}

function buildAdjustableBooleanXml(tag: 'view' | 'edit', dto: AdjustableBooleanDto, indent: string): string {
	const sub = `${indent}  `;
	const lines = [
		`${indent}<${tag}>`,
		`${sub}<common>${dto.common ? 'true' : 'false'}</common>`,
	];
	for (const item of dto.forRoles) {
		const roleRef = item.role.trim();
		if (!roleRef) {
			continue;
		}
		lines.push(`${sub}<for>`);
		if (item.value) {
			lines.push(`${sub}  <value>true</value>`);
		}
		lines.push(`${sub}  <role>${escapeXml(roleRef)}</role>`);
		lines.push(`${sub}</for>`);
	}
	lines.push(`${indent}</${tag}>`);
	return lines.join('\n');
}

function parseFunctionalOptionsXml(scopeBlock: string): string[] {
	return [...scopeBlock.matchAll(/<functionalOptions>([^<]+)<\/functionalOptions>/g)]
		.map((m) => unescapeXml(m[1]).trim())
		.filter(Boolean);
}

function readDcsPresentationTitle(block: string): string {
	const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/.exec(block);
	if (!titleMatch) {
		return '';
	}
	const valMatch = /<value>([^<]*)<\/value>/.exec(titleMatch[1]);
	return valMatch ? unescapeXml(valMatch[1]).trim() : '';
}

function summarizeListSettings(inner: string): DynamicListSettingsSummary {
	const lsMatch = /<listSettings\b[^>]*>([\s\S]*?)<\/listSettings>/.exec(inner);
	if (!lsMatch) {
		return { filterCount: 0, orderCount: 0, groupCount: 0, appearanceCount: 0 };
	}
	const ls = lsMatch[1];
	const countItemsInSection = (tag: string): number => {
		const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`).exec(ls);
		if (!m) {return 0;}
		return [...m[1].matchAll(/<items\b/g)].length;
	};
	return {
		filterCount: countItemsInSection('filter'),
		orderCount: countItemsInSection('order'),
		groupCount: countItemsInSection('group') || [...ls.matchAll(/xsi:type="settings:DataCompositionGroup"/g)].length,
		appearanceCount: countItemsInSection('conditionalAppearance'),
	};
}

export function parseDynamicListExtInfo(scopeBlock: string, types: readonly string[]): DynamicListExtInfoDto | undefined {
	const extMatch = /<extInfo\b[^>]*xsi:type="form:DynamicListExtInfo"(?:\s*\/>|>([\s\S]*?)<\/extInfo>)/.exec(scopeBlock);
	if (!extMatch && !isDynamicListTypes(types)) {
		return undefined;
	}
	const inner = extMatch?.[1] ?? '';
	const mainTable = readTextTag(inner, 'mainTable');
	const keyTypeRaw = readTextTag(inner, 'keyType');
	const keyType: DynamicListKeyTypeValue =
		keyTypeRaw === 'FieldValue' || keyTypeRaw === 'RowKey' || keyTypeRaw === 'RowNumber'
			? keyTypeRaw
			: 'Auto';
	const keyField = [...inner.matchAll(/<keyField>([^<]+)<\/keyField>/g)]
		.map((m) => unescapeXml(m[1]).trim())
		.filter(Boolean);

	const fields: DynamicListFieldDto[] = [];
	for (const fm of inner.matchAll(/<fields\b[^>]*>([\s\S]*?)<\/fields>/g)) {
		const fb = fm[1];
		const dataPath = readTextTag(fb, 'dataPath');
		const field = readTextTag(fb, 'field') || dataPath;
		if (!dataPath && !field) {continue;}
		const title = readDcsPresentationTitle(fb);
		const ur = /<useRestriction>([\s\S]*?)<\/useRestriction>/.exec(fb)?.[1] ?? '';
		fields.push({
			dataPath: dataPath || field,
			field: field || dataPath,
			...(title ? { title } : {}),
			...(ur.includes('<field>false</field>') ? { useRestrictionField: false } : {}),
			...(ur.includes('<condition>false</condition>') ? { useRestrictionCondition: false } : {}),
			...(ur.includes('<group>false</group>') ? { useRestrictionGroup: false } : {}),
			...(ur.includes('<order>false</order>') ? { useRestrictionOrder: false } : {}),
		});
	}

	const calculatedFields: DynamicListCalculatedFieldDto[] = [];
	for (const cm of inner.matchAll(/<calculatedFields\b[^>]*>([\s\S]*?)<\/calculatedFields>/g)) {
		const cb = cm[1];
		const dataPath = readTextTag(cb, 'dataPath');
		const expression = readTextTag(cb, 'expression');
		if (!dataPath && !expression) {continue;}
		const title = readDcsPresentationTitle(cb);
		calculatedFields.push({
			dataPath,
			expression,
			...(title ? { title } : {}),
		});
	}

	const parameters: DynamicListParameterDto[] = [];
	for (const pm of inner.matchAll(/<parameters\b[^>]*>([\s\S]*?)<\/parameters>/g)) {
		const pb = pm[1];
		const name = readTextTag(pb, 'name');
		if (!name) {continue;}
		const title = readDcsPresentationTitle(pb);
		const expression = readTextTag(pb, 'expression');
		const useRestriction = /<useRestriction>true<\/useRestriction>/.test(pb);
		parameters.push({
			name,
			...(title ? { title } : {}),
			...(expression ? { expression } : {}),
			...(useRestriction ? { useRestriction: true } : {}),
		});
	}

	return {
		mainTable,
		customQuery: readBoolTag(inner, 'customQuery', false),
		dynamicDataRead: readBoolTag(inner, 'dynamicDataRead', Boolean(mainTable || !readBoolTag(inner, 'customQuery', false))),
		autoFillAvailableFields: readBoolTag(inner, 'autoFillAvailableFields', true),
		autoSaveUserSettings: readBoolTag(inner, 'autoSaveUserSettings', true),
		getInvisibleFieldPresentations: readBoolTag(inner, 'getInvisibleFieldPresentations', true),
		queryText: readTextTag(inner, 'queryText'),
		keyType,
		keyField,
		fields,
		calculatedFields,
		parameters,
		listSettingsSummary: summarizeListSettings(inner),
		hasXmlExtInfo: Boolean(extMatch),
	};
}

export function parseValueListExtInfo(scopeBlock: string, types: readonly string[]): ValueListExtInfoDto | undefined {
	const extMatch = /<extInfo\b[^>]*xsi:type="form:ValueListExtInfo"(?:\s*\/>|>([\s\S]*?)<\/extInfo>)/.exec(scopeBlock);
	if (!extMatch && !isValueListTypes(types)) {
		return undefined;
	}
	const inner = extMatch?.[1] ?? '';
	return {
		itemValueType: parseValueTypeXml(inner, 'itemValueType'),
		hasXmlExtInfo: Boolean(extMatch),
	};
}

function upsertTagInExtInfo(extInner: string, tag: string, rawValue: string | undefined, innerIndent: string): string {
	const re = new RegExp(`\\n?\\s*<${tag}>[\\s\\S]*?</${tag}>|\\n?\\s*<${tag}\\s*/>`);
	const out = extInner;
	if (rawValue === undefined || rawValue === '') {
		return out.replace(re, '');
	}
	const node = `<${tag}>${escapeXml(rawValue)}</${tag}>`;
	if (re.test(out)) {
		return out.replace(re, `\n${innerIndent}${node}`);
	}
	return `${out.replace(/\s+$/, '')}\n${innerIndent}${node}\n${innerIndent.slice(2)}`;
}

/** Читает подробности реквизита формы (или его колонки) напрямую из EDT `Form.form`. */
export function readEdtFormAttributeDetails(
	formXml: string,
	attrName: string,
	columnName?: string
): EdtFormAttributeDetails | undefined {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === attrName);
	if (!target) {
		return undefined;
	}
	let scopeBlock = formXml.slice(target.start, target.end);
	if (columnName) {
		const colMatch = [...scopeBlock.matchAll(/<columns>([\s\S]*?)<\/columns>/g)].find(
			(m) => new RegExp(`<name>${escapeXml(columnName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</name>`).test(m[1])
		);
		if (!colMatch) {
			return undefined;
		}
		scopeBlock = colMatch[0];
	}
	const nameMatch = /<name>([^<]+)<\/name>/.exec(scopeBlock);
	const idMatch = /<id>(\d+)<\/id>/.exec(scopeBlock);
	const fillMatch = /<fillChecking>([^<]+)<\/fillChecking>/.exec(scopeBlock);
	const valueType = parseValueTypeXml(scopeBlock);
	const extXsiMatch = !columnName
		? /<extInfo\b[^>]*xsi:type="([^"]+)"/.exec(scopeBlock)
		: null;
	const dynamicList = columnName ? undefined : parseDynamicListExtInfo(scopeBlock, valueType.types);
	const valueList = columnName ? undefined : parseValueListExtInfo(scopeBlock, valueType.types);
	const expectedExtType = columnName ? undefined : resolveFormAttributeExtInfoType(valueType.types);
	return {
		name: nameMatch ? nameMatch[1] : columnName || attrName,
		title: readTitleFromBlock(scopeBlock) || nameMatch?.[1] || columnName || attrName,
		id: idMatch ? Number(idMatch[1]) : undefined,
		main: !columnName && target.main,
		savedData: /<savedData>true<\/savedData>/.test(scopeBlock),
		fillChecking: fillMatch ? fillMatch[1] : 'DontCheck',
		valueType,
		...(extXsiMatch ? { extInfoXsiType: extXsiMatch[1] } : expectedExtType ? { extInfoXsiType: expectedExtType } : {}),
		...(expectedExtType ? { hasXmlExtInfo: extXsiMatch?.[1] === expectedExtType } : {}),
		...(dynamicList ? { dynamicList } : {}),
		...(valueList ? { valueList } : {}),
		view: parseAdjustableBooleanXml(scopeBlock, 'view'),
		edit: parseAdjustableBooleanXml(scopeBlock, 'edit'),
		functionalOptions: parseFunctionalOptionsXml(scopeBlock),
	};
}

/** Предлагает свободное имя нового реквизита формы (`Реквизит1`, `Реквизит2`, ...). */
export function suggestEdtFormAttributeName(formXml: string, base = 'Реквизит'): string {
	const existing = new Set(findTopLevelAttributeBlocks(formXml).map((b) => b.name.toLowerCase()));
	for (let i = 1; i < 1000; i += 1) {
		const candidate = `${base}${i}`;
		if (!existing.has(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return `${base}${Date.now()}`;
}

/** Вычисляет следующий свободный числовой `<id>` среди реквизитов формы. */
export function nextEdtFormAttributeId(formXml: string): number {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const maxId = blocks.reduce((max, b) => Math.max(max, b.id), 0);
	return maxId + 1;
}

/** Формирует XML блока `<valueType>...</valueType>` (или `<itemValueType>...</itemValueType>`) в формате EDT. */
export function buildValueTypeXml(
	input: {
		type?: string;
		types?: readonly string[];
		qualifiers?: ValueTypeQualifiers;
		length?: number;
		fixed?: boolean;
		precision?: number;
		scale?: number;
		nonNegative?: boolean;
		dateFractions?: 'Date' | 'Time' | 'DateTime';
	},
	indent: string,
	tagName: 'valueType' | 'itemValueType' = 'valueType'
): string {
	const rawTypes = input.types !== undefined
		? input.types
		: input.type !== undefined
			? input.type.split(',').map((s) => s.trim()).filter(Boolean)
			: ['String'];
	const normalizedTypes = [...new Set(rawTypes.map((t) => t.replace(/^cfg:/, '').trim()).filter(Boolean))];
	if (normalizedTypes.length === 0) {
		return `${indent}<${tagName}/>`;
	}

	const q = input.qualifiers ?? {};
	const inner = `${indent}  `;
	const lines = [`${indent}<${tagName}>`];
	for (const t of normalizedTypes) {
		lines.push(`${inner}<types>${escapeXml(t)}</types>`);
	}

	if (normalizedTypes.includes('Number')) {
		const precision = q.numberPrecision ?? input.precision ?? 10;
		const scale = q.numberScale ?? input.scale ?? 0;
		const nonNeg = q.numberNonNegative ?? input.nonNegative ?? false;
		lines.push(
			`${inner}<numberQualifiers>`,
			`${inner}  <precision>${Math.trunc(precision)}</precision>`,
			`${inner}  <scale>${Math.trunc(scale)}</scale>`,
			...(nonNeg ? [`${inner}  <nonNegative>true</nonNegative>`] : []),
			`${inner}</numberQualifiers>`
		);
	}
	if (normalizedTypes.includes('String')) {
		const len = q.stringLength ?? input.length ?? 0;
		const fixed = q.stringFixed ?? input.fixed ?? false;
		if (len <= 0 && !fixed) {
			lines.push(`${inner}<stringQualifiers/>`);
		} else {
			lines.push(`${inner}<stringQualifiers>`);
			if (len > 0) {
				lines.push(`${inner}  <length>${Math.trunc(len)}</length>`);
			}
			if (fixed) {
				lines.push(`${inner}  <fixed>true</fixed>`);
			}
			lines.push(`${inner}</stringQualifiers>`);
		}
	}
	if (normalizedTypes.includes('Date')) {
		const fractions = q.dateFractions ?? input.dateFractions ?? 'Date';
		if (fractions === 'DateTime') {
			lines.push(`${inner}<dateQualifiers/>`);
		} else {
			lines.push(
				`${inner}<dateQualifiers>`,
				`${inner}  <dateFractions>${escapeXml(fractions)}</dateFractions>`,
				`${inner}</dateQualifiers>`
			);
		}
	}
	if (normalizedTypes.includes('BinaryData')) {
		const len = q.binaryLength ?? 0;
		const fixed = q.binaryFixed ?? false;
		if (len <= 0 && !fixed) {
			lines.push(`${inner}<binaryDataQualifiers/>`);
		} else {
			lines.push(`${inner}<binaryDataQualifiers>`);
			if (len > 0) {
				lines.push(`${inner}  <length>${Math.trunc(len)}</length>`);
			}
			if (fixed) {
				lines.push(`${inner}  <fixed>true</fixed>`);
			}
			lines.push(`${inner}</binaryDataQualifiers>`);
		}
	}

	lines.push(`${indent}</${tagName}>`);
	return lines.join('\n');
}

function buildDynamicListFieldXml(f: DynamicListFieldDto, indent: string): string {
	const sub = `${indent}  `;
	const lines = [
		`${indent}<fields xsi:type="schema:DataCompositionSchemaDataSetField">`,
		`${sub}<dataPath>${escapeXml((f.dataPath || f.field).trim())}</dataPath>`,
		`${sub}<field>${escapeXml((f.field || f.dataPath).trim())}</field>`,
	];
	if (f.title?.trim()) {
		lines.push(`${sub}<title>`, `${sub}  <value>${escapeXml(f.title.trim())}</value>`, `${sub}</title>`);
	}
	if (
		f.useRestrictionField === false ||
		f.useRestrictionCondition === false ||
		f.useRestrictionGroup === false ||
		f.useRestrictionOrder === false
	) {
		lines.push(`${sub}<useRestriction>`);
		if (f.useRestrictionField === false) {lines.push(`${sub}  <field>false</field>`);}
		if (f.useRestrictionCondition === false) {lines.push(`${sub}  <condition>false</condition>`);}
		if (f.useRestrictionGroup === false) {lines.push(`${sub}  <group>false</group>`);}
		if (f.useRestrictionOrder === false) {lines.push(`${sub}  <order>false</order>`);}
		lines.push(`${sub}</useRestriction>`);
	}
	lines.push(`${indent}</fields>`);
	return lines.join('\n');
}

function buildDynamicListCalculatedFieldXml(cf: DynamicListCalculatedFieldDto, indent: string): string {
	const sub = `${indent}  `;
	const lines = [
		`${indent}<calculatedFields>`,
		`${sub}<dataPath>${escapeXml(cf.dataPath.trim())}</dataPath>`,
		`${sub}<expression>${escapeXml(cf.expression.trim())}</expression>`,
	];
	if (cf.title?.trim()) {
		lines.push(`${sub}<title>`, `${sub}  <value>${escapeXml(cf.title.trim())}</value>`, `${sub}</title>`);
	}
	lines.push(`${indent}</calculatedFields>`);
	return lines.join('\n');
}

function buildDynamicListParameterXml(p: DynamicListParameterDto, indent: string): string {
	const sub = `${indent}  `;
	const lines = [`${indent}<parameters>`, `${sub}<name>${escapeXml(p.name.trim())}</name>`];
	if (p.title?.trim()) {
		lines.push(`${sub}<title>`, `${sub}  <value>${escapeXml(p.title.trim())}</value>`, `${sub}</title>`);
	}
	if (p.expression?.trim()) {
		lines.push(`${sub}<expression>${escapeXml(p.expression.trim())}</expression>`);
	}
	if (p.useRestriction) {
		lines.push(`${sub}<useRestriction>true</useRestriction>`);
	}
	lines.push(`${indent}</parameters>`);
	return lines.join('\n');
}

function insertBeforeListSettings(inner: string, chunk: string): string {
	if (!chunk) {
		return inner;
	}
	const lsIdx = inner.indexOf('<listSettings');
	if (lsIdx !== -1) {
		const lineStart = inner.lastIndexOf('\n', lsIdx);
		const pos = lineStart !== -1 ? lineStart : lsIdx;
		return `${inner.slice(0, pos)}\n${chunk}${inner.slice(pos)}`;
	}
	return `${inner.replace(/\s+$/, '')}\n${chunk}`;
}

function syncAttributeExtInfoXml(
	block: string,
	currentTypes: readonly string[],
	updates: Pick<FormAttributeUpdate, 'dynamicList' | 'valueList' | 'repairExtInfo'>,
	hasTypeUpdate: boolean,
	innerIndent: string
): string {
	let out = block;
	const closingTag = '</attributes>';
	const anyExtRe = /\n?\s*<extInfo\b[^>]*\/>|\n?\s*<extInfo\b[^>]*>[\s\S]*?<\/extInfo>/;
	const targetExtType = resolveFormAttributeExtInfoType(currentTypes);

	if (!targetExtType) {
		return hasTypeUpdate ? out.replace(anyExtRe, '') : out;
	}

	if (targetExtType === 'form:DynamicListExtInfo') {
		out = out
			.replace(/\n?\s*<savedData>(?:true|false)<\/savedData>/, '')
			.replace(/\n?\s*<fillChecking>[^<]*<\/fillChecking>/, '');
		const hasTargetExt = /<extInfo\b[^>]*xsi:type="form:DynamicListExtInfo"/.test(out);
		if (!hasTargetExt || updates.dynamicList !== undefined || hasTypeUpdate || updates.repairExtInfo) {
			const existingParsedDyn = parseDynamicListExtInfo(out, currentTypes) ?? {};
			const mergedDyn: DynamicListExtInfoDto = {
				...existingParsedDyn,
				...(updates.dynamicList ?? {}),
			};
			const mainTableTrimmed = (mergedDyn.mainTable ?? '').trim();
			const customQueryEnabled = mergedDyn.customQuery ?? false;
			const resolvedDynRead =
				customQueryEnabled && !mainTableTrimmed
					? false
					: mergedDyn.dynamicDataRead ?? Boolean(mainTableTrimmed || !customQueryEnabled);
			const extMatch = /<extInfo\b[^>]*xsi:type="form:DynamicListExtInfo"(?:\s*\/>|>([\s\S]*?)<\/extInfo>)/.exec(out);
			let inner = extMatch?.[1] ?? `\n${innerIndent}`;
			const subIndent = `${innerIndent}  `;
			inner = upsertTagInExtInfo(inner, 'mainTable', mainTableTrimmed || undefined, subIndent);
			inner = upsertTagInExtInfo(inner, 'customQuery', customQueryEnabled ? 'true' : undefined, subIndent);
			inner = upsertTagInExtInfo(inner, 'dynamicDataRead', resolvedDynRead ? 'true' : 'false', subIndent);
			inner = upsertTagInExtInfo(
				inner,
				'autoFillAvailableFields',
				(mergedDyn.autoFillAvailableFields ?? true) ? 'true' : 'false',
				subIndent
			);
			inner = upsertTagInExtInfo(
				inner,
				'autoSaveUserSettings',
				(mergedDyn.autoSaveUserSettings ?? true) ? 'true' : 'false',
				subIndent
			);
			inner = upsertTagInExtInfo(
				inner,
				'getInvisibleFieldPresentations',
				(mergedDyn.getInvisibleFieldPresentations ?? true) ? 'true' : 'false',
				subIndent
			);
			if (!customQueryEnabled) {
				inner = inner
					.replace(/\n?\s*<queryText>[\s\S]*?<\/queryText>/g, '')
					.replace(/\n?\s*<fields\b[^>]*>[\s\S]*?<\/fields>/g, '')
					.replace(/\n?\s*<calculatedFields\b[^>]*>[\s\S]*?<\/calculatedFields>/g, '')
					.replace(/\n?\s*<parameters\b[^>]*>[\s\S]*?<\/parameters>/g, '');
			} else {
				inner = upsertTagInExtInfo(
					inner,
					'queryText',
					mergedDyn.queryText?.trim() ? mergedDyn.queryText.trim() : undefined,
					subIndent
				);
				if (updates.dynamicList?.fields !== undefined) {
					inner = inner.replace(/\n?\s*<fields\b[^>]*>[\s\S]*?<\/fields>/g, '');
					const fieldsChunk = mergedDyn.fields
						?.filter((f) => (f.dataPath || f.field).trim())
						.map((f) => buildDynamicListFieldXml(f, subIndent))
						.join('\n');
					if (fieldsChunk) {
						inner = insertBeforeListSettings(inner, fieldsChunk);
					}
				}
			}

			if (updates.dynamicList?.calculatedFields !== undefined) {
				inner = inner.replace(/\n?\s*<calculatedFields\b[^>]*>[\s\S]*?<\/calculatedFields>/g, '');
				const calcChunk = mergedDyn.calculatedFields
					?.filter((c) => c.dataPath.trim() && c.expression.trim())
					.map((c) => buildDynamicListCalculatedFieldXml(c, subIndent))
					.join('\n');
				if (calcChunk) {
					inner = insertBeforeListSettings(inner, calcChunk);
				}
			}

			if (updates.dynamicList?.parameters !== undefined) {
				inner = inner.replace(/\n?\s*<parameters\b[^>]*>[\s\S]*?<\/parameters>/g, '');
				const paramChunk = mergedDyn.parameters
					?.filter((p) => p.name.trim())
					.map((p) => buildDynamicListParameterXml(p, subIndent))
					.join('\n');
				if (paramChunk) {
					inner = insertBeforeListSettings(inner, paramChunk);
				}
			}

			const nextKeyType =
				!mainTableTrimmed && mergedDyn.keyType && mergedDyn.keyType !== 'Auto'
					? mergedDyn.keyType
					: undefined;
			inner = upsertTagInExtInfo(inner, 'keyType', nextKeyType, subIndent);
			inner = inner.replace(/\n?\s*<keyField>[^<]*<\/keyField>/g, '');
			if ((nextKeyType === 'FieldValue' || nextKeyType === 'RowKey') && mergedDyn.keyField && mergedDyn.keyField.length > 0) {
				const kfLines = mergedDyn.keyField
					.map((f) => f.trim())
					.filter(Boolean)
					.map((f) => `${subIndent}<keyField>${escapeXml(f)}</keyField>`)
					.join('\n');
				if (kfLines) {
					inner = insertBeforeListSettings(inner, kfLines);
				}
			}
			const extBlock = `\n${innerIndent}<extInfo xsi:type="form:DynamicListExtInfo">${inner.replace(/\s+$/, '')}\n${innerIndent}</extInfo>`;
			if (anyExtRe.test(out)) {
				out = out.replace(anyExtRe, extBlock);
			} else {
				out = out.replace(closingTag, `${extBlock.slice(1)}\n${innerIndent.slice(2)}${closingTag}`);
			}
		}
		return out;
	}

	if (targetExtType === 'form:ValueListExtInfo') {
		const hasTargetExt = /<extInfo\b[^>]*xsi:type="form:ValueListExtInfo"/.test(out);
		if (!hasTargetExt || updates.valueList !== undefined || hasTypeUpdate || updates.repairExtInfo) {
			const existingParsedVl = parseValueListExtInfo(out, currentTypes);
			const nextItemType = updates.valueList?.itemValueType ?? existingParsedVl?.itemValueType ?? { types: [], qualifiers: {} };
			const ivtXml = buildValueTypeXml(
				{ types: nextItemType.types, qualifiers: nextItemType.qualifiers },
				`${innerIndent}  `,
				'itemValueType'
			);
			const extBlock = `\n${innerIndent}<extInfo xsi:type="form:ValueListExtInfo">\n${ivtXml}\n${innerIndent}</extInfo>`;
			if (anyExtRe.test(out)) {
				out = out.replace(anyExtRe, extBlock);
			} else {
				out = out.replace(closingTag, `${extBlock.slice(1)}\n${innerIndent.slice(2)}${closingTag}`);
			}
		}
		return out;
	}

	// Остальные 7 типов ExtInfo (`SpreadsheetDocumentExtInfo`, `ChartExtInfo`, `GanttChartExtInfo`, ...)
	const sameTypeExtRe = new RegExp(`<extInfo\\b[^>]*xsi:type="${targetExtType}"`);
	if (!sameTypeExtRe.test(out)) {
		const extBlock = `\n${innerIndent}<extInfo xsi:type="${targetExtType}"/>`;
		if (anyExtRe.test(out)) {
			out = out.replace(anyExtRe, extBlock);
		} else {
			out = out.replace(closingTag, `${extBlock.slice(1)}\n${innerIndent.slice(2)}${closingTag}`);
		}
	}
	return out;
}

function applyAttributeBlockEdits(
	block: string,
	currentName: string,
	updates: FormAttributeUpdate,
	innerIndent: string,
	closingTag: '</attributes>' | '</columns>',
	existingSiblingNames: readonly string[]
): string {
	let out = block;
	if (updates.name !== undefined && updates.name.trim() && updates.name.trim() !== currentName) {
		const nextName = updates.name.trim();
		if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(nextName)) {
			throw new Error(`Недопустимое имя реквизита формы: «${updates.name}».`);
		}
		if (existingSiblingNames.some((n) => n.toLowerCase() === nextName.toLowerCase() && n !== currentName)) {
			throw new Error(`Реквизит «${nextName}» уже существует на форме.`);
		}
		out = out.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(nextName)}</name>`);
	}

	if (updates.title !== undefined) {
		const nextTitle = updates.title.trim();
		if (/<title>[\s\S]*?<\/title>/.test(out)) {
			out = out.replace(
				/<title>[\s\S]*?<\/title>/,
				`<title>\n${innerIndent}  <key>ru</key>\n${innerIndent}  <value>${escapeXml(nextTitle)}</value>\n${innerIndent}</title>`
			);
		} else if (nextTitle) {
			out = out.replace(
				/(<name>[^<]*<\/name>)/,
				`$1\n${innerIndent}<title>\n${innerIndent}  <key>ru</key>\n${innerIndent}  <value>${escapeXml(nextTitle)}</value>\n${innerIndent}</title>`
			);
		}
	}

	const hasTypeUpdate =
		updates.types !== undefined ||
		updates.type !== undefined ||
		updates.qualifiers !== undefined ||
		updates.length !== undefined ||
		updates.fixed !== undefined ||
		updates.precision !== undefined ||
		updates.scale !== undefined ||
		updates.nonNegative !== undefined ||
		updates.dateFractions !== undefined;

	if (hasTypeUpdate) {
		const existingParsed = parseValueTypeXml(out);
		const targetTypes =
			updates.types !== undefined
				? updates.types
				: updates.type !== undefined
					? updates.type.split(',').map((s) => s.trim()).filter(Boolean)
					: existingParsed.types;
		const mergedQualifiers: ValueTypeQualifiers = {
			...existingParsed.qualifiers,
			...(updates.qualifiers ?? {}),
			...(updates.length !== undefined ? { stringLength: updates.length } : {}),
			...(updates.fixed !== undefined ? { stringFixed: updates.fixed } : {}),
			...(updates.precision !== undefined ? { numberPrecision: updates.precision } : {}),
			...(updates.scale !== undefined ? { numberScale: updates.scale } : {}),
			...(updates.nonNegative !== undefined ? { numberNonNegative: updates.nonNegative } : {}),
			...(updates.dateFractions !== undefined ? { dateFractions: updates.dateFractions } : {}),
		};
		const vtXml = buildValueTypeXml(
			{ types: targetTypes, qualifiers: mergedQualifiers },
			innerIndent
		).trimStart();
		if (/<valueType(?:\s*\/>|>[\s\S]*?<\/valueType>)/.test(out)) {
			out = out.replace(/<valueType(?:\s*\/>|>[\s\S]*?<\/valueType>)/, vtXml);
		} else {
			out = out.replace(/(<id>\d+<\/id>)/, `$1\n${innerIndent}${vtXml}`);
		}
	}

	if (updates.view !== undefined) {
		const viewXml = buildAdjustableBooleanXml('view', updates.view, innerIndent);
		if (/<view>[\s\S]*?<\/view>/.test(out)) {
			out = out.replace(/<view>[\s\S]*?<\/view>/, viewXml.trimStart());
		} else {
			out = out.replace(closingTag, `${viewXml}\n${innerIndent.slice(2)}${closingTag}`);
		}
	}

	if (updates.edit !== undefined) {
		const editXml = buildAdjustableBooleanXml('edit', updates.edit, innerIndent);
		if (/<edit>[\s\S]*?<\/edit>/.test(out)) {
			out = out.replace(/<edit>[\s\S]*?<\/edit>/, editXml.trimStart());
		} else {
			out = out.replace(closingTag, `${editXml}\n${innerIndent.slice(2)}${closingTag}`);
		}
	}

	if (updates.functionalOptions !== undefined) {
		out = out.replace(/\n?\s*<functionalOptions>[^<]*<\/functionalOptions>/g, '');
		const foLines = updates.functionalOptions
			.map((fo) => fo.trim())
			.filter(Boolean)
			.map((fo) => `${innerIndent}<functionalOptions>${escapeXml(fo)}</functionalOptions>`);
		if (foLines.length > 0) {
			out = out.replace(closingTag, `${foLines.join('\n')}\n${innerIndent.slice(2)}${closingTag}`);
		}
	}

	if (updates.savedData !== undefined && closingTag === '</attributes>') {
		if (/<savedData>(?:true|false)<\/savedData>/.test(out)) {
			out = updates.savedData
				? out.replace(/<savedData>(?:true|false)<\/savedData>/, '<savedData>true</savedData>')
				: out.replace(/\n?\s*<savedData>(?:true|false)<\/savedData>/, '');
		} else if (updates.savedData) {
			out = out.replace(closingTag, `  <savedData>true</savedData>\n  ${closingTag}`);
		}
	}

	if (updates.fillChecking !== undefined) {
		const fc = updates.fillChecking;
		if (/<fillChecking>[^<]*<\/fillChecking>/.test(out)) {
			out =
				fc && fc !== 'DontCheck'
					? out.replace(/<fillChecking>[^<]*<\/fillChecking>/, `<fillChecking>${escapeXml(fc)}</fillChecking>`)
					: out.replace(/\n?\s*<fillChecking>[^<]*<\/fillChecking>/, '');
		} else if (fc && fc !== 'DontCheck') {
			out = out.replace(closingTag, `${innerIndent}<fillChecking>${escapeXml(fc)}</fillChecking>\n${innerIndent.slice(2)}${closingTag}`);
		}
	}

	if (closingTag === '</attributes>') {
		const currentTypes = parseValueTypeXml(out).types;
		const profile = getFormAttributeTypeProfile(currentTypes, false);
		if (hasTypeUpdate && !profile.supportsColumns) {
			out = out.replace(/\n?\s*<columns>[\s\S]*?<\/columns>/g, '');
		}
		if (hasTypeUpdate && !profile.showFillChecking) {
			out = out.replace(/\n?\s*<fillChecking>[^<]*<\/fillChecking>/, '');
		}
		if (updates.main !== undefined) {
			if (updates.main && !canBeMainAttribute(currentTypes)) {
				throw new Error('Этот тип данных нельзя назначить основным реквизитом формы.');
			}
			if (/<main>(?:true|false)<\/main>/.test(out)) {
				out = updates.main
					? out.replace(/<main>(?:true|false)<\/main>/, '<main>true</main>')
					: out.replace(/\n?\s*<main>(?:true|false)<\/main>/, '');
			} else if (updates.main) {
				out = out.replace(closingTag, `  <main>true</main>\n  ${closingTag}`);
			}
		}
		out = syncAttributeExtInfoXml(out, currentTypes, updates, hasTypeUpdate, innerIndent);
	} else if (hasTypeUpdate) {
		const colProfile = getFormAttributeTypeProfile(parseValueTypeXml(out).types, true);
		if (!colProfile.showFillChecking) {
			out = out.replace(/\n?\s*<fillChecking>[^<]*<\/fillChecking>/, '');
		}
	}

	return out;
}

/** Добавляет новый реквизит `<attributes>` в EDT `Form.form` (включая `<extInfo>` для всех 9 спецтипов). */
export function addEdtFormAttribute(formXml: string, input: FormAttributeInput): string {
	const name = input.name.trim();
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name)) {
		throw new Error(`Недопустимое имя реквизита формы: «${input.name}».`);
	}
	const existing = findTopLevelAttributeBlocks(formXml);
	if (existing.some((b) => b.name.toLowerCase() === name.toLowerCase())) {
		throw new Error(`Реквизит «${name}» уже существует на форме.`);
	}
	const id = nextEdtFormAttributeId(formXml);
	const title = (input.title ?? '').trim() || name;
	const vtXml = buildValueTypeXml(input, '    ');
	const parsedTypes = parseValueTypeXml(vtXml).types;
	const profile = getFormAttributeTypeProfile(parsedTypes, false);
	const viewDto = input.view ?? { common: true, forRoles: [] };
	const editDto = input.edit ?? { common: true, forRoles: [] };

	const lines = [
		'  <attributes>',
		`    <name>${escapeXml(name)}</name>`,
		'    <title>',
		'      <key>ru</key>',
		`      <value>${escapeXml(title)}</value>`,
		'    </title>',
		`    <id>${id}</id>`,
		vtXml,
		buildAdjustableBooleanXml('view', viewDto, '    '),
		buildAdjustableBooleanXml('edit', editDto, '    '),
	];
	for (const fo of input.functionalOptions ?? []) {
		if (fo.trim()) {
			lines.push(`    <functionalOptions>${escapeXml(fo.trim())}</functionalOptions>`);
		}
	}
	if (input.fillChecking && input.fillChecking !== 'DontCheck' && profile.showFillChecking) {
		lines.push(`    <fillChecking>${escapeXml(input.fillChecking)}</fillChecking>`);
	}
	if (input.savedData && profile.showSavedData) {
		lines.push('    <savedData>true</savedData>');
	}
	if (input.main && profile.canBeMain) {
		lines.push('    <main>true</main>');
	}
	lines.push('  </attributes>');

	let rawBlock = lines.join('\n');
	rawBlock = syncAttributeExtInfoXml(
		rawBlock,
		parsedTypes,
		{ dynamicList: input.dynamicList, valueList: input.valueList },
		false,
		'    '
	);
	const block = `${rawBlock}\n`;

	let baseXml = formXml;
	if (block.includes('xsi:type="schema:')) {
		baseXml = ensureXmlNamespace(baseXml, 'schema', 'http://g5.1c.ru/v8/dt/data-composition-system/schema');
	}
	if (input.main && profile.canBeMain) {
		baseXml = clearOtherMainFlags(baseXml);
	}
	const baseExisting = findTopLevelAttributeBlocks(baseXml);
	if (baseExisting.length > 0) {
		const last = baseExisting[baseExisting.length - 1];
		const lineEnd = baseXml.indexOf('\n', last.end);
		const insertAt = lineEnd === -1 ? last.end : lineEnd + 1;
		return baseXml.slice(0, insertAt) + block + baseXml.slice(insertAt);
	}

	for (const anchor of ['<formCommands>', '<parameters>', '<commandInterface>', '<extInfo', '</form:Form>']) {
		const idx = baseXml.indexOf(anchor);
		if (idx !== -1) {
			const lineStart = baseXml.lastIndexOf('\n', idx) + 1;
			return baseXml.slice(0, lineStart) + block + baseXml.slice(lineStart);
		}
	}
	throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
}

function clearOtherMainFlags(formXml: string, exceptName?: string): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	let result = formXml;
	for (let i = blocks.length - 1; i >= 0; i -= 1) {
		const b = blocks[i];
		if ((exceptName && b.name === exceptName) || !b.main) {
			continue;
		}
		const orig = result.slice(b.start, b.end);
		const cleaned = orig.replace(/\n?\s*<main>(?:true|false)<\/main>/, '');
		result = result.slice(0, b.start) + cleaned + result.slice(b.end);
	}
	return result;
}

/** Восстанавливает отсутствующий или повреждённый `<extInfo>` реквизита формы по его текущему типу. */
export function repairEdtFormAttributeExtInfo(formXml: string, attrName: string): string {
	return updateEdtFormAttribute(formXml, attrName, { repairExtInfo: true });
}

/** Обновляет свойства существующего реквизита формы в EDT `Form.form`. */
export function updateEdtFormAttribute(formXml: string, currentName: string, updates: FormAttributeUpdate): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === currentName);
	if (!target) {
		throw new Error(`Реквизит «${currentName}» не найден в Form.form.`);
	}
	const updated = applyAttributeBlockEdits(
		formXml.slice(target.start, target.end),
		currentName,
		updates,
		'    ',
		'</attributes>',
		blocks.map((b) => b.name)
	);
	let result = formXml.slice(0, target.start) + updated + formXml.slice(target.end);
	if (updated.includes('xsi:type="schema:')) {
		result = ensureXmlNamespace(result, 'schema', 'http://g5.1c.ru/v8/dt/data-composition-system/schema');
	}
	if (updates.main === true) {
		const effectiveName = updates.name?.trim() || currentName;
		result = clearOtherMainFlags(result, effectiveName);
	}
	const renamedTo = updates.name?.trim();
	if (renamedTo && renamedTo !== currentName && updates.cascadeDataPath !== false) {
		result = renameAttributeReferencesInForm(result, currentName, renamedTo).xml;
	}
	return result;
}

/** Обновляет свойства колонки `<columns>` реквизита формы в EDT `Form.form`. */
export function updateEdtFormAttributeColumn(
	formXml: string,
	parentAttrName: string,
	currentColName: string,
	updates: FormAttributeUpdate
): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === parentAttrName);
	if (!target) {
		throw new Error(`Реквизит «${parentAttrName}» не найден в Form.form.`);
	}
	const block = formXml.slice(target.start, target.end);
	const colMatches = [...block.matchAll(/<columns>([\s\S]*?)<\/columns>/g)];
	const siblingNames = colMatches
		.map((m) => /<name>([^<]+)<\/name>/.exec(m[1])?.[1] ?? '')
		.filter(Boolean);
	const targetCol = colMatches.find(
		(m) => new RegExp(`<name>${escapeXml(currentColName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</name>`).test(m[1])
	);
	if (!targetCol || targetCol.index === undefined) {
		throw new Error(`Колонка «${currentColName}» не найдена у реквизита «${parentAttrName}».`);
	}
	const updatedCol = applyAttributeBlockEdits(
		targetCol[0],
		currentColName,
		updates,
		'      ',
		'</columns>',
		siblingNames
	);
	const updatedBlock = block.slice(0, targetCol.index) + updatedCol + block.slice(targetCol.index + targetCol[0].length);
	let result = formXml.slice(0, target.start) + updatedBlock + formXml.slice(target.end);
	const renamedCol = updates.name?.trim();
	if (renamedCol && renamedCol !== currentColName && updates.cascadeDataPath !== false) {
		result = renameAttributeReferencesInForm(
			result,
			`${parentAttrName}.${currentColName}`,
			`${parentAttrName}.${renamedCol}`
		).xml;
	}
	return result;
}

/** Удаляет реквизит формы из EDT `Form.form` (запрещено для основного реквизита). */
export function deleteEdtFormAttribute(formXml: string, attrName: string): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === attrName);
	if (!target) {
		throw new Error(`Реквизит «${attrName}» не найден в Form.form.`);
	}
	if (target.main) {
		throw new Error('Основной реквизит формы нельзя удалить.');
	}
	const lineStart = formXml.lastIndexOf('\n', target.start);
	const removeFrom = lineStart === -1 ? target.start : lineStart;
	return formXml.slice(0, removeFrom) + formXml.slice(target.end);
}

/** Добавляет колонку `<columns>` в реквизит формы типа `ValueTable` / `ValueTree`. */
export function addEdtFormAttributeColumn(
	formXml: string,
	parentAttrName: string,
	input: FormAttributeInput
): string {
	const colName = input.name.trim();
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(colName)) {
		throw new Error(`Недопустимое имя колонки реквизита: «${input.name}».`);
	}
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === parentAttrName);
	if (!target) {
		throw new Error(`Реквизит «${parentAttrName}» не найден в Form.form.`);
	}
	const block = formXml.slice(target.start, target.end);
	const existingCols = [...block.matchAll(/<columns>[\s\S]*?<id>(\d+)<\/id>/g)];
	const nextColId = existingCols.reduce((max, m) => Math.max(max, Number(m[1])), 0) + 1;
	const colTitle = (input.title ?? '').trim() || colName;
	const colXml = [
		'    <columns>',
		`      <name>${escapeXml(colName)}</name>`,
		'      <title>',
		'        <key>ru</key>',
		`        <value>${escapeXml(colTitle)}</value>`,
		'      </title>',
		`      <id>${nextColId}</id>`,
		buildValueTypeXml(input, '      '),
		'      <view>',
		'        <common>true</common>',
		'      </view>',
		'      <edit>',
		'        <common>true</common>',
		'      </edit>',
		'    </columns>',
	].join('\n');

	const updatedBlock = block.replace(/<\/attributes>$/, `${colXml}\n  </attributes>`);
	return formXml.slice(0, target.start) + updatedBlock + formXml.slice(target.end);
}

/** Удаляет колонку `<columns>` из реквизита формы типа `ValueTable` / `ValueTree` в EDT `Form.form`. */
export function deleteEdtFormAttributeColumn(
	formXml: string,
	parentAttrName: string,
	colName: string
): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === parentAttrName);
	if (!target) {
		throw new Error(`Реквизит «${parentAttrName}» не найден в Form.form.`);
	}
	const block = formXml.slice(target.start, target.end);
	const colMatches = [...block.matchAll(/\n?\s*<columns>[\s\S]*?<\/columns>/g)];
	const escaped = escapeXml(colName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const targetCol = colMatches.find((m) => new RegExp(`<name>${escaped}</name>`).test(m[0]));
	if (!targetCol || targetCol.index === undefined) {
		throw new Error(`Колонка «${colName}» не найдена у реквизита «${parentAttrName}».`);
	}
	const updatedBlock = block.slice(0, targetCol.index) + block.slice(targetCol.index + targetCol[0].length);
	return formXml.slice(0, target.start) + updatedBlock + formXml.slice(target.end);
}

function reorderSpans(
	source: string,
	spans: ReadonlyArray<{ start: number; end: number }>,
	fromIndex: number,
	direction: 'up' | 'down' | number
): string {
	const targetIndex =
		direction === 'up'
			? fromIndex - 1
			: direction === 'down'
				? fromIndex + 1
				: Math.max(0, Math.min(spans.length - 1, Math.trunc(direction)));
	if (targetIndex < 0 || targetIndex >= spans.length || targetIndex === fromIndex) {
		return source;
	}
	const chunks = spans.map((s) => source.slice(s.start, s.end));
	const [moved] = chunks.splice(fromIndex, 1);
	chunks.splice(targetIndex, 0, moved);

	let rebuilt = source.slice(0, spans[0].start) + chunks[0];
	for (let i = 1; i < spans.length; i += 1) {
		rebuilt += source.slice(spans[i - 1].end, spans[i].start) + chunks[i];
	}
	rebuilt += source.slice(spans[spans.length - 1].end);
	return rebuilt;
}

/** Перемещает реквизит `<attributes>` вверх, вниз или на указанный индекс в EDT `Form.form`. */
export function moveEdtFormAttribute(
	formXml: string,
	attrName: string,
	direction: 'up' | 'down' | number
): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const fromIndex = blocks.findIndex((b) => b.name === attrName);
	if (fromIndex === -1) {
		throw new Error(`Реквизит «${attrName}» не найден в Form.form.`);
	}
	return reorderSpans(formXml, blocks, fromIndex, direction);
}

/** Перемещает колонку `<columns>` внутри реквизита `<attributes>` в EDT `Form.form`. */
export function moveEdtFormAttributeColumn(
	formXml: string,
	parentAttrName: string,
	colName: string,
	direction: 'up' | 'down' | number
): string {
	const blocks = findTopLevelAttributeBlocks(formXml);
	const target = blocks.find((b) => b.name === parentAttrName);
	if (!target) {
		throw new Error(`Реквизит «${parentAttrName}» не найден в Form.form.`);
	}
	const block = formXml.slice(target.start, target.end);
	const colMatches = [...block.matchAll(/<columns>[\s\S]*?<\/columns>/g)];
	const escaped = escapeXml(colName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const nameRe = new RegExp(`<name>${escaped}</name>`);
	const fromIndex = colMatches.findIndex((m) => nameRe.test(m[0]));
	if (fromIndex === -1) {
		throw new Error(`Колонка «${colName}» не найдена у реквизита «${parentAttrName}».`);
	}
	const spans = colMatches.map((m) => ({
		start: m.index ?? 0,
		end: (m.index ?? 0) + m[0].length,
	}));
	const updatedBlock = reorderSpans(block, spans, fromIndex, direction);
	return formXml.slice(0, target.start) + updatedBlock + formXml.slice(target.end);
}

/**
 * Каскадно обновляет ссылки `<dataPath>` / `<datapath>` в `Form.form` при переименовании
 * реквизита или колонки (точное совпадение `oldDataPath` и префиксное `oldDataPath.*`).
 */
export function renameAttributeReferencesInForm(
	formXml: string,
	oldDataPath: string,
	newDataPath: string
): { xml: string; updatedCount: number } {
	const oldTrimmed = oldDataPath.trim();
	const newTrimmed = newDataPath.trim();
	if (!oldTrimmed || !newTrimmed || oldTrimmed === newTrimmed) {
		return { xml: formXml, updatedCount: 0 };
	}

	let updatedCount = 0;
	const dataPathRe = /<(dataPath|datapath)\b([^>]*)>([\s\S]*?)<\/\1>/g;
	const xml = formXml.replace(dataPathRe, (full, tag: string, attrs: string, inner: string) => {
		let blockUpdated = false;
		const nextInner = inner.replace(/<segments>([^<]*)<\/segments>/g, (segFull, rawSeg: string) => {
			const seg = unescapeXml(rawSeg).trim();
			let nextSeg: string | undefined;
			if (seg === oldTrimmed) {
				nextSeg = newTrimmed;
			} else if (seg.startsWith(`${oldTrimmed}.`)) {
				nextSeg = `${newTrimmed}${seg.slice(oldTrimmed.length)}`;
			}
			if (nextSeg === undefined) {
				return segFull;
			}
			blockUpdated = true;
			updatedCount += 1;
			return `<segments>${escapeXml(nextSeg)}</segments>`;
		});
		if (!blockUpdated) {
			return full;
		}
		return `<${tag}${attrs}>${nextInner}</${tag}>`;
	});

	return { xml, updatedCount };
}
