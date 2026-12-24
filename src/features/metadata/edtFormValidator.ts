/**
 * Структурный и семантический валидатор форм 1C:EDT (`Form.form` + `Module.bsl`).
 * Проверяет уникальность ID и идентификаторов, ссылки `<dataPath>`, `<commandName>`,
 * обработчики событий и команд в `Module.bsl`, конфигурацию `DynamicList`
 * и иерархию контейнеров по спецификации EDT.
 * @module edtFormValidator
 */

import { declaresMethod } from '../../shared/runtime/conventions';
import {
	parseDynamicListExtInfo,
	parseValueTypeXml,
	type ParsedValueType,
} from './edtFormAttributeMutator';
import {
	normalizeEdtTypeName,
	supportsAttributeColumns,
	validateDynamicListConfig,
	VALUE_LIST_STATIC_SUB_NODES,
} from './edtFormAttributeSpec';
import {
	canAcceptChildItem,
	scanEdtFormItems,
	type FormItemXmlNode,
} from './edtFormItemMutator';

export type FormValidationSeverity = 'error' | 'warning' | 'info';

export interface FormValidationIssue {
	readonly code:
		| 'duplicate-item-id'
		| 'duplicate-item-name'
		| 'invalid-identifier'
		| 'invalid-data-path'
		| 'missing-command'
		| 'missing-handler'
		| 'dynamic-list-missing-extinfo'
		| 'dynamic-list-missing-source'
		| 'invalid-hierarchy';
	readonly severity: FormValidationSeverity;
	readonly message: string;
	readonly targetKind: 'form' | 'item' | 'attribute' | 'command';
	readonly targetName?: string;
	readonly fixAction?: string;
}

export interface FormValidationResult {
	readonly ok: boolean;
	readonly issues: readonly FormValidationIssue[];
}

const VALID_1C_IDENTIFIER_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
const VALID_DOTTED_COMMAND_ITEM_RE =
	/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*(?:\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)+$/;

const PRIMITIVE_SCALAR_TYPES = new Set([
	'String',
	'Number',
	'Boolean',
	'Date',
	'UUID',
	'BinaryData',
	'FormattedString',
]);

const STANDARD_OBJECT_ATTRIBUTES_LOWER = new Set([
	'ref',
	'ссылка',
	'code',
	'код',
	'description',
	'наименование',
	'number',
	'номер',
	'date',
	'дата',
	'posted',
	'проведен',
	'deletionmark',
	'пометкаудаления',
	'parent',
	'родитель',
	'owner',
	'владелец',
	'isfolder',
	'этогруппа',
	'predefined',
	'предопределенный',
	'predefineddataname',
	'имяпредопределенныхданных',
	'registerrecords',
	'движения',
	'active',
	'активность',
	'recorder',
	'регистратор',
	'period',
	'период',
	'linenumber',
	'номерстроки',
	'additionalproperties',
	'дополнительныесвойства',
	'picture',
	'картинка',
	'defaultpicture',
	'currentrow',
]);

const VALUE_LIST_STATIC_NAMES_LOWER = new Set(
	VALUE_LIST_STATIC_SUB_NODES.flatMap((n) => [
		n.name.toLowerCase(),
		...(n.englishName ? [n.englishName.toLowerCase()] : []),
	])
);

const EXT_INFO_GROUP_TYPE_MAP: Readonly<Record<string, string>> = {
	'form:ButtonGroupExtInfo': 'ButtonGroup',
	'form:PopupGroupExtInfo': 'Popup',
	'form:CommandBarExtInfo': 'CommandBar',
	'form:PagesGroupExtInfo': 'Pages',
	'form:PageGroupExtInfo': 'Page',
	'form:ColumnGroupExtInfo': 'ColumnGroup',
	'form:UsualGroupExtInfo': 'UsualGroup',
};

function unescapeXml(value: string): string {
	return value
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&amp;', '&');
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskSpan(chars: string[], start: number, end: number): void {
	const safeStart = Math.max(0, start);
	const safeEnd = Math.min(chars.length, end);
	for (let i = safeStart; i < safeEnd; i += 1) {
		if (chars[i] !== '\n' && chars[i] !== '\r') {
			chars[i] = ' ';
		}
	}
}

function maskBalancedTagRanges(xml: string, tags: readonly string[], skipZeroIndex = false): string {
	const chars = xml.split('');
	for (const tag of tags) {
		const re = new RegExp(`</?${escapeRegExp(tag)}\\b[^>]*>`, 'g');
		let depth = 0;
		let startIdx = -1;
		let match: RegExpExecArray | null;
		while ((match = re.exec(xml)) !== null) {
			if (skipZeroIndex && match.index === 0) {
				continue;
			}
			const full = match[0];
			if (full.startsWith(`</${tag}`)) {
				if (depth > 0) {
					depth -= 1;
					if (depth === 0 && startIdx !== -1) {
						maskSpan(chars, startIdx, match.index + full.length);
						startIdx = -1;
					}
				}
			} else if (full.endsWith('/>')) {
				if (depth === 0) {
					maskSpan(chars, match.index, match.index + full.length);
				}
			} else {
				if (depth === 0) {
					startIdx = match.index;
				}
				depth += 1;
			}
		}
	}
	return chars.join('');
}

function maskDirectChildrenSpans(slice: string, baseOffset: number, children: readonly FormItemXmlNode[]): string {
	if (children.length === 0) {
		return slice;
	}
	const chars = slice.split('');
	for (const child of children) {
		maskSpan(chars, child.start - baseOffset, child.end - baseOffset);
	}
	return chars.join('');
}

interface BalancedRange {
	readonly start: number;
	readonly end: number;
	readonly block: string;
}

function findTopLevelTagBlocks(maskedRootXml: string, sourceXml: string, tagName: string): BalancedRange[] {
	const out: BalancedRange[] = [];
	const openRe = new RegExp(`<${escapeRegExp(tagName)}\\b[^>]*>`, 'g');
	const closeTag = `</${tagName}>`;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(maskedRootXml)) !== null) {
		const full = match[0];
		const start = match.index;
		if (full.endsWith('/>')) {
			out.push({ start, end: start + full.length, block: sourceXml.slice(start, start + full.length) });
			continue;
		}
		const closeIdx = maskedRootXml.indexOf(closeTag, start + full.length);
		if (closeIdx === -1) {
			break;
		}
		const end = closeIdx + closeTag.length;
		out.push({ start, end, block: sourceXml.slice(start, end) });
		openRe.lastIndex = end;
	}
	return out;
}

interface ParsedColumnInfo {
	readonly name: string;
	readonly id?: number;
}

interface ParsedAdditionalColumnsInfo {
	readonly tablePath: string;
	readonly columns: readonly ParsedColumnInfo[];
}

interface ParsedAttributeInfo {
	readonly name: string;
	readonly id?: number;
	readonly main: boolean;
	readonly valueType: ParsedValueType;
	readonly isDynamicList: boolean;
	readonly isValueList: boolean;
	readonly isValueTableOrTree: boolean;
	readonly columns: readonly ParsedColumnInfo[];
	readonly additionalColumns: readonly ParsedAdditionalColumnsInfo[];
	readonly rawBlock: string;
}

interface ParsedCommandInfo {
	readonly name: string;
	readonly id?: number;
	readonly action?: string;
}

interface ParsedParameterInfo {
	readonly name: string;
	readonly id?: number;
}

interface ParsedHandlerRef {
	readonly event: string;
	readonly handlerName: string;
}

function extractHandlers(xmlFragment: string): ParsedHandlerRef[] {
	const out: ParsedHandlerRef[] = [];
	for (const m of xmlFragment.matchAll(/<handlers\b[^>]*>([\s\S]*?)<\/handlers>/g)) {
		const inner = m[1];
		const event = unescapeXml(/<event>([^<]*)<\/event>/.exec(inner)?.[1] ?? '').trim();
		const handlerName = unescapeXml(/<name>([^<]*)<\/name>/.exec(inner)?.[1] ?? '').trim();
		if (handlerName) {
			out.push({ event, handlerName });
		}
	}
	return out;
}

function parseAttributesFromMaskedRoot(maskedRoot: string, formXml: string): ParsedAttributeInfo[] {
	const blocks = findTopLevelTagBlocks(maskedRoot, formXml, 'attributes');
	return blocks.map(({ block }) => {
		const directHeader = maskBalancedTagRanges(block, ['columns', 'additionalColumns', 'extInfo', 'handlers', 'view', 'edit', 'title', 'notDefaultUseAlwaysAttributes', 'settingsSavedData']);
		const name = unescapeXml(/<name>([^<]*)<\/name>/.exec(directHeader)?.[1] ?? '').trim();
		const idMatch = /<id>(-?\d+)<\/id>/.exec(directHeader);
		const id = idMatch ? Number(idMatch[1]) : undefined;
		const main = /<main>true<\/main>/.test(directHeader);
		const valueType = parseValueTypeXml(directHeader);
		const normalizedTypes = valueType.types.map(normalizeEdtTypeName).filter(Boolean);
		const isDynamicList = normalizedTypes.length === 1 && normalizedTypes[0] === 'DynamicList';
		const isValueList = normalizedTypes.length === 1 && normalizedTypes[0] === 'ValueList';
		const isValueTableOrTree = supportsAttributeColumns(valueType.types);

		const blockWithoutAdditional = maskBalancedTagRanges(block, ['additionalColumns', 'extInfo']);
		const columns: ParsedColumnInfo[] = [];
		for (const colMatch of blockWithoutAdditional.matchAll(/<columns\b[^>]*>([\s\S]*?)<\/columns>/g)) {
			const colDirect = maskBalancedTagRanges(colMatch[1], ['title', 'view', 'edit', 'valueType']);
			const colName = unescapeXml(/<name>([^<]*)<\/name>/.exec(colDirect)?.[1] ?? '').trim();
			const colIdMatch = /<id>(-?\d+)<\/id>/.exec(colDirect);
			columns.push({
				name: colName,
				id: colIdMatch ? Number(colIdMatch[1]) : undefined,
			});
		}

		const additionalColumns: ParsedAdditionalColumnsInfo[] = [];
		for (const addMatch of block.matchAll(/<additionalColumns\b[^>]*>([\s\S]*?)<\/additionalColumns>/g)) {
			const addInner = addMatch[1];
			const tablePath = unescapeXml(
				/<tablePath\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/tablePath>/.exec(addInner)?.[1] ?? ''
			).trim();
			const addCols: ParsedColumnInfo[] = [];
			for (const colMatch of addInner.matchAll(/<columns\b[^>]*>([\s\S]*?)<\/columns>/g)) {
				const colDirect = maskBalancedTagRanges(colMatch[1], ['title', 'view', 'edit', 'valueType']);
				const colName = unescapeXml(/<name>([^<]*)<\/name>/.exec(colDirect)?.[1] ?? '').trim();
				const colIdMatch = /<id>(-?\d+)<\/id>/.exec(colDirect);
				addCols.push({
					name: colName,
					id: colIdMatch ? Number(colIdMatch[1]) : undefined,
				});
			}
			additionalColumns.push({ tablePath, columns: addCols });
		}

		return {
			name,
			id,
			main,
			valueType,
			isDynamicList,
			isValueList,
			isValueTableOrTree,
			columns,
			additionalColumns,
			rawBlock: block,
		};
	});
}

function parseCommandsFromMaskedRoot(maskedRoot: string, formXml: string): ParsedCommandInfo[] {
	const blocks = findTopLevelTagBlocks(maskedRoot, formXml, 'formCommands');
	return blocks.map(({ block }) => {
		const directHeader = maskBalancedTagRanges(block, ['action', 'title', 'toolTip', 'use', 'picture']);
		const name = unescapeXml(/<name>([^<]*)<\/name>/.exec(directHeader)?.[1] ?? '').trim();
		const idMatch = /<id>(-?\d+)<\/id>/.exec(directHeader);
		const actionBlock = /<action\b[^>]*>([\s\S]*?)<\/action>/.exec(block)?.[1] ?? '';
		const action = unescapeXml(/<handler>\s*<name>([^<]*)<\/name>\s*<\/handler>/.exec(actionBlock)?.[1] ?? '').trim();
		return {
			name,
			id: idMatch ? Number(idMatch[1]) : undefined,
			...(action ? { action } : {}),
		};
	});
}

function parseParametersFromMaskedRoot(maskedRoot: string, formXml: string): ParsedParameterInfo[] {
	const blocks = findTopLevelTagBlocks(maskedRoot, formXml, 'parameters');
	return blocks.map(({ block }) => {
		const directHeader = maskBalancedTagRanges(block, ['valueType', 'title']);
		const name = unescapeXml(/<name>([^<]*)<\/name>/.exec(directHeader)?.[1] ?? '').trim();
		const idMatch = /<id>(-?\d+)<\/id>/.exec(directHeader);
		return {
			name,
			id: idMatch ? Number(idMatch[1]) : undefined,
		};
	});
}

function resolveEffectiveItemKind(
	node: FormItemXmlNode,
	explicitType: string | undefined,
	extInfoXsiType: string | undefined,
	parentEffectiveType?: string
): string {
	if (node.isAuxNode) {
		return node.itemType || node.tagName;
	}
	if (explicitType) {
		return explicitType;
	}
	if (node.xsiType === 'form:FormGroup') {
		if (extInfoXsiType && EXT_INFO_GROUP_TYPE_MAP[extInfoXsiType]) {
			return EXT_INFO_GROUP_TYPE_MAP[extInfoXsiType];
		}
		if (
			parentEffectiveType === 'AutoCommandBar' ||
			parentEffectiveType === 'CommandBar' ||
			parentEffectiveType === 'ContextMenu' ||
			parentEffectiveType === 'Popup' ||
			parentEffectiveType === 'ButtonGroup'
		) {
			return 'ButtonGroup';
		}
		return 'UsualGroup';
	}
	if (node.xsiType === 'form:FormField') {
		return 'Field';
	}
	if (node.xsiType === 'form:Table') {
		return 'Table';
	}
	if (node.xsiType === 'form:Button') {
		return 'Button';
	}
	if (node.xsiType === 'form:Decoration') {
		return extInfoXsiType === 'form:PictureDecorationExtInfo' ? 'PictureDecoration' : 'LabelDecoration';
	}
	if (node.xsiType === 'form:Addition') {
		return 'Addition';
	}
	return node.itemType || node.xsiType;
}

/**
 * Выполняет структурную и семантическую валидацию `Form.form` (и опционально `Module.bsl`).
 */
export function validateEdtForm(
	formXml: string,
	options?: {
		readonly moduleBslText?: string;
		readonly knownObjectAttributes?: readonly string[];
	}
): FormValidationResult {
	const issues: FormValidationIssue[] = [];

	// Маскируем вложенные контейнеры на верхнем уровне формы, чтобы точно выделить top-level <attributes>, <formCommands>, <parameters>, <handlers>
	const maskedForRootBlocks = maskBalancedTagRanges(formXml, [
		'items',
		'autoCommandBar',
		'extInfo',
		'commandInterface',
		'conditionalAppearance',
	]);

	const attributes = parseAttributesFromMaskedRoot(maskedForRootBlocks, formXml);
	const commands = parseCommandsFromMaskedRoot(maskedForRootBlocks, formXml);
	const parameters = parseParametersFromMaskedRoot(maskedForRootBlocks, formXml);
	const itemRoots = scanEdtFormItems(formXml, { includeAux: true });

	// 1. Проверка ID и имён реквизитов, колонок, команд, параметров
	const seenAttrIds = new Set<number>();
	const seenAttrNames = new Set<string>();
	const attrByLower = new Map<string, ParsedAttributeInfo>();
	const additionalColsByTableLower = new Map<string, Set<string>>();

	for (const attr of attributes) {
		if (attr.id !== undefined) {
			if (seenAttrIds.has(attr.id)) {
				issues.push({
					code: 'duplicate-item-id',
					severity: 'error',
					message: `Дублируется ID (${attr.id}) реквизита формы «${attr.name || '(без имени)'}».`,
					targetKind: 'attribute',
					targetName: attr.name || undefined,
					fixAction: 'assignUniqueIds',
				});
			} else {
				seenAttrIds.add(attr.id);
			}
		}

		if (!attr.name || !VALID_1C_IDENTIFIER_RE.test(attr.name)) {
			issues.push({
				code: 'invalid-identifier',
				severity: 'error',
				message: `Недопустимое имя реквизита формы: «${attr.name}».`,
				targetKind: 'attribute',
				targetName: attr.name || undefined,
			});
		} else {
			const lower = attr.name.toLowerCase();
			if (seenAttrNames.has(lower)) {
				issues.push({
					code: 'duplicate-item-name',
					severity: 'error',
					message: `Дублируется имя реквизита формы «${attr.name}».`,
					targetKind: 'attribute',
					targetName: attr.name,
					fixAction: 'renameDuplicate',
				});
			} else {
				seenAttrNames.add(lower);
				attrByLower.set(lower, attr);
			}
		}

		const seenColIds = new Set<number>();
		const seenColNames = new Set<string>();
		for (const col of attr.columns) {
			const targetColName = attr.name ? `${attr.name}.${col.name}` : col.name;
			if (col.id !== undefined) {
				if (seenColIds.has(col.id)) {
					issues.push({
						code: 'duplicate-item-id',
						severity: 'error',
						message: `Дублируется ID (${col.id}) колонки «${targetColName}».`,
						targetKind: 'attribute',
						targetName: targetColName || undefined,
						fixAction: 'assignUniqueIds',
					});
				} else {
					seenColIds.add(col.id);
				}
			}
			if (!col.name || !VALID_1C_IDENTIFIER_RE.test(col.name)) {
				issues.push({
					code: 'invalid-identifier',
					severity: 'error',
					message: `Недопустимое имя колонки реквизита «${targetColName}».`,
					targetKind: 'attribute',
					targetName: targetColName || undefined,
				});
			} else {
				const colLower = col.name.toLowerCase();
				if (seenColNames.has(colLower)) {
					issues.push({
						code: 'duplicate-item-name',
						severity: 'error',
						message: `Дублируется имя колонки «${targetColName}».`,
						targetKind: 'attribute',
						targetName: targetColName,
						fixAction: 'renameDuplicate',
					});
				} else {
					seenColNames.add(colLower);
				}
			}
		}

		for (const addGroup of attr.additionalColumns) {
			const tableLower = addGroup.tablePath.toLowerCase();
			let addSet = tableLower ? additionalColsByTableLower.get(tableLower) : undefined;
			if (tableLower && !addSet) {
				addSet = new Set<string>();
				additionalColsByTableLower.set(tableLower, addSet);
			}
			const seenAddIds = new Set<number>();
			const seenAddNames = new Set<string>();
			for (const col of addGroup.columns) {
				const targetColName = addGroup.tablePath ? `${addGroup.tablePath}.${col.name}` : col.name;
				if (col.id !== undefined) {
					if (seenAddIds.has(col.id)) {
						issues.push({
							code: 'duplicate-item-id',
							severity: 'error',
							message: `Дублируется ID (${col.id}) дополнительной колонки «${targetColName}».`,
							targetKind: 'attribute',
							targetName: targetColName || undefined,
							fixAction: 'assignUniqueIds',
						});
					} else {
						seenAddIds.add(col.id);
					}
				}
				if (!col.name || !VALID_1C_IDENTIFIER_RE.test(col.name)) {
					issues.push({
						code: 'invalid-identifier',
						severity: 'error',
						message: `Недопустимое имя дополнительной колонки «${targetColName}».`,
						targetKind: 'attribute',
						targetName: targetColName || undefined,
					});
				} else {
					const colLower = col.name.toLowerCase();
					if (seenAddNames.has(colLower)) {
						issues.push({
							code: 'duplicate-item-name',
							severity: 'error',
							message: `Дублируется имя дополнительной колонки «${targetColName}».`,
							targetKind: 'attribute',
							targetName: targetColName,
							fixAction: 'renameDuplicate',
						});
					} else {
						seenAddNames.add(colLower);
						addSet?.add(colLower);
					}
				}
			}
		}

		// Проверка DynamicListExtInfo / источника данных
		if (attr.isDynamicList) {
			const dl = parseDynamicListExtInfo(attr.rawBlock, attr.valueType.types);
			const dlWarnings = validateDynamicListConfig(dl);
			for (const w of dlWarnings) {
				issues.push({
					code: w.code === 'missingExtInfo' ? 'dynamic-list-missing-extinfo' : 'dynamic-list-missing-source',
					severity: w.severity,
					message: `Реквизит «${attr.name}»: ${w.message}`,
					targetKind: 'attribute',
					targetName: attr.name,
					fixAction: w.code === 'missingExtInfo' ? 'repairDynamicListExtInfo' : 'configureDynamicListSource',
				});
			}
		}
	}

	const seenCmdIds = new Set<number>();
	const seenCmdNamesLower = new Set<string>();
	for (const cmd of commands) {
		if (cmd.id !== undefined) {
			if (seenCmdIds.has(cmd.id)) {
				issues.push({
					code: 'duplicate-item-id',
					severity: 'error',
					message: `Дублируется ID (${cmd.id}) команды формы «${cmd.name || '(без имени)'}».`,
					targetKind: 'command',
					targetName: cmd.name || undefined,
					fixAction: 'assignUniqueIds',
				});
			} else {
				seenCmdIds.add(cmd.id);
			}
		}
		if (!cmd.name || !VALID_1C_IDENTIFIER_RE.test(cmd.name)) {
			issues.push({
				code: 'invalid-identifier',
				severity: 'error',
				message: `Недопустимое имя команды формы: «${cmd.name}».`,
				targetKind: 'command',
				targetName: cmd.name || undefined,
			});
		} else {
			const lower = cmd.name.toLowerCase();
			if (seenCmdNamesLower.has(lower)) {
				issues.push({
					code: 'duplicate-item-name',
					severity: 'error',
					message: `Дублируется имя команды формы «${cmd.name}».`,
					targetKind: 'command',
					targetName: cmd.name,
					fixAction: 'renameDuplicate',
				});
			} else {
				seenCmdNamesLower.add(lower);
			}
		}
	}

	const seenParamIds = new Set<number>();
	const seenParamNamesLower = new Set<string>();
	for (const param of parameters) {
		if (param.id !== undefined) {
			if (seenParamIds.has(param.id)) {
				issues.push({
					code: 'duplicate-item-id',
					severity: 'error',
					message: `Дублируется ID (${param.id}) параметра формы «${param.name || '(без имени)'}».`,
					targetKind: 'form',
					targetName: param.name || undefined,
					fixAction: 'assignUniqueIds',
				});
			} else {
				seenParamIds.add(param.id);
			}
		}
		if (!param.name || !VALID_1C_IDENTIFIER_RE.test(param.name)) {
			issues.push({
				code: 'invalid-identifier',
				severity: 'error',
				message: `Недопустимое имя параметра формы: «${param.name}».`,
				targetKind: 'form',
				targetName: param.name || undefined,
			});
		} else {
			const lower = param.name.toLowerCase();
			if (seenParamNamesLower.has(lower)) {
				issues.push({
					code: 'duplicate-item-name',
					severity: 'error',
					message: `Дублируется имя параметра формы «${param.name}».`,
					targetKind: 'form',
					targetName: param.name,
					fixAction: 'renameDuplicate',
				});
			} else {
				seenParamNamesLower.add(lower);
			}
		}
	}

	// Предварительный сбор всех имён элементов (включая aux) для проверки ссылок вида Элементы.<Имя>
	const allItemNamesLower = new Set<string>();
	const collectAllItemNames = (nodes: readonly FormItemXmlNode[]): void => {
		for (const n of nodes) {
			if (n.name) {
				allItemNamesLower.add(n.name.toLowerCase());
			}
			if (n.children.length > 0) {
				collectAllItemNames(n.children);
			}
		}
	};
	collectAllItemNames(itemRoots);

	// Нормализованный набор knownObjectAttributes (если передан)
	const hasKnownObjectAttrs = Boolean(options?.knownObjectAttributes && options.knownObjectAttributes.length > 0);
	const knownObjectAttrsLower = new Set<string>();
	if (options?.knownObjectAttributes) {
		for (const raw of options.knownObjectAttributes) {
			const cleaned = raw.trim().toLowerCase();
			if (!cleaned) {
				continue;
			}
			knownObjectAttrsLower.add(cleaned);
			const dotIdx = cleaned.indexOf('.');
			if (dotIdx > 0) {
				knownObjectAttrsLower.add(cleaned.slice(dotIdx + 1));
			}
		}
	}

	const isDataPathValid = (dataPath: string, enclosingTableDataPath?: string): boolean => {
		const segments = dataPath.split('.');
		if (segments.some((s) => !s.trim())) {
			return false;
		}
		const head = segments[0].trim();
		const headLower = head.toLowerCase();

		// Проверка согласованности колонки таблицы с её родительским Table.dataPath
		if (enclosingTableDataPath) {
			const tableLower = enclosingTableDataPath.toLowerCase();
			const dpLower = dataPath.toLowerCase();
			if (!dpLower.startsWith(`${tableLower}.`)) {
				return false;
			}
		}

		// Системные корни формы
		if (headLower === 'элементы' || headLower === 'items') {
			return segments.length === 1 || allItemNamesLower.has(segments[1].trim().toLowerCase());
		}
		if (headLower === 'параметры' || headLower === 'parameters') {
			if (segments.length === 1) {
				return true;
			}
			const p2 = segments[1].trim().toLowerCase();
			return seenParamNamesLower.has(p2) || p2 === 'key' || p2 === 'ключ';
		}

		const attr = attrByLower.get(headLower);
		if (!attr) {
			return false;
		}
		if (segments.length === 1) {
			return true;
		}

		const second = segments[1].trim();
		const secondLower = second.toLowerCase();

		if (attr.isDynamicList) {
			return true;
		}

		if (attr.isValueTableOrTree) {
			const ownCols = new Set(attr.columns.map((c) => c.name.toLowerCase()));
			const addCols = additionalColsByTableLower.get(headLower);
			if (ownCols.has(secondLower) || addCols?.has(secondLower)) {
				return true;
			}
			if (secondLower.startsWith('total') && secondLower.length > 5) {
				const baseCol = secondLower.slice(5);
				if (ownCols.has(baseCol) || addCols?.has(baseCol)) {
					return true;
				}
			}
			return false;
		}

		if (attr.isValueList) {
			return VALUE_LIST_STATIC_NAMES_LOWER.has(secondLower);
		}

		if (attr.main) {
			if (segments.length >= 3) {
				const tableKey = `${headLower}.${secondLower}`;
				const thirdLower = segments[2].trim().toLowerCase();
				const addCols = additionalColsByTableLower.get(tableKey);
				if (addCols?.has(thirdLower)) {
					return true;
				}
				if (thirdLower.startsWith('total') && thirdLower.length > 5) {
					const baseCol = thirdLower.slice(5);
					if (addCols?.has(baseCol)) {
						return true;
					}
					if (!hasKnownObjectAttrs || knownObjectAttrsLower.has(`${secondLower}.${baseCol}`)) {
						return true;
					}
				}
			}
			if (!hasKnownObjectAttrs) {
				return true;
			}
			if (STANDARD_OBJECT_ATTRIBUTES_LOWER.has(secondLower)) {
				return true;
			}
			const subPathLower = segments.slice(1).join('.').toLowerCase();
			return (
				knownObjectAttrsLower.has(subPathLower) ||
				knownObjectAttrsLower.has(secondLower) ||
				knownObjectAttrsLower.has(dataPath.toLowerCase()) ||
				(segments.length >= 3 && knownObjectAttrsLower.has(`${secondLower}.${segments[2].trim().toLowerCase()}`))
			);
		}

		// Обычный не-main реквизит с вложенным путём: для чисто примитивных скаляров разыменование недопустимо
		const normTypes = attr.valueType.types.map(normalizeEdtTypeName).filter(Boolean);
		if (normTypes.length > 0 && normTypes.every((t) => PRIMITIVE_SCALAR_TYPES.has(t))) {
			return false;
		}
		return true;
	};

	// 2. Обход дерева элементов (включая aux-контейнеры)
	const seenItemIds = new Set<number>();
	const seenItemNames = new Set<string>();
	const itemHandlerRefs: Array<{ itemName: string; handler: ParsedHandlerRef }> = [];

	const walkItems = (
		nodes: readonly FormItemXmlNode[],
		parentNode: FormItemXmlNode | undefined,
		parentEffectiveType: string | undefined,
		enclosingTableDataPath: string | undefined
	): void => {
		for (const node of nodes) {
			const rawNodeXml = formXml.slice(node.start, node.end);
			const ownXml = maskDirectChildrenSpans(rawNodeXml, node.start, node.children);
			const ownDirectXml = maskBalancedTagRanges(ownXml, [
				'extInfo',
				'handlers',
				'choiceParameterLinks',
				'choiceParameters',
				'title',
				'toolTip',
			]);

			const directNameMatch = /<name>([^<]*)<\/name>/.exec(ownDirectXml);
			const itemName = directNameMatch ? unescapeXml(directNameMatch[1]).trim() : node.name;
			const targetLabel = itemName || node.tagName;

			const idMatch = /<id>(-?\d+)<\/id>/.exec(ownDirectXml);
			if (idMatch) {
				const itemId = Number(idMatch[1]);
				if (seenItemIds.has(itemId)) {
					issues.push({
						code: 'duplicate-item-id',
						severity: 'error',
						message: `Дублируется ID (${itemId}) элемента формы «${targetLabel}».`,
						targetKind: 'item',
						targetName: targetLabel,
						fixAction: 'assignUniqueIds',
					});
				} else {
					seenItemIds.add(itemId);
				}
			}

			const cmdMatch = /<commandName>([^<]*)<\/commandName>/.exec(ownDirectXml);
			const isValidDottedCommandButton =
				(node.xsiType === 'form:Button' && Boolean(cmdMatch) && VALID_DOTTED_COMMAND_ITEM_RE.test(itemName)) ||
				(node.isAuxNode &&
					parentNode?.xsiType === 'form:Button' &&
					VALID_DOTTED_COMMAND_ITEM_RE.test(parentNode.name) &&
					VALID_DOTTED_COMMAND_ITEM_RE.test(itemName));

			if (!itemName || (!VALID_1C_IDENTIFIER_RE.test(itemName) && !isValidDottedCommandButton)) {
				issues.push({
					code: 'invalid-identifier',
					severity: 'error',
					message: `Недопустимое имя элемента формы: «${itemName}».`,
					targetKind: 'item',
					targetName: targetLabel,
				});
			} else {
				const lower = itemName.toLowerCase();
				if (seenItemNames.has(lower)) {
					issues.push({
						code: 'duplicate-item-name',
						severity: 'error',
						message: `Дублируется имя элемента формы «${itemName}».`,
						targetKind: 'item',
						targetName: itemName,
						fixAction: 'renameDuplicate',
					});
				} else {
					seenItemNames.add(lower);
				}
			}

			const explicitType = /<type>([^<]+)<\/type>/.exec(ownDirectXml)?.[1]?.trim();
			const extInfoXsiType = /<extInfo\b[^>]*xsi:type="([^"]+)"/.exec(ownXml)?.[1]?.trim();
			const effectiveType = resolveEffectiveItemKind(node, explicitType, extInfoXsiType, parentEffectiveType);

			// Иерархия проверяется для <items> (не для aux-контейнеров, которые являются свойствами владельца)
			if (!node.isAuxNode) {
				const parentArg = parentNode
					? {
							itemType: parentEffectiveType || parentNode.itemType,
							tagName: parentNode.tagName,
							isAuxNode: parentNode.isAuxNode,
						}
					: 'Form';
				const childKindForHierarchy =
					node.xsiType === 'form:Button'
						? 'Button'
						: node.xsiType === 'form:FormField'
							? 'Field'
							: node.xsiType === 'form:Table'
								? 'Table'
								: node.xsiType === 'form:Addition'
									? 'Addition'
									: effectiveType;
				if (!canAcceptChildItem(parentArg, childKindForHierarchy)) {
					issues.push({
						code: 'invalid-hierarchy',
						severity: 'error',
						message: `Элемент «${targetLabel}» (${effectiveType}) недопустим внутри контейнера «${parentNode?.name || 'Form'}» (${parentEffectiveType || 'Form'}).`,
						targetKind: 'item',
						targetName: targetLabel,
					});
				}
			}

			// Проверка <dataPath>
			const dpMatch = /<dataPath\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/dataPath>/.exec(ownDirectXml);
			const itemDataPath = dpMatch ? unescapeXml(dpMatch[1]).trim() : undefined;
			if (dpMatch && !itemDataPath) {
				issues.push({
					code: 'invalid-data-path',
					severity: 'error',
					message: `Путь к данным (<dataPath>) элемента «${targetLabel}» пуст.`,
					targetKind: 'item',
					targetName: targetLabel,
					fixAction: 'fixDataPath',
				});
			} else if (itemDataPath) {
				const activeTableDp =
					!node.isAuxNode && node.xsiType === 'form:FormField' ? enclosingTableDataPath : undefined;
				if (!isDataPathValid(itemDataPath, activeTableDp)) {
					issues.push({
						code: 'invalid-data-path',
						severity: 'error',
						message: `Некорректный путь к данным «${itemDataPath}» у элемента «${targetLabel}».`,
						targetKind: 'item',
						targetName: targetLabel,
						fixAction: 'fixDataPath',
					});
				}
			}

			// Проверка <commandName>Form.Command.<X></commandName>
			if (cmdMatch) {
				const cmdRef = unescapeXml(cmdMatch[1]).trim();
				const formCmdMatch = /^Form\.Command\.(.+)$/.exec(cmdRef);
				if (formCmdMatch) {
					const refCmdName = formCmdMatch[1].trim();
					if (!seenCmdNamesLower.has(refCmdName.toLowerCase())) {
						issues.push({
							code: 'missing-command',
							severity: 'error',
							message: `Кнопка «${targetLabel}» ссылается на несуществующую команду формы «${cmdRef}».`,
							targetKind: 'item',
							targetName: targetLabel,
							fixAction: 'createCommand',
						});
					}
				}
			}

			// Сбор обработчиков элемента (прямых и в <extInfo>)
			for (const h of extractHandlers(ownXml)) {
				itemHandlerRefs.push({ itemName: targetLabel, handler: h });
			}

			const nextEnclosingTableDp = node.isAuxNode
				? undefined
				: node.xsiType === 'form:Table'
					? itemDataPath
					: enclosingTableDataPath;

			if (node.children.length > 0) {
				walkItems(node.children, node, effectiveType, nextEnclosingTableDp);
			}
		}
	};

	walkItems(itemRoots, undefined, 'Form', undefined);

	// 3. Проверка обработчиков в Module.bsl (при наличии moduleBslText)
	if (options?.moduleBslText !== undefined) {
		const bslLines = options.moduleBslText.split(/\r?\n/);
		const hasProcedure = (procName: string): boolean =>
			bslLines.some((line) => declaresMethod(line, procName));

		// Корневые <handlers> формы и корневой <extInfo><handlers>
		const rootNoItems = maskBalancedTagRanges(formXml, ['items', 'autoCommandBar', 'attributes', 'formCommands', 'parameters']);
		for (const h of extractHandlers(rootNoItems)) {
			if (!hasProcedure(h.handlerName)) {
				issues.push({
					code: 'missing-handler',
					severity: 'warning',
					message: `Обработчик события формы «${h.event || '?'}» -> «${h.handlerName}» не найден в модуле формы.`,
					targetKind: 'form',
					targetName: h.event || h.handlerName,
					fixAction: 'createHandler',
				});
			}
		}

		// Обработчики элементов
		for (const { itemName, handler } of itemHandlerRefs) {
			if (!hasProcedure(handler.handlerName)) {
				issues.push({
					code: 'missing-handler',
					severity: 'warning',
					message: `Обработчик события «${handler.event || '?'}» элемента «${itemName}» -> «${handler.handlerName}» не найден в модуле формы.`,
					targetKind: 'item',
					targetName: itemName,
					fixAction: 'createHandler',
				});
			}
		}

		// Обработчики команд формы (<action><handler><name>)
		for (const cmd of commands) {
			if (cmd.action && !hasProcedure(cmd.action)) {
				issues.push({
					code: 'missing-handler',
					severity: 'warning',
					message: `Обработчик команды «${cmd.name}» -> «${cmd.action}» не найден в модуле формы.`,
					targetKind: 'command',
					targetName: cmd.name,
					fixAction: 'createHandler',
				});
			}
		}
	}

	const hasError = issues.some((issue) => issue.severity === 'error');
	return {
		ok: !hasError,
		issues,
	};
}
