/**
 * Просмотр управляемой формы: дерево элементов, данные формы и схематичное превью.
 *
 * Содержимое `Ext/Form.xml` читает md-sparrow (`cf-form-content-get`), расширение разбором XML
 * не занимается.
 *
 * @module formViewerPanel
 */

import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { ensureMdSparrowRuntime } from './mdSparrowBootstrap';
import { runMdSparrowParamsMutation, runMdSparrowParamsRead, supportEnabled } from './mdSparrowParams';
import { mdSparrowSchemaFlagFromConfigurationXml } from './mdSparrowSchemaVersion';
import { logger } from '../../shared/logger';
import { ensureBslModuleFile } from './bslModuleFile';
import type {
	PropertyApplyHandler,
	PropertyControlKind,
	PropertyDataPathPickerHandler,
	PropertyEventActionHandler,
	PropertyGroup,
	PropertyPaletteState,
	PropertyPaletteViewProvider,
	PropertyRow,
	PropertyTypePickerHandler,
} from '../properties/propertyPaletteView';
import { PROPERTY_GROUP_ORDER, enumValueLabel, propertyGroupName, propertyLabel } from './formItemPropertySpec';
import { allowedEventsForItemType, defaultEventHandlerName, formEventLabel } from './formEventSpec';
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
	buildCommandHandlerStub,
	deleteEdtFormCommand,
	deleteEdtFormParameter,
	readEdtFormCommands,
	readEdtFormParameters,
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
	listEdtQueryDbCatalog,
	listEdtRoles,
	readEdtMainTableFields,
	readEdtQueryTableFields,
	readRefChildrenByType,
	resolveExpandableRefType,
	resolveStandardAttributeDisplay,
	resolveTableSourceColumns,
	type EdtFormTypeCatalog,
	type EdtMainTableGroup,
	type EdtQueryDbCategory,
	type EdtRefAttributeNode,
} from './edtFormTypeCatalog';
import {
	addEdtFormItem,
	deleteEdtFormItem,
	moveEdtFormItem,
	reparentEdtFormItem,
	replaceEdtTableColumns,
	suggestEdtFormItemName,
} from './edtFormItemMutator';
import {
	getDefaultFieldTypeForDataType,
	type AddFormItemKind,
} from './edtFormItemSpec';
import {
	extractQueryParameters,
	extractQuerySourceTables,
	generateQueryText,
	parseQueryTextToModel,
	validateDynamicListQuery,
	type QueryBuilderModel,
} from './edtQueryBuilder';
import {
	DATA_PATH_PROPERTY_KEYS,
	readEdtFormItemOwnProperties,
	updateEdtFormItemProperties,
} from './edtFormPropertyMutator';
import { loadEdtGlobalCommandsCatalog, type EdtGlobalCommandItem, type EdtGlobalCommandsCatalog } from './edtFormCommandsCatalog';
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
}

/** Содержимое формы, как его отдаёт md-sparrow. */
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
	}[];
	parameters?: { name?: string; type?: { types?: string[] }; key?: boolean; comment?: string }[];
	events?: FormEventDto[];
}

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
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>>,
	schema: string,
	cwd: string
): Promise<FormItemPropertyDictionary | undefined> {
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
async function loadStandardCommands(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>>,
	cwd: string
): Promise<StandardCommandsDto> {
	if (standardCommandCache) {
		return standardCommandCache;
	}
	const result = await runMdSparrowParamsRead(runtime, { op: 'cf-form-standard-commands' }, { cwd });
	if (result.exitCode !== 0) {
		log.warn('стандартные команды недоступны: кнопки останутся подписаны именами элементов');
		return {};
	}
	try {
		standardCommandCache = JSON.parse(result.stdout.trim()) as StandardCommandsDto;
		return standardCommandCache;
	} catch (e) {
		log.warn(`стандартные команды не разобраны: ${e instanceof Error ? e.message : String(e)}`);
		return {};
	}
}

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
	let schema: string;
	try {
		schema = await formSchemaFlag(params);
	} catch (e) {
		void vscode.window.showErrorMessage((e instanceof Error ? e.message : String(e)).slice(0, ERR_PREVIEW));
		endOpenPanel('form', params.formXmlFsPath);
		return;
	}

	const runtime = await ensureMdSparrowRuntime(context);
	log.info(`форма: открываем ${params.formXmlFsPath}`);
	let content: FormContentDto;
	let dictionary: FormItemPropertyDictionary | undefined;
	try {
		[content, dictionary] = await Promise.all([
			readFormContent(runtime, params.formXmlFsPath, schema, params.cwd),
			loadItemPropertyDictionary(runtime, schema, params.cwd),
		]);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		log.error(`форма: не прочитана ${params.formXmlFsPath}: ${msg}`);
		void vscode.window.showErrorMessage(`Не удалось прочитать форму. ${msg}`.slice(0, ERR_PREVIEW));
		endOpenPanel('form', params.formXmlFsPath);
		return;
	}

	const titles = await loadTitles(runtime, params, schema, content);

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel('1cFormViewer', params.title, vscode.ViewColumn.Active, {
		enableScripts: true,
		retainContextWhenHidden: true,
		localResourceRoots: [webviewRoot],
	});
	trackOpenPanel('form', params.formXmlFsPath, panel);
	endOpenPanel('form', params.formXmlFsPath);

	// Форма принадлежит объекту: правку запрещает поддержка самого объекта
	if (!supportEnabled()) {
		return undefined;
	}
	const support = await runMdSparrowParamsRead(
		runtime,
		{ op: 'cf-support-object-get', objectXml: params.formXmlFsPath },
		{ cwd: params.cwd }
	);
	let readonlyReason: string | undefined;
	if (support.exitCode === 0) {
		try {
			const state = JSON.parse(support.stdout.trim()) as { editable?: boolean; reason?: string };
			readonlyReason = state.editable === false ? state.reason : undefined;
		} catch {
			readonlyReason = undefined;
		}
	}
	const paletteOwner = params.formXmlFsPath;
	const isEdtForm = params.formXmlFsPath.toLowerCase().endsWith('.form');
	const edtSrcRoot = isEdtForm ? await detectEdtSrcRoot(params.formXmlFsPath) : undefined;
	const baseOwnerAttributeTree = { ...titles.ownerAttributeTree };
	const mdoRefChildrenCache = new Map<string, EdtRefAttributeNode[]>();
	const pushUpdatedContent = async (selectItemName?: string): Promise<void> => {
		const refTree = isEdtForm ? await buildReferenceAttributesForEdt(edtSrcRoot, content.attributes ?? []) : {};
		const mergedOwnerTree = { ...refTree, ...baseOwnerAttributeTree };
		const mainAttr = content.attributes?.find((attribute) => attribute.main);
		const main = mainAttr?.name ?? '';
		const formAttributes = content.attributes ?? [];
		const nextDataPaths = dataPathTitles(titles.structure ?? {}, main, formAttributes);
		const nextTypes = dataPathTypes(titles.structure ?? {}, main, formAttributes);
		void panel.webview.postMessage({
			type: 'content',
			content,
			ownerAttributeTree: mergedOwnerTree,
			dataPathTitles: nextDataPaths,
			dataPathTypes: nextTypes,
			...(selectItemName ? { selectItemName } : {}),
		});
	};
	let refTypes: MetadataRefTypeDictionary = {};
	if (isEdtForm && params.cfgPath) {
		const refRes = await runMdSparrowParamsRead(
			runtime,
			{ op: 'cf-list-ref-types', configurationXml: params.cfgPath, schemaVersion: schema },
			{ cwd: params.cwd }
		);
		if (refRes.exitCode === 0) {
			try {
				refTypes = JSON.parse(refRes.stdout.trim()) as MetadataRefTypeDictionary;
			} catch {
				refTypes = {};
			}
		}
	}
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
			const baseCmdByName = new Map((base.commands ?? []).map((c) => [c.name, c]));
			const mergedCommands =
				edtCommands.length > 0
					? edtCommands.map((c) => ({
							...baseCmdByName.get(c.name),
							name: c.name,
							title: c.title || baseCmdByName.get(c.name)?.title,
							action: c.action || baseCmdByName.get(c.name)?.action,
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
						}))
					: base.commands;
			const mergedParams =
				edtParams.length > 0
					? edtParams.map((p) => ({
							name: p.name,
							type: { types: p.valueType.types },
							key: p.keyParameter,
							comment: p.comment,
						}))
					: base.parameters;
			const mergedAttributes = (base.attributes ?? []).map((attr) => {
				if (!attr.name) {
					return attr;
				}
				const normTypes = (attr.type?.types ?? []).map(normalizeEdtTypeName);
				const isDyn = normTypes.length === 1 && normTypes[0] === 'DynamicList';
				const isVl = normTypes.length === 1 && normTypes[0] === 'ValueList';
				if (!isDyn && !isVl) {
					return attr;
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
					};
				}
				return {
					...attr,
					valueListItemTypes: det?.valueList?.itemValueType.types ?? [],
				};
			});
			const enrichItemFromXml = (item: FormItemDto): FormItemDto => {
				const edtProps = readEdtFormItemOwnProperties(formXml, { itemId: item.id, itemName: item.name });
				const mergedProps = { ...(item.properties ?? {}), ...edtProps };
				const nextChildren = item.items?.map(enrichItemFromXml);
				return {
					...item,
					name: edtProps.name || item.name,
					title: edtProps.Title !== undefined ? edtProps.Title : item.title,
					dataPath: edtProps.DataPath !== undefined ? edtProps.DataPath : item.dataPath,
					properties: mergedProps,
					...(nextChildren ? { items: nextChildren } : {}),
				};
			};
			const enrichedBase = normalizeFormContent({
				...base,
				items: base.items?.map(enrichItemFromXml),
			});
			return { ...enrichedBase, attributes: mergedAttributes, commands: mergedCommands, parameters: mergedParams };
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
	let activeEventAction: PropertyEventActionHandler | undefined;
	let activeTypePicker: PropertyTypePickerHandler | undefined;
	let activeDataPathPicker: PropertyDataPathPickerHandler | undefined;

	const pushPalette = (
		state: PropertyPaletteState,
		onApply?: PropertyApplyHandler,
		onEventAction?: PropertyEventActionHandler,
		onTypePicker?: PropertyTypePickerHandler,
		onDataPathPicker?: PropertyDataPathPickerHandler
	): void => {
		activeApply = onApply;
		activeEventAction = onEventAction;
		activeTypePicker = onTypePicker;
		activeDataPathPicker = onDataPathPicker;
		params.propertyPalette?.show(paletteOwner, state, onApply, undefined, onEventAction, onTypePicker, onDataPathPicker);
		void panel.webview.postMessage({
			type: 'paletteState',
			state,
			editable: onApply !== undefined,
		});
	};

	const clearPalette = (): void => {
		activeApply = undefined;
		activeEventAction = undefined;
		activeTypePicker = undefined;
		activeDataPathPicker = undefined;
		params.propertyPalette?.clear(paletteOwner);
		void panel.webview.postMessage({ type: 'paletteState', state: undefined, editable: false });
	};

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
		});
		const onApply: PropertyApplyHandler | undefined = canEdit
			? (edits) => applyEdits(itemId, itemName, specs, edits)
			: undefined;
		const onEvent: PropertyEventActionHandler = (eventKey, handlerName) =>
			handleEventAction(itemId, itemName, item.type, specs, eventKey, handlerName);
		const onDataPathPicker: PropertyDataPathPickerHandler | undefined = canEdit
			? async (key, currentValue) => {
					panel.reveal(panel.viewColumn, false);
					void panel.webview.postMessage({
						type: 'openDataPathPicker',
						payload: { key, currentValue, fromExternalPalette: true },
					});
				}
			: undefined;
		pushPalette(state, onApply, onEvent, undefined, onDataPathPicker);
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
		for (const [key, value] of Object.entries(edits)) {
			if (key.startsWith('event.')) {
				eventEntries.push([key.slice('event.'.length), value]);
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
					await fs.writeFile(params.formXmlFsPath, res.updatedXml, 'utf8');
				}
				const leftover = Object.entries(res.unhandledEdits);
				if (leftover.length > 0 && itemId) {
					const changes = leftover.map(([property, value]) => ({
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
			} else if (itemId) {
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
			let formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
			for (const [eventName, handlerName] of eventEntries) {
				formXml = upsertEdtFormItemEvent(formXml, currentName, eventName, handlerName);
			}
			await fs.writeFile(params.formXmlFsPath, formXml, 'utf8');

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
		rawHandlerName: string
	): Promise<PropertyPaletteState | undefined> => {
		const eventName = eventKey.startsWith('event.') ? eventKey.slice('event.'.length) : eventKey;
		const currentItem = (itemId ? findItemById(content.items ?? [], itemId) : undefined) ??
			(itemName ? findItemByName(content.items ?? [], itemName) : undefined);
		const resolvedName = currentItem?.name ?? itemName;
		const trimmed = rawHandlerName.trim();
		const targetHandler = trimmed || defaultEventHandlerName(resolvedName, eventName);
		const existing = currentItem?.events?.find((ev) => ev.name === eventName)?.handler;

		let updatedState: PropertyPaletteState | undefined;
		if (readonlyReason === undefined && isEdtForm && resolvedName && targetHandler !== existing) {
			updatedState = await applyEdits(itemId, resolvedName, specs, { [eventKey]: targetHandler });
		} else if (await ensureBslModuleFile(params.moduleFsPath) !== 'binary') {
			const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
			const ensured = ensureBslEventHandler(moduleText, eventName, targetHandler);
			if (ensured.created) {
				await fs.writeFile(params.moduleFsPath, ensured.updated, 'utf8');
				moduleHandlers = await readModuleHandlers(params.moduleFsPath);
			}
		}
		await openFormModuleAt(params.moduleFsPath, targetHandler, panel.viewColumn);
		if (!updatedState && currentItem) {
			updatedState = formItemProperties(currentItem, dictionary, {
				showAllEvents: true,
				moduleHandlers,
				isEdtForm,
				isDynamicListTable: isTableBoundToDynamicList(currentItem),
			});
		}
		void itemType;
		return updatedState;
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
		for (const ev of content.events ?? []) {
			if (ev.name) {
				eventMap.set(ev.name, ev.handler ?? '');
			}
		}
		const formEvents: PropertyRow[] = allowedEventsForItemType('Form').map((evSpec) => ({
			key: `event.${evSpec.name}`,
			label: evSpec.label,
			kind: 'event',
			value: eventMap.get(evSpec.name),
			readonly: !canEditRoot,
			hint: `${evSpec.name}(${evSpec.params.join(', ')})`,
			options: handlerOptions,
		}));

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
						{ key: 'width', label: 'Ширина', kind: 'number', value: rootProps?.width ?? '0', readonly: !canEditRoot },
						{ key: 'height', label: 'Высота', kind: 'number', value: rootProps?.height ?? '0', readonly: !canEditRoot },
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
					let formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const propEdits: Record<string, string> = {};
					const eventEdits: [string, string][] = [];
					for (const [k, v] of Object.entries(edits)) {
						if (k.startsWith('event.')) {
							eventEdits.push([k.slice('event.'.length), v]);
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
					await fs.writeFile(params.formXmlFsPath, formXml, 'utf8');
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
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
					return buildFormRootPalette();
				}
			: undefined;
		const onEvent: PropertyEventActionHandler | undefined = canEditRoot
			? async (eventKey, handlerName) => {
					const evName = eventKey.startsWith('event.') ? eventKey.slice('event.'.length) : eventKey;
					const targetHandler = handlerName.trim() || defaultEventHandlerName('', evName);
					let formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const existing = content.events?.find((ev) => ev.name === evName)?.handler;
					if (targetHandler !== existing) {
						formXml = upsertEdtFormRootEvent(formXml, evName, targetHandler);
						await fs.writeFile(params.formXmlFsPath, formXml, 'utf8');
					}
					if ((await ensureBslModuleFile(params.moduleFsPath)) !== 'binary') {
						const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
						const ensured = ensureBslEventHandler(moduleText, evName, targetHandler);
						if (ensured.created) {
							await fs.writeFile(params.moduleFsPath, ensured.updated, 'utf8');
							moduleHandlers = await readModuleHandlers(params.moduleFsPath);
						}
					}
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
					await openFormModuleAt(params.moduleFsPath, targetHandler, panel.viewColumn);
					return buildFormRootPalette();
				}
			: undefined;
		pushPalette(state, onApply, onEvent);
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
			typePayload?: { targetKind?: 'attribute' | 'column' | 'parameter' | 'valueListItemType'; attrName?: string; colName?: string; types?: string[]; qualifiers?: ValueTypeQualifiers };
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
			mainTable?: string;
			dynamicList?: DynamicListExtInfoDto;
			accessField?: 'view' | 'edit';
			accessValue?: AdjustableBooleanDto;
			functionalOptions?: string[];
		}) => {
			if (message?.type === 'openHandler' || message?.type === 'openModule') {
				await openFormModuleAt(params.moduleFsPath, message.handler, panel.viewColumn);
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
						groups: [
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
									{ key: 'shortcut', label: 'Сочетание клавиш', kind: 'text', value: details?.shortcut ?? fallback?.shortcut ?? '', readonly: !canEditCmd },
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
									{ key: 'functionalOptions', label: 'Функциональные опции', kind: 'text', value: details?.functionalOptions ?? '', readonly: true },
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
									{ key: 'picture', label: 'Картинка', kind: 'text', value: details?.picture ?? fallback?.picture ?? '', readonly: !canEditCmd },
								],
							},
						],
					};
				};

				let currentCmdName = message.commandName;
				const onCmdApply: PropertyApplyHandler | undefined = canEditCmd
					? async (edits) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const nextXml = updateEdtFormCommand(formXml, currentCmdName, {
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
							await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
							if (edits.action?.trim() && (await ensureBslModuleFile(params.moduleFsPath)) !== 'binary') {
								const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
								const proc = edits.action.trim();
								if (!moduleText.split(/\r?\n/).some((line) => declaresMethod(line, proc))) {
									const sep = moduleText.endsWith('\n') || moduleText === '' ? '' : '\n';
									await fs.writeFile(params.moduleFsPath, `${moduleText}${sep}${buildCommandHandlerStub(proc)}`, 'utf8');
									moduleHandlers = await readModuleHandlers(params.moduleFsPath);
								}
							}
							if (edits.name?.trim()) {
								currentCmdName = edits.name.trim();
							}
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							void panel.webview.postMessage({ type: 'content', content });
							return buildCmdPalette(currentCmdName);
						}
					: undefined;
				const onCmdEvent: PropertyEventActionHandler | undefined = canEditCmd
					? async (_eventKey, handlerName) => {
							const procName = handlerName.trim() || currentCmdName;
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const nextXml = updateEdtFormCommand(formXml, currentCmdName, { action: procName });
							await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
							if ((await ensureBslModuleFile(params.moduleFsPath)) !== 'binary') {
								const moduleText = await fs.readFile(params.moduleFsPath, 'utf8');
								if (!moduleText.split(/\r?\n/).some((line) => declaresMethod(line, procName))) {
									const sep = moduleText.endsWith('\n') || moduleText === '' ? '' : '\n';
									await fs.writeFile(params.moduleFsPath, `${moduleText}${sep}${buildCommandHandlerStub(procName)}`, 'utf8');
									moduleHandlers = await readModuleHandlers(params.moduleFsPath);
								}
							}
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							void panel.webview.postMessage({ type: 'content', content });
							await openFormModuleAt(params.moduleFsPath, procName, panel.viewColumn);
							return buildCmdPalette(currentCmdName);
						}
					: undefined;
				pushPalette(await buildCmdPalette(currentCmdName), onCmdApply, onCmdEvent);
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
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
							await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
							if (edits.name?.trim()) {
								currentParamName = edits.name.trim();
							}
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							void panel.webview.postMessage({ type: 'content', content });
							return buildParamPalette(currentParamName);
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
				pushPalette(await buildParamPalette(currentParamName), onParamApply, undefined, onParamTypePicker);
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					void panel.webview.postMessage({ type: 'content', content });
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

				const buildAttrPalette = async (targetAttr: string, targetCol?: string): Promise<PropertyPaletteState> => {
					const found = content.attributes?.find((a) => a.name === targetAttr);
					const foundCol = targetCol ? found?.columns?.find((c) => c.name === targetCol) : undefined;
					const details =
						isEdtForm && (attr.isFormAttribute || attr.isFormColumn)
							? readEdtFormAttributeDetails(await fs.readFile(params.formXmlFsPath, 'utf8'), targetAttr, targetCol)
							: undefined;
					const types = details?.valueType.types ?? (targetCol ? foundCol?.type?.types : found?.type?.types) ?? (attr.type ? [attr.type] : []);
					const qualifiers = details?.valueType.qualifiers ?? {};
					const isMainAttr = Boolean(!targetCol && (details?.main ?? found?.main ?? attr.main));
					const canChangeType = isEditableEntity && !isMainAttr;
					const profile = getFormAttributeTypeProfile(types, Boolean(targetCol));
					const isDynamicList = profile.objectSectionKind === 'dynamicList';
					const isValueList = profile.objectSectionKind === 'valueList';
					const dyn = details?.dynamicList ?? (isDynamicList ? { mainTable: found?.mainTable || '', hasXmlExtInfo: false } : undefined);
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
							await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
							if (edits.name?.trim()) {
								if (currentColName) {
									currentColName = edits.name.trim();
								} else {
									currentAttrName = edits.name.trim();
								}
							}
							content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
							await pushUpdatedContent();
							return buildAttrPalette(currentAttrName, currentColName);
						}
					: undefined;
				const onAttrTypePicker: PropertyTypePickerHandler | undefined = isEditableEntity
					? async (pickerKey) => {
							const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
							const curDetails = readEdtFormAttributeDetails(formXml, currentAttrName, currentColName);
							if (pickerKey === 'repairExtInfo') {
								const nextXml = repairEdtFormAttributeExtInfo(formXml, currentAttrName);
								await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'dl.mainTable:clear') {
								const nextXml = updateEdtFormAttribute(formXml, currentAttrName, {
									dynamicList: { mainTable: '' },
								});
								await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'functionalOptions:clear') {
								const nextXml = currentColName
									? updateEdtFormAttributeColumn(formXml, currentAttrName, currentColName, { functionalOptions: [] })
									: updateEdtFormAttribute(formXml, currentAttrName, { functionalOptions: [] });
								await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
								await notifyAttributeUpdated(currentAttrName, currentColName);
								return buildAttrPalette(currentAttrName, currentColName);
							}
							if (pickerKey === 'vl.itemValueType:clear') {
								const nextXml = updateEdtFormAttribute(formXml, currentAttrName, {
									valueList: { itemValueType: { types: [], qualifiers: {} } },
								});
								await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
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
								void panel.webview.postMessage({
									type: 'openDynamicListModal',
									payload: {
										attrName: currentAttrName,
										dynamicList: dlDto,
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
				pushPalette(await buildAttrPalette(currentAttrName, currentColName), onAttrApply, undefined, onAttrTypePicker);
				return;
			}
			if (message?.type === 'applyAttributeType' && message.typePayload) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				const p = message.typePayload;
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
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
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
							params.propertyPalette?.show(paletteOwner, nextState, activeApply, undefined, activeEventAction, activeTypePicker, activeDataPathPicker);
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
			if (message?.type === 'loadQueryDbCatalog') {
				const catalog: EdtQueryDbCategory[] = isEdtForm ? await listEdtQueryDbCatalog(edtSrcRoot) : [];
				void panel.webview.postMessage({ type: 'queryDbCatalogLoaded', catalog });
				return;
			}
			if (message?.type === 'queryDbExpandTable' && message.queryTable) {
				const fields = isEdtForm ? await readEdtQueryTableFields(edtSrcRoot, message.queryTable) : [];
				void panel.webview.postMessage({
					type: 'queryDbTableFieldsLoaded',
					queryTable: message.queryTable,
					fields,
				});
				return;
			}
			if (message?.type === 'buildQueryFromAst' && message.queryModel) {
				const queryText = generateQueryText(message.queryModel);
				const sourceTables = extractQuerySourceTables(queryText);
				const extractedParams = extractQueryParameters(queryText);
				void panel.webview.postMessage({
					type: 'queryTextBuiltFromAst',
					queryText,
					sourceTables,
					extractedParams,
				});
				return;
			}
			if (message?.type === 'parseQueryToAst') {
				const queryText = message.queryText ?? '';
				const queryModel = parseQueryTextToModel(queryText);
				const sourceTables = extractQuerySourceTables(queryText);
				const extractedParams = extractQueryParameters(queryText);
				void panel.webview.postMessage({
					type: 'queryAstParsed',
					queryModel,
					sourceTables,
					extractedParams,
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
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
					await notifyAttributeUpdated(message.attrName, message.colName);
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'applyFunctionalOptions' && message.attrName && Array.isArray(message.functionalOptions)) {
				if (!isEdtForm || readonlyReason !== undefined) {
					return;
				}
				try {
					const formXml = await fs.readFile(params.formXmlFsPath, 'utf8');
					const upd = { functionalOptions: message.functionalOptions };
					const nextXml = message.colName
						? updateEdtFormAttributeColumn(formXml, message.attrName, message.colName, upd)
						: updateEdtFormAttribute(formXml, message.attrName, upd);
					await fs.writeFile(params.formXmlFsPath, nextXml, 'utf8');
					await notifyAttributeUpdated(message.attrName, message.colName);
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
						await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
						await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
						isDynamicList: message.isDynamicList,
					});
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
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
						await fs.writeFile(params.formXmlFsPath, colRes.xml, 'utf8');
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
					await fs.writeFile(params.formXmlFsPath, updatedXml, 'utf8');
					content = await enrichContentFromEdt(await readFormContent(runtime, params.formXmlFsPath, schema, params.cwd));
					await pushUpdatedContent();
					clearPalette();
				} catch (e) {
					void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			if (message?.type === 'dataPathSelected' && message.key) {
				params.propertyPalette?.setDraftValue(message.key, message.value ?? '');
				return;
			}
			if (message?.type === 'applyPaletteEdits' && message.edits) {
				if (!activeApply) {
					void panel.webview.postMessage({ type: 'paletteApplied', ok: false, error: 'Свойства только для чтения' });
					return;
				}
				try {
					const nextState = await activeApply(message.edits);
					params.propertyPalette?.show(paletteOwner, nextState ?? { title: '', groups: [] }, activeApply, undefined, activeEventAction, activeTypePicker, activeDataPathPicker);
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
							params.propertyPalette?.show(paletteOwner, nextState, activeApply, undefined, activeEventAction, activeTypePicker, activeDataPathPicker);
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
				await vscode.commands.executeCommand('1c-agy-tools-properties-palette.focus');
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
	panel.onDidDispose(() => params.propertyPalette?.clear(paletteOwner), undefined, context.subscriptions);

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
			tableCommandBar: titles.tableCommandBar,
			tableKinds: titles.tableKinds,
			autoCommandBarKnown: titles.autoCommandBarKnown,
			canEditAttributes: isEdtForm && readonlyReason === undefined,
			typeCatalog,
			globalCommands,
			formEventsSpec: allowedEventsForItemType('Form'),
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
	const name = type.startsWith('cfg:') ? type.slice('cfg:'.length) : '';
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

async function loadTitles(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>>,
	params: OpenFormViewerParams,
	schema: string,
	content: FormContentDto
): Promise<{
	dataPaths: Record<string, string>;
	types: Record<string, string[]>;
	ownerAttributeTree: Record<string, OwnerAttributeNode[]>;
	commands: Record<string, string>;
	commandsAtRight: string[];
	autoCommandBar: StandardCommandDto[];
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
	const standardCommands = await loadStandardCommands(runtime, params.cwd);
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
		autoCommandBar: autoCommandBarButtons(content, standardCommands, await ownerHasHelp(objectXml)),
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

/** Содержимое формы от md-sparrow; ошибка чтения приходит текстом. */
async function readFormContent(
	runtime: Awaited<ReturnType<typeof ensureMdSparrowRuntime>>,
	formXmlFsPath: string,
	schema: string,
	cwd: string
): Promise<FormContentDto> {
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

export function formItemProperties(
	item: FormItemDto,
	dictionary?: FormItemPropertyDictionary,
	options?: FormItemPropertyOptions
): PropertyPaletteState {
	const written = item.properties ?? {};
	const adopted = isAdopted(item.objectBelonging ?? written.objectBelonging ?? written.ObjectBelonging);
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
		const isEditableRow = options?.isEdtForm
			? spec.name !== 'id' && spec.kind !== 'complex' && !lockedByAdoption
			: editableSpec(spec) && !lockedByAdoption;
		const row: PropertyRow = {
			key: spec.name,
			label: propertyLabel(spec.name),
			kind: isDataPath ? 'dataPath' : controlKind(spec.kind),
			value: value === '' ? undefined : value,
			readonly: !isEditableRow,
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
	for (const ev of item.events ?? []) {
		if (ev.name) {
			handlerByEvent.set(ev.name, ev.handler ?? '');
		}
	}
	const handlerOptions = (options?.moduleHandlers ?? []).map((h) => ({ value: h, label: h }));

	if (options?.showAllEvents) {
		const seen = new Set<string>();
		for (const evSpec of allowedEventsForItemType(item.type)) {
			seen.add(evSpec.name);
			const paramsText = evSpec.params.length > 0 ? `(${evSpec.params.join(', ')})` : '()';
			const row: PropertyRow = {
				key: `event.${evSpec.name}`,
				label: evSpec.label,
				kind: 'event',
				value: handlerByEvent.get(evSpec.name),
				readonly: false,
				hint: `${evSpec.name}${paramsText}`,
				options: handlerOptions,
			};
			byGroup.set('События', [...(byGroup.get('События') ?? []), row]);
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
	column?: vscode.ViewColumn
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
	const templatePath = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'form-viewer.html');
	const template = await fs.readFile(templatePath.fsPath, 'utf8');
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'form-viewer.css'));
	const qbJsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'query-builder.js'));
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'form-viewer.js'));
	const nonce = createNonce();
	const initialJson = JSON.stringify(viewModel).replaceAll('<', String.raw`\u003c`);
	return template
		.replaceAll('{{CSP_SOURCE}}', () => webview.cspSource)
		.replaceAll('{{NONCE}}', () => nonce)
		.replaceAll('{{CSS_URI}}', () => cssUri.toString())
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
