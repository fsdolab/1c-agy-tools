/**
 * Каталог событий управляемой формы и её элементов (1C:EDT 2026.2, `platform_v8.3.27` + `Events_ru.properties`).
 *
 * Используется палитрой свойств и редактором формы для показа всех доступных событий,
 * их русских подписей и генерации заглушек обработчиков в `Module.bsl`.
 * @module formEventSpec
 */

export interface FormEventSpec {
	readonly name: string;
	readonly label: string;
	readonly params: readonly string[];
	readonly server?: boolean;
}

const ON_CHANGE: FormEventSpec = {
	name: 'OnChange',
	label: 'При изменении',
	params: ['Элемент'],
};

const DRAG_EVENTS: readonly FormEventSpec[] = [
	{ name: 'DragStart', label: 'Начало перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'Выполнение'] },
	{ name: 'DragCheck', label: 'Проверка перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
	{ name: 'Drag', label: 'Перетаскивание', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
	{ name: 'DragEnd', label: 'Окончание перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
];

const DOC_FIELD_EVENTS: readonly FormEventSpec[] = [
	{ name: 'BeforeWrite', label: 'Перед записью', params: ['Элемент', 'Копирование', 'Отказ'] },
	{ name: 'AfterWrite', label: 'После записи', params: ['Элемент'] },
	{ name: 'BeforePrint', label: 'Перед печатью', params: ['Элемент', 'ДиалогПечати', 'Отказ'] },
];

const EVENTS_BY_KIND: Readonly<Record<string, readonly FormEventSpec[]>> = {
	InputField: [
		ON_CHANGE,
		{ name: 'AutoComplete', label: 'Автоподбор', params: ['Элемент', 'Текст', 'ДанныеВыбора', 'ПараметрыПолученияДанных', 'Ожидание', 'СтандартнаяОбработка'] },
		{ name: 'ChoiceProcessing', label: 'Обработка выбора', params: ['Элемент', 'ВыбранноеЗначение', 'ДополнительныеДанные', 'ВыборДобавлением', 'СтандартнаяОбработка'] },
		{ name: 'Clearing', label: 'Очистка', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'CommandGenerateProcessing', label: 'Обработка формирования команд', params: ['Элемент', 'ПараметрыКоманд', 'Команды'] },
		{ name: 'Creating', label: 'Создание', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'EditTextChange', label: 'Изменение текста редактирования', params: ['Элемент', 'Текст', 'СтандартнаяОбработка'] },
		{ name: 'MultipleValueOpening', label: 'Открытие множественного значения', params: ['Элемент', 'Идентификатор', 'СтандартнаяОбработка'] },
		{ name: 'MultipleValueURLProcessing', label: 'Обработка навигационной ссылки множественного значения', params: ['Элемент', 'Идентификатор', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
		{ name: 'MultipleValuesAdd', label: 'Добавление множественных значений', params: ['Элемент', 'Значения', 'СтандартнаяОбработка'] },
		{ name: 'MultipleValuesDelete', label: 'Удаление множественных значений', params: ['Элемент', 'Идентификаторы', 'СтандартнаяОбработка'] },
		{ name: 'Opening', label: 'Открытие (редактирование)', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'StartChoice', label: 'Начало выбора', params: ['Элемент', 'ДанныеВыбора', 'ВыборДобавлением', 'СтандартнаяОбработка'] },
		{ name: 'StartListChoice', label: 'Начало выбора из списка', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'TextEditEnd', label: 'Окончание ввода текста', params: ['Элемент', 'Текст', 'ДанныеВыбора', 'ПараметрыПолученияДанных', 'СтандартнаяОбработка'] },
		{ name: 'Tuning', label: 'Регулирование', params: ['Элемент', 'Направление', 'СтандартнаяОбработка'] },
	],
	CheckBoxField: [ON_CHANGE],
	RadioButtonField: [ON_CHANGE],
	TrackBarField: [ON_CHANGE],
	ProgressBarField: [ON_CHANGE],
	LabelField: [
		ON_CHANGE,
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
	],
	PictureField: [
		ON_CHANGE,
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		...DRAG_EVENTS,
	],
	CalendarField: [
		ON_CHANGE,
		{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяДата'] },
		{ name: 'OnActivateDate', label: 'При активизации даты', params: ['Элемент'] },
		{ name: 'OnPeriodOutput', label: 'При выводе периода', params: ['Элемент', 'ОформлениеПериода'] },
		...DRAG_EVENTS,
	],
	PeriodField: [
		ON_CHANGE,
		{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяДата'] },
	],
	ChartField: [
		ON_CHANGE,
		{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ЗначениеДиаграммы', 'СтандартнаяОбработка'] },
		{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка'] },
		{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
		{ name: 'OnValueEdit', label: 'При редактировании значения', params: ['Элемент', 'ЗначениеДиаграммы', 'СостояниеРедактирования'] },
	],
	SpreadSheetDocumentField: [
		ON_CHANGE,
		{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'Область', 'СтандартнаяОбработка'] },
		{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
		{ name: 'OnChangeAreaContent', label: 'При изменении содержимого области', params: ['Элемент', 'Область', 'ДополнительныеПараметры'] },
		{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка', 'ДополнительныеПараметры'] },
		{ name: 'AdditionalDetailProcessing', label: 'Обработка дополнительной расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка', 'ДополнительныеПараметры'] },
		{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
		...DOC_FIELD_EVENTS,
		...DRAG_EVENTS,
	],
	FormattedDocumentField: [ON_CHANGE, ...DOC_FIELD_EVENTS],
	TextDocumentField: [ON_CHANGE, ...DOC_FIELD_EVENTS],
	PlannerField: [
		ON_CHANGE,
		{ name: 'BeforeCreate', label: 'Перед созданием элемента', params: ['Элемент', 'Начало', 'Конец', 'ЗначенияИзмерений', 'Текст', 'СтандартнаяОбработка'] },
		{ name: 'BeforeDelete', label: 'Перед удалением', params: ['Элемент', 'Отказ'] },
		{ name: 'BeforeCollapseDimensionItem', label: 'Перед сворачиванием элемента измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений', 'Отказ'] },
		{ name: 'BeforeExpandDimensionItem', label: 'Перед разворачиванием элемента измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений', 'Отказ'] },
		{ name: 'DimensionItemClick', label: 'Нажатие на элементе измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений'] },
		{ name: 'TimeScaleItemClick', label: 'Нажатие на элементе шкалы времени', params: ['Элемент', 'ЭлементШкалыВремени', 'Дата'] },
		{ name: 'URLClick', label: 'Нажатие на навигационной ссылке', params: ['Элемент', 'Источник', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
	],
	Table: [
		ON_CHANGE,
		{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяСтрока', 'Поле', 'СтандартнаяОбработка'] },
		{ name: 'ValueChoice', label: 'Выбор значения', params: ['Элемент', 'Значение', 'СтандартнаяОбработка'] },
		{ name: 'ChoiceProcessing', label: 'Обработка выбора', params: ['Элемент', 'ВыбранноеЗначение', 'СтандартнаяОбработка'] },
		{ name: 'BeforeAddRow', label: 'Перед началом добавления', params: ['Элемент', 'Отказ', 'Копирование', 'Родитель', 'ЭтоГруппа', 'Параметр'] },
		{ name: 'BeforeRowChange', label: 'Перед началом изменения', params: ['Элемент', 'Отказ'] },
		{ name: 'BeforeDeleteRow', label: 'Перед удалением', params: ['Элемент', 'Отказ'] },
		{ name: 'AfterDeleteRow', label: 'После удаления', params: ['Элемент'] },
		{ name: 'OnStartEdit', label: 'При начале редактирования', params: ['Элемент', 'НоваяСтрока', 'Копирование'] },
		{ name: 'BeforeEditEnd', label: 'Перед окончанием редактирования', params: ['Элемент', 'НоваяСтрока', 'ОтменаРедактирования', 'Отказ'] },
		{ name: 'OnEditEnd', label: 'При окончании редактирования', params: ['Элемент', 'НоваяСтрока', 'ОтменаРедактирования'] },
		{ name: 'OnActivateRow', label: 'При активизации строки', params: ['Элемент'] },
		{ name: 'OnActivateField', label: 'При активизации поля', params: ['Элемент'] },
		{ name: 'OnActivateCell', label: 'При активизации ячейки', params: ['Элемент'] },
		{ name: 'BeforeExpand', label: 'Перед разворачиванием', params: ['Элемент', 'Строка', 'Отказ'] },
		{ name: 'BeforeCollapse', label: 'Перед сворачиванием', params: ['Элемент', 'Строка', 'Отказ'] },
		{ name: 'OnCurrentParentChange', label: 'При смене текущего родителя', params: ['Элемент'] },
		{ name: 'NewWriteProcessing', label: 'Обработка записи нового объекта', params: ['Элемент', 'НовыйОбъект', 'Источник', 'СтандартнаяОбработка'] },
		{ name: 'RefreshRequestProcessing', label: 'Обработка запроса обновления', params: ['Элемент'] },
		...DRAG_EVENTS,
	],
	Pages: [
		{ name: 'OnCurrentPageChange', label: 'При смене страницы', params: ['Элемент', 'ТекущаяСтраница'] },
	],
	LabelDecoration: [
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
	],
	PictureDecoration: [
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		...DRAG_EVENTS,
	],
	Form: [
		{ name: 'OnCreateAtServer', label: 'При создании на сервере', params: ['Отказ', 'СтандартнаяОбработка'], server: true },
		{ name: 'OnOpen', label: 'При открытии', params: ['Отказ'] },
		{ name: 'BeforeClose', label: 'Перед закрытием', params: ['Отказ', 'ЗавершениеРаботы', 'ТекстПредупреждения', 'СтандартнаяОбработка'] },
		{ name: 'OnClose', label: 'При закрытии', params: ['ЗавершениеРаботы'] },
		{ name: 'OnReopen', label: 'При повторном открытии', params: [] },
		{ name: 'OnReadAtServer', label: 'При чтении на сервере', params: ['ТекущийОбъект'], server: true },
		{ name: 'BeforeWriteAtServer', label: 'Перед записью на сервере', params: ['Отказ', 'ТекущийОбъект', 'ПараметрыЗаписи'], server: true },
		{ name: 'OnWriteAtServer', label: 'При записи на сервере', params: ['Отказ', 'ТекущийОбъект', 'ПараметрыЗаписи'], server: true },
		{ name: 'AfterWriteAtServer', label: 'После записи на сервере', params: ['ТекущийОбъект', 'ПараметрыЗаписи'], server: true },
		{ name: 'BeforeWrite', label: 'Перед записью', params: ['Отказ', 'ПараметрыЗаписи'] },
		{ name: 'AfterWrite', label: 'После записи', params: ['ПараметрыЗаписи'] },
		{ name: 'FillCheckProcessingAtServer', label: 'Обработка проверки заполнения на сервере', params: ['Отказ', 'ПроверяемыеРеквизиты'], server: true },
		{ name: 'ChoiceProcessing', label: 'Обработка выбора', params: ['ВыбранноеЗначение', 'ИсточникВыбора'] },
		{ name: 'NotificationProcessing', label: 'Обработка оповещения', params: ['ИмяСобытия', 'Параметр', 'Источник'] },
		{ name: 'NewWriteProcessing', label: 'Обработка записи нового объекта', params: ['НовыйОбъект', 'Источник', 'СтандартнаяОбработка'] },
		{ name: 'ExternalEvent', label: 'Внешнее событие', params: ['Источник', 'Событие', 'Данные'] },
		{ name: 'ActivationProcessing', label: 'Обработка активации объекта', params: ['АктивныйОбъект', 'Источник'] },
		{ name: 'NavigationProcessing', label: 'Обработка перехода', params: ['ОбъектПерехода', 'СтандартнаяОбработка'] },
		{ name: 'URLGetProcessing', label: 'Обработка получения навигационной ссылки', params: ['Ключ', 'Представление', 'НавигационнаяСсылка', 'СтандартнаяОбработка'] },
		{ name: 'URLListGetProcessing', label: 'Обработка получения списка навигационных ссылок', params: ['СписокНавигационыхСсылок', 'КлючПоУмолчанию'] },
		{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
		{ name: 'BeforeLoadDataFromSettingsAtServer', label: 'Перед загрузкой данных из настроек на сервере', params: ['Настройки'], server: true },
		{ name: 'OnLoadDataFromSettingsAtServer', label: 'При загрузке данных из настроек на сервере', params: ['Настройки'], server: true },
		{ name: 'OnSaveDataInSettingsAtServer', label: 'При сохранении данных в настройках на сервере', params: ['Настройки'], server: true },
	],
};

const LABEL_BY_EVENT: ReadonlyMap<string, string> = new Map(
	Object.values(EVENTS_BY_KIND)
		.flat()
		.map((spec) => [spec.name, spec.label])
);

const SPEC_BY_EVENT: ReadonlyMap<string, FormEventSpec> = new Map(
	Object.values(EVENTS_BY_KIND)
		.flat()
		.map((spec) => [spec.name, spec])
);

/** Возвращает список допустимых событий для вида элемента формы. */
export function allowedEventsForItemType(itemType: string | undefined): readonly FormEventSpec[] {
	return itemType ? EVENTS_BY_KIND[itemType] ?? [] : [];
}

/** Русская подпись события по его имени в модели EDT. */
export function formEventLabel(eventName: string): string {
	return LABEL_BY_EVENT.get(eventName) ?? eventName;
}

/** Формирует имя процедуры-обработчика по стандартам 1С: `<ИмяЭлемента><Событие>`. */
export function defaultEventHandlerName(itemName: string | undefined, eventName: string): string {
	const ru = formEventLabel(eventName)
		.replace(/\([^)]*\)/g, '')
		.split(/[\s-]+/)
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join('');
	const prefix = itemName ? itemName.replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, '') : '';
	return `${prefix}${ru || eventName}`;
}

/** Генерирует шаблон процедуры обработчика события для вставки в `Module.bsl`. */
export function buildEventHandlerStub(eventName: string, handlerName: string): string {
	const spec = SPEC_BY_EVENT.get(eventName);
	const directive = spec?.server ? '&НаСервере' : '&НаКлиенте';
	const params = (spec?.params ?? ['Элемент']).join(', ');
	return [
		'',
		directive,
		`Процедура ${handlerName}(${params})`,
		`\t// TODO: обработчик события ${eventName}`,
		'КонецПроцедуры',
		'',
	].join('\n');
}
