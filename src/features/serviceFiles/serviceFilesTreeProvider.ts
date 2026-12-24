/**
 * Нативный `TreeDataProvider` панели «1С: Служебные файлы» с `AbortController`
 * на обновлениях и декоратор папки `.agt` в проводнике (`0 *Sync(` вызовов).
 *
 * @module serviceFiles/serviceFilesTreeProvider
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { PIPELINE_TEMPLATE_ID_PREFIX, readPipelines } from '../../shared/pipelines/pipelineEngine';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { PROJECT_STATE_DIR } from '../../shared/projectStateDir';
import { BASE_DOTENV_FILE, parseEnvironmentFileName } from '../../shared/runtime/envConfigStore';
import {
	currentRoot,
	onDidChangeCurrentProject,
	projectByRoot,
	projectMemento,
	SERVICE_FILES_EXPANDED_GROUPS_STATE,
} from '../../shared/workspace/activeProjectState';
import { projectStructureDirectories } from '../../shared/workspace/layoutScanner';
import {
	canRecreateServiceFile,
	classifyServiceFile,
	environmentFileRows,
	getServiceFileSpec,
	LOCAL_DOTENV_FILE,
	pathIsNotable,
	rowsOf,
	scanServiceFiles,
	SERVICE_FILES,
	serviceFileLabel,
	sortServiceRows,
	variantPath,
	type DiscoveredServiceFile,
	type ServiceFileKind,
	type ServiceFileRow,
} from './serviceFilesCatalog';

// ---------------------------------------------------------------------------
// Service folder decoration (.agt badge)
// ---------------------------------------------------------------------------

export const SERVICE_FOLDER = PROJECT_STATE_DIR;

export interface ServiceFolderDecoration {
	badge: string;
	tooltip: string;
}

export function serviceFolderDecoration(fsPath: string): ServiceFolderDecoration | undefined {
	return path.basename(fsPath) === SERVICE_FOLDER
		? { badge: 'AG', tooltip: 'AGT: служебные файлы проекта' }
		: undefined;
}

export function registerServiceFolderDecoration(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.window.registerFileDecorationProvider({
			provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
				return uri.scheme === 'file' ? serviceFolderDecoration(uri.fsPath) : undefined;
			},
		})
	);
}

// ---------------------------------------------------------------------------
// TreeDataProvider & row action model
// ---------------------------------------------------------------------------

export type ServiceGroupId = 'launch' | 'environment' | 'repo' | 'automation' | 'vanessa' | 'yaxunit' | 'syntax';

export interface ServiceSelection {
	environmentFile: string;
}

class ServiceNode extends vscode.TreeItem {
	readonly group: ServiceGroupId | undefined;
	readonly row: ServiceFileRow | undefined;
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

const GROUPS: readonly { id: ServiceGroupId; label: string; icon: string }[] = [
	{ id: 'launch', label: 'Запуск и ИБ', icon: 'rocket' },
	{ id: 'environment', label: 'Окружение', icon: 'variable-group' },
	{ id: 'repo', label: 'Репозиторий и проект', icon: 'source-control' },
	{ id: 'automation', label: 'Автоматизация', icon: 'run-all' },
	{ id: 'vanessa', label: 'Vanessa Automation', icon: 'beaker' },
	{ id: 'yaxunit', label: 'YAxUnit', icon: 'beaker' },
	{ id: 'syntax', label: 'Синтаксический контроль', icon: 'beaker' },
];

const BASE_SET_READY = '1c-agy-tools.serviceFiles.baseSetReady';
const CREATE_ONLY = { createOnly: true };
const STRUCTURE_DIRECTORIES = new Set([
	...projectStructureDirectories('designer'),
	...projectStructureDirectories('edt'),
]);
const registeredRowCommands = new Set<string>();

export class ServiceFilesTreeProvider implements vscode.TreeDataProvider<ServiceNode>, vscode.Disposable {
	private readonly onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.onDidChange.event;

	private readonly disposables: vscode.Disposable[] = [];
	private watcher: vscode.Disposable | undefined;
	private watchTimer: ReturnType<typeof setTimeout> | undefined;
	private loadAbort: AbortController | undefined;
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
		this.loadAbort?.abort();
		this.loadAbort = undefined;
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
		this.loadAbort?.abort();
		this.loadAbort = undefined;
		if (this.watchTimer !== undefined) {
			clearTimeout(this.watchTimer);
			this.watchTimer = undefined;
		}
		for (const disposable of this.disposables) {
			disposable.dispose();
		}
		this.onDidChange.dispose();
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
			const loaded = await this.load(root);
			if (!loaded) {
				return [];
			}
			this.files.clear();
			this.rootNodes = this.buildRootNodes();
			return this.rootNodes;
		}
		if (element.row || !element.group) {
			return [];
		}
		const cached = this.groupChildren.get(element.group);
		if (cached) {
			return cached;
		}
		const children = await this.groupNodes(element.group, root);
		this.groupChildren.set(element.group, children);
		return children;
	}

	private async load(root: string): Promise<boolean> {
		this.loadAbort?.abort();
		const controller = new AbortController();
		this.loadAbort = controller;

		const [discovered, missingStructure, ready] = await Promise.all([
			scanServiceFiles(root, controller.signal),
			missingDirectories(root, projectStructureDirectories(projectByRoot(root)?.kind)),
			baseSetReady(root),
		]);
		if (controller.signal.aborted) {
			return false;
		}
		this.discovered = discovered;
		this.missingStructure = missingStructure;
		void vscode.commands.executeCommand('setContext', BASE_SET_READY, ready);
		return true;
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
			const installed = (await readPipelines(root)).some((pipeline) =>
				pipeline.id.startsWith(PIPELINE_TEMPLATE_ID_PREFIX)
			);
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

	private buildRootNodes(): ServiceNode[] {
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
		node.description = [marks, pathIsNotable(row.kind, row.relPath) ? row.relPath : '']
			.filter((part) => part.length > 0)
			.join(' · ');
		node.iconPath = new vscode.ThemeIcon(row.exists ? 'check' : 'add');
		node.tooltip = row.relPath;
		node.contextValue = rowContext(row);
		node.command = rowClickCommand(row);
		return node;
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
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(
				root,
				`{**/VAParams*.json,**/yaxunit*.json,**/vanessaConf.json,**/syntax-check*.txt,**/.env*,.vscode/launch.json,DT-INF/PROJECT.PMF,**/DT-INF/PROJECT.PMF,.project,**/.project,default.vrd,.gitignore,.gitattributes,${PROJECT_STATE_DIR},**/${PROJECT_STATE_DIR}/**,${[...STRUCTURE_DIRECTORIES].join(',')}}`
			)
		);
		const onEvent = (): void => this.scheduleRefresh();
		this.watcher = vscode.Disposable.from(
			watcher,
			watcher.onDidCreate(onEvent),
			watcher.onDidChange(onEvent),
			watcher.onDidDelete(onEvent)
		);
	}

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

async function missingDirectories(root: string, dirs: readonly string[]): Promise<string[]> {
	const present = await Promise.all(
		dirs.map((dir) => fs.stat(path.join(root, dir)).then((stat) => stat.isDirectory(), () => false))
	);
	return dirs.filter((_, index) => !present[index]);
}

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
		recommended.map((spec) => fs.access(path.join(root, spec.relPath)).then(() => true, () => false))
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

function selectionOf(runtime: ProjectRuntimeContext): ServiceSelection {
	const id = runtime.activeEnvironment().id;
	return {
		environmentFile: id ? `.env.${id}` : BASE_DOTENV_FILE,
	};
}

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

function rowContext(row: ServiceFileRow): string | undefined {
	if (!row.exists) {
		return undefined;
	}
	return [
		'serviceFile',
		selectCommand(row) ? 'serviceFileSelectable' : '',
		canRecreateServiceFile(row.relPath) ? 'serviceFileRecreatable' : '',
	]
		.filter((part) => part.length > 0)
		.join(' ');
}

export function serviceRowOf(element: unknown): ServiceFileRow | undefined {
	return element instanceof ServiceNode ? element.row : undefined;
}

export function isPipelineTemplatesNode(element: unknown): boolean {
	return element instanceof ServiceNode && element.pipelineTemplates;
}

export async function openServiceFile(element: unknown): Promise<void> {
	const row = serviceRowOf(element);
	const root = currentRoot();
	if (!row || !root) {
		return;
	}
	try {
		await fs.access(path.join(root, row.relPath));
	} catch {
		return;
	}
	const action = openCommand(row);
	await vscode.commands.executeCommand(action.command, ...(action.arguments ?? []));
}

function marksOf(
	row: ServiceFileRow,
	selection: ServiceSelection,
	infobaseName: string | undefined
): string {
	if (row.exists && row.kind === 'environment' && row.relPath === selection.environmentFile) {
		return 'выбрано';
	}
	if (row.exists && row.kind === 'infobaseLinks' && infobaseName) {
		return infobaseName;
	}
	return '';
}

function rowClickCommand(row: ServiceFileRow): vscode.Command {
	const id = `1c-agy-tools.serviceFiles.row.${Buffer.from(row.relPath, 'utf8').toString('base64url')}`;
	if (!registeredRowCommands.has(id)) {
		registeredRowCommands.add(id);
		const relPath = row.relPath;
		const kind = row.kind;
		vscode.commands.registerCommand(id, () => clickServiceRow(relPath, kind));
	}
	const title = !row.exists ? 'Создать' : selectCommand(row) ? 'Выбрать' : 'Открыть';
	return { command: id, title };
}

async function clickServiceRow(relPath: string, kind: ServiceFileKind): Promise<void> {
	const root = currentRoot();
	if (!root) {
		return;
	}
	const runtime = ProjectRuntimeContext.getInstance();
	const normalized = relPath.replace(/\\/g, '/');
	const exists = await fs.access(path.join(root, normalized)).then(() => true, () => false);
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
