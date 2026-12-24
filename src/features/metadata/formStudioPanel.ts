/**
 * Нативный редактор и просмотр управляемых форм 1C:EDT (`Form.form`):
 * дерево элементов, превью макета, данные формы и встроенный инспектор свойств.
 *
 * @module metadata/formStudioPanel
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	updateFormLayoutPreset,
	type AgyEngineBadgeMeta,
	type AgyUiThemeConfig,
	type FormEditorLayoutPreset,
} from '../../shared/agyUiTheme';
import { loadWebviewTemplateWithFragments } from '../../shared/studio/webviewTemplate';
import { ensureBslModuleFile } from './metadataTemplateGenerators';
import type {
	PropertyApplyHandler,
	PropertyControlKind,
	PropertyEventActionHandler,
	PropertyGroup,
	PropertyPaletteState,
	PropertyPreviewHandler,
	PropertyRow,
	PropertyTypePickerHandler,
} from './formInspectorTypes';
import { PROPERTY_GROUP_ORDER, enumValueLabel, propertyGroupName, propertyLabel } from './edtFormPropertySpec';
import { allowedEventsForItemType, defaultEventHandlerName, formEventLabel, getEventSpec } from './formEventSpec';
import {
	insertBslHandlerInRegion,
	selectFormHandlerRegion,
	type BslCfeCallType,
	type BslHandlerExecutionMode,
	type BslRegionKey,
} from './bslRegionInserter';
import {
	ensureBslEventHandler,
	extractBslProcedureNames,
	readEdtFormRootProperties,
	updateEdtFormRootProperties,
	upsertEdtFormItemEvent,
	upsertEdtFormRootEvent,
} from './edtFormEventMutator';
import {
	addEdtFormAttribute,
	addEdtFormAttributeColumn,
	deleteEdtFormAttribute,
	deleteEdtFormAttributeColumn,
	moveEdtFormAttribute,
	moveEdtFormAttributeColumn,
	readEdtFormAttributeDetails,
	repairEdtFormAttributeExtInfo,
	suggestEdtFormAttributeName,
	updateEdtFormAttribute,
	updateEdtFormAttributeColumn,
	type AdjustableBooleanDto,
	type DynamicListExtInfoDto,
	type ValueTypeQualifiers,
} from './edtFormAttributeMutator';
import {
	buildDefaultDynamicListQuery,
	getFormAttributeTypeProfile,
	normalizeEdtTypeName,
	validateDynamicListConfig,
	type DynamicListValidationWarning,
} from './edtFormAttributeSpec';
import {
	addEdtFormCommand,
	addEdtFormParameter,
	deleteEdtFormCommand,
	deleteEdtFormParameter,
	moveEdtFormCommand,
	readEdtFormCommands,
	readEdtFormParameters,
	renameCommandReferencesInForm,
	suggestEdtFormCommandName,
	suggestEdtFormParameterName,
	toggleEdtExcludedCommand,
	updateEdtFormCommand,
	updateEdtFormParameter,
} from './edtFormCommandMutator';
import {
	buildEdtFormTypeCatalog,
	buildReferenceAttributesForEdt,
	formatEdtTypesSummary,
	formatMainTableLabel,
	listEdtFunctionalOptions,
	listEdtMainTableCatalog,
	listEdtRoles,
	readEdtMainTableFields,
	readRefChildrenByType,
	resolveExpandableRefType,
	resolveStandardAttributeDisplay,
	resolveTableSourceColumns,
	type EdtFormTypeCatalog,
	type EdtMainTableGroup,
	type EdtNamedMetaEntry,
	type EdtRefAttributeNode,
} from './edtFormTypeCatalog';
import {
	addEdtButtonForCommand,
	addEdtFormItem,
	deleteEdtFormItem,
	moveEdtFormItem,
	reparentEdtFormItem,
	replaceEdtTableColumns,
	suggestEdtFormItemName,
} from './edtFormItemMutator';
import {
	FORM_ITEM_TYPE_CATALOG,
	getDefaultFieldTypeForDataType,
	type AddFormItemKind,
	type FormItemTypeOption,
} from './edtFormItemSpec';
import {
	QUERY_LANGUAGE_FUNCTIONS,
	extractQueryParameters,
	extractQuerySourceTables,
	validateDynamicListQuery,
	type QueryBuilderModel,
} from './edtQueryBuilder';
import {
	DATA_PATH_PROPERTY_KEYS,
	readAllEdtFormItemOwnProperties,
	updateEdtFormItemProperties,
} from './edtFormPropertyMutator';
import {
	buildItemStandardCommands,
	getStandardCommandsCatalog,
	loadEdtGlobalCommandsCatalog,
	type EdtGlobalCommandItem,
	type EdtGlobalCommandsCatalog,
} from './edtFormCommandsCatalog';
import { validateEdtForm } from './edtFormValidator';
import {
	getQueryBuilderOpenMode,
	openQueryBuilderSession,
	wireQueryBuilderWebviewMessages,
	type QueryBuilderOpenMode,
} from './queryBuilderHost';
import {
	parseEdtFormFileWithXml,
	parseEdtFormXmlWithSiblings,
} from './edtFormParser';
import { getEdtFormItemPropertyDict } from './edtFormPropertyDict';
import { readEdtObjectStructure, type MdObjectStructureDto } from './edtMdoParser';
import { readEdtObjectSupport } from './edtSupportRules';
import {
	DATA_COMPOSITION_COMPARISON_TYPES,
	readFormConditionalAppearance,
	writeFormConditionalAppearance,
	type ConditionalAppearanceDocumentDto,
	type ConditionalAppearanceItemDto,
} from './edtConditionalAppearance';
import {
	parseDynamicListSettingsXml,
	readDynamicListSettings,
	writeDynamicListSettings,
	type DynamicListSettingsDto,
} from './edtDynamicListSettings';
import {
	applyCommandInterfaceMutation,
	parseCommandInterface,
	type CommandInterfaceDto,
	type CommandInterfaceMutation,
} from './edtCommandInterface';
import {
	borrowEntity,
	computeCfeFormDiff,
	detectCfeExtensionForm,
	resetEntity,
	setCallType,
	unadoptEntity,
	type CfeCallType,
	type CfeEntityKind,
	type CfeExtensionDetectionResult,
	type CfeFormDiffDto,
} from '../extensions/edtCfeFormEngine';
import type { MetadataRefTypeDictionary } from './edtObjectFieldTypes';
import { WorkspaceMetadataIndexHost } from './workspaceMetadataIndexHost';
import type { WorkspaceMetadataIndex } from './workspaceMetadataIndex';
import type { CommandsIndexSnapshot, CompactCatalogSnapshot } from '../../shared/metadataIndexContract';
import { beginOpenPanel, endOpenPanel, revealOpenPanel, trackOpenPanel } from '../../shared/studio/studioPanelRegistry';
import { formOwnerFileOf, formatOfFile, helpDirectoryOf } from '../../shared/workspace/metadataPaths';
import { declaresMethod } from '../../shared/runtime/conventions';
import { isAdopted } from './edtObjectBelonging';

/** Привязанный обработчик события элемента или корня формы. */
export interface FormEventDto {
	readonly name?: string;
	readonly handler?: string;
	readonly callType?: string;
}

/** Описание метаданных отдельного свойства элемента формы. */
export interface FormItemPropertySpecDto {
	readonly name: string;
	readonly kind: string;
	readonly defaultValue?: string;
	readonly values?: readonly string[];
	/** Свойство является атрибутом стартового XML-тега и не меняется точечной записью. */
	readonly attribute?: boolean;
}

/** Таблица описаний свойств по видам элементов формы. */
export type FormItemPropertyDictionary = Record<string, FormItemPropertySpecDto[]>;

/** Узел дерева элементов управляемой формы. */
export interface FormItemDto {
	readonly type?: string;
	readonly name?: string;
	readonly id?: string;
	readonly title?: string;
	readonly dataPath?: string;
	readonly group?: string;
	readonly showTitle?: string;
	readonly titleLocation?: string;
	readonly representation?: string;
	readonly visible?: boolean;
	readonly enabled?: boolean;
	readonly readOnly?: boolean;
	readonly width?: string;
	readonly height?: string;
	readonly horizontalStretch?: string;
	readonly verticalStretch?: string;
	/** Подпись пункта выбора рядом с флажком/переключателем. */
	readonly choicePresentation?: string;
	/** Признак заимствования в расширении CFE (`Adopted`). */
	readonly objectBelonging?: string;
	/** Состояние в CFE-диффе (`adopted-unchanged`, `adopted-modified`, `extension-own`, `base-unadopted`). */
	readonly cfeState?: string;
	/** Перечень свойств, переопределённых в расширении относительно базы. */
	readonly userChangedProperties?: string[];
	/** Значения свойств из базовой формы для сброса или подсказок CFE. */
	readonly baseProperties?: Record<string, string>;
	readonly events?: FormEventDto[];
	readonly items?: FormItemDto[];
	/** Сырые XML-свойства узла: имя тега/атрибута -> значение. */
	readonly properties?: Record<string, string>;
}

/** Реквизит формы (включая вложенные колонки таблиц/деревьев). */
export interface FormAttributeDto {
	readonly name?: string;
	readonly title?: string;
	readonly type?: { readonly types?: string[] };
	readonly main?: boolean;
	readonly columns?: FormAttributeDto[];
	/** Основная таблица для реквизита типа `DynamicList`. */
	readonly mainTable?: string;
	readonly customQuery?: boolean;
	readonly queryText?: string;
	readonly valueListItemTypes?: string[];
	readonly warnings?: readonly DynamicListValidationWarning[];
	readonly cfeState?: string;
}

/** Корневая модель управляемой формы 1C:EDT для передачи в Webview. */
export interface FormContentDto {
	readonly title?: string;
	/** Корневые свойства формы (`CommandBarLocation`, `AutoTitle`, и т.д.). */
	readonly properties?: Record<string, string>;
	/** Исключённые стандартные команды формы. */
	readonly excludedCommands?: string[];
	readonly items?: FormItemDto[];
	readonly attributes?: FormAttributeDto[];
	readonly commands?: {
		readonly name?: string;
		readonly title?: string;
		readonly action?: string;
		readonly callType?: string;
		readonly id?: number;
		readonly toolTip?: string;
		readonly use?: string;
		readonly shortcut?: string;
		readonly picture?: string;
		readonly representation?: string;
		readonly modifiesStoredData?: boolean;
		readonly currentRowUse?: string;
		readonly selectedRowsUse?: string;
		readonly comment?: string;
		readonly cfeState?: string;
	}[];
	readonly parameters?: {
		readonly name?: string;
		readonly type?: { readonly types?: string[] };
		readonly key?: boolean;
		readonly comment?: string;
		readonly cfeState?: string;
	}[];
	readonly events?: FormEventDto[];
	readonly conditionalAppearance?: ConditionalAppearanceDocumentDto;
	readonly conditionalAppearancePath?: string;
	readonly dynamicListSettings?: Record<string, DynamicListSettingsDto>;
	readonly commandInterface?: CommandInterfaceDto;
	readonly isExtensionForm?: boolean;
	readonly baseFormPath?: string;
	readonly extensionInfo?: CfeExtensionDetectionResult;
	readonly cfeDiff?: CfeFormDiffDto;
}

export type FormCommandDto = NonNullable<FormContentDto['commands']>[number];

/** Входные параметры открытия редактора управляемой формы. */
export interface OpenFormViewerParams {
	/** Абсолютный путь к `Form.form`. */
	readonly formXmlFsPath: string;
	/** Абсолютный путь к `Module.bsl`. */
	readonly moduleFsPath: string;
	/** Отображаемый заголовок вкладки редактора. */
	readonly title: string;
	readonly cwd: string;
	readonly cfgPath?: string;
	readonly schemaFlag?: string;
}

const formLog = logger.scope('metadata');

function getFormItemPropertyDictionary(): FormItemPropertyDictionary {
	return getEdtFormItemPropertyDict();
}

/** Описание кнопки стандартного набора командной панели. */
export interface StandardCommandDto {
	readonly command?: string;
	readonly label?: string;
	readonly representation?: string;
	readonly defaultButton?: boolean;
	readonly submenu?: boolean;
	readonly afterOwnButtons?: boolean;
	readonly onForm?: boolean;
}

/** Каталог стандартных команд формы и таблиц для превью и дерева команд. */
export interface StandardCommandsDto {
	readonly labels?: Record<string, string>;
	readonly tableLabels?: Record<string, string>;
	readonly atRight?: string[];
	readonly autoCommandBar?: Record<string, StandardCommandDto[]>;
	readonly tableCommandBar?: Record<string, StandardCommandDto[]>;
}

function buildNativeStandardCommandsDto(): StandardCommandsDto {
	const catalog = getStandardCommandsCatalog();
	const cloneCommandSets = (
		source: Readonly<Record<string, readonly StandardCommandDto[]>>
	): Record<string, StandardCommandDto[]> => {
		const target: Record<string, StandardCommandDto[]> = {};
		for (const [key, list] of Object.entries(source)) {
			target[key] = list.map((entry) => ({ ...entry }));
		}
		return target;
	};
	return {
		labels: { ...catalog.labels },
		tableLabels: { ...catalog.tableLabels },
		atRight: [...catalog.atRight],
		autoCommandBar: cloneCommandSets(catalog.autoCommandBar),
		tableCommandBar: cloneCommandSets(catalog.tableCommandBar),
	};
}

const STD_PICTURES: readonly string[] = [
	'StdPicture.Refresh',
	'StdPicture.AddListItem',
	'StdPicture.CreateListItem',
	'StdPicture.CreateFolder',
	'StdPicture.Change',
	'StdPicture.Delete',
	'StdPicture.CloneListItem',
	'StdPicture.SetListItemDeletionMark',
	'StdPicture.Find',
	'StdPicture.CancelSearch',
	'StdPicture.FindNext',
	'StdPicture.FindPrevious',
	'StdPicture.FindInList',
	'StdPicture.FilterAndSort',
	'StdPicture.ClearFilter',
	'StdPicture.Write',
	'StdPicture.WriteAndClose',
	'StdPicture.Post',
	'StdPicture.UndoPosting',
	'StdPicture.Print',
	'StdPicture.PrintImmediately',
	'StdPicture.Preview',
	'StdPicture.FormHelp',
	'StdPicture.CustomizeForm',
	'StdPicture.CustomizeList',
	'StdPicture.ChooseValue',
	'StdPicture.ChooseFromList',
	'StdPicture.CheckAll',
	'StdPicture.UncheckAll',
	'StdPicture.MoveItem',
	'StdPicture.LevelUp',
	'StdPicture.LevelDown',
	'StdPicture.MoveUp',
	'StdPicture.MoveDown',
	'StdPicture.OutputList',
	'StdPicture.SortListAsc',
	'StdPicture.SortListDesc',
	'StdPicture.SaveReportSettings',
	'StdPicture.LoadReportSettings',
	'StdPicture.ReportSettings',
	'StdPicture.GenerateReport',
	'StdPicture.DataCompositionStandardSettings',
	'StdPicture.SetDateInterval',
	'StdPicture.DataHistory',
	'StdPicture.ShowData',
	'StdPicture.ShowInList',
	'StdPicture.ActiveUsers',
	'StdPicture.Today',
	'StdPicture.Calendar',
	'StdPicture.ZoomIn',
	'StdPicture.ZoomOut',
	'StdPicture.Properties',
	'StdPicture.Message',
	'StdPicture.GoBack',
	'StdPicture.GoForward',
	'StdPicture.GoToBegin',
	'StdPicture.GoToEnd',
	'StdPicture.GoToPage',
	'StdPicture.NewWindow',
	'StdPicture.Reread',
	'StdPicture.SaveValues',
	'StdPicture.RestoreValues',
	'StdPicture.Close',
	'StdPicture.Picture',
	'StdPicture.Chart',
	'StdPicture.ExpandAll',
	'StdPicture.CollapseAll',
	'StdPicture.ActivateTask',
	'StdPicture.SwitchActivity',
	'StdPicture.OpenFromMainServer',
	'StdPicture.OpenFromStandaloneServer',
	'StdPicture.ReadChanges',
	'StdPicture.WriteChanges',
	'StdPicture.EndEdit',
	'StdPicture.FixTable',
	'StdPicture.FormattedString',
	'StdPicture.Char',
	'StdPicture.CopyToClipboard',
	'StdPicture.CutToClipboard',
	'StdPicture.PasteFromClipboard',
	'StdPicture.Undo',
	'StdPicture.Redo',
	'StdPicture.SelectAll',
	'StdPicture.DataSearch',
	'StdPicture.AdvancedSearch',
	'StdPicture.ShowMultipleSelection',
	'StdPicture.GetURL',
	'StdPicture.Hyperlink',
	'StdPicture.UserDefinedSettings',
	'StdPicture.SpreadsheetReadOnly',
	'StdPicture.SpreadsheetShowGrid',
	'StdPicture.SpreadsheetShowGroups',
	'StdPicture.SpreadsheetShowHeaders',
	'StdPicture.SpreadsheetShowComments',
	'StdPicture.DataCompositionDataParameters',
	'StdPicture.DataCompositionUserFields',
	'StdPicture.DataCompositionGroupFields',
	'StdPicture.DataCompositionSelection',
	'StdPicture.DataCompositionFilter',
	'StdPicture.DataCompositionOrder',
	'StdPicture.DataCompositionConditionalAppearance',
	'StdPicture.DataCompositionOutputParameters',
];

async function listEdtCommonPictures(edtSrcRoot: string | undefined): Promise<EdtNamedMetaEntry[]> {
	if (!edtSrcRoot) {
		return [];
	}
	const dirPath = path.join(edtSrcRoot, 'CommonPictures');
	let names: string[] = [];
	try {
		const dirents = await fs.readdir(dirPath, { withFileTypes: true });
		names = dirents
			.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
			.map((d) => d.name)
			.sort((a, b) => a.localeCompare(b, 'ru'));
	} catch {
		return [];
	}
	return Promise.all(
		names.map(async (name) => {
			let synonym = name;
			try {
				const xml = await fs.readFile(path.join(dirPath, name, `${name}.mdo`), 'utf8');
				synonym = /<synonym>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?<\/synonym>/.exec(xml)?.[1]?.trim() || name;
			} catch {
				// оставляем имя
			}
			return { name, synonym, fullName: `CommonPicture.${name}` };
		})
	);
}

function findEnclosingTableName(
	items: readonly FormItemDto[],
	targetItemName: string,
	enclosingTable?: string
): string | undefined {
	for (const item of items) {
		if (item.name === targetItemName) {
			return enclosingTable;
		}
		const nextTable = item.type === 'Table' && item.name ? item.name : enclosingTable;
		const found = findEnclosingTableName(item.items ?? [], targetItemName, nextTable);
		if (found !== undefined) {
			return found;
		}
	}
	return undefined;
}

function detectIsCfeForm(formXml: string, item?: FormItemDto, isExtensionForm?: boolean): boolean {
	if (isExtensionForm || isAdopted(item?.objectBelonging)) {
		return true;
	}
	return /\bobjectBelonging="Adopted"/i.test(formXml) || /<baseForm\b/i.test(formXml);
}

const MAX_FORM_HISTORY_STEPS = 50;
const MAX_ERROR_BANNER_CHARS = 400;

/**
 * Открывает вкладку просмотра и редактирования управляемой формы 1C:EDT (`Form.form`).
 * Обмен данными с Webview выполняется строго через CSP-совместимый канал `ready` -> `init`.
 */
export async function openFormViewer(
	context: vscode.ExtensionContext,
	params: OpenFormViewerParams
): Promise<void> {
	if (revealOpenPanel('form', params.formXmlFsPath)) {
		return;
	}
	if (!beginOpenPanel('form', params.formXmlFsPath)) {
		return;
	}
	const isEdtForm =
		params.formXmlFsPath.toLowerCase().endsWith('.form') || formatOfFile(params.formXmlFsPath) === 'edt';
	if (!isEdtForm) {
		void vscode.window.showWarningMessage(
			'100% 1C:EDT-first: редактор управляемых форм поддерживает только формат 1C:EDT (Form.form).'
		);
		endOpenPanel('form', params.formXmlFsPath);
		return;
	}

	formLog.info(`форма: открываем ${params.formXmlFsPath}`);
	const parseStartedAt = performance.now();
	let content: FormContentDto;
	let lastFormXml = '';
	const dictionary = getFormItemPropertyDictionary();
	try {
		const initialRead = await readFormContentWithXml(params.formXmlFsPath);
		content = initialRead.content;
		lastFormXml = initialRead.formXml;
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		formLog.error(`форма: не прочитана ${params.formXmlFsPath}: ${reason}`);
		void vscode.window.showErrorMessage(`Не удалось прочитать форму. ${reason}`.slice(0, MAX_ERROR_BANNER_CHARS));
		endOpenPanel('form', params.formXmlFsPath);
		return;
	}
	const parseDurationMs = performance.now() - parseStartedAt;
	let currentUiTheme = readAgyUiThemeConfig();
	const engineMeta = buildAgyEngineBadgeMeta({
		engine: 'native-edt',
		parseMs: parseDurationMs,
		label: 'Native EDT',
		details: [
			'Формат: 1C:EDT Form.form',
			`Элементов верхнего уровня: ${(content.items ?? []).length}`,
			`Реквизитов: ${(content.attributes ?? []).length}, команд: ${(content.commands ?? []).length}`,
		],
	});

	const titles = await loadTitles(params, content);

	const assetsDir = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel('1cFormViewer', params.title, vscode.ViewColumn.Active, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [assetsDir],
	});
	trackOpenPanel('form', params.formXmlFsPath, panel);
	endOpenPanel('form', params.formXmlFsPath);

	let isPanelDisposed = false;
	let isWebviewReady = false;
	const pendingWebviewMessages: unknown[] = [];

	const postToFormWebview = (payload: unknown): void => {
		if (isPanelDisposed) {
			return;
		}
		if (!isWebviewReady) {
			pendingWebviewMessages.push(payload);
			return;
		}
		void panel.webview.postMessage(payload);
	};

	let readonlyReason: string | undefined;
	try {
		const support = await readEdtObjectSupport(params.formXmlFsPath);
		readonlyReason = support.editable === false ? support.reason : undefined;
	} catch {
		readonlyReason = undefined;
	}
	const edtSrcRoot = await detectEdtSrcRoot(params.formXmlFsPath);
	const baseOwnerAttributeTree = { ...titles.ownerAttributeTree };
	const mdoRefChildrenCache = new Map<string, EdtRefAttributeNode[]>();
	const undoStack: string[] = [];
	const redoStack: string[] = [];
	let latestViewModel: FormViewerViewModel = {
		title: params.title,
		formTitle: content.title ?? '',
		content,
		layoutDefaults: layoutDefaults(dictionary),
		dataPathTitles: titles.dataPaths,
		dataPathTypes: titles.types,
		ownerAttributeTree: titles.ownerAttributeTree,
		commandTitles: titles.commands,
		commandsAtRight: titles.commandsAtRight,
		autoCommandBar: titles.autoCommandBar,
		allStandardCommands: titles.allStandardCommands,
		tableCommandBar: titles.tableCommandBar,
		tableKinds: titles.tableKinds,
		autoCommandBarKnown: titles.autoCommandBarKnown,
		canEditAttributes: isEdtForm && readonlyReason === undefined,
		typeCatalog: undefined,
		globalCommands: undefined,
		formEventsSpec: allowedEventsForItemType('Form'),
		itemTypeCatalog: FORM_ITEM_TYPE_CATALOG,
		canUndo: false,
		canRedo: false,
		qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
		qbOpenMode: getQueryBuilderOpenMode(),
		caComparisonTypes: DATA_COMPOSITION_COMPARISON_TYPES,
		uiTheme: currentUiTheme,
		engineMeta,
		readonlyReason,
	};

	const writeFormXmlWithUndo = async (nextXml: string, prevXml?: string): Promise<boolean> => {
		const currentXml = prevXml ?? (lastFormXml || (await fs.readFile(params.formXmlFsPath, 'utf8')));
		if (nextXml === currentXml) {
			return false;
		}
		undoStack.push(currentXml);
		if (undoStack.length > MAX_FORM_HISTORY_STEPS) {
			undoStack.shift();
		}
		redoStack.length = 0;
		await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
		lastFormXml = nextXml;
		return true;
	};
	const pushUpdatedContent = async (selectItemName?: string): Promise<void> => {
		const refTree = isEdtForm ? await buildReferenceAttributesForEdt(edtSrcRoot, content.attributes ?? []) : {};
		const mergedOwnerTree = { ...refTree, ...baseOwnerAttributeTree };
		const mainAttr = content.attributes?.find((attribute) => attribute.main);
		const main = mainAttr?.name ?? '';
		const formAttributes = content.attributes ?? [];
		const nextDataPaths = dataPathTitles(titles.structure ?? {}, main, formAttributes);
		const nextTypes = dataPathTypes(titles.structure ?? {}, main, formAttributes);
		const nextCommandTitles = commandTitles(
			titles.structure ?? {},
			content.commands ?? [],
			titles.standardCommands.labels ?? {},
			titles.standardCommands.tableLabels ?? {}
		);
		const nextAutoCommandBar = autoCommandBarButtons(content, titles.standardCommands, titles.ownerHasHelp);
		const nextAllStandardCommands = allStandardCommandButtons(content, titles.standardCommands, titles.ownerHasHelp);
		const nextTableKinds = tableDataKinds(titles.structure ?? {}, main, formAttributes);
		latestViewModel = {
			...latestViewModel,
			formTitle: content.title ?? '',
			content,
			ownerAttributeTree: mergedOwnerTree,
			dataPathTitles: nextDataPaths,
			dataPathTypes: nextTypes,
			commandTitles: nextCommandTitles,
			autoCommandBar: nextAutoCommandBar,
			allStandardCommands: nextAllStandardCommands,
			tableKinds: nextTableKinds,
			canUndo: undoStack.length > 0,
			canRedo: redoStack.length > 0,
		};
		postToFormWebview({
			type: 'content',
			content,
			ownerAttributeTree: mergedOwnerTree,
			dataPathTitles: nextDataPaths,
			dataPathTypes: nextTypes,
			commandTitles: nextCommandTitles,
			autoCommandBar: nextAutoCommandBar,
			allStandardCommands: nextAllStandardCommands,
			tableKinds: nextTableKinds,
			itemTypeCatalog: FORM_ITEM_TYPE_CATALOG,
			canUndo: undoStack.length > 0,
			canRedo: redoStack.length > 0,
			...(selectItemName ? { selectItemName } : {}),
		});
	};
	const refTypes: MetadataRefTypeDictionary = {};
	let typeCatalog: EdtFormTypeCatalog | undefined;
	let typeCatalogLoaded = false;
	let typeCatalogInflight: Promise<EdtFormTypeCatalog | undefined> | undefined;
	let globalCommands: EdtGlobalCommandsCatalog | undefined;
	let globalCommandsLoaded = false;
	let globalCommandsInflight: Promise<EdtGlobalCommandsCatalog | undefined> | undefined;
	let ciAvailableRequested = false;

	const resolveWorkspaceIndex = async (): Promise<WorkspaceMetadataIndex | undefined> => {
		const workspaceRoot = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(params.formXmlFsPath))?.uri.fsPath;
		const edtProjectRoot = edtSrcRoot ? path.dirname(edtSrcRoot) : undefined;
		const candidates = [workspaceRoot, edtProjectRoot].filter((v): v is string => Boolean(v));
		for (const candidate of candidates) {
			const existing = WorkspaceMetadataIndexHost.tryGet(candidate);
			if (existing) {
				return existing;
			}
		}
		const targetRoot = workspaceRoot ?? edtProjectRoot;
		if (!targetRoot) {
			return undefined;
		}
		try {
			return await WorkspaceMetadataIndexHost.getOrCreate(context, targetRoot);
		} catch {
			return undefined;
		}
	};

	const ensureTypeCatalogLoaded = async (): Promise<EdtFormTypeCatalog | undefined> => {
		if (typeCatalogLoaded) {
			return typeCatalog;
		}
		if (typeCatalogInflight) {
			return typeCatalogInflight;
		}
		typeCatalogInflight = (async () => {
			if (!isEdtForm) {
				typeCatalogLoaded = true;
				return undefined;
			}
			let catalogSnapshot: CompactCatalogSnapshot | undefined;
			try {
				const idx = await resolveWorkspaceIndex();
				if (idx) {
					catalogSnapshot = await idx.getCatalogSnapshot();
				}
			} catch {
				catalogSnapshot = undefined;
			}
			const loaded = await buildEdtFormTypeCatalog(
				edtSrcRoot,
				refTypes,
				catalogSnapshot ? { catalogSnapshot } : undefined
			);
			typeCatalog = loaded;
			typeCatalogLoaded = true;
			return loaded;
		})();
		try {
			return await typeCatalogInflight;
		} finally {
			typeCatalogInflight = undefined;
		}
	};

	const ensureGlobalCommandsLoaded = async (): Promise<EdtGlobalCommandsCatalog | undefined> => {
		if (globalCommandsLoaded) {
			return globalCommands;
		}
		if (globalCommandsInflight) {
			return globalCommandsInflight;
		}
		globalCommandsInflight = (async () => {
			if (!edtSrcRoot) {
				globalCommandsLoaded = true;
				return undefined;
			}
			let commandsSnapshot = WorkspaceMetadataIndexHost.tryGetCommandsSnapshot(edtSrcRoot);
			if (!commandsSnapshot) {
				try {
					const idx = await resolveWorkspaceIndex();
					if (idx) {
						const snap = await idx.getCatalogSnapshot();
						const targetKey = path.resolve(edtSrcRoot).toLowerCase();
						const src = snap.sources.find(
							(s) =>
								s.metadataRootRelativePath &&
								path.resolve(snap.projectRoot, s.metadataRootRelativePath).toLowerCase() === targetKey
						);
						commandsSnapshot = await idx.getCommandsIndex(src?.id ?? 'main');
					}
				} catch {
					commandsSnapshot = undefined;
				}
			}
			const mainAttrTypes = content.attributes?.find((a) => a.main)?.type?.types ?? [];
			const itemFieldTypes = Object.values(titles.types).flat();
			const loaded = await loadEdtGlobalCommandsCatalog(
				edtSrcRoot,
				mainAttrTypes,
				itemFieldTypes,
				commandsSnapshot ? { commandsSnapshot } : undefined
			);
			globalCommands = loaded;
			globalCommandsLoaded = true;
			return loaded;
		})();
		try {
			return await globalCommandsInflight;
		} finally {
			globalCommandsInflight = undefined;
		}
	};

	const parseCommandInterfaceForForm = async (
		formXml: string,
		attributes: readonly FormAttributeDto[] | undefined,
		includeAvailableCommands: boolean,
		explicitCommandsSnapshot?: CommandsIndexSnapshot
	): Promise<CommandInterfaceDto | undefined> => {
		const commandsSnapshot =
			explicitCommandsSnapshot ??
			(edtSrcRoot ? WorkspaceMetadataIndexHost.tryGetCommandsSnapshot(edtSrcRoot) : undefined);
		return parseCommandInterface(formXml, {
			edtSrcRoot,
			mdoPath: formOwnerFileOf(params.formXmlFsPath),
			includeAvailableCommands,
			commandsSnapshot,
			attributes: (attributes ?? []).map((a) => {
				const attrTypes = a.type?.types ?? [];
				return {
					name: a.name ?? '',
					type: { types: attrTypes },
					main: a.main,
				};
			}),
		});
	};

	const enrichContentFromEdt = async (base: FormContentDto, existingFormXml?: string): Promise<FormContentDto> => {
		if (!isEdtForm) {
			return base;
		}
		try {
			const formXml = existingFormXml ?? (await fs.readFile(params.formXmlFsPath, 'utf8'));
			lastFormXml = formXml;
			const edtCommands = readEdtFormCommands(formXml);
			const edtParams = readEdtFormParameters(formXml);

			// 3C: Обнаружение CFE-заимствования и дифф с базовой формой
			let extInfo: CfeExtensionDetectionResult | undefined;
			let cfeDiff: CfeFormDiffDto | undefined;
			try {
				let shouldCheckCfe = detectIsCfeForm(formXml, undefined, base.isExtensionForm);
				if (!shouldCheckCfe && !base.baseFormPath) {
					shouldCheckCfe = await fs
						.access(path.join(path.dirname(params.formXmlFsPath), 'BaseForm', 'Form.form'))
						.then(() => true)
						.catch(() => false);
				}
				if (shouldCheckCfe) {
					const workspaceRoots = (vscode.workspace.workspaceFolders ?? []).map((wf) => wf.uri.fsPath);
					extInfo = await detectCfeExtensionForm(params.formXmlFsPath, { formXml, workspaceRoots });
					if (extInfo.isExtensionForm) {
						let baseFormXml: string | undefined;
						if (extInfo.baseFormPath) {
							try {
								baseFormXml = await fs.readFile(extInfo.baseFormPath, 'utf8');
							} catch {
								baseFormXml = undefined;
							}
						}
						cfeDiff = computeCfeFormDiff(formXml, baseFormXml, {
							isExtensionForm: true,
							baseFormPath: extInfo.baseFormPath,
						});
					}
				}
			} catch {
				extInfo = undefined;
				cfeDiff = undefined;
			}

			// 3A: Условное оформление формы
			let conditionalAppearance = base.conditionalAppearance;
			if (!conditionalAppearance) {
				try {
					const caRes = await readFormConditionalAppearance(params.formXmlFsPath, formXml);
					if (caRes.exists || caRes.document.items.length > 0) {
						conditionalAppearance = caRes.document;
					}
				} catch {
					// игнорируем
				}
			}

			// 3A: Настройки динамических списков (ListSettings.dcss + inline <listSettings>)
			const dynamicListSettings: Record<string, DynamicListSettingsDto> = {
				...(base.dynamicListSettings ?? {}),
			};
			for (const attr of base.attributes ?? []) {
				if (!attr.name) {
					continue;
				}
				const normTypes = (attr.type?.types ?? []).map(normalizeEdtTypeName);
				if (normTypes.length === 1 && normTypes[0] === 'DynamicList' && !dynamicListSettings[attr.name]) {
					try {
						const dlRes = await readDynamicListSettings(params.formXmlFsPath, attr.name, formXml);
						if (dlRes.exists || dlRes.settings.filter || dlRes.settings.order || dlRes.settings.items.length > 0 || dlRes.settings.conditionalAppearance) {
							dynamicListSettings[attr.name] = dlRes.settings;
						}
					} catch {
						// игнорируем
					}
				}
			}

			// 3B: Командный интерфейс (<commandInterface>)
			let commandInterface = base.commandInterface;
			if (!commandInterface) {
				try {
					commandInterface = await parseCommandInterfaceForForm(formXml, base.attributes, ciAvailableRequested);
				} catch {
					commandInterface = undefined;
				}
			}

			const baseCmdByName = new Map((base.commands ?? []).map((c) => [c.name, c]));
			const mergedCommands =
				edtCommands.length > 0
					? edtCommands.map((c) => {
							const diffCmd = cfeDiff?.commands[c.name];
							return {
								...baseCmdByName.get(c.name),
								name: c.name,
								title: c.title || baseCmdByName.get(c.name)?.title,
								action: c.action || baseCmdByName.get(c.name)?.action,
								callType: diffCmd?.callType ?? baseCmdByName.get(c.name)?.callType,
								id: c.id,
								toolTip: c.toolTip,
								use: c.use,
								shortcut: c.shortcut,
								picture: c.picture,
								representation: c.representation,
								modifiesStoredData: c.modifiesStoredData,
								currentRowUse: c.currentRowUse,
								selectedRowsUse: c.selectedRowsUse,
								comment: c.comment,
								...(diffCmd ? { cfeState: diffCmd.cfeState } : {}),
							};
						})
					: (base.commands ?? []).map((c) => {
							const diffCmd = c.name ? cfeDiff?.commands[c.name] : undefined;
							return diffCmd ? { ...c, cfeState: diffCmd.cfeState, ...(diffCmd.callType ? { callType: diffCmd.callType } : {}) } : c;
						});
			const mergedParams =
				edtParams.length > 0
					? edtParams.map((p) => ({
							name: p.name,
							type: { types: p.valueType.types },
							key: p.keyParameter,
							comment: p.comment,
							...(cfeDiff?.parameters[p.name] ? { cfeState: cfeDiff.parameters[p.name].cfeState } : {}),
						}))
					: (base.parameters ?? []).map((p) => {
							const diffParam = p.name ? cfeDiff?.parameters[p.name] : undefined;
							return diffParam ? { ...p, cfeState: diffParam.cfeState } : p;
						});
			const mergedAttributes = (base.attributes ?? []).map((attr) => {
				const diffAttr = attr.name ? cfeDiff?.attributes[attr.name] : undefined;
				if (!attr.name) {
					return attr;
				}
				const normTypes = (attr.type?.types ?? []).map(normalizeEdtTypeName);
				const isDyn = normTypes.length === 1 && normTypes[0] === 'DynamicList';
				const isVl = normTypes.length === 1 && normTypes[0] === 'ValueList';
				if (!isDyn && !isVl) {
					return diffAttr ? { ...attr, cfeState: diffAttr.cfeState } : attr;
				}
				const det = readEdtFormAttributeDetails(formXml, attr.name);
				if (isDyn) {
					const dyn = det?.dynamicList;
					const warnings = validateDynamicListConfig(dyn);
					return {
						...attr,
						mainTable: dyn?.mainTable || attr.mainTable || '',
						customQuery: Boolean(dyn?.customQuery),
						queryText: dyn?.queryText || '',
						warnings,
						...(diffAttr ? { cfeState: diffAttr.cfeState } : {}),
					};
				}
				return {
					...attr,
					valueListItemTypes: det?.valueList?.itemValueType.types ?? [],
					...(diffAttr ? { cfeState: diffAttr.cfeState } : {}),
				};
			});
			const eventCallTypeByKey = new Map<string, string>();
			for (const entry of cfeDiff?.eventEntries ?? []) {
				if (entry.targetName && entry.name && entry.callType) {
					eventCallTypeByKey.set(`${entry.targetName}::${entry.name}::${entry.handler ?? ''}`, entry.callType);
				}
			}
			const allItemProps = readAllEdtFormItemOwnProperties(formXml);
			const enrichItemFromXml = (item: FormItemDto): FormItemDto => {
				const edtProps =
					(item.name ? allItemProps.byName.get(item.name) : undefined) ??
					(item.id ? allItemProps.byId.get(item.id) : undefined) ??
					{};
				const mergedProps = { ...(item.properties ?? {}), ...edtProps };
				const resolvedName = edtProps.name || item.name;
				const diffItem =
					(resolvedName ? cfeDiff?.items[resolvedName] : undefined) ??
					(item.id ? cfeDiff?.itemsById[item.id] : undefined);
				const enrichedEvents = item.events?.map((ev) => {
					const ct = ev.callType ?? (resolvedName && ev.name ? eventCallTypeByKey.get(`${resolvedName}::${ev.name}::${ev.handler ?? ''}`) : undefined);
					return ct ? { ...ev, callType: ct } : ev;
				});
				const nextChildren = item.items?.map(enrichItemFromXml);
				return {
					...item,
					name: resolvedName,
					title: edtProps.Title !== undefined ? edtProps.Title : item.title,
					dataPath: edtProps.DataPath !== undefined ? edtProps.DataPath : item.dataPath,
					properties: mergedProps,
					...(enrichedEvents ? { events: enrichedEvents } : {}),
					...(diffItem ? {
						cfeState: diffItem.cfeState,
						...(diffItem.changedProperties ? { userChangedProperties: [...diffItem.changedProperties] } : {}),
						...(diffItem.baseProperties ? { baseProperties: diffItem.baseProperties } : {}),
					} : {}),
					...(nextChildren ? { items: nextChildren } : {}),
				};
			};
			const enrichedRootEvents = base.events?.map((ev) => {
				const ct = ev.callType ?? (ev.name ? eventCallTypeByKey.get(`Form::${ev.name}::${ev.handler ?? ''}`) : undefined);
				return ct ? { ...ev, callType: ct } : ev;
			});
			const enrichedBase = normalizeFormContent({
				...base,
				...(enrichedRootEvents ? { events: enrichedRootEvents } : {}),
				items: base.items?.map(enrichItemFromXml),
			});
			return {
				...enrichedBase,
				attributes: mergedAttributes,
				commands: mergedCommands,
				parameters: mergedParams,
				...(conditionalAppearance ? { conditionalAppearance } : {}),
				...(Object.keys(dynamicListSettings).length > 0 ? { dynamicListSettings } : {}),
				...(commandInterface ? { commandInterface } : {}),
				...(extInfo?.isExtensionForm ? { isExtensionForm: true, extensionInfo: extInfo } : {}),
				...(cfeDiff ? { cfeDiff } : {}),
			};
		} catch {
			return base;
		}
	};
	const reloadContentFromXml = async (xmlText: string): Promise<FormContentDto> => {
		lastFormXml = xmlText;
		const parsed = await parseFormContentFromXml(params.formXmlFsPath, xmlText);
		return enrichContentFromEdt(parsed, xmlText);
	};
	const reloadContentFromDisk = async (): Promise<FormContentDto> => {
		const { content: parsed, formXml } = await readFormContentWithXml(params.formXmlFsPath);
		lastFormXml = formXml;
		return enrichContentFromEdt(parsed, formXml);
	};
	const reloadFromLastFormXml = async (): Promise<FormContentDto> =>
		lastFormXml ? reloadContentFromXml(lastFormXml) : reloadContentFromDisk();
	content = await enrichContentFromEdt(content, lastFormXml);
	if (isEdtForm) {
		const initialRefTree = await buildReferenceAttributesForEdt(edtSrcRoot, content.attributes ?? []);
		Object.assign(titles.ownerAttributeTree, initialRefTree, baseOwnerAttributeTree);
	}
	latestViewModel = {
		...latestViewModel,
		formTitle: content.title ?? '',
		content,
		ownerAttributeTree: titles.ownerAttributeTree,
		commandTitles: commandTitles(
			titles.structure ?? {},
			content.commands ?? [],
			titles.standardCommands.labels ?? {},
			titles.standardCommands.tableLabels ?? {}
		),
		autoCommandBar: autoCommandBarButtons(content, titles.standardCommands, titles.ownerHasHelp),
		allStandardCommands: allStandardCommandButtons(content, titles.standardCommands, titles.ownerHasHelp),
		autoCommandBarKnown: knowsAutoCommandBar(content, titles.standardCommands),
	};

	let moduleHandlers = await readModuleHandlers(params.moduleFsPath);
	let activeApply: PropertyApplyHandler | undefined;
	let activePreview: PropertyPreviewHandler | undefined;
	let activeEventAction: PropertyEventActionHandler | undefined;
	let activeTypePicker: PropertyTypePickerHandler | undefined;
	let commonPicturesCache: EdtNamedMetaEntry[] | undefined;

	const getCommonPictures = async (): Promise<EdtNamedMetaEntry[]> => {
		if (!commonPicturesCache) {
			commonPicturesCache = isEdtForm ? await listEdtCommonPictures(edtSrcRoot) : [];
		}
		return commonPicturesCache;
	};

	const saveFormModuleIfDirty = async (): Promise<void> => {
		const targetLower = params.moduleFsPath.toLowerCase();
		const doc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath.toLowerCase() === targetLower);
		if (doc && doc.isDirty) {
			await doc.save();
		}
	};

	interface PendingHandlerRequest {
		readonly handlerName: string;
		readonly eventName: string;
		readonly params: readonly string[];
		readonly targetRegion: BslRegionKey;
		readonly bindKind: 'itemEvent' | 'formEvent' | 'command' | 'none';
		readonly itemId?: string;
		readonly itemName?: string;
		readonly itemType?: string;
		readonly tableName?: string;
		readonly commandName?: string;
		readonly specs?: FormItemPropertySpecDto[];
		readonly isCommand?: boolean;
	}
	const pendingHandlerRequests = new Map<string, PendingHandlerRequest>();

	let lastPaletteIsFormRoot = false;
	const pushPalette = (
		state: PropertyPaletteState,
		onApply?: PropertyApplyHandler,
		onPreview?: PropertyPreviewHandler,
		onEventAction?: PropertyEventActionHandler,
		onTypePicker?: PropertyTypePickerHandler
	): void => {
		lastPaletteIsFormRoot = Boolean(state.groups?.some((g) => g.rows?.some((r) => r.key === 'conditionalAppearance')));
		activeApply = onApply;
		activePreview = onPreview;
		activeEventAction = onEventAction;
		activeTypePicker = onTypePicker;
		postToFormWebview({
			type: 'paletteState',
			state,
			editable: onApply !== undefined,
		});
	};

	const clearPalette = (): void => {
		lastPaletteIsFormRoot = false;
		activeApply = undefined;
		activePreview = undefined;
		activeEventAction = undefined;
		activeTypePicker = undefined;
		postToFormWebview({ type: 'paletteState', state: undefined, editable: false });
	};

	const buildCommandPickerPayload = (key: string, currentValue: string) => {
		const stdCatalog = getStandardCommandsCatalog();
		const formCommands = (content.commands ?? []).map((c) => ({
			name: c.name ?? '',
			title: c.title || c.name || '',
			commandRef: c.name ? `Form.Command.${c.name}` : '',
			action: c.action ?? '',
			picture: c.picture ?? '',
			toolTip: c.toolTip ?? '',
		}));
		const tableOwners: { name: string; isDynamicList: boolean }[] = [];
		const collectTables = (nodes: readonly FormItemDto[]): void => {
			for (const node of nodes) {
				if (node.type === 'Table' && node.name) {
					tableOwners.push({ name: node.name, isDynamicList: isTableBoundToDynamicList(node) });
				}
				if (node.items?.length) {
					collectTables(node.items);
				}
			}
		};
		collectTables(content.items ?? []);
		const standardCommands = [
			...stdCatalog.form.map((c) => ({ ...c, ownerLabel: 'Форма' })),
			...tableOwners.flatMap((tbl) =>
				buildItemStandardCommands(tbl.name, 'Table', tbl.isDynamicList).map((c) => ({
					...c,
					ownerName: tbl.name,
					ownerLabel: tbl.name,
				}))
			),
			...stdCatalog.commandBar.map((c) => ({ ...c, ownerLabel: 'Командная панель' })),
		];
		const globalFlat = [
			...(globalCommands?.independentSubsystems ?? []).flatMap((sub) =>
				sub.commands.map((gc) => ({ ...gc, category: sub.title }))
			),
			...(globalCommands?.parameterizedObject ?? []).map((gc) => ({ ...gc, category: 'Параметризуемые (Объект)' })),
			...(globalCommands?.parameterizedItems ?? []).map((gc) => ({ ...gc, category: 'Параметризуемые (Элементы)' })),
		];
		return {
			type: 'commandPickerData',
			key,
			currentValue,
			formCommands,
			standardCommands,
			globalCommands: globalFlat,
		};
	};

	const buildPicturePickerPayload = async (key: string, currentValue: string) => ({
		type: 'picturePickerData',
		key,
		currentValue,
		stdPictures: [...STD_PICTURES],
		commonPictures: await getCommonPictures(),
	});

	let mainTableCatalogCache: EdtMainTableGroup[] | undefined;
	const getMainTableCatalog = async (): Promise<EdtMainTableGroup[]> => {
		if (!mainTableCatalogCache) {
			mainTableCatalogCache = isEdtForm ? await listEdtMainTableCatalog(edtSrcRoot) : [];
		}
		return mainTableCatalogCache;
	};

	const isTableBoundToDynamicList = (item: FormItemDto): boolean => {
		if (item.type !== 'Table') {
			return false;
		}
		const dp = (item.dataPath || item.properties?.DataPath || '').trim();
		if (!dp || dp.includes('.')) {
			return false;
		}
		const targetAttr = content.attributes?.find((a) => a.name === dp);
		return Boolean(targetAttr?.type?.types?.some((t) => normalizeEdtTypeName(t) === 'DynamicList'));
	};

	const buildCommandPaletteGroups = (
		targetName: string,
		details: ReturnType<typeof readEdtFormCommands>[number] | undefined,
		fallback: FormCommandDto | undefined,
		handlerOptions: { value: string; label: string }[],
		canEditCmd: boolean
	): PropertyGroup[] => {
		const foText = details?.functionalOptions ?? '';
		const picText = details?.picture ?? fallback?.picture ?? '';
		const shortcutText = details?.shortcut ?? fallback?.shortcut ?? '';
		return [
			{
				title: 'Основные',
				rows: [
					{ key: 'name', label: 'Имя', kind: 'text', value: details?.name || fallback?.name || targetName, readonly: !canEditCmd },
					{ key: 'title', label: 'Заголовок', kind: 'text', value: details?.title || fallback?.title || '', readonly: !canEditCmd },
					{ key: 'id', label: 'Идентификатор', kind: 'text', value: String(details?.id ?? fallback?.id ?? ''), readonly: true },
					{ key: 'toolTip', label: 'Подсказка', kind: 'text', value: details?.toolTip || fallback?.toolTip || '', readonly: !canEditCmd },
					{
						key: 'action',
						label: 'Действие',
						kind: 'event',
						value: details?.action ?? fallback?.action ?? '',
						readonly: !canEditCmd,
						hint: 'Процедура-обработчик команды (Команда) в модуле формы',
						options: handlerOptions,
					},
					...(content.isExtensionForm || fallback?.callType
						? [
								{
									key: 'callType',
									label: 'Тип вызова (CFE)',
									kind: 'select' as const,
									value: fallback?.callType ?? '',
									options: [
										{ value: '', label: '(не задан)' },
										{ value: 'Before', label: 'Перед (&Перед)' },
										{ value: 'After', label: 'После (&После)' },
										{ value: 'Override', label: 'Вместо (&Вместо)' },
										{ value: 'ChangeAndValidate', label: 'Изменение и контроль (&ИзменениеИКонтроль)' },
									],
									readonly: !canEditCmd,
									hint: 'Аннотация перехвата команды в расширении CFE (&Перед / &После / &Вместо / &ИзменениеИКонтроль)',
								},
							]
						: []),
				],
			},
			{
				title: 'Использование',
				rows: [
					{ key: 'use', label: 'Использование', kind: 'boolean', value: (details?.use ?? fallback?.use ?? 'true') !== 'false' ? 'true' : 'false', readonly: !canEditCmd },
					{
						key: 'actionPurpose',
						label: 'Назначение действия',
						kind: 'select',
						value: details?.actionPurpose ?? 'Perform',
						options: [
							{ value: 'Perform', label: 'Выполнить' },
							{ value: 'View', label: 'Открыть' },
						],
						readonly: !canEditCmd,
					},
					{
						key: 'shortcut',
						label: 'Сочетание клавиш',
						kind: 'shortcut',
						value: shortcutText,
						clearable: Boolean(shortcutText),
						readonly: !canEditCmd,
					},
					{ key: 'modifiesStoredData', label: 'Изменяет сохраняемые данные', kind: 'boolean', value: (details?.modifiesStoredData ?? fallback?.modifiesStoredData) ? 'true' : 'false', readonly: !canEditCmd },
					{
						key: 'currentRowUse',
						label: 'Использование текущей строки',
						kind: 'select',
						value: details?.currentRowUse ?? fallback?.currentRowUse ?? 'Auto',
						options: [
							{ value: 'Auto', label: 'Авто' },
							{ value: 'Use', label: 'Использовать' },
							{ value: 'DontUse', label: 'Не использовать' },
						],
						readonly: !canEditCmd,
					},
					{
						key: 'selectedRowsUse',
						label: 'Использование выделенных строк',
						kind: 'select',
						value: details?.selectedRowsUse ?? fallback?.selectedRowsUse ?? 'Auto',
						options: [
							{ value: 'Auto', label: 'Авто' },
							{ value: 'Use', label: 'Использовать' },
							{ value: 'DontUse', label: 'Не использовать' },
						],
						readonly: !canEditCmd,
					},
					{
						key: 'functionalOptions',
						label: 'Функциональные опции',
						kind: 'picker',
						value: foText,
						buttonLabel: '...',
						pickerAction: 'functionalOptions',
						clearable: Boolean(foText.trim()),
						readonly: !canEditCmd,
					},
					{ key: 'comment', label: 'Комментарий', kind: 'text', value: details?.comment ?? fallback?.comment ?? '', readonly: !canEditCmd },
				],
			},
			{
				title: 'Оформление',
				rows: [
					{
						key: 'representation',
						label: 'Отображение',
						kind: 'select',
						value: details?.representation ?? fallback?.representation ?? 'Auto',
						options: [
							{ value: 'Auto', label: 'Авто' },
							{ value: 'Picture', label: 'Картинка' },
							{ value: 'Text', label: 'Текст' },
							{ value: 'PictureAndText', label: 'Картинка и текст' },
						],
						readonly: !canEditCmd,
					},
					{
						key: 'picture',
						label: 'Картинка',
						kind: 'picture',
						value: picText,
						clearable: Boolean(picText.trim()),
						readonly: !canEditCmd,
					},
				],
			},
		];
	};

	const refreshPaletteAfterHandler = async (req: PendingHandlerRequest): Promise<PropertyPaletteState | undefined> => {
		let nextState: PropertyPaletteState | undefined;
		if (req.bindKind === 'formEvent') {
			nextState = await buildFormRootPalette();
		} else if (req.bindKind === 'command' && req.commandName) {
			const formXml = isEdtForm ? await fs.readFile(params.formXmlFsPath, 'utf8') : '';
			const details = formXml ? readEdtFormCommands(formXml).find((c) => c.name === req.commandName) : undefined;
			const fallback = content.commands?.find((c) => c.name === req.commandName);
			const handlerOptions = moduleHandlers.map((h) => ({ value: h, label: h }));
			const canEditCmd = Boolean(isEdtForm && readonlyReason === undefined);
			nextState = {
				title: details?.name || fallback?.name || req.commandName,
				subtitle: 'Команда формы',
				groups: buildCommandPaletteGroups(req.commandName, details, fallback, handlerOptions, canEditCmd),
			};
		} else if (req.bindKind === 'itemEvent') {
			const currentItem =
				(req.itemId ? findItemById(content.items ?? [], req.itemId) : undefined) ??
				(req.itemName ? findItemByName(content.items ?? [], req.itemName) : undefined);
			if (currentItem) {
				nextState = formItemProperties(currentItem, dictionary, {
					showAllEvents: true,
					moduleHandlers,
					isEdtForm,
					isDynamicListTable: isTableBoundToDynamicList(currentItem),
					isExtensionForm: content.isExtensionForm,
				});
			}
		}
		if (nextState) {
			postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
		}
		return nextState;
	};

	const executeCreateHandler = async (
		req: PendingHandlerRequest,
		executionMode: BslHandlerExecutionMode,
		cfeCallType: BslCfeCallType | undefined,
		openBeside: boolean
	): Promise<PropertyPaletteState | undefined> => {
		if (readonlyReason === undefined && isEdtForm) {
			const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
			let nextXml = formXml;
			if (req.bindKind === 'itemEvent' && req.itemName) {
				nextXml = upsertEdtFormItemEvent(formXml, req.itemName, req.eventName, req.handlerName);
			} else if (req.bindKind === 'formEvent') {
				nextXml = upsertEdtFormRootEvent(formXml, req.eventName, req.handlerName);
			} else if (req.bindKind === 'command' && req.commandName) {
				nextXml = updateEdtFormCommand(formXml, req.commandName, { action: req.handlerName });
			}
			if (nextXml !== formXml) {
				await writeFormXmlWithUndo(nextXml, formXml);
			}
		}

		let todoRange: { line: number; startColumn: number; endColumn: number } | undefined;
		if (await ensureBslModuleFile(params.moduleFsPath) !== 'binary') {
			const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
			const ins = insertBslHandlerInRegion(moduleText, {
				handlerName: req.handlerName,
				params: req.params,
				executionMode,
				targetRegion: req.targetRegion,
				cfeCallType,
				baseHandlerName: cfeCallType ? req.handlerName : undefined,
			});
			if (ins.created || ins.serverHelperCreated) {
				await fs.writeFile(params.moduleFsPath, ins.updated, 'utf8');
				moduleHandlers = await readModuleHandlers(params.moduleFsPath);
			}
			todoRange = {
				line: ins.todoLine,
				startColumn: ins.todoStartColumn,
				endColumn: ins.todoEndColumn,
			};
		}

		content = await reloadFromLastFormXml();
		await pushUpdatedContent();
		const updatedState = await refreshPaletteAfterHandler(req);
		const targetColumn = openBeside ? vscode.ViewColumn.Beside : panel.viewColumn;
		await openFormModuleAt(params.moduleFsPath, req.handlerName, targetColumn, todoRange);
		return updatedState;
	};

	const beginHandlerOpenOrCreate = async (
		req: PendingHandlerRequest
	): Promise<PropertyPaletteState | undefined> => {
		const modKind = await ensureBslModuleFile(params.moduleFsPath);
		if (modKind === 'binary') {
			void vscode.window.showInformationMessage(
				`Модуль формы защищён паролем и хранится двоичным: ${path.basename(params.moduleFsPath, '.bsl')}.bin`
			);
			return undefined;
		}
		const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
		const alreadyExists = findHandlerLine(moduleText, req.handlerName) >= 0;
		const spec = req.isCommand ? undefined : getEventSpec(req.eventName, req.itemType);
		const serverOnly =
			Boolean(spec?.server) || /AtServer$/i.test(req.eventName) || /НаСервере$/i.test(req.handlerName);

		if (alreadyExists) {
			if (readonlyReason === undefined && isEdtForm && req.bindKind !== 'none') {
				const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
				let nextXml = formXml;
				if (req.bindKind === 'itemEvent' && req.itemName) {
					nextXml = upsertEdtFormItemEvent(formXml, req.itemName, req.eventName, req.handlerName);
				} else if (req.bindKind === 'formEvent') {
					nextXml = upsertEdtFormRootEvent(formXml, req.eventName, req.handlerName);
				} else if (req.bindKind === 'command' && req.commandName) {
					nextXml = updateEdtFormCommand(formXml, req.commandName, { action: req.handlerName });
				}
				if (nextXml !== formXml) {
					await writeFormXmlWithUndo(nextXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
				}
			}
			const updatedState = await refreshPaletteAfterHandler(req);
			await openFormModuleAt(params.moduleFsPath, req.handlerName, vscode.ViewColumn.Beside);
			return updatedState;
		}

		if (serverOnly) {
			const serverMode: BslHandlerExecutionMode = /БезКонтекста$|NoContext$/i.test(req.handlerName)
				? 'atServerNoContext'
				: 'atServer';
			return executeCreateHandler(req, serverMode, undefined, true);
		}

		const formXml = isEdtForm ? await fs.readFile(params.formXmlFsPath, 'utf8') : '';
		const currentItem = req.itemName ? findItemByName(content.items ?? [], req.itemName) : undefined;
		const isCfe = detectIsCfeForm(formXml, currentItem, content?.isExtensionForm);
		const requestId = crypto.randomBytes(8).toString('hex');
		pendingHandlerRequests.set(requestId, req);
		postToFormWebview({
			type: 'promptCreateHandler',
			requestId,
			handlerName: req.handlerName,
			eventName: req.eventName,
			label: req.isCommand ? `Команда «${req.commandName || req.handlerName}»` : formEventLabel(req.eventName),
			serverOnly: false,
			isCfe,
			defaultOpenBeside: true,
			...(req.itemName ? { itemName: req.itemName } : {}),
			...(req.itemType ? { itemType: req.itemType } : {}),
			...(req.tableName ? { tableName: req.tableName } : {}),
			...(req.isCommand ? { isCommand: true } : {}),
		});
		return undefined;
	};

	const showProperties = (item: FormItemDto): void => {
		const specs = dictionary?.[item.type ?? ''] ?? [];
		const itemId = item.id;
		const itemName = item.name;
		const canEdit = (itemId !== undefined || (isEdtForm && Boolean(itemName))) && readonlyReason === undefined;
		const state = formItemProperties(item, dictionary, {
			showAllEvents: true,
			moduleHandlers,
			isEdtForm,
			isDynamicListTable: isTableBoundToDynamicList(item),
			isExtensionForm: content.isExtensionForm,
		});
		const onApply: PropertyApplyHandler | undefined = canEdit
			? (edits) => applyEdits(itemId, itemName, specs, edits)
			: undefined;
		const onPreview: PropertyPreviewHandler | undefined = canEdit
			? async (edits) => {
					const previewProps = { ...(item.properties ?? {}) };
					for (const [k, v] of Object.entries(edits)) {
						if (!k.startsWith('event.') && !k.startsWith('eventCallType.')) {
							previewProps[k] = v;
						}
					}
					const previewItem: FormItemDto = {
						...item,
						...(edits.name !== undefined ? { name: edits.name } : {}),
						...(edits.DataPath !== undefined ? { dataPath: edits.DataPath } : {}),
						properties: previewProps,
					};
					return formItemProperties(previewItem, dictionary, {
						showAllEvents: true,
						moduleHandlers,
						isEdtForm,
						isDynamicListTable: isTableBoundToDynamicList(previewItem),
						isExtensionForm: content.isExtensionForm,
					});
				}
			: undefined;
		const onItemEventAction: PropertyEventActionHandler = (eventKey, handlerName) => {
			if (eventKey === 'CommandName') {
				const ref = handlerName.trim();
				const cmdName = ref.startsWith('Form.Command.') ? ref.slice('Form.Command.'.length) : ref;
				if (!cmdName) {
					return Promise.resolve(undefined);
				}
				const cmd = content.commands?.find((c) => c.name === cmdName);
				const targetHandler = cmd?.action?.trim() || cmdName;
				return beginHandlerOpenOrCreate({
					handlerName: targetHandler,
					eventName: 'Command',
					params: ['Команда'],
					targetRegion: selectFormHandlerRegion({ kind: 'command' }),
					bindKind: cmd ? 'command' : 'none',
					commandName: cmdName,
					isCommand: true,
				});
			}
			return handleEventAction(itemId, itemName, item.type, specs, eventKey, handlerName);
		};
		const onItemTypePicker: PropertyTypePickerHandler | undefined = canEdit
			? async (pickerKey) => {
					const curItem =
						(itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
						(itemName ? findItemByName(content.items ?? [], itemName) : undefined) ??
						item;
					const curName = curItem.name ?? itemName;
					if (pickerKey === 'FunctionalOptions:clear') {
						return applyEdits(itemId, curName, specs, { FunctionalOptions: '' });
					}
					if (pickerKey === 'FunctionalOptions') {
						const options = isEdtForm ? await listEdtFunctionalOptions(edtSrcRoot) : [];
						const selected = (curItem.properties?.FunctionalOptions ?? '')
							.split(/[,;\r\n]+/)
							.map((s) => s.trim())
							.filter(Boolean);
						postToFormWebview({
							type: 'openFunctionalOptionsModal',
							payload: { itemName: curName, selected, options },
						});
						return undefined;
					}
					if (pickerKey === 'CommandName') {
						await ensureGlobalCommandsLoaded();
						postToFormWebview(
							buildCommandPickerPayload(pickerKey, curItem.properties?.CommandName ?? '')
						);
						return undefined;
					}
					if (
						pickerKey === 'Picture' ||
						pickerKey === 'HeaderPicture' ||
						pickerKey === 'FooterPicture' ||
						pickerKey === 'RowsPicture' ||
						pickerKey === 'BackPicture' ||
						pickerKey === 'ChoiceButtonPicture' ||
						pickerKey === 'MultipleValuesPicture' ||
						pickerKey === 'ValuesPicture'
					) {
						postToFormWebview(
							await buildPicturePickerPayload(pickerKey, curItem.properties?.[pickerKey] ?? '')
						);
						return undefined;
					}
					if (pickerKey === 'AvailableTypes' || pickerKey === 'TypeRestriction') {
						const rawTypes = (curItem.properties?.[pickerKey] ?? '')
							.split(/[,;\r\n]+/)
							.map((s) => s.trim())
							.filter(Boolean);
						postToFormWebview({
							type: 'openTypeEditor',
							payload: {
								targetKind: 'itemProperty',
								itemName: curName,
								key: pickerKey,
								types: rawTypes,
								qualifiers: {},
							},
						});
						return undefined;
					}
					return undefined;
				}
			: undefined;
		pushPalette(state, onApply, onPreview, onItemEventAction, onItemTypePicker);
	};

	/** Записывает правки палитры (свойства + события) и отдаёт свойства элемента из перечитанной формы. */
	const applyEdits = async (
		itemId: string | undefined,
		itemName: string | undefined,
		specs: FormItemPropertySpecDto[],
		edits: Record<string, string>
	): Promise<PropertyPaletteState> => {
		const prevItem =
			(itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
			(itemName ? findItemByName(content.items ?? [], itemName) : undefined);
		let currentName = prevItem?.name ?? itemName;
		const propEntries: [string, string][] = [];
		const eventEntries: [string, string][] = [];
		const callTypeEntries: [string, string][] = [];
		for (const [key, value] of Object.entries(edits)) {
			if (key.startsWith('event.')) {
				eventEntries.push([key.slice('event.'.length), value]);
			} else if (key.startsWith('eventCallType.')) {
				callTypeEntries.push([key.slice('eventCallType.'.length), value]);
			} else {
				propEntries.push([key, value]);
			}
		}

		if (propEntries.length > 0) {
			const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
			const propEdits = Object.fromEntries(propEntries);
			const res = updateEdtFormItemProperties(formXml, { itemId, itemName: currentName }, propEdits, specs);
			currentName = res.itemName;
			if (res.updatedXml !== formXml) {
				await writeFormXmlWithUndo(res.updatedXml, formXml);
			}
			const leftover = Object.entries(res.unhandledEdits);
			if (leftover.length > 0) {
				formLog.warn(`EDT палитра: неподдерживаемые свойства для ${currentName ?? itemId ?? ''}: ${leftover.map(([k]) => k).join(', ')}`);
			}
		}

		if (eventEntries.length > 0) {
			if (!isEdtForm || !currentName) {
				throw new Error('Редактирование событий в палитре поддерживается для элементов 1C:EDT (.form).');
			}
			const origXml = await fs.readFile(params.formXmlFsPath, 'utf8');
			let formXml = origXml;
			for (const [eventName, handlerName] of eventEntries) {
				formXml = upsertEdtFormItemEvent(formXml, currentName, eventName, handlerName);
			}
			await writeFormXmlWithUndo(formXml, origXml);

			if (await ensureBslModuleFile(params.moduleFsPath) !== 'binary') {
				let moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
				let moduleChanged = false;
				for (const [eventName, handlerName] of eventEntries) {
					if (!handlerName.trim()) {
						continue;
					}
					const ensured = ensureBslEventHandler(moduleText, eventName, handlerName);
					if (ensured.created) {
						moduleText = ensured.updated;
						moduleChanged = true;
					}
				}
				if (moduleChanged) {
					await fs.writeFile(params.moduleFsPath, moduleText, 'utf8');
				}
			}
			moduleHandlers = await readModuleHandlers(params.moduleFsPath);
		}

		if (callTypeEntries.length > 0 && isEdtForm && currentName) {
			for (const [eventName, ct] of callTypeEntries) {
				if (!ct) {
					continue;
				}
				const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
				const modKind = await ensureBslModuleFile(params.moduleFsPath);
				const moduleText = modKind === 'binary' ? '' : await fs.readFile(params.moduleFsPath, 'utf8');
				const matchedEvent = prevItem?.events?.find((ev) => ev.name === eventName);
				const res = setCallType({
					formXml,
					moduleBslText: moduleText,
					entityKind: 'event',
					targetName: currentName,
					eventOrAction: eventName,
					handlerName: matchedEvent?.handler,
					callType: ct as CfeCallType,
				});
				if (res.formChanged) {
					await writeFormXmlWithUndo(res.formXml, formXml);
				}
				if (res.bslChanged && modKind !== 'binary') {
					await fs.writeFile(params.moduleFsPath, res.moduleBslText, 'utf8');
				}
			}
			moduleHandlers = await readModuleHandlers(params.moduleFsPath);
		}

		content = await reloadFromLastFormXml();
		await pushUpdatedContent();
		const refreshedItem =
			(itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
			(currentName ? findItemByName(content.items ?? [], currentName) : undefined) ??
			{};
		const refreshed = formItemProperties(refreshedItem, dictionary, {
			showAllEvents: true,
			moduleHandlers,
			isEdtForm,
			isDynamicListTable: isTableBoundToDynamicList(refreshedItem),
			isExtensionForm: content.isExtensionForm,
		});
		postToFormWebview({ type: 'paletteApplied', ok: true, state: refreshed });
		if (
			isEdtForm &&
			prevItem?.type === 'Table' &&
			typeof edits.DataPath === 'string' &&
			edits.DataPath.trim() &&
			edits.DataPath.trim() !== (prevItem.dataPath ?? '').trim()
		) {
			const tableDataPath = edits.DataPath.trim();
			const resolved = await resolveTableSourceColumns(content.attributes ?? [], tableDataPath, edtSrcRoot);
			if (resolved.columns.length > 0) {
				postToFormWebview({
					type: 'promptAddTableColumns',
					payload: {
						tableName: refreshedItem.name || currentName || '',
						dataPath: tableDataPath,
						sourceKind: resolved.sourceKind,
						sourceLabel: resolved.sourceLabel,
						columnCount: resolved.columns.length,
						replaceExisting: true,
					},
				});
			}
		}
		return refreshed;
	};

	const handleEventAction = async (
		itemId: string | undefined,
		itemName: string | undefined,
		itemType: string | undefined,
		specs: FormItemPropertySpecDto[],
		eventKey: string,
		rawHandlerName: string
	): Promise<PropertyPaletteState | undefined> => {
		const eventName = eventKey.startsWith('event.') ? eventKey.slice('event.'.length) : eventKey;
		const currentItem =
			(itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
			(itemName ? findItemByName(content.items ?? [], itemName) : undefined);
		const resolvedName = currentItem?.name ?? itemName;
		const resolvedType = currentItem?.type ?? itemType;
		const trimmed = rawHandlerName.trim();
		const targetHandler = trimmed || defaultEventHandlerName(resolvedName, eventName);
		const spec = getEventSpec(eventName, resolvedType);
		const tableName = resolvedName ? findEnclosingTableName(content.items ?? [], resolvedName) : undefined;
		const targetRegion = selectFormHandlerRegion({
			kind: 'itemEvent',
			itemType: resolvedType,
			tableName,
		});
		return beginHandlerOpenOrCreate({
			handlerName: targetHandler,
			eventName,
			params: spec?.params ?? ['Элемент'],
			targetRegion,
			bindKind: readonlyReason === undefined && isEdtForm && resolvedName ? 'itemEvent' : 'none',
			itemId,
			itemName: resolvedName,
			itemType: resolvedType,
			tableName,
			specs,
		});
	};

	const buildQualifierRows = (
		types: readonly string[],
		qualifiers: ValueTypeQualifiers,
		editable: boolean
	): PropertyRow[] => {
		const rows: PropertyRow[] = [];
		if (types.includes('String')) {
			const len = qualifiers.stringLength ?? 0;
			const unlimited = len <= 0;
			rows.push(
				{
					key: 'q.stringLength',
					label: 'Длина',
					kind: 'number',
					value: String(len),
					readonly: !editable,
					hint: 'Длина строки (0 — неограниченная)',
				},
				{
					key: 'q.stringFixed',
					label: 'Допустимая длина',
					kind: 'select',
					value: qualifiers.stringFixed ? 'true' : 'false',
					options: [
						{ value: 'false', label: 'Переменная' },
						{ value: 'true', label: 'Фиксированная' },
					],
					readonly: !editable,
				},
				{
					key: 'q.stringUnlimited',
					label: 'Неограниченная длина',
					kind: 'boolean',
					rebuilds: true,
					value: unlimited ? 'true' : 'false',
					readonly: !editable,
				}
			);
		}
		if (types.includes('Number')) {
			rows.push(
				{
					key: 'q.numberPrecision',
					label: 'Длина',
					kind: 'number',
					value: String(qualifiers.numberPrecision ?? 10),
					readonly: !editable,
				},
				{
					key: 'q.numberScale',
					label: 'Точность',
					kind: 'number',
					value: String(qualifiers.numberScale ?? 0),
					readonly: !editable,
				},
				{
					key: 'q.numberNonNegative',
					label: 'Неотрицательное',
					kind: 'boolean',
					value: qualifiers.numberNonNegative ? 'true' : 'false',
					readonly: !editable,
				}
			);
		}
		if (types.includes('Date')) {
			rows.push({
				key: 'q.dateFractions',
				label: 'Состав даты',
				kind: 'select',
				value: qualifiers.dateFractions ?? 'Date',
				options: [
					{ value: 'Date', label: 'Дата' },
					{ value: 'Time', label: 'Время' },
					{ value: 'DateTime', label: 'Дата и время' },
				],
				readonly: !editable,
			});
		}
		if (types.includes('BinaryData')) {
			const binLen = qualifiers.binaryLength ?? 0;
			rows.push(
				{
					key: 'q.binaryLength',
					label: 'Максимальная длина (двоичн.)',
					kind: 'number',
					value: String(binLen),
					readonly: !editable,
				},
				{
					key: 'q.binaryFixed',
					label: 'Фиксированная длина (двоичн.)',
					kind: 'boolean',
					value: qualifiers.binaryFixed ? 'true' : 'false',
					readonly: !editable,
				}
			);
		}
		return rows;
	};

	const parseQualifierEdits = (edits: Record<string, string>, base: ValueTypeQualifiers): ValueTypeQualifiers | undefined => {
		const hasQ = Object.keys(edits).some((k) => k.startsWith('q.'));
		if (!hasQ) {
			return undefined;
		}
		let stringLength = edits['q.stringLength'] !== undefined ? Math.max(0, Number(edits['q.stringLength']) || 0) : base.stringLength;
		if (edits['q.stringUnlimited'] === 'true') {
			stringLength = 0;
		} else if (edits['q.stringUnlimited'] === 'false' && (!stringLength || stringLength <= 0)) {
			stringLength = 10;
		}
		return {
			...base,
			...(stringLength !== undefined ? { stringLength } : {}),
			...(edits['q.stringFixed'] !== undefined ? { stringFixed: edits['q.stringFixed'] === 'true' } : {}),
			...(edits['q.numberPrecision'] !== undefined ? { numberPrecision: Math.max(1, Number(edits['q.numberPrecision']) || 10) } : {}),
			...(edits['q.numberScale'] !== undefined ? { numberScale: Math.max(0, Number(edits['q.numberScale']) || 0) } : {}),
			...(edits['q.numberNonNegative'] !== undefined ? { numberNonNegative: edits['q.numberNonNegative'] === 'true' } : {}),
			...(edits['q.dateFractions'] !== undefined ? { dateFractions: edits['q.dateFractions'] as 'Date' | 'Time' | 'DateTime' } : {}),
			...(edits['q.binaryLength'] !== undefined ? { binaryLength: Math.max(0, Number(edits['q.binaryLength']) || 0) } : {}),
			...(edits['q.binaryFixed'] !== undefined ? { binaryFixed: edits['q.binaryFixed'] === 'true' } : {}),
		};
	};

	const buildFormRootPalette = async (): Promise<PropertyPaletteState> => {
		const rootProps = isEdtForm ? readEdtFormRootProperties(await fs.readFile(params.formXmlFsPath, 'utf8')) : undefined;
		const canEditRoot = Boolean(isEdtForm && readonlyReason === undefined);
		const handlerOptions = moduleHandlers.map((h) => ({ value: h, label: h }));
		const eventMap = new Map<string, string>();
		const eventCallTypeMap = new Map<string, string>();
		for (const ev of content.events ?? []) {
			if (ev.name) {
				eventMap.set(ev.name, ev.handler ?? '');
				if (ev.callType) {
					eventCallTypeMap.set(ev.name, ev.callType);
				}
			}
		}
		const isCfeRoot = Boolean(content.isExtensionForm);
		const formEvents: PropertyRow[] = [];
		for (const evSpec of allowedEventsForItemType('Form')) {
			const hVal = eventMap.get(evSpec.name);
			const ctVal = eventCallTypeMap.get(evSpec.name);
			formEvents.push({
				key: `event.${evSpec.name}`,
				label: evSpec.label,
				kind: 'event',
				value: hVal,
				readonly: !canEditRoot,
				hint: `${evSpec.name}(${evSpec.params.join(', ')})`,
				options: handlerOptions,
			});
			if ((isCfeRoot && hVal) || ctVal) {
				formEvents.push({
					key: `eventCallType.${evSpec.name}`,
					label: `↳ ${evSpec.label} (тип вызова CFE)`,
					kind: 'select',
					value: ctVal ?? '',
					options: [
						{ value: '', label: '(не задан)' },
						{ value: 'Before', label: 'Перед (&Перед)' },
						{ value: 'After', label: 'После (&После)' },
						{ value: 'Override', label: 'Вместо (&Вместо)' },
						{ value: 'ChangeAndValidate', label: 'Изменение и контроль (&ИзменениеИКонтроль)' },
					],
					readonly: !canEditRoot,
					hint: `Аннотация перехвата события формы ${evSpec.name} в расширении CFE`,
				});
			}
		}
		const caCount = content.conditionalAppearance?.items?.length ?? 0;

		return {
			title: 'Форма',
			subtitle: content.title || params.title || 'Управляемая форма',
			groups: [
				{
					title: 'Основные',
					rows: [
						{ key: 'title', label: 'Заголовок', kind: 'text', value: rootProps?.title ?? content.title ?? '', readonly: !canEditRoot },
						{ key: 'autoTitle', label: 'Автоматический заголовок', kind: 'boolean', value: (rootProps?.autoTitle ?? true) ? 'true' : 'false', readonly: !canEditRoot },
						{
							key: 'conditionalAppearance',
							label: 'Условное оформление',
							kind: 'picker',
							value: caCount > 0 ? `${caCount} правил` : '(пусто)',
							buttonLabel: '...',
							pickerAction: 'conditionalAppearance',
							readonly: !canEditRoot,
							hint: 'Настройка правил условного оформления формы (ConditionalAppearance.dcssca)',
						},
						{
							key: 'windowOpeningMode',
							label: 'Режим открытия окна',
							kind: 'select',
							value: rootProps?.windowOpeningMode ?? 'Independent',
							options: [
								{ value: 'Independent', label: 'Независимое' },
								{ value: 'LockOwnerWindow', label: 'Блокировать окно владельца' },
								{ value: 'LockWholeInterface', label: 'Блокировать весь интерфейс' },
							],
							readonly: !canEditRoot,
						},
						{
							key: 'enterKeyBehavior',
							label: 'Поведение клавиши Enter',
							kind: 'select',
							value: rootProps?.enterKeyBehavior ?? 'ControlNavigation',
							options: [
								{ value: 'ControlNavigation', label: 'Переход к следующему элементу' },
								{ value: 'DefaultButton', label: 'Нажатие кнопки по умолчанию' },
							],
							readonly: !canEditRoot,
						},
						{ key: 'width', label: 'Ширина', kind: 'number', value: rootProps?.width ?? '0', readonly: !canEditRoot },
						{ key: 'height', label: 'Высота', kind: 'number', value: rootProps?.height ?? '0', readonly: !canEditRoot },
						{
							key: 'scalingMode',
							label: 'Режим масштабирования',
							kind: 'select',
							value: rootProps?.scalingMode ?? 'Auto',
							options: [
								{ value: 'Auto', label: 'Авто' },
								{ value: 'Normal', label: 'Обычный' },
								{ value: 'Compact', label: 'Компактный' },
							],
							readonly: !canEditRoot,
						},
					],
				},
				{
					title: 'Расположение',
					rows: [
						{
							key: 'group',
							label: 'Группировка',
							kind: 'select',
							value: rootProps?.group ?? content.properties?.Group ?? 'Vertical',
							options: [
								{ value: 'Vertical', label: 'Вертикальная' },
								{ value: 'Horizontal', label: 'Горизонтальная' },
								{ value: 'AlwaysHorizontal', label: 'Горизонтальная всегда' },
							],
							readonly: !canEditRoot,
						},
						{
							key: 'childrenAlign',
							label: 'Выравнивание подчиненных',
							kind: 'select',
							value: rootProps?.childrenAlign ?? 'ItemsLeftTitlesLeft',
							options: [
								{ value: 'Auto', label: 'Авто' },
								{ value: 'ItemsLeftTitlesLeft', label: 'Элементы слева, заголовки слева' },
								{ value: 'ItemsLeftTitlesRight', label: 'Элементы слева, заголовки справа' },
								{ value: 'ItemsRightTitlesLeft', label: 'Элементы справа, заголовки слева' },
								{ value: 'ItemsRightTitlesRight', label: 'Элементы справа, заголовки справа' },
							],
							readonly: !canEditRoot,
						},
						{
							key: 'commandBarLocation',
							label: 'Положение командной панели',
							kind: 'select',
							value: rootProps?.commandBarLocation ?? content.properties?.CommandBarLocation ?? 'Top',
							options: [
								{ value: 'Top', label: 'Верх' },
								{ value: 'Bottom', label: 'Низ' },
								{ value: 'None', label: 'Нет' },
							],
							readonly: !canEditRoot,
						},
						{
							key: 'verticalScroll',
							label: 'Вертикальная прокрутка',
							kind: 'select',
							value: rootProps?.verticalScroll ?? 'Auto',
							options: [
								{ value: 'Auto', label: 'Авто' },
								{ value: 'UseAlways', label: 'Использовать всегда' },
								{ value: 'UseIfNecessary', label: 'Использовать при необходимости' },
								{ value: 'UseWithoutStretch', label: 'Использовать без растяжения' },
							],
							readonly: !canEditRoot,
						},
						{ key: 'showTitle', label: 'Показывать заголовок', kind: 'boolean', value: (rootProps?.showTitle ?? true) ? 'true' : 'false', readonly: !canEditRoot },
						{ key: 'showCloseButton', label: 'Показывать кнопку закрытия', kind: 'boolean', value: (rootProps?.showCloseButton ?? true) ? 'true' : 'false', readonly: !canEditRoot },
					],
				},
				{
					title: 'Использование',
					rows: [
						{
							key: 'saveDataInSettings',
							label: 'Сохранение данных в настройках',
							kind: 'select',
							value: rootProps?.saveDataInSettings ?? 'DontUse',
							options: [
								{ value: 'DontUse', label: 'Не использовать' },
								{ value: 'UseList', label: 'Использовать список' },
							],
							readonly: !canEditRoot,
						},
						{
							key: 'autoSaveDataInSettings',
							label: 'Автоматическое сохранение данных в настройках',
							kind: 'select',
							value: rootProps?.autoSaveDataInSettings ?? 'DontUse',
							options: [
								{ value: 'DontUse', label: 'Не использовать' },
								{ value: 'Use', label: 'Использовать' },
							],
							readonly: !canEditRoot,
						},
						{ key: 'saveWindowSettings', label: 'Сохранять настройки окна', kind: 'boolean', value: (rootProps?.saveWindowSettings ?? true) ? 'true' : 'false', readonly: !canEditRoot },
						{ key: 'autoFillCheck', label: 'Проверять заполнение', kind: 'boolean', value: (rootProps?.autoFillCheck ?? true) ? 'true' : 'false', readonly: !canEditRoot },
						{ key: 'allowFormCustomize', label: 'Разрешить изменение формы', kind: 'boolean', value: (rootProps?.allowFormCustomize ?? true) ? 'true' : 'false', readonly: !canEditRoot },
						{ key: 'autoUrl', label: 'Автоматическая навигационная ссылка', kind: 'boolean', value: (rootProps?.autoUrl ?? true) ? 'true' : 'false', readonly: !canEditRoot },
					],
				},
				{ title: 'События', rows: formEvents },
			],
		};
	};

	const showFormRootPalette = async (): Promise<void> => {
		const state = await buildFormRootPalette();
		const canEditRoot = Boolean(isEdtForm && readonlyReason === undefined);
		const onApply: PropertyApplyHandler | undefined = canEditRoot
			? async (edits) => {
					const prevXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					let formXml = prevXml;
					const propEdits: Record<string, string> = {};
					const eventEdits: [string, string][] = [];
					const callTypeEdits: [string, string][] = [];
					for (const [k, v] of Object.entries(edits)) {
						if (k.startsWith('event.')) {
							eventEdits.push([k.slice('event.'.length), v]);
						} else if (k.startsWith('eventCallType.')) {
							callTypeEdits.push([k.slice('eventCallType.'.length), v]);
						} else {
							propEdits[k] = v;
						}
					}
					if (Object.keys(propEdits).length > 0) {
						formXml = updateEdtFormRootProperties(formXml, propEdits);
					}
					for (const [evName, hName] of eventEdits) {
						formXml = upsertEdtFormRootEvent(formXml, evName, hName);
					}
					await writeFormXmlWithUndo(formXml, prevXml);
					if (eventEdits.length > 0 && (await ensureBslModuleFile(params.moduleFsPath)) !== 'binary') {
						let moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
						let changed = false;
						for (const [evName, hName] of eventEdits) {
							if (!hName.trim()) {
								continue;
							}
							const ensured = ensureBslEventHandler(moduleText, evName, hName);
							if (ensured.created) {
								moduleText = ensured.updated;
								changed = true;
							}
						}
						if (changed) {
							await fs.writeFile(params.moduleFsPath, moduleText, 'utf8');
						}
						moduleHandlers = await readModuleHandlers(params.moduleFsPath);
					}
					if (callTypeEdits.length > 0) {
						for (const [evName, ct] of callTypeEdits) {
							if (!ct) {
								continue;
							}
							const curXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const modKind = await ensureBslModuleFile(params.moduleFsPath);
							const moduleText = modKind === 'binary' ? '' : await fs.readFile(params.moduleFsPath, 'utf8');
							const existingEv = content.events?.find((ev) => ev.name === evName);
							const res = setCallType({
								formXml: curXml,
								moduleBslText: moduleText,
								entityKind: 'event',
								targetName: 'Form',
								eventOrAction: evName,
								handlerName: existingEv?.handler,
								callType: ct as CfeCallType,
							});
							if (res.formChanged) {
								await writeFormXmlWithUndo(res.formXml, curXml);
							}
							if (res.bslChanged && modKind !== 'binary') {
								await fs.writeFile(params.moduleFsPath, res.moduleBslText, 'utf8');
							}
						}
						moduleHandlers = await readModuleHandlers(params.moduleFsPath);
					}
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					const nextState = await buildFormRootPalette();
					postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
					return nextState;
				}
			: undefined;
		const onRootEventAction: PropertyEventActionHandler | undefined = canEditRoot
			? async (eventKey, handlerName) => {
					const evName = eventKey.startsWith('event.') ? eventKey.slice('event.'.length) : eventKey;
					const targetHandler = handlerName.trim() || defaultEventHandlerName('', evName);
					const spec = getEventSpec(evName);
					return beginHandlerOpenOrCreate({
						handlerName: targetHandler,
						eventName: evName,
						params: spec?.params ?? [],
						targetRegion: selectFormHandlerRegion({ kind: 'formEvent' }),
						bindKind: 'formEvent',
					});
				}
			: undefined;
		const onRootTypePicker: PropertyTypePickerHandler | undefined = canEditRoot
			? async (pickerKey) => {
					if (pickerKey === 'conditionalAppearance') {
						await sendOpenConditionalAppearanceModal(0);
					}
					return undefined;
				}
			: undefined;
		pushPalette(state, onApply, undefined, onRootEventAction, onRootTypePicker);
	};

	const collectCaAvailableFields = (): { name: string; label: string }[] => {
		const seen = new Set<string>();
		const out: { name: string; label: string }[] = [];
		const addField = (name: string, label?: string): void => {
			const clean = name.trim();
			if (!clean || seen.has(clean)) {
				return;
			}
			seen.add(clean);
			out.push({ name: clean, label: label ? `${label} (${clean})` : clean });
		};
		for (const [dp, title] of Object.entries(titles.dataPaths ?? {})) {
			addField(dp, title);
		}
		for (const attr of content.attributes ?? []) {
			if (!attr.name) {
				continue;
			}
			addField(attr.name, attr.title);
			for (const col of attr.columns ?? []) {
				if (col.name) {
					addField(`${attr.name}.${col.name}`, col.title);
				}
			}
		}
		const walkTree = (prefix: string, nodes: readonly OwnerAttributeNode[]): void => {
			for (const node of nodes) {
				const full = `${prefix}.${node.name}`;
				addField(full, node.synonym || node.displayName);
				if (node.children?.length) {
					walkTree(full, node.children);
				}
			}
		};
		for (const [rootName, nodes] of Object.entries(titles.ownerAttributeTree ?? {})) {
			walkTree(rootName, nodes);
		}
		return out;
	};

	const collectCaItemNames = (): { name: string; label: string }[] => {
		const out: { name: string; label: string }[] = [];
		const walk = (items: readonly FormItemDto[]): void => {
			for (const item of items) {
				if (item.name && item.type !== 'ExtendedTooltip' && item.type !== 'ContextMenu' && item.type !== 'AutoCommandBar') {
					out.push({ name: item.name, label: item.title ? `${item.title} (${item.name})` : item.name });
				}
				if (item.items?.length) {
					walk(item.items);
				}
			}
		};
		walk(content.items ?? []);
		return out;
	};

	const sendOpenConditionalAppearanceModal = async (ruleIndex = 0): Promise<void> => {
		let doc = content.conditionalAppearance;
		if (!doc && isEdtForm) {
			try {
				doc = (await readFormConditionalAppearance(params.formXmlFsPath)).document;
			} catch {
				doc = { items: [], source: 'none' };
			}
		}
		postToFormWebview({
			type: 'openConditionalAppearanceModal',
			payload: {
				document: doc ?? { items: [], source: 'none' },
				fields: collectCaAvailableFields(),
				itemNames: collectCaItemNames(),
				comparisonTypes: DATA_COMPOSITION_COMPARISON_TYPES,
				ruleIndex,
			},
		});
	};

	const formatAdjustableBooleanSummary = (dto: AdjustableBooleanDto | undefined): string => {
		if (!dto) {
			return 'Все';
		}
		const overrides = dto.forRoles.length;
		if (dto.common) {
			return overrides > 0 ? `Все (исключений: ${overrides})` : 'Все';
		}
		return overrides > 0 ? `По ролям (${overrides})` : 'Нет';
	};

	const notifyAttributeUpdated = async (attrName: string, colName?: string): Promise<void> => {
		content = await reloadFromLastFormXml();
		await pushUpdatedContent();
		if (colName) {
			postToFormWebview({
				type: 'selectCreatedEntity',
				entityKind: 'column',
				name: colName,
				parentAttrName: attrName,
			});
		} else {
			postToFormWebview({
				type: 'selectCreatedEntity',
				entityKind: 'attribute',
				name: attrName,
			});
		}
	};

	panel.webview.onDidReceiveMessage(
		async (message: {
			type?: string;
			handler?: string;
			item?: FormItemDto;
			name?: string;
			command?: { command?: string; label?: string; defaultButton?: boolean; source?: string; excluded?: boolean };
			globalCommand?: EdtGlobalCommandItem;
			attribute?: { name?: string; title?: string; type?: string; main?: boolean; kind?: string; isFormAttribute?: boolean; isFormColumn?: boolean; parentAttrName?: string };
			parameter?: { name?: string };
			parentAttrName?: string;
			attrName?: string;
			colName?: string;
			commandName?: string;
			paramName?: string;
			excluded?: boolean;
			eventName?: string;
			typePayload?: { targetKind?: 'attribute' | 'column' | 'parameter' | 'valueListItemType' | 'itemProperty'; attrName?: string; colName?: string; itemName?: string; key?: string; types?: string[]; qualifiers?: ValueTypeQualifiers };
			edits?: Record<string, string>;
			key?: string;
			nodeKey?: string;
			refType?: string;
			itemName?: string;
			direction?: 'up' | 'down';
			target?: { targetParentName?: string; beforeItemName?: string; afterItemName?: string };
			kind?: AddFormItemKind;
			parentName?: string;
			afterItemName?: string;
			dataPath?: string;
			fieldType?: string;
			isDynamicList?: boolean;
			attrTypes?: string[];
			tableName?: string;
			tableDataPath?: string;
			replaceExisting?: boolean;
			queryTable?: string;
			queryText?: string;
			queryModel?: QueryBuilderModel;
			value?: string;
			currentValue?: string;
			index?: number;
			mainTable?: string;
			dynamicList?: DynamicListExtInfoDto;
			accessField?: 'view' | 'edit';
			accessValue?: AdjustableBooleanDto;
			functionalOptions?: string[];
			title?: string;
			targetContainerName?: string;
			targetAuxTag?: 'autoCommandBar' | 'contextMenu';
			ownerItemName?: string;
			requestId?: string;
			handlerName?: string;
			executionMode?: BslHandlerExecutionMode;
			cfeCallType?: BslCfeCallType;
			openBeside?: boolean;
			itemType?: string;
			isCommand?: boolean;
			additionType?: 'SearchStringAddition' | 'ViewStatusAddition' | 'SearchControlAddition';
			payload?: { queryText?: string; attrName?: string; isDcsMode?: boolean };
			ruleIndex?: number;
			conditionalAppearance?: ConditionalAppearanceDocumentDto | readonly ConditionalAppearanceItemDto[];
			listSettings?: DynamicListSettingsDto;
			mutation?: CommandInterfaceMutation;
			entityKind?: CfeEntityKind;
			targetName?: string;
			eventOrAction?: string;
			callType?: CfeCallType;
			preset?: string;
		}) => {
			if (message?.type === 'ready') {
				isWebviewReady = true;
				currentUiTheme = readAgyUiThemeConfig();
				latestViewModel = {
					...latestViewModel,
					uiTheme: currentUiTheme,
					canUndo: undoStack.length > 0,
					canRedo: redoStack.length > 0,
				};
				void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: currentUiTheme });
				void panel.webview.postMessage({ type: 'init', payload: latestViewModel });
				while (pendingWebviewMessages.length > 0) {
					const queued = pendingWebviewMessages.shift();
					if (queued !== undefined) {
						void panel.webview.postMessage(queued);
					}
				}
				return;
			}
			if (message?.type === 'openHandler' || message?.type === 'openModule') {
				const rawHandler = message.handler?.trim() ?? '';
				if (message.type === 'openModule' && !rawHandler) {
					await openFormModuleAt(params.moduleFsPath, undefined, panel.viewColumn);
					return;
				}
				if (rawHandler.startsWith('Form.Command.')) {
					const cmdName = rawHandler.slice('Form.Command.'.length);
					const cmd = content.commands?.find((c) => c.name === cmdName);
					const targetHandler = cmd?.action?.trim() || cmdName;
					await beginHandlerOpenOrCreate({
						handlerName: targetHandler,
						eventName: 'Command',
						params: ['Команда'],
						targetRegion: selectFormHandlerRegion({ kind: 'command' }),
						bindKind: cmd ? 'command' : 'none',
						commandName: cmdName,
						isCommand: true,
					});
					return;
				}
				if (message.eventName || message.itemName) {
					const item = message.itemName ? findItemByName(content.items ?? [], message.itemName) : undefined;
					const evName = message.eventName ?? '';
					const targetHandler = rawHandler || defaultEventHandlerName(message.itemName, evName);
					const spec = getEventSpec(evName, item?.type);
					const tableName = message.itemName ? findEnclosingTableName(content.items ?? [], message.itemName) : undefined;
					await beginHandlerOpenOrCreate({
						handlerName: targetHandler,
						eventName: evName,
						params: spec?.params ?? (item ? ['Элемент'] : []),
						targetRegion: selectFormHandlerRegion({
							kind: item ? 'itemEvent' : 'formEvent',
							itemType: item?.type,
							tableName,
						}),
						bindKind: item ? 'itemEvent' : 'formEvent',
						itemId: item?.id,
						itemName: item?.name ?? message.itemName,
						itemType: item?.type,
						tableName,
					});
					return;
				}
				if (rawHandler) {
					const matchingCmd = content.commands?.find((c) => (c.action?.trim() || c.name) === rawHandler);
					if (matchingCmd) {
						await beginHandlerOpenOrCreate({
							handlerName: rawHandler,
							eventName: 'Command',
							params: ['Команда'],
							targetRegion: selectFormHandlerRegion({ kind: 'command' }),
							bindKind: 'command',
							commandName: matchingCmd.name,
							isCommand: true,
						});
						return;
					}
					const modKind = await ensureBslModuleFile(params.moduleFsPath);
					if (modKind !== 'binary') {
						const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
						if (findHandlerLine(moduleText, rawHandler) < 0) {
							await beginHandlerOpenOrCreate({
								handlerName: rawHandler,
								eventName: 'Command',
								params: ['Команда'],
								targetRegion: selectFormHandlerRegion({ kind: 'command' }),
								bindKind: 'none',
								isCommand: true,
							});
							return;
						}
					}
				}
				await openFormModuleAt(params.moduleFsPath, rawHandler || undefined, panel.viewColumn);
				return;
			}
			if (message?.type === 'selectFormRoot') {
				await showFormRootPalette();
				return;
			}
			if (message?.type === 'selectFormEvent' && message.eventName) {
				await showFormRootPalette();
				postToFormWebview({ type: 'focusPaletteRow', key: `event.${message.eventName}` });
				return;
			}
			if (message?.type === 'select') {
				if (message.item) {
					showProperties(message.item);
				} else {
					clearPalette();
				}
				return;
			}
			if (message?.type === 'selectFormCommand' && message.commandName) {
				const canEditCmd = Boolean(isEdtForm && readonlyReason === undefined);
				const buildCmdPalette = async (targetName: string): Promise<PropertyPaletteState> => {
					const formXml = isEdtForm ? await fs.readFile(params.formXmlFsPath, 'utf8') : '';
					const details = formXml ? readEdtFormCommands(formXml).find((c) => c.name === targetName) : undefined;
					const fallback = content.commands?.find((c) => c.name === targetName);
					const handlerOptions = moduleHandlers.map((h) => ({ value: h, label: h }));
					return {
						title: details?.name || fallback?.name || targetName,
						subtitle: 'Команда формы',
						groups: buildCommandPaletteGroups(targetName, details, fallback, handlerOptions, canEditCmd),
					};
				};

				let currentCmdName = message.commandName;
				const onCmdApply: PropertyApplyHandler | undefined = canEditCmd
					? async (edits) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							let nextXml = updateEdtFormCommand(formXml, currentCmdName, {
								...(edits.name !== undefined ? { name: edits.name } : {}),
								...(edits.title !== undefined ? { title: edits.title } : {}),
								...(edits.toolTip !== undefined ? { toolTip: edits.toolTip } : {}),
								...(edits.action !== undefined ? { action: edits.action } : {}),
								...(edits.actionPurpose !== undefined ? { actionPurpose: edits.actionPurpose } : {}),
								...(edits.use !== undefined ? { use: edits.use } : {}),
								...(edits.shortcut !== undefined ? { shortcut: edits.shortcut } : {}),
								...(edits.modifiesStoredData !== undefined ? { modifiesStoredData: edits.modifiesStoredData === 'true' } : {}),
								...(edits.currentRowUse !== undefined ? { currentRowUse: edits.currentRowUse } : {}),
								...(edits.selectedRowsUse !== undefined ? { selectedRowsUse: edits.selectedRowsUse } : {}),
								...(edits.representation !== undefined ? { representation: edits.representation } : {}),
								...(edits.picture !== undefined ? { picture: edits.picture } : {}),
								...(edits.comment !== undefined ? { comment: edits.comment } : {}),
							});
							const renamed = edits.name?.trim();
							if (renamed && renamed !== currentCmdName) {
								nextXml = renameCommandReferencesInForm(nextXml, currentCmdName, renamed).xml;
							}
							await writeFormXmlWithUndo(nextXml, formXml);
							if (edits.action?.trim() && (await ensureBslModuleFile(params.moduleFsPath)) !== 'binary') {
								const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
								const proc = edits.action.trim();
								if (!moduleText.split(/\r?\n/).some((line) => declaresMethod(line, proc))) {
									const ins = insertBslHandlerInRegion(moduleText, {
										handlerName: proc,
										params: ['Команда'],
										executionMode: 'atClient',
										targetRegion: selectFormHandlerRegion({ kind: 'command' }),
									});
									if (ins.created) {
										await fs.writeFile(params.moduleFsPath, ins.updated, 'utf8');
										moduleHandlers = await readModuleHandlers(params.moduleFsPath);
									}
								}
							}
							if (renamed) {
								currentCmdName = renamed;
							}
							if (edits.callType) {
								const curXml = await fs.readFile(params.formXmlFsPath, 'utf8');
								const modKind = await ensureBslModuleFile(params.moduleFsPath);
								const moduleText = modKind === 'binary' ? '' : await fs.readFile(params.moduleFsPath, 'utf8');
								const curCmd = content.commands?.find((c) => c.name === currentCmdName);
								const res = setCallType({
									formXml: curXml,
									moduleBslText: moduleText,
									entityKind: 'command',
									targetName: currentCmdName,
									eventOrAction: edits.action ?? curCmd?.action ?? currentCmdName,
									handlerName: edits.action ?? curCmd?.action,
									callType: edits.callType as CfeCallType,
								});
								if (res.formChanged) {
									await writeFormXmlWithUndo(res.formXml, curXml);
								}
								if (res.bslChanged && modKind !== 'binary') {
									await fs.writeFile(params.moduleFsPath, res.moduleBslText, 'utf8');
								}
								moduleHandlers = await readModuleHandlers(params.moduleFsPath);
							}
							content = await reloadFromLastFormXml();
							await pushUpdatedContent();
							const nextState = await buildCmdPalette(currentCmdName);
							postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
							return nextState;
						}
					: undefined;
				const onCmdEvent: PropertyEventActionHandler | undefined = canEditCmd
					? async (_eventKey, handlerName) => {
							const procName = handlerName.trim() || currentCmdName;
							return beginHandlerOpenOrCreate({
								handlerName: procName,
								eventName: 'Command',
								params: ['Команда'],
								targetRegion: selectFormHandlerRegion({ kind: 'command' }),
								bindKind: 'command',
								commandName: currentCmdName,
								isCommand: true,
							});
						}
					: undefined;
				const onCmdTypePicker: PropertyTypePickerHandler | undefined = canEditCmd
					? async (pickerKey) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const cur = readEdtFormCommands(formXml).find((c) => c.name === currentCmdName);
							if (pickerKey === 'functionalOptions:clear') {
								const nextXml = updateEdtFormCommand(formXml, currentCmdName, { functionalOptions: [] });
								await writeFormXmlWithUndo(nextXml, formXml);
								content = await reloadFromLastFormXml();
								await pushUpdatedContent();
								const nextState = await buildCmdPalette(currentCmdName);
								postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
								return nextState;
							}
							if (pickerKey === 'functionalOptions') {
								const options = isEdtForm ? await listEdtFunctionalOptions(edtSrcRoot) : [];
								const selected = (cur?.functionalOptions ?? '')
									.split(/[,;\r\n]+/)
									.map((s) => s.trim())
									.filter(Boolean);
								postToFormWebview({
									type: 'openFunctionalOptionsModal',
									payload: {
										commandName: currentCmdName,
										selected,
										options,
									},
								});
								return undefined;
							}
							if (pickerKey === 'picture:clear') {
								const nextXml = updateEdtFormCommand(formXml, currentCmdName, { picture: '' });
								await writeFormXmlWithUndo(nextXml, formXml);
								content = await reloadFromLastFormXml();
								await pushUpdatedContent();
								const nextState = await buildCmdPalette(currentCmdName);
								postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
								return nextState;
							}
							if (pickerKey === 'picture') {
								postToFormWebview(await buildPicturePickerPayload('picture', cur?.picture ?? ''));
								return undefined;
							}
							return undefined;
						}
					: undefined;
				pushPalette(await buildCmdPalette(currentCmdName), onCmdApply, undefined, onCmdEvent, onCmdTypePicker);
				return;
			}
			if (message?.type === 'addFormCommand') {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const cmdName = suggestEdtFormCommandName(formXml);
					const updatedXml = addEdtFormCommand(formXml, { name: cmdName, title: cmdName });
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'command', name: cmdName });
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'deleteFormCommand' && message.commandName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const answer = await vscode.window.showWarningMessage(
					`Удалить команду формы «${message.commandName}»?`,
					{ modal: true },
					'Удалить'
				);
				if (answer !== 'Удалить') {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = deleteEdtFormCommand(formXml, message.commandName);
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'toggleStandardCommand' && message.command?.command) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = toggleEdtExcludedCommand(formXml, message.command.command, Boolean(message.excluded));
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'selectStandardCommand' && message.command) {
				const cmd = message.command;
				pushPalette({
					title: cmd.label || cmd.command || 'Стандартная команда',
					subtitle: cmd.source ? `Стандартная команда (${cmd.source})` : 'Стандартная команда платформы',
					groups: [
						{
							title: 'Основные',
							rows: [
								{ key: 'command', label: 'Имя команды', kind: 'text', value: cmd.command || '', readonly: true },
								{ key: 'title', label: 'Заголовок', kind: 'text', value: cmd.label || cmd.command || '', readonly: true },
								{ key: 'defaultButton', label: 'Кнопка по умолчанию', kind: 'boolean', value: cmd.defaultButton ? 'true' : 'false', readonly: true },
							],
						},
						{
							title: 'Использование',
							rows: [
								{
									key: 'included',
									label: 'Включена в состав команд',
									kind: 'boolean',
									value: cmd.excluded ? 'false' : 'true',
									readonly: true,
								},
								{
									key: 'note',
									label: 'Состав команд',
									kind: 'text',
									value: 'Управляется флажком в дереве «Стандартные команды» (ExcludedCommands)',
									readonly: true,
								},
							],
						},
					],
				});
				return;
			}
			if (message?.type === 'selectGlobalCommand' && message.globalCommand) {
				const gc = message.globalCommand;
				pushPalette({
					title: gc.title || gc.name,
					subtitle: gc.ownerLabel ? `Глобальная команда · ${gc.ownerLabel}` : 'Глобальная команда',
					groups: [
						{
							title: 'Основные',
							rows: [
								{ key: 'name', label: 'Имя', kind: 'text', value: gc.name, readonly: true },
								{ key: 'id', label: 'Ссылка', kind: 'text', value: gc.id, readonly: true },
								{ key: 'title', label: 'Синоним', kind: 'text', value: gc.title, readonly: true },
								{ key: 'toolTip', label: 'Подсказка', kind: 'text', value: gc.toolTip, readonly: true },
							],
						},
						{
							title: 'Использование',
							rows: [
								{ key: 'group', label: 'Группа команд', kind: 'text', value: gc.group, readonly: true },
								{ key: 'representation', label: 'Отображение', kind: 'text', value: gc.representation, readonly: true },
								{ key: 'paramType', label: 'Тип параметра', kind: 'text', value: formatEdtTypesSummary(gc.parameterTypes), readonly: true },
							],
						},
					],
				});
				return;
			}
			if (message?.type === 'selectFormParameter' && message.parameter?.name) {
				const canEditParam = Boolean(isEdtForm && readonlyReason === undefined);
				let currentParamName = message.parameter.name;
				const buildParamPalette = async (targetName: string): Promise<PropertyPaletteState> => {
					const formXml = isEdtForm ? await fs.readFile(params.formXmlFsPath, 'utf8') : '';
					const details = formXml ? readEdtFormParameters(formXml).find((p) => p.name === targetName) : undefined;
					const fallback = content.parameters?.find((p) => p.name === targetName);
					const types = details?.valueType.types ?? fallback?.type?.types ?? [];
					const qualifiers = details?.valueType.qualifiers ?? {};
					return {
						title: details?.name || targetName,
						subtitle: 'Параметр формы',
						groups: [
							{
								title: 'Основные',
								rows: [
									{ key: 'name', label: 'Имя', kind: 'text', value: details?.name || targetName, readonly: !canEditParam },
									{
										key: 'type',
										label: 'Тип',
										kind: canEditParam ? 'type' : 'text',
										value: formatEdtTypesSummary(types),
										readonly: !canEditParam,
										typePayload: { targetKind: 'parameter', attrName: targetName, types, qualifiers },
									},
									...buildQualifierRows(types, qualifiers, canEditParam),
									{ key: 'keyParameter', label: 'Ключевой параметр', kind: 'boolean', value: (details?.keyParameter ?? fallback?.key) ? 'true' : 'false', readonly: !canEditParam },
									{ key: 'comment', label: 'Комментарий', kind: 'text', value: details?.comment ?? fallback?.comment ?? '', readonly: !canEditParam },
								],
							},
						],
					};
				};
				const onParamApply: PropertyApplyHandler | undefined = canEditParam
					? async (edits) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const cur = readEdtFormParameters(formXml).find((p) => p.name === currentParamName);
							const qUpdate = parseQualifierEdits(edits, cur?.valueType.qualifiers ?? {});
							const nextXml = updateEdtFormParameter(formXml, currentParamName, {
								...(edits.name !== undefined ? { name: edits.name } : {}),
								...(qUpdate ? { qualifiers: qUpdate } : {}),
								...(edits.keyParameter !== undefined ? { keyParameter: edits.keyParameter === 'true' } : {}),
								...(edits.comment !== undefined ? { comment: edits.comment } : {}),
							});
							await writeFormXmlWithUndo(nextXml, formXml);
							if (edits.name?.trim()) {
								currentParamName = edits.name.trim();
							}
							content = await reloadFromLastFormXml();
							await pushUpdatedContent();
							const nextState = await buildParamPalette(currentParamName);
							postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
							return nextState;
						}
					: undefined;
				const onParamTypePicker: PropertyTypePickerHandler | undefined = canEditParam
					? async () => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const cur = readEdtFormParameters(formXml).find((p) => p.name === currentParamName);
							panel.reveal(panel.viewColumn, false);
							postToFormWebview({
								type: 'openTypeEditor',
								payload: {
									targetKind: 'parameter',
									attrName: currentParamName,
									types: cur?.valueType.types ?? [],
									qualifiers: cur?.valueType.qualifiers ?? {},
								},
							});
							return undefined;
						}
					: undefined;
				pushPalette(await buildParamPalette(currentParamName), onParamApply, undefined, undefined, onParamTypePicker);
				return;
			}
			if (message?.type === 'addFormParameter') {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const paramName = suggestEdtFormParameterName(formXml);
					const updatedXml = addEdtFormParameter(formXml, { name: paramName, type: 'String' });
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'parameter', name: paramName });
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'deleteFormParameter' && message.paramName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const answer = await vscode.window.showWarningMessage(
					`Удалить параметр формы «${message.paramName}»?`,
					{ modal: true },
					'Удалить'
				);
				if (answer !== 'Удалить') {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = deleteEdtFormParameter(formXml, message.paramName);
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'selectDataAttribute' && message.attribute) {
				const attr = message.attribute;
				const isEditableEntity = Boolean((attr.isFormAttribute || attr.isFormColumn) && isEdtForm && readonlyReason === undefined);
				let currentAttrName = attr.isFormColumn ? (attr.parentAttrName || '') : (attr.name || '');
				let currentColName = attr.isFormColumn ? (attr.name || '') : undefined;

				const buildAttrPalette = async (
					targetAttr: string,
					targetCol?: string,
					previewEdits?: Record<string, string>
				): Promise<PropertyPaletteState> => {
					const found = content.attributes?.find((a) => a.name === targetAttr);
					const foundCol = targetCol ? found?.columns?.find((c) => c.name === targetCol) : undefined;
					const details =
						isEdtForm && (attr.isFormAttribute || attr.isFormColumn)
							? readEdtFormAttributeDetails(await fs.readFile(params.formXmlFsPath, 'utf8'), targetAttr, targetCol)
							: undefined;
					const types = details?.valueType.types ?? (targetCol ? foundCol?.type?.types : found?.type?.types) ?? (attr.type ? [attr.type] : []);
					const baseQualifiers = details?.valueType.qualifiers ?? {};
					const qualifiers = previewEdits ? parseQualifierEdits(previewEdits, baseQualifiers) ?? baseQualifiers : baseQualifiers;
					const isMainAttr = previewEdits?.main !== undefined
						? previewEdits.main === 'true'
						: Boolean(!targetCol && (details?.main ?? found?.main ?? attr.main));
					const canChangeType = isEditableEntity && !isMainAttr;
					const profile = getFormAttributeTypeProfile(types, Boolean(targetCol));
					const isDynamicList = profile.objectSectionKind === 'dynamicList';
					const isValueList = profile.objectSectionKind === 'valueList';
					const baseDyn = details?.dynamicList ?? (isDynamicList ? { mainTable: found?.mainTable || '', hasXmlExtInfo: false } : undefined);
					const dyn = baseDyn
						? {
								...baseDyn,
								...(previewEdits?.['dl.customQuery'] !== undefined
									? { customQuery: previewEdits['dl.customQuery'] === 'true' }
									: {}),
								...(previewEdits?.['dl.mainTable'] !== undefined ? { mainTable: previewEdits['dl.mainTable'] } : {}),
							}
						: undefined;
					const dlWarnings = isDynamicList && isEdtForm && (attr.isFormAttribute || found)
						? validateDynamicListConfig(dyn)
						: [];
					const extMissingWarn = dlWarnings.find((w) => w.code === 'missingExtInfo');
					const sourceMissingWarn = dlWarnings.find((w) => w.code === 'missingSource');
					const banner = extMissingWarn && isEditableEntity
						? {
								severity: 'error' as const,
								text: extMissingWarn.message,
								actionLabel: 'Исправить структуру XML (добавить DynamicListExtInfo)',
								actionKey: 'repairExtInfo',
							}
						: sourceMissingWarn
							? {
									severity: 'warning' as const,
									text: sourceMissingWarn.message,
									...(isEditableEntity
										? {
												actionLabel: dyn?.customQuery ? 'Настроить запрос' : 'Выбрать основную таблицу',
												actionKey: dyn?.customQuery ? 'dl.settings' : 'dl.mainTable',
											}
										: {}),
								}
							: undefined;
					const vlTypes = details?.valueList?.itemValueType.types ?? found?.valueListItemTypes ?? [];
					const foList = details?.functionalOptions ?? [];

					return {
						title: details?.name || (targetCol ? targetCol : found?.name) || attr.name || 'Реквизит',
						subtitle: isMainAttr
							? 'Основной реквизит формы'
							: targetCol
								? `Колонка реквизита «${targetAttr}»`
								: attr.kind === 'tabularSection'
									? 'Табличная часть объекта'
									: attr.isFormAttribute
										? 'Реквизит формы'
										: 'Реквизит / поле',
						...(banner ? { banner } : {}),
						groups: [
							{
								title: 'Основные',
								rows: [
									{
										key: 'name',
										label: 'Имя',
										kind: 'text',
										value: details?.name || attr.name || '',
										readonly: !isEditableEntity || isMainAttr,
									},
									{
										key: 'title',
										label: 'Заголовок',
										kind: 'text',
										value: details?.title || (targetCol ? foundCol?.title : found?.title) || attr.title || attr.name || '',
										readonly: !isEditableEntity,
									},
									...(!targetCol && (attr.isFormAttribute || found || attr.main !== undefined)
										? [
												{
													key: 'main',
													label: 'Основной реквизит',
													kind: 'boolean' as const,
													rebuilds: true,
													value: isMainAttr ? 'true' : 'false',
													readonly: !isEditableEntity || (!profile.canBeMain && !isMainAttr),
												},
											]
										: []),
									{
										key: 'type',
										label: 'Тип',
										kind: canChangeType ? 'type' : 'text',
										value: formatEdtTypesSummary(types),
										readonly: !canChangeType,
										typePayload: canChangeType
											? {
													targetKind: targetCol ? 'column' : 'attribute',
													attrName: targetAttr,
													colName: targetCol,
													types,
													qualifiers,
												}
											: undefined,
									},
									...(canChangeType ? buildQualifierRows(types, qualifiers, true) : []),
								],
							},
							...(isEditableEntity && details
								? [
										{
											title: 'Использование',
											rows: [
												...(profile.showSavedData
													? [
															{
																key: 'savedData',
																label: 'Сохраняемые данные',
																kind: 'boolean' as const,
																value: details.savedData ? 'true' : 'false',
																readonly: isMainAttr,
															},
														]
													: []),
												{
													key: 'functionalOptions',
													label: 'Функциональные опции',
													kind: 'picker' as const,
													value: foList.map((f) => f.replace(/^FunctionalOption\./, '')).join(', '),
													buttonLabel: '...',
													clearable: foList.length > 0,
													pickerAction: 'functionalOptions',
													readonly: false,
												},
												{
													key: 'view',
													label: 'Просмотр',
													kind: 'picker' as const,
													value: formatAdjustableBooleanSummary(details.view),
													buttonLabel: 'Открыть',
													pickerAction: 'rolesAccess',
													readonly: false,
												},
												{
													key: 'edit',
													label: 'Редактировать',
													kind: 'picker' as const,
													value: formatAdjustableBooleanSummary(details.edit),
													buttonLabel: 'Открыть',
													pickerAction: 'rolesAccess',
													readonly: false,
												},
												...(profile.showFillChecking
													? [
															{
																key: 'fillChecking',
																label: 'Проверка заполнения',
																kind: 'select' as const,
																value: details.fillChecking || 'DontCheck',
																options: [
																	{ value: 'DontCheck', label: 'Не проверять' },
																	{ value: 'ShowError', label: 'Выдавать ошибку' },
																],
																readonly: false,
															},
														]
													: []),
											],
										},
									]
								: []),
							...(isDynamicList
								? [
										{
											title: 'Объект',
											rows: [
												{
													key: 'dl.customQuery',
													label: 'Произвольный запрос',
													kind: 'boolean' as const,
													rebuilds: true,
													value: (dyn?.customQuery ?? false) ? 'true' : 'false',
													readonly: !isEditableEntity,
												},
												{
													key: 'dl.settings',
													label: dyn?.customQuery ? 'Запрос / Настройка списка' : 'Настройка списка',
													kind: 'picker' as const,
													value: dyn?.queryText
														? dyn.queryText.split(/\r?\n/)[0].slice(0, 48)
														: dyn?.mainTable || found?.mainTable
															? 'Настройки отбора, сортировки и ключа'
															: '<настроить запрос / список>',
													buttonLabel: 'Открыть',
													pickerAction: 'dynamicListSettings',
													readonly: !isEditableEntity,
												},
												{
													key: 'dl.mainTable',
													label: 'Основная таблица',
													kind: 'picker' as const,
													value: formatMainTableLabel(dyn?.mainTable || found?.mainTable || ''),
													buttonLabel: '...',
													clearable: Boolean(dyn?.mainTable || found?.mainTable),
													pickerAction: 'mainTable',
													hint: 'Основная таблица динамического списка (Catalog / Document / Register). При произвольном запросе может быть пустой.',
													readonly: !isEditableEntity,
												},
												{
													key: 'dl.dynamicDataRead',
													label: 'Динамическое считывание данных',
													kind: 'boolean' as const,
													value: (dyn?.dynamicDataRead ?? Boolean(dyn?.mainTable || found?.mainTable)) ? 'true' : 'false',
													readonly: !isEditableEntity || !(dyn?.mainTable || found?.mainTable),
												},
												{
													key: 'dl.getInvisibleFieldPresentations',
													label: 'Получение представлений для невидимых полей',
													kind: 'boolean' as const,
													value: (dyn?.getInvisibleFieldPresentations ?? true) ? 'true' : 'false',
													readonly: !isEditableEntity,
												},
												{
													key: 'dl.autoSaveUserSettings',
													label: 'Автоматическое сохранение пользовательских настроек',
													kind: 'boolean' as const,
													value: (dyn?.autoSaveUserSettings ?? true) ? 'true' : 'false',
													readonly: !isEditableEntity,
												},
											],
										},
									]
								: isValueList
									? [
											{
												title: 'Объект',
												rows: [
													{
														key: 'vl.itemValueType',
														label: 'Тип значения',
														kind: 'picker' as const,
														value: formatEdtTypesSummary(vlTypes),
														buttonLabel: '...',
														clearable: vlTypes.length > 0,
														pickerAction: 'valueListItemType',
														readonly: !isEditableEntity,
													},
												],
											},
										]
									: []),
						],
					};
				};

				const onAttrApply: PropertyApplyHandler | undefined = isEditableEntity
					? async (edits) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const curDetails = readEdtFormAttributeDetails(formXml, currentAttrName, currentColName);
							const qUpdate = parseQualifierEdits(edits, curDetails?.valueType.qualifiers ?? {});
							const hasDlEdit = Object.keys(edits).some((k) => k.startsWith('dl.'));
							let autoQueryText: string | undefined;
							if (
								edits['dl.customQuery'] === 'true' &&
								!curDetails?.dynamicList?.customQuery &&
								!edits['dl.queryText'] &&
								!(curDetails?.dynamicList?.queryText || '').trim()
							) {
								const mt = (edits['dl.mainTable'] ?? curDetails?.dynamicList?.mainTable ?? '').trim();
								if (mt) {
									const fields = await readEdtMainTableFields(edtSrcRoot, mt);
									const fieldNames = fields
										.filter((f) => f.kind !== 'tabularSection')
										.map((f) => f.name);
									autoQueryText = buildDefaultDynamicListQuery(mt, fieldNames);
								}
							}
							const dynamicListUpdate = hasDlEdit
								? {
										...(edits['dl.mainTable'] !== undefined ? { mainTable: edits['dl.mainTable'].trim() } : {}),
										...(edits['dl.customQuery'] !== undefined ? { customQuery: edits['dl.customQuery'] === 'true' } : {}),
										...(edits['dl.dynamicDataRead'] !== undefined
											? { dynamicDataRead: edits['dl.dynamicDataRead'] === 'true' }
											: {}),
										...(edits['dl.autoFillAvailableFields'] !== undefined
											? { autoFillAvailableFields: edits['dl.autoFillAvailableFields'] === 'true' }
											: {}),
										...(edits['dl.getInvisibleFieldPresentations'] !== undefined
											? { getInvisibleFieldPresentations: edits['dl.getInvisibleFieldPresentations'] === 'true' }
											: {}),
										...(edits['dl.autoSaveUserSettings'] !== undefined
											? { autoSaveUserSettings: edits['dl.autoSaveUserSettings'] === 'true' }
											: {}),
										...(edits['dl.queryText'] !== undefined
											? { queryText: edits['dl.queryText'] }
											: autoQueryText
												? { queryText: autoQueryText }
												: {}),
									}
								: undefined;
							const updates = {
								...(edits.name !== undefined ? { name: edits.name } : {}),
								...(edits.title !== undefined ? { title: edits.title } : {}),
								...(edits.main !== undefined ? { main: edits.main === 'true' } : {}),
								...(qUpdate ? { qualifiers: qUpdate } : {}),
								...(edits.savedData !== undefined ? { savedData: edits.savedData === 'true' } : {}),
								...(edits.fillChecking !== undefined ? { fillChecking: edits.fillChecking } : {}),
								...(dynamicListUpdate ? { dynamicList: dynamicListUpdate } : {}),
							};
							const nextXml = currentColName
								? updateEdtFormAttributeColumn(formXml, currentAttrName, currentColName, updates)
								: updateEdtFormAttribute(formXml, currentAttrName, updates);
							await writeFormXmlWithUndo(nextXml, formXml);
							if (edits.name?.trim()) {
								if (currentColName) {
									currentColName = edits.name.trim();
								} else {
									currentAttrName = edits.name.trim();
								}
							}
							content = await reloadFromLastFormXml();
							await pushUpdatedContent();
							const nextState = await buildAttrPalette(currentAttrName, currentColName);
							postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
							return nextState;
						}
					: undefined;
				const onAttrPreview: PropertyPreviewHandler | undefined = isEditableEntity
					? (edits) => buildAttrPalette(currentAttrName, currentColName, edits)
					: undefined;
				const onAttrTypePicker: PropertyTypePickerHandler | undefined = isEditableEntity
					? async (pickerKey) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const curDetails = readEdtFormAttributeDetails(formXml, currentAttrName, currentColName);
							if (pickerKey === 'repairExtInfo') {
								const nextXml = repairEdtFormAttributeExtInfo(formXml, currentAttrName);
								await writeFormXmlWithUndo(nextXml, formXml);
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'dl.mainTable:clear') {
								const nextXml = updateEdtFormAttribute(formXml, currentAttrName, {
									dynamicList: { mainTable: '' },
								});
								await writeFormXmlWithUndo(nextXml, formXml);
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'functionalOptions:clear') {
								const nextXml = currentColName
									? updateEdtFormAttributeColumn(formXml, currentAttrName, currentColName, { functionalOptions: [] })
									: updateEdtFormAttribute(formXml, currentAttrName, { functionalOptions: [] });
								await writeFormXmlWithUndo(nextXml, formXml);
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'vl.itemValueType:clear') {
								const nextXml = updateEdtFormAttribute(formXml, currentAttrName, {
									valueList: { itemValueType: { types: [], qualifiers: {} } },
								});
								await writeFormXmlWithUndo(nextXml, formXml);
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							panel.reveal(panel.viewColumn, false);
							if (pickerKey === 'dl.mainTable') {
								const catalog = await getMainTableCatalog();
								postToFormWebview({
									type: 'openMainTableModal',
									payload: {
										attrName: currentAttrName,
										currentMainTable: curDetails?.dynamicList?.mainTable ?? '',
										catalog,
									},
								});
								return undefined;
							}
							if (pickerKey === 'dl.settings') {
								const dlDto = curDetails?.dynamicList ?? {};
								const formXmlText = await fs.readFile(params.formXmlFsPath, 'utf8');
								const dlSettingsRes = await readDynamicListSettings(params.formXmlFsPath, currentAttrName, formXmlText);
								const tableFields = dlDto.mainTable ? await readEdtMainTableFields(edtSrcRoot, dlDto.mainTable) : [];
								const attrCols = (content.attributes?.find((a) => a.name === currentAttrName)?.columns ?? [])
									.filter((c) => Boolean(c.name))
									.map((c) => ({ name: c.name!, title: c.title || c.name! }));
								const availFields = [
									...tableFields.filter((f) => f.kind !== 'tabularSection').map((f) => ({ name: f.name, title: f.synonym || f.name })),
									...attrCols.filter((c) => !tableFields.some((f) => f.name === c.name)),
								];
								postToFormWebview({
									type: 'openDynamicListModal',
									payload: {
										attrName: currentAttrName,
										dynamicList: dlDto,
										listSettings: dlSettingsRes.settings,
										availableFields: availFields,
										comparisonTypes: DATA_COMPOSITION_COMPARISON_TYPES,
										mainTableLabel: formatMainTableLabel(dlDto.mainTable ?? ''),
										sourceTables: extractQuerySourceTables(dlDto.queryText ?? ''),
										extractedParams: extractQueryParameters(dlDto.queryText ?? ''),
									},
								});
								return undefined;
							}
							if (pickerKey === 'view' || pickerKey === 'edit') {
								const roles = isEdtForm ? await listEdtRoles(edtSrcRoot) : [];
								postToFormWebview({
									type: 'openRolesAccessModal',
									payload: {
										attrName: currentAttrName,
										colName: currentColName,
										accessField: pickerKey,
										value: pickerKey === 'view' ? curDetails?.view : curDetails?.edit,
										roles,
									},
								});
								return undefined;
							}
							if (pickerKey === 'functionalOptions') {
								const options = isEdtForm ? await listEdtFunctionalOptions(edtSrcRoot) : [];
								postToFormWebview({
									type: 'openFunctionalOptionsModal',
									payload: {
										attrName: currentAttrName,
										colName: currentColName,
										selected: curDetails?.functionalOptions ?? [],
										options,
									},
								});
								return undefined;
							}
							if (pickerKey === 'vl.itemValueType') {
								const vlType = curDetails?.valueList?.itemValueType;
								postToFormWebview({
									type: 'openTypeEditor',
									payload: {
										targetKind: 'valueListItemType',
										attrName: currentAttrName,
										types: vlType?.types ?? [],
										qualifiers: vlType?.qualifiers ?? {},
									},
								});
								return undefined;
							}
							postToFormWebview({
								type: 'openTypeEditor',
								payload: {
									targetKind: currentColName ? 'column' : 'attribute',
									attrName: currentAttrName,
									colName: currentColName,
									types: curDetails?.valueType.types ?? [],
									qualifiers: curDetails?.valueType.qualifiers ?? {},
								},
							});
							return undefined;
						}
					: undefined;
				pushPalette(await buildAttrPalette(currentAttrName, currentColName), onAttrApply, onAttrPreview, undefined, onAttrTypePicker);
				return;
			}
			if (message?.type === 'applyAttributeType' && message.typePayload) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const p = message.typePayload;
				if (p.targetKind === 'itemProperty' && p.itemName && p.key) {
					try {
						const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
						const types = p.types ?? [];
						const nextXml = updateEdtFormItemProperties(formXml, { itemName: p.itemName }, {
							[p.key]: types.length > 0 ? JSON.stringify({ types }) : '',
						}).updatedXml;
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(p.itemName);
						const refreshedItem = findItemByName(content.items ?? [], p.itemName);
						if (refreshedItem) {
							showProperties(refreshedItem);
						}
					} catch (e) {
						void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
					}
					return;
				}
				const attrName = p.attrName || '';
				if (!attrName) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const types = p.types ?? [];
					const qualifiers = p.qualifiers ?? {};
					let nextXml = formXml;
					if (p.targetKind === 'parameter') {
						nextXml = updateEdtFormParameter(formXml, attrName, { types, qualifiers });
					} else if (p.targetKind === 'valueListItemType') {
						nextXml = updateEdtFormAttribute(formXml, attrName, {
							valueList: { itemValueType: { types, qualifiers } },
						});
					} else if (p.targetKind === 'column' && p.colName) {
						nextXml = updateEdtFormAttributeColumn(formXml, attrName, p.colName, { types, qualifiers });
					} else {
						nextXml = updateEdtFormAttribute(formXml, attrName, { types, qualifiers });
					}
					await writeFormXmlWithUndo(nextXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					// Переоткрываем палитру свойств, чтобы сразу подтянулся новый тип и квалификаторы
					if (p.targetKind === 'parameter') {
						postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'parameter', name: attrName });
					} else if (p.targetKind === 'column' && p.colName) {
						postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'column', name: p.colName, parentAttrName: attrName });
					} else {
						postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'attribute', name: attrName });
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'palettePickerAction' && message.key) {
				if (activeTypePicker) {
					try {
						const nextState = await activeTypePicker(message.key);
						if (nextState) {
							postToFormWebview({ type: 'paletteState', state: nextState, editable: activeApply !== undefined });
						}
					} catch (e) {
						void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
					}
				}
				return;
			}
			if (message?.type === 'loadMainTableCatalog') {
				const catalog = await getMainTableCatalog();
				postToFormWebview({ type: 'mainTableCatalogLoaded', catalog });
				return;
			}
			if (await wireQueryBuilderWebviewMessages(panel.webview, edtSrcRoot, message)) {
				return;
			}
			if (message?.type === 'openQueryBuilderForDynamicList') {
				const attrName = message.attrName ?? message.payload?.attrName ?? '';
				const queryText = message.queryText ?? message.payload?.queryText ?? '';
				const session = await openQueryBuilderSession(context, {
					sourceKind: 'dynamicList',
					title: attrName ? `Конструктор запроса · ${attrName}` : 'Конструктор запроса',
					subtitle: 'Динамический список',
					queryText,
					edtSrcRoot,
					isDcsMode: false,
					supportsBatches: true,
					ownerKey: attrName ? `form:${params.formXmlFsPath}:${attrName}` : undefined,
					sourceColumn: panel.viewColumn,
					onApply: (res) => {
						postToFormWebview({
							type: 'qbApplyToDynamicList',
							attrName,
							queryText: res.queryText,
							sourceTables: res.sourceTables,
							extractedParams: res.extractedParams,
						});
					},
				});
				if (session.handledInHostModal) {
					postToFormWebview({
						type: 'openQueryBuilderModal',
						attrName,
						queryText,
						qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
					});
				}
				return;
			}
			if (message?.type === 'openQueryBuilderInTab') {
				const attrName = message.attrName ?? message.payload?.attrName ?? '';
				const queryText = message.queryText ?? message.payload?.queryText ?? '';
				const isDcsMode = Boolean(message.payload?.isDcsMode);
				await openQueryBuilderSession(context, {
					sourceKind: isDcsMode ? 'dcs' : 'dynamicList',
					title: attrName ? `Конструктор запроса · ${attrName}` : 'Конструктор запроса',
					subtitle: 'Динамический список',
					queryText,
					edtSrcRoot,
					isDcsMode,
					supportsBatches: true,
					forceMode: 'tab',
					sourceColumn: panel.viewColumn,
					onApply: (res) => {
						postToFormWebview({
							type: 'qbApplyToDynamicList',
							attrName,
							queryText: res.queryText,
							sourceTables: res.sourceTables,
							extractedParams: res.extractedParams,
						});
					},
				});
				return;
			}
			if (message?.type === 'generateDynamicListQuery' && message.mainTable !== undefined) {
				const fields = isEdtForm ? await readEdtMainTableFields(edtSrcRoot, message.mainTable) : [];
				const fieldNames = fields.filter((f) => f.kind !== 'tabularSection').map((f) => f.name);
				const queryText = buildDefaultDynamicListQuery(message.mainTable, fieldNames);
				postToFormWebview({
					type: 'dynamicListQueryGenerated',
					queryText,
					sourceTables: extractQuerySourceTables(queryText),
					extractedParams: extractQueryParameters(queryText),
				});
				return;
			}
			if (message?.type === 'applyMainTable' && message.attrName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const nextXml = updateEdtFormAttribute(formXml, message.attrName, {
						dynamicList: { mainTable: (message.mainTable ?? '').trim() },
					});
					await writeFormXmlWithUndo(nextXml, formXml);
					await notifyAttributeUpdated(message.attrName);
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'applyDynamicListSettings' && message.attrName && message.dynamicList) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const validation = validateDynamicListQuery(message.dynamicList);
				if (validation.errors.length > 0) {
					postToFormWebview({
						type: 'dynamicListSaveResult',
						ok: false,
						errors: validation.errors,
						warnings: validation.warnings,
					});
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const nextXml = updateEdtFormAttribute(formXml, message.attrName, {
						dynamicList: message.dynamicList,
					});
					await writeFormXmlWithUndo(nextXml, formXml);
					if (message.listSettings) {
						await writeDynamicListSettings(params.formXmlFsPath, message.attrName, message.listSettings);
					}
					await notifyAttributeUpdated(message.attrName);
					postToFormWebview({
						type: 'dynamicListSaveResult',
						ok: true,
						warnings: validation.warnings,
					});
				} catch (e) {
					const errText = e instanceof Error ? e.message : String(e);
					postToFormWebview({
						type: 'dynamicListSaveResult',
						ok: false,
						errors: [errText],
					});
					void vscode.window.showErrorMessage(errText);
				}
				return;
			}
			if (message?.type === 'applyRolesAccess' && message.attrName && message.accessField && message.accessValue) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const upd = message.accessField === 'view' ? { view: message.accessValue } : { edit: message.accessValue };
					const nextXml = message.colName
						? updateEdtFormAttributeColumn(formXml, message.attrName, message.colName, upd)
						: updateEdtFormAttribute(formXml, message.attrName, upd);
					await writeFormXmlWithUndo(nextXml, formXml);
					await notifyAttributeUpdated(message.attrName, message.colName);
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'applyFunctionalOptions' && Array.isArray(message.functionalOptions)) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					if (message.commandName) {
						const nextXml = updateEdtFormCommand(formXml, message.commandName, {
							functionalOptions: message.functionalOptions,
						});
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent();
						postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'command', name: message.commandName });
					} else if (message.itemName) {
						const nextXml = updateEdtFormItemProperties(formXml, { itemName: message.itemName }, {
							FunctionalOptions: message.functionalOptions.join(', '),
						}).updatedXml;
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(message.itemName);
						const refreshedItem = findItemByName(content.items ?? [], message.itemName);
						if (refreshedItem) {
							showProperties(refreshedItem);
						}
					} else if (message.attrName) {
						const upd = { functionalOptions: message.functionalOptions };
						const nextXml = message.colName
							? updateEdtFormAttributeColumn(formXml, message.attrName, message.colName, upd)
							: updateEdtFormAttribute(formXml, message.attrName, upd);
						await writeFormXmlWithUndo(nextXml, formXml);
						await notifyAttributeUpdated(message.attrName, message.colName);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'addFormAttribute') {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const name = suggestEdtFormAttributeName(formXml);
					const updatedXml = addEdtFormAttribute(formXml, { name, type: 'String' });
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					postToFormWebview({ type: 'selectCreatedEntity', entityKind: 'attribute', name });
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'addFormAttributeColumn' && message.parentAttrName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const parent = content.attributes?.find((a) => a.name === message.parentAttrName);
					const existingColNames = new Set((parent?.columns ?? []).map((c) => (c.name ?? '').toLowerCase()));
					let colName = 'Колонка1';
					for (let i = 1; i < 1000; i += 1) {
						const cand = `Колонка${i}`;
						if (!existingColNames.has(cand.toLowerCase())) {
							colName = cand;
							break;
						}
					}
					const updatedXml = addEdtFormAttributeColumn(formXml, message.parentAttrName, {
						name: colName,
						type: 'String',
					});
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					postToFormWebview({
						type: 'selectCreatedEntity',
						entityKind: 'column',
						name: colName,
						parentAttrName: message.parentAttrName,
					});
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'deleteFormAttribute' && message.attrName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const answer = await vscode.window.showWarningMessage(
					`Удалить реквизит формы «${message.attrName}»?`,
					{ modal: true },
					'Удалить'
				);
				if (answer !== 'Удалить') {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = deleteEdtFormAttribute(formXml, message.attrName);
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'deleteFormAttributeColumn' && message.parentAttrName && message.colName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const answer = await vscode.window.showWarningMessage(
					`Удалить колонку «${message.colName}» реквизита «${message.parentAttrName}»?`,
					{ modal: true },
					'Удалить'
				);
				if (answer !== 'Удалить') {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = deleteEdtFormAttributeColumn(formXml, message.parentAttrName, message.colName);
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'expandAttributeType' && message.nodeKey && message.refType) {
				const refType = String(message.refType).trim();
				let children = mdoRefChildrenCache.get(refType);
				if (!children) {
					children = isEdtForm ? await readRefChildrenByType(edtSrcRoot, refType) : [];
					mdoRefChildrenCache.set(refType, children);
				}
				postToFormWebview({
					type: 'attributeTypeExpanded',
					nodeKey: message.nodeKey,
					refType,
					children,
				});
				return;
			}
			if (message?.type === 'moveFormItem' && message.itemName && (message.direction === 'up' || message.direction === 'down')) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = moveEdtFormItem(formXml, message.itemName, message.direction);
					if (updatedXml !== formXml) {
						await writeFormXmlWithUndo(updatedXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(message.itemName);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'reparentFormItem' && message.itemName && message.target) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = reparentEdtFormItem(formXml, message.itemName, message.target);
					if (updatedXml !== formXml) {
						await writeFormXmlWithUndo(updatedXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(message.itemName);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'addFormItem' && message.kind) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const itemName = suggestEdtFormItemName(formXml, message.kind, message.dataPath?.split('.').pop());
					const updatedXml = addEdtFormItem(formXml, {
						kind: message.kind,
						name: itemName,
						parentName: message.parentName,
						afterItemName: message.afterItemName,
						dataPath: message.dataPath,
						fieldType: message.fieldType,
						additionType: message.additionType,
						isDynamicList: message.isDynamicList,
					});
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent(itemName);
					if (message.kind === 'Table' && message.dataPath) {
						const resolved = await resolveTableSourceColumns(content.attributes ?? [], message.dataPath, edtSrcRoot);
						if (resolved.columns.length > 0) {
							postToFormWebview({
								type: 'promptAddTableColumns',
								payload: {
									tableName: itemName,
									dataPath: message.dataPath,
									sourceKind: resolved.sourceKind,
									sourceLabel: resolved.sourceLabel,
									columnCount: resolved.columns.length,
									replaceExisting: false,
								},
							});
						}
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'dropAttributeToFormItems' && message.dataPath) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const tableCheck = await resolveTableSourceColumns(content.attributes ?? [], message.dataPath, edtSrcRoot);
					const isTabularSource = tableCheck.sourceKind !== 'None';
					const kind: AddFormItemKind = isTabularSource ? 'Table' : 'Field';
					const baseName = message.attrName || message.dataPath.split('.').pop() || 'Элемент';
					const itemName = suggestEdtFormItemName(formXml, kind, baseName);
					const fieldType = isTabularSource
						? undefined
						: getDefaultFieldTypeForDataType(message.attrTypes ?? [], false);
					const updatedXml = addEdtFormItem(formXml, {
						kind,
						name: itemName,
						parentName: message.parentName,
						afterItemName: message.afterItemName,
						dataPath: message.dataPath,
						fieldType,
						isDynamicList: tableCheck.sourceKind === 'DynamicList',
					});
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent(itemName);
					if (isTabularSource && tableCheck.columns.length > 0) {
						postToFormWebview({
							type: 'promptAddTableColumns',
							payload: {
								tableName: itemName,
								dataPath: message.dataPath,
								sourceKind: tableCheck.sourceKind,
								sourceLabel: tableCheck.sourceLabel,
								columnCount: tableCheck.columns.length,
								replaceExisting: false,
							},
						});
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'promptAddTableColumnsCheck' && message.tableName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const tableItem = findItemByName(content.items ?? [], message.tableName);
				const dataPath = message.tableDataPath || tableItem?.dataPath || '';
				if (!dataPath) {
					void vscode.window.showWarningMessage(`У таблицы «${message.tableName}» не указан «Путь к данным».`);
					return;
				}
				const resolved = await resolveTableSourceColumns(content.attributes ?? [], dataPath, edtSrcRoot);
				if (resolved.columns.length === 0) {
					void vscode.window.showInformationMessage(
						`Для источника «${dataPath}» нет полей/колонок для добавления (проверьте запрос динамического списка или колонки таблицы).`
					);
					return;
				}
				postToFormWebview({
					type: 'promptAddTableColumns',
					payload: {
						tableName: message.tableName,
						dataPath,
						sourceKind: resolved.sourceKind,
						sourceLabel: resolved.sourceLabel,
						columnCount: resolved.columns.length,
						replaceExisting: message.replaceExisting === true,
					},
				});
				return;
			}
			if (message?.type === 'addTableColumns' && message.tableName && message.tableDataPath) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const resolved = await resolveTableSourceColumns(
						content.attributes ?? [],
						message.tableDataPath,
						edtSrcRoot
					);
					if (resolved.columns.length === 0) {
						return;
					}
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const colRes = replaceEdtTableColumns(
						formXml,
						message.tableName,
						message.tableDataPath,
						resolved.columns,
						{
							isDynamicList: resolved.sourceKind === 'DynamicList',
							clearExistingNonGroups: message.replaceExisting === true,
						}
					);
					if (colRes.xml !== formXml) {
						await writeFormXmlWithUndo(colRes.xml, formXml);
						content = await reloadContentFromXml(colRes.xml);
						await pushUpdatedContent(message.tableName);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'deleteFormItem' && message.itemName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const answer = await vscode.window.showWarningMessage(
					`Удалить элемент формы «${message.itemName}»?`,
					{ modal: true },
					'Удалить'
				);
				if (answer !== 'Удалить') {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = deleteEdtFormItem(formXml, message.itemName);
					await writeFormXmlWithUndo(updatedXml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'moveFormCommand' && message.commandName && (message.direction === 'up' || message.direction === 'down')) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = moveEdtFormCommand(formXml, message.commandName, message.direction);
					if (updatedXml !== formXml) {
						await writeFormXmlWithUndo(updatedXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'addButtonForCommand' && message.commandName) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const res = addEdtButtonForCommand(formXml, {
						commandName: message.commandName,
						title: message.title,
						dataPath: message.dataPath,
						targetContainerName: message.targetContainerName,
						targetAuxTag: message.targetAuxTag,
						ownerItemName: message.ownerItemName,
						afterItemName: message.afterItemName,
						index: typeof message.index === 'number' ? message.index : undefined,
					});
					await writeFormXmlWithUndo(res.xml, formXml);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent(res.buttonName);
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'moveFormAttribute' && message.attrName && (message.direction === 'up' || message.direction === 'down')) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = moveEdtFormAttribute(formXml, message.attrName, message.direction);
					if (updatedXml !== formXml) {
						await writeFormXmlWithUndo(updatedXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (
				message?.type === 'moveFormAttributeColumn' &&
				message.parentAttrName &&
				message.colName &&
				(message.direction === 'up' || message.direction === 'down')
			) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const updatedXml = moveEdtFormAttributeColumn(formXml, message.parentAttrName, message.colName, message.direction);
					if (updatedXml !== formXml) {
						await writeFormXmlWithUndo(updatedXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'validateForm') {
				if (!isEdtForm) {
					postToFormWebview({ type: 'formValidationResult', ok: true, issues: [] });
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					let moduleBslText: string | undefined;
					try {
						moduleBslText = await fs.readFile(params.moduleFsPath, 'utf8');
					} catch {
						moduleBslText = undefined;
					}
					const knownObjectAttributes: string[] = [];
					const struct = titles.structure;
					if (struct) {
						for (const a of struct.attributes ?? []) {
							if (a.name) {
								knownObjectAttributes.push(a.name);
							}
						}
						for (const name of Object.keys(struct.childSynonyms ?? {})) {
							knownObjectAttributes.push(name);
						}
						for (const name of Object.keys(struct.standardAttributeSynonyms ?? {})) {
							knownObjectAttributes.push(name);
						}
						for (const ts of struct.tabularSections ?? []) {
							if (!ts.name) {
								continue;
							}
							knownObjectAttributes.push(ts.name);
							for (const col of ts.attributes ?? []) {
								if (col.name) {
									knownObjectAttributes.push(`${ts.name}.${col.name}`);
								}
							}
							for (const std of Object.keys(ts.standardAttributeSynonyms ?? {})) {
								knownObjectAttributes.push(`${ts.name}.${std}`);
							}
						}
					}
					const result = validateEdtForm(formXml, {
						moduleBslText,
						knownObjectAttributes: knownObjectAttributes.length > 0 ? knownObjectAttributes : undefined,
					});
					postToFormWebview({
						type: 'formValidationResult',
						ok: result.ok,
						issues: result.issues,
					});
				} catch (e) {
					postToFormWebview({
						type: 'formValidationResult',
						ok: false,
						issues: [
							{
								code: 'invalid-hierarchy',
								severity: 'error',
								message: e instanceof Error ? e.message : String(e),
								targetKind: 'form',
							},
						],
					});
				}
				return;
			}
			if (message?.type === 'undoFormEdit') {
				if (!isEdtForm || readonlyReason !== undefined || undoStack.length === 0) {
					return;
				}
				try {
					const prevXml = undoStack.pop()!;
					const currentXml = lastFormXml || (await fs.readFile(params.formXmlFsPath, 'utf8'));
					redoStack.push(currentXml);
					if (redoStack.length > MAX_FORM_HISTORY_STEPS) {
						redoStack.shift();
					}
					await fs.writeFile(params.formXmlFsPath, prevXml, 'utf8');
					content = await reloadContentFromXml(prevXml);
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'redoFormEdit') {
				if (!isEdtForm || readonlyReason !== undefined || redoStack.length === 0) {
					return;
				}
				try {
					const nextXml = redoStack.pop()!;
					const currentXml = lastFormXml || (await fs.readFile(params.formXmlFsPath, 'utf8'));
					undoStack.push(currentXml);
					if (undoStack.length > MAX_FORM_HISTORY_STEPS) {
						undoStack.shift();
					}
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
					content = await reloadContentFromXml(nextXml);
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'saveFormModule') {
				await saveFormModuleIfDirty();
				return;
			}
			if (message?.type === 'confirmCreateHandler') {
				const stored = message.requestId ? pendingHandlerRequests.get(message.requestId) : undefined;
				if (message.requestId) {
					pendingHandlerRequests.delete(message.requestId);
				}
				const handlerName = (message.handlerName ?? stored?.handlerName ?? '').trim();
				if (!handlerName) {
					return;
				}
				const evName = (message.eventName ?? stored?.eventName ?? 'Command').trim();
				const item = message.itemName ? findItemByName(content.items ?? [], message.itemName) : undefined;
				const spec = message.isCommand || stored?.isCommand ? undefined : getEventSpec(evName, item?.type ?? message.itemType ?? stored?.itemType);
				const effectiveReq: PendingHandlerRequest = stored
					? {
							...stored,
							handlerName,
							eventName: evName,
						}
					: {
							handlerName,
							eventName: evName,
							params: spec?.params ?? (message.isCommand ? ['Команда'] : message.itemName ? ['Элемент'] : []),
							targetRegion: selectFormHandlerRegion({
								kind: message.isCommand ? 'command' : message.itemName ? 'itemEvent' : 'formEvent',
								itemType: message.itemType ?? item?.type,
								tableName: message.tableName,
							}),
							bindKind: 'none',
							itemId: item?.id,
							itemName: message.itemName ?? item?.name,
							itemType: message.itemType ?? item?.type,
							tableName: message.tableName,
							isCommand: message.isCommand,
						};
				await executeCreateHandler(
					effectiveReq,
					message.executionMode ?? 'atClient',
					message.cfeCallType,
					message.openBeside !== false
				);
				return;
			}
			if (message?.type === 'openCommandPicker') {
				await ensureGlobalCommandsLoaded();
				postToFormWebview(
					buildCommandPickerPayload(
						message.key ?? 'CommandName',
						message.currentValue ?? message.value ?? ''
					)
				);
				return;
			}
			if (message?.type === 'openPicturePicker') {
				postToFormWebview(
					await buildPicturePickerPayload(
						message.key ?? 'Picture',
						message.currentValue ?? message.value ?? ''
					)
				);
				return;
			}
			if (message?.type === 'palettePreview' && message.edits) {
				if (activePreview) {
					try {
						const nextState = await activePreview(message.edits);
						if (nextState) {
							postToFormWebview({ type: 'paletteRebuilt', state: nextState, edits: message.edits });
						}
					} catch {
						// ignore transient preview failures
					}
				}
				return;
			}
			if (message?.type === 'applyPaletteEdits' && message.edits) {
				if (!activeApply) {
					postToFormWebview({ type: 'paletteApplied', ok: false, error: 'Свойства только для чтения' });
					return;
				}
				try {
					const nextState = await activeApply(message.edits);
					postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
				} catch (e) {
					postToFormWebview({
						type: 'paletteApplied',
						ok: false,
						error: e instanceof Error ? e.message : String(e),
					});
				}
				return;
			}
			if (message?.type === 'paletteEventAction' && typeof message.key === 'string') {
				if (activeEventAction) {
					try {
						const nextState = await activeEventAction(message.key, message.handler ?? '');
						if (nextState) {
							postToFormWebview({ type: 'paletteApplied', ok: true, state: nextState });
						}
					} catch (e) {
						postToFormWebview({
							type: 'paletteApplied',
							ok: false,
							error: e instanceof Error ? e.message : String(e),
						});
					}
				}
				return;
			}
			if (message?.type === 'openProperties') {
				if (message.item) {
					showProperties(message.item);
				}
				postToFormWebview({ type: 'focusPaletteRow', key: 'name' });
				return;
			}
			if (message?.type === 'openConditionalAppearanceModal') {
				await sendOpenConditionalAppearanceModal(message.ruleIndex ?? 0);
				return;
			}
			if (message?.type === 'saveConditionalAppearance' && message.conditionalAppearance) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					await writeFormConditionalAppearance(params.formXmlFsPath, message.conditionalAppearance);
					content = await reloadContentFromDisk();
					await pushUpdatedContent();
					if (lastPaletteIsFormRoot) {
						await showFormRootPalette();
					}
					postToFormWebview({ type: 'conditionalAppearanceSaved', ok: true });
				} catch (e) {
					const errText = e instanceof Error ? e.message : String(e);
					postToFormWebview({ type: 'conditionalAppearanceSaved', ok: false, error: errText });
					void vscode.window.showErrorMessage(errText);
				}
				return;
			}
			if (message?.type === 'mutateCommandInterface' && message.mutation) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					ciAvailableRequested = true;
					const formXml = lastFormXml || (await fs.readFile(params.formXmlFsPath, 'utf8'));
					const res = applyCommandInterfaceMutation(formXml, message.mutation);
					if (res.changed) {
						await writeFormXmlWithUndo(res.xml, formXml);
						content = await reloadContentFromXml(res.xml);
						await pushUpdatedContent();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'cfeBorrowEntity' && message.entityKind && message.name) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const basePath = content.extensionInfo?.baseFormPath;
					if (!basePath) {
						throw new Error('Базовая форма (BaseForm/Form.form) не найдена для заимствования.');
					}
					const [formXml, baseFormXml] = await Promise.all([
						fs.readFile(params.formXmlFsPath, 'utf8'),
						fs.readFile(basePath, 'utf8'),
					]);
					const nextXml = await borrowEntity(formXml, baseFormXml, message.entityKind, message.name, {
						mdoPath: content.extensionInfo?.objectMdoPath,
						formName: content.extensionInfo?.formName,
					});
					if (nextXml !== formXml) {
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(message.entityKind === 'item' ? message.name : undefined);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'cfeResetEntity' && message.entityKind && message.name) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const basePath = content.extensionInfo?.baseFormPath;
					if (!basePath) {
						throw new Error('Базовая форма (BaseForm/Form.form) не найдена для сброса.');
					}
					const [formXml, baseFormXml] = await Promise.all([
						fs.readFile(params.formXmlFsPath, 'utf8'),
						fs.readFile(basePath, 'utf8'),
					]);
					const nextXml = resetEntity(formXml, baseFormXml, message.entityKind, message.name);
					if (nextXml !== formXml) {
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent(message.entityKind === 'item' ? message.name : undefined);
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'cfeUnadoptEntity' && message.entityKind && message.name) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					let baseFormXml: string | undefined;
					if (content.extensionInfo?.baseFormPath) {
						try {
							baseFormXml = await fs.readFile(content.extensionInfo.baseFormPath, 'utf8');
						} catch {
							baseFormXml = undefined;
						}
					}
					const nextXml = unadoptEntity(formXml, message.entityKind, message.name, { baseFormXml });
					if (nextXml !== formXml) {
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await reloadFromLastFormXml();
						await pushUpdatedContent();
						clearPalette();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'cfeSetCallType' && message.entityKind && message.targetName && message.callType) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const validCallTypes = new Set<CfeCallType>(['Before', 'After', 'Override', 'ChangeAndValidate']);
				if (!validCallTypes.has(message.callType as CfeCallType)) {
					void vscode.window.showErrorMessage(`Некорректный тип вызова CFE: ${String(message.callType)}`);
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const modKind = await ensureBslModuleFile(params.moduleFsPath);
					const moduleText = modKind === 'binary' ? '' : await fs.readFile(params.moduleFsPath, 'utf8');
					const res = setCallType({
						formXml,
						moduleBslText: moduleText,
						entityKind: message.entityKind === 'command' ? 'command' : 'event',
						targetName: message.targetName,
						eventOrAction: message.eventOrAction ?? message.targetName,
						handlerName: message.handlerName,
						callType: message.callType,
					});
					if (res.formChanged) {
						await writeFormXmlWithUndo(res.formXml, formXml);
					}
					if (res.bslChanged && modKind !== 'binary') {
						await fs.writeFile(params.moduleFsPath, res.moduleBslText, 'utf8');
					}
					moduleHandlers = await readModuleHandlers(params.moduleFsPath);
					content = await reloadFromLastFormXml();
					await pushUpdatedContent();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'openBaseForm') {
				const basePath = content.extensionInfo?.baseFormPath;
				if (!basePath) {
					void vscode.window.showInformationMessage('Базовая форма не найдена на диске.');
					return;
				}
				await openFormViewer(context, {
					...params,
					formXmlFsPath: basePath,
					moduleFsPath: path.join(path.dirname(basePath), 'Module.bsl'),
					title: `${params.title} [Базовая]`,
				});
				return;
			}
			if (message?.type === 'setFormLayoutPreset') {
				const preset: FormEditorLayoutPreset = message.preset === 'edt-classic' ? 'edt-classic' : 'studio';
				await updateFormLayoutPreset(preset);
				currentUiTheme = readAgyUiThemeConfig();
				latestViewModel = { ...latestViewModel, uiTheme: currentUiTheme };
				return;
			}
			if (message?.type === 'requestTypeCatalog') {
				try {
					const loaded = await ensureTypeCatalogLoaded();
					postToFormWebview({ type: 'typeCatalogLoaded', typeCatalog: loaded });
				} catch {
					postToFormWebview({ type: 'typeCatalogLoaded', typeCatalog: undefined });
				}
				return;
			}
			if (message?.type === 'requestGlobalCommands') {
				try {
					const loaded = await ensureGlobalCommandsLoaded();
					postToFormWebview({ type: 'globalCommandsLoaded', globalCommands: loaded });
				} catch {
					postToFormWebview({ type: 'globalCommandsLoaded', globalCommands: undefined });
				}
				return;
			}
			if (message?.type === 'requestCommandInterfaceAvailable') {
				ciAvailableRequested = true;
				try {
					const formXml = lastFormXml || (await fs.readFile(params.formXmlFsPath, 'utf8'));
					let commandsSnapshot = edtSrcRoot
						? WorkspaceMetadataIndexHost.tryGetCommandsSnapshot(edtSrcRoot)
						: undefined;
					if (!commandsSnapshot && edtSrcRoot) {
						try {
							const idx = await resolveWorkspaceIndex();
							if (idx) {
								const snap = await idx.getCatalogSnapshot();
								const targetKey = path.resolve(edtSrcRoot).toLowerCase();
								const src = snap.sources.find(
									(s) =>
										s.metadataRootRelativePath &&
										path.resolve(snap.projectRoot, s.metadataRootRelativePath).toLowerCase() === targetKey
								);
								commandsSnapshot = await idx.getCommandsIndex(src?.id ?? 'main');
							}
						} catch {
							commandsSnapshot = undefined;
						}
					}
					const nextCi = await parseCommandInterfaceForForm(formXml, content.attributes, true, commandsSnapshot);
					content = { ...content, ...(nextCi ? { commandInterface: nextCi } : {}) };
					latestViewModel = { ...latestViewModel, content };
					postToFormWebview({
						type: 'commandInterfaceAvailableLoaded',
						commandInterface: content.commandInterface,
					});
				} catch {
					postToFormWebview({
						type: 'commandInterfaceAvailableLoaded',
						commandInterface: content.commandInterface,
					});
				}
				return;
			}
			if (message?.type === 'copyName') {
				if (message.name) {
					await vscode.env.clipboard.writeText(message.name);
				}
			}
		},
		undefined,
		context.subscriptions
	);
	const themeDisposable = onDidChangeAnyTheme((nextTheme) => {
		currentUiTheme = nextTheme;
		latestViewModel = { ...latestViewModel, uiTheme: nextTheme };
		postToFormWebview({ type: 'agyThemeChanged', uiTheme: nextTheme });
	});
	panel.onDidDispose(() => {
		isPanelDisposed = true;
		pendingWebviewMessages.length = 0;
		themeDisposable.dispose();
	}, undefined, context.subscriptions);

	try {
		panel.webview.html = await loadFormViewerHtml(panel.webview, context.extensionUri, {
			title: params.title,
			formTitle: content.title ?? '',
			uiTheme: currentUiTheme,
		});
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		formLog.error(`шаблон формы: ${reason}`);
		void vscode.window.showErrorMessage('Не удалось загрузить просмотр формы.');
		panel.dispose();
	}
}

/**
 * Формирует словарь отображаемых заголовков кнопок по их ссылочным именам команд:
 * `Form.StandardCommand.*`, `Form.Item.StandardCommand.*`, `Form.Command.*` и `Command.*`.
 */
export function commandTitles(
	structure: OwnerStructureDto,
	formCommands: readonly { name?: string; title?: string }[] = [],
	standardCommands: Record<string, string> = {},
	tableCommands: Record<string, string> = {}
): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [cmdName, text] of Object.entries(standardCommands)) {
		result[`Form.StandardCommand.${cmdName}`] = text;
	}
	for (const [cmdName, text] of Object.entries(tableCommands)) {
		result[`Form.Item.StandardCommand.${cmdName}`] = text;
	}
	for (const cmd of formCommands) {
		if (cmd.name && cmd.title) {
			result[`Form.Command.${cmd.name}`] = cmd.title;
		}
	}
	for (const [cmdName, synonym] of Object.entries(structure.commandSynonyms ?? {})) {
		result[`Command.${cmdName}`] = synonym;
	}
	return result;
}

/**
 * Возвращает список ссылочных имён стандартных команд, прижимаемых к правому краю панели.
 */
export function commandsAtRight(standardCommands: StandardCommandsDto = {}): string[] {
	return (standardCommands.atRight ?? []).map((cmdName) => `Form.StandardCommand.${cmdName}`);
}

/**
 * Определяет вид объекта главного реквизита формы (без префиксов `cfg:` / `v8:` и имени объекта).
 */
export function mainAttributeKind(content: FormContentDto): string {
	const rawType = content.attributes?.find((attr) => attr.main)?.type?.types?.[0] ?? '';
	let bare = rawType;
	if (bare.startsWith('cfg:')) {
		bare = bare.slice(4);
	} else if (bare.startsWith('v8:')) {
		bare = bare.slice(3);
	}
	const sepIndex = bare.indexOf('.');
	return sepIndex < 0 ? bare : bare.slice(0, sepIndex);
}

/**
 * Вычисляет кнопки автозаполнения командной панели формы с исключением уже размещённых
 * на форме стандартных команд и проверкой наличия справки у объекта-владельца.
 */
export function autoCommandBarButtons(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {},
	ownerHasHelpFlag: boolean | undefined = undefined
): StandardCommandDto[] {
	const attrKind = mainAttributeKind(content);
	const defaults = standardCommands.autoCommandBar?.[attrKind] ?? [];
	const alreadyPlaced = collectPlacedStandardCommands(content.items ?? []);
	return defaults
		.filter((btn) => !btn.command || !alreadyPlaced.has(btn.command))
		.filter((btn) => btn.command !== 'Help' || ownerHasHelpFlag !== false || attrKind === 'DynamicList');
}

/**
 * Полный перечень стандартных команд формы с отметкой `onForm` для дерева команд.
 */
export function allStandardCommandButtons(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {},
	ownerHasHelpFlag: boolean | undefined = undefined
): StandardCommandDto[] {
	const attrKind = mainAttributeKind(content);
	const defaults = standardCommands.autoCommandBar?.[attrKind] ?? [];
	const alreadyPlaced = collectPlacedStandardCommands(content.items ?? []);
	return defaults
		.filter((btn) => btn.command !== 'Help' || ownerHasHelpFlag !== false || attrKind === 'DynamicList')
		.map((btn) => ({
			...btn,
			onForm: Boolean(btn.command && alreadyPlaced.has(btn.command)),
		}));
}

async function detectOwnerHelpPresence(objectMdoPath: string | undefined): Promise<boolean | undefined> {
	if (!objectMdoPath) {
		return undefined;
	}
	const helpDir = helpDirectoryOf(objectMdoPath);
	try {
		return (await fs.stat(helpDir)).isDirectory();
	} catch {
		return false;
	}
}

/** Проверяет, определён ли стандартный набор команд панели для главного реквизита формы. */
export function knowsAutoCommandBar(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {}
): boolean {
	return Boolean(standardCommands.autoCommandBar?.[mainAttributeKind(content)]);
}

/**
 * Строит карту видов данных для таблиц формы (`DynamicList` / `ObjectTablePart`).
 */
export function tableDataKinds(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string> {
	const kinds: Record<string, string> = {};
	for (const attr of formAttributes) {
		if (attr.name && attr.type?.types?.some((t) => normalizeEdtTypeName(t) === 'DynamicList')) {
			kinds[attr.name] = 'DynamicList';
		}
	}
	const mainAttr = formAttributes.find((attr) => attr.name === mainAttribute);
	if (!mainAttribute || !isMainAttributeMatchingOwner(mainAttr, structure)) {
		return kinds;
	}
	for (const ts of structure.tabularSections ?? []) {
		if (ts.name) {
			kinds[`${mainAttribute}.${ts.name}`] = 'ObjectTablePart';
		}
	}
	return kinds;
}

function collectPlacedStandardCommands(items: readonly FormItemDto[]): Set<string> {
	const names = new Set<string>();
	const visit = (nodes: readonly FormItemDto[]): void => {
		for (const node of nodes) {
			const cmdRef = node.properties?.CommandName ?? '';
			if (cmdRef.startsWith('Form.StandardCommand.')) {
				names.add(cmdRef.slice('Form.StandardCommand.'.length));
			} else if (cmdRef.startsWith('StandardCommand.')) {
				names.add(cmdRef.slice('StandardCommand.'.length));
			}
			if (node.items?.length) {
				visit(node.items);
			}
		}
	};
	visit(items);
	return names;
}

async function readModuleHandlers(moduleFsPath: string): Promise<string[]> {
	try {
		const source = await fs.readFile(moduleFsPath, 'utf8');
		return extractBslProcedureNames(source);
	} catch {
		return [];
	}
}

export interface OwnerAttributeNode {
	readonly name: string;
	readonly displayName?: string;
	readonly synonym?: string;
	readonly type?: string;
	readonly refType?: string;
	readonly expandable?: boolean;
	readonly kind: 'standard' | 'attribute' | 'tabularSection';
	readonly children?: readonly OwnerAttributeNode[];
}

export function buildOwnerAttributeTree(
	structure: OwnerStructureDto,
	mainAttribute: string,
	ownerType?: string
): Record<string, OwnerAttributeNode[]> {
	if (!mainAttribute) {
		return {};
	}
	const nodes: OwnerAttributeNode[] = [];
	for (const [stdName, synonym] of Object.entries(structure.standardAttributeSynonyms ?? {})) {
		const info = resolveStandardAttributeDisplay(stdName, synonym, ownerType);
		nodes.push({
			name: stdName,
			displayName: info.displayName,
			synonym: info.synonym,
			type: info.type,
			...(info.refType ? { refType: info.refType, expandable: true } : {}),
			kind: 'standard',
		});
	}
	for (const attr of structure.attributes ?? []) {
		if (!attr.name) {
			continue;
		}
		const types = attr.type?.types ?? [];
		const refType = resolveExpandableRefType(types);
		nodes.push({
			name: attr.name,
			synonym: attr.synonym,
			type: formatEdtTypesSummary(types),
			...(refType ? { refType, expandable: true } : {}),
			kind: 'attribute',
		});
	}
	for (const section of structure.tabularSections ?? []) {
		if (!section.name) {
			continue;
		}
		const children: OwnerAttributeNode[] = [];
		for (const [stdName, synonym] of Object.entries(section.standardAttributeSynonyms ?? {})) {
			const info = resolveStandardAttributeDisplay(stdName, synonym);
			children.push({
				name: stdName,
				displayName: info.displayName,
				synonym: info.synonym,
				type: info.type,
				kind: 'standard',
			});
		}
		for (const col of section.attributes ?? []) {
			if (!col.name) {
				continue;
			}
			const colTypes = col.type?.types ?? [];
			const colRefType = resolveExpandableRefType(colTypes);
			children.push({
				name: col.name,
				synonym: col.synonym,
				type: formatEdtTypesSummary(colTypes),
				...(colRefType ? { refType: colRefType, expandable: true } : {}),
				kind: 'attribute',
			});
		}
		nodes.push({
			name: section.name,
			synonym: section.synonym,
			type: 'Табличная часть',
			kind: 'tabularSection',
			children,
		});
	}
	return nodes.length > 0 ? { [mainAttribute]: nodes } : {};
}

function edtStructureToOwnerStructure(md: MdObjectStructureDto): OwnerStructureDto {
	return {
		internalName: md.internalName,
		attributes: md.attributes.map((a) => ({
			name: a.name,
			synonym: a.synonym,
			type: a.type ? { types: a.type.split(',').map((s) => s.trim()).filter(Boolean) } : undefined,
		})),
		childSynonyms: md.childSynonyms,
		tabularSections: md.tabularSections.map((ts) => ({
			name: ts.name,
			synonym: ts.synonym,
			attributes: ts.attributes.map((col) => ({
				name: col.name,
				synonym: col.synonym,
				type: col.type ? { types: col.type.split(',').map((s) => s.trim()).filter(Boolean) } : undefined,
			})),
			standardAttributeSynonyms: ts.standardAttributeSynonyms,
		})),
		standardAttributeSynonyms: md.standardAttributeSynonyms,
		commandSynonyms: md.commandSynonyms,
	};
}

const MAX_OBJECT_STRUCTURE_CACHE = 64;
const objectStructureCache = new Map<string, { readonly size: number; readonly mtimeMs: number; readonly value: MdObjectStructureDto }>();

async function readCachedEdtObjectStructure(objectXmlPath: string): Promise<MdObjectStructureDto> {
	try {
		const st = await fs.stat(objectXmlPath);
		const cached = objectStructureCache.get(objectXmlPath);
		if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
			// LRU refresh
			objectStructureCache.delete(objectXmlPath);
			objectStructureCache.set(objectXmlPath, cached);
			return cached.value;
		}
		const parsed = readEdtObjectStructure(objectXmlPath);
		if (objectStructureCache.size >= MAX_OBJECT_STRUCTURE_CACHE) {
			const oldest = objectStructureCache.keys().next().value;
			if (oldest !== undefined) {
				objectStructureCache.delete(oldest);
			}
		}
		objectStructureCache.set(objectXmlPath, { size: st.size, mtimeMs: st.mtimeMs, value: parsed });
		return parsed;
	} catch {
		return readEdtObjectStructure(objectXmlPath);
	}
}

async function loadTitles(
	params: OpenFormViewerParams,
	content: FormContentDto
): Promise<{
	dataPaths: Record<string, string>;
	types: Record<string, string[]>;
	ownerAttributeTree: Record<string, OwnerAttributeNode[]>;
	commands: Record<string, string>;
	commandsAtRight: string[];
	autoCommandBar: StandardCommandDto[];
	allStandardCommands: StandardCommandDto[];
	standardCommands: StandardCommandsDto;
	ownerHasHelp?: boolean;
	tableCommandBar: Record<string, StandardCommandDto[]>;
	tableKinds: Record<string, string>;
	autoCommandBarKnown: boolean;
	structure?: OwnerStructureDto;
}> {
	const ownerMdoPath = formOwnerFileOf(params.formXmlFsPath);
	const mainAttr = content.attributes?.find((attr) => attr.main);
	const mainName = mainAttr?.name ?? '';
	const attributes = content.attributes ?? [];
	const commands = content.commands ?? [];
	let ownerStruct: OwnerStructureDto = {};
	if (ownerMdoPath) {
		try {
			ownerStruct = edtStructureToOwnerStructure(await readCachedEdtObjectStructure(ownerMdoPath));
		} catch {
			formLog.warn('форма: структура объекта EDT не прочитана, подписи останутся именами элементов');
		}
	}
	const stdCatalog = buildNativeStandardCommandsDto();
	const hasHelp = await detectOwnerHelpPresence(ownerMdoPath);
	return {
		dataPaths: dataPathTitles(ownerStruct, mainName, attributes),
		types: dataPathTypes(ownerStruct, mainName, attributes),
		ownerAttributeTree: isMainAttributeMatchingOwner(mainAttr, ownerStruct)
			? buildOwnerAttributeTree(ownerStruct, mainName, mainAttr?.type?.types?.[0])
			: {},
		commands: commandTitles(ownerStruct, commands, stdCatalog.labels ?? {}, stdCatalog.tableLabels ?? {}),
		commandsAtRight: commandsAtRight(stdCatalog),
		autoCommandBar: autoCommandBarButtons(content, stdCatalog, hasHelp),
		allStandardCommands: allStandardCommandButtons(content, stdCatalog, hasHelp),
		standardCommands: stdCatalog,
		ownerHasHelp: hasHelp,
		tableCommandBar: stdCatalog.tableCommandBar ?? {},
		tableKinds: tableDataKinds(ownerStruct, mainName, attributes),
		autoCommandBarKnown: knowsAutoCommandBar(content, stdCatalog),
		structure: ownerStruct,
	};
}

function pickNonEmpty(value: string | undefined): string | undefined {
	return value !== undefined && value !== '' ? value : undefined;
}

function normalizeFormItem(rawItem: FormItemDto): FormItemDto {
	const props = rawItem.properties ?? {};
	const width = pickNonEmpty(rawItem.width) ?? (props.Width && props.Width !== '0' ? props.Width : undefined);
	const height = pickNonEmpty(rawItem.height) ?? (props.Height && props.Height !== '0' ? props.Height : undefined);
	const visible =
		rawItem.visible ??
		(props.Visible !== undefined && props.Visible !== '' ? props.Visible !== 'false' : undefined);
	const enabled =
		rawItem.enabled ??
		(props.Enabled !== undefined && props.Enabled !== '' ? props.Enabled !== 'false' : undefined);
	const readOnly =
		rawItem.readOnly ??
		(props.ReadOnly !== undefined && props.ReadOnly !== '' ? props.ReadOnly === 'true' : undefined);
	return {
		...rawItem,
		group: pickNonEmpty(rawItem.group) ?? pickNonEmpty(props.Group),
		representation: pickNonEmpty(rawItem.representation) ?? pickNonEmpty(props.Representation),
		showTitle: pickNonEmpty(rawItem.showTitle) ?? pickNonEmpty(props.ShowTitle),
		titleLocation: pickNonEmpty(rawItem.titleLocation) ?? pickNonEmpty(props.TitleLocation),
		width,
		height,
		horizontalStretch: pickNonEmpty(rawItem.horizontalStretch) ?? pickNonEmpty(props.HorizontalStretch),
		verticalStretch: pickNonEmpty(rawItem.verticalStretch) ?? pickNonEmpty(props.VerticalStretch),
		visible,
		enabled,
		readOnly,
		objectBelonging:
			pickNonEmpty(rawItem.objectBelonging) ??
			pickNonEmpty(props.objectBelonging) ??
			pickNonEmpty(props.ObjectBelonging),
		items: rawItem.items?.map(normalizeFormItem),
	};
}

/** Приводит дерево элементов формы к нормализованной модели раскладки. */
export function normalizeFormContent(rawContent: FormContentDto): FormContentDto {
	return {
		...rawContent,
		items: rawContent.items?.map(normalizeFormItem),
	};
}

async function readFormContentWithXml(formXmlFsPath: string): Promise<{ content: FormContentDto; formXml: string }> {
	const parsed = await parseEdtFormFileWithXml(formXmlFsPath, {
		parseListSettings: (dcssXml) => parseDynamicListSettingsXml(dcssXml),
	});
	return {
		content: normalizeFormContent(parsed.dto as FormContentDto),
		formXml: parsed.formXml,
	};
}

async function parseFormContentFromXml(formXmlFsPath: string, xmlText: string): Promise<FormContentDto> {
	const parsedDto = await parseEdtFormXmlWithSiblings(formXmlFsPath, xmlText, {
		parseListSettings: (dcssXml) => parseDynamicListSettingsXml(dcssXml),
	});
	return normalizeFormContent(parsedDto as FormContentDto);
}

function findItemById(items: readonly FormItemDto[], targetId: string): FormItemDto | undefined {
	for (const node of items) {
		if (node.id === targetId) {
			return node;
		}
		if (node.items?.length) {
			const nested = findItemById(node.items, targetId);
			if (nested) {
				return nested;
			}
		}
	}
	return undefined;
}

function findItemByName(items: readonly FormItemDto[], targetName: string): FormItemDto | undefined {
	for (const node of items) {
		if (node.name === targetName) {
			return node;
		}
		if (node.items?.length) {
			const nested = findItemByName(node.items, targetName);
			if (nested) {
				return nested;
			}
		}
	}
	return undefined;
}

const ELEMENT_TYPE_TITLES: Readonly<Record<string, string>> = {
	UsualGroup: 'Группа',
	ColumnGroup: 'Группа колонок',
	Pages: 'Страницы',
	Page: 'Страница',
	InputField: 'Поле ввода',
	LabelField: 'Поле надписи',
	LabelDecoration: 'Надпись',
	PictureDecoration: 'Картинка',
	CheckBoxField: 'Поле флажка',
	RadioButtonField: 'Поле переключателя',
	PictureField: 'Поле картинки',
	Table: 'Таблица',
	Button: 'Кнопка',
	ButtonGroup: 'Группа кнопок',
	CommandBar: 'Командная панель',
	AutoCommandBar: 'Командная панель',
	ContextMenu: 'Контекстное меню',
	Popup: 'Подменю',
	ExtendedTooltip: 'Расширенная подсказка',
	SearchStringAddition: 'Строка поиска',
	SearchControlAddition: 'Управление поиском',
	ViewStatusAddition: 'Состояние просмотра',
	CalendarField: 'Поле календаря',
	PlannerField: 'Поле планировщика',
	ProgressBarField: 'Индикатор',
	TrackBarField: 'Полоса регулирования',
	ChartField: 'Поле диаграммы',
	GanttChartField: 'Поле диаграммы Ганта',
	DendrogramField: 'Поле дендрограммы',
	GeographicalSchemaField: 'Поле географической схемы',
	GraphicalSchemaField: 'Поле графической схемы',
	FormattedDocumentField: 'Поле форматированного документа',
	HTMLDocumentField: 'Поле HTML-документа',
	SpreadSheetDocumentField: 'Поле табличного документа',
	PDFDocumentField: 'Поле PDF-документа',
	TextDocumentField: 'Поле текстового документа',
	PeriodField: 'Поле периода',
};

function mapPropertyControlKind(specKind: string): PropertyControlKind {
	if (specKind === 'boolean') {
		return 'boolean';
	}
	if (specKind === 'number') {
		return 'number';
	}
	if (specKind === 'enum') {
		return 'select';
	}
	if (specKind === 'localString' || specKind === 'formattedString') {
		return 'multiline';
	}
	return 'text';
}

function isPointWritableSpec(spec: FormItemPropertySpecDto): boolean {
	return spec.attribute !== true && spec.kind !== 'complex';
}

/**
 * Свойства элемента формы для встроенного инспектора «Свойства».
 *
 * Состав берём из словаря формата: в файле лежат только изменённые свойства, а показывать нужно
 * весь набор вида элемента - со значениями по умолчанию там, где в файле ничего нет.
 */
export interface FormItemPropertyOptions {
	readonly showAllEvents?: boolean;
	readonly moduleHandlers?: readonly string[];
	readonly isEdtForm?: boolean;
	readonly isDynamicListTable?: boolean;
	readonly isExtensionForm?: boolean;
}

const DYNAMIC_LIST_TABLE_EXT_PROPS = new Set([
	'AllowGettingCurrentRowURL',
	'AllowRootChoice',
	'AutoRefresh',
	'AutoRefreshPeriod',
	'ChoiceFoldersAndItems',
	'Period',
	'RestoreCurrentRow',
	'ShowRoot',
	'TopLevelParent',
	'UpdateOnDataChange',
	'UserSettingsGroup',
]);

const COLLAPSIBLE_ONLY_GROUP_PROPS = new Set([
	'Collapsed',
	'CollapsedRepresentationTitle',
	'CollapsedRepresentationItem',
	'ShowLeftMargin',
]);

const COLOR_PROPERTY_KEYS = new Set([
	'TextColor',
	'BackColor',
	'BorderColor',
	'TitleTextColor',
	'TitleBackColor',
	'FooterTextColor',
	'FooterBackColor',
	'MultipleValuesBackColor',
	'MultipleValuesTextColor',
	'HiddenStateTitleBackColor',
	'ButtonColor',
	'PictureColor',
]);

const FONT_PROPERTY_KEYS = new Set([
	'Font',
	'TitleFont',
	'FooterFont',
	'MultipleValuesFont',
]);

const PICTURE_PROPERTY_KEYS = new Set([
	'Picture',
	'HeaderPicture',
	'FooterPicture',
	'RowsPicture',
	'BackPicture',
	'ChoiceButtonPicture',
	'MultipleValuesPicture',
	'ValuesPicture',
]);

const FORMAT_PROPERTY_KEYS = new Set(['Format', 'EditFormat', 'HeaderFormat']);

const UNSUPPORTED_COMPLEX_ITEM_PROPS = new Set([
	'ExtendedTooltip',
	'ContextMenu',
	'AutoCommandBar',
	'SearchStringAddition',
	'ViewStatusAddition',
	'SearchControlAddition',
]);

function parseInlineTypesList(raw: string | undefined): string[] {
	if (!raw) {
		return [];
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return [];
	}
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			if (Array.isArray(parsed)) {
				return parsed.map((x) => String(x).trim()).filter(Boolean);
			}
			if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { types?: unknown }).types)) {
				return (parsed as { types: unknown[] }).types.map((x) => String(x).trim()).filter(Boolean);
			}
		} catch {
			// fallback below
		}
	}
	return trimmed
		.split(/[,;\r\n]+/)
		.map((s) => s.trim())
		.filter(Boolean);
}

export function formItemProperties(
	item: FormItemDto,
	dictionary?: FormItemPropertyDictionary,
	options?: FormItemPropertyOptions
): PropertyPaletteState {
	const written = item.properties ?? {};
	const adopted =
		isAdopted(item.objectBelonging ?? written.objectBelonging ?? written.ObjectBelonging) ||
		item.cfeState === 'adopted-unchanged' ||
		item.cfeState === 'adopted-modified';
	const isOwnExtension = item.cfeState === 'extension-own';
	const changedSet = item.userChangedProperties ? new Set(item.userChangedProperties) : undefined;
	const specs: FormItemPropertySpecDto[] = dictionary?.[item.type ?? ''] ??
		Object.keys(written).map((name) => ({ name, kind: 'string' }));

	const specDefault = (key: string): string | undefined => specs.find((s) => s.name === key)?.defaultValue;
	const effectiveProp = (key: string): string => written[key] ?? specDefault(key) ?? '';
	const isDynListTable = options?.isDynamicListTable ?? false;
	const groupBehavior = item.type === 'UsualGroup' ? effectiveProp('Behavior') : '';
	const groupRepresentation = item.type === 'UsualGroup' ? effectiveProp('Representation') : '';

	const byGroup = new Map<string, PropertyRow[]>();
	for (const spec of specs) {
		if (item.type === 'Table' && DYNAMIC_LIST_TABLE_EXT_PROPS.has(spec.name) && !isDynListTable) {
			continue;
		}
		if (item.type === 'UsualGroup') {
			if (COLLAPSIBLE_ONLY_GROUP_PROPS.has(spec.name) && groupBehavior !== 'Collapsible') {
				continue;
			}
			if ((spec.name === 'ShowTitle' || spec.name === 'ShowTitle851') && groupRepresentation === 'None') {
				continue;
			}
		}
		const value = written[spec.name] ?? spec.defaultValue;
		const lockedByAdoption = adopted && spec.name === 'name';
		const isDataPath = DATA_PATH_PROPERTY_KEYS.has(spec.name);
		const isEdtMode = Boolean(options?.isEdtForm);
		const isEditableRow = isEdtMode
			? spec.name !== 'id' && !lockedByAdoption && !(spec.kind === 'complex' && UNSUPPORTED_COMPLEX_ITEM_PROPS.has(spec.name))
			: isPointWritableSpec(spec) && !lockedByAdoption;
		let rowKind: PropertyControlKind = isDataPath ? 'dataPath' : mapPropertyControlKind(spec.kind);
		let clearable: boolean | undefined;
		let buttonLabel: string | undefined;
		let pickerAction: string | undefined;
		let typePayload: unknown;
		if (isDataPath) {
			clearable = Boolean(value);
		} else if (isEdtMode) {
			if (spec.name === 'CommandName') {
				rowKind = 'commandName';
				clearable = Boolean(value);
			} else if (PICTURE_PROPERTY_KEYS.has(spec.name)) {
				rowKind = 'picture';
				clearable = Boolean(value);
			} else if (spec.name === 'Shortcut') {
				rowKind = 'shortcut';
				clearable = Boolean(value);
			} else if (COLOR_PROPERTY_KEYS.has(spec.name)) {
				rowKind = 'color';
				clearable = Boolean(value);
			} else if (FONT_PROPERTY_KEYS.has(spec.name)) {
				rowKind = 'font';
				clearable = Boolean(value);
			} else if (FORMAT_PROPERTY_KEYS.has(spec.name)) {
				rowKind = 'format';
				clearable = Boolean(value);
			} else if (spec.name === 'FunctionalOptions') {
				rowKind = 'picker';
				buttonLabel = '...';
				pickerAction = 'functionalOptions';
				clearable = Boolean(value);
			} else if (spec.name === 'AvailableTypes' || spec.name === 'TypeRestriction') {
				rowKind = 'type';
				typePayload = {
					targetKind: 'itemProperty',
					itemName: item.name,
					key: spec.name,
					types: parseInlineTypesList(value),
				};
			}
		}
		const rebuilds =
			(item.type === 'UsualGroup' && (spec.name === 'Behavior' || spec.name === 'Representation')) ||
			(item.type === 'Table' && spec.name === 'DataPath')
				? true
				: undefined;
		const row: PropertyRow = {
			key: spec.name,
			label: propertyLabel(spec.name),
			kind: rowKind,
			value: value === '' ? undefined : value,
			readonly: !isEditableRow,
			...(rebuilds ? { rebuilds } : {}),
			...(clearable ? { clearable } : {}),
			...(buttonLabel ? { buttonLabel } : {}),
			...(pickerAction ? { pickerAction } : {}),
			...(typePayload !== undefined ? { typePayload } : {}),
			...(isOwnExtension
				? {
						state: {
							label: 'Собственное',
							hint: 'Собственный элемент расширения CFE',
							changed: true,
						},
					}
				: adopted
					? (() => {
							const isChanged = changedSet ? changedSet.has(spec.name) : written[spec.name] !== undefined;
							return {
								state: {
									label: isChanged ? 'Изменено' : 'Заимствовано',
									hint: isChanged
										? 'Свойство изменено в расширении'
										: 'Свойство заимствовано из основной конфигурации',
									changed: isChanged,
								},
							};
						})()
					: {}),
			hint: lockedByAdoption
				? `${spec.name}, заимствован из расширяемой конфигурации`
				: written[spec.name] === undefined
					? `${spec.name}, по умолчанию`
					: spec.name,
			options: spec.values?.map((enumToken) => ({
				value: enumToken,
				label: enumValueLabel(spec.name, enumToken),
			})),
		};
		const group = propertyGroupName(spec.name);
		byGroup.set(group, [...(byGroup.get(group) ?? []), row]);
	}

	const handlerByEvent = new Map<string, string>();
	const callTypeByEvent = new Map<string, string>();
	for (const ev of item.events ?? []) {
		if (ev.name) {
			handlerByEvent.set(ev.name, ev.handler ?? '');
			if (ev.callType) {
				callTypeByEvent.set(ev.name, ev.callType);
			}
		}
	}
	const handlerOptions = (options?.moduleHandlers ?? []).map((h) => ({ value: h, label: h }));
	const showCallType = Boolean(options?.isExtensionForm || adopted);
	const CALL_TYPE_OPTIONS = [
		{ value: '', label: '(не задан)' },
		{ value: 'Before', label: 'Перед (&Перед)' },
		{ value: 'After', label: 'После (&После)' },
		{ value: 'Override', label: 'Вместо (&Вместо)' },
		{ value: 'ChangeAndValidate', label: 'Изменение и контроль (&ИзменениеИКонтроль)' },
	];

	if (options?.showAllEvents) {
		const seen = new Set<string>();
		for (const evSpec of allowedEventsForItemType(item.type)) {
			seen.add(evSpec.name);
			const paramsText = evSpec.params.length > 0 ? `(${evSpec.params.join(', ')})` : '()';
			const hVal = handlerByEvent.get(evSpec.name);
			const ctVal = callTypeByEvent.get(evSpec.name);
			const row: PropertyRow = {
				key: `event.${evSpec.name}`,
				label: evSpec.label,
				kind: 'event',
				value: hVal,
				readonly: false,
				hint: `${evSpec.name}${paramsText}`,
				options: handlerOptions,
			};
			byGroup.set('События', [...(byGroup.get('События') ?? []), row]);
			if ((showCallType && hVal) || ctVal) {
				byGroup.set('События', [
					...(byGroup.get('События') ?? []),
					{
						key: `eventCallType.${evSpec.name}`,
						label: `↳ ${evSpec.label} (тип вызова CFE)`,
						kind: 'select',
						value: ctVal ?? '',
						options: CALL_TYPE_OPTIONS,
						readonly: false,
						hint: `Аннотация перехвата события ${evSpec.name} в расширении CFE`,
					},
				]);
			}
		}
		for (const event of item.events ?? []) {
			if (!event.name || seen.has(event.name)) {
				continue;
			}
			const row: PropertyRow = {
				key: `event.${event.name}`,
				label: formEventLabel(event.name),
				kind: 'event',
				value: event.handler,
				readonly: false,
				hint: `${event.name} — обработчик события`,
				options: handlerOptions,
			};
			byGroup.set('События', [...(byGroup.get('События') ?? []), row]);
			if ((showCallType && event.handler) || event.callType) {
				byGroup.set('События', [
					...(byGroup.get('События') ?? []),
					{
						key: `eventCallType.${event.name}`,
						label: `↳ ${formEventLabel(event.name)} (тип вызова CFE)`,
						kind: 'select',
						value: event.callType ?? '',
						options: CALL_TYPE_OPTIONS,
						readonly: false,
						hint: `Аннотация перехвата события ${event.name} в расширении CFE`,
					},
				]);
			}
		}
	} else {
		for (const ev of item.events ?? []) {
			const row: PropertyRow = {
				key: `event.${ev.name}`,
				label: ev.name ?? '',
				kind: 'text',
				value: ev.handler,
				readonly: true,
				hint: 'Обработчик события',
			};
			byGroup.set('События', [...(byGroup.get('События') ?? []), row]);
		}
	}

	const groups: PropertyGroup[] = [];
	for (const groupTitle of PROPERTY_GROUP_ORDER) {
		const groupRows = byGroup.get(groupTitle);
		if (groupRows && groupRows.length > 0) {
			groups.push({ title: groupTitle, rows: groupRows });
		}
	}
	const typeLabel = ELEMENT_TYPE_TITLES[item.type ?? ''] ?? item.type;
	return {
		title: item.name || ELEMENT_TYPE_TITLES[item.type ?? ''] || 'Элемент формы',
		subtitle: adopted && typeLabel ? `${typeLabel} · Заимствован` : typeLabel,
		groups,
	};
}

async function openFormModuleAt(
	moduleFsPath: string,
	handlerName?: string,
	targetColumn?: vscode.ViewColumn,
	selectionRange?: { line: number; startColumn: number; endColumn: number }
): Promise<void> {
	try {
		if ((await ensureBslModuleFile(moduleFsPath)) === 'binary') {
			void vscode.window.showInformationMessage(
				`Модуль формы защищён паролем и хранится двоичным: ${path.basename(moduleFsPath, '.bsl')}.bin`
			);
			return;
		}
		const document = await vscode.workspace.openTextDocument(vscode.Uri.file(moduleFsPath));
		const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: targetColumn });
		if (selectionRange && selectionRange.line >= 0) {
			const from = new vscode.Position(selectionRange.line, Math.max(0, selectionRange.startColumn));
			const to = new vscode.Position(
				selectionRange.line,
				Math.max(selectionRange.startColumn, selectionRange.endColumn)
			);
			editor.selection = new vscode.Selection(from, to);
			editor.revealRange(new vscode.Range(from, to), vscode.TextEditorRevealType.InCenter);
			return;
		}
		if (!handlerName) {
			return;
		}
		const lineIdx = findHandlerLine(document.getText(), handlerName);
		if (lineIdx >= 0) {
			const pos = new vscode.Position(lineIdx, 0);
			editor.selection = new vscode.Selection(pos, pos);
			editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
		}
	} catch {
		void vscode.window.showWarningMessage(`Не удалось открыть модуль формы: ${path.basename(moduleFsPath)}`);
	}
}

/** Находит 0-индексную строку объявления процедуры или функции в тексте BSL-модуля (`-1`, если не найдена). */
export function findHandlerLine(moduleText: string, handler: string): number {
	const lines = moduleText.split(/\r?\n/);
	return lines.findIndex((line) => declaresMethod(line, handler));
}

interface FormViewerViewModel {
	title: string;
	formTitle: string;
	content: FormContentDto;
	/** Умолчания раскладки по видам элементов: в файле лежит только изменённое. */
	layoutDefaults: LayoutDefaults;
	/** Путь к данным -> синоним реквизита: платформа подписывает поле им. */
	dataPathTitles: Record<string, string>;
	/** Путь к данным объекта -> типы реквизита: по ним платформа даёт полю кнопку выбора. */
	dataPathTypes: Record<string, string[]>;
	/** Дерево полей основного реквизита (стандартные реквизиты, реквизиты и ТЧ объекта). */
	ownerAttributeTree?: Record<string, OwnerAttributeNode[]>;
	/** Имя команды -> её синоним: кнопку без заголовка платформа подписывает им. */
	commandTitles: Record<string, string>;
	/** Имена команд, кнопки которых платформа держит у правого края командной панели. */
	commandsAtRight: string[];
	/** Кнопки, которыми платформа наполнит командную панель самой формы. */
	autoCommandBar: StandardCommandDto[];
	/** Полный список стандартных команд (с `onForm`) для дерева и панели команд. */
	allStandardCommands?: StandardCommandDto[];
	/** Вид данных таблицы -> кнопки, которыми платформа наполнит панель самой таблицы. */
	tableCommandBar: Record<string, StandardCommandDto[]>;
	/** Путь к данным таблицы -> вид её данных: по нему берётся набор панели. */
	tableKinds: Record<string, string>;
	/** Снят ли набор панели формы: пустой набор и неснятый вид рисуются по-разному. */
	autoCommandBarKnown: boolean;
	/** Доступно добавление/редактирование реквизитов формы (1C:EDT .form). */
	canEditAttributes?: boolean;
	/** Каталог типов для диалога «Редактирование типа данных». */
	typeCatalog?: EdtFormTypeCatalog;
	/** Каталог глобальных команд (Независимые и Параметризуемые). */
	globalCommands?: EdtGlobalCommandsCatalog;
	/** Спецификация всех событий формы `Form`. */
	formEventsSpec?: readonly { readonly name: string; readonly label: string; readonly params: readonly string[] }[];
	/** Каталог доступных видов элементов формы при добавлении. */
	itemTypeCatalog?: readonly FormItemTypeOption[];
	/** Доступен ли откат (`Ctrl+Z`). */
	canUndo?: boolean;
	/** Доступен ли повтор (`Ctrl+Y`). */
	canRedo?: boolean;
	/** Справочник функций языка запросов для встроенного конструктора. */
	qlFunctions?: unknown;
	/** Режим открытия конструктора запросов (`modal` | `tab` | `beside`). */
	qbOpenMode?: QueryBuilderOpenMode;
	/** Допустимые типы сравнения СКД для условного оформления и отбора. */
	caComparisonTypes?: readonly string[];
	/** Активные настройки дизайн-системы 1C-AGY Studio UI. */
	uiTheme?: AgyUiThemeConfig;
	/** Телеметрия нативного движка. */
	engineMeta?: AgyEngineBadgeMeta;
	/** Причина, по которой форма открыта только на просмотр; пусто - правка доступна. */
	readonlyReason?: string;
}

/** Определяет корневой каталог `src/` проекта EDT, поднимаясь от `Form.form`. */
async function detectEdtSrcRoot(formXmlFsPath: string): Promise<string | undefined> {
	let dir = path.dirname(formXmlFsPath);
	for (let i = 0; i < 8; i += 1) {
		try {
			await fs.access(path.join(dir, 'Configuration', 'Configuration.mdo'));
			return dir;
		} catch {
			// Проверяем следующий уровень
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	return undefined;
}

interface OwnerAttributeDto {
	readonly name?: string;
	readonly synonym?: string;
	readonly type?: { readonly types?: string[] };
}

interface OwnerStructureDto {
	readonly internalName?: string;
	readonly attributes?: OwnerAttributeDto[];
	readonly childSynonyms?: Record<string, string>;
	readonly tabularSections?: {
		readonly name?: string;
		readonly synonym?: string;
		readonly attributes?: OwnerAttributeDto[];
		readonly standardAttributeSynonyms?: Record<string, string>;
	}[];
	readonly standardAttributeSynonyms?: Record<string, string>;
	readonly commandSynonyms?: Record<string, string>;
}

function isMainAttributeMatchingOwner(
	mainAttr: FormAttributeDto | undefined,
	structure: OwnerStructureDto
): boolean {
	const mainTable = mainAttr?.mainTable;
	if (!mainTable) {
		return true;
	}
	return Boolean(structure.internalName) && mainTable.endsWith(`.${structure.internalName}`);
}

/** Собирает словарь подписей полей по путям к данным реквизитов формы и объекта-владельца. */
export function dataPathTitles(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string> {
	const titlesMap: Record<string, string> = {};
	for (const attr of formAttributes) {
		if (attr.name && attr.title) {
			titlesMap[attr.name] = attr.title;
		}
		for (const col of attr.columns ?? []) {
			if (attr.name && col.name && col.title) {
				titlesMap[`${attr.name}.${col.name}`] = col.title;
			}
		}
	}
	const mainAttr = formAttributes.find((attr) => attr.name === mainAttribute);
	if (!mainAttribute || !isMainAttributeMatchingOwner(mainAttr, structure)) {
		return titlesMap;
	}
	for (const attr of structure.attributes ?? []) {
		if (attr.name && attr.synonym) {
			titlesMap[`${mainAttribute}.${attr.name}`] = attr.synonym;
		}
	}
	for (const [fieldName, synonym] of Object.entries(structure.childSynonyms ?? {})) {
		titlesMap[`${mainAttribute}.${fieldName}`] = synonym;
	}
	for (const [stdName, synonym] of Object.entries(structure.standardAttributeSynonyms ?? {})) {
		titlesMap[`${mainAttribute}.${stdName}`] = synonym;
	}
	for (const ts of structure.tabularSections ?? []) {
		if (!ts.name) {
			continue;
		}
		if (ts.synonym) {
			titlesMap[`${mainAttribute}.${ts.name}`] = ts.synonym;
		}
		for (const [stdName, synonym] of Object.entries(ts.standardAttributeSynonyms ?? {})) {
			titlesMap[`${mainAttribute}.${ts.name}.${stdName}`] = synonym;
		}
		for (const col of ts.attributes ?? []) {
			if (col.name && col.synonym) {
				titlesMap[`${mainAttribute}.${ts.name}.${col.name}`] = col.synonym;
			}
		}
	}
	return titlesMap;
}

/** Собирает типы реквизитов и колонок табличных частей объекта-владельца по путям к данным. */
export function dataPathTypes(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string[]> {
	const typesMap: Record<string, string[]> = {};
	const mainAttr = formAttributes.find((attr) => attr.name === mainAttribute);
	if (!mainAttribute || !isMainAttributeMatchingOwner(mainAttr, structure)) {
		return typesMap;
	}
	for (const attr of structure.attributes ?? []) {
		if (attr.name && attr.type?.types?.length) {
			typesMap[`${mainAttribute}.${attr.name}`] = attr.type.types;
		}
	}
	for (const ts of structure.tabularSections ?? []) {
		for (const col of ts.attributes ?? []) {
			if (ts.name && col.name && col.type?.types?.length) {
				typesMap[`${mainAttribute}.${ts.name}.${col.name}`] = col.type.types;
			}
		}
	}
	return typesMap;
}

/** Словарь: вид элемента формы -> (имя свойства раскладки -> значение по умолчанию). */
export type LayoutDefaults = Record<string, Record<string, string>>;

const PREVIEW_LAYOUT_PROPERTIES: ReadonlySet<string> = new Set([
	'Group',
	'PagesRepresentation',
	'Representation',
	'ShowTitle',
	'TitleLocation',
	'United',
	'ChildrenAlign',
	'ThroughAlign',
	'HorizontalStretch',
	'VerticalStretch',
	'DefaultButton',
	'LocationInCommandBar',
	'Autofill',
	'CommandSource',
	'CommandBarLocation',
	'HorizontalAlign',
	'HorizontalLocation',
	'SearchStringLocation',
	'ViewStatusLocation',
	'SearchControlLocation',
	'ChoiceButton',
	'ChoiceListButton',
	'DropListButton',
	'CreateButton',
	'OpenButton',
	'ClearButton',
	'SpinButton',
]);

/** Выделяет значения по умолчанию свойств раскладки, необходимых превью управляемой формы. */
export function layoutDefaults(dictionary?: FormItemPropertyDictionary): LayoutDefaults {
	const result: LayoutDefaults = {};
	for (const [elementType, specs] of Object.entries(dictionary ?? {})) {
		const defaultsForType: Record<string, string> = {};
		for (const spec of specs) {
			if (PREVIEW_LAYOUT_PROPERTIES.has(spec.name) && spec.defaultValue !== undefined && spec.defaultValue !== '') {
				defaultsForType[spec.name] = spec.defaultValue;
			}
		}
		if (Object.keys(defaultsForType).length > 0) {
			result[elementType] = defaultsForType;
		}
	}
	return result;
}

interface FormViewerHtmlParams {
	readonly title: string;
	readonly formTitle: string;
	readonly uiTheme?: AgyUiThemeConfig;
}

async function loadFormViewerHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	htmlParams: FormViewerHtmlParams
): Promise<string> {
	const htmlTemplate = await loadWebviewTemplateWithFragments(extensionUri, 'form-viewer.html');
	const studioCssUri = agyUiCssUri(webview, extensionUri);
	const webviewAssetUri = (fileName: string): string =>
		webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', fileName)).toString();
	const cspNonce = crypto.randomUUID();
	const activeTheme = htmlParams.uiTheme ?? readAgyUiThemeConfig();
	const tokens: Readonly<Record<string, string>> = {
		'{{CSP_SOURCE}}': webview.cspSource,
		'{{NONCE}}': cspNonce,
		'{{AGY_UI_CSS_URI}}': studioCssUri,
		'{{AGY_UI_STYLE}}': activeTheme.visualStyle,
		'{{AGY_UI_ACCENT}}': activeTheme.accentTheme,
		'{{AGY_FORM_LAYOUT}}': activeTheme.formLayoutPreset,
		'{{CSS_URI}}': webviewAssetUri('form-viewer.css'),
		'{{QB_CSS_URI}}': webviewAssetUri('query-builder.css'),
		'{{QB_JS_URI}}': webviewAssetUri('query-builder.js'),
		'{{JS_URI}}': webviewAssetUri('form-viewer.js'),
		'{{FORM_TITLE}}': escapeFormTitleHtml(htmlParams.formTitle || htmlParams.title),
	};
	let output = htmlTemplate;
	for (const [placeholder, replacement] of Object.entries(tokens)) {
		output = output.replaceAll(placeholder, () => replacement);
	}
	return output;
}

function escapeFormTitleHtml(rawText: string): string {
	const entities: Readonly<Record<string, string>> = {
		'&': '&amp;',
		'<': '&lt;',
		'>': '&gt;',
		'"': '&quot;',
	};
	return rawText.replace(/[&<>"]/g, (ch) => entities[ch] ?? ch);
}
