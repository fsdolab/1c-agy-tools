/**
 * Webview-навигатор метаданных `1C-AGY Studio` поверх общего `MetadataTreeDataProvider`.
 * Работает без дублирования XML/MDO-парсинга, с ленивой догрузкой состава объектов и
 * синхронной поддержкой поиска, категорий, фильтра подсистем и `revealItem`.
 * @module metadataNavigatorView
 */

import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	buildAgyEngineBadgeMeta,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyEngineBadgeMeta,
} from '../../shared/agyUiTheme';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { projectByRoot } from '../../shared/workspaceProjects';
import {
	NAVIGATOR_CATEGORY_CHIPS,
	NAVIGATOR_SEARCH_MAX_MATCHES,
	buildNavigatorNodeId,
	buildNavigatorQuickActions,
	iconKeyForMetadataNode,
	matchesCategoryChip,
	resolveCategoryForMetadataNode,
	type NavigatorCategoryChipId,
	type NavigatorNodeKind,
} from './metadataNavigatorCore';
import {
	computeSubsystemFilter,
	loadSubsystemTrees,
	type SubsystemFilterOptions,
	type SubsystemNode,
} from './metadataSubsystemFilter';
import {
	MetadataErrorTreeItem,
	MetadataLeafTreeItem,
	MetadataMdGroupTreeItem,
	MetadataMdSubgroupTreeItem,
	MetadataNoticeTreeItem,
	MetadataObjectNodeTreeItem,
	MetadataObjectSectionTreeItem,
	MetadataSourceNoteTreeItem,
	MetadataSourceTreeItem,
	MetadataSubsystemChildTreeItem,
	childNodeSupport,
	type MetadataTreeDataProvider,
	type NavigatorSearchSourceMatch,
} from './metadataTreeView';
import { isAdopted } from './objectBelonging';
import {
	OneScriptGroupTreeItem,
	OneScriptMemberTreeItem,
	OneScriptTaskTreeItem,
	OneScriptTasksGroupTreeItem,
} from './oneScriptPackageTree';

export const METADATA_NAVIGATOR_VIEW_ID = '1c-agy-tools-metadata-navigator';

interface SubsystemTreeNodeDto {
	readonly key: string;
	readonly name: string;
	readonly children: SubsystemTreeNodeDto[];
}

interface MutableNavigatorNodeDto {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly tooltip?: string;
	readonly nodeKind: NavigatorNodeKind;
	readonly category: NavigatorCategoryChipId;
	readonly objectType?: string;
	readonly iconKey: string;
	readonly badge?: string;
	readonly count?: number;
	hasChildren: boolean;
	readonly expanded: boolean;
	childrenLoaded: boolean;
	children?: MutableNavigatorNodeDto[];
	readonly contextTokens: readonly string[];
	readonly quickActions: ReturnType<typeof buildNavigatorQuickActions>;
	readonly defaultCommand?: string;
	readonly isAdopted?: boolean;
	readonly support?: 'locked' | 'editable';
}

interface NodeContextMeta {
	readonly sourceKind?: string;
	readonly ownerCategory?: NavigatorCategoryChipId;
}

const VALID_CATEGORY_CHIPS = new Set<string>(NAVIGATOR_CATEGORY_CHIPS.map((c) => c.id));

function isCategoryChipId(value: unknown): value is NavigatorCategoryChipId {
	return typeof value === 'string' && VALID_CATEGORY_CHIPS.has(value);
}

function treeItemLabel(item: vscode.TreeItem): string {
	if (typeof item.label === 'string') {
		return item.label;
	}
	if (item.label && typeof item.label === 'object') {
		return item.label.label;
	}
	return '';
}

function treeItemTooltip(item: vscode.TreeItem): string | undefined {
	if (typeof item.tooltip === 'string') {
		return item.tooltip;
	}
	if (item.tooltip && typeof item.tooltip === 'object' && 'value' in item.tooltip) {
		return item.tooltip.value;
	}
	return undefined;
}

function treeItemDescription(item: vscode.TreeItem): string | undefined {
	return typeof item.description === 'string' && item.description.length > 0 ? item.description : undefined;
}

function splitContextTokens(contextValue: string | undefined): string[] {
	if (!contextValue) {
		return [];
	}
	return contextValue
		.trim()
		.split(/\s+/)
		.filter((t) => t.length > 0);
}

function toWebviewSubsystemNodes(nodes: readonly SubsystemNode[]): SubsystemTreeNodeDto[] {
	return [...nodes]
		.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
		.map((node) => ({
			key: node.xmlPath,
			name: node.name,
			children: toWebviewSubsystemNodes(node.children),
		}));
}

function parseSectionLabel(rawLabel: string): { label: string; count?: number } {
	const match = /^(.*)\s+\((\d+)\)$/.exec(rawLabel);
	if (!match) {
		return { label: rawLabel };
	}
	return { label: match[1], count: Number(match[2]) };
}

function topLevelExpansionId(item: vscode.TreeItem): string | undefined {
	if (item instanceof MetadataSourceTreeItem) {
		return item.sourceId;
	}
	if (item instanceof OneScriptGroupTreeItem || item instanceof OneScriptTasksGroupTreeItem) {
		return item.expansionId;
	}
	return undefined;
}

export class MetadataNavigatorViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private _view: vscode.WebviewView | undefined;
	private readonly _disposables: vscode.Disposable[] = [];
	private readonly _onDidChangeSelection = new vscode.EventEmitter<vscode.TreeItem | undefined>();
	readonly onDidChangeSelection = this._onDidChangeSelection.event;

	private _itemsById = new Map<string, vscode.TreeItem>();
	private _idByItem = new WeakMap<vscode.TreeItem, string>();
	private _dtoById = new Map<string, MutableNavigatorNodeDto>();
	private _metaById = new Map<string, NodeContextMeta>();
	private _sourceById = new Map<string, MetadataSourceTreeItem>();
	private _expandedIds = new Set<string>();
	private _seededTopLevelIds = new Set<string>();
	private _selectedId: string | undefined;
	private _categoryChip: NavigatorCategoryChipId = 'all';
	private _subsystemCheckedPaths = new Set<string>();
	private _subsystemOptions: SubsystemFilterOptions = { includeNested: true, includeParents: false };
	private _subsystemRoots: SubsystemNode[] = [];
	private _subsystemsLoading: Promise<void> | undefined;
	private _subsystemsReloadRequested = false;

	private _nodes: MutableNavigatorNodeDto[] = [];
	private _totalObjects = 0;
	private _isOneScript = false;
	private _syncGeneration = 0;
	private _syncInFlight: Promise<void> | undefined;
	private _syncPending = false;
	private _lastSyncDurationMs = 0;

	constructor(
		private readonly _context: vscode.ExtensionContext,
		private readonly _treeProvider: MetadataTreeDataProvider
	) {
		this._disposables.push(
			this._treeProvider.onDidChangeTreeData(() => {
				void this.syncTreeState();
				if (this._subsystemRoots.length > 0 || this._subsystemsLoading) {
					void this.reloadSubsystems();
				}
			}),
			onDidChangeAnyTheme((uiTheme) => {
				this.postMessage({ type: 'agyThemeChanged', uiTheme });
			})
		);
	}

	get selection(): readonly vscode.TreeItem[] {
		const item = this.selectedItem;
		return item ? [item] : [];
	}

	get selectedItem(): vscode.TreeItem | undefined {
		return this._selectedId ? this._itemsById.get(this._selectedId) : undefined;
	}

	get visible(): boolean {
		return this._view?.visible === true;
	}

	dispose(): void {
		for (const d of this._disposables) {
			d.dispose();
		}
		this._disposables.length = 0;
		this._onDidChangeSelection.dispose();
	}

	async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
		this._view = view;
		view.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this._context.extensionUri, 'resources')],
		};
		view.webview.onDidReceiveMessage((msg: unknown) => {
			void this.handleMessage(msg);
		});
		view.onDidChangeVisibility?.(() => {
			if (view.visible) {
				void this.syncTreeState();
			}
		});
		view.onDidDispose(() => {
			if (this._view === view) {
				this._view = undefined;
			}
		});
		view.webview.html = await this.buildHtml(view.webview);
		void this.syncTreeState();
	}

	focusSearch(): void {
		this.postMessage({ type: 'focusSearch' });
	}

	resetFilters(): void {
		const hadCategory = this._categoryChip !== 'all';
		const hadText = Boolean(this._treeProvider.getTextFilter());
		const hadSubsystem = Boolean(this._treeProvider.getSubsystemFilterCaption()) || this._subsystemCheckedPaths.size > 0;
		this._categoryChip = 'all';
		this._subsystemCheckedPaths.clear();
		this._treeProvider.setTextFilter('');
		this._treeProvider.clearSubsystemFilter();
		if (hadCategory && !hadText && !hadSubsystem) {
			void this.syncTreeState();
		}
	}

	resetForProject(): void {
		this._selectedId = undefined;
		this._expandedIds.clear();
		this._seededTopLevelIds.clear();
		this._subsystemCheckedPaths.clear();
		this._subsystemRoots = [];
		this._categoryChip = 'all';
		this.syncSelectionContextKeys(undefined);
		this._onDidChangeSelection.fire(undefined);
		void this.syncTreeState();
	}

	async revealItem(item: vscode.TreeItem): Promise<void> {
		if (this._itemsById.size === 0) {
			await this.syncTreeState({ silent: true });
		}

		// Если активен чип категории, скрывающий целевой узел, сбрасываем чип на «Все».
		if (this._categoryChip !== 'all' && !this.itemMatchesCategoryChip(item, this._categoryChip)) {
			this._categoryChip = 'all';
		}

		const chain: vscode.TreeItem[] = [];
		let cursor: vscode.TreeItem | undefined = item;
		const visited = new Set<vscode.TreeItem>();
		while (cursor && !visited.has(cursor)) {
			visited.add(cursor);
			chain.unshift(cursor);
			let parent = this._treeProvider.getParent(cursor);
			if (!parent && cursor instanceof MetadataLeafTreeItem) {
				parent = this._sourceById.get(cursor.sourceId);
			}
			cursor = parent;
		}

		for (let i = 0; i < chain.length; i += 1) {
			const current = chain[i];
			const currentId = this._idByItem.get(current);
			if (!currentId) {
				break;
			}
			if (i < chain.length - 1) {
				this._expandedIds.add(currentId);
				const expKey = topLevelExpansionId(current);
				if (expKey !== undefined) {
					this._treeProvider.rememberSourceExpanded(expKey, true);
				}
				const dto = this._dtoById.get(currentId);
				if (dto && !dto.childrenLoaded) {
					await this.loadChildrenIntoDto(currentId, current);
				}
			}
		}

		const targetId = this._idByItem.get(item);
		if (!targetId) {
			await this.syncTreeState();
			return;
		}

		this._selectedId = targetId;
		this.syncSelectionContextKeys(item);
		this._onDidChangeSelection.fire(item);
		this.postMessage({
			type: 'reveal',
			nodeId: targetId,
			nodes: this._nodes,
			expandedIds: this.computeEffectiveExpandedIds(),
			categoryChip: this._categoryChip,
		});
	}

	private itemMatchesCategoryChip(item: vscode.TreeItem, chipId: NavigatorCategoryChipId): boolean {
		if (chipId === 'all') {
			return true;
		}
		const leaf =
			item instanceof MetadataObjectNodeTreeItem || item instanceof MetadataObjectSectionTreeItem
				? item.owner
				: item;
		if (leaf instanceof MetadataLeafTreeItem) {
			const source = this._sourceById.get(leaf.sourceId);
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'object',
				sourceKind: source?.sourceKind,
				objectBelonging: leaf.objectBelonging,
				objectType: leaf.objectType,
				groupId: leaf.groupId,
				subgroupId: leaf.subgroupId,
				contextTokens: leaf.contextValue,
			});
			return matchesCategoryChip(
				{
					category,
					nodeKind: 'object',
					contextTokens: splitContextTokens(leaf.contextValue),
					isAdopted: isAdopted(leaf.objectBelonging),
				},
				chipId
			);
		}
		const id = this._idByItem.get(item);
		const dto = id ? this._dtoById.get(id) : undefined;
		if (dto) {
			return matchesCategoryChip(dto, chipId);
		}
		return true;
	}

	private syncTreeState(options?: { silent?: boolean }): Promise<void> {
		this._syncPending = true;
		if (!this._syncInFlight) {
			this._syncInFlight = this.runSyncLoop(options?.silent === true).finally(() => {
				this._syncInFlight = undefined;
			});
		}
		return this._syncInFlight;
	}

	private async runSyncLoop(initialSilent: boolean): Promise<void> {
		let silent = initialSilent;
		while (this._syncPending) {
			this._syncPending = false;
			await this.performSync(silent);
			silent = false;
		}
	}

	private async performSync(silent: boolean): Promise<void> {
		const generation = ++this._syncGeneration;
		const startMs = performance.now();

		const itemsById = new Map<string, vscode.TreeItem>();
		const idByItem = new WeakMap<vscode.TreeItem, string>();
		const dtoById = new Map<string, MutableNavigatorNodeDto>();
		const metaById = new Map<string, NodeContextMeta>();
		const sourceById = new Map<string, MetadataSourceTreeItem>();
		const searchAutoExpanded = new Set<string>();
		const hasTextFilter = Boolean(this._treeProvider.getTextFilter());

		let totalObjects = 0;
		const rootDtos: MutableNavigatorNodeDto[] = [];
		let roots: vscode.TreeItem[] = [];

		if (hasTextFilter && this._treeProvider.hasMetadataSources()) {
			const searchResult = this._treeProvider.collectNavigatorSearchMatches(NAVIGATOR_SEARCH_MAX_MATCHES);
			if (generation !== this._syncGeneration) {
				return;
			}
			totalObjects = searchResult.totalMatches;
			for (let i = 0; i < searchResult.sources.length; i += 1) {
				const srcDto = this.buildSearchSourceDto(searchResult.sources[i], i, {
					itemsById,
					idByItem,
					dtoById,
					metaById,
					sourceById,
					searchAutoExpanded,
				});
				rootDtos.push(srcDto);
			}
			if (searchResult.truncated) {
				const notice = new MetadataNoticeTreeItem(
					`Показаны первые ${NAVIGATOR_SEARCH_MAX_MATCHES} совпадений — уточните запрос`
				);
				const noticeId = this.uniqueNodeId(undefined, 'notice:search-limit', itemsById);
				itemsById.set(noticeId, notice);
				idByItem.set(notice, noticeId);
				metaById.set(noticeId, {});
				const noticeDto = this.createDto(noticeId, notice, {}, undefined, true);
				dtoById.set(noticeId, noticeDto);
				rootDtos.push(noticeDto);
			}
		} else {
			roots = await this._treeProvider.getChildren(undefined);
			if (generation !== this._syncGeneration) {
				return;
			}

			for (let i = 0; i < roots.length; i += 1) {
				const rootItem = roots[i];
				const dto = await this.buildSkeletonNode(
					rootItem,
					undefined,
					i,
					{},
					{
						itemsById,
						idByItem,
						dtoById,
						metaById,
						sourceById,
						searchAutoExpanded,
						hasTextFilter,
						addObjectCount: (delta) => {
							totalObjects += delta;
						},
					}
				);
				if (generation !== this._syncGeneration) {
					return;
				}
				rootDtos.push(dto);
			}
		}

		// Если ранее пользователь раскрывал конкретные листья/секции, подгрузим их раскрытые ветви,
		// чтобы раскрытое состояние сохранилось и после фильтрации или пересборки.
		await this.restoreExpandedLeafBranches(rootDtos, itemsById, idByItem, dtoById, metaById, generation);
		if (generation !== this._syncGeneration) {
			return;
		}

		this._itemsById = itemsById;
		this._idByItem = idByItem;
		this._dtoById = dtoById;
		this._metaById = metaById;
		this._sourceById = sourceById;
		this._nodes = rootDtos;
		this._totalObjects = totalObjects;
		this._lastSyncDurationMs = Math.max(0, performance.now() - startMs);

		const projectRoot = this._treeProvider.projectRoot;
		const projectKind = projectRoot ? projectByRoot(projectRoot)?.kind : undefined;
		this._isOneScript =
			projectKind === 'onescript' ||
			(roots.some((r) => r instanceof OneScriptGroupTreeItem) &&
				!roots.some((r) => r instanceof MetadataSourceTreeItem && (r.sourceKind === 'main' || r.sourceKind === 'extension')));

		// Если фильтр подсистем был сброшен извне (например, из контекстного меню), очищаем локальные чекбоксы.
		if (!this._treeProvider.getSubsystemFilterCaption() && this._subsystemCheckedPaths.size > 0) {
			this._subsystemCheckedPaths.clear();
		}

		if (this._selectedId && !this._itemsById.has(this._selectedId)) {
			this._selectedId = undefined;
			this.syncSelectionContextKeys(undefined);
			this._onDidChangeSelection.fire(undefined);
		} else if (this._selectedId) {
			this.syncSelectionContextKeys(this._itemsById.get(this._selectedId));
		}

		if (!silent) {
			this.pushState(searchAutoExpanded);
		}
	}

	private async restoreExpandedLeafBranches(
		nodes: readonly MutableNavigatorNodeDto[],
		itemsById: Map<string, vscode.TreeItem>,
		idByItem: WeakMap<vscode.TreeItem, string>,
		dtoById: Map<string, MutableNavigatorNodeDto>,
		metaById: Map<string, NodeContextMeta>,
		generation: number
	): Promise<void> {
		for (const node of nodes) {
			if (generation !== this._syncGeneration) {
				return;
			}
			if (node.childrenLoaded && node.children) {
				await this.restoreExpandedLeafBranches(
					node.children,
					itemsById,
					idByItem,
					dtoById,
					metaById,
					generation
				);
				continue;
			}
			if (!node.hasChildren || !this._expandedIds.has(node.id)) {
				continue;
			}
			const item = itemsById.get(node.id);
			if (!item) {
				continue;
			}
			const children = await this._treeProvider.getChildren(item);
			if (generation !== this._syncGeneration) {
				return;
			}
			const parentMeta = metaById.get(node.id) ?? {};
			const childDtos = children.map((child, idx) =>
				this.registerLazyNode(child, node.id, idx, parentMeta, itemsById, idByItem, dtoById, metaById)
			);
			node.children = childDtos;
			node.childrenLoaded = true;
			node.hasChildren = childDtos.length > 0;
			await this.restoreExpandedLeafBranches(childDtos, itemsById, idByItem, dtoById, metaById, generation);
		}
	}

	private async buildSkeletonNode(
		item: vscode.TreeItem,
		parentId: string | undefined,
		index: number,
		parentMeta: NodeContextMeta,
		acc: {
			itemsById: Map<string, vscode.TreeItem>;
			idByItem: WeakMap<vscode.TreeItem, string>;
			dtoById: Map<string, MutableNavigatorNodeDto>;
			metaById: Map<string, NodeContextMeta>;
			sourceById: Map<string, MetadataSourceTreeItem>;
			searchAutoExpanded: Set<string>;
			hasTextFilter: boolean;
			addObjectCount: (delta: number) => void;
		}
	): Promise<MutableNavigatorNodeDto> {
		const segment = this.segmentForItem(item, index);
		const id = this.uniqueNodeId(parentId, segment, acc.itemsById);
		acc.itemsById.set(id, item);
		acc.idByItem.set(item, id);

		if (item instanceof MetadataSourceTreeItem) {
			acc.sourceById.set(item.sourceId, item);
			if (!this._seededTopLevelIds.has(id)) {
				this._seededTopLevelIds.add(id);
				if (item.collapsibleState === vscode.TreeItemCollapsibleState.Expanded) {
					this._expandedIds.add(id);
				}
			}
		} else if (item instanceof OneScriptGroupTreeItem || item instanceof OneScriptTasksGroupTreeItem) {
			if (!this._seededTopLevelIds.has(id)) {
				this._seededTopLevelIds.add(id);
				if (item.collapsibleState === vscode.TreeItemCollapsibleState.Expanded) {
					this._expandedIds.add(id);
				}
			}
		}

		const isSkeletonContainer =
			item instanceof MetadataSourceTreeItem ||
			item instanceof MetadataMdGroupTreeItem ||
			item instanceof MetadataMdSubgroupTreeItem ||
			item instanceof OneScriptGroupTreeItem ||
			item instanceof OneScriptTasksGroupTreeItem;

		const nextMeta: NodeContextMeta =
			item instanceof MetadataSourceTreeItem
				? { sourceKind: item.sourceKind }
				: parentMeta;
		acc.metaById.set(id, nextMeta);

		if (!isSkeletonContainer) {
			if (item instanceof MetadataLeafTreeItem || item instanceof OneScriptMemberTreeItem || item instanceof OneScriptTaskTreeItem) {
				acc.addObjectCount(1);
			}
			const dto = this.createDto(id, item, parentMeta, undefined, false);
			acc.dtoById.set(id, dto);
			return dto;
		}

		if (acc.hasTextFilter && item.collapsibleState === vscode.TreeItemCollapsibleState.Expanded) {
			acc.searchAutoExpanded.add(id);
		}

		if (!acc.hasTextFilter) {
			if (
				item instanceof MetadataSourceTreeItem &&
				item.unsupportedSchemaVersion === undefined &&
				(item.sourceKind === 'externalErf' || item.sourceKind === 'externalEpf') &&
				!this._expandedIds.has(id)
			) {
				const count = this._treeProvider.getSourceCount(item.sourceId);
				acc.addObjectCount(count);
				const dto = this.createDto(id, item, nextMeta, count, false);
				dto.hasChildren = count > 0;
				acc.dtoById.set(id, dto);
				return dto;
			}
			if (item instanceof MetadataMdGroupTreeItem && !this._expandedIds.has(id)) {
				const count = this._treeProvider.getGroupCount(item.groupId, item.sourceId);
				acc.addObjectCount(count);
				const hasSubs = this._treeProvider.hasSubgroups(item.sourceId, item.groupId);
				const dto = this.createDto(id, item, nextMeta, count, false);
				dto.hasChildren = count > 0 || (hasSubs && item.collapsibleState !== vscode.TreeItemCollapsibleState.None);
				acc.dtoById.set(id, dto);
				return dto;
			}
			if (item instanceof MetadataMdSubgroupTreeItem && !this._expandedIds.has(id)) {
				const count = this._treeProvider.getSubgroupCount(item.subgroupId, item.sourceId, item.groupId);
				acc.addObjectCount(count);
				const dto = this.createDto(id, item, nextMeta, count, false);
				dto.hasChildren = count > 0;
				acc.dtoById.set(id, dto);
				return dto;
			}
		}

		const rawChildren = await this._treeProvider.getChildren(item);
		if (acc.hasTextFilter && rawChildren.length > 0) {
			acc.searchAutoExpanded.add(id);
		}
		let descendantLeaves = 0;
		const childDtos: MutableNavigatorNodeDto[] = [];
		for (let i = 0; i < rawChildren.length; i += 1) {
			const childDto = await this.buildSkeletonNode(rawChildren[i], id, i, nextMeta, {
				...acc,
				addObjectCount: (delta) => {
					descendantLeaves += delta;
					acc.addObjectCount(delta);
				},
			});
			childDtos.push(childDto);
		}

		const count =
			item instanceof MetadataSourceTreeItem && item.unsupportedSchemaVersion !== undefined
				? undefined
				: item instanceof MetadataMdGroupTreeItem ||
					  item instanceof MetadataMdSubgroupTreeItem ||
					  item instanceof MetadataSourceTreeItem ||
					  item instanceof OneScriptGroupTreeItem ||
					  item instanceof OneScriptTasksGroupTreeItem
					? descendantLeaves
					: undefined;

		const dto = this.createDto(id, item, nextMeta, count, true, childDtos);
		acc.dtoById.set(id, dto);
		return dto;
	}

	private buildSearchSourceDto(
		match: NavigatorSearchSourceMatch,
		index: number,
		acc: {
			itemsById: Map<string, vscode.TreeItem>;
			idByItem: WeakMap<vscode.TreeItem, string>;
			dtoById: Map<string, MutableNavigatorNodeDto>;
			metaById: Map<string, NodeContextMeta>;
			sourceById: Map<string, MetadataSourceTreeItem>;
			searchAutoExpanded: Set<string>;
		}
	): MutableNavigatorNodeDto {
		const srcItem = match.source;
		const srcId = this.uniqueNodeId(undefined, this.segmentForItem(srcItem, index), acc.itemsById);
		acc.itemsById.set(srcId, srcItem);
		acc.idByItem.set(srcItem, srcId);
		acc.sourceById.set(srcItem.sourceId, srcItem);
		const srcMeta: NodeContextMeta = { sourceKind: srcItem.sourceKind };
		acc.metaById.set(srcId, srcMeta);
		acc.searchAutoExpanded.add(srcId);

		if (match.flatLeaves) {
			const flatDtos = match.flatLeaves.map((leaf, idx) =>
				this.registerLazyNode(leaf, srcId, idx, srcMeta, acc.itemsById, acc.idByItem, acc.dtoById, acc.metaById)
			);
			const srcDto = this.createDto(srcId, srcItem, srcMeta, match.matchCount, true, flatDtos);
			acc.dtoById.set(srcId, srcDto);
			return srcDto;
		}

		const groupDtos: MutableNavigatorNodeDto[] = [];
		for (let gi = 0; gi < match.groups.length; gi += 1) {
			const grpMatch = match.groups[gi];
			const grpItem = grpMatch.group;
			const grpId = this.uniqueNodeId(srcId, this.segmentForItem(grpItem, gi), acc.itemsById);
			acc.itemsById.set(grpId, grpItem);
			acc.idByItem.set(grpItem, grpId);
			acc.metaById.set(grpId, srcMeta);
			acc.searchAutoExpanded.add(grpId);

			const grpChildren: MutableNavigatorNodeDto[] = [];
			let grpCount = grpMatch.leaves.length;

			for (let si = 0; si < grpMatch.subgroups.length; si += 1) {
				const sgMatch = grpMatch.subgroups[si];
				const sgItem = sgMatch.subgroup;
				const sgId = this.uniqueNodeId(grpId, this.segmentForItem(sgItem, si), acc.itemsById);
				acc.itemsById.set(sgId, sgItem);
				acc.idByItem.set(sgItem, sgId);
				acc.metaById.set(sgId, srcMeta);
				acc.searchAutoExpanded.add(sgId);

				const sgLeaves = sgMatch.leaves.map((leaf, li) =>
					this.registerLazyNode(leaf, sgId, li, srcMeta, acc.itemsById, acc.idByItem, acc.dtoById, acc.metaById)
				);
				grpCount += sgLeaves.length;
				const sgDto = this.createDto(sgId, sgItem, srcMeta, sgLeaves.length, true, sgLeaves);
				acc.dtoById.set(sgId, sgDto);
				grpChildren.push(sgDto);
			}

			for (let li = 0; li < grpMatch.leaves.length; li += 1) {
				const leafDto = this.registerLazyNode(
					grpMatch.leaves[li],
					grpId,
					grpChildren.length,
					srcMeta,
					acc.itemsById,
					acc.idByItem,
					acc.dtoById,
					acc.metaById
				);
				grpChildren.push(leafDto);
			}

			const grpDto = this.createDto(grpId, grpItem, srcMeta, grpCount, true, grpChildren);
			acc.dtoById.set(grpId, grpDto);
			groupDtos.push(grpDto);
		}

		const srcDto = this.createDto(srcId, srcItem, srcMeta, match.matchCount, true, groupDtos);
		acc.dtoById.set(srcId, srcDto);
		return srcDto;
	}

	private registerLazyNode(
		item: vscode.TreeItem,
		parentId: string,
		index: number,
		parentMeta: NodeContextMeta,
		itemsById: Map<string, vscode.TreeItem>,
		idByItem: WeakMap<vscode.TreeItem, string>,
		dtoById: Map<string, MutableNavigatorNodeDto>,
		metaById: Map<string, NodeContextMeta>
	): MutableNavigatorNodeDto {
		const segment = this.segmentForItem(item, index);
		const id = this.uniqueNodeId(parentId, segment, itemsById);
		itemsById.set(id, item);
		idByItem.set(item, id);
		metaById.set(id, parentMeta);
		let explicitCount: number | undefined;
		if (item instanceof MetadataMdGroupTreeItem) {
			explicitCount = this._treeProvider.getGroupCount(item.groupId, item.sourceId);
		} else if (item instanceof MetadataMdSubgroupTreeItem) {
			explicitCount = this._treeProvider.getSubgroupCount(item.subgroupId, item.sourceId, item.groupId);
		} else if (item instanceof MetadataSourceTreeItem && item.unsupportedSchemaVersion === undefined) {
			explicitCount = this._treeProvider.getSourceCount(item.sourceId);
		}
		const dto = this.createDto(id, item, parentMeta, explicitCount, false);
		dtoById.set(id, dto);
		if (item instanceof MetadataObjectSectionTreeItem) {
			metaById.set(id, { ...parentMeta, ownerCategory: dto.category });
		}
		return dto;
	}

	private async loadChildrenIntoDto(parentId: string, parentItem: vscode.TreeItem): Promise<MutableNavigatorNodeDto[]> {
		const children = await this._treeProvider.getChildren(parentItem);
		const parentMeta = this._metaById.get(parentId) ?? {};
		const parentDto = this._dtoById.get(parentId);
		const childMeta: NodeContextMeta =
			parentItem instanceof MetadataLeafTreeItem && parentDto
				? { ...parentMeta, ownerCategory: parentDto.category }
				: parentMeta;

		const childDtos = children.map((child, idx) =>
			this.registerLazyNode(
				child,
				parentId,
				idx,
				childMeta,
				this._itemsById,
				this._idByItem,
				this._dtoById,
				this._metaById
			)
		);

		if (parentDto) {
			parentDto.children = childDtos;
			parentDto.childrenLoaded = true;
			parentDto.hasChildren = childDtos.length > 0;
		}
		return childDtos;
	}

	private uniqueNodeId(
		parentId: string | undefined,
		segment: string,
		existing: ReadonlyMap<string, vscode.TreeItem>
	): string {
		const base = buildNavigatorNodeId(parentId, segment);
		if (!existing.has(base)) {
			return base;
		}
		let suffix = 2;
		let candidate = `${base}#${suffix}`;
		while (existing.has(candidate)) {
			suffix += 1;
			candidate = `${base}#${suffix}`;
		}
		return candidate;
	}

	private segmentForItem(item: vscode.TreeItem, index: number): string {
		if (item instanceof MetadataSourceTreeItem) {
			return `src:${item.sourceId}`;
		}
		if (item instanceof MetadataSourceNoteTreeItem) {
			return `note:${item.sourceId}`;
		}
		if (item instanceof MetadataMdGroupTreeItem) {
			return `grp:${item.groupId}`;
		}
		if (item instanceof MetadataMdSubgroupTreeItem) {
			return `sub:${item.subgroupId}`;
		}
		if (item instanceof MetadataSubsystemChildTreeItem) {
			return `subchild:${item.objectType}:${item.name}`;
		}
		if (item instanceof MetadataLeafTreeItem) {
			return `leaf:${item.objectType}:${item.name}`;
		}
		if (item instanceof MetadataObjectSectionTreeItem) {
			return `sec:${item.sectionKind}`;
		}
		if (item instanceof MetadataObjectNodeTreeItem) {
			return `node:${item.nodeKind}:${item.name}:${index}`;
		}
		if (item instanceof OneScriptGroupTreeItem) {
			return `osgrp:${item.kind}`;
		}
		if (item instanceof OneScriptTasksGroupTreeItem) {
			return 'ostasks';
		}
		if (item instanceof OneScriptMemberTreeItem) {
			return `osmem:${item.kind}:${item.file}`;
		}
		if (item instanceof OneScriptTaskTreeItem) {
			return `ostask:${item.resourceUri?.fsPath ?? treeItemLabel(item)}`;
		}
		if (item instanceof MetadataNoticeTreeItem) {
			return `notice:${index}`;
		}
		if (item instanceof MetadataErrorTreeItem) {
			return `error:${index}`;
		}
		return `misc:${index}:${treeItemLabel(item)}`;
	}

	private createDto(
		id: string,
		item: vscode.TreeItem,
		meta: NodeContextMeta,
		explicitCount: number | undefined,
		childrenLoaded: boolean,
		children?: MutableNavigatorNodeDto[]
	): MutableNavigatorNodeDto {
		const contextTokens = splitContextTokens(item.contextValue);
		const rawLabel = treeItemLabel(item);
		const description = treeItemDescription(item);
		const tooltip = treeItemTooltip(item);
		const defaultCommand = item.command?.command;
		const expanded = this._expandedIds.has(id);

		if (item instanceof MetadataSourceTreeItem) {
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'source',
				sourceKind: item.sourceKind,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'source',
				sourceKind: item.sourceKind,
				support: item.support,
			});
			const support = item.support === 'locked' || item.support === 'editable' ? item.support : undefined;
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'source',
				category,
				iconKey,
				badge: item.sourceKind === 'extension' ? 'CFE' : undefined,
				count: explicitCount,
				hasChildren: childrenLoaded ? (children?.length ?? 0) > 0 : item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'source', contextTokens, defaultCommand }),
				defaultCommand,
				support,
			};
		}

		if (item instanceof MetadataMdGroupTreeItem) {
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'group',
				sourceKind: meta.sourceKind,
				groupId: item.groupId,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'group',
				sourceKind: meta.sourceKind,
				groupId: item.groupId,
			});
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'group',
				category,
				iconKey,
				count: explicitCount,
				hasChildren: childrenLoaded ? (children?.length ?? 0) > 0 : item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'group', contextTokens, defaultCommand }),
				defaultCommand,
			};
		}

		if (item instanceof MetadataMdSubgroupTreeItem) {
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'subgroup',
				sourceKind: meta.sourceKind,
				groupId: item.groupId,
				subgroupId: item.subgroupId,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'subgroup',
				sourceKind: meta.sourceKind,
				groupId: item.groupId,
				subgroupId: item.subgroupId,
			});
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'subgroup',
				category,
				iconKey,
				count: explicitCount,
				hasChildren: childrenLoaded ? (children?.length ?? 0) > 0 : item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'subgroup', contextTokens, defaultCommand }),
				defaultCommand,
			};
		}

		if (item instanceof MetadataLeafTreeItem) {
			const adopted = isAdopted(item.objectBelonging);
			const support = item.support === 'locked' || item.support === 'editable' ? item.support : undefined;
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'object',
				sourceKind: meta.sourceKind,
				objectBelonging: item.objectBelonging,
				objectType: item.objectType,
				groupId: item.groupId,
				subgroupId: item.subgroupId,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'object',
				sourceKind: meta.sourceKind,
				objectType: item.objectType,
				groupId: item.groupId,
				subgroupId: item.subgroupId,
				support,
				isAdopted: adopted,
			});
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'object',
				category,
				objectType: item.objectType,
				iconKey,
				hasChildren: item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({
					nodeKind: 'object',
					contextTokens,
					objectType: item.objectType,
					defaultCommand,
				}),
				defaultCommand,
				isAdopted: adopted || undefined,
				support,
			};
		}

		if (item instanceof MetadataObjectSectionTreeItem) {
			const parsed = parseSectionLabel(rawLabel);
			const ownerCategory = meta.ownerCategory ?? resolveCategoryForMetadataNode({
				nodeKind: 'object',
				sourceKind: meta.sourceKind,
				objectBelonging: item.owner.objectBelonging,
				objectType: item.owner.objectType,
				groupId: item.owner.groupId,
				subgroupId: item.owner.subgroupId,
				contextTokens: item.owner.contextValue,
			});
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'section',
				sourceKind: meta.sourceKind,
				objectBelonging: item.owner.objectBelonging,
				ownerCategory,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'section',
				sectionKind: item.sectionKind,
			});
			return {
				id,
				label: parsed.label,
				description,
				tooltip,
				nodeKind: 'section',
				category,
				iconKey,
				count: parsed.count,
				hasChildren: item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'section', contextTokens, defaultCommand }),
				defaultCommand,
			};
		}

		if (item instanceof MetadataObjectNodeTreeItem) {
			const ownFile = item.nodeKind === 'form' || item.nodeKind === 'template';
			const effectiveSupport = childNodeSupport(item.owner.support, item.support, ownFile);
			const support =
				effectiveSupport === 'locked' || effectiveSupport === 'editable' ? effectiveSupport : undefined;
			const ownerCategory = meta.ownerCategory ?? resolveCategoryForMetadataNode({
				nodeKind: 'object',
				sourceKind: meta.sourceKind,
				objectBelonging: item.owner.objectBelonging,
				objectType: item.owner.objectType,
				groupId: item.owner.groupId,
				subgroupId: item.owner.subgroupId,
				contextTokens: item.owner.contextValue,
			});
			const category = resolveCategoryForMetadataNode({
				nodeKind: 'childNode',
				sourceKind: meta.sourceKind,
				objectBelonging: item.owner.objectBelonging,
				ownerCategory,
				contextTokens,
			});
			const iconKey = iconKeyForMetadataNode({
				nodeKind: 'childNode',
				childKind: item.nodeKind,
				support,
			});
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'childNode',
				category,
				iconKey,
				hasChildren: item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'childNode', contextTokens, defaultCommand }),
				defaultCommand,
				support,
			};
		}

		if (item instanceof MetadataSourceNoteTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'note',
				category: meta.sourceKind === 'extension' ? 'cfe' : 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'note' }),
				hasChildren: false,
				expanded: false,
				childrenLoaded: true,
				contextTokens,
				quickActions: [],
			};
		}

		if (item instanceof MetadataNoticeTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'notice',
				category: 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'notice' }),
				hasChildren: false,
				expanded: false,
				childrenLoaded: true,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'notice', contextTokens }),
			};
		}

		if (item instanceof MetadataErrorTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip: item.errorText,
				nodeKind: 'error',
				category: 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'error' }),
				hasChildren: false,
				expanded: false,
				childrenLoaded: true,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'error', contextTokens }),
			};
		}

		if (item instanceof OneScriptGroupTreeItem || item instanceof OneScriptTasksGroupTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'oscriptGroup',
				category: 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'oscriptGroup' }),
				count: explicitCount,
				hasChildren: childrenLoaded ? (children?.length ?? 0) > 0 : item.collapsibleState !== vscode.TreeItemCollapsibleState.None,
				expanded,
				childrenLoaded,
				children,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'oscriptGroup', contextTokens }),
			};
		}

		if (item instanceof OneScriptMemberTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'oscriptMember',
				category: 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'oscriptMember' }),
				hasChildren: false,
				expanded: false,
				childrenLoaded: true,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'oscriptMember', contextTokens, defaultCommand }),
				defaultCommand,
			};
		}

		if (item instanceof OneScriptTaskTreeItem) {
			return {
				id,
				label: rawLabel,
				description,
				tooltip,
				nodeKind: 'oscriptTask',
				category: 'all',
				iconKey: iconKeyForMetadataNode({ nodeKind: 'oscriptTask' }),
				hasChildren: false,
				expanded: false,
				childrenLoaded: true,
				contextTokens,
				quickActions: buildNavigatorQuickActions({ nodeKind: 'oscriptTask', contextTokens, defaultCommand }),
				defaultCommand,
			};
		}

		return {
			id,
			label: rawLabel,
			description,
			tooltip,
			nodeKind: 'empty',
			category: 'all',
			iconKey: iconKeyForMetadataNode({ nodeKind: 'empty' }),
			hasChildren: false,
			expanded: false,
			childrenLoaded: true,
			contextTokens,
			quickActions: [],
		};
	}

	private buildEngineMeta(): AgyEngineBadgeMeta {
		const cached = this._treeProvider.getCachedTree();
		const sources = cached?.sources ?? [];
		const hasEdt = sources.some(
			(s) =>
				s.configurationXmlRelativePath.toLowerCase().endsWith('.mdo') ||
				s.groups.some(
					(g) =>
						g.items.some((it) => it.relativePath.toLowerCase().endsWith('.mdo')) ||
						(g.subgroups ?? []).some((sg) => sg.items.some((it) => it.relativePath.toLowerCase().endsWith('.mdo')))
				)
		);
		const hasDesigner = sources.some(
			(s) =>
				(s.configurationXmlRelativePath.length > 0 && !s.configurationXmlRelativePath.toLowerCase().endsWith('.mdo')) ||
				s.groups.some(
					(g) =>
						g.items.some((it) => it.relativePath.length > 0 && !it.relativePath.toLowerCase().endsWith('.mdo')) ||
						(g.subgroups ?? []).some((sg) =>
							sg.items.some((it) => it.relativePath.length > 0 && !it.relativePath.toLowerCase().endsWith('.mdo'))
						)
				)
		);
		if (hasDesigner) {
			return buildAgyEngineBadgeMeta({
				engine: 'legacy-xml',
				label: hasEdt ? 'EDT + XML' : 'Legacy XML',
				parseMs: this._lastSyncDurationMs,
				details: [
					hasEdt
						? 'Смешанный режим: нативный EDT и выгрузка Конфигуратора'
						: 'Чтение выгрузки Конфигуратора (XML)',
					`Источников: ${sources.length}`,
					`Объектов: ${this._totalObjects}`,
				],
			});
		}
		return buildAgyEngineBadgeMeta({
			engine: 'native-edt',
			label: 'Native EDT',
			parseMs: this._lastSyncDurationMs,
			details: [
				sources.length > 0
					? 'Нативное чтение метаданных 1C:EDT (без JVM)'
					: 'Ожидание загрузки метаданных проекта',
				`Источников: ${sources.length}`,
				`Объектов: ${this._totalObjects}`,
			],
		});
	}

	private computeEffectiveExpandedIds(extra?: ReadonlySet<string>): string[] {
		if (!extra || extra.size === 0) {
			return [...this._expandedIds];
		}
		const merged = new Set(this._expandedIds);
		for (const id of extra) {
			merged.add(id);
		}
		return [...merged];
	}

	private pushState(searchAutoExpanded?: ReadonlySet<string>): void {
		const subsystemFilterCaption = this._treeProvider.getSubsystemFilterCaption() ?? '';
		const subsystemFilterActive = subsystemFilterCaption.length > 0;
		this.postMessage({
			type: 'state',
			nodes: this._nodes,
			expandedIds: this.computeEffectiveExpandedIds(searchAutoExpanded),
			selectedId: this._selectedId,
			query: this._treeProvider.getTextFilter() ?? '',
			categoryChip: this._categoryChip,
			categoryChips: NAVIGATOR_CATEGORY_CHIPS,
			engineMeta: this.buildEngineMeta(),
			totalObjects: this._totalObjects,
			subsystemFilterCaption,
			subsystemFilterCount: this._subsystemCheckedPaths.size,
			subsystemFilterActive,
			isOneScript: this._isOneScript,
			uiTheme: readAgyUiThemeConfig(),
		});
	}

	private reloadSubsystems(): Promise<void> {
		this._subsystemsReloadRequested = true;
		this._subsystemsLoading ??= this.readSubsystemsWhileRequested().finally(() => {
			this._subsystemsLoading = undefined;
		});
		return this._subsystemsLoading;
	}

	private async readSubsystemsWhileRequested(): Promise<void> {
		while (this._subsystemsReloadRequested) {
			this._subsystemsReloadRequested = false;
			const roots = await loadSubsystemTrees(this._context, this._treeProvider);
			if (!this._subsystemsReloadRequested) {
				this._subsystemRoots = roots;
				this.postMessage({
					type: 'subsystemsData',
					nodes: toWebviewSubsystemNodes(this._subsystemRoots),
					checked: [...this._subsystemCheckedPaths],
					options: this._subsystemOptions,
				});
			}
		}
	}

	private syncSelectionContextKeys(item: vscode.TreeItem | undefined): void {
		const isCatalog = item instanceof MetadataLeafTreeItem && item.objectType === 'Catalog';
		const isSubsystem = item instanceof MetadataLeafTreeItem && item.objectType === 'Subsystem';
		void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.catalogSelected', isCatalog);
		void vscode.commands.executeCommand('setContext', '1c-agy-tools.metadata.subsystemSelected', isSubsystem);
	}

	private async handleMessage(rawMsg: unknown): Promise<void> {
		if (!rawMsg || typeof rawMsg !== 'object') {
			return;
		}
		const msg = rawMsg as {
			type?: string;
			id?: string;
			expanded?: boolean;
			command?: string;
			query?: string;
			chip?: unknown;
			checked?: unknown;
			includeNested?: unknown;
			includeParents?: unknown;
		};
		switch (msg.type) {
			case 'ready': {
				await this.syncTreeState();
				return;
			}
			case 'expand': {
				if (typeof msg.id !== 'string') {
					return;
				}
				const expanded = Boolean(msg.expanded);
				const item = this._itemsById.get(msg.id);
				const dto = this._dtoById.get(msg.id);
				if (expanded) {
					this._expandedIds.add(msg.id);
					const expKey = item ? topLevelExpansionId(item) : undefined;
					if (expKey !== undefined) {
						this._treeProvider.rememberSourceExpanded(expKey, true);
					}
					if (item && dto && !dto.childrenLoaded) {
						const children = await this.loadChildrenIntoDto(msg.id, item);
						this.postMessage({
							type: 'childrenLoaded',
							parentId: msg.id,
							children,
						});
					}
				} else {
					this._expandedIds.delete(msg.id);
					const expKey = item ? topLevelExpansionId(item) : undefined;
					if (expKey !== undefined) {
						this._treeProvider.rememberSourceExpanded(expKey, false);
					}
				}
				return;
			}
			case 'collapseAll': {
				for (const id of this._expandedIds) {
					const item = this._itemsById.get(id);
					const expKey = item ? topLevelExpansionId(item) : undefined;
					if (expKey !== undefined) {
						this._treeProvider.rememberSourceExpanded(expKey, false);
					}
				}
				this._expandedIds.clear();
				return;
			}
			case 'select': {
				if (typeof msg.id !== 'string') {
					return;
				}
				this._selectedId = msg.id;
				const item = this._itemsById.get(msg.id);
				this.syncSelectionContextKeys(item);
				this._onDidChangeSelection.fire(item);
				return;
			}
			case 'activate': {
				if (typeof msg.id !== 'string') {
					return;
				}
				this._selectedId = msg.id;
				const item = this._itemsById.get(msg.id);
				this.syncSelectionContextKeys(item);
				this._onDidChangeSelection.fire(item);
				if (!item) {
					return;
				}
				if (item.command?.command) {
					const args = item.command.arguments ?? [item];
					await vscode.commands.executeCommand(item.command.command, ...args);
				} else if (item instanceof MetadataObjectNodeTreeItem) {
					await vscode.commands.executeCommand('1c-agy-tools.metadata.openProperties', item);
				}
				return;
			}
			case 'runCommand': {
				if (typeof msg.command !== 'string' || typeof msg.id !== 'string') {
					return;
				}
				const liveItem = this._itemsById.get(msg.id);
				if (!liveItem) {
					return;
				}
				this._selectedId = msg.id;
				this.syncSelectionContextKeys(liveItem);
				this._onDidChangeSelection.fire(liveItem);
				await vscode.commands.executeCommand(msg.command, liveItem);
				return;
			}
			case 'search': {
				this._treeProvider.setTextFilter(typeof msg.query === 'string' ? msg.query : '');
				return;
			}
			case 'selectCategory': {
				if (isCategoryChipId(msg.chip)) {
					this._categoryChip = msg.chip;
				}
				return;
			}
			case 'openSubsystems': {
				await this.reloadSubsystems();
				return;
			}
			case 'applySubsystemFilter': {
				const checked = Array.isArray(msg.checked)
					? msg.checked.filter((x): x is string => typeof x === 'string')
					: [];
				this._subsystemCheckedPaths = new Set(checked);
				this._subsystemOptions = {
					includeNested: msg.includeNested !== false,
					includeParents: msg.includeParents === true,
				};
				if (this._subsystemCheckedPaths.size === 0) {
					this._treeProvider.clearSubsystemFilter();
					return;
				}
				if (this._subsystemRoots.length === 0) {
					this._subsystemRoots = await loadSubsystemTrees(this._context, this._treeProvider);
				}
				const result = computeSubsystemFilter(
					this._subsystemRoots,
					this._subsystemCheckedPaths,
					this._subsystemOptions
				);
				const single = this._subsystemCheckedPaths.size === 1;
				const label = single
					? [...result.subsystemNames][0] ?? 'подсистема'
					: `подсистем: ${this._subsystemCheckedPaths.size}`;
				const caption = single ? undefined : `подсистемы (${this._subsystemCheckedPaths.size})`;
				this._treeProvider.setSubsystemFilter(
					label,
					result.names,
					result.keys,
					result.subsystemNames,
					caption
				);
				return;
			}
			case 'clearSubsystemFilter': {
				this._subsystemCheckedPaths.clear();
				this._treeProvider.clearSubsystemFilter();
				return;
			}
			case 'toggleMode': {
				await vscode.commands.executeCommand('1c-agy-tools.metadata.toggleNavigatorMode');
				return;
			}
			case 'refresh': {
				await vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
				return;
			}
		}
	}

	private postMessage(message: unknown): void {
		void this._view?.webview.postMessage(message);
	}

	private async buildHtml(webview: vscode.Webview): Promise<string> {
		const template = await loadWebviewTemplate(this._context.extensionUri, 'metadata-navigator.html');
		const uiTheme = readAgyUiThemeConfig();
		const cssUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this._context.extensionUri, 'resources', 'webview', 'metadata-navigator.css')
		);
		const jsUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this._context.extensionUri, 'resources', 'webview', 'metadata-navigator.js')
		);
		return fillWebviewTemplate(template, {
			CSP_SOURCE: webview.cspSource,
			NONCE: randomUUID(),
			AGY_UI_CSS_URI: agyUiCssUri(webview, this._context.extensionUri),
			CSS_URI: cssUri.toString(),
			JS_URI: jsUri.toString(),
			AGY_UI_STYLE: uiTheme.visualStyle,
			AGY_UI_ACCENT: uiTheme.accentTheme,
		});
	}
}
