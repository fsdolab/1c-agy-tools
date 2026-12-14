/**
 * Чистые DTO-типы встроенного правого инспектора свойств редактора управляемых форм.
 *
 * Вынесены отдельно без зависимостей от VS Code UI, чтобы `formViewerPanel`
 * и связанные спецификации не тянули внешнюю панель свойств.
 *
 * @module formInspectorTypes
 */

/** Вид редактора значения. */
export type PropertyControlKind =
	| 'text'
	| 'multiline'
	| 'number'
	| 'boolean'
	| 'select'
	| 'reference'
	| 'event'
	| 'type'
	| 'dataPath'
	| 'picker'
	| 'commandName'
	| 'picture'
	| 'shortcut'
	| 'color'
	| 'font'
	| 'format';

/** Одно свойство: путь в модели источника, подпись и значение. */
export interface PropertyRow {
	readonly key: string;
	readonly label: string;
	readonly kind: PropertyControlKind;
	readonly value?: string;
	readonly options?: readonly { readonly value: string; readonly label: string }[];
	/** Свойство только для чтения: источник его не записывает. */
	readonly readonly?: boolean;
	/** От значения зависит состав строк: выбор перестраивает панель, не записывая файл. */
	readonly rebuilds?: boolean;
	/** Пояснение к свойству: показывается внизу панели у выделенной строки. */
	readonly hint?: string;
	/** Состояние свойства заимствованного узла: отметка под подписью. */
	readonly state?: { readonly label: string; readonly hint: string; readonly changed: boolean };
	/** Полезная нагрузка для диалога выбора типа (`kind === 'type'`). */
	readonly typePayload?: unknown;
	/** Подпись кнопки пикера (`kind === 'picker'`, по умолчанию `...`). */
	readonly buttonLabel?: string;
	/** Показывать кнопку очистки `×` (`kind === 'picker'`). */
	readonly clearable?: boolean;
	/** Идентификатор действия пикера (`mainTable`, `dynamicListSettings`, `rolesAccess`, ...). */
	readonly pickerAction?: string;
	/** Дополнительная полезная нагрузка пикера. */
	readonly pickerPayload?: unknown;
}

/** Изменённые значения: ключ строки -> новое значение. */
export type PropertyEdits = Readonly<Record<string, string>>;

/**
 * Записывает изменения источника.
 *
 * @returns Свойства после записи; источник перечитывает их сам.
 * @throws Текст ошибки показывается в панели.
 */
export type PropertyApplyHandler = (edits: PropertyEdits) => Promise<PropertyPaletteState | undefined>;

/**
 * Переход к обработчику события (или создание нового обработчика).
 *
 * @returns Обновлённые свойства после привязки обработчика, если привязка изменилась.
 */
export type PropertyEventActionHandler = (
	eventKey: string,
	handlerName: string
) => Promise<PropertyPaletteState | undefined>;

/** Открытие диалога выбора типа из строки `kind === 'type'`. */
export type PropertyTypePickerHandler = (key: string) => Promise<PropertyPaletteState | undefined>;

/** Открытие диалога выбора пути к данным из строки `kind === 'dataPath'`. */
export type PropertyDataPathPickerHandler = (key: string, currentValue: string) => Promise<void>;

/**
 * Пересобирает свойства с наложенной правкой, не записывая файл.
 *
 * Нужен свойствам, от которых зависит состав строк: выбрали тип - под ним появились
 * его квалификаторы, как в конфигураторе.
 *
 * @returns Свойства с учётом правки или undefined, если пересобрать нечем
 */
export type PropertyPreviewHandler = (edits: PropertyEdits) => Promise<PropertyPaletteState | undefined>;

/** Группа свойств: заголовок и строки в порядке источника. */
export interface PropertyGroup {
	readonly title: string;
	readonly rows: readonly PropertyRow[];
}

/** Предупреждение / баннер в верхней части инспектора свойств. */
export interface PropertyPaletteBanner {
	readonly severity: 'error' | 'warning';
	readonly text: string;
	readonly actionLabel?: string;
	readonly actionKey?: string;
}

/** Действие в шапке инспектора свойств (например, переход к форме или макету/СКД). */
export interface PropertyPaletteHeaderAction {
	readonly id: string;
	readonly label: string;
	readonly primary?: boolean;
}

/** Обработчик нажатия кнопки действия в шапке инспектора свойств. */
export type PropertyHeaderActionHandler = (actionId: string) => void | Promise<void>;

/** Состояние инспектора: что выделено и какие у него свойства. */
export interface PropertyPaletteState {
	/** Кто выделен: имя элемента, объекта, реквизита. */
	readonly title: string;
	/** Вид выделенного: тип элемента формы, вид объекта метаданных. */
	readonly subtitle?: string;
	/** Кнопки быстрых действий в шапке инспектора. */
	readonly headerActions?: readonly PropertyPaletteHeaderAction[];
	/** Предупреждение или кнопка быстрого ремонта (например, для сломанного DynamicList). */
	readonly banner?: PropertyPaletteBanner;
	readonly groups: readonly PropertyGroup[];
	/** Что показать вместо списка, когда свойств нет: иначе панель скажет «ничего не выделено». */
	readonly emptyText?: string;
}
