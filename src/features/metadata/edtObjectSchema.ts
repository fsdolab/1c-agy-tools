/**
 * Декларативная схема редактора объектов метаданных, конфигурации и дочерних элементов 1C:EDT 2026.2.
 *
 * Единый источник правды для `studioObjectEditorPanel` и Палитры свойств:
 * композиция по 8 типажам (`TraitId`) + специфические секции всех 50 видов МД,
 * `Configuration.mdo` (основная + CFE), `ExternalReport`/`ExternalDataProcessor` и 26 дочерних видов.
 *
 * Pure Node (без зависимости от `vscode`).
 * @module edtObjectSchema
 */

import type {
	ConfigurationPropertiesDto,
	ExternalArtifactPropertiesDto,
	MdObjectPropertiesDto,
	MdObjectStructureDto,
} from './edtMdoParser';
import { getEdtEnumLabels, getEdtObjectEnums } from './edtEnumCatalog';
import {
	EDT_PRIMITIVE_TYPES,
	PRIMITIVE_TYPES,
	PROPERTY_STATE_MARKS,
	labelOf,
	propertyStatesOf,
	extendableOf,
	refTypeName,
	withPropertyStates,
	type EdtSectionKey,
	type EnumValueLabels,
	type MdChildSectionSpec,
	type MetadataEditField,
	type MetadataEditGroup,
	type MetadataEditOption,
	type MetadataEditTabSpec,
	type MetadataEnumDictionary,
	type MetadataRefTypeDictionary,
} from './edtObjectFieldTypes';
import {
	EDT_CHILD_DESCRIPTORS,
	EDT_OBJECT_DESCRIPTORS,
	EDT_SECTION_TITLES_RU,
	METADATA_OBJECT_SECTION_SOURCES_BY_TYPE,
	METADATA_SECTION_TITLE_BY_SOURCE,
	mdObjectKindLabels,
	resolveEdtObjectDescriptor,
	type EdtObjectDescriptor,
	type MetadataObjectSectionSource,
} from './edtObjectRegistry';
import { TEMPLATE_TYPE_SPECS } from './edtTemplateScaffold';

const TEMPLATE_TYPE_OPTIONS: MetadataEditOption[] = TEMPLATE_TYPE_SPECS.map((s) => ({
	value: s.uiValue,
	label: s.labelRu,
}));

/** Контекст кандидатов и окружения для построения схемы вкладок. */
export interface EdtSchemaContext {
	readonly internalName?: string;
	readonly formNames?: readonly string[];
	readonly commandNames?: readonly string[];
	readonly templateNames?: readonly string[];
	readonly commonFormNames?: readonly string[];
	readonly catalogNames?: readonly string[];
	readonly documentNames?: readonly string[];
	readonly numeratorNames?: readonly string[];
	readonly registerOptions?: readonly MetadataEditOption[];
	readonly settingsStorageNames?: readonly string[];
	readonly informationRegisterNames?: readonly string[];
	readonly taskNames?: readonly string[];
	readonly characteristicTypeNames?: readonly string[];
	readonly chartOfAccountsNames?: readonly string[];
	readonly calculationTypeNames?: readonly string[];
	readonly sessionParameterNames?: readonly string[];
	readonly basedOnOptions?: readonly MetadataEditOption[];
	readonly scalarRefOptions?: Readonly<Record<string, readonly MetadataEditOption[]>>;
	readonly refTypes?: MetadataRefTypeDictionary;
	readonly enums?: MetadataEnumDictionary;
	readonly labels?: EnumValueLabels;
	readonly isExtension?: boolean;
	readonly hasStandardAttributes?: boolean;
}

/** Описание скалярного свойства для универсального построителя групп. */
export interface ScalarPropertyMeta {
	readonly type: string;
	readonly allowed?: readonly string[];
}

export type GenericSectionLists = Partial<Record<MetadataObjectSectionSource, readonly string[]>>;

const TAB_LAYOUT: ReadonlyArray<{ id: string; title: string; sectionKey?: EdtSectionKey; groups: readonly string[] }> = [
	{
		id: 'edit_main',
		title: 'Основные',
		sectionKey: 'Main',
		groups: ['Основные', 'Контекст исполнения', 'Представление', 'Разработка', 'Совместимость', 'Использование', 'Расширение (CFE)', 'Модули', 'Прочее'],
	},
	{
		id: 'edit_data',
		title: 'Данные',
		sectionKey: 'Data',
		groups: [
			'Код и наименование',
			'Номер и наименование',
			'Представление значения',
			'Иерархия',
			'Владельцы',
			'Нумерация',
			'Данные',
			'Итоги',
			'Поле ввода',
			'Блокировка и история',
			'Реквизиты',
			'Табличные части',
			'Измерения',
			'Ресурсы',
			'Значения',
			'Графы',
			'Признаки учёта',
			'Признаки учёта субконто',
			'Операции',
			'Шаблоны URL',
			'Каналы',
			'Таблицы',
			'Кубы',
			'Функции',
		],
	},
	{ id: 'edit_addressing', title: 'Адресация', sectionKey: 'AddressingAttributes', groups: ['Адресация', 'Реквизиты адресации'] },
	{ id: 'edit_composition', title: 'Компоновка', sectionKey: 'Data', groups: ['Компоновка'] },
	{ id: 'edit_subconto', title: 'Субконто', sectionKey: 'ExtraDimensions', groups: ['Субконто'] },
	{ id: 'edit_calculation', title: 'Расчёт', sectionKey: 'Calculation', groups: ['Расчёт', 'Перерасчёты'] },
	{ id: 'edit_movements', title: 'Движения', sectionKey: 'Posting', groups: ['Проведение', 'Движения'] },
	{ id: 'edit_registered', title: 'Регистрируемые документы', sectionKey: 'Registers', groups: ['Регистрируемые документы'] },
	{ id: 'edit_exchange', title: 'Обмен данными', sectionKey: 'Content', groups: ['Обмен данными'] },
	{ id: 'edit_standard_attributes', title: 'Стандартные реквизиты', sectionKey: 'StandardAttributes', groups: ['Стандартные реквизиты'] },
	{ id: 'edit_forms', title: 'Формы', sectionKey: 'Forms', groups: ['Основные формы', 'Вспомогательные формы', 'Формы'] },
	{ id: 'edit_commands', title: 'Команды', sectionKey: 'Commands', groups: ['Команды'] },
	{ id: 'edit_templates', title: 'Макеты', sectionKey: 'Templates', groups: ['Макеты'] },
	{ id: 'edit_basedon', title: 'Ввод на основании', sectionKey: 'BasedOn', groups: ['Ввод на основании'] },
	{ id: 'edit_content', title: 'Состав', sectionKey: 'Content', groups: ['Состав'] },
];

export const KNOWN_GROUP_TITLES: readonly string[] = TAB_LAYOUT.flatMap((tab) => tab.groups);

export const TAB_ORDER: ReadonlyArray<{ id: string; title: string }> = TAB_LAYOUT.map((tab) => ({
	id: tab.id,
	title: tab.title,
}));

const PROPERTY_GROUP: Readonly<Record<string, string>> = {
	dataLockFields: 'Блокировка и история',
	dataLockControlMode: 'Блокировка и история',
	fullTextSearch: 'Блокировка и история',
	dataHistory: 'Блокировка и история',
	updateDataHistoryImmediatelyAfterWrite: 'Блокировка и история',
	executeAfterWriteDataHistoryVersionProcessing: 'Блокировка и история',
	basedOn: 'Ввод на основании',
	quickChoice: 'Поле ввода',
	choiceMode: 'Поле ввода',
	createOnInput: 'Поле ввода',
	inputByString: 'Поле ввода',
	searchStringModeOnInputByString: 'Поле ввода',
	fullTextSearchOnInputByString: 'Поле ввода',
	choiceDataGetModeOnInputByString: 'Поле ввода',
	choiceHistoryOnInput: 'Поле ввода',
	auxiliaryObjectForm: 'Вспомогательные формы',
	auxiliaryFolderForm: 'Вспомогательные формы',
	auxiliaryListForm: 'Вспомогательные формы',
	auxiliaryChoiceForm: 'Вспомогательные формы',
	auxiliaryFolderChoiceForm: 'Вспомогательные формы',
	auxiliaryRecordForm: 'Вспомогательные формы',
	auxiliaryForm: 'Вспомогательные формы',
	auxiliarySettingsForm: 'Вспомогательные формы',
	auxiliaryVariantForm: 'Вспомогательные формы',
	includeHelpInContents: 'Прочее',
	additionalIndexes: 'Прочее',
	predefinedDataUpdate: 'Прочее',
};

const GROUP_FIELD_ORDER: Readonly<Record<string, readonly string[]>> = {
	'Поле ввода': [
		'quickChoice',
		'choiceMode',
		'createOnInput',
		'inputByString',
		'searchStringModeOnInputByString',
		'fullTextSearchOnInputByString',
		'choiceDataGetModeOnInputByString',
		'choiceHistoryOnInput',
	],
	'Блокировка и история': [
		'dataLockFields',
		'dataLockControlMode',
		'fullTextSearch',
		'dataHistory',
		'updateDataHistoryImmediatelyAfterWrite',
		'executeAfterWriteDataHistoryVersionProcessing',
	],
	'Вспомогательные формы': [
		'auxiliaryObjectForm',
		'auxiliaryFolderForm',
		'auxiliaryListForm',
		'auxiliaryChoiceForm',
		'auxiliaryFolderChoiceForm',
		'auxiliaryRecordForm',
		'auxiliaryForm',
		'auxiliarySettingsForm',
		'auxiliaryVariantForm',
	],
	'Основные формы': [
		'defaultObjectForm',
		'defaultFolderForm',
		'defaultListForm',
		'defaultChoiceForm',
		'defaultFolderChoiceForm',
		'defaultRecordForm',
		'defaultForm',
		'defaultSettingsForm',
		'defaultVariantForm',
		'auxiliaryObjectForm',
		'auxiliaryFolderForm',
		'auxiliaryListForm',
		'auxiliaryChoiceForm',
		'auxiliaryFolderChoiceForm',
		'auxiliaryRecordForm',
		'auxiliaryForm',
		'auxiliarySettingsForm',
		'auxiliaryVariantForm',
	],
	Прочее: ['predefinedDataUpdate', 'includeHelpInContents', 'additionalIndexes'],
};

/** Русские подписи скалярных свойств метаданных 1C:EDT. */
export const PROPERTY_LABEL_BY_KEY: Readonly<Record<string, string>> = {
	kind: 'Вид',
	internalName: 'Имя',
	name: 'Имя',
	synonym: 'Синоним',
	comment: 'Комментарий',
	objectBelonging: 'Принадлежность объекта',
	extendedConfigurationObject: 'Объект расширяемой конфигурации',
	hierarchical: 'Иерархический',
	hierarchyType: 'Вид иерархии',
	limitLevelCount: 'Ограничивать количество уровней',
	levelCount: 'Количество уровней',
	foldersOnTop: 'Размещать группы сверху',
	useStandardCommands: 'Использовать стандартные команды',
	subordinationUse: 'Использование подчинения',
	owners: 'Владельцы',
	codeLength: 'Длина кода',
	descriptionLength: 'Длина наименования',
	codeType: 'Тип кода',
	codeAllowedLength: 'Допустимая длина кода',
	codeSeries: 'Серия кодов',
	numberType: 'Тип номера',
	numberLength: 'Длина номера',
	numberAllowedLength: 'Допустимая длина номера',
	numberPeriodicity: 'Периодичность',
	numerator: 'Нумератор',
	checkUnique: 'Контроль уникальности',
	autonumbering: 'Автонумерация',
	defaultPresentation: 'Основное представление',
	predefined: 'Предопределенные данные',
	predefinedDataUpdate: 'Обновление предопределенных данных',
	editType: 'Способ редактирования',
	quickChoice: 'Быстрый выбор',
	choiceMode: 'Способ выбора',
	inputByString: 'Ввод по строке',
	searchStringModeOnInputByString: 'Способ поиска строки при вводе по строке',
	fullTextSearchOnInputByString: 'Полнотекстовый поиск при вводе по строке',
	choiceDataGetModeOnInputByString: 'Режим получения данных выбора при вводе по строке',
	defaultObjectForm: 'Основная форма объекта',
	defaultFolderForm: 'Основная форма группы',
	defaultListForm: 'Основная форма списка',
	defaultChoiceForm: 'Основная форма выбора',
	defaultFolderChoiceForm: 'Основная форма выбора группы',
	defaultRecordForm: 'Основная форма записи',
	defaultForm: 'Основная форма',
	defaultSettingsForm: 'Основная форма настроек',
	defaultVariantForm: 'Основная форма варианта',
	defaultSaveForm: 'Основная форма сохранения',
	defaultLoadForm: 'Основная форма загрузки',
	auxiliaryObjectForm: 'Дополнительная форма объекта',
	auxiliaryFolderForm: 'Дополнительная форма группы',
	auxiliaryListForm: 'Дополнительная форма списка',
	auxiliaryChoiceForm: 'Дополнительная форма выбора',
	auxiliaryFolderChoiceForm: 'Дополнительная форма выбора группы',
	auxiliaryRecordForm: 'Дополнительная форма записи',
	auxiliaryForm: 'Дополнительная форма',
	auxiliarySettingsForm: 'Дополнительная форма настроек',
	auxiliaryVariantForm: 'Дополнительная форма варианта',
	auxiliarySaveForm: 'Дополнительная форма сохранения',
	auxiliaryLoadForm: 'Дополнительная форма загрузки',
	objectModule: 'Модуль объекта',
	managerModule: 'Модуль менеджера',
	recordSetModule: 'Модуль набора записей',
	valueManagerModule: 'Модуль менеджера значения',
	commandModule: 'Модуль команды',
	module: 'Модуль',
	includeHelpInContents: 'Включать в содержание справки',
	help: 'Справочная информация',
	dataLockFields: 'Поля блокировки данных',
	dataLockControlMode: 'Режим управления блокировкой данных',
	fullTextSearch: 'Полнотекстовый поиск',
	objectPresentation: 'Представление объекта',
	extendedObjectPresentation: 'Расширенное представление объекта',
	listPresentation: 'Представление списка',
	extendedListPresentation: 'Расширенное представление списка',
	recordPresentation: 'Представление записи',
	extendedRecordPresentation: 'Расширенное представление записи',
	extendedPresentation: 'Расширенное представление',
	explanation: 'Пояснение',
	toolTip: 'Подсказка',
	createOnInput: 'Создание при вводе',
	choiceHistoryOnInput: 'История выбора при вводе',
	dataHistory: 'История данных',
	updateDataHistoryImmediatelyAfterWrite: 'Обновлять историю данных сразу после записи',
	executeAfterWriteDataHistoryVersionProcessing: 'Выполнять обработку после записи версии истории данных',
	posting: 'Проведение',
	realTimePosting: 'Оперативное проведение',
	registerRecordsDeletion: 'Удаление движений',
	registerRecordsWritingOnPost: 'Запись движений при проведении',
	sequenceFilling: 'Заполнение последовательностей',
	postInPrivilegedMode: 'Проведение в привилегированном режиме',
	unpostInPrivilegedMode: 'Отмена проведения в привилегированном режиме',
	registerRecords: 'Движения',
	registeredDocuments: 'Регистрируемые документы',
	basedOn: 'Вводится на основании',
	characteristics: 'Характеристики',
	informationRegisterPeriodicity: 'Периодичность',
	writeMode: 'Режим записи',
	mainFilterOnPeriod: 'Основной отбор по периоду',
	enableTotalsSliceFirst: 'Разрешить срез первых',
	enableTotalsSliceLast: 'Разрешить срез последних',
	registerType: 'Вид регистра',
	enableTotalsSplitting: 'Разрешить разделение итогов',
	aggregates: 'Агрегаты',
	chartOfAccounts: 'План счетов',
	correspondence: 'Корреспонденция',
	chartOfCalculationTypes: 'План видов расчёта',
	actionPeriod: 'Период действия',
	schedule: 'График',
	scheduleDate: 'Дата графика',
	scheduleValue: 'Значение графика',
	periodicity: 'Периодичность',
	basePeriod: 'Базовый период',
	dependenceOnCalculationTypes: 'Зависимость от базы',
	baseCalculationTypes: 'Базовые виды расчёта',
	autoOrderByCode: 'Автоупорядочивание по коду',
	orderLength: 'Длина порядка',
	extDimensionTypes: 'Виды субконто',
	maxExtDimensionCount: 'Максимальное количество субконто',
	distributedInfoBase: 'Распределенная информационная база',
	includeConfigurationExtensions: 'Включать расширения конфигурации',
	global: 'Глобальный',
	clientManagedApplication: 'Клиент (управляемое приложение)',
	server: 'Сервер',
	externalConnection: 'Внешнее соединение',
	clientOrdinaryApplication: 'Клиент (обычное приложение)',
	serverCall: 'Вызов сервера',
	privileged: 'Привилегированный',
	returnValuesReuse: 'Повторное использование возвращаемых значений',
	autoUse: 'Автоиспользование',
	dataSeparation: 'Разделение данных',
	separatedDataUse: 'Использование разделяемых данных',
	dataSeparationValue: 'Значение разделения данных',
	dataSeparationUse: 'Использование разделения данных',
	conditionalSeparation: 'Условное разделение',
	usersSeparation: 'Разделение пользователей',
	authenticationSeparation: 'Разделение аутентификации',
	configurationExtensionsSeparation: 'Разделение расширений конфигураций',
	indexing: 'Индексировать',
	fillChecking: 'Проверка заполнения',
	format: 'Формат',
	editFormat: 'Формат редактирования',
	mask: 'Маска',
	multiLine: 'Многострочный режим',
	passwordMode: 'Режим пароля',
	extendedEdit: 'Расширенное редактирование',
	markNegatives: 'Выделять отрицательные',
	minValue: 'Минимальное значение',
	maxValue: 'Максимальное значение',
	choiceFoldersAndItems: 'Выбор групп и элементов',
	choiceForm: 'Форма выбора',
	mainDataCompositionSchema: 'Основная схема компоновки данных',
	variantsStorage: 'Хранилище вариантов',
	settingsStorage: 'Хранилище настроек',
	rootURL: 'Корневой URL',
	namespace: 'URI пространства имён',
	reuseSessions: 'Повторное использование сеансов',
	sessionMaxAge: 'Время жизни сеанса, сек',
	languageCode: 'Код языка',
	includeInCommandInterface: 'Включать в командный интерфейс',
	useOneCommand: 'Использовать одну команду',
	representation: 'Отображение',
	category: 'Категория',
	shortcut: 'Сочетание клавиш',
	modifiesData: 'Изменяет данные',
	parameterUseMode: 'Режим использования параметра',
	group: 'Группа',
	commandParameterType: 'Тип параметра команды',
	onMainServerUnavalableBehavior: 'Поведение при недоступности основного сервера',
	availabilityForChoice: 'Доступность для выбора',
	availabilityForAppearance: 'Доступность для оформления',
	location: 'Хранение',
	addressing: 'Адресация',
	mainAddressingAttribute: 'Основной реквизит адресации',
	currentPerformer: 'Текущий исполнитель',
	task: 'Задача',
	taskNumberAutoPrefix: 'Автопрефикс номера задачи',
	event: 'Событие',
	handler: 'Обработчик',
	methodName: 'Имя метода',
	predefinedUse: 'Использование',
	restartCountOnFailure: 'Количество повторов при сбое',
	restartIntervalOnFailure: 'Интервал повтора при сбое',
	type: 'Тип',
};

/** Заголовок раздела или свойства по-русски. */
export function sectionTitleByKey(key: string): string {
	const asSource = METADATA_SECTION_TITLE_BY_SOURCE[key as MetadataObjectSectionSource];
	if (asSource) {
		return asSource;
	}
	const asSection = EDT_SECTION_TITLES_RU[key as EdtSectionKey];
	if (asSection) {
		return asSection;
	}
	if (PROPERTY_LABEL_BY_KEY[key]) {
		return PROPERTY_LABEL_BY_KEY[key];
	}
	const spaced = key.replaceAll('_', ' ').replaceAll(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll(/\s+/g, ' ').trim();
	return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function opts(...pairs: Array<[string, string]>): MetadataEditOption[] {
	return pairs.map(([value, label]) => ({ value, label }));
}

const USE_DONT_USE = opts(['USE', 'Использовать'], ['DONT_USE', 'Не использовать']);
const AUTO_USE_DONT_USE = opts(['AUTO', 'Авто'], ['USE', 'Использовать'], ['DONT_USE', 'Не использовать']);
const CHOICE_HISTORY = opts(['AUTO', 'Авто'], ['DONT_USE', 'Не использовать']);
const DATA_LOCK_CONTROL_MODE = opts(
	['AUTOMATIC', 'Автоматический'],
	['MANAGED', 'Управляемый'],
	['AUTOMATIC_AND_MANAGED', 'Автоматический и управляемый'],
);
const NUMBER_TYPE = opts(['STRING', 'Строка'], ['NUMBER', 'Число']);
const ALLOWED_LENGTH = opts(['VARIABLE', 'Переменная'], ['FIXED', 'Фиксированная']);
const NUMBER_PERIODICITY = opts(
	['NONPERIODICAL', 'Непериодический'],
	['YEAR', 'В пределах года'],
	['QUARTER', 'В пределах квартала'],
	['MONTH', 'В пределах месяца'],
	['DAY', 'В пределах дня'],
);
const CHOICE_MODE = opts(['FROM_FORM', 'Из формы'], ['QUICK_CHOICE', 'Быстрый выбор'], ['BOTH_WAYS', 'Обоими способами']);
const EDIT_TYPE = opts(['IN_DIALOG', 'В диалоге'], ['IN_LIST', 'В списке'], ['BOTH_WAYS', 'Обоими способами']);
const PREDEFINED_DATA_UPDATE = opts(
	['AUTO', 'Авто'],
	['AUTO_UPDATE', 'Обновлять автоматически'],
	['DONT_AUTO_UPDATE', 'Не обновлять автоматически'],
);
const FILL_CHECKING = opts(['DONT_CHECK', 'Не проверять'], ['SHOW_ERROR', 'Выдавать ошибку']);
const INDEXING = opts(
	['DONT_INDEX', 'Не индексировать'],
	['INDEX', 'Индексировать'],
	['INDEX_WITH_ADDITIONAL_ORDER', 'Индексировать с дополнительным упорядочиванием'],
);

function formSelectOptions(
	objectType: string,
	internalName: string,
	formNames: readonly string[],
	commonFormNames: readonly string[],
): MetadataEditOption[] {
	const out: MetadataEditOption[] = [{ value: '', label: '(не задана)' }];
	const expectedFormPrefix = `${objectType}.${internalName}.Form.`;
	for (const rawName of formNames) {
		const isAlreadyPrefixed = rawName.startsWith(expectedFormPrefix) || /^[^.]+\.[^.]+\.Form\./.test(rawName);
		const value = isAlreadyPrefixed ? rawName : `${expectedFormPrefix}${rawName}`;
		const label = isAlreadyPrefixed ? rawName.slice(rawName.indexOf('.Form.') + '.Form.'.length) : rawName;
		out.push({ value, label });
	}
	for (const rawCf of commonFormNames) {
		const isPrefixed = rawCf.startsWith('CommonForm.');
		const value = isPrefixed ? rawCf : `CommonForm.${rawCf}`;
		const label = isPrefixed ? rawCf.slice('CommonForm.'.length) : rawCf;
		out.push({ value, label, hint: 'Общая форма' });
	}
	return out;
}

function namedRefOptions(prefix: string, names: readonly string[], hint?: string): MetadataEditOption[] {
	const dotPrefix = `${prefix}.`;
	return names.map((rawName) => {
		const isPrefixed = rawName.startsWith(dotPrefix);
		const value = isPrefixed ? rawName : `${dotPrefix}${rawName}`;
		const label = isPrefixed ? rawName.slice(dotPrefix.length) : rawName;
		return { value, label, ...(hint ? { hint } : {}) };
	});
}

function prefixOf(block: string, prop: string): string {
	return block ? `${block}.${prop}` : prop;
}

/** Композитный билдер 1: основные реквизиты любого `MdObject`. */
function buildBasicMdObjectFields(objectBelonging?: string): MetadataEditField[] {
	const fields: MetadataEditField[] = [
		{ path: 'internalName', feature: 'name', label: 'Имя', control: 'text', readonly: true },
		{ path: 'synonym', feature: 'synonym', label: 'Синоним', control: 'localString' },
		{ path: 'comment', feature: 'comment', label: 'Комментарий', control: 'text' },
	];
	if (objectBelonging) {
		fields.push({
			path: 'objectBelonging',
			feature: 'objectBelonging',
			label: 'Принадлежность объекта',
			control: 'text',
			readonly: true,
		});
		fields.push({
			path: 'extendedConfigurationObject',
			feature: 'extendedConfigurationObject',
			label: 'Объект расширяемой конфигурации',
			control: 'text',
			readonly: true,
		});
	}
	return fields;
}

/** Композитный билдер 2: общие свойства `BasicDbObject` (ввод по строке, блокировка, история, представления, модули). */
function buildBasicDbObjectGroups(
	block: string,
	desc: EdtObjectDescriptor,
	ctx: EdtSchemaContext,
	optsCfg: {
		inputField?: boolean;
		dataHistory?: boolean;
		lockFields?: readonly MetadataEditOption[];
		basedOn?: boolean;
		recordPresentation?: boolean;
		noObjectPresentation?: boolean;
	} = {},
): MetadataEditGroup[] {
	const p = (k: string) => prefixOf(block, k);
	const groups: MetadataEditGroup[] = [];

	const presentationFields: MetadataEditField[] = [];
	if (!optsCfg.noObjectPresentation) {
		presentationFields.push(
			{ path: p('objectPresentation'), label: 'Представление объекта', control: 'localString' },
			{ path: p('extendedObjectPresentation'), label: 'Расширенное представление объекта', control: 'localString' },
		);
	}
	if (optsCfg.recordPresentation) {
		presentationFields.push(
			{ path: p('recordPresentation'), label: 'Представление записи', control: 'localString' },
			{ path: p('extendedRecordPresentation'), label: 'Расширенное представление записи', control: 'localString' },
		);
	}
	presentationFields.push(
		{ path: p('listPresentation'), label: 'Представление списка', control: 'localString' },
		{ path: p('extendedListPresentation'), label: 'Расширенное представление списка', control: 'localString' },
		{ path: p('explanation'), label: 'Пояснение', control: 'localString' },
	);
	groups.push({ id: 'grp_presentation', title: 'Представление', fields: presentationFields });

	if (optsCfg.inputField) {
		groups.push({
			id: 'grp_input_field',
			title: 'Поле ввода',
			fields: [
				{ path: p('createOnInput'), label: 'Создание при вводе', control: 'select', options: AUTO_USE_DONT_USE },
				{
					path: p('searchStringModeOnInputByString'),
					label: 'Способ поиска строки при вводе по строке',
					control: 'select',
					options: opts(['BEGIN', 'Начало'], ['ANY_PART', 'Любая часть']),
				},
				{
					path: p('fullTextSearchOnInputByString'),
					label: 'Полнотекстовый поиск при вводе по строке',
					control: 'select',
					options: USE_DONT_USE,
				},
				{
					path: p('choiceDataGetModeOnInputByString'),
					label: 'Режим получения данных выбора при вводе по строке',
					control: 'select',
					options: opts(['DIRECTLY', 'Непосредственно'], ['BACKGROUND', 'Фоновым заданием']),
				},
				{ path: p('choiceHistoryOnInput'), label: 'История выбора при вводе', control: 'select', options: CHOICE_HISTORY },
			],
		});
	}

	const lockFields: MetadataEditField[] = [];
	if (optsCfg.lockFields && optsCfg.lockFields.length > 0) {
		lockFields.push({ path: p('dataLockFields'), label: 'Поля блокировки данных', control: 'refList', options: optsCfg.lockFields });
	}
	lockFields.push(
		{ path: p('dataLockControlMode'), label: 'Режим управления блокировкой данных', control: 'select', options: DATA_LOCK_CONTROL_MODE },
		{ path: p('fullTextSearch'), label: 'Полнотекстовый поиск', control: 'select', options: USE_DONT_USE },
	);
	if (optsCfg.dataHistory) {
		lockFields.push(
			{ path: p('dataHistory'), label: 'История данных', control: 'select', options: USE_DONT_USE },
			{
				path: p('updateDataHistoryImmediatelyAfterWrite'),
				label: 'Обновлять историю данных сразу после записи',
				control: 'check',
			},
			{
				path: p('executeAfterWriteDataHistoryVersionProcessing'),
				label: 'Выполнять обработку после записи версии истории данных',
				control: 'check',
			},
		);
	}
	groups.push({ id: 'grp_lock_history', title: 'Блокировка и история', fields: lockFields });

	if (desc.defaultModules.length > 0) {
		const modFields: MetadataEditField[] = [];
		for (const modFile of desc.defaultModules) {
			if (modFile === 'ObjectModule.bsl') {
				modFields.push({ path: p('objectModule'), feature: 'objectModule', label: 'Модуль объекта', control: 'moduleLink' });
			} else if (modFile === 'ManagerModule.bsl') {
				modFields.push({ path: p('managerModule'), feature: 'managerModule', label: 'Модуль менеджера', control: 'moduleLink' });
			} else if (modFile === 'RecordSetModule.bsl') {
				modFields.push({ path: p('recordSetModule'), feature: 'recordSetModule', label: 'Модуль набора записей', control: 'moduleLink' });
			} else if (modFile === 'ValueManagerModule.bsl') {
				modFields.push({ path: p('valueManagerModule'), feature: 'valueManagerModule', label: 'Модуль менеджера значения', control: 'moduleLink' });
			}
		}
		if (modFields.length > 0) {
			groups.push({ id: 'grp_modules', title: 'Модули', fields: modFields });
		}
	}

	if (optsCfg.basedOn && ctx.basedOnOptions) {
		groups.push({
			id: 'grp_based_on',
			title: 'Ввод на основании',
			fields: [{ path: p('basedOn'), label: 'Вводится на основании', control: 'refList', options: ctx.basedOnOptions }],
		});
	}

	groups.push({
		id: 'grp_other',
		title: 'Прочее',
		fields: [
			{ path: p('useStandardCommands'), label: 'Использовать стандартные команды', control: 'check' },
			{ path: p('includeHelpInContents'), label: 'Включать в содержание справки', control: 'check' },
			{ path: p('help'), label: 'Справочная информация', control: 'action' },
		],
	});

	return groups;
}

/** Композитный билдер 3: свойства типажа `BasicFeature` / `Typed`. */
function buildTypedFeatureFields(block: string): MetadataEditField[] {
	const p = (k: string) => prefixOf(block, k);
	return [
		{ path: p('type'), label: 'Тип', control: 'type', rebuilds: true },
		{ path: p('passwordMode'), label: 'Режим пароля', control: 'check' },
		{ path: p('mask'), label: 'Маска', control: 'text' },
		{ path: p('multiLine'), label: 'Многострочный режим', control: 'check' },
		{ path: p('extendedEdit'), label: 'Расширенное редактирование', control: 'check' },
		{ path: p('format'), label: 'Формат', control: 'text' },
		{ path: p('editFormat'), label: 'Формат редактирования', control: 'text' },
		{ path: p('markNegatives'), label: 'Выделять отрицательные', control: 'check' },
		{ path: p('minValue'), label: 'Минимальное значение', control: 'text' },
		{ path: p('maxValue'), label: 'Максимальное значение', control: 'text' },
		{
			path: p('choiceFoldersAndItems'),
			label: 'Выбор групп и элементов',
			control: 'select',
			options: opts(['ITEMS', 'Элементы'], ['FOLDERS', 'Группы'], ['FOLDERS_AND_ITEMS', 'Группы и элементы']),
		},
		{ path: p('choiceForm'), label: 'Форма выбора', control: 'select', clearable: true, options: [{ value: '', label: '(не задана)' }] },
		{ path: p('choiceParameters'), label: 'Параметры выбора', control: 'text', readonly: true },
		{ path: p('choiceParameterLinks'), label: 'Связи параметров выбора', control: 'text', readonly: true },
	];
}

/** Композитный билдер 4: вкладки коллекций состава (`childTable`) по дескриптору объекта. */
function buildChildSectionTabs(desc: EdtObjectDescriptor): MetadataEditTabSpec[] {
	const tabs: MetadataEditTabSpec[] = [];
	for (const source of desc.childSources) {
		const childKey = source === 'values' ? 'enumValue' : source.replace(/s$/, '');
		const childDesc = EDT_CHILD_DESCRIPTORS[childKey] ?? EDT_CHILD_DESCRIPTORS.attribute;
		const collectionKey = source === 'values' ? 'enumValues' : source;
		const spec: MdChildSectionSpec = {
			kind: childDesc.kind,
			collectionKey,
			title: METADATA_SECTION_TITLE_BY_SOURCE[source] ?? childDesc.title,
			itemTitle: childDesc.itemTitle,
			...(childDesc.nestedCollectionKey ? { nestedCollectionKey: childDesc.nestedCollectionKey } : {}),
			hasType: childDesc.hasType,
			reorderable: childDesc.reorderable,
			supportsCfeState: childDesc.supportsCfeState,
		};
		tabs.push({
			id: `section_${source}`,
			title: spec.title,
			sectionKey: source === 'forms' ? 'Forms' : source === 'commands' ? 'Commands' : source === 'templates' ? 'Templates' : 'Data',
			kind: source === 'templates' ? 'templates' : 'children',
			childSection: spec,
			groups: [
				{
					id: `grp_${collectionKey}`,
					title: spec.title,
					fields: [
						{
							path: collectionKey,
							label: spec.title,
							control: 'childTable',
							itemsKind: childDesc.kind,
						},
					],
				},
			],
		});
	}
	return tabs;
}

function resolveBlockPrefix(desc: EdtObjectDescriptor): string {
	return desc.bridgeKey ?? 'scalars';
}

function buildFormsGroup(
	block: string,
	objectType: string,
	internalName: string,
	formNames: readonly string[],
	commonFormNames: readonly string[],
	fieldDefs: Array<[string, string]>,
	auxFieldDefs: Array<[string, string]> = [],
): MetadataEditGroup {
	const p = (k: string) => prefixOf(block, k);
	const formOpts = formSelectOptions(objectType, internalName, formNames, commonFormNames);
	const fields: MetadataEditField[] = [
		...fieldDefs.map(([k, label]): MetadataEditField => ({ path: p(k), label, control: 'select', clearable: true, options: formOpts })),
		...auxFieldDefs.map(([k, label]): MetadataEditField => ({ path: p(k), label, control: 'select', clearable: true, options: formOpts })),
	];
	return { id: 'grp_forms', title: 'Основные формы', fields };
}

function buildSpecializedTabs(desc: EdtObjectDescriptor, dto: MdObjectPropertiesDto, ctx: EdtSchemaContext): MetadataEditTabSpec[] {
	const internalName = ctx.internalName ?? dto.internalName ?? '';
	const formNames = ctx.formNames ?? dto.forms?.map((f) => f.name) ?? [];
	const commonFormNames = ctx.commonFormNames ?? [];
	const block = resolveBlockPrefix(desc);
	const p = (k: string) => prefixOf(block, k);
	const lockCandidates: MetadataEditOption[] = (dto.attributes ?? []).map((a) => ({
		value: `${desc.objectType}.${internalName}.Attribute.${a.name}`,
		label: a.name,
	}));

	const tabs: MetadataEditTabSpec[] = [];

	switch (desc.kind) {
		case 'catalog': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { inputField: true, dataHistory: true, lockFields: lockCandidates, basedOn: true }),
				],
			});
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_code_desc',
						title: 'Код и наименование',
						fields: [
							{ path: p('codeLength'), label: 'Длина кода', control: 'number', rebuilds: true },
							{ path: p('codeType'), label: 'Тип кода', control: 'select', options: NUMBER_TYPE, rebuilds: true },
							{
								path: p('codeAllowedLength'),
								label: 'Допустимая длина кода',
								control: 'select',
								options: ALLOWED_LENGTH,
								enabledWhen: [{ path: p('codeType'), equals: 'STRING' }],
							},
							{
								path: p('codeSeries'),
								label: 'Серия кодов',
								control: 'select',
								options: opts(
									['WHOLE_CATALOG', 'Во всем справочнике'],
									['WITHIN_SUBORDINATION', 'В пределах подчинения'],
									['WITHIN_OWNER_SUBORDINATION', 'В пределах подчинения владельцу'],
								),
							},
							{ path: p('checkUnique'), label: 'Контроль уникальности', control: 'check' },
							{ path: p('autonumbering'), label: 'Автонумерация', control: 'check' },
							{ path: p('descriptionLength'), label: 'Длина наименования', control: 'number' },
							{
								path: p('defaultPresentation'),
								label: 'Основное представление',
								control: 'select',
								options: opts(['AS_DESCRIPTION', 'В виде наименования'], ['AS_CODE', 'В виде кода']),
							},
							{ path: p('predefinedDataUpdate'), label: 'Обновление предопределенных данных', control: 'select', options: PREDEFINED_DATA_UPDATE },
						],
					},
					{
						id: 'grp_hierarchy',
						title: 'Иерархия',
						fields: [
							{ path: p('hierarchical'), label: 'Иерархический', control: 'check', rebuilds: true },
							{
								path: p('hierarchyType'),
								label: 'Вид иерархии',
								control: 'select',
								options: opts(['HIERARCHY_FOLDERS_AND_ITEMS', 'Иерархия групп и элементов'], ['HIERARCHY_OF_ITEMS', 'Иерархия элементов']),
								enabledWhen: [{ path: p('hierarchical'), equals: true }],
							},
							{
								path: p('limitLevelCount'),
								label: 'Ограничивать количество уровней',
								control: 'check',
								enabledWhen: [{ path: p('hierarchical'), equals: true }],
								rebuilds: true,
							},
							{
								path: p('levelCount'),
								label: 'Количество уровней',
								control: 'number',
								enabledWhen: [
									{ path: p('hierarchical'), equals: true },
									{ path: p('limitLevelCount'), equals: true },
								],
							},
							{
								path: p('foldersOnTop'),
								label: 'Размещать группы сверху',
								control: 'check',
								enabledWhen: [{ path: p('hierarchical'), equals: true }],
							},
						],
					},
					{
						id: 'grp_owners',
						title: 'Владельцы',
						fields: [
							{
								path: p('owners'),
								label: 'Владельцы',
								control: 'refList',
								options: namedRefOptions('Catalog', ctx.catalogNames ?? [], 'Справочник'),
							},
							{
								path: p('subordinationUse'),
								label: 'Использование подчинения',
								control: 'select',
								options: opts(['TO_ITEMS', 'Элементам'], ['TO_FOLDERS', 'Группам'], ['TO_FOLDERS_AND_ITEMS', 'Группам и элементам']),
							},
						],
					},
					{
						id: 'grp_edit_mode',
						title: 'Поле ввода',
						fields: [
							{ path: p('editType'), label: 'Способ редактирования', control: 'select', options: EDIT_TYPE },
							{ path: p('choiceMode'), label: 'Способ выбора', control: 'select', options: CHOICE_MODE, rebuilds: true },
							{ path: p('quickChoice'), label: 'Быстрый выбор', control: 'check' },
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[
							['defaultObjectForm', 'Основная форма объекта'],
							['defaultFolderForm', 'Основная форма группы'],
							['defaultListForm', 'Основная форма списка'],
							['defaultChoiceForm', 'Основная форма выбора'],
							['defaultFolderChoiceForm', 'Основная форма выбора группы'],
						],
						[
							['auxiliaryObjectForm', 'Дополнительная форма объекта'],
							['auxiliaryFolderForm', 'Дополнительная форма группы'],
							['auxiliaryListForm', 'Дополнительная форма списка'],
							['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
							['auxiliaryFolderChoiceForm', 'Дополнительная форма выбора группы'],
						],
					),
				],
			});
			break;
		}

		case 'document': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { inputField: true, dataHistory: true, lockFields: lockCandidates, basedOn: true }),
				],
			});
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_numbering',
						title: 'Нумерация',
						fields: [
							{
								path: p('numerator'),
								label: 'Нумератор',
								control: 'select',
								clearable: true,
								options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('DocumentNumerator', ctx.numeratorNames ?? [])],
								rebuilds: true,
							},
							{ path: p('numberType'), label: 'Тип номера', control: 'select', options: NUMBER_TYPE, rebuilds: true },
							{ path: p('numberLength'), label: 'Длина номера', control: 'number', rebuilds: true },
							{ path: p('numberAllowedLength'), label: 'Допустимая длина номера', control: 'select', options: ALLOWED_LENGTH },
							{ path: p('numberPeriodicity'), label: 'Периодичность', control: 'select', options: NUMBER_PERIODICITY },
							{ path: p('checkUnique'), label: 'Контроль уникальности', control: 'check' },
							{ path: p('autonumbering'), label: 'Автонумерация', control: 'check' },
						],
					},
					{
						id: 'grp_choice',
						title: 'Поле ввода',
						fields: [{ path: p('choiceMode'), label: 'Способ выбора', control: 'select', options: CHOICE_MODE }],
					},
				],
			});
			tabs.push({
				id: 'edit_movements',
				title: 'Движения',
				sectionKey: 'Posting',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_posting',
						title: 'Проведение',
						fields: [
							{ path: p('posting'), label: 'Проведение', control: 'select', options: opts(['ALLOW', 'Разрешить'], ['DENY', 'Запретить']), rebuilds: true },
							{ path: p('realTimePosting'), label: 'Оперативное проведение', control: 'select', options: opts(['ALLOW', 'Разрешить'], ['DENY', 'Запретить']) },
							{
								path: p('registerRecordsDeletion'),
								label: 'Удаление движений',
								control: 'select',
								options: opts(
									['AUTO_DELETE', 'Удалять автоматически'],
									['AUTO_DELETE_ON_UNPOST', 'Удалять автоматически при отмене проведения'],
									['AUTO_DELETE_OFF', 'Не удалять автоматически'],
								),
							},
							{
								path: p('registerRecordsWritingOnPost'),
								label: 'Запись движений при проведении',
								control: 'select',
								options: opts(['WRITE_MODIFIED', 'Записывать модифицированные'], ['WRITE_SELECTED', 'Записывать выбранные']),
							},
							{
								path: p('sequenceFilling'),
								label: 'Заполнение последовательностей',
								control: 'select',
								options: opts(['AUTO_FILL', 'Заполнять автоматически'], ['AUTO_FILL_OFF', 'Не заполнять автоматически']),
							},
							{ path: p('postInPrivilegedMode'), label: 'Проведение в привилегированном режиме', control: 'check' },
							{ path: p('unpostInPrivilegedMode'), label: 'Отмена проведения в привилегированном режиме', control: 'check' },
							{ path: p('registerRecords'), label: 'Движения по регистрам', control: 'refList', options: ctx.registerOptions ?? [] },
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[
							['defaultObjectForm', 'Основная форма объекта'],
							['defaultListForm', 'Основная форма списка'],
							['defaultChoiceForm', 'Основная форма выбора'],
						],
						[
							['auxiliaryObjectForm', 'Дополнительная форма объекта'],
							['auxiliaryListForm', 'Дополнительная форма списка'],
							['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
						],
					),
				],
			});
			break;
		}

		case 'commonModule': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					{
						id: 'grp_exec_context',
						title: 'Контекст исполнения',
						fields: [
							{ path: p('global'), label: 'Глобальный', control: 'check', rebuilds: true },
							{ path: p('clientManagedApplication'), label: 'Клиент (управляемое приложение)', control: 'check' },
							{ path: p('server'), label: 'Сервер', control: 'check', rebuilds: true },
							{ path: p('externalConnection'), label: 'Внешнее соединение', control: 'check' },
							{ path: p('clientOrdinaryApplication'), label: 'Клиент (обычное приложение)', control: 'check' },
							{ path: p('serverCall'), label: 'Вызов сервера', control: 'check' },
							{ path: p('privileged'), label: 'Привилегированный', control: 'check' },
							{
								path: p('returnValuesReuse'),
								label: 'Повторное использование возвращаемых значений',
								control: 'select',
								options: opts(['DONT_USE', 'Не использовать'], ['DURING_REQUEST', 'На время вызова'], ['DURING_SESSION', 'На время сеанса']),
							},
						],
					},
					{
						id: 'grp_modules',
						title: 'Модули',
						fields: [{ path: p('module'), feature: 'module', label: 'Модуль', control: 'moduleLink' }],
					},
				],
			});
			break;
		}

		case 'constant': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { dataHistory: true, noObjectPresentation: true }),
				],
			});
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_data',
						title: 'Данные',
						fields: [
							...buildTypedFeatureFields(block),
							{ path: p('fillChecking'), label: 'Проверка заполнения', control: 'select', options: FILL_CHECKING },
							{ path: p('quickChoice'), label: 'Быстрый выбор', control: 'select', options: AUTO_USE_DONT_USE },
							{ path: p('createOnInput'), label: 'Создание при вводе', control: 'select', options: AUTO_USE_DONT_USE },
							{ path: p('choiceHistoryOnInput'), label: 'История выбора при вводе', control: 'select', options: CHOICE_HISTORY },
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(block, desc.objectType, internalName, formNames, commonFormNames, [['defaultForm', 'Основная форма']]),
				],
			});
			break;
		}

		case 'enum': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { noObjectPresentation: true }),
				],
			});
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_input_field',
						title: 'Поле ввода',
						fields: [
							{ path: p('choiceMode'), label: 'Способ выбора', control: 'select', options: CHOICE_MODE },
							{ path: p('quickChoice'), label: 'Быстрый выбор', control: 'check' },
							{ path: p('choiceHistoryOnInput'), label: 'История выбора при вводе', control: 'select', options: CHOICE_HISTORY },
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[
							['defaultListForm', 'Основная форма списка'],
							['defaultChoiceForm', 'Основная форма выбора'],
						],
						[
							['auxiliaryListForm', 'Дополнительная форма списка'],
							['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
						],
					),
				],
			});
			break;
		}

		case 'report':
		case 'dataProcessor': {
			const isReport = desc.kind === 'report';
			const mainGroups: MetadataEditGroup[] = [
				{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
				{
					id: 'grp_presentation',
					title: 'Представление',
					fields: [
						{ path: p('extendedPresentation'), label: 'Расширенное представление', control: 'localString' },
						{ path: p('explanation'), label: 'Пояснение', control: 'localString' },
					],
				},
				{
					id: 'grp_modules',
					title: 'Модули',
					fields: [
						{ path: p('objectModule'), feature: 'objectModule', label: 'Модуль объекта', control: 'moduleLink' },
						{ path: p('managerModule'), feature: 'managerModule', label: 'Модуль менеджера', control: 'moduleLink' },
					],
				},
				{
					id: 'grp_other',
					title: 'Прочее',
					fields: [
						{ path: p('useStandardCommands'), label: 'Использовать стандартные команды', control: 'check' },
						{ path: p('includeHelpInContents'), label: 'Включать в содержание справки', control: 'check' },
						{ path: p('help'), label: 'Справочная информация', control: 'action' },
					],
				},
			];
			tabs.push({ id: 'edit_main', title: 'Основные', sectionKey: 'Main', kind: 'scalar', groups: mainGroups });
			if (isReport) {
				const tplOpts = [{ value: '', label: '(не задана)' }, ...(ctx.templateNames ?? dto.templates?.map((t) => t.name) ?? []).map((t) => ({ value: `Report.${internalName}.Template.${t}`, label: t }))];
				const storageOpts = [{ value: '', label: '(не задано)' }, ...namedRefOptions('SettingsStorage', ctx.settingsStorageNames ?? [])];
				tabs.push({
					id: 'edit_composition',
					title: 'Компоновка',
					sectionKey: 'Data',
					kind: 'scalar',
					groups: [
						{
							id: 'grp_dcs',
							title: 'Компоновка',
							fields: [
								{ path: p('mainDataCompositionSchema'), label: 'Основная схема компоновки данных', control: 'select', clearable: true, options: tplOpts },
								{ path: p('variantsStorage'), label: 'Хранилище вариантов', control: 'select', clearable: true, options: storageOpts },
								{ path: p('settingsStorage'), label: 'Хранилище настроек', control: 'select', clearable: true, options: storageOpts },
							],
						},
					],
				});
			}
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						isReport
							? [
									['defaultForm', 'Основная форма'],
									['defaultSettingsForm', 'Основная форма настроек'],
									['defaultVariantForm', 'Основная форма варианта'],
								]
							: [['defaultForm', 'Основная форма']],
						isReport
							? [
									['auxiliaryForm', 'Дополнительная форма'],
									['auxiliarySettingsForm', 'Дополнительная форма настроек'],
									['auxiliaryVariantForm', 'Дополнительная форма варианта'],
								]
							: [['auxiliaryForm', 'Дополнительная форма']],
					),
				],
			});
			break;
		}

		case 'informationRegister':
		case 'accumulationRegister':
		case 'accountingRegister':
		case 'calculationRegister': {
			const isInfo = desc.kind === 'informationRegister';
			const isAccum = desc.kind === 'accumulationRegister';
			const isAcc = desc.kind === 'accountingRegister';
			const isCalc = desc.kind === 'calculationRegister';
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, {
						dataHistory: isInfo,
						recordPresentation: isInfo,
						noObjectPresentation: true,
					}),
				],
			});
			const dataFields: MetadataEditField[] = [];
			if (isInfo) {
				dataFields.push(
					{
						path: p('informationRegisterPeriodicity'),
						label: 'Периодичность',
						control: 'select',
						options: opts(
							['NONPERIODICAL', 'Непериодический'],
							['SECOND', 'В пределах секунды'],
							['DAY', 'В пределах дня'],
							['MONTH', 'В пределах месяца'],
							['QUARTER', 'В пределах квартала'],
							['YEAR', 'В пределах года'],
							['RECORDER_POSITION', 'По позиции регистратора'],
						),
						rebuilds: true,
					},
					{
						path: p('writeMode'),
						label: 'Режим записи',
						control: 'select',
						options: opts(['INDEPENDENT', 'Независимый'], ['RECORDER_SUBORDINATE', 'Подчинение регистратору']),
						rebuilds: true,
					},
					{ path: p('mainFilterOnPeriod'), label: 'Основной отбор по периоду', control: 'check' },
					{ path: p('enableTotalsSliceFirst'), label: 'Разрешить срез первых', control: 'check' },
					{ path: p('enableTotalsSliceLast'), label: 'Разрешить срез последних', control: 'check' },
					{ path: p('editType'), label: 'Способ редактирования', control: 'select', options: EDIT_TYPE },
				);
			}
			if (isAccum) {
				dataFields.push(
					{
						path: p('registerType'),
						label: 'Вид регистра',
						control: 'select',
						options: opts(['BALANCE', 'Остатки'], ['TURNOVERS', 'Обороты']),
						rebuilds: true,
					},
					{ path: p('enableTotalsSplitting'), label: 'Разрешить разделение итогов', control: 'check' },
					{ path: p('aggregates'), label: 'Агрегаты', control: 'action' },
				);
			}
			if (isAcc) {
				dataFields.push(
					{
						path: p('chartOfAccounts'),
						label: 'План счетов',
						control: 'select',
						clearable: true,
						options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('ChartOfAccounts', ctx.chartOfAccountsNames ?? [])],
						rebuilds: true,
					},
					{ path: p('correspondence'), label: 'Корреспонденция', control: 'check' },
					{ path: p('enableTotalsSplitting'), label: 'Разрешить разделение итогов', control: 'check' },
				);
			}
			if (isCalc) {
				dataFields.push(
					{
						path: p('chartOfCalculationTypes'),
						label: 'План видов расчёта',
						control: 'select',
						clearable: true,
						options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('ChartOfCalculationTypes', ctx.calculationTypeNames ?? [])],
					},
					{
						path: p('periodicity'),
						label: 'Периодичность',
						control: 'select',
						options: opts(['DAY', 'В пределах дня'], ['MONTH', 'В пределах месяца'], ['QUARTER', 'В пределах квартала'], ['YEAR', 'В пределах года']),
					},
					{ path: p('actionPeriod'), label: 'Период действия', control: 'check', rebuilds: true },
					{ path: p('basePeriod'), label: 'Базовый период', control: 'check' },
					{
						path: p('schedule'),
						label: 'График',
						control: 'select',
						clearable: true,
						options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('InformationRegister', ctx.informationRegisterNames ?? [])],
						rebuilds: true,
					},
					{ path: p('scheduleDate'), label: 'Дата графика', control: 'text' },
					{ path: p('scheduleValue'), label: 'Значение графика', control: 'text' },
				);
			}
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [{ id: 'grp_reg_data', title: 'Данные', fields: dataFields }],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						isInfo
							? [
									['defaultRecordForm', 'Основная форма записи'],
									['defaultListForm', 'Основная форма списка'],
								]
							: [['defaultListForm', 'Основная форма списка']],
						isInfo
							? [
									['auxiliaryRecordForm', 'Дополнительная форма записи'],
									['auxiliaryListForm', 'Дополнительная форма списка'],
								]
							: [['auxiliaryListForm', 'Дополнительная форма списка']],
					),
				],
			});
			break;
		}

		case 'commonAttribute': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					{
						id: 'grp_data',
						title: 'Данные',
						fields: [
							...buildTypedFeatureFields(block),
							{ path: p('autoUse'), label: 'Автоиспользование', control: 'select', options: USE_DONT_USE },
							{ path: p('indexing'), label: 'Индексировать', control: 'select', options: INDEXING },
							{ path: p('fullTextSearch'), label: 'Полнотекстовый поиск', control: 'select', options: USE_DONT_USE },
							{ path: p('dataHistory'), label: 'История данных', control: 'select', options: USE_DONT_USE },
							{ path: p('fillChecking'), label: 'Проверка заполнения', control: 'select', options: FILL_CHECKING },
						],
					},
					{
						id: 'grp_use',
						title: 'Использование',
						fields: [
							{
								path: p('dataSeparation'),
								label: 'Разделение данных',
								control: 'select',
								options: opts(['DONT_USE', 'Не использовать'], ['SEPARATE', 'Разделять']),
								rebuilds: true,
							},
							{
								path: p('separatedDataUse'),
								label: 'Использование разделяемых данных',
								control: 'select',
								options: opts(['INDEPENDENTLY_AND_SIMULTANEOUSLY', 'Независимо и совместно'], ['INDEPENDENTLY', 'Независимо']),
							},
							{ path: p('dataSeparationValue'), label: 'Значение разделения данных', control: 'text' },
							{ path: p('dataSeparationUse'), label: 'Использование разделения данных', control: 'select', options: USE_DONT_USE },
							{ path: p('conditionalSeparation'), label: 'Условное разделение', control: 'text' },
							{
								path: p('usersSeparation'),
								label: 'Разделение пользователей',
								control: 'select',
								options: opts(['SEPARATE', 'Разделять'], ['DONT_USE', 'Не использовать']),
							},
							{
								path: p('authenticationSeparation'),
								label: 'Разделение аутентификации',
								control: 'select',
								options: opts(['SEPARATE', 'Разделять'], ['DONT_USE', 'Не использовать']),
							},
							{
								path: p('configurationExtensionsSeparation'),
								label: 'Разделение расширений конфигураций',
								control: 'select',
								options: opts(['SEPARATE', 'Разделять'], ['DONT_USE', 'Не использовать']),
							},
						],
					},
				],
			});
			break;
		}

		case 'exchangePlan': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { inputField: true, dataHistory: true, lockFields: lockCandidates, basedOn: true }),
				],
			});
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_code_desc',
						title: 'Код и наименование',
						fields: [
							{ path: p('codeLength'), label: 'Длина кода', control: 'number' },
							{ path: p('codeAllowedLength'), label: 'Допустимая длина кода', control: 'select', options: ALLOWED_LENGTH },
							{ path: p('descriptionLength'), label: 'Длина наименования', control: 'number' },
							{
								path: p('defaultPresentation'),
								label: 'Основное представление',
								control: 'select',
								options: opts(['AS_DESCRIPTION', 'В виде наименования'], ['AS_CODE', 'В виде кода']),
							},
						],
					},
					{
						id: 'grp_exchange',
						title: 'Обмен данными',
						fields: [
							{ path: p('distributedInfoBase'), label: 'Распределенная информационная база', control: 'check', rebuilds: true },
							{ path: p('includeConfigurationExtensions'), label: 'Включать расширения конфигурации', control: 'check' },
						],
					},
					{
						id: 'grp_choice',
						title: 'Поле ввода',
						fields: [
							{ path: p('editType'), label: 'Способ редактирования', control: 'select', options: EDIT_TYPE },
							{ path: p('choiceMode'), label: 'Способ выбора', control: 'select', options: CHOICE_MODE, rebuilds: true },
							{ path: p('quickChoice'), label: 'Быстрый выбор', control: 'check' },
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[
							['defaultObjectForm', 'Основная форма объекта'],
							['defaultListForm', 'Основная форма списка'],
							['defaultChoiceForm', 'Основная форма выбора'],
						],
						[
							['auxiliaryObjectForm', 'Дополнительная форма объекта'],
							['auxiliaryListForm', 'Дополнительная форма списка'],
							['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
						],
					),
				],
			});
			break;
		}

		case 'chartOfCharacteristicTypes':
		case 'chartOfAccounts':
		case 'chartOfCalculationTypes': {
			const isChChar = desc.kind === 'chartOfCharacteristicTypes';
			const isChAcc = desc.kind === 'chartOfAccounts';
			const isChCalc = desc.kind === 'chartOfCalculationTypes';
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { inputField: true, dataHistory: true, lockFields: lockCandidates, basedOn: true }),
				],
			});
			const dataGroups: MetadataEditGroup[] = [
				{
					id: 'grp_code_desc',
					title: 'Код и наименование',
					fields: [
						{ path: p('codeLength'), label: 'Длина кода', control: 'number', rebuilds: true },
						...(isChCalc ? [{ path: p('codeType'), label: 'Тип кода', control: 'select' as const, options: NUMBER_TYPE, rebuilds: true }] : []),
						...(!isChAcc ? [{ path: p('codeAllowedLength'), label: 'Допустимая длина кода', control: 'select' as const, options: ALLOWED_LENGTH }] : []),
						{ path: p('descriptionLength'), label: 'Длина наименования', control: 'number' },
						...(!isChCalc ? [{ path: p('checkUnique'), label: 'Контроль уникальности', control: 'check' as const }] : []),
						...(isChChar ? [{ path: p('autonumbering'), label: 'Автонумерация', control: 'check' as const }] : []),
						...(isChAcc ? [{ path: p('autoOrderByCode'), label: 'Автоупорядочивание по коду', control: 'check' as const }, { path: p('orderLength'), label: 'Длина порядка', control: 'number' as const }] : []),
						{ path: p('predefinedDataUpdate'), label: 'Обновление предопределенных данных', control: 'select', options: PREDEFINED_DATA_UPDATE },
					],
				},
			];
			if (isChChar) {
				dataGroups.push(
					{ id: 'grp_val_type', title: 'Данные', fields: [{ path: p('type'), label: 'Тип значения', control: 'type', rebuilds: true }] },
					{
						id: 'grp_hierarchy',
						title: 'Иерархия',
						fields: [
							{ path: p('hierarchical'), label: 'Иерархический', control: 'check', rebuilds: true },
							{ path: p('foldersOnTop'), label: 'Размещать группы сверху', control: 'check' },
						],
					},
				);
			}
			if (isChAcc) {
				dataGroups.push({
					id: 'grp_subconto',
					title: 'Субконто',
					fields: [
						{
							path: p('extDimensionTypes'),
							label: 'Виды субконто',
							control: 'select',
							clearable: true,
							options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('ChartOfCharacteristicTypes', ctx.characteristicTypeNames ?? [])],
							rebuilds: true,
						},
						{ path: p('maxExtDimensionCount'), label: 'Максимальное количество субконто', control: 'number' },
					],
				});
			}
			if (isChCalc) {
				dataGroups.push({
					id: 'grp_calc',
					title: 'Расчёт',
					fields: [
						{
							path: p('dependenceOnCalculationTypes'),
							label: 'Зависимость от базы',
							control: 'select',
							options: opts(['DONT_USE', 'Не зависит'], ['ON_ACTION_PERIOD', 'По периоду действия'], ['ON_REGISTRATION_PERIOD', 'По периоду регистрации']),
							rebuilds: true,
						},
						{
							path: p('baseCalculationTypes'),
							label: 'Базовые виды расчёта',
							control: 'refList',
							options: namedRefOptions('ChartOfCalculationTypes', ctx.calculationTypeNames ?? []),
						},
					],
				});
			}
			dataGroups.push({
				id: 'grp_choice',
				title: 'Поле ввода',
				fields: [
					{ path: p('editType'), label: 'Способ редактирования', control: 'select', options: EDIT_TYPE },
					{ path: p('choiceMode'), label: 'Способ выбора', control: 'select', options: CHOICE_MODE, rebuilds: true },
					{ path: p('quickChoice'), label: 'Быстрый выбор', control: 'check' },
				],
			});
			tabs.push({ id: 'edit_data', title: 'Данные', sectionKey: 'Data', kind: 'scalar', groups: dataGroups });
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						isChChar
							? [
									['defaultObjectForm', 'Основная форма объекта'],
									['defaultFolderForm', 'Основная форма группы'],
									['defaultListForm', 'Основная форма списка'],
									['defaultChoiceForm', 'Основная форма выбора'],
									['defaultFolderChoiceForm', 'Основная форма выбора группы'],
								]
							: [
									['defaultObjectForm', 'Основная форма объекта'],
									['defaultListForm', 'Основная форма списка'],
									['defaultChoiceForm', 'Основная форма выбора'],
								],
						isChChar
							? [
									['auxiliaryObjectForm', 'Дополнительная форма объекта'],
									['auxiliaryFolderForm', 'Дополнительная форма группы'],
									['auxiliaryListForm', 'Дополнительная форма списка'],
									['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
									['auxiliaryFolderChoiceForm', 'Дополнительная форма выбора группы'],
								]
							: [
									['auxiliaryObjectForm', 'Дополнительная форма объекта'],
									['auxiliaryListForm', 'Дополнительная форма списка'],
									['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
								],
					),
				],
			});
			break;
		}

		case 'businessProcess':
		case 'task': {
			const isBp = desc.kind === 'businessProcess';
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { inputField: true, dataHistory: true, lockFields: lockCandidates, basedOn: true }),
				],
			});
			const dataFields: MetadataEditField[] = [
				{ path: p('numberType'), label: 'Тип номера', control: 'select', options: NUMBER_TYPE, rebuilds: true },
				{ path: p('numberLength'), label: 'Длина номера', control: 'number', rebuilds: true },
				{ path: p('numberAllowedLength'), label: 'Допустимая длина номера', control: 'select', options: ALLOWED_LENGTH },
				...(isBp ? [{ path: p('numberPeriodicity'), label: 'Периодичность', control: 'select' as const, options: NUMBER_PERIODICITY }] : []),
				{ path: p('checkUnique'), label: 'Контроль уникальности', control: 'check' },
				{ path: p('autonumbering'), label: 'Автонумерация', control: 'check' },
				{ path: p('editType'), label: 'Способ редактирования', control: 'select', options: EDIT_TYPE },
			];
			if (isBp) {
				dataFields.push({
					path: p('task'),
					label: 'Задача',
					control: 'select',
					clearable: true,
					options: [{ value: '', label: '(не задана)' }, ...namedRefOptions('Task', ctx.taskNames ?? [])],
				});
			} else {
				dataFields.push(
					{
						path: p('addressing'),
						label: 'Адресация',
						control: 'select',
						clearable: true,
						options: [{ value: '', label: '(не задана)' }, ...namedRefOptions('InformationRegister', ctx.informationRegisterNames ?? [])],
					},
					{
						path: p('currentPerformer'),
						label: 'Текущий исполнитель',
						control: 'select',
						clearable: true,
						options: [{ value: '', label: '(не задан)' }, ...namedRefOptions('SessionParameter', ctx.sessionParameterNames ?? [])],
					},
					{
						path: p('taskNumberAutoPrefix'),
						label: 'Автопрефикс номера задачи',
						control: 'select',
						options: opts(['DONT_USE', 'Не использовать'], ['BUSINESS_PROCESS_NUMBER', 'Номер бизнес-процесса']),
					},
				);
			}
			tabs.push({
				id: 'edit_data',
				title: 'Данные',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [{ id: 'grp_bp_task', title: 'Нумерация', fields: dataFields }],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[
							['defaultObjectForm', 'Основная форма объекта'],
							['defaultListForm', 'Основная форма списка'],
							['defaultChoiceForm', 'Основная форма выбора'],
						],
						[
							['auxiliaryObjectForm', 'Дополнительная форма объекта'],
							['auxiliaryListForm', 'Дополнительная форма списка'],
							['auxiliaryChoiceForm', 'Дополнительная форма выбора'],
						],
					),
				],
			});
			break;
		}

		case 'documentJournal': {
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [
					{ id: 'grp_main', title: 'Основные', fields: buildBasicMdObjectFields(dto.objectBelonging) },
					...buildBasicDbObjectGroups(block, desc, ctx, { noObjectPresentation: true }),
				],
			});
			tabs.push({
				id: 'edit_registered',
				title: 'Регистрируемые документы',
				sectionKey: 'Data',
				kind: 'scalar',
				groups: [
					{
						id: 'grp_registered',
						title: 'Регистрируемые документы',
						fields: [
							{
								path: p('registeredDocuments'),
								label: 'Регистрируемые документы',
								control: 'refList',
								options: namedRefOptions('Document', ctx.documentNames ?? []),
							},
						],
					},
				],
			});
			tabs.push({
				id: 'edit_forms',
				title: 'Формы',
				sectionKey: 'Forms',
				kind: 'scalar',
				groups: [
					buildFormsGroup(
						block,
						desc.objectType,
						internalName,
						formNames,
						commonFormNames,
						[['defaultForm', 'Основная форма']],
						[['auxiliaryForm', 'Дополнительная форма']],
					),
				],
			});
			break;
		}

		case 'commonTemplate': {
			const mainFields: MetadataEditField[] = [
				...buildBasicMdObjectFields(dto.objectBelonging),
				{
					path: p('templateType'),
					label: 'Тип макета',
					control: 'select',
					options: TEMPLATE_TYPE_OPTIONS,
				},
				{
					path: 'openTemplate',
					label: 'Открыть макет',
					control: 'action',
				},
			];
			tabs.push({
				id: 'edit_main',
				title: 'Основные',
				sectionKey: 'Main',
				kind: 'scalar',
				groups: [{ id: 'grp_main', title: 'Основные', fields: mainFields }],
			});
			break;
		}

		default: {
			// Универсальная композитная сборка для всех остальных 35+ видов МД
			const mainFields: MetadataEditField[] = buildBasicMdObjectFields(dto.objectBelonging);
			const specificFields: MetadataEditField[] = [];
			if (desc.traits.includes('typed')) {
				specificFields.push(...buildTypedFeatureFields(block));
			}
			if (desc.kind === 'language') {
				specificFields.push({ path: p('languageCode'), label: 'Код языка', control: 'text' });
			}
			if (desc.kind === 'httpService') {
				specificFields.push({ path: p('rootURL'), label: 'Корневой URL', control: 'text' });
			}
			if (desc.kind === 'webService') {
				specificFields.push(
					{ path: p('namespace'), label: 'URI пространства имён', control: 'text' },
					{ path: p('reuseSessions'), label: 'Повторное использование сеансов', control: 'select', options: opts(['DONT_USE', 'Не использовать'], ['USE', 'Использовать'], ['AUTO', 'Авто']) },
					{ path: p('sessionMaxAge'), label: 'Время жизни сеанса, сек', control: 'number' },
				);
			}
			if (desc.kind === 'eventSubscription') {
				specificFields.push(
					{ path: p('event'), label: 'Событие', control: 'text' },
					{ path: p('handler'), label: 'Обработчик', control: 'text' },
				);
			}
			if (desc.kind === 'scheduledJob') {
				specificFields.push(
					{ path: p('methodName'), label: 'Имя метода', control: 'text' },
					{ path: p('predefined'), label: 'Предопределённое', control: 'check' },
					{ path: p('use'), label: 'Использование', control: 'check' },
					{ path: p('restartCountOnFailure'), label: 'Количество повторов при сбое', control: 'number' },
					{ path: p('restartIntervalOnFailure'), label: 'Интервал повтора при сбое', control: 'number' },
				);
			}
			if (desc.kind === 'subsystem') {
				specificFields.push(
					{ path: p('includeHelpInContents'), label: 'Включать в содержание справки', control: 'check' },
					{ path: p('includeInCommandInterface'), label: 'Включать в командный интерфейс', control: 'check' },
					{ path: p('useOneCommand'), label: 'Использовать одну команду', control: 'check' },
					{ path: p('explanation'), label: 'Пояснение', control: 'localString' },
				);
			}
			if (desc.kind === 'commonCommand') {
				specificFields.push(
					{ path: p('group'), label: 'Группа', control: 'text' },
					{ path: p('representation'), label: 'Отображение', control: 'select', options: opts(['AUTO', 'Авто'], ['PICTURE', 'Картинка'], ['TEXT', 'Текст'], ['PICTURE_AND_TEXT', 'Картинка и текст']) },
					{ path: p('modifiesData'), label: 'Изменяет данные', control: 'check' },
					{ path: p('includeHelpInContents'), label: 'Включать в содержание справки', control: 'check' },
				);
			}
			if (desc.kind === 'commonPicture') {
				specificFields.push(
					{ path: p('availabilityForChoice'), label: 'Доступность для выбора', control: 'check' },
					{ path: p('availabilityForAppearance'), label: 'Доступность для оформления', control: 'check' },
				);
			}
			if (desc.kind === 'role') {
				specificFields.push({ path: p('setForNewObjects'), label: 'Устанавливать права для новых объектов', control: 'check' });
			}
			if (desc.kind === 'documentNumerator') {
				specificFields.push(
					{ path: p('numberType'), label: 'Тип номера', control: 'select', options: NUMBER_TYPE },
					{ path: p('numberLength'), label: 'Длина номера', control: 'number' },
					{ path: p('numberAllowedLength'), label: 'Допустимая длина номера', control: 'select', options: ALLOWED_LENGTH },
					{ path: p('numberPeriodicity'), label: 'Периодичность', control: 'select', options: NUMBER_PERIODICITY },
					{ path: p('checkUnique'), label: 'Контроль уникальности', control: 'check' },
				);
			}
			if (desc.kind === 'functionalOption') {
				specificFields.push(
					{ path: p('location'), label: 'Хранение', control: 'text' },
					{ path: p('privilegedGetMode'), label: 'Привилегированный режим при получении', control: 'check' },
				);
			}
			const groups: MetadataEditGroup[] = [{ id: 'grp_main', title: 'Основные', fields: mainFields }];
			if (specificFields.length > 0) {
				groups.push({ id: 'grp_specific', title: 'Основные', fields: specificFields });
			}
			if (desc.defaultModules.length > 0) {
				groups.push({
					id: 'grp_modules',
					title: 'Модули',
					fields: desc.defaultModules.map((mod) => ({
						path: p(mod === 'Module.bsl' ? 'module' : mod === 'ManagerModule.bsl' ? 'managerModule' : mod === 'RecordSetModule.bsl' ? 'recordSetModule' : 'commandModule'),
						label: mod === 'Module.bsl' ? 'Модуль' : mod === 'ManagerModule.bsl' ? 'Модуль менеджера' : mod === 'RecordSetModule.bsl' ? 'Модуль набора записей' : 'Модуль команды',
						control: 'moduleLink' as const,
					})),
				});
			}
			if (dto.scalars && dto.scalarMeta && !desc.bridgeKey) {
				const consumed = new Set(specificFields.map((f) => f.path.slice(f.path.lastIndexOf('.') + 1)));
				const extraScalars: Record<string, unknown> = {};
				const extraMeta: Record<string, ScalarPropertyMeta> = {};
				for (const [k, m] of Object.entries(dto.scalarMeta)) {
					if (!consumed.has(k) && k in dto.scalars) {
						extraScalars[k] = dto.scalars[k];
						extraMeta[k] = { type: m.kind };
					}
				}
				const extraGroups = buildScalarGroups(
					extraScalars,
					extraMeta,
					sectionTitleByKey,
					(_prop, val) => val,
					ctx.scalarRefOptions ?? {},
				);
				groups.push(...extraGroups);
			}
			tabs.push({ id: 'edit_main', title: 'Основные', sectionKey: 'Main', kind: 'scalar', groups });
			break;
		}
	}

	// Дополняем секциями состава (childTable)
	const childTabs = buildChildSectionTabs(desc);
	for (const ct of childTabs) {
		tabs.push(ct);
	}

	// Стандартные реквизиты
	if (desc.hasStandardAttributes || ctx.hasStandardAttributes || (dto.standardAttributes && dto.standardAttributes.length > 0)) {
		tabs.push({
			id: 'edit_standard_attributes',
			title: 'Стандартные реквизиты',
			sectionKey: 'StandardAttributes',
			kind: 'standardAttributes',
			groups: [
				{
					id: 'grp_std_attrs',
					title: 'Стандартные реквизиты',
					fields: [{ path: 'standardAttributes', label: 'Стандартные реквизиты', control: 'standardAttributes' }],
				},
			],
		});
	}

	// Матрица состава (Подсистемы, Планы обмена, Общие реквизиты, Функциональные опции, Критерии отбора, Последовательности)
	if (desc.hasContentMatrix) {
		tabs.push({
			id: 'edit_content',
			title: 'Состав',
			sectionKey: 'Content',
			kind: 'content',
			groups: [
				{
					id: 'grp_content',
					title: 'Состав',
					fields: [{ path: 'contentMembers', label: 'Состав', control: 'contentMatrix' }],
				},
			],
		});
	}

	return tabs;
}

/**
 * Строит полную спецификацию вкладок объекта метаданных 1C:EDT.
 */
export function buildEdtObjectTabs(dto: MdObjectPropertiesDto, ctx: EdtSchemaContext = {}): MetadataEditTabSpec[] {
	const desc = resolveEdtObjectDescriptor(dto.kind) ?? EDT_OBJECT_DESCRIPTORS.catalog;
	const baseTabs = buildSpecializedTabs(desc, dto, ctx);
	const enumDict = ctx.enums ?? getEdtObjectEnums();
	const enumLabels = getEdtEnumLabels();
	const labelsObj: EnumValueLabels = ctx.labels ?? {
		values: enumLabels.all,
		byProperty: enumLabels.byProperty,
		objectKinds: mdObjectKindLabels(),
	};
	let tabs = applyEnumDictionary(baseTabs, enumDict, labelsObj);
	if (ctx.refTypes) {
		tabs = applyTypeOptions(tabs, ctx.refTypes, mdObjectKindLabels());
	}
	tabs = ensureCurrentSelectValues(tabs, dto as unknown as Record<string, unknown>, labelsObj);
	const states = propertyStatesOf(dto);
	const extendable = extendableOf(dto);
	if (states || extendable) {
		tabs = withPropertyStates(tabs, states, extendable);
	}
	return tabs;
}

/**
 * Строит вкладки редактора корневого объекта `Configuration.mdo` (Основная конфигурация + CFE расширение).
 */
export function buildEdtConfigurationTabs(dto: ConfigurationPropertiesDto, ctx: EdtSchemaContext = {}): MetadataEditTabSpec[] {
	const isCfe = ctx.isExtension ?? dto.objectBelonging === 'Adopted';
	const mainFields: MetadataEditField[] = [
		{ path: 'name', label: 'Имя', control: 'text', readonly: true },
		{ path: 'synonym', label: 'Синоним', control: 'localString' },
		{ path: 'comment', label: 'Комментарий', control: 'text' },
		{ path: 'defaultRunMode', label: 'Основной режим запуска', control: 'select', rebuilds: true },
		{ path: 'scriptVariant', label: 'Вариант встроенного языка', control: 'select' },
		{ path: 'usePurposes', label: 'Назначения использования', control: 'multiEnum', rebuilds: true },
		{ path: 'defaultRoles', label: 'Основные роли', control: 'refList' },
		{ path: 'defaultLanguage', label: 'Основной язык', control: 'ref' },
	];

	const tabs: MetadataEditTabSpec[] = [
		{
			id: 'cfg_main',
			title: 'Основные',
			sectionKey: 'Main',
			kind: 'scalar',
			groups: [
				{ id: 'grp_cfg_main', title: 'Основные', fields: mainFields },
				...(isCfe
					? [
							{
								id: 'grp_cfg_cfe',
								title: 'Расширение (CFE)',
								fields: [
									{ path: 'objectBelonging', label: 'Принадлежность объекта', control: 'text' as const, readonly: true },
									{ path: 'namePrefix', label: 'Префикс', control: 'text' as const },
									{
										path: 'configurationExtensionPurpose',
										label: 'Назначение расширения конфигурации',
										control: 'select' as const,
									},
									{
										path: 'configurationExtensionCompatibilityMode',
										label: 'Режим совместимости расширения конфигурации',
										control: 'select' as const,
									},
									{
										path: 'keepMappingToExtendedConfigurationObjectsByIDs',
										label: 'Сохранять соответствие расширяемым объектам по внутренним идентификаторам',
										control: 'check' as const,
									},
								],
							},
						]
					: []),
				{
					id: 'grp_cfg_modules',
					title: 'Модули',
					fields: [
						{ path: 'managedApplicationModule', label: 'Модуль управляемого приложения', control: 'moduleLink' },
						{ path: 'ordinaryApplicationModule', label: 'Модуль обычного приложения', control: 'moduleLink' },
						{ path: 'sessionModule', label: 'Модуль сеанса', control: 'moduleLink' },
						{ path: 'externalConnectionModule', label: 'Модуль внешнего соединения', control: 'moduleLink' },
					],
				},
			],
		},
		{
			id: 'cfg_presentation',
			title: 'Представление',
			sectionKey: 'Presentation',
			kind: 'scalar',
			groups: [
				{
					id: 'grp_cfg_pres',
					title: 'Представление',
					fields: [
						{ path: 'caption', label: 'Заголовок', control: 'localString' },
						{ path: 'shortCaption', label: 'Краткий заголовок', control: 'localString' },
						{ path: 'briefInformation', label: 'Краткая информация', control: 'textarea' },
						{ path: 'detailedInformation', label: 'Подробная информация', control: 'textarea' },
						{ path: 'copyright', label: 'Авторские права', control: 'textarea' },
						{ path: 'vendorInformationAddress', label: 'Адрес информации о поставщике', control: 'text' },
						{ path: 'configurationInformationAddress', label: 'Адрес информации о конфигурации', control: 'text' },
						{ path: 'defaultStyle', label: 'Основной стиль', control: 'ref' },
					],
				},
			],
		},
		{
			id: 'cfg_development',
			title: 'Разработка',
			sectionKey: 'Development',
			kind: 'scalar',
			groups: [
				{
					id: 'grp_cfg_dev',
					title: 'Разработка',
					fields: [
						{ path: 'vendor', label: 'Поставщик', control: 'text' },
						{ path: 'version', label: 'Версия', control: 'text' },
						{ path: 'updateCatalogAddress', label: 'Адрес каталога обновлений', control: 'text' },
					],
				},
			],
		},
		{
			id: 'cfg_compatibility',
			title: 'Совместимость',
			sectionKey: 'Compatibility',
			kind: 'scalar',
			groups: [
				{
					id: 'grp_cfg_compat',
					title: 'Совместимость',
					fields: [
						{ path: 'dataLockControlMode', label: 'Режим управления блокировкой данных', control: 'select' },
						{ path: 'objectAutonumerationMode', label: 'Режим автонумерации объектов', control: 'select' },
						{ path: 'modalityUseMode', label: 'Режим использования модальности', control: 'select' },
						{
							path: 'synchronousPlatformExtensionAndAddInCallUseMode',
							label: 'Режим использования синхронных вызовов расширений платформы и внешних компонент',
							control: 'select',
						},
						{
							path: 'synchronousExtensionAndAddInCallUseMode',
							label: 'Режим использования синхронных вызовов расширений и внешних компонент',
							control: 'select',
						},
						{ path: 'interfaceCompatibilityMode', label: 'Режим совместимости интерфейса', control: 'select', rebuilds: true },
						{ path: 'compatibilityMode', label: 'Режим совместимости', control: 'select', rebuilds: true },
						{ path: 'mainClientApplicationWindowMode', label: 'Режим основного окна клиентского приложения', control: 'select' },
						{ path: 'clientApplicationTheme', label: 'Тема клиентского приложения', control: 'select' },
						{ path: 'mainClientApplicationWindowInterfaceVariant', label: 'Вариант отображения основного окна клиентского приложения', control: 'select' },
						{ path: 'clientApplicationWindowsOpenVariant', label: 'Вариант открытия окон клиентского приложения', control: 'select' },
						{ path: 'version85InterfaceMigrationMode', label: 'Переход на интерфейс «Версия 8.5»', control: 'select' },
					],
				},
			],
		},
		{
			id: 'cfg_use',
			title: 'Использование',
			sectionKey: 'Use',
			kind: 'scalar',
			groups: [
				{
					id: 'grp_cfg_storages',
					title: 'Хранилища и формы',
					fields: [
						{ path: 'defaultReportAppearanceTemplate', label: 'Основной макет оформления отчётов', control: 'select' },
						{ path: 'binaryDataStorageMode', label: 'Режим хранилища двоичных данных', control: 'select' },
						{ path: 'databaseTablespacesUseMode', label: 'Режим использования табличных пространств', control: 'select' },
						{ path: 'binaryDataBlockStorageUseMode', label: 'Режим использования блочного хранения двоичных данных', control: 'select' },
					],
				},
			],
		},
	];

	// Преобразуем select-поля конфигурации по словарю перечислений (`configuration.*`)
	const enumDict = ctx.enums ?? getEdtObjectEnums();
	const enumLabels = getEdtEnumLabels();
	const labelsObj: EnumValueLabels = ctx.labels ?? { values: enumLabels.all, byProperty: enumLabels.byProperty };
	const prefixedDict: Record<string, readonly string[]> = {};
	for (const [k, v] of Object.entries(enumDict)) {
		if (k.startsWith('configuration.')) {
			prefixedDict[k.slice('configuration.'.length)] = v;
		}
	}
	let result = applyEnumDictionary(tabs, prefixedDict, labelsObj);
	result = ensureCurrentSelectValues(result, dto as unknown as Record<string, unknown>, labelsObj);
	if (isCfe && dto.propertyStates) {
		result = withPropertyStates(result, dto.propertyStates);
	}
	return result;
}

/**
 * Строит вкладки редактора внешних отчётов и внешних обработок (`ExternalReport` / `ExternalDataProcessor`).
 */
export function buildEdtExternalArtifactTabs(
	dto: ExternalArtifactPropertiesDto,
	ctx: EdtSchemaContext = {},
): MetadataEditTabSpec[] {
	const isReport = dto.kind === 'ExternalReport';
	const formOpts = formSelectOptions(
		dto.kind,
		dto.name,
		ctx.formNames ?? dto.forms.map((f) => f.name),
		ctx.commonFormNames ?? [],
	);
	const desc = resolveEdtObjectDescriptor(dto.kind) ?? EDT_OBJECT_DESCRIPTORS.externalDataProcessor;
	const tabs: MetadataEditTabSpec[] = [
		{
			id: 'edit_main',
			title: 'Основные',
			sectionKey: 'Main',
			kind: 'scalar',
			groups: [
				{
					id: 'grp_main',
					title: 'Основные',
					fields: [
						{ path: 'name', label: 'Имя', control: 'text', readonly: true },
						{ path: 'synonym', label: 'Синоним', control: 'localString' },
						{ path: 'comment', label: 'Комментарий', control: 'text' },
						{ path: 'defaultForm', label: 'Основная форма', control: 'select', clearable: true, options: formOpts },
					],
				},
				{
					id: 'grp_modules',
					title: 'Модули',
					fields: [{ path: 'objectModule', label: 'Модуль объекта', control: 'moduleLink' }],
				},
				{
					id: 'grp_help',
					title: 'Справочная информация',
					fields: [{ path: 'help', label: 'Справочная информация', control: 'action' }],
				},
			],
		},
		...buildChildSectionTabs(desc),
	];
	if (isReport) {
		tabs.push({
			id: 'edit_dcs',
			title: 'Схема компоновки данных',
			sectionKey: 'Templates',
			kind: 'dcs',
			groups: [
				{
					id: 'grp_dcs',
					title: 'Основная схема компоновки данных',
					fields: [{ path: 'mainDataCompositionSchema', label: 'Основная схема компоновки данных', control: 'action' }],
				},
			],
		});
	}
	return ensureCurrentSelectValues(tabs, dto as unknown as Record<string, unknown>);
}

/**
 * Строит вкладки для любого из 26 видов дочерних элементов объекта метаданных.
 */
export function buildEdtChildItemTabs(
	childKind: string,
	item: Record<string, unknown> = {},
	ownerContext?: { ownerKind?: string; ownerName?: string; mainDataCompositionSchema?: string },
): MetadataEditTabSpec[] {
	const desc = EDT_CHILD_DESCRIPTORS[childKind] ?? EDT_CHILD_DESCRIPTORS.attribute;
	const mainFields: MetadataEditField[] = [
		{ path: 'name', label: 'Имя', control: 'text', readonly: true },
		{ path: 'synonym', label: 'Синоним', control: 'localString' },
		{ path: 'comment', label: 'Комментарий', control: 'text' },
	];
	if (desc.hasType) {
		mainFields.push({ path: 'type', label: 'Тип', control: 'type', rebuilds: true });
	}
	const extraFields: MetadataEditField[] = [];
	if (childKind === 'attribute' || childKind === 'tabularAttribute' || childKind === 'dimension' || childKind === 'resource' || childKind === 'addressingAttribute' || childKind === 'standardAttribute') {
		extraFields.push(
			{ path: 'toolTip', label: 'Подсказка', control: 'localString' },
			{ path: 'fillChecking', label: 'Проверка заполнения', control: 'select', options: FILL_CHECKING },
			{ path: 'indexing', label: 'Индексировать', control: 'select', options: INDEXING },
			{ path: 'fullTextSearch', label: 'Полнотекстовый поиск', control: 'select', options: USE_DONT_USE },
			{ path: 'dataHistory', label: 'История данных', control: 'select', options: USE_DONT_USE },
		);
		if (childKind === 'dimension') {
			extraFields.push({ path: 'denyIncompleteValues', label: 'Запрет незаполненных значений', control: 'check' });
		}
		if (childKind === 'attribute') {
			extraFields.push({
				path: 'use',
				label: 'Использование',
				control: 'select',
				options: opts(['FOR_ITEM', 'Для элемента'], ['FOR_FOLDER', 'Для группы'], ['FOR_FOLDER_AND_ITEM', 'Для группы и элемента']),
			});
		}
	} else if (childKind === 'form') {
		extraFields.push(
			{ path: 'formType', label: 'Тип формы', control: 'select', options: opts(['MANAGED', 'Управляемая'], ['ORDINARY', 'Обычная']) },
			{ path: 'usePurposes', label: 'Назначения использования', control: 'text' },
			{ path: 'includeHelpInContents', label: 'Включать в содержание справки', control: 'check' },
			{ path: 'extendedPresentation', label: 'Расширенное представление', control: 'localString' },
			{ path: 'explanation', label: 'Пояснение', control: 'localString' },
		);
	} else if (childKind === 'template') {
		extraFields.push(
			{ path: 'templateType', label: 'Тип макета', control: 'select', options: TEMPLATE_TYPE_OPTIONS },
			{ path: 'openTemplate', label: 'Открыть макет', control: 'action' },
		);
		const ownerKindNorm = String(ownerContext?.ownerKind ?? '').toLowerCase();
		const isReportOwner = ownerKindNorm === 'report' || ownerKindNorm === 'externalreport';
		const tplTypeRaw = String(item.templateType ?? (item.scalars as Record<string, unknown> | undefined)?.templateType ?? '').toUpperCase();
		const isDcsTemplate = tplTypeRaw === 'DATA_COMPOSITION_SCHEMA' || tplTypeRaw === 'DATACOMPOSITIONSCHEMA';
		if (isReportOwner || isDcsTemplate || ownerContext?.mainDataCompositionSchema) {
			extraFields.push(
				{ path: 'isMainDataCompositionSchema', label: 'Основная СКД отчёта', control: 'check', readonly: true },
				{ path: 'setMainDataCompositionSchema', label: 'Назначить основной СКД', control: 'action' },
			);
		}
	} else if (childKind === 'command') {
		extraFields.push(
			{ path: 'group', label: 'Группа', control: 'text' },
			{ path: 'representation', label: 'Отображение', control: 'select', options: opts(['AUTO', 'Авто'], ['PICTURE', 'Картинка'], ['TEXT', 'Текст'], ['PICTURE_AND_TEXT', 'Картинка и текст']) },
			{ path: 'modifiesData', label: 'Изменяет данные', control: 'check' },
			{ path: 'shortcut', label: 'Сочетание клавиш', control: 'text' },
		);
	} else if (childKind === 'urlTemplate') {
		extraFields.push({ path: 'template', label: 'Шаблон URL', control: 'text' });
	} else if (childKind === 'httpMethod') {
		extraFields.push(
			{ path: 'httpMethod', label: 'HTTP метод', control: 'text' },
			{ path: 'handler', label: 'Обработчик', control: 'text' },
		);
	} else if (childKind === 'operation') {
		extraFields.push(
			{ path: 'procedureName', label: 'Имя процедуры', control: 'text' },
			{ path: 'nillable', label: 'Возможно пустое значение', control: 'check' },
		);
	} else if (childKind === 'table' || childKind === 'cube' || childKind === 'dimensionTable' || childKind === 'tableField' || childKind === 'function') {
		extraFields.push({ path: 'nameInDataSource', label: 'Имя в источнике данных', control: 'text' });
	}

	const groups: MetadataEditGroup[] = [{ id: 'child_main_grp', title: 'Основные', fields: mainFields }];
	if (extraFields.length > 0) {
		groups.push({ id: 'child_use_grp', title: 'Использование', fields: extraFields });
	}
	let tabs: MetadataEditTabSpec[] = [{ id: 'child_main', title: desc.titleRu, groups }];
	const states = propertyStatesOf(item);
	const extendable = extendableOf(item);
	if (states || extendable) {
		tabs = withPropertyStates(tabs, states, extendable);
	}
	return tabs;
}

function readPath(source: unknown, dotPath: string): unknown {
	let current: unknown = source;
	for (const part of dotPath.split('.')) {
		if (typeof current !== 'object' || current === null) {
			return undefined;
		}
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function writePath(target: Record<string, unknown>, dotPath: string, value: unknown): void {
	const parts = dotPath.split('.');
	let current: Record<string, unknown> = target;
	for (const part of parts.slice(0, -1)) {
		const next = current[part];
		if (typeof next !== 'object' || next === null) {
			const created: Record<string, unknown> = {};
			current[part] = created;
			current = created;
		} else {
			current = next as Record<string, unknown>;
		}
	}
	current[parts[parts.length - 1]] = value;
}

function propertyOf(field: MetadataEditField): string {
	return field.path.slice(field.path.lastIndexOf('.') + 1);
}

function orderGroupFields(title: string, fields: readonly MetadataEditField[]): MetadataEditField[] {
	const order = GROUP_FIELD_ORDER[title];
	if (!order) {
		return [...fields];
	}
	const rank = (field: MetadataEditField): number => {
		const index = order.indexOf(propertyOf(field));
		return index === -1 ? order.length : index;
	};
	return fields
		.map((field, index) => ({ field, index }))
		.sort((a, b) => rank(a.field) - rank(b.field) || a.index - b.index)
		.map((item) => item.field);
}

function canonicalGroup(field: MetadataEditField): string | undefined {
	if (field.control === 'moduleLink') {
		return 'Модули';
	}
	return PROPERTY_GROUP[propertyOf(field)];
}

/** Раскладывает группы по каноническому порядку вкладок, сохраняя порядок полей. */
export function normalizeTabLayout(tabs: readonly MetadataEditTabSpec[]): MetadataEditTabSpec[] {
	const byTitle = new Map<string, MetadataEditField[]>();
	const seen = new Set<string>();
	const put = (title: string, field: MetadataEditField): void => {
		if (field.path.length > 0) {
			if (seen.has(field.path)) {
				return;
			}
			seen.add(field.path);
		}
		const list = byTitle.get(title) ?? [];
		list.push(field);
		byTitle.set(title, list);
	};
	for (const tab of tabs) {
		for (const group of tab.groups) {
			for (const field of group.fields) {
				put(canonicalGroup(field) ?? group.title, field);
			}
		}
	}

	const out: MetadataEditTabSpec[] = [];
	for (const tab of TAB_LAYOUT) {
		const groups: MetadataEditGroup[] = [];
		for (const title of tab.groups) {
			const fields = byTitle.get(title);
			if (fields && fields.length > 0) {
				groups.push({ title, fields: orderGroupFields(title, fields) });
				byTitle.delete(title);
			}
		}
		if (groups.length > 0) {
			out.push({ id: tab.id, title: tab.title, ...(tab.sectionKey ? { sectionKey: tab.sectionKey } : {}), groups });
		}
	}
	const unknown = [...byTitle.entries()].filter(([, fields]) => fields.length > 0);
	if (unknown.length > 0) {
		const main = out.find((tab) => tab.id === 'edit_main');
		const groups = unknown.map(([title, fields]) => ({ title, fields }));
		if (main) {
			out[out.indexOf(main)] = { ...main, groups: [...main.groups, ...groups] };
		} else {
			out.unshift({ id: 'edit_main', title: 'Основные', sectionKey: 'Main', groups });
		}
	}
	return out;
}

/** Применяет словарь допустимых значений перечислений и их подписи к полям типа `select`. */
export function applyEnumDictionary(
	tabs: readonly MetadataEditTabSpec[],
	dictionary: MetadataEnumDictionary,
	labels: EnumValueLabels = {},
): MetadataEditTabSpec[] {
	return tabs.map((tab) => ({
		...tab,
		groups: tab.groups.map((group) => ({
			...group,
			fields: group.fields.map((field) => {
				if (field.control !== 'select') {
					return field;
				}
				const known = dictionary[field.path];
				if (!known) {
					return (field.options ?? []).length > 0 ? field : { ...field, control: 'text' as const };
				}
				const fromSpec = (field.options ?? []).filter(
					(option) => option.value === '' || known.includes(option.value),
				);
				const labelled = new Set(fromSpec.map((option) => option.value));
				const propKey = field.path.slice(field.path.lastIndexOf('.') + 1);
				const rest = known
					.filter((value) => !labelled.has(value))
					.map((value) => ({ value, label: labelOf(labels, propKey, value) }));
				return { ...field, options: [...fromSpec, ...rest] };
			}),
		})),
	}));
}

/** Подставляет список примитивов и ссылочных типов конфигурации в поля `control === 'type'`. */
export function applyTypeOptions(
	tabs: readonly MetadataEditTabSpec[],
	refTypes: MetadataRefTypeDictionary,
	kindLabels: Readonly<Record<string, string>> = {},
): MetadataEditTabSpec[] {
	const refOptions: MetadataEditOption[] = [];
	for (const [objectType, types] of Object.entries(refTypes)) {
		const hint = kindLabels[objectType] ?? objectType;
		for (const t of types) {
			refOptions.push({ value: t, label: refTypeName(t), hint });
		}
	}
	if (refOptions.length === 0) {
		return [...tabs];
	}
	const options: MetadataEditOption[] = [
		...PRIMITIVE_TYPES.map((o) => ({ value: o.value, label: o.label })),
		...EDT_PRIMITIVE_TYPES.filter((e) => !PRIMITIVE_TYPES.some((p) => p.label === e.label)).map((o) => ({ value: o.value, label: o.label })),
		...refOptions,
	];
	return tabs.map((tab) => ({
		...tab,
		groups: tab.groups.map((group) => ({
			...group,
			fields: group.fields.map((field) => (field.control === 'type' ? { ...field, options } : field)),
		})),
	}));
}

/** Досыпает текущее значение из файла в список `options`, если его там нет. */
export function ensureCurrentSelectValues(
	tabs: readonly MetadataEditTabSpec[],
	props: Record<string, unknown>,
	labels: EnumValueLabels = {},
): MetadataEditTabSpec[] {
	return tabs.map((tab) => ({
		...tab,
		groups: tab.groups.map((group) => ({
			...group,
			fields: group.fields.map((field) => {
				if (field.control !== 'select' || !field.options) {
					return field;
				}
				const current = readPath(props, field.path);
				if (typeof current !== 'string' || current.length === 0) {
					return field;
				}
				if (field.options.some((option) => option.value === current)) {
					return field;
				}
				const property = field.path.slice(field.path.lastIndexOf('.') + 1);
				const known = labelOf(labels, property, current);
				const short = known !== current ? known : current.slice(current.lastIndexOf('.') + 1);
				return { ...field, options: [...field.options, { value: current, label: short, hint: 'из файла' }] };
			}),
		})),
	}));
}

/** Возвращает значения спеки, отсутствующие в словаре формата. */
export function findUnknownEnumValues(
	tabs: readonly MetadataEditTabSpec[],
	dictionary: MetadataEnumDictionary,
): string[] {
	const out: string[] = [];
	for (const tab of tabs) {
		for (const group of tab.groups) {
			for (const field of group.fields) {
				const known = dictionary[field.path];
				if (field.control !== 'select' || !known) {
					continue;
				}
				for (const option of field.options ?? []) {
					if (option.value !== '' && !known.includes(option.value)) {
						out.push(`${field.path}: ${option.value}`);
					}
				}
			}
		}
	}
	return out;
}

/** Строит группы скалярных свойств вида без выделенного моста. */
export function buildScalarGroups(
	scalars: Readonly<Record<string, unknown>>,
	meta: Readonly<Record<string, ScalarPropertyMeta>>,
	labelForName: (key: string) => string,
	labelForValue: (property: string, value: string) => string,
	refOptions: Readonly<Record<string, readonly MetadataEditOption[]>> = {},
): MetadataEditGroup[] {
	const byGroup = new Map<string, MetadataEditField[]>();
	for (const [name, description] of Object.entries(meta)) {
		if (name === 'ObjectBelonging' || name === 'objectBelonging' || !(name in scalars)) {
			continue;
		}
		const key = name.charAt(0).toLowerCase() + name.slice(1);
		const label = labelForName(key);
		const fieldPath = `scalars.${name}`;
		const refs = refOptions[name] ?? refOptions[key];
		let field: MetadataEditField;
		if (refs && refs.length > 0) {
			field = { path: fieldPath, label, control: 'select', options: refs, clearable: true };
		} else if (description.type === 'boolean') {
			field = { path: fieldPath, label, control: 'check' };
		} else if (description.type === 'number') {
			field = { path: fieldPath, label, control: 'number' };
		} else if (description.type === 'enum') {
			field = {
				path: fieldPath,
				label,
				control: 'select',
				options: (description.allowed ?? []).map((value) => ({ value, label: labelForValue(key, value) })),
			};
		} else {
			field = { path: fieldPath, label, control: 'text' };
		}
		const group = PROPERTY_GROUP[key] ?? 'Прочее';
		const list = byGroup.get(group) ?? [];
		list.push(field);
		byGroup.set(group, list);
	}
	return [...byGroup.entries()].map(([title, fields]) => ({ title, fields }));
}

/** Простые вкладки вида (для fallback или тестов). */
export function buildGenericEditTabs(
	objectType: string,
	sections: GenericSectionLists,
	scalarGroups: readonly MetadataEditGroup[] = [],
): MetadataEditTabSpec[] {
	const groups: MetadataEditGroup[] = [
		{
			title: 'Основные',
			fields: [
				{ path: 'internalName', label: 'Имя', control: 'text', readonly: true },
				{ path: 'synonym', label: 'Синоним', control: 'text' },
				{ path: 'comment', label: 'Комментарий', control: 'text' },
			],
		},
		...scalarGroups,
	];
	const known = METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[objectType] ?? [];
	if (known.includes('forms')) {
		groups.push({
			title: 'Формы',
			fields: [{ path: '', label: 'Формы объекта', control: 'staticList', items: sections.forms ?? [], itemsKind: 'objectForms' }],
		});
	}
	return [{ id: 'edit_main', title: 'Основные', sectionKey: 'Main', groups }];
}

/** Добавляет вкладку макетов к набору вкладок. */
export function withTemplatesTab(
	tabs: readonly MetadataEditTabSpec[],
	templateNames: readonly string[],
): MetadataEditTabSpec[] {
	return [
		...tabs,
		{
			id: 'edit_templates',
			title: 'Макеты',
			sectionKey: 'Templates',
			kind: 'templates',
			groups: [
				{
					title: 'Макеты',
					fields: [{ path: '', label: 'Макеты объекта', control: 'staticList', items: templateNames }],
				},
			],
		},
	];
}

const READONLY_CONTROLS = new Set(['moduleLink', 'staticList', 'action', 'childTable', 'contentMatrix', 'standardAttributes', 'codePreview']);

/**
 * Переносит в глубокую копию `rawProps` только редактируемые скалярные поля согласно спеке.
 */
export function applyEditedScalars(
	rawProps: Record<string, unknown>,
	edited: unknown,
	tabs: readonly MetadataEditTabSpec[],
): Record<string, unknown> {
	const result = structuredClone(rawProps);
	if (typeof edited !== 'object' || edited === null) {
		return result;
	}
	for (const tab of tabs) {
		for (const group of tab.groups) {
			for (const field of group.fields) {
				if (field.readonly || !field.path || READONLY_CONTROLS.has(field.control)) {
					continue;
				}
				const incoming = readPath(edited, field.path);
				if (incoming === undefined) {
					continue;
				}
				if (field.control === 'number') {
					const num = typeof incoming === 'number' ? incoming : Number(incoming);
					if (Number.isFinite(num)) {
						writePath(result, field.path, num);
					}
					continue;
				}
				if (field.control === 'check') {
					writePath(result, field.path, typeof incoming === 'boolean' ? incoming : String(incoming).toLowerCase() === 'true');
					continue;
				}
				if (field.control === 'refList') {
					if (Array.isArray(incoming)) {
						writePath(
							result,
							field.path,
							incoming.map((x) => String(x).trim()).filter(Boolean),
						);
					}
					continue;
				}
				if (field.control === 'select') {
					const valStr = typeof incoming === 'string' ? incoming : String(incoming);
					const allowed = field.options?.map((o) => o.value);
					if (!allowed || allowed.length === 0 || allowed.includes(valStr) || (field.clearable && valStr === '')) {
						writePath(result, field.path, valStr);
					}
					continue;
				}
				writePath(result, field.path, incoming);
			}
		}
	}
	return result;
}

/**
 * Вкладки объекта для нативного редактора свойств 1C:EDT.
 */
export function objectPaletteTabs(
	props: unknown,
	structure: unknown,
	internalName: string,
	enums: unknown,
): readonly MetadataEditTabSpec[] {
	if (!props || typeof props !== 'object') {
		return [];
	}
	const dto = props as MdObjectPropertiesDto;
	const struct = (structure && typeof structure === 'object' ? structure : undefined) as MdObjectStructureDto | undefined;
	return buildEdtObjectTabs(dto, {
		internalName: internalName || dto.internalName,
		formNames: struct?.forms?.map((f) => f.name) ?? dto.forms?.map((f) => f.name) ?? [],
		commandNames: struct?.commands ?? dto.commands?.map((c) => c.name) ?? [],
		templateNames: struct?.templates?.map((t) => t.name) ?? dto.templates?.map((t) => t.name) ?? [],
		enums: (enums && typeof enums === 'object' ? enums : undefined) as MetadataEnumDictionary | undefined,
	});
}

export { PROPERTY_STATE_MARKS };
