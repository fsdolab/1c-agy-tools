/**
 * Единая панель редактора свойств 1C-AGY Studio для всех 50 видов объектов метаданных,
 * конфигурации (`Configuration.mdo`, осн. и CFE), внешних отчётов/обработок и исходных файлов 1C:EDT.
 *
 * 100% нативный TypeScript-движок (`edtObject*`) без JVM и без устаревшего XML-конфигуратора.
 *
 * @module studioObjectEditorPanel
 */

import { randomBytes } from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	commandModuleFileOf,
	configurationModuleFile,
	formContentFileOf,
	formModuleNextTo,
	moduleFileOf,
	templateContentFileOf,
	type ModuleKind,
} from '../../shared/workspace/metadataPaths';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import {
	beginOpenPanel,
	endOpenPanel,
	registerFormPanel,
	revealOpenPanel,
	trackOpenPanel,
	type OpenPanelKind,
} from '../../shared/studio/studioPanelRegistry';
import { openSpreadsheetPanel } from '../spreadsheet/spreadsheetStudioPanel';
import { classifyTemplateContent, findTemplateContent } from '../spreadsheet/spreadsheetTemplateCatalog';
import { ensureBslModuleFile } from './metadataTemplateGenerators';
import { openDcsEditorPanel } from './dcsStudioPanel';
import { resolveDcsTemplatePath } from './edtDcsModel';
import { getEdtEnumLabels } from './edtEnumCatalog';
import {
	findConfigurationMdoNear,
	readEdtConfigurationProperties,
	readEdtExchangePlanContent,
	type ConfigurationPropertiesDto,
	type EdtChildCollectionKind,
	type ExternalArtifactPropertiesDto,
	type MdObjectPropertiesDto,
} from './edtMdoParser';
import {
	addEdtChildItem,
	addEdtObjectFormItem,
	addEdtObjectTemplate,
	deleteEdtChildItem,
	deleteEdtObjectTemplate,
	duplicateEdtChildItem,
	readEdtConfigurationViewModel,
	readEdtExternalArtifactViewModel,
	readEdtObjectViewModel,
	readEdtRefTypesDictionary,
	readEdtSourceProperties,
	renameEdtChildItem,
	renameEdtObjectTemplate,
	reorderEdtChildItems,
	saveEdtConfigurationEdits,
	saveEdtExternalArtifactEdits,
	saveEdtObjectEdits,
	setReportMainDataCompositionSchema,
	updateEdtChildScalars,
	type EdtSourceProperties,
} from './edtObjectAdapter';
import {
	EDT_PRIMITIVE_TYPES,
	PROPERTY_STATE_MARKS,
	XML_PRIMITIVE_TYPES,
	type EdtValidationIssue,
	type MetadataEditOption,
	type MetadataEditTabSpec,
	type MetadataEnumDictionary,
	type MetadataRefTypeDictionary,
} from './edtObjectFieldTypes';
import {
	EDT_CHILD_DESCRIPTORS,
	EDT_OBJECT_DESCRIPTORS,
	mdObjectKindLabels,
	resolveEdtObjectDescriptor,
} from './edtObjectRegistry';
import { evaluateEdtObjectRules, validateEdtObject, type EdtRulesContext } from './edtObjectRules';
import {
	buildEdtConfigurationTabs,
	buildEdtExternalArtifactTabs,
	buildEdtObjectTabs,
	type EdtSchemaContext,
} from './edtObjectSchema';
import { findEdtSourceRoot, readEdtSupportRules, type EdtObjectSupportInfo } from './edtSupportRules';
import { openFormViewer } from './formStudioPanel';
import {
	metadataFileVersion,
	notifyMetadataFilesChanged,
	watchMetadataFile,
	type MetadataFileWatch,
} from './metadataFileSync';
import { openPredefinedEditorPanel } from './predefinedEditorPanel';
import { isPredefinedSupportedKind } from './predefinedSpec';
import { openRoleRightsPanel } from './roleRightsPanel';

const log = logger.scope('metadata');

/** Идентификатор WebviewPanel: сохраняет привязку `Ctrl+S` в `package.json`. */
export const STUDIO_OBJECT_EDITOR_VIEW_TYPE = '1cMetadataObjectProperties';

export type StudioEditorMode = 'object' | 'configuration' | 'external' | 'source';

export type StudioSelectChildTarget = string | { readonly collectionKey: string; readonly name: string };

export interface OpenStudioObjectEditorOptions {
	readonly mdoPath: string;
	readonly section?: string;
	readonly selectChild?: StudioSelectChildTarget;
	readonly focusPath?: string;
	readonly objectType?: string;
	readonly title?: string;
}

export interface OpenStudioConfigurationEditorOptions {
	readonly configMdoPath: string;
	readonly section?: string;
	readonly focusPath?: string;
}

export interface OpenStudioExternalArtifactEditorOptions {
	readonly mdoPath: string;
	readonly section?: string;
	readonly selectChild?: StudioSelectChildTarget;
	readonly focusPath?: string;
}

export interface OpenStudioSourcePropertiesEditorOptions {
	readonly fsPath: string;
}

interface StudioModuleLinkInfo {
	readonly key: string;
	readonly label: string;
	readonly fsPath: string;
	readonly exists: boolean;
}

interface StudioContentCandidateGroup {
	readonly group: string;
	readonly label: string;
	readonly items: Array<{ readonly ref: string; readonly name: string }>;
}

interface StudioCapabilities {
	readonly hasRights: boolean;
	readonly hasPredefined: boolean;
	readonly hasDcs: boolean;
	readonly hasMdo: boolean;
	readonly hasTreeReveal: boolean;
	readonly modules: readonly StudioModuleLinkInfo[];
}

interface BufferedChildOp {
	readonly op: 'add' | 'rename' | 'delete' | 'duplicate' | 'reorder' | 'updateScalars';
	readonly childKind: EdtChildCollectionKind;
	readonly name?: string;
	readonly oldName?: string;
	readonly newName?: string;
	readonly sourceName?: string;
	readonly tabularName?: string;
	readonly synonym?: string;
	readonly templateType?: string;
	readonly orderedNames?: string[];
	readonly patch?: Record<string, unknown>;
}

interface StudioWebviewMessage {
	readonly type?: string;
	readonly draftDto?: Record<string, unknown>;
	readonly childOps?: BufferedChildOp[];
	readonly filterModifiedOnly?: boolean;
	readonly forceOverwrite?: boolean;
	readonly moduleKey?: string;
	readonly name?: string;
	readonly mdoPath?: string;
	readonly key?: string;
}

interface LoadedSessionState {
	readonly mode: StudioEditorMode;
	readonly targetPath: string;
	readonly edtSrcRoot?: string;
	readonly objectType: string;
	readonly objectKind: string;
	readonly internalName: string;
	readonly mtimeMs: number;
	readonly schemaCtx: EdtSchemaContext;
	readonly rulesCtx: EdtRulesContext;
	readonly payload: Record<string, unknown>;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}

function moduleFileToKind(fileName: string): { key: string; kind: ModuleKind; label: string } {
	switch (fileName) {
		case 'ObjectModule.bsl':
			return { key: 'objectModule', kind: 'object', label: 'Модуль объекта' };
		case 'ManagerModule.bsl':
			return { key: 'managerModule', kind: 'manager', label: 'Модуль менеджера' };
		case 'RecordSetModule.bsl':
			return { key: 'recordSetModule', kind: 'recordSet', label: 'Модуль набора записей' };
		case 'ValueManagerModule.bsl':
			return { key: 'valueManagerModule', kind: 'valueManager', label: 'Модуль менеджера значения' };
		case 'CommandModule.bsl':
			return { key: 'commandModule', kind: 'command', label: 'Модуль команды' };
		case 'ManagedApplicationModule.bsl':
			return { key: 'managedApplicationModule', kind: 'module', label: 'Модуль управляемого приложения' };
		case 'OrdinaryApplicationModule.bsl':
			return { key: 'ordinaryApplicationModule', kind: 'module', label: 'Модуль обычного приложения' };
		case 'SessionModule.bsl':
			return { key: 'sessionModule', kind: 'module', label: 'Модуль сеанса' };
		case 'ExternalConnectionModule.bsl':
			return { key: 'externalConnectionModule', kind: 'module', label: 'Модуль внешнего соединения' };
		default:
			return { key: 'module', kind: 'module', label: 'Модуль' };
	}
}

function buildContentCandidateGroups(refTypes: MetadataRefTypeDictionary): StudioContentCandidateGroup[] {
	const kindLabels = mdObjectKindLabels();
	const groups: StudioContentCandidateGroup[] = [];
	for (const [kindKey, refs] of Object.entries(refTypes)) {
		const desc = resolveEdtObjectDescriptor(kindKey);
		if (!desc || refs.length === 0) {
			continue;
		}
		const items = refs.map((r) => {
			const dot = r.indexOf('.');
			const name = dot >= 0 ? r.slice(dot + 1) : r;
			return { ref: `${desc.objectType}.${name}`, name };
		});
		groups.push({
			group: desc.objectType,
			label: kindLabels[desc.objectType] ?? desc.titleRu,
			items,
		});
	}
	return groups;
}

function buildObjectModulesList(mdoPath: string, defaultModules: readonly string[]): StudioModuleLinkInfo[] {
	return defaultModules.map((fileName) => {
		const info = moduleFileToKind(fileName);
		const fsPath = moduleFileOf(mdoPath, info.kind);
		return {
			key: info.key,
			label: info.label,
			fsPath,
			exists: fssync.existsSync(fsPath),
		};
	});
}

function buildConfigurationModulesList(edtSrcRoot: string | undefined): StudioModuleLinkInfo[] {
	if (!edtSrcRoot) {
		return [];
	}
	const files = [
		'ManagedApplicationModule.bsl',
		'OrdinaryApplicationModule.bsl',
		'SessionModule.bsl',
		'ExternalConnectionModule.bsl',
	];
	return files.map((fileName) => {
		const info = moduleFileToKind(fileName);
		const fsPath = configurationModuleFile(edtSrcRoot, 'edt', fileName);
		return {
			key: info.key,
			label: info.label,
			fsPath,
			exists: fssync.existsSync(fsPath),
		};
	});
}

function resolveSchemaCtxForObject(
	dto: MdObjectPropertiesDto,
	refTypes: MetadataRefTypeDictionary,
	enums: MetadataEnumDictionary,
	edtSrcRoot: string | undefined,
): EdtSchemaContext {
	const labels = getEdtEnumLabels();

	const toNames = (kind: string): string[] =>
		(refTypes[kind] ?? []).map((r) => (r.includes('.') ? r.slice(r.indexOf('.') + 1) : r));
	const catalogs = toNames('catalog');
	const documents = toNames('document');
	const numerators = toNames('documentNumerator');
	const commonForms = toNames('commonForm');
	const settingsStorages = toNames('settingsStorage');
	const infoRegs = toNames('informationRegister');
	const accumRegs = toNames('accumulationRegister');
	const accRegs = toNames('accountingRegister');
	const calcRegs = toNames('calculationRegister');
	const tasks = toNames('task');
	const charTypes = toNames('chartOfCharacteristicTypes');
	const calcTypes = toNames('chartOfCalculationTypes');
	const sessionParams = toNames('sessionParameter');
	const bpList = toNames('businessProcess');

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
		internalName: dto.internalName,
		formNames: (dto.forms ?? []).map((f) => f.name),
		commandNames: (dto.commands ?? []).map((c) => c.name),
		templateNames: (dto.templates ?? []).map((t) => t.name),
		commonFormNames: commonForms.map((n) => `CommonForm.${n}`),
		catalogNames: catalogs.map((n) => `Catalog.${n}`),
		documentNames: documents.map((n) => `Document.${n}`),
		numeratorNames: numerators.map((n) => `DocumentNumerator.${n}`),
		registerOptions,
		settingsStorageNames: settingsStorages.map((n) => `SettingsStorage.${n}`),
		informationRegisterNames: infoRegs.map((n) => `InformationRegister.${n}`),
		taskNames: tasks.map((n) => `Task.${n}`),
		characteristicTypeNames: charTypes.map((n) => `ChartOfCharacteristicTypes.${n}`),
		calculationTypeNames: calcTypes.map((n) => `ChartOfCalculationTypes.${n}`),
		sessionParameterNames: sessionParams.map((n) => `SessionParameter.${n}`),
		basedOnOptions,
		refTypes,
		enums,
		labels: { values: labels.all, byProperty: labels.byProperty, objectKinds: mdObjectKindLabels() },
		isExtension: dto.objectBelonging === 'Adopted' || Boolean(edtSrcRoot && fssync.existsSync(path.join(edtSrcRoot, 'Configuration', 'Configuration.mdo')) && readEdtConfigurationProperties(path.join(edtSrcRoot, 'Configuration', 'Configuration.mdo')).configurationExtensionPurpose),
		hasStandardAttributes: (dto.standardAttributes?.length ?? 0) > 0,
	};
}

async function loadSessionState(
	mode: StudioEditorMode,
	targetPath: string,
	uiTheme: AgyUiThemeConfig,
	options: { section?: string; selectChild?: StudioSelectChildTarget; focusPath?: string; filterModifiedOnly?: boolean } = {},
): Promise<LoadedSessionState> {
	const edtSrcRoot = await findEdtSourceRoot(targetPath);

	if (mode === 'configuration') {
		const vm = readEdtConfigurationViewModel(targetPath, { filterModifiedOnly: options.filterModifiedOnly });
		const supportModel = edtSrcRoot ? await readEdtSupportRules(edtSrcRoot) : undefined;
		const cfgSupportState = supportModel?.configurationState();
		const support: EdtObjectSupportInfo | undefined = cfgSupportState
			? {
				state: supportModel && !supportModel.editingEnabled ? 'locked' : cfgSupportState,
				editable: Boolean(supportModel?.editingEnabled) && cfgSupportState !== 'locked',
				vendor: supportModel?.vendor,
				version: supportModel?.version,
				name: supportModel?.name,
				editingEnabled: supportModel?.editingEnabled,
			}
			: undefined;

		const enumLabels = getEdtEnumLabels();
		const schemaCtx: EdtSchemaContext = {
			internalName: vm.dto.name,
			refTypes: vm.refTypes,
			enums: vm.enums,
			labels: { values: enumLabels.all, byProperty: enumLabels.byProperty, objectKinds: mdObjectKindLabels() },
			isExtension: vm.isExtension,
		};
		const compat = vm.dto.configurationExtensionCompatibilityMode || vm.dto.compatibilityMode;
		const rulesCtx: EdtRulesContext = {
			v8Version: compat && compat !== 'DontUse' ? compat : '8.3.27',
			compatibilityMode: compat,
			interfaceCompatibilityMode: vm.dto.interfaceCompatibilityMode,
			isExtension: vm.isExtension,
			objectSupport: support?.state,
			filterModifiedOnly: options.filterModifiedOnly,
		};
		const modules = buildConfigurationModulesList(edtSrcRoot);
		const engineMeta = buildAgyEngineBadgeMeta({
			engine: 'native-edt',
			parseMs: vm.parseMs,
			details: [
				`Файл: Configuration.mdo`,
				vm.isExtension ? 'Режим: Расширение (CFE)' : 'Режим: Основная конфигурация',
				`Вкладок: ${vm.tabs.length}, замечаний: ${vm.issues.length}`,
			],
		});

		const payload = {
			mode: 'configuration' as const,
			mdoPath: targetPath,
			title: vm.dto.synonym || vm.dto.name || 'Конфигурация',
			kindLabel: vm.isExtension ? 'Расширение конфигурации (CFE)' : 'Конфигурация',
			objectType: 'Configuration',
			objectKind: 'configuration',
			internalName: vm.dto.name || 'Configuration',
			uiTheme,
			engineMeta,
			support,
			isExtension: vm.isExtension,
			isAdopted: false,
			dto: vm.dto,
			tabs: vm.tabs,
			issues: vm.issues,
			refTypes: vm.refTypes,
			enums: vm.enums,
			objectKindLabels: mdObjectKindLabels(),
			primitiveTypes: [...XML_PRIMITIVE_TYPES, ...EDT_PRIMITIVE_TYPES],
			propertyStateMarks: PROPERTY_STATE_MARKS,
			childDescriptors: EDT_CHILD_DESCRIPTORS,
			capabilities: {
				hasRights: false,
				hasPredefined: false,
				hasDcs: false,
				hasMdo: true,
				hasTreeReveal: true,
				modules,
			} satisfies StudioCapabilities,
			contentCandidates: [],
			initialSection: options.section,
			initialFocusPath: options.focusPath,
			mtimeMs: vm.mtimeMs,
		};

		return {
			mode: 'configuration',
			targetPath,
			edtSrcRoot,
			objectType: 'Configuration',
			objectKind: 'configuration',
			internalName: vm.dto.name || 'Configuration',
			mtimeMs: vm.mtimeMs,
			schemaCtx,
			rulesCtx,
			payload,
		};
	}

	if (mode === 'external') {
		const vm = readEdtExternalArtifactViewModel(targetPath, { filterModifiedOnly: options.filterModifiedOnly });
		const desc = resolveEdtObjectDescriptor(vm.dto.kind) ?? EDT_OBJECT_DESCRIPTORS.externalDataProcessor;
		const enumLabels = getEdtEnumLabels();
		const schemaCtx: EdtSchemaContext = {
			internalName: vm.dto.name,
			formNames: vm.dto.forms.map((f) => `${vm.dto.kind}.${vm.dto.name}.Form.${f.name}`),
			templateNames: vm.dto.templates.map((t) => t.name),
			enums: vm.enums,
			labels: { values: enumLabels.all, byProperty: enumLabels.byProperty, objectKinds: mdObjectKindLabels() },
		};
		const rulesCtx: EdtRulesContext = { v8Version: '8.3.27' };
		const modules = buildObjectModulesList(targetPath, desc.defaultModules);
		const engineMeta = buildAgyEngineBadgeMeta({
			engine: 'native-edt',
			parseMs: vm.parseMs,
			details: [
				`Вид: ${desc.titleRu} (${desc.objectType})`,
				`Реквизитов: ${vm.dto.attributes.length}, ТЧ: ${vm.dto.tabularSections.length}, форм: ${vm.dto.forms.length}`,
			],
		});

		const payload = {
			mode: 'external' as const,
			mdoPath: targetPath,
			title: vm.dto.synonym ? `${vm.dto.name} — ${vm.dto.synonym}` : vm.dto.name,
			kindLabel: desc.titleRu,
			objectType: desc.objectType,
			objectKind: desc.kind,
			internalName: vm.dto.name,
			uiTheme,
			engineMeta,
			support: undefined,
			isExtension: false,
			isAdopted: false,
			dto: vm.dto,
			tabs: vm.tabs,
			issues: vm.issues,
			refTypes: vm.refTypes,
			enums: vm.enums,
			objectKindLabels: mdObjectKindLabels(),
			primitiveTypes: [...XML_PRIMITIVE_TYPES, ...EDT_PRIMITIVE_TYPES],
			propertyStateMarks: PROPERTY_STATE_MARKS,
			childDescriptors: EDT_CHILD_DESCRIPTORS,
			capabilities: {
				hasRights: false,
				hasPredefined: false,
				hasDcs: Boolean(desc.hasDcs),
				hasMdo: true,
				hasTreeReveal: false,
				modules,
			} satisfies StudioCapabilities,
			contentCandidates: [],
			initialSection: options.section,
			initialSelectChild: options.selectChild,
			initialFocusPath: options.focusPath,
			mtimeMs: vm.mtimeMs,
		};

		return {
			mode: 'external',
			targetPath,
			edtSrcRoot,
			objectType: desc.objectType,
			objectKind: desc.kind,
			internalName: vm.dto.name,
			mtimeMs: vm.mtimeMs,
			schemaCtx,
			rulesCtx,
			payload,
		};
	}

	if (mode === 'source') {
		const started = performance.now();
		const sp: EdtSourceProperties = readEdtSourceProperties(targetPath);
		let sourcePreview = '';
		if (sp.exists && sp.encoding !== 'Binary' && sp.sizeBytes <= 512 * 1024) {
			try {
				const raw = await fs.readFile(targetPath, 'utf8');
				const lines = raw.split(/\r?\n/);
				sourcePreview = lines.slice(0, 80).join('\n') + (lines.length > 80 ? `\n... (всего строк: ${lines.length})` : '');
			} catch {
				sourcePreview = '';
			}
		}
		const parseMs = performance.now() - started;
		const engineMeta = buildAgyEngineBadgeMeta({
			engine: 'native-edt',
			parseMs,
			details: [
				`Файл: ${sp.fileName}`,
				`Кодировка: ${sp.encoding}, строк: ${sp.lineCount}`,
				sp.ownerName ? `Владелец: ${sp.ownerKind ?? ''}.${sp.ownerName}` : 'Владелец не определён',
			],
		});

		const payload = {
			mode: 'source' as const,
			mdoPath: targetPath,
			title: sp.fileName,
			kindLabel: sp.moduleType ?? 'Исходный файл 1C:EDT',
			objectType: sp.ownerKind ?? 'SourceFile',
			objectKind: 'source',
			internalName: sp.fileName,
			uiTheme,
			engineMeta,
			support: undefined,
			isExtension: false,
			isAdopted: false,
			dto: {},
			tabs: [],
			issues: [],
			refTypes: {},
			enums: {},
			objectKindLabels: mdObjectKindLabels(),
			primitiveTypes: [],
			propertyStateMarks: PROPERTY_STATE_MARKS,
			childDescriptors: {},
			capabilities: {
				hasRights: false,
				hasPredefined: false,
				hasDcs: false,
				hasMdo: true,
				hasTreeReveal: false,
				modules: [],
			} satisfies StudioCapabilities,
			contentCandidates: [],
			sourceProps: sp,
			sourcePreview,
			mtimeMs: 0,
		};

		return {
			mode: 'source',
			targetPath,
			edtSrcRoot: sp.edtSrcRoot,
			objectType: sp.ownerKind ?? 'SourceFile',
			objectKind: 'source',
			internalName: sp.fileName,
			mtimeMs: 0,
			schemaCtx: {},
			rulesCtx: {},
			payload,
		};
	}

	// Default mode === 'object'
	const vm = readEdtObjectViewModel(targetPath, { filterModifiedOnly: options.filterModifiedOnly });
	const desc = resolveEdtObjectDescriptor(vm.dto.kind) ?? EDT_OBJECT_DESCRIPTORS.catalog;
	const dtoEnriched: MdObjectPropertiesDto & { exchangePlanContent?: unknown } = { ...vm.dto };
	if (desc.kind === 'exchangePlan') {
		try {
			dtoEnriched.exchangePlanContent = readEdtExchangePlanContent(targetPath);
		} catch {
			dtoEnriched.exchangePlanContent = [];
		}
	}

	const schemaCtx = resolveSchemaCtxForObject(vm.dto, vm.refTypes, vm.enums, edtSrcRoot);
	const cfgMdo = findConfigurationMdoNear(targetPath);
	let cfgProps: ConfigurationPropertiesDto | undefined;
	if (cfgMdo && fssync.existsSync(cfgMdo)) {
		try {
			cfgProps = readEdtConfigurationProperties(cfgMdo);
		} catch {
			cfgProps = undefined;
		}
	}
	const isExt = vm.dto.objectBelonging === 'Adopted' || Boolean(cfgProps?.configurationExtensionPurpose || cfgProps?.namePrefix);
	const compat = cfgProps?.configurationExtensionCompatibilityMode || cfgProps?.compatibilityMode;
	const rulesCtx: EdtRulesContext = {
		v8Version: compat && compat !== 'DontUse' ? compat : '8.3.27',
		compatibilityMode: compat,
		interfaceCompatibilityMode: cfgProps?.interfaceCompatibilityMode,
		isExtension: isExt,
		objectSupport: vm.support?.state,
		filterModifiedOnly: options.filterModifiedOnly,
	};

	const modules = buildObjectModulesList(targetPath, desc.defaultModules);
	const contentCandidates = desc.hasContentMatrix ? buildContentCandidateGroups(vm.refTypes) : [];
	const engineMeta = buildAgyEngineBadgeMeta({
		engine: 'native-edt',
		parseMs: vm.parseMs,
		details: [
			`Вид: ${desc.titleRu} (${desc.objectType})`,
			`Вкладок: ${vm.tabs.length}, замечаний: ${vm.issues.length}`,
			vm.dto.objectBelonging === 'Adopted' ? 'Заимствованный объект расширения (CFE)' : 'Собственный объект',
		],
	});

	const payload = {
		mode: 'object' as const,
		mdoPath: targetPath,
		title: vm.dto.synonym ? `${vm.dto.internalName} — ${vm.dto.synonym}` : vm.dto.internalName,
		kindLabel: desc.titleRu,
		objectType: desc.objectType,
		objectKind: desc.kind,
		internalName: vm.dto.internalName,
		uiTheme,
		engineMeta,
		support: vm.support,
		isExtension: isExt,
		isAdopted: vm.dto.objectBelonging === 'Adopted',
		extendedConfigurationObject: vm.dto.extendedConfigurationObject,
		dto: dtoEnriched,
		tabs: vm.tabs,
		issues: vm.issues,
		refTypes: vm.refTypes,
		enums: vm.enums,
		objectKindLabels: mdObjectKindLabels(),
		primitiveTypes: [...XML_PRIMITIVE_TYPES, ...EDT_PRIMITIVE_TYPES],
		propertyStateMarks: PROPERTY_STATE_MARKS,
		childDescriptors: EDT_CHILD_DESCRIPTORS,
		capabilities: {
			hasRights: Boolean(desc.hasRights),
			hasPredefined: Boolean(desc.hasPredefined) && isPredefinedSupportedKind(desc.objectType),
			hasDcs: Boolean(desc.hasDcs),
			hasMdo: true,
			hasTreeReveal: true,
			modules,
		} satisfies StudioCapabilities,
		contentCandidates,
		initialSection: options.section,
		initialSelectChild: options.selectChild,
		initialFocusPath: options.focusPath,
		mtimeMs: vm.mtimeMs,
	};

	return {
		mode: 'object',
		targetPath,
		edtSrcRoot,
		objectType: desc.objectType,
		objectKind: desc.kind,
		internalName: vm.dto.internalName,
		mtimeMs: vm.mtimeMs,
		schemaCtx,
		rulesCtx,
		payload,
	};
}

async function renderStudioHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	session: LoadedSessionState,
	uiTheme: AgyUiThemeConfig,
): Promise<string> {
	const template = await loadWebviewTemplate(extensionUri, 'studio-object-editor.html');
	const agyCss = agyUiCssUri(webview, extensionUri);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'studio-object-editor.css'));
	const widgetsJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'studio-object-widgets.js'));
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'studio-object-editor.js'));
	const nonce = randomBytes(16).toString('base64');
	const initialJson = JSON.stringify(session.payload).replaceAll('<', String.raw`\u003c`);

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyCss,
		AGY_UI_STYLE: uiTheme.visualStyle,
		AGY_UI_ACCENT: uiTheme.accentTheme,
		AGY_UI_COLOR_KIND: uiTheme.colorThemeKind ?? '',
		CSS_URI: cssUri.toString(),
		WIDGETS_JS_URI: widgetsJsUri.toString(),
		JS_URI: jsUri.toString(),
		TITLE: escapeHtml(String(session.payload.title ?? '1C-AGY Studio')),
		KIND_LABEL: escapeHtml(String(session.payload.kindLabel ?? '')),
		OBJECT_NAME: escapeHtml(String(session.payload.title ?? '')),
		FILE_PATH: escapeHtml(session.targetPath),
		INITIAL_JSON: initialJson,
	});
}

function applyBufferedChildOps(mdoPath: string, ops: readonly BufferedChildOp[]): void {
	for (const op of ops) {
		switch (op.op) {
			case 'add': {
				if (!op.name) {
					continue;
				}
				if (op.childKind === 'form') {
					addEdtObjectFormItem(mdoPath, op.name, { synonym: op.synonym });
				} else if (op.childKind === 'template') {
					addEdtObjectTemplate(mdoPath, op.name, {
						synonym: op.synonym,
						templateType: op.templateType,
					});
				} else {
					addEdtChildItem(mdoPath, op.childKind, op.name, {
						synonym: op.synonym,
						tabularName: op.tabularName,
					});
				}
				break;
			}
			case 'rename': {
				if (op.oldName && op.newName && op.oldName !== op.newName) {
					if (op.childKind === 'template') {
						renameEdtObjectTemplate(mdoPath, op.oldName, op.newName);
					} else {
						renameEdtChildItem(mdoPath, op.childKind, op.oldName, op.newName, op.tabularName);
					}
				}
				break;
			}
			case 'delete': {
				if (op.name) {
					if (op.childKind === 'template') {
						deleteEdtObjectTemplate(mdoPath, op.name);
					} else {
						deleteEdtChildItem(mdoPath, op.childKind, op.name, op.tabularName);
					}
				}
				break;
			}
			case 'duplicate': {
				if (op.sourceName && op.newName) {
					duplicateEdtChildItem(mdoPath, op.childKind, op.sourceName, op.newName, op.tabularName);
				}
				break;
			}
			case 'reorder': {
				if (Array.isArray(op.orderedNames) && op.orderedNames.length > 0) {
					reorderEdtChildItems(mdoPath, op.childKind, op.orderedNames, op.tabularName);
				}
				break;
			}
			case 'updateScalars': {
				if (op.name && op.patch) {
					updateEdtChildScalars(mdoPath, op.childKind, op.name, op.patch, op.tabularName);
				}
				break;
			}
		}
	}
}

function recomputeSessionTabsAndIssues(
	session: LoadedSessionState,
	draftDto: Record<string, unknown>,
	filterModifiedOnly: boolean,
): { tabs: MetadataEditTabSpec[]; issues: EdtValidationIssue[] } {
	const rulesCtx: EdtRulesContext = { ...session.rulesCtx, filterModifiedOnly };
	if (session.mode === 'configuration') {
		const cfgDto = draftDto as unknown as ConfigurationPropertiesDto;
		let tabs = buildEdtConfigurationTabs(cfgDto, session.schemaCtx);
		tabs = evaluateEdtObjectRules({ ...cfgDto, objectType: 'Configuration' }, tabs, rulesCtx);
		const issues = validateEdtObject({ ...cfgDto, objectType: 'Configuration' }, rulesCtx);
		return { tabs, issues };
	}
	if (session.mode === 'external') {
		const extDto = draftDto as unknown as ExternalArtifactPropertiesDto;
		let tabs = buildEdtExternalArtifactTabs(extDto, session.schemaCtx);
		tabs = evaluateEdtObjectRules({ ...extDto, objectType: extDto.kind, internalName: extDto.name }, tabs, rulesCtx);
		const issues = validateEdtObject({ ...extDto, objectType: extDto.kind, internalName: extDto.name }, rulesCtx);
		return { tabs, issues };
	}
	const objDto = draftDto as unknown as MdObjectPropertiesDto;
	let tabs = buildEdtObjectTabs(objDto, session.schemaCtx);
	tabs = evaluateEdtObjectRules(objDto, tabs, rulesCtx);
	const issues = validateEdtObject(objDto, rulesCtx);
	return { tabs, issues };
}

async function openTextFileInEditor(filePath: string): Promise<void> {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
	await vscode.window.showTextDocument(doc, { preview: false });
}

async function openStudioEditorHost(
	context: vscode.ExtensionContext,
	mode: StudioEditorMode,
	targetPath: string,
	panelKind: OpenPanelKind,
	options: { section?: string; selectChild?: StudioSelectChildTarget; focusPath?: string; title?: string } = {},
): Promise<void> {
	const existingPanel = revealOpenPanel(panelKind, targetPath);
	if (existingPanel) {
		if (options.section || options.selectChild || options.focusPath) {
			void existingPanel.webview.postMessage({
				type: 'navigateTarget',
				section: options.section,
				selectChild: options.selectChild,
				focusPath: options.focusPath,
			});
		}
		return;
	}
	if (!beginOpenPanel(panelKind, targetPath)) {
		return;
	}

	let session: LoadedSessionState;
	let uiTheme = readAgyUiThemeConfig();
	try {
		session = await loadSessionState(mode, targetPath, uiTheme, options);
	} catch (err) {
		endOpenPanel(panelKind, targetPath);
		const message = err instanceof Error ? err.message : String(err);
		void vscode.window.showErrorMessage(`Не удалось открыть редактор 1C-AGY Studio: ${message}`);
		return;
	}

	const tabTitle = options.title || `${session.payload.kindLabel}: ${session.internalName}`;
	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		STUDIO_OBJECT_EDITOR_VIEW_TYPE,
		tabTitle,
		vscode.ViewColumn.Active,
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [webviewRoot],
		},
	);

	registerFormPanel(panel);
	trackOpenPanel(panelKind, targetPath, panel);
	endOpenPanel(panelKind, targetPath);

	let panelDisposed = false;
	const knownVersion = await metadataFileVersion(targetPath);
	const watcher: MetadataFileWatch = watchMetadataFile(targetPath, knownVersion);
	const watcherSub = watcher.onDidChange(() => {
		if (!panelDisposed) {
			void panel.webview.postMessage({ type: 'externalChange' });
		}
	});
	const themeSub = onDidChangeAnyTheme((nextTheme) => {
		uiTheme = nextTheme;
		if (!panelDisposed) {
			void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: nextTheme });
		}
	});

	panel.webview.html = await renderStudioHtml(panel.webview, context.extensionUri, session, uiTheme);

	const msgSub = panel.webview.onDidReceiveMessage(async (rawMsg: unknown) => {
		if (!rawMsg || typeof rawMsg !== 'object') {
			return;
		}
		const msg = rawMsg as StudioWebviewMessage;

		if (msg.type === 'recompute' && msg.draftDto) {
			const res = recomputeSessionTabsAndIssues(session, msg.draftDto, Boolean(msg.filterModifiedOnly));
			void panel.webview.postMessage({ type: 'recomputed', tabs: res.tabs, issues: res.issues });
			return;
		}

		if (msg.type === 'reload') {
			try {
				await watcher.remember();
				session = await loadSessionState(mode, targetPath, uiTheme, {
					filterModifiedOnly: msg.filterModifiedOnly,
				});
				void panel.webview.postMessage({ type: 'reloaded', ok: true, payload: session.payload });
			} catch (err) {
				const errText = err instanceof Error ? err.message : String(err);
				void panel.webview.postMessage({ type: 'reloaded', ok: false, error: errText });
			}
			return;
		}

		if (msg.type === 'save' && msg.draftDto) {
			try {
				if (!msg.forceOverwrite && session.mtimeMs > 0) {
					const stat = await fs.stat(targetPath);
					if (stat.mtimeMs > session.mtimeMs + 1) {
						void panel.webview.postMessage({
							type: 'saveConflict',
							diskMtimeMs: stat.mtimeMs,
							loadedMtimeMs: session.mtimeMs,
						});
						return;
					}
				}

				await watcher.run(async () => {
					const draft = msg.draftDto!;
					const childOps = Array.isArray(msg.childOps) ? msg.childOps : [];
					if (mode === 'configuration') {
						saveEdtConfigurationEdits(targetPath, draft, { filterModifiedOnly: msg.filterModifiedOnly });
					} else if (mode === 'external') {
						saveEdtExternalArtifactEdits(targetPath, draft, { filterModifiedOnly: msg.filterModifiedOnly });
						applyBufferedChildOps(targetPath, childOps);
					} else if (mode === 'object') {
						const scalarDraft = { ...draft };
						const childKeys = [
							'attributes', 'tabularSections', 'dimensions', 'resources',
							'recalculations', 'addressingAttributes', 'columns', 'accountingFlags',
							'extDimensionAccountingFlags', 'forms', 'commands', 'templates',
							'enumValues', 'operations', 'urlTemplates', 'channels', 'tables', 'cubes', 'functions',
						];
						if (childOps.length > 0) {
							for (const ck of childKeys) {
								delete scalarDraft[ck];
							}
						}
						saveEdtObjectEdits(targetPath, scalarDraft, { filterModifiedOnly: msg.filterModifiedOnly });
						if (childOps.length > 0) {
							applyBufferedChildOps(targetPath, childOps);
						}
					}
					await watcher.remember();
				});

				notifyMetadataFilesChanged([targetPath]);
				session = await loadSessionState(mode, targetPath, uiTheme, {
					filterModifiedOnly: msg.filterModifiedOnly,
				});
				void panel.webview.postMessage({ type: 'saved', ok: true, payload: session.payload });
			} catch (err) {
				const errText = err instanceof Error ? err.message : String(err);
				log.error(`Ошибка сохранения ${targetPath}: ${errText}`);
				void panel.webview.postMessage({ type: 'saved', ok: false, error: errText });
			}
			return;
		}

		if (msg.type === 'openMdo') {
			await openTextFileInEditor(targetPath);
			return;
		}

		if (msg.type === 'openOwnerMdo' && msg.mdoPath) {
			await openObjectEditor(context, { mdoPath: msg.mdoPath });
			return;
		}

		if (msg.type === 'openModule' && msg.moduleKey) {
			const caps = session.payload.capabilities as StudioCapabilities | undefined;
			const mod = caps?.modules.find((m) => m.key === msg.moduleKey);
			if (!mod) {
				return;
			}
			const fileState = await ensureBslModuleFile(mod.fsPath);
			if (fileState === 'binary') {
				void vscode.window.showWarningMessage('Модуль защищён паролем (двоичный .bin) и недоступен для редактирования.');
				return;
			}
			await openTextFileInEditor(mod.fsPath);
			return;
		}

		if (msg.type === 'openCommandModule' && msg.name) {
			const modPath = commandModuleFileOf(targetPath, msg.name);
			const fileState = await ensureBslModuleFile(modPath);
			if (fileState !== 'binary') {
				await openTextFileInEditor(modPath);
			}
			return;
		}

		if (msg.type === 'openForm' && msg.name) {
			const formXmlFsPath = formContentFileOf(targetPath, msg.name);
			if (!fssync.existsSync(formXmlFsPath)) {
				void vscode.window.showInformationMessage(`Файл формы не найден: ${formXmlFsPath}`);
				return;
			}
			await openFormViewer(context, {
				formXmlFsPath,
				moduleFsPath: formModuleNextTo(formXmlFsPath),
				title: `${session.internalName}.${msg.name}`,
				cwd: session.edtSrcRoot ?? path.dirname(targetPath),
			});
			return;
		}

		if (msg.type === 'openTemplate' || (msg.type === 'fieldAction' && msg.key === 'openTemplate')) {
			const isCommonTemplate = session.objectType === 'CommonTemplate';
			const templateName = isCommonTemplate && !msg.name ? undefined : msg.name;
			if (!isCommonTemplate && !templateName) {
				return;
			}
			const displayTitle = templateName ? `${session.internalName}.${templateName}` : session.internalName;
			const tplFile = await findTemplateContent(targetPath, templateName);
			if (!tplFile) {
				void vscode.window.showInformationMessage(`Содержимое макета «${displayTitle}» ещё не создано на диске.`);
				return;
			}
			const kind = await classifyTemplateContent(tplFile);
			if (kind === 'dcs') {
				await openDcsEditorPanel(context, {
					templateXmlFsPath: tplFile,
					title: displayTitle,
					cwd: session.edtSrcRoot ?? path.dirname(targetPath),
					edtSrcRoot: session.edtSrcRoot,
				});
				return;
			}
			if (kind === 'spreadsheet') {
				await openSpreadsheetPanel(context, {
					templateXmlFsPath: tplFile,
					title: displayTitle,
					cwd: session.edtSrcRoot ?? path.dirname(targetPath),
					schemaFlag: '',
				});
				return;
			}
			if (kind === 'binary' || path.extname(tplFile).toLowerCase() === '.mxl') {
				void vscode.window.showInformationMessage(
					`Двоичный макет «${displayTitle}» (${path.basename(tplFile)}) не может быть отредактирован напрямую без 1С.`
				);
				return;
			}
			await openTextFileInEditor(tplFile);
			return;
		}

		if (msg.type === 'setMainDataCompositionSchema' && msg.name) {
			await watcher.run(async () => {
				setReportMainDataCompositionSchema(targetPath, msg.name);
				await watcher.remember();
			});
			notifyMetadataFilesChanged([targetPath]);
			session = await loadSessionState(mode, targetPath, uiTheme);
			void panel.webview.postMessage({ type: 'saved', ok: true, payload: session.payload });
			return;
		}

		if (msg.type === 'openRights') {
			if (session.objectType === 'Role') {
				await openRoleRightsPanel(context, {
					roleName: session.internalName,
					roleDescriptorPath: targetPath,
					configurationRoot: session.edtSrcRoot,
				});
				return;
			}
			const refTypes = readEdtRefTypesDictionary(session.edtSrcRoot);
			const roles = (refTypes.role ?? []).map((r) => r.replace(/^Role\./, ''));
			if (roles.length === 0 || !session.edtSrcRoot) {
				void vscode.window.showInformationMessage('В конфигурации не найдено ролей для настройки прав.');
				return;
			}
			const pickedRole = await vscode.window.showQuickPick(roles, {
				placeHolder: `Выберите роль для просмотра/изменения прав на ${session.internalName}`,
			});
			if (pickedRole) {
				const roleMdo = path.join(session.edtSrcRoot, 'Roles', pickedRole, `${pickedRole}.mdo`);
				await openRoleRightsPanel(context, {
					roleName: pickedRole,
					roleDescriptorPath: roleMdo,
					configurationRoot: session.edtSrcRoot,
				});
			}
			return;
		}

		if (msg.type === 'openPredefined') {
			if (isPredefinedSupportedKind(session.objectType)) {
				await openPredefinedEditorPanel(context, {
					objectKind: session.objectType,
					objectName: session.internalName,
					objectDescriptorPath: targetPath,
				});
			}
			return;
		}

		if (msg.type === 'openDcs' || (msg.type === 'fieldAction' && msg.key === 'mainDataCompositionSchema')) {
			const dtoRec = session.payload.dto as Record<string, unknown>;
			const mainDcs = String((dtoRec.report as Record<string, unknown> | undefined)?.mainDataCompositionSchema ?? '');
			let tplName = mainDcs.includes('.Template.') ? mainDcs.slice(mainDcs.lastIndexOf('.Template.') + '.Template.'.length) : '';
			if (!tplName) {
				const templates = Array.isArray(dtoRec.templates) ? (dtoRec.templates as Array<{ name?: string }>) : [];
				tplName = templates[0]?.name ?? '';
			}
			if (!tplName) {
				void vscode.window.showInformationMessage('У отчёта не найдены макеты СКД.');
				return;
			}
			const resolved = await resolveDcsTemplatePath(templateContentFileOf(targetPath, tplName));
			if (resolved) {
				await openDcsEditorPanel(context, {
					templateXmlFsPath: resolved.dcsFsPath,
					title: `${session.internalName}.${tplName}`,
					cwd: session.edtSrcRoot ?? path.dirname(targetPath),
					edtSrcRoot: session.edtSrcRoot,
				});
			}
			return;
		}

		if (msg.type === 'revealInTree') {
			await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(targetPath));
		}
	});

	panel.onDidDispose(() => {
		panelDisposed = true;
		msgSub.dispose();
		themeSub.dispose();
		watcherSub.dispose();
		watcher.dispose();
	});
}

/**
 * Открывает единую Studio-панель свойств объекта метаданных `.mdo`
 * (автоматически направляя `Configuration.mdo` и `ExternalReport`/`ExternalDataProcessor` в нужный режим).
 */
export async function openObjectEditor(
	context: vscode.ExtensionContext,
	options: OpenStudioObjectEditorOptions,
): Promise<void> {
	const base = path.basename(options.mdoPath).toLowerCase();
	if (base === 'configuration.mdo' || options.objectType === 'Configuration') {
		await openConfigurationEditor(context, {
			configMdoPath: options.mdoPath,
			section: options.section,
			focusPath: options.focusPath,
		});
		return;
	}
	if (options.objectType === 'ExternalReport' || options.objectType === 'ExternalDataProcessor') {
		await openExternalArtifactEditor(context, {
			mdoPath: options.mdoPath,
			section: options.section,
			selectChild: options.selectChild,
			focusPath: options.focusPath,
		});
		return;
	}
	await openStudioEditorHost(context, 'object', options.mdoPath, 'objectProperties', options);
}

/**
 * Открывает единую Studio-панель свойств конфигурации или расширения (`Configuration.mdo`).
 */
export async function openConfigurationEditor(
	context: vscode.ExtensionContext,
	options: OpenStudioConfigurationEditorOptions,
): Promise<void> {
	await openStudioEditorHost(context, 'configuration', options.configMdoPath, 'objectProperties', {
		section: options.section,
		focusPath: options.focusPath,
	});
}

/**
 * Открывает единую Studio-панель свойств внешнего отчёта или обработки.
 */
export async function openExternalArtifactEditor(
	context: vscode.ExtensionContext,
	options: OpenStudioExternalArtifactEditorOptions,
): Promise<void> {
	await openStudioEditorHost(context, 'external', options.mdoPath, 'objectProperties', {
		section: options.section,
		selectChild: options.selectChild,
		focusPath: options.focusPath,
	});
}

/**
 * Открывает единую Studio-панель свойств произвольного исходного файла (`.bsl`, `.mdo`, `Form.form`, `.dcs`).
 */
export async function openSourcePropertiesEditor(
	context: vscode.ExtensionContext,
	options: OpenStudioSourcePropertiesEditorOptions,
): Promise<void> {
	await openStudioEditorHost(context, 'source', options.fsPath, 'sourceProperties', {
		title: `Свойства: ${path.basename(options.fsPath)}`,
	});
}
