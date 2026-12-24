/**
 * Нативный `TreeDataProvider` панели «1С: Инструменты» с `AbortController`
 * на переключение проекта/обновление (`0 *Sync(` вызовов, без секции `helpAndSupport`).
 *
 * @module tools/toolsTreeProvider
 */

import * as vscode from 'vscode';
import {
	getWorkspaceLaunchConfigurations,
	getWorkspaceTasks,
} from '../../commands/workspaceTasksHandlers';
import { describeHookEntry, HOOKS_WILDCARD, readHooks } from '../../shared/hooks/hooksEngine';
import { commandTitle } from '../../shared/pipelineCommandCatalog';
import { readPipelines, stepsWord } from '../../shared/pipelines/pipelineEngine';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { onDidChangeCurrentProject, onDidChangeProjects } from '../../shared/workspace/activeProjectState';
import { configurationScope } from '../../shared/workspace/layoutScanner';
import { onDidChangeProjectLayout } from '../../shared/workspace/projectContextAdapter';
import {
	favoriteVisibleFor,
	getFavorites,
	getHiddenToolGroups,
	getOpenHooksEditorCommandName,
	getOpenPipelineEditorCommandName,
	groupCommandsFor,
	groupVisibleFor,
	TREE_GROUPS,
	treeCommandLabel,
	treeTraitsOf,
	type FavoriteEntry,
	type TreeProjectTrait,
	type TreeSourceFormat,
} from './toolsModel';

/** Ключ в globalState для сохранения состояния раскрытия групп дерева. */
export const TREE_GROUP_EXPANDED_STATE_KEY = '1c-agy-tools.treeGroupExpanded';

/** Типы элементов дерева команд. */
export enum TreeItemType {
	Task = 'task',
	Dependency = 'dependency',
	Config = 'config',
	File = 'file',
	Info = 'info',
	Infobase = 'infobase',
	Build = 'build',
	Decompile = 'decompile',
	Run = 'run',
	Test = 'test',
	Launch = 'launch',
	Pipelines = 'pipelines',
	PipelineEntry = 'pipelineEntry',
	Hooks = 'hooks',
	Editor = 'editor',
	Subsystem = 'subsystem',
	Configuration = 'configuration',
	Extension = 'extension',
	ExternalFile = 'externalFile',
	Favorites = 'favorites',
	FavoritesConfigure = 'favoritesConfigure',
	Lightbulb = 'lightbulb',
	Skills = 'skills',
	Edt = 'edt',
}

/** Элемент дерева команд. */
export class PlatformTreeItem extends vscode.TreeItem {
	public pipelineId?: string;
	private readonly preferredIconType?: TreeItemType;
	public readonly groupId?: string;

	constructor(
		public readonly label: string,
		public readonly type: TreeItemType,
		public readonly collapsibleState: vscode.TreeItemCollapsibleState,
		public readonly command?: vscode.Command,
		public readonly children?: PlatformTreeItem[],
		public readonly extensionUri?: vscode.Uri,
		preferredIconType?: TreeItemType,
		groupId?: string,
		iconCodicon?: string
	) {
		super(label, collapsibleState);
		this.preferredIconType = preferredIconType;
		this.groupId = groupId;
		this.iconPath = iconCodicon
			? new vscode.ThemeIcon(iconCodicon)
			: this.resolveIconPath(this.preferredIconType ?? type);
		this.contextValue = type;
	}

	private resolveIconPath(
		type: TreeItemType
	): vscode.ThemeIcon | vscode.Uri | { light: vscode.Uri; dark: vscode.Uri } {
		switch (type) {
			case TreeItemType.Task:
				return new vscode.ThemeIcon('play');
			case TreeItemType.Dependency:
				return new vscode.ThemeIcon('package');
			case TreeItemType.Config:
				return new vscode.ThemeIcon('gear');
			case TreeItemType.File:
				return new vscode.ThemeIcon('file');
			case TreeItemType.Info:
				return new vscode.ThemeIcon('info');
			case TreeItemType.Infobase:
				return new vscode.ThemeIcon('database');
			case TreeItemType.Build:
				return new vscode.ThemeIcon('tools');
			case TreeItemType.Decompile:
				return new vscode.ThemeIcon('unlock');
			case TreeItemType.Run:
				return new vscode.ThemeIcon('play-circle');
			case TreeItemType.Test:
				return new vscode.ThemeIcon('beaker');
			case TreeItemType.Launch:
				return new vscode.ThemeIcon('rocket');
			case TreeItemType.Subsystem:
				if (this.extensionUri) {
					return {
						light: vscode.Uri.joinPath(this.extensionUri, 'resources', '1c-icon.svg'),
						dark: vscode.Uri.joinPath(this.extensionUri, 'resources', '1c-icon-dark.svg'),
					};
				}
				return new vscode.ThemeIcon('circle-outline');
			case TreeItemType.Configuration:
			case TreeItemType.Extension:
			case TreeItemType.ExternalFile:
				return new vscode.ThemeIcon('file-code');
			case TreeItemType.Favorites:
				return new vscode.ThemeIcon('star-full');
			case TreeItemType.FavoritesConfigure:
				return new vscode.ThemeIcon('gear');
			case TreeItemType.Lightbulb:
				return new vscode.ThemeIcon('lightbulb');
			case TreeItemType.Skills:
				return new vscode.ThemeIcon('sparkle');
			case TreeItemType.Edt:
				return new vscode.ThemeIcon('code');
			case TreeItemType.Pipelines:
				return new vscode.ThemeIcon('run-all');
			case TreeItemType.PipelineEntry:
				return new vscode.ThemeIcon('circuit-board');
			case TreeItemType.Hooks:
				return new vscode.ThemeIcon('zap');
			case TreeItemType.Editor:
				return new vscode.ThemeIcon('edit');
			default: {
				const exhaustive: never = type;
				throw new Error(`Нет иконки для ${String(exhaustive)}`);
			}
		}
	}
}

type TreeDataChangeEvent = PlatformTreeItem | undefined | null | void;

const SECTION_ICON_TYPES: Readonly<Record<string, TreeItemType>> = {
	infobase: TreeItemType.Infobase,
	configuration: TreeItemType.Configuration,
	extension: TreeItemType.Extension,
	externalFile: TreeItemType.ExternalFile,
	support: TreeItemType.Dependency,
	delivery: TreeItemType.Dependency,
	dependency: TreeItemType.Dependency,
	run: TreeItemType.Run,
	session: TreeItemType.Run,
	test: TreeItemType.Test,
	testEnvironment: TreeItemType.Test,
	config: TreeItemType.Config,
	pipelines: TreeItemType.Pipelines,
	skills: TreeItemType.Skills,
	edt: TreeItemType.Edt,
};

/** Провайдер данных дерева команд «1С: Инструменты». */
export class PlatformTreeDataProvider implements vscode.TreeDataProvider<PlatformTreeItem>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<TreeDataChangeEvent>();
	readonly onDidChangeTreeData: vscode.Event<TreeDataChangeEvent> = this._onDidChangeTreeData.event;

	private sourceFormat: TreeSourceFormat | undefined;
	private traits: ReadonlySet<TreeProjectTrait> = treeTraitsOf(undefined);
	private formatAbort: AbortController | undefined;
	private childrenAbort: AbortController | undefined;
	private readonly subscriptions: vscode.Disposable[];

	constructor(
		private readonly extensionUri?: vscode.Uri,
		private readonly extensionContext?: vscode.ExtensionContext
	) {
		this.subscriptions = [
			onDidChangeCurrentProject(() => {
				void this.refreshSourceFormat(true);
			}),
			onDidChangeProjectLayout(() => void this.refreshSourceFormat()),
			onDidChangeProjects(() => void this.refreshSourceFormat()),
		];
		void this.refreshSourceFormat();
	}

	projectTraits(): ReadonlySet<TreeProjectTrait> {
		return this.traits;
	}

	refresh(): void {
		this.childrenAbort?.abort();
		this.childrenAbort = undefined;
		this._onDidChangeTreeData.fire();
	}

	dispose(): void {
		this.formatAbort?.abort();
		this.formatAbort = undefined;
		this.childrenAbort?.abort();
		this.childrenAbort = undefined;
		for (const sub of this.subscriptions) {
			sub.dispose();
		}
		this._onDidChangeTreeData.dispose();
	}

	private async refreshSourceFormat(rebuild = false): Promise<void> {
		this.formatAbort?.abort();
		const controller = new AbortController();
		this.formatAbort = controller;

		const workspaceRoot = ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const nextTraits = treeTraitsOf();
		let nextFormat: TreeSourceFormat | undefined;
		if (workspaceRoot) {
			try {
				nextFormat = (await configurationScope(workspaceRoot)).configuration?.format;
			} catch {
				nextFormat = undefined;
			}
		}
		if (controller.signal.aborted) {
			return;
		}
		const traitsChanged = [...nextTraits].sort().join() !== [...this.traits].sort().join();
		if (rebuild || traitsChanged || nextFormat !== this.sourceFormat) {
			this.sourceFormat = nextFormat;
			this.traits = nextTraits;
			this.refresh();
		}
	}

	getTreeItem(element: PlatformTreeItem): vscode.TreeItem {
		return element;
	}

	getChildren(element?: PlatformTreeItem): Thenable<PlatformTreeItem[]> {
		if (!element) {
			return Promise.resolve(this.buildRootItems());
		}
		if (element.type === TreeItemType.Launch) {
			const signal = this.beginChildScan();
			return this.loadWorkspaceTasks(signal);
		}
		if (element.type === TreeItemType.Pipelines) {
			const signal = this.beginChildScan();
			return this.loadPipelines(signal);
		}
		return Promise.resolve(element.children ?? []);
	}

	private beginChildScan(): AbortSignal {
		this.childrenAbort?.abort();
		this.childrenAbort = new AbortController();
		return this.childrenAbort.signal;
	}

	private makeItem(
		label: string,
		type: TreeItemType,
		collapsibleState: vscode.TreeItemCollapsibleState,
		command?: vscode.Command,
		children?: PlatformTreeItem[],
		iconType?: TreeItemType,
		groupId?: string,
		iconCodicon?: string
	): PlatformTreeItem {
		return new PlatformTreeItem(
			label,
			type,
			collapsibleState,
			command,
			children,
			this.extensionUri,
			iconType,
			groupId,
			iconCodicon
		);
	}

	private createFavoritesRootItem(favorites: FavoriteEntry[]): PlatformTreeItem | undefined {
		const visible = favorites.filter((entry) => favoriteVisibleFor(entry.command, entry.sectionType, this.traits));
		if (visible.length === 0) {
			return undefined;
		}
		const favoriteItems = visible.map((entry) => {
			const title = (entry.arguments ? undefined : treeCommandLabel(entry.command)) ?? entry.title;
			const label = entry.groupLabel ? `${entry.groupLabel} › ${title}` : title;
			return this.makeItem(
				label,
				TreeItemType.Task,
				vscode.TreeItemCollapsibleState.None,
				{
					command: entry.command,
					title: entry.title,
					arguments: entry.arguments,
				},
				undefined,
				entry.sectionType ? SECTION_ICON_TYPES[entry.sectionType] : undefined
			);
		});
		return this.makeItem(
			'Избранное',
			TreeItemType.Favorites,
			this.resolveGroupCollapsibleState('favorites', false),
			undefined,
			favoriteItems,
			undefined,
			'favorites'
		);
	}

	private getGroupExpandedState(): Record<string, boolean> {
		if (!this.extensionContext) {
			return {};
		}
		const raw = this.extensionContext.globalState.get<Record<string, boolean>>(TREE_GROUP_EXPANDED_STATE_KEY);
		return typeof raw === 'object' && raw !== null ? raw : {};
	}

	private resolveGroupCollapsibleState(
		groupId: string,
		defaultExpanded: boolean
	): vscode.TreeItemCollapsibleState {
		const saved = this.getGroupExpandedState()[groupId];
		const expanded = typeof saved === 'boolean' ? saved : defaultExpanded;
		return expanded
			? vscode.TreeItemCollapsibleState.Expanded
			: vscode.TreeItemCollapsibleState.Collapsed;
	}

	private buildRootItems(): PlatformTreeItem[] {
		const sections: PlatformTreeItem[] = [];
		const hiddenGroups = this.extensionContext
			? getHiddenToolGroups(this.extensionContext)
			: new Set<string>();

		for (const group of TREE_GROUPS) {
			if (hiddenGroups.has(group.sectionType) || !groupVisibleFor(group, this.traits)) {
				continue;
			}
			const iconType = SECTION_ICON_TYPES[group.sectionType];
			const groupType = iconType ?? TreeItemType.Subsystem;
			const collapsibleState = this.resolveGroupCollapsibleState(
				group.sectionType,
				group.defaultCollapsibleState === 'expanded'
			);
			const children = groupCommandsFor(group, this.sourceFormat, this.traits).map((cmd) =>
				this.makeItem(
					cmd.treeLabel,
					TreeItemType.Task,
					vscode.TreeItemCollapsibleState.None,
					{ command: cmd.command, title: cmd.title },
					undefined,
					iconType,
					undefined,
					cmd.icon
				)
			);
			sections.push(
				this.makeItem(
					group.groupLabel,
					groupType,
					collapsibleState,
					undefined,
					children,
					undefined,
					group.sectionType
				)
			);
		}

		if (!hiddenGroups.has('pipelines')) {
			sections.push(
				this.makeItem(
					'Автоматизация',
					TreeItemType.Pipelines,
					this.resolveGroupCollapsibleState('pipelines', false),
					undefined,
					[],
					undefined,
					'pipelines'
				)
			);
		}

		if (!hiddenGroups.has('launch')) {
			sections.push(
				this.makeItem(
					'Задачи (workspace)',
					TreeItemType.Launch,
					this.resolveGroupCollapsibleState('launch', false),
					undefined,
					[],
					undefined,
					'launch'
				)
			);
		}

		const favorites = this.extensionContext ? getFavorites(this.extensionContext) : [];
		const favoritesRoot = this.createFavoritesRootItem(favorites);
		return [...(favoritesRoot ? [favoritesRoot] : []), ...sections];
	}

	private async loadWorkspaceTasks(signal: AbortSignal): Promise<PlatformTreeItem[]> {
		const items: PlatformTreeItem[] = [
			this.makeItem(
				'➕ Добавить задачу',
				TreeItemType.Task,
				vscode.TreeItemCollapsibleState.None,
				{
					command: '1c-agy-tools.tasks.edit',
					title: 'Добавить задачу',
				}
			),
		];

		try {
			const [tasks, launchConfigs] = await Promise.all([
				getWorkspaceTasks(),
				getWorkspaceLaunchConfigurations(),
			]);
			if (signal.aborted) {
				return [];
			}
			for (const task of tasks) {
				items.push(
					this.makeItem(
						`▶️ ${task.label}`,
						TreeItemType.Launch,
						vscode.TreeItemCollapsibleState.None,
						{
							command: '1c-agy-tools.tasks.run',
							title: 'Запустить задачу workspace',
							arguments: [task.label],
						}
					)
				);
			}
			for (const config of launchConfigs) {
				items.push(
					this.makeItem(
						`🚀 ${config.name}`,
						TreeItemType.Launch,
						vscode.TreeItemCollapsibleState.None,
						{
							command: '1c-agy-tools.tasks.run',
							title: 'Запустить конфигурацию',
							arguments: [config.name],
						}
					)
				);
			}
			if (items.length === 1) {
				items.push(this.makeItem('Нет задач', TreeItemType.Info, vscode.TreeItemCollapsibleState.None));
			}
		} catch (error) {
			if (signal.aborted) {
				return [];
			}
			const message = error instanceof Error ? error.message : String(error);
			items.push(this.makeItem(`Ошибка загрузки задач: ${message}`, TreeItemType.Info, vscode.TreeItemCollapsibleState.None));
		}

		return items;
	}

	private async loadPipelines(signal: AbortSignal): Promise<PlatformTreeItem[]> {
		const items: PlatformTreeItem[] = [
			this.makeItem(
				'Редактор пайплайнов',
				TreeItemType.Editor,
				vscode.TreeItemCollapsibleState.None,
				{
					command: '1c-agy-tools.pipelines.openEditor',
					title: getOpenPipelineEditorCommandName().title,
				}
			),
		];

		const workspaceRoot = ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		if (!workspaceRoot) {
			return items;
		}

		const [pipelines, hooksState] = await Promise.all([
			readPipelines(workspaceRoot),
			readHooks(workspaceRoot),
		]);
		if (signal.aborted) {
			return [];
		}

		for (const pipeline of pipelines) {
			const item = this.makeItem(
				pipeline.name,
				TreeItemType.PipelineEntry,
				vscode.TreeItemCollapsibleState.None,
				{
					command: '1c-agy-tools.pipelines.openEditor',
					title: getOpenPipelineEditorCommandName().title,
					arguments: [pipeline.id],
				}
			);
			item.pipelineId = pipeline.id;
			item.description = `${pipeline.nodes.length} ${stepsWord(pipeline.nodes.length)}`;
			item.tooltip = pipeline.description ?? `Открыть «${pipeline.name}» в редакторе`;
			items.push(item);
		}

		items.push(
			this.makeItem(
				'Редактор хуков',
				TreeItemType.Editor,
				vscode.TreeItemCollapsibleState.None,
				{
					command: '1c-agy-tools.hooks.openEditor',
					title: getOpenHooksEditorCommandName().title,
				}
			)
		);

		for (const [commandId, entry] of Object.entries(hooksState.hooks)) {
			const item = this.makeItem(
				commandId === HOOKS_WILDCARD ? 'Все команды' : commandTitle(commandId) ?? commandId,
				TreeItemType.Hooks,
				vscode.TreeItemCollapsibleState.None,
				{
					command: '1c-agy-tools.hooks.openEditor',
					title: getOpenHooksEditorCommandName().title,
					arguments: [commandId],
				}
			);
			item.description = describeHookEntry(entry);
			item.tooltip = commandId;
			items.push(item);
		}

		return items;
	}
}
