/**
 * Нативный `TreeDataProvider` и регистрация панели «1С: Артефакты»
 * с `AbortController` для отмены устаревших сканов (`0 *Sync(` вызовов).
 *
 * @module artifacts/artifactsTreeProvider
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger, notifyQuiet } from '../../shared/runtime/structuredLogger';
import {
	onDidChangeCurrentProject,
	onDidChangeProjects,
	projectScanRoots,
} from '../../shared/workspace/activeProjectState';
import type { SourceFormat } from '../../shared/workspace/layoutScanner';
import { onDidChangeProjectLayout } from '../../shared/workspace/projectContextAdapter';
import {
	CURRENT_PROJECT_DESCRIPTION,
	isSelectedRoot,
	projectLabel,
	sameScanRoots,
	scanArtifacts,
	selectedFirst,
	type Artifact,
	type ProjectArtifacts,
} from './artifactsCore';

const log = logger.scope('artifacts');

const VIEW_MODE_KEY = '1c-agy-tools.artifacts.featuresView';

export type ArtifactsViewMode = 'list' | 'folder';

function collectDuplicateLabels(items: { name: string }[]): Set<string> {
	const byLower = new Map<string, number>();
	for (const item of items) {
		const key = item.name.toLowerCase();
		byLower.set(key, (byLower.get(key) ?? 0) + 1);
	}
	const dupes = new Set<string>();
	for (const [key, count] of byLower) {
		if (count > 1) {
			dupes.add(key);
		}
	}
	return dupes;
}

function parentDirName(relativePath: string): string | undefined {
	const dir = path.dirname(relativePath);
	if (!dir || dir === '.') {
		return undefined;
	}
	return path.basename(dir);
}

function getTreeLabel(item: vscode.TreeItem): string {
	const label = item.label;
	if (label === undefined) {
		return '';
	}
	return typeof label === 'string' ? label : label.label;
}

export class ProjectArtifactsTreeDataProvider
	implements vscode.TreeDataProvider<ArtifactTreeItem>, vscode.Disposable
{
	private readonly _onDidChangeTreeData =
		new vscode.EventEmitter<ArtifactTreeItem | undefined | null | void>();
	readonly onDidChangeTreeData: vscode.Event<ArtifactTreeItem | undefined | null | void> =
		this._onDidChangeTreeData.event;

	private _scanResult: ProjectArtifacts[] | null = null;
	private _scanAbort: AbortController | undefined;
	private _scanCts: vscode.CancellationTokenSource | undefined;
	private _view: Pick<vscode.TreeView<vscode.TreeItem>, 'visible'> | undefined;

	constructor(
		private readonly _context: vscode.ExtensionContext,
		private readonly _scan: (
			token: vscode.CancellationToken,
			signal?: AbortSignal
		) => Promise<ProjectArtifacts[]> = (token, signal) => scanArtifacts({ token, signal })
	) {}

	setTreeView(view: Pick<vscode.TreeView<vscode.TreeItem>, 'visible'>): void {
		this._view = view;
	}

	dispose(): void {
		this._cancelInflight();
		this._onDidChangeTreeData.dispose();
	}

	private _cancelInflight(): void {
		this._scanAbort?.abort();
		this._scanAbort = undefined;
		this._scanCts?.cancel();
		this._scanCts?.dispose();
		this._scanCts = undefined;
	}

	async refresh(): Promise<void> {
		if (this._view && !this._view.visible) {
			this._cancelInflight();
			this._scanResult = null;
			this._onDidChangeTreeData.fire(undefined);
			return;
		}
		await this._rescan();
	}

	private async _rescan(): Promise<void> {
		this._cancelInflight();
		const controller = new AbortController();
		const cts = new vscode.CancellationTokenSource();
		this._scanAbort = controller;
		this._scanCts = cts;
		const token = cts.token;
		try {
			const nextResult = await this._scan(token, controller.signal);
			if (!token.isCancellationRequested && !controller.signal.aborted) {
				this._scanResult = nextResult;
				this._onDidChangeTreeData.fire(undefined);
			}
		} catch (error) {
			if (error instanceof vscode.CancellationError || token.isCancellationRequested || controller.signal.aborted) {
				return;
			}
			throw error;
		} finally {
			if (this._scanAbort === controller) {
				this._scanAbort = undefined;
			}
			if (this._scanCts === cts) {
				this._scanCts = undefined;
			}
			cts.dispose();
		}
	}

	onCurrentProjectChanged(): void {
		const scanned = this._scanResult;
		if (!scanned) {
			return;
		}
		if (sameScanRoots(scanned.map((result) => result.root), projectScanRoots())) {
			this._onDidChangeTreeData.fire(undefined);
			return;
		}
		void this.refresh();
	}

	getViewMode(): ArtifactsViewMode {
		return this._context.globalState.get<ArtifactsViewMode>(VIEW_MODE_KEY) ?? 'list';
	}

	async setViewMode(mode: ArtifactsViewMode): Promise<void> {
		await this._context.globalState.update(VIEW_MODE_KEY, mode);
		void vscode.commands.executeCommand('setContext', '1c-agy-tools.artifacts.viewAsList', mode === 'list');
		this._onDidChangeTreeData.fire(undefined);
	}

	getTreeItem(element: ArtifactTreeItem): vscode.TreeItem {
		return element;
	}

	async getChildren(element?: ArtifactTreeItem): Promise<ArtifactTreeItem[]> {
		if (!this._scanResult) {
			await this._rescan();
		}
		const result = this._scanResult;
		if (!result) {
			return [];
		}
		if (!element) {
			return this.getRootItems(result);
		}
		if (element instanceof ProjectItem) {
			return this.getSectionItems(element.result);
		}
		if (element instanceof SectionItem) {
			return this.getSectionChildren(element.sectionId, element.result);
		}
		if (element.contextValue === 'artifactsFolderGroup') {
			return (element as FolderGroupItem).children;
		}
		return [];
	}

	private getRootItems(results: ProjectArtifacts[]): ArtifactTreeItem[] {
		if (results.length > 1) {
			return selectedFirst(results, (result) => result.root).map((result) => new ProjectItem(result));
		}
		return results.length === 1 ? this.getSectionItems(results[0]) : [];
	}

	private getSectionItems(result: ProjectArtifacts): ArtifactTreeItem[] {
		const sections: SectionMeta[] = [
			{ id: 'configurations', label: 'Конфигурации', icon: 'file-code', count: result.configurations.length },
			{ id: 'extensions', label: 'Расширения', icon: 'extensions', count: result.extensions.length },
			{ id: 'processors', label: 'Внешние обработки', icon: 'tools', count: result.processors.length },
			{ id: 'reports', label: 'Внешние отчёты', icon: 'file-text', count: result.reports.length },
		];
		return sections.map((s) => new SectionItem(s.label, s.count, s.icon, s.id, result));
	}

	private getSectionChildren(sectionId: string, result: ProjectArtifacts): ArtifactTreeItem[] {
		const viewMode = this.getViewMode();
		switch (sectionId) {
			case 'configurations':
				return this.buildArtifactItems(result.configurations, viewMode, result.root);
			case 'extensions':
				return this.buildArtifactItems(result.extensions, viewMode, result.root);
			case 'processors':
				return this.buildArtifactItems(result.processors, viewMode, result.root);
			case 'reports':
				return this.buildArtifactItems(result.reports, viewMode, result.root);
			default:
				return [];
		}
	}

	private buildArtifactItems(items: Artifact[], viewMode: ArtifactsViewMode, root: string): ArtifactTreeItem[] {
		const sorted = [...items].sort((a, b) =>
			a.relativePath.localeCompare(b.relativePath, undefined, { sensitivity: 'base' })
		);

		if (viewMode === 'list') {
			const dupes = collectDuplicateLabels(sorted);
			return sorted.map((a) =>
				this.artifactToItem(a, root, dupes.has(a.name.toLowerCase()) ? parentDirName(a.relativePath) : undefined)
			);
		}

		return this.buildHierarchy(sorted, (a) => this.artifactToItem(a, root), root);
	}

	private buildHierarchy<T extends { relativePath: string }>(
		items: T[],
		toItem: (a: T) => ArtifactTreeItem,
		root: string
	): ArtifactTreeItem[] {
		const byDir = new Map<string, T[]>();
		const rootItems: T[] = [];

		for (const item of items) {
			const dir = path.dirname(item.relativePath);
			if (!dir || dir === '.') {
				rootItems.push(item);
			} else {
				const list = byDir.get(dir) ?? [];
				list.push(item);
				byDir.set(dir, list);
			}
		}

		const result: ArtifactTreeItem[] = rootItems.map(toItem);
		const dirs = Array.from(byDir.keys()).sort((a, b) =>
			a.localeCompare(b, undefined, { sensitivity: 'base' })
		);
		result.push(...this.buildFolderTree(dirs, byDir, toItem, root));
		return result;
	}

	private buildFolderTree<T extends { relativePath: string }>(
		dirs: string[],
		byDir: Map<string, T[]>,
		toItem: (a: T) => ArtifactTreeItem,
		projectRoot: string
	): FolderGroupItem[] {
		interface DirNode {
			items: T[];
			children: Map<string, DirNode>;
		}

		const root = new Map<string, DirNode>();

		function ensureNode(parent: Map<string, DirNode>, seg: string): DirNode {
			if (!parent.has(seg)) {
				parent.set(seg, { items: [], children: new Map() });
			}
			return parent.get(seg)!;
		}

		for (const d of dirs) {
			const parts = d.split(/[/\\]/).filter(Boolean);
			if (parts.length === 0) {
				continue;
			}
			let current = root;
			for (let i = 0; i < parts.length; i++) {
				const node = ensureNode(current, parts[i]);
				if (i === parts.length - 1) {
					node.items.push(...(byDir.get(d) ?? []));
				}
				current = node.children;
			}
		}

		function toFolderGroup(
			pathPrefix: string,
			name: string,
			node: DirNode,
			hasParentInTree = false
		): FolderGroupItem {
			const fullPath = pathPrefix ? `${pathPrefix}/${name}` : name;
			if (node.items.length === 0 && node.children.size === 1) {
				const [childName, childNode] = [...node.children][0];
				return toFolderGroup(fullPath, childName, childNode, false);
			}

			const children: ArtifactTreeItem[] = node.items.map(toItem);
			for (const [childName, childNode] of node.children) {
				children.push(toFolderGroup(fullPath, childName, childNode, true));
			}
			children.sort((a, b) => {
				const aIsFolder = a.contextValue === 'artifactsFolderGroup';
				const bIsFolder = b.contextValue === 'artifactsFolderGroup';
				if (aIsFolder !== bIsFolder) {
					return aIsFolder ? -1 : 1;
				}
				return getTreeLabel(a).localeCompare(getTreeLabel(b), undefined, { sensitivity: 'base' });
			});

			const label = pathPrefix && !hasParentInTree ? `${pathPrefix.replaceAll('/', ' › ')} › ${name}` : name;
			return new FolderGroupItem(fullPath, label, children, projectRoot);
		}

		const result: FolderGroupItem[] = [];
		const firstLevel = Array.from(root.keys()).sort((a, b) =>
			a.localeCompare(b, undefined, { sensitivity: 'base' })
		);
		for (const seg of firstLevel) {
			result.push(toFolderGroup('', seg, root.get(seg)!));
		}
		return result;
	}

	private artifactToItem(a: Artifact, root: string, parentDirDescription?: string): ArtifactTreeItem {
		const icon = a.kind === 'source' ? 'folder' : 'file';
		const isBinary = a.kind === 'binary';
		const openTargetUri = a.sourceEntryUri ?? a.uri;
		return new ArtifactItem(
			a.type,
			a.uri,
			a.name,
			a.relativePath,
			icon,
			isBinary,
			openTargetUri,
			root,
			parentDirDescription,
			a.format
		);
	}
}

interface SectionMeta {
	id: string;
	label: string;
	icon: string;
	count: number;
}

type ArtifactTreeItem = ProjectItem | SectionItem | FolderGroupItem | ArtifactItem;

class ProjectItem extends vscode.TreeItem {
	constructor(public readonly result: ProjectArtifacts) {
		super(
			projectLabel(result.root),
			isSelectedRoot(result.root)
				? vscode.TreeItemCollapsibleState.Expanded
				: vscode.TreeItemCollapsibleState.Collapsed
		);
		this.description = isSelectedRoot(result.root) ? CURRENT_PROJECT_DESCRIPTION : undefined;
		this.tooltip = result.root;
		this.iconPath = new vscode.ThemeIcon('repo');
		this.contextValue = 'artifactsProject';
	}
}

class SectionItem extends vscode.TreeItem {
	readonly projectRoot: string;

	constructor(
		label: string,
		count: number,
		icon: string,
		public readonly sectionId: string,
		public readonly result: ProjectArtifacts
	) {
		super(
			label,
			count > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None
		);
		this.projectRoot = result.root;
		this.description = count > 0 ? String(count) : undefined;
		this.iconPath = new vscode.ThemeIcon(icon);
		this.contextValue = 'artifactsSection';
	}
}

class FolderGroupItem extends vscode.TreeItem {
	constructor(
		public readonly folderPath: string,
		label: string,
		public readonly children: ArtifactTreeItem[],
		projectRoot: string
	) {
		super(label, vscode.TreeItemCollapsibleState.Expanded);
		this.resourceUri = vscode.Uri.file(path.join(projectRoot, folderPath));
		this.contextValue = 'artifactsFolderGroup';
	}
}

class ArtifactItem extends vscode.TreeItem {
	readonly openTargetUri: vscode.Uri;

	constructor(
		public readonly artifactType: string,
		public readonly uri: vscode.Uri,
		label: string,
		relativePath: string,
		icon: string,
		_isBinary: boolean,
		openTargetUri: vscode.Uri,
		public readonly projectRoot: string,
		parentDirDescription?: string,
		format?: SourceFormat
	) {
		super(label, vscode.TreeItemCollapsibleState.None);
		this.openTargetUri = openTargetUri;
		this.iconPath = new vscode.ThemeIcon(icon);
		this.resourceUri = uri;
		const tooltipMd = new vscode.MarkdownString(undefined, true);
		tooltipMd.appendCodeblock(relativePath, 'plaintext');
		if (parentDirDescription) {
			tooltipMd.appendMarkdown(`\n_Родитель: ${parentDirDescription}_`);
		}
		if (format === 'edt') {
			tooltipMd.appendMarkdown('\n_Проект EDT_');
		}
		this.tooltip = tooltipMd;
		const marks = [parentDirDescription, format === 'edt' ? 'EDT' : undefined].filter((mark) => mark);
		this.description = marks.length > 0 ? marks.join(' · ') : undefined;
		this.contextValue = `artifacts${artifactType.charAt(0).toUpperCase()}${artifactType.slice(1)}${_isBinary ? 'Binary' : 'Source'}`;
		this.command = {
			command: 'vscode.open',
			title: 'Открыть',
			arguments: [openTargetUri],
		};
	}
}

// ---------------------------------------------------------------------------
// Registration & feature commands
// ---------------------------------------------------------------------------

export interface ArtifactsViewRegistration {
	artifactsProvider: ProjectArtifactsTreeDataProvider;
	artifactsTreeView: vscode.TreeView<vscode.TreeItem>;
}

export function registerArtifactsView(context: vscode.ExtensionContext): ArtifactsViewRegistration {
	const artifactsProvider = new ProjectArtifactsTreeDataProvider(context);
	const artifactsTreeView = vscode.window.createTreeView('1c-agy-tools-artifacts', {
		treeDataProvider: artifactsProvider,
		showCollapseAll: true,
	});
	artifactsProvider.setTreeView(artifactsTreeView);
	context.subscriptions.push(artifactsTreeView, artifactsProvider);
	return { artifactsProvider, artifactsTreeView };
}

export interface RegisterArtifactsFeatureParams {
	artifactsProvider: ProjectArtifactsTreeDataProvider;
	isProjectRef: { current: boolean };
	showNot1CProjectMessage: () => void;
}

export interface RegisterArtifactsFeatureResult {
	disposables: vscode.Disposable[];
	refreshFromSettingsChange: () => void;
}

export function registerArtifactsFeature(
	params: RegisterArtifactsFeatureParams
): RegisterArtifactsFeatureResult {
	const { artifactsProvider, isProjectRef, showNot1CProjectMessage } = params;

	const debounce = { timer: undefined as ReturnType<typeof setTimeout> | undefined };
	const scheduleRefresh = (): void => {
		if (!isProjectRef.current) {
			return;
		}
		if (debounce.timer) {
			clearTimeout(debounce.timer);
		}
		debounce.timer = setTimeout(() => {
			debounce.timer = undefined;
			void artifactsProvider.refresh();
		}, 1000);
	};

	const artifactPatterns = ['**/*.cf', '**/*.cfe', '**/*.epf', '**/*.erf'];
	const artifactWatchers = artifactPatterns.flatMap((pattern) => {
		const watcher = vscode.workspace.createFileSystemWatcher(pattern);
		return [
			watcher.onDidCreate(scheduleRefresh),
			watcher.onDidDelete(scheduleRefresh),
			watcher,
		];
	});
	const layoutSubscription = onDidChangeProjectLayout(scheduleRefresh);
	const projectsSubscription = onDidChangeProjects(scheduleRefresh);
	const currentProjectSubscription = onDidChangeCurrentProject(() => {
		if (isProjectRef.current) {
			artifactsProvider.onCurrentProjectChanged();
		}
	});

	const artifactsRefreshCommand = vscode.commands.registerCommand('1c-agy-tools.artifacts.refresh', async () => {
		if (!isProjectRef.current) {
			showNot1CProjectMessage();
			return;
		}
		await artifactsProvider.refresh();
		log.debug('Дерево артефактов обновлено');
		notifyQuiet('Дерево артефактов обновлено');
	});

	const currentMode = artifactsProvider.getViewMode();
	void vscode.commands.executeCommand('setContext', '1c-agy-tools.artifacts.viewAsList', currentMode === 'list');

	const artifactsViewAsListCommand = vscode.commands.registerCommand('1c-agy-tools.artifacts.viewAsList', async () => {
		await artifactsProvider.setViewMode('list');
	});

	const artifactsViewByFolderCommand = vscode.commands.registerCommand(
		'1c-agy-tools.artifacts.viewByFolder',
		async () => {
			await artifactsProvider.setViewMode('folder');
		}
	);

	const debounceDispose: vscode.Disposable = {
		dispose: () => {
			if (debounce.timer) {
				clearTimeout(debounce.timer);
				debounce.timer = undefined;
			}
		},
	};

	return {
		disposables: [
			...artifactWatchers,
			layoutSubscription,
			projectsSubscription,
			currentProjectSubscription,
			debounceDispose,
			artifactsRefreshCommand,
			artifactsViewAsListCommand,
			artifactsViewByFolderCommand,
		],
		refreshFromSettingsChange: () => {
			void artifactsProvider.refresh();
		},
	};
}
