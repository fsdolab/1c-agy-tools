/**
 * Чистый Node-адаптер (100% 1C:EDT-first, без `vscode`) для чтения, модификации,
 * валидации и управления дочерними узлами объектов метаданных `.mdo`.
 *
 * @module edtObjectAdapter
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	findConfigurationMdoNear,
	readEdtConfigurationLanguageCode,
	readEdtConfigurationProperties,
	readEdtExchangePlanContent,
	readEdtExternalArtifactProperties,
	readEdtObjectProperties,
	readEdtObjectStructure,
	type ConfigurationPropertiesDto,
	type EdtChildCollectionKind,
	type ExchangePlanContentItemDto,
	type ExternalArtifactPropertiesDto,
	type MdObjectPropertiesDto,
	type MdObjectStructureDto,
} from './edtMdoParser';
import {
	addEdtMdChildNode,
	addEdtObjectForm,
	addEdtObjectTemplate as addEdtObjectTemplateCore,
	deleteEdtMdChildNode,
	deleteEdtObjectTemplate,
	duplicateEdtMdChildNode,
	renameEdtMdChildNode,
	renameEdtObjectTemplate,
	reorderEdtMdChildNodes,
	setEdtMainDataCompositionSchema,
	writeEdtConfigurationProperties,
	writeEdtExchangePlanContent,
	writeEdtExternalArtifactProperties,
	writeEdtObjectProperties,
	type EdtTemplateOwnerTarget,
} from './edtMdoMutator';
import { normalizeTemplateTypeToUi, normalizeTemplateTypeToXml } from './edtTemplateScaffold';
import {
	EDT_SUPPORT_RULES_FILE,
	parseEdtSupportRulesXml,
	type EdtObjectSupportInfo,
} from './edtSupportRules';
import {
	getEdtEnumLabels,
	getEdtObjectEnums,
	getEdtEnumValueLabel,
} from './edtEnumCatalog';
import {
	constToEdtLiteral,
	edtLiteralToConst,
	edtTypeToUiType,
	uiTypeToEdtType,
	type EdtValidationIssue,
	type MetadataEditOption,
	type MetadataEditTabSpec,
	type MetadataEnumDictionary,
	type MetadataRefTypeDictionary,
} from './edtObjectFieldTypes';
import {
	EDT_OBJECT_DESCRIPTORS,
	mdObjectKindLabels,
	resolveEdtObjectDescriptor,
} from './edtObjectRegistry';
import {
	buildEdtConfigurationTabs,
	buildEdtExternalArtifactTabs,
	buildEdtObjectTabs,
	type EdtSchemaContext,
} from './edtObjectSchema';
import {
	evaluateEdtObjectRules,
	validateEdtObject,
	type EdtRulesContext,
} from './edtObjectRules';

/** Опции чтения и адаптации модели редактора объекта 1C:EDT. */
export interface EdtReadViewModelOptions {
	readonly v8Version?: string;
	readonly compatibilityMode?: string;
	readonly interfaceCompatibilityMode?: string;
	readonly isMobileApplicationOnly?: boolean;
	readonly filterModifiedOnly?: boolean;
	readonly hasManyEditingObjects?: boolean;
	readonly baseMdoPath?: string;
	readonly editLanguage?: string;
}

/** Модель редактора объекта метаданных для UI-слоя и Палитры свойств. */
export interface EdtObjectViewModel {
	readonly ok: boolean;
	readonly mdoPath: string;
	readonly parseMs: number;
	readonly mtimeMs: number;
	readonly dto: MdObjectPropertiesDto;
	readonly rawDto: MdObjectPropertiesDto;
	readonly structure: MdObjectStructureDto;
	readonly tabs: MetadataEditTabSpec[];
	readonly issues: EdtValidationIssue[];
	readonly support?: EdtObjectSupportInfo;
	readonly refTypes: MetadataRefTypeDictionary;
	readonly enums: MetadataEnumDictionary;
	readonly error?: string;
}

/** Модель редактора конфигурации (`Configuration.mdo`). */
export interface EdtConfigurationViewModel {
	readonly ok: boolean;
	readonly mdoPath: string;
	readonly parseMs: number;
	readonly mtimeMs: number;
	readonly dto: ConfigurationPropertiesDto;
	readonly rawDto: ConfigurationPropertiesDto;
	readonly tabs: MetadataEditTabSpec[];
	readonly issues: EdtValidationIssue[];
	readonly isExtension: boolean;
	readonly refTypes: MetadataRefTypeDictionary;
	readonly enums: MetadataEnumDictionary;
	readonly error?: string;
}

/** Модель редактора внешней обработки или внешнего отчёта. */
export interface EdtExternalArtifactViewModel {
	readonly ok: boolean;
	readonly mdoPath: string;
	readonly parseMs: number;
	readonly mtimeMs: number;
	readonly dto: ExternalArtifactPropertiesDto;
	readonly rawDto: ExternalArtifactPropertiesDto;
	readonly structure: MdObjectStructureDto;
	readonly tabs: MetadataEditTabSpec[];
	readonly issues: EdtValidationIssue[];
	readonly refTypes: MetadataRefTypeDictionary;
	readonly enums: MetadataEnumDictionary;
	readonly error?: string;
}

/** Свойства исходного файла в проекте 1C:EDT. */
export interface EdtSourceProperties {
	readonly exists: boolean;
	readonly fsPath: string;
	readonly fileName: string;
	readonly ext: string;
	readonly sizeBytes: number;
	readonly lineCount: number;
	readonly encoding: 'UTF-8' | 'UTF-8-BOM' | 'UTF-16LE' | 'UTF-16BE' | 'Binary';
	readonly hasBom: boolean;
	readonly eol: 'CRLF' | 'LF' | 'Mixed' | 'None';
	readonly isBsl: boolean;
	readonly isMdo: boolean;
	readonly isForm: boolean;
	readonly isDcs: boolean;
	readonly isEdtProjectFile: boolean;
	readonly edtSrcRoot?: string;
	readonly ownerKind?: string;
	readonly ownerName?: string;
	readonly ownerMdoPath?: string;
	readonly moduleType?: string;
}

const REF_PREFIX_BY_MD_KIND: Readonly<Record<string, string>> = {
	Catalog: 'CatalogRef',
	Document: 'DocumentRef',
	Enum: 'EnumRef',
	ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypesRef',
	ChartOfAccounts: 'ChartOfAccountsRef',
	ChartOfCalculationTypes: 'ChartOfCalculationTypesRef',
	ExchangePlan: 'ExchangePlanRef',
	BusinessProcess: 'BusinessProcessRef',
	Task: 'TaskRef',
	DefinedType: 'DefinedType',
	DocumentNumerator: 'DocumentNumerator',
	CommonForm: 'CommonForm',
	CommonModule: 'CommonModule',
	CommonPicture: 'CommonPicture',
	CommonTemplate: 'CommonTemplate',
	CommonCommand: 'CommonCommand',
	CommandGroup: 'CommandGroup',
	Role: 'Role',
	Language: 'Language',
	StyleItem: 'StyleItem',
	Style: 'Style',
	SettingsStorage: 'SettingsStorage',
	InformationRegister: 'InformationRegister',
	AccumulationRegister: 'AccumulationRegister',
	AccountingRegister: 'AccountingRegister',
	CalculationRegister: 'CalculationRegister',
	DocumentJournal: 'DocumentJournal',
	Sequence: 'Sequence',
	SessionParameter: 'SessionParameter',
};

const MD_BOOLEAN_HINTS = new Set([
	'hierarchical', 'limitLevelCount', 'foldersOnTop', 'checkUnique', 'autonumbering',
	'useStandardCommands', 'includeHelpInContents', 'quickChoice', 'createOnInput',
	'distributedInfoBase', 'includeConfigurationExtensions', 'server', 'serverCall',
	'global', 'clientManagedApplication', 'clientOrdinaryApplication', 'externalConnection',
	'privileged', 'predefinedDataUpdate', 'editType', 'actionPeriod', 'correspondence',
	'mainFilterOnPeriod', 'enableTotalsSplitting', 'postInPrivilegedMode', 'unpostInPrivilegedMode',
	'realTimePosting', 'sequenceFillingAuto', 'autoUse', 'keepMappingToExtendedConfigurationObjectsByIDs',
	'useManagedFormInOrdinaryApplication', 'executeAfterWriteDataHistoryVersionProcessing',
	'usePurposes', 'passwordMode', 'multiLine', 'extendedEdit', 'markNegatives', 'indexing',
]);

const PASSTHROUGH_TEXT_KEYS = new Set([
	'name', 'internalName', 'synonym', 'comment', 'objectType', 'kind', 'languageCode',
	'objectBelonging', 'extendedConfigurationObject', 'handler', 'methodName',
	'rootURL', 'namespace', 'httpMethod', 'defaultForm', 'defaultObjectForm', 'defaultFolderForm',
	'defaultListForm', 'defaultChoiceForm', 'defaultFolderChoiceForm', 'defaultRecordForm',
	'auxiliaryObjectForm', 'auxiliaryListForm', 'auxiliaryChoiceForm', 'auxiliaryFolderForm',
	'auxiliaryFolderChoiceForm', 'auxiliaryForm', 'auxiliaryRecordForm', 'basedOn',
	'characteristics', 'numerators', 'commandGroup', 'defaultPresentation',
	'vendor', 'version', 'updateCatalogAddress', 'namePrefix', 'defaultLanguage',
	'defaultStyle', 'defaultReportAppearanceTemplate', 'briefInformation',
	'detailedInformation', 'copyright', 'vendorInformationAddress', 'configurationInformationAddress',
	'caption', 'shortCaption', 'mainDataCompositionSchema',
]);

function findEdtSourceRootSync(anyPath: string): string | undefined {
	let cur = path.resolve(anyPath);
	try {
		if (fs.statSync(cur).isFile()) {
			cur = path.dirname(cur);
		}
	} catch {
		cur = path.dirname(cur);
	}
	while (true) {
		if (fs.existsSync(path.join(cur, 'Configuration', 'Configuration.mdo'))) {
			return cur;
		}
		const parent = path.dirname(cur);
		if (parent === cur) {
			return undefined;
		}
		cur = parent;
	}
}

function readEdtObjectSupportSync(mdoPath: string): EdtObjectSupportInfo | undefined {
	const srcRoot = findEdtSourceRootSync(mdoPath);
	if (!srcRoot) {
		return undefined;
	}
	const rulesFile = path.join(srcRoot, 'Configuration', EDT_SUPPORT_RULES_FILE);
	if (!fs.existsSync(rulesFile)) {
		return undefined;
	}
	try {
		const model = parseEdtSupportRulesXml(fs.readFileSync(rulesFile));
		const head = fs.readFileSync(mdoPath, 'utf8').slice(0, 4096);
		const m = /<mdclass:[A-Za-z]+\b[^>]*\buuid="([0-9a-fA-F-]+)"/.exec(head);
		const uuid = m?.[1];
		const state = path.basename(mdoPath).toLowerCase() === 'configuration.mdo'
			? model.configurationState()
			: model.effectiveState(uuid);
		return {
			state,
			editable: state !== 'locked',
			vendor: model.vendor,
			version: model.version,
			name: model.name,
			generationId: model.generationId,
		};
	} catch {
		return undefined;
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getMtimeMs(filePath: string): number {
	try {
		return fs.statSync(filePath).mtimeMs;
	} catch {
		return 0;
	}
}

function adaptScalarForUi(key: string, val: unknown): unknown {
	if (val === undefined || val === null) {
		return val;
	}
	if (typeof val === 'boolean' || typeof val === 'number') {
		return val;
	}
	if (Array.isArray(val)) {
		return val.map((item) => adaptScalarForUi(key, item));
	}
	if (typeof val !== 'string') {
		return val;
	}
	const trimmed = val.trim();
	if (!trimmed) {
		return '';
	}
	if (trimmed === 'true' || trimmed === 'false') {
		return trimmed === 'true';
	}
	if (key === 'templateType') {
		return normalizeTemplateTypeToUi(trimmed);
	}
	if (PASSTHROUGH_TEXT_KEYS.has(key) || trimmed.includes('.') && !/^Version\d/.test(trimmed)) {
		return trimmed;
	}
	if (key.endsWith('Form') || key.endsWith('Picture') || key.endsWith('Style') || key.endsWith('Storage') || key.endsWith('Language')) {
		return trimmed;
	}
	if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
		return Number(trimmed);
	}
	return edtLiteralToConst(trimmed);
}

function adaptScalarForEdt(key: string, val: unknown, existingRaw?: unknown): unknown {
	if (val === undefined || val === null) {
		return val;
	}
	if (typeof val === 'boolean') {
		return val;
	}
	if (typeof val === 'number') {
		return val;
	}
	if (Array.isArray(val)) {
		return val.map((item) => adaptScalarForEdt(key, item));
	}
	if (typeof val !== 'string') {
		return val;
	}
	const trimmed = val.trim();
	if (!trimmed) {
		return '';
	}
	if (key === 'templateType') {
		return normalizeTemplateTypeToXml(trimmed);
	}
	if (PASSTHROUGH_TEXT_KEYS.has(key) || (trimmed.includes('.') && !/^VERSION_\d/.test(trimmed))) {
		return trimmed;
	}
	if (/^[A-Z][A-Z0-9_]*$/.test(trimmed)) {
		return constToEdtLiteral(trimmed, existingRaw);
	}
	return trimmed;
}

function adaptBridgeRecord(
	bridge: Record<string, unknown>,
	toUi: boolean,
	rawBridge?: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(bridge)) {
		if (k === 'type' && isPlainRecord(v)) {
			out[k] = toUi ? (edtTypeToUiType(v) ?? v) : uiTypeToEdtType(v);
			continue;
		}
		if (k === 'registerKind' || k === 'reportKind' || k === 'content' || k === 'registerRecords' || k === 'registeredDocuments') {
			out[k] = v;
			continue;
		}
		out[k] = toUi
			? adaptScalarForUi(k, v)
			: adaptScalarForEdt(k, v, rawBridge?.[k]);
	}
	return out;
}

const CHILD_PASSTHROUGH_KEYS = new Set([
	'name', 'synonym', 'comment', 'toolTip', 'inputHint', 'extendedPresentation',
	'explanation', 'uuid', 'objectBelonging', 'choiceForm', 'usePurposes',
	'shortcut', 'group', 'handler', 'methodName', 'procedureName', 'template',
	'nameInDataSource', 'contentFile', 'templateContentKind',
]);

const CHILD_COLLECTION_KEYS = [
	'attributes', 'enumValues', 'dimensions', 'resources', 'forms', 'commands',
	'templates', 'columns', 'accountingFlags', 'extDimensionAccountingFlags',
	'addressingAttributes', 'recalculations', 'operations', 'urlTemplates',
	'channels', 'tables', 'cubes', 'functions',
] as const;

function adaptChildItem(
	item: Record<string, unknown>,
	toUi: boolean,
	rawItem?: Record<string, unknown>,
): Record<string, unknown> {
	const out: Record<string, unknown> = structuredClone(item);
	if (isPlainRecord(out.type)) {
		out.type = toUi ? (edtTypeToUiType(out.type) ?? out.type) : uiTypeToEdtType(out.type);
	}
	if (isPlainRecord(out.scalars)) {
		const rawScalars = isPlainRecord(rawItem?.scalars) ? rawItem.scalars : undefined;
		const adaptedScalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(out.scalars)) {
			adaptedScalars[k] = toUi
				? adaptScalarForUi(k, v)
				: adaptScalarForEdt(k, v, rawScalars?.[k]);
		}
		out.scalars = adaptedScalars;
	}
	for (const [k, v] of Object.entries(out)) {
		if (
			k === 'type' || k === 'scalars' || k === 'localStringProperties' ||
			k === 'propertyStates' || k === 'extendable' || k === 'attributes' ||
			CHILD_PASSTHROUGH_KEYS.has(k)
		) {
			continue;
		}
		if ((k === 'parameters' || k === 'methods' || k === 'fields' || k === 'dimensionTables' || k === 'templates') && Array.isArray(v)) {
			out[k] = adaptChildCollection(v, toUi, rawItem?.[k]);
			continue;
		}
		if (typeof v === 'string') {
			out[k] = toUi ? adaptScalarForUi(k, v) : adaptScalarForEdt(k, v, rawItem?.[k]);
		}
	}
	return out;
}

function adaptChildCollection(
	list: unknown,
	toUi: boolean,
	rawList?: unknown,
): unknown {
	if (!Array.isArray(list)) {
		return list;
	}
	const rawByName = new Map<string, Record<string, unknown>>();
	if (Array.isArray(rawList)) {
		for (const entry of rawList) {
			if (isPlainRecord(entry) && typeof entry.name === 'string') {
				rawByName.set(entry.name, entry);
			}
		}
	}
	return list.map((entry) => {
		if (!isPlainRecord(entry)) {
			return entry;
		}
		const rawEntry = typeof entry.name === 'string' ? rawByName.get(entry.name) : undefined;
		return adaptChildItem(entry, toUi, rawEntry);
	});
}

function adaptTabularSections(
	list: unknown,
	toUi: boolean,
	rawList?: unknown,
): unknown {
	if (!Array.isArray(list)) {
		return list;
	}
	const rawByName = new Map<string, Record<string, unknown>>();
	if (Array.isArray(rawList)) {
		for (const entry of rawList) {
			if (isPlainRecord(entry) && typeof entry.name === 'string') {
				rawByName.set(entry.name, entry);
			}
		}
	}
	return list.map((entry) => {
		if (!isPlainRecord(entry)) {
			return entry;
		}
		const rawEntry = typeof entry.name === 'string' ? rawByName.get(entry.name) : undefined;
		const adapted = adaptChildItem(entry, toUi, rawEntry);
		if (Array.isArray(adapted.attributes)) {
			adapted.attributes = adaptChildCollection(adapted.attributes, toUi, rawEntry?.attributes);
		}
		return adapted;
	});
}

function adaptContentMembers(raw: unknown, toUi: boolean): Array<{ mdObject: string; use: string }> {
	if (!Array.isArray(raw)) {
		return [];
	}
	return raw
		.filter((entry): entry is Record<string, unknown> => isPlainRecord(entry))
		.map((entry) => {
			const mdObject = String(entry.mdObject ?? entry.metadata ?? '').trim();
			const rawUse = entry.use ?? entry.autoRecord ?? 'Use';
			const use = toUi
				? String(adaptScalarForUi('use', rawUse) || 'USE')
				: String(adaptScalarForEdt('use', rawUse) || 'Use');
			return { mdObject, use };
		})
		.filter((entry) => entry.mdObject.length > 0);
}

function adaptObjectDtoForUi(rawDto: MdObjectPropertiesDto): MdObjectPropertiesDto {
	const rec = structuredClone(rawDto) as unknown as Record<string, unknown>;
	if (isPlainRecord(rec.type)) {
		rec.type = edtTypeToUiType(rec.type) ?? rec.type;
	}
	if (isPlainRecord(rec.scalars)) {
		const adaptedScalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(rec.scalars)) {
			adaptedScalars[k] = adaptScalarForUi(k, v);
		}
		rec.scalars = adaptedScalars;
	}
	if (Array.isArray(rec.contentMembers)) {
		rec.contentMembers = adaptContentMembers(rec.contentMembers, true);
	}
	for (const key of CHILD_COLLECTION_KEYS) {
		if (Array.isArray(rec[key])) {
			rec[key] = adaptChildCollection(rec[key], true);
		}
	}
	if (Array.isArray(rec.tabularSections)) {
		rec.tabularSections = adaptTabularSections(rec.tabularSections, true);
	}
	const desc = resolveEdtObjectDescriptor(rawDto.kind);
	const bridgeKey = desc?.bridgeKey;
	if (bridgeKey && isPlainRecord(rec[bridgeKey])) {
		const adaptedBridge = adaptBridgeRecord(rec[bridgeKey] as Record<string, unknown>, true);
		if (bridgeKey === 'commonAttribute' && Array.isArray(adaptedBridge.content)) {
			adaptedBridge.content = adaptContentMembers(adaptedBridge.content, true);
		}
		rec[bridgeKey] = adaptedBridge;
	}
	return rec as unknown as MdObjectPropertiesDto;
}

function adaptObjectPatchForEdt(
	patch: Record<string, unknown>,
	rawDto?: MdObjectPropertiesDto,
): Record<string, unknown> {
	const out: Record<string, unknown> = structuredClone(patch);
	const rawRec = rawDto as unknown as Record<string, unknown> | undefined;
	if (isPlainRecord(out.type)) {
		out.type = uiTypeToEdtType(out.type);
	}
	if (isPlainRecord(out.scalars)) {
		const rawScalars = isPlainRecord(rawRec?.scalars) ? rawRec.scalars : undefined;
		const edtScalars: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(out.scalars)) {
			edtScalars[k] = adaptScalarForEdt(k, v, rawScalars?.[k]);
		}
		out.scalars = edtScalars;
	}
	if (Array.isArray(out.contentMembers)) {
		out.contentMembers = adaptContentMembers(out.contentMembers, false);
	}
	for (const key of CHILD_COLLECTION_KEYS) {
		if (Array.isArray(out[key])) {
			out[key] = adaptChildCollection(out[key], false, rawRec?.[key]);
		}
	}
	if (Array.isArray(out.tabularSections)) {
		out.tabularSections = adaptTabularSections(out.tabularSections, false, rawRec?.tabularSections);
	}
	const descriptorValues = Object.values(EDT_OBJECT_DESCRIPTORS);
	for (const desc of descriptorValues) {
		const bk = desc.bridgeKey;
		if (bk && isPlainRecord(out[bk])) {
			const rawBridge = isPlainRecord(rawRec?.[bk]) ? (rawRec[bk] as Record<string, unknown>) : undefined;
			const adaptedBridge = adaptBridgeRecord(out[bk] as Record<string, unknown>, false, rawBridge);
			if (bk === 'commonAttribute' && Array.isArray(adaptedBridge.content)) {
				adaptedBridge.content = adaptContentMembers(adaptedBridge.content, false);
			}
			out[bk] = adaptedBridge;
		}
	}
	if (isPlainRecord(out.commonAttribute) && Array.isArray(out.contentMembers)) {
		out.commonAttribute.content = structuredClone(out.contentMembers);
	}
	for (const [k, v] of Object.entries(out)) {
		if (
			k === 'type' || k === 'scalars' || k === 'localStringProperties' ||
			k === 'propertyStates' || k === 'standardAttributes' ||
			k === 'attributes' || k === 'tabularSections' || k === 'forms' ||
			k === 'commands' || k === 'templates' || k === 'dimensions' ||
			k === 'resources' || k === 'enumValues' || k === 'contentRefs' || k === 'contentMembers' ||
			k === 'registerRecords' || k === 'documents' ||
			descriptorValues.some((d) => d.bridgeKey === k)
		) {
			continue;
		}
		if (typeof v === 'string' && !PASSTHROUGH_TEXT_KEYS.has(k)) {
			out[k] = adaptScalarForEdt(k, v, rawRec?.[k]);
		}
	}
	return out;
}

function adaptConfigurationDtoForUi(rawCfg: ConfigurationPropertiesDto): ConfigurationPropertiesDto {
	const out = structuredClone(rawCfg) as unknown as Record<string, unknown>;
	const enumKeys = [
		'defaultRunMode',
		'scriptVariant',
		'dataLockControlMode',
		'objectAutonumerationMode',
		'modalityUseMode',
		'synchronousExtensionAndAddInCallUseMode',
		'synchronousPlatformExtensionAndAddInCallUseMode',
		'interfaceCompatibilityMode',
		'compatibilityMode',
		'configurationExtensionCompatibilityMode',
		'configurationExtensionPurpose',
		'homePageWorkArea',
		'startPageWorkingArea',
		'mainClientApplicationWindowMode',
		'clientApplicationTheme',
		'mainClientApplicationWindowInterfaceVariant',
		'clientApplicationWindowsOpenVariant',
		'version85InterfaceMigrationMode',
		'binaryDataStorageMode',
		'databaseTablespacesUseMode',
		'binaryDataBlockStorageUseMode',
	];
	for (const k of enumKeys) {
		if (typeof out[k] === 'string' && out[k]) {
			out[k] = edtLiteralToConst(out[k]);
		}
	}
	if (Array.isArray(out.usePurposes)) {
		out.usePurposes = out.usePurposes.map((x) => edtLiteralToConst(x));
	}
	return out as unknown as ConfigurationPropertiesDto;
}

function adaptConfigurationPatchForEdt(
	patch: Record<string, unknown>,
	rawCfg?: ConfigurationPropertiesDto,
): Record<string, unknown> {
	const out = structuredClone(patch);
	const rawRec = rawCfg as unknown as Record<string, unknown> | undefined;
	for (const [k, v] of Object.entries(out)) {
		if (k === 'localStringProperties' || k === 'propertyStates' || k === 'defaultRoles') {
			continue;
		}
		if (k === 'usePurposes' && Array.isArray(v)) {
			out[k] = v.map((x) => constToEdtLiteral(x));
			continue;
		}
		if (typeof v === 'string' && !PASSTHROUGH_TEXT_KEYS.has(k)) {
			out[k] = adaptScalarForEdt(k, v, rawRec?.[k]);
		}
	}
	return out;
}

/**
 * Читает словарь ссылочных типов конфигурации из каталога исходников 1C:EDT (`src/`).
 * Полностью Pure Node, без вызова внешних CLI и без `Configuration.xml`.
 */
export function readEdtRefTypesDictionary(edtSrcRoot: string | undefined): MetadataRefTypeDictionary {
	const dict: Record<string, string[]> = {};
	if (!edtSrcRoot || !fs.existsSync(edtSrcRoot)) {
		return dict;
	}
	for (const desc of Object.values(EDT_OBJECT_DESCRIPTORS)) {
		const refKey = REF_PREFIX_BY_MD_KIND[desc.objectType] ?? desc.objectType;
		const folderPath = path.join(edtSrcRoot, desc.folder);
		if (!fs.existsSync(folderPath)) {
			continue;
		}
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(folderPath, { withFileTypes: true });
		} catch {
			continue;
		}
		const refs: string[] = [];
		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			const mdoCandidate = path.join(folderPath, entry.name, `${entry.name}.mdo`);
			if (fs.existsSync(mdoCandidate)) {
				refs.push(`${refKey}.${entry.name}`);
			}
		}
		if (refs.length > 0) {
			refs.sort((a, b) => a.localeCompare(b, 'ru'));
			dict[desc.kind] = refs;
		}
	}
	return dict;
}

/** Возвращает словарь подписей перечислений в формате UI для заданного вида/свойства или всей БЗ. */
export function getEdtEnumValueLabels(enumName?: string): Readonly<Record<string, string>> {
	const labels = getEdtEnumLabels();
	if (!enumName) {
		return labels.all ?? {};
	}
	const propDict = labels.byProperty?.[enumName];
	if (propDict) {
		return propDict;
	}
	const enums = getEdtObjectEnums();
	const allowed = enums[enumName];
	if (!allowed) {
		return {};
	}
	const propKey = enumName.slice(enumName.lastIndexOf('.') + 1);
	const out: Record<string, string> = {};
	for (const val of allowed) {
		out[val] = getEdtEnumValueLabel(propKey, val);
	}
	return out;
}

/** Помечает поля `localString` активным языком редактирования для UI. */
export function withEditLanguage(
	tabs: readonly MetadataEditTabSpec[],
	languageCode: string,
): MetadataEditTabSpec[] {
	const lang = languageCode.trim() || 'ru';
	return tabs.map((tab) => ({
		...tab,
		groups: tab.groups.map((group) => ({
			...group,
			fields: group.fields.map((field) =>
				field.control === 'localString'
					? { ...field, feature: field.feature ?? `${field.path}@${lang}` }
					: field,
			),
		})),
	}));
}

function listObjectsInFolder(edtSrcRoot: string | undefined, folder: string): string[] {
	if (!edtSrcRoot || !fs.existsSync(edtSrcRoot)) {
		return [];
	}
	const dir = path.join(edtSrcRoot, folder);
	if (!fs.existsSync(dir)) {
		return [];
	}
	try {
		return fs
			.readdirSync(dir, { withFileTypes: true })
			.filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, `${d.name}.mdo`)))
			.map((d) => d.name)
			.sort((a, b) => a.localeCompare(b, 'ru'));
	} catch {
		return [];
	}
}

function buildOptionsFromNames(names: readonly string[], prefix = ''): MetadataEditOption[] {
	return names.map((n) => ({
		value: prefix ? `${prefix}.${n}` : n,
		label: n,
	}));
}

function buildSchemaContextFromRoot(
	mdoPath: string,
	rawDto: MdObjectPropertiesDto,
	structure: MdObjectStructureDto,
	edtSrcRoot: string | undefined,
): EdtSchemaContext {
	const refTypes = readEdtRefTypesDictionary(edtSrcRoot);
	const enums = getEdtObjectEnums();
	const labels = getEdtEnumLabels();

	const catalogs = listObjectsInFolder(edtSrcRoot, 'Catalogs');
	const documents = listObjectsInFolder(edtSrcRoot, 'Documents');
	const numerators = listObjectsInFolder(edtSrcRoot, 'DocumentNumerators');
	const commonForms = listObjectsInFolder(edtSrcRoot, 'CommonForms');
	const settingsStorages = listObjectsInFolder(edtSrcRoot, 'SettingsStorages');
	const infoRegs = listObjectsInFolder(edtSrcRoot, 'InformationRegisters');
	const accumRegs = listObjectsInFolder(edtSrcRoot, 'AccumulationRegisters');
	const accRegs = listObjectsInFolder(edtSrcRoot, 'AccountingRegisters');
	const calcRegs = listObjectsInFolder(edtSrcRoot, 'CalculationRegisters');
	const tasks = listObjectsInFolder(edtSrcRoot, 'Tasks');
	const charTypes = listObjectsInFolder(edtSrcRoot, 'ChartsOfCharacteristicTypes');
	const chartOfAccounts = listObjectsInFolder(edtSrcRoot, 'ChartsOfAccounts');
	const calcTypes = listObjectsInFolder(edtSrcRoot, 'ChartsOfCalculationTypes');
	const sessionParams = listObjectsInFolder(edtSrcRoot, 'SessionParameters');
	const enumsList = listObjectsInFolder(edtSrcRoot, 'Enums');
	const bpList = listObjectsInFolder(edtSrcRoot, 'BusinessProcesses');

	const registerOptions: MetadataEditOption[] = [
		...infoRegs.map((n) => ({ value: `InformationRegister.${n}`, label: `Регистр сведений: ${n}` })),
		...accumRegs.map((n) => ({ value: `AccumulationRegister.${n}`, label: `Регистр накопления: ${n}` })),
		...accRegs.map((n) => ({ value: `AccountingRegister.${n}`, label: `Регистр бухгалтерии: ${n}` })),
		...calcRegs.map((n) => ({ value: `CalculationRegister.${n}`, label: `Регистр расчёта: ${n}` })),
	];
	const basedOnOptions: MetadataEditOption[] = [
		...catalogs.map((n) => ({ value: `Catalog.${n}`, label: `Справочник: ${n}` })),
		...documents.map((n) => ({ value: `Document.${n}`, label: `Документ: ${n}` })),
		...bpList.map((n) => ({ value: `BusinessProcess.${n}`, label: `Бизнес-процесс: ${n}` })),
		...tasks.map((n) => ({ value: `Task.${n}`, label: `Задача: ${n}` })),
	];

	return {
		internalName: rawDto.internalName,
		formNames: structure.forms.map((f) => f.name),
		commandNames: structure.commands,
		templateNames: structure.templates.map((t) => t.name),
		commonFormNames: commonForms,
		catalogNames: catalogs,
		documentNames: documents,
		numeratorNames: numerators,
		registerOptions,
		settingsStorageNames: settingsStorages,
		informationRegisterNames: infoRegs,
		taskNames: tasks,
		characteristicTypeNames: charTypes,
		chartOfAccountsNames: chartOfAccounts,
		calculationTypeNames: calcTypes,
		sessionParameterNames: sessionParams,
		basedOnOptions,
		scalarRefOptions: {
			characteristics: buildOptionsFromNames(charTypes, 'ChartOfCharacteristicTypes'),
			numerators: buildOptionsFromNames(numerators, 'DocumentNumerator'),
			enum: buildOptionsFromNames(enumsList, 'Enum'),
			catalog: buildOptionsFromNames(catalogs, 'Catalog'),
		},
		refTypes,
		enums,
		labels,
		isExtension: rawDto.objectBelonging === 'Adopted' || isCfeConfigurationNear(mdoPath),
		hasStandardAttributes: (rawDto.standardAttributes?.length ?? 0) > 0 || structure.standardAttributes.length > 0,
	};
}

function isCfeConfigurationNear(mdoPath: string): boolean {
	const cfgMdo = findConfigurationMdoNear(mdoPath);
	if (!cfgMdo || !fs.existsSync(cfgMdo)) {
		return false;
	}
	try {
		const cfg = readEdtConfigurationProperties(cfgMdo);
		return Boolean(cfg.configurationExtensionPurpose || cfg.namePrefix);
	} catch {
		return false;
	}
}

function resolveProjectCompatibility(mdoPath: string): {
	v8Version?: string;
	compatibilityMode?: string;
	interfaceCompatibilityMode?: string;
	isExtension?: boolean;
} {
	const cfgMdo = findConfigurationMdoNear(mdoPath);
	if (!cfgMdo || !fs.existsSync(cfgMdo)) {
		return {};
	}
	try {
		const cfg = readEdtConfigurationProperties(cfgMdo);
		const isExt = Boolean(cfg.configurationExtensionPurpose || cfg.namePrefix);
		const compat = cfg.configurationExtensionCompatibilityMode || cfg.compatibilityMode;
		return {
			v8Version: compat && compat !== 'DontUse' ? compat : '8.3.27',
			compatibilityMode: compat,
			interfaceCompatibilityMode: cfg.interfaceCompatibilityMode,
			isExtension: isExt,
		};
	} catch {
		return {};
	}
}

/** Читает `.mdo` объекта, строит вкладки, применяет правила и валидацию (Pure Node). */
export function readEdtObjectViewModel(
	mdoPath: string,
	options: EdtReadViewModelOptions = {},
): EdtObjectViewModel {
	const started = Date.now();
	try {
		const rawDto = readEdtObjectProperties(mdoPath);
		const structure = readEdtObjectStructure(mdoPath);
		const dto = adaptObjectDtoForUi(rawDto);
		const edtSrcRoot = findEdtSourceRootSync(mdoPath);
		const schemaCtx = buildSchemaContextFromRoot(mdoPath, rawDto, structure, edtSrcRoot);
		const support = readEdtObjectSupportSync(mdoPath);
		const proj = resolveProjectCompatibility(mdoPath);

		let baseDto: MdObjectPropertiesDto | null | undefined;
		let baseProjectExists: boolean | undefined;
		if (options.baseMdoPath) {
			baseProjectExists = fs.existsSync(options.baseMdoPath);
			baseDto = baseProjectExists ? readEdtObjectProperties(options.baseMdoPath) : null;
		}

		const rulesCtx: EdtRulesContext = {
			v8Version: options.v8Version ?? proj.v8Version ?? '8.3.27',
			compatibilityMode: options.compatibilityMode ?? proj.compatibilityMode,
			interfaceCompatibilityMode: options.interfaceCompatibilityMode ?? proj.interfaceCompatibilityMode,
			isMobileApplicationOnly: options.isMobileApplicationOnly,
			isExtension: rawDto.objectBelonging === 'Adopted' || proj.isExtension,
			hasManyEditingObjects: options.hasManyEditingObjects,
			objectSupport: support?.state,
			filterModifiedOnly: options.filterModifiedOnly,
			baseObjectDto: baseDto,
			baseProjectExists,
		};

		let tabs = buildEdtObjectTabs(dto, schemaCtx);
		tabs = evaluateEdtObjectRules(dto, tabs, rulesCtx);
		if (options.editLanguage) {
			tabs = withEditLanguage(tabs, options.editLanguage);
		}
		const issues = validateEdtObject(dto, rulesCtx);
		const parseMs = Math.max(0, Date.now() - started);

		return {
			ok: true,
			mdoPath,
			parseMs,
			mtimeMs: getMtimeMs(mdoPath),
			dto,
			rawDto,
			structure,
			tabs,
			issues,
			support,
			refTypes: schemaCtx.refTypes ?? {},
			enums: schemaCtx.enums ?? {},
		};
	} catch (err) {
		const emptyDto = {
			kind: 'unknown',
			internalName: path.basename(mdoPath, '.mdo'),
			synonym: '',
			comment: '',
			languageCode: 'ru',
			localStringProperties: {},
			attributes: [],
			tabularSections: [],
			enumValues: [],
			dimensions: [],
			resources: [],
			forms: [],
			commands: [],
			templates: [],
			columns: [],
			accountingFlags: [],
			extDimensionAccountingFlags: [],
			addressingAttributes: [],
			recalculations: [],
			operations: [],
			urlTemplates: [],
			channels: [],
			tables: [],
			cubes: [],
			functions: [],
			scalars: {},
			scalarMeta: {},
		} as MdObjectPropertiesDto;
		const emptyStruct = {
			kind: 'unknown',
			internalName: emptyDto.internalName,
			attributes: [],
			tabularSections: [],
			standardTabularSections: [],
			forms: [],
			commands: [],
			templates: [],
			values: [],
			columns: [],
			accountingFlags: [],
			extDimensionAccountingFlags: [],
			dimensions: [],
			resources: [],
			recalculations: [],
			addressingAttributes: [],
			standardAttributes: [],
			standardAttributeSynonyms: {},
			commandSynonyms: {},
			childSynonyms: {},
			operations: [],
			urlTemplates: [],
			channels: [],
			tables: [],
			cubes: [],
			functions: [],
		} as MdObjectStructureDto;
		return {
			ok: false,
			mdoPath,
			parseMs: Math.max(0, Date.now() - started),
			mtimeMs: getMtimeMs(mdoPath),
			dto: emptyDto,
			rawDto: emptyDto,
			structure: emptyStruct,
			tabs: [],
			issues: [
				{
					code: 'edt-read-error',
					severity: 'error',
					message: err instanceof Error ? err.message : String(err),
				},
			],
			refTypes: {},
			enums: {},
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/** Сохраняет изменения объекта метаданных в `.mdo`, повторно читает и валидирует модель. */
export function saveEdtObjectEdits(
	mdoPath: string,
	edits: Record<string, unknown>,
	options: EdtReadViewModelOptions = {},
): EdtObjectViewModel {
	const before = readEdtObjectProperties(mdoPath);
	const edtPatch = adaptObjectPatchForEdt(edits, before);

	if (Array.isArray((edits as { exchangePlanContent?: unknown }).exchangePlanContent)) {
		const rawItems = (edits as { exchangePlanContent: ExchangePlanContentItemDto[] }).exchangePlanContent;
		const normalizedItems = rawItems.map((it) => ({
			mdObject: it.mdObject,
			autoRecord: String(adaptScalarForEdt('autoRecord', it.autoRecord || 'Allow')),
		}));
		writeEdtExchangePlanContent(mdoPath, normalizedItems);
	}

	writeEdtObjectProperties(mdoPath, edtPatch);
	return readEdtObjectViewModel(mdoPath, options);
}

/** Читает `Configuration.mdo` (основная или CFE), строит вкладки и валидирует свойства. */
export function readEdtConfigurationViewModel(
	configMdoPath: string,
	options: EdtReadViewModelOptions = {},
): EdtConfigurationViewModel {
	const started = Date.now();
	try {
		const rawDto = readEdtConfigurationProperties(configMdoPath);
		const dto = adaptConfigurationDtoForUi(rawDto);
		const edtSrcRoot = findEdtSourceRootSync(configMdoPath);
		const refTypes = readEdtRefTypesDictionary(edtSrcRoot);
		const enums = getEdtObjectEnums();
		const enumLabels = getEdtEnumLabels();
		const labels = { values: enumLabels.all, byProperty: enumLabels.byProperty, objectKinds: mdObjectKindLabels() };
		const isExtension = Boolean(rawDto.configurationExtensionPurpose || rawDto.namePrefix);
		const roles = listObjectsInFolder(edtSrcRoot, 'Roles');
		const languages = listObjectsInFolder(edtSrcRoot, 'Languages');
		const styles = listObjectsInFolder(edtSrcRoot, 'Styles');
		const commonForms = listObjectsInFolder(edtSrcRoot, 'CommonForms');

		const schemaCtx: EdtSchemaContext = {
			internalName: rawDto.name,
			refTypes,
			enums,
			labels,
			isExtension,
			commonFormNames: commonForms.map((n) => `CommonForm.${n}`),
			scalarRefOptions: {
				defaultRoles: roles.map((n) => ({ value: `Role.${n}`, label: n })),
				defaultLanguage: languages.map((n) => ({ value: `Language.${n}`, label: n })),
				defaultStyle: styles.map((n) => ({ value: `Style.${n}`, label: n })),
			},
		};

		const compat = options.compatibilityMode ?? rawDto.configurationExtensionCompatibilityMode ?? rawDto.compatibilityMode;
		const rulesCtx: EdtRulesContext = {
			v8Version: options.v8Version ?? (compat && compat !== 'DontUse' ? compat : '8.3.27'),
			compatibilityMode: compat,
			interfaceCompatibilityMode: options.interfaceCompatibilityMode ?? rawDto.interfaceCompatibilityMode,
			isMobileApplicationOnly: options.isMobileApplicationOnly,
			isExtension,
			filterModifiedOnly: options.filterModifiedOnly,
		};

		let tabs = buildEdtConfigurationTabs(dto, schemaCtx);
		tabs = evaluateEdtObjectRules({ ...dto, objectType: 'Configuration' }, tabs, rulesCtx);
		if (options.editLanguage) {
			tabs = withEditLanguage(tabs, options.editLanguage);
		}
		const issues = validateEdtObject({ ...dto, objectType: 'Configuration' }, rulesCtx);

		return {
			ok: true,
			mdoPath: configMdoPath,
			parseMs: Math.max(0, Date.now() - started),
			mtimeMs: getMtimeMs(configMdoPath),
			dto,
			rawDto,
			tabs,
			issues,
			isExtension,
			refTypes,
			enums,
		};
	} catch (err) {
		const fallback = {
			name: 'Configuration',
			synonym: '',
			languageCode: 'ru',
			localStringProperties: {},
			comment: '',
			defaultRunMode: 'ManagedApplication',
			usePurposes: [],
			usePurposeOptions: [],
			scriptVariant: 'Russian',
			defaultRoles: [],
			managedApplicationModule: false,
			sessionModule: false,
			externalConnectionModule: false,
			briefInformation: '',
			detailedInformation: '',
			copyright: '',
			vendorInformationAddress: '',
			configurationInformationAddress: '',
			vendor: '',
			version: '',
			updateCatalogAddress: '',
			dataLockControlMode: 'Managed',
			objectAutonumerationMode: 'NotAutoFree',
			modalityUseMode: 'DontUse',
			synchronousPlatformExtensionAndAddInCallUseMode: 'DontUse',
			interfaceCompatibilityMode: 'Taxi',
			compatibilityMode: 'Version8_3_27',
			configurationExtensionCompatibilityMode: '',
			namePrefix: '',
			configurationExtensionPurpose: '',
		} as ConfigurationPropertiesDto;
		return {
			ok: false,
			mdoPath: configMdoPath,
			parseMs: Math.max(0, Date.now() - started),
			mtimeMs: getMtimeMs(configMdoPath),
			dto: fallback,
			rawDto: fallback,
			tabs: [],
			issues: [
				{
					code: 'edt-config-read-error',
					severity: 'error',
					message: err instanceof Error ? err.message : String(err),
				},
			],
			isExtension: false,
			refTypes: {},
			enums: {},
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/** Сохраняет изменения `Configuration.mdo`, повторно читает и валидирует модель. */
export function saveEdtConfigurationEdits(
	configMdoPath: string,
	edits: Record<string, unknown>,
	options: EdtReadViewModelOptions = {},
): EdtConfigurationViewModel {
	const before = readEdtConfigurationProperties(configMdoPath);
	const edtPatch = adaptConfigurationPatchForEdt(edits, before);
	writeEdtConfigurationProperties(configMdoPath, edtPatch);
	return readEdtConfigurationViewModel(configMdoPath, options);
}

/** Читает внешний отчёт/обработку (`ExternalReport` / `ExternalDataProcessor`). */
export function readEdtExternalArtifactViewModel(
	mdoPath: string,
	options: EdtReadViewModelOptions = {},
): EdtExternalArtifactViewModel {
	const started = Date.now();
	try {
		const rawDto = readEdtExternalArtifactProperties(mdoPath);
		const structure = readEdtObjectStructure(mdoPath);
		const dto = structuredClone(rawDto);
		const enums = getEdtObjectEnums();
		const enumLabels = getEdtEnumLabels();
		const labels = { values: enumLabels.all, byProperty: enumLabels.byProperty, objectKinds: mdObjectKindLabels() };
		const schemaCtx: EdtSchemaContext = {
			internalName: rawDto.name,
			formNames: rawDto.forms.map((f) => f.name),
			templateNames: rawDto.templates.map((t) => t.name),
			commandNames: structure.commands,
			enums,
			labels,
		};
		let tabs = buildEdtExternalArtifactTabs(dto, schemaCtx);
		tabs = evaluateEdtObjectRules(
			{ ...dto, objectType: rawDto.kind, internalName: rawDto.name },
			tabs,
			{ v8Version: options.v8Version ?? '8.3.27', isMobileApplicationOnly: options.isMobileApplicationOnly },
		);
		if (options.editLanguage) {
			tabs = withEditLanguage(tabs, options.editLanguage);
		}
		const issues = validateEdtObject({ ...dto, objectType: rawDto.kind, internalName: rawDto.name });
		return {
			ok: true,
			mdoPath,
			parseMs: Math.max(0, Date.now() - started),
			mtimeMs: getMtimeMs(mdoPath),
			dto,
			rawDto,
			structure,
			tabs,
			issues,
			refTypes: {},
			enums,
		};
	} catch (err) {
		const emptyExt: ExternalArtifactPropertiesDto = {
			kind: 'ExternalDataProcessor',
			name: path.basename(mdoPath, '.mdo'),
			synonym: '',
			comment: '',
			languageCode: 'ru',
			defaultForm: '',
			help: '',
			forms: [],
			templates: [],
			attributes: [],
			tabularSections: [],
			commands: [],
		};
		const emptyStruct = {
			kind: 'ExternalDataProcessor',
			internalName: emptyExt.name,
			attributes: [],
			tabularSections: [],
			standardTabularSections: [],
			forms: [],
			commands: [],
			templates: [],
			values: [],
			columns: [],
			accountingFlags: [],
			extDimensionAccountingFlags: [],
			dimensions: [],
			resources: [],
			recalculations: [],
			addressingAttributes: [],
			standardAttributes: [],
			standardAttributeSynonyms: {},
			commandSynonyms: {},
			childSynonyms: {},
			operations: [],
			urlTemplates: [],
			channels: [],
			tables: [],
			cubes: [],
			functions: [],
		} as MdObjectStructureDto;
		return {
			ok: false,
			mdoPath,
			parseMs: Math.max(0, Date.now() - started),
			mtimeMs: getMtimeMs(mdoPath),
			dto: emptyExt,
			rawDto: emptyExt,
			structure: emptyStruct,
			tabs: [],
			issues: [
				{
					code: 'edt-external-read-error',
					severity: 'error',
					message: err instanceof Error ? err.message : String(err),
				},
			],
			refTypes: {},
			enums: {},
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/** Сохраняет изменения внешнего отчёта/обработки. */
export function saveEdtExternalArtifactEdits(
	mdoPath: string,
	edits: Record<string, unknown>,
	options: EdtReadViewModelOptions = {},
): EdtExternalArtifactViewModel {
	const edtPatch = adaptObjectPatchForEdt(edits);
	writeEdtExternalArtifactProperties(mdoPath, edtPatch);
	return readEdtExternalArtifactViewModel(mdoPath, options);
}

/** Обратная совместимость: читает адаптированный DTO объекта для Палитры свойств. */
export function readEdtObjectPropertiesAdapted(mdoPath: string): MdObjectPropertiesDto {
	return adaptObjectDtoForUi(readEdtObjectProperties(mdoPath));
}

/** Обратная совместимость: записывает адаптированный патч объекта в `.mdo`. */
export function writeEdtObjectPropertiesAdapted(mdoPath: string, patch: Record<string, unknown>): void {
	const raw = readEdtObjectProperties(mdoPath);
	writeEdtObjectProperties(mdoPath, adaptObjectPatchForEdt(patch, raw));
}

/** Обратная совместимость: читает адаптированный DTO конфигурации для Палитры свойств. */
export function readEdtConfigurationPropertiesAdapted(configMdoPath: string): ConfigurationPropertiesDto {
	return adaptConfigurationDtoForUi(readEdtConfigurationProperties(configMdoPath));
}

/** Обратная совместимость: записывает адаптированный патч конфигурации в `Configuration.mdo`. */
export function writeEdtConfigurationPropertiesAdapted(configMdoPath: string, patch: Record<string, unknown>): void {
	const raw = readEdtConfigurationProperties(configMdoPath);
	writeEdtConfigurationProperties(configMdoPath, adaptConfigurationPatchForEdt(patch, raw));
}

/** Добавляет дочерний узел в `.mdo` (при необходимости конвертируя UI-тип). */
export function addEdtChildItem(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	name: string,
	options?: {
		synonym?: string;
		tabularName?: string;
		type?: Record<string, unknown>;
		formType?: string;
		templateType?: string;
	},
): void {
	const edtType = options?.type ? uiTypeToEdtType(options.type) : undefined;
	addEdtMdChildNode(mdoPath, childKind, name, {
		synonym: options?.synonym,
		tabularName: options?.tabularName,
		type: edtType,
		formType: options?.formType,
		templateType: options?.templateType,
	});
}

/** Переименовывает дочерний узел в `.mdo`. */
export function renameEdtChildItem(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	oldName: string,
	newName: string,
	tabularName?: string,
): void {
	renameEdtMdChildNode(mdoPath, childKind, oldName, newName, tabularName);
}

/** Удаляет дочерний узел из `.mdo`. */
export function deleteEdtChildItem(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	name: string,
	tabularName?: string,
): void {
	deleteEdtMdChildNode(mdoPath, childKind, name, tabularName);
}

/** Дублирует дочерний узел в `.mdo` с генерацией новых UUID. */
export function duplicateEdtChildItem(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	sourceName: string,
	newName: string,
	tabularName?: string,
): void {
	duplicateEdtMdChildNode(mdoPath, childKind, sourceName, newName, tabularName);
}

/** Изменяет порядок дочерних узлов в `.mdo`. */
export function reorderEdtChildItems(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	orderedNames: string[],
	tabularName?: string,
): void {
	reorderEdtMdChildNodes(mdoPath, childKind, orderedNames, tabularName);
}

const COLLECTION_BY_CHILD_KIND: Readonly<Record<EdtChildCollectionKind, string>> = {
	attribute: 'attributes',
	tabularSection: 'tabularSections',
	tabularAttribute: 'tabularSections',
	form: 'forms',
	command: 'commands',
	template: 'templates',
	enumValue: 'enumValues',
	dimension: 'dimensions',
	resource: 'resources',
	recalculation: 'recalculations',
	addressingAttribute: 'addressingAttributes',
	column: 'columns',
	accountingFlag: 'accountingFlags',
	extDimensionAccountingFlag: 'extDimensionAccountingFlags',
	operation: 'operations',
	urlTemplate: 'urlTemplates',
	channel: 'channels',
	table: 'tables',
	cube: 'cubes',
	function: 'functions',
	operationParameter: 'operations',
	httpMethod: 'urlTemplates',
	tableField: 'tables',
	dimensionTable: 'cubes',
};

const NESTED_COLLECTION_META: Partial<
	Record<EdtChildCollectionKind, { parentCollection: string; childArrayKey: string; label: string }>
> = {
	tabularAttribute: { parentCollection: 'tabularSections', childArrayKey: 'attributes', label: 'Tabular section' },
	operationParameter: { parentCollection: 'operations', childArrayKey: 'parameters', label: 'Operation' },
	httpMethod: { parentCollection: 'urlTemplates', childArrayKey: 'methods', label: 'URL template' },
	tableField: { parentCollection: 'tables', childArrayKey: 'fields', label: 'External data source table' },
	dimensionTable: { parentCollection: 'cubes', childArrayKey: 'dimensionTables', label: 'Cube' },
};

/** Обновляет свойства конкретного дочернего элемента через `writeEdtObjectProperties`. */
export function updateEdtChildScalars(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	name: string,
	patch: Record<string, unknown>,
	tabularName?: string,
): void {
	const raw = readEdtObjectProperties(mdoPath) as unknown as Record<string, unknown>;
	const adaptedPatch = adaptObjectPatchForEdt(patch);

	const nestedMeta = NESTED_COLLECTION_META[childKind];
	if (nestedMeta) {
		if (!tabularName) {
			throw new Error(`Parent name is required when updating ${childKind}.`);
		}
		const parents = Array.isArray(raw[nestedMeta.parentCollection])
			? (structuredClone(raw[nestedMeta.parentCollection]) as Array<Record<string, unknown>>)
			: [];
		const targetParent = parents.find((p) => p.name === tabularName);
		if (!targetParent) {
			throw new Error(`${nestedMeta.label} '${tabularName}' not found in ${mdoPath}`);
		}
		const children = Array.isArray(targetParent[nestedMeta.childArrayKey])
			? (targetParent[nestedMeta.childArrayKey] as Array<Record<string, unknown>>)
			: [];
		const idx = children.findIndex((c) => c.name === name);
		if (idx < 0) {
			throw new Error(`Child ${childKind} '${name}' not found in '${tabularName}'`);
		}
		children[idx] = mergeChildItemPatch(children[idx], adaptedPatch);
		targetParent[nestedMeta.childArrayKey] = children;
		writeEdtObjectProperties(mdoPath, { [nestedMeta.parentCollection]: parents });
		return;
	}

	const collectionKey = COLLECTION_BY_CHILD_KIND[childKind];
	const list = Array.isArray(raw[collectionKey])
		? (structuredClone(raw[collectionKey]) as Array<Record<string, unknown>>)
		: [];
	const idx = list.findIndex((item) => item.name === name);
	if (idx < 0) {
		throw new Error(`Child ${childKind} '${name}' not found in ${mdoPath}`);
	}
	list[idx] = mergeChildItemPatch(list[idx], adaptedPatch);
	writeEdtObjectProperties(mdoPath, { [collectionKey]: list });
}

function mergeChildItemPatch(
	existing: Record<string, unknown>,
	patch: Record<string, unknown>,
): Record<string, unknown> {
	const next = structuredClone(existing);
	const scalars = isPlainRecord(next.scalars) ? { ...next.scalars } : {};
	for (const [k, v] of Object.entries(patch)) {
		if (k === 'scalars' && isPlainRecord(v)) {
			Object.assign(scalars, v);
			for (const [sk, sv] of Object.entries(v)) {
				if (sk !== 'name') {
					next[sk] = sv;
				}
			}
			continue;
		}
		if (k === 'type' && isPlainRecord(v)) {
			next.type = uiTypeToEdtType(v);
			continue;
		}
		if (k === 'synonym' || k === 'comment' || k === 'localStringProperties' || k === 'propertyStates') {
			next[k] = v;
			continue;
		}
		if (k !== 'name') {
			next[k] = v;
			scalars[k] = v;
		}
	}
	next.scalars = scalars;
	return next;
}

/** Создаёт форму объекта (`.mdo` + `Forms/<Name>/Form.form` + `Module.bsl`). */
export function addEdtObjectFormItem(
	mdoPath: string,
	formName: string,
	options?: { synonym?: string; formType?: string },
): { formXmlPath: string; modulePath: string } {
	return addEdtObjectForm(mdoPath, formName, options);
}

/** Создаёт макет объекта в `.mdo` и заготовку каталога/файла макета. */
export function addEdtObjectTemplate(
	mdoPath: string,
	templateName: string,
	options?: {
		synonym?: string;
		templateType?: string;
		sourceFilePath?: string;
		ownerTarget?: EdtTemplateOwnerTarget;
	},
): { templateDir: string; primaryFile: string; createdFiles: string[] } {
	return addEdtObjectTemplateCore(mdoPath, templateName, options);
}

export { deleteEdtObjectTemplate, renameEdtObjectTemplate, setEdtMainDataCompositionSchema };
export type { EdtTemplateOwnerTarget };

/** Назначает или сбрасывает основной макет СКД у отчёта / внешнего отчёта. */
export function setReportMainDataCompositionSchema(mdoPath: string, templateName?: string): void {
	setEdtMainDataCompositionSchema(mdoPath, templateName);
}

/** Обновляет матрицу состава плана обмена (`content` в `.mdo`) или общего реквизита. */
export function updateEdtContentMatrix(
	mdoPath: string,
	items: readonly ExchangePlanContentItemDto[],
): ExchangePlanContentItemDto[] {
	const normalized = items.map((item) => ({
		mdObject: item.mdObject.trim(),
		autoRecord: String(adaptScalarForEdt('autoRecord', item.autoRecord || 'Allow')),
	}));
	writeEdtExchangePlanContent(mdoPath, normalized);
	return readEdtExchangePlanContent(mdoPath);
}

function detectFileEncodingAndLines(buf: Buffer): {
	encoding: EdtSourceProperties['encoding'];
	hasBom: boolean;
	eol: EdtSourceProperties['eol'];
	lineCount: number;
} {
	if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
		const text = buf.slice(3).toString('utf8');
		return { encoding: 'UTF-8-BOM', hasBom: true, ...analyzeTextLines(text) };
	}
	if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
		const text = buf.slice(2).toString('utf16le');
		return { encoding: 'UTF-16LE', hasBom: true, ...analyzeTextLines(text) };
	}
	if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
		return { encoding: 'UTF-16BE', hasBom: true, eol: 'None', lineCount: 0 };
	}
	const sample = buf.subarray(0, Math.min(buf.length, 4096));
	if (sample.includes(0)) {
		return { encoding: 'Binary', hasBom: false, eol: 'None', lineCount: 0 };
	}
	return { encoding: 'UTF-8', hasBom: false, ...analyzeTextLines(buf.toString('utf8')) };
}

function analyzeTextLines(text: string): { eol: EdtSourceProperties['eol']; lineCount: number } {
	if (!text) {
		return { eol: 'None', lineCount: 0 };
	}
	const crlfCount = (text.match(/\r\n/g) ?? []).length;
	const stripped = text.replace(/\r\n/g, '');
	const lfCount = (stripped.match(/\n/g) ?? []).length;
	let eol: EdtSourceProperties['eol'] = 'None';
	if (crlfCount > 0 && lfCount > 0) {
		eol = 'Mixed';
	} else if (crlfCount > 0) {
		eol = 'CRLF';
	} else if (lfCount > 0) {
		eol = 'LF';
	}
	const lineCount = text.split(/\r\n|\n|\r/).length;
	return { eol, lineCount };
}

function findNearestOwnerMdo(filePath: string, edtSrcRoot: string | undefined): {
	ownerMdoPath?: string;
	ownerKind?: string;
	ownerName?: string;
} {
	if (filePath.toLowerCase().endsWith('.mdo') && fs.existsSync(filePath)) {
		try {
			const props = readEdtObjectProperties(filePath);
			return { ownerMdoPath: filePath, ownerKind: props.kind, ownerName: props.internalName };
		} catch {
			return { ownerMdoPath: filePath };
		}
	}
	let dir = path.dirname(filePath);
	const limit = edtSrcRoot ? path.resolve(edtSrcRoot) : undefined;
	for (let i = 0; i < 8; i++) {
		const dirName = path.basename(dir);
		const candidate = path.join(dir, `${dirName}.mdo`);
		if (fs.existsSync(candidate)) {
			if (dirName === 'Configuration') {
				return { ownerMdoPath: candidate, ownerKind: 'Configuration', ownerName: 'Configuration' };
			}
			try {
				const props = readEdtObjectProperties(candidate);
				return { ownerMdoPath: candidate, ownerKind: props.kind, ownerName: props.internalName };
			} catch {
				return { ownerMdoPath: candidate, ownerName: dirName };
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir || (limit && path.resolve(dir) === limit)) {
			break;
		}
		dir = parent;
	}
	return {};
}

const MODULE_TYPE_BY_FILENAME: Readonly<Record<string, string>> = {
	'objectmodule.bsl': 'Модуль объекта',
	'managermodule.bsl': 'Модуль менеджера',
	'recordsetmodule.bsl': 'Модуль набора записей',
	'valuemanagermodule.bsl': 'Модуль менеджера значения',
	'commandmodule.bsl': 'Модуль команды',
	'managedapplicationmodule.bsl': 'Модуль управляемого приложения',
	'ordinaryapplicationmodule.bsl': 'Модуль обычного приложения',
	'sessionmodule.bsl': 'Модуль сеанса',
	'externalconnectionmodule.bsl': 'Модуль внешнего соединения',
};

function detectModuleType(filePath: string): string | undefined {
	const lower = path.basename(filePath).toLowerCase();
	if (MODULE_TYPE_BY_FILENAME[lower]) {
		return MODULE_TYPE_BY_FILENAME[lower];
	}
	if (lower === 'module.bsl') {
		const parts = filePath.split(path.sep).map((p) => p.toLowerCase());
		if (parts.includes('forms')) {
			return 'Модуль формы';
		}
		if (parts.includes('commonmodules')) {
			return 'Общий модуль';
		}
		if (parts.includes('webservices')) {
			return 'Модуль Web-сервиса';
		}
		if (parts.includes('httpservices')) {
			return 'Модуль HTTP-сервиса';
		}
		if (parts.includes('integrationservices')) {
			return 'Модуль сервиса интеграции';
		}
		return 'Модуль';
	}
	return undefined;
}

/**
 * Читает физические и EDT-свойства произвольного исходного файла (`.bsl`, `.mdo`, `Form.form`, `.dcs`).
 * Полностью Pure Node, без устаревших XML-парсеров конфигуратора.
 */
export function readEdtSourceProperties(filePath: string): EdtSourceProperties {
	const exists = fs.existsSync(filePath);
	const fileName = path.basename(filePath);
	const ext = path.extname(filePath).toLowerCase();
	const lowerName = fileName.toLowerCase();
	const edtSrcRoot = findEdtSourceRootSync(filePath);

	let sizeBytes = 0;
	let encoding: EdtSourceProperties['encoding'] = 'UTF-8';
	let hasBom = false;
	let eol: EdtSourceProperties['eol'] = 'None';
	let lineCount = 0;

	if (exists) {
		try {
			const stat = fs.statSync(filePath);
			if (stat.isFile()) {
				sizeBytes = stat.size;
				const buf = fs.readFileSync(filePath);
				const info = detectFileEncodingAndLines(buf);
				encoding = info.encoding;
				hasBom = info.hasBom;
				eol = info.eol;
				lineCount = info.lineCount;
			}
		} catch {
			// keep defaults
		}
	}

	const owner = findNearestOwnerMdo(filePath, edtSrcRoot);
	const moduleType = ext === '.bsl' ? detectModuleType(filePath) : undefined;

	return {
		exists,
		fsPath: filePath,
		fileName,
		ext,
		sizeBytes,
		lineCount,
		encoding,
		hasBom,
		eol,
		isBsl: ext === '.bsl',
		isMdo: ext === '.mdo',
		isForm: lowerName === 'form.form' || ext === '.form',
		isDcs: ext === '.dcs' || lowerName.endsWith('.dcs'),
		isEdtProjectFile: Boolean(edtSrcRoot || ext === '.mdo' || lowerName === 'form.form' || ext === '.dcs'),
		edtSrcRoot,
		ownerKind: owner.ownerKind,
		ownerName: owner.ownerName,
		ownerMdoPath: owner.ownerMdoPath,
		moduleType,
	};
}

export {
	MD_BOOLEAN_HINTS,
	mdObjectKindLabels,
	readEdtConfigurationLanguageCode,
	readEdtExchangePlanContent,
};
