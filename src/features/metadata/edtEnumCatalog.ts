/**
 * Нативный каталог перечислимых значений свойств метаданных 1C:EDT и их русских подписей.
 *
 * Предоставляет системные перечисления 1C:EDT и их локализованные подписи нативно без запуска Java/JRE.
 *
 * @module edtEnumCatalog
 */

const COMPATIBILITY_VERSIONS: readonly string[] = [
	'VERSION_8_1_0',
	'VERSION_8_2_13',
	'VERSION_8_2_16',
	'VERSION_8_3_1',
	'VERSION_8_3_2',
	'VERSION_8_3_3',
	'VERSION_8_3_4',
	'VERSION_8_3_5',
	'VERSION_8_3_6',
	'VERSION_8_3_7',
	'VERSION_8_3_8',
	'VERSION_8_3_9',
	'VERSION_8_3_10',
	'VERSION_8_3_11',
	'VERSION_8_3_12',
	'VERSION_8_3_13',
	'VERSION_8_3_14',
	'VERSION_8_3_15',
	'VERSION_8_3_16',
	'VERSION_8_3_17',
	'VERSION_8_3_18',
	'VERSION_8_3_19',
	'VERSION_8_3_20',
	'VERSION_8_3_21',
	'VERSION_8_3_22',
	'VERSION_8_3_23',
	'VERSION_8_3_24',
	'VERSION_8_3_25',
	'VERSION_8_3_26',
	'VERSION_8_3_27',
];

const USE_DONT_USE = ['USE', 'DONT_USE'] as const;
const AUTO_USE_DONT_USE = ['AUTO', 'USE', 'DONT_USE'] as const;
const CHOICE_HISTORY = ['AUTO', 'DONT_USE'] as const;
const EDIT_TYPE = ['IN_DIALOG', 'IN_LIST', 'BOTH_WAYS'] as const;
const CHOICE_MODE = ['FROM_FORM', 'QUICK_CHOICE', 'BOTH_WAYS'] as const;
const DATA_LOCK_CONTROL_MODE = ['AUTOMATIC', 'MANAGED', 'AUTOMATIC_AND_MANAGED'] as const;
const SEARCH_STRING_MODE = ['BEGIN', 'ANY_PART'] as const;
const FULL_TEXT_SEARCH_ON_INPUT = ['USE', 'DONT_USE'] as const;
const CHOICE_DATA_GET_MODE = ['DIRECTLY', 'BACKGROUND'] as const;
const NUMBER_TYPE = ['STRING', 'NUMBER'] as const;
const ALLOWED_LENGTH = ['VARIABLE', 'FIXED'] as const;
const NUMBER_PERIODICITY = ['NONPERIODICAL', 'YEAR', 'QUARTER', 'MONTH', 'DAY'] as const;
const INDEXING = ['DONT_INDEX', 'INDEX', 'INDEX_WITH_ADDITIONAL_ORDER'] as const;
const FILL_CHECKING = ['DONT_CHECK', 'SHOW_ERROR'] as const;
const PREDEFINED_DATA_UPDATE = ['AUTO', 'AUTO_UPDATE', 'DONT_AUTO_UPDATE'] as const;
const WRITE_MODE = ['INDEPENDENT', 'RECORDER_SUBORDINATE'] as const;

const EDT_OBJECT_ENUMS: Readonly<Record<string, readonly string[]>> = {
	'configuration.defaultRunMode': ['MANAGED_APPLICATION', 'ORDINARY_APPLICATION'],
	'configuration.usePurposes': ['PERSONAL_COMPUTER', 'MOBILE_DEVICE', 'PLATFORM_APPLICATION', 'MOBILE_PLATFORM_APPLICATION'],
	'configuration.scriptVariant': ['RUSSIAN', 'ENGLISH'],
	'configuration.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'configuration.objectAutonumerationMode': ['AUTO_FREE', 'NOT_AUTO_FREE'],
	'configuration.modalityUseMode': ['USE', 'USE_WITH_WARNINGS', 'DONT_USE'],
	'configuration.synchronousPlatformExtensionAndAddInCallUseMode': ['USE', 'USE_WITH_WARNINGS', 'DONT_USE'],
	'configuration.interfaceCompatibilityMode': ['TAXI', 'TAXI_ENABLE_VERSION_8_2', 'VERSION_8_2_ENABLE_TAXI', 'VERSION_8_2'],
	'configuration.compatibilityMode': COMPATIBILITY_VERSIONS,
	'configuration.configurationExtensionCompatibilityMode': COMPATIBILITY_VERSIONS,
	'configuration.configurationExtensionPurpose': ['PATCH', 'ADD_ON', 'CUSTOMIZATION'],

	'catalog.hierarchyType': ['HIERARCHY_FOLDERS_AND_ITEMS', 'HIERARCHY_OF_ITEMS'],
	'catalog.subordinationUse': ['TO_ITEMS', 'TO_FOLDERS', 'TO_FOLDERS_AND_ITEMS'],
	'catalog.codeType': NUMBER_TYPE,
	'catalog.codeAllowedLength': ALLOWED_LENGTH,
	'catalog.codeSeries': ['WHOLE_CATALOG', 'WITHIN_SUBORDINATION', 'WITHIN_OWNER_SUBORDINATION'],
	'catalog.defaultPresentation': ['AS_DESCRIPTION', 'AS_CODE'],
	'catalog.predefinedDataUpdate': PREDEFINED_DATA_UPDATE,
	'catalog.editType': EDIT_TYPE,
	'catalog.choiceMode': CHOICE_MODE,
	'catalog.createOnInput': AUTO_USE_DONT_USE,
	'catalog.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'catalog.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'catalog.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'catalog.choiceHistoryOnInput': CHOICE_HISTORY,
	'catalog.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'catalog.fullTextSearch': USE_DONT_USE,
	'catalog.dataHistory': USE_DONT_USE,

	'document.numberType': NUMBER_TYPE,
	'document.numberAllowedLength': ALLOWED_LENGTH,
	'document.numberPeriodicity': NUMBER_PERIODICITY,
	'document.posting': ['ALLOW', 'DENY'],
	'document.realTimePosting': ['ALLOW', 'DENY'],
	'document.registerRecordsDeletion': ['AUTO_DELETE', 'AUTO_DELETE_ON_UNPOST', 'AUTO_DELETE_OFF'],
	'document.registerRecordsWritingOnPost': ['WRITE_MODIFIED', 'WRITE_SELECTED'],
	'document.sequenceFilling': ['AUTO_FILL', 'AUTO_FILL_OFF'],
	'document.createOnInput': AUTO_USE_DONT_USE,
	'document.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'document.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'document.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'document.choiceHistoryOnInput': CHOICE_HISTORY,
	'document.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'document.fullTextSearch': USE_DONT_USE,
	'document.dataHistory': USE_DONT_USE,

	'enumeration.choiceMode': CHOICE_MODE,
	'enumeration.choiceHistoryOnInput': CHOICE_HISTORY,

	'constant.fillChecking': FILL_CHECKING,
	'constant.choiceFoldersAndItems': ['ITEMS', 'FOLDERS', 'FOLDERS_AND_ITEMS'],
	'constant.quickChoice': AUTO_USE_DONT_USE,
	'constant.choiceHistoryOnInput': CHOICE_HISTORY,
	'constant.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'constant.dataHistory': USE_DONT_USE,

	'commonModule.returnValuesReuse': ['DONT_USE', 'DURING_REQUEST', 'DURING_SESSION'],

	'informationRegister.informationRegisterPeriodicity': ['NONPERIODICAL', 'SECOND', 'DAY', 'MONTH', 'QUARTER', 'YEAR', 'RECORDER_POSITION'],
	'informationRegister.writeMode': WRITE_MODE,
	'informationRegister.editType': EDIT_TYPE,
	'informationRegister.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'informationRegister.fullTextSearch': USE_DONT_USE,
	'informationRegister.dataHistory': USE_DONT_USE,
	'accumulationRegister.registerType': ['BALANCE', 'TURNOVERS'],
	'accumulationRegister.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'accumulationRegister.fullTextSearch': USE_DONT_USE,
	'accountingRegister.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'accountingRegister.fullTextSearch': USE_DONT_USE,
	'calculationRegister.periodicity': ['DAY', 'MONTH', 'QUARTER', 'YEAR'],
	'calculationRegister.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'calculationRegister.fullTextSearch': USE_DONT_USE,

	'chartOfCharacteristicTypes.codeAllowedLength': ALLOWED_LENGTH,
	'chartOfCharacteristicTypes.codeSeries': ['WHOLE_CHARACTERISTIC_KIND', 'WITHIN_SUBORDINATION'],
	'chartOfCharacteristicTypes.defaultPresentation': ['AS_DESCRIPTION', 'AS_CODE'],
	'chartOfCharacteristicTypes.predefinedDataUpdate': PREDEFINED_DATA_UPDATE,
	'chartOfCharacteristicTypes.editType': EDIT_TYPE,
	'chartOfCharacteristicTypes.choiceMode': CHOICE_MODE,
	'chartOfCharacteristicTypes.createOnInput': AUTO_USE_DONT_USE,
	'chartOfCharacteristicTypes.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'chartOfCharacteristicTypes.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'chartOfCharacteristicTypes.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'chartOfCharacteristicTypes.choiceHistoryOnInput': CHOICE_HISTORY,
	'chartOfCharacteristicTypes.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'chartOfCharacteristicTypes.fullTextSearch': USE_DONT_USE,
	'chartOfCharacteristicTypes.dataHistory': USE_DONT_USE,

	'chartOfAccounts.codeSeries': ['WHOLE_CHART_OF_ACCOUNTS'],
	'chartOfAccounts.defaultPresentation': ['AS_DESCRIPTION', 'AS_CODE'],
	'chartOfAccounts.predefinedDataUpdate': PREDEFINED_DATA_UPDATE,
	'chartOfAccounts.editType': EDIT_TYPE,
	'chartOfAccounts.choiceMode': CHOICE_MODE,
	'chartOfAccounts.createOnInput': AUTO_USE_DONT_USE,
	'chartOfAccounts.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'chartOfAccounts.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'chartOfAccounts.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'chartOfAccounts.choiceHistoryOnInput': CHOICE_HISTORY,
	'chartOfAccounts.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'chartOfAccounts.fullTextSearch': USE_DONT_USE,
	'chartOfAccounts.dataHistory': USE_DONT_USE,

	'chartOfCalculationTypes.codeType': NUMBER_TYPE,
	'chartOfCalculationTypes.codeAllowedLength': ALLOWED_LENGTH,
	'chartOfCalculationTypes.dependenceOnCalculationTypes': ['DONT_USE', 'ON_ACTION_PERIOD', 'ON_REGISTRATION_PERIOD'],
	'chartOfCalculationTypes.predefinedDataUpdate': PREDEFINED_DATA_UPDATE,
	'chartOfCalculationTypes.editType': EDIT_TYPE,
	'chartOfCalculationTypes.createOnInput': AUTO_USE_DONT_USE,
	'chartOfCalculationTypes.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'chartOfCalculationTypes.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'chartOfCalculationTypes.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'chartOfCalculationTypes.choiceHistoryOnInput': CHOICE_HISTORY,
	'chartOfCalculationTypes.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'chartOfCalculationTypes.fullTextSearch': USE_DONT_USE,
	'chartOfCalculationTypes.dataHistory': USE_DONT_USE,

	'businessProcess.numberType': NUMBER_TYPE,
	'businessProcess.numberAllowedLength': ALLOWED_LENGTH,
	'businessProcess.numberPeriodicity': NUMBER_PERIODICITY,
	'businessProcess.editType': EDIT_TYPE,
	'businessProcess.createOnInput': AUTO_USE_DONT_USE,
	'businessProcess.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'businessProcess.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'businessProcess.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'businessProcess.choiceHistoryOnInput': CHOICE_HISTORY,
	'businessProcess.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'businessProcess.fullTextSearch': USE_DONT_USE,
	'businessProcess.dataHistory': USE_DONT_USE,

	'task.numberType': NUMBER_TYPE,
	'task.numberAllowedLength': ALLOWED_LENGTH,
	'task.taskNumberAutoPrefix': ['DONT_USE', 'BUSINESS_PROCESS_NUMBER'],
	'task.defaultPresentation': ['AS_DESCRIPTION', 'AS_NUMBER'],
	'task.editType': EDIT_TYPE,
	'task.createOnInput': AUTO_USE_DONT_USE,
	'task.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'task.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'task.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'task.choiceHistoryOnInput': CHOICE_HISTORY,
	'task.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'task.fullTextSearch': USE_DONT_USE,
	'task.dataHistory': USE_DONT_USE,

	'exchangePlan.codeAllowedLength': ALLOWED_LENGTH,
	'exchangePlan.defaultPresentation': ['AS_DESCRIPTION', 'AS_CODE'],
	'exchangePlan.editType': EDIT_TYPE,
	'exchangePlan.choiceMode': CHOICE_MODE,
	'exchangePlan.createOnInput': AUTO_USE_DONT_USE,
	'exchangePlan.searchStringModeOnInputByString': SEARCH_STRING_MODE,
	'exchangePlan.fullTextSearchOnInputByString': FULL_TEXT_SEARCH_ON_INPUT,
	'exchangePlan.choiceDataGetModeOnInputByString': CHOICE_DATA_GET_MODE,
	'exchangePlan.choiceHistoryOnInput': CHOICE_HISTORY,
	'exchangePlan.dataLockControlMode': DATA_LOCK_CONTROL_MODE,
	'exchangePlan.fullTextSearch': USE_DONT_USE,
	'exchangePlan.dataHistory': USE_DONT_USE,

	'commonAttribute.autoUse': ['USE', 'DONT_USE'],
	'commonAttribute.dataSeparation': ['DONT_USE', 'SEPARATE'],
	'commonAttribute.separatedDataUse': ['INDEPENDENTLY_AND_SIMULTANEOUSLY', 'INDEPENDENTLY'],
	'commonAttribute.dataSeparationUse': ['USE', 'DONT_USE'],
	'commonAttribute.usersSeparation': ['SEPARATE', 'DONT_USE'],
	'commonAttribute.authenticationSeparation': ['SEPARATE', 'DONT_USE'],
	'commonAttribute.configurationExtensionsSeparation': ['SEPARATE', 'DONT_USE'],
	'commonAttribute.indexing': INDEXING,
	'commonAttribute.fullTextSearch': USE_DONT_USE,
	'commonAttribute.dataHistory': USE_DONT_USE,
	'commonAttribute.quickChoice': AUTO_USE_DONT_USE,
	'commonAttribute.createOnInput': AUTO_USE_DONT_USE,
	'commonAttribute.choiceHistoryOnInput': CHOICE_HISTORY,
	'commonAttribute.fillChecking': FILL_CHECKING,

	'commonCommand.representation': ['AUTO', 'PICTURE', 'TEXT', 'PICTURE_AND_TEXT'],
	'commonCommand.parameterUseMode': ['SINGLE', 'MULTIPLE'],
	'commonCommand.onMainServerUnavalableBehavior': ['AUTO', 'MAKE_DISABLE', 'DONT_CHANGE_BEHAVIOR'],
	'command.representation': ['AUTO', 'PICTURE', 'TEXT', 'PICTURE_AND_TEXT'],
	'command.parameterUseMode': ['SINGLE', 'MULTIPLE'],
	'command.onMainServerUnavalableBehavior': ['AUTO', 'MAKE_DISABLE', 'DONT_CHANGE_BEHAVIOR'],

	'documentNumerator.numberType': NUMBER_TYPE,
	'documentNumerator.numberAllowedLength': ALLOWED_LENGTH,
	'documentNumerator.numberPeriodicity': NUMBER_PERIODICITY,

	'externalDataSource.dataLockControlMode': DATA_LOCK_CONTROL_MODE,

	'attribute.fillChecking': FILL_CHECKING,
	'attribute.indexing': INDEXING,
	'attribute.fullTextSearch': USE_DONT_USE,
	'attribute.dataHistory': USE_DONT_USE,
	'attribute.use': ['FOR_ITEM', 'FOR_FOLDER', 'FOR_FOLDER_AND_ITEM'],
	'attribute.quickChoice': AUTO_USE_DONT_USE,
	'attribute.createOnInput': AUTO_USE_DONT_USE,
	'attribute.choiceHistoryOnInput': CHOICE_HISTORY,
	'dimension.fillChecking': FILL_CHECKING,
	'dimension.indexing': INDEXING,
	'dimension.fullTextSearch': USE_DONT_USE,
	'dimension.dataHistory': USE_DONT_USE,
	'resource.fillChecking': FILL_CHECKING,
	'resource.indexing': INDEXING,
	'resource.fullTextSearch': USE_DONT_USE,
	'resource.dataHistory': USE_DONT_USE,
	'form.formType': ['MANAGED', 'ORDINARY'],
	'template.templateType': [
		'SPREADSHEET_DOCUMENT',
		'BINARY_DATA',
		'ACTIVE_DOCUMENT',
		'HTML_DOCUMENT',
		'TEXT_DOCUMENT',
		'GEOGRAPHICAL_SCHEMA',
		'GRAPHICAL_SCHEMA',
		'DATA_COMPOSITION_SCHEMA',
		'DATA_COMPOSITION_APPEARANCE_TEMPLATE',
		'ADD_IN',
	],
};

const ENUM_LABELS: Readonly<Record<string, string>> = {
	USE: 'Использовать',
	DONT_USE: 'Не использовать',
	USE_WITH_WARNINGS: 'Использовать с предупреждениями',
	AUTO: 'Авто',
	AUTOMATIC: 'Автоматический',
	MANAGED: 'Управляемый',
	AUTOMATIC_AND_MANAGED: 'Автоматический и управляемый',
	ALLOW: 'Разрешить',
	DENY: 'Запретить',
	DONT_CHECK: 'Не проверять',
	SHOW_ERROR: 'Выдавать ошибку',
	ERROR: 'Ошибка',
	WARNING: 'Предупреждение',
	IGNORE: 'Игнорировать',
	MAKE_DISABLE: 'Выключать',
	DONT_CHANGE_BEHAVIOR: 'Не менять поведение',
	FOR_ITEM: 'Для элемента',
	FOR_FOLDER: 'Для группы',
	FOR_FOLDER_AND_ITEM: 'Для группы и элемента',
	DELETE_DATA: 'Удалять данные',
	TRANSFORM_VALUES: 'Преобразовывать значения',
	AS_CODE: 'В виде кода',
	AS_DESCRIPTION: 'В виде наименования',
	AS_NUMBER: 'В виде номера',
	STRING: 'Строка',
	NUMBER: 'Число',
	TEXT: 'Текст',
	PICTURE: 'Картинка',
	PICTURE_AND_TEXT: 'Картинка и текст',
	VARIABLE: 'Переменная',
	FIXED: 'Фиксированная',
	SINGLE: 'Одиночный',
	MULTIPLE: 'Множественный',
	SEPARATE: 'Разделять',
	INDEPENDENT: 'Независимый',
	INDEPENDENTLY: 'Независимо',
	INDEPENDENTLY_AND_SIMULTANEOUSLY: 'Независимо и совместно',
	RECORDER_SUBORDINATE: 'Подчинение регистратору',
	RECORDER_POSITION: 'По позиции регистратора',
	FOLDERS: 'Группы',
	ITEMS: 'Элементы',
	FOLDERS_AND_ITEMS: 'Группы и элементы',
	TO_FOLDERS: 'Группам',
	TO_ITEMS: 'Элементам',
	TO_FOLDERS_AND_ITEMS: 'Группам и элементам',
	HIERARCHY_FOLDERS_AND_ITEMS: 'Иерархия групп и элементов',
	HIERARCHY_OF_ITEMS: 'Иерархия элементов',
	WITHIN_SUBORDINATION: 'В пределах подчинения',
	WITHIN_OWNER_SUBORDINATION: 'В пределах подчинения владельцу',
	WHOLE_CATALOG: 'Во всем справочнике',
	WHOLE_CHARACTERISTIC_KIND: 'Во всём плане видов характеристик',
	WHOLE_CHART_OF_ACCOUNTS: 'Во всём плане счетов',
	IN_DIALOG: 'В диалоге',
	IN_LIST: 'В списке',
	BOTH_WAYS: 'Обоими способами',
	FROM_FORM: 'Из формы',
	QUICK_CHOICE: 'Быстрый выбор',
	DIRECTLY: 'Непосредственно',
	BEGIN: 'Начало',
	ANY_PART: 'Любая часть',
	INDEX: 'Индексировать',
	DONT_INDEX: 'Не индексировать',
	INDEX_WITH_ADDITIONAL_ORDER: 'Индексировать с дополнительным упорядочиванием',
	AUTO_UPDATE: 'Обновлять автоматически',
	DONT_AUTO_UPDATE: 'Не обновлять автоматически',
	AUTO_FILL: 'Заполнять автоматически',
	AUTO_FILL_OFF: 'Не заполнять автоматически',
	AUTO_DELETE: 'Удалять автоматически',
	AUTO_DELETE_ON_UNPOST: 'Удалять автоматически при отмене проведения',
	AUTO_DELETE_OFF: 'Не удалять автоматически',
	WRITE_MODIFIED: 'Записывать модифицированные',
	WRITE_SELECTED: 'Записывать выбранные',
	BALANCE: 'Остатки',
	TURNOVERS: 'Обороты',
	NONPERIODICAL: 'Непериодический',
	SECOND: 'В пределах секунды',
	DAY: 'В пределах дня',
	MONTH: 'В пределах месяца',
	QUARTER: 'В пределах квартала',
	YEAR: 'В пределах года',
	ON_ACTION_PERIOD: 'По периоду действия',
	ON_REGISTRATION_PERIOD: 'По периоду регистрации',
	DURING_SESSION: 'На время сеанса',
	DURING_REQUEST: 'На время вызова',
	BACKGROUND: 'Фоновым заданием',
	NATIVE: 'Собственный',
	BUSINESS_PROCESS_NUMBER: 'Номер бизнес-процесса',
	ADOPTED: 'Заимствованный',
	Ref: 'Ссылка',
	DeletionMark: 'Пометка удаления',
	Owner: 'Владелец',
	IsFolder: 'Это группа',
	Parent: 'Родитель',
	Code: 'Код',
	Description: 'Наименование',
	Predefined: 'Предопределённый',
	PredefinedDataName: 'Имя предопределённых данных',
	Posted: 'Проведён',
	Date: 'Дата',
	Number: 'Номер',
	Period: 'Период',
	Recorder: 'Регистратор',
	LineNumber: 'Номер строки',
	Active: 'Активность',
	RecordType: 'Вид движения',
	Account: 'Счёт',
	Started: 'Стартован',
	Completed: 'Завершён',
	HeadTask: 'Ведущая задача',
	Executed: 'Выполнена',
	NAVIGATION_PANEL: 'Панель навигации',
	ACTIONS_PANEL: 'Панель действий',
	FORM_NAVIGATION_PANEL: 'Панель навигации формы',
	FORM_COMMAND_BAR: 'Командная панель формы',
	ORDINARY: 'Обычная',
	MANAGED_EXT: 'Управляемая',
	SPREADSHEET_DOCUMENT: 'Табличный документ',
	BINARY_DATA: 'Двоичные данные',
	ACTIVE_DOCUMENT: 'Активный документ',
	HTML_DOCUMENT: 'HTML-документ',
	TEXT_DOCUMENT: 'Текстовый документ',
	GEOGRAPHICAL_SCHEMA: 'Географическая схема',
	GRAPHICAL_SCHEMA: 'Графическая схема',
	DATA_COMPOSITION_SCHEMA: 'Схема компоновки данных',
	DATA_COMPOSITION_APPEARANCE_TEMPLATE: 'Макет оформления компоновки данных',
	ADD_IN: 'Внешняя компонента',
	AUTO_USE: 'Использовать автоматически',
	MOVE: 'Сдвигать',
	DONT_MOVE: 'Не сдвигать',
	COLOR: 'Цвет',
	FONT: 'Шрифт',
	BORDER: 'Рамка',
	PLATFORM_APPLICATION: 'Приложение для платформы',
	MOBILE_PLATFORM_APPLICATION: 'Приложение для мобильной платформы',
	PERSONAL_COMPUTER: 'Персональный компьютер',
	MOBILE_DEVICE: 'Мобильное устройство',
	MANAGED_APPLICATION: 'Управляемое приложение',
	ORDINARY_APPLICATION: 'Обычное приложение',
	RUSSIAN: 'Русский',
	ENGLISH: 'Английский',
	AUTO_FREE: 'Освобождать автоматически',
	NOT_AUTO_FREE: 'Не освобождать автоматически',
	TAXI: 'Такси',
	TAXI_ENABLE_VERSION_8_2: 'Такси с возможностью версии 8.2',
	VERSION_8_2_ENABLE_TAXI: 'Версия 8.2 с возможностью Такси',
	VERSION_8_2: 'Версия 8.2',
	NORMAL: 'Обычный',
	WORKPLACE: 'Рабочее место',
	FULLSCREEN_WORKPLACE: 'Полноэкранное рабочее место',
	EMBEDDED_WORKPLACE: 'Встроенное рабочее место',
	KIOSK: 'Киоск',
	CUSTOMIZATION: 'Адаптация',
	ADD_ON: 'Дополнение',
	PATCH: 'Исправление',
	LIGHT: 'Светлая',
	DARK: 'Тёмная',
	OPEN_DATA_IN_TABS: 'Открывать данные в закладках',
	OPEN_DATA_IN_DIALOGS: 'Открывать данные в отдельных окнах',
	NAVIGATION_LEFT: 'Навигация слева',
	NAVIGATION_TOP: 'Навигация сверху',
};

const ENUM_LABELS_BY_PROPERTY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	'chartOfCalculationTypes.dependenceOnCalculationTypes': {
		DONT_USE: 'Не зависит',
	},
	'configuration.usePurposes': {
		PLATFORM_APPLICATION: 'Персональный компьютер',
		MOBILE_PLATFORM_APPLICATION: 'Мобильное устройство',
		PERSONAL_COMPUTER: 'Персональный компьютер',
		MOBILE_DEVICE: 'Мобильное устройство',
	},
	'formType': {
		MANAGED: 'Управляемая',
		ORDINARY: 'Обычная',
	},
	'form.formType': {
		MANAGED: 'Управляемая',
		ORDINARY: 'Обычная',
	},
};

export interface EdtEnumLabelsResult {
	readonly all: Record<string, string>;
	readonly byProperty: Record<string, Record<string, string>>;
}

const SPECIAL_CONSTANT_NAMES: Readonly<Record<string, string>> = {
	DontUse: 'DONT_USE',
	DontCheck: 'DONT_CHECK',
	DontIndex: 'DONT_INDEX',
	DontAutoUpdate: 'DONT_AUTO_UPDATE',
	DontUpdate: 'DONT_UPDATE',
	DontShow: 'DONT_SHOW',
	DontMove: 'DONT_MOVE',
	AutoFillOff: 'AUTO_FILL_OFF',
	AutoDeleteOff: 'AUTO_DELETE_OFF',
	NotAutoFree: 'NOT_AUTO_FREE',
	NonNegative: 'NONNEGATIVE',
	TaxiEnableVersion8_2: 'TAXI_ENABLE_VERSION_8_2',
	Version8_2EnableTaxi: 'VERSION_8_2_ENABLE_TAXI',
	Version8_2: 'VERSION_8_2',
	HTMLDocument: 'HTML_DOCUMENT',
};

const CONSTANT_TO_EDT_SPECIAL: Readonly<Record<string, string>> = Object.fromEntries(
	Object.entries(SPECIAL_CONSTANT_NAMES).map(([k, v]) => [v, k])
);

/**
 * Преобразует CamelCase/версионный литерал EDT (`DontUse`, `8.3.27`) в константу контракта (`DONT_USE`, `VERSION_8_3_27`).
 */
export function toConstantName(edtLiteral: string): string {
	const trimmed = edtLiteral.trim();
	if (!trimmed) {
		return '';
	}
	if (SPECIAL_CONSTANT_NAMES[trimmed]) {
		return SPECIAL_CONSTANT_NAMES[trimmed];
	}
	if (/^\d+\.\d+(?:\.\d+)?$/.test(trimmed)) {
		return `VERSION_${trimmed.replaceAll('.', '_')}`;
	}
	if (/^[A-Z0-9_]+$/.test(trimmed)) {
		return trimmed;
	}
	return trimmed
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
		.toUpperCase();
}

/**
 * Преобразует константу контракта (`DONT_USE`, `VERSION_8_3_27`) обратно в литерал EDT (`DontUse`, `8.3.27`).
 */
export function toEdtEnumLiteral(constantName: string): string {
	const trimmed = constantName.trim();
	if (!trimmed) {
		return '';
	}
	if (CONSTANT_TO_EDT_SPECIAL[trimmed]) {
		return CONSTANT_TO_EDT_SPECIAL[trimmed];
	}
	const verMatch = /^VERSION_(\d+)_(\d+)(?:_(\d+))?$/.exec(trimmed);
	if (verMatch) {
		return verMatch[3] ? `${verMatch[1]}.${verMatch[2]}.${verMatch[3]}` : `${verMatch[1]}.${verMatch[2]}`;
	}
	if (!trimmed.includes('_') && /[a-z]/.test(trimmed)) {
		return trimmed;
	}
	return trimmed
		.toLowerCase()
		.split('_')
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join('');
}

/**
 * Возвращает полный словарь допустимых значений перечислимых свойств объектов метаданных (`cf-md-object-enums`).
 */
export function getEdtObjectEnums(): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const [k, v] of Object.entries(EDT_OBJECT_ENUMS)) {
		out[k] = [...v];
	}
	return out;
}

/**
 * Возвращает словарь русских подписей значений перечислений (`cf-enum-labels`).
 */
export function getEdtEnumLabels(): EdtEnumLabelsResult {
	const byProperty: Record<string, Record<string, string>> = {};
	for (const [prop, map] of Object.entries(ENUM_LABELS_BY_PROPERTY)) {
		byProperty[prop] = { ...map };
	}
	return {
		all: { ...ENUM_LABELS },
		byProperty,
	};
}

/**
 * Возвращает русскую подпись для константы перечислимого свойства.
 */
export function getEdtEnumValueLabel(property: string | undefined, constantName: string): string {
	if (!constantName) {
		return '';
	}
	if (property && ENUM_LABELS_BY_PROPERTY[property]?.[constantName]) {
		return ENUM_LABELS_BY_PROPERTY[property][constantName];
	}
	if (ENUM_LABELS[constantName]) {
		return ENUM_LABELS[constantName];
	}
	const ver = /^VERSION_(\d+)_(\d+)(?:_(\d+))?$/.exec(constantName);
	if (ver) {
		return `Версия ${ver[1]}.${ver[2]}${ver[3] ? `.${ver[3]}` : ''}`;
	}
	return constantName;
}
