/**
 * Дерево панели «1С: Служебные файлы».
 *
 * Щелчок по отсутствующей строке только создаёт файл. Щелчок по окружению
 * выбирает активное `.env`-окружение, по `.agt/infobase-links.json`, хукам и
 * пайплайнам открывает профильный редактор, по остальным строкам — текстовый файл.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { currentRoot, onDidChangeCurrentProject, projectByRoot } from '../../shared/workspaceProjects';
import { projectStructureDirectories } from '../../shared/projectStructure';
import { PROJECT_STATE_DIR } from '../../shared/projectStateDir';
import { SERVICE_FILES_EXPANDED_GROUPS_STATE, projectMemento } from '../../shared/projectState';
import { parseEnvironmentFileName, BASE_DOTENV_FILE } from '../../shared/environments';
import { getServiceFileSpec, SERVICE_FILES, serviceFileLabel } from './registry';
import { canRecreateServiceFile } from './recreate';
import { readPipelines } from '../../shared/pipelines/pipelineFile';
import { PIPELINE_TEMPLATE_ID_PREFIX } from '../../shared/pipelines/pipelineTemplates';
import {
	pathIsNotable,
	classifyServiceFile,
	environmentFileRows,
	LOCAL_DOTENV_FILE,
	rowsOf,
	sortServiceRows,
	variantPath,
	scanServiceFiles,
	type DiscoveredServiceFile,
	type ServiceFileKind,
	type ServiceFileRow,
} from './catalog';

export type ServiceGroupId = 'launch' | 'environment' | 'repo' | 'automation' | 'vanessa' | 'yaxunit' | 'syntax';

/** Группа или файл в дереве. */
class ServiceNode extends vscode.TreeItem {
	readonly group: ServiceGroupId | undefined;
	readonly row: ServiceFileRow | undefined;
	/** Строка «agt: типовые пайплайны». */
	pipelineTemplates = false;

	constructor(
		label: string,
		group: ServiceGroupId | undefined,
		row: ServiceFileRow | undefined,
		collapsible: vscode.TreeItemCollapsibleState
	) {
		super(label, collapsible);
		this.group = group;
		this.row = row;
	}
}

const GROUPS: { id: ServiceGroupId; label: string; icon: string }[] = [
	{ id: 'launch', label: 'Запуск и ИБ', icon: 'rocket' },
	{ id: 'environment', label: 'Окружение', icon: 'variable-group' },
	{ id: 'repo', label: 'Репозиторий и проект', icon: 'source-control' },
	{ id: 'automation', label: 'Автоматизация', icon: 'run-all' },
	{ id: 'vanessa', label: 'Vanessa Automation', icon: 'beaker' },
	{ id: 'yaxunit', label: 'YAxUnit', icon: 'beaker' },
	{ id: 'syntax', label: 'Синтаксический контроль', icon: 'beaker' },
];

/**
 * Дерево служебных файлов текущего проекта.
 */
export class ServiceFilesTreeProvider implements vscode.TreeDataProvider<ServiceNode>, vscode.Disposable {
	private readonly onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChange.event;
	private readonly disposables: vscode.Disposable[] = [];
	private watcher: vscode.Disposable | undefined;
	private watchTimer: ReturnType<typeof setTimeout> | undefined;
	private discovered: DiscoveredServiceFile[] = [];
	private missingStructure: readonly string[] = [];
	private rootNodes: ServiceNode[] | undefined;
	private readonly files = new Map<string, ServiceNode>();
	private readonly groupChildren = new Map<string, ServiceNode[]>();

	constructor(private readonly runtime: ProjectRuntimeContext = ProjectRuntimeContext.getInstance()) {
		this.disposables.push(
			this.runtime.onDidChangeActiveEnvironment(() => this.refresh()),
			this.runtime.onDidChangeRuntimeState(() => this.refresh()),
			onDidChangeCurrentProject(() => {
				this.watch(currentRoot());
				this.refresh();
			}),
			vscode.workspace.onDidCreateFiles((event) => {
				if (event.files.some((uri) => this.affectsTree(uri))) {
					this.scheduleRefresh();
				}
			}),
			vscode.workspace.onDidDeleteFiles((event) => {
				if (event.files.some((uri) => this.affectsTree(uri))) {
					this.scheduleRefresh();
				}
			}),
			vscode.workspace.onDidRenameFiles((event) => {
				if (event.files.some((entry) => this.affectsTree(entry.oldUri) || this.affectsTree(entry.newUri))) {
					this.scheduleRefresh();
				}
			}),
			new vscode.Disposable(() => this.watcher?.dispose())
		);
		this.watch(currentRoot());
	}

	refresh(): void {
		this.rootNodes = undefined;
		this.files.clear();
		this.groupChildren.clear();
		this.onDidChange.fire();
	}

	getParent(element: ServiceNode): ServiceNode | undefined {
		if (!element.row || !element.group) {
			return undefined;
		}
		return this.rootNodes?.find((node) => node.group === element.group && !node.row);
	}

	/** Строка дерева для открытого файла. Дерево при этом заполняется. */
	async nodeFor(relPath: string): Promise<ServiceNode | undefined> {
		const roots = await this.getChildren();
		const known = this.files.get(relPath);
		if (known) {
			return known;
		}
		const parent = roots.find((node) => node.group === parentGroupOf(relPath) && !node.row);
		if (!parent) {
			return undefined;
		}
		await this.getChildren(parent);
		return this.files.get(relPath);
	}

	/** Запоминает раскрытие группы в состоянии текущего проекта. */
	rememberExpanded(element: unknown, expanded: boolean): Thenable<void> {
		if (!(element instanceof ServiceNode) || element.row || !element.group) {
			return Promise.resolve();
		}
		const root = currentRoot();
		const current = expandedGroups(root);
		if (expanded) {
			current.add(element.group);
		} else {
			current.delete(element.group);
		}
		return projectMemento(root).update(SERVICE_FILES_EXPANDED_GROUPS_STATE, [...current]);
	}

	dispose(): void {
		if (this.watchTimer !== undefined) {
			clearTimeout(this.watchTimer);
		}
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
	}

	getTreeItem(element: ServiceNode): vscode.TreeItem {
		return element;
	}

	async getChildren(element?: ServiceNode): Promise<ServiceNode[]> {
		const root = currentRoot();
		if (!root) {
			void vscode.commands.executeCommand('setContext', BASE_SET_READY, false);
			return [];
		}
		if (!element) {
			if (this.rootNodes) {
				return this.rootNodes;
			}
			await this.load(root);
			this.files.clear();
			this.rootNodes = this.roots();
			return this.rootNodes;
		}
		if (element.row) {
			return [];
		}
		const group = element.group;
		if (!group) {
			return [];
		}
		const cached = this.groupChildren.get(group);
		if (cached) {
			return cached;
		}
		const children = await this.groupNodes(group, root);
		this.groupChildren.set(group, children);
		return children;
	}

	private async groupNodes(group: ServiceGroupId, root: string): Promise<ServiceNode[]> {
		if (group === 'launch') {
			return [
				...this.fileNodes('infobaseLinks', 'launch'),
				...this.fileNodes('vscodeLaunch', 'launch'),
			];
		}
		if (group === 'repo') {
			const structure = new ServiceNode('Структура проекта', undefined, undefined, vscode.TreeItemCollapsibleState.None);
			structure.iconPath = new vscode.ThemeIcon(this.missingStructure.length === 0 ? 'check' : 'add');
			structure.tooltip = this.missingStructure.length === 0 ? undefined : `Нет каталогов: ${this.missingStructure.join(', ')}`;
			structure.command = { command: '1c-agy-tools.dependencies.initializeProjectStructure', title: 'Структура проекта' };
			return [
				...this.fileNodes('gitignore', 'repo'),
				...this.fileNodes('gitattributes', 'repo'),
				...this.fileNodes('edtProject', 'repo'),
				...this.fileNodes('defaultVrd', 'repo'),
				structure,
			];
		}
		if (group === 'automation') {
			const installed = (await readPipelines(root)).some((pipeline) => pipeline.id.startsWith(PIPELINE_TEMPLATE_ID_PREFIX));
			const templates = new ServiceNode('agt: типовые пайплайны', undefined, undefined, vscode.TreeItemCollapsibleState.None);
			templates.pipelineTemplates = true;
			templates.contextValue = installed ? 'serviceFileRecreatable' : undefined;
			templates.iconPath = new vscode.ThemeIcon(installed ? 'check' : 'add');
			templates.tooltip = installed ? 'Открыть редактор' : 'Добавить типовые пайплайны';
			templates.command = installed
				? { command: '1c-agy-tools.pipelines.openEditor', title: 'Пайплайны' }
				: { command: '1c-agy-tools.pipelines.addTemplates', title: 'Типовые пайплайны' };
			return [...this.fileNodes('hooks', 'automation'), ...this.fileNodes('pipelines', 'automation'), templates];
		}
		if (group === 'environment' || variantPath(group, 'ci')) {
			return [...this.fileNodes(group, group), addNode(group)];
		}
		return this.fileNodes(group, group);
	}

	private roots(): ServiceNode[] {
		const open = expandedGroups(currentRoot());
		return GROUPS.map((group) => {
			const node = new ServiceNode(
				group.label,
				group.id,
				undefined,
				open.has(group.id)
					? vscode.TreeItemCollapsibleState.Expanded
					: vscode.TreeItemCollapsibleState.Collapsed
			);
			node.iconPath = new vscode.ThemeIcon(group.icon);
			return node;
		});
	}

	private fileNodes(kind: ServiceFileKind, parent: ServiceGroupId): ServiceNode[] {
		const rows = kind === 'environment'
			? environmentFileRows(this.discovered)
			: rowsOf(kind, this.discovered);
		return sortServiceRows(rows).map((row) => this.fileNode(row, parent));
	}

	private fileNode(row: ServiceFileRow, parent: ServiceGroupId): ServiceNode {
		const node = new ServiceNode(fileLabel(row), parent, row, vscode.TreeItemCollapsibleState.None);
		this.files.set(row.relPath, node);
		const marks = marksOf(row, selectionOf(this.runtime), this.runtime.launchSummary().infobaseName);
		node.description = [marks, pathIsNotable(row.kind, row.relPath) ? row.relPath : ''].filter((part) => part.length > 0).join(' · ');
		node.iconPath = new vscode.ThemeIcon(row.exists ? 'check' : 'add');
		node.tooltip = row.relPath;
		node.contextValue = rowContext(row);
		node.command = rowClickCommand(row);
		return node;
	}

	private async load(root: string): Promise<void> {
		this.discovered = await scanServiceFiles(root);
		this.missingStructure = await missingDirectories(root, projectStructureDirectories(projectByRoot(root)?.kind));
		void vscode.commands.executeCommand('setContext', BASE_SET_READY, await baseSetReady(root));
	}

	private affectsTree(uri: vscode.Uri): boolean {
		const root = currentRoot();
		if (!root || uri.scheme !== 'file') {
			return false;
		}
		const rel = path.relative(root, uri.fsPath).replace(/\\/g, '/');
		return (
			rel === PROJECT_STATE_DIR ||
			rel.startsWith(`${PROJECT_STATE_DIR}/`) ||
			rel === '.vscode/launch.json' ||
			STRUCTURE_DIRECTORIES.has(rel) ||
			classifyServiceFile(rel) !== undefined
		);
	}

	private watch(root: string | undefined): void {
		this.watcher?.dispose();
		this.watcher = undefined;
		if (!root) {
			return;
		}
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(
			root,
			`{**/VAParams*.json,**/yaxunit*.json,**/vanessaConf.json,**/syntax-check*.txt,**/.env*,.vscode/launch.json,DT-INF/PROJECT.PMF,**/DT-INF/PROJECT.PMF,.project,**/.project,default.vrd,.gitignore,.gitattributes,${PROJECT_STATE_DIR},**/${PROJECT_STATE_DIR}/**,${[...STRUCTURE_DIRECTORIES].join(',')}}`
		));
		const refresh = (): void => this.scheduleRefresh();
		this.watcher = vscode.Disposable.from(
			watcher,
			watcher.onDidCreate(refresh),
			watcher.onDidChange(refresh),
			watcher.onDidDelete(refresh)
		);
	}

	/** Появление, правка и удаление файла сами обновляют отметки в дереве. */
	private scheduleRefresh(): void {
		if (this.watchTimer !== undefined) {
			clearTimeout(this.watchTimer);
		}
		this.watchTimer = setTimeout(() => {
			this.watchTimer = undefined;
			this.refresh();
		}, 200);
	}
}

const BASE_SET_READY = '1c-agy-tools.serviceFiles.baseSetReady';

/** Каталоги шаблона структуры проекта. */
const STRUCTURE_DIRECTORIES = new Set([...projectStructureDirectories('designer'), ...projectStructureDirectories('edt')]);

async function missingDirectories(root: string, dirs: readonly string[]): Promise<string[]> {
	const present = await Promise.all(dirs.map((dir) => fs.promises.stat(path.join(root, dir)).then((stat) => stat.isDirectory(), () => false)));
	return dirs.filter((_, index) => !present[index]);
}

/** Раскрытые группы проекта. Пока человек ничего не раскрывал, групп в списке нет. */
function expandedGroups(root: string | undefined): Set<string> {
	const saved = projectMemento(root).get<unknown>(SERVICE_FILES_EXPANDED_GROUPS_STATE);
	if (!Array.isArray(saved)) {
		return new Set();
	}
	return new Set(saved.filter((id): id is string => typeof id === 'string'));
}

async function baseSetReady(root: string): Promise<boolean> {
	const recommended = SERVICE_FILES.filter((spec) => spec.recommended);
	const checks = await Promise.all(
		recommended.map((spec) => fs.promises.access(path.join(root, spec.relPath)).then(() => true, () => false))
	);
	return checks.every(Boolean);
}

function parentGroupOf(relPath: string): ServiceGroupId | undefined {
	const kind = classifyServiceFile(relPath);
	if (!kind) {
		return undefined;
	}
	if (kind === 'infobaseLinks' || kind === 'vscodeLaunch') {
		return 'launch';
	}
	if (kind === 'gitignore' || kind === 'gitattributes' || kind === 'edtProject' || kind === 'defaultVrd') {
		return 'repo';
	}
	if (kind === 'hooks' || kind === 'pipelines') {
		return 'automation';
	}
	return kind;
}

function addNode(kind: ServiceGroupId): ServiceNode {
	const node = new ServiceNode(addLabel(kind), undefined, undefined, vscode.TreeItemCollapsibleState.None);
	node.iconPath = new vscode.ThemeIcon('add');
	node.command = addCommand(kind);
	return node;
}

function addLabel(kind: ServiceGroupId): string {
	return kind === 'environment' ? 'Создать окружение…' : 'Другое имя…';
}

function addCommand(kind: ServiceGroupId): vscode.Command {
	switch (kind) {
		case 'environment':
			return { command: '1c-agy-tools.env.createEnvironment', title: 'Создать окружение' };
		case 'vanessa':
			return { command: '1c-agy-tools.serviceFiles.addVanessa', title: addLabel(kind) };
		case 'yaxunit':
			return { command: '1c-agy-tools.serviceFiles.addYaxunit', title: addLabel(kind) };
		default:
			return { command: '1c-agy-tools.serviceFiles.addVariant', title: addLabel(kind) };
	}
}

function fileLabel(row: ServiceFileRow): string {
	const name = row.relPath.split('/').pop() ?? row.relPath;
	if (row.kind === 'environment') {
		if (name === BASE_DOTENV_FILE) {
			return getServiceFileSpec('environment')?.label ?? 'Осн. настройка окружения';
		}
		if (name === LOCAL_DOTENV_FILE) {
			return 'Локально';
		}
		return parseEnvironmentFileName(name) ?? name;
	}
	return serviceFileLabel(name);
}

/** Выбранные параметры окружения. */
export interface ServiceSelection {
	environmentFile: string;
}

function selectionOf(runtime: ProjectRuntimeContext): ServiceSelection {
	const id = runtime.activeEnvironment().id;
	return {
		environmentFile: id ? `.env.${id}` : BASE_DOTENV_FILE,
	};
}

/** Выбор окружения; undefined, если выбирать в строке нечего. */
function selectCommand(row: ServiceFileRow): vscode.Command | undefined {
	if (!row.exists) {
		return undefined;
	}
	if (row.kind === 'environment' && row.relPath !== LOCAL_DOTENV_FILE) {
		const id = row.relPath === BASE_DOTENV_FILE ? '' : parseEnvironmentFileName(path.posix.basename(row.relPath));
		return id === undefined ? undefined : { command: '1c-agy-tools.env.selectEnvironment', title: 'Выбрать', arguments: [id] };
	}
	return undefined;
}

function isSelected(row: ServiceFileRow, selection: ServiceSelection): boolean {
	return row.kind === 'environment' && row.relPath === selection.environmentFile;
}

/**
 * Что делает щелчок по строке.
 *
 * @param row - Строка с наличием файла на диске
 * @param selection - Выбранное окружение
 * @returns Команда; undefined, если строка уже выбрана
 */
export function clickCommand(row: ServiceFileRow, selection: ServiceSelection): vscode.Command | undefined {
	if (!row.exists) {
		return createCommand(row);
	}
	const select = selectCommand(row);
	if (select) {
		return isSelected(row, selection) ? undefined : select;
	}
	return openCommand(row);
}

/** Признаки строки для меню: файл лежит, щелчок выбирает, есть шаблон для пересоздания. */
function rowContext(row: ServiceFileRow): string | undefined {
	if (!row.exists) {
		return undefined;
	}
	return [
		'serviceFile',
		selectCommand(row) ? 'serviceFileSelectable' : '',
		canRecreateServiceFile(row.relPath) ? 'serviceFileRecreatable' : '',
	].filter((part) => part.length > 0).join(' ');
}

/** Строка панели под узлом дерева. */
export function serviceRowOf(element: unknown): ServiceFileRow | undefined {
	return element instanceof ServiceNode ? element.row : undefined;
}

/** Узел «agt: типовые пайплайны»: пересоздание ставит цепочки шаблона заново. */
export function isPipelineTemplatesNode(element: unknown): boolean {
	return element instanceof ServiceNode && element.pipelineTemplates;
}

/**
 * «Открыть» в строке и в меню: привязки ИБ, хуки и пайплайны своим редактором, остальные файлы текстом.
 *
 * @param element - Строка панели
 */
export async function openServiceFile(element: unknown): Promise<void> {
	const row = serviceRowOf(element);
	const root = currentRoot();
	if (!row || !root) {
		return;
	}
	try {
		await fs.promises.access(path.join(root, row.relPath));
	} catch {
		return;
	}
	const action = openCommand(row);
	await vscode.commands.executeCommand(action.command, ...(action.arguments ?? []));
}

function marksOf(
	row: ServiceFileRow,
	selection: ServiceSelection,
	infobaseName: string | undefined,
): string {
	if (row.exists && row.kind === 'environment' && row.relPath === selection.environmentFile) {
		return 'выбрано';
	}
	if (row.exists && row.kind === 'infobaseLinks' && infobaseName) {
		return infobaseName;
	}
	return '';
}

const CREATE_ONLY = { createOnly: true };

/** Команды строк, уже зарегистрированные. Повторная регистрация того же пути не нужна. */
const rowCommands = new Set<string>();

/**
 * Щелчок по строке. Путь записан в имени команды, без аргументов.
 *
 * @param row - Строка, по которой щёлкают
 */
function rowClickCommand(row: ServiceFileRow): vscode.Command {
	const id = `1c-agy-tools.serviceFiles.row.${Buffer.from(row.relPath, 'utf8').toString('base64url')}`;
	if (!rowCommands.has(id)) {
		rowCommands.add(id);
		const relPath = row.relPath;
		const kind = row.kind;
		vscode.commands.registerCommand(id, () => clickServiceRow(relPath, kind));
	}
	const title = !row.exists ? 'Создать' : selectCommand(row) ? 'Выбрать' : 'Открыть';
	return { command: id, title };
}

/** Наличие файла и выбор смотрит в момент щелчка, а не в устаревшей строке. */
async function clickServiceRow(relPath: string, kind: ServiceFileKind): Promise<void> {
	const root = currentRoot();
	if (!root) {
		return;
	}
	const runtime = ProjectRuntimeContext.getInstance();
	const normalized = relPath.replace(/\\/g, '/');
	const exists = await fs.promises.access(path.join(root, normalized)).then(() => true, () => false);
	const row: ServiceFileRow = { kind, relPath: normalized, exists };
	const action = clickCommand(row, selectionOf(runtime));
	if (action) {
		await vscode.commands.executeCommand(action.command, ...(action.arguments ?? []));
	}
}

function createCommand(row: ServiceFileRow): vscode.Command {
	if (row.kind === 'environment' && (row.relPath === BASE_DOTENV_FILE || row.relPath === LOCAL_DOTENV_FILE)) {
		const local = row.relPath === LOCAL_DOTENV_FILE;
		return {
			command: '1c-agy-tools.serviceFiles.ensure',
			title: 'Окружение',
			arguments: [local ? 'environmentLocal' : 'environment', CREATE_ONLY],
		};
	}
	if (row.kind === 'infobaseLinks') {
		return { command: '1c-agy-tools.serviceFiles.ensure', title: 'Привязки ИБ', arguments: ['infobaseLinks', CREATE_ONLY] };
	}
	if (row.kind === 'vscodeLaunch') {
		return { command: '1c-agy-tools.serviceFiles.ensure', title: 'Отладка', arguments: ['vscodeLaunch', CREATE_ONLY] };
	}
	if (row.kind === 'defaultVrd') {
		return { command: '1c-agy-tools.serviceFiles.ensure', title: 'Публикация HTTP', arguments: ['defaultVrd', CREATE_ONLY] };
	}
	if (row.kind === 'edtProject') {
		return { command: '1c-agy-tools.edt.import', title: 'Создать проект EDT' };
	}
	return { command: '1c-agy-tools.serviceFiles.createBuildFile', title: 'Создать', arguments: [row.relPath, CREATE_ONLY] };
}

function openCommand(row: ServiceFileRow): vscode.Command {
	const uri = vscode.Uri.file(path.join(currentRoot() ?? '', row.relPath));
	if (row.kind === 'hooks') {
		return { command: '1c-agy-tools.hooks.openEditor', title: 'Хуки' };
	}
	if (row.kind === 'pipelines') {
		return { command: '1c-agy-tools.pipelines.openEditor', title: 'Пайплайны' };
	}
	if (row.kind === 'infobaseLinks') {
		return { command: 'vscode.openWith', title: 'Редактор', arguments: [uri, '1c-agy-tools.profileEditor'] };
	}
	if (row.kind === 'environment' && (row.relPath === BASE_DOTENV_FILE || row.relPath === LOCAL_DOTENV_FILE)) {
		const local = row.relPath === LOCAL_DOTENV_FILE;
		return {
			command: '1c-agy-tools.serviceFiles.ensure',
			title: 'Окружение',
			arguments: [local ? 'environmentLocal' : 'environment'],
		};
	}
	return { command: 'vscode.open', title: 'Открыть', arguments: [uri] };
}
