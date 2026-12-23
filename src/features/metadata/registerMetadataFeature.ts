import { CONVENTIONAL_PATHS, projectPaths } from '../../shared/projectPaths';
import { directoryKey, invalidateProjectLayout, readEdtProjectMetadata, resolveProjectLayout, sameOrUnder } from '../../shared/projectLayout';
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
import { createEdtProject, pickEdtPlatform, validateEdtProject } from '../edt/edtCommands';
import { detachProject, edtProjectName, ensureProjectRegistered } from '../edt/edtRunner';
import { TaskOutputChain } from '../tasks/platformTask';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { BSP_REGISTRATION_MARKER, buildBspRegistration } from './bspRegistration';
import { findBslQueryResultBlocks, isQueryStringLiteralAt } from './bslQueryWizard';
import { openBslQueryBuilderPanel } from './queryBuilderPanel';
import {
	parseMdBoilerplateKindFromCommandArgs,
} from './metadataBoilerplateNames';
import { createEdtObject, isEdtObjectKind, suggestEdtObjectName } from './edtRegisterBuilder';
import {
	childKindAddedMessage,
	childKindIsMutatable,
	childKindOfSection,
	childKindTitle,
	childSupportElementKey,
	type ChildMutationMode,
	type MutatableChildKind,
} from './metadataChildMutations';
import type { MetadataFilterViewProvider } from './metadataFilterView';
import { METADATA_NAVIGATOR_VIEW_ID, type MetadataNavigatorViewProvider } from './metadataNavigatorView';
import { MetadataSearchViewProvider } from './metadataSearchView';
import { readAgyUiThemeConfig, updateMetadataNavigatorMode } from '../../shared/agyUiTheme';
import { computeSubsystemFilter, findSubsystemByName, loadSubsystemTrees } from './metadataSubsystemFilter';
import {
	readEdtObjectPropertiesAdapted,
	readEdtRefTypesDictionary,
	writeEdtObjectPropertiesAdapted,
} from './edtObjectAdapter';
import { mdObjectKindLabel } from './edtObjectRegistry';
import {
	openConfigurationEditor,
	openExternalArtifactEditor,
	openObjectEditor,
	openSourcePropertiesEditor,
	type StudioSelectChildTarget,
} from './studioObjectEditorPanel';
import {
	readEdtConfigurationProperties,
	readEdtObjectStructure,
	type EdtChildCollectionKind,
} from './edtMdoParser';
import {
	addEdtExternalArtifact,
	addEdtMdChildNode,
	addEdtObjectForm,
	addEdtObjectTemplate,
	deleteEdtMdChildNode,
	deleteEdtMdObject,
	deleteEdtObjectForm,
	deleteEdtObjectTemplate,
	duplicateEdtMdChildNode,
	duplicateEdtMdObject,
	initEmptyEdtCfe,
	renameEdtMdChildNode,
	renameEdtMdObject,
	renameEdtObjectTemplate,
	resolveEdtTemplateDir,
	setEdtMainDataCompositionSchema,
	type EdtTemplateOwnerTarget,
} from './edtMdoMutator';
import { TEMPLATE_TYPE_SPECS, type TemplateTypeSpec } from './edtTemplateScaffold';
import {
	removeEdtSupport,
	setEdtSupportElementMode,
	setEdtSupportObjectMode,
} from './edtSupportRules';
import {
	adoptObjectToEdtExtension,
	getAvailableModulesForObjectKind,
	parseExtensionConfigurationMdo,
} from '../extensions/cfeAdoptCore';
import { EDT_PRIMITIVE_TYPES, refTypeName } from './edtObjectFieldTypes';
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
} from '../../shared/objectPaths';
import { ensureBslModuleFile } from './bslModuleFile';
import { externalArtifactTarget } from './externalArtifactTarget';
import { resolveMetadataSolutionRoot } from './metadataSolutionRoot';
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
import { edtProjectDirOf, sourceDirectoryOf } from './metadataCompileTarget';

const EDT_ONLY_MESSAGE = 'Операция поддерживается только в формате 1C:EDT (.mdo).';
const EDT_ONLY_PROPERTIES_MESSAGE = '100% 1C:EDT-first: редактирование свойств поддерживается только в формате 1C:EDT (.mdo).';

function createMetadataMutationRunner(): <T>(fn: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(fn: () => Promise<T>): Promise<T> => {
		const next = tail.then(fn, fn);
		tail = next.catch(() => undefined);
		return next;
	};
}

export interface RegisterMetadataFeatureParams {
	context: vscode.ExtensionContext;
	metadataTreeProvider: MetadataTreeDataProvider;
	metadataTreeView: vscode.TreeView<vscode.TreeItem>;
	metadataSearchProvider: MetadataSearchViewProvider;
	metadataFilterProvider: MetadataFilterViewProvider;
	metadataNavigatorProvider?: MetadataNavigatorViewProvider;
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

	const CLI_ERR_PREVIEW = 500;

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

	const runMetadataMutation = createMetadataMutationRunner();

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
	template: 'template',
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
		if (formatOfFile(owner.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		try {
			deleteEdtObjectForm(owner.resourceUri.fsPath, node.name);
			notifyQuiet(`Форма «${node.name}» удалена`);
			void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось удалить форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
			);
		}
	}

	/** Создаёт пустую управляемую форму объекта в проекте 1C:EDT. */
	async function addObjectFormFromTree(leaf: MetadataLeafTreeItem): Promise<void> {
		if (!leaf.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в проекте.');
			return;
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
		try {
			addEdtObjectForm(leaf.resourceUri.fsPath, name.trim());
			notifyQuiet(`Форма «${name.trim()}» создана`);
			void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось создать форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
			);
		}
	}

	async function openObjectPropertiesTab(node: MetadataLeafTreeItem, initialTabId?: string): Promise<void> {
		if (!node.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return;
		}
		if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(
				`100% 1C:EDT-first: редактирование свойств объекта поддерживается только в формате 1C:EDT (.mdo): ${path.basename(node.resourceUri.fsPath)}`
			);
			return;
		}
		await openObjectEditor(context, {
			mdoPath: node.resourceUri.fsPath,
			section: initialTabId,
			objectType: node.objectType,
			title: `${mdObjectKindLabel(node.objectType) ?? node.objectType}: ${node.name}`,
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

	/** Нативное чтение состава подчинённых объектов 1C:EDT. */
	async function readObjectStructure(
		objectXml: string
	): Promise<ObjectChildrenDto | undefined> {
		if (formatOfFile(objectXml) !== 'edt') {
			return undefined;
		}
		try {
			return readEdtObjectStructure(objectXml) as unknown as ObjectChildrenDto;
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

	/**
	 * Свойства внешнего отчёта или обработки: открываются в единой панели 1C-AGY Studio.
	 */
	async function openExternalArtifactPropertiesEditor(
		objectXmlPath: string,
		_objectType: 'ExternalReport' | 'ExternalDataProcessor'
	): Promise<void> {
		if (formatOfFile(objectXmlPath) !== 'edt') {
			void vscode.window.showWarningMessage(
				`100% 1C:EDT-first: редактирование свойств внешнего файла поддерживается только в формате 1C:EDT (.mdo): ${path.basename(objectXmlPath)}`
			);
			return;
		}
		await openExternalArtifactEditor(context, {
			mdoPath: objectXmlPath,
		});
	}

	async function addExternalArtifact(sourceKind: 'externalErf' | 'externalEpf'): Promise<void> {
		const workspaceRoot = currentRoot();
		if (!workspaceRoot) {
			void vscode.window.showInformationMessage('Откройте папку проекта.');
			return;
		}
		const isReport = sourceKind === 'externalErf';
		const solutionRoot = await resolveMetadataSolutionRoot(workspaceRoot);
		const paths = await projectPaths(solutionRoot);
		const rootRelative = isReport
			? paths.reportsContainer ?? CONVENTIONAL_PATHS.erf
			: paths.processorsContainer ?? CONVENTIONAL_PATHS.epf;
		const layout = await resolveProjectLayout(solutionRoot);
		const configuration = layout.configuration;
		if (configuration?.format === 'designer') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		const target = externalArtifactTarget(solutionRoot, rootRelative, 'edt', configuration);
		if (target.configurationMdo !== undefined && !fs.existsSync(target.configurationMdo)) {
			void vscode.window.showErrorMessage('Не найдена конфигурация.');
			return;
		}
		let runtimeVersion: string | undefined;
		if (target.configurationMdo === undefined) {
			const platform = await pickEdtPlatform();
			if (!platform) {
				return;
			}
			runtimeVersion = platform.platform;
		} else if (configuration?.dir) {
			try {
				const baseMeta = await readEdtProjectMetadata(configuration.dir);
				if (baseMeta?.runtimeVersion?.trim()) {
					runtimeVersion = baseMeta.runtimeVersion.trim();
				}
			} catch {
				// используем версию по умолчанию ниже
			}
		}
		try {
			await fs.promises.mkdir(target.artifactsRoot, { recursive: true });
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
			return;
		}
		let existingNames: string[] = [];
		try {
			const entries = await fs.promises.readdir(target.artifactsRoot, { withFileTypes: true });
			existingNames = entries.filter((e) => e.isDirectory()).map((e) => e.name);
		} catch {
			existingNames = [];
		}
		const existingLower = new Set(existingNames.map((n) => n.toLowerCase()));
		const prefix = isReport ? 'ВнешнийОтчет' : 'ВнешняяОбработка';
		let nextIndex = 1;
		while (existingLower.has(`${prefix}${nextIndex}`.toLowerCase())) {
			nextIndex += 1;
		}
		const defaultName = `${prefix}${nextIndex}`;
		const rawName = await vscode.window.showInputBox({
			title: isReport ? 'Новый внешний отчёт' : 'Новая внешняя обработка',
			prompt: `Имя объекта (проект 1C:EDT в ${target.artifactsRoot})`,
			value: defaultName,
			ignoreFocusOut: true,
			validateInput: (val) => {
				const trimmed = val.trim();
				if (!trimmed) {
					return 'Укажите имя объекта';
				}
				if (!/^[А-Яа-яЁёA-Za-z_][А-Яа-яЁёA-Za-z0-9_]*$/.test(trimmed)) {
					return 'Допустимы буквы, цифры и подчёркивание; имя должно начинаться с буквы или подчёркивания';
				}
				if (existingLower.has(trimmed.toLowerCase())) {
					return `Каталог или объект «${trimmed}» уже существует`;
				}
				return undefined;
			},
		});
		if (rawName === undefined) {
			return;
		}
		const candidate = rawName.trim();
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
				(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
			);
			return;
		}
		invalidateProjectLayout(workspaceRoot);
		if (directoryKey(solutionRoot) !== directoryKey(workspaceRoot)) {
			invalidateProjectLayout(solutionRoot);
		}
		await metadataTreeProvider.refresh({ forceRevalidate: true });
		notifyQuiet(
			isReport
				? `Внешний отчёт «${candidate}» добавлен.`
				: `Внешняя обработка «${candidate}» добавлена.`
		);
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
	 * Субъект правила поддержки у формы и макета: у выгрузки их описание, у
	 * проекта EDT их каталог, по которому правило находится в описании владельца.
	 */
	function childSupportSubjectPath(node: MetadataObjectNodeTreeItem): string | undefined {
		const owner = node.owner;
		if (!owner.resourceUri) {
			return undefined;
		}
		if (formatOfFile(owner.resourceUri.fsPath) !== 'edt') {
			return undefined;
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
		if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		if (source.supportEditingEnabled !== true) {
			void vscode.window.showInformationMessage(
				'Возможность изменения конфигурации не включена: включите её в 1С:EDT, либо снимите конфигурацию с поддержки.'
			);
			return;
		}
		const picked = await askSupportRule(typeof source.label === 'string' ? source.label : 'конфигурация');
		if (!picked) {
			return;
		}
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
	 * Меняет тип узла состава: список типов отмечается галочками, поэтому одним
	 * окном задаётся и простой, и составной тип.
	 *
	 * @param node - Узел состава: реквизит, измерение, ресурс
	 */
	async function editChildNodeType(node: MutatableChildNode): Promise<void> {
		const objectXml = node.owner.resourceUri?.fsPath;
		if (!objectXml) {
			return;
		}
		if (formatOfFile(objectXml) !== 'edt') {
			void vscode.window.showWarningMessage(
				'100% 1C:EDT-first: изменение типа реквизита поддерживается только в формате 1C:EDT (.mdo).'
			);
			return;
		}
		let dtoValue: Record<string, unknown>;
		try {
			dtoValue = (await readEdtObjectPropertiesAdapted(objectXml)) as unknown as Record<string, unknown>;
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось прочитать свойства объекта. ${e instanceof Error ? e.message : String(e)}`.slice(
					0,
					CLI_ERR_PREVIEW
				)
			);
			return;
		}
		const target = findNodeInDto(dtoValue, node);
		if (!target) {
			void vscode.window.showWarningMessage(`Узел «${node.name}» не найден в свойствах объекта.`);
			return;
		}
		const current = typeListOf(target.type);
		const options = typePickItems(node, current);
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
		try {
			await writeEdtObjectPropertiesAdapted(objectXml, dtoValue);
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось записать тип. ${e instanceof Error ? e.message : String(e)}`.slice(
					0,
					CLI_ERR_PREVIEW
				)
			);
			return;
		}
		notifyQuiet(`Тип «${node.name}» записан`);
		void metadataTreeProvider.refresh();
	}

	const DTO_LIST_BY_NODE_KIND: Readonly<Record<string, string>> = {
		attribute: 'attributes',
		tabularSection: 'tabularSections',
		value: 'enumValues',
		dimension: 'dimensions',
		resource: 'resources',
		form: 'forms',
		command: 'commands',
		template: 'templates',
		column: 'columns',
		accountingFlag: 'accountingFlags',
		extDimensionAccountingFlag: 'extDimensionAccountingFlags',
		addressingAttribute: 'addressingAttributes',
		operation: 'operations',
		urlTemplate: 'urlTemplates',
		channel: 'channels',
		function: 'functions',
	};

	/** Узел состава в свойствах объекта: реквизит табличной части лежит внутри своей части. */
	function findNodeInDto(
		dto: Record<string, unknown>,
		node: MutatableChildNode
	): Record<string, unknown> | undefined {
		const listName = DTO_LIST_BY_NODE_KIND[node.nodeKind];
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

	/** Кандидаты в тип: примитивы платформы и ссылочные типы конфигурации 1C:EDT. */
	function typePickItems(
		node: MutatableChildNode,
		current: readonly string[]
	): (vscode.QuickPickItem & { value: string })[] {
		const items: (vscode.QuickPickItem & { value: string })[] = EDT_PRIMITIVE_TYPES.map((option) => ({
			label: option.label,
			description: option.value,
			value: option.value,
			picked: current.includes(option.value),
		}));
		const edtSrcRoot =
			node.owner.metadataRootAbs ??
			(node.owner.configurationXmlAbs ? path.dirname(path.dirname(node.owner.configurationXmlAbs)) : undefined);
		if (!edtSrcRoot) {
			return items;
		}
		let refTypesMap: Record<string, readonly string[]>;
		try {
			refTypesMap = readEdtRefTypesDictionary(edtSrcRoot);
		} catch (e) {
			void vscode.window.showWarningMessage(
				`Не удалось прочитать ссылочные типы: ${e instanceof Error ? e.message : String(e)}`.slice(
					0,
					CLI_ERR_PREVIEW
				)
			);
			return items;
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
		mode: Exclude<ChildMutationMode, 'add'>,
		name: string,
		successMessage: string
	): Promise<void> {
		if (formatOfFile(node.owner.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		try {
			const edtKind = CHILD_KIND_TO_EDT[node.nodeKind];
			const mdoPath = node.owner.resourceUri.fsPath;
			const tabularName = node.tabularSectionName;
			if (node.nodeKind === 'template') {
				if (mode === 'rename') {
					renameEdtObjectTemplate(mdoPath, node.name, name, { ownerTarget: node.templateOwnerTarget });
				} else if (mode === 'delete') {
					deleteEdtObjectTemplate(mdoPath, node.name, { ownerTarget: node.templateOwnerTarget });
				}
			} else if (mode === 'rename') {
				renameEdtMdChildNode(mdoPath, edtKind, node.name, name, tabularName);
			} else if (mode === 'delete') {
				deleteEdtMdChildNode(mdoPath, edtKind, node.name, tabularName);
			} else {
				duplicateEdtMdChildNode(mdoPath, edtKind, node.name, name, tabularName);
			}
			notifyQuiet(successMessage);
			await metadataTreeProvider.refresh();
		} catch (e) {
			void vscode.window.showErrorMessage(
				(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
			);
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
					void vscode.window.showErrorMessage(message.slice(0, CLI_ERR_PREVIEW));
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
				void vscode.window.showErrorMessage(message.slice(0, CLI_ERR_PREVIEW));
			}
		}),
		registerMetadataCommand('1c-agy-tools.metadata.refresh', () => {
			void metadataTreeProvider.refresh({ forceRevalidate: true });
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
		registerMetadataCommand('1c-agy-tools.metadata.filters.reset', () => {
			metadataFilterProvider.clear();
		}),
		registerMetadataCommand('1c-agy-tools.metadata.filters.collapseAll', () => {
			metadataFilterProvider.collapseAll();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.addObject',
			async (...commandArgs: unknown[]) => {
				const sourceKind = parseExternalArtifactSourceKindFromArgs(commandArgs);
				if (sourceKind) {
					await runMetadataMutation(async () => {
						await addExternalArtifact(sourceKind);
					});
					return;
				}
				await runMetadataMutation(async () => {
					const kind = parseMdBoilerplateKindFromCommandArgs(commandArgs);
					if (!kind) {
						void vscode.window.showInformationMessage('Выберите группу метаданных для добавления.');
						return;
					}
					const paths = resolveCfPathsFromMetadataTree(commandArgs);
					if (!paths) {
						void vscode.window.showInformationMessage('Нет открытой папки проекта 1C:EDT.');
						return;
					}
					const { cfgPath } = paths;
					try {
						await fs.promises.access(cfgPath);
					} catch {
						void vscode.window.showInformationMessage('Не найден файл описания конфигурации (Configuration.mdo).');
						return;
					}
					if (!cfgPath.toLowerCase().endsWith('.mdo')) {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					if (!isEdtObjectKind(kind)) {
						void vscode.window.showInformationMessage(
							`Добавление типа «${kind}» в формате 1C:EDT пока не поддерживается.`
						);
						return;
					}
					let templateType: string | undefined;
					let templateSpec: TemplateTypeSpec | undefined;
					let sourceFilePath: string | undefined;
					if (kind === 'COMMON_TEMPLATE') {
						const picked = await vscode.window.showQuickPick(
							TEMPLATE_TYPE_SPECS.map((s) => ({
								label: s.labelRu,
								description: s.xmlValue,
								spec: s,
							})),
							{ title: 'Тип общего макета', placeHolder: 'Выберите тип макета' }
						);
						if (!picked) {
							return;
						}
						templateSpec = picked.spec;
						templateType = picked.spec.xmlValue;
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
					if (templateSpec?.supportsSourceFile) {
						const srcChoice = await vscode.window.showQuickPick(
							[
								{ label: 'Создать пустой макет', value: 'empty' as const },
								{ label: 'Выбрать файл с диска...', value: 'file' as const },
							],
							{ title: 'Источник содержимого макета', placeHolder: 'Выберите способ создания макета' }
						);
						if (!srcChoice) {
							return;
						}
						if (srcChoice.value === 'file') {
							const pickedFiles = await vscode.window.showOpenDialog({
								canSelectMany: false,
								openLabel: 'Выбрать файл макета',
							});
							sourceFilePath = pickedFiles?.[0]?.fsPath;
						}
					}
					try {
						const createdMdo = await createEdtObject(cfgPath, kind, entered.trim(), {
							templateType,
							sourceFilePath,
						});
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект метаданных «${entered.trim()}» добавлен`);
						if (templateSpec && !templateSpec.binary) {
							const content = await findTemplateContent(createdMdo);
							if (content) {
								const contentKind = await classifyTemplateContent(content);
								const cwd = path.dirname(path.dirname(cfgPath));
								if (contentKind === 'dcs') {
									await openDcsEditorPanel(context, {
										templateXmlFsPath: content,
										title: entered.trim(),
										cwd,
										edtSrcRoot: cwd,
									});
								} else if (contentKind === 'spreadsheet') {
									await openSpreadsheetPanel(context, {
										templateXmlFsPath: content,
										title: entered.trim(),
										cwd,
									});
								} else if (contentKind === 'text') {
									await openTextFile(content);
								}
							}
						}
					} catch (e) {
						const msg = e instanceof Error ? e.message : String(e);
						void vscode.window.showErrorMessage(msg);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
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
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Переименование для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
					try {
						renameEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект переименован: ${node.name} -> ${nextName.trim()}`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
						const answer = await vscode.window.showWarningMessage(
							`Удалить внешний файл «${node.name}»?`,
							{ modal: true },
							'Удалить'
						);
						if (answer !== 'Удалить') {
							return;
						}
						const workspaceRoot = currentRoot();
						try {
							await deleteEdtExternalArtifact(node.resourceUri.fsPath);
							if (workspaceRoot) {
								invalidateProjectLayout(workspaceRoot);
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(`Внешний файл «${node.name}» удалён`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showWarningMessage('Удаление для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
					try {
						deleteEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name);
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект «${node.name}» удалён`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.duplicateObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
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
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = metadataObjectTypeToXmlTag[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Дублирование для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
					try {
						duplicateEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
						await metadataTreeProvider.refresh();
						notifyQuiet(`Создана копия «${nextName.trim()}»`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.addChildNode',
			async (item?: MetadataObjectNodeTreeItem | MetadataObjectSectionTreeItem) => {
				await runMetadataMutation(async () => {
					const selected = getActiveMetadataSelection(item);
					// Добавляют внутрь раздела; табличная часть - тоже раздел, для своих реквизитов
					let leaf: MetadataLeafTreeItem | undefined;
					let kind: MutatableChildKind | undefined;
					let tabularSection: string | undefined;
					let templateOwnerTarget: EdtTemplateOwnerTarget | undefined;
					if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'tabularSection') {
						leaf = selected.owner;
						kind = 'tabularAttribute';
						tabularSection = selected.name;
					} else if (
						selected instanceof MetadataObjectNodeTreeItem &&
						(selected.nodeKind === 'table' || selected.nodeKind === 'cube' || selected.nodeKind === 'dimensionTable')
					) {
						leaf = selected.owner;
						kind = 'template';
						templateOwnerTarget =
							selected.templateOwnerTarget ??
							(selected.nodeKind === 'table'
								? { kind: 'table', tableName: selected.name }
								: selected.nodeKind === 'cube'
									? { kind: 'cube', cubeName: selected.name }
									: undefined);
					} else if (selected instanceof MetadataObjectSectionTreeItem) {
						leaf = selected.owner;
						templateOwnerTarget = selected.templateOwnerTarget;
						if (selected.sectionKind === 'forms') {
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
						void vscode.window.showInformationMessage('У объекта нет файла в проекте.');
						return;
					}
					if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					if (refuseLockedBySupport(leaf.support)) {
						return;
					}
					if (kind === 'template') {
						const pickedType = await vscode.window.showQuickPick(
							TEMPLATE_TYPE_SPECS.map((s) => ({
								label: s.labelRu,
								description: s.xmlValue,
								spec: s,
							})),
							{ title: 'Тип макета', placeHolder: 'Выберите тип макета' }
						);
						if (!pickedType) {
							return;
						}
						const tplNameRaw = await vscode.window.showInputBox({
							title: childKindTitle('template'),
							placeHolder: 'Имя',
							validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
						});
						const tplName = tplNameRaw?.trim();
						if (!tplName) {
							return;
						}
						let sourceFilePath: string | undefined;
						if (pickedType.spec.supportsSourceFile) {
							const srcChoice = await vscode.window.showQuickPick(
								[
									{ label: 'Создать пустой макет', value: 'empty' as const },
									{ label: 'Выбрать файл с диска...', value: 'file' as const },
								],
								{ title: 'Источник содержимого макета', placeHolder: 'Выберите способ создания макета' }
							);
							if (!srcChoice) {
								return;
							}
							if (srcChoice.value === 'file') {
								const pickedFiles = await vscode.window.showOpenDialog({
									canSelectMany: false,
									openLabel: 'Выбрать файл макета',
								});
								sourceFilePath = pickedFiles?.[0]?.fsPath;
							}
						}
						try {
							const mdoPath = leaf.resourceUri.fsPath;
							addEdtObjectTemplate(mdoPath, tplName, {
								templateType: pickedType.spec.xmlValue,
								sourceFilePath,
								ownerTarget: templateOwnerTarget,
							});
							if (
								pickedType.spec.xmlValue === 'DataCompositionSchema' &&
								(!templateOwnerTarget || templateOwnerTarget.kind === 'object') &&
								(leaf.objectType === 'Report' || leaf.objectType === 'ExternalReport')
							) {
								const setMainChoice = await vscode.window.showQuickPick(
									[
										{ label: 'Назначить основной СКД', value: true },
										{ label: 'Оставить без назначения', value: false },
									],
									{ title: 'Основная схема компоновки данных', placeHolder: `Назначить «${tplName}» основной СКД отчёта?` }
								);
								if (setMainChoice?.value) {
									setEdtMainDataCompositionSchema(mdoPath, tplName);
								}
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(childKindAddedMessage('template', tplName));
							if (!pickedType.spec.binary) {
								const relTplDir =
									templateOwnerTarget && templateOwnerTarget.kind !== 'object'
										? path.relative(
											path.dirname(mdoPath),
											resolveEdtTemplateDir(mdoPath, tplName, templateOwnerTarget)
										)
										: undefined;
								const content = await findTemplateContent(mdoPath, tplName, relTplDir);
								if (content) {
									const contentKind = await classifyTemplateContent(content);
									const cwd = leaf.metadataRootAbs ?? path.dirname(mdoPath);
									const title = `${leaf.name}.${tplName}`;
									if (contentKind === 'dcs') {
										await openDcsEditorPanel(context, {
											templateXmlFsPath: content,
											title,
											cwd,
											edtSrcRoot: leaf.metadataRootAbs,
										});
									} else if (contentKind === 'spreadsheet') {
										await openSpreadsheetPanel(context, {
											templateXmlFsPath: content,
											title,
											cwd,
										});
									} else if (contentKind === 'text') {
										await openTextFile(content);
									}
								}
							}
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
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
					try {
						addEdtMdChildNode(leaf.resourceUri.fsPath, CHILD_KIND_TO_EDT[kind], name.trim(), {
							tabularName: tabularSection,
						});
						await metadataTreeProvider.refresh();
						notifyQuiet(childKindAddedMessage(kind, name.trim()));
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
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
					await runChildNodeMutation(node, 'rename', newName.trim(), `Переименовано: ${node.name} -> ${newName.trim()}`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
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
					await runChildNodeMutation(node, 'delete', node.name, `Удалено: «${node.name}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.setChildNodeType',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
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
				await runMetadataMutation(async () => {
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
					await runChildNodeMutation(node, 'duplicate', newName.trim(), `Создана копия «${newName.trim()}»`);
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
				const structure = await readObjectStructure(objectFile);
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
			async (item?: vscode.TreeItem | vscode.Uri) => {
				if (item instanceof vscode.Uri) {
					await openSourcePropertiesEditor(context, { fsPath: item.fsPath });
					return;
				}
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataObjectNodeTreeItem) {
					const ownerUri = selected.owner.resourceUri;
					if (!ownerUri || formatOfFile(ownerUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_PROPERTIES_MESSAGE);
						return;
					}
					const collectionByNodeKind: Readonly<Record<string, string>> = {
						attribute: 'attributes',
						tabularSection: 'tabularSections',
						tabularAttribute: 'tabularSections',
						command: 'commands',
						dimension: 'dimensions',
						resource: 'resources',
						value: 'enumValues',
						column: 'columns',
						accountingFlag: 'accountingFlags',
						extDimensionAccountingFlag: 'extDimensionAccountingFlags',
						recalculation: 'recalculations',
						addressingAttribute: 'addressingAttributes',
						form: 'forms',
						template: 'templates',
						operation: 'operations',
						urlTemplate: 'urlTemplates',
						httpMethod: 'urlTemplates',
						channel: 'channels',
						table: 'tables',
						cube: 'cubes',
						function: 'functions',
					};
					let selectChild: StudioSelectChildTarget = selected.name;
					let focusPath: string | undefined;
					if (selected.nodeKind === 'tabularAttribute') {
						selectChild = {
							collectionKey: 'tabularSections',
							name: selected.tabularSectionName ?? selected.name,
						};
						focusPath = selected.name;
					} else if (selected.nodeKind === 'httpMethod') {
						const parts = selected.key.split('|');
						const urlTemplateName = parts.length >= 5 ? parts[parts.length - 4] : selected.name;
						selectChild = {
							collectionKey: 'urlTemplates',
							name: urlTemplateName,
						};
						focusPath = selected.name;
					} else {
						const collectionKey = collectionByNodeKind[selected.nodeKind];
						selectChild = collectionKey ? { collectionKey, name: selected.name } : selected.name;
					}
					if (
						selected.owner.objectType === 'ExternalReport' ||
						selected.owner.objectType === 'ExternalDataProcessor'
					) {
						await openExternalArtifactEditor(context, {
							mdoPath: ownerUri.fsPath,
							selectChild,
							...(focusPath ? { focusPath } : {}),
						});
					} else {
						await openObjectEditor(context, {
							mdoPath: ownerUri.fsPath,
							selectChild,
							...(focusPath ? { focusPath } : {}),
						});
					}
					return;
				}
				const source = resolveSelectedMetadataSource(
					item instanceof MetadataSourceTreeItem ? item : undefined
				);
				if (source?.configurationXmlAbs && source.metadataRootAbs) {
					if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(
							'100% 1C:EDT-first: редактирование свойств конфигурации поддерживается только в формате 1C:EDT (Configuration.mdo).'
						);
						return;
					}
					await openConfigurationEditor(context, {
						configMdoPath: source.configurationXmlAbs,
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
				await runMetadataMutation(async () => {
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
					const extensionConfiguration = path.join(tree.projectRoot || root, picked.configurationXmlRelativePath);
					if (formatOfFile(node.resourceUri.fsPath) !== 'edt' || formatOfFile(extensionConfiguration) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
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
				let relTplDir: string | undefined;
				let title = '';
				let cwd: string | undefined;
				if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'template' && selected.owner.resourceUri) {
					objectFile = selected.owner.resourceUri.fsPath;
					templateName = selected.name;
					if (selected.templateOwnerTarget && selected.templateOwnerTarget.kind !== 'object') {
						relTplDir = path.relative(
							path.dirname(objectFile),
							resolveEdtTemplateDir(objectFile, selected.name, selected.templateOwnerTarget)
						);
					}
					title = `${selected.owner.name}.${selected.name}`;
					cwd = selected.owner.metadataRootAbs ?? path.dirname(objectFile);
				} else if (
					selected instanceof MetadataLeafTreeItem
					&& selected.objectType === 'CommonTemplate'
					&& selected.resourceUri
				) {
					objectFile = selected.resourceUri.fsPath;
					title = selected.name;
					cwd = selected.metadataRootAbs ?? path.dirname(objectFile);
				}
				if (!objectFile || !cwd) {
					void vscode.window.showInformationMessage('Выберите макет в дереве.');
					return;
				}
				const content = await findTemplateContent(objectFile, templateName, relTplDir);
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
				await openSpreadsheetPanel(context, {
					templateXmlFsPath: content,
					title,
					cwd,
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
					const relTplDir =
						selected.templateOwnerTarget && selected.templateOwnerTarget.kind !== 'object'
							? path.relative(
								path.dirname(objectFile),
								resolveEdtTemplateDir(objectFile, selected.name, selected.templateOwnerTarget)
							)
							: undefined;
					candidatePath =
						(await findTemplateContent(objectFile, selected.name, relTplDir))
						?? templateContentFileOf(objectFile, relTplDir ?? selected.name);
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
				await runMetadataMutation(async () => {
					const source = item instanceof MetadataSourceTreeItem ? item : undefined;
					if (!source?.configurationXmlAbs) {
						void vscode.window.showInformationMessage('Выберите конфигурацию в дереве.');
						return;
					}
					if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
					try {
						await removeEdtSupport(source.configurationXmlAbs, source.supportGeneration);
						notifyQuiet('Конфигурация снята с поддержки');
						void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
					} catch (e) {
						void vscode.window.showErrorMessage(
							`Не удалось снять с поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.supportSetObjectMode',
			async (item?: vscode.TreeItem) => {
				await runMetadataMutation(async () => {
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
					if (formatOfFile(node.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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
							'Возможность изменения конфигурации не включена: включите её в 1С:EDT, либо снимите конфигурацию с поддержки.'
						);
						return;
					}
					const picked = await askSupportRule(subjectName);
					if (!picked) {
						return;
					}
					// У формы, макета и элемента подчинённых нет: область к ним не применяется
					const includeChildren = picked.children && !childDescriptor && !elementKey;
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
				void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
				return;
			}
			invalidateProjectLayout(root);
			await metadataTreeProvider.refresh();
			notifyQuiet(`Расширение «${name}» удалено`);
		}),
		registerMetadataCommand('1c-agy-tools.metadata.addExternalReport', () => {
			void runMetadataMutation(() => addExternalArtifact('externalErf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.addExternalProcessor', () => {
			void runMetadataMutation(() => addExternalArtifact('externalEpf'));
		}),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCfe', async () => {
			await runMetadataMutation(async () => {
				const root = currentRoot();
				if (!root) {
					void vscode.window.showInformationMessage('Нет открытой папки проекта.');
					return;
				}
				const configurationXml = metadataTreeProvider.configurationXml;
				if (!configurationXml || !fs.existsSync(configurationXml)) {
					void vscode.window.showInformationMessage(
						'Не найдена конфигурация 1C:EDT (Configuration.mdo): режимы совместимости расширения берутся из неё.'
					);
					return;
				}
				if (formatOfFile(configurationXml) !== 'edt') {
					void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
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

				const paths = await projectPaths(root);
				const cfeRoot = extensionProjectDir(configurationXml, name.trim(), root, paths.extensionsContainer);
				if (!sameOrUnder(cfeRoot, root)) {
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
					invalidateProjectLayout(root);
					await metadataTreeProvider.refresh();
					if (fs.existsSync(path.join(root, '.metadata'))) {
						await registerEdtExtensionInWorkspace(cfeRoot, root, name.trim(), true);
					} else {
						notifyQuiet(`Расширение ${name.trim()} создано`);
					}
				} catch (e) {
					const msg = e instanceof Error ? e.message : String(e);
					void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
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
			'1c-agy-tools.metadata.validateDump',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(item);
				const descriptor = source?.configurationXmlAbs ?? metadataTreeProvider.configurationXml;
				if (!descriptor || formatOfFile(descriptor) !== 'edt') {
					void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
					return;
				}
				await validateEdtProject(edtProjectDirOf(descriptor));
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.initEmptyCf', async () => {
			await runMetadataMutation(async () => {
				if (await createEdtProject(context)) {
					await metadataTreeProvider.refresh();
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

			if (done.length > 0) {
				notifyQuiet(`Обновлены компоненты: ${done.join(', ')}`);
			}
		})),
		vscode.workspace.onDidChangeConfiguration((e) => {
			const metadataChanged =
				e.affectsConfiguration('1c-agy-tools.metadata') &&
				!e.affectsConfiguration('1c-agy-tools.metadata.navigatorMode');
			if (!metadataChanged) {
				return;
			}
			void metadataTreeProvider.refresh();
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

	return metadataDisposables;
}
