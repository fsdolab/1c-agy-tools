/**
 * Чтение и запись свойств элементов формы (`<items>`) и их `<extInfo>`
 * напрямую в формате 1C:EDT `Form.form` (Clean-Room по `FormItem.java`,
 * `FormField.java`, `FormGroup.java`, `Table.java`, `Button.java`, `*ExtInfo.java`).
 * @module edtFormPropertyMutator
 */

import { scanEdtFormItems, type FormItemXmlNode } from './edtFormItemMutator';

export interface FormItemPropertySpecLike {
	readonly name: string;
	readonly kind: string;
	readonly defaultValue?: string;
	readonly attribute?: boolean;
}

const SUB_BLOCK_TAGS = [
	'items',
	'extendedTooltip',
	'contextMenu',
	'autoCommandBar',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
	'handlers',
] as const;

const LOCALIZED_STRING_KEYS = new Set([
	'Title',
	'ToolTip',
	'FooterText',
	'InputHint',
	'DropListHint',
	'WarningOnEdit',
	'ChoiceButtonTitle',
	'CollapsedRepresentationTitle',
	'NonselectedPictureText',
]);

export const DATA_PATH_PROPERTY_KEYS = new Set([
	'DataPath',
	'TitleDataPath',
	'FooterDataPath',
	'RowPictureDataPath',
	'HeaderDataPath',
	'MultipleValueDataPath',
	'MultipleValuePictureDataPath',
	'MultipleValuePresentDataPath',
]);

const UNSUPPORTED_COMPLEX_KEYS = new Set([
	'TextColor',
	'BackColor',
	'BorderColor',
	'Border',
	'Font',
	'TitleTextColor',
	'TitleBackColor',
	'TitleFont',
	'FooterTextColor',
	'FooterBackColor',
	'FooterFont',
	'Picture',
	'HeaderPicture',
	'FooterPicture',
	'RowsPicture',
	'BackPicture',
	'ChoiceButtonPicture',
	'MultipleValuesBackColor',
	'MultipleValuesTextColor',
	'MultipleValuesFont',
	'MultipleValuesPicture',
	'HiddenStateTitleBackColor',
	'Format',
	'EditFormat',
	'HeaderFormat',
	'ChoiceParameters',
	'ChoiceParameterLinks',
	'FunctionalOptions',
	'TypeRestriction',
	'TypeLink',
	'AvailableTypes',
	'RowFilter',
	'MinValue',
	'MaxValue',
	'Parameter',
	'Shortcut',
]);

const EXT_INFO_TYPE_BY_ITEM_TYPE: Readonly<Record<string, string>> = {
	UsualGroup: 'form:UsualGroupExtInfo',
	Pages: 'form:PagesGroupExtInfo',
	Page: 'form:PageGroupExtInfo',
	ColumnGroup: 'form:ColumnGroupExtInfo',
	ButtonGroup: 'form:ButtonGroupExtInfo',
	Popup: 'form:PopupGroupExtInfo',
	CommandBar: 'form:CommandBarExtInfo',
	InputField: 'form:InputFieldExtInfo',
	LabelField: 'form:LabelFieldExtInfo',
	LabelDecoration: 'form:LabelDecorationExtInfo',
	PictureDecoration: 'form:PictureDecorationExtInfo',
	PictureField: 'form:ImageFieldExtInfo',
	CheckBoxField: 'form:CheckBoxFieldExtInfo',
	RadioButtonField: 'form:RadioButtonsFieldExtInfo',
	CalendarField: 'form:CalendarFieldExtInfo',
	ProgressBarField: 'form:ProgressBarFieldExtInfo',
	TrackBarField: 'form:TrackBarFieldExtInfo',
	TextDocumentField: 'form:TextDocFieldExtInfo',
	SpreadSheetDocumentField: 'form:SpreadSheetDocFieldExtInfo',
	SpreadsheetDocumentField: 'form:SpreadSheetDocFieldExtInfo',
	FormattedDocumentField: 'form:FormattedDocFieldExtInfo',
	HTMLDocumentField: 'form:HtmlFieldExtInfo',
	PDFDocumentField: 'form:PDFDocumentFieldExtInfo',
	ChartField: 'form:ChartFieldExtInfo',
	GanttChartField: 'form:GanttChartFieldExtInfo',
	DendrogramField: 'form:DendrogramFieldExtInfo',
	GeographicalSchemaField: 'form:GeographicalMapFieldExtInfo',
	GraphicalSchemaField: 'form:FlowchartFieldExtInfo',
	PlannerField: 'form:PlannerFieldExtInfo',
	PeriodField: 'form:PeriodFieldExtInfo',
	SearchStringAddition: 'form:SearchStringAdditionExtInfo',
	ViewStatusAddition: 'form:ViewStatusAdditionExtInfo',
	SearchControlAddition: 'form:SearchControlAdditionExtInfo',
	Table: 'form:DynamicListTableExtInfo',
};

const EXT_INFO_PROPS_BY_TYPE: Readonly<Record<string, ReadonlySet<string>>> = {
	UsualGroup: new Set([
		'Group',
		'ChildrenAlign',
		'HorizontalSpacing',
		'VerticalSpacing',
		'Representation',
		'ControlRepresentation',
		'Behavior',
		'Collapsed',
		'ShowLeftMargin',
		'United',
		'ThroughAlign',
		'CurrentRowUse',
		'ShowTitle',
		'ShowTitle851',
		'TitleDataPath',
		'HorizontalAlign',
		'VerticalAlign',
		'ChildItemsTitleLocation',
		'SlaveItemsWidth',
		'ScrollOnCompress',
		'ShowAsCard',
		'CardRepresentationType',
		'CollapsedRepresentationTitle',
	]),
	Pages: new Set(['PagesRepresentation', 'CurrentRowUse']),
	Page: new Set([
		'Group',
		'ChildrenAlign',
		'HorizontalSpacing',
		'VerticalSpacing',
		'ShowTitle',
		'ShowTitle851',
		'TitleDataPath',
		'HorizontalAlign',
		'VerticalAlign',
		'ChildItemsTitleLocation',
		'SlaveItemsWidth',
		'ScrollOnCompress',
	]),
	ColumnGroup: new Set([
		'Group',
		'ShowTitle',
		'ShowTitle851',
		'ShowInHeader',
		'ShowInCard',
		'FixInCard',
		'FixingInTable',
		'ShowTitleInCard',
		'HeaderHorizontalAlign',
		'HeaderDataPath',
	]),
	ButtonGroup: new Set(['CommandSource', 'PlacementArea', 'Representation']),
	Popup: new Set(['Representation', 'Shape', 'ShapeRepresentation', 'Importance']),
	CommandBar: new Set(['AppearanceMode', 'CommandSource', 'HorizontalAlign']),
	SearchStringAddition: new Set(['Width', 'AutoMaxWidth', 'HorizontalStretch']),
	ViewStatusAddition: new Set(['Width', 'AutoMaxWidth', 'HorizontalLocation', 'HorizontalStretch']),
	SearchControlAddition: new Set(['Width', 'AutoMaxWidth', 'HorizontalStretch']),
	ProgressBarField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'MinValue', 'MaxValue', 'ShowPercent']),
	TrackBarField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'MinValue', 'MaxValue', 'Step', 'LargeStep', 'Orientation', 'MarkingStyle']),
	TextDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Edit']),
	SpreadSheetDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'ShowGrid', 'ShowHeaders', 'ShowGroups', 'Protection', 'Edit']),
	SpreadsheetDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'ShowGrid', 'ShowHeaders', 'ShowGroups', 'Protection', 'Edit']),
	FormattedDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	HTMLDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	PDFDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Scale', 'CurrentPageNumber']),
	ChartField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	GanttChartField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	DendrogramField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	GeographicalSchemaField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	GraphicalSchemaField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Edit']),
	PlannerField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	PeriodField: new Set(['AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	InputField: new Set([
		'Width',
		'Height',
		'AutoMaxWidth',
		'AutoMaxHeight',
		'MaxWidth',
		'MaxHeight',
		'MinWidth',
		'HorizontalStretch',
		'VerticalStretch',
		'MultiLine',
		'ExtendedEdit',
		'PasswordMode',
		'Mask',
		'Wrap',
		'ChooseType',
		'TypeDomainEnabled',
		'TextEdit',
		'EditTextUpdate',
		'DropListButton',
		'ChoiceListButton',
		'ChoiceButton',
		'ChoiceButtonTitle',
		'ChoiceButtonRepresentation',
		'ClearButton',
		'OpenButton',
		'SpinButton',
		'CreateButton',
		'QuickChoice',
		'ListChoiceMode',
		'ChoiceFoldersAndItems',
		'ChoiceForm',
		'AutoMarkIncomplete',
		'AutoChoiceIncomplete',
		'IncompleteChoiceMode',
		'MarkNegatives',
		'InputHint',
		'DropListHint',
		'DropListWidth',
		'ChoiceListHeight',
		'AutoShowClearButtonMode',
		'AutoShowOpenButtonMode',
		'ChoiceHistoryOnInput',
		'ShowCheckBoxesInDropList',
		'HeightControlVariant',
		'TextSize',
		'TimeChoiceMode',
		'AllowInputEmptyMultipleValues',
		'AllowMultipleValuesDuplicates',
		'ExtendedEditMultipleValues',
		'MultipleValueDataPath',
		'MultipleValuePictureDataPath',
		'MultipleValuePresentDataPath',
		'MultipleValuePictureShape',
		'MultipleValuePictureSize',
		'SpecialTextInputMode',
		'SpellCheckingOnTextInput',
		'AutoCorrectionOnTextInput',
		'AutoCapitalizationOnTextInput',
		'OnScreenKeyboardReturnKeyText',
		'AutofillHint',
	]),
	LabelField: new Set([
		'Width',
		'Height',
		'AutoMaxWidth',
		'AutoMaxHeight',
		'MaxWidth',
		'MaxHeight',
		'MinWidth',
		'HorizontalStretch',
		'VerticalStretch',
		'Hyperlink',
		'MarkNegatives',
		'PasswordMode',
		'UseCopy',
	]),
	LabelDecoration: new Set(['HorizontalAlign', 'VerticalAlign', 'Hyperlink', 'TitleHeight']),
	PictureDecoration: new Set(['Hyperlink', 'ImageScale', 'PictureSize', 'Zoomable', 'EnableDrag', 'EnableStartDrag', 'FileDragMode']),
	CheckBoxField: new Set([
		'CheckBoxType',
		'ThreeState',
		'TumblerRepresentation',
		'EqualElementsWidth',
		'HorizontalStretch',
		'ItemWidth',
		'ItemHeight',
		'ItemTitleHeight',
	]),
	RadioButtonField: new Set(['RadioButtonType', 'ColumnsCount', 'EqualElementsWidth', 'EqualItemsWidth', 'ItemWidth', 'ItemHeight']),
	CalendarField: new Set([
		'Width',
		'Height',
		'AutoMaxWidth',
		'AutoMaxHeight',
		'HorizontalStretch',
		'VerticalStretch',
		'SelectionMode',
		'ShowCurrentDate',
		'CalendarNavigation',
		'ShowMonthsPanel',
		'WidthInMonths',
		'HeightInMonths',
	]),
	Table: new Set([
		'AllowGettingCurrentRowURL',
		'AllowRootChoice',
		'AutoRefresh',
		'AutoRefreshPeriod',
		'ChoiceFoldersAndItems',
		'Period',
		'RestoreCurrentRow',
		'ShowRoot',
		'TopLevelParent',
		'UpdateOnDataChange',
		'UserSettingsGroup',
	]),
};

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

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

function toCamelTag(prop: string): string {
	if (prop === 'Hiperlink') {
		return 'hyperlink';
	}
	return prop ? prop[0].toLowerCase() + prop.slice(1) : prop;
}

function toPascalProp(tag: string): string {
	return tag ? tag[0].toUpperCase() + tag.slice(1) : tag;
}

/**
 * Заменяет вложенные подблоки (`<items>`, `<extendedTooltip>`, `<contextMenu>`, `<handlers>`, ...)
 * пробелами той же длины, сохраняя точные индексы собственных тегов узла.
 */
function maskDirectSubBlocks(block: string): string {
	const chars = block.split('');
	for (const subTag of SUB_BLOCK_TAGS) {
		const re = new RegExp(`</?${subTag}\\b[^>]*>`, 'g');
		let depth = 0;
		let startIdx = -1;
		let match: RegExpExecArray | null;
		while ((match = re.exec(block)) !== null) {
			const full = match[0];
			// Пропускаем корневой тег <items ...> самого блока на позиции 0
			if (subTag === 'items' && match.index === 0) {
				continue;
			}
			if (full.startsWith(`</${subTag}`)) {
				depth -= 1;
				if (depth === 0 && startIdx !== -1) {
					const endIdx = match.index + full.length;
					for (let i = startIdx; i < endIdx; i += 1) {
						chars[i] = ' ';
					}
					startIdx = -1;
				}
			} else if (full.endsWith('/>')) {
				if (depth === 0) {
					for (let i = match.index; i < match.index + full.length; i += 1) {
						chars[i] = ' ';
					}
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

function detectIndentAt(text: string, pos: number): string {
	const lineStart = text.lastIndexOf('\n', pos) + 1;
	const match = /^([ \t]*)/.exec(text.slice(lineStart, pos));
	return match ? match[1] : '  ';
}

function locateItemNode(formXml: string, ref: { itemId?: string; itemName?: string }): FormItemXmlNode | undefined {
	const roots = scanEdtFormItems(formXml);
	const all: FormItemXmlNode[] = [];
	const collect = (nodes: readonly FormItemXmlNode[]): void => {
		for (const n of nodes) {
			all.push(n);
			collect(n.children);
		}
	};
	collect(roots);
	if (ref.itemName) {
		const byName = all.find((n) => n.name === ref.itemName);
		if (byName) {
			return byName;
		}
	}
	if (ref.itemId) {
		for (const n of all) {
			const masked = maskDirectSubBlocks(formXml.slice(n.start, n.end));
			const m = /<id>(\d+)<\/id>/.exec(masked);
			if (m && m[1] === String(ref.itemId)) {
				return n;
			}
		}
	}
	return undefined;
}

function collectAllNamesOutsideBlock(formXml: string, blockStart: number, blockEnd: number): Set<string> {
	const names = new Set<string>();
	for (const m of formXml.matchAll(/<name>([^<]+)<\/name>/g)) {
		const idx = m.index ?? -1;
		if (idx >= blockStart && idx < blockEnd) {
			continue;
		}
		names.add(m[1].trim().toLowerCase());
	}
	return names;
}

/** Читает собственные свойства элемента EDT `Form.form` (включая `<extInfo>`, `<title>`, `<dataPath>`, `<userVisible>`). */
export function readEdtFormItemOwnProperties(formXml: string, itemRef: { itemId?: string; itemName?: string }): Record<string, string> {
	const node = locateItemNode(formXml, itemRef);
	if (!node) {
		return {};
	}
	const block = formXml.slice(node.start, node.end);
	const masked = maskDirectSubBlocks(block);
	const out: Record<string, string> = {};

	const nameMatch = /<name>([^<]*)<\/name>/.exec(masked);
	if (nameMatch) {
		out.name = unescapeXml(nameMatch[1]).trim();
	}
	const idMatch = /<id>([^<]*)<\/id>/.exec(masked);
	if (idMatch) {
		out.id = unescapeXml(idMatch[1]).trim();
	}

	const scanSection = (section: string): void => {
		for (const dpMatch of section.matchAll(/<(\w*dataPath|\w*DataPath)\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/\1>/gi)) {
			out[toPascalProp(dpMatch[1])] = unescapeXml(dpMatch[2]).trim();
		}
		for (const locMatch of section.matchAll(/<(title|toolTip|footerText|inputHint|dropListHint|warningOnEdit|choiceButtonTitle|collapsedRepresentationTitle|nonselectedPictureText)>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?<\/\1>/g)) {
			out[toPascalProp(locMatch[1])] = unescapeXml(locMatch[2]);
		}
		const uvMatch = /<userVisible>[\s\S]*?<common>(true|false)<\/common>[\s\S]*?<\/userVisible>/.exec(section);
		if (uvMatch) {
			out.UserVisible = uvMatch[1];
		}
		// Простые скалярные теги (<tag>value</tag>) без вложенных тегов
		for (const scalarMatch of section.matchAll(/<([a-z][A-Za-z0-9]*)>([^<]*)<\/\1>/g)) {
			const tag = scalarMatch[1];
			if (tag === 'name' || tag === 'id' || tag === 'key' || tag === 'value' || tag === 'segments' || tag === 'common') {
				continue;
			}
			out[toPascalProp(tag)] = unescapeXml(scalarMatch[2]).trim();
		}
	};

	const extMatch = /<extInfo\b[^>]*>([\s\S]*?)<\/extInfo>/.exec(masked);
	const withoutExt = extMatch
		? `${masked.slice(0, extMatch.index)}${' '.repeat(extMatch[0].length)}${masked.slice(extMatch.index + extMatch[0].length)}`
		: masked;
	scanSection(withoutExt);
	if (extMatch) {
		scanSection(extMatch[1]);
	}

	return out;
}

function collectDynamicListAttrNames(formXml: string): Set<string> {
	const result = new Set<string>();
	const openRe = /<attributes\b[^>]*>/g;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(formXml)) !== null) {
		const start = match.index;
		const closeIdx = formXml.indexOf('</attributes>', start);
		if (closeIdx === -1) {
			break;
		}
		const end = closeIdx + '</attributes>'.length;
		const lineStart = formXml.lastIndexOf('\n', start) + 1;
		if (start - lineStart <= 4) {
			const block = formXml.slice(start, end);
			const name = /<name>([^<]+)<\/name>/.exec(block)?.[1]?.trim();
			const isDl = /<types>(?:v8:|cfg:)?DynamicList<\/types>/.test(block);
			if (name && isDl) {
				result.add(name);
			}
		}
		openRe.lastIndex = end;
	}
	return result;
}

function isDynamicListTableDataPath(dataPath: string | undefined, dynamicListAttrs: ReadonlySet<string>): boolean {
	const trimmed = (dataPath ?? '').trim();
	return Boolean(trimmed && !trimmed.includes('.') && dynamicListAttrs.has(trimmed));
}

function syncTableDynamicListExtInfo(
	block: string,
	isDynTable: boolean,
	hasDataPath: boolean,
	itemIndent: string
): string {
	const masked = maskDirectSubBlocks(block);
	const extRe = /<extInfo\b[^>]*xsi:type="form:DynamicListTableExtInfo"(?:\s*\/>|>[\s\S]*?<\/extInfo>)/;
	const existingMatch = extRe.exec(masked);
	if (!isDynTable) {
		let nextBlock = block;
		if (existingMatch) {
			const removeFrom = nextBlock.lastIndexOf('\n', existingMatch.index);
			const start = removeFrom !== -1 ? removeFrom : existingMatch.index;
			nextBlock = nextBlock.slice(0, start) + nextBlock.slice(existingMatch.index + existingMatch[0].length);
		}
		if (hasDataPath && !/<autoInsertNewRow>(?:true|false)<\/autoInsertNewRow>/.test(maskDirectSubBlocks(nextBlock))) {
			const closeIdx = nextBlock.lastIndexOf('</items>');
			if (closeIdx !== -1) {
				const childIndent = `${itemIndent}  `;
				nextBlock = `${nextBlock.slice(0, closeIdx)}  <autoInsertNewRow>true</autoInsertNewRow>\n${itemIndent}${nextBlock.slice(closeIdx)}`;
				void childIndent;
			}
		}
		return nextBlock;
	}
	if (existingMatch) {
		return block;
	}
	const closeIdx = block.lastIndexOf('</items>');
	if (closeIdx === -1) {
		return block;
	}
	const childIndent = `${itemIndent}  `;
	const defaultExt = [
		`  <extInfo xsi:type="form:DynamicListTableExtInfo">`,
		`${childIndent}  <autoRefreshPeriod>60</autoRefreshPeriod>`,
		`${childIndent}  <allowGettingCurrentRowURL>true</allowGettingCurrentRowURL>`,
		`${childIndent}</extInfo>`,
	].join('\n');
	return `${block.slice(0, closeIdx)}${defaultExt}\n${itemIndent}${block.slice(closeIdx)}`;
}

function usesExtInfo(itemType: string, property: string, maskedBlock: string, isDynTable: boolean): boolean {
	if (itemType === 'Table' && EXT_INFO_PROPS_BY_TYPE.Table?.has(property)) {
		return isDynTable || /<extInfo\b[^>]*xsi:type="form:DynamicListTableExtInfo"/.test(maskedBlock);
	}
	const camelTag = toCamelTag(property);
	const extMatch = /<extInfo\b[^>]*>([\s\S]*?)<\/extInfo>/.exec(maskedBlock);
	if (extMatch && new RegExp(`<${escapeRegExp(camelTag)}\\b`).test(extMatch[1])) {
		return true;
	}
	return EXT_INFO_PROPS_BY_TYPE[itemType]?.has(property) ?? false;
}

function upsertLocalizedTag(section: string, tag: string, value: string, indent: string, insertBeforeRe: RegExp): string {
	const re = new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(tag)}>\\s*[\\s\\S]*?<\\/${escapeRegExp(tag)}>`);
	if (!value) {
		return section.replace(re, '');
	}
	const xml = `\n${indent}<${tag}>\n${indent}  <key>ru</key>\n${indent}  <value>${escapeXml(value)}</value>\n${indent}</${tag}>`;
	if (re.test(section)) {
		return section.replace(re, xml);
	}
	return insertBeforeRe.test(section) ? section.replace(insertBeforeRe, `${xml}$&`) : section;
}

function upsertDataPathTag(section: string, tag: string, value: string, indent: string, insertBeforeRe: RegExp): string {
	const re = new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(tag)}\\b[^>]*>(?:\\s*[\\s\\S]*?<\\/${escapeRegExp(tag)}>)?`);
	if (!value.trim()) {
		return section.replace(re, '');
	}
	const xml = `\n${indent}<${tag} xsi:type="form:DataPath">\n${indent}  <segments>${escapeXml(value.trim())}</segments>\n${indent}</${tag}>`;
	if (re.test(section)) {
		return section.replace(re, xml);
	}
	return insertBeforeRe.test(section) ? section.replace(insertBeforeRe, `${xml}$&`) : section;
}

function upsertScalarTag(section: string, tag: string, value: string, indent: string, insertBeforeRe: RegExp): string {
	const re = new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(tag)}>[^<]*<\\/${escapeRegExp(tag)}>|\\r?\\n?[ \\t]*<${escapeRegExp(tag)}\\s*/>`);
	if (value === '') {
		return section.replace(re, '');
	}
	const xml = `\n${indent}<${tag}>${escapeXml(value)}</${tag}>`;
	if (re.test(section)) {
		return section.replace(re, xml);
	}
	return insertBeforeRe.test(section) ? section.replace(insertBeforeRe, `${xml}$&`) : section;
}

function ensureExtInfoContainer(block: string, itemType: string, itemIndent: string): string {
	const masked = maskDirectSubBlocks(block);
	if (/<extInfo\b[^>]*>[\s\S]*?<\/extInfo>/.test(masked)) {
		return block;
	}
	const selfClose = /<extInfo\b([^>]*)\/>/.exec(masked);
	if (selfClose) {
		const attrs = selfClose[1].trimEnd();
		return (
			block.slice(0, selfClose.index) +
			`<extInfo${attrs}>\n${itemIndent}  </extInfo>` +
			block.slice(selfClose.index + selfClose[0].length)
		);
	}
	const extXsi = EXT_INFO_TYPE_BY_ITEM_TYPE[itemType] ?? 'form:FormExtInfo';
	const closeIdx = block.lastIndexOf('</items>');
	if (closeIdx === -1) {
		return block;
	}
	return (
		block.slice(0, closeIdx) +
		`  <extInfo xsi:type="${extXsi}">\n${itemIndent}  </extInfo>\n${itemIndent}` +
		block.slice(closeIdx)
	);
}

function buildTagBlockXml(propKey: string, camelTag: string, value: string, indent: string): string {
	if (DATA_PATH_PROPERTY_KEYS.has(propKey)) {
		return `\n${indent}<${camelTag} xsi:type="form:DataPath">\n${indent}  <segments>${escapeXml(value.trim())}</segments>\n${indent}</${camelTag}>`;
	}
	if (LOCALIZED_STRING_KEYS.has(propKey)) {
		return `\n${indent}<${camelTag}>\n${indent}  <key>ru</key>\n${indent}  <value>${escapeXml(value)}</value>\n${indent}</${camelTag}>`;
	}
	return `\n${indent}<${camelTag}>${escapeXml(value.trim())}</${camelTag}>`;
}

function findItemInsertionOffset(masked: string, propKey: string): number {
	const anchors = DATA_PATH_PROPERTY_KEYS.has(propKey)
		? [/<extendedTooltip\b/, /<contextMenu\b/, /<autoCommandBar\b/, /<type>/, /<extInfo\b/]
		: LOCALIZED_STRING_KEYS.has(propKey)
			? [/<visible>/, /<enabled>/, /<userVisible>/, /<extendedTooltip\b/, /<contextMenu\b/, /<type>/, /<extInfo\b/]
			: [/<extInfo\b/];
	for (const re of anchors) {
		const m = re.exec(masked);
		if (m && m.index !== undefined) {
			const lineStart = masked.lastIndexOf('\n', m.index);
			return lineStart !== -1 ? lineStart : m.index;
		}
	}
	const closeIdx = masked.lastIndexOf('</items>');
	if (closeIdx === -1) {
		return masked.length;
	}
	const closeLineStart = masked.lastIndexOf('\n', closeIdx);
	return closeLineStart !== -1 ? closeLineStart : closeIdx;
}

/**
 * Применяет набор правок свойств элемента формы непосредственно в XML 1C:EDT `Form.form`.
 * Возвращает обновлённый XML, новое имя элемента (если менялось) и список ключей,
 * которые не являются скалярными/поддерживаемыми XML-свойствами (для возможного fallback).
 */
export function updateEdtFormItemProperties(
	formXml: string,
	itemRef: { itemId?: string; itemName?: string },
	edits: Readonly<Record<string, string>>,
	_specs?: readonly FormItemPropertySpecLike[]
): { updatedXml: string; itemName: string; unhandledEdits: Record<string, string> } {
	const node = locateItemNode(formXml, itemRef);
	if (!node) {
		throw new Error(`Элемент формы «${itemRef.itemName ?? itemRef.itemId ?? ''}» не найден в Form.form.`);
	}
	let block = formXml.slice(node.start, node.end);
	const itemIndent = node.indent;
	const childIndent = `${itemIndent}  `;
	let currentItemName = node.name;
	const unhandledEdits: Record<string, string> = {};
	const dynListAttrs = collectDynamicListAttrNames(formXml);

	for (const [propKey, rawVal] of Object.entries(edits)) {
		if (propKey === 'id' || UNSUPPORTED_COMPLEX_KEYS.has(propKey)) {
			unhandledEdits[propKey] = rawVal;
			continue;
		}
		const masked = maskDirectSubBlocks(block);
		const resolvedItemType = /<type>([^<]+)<\/type>/.exec(masked)?.[1]?.trim() || node.itemType;
		const currentDataPath = /<dataPath\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/dataPath>/.exec(masked)?.[1]?.trim() ?? '';
		const isDynTable = resolvedItemType === 'Table' && isDynamicListTableDataPath(currentDataPath, dynListAttrs);

		if (propKey === 'name') {
			const nextName = rawVal.trim();
			if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(nextName)) {
				throw new Error(`Недопустимое имя элемента формы: «${rawVal}».`);
			}
			if (nextName !== currentItemName) {
				const used = collectAllNamesOutsideBlock(formXml, node.start, node.end);
				if (used.has(nextName.toLowerCase())) {
					throw new Error(`Элемент с именем «${nextName}» уже существует на форме.`);
				}
				const nameMatch = /<name>[^<]*<\/name>/.exec(masked);
				if (!nameMatch) {
					throw new Error(`Не найден тег <name> у элемента «${currentItemName}».`);
				}
				block =
					block.slice(0, nameMatch.index) +
					`<name>${escapeXml(nextName)}</name>` +
					block.slice(nameMatch.index + nameMatch[0].length);
				currentItemName = nextName;
			}
			continue;
		}

		if (propKey === 'UserVisible') {
			const uvVal = rawVal === 'false' ? 'false' : 'true';
			const uvMatch = /<userVisible>[\s\S]*?<common>(?:true|false)<\/common>[\s\S]*?<\/userVisible>/.exec(masked);
			const uvXml = `<userVisible>\n${childIndent}  <common>${uvVal}</common>\n${childIndent}</userVisible>`;
			if (uvMatch) {
				block = block.slice(0, uvMatch.index) + uvXml + block.slice(uvMatch.index + uvMatch[0].length);
			} else {
				const pos = findItemInsertionOffset(masked, propKey);
				block = block.slice(0, pos) + `\n${childIndent}${uvXml}` + block.slice(pos);
			}
			continue;
		}

		const targetInExtInfo = usesExtInfo(resolvedItemType, propKey, masked, isDynTable);
		if (targetInExtInfo) {
			if (resolvedItemType === 'Table' && !isDynTable && !/<extInfo\b[^>]*xsi:type="form:DynamicListTableExtInfo"/.test(masked)) {
				unhandledEdits[propKey] = rawVal;
				continue;
			}
			block = ensureExtInfoContainer(block, resolvedItemType, itemIndent);
			const masked2 = maskDirectSubBlocks(block);
			const extMatch = /<extInfo\b[^>]*>([\s\S]*?)<\/extInfo>/.exec(masked2);
			if (!extMatch) {
				unhandledEdits[propKey] = rawVal;
				continue;
			}
			const extIndent = detectIndentAt(block, extMatch.index);
			const extChildIndent = `${extIndent}  `;
			const extCloseAnchor = new RegExp(`\\r?\\n?${escapeRegExp(extIndent)}<\\/extInfo>`);
			const camelTag = toCamelTag(propKey);
			let nextExt = extMatch[0];
			if (DATA_PATH_PROPERTY_KEYS.has(propKey)) {
				nextExt = upsertDataPathTag(nextExt, camelTag, rawVal, extChildIndent, extCloseAnchor);
			} else if (LOCALIZED_STRING_KEYS.has(propKey)) {
				nextExt = upsertLocalizedTag(nextExt, camelTag, rawVal, extChildIndent, extCloseAnchor);
			} else if (/^[A-Za-z][A-Za-z0-9]*$/.test(propKey)) {
				nextExt = upsertScalarTag(nextExt, camelTag, rawVal.trim(), extChildIndent, extCloseAnchor);
			} else {
				unhandledEdits[propKey] = rawVal;
				continue;
			}
			block = block.slice(0, extMatch.index) + nextExt + block.slice(extMatch.index + extMatch[0].length);
			continue;
		}

		const camelTag = toCamelTag(propKey);
		const masked2 = maskDirectSubBlocks(block);
		const extMatch = /<extInfo\b[^>]*>[\s\S]*?<\/extInfo>/.exec(masked2);
		const searchRegion = extMatch
			? `${masked2.slice(0, extMatch.index)}${' '.repeat(extMatch[0].length)}${masked2.slice(extMatch.index + extMatch[0].length)}`
			: masked2;

		const existingRe = DATA_PATH_PROPERTY_KEYS.has(propKey)
			? new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}\\b[^>]*>(?:\\s*[\\s\\S]*?<\\/${escapeRegExp(camelTag)}>)?`)
			: LOCALIZED_STRING_KEYS.has(propKey)
				? new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}>\\s*[\\s\\S]*?<\\/${escapeRegExp(camelTag)}>`)
				: new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}>[^<]*<\\/${escapeRegExp(camelTag)}>|\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}\\s*/>`);

		if (!DATA_PATH_PROPERTY_KEYS.has(propKey) && !LOCALIZED_STRING_KEYS.has(propKey) && !/^[A-Za-z][A-Za-z0-9]*$/.test(propKey)) {
			unhandledEdits[propKey] = rawVal;
			continue;
		}

		const existingMatch = existingRe.exec(searchRegion);
		const isClearing = DATA_PATH_PROPERTY_KEYS.has(propKey)
			? rawVal.trim() === ''
			: LOCALIZED_STRING_KEYS.has(propKey)
				? rawVal === ''
				: rawVal.trim() === '';

		if (existingMatch) {
			const replacement = isClearing ? '' : buildTagBlockXml(propKey, camelTag, rawVal, childIndent);
			block = block.slice(0, existingMatch.index) + replacement + block.slice(existingMatch.index + existingMatch[0].length);
		} else if (!isClearing) {
			const pos = findItemInsertionOffset(masked2, propKey);
			const xml = buildTagBlockXml(propKey, camelTag, rawVal, childIndent);
			block = block.slice(0, pos) + xml + block.slice(pos);
		}
		if (propKey === 'DataPath' && resolvedItemType === 'Table') {
			block = syncTableDynamicListExtInfo(block, isDynamicListTableDataPath(rawVal, dynListAttrs), rawVal.trim() !== '', itemIndent);
		}
	}

	const updatedXml = formXml.slice(0, node.start) + block + formXml.slice(node.end);
	return { updatedXml, itemName: currentItemName, unhandledEdits };
}
