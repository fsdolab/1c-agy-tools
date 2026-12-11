/**
 * Спецификация типов элементов управляемой формы 1C:EDT, допустимости контейнеров
 * и соответствия типов данных типам полей.
 * @module edtFormItemSpec
 */

export type AddFormItemKind =
	| 'UsualGroup'
	| 'UsualGroupNotVisual'
	| 'Pages'
	| 'Page'
	| 'CommandBar'
	| 'Popup'
	| 'ButtonGroup'
	| 'ColumnGroup'
	| 'Field'
	| 'InputField'
	| 'Button'
	| 'Table'
	| 'LabelDecoration'
	| 'PictureDecoration'
	| 'Addition';

export interface FormItemTypeOption {
	readonly kind: Exclude<AddFormItemKind, 'InputField'>;
	readonly label: string;
	readonly baseName: string;
	readonly xsiType: string;
	readonly defaultType: string;
	readonly isContainer: boolean;
}

export const ADDITION_TYPE_OPTIONS: readonly { readonly type: 'SearchStringAddition' | 'ViewStatusAddition' | 'SearchControlAddition'; readonly label: string }[] = [
	{ type: 'SearchStringAddition', label: 'Строка поиска' },
	{ type: 'ViewStatusAddition', label: 'Состояние просмотра' },
	{ type: 'SearchControlAddition', label: 'Управление поиском' },
];

/** Каталог типов элементов формы в точном порядке диалога 1C:EDT «Тип элемента». */
export const FORM_ITEM_TYPE_CATALOG: readonly FormItemTypeOption[] = [
	{ kind: 'UsualGroup', label: 'Группа - Обычная группа', baseName: 'Группа', xsiType: 'form:FormGroup', defaultType: 'UsualGroup', isContainer: true },
	{ kind: 'UsualGroupNotVisual', label: 'Группа - Обычная группа без отображения', baseName: 'Группа', xsiType: 'form:FormGroup', defaultType: 'UsualGroup', isContainer: true },
	{ kind: 'Pages', label: 'Группа - Страницы', baseName: 'Страницы', xsiType: 'form:FormGroup', defaultType: 'Pages', isContainer: true },
	{ kind: 'Page', label: 'Группа - Страница', baseName: 'Страница', xsiType: 'form:FormGroup', defaultType: 'Page', isContainer: true },
	{ kind: 'CommandBar', label: 'Группа - Командная панель', baseName: 'КоманднаяПанель', xsiType: 'form:FormGroup', defaultType: 'CommandBar', isContainer: true },
	{ kind: 'Popup', label: 'Группа - Подменю', baseName: 'Подменю', xsiType: 'form:FormGroup', defaultType: 'Popup', isContainer: true },
	{ kind: 'ButtonGroup', label: 'Группа - Группа кнопок', baseName: 'ГруппаКнопок', xsiType: 'form:FormGroup', defaultType: 'ButtonGroup', isContainer: true },
	{ kind: 'ColumnGroup', label: 'Группа - Группа колонок', baseName: 'ГруппаКолонок', xsiType: 'form:FormGroup', defaultType: 'ColumnGroup', isContainer: true },
	{ kind: 'Field', label: 'Поле', baseName: 'Поле', xsiType: 'form:FormField', defaultType: 'InputField', isContainer: false },
	{ kind: 'Button', label: 'Кнопка', baseName: 'Кнопка', xsiType: 'form:Button', defaultType: 'UsualButton', isContainer: false },
	{ kind: 'Table', label: 'Таблица', baseName: 'Таблица', xsiType: 'form:Table', defaultType: 'Table', isContainer: true },
	{ kind: 'LabelDecoration', label: 'Декорация - Надпись', baseName: 'Надпись', xsiType: 'form:Decoration', defaultType: 'Label', isContainer: false },
	{ kind: 'PictureDecoration', label: 'Декорация - Картинка', baseName: 'Картинка', xsiType: 'form:Decoration', defaultType: 'Picture', isContainer: false },
	{ kind: 'Addition', label: 'Дополнение элемента формы', baseName: 'Дополнение', xsiType: 'form:Addition', defaultType: 'SearchStringAddition', isContainer: false },
];

const OPTION_BY_KIND: ReadonlyMap<string, FormItemTypeOption> = new Map(
	FORM_ITEM_TYPE_CATALOG.map((item) => [item.kind, item])
);

const BASIC_ITEM_KINDS: readonly FormItemTypeOption['kind'][] = [
	'UsualGroup',
	'UsualGroupNotVisual',
	'Pages',
	'CommandBar',
	'Field',
	'Button',
	'Table',
	'LabelDecoration',
	'PictureDecoration',
	'Addition',
];

const TABLE_ITEM_KINDS: readonly FormItemTypeOption['kind'][] = ['ColumnGroup', 'Field'];

const PAGES_ITEM_KINDS: readonly FormItemTypeOption['kind'][] = ['Page'];

const COMMAND_BAR_ITEM_KINDS: readonly FormItemTypeOption['kind'][] = [
	'Popup',
	'ButtonGroup',
	'Button',
	'Addition',
];

const COMMAND_BAR_CONTAINER_TYPES = new Set([
	'CommandBar',
	'AutoCommandBar',
	'ContextMenu',
	'Popup',
	'ButtonGroup',
	'SearchControlAddition',
]);

const BASIC_CONTAINER_TYPES = new Set([
	'Form',
	'UsualGroup',
	'Page',
]);

/** Проверяет, относится ли контейнер к семейству командных панелей (`CommandBar` / `Popup` / `ButtonGroup`). */
export function isCommandBarContainer(containerType?: string): boolean {
	return Boolean(containerType && COMMAND_BAR_CONTAINER_TYPES.has(containerType));
}

/** Проверяет, является ли тип элемента контейнером, допускающим вложенные дочерние элементы. */
export function isFormItemContainerType(itemType?: string): boolean {
	if (!itemType) {
		return true;
	}
	return (
		BASIC_CONTAINER_TYPES.has(itemType) ||
		itemType === 'Pages' ||
		itemType === 'Table' ||
		itemType === 'ColumnGroup' ||
		COMMAND_BAR_CONTAINER_TYPES.has(itemType)
	);
}

/**
 * Возвращает список типов элементов формы, допустимых к созданию внутри указанного контейнера
 * в порядке каталога 1C:EDT.
 */
export function getAllowedChildItemKinds(containerType?: string): readonly FormItemTypeOption[] {
	let kinds: readonly FormItemTypeOption['kind'][];
	if (!containerType || BASIC_CONTAINER_TYPES.has(containerType)) {
		kinds = BASIC_ITEM_KINDS;
	} else if (containerType === 'Table' || containerType === 'ColumnGroup') {
		kinds = TABLE_ITEM_KINDS;
	} else if (containerType === 'Pages') {
		kinds = PAGES_ITEM_KINDS;
	} else if (COMMAND_BAR_CONTAINER_TYPES.has(containerType)) {
		kinds = COMMAND_BAR_ITEM_KINDS;
	} else {
		return [];
	}
	return kinds
		.map((k) => OPTION_BY_KIND.get(k))
		.filter((opt): opt is FormItemTypeOption => Boolean(opt));
}

/** Возвращает описание типа добавляемого элемента (`Field` для `InputField`). */
export function getFormItemTypeOption(kind: AddFormItemKind): FormItemTypeOption {
	const resolved = kind === 'InputField' ? 'Field' : kind;
	return OPTION_BY_KIND.get(resolved) ?? OPTION_BY_KIND.get('Field')!;
}

const CHILD_KIND_ALIASES: Readonly<Record<string, FormItemTypeOption['kind']>> = {
	Button: 'Button',
	CommandBarButton: 'Button',
	UsualButton: 'Button',
	'form:Button': 'Button',
	Field: 'Field',
	InputField: 'Field',
	LabelField: 'Field',
	CheckBoxField: 'Field',
	RadioButtonField: 'Field',
	PictureField: 'Field',
	CalendarField: 'Field',
	ProgressBarField: 'Field',
	TrackBarField: 'Field',
	TextDocumentField: 'Field',
	SpreadSheetDocumentField: 'Field',
	SpreadsheetDocumentField: 'Field',
	FormattedDocumentField: 'Field',
	HTMLDocumentField: 'Field',
	PDFDocumentField: 'Field',
	ChartField: 'Field',
	GanttChartField: 'Field',
	DendrogramField: 'Field',
	GraphicalSchemaField: 'Field',
	GeographicalSchemaField: 'Field',
	PlannerField: 'Field',
	PeriodField: 'Field',
	'form:FormField': 'Field',
	LabelDecoration: 'LabelDecoration',
	Label: 'LabelDecoration',
	'form:Decoration': 'LabelDecoration',
	PictureDecoration: 'PictureDecoration',
	Picture: 'PictureDecoration',
	Addition: 'Addition',
	SearchStringAddition: 'Addition',
	ViewStatusAddition: 'Addition',
	SearchControlAddition: 'Addition',
	'form:Addition': 'Addition',
	'form:Table': 'Table',
};

/** Нормализует произвольное имя вида/типа элемента формы к каноническому `AddFormItemKind`. */
export function normalizeChildItemKind(childKind: string): FormItemTypeOption['kind'] | undefined {
	const trimmed = childKind.trim();
	if (!trimmed) {
		return undefined;
	}
	if (OPTION_BY_KIND.has(trimmed)) {
		return trimmed as FormItemTypeOption['kind'];
	}
	return CHILD_KIND_ALIASES[trimmed];
}

/** Проверяет, допустимо ли размещение дочернего элемента `childKind` внутри контейнера `containerType`. */
export function canAcceptChildItemType(containerType: string | undefined, childKind: string): boolean {
	const normalizedChild = normalizeChildItemKind(childKind);
	if (!normalizedChild) {
		return false;
	}
	return getAllowedChildItemKinds(containerType).some((opt) => opt.kind === normalizedChild);
}

/** Соответствие типа поля формы (`FormField.type`) типу `xsi:type` его `<extInfo>` в EDT `Form.form`. */
export const EXT_INFO_XSI_BY_FIELD_TYPE: Readonly<Record<string, string>> = {
	InputField: 'form:InputFieldExtInfo',
	LabelField: 'form:LabelFieldExtInfo',
	CheckBoxField: 'form:CheckBoxFieldExtInfo',
	RadioButtonField: 'form:RadioButtonsFieldExtInfo',
	PictureField: 'form:ImageFieldExtInfo',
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
	GraphicalSchemaField: 'form:FlowchartFieldExtInfo',
	GeographicalSchemaField: 'form:GeographicalMapFieldExtInfo',
	PlannerField: 'form:PlannerFieldExtInfo',
	PeriodField: 'form:PeriodFieldExtInfo',
};

/**
 * Определяет тип поля формы (`ManagedFormFieldType`) по типу данных источника
 * с учётом правила отображения колонок динамического списка.
 */
export function getDefaultFieldTypeForDataType(
	types: readonly string[],
	isDynamicListColumn = false
): string {
	const normalized = types.map((t) => String(t || '').trim().replace(/^(?:cfg|v8|xs):/, '')).filter(Boolean);
	if (normalized.length !== 1) {
		return isDynamicListColumn ? 'LabelField' : 'InputField';
	}
	const single = normalized[0];
	let fieldType = 'InputField';
	switch (single) {
		case 'Boolean':
		case 'boolean':
			fieldType = 'CheckBoxField';
			break;
		case 'Picture':
			fieldType = 'PictureField';
			break;
		case 'FormattedString':
		case 'UUID':
			fieldType = 'LabelField';
			break;
		case 'SpreadsheetDocument':
			fieldType = 'SpreadSheetDocumentField';
			break;
		case 'TextDocument':
			fieldType = 'TextDocumentField';
			break;
		case 'FormattedDocument':
			fieldType = 'FormattedDocumentField';
			break;
		case 'PDFDocument':
			fieldType = 'PDFDocumentField';
			break;
		case 'Chart':
			fieldType = 'ChartField';
			break;
		case 'GanttChart':
			fieldType = 'GanttChartField';
			break;
		case 'Dendrogram':
			fieldType = 'DendrogramField';
			break;
		case 'GeographicalSchema':
			fieldType = 'GeographicalSchemaField';
			break;
		case 'GraphicalSchema':
			fieldType = 'GraphicalSchemaField';
			break;
		case 'Planner':
			fieldType = 'PlannerField';
			break;
		default:
			fieldType = 'InputField';
			break;
	}
	if (isDynamicListColumn && fieldType === 'InputField') {
		return 'LabelField';
	}
	return fieldType;
}
