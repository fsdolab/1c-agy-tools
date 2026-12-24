/**
 * Clean-room справочник видов объектов 1C:EDT, префиксов и асинхронный подбор
 * свободных имён новых объектов (`0 sync_fs`).
 *
 * @module edtBoilerplateNames
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const CATALOG_BOILERPLATE_PREFIX = 'Справочник';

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

const GROUP_ID_TO_KIND: Readonly<Record<string, MdBoilerplateCliKind>> = {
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

const SUBGROUP_KEY_TO_KIND: Readonly<Record<string, MdBoilerplateCliKind>> = {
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

const XML_TAG_TO_EDT_FOLDER: Readonly<Record<string, string>> = Object.fromEntries(
	(Object.keys(MD_BOILERPLATE_KIND_TO_XML_TAG) as MdBoilerplateCliKind[]).map((kind) => [
		MD_BOILERPLATE_KIND_TO_XML_TAG[kind],
		MD_BOILERPLATE_KIND_TO_CF_SUBDIR[kind],
	])
);

function escapeRegex(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveKindFromContextValue(contextValue: string): MdBoilerplateCliKind | undefined {
	const token = contextValue.trim().split(/\s+/)[0] ?? '';
	if (token.startsWith('metadataGroup_')) {
		return GROUP_ID_TO_KIND[token.slice('metadataGroup_'.length)];
	}
	if (token.startsWith('metadataGroupExt_')) {
		return GROUP_ID_TO_KIND[token.slice('metadataGroupExt_'.length)];
	}
	if (token.startsWith('metadataSubgroup_')) {
		return SUBGROUP_KEY_TO_KIND[token.slice('metadataSubgroup_'.length)];
	}
	if (token.startsWith('metadataSubgroupExt_')) {
		return SUBGROUP_KEY_TO_KIND[token.slice('metadataSubgroupExt_'.length)];
	}
	return undefined;
}

/** Проверяет, поддерживается ли создание объекта для `contextValue` группы/подгруппы. */
export function canAddMetadataObjectForContext(contextValue: string): boolean {
	return resolveKindFromContextValue(contextValue) !== undefined;
}

/** Определяет вид создаваемого объекта из аргументов команды дерева метаданных. */
export function parseMdBoilerplateKindFromCommandArgs(
	args: readonly unknown[]
): MdBoilerplateCliKind | undefined {
	for (const arg of args) {
		if (typeof arg === 'string' && Object.hasOwn(MD_BOILERPLATE_KIND_TO_XML_TAG, arg)) {
			return arg as MdBoilerplateCliKind;
		}
		if (Array.isArray(arg)) {
			const nested = parseMdBoilerplateKindFromCommandArgs(arg);
			if (nested !== undefined) {
				return nested;
			}
		}
	}
	for (const arg of args) {
		if (typeof arg === 'object' && arg !== null && 'contextValue' in arg) {
			const cv = (arg as { contextValue?: unknown }).contextValue;
			if (typeof cv === 'string') {
				const matched = resolveKindFromContextValue(cv);
				if (matched !== undefined) {
					return matched;
				}
			}
		}
	}
	return undefined;
}

/** Подбирает первое свободное имя вида `<prefix><N>` относительно `existingNames`. */
export function nextBoilerplateNameFromPrefix(prefix: string, existingNames: readonly string[]): string {
	const occupied = new Set(existingNames);
	let index = 1;
	while (occupied.has(`${prefix}${index}`)) {
		index += 1;
	}
	return `${prefix}${index}`;
}

/** Читает имена объектов в подкаталоге `{root}/{subdir}` (поддержка `.xml` и папок EDT). */
export async function readObjectNamesFromCfSubdir(cfRoot: string, subdir: string): Promise<string[]> {
	const dir = path.join(cfRoot, subdir);
	let entries: string[];
	try {
		entries = await fs.readdir(dir);
	} catch {
		return [];
	}
	const found: string[] = [];
	for (const entryName of entries) {
		if (entryName.endsWith('.xml')) {
			found.push(entryName.slice(0, -4));
			continue;
		}
		try {
			await fs.access(path.join(dir, entryName, `${entryName}.mdo`));
			found.push(entryName);
		} catch {
			// не является папкой объекта EDT
		}
	}
	return found;
}

function collectTagRefsFromConfig(configText: string, xmlTag: string): string[] {
	const re = new RegExp(`>${escapeRegex(xmlTag)}\\.([^<]+)<`, 'g');
	const out: string[] = [];
	let match: RegExpExecArray | null;
	while ((match = re.exec(configText)) !== null) {
		const trimmed = match[1]?.trim();
		if (trimmed) {
			out.push(trimmed);
		}
	}
	return out;
}

async function listSubdirFolders(srcRoot: string, folder: string): Promise<string[]> {
	try {
		const entries = await fs.readdir(path.join(srcRoot, folder), { withFileTypes: true });
		return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
	} catch {
		return [];
	}
}

/** Возвращает имена объектов конфигурации 1C:EDT по XML-тегу (`Catalog`, `Document`, ...). */
export async function listEdtConfigurationObjectsByTag(
	configurationMdoPath: string,
	xmlTag: string
): Promise<string[]> {
	let mdoText = '';
	try {
		mdoText = await fs.readFile(configurationMdoPath, 'utf8');
	} catch {
		// конфигурация может отсутствовать
	}
	const fromConfig = collectTagRefsFromConfig(mdoText, xmlTag);
	const folder = XML_TAG_TO_EDT_FOLDER[xmlTag];
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const fromDisk = folder ? await listSubdirFolders(srcRoot, folder) : [];
	return [...new Set([...fromConfig, ...fromDisk])].sort((a, b) => a.localeCompare(b, 'ru'));
}

/** Возвращает карту всех объектов конфигурации 1C:EDT по XML-тегам. */
export async function listAllEdtConfigurationObjectsMap(
	configurationMdoPath: string
): Promise<Record<string, string[]>> {
	let mdoText = '';
	try {
		mdoText = await fs.readFile(configurationMdoPath, 'utf8');
	} catch {
		// конфигурация может отсутствовать
	}
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const result: Record<string, string[]> = {};
	await Promise.all(
		Object.entries(XML_TAG_TO_EDT_FOLDER).map(async ([xmlTag, folder]) => {
			const merged = [
				...new Set([
					...collectTagRefsFromConfig(mdoText, xmlTag),
					...(await listSubdirFolders(srcRoot, folder)),
				]),
			].sort((a, b) => a.localeCompare(b, 'ru'));
			if (merged.length > 0) {
				result[xmlTag] = merged;
			}
		})
	);
	return result;
}

/** Список имён объектов конфигурации 1C:EDT по XML-тегу в обёртке `{ names } | { error }`. */
export async function fetchChildObjectNamesFromCfList(
	configurationXmlPath: string,
	xmlTag: string
): Promise<{ names: string[] } | { error: string }> {
	if (!configurationXmlPath.toLowerCase().endsWith('.mdo')) {
		return { error: 'Операция поддерживается только в формате 1C:EDT (.mdo).' };
	}
	try {
		return { names: await listEdtConfigurationObjectsByTag(configurationXmlPath, xmlTag) };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

/** Вычисляет следующее свободное имя нового объекта заданного вида в 1C:EDT. */
export async function resolveNextBoilerplateMdName(
	configurationXmlPath: string,
	kind: MdBoilerplateCliKind
): Promise<{ name: string } | { error: string }> {
	const xmlTag = MD_BOILERPLATE_KIND_TO_XML_TAG[kind];
	const listed = await fetchChildObjectNamesFromCfList(configurationXmlPath, xmlTag);
	if ('error' in listed) {
		return listed;
	}
	return { name: nextBoilerplateNameFromPrefix(MD_BOILERPLATE_PREFIX[kind], listed.names) };
}
