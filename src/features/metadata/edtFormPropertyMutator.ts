/**
 * Чтение и запись свойств элементов формы (`<items>`) и их `<extInfo>`
 * напрямую в формате 1C:EDT `Form.form`.
 * @module edtFormPropertyMutator
 */

import { ensureXmlNamespace, scanEdtFormItems, type FormItemXmlNode } from './edtFormItemMutator';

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
	'Format',
	'EditFormat',
	'HeaderFormat',
]);

const COLOR_PROPERTY_KEYS = new Set([
	'TextColor',
	'BackColor',
	'BorderColor',
	'TitleTextColor',
	'TitleBackColor',
	'FooterTextColor',
	'FooterBackColor',
	'MultipleValuesBackColor',
	'MultipleValuesTextColor',
	'HiddenStateTitleBackColor',
	'ButtonColor',
	'PictureColor',
]);

const FONT_PROPERTY_KEYS = new Set([
	'Font',
	'TitleFont',
	'FooterFont',
	'MultipleValuesFont',
]);

const PICTURE_PROPERTY_KEYS = new Set([
	'Picture',
	'HeaderPicture',
	'FooterPicture',
	'RowsPicture',
	'BackPicture',
	'ChoiceButtonPicture',
	'MultipleValuesPicture',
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
	'Border',
	'TypeLink',
	'RowFilter',
	'Parameter',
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
	Label: 'form:LabelDecorationExtInfo',
	ExtendedTooltip: 'form:LabelDecorationExtInfo',
	PictureDecoration: 'form:PictureDecorationExtInfo',
	Picture: 'form:PictureDecorationExtInfo',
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

const LABEL_DECORATION_PROPS = new Set([
	'HorizontalAlign',
	'VerticalAlign',
	'Hyperlink',
	'TitleHeight',
	'BackColor',
	'BorderColor',
]);

const PICTURE_DECORATION_PROPS = new Set([
	'Hyperlink',
	'ImageScale',
	'PictureSize',
	'Zoomable',
	'EnableDrag',
	'EnableStartDrag',
	'FileDragMode',
	'Picture',
	'PictureColor',
	'BorderColor',
	'BackgroundShowMode',
	'NonselectedPictureText',
]);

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
		'Format',
		'BackColor',
		'BackPicture',
		'HiddenStateTitleBackColor',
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
		'HeaderFormat',
		'HeaderPicture',
		'TitleBackColor',
	]),
	ButtonGroup: new Set(['CommandSource', 'PlacementArea', 'Representation']),
	Popup: new Set(['Representation', 'Shape', 'ShapeRepresentation', 'Importance', 'Picture', 'BackColor', 'BorderColor']),
	CommandBar: new Set(['AppearanceMode', 'CommandSource', 'HorizontalAlign']),
	SearchStringAddition: new Set(['Width', 'MaxWidth', 'MinWidth', 'AutoMaxWidth', 'HorizontalStretch', 'BackColor', 'TextColor', 'BorderColor', 'Font']),
	ViewStatusAddition: new Set(['Width', 'MaxWidth', 'MinWidth', 'AutoMaxWidth', 'HorizontalLocation', 'HorizontalStretch', 'BackColor', 'ButtonColor', 'TextColor', 'TitleTextColor', 'BorderColor', 'Font', 'TitleFont']),
	SearchControlAddition: new Set(['Width', 'MaxWidth', 'MinWidth', 'AutoMaxWidth', 'HorizontalStretch', 'BackColor', 'TextColor', 'BorderColor', 'Font']),
	ProgressBarField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'MinValue', 'MaxValue', 'ShowPercent', 'Orientation', 'Representation', 'BorderColor']),
	TrackBarField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'MinValue', 'MaxValue', 'Step', 'LargeStep', 'MarkingStep', 'Orientation', 'MarkingStyle', 'MarkingAppearance', 'BorderColor']),
	TextDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'Edit', 'TextColor', 'BackColor', 'BorderColor', 'Font']),
	SpreadSheetDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'ShowGrid', 'ShowHeaders', 'ShowGroups', 'Protection', 'Edit', 'BorderColor']),
	SpreadsheetDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'ShowGrid', 'ShowHeaders', 'ShowGroups', 'Protection', 'Edit', 'BorderColor']),
	FormattedDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'TextColor', 'BackColor', 'BorderColor', 'Font']),
	HTMLDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'BorderColor']),
	PDFDocumentField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'Scale', 'CurrentPageNumber', 'Orientation', 'ViewStatusLocation', 'BorderColor']),
	ChartField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	GanttChartField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'TableLocation', 'ValuesSelectionMode', 'IntervalsSelectionMode', 'ShowHorizontalLinesFlag', 'ShowVerticalLinesFlag']),
	DendrogramField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	GeographicalSchemaField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'BorderColor']),
	GraphicalSchemaField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Output', 'Edit', 'BorderColor']),
	PlannerField: new Set(['Width', 'Height', 'AutoMaxWidth', 'AutoMaxHeight', 'MaxWidth', 'MinWidth', 'MaxHeight', 'HorizontalStretch', 'VerticalStretch']),
	PeriodField: new Set(['AutoMaxWidth', 'AutoMaxHeight', 'HorizontalStretch', 'VerticalStretch', 'Font', 'BorderColor', 'MinValue', 'MaxValue']),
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
		'ChoiceButtonPicture',
		'ClearButton',
		'OpenButton',
		'SpinButton',
		'CreateButton',
		'QuickChoice',
		'ListChoiceMode',
		'ChoiceFoldersAndItems',
		'ChoiceForm',
		'ChoiceParameters',
		'ChoiceParameterLinks',
		'AvailableTypes',
		'TypeRestriction',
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
		'Format',
		'EditFormat',
		'MinValue',
		'MaxValue',
		'Picture',
		'TextColor',
		'BackColor',
		'BorderColor',
		'Font',
		'AllowInputEmptyMultipleValues',
		'AllowMultipleValuesDuplicates',
		'ExtendedEditMultipleValues',
		'MultipleValueDataPath',
		'MultipleValuePictureDataPath',
		'MultipleValuePresentDataPath',
		'MultipleValuePictureShape',
		'MultipleValuePictureSize',
		'MultipleValuesBackColor',
		'MultipleValuesTextColor',
		'MultipleValuesFont',
		'MultipleValuesPicture',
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
		'Format',
		'TextColor',
		'BackColor',
		'BorderColor',
		'Font',
	]),
	LabelDecoration: LABEL_DECORATION_PROPS,
	Label: LABEL_DECORATION_PROPS,
	ExtendedTooltip: LABEL_DECORATION_PROPS,
	PictureDecoration: PICTURE_DECORATION_PROPS,
	Picture: PICTURE_DECORATION_PROPS,
	PictureField: new Set([
		'Width',
		'Height',
		'AutoMaxWidth',
		'AutoMaxHeight',
		'HorizontalStretch',
		'VerticalStretch',
		'PictureSize',
		'FileDragMode',
		'PictureColor',
		'BackgroundShowMode',
		'NonselectedPictureText',
		'TextColor',
		'BackColor',
		'BorderColor',
		'Font',
	]),
	CheckBoxField: new Set([
		'CheckBoxType',
		'ThreeState',
		'TumblerRepresentation',
		'EqualElementsWidth',
		'HorizontalStretch',
		'ItemWidth',
		'ItemHeight',
		'ItemTitleHeight',
		'EditFormat',
		'TextColor',
		'BackColor',
		'BorderColor',
		'Font',
	]),
	RadioButtonField: new Set([
		'RadioButtonType',
		'ColumnsCount',
		'EqualElementsWidth',
		'EqualItemsWidth',
		'ItemWidth',
		'ItemHeight',
		'TextColor',
		'BackColor',
		'BorderColor',
		'Font',
	]),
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
		'Font',
		'BorderColor',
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
			// Пропускаем корневой открывающий тег самого блока на позиции 0 (будь то <items>, <autoCommandBar>, <contextMenu>, ...)
			if (match.index === 0) {
				continue;
			}
			if (full.startsWith(`</${subTag}`)) {
				if (depth > 0) {
					depth -= 1;
					if (depth === 0 && startIdx !== -1) {
						const endIdx = match.index + full.length;
						for (let i = startIdx; i < endIdx; i += 1) {
							chars[i] = ' ';
						}
						startIdx = -1;
					}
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

function findBlockClosingTagOffset(block: string): number {
	const rootTag = /^<([A-Za-z0-9:_-]+)/.exec(block)?.[1] ?? 'items';
	return block.lastIndexOf(`</${rootTag}>`);
}

interface BalancedTagRange {
	readonly start: number;
	readonly end: number;
	readonly innerStart: number;
	readonly innerEnd: number;
	readonly isSelfClosing: boolean;
}

function findBalancedTagRange(text: string, tagName: string, searchFrom = 0): BalancedTagRange | undefined {
	const re = new RegExp(`</?${escapeRegExp(tagName)}\\b[^>]*>`, 'g');
	re.lastIndex = searchFrom;
	let depth = 0;
	let start = -1;
	let innerStart = -1;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text)) !== null) {
		const full = m[0];
		const isClose = full.startsWith('</');
		const isSelfClosing = !isClose && full.endsWith('/>');
		if (isClose) {
			if (depth > 0) {
				depth -= 1;
				if (depth === 0) {
					return {
						start,
						end: m.index + full.length,
						innerStart,
						innerEnd: m.index,
						isSelfClosing: false,
					};
				}
			}
		} else if (isSelfClosing) {
			if (depth === 0) {
				return {
					start: m.index,
					end: m.index + full.length,
					innerStart: m.index + full.length,
					innerEnd: m.index + full.length,
					isSelfClosing: true,
				};
			}
		} else {
			if (depth === 0) {
				start = m.index;
				innerStart = m.index + full.length;
			}
			depth += 1;
		}
	}
	return undefined;
}

function findAllBalancedTagRanges(text: string, tagName: string): BalancedTagRange[] {
	const out: BalancedTagRange[] = [];
	let pos = 0;
	while (pos < text.length) {
		const range = findBalancedTagRange(text, tagName, pos);
		if (!range) {
			break;
		}
		out.push(range);
		pos = range.end;
	}
	return out;
}

function lineAlignedRemovalBounds(text: string, start: number, end: number): { from: number; to: number } {
	const before = text.slice(0, start);
	const leadingNl = /\r?\n[ \t]*$/.exec(before);
	if (leadingNl) {
		return { from: start - leadingNl[0].length, to: end };
	}
	const after = text.slice(end);
	const trailingNl = /^[ \t]*\r?\n/.exec(after);
	return { from: start, to: trailingNl ? end + trailingNl[0].length : end };
}

function locateItemNode(formXml: string, ref: { itemId?: string; itemName?: string }): FormItemXmlNode | undefined {
	const roots = scanEdtFormItems(formXml, { includeAux: true });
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
			const m = /<id>(-?\d+)<\/id>/.exec(masked);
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

function parseLocalizedTagEntries(tagInnerXml: string): Array<{ key: string; value: string }> {
	const entries: Array<{ key: string; value: string }> = [];
	for (const m of tagInnerXml.matchAll(/<key>([^<]*)<\/key>\s*<value>([^<]*)<\/value>/g)) {
		entries.push({ key: unescapeXml(m[1]).trim(), value: unescapeXml(m[2]) });
	}
	if (entries.length === 0) {
		const fallback = /<value>([^<]*)<\/value>/.exec(tagInnerXml);
		if (fallback) {
			entries.push({ key: 'ru', value: unescapeXml(fallback[1]) });
		}
	}
	return entries;
}

function readColorFromTag(blockXml: string): string {
	if (/xsi:type="core:AutoColor"/.test(blockXml)) {
		return 'Auto';
	}
	const refColor = /<color>([^<]*)<\/color>/.exec(blockXml);
	if (refColor) {
		return unescapeXml(refColor[1]).trim();
	}
	if (/xsi:type="core:ColorDef"/.test(blockXml) || /<(?:red|green|blue)>/.test(blockXml)) {
		const r = Number(/<red>(\d+)<\/red>/.exec(blockXml)?.[1] ?? 0);
		const g = Number(/<green>(\d+)<\/green>/.exec(blockXml)?.[1] ?? 0);
		const b = Number(/<blue>(\d+)<\/blue>/.exec(blockXml)?.[1] ?? 0);
		return `rgb(${r},${g},${b})`;
	}
	return '';
}

function readFontFromTag(blockXml: string): string {
	const fontRef = /<font>([^<]*)<\/font>/.exec(blockXml)?.[1]?.trim() ?? '';
	const faceName = /<faceName>([^<]*)<\/faceName>/.exec(blockXml)?.[1]?.trim() ?? '';
	const height = /<height>([^<]*)<\/height>/.exec(blockXml)?.[1]?.trim() ?? '';
	const scale = /<scale>([^<]*)<\/scale>/.exec(blockXml)?.[1]?.trim() ?? '';
	const bold = /<bold>(true|false)<\/bold>/.exec(blockXml)?.[1];
	const italic = /<italic>(true|false)<\/italic>/.exec(blockXml)?.[1];
	const underline = /<underline>(true|false)<\/underline>/.exec(blockXml)?.[1];
	const strikeout = /<strikeout>(true|false)<\/strikeout>/.exec(blockXml)?.[1];
	const hasExtra =
		Boolean(faceName) ||
		Boolean(height) ||
		Boolean(scale) ||
		bold === 'true' ||
		italic === 'true' ||
		underline === 'true' ||
		strikeout === 'true';
	if (fontRef && !hasExtra) {
		return unescapeXml(fontRef);
	}
	const parts: string[] = [];
	if (fontRef) {
		parts.push(unescapeXml(fontRef));
	} else if (faceName) {
		parts.push(unescapeXml(faceName));
	}
	if (height) {
		parts.push(`height=${height}`);
	}
	if (scale) {
		parts.push(`scale=${scale}`);
	}
	if (bold !== undefined) {
		parts.push(`bold=${bold}`);
	}
	if (italic !== undefined) {
		parts.push(`italic=${italic}`);
	}
	if (underline !== undefined) {
		parts.push(`underline=${underline}`);
	}
	if (strikeout !== undefined) {
		parts.push(`strikeout=${strikeout}`);
	}
	return parts.join('; ');
}

function readPictureFromTag(blockXml: string): string {
	const innerPic = /<picture>([^<]*)<\/picture>/.exec(blockXml);
	if (innerPic) {
		return unescapeXml(innerPic[1]).trim();
	}
	const direct = /^<[^>\s]+(?:\s+[^>]*)?>([^<]*)<\/[^>]+>$/.exec(blockXml.trim());
	return direct ? unescapeXml(direct[1]).trim() : '';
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

	const scanSection = (section: string, includeFunctionalOptions: boolean): void => {
		for (const dpMatch of section.matchAll(/<(\w*dataPath|\w*DataPath)\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/\1>/gi)) {
			out[toPascalProp(dpMatch[1])] = unescapeXml(dpMatch[2]).trim();
		}
		for (const locKey of LOCALIZED_STRING_KEYS) {
			const tag = toCamelTag(locKey);
			for (const range of findAllBalancedTagRanges(section, tag)) {
				const entries = parseLocalizedTagEntries(section.slice(range.innerStart, range.innerEnd));
				const ru = entries.find((e) => e.key === 'ru') ?? entries[0];
				if (ru) {
					out[locKey] = ru.value;
				}
			}
		}
		const uvMatch = /<userVisible>[\s\S]*?<common>(true|false)<\/common>[\s\S]*?<\/userVisible>/.exec(section);
		if (uvMatch) {
			out.UserVisible = uvMatch[1];
		}
		if (includeFunctionalOptions) {
			const foValues = [...section.matchAll(/<functionalOptions>([^<]+)<\/functionalOptions>/g)]
				.map((m) => unescapeXml(m[1]).trim())
				.filter(Boolean);
			if (foValues.length > 0) {
				out.FunctionalOptions = foValues.join(', ');
			}
		}
		for (const picKey of PICTURE_PROPERTY_KEYS) {
			const tag = toCamelTag(picKey);
			for (const range of findAllBalancedTagRanges(section, tag)) {
				const val = readPictureFromTag(section.slice(range.start, range.end));
				if (val) {
					out[picKey] = val;
				}
			}
		}
		for (const colorKey of COLOR_PROPERTY_KEYS) {
			const tag = toCamelTag(colorKey);
			for (const range of findAllBalancedTagRanges(section, tag)) {
				const val = readColorFromTag(section.slice(range.start, range.end));
				if (val) {
					out[colorKey] = val;
				}
			}
		}
		for (const fontKey of FONT_PROPERTY_KEYS) {
			const tag = toCamelTag(fontKey);
			for (const range of findAllBalancedTagRanges(section, tag)) {
				const val = readFontFromTag(section.slice(range.start, range.end));
				if (val) {
					out[fontKey] = val;
				}
			}
		}
		for (const mmTag of ['minValue', 'maxValue'] as const) {
			for (const range of findAllBalancedTagRanges(section, mmTag)) {
				const rawBlock = section.slice(range.start, range.end);
				const innerVal = /<value>([^<]*)<\/value>/.exec(rawBlock);
				if (innerVal) {
					out[toPascalProp(mmTag)] = unescapeXml(innerVal[1]).trim();
				} else {
					const scalar = section.slice(range.innerStart, range.innerEnd).trim();
					if (scalar && !scalar.includes('<')) {
						out[toPascalProp(mmTag)] = unescapeXml(scalar);
					}
				}
			}
		}
		const linkBlocks = findAllBalancedTagRanges(section, 'choiceParameterLinks');
		if (linkBlocks.length > 0) {
			const links = linkBlocks
				.map((r) => {
					const inner = section.slice(r.innerStart, r.innerEnd);
					const name = /<name>([^<]*)<\/name>/.exec(inner)?.[1]?.trim() ?? '';
					const dp = /<datapath\b[^>]*>[\s\S]*?<segments>([^<]*)<\/segments>[\s\S]*?<\/datapath>/i.exec(inner)?.[1]?.trim() ?? '';
					return name ? `${unescapeXml(name)} = ${unescapeXml(dp)}` : '';
				})
				.filter(Boolean);
			if (links.length > 0) {
				out.ChoiceParameterLinks = links.join('; ');
			}
		}
		const paramBlocks = findAllBalancedTagRanges(section, 'choiceParameters');
		if (paramBlocks.length > 0) {
			const params = paramBlocks
				.map((r) => {
					const inner = section.slice(r.innerStart, r.innerEnd);
					const name = /<name>([^<]*)<\/name>/.exec(inner)?.[1]?.trim() ?? '';
					if (!name) {
						return '';
					}
					if (/<value\b[^>]*xsi:type="core:UndefinedValue"[^>]*\/>/.test(inner)) {
						return `${unescapeXml(name)} = Undefined`;
					}
					const val = /<value\b[^>]*>\s*<value>([^<]*)<\/value>\s*<\/value>/.exec(inner)?.[1] ??
						/<value\b[^>]*>([^<]*)<\/value>/.exec(inner)?.[1] ?? '';
					return `${unescapeXml(name)} = ${unescapeXml(val.trim())}`;
				})
				.filter(Boolean);
			if (params.length > 0) {
				out.ChoiceParameters = params.join('; ');
			}
		}
		for (const typeTag of ['availableTypes', 'typeRestriction'] as const) {
			const range = findBalancedTagRange(section, typeTag);
			if (range) {
				const inner = section.slice(range.innerStart, range.innerEnd);
				const types = [...inner.matchAll(/<types>([^<]+)<\/types>/g)]
					.map((m) => unescapeXml(m[1]).trim().replace(/^cfg:/, ''))
					.filter(Boolean);
				if (types.length > 0) {
					const joined = types.join(', ');
					out.AvailableTypes = joined;
					out.TypeRestriction = joined;
				}
			}
		}
		// Простые скалярные теги (<tag>value</tag>) без вложенных тегов
		for (const scalarMatch of section.matchAll(/<([a-z][A-Za-z0-9]*)>([^<]*)<\/\1>/g)) {
			const tag = scalarMatch[1];
			if (
				tag === 'name' ||
				tag === 'id' ||
				tag === 'key' ||
				tag === 'value' ||
				tag === 'segments' ||
				tag === 'common' ||
				tag === 'functionalOptions' ||
				tag === 'picture' ||
				tag === 'color' ||
				tag === 'font' ||
				tag === 'faceName' ||
				tag === 'height' ||
				tag === 'scale' ||
				tag === 'bold' ||
				tag === 'italic' ||
				tag === 'underline' ||
				tag === 'strikeout' ||
				tag === 'red' ||
				tag === 'green' ||
				tag === 'blue' ||
				tag === 'types'
			) {
				continue;
			}
			const pascal = toPascalProp(tag);
			if (out[pascal] === undefined) {
				out[pascal] = unescapeXml(scalarMatch[2]).trim();
			}
		}
	};

	const extMatch = /<extInfo\b[^>]*>([\s\S]*?)<\/extInfo>/.exec(masked);
	const withoutExt = extMatch
		? `${masked.slice(0, extMatch.index)}${' '.repeat(extMatch[0].length)}${masked.slice(extMatch.index + extMatch[0].length)}`
		: masked;
	scanSection(withoutExt, true);
	if (extMatch) {
		scanSection(extMatch[1], false);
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

function buildLocalizedTagXml(tag: string, entries: readonly { key: string; value: string }[], indent: string): string {
	const lines = [`\n${indent}<${tag}>`];
	for (const entry of entries) {
		lines.push(`${indent}  <key>${escapeXml(entry.key)}</key>`);
		lines.push(`${indent}  <value>${escapeXml(entry.value)}</value>`);
	}
	lines.push(`${indent}</${tag}>`);
	return lines.join('\n');
}

function upsertLocalizedTag(section: string, tag: string, value: string, indent: string, insertBeforeRe: RegExp): string {
	const re = new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(tag)}>\\s*[\\s\\S]*?<\\/${escapeRegExp(tag)}>`);
	const existingMatch = re.exec(section);
	if (existingMatch) {
		const existingEntries = parseLocalizedTagEntries(existingMatch[0]);
		const others = existingEntries.filter((e) => e.key !== 'ru');
		if (!value) {
			if (others.length === 0) {
				return section.slice(0, existingMatch.index) + section.slice(existingMatch.index + existingMatch[0].length);
			}
			const xml = buildLocalizedTagXml(tag, others, indent);
			return section.slice(0, existingMatch.index) + xml + section.slice(existingMatch.index + existingMatch[0].length);
		}
		const hasRu = existingEntries.some((e) => e.key === 'ru');
		const nextEntries = hasRu
			? existingEntries.map((e) => (e.key === 'ru' ? { key: 'ru', value } : e))
			: [{ key: 'ru', value }, ...others];
		const xml = buildLocalizedTagXml(tag, nextEntries, indent);
		return section.slice(0, existingMatch.index) + xml + section.slice(existingMatch.index + existingMatch[0].length);
	}
	if (!value) {
		return section;
	}
	const xml = buildLocalizedTagXml(tag, [{ key: 'ru', value }], indent);
	return insertBeforeRe.test(section) ? section.replace(insertBeforeRe, `${xml}$&`) : section;
}

function buildColorTagXml(tag: string, rawVal: string, indent: string): string {
	const v = rawVal.trim();
	if (v === 'Auto' || v === 'Авто') {
		return `\n${indent}<${tag} xsi:type="core:AutoColor"/>`;
	}
	const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(v);
	if (hexMatch) {
		const n = Number.parseInt(hexMatch[1], 16);
		const r = (n >> 16) & 0xff;
		const g = (n >> 8) & 0xff;
		const b = n & 0xff;
		return `\n${indent}<${tag} xsi:type="core:ColorDef">\n${indent}  <red>${r}</red>\n${indent}  <green>${g}</green>\n${indent}  <blue>${b}</blue>\n${indent}</${tag}>`;
	}
	const rgbMatch = /^(?:rgb|ColorDef)?\s*\(?\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)?$/i.exec(v);
	if (rgbMatch) {
		return `\n${indent}<${tag} xsi:type="core:ColorDef">\n${indent}  <red>${rgbMatch[1]}</red>\n${indent}  <green>${rgbMatch[2]}</green>\n${indent}  <blue>${rgbMatch[3]}</blue>\n${indent}</${tag}>`;
	}
	return `\n${indent}<${tag} xsi:type="core:ColorRef">\n${indent}  <color>${escapeXml(v)}</color>\n${indent}</${tag}>`;
}

function buildFontTagXml(tag: string, rawVal: string, indent: string): string {
	const v = rawVal.trim();
	let fontRef = '';
	let faceName = '';
	let height = '';
	let scale = '';
	let bold: boolean | undefined;
	let italic: boolean | undefined;
	let underline: boolean | undefined;
	let strikeout: boolean | undefined;

	if (v.startsWith('{')) {
		try {
			const parsed = JSON.parse(v) as Record<string, unknown>;
			if (typeof parsed.font === 'string') {
				fontRef = parsed.font.trim();
			}
			if (typeof parsed.faceName === 'string') {
				faceName = parsed.faceName.trim();
			}
			if (parsed.height !== undefined && parsed.height !== '') {
				height = String(parsed.height);
			}
			if (parsed.scale !== undefined && parsed.scale !== '') {
				scale = String(parsed.scale);
			}
			if (typeof parsed.bold === 'boolean') {
				bold = parsed.bold;
			}
			if (typeof parsed.italic === 'boolean') {
				italic = parsed.italic;
			}
			if (typeof parsed.underline === 'boolean') {
				underline = parsed.underline;
			}
			if (typeof parsed.strikeout === 'boolean') {
				strikeout = parsed.strikeout;
			}
		} catch {
			fontRef = v;
		}
	} else {
		const parts = v.split(';').map((s) => s.trim()).filter(Boolean);
		for (const part of parts) {
			const eqIdx = part.indexOf('=');
			if (eqIdx === -1) {
				if (!fontRef && !faceName) {
					if (/^(?:Style|System)\./.test(part)) {
						fontRef = part;
					} else {
						faceName = part;
					}
				}
				continue;
			}
			const k = part.slice(0, eqIdx).trim().toLowerCase();
			const val = part.slice(eqIdx + 1).trim();
			if (k === 'font') {
				fontRef = val;
			} else if (k === 'facename') {
				faceName = val;
			} else if (k === 'height') {
				height = val;
			} else if (k === 'scale') {
				scale = val;
			} else if (k === 'bold') {
				bold = val === 'true';
			} else if (k === 'italic') {
				italic = val === 'true';
			} else if (k === 'underline') {
				underline = val === 'true';
			} else if (k === 'strikeout') {
				strikeout = val === 'true';
			}
		}
	}

	const isRef = Boolean(fontRef) || !faceName;
	const xsiType = isRef ? 'core:FontRef' : 'core:FontDef';
	const lines = [`\n${indent}<${tag} xsi:type="${xsiType}">`];
	if (fontRef) {
		lines.push(`${indent}  <font>${escapeXml(fontRef)}</font>`);
	}
	if (faceName) {
		lines.push(`${indent}  <faceName>${escapeXml(faceName)}</faceName>`);
	}
	if (height) {
		lines.push(`${indent}  <height>${escapeXml(height)}</height>`);
	}
	if (bold !== undefined) {
		lines.push(`${indent}  <bold>${bold ? 'true' : 'false'}</bold>`);
	}
	if (italic !== undefined) {
		lines.push(`${indent}  <italic>${italic ? 'true' : 'false'}</italic>`);
	}
	if (underline !== undefined) {
		lines.push(`${indent}  <underline>${underline ? 'true' : 'false'}</underline>`);
	}
	if (strikeout !== undefined) {
		lines.push(`${indent}  <strikeout>${strikeout ? 'true' : 'false'}</strikeout>`);
	}
	if (scale) {
		lines.push(`${indent}  <scale>${escapeXml(scale)}</scale>`);
	}
	lines.push(`${indent}</${tag}>`);
	return lines.join('\n');
}

function buildPictureTagXml(tag: string, rawVal: string, indent: string): string {
	return `\n${indent}<${tag} xsi:type="core:PictureRef">\n${indent}  <picture>${escapeXml(rawVal.trim())}</picture>\n${indent}</${tag}>`;
}

function buildMinMaxValueXml(tag: string, rawVal: string, itemType: string, indent: string): { xml: string; usesCore: boolean } {
	const v = rawVal.trim();
	if (itemType === 'ProgressBarField' || itemType === 'TrackBarField') {
		return { xml: `\n${indent}<${tag}>${escapeXml(v)}</${tag}>`, usesCore: false };
	}
	if (v === 'Undefined' || v === 'Неопределено') {
		return { xml: `\n${indent}<${tag} xsi:type="core:UndefinedValue"/>`, usesCore: true };
	}
	if (/^-?\d+(?:\.\d+)?$/.test(v)) {
		return { xml: `\n${indent}<${tag} xsi:type="core:NumberValue">\n${indent}  <value>${escapeXml(v)}</value>\n${indent}</${tag}>`, usesCore: true };
	}
	if (v === 'true' || v === 'false') {
		return { xml: `\n${indent}<${tag} xsi:type="core:BooleanValue">\n${indent}  <value>${v}</value>\n${indent}</${tag}>`, usesCore: true };
	}
	if (/^\d{4}-\d{2}-\d{2}/.test(v)) {
		return { xml: `\n${indent}<${tag} xsi:type="core:DateTimeValue">\n${indent}  <value>${escapeXml(v)}</value>\n${indent}</${tag}>`, usesCore: true };
	}
	return { xml: `\n${indent}<${tag} xsi:type="core:StringValue">\n${indent}  <value>${escapeXml(v)}</value>\n${indent}</${tag}>`, usesCore: true };
}

function upsertBalancedTag(section: string, tag: string, newXmlOrEmpty: string, insertBeforeRe: RegExp): string {
	const existing = findBalancedTagRange(section, tag);
	if (!newXmlOrEmpty) {
		if (!existing) {
			return section;
		}
		const { from, to } = lineAlignedRemovalBounds(section, existing.start, existing.end);
		return section.slice(0, from) + section.slice(to);
	}
	if (existing) {
		const { from } = lineAlignedRemovalBounds(section, existing.start, existing.end);
		return section.slice(0, from) + newXmlOrEmpty + section.slice(existing.end);
	}
	return insertBeforeRe.test(section) ? section.replace(insertBeforeRe, `${newXmlOrEmpty}$&`) : section;
}

function upsertChoiceParameterLinksXml(section: string, rawVal: string, indent: string, insertBeforeRe: RegExp): string {
	let next = section;
	const existing = findAllBalancedTagRanges(next, 'choiceParameterLinks');
	for (let i = existing.length - 1; i >= 0; i -= 1) {
		const { from, to } = lineAlignedRemovalBounds(next, existing[i].start, existing[i].end);
		next = next.slice(0, from) + next.slice(to);
	}
	const trimmed = rawVal.trim();
	if (!trimmed) {
		return next;
	}
	const entries: Array<{ name: string; dataPath: string; valueChange?: string }> = [];
	if (trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as Array<Record<string, unknown>>;
			for (const item of parsed) {
				const name = String(item.name ?? '').trim();
				const dp = String(item.dataPath ?? item.datapath ?? '').trim();
				const vc = item.valueChange ? String(item.valueChange).trim() : undefined;
				if (name && dp) {
					entries.push({ name, dataPath: dp, ...(vc ? { valueChange: vc } : {}) });
				}
			}
		} catch {
			// fallback below
		}
	}
	if (entries.length === 0) {
		for (const part of trimmed.split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean)) {
			const m = /^([^=:]+)[=:](.+)$/.exec(part);
			if (m) {
				const name = m[1].trim();
				const dataPath = m[2].trim();
				if (name && dataPath) {
					entries.push({ name, dataPath });
				}
			}
		}
	}
	if (entries.length === 0) {
		return next;
	}
	const xml = entries
		.map((e) => {
			const lines = [
				`\n${indent}<choiceParameterLinks>`,
				`${indent}  <name>${escapeXml(e.name)}</name>`,
				`${indent}  <datapath xsi:type="form:DataPath">`,
				`${indent}    <segments>${escapeXml(e.dataPath)}</segments>`,
				`${indent}  </datapath>`,
				...(e.valueChange ? [`${indent}  <valueChange>${escapeXml(e.valueChange)}</valueChange>`] : []),
				`${indent}</choiceParameterLinks>`,
			];
			return lines.join('\n');
		})
		.join('');
	return insertBeforeRe.test(next) ? next.replace(insertBeforeRe, `${xml}$&`) : next;
}

function inferChoiceParamValueXml(val: string, indent: string, explicitXsiType?: string): string {
	const v = val.trim();
	if (explicitXsiType === 'core:UndefinedValue' || v === 'Undefined' || v === 'Неопределено') {
		return `${indent}  <value xsi:type="core:UndefinedValue"/>`;
	}
	let xsiType = explicitXsiType;
	let normalized = v;
	if (!xsiType) {
		if (v === 'true' || v === 'false' || v === 'Истина' || v === 'Ложь') {
			xsiType = 'core:BooleanValue';
			normalized = v === 'Истина' ? 'true' : v === 'Ложь' ? 'false' : v;
		} else if (/^-?\d+(?:\.\d+)?$/.test(v)) {
			xsiType = 'core:NumberValue';
		} else if (/^(?:Enum|Catalog|Document|ChartOfCharacteristicTypes|ChartOfAccounts|ChartOfCalculationTypes|ExchangePlan)\./.test(v)) {
			xsiType = 'core:ReferenceValue';
		} else {
			xsiType = 'core:StringValue';
		}
	}
	return [
		`${indent}  <value xsi:type="${escapeXml(xsiType)}">`,
		`${indent}    <value>${escapeXml(normalized)}</value>`,
		`${indent}  </value>`,
	].join('\n');
}

function upsertChoiceParametersXml(section: string, rawVal: string, indent: string, insertBeforeRe: RegExp): { xml: string; usesCore: boolean } {
	let next = section;
	const existing = findAllBalancedTagRanges(next, 'choiceParameters');
	for (let i = existing.length - 1; i >= 0; i -= 1) {
		const { from, to } = lineAlignedRemovalBounds(next, existing[i].start, existing[i].end);
		next = next.slice(0, from) + next.slice(to);
	}
	const trimmed = rawVal.trim();
	if (!trimmed) {
		return { xml: next, usesCore: false };
	}
	const entries: Array<{ name: string; value: string; xsiType?: string }> = [];
	if (trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as Array<Record<string, unknown>>;
			for (const item of parsed) {
				const name = String(item.name ?? '').trim();
				const value = String(item.value ?? '').trim();
				const xsiType = typeof item.xsiType === 'string' ? item.xsiType.trim() : undefined;
				if (name) {
					entries.push({ name, value, xsiType });
				}
			}
		} catch {
			// fallback
		}
	}
	if (entries.length === 0) {
		for (const part of trimmed.split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean)) {
			const m = /^([^=]+)=(.+)$/.exec(part);
			if (m) {
				const name = m[1].trim();
				const value = m[2].trim();
				if (name) {
					entries.push({ name, value });
				}
			}
		}
	}
	if (entries.length === 0) {
		return { xml: next, usesCore: false };
	}
	const xml = entries
		.map((e) =>
			[
				`\n${indent}<choiceParameters>`,
				`${indent}  <name>${escapeXml(e.name)}</name>`,
				inferChoiceParamValueXml(e.value, indent, e.xsiType),
				`${indent}</choiceParameters>`,
			].join('\n')
		)
		.join('');
	return {
		xml: insertBeforeRe.test(next) ? next.replace(insertBeforeRe, `${xml}$&`) : next,
		usesCore: true,
	};
}

function upsertAvailableTypesXml(
	section: string,
	propKey: string,
	rawVal: string,
	indent: string,
	insertBeforeRe: RegExp
): string {
	let next = section;
	for (const t of ['availableTypes', 'typeRestriction'] as const) {
		const existing = findBalancedTagRange(next, t);
		if (existing) {
			const { from, to } = lineAlignedRemovalBounds(next, existing.start, existing.end);
			next = next.slice(0, from) + next.slice(to);
		}
	}
	const trimmed = rawVal.trim();
	if (!trimmed) {
		return next;
	}
	let types: string[] = [];
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				types = parsed.map((x) => String(x).trim()).filter(Boolean);
			} else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { types?: unknown }).types)) {
				types = (parsed as { types: unknown[] }).types.map((x) => String(x).trim()).filter(Boolean);
			}
		} catch {
			// fallback
		}
	}
	if (types.length === 0) {
		types = trimmed
			.split(/[,;\r\n]+/)
			.map((s) => s.trim().replace(/^cfg:/, ''))
			.filter(Boolean);
	}
	if (types.length === 0) {
		return next;
	}
	const tagName = propKey === 'TypeRestriction' && /<typeRestriction\b/.test(section) ? 'typeRestriction' : 'availableTypes';
	const xml = [`\n${indent}<${tagName}>`, ...types.map((t) => `${indent}  <types>${escapeXml(t)}</types>`), `${indent}</${tagName}>`].join('\n');
	return insertBeforeRe.test(next) ? next.replace(insertBeforeRe, `${xml}$&`) : next;
}

function upsertFunctionalOptionsXml(section: string, rawVal: string, indent: string, insertBeforeRe: RegExp): string {
	let next = section.replace(/\r?\n?[ \t]*<functionalOptions>[^<]*<\/functionalOptions>/g, '');
	const foList = rawVal
		.split(/[,;\r\n]+/)
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => (s.includes('.') ? s : `FunctionalOption.${s}`));
	if (foList.length === 0) {
		return next;
	}
	const xml = foList.map((fo) => `\n${indent}<functionalOptions>${escapeXml(fo)}</functionalOptions>`).join('');
	return insertBeforeRe.test(next) ? next.replace(insertBeforeRe, `${xml}$&`) : next;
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
	const closeIdx = findBlockClosingTagOffset(block);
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
	if (COLOR_PROPERTY_KEYS.has(propKey)) {
		return buildColorTagXml(camelTag, value, indent);
	}
	if (FONT_PROPERTY_KEYS.has(propKey)) {
		return buildFontTagXml(camelTag, value, indent);
	}
	if (PICTURE_PROPERTY_KEYS.has(propKey)) {
		return buildPictureTagXml(camelTag, value, indent);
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
	const closeIdx = findBlockClosingTagOffset(masked);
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
	let needsCoreNs = false;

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
			} else if (COLOR_PROPERTY_KEYS.has(propKey)) {
				const xml = rawVal.trim() ? buildColorTagXml(camelTag, rawVal, extChildIndent) : '';
				if (xml) {
					needsCoreNs = true;
				}
				nextExt = upsertBalancedTag(nextExt, camelTag, xml, extCloseAnchor);
			} else if (FONT_PROPERTY_KEYS.has(propKey)) {
				const xml = rawVal.trim() ? buildFontTagXml(camelTag, rawVal, extChildIndent) : '';
				if (xml) {
					needsCoreNs = true;
				}
				nextExt = upsertBalancedTag(nextExt, camelTag, xml, extCloseAnchor);
			} else if (PICTURE_PROPERTY_KEYS.has(propKey)) {
				const xml = rawVal.trim() ? buildPictureTagXml(camelTag, rawVal, extChildIndent) : '';
				if (xml) {
					needsCoreNs = true;
				}
				nextExt = upsertBalancedTag(nextExt, camelTag, xml, extCloseAnchor);
			} else if (propKey === 'ChoiceParameterLinks') {
				nextExt = upsertChoiceParameterLinksXml(nextExt, rawVal, extChildIndent, extCloseAnchor);
			} else if (propKey === 'ChoiceParameters') {
				const res = upsertChoiceParametersXml(nextExt, rawVal, extChildIndent, extCloseAnchor);
				nextExt = res.xml;
				if (res.usesCore) {
					needsCoreNs = true;
				}
			} else if (propKey === 'AvailableTypes' || propKey === 'TypeRestriction') {
				nextExt = upsertAvailableTypesXml(nextExt, propKey, rawVal, extChildIndent, extCloseAnchor);
			} else if (propKey === 'MinValue' || propKey === 'MaxValue') {
				if (!rawVal.trim()) {
					nextExt = upsertBalancedTag(nextExt, camelTag, '', extCloseAnchor);
				} else {
					const mm = buildMinMaxValueXml(camelTag, rawVal, resolvedItemType, extChildIndent);
					if (mm.usesCore) {
						needsCoreNs = true;
					}
					nextExt = upsertBalancedTag(nextExt, camelTag, mm.xml, extCloseAnchor);
				}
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

		const rootTag = /^<([A-Za-z0-9:_-]+)/.exec(block)?.[1] ?? 'items';
		const closeAnchor = new RegExp(`\\r?\\n?${escapeRegExp(itemIndent)}<\\/${escapeRegExp(rootTag)}>`);

		if (propKey === 'FunctionalOptions') {
			if (extMatch) {
				const beforeExt = upsertFunctionalOptionsXml(block.slice(0, extMatch.index), rawVal, childIndent, /$/);
				block = beforeExt + block.slice(extMatch.index);
			} else {
				block = upsertFunctionalOptionsXml(block, rawVal, childIndent, closeAnchor);
			}
			continue;
		}

		if (LOCALIZED_STRING_KEYS.has(propKey)) {
			const existingLoc = findBalancedTagRange(searchRegion, camelTag);
			if (existingLoc) {
				const sub = upsertLocalizedTag(
					block.slice(existingLoc.start - (/\r?\n[ \t]*$/.exec(block.slice(0, existingLoc.start))?.[0].length ?? 0), existingLoc.end),
					camelTag,
					rawVal,
					childIndent,
					/$/
				);
				const { from } = lineAlignedRemovalBounds(block, existingLoc.start, existingLoc.end);
				block = block.slice(0, from) + sub + block.slice(existingLoc.end);
			} else if (rawVal) {
				const pos = findItemInsertionOffset(masked2, propKey);
				const xml = buildTagBlockXml(propKey, camelTag, rawVal, childIndent);
				block = block.slice(0, pos) + xml + block.slice(pos);
			}
			continue;
		}

		if (COLOR_PROPERTY_KEYS.has(propKey) || FONT_PROPERTY_KEYS.has(propKey) || PICTURE_PROPERTY_KEYS.has(propKey)) {
			const isClearing = rawVal.trim() === '';
			const existingComplex = findBalancedTagRange(searchRegion, camelTag);
			const newXml = isClearing ? '' : buildTagBlockXml(propKey, camelTag, rawVal, childIndent);
			if (!isClearing) {
				needsCoreNs = true;
			}
			if (existingComplex) {
				const { from, to } = lineAlignedRemovalBounds(block, existingComplex.start, existingComplex.end);
				block = isClearing
					? block.slice(0, from) + block.slice(to)
					: block.slice(0, from) + newXml + block.slice(existingComplex.end);
			} else if (!isClearing) {
				const pos = findItemInsertionOffset(masked2, propKey);
				block = block.slice(0, pos) + newXml + block.slice(pos);
			}
			continue;
		}

		const existingRe = DATA_PATH_PROPERTY_KEYS.has(propKey)
			? new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}\\b[^>]*>(?:\\s*[\\s\\S]*?<\\/${escapeRegExp(camelTag)}>)?`)
			: new RegExp(`\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}>[^<]*<\\/${escapeRegExp(camelTag)}>|\\r?\\n?[ \\t]*<${escapeRegExp(camelTag)}\\s*/>`);

		if (!DATA_PATH_PROPERTY_KEYS.has(propKey) && !/^[A-Za-z][A-Za-z0-9]*$/.test(propKey)) {
			unhandledEdits[propKey] = rawVal;
			continue;
		}

		const existingMatch = existingRe.exec(searchRegion);
		const isClearing = rawVal.trim() === '';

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

	let updatedXml = formXml.slice(0, node.start) + block + formXml.slice(node.end);
	if (needsCoreNs) {
		updatedXml = ensureXmlNamespace(updatedXml, 'core', 'http://g5.1c.ru/v8/dt/mcore');
	}
	return { updatedXml, itemName: currentItemName, unhandledEdits };
}
