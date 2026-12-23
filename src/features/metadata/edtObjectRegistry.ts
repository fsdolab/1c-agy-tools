/**
 * Единый реестр всех 50 видов объектов метаданных 1C:EDT 2026.2,
 * 26 видов дочерних элементов, конфигурации (основной и CFE),
 * внешних отчётов/обработок, секций редактора и профилей дерева.
 *
 * Pure Node (без зависимости от `vscode`).
 * @module edtObjectRegistry
 */

import type { EdtSectionKey, MdChildSectionSpec } from './edtObjectFieldTypes';

/** Источники разделов состава для дерева метаданных и редактора состава. */
export type MetadataObjectSectionSource =
	| 'attributes'
	| 'tabularSections'
	| 'forms'
	| 'commands'
	| 'templates'
	| 'values'
	| 'columns'
	| 'accountingFlags'
	| 'extDimensionAccountingFlags'
	| 'dimensions'
	| 'resources'
	| 'recalculations'
	| 'addressingAttributes'
	| 'operations'
	| 'urlTemplates'
	| 'channels'
	| 'tables'
	| 'cubes'
	| 'functions';

export const METADATA_OBJECT_SECTION_SOURCE_ORDER: readonly MetadataObjectSectionSource[] = [
	'attributes',
	'tabularSections',
	'forms',
	'commands',
	'templates',
	'values',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'dimensions',
	'resources',
	'recalculations',
	'addressingAttributes',
	'operations',
	'urlTemplates',
	'channels',
	'tables',
	'cubes',
	'functions',
] as const;

const OBJECT_SECTION_STANDARD: readonly MetadataObjectSectionSource[] = [
	'attributes',
	'tabularSections',
	'forms',
	'commands',
	'templates',
];

const OBJECT_SECTION_REGISTER: readonly MetadataObjectSectionSource[] = [
	'dimensions',
	'resources',
	'attributes',
	'forms',
	'commands',
	'templates',
];

export const METADATA_OBJECT_SECTION_SOURCES_BY_TYPE: Readonly<Record<string, readonly MetadataObjectSectionSource[]>> = {
	Catalog: OBJECT_SECTION_STANDARD,
	Document: OBJECT_SECTION_STANDARD,
	Report: OBJECT_SECTION_STANDARD,
	DataProcessor: OBJECT_SECTION_STANDARD,
	ExternalReport: ['attributes', 'tabularSections', 'forms', 'templates'],
	ExternalDataProcessor: ['attributes', 'tabularSections', 'forms', 'templates'],
	ChartOfCharacteristicTypes: OBJECT_SECTION_STANDARD,
	ChartOfCalculationTypes: OBJECT_SECTION_STANDARD,
	BusinessProcess: OBJECT_SECTION_STANDARD,
	ExchangePlan: OBJECT_SECTION_STANDARD,
	FilterCriterion: ['forms', 'commands'],
	SettingsStorage: ['forms', 'templates'],
	WebService: ['operations'],
	HTTPService: ['urlTemplates'],
	IntegrationService: ['channels'],
	Enum: ['values', 'forms', 'commands', 'templates'],
	DocumentJournal: ['columns', 'forms', 'commands', 'templates'],
	ChartOfAccounts: [
		'attributes',
		'accountingFlags',
		'extDimensionAccountingFlags',
		'tabularSections',
		'forms',
		'commands',
		'templates',
	],
	InformationRegister: OBJECT_SECTION_REGISTER,
	AccumulationRegister: OBJECT_SECTION_REGISTER,
	AccountingRegister: OBJECT_SECTION_REGISTER,
	CalculationRegister: ['recalculations', ...OBJECT_SECTION_REGISTER],
	Task: ['addressingAttributes', ...OBJECT_SECTION_STANDARD],
	ExternalDataSource: ['tables', 'cubes', 'functions'],
};

/** Название раздела состава: используется деревом метаданных и редактором состава. */
export const METADATA_SECTION_TITLE_BY_SOURCE: Readonly<Record<MetadataObjectSectionSource, string>> = {
	attributes: 'Реквизиты',
	tabularSections: 'Табличные части',
	forms: 'Формы',
	commands: 'Команды',
	templates: 'Макеты',
	values: 'Значения',
	columns: 'Графы',
	accountingFlags: 'Признаки учёта',
	extDimensionAccountingFlags: 'Признаки учёта субконто',
	dimensions: 'Измерения',
	resources: 'Ресурсы',
	recalculations: 'Перерасчёты',
	addressingAttributes: 'Реквизиты адресации',
	operations: 'Операции',
	urlTemplates: 'Шаблоны URL',
	channels: 'Каналы',
	tables: 'Таблицы',
	cubes: 'Кубы',
	functions: 'Функции',
};

export const METADATA_OBJECT_NON_EXPANDABLE_TYPES: readonly string[] = [
	'CommonModule',
	'SessionParameter',
	'Role',
	'CommonAttribute',
	'EventSubscription',
	'ScheduledJob',
	'Bot',
	'FunctionalOption',
	'FunctionalOptionsParameter',
	'DefinedType',
	'CommonCommand',
	'CommandGroup',
	'CommonForm',
	'CommonPicture',
	'CommonTemplate',
	'XDTOPackage',
	'WebSocketClient',
	'StyleItem',
	'Style',
	'Language',
	'Constant',
	'DocumentNumerator',
	'Sequence',
	'PaletteColor',
];

/** Все 44 официальные секции редактора 1C:EDT и их русские заголовки. */
export const EDT_SECTION_TITLES_RU: Readonly<Record<EdtSectionKey, string>> = {
	Main: 'Основные',
	Data: 'Данные',
	Presentation: 'Представление',
	Hierarchy: 'Иерархия',
	Numbering: 'Нумерация',
	InputField: 'Поле ввода',
	Other: 'Прочее',
	Compatibility: 'Совместимость',
	Development: 'Разработка',
	Help: 'Справочная информация',
	Attributes: 'Реквизиты',
	TabularSections: 'Табличные части',
	CommonAttributes: 'Общие реквизиты',
	StandardAttributes: 'Стандартные реквизиты',
	Code: 'Код',
	ExtraDimensions: 'Субконто',
	AddressingAttributes: 'Реквизиты адресации',
	Recalculations: 'Перерасчеты',
	Calculation: 'Расчет',
	BaseChartsOfCalculationTypes: 'Базовые планы видов расчета',
	Registers: 'Регистры',
	Posting: 'Движения',
	BasedOn: 'Вводится на основании',
	BasisFor: 'Является основанием для',
	Commands: 'Команды',
	Forms: 'Формы',
	Templates: 'Макеты',
	Content: 'Состав',
	Owners: 'Владельцы',
	Sequences: 'Последовательности',
	Graphs: 'Графы',
	EnumValues: 'Значения',
	Characteristics: 'Характеристики',
	Predefined: 'Предопределенные данные',
	Operations: 'Операции',
	UrlTemplates: 'Пакет',
	Use: 'Использование',
	Journals: 'Журналы',
	Tables: 'Данные',
	Functions: 'Функции',
	DimensionTables: 'Таблицы измерений',
	NameInDataSource: 'Имя в источнике данных',
	Fields: 'Поля',
	IntegrationServiceChannels: 'Каналы сервиса интеграции',
};

/** Композитные типажи (traits) для декларативной сборки схем объектов. */
export type TraitId =
	| 'basicMdObject'
	| 'basicDbObject'
	| 'hierarchical'
	| 'codedNumbered'
	| 'typed'
	| 'posting'
	| 'dataHistory'
	| 'formsCommandsTemplates';

/** Дескриптор вида объекта метаданных 1C:EDT. */
export interface EdtObjectDescriptor {
	readonly kind: string;
	readonly objectType: string;
	readonly folder: string;
	readonly configTag: string;
	readonly refPrefix: string;
	readonly titleRu: string;
	readonly pluralRu: string;
	readonly bridgeKey?: string;
	readonly traits: readonly TraitId[];
	readonly sections: readonly EdtSectionKey[];
	readonly childSources: readonly MetadataObjectSectionSource[];
	readonly defaultModules: readonly string[];
	readonly hasRights?: boolean;
	readonly hasPredefined?: boolean;
	readonly hasDcs?: boolean;
	readonly hasCommandInterface?: boolean;
	readonly hasContentMatrix?: boolean;
	readonly hasStandardAttributes?: boolean;
	readonly isTopLevelConfigChild: boolean;
}

/** Дескриптор дочернего элемента объекта метаданных (26+ видов). */
export interface EdtChildDescriptor extends MdChildSectionSpec {
	readonly xmlTag: string;
	readonly titleRu: string;
	readonly parentKinds?: readonly string[];
	readonly hasUuid: boolean;
	readonly hasModules?: boolean;
	readonly hasTemplates?: boolean;
	readonly defaultFileKind?: 'form' | 'template' | 'none';
}

function obj(
	kind: string,
	objectType: string,
	folder: string,
	configTag: string,
	titleRu: string,
	pluralRu: string,
	opts: {
		refPrefix?: string;
		bridgeKey?: string;
		traits?: readonly TraitId[];
		sections?: readonly EdtSectionKey[];
		childSources?: readonly MetadataObjectSectionSource[];
		defaultModules?: readonly string[];
		hasRights?: boolean;
		hasPredefined?: boolean;
		hasDcs?: boolean;
		hasCommandInterface?: boolean;
		hasContentMatrix?: boolean;
		hasStandardAttributes?: boolean;
		isTopLevelConfigChild?: boolean;
	} = {},
): EdtObjectDescriptor {
	return {
		kind,
		objectType,
		folder,
		configTag,
		refPrefix: opts.refPrefix ?? objectType,
		titleRu,
		pluralRu,
		...(opts.bridgeKey ? { bridgeKey: opts.bridgeKey } : {}),
		traits: opts.traits ?? ['basicMdObject'],
		sections: opts.sections ?? ['Main', 'Other'],
		childSources: opts.childSources ?? (METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[objectType] ?? []),
		defaultModules: opts.defaultModules ?? [],
		hasRights: opts.hasRights,
		hasPredefined: opts.hasPredefined,
		hasDcs: opts.hasDcs,
		hasCommandInterface: opts.hasCommandInterface,
		hasContentMatrix: opts.hasContentMatrix,
		hasStandardAttributes: opts.hasStandardAttributes,
		isTopLevelConfigChild: opts.isTopLevelConfigChild ?? true,
	};
}

const DESCRIPTOR_LIST: readonly EdtObjectDescriptor[] = [
	// 1. Общие объекты и настройки
	obj('language', 'Language', 'Languages', 'languages', 'Язык', 'Языки', {
		sections: ['Main', 'Other'],
	}),
	obj('subsystem', 'Subsystem', 'Subsystems', 'subsystems', 'Подсистема', 'Подсистемы', {
		sections: ['Main', 'Content', 'Presentation', 'Help', 'Other'],
		hasCommandInterface: true,
		hasContentMatrix: true,
		hasRights: true,
	}),
	obj('styleItem', 'StyleItem', 'StyleItems', 'styleItems', 'Элемент стиля', 'Элементы стиля', {
		sections: ['Main', 'Other'],
	}),
	obj('style', 'Style', 'Styles', 'styles', 'Стиль', 'Стили', {
		sections: ['Main', 'Other'],
	}),
	obj('paletteColor', 'PaletteColor', 'PaletteColors', 'paletteColors', 'Цвет палитры', 'Цвета палитры', {
		sections: ['Main', 'Other'],
	}),
	obj('commonPicture', 'CommonPicture', 'CommonPictures', 'commonPictures', 'Общая картинка', 'Общие картинки', {
		bridgeKey: 'commonPicture',
		sections: ['Main', 'Other'],
	}),
	obj('sessionParameter', 'SessionParameter', 'SessionParameters', 'sessionParameters', 'Параметр сеанса', 'Параметры сеанса', {
		bridgeKey: 'sessionParameter',
		traits: ['basicMdObject', 'typed'],
		sections: ['Main', 'Data', 'Other'],
		hasRights: true,
	}),
	obj('role', 'Role', 'Roles', 'roles', 'Роль', 'Роли', {
		bridgeKey: 'role',
		sections: ['Main', 'Other'],
		hasRights: true,
	}),
	obj('commonTemplate', 'CommonTemplate', 'CommonTemplates', 'commonTemplates', 'Общий макет', 'Общие макеты', {
		sections: ['Main', 'Templates', 'Other'],
	}),
	obj('filterCriterion', 'FilterCriterion', 'FilterCriteria', 'filterCriteria', 'Критерий отбора', 'Критерии отбора', {
		traits: ['basicMdObject', 'typed', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Content', 'Forms', 'Commands', 'Presentation', 'Other'],
		defaultModules: ['ManagerModule.bsl'],
		hasContentMatrix: true,
		hasRights: true,
	}),
	obj('commonModule', 'CommonModule', 'CommonModules', 'commonModules', 'Общий модуль', 'Общие модули', {
		bridgeKey: 'commonModule',
		sections: ['Main', 'Use', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('commonAttribute', 'CommonAttribute', 'CommonAttributes', 'commonAttributes', 'Общий реквизит', 'Общие реквизиты', {
		bridgeKey: 'commonAttribute',
		traits: ['basicMdObject', 'typed', 'dataHistory'],
		sections: ['Main', 'Data', 'Content', 'Use', 'Other'],
		hasContentMatrix: true,
		hasRights: true,
	}),
	obj('exchangePlan', 'ExchangePlan', 'ExchangePlans', 'exchangePlans', 'План обмена', 'Планы обмена', {
		bridgeKey: 'exchangePlan',
		traits: ['basicMdObject', 'basicDbObject', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Numbering', 'Content', 'Attributes', 'TabularSections', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'BasedOn', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasContentMatrix: true,
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('xdtoPackage', 'XDTOPackage', 'XDTOPackages', 'xdtoPackages', 'XDTO-пакет', 'XDTO-пакеты', {
		sections: ['Main', 'Other'],
	}),
	obj('webService', 'WebService', 'WebServices', 'webServices', 'Web-сервис', 'Web-сервисы', {
		sections: ['Main', 'Operations', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('httpService', 'HTTPService', 'HTTPServices', 'httpServices', 'HTTP-сервис', 'HTTP-сервисы', {
		sections: ['Main', 'UrlTemplates', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('wsReference', 'WSReference', 'WSReferences', 'wsReferences', 'WS-ссылка', 'WS-ссылки', {
		sections: ['Main', 'Other'],
	}),
	obj('eventSubscription', 'EventSubscription', 'EventSubscriptions', 'eventSubscriptions', 'Подписка на событие', 'Подписки на события', {
		bridgeKey: 'eventSubscription',
		sections: ['Main', 'Other'],
	}),
	obj('scheduledJob', 'ScheduledJob', 'ScheduledJobs', 'scheduledJobs', 'Регламентное задание', 'Регламентные задания', {
		bridgeKey: 'scheduledJob',
		sections: ['Main', 'Other'],
	}),
	obj('bot', 'Bot', 'Bots', 'bots', 'Бот', 'Боты', {
		sections: ['Main', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('integrationService', 'IntegrationService', 'IntegrationServices', 'integrationServices', 'Сервис интеграции', 'Сервисы интеграции', {
		sections: ['Main', 'IntegrationServiceChannels', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('webSocketClient', 'WebSocketClient', 'WebSocketClients', 'webSocketClients', 'WebSocket-клиент', 'WebSocket-клиенты', {
		sections: ['Main', 'Other'],
		defaultModules: ['Module.bsl'],
	}),
	obj('settingsStorage', 'SettingsStorage', 'SettingsStorages', 'settingsStorages', 'Хранилище настроек', 'Хранилища настроек', {
		traits: ['basicMdObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Forms', 'Templates', 'Other'],
		defaultModules: ['ManagerModule.bsl'],
	}),
	obj('functionalOption', 'FunctionalOption', 'FunctionalOptions', 'functionalOptions', 'Функциональная опция', 'Функциональные опции', {
		sections: ['Main', 'Content', 'Other'],
		hasContentMatrix: true,
	}),
	obj('functionalOptionsParameter', 'FunctionalOptionsParameter', 'FunctionalOptionsParameters', 'functionalOptionsParameters', 'Параметр функциональных опций', 'Параметры функциональных опций', {
		sections: ['Main', 'Use', 'Other'],
		hasContentMatrix: true,
	}),
	obj('definedType', 'DefinedType', 'DefinedTypes', 'definedTypes', 'Определяемый тип', 'Определяемые типы', {
		traits: ['basicMdObject', 'typed'],
		sections: ['Main', 'Data', 'Other'],
	}),
	obj('commonCommand', 'CommonCommand', 'CommonCommands', 'commonCommands', 'Общая команда', 'Общие команды', {
		bridgeKey: 'commonCommand',
		sections: ['Main', 'Presentation', 'Help', 'Other'],
		defaultModules: ['CommandModule.bsl'],
		hasRights: true,
	}),
	obj('commandGroup', 'CommandGroup', 'CommandGroups', 'commandGroups', 'Группа команд', 'Группы команд', {
		sections: ['Main', 'Presentation', 'Other'],
	}),
	obj('commonForm', 'CommonForm', 'CommonForms', 'commonForms', 'Общая форма', 'Общие формы', {
		sections: ['Main', 'Use', 'Help', 'Other'],
		hasRights: true,
	}),
	obj('interface', 'Interface', 'Interfaces', 'interfaces', 'Интерфейс', 'Интерфейсы', {
		sections: ['Main', 'Other'],
	}),

	// 2. Константы и прикладные объекты
	obj('constant', 'Constant', 'Constants', 'constants', 'Константа', 'Константы', {
		bridgeKey: 'constant',
		traits: ['basicMdObject', 'typed', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Presentation', 'InputField', 'Forms', 'Help', 'Other'],
		defaultModules: ['ValueManagerModule.bsl', 'ManagerModule.bsl'],
		hasRights: true,
	}),
	obj('catalog', 'Catalog', 'Catalogs', 'catalogs', 'Справочник', 'Справочники', {
		bridgeKey: 'catalog',
		traits: ['basicMdObject', 'basicDbObject', 'hierarchical', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Hierarchy', 'Owners', 'Code', 'Attributes', 'TabularSections', 'StandardAttributes', 'Predefined', 'Characteristics', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasPredefined: true,
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('document', 'Document', 'Documents', 'documents', 'Документ', 'Документы', {
		bridgeKey: 'document',
		traits: ['basicMdObject', 'basicDbObject', 'codedNumbered', 'posting', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Numbering', 'Posting', 'Registers', 'Sequences', 'Journals', 'Attributes', 'TabularSections', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('documentNumerator', 'DocumentNumerator', 'DocumentNumerators', 'documentNumerators', 'Нумератор документов', 'Нумераторы документов', {
		bridgeKey: 'documentNumerator',
		traits: ['basicMdObject', 'codedNumbered'],
		sections: ['Main', 'Numbering', 'Other'],
	}),
	obj('sequence', 'Sequence', 'Sequences', 'sequences', 'Последовательность', 'Последовательности', {
		sections: ['Main', 'Data', 'Content', 'Other'],
		defaultModules: ['RecordSetModule.bsl'],
		hasContentMatrix: true,
		hasRights: true,
	}),
	obj('documentJournal', 'DocumentJournal', 'DocumentJournals', 'documentJournals', 'Журнал документов', 'Журналы документов', {
		bridgeKey: 'documentJournal',
		traits: ['basicMdObject', 'basicDbObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Graphs', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('enum', 'Enum', 'Enums', 'enums', 'Перечисление', 'Перечисления', {
		bridgeKey: 'enumeration',
		traits: ['basicMdObject', 'basicDbObject', 'formsCommandsTemplates'],
		sections: ['Main', 'EnumValues', 'StandardAttributes', 'Characteristics', 'Forms', 'Commands', 'Templates', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('report', 'Report', 'Reports', 'reports', 'Отчёт', 'Отчёты', {
		bridgeKey: 'report',
		traits: ['basicMdObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Attributes', 'TabularSections', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasDcs: true,
		hasRights: true,
	}),
	obj('dataProcessor', 'DataProcessor', 'DataProcessors', 'dataProcessors', 'Обработка', 'Обработки', {
		bridgeKey: 'report',
		traits: ['basicMdObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Attributes', 'TabularSections', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasRights: true,
	}),
	obj('chartOfCharacteristicTypes', 'ChartOfCharacteristicTypes', 'ChartsOfCharacteristicTypes', 'chartsOfCharacteristicTypes', 'План видов характеристик', 'Планы видов характеристик', {
		bridgeKey: 'chartOfCharacteristicTypes',
		traits: ['basicMdObject', 'basicDbObject', 'hierarchical', 'codedNumbered', 'typed', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Hierarchy', 'Code', 'Attributes', 'TabularSections', 'StandardAttributes', 'Predefined', 'Characteristics', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasPredefined: true,
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('chartOfAccounts', 'ChartOfAccounts', 'ChartsOfAccounts', 'chartsOfAccounts', 'План счетов', 'Планы счетов', {
		bridgeKey: 'chartOfAccounts',
		traits: ['basicMdObject', 'basicDbObject', 'hierarchical', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'ExtraDimensions', 'Code', 'Attributes', 'TabularSections', 'StandardAttributes', 'Predefined', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasPredefined: true,
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('chartOfCalculationTypes', 'ChartOfCalculationTypes', 'ChartsOfCalculationTypes', 'chartsOfCalculationTypes', 'План видов расчёта', 'Планы видов расчёта', {
		bridgeKey: 'chartOfCalculationTypes',
		traits: ['basicMdObject', 'basicDbObject', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Calculation', 'BaseChartsOfCalculationTypes', 'Code', 'Attributes', 'TabularSections', 'StandardAttributes', 'Predefined', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasPredefined: true,
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('informationRegister', 'InformationRegister', 'InformationRegisters', 'informationRegisters', 'Регистр сведений', 'Регистры сведений', {
		bridgeKey: 'register',
		traits: ['basicMdObject', 'basicDbObject', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('accumulationRegister', 'AccumulationRegister', 'AccumulationRegisters', 'accumulationRegisters', 'Регистр накопления', 'Регистры накопления', {
		bridgeKey: 'register',
		traits: ['basicMdObject', 'basicDbObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('accountingRegister', 'AccountingRegister', 'AccountingRegisters', 'accountingRegisters', 'Регистр бухгалтерии', 'Регистры бухгалтерии', {
		traits: ['basicMdObject', 'basicDbObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('calculationRegister', 'CalculationRegister', 'CalculationRegisters', 'calculationRegisters', 'Регистр расчёта', 'Регистры расчёта', {
		traits: ['basicMdObject', 'basicDbObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Calculation', 'Recalculations', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'Presentation', 'Help', 'Other'],
		defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('businessProcess', 'BusinessProcess', 'BusinessProcesses', 'businessProcesses', 'Бизнес-процесс', 'Бизнес-процессы', {
		bridgeKey: 'businessProcess',
		traits: ['basicMdObject', 'basicDbObject', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Numbering', 'Attributes', 'TabularSections', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('task', 'Task', 'Tasks', 'tasks', 'Задача', 'Задачи', {
		bridgeKey: 'task',
		traits: ['basicMdObject', 'basicDbObject', 'codedNumbered', 'dataHistory', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Numbering', 'AddressingAttributes', 'Attributes', 'TabularSections', 'StandardAttributes', 'Forms', 'Commands', 'Templates', 'BasedOn', 'BasisFor', 'Presentation', 'InputField', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'],
		hasStandardAttributes: true,
		hasRights: true,
	}),
	obj('externalDataSource', 'ExternalDataSource', 'ExternalDataSources', 'externalDataSources', 'Внешний источник данных', 'Внешние источники данных', {
		bridgeKey: 'externalDataSource',
		sections: ['Main', 'Tables', 'Functions', 'DimensionTables', 'Other'],
		hasRights: true,
	}),

	// 3. Корневой объект и внешние артефакты
	obj('configuration', 'Configuration', 'Configuration', '', 'Конфигурация', 'Конфигурации', {
		sections: ['Main', 'Presentation', 'Development', 'Compatibility', 'Use', 'Help', 'Other'],
		defaultModules: ['ManagedApplicationModule.bsl', 'OrdinaryApplicationModule.bsl', 'SessionModule.bsl', 'ExternalConnectionModule.bsl'],
		isTopLevelConfigChild: false,
	}),
	obj('externalReport', 'ExternalReport', 'ExternalReports', '', 'Внешний отчёт', 'Внешние отчёты', {
		traits: ['basicMdObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Attributes', 'TabularSections', 'Forms', 'Commands', 'Templates', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl'],
		hasDcs: true,
		isTopLevelConfigChild: false,
	}),
	obj('externalDataProcessor', 'ExternalDataProcessor', 'ExternalDataProcessors', '', 'Внешняя обработка', 'Внешние обработки', {
		traits: ['basicMdObject', 'formsCommandsTemplates'],
		sections: ['Main', 'Data', 'Attributes', 'TabularSections', 'Forms', 'Commands', 'Templates', 'Help', 'Other'],
		defaultModules: ['ObjectModule.bsl'],
		isTopLevelConfigChild: false,
	}),
];

/** Все 52 дескриптора объектов метаданных, индексированные по `kind`. */
export const EDT_OBJECT_DESCRIPTORS: Readonly<Record<string, EdtObjectDescriptor>> = Object.fromEntries(
	DESCRIPTOR_LIST.map((d) => [d.kind, d]),
);

/** Индекс дескрипторов по `objectType` (PascalCase, например `Catalog`). */
export const EDT_OBJECT_DESCRIPTORS_BY_TYPE: Readonly<Record<string, EdtObjectDescriptor>> = Object.fromEntries(
	DESCRIPTOR_LIST.map((d) => [d.objectType, d]),
);

/** Все 50+ видов объектов (включая `Configuration`, `ExternalReport`, `ExternalDataProcessor`). */
export const EDT_ALL_OBJECT_KINDS: readonly string[] = DESCRIPTOR_LIST.map((d) => d.kind);

/** Дескрипторы 26+ видов дочерних элементов объектов метаданных. */
export const EDT_CHILD_DESCRIPTORS: Readonly<Record<string, EdtChildDescriptor>> = {
	attribute: {
		kind: 'attribute',
		collectionKey: 'attributes',
		xmlTag: 'attributes',
		title: 'Реквизиты',
		titleRu: 'Реквизит',
		itemTitle: 'Реквизит',
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	tabularSection: {
		kind: 'tabularSection',
		collectionKey: 'tabularSections',
		xmlTag: 'tabularSections',
		title: 'Табличные части',
		titleRu: 'Табличная часть',
		itemTitle: 'Табличная часть',
		nestedCollectionKey: 'attributes',
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	tabularAttribute: {
		kind: 'tabularAttribute',
		collectionKey: 'attributes',
		xmlTag: 'attributes',
		title: 'Реквизиты табличной части',
		titleRu: 'Реквизит табличной части',
		itemTitle: 'Реквизит табличной части',
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	form: {
		kind: 'form',
		collectionKey: 'forms',
		xmlTag: 'forms',
		title: 'Формы',
		titleRu: 'Форма',
		itemTitle: 'Форма',
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
		hasModules: true,
		defaultFileKind: 'form',
	},
	command: {
		kind: 'command',
		collectionKey: 'commands',
		xmlTag: 'commands',
		title: 'Команды',
		titleRu: 'Команда',
		itemTitle: 'Команда',
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
		hasModules: true,
	},
	template: {
		kind: 'template',
		collectionKey: 'templates',
		xmlTag: 'templates',
		title: 'Макеты',
		titleRu: 'Макет',
		itemTitle: 'Макет',
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
		defaultFileKind: 'template',
	},
	enumValue: {
		kind: 'enumValue',
		collectionKey: 'enumValues',
		xmlTag: 'enumValues',
		title: 'Значения',
		titleRu: 'Значение перечисления',
		itemTitle: 'Значение перечисления',
		parentKinds: ['enum'],
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	dimension: {
		kind: 'dimension',
		collectionKey: 'dimensions',
		xmlTag: 'dimensions',
		title: 'Измерения',
		titleRu: 'Измерение',
		itemTitle: 'Измерение',
		parentKinds: ['informationRegister', 'accumulationRegister', 'accountingRegister', 'calculationRegister'],
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	resource: {
		kind: 'resource',
		collectionKey: 'resources',
		xmlTag: 'resources',
		title: 'Ресурсы',
		titleRu: 'Ресурс',
		itemTitle: 'Ресурс',
		parentKinds: ['informationRegister', 'accumulationRegister', 'accountingRegister', 'calculationRegister'],
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	recalculation: {
		kind: 'recalculation',
		collectionKey: 'recalculations',
		xmlTag: 'recalculations',
		title: 'Перерасчёты',
		titleRu: 'Перерасчёт',
		itemTitle: 'Перерасчёт',
		parentKinds: ['calculationRegister'],
		reorderable: true,
		hasUuid: true,
	},
	addressingAttribute: {
		kind: 'addressingAttribute',
		collectionKey: 'addressingAttributes',
		xmlTag: 'addressingAttributes',
		title: 'Реквизиты адресации',
		titleRu: 'Реквизит адресации',
		itemTitle: 'Реквизит адресации',
		parentKinds: ['task'],
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	column: {
		kind: 'column',
		collectionKey: 'columns',
		xmlTag: 'columns',
		title: 'Графы',
		titleRu: 'Графа',
		itemTitle: 'Графа',
		parentKinds: ['documentJournal'],
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	accountingFlag: {
		kind: 'accountingFlag',
		collectionKey: 'accountingFlags',
		xmlTag: 'accountingFlags',
		title: 'Признаки учёта',
		titleRu: 'Признак учёта',
		itemTitle: 'Признак учёта',
		parentKinds: ['chartOfAccounts'],
		reorderable: true,
		hasUuid: true,
	},
	extDimensionAccountingFlag: {
		kind: 'extDimensionAccountingFlag',
		collectionKey: 'extDimensionAccountingFlags',
		xmlTag: 'extDimensionAccountingFlags',
		title: 'Признаки учёта субконто',
		titleRu: 'Признак учёта субконто',
		itemTitle: 'Признак учёта субконто',
		parentKinds: ['chartOfAccounts'],
		reorderable: true,
		hasUuid: true,
	},
	operation: {
		kind: 'operation',
		collectionKey: 'operations',
		xmlTag: 'operations',
		title: 'Операции',
		titleRu: 'Операция',
		itemTitle: 'Операция',
		parentKinds: ['webService'],
		nestedCollectionKey: 'parameters',
		reorderable: true,
		hasUuid: true,
	},
	operationParameter: {
		kind: 'operationParameter',
		collectionKey: 'parameters',
		xmlTag: 'parameters',
		title: 'Параметры операции',
		titleRu: 'Параметр операции',
		itemTitle: 'Параметр операции',
		parentKinds: ['webService'],
		reorderable: true,
		hasUuid: true,
	},
	urlTemplate: {
		kind: 'urlTemplate',
		collectionKey: 'urlTemplates',
		xmlTag: 'urlTemplates',
		title: 'Шаблоны URL',
		titleRu: 'Шаблон URL',
		itemTitle: 'Шаблон URL',
		parentKinds: ['httpService'],
		nestedCollectionKey: 'methods',
		reorderable: true,
		hasUuid: true,
	},
	httpMethod: {
		kind: 'httpMethod',
		collectionKey: 'methods',
		xmlTag: 'methods',
		title: 'Методы HTTP',
		titleRu: 'Метод HTTP',
		itemTitle: 'Метод HTTP',
		parentKinds: ['httpService'],
		reorderable: true,
		hasUuid: true,
	},
	channel: {
		kind: 'channel',
		collectionKey: 'channels',
		xmlTag: 'channels',
		title: 'Каналы',
		titleRu: 'Канал сервиса интеграции',
		itemTitle: 'Канал',
		parentKinds: ['integrationService'],
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	table: {
		kind: 'table',
		collectionKey: 'tables',
		xmlTag: 'tables',
		title: 'Таблицы',
		titleRu: 'Таблица внешнего источника данных',
		itemTitle: 'Таблица',
		parentKinds: ['externalDataSource'],
		nestedCollectionKey: 'fields',
		hasTemplates: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	tableField: {
		kind: 'tableField',
		collectionKey: 'fields',
		xmlTag: 'fields',
		title: 'Поля таблицы',
		titleRu: 'Поле таблицы',
		itemTitle: 'Поле',
		parentKinds: ['externalDataSource'],
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	cube: {
		kind: 'cube',
		collectionKey: 'cubes',
		xmlTag: 'cubes',
		title: 'Кубы',
		titleRu: 'Куб внешнего источника данных',
		itemTitle: 'Куб',
		parentKinds: ['externalDataSource'],
		nestedCollectionKey: 'dimensionTables',
		hasTemplates: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	dimensionTable: {
		kind: 'dimensionTable',
		collectionKey: 'dimensionTables',
		xmlTag: 'dimensionTables',
		title: 'Таблицы измерений',
		titleRu: 'Таблица измерений',
		itemTitle: 'Таблица измерений',
		parentKinds: ['externalDataSource'],
		hasTemplates: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	function: {
		kind: 'function',
		collectionKey: 'functions',
		xmlTag: 'functions',
		title: 'Функции',
		titleRu: 'Функция внешнего источника данных',
		itemTitle: 'Функция',
		parentKinds: ['externalDataSource'],
		hasType: true,
		reorderable: true,
		supportsCfeState: true,
		hasUuid: true,
	},
	standardAttribute: {
		kind: 'standardAttribute',
		collectionKey: 'standardAttributes',
		xmlTag: 'standardAttributes',
		title: 'Стандартные реквизиты',
		titleRu: 'Стандартный реквизит',
		itemTitle: 'Стандартный реквизит',
		reorderable: false,
		supportsCfeState: true,
		hasUuid: false,
	},
	standardTabularSection: {
		kind: 'standardTabularSection',
		collectionKey: 'standardTabularSections',
		xmlTag: 'standardTabularSections',
		title: 'Стандартные табличные части',
		titleRu: 'Стандартная табличная часть',
		itemTitle: 'Стандартная табличная часть',
		reorderable: false,
		hasUuid: false,
	},
};

export const EDT_CHILD_KINDS: readonly string[] = Object.keys(EDT_CHILD_DESCRIPTORS);

const FOLDER_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
	DESCRIPTOR_LIST.map((d) => [d.folder.toLowerCase(), d.kind]),
);

const OBJECT_TYPE_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(
	DESCRIPTOR_LIST.map((d) => [d.objectType.toLowerCase(), d.kind]),
);

/** Разрешает дескриптор объекта по `kind`, `objectType` (PascalCase) или имени папки EDT. */
export function resolveEdtObjectDescriptor(kindOrTypeOrFolder: string): EdtObjectDescriptor | undefined {
	const raw = kindOrTypeOrFolder.trim();
	if (!raw) {
		return undefined;
	}
	if (EDT_OBJECT_DESCRIPTORS[raw]) {
		return EDT_OBJECT_DESCRIPTORS[raw];
	}
	const lower = raw.toLowerCase();
	if (lower === 'enumeration') {
		return EDT_OBJECT_DESCRIPTORS.enum;
	}
	const byType = OBJECT_TYPE_ALIASES[lower];
	if (byType && EDT_OBJECT_DESCRIPTORS[byType]) {
		return EDT_OBJECT_DESCRIPTORS[byType];
	}
	const byFolder = FOLDER_ALIASES[lower];
	if (byFolder && EDT_OBJECT_DESCRIPTORS[byFolder]) {
		return EDT_OBJECT_DESCRIPTORS[byFolder];
	}
	return undefined;
}

const KIND_LABELS_MAP: Readonly<Record<string, string>> = (() => {
	const out: Record<string, string> = {};
	for (const d of DESCRIPTOR_LIST) {
		out[d.kind] = d.titleRu;
		out[d.objectType] = d.titleRu;
	}
	out.CatalogRef = 'Справочник';
	out.DocumentRef = 'Документ';
	out.EnumRef = 'Перечисление';
	out.ChartOfCharacteristicTypesRef = 'План видов характеристик';
	out.ChartOfAccountsRef = 'План счетов';
	out.ChartOfCalculationTypesRef = 'План видов расчёта';
	out.ExchangePlanRef = 'План обмена';
	out.BusinessProcessRef = 'Бизнес-процесс';
	out.TaskRef = 'Задача';
	out.Form = 'Форма';
	out.Template = 'Макет';
	out.form = 'Форма';
	out.template = 'Макет';
	return out;
})();

/** Подпись вида объекта или ссылочного типа по-русски. */
export function mdObjectKindLabel(prefix: string): string | undefined {
	return KIND_LABELS_MAP[prefix];
}

/** Все подписи видов объектов и ссылочных типов по-русски. */
export function mdObjectKindLabels(): Readonly<Record<string, string>> {
	return KIND_LABELS_MAP;
}
