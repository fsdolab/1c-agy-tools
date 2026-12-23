import * as fs from 'node:fs';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { resolveHtmldocHtmlFileSync } from './edtTemplateScaffold';

/**
 * Clean-room native 1C:EDT `.mdo` parser & DTO extractor.
 * Natively extracts object structure, object properties,
 * configuration properties, external artifacts, exchange plans, HTTP service URLs,
 * subsystem trees, and child node listings without spawning Java.
 */

export interface EdtLocalStringEntry {
	key: string;
	value: string;
}

export interface EdtTypeQualifierDto {
	length?: number;
	allowedLength?: string;
	precision?: number;
	scale?: number;
	nonNegative?: boolean;
	dateFractions?: string;
}

export interface EdtTypeDescriptionDto {
	types: string[];
	stringQualifiers?: { length: number; allowedLength: string };
	numberQualifiers?: { precision: number; scale: number; nonNegative: boolean };
	dateQualifiers?: { dateFractions: string };
	binaryDataQualifiers?: Record<string, unknown>;
}

export interface EdtAttributeStructureDto {
	name: string;
	synonym: string;
	comment: string;
	type: string;
}

export interface EdtTabularSectionStructureDto {
	name: string;
	synonym: string;
	comment: string;
	attributes: EdtAttributeStructureDto[];
	standardAttributes: string[];
	standardAttributeSynonyms: Record<string, string>;
}

export interface EdtFormStructureDto {
	name: string;
	formType: string;
	contentFile: string;
}

export interface EdtTemplateStructureDto {
	name: string;
	templateType: string;
	contentFile: string;
	binaryContent: boolean;
	templateContentKind: string;
}

export interface MdObjectStructureDto {
	kind: string;
	internalName: string;
	attributes: EdtAttributeStructureDto[];
	tabularSections: EdtTabularSectionStructureDto[];
	standardTabularSections: string[];
	forms: EdtFormStructureDto[];
	commands: string[];
	templates: EdtTemplateStructureDto[];
	values: string[];
	columns: string[];
	accountingFlags: string[];
	extDimensionAccountingFlags: string[];
	dimensions: string[];
	resources: string[];
	recalculations: string[];
	addressingAttributes: string[];
	standardAttributes: string[];
	standardAttributeSynonyms: Record<string, string>;
	commandSynonyms: Record<string, string>;
	childSynonyms: Record<string, string>;
	operations: string[];
	urlTemplates: string[];
	channels: string[];
	tables: string[];
	cubes: string[];
	functions: string[];
	mainDataCompositionSchema?: string;
	nestedTemplates?: Record<string, EdtTemplateStructureDto[]>;
}

export interface EdtMdChildItemDto {
	name: string;
	synonym?: string;
	comment?: string;
	type?: EdtTypeDescriptionDto;
	localStringProperties?: Record<string, EdtLocalStringEntry[]>;
	scalars?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface EdtTabularSectionPropDto {
	name: string;
	synonym?: string;
	comment?: string;
	attributes: EdtMdChildItemDto[];
	scalars?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface EdtScalarMetaDto {
	kind: 'string' | 'boolean' | 'number' | 'enum' | 'ref' | 'stringList';
	enumName?: string;
	readonly?: boolean;
}

export interface EdtStandardAttributeDto {
	name: string;
	synonym: string;
	comment: string;
	localStringProperties?: Record<string, EdtLocalStringEntry[]>;
	fillChecking?: string;
	fullTextSearch?: string;
	dataHistory?: string;
	fillFromFillingValue?: boolean;
	fillValue?: unknown;
	minValue?: unknown;
	maxValue?: unknown;
	format?: string;
	editFormat?: string;
	mask?: string;
	multiLine?: boolean;
	passwordMode?: boolean;
	extendedEdit?: boolean;
	markNegatives?: boolean;
	quickChoice?: string;
	createOnInput?: string;
	choiceHistoryOnInput?: string;
	toolTip?: string;
	linkByType?: unknown;
	choiceForm?: string;
	objectBelonging?: string;
	propertyStates?: Record<string, string>;
	scalars?: Record<string, unknown>;
}

export interface MdObjectPropertiesDto {
	kind: string;
	internalName: string;
	synonym: string;
	languageCode: string;
	localStringProperties: Record<string, EdtLocalStringEntry[]>;
	comment: string;
	objectBelonging?: string;
	extendedConfigurationObject?: string;
	propertyStates?: Record<string, string>;
	extendable?: boolean;
	extendableProperties?: readonly string[];
	standardAttributes?: readonly EdtStandardAttributeDto[];
	attributes: EdtMdChildItemDto[];
	tabularSections: EdtTabularSectionPropDto[];
	enumValues: EdtMdChildItemDto[];
	dimensions: EdtMdChildItemDto[];
	resources: EdtMdChildItemDto[];
	forms: EdtMdChildItemDto[];
	commands: EdtMdChildItemDto[];
	templates: EdtMdChildItemDto[];
	columns: EdtMdChildItemDto[];
	accountingFlags: EdtMdChildItemDto[];
	extDimensionAccountingFlags: EdtMdChildItemDto[];
	addressingAttributes: EdtMdChildItemDto[];
	recalculations: EdtMdChildItemDto[];
	operations: EdtMdChildItemDto[];
	urlTemplates: EdtMdChildItemDto[];
	channels: EdtMdChildItemDto[];
	tables: EdtMdChildItemDto[];
	cubes: EdtMdChildItemDto[];
	functions: EdtMdChildItemDto[];
	documents?: string[];
	registerRecords?: string[];
	nestedSubsystems?: string[];
	contentRefs?: string[];
	contentMembers?: Array<{ mdObject: string; use: string }>;
	scalars?: Record<string, unknown>;
	scalarMeta?: Record<string, EdtScalarMetaDto>;
	type?: EdtTypeDescriptionDto;
	// Type bridges matching StudioObjectEditorPanel & edtObjectSchema contracts:
	catalog?: Record<string, unknown>;
	document?: Record<string, unknown>;
	enumeration?: Record<string, unknown>;
	constant?: Record<string, unknown>;
	commonModule?: Record<string, unknown>;
	register?: Record<string, unknown>;
	report?: Record<string, unknown>;
	documentJournal?: Record<string, unknown>;
	exchangePlan?: Record<string, unknown>;
	chartOfCharacteristicTypes?: Record<string, unknown>;
	task?: Record<string, unknown>;
	businessProcess?: Record<string, unknown>;
	chartOfAccounts?: Record<string, unknown>;
	chartOfCalculationTypes?: Record<string, unknown>;
	sessionParameter?: Record<string, unknown>;
	documentNumerator?: Record<string, unknown>;
	eventSubscription?: Record<string, unknown>;
	scheduledJob?: Record<string, unknown>;
	commonCommand?: Record<string, unknown>;
	commonAttribute?: Record<string, unknown>;
	commonPicture?: Record<string, unknown>;
	role?: Record<string, unknown>;
	externalDataSource?: Record<string, unknown>;
}

export interface ConfigurationPropertiesDto {
	name: string;
	synonym: string;
	languageCode: string;
	localStringProperties: Record<string, EdtLocalStringEntry[]>;
	comment: string;
	defaultRunMode: string;
	usePurposes: string[];
	usePurposeOptions: string[];
	scriptVariant: string;
	defaultRoles: string[];
	managedApplicationModule: boolean;
	sessionModule: boolean;
	externalConnectionModule: boolean;
	briefInformation: string;
	detailedInformation: string;
	copyright: string;
	vendorInformationAddress: string;
	configurationInformationAddress: string;
	vendor: string;
	version: string;
	updateCatalogAddress: string;
	dataLockControlMode: string;
	objectAutonumerationMode: string;
	modalityUseMode: string;
	synchronousPlatformExtensionAndAddInCallUseMode: string;
	interfaceCompatibilityMode: string;
	compatibilityMode: string;
	configurationExtensionCompatibilityMode: string;
	namePrefix?: string;
	configurationExtensionPurpose?: string;
	objectBelonging?: string;
	keepMappingToExtendedConfigurationObjectsByIDs?: boolean;
	propertyStates?: Record<string, string>;
	defaultLanguage?: string;
	homePageWorkArea?: string;
	startPageWorkingArea?: string;
	synchronousExtensionAndAddInCallUseMode?: string;
	mainClientApplicationWindowMode?: string;
	clientApplicationTheme?: string;
	mainClientApplicationWindowInterfaceVariant?: string;
	clientApplicationWindowsOpenVariant?: string;
	version85InterfaceMigrationMode?: string;
	defaultStyle?: string;
	caption?: string;
	shortCaption?: string;
	defaultReportAppearanceTemplate?: string;
	binaryDataStorageMode?: string;
	databaseTablespacesUseMode?: string;
	binaryDataBlockStorageUseMode?: string;
}

export interface ExternalArtifactPropertiesDto {
	kind: 'ExternalDataProcessor' | 'ExternalReport';
	name: string;
	synonym: string;
	languageCode: string;
	comment: string;
	defaultForm: string;
	help: string;
	attributes: EdtMdChildItemDto[];
	tabularSections: EdtTabularSectionPropDto[];
	forms: EdtFormStructureDto[];
	templates: EdtTemplateStructureDto[];
	commands: EdtMdChildItemDto[];
	mainDataCompositionSchema?: string;
}

export interface ExchangePlanContentItemDto {
	mdObject: string;
	autoRecord: string;
}

export interface SubsystemNode {
	name: string;
	xmlPath: string;
	contentRefs: string[];
	children: SubsystemNode[];
}

export type EdtChildCollectionKind =
	| 'attribute'
	| 'tabularSection'
	| 'tabularAttribute'
	| 'form'
	| 'command'
	| 'template'
	| 'enumValue'
	| 'dimension'
	| 'resource'
	| 'recalculation'
	| 'addressingAttribute'
	| 'column'
	| 'accountingFlag'
	| 'extDimensionAccountingFlag'
	| 'operation'
	| 'urlTemplate'
	| 'channel'
	| 'table'
	| 'cube'
	| 'function'
	| 'operationParameter'
	| 'httpMethod'
	| 'tableField'
	| 'dimensionTable';

const MDO_ARRAY_TAGS = new Set<string>([
	'synonym',
	'explanation',
	'extendedPresentation',
	'toolTip',
	'inputHint',
	'briefInformation',
	'detailedInformation',
	'copyright',
	'vendorInformationAddress',
	'configurationInformationAddress',
	'objectPresentation',
	'extendedObjectPresentation',
	'listPresentation',
	'extendedListPresentation',
	'recordPresentation',
	'extendedRecordPresentation',
	'caption',
	'shortCaption',
	'attributes',
	'tabularSections',
	'standardAttributes',
	'standardTabularSections',
	'forms',
	'commands',
	'templates',
	'enumValues',
	'dimensions',
	'resources',
	'recalculations',
	'addressingAttributes',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'operations',
	'parameters',
	'urlTemplates',
	'methods',
	'channels',
	'tables',
	'fields',
	'cubes',
	'dimensionTables',
	'functions',
	'types',
	'subsystems',
	'content',
	'registerRecords',
	'registeredDocuments',
	'usePurposes',
	'defaultRoles',
	'owners',
	'inputByString',
	'basedOn',
	'characteristics',
	'roles',
	'commonModules',
	'sessionParameters',
	'commonAttributes',
	'exchangePlans',
	'filterCriteria',
	'eventSubscriptions',
	'scheduledJobs',
	'bots',
	'functionalOptions',
	'functionalOptionsParameters',
	'definedTypes',
	'settingsStorages',
	'commonCommands',
	'commandGroups',
	'commonForms',
	'commonTemplates',
	'commonPictures',
	'xdtoPackages',
	'webServices',
	'httpServices',
	'wsReferences',
	'integrationServices',
	'styleItems',
	'styles',
	'languages',
	'catalogs',
	'documents',
	'documentNumerators',
	'sequences',
	'documentJournals',
	'enums',
	'reports',
	'dataProcessors',
	'chartsOfCharacteristicTypes',
	'chartsOfAccounts',
	'chartsOfCalculationTypes',
	'informationRegisters',
	'accumulationRegisters',
	'accountingRegisters',
	'calculationRegisters',
	'businessProcesses',
	'tasks',
	'externalDataSources',
	'constants',
]);

const mdoXmlParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	trimValues: false,
	isArray: (tagName: string) => MDO_ARRAY_TAGS.has(tagName),
});

export const STANDARD_ATTRIBUTE_LABELS: Record<string, string> = {
	Ref: 'Ссылка',
	Code: 'Код',
	Description: 'Наименование',
	Parent: 'Родитель',
	Owner: 'Владелец',
	IsFolder: 'ЭтоГруппа',
	DeletionMark: 'ПометкаУдаления',
	Predefined: 'Предопределенный',
	PredefinedDataName: 'ИмяПредопределенныхДанных',
	Number: 'Номер',
	Date: 'Дата',
	Posted: 'Проведен',
	LineNumber: 'НомерСтроки',
	Recorder: 'Регистратор',
	Period: 'Период',
	Active: 'Активность',
	RecordType: 'ВидДвижения',
	Account: 'Счет',
	Order: 'Порядок',
	OffBalance: 'Забалансовый',
	ValueType: 'ТипЗначения',
	Completed: 'Выполнена',
	RoutePoint: 'ТочкаМаршрута',
	BusinessProcess: 'БизнесПроцесс',
	Started: 'Стартован',
	HeadTask: 'ВедущаяЗадача',
	ThisNode: 'ЭтотУзел',
	SentNo: 'НомерОтправленного',
	ReceivedNo: 'НомерПринятого',
	Type: 'Тип',
	ExtDimension1: 'Субконто1',
	ExtDimension2: 'Субконто2',
	ExtDimension3: 'Субконто3',
	AccountDr: 'СчетДт',
	AccountCr: 'СчетКт',
	ExtDimensionDr1: 'СубконтоДт1',
	ExtDimensionDr2: 'СубконтоДт2',
	ExtDimensionDr3: 'СубконтоДт3',
	ExtDimensionCr1: 'СубконтоКт1',
	ExtDimensionCr2: 'СубконтоКт2',
	ExtDimensionCr3: 'СубконтоКт3',
	CalculationType: 'ВидРасчета',
	RegistrationPeriod: 'ПериодРегистрации',
	ActionPeriod: 'ПериодДействия',
	BegOfActionPeriod: 'НачалоПериодаДействия',
	EndOfActionPeriod: 'КонецПериодаДействия',
	BegOfBasePeriod: 'НачалоБазовогоПериода',
	EndOfBasePeriod: 'КонецБазовогоПериода',
	ReversingEntry: 'Сторно',
};

const ROOT_TAG_TO_KIND: Record<string, string> = {
	Configuration: 'configuration',
	Language: 'language',
	Subsystem: 'subsystem',
	StyleItem: 'styleItem',
	Style: 'style',
	CommonPicture: 'commonPicture',
	SessionParameter: 'sessionParameter',
	Role: 'role',
	CommonTemplate: 'commonTemplate',
	FilterCriterion: 'filterCriterion',
	CommonModule: 'commonModule',
	CommonAttribute: 'commonAttribute',
	ExchangePlan: 'exchangePlan',
	XDTOPackage: 'xdtoPackage',
	WebService: 'webService',
	HTTPService: 'httpService',
	WSReference: 'wsReference',
	EventSubscription: 'eventSubscription',
	ScheduledJob: 'scheduledJob',
	SettingsStorage: 'settingsStorage',
	FunctionalOption: 'functionalOption',
	FunctionalOptionsParameter: 'functionalOptionsParameter',
	DefinedType: 'definedType',
	CommonCommand: 'commonCommand',
	CommandGroup: 'commandGroup',
	Constant: 'constant',
	CommonForm: 'commonForm',
	Catalog: 'catalog',
	Document: 'document',
	DocumentNumerator: 'documentNumerator',
	Sequence: 'sequence',
	DocumentJournal: 'documentJournal',
	Enum: 'enum',
	Report: 'report',
	DataProcessor: 'dataProcessor',
	InformationRegister: 'informationRegister',
	AccumulationRegister: 'accumulationRegister',
	ChartOfCharacteristicTypes: 'chartOfCharacteristicTypes',
	ChartOfAccounts: 'chartOfAccounts',
	AccountingRegister: 'accountingRegister',
	ChartOfCalculationTypes: 'chartOfCalculationTypes',
	CalculationRegister: 'calculationRegister',
	BusinessProcess: 'businessProcess',
	Task: 'task',
	ExternalDataSource: 'externalDataSource',
	Bot: 'bot',
	IntegrationService: 'integrationService',
	ExternalDataProcessor: 'externalDataProcessor',
	ExternalReport: 'externalReport',
};

const KIND_STANDARD_ATTRIBUTES: Record<string, string[]> = {
	catalog: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'IsFolder', 'Owner', 'Parent', 'Description', 'Code'],
	document: ['Ref', 'DeletionMark', 'Date', 'Number', 'Posted'],
	enum: ['Order', 'Ref'],
	chartOfCharacteristicTypes: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'ValueType', 'IsFolder', 'Parent', 'Description', 'Code'],
	chartOfAccounts: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'Parent', 'Description', 'Code', 'Order', 'Type', 'OffBalance'],
	chartOfCalculationTypes: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'Description', 'Code'],
	exchangePlan: ['Ref', 'DeletionMark', 'Code', 'Description', 'ThisNode', 'SentNo', 'ReceivedNo'],
	businessProcess: ['Ref', 'DeletionMark', 'Date', 'Number', 'Started', 'Completed', 'HeadTask'],
	task: ['Ref', 'DeletionMark', 'Date', 'Number', 'Executed', 'RoutePoint', 'BusinessProcess'],
	informationRegister: ['Active', 'LineNumber', 'Recorder', 'Period'],
	accumulationRegister: ['Active', 'LineNumber', 'Recorder', 'Period', 'RecordType'],
	accountingRegister: ['Active', 'Period', 'Recorder', 'LineNumber', 'Account', 'AccountDr', 'AccountCr'],
	calculationRegister: ['Active', 'Recorder', 'LineNumber', 'RegistrationPeriod', 'CalculationType', 'ReversingEntry'],
	documentJournal: ['Type', 'Ref', 'Date', 'Number', 'Posted', 'DeletionMark'],
};

const BRIDGE_KEY_BY_KIND: Record<string, keyof MdObjectPropertiesDto> = {
	catalog: 'catalog',
	document: 'document',
	enum: 'enumeration',
	constant: 'constant',
	commonModule: 'commonModule',
	informationRegister: 'register',
	accumulationRegister: 'register',
	report: 'report',
	dataProcessor: 'report',
	documentJournal: 'documentJournal',
	exchangePlan: 'exchangePlan',
	chartOfCharacteristicTypes: 'chartOfCharacteristicTypes',
	task: 'task',
	businessProcess: 'businessProcess',
	chartOfAccounts: 'chartOfAccounts',
	chartOfCalculationTypes: 'chartOfCalculationTypes',
	sessionParameter: 'sessionParameter',
	documentNumerator: 'documentNumerator',
	eventSubscription: 'eventSubscription',
	scheduledJob: 'scheduledJob',
	commonCommand: 'commonCommand',
	commonAttribute: 'commonAttribute',
	commonPicture: 'commonPicture',
	role: 'role',
	externalDataSource: 'externalDataSource',
};

const CHILD_COLLECTION_META: Record<EdtChildCollectionKind, { xmlTag: string; dirName?: string }> = {
	attribute: { xmlTag: 'attributes' },
	tabularSection: { xmlTag: 'tabularSections' },
	tabularAttribute: { xmlTag: 'attributes' },
	form: { xmlTag: 'forms', dirName: 'Forms' },
	command: { xmlTag: 'commands' },
	template: { xmlTag: 'templates', dirName: 'Templates' },
	enumValue: { xmlTag: 'enumValues' },
	dimension: { xmlTag: 'dimensions' },
	resource: { xmlTag: 'resources' },
	recalculation: { xmlTag: 'recalculations' },
	addressingAttribute: { xmlTag: 'addressingAttributes' },
	column: { xmlTag: 'columns' },
	accountingFlag: { xmlTag: 'accountingFlags' },
	extDimensionAccountingFlag: { xmlTag: 'extDimensionAccountingFlags' },
	operation: { xmlTag: 'operations' },
	urlTemplate: { xmlTag: 'urlTemplates' },
	channel: { xmlTag: 'channels' },
	table: { xmlTag: 'tables' },
	cube: { xmlTag: 'cubes' },
	function: { xmlTag: 'functions' },
	operationParameter: { xmlTag: 'parameters' },
	httpMethod: { xmlTag: 'methods' },
	tableField: { xmlTag: 'fields' },
	dimensionTable: { xmlTag: 'dimensionTables' },
};

const SKIPPED_SCALAR_TAGS = new Set<string>([
	'name',
	'synonym',
	'comment',
	'objectBelonging',
	'extension',
	'extendedConfigurationObject',
	'attributes',
	'tabularSections',
	'standardAttributes',
	'standardTabularSections',
	'forms',
	'commands',
	'templates',
	'enumValues',
	'dimensions',
	'resources',
	'recalculations',
	'addressingAttributes',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'operations',
	'urlTemplates',
	'channels',
	'tables',
	'cubes',
	'functions',
	'subsystems',
	'content',
	'registerRecords',
	'registeredDocuments',
	'type',
	'help',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asArray<T>(v: unknown): T[] {
	if (Array.isArray(v)) {
		return v as T[];
	}
	if (v === undefined || v === null) {
		return [];
	}
	return [v as T];
}

function asString(v: unknown): string {
	if (typeof v === 'string') {
		return v;
	}
	if (typeof v === 'number' || typeof v === 'boolean') {
		return String(v);
	}
	if (isRecord(v) && typeof v['#text'] === 'string') {
		return v['#text'];
	}
	return '';
}

function toBoolean(v: unknown, defaultValue = false): boolean {
	if (typeof v === 'boolean') {
		return v;
	}
	const s = asString(v).trim().toLowerCase();
	if (s === 'true' || s === '1') {
		return true;
	}
	if (s === 'false' || s === '0') {
		return false;
	}
	return defaultValue;
}

function toNumber(v: unknown, defaultValue = 0): number {
	if (typeof v === 'number' && Number.isFinite(v)) {
		return v;
	}
	const s = asString(v).trim();
	if (!s) {
		return defaultValue;
	}
	const n = Number(s);
	return Number.isFinite(n) ? n : defaultValue;
}

export function extractLocalStringEntries(node: unknown): EdtLocalStringEntry[] {
	const out: EdtLocalStringEntry[] = [];
	for (const entry of asArray<unknown>(node)) {
		if (!isRecord(entry)) {
			continue;
		}
		const key = asString(entry.key).trim();
		const value = asString(entry.value);
		if (key || value) {
			out.push({ key: key || 'ru', value });
		}
	}
	return out;
}

export function pickLocalizedText(node: unknown, languageCode = 'ru'): string {
	if (typeof node === 'string') {
		return node;
	}
	const entries = extractLocalStringEntries(node);
	if (entries.length === 0) {
		return '';
	}
	const lower = languageCode.toLowerCase();
	const exact = entries.find((e) => e.key.toLowerCase() === lower);
	if (exact) {
		return exact.value;
	}
	const ru = entries.find((e) => e.key.toLowerCase() === 'ru');
	if (ru) {
		return ru.value;
	}
	return entries[0].value;
}

export function extractEdtRootInfo(parsed: Record<string, unknown>): {
	rootTag: string;
	kind: string;
	root: Record<string, unknown>;
} {
	for (const key of Object.keys(parsed)) {
		if (key === '?xml') {
			continue;
		}
		const shortTag = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
		const val = parsed[key];
		if (isRecord(val)) {
			return {
				rootTag: shortTag,
				kind: ROOT_TAG_TO_KIND[shortTag] || (shortTag.charAt(0).toLowerCase() + shortTag.slice(1)),
				root: val,
			};
		}
	}
	return { rootTag: 'Unknown', kind: 'unknown', root: {} };
}

export function parseMdoXml(xmlText: string): {
	rootTag: string;
	kind: string;
	root: Record<string, unknown>;
} {
	const parsed = mdoXmlParser.parse(xmlText) as Record<string, unknown>;
	return extractEdtRootInfo(parsed);
}

export function parseEdtTypeDescription(typeNode: unknown): EdtTypeDescriptionDto {
	if (!isRecord(typeNode)) {
		return { types: [] };
	}
	const types = asArray<unknown>(typeNode.types)
		.map((t) => asString(t).trim())
		.filter(Boolean);
	const dto: EdtTypeDescriptionDto = { types };
	if (isRecord(typeNode.stringQualifiers)) {
		dto.stringQualifiers = {
			length: toNumber(typeNode.stringQualifiers.length, 10),
			allowedLength: asString(typeNode.stringQualifiers.allowedLength) || 'Variable',
		};
	}
	if (isRecord(typeNode.numberQualifiers)) {
		dto.numberQualifiers = {
			precision: toNumber(typeNode.numberQualifiers.precision, 10),
			scale: toNumber(typeNode.numberQualifiers.scale, 0),
			nonNegative: toBoolean(typeNode.numberQualifiers.nonNegative, false),
		};
	}
	if (isRecord(typeNode.dateQualifiers)) {
		dto.dateQualifiers = {
			dateFractions: asString(typeNode.dateQualifiers.dateFractions) || 'Date',
		};
	}
	if (isRecord(typeNode.binaryDataQualifiers)) {
		dto.binaryDataQualifiers = { ...typeNode.binaryDataQualifiers };
	}
	return dto;
}

export function formatTypeSummary(typeDto: EdtTypeDescriptionDto): string {
	if (!typeDto.types || typeDto.types.length === 0) {
		return '';
	}
	return typeDto.types
		.map((t) => {
			if (t === 'String' && typeDto.stringQualifiers) {
				return `String(${typeDto.stringQualifiers.length})`;
			}
			if (t === 'Number' && typeDto.numberQualifiers) {
				return `Number(${typeDto.numberQualifiers.precision},${typeDto.numberQualifiers.scale})`;
			}
			if (t === 'Date' && typeDto.dateQualifiers) {
				return typeDto.dateQualifiers.dateFractions || 'Date';
			}
			return t;
		})
		.join(', ');
}

/** Finds `Configuration.mdo` starting from an arbitrary `.mdo` file path or project directory. */
export function findConfigurationMdoNear(startPath: string): string | undefined {
	let current = fs.existsSync(startPath) && fs.statSync(startPath).isFile()
		? path.dirname(startPath)
		: startPath;
	for (let depth = 0; depth < 8; depth++) {
		const candidate = path.join(current, 'Configuration', 'Configuration.mdo');
		if (fs.existsSync(candidate)) {
			return candidate;
		}
		const srcCandidate = path.join(current, 'src', 'Configuration', 'Configuration.mdo');
		if (fs.existsSync(srcCandidate)) {
			return srcCandidate;
		}
		const parent = path.dirname(current);
		if (!parent || parent === current) {
			break;
		}
		current = parent;
	}
	return undefined;
}

export function readEdtConfigurationLanguageCode(configMdoOrNearbyPath: string): string {
	const configMdo = configMdoOrNearbyPath.endsWith('Configuration.mdo') && fs.existsSync(configMdoOrNearbyPath)
		? configMdoOrNearbyPath
		: findConfigurationMdoNear(configMdoOrNearbyPath);
	if (!configMdo || !fs.existsSync(configMdo)) {
		return 'ru';
	}
	try {
		const content = fs.readFileSync(configMdo, 'utf8');
		const m = /<languages>Language\.([^<]+)<\/languages>/.exec(content);
		if (m) {
			const langName = m[1].trim();
			const langFile = path.join(path.dirname(path.dirname(configMdo)), 'Languages', langName, `${langName}.mdo`);
			if (fs.existsSync(langFile)) {
				const langContent = fs.readFileSync(langFile, 'utf8');
				const codeMatch = /<languageCode>([^<]+)<\/languageCode>/.exec(langContent);
				if (codeMatch && codeMatch[1].trim()) {
					return codeMatch[1].trim();
				}
			}
			if (/english|английский/i.test(langName)) {
				return 'en';
			}
		}
	} catch {
		// fall back to ru
	}
	return 'ru';
}

function collectLocalStringProperties(
	node: Record<string, unknown>,
	keys: string[] = [
		'synonym',
		'explanation',
		'extendedPresentation',
		'toolTip',
		'inputHint',
		'briefInformation',
		'detailedInformation',
		'copyright',
		'vendorInformationAddress',
		'configurationInformationAddress',
		'objectPresentation',
		'extendedObjectPresentation',
		'listPresentation',
		'extendedListPresentation',
		'recordPresentation',
		'extendedRecordPresentation',
		'caption',
		'shortCaption',
	],
): Record<string, EdtLocalStringEntry[]> {
	const result: Record<string, EdtLocalStringEntry[]> = {};
	for (const k of keys) {
		if (node[k] !== undefined) {
			const entries = extractLocalStringEntries(node[k]);
			if (entries.length > 0) {
				result[k] = entries;
			}
		}
	}
	return result;
}

function resolveTemplateArtifacts(
	objectDir: string,
	templateName: string,
	relBase = path.join('Templates', templateName),
): {
	contentFile: string;
	binaryContent: boolean;
	templateContentKind: string;
} {
	const tplDir = path.join(objectDir, relBase);
	const relBasePosix = relBase.replace(/\\/g, '/');
	if (!fs.existsSync(tplDir)) {
		return { contentFile: '', binaryContent: false, templateContentKind: 'none' };
	}
	const htmldocPath = path.join(tplDir, 'Template.htmldoc');
	if (fs.existsSync(htmldocPath)) {
		const resolvedHtml = resolveHtmldocHtmlFileSync(tplDir, htmldocPath);
		const targetFull = resolvedHtml ?? htmldocPath;
		const relToObjectDir = path.relative(objectDir, targetFull).replace(/\\/g, '/');
		return {
			contentFile: relToObjectDir,
			binaryContent: false,
			templateContentKind: 'html',
		};
	}
	const candidates: Array<{ file: string; kind: string; binary: boolean }> = [
		{ file: 'Template.dcs', kind: 'dcs', binary: false },
		{ file: 'Template.dcsat', kind: 'dcsat', binary: false },
		{ file: 'Template.dcat', kind: 'dcsat', binary: false },
		{ file: 'Template.mxlx', kind: 'mxlx', binary: false },
		{ file: 'Template.mxl', kind: 'mxl', binary: true },
		{ file: 'Template.html', kind: 'html', binary: false },
		{ file: 'Template.txt', kind: 'txt', binary: false },
		{ file: 'Template.xml', kind: 'xml', binary: false },
		{ file: 'Template.grs', kind: 'grs', binary: false },
		{ file: 'Template.geo', kind: 'geo', binary: false },
		{ file: 'Template.bin', kind: 'binary', binary: true },
		{ file: 'Template.addin', kind: 'binary', binary: true },
		{ file: 'Template.docx', kind: 'binary', binary: true },
		{ file: 'Template.xlsx', kind: 'binary', binary: true },
		{ file: 'Template.pdf', kind: 'binary', binary: true },
	];
	for (const c of candidates) {
		const full = path.join(tplDir, c.file);
		if (fs.existsSync(full)) {
			return {
				contentFile: `${relBasePosix}/${c.file}`,
				binaryContent: c.binary,
				templateContentKind: c.kind,
			};
		}
	}
	try {
		const entries = fs.readdirSync(tplDir);
		const first = entries.find((f) => f.startsWith('Template.') && !f.endsWith('.mdo'));
		if (first) {
			const ext = path.extname(first).toLowerCase();
			const isText =
				ext === '.txt' ||
				ext === '.xml' ||
				ext === '.html' ||
				ext === '.htmldoc' ||
				ext === '.dcs' ||
				ext === '.dcsat' ||
				ext === '.dcat' ||
				ext === '.mxlx' ||
				ext === '.grs' ||
				ext === '.geo' ||
				ext === '.json';
			return {
				contentFile: `${relBasePosix}/${first}`,
				binaryContent: !isText,
				templateContentKind: ext === '.dcat' ? 'dcsat' : isText ? ext.slice(1) : 'binary',
			};
		}
	} catch {
		// ignore
	}
	return { contentFile: '', binaryContent: false, templateContentKind: 'none' };
}

function buildStandardAttributesInfo(
	kind: string,
	root: Record<string, unknown>,
	languageCode: string,
	extraNames: string[] = [],
): { standardAttributes: string[]; standardAttributeSynonyms: Record<string, string> } {
	const set = new Set<string>(KIND_STANDARD_ATTRIBUTES[kind] ?? []);
	const synonyms: Record<string, string> = {};

	for (const std of asArray<unknown>(root.standardAttributes)) {
		if (!isRecord(std)) {
			continue;
		}
		const name = asString(std.name).trim();
		if (!name) {
			continue;
		}
		set.add(name);
		const syn = pickLocalizedText(std.synonym, languageCode);
		if (syn) {
			synonyms[name] = syn;
		}
	}

	for (const name of extraNames) {
		set.add(name);
	}

	for (const name of set) {
		if (!synonyms[name] && STANDARD_ATTRIBUTE_LABELS[name]) {
			synonyms[name] = STANDARD_ATTRIBUTE_LABELS[name];
		}
	}

	return {
		standardAttributes: Array.from(set),
		standardAttributeSynonyms: synonyms,
	};
}

function extractExtensionPropertyStates(node: Record<string, unknown>): Record<string, string> | undefined {
	if (!isRecord(node.extension)) {
		return undefined;
	}
	const states: Record<string, string> = {};
	for (const [k, v] of Object.entries(node.extension)) {
		if (k.startsWith('@_') || k.startsWith('#') || k === 'extendedConfigurationObject') {
			continue;
		}
		const s = asString(v).trim();
		if (s) {
			states[k] = s;
		}
	}
	return Object.keys(states).length > 0 ? states : undefined;
}

function buildStandardAttributeDtos(
	kind: string,
	root: Record<string, unknown>,
	languageCode: string,
): EdtStandardAttributeDto[] {
	const byName = new Map<string, EdtStandardAttributeDto>();
	for (const name of KIND_STANDARD_ATTRIBUTES[kind] ?? []) {
		byName.set(name, {
			name,
			synonym: STANDARD_ATTRIBUTE_LABELS[name] ?? '',
			comment: '',
		});
	}
	for (const rawStd of asArray<unknown>(root.standardAttributes)) {
		if (!isRecord(rawStd)) {
			continue;
		}
		const name = asString(rawStd.name).trim();
		if (!name) {
			continue;
		}
		const prev = byName.get(name);
		const synonym = pickLocalizedText(rawStd.synonym, languageCode) || prev?.synonym || STANDARD_ATTRIBUTE_LABELS[name] || '';
		const comment = asString(rawStd.comment) || prev?.comment || '';
		const localStrings = collectLocalStringProperties(rawStd, ['synonym', 'toolTip', 'inputHint']);
		const propStates = extractExtensionPropertyStates(rawStd);
		const scalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(rawStd)) {
			if (
				k.startsWith('@_') ||
				k.startsWith('#') ||
				k === 'name' ||
				k === 'synonym' ||
				k === 'comment' ||
				k === 'extension' ||
				k === 'objectBelonging' ||
				k === 'toolTip' ||
				k === 'inputHint'
			) {
				continue;
			}
			const norm = normalizeScalarValue(v, languageCode);
			if (norm !== undefined) {
				scalars[k] = norm;
			}
		}
		const entry: EdtStandardAttributeDto = {
			name,
			synonym,
			comment,
			...(Object.keys(localStrings).length > 0 ? { localStringProperties: localStrings } : {}),
			...(asString(rawStd.fillChecking).trim() ? { fillChecking: asString(rawStd.fillChecking).trim() } : {}),
			...(asString(rawStd.fullTextSearch).trim() ? { fullTextSearch: asString(rawStd.fullTextSearch).trim() } : {}),
			...(asString(rawStd.dataHistory).trim() ? { dataHistory: asString(rawStd.dataHistory).trim() } : {}),
			...(rawStd.fillFromFillingValue !== undefined ? { fillFromFillingValue: toBoolean(rawStd.fillFromFillingValue, false) } : {}),
			...(asString(rawStd.format).trim() ? { format: asString(rawStd.format).trim() } : {}),
			...(asString(rawStd.editFormat).trim() ? { editFormat: asString(rawStd.editFormat).trim() } : {}),
			...(asString(rawStd.mask).trim() ? { mask: asString(rawStd.mask).trim() } : {}),
			...(rawStd.multiLine !== undefined ? { multiLine: toBoolean(rawStd.multiLine, false) } : {}),
			...(rawStd.passwordMode !== undefined ? { passwordMode: toBoolean(rawStd.passwordMode, false) } : {}),
			...(rawStd.extendedEdit !== undefined ? { extendedEdit: toBoolean(rawStd.extendedEdit, false) } : {}),
			...(rawStd.markNegatives !== undefined ? { markNegatives: toBoolean(rawStd.markNegatives, false) } : {}),
			...(asString(rawStd.quickChoice).trim() ? { quickChoice: asString(rawStd.quickChoice).trim() } : {}),
			...(asString(rawStd.createOnInput).trim() ? { createOnInput: asString(rawStd.createOnInput).trim() } : {}),
			...(asString(rawStd.choiceHistoryOnInput).trim() ? { choiceHistoryOnInput: asString(rawStd.choiceHistoryOnInput).trim() } : {}),
			...(pickLocalizedText(rawStd.toolTip, languageCode) ? { toolTip: pickLocalizedText(rawStd.toolTip, languageCode) } : {}),
			...(asString(rawStd.choiceForm).trim() ? { choiceForm: asString(rawStd.choiceForm).trim() } : {}),
			...(asString(rawStd.objectBelonging).trim() ? { objectBelonging: asString(rawStd.objectBelonging).trim() } : {}),
			...(propStates ? { propertyStates: propStates } : {}),
			...(Object.keys(scalars).length > 0 ? { scalars } : {}),
		};
		byName.set(name, entry);
	}
	return Array.from(byName.values());
}

const ADOPTED_EXTENDABLE_COMMON = [
	'comment',
	'synonym',
	'extendedConfigurationObject',
] as const;

const ADOPTED_EXTENDABLE_BY_KIND: Readonly<Record<string, readonly string[]>> = {
	catalog: [
		'objectPresentation', 'extendedObjectPresentation', 'listPresentation', 'extendedListPresentation', 'explanation',
		'defaultObjectForm', 'defaultFolderForm', 'defaultListForm', 'defaultChoiceForm', 'defaultFolderChoiceForm',
		'objectModule', 'managerModule', 'predefined',
		'hierarchical', 'hierarchyType', 'owners', 'codeLength', 'descriptionLength', 'codeType', 'codeAllowedLength',
	],
	document: [
		'objectPresentation', 'extendedObjectPresentation', 'listPresentation', 'extendedListPresentation', 'explanation',
		'defaultObjectForm', 'defaultListForm', 'defaultChoiceForm', 'objectModule', 'managerModule',
		'numerator', 'numberType', 'numberLength', 'numberAllowedLength', 'numberPeriodicity', 'checkUnique',
	],
	commonModule: [
		'module', 'global', 'clientManagedApplication', 'server', 'externalConnection',
		'serverCall', 'clientOrdinaryApplication', 'returnValuesReuse',
	],
	informationRegister: [
		'recordPresentation', 'extendedRecordPresentation', 'listPresentation', 'extendedListPresentation', 'explanation',
		'defaultRecordForm', 'defaultListForm', 'recordSetModule', 'managerModule',
		'informationRegisterPeriodicity', 'writeMode',
	],
	accumulationRegister: [
		'listPresentation', 'extendedListPresentation', 'explanation',
		'defaultListForm', 'recordSetModule', 'managerModule', 'registerType',
	],
	report: [
		'extendedPresentation', 'explanation', 'mainDataCompositionSchema',
		'defaultForm', 'defaultSettingsForm', 'defaultVariantForm', 'objectModule', 'managerModule',
	],
	dataProcessor: [
		'extendedPresentation', 'explanation',
		'defaultForm', 'objectModule', 'managerModule',
	],
	enum: ['listPresentation', 'extendedListPresentation', 'explanation', 'defaultListForm', 'defaultChoiceForm', 'managerModule'],
	role: ['rights'],
	subsystem: ['content', 'commandInterface', 'explanation', 'picture'],
	commonPicture: ['picture', 'availabilityForChoice', 'availabilityForAppearance'],
	commonAttribute: ['content', 'autoUse', 'dataSeparation', 'separatedDataUse'],
	exchangePlan: ['content', 'defaultObjectForm', 'defaultListForm', 'defaultChoiceForm', 'codeLength', 'codeAllowedLength', 'descriptionLength'],
	language: ['languageCode'],
};

export function readEdtObjectStructure(mdoPath: string): MdObjectStructureDto {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { kind, root } = parseMdoXml(xmlText);
	const objectDir = path.dirname(mdoPath);
	const languageCode = readEdtConfigurationLanguageCode(mdoPath);
	const internalName = asString(root.name).trim() || path.basename(mdoPath, '.mdo');

	const childSynonyms: Record<string, string> = {};
	const commandSynonyms: Record<string, string> = {};

	const mapAttributes = (nodes: unknown): EdtAttributeStructureDto[] => {
		const list: EdtAttributeStructureDto[] = [];
		for (const item of asArray<unknown>(nodes)) {
			if (!isRecord(item)) {
				continue;
			}
			const name = asString(item.name).trim();
			if (!name) {
				continue;
			}
			const synonym = pickLocalizedText(item.synonym, languageCode);
			if (synonym) {
				childSynonyms[name] = synonym;
			}
			list.push({
				name,
				synonym,
				comment: asString(item.comment),
				type: formatTypeSummary(parseEdtTypeDescription(item.type)),
			});
		}
		return list;
	};

	const attributes = mapAttributes(root.attributes);

	const tabularSections: EdtTabularSectionStructureDto[] = [];
	for (const tsNode of asArray<unknown>(root.tabularSections)) {
		if (!isRecord(tsNode)) {
			continue;
		}
		const tsName = asString(tsNode.name).trim();
		if (!tsName) {
			continue;
		}
		const tsSyn = pickLocalizedText(tsNode.synonym, languageCode);
		if (tsSyn) {
			childSynonyms[tsName] = tsSyn;
		}
		const tsStdInfo = buildStandardAttributesInfo('tabularSection', tsNode, languageCode, ['LineNumber']);
		const tsAttrs: EdtAttributeStructureDto[] = [];
		for (const attr of asArray<unknown>(tsNode.attributes)) {
			if (!isRecord(attr)) {
				continue;
			}
			const aName = asString(attr.name).trim();
			if (!aName) {
				continue;
			}
			const aSyn = pickLocalizedText(attr.synonym, languageCode);
			if (aSyn) {
				childSynonyms[`${tsName}.${aName}`] = aSyn;
			}
			tsAttrs.push({
				name: aName,
				synonym: aSyn,
				comment: asString(attr.comment),
				type: formatTypeSummary(parseEdtTypeDescription(attr.type)),
			});
		}
		tabularSections.push({
			name: tsName,
			synonym: tsSyn,
			comment: asString(tsNode.comment),
			attributes: tsAttrs,
			standardAttributes: tsStdInfo.standardAttributes,
			standardAttributeSynonyms: tsStdInfo.standardAttributeSynonyms,
		});
	}

	const standardTabularSections: string[] = [];
	for (const sts of asArray<unknown>(root.standardTabularSections)) {
		if (isRecord(sts)) {
			const n = asString(sts.name).trim();
			if (n) {
				standardTabularSections.push(n);
			}
		} else {
			const s = asString(sts).trim();
			if (s) {
				standardTabularSections.push(s);
			}
		}
	}

	const forms: EdtFormStructureDto[] = [];
	for (const fNode of asArray<unknown>(root.forms)) {
		if (!isRecord(fNode)) {
			continue;
		}
		const fName = asString(fNode.name).trim();
		if (!fName) {
			continue;
		}
		const fSyn = pickLocalizedText(fNode.synonym, languageCode);
		if (fSyn) {
			childSynonyms[fName] = fSyn;
		}
		const formFile = path.join(objectDir, 'Forms', fName, 'Form.form');
		const contentFile = fs.existsSync(formFile) ? `Forms/${fName}/Form.form` : '';
		forms.push({
			name: fName,
			formType: asString(fNode.formType) || 'Managed',
			contentFile,
		});
	}

	const commands: string[] = [];
	for (const cmdNode of asArray<unknown>(root.commands)) {
		if (!isRecord(cmdNode)) {
			continue;
		}
		const cName = asString(cmdNode.name).trim();
		if (!cName) {
			continue;
		}
		commands.push(cName);
		const cSyn = pickLocalizedText(cmdNode.synonym, languageCode);
		if (cSyn) {
			commandSynonyms[cName] = cSyn;
			childSynonyms[cName] = cSyn;
		}
	}

	const templates: EdtTemplateStructureDto[] = [];
	for (const tplNode of asArray<unknown>(root.templates)) {
		if (!isRecord(tplNode)) {
			continue;
		}
		const tName = asString(tplNode.name).trim();
		if (!tName) {
			continue;
		}
		const tSyn = pickLocalizedText(tplNode.synonym, languageCode);
		if (tSyn) {
			childSynonyms[tName] = tSyn;
		}
		const art = resolveTemplateArtifacts(objectDir, tName);
		templates.push({
			name: tName,
			templateType: asString(tplNode.templateType) || 'SpreadsheetDocument',
			contentFile: art.contentFile,
			binaryContent: art.binaryContent,
			templateContentKind: art.templateContentKind,
		});
	}

	const extractSimpleNames = (nodes: unknown): string[] => {
		const result: string[] = [];
		for (const item of asArray<unknown>(nodes)) {
			if (!isRecord(item)) {
				continue;
			}
			const n = asString(item.name).trim();
			if (!n) {
				continue;
			}
			result.push(n);
			const syn = pickLocalizedText(item.synonym, languageCode);
			if (syn) {
				childSynonyms[n] = syn;
			}
		}
		return result;
	};

	const nestedTemplates: Record<string, EdtTemplateStructureDto[]> = {};
	const collectTemplatesFromNodes = (nodes: unknown, relDirPrefix: string): EdtTemplateStructureDto[] => {
		const list: EdtTemplateStructureDto[] = [];
		for (const tplNode of asArray<unknown>(nodes)) {
			if (!isRecord(tplNode)) {
				continue;
			}
			const tName = asString(tplNode.name).trim();
			if (!tName) {
				continue;
			}
			const tSyn = pickLocalizedText(tplNode.synonym, languageCode);
			if (tSyn) {
				childSynonyms[tName] = tSyn;
			}
			const art = resolveTemplateArtifacts(objectDir, tName, path.join(relDirPrefix, tName));
			list.push({
				name: tName,
				templateType: asString(tplNode.templateType) || 'SpreadsheetDocument',
				contentFile: art.contentFile,
				binaryContent: art.binaryContent,
				templateContentKind: art.templateContentKind,
			});
		}
		return list;
	};
	for (const tblNode of asArray<unknown>(root.tables)) {
		if (!isRecord(tblNode)) {
			continue;
		}
		const tblName = asString(tblNode.name).trim();
		if (!tblName) {
			continue;
		}
		const tList = collectTemplatesFromNodes(tblNode.templates, path.join('Tables', tblName, 'Templates'));
		nestedTemplates[`table:${tblName}`] = tList;
	}
	for (const cubeNode of asArray<unknown>(root.cubes)) {
		if (!isRecord(cubeNode)) {
			continue;
		}
		const cubeName = asString(cubeNode.name).trim();
		if (!cubeName) {
			continue;
		}
		const cList = collectTemplatesFromNodes(cubeNode.templates, path.join('Cubes', cubeName, 'Templates'));
		nestedTemplates[`cube:${cubeName}`] = cList;
		for (const dimNode of asArray<unknown>(cubeNode.dimensionTables)) {
			if (!isRecord(dimNode)) {
				continue;
			}
			const dimName = asString(dimNode.name).trim();
			if (!dimName) {
				continue;
			}
			const dList = collectTemplatesFromNodes(
				dimNode.templates,
				path.join('Cubes', cubeName, 'DimensionTables', dimName, 'Templates'),
			);
			nestedTemplates[`dimensionTable:${cubeName}::${dimName}`] = dList;
		}
	}

	const stdInfo = buildStandardAttributesInfo(kind, root, languageCode);
	const mainDataCompositionSchema = asString(root.mainDataCompositionSchema).trim() || undefined;

	return {
		kind,
		internalName,
		attributes,
		tabularSections,
		standardTabularSections,
		forms,
		commands,
		templates,
		values: extractSimpleNames(root.enumValues),
		columns: extractSimpleNames(root.columns),
		accountingFlags: extractSimpleNames(root.accountingFlags),
		extDimensionAccountingFlags: extractSimpleNames(root.extDimensionAccountingFlags),
		dimensions: extractSimpleNames(root.dimensions),
		resources: extractSimpleNames(root.resources),
		recalculations: extractSimpleNames(root.recalculations),
		addressingAttributes: extractSimpleNames(root.addressingAttributes),
		standardAttributes: stdInfo.standardAttributes,
		standardAttributeSynonyms: stdInfo.standardAttributeSynonyms,
		commandSynonyms,
		childSynonyms,
		operations: extractSimpleNames(root.operations),
		urlTemplates: extractSimpleNames(root.urlTemplates),
		channels: extractSimpleNames(root.channels),
		tables: extractSimpleNames(root.tables),
		cubes: extractSimpleNames(root.cubes),
		functions: extractSimpleNames(root.functions),
		...(mainDataCompositionSchema ? { mainDataCompositionSchema } : {}),
		...(Object.keys(nestedTemplates).length > 0 ? { nestedTemplates } : {}),
	};
}

function normalizeScalarValue(val: unknown, languageCode = 'ru'): unknown {
	if (val === undefined || val === null) {
		return undefined;
	}
	if (typeof val === 'string' || typeof val === 'boolean' || typeof val === 'number') {
		if (val === 'true') {
			return true;
		}
		if (val === 'false') {
			return false;
		}
		return val;
	}
	if (Array.isArray(val)) {
		if (val.length > 0 && val.every((item) => isRecord(item) && ('key' in item || 'value' in item))) {
			return pickLocalizedText(val, languageCode);
		}
		return val.map((item) => (isRecord(item) ? asString(item['#text'] ?? item.name ?? '') : asString(item))).filter(Boolean);
	}
	if (isRecord(val)) {
		if ('key' in val || 'value' in val) {
			return pickLocalizedText(val, languageCode);
		}
		if (typeof val['#text'] === 'string') {
			return val['#text'];
		}
		if (typeof val.value === 'string') {
			return val.value;
		}
	}
	return undefined;
}

function inferScalarMeta(key: string, val: unknown): EdtScalarMetaDto {
	if (typeof val === 'boolean') {
		return { kind: 'boolean' };
	}
	if (Array.isArray(val)) {
		return { kind: 'stringList' };
	}
	if (typeof val === 'number') {
		return { kind: 'number' };
	}
	const s = typeof val === 'string' ? val : '';
	if (/^(true|false)$/i.test(s)) {
		return { kind: 'boolean' };
	}
	if (/^\d+$/.test(s) && /length|count|period|size|precision|scale|number/i.test(key)) {
		return { kind: 'number' };
	}
	if (key.endsWith('Ref') || /^(default|basedOn|owners|parent|main|handler|commandGroup)/i.test(key) || /^[A-Za-z]+\.[A-Za-z0-9_А-Яа-яЁё]+$/.test(s)) {
		return { kind: 'ref' };
	}
	return { kind: 'string' };
}

function buildChildItems(nodes: unknown, languageCode: string): EdtMdChildItemDto[] {
	const items: EdtMdChildItemDto[] = [];
	for (const node of asArray<unknown>(nodes)) {
		if (!isRecord(node)) {
			continue;
		}
		const name = asString(node.name).trim();
		if (!name) {
			continue;
		}
		const item: EdtMdChildItemDto = {
			name,
			synonym: pickLocalizedText(node.synonym, languageCode),
			comment: asString(node.comment),
		};
		const toolTip = pickLocalizedText(node.toolTip, languageCode);
		if (toolTip) {
			item.toolTip = toolTip;
		}
		if (isRecord(node.type)) {
			item.type = parseEdtTypeDescription(node.type);
		}
		const localStrings = collectLocalStringProperties(node, ['synonym', 'toolTip', 'inputHint']);
		if (Object.keys(localStrings).length > 0) {
			item.localStringProperties = localStrings;
		}
		const scalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(node)) {
			if (
				k.startsWith('@_') ||
				k.startsWith('#') ||
				k === 'name' ||
				k === 'synonym' ||
				k === 'comment' ||
				k === 'type' ||
				k === 'toolTip' ||
				k === 'inputHint' ||
				k === 'parameters' ||
				k === 'methods' ||
				k === 'fields' ||
				k === 'dimensionTables' ||
				k === 'templates'
			) {
				continue;
			}
			const norm = normalizeScalarValue(v, languageCode);
			if (norm !== undefined) {
				scalars[k] = norm;
				item[k] = norm;
			}
		}
		for (const nestedTag of ['parameters', 'methods', 'fields', 'dimensionTables'] as const) {
			if (node[nestedTag] !== undefined) {
				item[nestedTag] = buildChildItems(node[nestedTag], languageCode);
			}
		}
		if (node.templates !== undefined) {
			item.templates = buildTemplateItems(node.templates, languageCode);
		}
		if (Object.keys(scalars).length > 0) {
			item.scalars = scalars;
		}
		items.push(item);
	}
	return items;
}

function buildFormItems(nodes: unknown, languageCode: string): EdtMdChildItemDto[] {
	const items: EdtMdChildItemDto[] = [];
	for (const node of asArray<unknown>(nodes)) {
		if (!isRecord(node)) {
			continue;
		}
		const name = asString(node.name).trim();
		if (!name) {
			continue;
		}
		const formType = asString(node.formType).trim() || 'Managed';
		const usePurposes = asArray<unknown>(node.usePurposes)
			.map((x) => asString(x).trim())
			.filter(Boolean)
			.join(', ');
		const extendedPresentation = pickLocalizedText(node.extendedPresentation, languageCode);
		const explanation = pickLocalizedText(node.explanation, languageCode);
		const item: EdtMdChildItemDto = {
			name,
			synonym: pickLocalizedText(node.synonym, languageCode),
			comment: asString(node.comment),
			formType,
			usePurposes,
			extendedPresentation,
			explanation,
		};
		const objectBelonging = asString(node.objectBelonging).trim() || undefined;
		if (objectBelonging) {
			item.objectBelonging = objectBelonging;
		}
		const localStrings = collectLocalStringProperties(node, ['synonym', 'extendedPresentation', 'explanation']);
		if (Object.keys(localStrings).length > 0) {
			item.localStringProperties = localStrings;
		}
		const scalars: Record<string, unknown> = {
			formType,
			usePurposes,
		};
		if (node.includeHelpInContents !== undefined) {
			const inc = toBoolean(node.includeHelpInContents, false);
			item.includeHelpInContents = inc;
			scalars.includeHelpInContents = inc;
		}
		for (const [k, v] of Object.entries(node)) {
			if (
				k.startsWith('@_') ||
				k.startsWith('#') ||
				k === 'name' ||
				k === 'synonym' ||
				k === 'comment' ||
				k === 'objectBelonging' ||
				k === 'formType' ||
				k === 'usePurposes' ||
				k === 'includeHelpInContents' ||
				k === 'extendedPresentation' ||
				k === 'explanation' ||
				k === 'help'
			) {
				continue;
			}
			const norm = normalizeScalarValue(v, languageCode);
			if (norm !== undefined) {
				scalars[k] = norm;
				item[k] = norm;
			}
		}
		item.scalars = scalars;
		items.push(item);
	}
	return items;
}

function buildTemplateItems(nodes: unknown, languageCode: string): EdtMdChildItemDto[] {
	const items: EdtMdChildItemDto[] = [];
	for (const node of asArray<unknown>(nodes)) {
		if (!isRecord(node)) {
			continue;
		}
		const name = asString(node.name).trim();
		if (!name) {
			continue;
		}
		const templateType = asString(node.templateType).trim() || 'SpreadsheetDocument';
		const item: EdtMdChildItemDto = {
			name,
			synonym: pickLocalizedText(node.synonym, languageCode),
			comment: asString(node.comment),
			templateType,
		};
		const objectBelonging = asString(node.objectBelonging).trim() || undefined;
		if (objectBelonging) {
			item.objectBelonging = objectBelonging;
		}
		const localStrings = collectLocalStringProperties(node, ['synonym']);
		if (Object.keys(localStrings).length > 0) {
			item.localStringProperties = localStrings;
		}
		const scalars: Record<string, unknown> = {
			templateType,
		};
		for (const [k, v] of Object.entries(node)) {
			if (
				k.startsWith('@_') ||
				k.startsWith('#') ||
				k === 'name' ||
				k === 'synonym' ||
				k === 'comment' ||
				k === 'objectBelonging' ||
				k === 'templateType'
			) {
				continue;
			}
			const norm = normalizeScalarValue(v, languageCode);
			if (norm !== undefined) {
				scalars[k] = norm;
				item[k] = norm;
			}
		}
		item.scalars = scalars;
		items.push(item);
	}
	return items;
}

export function readEdtObjectProperties(mdoPath: string): MdObjectPropertiesDto {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { kind, root } = parseMdoXml(xmlText);
	const languageCode = readEdtConfigurationLanguageCode(mdoPath);
	const internalName = asString(root.name).trim() || path.basename(mdoPath, '.mdo');
	const synonym = pickLocalizedText(root.synonym, languageCode);
	const comment = asString(root.comment);
	const localStringProperties = collectLocalStringProperties(root);
	const objectBelonging = asString(root.objectBelonging).trim() || undefined;
	const extendedConfigurationObject = asString(root.extendedConfigurationObject).trim() || undefined;
	const propertyStates = extractExtensionPropertyStates(root);
	const standardAttributes = buildStandardAttributeDtos(kind, root, languageCode);
	const extendableProperties = objectBelonging
		? Array.from(new Set([
			...ADOPTED_EXTENDABLE_COMMON,
			...(ADOPTED_EXTENDABLE_BY_KIND[kind] ?? []),
			...Object.keys(propertyStates ?? {}),
		]))
		: undefined;

	const tabularSections: EdtTabularSectionPropDto[] = [];
	for (const ts of asArray<unknown>(root.tabularSections)) {
		if (!isRecord(ts)) {
			continue;
		}
		const tsName = asString(ts.name).trim();
		if (!tsName) {
			continue;
		}
		const tsObj: EdtTabularSectionPropDto = {
			name: tsName,
			synonym: pickLocalizedText(ts.synonym, languageCode),
			comment: asString(ts.comment),
			attributes: buildChildItems(ts.attributes, languageCode),
		};
		const tsScalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(ts)) {
			if (
				k.startsWith('@_') ||
				k.startsWith('#') ||
				k === 'name' ||
				k === 'synonym' ||
				k === 'comment' ||
				k === 'attributes' ||
				k === 'standardAttributes'
			) {
				continue;
			}
			const norm = normalizeScalarValue(v, languageCode);
			if (norm !== undefined) {
				tsScalars[k] = norm;
				tsObj[k] = norm;
			}
		}
		if (Object.keys(tsScalars).length > 0) {
			tsObj.scalars = tsScalars;
		}
		tabularSections.push(tsObj);
	}

	const scalars: Record<string, unknown> = {};
	const scalarMeta: Record<string, EdtScalarMetaDto> = {};
	for (const [k, v] of Object.entries(root)) {
		if (k.startsWith('@_') || k.startsWith('#') || SKIPPED_SCALAR_TAGS.has(k)) {
			continue;
		}
		const norm = normalizeScalarValue(v);
		if (norm !== undefined) {
			scalars[k] = norm;
			scalarMeta[k] = inferScalarMeta(k, norm);
		}
	}
	if (kind === 'commonTemplate' && scalars.templateType === undefined) {
		scalars.templateType = 'SpreadsheetDocument';
		scalarMeta.templateType = { kind: 'enum', enumName: 'TemplateType' };
	}

	const registerRecords = asArray<unknown>(root.registerRecords).map((r) => asString(r).trim()).filter(Boolean);
	const registeredDocuments = asArray<unknown>(root.registeredDocuments).map((r) => asString(r).trim()).filter(Boolean);
	const nestedSubsystems = asArray<unknown>(root.subsystems).map((s) => asString(s).trim()).filter(Boolean);

	const contentRefs: string[] = [];
	const contentMembers: Array<{ mdObject: string; use: string }> = [];
	for (const c of asArray<unknown>(root.content)) {
		if (isRecord(c)) {
			const mdObj = asString(c.mdObject || c.metadata).trim();
			const use = asString(c.autoRecord || c.use).trim();
			if (mdObj) {
				contentRefs.push(mdObj);
				contentMembers.push({ mdObject: mdObj, use: use || 'Allow' });
			}
		} else {
			const s = asString(c).trim();
			if (s) {
				contentRefs.push(s);
			}
		}
	}

	const dto: MdObjectPropertiesDto = {
		kind,
		internalName,
		synonym,
		languageCode,
		localStringProperties,
		comment,
		objectBelonging,
		...(extendedConfigurationObject ? { extendedConfigurationObject } : {}),
		propertyStates,
		extendable: !objectBelonging,
		...(extendableProperties ? { extendableProperties } : {}),
		...(standardAttributes.length > 0 ? { standardAttributes } : {}),
		attributes: buildChildItems(root.attributes, languageCode),
		tabularSections,
		enumValues: buildChildItems(root.enumValues, languageCode),
		dimensions: buildChildItems(root.dimensions, languageCode),
		resources: buildChildItems(root.resources, languageCode),
		forms: buildFormItems(root.forms, languageCode),
		commands: buildChildItems(root.commands, languageCode),
		templates: buildTemplateItems(root.templates, languageCode),
		columns: buildChildItems(root.columns, languageCode),
		accountingFlags: buildChildItems(root.accountingFlags, languageCode),
		extDimensionAccountingFlags: buildChildItems(root.extDimensionAccountingFlags, languageCode),
		addressingAttributes: buildChildItems(root.addressingAttributes, languageCode),
		recalculations: buildChildItems(root.recalculations, languageCode),
		operations: buildChildItems(root.operations, languageCode),
		urlTemplates: buildChildItems(root.urlTemplates, languageCode),
		channels: buildChildItems(root.channels, languageCode),
		tables: buildChildItems(root.tables, languageCode),
		cubes: buildChildItems(root.cubes, languageCode),
		functions: buildChildItems(root.functions, languageCode),
		scalars,
		scalarMeta,
	};

	if (registeredDocuments.length > 0) {
		dto.documents = registeredDocuments;
	}
	if (registerRecords.length > 0) {
		dto.registerRecords = registerRecords;
	}
	if (nestedSubsystems.length > 0) {
		dto.nestedSubsystems = nestedSubsystems;
	}
	if (contentRefs.length > 0) {
		dto.contentRefs = contentRefs;
	}
	if (contentMembers.length > 0) {
		dto.contentMembers = contentMembers;
	}
	if (isRecord(root.type)) {
		dto.type = parseEdtTypeDescription(root.type);
	}

	const bridgeKey = BRIDGE_KEY_BY_KIND[kind];
	if (bridgeKey) {
		const bridge: Record<string, unknown> = { ...scalars };
		if (dto.type) {
			bridge.type = dto.type;
		}
		if (kind === 'document') {
			bridge.registerRecords = registerRecords;
		}
		if (kind === 'documentJournal') {
			bridge.registeredDocuments = registeredDocuments;
		}
		if (kind === 'exchangePlan') {
			bridge.content = contentMembers;
		}
		if (kind === 'commonAttribute') {
			bridge.content = contentMembers;
		}
		if (kind === 'informationRegister' || kind === 'accumulationRegister') {
			bridge.registerKind = kind;
		}
		if (kind === 'report' || kind === 'dataProcessor') {
			bridge.reportKind = kind;
		}
		(dto as unknown as Record<string, unknown>)[bridgeKey] = bridge;
	}

	return dto;
}

export function readEdtConfigurationProperties(configMdoPath: string): ConfigurationPropertiesDto {
	const xmlText = fs.readFileSync(configMdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const languageCode = readEdtConfigurationLanguageCode(configMdoPath);
	const cfgDir = path.dirname(configMdoPath);

	const usePurposes = asArray<unknown>(root.usePurposes).map((x) => asString(x).trim()).filter(Boolean);
	const defaultRoles = asArray<unknown>(root.defaultRoles).map((x) => asString(x).trim()).filter(Boolean);
	const localStringProperties = collectLocalStringProperties(root);
	const propertyStates = extractExtensionPropertyStates(root);
	const keepMappingRaw = root.keepMappingToExtendedConfigurationObjectsByIDs;

	return {
		name: asString(root.name).trim() || 'Конфигурация',
		synonym: pickLocalizedText(root.synonym, languageCode),
		languageCode,
		localStringProperties,
		comment: asString(root.comment),
		defaultRunMode: asString(root.defaultRunMode) || 'ManagedApplication',
		usePurposes,
		usePurposeOptions: ['PlatformApplication', 'MobilePlatformApplication'],
		scriptVariant: asString(root.scriptVariant) || 'Russian',
		defaultRoles,
		managedApplicationModule: fs.existsSync(path.join(cfgDir, 'ManagedApplicationModule.bsl')),
		sessionModule: fs.existsSync(path.join(cfgDir, 'SessionModule.bsl')),
		externalConnectionModule: fs.existsSync(path.join(cfgDir, 'ExternalConnectionModule.bsl')),
		briefInformation: pickLocalizedText(root.briefInformation, languageCode),
		detailedInformation: pickLocalizedText(root.detailedInformation, languageCode),
		copyright: pickLocalizedText(root.copyright, languageCode),
		vendorInformationAddress: pickLocalizedText(root.vendorInformationAddress, languageCode),
		configurationInformationAddress: pickLocalizedText(root.configurationInformationAddress, languageCode),
		vendor: asString(root.vendor),
		version: asString(root.version),
		updateCatalogAddress: asString(root.updateCatalogAddress),
		dataLockControlMode: asString(root.dataLockControlMode) || 'Managed',
		objectAutonumerationMode: asString(root.objectAutonumerationMode) || 'NotAutoFree',
		modalityUseMode: asString(root.modalityUseMode) || 'DontUse',
		synchronousPlatformExtensionAndAddInCallUseMode: asString(root.synchronousPlatformExtensionAndAddInCallUseMode) || 'DontUse',
		interfaceCompatibilityMode: asString(root.interfaceCompatibilityMode) || 'Taxi',
		compatibilityMode: asString(root.compatibilityMode) || 'Version8_3_24',
		configurationExtensionCompatibilityMode: asString(root.configurationExtensionCompatibilityMode) || '',
		namePrefix: asString(root.namePrefix) || undefined,
		configurationExtensionPurpose: asString(root.configurationExtensionPurpose) || undefined,
		objectBelonging: asString(root.objectBelonging) || undefined,
		...(keepMappingRaw !== undefined ? { keepMappingToExtendedConfigurationObjectsByIDs: toBoolean(keepMappingRaw, false) } : {}),
		...(propertyStates ? { propertyStates } : {}),
		...(asString(root.defaultLanguage).trim() ? { defaultLanguage: asString(root.defaultLanguage).trim() } : {}),
		...(asString(root.homePageWorkArea).trim() ? { homePageWorkArea: asString(root.homePageWorkArea).trim() } : {}),
		...(asString(root.startPageWorkingArea).trim() ? { startPageWorkingArea: asString(root.startPageWorkingArea).trim() } : {}),
		...(asString(root.synchronousExtensionAndAddInCallUseMode).trim() ? { synchronousExtensionAndAddInCallUseMode: asString(root.synchronousExtensionAndAddInCallUseMode).trim() } : {}),
		...(asString(root.mainClientApplicationWindowMode).trim() ? { mainClientApplicationWindowMode: asString(root.mainClientApplicationWindowMode).trim() } : {}),
		...(asString(root.clientApplicationTheme).trim() ? { clientApplicationTheme: asString(root.clientApplicationTheme).trim() } : {}),
		...(asString(root.mainClientApplicationWindowInterfaceVariant).trim() ? { mainClientApplicationWindowInterfaceVariant: asString(root.mainClientApplicationWindowInterfaceVariant).trim() } : {}),
		...(asString(root.clientApplicationWindowsOpenVariant).trim() ? { clientApplicationWindowsOpenVariant: asString(root.clientApplicationWindowsOpenVariant).trim() } : {}),
		...(asString(root.version85InterfaceMigrationMode).trim() ? { version85InterfaceMigrationMode: asString(root.version85InterfaceMigrationMode).trim() } : {}),
		...(asString(root.defaultStyle).trim() ? { defaultStyle: asString(root.defaultStyle).trim() } : {}),
		...(pickLocalizedText(root.caption, languageCode) ? { caption: pickLocalizedText(root.caption, languageCode) } : {}),
		...(pickLocalizedText(root.shortCaption, languageCode) ? { shortCaption: pickLocalizedText(root.shortCaption, languageCode) } : {}),
		...(asString(root.defaultReportAppearanceTemplate).trim() ? { defaultReportAppearanceTemplate: asString(root.defaultReportAppearanceTemplate).trim() } : {}),
		...(asString(root.binaryDataStorageMode).trim() ? { binaryDataStorageMode: asString(root.binaryDataStorageMode).trim() } : {}),
		...(asString(root.databaseTablespacesUseMode).trim() ? { databaseTablespacesUseMode: asString(root.databaseTablespacesUseMode).trim() } : {}),
		...(asString(root.binaryDataBlockStorageUseMode).trim() ? { binaryDataBlockStorageUseMode: asString(root.binaryDataBlockStorageUseMode).trim() } : {}),
	};
}

export function readEdtExternalArtifactProperties(mdoPath: string): ExternalArtifactPropertiesDto {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { kind, root } = parseMdoXml(xmlText);
	const structure = readEdtObjectStructure(mdoPath);
	const languageCode = readEdtConfigurationLanguageCode(mdoPath);
	return {
		kind: kind === 'externalReport' ? 'ExternalReport' : 'ExternalDataProcessor',
		name: asString(root.name).trim() || path.basename(mdoPath, '.mdo'),
		synonym: pickLocalizedText(root.synonym, languageCode),
		languageCode,
		comment: asString(root.comment),
		defaultForm: asString(root.defaultForm),
		help: asString(root.help),
		attributes: buildChildItems(root.attributes, languageCode),
		tabularSections: readEdtObjectProperties(mdoPath).tabularSections,
		forms: structure.forms,
		templates: structure.templates,
		commands: buildChildItems(root.commands, languageCode),
		...(structure.mainDataCompositionSchema ? { mainDataCompositionSchema: structure.mainDataCompositionSchema } : {}),
	};
}

export function readEdtObjectTypeDescription(mdoPath: string): EdtTypeDescriptionDto {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	return parseEdtTypeDescription(root.type);
}

export function readEdtHttpServiceRootUrl(mdoPath: string): string {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	return asString(root.rootURL).trim();
}

export function readEdtExchangePlanContent(mdoPath: string): ExchangePlanContentItemDto[] {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const out: ExchangePlanContentItemDto[] = [];
	for (const entry of asArray<unknown>(root.content)) {
		if (!isRecord(entry)) {
			continue;
		}
		const mdObject = asString(entry.mdObject).trim();
		if (mdObject) {
			out.push({
				mdObject,
				autoRecord: asString(entry.autoRecord).trim() || 'Allow',
			});
		}
	}
	return out;
}

function readSubsystemNodeRecursive(mdoPath: string, fallbackName: string): SubsystemNode {
	if (!fs.existsSync(mdoPath)) {
		return { name: fallbackName, xmlPath: mdoPath, contentRefs: [], children: [] };
	}
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const name = asString(root.name).trim() || fallbackName;
	const contentRefs = asArray<unknown>(root.content)
		.map((c) => (isRecord(c) ? asString(c.mdObject || c.metadata) : asString(c)).trim())
		.filter(Boolean);

	const children: SubsystemNode[] = [];
	const subDir = path.dirname(mdoPath);
	const declaredChildren = asArray<unknown>(root.subsystems)
		.map((s) => asString(s).trim())
		.filter(Boolean);

	const seen = new Set<string>();
	for (const rawRef of declaredChildren) {
		const childName = rawRef.includes('.') ? rawRef.slice(rawRef.lastIndexOf('.') + 1) : rawRef;
		if (!childName || seen.has(childName)) {
			continue;
		}
		seen.add(childName);
		const childMdo = path.join(subDir, 'Subsystems', childName, `${childName}.mdo`);
		if (fs.existsSync(childMdo)) {
			children.push(readSubsystemNodeRecursive(childMdo, childName));
		} else {
			children.push({ name: childName, xmlPath: childMdo, contentRefs: [], children: [] });
		}
	}

	return { name, xmlPath: mdoPath, contentRefs, children };
}

export function buildEdtSubsystemTree(configMdoPath: string): SubsystemNode[] {
	if (!fs.existsSync(configMdoPath)) {
		return [];
	}
	const xmlText = fs.readFileSync(configMdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const srcRoot = path.dirname(path.dirname(configMdoPath));
	const result: SubsystemNode[] = [];
	const seen = new Set<string>();
	for (const rawRef of asArray<unknown>(root.subsystems)) {
		const ref = asString(rawRef).trim();
		const subName = ref.startsWith('Subsystem.') ? ref.slice('Subsystem.'.length) : ref;
		if (!subName || seen.has(subName)) {
			continue;
		}
		seen.add(subName);
		const subMdo = path.join(srcRoot, 'Subsystems', subName, `${subName}.mdo`);
		if (fs.existsSync(subMdo)) {
			result.push(readSubsystemNodeRecursive(subMdo, subName));
		}
	}
	return result;
}

export function listEdtChildObjectNames(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	tabularName?: string,
): string[] {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const nestedParentMap: Partial<Record<EdtChildCollectionKind, { parentTag: string; childTag: string }>> = {
		tabularAttribute: { parentTag: 'tabularSections', childTag: 'attributes' },
		operationParameter: { parentTag: 'operations', childTag: 'parameters' },
		httpMethod: { parentTag: 'urlTemplates', childTag: 'methods' },
		tableField: { parentTag: 'tables', childTag: 'fields' },
		dimensionTable: { parentTag: 'cubes', childTag: 'dimensionTables' },
	};
	const nestedMeta = nestedParentMap[childKind];
	if (nestedMeta) {
		if (!tabularName) {
			return [];
		}
		for (const parentNode of asArray<unknown>(root[nestedMeta.parentTag])) {
			if (isRecord(parentNode) && asString(parentNode.name).trim() === tabularName) {
				return asArray<unknown>(parentNode[nestedMeta.childTag])
					.filter(isRecord)
					.map((c) => asString(c.name).trim())
					.filter(Boolean);
			}
		}
		return [];
	}
	const meta = CHILD_COLLECTION_META[childKind];
	if (!meta) {
		return [];
	}
	return asArray<unknown>(root[meta.xmlTag])
		.filter(isRecord)
		.map((n) => asString(n.name).trim())
		.filter(Boolean);
}

export function listAllEdtChildObjects(mdoPath: string): Record<string, string[]> {
	const structure = readEdtObjectStructure(mdoPath);
	const out: Record<string, string[]> = {
		attribute: structure.attributes.map((a) => a.name),
		tabularSection: structure.tabularSections.map((t) => t.name),
		form: structure.forms.map((f) => f.name),
		command: structure.commands,
		template: structure.templates.map((t) => t.name),
		enumValue: structure.values,
		dimension: structure.dimensions,
		resource: structure.resources,
		recalculation: structure.recalculations,
		addressingAttribute: structure.addressingAttributes,
		column: structure.columns,
		accountingFlag: structure.accountingFlags,
		extDimensionAccountingFlag: structure.extDimensionAccountingFlags,
		operation: structure.operations,
		urlTemplate: structure.urlTemplates,
		channel: structure.channels,
		table: structure.tables,
		cube: structure.cubes,
		function: structure.functions,
	};
	for (const ts of structure.tabularSections) {
		out[`tabularAttribute:${ts.name}`] = ts.attributes.map((a) => a.name);
	}
	return out;
}
