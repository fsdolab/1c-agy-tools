import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { MdBoilerplateCliKind } from './metadataBoilerplateNames';
import { normalizeTemplateTypeToXml, writeEdtTemplatePayload } from './edtTemplateScaffold';

export type EdtRegisterKind =
	| 'INFORMATION_REGISTER'
	| 'ACCUMULATION_REGISTER'
	| 'ACCOUNTING_REGISTER'
	| 'CALCULATION_REGISTER';

export type EdtObjectKind = MdBoilerplateCliKind;

interface EdtObjectSpec {
	readonly mdType: string;
	readonly subdir: string;
	readonly configTag: string;
	readonly defaultBaseName: string;
	readonly producedTypeNames?: readonly string[];
	readonly extraBody?: string;
	readonly createModuleBsl?: boolean;
	readonly createFormFiles?: boolean;
	readonly createTemplateFile?: boolean;
}

const EDT_OBJECT_SPECS: Record<EdtObjectKind, EdtObjectSpec> = {
	CATALOG: {
		mdType: 'Catalog',
		subdir: 'Catalogs',
		configTag: 'catalogs',
		defaultBaseName: 'Справочник',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <levelCount>2</levelCount>\n' +
			'  <codeLength>9</codeLength>\n' +
			'  <descriptionLength>25</descriptionLength>\n' +
			'  <codeType>String</codeType>\n' +
			'  <codeAllowedLength>Variable</codeAllowedLength>\n' +
			'  <codeSeries>WholeCatalog</codeSeries>\n' +
			'  <checkUnique>true</checkUnique>\n' +
			'  <autonumbering>true</autonumbering>\n' +
			'  <predefinedDataUpdate>Auto</predefinedDataUpdate>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>',
	},
	DOCUMENT: {
		mdType: 'Document',
		subdir: 'Documents',
		configTag: 'documents',
		defaultBaseName: 'Документ',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <numberType>String</numberType>\n' +
			'  <numberLength>9</numberLength>\n' +
			'  <numberAllowedLength>Variable</numberAllowedLength>\n' +
			'  <numberPeriodicity>Nonperiodical</numberPeriodicity>\n' +
			'  <checkUnique>true</checkUnique>\n' +
			'  <autonumbering>true</autonumbering>\n' +
			'  <posting>Allow</posting>\n' +
			'  <realTimePosting>Allow</realTimePosting>\n' +
			'  <registerRecordsDeletion>AutoDeleteOnUnpost</registerRecordsDeletion>\n' +
			'  <registerRecordsWritingOnPost>WriteSelected</registerRecordsWritingOnPost>\n' +
			'  <sequenceFilling>AutoFill</sequenceFilling>\n' +
			'  <postInPrivilegedMode>true</postInPrivilegedMode>\n' +
			'  <unpostInPrivilegedMode>true</unpostInPrivilegedMode>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>',
	},
	DOCUMENT_NUMERATOR: {
		mdType: 'DocumentNumerator',
		subdir: 'DocumentNumerators',
		configTag: 'documentNumerators',
		defaultBaseName: 'НумераторДокументов',
		extraBody: '  <numberType>String</numberType>\n  <numberLength>9</numberLength>',
	},
	SEQUENCE: {
		mdType: 'Sequence',
		subdir: 'Sequences',
		configTag: 'sequences',
		defaultBaseName: 'Последовательность',
	},
	DOCUMENT_JOURNAL: {
		mdType: 'DocumentJournal',
		subdir: 'DocumentJournals',
		configTag: 'documentJournals',
		defaultBaseName: 'ЖурналДокументов',
		producedTypeNames: ['selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	ENUM: {
		mdType: 'Enum',
		subdir: 'Enums',
		configTag: 'enums',
		defaultBaseName: 'Перечисление',
		producedTypeNames: ['refType', 'listType', 'managerType'],
	},
	CONSTANT: {
		mdType: 'Constant',
		subdir: 'Constants',
		configTag: 'constants',
		defaultBaseName: 'Константа',
		producedTypeNames: ['managerType', 'valueManagerType', 'valueKeyType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	REPORT: {
		mdType: 'Report',
		subdir: 'Reports',
		configTag: 'reports',
		defaultBaseName: 'Отчет',
		producedTypeNames: ['objectType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	DATA_PROCESSOR: {
		mdType: 'DataProcessor',
		subdir: 'DataProcessors',
		configTag: 'dataProcessors',
		defaultBaseName: 'Обработка',
		producedTypeNames: ['objectType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	CHART_OF_CHARACTERISTIC_TYPES: {
		mdType: 'ChartOfCharacteristicTypes',
		subdir: 'ChartsOfCharacteristicTypes',
		configTag: 'chartsOfCharacteristicTypes',
		defaultBaseName: 'ПланВидовХарактеристик',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	CHART_OF_ACCOUNTS: {
		mdType: 'ChartOfAccounts',
		subdir: 'ChartsOfAccounts',
		configTag: 'chartsOfAccounts',
		defaultBaseName: 'ПланСчетов',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	CHART_OF_CALCULATION_TYPES: {
		mdType: 'ChartOfCalculationTypes',
		subdir: 'ChartsOfCalculationTypes',
		configTag: 'chartsOfCalculationTypes',
		defaultBaseName: 'ПланВидовРасчета',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	INFORMATION_REGISTER: {
		mdType: 'InformationRegister',
		subdir: 'InformationRegisters',
		configTag: 'informationRegisters',
		defaultBaseName: 'РегистрСведений',
		producedTypeNames: ['selectionType', 'listType', 'managerType', 'recordSetType', 'recordKeyType', 'recordType', 'recordManagerType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <editType>InDialog</editType>\n' +
			'  <informationRegisterPeriodicity>Nonperiodical</informationRegisterPeriodicity>\n' +
			'  <writeMode>Independent</writeMode>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>\n' +
			'  <fullTextSearch>DontUse</fullTextSearch>',
	},
	ACCUMULATION_REGISTER: {
		mdType: 'AccumulationRegister',
		subdir: 'AccumulationRegisters',
		configTag: 'accumulationRegisters',
		defaultBaseName: 'РегистрНакопления',
		producedTypeNames: ['selectionType', 'listType', 'managerType', 'recordSetType', 'recordKeyType', 'recordType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <registerType>Balance</registerType>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>\n' +
			'  <fullTextSearch>DontUse</fullTextSearch>\n' +
			'  <enableTotalsSplitting>true</enableTotalsSplitting>',
	},
	ACCOUNTING_REGISTER: {
		mdType: 'AccountingRegister',
		subdir: 'AccountingRegisters',
		configTag: 'accountingRegisters',
		defaultBaseName: 'РегистрБухгалтерии',
		producedTypeNames: ['selectionType', 'listType', 'managerType', 'recordSetType', 'recordKeyType', 'recordType', 'extDimensionsType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>\n' +
			'  <fullTextSearch>DontUse</fullTextSearch>\n' +
			'  <enableTotalsSplitting>true</enableTotalsSplitting>',
	},
	CALCULATION_REGISTER: {
		mdType: 'CalculationRegister',
		subdir: 'CalculationRegisters',
		configTag: 'calculationRegisters',
		defaultBaseName: 'РегистрРасчета',
		producedTypeNames: ['selectionType', 'listType', 'managerType', 'recordSetType', 'recordKeyType', 'recordType', 'recalculationType'],
		extraBody:
			'  <useStandardCommands>true</useStandardCommands>\n' +
			'  <periodicity>Month</periodicity>\n' +
			'  <dataLockControlMode>Managed</dataLockControlMode>\n' +
			'  <fullTextSearch>DontUse</fullTextSearch>',
	},
	BUSINESS_PROCESS: {
		mdType: 'BusinessProcess',
		subdir: 'BusinessProcesses',
		configTag: 'businessProcesses',
		defaultBaseName: 'БизнесПроцесс',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	TASK: {
		mdType: 'Task',
		subdir: 'Tasks',
		configTag: 'tasks',
		defaultBaseName: 'Задача',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	EXTERNAL_DATA_SOURCE: {
		mdType: 'ExternalDataSource',
		subdir: 'ExternalDataSources',
		configTag: 'externalDataSources',
		defaultBaseName: 'ВнешнийИсточникДанных',
	},
	SUBSYSTEM: {
		mdType: 'Subsystem',
		subdir: 'Subsystems',
		configTag: 'subsystems',
		defaultBaseName: 'Подсистема',
		extraBody: '  <includeHelpInContents>true</includeHelpInContents>\n  <includeInCommandInterface>true</includeInCommandInterface>',
	},
	COMMON_MODULE: {
		mdType: 'CommonModule',
		subdir: 'CommonModules',
		configTag: 'commonModules',
		defaultBaseName: 'ОбщийМодуль',
		extraBody: '  <server>true</server>',
		createModuleBsl: true,
	},
	SESSION_PARAMETER: {
		mdType: 'SessionParameter',
		subdir: 'SessionParameters',
		configTag: 'sessionParameters',
		defaultBaseName: 'ПараметрСеанса',
	},
	ROLE: {
		mdType: 'Role',
		subdir: 'Roles',
		configTag: 'roles',
		defaultBaseName: 'Роль',
	},
	COMMON_ATTRIBUTE: {
		mdType: 'CommonAttribute',
		subdir: 'CommonAttributes',
		configTag: 'commonAttributes',
		defaultBaseName: 'ОбщийРеквизит',
	},
	EXCHANGE_PLAN: {
		mdType: 'ExchangePlan',
		subdir: 'ExchangePlans',
		configTag: 'exchangePlans',
		defaultBaseName: 'ПланОбмена',
		producedTypeNames: ['objectType', 'refType', 'selectionType', 'listType', 'managerType'],
		extraBody: '  <useStandardCommands>true</useStandardCommands>',
	},
	FILTER_CRITERION: {
		mdType: 'FilterCriterion',
		subdir: 'FilterCriteria',
		configTag: 'filterCriteria',
		defaultBaseName: 'КритерийОтбора',
		producedTypeNames: ['listType', 'managerType'],
	},
	EVENT_SUBSCRIPTION: {
		mdType: 'EventSubscription',
		subdir: 'EventSubscriptions',
		configTag: 'eventSubscriptions',
		defaultBaseName: 'ПодпискаНаСобытие',
	},
	SCHEDULED_JOB: {
		mdType: 'ScheduledJob',
		subdir: 'ScheduledJobs',
		configTag: 'scheduledJobs',
		defaultBaseName: 'РегламентноеЗадание',
	},
	BOT: {
		mdType: 'Bot',
		subdir: 'Bots',
		configTag: 'bots',
		defaultBaseName: 'Бот',
		extraBody: '  <predefined>true</predefined>',
		createModuleBsl: true,
	},
	FUNCTIONAL_OPTION: {
		mdType: 'FunctionalOption',
		subdir: 'FunctionalOptions',
		configTag: 'functionalOptions',
		defaultBaseName: 'ФункциональнаяОпция',
	},
	FUNCTIONAL_OPTIONS_PARAMETER: {
		mdType: 'FunctionalOptionsParameter',
		subdir: 'FunctionalOptionsParameters',
		configTag: 'functionalOptionsParameters',
		defaultBaseName: 'ПараметрФункциональныхОпций',
	},
	DEFINED_TYPE: {
		mdType: 'DefinedType',
		subdir: 'DefinedTypes',
		configTag: 'definedTypes',
		defaultBaseName: 'ОпределяемыйТип',
		producedTypeNames: ['type'],
	},
	SETTINGS_STORAGE: {
		mdType: 'SettingsStorage',
		subdir: 'SettingsStorages',
		configTag: 'settingsStorages',
		defaultBaseName: 'ХранилищеНастроек',
		producedTypeNames: ['managerType'],
	},
	COMMON_COMMAND: {
		mdType: 'CommonCommand',
		subdir: 'CommonCommands',
		configTag: 'commonCommands',
		defaultBaseName: 'ОбщаяКоманда',
		createModuleBsl: true,
	},
	COMMAND_GROUP: {
		mdType: 'CommandGroup',
		subdir: 'CommandGroups',
		configTag: 'commandGroups',
		defaultBaseName: 'ГруппаКоманд',
	},
	COMMON_FORM: {
		mdType: 'CommonForm',
		subdir: 'CommonForms',
		configTag: 'commonForms',
		defaultBaseName: 'ОбщаяФорма',
		extraBody: '  <formType>Managed</formType>\n  <usePurposes>PersonalComputer</usePurposes>',
		createFormFiles: true,
	},
	COMMON_TEMPLATE: {
		mdType: 'CommonTemplate',
		subdir: 'CommonTemplates',
		configTag: 'commonTemplates',
		defaultBaseName: 'ОбщийМакет',
		createTemplateFile: true,
	},
	COMMON_PICTURE: {
		mdType: 'CommonPicture',
		subdir: 'CommonPictures',
		configTag: 'commonPictures',
		defaultBaseName: 'ОбщаяКартинка',
	},
	XDTO_PACKAGE: {
		mdType: 'XDTOPackage',
		subdir: 'XDTOPackages',
		configTag: 'xDTOPackages',
		defaultBaseName: 'ПакетXDTO',
	},
	WEB_SERVICE: {
		mdType: 'WebService',
		subdir: 'WebServices',
		configTag: 'webServices',
		defaultBaseName: 'WebСервис',
		createModuleBsl: true,
	},
	HTTP_SERVICE: {
		mdType: 'HTTPService',
		subdir: 'HTTPServices',
		configTag: 'httpServices',
		defaultBaseName: 'HTTPСервис',
		createModuleBsl: true,
	},
	WS_REFERENCE: {
		mdType: 'WSReference',
		subdir: 'WSReferences',
		configTag: 'wSReferences',
		defaultBaseName: 'WSСсылка',
	},
	INTEGRATION_SERVICE: {
		mdType: 'IntegrationService',
		subdir: 'IntegrationServices',
		configTag: 'integrationServices',
		defaultBaseName: 'СервисИнтеграции',
	},
	STYLE_ITEM: {
		mdType: 'StyleItem',
		subdir: 'StyleItems',
		configTag: 'styleItems',
		defaultBaseName: 'ЭлементСтиля',
	},
	STYLE: {
		mdType: 'Style',
		subdir: 'Styles',
		configTag: 'styles',
		defaultBaseName: 'Стиль',
	},
	LANGUAGE: {
		mdType: 'Language',
		subdir: 'Languages',
		configTag: 'languages',
		defaultBaseName: 'Язык',
	},
};

export function isEdtObjectKind(kind: string): kind is EdtObjectKind {
	return Object.hasOwn(EDT_OBJECT_SPECS, kind);
}

export function isEdtRegisterKind(kind: string): kind is EdtRegisterKind {
	return (
		kind === 'INFORMATION_REGISTER' ||
		kind === 'ACCUMULATION_REGISTER' ||
		kind === 'ACCOUNTING_REGISTER' ||
		kind === 'CALCULATION_REGISTER'
	);
}

export async function readEdtNamePrefix(configurationMdoPath: string): Promise<string> {
	try {
		const text = await fs.readFile(configurationMdoPath, 'utf8');
		const m = /<namePrefix>([^<]*)<\/namePrefix>/.exec(text);
		return m?.[1]?.trim() ?? '';
	} catch {
		return '';
	}
}

export async function suggestEdtObjectName(
	configurationMdoPath: string,
	kind: EdtObjectKind
): Promise<string> {
	const spec = EDT_OBJECT_SPECS[kind];
	const prefix = await readEdtNamePrefix(configurationMdoPath);
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const groupDir = path.join(srcRoot, spec.subdir);
	let existing = new Set<string>();
	try {
		existing = new Set(await fs.readdir(groupDir));
	} catch {
		existing = new Set();
	}
	for (let i = 1; i < 1000; i++) {
		const candidate = `${prefix}${spec.defaultBaseName}${i}`;
		if (!existing.has(candidate)) {
			return candidate;
		}
	}
	return `${prefix}${spec.defaultBaseName}`;
}

export async function suggestEdtRegisterName(
	configurationMdoPath: string,
	kind: EdtRegisterKind
): Promise<string> {
	return suggestEdtObjectName(configurationMdoPath, kind);
}

export interface CreateEdtObjectOptions {
	readonly templateType?: string;
	readonly sourceFilePath?: string;
}

export async function createEdtObject(
	configurationMdoPath: string,
	kind: EdtObjectKind,
	objectName: string,
	options?: CreateEdtObjectOptions,
): Promise<string> {
	const trimmed = objectName.trim();
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(trimmed)) {
		throw new Error(`Недопустимое имя объекта 1С: «${objectName}».`);
	}
	const spec = EDT_OBJECT_SPECS[kind];
	const srcRoot = path.dirname(path.dirname(configurationMdoPath));
	const objDir = path.join(srcRoot, spec.subdir, trimmed);
	const objMdoPath = path.join(objDir, `${trimmed}.mdo`);

	try {
		await fs.access(objMdoPath);
		throw new Error(`Объект «${trimmed}» уже существует.`);
	} catch (err) {
		if (err instanceof Error && err.message.includes('уже существует')) {
			throw err;
		}
	}

	const configText = await fs.readFile(configurationMdoPath, 'utf8');
	const refLine = `  <${spec.configTag}>${spec.mdType}.${trimmed}</${spec.configTag}>`;
	if (configText.includes(`>${spec.mdType}.${trimmed}<`)) {
		throw new Error(`Объект «${trimmed}» уже зарегистрирован в Configuration.mdo.`);
	}

	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<mdclass:${spec.mdType} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${crypto.randomUUID()}">`,
	];

	if (spec.producedTypeNames && spec.producedTypeNames.length > 0) {
		lines.push('  <producedTypes>');
		for (const tag of spec.producedTypeNames) {
			lines.push(`    <${tag} typeId="${crypto.randomUUID()}" valueTypeId="${crypto.randomUUID()}"/>`);
		}
		lines.push('  </producedTypes>');
	}

	lines.push(
		`  <name>${trimmed}</name>`,
		'  <synonym>',
		'    <key>ru</key>',
		`    <value>${trimmed}</value>`,
		'  </synonym>'
	);

	if (spec.extraBody) {
		lines.push(spec.extraBody);
	}
	const templateXmlType = kind === 'COMMON_TEMPLATE' ? normalizeTemplateTypeToXml(options?.templateType) : undefined;
	if (kind === 'COMMON_TEMPLATE' && templateXmlType && templateXmlType !== 'SpreadsheetDocument') {
		lines.push(`  <templateType>${templateXmlType}</templateType>`);
	}
	lines.push(`</mdclass:${spec.mdType}>`, '');

	await fs.mkdir(objDir, { recursive: true });
	await fs.writeFile(objMdoPath, lines.join('\n'), 'utf8');

	if (spec.createModuleBsl) {
		const modulePath = path.join(
			objDir,
			kind === 'COMMON_COMMAND' ? 'CommandModule.bsl' : 'Module.bsl'
		);
		await fs.writeFile(modulePath, '', 'utf8');
	}
	if (spec.createFormFiles) {
		const formContent = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">',
			'  <autoCommandBar>',
			'    <name>ФормаКоманднаяПанель</name>',
			'    <id>-1</id>',
			'  </autoCommandBar>',
			'</form:Form>',
			'',
		].join('\n');
		await fs.writeFile(path.join(objDir, 'Form.form'), formContent, 'utf8');
		await fs.writeFile(path.join(objDir, 'Module.bsl'), '', 'utf8');
	}
	if (spec.createTemplateFile) {
		writeEdtTemplatePayload(objDir, {
			templateType: templateXmlType ?? 'SpreadsheetDocument',
			sourceFilePath: options?.sourceFilePath,
		});
	}

	const closingTag = '</mdclass:Configuration>';
	const idx = configText.lastIndexOf(closingTag);
	if (idx === -1) {
		throw new Error('В Configuration.mdo не найден закрывающий тег </mdclass:Configuration>.');
	}
	const updatedConfig = configText.slice(0, idx) + `${refLine}\n` + configText.slice(idx);
	await fs.writeFile(configurationMdoPath, updatedConfig, 'utf8');

	return objMdoPath;
}

export async function createEdtRegister(
	configurationMdoPath: string,
	kind: EdtRegisterKind,
	registerName: string
): Promise<string> {
	return createEdtObject(configurationMdoPath, kind, registerName);
}
