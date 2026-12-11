/**
 * Просмотр управляемой формы: дерево элементов, данные формы и схематичное превью.
 *
 * Содержимое `Ext/Form.xml` читает md-sparrow (`cf-form-content-get`), расширение разбором XML
 * не занимается.
 *
 * @module formViewerPanel
 */

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { ensureMdSparrowRuntime } from './mdSparrowBootstrap';
import { runMdSparrowParamsMutation, runMdSparrowParamsRead, supportEnabled } from './mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from './mdSparrowSchemaVersion';
import { logger } from '../../shared/logger';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAgyUiTheme,
	readAgyUiThemeConfig,
	updateFormLayoutPreset,
	type AgyEngineBadgeMeta,
	type AgyUiThemeConfig,
	type FormEditorLayoutPreset,
} from '../../shared/agyUiTheme';
import { loadWebviewTemplateWithFragments } from '../../shared/webviewTemplate';
import { ensureBslModuleFile } from './bslModuleFile';
import type {
	PropertyApplyHandler,
	PropertyControlKind,
	PropertyDataPathPickerHandler,
	PropertyEventActionHandler,
	PropertyGroup,
	PropertyPaletteState,
	PropertyPaletteViewProvider,
	PropertyPreviewHandler,
	PropertyRow,
	PropertyTypePickerHandler,
} from '../properties/propertyPaletteView';
import { PROPERTY_GROUP_ORDER, enumValueLabel, propertyGroupName, propertyLabel } from './formItemPropertySpec';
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
	readEdtFormItemOwnProperties,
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
	parseEdtFormFile,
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
import type { MetadataRefTypeDictionary } from './metadataObjectEditSpec';
import { beginOpenPanel, endOpenPanel, revealOpenPanel, trackOpenPanel } from '../editors/openPanels';
import { formOwnerFileOf, formatOfFile, helpDirectoryOf } from '../../shared/objectPaths';
import { declaresMethod } from '../../shared/bslDeclaration';
import { isAdopted } from './objectBelonging';

/** Обработчик события формы или элемента. */
export interface FormEventDto {
	name?: string;
	handler?: string;
	callType?: string;
}

/** Элемент формы с вложенными элементами. */
/** Свойство вида элемента формы из словаря md-sparrow. */
export interface FormItemPropertySpecDto {
	name: string;
	kind: string;
	defaultValue?: string;
	values?: string[];
	/** Свойство записано атрибутом стартового тега: точечная запись его не меняет. */
	attribute?: boolean;
}

/** Словарь: вид элемента формы -> состав его свойств. */
export type FormItemPropertyDictionary = Record<string, FormItemPropertySpecDto[]>;

export interface FormItemDto {
	type?: string;
	name?: string;
	id?: string;
	title?: string;
	dataPath?: string;
	group?: string;
	showTitle?: string;
	titleLocation?: string;
	representation?: string;
	visible?: boolean;
	enabled?: boolean;
	readOnly?: boolean;
	width?: string;
	height?: string;
	horizontalStretch?: string;
	verticalStretch?: string;
	/** Представление значения списка выбора: текст рядом с переключателем и флажком. */
	choicePresentation?: string;
	/** Принадлежность объекта в CFE-расширении (`Adopted` для заимствованных элементов). */
	objectBelonging?: string;
	/** Состояние сущности в CFE-расширении (`adopted-unchanged` | `adopted-modified` | `extension-own` | `base-unadopted`). */
	cfeState?: string;
	/** Свойства элемента, изменённые в расширении по сравнению с базовой формой. */
	userChangedProperties?: string[];
	/** Значения свойств из базовой формы (для подсказки/сброса в CFE). */
	baseProperties?: Record<string, string>;
	events?: FormEventDto[];
	items?: FormItemDto[];
	/** Свойства, записанные в файле: имя узла XML -> значение. */
	properties?: Record<string, string>;
}

/** Реквизит формы; у реквизита-таблицы заполнены колонки. */
export interface FormAttributeDto {
	name?: string;
	title?: string;
	type?: { types?: string[] };
	main?: boolean;
	columns?: FormAttributeDto[];
	/** Основная таблица динамического списка: по её полям идут пути к данным списка. */
	mainTable?: string;
	customQuery?: boolean;
	queryText?: string;
	valueListItemTypes?: string[];
	warnings?: readonly DynamicListValidationWarning[];
	cfeState?: string;
}

/** Содержимое формы, как его отдаёт md-sparrow или нативный парсер EDT. */
export interface FormContentDto {
	title?: string;
	/**
	 * Свойства самой формы, записанные в корне файла: имя узла XML -> значение.
	 *
	 * Положение командной панели, автозаголовок и режим сохранения данных записаны у корня, а не у
	 * элемента, поэтому приходят отдельно от свойств элементов.
	 */
	properties?: Record<string, string>;
	/** Команды, исключённые из состава формы. */
	excludedCommands?: string[];
	items?: FormItemDto[];
	attributes?: FormAttributeDto[];
	commands?: {
		name?: string;
		title?: string;
		action?: string;
		callType?: string;
		id?: number;
		toolTip?: string;
		use?: string;
		shortcut?: string;
		picture?: string;
		representation?: string;
		modifiesStoredData?: boolean;
		currentRowUse?: string;
		selectedRowsUse?: string;
		comment?: string;
		cfeState?: string;
	}[];
	parameters?: { name?: string; type?: { types?: string[] }; key?: boolean; comment?: string; cfeState?: string }[];
	events?: FormEventDto[];
	conditionalAppearance?: ConditionalAppearanceDocumentDto;
	dynamicListSettings?: Record<string, DynamicListSettingsDto>;
	commandInterface?: CommandInterfaceDto;
	isExtensionForm?: boolean;
	extensionInfo?: CfeExtensionDetectionResult;
	cfeDiff?: CfeFormDiffDto;
}

export type FormCommandDto = NonNullable<FormContentDto['commands']>[number];

/** Параметры открытия просмотра формы. */
export interface OpenFormViewerParams {
	/** Файл содержимого формы: элементы, реквизиты, команды. */
	formXmlFsPath: string;
	/** Модуль формы рядом с содержимым. */
	moduleFsPath: string;
	/** Заголовок вкладки: имя формы с владельцем. */
	title: string;
	cwd: string;
	cfgPath?: string;
	schemaFlag?: string;
	/** Панель «Свойства»: показывает выделенный элемент формы. */
	propertyPalette?: PropertyPaletteViewProvider;
}

const log = logger.scope('metadata');

/** Состав свойств элементов зависит только от версии формата, поэтому читаем его один раз за сеанс. */
const itemPropertyDictionaryCache = new Map<string, FormItemPropertyDictionary>();

async function loadItemPropertyDictionary(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>> | undefined,
	schema: string,
	cwd: string,
	isEdtForm = false
): Promise<FormItemPropertyDictionary | undefined> {
	if (isEdtForm || !runtime) {
		return getEdtFormItemPropertyDict();
	}
	const cached = itemPropertyDictionaryCache.get(schema);
	if (cached) {
		return cached;
	}
	const result = await runMdSparrowParamsRead(runtime, { op: 'cf-form-item-properties', schemaVersion: schema }, { cwd });
	if (result.exitCode !== 0) {
		log.warn(`состав свойств элементов формы недоступен: ${result.stderr.trim() || `код ${result.exitCode}`}`);
		return undefined;
	}
	try {
		const dictionary = JSON.parse(result.stdout.trim()) as FormItemPropertyDictionary;
		itemPropertyDictionaryCache.set(schema, dictionary);
		return dictionary;
	} catch (e) {
		log.warn(`состав свойств элементов формы не разобран: ${e instanceof Error ? e.message : String(e)}`);
		return undefined;
	}
}

/** Кнопка набора, которым платформа наполняет командную панель. */
export interface StandardCommandDto {
	/** Имя команды без приставки; не задано, если назвать команду не вышло. */
	command?: string;
	/** Подпись, когда команду назвать не вышло; иначе она берётся из словаря подписей. */
	label?: string;
	/** Как платформа рисует кнопку: `Text` или `Picture`. */
	representation?: string;
	/** Кнопка по умолчанию. */
	defaultButton?: boolean;
	/** Кнопка раскрывает подменю. */
	submenu?: boolean;
	/** Кнопка стоит после записанных кнопок панели, а не перед ними. */
	afterOwnButtons?: boolean;
	/** Присутствует ли команда уже на форме собственной кнопкой (`✓ на форме`). */
	onForm?: boolean;
}

/** Что платформа знает про стандартные команды формы: подписи, сторона панели и наборы. */
export interface StandardCommandsDto {
	/** Имя команды без приставки -> подпись, которую ставит платформа. */
	labels?: Record<string, string>;
	/** То же для стандартных команд таблицы: у них своя приставка и свои подписи. */
	tableLabels?: Record<string, string>;
	/** Команды у правого края панели, в том порядке, в каком они там идут. */
	atRight?: string[];
	/** Вид главного реквизита формы -> кнопки, которыми платформа наполнит её панель. */
	autoCommandBar?: Record<string, StandardCommandDto[]>;
	/** Вид данных таблицы -> кнопки, которыми платформа наполнит панель самой таблицы. */
	tableCommandBar?: Record<string, StandardCommandDto[]>;
}

/** Стандартные команды задаёт платформа, а не файл, поэтому читаем их один раз за сеанс. */
let standardCommandCache: StandardCommandsDto | undefined;

/**
 * Стандартные команды формы от md-sparrow.
 *
 * Кнопка без своего заголовка подписана тем, как платформа называет команду, на которую та
 * ссылается, а часть таких кнопок платформа держит у правого края панели. Ни того, ни другого в
 * файле формы нет, поэтому и подписи, и стороны приходят из библиотеки.
 */
function nativeStandardCommandsDto(): StandardCommandsDto {
	const cat = getStandardCommandsCatalog();
	const autoCommandBar: Record<string, StandardCommandDto[]> = {};
	for (const [k, v] of Object.entries(cat.autoCommandBar)) {
		autoCommandBar[k] = v.map((item) => ({ ...item }));
	}
	const tableCommandBar: Record<string, StandardCommandDto[]> = {};
	for (const [k, v] of Object.entries(cat.tableCommandBar)) {
		tableCommandBar[k] = v.map((item) => ({ ...item }));
	}
	return {
		labels: { ...cat.labels },
		tableLabels: { ...cat.tableLabels },
		atRight: [...cat.atRight],
		autoCommandBar,
		tableCommandBar,
	};
}

async function loadStandardCommands(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>> | undefined,
	cwd: string,
	isEdtForm = false
): Promise<StandardCommandsDto> {
	if (isEdtForm || !runtime) {
		return nativeStandardCommandsDto();
	}
	if (standardCommandCache) {
		return standardCommandCache;
	}
	const result = await runMdSparrowParamsRead(runtime, { op: 'cf-form-standard-commands' }, { cwd });
	if (result.exitCode !== 0) {
		log.warn('стандартные команды недоступны: используется встроенный каталог');
		return nativeStandardCommandsDto();
	}
	try {
		standardCommandCache = JSON.parse(result.stdout.trim()) as StandardCommandsDto;
		return standardCommandCache;
	} catch (e) {
		log.warn(`стандартные команды не разобраны: ${e instanceof Error ? e.message : String(e)}`);
		return nativeStandardCommandsDto();
	}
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

const ERR_PREVIEW = 400;

/**
 * Открывает вкладку просмотра формы.
 *
 * @param context Контекст расширения (нужен для ресурсов webview и среды md-sparrow).
 * @param params Пути формы, рабочий каталог и способ определить версию формата.
 */
export async function openFormViewer(
	context: vscode.ExtensionContext,
	params: OpenFormViewerParams
): Promise<void> {
	if (revealOpenPanel('form', params.formXmlFsPath)) {
		return;
	}
	// Бронь на время чтения: повторный щелчок не открывает копию вкладки
	if (!beginOpenPanel('form', params.formXmlFsPath)) {
		return;
	}
	const isEdtForm = params.formXmlFsPath.toLowerCase().endsWith('.form') || formatOfFile(params.formXmlFsPath) === 'edt';
	let schema = '';
	if (!isEdtForm) {
		try {
			schema = await formSchemaFlag(params);
		} catch (e) {
			void vscode.window.showErrorMessage((e instanceof Error ? e.message : String(e)).slice(0, ERR_PREVIEW));
			endOpenPanel('form', params.formXmlFsPath);
			return;
		}
	}

	const runtime = isEdtForm ? undefined : await ensureMdSparrowRuntime(context);
	log.info(`форма: открываем ${params.formXmlFsPath}`);
	const parseStart = performance.now();
	let content: FormContentDto;
	let dictionary: FormItemPropertyDictionary | undefined;
	try {
		[content, dictionary] = await Promise.all([
			readFormContent(runtime, params.formXmlFsPath, schema, params.cwd),
			loadItemPropertyDictionary(runtime, schema, params.cwd, isEdtForm),
		]);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		log.error(`форма: не прочитана ${params.formXmlFsPath}: ${msg}`);
		void vscode.window.showErrorMessage(`Не удалось прочитать форму. ${msg}`.slice(0, ERR_PREVIEW));
		endOpenPanel('form', params.formXmlFsPath);
		return;
	}
	const parseMs = performance.now() - parseStart;
	const uiTheme = readAgyUiThemeConfig();
	const engineMeta = buildAgyEngineBadgeMeta({
		engine: isEdtForm ? 'native-edt' : 'legacy-xml',
		parseMs,
		label: isEdtForm ? 'Native EDT' : 'Legacy XML',
		details: [
			`Формат: ${isEdtForm ? '1C:EDT Form.form' : 'Конфигуратор Ext/Form.xml'}`,
			`Элементов верхнего уровня: ${(content.items ?? []).length}`,
			`Реквизитов: ${(content.attributes ?? []).length}, команд: ${(content.commands ?? []).length}`,
		],
	});

	const titles = await loadTitles(runtime, params, schema, content, isEdtForm);

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel('1cFormViewer', params.title, vscode.ViewColumn.Active, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [webviewRoot],
	});
	trackOpenPanel('form', params.formXmlFsPath, panel);
	endOpenPanel('form', params.formXmlFsPath);

	// Форма принадлежит объекту: правку запрещает поддержка самого объекта
	let readonlyReason: string | undefined;
	if (isEdtForm) {
		try {
			const support = await readEdtObjectSupport(params.formXmlFsPath);
			readonlyReason = support.editable === false ? support.reason : undefined;
		} catch {
			readonlyReason = undefined;
		}
	} else if (supportEnabled() && runtime) {
		const support = await runMdSparrowParamsRead(
			runtime,
			{ op: 'cf-support-object-get', objectXml: params.formXmlFsPath },
			{ cwd: params.cwd }
		);
		if (support.exitCode === 0) {
			try {
				const state = JSON.parse(support.stdout.trim()) as { editable?: boolean; reason?: string };
				readonlyReason = state.editable === false ? state.reason : undefined;
			} catch {
				readonlyReason = undefined;
			}
		}
	}
	const paletteOwner = params.formXmlFsPath;
	const edtSrcRoot = isEdtForm ? await detectEdtSrcRoot(params.formXmlFsPath) : undefined;
	const baseOwnerAttributeTree = { ...titles.ownerAttributeTree };
	const mdoRefChildrenCache = new Map<string, EdtRefAttributeNode[]>();
	const undoStack: string[] = [];
	const redoStack: string[] = [];
	const writeFormXmlWithUndo = async (nextXml: string, prevXml?: string): Promise<boolean> => {
		const currentXml = prevXml ?? (await fs.readFile(params.formXmlFsPath, 'utf8'));
		if (nextXml === currentXml) {
			return false;
		}
		undoStack.push(currentXml);
		if (undoStack.length > MAX_FORM_HISTORY_STEPS) {
			undoStack.shift();
		}
		redoStack.length = 0;
		await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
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
		void panel.webview.postMessage({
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
	const typeCatalog = isEdtForm ? await buildEdtFormTypeCatalog(edtSrcRoot, refTypes) : undefined;
	const mainAttrTypes = content.attributes?.find((a) => a.main)?.type?.types ?? [];
	const itemFieldTypes = Object.values(titles.types).flat();
	const globalCommands = edtSrcRoot
		? await loadEdtGlobalCommandsCatalog(edtSrcRoot, mainAttrTypes, itemFieldTypes)
		: undefined;

	const enrichContentFromEdt = async (base: FormContentDto): Promise<FormContentDto> => {
		if (!isEdtForm) {
			return base;
		}
		try {
			const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
			const edtCommands = readEdtFormCommands(formXml);
			const edtParams = readEdtFormParameters(formXml);

			// 3C: Обнаружение CFE-заимствования и дифф с базовой формой
			let extInfo: CfeExtensionDetectionResult | undefined;
			let cfeDiff: CfeFormDiffDto | undefined;
			try {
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
					commandInterface = await parseCommandInterface(formXml, {
						edtSrcRoot,
						mdoPath: formOwnerFileOf(params.formXmlFsPath),
						attributes: (base.attributes ?? []).map((a) => {
							const attrTypes = a.type?.types ?? [];
							return {
								name: a.name ?? '',
								type: { types: attrTypes },
								main: a.main,
							};
						}),
					});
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
			const enrichItemFromXml = (item: FormItemDto): FormItemDto => {
				const edtProps = readEdtFormItemOwnProperties(formXml, { itemId: item.id, itemName: item.name });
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
	content = await enrichContentFromEdt(content);
	if (isEdtForm) {
		const initialRefTree = await buildReferenceAttributesForEdt(edtSrcRoot, content.attributes ?? []);
		Object.assign(titles.ownerAttributeTree, initialRefTree, baseOwnerAttributeTree);
	}

	let moduleHandlers = await readModuleHandlers(params.moduleFsPath);
	let activeApply: PropertyApplyHandler | undefined;
	let activePreview: PropertyPreviewHandler | undefined;
	let activeEventAction: PropertyEventActionHandler | undefined;
	let activeTypePicker: PropertyTypePickerHandler | undefined;
	let activeDataPathPicker: PropertyDataPathPickerHandler | undefined;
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
		onExternalEventAction?: PropertyEventActionHandler,
		onTypePicker?: PropertyTypePickerHandler,
		onExternalTypePicker?: PropertyTypePickerHandler,
		onDataPathPicker?: PropertyDataPathPickerHandler
	): void => {
		lastPaletteIsFormRoot = Boolean(state.groups?.some((g) => g.rows?.some((r) => r.key === 'conditionalAppearance')));
		activeApply = onApply;
		activePreview = onPreview;
		activeEventAction = onEventAction;
		activeTypePicker = onTypePicker;
		activeDataPathPicker = onDataPathPicker;
		params.propertyPalette?.show(
			paletteOwner,
			state,
			onApply,
			onPreview,
			onExternalEventAction ?? onEventAction,
			onExternalTypePicker ?? onTypePicker,
			onDataPathPicker,
			saveFormModuleIfDirty
		);
		void panel.webview.postMessage({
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
		activeDataPathPicker = undefined;
		params.propertyPalette?.clear(paletteOwner);
		void panel.webview.postMessage({ type: 'paletteState', state: undefined, editable: false });
	};

	const buildCommandPickerPayload = (key: string, currentValue: string, fromExternalPalette = false) => {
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
			...(fromExternalPalette ? { fromExternalPalette: true } : {}),
		};
	};

	const buildPicturePickerPayload = async (key: string, currentValue: string, fromExternalPalette = false) => ({
		type: 'picturePickerData',
		key,
		currentValue,
		stdPictures: [...STD_PICTURES],
		commonPictures: await getCommonPictures(),
		...(fromExternalPalette ? { fromExternalPalette: true } : {}),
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
			params.propertyPalette?.show(
				paletteOwner,
				nextState,
				activeApply,
				activePreview,
				activeEventAction,
				activeTypePicker,
				activeDataPathPicker,
				saveFormModuleIfDirty
			);
			void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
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

		content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
		await pushUpdatedContent();
		const updatedState = await refreshPaletteAfterHandler(req);
		const targetColumn = openBeside ? vscode.ViewColumn.Beside : panel.viewColumn;
		await openFormModuleAt(params.moduleFsPath, req.handlerName, targetColumn, todoRange);
		return updatedState;
	};

	const beginHandlerOpenOrCreate = async (
		req: PendingHandlerRequest,
		fromExternalPalette: boolean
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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

		if (fromExternalPalette) {
			const picked = await vscode.window.showQuickPick(
				[
					{ label: '1. На клиенте', description: '&НаКлиенте', mode: 'atClient' as BslHandlerExecutionMode },
					{
						label: '2. На клиенте и на сервере без контекста',
						description: '&НаКлиенте + &НаСервереБезКонтекста',
						mode: 'atClientAndServerNoContext' as BslHandlerExecutionMode,
					},
					{
						label: '3. На клиенте и на сервере',
						description: '&НаКлиенте + &НаСервере',
						mode: 'atClientAndServer' as BslHandlerExecutionMode,
					},
				],
				{
					placeHolder: `Создать обработчик «${req.handlerName}» в модуле формы`,
					title: 'Создание обработчика',
				}
			);
			if (!picked) {
				return undefined;
			}
			return executeCreateHandler(req, picked.mode, undefined, true);
		}

		const formXml = isEdtForm ? await fs.readFile(params.formXmlFsPath, 'utf8') : '';
		const currentItem = req.itemName ? findItemByName(content.items ?? [], req.itemName) : undefined;
		const isCfe = detectIsCfeForm(formXml, currentItem, content?.isExtensionForm);
		const requestId = randomBytes(8).toString('hex');
		pendingHandlerRequests.set(requestId, req);
		void panel.webview.postMessage({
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
		const makeItemEventAction = (fromExternalPalette: boolean): PropertyEventActionHandler =>
			(eventKey, handlerName) => {
				if (eventKey === 'CommandName') {
					const ref = handlerName.trim();
					const cmdName = ref.startsWith('Form.Command.') ? ref.slice('Form.Command.'.length) : ref;
					if (!cmdName) {
						return Promise.resolve(undefined);
					}
					const cmd = content.commands?.find((c) => c.name === cmdName);
					const targetHandler = cmd?.action?.trim() || cmdName;
					return beginHandlerOpenOrCreate(
						{
							handlerName: targetHandler,
							eventName: 'Command',
							params: ['Команда'],
							targetRegion: selectFormHandlerRegion({ kind: 'command' }),
							bindKind: cmd ? 'command' : 'none',
							commandName: cmdName,
							isCommand: true,
						},
						fromExternalPalette
					);
				}
				return handleEventAction(itemId, itemName, item.type, specs, eventKey, handlerName, fromExternalPalette);
			};
		const makeItemTypePicker = (fromExternalPalette: boolean): PropertyTypePickerHandler | undefined =>
			canEdit
				? async (pickerKey) => {
						const curItem =
							(itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
							(itemName ? findItemByName(content.items ?? [], itemName) : undefined) ??
							item;
						const curName = curItem.name ?? itemName;
						if (pickerKey === 'FunctionalOptions:clear') {
							return applyEdits(itemId, curName, specs, { FunctionalOptions: '' });
						}
						if (fromExternalPalette) {
							panel.reveal(panel.viewColumn, false);
						}
						if (pickerKey === 'FunctionalOptions') {
							const options = isEdtForm ? await listEdtFunctionalOptions(edtSrcRoot) : [];
							const selected = (curItem.properties?.FunctionalOptions ?? '')
								.split(/[,;\r\n]+/)
								.map((s) => s.trim())
								.filter(Boolean);
							void panel.webview.postMessage({
								type: 'openFunctionalOptionsModal',
								payload: { itemName: curName, selected, options },
							});
							return undefined;
						}
						if (pickerKey === 'CommandName') {
							void panel.webview.postMessage(
								buildCommandPickerPayload(pickerKey, curItem.properties?.CommandName ?? '', fromExternalPalette)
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
							void panel.webview.postMessage(
								await buildPicturePickerPayload(pickerKey, curItem.properties?.[pickerKey] ?? '', fromExternalPalette)
							);
							return undefined;
						}
						if (pickerKey === 'AvailableTypes' || pickerKey === 'TypeRestriction') {
							const rawTypes = (curItem.properties?.[pickerKey] ?? '')
								.split(/[,;\r\n]+/)
								.map((s) => s.trim())
								.filter(Boolean);
							void panel.webview.postMessage({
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
		const onDataPathPicker: PropertyDataPathPickerHandler | undefined = canEdit
			? async (key, currentValue) => {
					panel.reveal(panel.viewColumn, false);
					void panel.webview.postMessage({
						type: 'openDataPathPicker',
						payload: { key, currentValue, fromExternalPalette: true },
					});
				}
			: undefined;
		pushPalette(
			state,
			onApply,
			onPreview,
			makeItemEventAction(false),
			makeItemEventAction(true),
			makeItemTypePicker(false),
			makeItemTypePicker(true),
			onDataPathPicker
		);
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
			if (isEdtForm) {
				const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
				const propEdits = Object.fromEntries(propEntries);
				const res = updateEdtFormItemProperties(formXml, { itemId, itemName: currentName }, propEdits, specs);
				currentName = res.itemName;
				if (res.updatedXml !== formXml) {
					await writeFormXmlWithUndo(res.updatedXml, formXml);
				}
				const leftover = Object.entries(res.unhandledEdits);
				if (leftover.length > 0) {
					log.warn(`EDT палитра: неподдерживаемые свойства для ${currentName ?? itemId ?? ''}: ${leftover.map(([k]) => k).join(', ')}`);
				}
			} else if (itemId && runtime) {
				const changes = propEntries.map(([property, value]) => ({
					itemId,
					property,
					value: isDefaultValue(specs, property, value) ? undefined : value,
				}));
				const written = await runMdSparrowParamsMutation(
					runtime,
					{
						op: 'cf-form-item-properties-set',
						formXml: params.formXmlFsPath,
						schemaVersion: schema,
						payloadJson: JSON.stringify(changes),
					},
					{ cwd: params.cwd }
				);
				if (written.exitCode !== 0) {
					throw new Error(written.stderr.trim() || written.stdout.trim() || `код ${written.exitCode}`);
				}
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

		content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
		void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: refreshed });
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
				void panel.webview.postMessage({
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
		rawHandlerName: string,
		fromExternalPalette = false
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
		return beginHandlerOpenOrCreate(
			{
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
			},
			fromExternalPalette
		);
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					const nextState = await buildFormRootPalette();
					void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
					return nextState;
				}
			: undefined;
		const makeRootEventAction = (fromExternalPalette: boolean): PropertyEventActionHandler | undefined =>
			canEditRoot
				? async (eventKey, handlerName) => {
						const evName = eventKey.startsWith('event.') ? eventKey.slice('event.'.length) : eventKey;
						const targetHandler = handlerName.trim() || defaultEventHandlerName('', evName);
						const spec = getEventSpec(evName);
						return beginHandlerOpenOrCreate(
							{
								handlerName: targetHandler,
								eventName: evName,
								params: spec?.params ?? [],
								targetRegion: selectFormHandlerRegion({ kind: 'formEvent' }),
								bindKind: 'formEvent',
							},
							fromExternalPalette
						);
					}
				: undefined;
		const makeRootTypePicker = (fromExternalPalette: boolean): PropertyTypePickerHandler | undefined =>
			canEditRoot
				? async (pickerKey) => {
						if (pickerKey === 'conditionalAppearance') {
							if (fromExternalPalette) {
								panel.reveal(panel.viewColumn, false);
							}
							await sendOpenConditionalAppearanceModal(0);
						}
						return undefined;
					}
				: undefined;
		pushPalette(
			state,
			onApply,
			undefined,
			makeRootEventAction(false),
			makeRootEventAction(true),
			makeRootTypePicker(false),
			makeRootTypePicker(true)
		);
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
		void panel.webview.postMessage({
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
		content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
		await pushUpdatedContent();
		if (colName) {
			void panel.webview.postMessage({
				type: 'selectCreatedEntity',
				entityKind: 'column',
				name: colName,
				parentAttrName: attrName,
			});
		} else {
			void panel.webview.postMessage({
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
			fromExternalPalette?: boolean;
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
					await beginHandlerOpenOrCreate(
						{
							handlerName: targetHandler,
							eventName: 'Command',
							params: ['Команда'],
							targetRegion: selectFormHandlerRegion({ kind: 'command' }),
							bindKind: cmd ? 'command' : 'none',
							commandName: cmdName,
							isCommand: true,
						},
						false
					);
					return;
				}
				if (message.eventName || message.itemName) {
					const item = message.itemName ? findItemByName(content.items ?? [], message.itemName) : undefined;
					const evName = message.eventName ?? '';
					const targetHandler = rawHandler || defaultEventHandlerName(message.itemName, evName);
					const spec = getEventSpec(evName, item?.type);
					const tableName = message.itemName ? findEnclosingTableName(content.items ?? [], message.itemName) : undefined;
					await beginHandlerOpenOrCreate(
						{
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
						},
						false
					);
					return;
				}
				if (rawHandler) {
					const matchingCmd = content.commands?.find((c) => (c.action?.trim() || c.name) === rawHandler);
					if (matchingCmd) {
						await beginHandlerOpenOrCreate(
							{
								handlerName: rawHandler,
								eventName: 'Command',
								params: ['Команда'],
								targetRegion: selectFormHandlerRegion({ kind: 'command' }),
								bindKind: 'command',
								commandName: matchingCmd.name,
								isCommand: true,
							},
							false
						);
						return;
					}
					const modKind = await ensureBslModuleFile(params.moduleFsPath);
					if (modKind !== 'binary') {
						const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
						if (findHandlerLine(moduleText, rawHandler) < 0) {
							await beginHandlerOpenOrCreate(
								{
									handlerName: rawHandler,
									eventName: 'Command',
									params: ['Команда'],
									targetRegion: selectFormHandlerRegion({ kind: 'command' }),
									bindKind: 'none',
									isCommand: true,
								},
								false
							);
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
				void panel.webview.postMessage({ type: 'focusPaletteRow', key: `event.${message.eventName}` });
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
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							await pushUpdatedContent();
							const nextState = await buildCmdPalette(currentCmdName);
							void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
							return nextState;
						}
					: undefined;
				const makeCmdEvent = (fromExternalPalette: boolean): PropertyEventActionHandler | undefined =>
					canEditCmd
						? async (_eventKey, handlerName) => {
								const procName = handlerName.trim() || currentCmdName;
								return beginHandlerOpenOrCreate(
									{
										handlerName: procName,
										eventName: 'Command',
										params: ['Команда'],
										targetRegion: selectFormHandlerRegion({ kind: 'command' }),
										bindKind: 'command',
										commandName: currentCmdName,
										isCommand: true,
									},
									fromExternalPalette
								);
							}
						: undefined;
				const makeCmdTypePicker = (fromExternalPalette: boolean): PropertyTypePickerHandler | undefined =>
					canEditCmd
						? async (pickerKey) => {
								const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
								const cur = readEdtFormCommands(formXml).find((c) => c.name === currentCmdName);
								if (pickerKey === 'functionalOptions:clear') {
									const nextXml = updateEdtFormCommand(formXml, currentCmdName, { functionalOptions: [] });
									await writeFormXmlWithUndo(nextXml, formXml);
									content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
									await pushUpdatedContent();
									const nextState = await buildCmdPalette(currentCmdName);
									void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
									return nextState;
								}
								if (pickerKey === 'functionalOptions') {
									const options = isEdtForm ? await listEdtFunctionalOptions(edtSrcRoot) : [];
									const selected = (cur?.functionalOptions ?? '')
										.split(/[,;\r\n]+/)
										.map((s) => s.trim())
										.filter(Boolean);
									panel.reveal(panel.viewColumn, false);
									void panel.webview.postMessage({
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
									content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
									await pushUpdatedContent();
									const nextState = await buildCmdPalette(currentCmdName);
									void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
									return nextState;
								}
								if (pickerKey === 'picture') {
									panel.reveal(panel.viewColumn, false);
									void panel.webview.postMessage(await buildPicturePickerPayload('picture', cur?.picture ?? '', fromExternalPalette));
									return undefined;
								}
								return undefined;
							}
						: undefined;
				pushPalette(
					await buildCmdPalette(currentCmdName),
					onCmdApply,
					undefined,
					makeCmdEvent(false),
					makeCmdEvent(true),
					makeCmdTypePicker(false),
					makeCmdTypePicker(true)
				);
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'command', name: cmdName });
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							await pushUpdatedContent();
							const nextState = await buildParamPalette(currentParamName);
							void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
							return nextState;
						}
					: undefined;
				const onParamTypePicker: PropertyTypePickerHandler | undefined = canEditParam
					? async () => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const cur = readEdtFormParameters(formXml).find((p) => p.name === currentParamName);
							panel.reveal(panel.viewColumn, false);
							void panel.webview.postMessage({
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
				pushPalette(await buildParamPalette(currentParamName), onParamApply, undefined, undefined, undefined, onParamTypePicker);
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'parameter', name: paramName });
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							await pushUpdatedContent();
							const nextState = await buildAttrPalette(currentAttrName, currentColName);
							void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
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
								void panel.webview.postMessage({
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
								void panel.webview.postMessage({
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
								void panel.webview.postMessage({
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
								void panel.webview.postMessage({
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
								void panel.webview.postMessage({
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
							void panel.webview.postMessage({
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
				pushPalette(await buildAttrPalette(currentAttrName, currentColName), onAttrApply, onAttrPreview, undefined, undefined, onAttrTypePicker);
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					// Переоткрываем палитру свойств, чтобы сразу подтянулся новый тип и квалификаторы
					if (p.targetKind === 'parameter') {
						void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'parameter', name: attrName });
					} else if (p.targetKind === 'column' && p.colName) {
						void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'column', name: p.colName, parentAttrName: attrName });
					} else {
						void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'attribute', name: attrName });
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
							params.propertyPalette?.show(
								paletteOwner,
								nextState,
								activeApply,
								activePreview,
								activeEventAction,
								activeTypePicker,
								activeDataPathPicker,
								saveFormModuleIfDirty
							);
							void panel.webview.postMessage({ type: 'paletteState', state: nextState, editable: activeApply !== undefined });
						}
					} catch (e) {
						void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
					}
				}
				return;
			}
			if (message?.type === 'loadMainTableCatalog') {
				const catalog = await getMainTableCatalog();
				void panel.webview.postMessage({ type: 'mainTableCatalogLoaded', catalog });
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
						void panel.webview.postMessage({
							type: 'qbApplyToDynamicList',
							attrName,
							queryText: res.queryText,
							sourceTables: res.sourceTables,
							extractedParams: res.extractedParams,
						});
					},
				});
				if (session.handledInHostModal) {
					void panel.webview.postMessage({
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
						void panel.webview.postMessage({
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
				void panel.webview.postMessage({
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
					void panel.webview.postMessage({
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
					void panel.webview.postMessage({
						type: 'dynamicListSaveResult',
						ok: true,
						warnings: validation.warnings,
					});
				} catch (e) {
					const errText = e instanceof Error ? e.message : String(e);
					void panel.webview.postMessage({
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
						await pushUpdatedContent();
						void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'command', name: message.commandName });
					} else if (message.itemName) {
						const nextXml = updateEdtFormItemProperties(formXml, { itemName: message.itemName }, {
							FunctionalOptions: message.functionalOptions.join(', '),
						}).updatedXml;
						await writeFormXmlWithUndo(nextXml, formXml);
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					void panel.webview.postMessage({ type: 'selectCreatedEntity', entityKind: 'attribute', name });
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					void panel.webview.postMessage({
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
				void panel.webview.postMessage({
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent(itemName);
					if (message.kind === 'Table' && message.dataPath) {
						const resolved = await resolveTableSourceColumns(content.attributes ?? [], message.dataPath, edtSrcRoot);
						if (resolved.columns.length > 0) {
							void panel.webview.postMessage({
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent(itemName);
					if (isTabularSource && tableCheck.columns.length > 0) {
						void panel.webview.postMessage({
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
				void panel.webview.postMessage({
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
						content = await enrichContentFromEdt(
							await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd)
						);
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
						await pushUpdatedContent();
					}
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'validateForm') {
				if (!isEdtForm) {
					void panel.webview.postMessage({ type: 'formValidationResult', ok: true, issues: [] });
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
					void panel.webview.postMessage({
						type: 'formValidationResult',
						ok: result.ok,
						issues: result.issues,
					});
				} catch (e) {
					void panel.webview.postMessage({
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
					const currentXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					redoStack.push(currentXml);
					if (redoStack.length > MAX_FORM_HISTORY_STEPS) {
						redoStack.shift();
					}
					await fs.writeFile(params.formXmlFsPath, prevXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					const currentXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					undoStack.push(currentXml);
					if (undoStack.length > MAX_FORM_HISTORY_STEPS) {
						undoStack.shift();
					}
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
				void panel.webview.postMessage(
					buildCommandPickerPayload(
						message.key ?? 'CommandName',
						message.currentValue ?? message.value ?? '',
						Boolean(message.fromExternalPalette)
					)
				);
				return;
			}
			if (message?.type === 'openPicturePicker') {
				void panel.webview.postMessage(
					await buildPicturePickerPayload(
						message.key ?? 'Picture',
						message.currentValue ?? message.value ?? '',
						Boolean(message.fromExternalPalette)
					)
				);
				return;
			}
			if (
				(message?.type === 'dataPathSelected' ||
					message?.type === 'paletteValueSelected' ||
					message?.type === 'commandPicked' ||
					message?.type === 'picturePicked') &&
				message.key
			) {
				params.propertyPalette?.setDraftValue(message.key, message.value ?? '');
				return;
			}
			if (message?.type === 'palettePreview' && message.edits) {
				if (activePreview) {
					try {
						const nextState = await activePreview(message.edits);
						if (nextState) {
							params.propertyPalette?.show(
								paletteOwner,
								nextState,
								activeApply,
								activePreview,
								activeEventAction,
								activeTypePicker,
								activeDataPathPicker,
								saveFormModuleIfDirty
							);
							void panel.webview.postMessage({ type: 'paletteRebuilt', state: nextState, edits: message.edits });
						}
					} catch {
						// ignore transient preview failures
					}
				}
				return;
			}
			if (message?.type === 'applyPaletteEdits' && message.edits) {
				if (!activeApply) {
					void panel.webview.postMessage({ type: 'paletteApplied', ok: false, error: 'Свойства только для чтения' });
					return;
				}
				try {
					const nextState = await activeApply(message.edits);
					params.propertyPalette?.show(
						paletteOwner,
						nextState ?? { title: '', groups: [] },
						activeApply,
						activePreview,
						activeEventAction,
						activeTypePicker,
						activeDataPathPicker,
						saveFormModuleIfDirty
					);
					void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
				} catch (e) {
					void panel.webview.postMessage({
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
							params.propertyPalette?.show(
								paletteOwner,
								nextState,
								activeApply,
								activePreview,
								activeEventAction,
								activeTypePicker,
								activeDataPathPicker,
								saveFormModuleIfDirty
							);
							void panel.webview.postMessage({ type: 'paletteApplied', ok: true, state: nextState });
						}
					} catch (e) {
						void panel.webview.postMessage({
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
				await vscode.commands.executeCommand('1c-agy-tools.properties.show');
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					if (lastPaletteIsFormRoot) {
						await showFormRootPalette();
					}
					void panel.webview.postMessage({ type: 'conditionalAppearanceSaved', ok: true });
				} catch (e) {
					const errText = e instanceof Error ? e.message : String(e);
					void panel.webview.postMessage({ type: 'conditionalAppearanceSaved', ok: false, error: errText });
					void vscode.window.showErrorMessage(errText);
				}
				return;
			}
			if (message?.type === 'mutateCommandInterface' && message.mutation) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const res = applyCommandInterfaceMutation(formXml, message.mutation);
					if (res.changed) {
						await writeFormXmlWithUndo(res.xml, formXml);
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
						content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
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
	const themeDisposable = onDidChangeAgyUiTheme((nextTheme) => {
		void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme: nextTheme });
	});
	panel.onDidDispose(() => {
		themeDisposable.dispose();
		params.propertyPalette?.clear(paletteOwner);
	}, undefined, context.subscriptions);

	try {
		panel.webview.html = await loadFormViewerHtml(panel.webview, context.extensionUri, {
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
			typeCatalog,
			globalCommands,
			formEventsSpec: allowedEventsForItemType('Form'),
			itemTypeCatalog: FORM_ITEM_TYPE_CATALOG,
			canUndo: undoStack.length > 0,
			canRedo: redoStack.length > 0,
			qlFunctions: QUERY_LANGUAGE_FUNCTIONS,
			qbOpenMode: getQueryBuilderOpenMode(),
			caComparisonTypes: DATA_COMPOSITION_COMPARISON_TYPES,
			uiTheme,
			engineMeta,
			readonlyReason,
		});
	} catch (e) {
		log.error(`шаблон формы: ${e instanceof Error ? e.message : String(e)}`);
		void vscode.window.showErrorMessage('Не удалось загрузить просмотр формы.');
		panel.dispose();
	}
}

/**
 * Подписи кнопок: имя команды -> её синоним.
 *
 * Команда формы подписывается своим заголовком, команда объекта - синонимом из его структуры,
 * а стандартную команду называет сама платформа. Имя команды в кнопке записано ссылкой:
 * `Form.Command.<Имя>`, `<Вид>.<Объект>.Command.<Имя>` или `Form.StandardCommand.<Имя>`.
 *
 * Стандартная команда таблицы идёт через сам элемент - `Form.Item.<Таблица>.StandardCommand.<Имя>` -
 * и подписана иначе, чем одноимённая команда формы. Имя таблицы в ключ не берём: подпись у команды
 * одна на все таблицы, а превью приводит имя команды к тому же виду.
 *
 * @param standardCommands Подписи стандартных команд формы от md-sparrow: в файле формы их нет.
 * @param tableCommands Подписи стандартных команд таблицы оттуда же.
 */
export function commandTitles(
	structure: OwnerStructureDto,
	formCommands: readonly { name?: string; title?: string }[] = [],
	standardCommands: Record<string, string> = {},
	tableCommands: Record<string, string> = {}
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [name, label] of Object.entries(standardCommands)) {
		out[`Form.StandardCommand.${name}`] = label;
	}
	for (const [name, label] of Object.entries(tableCommands)) {
		out[`Form.Item.StandardCommand.${name}`] = label;
	}
	for (const command of formCommands) {
		if (command.name && command.title) {
			out[`Form.Command.${command.name}`] = command.title;
		}
	}
	for (const [name, synonym] of Object.entries(structure.commandSynonyms ?? {})) {
		out[`Command.${name}`] = synonym;
	}
	return out;
}

/**
 * Имена команд, кнопки которых платформа держит у правого края панели.
 *
 * Своего выравнивания у такой кнопки нет, а умолчание у панели левое: правый край ей задаёт то,
 * что команда стандартная. Набор приходит от md-sparrow, здесь к именам добавляется приставка,
 * с которой они записаны в кнопке.
 */
export function commandsAtRight(standardCommands: StandardCommandsDto = {}): string[] {
	return (standardCommands.atRight ?? []).map((name) => `Form.StandardCommand.${name}`);
}

/**
 * Вид главного реквизита формы: по нему платформа набирает командную панель.
 *
 * Вид объекта-владельца тут ни при чём: форма обработки с главным реквизитом-справочником
 * получает набор справочника. Тип записан ссылкой на конфигурацию: `cfg:CatalogObject.Валюты`.
 */
export function mainAttributeKind(content: FormContentDto): string {
	const type = content.attributes?.find((attribute) => attribute.main)?.type?.types?.[0] ?? '';
	const name = type.startsWith('cfg:')
		? type.slice('cfg:'.length)
		: type.startsWith('v8:')
			? type.slice('v8:'.length)
			: type;
	const dot = name.indexOf('.');
	return dot < 0 ? name : name.slice(0, dot);
}

/**
 * Чем платформа наполнит командную панель формы.
 *
 * Набор идёт по виду главного реквизита, а команды, которые форма положила своими кнопками,
 * из него выпадают: их платформа второй раз не набирает. Вид без снятого набора остаётся пустым,
 * и превью помечает панель тем, что её наполняет платформа, не называя команд.
 *
 * Справку платформа ставит там, где у объекта записана справочная информация. Объект без неё
 * кнопки не получает, а неизвестный ответ её оставляет: у общей формы объекта-владельца нет.
 * Форма списка справку показывает и без неё: у списка справка идёт не от объекта.
 */
export function autoCommandBarButtons(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {},
	ownerHasHelp: boolean | undefined = undefined
): StandardCommandDto[] {
	const kind = mainAttributeKind(content);
	const set = standardCommands.autoCommandBar?.[kind] ?? [];
	const placed = placedStandardCommands(content.items ?? []);
	return set
		.filter((button) => !button.command || !placed.has(button.command))
		.filter((button) => button.command !== 'Help' || ownerHasHelp !== false || kind === 'DynamicList');
}

/**
 * Полный список стандартных команд формы с флагом `onForm` (для бейджа «✓ на форме» в дереве).
 */
export function allStandardCommandButtons(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {},
	ownerHasHelp: boolean | undefined = undefined
): StandardCommandDto[] {
	const kind = mainAttributeKind(content);
	const set = standardCommands.autoCommandBar?.[kind] ?? [];
	const placed = placedStandardCommands(content.items ?? []);
	return set
		.filter((button) => button.command !== 'Help' || ownerHasHelp !== false || kind === 'DynamicList')
		.map((button) => ({
			...button,
			onForm: Boolean(button.command && placed.has(button.command)),
		}));
}

/**
 * Версия схемы описывает выгрузку конфигуратора; у проекта EDT её место занимает
 * метамодель, и md-sparrow берёт её из своей сборки.
 */
async function formSchemaFlag(params: OpenFormViewerParams): Promise<string> {
	if (formatOfFile(params.formXmlFsPath) === 'edt') {
		return '';
	}
	const schema = params.cfgPath
		? await mdSparrowSchemaFlagFromConfigurationXml(params.cfgPath)
		: (params.schemaFlag ?? '');
	if (!schema) {
		throw new Error('Не удалось определить схему XSD для чтения формы.');
	}
	return schema;
}

/**
 * Записана ли у объекта-владельца справочная информация.
 *
 * Кнопку справки платформа ставит в командную панель только объекту со справкой; в исходниках
 * та лежит каталогом рядом с объектом. У формы без объекта-владельца ответа нет.
 */
async function ownerHasHelp(objectXml: string | undefined): Promise<boolean | undefined> {
	if (!objectXml) {
		return undefined;
	}
	const help = helpDirectoryOf(objectXml);
	try {
		return (await fs.stat(help)).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Снят ли набор для этой формы.
 *
 * Набор бывает пустым и у снятого вида: например у обработки без справочной информации в нём не
 * остаётся ни одной кнопки. Превью помечает панель только там, где набор не снят вовсе, поэтому
 * пустой набор и неизвестный вид приходится различать.
 */
export function knowsAutoCommandBar(
	content: FormContentDto,
	standardCommands: StandardCommandsDto = {}
): boolean {
	return Boolean(standardCommands.autoCommandBar?.[mainAttributeKind(content)]);
}

/**
 * Пути к данным, по которым лежат таблицы со своим набором команд.
 *
 * Панель такой таблицы платформа наполняет своим набором, и набор этот идёт по виду данных
 * таблицы, а не по главному реквизиту формы. У динамического списка вид записан типом реквизита
 * формы, у табличной части типа нет вовсе, и её приходится называть здесь: в структуре объекта она
 * лежит своим списком.
 */
export function tableDataKinds(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const attribute of formAttributes) {
		if (attribute.name && attribute.type?.types?.some((t) => normalizeEdtTypeName(t) === 'DynamicList')) {
			out[attribute.name] = 'DynamicList';
		}
	}
	if (!mainAttribute || !readsOwner(formAttributes.find((attribute) => attribute.name === mainAttribute), structure)) {
		return out;
	}
	for (const section of structure.tabularSections ?? []) {
		if (section.name) {
			out[`${mainAttribute}.${section.name}`] = 'ObjectTablePart';
		}
	}
	return out;
}

/** Стандартные команды, которые форма положила своими кнопками. */
function placedStandardCommands(items: readonly FormItemDto[]): Set<string> {
	const placed = new Set<string>();
	const walk = (nodes: readonly FormItemDto[]) => {
		for (const item of nodes) {
			const command = item.properties?.CommandName ?? '';
			if (command.startsWith('Form.StandardCommand.')) {
				placed.add(command.slice('Form.StandardCommand.'.length));
			} else if (command.startsWith('StandardCommand.')) {
				placed.add(command.slice('StandardCommand.'.length));
			}
			walk(item.items ?? []);
		}
	};
	walk(items);
	return placed;
}

/**
 * Подписи полей формы: читает структуру объекта-владельца.
 *
 * Формы без владельца (общие) и объекты, которых md-sparrow не разбирает, просто остаются без
 * подписей: поле подпишется именем элемента, как и раньше.
 */
async function readModuleHandlers(moduleFsPath: string): Promise<string[]> {
	try {
		const text = await fs.readFile(moduleFsPath, 'utf8');
		return extractBslProcedureNames(text);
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

async function loadTitles(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>> | undefined,
	params: OpenFormViewerParams,
	schema: string,
	content: FormContentDto,
	isEdtForm = false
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
	const objectXml = formOwnerFileOf(params.formXmlFsPath);
	const mainAttr = content.attributes?.find((attribute) => attribute.main);
	const main = mainAttr?.name ?? '';
	const formAttributes = content.attributes ?? [];
	const formCommands = content.commands ?? [];
	let structure: OwnerStructureDto = {};
	if (objectXml) {
		if (isEdtForm || !runtime) {
			try {
				structure = edtStructureToOwnerStructure(readEdtObjectStructure(objectXml));
			} catch {
				log.warn('форма: структура объекта EDT не прочитана, подписи останутся именами элементов');
			}
		} else {
			const result = await runMdSparrowParamsRead(
				runtime,
				{ op: 'cf-md-object-structure-get', objectXml, schemaVersion: schema },
				{ cwd: params.cwd }
			);
			if (result.exitCode === 0) {
				try {
					structure = JSON.parse(result.stdout.trim()) as OwnerStructureDto;
				} catch {
					log.warn('форма: структура объекта не разобрана, подписи останутся именами элементов');
				}
			} else {
				log.warn('форма: структура объекта не прочитана, подписи останутся именами элементов');
			}
		}
	}
	const standardCommands = await loadStandardCommands(runtime, params.cwd, isEdtForm);
	const hasHelp = await ownerHasHelp(objectXml);
	return {
		dataPaths: dataPathTitles(structure, main, formAttributes),
		types: dataPathTypes(structure, main, formAttributes),
		ownerAttributeTree: readsOwner(mainAttr, structure) ? buildOwnerAttributeTree(structure, main, mainAttr?.type?.types?.[0]) : {},
		commands: commandTitles(
			structure,
			formCommands,
			standardCommands.labels ?? {},
			standardCommands.tableLabels ?? {}
		),
		commandsAtRight: commandsAtRight(standardCommands),
		autoCommandBar: autoCommandBarButtons(content, standardCommands, hasHelp),
		allStandardCommands: allStandardCommandButtons(content, standardCommands, hasHelp),
		standardCommands,
		ownerHasHelp: hasHelp,
		tableCommandBar: standardCommands.tableCommandBar ?? {},
		tableKinds: tableDataKinds(structure, main, formAttributes),
		autoCommandBarKnown: knowsAutoCommandBar(content, standardCommands),
		structure,
	};
}

function nonEmptyString(value: string | undefined): string | undefined {
	return value !== undefined && value !== '' ? value : undefined;
}

function normalizeFormItem(item: FormItemDto): FormItemDto {
	const props = item.properties ?? {};
	const width = nonEmptyString(item.width) ?? (props.Width && props.Width !== '0' ? props.Width : undefined);
	const height = nonEmptyString(item.height) ?? (props.Height && props.Height !== '0' ? props.Height : undefined);
	const visible =
		item.visible ?? (props.Visible !== undefined && props.Visible !== '' ? props.Visible !== 'false' : undefined);
	const enabled =
		item.enabled ?? (props.Enabled !== undefined && props.Enabled !== '' ? props.Enabled !== 'false' : undefined);
	const readOnly =
		item.readOnly ?? (props.ReadOnly !== undefined && props.ReadOnly !== '' ? props.ReadOnly === 'true' : undefined);
	return {
		...item,
		group: nonEmptyString(item.group) ?? nonEmptyString(props.Group),
		representation: nonEmptyString(item.representation) ?? nonEmptyString(props.Representation),
		showTitle: nonEmptyString(item.showTitle) ?? nonEmptyString(props.ShowTitle),
		titleLocation: nonEmptyString(item.titleLocation) ?? nonEmptyString(props.TitleLocation),
		width,
		height,
		horizontalStretch: nonEmptyString(item.horizontalStretch) ?? nonEmptyString(props.HorizontalStretch),
		verticalStretch: nonEmptyString(item.verticalStretch) ?? nonEmptyString(props.VerticalStretch),
		visible,
		enabled,
		readOnly,
		objectBelonging:
			nonEmptyString(item.objectBelonging) ??
			nonEmptyString(props.objectBelonging) ??
			nonEmptyString(props.ObjectBelonging),
		items: item.items?.map(normalizeFormItem),
	};
}

/**
 * Нормализует модель формы: переносит свойства раскладки из `item.properties`
 * в верхнеуровневые поля элемента (для 1C:EDT `.form`, где `md-sparrow` кладёт их в `properties`).
 */
export function normalizeFormContent(content: FormContentDto): FormContentDto {
	return {
		...content,
		items: content.items?.map(normalizeFormItem),
	};
}

/** Содержимое формы: нативный парсер для `.form` (1C:EDT) или `md-sparrow` для `Ext/Form.xml`. */
async function readFormContent(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>> | undefined,
	formXmlFsPath: string,
	schema: string,
	cwd: string
): Promise<FormContentDto> {
	if (formXmlFsPath.toLowerCase().endsWith('.form') || formatOfFile(formXmlFsPath) === 'edt' || !runtime) {
		const dto = await parseEdtFormFile(formXmlFsPath, {
			parseListSettings: (dcssXml) => parseDynamicListSettingsXml(dcssXml),
		});
		return normalizeFormContent(dto as FormContentDto);
	}
	const result = await runMdSparrowParamsRead(
		runtime,
		{ op: 'cf-form-content-get', formXml: formXmlFsPath, schemaVersion: schema },
		{ cwd }
	);
	if (result.exitCode !== 0) {
		throw new Error(result.stderr.trim() || result.stdout.trim() || `код ${result.exitCode}`);
	}
	try {
		return normalizeFormContent(JSON.parse(result.stdout.trim()) as FormContentDto);
	} catch (e) {
		log.error(`форма: некорректный JSON от md-sparrow: ${e instanceof Error ? e.message : String(e)}`);
		throw new Error('ответ md-sparrow по форме не разобран');
	}
}

/** Элемент формы по идентификатору: он уникален среди элементов формы. */
function findItemById(items: FormItemDto[], itemId: string): FormItemDto | undefined {
	for (const item of items) {
		if (item.id === itemId) {
			return item;
		}
		const nested = findItemById(item.items ?? [], itemId);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

/** Элемент формы по имени. */
function findItemByName(items: FormItemDto[], itemName: string): FormItemDto | undefined {
	for (const item of items) {
		if (item.name === itemName) {
			return item;
		}
		const nested = findItemByName(item.items ?? [], itemName);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

/** Значение совпало со значением по умолчанию: в файле такого свойства быть не должно. */
function isDefaultValue(specs: FormItemPropertySpecDto[], property: string, value: string): boolean {
	return value === '' || value === (specs.find((spec) => spec.name === property)?.defaultValue ?? '');
}

/** Вид элемента формы по-русски: то же название, что в дереве элементов. */
const ITEM_KIND_LABELS: Record<string, string> = {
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

function controlKind(kind: string): PropertyControlKind {
	switch (kind) {
		case 'boolean':
			return 'boolean';
		case 'number':
			return 'number';
		case 'enum':
			return 'select';
		case 'localString':
		case 'formattedString':
			return 'multiline';
		default:
			return 'text';
	}
}

/** Свойства, которые md-sparrow пишет точечно: атрибуты и составные значения он не меняет. */
function editableSpec(spec: FormItemPropertySpecDto): boolean {
	return spec.attribute !== true && spec.kind !== 'complex';
}

/**
 * Свойства элемента формы для панели «Свойства».
 *
 * Состав берём из словаря формата: в файле лежат только изменённые свойства, а показывать нужно
 * весь набор вида элемента - со значениями по умолчанию там, где в файле ничего нет.
 * Без словаря (старая сборка md-sparrow) показываем то, что записано в файле.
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
			: editableSpec(spec) && !lockedByAdoption;
		let rowKind: PropertyControlKind = isDataPath ? 'dataPath' : controlKind(spec.kind);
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
			options: spec.values?.map((constant) => ({ value: constant, label: enumValueLabel(spec.name, constant) })),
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
		for (const event of item.events ?? []) {
			const row: PropertyRow = {
				key: `event.${event.name}`,
				label: event.name ?? '',
				kind: 'text',
				value: event.handler,
				readonly: true,
				hint: 'Обработчик события',
			};
			byGroup.set('События', [...(byGroup.get('События') ?? []), row]);
		}
	}

	const groups: PropertyGroup[] = [];
	for (const name of PROPERTY_GROUP_ORDER) {
		const rows = byGroup.get(name);
		if (rows && rows.length > 0) {
			groups.push({ title: name, rows });
		}
	}
	const baseSubtitle = ITEM_KIND_LABELS[item.type ?? ''] ?? item.type;
	return {
		title: item.name || ITEM_KIND_LABELS[item.type ?? ''] || 'Элемент формы',
		subtitle: adopted && baseSubtitle ? `${baseSubtitle} · Заимствован` : baseSubtitle,
		groups,
	};
}

/**
 * Открывает модуль формы соседней вкладкой и ставит курсор на процедуру-обработчик.
 * Модуля может не быть на диске: конфигуратор заводит его по факту файла, поэтому создаём пустой.
 */
async function openFormModuleAt(
	moduleFsPath: string,
	handler?: string,
	column?: vscode.ViewColumn,
	selectionRange?: { line: number; startColumn: number; endColumn: number }
): Promise<void> {
	try {
		if (await ensureBslModuleFile(moduleFsPath) === 'binary') {
			void vscode.window.showInformationMessage(
				`Модуль формы защищён паролем и хранится двоичным: ${path.basename(moduleFsPath, '.bsl')}.bin`
			);
			return;
		}
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(moduleFsPath));
		const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: column });
		if (selectionRange && selectionRange.line >= 0) {
			const start = new vscode.Position(selectionRange.line, Math.max(0, selectionRange.startColumn));
			const end = new vscode.Position(selectionRange.line, Math.max(selectionRange.startColumn, selectionRange.endColumn));
			editor.selection = new vscode.Selection(start, end);
			editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
			return;
		}
		if (!handler) {
			return;
		}
		const line = findHandlerLine(doc.getText(), handler);
		if (line >= 0) {
			const position = new vscode.Position(line, 0);
			editor.selection = new vscode.Selection(position, position);
			editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
		}
	} catch {
		void vscode.window.showWarningMessage(`Не удалось открыть модуль формы: ${path.basename(moduleFsPath)}`);
	}
}

/** Номер строки объявления процедуры или функции обработчика (-1, если не нашли). */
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
	/** Телеметрия нативного движка (без JRE / md-sparrow). */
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

/** Реквизит объекта-владельца: имя, синоним и тип значения. */
interface OwnerAttributeDto {
	name?: string;
	synonym?: string;
	type?: { types?: string[] };
}

/** Структура объекта-владельца: нужны имена, синонимы и типы реквизитов. */
interface OwnerStructureDto {
	internalName?: string;
	attributes?: OwnerAttributeDto[];
	/** Синонимы полей данных: измерения, ресурсы, признаки учёта. */
	childSynonyms?: Record<string, string>;
	tabularSections?: {
		name?: string;
		synonym?: string;
		attributes?: OwnerAttributeDto[];
		standardAttributeSynonyms?: Record<string, string>;
	}[];
	standardAttributeSynonyms?: Record<string, string>;
	commandSynonyms?: Record<string, string>;
}

/**
 * Подписи полей по пути к данным.
 *
 * Без заголовка платформа подписывает поле синонимом реквизита, а не его именем: у справочника
 * валют `Объект.Code` показывается как «Цифровой код». Синонимы стандартных реквизитов лежат
 * рядом с обычными, поэтому берутся из той же структуры; у табличной части они свои, и колонка
 * по `Объект.<ТЧ>.LineNumber` подписывается ими, а не именем элемента.
 *
 * Колонки динамического списка идут по полям его основной таблицы, поэтому синонимы объекта
 * подходят им, только когда список читает самого владельца формы.
 *
 * @param mainAttribute Имя главного реквизита формы: с него начинается путь к данным объекта.
 */
/**
 * Главный реквизит читает самого владельца формы, а не чужую таблицу.
 *
 * Основная таблица есть только у динамического списка: список над другим объектом подписывать
 * синонимами владельца нельзя, имена полей у них совпадают случайно.
 */
function readsOwner(mainAttribute: FormAttributeDto | undefined, structure: OwnerStructureDto): boolean {
	const table = mainAttribute?.mainTable;
	if (!table) {
		return true;
	}
	return Boolean(structure.internalName) && table.endsWith(`.${structure.internalName}`);
}

export function dataPathTitles(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string> {
	const out: Record<string, string> = {};
	// Реквизиты самой формы: путь к данным начинается с их имени.
	for (const attribute of formAttributes) {
		if (attribute.name && attribute.title) {
			out[attribute.name] = attribute.title;
		}
		for (const column of attribute.columns ?? []) {
			if (attribute.name && column.name && column.title) {
				out[`${attribute.name}.${column.name}`] = column.title;
			}
		}
	}
	if (!mainAttribute || !readsOwner(formAttributes.find((attribute) => attribute.name === mainAttribute), structure)) {
		return out;
	}
	for (const attribute of structure.attributes ?? []) {
		if (attribute.name && attribute.synonym) {
			out[`${mainAttribute}.${attribute.name}`] = attribute.synonym;
		}
	}
	for (const [name, synonym] of Object.entries(structure.childSynonyms ?? {})) {
		out[`${mainAttribute}.${name}`] = synonym;
	}
	for (const [name, synonym] of Object.entries(structure.standardAttributeSynonyms ?? {})) {
		out[`${mainAttribute}.${name}`] = synonym;
	}
	for (const section of structure.tabularSections ?? []) {
		if (!section.name) {
			continue;
		}
		if (section.synonym) {
			out[`${mainAttribute}.${section.name}`] = section.synonym;
		}
		for (const [name, synonym] of Object.entries(section.standardAttributeSynonyms ?? {})) {
			out[`${mainAttribute}.${section.name}.${name}`] = synonym;
		}
		for (const column of section.attributes ?? []) {
			if (column.name && column.synonym) {
				out[`${mainAttribute}.${section.name}.${column.name}`] = column.synonym;
			}
		}
	}
	return out;
}

/**
 * Типы реквизитов объекта по пути к данным.
 *
 * Кнопку выбора и календарь платформа даёт полю по типу реквизита, а не по его имени. Типы
 * реквизитов самой формы лежат в её содержимом, а типы за путём `Объект.<Реквизит>` приходят
 * только из структуры объекта-владельца.
 *
 * @param mainAttribute Имя главного реквизита формы: с него начинается путь к данным объекта.
 */
export function dataPathTypes(
	structure: OwnerStructureDto,
	mainAttribute: string,
	formAttributes: readonly FormAttributeDto[] = []
): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	if (!mainAttribute || !readsOwner(formAttributes.find((attribute) => attribute.name === mainAttribute), structure)) {
		return out;
	}
	for (const attribute of structure.attributes ?? []) {
		if (attribute.name && attribute.type?.types?.length) {
			out[`${mainAttribute}.${attribute.name}`] = attribute.type.types;
		}
	}
	for (const section of structure.tabularSections ?? []) {
		for (const column of section.attributes ?? []) {
			if (section.name && column.name && column.type?.types?.length) {
				out[`${mainAttribute}.${section.name}.${column.name}`] = column.type.types;
			}
		}
	}
	return out;
}

/** Вид элемента -> имя свойства -> значение по умолчанию. */
export type LayoutDefaults = Record<string, Record<string, string>>;

/** Свойства, от которых зависит вид превью; остальные умолчания webview не нужны. */
const LAYOUT_PROPERTIES = [
	'Group',
	'PagesRepresentation',
	'Representation',
	'ShowTitle',
	'TitleLocation',
	// Объединение: у группы со снятым заголовок встаёт слева в строку, а не сверху.
	'United',
	// Выравнивание в группе: по нему подписи и поля соседей встают в общие колонки.
	'ChildrenAlign',
	// Сквозное выравнивание: группы-соседи с ним ставят подписи в одну общую колонку.
	'ThroughAlign',
	// Растяжение: по нему свободное место строки и свободная высота формы достаются элементу.
	'HorizontalStretch',
	'VerticalStretch',
	// Командная панель: кнопка по умолчанию, состав подменю «Еще» и положение панели таблицы.
	'DefaultButton',
	'LocationInCommandBar',
	'Autofill',
	// Источник команд: с ним обычная панель и группа кнопок наполняются стандартными командами.
	'CommandSource',
	'CommandBarLocation',
	// Выравнивание кнопок: у автоматической панели своё свойство, у обычной своё.
	'HorizontalAlign',
	'HorizontalLocation',
	// Служебные части таблицы: строка поиска, состояние просмотра и управление поиском.
	'SearchStringLocation',
	'ViewStatusLocation',
	'SearchControlLocation',
	// Кнопки поля ввода: платформа рисует их справа от поля.
	'ChoiceButton',
	'ChoiceListButton',
	'DropListButton',
	'CreateButton',
	'OpenButton',
	'ClearButton',
	'SpinButton',
];

/**
 * Умолчания раскладки из словаря формата.
 *
 * Платформа пишет в файл только изменённые свойства, поэтому без умолчаний превью раскладывало бы
 * группу без записанной группировки вертикально, а платформа кладёт её элементы в строку.
 */
export function layoutDefaults(dictionary?: FormItemPropertyDictionary): LayoutDefaults {
	const out: LayoutDefaults = {};
	for (const [type, specs] of Object.entries(dictionary ?? {})) {
		const byName: Record<string, string> = {};
		for (const spec of specs) {
			if (LAYOUT_PROPERTIES.includes(spec.name) && spec.defaultValue !== undefined && spec.defaultValue !== '') {
				byName[spec.name] = spec.defaultValue;
			}
		}
		if (Object.keys(byName).length > 0) {
			out[type] = byName;
		}
	}
	return out;
}

async function loadFormViewerHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	viewModel: FormViewerViewModel
): Promise<string> {
	const template = await loadWebviewTemplateWithFragments(extensionUri, 'form-viewer.html');
	const agyCssUri = agyUiCssUri(webview, extensionUri);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'form-viewer.css'));
	const qbCssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.css'));
	const qbJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.js'));
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'form-viewer.js'));
	const nonce = createNonce();
	const uiTheme = viewModel.uiTheme ?? readAgyUiThemeConfig();
	const initialJson = JSON.stringify(viewModel).replaceAll('<', String.raw`\u003c`);
	return template
		.replaceAll('{{CSP_SOURCE}}', () => webview.cspSource)
		.replaceAll('{{NONCE}}', () => nonce)
		.replaceAll('{{AGY_UI_CSS_URI}}', () => agyCssUri)
		.replaceAll('{{AGY_UI_STYLE}}', () => uiTheme.visualStyle)
		.replaceAll('{{AGY_UI_ACCENT}}', () => uiTheme.accentTheme)
		.replaceAll('{{AGY_FORM_LAYOUT}}', () => uiTheme.formLayoutPreset)
		.replaceAll('{{CSS_URI}}', () => cssUri.toString())
		.replaceAll('{{QB_CSS_URI}}', () => qbCssUri.toString())
		.replaceAll('{{QB_JS_URI}}', () => qbJsUri.toString())
		.replaceAll('{{JS_URI}}', () => jsUri.toString())
		.replaceAll('{{INITIAL_JSON}}', () => initialJson)
		.replaceAll('{{FORM_TITLE}}', () => escapeHtml(viewModel.formTitle || viewModel.title));
}

function createNonce(): string {
	const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	let nonce = '';
	for (let i = 0; i < 32; i += 1) {
		nonce += alphabet[Math.floor(Math.random() * alphabet.length)];
	}
	return nonce;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}
