/**
 * Каталог событий управляемой формы и её элементов (1C:EDT 2026.2, `platform_v8.3.27` + `Events_ru.properties`).
 *
 * Используется палитрой свойств и редактором формы для показа всех доступных событий,
 * их русских подписей, маршрутизации `<handlers>` vs `<extInfo><handlers>` и генерации
 * заглушек обработчиков в `Module.bsl`.
 * @module formEventSpec
 */

export interface FormEventSpec {
	readonly name: string;
	readonly label: string;
	readonly params: readonly string[];
	readonly server?: boolean;
	/** Размещение обработчика в EDT `Form.form`: непосредственно в узле элемента/формы или внутри `<extInfo>`. */
	readonly container?: 'item' | 'extInfo';
}

const ON_CHANGE: FormEventSpec = {
	name: 'OnChange',
	label: 'При изменении',
	params: ['Элемент'],
	container: 'item',
};

function asExtInfo(events: readonly FormEventSpec[]): FormEventSpec[] {
	return events.map((ev) => ({ ...ev, container: 'extInfo' as const }));
}

const DRAG_EVENTS: readonly FormEventSpec[] = [
	{ name: 'DragStart', label: 'Начало перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'Выполнение'] },
	{ name: 'DragCheck', label: 'Проверка перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
	{ name: 'Drag', label: 'Перетаскивание', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
	{ name: 'DragEnd', label: 'Окончание перетаскивания', params: ['Элемент', 'ПараметрыПеретаскивания', 'СтандартнаяОбработка'] },
];

const DOC_FIELD_EVENTS: readonly FormEventSpec[] = [
	{ name: 'BeforeWrite', label: 'Перед записью', params: ['Элемент', 'Копирование', 'Отказ'], container: 'extInfo' },
	{ name: 'AfterWrite', label: 'После записи', params: ['Элемент'], container: 'extInfo' },
	{ name: 'BeforePrint', label: 'Перед печатью', params: ['Элемент', 'ДиалогПечати', 'Отказ'], container: 'extInfo' },
];

const BASE_TABLE_EVENTS: readonly FormEventSpec[] = [
	ON_CHANGE,
	{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяСтрока', 'Поле', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'ValueChoice', label: 'Выбор значения', params: ['Элемент', 'Значение', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'ChoiceProcessing', label: 'Обработка выбора', params: ['Элемент', 'ВыбранноеЗначение', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'BeforeAddRow', label: 'Перед началом добавления', params: ['Элемент', 'Отказ', 'Копирование', 'Родитель', 'ЭтоГруппа', 'Параметр'], container: 'item' },
	{ name: 'BeforeRowChange', label: 'Перед началом изменения', params: ['Элемент', 'Отказ'], container: 'item' },
	{ name: 'BeforeDeleteRow', label: 'Перед удалением', params: ['Элемент', 'Отказ'], container: 'item' },
	{ name: 'AfterDeleteRow', label: 'После удаления', params: ['Элемент'], container: 'item' },
	{ name: 'OnStartEdit', label: 'При начале редактирования', params: ['Элемент', 'НоваяСтрока', 'Копирование'], container: 'item' },
	{ name: 'BeforeEditEnd', label: 'Перед окончанием редактирования', params: ['Элемент', 'НоваяСтрока', 'ОтменаРедактирования', 'Отказ'], container: 'item' },
	{ name: 'OnEditEnd', label: 'При окончании редактирования', params: ['Элемент', 'НоваяСтрока', 'ОтменаРедактирования'], container: 'item' },
	{ name: 'OnActivateRow', label: 'При активизации строки', params: ['Элемент'], container: 'item' },
	{ name: 'OnActivateField', label: 'При активизации поля', params: ['Элемент'], container: 'item' },
	{ name: 'OnActivateCell', label: 'При активизации ячейки', params: ['Элемент'], container: 'item' },
	{ name: 'BeforeExpand', label: 'Перед разворачиванием', params: ['Элемент', 'Строка', 'Отказ'], container: 'item' },
	{ name: 'BeforeCollapse', label: 'Перед сворачиванием', params: ['Элемент', 'Строка', 'Отказ'], container: 'item' },
	{ name: 'OnCurrentParentChange', label: 'При смене текущего родителя', params: ['Элемент'], container: 'item' },
	{ name: 'NewWriteProcessing', label: 'Обработка записи нового объекта', params: ['Элемент', 'НовыйОбъект', 'Источник', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'RefreshRequestProcessing', label: 'Обработка запроса обновления', params: ['Элемент'], container: 'item' },
	...DRAG_EVENTS.map((ev) => ({ ...ev, container: 'item' as const })),
];

const DYNAMIC_LIST_TABLE_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	{ name: 'OnGetDataAtServer', label: 'При получении данных на сервере', params: ['ИмяЭлемента', 'Настройки', 'Строки'], server: true, container: 'extInfo' },
	{ name: 'BeforeLoadUserSettingsAtServer', label: 'Перед загрузкой пользовательских настроек на сервере', params: ['Настройки', 'ИспользуютсяСтандартныеНастройки'], server: true, container: 'extInfo' },
	{ name: 'OnLoadUserSettingsAtServer', label: 'При загрузке пользовательских настроек на сервере', params: ['Настройки', 'ИспользуютсяСтандартныеНастройки'], server: true, container: 'extInfo' },
	{ name: 'OnSaveUserSettingsAtServer', label: 'При сохранении пользовательских настроек на сервере', params: ['Настройки'], server: true, container: 'extInfo' },
	{ name: 'OnUpdateUserSettingSetAtServer', label: 'При обновлении состава пользовательских настроек на сервере', params: ['СтандартнаяОбработка'], server: true, container: 'extInfo' },
	{ name: 'URLGetProcessing', label: 'Обработка получения навигационной ссылки', params: ['Ключ', 'Представление', 'НавигационнаяСсылка', 'СтандартнаяОбработка'], container: 'extInfo' },
	{ name: 'URLListGetProcessing', label: 'Обработка получения списка навигационных ссылок', params: ['СписокНавигационыхСсылок', 'КлючПоУмолчанию'], container: 'extInfo' },
];

const BASE_FORM_EVENTS: readonly FormEventSpec[] = [
	{ name: 'OnCreateAtServer', label: 'При создании на сервере', params: ['Отказ', 'СтандартнаяОбработка'], server: true, container: 'item' },
	{ name: 'OnOpen', label: 'При открытии', params: ['Отказ'], container: 'item' },
	{ name: 'BeforeClose', label: 'Перед закрытием', params: ['Отказ', 'ЗавершениеРаботы', 'ТекстПредупреждения', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'OnClose', label: 'При закрытии', params: ['ЗавершениеРаботы'], container: 'item' },
	{ name: 'OnReopen', label: 'При повторном открытии', params: [], container: 'item' },
	{ name: 'FillCheckProcessingAtServer', label: 'Обработка проверки заполнения на сервере', params: ['Отказ', 'ПроверяемыеРеквизиты'], server: true, container: 'item' },
	{ name: 'ChoiceProcessing', label: 'Обработка выбора', params: ['ВыбранноеЗначение', 'ИсточникВыбора'], container: 'item' },
	{ name: 'NotificationProcessing', label: 'Обработка оповещения', params: ['ИмяСобытия', 'Параметр', 'Источник'], container: 'item' },
	{ name: 'NewWriteProcessing', label: 'Обработка записи нового объекта', params: ['НовыйОбъект', 'Источник', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'ExternalEvent', label: 'Внешнее событие', params: ['Источник', 'Событие', 'Данные'], container: 'item' },
	{ name: 'NavigationProcessing', label: 'Обработка перехода', params: ['ОбъектПерехода', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'URLGetProcessing', label: 'Обработка получения навигационной ссылки', params: ['Ключ', 'Представление', 'НавигационнаяСсылка', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'URLListGetProcessing', label: 'Обработка получения списка навигационных ссылок', params: ['СписокНавигационыхСсылок', 'КлючПоУмолчанию'], container: 'item' },
	{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'], container: 'item' },
	{ name: 'BeforeLoadDataFromSettingsAtServer', label: 'Перед загрузкой данных из настроек на сервере', params: ['Настройки'], server: true, container: 'item' },
	{ name: 'OnLoadDataFromSettingsAtServer', label: 'При загрузке данных из настроек на сервере', params: ['Настройки'], server: true, container: 'item' },
	{ name: 'OnSaveDataInSettingsAtServer', label: 'При сохранении данных в настройках на сервере', params: ['Настройки'], server: true, container: 'item' },
];

const OBJECT_FORM_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	{ name: 'OnReadAtServer', label: 'При чтении на сервере', params: ['ТекущийОбъект'], server: true, container: 'extInfo' },
	{ name: 'BeforeWriteAtServer', label: 'Перед записью на сервере', params: ['Отказ', 'ТекущийОбъект', 'ПараметрыЗаписи'], server: true, container: 'extInfo' },
	{ name: 'OnWriteAtServer', label: 'При записи на сервере', params: ['Отказ', 'ТекущийОбъект', 'ПараметрыЗаписи'], server: true, container: 'extInfo' },
	{ name: 'AfterWriteAtServer', label: 'После записи на сервере', params: ['ТекущийОбъект', 'ПараметрыЗаписи'], server: true, container: 'extInfo' },
	{ name: 'BeforeWrite', label: 'Перед записью', params: ['Отказ', 'ПараметрыЗаписи'], container: 'extInfo' },
	{ name: 'AfterWrite', label: 'После записи', params: ['ПараметрыЗаписи'], container: 'extInfo' },
	{ name: 'ValueChoice', label: 'Выбор значения', params: ['СтандартнаяОбработка'], container: 'extInfo' },
];

const REPORT_FORM_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	{ name: 'BeforeLoadVariantAtServer', label: 'Перед загрузкой варианта на сервере', params: ['Настройки'], server: true, container: 'extInfo' },
	{ name: 'OnLoadVariantAtServer', label: 'При загрузке варианта на сервере', params: ['Настройки'], server: true, container: 'extInfo' },
	{ name: 'OnSaveVariantAtServer', label: 'При сохранении варианта на сервере', params: ['Настройки'], server: true, container: 'extInfo' },
	{ name: 'BeforeLoadUserSettingsAtServer', label: 'Перед загрузкой пользовательских настроек на сервере', params: ['Настройки', 'ИспользуютсяСтандартныеНастройки'], server: true, container: 'extInfo' },
	{ name: 'OnLoadUserSettingsAtServer', label: 'При загрузке пользовательских настроек на сервере', params: ['Настройки', 'ИспользуютсяСтандартныеНастройки'], server: true, container: 'extInfo' },
	{ name: 'OnSaveUserSettingsAtServer', label: 'При сохранении пользовательских настроек на сервере', params: ['Настройки'], server: true, container: 'extInfo' },
	{ name: 'OnUpdateUserSettingSetAtServer', label: 'При обновлении состава пользовательских настроек на сервере', params: ['СтандартнаяОбработка'], server: true, container: 'extInfo' },
];

const BUSINESS_PROCESS_FORM_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	...OBJECT_FORM_EXTINFO_EVENTS,
	{ name: 'BeforeStart', label: 'Перед стартом', params: ['Отказ'], container: 'extInfo' },
	{ name: 'ActivationProcessing', label: 'Обработка активации', params: ['СтандартнаяОбработка'], container: 'extInfo' },
];

const TASK_FORM_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	...OBJECT_FORM_EXTINFO_EVENTS,
	{ name: 'BeforeExecute', label: 'Перед выполнением', params: ['Отказ'], container: 'extInfo' },
	{ name: 'ActivationProcessing', label: 'Обработка активации', params: [], container: 'extInfo' },
];

const ALL_FORM_EXTINFO_EVENTS: readonly FormEventSpec[] = [
	...OBJECT_FORM_EXTINFO_EVENTS,
	{ name: 'BeforeStart', label: 'Перед стартом', params: ['Отказ'], container: 'extInfo' },
	{ name: 'BeforeExecute', label: 'Перед выполнением', params: ['Отказ'], container: 'extInfo' },
	{ name: 'ActivationProcessing', label: 'Обработка активации объекта', params: ['АктивныйОбъект', 'Источник'], container: 'extInfo' },
	...REPORT_FORM_EXTINFO_EVENTS,
];

const EVENTS_BY_FORM_EXTINFO: Readonly<Record<string, readonly FormEventSpec[]>> = {
	CatalogFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	DocumentFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	ObjectFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	ChartOfCharacteristicTypesFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	ChartOfAccountsFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	ChartOfCalculationTypesFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	ExchangePlanFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	BusinessProcessFormExtInfo: BUSINESS_PROCESS_FORM_EXTINFO_EVENTS,
	BusinessProcesFormExtInfo: BUSINESS_PROCESS_FORM_EXTINFO_EVENTS,
	TaskFormExtInfo: TASK_FORM_EXTINFO_EVENTS,
	ReportFormExtInfo: REPORT_FORM_EXTINFO_EVENTS,
	SettingsComposerFormExtInfo: REPORT_FORM_EXTINFO_EVENTS,
	ConstantsFormExtInfo: [
		{ name: 'OnReadAtServer', label: 'При чтении на сервере', params: [], server: true, container: 'extInfo' },
		{ name: 'BeforeWriteAtServer', label: 'Перед записью на сервере', params: ['Отказ'], server: true, container: 'extInfo' },
		{ name: 'OnWriteAtServer', label: 'При записи на сервере', params: ['Отказ'], server: true, container: 'extInfo' },
		{ name: 'AfterWriteAtServer', label: 'После записи на сервере', params: [], server: true, container: 'extInfo' },
		{ name: 'BeforeWrite', label: 'Перед записью', params: ['Отказ'], container: 'extInfo' },
		{ name: 'AfterWrite', label: 'После записи', params: [], container: 'extInfo' },
	],
	InformationRegisterRecordFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	RecordSetFormExtInfo: OBJECT_FORM_EXTINFO_EVENTS,
	DynamicListFormExtInfo: [],
	DataProcessorFormExtInfo: [],
	FormExtInfo: [],
};

const EVENTS_BY_KIND: Readonly<Record<string, readonly FormEventSpec[]>> = {
	InputField: [
		ON_CHANGE,
		...asExtInfo([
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
		]),
	],
	CheckBoxField: [ON_CHANGE],
	RadioButtonField: [ON_CHANGE],
	TrackBarField: [ON_CHANGE],
	ProgressBarField: [ON_CHANGE],
	LabelField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
			{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
		]),
	],
	PictureField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
			...DRAG_EVENTS,
		]),
	],
	CalendarField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяДата'] },
			{ name: 'OnActivateDate', label: 'При активизации даты', params: ['Элемент'] },
			{ name: 'OnPeriodOutput', label: 'При выводе периода', params: ['Элемент', 'ОформлениеПериода'] },
			...DRAG_EVENTS,
		]),
	],
	PeriodField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ВыбраннаяДата'] },
		]),
	],
	ChartField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ЗначениеДиаграммы', 'СтандартнаяОбработка'] },
			{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка'] },
			{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
			{ name: 'OnValueEdit', label: 'При редактировании значения', params: ['Элемент', 'ЗначениеДиаграммы', 'СостояниеРедактирования'] },
		]),
	],
	GanttChartField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'Значения', 'СтандартнаяОбработка', 'Дата'] },
			{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка', 'Дата'] },
			{ name: 'OnActivateValue', label: 'При активизации значения', params: ['Элемент'] },
			{ name: 'OnActivateInterval', label: 'При активизации интервала', params: ['Элемент'] },
			{ name: 'BeforeCollapse', label: 'Перед сворачиванием', params: ['Элемент', 'ИдентификаторЗначения', 'Отказ'] },
			{ name: 'BeforeExpand', label: 'Перед разворачиванием', params: ['Элемент', 'ИдентификаторЗначения', 'Отказ'] },
			{ name: 'OnIntervalEditEnd', label: 'При окончании редактирования интервала', params: ['Элемент', 'Интервал', 'ОтменаРедактирования'] },
		]),
	],
	DendrogramField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'ЗначениеДендрограммы', 'СтандартнаяОбработка'] },
			{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка'] },
		]),
	],
	GeographicalSchemaField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка'] },
			{ name: 'BeforePrint', label: 'Перед печатью', params: ['Элемент', 'ДиалогПечати', 'Отказ'] },
		]),
	],
	GraphicalSchemaField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент'] },
			{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
			...DOC_FIELD_EVENTS,
		]),
	],
	SpreadSheetDocumentField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'Область', 'СтандартнаяОбработка'] },
			{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
			{ name: 'OnChangeAreaContent', label: 'При изменении содержимого области', params: ['Элемент', 'Область', 'ДополнительныеПараметры'] },
			{ name: 'DetailProcessing', label: 'Обработка расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка', 'ДополнительныеПараметры'] },
			{ name: 'AdditionalDetailProcessing', label: 'Обработка дополнительной расшифровки', params: ['Элемент', 'Расшифровка', 'СтандартнаяОбработка', 'ДополнительныеПараметры'] },
			{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
			...DOC_FIELD_EVENTS,
			...DRAG_EVENTS,
		]),
	],
	HTMLDocumentField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'DocumentComplete', label: 'Документ сформирован', params: ['Элемент'] },
			{ name: 'OnClick', label: 'При нажатии', params: ['Элемент', 'ДанныеСобытия', 'СтандартнаяОбработка'] },
			...DOC_FIELD_EVENTS,
		]),
	],
	PDFDocumentField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'URLClick', label: 'Нажатие на навигационной ссылке', params: ['Элемент', 'НавигационнаяСсылка', 'СтандартнаяОбработка'] },
		]),
	],
	FormattedDocumentField: [ON_CHANGE, ...DOC_FIELD_EVENTS],
	TextDocumentField: [ON_CHANGE, ...DOC_FIELD_EVENTS],
	PlannerField: [
		ON_CHANGE,
		...asExtInfo([
			{ name: 'BeforeCreate', label: 'Перед созданием элемента', params: ['Элемент', 'Начало', 'Конец', 'ЗначенияИзмерений', 'Текст', 'СтандартнаяОбработка'] },
			{ name: 'BeforeDelete', label: 'Перед удалением', params: ['Элемент', 'Отказ'] },
			{ name: 'BeforeCollapseDimensionItem', label: 'Перед сворачиванием элемента измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений', 'Отказ'] },
			{ name: 'BeforeExpandDimensionItem', label: 'Перед разворачиванием элемента измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений', 'Отказ'] },
			{ name: 'BeforeStartEdit', label: 'Перед началом редактирования', params: ['Элемент', 'НовыйЭлемент', 'СтандартнаяОбработка'] },
			{ name: 'BeforeStartQuickEdit', label: 'Перед началом быстрого редактирования', params: ['Элемент', 'СтандартнаяОбработка'] },
			{ name: 'OnEditEnd', label: 'При окончании редактирования', params: ['Элемент', 'НовыйЭлемент', 'ОтменаРедактирования'] },
			{ name: 'OnActivate', label: 'При активизации', params: ['Элемент'] },
			{ name: 'Selection', label: 'Выбор', params: ['Элемент', 'СтандартнаяОбработка'] },
			{ name: 'DimensionItemClick', label: 'Нажатие на элементе измерения', params: ['Элемент', 'ЭлементИзмерения', 'ЗначенияИзмерений'] },
			{ name: 'TimeScaleItemClick', label: 'Нажатие на элементе шкалы времени', params: ['Элемент', 'ЭлементШкалыВремени', 'Дата'] },
			{ name: 'WrappedTimeScaleHeaderClick', label: 'Нажатие на перенесенном заголовке шкалы времени', params: ['Элемент', 'Дата'] },
			{ name: 'OnCurrentRepresentationPeriodChange', label: 'При смене текущего периода отображения', params: ['Элемент', 'ТекущиеПериодыОтображения', 'СтандартнаяОбработка'] },
			{ name: 'CommandGenerateProcessing', label: 'Обработка формирования команд', params: ['Элемент', 'ПараметрыКоманд', 'Команды', 'КомандаПоУмолчанию'] },
			{ name: 'PlannerActionClick', label: 'Нажатие на действие планировщика', params: ['Элемент', 'ЭлементПланировщика', 'ДействиеЭлементаПланировщика'] },
			{ name: 'InsideDragCheck', label: 'Проверка перетаскивания внутри', params: ['Элемент', 'ПараметрыПеретаскивания', 'ВариантИзмененияГраниц', 'ДействиеПеретаскивания', 'Отказ'] },
			{ name: 'BeforePrint', label: 'Перед печатью', params: ['Элемент', 'ДиалогПечати', 'Отказ'] },
			{ name: 'URLClick', label: 'Нажатие на навигационной ссылке', params: ['Элемент', 'Источник', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
			...DRAG_EVENTS,
		]),
	],
	Table: BASE_TABLE_EVENTS,
	DynamicListTable: [
		...BASE_TABLE_EVENTS,
		...DYNAMIC_LIST_TABLE_EXTINFO_EVENTS,
	],
	Pages: asExtInfo([
		{ name: 'OnCurrentPageChange', label: 'При смене страницы', params: ['Элемент', 'ТекущаяСтраница'] },
	]),
	LabelDecoration: asExtInfo([
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		{ name: 'URLProcessing', label: 'Обработка навигационной ссылки', params: ['Элемент', 'НавигационнаяСсылкаФорматированнойСтроки', 'СтандартнаяОбработка'] },
	]),
	PictureDecoration: asExtInfo([
		{ name: 'Click', label: 'Нажатие', params: ['Элемент', 'СтандартнаяОбработка'] },
		...DRAG_EVENTS,
	]),
	Form: [
		...BASE_FORM_EVENTS,
		...ALL_FORM_EXTINFO_EVENTS,
	],
};

const ITEM_TYPE_ALIASES: Readonly<Record<string, string>> = {
	SpreadsheetDocumentField: 'SpreadSheetDocumentField',
	FlowchartField: 'GraphicalSchemaField',
	GeographicalMapField: 'GeographicalSchemaField',
	Label: 'LabelDecoration',
	Picture: 'PictureDecoration',
};

function resolveItemTypeKey(itemType: string | undefined): string | undefined {
	if (!itemType) {
		return undefined;
	}
	return ITEM_TYPE_ALIASES[itemType] ?? itemType;
}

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

const FORM_EXTINFO_EVENT_NAMES: ReadonlySet<string> = new Set(
	ALL_FORM_EXTINFO_EVENTS.map((ev) => ev.name)
);

/** Возвращает список допустимых событий для вида элемента формы. */
export function allowedEventsForItemType(itemType: string | undefined): readonly FormEventSpec[] {
	const resolved = resolveItemTypeKey(itemType);
	return resolved ? EVENTS_BY_KIND[resolved] ?? [] : [];
}

/** Возвращает список событий формы с учётом типа `<extInfo>` формы (`CatalogFormExtInfo`, `ReportFormExtInfo` и др.). */
export function allowedEventsForForm(formExtInfoType?: string): readonly FormEventSpec[] {
	if (!formExtInfoType) {
		return EVENTS_BY_KIND.Form;
	}
	const clean = formExtInfoType.replace(/^form:/, '').trim();
	const extEvents = EVENTS_BY_FORM_EXTINFO[clean];
	if (!extEvents) {
		return EVENTS_BY_KIND.Form;
	}
	return [...BASE_FORM_EVENTS, ...extEvents];
}

/** Определяет, должно ли событие элемента записываться внутрь `<extInfo><handlers>` в EDT `Form.form`. */
export function isItemExtInfoEvent(itemType: string | undefined, eventName: string): boolean {
	const resolved = resolveItemTypeKey(itemType);
	if (resolved) {
		const spec = EVENTS_BY_KIND[resolved]?.find((ev) => ev.name === eventName);
		if (spec) {
			return spec.container === 'extInfo';
		}
		if (resolved === 'Table' && DYNAMIC_LIST_TABLE_EXTINFO_EVENTS.some((ev) => ev.name === eventName)) {
			return true;
		}
	}
	return false;
}

/** Определяет, относится ли корневое событие формы к `<extInfo><handlers>`. */
export function isFormExtInfoEvent(eventName: string): boolean {
	return FORM_EXTINFO_EVENT_NAMES.has(eventName);
}

/** Возвращает описание события с учётом вида элемента (если указан). */
export function getEventSpec(eventName: string, itemType?: string): FormEventSpec | undefined {
	const resolved = resolveItemTypeKey(itemType);
	if (resolved && EVENTS_BY_KIND[resolved]) {
		const found = EVENTS_BY_KIND[resolved].find((ev) => ev.name === eventName);
		if (found) {
			return found;
		}
	}
	return SPEC_BY_EVENT.get(eventName);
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
export function buildEventHandlerStub(eventName: string, handlerName: string, itemType?: string): string {
	const spec = getEventSpec(eventName, itemType);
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
