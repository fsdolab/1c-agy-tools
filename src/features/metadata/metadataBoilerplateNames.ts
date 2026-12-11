/**
 * Имена «болванок» новых объектов МД — в духе эталонных голых объектов выгрузки:
 * `samples-1c-platform/snapshots/<версия>/cf-bare-objects/` (например `Catalogs/Справочник1.xml`).
 * @module metadataBoilerplateNames
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { MdSparrowRuntime } from './mdSparrowBootstrap';
import { runMdSparrowParamsRead } from './mdSparrowParams';

/** Префикс имени первого/следующего справочника по снапшоту `Справочник1`, `Справочник2`, … */
export const CATALOG_BOILERPLATE_PREFIX = 'Справочник';

/** Как в `MdObjectAddType` / CLI `md-sparrow add-md-object --type`. */
export type MdBoilerplateCliKind =
	| 'CATALOG'
	| 'ENUM'
	| 'CONSTANT'
	| 'DOCUMENT'
	| 'REPORT'
	| 'DATA_PROCESSOR'
	| 'TASK'
	| 'CHART_OF_ACCOUNTS'
	| 'CHART_OF_CHARACTERISTIC_TYPES'
	| 'CHART_OF_CALCULATION_TYPES'
	| 'COMMON_MODULE'
	| 'SUBSYSTEM'
	| 'SESSION_PARAMETER'
	| 'EXCHANGE_PLAN'
	| 'COMMON_ATTRIBUTE'
	| 'COMMON_PICTURE'
	| 'DOCUMENT_NUMERATOR'
	| 'EXTERNAL_DATA_SOURCE'
	| 'ROLE'
	| 'INFORMATION_REGISTER'
	| 'ACCUMULATION_REGISTER'
	| 'ACCOUNTING_REGISTER'
	| 'CALCULATION_REGISTER'
	| 'BUSINESS_PROCESS'
	| 'DOCUMENT_JOURNAL'
	| 'SEQUENCE'
	| 'FILTER_CRITERION'
	| 'EVENT_SUBSCRIPTION'
	| 'SCHEDULED_JOB'
	| 'BOT'
	| 'FUNCTIONAL_OPTION'
	| 'FUNCTIONAL_OPTIONS_PARAMETER'
	| 'DEFINED_TYPE'
	| 'SETTINGS_STORAGE'
	| 'COMMON_COMMAND'
	| 'COMMAND_GROUP'
	| 'COMMON_FORM'
	| 'COMMON_TEMPLATE'
	| 'XDTO_PACKAGE'
	| 'WEB_SERVICE'
	| 'HTTP_SERVICE'
	| 'WS_REFERENCE'
	| 'INTEGRATION_SERVICE'
	| 'STYLE_ITEM'
	| 'STYLE'
	| 'LANGUAGE';

/** Тег в `Configuration.xml` / `cf-list-child-objects --tag`. */
export const MD_BOILERPLATE_KIND_TO_XML_TAG: Record<MdBoilerplateCliKind, string> = {
	CATALOG: 'Catalog',
	ENUM: 'Enum',
	CONSTANT: 'Constant',
	DOCUMENT: 'Document',
	REPORT: 'Report',
	DATA_PROCESSOR: 'DataProcessor',
	TASK: 'Task',
	CHART_OF_ACCOUNTS: 'ChartOfAccounts',
	CHART_OF_CHARACTERISTIC_TYPES: 'ChartOfCharacteristicTypes',
	CHART_OF_CALCULATION_TYPES: 'ChartOfCalculationTypes',
	COMMON_MODULE: 'CommonModule',
	SUBSYSTEM: 'Subsystem',
	SESSION_PARAMETER: 'SessionParameter',
	EXCHANGE_PLAN: 'ExchangePlan',
	COMMON_ATTRIBUTE: 'CommonAttribute',
	COMMON_PICTURE: 'CommonPicture',
	DOCUMENT_NUMERATOR: 'DocumentNumerator',
	EXTERNAL_DATA_SOURCE: 'ExternalDataSource',
	ROLE: 'Role',
	INFORMATION_REGISTER: 'InformationRegister',
	ACCUMULATION_REGISTER: 'AccumulationRegister',
	ACCOUNTING_REGISTER: 'AccountingRegister',
	CALCULATION_REGISTER: 'CalculationRegister',
	BUSINESS_PROCESS: 'BusinessProcess',
	DOCUMENT_JOURNAL: 'DocumentJournal',
	SEQUENCE: 'Sequence',
	FILTER_CRITERION: 'FilterCriterion',
	EVENT_SUBSCRIPTION: 'EventSubscription',
	SCHEDULED_JOB: 'ScheduledJob',
	BOT: 'Bot',
	FUNCTIONAL_OPTION: 'FunctionalOption',
	FUNCTIONAL_OPTIONS_PARAMETER: 'FunctionalOptionsParameter',
	DEFINED_TYPE: 'DefinedType',
	SETTINGS_STORAGE: 'SettingsStorage',
	COMMON_COMMAND: 'CommonCommand',
	COMMAND_GROUP: 'CommandGroup',
	COMMON_FORM: 'CommonForm',
	COMMON_TEMPLATE: 'CommonTemplate',
	XDTO_PACKAGE: 'XDTOPackage',
	WEB_SERVICE: 'WebService',
	HTTP_SERVICE: 'HTTPService',
	WS_REFERENCE: 'WSReference',
	INTEGRATION_SERVICE: 'IntegrationService',
	STYLE_ITEM: 'StyleItem',
	STYLE: 'Style',
	LANGUAGE: 'Language',
};

/** Префиксы имени по эталону из снапшота (`Перечисление1`, `Документ1`, …). */
export const MD_BOILERPLATE_PREFIX: Record<MdBoilerplateCliKind, string> = {
	CATALOG: CATALOG_BOILERPLATE_PREFIX,
	ENUM: 'Перечисление',
	CONSTANT: 'Константа',
	DOCUMENT: 'Документ',
	REPORT: 'Отчет',
	DATA_PROCESSOR: 'Обработка',
	TASK: 'Задача',
	CHART_OF_ACCOUNTS: 'ПланСчетов',
	CHART_OF_CHARACTERISTIC_TYPES: 'ПланВидовХарактеристик',
	CHART_OF_CALCULATION_TYPES: 'ПланВидовРасчета',
	COMMON_MODULE: 'ОбщийМодуль',
	SUBSYSTEM: 'Подсистема',
	SESSION_PARAMETER: 'ПараметрСеанса',
	EXCHANGE_PLAN: 'ПланОбмена',
	COMMON_ATTRIBUTE: 'ОбщийРеквизит',
	COMMON_PICTURE: 'ОбщаяКартинка',
	DOCUMENT_NUMERATOR: 'НумераторДокументов',
	EXTERNAL_DATA_SOURCE: 'ВнешнийИсточникДанных',
	ROLE: 'Роль',
	INFORMATION_REGISTER: 'РегистрСведений',
	ACCUMULATION_REGISTER: 'РегистрНакопления',
	ACCOUNTING_REGISTER: 'РегистрБухгалтерии',
	CALCULATION_REGISTER: 'РегистрРасчета',
	BUSINESS_PROCESS: 'БизнесПроцесс',
	DOCUMENT_JOURNAL: 'ЖурналДокументов',
	SEQUENCE: 'Последовательность',
	FILTER_CRITERION: 'КритерийОтбора',
	EVENT_SUBSCRIPTION: 'ПодпискаНаСобытие',
	SCHEDULED_JOB: 'РегламентноеЗадание',
	BOT: 'Бот',
	FUNCTIONAL_OPTION: 'ФункциональнаяОпция',
	FUNCTIONAL_OPTIONS_PARAMETER: 'ПараметрФункциональныхОпций',
	DEFINED_TYPE: 'ОпределяемыйТип',
	SETTINGS_STORAGE: 'ХранилищеНастроек',
	COMMON_COMMAND: 'ОбщаяКоманда',
	COMMAND_GROUP: 'ГруппаКоманд',
	COMMON_FORM: 'ОбщаяФорма',
	COMMON_TEMPLATE: 'ОбщийМакет',
	XDTO_PACKAGE: 'ПакетXDTO',
	WEB_SERVICE: 'WebСервис',
	HTTP_SERVICE: 'HTTPСервис',
	WS_REFERENCE: 'WSСсылка',
	INTEGRATION_SERVICE: 'СервисИнтеграции',
	STYLE_ITEM: 'ЭлементСтиля',
	STYLE: 'Стиль',
	LANGUAGE: 'Язык',
};

/**
 * Подкаталог выгрузки с XML объекта — как в md-sparrow {@code MdBoilerplateKind.cfSubdir()}.
 * Нужен, чтобы учитывать имена существующих `.xml` на диске, даже если их нет в `Configuration.xml`.
 */
export const MD_BOILERPLATE_KIND_TO_CF_SUBDIR: Record<MdBoilerplateCliKind, string> = {
	CATALOG: 'Catalogs',
	ENUM: 'Enums',
	CONSTANT: 'Constants',
	DOCUMENT: 'Documents',
	REPORT: 'Reports',
	DATA_PROCESSOR: 'DataProcessors',
	TASK: 'Tasks',
	CHART_OF_ACCOUNTS: 'ChartsOfAccounts',
	CHART_OF_CHARACTERISTIC_TYPES: 'ChartsOfCharacteristicTypes',
	CHART_OF_CALCULATION_TYPES: 'ChartsOfCalculationTypes',
	COMMON_MODULE: 'CommonModules',
	SUBSYSTEM: 'Subsystems',
	SESSION_PARAMETER: 'SessionParameters',
	EXCHANGE_PLAN: 'ExchangePlans',
	COMMON_ATTRIBUTE: 'CommonAttributes',
	COMMON_PICTURE: 'CommonPictures',
	DOCUMENT_NUMERATOR: 'DocumentNumerators',
	EXTERNAL_DATA_SOURCE: 'ExternalDataSources',
	ROLE: 'Roles',
	INFORMATION_REGISTER: 'InformationRegisters',
	ACCUMULATION_REGISTER: 'AccumulationRegisters',
	ACCOUNTING_REGISTER: 'AccountingRegisters',
	CALCULATION_REGISTER: 'CalculationRegisters',
	BUSINESS_PROCESS: 'BusinessProcesses',
	DOCUMENT_JOURNAL: 'DocumentJournals',
	SEQUENCE: 'Sequences',
	FILTER_CRITERION: 'FilterCriteria',
	EVENT_SUBSCRIPTION: 'EventSubscriptions',
	SCHEDULED_JOB: 'ScheduledJobs',
	BOT: 'Bots',
	FUNCTIONAL_OPTION: 'FunctionalOptions',
	FUNCTIONAL_OPTIONS_PARAMETER: 'FunctionalOptionsParameters',
	DEFINED_TYPE: 'DefinedTypes',
	SETTINGS_STORAGE: 'SettingsStorages',
	COMMON_COMMAND: 'CommonCommands',
	COMMAND_GROUP: 'CommandGroups',
	COMMON_FORM: 'CommonForms',
	COMMON_TEMPLATE: 'CommonTemplates',
	XDTO_PACKAGE: 'XDTOPackages',
	WEB_SERVICE: 'WebServices',
	HTTP_SERVICE: 'HTTPServices',
	WS_REFERENCE: 'WSReferences',
	INTEGRATION_SERVICE: 'IntegrationServices',
	STYLE_ITEM: 'StyleItems',
	STYLE: 'Styles',
	LANGUAGE: 'Languages',
};

/**
 * Имена объектов по списку `*.xml` в `{cfRoot}/{subdir}` (без расширения).
 * Если каталога нет — пустой список.
 *
 * @param cfRoot Абсолютный путь к корню `src/cf`.
 * @param subdir Подкаталог объектов метаданных (`Catalogs`, `Documents`, ...).
 * @returns Промис, который разрешается массивом имён без расширения `.xml`.
 */
export async function readObjectNamesFromCfSubdir(cfRoot: string, subdir: string): Promise<string[]> {
	const dir = path.join(cfRoot, subdir);
	let entries: string[];
	try {
		entries = await fs.readdir(dir);
	} catch {
		return [];
	}
	const names: string[] = [];
	for (const name of entries) {
		if (name.endsWith('.xml')) {
			names.push(name.slice(0, -'.xml'.length));
			continue;
		}
		// У EDT объект лежит каталогом с описанием того же имени
		try {
			await fs.access(path.join(dir, name, `${name}.mdo`));
			names.push(name);
		} catch {
			/* не объект */
		}
	}
	return names;
}

function mergeNameSets(a: readonly string[], b: readonly string[]): string[] {
	return [...new Set([...a, ...b])];
}

/** Соответствие `groupId` из дерева метаданных → вид для `add-md-object` (как в package.json). */
const METADATA_GROUP_ID_TO_KIND: Record<string, MdBoilerplateCliKind> = {
	catalogs: 'CATALOG',
	constants: 'CONSTANT',
	enums: 'ENUM',
	documents: 'DOCUMENT',
	reports: 'REPORT',
	externalReports: 'REPORT',
	dataProcessors: 'DATA_PROCESSOR',
	externalDataProcessors: 'DATA_PROCESSOR',
	tasks: 'TASK',
	chartOfCharacteristicTypes: 'CHART_OF_CHARACTERISTIC_TYPES',
	chartOfAccounts: 'CHART_OF_ACCOUNTS',
	chartOfCalculationTypes: 'CHART_OF_CALCULATION_TYPES',
	externalDataSources: 'EXTERNAL_DATA_SOURCE',
	informationRegisters: 'INFORMATION_REGISTER',
	accumulationRegisters: 'ACCUMULATION_REGISTER',
	accountingRegisters: 'ACCOUNTING_REGISTER',
	calculationRegisters: 'CALCULATION_REGISTER',
	businessProcesses: 'BUSINESS_PROCESS',
	documentJournals: 'DOCUMENT_JOURNAL',
	sequences: 'SEQUENCE',
};

/** Хвост `metadataSubgroup_<это>` / `metadataSubgroupExt_<это>` из `metadataTreeView.ts`. */
const METADATA_SUBGROUP_REST_TO_KIND: Record<string, MdBoilerplateCliKind> = {
	common_common_subsystem: 'SUBSYSTEM',
	common_common_commonmodule: 'COMMON_MODULE',
	common_common_sessionparam: 'SESSION_PARAMETER',
	common_common_role: 'ROLE',
	common_common_commonattribute: 'COMMON_ATTRIBUTE',
	common_common_exchangeplan: 'EXCHANGE_PLAN',
	common_common_commonpicture: 'COMMON_PICTURE',
	common_common_filtercriterion: 'FILTER_CRITERION',
	common_common_eventsubscription: 'EVENT_SUBSCRIPTION',
	common_common_scheduledjob: 'SCHEDULED_JOB',
	common_common_bot: 'BOT',
	common_common_functionaloption: 'FUNCTIONAL_OPTION',
	common_common_functionaloptionsparam: 'FUNCTIONAL_OPTIONS_PARAMETER',
	common_common_definedtype: 'DEFINED_TYPE',
	common_common_settingsstorage: 'SETTINGS_STORAGE',
	common_common_commoncommand: 'COMMON_COMMAND',
	common_common_commandgroup: 'COMMAND_GROUP',
	common_common_commonform: 'COMMON_FORM',
	common_common_commontemplate: 'COMMON_TEMPLATE',
	common_common_xdtopackage: 'XDTO_PACKAGE',
	common_common_webservice: 'WEB_SERVICE',
	common_common_httpservice: 'HTTP_SERVICE',
	common_common_wsreference: 'WS_REFERENCE',
	common_common_integrationservice: 'INTEGRATION_SERVICE',
	common_common_styleitem: 'STYLE_ITEM',
	common_common_style: 'STYLE',
	common_common_language: 'LANGUAGE',
	documents_documentNumerators: 'DOCUMENT_NUMERATOR',
	documents_sequences: 'SEQUENCE',
};

function kindFromMetadataTreeContextValue(contextValue: string): MdBoilerplateCliKind | undefined {
	const primary = contextValue.trim().split(/\s+/)[0] ?? '';
	if (primary.startsWith('metadataGroup_')) {
		const id = primary.slice('metadataGroup_'.length);
		return METADATA_GROUP_ID_TO_KIND[id];
	}
	if (primary.startsWith('metadataGroupExt_')) {
		const id = primary.slice('metadataGroupExt_'.length);
		return METADATA_GROUP_ID_TO_KIND[id];
	}
	if (primary.startsWith('metadataSubgroup_')) {
		const rest = primary.slice('metadataSubgroup_'.length);
		return METADATA_SUBGROUP_REST_TO_KIND[rest];
	}
	if (primary.startsWith('metadataSubgroupExt_')) {
		const rest = primary.slice('metadataSubgroupExt_'.length);
		return METADATA_SUBGROUP_REST_TO_KIND[rest];
	}
	return undefined;
}

export function canAddMetadataObjectForContext(contextValue: string): boolean {
	return kindFromMetadataTreeContextValue(contextValue) !== undefined;
}

function isRecordWithContextValue(a: unknown): a is { contextValue?: string } {
	return typeof a === 'object' && a !== null && 'contextValue' in a;
}

/**
 * В меню дерева VS Code передаёт `TreeItem` и `args` в разном порядке/вложенности.
 * Если строка вида `CONSTANT` не найдена — берём вид из `contextValue` узла (см. `metadataTreeView`).
 *
 * @param args Аргументы команды из палитры/контекстного меню.
 * @returns Вид метаданных для `add-md-object` или `undefined`, если определить нельзя.
 */
export function parseMdBoilerplateKindFromCommandArgs(args: readonly unknown[]): MdBoilerplateCliKind | undefined {
	for (const a of args) {
		if (typeof a === 'string' && Object.hasOwn(MD_BOILERPLATE_KIND_TO_XML_TAG, a)) {
			return a as MdBoilerplateCliKind;
		}
		if (Array.isArray(a)) {
			const nested = parseMdBoilerplateKindFromCommandArgs(a);
			if (nested !== undefined) {
				return nested;
			}
		}
	}
	for (const a of args) {
		if (isRecordWithContextValue(a) && typeof a.contextValue === 'string') {
			const fromCv = kindFromMetadataTreeContextValue(a.contextValue);
			if (fromCv !== undefined) {
				return fromCv;
			}
		}
	}
	return undefined;
}

/**
 * Первое свободное имя вида `Префикс{N}` по списку имён из Configuration.xml.
 *
 * @param prefix Префикс для генерируемого имени.
 * @param existingNames Уже занятые имена.
 * @returns Первое свободное имя с числовым суффиксом.
 */
export function nextBoilerplateNameFromPrefix(
	prefix: string,
	existingNames: readonly string[]
): string {
	const taken = new Set(existingNames);
	let n = 1;
	for (;;) {
		const candidate = `${prefix}${n}`;
		if (!taken.has(candidate)) {
			return candidate;
		}
		n += 1;
	}
}

/**
 * Имена дочерних объектов по тегу (`md-sparrow cf-list-child-objects --tag`).
 *
 * @param runtime Подготовленный runtime md-sparrow.
 * @param configurationXmlPath Абсолютный путь к `Configuration.xml`.
 * @param schemaFlag Флаг версии схемы (`V2_20`, `V2_21`, ...).
 * @param cwd Рабочий каталог запуска CLI.
 * @param xmlTag XML-тег объекта в `Configuration/ChildObjects`.
 * @returns Либо массив имён, либо текст ошибки CLI/разбора JSON.
 */
const XML_TAG_TO_EDT_FOLDER: Readonly<Record<string, string>> = Object.fromEntries(
	(Object.keys(MD_BOILERPLATE_KIND_TO_XML_TAG) as MdBoilerplateCliKind[]).map((kind) => [
		MD_BOILERPLATE_KIND_TO_XML_TAG[kind],
		MD_BOILERPLATE_KIND_TO_CF_SUBDIR[kind],
	])
);

function escapeRegExpText(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectEdtTagRefsFromConfigText(mdoText: string, xmlTag: string): string[] {
	const out: string[] = [];
	const re = new RegExp(`>${escapeRegExpText(xmlTag)}\\.([^<]+)<`, 'g');
	let m: RegExpExecArray | null;
	while ((m = re.exec(mdoText)) !== null) {
		const name = m[1]?.trim();
		if (name) {
			out.push(name);
		}
	}
	return out;
}

async function readEdtFolderObjectNames(srcRoot: string, folder: string): Promise<string[]> {
	const dir = path.join(srcRoot, folder);
	try {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		return entries.filter((e) => e.isDirectory()).map((e) => e.name);
	} catch {
		return [];
	}
}

/**
 * Список имён объектов конфигурации EDT по XML-тегу (`Catalog`, `Document`, `Role`, ...).
 */
export async function listEdtConfigurationObjectsByTag(
	configurationMdoPath: string,
	xmlTag: string
): Promise<string[]> {
	let mdoText = '';
	try {
		mdoText = await fs.readFile(configurationMdoPath, 'utf8');
	} catch {
		/* ignore */
	}
	const fromConfig = collectEdtTagRefsFromConfigText(mdoText, xmlTag);
	const folder = XML_TAG_TO_EDT_FOLDER[xmlTag];
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const fromFs = folder ? await readEdtFolderObjectNames(srcRoot, folder) : [];
	return [...mergeNameSets(fromConfig, fromFs)].sort((a, b) => a.localeCompare(b, 'ru'));
}

/**
 * Карта всех объектов конфигурации EDT: XML-тег (`Catalog`, `Document`, ...) -> список имён.
 */
export async function listAllEdtConfigurationObjectsMap(
	configurationMdoPath: string
): Promise<Record<string, string[]>> {
	let mdoText = '';
	try {
		mdoText = await fs.readFile(configurationMdoPath, 'utf8');
	} catch {
		/* ignore */
	}
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const out: Record<string, string[]> = {};
	await Promise.all(
		Object.entries(XML_TAG_TO_EDT_FOLDER).map(async ([xmlTag, folder]) => {
			const fromConfig = collectEdtTagRefsFromConfigText(mdoText, xmlTag);
			const fromFs = await readEdtFolderObjectNames(srcRoot, folder);
			const merged = [...mergeNameSets(fromConfig, fromFs)].sort((a, b) => a.localeCompare(b, 'ru'));
			if (merged.length > 0) {
				out[xmlTag] = merged;
			}
		})
	);
	return out;
}

export async function fetchChildObjectNamesFromCfList(
	runtime: MdSparrowRuntime | undefined,
	configurationXmlPath: string,
	schemaFlag: string,
	cwd: string,
	xmlTag: string
): Promise<{ names: string[] } | { error: string }> {
	if (configurationXmlPath.toLowerCase().endsWith('.mdo')) {
		try {
			const names = await listEdtConfigurationObjectsByTag(configurationXmlPath, xmlTag);
			return { names };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}
	if (!runtime) {
		return { error: 'Не инициализирован runtime md-sparrow для выгрузки конфигуратора.' };
	}
	const res = await runMdSparrowParamsRead(
		runtime,
		{ op: 'cf-list-child-objects', configurationXml: configurationXmlPath, tag: xmlTag, schemaVersion: schemaFlag },
		{ cwd }
	);
	if (res.exitCode !== 0) {
		const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(0, 500);
		return { error: errText };
	}
	try {
		const parsed: unknown = JSON.parse(res.stdout.trim());
		if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) {
			return { error: 'Неожиданный ответ cf-list-child-objects.' };
		}
		return { names: [...parsed] };
	} catch {
		return { error: 'Не удалось разобрать JSON списка объектов ChildObjects.' };
	}
}

/**
 * Следующее имя болванки для типа из `add-md-object --type`.
 *
 * @param runtime Подготовленный runtime md-sparrow.
 * @param configurationXmlPath Абсолютный путь к `Configuration.xml`.
 * @param schemaFlag Флаг версии схемы (`V2_20`, `V2_21`, ...).
 * @param cwd Рабочий каталог запуска CLI.
 * @param kind Тип объекта для `add-md-object --type`.
 * @returns Либо рассчитанное имя, либо текст ошибки.
 */
export async function resolveNextBoilerplateMdName(
	runtime: MdSparrowRuntime | undefined,
	configurationXmlPath: string,
	schemaFlag: string,
	cwd: string,
	kind: MdBoilerplateCliKind
): Promise<{ name: string } | { error: string }> {
	const tag = MD_BOILERPLATE_KIND_TO_XML_TAG[kind];
	const prefix = MD_BOILERPLATE_PREFIX[kind];
	const listed = await fetchChildObjectNamesFromCfList(
		runtime,
		configurationXmlPath,
		schemaFlag,
		cwd,
		tag
	);
	if ('error' in listed) {
		return { error: listed.error };
	}
	if (configurationXmlPath.toLowerCase().endsWith('.mdo')) {
		return { name: nextBoilerplateNameFromPrefix(prefix, listed.names) };
	}
	const subdir = MD_BOILERPLATE_KIND_TO_CF_SUBDIR[kind];
	const fromFs = await readObjectNamesFromCfSubdir(cwd, subdir);
	return { name: nextBoilerplateNameFromPrefix(prefix, mergeNameSets(listed.names, fromFs)) };
}
