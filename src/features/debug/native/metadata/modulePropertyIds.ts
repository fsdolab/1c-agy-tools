/**
 * Canonical 12-slot `propertyID` UUID table mapping 1C:Enterprise metadata module slots
 * to RDBG `BSLModuleIdInternal.propertyID` values (Clean-Room spec from `MdClass.xcore`).
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module modulePropertyIds
 */

/** Exact platform UUIDs for every BSL module slot in 1C:Enterprise 8.3.x. */
export const MODULE_PROPERTY_IDS = {
	commonOrServiceModule: 'd5963243-262e-4398-b4d7-fb16d06484f6',
	objectModule: 'a637f77f-3840-441d-a1c3-699c8c5cb7e0',
	managerModule: 'd1b64a2c-8078-4982-8190-8f81aefda192',
	/** SettingsStorage.managerModule uses a distinct platform UUID. */
	settingsStorageManagerModule: '0c8cad23-bf8c-468e-b49e-12f1927c048b',
	recordSetModule: '9f36fd70-4bf4-47f6-b235-935f73aab43f',
	valueManagerModule: '3e58c91f-9aaa-4f42-8999-4baf33907b75',
	formModule: '32e087ab-1491-49b6-aba7-43571b41ac2b',
	commandModule: '078a6af8-d22c-4248-9c33-7e90075a3d2c',
	managedApplicationModule: 'd22e852a-cf8a-4f77-8ccb-3548e7792bea',
	sessionModule: '9b7bbbae-9771-46f2-9e4d-2489e0ffc702',
	externalConnectionModule: 'a4a9c1e2-1e54-4c7f-af06-4ca341198fac',
	ordinaryApplicationModule: 'a78d9ce3-4e0c-48d5-9863-ae7342eedf94',
} as const;

const BY_FILE_STEM_LOWER: Readonly<Record<string, string>> = {
	objectmodule: MODULE_PROPERTY_IDS.objectModule,
	managermodule: MODULE_PROPERTY_IDS.managerModule,
	recordsetmodule: MODULE_PROPERTY_IDS.recordSetModule,
	valuemanagermodule: MODULE_PROPERTY_IDS.valueManagerModule,
	commandmodule: MODULE_PROPERTY_IDS.commandModule,
	managedapplicationmodule: MODULE_PROPERTY_IDS.managedApplicationModule,
	sessionmodule: MODULE_PROPERTY_IDS.sessionModule,
	externalconnectionmodule: MODULE_PROPERTY_IDS.externalConnectionModule,
	ordinaryapplicationmodule: MODULE_PROPERTY_IDS.ordinaryApplicationModule,
};

const SERVICE_FOLDERS_LOWER = new Set([
	'commonmodules',
	'webservices',
	'httpservices',
	'integrationservices',
	'bots',
	'websocketclients',
]);

/**
 * Resolves the RDBG `propertyID` UUID for a `.bsl` file based on its filename and
 * parent metadata collection folder. Never throws — returns `undefined` for unknown layouts.
 */
export function resolveModulePropertyId(
	fileName: string,
	collectionFolder?: string,
	isFormModule = false,
	isCommandModule = false
): string | undefined {
	const stem = fileName.replace(/\.bsl$/i, '').toLowerCase();
	const folder = (collectionFolder ?? '').toLowerCase();

	if (isFormModule) {
		return MODULE_PROPERTY_IDS.formModule;
	}
	if (isCommandModule || stem === 'commandmodule') {
		return MODULE_PROPERTY_IDS.commandModule;
	}
	if (stem === 'managermodule' && folder === 'settingsstorages') {
		return MODULE_PROPERTY_IDS.settingsStorageManagerModule;
	}
	const direct = BY_FILE_STEM_LOWER[stem];
	if (direct) {
		return direct;
	}
	if (stem === 'module') {
		if (SERVICE_FOLDERS_LOWER.has(folder)) {
			return MODULE_PROPERTY_IDS.commonOrServiceModule;
		}
		if (folder === 'commonforms') {
			return MODULE_PROPERTY_IDS.formModule;
		}
		return MODULE_PROPERTY_IDS.formModule;
	}
	return undefined;
}

/** Returns the default EDT `.bsl` filename for a given `(propertyID, collectionFolder)` slot. */
export function defaultEdtBslFileName(propertyId: string): string | undefined {
	const lower = propertyId.toLowerCase();
	switch (lower) {
		case MODULE_PROPERTY_IDS.commonOrServiceModule:
		case MODULE_PROPERTY_IDS.formModule:
			return 'Module.bsl';
		case MODULE_PROPERTY_IDS.commandModule:
			return 'CommandModule.bsl';
		case MODULE_PROPERTY_IDS.objectModule:
			return 'ObjectModule.bsl';
		case MODULE_PROPERTY_IDS.managerModule:
		case MODULE_PROPERTY_IDS.settingsStorageManagerModule:
			return 'ManagerModule.bsl';
		case MODULE_PROPERTY_IDS.recordSetModule:
			return 'RecordSetModule.bsl';
		case MODULE_PROPERTY_IDS.valueManagerModule:
			return 'ValueManagerModule.bsl';
		case MODULE_PROPERTY_IDS.managedApplicationModule:
			return 'ManagedApplicationModule.bsl';
		case MODULE_PROPERTY_IDS.sessionModule:
			return 'SessionModule.bsl';
		case MODULE_PROPERTY_IDS.externalConnectionModule:
			return 'ExternalConnectionModule.bsl';
		case MODULE_PROPERTY_IDS.ordinaryApplicationModule:
			return 'OrdinaryApplicationModule.bsl';
		default:
			return undefined;
	}
}

/** Maps localized Russian and English metadata type prefixes from `StackItem.presentation` to EDT folder names. */
const PRESENTATION_KIND_TO_FOLDER: Readonly<Record<string, string>> = {
	общиймодуль: 'CommonModules',
	commonmodule: 'CommonModules',
	справочник: 'Catalogs',
	catalog: 'Catalogs',
	документ: 'Documents',
	document: 'Documents',
	журналдокументов: 'DocumentJournals',
	documentjournal: 'DocumentJournals',
	перечисление: 'Enums',
	enum: 'Enums',
	константа: 'Constants',
	constant: 'Constants',
	отчет: 'Reports',
	отчёт: 'Reports',
	report: 'Reports',
	обработка: 'DataProcessors',
	dataprocessor: 'DataProcessors',
	планвидовхарактеристик: 'ChartsOfCharacteristicTypes',
	chartofcharacteristictypes: 'ChartsOfCharacteristicTypes',
	плансчетов: 'ChartsOfAccounts',
	chartofaccounts: 'ChartsOfAccounts',
	планвидоврасчета: 'ChartsOfCalculationTypes',
	планвидоврасчёта: 'ChartsOfCalculationTypes',
	chartofcalculationtypes: 'ChartsOfCalculationTypes',
	планобмена: 'ExchangePlans',
	exchangeplan: 'ExchangePlans',
	регистрсведений: 'InformationRegisters',
	informationregister: 'InformationRegisters',
	регистрнакопления: 'AccumulationRegisters',
	accumulationregister: 'AccumulationRegisters',
	регистрбухгалтерии: 'AccountingRegisters',
	accountingregister: 'AccountingRegisters',
	регистррасчета: 'CalculationRegisters',
	регистррасчёта: 'CalculationRegisters',
	calculationregister: 'CalculationRegisters',
	бизнеспроцесс: 'BusinessProcesses',
	businessprocess: 'BusinessProcesses',
	задача: 'Tasks',
	task: 'Tasks',
	общаяформа: 'CommonForms',
	commonform: 'CommonForms',
	общаякоманда: 'CommonCommands',
	commoncommand: 'CommonCommands',
	httpсервис: 'HTTPServices',
	httpservice: 'HTTPServices',
	webсервис: 'WebServices',
	webservice: 'WebServices',
	сервисинтеграции: 'IntegrationServices',
	integrationservice: 'IntegrationServices',
	бот: 'Bots',
	bot: 'Bots',
	клиентwebsocket: 'WebSocketClients',
	websocketclient: 'WebSocketClients',
	хранилищенастроек: 'SettingsStorages',
	settingsstorage: 'SettingsStorages',
	критерийотбора: 'FilterCriteria',
	filtercriterion: 'FilterCriteria',
	внешнийисточникданных: 'ExternalDataSources',
	externaldatasource: 'ExternalDataSources',
	последовательность: 'Sequences',
	sequence: 'Sequences',
	внешняяобработка: 'ExternalDataProcessors',
	externaldataprocessor: 'ExternalDataProcessors',
	внешнийотчет: 'ExternalReports',
	внешнийотчёт: 'ExternalReports',
	externalreport: 'ExternalReports',
};

export function metadataFolderFromPresentationKind(kind: string): string | undefined {
	return PRESENTATION_KIND_TO_FOLDER[kind.trim().toLowerCase()];
}
