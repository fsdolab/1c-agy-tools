/**
 * Нативный Clean-Room словарь свойств элементов управляемой формы 1C:EDT.
 *
 * Предоставляет нативный словарь доступных свойств по видам элементов формы без запуска Java/JRE.
 * Возвращает точный контракт `FormItemPropertyDictionary` (`Record<string, FormItemPropertySpecDto[]>`).
 *
 * @module edtFormPropertyDict
 */

/** Свойство вида элемента формы (контракт с `formViewerPanel.ts`). */
export interface FormItemPropertySpecDto {
	name: string;
	kind: string;
	defaultValue?: string;
	values?: string[];
	/** Свойство записано атрибутом/идентификатором узла: точечная запись его не меняет. */
	attribute?: boolean;
}

/** Словарь: вид элемента формы -> состав его свойств. */
export type FormItemPropertyDictionary = Record<string, FormItemPropertySpecDto[]>;

function prop(
	name: string,
	kind: 'string' | 'boolean' | 'number' | 'localString' | 'formattedString' | 'complex',
	defaultValue?: string,
	attribute?: boolean
): FormItemPropertySpecDto {
	const spec: FormItemPropertySpecDto = { name, kind };
	if (defaultValue !== undefined) {
		spec.defaultValue = defaultValue;
	}
	if (attribute) {
		spec.attribute = true;
	}
	return spec;
}

function enumProp(name: string, values: readonly string[], defaultValue?: string): FormItemPropertySpecDto {
	const spec: FormItemPropertySpecDto = {
		name,
		kind: 'enum',
		values: [...values],
	};
	if (defaultValue !== undefined) {
		spec.defaultValue = defaultValue;
	}
	return spec;
}

const ALIGN_H = ['Auto', 'Left', 'Center', 'Right'] as const;
const ALIGN_V = ['Auto', 'Top', 'Center', 'Bottom'] as const;
const TITLE_LOCATIONS = ['Auto', 'None', 'Left', 'Top', 'Bottom', 'Right'] as const;
const CHILD_TITLE_LOCATIONS = ['Auto', 'Left', 'Top', 'Bottom', 'Right'] as const;
const BOOL_AUTO = ['Auto', 'True', 'False'] as const;
const USE_AUTO = ['Auto', 'Use', 'DontUse'] as const;
const GROUPING = ['Horizontal', 'Vertical', 'AlwaysHorizontal', 'HorizontalIfPossible'] as const;
const GROUP_REPRESENTATION = ['None', 'WeakSeparation', 'NormalSeparation', 'StrongSeparation', 'Indention'] as const;
const PAGES_REPRESENTATION = ['None', 'TabsOnTop', 'TabsOnBottom', 'TabsOnLeftHorizontal', 'TabsOnLeftVertical', 'TabsOnRightHorizontal', 'TabsOnRightVertical', 'Swipe'] as const;
const SCROLLBAR_MODES = ['AutoUse', 'UseAlways', 'DontUse'] as const;
const IMPORTANCE_MODES = ['Normal', 'Main', 'VeryImportant', 'Important', 'Ordinary', 'Additional'] as const;
const BUTTON_REPRESENTATIONS = ['Auto', 'Picture', 'Text', 'PictureAndText'] as const;
const LOCATION_IN_CMDBAR = ['Auto', 'InCommandBar', 'InAdditionalSubmenu', 'InCommandBarAndInAdditionalSubmenu'] as const;
const REPR_IN_CTX_MENU = ['Auto', 'None', 'AdditionalInContextMenu', 'OnlyInContextMenu'] as const;
const PLACEMENT_AREA = ['Auto', 'AllActions', 'UserCmds', 'ViewStatus'] as const;
const EDIT_MODES = ['Enter', 'EnterOnInput', 'Directly'] as const;
const FIXING_IN_TABLE = ['None', 'Left', 'Right'] as const;
const FILE_DRAG_MODES = ['AsFile', 'AsFileRef'] as const;
const PICTURE_SIZE = ['AutoSize', 'Proportionally', 'Stretch', 'Tile', 'RealSize'] as const;
const VIEW_MODES = ['Auto', 'All', 'Standard', 'Compact'] as const;
const ORIENTATION = ['Horizontal', 'Vertical'] as const;
const OUTPUT_MODES = ['Auto', 'Enable', 'Disable'] as const;
const WINDOW_OPENING_MODES = ['Independent', 'LockOwnerWindow', 'LockWholeInterface'] as const;
const CMD_BAR_LOCATIONS = ['Auto', 'None', 'Top', 'Bottom'] as const;
const CHILD_ITEMS_WIDTH = ['Equal', 'LeftWidest', 'LeftNarrowest'] as const;
const ENTER_KEY_BEHAVIOR = ['ControlNavigation', 'DefaultButton'] as const;
const SCALING_MODES = ['Auto', 'Normal', 'Compact'] as const;
const ADDITION_LOCATIONS = ['Auto', 'Top', 'Bottom', 'None'] as const;
const SEARCH_ON_INPUT = ['Auto', 'Use', 'DontUse'] as const;
const SELECTION_MODES = ['SingleRow', 'MultiRow'] as const;
const ROW_SELECTION_MODES = ['Row', 'Cell'] as const;
const INITIAL_LIST_VIEW = ['Auto', 'Beginning', 'End'] as const;
const INITIAL_TREE_VIEW = ['NoExpand', 'ExpandTopLevel', 'ExpandAllLevels'] as const;
const REFRESH_REQUEST = ['None', 'PullDown', 'Auto'] as const;
const UPDATE_ON_DATA_CHANGE = ['Auto', 'DontUpdate'] as const;
const CURRENT_ROW_USE = ['Auto', 'Use', 'DontUse'] as const;
const ROW_INPUT_MODE = ['AfterCurrentRow', 'BeforeCurrentRow', 'EndOfList'] as const;
const AUTO_SHOW_MODE = ['Auto', 'Always', 'DontShow'] as const;
const CHOICE_FOLDERS_ITEMS = ['Items', 'Folders', 'FoldersAndItems'] as const;
const INCOMPLETE_CHOICE = ['OnEnter', 'OnActivate', 'OnEnterPressed'] as const;
const CHECKBOX_TYPES = ['Auto', 'Switch', 'Tumbler'] as const;
const RADIO_TYPES = ['Auto', 'Tumbler', 'RadioButtons'] as const;
const TEXT_EDIT_UPDATE = ['Auto', 'OnChange', 'DontUse'] as const;
const TIME_CHOICE_MODE = ['Auto', 'Interval15Minutes', 'Interval30Minutes', 'Interval60Minutes', 'Exact'] as const;
const HEIGHT_CONTROL = ['Auto', 'ByContent', 'InFormRows'] as const;
const TEXT_SIZE = ['Auto', 'Normal', 'Large', 'Small'] as const;
const POPUP_SHAPE = ['Auto', 'Normal', 'WithoutFrame', 'PopUp'] as const;
const APPEARANCE_MODE = ['Auto', 'CommandBar', 'ToolBar'] as const;
const DISPLAY_IMPORTANCE = ['Auto', 'VeryHigh', 'High', 'Usual', 'Low', 'VeryLow'] as const;

const COMMON_ITEM_PROPS: readonly FormItemPropertySpecDto[] = [
	prop('name', 'string', undefined, true),
	prop('id', 'number', undefined, true),
	prop('Visible', 'boolean', 'true'),
	prop('Enabled', 'boolean', 'true'),
	prop('ReadOnly', 'boolean', 'false'),
	prop('UserVisible', 'complex'),
	prop('Title', 'localString'),
	prop('ToolTip', 'localString'),
	enumProp('ToolTipRepresentation', ['Auto', 'None', 'Balloon', 'Button', 'ShowAuto', 'ShowTop', 'ShowRight', 'ShowBottom', 'ShowLeft'], 'Auto'),
	enumProp('DisplayImportance', DISPLAY_IMPORTANCE, 'Auto'),
	prop('SkipOnInput', 'boolean', 'false'),
	prop('DefaultItem', 'boolean', 'false'),
	prop('HorizontalStretch', 'string', 'Auto'),
	prop('VerticalStretch', 'string', 'Auto'),
	enumProp('GroupHorizontalAlign', ALIGN_H, 'Auto'),
	enumProp('GroupVerticalAlign', ALIGN_V, 'Auto'),
	prop('FunctionalOptions', 'complex'),
	prop('WarningOnEdit', 'localString'),
	enumProp('WarningOnEditRepresentation', ['Auto', 'Show', 'DontShow'], 'Auto'),
];

const COMMON_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('DataPath', 'string'),
	prop('TitleDataPath', 'string'),
	enumProp('TitleLocation', TITLE_LOCATIONS, 'Auto'),
	prop('TitleHeight', 'number'),
	prop('TitleTextColor', 'complex'),
	prop('TitleBackColor', 'complex'),
	prop('TitleFont', 'complex'),
	prop('FooterText', 'localString'),
	prop('FooterDataPath', 'string'),
	prop('FooterFont', 'complex'),
	prop('FooterTextColor', 'complex'),
	prop('FooterBackColor', 'complex'),
	enumProp('FooterHorizontalAlign', ALIGN_H, 'Auto'),
	prop('HeaderDataPath', 'string'),
	prop('HeaderFormat', 'localString'),
	prop('HeaderPicture', 'complex'),
	enumProp('HeaderHorizontalAlign', ALIGN_H, 'Auto'),
	enumProp('EditMode', EDIT_MODES, 'Enter'),
	enumProp('FixingInTable', FIXING_IN_TABLE, 'None'),
	prop('AutoCellHeight', 'boolean', 'false'),
	prop('CellHyperlink', 'boolean', 'false'),
	prop('ShowInHeader', 'boolean', 'true'),
	prop('ShowInFooter', 'boolean', 'true'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	prop('AutoMaxHeight', 'boolean', 'true'),
	prop('MaxWidth', 'number'),
	prop('MaxHeight', 'number'),
	prop('MinWidth', 'number'),
	prop('MinHeight', 'number'),
	prop('TextColor', 'complex'),
	prop('BackColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('Font', 'complex'),
	prop('Shortcut', 'complex'),
];

const INPUT_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	prop('MultiLine', 'boolean', 'false'),
	prop('ExtendedEdit', 'boolean', 'false'),
	prop('PasswordMode', 'boolean', 'false'),
	prop('Mask', 'string'),
	prop('Wrap', 'boolean', 'true'),
	prop('ChooseType', 'boolean', 'true'),
	prop('TypeDomainEnabled', 'boolean', 'true'),
	prop('TextEdit', 'boolean', 'true'),
	enumProp('EditTextUpdate', TEXT_EDIT_UPDATE, 'Auto'),
	prop('DropListButton', 'boolean', 'false'),
	prop('ChoiceListButton', 'boolean', 'false'),
	prop('ChoiceButton', 'boolean', 'false'),
	prop('ChoiceButtonTitle', 'localString'),
	enumProp('ChoiceButtonRepresentation', BUTTON_REPRESENTATIONS, 'Auto'),
	prop('ChoiceButtonPicture', 'complex'),
	prop('ClearButton', 'boolean', 'false'),
	prop('OpenButton', 'boolean', 'false'),
	prop('SpinButton', 'boolean', 'false'),
	prop('CreateButton', 'boolean', 'false'),
	enumProp('QuickChoice', BOOL_AUTO, 'Auto'),
	prop('ListChoiceMode', 'boolean', 'false'),
	enumProp('ChoiceFoldersAndItems', CHOICE_FOLDERS_ITEMS, 'Items'),
	prop('ChoiceForm', 'string'),
	prop('ChoiceParameters', 'complex'),
	prop('ChoiceParameterLinks', 'complex'),
	prop('ChoiceList', 'complex'),
	prop('AvailableTypes', 'complex'),
	prop('TypeRestriction', 'complex'),
	prop('TypeLink', 'complex'),
	prop('AutoMarkIncomplete', 'boolean', 'false'),
	prop('MarkIncomplete', 'boolean', 'false'),
	prop('AutoChoiceIncomplete', 'boolean', 'false'),
	enumProp('IncompleteChoiceMode', INCOMPLETE_CHOICE, 'OnEnter'),
	prop('MarkNegatives', 'boolean', 'false'),
	prop('InputHint', 'localString'),
	prop('DropListHint', 'localString'),
	prop('DropListWidth', 'number'),
	prop('ChoiceListHeight', 'number'),
	enumProp('AutoShowClearButtonMode', AUTO_SHOW_MODE, 'Auto'),
	enumProp('AutoShowOpenButtonMode', AUTO_SHOW_MODE, 'Auto'),
	enumProp('ChoiceHistoryOnInput', USE_AUTO, 'Auto'),
	prop('ShowCheckBoxesInDropList', 'boolean', 'false'),
	enumProp('HeightControlVariant', HEIGHT_CONTROL, 'Auto'),
	enumProp('TextSize', TEXT_SIZE, 'Auto'),
	enumProp('TimeChoiceMode', TIME_CHOICE_MODE, 'Auto'),
	prop('Format', 'localString'),
	prop('EditFormat', 'localString'),
	prop('MinValue', 'complex'),
	prop('MaxValue', 'complex'),
	prop('Picture', 'complex'),
	prop('AllowInputEmptyMultipleValues', 'boolean', 'true'),
	prop('AllowMultipleValuesDuplicates', 'boolean', 'false'),
	prop('ExtendedEditMultipleValues', 'boolean', 'false'),
	prop('MultipleValueDataPath', 'string'),
	prop('MultipleValuePictureDataPath', 'string'),
	prop('MultipleValuePresentDataPath', 'string'),
	prop('MultipleValuesBackColor', 'complex'),
	prop('MultipleValuesTextColor', 'complex'),
	prop('MultipleValuesFont', 'complex'),
	prop('MultipleValuesPicture', 'complex'),
];

const LABEL_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	prop('Hyperlink', 'boolean', 'false'),
	prop('Hiperlink', 'boolean', 'false'),
	prop('MarkNegatives', 'boolean', 'false'),
	prop('PasswordMode', 'boolean', 'false'),
	prop('Format', 'localString'),
	prop('Border', 'complex'),
];

const CHECKBOX_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	enumProp('CheckBoxType', CHECKBOX_TYPES, 'Auto'),
	prop('ThreeState', 'boolean', 'false'),
	prop('Border', 'complex'),
];

const RADIO_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	enumProp('RadioButtonType', RADIO_TYPES, 'Auto'),
	prop('ColumnsCount', 'number'),
	prop('EqualElementsWidth', 'boolean', 'false'),
	prop('ChoiceList', 'complex'),
	prop('Border', 'complex'),
];

const PICTURE_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	enumProp('PictureSize', PICTURE_SIZE, 'Proportionally'),
	prop('Zoomable', 'boolean', 'false'),
	prop('Hyperlink', 'boolean', 'false'),
	prop('EnableDrag', 'boolean', 'false'),
	prop('EnableStartDrag', 'boolean', 'false'),
	enumProp('FileDragMode', FILE_DRAG_MODES, 'AsFile'),
	prop('ValuesPicture', 'complex'),
	prop('NonselectedPictureText', 'localString'),
	prop('Border', 'complex'),
];

const CALENDAR_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	prop('ShowCurrentDate', 'boolean', 'true'),
	prop('CalendarNavigation', 'boolean', 'true'),
	prop('ShowMonthsPanel', 'boolean', 'false'),
	prop('WidthInMonths', 'number'),
	prop('HeightInMonths', 'number'),
	enumProp('SelectionMode', ['SingleDate', 'MultipleDates', 'Interval'], 'SingleDate'),
	prop('BeginOfRepresentationPeriod', 'string'),
	prop('EndOfRepresentationPeriod', 'string'),
	prop('Border', 'complex'),
];

const PROGRESS_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	prop('MinValue', 'number'),
	prop('MaxValue', 'number'),
	prop('ShowPercent', 'boolean', 'false'),
	enumProp('Orientation', ORIENTATION, 'Horizontal'),
	enumProp('Representation', ['Smooth', 'Broken', 'BrokenWithSteps'], 'Smooth'),
];

const TRACKBAR_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	prop('MinValue', 'number'),
	prop('MaxValue', 'number'),
	prop('Step', 'number'),
	prop('LargeStep', 'number'),
	prop('MarkingStep', 'number'),
	enumProp('Orientation', ORIENTATION, 'Horizontal'),
	enumProp('MarkingStyle', ['None', 'TopLeft', 'BottomRight', 'BothSides'], 'BottomRight'),
	enumProp('MarkingAppearance', ['Ticks', 'Values', 'TicksAndValues'], 'Ticks'),
];

const DOC_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	enumProp('Output', OUTPUT_MODES, 'Auto'),
	prop('Edit', 'boolean', 'false'),
	prop('ShowGrid', 'boolean', 'true'),
	prop('ShowHeaders', 'boolean', 'true'),
	prop('ShowGroups', 'boolean', 'true'),
	prop('Protection', 'boolean', 'false'),
	prop('Scale', 'number'),
	prop('CurrentPageNumber', 'number'),
	enumProp('ViewStatusLocation', ADDITION_LOCATIONS, 'Auto'),
	enumProp('ViewMode', VIEW_MODES, 'Auto'),
	prop('Border', 'complex'),
];

const CHART_FIELD_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_FIELD_PROPS,
	enumProp('TableLocation', ['None', 'Left', 'Right', 'Top', 'Bottom'], 'None'),
	enumProp('ValuesSelectionMode', ['Single', 'Multiple', 'None'], 'Single'),
	enumProp('IntervalsSelectionMode', ['Single', 'Multiple', 'None'], 'Single'),
	prop('ShowHorizontalLinesFlag', 'boolean', 'true'),
	prop('ShowVerticalLinesFlag', 'boolean', 'true'),
	prop('MinValue', 'complex'),
	prop('MaxValue', 'complex'),
];

const USUAL_GROUP_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	enumProp('Group', GROUPING, 'HorizontalIfPossible'),
	enumProp('Representation', GROUP_REPRESENTATION, 'WeakSeparation'),
	enumProp('ControlRepresentation', ['Auto', 'TitleHyperlink', 'Picture'], 'Auto'),
	enumProp('Behavior', ['Usual', 'Collapsible'], 'Usual'),
	prop('Collapsed', 'boolean', 'false'),
	prop('CollapsedRepresentationTitle', 'localString'),
	prop('ShowTitle', 'boolean', 'true'),
	prop('TitleDataPath', 'string'),
	enumProp('TitleLocation', TITLE_LOCATIONS, 'Top'),
	prop('TitleTextColor', 'complex'),
	prop('TitleBackColor', 'complex'),
	prop('TitleFont', 'complex'),
	prop('BackColor', 'complex'),
	prop('BackPicture', 'complex'),
	prop('HiddenStateTitleBackColor', 'complex'),
	prop('ShowLeftMargin', 'boolean', 'true'),
	prop('United', 'boolean', 'true'),
	enumProp('ThroughAlign', USE_AUTO, 'Auto'),
	enumProp('ChildrenAlign', ['Auto', 'ItemsLeftTitlesLeft', 'ItemsLeftTitlesRight', 'ItemsRightTitlesLeft', 'ItemsRightTitlesRight', 'None'], 'Auto'),
	enumProp('ChildItemsTitleLocation', CHILD_TITLE_LOCATIONS, 'Auto'),
	enumProp('ChildItemsWidth', CHILD_ITEMS_WIDTH, 'Equal'),
	enumProp('HorizontalSpacing', ['Auto', 'None', 'Half', 'Single', 'OneAndHalf', 'Double'], 'Auto'),
	enumProp('VerticalSpacing', ['Auto', 'None', 'Half', 'Single', 'OneAndHalf', 'Double'], 'Auto'),
	enumProp('HorizontalAlign', ALIGN_H, 'Left'),
	enumProp('VerticalAlign', ALIGN_V, 'Top'),
	enumProp('CurrentRowUse', CURRENT_ROW_USE, 'Auto'),
	prop('EnableContentChange', 'boolean', 'false'),
	prop('ShowAsCard', 'boolean', 'false'),
	prop('Format', 'localString'),
	prop('ScrollOnCompress', 'boolean', 'true'),
	prop('Width', 'number'),
	prop('Height', 'number'),
];

const PAGES_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	enumProp('PagesRepresentation', PAGES_REPRESENTATION, 'TabsOnTop'),
	enumProp('CurrentRowUse', CURRENT_ROW_USE, 'Auto'),
	prop('EnableContentChange', 'boolean', 'false'),
	prop('Width', 'number'),
	prop('Height', 'number'),
];

const PAGE_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	enumProp('Group', GROUPING, 'Vertical'),
	prop('ShowTitle', 'boolean', 'true'),
	prop('TitleDataPath', 'string'),
	prop('Picture', 'complex'),
	enumProp('ChildrenAlign', ['Auto', 'ItemsLeftTitlesLeft', 'ItemsLeftTitlesRight', 'ItemsRightTitlesLeft', 'ItemsRightTitlesRight', 'None'], 'Auto'),
	enumProp('ChildItemsTitleLocation', CHILD_TITLE_LOCATIONS, 'Auto'),
	enumProp('HorizontalSpacing', ['Auto', 'None', 'Half', 'Single', 'OneAndHalf', 'Double'], 'Auto'),
	enumProp('VerticalSpacing', ['Auto', 'None', 'Half', 'Single', 'OneAndHalf', 'Double'], 'Auto'),
	enumProp('HorizontalAlign', ALIGN_H, 'Left'),
	enumProp('VerticalAlign', ALIGN_V, 'Top'),
	prop('ScrollOnCompress', 'boolean', 'true'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const COLUMN_GROUP_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	enumProp('Group', ['Horizontal', 'Vertical', 'InCell'], 'Horizontal'),
	prop('ShowTitle', 'boolean', 'true'),
	prop('ShowInHeader', 'boolean', 'true'),
	prop('ShowInCard', 'boolean', 'true'),
	prop('FixInCard', 'boolean', 'false'),
	enumProp('FixingInTable', FIXING_IN_TABLE, 'None'),
	prop('ShowTitleInCard', 'boolean', 'true'),
	enumProp('HeaderHorizontalAlign', ALIGN_H, 'Left'),
	prop('HeaderDataPath', 'string'),
	prop('HeaderFormat', 'localString'),
	prop('HeaderPicture', 'complex'),
	prop('TitleBackColor', 'complex'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const BUTTON_GROUP_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('CommandSource', 'string'),
	enumProp('Representation', ['Compact', 'Usual', 'Auto'], 'Auto'),
	enumProp('PlacementArea', PLACEMENT_AREA, 'Auto'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const COMMAND_BAR_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('CommandSource', 'string'),
	enumProp('HorizontalAlign', ['Left', 'Right', 'Center'], 'Left'),
	enumProp('AppearanceMode', APPEARANCE_MODE, 'Auto'),
	prop('Autofill', 'boolean', 'false'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const AUTO_COMMAND_BAR_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('CommandSource', 'string'),
	enumProp('HorizontalAlign', ['Left', 'Right', 'Center'], 'Left'),
	prop('Autofill', 'boolean', 'true'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const POPUP_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	enumProp('Representation', BUTTON_REPRESENTATIONS, 'Auto'),
	enumProp('Shape', POPUP_SHAPE, 'Auto'),
	enumProp('ShapeRepresentation', ['Always', 'WhenActive', 'Auto'], 'Auto'),
	enumProp('Importance', IMPORTANCE_MODES, 'Normal'),
	prop('Picture', 'complex'),
	prop('BackColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const BUTTON_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('CommandName', 'string'),
	prop('Parameter', 'complex'),
	enumProp('Representation', BUTTON_REPRESENTATIONS, 'Auto'),
	prop('DefaultButton', 'boolean', 'false'),
	prop('Check', 'boolean', 'false'),
	prop('OnlyInAllActions', 'boolean', 'false'),
	enumProp('LocationInCommandBar', LOCATION_IN_CMDBAR, 'Auto'),
	enumProp('RepresentationInContextMenu', REPR_IN_CTX_MENU, 'Auto'),
	enumProp('PlacementArea', PLACEMENT_AREA, 'Auto'),
	enumProp('Shape', POPUP_SHAPE, 'Auto'),
	enumProp('ShapeRepresentation', ['Always', 'WhenActive', 'Auto'], 'Auto'),
	enumProp('ButtonImportance', IMPORTANCE_MODES, 'Normal'),
	enumProp('PictureLocation', ['Left', 'Right'], 'Left'),
	prop('Picture', 'complex'),
	prop('Shortcut', 'complex'),
	prop('TextColor', 'complex'),
	prop('BackColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('Font', 'complex'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	prop('AutoMaxHeight', 'boolean', 'true'),
	prop('MaxWidth', 'number'),
	prop('MaxHeight', 'number'),
];

const TABLE_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('DataPath', 'string'),
	enumProp('TitleLocation', TITLE_LOCATIONS, 'None'),
	enumProp('CommandBarLocation', CMD_BAR_LOCATIONS, 'Auto'),
	enumProp('SearchStringLocation', ADDITION_LOCATIONS, 'Auto'),
	enumProp('ViewStatusLocation', ADDITION_LOCATIONS, 'Auto'),
	enumProp('SearchControlLocation', ADDITION_LOCATIONS, 'Auto'),
	enumProp('Representation', ['List', 'HierarchicalList', 'Tree'], 'List'),
	prop('ChangeRowSet', 'boolean', 'true'),
	prop('ChangeRowOrder', 'boolean', 'true'),
	prop('MultipleChoice', 'boolean', 'false'),
	enumProp('SelectionMode', SELECTION_MODES, 'MultiRow'),
	enumProp('RowSelectionMode', ROW_SELECTION_MODES, 'Row'),
	enumProp('CurrentRowUse', CURRENT_ROW_USE, 'Auto'),
	enumProp('RowInputMode', ROW_INPUT_MODE, 'AfterCurrentRow'),
	enumProp('InitialListView', INITIAL_LIST_VIEW, 'Auto'),
	enumProp('InitialTreeView', INITIAL_TREE_VIEW, 'ExpandTopLevel'),
	enumProp('RefreshRequest', REFRESH_REQUEST, 'None'),
	enumProp('UpdateOnDataChange', UPDATE_ON_DATA_CHANGE, 'Auto'),
	enumProp('SearchOnInput', SEARCH_ON_INPUT, 'Auto'),
	prop('Header', 'boolean', 'true'),
	prop('Footer', 'boolean', 'false'),
	prop('HeaderHeight', 'number', '1'),
	prop('FooterHeight', 'number', '1'),
	prop('HorizontalLines', 'boolean', 'true'),
	prop('VerticalLines', 'boolean', 'true'),
	prop('UseAlternationRowColor', 'boolean', 'false'),
	prop('AutoInsertNewRow', 'boolean', 'false'),
	prop('AutoAddIncomplete', 'boolean', 'false'),
	prop('EnableStartDrag', 'boolean', 'false'),
	prop('EnableDrag', 'boolean', 'false'),
	enumProp('FileDragMode', FILE_DRAG_MODES, 'AsFile'),
	enumProp('HorizontalScrollBar', SCROLLBAR_MODES, 'AutoUse'),
	enumProp('VerticalScrollBar', SCROLLBAR_MODES, 'AutoUse'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	prop('AutoMaxHeight', 'boolean', 'true'),
	prop('AutoMaxRowsCount', 'boolean', 'true'),
	prop('MaxRowsCount', 'number'),
	prop('AutoMaxCardHeight', 'boolean', 'true'),
	prop('MaxCardHeight', 'number'),
	prop('EqualColumnsWidth', 'boolean', 'false'),
	prop('RowPictureDataPath', 'string'),
	prop('RowsPicture', 'complex'),
	prop('RowFilter', 'complex'),
	prop('TextColor', 'complex'),
	prop('BackColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('Font', 'complex'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const LABEL_DECORATION_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('TitleDataPath', 'string'),
	enumProp('HorizontalAlign', ALIGN_H, 'Left'),
	enumProp('VerticalAlign', ALIGN_V, 'Top'),
	prop('Hyperlink', 'boolean', 'false'),
	prop('TitleHeight', 'number'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	prop('AutoMaxHeight', 'boolean', 'true'),
	prop('MaxWidth', 'number'),
	prop('MaxHeight', 'number'),
	prop('TextColor', 'complex'),
	prop('BackColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('Font', 'complex'),
	prop('Border', 'complex'),
];

const PICTURE_DECORATION_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('Picture', 'complex'),
	prop('PictureColor', 'complex'),
	enumProp('PictureSize', PICTURE_SIZE, 'Proportionally'),
	prop('Hyperlink', 'boolean', 'false'),
	prop('Zoomable', 'boolean', 'false'),
	prop('EnableDrag', 'boolean', 'false'),
	prop('EnableStartDrag', 'boolean', 'false'),
	enumProp('FileDragMode', FILE_DRAG_MODES, 'AsFile'),
	prop('NonselectedPictureText', 'localString'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	prop('AutoMaxHeight', 'boolean', 'true'),
	prop('BorderColor', 'complex'),
	prop('Border', 'complex'),
];

const CONTEXT_MENU_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('Autofill', 'boolean', 'true'),
	prop('EnableContentChange', 'boolean', 'false'),
];

const ADDITION_PROPS: readonly FormItemPropertySpecDto[] = [
	...COMMON_ITEM_PROPS,
	prop('AdditionSource', 'string'),
	prop('Source', 'string'),
	prop('Width', 'number'),
	prop('MaxWidth', 'number'),
	prop('MinWidth', 'number'),
	prop('AutoMaxWidth', 'boolean', 'true'),
	enumProp('HorizontalLocation', ['Left', 'Right', 'Center'], 'Left'),
	prop('BackColor', 'complex'),
	prop('ButtonColor', 'complex'),
	prop('TextColor', 'complex'),
	prop('TitleTextColor', 'complex'),
	prop('BorderColor', 'complex'),
	prop('Font', 'complex'),
	prop('TitleFont', 'complex'),
];

const FORM_ROOT_PROPS: readonly FormItemPropertySpecDto[] = [
	prop('Title', 'localString'),
	prop('AutoTitle', 'boolean', 'true'),
	prop('ShowTitle', 'boolean', 'true'),
	prop('ShowCloseButton', 'boolean', 'true'),
	prop('Enabled', 'boolean', 'true'),
	prop('ReadOnly', 'boolean', 'false'),
	prop('Width', 'number'),
	prop('Height', 'number'),
	enumProp('WindowOpeningMode', WINDOW_OPENING_MODES, 'Independent'),
	enumProp('CommandBarLocation', CMD_BAR_LOCATIONS, 'Top'),
	enumProp('Group', GROUPING, 'Vertical'),
	enumProp('ChildItemsWidth', CHILD_ITEMS_WIDTH, 'Equal'),
	enumProp('VerticalScroll', SCROLLBAR_MODES, 'AutoUse'),
	prop('AutoSaveDataInSettings', 'string', 'DontUse'),
	prop('SaveDataInSettings', 'string', 'DontUse'),
	prop('AutoFillCheck', 'boolean', 'true'),
	prop('AllowFormCustomize', 'boolean', 'true'),
	prop('SaveWindowSettings', 'boolean', 'true'),
	prop('Customizable', 'boolean', 'true'),
	prop('AutoUrl', 'boolean', 'true'),
	enumProp('EnterKeyBehavior', ENTER_KEY_BEHAVIOR, 'ControlNavigation'),
	enumProp('ScaleVariant', SCALING_MODES, 'Auto'),
	enumProp('ScalingMode', SCALING_MODES, 'Auto'),
	enumProp('ConversationsRepresentation', ['Auto', 'Show', 'DontShow'], 'Auto'),
	prop('UseForFoldersAndItems', 'string'),
	prop('ReportResult', 'string'),
	prop('DetailsData', 'string'),
	prop('ReportFormType', 'string'),
	prop('CommandSet', 'complex'),
	prop('ExcludedCommands', 'complex'),
	prop('AutoShowClearButton', 'boolean', 'false'),
];

let cachedDict: FormItemPropertyDictionary | undefined;
let cachedLowerMap: Map<string, Map<string, FormItemPropertySpecDto>> | undefined;

function buildDictionary(): FormItemPropertyDictionary {
	return {
		Form: [...FORM_ROOT_PROPS],
		InputField: [...INPUT_FIELD_PROPS],
		LabelField: [...LABEL_FIELD_PROPS],
		CheckBoxField: [...CHECKBOX_FIELD_PROPS],
		RadioButtonField: [...RADIO_FIELD_PROPS],
		PictureField: [...PICTURE_FIELD_PROPS],
		CalendarField: [...CALENDAR_FIELD_PROPS],
		ProgressBarField: [...PROGRESS_FIELD_PROPS],
		TrackBarField: [...TRACKBAR_FIELD_PROPS],
		TextDocumentField: [...DOC_FIELD_PROPS],
		SpreadSheetDocumentField: [...DOC_FIELD_PROPS],
		SpreadsheetDocumentField: [...DOC_FIELD_PROPS],
		FormattedDocumentField: [...DOC_FIELD_PROPS],
		HTMLDocumentField: [...DOC_FIELD_PROPS],
		PDFDocumentField: [...DOC_FIELD_PROPS],
		ChartField: [...CHART_FIELD_PROPS],
		GanttChartField: [...CHART_FIELD_PROPS],
		DendrogramField: [...CHART_FIELD_PROPS],
		GeographicalSchemaField: [...DOC_FIELD_PROPS],
		GraphicalSchemaField: [...DOC_FIELD_PROPS],
		PlannerField: [...CHART_FIELD_PROPS],
		PeriodField: [...COMMON_FIELD_PROPS],
		UsualGroup: [...USUAL_GROUP_PROPS],
		Pages: [...PAGES_PROPS],
		Page: [...PAGE_PROPS],
		ColumnGroup: [...COLUMN_GROUP_PROPS],
		ButtonGroup: [...BUTTON_GROUP_PROPS],
		CommandBar: [...COMMAND_BAR_PROPS],
		AutoCommandBar: [...AUTO_COMMAND_BAR_PROPS],
		Popup: [...POPUP_PROPS],
		Button: [...BUTTON_PROPS],
		Table: [...TABLE_PROPS],
		LabelDecoration: [...LABEL_DECORATION_PROPS],
		PictureDecoration: [...PICTURE_DECORATION_PROPS],
		ExtendedTooltip: [...LABEL_DECORATION_PROPS],
		ContextMenu: [...CONTEXT_MENU_PROPS],
		SearchStringAddition: [...ADDITION_PROPS],
		ViewStatusAddition: [...ADDITION_PROPS],
		SearchControlAddition: [...ADDITION_PROPS],
	};
}

function getLowerMap(): Map<string, Map<string, FormItemPropertySpecDto>> {
	if (cachedLowerMap) {
		return cachedLowerMap;
	}
	const dict = getEdtFormItemPropertyDict();
	const map = new Map<string, Map<string, FormItemPropertySpecDto>>();
	for (const [kind, specs] of Object.entries(dict)) {
		const byName = new Map<string, FormItemPropertySpecDto>();
		for (const spec of specs) {
			byName.set(spec.name.toLowerCase(), spec);
		}
		map.set(kind, byName);
	}
	cachedLowerMap = map;
	return map;
}

/**
 * Возвращает полный нативный словарь свойств элементов управляемой формы 1C:EDT.
 */
export function getEdtFormItemPropertyDict(): FormItemPropertyDictionary {
	if (!cachedDict) {
		cachedDict = buildDictionary();
	}
	return cachedDict;
}

/**
 * Ищет спецификацию свойства по точному имени (как в палитре свойств).
 */
export function findEdtFormItemProperty(itemType: string, name: string): FormItemPropertySpecDto | undefined {
	const specs = getEdtFormItemPropertyDict()[itemType];
	if (!specs) {
		return undefined;
	}
	return specs.find((s) => s.name === name);
}

/**
 * Находит спецификацию свойства по имени тега EDT без учёта регистра (`autoMaxWidth` -> `AutoMaxWidth`).
 */
export function resolveEdtFormPropertyByEdtName(
	itemType: string,
	edtTagName: string
): FormItemPropertySpecDto | undefined {
	const lower = edtTagName.toLowerCase();
	const aliases: Record<string, string> = {
		source: itemType.endsWith('Addition') ? 'additionSource' : 'source',
		hyperlink: 'hyperlink',
		hiperlink: 'hiperlink',
		autofill: 'autofill',
		scalevariant: 'scaleVariant',
		scalingmode: 'scalingMode',
	};
	const resolvedKey = aliases[lower] ?? lower;
	const bucket = getLowerMap().get(itemType);
	if (!bucket) {
		return undefined;
	}
	return bucket.get(resolvedKey.toLowerCase()) ?? bucket.get(lower);
}

/**
 * Приводит перечислимое значение EDT к каноническому регистру палитры/конфигуратора (`auto` -> `Auto`).
 */
export function normalizeEdtFormPropertyValue(
	spec: FormItemPropertySpecDto | undefined,
	rawValue: string
): string {
	const trimmed = rawValue.trim();
	if (!trimmed || !spec?.values || spec.values.length === 0) {
		return trimmed;
	}
	const lower = trimmed.toLowerCase();
	for (const candidate of spec.values) {
		if (candidate.toLowerCase() === lower) {
			return candidate;
		}
	}
	return trimmed;
}
