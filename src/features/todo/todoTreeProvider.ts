/**
 * Нативный `TreeDataProvider` и регистрация панели «1С: Список дел»
 * с `AbortController` на смене проекта и 9 литеральными командами (`0 *Sync(` вызовов).
 *
 * @module todo/todoTreeProvider
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	onDidChangeCurrentProject,
	onDidChangeProjects,
	projectScanRoots,
} from '../../shared/workspace/activeProjectState';
import { directoryKey } from '../../shared/workspace/layoutScanner';
import { sameProjectRoot, type ProjectScanRoot } from '../../shared/workspace/projectDiscovery';
import {
	CURRENT_PROJECT_DESCRIPTION,
	isOutsideScanRoot,
	isSelectedRoot,
	projectLabel,
	projectRelativePath,
	sameScanRoots,
	selectedFirst,
} from '../artifacts/artifactsCore';
import {
	clearTodoCache,
	compareTodoEntries,
	configuredTodoTags,
	invalidateTodoCacheForUri,
	scanTodoDocument,
	scanTodoPaths,
	scanWorkspaceForTodos,
	type TodoEntry,
	type TodoPathChange,
	type TodoScanResult,
} from './todoEngine';

const STATE_KEYS = {
	groupByFile: '1c-agy-tools.todo.groupByHierarchy',
	filterTags: '1c-agy-tools.todo.filterTags',
	filterScope: '1c-agy-tools.todo.filterScope',
} as const;

export type FilterScope = 'all' | 'currentFile' | 'md' | 'bsl' | 'feature';

const MAX_LINE_PREVIEW_LEN = 80;
const PENDING_DELAY_MS = 300;

const SCOPE_EXTENSION: Record<Exclude<FilterScope, 'all' | 'currentFile'>, string> = {
	md: '.md',
	bsl: '.bsl',
	feature: '.feature',
};

const TAG_ICON_COLORS: Record<string, string> = {
	FIXME: 'editorError.foreground',
	BUG: 'editorError.foreground',
	XXX: 'editorWarning.foreground',
	HACK: 'editorWarning.foreground',
};

const MESSAGE_LOADING = 'Идёт поиск';
const MESSAGE_EMPTY = 'Нет дел';
const MESSAGE_EMPTY_FILTERED = 'Нет дел под текущими отборами';
const MESSAGE_NO_WORKSPACE = 'Откройте папку проекта';

function underAny(file: string, keys: ReadonlySet<string>): boolean {
	if (keys.size === 0) {
		return false;
	}
	for (let current = path.resolve(file); ; current = path.dirname(current)) {
		if (keys.has(directoryKey(current))) {
			return true;
		}
		if (path.dirname(current) === current) {
			return false;
		}
	}
}

function getIconForTag(tag: string): vscode.ThemeIcon {
	const colorId = TAG_ICON_COLORS[tag] ?? 'editorInfo.foreground';
	return new vscode.ThemeIcon('primitive-dot', new vscode.ThemeColor(colorId));
}

function pluralPoints(count: number): string {
	if (count === 1) {
		return 'пункт';
	}
	if (count >= 2 && count <= 4) {
		return 'пункта';
	}
	return 'пунктов';
}

export type TodoNode =
	| { kind: 'root' }
	| { kind: 'project'; root: string; entries: TodoEntry[] }
	| { kind: 'file'; path: string; entries: TodoEntry[] }
	| { kind: 'entry'; entry: TodoEntry; tableMode?: boolean };

export function isTodoEntryNode(node: TodoNode | undefined): node is { kind: 'entry'; entry: TodoEntry } {
	return node?.kind === 'entry';
}

export class TodoPanelTreeDataProvider implements vscode.TreeDataProvider<TodoNode>, vscode.Disposable {
	private readonly _onDidChangeTreeData = new vscode.EventEmitter<TodoNode | undefined | null | void>();
	readonly onDidChangeTreeData: vscode.Event<TodoNode | undefined | null | void> =
		this._onDidChangeTreeData.event;

	private _entries: TodoEntry[] = [];
	private _roots: string[] = [];
	private _didInitialLoad = false;
	private _isScanning = false;
	private _disposed = false;
	private _lastFilteredCount = 0;
	private _treeView: vscode.TreeView<TodoNode> | undefined;
	private _refreshPromise: Promise<void> | null = null;
	private _rescanRequested = false;
	private _scanAbort: AbortController | undefined;
	private readonly _pending = new Map<string, TodoPathChange>();
	private _pendingTimer: ReturnType<typeof setTimeout> | undefined;
	private _applyingPending = false;

	constructor(
		private readonly _context: vscode.ExtensionContext,
		private readonly _scan: (signal?: AbortSignal) => Promise<TodoScanResult> = (signal) =>
			scanWorkspaceForTodos(undefined, signal),
		private readonly _scanRoots: () => ProjectScanRoot[] = projectScanRoots
	) {}

	setTreeView(treeView: vscode.TreeView<TodoNode>): void {
		this._treeView = treeView;
		this._updateViewTitle();
	}

	getLastFilteredCount(): number {
		return this._lastFilteredCount;
	}

	private _updateViewTitle(): void {
		if (this._treeView) {
			this._treeView.title = '1С: Список дел';
		}
	}

	private _setViewState(message: string | undefined, count: number): void {
		if (!this._treeView) {
			return;
		}
		this._treeView.message = message;
		this._treeView.badge = count > 0
			? { value: count, tooltip: `${count} ${pluralPoints(count)}` }
			: undefined;
	}

	private _hasActiveFilters(): boolean {
		const tags = this._context.globalState.get<string[]>(STATE_KEYS.filterTags);
		const scope = this._context.globalState.get<FilterScope>(STATE_KEYS.filterScope);
		return (tags?.length ?? 0) > 0 || (scope !== undefined && scope !== 'all');
	}

	projectsChanged(): void {
		if (this._didInitialLoad) {
			this._scanAbort?.abort();
			void this.refresh();
		}
	}

	currentProjectChanged(): void {
		if (!this._didInitialLoad) {
			return;
		}
		if (sameScanRoots(this._roots, this._scanRoots())) {
			this._fireChange();
			return;
		}
		this._scanAbort?.abort();
		void this.refresh();
	}

	refresh(): Promise<void> {
		this._rescanRequested = true;
		this._refreshPromise ??= this._doRefresh();
		return this._refreshPromise;
	}

	private async _doRefresh(): Promise<void> {
		this._isScanning = true;
		if (this._entries.length === 0) {
			this._fireChange();
		}
		try {
			while (this._rescanRequested && !this._disposed) {
				this._rescanRequested = false;
				this._pending.clear();
				const controller = new AbortController();
				this._scanAbort = controller;
				const result = await this._scan(controller.signal);
				if (this._disposed) {
					return;
				}
				if (this._rescanRequested && !sameScanRoots(result.roots, this._scanRoots())) {
					continue;
				}
				this._entries = result.entries;
				this._roots = result.roots;
				this._didInitialLoad = true;
				this._showCount();
			}
		} finally {
			this._scanAbort = undefined;
			this._isScanning = false;
			this._refreshPromise = null;
		}
		if (!this._disposed) {
			this._fireChange();
			this._schedulePending();
		}
	}

	private _showCount(): void {
		this._lastFilteredCount = this._filterEntries().length;
		this._updateViewTitle();
		this._setViewState(
			this._lastFilteredCount > 0 ? undefined : this._emptyMessage(),
			this._lastFilteredCount
		);
	}

	private _scannedRootOf(file: string, scanRoots: readonly ProjectScanRoot[]): ProjectScanRoot | undefined {
		const scanRoot = scanRoots.find((item) => !isOutsideScanRoot(item, file, []));
		const root = scanRoot && this._roots.find((scanned) => sameProjectRoot(scanned, scanRoot.root));
		return scanRoot && root !== undefined ? { root, excludeDirs: scanRoot.excludeDirs } : undefined;
	}

	documentSaved(document: vscode.TextDocument): void {
		if (this._isScanning) {
			this.pathsChanged([document.uri], false);
			return;
		}
		if (!this._didInitialLoad) {
			return;
		}
		const scanRoot = this._scannedRootOf(document.uri.fsPath, this._scanRoots());
		if (!scanRoot) {
			return;
		}
		const found = scanTodoDocument(scanRoot, document) ?? [];
		const key = document.uri.toString();
		const rest = this._entries.filter((entry) => entry.uri.toString() !== key);
		if (found.length === 0 && rest.length === this._entries.length) {
			return;
		}
		this._entries = [...rest, ...found].sort(compareTodoEntries);
		this._showCount();
		this._fireChange();
	}

	pathsChanged(uris: readonly vscode.Uri[], tree: boolean): void {
		if (!this._didInitialLoad && !this._isScanning) {
			return;
		}
		for (const uri of uris) {
			if (uri.scheme !== 'file') {
				continue;
			}
			const key = directoryKey(uri.fsPath);
			this._pending.set(key, { uri, tree: tree || (this._pending.get(key)?.tree ?? false) });
		}
		this._schedulePending();
	}

	dispose(): void {
		this._disposed = true;
		this._scanAbort?.abort();
		this._scanAbort = undefined;
		if (this._pendingTimer) {
			clearTimeout(this._pendingTimer);
			this._pendingTimer = undefined;
		}
		this._pending.clear();
		this._onDidChangeTreeData.dispose();
	}

	private _schedulePending(): void {
		if (this._disposed || this._pending.size === 0 || this._pendingTimer || this._applyingPending || this._isScanning) {
			return;
		}
		this._pendingTimer = setTimeout(() => {
			this._pendingTimer = undefined;
			void this._applyPending();
		}, PENDING_DELAY_MS);
	}

	private async _applyPending(): Promise<void> {
		if (this._disposed || this._isScanning || this._applyingPending) {
			return;
		}
		this._applyingPending = true;
		try {
			const changes = [...this._pending.values()];
			this._pending.clear();
			const found = await this._scanChanges(changes);
			if (!this._disposed && !this._isScanning) {
				this._replaceUnder(changes, found);
			}
		} finally {
			this._applyingPending = false;
		}
		this._schedulePending();
	}

	private async _scanChanges(changes: readonly TodoPathChange[]): Promise<TodoEntry[]> {
		const scanRoots = this._scanRoots();
		const byRoot = new Map<string, { scanRoot: ProjectScanRoot; changes: TodoPathChange[] }>();
		for (const change of changes) {
			const scanRoot = this._scannedRootOf(change.uri.fsPath, scanRoots);
			if (scanRoot) {
				const group = byRoot.get(scanRoot.root) ?? { scanRoot, changes: [] };
				group.changes.push(change);
				byRoot.set(scanRoot.root, group);
			}
		}
		const found: TodoEntry[] = [];
		for (const { scanRoot, changes: rootChanges } of byRoot.values()) {
			const trees = new Set(rootChanges.filter((change) => change.tree).map((change) => directoryKey(change.uri.fsPath)));
			const own = rootChanges.filter((change) => !underAny(path.dirname(change.uri.fsPath), trees));
			found.push(...(await scanTodoPaths(scanRoot, own)));
		}
		return found;
	}

	private _replaceUnder(changes: readonly TodoPathChange[], found: readonly TodoEntry[]): void {
		const files = new Set(changes.map((change) => directoryKey(change.uri.fsPath)));
		const trees = new Set(changes.filter((change) => change.tree).map((change) => directoryKey(change.uri.fsPath)));
		const rest = this._entries.filter(
			(entry) => !files.has(directoryKey(entry.uri.fsPath)) && !underAny(entry.uri.fsPath, trees)
		);
		if (found.length === 0 && rest.length === this._entries.length) {
			return;
		}
		this._entries = [...rest, ...found].sort(compareTodoEntries);
		this._showCount();
		this._fireChange();
	}

	getChildren(node?: TodoNode): TodoNode[] {
		if (!node || node.kind === 'root') {
			return this._getRootChildren();
		}
		if (node.kind === 'project') {
			return this._buildNodesFromEntries(node.entries);
		}
		if (node.kind === 'file') {
			return node.entries.map((entry) => ({ kind: 'entry' as const, entry, tableMode: false }));
		}
		return [];
	}

	private _emptyMessage(): string {
		if (this._roots.length === 0) {
			return MESSAGE_NO_WORKSPACE;
		}
		return this._hasActiveFilters() ? MESSAGE_EMPTY_FILTERED : MESSAGE_EMPTY;
	}

	private _getRootChildren(): TodoNode[] {
		this._updateViewTitle();

		if (!this._didInitialLoad) {
			this._didInitialLoad = true;
			void this.refresh();
			this._setViewState(MESSAGE_LOADING, 0);
			return [];
		}

		if (this._isScanning && this._entries.length === 0) {
			this._setViewState(MESSAGE_LOADING, 0);
			return [];
		}

		const filtered = this._filterEntries();
		if (this._entries.length === 0 || filtered.length === 0) {
			this._lastFilteredCount = 0;
			this._setViewState(this._emptyMessage(), 0);
			return [];
		}

		this._lastFilteredCount = filtered.length;
		this._setViewState(undefined, filtered.length);
		return this._roots.length > 1
			? this._buildProjectNodes(filtered)
			: this._buildNodesFromEntries(filtered);
	}

	private _buildProjectNodes(entries: TodoEntry[]): TodoNode[] {
		const byRoot = new Map<string, TodoEntry[]>();
		for (const entry of entries) {
			const list = byRoot.get(entry.root) ?? [];
			list.push(entry);
			byRoot.set(entry.root, list);
		}
		return selectedFirst(this._roots, (root) => root)
			.filter((root) => byRoot.has(root))
			.map((root) => ({ kind: 'project' as const, root, entries: byRoot.get(root) ?? [] }));
	}

	private _buildNodesFromEntries(entries: TodoEntry[]): TodoNode[] {
		const groupBy = this._context.globalState.get<boolean>(STATE_KEYS.groupByFile) ?? true;
		if (!groupBy) {
			return entries.map((entry) => ({ kind: 'entry' as const, entry, tableMode: true }));
		}
		const byPath = new Map<string, TodoEntry[]>();
		for (const entry of entries) {
			const rel = this._relPath(entry);
			const list = byPath.get(rel) ?? [];
			list.push(entry);
			byPath.set(rel, list);
		}
		return Array.from(byPath.entries())
			.sort((a, b) => a[0].localeCompare(b[0]))
			.map(([filePath, fileEntries]) => ({ kind: 'file' as const, path: filePath, entries: fileEntries }));
	}

	private _filterEntries(): TodoEntry[] {
		let list = this._entries;
		const filterTags = this._context.globalState.get<string[]>(STATE_KEYS.filterTags);
		if (filterTags?.length) {
			const set = new Set(filterTags.map((t) => t.toUpperCase()));
			list = list.filter((e) => set.has(e.tag));
		}
		const scope = this._context.globalState.get<FilterScope>(STATE_KEYS.filterScope) ?? 'all';
		if (scope === 'all') {
			return list;
		}
		if (scope === 'currentFile') {
			const activeUri = vscode.window.activeTextEditor?.document.uri.toString();
			return activeUri ? list.filter((e) => e.uri.toString() === activeUri) : [];
		}
		const ext = SCOPE_EXTENSION[scope] ?? '';
		return list.filter((e) => e.uri.fsPath.toLowerCase().endsWith(ext));
	}

	private _fireChange(): void {
		this._onDidChangeTreeData.fire(undefined);
	}

	private _relPath(entry: TodoEntry): string {
		return projectRelativePath(entry.root, entry.uri.fsPath);
	}

	private _fileLabel(filePath: string): { fileName: string; dirPath: string } {
		const sep = filePath.includes('/') ? '/' : '\\';
		const parts = filePath.split(sep);
		const fileName = parts.at(-1) ?? filePath;
		const lastSep = filePath.lastIndexOf(sep);
		const dirPath = lastSep <= 0 ? '' : filePath.slice(0, lastSep);
		return { fileName, dirPath };
	}

	getTreeItem(node: TodoNode): vscode.TreeItem {
		if (node.kind === 'root') {
			return new vscode.TreeItem('', vscode.TreeItemCollapsibleState.None);
		}
		if (node.kind === 'project') {
			const count = node.entries.length;
			const item = new vscode.TreeItem(projectLabel(node.root), vscode.TreeItemCollapsibleState.Expanded);
			item.contextValue = 'todoProject';
			item.description = isSelectedRoot(node.root) ? CURRENT_PROJECT_DESCRIPTION : undefined;
			item.iconPath = new vscode.ThemeIcon('repo');
			item.tooltip = `${node.root}: ${count} ${pluralPoints(count)}`;
			return item;
		}
		if (node.kind === 'file') {
			const count = node.entries.length;
			const { fileName, dirPath } = this._fileLabel(node.path);
			const label = dirPath ? `${fileName} ${dirPath}` : fileName;
			const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
			item.contextValue = 'todoFile';
			item.description = String(count);
			item.iconPath = new vscode.ThemeIcon('symbol-file');
			item.tooltip = `${node.path}: ${count} ${pluralPoints(count)}`;
			return item;
		}
		const e = node.entry;
		const pathStr = this._relPath(e);
		const lineContent = (e.lineContent ?? e.message ?? '').trimStart();
		const msgCol = lineContent.length > MAX_LINE_PREVIEW_LEN
			? `${lineContent.slice(0, MAX_LINE_PREVIEW_LEN)}…`
			: lineContent;
		const locationStr = `стр. ${e.line}`;
		const isTable = node.tableMode === true;
		const item = new vscode.TreeItem(msgCol, vscode.TreeItemCollapsibleState.None);
		item.contextValue = 'todoEntry';
		item.description = isTable ? `${pathStr}  ${locationStr}` : locationStr;
		item.iconPath = getIconForTag(e.tag);
		item.tooltip = `${pathStr}, строка ${e.line}`;
		item.command = {
			command: '1c-agy-tools.todo.openLocation',
			title: 'Перейти',
			arguments: [e.uri.toString(), e.line],
		};
		return item;
	}

	getGroupByFile(): boolean {
		return this._context.globalState.get<boolean>(STATE_KEYS.groupByFile) ?? true;
	}

	async setGroupByFile(value: boolean): Promise<void> {
		await this._context.globalState.update(STATE_KEYS.groupByFile, value);
		this._fireChange();
	}

	getFilterTags(): string[] | undefined {
		return this._context.globalState.get<string[]>(STATE_KEYS.filterTags);
	}

	async setFilterTags(tags: string[] | null): Promise<void> {
		await this._context.globalState.update(STATE_KEYS.filterTags, tags?.length ? tags : undefined);
		this._fireChange();
	}

	getFilterScope(): FilterScope {
		return this._context.globalState.get<FilterScope>(STATE_KEYS.filterScope) ?? 'all';
	}

	async setFilterScope(scope: FilterScope): Promise<void> {
		await this._context.globalState.update(STATE_KEYS.filterScope, scope === 'all' ? undefined : scope);
		this._fireChange();
	}

	async clearAllFilters(): Promise<void> {
		await this._context.globalState.update(STATE_KEYS.filterTags, undefined);
		await this._context.globalState.update(STATE_KEYS.filterScope, undefined);
		this._fireChange();
	}

	refreshView(): void {
		this._fireChange();
	}
}

// ---------------------------------------------------------------------------
// View & feature registration
// ---------------------------------------------------------------------------

export interface TodoViewRegistration {
	todoPanelProvider: TodoPanelTreeDataProvider;
	todoTreeView: vscode.TreeView<TodoNode>;
}

export function registerTodoView(context: vscode.ExtensionContext): TodoViewRegistration {
	const todoPanelProvider = new TodoPanelTreeDataProvider(context);
	const todoTreeView = vscode.window.createTreeView('1c-agy-tools-todo-list', {
		treeDataProvider: todoPanelProvider,
		showCollapseAll: true,
	});
	todoPanelProvider.setTreeView(todoTreeView);
	context.subscriptions.push(todoTreeView);
	return { todoPanelProvider, todoTreeView };
}

export interface RegisterTodoFeatureParams {
	todoPanelProvider: TodoPanelTreeDataProvider;
	isProjectRef: { current: boolean };
}

export function registerTodoFeature(params: RegisterTodoFeatureParams): vscode.Disposable[] {
	const { todoPanelProvider, isProjectRef } = params;

	const todoOpenLocationCommand = vscode.commands.registerCommand(
		'1c-agy-tools.todo.openLocation',
		async (uriArg: string | vscode.Uri, line: number) => {
			const uri = typeof uriArg === 'string' ? vscode.Uri.parse(uriArg) : uriArg;
			const doc = await vscode.workspace.openTextDocument(uri);
			const lineIndex = Math.max(0, (line ?? 1) - 1);
			const range = new vscode.Range(lineIndex, 0, lineIndex, 0);
			await vscode.window.showTextDocument(doc, { selection: range, preview: false });
		}
	);

	const todoShowPanelCommand = vscode.commands.registerCommand('1c-agy-tools.todo.showPanel', async () => {
		await vscode.commands.executeCommand('workbench.view.extension.1c-agy-tools-todo');
		await todoPanelProvider.refresh();
	});

	const todoRefreshCommand = vscode.commands.registerCommand('1c-agy-tools.todo.refresh', async () => {
		await todoPanelProvider.refresh();
	});

	const todoGroupByHierarchyKey = '1c-agy-tools.todo.groupByHierarchy';
	const updateTodoGroupByContext = (): void => {
		void vscode.commands.executeCommand('setContext', todoGroupByHierarchyKey, todoPanelProvider.getGroupByFile());
	};

	const todoToggleGroupByCommand = vscode.commands.registerCommand('1c-agy-tools.todo.toggleGroupBy', async () => {
		await todoPanelProvider.setGroupByFile(!todoPanelProvider.getGroupByFile());
		updateTodoGroupByContext();
	});

	const todoViewAsListCommand = vscode.commands.registerCommand('1c-agy-tools.todo.viewAsList', async () => {
		await todoPanelProvider.setGroupByFile(false);
		updateTodoGroupByContext();
	});

	const todoViewAsHierarchyCommand = vscode.commands.registerCommand(
		'1c-agy-tools.todo.viewAsHierarchy',
		async () => {
			await todoPanelProvider.setGroupByFile(true);
			updateTodoGroupByContext();
		}
	);

	const todoClearFilterCommand = vscode.commands.registerCommand('1c-agy-tools.todo.clearFilter', async () => {
		await todoPanelProvider.clearAllFilters();
	});

	type ScopeQuickPickItem = vscode.QuickPickItem & { scope: FilterScope };
	type TagQuickPickItem = vscode.QuickPickItem & { tag: string };
	const scopeItems: ScopeQuickPickItem[] = [
		{ label: '$(folder-opened)  Весь проект', description: 'Все файлы по маске сканирования', scope: 'all' },
		{ label: '$(file-text)  Текущий открытый файл', description: 'Только дела в активном редакторе', scope: 'currentFile' },
		{ label: '$(markdown)  Markdown', description: 'Файлы .md', scope: 'md' },
		{ label: '$(code)  BSL', description: 'Модули .bsl', scope: 'bsl' },
		{ label: '$(beaker)  Feature', description: 'Сценарии Gherkin .feature', scope: 'feature' },
	];

	const todoFilterByScopeCommand = vscode.commands.registerCommand('1c-agy-tools.todo.filterByScope', async () => {
		const tags = configuredTodoTags(projectScanRoots().map((scanRoot) => scanRoot.root));
		const scopeSet = new Set(scopeItems.map((i) => i.scope));
		const tagItems: TagQuickPickItem[] = tags.map((tag) => ({
			label: `$(tag)  ${tag}`,
			description: '',
			tag,
		}));
		const items: Array<ScopeQuickPickItem | TagQuickPickItem | vscode.QuickPickItem> = [
			{ label: 'Область', kind: vscode.QuickPickItemKind.Separator },
			scopeItems[0],
			scopeItems[1],
			{ label: 'По типу файла', kind: vscode.QuickPickItemKind.Separator },
			...scopeItems.slice(2),
			{ label: 'Теги', kind: vscode.QuickPickItemKind.Separator },
			...tagItems,
		];
		const chosen = await vscode.window.showQuickPick(items, {
			title: 'Список дел: область или тег',
			placeHolder: 'Выберите одну область, тип файла или один тег',
			matchOnDescription: true,
		});
		if (chosen === undefined) {
			return;
		}
		if ('scope' in chosen && scopeSet.has(chosen.scope)) {
			await todoPanelProvider.setFilterScope(chosen.scope);
			await todoPanelProvider.setFilterTags(null);
		} else if ('tag' in chosen) {
			await todoPanelProvider.setFilterScope('all');
			await todoPanelProvider.setFilterTags([chosen.tag]);
		}
	});

	const todoFilterByTagCommand = vscode.commands.registerCommand('1c-agy-tools.todo.filterByTag', async () => {
		await vscode.commands.executeCommand('1c-agy-tools.todo.filterByScope');
	});

	const onTodoActiveEditorChange = vscode.window.onDidChangeActiveTextEditor(() => {
		if (todoPanelProvider.getFilterScope() === 'currentFile') {
			todoPanelProvider.refreshView();
		}
	});

	const onTodoRelevantSave = vscode.workspace.onDidSaveTextDocument((doc) => {
		if (doc.uri.scheme === 'file') {
			invalidateTodoCacheForUri(doc.uri);
		}
		if (isProjectRef.current && doc.uri.scheme === 'file') {
			todoPanelProvider.documentSaved(doc);
		}
	});

	const pathsChanged = (uris: readonly vscode.Uri[], tree: boolean): void => {
		for (const uri of uris) {
			if (uri.scheme === 'file') {
				invalidateTodoCacheForUri(uri);
			}
		}
		if (isProjectRef.current) {
			todoPanelProvider.pathsChanged(uris, tree);
		}
	};

	const todoFilesWatcher = vscode.workspace.createFileSystemWatcher('**/*');
	const onTodoFileCreate = todoFilesWatcher.onDidCreate((uri) => pathsChanged([uri], true));
	const onTodoFileChange = todoFilesWatcher.onDidChange((uri) => pathsChanged([uri], false));
	const onTodoFileDelete = todoFilesWatcher.onDidDelete((uri) => pathsChanged([uri], true));
	const onTodoFilesCreate = vscode.workspace.onDidCreateFiles((event) => pathsChanged(event.files, true));
	const onTodoFilesDelete = vscode.workspace.onDidDeleteFiles((event) => pathsChanged(event.files, true));
	const onTodoFilesRename = vscode.workspace.onDidRenameFiles((event) =>
		pathsChanged(event.files.flatMap((file) => [file.oldUri, file.newUri]), true)
	);

	const onTodoConfigChange = vscode.workspace.onDidChangeConfiguration((event) => {
		if (event.affectsConfiguration('1c-agy-tools.todo')) {
			clearTodoCache();
			if (isProjectRef.current) {
				void todoPanelProvider.refresh();
			}
		}
	});

	const onProjectsChange = onDidChangeProjects(() => todoPanelProvider.projectsChanged());
	const onCurrentProjectChange = onDidChangeCurrentProject(() => todoPanelProvider.currentProjectChanged());

	return [
		todoOpenLocationCommand,
		todoShowPanelCommand,
		todoRefreshCommand,
		todoToggleGroupByCommand,
		todoViewAsListCommand,
		todoViewAsHierarchyCommand,
		todoFilterByTagCommand,
		todoFilterByScopeCommand,
		todoClearFilterCommand,
		todoPanelProvider.onDidChangeTreeData(updateTodoGroupByContext),
		onTodoActiveEditorChange,
		onTodoRelevantSave,
		todoFilesWatcher,
		onTodoFileCreate,
		onTodoFileChange,
		onTodoFileDelete,
		onTodoFilesCreate,
		onTodoFilesDelete,
		onTodoFilesRename,
		onTodoConfigChange,
		onProjectsChange,
		onCurrentProjectChange,
		todoPanelProvider,
	];
}
