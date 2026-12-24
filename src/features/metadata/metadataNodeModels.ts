/**
 * Модели узлов дерева и чистые/асинхронные вспомогательные функции навигатора метаданных.
 * Clean-room реализация (`0 sync_fs`).
 * @module metadataNodeModels
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	externalEntry,
	type ConfigurationScope,
	type ExternalRoot,
	type ProjectLayout,
} from '../../shared/workspace/layoutScanner';
import {
	formatOfFile,
	formModuleFileOf,
	moduleFileOf,
	nestedSubsystemsDirectoryOf,
	objectDirectoryOf,
} from '../../shared/workspace/metadataPaths';
import { templateMenuTokenAsync, type TemplateMenuToken } from '../spreadsheet/spreadsheetTemplateCatalog';
import type { EdtTemplateOwnerTarget } from './edtMdoMutator';
import {
	METADATA_OBJECT_NON_EXPANDABLE_TYPES,
	METADATA_OBJECT_SECTION_SOURCES_BY_TYPE,
	METADATA_SECTION_TITLE_BY_SOURCE,
	type MetadataObjectSectionSource,
} from './edtObjectRegistry';
import { canAddMetadataObjectForContext } from './edtBoilerplateNames';
import {
	childKindHasType,
	childKindIsMutatable,
	childKindOfSection,
	childKindSupportsDuplicate,
} from './edtChildMutationSpec';
import type {
	MetadataObjectOpen,
	MetadataSourceDto,
	ProjectMetadataTreeDto,
} from './metadataCatalogTree';
import { ADOPTED_HINT, SUPPORT_HINTS, isAdopted } from './edtObjectBelonging';
import { isPredefinedSupportedKind } from './predefinedSpec';

export interface MdObjectStructureDto {
	readonly kind: string;
	readonly internalName: string;
	readonly attributes: Array<{ name: string; synonym: string; comment: string }>;
	readonly tabularSections: Array<{
		name: string;
		synonym: string;
		comment: string;
		attributes: Array<{ name: string; synonym: string; comment: string }>;
	}>;
	readonly forms: string[];
	readonly commands: string[];
	readonly templates: string[];
	readonly values?: unknown[];
	readonly columns?: unknown[];
	readonly accountingFlags?: unknown[];
	readonly extDimensionAccountingFlags?: unknown[];
	readonly dimensions?: unknown[];
	readonly resources?: unknown[];
	readonly recalculations?: unknown[];
	readonly addressingAttributes?: unknown[];
	readonly operations?: unknown[];
	readonly urlTemplates?: unknown[];
	readonly channels?: unknown[];
	readonly tables?: unknown[];
	readonly cubes?: unknown[];
	readonly functions?: unknown[];
	readonly nestedTemplates?: Readonly<
		Record<string, ReadonlyArray<{ name: string; templateType?: string; contentFile?: string }>>
	>;
}

export interface HttpUrlTemplateMethodInfo {
	readonly name: string;
	readonly httpMethod: string;
	readonly handler: string;
}

export type ObjectModuleKind = 'object' | 'manager' | 'recordset' | 'valueManager' | 'module' | 'form';

export type MetadataSectionKind =
	| 'attributes'
	| 'tabularSections'
	| 'forms'
	| 'commands'
	| 'templates'
	| 'operations'
	| 'urlTemplates'
	| 'channels'
	| 'values'
	| 'columns'
	| 'accountingFlags'
	| 'extDimensionAccountingFlags'
	| 'dimensions'
	| 'resources'
	| 'recalculations'
	| 'addressingAttributes'
	| 'tables'
	| 'cubes'
	| 'functions';

export type MetadataNodeKind =
	| 'attribute'
	| 'tabularSection'
	| 'tabularAttribute'
	| 'form'
	| 'command'
	| 'template'
	| 'operation'
	| 'urlTemplate'
	| 'httpMethod'
	| 'channel'
	| 'value'
	| 'column'
	| 'accountingFlag'
	| 'extDimensionAccountingFlag'
	| 'dimension'
	| 'resource'
	| 'recalculation'
	| 'addressingAttribute'
	| 'table'
	| 'cube'
	| 'dimensionTable'
	| 'function';

export interface MetadataSectionSpec {
	readonly kind: MetadataSectionKind;
	readonly title: string;
	readonly nodeKind: MetadataNodeKind;
	readonly source: MetadataObjectSectionSource;
}

export interface NavigatorSearchSubgroupMatch {
	readonly subgroup: MetadataMdSubgroupTreeItem;
	readonly leaves: readonly MetadataLeafTreeItem[];
}

export interface NavigatorSearchGroupMatch {
	readonly group: MetadataMdGroupTreeItem;
	readonly leaves: readonly MetadataLeafTreeItem[];
	readonly subgroups: readonly NavigatorSearchSubgroupMatch[];
}

export interface NavigatorSearchSourceMatch {
	readonly source: MetadataSourceTreeItem;
	readonly flatLeaves?: readonly MetadataLeafTreeItem[];
	readonly groups: readonly NavigatorSearchGroupMatch[];
	readonly matchCount: number;
}

export interface NavigatorSearchResult {
	readonly sources: readonly NavigatorSearchSourceMatch[];
	readonly totalMatches: number;
	readonly truncated: boolean;
}

const OBJECT_TYPE_ALIASES: Readonly<Record<string, string>> = {
	BusinessProcesses: 'BusinessProcess',
	Catalogs: 'Catalog',
	Documents: 'Document',
	DocumentJournals: 'DocumentJournal',
	Enums: 'Enum',
	Reports: 'Report',
	DataProcessors: 'DataProcessor',
	ChartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartsOfAccounts: 'ChartOfAccounts',
	ChartsOfCalculationTypes: 'ChartOfCalculationTypes',
	InformationRegisters: 'InformationRegister',
	AccumulationRegisters: 'AccumulationRegister',
	AccountingRegisters: 'AccountingRegister',
	CalculationRegisters: 'CalculationRegister',
	Tasks: 'Task',
	ExternalDataSources: 'ExternalDataSource',
	ExchangePlans: 'ExchangePlan',
	FilterCriteria: 'FilterCriterion',
	SettingsStorages: 'SettingsStorage',
	WebServices: 'WebService',
	HTTPServices: 'HTTPService',
	IntegrationServices: 'IntegrationService',
	Bots: 'Bot',
};

const MODULE_TOKEN_BY_KIND: Readonly<Record<ObjectModuleKind, string>> = {
	object: 'mdObjModule',
	manager: 'mdMgrModule',
	recordset: 'mdRecModule',
	valueManager: 'mdValModule',
	module: 'mdModule',
	form: 'mdFormModule',
};

const MODULE_KINDS_BY_TYPE: Readonly<Record<string, readonly ObjectModuleKind[]>> = {
	Catalog: ['object', 'manager'],
	Document: ['object', 'manager'],
	Report: ['object', 'manager'],
	DataProcessor: ['object', 'manager'],
	ChartOfCharacteristicTypes: ['object', 'manager'],
	ChartOfAccounts: ['object', 'manager'],
	ChartOfCalculationTypes: ['object', 'manager'],
	ExchangePlan: ['object', 'manager'],
	BusinessProcess: ['object', 'manager'],
	Task: ['object', 'manager'],
	InformationRegister: ['recordset', 'manager'],
	AccumulationRegister: ['recordset', 'manager'],
	AccountingRegister: ['recordset', 'manager'],
	CalculationRegister: ['recordset', 'manager'],
	DocumentJournal: ['manager'],
	Enum: ['manager'],
	FilterCriterion: ['manager'],
	SettingsStorage: ['manager'],
	Constant: ['valueManager', 'manager'],
	CommonModule: ['module'],
	HTTPService: ['module'],
	WebService: ['module'],
	Bot: ['module'],
	CommonForm: ['form'],
};

const SECTION_KIND_META: Readonly<
	Record<MetadataObjectSectionSource, { kind: MetadataSectionKind; nodeKind: MetadataNodeKind }>
> = {
	attributes: { kind: 'attributes', nodeKind: 'attribute' },
	tabularSections: { kind: 'tabularSections', nodeKind: 'tabularSection' },
	forms: { kind: 'forms', nodeKind: 'form' },
	commands: { kind: 'commands', nodeKind: 'command' },
	templates: { kind: 'templates', nodeKind: 'template' },
	values: { kind: 'values', nodeKind: 'value' },
	columns: { kind: 'columns', nodeKind: 'column' },
	accountingFlags: { kind: 'accountingFlags', nodeKind: 'accountingFlag' },
	extDimensionAccountingFlags: { kind: 'extDimensionAccountingFlags', nodeKind: 'extDimensionAccountingFlag' },
	dimensions: { kind: 'dimensions', nodeKind: 'dimension' },
	resources: { kind: 'resources', nodeKind: 'resource' },
	recalculations: { kind: 'recalculations', nodeKind: 'recalculation' },
	addressingAttributes: { kind: 'addressingAttributes', nodeKind: 'addressingAttribute' },
	operations: { kind: 'operations', nodeKind: 'operation' },
	urlTemplates: { kind: 'urlTemplates', nodeKind: 'urlTemplate' },
	channels: { kind: 'channels', nodeKind: 'channel' },
	tables: { kind: 'tables', nodeKind: 'table' },
	cubes: { kind: 'cubes', nodeKind: 'cube' },
	functions: { kind: 'functions', nodeKind: 'function' },
};

const NON_EXPANDABLE_TYPES = new Set<string>(
	METADATA_OBJECT_NON_EXPANDABLE_TYPES.map((typeName) => normalizeMetadataObjectType(typeName))
);

export const STRUCTURE_SUPPORTED_OBJECT_TYPES = new Set<string>(
	Object.keys(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE).map((typeName) => normalizeMetadataObjectType(typeName))
);

const SECTION_SPECS_BY_TYPE: Record<string, readonly MetadataSectionSpec[]> = Object.fromEntries(
	Object.entries(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE).map(([typeName, sources]) => [
		typeName,
		sources.map((source) => {
			const meta = SECTION_KIND_META[source];
			return {
				kind: meta.kind,
				title: METADATA_SECTION_TITLE_BY_SOURCE[source],
				nodeKind: meta.nodeKind,
				source,
			};
		}),
	])
);

const SECTION_DIR_MAP: Readonly<Record<string, MetadataSectionKind>> = {
	forms: 'forms',
	commands: 'commands',
	templates: 'templates',
};

const TYPE_ICON_FILES: Readonly<Record<string, string>> = {
	Subsystem: 'subsystem.svg',
	CommonModule: 'commonModule.svg',
	SessionParameter: 'sessionParameter.svg',
	Role: 'role.svg',
	CommonAttribute: 'attribute.svg',
	FilterCriterion: 'filterCriteria.svg',
	ExchangePlan: 'exchangePlan.svg',
	EventSubscription: 'eventSubscription.svg',
	ScheduledJob: 'scheduledJob.svg',
	FunctionalOption: 'functionalOption.svg',
	FunctionalOptionsParameter: 'functionalOptionsParameter.svg',
	DefinedType: 'enum.svg',
	CommonCommand: 'command.svg',
	CommandGroup: 'command.svg',
	CommonForm: 'form.svg',
	CommonTemplate: 'template.svg',
	CommonPicture: 'picture.svg',
	XDTOPackage: 'ws.svg',
	WebService: 'ws.svg',
	HTTPService: 'http.svg',
	WSReference: 'wsLink.svg',
	Interface: 'form.svg',
	WebSocketClient: 'wsLink.svg',
	IntegrationService: 'wsLink.svg',
	Bot: 'wsLink.svg',
	StyleItem: 'style.svg',
	Style: 'style.svg',
	Language: 'subsystem.svg',
	PaletteColor: 'style.svg',
	SettingsStorage: 'externalDataSource.svg',
	Constant: 'constant.svg',
	Catalog: 'catalog.svg',
	Document: 'document.svg',
	DocumentNumerator: 'documentNumerator.svg',
	Sequence: 'sequence.svg',
	DocumentJournal: 'documentJournal.svg',
	Enum: 'enum.svg',
	Report: 'report.svg',
	DataProcessor: 'dataProcessor.svg',
	ChartOfCharacteristicTypes: 'chartsOfCharacteristicType.svg',
	ChartOfAccounts: 'chartsOfAccount.svg',
	ChartOfCalculationTypes: 'chartsOfCalculationType.svg',
	InformationRegister: 'informationRegister.svg',
	AccumulationRegister: 'accumulationRegister.svg',
	AccountingRegister: 'accountingRegister.svg',
	CalculationRegister: 'calculationRegister.svg',
	BusinessProcess: 'businessProcess.svg',
	Task: 'task.svg',
	ExternalDataSource: 'externalDataSource.svg',
	ExternalReport: 'report.svg',
	ExternalDataProcessor: 'dataProcessor.svg',
};

const CONTAINER_DEFAULT_TYPES: Readonly<Record<string, string>> = {
	subsystems: 'Subsystem',
	common_subsystem: 'Subsystem',
	commonModules: 'CommonModule',
	common_commonmodule: 'CommonModule',
	sessionParameters: 'SessionParameter',
	common_sessionparam: 'SessionParameter',
	roles: 'Role',
	common_role: 'Role',
	commonAttributes: 'CommonAttribute',
	common_commonattribute: 'CommonAttribute',
	exchangePlans: 'ExchangePlan',
	common_exchangeplan: 'ExchangePlan',
	filterCriteria: 'FilterCriterion',
	common_filtercriterion: 'FilterCriterion',
	eventSubscriptions: 'EventSubscription',
	common_eventsubscription: 'EventSubscription',
	scheduledJobs: 'ScheduledJob',
	common_scheduledjob: 'ScheduledJob',
	commonForms: 'CommonForm',
	common_commonform: 'CommonForm',
	commonTemplates: 'CommonTemplate',
	common_commontemplate: 'CommonTemplate',
	commonPictures: 'CommonPicture',
	common_commonpicture: 'CommonPicture',
	common_xdtopackage: 'XDTOPackage',
	webServices: 'WebService',
	common_webservice: 'WebService',
	httpServices: 'HTTPService',
	common_httpservice: 'HTTPService',
	wsReferences: 'WSReference',
	common_wsreference: 'WSReference',
	common_websocketclient: 'WebSocketClient',
	common_integrationservice: 'IntegrationService',
	common_bot: 'Bot',
	styles: 'Style',
	common_styleitem: 'StyleItem',
	common_style: 'Style',
	common_language: 'Language',
	common_palettecolor: 'PaletteColor',
	common_settingsstorage: 'SettingsStorage',
	common_commoncommand: 'CommonCommand',
	common_commandgroup: 'CommandGroup',
	common_functionaloption: 'FunctionalOption',
	common_functionaloptionsparam: 'FunctionalOptionsParameter',
	common_definedtype: 'DefinedType',
	common_interface: 'Interface',
	constants: 'Constant',
	catalogs: 'Catalog',
	documents: 'Document',
	documentNumerators: 'DocumentNumerator',
	sequences: 'Sequence',
	documentJournals: 'DocumentJournal',
	enums: 'Enum',
	reports: 'Report',
	dataProcessors: 'DataProcessor',
	chartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	chartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	chartOfAccounts: 'ChartOfAccounts',
	chartsOfAccounts: 'ChartOfAccounts',
	chartOfCalculationTypes: 'ChartOfCalculationTypes',
	chartsOfCalculationTypes: 'ChartOfCalculationTypes',
	informationRegisters: 'InformationRegister',
	accumulationRegisters: 'AccumulationRegister',
	accountingRegisters: 'AccountingRegister',
	calculationRegisters: 'CalculationRegister',
	businessProcesses: 'BusinessProcess',
	tasks: 'Task',
	externalDataSources: 'ExternalDataSource',
};

const SECTION_ICON_FILES: Readonly<Record<MetadataSectionKind, string>> = {
	attributes: 'attribute.svg',
	tabularSections: 'tabularSection.svg',
	forms: 'form.svg',
	commands: 'command.svg',
	templates: 'template.svg',
	operations: 'operation.svg',
	urlTemplates: 'urlTemplate.svg',
	channels: 'wsLink.svg',
	values: 'attribute.svg',
	columns: 'column.svg',
	accountingFlags: 'accountingFlag.svg',
	extDimensionAccountingFlags: 'extDimensionAccountingFlag.svg',
	dimensions: 'dimension.svg',
	resources: 'resource.svg',
	recalculations: 'sequence.svg',
	addressingAttributes: 'attribute.svg',
	tables: 'tabularSection.svg',
	cubes: 'catalog.svg',
	functions: 'command.svg',
};

const NODE_KIND_ICON_FILES: Readonly<Record<MetadataNodeKind, string>> = {
	attribute: 'attribute.svg',
	tabularSection: 'tabularSection.svg',
	tabularAttribute: 'attribute.svg',
	form: 'form.svg',
	command: 'command.svg',
	template: 'template.svg',
	operation: 'operation.svg',
	urlTemplate: 'urlTemplate.svg',
	httpMethod: 'command.svg',
	channel: 'wsLink.svg',
	value: 'attribute.svg',
	column: 'column.svg',
	accountingFlag: 'accountingFlag.svg',
	extDimensionAccountingFlag: 'extDimensionAccountingFlag.svg',
	dimension: 'dimension.svg',
	resource: 'resource.svg',
	recalculation: 'sequence.svg',
	addressingAttribute: 'attribute.svg',
	table: 'tabularSection.svg',
	cube: 'catalog.svg',
	dimensionTable: 'catalog.svg',
	function: 'command.svg',
};

const svgIconCache = new Map<string, { light: vscode.Uri; dark: vscode.Uri }>();

function metadataSvgIcon(
	extensionUri: vscode.Uri,
	fileName: string
): { light: vscode.Uri; dark: vscode.Uri } {
	const cacheKey = `${extensionUri.fsPath}\0${fileName}`;
	const cached = svgIconCache.get(cacheKey);
	if (cached) {
		return cached;
	}
	const lightPath = path.join(extensionUri.fsPath, 'resources', 'metadata-tree-icons', fileName);
	const darkPath = path.join(extensionUri.fsPath, 'resources', 'metadata-tree-icons', 'dark', fileName);
	const pair = { light: vscode.Uri.file(lightPath), dark: vscode.Uri.file(darkPath) };
	svgIconCache.set(cacheKey, pair);
	return pair;
}

export function normalizeMetadataObjectType(objectType: string): string {
	return OBJECT_TYPE_ALIASES[objectType] ?? objectType;
}

export function isMetadataCommonForm(objectType: string): boolean {
	return normalizeMetadataObjectType(objectType) === 'CommonForm';
}

export function objectModuleKindsForType(objectType: string): ObjectModuleKind[] {
	return [...(MODULE_KINDS_BY_TYPE[normalizeMetadataObjectType(objectType)] ?? [])];
}

export function objectAcceptsChildNodes(objectType: string): boolean {
	const sources = METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[normalizeMetadataObjectType(objectType)];
	return Boolean(sources && (sources.includes('attributes') || sources.includes('tabularSections')));
}

export function objectModuleFilePath(objectXmlFsPath: string, kind: ObjectModuleKind): string {
	if (kind === 'form') {
		return formModuleFileOf(objectXmlFsPath);
	}
	return moduleFileOf(objectXmlFsPath, kind === 'recordset' ? 'recordSet' : kind);
}

export function sectionSpecsForObjectType(objectType: string): readonly MetadataSectionSpec[] {
	const normalized = normalizeMetadataObjectType(objectType);
	if (NON_EXPANDABLE_TYPES.has(normalized)) {
		return [];
	}
	return SECTION_SPECS_BY_TYPE[normalized] ?? [];
}

export function canExpandMetadataObject(objectType: string): boolean {
	return sectionSpecsForObjectType(objectType).length > 0;
}

export async function resolveTemplateMenuToken(
	objectFile: string,
	templateName?: string,
	relativeTemplateDir?: string
): Promise<TemplateMenuToken | undefined> {
	return templateMenuTokenAsync(objectFile, templateName, relativeTemplateDir);
}

export async function hasNestedSubsystemChildrenAsync(subsystemFile: string): Promise<boolean> {
	const nestedDir = nestedSubsystemsDirectoryOf(path.normalize(subsystemFile));
	try {
		const entries = await fs.readdir(nestedDir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isFile() && entry.name.toLowerCase().endsWith('.xml')) {
				return true;
			}
			if (entry.isDirectory()) {
				try {
					await fs.access(path.join(nestedDir, entry.name, `${entry.name}.mdo`));
					return true;
				} catch {
					// check next entry
				}
			}
		}
	} catch {
		return false;
	}
	return false;
}

export async function readHttpUrlTemplateMethodsAsync(
	objectFileFsPath: string
): Promise<Map<string, HttpUrlTemplateMethodInfo[]>> {
	const result = new Map<string, HttpUrlTemplateMethodInfo[]>();
	let content: string;
	try {
		content = await fs.readFile(objectFileFsPath, 'utf8');
	} catch {
		return result;
	}

	const extractTag = (block: string, tag: string): string => {
		const match = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i').exec(block);
		return match?.[1]?.trim() ?? '';
	};

	const isMdo = objectFileFsPath.toLowerCase().endsWith('.mdo');
	const tplPattern = isMdo
		? /<urlTemplates\b[^>]*>([\s\S]*?)<\/urlTemplates>/g
		: /<URLTemplate\b[^>]*>([\s\S]*?)<\/URLTemplate>/g;
	const methodPattern = isMdo
		? /<methods\b[^>]*>([\s\S]*?)<\/methods>/g
		: /<Method\b[^>]*>([\s\S]*?)<\/Method>/g;

	for (const tplMatch of content.matchAll(tplPattern)) {
		const tplBody = tplMatch[1];
		const tplName = extractTag(tplBody, 'name');
		if (!tplName) {
			continue;
		}
		const methods: HttpUrlTemplateMethodInfo[] = [];
		for (const mMatch of tplBody.matchAll(methodPattern)) {
			const mBody = mMatch[1];
			const name = extractTag(mBody, 'name');
			if (!name) {
				continue;
			}
			methods.push({
				name,
				httpMethod: extractTag(mBody, 'httpMethod') || name,
				handler: extractTag(mBody, 'handler'),
			});
		}
		if (methods.length > 0) {
			result.set(tplName, methods);
		}
	}
	return result;
}

function appendFormatToken(contextValue: string, file: string | undefined): string {
	if (!file) {
		return contextValue;
	}
	return `${contextValue} ${formatOfFile(file) === 'edt' ? 'mdEdt' : 'mdDesigner'}`;
}

export function defaultMetadataLeafOpenCommand(item: MetadataLeafTreeItem): string | undefined {
	if (!item.resourceUri) {
		return undefined;
	}
	const type = normalizeMetadataObjectType(item.objectType);
	if (isMetadataCommonForm(type)) {
		return '1c-agy-tools.metadata.openForm';
	}
	if (type === 'CommonTemplate') {
		return '1c-agy-tools.metadata.openTemplate';
	}
	if (objectModuleKindsForType(type).includes('module')) {
		return '1c-agy-tools.metadata.openModule';
	}
	return '1c-agy-tools.metadata.openProperties';
}

export function metadataObjectOwnsFile(objectXmlAbs: string, fileAbs: string): boolean {
	const normalizedObject = path.normalize(objectXmlAbs);
	const normalizedFile = path.normalize(fileAbs);
	if (normalizedObject.toLowerCase() === normalizedFile.toLowerCase()) {
		return true;
	}
	const dirPrefix = `${objectDirectoryOf(normalizedObject)}${path.sep}`.toLowerCase();
	return normalizedFile.toLowerCase().startsWith(dirPrefix);
}

export function objectChildFromFilePath(
	objectXmlAbs: string,
	fileAbs: string
): { readonly sectionKind: MetadataSectionKind; readonly name: string } | undefined {
	const objectDirPrefix = `${objectDirectoryOf(path.normalize(objectXmlAbs))}${path.sep}`;
	const normalizedFile = path.normalize(fileAbs);
	if (!normalizedFile.toLowerCase().startsWith(objectDirPrefix.toLowerCase())) {
		return undefined;
	}
	const segments = normalizedFile.slice(objectDirPrefix.length).split(path.sep);
	const sectionKind = segments.length >= 2 ? SECTION_DIR_MAP[segments[0].toLowerCase()] : undefined;
	if (!sectionKind) {
		return undefined;
	}
	const childName = segments[1].replace(/\.[^.]+$/, '');
	return childName.length > 0 ? { sectionKind, name: childName } : undefined;
}

export function childNodeSupport(
	ownerSupport: string | undefined,
	ownSupport: string | undefined,
	ownFile: boolean
): string | undefined {
	if (ownSupport === undefined) {
		return ownerSupport;
	}
	if (ownFile) {
		return ownSupport;
	}
	return ownerSupport === 'locked' ? 'locked' : ownSupport;
}

export function childNodeContextValue(nodeKind: MetadataNodeKind, isEdt = true): string {
	const tokens = [`metadataChild_${nodeKind}`];
	if (nodeKind === 'form') {
		tokens.push('metadataObjectForm', 'mdFormModule', 'mdChildDelete');
	}
	if (nodeKind === 'template') {
		if (isEdt) {
			tokens.push('mdChildDelete', 'mdChildEdit');
		}
		return tokens.join(' ');
	}
	if (childKindIsMutatable(nodeKind)) {
		tokens.push('mdChildEdit');
	}
	if (childKindHasType(nodeKind)) {
		tokens.push('mdChildTyped');
	}
	if (childKindSupportsDuplicate(nodeKind)) {
		tokens.push('mdChildDuplicate');
	}
	if (
		nodeKind === 'tabularSection' ||
		nodeKind === 'table' ||
		nodeKind === 'cube' ||
		nodeKind === 'dimensionTable'
	) {
		tokens.push('mdChildAdd');
	}
	return tokens.join(' ');
}

export class MetadataSourceTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		label: string,
		public readonly sourceKind: string,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined,
		expanded?: boolean,
		public readonly support?: string,
		public readonly supportEditingEnabled?: boolean,
		public readonly supportGeneration?: string,
		public readonly unsupportedSchemaVersion?: string,
		version?: string
	) {
		const trimmedVersion = version?.trim();
		super(
			label,
			(expanded ?? sourceKind === 'main')
				? vscode.TreeItemCollapsibleState.Expanded
				: vscode.TreeItemCollapsibleState.Collapsed
		);
		this.contextValue = 'metadataSource';
		if (trimmedVersion) {
			this.description = trimmedVersion;
		}
		if (unsupportedSchemaVersion !== undefined) {
			this.contextValue = 'metadataSourceUnsupported';
		} else if (sourceKind === 'main' || sourceKind === 'extension') {
			this.contextValue = 'metadataSourceConfigLike';
		} else if (sourceKind === 'externalErf' || sourceKind === 'externalEpf') {
			this.contextValue = 'metadataSourceExternalArtifact';
		}
		if (sourceKind === 'main') {
			this.contextValue = `${this.contextValue} mdMainSource`;
		} else if (sourceKind === 'extension') {
			this.contextValue = `${this.contextValue} metadataExtensionRoot`;
		}
		const hasSupport = support === 'locked' || support === 'editable' || supportEditingEnabled === true;
		if (hasSupport) {
			this.contextValue = `${this.contextValue} mdSupportRules`;
		}
		if (supportEditingEnabled === true) {
			this.contextValue = `${this.contextValue} mdSupportRule`;
		}
		this.contextValue = appendFormatToken(this.contextValue, configurationXmlAbs);
		this.iconPath = new vscode.ThemeIcon('root-folder');
		if (hasSupport) {
			this.tooltip =
				supportEditingEnabled === true
					? `Конфигурация поставщика, возможность изменения включена. Правило корня: ${
							support === 'editable' ? 'редактируется с сохранением поддержки' : 'не редактируется'
						}`
					: 'Конфигурация поставщика: возможность изменения включают в конфигураторе. Из дерева метаданных доступно только снятие с поддержки';
		}
	}
}

export class MetadataSourceNoteTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		schemaVersion: string
	) {
		super(
			schemaVersion
				? `Формат выгрузки ${schemaVersion} не поддерживается, состав не показан`
				: 'Формат выгрузки не определён, состав не показан',
			vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = 'metadataSourceNote';
		this.iconPath = new vscode.ThemeIcon('warning');
	}
}

export class MetadataNoticeTreeItem extends vscode.TreeItem {
	constructor(public readonly noticeText: string) {
		super(noticeText, vscode.TreeItemCollapsibleState.None);
		this.contextValue = 'metadataNotice';
		this.iconPath = new vscode.ThemeIcon('info');
	}
}

export class MetadataErrorTreeItem extends vscode.TreeItem {
	constructor(public readonly errorText: string) {
		super(errorText.split(/\r?\n/)[0], vscode.TreeItemCollapsibleState.None);
		this.contextValue = 'metadataError';
		this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
	}
}

export function contextValueForMetadataGroup(sourceId: string, groupId: string): string {
	const prefix = sourceId === 'main' ? `metadataGroup_${groupId}` : `metadataGroupExt_${groupId}`;
	return canAddMetadataObjectForContext(prefix) ? `${prefix} mdCanAdd` : prefix;
}

export function contextValueForMetadataSubgroup(
	sourceId: string,
	groupId: string,
	subgroupId: string
): string {
	const prefix =
		sourceId === 'main'
			? `metadataSubgroup_${groupId}_${subgroupId}`
			: `metadataSubgroupExt_${groupId}_${subgroupId}`;
	return canAddMetadataObjectForContext(prefix) ? `${prefix} mdCanAdd` : prefix;
}

function themeIconForGroupHint(hint: string): vscode.ThemeIcon {
	const map: Readonly<Record<string, string>> = {
		'symbol-namespace': 'symbol-namespace',
		'symbol-numeric': 'symbol-numeric',
		'symbol-color': 'palette',
		person: 'person',
		'symbol-method': 'symbol-method',
		globe: 'globe',
		'symbol-misc': 'symbol-misc',
		terminal: 'terminal',
		layout: 'layout-panel',
		plug: 'plug',
		library: 'library',
		file: 'file',
		book: 'book',
		bracket: 'symbol-enum',
		graph: 'graph',
		tools: 'tools',
		table: 'table',
		account: 'account',
		layers: 'layers',
		'circle-outline': 'circle-outline',
		'symbol-operator': 'symbol-operator',
		'git-branch': 'git-branch',
		tasklist: 'tasklist',
		database: 'database',
		report: 'report',
		'run-below': 'symbol-event',
		question: 'question',
	};
	return new vscode.ThemeIcon(map[hint] ?? 'folder', new vscode.ThemeColor('icon.foreground'));
}

export class MetadataMdGroupTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		label: string,
		iconHint: string,
		hasItems: boolean,
		nestedSubgroupLayout: boolean,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined
	) {
		super(
			label,
			nestedSubgroupLayout || hasItems
				? vscode.TreeItemCollapsibleState.Collapsed
				: vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = contextValueForMetadataGroup(sourceId, groupId);
		this.iconPath = themeIconForGroupHint(iconHint);
	}
}

export class MetadataMdSubgroupTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		public readonly subgroupId: string,
		label: string,
		iconHint: string,
		hasItems: boolean,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined
	) {
		super(
			label,
			hasItems ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = contextValueForMetadataSubgroup(sourceId, groupId, subgroupId);
		this.iconPath = themeIconForGroupHint(iconHint);
	}
}

export interface MetadataLeafExtraOptions {
	readonly templateToken?: TemplateMenuToken;
	readonly hasNestedSubsystems?: boolean;
}

export class MetadataLeafTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		public readonly subgroupId: string | undefined,
		public readonly objectType: string,
		public readonly name: string,
		public readonly relativePath: string | undefined,
		public readonly objectBelonging: string | undefined,
		workspaceRoot: string,
		extensionUri: vscode.Uri,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined,
		public readonly open?: MetadataObjectOpen,
		public readonly support?: string,
		public readonly supportRulesOpen?: boolean,
		public readonly supportGeneration?: string,
		public readonly synonym?: string,
		extraOptions?: MetadataLeafExtraOptions
	) {
		const abs = relativePath && relativePath.length > 0 ? path.join(workspaceRoot, relativePath) : undefined;
		const normalizedType = normalizeMetadataObjectType(objectType);
		const expandable =
			Boolean(abs) &&
			(canExpandMetadataObject(normalizedType) ||
				(normalizedType === 'Subsystem' && extraOptions?.hasNestedSubsystems === true));
		super(
			name,
			expandable ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
		);

		if (abs) {
			this.resourceUri = vscode.Uri.file(abs);
			this.tooltip = abs;
		}
		if (abs && (normalizedType === 'ExternalReport' || normalizedType === 'ExternalDataProcessor')) {
			this.contextValue = 'metadataLeafFile';
		} else if (abs) {
			this.contextValue =
				normalizedType === 'Subsystem' ? 'metadataObjectPropertiesSubsystem' : 'metadataObjectProperties';
		} else {
			this.contextValue = 'metadataLeafNoFile';
			this.tooltip = name;
		}

		if (abs) {
			const tokens: string[] = [];
			if (sourceId === 'main') {
				tokens.push('mdMainSource');
			}
			const moduleKinds = MODULE_KINDS_BY_TYPE[normalizedType];
			if (moduleKinds) {
				tokens.push(...moduleKinds.map((kind) => MODULE_TOKEN_BY_KIND[kind]));
			}
			if (supportRulesOpen && (support === 'locked' || support === 'editable')) {
				tokens.push('mdSupportRule');
			}
			if (normalizedType === 'CommonTemplate' && extraOptions?.templateToken) {
				tokens.push(extraOptions.templateToken);
			}
			if (normalizedType === 'Role') {
				tokens.push('mdRoleRights');
			}
			if (isPredefinedSupportedKind(normalizedType)) {
				tokens.push('mdHasPredefined');
			}
			if (tokens.length > 0) {
				this.contextValue = [this.contextValue, ...tokens].join(' ');
			}
			this.contextValue = appendFormatToken(this.contextValue, configurationXmlAbs ?? abs);
		}

		this.iconPath = metadataSvgIcon(extensionUri, TYPE_ICON_FILES[normalizedType] ?? 'common.svg');

		const hint = isAdopted(objectBelonging)
			? ADOPTED_HINT
			: support === 'locked' || support === 'editable'
				? SUPPORT_HINTS[support]
				: undefined;
		if (hint) {
			this.tooltip = this.tooltip ? `${hint}\n${this.tooltip}` : hint;
		}
		this.description = '';

		const openCmd = defaultMetadataLeafOpenCommand(this);
		if (openCmd) {
			this.command = { command: openCmd, title: 'Открыть', arguments: [this] };
		}
	}
}

export class MetadataSubsystemChildTreeItem extends MetadataLeafTreeItem {
	constructor(
		public readonly parentLeaf: MetadataLeafTreeItem,
		sourceId: string,
		groupId: string,
		subgroupId: string | undefined,
		objectType: string,
		name: string,
		relativePath: string | undefined,
		objectBelonging: string | undefined,
		workspaceRoot: string,
		extensionUri: vscode.Uri,
		configurationXmlAbs: string | undefined,
		metadataRootAbs: string | undefined,
		open?: MetadataObjectOpen,
		support?: string,
		supportRulesOpen?: boolean,
		supportGeneration?: string,
		extraOptions?: MetadataLeafExtraOptions
	) {
		super(
			sourceId,
			groupId,
			subgroupId,
			objectType,
			name,
			relativePath,
			objectBelonging,
			workspaceRoot,
			extensionUri,
			configurationXmlAbs,
			metadataRootAbs,
			open,
			support,
			supportRulesOpen,
			supportGeneration,
			undefined,
			extraOptions
		);
	}
}

function ownerAwareIcon(
	icon: vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri },
	_owner: MetadataLeafTreeItem,
	_ownSupport?: string,
	_ownFile = true
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	return icon;
}

export class MetadataObjectSectionTreeItem extends vscode.TreeItem {
	constructor(
		public readonly key: string,
		public readonly sectionKind: MetadataSectionKind,
		label: string,
		hasChildren: boolean,
		extensionUri: vscode.Uri,
		public readonly owner: MetadataLeafTreeItem,
		public readonly templateOwnerTarget?: EdtTemplateOwnerTarget
	) {
		super(label, hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		this.contextValue = appendFormatToken(
			childKindOfSection(sectionKind) || sectionKind === 'forms'
				? 'metadataObjectSection mdSectionAdd'
				: 'metadataObjectSection',
			owner.configurationXmlAbs ?? owner.resourceUri?.fsPath
		);
		this.iconPath = ownerAwareIcon(
			metadataSvgIcon(extensionUri, SECTION_ICON_FILES[sectionKind] ?? 'common.svg'),
			owner
		);
	}
}

export class MetadataObjectNodeTreeItem extends vscode.TreeItem {
	constructor(
		public readonly key: string,
		public readonly nodeKind: MetadataNodeKind,
		public readonly name: string,
		label: string,
		hasChildren: boolean,
		extensionUri: vscode.Uri,
		public readonly owner: MetadataLeafTreeItem,
		public readonly tabularSectionName?: string,
		public readonly support?: string,
		public readonly handlerName?: string,
		public readonly templateOwnerTarget?: EdtTemplateOwnerTarget,
		templateToken?: TemplateMenuToken
	) {
		super(label, hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		const formatAnchor = owner.configurationXmlAbs ?? owner.resourceUri?.fsPath;
		const isEdt = !formatAnchor || formatOfFile(formatAnchor) === 'edt';
		this.contextValue = appendFormatToken(childNodeContextValue(nodeKind, isEdt), formatAnchor);

		const ownFile = nodeKind === 'form' || nodeKind === 'template';
		const effectiveSupport = childNodeSupport(owner.support, support, ownFile);
		if (owner.supportRulesOpen && (effectiveSupport === 'locked' || effectiveSupport === 'editable')) {
			this.contextValue = `${this.contextValue} mdSupportRule`;
		}

		this.iconPath = ownerAwareIcon(
			metadataSvgIcon(extensionUri, NODE_KIND_ICON_FILES[nodeKind] ?? 'common.svg'),
			owner,
			support,
			ownFile
		);

		if (nodeKind === 'httpMethod') {
			if (handlerName) {
				this.description = handlerName;
			}
			this.command = {
				command: '1c-agy-tools.metadata.openHttpMethodHandler',
				title: 'Открыть обработчик метода',
				arguments: [this],
			};
			return;
		}
		if (nodeKind === 'form') {
			this.command = {
				command: '1c-agy-tools.metadata.openForm',
				title: 'Открыть форму',
				arguments: [this],
			};
			return;
		}
		if (nodeKind === 'template') {
			if (templateToken) {
				this.contextValue = `${this.contextValue} ${templateToken}`;
			}
			this.command = {
				command: templateToken === 'mdDcs' ? '1c-agy-tools.metadata.openDcs' : '1c-agy-tools.metadata.openTemplate',
				title: templateToken === 'mdDcs' ? 'Открыть схему компоновки' : 'Открыть макет',
				arguments: [this],
			};
			return;
		}
		this.command = {
			command: '1c-agy-tools.metadata.openProperties',
			title: 'Свойства',
			arguments: [this],
		};
	}
}

export function metadataCommandConfiguration(
	commandArgs: readonly unknown[],
	selected: unknown
): { cfgPath: string; cfRoot: string } | undefined {
	for (const node of [...commandArgs, selected]) {
		if (
			(node instanceof MetadataMdGroupTreeItem ||
				node instanceof MetadataMdSubgroupTreeItem ||
				node instanceof MetadataLeafTreeItem) &&
			node.configurationXmlAbs &&
			node.metadataRootAbs
		) {
			return { cfgPath: node.configurationXmlAbs, cfRoot: node.metadataRootAbs };
		}
	}
	return undefined;
}

export function metadataCommandTarget(arg: unknown): vscode.Uri | string | undefined {
	if (arg instanceof vscode.Uri) {
		return arg;
	}
	if (arg instanceof MetadataObjectNodeTreeItem || arg instanceof MetadataObjectSectionTreeItem) {
		return metadataCommandTarget(arg.owner);
	}
	if (
		arg instanceof MetadataSourceTreeItem ||
		arg instanceof MetadataMdGroupTreeItem ||
		arg instanceof MetadataMdSubgroupTreeItem ||
		arg instanceof MetadataLeafTreeItem
	) {
		return arg.resourceUri ?? arg.configurationXmlAbs ?? arg.metadataRootAbs;
	}
	if (arg instanceof vscode.TreeItem) {
		return arg.resourceUri;
	}
	return undefined;
}

function isMetadataTreeNode(arg: unknown): boolean {
	return (
		arg instanceof MetadataSourceTreeItem ||
		arg instanceof MetadataMdGroupTreeItem ||
		arg instanceof MetadataMdSubgroupTreeItem ||
		arg instanceof MetadataLeafTreeItem ||
		arg instanceof MetadataObjectSectionTreeItem ||
		arg instanceof MetadataObjectNodeTreeItem
	);
}

export function metadataCommandRoot(
	args: readonly unknown[],
	treeRoot: string | undefined,
	projectOfFile: (target: vscode.Uri | string) => string | undefined
): string | undefined {
	for (const arg of args) {
		const target = metadataCommandTarget(arg);
		if (target !== undefined) {
			return treeRoot !== undefined && isMetadataTreeNode(arg) ? treeRoot : projectOfFile(target);
		}
	}
	return undefined;
}

export function extensionDirsOf(scope: ConfigurationScope): readonly string[] {
	return [...scope.extensions, ...scope.testExtensions]
		.map((item) => item.dir)
		.sort((left, right) => left.localeCompare(right));
}

export function sameExtensionDirs(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((dir, index) => dir === right[index]);
}

export function externalSignature(layout: ProjectLayout): string {
	return [...layout.processors, ...layout.reports, ...layout.testProcessors]
		.map((item) => `${item.kind}:${item.format}:${item.name}:${item.dir}`)
		.sort((left, right) => left.localeCompare(right))
		.join('\n');
}

function compareExternalRoots(left: ExternalRoot, right: ExternalRoot): number {
	return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
}

function makeExternalSourceDto(
	root: string,
	kind: string,
	id: string,
	label: string,
	iconHint: string,
	objectType: string,
	items: readonly ExternalRoot[]
): MetadataSourceDto | undefined {
	if (items.length === 0) {
		return undefined;
	}
	return {
		kind,
		id,
		label,
		configurationXmlRelativePath: '',
		metadataRootRelativePath: '',
		schemaSupported: true,
		groups: [
			{
				id: 'content',
				label: '',
				iconHint,
				items: items.map((item) => ({
					objectType,
					name: item.name,
					relativePath: path.relative(root, externalEntry(item)).split(path.sep).join('/'),
				})),
			},
		],
	};
}

export function externalSourcesFromLayout(root: string, layout: ProjectLayout): ProjectMetadataTreeDto {
	const allExternals = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	const reports = allExternals.filter((item) => item.kind === 'report').sort(compareExternalRoots);
	const processors = allExternals.filter((item) => item.kind === 'processor').sort(compareExternalRoots);
	const sources = [
		makeExternalSourceDto(root, 'externalErf', 'external-erf', 'Внешние отчёты', 'report', 'ExternalReport', reports),
		makeExternalSourceDto(
			root,
			'externalEpf',
			'external-epf',
			'Внешние обработки',
			'run-below',
			'ExternalDataProcessor',
			processors
		),
	].filter((source): source is MetadataSourceDto => source !== undefined);
	return { projectRoot: root, mainSchemaVersion: '', mainSchemaVersionFlag: '', sources };
}

export function metadataSourceIcon(
	sourceKind: string,
	extensionUri: vscode.Uri
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	if (sourceKind === 'externalErf') {
		return metadataSvgIcon(extensionUri, 'report.svg');
	}
	if (sourceKind === 'externalEpf') {
		return metadataSvgIcon(extensionUri, 'dataProcessor.svg');
	}
	if (sourceKind === 'extension') {
		return metadataSvgIcon(extensionUri, 'extension.svg');
	}
	return metadataSvgIcon(extensionUri, 'folder.svg');
}

export function preferredObjectType(
	groupOrSubgroupId: string,
	items: readonly { objectType: string }[]
): string | undefined {
	const raw = items[0]?.objectType ?? CONTAINER_DEFAULT_TYPES[groupOrSubgroupId];
	return raw ? normalizeMetadataObjectType(raw) : undefined;
}

export function metadataGroupIcon(
	groupOrSubgroupId: string,
	extensionUri: vscode.Uri,
	iconHint: string,
	representativeObjectType?: string
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	if (representativeObjectType) {
		return metadataSvgIcon(
			extensionUri,
			TYPE_ICON_FILES[normalizeMetadataObjectType(representativeObjectType)] ?? 'common.svg'
		);
	}
	const hintIcons: Readonly<Record<string, string>> = {
		'symbol-namespace': 'subsystem.svg',
		'symbol-numeric': 'documentNumerator.svg',
		'symbol-color': 'style.svg',
		person: 'role.svg',
		'symbol-method': 'commonModule.svg',
		globe: 'ws.svg',
		terminal: 'commonModule.svg',
		layout: 'form.svg',
		plug: 'wsLink.svg',
		library: 'catalog.svg',
		file: 'document.svg',
		book: 'report.svg',
		bracket: 'enum.svg',
		graph: 'businessProcess.svg',
		tools: 'dataProcessor.svg',
		table: 'informationRegister.svg',
		account: 'accountingRegister.svg',
		layers: 'sequence.svg',
		tasklist: 'task.svg',
		database: 'externalDataSource.svg',
		report: 'report.svg',
		'run-below': 'eventSubscription.svg',
	};
	const fileName = groupOrSubgroupId === 'common' ? 'common.svg' : hintIcons[iconHint] ?? 'folder.svg';
	return metadataSvgIcon(extensionUri, fileName);
}

function structureValueName(value: unknown): string {
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value !== 'object' || value === null) {
		return '';
	}
	const rec = value as Record<string, unknown>;
	for (const key of ['name', 'Name', 'value', 'Value']) {
		const raw = rec[key];
		if (typeof raw === 'string' && raw.trim().length > 0) {
			return raw.trim();
		}
	}
	return '';
}

function structureNamedList(value: unknown): Array<{ name: string; synonym: string; comment: string }> {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: Array<{ name: string; synonym: string; comment: string }> = [];
	for (const entry of value) {
		const name = structureValueName(entry);
		if (!name) {
			continue;
		}
		const rec = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : undefined;
		out.push({
			name,
			synonym: typeof rec?.synonym === 'string' ? rec.synonym : '',
			comment: typeof rec?.comment === 'string' ? rec.comment : '',
		});
	}
	return out;
}

export function objectStructureTabularSectionsList(
	value: unknown
): Array<{
	name: string;
	synonym: string;
	comment: string;
	attributes: Array<{ name: string; synonym: string; comment: string }>;
}> {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: Array<{
		name: string;
		synonym: string;
		comment: string;
		attributes: Array<{ name: string; synonym: string; comment: string }>;
	}> = [];
	for (const entry of value) {
		if (typeof entry !== 'object' || entry === null) {
			continue;
		}
		const rec = entry as Record<string, unknown>;
		const name = structureValueName(rec.name ?? rec.Name ?? rec);
		if (!name) {
			continue;
		}
		out.push({
			name,
			synonym: typeof rec.synonym === 'string' ? rec.synonym : '',
			comment: typeof rec.comment === 'string' ? rec.comment : '',
			attributes: structureNamedList(rec.attributes),
		});
	}
	return out;
}

export function objectStructureItemsForSection(
	dto: MdObjectStructureDto,
	source: MetadataObjectSectionSource
): string[] {
	if (source === 'attributes') {
		return structureNamedList(dto.attributes).map((item) => item.name);
	}
	if (source === 'tabularSections') {
		return objectStructureTabularSectionsList(dto.tabularSections).map((item) => item.name);
	}
	const raw = dto[source];
	if (!Array.isArray(raw)) {
		return [];
	}
	return Array.from(new Set(raw.map(structureValueName).filter((name) => name.length > 0)));
}

export function groupKey(sourceId: string, groupId: string): string {
	return `${sourceId}|${groupId}`;
}

export function subgroupKey(sourceId: string, groupId: string, subgroupId: string): string {
	return `${sourceId}|${groupId}|${subgroupId}`;
}

export function isExternalArtifactSourceKind(kind: string): boolean {
	return kind === 'externalErf' || kind === 'externalEpf';
}
