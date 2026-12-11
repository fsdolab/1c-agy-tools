import { CONVENTIONAL_PATHS, projectPaths } from '../../shared/projectPaths';
import { directoryKey, invalidateProjectLayout, PROJECT_FILE, resolveProjectLayout, sameOrUnder } from '../../shared/projectLayout';
import {
	currentRoot,
	onDidChangeCurrentProject,
	onDidChangeProjects,
	projectByRoot,
	projectDisplayName,
	projectOf,
	runWithProject,
} from '../../shared/workspaceProjects';
import { onDidChangeProjectLayout } from '../../shared/projectLayoutWatch';
import { logger } from '../../shared/logger';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createEdtProject, validateEdtProject } from '../edt/edtCommands';
import { createOneScriptTask } from '../../commands/oscriptTasksCommands';
import { OneScriptGroupTreeItem, OneScriptMemberTreeItem, OneScriptTaskTreeItem, OneScriptTasksGroupTreeItem } from './oneScriptPackageTree';
import { removePackageMember } from '../../shared/packagedef';
import { createOneScriptPackageMember } from './oneScriptPackageCreate';
import { detachProject, edtProjectName, ensureProjectRegistered } from '../edt/edtRunner';
import { TaskOutputChain } from '../tasks/vrunnerTask';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BSP_REGISTRATION_MARKER, buildBspRegistration } from './bspRegistration';
import { findBslQueryResultBlocks, isQueryStringLiteralAt } from './bslQueryWizard';
import { openBslQueryBuilderPanel } from './queryBuilderPanel';
import {
	ensureMdSparrowRuntime,
	type MdSparrowRuntime,
} from './mdSparrowBootstrap';
import {
	listEdtConfigurationObjectsByTag,
	parseMdBoilerplateKindFromCommandArgs,
} from './metadataBoilerplateNames';
import { createEdtObject, isEdtObjectKind, suggestEdtObjectName } from './edtRegisterBuilder';
import {
	childKindAddedMessage,
	childKindIsMutatable,
	childKindNeedsTabularSection,
	childKindOfSection,
	childKindTitle,
	childMutationOp,
	childSupportElementKey,
	type ChildMutationMode,
	type MutatableChildKind,
} from './metadataChildMutations';
import { createMdSparrowMutationRunner } from './mdSparrowMutationQueue';
import { stopMdSparrowResidents } from './mdSparrowRunner';
import type { MetadataFilterViewProvider } from './metadataFilterView';
import { METADATA_NAVIGATOR_VIEW_ID, type MetadataNavigatorViewProvider } from './metadataNavigatorView';
import { MetadataSearchViewProvider } from './metadataSearchView';
import { readAgyUiThemeConfig, updateMetadataNavigatorMode } from '../../shared/agyUiTheme';
import { computeSubsystemFilter, findSubsystemByName, loadSubsystemTrees } from './metadataSubsystemFilter';
import {
	getEdtEnumValueLabels,
	mdObjectKindLabel,
	openMetadataObjectPropertiesEditor,
	readEdtConfigurationPropertiesAdapted,
	readEdtObjectPropertiesAdapted,
	readEdtRefTypesDictionary,
	runMdSparrowJson,
	writeEdtConfigurationPropertiesAdapted,
	writeEdtObjectPropertiesAdapted,
} from './metadataObjectPropertiesPanel';
import {
	readEdtConfigurationProperties,
	readEdtObjectStructure,
	type EdtChildCollectionKind,
} from './edtMdoParser';
import {
	addEdtExternalArtifact,
	addEdtMdChildNode,
	addEdtObjectForm,
	deleteEdtMdChildNode,
	deleteEdtMdObject,
	deleteEdtObjectForm,
	duplicateEdtMdChildNode,
	duplicateEdtMdObject,
	initEmptyEdtCfe,
	renameEdtMdChildNode,
	renameEdtMdObject,
} from './edtMdoMutator';
import {
	readEdtObjectSupport,
	readEdtSupportRules,
	removeEdtSupport,
	setEdtSupportElementMode,
	setEdtSupportObjectMode,
} from './edtSupportRules';
import { getEdtObjectEnums } from './edtEnumCatalog';
import {
	adoptObjectToEdtExtension,
	getAvailableModulesForObjectKind,
	parseExtensionConfigurationMdo,
} from '../extensions/cfeAdoptCore';
import { PRIMITIVE_TYPES, refTypeName } from './metadataObjectEditSpec';
import { childNodeDtoList } from '../properties/childNodePropertiesSpec';
import { openFormViewer } from './formViewerPanel';
import {
	configurationModuleFile,
	formContentFileOf,
	formDescriptorFileOf,
	formModuleFileOf,
	formModuleNextTo,
	formatOfFile,
	moduleFileOf,
	objectDirectoryOf,
	templateContentFileOf,
	templateDescriptorFileOf,
} from '../../shared/objectPaths';
import { ensureBslModuleFile } from './bslModuleFile';
import type { PropertyPaletteViewProvider } from '../properties/propertyPaletteView';
import { registerMetadataPaletteSource, showItemInPropertyPalette } from '../properties/metadataPaletteSource';
import {
	openMetadataSourcePropertiesPanel,
	type SourcePropertiesDto,
	type SourcePropertyDictionaries,
	type SourceSupportState,
} from './metadataSourcePropertiesPanel';
import { mdSparrowSchemaFlagFromConfigurationXml } from './mdSparrowSchemaVersion';
import { pickDumpFormat, pickEdtPlatform } from './dumpFormatPick';
import { externalArtifactTarget } from './externalArtifactTarget';
import { sourceFormatPicks } from './sourceFormatPick';
import {
	runMdSparrowParamsMutation,
	runMdSparrowParamsRead,
	type MdSparrowParams,
	supportEnabled,
} from './mdSparrowParams';
import { openDcsEditorPanel } from './dcsEditorPanel';
import { resolveDcsTemplatePath } from './edtDcsModel';
import { openRoleRightsPanel } from './roleRightsPanel';
import { openPredefinedEditorPanel } from './predefinedEditorPanel';
import { isPredefinedSupportedKind } from './predefinedSpec';
import { openSpreadsheetPanel } from '../spreadsheet/openSpreadsheetPanel';
import { classifyTemplateContent, findTemplateContent } from '../spreadsheet/templateContent';
import { loadProjectMetadataTree } from './metadataTreeService';
import { openErCanvasPanel } from './er/erCanvasPanel';
import type { ErScope } from './er/erTypes';
import {
	defaultMetadataLeafOpenCommand,
	isMetadataCommonForm,
	MetadataErrorTreeItem,
	MetadataNoticeTreeItem,
	MetadataLeafTreeItem,
	MetadataObjectNodeTreeItem,
	MetadataObjectSectionTreeItem,
	MetadataSourceTreeItem,
	childNodeSupport,
	metadataCommandConfiguration,
	metadataCommandRoot,
	objectModuleFilePath,
	objectModuleKindsForType,
	type MetadataTreeDataProvider,
	type ObjectModuleKind,
} from './metadataTreeView';
import { notifyQuiet } from '../../shared/notify';
import { showComponentError } from '../../shared/githubToken';
import { uiOnlyHandler } from '../../shared/agentGate';
import { describeComponentState, readComponentStates } from '../../shared/componentsRegistry';
import { CfDumpFinding, DumpValidationDiagnostics } from './dumpValidationDiagnostics';
import { edtProjectDirOf, metadataCompileTarget, sourceDirectoryOf, type MetadataCompileKind } from './metadataCompileTarget';
import { ArtifactCommands } from '../../commands/artifactCommands';
import { pickProjectDirectory } from '../../commands/baseCommand';
import { projectRelativePath } from '../../commands/projectScope';

export interface RegisterMetadataFeatureParams {
	context: vscode.ExtensionContext;
	metadataTreeProvider: MetadataTreeDataProvider;
	metadataTreeView: vscode.TreeView<vscode.TreeItem>;
	metadataSearchProvider: MetadataSearchViewProvider;
	metadataFilterProvider: MetadataFilterViewProvider;
	metadataNavigatorProvider?: MetadataNavigatorViewProvider;
	propertyPaletteProvider: PropertyPaletteViewProvider;
}

/** Правила поддержки: слова и порядок окна правила поддержки конфигуратора. */
/** Подчинённые объекты в ответе о строении: вид и файл содержимого приходят вместе с именем. */
interface ObjectChildrenDto {
	forms?: { name?: string; formType?: string; contentFile?: string }[];
	templates?: { name?: string; templateType?: string; contentFile?: string; binaryContent?: boolean }[];
}

const SUPPORT_RULE_PICKS: ReadonlyArray<{ readonly label: string; readonly mode: string }> = [
	{ label: 'Объект поставщика не редактируется', mode: '0' },
	{ label: 'Объект поставщика редактируется с сохранением поддержки', mode: '1' },
	{ label: 'Объект поставщика снят с поддержки', mode: '2' },
];

/** Область правила: у конфигуратора это флажок «Установить для подчинённых объектов». */
const SUPPORT_SCOPE_PICKS: ReadonlyArray<{ readonly label: string; readonly children: boolean }> = [
	{ label: 'Без подчинённых объектов', children: false },
	{ label: 'С подчинёнными объектами', children: true },
];

/** Спрашивает правило поддержки и область; пусто, когда выбор прерван. */
async function askSupportRule(
	subject: string
): Promise<{ mode: string; label: string; children: boolean } | undefined> {
	const picked = await vscode.window.showQuickPick([...SUPPORT_RULE_PICKS], {
		placeHolder: `Правило поддержки: ${subject}`,
	});
	if (!picked) {
		return undefined;
	}
	const scope = await vscode.window.showQuickPick([...SUPPORT_SCOPE_PICKS], {
		placeHolder: 'Установить правило для подчинённых объектов?',
	});
	if (!scope) {
		return undefined;
	}
	return { mode: picked.mode, label: picked.label, children: scope.children };
}

/**
 * Каталог нового проекта расширения: рядом с проектом конфигурации, под именем
 * «<Базовый проект>.<Расширение>», как называет расширения сама 1С:EDT.
 *
 * @param configurationMdo - Описание расширяемой конфигурации
 * @param name - Имя расширения
 */
export function extensionProjectDir(configurationMdo: string, name: string, workspaceRoot?: string, extensionsContainer?: string): string {
	const projectDir = path.dirname(path.dirname(path.dirname(configurationMdo)));
	const extFolderName = `${edtProjectName(projectDir)}.${name}`;
	if (workspaceRoot && path.dirname(projectDir) !== workspaceRoot) {
		const candidates = [
			...(extensionsContainer ? [path.resolve(workspaceRoot, extensionsContainer)] : []),
			path.join(workspaceRoot, 'cfe'),
			path.join(workspaceRoot, CONVENTIONAL_PATHS.cfe),
		];
		for (const candidate of candidates) {
			if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
				return path.join(candidate, extFolderName);
			}
		}
	}
	return path.join(path.dirname(projectDir), extFolderName);
}

/**
 * Регистрирует проект расширения в рабочей области 1С:EDT (.metadata) с кнопкой повтора при блокировке.
 */
async function registerEdtExtensionInWorkspace(cfeRoot: string, root: string, name: string, created = false): Promise<void> {
	const reg = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Подключение расширения «${name}» к рабочей области 1С:EDT...`,
		},
		() => ensureProjectRegistered(cfeRoot, root, root, new TaskOutputChain(true))
	);
	if (reg.exitCode === 0) {
		notifyQuiet(
			created
				? `Расширение ${name} создано и подключено к рабочей области 1С:EDT`
				: `Расширение «${name}» подключено к рабочей области 1С:EDT`
		);
		return;
	}
	const prefix = created ? `Расширение «${name}» создано в ${cfeRoot}, но не подключено к рабочей области 1С:EDT` : `Не удалось подключить расширение «${name}» к рабочей области 1С:EDT`;
	const action = await vscode.window.showWarningMessage(
		`${prefix} (${reg.error ?? 'импортируйте проект в EDT вручную'}).`,
		'Повторить подключение'
	);
	if (action === 'Повторить подключение') {
		await registerEdtExtensionInWorkspace(cfeRoot, root, name, created);
	}
}

const METADATA_TREE_VIEW_ID = '1c-agy-tools-metadata-tree';

type CommandHandler = Parameters<typeof vscode.commands.registerCommand>[1];

/**
 * Команда над узлом дерева выполняется в проекте дерева, над файлом в проекте файла, выбор проекта не меняется.
 * Без узла в аргументах команда выполняется в текущем проекте либо в корне вызова.
 *
 * @param treeRoot - Корень проекта, который показывает дерево
 */
function registerTreeCommand(id: string, handler: CommandHandler, treeRoot: () => string | undefined): vscode.Disposable {
	return vscode.commands.registerCommand(id, (...args: unknown[]) =>
		runWithProject(metadataCommandRoot(args, treeRoot(), projectOf), () => handler(...args))
	);
}

/**
 * Регистрирует команды и runtime-обработчики фичи «1С: Метаданные».
 */
export function registerMetadataFeature(
	params: RegisterMetadataFeatureParams
): vscode.Disposable[] {
	const {
		context,
		metadataTreeProvider,
		metadataTreeView,
		metadataSearchProvider,
		metadataFilterProvider,
		metadataNavigatorProvider,
		propertyPaletteProvider,
	} = params;

	const registerMetadataCommand = (id: string, handler: CommandHandler): vscode.Disposable =>
		registerTreeCommand(id, handler, () => metadataTreeProvider.projectRoot);

	function getActiveMetadataSelection(item?: vscode.TreeItem): vscode.TreeItem | undefined {
		if (item) {
			return item;
		}
		if (
			metadataNavigatorProvider &&
			readAgyUiThemeConfig().metadataNavigatorMode !== 'native' &&
			(metadataNavigatorProvider.selectedItem !== undefined || metadataNavigatorProvider.visible)
		) {
			return metadataNavigatorProvider.selectedItem ?? metadataTreeView.selection[0];
		}
		return metadataTreeView.selection[0];
	}

	const MD_SPARROW_CLI_ERR_PREVIEW = 500;
	const artifactCommands = new ArtifactCommands();

	// Палитра показывает свойства выделенного в дереве: объект, конфигурацию, внешний отчёт.
	const paletteSource = registerMetadataPaletteSource({
		context,
		metadataTreeProvider,
		metadataTreeView,
		propertyPaletteProvider,
		navigatorSelectionChanges: metadataNavigatorProvider?.onDidChangeSelection,
		getActiveSelection: () => getActiveMetadataSelection(),
		getPaletteMode: () => readAgyUiThemeConfig().propertyPaletteMode,
	});

	/**
	 * Показывает в дереве объект, которому принадлежит файл: сам XML, модуль, форму или макет.
	 * Дерево читается один раз за сеанс, поэтому пустое сперва обновляем.
	 */
	async function revealMetadataObjectInTree(uri: vscode.Uri | undefined): Promise<void> {
		if (!uri || uri.scheme !== 'file') {
			void vscode.window.showInformationMessage('Нет открытого файла, для которого искать объект метаданных.');
			return;
		}
		if (!metadataTreeProvider.getCachedTree()) {
			await metadataTreeProvider.refresh();
		}
		const location = await metadataTreeProvider.locateFile(uri.fsPath, projectOf(uri));
		if (location && 'otherProject' in location) {
			const project = projectByRoot(location.otherProject);
			void vscode.window.showInformationMessage(
				`Файл относится к проекту ${project ? projectDisplayName(project) : location.otherProject}, а дерево метаданных показывает текущий проект.`
			);
			return;
		}
		if (!location) {
			void vscode.window.showInformationMessage(
				`Объект метаданных для файла не найден: ${path.basename(uri.fsPath)}`
			);
			return;
		}
		const leaf = location.node;
		if (metadataTreeProvider.isHiddenByFilter(leaf)) {
			const reset = 'Сбросить отбор';
			const answer = await vscode.window.showWarningMessage(
				'Объект скрыт поиском или отбором по подсистемам, поэтому в дереве его не видно.',
				reset
			);
			if (answer !== reset) {
				return;
			}
			metadataSearchProvider.clear();
			metadataFilterProvider.clear();
			metadataNavigatorProvider?.resetFilters();
		}
		if (readAgyUiThemeConfig().metadataNavigatorMode !== 'native' && metadataNavigatorProvider) {
			await vscode.commands.executeCommand(`${METADATA_NAVIGATOR_VIEW_ID}.focus`);
			await metadataNavigatorProvider.revealItem(leaf);
			return;
		}
		await vscode.commands.executeCommand('1c-agy-tools-metadata-tree.focus');
		await metadataTreeView.reveal(leaf, { select: true, focus: true, expand: false });
	}

	const runMdSparrowMutation = createMdSparrowMutationRunner();

	/** Находки проверки выгрузки живут в своей коллекции: их снимает и ставит только проверка. */
	const dumpValidation = new DumpValidationDiagnostics();

	/** Конфигурация для команды дерева: по узлу или выделению, из палитры команд основная. */
	function resolveCfPathsFromMetadataTree(commandArgs: readonly unknown[] = []): { cfgPath: string; cfRoot: string } | undefined {
		const fromTree = metadataCommandConfiguration(commandArgs, getActiveMetadataSelection());
		if (fromTree) {
			return fromTree;
		}
		const cfgPath = metadataTreeProvider.configurationXml;
		const cfRoot = metadataTreeProvider.resolveCfRoot();
		if (cfgPath && cfRoot) {
			return { cfgPath, cfRoot };
		}
		return undefined;
	}

	const metadataObjectTypeToXmlTag: Record<string, string> = {
		Catalog: 'Catalog',
		Enum: 'Enum',
		Constant: 'Constant',
		Document: 'Document',
		Report: 'Report',
		DataProcessor: 'DataProcessor',
		Task: 'Task',
		ChartOfAccounts: 'ChartOfAccounts',
		ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
		ChartOfCalculationTypes: 'ChartOfCalculationTypes',
		CommonModule: 'CommonModule',
		Subsystem: 'Subsystem',
		SessionParameter: 'SessionParameter',
		ExchangePlan: 'ExchangePlan',
		CommonAttribute: 'CommonAttribute',
		CommonPicture: 'CommonPicture',
		DocumentNumerator: 'DocumentNumerator',
		ExternalDataSource: 'ExternalDataSource',
		Role: 'Role',
		InformationRegister: 'InformationRegister',
		AccumulationRegister: 'AccumulationRegister',
		AccountingRegister: 'AccountingRegister',
		CalculationRegister: 'CalculationRegister',
		BusinessProcess: 'BusinessProcess',
		DocumentJournal: 'DocumentJournal',
		Sequence: 'Sequence',
		FilterCriterion: 'FilterCriterion',
		EventSubscription: 'EventSubscription',
		ScheduledJob: 'ScheduledJob',
		Bot: 'Bot',
		FunctionalOption: 'FunctionalOption',
		FunctionalOptionsParameter: 'FunctionalOptionsParameter',
		DefinedType: 'DefinedType',
		SettingsStorage: 'SettingsStorage',
		CommonCommand: 'CommonCommand',
		CommandGroup: 'CommandGroup',
		CommonForm: 'CommonForm',
		CommonTemplate: 'CommonTemplate',
		XDTOPackage: 'XDTOPackage',
		WebService: 'WebService',
		HTTPService: 'HTTPService',
		WSReference: 'WSReference',
		IntegrationService: 'IntegrationService',
		StyleItem: 'StyleItem',
		Style: 'Style',
		Language: 'Language',
	};

	function resolveSelectedMetadataLeaf(item?: MetadataLeafTreeItem): MetadataLeafTreeItem | undefined {
		if (item instanceof MetadataLeafTreeItem) {
			return item;
		}
		const selected = getActiveMetadataSelection();
		if (selected instanceof MetadataLeafTreeItem) {
			return selected;
		}
		return undefined;
	}

	function resolveSelectedMetadataSource(item?: MetadataSourceTreeItem): MetadataSourceTreeItem | undefined {
		if (item instanceof MetadataSourceTreeItem) {
			return item;
		}
		const selected = getActiveMetadataSelection();
		if (selected instanceof MetadataSourceTreeItem) {
			return selected;
		}
		return undefined;
	}

	/** Каталоги расширений выгрузки конфигуратора из раскладки. */
	async function listExtensionRoots(): Promise<string[]> {
		const root = currentRoot();
		if (!root) {
			return [];
		}
		const layout = await resolveProjectLayout(root);
		return [...layout.extensions, ...layout.testExtensions]
			.filter((extension) => extension.format === 'designer')
			.map((extension) => extension.dir);
	}

	async function openTextFile(pathToOpen: string): Promise<void> {
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pathToOpen));
		await vscode.window.showTextDocument(doc, { preview: false });
	}

	/**
	 * Версия формата основной конфигурации.
	 *
	 * Нужна там, где у объекта своего Configuration.xml нет: у внешних отчётов и
	 * обработок. Без неё чтение формы и свойств останавливалось на «не удалось
	 * определить схему XSD».
	 */
const CHILD_KIND_TO_EDT: Readonly<Record<MutatableChildKind, EdtChildCollectionKind>> = {
	attribute: 'attribute',
	tabularSection: 'tabularSection',
	tabularAttribute: 'tabularAttribute',
	dimension: 'dimension',
	resource: 'resource',
	value: 'enumValue',
	command: 'command',
	accountingFlag: 'accountingFlag',
	extDimensionAccountingFlag: 'extDimensionAccountingFlag',
};

function escapeEdtXmlText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function isStandaloneEdtExternalProject(mdoPath: string): { standalone: boolean; projectDir: string; containerDir: string; objectDir: string } {
	const objectDir = path.dirname(mdoPath);
	const containerDir = path.dirname(objectDir);
	const srcDir = path.dirname(containerDir);
	const projectDir = path.dirname(srcDir);
	const standalone =
		path.basename(srcDir) === 'src' &&
		fs.existsSync(path.join(projectDir, '.project')) &&
		!fs.existsSync(path.join(srcDir, 'Configuration', 'Configuration.mdo'));
	return { standalone, projectDir, containerDir, objectDir };
}

async function copyEdtDirRecursive(srcDir: string, dstDir: string): Promise<void> {
	await fs.promises.mkdir(dstDir, { recursive: true });
	for (const entry of await fs.promises.readdir(srcDir, { withFileTypes: true })) {
		const s = path.join(srcDir, entry.name);
		const d = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			await copyEdtDirRecursive(s, d);
		} else {
			await fs.promises.copyFile(s, d);
		}
	}
}

async function renameEdtExternalArtifact(
	mdoPath: string,
	objectType: 'ExternalReport' | 'ExternalDataProcessor',
	oldName: string,
	newName: string
): Promise<void> {
	const { standalone, projectDir, containerDir, objectDir } = isStandaloneEdtExternalProject(mdoPath);
	const targetObjectDir = path.join(containerDir, newName);
	if (fs.existsSync(targetObjectDir)) {
		throw new Error(`Каталог внешнего объекта уже существует: ${targetObjectDir}`);
	}
	await fs.promises.rename(objectDir, targetObjectDir);
	const renamedOldMdo = path.join(targetObjectDir, `${oldName}.mdo`);
	const targetMdo = path.join(targetObjectDir, `${newName}.mdo`);
	if (fs.existsSync(renamedOldMdo)) {
		await fs.promises.rename(renamedOldMdo, targetMdo);
	}
	if (fs.existsSync(targetMdo)) {
		let xml = await fs.promises.readFile(targetMdo, 'utf8');
		xml = xml
			.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`)
			.replaceAll(`${objectType}.${oldName}.`, `${objectType}.${newName}.`);
		await fs.promises.writeFile(targetMdo, xml, 'utf8');
	}
	if (standalone) {
		const dotProject = path.join(projectDir, '.project');
		if (fs.existsSync(dotProject)) {
			const projXml = await fs.promises.readFile(dotProject, 'utf8');
			await fs.promises.writeFile(
				dotProject,
				projXml.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`),
				'utf8'
			);
		}
	}
}

async function deleteEdtExternalArtifact(mdoPath: string): Promise<void> {
	const { standalone, projectDir, objectDir } = isStandaloneEdtExternalProject(mdoPath);
	await fs.promises.rm(standalone ? projectDir : objectDir, { recursive: true, force: true });
}

async function duplicateEdtExternalArtifact(
	mdoPath: string,
	objectType: 'ExternalReport' | 'ExternalDataProcessor',
	oldName: string,
	newName: string
): Promise<void> {
	const { standalone, projectDir, containerDir, objectDir } = isStandaloneEdtExternalProject(mdoPath);
	const folderName = path.basename(containerDir);
	let targetObjectDir: string;
	if (standalone) {
		const newProjectDir = path.join(path.dirname(projectDir), newName);
		if (fs.existsSync(newProjectDir)) {
			throw new Error(`Проект внешнего объекта уже существует: ${newProjectDir}`);
		}
		await copyEdtDirRecursive(projectDir, newProjectDir);
		const copiedObjDir = path.join(newProjectDir, 'src', folderName, oldName);
		targetObjectDir = path.join(newProjectDir, 'src', folderName, newName);
		if (fs.existsSync(copiedObjDir) && copiedObjDir !== targetObjectDir) {
			await fs.promises.rename(copiedObjDir, targetObjectDir);
		}
		const dotProject = path.join(newProjectDir, '.project');
		if (fs.existsSync(dotProject)) {
			const projXml = await fs.promises.readFile(dotProject, 'utf8');
			await fs.promises.writeFile(
				dotProject,
				projXml.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`),
				'utf8'
			);
		}
	} else {
		targetObjectDir = path.join(containerDir, newName);
		if (fs.existsSync(targetObjectDir)) {
			throw new Error(`Каталог внешнего объекта уже существует: ${targetObjectDir}`);
		}
		await copyEdtDirRecursive(objectDir, targetObjectDir);
	}
	const oldMdo = path.join(targetObjectDir, `${oldName}.mdo`);
	const newMdo = path.join(targetObjectDir, `${newName}.mdo`);
	if (fs.existsSync(oldMdo) && oldMdo !== newMdo) {
		await fs.promises.rename(oldMdo, newMdo);
	}
	if (fs.existsSync(newMdo)) {
		let xml = await fs.promises.readFile(newMdo, 'utf8');
		xml = xml
			.replace(/\buuid="[0-9a-fA-F-]{36}"/g, () => `uuid="${randomUUID()}"`)
			.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`)
			.replaceAll(`${objectType}.${oldName}.`, `${objectType}.${newName}.`);
		await fs.promises.writeFile(newMdo, xml, 'utf8');
	}
}

/** Версия формата основной конфигурации для выгрузки конфигуратора (у EDT пустая метка). */
	async function mainSchemaFlag(): Promise<string | undefined> {
		if (metadataTreeProvider.configurationXml && formatOfFile(metadataTreeProvider.configurationXml) === 'edt') {
			return '';
		}
		const workspaceRoot = currentRoot();
		const cached = metadataTreeProvider.cachedTreeOf(workspaceRoot)?.mainSchemaVersionFlag;
		if (cached !== undefined) {
			return cached;
		}
		if (!workspaceRoot) {
			return undefined;
		}
		return (await loadProjectMetadataTree(context, workspaceRoot)).mainSchemaVersionFlag;
	}

	async function openFormViewerForXml(
		formXml: string,
		moduleFsPath: string,
		title: string,
		owner: { metadataRootAbs?: string; configurationXmlAbs?: string; resourceUri: vscode.Uri }
	): Promise<void> {
		await openFormViewer(context, {
			formXmlFsPath: formXml,
			moduleFsPath,
			title,
			cwd: owner.metadataRootAbs ?? path.dirname(owner.resourceUri.fsPath),
			cfgPath: owner.configurationXmlAbs,
			schemaFlag: owner.configurationXmlAbs ? undefined : await mainSchemaFlag(),
			propertyPalette: propertyPaletteProvider,
		});
	}

	/** Общая форма: тот же просмотрщик, что у формы справочника. */
	async function openCommonFormFromLeaf(node: MetadataLeafTreeItem): Promise<void> {
		if (!node.resourceUri) {
			void vscode.window.showErrorMessage('Не удалось открыть форму.');
			return;
		}
		const formXml = formContentFileOf(node.resourceUri.fsPath);
		if (!fs.existsSync(formXml)) {
			void vscode.window.showErrorMessage(`Не найден файл формы: ${formXml}`);
			return;
		}
		await openFormViewerForXml(formXml, formModuleNextTo(formXml), node.name, {
			metadataRootAbs: node.metadataRootAbs,
			configurationXmlAbs: node.configurationXmlAbs,
			resourceUri: node.resourceUri,
		});
	}

	/**
	 * Открывает свойства объекта метаданных отдельной вкладкой.
	 *
	 * Общая форма сюда не попадает: её свойства живут в самой форме, поэтому для
	 * неё открывается просмотрщик формы.
	 */
	/** Удаляет форму объекта вместе с файлами после подтверждения. */
	async function deleteObjectFormFromTree(node: MetadataObjectNodeTreeItem): Promise<void> {
		const owner = node.owner;
		if (!owner.resourceUri) {
			return;
		}
		// У формы своё правило поддержки: разрешение на объект её не открывает
		if (refuseLockedBySupport(childNodeSupport(owner.support, node.support, true), 'Форма')) {
			return;
		}
		const answer = await vscode.window.showWarningMessage(
			`Удалить форму «${node.name}» вместе с файлами?`,
			{ modal: true },
			'Удалить'
		);
		if (answer !== 'Удалить') {
			return;
		}
		if (formatOfFile(owner.resourceUri.fsPath) === 'edt') {
			try {
				deleteEdtObjectForm(owner.resourceUri.fsPath, node.name);
				notifyQuiet(`Форма «${node.name}» удалена`);
				void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
			} catch (e) {
				void vscode.window.showErrorMessage(
					`Не удалось удалить форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
				);
			}
			return;
		}
		const schema = owner.configurationXmlAbs
			? await mdSparrowSchemaFlagFromConfigurationXml(owner.configurationXmlAbs)
			: await mainSchemaFlag();
		if (schema === undefined) {
			return;
		}
		const runtime = await ensureMdSparrowRuntime(context);
		const res = await runMdSparrowParamsMutation(
			runtime,
			{ op: 'cf-md-form-delete', objectXml: owner.resourceUri.fsPath, name: node.name, schemaVersion: schema },
			{ cwd: owner.metadataRootAbs ?? path.dirname(owner.resourceUri.fsPath) }
		);
		if (res.exitCode !== 0) {
			void vscode.window.showErrorMessage(
				`Не удалось удалить форму. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
			);
			return;
		}
		notifyQuiet(`Форма «${node.name}» удалена`);
		void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	}

	/** Создаёт пустую управляемую форму объекта из эталона платформы. */
	async function addObjectFormFromTree(leaf: MetadataLeafTreeItem): Promise<void> {
		if (!leaf.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return;
		}
		if (refuseLockedBySupport(leaf.support)) {
			return;
		}
		const name = await vscode.window.showInputBox({
			title: 'Новая форма',
			placeHolder: 'Имя',
			validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
		});
		if (!name) {
			return;
		}
		if (formatOfFile(leaf.resourceUri.fsPath) === 'edt') {
			try {
				addEdtObjectForm(leaf.resourceUri.fsPath, name.trim());
				notifyQuiet(`Форма «${name.trim()}» создана`);
				void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
			} catch (e) {
				void vscode.window.showErrorMessage(
					`Не удалось создать форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
				);
			}
			return;
		}
		const schema = leaf.configurationXmlAbs
			? await mdSparrowSchemaFlagFromConfigurationXml(leaf.configurationXmlAbs)
			: await mainSchemaFlag();
		if (schema === undefined) {
			void vscode.window.showWarningMessage('Не удалось определить схему для правки состава.');
			return;
		}
		const runtime = await ensureMdSparrowRuntime(context);
		const res = await runMdSparrowParamsMutation(
			runtime,
			{ op: 'cf-form-add', objectXml: leaf.resourceUri.fsPath, name: name.trim(), schemaVersion: schema },
			{ cwd: leaf.metadataRootAbs ?? path.dirname(leaf.resourceUri.fsPath) }
		);
		if (res.exitCode !== 0) {
			void vscode.window.showErrorMessage(
				`Не удалось создать форму. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
			);
			return;
		}
		notifyQuiet(`Форма «${name.trim()}» создана`);
		void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	}

	async function openObjectPropertiesTab(node: MetadataLeafTreeItem, initialTabId?: string): Promise<void> {
		if (!node.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return;
		}
		const isEdt = formatOfFile(node.resourceUri.fsPath) === 'edt';
		const schemaFlagFallback = isEdt ? '' : (node.configurationXmlAbs ? undefined : await mainSchemaFlag());
		if (!isEdt && !node.configurationXmlAbs && schemaFlagFallback === undefined) {
			void vscode.window.showWarningMessage('Не удалось определить схему для чтения свойств.');
			return;
		}
		await openMetadataObjectPropertiesEditor(context, {
			objectXmlFsPath: node.resourceUri.fsPath,
			cfgPath: node.configurationXmlAbs,
			schemaFlag: schemaFlagFallback,
			cwd: node.metadataRootAbs ?? path.dirname(node.resourceUri.fsPath),
			objectType: node.objectType,
			initialTabId,
			enqueueMutation: runMdSparrowMutation,
		});
	}

	/** Скрытый алиас: то же, что клик по объекту — команда из меню, не отдельный путь. */
	async function openMetadataLeaf(item?: MetadataLeafTreeItem): Promise<void> {
		const node = resolveSelectedMetadataLeaf(item);
		if (!node) {
			void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
			return;
		}
		const command = defaultMetadataLeafOpenCommand(node);
		if (!command) {
			void vscode.window.showInformationMessage('Для этого объекта нечего открывать.');
			return;
		}
		await vscode.commands.executeCommand(command, node);
	}

	/**
	 * Открывает модуль объекта метаданных заданного вида. Если файла модуля ещё
	 * нет — создаёт пустой и открывает его.
	 */
	async function openObjectModuleOfKind(
		item: MetadataLeafTreeItem | undefined,
		kind: ObjectModuleKind
	): Promise<void> {
		const node = resolveSelectedMetadataLeaf(item);
		if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
			void vscode.window.showInformationMessage('Выберите объект метаданных в дереве.');
			return;
		}
		if (!objectModuleKindsForType(node.objectType).includes(kind)) {
			void vscode.window.showInformationMessage(`У объекта «${node.name}» нет такого модуля.`);
			return;
		}
		await openOrCreateModuleFile(objectModuleFilePath(node.resourceUri.fsPath, kind));
	}

	async function openOrCreateModuleFile(modulePath: string): Promise<void> {
		try {
			const state = await ensureBslModuleFile(modulePath);
			if (state === 'binary') {
				void vscode.window.showInformationMessage(
					`Модуль защищён паролем и хранится двоичным: ${path.basename(modulePath, '.bsl')}.bin`
				);
				return;
			}
			await openTextFile(modulePath);
			if (state === 'created') {
				notifyQuiet(`Создан пустой модуль: ${path.basename(modulePath)}`);
			}
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(`Не удалось открыть модуль: ${msg}`);
		}
	}

	async function openFormModuleFromTree(item?: MetadataLeafTreeItem | MetadataObjectNodeTreeItem): Promise<void> {
		const node = getActiveMetadataSelection(item);
		if (node instanceof MetadataObjectNodeTreeItem && node.nodeKind === 'form') {
			const owner = node.owner;
			if (!owner.resourceUri) {
				void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
				return;
			}
			await openOrCreateModuleFile(formModuleFileOf(owner.resourceUri.fsPath, node.name));
			return;
		}
		if (node instanceof MetadataLeafTreeItem && isMetadataCommonForm(node.objectType)) {
			await openObjectModuleOfKind(node, 'form');
			return;
		}
		void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
	}

	/** Состав подчинённых объектов от md-sparrow: у формы и макета оттуда вид и файл содержимого. */
	async function readObjectStructure(
		objectXml: string,
		cwd: string,
		configurationXmlAbs?: string
	): Promise<ObjectChildrenDto | undefined> {
		if (formatOfFile(objectXml) === 'edt') {
			try {
				return readEdtObjectStructure(objectXml) as unknown as ObjectChildrenDto;
			} catch {
				return undefined;
			}
		}
		const runtime = await ensureMdSparrowRuntime(context);
		if (!runtime) {
			return undefined;
		}
		const schema = configurationXmlAbs
			? await mdSparrowSchemaFlagFromConfigurationXml(configurationXmlAbs)
			: await mainSchemaFlag();
		const result = await runMdSparrowParamsRead(
			runtime,
			{ op: 'cf-md-object-structure-get', objectXml, schemaVersion: schema },
			{ cwd }
		);
		if (result.exitCode !== 0) {
			return undefined;
		}
		try {
			return JSON.parse(result.stdout.trim()) as ObjectChildrenDto;
		} catch {
			return undefined;
		}
	}

	async function resolveFirstXmlInDir(dir: string): Promise<string | undefined> {
		try {
			const entries = await fs.promises.readdir(dir, { withFileTypes: true });
			const files = entries
				.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
				.map((entry) => entry.name)
				.sort((a, b) => a.localeCompare(b, 'ru'))
				.map((name) => path.join(dir, name));
			if (files.length > 0) {
				return files[0];
			}
			const dirs = entries
				.filter((entry) => entry.isDirectory())
				.map((entry) => entry.name)
				.sort((a, b) => a.localeCompare(b, 'ru'));
			for (const subdir of dirs) {
				const nested = await resolveFirstXmlInDir(path.join(dir, subdir));
				if (nested) {
					return nested;
				}
			}
			return undefined;
		} catch {
			return undefined;
		}
	}

	async function resolveModulePathForSource(
		source: MetadataSourceTreeItem,
		moduleFileName: string
	): Promise<string | undefined> {
		if (!source.metadataRootAbs) {
			return undefined;
		}
		const format = source.configurationXmlAbs ? formatOfFile(source.configurationXmlAbs) : 'designer';
		const exact = configurationModuleFile(source.metadataRootAbs, format, moduleFileName);
		try {
			await fs.promises.access(exact);
			return exact;
		} catch {
			return undefined;
		}
	}

	async function listExternalArtifactXmlFromSource(
		source: MetadataSourceTreeItem
	): Promise<Array<{ name: string; xmlPath: string; objectType: 'ExternalReport' | 'ExternalDataProcessor' }>> {
		if (!source.metadataRootAbs) {
			return [];
		}
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(source.metadataRootAbs, { withFileTypes: true });
		} catch {
			return [];
		}
		const dirs = entries
			.filter((e) => e.isDirectory())
			.map((e) => e.name)
			.sort((a, b) => a.localeCompare(b, 'ru'));
		const objectType: 'ExternalReport' | 'ExternalDataProcessor' =
			source.sourceKind === 'externalErf' ? 'ExternalReport' : 'ExternalDataProcessor';
		const out: Array<{ name: string; xmlPath: string; objectType: 'ExternalReport' | 'ExternalDataProcessor' }> = [];
		for (const dirName of dirs) {
			const dirPath = path.join(source.metadataRootAbs, dirName);
			let files: fs.Dirent[];
			try {
				files = await fs.promises.readdir(dirPath, { withFileTypes: true });
			} catch {
				continue;
			}
			const xml = files
				.filter((f) => f.isFile() && f.name.toLowerCase().endsWith('.xml'))
				.map((f) => f.name)
				.sort((a, b) => a.localeCompare(b, 'ru'))[0];
			if (!xml) {
				continue;
			}
			out.push({
				name: path.basename(xml, '.xml'),
				xmlPath: path.join(dirPath, xml),
				objectType,
			});
		}
		return out;
	}

	async function loadSourcePropertiesDto(
		cfgPath: string,
		cfRoot: string
	): Promise<{
		schema: string;
		dto: SourcePropertiesDto;
		dictionaries: SourcePropertyDictionaries;
		support: SourceSupportState | undefined;
	}> {
		if (formatOfFile(cfgPath) === 'edt') {
			const dto = (await readEdtConfigurationPropertiesAdapted(cfgPath)) as unknown as SourcePropertiesDto;
			return {
				schema: 'EDT',
				dto,
				dictionaries: await loadSourcePropertyDictionaries(cfgPath, cfRoot, 'EDT'),
				support: await loadSourceSupportState(cfgPath, cfRoot),
			};
		}
		const schema = await mdSparrowSchemaFlagFromConfigurationXml(cfgPath);
		const runtime = await ensureMdSparrowRuntime(context);
		const getRes = await runMdSparrowParamsRead(
			runtime,
			{ op: 'cf-configuration-properties-get', configurationXml: cfgPath, schemaVersion: schema },
			{ cwd: cfRoot }
		);
		if (getRes.exitCode !== 0) {
			const errText = (getRes.stderr.trim() || getRes.stdout.trim() || `код ${getRes.exitCode}`).slice(
				0,
				MD_SPARROW_CLI_ERR_PREVIEW
			);
			throw new Error(errText);
		}
		let dto: SourcePropertiesDto;
		try {
			dto = JSON.parse(getRes.stdout.trim()) as SourcePropertiesDto;
		} catch {
			throw new Error('Не удалось разобрать свойства Configuration.xml.');
		}
		return {
			schema,
			dto,
			dictionaries: await loadSourcePropertyDictionaries(cfgPath, cfRoot, schema),
			support: await loadSourceSupportState(cfgPath, cfRoot),
		};
	}

	/** Поддержка выгрузки: поставщик и состояние правил; без правил - пусто. */
	async function loadSourceSupportState(
		cfgPath: string,
		cfRoot: string
	): Promise<SourceSupportState | undefined> {
		if (!supportEnabled()) {
			return undefined;
		}
		try {
			if (formatOfFile(cfgPath) === 'edt') {
				const rules = await readEdtSupportRules(cfgPath);
				const configurationState = rules.configurationState();
				if (!configurationState) {
					return undefined;
				}
				const rootSupport = await readEdtObjectSupport(cfgPath);
				return {
					vendor: rules.vendor || undefined,
					version: rules.version || undefined,
					configurationState,
					editingEnabled: rules.editingEnabled,
					rootState: rootSupport.state,
				};
			}
			const runtime = await ensureMdSparrowRuntime(context);
			const res = await runMdSparrowParamsRead(
				runtime,
				{ op: 'cf-support-get', configurationXml: cfgPath },
				{ cwd: cfRoot }
			);
			if (res.exitCode !== 0) {
				return undefined;
			}
			const state = JSON.parse(res.stdout.trim()) as SourceSupportState;
			return state.configurationState ? state : undefined;
		} catch {
			return undefined;
		}
	}

	/** Перечисления и подписи значений: панель показывает словами то, что в файле кодами. */
	async function loadSourcePropertyDictionaries(
		cfgPath: string,
		cfRoot: string,
		schema: string
	): Promise<SourcePropertyDictionaries> {
		const empty: SourcePropertyDictionaries = { enums: {}, labels: { values: {}, byProperty: {} } };
		try {
			if (formatOfFile(cfgPath) === 'edt') {
				const enumsAll = getEdtObjectEnums();
				const enums: Record<string, string[]> = {};
				for (const [key, values] of Object.entries(enumsAll)) {
					if (key.startsWith('configuration.')) {
						enums[key.slice('configuration.'.length)] = values;
					}
				}
				const enumLabels = getEdtEnumValueLabels();
				const roleNames = await listEdtConfigurationObjectsByTag(cfgPath, 'Role');
				return {
					enums,
					labels: {
						values: enumLabels.values ?? {},
						byProperty: enumLabels.byProperty ?? {},
					},
					roleNames,
				};
			}
			const runtime = await ensureMdSparrowRuntime(context);
			const [enumsRes, labelsRes] = await Promise.all([
				runMdSparrowParamsRead(
					runtime,
					{ op: 'cf-md-object-enums', configurationXml: cfgPath, schemaVersion: schema },
					{ cwd: cfRoot }
				),
				runMdSparrowParamsRead(runtime, { op: 'cf-enum-labels' }, { cwd: cfRoot }),
			]);
			const enumsAll =
				enumsRes.exitCode === 0
					? (JSON.parse(enumsRes.stdout.trim()) as Record<string, string[]>)
					: {};
			const enums: Record<string, string[]> = {};
			for (const [key, values] of Object.entries(enumsAll)) {
				if (key.startsWith('configuration.')) {
					enums[key.slice('configuration.'.length)] = values;
				}
			}
			const labels =
				labelsRes.exitCode === 0
					? (JSON.parse(labelsRes.stdout.trim()) as SourcePropertyDictionaries['labels'])
					: empty.labels;
			const rolesRes = await runMdSparrowParamsRead(
				runtime,
				{ op: 'cf-list-child-objects', configurationXml: cfgPath, tag: 'Role', schemaVersion: schema },
				{ cwd: cfRoot }
			);
			const roleNames =
				rolesRes.exitCode === 0 ? (JSON.parse(rolesRes.stdout.trim()) as string[]) : [];
			return { enums, labels, roleNames };
		} catch {
			return empty;
		}
	}

	async function saveSourcePropertiesDto(
		cfgPath: string,
		cfRoot: string,
		schema: string,
		dto: SourcePropertiesDto
	): Promise<boolean> {
		try {
			if (formatOfFile(cfgPath) === 'edt') {
				await writeEdtConfigurationPropertiesAdapted(cfgPath, dto as unknown as Record<string, unknown>);
				return true;
			}
			const runtime = await ensureMdSparrowRuntime(context);
			const setRes = await runMdSparrowParamsMutation(
				runtime,
				{
					op: 'cf-configuration-properties-set',
					configurationXml: cfgPath,
					schemaVersion: schema,
					payloadJson: JSON.stringify(dto),
				},
				{ cwd: cfRoot }
			);
			if (setRes.exitCode !== 0) {
				const errText = (setRes.stderr.trim() || setRes.stdout.trim() || `код ${setRes.exitCode}`).slice(
					0,
					MD_SPARROW_CLI_ERR_PREVIEW
				);
				void vscode.window.showErrorMessage(errText);
				return false;
			}
			return true;
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
			return false;
		}
	}

	/**
	 * Свойства внешнего отчёта или обработки: та же вкладка, что у объекта
	 * конфигурации. Отдельная форма показывала только имя, синоним и комментарий
	 * и выглядела совсем иначе.
	 */
	async function openExternalArtifactPropertiesEditor(
		objectXmlPath: string,
		objectType: 'ExternalReport' | 'ExternalDataProcessor'
	): Promise<void> {
		const cwd = currentRoot() ?? path.dirname(objectXmlPath);
		const isEdt = formatOfFile(objectXmlPath) === 'edt';
		const schemaFlag = isEdt ? '' : await mainSchemaFlag();
		if (!isEdt && schemaFlag === undefined) {
			void vscode.window.showWarningMessage('Не удалось определить схему для чтения свойств.');
			return;
		}
		await openMetadataObjectPropertiesEditor(context, {
			objectXmlFsPath: objectXmlPath,
			schemaFlag,
			cwd,
			objectType,
			enqueueMutation: runMdSparrowMutation,
		});
	}

	async function addExternalArtifact(sourceKind: 'externalErf' | 'externalEpf'): Promise<void> {
		const workspaceRoot = currentRoot();
		if (!workspaceRoot) {
			void vscode.window.showInformationMessage('Откройте папку проекта.');
			return;
		}
		const isReport = sourceKind === 'externalErf';
		const paths = await projectPaths(workspaceRoot);
		const rootRelative = isReport
			? paths.reportsContainer ?? CONVENTIONAL_PATHS.erf
			: paths.processorsContainer ?? CONVENTIONAL_PATHS.epf;
		const layout = await resolveProjectLayout(workspaceRoot);
		const configuration = layout.configuration;
		let format: 'designer' | 'edt';
		if (configuration?.format === 'edt' || configuration?.format === 'designer') {
			format = configuration.format;
		} else {
			const picked = await vscode.window.showQuickPick(
				sourceFormatPicks(isReport ? 'report' : 'processor'),
				{ title: isReport ? 'Формат внешнего отчёта' : 'Формат внешней обработки' }
			);
			if (!picked) {
				return;
			}
			format = picked.format;
		}
		const target = externalArtifactTarget(workspaceRoot, rootRelative, format, configuration);
		if (target.configurationMdo !== undefined && !fs.existsSync(target.configurationMdo)) {
			void vscode.window.showErrorMessage('Не найдена конфигурация.');
			return;
		}
		let runtimeVersion: string | undefined;
		if (format === 'edt' && target.configurationMdo === undefined) {
			const platform = await pickEdtPlatform(context);
			if (!platform) {
				return;
			}
			runtimeVersion = platform.platform;
		}
		try {
			await fs.promises.mkdir(target.artifactsRoot, { recursive: true });
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
			return;
		}
		let existingNames: string[] = [];
		try {
			const entries = await fs.promises.readdir(target.artifactsRoot, { withFileTypes: true });
			existingNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
		} catch {
			existingNames = [];
		}
		const prefix = isReport ? 'ВнешнийОтчет' : 'ВнешняяОбработка';
		let nextIndex = 1;
		for (;;) {
			const candidate = `${prefix}${nextIndex}`;
			if (!existingNames.includes(candidate)) {
				if (format === 'edt') {
					try {
						const projDir = path.join(target.artifactsRoot, candidate);
						const srcDir = path.join(projDir, 'src');
						const dtInfDir = path.join(projDir, 'DT-INF');
						await fs.promises.mkdir(dtInfDir, { recursive: true });
						const platformVer = runtimeVersion ?? '8.3.27';
						await fs.promises.writeFile(
							path.join(dtInfDir, 'PROJECT.PMF'),
							`Manifest-Version: 1.0\nRuntime-Version: ${platformVer}\n`,
							'utf8'
						);
						await fs.promises.writeFile(
							path.join(projDir, '.project'),
							[
								'<?xml version="1.0" encoding="UTF-8"?>',
								'<projectDescription>',
								`  <name>${escapeEdtXmlText(candidate)}</name>`,
								'  <comment></comment>',
								'  <projects></projects>',
								'  <buildSpec>',
								'    <buildCommand>',
								'      <name>org.eclipse.xtext.ui.shared.xtextBuilder</name>',
								'      <arguments></arguments>',
								'    </buildCommand>',
								'  </buildSpec>',
								'  <natures>',
								'    <nature>org.eclipse.xtext.ui.shared.xtextNature</nature>',
								'    <nature>com._1c.g5.v8.dt.core.V8ExternalObjectNature</nature>',
								'  </natures>',
								'</projectDescription>',
								'',
							].join('\n'),
							'utf8'
						);
						if (target.configurationMdo) {
							const baseCfg = readEdtConfigurationProperties(target.configurationMdo);
							const metaInfDir = path.join(projDir, 'META-INF');
							await fs.promises.mkdir(metaInfDir, { recursive: true });
							await fs.promises.writeFile(
								path.join(metaInfDir, 'MANIFEST.MF'),
								`Manifest-Version: 1.0\nBundle-ManifestVersion: 2\nBase-Project: ${baseCfg.name}\n`,
								'utf8'
							);
						}
						addEdtExternalArtifact(
							srcDir,
							isReport ? 'ExternalReport' : 'ExternalDataProcessor',
							candidate
						);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
						);
						return;
					}
					invalidateProjectLayout(workspaceRoot);
					await metadataTreeProvider.refresh();
					notifyQuiet(
						isReport
							? `Внешний отчёт «${candidate}» добавлен.`
							: `Внешняя обработка «${candidate}» добавлена.`
					);
					return;
				}
				const kind = isReport ? 'REPORT' : 'DATA_PROCESSOR';
				const schema = await pickSchemaFlagInitEmptyCf(
					metadataTreeProvider.configurationXml
						?? path.join(workspaceRoot, CONVENTIONAL_PATHS.cf, 'Configuration.xml')
				);
				if (schema === undefined) {
					return;
				}
				const params: MdSparrowParams = {
					op: 'external-artifact-add',
					artifactsRoot: target.artifactsRoot,
					name: candidate,
					kind,
					schemaVersion: schema,
				};
				const runtime = await ensureMdSparrowRuntime(context);
				const res = await runMdSparrowParamsMutation(runtime, params, { cwd: workspaceRoot });
				if (res.exitCode !== 0) {
					const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
						0,
						MD_SPARROW_CLI_ERR_PREVIEW
					);
					void vscode.window.showErrorMessage(errText);
					return;
				}
				// Иначе дерево читает прежнюю раскладку без нового каталога и кэш отвечает старым составом
				invalidateProjectLayout(workspaceRoot);
				await metadataTreeProvider.refresh();
				notifyQuiet(
					isReport
						? `Внешний отчёт «${candidate}» добавлен.`
						: `Внешняя обработка «${candidate}» добавлена.`
				);
				return;
			}
			nextIndex += 1;
		}
	}

	function parseExternalArtifactSourceKindFromArgs(
		args: readonly unknown[]
	): 'externalErf' | 'externalEpf' | undefined {
		for (const arg of args) {
			if (
				typeof arg === 'object' &&
				arg !== null &&
				'sourceKind' in arg &&
				((arg as { sourceKind?: unknown }).sourceKind === 'externalErf' ||
					(arg as { sourceKind?: unknown }).sourceKind === 'externalEpf')
			) {
				return (arg as { sourceKind: 'externalErf' | 'externalEpf' }).sourceKind;
			}
			if (Array.isArray(arg)) {
				const nested = parseExternalArtifactSourceKindFromArgs(arg);
				if (nested) {
					return nested;
				}
			}
		}
		return undefined;
	}

	type MutatableChildNode = MetadataObjectNodeTreeItem & {
		nodeKind: MutatableChildKind;
		owner: MetadataLeafTreeItem & { resourceUri: vscode.Uri };
	};

	/**
	 * Возвращает выбранный узел состава для операций rename/delete/duplicate.
	 *
	 * @param item Узел из контекстного меню.
	 * @param unsupportedMessage Текст для видов узлов, которых md-sparrow не правит.
	 * @returns Узел с поддерживаемым видом или {@code undefined}.
	 */
	/** Файл описания формы или макета: у них свои свойства и своё правило поддержки. */
	/** Свой файл описания формы или макета; у EDT их свойства записаны в описании владельца. */
	function childDescriptorXmlPath(node: MetadataObjectNodeTreeItem): string | undefined {
		const owner = node.owner;
		if (!owner.resourceUri) {
			return undefined;
		}
		if (node.nodeKind === 'form') {
			return formDescriptorFileOf(owner.resourceUri.fsPath, node.name);
		}
		if (node.nodeKind === 'template') {
			return templateDescriptorFileOf(owner.resourceUri.fsPath, node.name);
		}
		return undefined;
	}

	/**
	 * Субъект правила поддержки у формы и макета: у выгрузки их описание, у
	 * проекта EDT их каталог, по которому md-sparrow находит запись в описании владельца.
	 */
	function childSupportSubjectPath(node: MetadataObjectNodeTreeItem): string | undefined {
		const owner = node.owner;
		if (!owner.resourceUri) {
			return undefined;
		}
		if (formatOfFile(owner.resourceUri.fsPath) !== 'edt') {
			return childDescriptorXmlPath(node);
		}
		if (node.nodeKind === 'form') {
			return path.dirname(formContentFileOf(owner.resourceUri.fsPath, node.name));
		}
		if (node.nodeKind === 'template') {
			return path.dirname(templateContentFileOf(owner.resourceUri.fsPath, node.name));
		}
		return undefined;
	}

	/**
	 * Правка объекта поставщика без возможности изменения: команда остаётся в
	 * меню, но объясняет отказ, а не выполняется молча.
	 *
	 * @returns true, если правку выполнять нельзя
	 */
	/**
	 * Ставит правило поддержки самой конфигурации.
	 *
	 * Окно правила у конфигуратора одно на все субъекты, и корень конфигурации в нём такой же
	 * узел: у него своя запись в правилах, а «подчинённые» - вся выгрузка.
	 */
	async function setSupportRuleForConfiguration(source: MetadataSourceTreeItem): Promise<void> {
		if (!source.configurationXmlAbs) {
			void vscode.window.showInformationMessage('Выберите конфигурацию в дереве.');
			return;
		}
		if (source.supportEditingEnabled !== true) {
			void vscode.window.showInformationMessage(
				'Возможность изменения конфигурации не включена: включите её в конфигураторе'
					+ ' или 1С:EDT, либо снимите конфигурацию с поддержки.'
			);
			return;
		}
		const picked = await askSupportRule(typeof source.label === 'string' ? source.label : 'конфигурация');
		if (!picked) {
			return;
		}
		if (formatOfFile(source.configurationXmlAbs) === 'edt') {
			try {
				await setEdtSupportObjectMode(
					source.configurationXmlAbs,
					Number(picked.mode),
					picked.children,
					source.supportGeneration
				);
				notifyQuiet(`${picked.label}${picked.children ? ', включая подчинённые' : ''}`);
				void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
			} catch (e) {
				void vscode.window.showErrorMessage(
					`Не удалось сменить правило поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
				);
			}
			return;
		}
		const runtime = await ensureMdSparrowRuntime(context);
		const res = await runMdSparrowParamsMutation(
			runtime,
			{
				op: 'cf-support-object-mode-set',
				objectXml: source.configurationXmlAbs,
				configurationXml: source.configurationXmlAbs,
				name: picked.mode,
				tag: picked.children ? 'children' : undefined,
				expectedGeneration: source.supportGeneration,
			},
			{ cwd: source.metadataRootAbs ?? path.dirname(source.configurationXmlAbs) }
		);
		if (res.exitCode !== 0) {
			void vscode.window.showErrorMessage(
				`Не удалось сменить правило поддержки. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
			);
			return;
		}
		notifyQuiet(`${picked.label}${picked.children ? ', включая подчинённые' : ''}`);
		void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	}

	function refuseLockedBySupport(support: string | undefined, subject = 'Объект'): boolean {
		if (support !== 'locked') {
			return false;
		}
		void vscode.window.showInformationMessage(
			`${subject} на поддержке поставщика без возможности изменения.`
				+ ' Смените режим поддержки или снимите конфигурацию с поддержки.'
		);
		return true;
	}

	function resolveChildNodeForMutation(
		item: MetadataObjectNodeTreeItem | undefined,
		unsupportedMessage: string
	): MutatableChildNode | undefined {
		const node = getActiveMetadataSelection(item);
		if (!(node instanceof MetadataObjectNodeTreeItem)) {
			void vscode.window.showInformationMessage('Выберите узел метаданных.');
			return undefined;
		}
		if (!node.owner.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return undefined;
		}
		if (refuseLockedBySupport(node.owner.support)) {
			return undefined;
		}
		// У элемента своё правило: объект открыт, а он может остаться закрытым
		if (refuseLockedBySupport(node.support, 'Элемент объекта')) {
			return undefined;
		}
		if (!childKindIsMutatable(node.nodeKind)) {
			void vscode.window.showInformationMessage(unsupportedMessage);
			return undefined;
		}
		return node as MutatableChildNode;
	}

	/**
	 * Строит аргументы CLI md-sparrow для мутаций дочерних узлов объекта.
	 *
	 * @param node Узел реквизита/табличной части/реквизита ТЧ.
	 * @param mode Режим мутации: rename, delete или duplicate.
	 * @param name Имя для операции (`new-name`/`name` в зависимости от режима).
	 * @returns Аргументы для вызова `runMdSparrow`.
	 */
	function buildChildNodeMutationParams(
		node: MutatableChildNode,
		mode: Exclude<ChildMutationMode, 'add'>,
		name: string
	): MdSparrowParams {
		const objectXml = node.owner.resourceUri.fsPath;
		const op = childMutationOp(node.nodeKind, mode);
		const inside = childKindNeedsTabularSection(node.nodeKind)
			? { tabularSection: node.tabularSectionName ?? '' }
			: {};
		if (mode === 'rename') {
			return { op, objectXml, ...inside, oldName: node.name, newName: name };
		}
		if (mode === 'delete') {
			return { op, objectXml, ...inside, name };
		}
		return { op, objectXml, ...inside, sourceName: node.name, newName: name };
	}

	/**
	 * Выполняет мутацию дочернего узла объекта через md-sparrow и обновляет дерево.
	 *
	 * @param node Узел, к которому относится операция.
	 * @param params Параметры мутации без версии схемы.
	 * @param successMessage Сообщение после успешного завершения.
	 * @returns Промис, который разрешается после выполнения операции.
	 */
	/**
	 * Меняет тип узла состава: список типов отмечается галочками, поэтому одним
	 * окном задаётся и простой, и составной тип.
	 *
	 * Кандидаты приходят от md-sparrow: примитивы платформы и ссылочные типы
	 * конфигурации. Квалификаторы примитивов остаются как в файле - панель их
	 * не трогает, для них есть свойства объекта.
	 *
	 * @param node - Узел состава: реквизит, измерение, ресурс
	 */
	async function editChildNodeType(node: MutatableChildNode): Promise<void> {
		const objectXml = node.owner.resourceUri?.fsPath;
		if (!objectXml) {
			return;
		}
		const isEdt = formatOfFile(objectXml) === 'edt';
		const schema = isEdt
			? 'EDT'
			: node.owner.configurationXmlAbs
				? await mdSparrowSchemaFlagFromConfigurationXml(node.owner.configurationXmlAbs)
				: await mainSchemaFlag();
		if (schema === undefined) {
			void vscode.window.showWarningMessage('Не удалось определить схему для правки типа.');
			return;
		}
		const runtime = isEdt ? undefined : await ensureMdSparrowRuntime(context);
		const cwd = node.owner.metadataRootAbs ?? path.dirname(objectXml);
		let dtoValue: Record<string, unknown>;
		if (isEdt || !runtime) {
			try {
				dtoValue = (await readEdtObjectPropertiesAdapted(objectXml)) as unknown as Record<string, unknown>;
			} catch (e) {
				void vscode.window.showErrorMessage(
					`Не удалось прочитать свойства объекта. ${e instanceof Error ? e.message : String(e)}`.slice(
						0,
						MD_SPARROW_CLI_ERR_PREVIEW
					)
				);
				return;
			}
		} else {
			const dto = await runMdSparrowJson<Record<string, unknown>>(
				runtime,
				{ op: 'cf-md-object-get', objectXml, schemaVersion: schema },
				cwd
			);
			if (!dto.ok) {
				void vscode.window.showErrorMessage(`Не удалось прочитать свойства объекта. ${dto.error}`.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				return;
			}
			dtoValue = dto.value;
		}
		const target = findNodeInDto(dtoValue, node);
		if (!target) {
			void vscode.window.showWarningMessage(`Узел «${node.name}» не найден в свойствах объекта.`);
			return;
		}
		const current = typeListOf(target.type);
		const options = await typePickItems(runtime, node, schema, cwd, current);
		const picked = await vscode.window.showQuickPick(options, {
			title: `Тип: ${node.name}`,
			placeHolder: 'Отметьте типы; несколько отмеченных дают составной тип',
			canPickMany: true,
			matchOnDescription: true,
		});
		if (!picked) {
			return;
		}
		if (picked.length === 0) {
			void vscode.window.showWarningMessage('Тип обязателен: платформа не примет узел без типа.');
			return;
		}
		const next = picked.map((option) => option.value);
		if (next.length === current.length && next.every((type, index) => type === current[index])) {
			return;
		}
		target.type = { ...(target.type as Record<string, unknown> | undefined), types: next };
		if (isEdt || !runtime) {
			try {
				await writeEdtObjectPropertiesAdapted(objectXml, dtoValue);
			} catch (e) {
				void vscode.window.showErrorMessage(
					`Не удалось записать тип. ${e instanceof Error ? e.message : String(e)}`.slice(
						0,
						MD_SPARROW_CLI_ERR_PREVIEW
					)
				);
				return;
			}
		} else {
			const res = await runMdSparrowParamsMutation(
				runtime,
				{ op: 'cf-md-object-set', objectXml, schemaVersion: schema, payloadJson: JSON.stringify(dtoValue) },
				{ cwd }
			);
			if (res.exitCode !== 0) {
				void vscode.window.showErrorMessage(
					`Не удалось записать тип. ${(res.stderr || res.stdout).trim()}`.slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
				);
				return;
			}
		}
		notifyQuiet(`Тип «${node.name}» записан`);
		void metadataTreeProvider.refresh();
	}

	/** Узел состава в свойствах объекта: реквизит табличной части лежит внутри своей части. */
	function findNodeInDto(
		dto: Record<string, unknown>,
		node: MutatableChildNode
	): Record<string, unknown> | undefined {
		const listName = childNodeDtoList(node.nodeKind);
		if (node.nodeKind === 'tabularAttribute' && node.tabularSectionName) {
			const sections = dto.tabularSections;
			const section = Array.isArray(sections)
				? (sections.find((item) => (item as { name?: string }).name === node.tabularSectionName) as
						| Record<string, unknown>
						| undefined)
				: undefined;
			const list = section?.attributes;
			return Array.isArray(list)
				? (list.find((item) => (item as { name?: string }).name === node.name) as Record<string, unknown> | undefined)
				: undefined;
		}
		const list = listName ? dto[listName] : undefined;
		return Array.isArray(list)
			? (list.find((item) => (item as { name?: string }).name === node.name) as Record<string, unknown> | undefined)
			: undefined;
	}

	/** Типы узла списком: пусто, когда типа у вида узла нет. */
	function typeListOf(type: unknown): string[] {
		const types = (type as { types?: unknown })?.types;
		return Array.isArray(types) ? types.filter((item): item is string => typeof item === 'string') : [];
	}

	/** Кандидаты в тип: примитивы платформы и ссылочные типы конфигурации. */
	async function typePickItems(
		runtime: MdSparrowRuntime | undefined,
		node: MutatableChildNode,
		schema: string,
		cwd: string,
		current: readonly string[]
	): Promise<(vscode.QuickPickItem & { value: string })[]> {
		const items: (vscode.QuickPickItem & { value: string })[] = PRIMITIVE_TYPES.map((option) => ({
			label: option.label,
			description: option.value,
			value: option.value,
			picked: current.includes(option.value),
		}));
		const configurationXml = node.owner.configurationXmlAbs;
		if (!configurationXml) {
			return items;
		}
		let refTypesMap: Record<string, readonly string[]>;
		if (formatOfFile(configurationXml) === 'edt' || !runtime) {
			try {
				refTypesMap = await readEdtRefTypesDictionary(configurationXml);
			} catch (e) {
				void vscode.window.showWarningMessage(
					`Не удалось прочитать ссылочные типы: ${e instanceof Error ? e.message : String(e)}`.slice(
						0,
						MD_SPARROW_CLI_ERR_PREVIEW
					)
				);
				return items;
			}
		} else {
			const refTypes = await runMdSparrowJson<Record<string, string[]>>(
				runtime,
				{ op: 'cf-list-ref-types', configurationXml, schemaVersion: schema },
				cwd
			);
			if (!refTypes.ok) {
				void vscode.window.showWarningMessage(`Не удалось прочитать ссылочные типы: ${refTypes.error}`.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				return items;
			}
			refTypesMap = refTypes.value;
		}
		for (const [objectType, types] of Object.entries(refTypesMap)) {
			const kind = mdObjectKindLabel(objectType) ?? objectType;
			for (const type of types) {
				items.push({
					label: refTypeName(type),
					description: kind,
					value: type,
					picked: current.includes(type),
				});
			}
		}
		// Выбранное наверх: в конфигурации сотни типов, и без этого не видно, что стоит сейчас
		const chosen = items.filter((item) => item.picked);
		const rest = items.filter((item) => !item.picked);
		return chosen.length === 0
			? items
			: [
					{ label: 'Выбрано', kind: vscode.QuickPickItemKind.Separator, value: '' },
					...chosen,
					{ label: 'Остальные типы', kind: vscode.QuickPickItemKind.Separator, value: '' },
					...rest,
				];
	}

	async function runChildNodeMutation(
		node: MutatableChildNode,
		params: MdSparrowParams,
		successMessage: string
	): Promise<void> {
		if (formatOfFile(node.owner.resourceUri.fsPath) === 'edt') {
			try {
				const edtKind = CHILD_KIND_TO_EDT[node.nodeKind];
				const mdoPath = node.owner.resourceUri.fsPath;
				const tabularName = node.tabularSectionName;
				if (params.op.endsWith('-rename')) {
					renameEdtMdChildNode(mdoPath, edtKind, String(params.oldName ?? node.name), String(params.newName ?? ''), tabularName);
				} else if (params.op.endsWith('-delete')) {
					deleteEdtMdChildNode(mdoPath, edtKind, String(params.name ?? node.name), tabularName);
				} else if (params.op.endsWith('-duplicate')) {
					duplicateEdtMdChildNode(mdoPath, edtKind, String(params.sourceName ?? node.name), String(params.newName ?? ''), tabularName);
				} else {
					addEdtMdChildNode(mdoPath, edtKind, String(params.name ?? ''), { tabularName });
				}
				notifyQuiet(successMessage);
				await metadataTreeProvider.refresh();
			} catch (e) {
				void vscode.window.showErrorMessage(
					(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
				);
			}
			return;
		}
		// У внешних отчётов и обработок Configuration.xml нет: версия берётся у основной
		const schema = node.owner.configurationXmlAbs
			? await mdSparrowSchemaFlagFromConfigurationXml(node.owner.configurationXmlAbs)
			: await mainSchemaFlag();
		if (schema === undefined) {
			void vscode.window.showWarningMessage('Не удалось определить схему для правки состава.');
			return;
		}
		const runtime = await ensureMdSparrowRuntime(context);
		const res = await runMdSparrowParamsMutation(
			runtime,
			{ ...params, schemaVersion: schema },
			{ cwd: node.owner.metadataRootAbs ?? path.dirname(node.owner.resourceUri.fsPath) }
		);
		if (res.exitCode !== 0) {
			const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
				0,
				MD_SPARROW_CLI_ERR_PREVIEW
			);
			void vscode.window.showErrorMessage(errText);
			return;
		}
		notifyQuiet(successMessage);
		await metadataTreeProvider.refresh();
	}

	/** Группа OneScript, с которой вызвано «Добавить объект». */
	function oneScriptGroupToAdd(args: readonly unknown[]): 'class' | 'module' | 'executable' | 'task' | undefined {
		for (const arg of args) {
			if (arg instanceof OneScriptTasksGroupTreeItem) {
				return 'task';
			}
			if (arg instanceof OneScriptGroupTreeItem) {
				return arg.kind;
			}
		}
		return undefined;
	}

	/** Задача OneScript: файл в каталоге задач, обновление дерева. */
	async function createTask(): Promise<void> {
		const root = currentRoot();
		if (!root) {
			return;
		}
		const file = await createOneScriptTask(root);
		if (!file) {
			return;
		}
		await metadataTreeProvider.refresh();
		await vscode.window.showTextDocument(vscode.Uri.file(file));
	}

	/** Класс или модуль пакета: файл, строка в packagedef, обновление дерева. */
	async function createOneScriptMember(kind: 'class' | 'module' | 'executable'): Promise<void> {
		const root = currentRoot();
		if (!root) {
			return;
		}
		const file = await createOneScriptPackageMember(root, kind);
		if (!file) {
			return;
		}
		await metadataTreeProvider.refresh();
		await vscode.window.showTextDocument(vscode.Uri.file(file));
	}

	/** Флаг `-v` для init-empty-cf: из существующего Configuration.xml или выбор, если файла нет. */
	async function pickSchemaFlagInitEmptyCf(configurationXmlPath: string): Promise<string | undefined> {
		try {
			await fs.promises.access(configurationXmlPath);
			return await mdSparrowSchemaFlagFromConfigurationXml(configurationXmlPath);
		} catch {
			return pickDumpFormat(context, 'Версия формата выгрузки');
		}
	}

	function resolveErWorkspaceRoot(): string | undefined {
		return currentRoot();
	}

	function erObjectKey(objectType: string, name: string): string {
		return `${objectType}.${name}`;
	}

	function buildErScope(params: {
		kind: ErScope['kind'];
		label: string;
		seeds: readonly string[];
		hops?: number;
	}): ErScope {
		return {
			kind: params.kind,
			label: params.label,
			seeds: params.seeds,
		hops: params.hops ?? (params.kind === 'selection' ? 0 : 1),
		objectTypes: [],
		relationKinds: null,
	};
	}

	const metadataDisposables: vscode.Disposable[] = [
		registerMetadataCommand(
			'1c-agy-tools.metadata.er.openForObject',
			async (item?: MetadataLeafTreeItem) => {
			const node = resolveSelectedMetadataLeaf(item);
			if (!(node instanceof MetadataLeafTreeItem)) {
				void vscode.window.showInformationMessage('Выберите объект метаданных.');
				return;
			}
			const workspaceRoot = resolveErWorkspaceRoot();
				if (!workspaceRoot) {
					void vscode.window.showInformationMessage('Откройте папку проекта.');
					return;
				}
				const seedKey = erObjectKey(node.objectType, node.name);
				try {
					await openErCanvasPanel({
						context,
						workspaceRoot,
						initialScope: buildErScope({
							kind: 'selection',
							label: `${node.objectType}.${node.name}`,
							seeds: [seedKey],
							hops: 1,
						}),
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					void vscode.window.showErrorMessage(message.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				}
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.er.openCanvas', async () => {
			const workspaceRoot = resolveErWorkspaceRoot();
			if (!workspaceRoot) {
				void vscode.window.showInformationMessage('Откройте папку проекта.');
				return;
			}
			try {
				await openErCanvasPanel({
					context,
					workspaceRoot,
					initialScope: buildErScope({
						kind: 'selection',
						label: '',
						seeds: [],
						hops: 0,
					}),
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				void vscode.window.showErrorMessage(message.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
			}
		}),
		registerMetadataCommand('1c-agy-tools.metadata.refresh', () => {
			void metadataTreeProvider.refresh();
		}),
		registerMetadataCommand('1c-agy-tools.metadata.createOneScriptClass', () =>
			createOneScriptMember('class')
		),
		registerMetadataCommand('1c-agy-tools.metadata.createOneScriptModule', () =>
			createOneScriptMember('module')
		),
		registerMetadataCommand('1c-agy-tools.metadata.createOneScriptProgram', () =>
			createOneScriptMember('executable')
		),
		registerMetadataCommand('1c-agy-tools.metadata.createOneScriptTask', () => createTask()),
		registerMetadataCommand('1c-agy-tools.metadata.deleteOneScriptMember', async (item?: unknown) => {
			const member = item instanceof OneScriptMemberTreeItem ? item : undefined;
			const task = item instanceof OneScriptTaskTreeItem ? item : undefined;
			const target = member ?? task;
			if (!target || typeof target.label !== 'string') {
				return;
			}
			const answer = await vscode.window.showWarningMessage(`Удалить «${target.label}»?`, { modal: true }, 'Удалить');
			if (answer !== 'Удалить') {
				return;
			}
			const root = currentRoot();
			if (!root) {
				return;
			}
			if (target.resourceUri) {
				await fs.promises.unlink(target.resourceUri.fsPath).catch(() => undefined);
			}
			if (member) {
				const packagedefPath = path.join(root, PROJECT_FILE);
				try {
					const source = await fs.promises.readFile(packagedefPath, 'utf8');
					const key = member.kind === 'executable' ? member.file : target.label;
					const next = removePackageMember(source, member.kind, key);
					if (next !== source) {
						await fs.promises.writeFile(packagedefPath, next, 'utf8');
					}
				} catch {
					void vscode.window.showErrorMessage('Нет файла packagedef.');
					return;
				}
			}
			await metadataTreeProvider.refresh();
			if (task) {
				await vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
			}
			notifyQuiet(`«${target.label}» удалён`);
		}),
		registerMetadataCommand('1c-agy-tools.metadata.runTask', (item?: unknown) => {
			if (!(item instanceof OneScriptTaskTreeItem) || typeof item.label !== 'string') {
				return;
			}
			return vscode.commands.executeCommand('1c-agy-tools.tasks.runOscript', item.label);
		}),
		registerMetadataCommand('1c-agy-tools.metadata.revealInTree', async (uri?: vscode.Uri) => {
			await revealMetadataObjectInTree(uri ?? vscode.window.activeTextEditor?.document.uri);
		}),
		registerMetadataCommand('1c-agy-tools.metadata.toggleNavigatorMode', async () => {
			const current = readAgyUiThemeConfig().metadataNavigatorMode;
			const next = current === 'native' ? 'studio' : 'native';
			await updateMetadataNavigatorMode(next);
			await vscode.commands.executeCommand(
				next === 'native' ? `${METADATA_TREE_VIEW_ID}.focus` : `${METADATA_NAVIGATOR_VIEW_ID}.focus`
			);
		}),
		registerMetadataCommand('1c-agy-tools.properties.openForEditor', async (uri?: vscode.Uri) => {
			const targetUri = uri ?? vscode.window.activeTextEditor?.document.uri;
			if (!targetUri || targetUri.scheme !== 'file') {
				void vscode.window.showInformationMessage('Нет открытого файла, для которого открыть свойства.');
				return;
			}
			if (!metadataTreeProvider.getCachedTree()) {
				await metadataTreeProvider.refresh();
			}
			const location = await metadataTreeProvider.locateFile(targetUri.fsPath, projectOf(targetUri));
			if (location && 'otherProject' in location) {
				const project = projectByRoot(location.otherProject);
				void vscode.window.showInformationMessage(
					`Файл относится к проекту ${project ? projectDisplayName(project) : location.otherProject}, а дерево метаданных показывает текущий проект.`
				);
				return;
			}
			if (!location) {
				void vscode.window.showInformationMessage(
					`Объект метаданных для файла не найден: ${path.basename(targetUri.fsPath)}`
				);
				return;
			}
			if (!metadataTreeProvider.isHiddenByFilter(location.node)) {
				if (readAgyUiThemeConfig().metadataNavigatorMode !== 'native' && metadataNavigatorProvider) {
					await metadataNavigatorProvider.revealItem(location.node);
				} else {
					await metadataTreeView.reveal(location.node, { select: true, focus: false, expand: false });
				}
			}
			const shown = await showItemInPropertyPalette(context, propertyPaletteProvider, location.node);
			if (!shown) {
				void vscode.window.showInformationMessage(
					`Свойства для выбранного объекта недоступны: ${path.basename(targetUri.fsPath)}`
				);
				return;
			}
			await vscode.commands.executeCommand('1c-agy-tools.properties.show');
		}),
		registerMetadataCommand('1c-agy-tools.metadata.filters.reset', () => {
			metadataFilterProvider.clear();
		}),
		registerMetadataCommand('1c-agy-tools.metadata.filters.collapseAll', () => {
			metadataFilterProvider.collapseAll();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.addObject',
			async (...commandArgs: unknown[]) => {
				const oneScript = oneScriptGroupToAdd(commandArgs);
				if (oneScript === 'class' || oneScript === 'module' || oneScript === 'executable') {
					await createOneScriptMember(oneScript);
					return;
				}
				if (oneScript === 'task') {
					await createTask();
					return;
				}
				const sourceKind = parseExternalArtifactSourceKindFromArgs(commandArgs);
				if (sourceKind) {
					await runMdSparrowMutation(async () => {
						await addExternalArtifact(sourceKind);
					});
					return;
				}
				await runMdSparrowMutation(async () => {
					const kind = parseMdBoilerplateKindFromCommandArgs(commandArgs);
					if (!kind) {
						void vscode.window.showInformationMessage('Выберите группу метаданных для добавления.');
						return;
					}
					const paths = resolveCfPathsFromMetadataTree(commandArgs);
					if (!paths) {
						void vscode.window.showInformationMessage('Нет открытой папки проекта или выгрузки CF.');
						return;
					}
					const { cfgPath, cfRoot } = paths;
					try {
						await fs.promises.access(cfgPath);
					} catch {
						void vscode.window.showInformationMessage('Не найден файл описания конфигурации (.xml / .mdo).');
						return;
					}
					if (cfgPath.toLowerCase().endsWith('.mdo')) {
						if (!isEdtObjectKind(kind)) {
							void vscode.window.showInformationMessage(
								`Добавление типа «${kind}» в формате 1C:EDT пока не поддерживается.`
							);
							return;
						}
						const suggested = await suggestEdtObjectName(cfgPath, kind);
						const entered = await vscode.window.showInputBox({
							title: 'Новый объект 1C:EDT',
							prompt: 'Введите имя объекта метаданных',
							value: suggested,
							validateInput: (v) =>
								/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(v.trim())
									? undefined
									: 'Допустимы буквы, цифры и подчёркивание; имя не должно начинаться с цифры.',
						});
						if (!entered?.trim()) {
							return;
						}
						try {
							await createEdtObject(cfgPath, kind, entered.trim());
							await metadataTreeProvider.refresh();
							notifyQuiet(`Объект метаданных «${entered.trim()}» добавлен`);
						} catch (e) {
							const msg = e instanceof Error ? e.message : String(e);
							void vscode.window.showErrorMessage(msg);
						}
						return;
					}
					if (!['CATALOG','ENUM','CONSTANT','DOCUMENT','REPORT','DATA_PROCESSOR','TASK','CHART_OF_ACCOUNTS','CHART_OF_CHARACTERISTIC_TYPES','CHART_OF_CALCULATION_TYPES','COMMON_MODULE','SUBSYSTEM','SESSION_PARAMETER','EXCHANGE_PLAN','COMMON_ATTRIBUTE','COMMON_PICTURE','DOCUMENT_NUMERATOR','EXTERNAL_DATA_SOURCE','ROLE'].includes(kind)) {
						void vscode.window.showInformationMessage(
							`Добавление типа «${kind}» поддерживается в проектах и расширениях формата 1C:EDT.`
						);
						return;
					}
					// Состав закрыт, пока корень конфигурации не открыт своим правилом
					const support = await loadSourceSupportState(cfgPath, cfRoot);
					if (support && (support.editingEnabled === false || support.rootState === 'locked')) {
						void vscode.window.showInformationMessage(
							support.editingEnabled === false
								? 'Возможность изменения конфигурации не включена: включите её в конфигураторе'
									+ ' или снимите конфигурацию с поддержки.'
								: 'Корень конфигурации не редактируется: смените его правило поддержки.'
						);
						return;
					}
					try {
						const schema = await mdSparrowSchemaFlagFromConfigurationXml(cfgPath);
						const runtime = await ensureMdSparrowRuntime(context);
						const res = await runMdSparrowParamsMutation(
							runtime,
							{
								op: 'add-md-object',
								configurationXml: cfgPath,
								schemaVersion: schema,
								type: kind,
								autoName: true,
								synonymEmpty: kind === 'CATALOG' ? true : undefined,
							},
							{ cwd: cfRoot }
						);
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
						const name = res.stdout.trim();
						if (!name) {
							void vscode.window.showErrorMessage('md-sparrow не вернул имя созданного объекта.');
							return;
						}
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект метаданных «${name}» добавлен`);
					} catch (e) {
						const msg = e instanceof Error ? e.message : String(e);
						void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						const nextName = await vscode.window.showInputBox({
							title: 'Переименование внешнего файла',
							placeHolder: 'Новое имя',
							value: node.name,
							validateInput: (value) => {
								const trimmed = value.trim();
								if (trimmed.length === 0) {
									return 'Введите имя.';
								}
								if (trimmed === node.name) {
									return 'Укажите имя, отличающееся от текущего.';
								}
								return null;
							},
						});
						if (!nextName) {
							return;
						}
						const workspaceRoot = currentRoot();
						if (formatOfFile(node.resourceUri.fsPath) === 'edt') {
							try {
								await renameEdtExternalArtifact(
									node.resourceUri.fsPath,
									node.objectType,
									node.name,
									nextName.trim()
								);
								if (workspaceRoot) {
									invalidateProjectLayout(workspaceRoot);
								}
								await metadataTreeProvider.refresh();
								notifyQuiet(`Внешний файл переименован: ${node.name} -> ${nextName.trim()}`);
							} catch (e) {
								void vscode.window.showErrorMessage(
									(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
								);
							}
							return;
						}
						const cwd = workspaceRoot ?? path.dirname(node.resourceUri.fsPath);
						const schema = await mdSparrowSchemaFlagFromConfigurationXml(node.resourceUri.fsPath);
						const runtime = await ensureMdSparrowRuntime(context);
						const res = await runMdSparrowParamsMutation(
							runtime,
							{
								op: 'external-artifact-rename',
								objectXml: node.resourceUri.fsPath,
								newName: nextName.trim(),
								schemaVersion: schema,
							},
							{ cwd }
						);
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
						await metadataTreeProvider.refresh();
						notifyQuiet(`Внешний файл переименован: ${node.name} -> ${nextName.trim()}`);
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Переименование для этого типа пока недоступно.');
						return;
					}
					const nextName = await vscode.window.showInputBox({
						title: 'Переименование объекта',
						placeHolder: 'Новое имя объекта',
						value: node.name,
						validateInput: (value) => {
							const trimmed = value.trim();
							if (trimmed.length === 0) {
								return 'Введите имя объекта.';
							}
							if (trimmed === node.name) {
								return 'Укажите имя, отличающееся от текущего.';
							}
							return null;
						},
					});
					if (!nextName) {
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Нет выгрузки CF или Configuration.xml.');
						return;
					}
					if (formatOfFile(cfgPath) === 'edt' || formatOfFile(node.resourceUri.fsPath) === 'edt') {
						try {
							renameEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
							await metadataTreeProvider.refresh();
							notifyQuiet(`Объект переименован: ${node.name} -> ${nextName.trim()}`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: 'cf-md-object-rename',
							configurationXml: cfgPath,
							objectXml: node.resourceUri.fsPath,
							tag,
							oldName: node.name,
							newName: nextName.trim(),
						},
						{ cwd: cfRoot }
					);
					if (res.exitCode !== 0) {
						const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
							0,
							MD_SPARROW_CLI_ERR_PREVIEW
						);
						void vscode.window.showErrorMessage(errText);
						return;
					}
					await metadataTreeProvider.refresh();
					notifyQuiet(`Объект переименован: ${node.name} -> ${nextName.trim()}`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						const answer = await vscode.window.showWarningMessage(
							`Удалить внешний файл «${node.name}»?`,
							{ modal: true },
							'Удалить'
						);
						if (answer !== 'Удалить') {
							return;
						}
						const workspaceRoot = currentRoot();
						if (formatOfFile(node.resourceUri.fsPath) === 'edt') {
							try {
								await deleteEdtExternalArtifact(node.resourceUri.fsPath);
								if (workspaceRoot) {
									invalidateProjectLayout(workspaceRoot);
								}
								await metadataTreeProvider.refresh();
								notifyQuiet(`Внешний файл «${node.name}» удалён`);
							} catch (e) {
								void vscode.window.showErrorMessage(
									(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
								);
							}
							return;
						}
						const cwd = workspaceRoot ?? path.dirname(node.resourceUri.fsPath);
						const runtime = await ensureMdSparrowRuntime(context);
						const res = await runMdSparrowParamsMutation(
							runtime,
							{ op: 'external-artifact-delete', objectXml: node.resourceUri.fsPath },
							{ cwd }
						);
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
						await metadataTreeProvider.refresh();
						notifyQuiet(`Внешний файл «${node.name}» удалён`);
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showWarningMessage('Удаление для этого типа пока недоступно.');
						return;
					}
					const answer = await vscode.window.showWarningMessage(
						`Удалить объект «${node.name}»?`,
						{ modal: true },
						'Удалить'
					);
					if (answer !== 'Удалить') {
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Нет выгрузки CF или Configuration.xml.');
						return;
					}
					if (formatOfFile(cfgPath) === 'edt' || formatOfFile(node.resourceUri.fsPath) === 'edt') {
						try {
							deleteEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name);
							await metadataTreeProvider.refresh();
							notifyQuiet(`Объект «${node.name}» удалён`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: 'cf-md-object-delete',
							configurationXml: cfgPath,
							objectXml: node.resourceUri.fsPath,
							tag,
							name: node.name,
						},
						{ cwd: cfRoot }
					);
					if (res.exitCode !== 0) {
						const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
							0,
							MD_SPARROW_CLI_ERR_PREVIEW
						);
						void vscode.window.showErrorMessage(errText);
						return;
					}
					await metadataTreeProvider.refresh();
					notifyQuiet(`Объект «${node.name}» удалён`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.duplicateObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						const nextName = await vscode.window.showInputBox({
							title: 'Дублирование внешнего файла',
							placeHolder: 'Имя копии',
							value: `${node.name}Копия`,
							validateInput: (value) => {
								if (value.trim().length === 0) {
									return 'Введите имя.';
								}
								return null;
							},
						});
						if (!nextName) {
							return;
						}
						const workspaceRoot = currentRoot();
						if (formatOfFile(node.resourceUri.fsPath) === 'edt') {
							try {
								await duplicateEdtExternalArtifact(
									node.resourceUri.fsPath,
									node.objectType,
									node.name,
									nextName.trim()
								);
								if (workspaceRoot) {
									invalidateProjectLayout(workspaceRoot);
								}
								await metadataTreeProvider.refresh();
								notifyQuiet(`Создана копия «${nextName.trim()}»`);
							} catch (e) {
								void vscode.window.showErrorMessage(
									(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
								);
							}
							return;
						}
						const cwd = workspaceRoot ?? path.dirname(node.resourceUri.fsPath);
						const schema = await mdSparrowSchemaFlagFromConfigurationXml(node.resourceUri.fsPath);
						const runtime = await ensureMdSparrowRuntime(context);
						const res = await runMdSparrowParamsMutation(
							runtime,
							{
								op: 'external-artifact-duplicate',
								objectXml: node.resourceUri.fsPath,
								newName: nextName.trim(),
								schemaVersion: schema,
							},
							{ cwd }
						);
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
						await metadataTreeProvider.refresh();
						notifyQuiet(`Создана копия «${nextName.trim()}»`);
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Дублирование для этого типа пока недоступно.');
						return;
					}
					const nextName = await vscode.window.showInputBox({
						title: 'Дублирование объекта',
						placeHolder: 'Имя копии',
						value: `${node.name}Копия`,
						validateInput: (value) => {
							if (value.trim().length === 0) {
								return 'Введите имя объекта.';
							}
							return null;
						},
					});
					if (!nextName) {
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Нет выгрузки CF или Configuration.xml.');
						return;
					}
					if (formatOfFile(cfgPath) === 'edt' || formatOfFile(node.resourceUri.fsPath) === 'edt') {
						try {
							duplicateEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
							await metadataTreeProvider.refresh();
							notifyQuiet(`Создана копия «${nextName.trim()}»`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: 'cf-md-object-duplicate',
							configurationXml: cfgPath,
							objectXml: node.resourceUri.fsPath,
							tag,
							sourceName: node.name,
							newName: nextName.trim(),
						},
						{ cwd: cfRoot }
					);
					if (res.exitCode !== 0) {
						const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
							0,
							MD_SPARROW_CLI_ERR_PREVIEW
						);
						void vscode.window.showErrorMessage(errText);
						return;
					}
					await metadataTreeProvider.refresh();
					notifyQuiet(`Создана копия «${nextName.trim()}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.addChildNode',
			async (item?: MetadataObjectNodeTreeItem | MetadataObjectSectionTreeItem) => {
				await runMdSparrowMutation(async () => {
					const selected = getActiveMetadataSelection(item);
					// Добавляют внутрь раздела; табличная часть - тоже раздел, для своих реквизитов
					let leaf: MetadataLeafTreeItem | undefined;
					let kind: MutatableChildKind | undefined;
					let tabularSection: string | undefined;
					if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'tabularSection') {
						leaf = selected.owner;
						kind = 'tabularAttribute';
						tabularSection = selected.name;
					} else if (selected instanceof MetadataObjectSectionTreeItem) {
						leaf = selected.owner;
						if (selected.sectionKind === 'forms') {
							// Форма создаётся из эталона платформы своей операцией
							await addObjectFormFromTree(selected.owner);
							return;
						}
						kind = childKindOfSection(selected.sectionKind);
						if (!kind) {
							void vscode.window.showWarningMessage('В этот раздел добавление не поддерживается.');
							return;
						}
					} else {
						void vscode.window.showInformationMessage('Выберите раздел объекта или табличную часть.');
						return;
					}
					if (!leaf.resourceUri) {
						void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
						return;
					}
					if (refuseLockedBySupport(leaf.support)) {
						return;
					}
					const name = await vscode.window.showInputBox({
						title: childKindTitle(kind),
						placeHolder: 'Имя',
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!name) {
						return;
					}
					if (formatOfFile(leaf.resourceUri.fsPath) === 'edt') {
						try {
							addEdtMdChildNode(leaf.resourceUri.fsPath, CHILD_KIND_TO_EDT[kind], name.trim(), {
								tabularName: tabularSection,
							});
							await metadataTreeProvider.refresh();
							notifyQuiet(childKindAddedMessage(kind, name.trim()));
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, MD_SPARROW_CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					// Состав правится по XML объекта: Configuration.xml нужен только для версии формата
					const schema = leaf.configurationXmlAbs
						? await mdSparrowSchemaFlagFromConfigurationXml(leaf.configurationXmlAbs)
						: await mainSchemaFlag();
					if (schema === undefined) {
						void vscode.window.showWarningMessage('Не удалось определить схему для правки состава.');
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: childMutationOp(kind, 'add'),
							objectXml: leaf.resourceUri.fsPath,
							...(tabularSection ? { tabularSection } : {}),
							name: name.trim(),
							schemaVersion: schema,
						},
						{ cwd: leaf.metadataRootAbs ?? path.dirname(leaf.resourceUri.fsPath) }
					);
					if (res.exitCode !== 0) {
						const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
							0,
							MD_SPARROW_CLI_ERR_PREVIEW
						);
						void vscode.window.showErrorMessage(errText);
						return;
					}
					await metadataTreeProvider.refresh();
					notifyQuiet(childKindAddedMessage(kind, name.trim()));
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя переименовать.');
					if (!node) {
						return;
					}
					const newName = await vscode.window.showInputBox({
						title: 'Переименование',
						value: node.name,
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!newName || newName.trim() === node.name) {
						return;
					}
					const params = buildChildNodeMutationParams(node, 'rename', newName.trim());
					await runChildNodeMutation(node, params, `Переименовано: ${node.name} -> ${newName.trim()}`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMdSparrowMutation(async () => {
					const selectedNode = getActiveMetadataSelection(item);
					if (selectedNode instanceof MetadataObjectNodeTreeItem && selectedNode.nodeKind === 'form') {
						await deleteObjectFormFromTree(selectedNode);
						return;
					}
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя удалить.');
					if (!node) {
						return;
					}
					const answer = await vscode.window.showWarningMessage(`Удалить «${node.name}»?`, { modal: true }, 'Удалить');
					if (answer !== 'Удалить') {
						return;
					}
					const params = buildChildNodeMutationParams(node, 'delete', node.name);
					await runChildNodeMutation(node, params, `Удалено: «${node.name}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.setChildNodeType',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'У этого узла типа нет.');
					if (!node) {
						return;
					}
					await editChildNodeType(node);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.duplicateChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя дублировать.');
					if (!node) {
						return;
					}
					const newName = await vscode.window.showInputBox({
						title: 'Имя копии',
						value: `${node.name}Копия`,
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!newName) {
						return;
					}
					const params = buildChildNodeMutationParams(node, 'duplicate', newName.trim());
					await runChildNodeMutation(node, params, `Создана копия «${newName.trim()}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.filterBySubsystem',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item);
				if (!(node instanceof MetadataLeafTreeItem) || node.objectType !== 'Subsystem' || !node.resourceUri) {
					void vscode.window.showInformationMessage('Выберите подсистему в дереве метаданных.');
					return;
				}
				const roots = await loadSubsystemTrees(context, metadataTreeProvider);
				const subsystem = findSubsystemByName(roots, node.name);
				if (!subsystem) {
					void vscode.window.showWarningMessage(`Не удалось прочитать подсистему: ${node.name}`);
					return;
				}
				const result = computeSubsystemFilter(roots, new Set([subsystem.xmlPath]), {
					includeNested: true,
					includeParents: false,
				});
				metadataTreeProvider.setSubsystemFilter(node.name, result.names, result.keys, result.subsystemNames);
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.clearSubsystemFilter', async () => {
			metadataTreeProvider.clearSubsystemFilter();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.copyObjectName',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item);
				if (!(node instanceof MetadataLeafTreeItem)) {
					void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
					return;
				}
				await vscode.env.clipboard.writeText(node.name);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.copyObjectPath',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item);
				if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
					void vscode.window.showInformationMessage('Выберите объект с файлом в дереве метаданных.');
					return;
				}
				await vscode.env.clipboard.writeText(node.resourceUri.fsPath);
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.copyError', async (item?: MetadataErrorTreeItem | MetadataNoticeTreeItem) => {
			if (item instanceof MetadataErrorTreeItem) {
				await vscode.env.clipboard.writeText(item.errorText);
			} else if (item instanceof MetadataNoticeTreeItem) {
				await vscode.env.clipboard.writeText(item.noticeText);
			}
		}),
		registerMetadataCommand('1c-agy-tools.metadata.showLog', () => {
			logger.show();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openExternalConnectionModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const modulePath = await resolveModulePathForSource(source, 'ExternalConnectionModule.bsl');
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль внешнего соединения не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openApplicationModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const managed = await resolveModulePathForSource(source, 'ManagedApplicationModule.bsl');
				const ordinary = await resolveModulePathForSource(source, 'OrdinaryApplicationModule.bsl');
				const modulePath = managed ?? ordinary;
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль приложения не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openSessionModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const modulePath = await resolveModulePathForSource(source, 'SessionModule.bsl');
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль сеанса не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openObjectModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'object')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openRecordSetModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'recordset')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openManagerModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'manager')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openValueManagerModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'valueManager')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'module')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openHttpMethodHandler',
			async (item?: MetadataObjectNodeTreeItem) => {
				const node = getActiveMetadataSelection(item);
				if (!(node instanceof MetadataObjectNodeTreeItem) || node.nodeKind !== 'httpMethod' || !node.owner.resourceUri) {
					return;
				}
				const modulePath = objectModuleFilePath(node.owner.resourceUri.fsPath, 'module');
				await openOrCreateModuleFile(modulePath);
				const handler = node.handlerName?.trim();
				if (!handler) {
					return;
				}
				const editor = vscode.window.activeTextEditor;
				if (!editor) {
					return;
				}
				const text = editor.document.getText();
				const escaped = handler.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const m = new RegExp(`^\\s*(?:Процедура|Функция)\\s+${escaped}\\s*\\(`, 'im').exec(text);
				if (m) {
					const pos = editor.document.positionAt(m.index);
					editor.selection = new vscode.Selection(pos, pos);
					editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
				}
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openFormModule',
			(item?: MetadataLeafTreeItem | MetadataObjectNodeTreeItem) => openFormModuleFromTree(item)
		),
		registerMetadataCommand(
			'1c-agy-tools.bsl.queryWizard',
			async (uri?: vscode.Uri, overrideOffset?: number) => {
				const editor =
					uri
						? await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
								preview: false,
							})
						: vscode.window.activeTextEditor;
				if (!editor || path.extname(editor.document.uri.fsPath).toLowerCase() !== '.bsl') {
					void vscode.window.showInformationMessage('Откройте модуль `.bsl` для запуска Конструктора запроса.');
					return;
				}
				await openBslQueryBuilderPanel(context, editor, 'literal', overrideOffset);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.bsl.queryWizardWithResult',
			async (uri?: vscode.Uri, overrideOffset?: number) => {
				const editor =
					uri
						? await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
								preview: false,
							})
						: vscode.window.activeTextEditor;
				if (!editor || path.extname(editor.document.uri.fsPath).toLowerCase() !== '.bsl') {
					void vscode.window.showInformationMessage(
						'Откройте модуль `.bsl` для запуска Конструктора запроса с обработкой результата.'
					);
					return;
				}
				await openBslQueryBuilderPanel(context, editor, 'withResult', overrideOffset);
			}
		),
		vscode.languages.registerCodeLensProvider(
			{ language: 'bsl', scheme: 'file' },
			{
				provideCodeLenses(document) {
					const blocks = findBslQueryResultBlocks(document.getText());
					return blocks.map((b) => {
						const range = new vscode.Range(b.startLine, 0, b.startLine, 0);
						return new vscode.CodeLens(range, {
							title: '$(database) Открыть в конструкторе запроса',
							command: '1c-agy-tools.bsl.queryWizardWithResult',
							arguments: [document.uri, b.startOffset],
						});
					});
				},
			}
		),
		vscode.languages.registerCodeActionsProvider(
			{ language: 'bsl', scheme: 'file' },
			{
				provideCodeActions(document, range) {
					const offset = document.offsetAt(range.start);
					if (!isQueryStringLiteralAt(document.getText(), offset)) {
						return undefined;
					}
					const action = new vscode.CodeAction(
						'Редактировать в конструкторе запроса...',
						vscode.CodeActionKind.Refactor
					);
					action.command = {
						title: 'Редактировать в конструкторе запроса...',
						command: '1c-agy-tools.bsl.queryWizard',
						arguments: [document.uri, offset],
					};
					return [action];
				},
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.open',
			(item?: MetadataLeafTreeItem) => openMetadataLeaf(item)
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openForm',
			async (item?: MetadataObjectNodeTreeItem | MetadataLeafTreeItem) => {
				const node = getActiveMetadataSelection(item);
				if (node instanceof MetadataLeafTreeItem) {
					if (!isMetadataCommonForm(node.objectType)) {
						void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
						return;
					}
					await openCommonFormFromLeaf(node);
					return;
				}
				if (!(node instanceof MetadataObjectNodeTreeItem) || node.nodeKind !== 'form') {
					void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
					return;
				}
				const owner = node.owner;
				if (!owner.resourceUri) {
					void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
					return;
				}
				const objectFile = owner.resourceUri.fsPath;
				const cwd = owner.metadataRootAbs ?? path.dirname(objectFile);
				// Вид формы и файл её содержимого знает md-sparrow: у обычной формы файл свой
				const structure = await readObjectStructure(objectFile, cwd, owner.configurationXmlAbs);
				const form = structure?.forms?.find((entry) => entry.name === node.name);
				if (form?.formType === 'ORDINARY') {
					void vscode.window.showInformationMessage(
						`Форма «${node.name}» обычная: её показывает только конфигуратор. Модуль формы открывается отсюда.`
					);
					return;
				}
				const formXml = form?.contentFile
					? path.join(objectDirectoryOf(objectFile), form.contentFile)
					: formContentFileOf(objectFile, node.name);
				await openFormViewerForXml(formXml, formModuleNextTo(formXml), `${owner.name}.${node.name}`, {
					metadataRootAbs: owner.metadataRootAbs,
					configurationXmlAbs: owner.configurationXmlAbs,
					resourceUri: owner.resourceUri,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openProperties',
			async (item?: vscode.TreeItem) => {
				const selected = getActiveMetadataSelection(item);
				// У формы и макета свойства лежат в своём файле описания: их
				// показывает та же вкладка, что у объекта. Остальной состав - палитра
				if (selected instanceof MetadataObjectNodeTreeItem) {
					const descriptor = childDescriptorXmlPath(selected);
					if (descriptor && fs.existsSync(descriptor)) {
						const owner = selected.owner;
						const schemaFlagFallback = owner.configurationXmlAbs ? undefined : await mainSchemaFlag();
						await openMetadataObjectPropertiesEditor(context, {
							objectXmlFsPath: descriptor,
							cfgPath: owner.configurationXmlAbs,
							schemaFlag: schemaFlagFallback,
							cwd: owner.metadataRootAbs ?? path.dirname(descriptor),
							objectType: selected.nodeKind === 'form' ? 'Form' : 'Template',
							enqueueMutation: runMdSparrowMutation,
						});
						return;
					}
					const paletteMode = readAgyUiThemeConfig().propertyPaletteMode;
					if (paletteMode === 'disabled') {
						if (selected.nodeKind === 'form') {
							await vscode.commands.executeCommand('1c-agy-tools.metadata.openForm', selected);
							return;
						}
						if (selected.nodeKind === 'template') {
							await vscode.commands.executeCommand('1c-agy-tools.metadata.openTemplate', selected);
							return;
						}
						await openObjectPropertiesTab(selected.owner);
						return;
					}
					await showItemInPropertyPalette(context, propertyPaletteProvider, selected);
					if (paletteMode === 'beside') {
						await propertyPaletteProvider.openBeside();
					} else {
						await vscode.commands.executeCommand('1c-agy-tools.properties.show');
					}
					return;
				}
				const source = resolveSelectedMetadataSource(
					item instanceof MetadataSourceTreeItem ? item : undefined
				);
				if (source?.configurationXmlAbs && source.metadataRootAbs) {
					await runMdSparrowMutation(async () => {
						try {
							const { schema, dto, dictionaries, support } = await loadSourcePropertiesDto(
								source.configurationXmlAbs!,
								source.metadataRootAbs!
							);
							await openMetadataSourcePropertiesPanel(
								context,
								{
									label: typeof source.label === 'string' ? source.label : source.sourceId,
									sourceKind: source.sourceKind,
									configurationXmlAbs: source.configurationXmlAbs!,
									dictionaries,
									support,
								},
								dto,
								async (nextDto) => {
									const saved = await saveSourcePropertiesDto(
										source.configurationXmlAbs!,
										source.metadataRootAbs!,
										schema,
										nextDto
									);
									if (!saved) {
										return false;
									}
									notifyQuiet('Свойства сохранены');
									await metadataTreeProvider.refresh();
									return true;
								},
								async (moduleKind) => {
									if (moduleKind === 'externalConnection') {
										await vscode.commands.executeCommand(
											'1c-agy-tools.metadata.openExternalConnectionModule',
											source
										);
										return;
									}
									if (moduleKind === 'application') {
										await vscode.commands.executeCommand(
											'1c-agy-tools.metadata.openApplicationModule',
											source
										);
										return;
									}
									await vscode.commands.executeCommand(
										'1c-agy-tools.metadata.openSessionModule',
										source
									);
								}
							);
						} catch (e) {
							const msg = e instanceof Error ? e.message : String(e);
							void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
						}
					});
					return;
				}
				if (
					source?.sourceKind &&
					(source.sourceKind === 'externalErf' || source.sourceKind === 'externalEpf')
				) {
					const items = await listExternalArtifactXmlFromSource(source);
					if (items.length === 0) {
						void vscode.window.showInformationMessage('Внешние файлы не найдены.');
						return;
					}
					if (items.length === 1) {
						await openExternalArtifactPropertiesEditor(items[0].xmlPath, items[0].objectType);
						return;
					}
					const picked = await vscode.window.showQuickPick(
						items.map((x) => ({ label: x.name, description: x.xmlPath, item: x })),
						{ title: 'Выберите внешний файл' }
					);
					if (!picked) {
						return;
					}
					await openExternalArtifactPropertiesEditor(picked.item.xmlPath, picked.item.objectType);
					return;
				}
				const node = resolveSelectedMetadataLeaf(
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
					void vscode.window.showInformationMessage('Свойства для выбранного узла недоступны.');
					return;
				}
				if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
					await openExternalArtifactPropertiesEditor(
						node.resourceUri.fsPath,
						node.objectType as 'ExternalReport' | 'ExternalDataProcessor'
					);
					return;
				}
				await openObjectPropertiesTab(node);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openFormContentXml',
			async (item?: MetadataObjectNodeTreeItem | MetadataLeafTreeItem) => {
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataLeafTreeItem && isMetadataCommonForm(selected.objectType)) {
					if (!selected.resourceUri) {
						void vscode.window.showInformationMessage('У формы нет файла в выгрузке.');
						return;
					}
					await openTextFile(formContentFileOf(selected.resourceUri.fsPath));
					return;
				}
				if (!(selected instanceof MetadataObjectNodeTreeItem) || selected.nodeKind !== 'form') {
					void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
					return;
				}
				const owner = selected.owner;
				if (!owner.resourceUri) {
					void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
					return;
				}
				await openTextFile(formContentFileOf(owner.resourceUri.fsPath, selected.name));
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openSourceXml',
			async (item?: MetadataSourceTreeItem | MetadataLeafTreeItem) => {
				const source = resolveSelectedMetadataSource(
					item instanceof MetadataSourceTreeItem ? item : undefined
				);
				if (source?.configurationXmlAbs) {
					await openTextFile(source.configurationXmlAbs);
					return;
				}
				if (source?.metadataRootAbs) {
					const firstXml = await resolveFirstXmlInDir(source.metadataRootAbs);
					if (firstXml) {
						await openTextFile(firstXml);
						return;
					}
				}
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'form') {
					const owner = selected.owner;
					if (!owner.resourceUri) {
						void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
						return;
					}
					const descriptor = formDescriptorFileOf(owner.resourceUri.fsPath, selected.name);
					await openTextFile(descriptor ?? owner.resourceUri.fsPath);
					return;
				}
				const node = resolveSelectedMetadataLeaf(
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (node?.resourceUri) {
					await openTextFile(node.resourceUri.fsPath);
					return;
				}
				void vscode.window.showInformationMessage('XML для выбранного узла не найден.');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.epf.addBspRegistration',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item instanceof MetadataLeafTreeItem ? item : undefined);
				if (!node?.resourceUri) {
					void vscode.window.showInformationMessage('Выберите внешний отчёт или обработку.');
					return;
				}
				const report = node.objectType === 'ExternalReport';
				const modulePath = moduleFileOf(node.resourceUri.fsPath, 'object');
				let existing = '';
				try {
					existing = new TextDecoder('utf-8').decode(
						await vscode.workspace.fs.readFile(vscode.Uri.file(modulePath))
					);
				} catch {
					existing = '';
				}
				if (existing.includes(BSP_REGISTRATION_MARKER)) {
					void vscode.window.showInformationMessage('Регистрация БСП уже есть в объектном модуле.');
					return;
				}
				const presentation = await vscode.window.showInputBox({
					title: 'Представление команды',
					value: node.name,
					validateInput: (value) => (!value.trim() ? 'Введите представление.' : null),
				});
				if (!presentation) {
					return;
				}
				const block = buildBspRegistration({
					report,
					presentation: presentation.trim().replaceAll("'", '"'),
					commandId: report ? 'ОткрытьФорму' : 'ВыполнитьОбработку',
				});
				const bom = '\uFEFF';
				const next = existing.length === 0
					? bom + block
					: existing + (existing.endsWith('\n') ? '' : '\r\n') + '\r\n' + block;
				await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(modulePath)));
				await vscode.workspace.fs.writeFile(vscode.Uri.file(modulePath), new TextEncoder().encode(next));
				const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(modulePath));
				await vscode.window.showTextDocument(doc, { preview: false });
				notifyQuiet('Регистрация БСП добавлена');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.cfe.borrowObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMdSparrowMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item instanceof MetadataLeafTreeItem ? item : undefined);
					if (!node?.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект конфигурации.');
						return;
					}
					const root = currentRoot();
					if (!root) {
						return;
					}
					const tree = await loadProjectMetadataTree(context, root);
					const extensions = tree.sources.filter(
						(source) => source.kind === 'extension' && source.schemaSupported !== false
					);
					if (extensions.length === 0) {
						void vscode.window.showInformationMessage('В проекте нет расширений: создайте его командой «Создать новое расширение».');
						return;
					}
					const picked =
						extensions.length === 1
							? extensions[0]
							: (
									await vscode.window.showQuickPick(
										extensions.map((source) => ({ label: source.label, source })),
										{ placeHolder: 'В какое расширение добавить объект' }
									)
								)?.source;
					if (!picked) {
						return;
					}
					const extensionConfiguration = path.join(root, picked.configurationXmlRelativePath);
					if (formatOfFile(node.resourceUri.fsPath) === 'edt' || formatOfFile(extensionConfiguration) === 'edt') {
						try {
							const extMdoText = await fs.promises.readFile(extensionConfiguration, 'utf8');
							const extInfo = parseExtensionConfigurationMdo(extMdoText, extensionConfiguration);
							if (!extInfo) {
								void vscode.window.showErrorMessage('Выбранный проект не является расширением 1C:EDT.');
								return;
							}
							const singleModules =
								node.objectType === 'CommonModule' ||
								node.objectType === 'HTTPService' ||
								node.objectType === 'WebService' ||
								node.objectType === 'Bot'
									? [...getAvailableModulesForObjectKind(node.objectType)]
									: [];
							await adoptObjectToEdtExtension({
								sourceObjectMdoPath: node.resourceUri.fsPath,
								objectKind: node.objectType,
								objectName: node.name,
								extension: extInfo,
								modulesToExtend: singleModules,
							});
							notifyQuiet(`«${node.name}» добавлен в расширение ${picked.label}`);
							void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
						} catch (e) {
							void vscode.window.showErrorMessage(
								`Не удалось добавить объект в расширение. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
							);
						}
						return;
					}
					const schema = node.configurationXmlAbs
						? await mdSparrowSchemaFlagFromConfigurationXml(node.configurationXmlAbs)
						: await mainSchemaFlag();
					if (schema === undefined) {
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: 'cfe-borrow-object',
							objectXml: node.resourceUri.fsPath,
							configurationXml: extensionConfiguration,
							schemaVersion: schema,
						},
						{ cwd: node.metadataRootAbs ?? path.dirname(node.resourceUri.fsPath) }
					);
					if (res.exitCode !== 0) {
						void vscode.window.showErrorMessage(
							`Не удалось добавить объект в расширение. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
						);
						return;
					}
					notifyQuiet(`«${node.name}» добавлен в расширение ${picked.label}`);
					void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openCommandInterface',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item instanceof MetadataLeafTreeItem ? item : undefined);
				if (!node) {
					void vscode.window.showInformationMessage('Выберите подсистему в дереве.');
					return;
				}
				await openObjectPropertiesTab(node, 'commandInterface');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openRoleRights',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item instanceof MetadataLeafTreeItem ? item : undefined);
				if (!node?.resourceUri || node.objectType !== 'Role') {
					void vscode.window.showInformationMessage('Выберите роль в дереве метаданных.');
					return;
				}
				await openRoleRightsPanel(context, {
					roleName: node.name,
					roleDescriptorPath: node.resourceUri.fsPath,
					configurationRoot: node.metadataRootAbs,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openPredefined',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(item instanceof MetadataLeafTreeItem ? item : undefined);
				if (!node?.resourceUri || !isPredefinedSupportedKind(node.objectType)) {
					void vscode.window.showInformationMessage(
						'Выберите справочник, план видов характеристик, план счетов или план видов расчёта.'
					);
					return;
				}
				await openPredefinedEditorPanel(context, {
					objectKind: node.objectType,
					objectName: node.name,
					objectDescriptorPath: node.resourceUri.fsPath,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openTemplate',
			async (item?: vscode.TreeItem) => {
				const selected = getActiveMetadataSelection(item);
				let objectFile: string | undefined;
				let templateName: string | undefined;
				let title = '';
				let cwd: string | undefined;
				let configurationXmlAbs: string | undefined;
				if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'template' && selected.owner.resourceUri) {
					objectFile = selected.owner.resourceUri.fsPath;
					templateName = selected.name;
					title = `${selected.owner.name}.${selected.name}`;
					cwd = selected.owner.metadataRootAbs ?? path.dirname(objectFile);
					configurationXmlAbs = selected.owner.configurationXmlAbs;
				} else if (
					selected instanceof MetadataLeafTreeItem
					&& selected.objectType === 'CommonTemplate'
					&& selected.resourceUri
				) {
					objectFile = selected.resourceUri.fsPath;
					title = selected.name;
					cwd = selected.metadataRootAbs ?? path.dirname(objectFile);
					configurationXmlAbs = selected.configurationXmlAbs;
				}
				if (!objectFile || !cwd) {
					void vscode.window.showInformationMessage('Выберите макет в дереве.');
					return;
				}
				const content = await findTemplateContent(objectFile, templateName);
				if (!content) {
					void vscode.window.showInformationMessage('Файл макета не найден.');
					return;
				}
				const kind = await classifyTemplateContent(content);
				if (kind === 'dcs') {
					await vscode.commands.executeCommand('1c-agy-tools.metadata.openDcs', selected);
					return;
				}
				if (kind === 'binary') {
					return;
				}
				if (kind === 'text') {
					await openTextFile(content);
					return;
				}
				const schema =
					configurationXmlAbs && formatOfFile(configurationXmlAbs) === 'edt'
						? ''
						: configurationXmlAbs
							? await mdSparrowSchemaFlagFromConfigurationXml(configurationXmlAbs)
							: await mainSchemaFlag();
				if (schema === undefined) {
					return;
				}
				await openSpreadsheetPanel(context, {
					templateXmlFsPath: content,
					title,
					cwd,
					schemaFlag: schema,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openDcs',
			async (item?: vscode.TreeItem | vscode.Uri) => {
				const selected =
					(item instanceof vscode.Uri ? item : getActiveMetadataSelection(item)) ??
					vscode.window.activeTextEditor?.document.uri;
				let candidatePath: string | undefined;
				let title = '';
				let cwd: string | undefined;
				let edtSrcRoot: string | undefined;

				const detectEdtSrc = (rootAbs: string | undefined): string | undefined => {
					if (!rootAbs) {
						return undefined;
					}
					const maybeSrc = path.join(rootAbs, 'src');
					if (fs.existsSync(path.join(maybeSrc, 'Configuration', 'Configuration.mdo'))) {
						return maybeSrc;
					}
					if (fs.existsSync(path.join(rootAbs, 'Configuration', 'Configuration.mdo'))) {
						return rootAbs;
					}
					return undefined;
				};

				if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'template' && selected.owner.resourceUri) {
					const objectFile = selected.owner.resourceUri.fsPath;
					cwd = selected.owner.metadataRootAbs ?? path.dirname(objectFile);
					title = `${selected.owner.name}.${selected.name}`;
					edtSrcRoot = detectEdtSrc(selected.owner.metadataRootAbs);
					candidatePath =
						(await findTemplateContent(objectFile, selected.name))
						?? templateContentFileOf(objectFile, selected.name);
				} else if (selected instanceof MetadataLeafTreeItem && selected.resourceUri) {
					const file = selected.resourceUri.fsPath;
					cwd = selected.metadataRootAbs ?? path.dirname(file);
					title = selected.name;
					edtSrcRoot = detectEdtSrc(selected.metadataRootAbs);
					candidatePath = (await findTemplateContent(file)) ?? file;
				} else if (selected instanceof vscode.Uri) {
					candidatePath = selected.fsPath;
					cwd = path.dirname(candidatePath);
				} else if (
					selected
					&& typeof selected === 'object'
					&& 'resourceUri' in selected
					&& selected.resourceUri instanceof vscode.Uri
				) {
					candidatePath = selected.resourceUri.fsPath;
					cwd = path.dirname(candidatePath);
				}

				if (!candidatePath) {
					void vscode.window.showInformationMessage('Выберите макет в дереве.');
					return;
				}
				const resolved = await resolveDcsTemplatePath(candidatePath);
				if (!resolved) {
					void vscode.window.showInformationMessage('Макет не является схемой компоновки данных.');
					return;
				}
				const kind = await classifyTemplateContent(resolved.dcsFsPath);
				if (kind !== 'dcs') {
					void vscode.window.showInformationMessage('Макет не является схемой компоновки данных.');
					return;
				}
				await openDcsEditorPanel(context, {
					templateXmlFsPath: resolved.dcsFsPath,
					title: title || resolved.title,
					cwd: cwd ?? path.dirname(resolved.dcsFsPath),
					edtSrcRoot,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.supportRemove',
			async (item?: MetadataSourceTreeItem) => {
				await runMdSparrowMutation(async () => {
					const source = item instanceof MetadataSourceTreeItem ? item : undefined;
					if (!source?.configurationXmlAbs) {
						void vscode.window.showInformationMessage('Выберите конфигурацию в дереве.');
						return;
					}
					const answer = await vscode.window.showWarningMessage(
						'Снять с поддержки все объекты конфигурации? Правила и файл поставки будут удалены,'
							+ ' обновление от поставщика станет недоступно.',
						'Снять с поддержки'
					);
					if (answer !== 'Снять с поддержки') {
						return;
					}
					if (formatOfFile(source.configurationXmlAbs) === 'edt') {
						try {
							await removeEdtSupport(source.configurationXmlAbs, source.supportGeneration);
							notifyQuiet('Конфигурация снята с поддержки');
							void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
						} catch (e) {
							void vscode.window.showErrorMessage(
								`Не удалось снять с поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
							);
						}
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: 'cf-support-remove',
							configurationXml: source.configurationXmlAbs,
							expectedGeneration: source.supportGeneration,
						},
						{ cwd: source.metadataRootAbs ?? path.dirname(source.configurationXmlAbs) }
					);
					if (res.exitCode !== 0) {
						void vscode.window.showErrorMessage(
							`Не удалось снять с поддержки. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
						);
						return;
					}
					notifyQuiet('Конфигурация снята с поддержки');
					void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.supportSetObjectMode',
			async (item?: vscode.TreeItem) => {
				await runMdSparrowMutation(async () => {
					// Правило поддержки ставится любому субъекту: конфигурации, объекту,
					// его формам, макетам и элементам
					const selected = getActiveMetadataSelection(item);
					const sourceNode = selected instanceof MetadataSourceTreeItem ? selected : undefined;
					if (sourceNode) {
						await setSupportRuleForConfiguration(sourceNode);
						return;
					}
					const childNode = selected instanceof MetadataObjectNodeTreeItem ? selected : undefined;
					const node =
						childNode?.owner
						?? resolveSelectedMetadataLeaf(selected instanceof MetadataLeafTreeItem ? selected : undefined);
					if (!node?.resourceUri || !node.configurationXmlAbs) {
						void vscode.window.showInformationMessage('Выберите объект конфигурации.');
						return;
					}
					// Своё правило поддержки есть у формы и макета: режим ставится их файлу
					const childDescriptor = childNode ? childSupportSubjectPath(childNode) : undefined;
					// У элемента объекта правило тоже своё, но файла у него нет: он адресуется ключом
					const elementKey =
						childNode && !childDescriptor
							? childSupportElementKey(childNode.nodeKind, childNode.name, childNode.tabularSectionName)
							: undefined;
					const subjectXml =
						childDescriptor && fs.existsSync(childDescriptor) ? childDescriptor : node.resourceUri.fsPath;
					const subjectName =
						childDescriptor || elementKey ? `${node.name}.${childNode?.name ?? ''}` : node.name;
					if (node.support !== 'locked' && node.support !== 'editable') {
						void vscode.window.showInformationMessage('Объект не на поддержке поставщика.');
						return;
					}
					if (!node.supportRulesOpen) {
						void vscode.window.showInformationMessage(
							'Возможность изменения конфигурации не включена: включите её в конфигураторе'
								+ ' или 1С:EDT, либо снимите конфигурацию с поддержки.'
						);
						return;
					}
					const picked = await askSupportRule(subjectName);
					if (!picked) {
						return;
					}
					// У формы, макета и элемента подчинённых нет: область к ним не применяется
					const includeChildren = picked.children && !childDescriptor && !elementKey;
					if (formatOfFile(node.configurationXmlAbs) === 'edt') {
						try {
							const modeNum = Number(picked.mode);
							if (elementKey) {
								await setEdtSupportElementMode(subjectXml, elementKey, modeNum, node.supportGeneration);
							} else {
								await setEdtSupportObjectMode(subjectXml, modeNum, includeChildren, node.supportGeneration);
							}
							notifyQuiet(`«${subjectName}»: ${picked.label.toLowerCase()}`);
							void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
						} catch (e) {
							void vscode.window.showErrorMessage(
								`Не удалось сменить режим поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
							);
						}
						return;
					}
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{
							op: elementKey ? 'cf-support-element-mode-set' : 'cf-support-object-mode-set',
							objectXml: subjectXml,
							configurationXml: node.configurationXmlAbs,
							name: picked.mode,
							tag: elementKey ?? (includeChildren ? 'children' : undefined),
							expectedGeneration: node.supportGeneration,
						},
						{ cwd: node.metadataRootAbs ?? path.dirname(node.resourceUri.fsPath) }
					);
					if (res.exitCode !== 0) {
						void vscode.window.showErrorMessage(
							`Не удалось сменить режим поддержки. ${(res.stderr || res.stdout).trim()}`.slice(0, 400)
						);
						return;
					}
					notifyQuiet(`«${subjectName}»: ${picked.label.toLowerCase()}`);
					void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
				});
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.deleteExtension', async (item?: vscode.TreeItem) => {
			const selected = item instanceof MetadataSourceTreeItem ? item : getActiveMetadataSelection();
			const source = selected instanceof MetadataSourceTreeItem ? selected : undefined;
			if (!source || source.sourceKind !== 'extension') {
				void vscode.window.showInformationMessage('Выберите расширение в дереве.');
				return;
			}
			const root = currentRoot();
			const dir = sourceDirectoryOf(source);
			const mainXml = metadataTreeProvider.configurationXml;
			let mainDir: string | undefined;
			if (mainXml) {
				mainDir = formatOfFile(mainXml) === 'edt' ? edtProjectDirOf(mainXml) : path.dirname(mainXml);
			}
			if (
				!root
				|| !dir
				|| !fs.existsSync(dir)
				|| !fs.statSync(dir).isDirectory()
				|| !sameOrUnder(dir, root)
				|| directoryKey(dir) === directoryKey(root)
				|| (mainDir !== undefined && directoryKey(dir) === directoryKey(mainDir))
			) {
				void vscode.window.showErrorMessage('Удалить это расширение нельзя.');
				return;
			}
			const name = typeof source.label === 'string' ? source.label : source.sourceId;
			const answer = await vscode.window.showWarningMessage(
				`Удалить расширение «${name}»?`,
				{ modal: true },
				'Удалить'
			);
			if (answer !== 'Удалить') {
				return;
			}
			if (mainXml && formatOfFile(mainXml) === 'edt' && fs.existsSync(path.join(root, '.metadata'))) {
				await detachProject(dir, root, root, new TaskOutputChain(true)).catch(() => undefined);
			}
			try {
				await fs.promises.rm(dir, { recursive: true });
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				return;
			}
			invalidateProjectLayout(root);
			await metadataTreeProvider.refresh();
			notifyQuiet(`Расширение «${name}» удалено`);
		}),
		registerMetadataCommand('1c-agy-tools.metadata.addExternalReport', () => {
			void runMdSparrowMutation(() => addExternalArtifact('externalErf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.addExternalProcessor', () => {
			void runMdSparrowMutation(() => addExternalArtifact('externalEpf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCfe', async () => {
			await runMdSparrowMutation(async () => {
				const root = currentRoot();
				if (!root) {
					void vscode.window.showInformationMessage('Нет открытой папки проекта.');
					return;
				}
				const configurationXml = metadataTreeProvider.configurationXml;
				if (!configurationXml || !fs.existsSync(configurationXml)) {
					void vscode.window.showInformationMessage(
						'Не найдена выгрузка конфигурации: режимы совместимости расширения берутся из неё.'
					);
					return;
				}

				const name = await vscode.window.showInputBox({
					title: 'Новое расширение',
					prompt: 'Имя расширения',
					validateInput: (value) =>
						value.trim() === '' ? 'Имя обязательно' : undefined,
				});
				if (!name) {
					return;
				}
				const namePrefix = await vscode.window.showInputBox({
					title: 'Новое расширение',
					prompt: 'Префикс имён объектов; можно оставить пустым',
					value: '',
				});
				if (namePrefix === undefined) {
					return;
				}
				const purposeItem = await vscode.window.showQuickPick(
					[
						{ label: 'Дополнение', description: 'add-on', value: 'add-on' },
						{ label: 'Адаптация', description: 'customization', value: 'customization' },
						{ label: 'Исправление', description: 'patch', value: 'patch' },
					],
					{ title: 'Назначение расширения' }
				);
				if (!purposeItem) {
					return;
				}

				// Расширение проекта EDT живёт в каталоге cfe/ рабочей области (если он есть) или рядом с базовым проектом
				const edt = formatOfFile(configurationXml) === 'edt';
				const paths = await projectPaths(root);
				const cfeRoot = edt
					? extensionProjectDir(configurationXml, name.trim(), root, paths.extensionsContainer)
					: path.join(root, paths.extensionsContainer ?? CONVENTIONAL_PATHS.cfe, name.trim());
				if (edt && !sameOrUnder(cfeRoot, root)) {
					void vscode.window.showErrorMessage(
						'Проект расширения создаётся рядом с проектом конфигурации, а открыта папка самого проекта. Откройте рабочую область 1С:EDT с проектами.'
					);
					return;
				}
				if (fs.existsSync(cfeRoot)) {
					void vscode.window.showErrorMessage(`Каталог расширения уже есть: ${cfeRoot}`);
					return;
				}
				try {
					if (edt) {
						const mainCfg = readEdtConfigurationProperties(configurationXml);
						const edtPurpose: 'AddOn' | 'Patch' | 'Customization' =
							purposeItem.value === 'add-on'
								? 'AddOn'
								: purposeItem.value === 'patch'
									? 'Patch'
									: 'Customization';
						initEmptyEdtCfe(cfeRoot, {
							name: name.trim(),
							namePrefix: namePrefix.trim(),
							purpose: edtPurpose,
							compatibilityMode: mainCfg.compatibilityMode || 'Version8_3_24',
							languageCode: mainCfg.languageCode || 'ru',
						});
					} else {
						const runtime = await ensureMdSparrowRuntime(context);
						const version = await mdSparrowSchemaFlagFromConfigurationXml(configurationXml);
						const res = await runMdSparrowParamsMutation(
							runtime,
							{
								op: 'init-empty-cfe',
								targetCfeRoot: cfeRoot,
								schemaVersion: version,
								name: name.trim(),
								namePrefix: namePrefix.trim() === '' ? undefined : namePrefix.trim(),
								purpose: purposeItem.value,
								mainConfigurationXml: configurationXml,
							},
							{ cwd: root }
						);
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
					}
					// Иначе дерево читает прежнюю раскладку без нового каталога и кэш отвечает старым составом
					invalidateProjectLayout(root);
					await metadataTreeProvider.refresh();
					if (edt && fs.existsSync(path.join(root, '.metadata'))) {
						await registerEdtExtensionInWorkspace(cfeRoot, root, name.trim(), true);
					} else {
						notifyQuiet(`Расширение ${name.trim()} создано`);
					}
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				}
			});
		}),
		registerMetadataCommand('1c-agy-tools.metadata.registerEdtProject', async (item?: vscode.TreeItem) => {
			const selected = item instanceof MetadataSourceTreeItem ? item : getActiveMetadataSelection();
			const source = selected instanceof MetadataSourceTreeItem ? selected : undefined;
			if (!source || source.sourceKind !== 'extension') {
				void vscode.window.showInformationMessage('Выберите расширение в дереве.');
				return;
			}
			const root = currentRoot();
			const dir = sourceDirectoryOf(source);
			if (!root || !dir || !fs.existsSync(path.join(dir, '.project'))) {
				void vscode.window.showInformationMessage('Команда доступна только для проектов 1С:EDT (с файлом .project).');
				return;
			}
			if (!fs.existsSync(path.join(root, '.metadata'))) {
				void vscode.window.showInformationMessage('В корне открытой папки не найдена рабочая область 1С:EDT (.metadata).');
				return;
			}
			const name = typeof source.label === 'string' ? source.label : source.sourceId;
			await registerEdtExtensionInWorkspace(dir, root, name, false);
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.compile',
			async (item?: vscode.TreeItem) => {
				const node = getActiveMetadataSelection(item);
				// Группа внешних файлов собирает всё содержимое разом
				if (
					node instanceof MetadataSourceTreeItem &&
					(node.sourceKind === 'externalErf' || node.sourceKind === 'externalEpf')
				) {
					const root = currentRoot();
					if (!root) {
						return;
					}
					const tree = await loadProjectMetadataTree(context, root);
					const source = tree.sources.find((candidate) => candidate.kind === node.sourceKind);
					const items = source?.groups.flatMap((group) => group.items) ?? [];
					if (items.length === 0) {
						void vscode.window.showInformationMessage('В группе нет внешних файлов.');
						return;
					}
					const kind = node.sourceKind === 'externalErf' ? 'report' : 'processor';
					for (const entry of items) {
						if (!entry.relativePath) {
							continue;
						}
						await compileMetadataTarget(
							artifactCommands,
							kind,
							vscode.Uri.file(path.dirname(path.join(root, entry.relativePath)))
						);
					}
					return;
				}
				const target = metadataCompileTarget(node);
				if (!target) {
					void vscode.window.showInformationMessage(
						'Выберите конфигурацию, расширение, обработку или отчёт.'
					);
					return;
				}
				await compileMetadataTarget(artifactCommands, target.kind, target.sourceUri);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.validateDump',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(item);
				// Проект EDT проверяет сама среда: у выгрузки конфигуратора схемы, у проекта модель
				const descriptor = source?.configurationXmlAbs ?? metadataTreeProvider.configurationXml;
				if (descriptor && formatOfFile(descriptor) === 'edt') {
					// Проверяется выбранный проект: у расширения он свой
					await validateEdtProject(edtProjectDirOf(descriptor));
					return;
				}
				const roots: string[] = [];
				if (source?.metadataRootAbs) {
					roots.push(source.metadataRootAbs);
				} else {
					const cfRoot = metadataTreeProvider.resolveCfRoot();
					if (cfRoot && fs.existsSync(path.join(cfRoot, 'Configuration.xml'))) {
						roots.push(cfRoot);
					}
					roots.push(...(await listExtensionRoots()));
				}
				if (roots.length === 0) {
					void vscode.window.showInformationMessage('Не найдена выгрузка для проверки.');
					return;
				}

				try {
					const runtime = await ensureMdSparrowRuntime(context);
					let total = 0;
					for (const root of roots) {
						const res = await runMdSparrowParamsRead(runtime, {
							op: 'cf-validate-dump',
							cfRoot: root,
						});
						if (res.exitCode !== 0) {
							const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
								0,
								MD_SPARROW_CLI_ERR_PREVIEW
							);
							void vscode.window.showErrorMessage(errText);
							return;
						}
						const findings = JSON.parse(res.stdout.trim() || '[]') as CfDumpFinding[];
						dumpValidation.publish(root, findings);
						total += findings.length;
					}
					if (total === 0) {
						notifyQuiet(
							roots.length === 1
								? 'Выгрузка цела: находок нет.'
								: `Выгрузки целы: находок нет (проверено: ${roots.length}).`
						);
						return;
					}
					notifyQuiet(`Проверка выгрузки: находок ${total}, см. панель «Проблемы»`);
					await vscode.commands.executeCommand('workbench.actions.view.problems');
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				}
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCf', async () => {
			// Формат спрашивается первым: у проекта EDT свой путь создания и свой каталог
			const format = await vscode.window.showQuickPick(
				sourceFormatPicks('configuration'),
				{ title: 'Формат конфигурации' }
			);
			if (!format) {
				return;
			}
			if (format.format === 'edt') {
				await runMdSparrowMutation(async () => {
					if (await createEdtProject(context)) {
						await metadataTreeProvider.refresh();
					}
				});
				return;
			}
			await runMdSparrowMutation(async () => {
				const workspaceRoot = currentRoot();
				if (!workspaceRoot) {
					void vscode.window.showInformationMessage('Нет открытой папки проекта.');
					return;
				}
				const main = metadataTreeProvider.configurationXml;
				// Есть выгрузка - её и пересоздаём; новую кладут, куда скажут: src проекта EDT выгрузкой не является
				let cfRoot: string;
				if (main && formatOfFile(main) === 'designer' && fs.existsSync(main)) {
					cfRoot = path.dirname(main);
				} else {
					const picked = await pickProjectDirectory(
						workspaceRoot,
						CONVENTIONAL_PATHS.cf,
						'Каталог новой выгрузки',
						'Куда положить выгрузку конфигурации'
					);
					if (!picked) {
						return;
					}
					cfRoot = path.resolve(workspaceRoot, picked);
				}
				const configurationXmlPath = path.join(cfRoot, 'Configuration.xml');
				let occupied = false;
				try {
					occupied = (await fs.promises.readdir(cfRoot)).length > 0;
				} catch {
					/* каталога ещё нет */
				}
				if (occupied) {
					const answer = await vscode.window.showWarningMessage(
						`Каталог ${projectRelativePath(workspaceRoot, cfRoot)} не пуст. Всё его содержимое будет удалено. Продолжить?`,
						{ modal: true },
						'Продолжить'
					);
					if (answer !== 'Продолжить') {
						return;
					}
				}
				const schema = await pickSchemaFlagInitEmptyCf(configurationXmlPath);
				if (!schema) {
					return;
				}
				try {
					const runtime = await ensureMdSparrowRuntime(context);
					const res = await runMdSparrowParamsMutation(
						runtime,
						{ op: 'init-empty-cf', targetCfRoot: cfRoot, schemaVersion: schema },
						{ cwd: workspaceRoot }
					);
					if (res.exitCode !== 0) {
						const errText = (res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`).slice(
							0,
							MD_SPARROW_CLI_ERR_PREVIEW
						);
						void vscode.window.showErrorMessage(errText);
						return;
					}
					await metadataTreeProvider.refresh();
					notifyQuiet('Пустая конфигурация создана');
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					void vscode.window.showErrorMessage(msg.slice(0, MD_SPARROW_CLI_ERR_PREVIEW));
				}
			});
		}),
		registerMetadataCommand('1c-agy-tools.metadata.getProjectTree', async () => {
			const root = currentRoot();
			const cached = metadataTreeProvider.cachedTreeOf(root);
			if (cached) {
				return cached;
			}
			if (!root) {
				return undefined;
			}
			return loadProjectMetadataTree(context, root);
		}),
		registerMetadataCommand('1c-agy-tools.components.update', uiOnlyHandler(
			'Список компонентов выбирает человек галочками. Загрузка идёт при обычном использовании компонента.',
			async () => {
			const states = await readComponentStates(context);
			const picked = await vscode.window.showQuickPick(
				states.map((state) => ({
					label: state.spec.title,
					description: describeComponentState(state),
					state,
					picked: true,
				})),
				{
					title: 'Обновить внешние компоненты',
					canPickMany: true,
					placeHolder: 'Выбранное будет загружено заново сразу, даже если задан свой путь',
				}
			);
			if (!picked || picked.length === 0) {
				return;
			}

			const failed: string[] = [];
			const done: string[] = [];
			await vscode.window.withProgress(
				{ location: vscode.ProgressLocation.Notification, title: 'Обновление внешних компонентов' },
				async (progress) => {
					for (const item of picked) {
						progress.report({ message: item.state.spec.title });
						try {
							await item.state.spec.clear(context);
							await item.state.spec.download(context);
							const version = await item.state.spec.version(context).catch(() => undefined);
							done.push(version ? `${item.state.spec.title} ${version}` : item.state.spec.title);
						} catch (error) {
							failed.push(item.state.spec.title);
							await showComponentError(`${item.state.spec.title}: ${error instanceof Error ? error.message : String(error)}`);
						}
					}
				}
			);

			if (picked.some((item) => item.state.spec.id === 'metadataTree' || item.state.spec.id === 'jre')) {
				void metadataTreeProvider.refresh();
			}
			if (done.length > 0) {
				notifyQuiet(`Обновлены компоненты: ${done.join(', ')}`);
			}
		})),
		vscode.workspace.onDidChangeConfiguration((e) => {
			const components = [
				'1c-agy-tools.components.path.metadataJar',
				'1c-agy-tools.components.autoload.metadataJar',
				'1c-agy-tools.components.path.java',
				'1c-agy-tools.components.autoload.java',
			];
			const componentsChanged = components.some((section) => e.affectsConfiguration(section));
			const metadataChanged =
				e.affectsConfiguration('1c-agy-tools.metadata') &&
				!e.affectsConfiguration('1c-agy-tools.metadata.navigatorMode');
			if (!componentsChanged && !metadataChanged) {
				return;
			}
			// Дерево перечитывается уже процессом новой сборки
			const restarted = componentsChanged ? stopMdSparrowResidents() : Promise.resolve();
			void restarted.then(() => metadataTreeProvider.refresh());
		}),
		// Дерево показывает состав текущего проекта
		onDidChangeCurrentProject(() => {
			const refreshing = metadataTreeProvider.refreshForCurrentProject();
			metadataFilterProvider.resetForProject();
			metadataNavigatorProvider?.resetForProject();
			const viewId =
				readAgyUiThemeConfig().metadataNavigatorMode !== 'native' && metadataNavigatorProvider
					? METADATA_NAVIGATOR_VIEW_ID
					: METADATA_TREE_VIEW_ID;
			void vscode.window.withProgress({ location: { viewId } }, () => refreshing);
		}),
		onDidChangeProjectLayout(() => void metadataTreeProvider.syncWithProjectLayout()),
		// Выделение подпроекта меняет раскладку родителя без события раскладки
		onDidChangeProjects(() => void metadataTreeProvider.syncWithProjectLayout()),
	];

	return [...metadataDisposables, ...paletteSource];
}

/** Собирает файл выбранного узла. */
async function compileMetadataTarget(
	artifactCommands: ArtifactCommands,
	kind: MetadataCompileKind,
	sourceUri: vscode.Uri
): Promise<void> {
	switch (kind) {
		case 'configuration':
			await artifactCommands.buildConfiguration(sourceUri);
			return;
		case 'extension':
			await artifactCommands.buildExtension(sourceUri);
			return;
		case 'processor':
			await artifactCommands.buildProcessor(sourceUri);
			return;
		case 'report':
			await artifactCommands.buildReport(sourceUri);
			return;
		default: {
			const _exhaustive: never = kind;
			return _exhaustive;
		}
	}
}
