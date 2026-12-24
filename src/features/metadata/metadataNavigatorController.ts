/**
 * Контроллер Studio-навигатора метаданных поверх {@link WorkspaceMetadataIndex} и {@link metadataTreeService}.
 * Clean-room реализация (`0 sync_fs`, ~450 LOC).
 * @module metadataNavigatorController
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { offerGithubTokenOnRateLimit } from '../../shared/runtime/componentDownloader';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	METADATA_EXPANDED_SOURCES_STATE,
	currentRoot,
	outsideProject,
	projectMemento,
} from '../../shared/workspace/activeProjectState';
import {
	CONVENTIONAL_PATHS,
	configurationScope,
	resolveProjectLayout,
} from '../../shared/workspace/layoutScanner';
import { formatOfFile, nestedSubsystemFileOf } from '../../shared/workspace/metadataPaths';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';
import type { TemplateMenuToken } from '../spreadsheet/spreadsheetTemplateCatalog';
import type { EdtTemplateOwnerTarget } from './edtMdoMutator';
import { readEdtObjectProperties, readEdtObjectStructure } from './edtMdoParser';
import { readEdtObjectSupportStates } from './edtSupportRules';
import { childSupportElementKey } from './edtChildMutationSpec';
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
	STRUCTURE_SUPPORTED_OBJECT_TYPES,
	extensionDirsOf,
	externalSignature,
	externalSourcesFromLayout,
	groupKey,
	hasNestedSubsystemChildrenAsync,
	isExternalArtifactSourceKind,
	metadataGroupIcon,
	metadataObjectOwnsFile,
	metadataSourceIcon,
	normalizeMetadataObjectType,
	objectChildFromFilePath,
	objectStructureItemsForSection,
	objectStructureTabularSectionsList,
	preferredObjectType,
	readHttpUrlTemplateMethodsAsync,
	resolveTemplateMenuToken,
	sameExtensionDirs,
	sectionSpecsForObjectType,
	subgroupKey,
	type MdObjectStructureDto,
	type MetadataNodeKind,
	type NavigatorSearchGroupMatch,
	type NavigatorSearchResult,
	type NavigatorSearchSourceMatch,
	type NavigatorSearchSubgroupMatch,
} from './metadataNodeModels';
import { isSameOrUnderSolutionPath } from './metadataSolutionRoot';
import {
	loadProjectMetadataTree,
	resolveMetadataOpen,
	type MetadataItemDto,
	type ProjectMetadataTreeDto,
} from './metadataCatalogTree';
import { WorkspaceMetadataIndexHost } from './workspaceMetadataIndexHost';

export * from './metadataNodeModels';

const log = logger.scope('metadata');

function supportEnabled(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('metadata.supportEnabled') !== false;
}

function refusedWithoutConfiguration(message: string): boolean {
	return message.split(/\r?\n/)[0].startsWith('Нет ни выгрузки конфигуратора');
}

async function pathExistsAsync(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

function resolveNestedTemplateDir(
	objectMdoPath: string,
	templateName: string,
	target: EdtTemplateOwnerTarget
): string {
	const objDir = path.dirname(objectMdoPath);
	if (target.kind === 'table') {
		return path.join('Tables', target.tableName, 'Templates', templateName);
	}
	if (target.kind === 'cube') {
		return path.join('Cubes', target.cubeName, 'Templates', templateName);
	}
	if (target.kind === 'dimensionTable') {
		return path.join('Cubes', target.cubeName, 'DimensionTables', target.dimensionTableName, 'Templates', templateName);
	}
	return path.relative(objDir, path.join(objDir, 'Templates', templateName));
}

export class MetadataNavigatorController implements vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
	readonly onDidChangeTreeData = this._onDidChange.event;

	private _dto: ProjectMetadataTreeDto | undefined;
	private _lastError: string | undefined;
	private _notice: string | undefined;
	private _workspaceRoot: string | undefined;
	private _indexDeltaSub: { dispose(): void } | undefined;
	private _indexDeltaRoot: string | undefined;
	private _activeRefreshCount = 0;
	private _initialRefreshPromise: Promise<void> | undefined;
	private _resolveInitialRefresh: (() => void) | undefined;
	private _initialRefreshSettled = false;
	private _disposed = false;
	private _refreshGeneration = 0;

	private _subsystemFilter:
		| {
				readonly subsystemName: string;
				readonly allowedObjectNames: ReadonlySet<string>;
				readonly allowedObjectKeys?: ReadonlySet<string>;
				readonly allowedSubsystemNames?: ReadonlySet<string>;
				readonly caption?: string;
		  }
		| undefined;
	private _textFilter: { readonly query: string; readonly terms: readonly string[] } | undefined;

	private _sourceItems: MetadataSourceTreeItem[] = [];
	private readonly _groupsBySource = new Map<string, MetadataMdGroupTreeItem[]>();
	private readonly _subgroupsByGroup = new Map<string, MetadataMdSubgroupTreeItem[]>();
	private readonly _leavesByGroup = new Map<string, MetadataLeafTreeItem[]>();
	private readonly _leavesBySubgroup = new Map<string, MetadataLeafTreeItem[]>();
	private readonly _flatLeavesBySource = new Map<string, MetadataLeafTreeItem[]>();
	private readonly _notesBySource = new Map<string, MetadataSourceNoteTreeItem>();
	private readonly _objectSectionsByLeaf = new Map<string, MetadataObjectSectionTreeItem[]>();
	private readonly _objectNodesBySection = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _tabularAttrsByNode = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _httpMethodsByNode = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _nestedChildrenByNode = new Map<string, Array<MetadataObjectSectionTreeItem | MetadataObjectNodeTreeItem>>();
	private readonly _nestedSubsystemChildrenByLeaf = new Map<string, MetadataSubsystemChildTreeItem[]>();
	private readonly _subsystemsBySource = new Map<string, Map<string, MetadataLeafTreeItem>>();
	private readonly _leafSearchText = new WeakMap<MetadataLeafTreeItem, string>();
	private readonly _commonTemplateTokens = new Map<string, TemplateMenuToken | undefined>();
	private readonly _nestedSubsystemFlags = new Map<string, boolean>();
	private readonly _templateTokenCache = new Map<string, TemplateMenuToken | undefined>();

	private _contentConfigurationDir: string | undefined;
	private _contentExtensionDirs: readonly string[] | undefined;
	private _contentExternalKey = '';

	constructor(private readonly _context: vscode.ExtensionContext) {}

	get isRefreshing(): boolean {
		return this._activeRefreshCount > 0;
	}

	get projectRoot(): string | undefined {
		return this._workspaceRoot;
	}

	get configurationXml(): string | undefined {
		const main = this.mainSource();
		if (main?.configurationXmlAbs) {
			return main.configurationXmlAbs;
		}
		const cf = this.resolveCfRoot();
		return cf ? path.join(cf, 'Configuration.xml') : undefined;
	}

	whenInitialRefreshDone(): Promise<void> {
		if (this._activeRefreshCount > 0 && this._initialRefreshPromise) {
			return this._initialRefreshPromise;
		}
		return Promise.resolve();
	}

	dispose(): void {
		this._disposed = true;
		if (!this._initialRefreshSettled) {
			this._initialRefreshSettled = true;
			this._resolveInitialRefresh?.();
			this._resolveInitialRefresh = undefined;
		}
		this._indexDeltaSub?.dispose();
		this._indexDeltaSub = undefined;
		this._indexDeltaRoot = undefined;
		this._onDidChange.dispose();
	}

	private bindIndexDeltaWatcher(root: string): void {
		if (this._disposed) {
			return;
		}
		if (this._indexDeltaRoot && sameProjectRoot(this._indexDeltaRoot, root) && this._indexDeltaSub) {
			return;
		}
		this._indexDeltaSub?.dispose();
		this._indexDeltaSub = undefined;
		this._indexDeltaRoot = root;

		const index = WorkspaceMetadataIndexHost.tryGet(root);
		if (!index) {
			return;
		}
		this._indexDeltaSub = index.onDidChangeDelta((event) => {
			if (
				this._disposed ||
				this._activeRefreshCount > 0 ||
				!this._workspaceRoot ||
				!sameProjectRoot(this._workspaceRoot, event.projectRoot)
			) {
				return;
			}
			if (event.kind === 'delta' && event.changedPaths.length === 0) {
				return;
			}
			void this.applyIndexDeltaRefresh(event.projectRoot);
		});
	}

	private async applyIndexDeltaRefresh(root: string): Promise<void> {
		const generation = this._refreshGeneration;
		try {
			const dto = await loadProjectMetadataTree(this._context, root);
			const treeRoot = dto.projectRoot || root;
			if (this._disposed || generation !== this._refreshGeneration || !this.showsProject(treeRoot)) {
				return;
			}
			this._templateTokenCache.clear();
			await this.preloadLeafExtras(treeRoot, dto);
			if (this._disposed || generation !== this._refreshGeneration) {
				return;
			}
			this._workspaceRoot = treeRoot;
			this._dto = dto;
			this.rebuildItemCache(treeRoot, dto);
			this._notice = this._sourceItems.length === 0 ? 'Исходный код не найден' : undefined;
			this._onDidChange.fire(undefined);
		} catch (e) {
			log.warn(`фоновое обновление индекса метаданных: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	async refreshForCurrentProject(): Promise<void> {
		this._subsystemFilter = undefined;
		const refreshing = this.refresh();
		this._onDidChange.fire(undefined);
		await refreshing;
	}

	async syncWithProjectLayout(): Promise<void> {
		const root = this._workspaceRoot;
		if (!root) {
			return;
		}
		try {
			const scope = await configurationScope(root);
			const externalKey = externalSignature(await resolveProjectLayout(root));
			if (
				scope.configuration?.dir !== this._contentConfigurationDir ||
				!sameExtensionDirs(this._contentExtensionDirs ?? [], extensionDirsOf(scope)) ||
				externalKey !== this._contentExternalKey
			) {
				await this.refresh();
			}
		} catch (e) {
			log.warn(`раскладка проекта: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	private expandedSources(): Set<string> | undefined {
		const saved = projectMemento(this._workspaceRoot).get<string[]>(METADATA_EXPANDED_SOURCES_STATE);
		return saved === undefined ? undefined : new Set(saved);
	}

	rememberSourceExpanded(sourceId: string, expanded: boolean): void {
		const current =
			this.expandedSources() ??
			new Set(this._sourceItems.filter((s) => s.sourceKind === 'main').map((s) => s.sourceId));
		if (expanded) {
			current.add(sourceId);
		} else {
			current.delete(sourceId);
		}
		void projectMemento(this._workspaceRoot).update(METADATA_EXPANDED_SOURCES_STATE, [...current]);
	}

	getCachedTree(): ProjectMetadataTreeDto | undefined {
		return this._dto;
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	cachedTreeOf(root: string | undefined): ProjectMetadataTreeDto | undefined {
		return this.showsProject(root) ? this._dto : undefined;
	}

	showsProject(root: string | undefined): boolean {
		return (
			root !== undefined &&
			root.length > 0 &&
			this._workspaceRoot !== undefined &&
			this._workspaceRoot.length > 0 &&
			(sameProjectRoot(root, this._workspaceRoot) || isSameOrUnderSolutionPath(root, this._workspaceRoot))
		);
	}

	async locateFile(
		fileAbs: string,
		fileProject: string | undefined
	): Promise<{ node: vscode.TreeItem } | { otherProject: string } | undefined> {
		const node = await this.findNodeForFile(fileAbs);
		if (node) {
			return { node };
		}
		return fileProject !== undefined && this._workspaceRoot !== undefined && !this.isFileProjectShownInTree(fileProject)
			? { otherProject: fileProject }
			: undefined;
	}

	private isFileProjectShownInTree(fileProject: string): boolean {
		if (!this._workspaceRoot) {
			return false;
		}
		if (sameProjectRoot(fileProject, this._workspaceRoot)) {
			return true;
		}
		return this._sourceItems.some(
			(item) =>
				item.metadataRootAbs !== undefined &&
				(sameProjectRoot(fileProject, item.metadataRootAbs) ||
					sameProjectRoot(fileProject, path.dirname(item.metadataRootAbs)))
		);
	}

	resolveCfRoot(): string | undefined {
		const main = this.mainSource();
		if (main?.metadataRootAbs) {
			return main.metadataRootAbs;
		}
		const root = currentRoot();
		return root ? path.normalize(path.join(root, CONVENTIONAL_PATHS.cf)) : undefined;
	}

	private mainSource(): MetadataSourceTreeItem | undefined {
		if (!this.showsProject(currentRoot())) {
			return undefined;
		}
		return this._sourceItems.find((item) => item.sourceKind === 'main');
	}

	async refresh(options?: { forceRevalidate?: boolean }): Promise<void> {
		const generation = ++this._refreshGeneration;
		this._activeRefreshCount += 1;
		if (!this._initialRefreshSettled && !this._initialRefreshPromise) {
			this._initialRefreshPromise = new Promise<void>((resolve) => {
				this._resolveInitialRefresh = resolve;
			});
		}
		let shouldFire = false;
		try {
			this.clearAllCaches();
			const root = outsideProject(() => currentRoot());
			this._workspaceRoot = root;
			if (!root) {
				this._indexDeltaSub?.dispose();
				this._indexDeltaSub = undefined;
				this._indexDeltaRoot = undefined;
				this._contentExternalKey = '';
				this._notice = 'Нет открытой папки workspace';
				shouldFire = true;
				return;
			}

			try {
				const dto = await loadProjectMetadataTree(this._context, root, {
					forceRevalidate: options?.forceRevalidate,
				});
				if (generation !== this._refreshGeneration) {
					return;
				}
				const treeRoot = dto.projectRoot || root;
				const [scope, layout] = await Promise.all([
					configurationScope(treeRoot),
					resolveProjectLayout(treeRoot),
				]);
				await this.preloadLeafExtras(treeRoot, dto);
				if (generation !== this._refreshGeneration) {
					return;
				}
				this._workspaceRoot = treeRoot;
				this._contentConfigurationDir = scope.configuration?.dir;
				this._contentExtensionDirs = extensionDirsOf(scope);
				this._contentExternalKey = externalSignature(layout);
				this._dto = dto;
				this.rebuildItemCache(treeRoot, dto);
				this.bindIndexDeltaWatcher(treeRoot);
				if (this._sourceItems.length === 0) {
					this._notice = 'Исходный код не найден';
				}
				const main = this._dto.sources.find((source) => source.kind === 'main');
				void vscode.commands.executeCommand(
					'setContext',
					'1c-agy-tools.metadata.mainFormat',
					main?.configurationXmlRelativePath ? formatOfFile(main.configurationXmlRelativePath) : 'designer'
				);
			} catch (e) {
				if (generation !== this._refreshGeneration) {
					return;
				}
				const msg = e instanceof Error ? e.message : String(e);
				if (refusedWithoutConfiguration(msg)) {
					log.warn(`дерево: ${msg}`);
					const layout = await resolveProjectLayout(root);
					this._contentExternalKey = externalSignature(layout);
					const fromLayout = externalSourcesFromLayout(root, layout);
					if (fromLayout.sources.length > 0) {
						const extOnly = {
							...fromLayout,
							sources: fromLayout.sources.filter(
								(s) => s.kind === 'externalErf' || s.kind === 'externalEpf'
							),
						};
						this._dto = extOnly;
						this.rebuildItemCache(root, extOnly);
					} else {
						this._notice = 'Исходный код не найден';
					}
				} else {
					log.error(`дерево: ${msg}`);
					this._lastError = msg;
					void offerGithubTokenOnRateLimit(msg);
				}
			}
			shouldFire = true;
		} finally {
			this._activeRefreshCount = Math.max(0, this._activeRefreshCount - 1);
			if (this._activeRefreshCount === 0 && !this._initialRefreshSettled) {
				this._initialRefreshSettled = true;
				this._resolveInitialRefresh?.();
				this._resolveInitialRefresh = undefined;
			}
		}
		if (shouldFire && !this._disposed) {
			this._onDidChange.fire(undefined);
		}
	}

	private clearAllCaches(): void {
		this._lastError = undefined;
		this._notice = undefined;
		this._dto = undefined;
		this._sourceItems = [];
		this._groupsBySource.clear();
		this._subgroupsByGroup.clear();
		this._leavesByGroup.clear();
		this._leavesBySubgroup.clear();
		this._flatLeavesBySource.clear();
		this._notesBySource.clear();
		this._objectSectionsByLeaf.clear();
		this._objectNodesBySection.clear();
		this._tabularAttrsByNode.clear();
		this._httpMethodsByNode.clear();
		this._nestedChildrenByNode.clear();
		this._nestedSubsystemChildrenByLeaf.clear();
		this._subsystemsBySource.clear();
		this._commonTemplateTokens.clear();
		this._nestedSubsystemFlags.clear();
		this._templateTokenCache.clear();
	}

	private async preloadLeafExtras(workspaceRoot: string, dto: ProjectMetadataTreeDto): Promise<void> {
		this._commonTemplateTokens.clear();
		this._nestedSubsystemFlags.clear();
		const tasks: Promise<void>[] = [];
		for (const src of dto.sources) {
			if (src.schemaSupported === false) {
				continue;
			}
			for (const g of src.groups) {
				const allItems = [...g.items, ...(g.subgroups ?? []).flatMap((sg) => sg.items)];
				for (const item of allItems) {
					if (!item.relativePath) {
						continue;
					}
					const type = normalizeMetadataObjectType(item.objectType);
					const abs = path.join(workspaceRoot, item.relativePath);
					if (type === 'CommonTemplate') {
						tasks.push(
							resolveTemplateMenuToken(abs).then((token) => {
								this._commonTemplateTokens.set(abs, token);
							})
						);
					} else if (type === 'Subsystem') {
						tasks.push(
							hasNestedSubsystemChildrenAsync(abs).then((hasNested) => {
								this._nestedSubsystemFlags.set(abs, hasNested);
							})
						);
					}
				}
			}
		}
		await Promise.all(tasks);
	}

	setSubsystemFilter(
		subsystemName: string,
		allowedObjectNames: ReadonlySet<string>,
		allowedObjectKeys?: ReadonlySet<string>,
		allowedSubsystemNames?: ReadonlySet<string>,
		caption?: string
	): void {
		this._subsystemFilter = {
			subsystemName,
			allowedObjectNames,
			allowedObjectKeys,
			allowedSubsystemNames,
			caption,
		};
		this._onDidChange.fire(undefined);
	}

	clearSubsystemFilter(): void {
		if (!this._subsystemFilter) {
			return;
		}
		this._subsystemFilter = undefined;
		this._onDidChange.fire(undefined);
	}

	getSubsystemFilterName(): string | undefined {
		return this._subsystemFilter?.subsystemName;
	}

	getSubsystemFilterCaption(): string | undefined {
		const filter = this._subsystemFilter;
		return filter ? filter.caption ?? `подсистема «${filter.subsystemName}»` : undefined;
	}

	setTextFilter(query: string): void {
		const terms = query
			.trim()
			.toLowerCase()
			.split(/\s+/)
			.filter((term) => term.length > 0);
		const next = terms.length > 0 ? { query: query.trim(), terms } : undefined;
		if (next?.query === this._textFilter?.query) {
			return;
		}
		this._textFilter = next;
		this._onDidChange.fire(undefined);
	}

	getTextFilter(): string | undefined {
		return this._textFilter?.query;
	}

	listSubsystemLeaves(): MetadataLeafTreeItem[] {
		const out: MetadataLeafTreeItem[] = [];
		for (const bySource of this._subsystemsBySource.values()) {
			out.push(...bySource.values());
		}
		return out;
	}

	private makeLeaf(
		sourceId: string,
		groupId: string,
		subgroupId: string | undefined,
		item: MetadataItemDto,
		workspaceRoot: string,
		cfgAbs: string | undefined,
		metaAbs: string | undefined,
		supportRulesOpen?: boolean,
		supportGeneration?: string
	): MetadataLeafTreeItem {
		const rel = item.relativePath?.length ? item.relativePath : undefined;
		const abs = rel ? path.join(workspaceRoot, rel) : undefined;
		const leaf = new MetadataLeafTreeItem(
			sourceId,
			groupId,
			subgroupId,
			item.objectType,
			item.name,
			rel,
			item.objectBelonging,
			workspaceRoot,
			this._context.extensionUri,
			cfgAbs,
			metaAbs,
			resolveMetadataOpen(item.open, workspaceRoot),
			item.support,
			supportRulesOpen,
			supportGeneration,
			item.synonym,
			abs
				? {
						templateToken: this._commonTemplateTokens.get(abs),
						hasNestedSubsystems: this._nestedSubsystemFlags.get(abs),
					}
				: undefined
		);
		this.leafSearchKey(leaf);
		return leaf;
	}

	private rebuildItemCache(workspaceRoot: string, dto: ProjectMetadataTreeDto): void {
		this._sourceItems = [];
		this._groupsBySource.clear();
		this._subgroupsByGroup.clear();
		this._leavesByGroup.clear();
		this._leavesBySubgroup.clear();
		this._flatLeavesBySource.clear();
		this._notesBySource.clear();
		this._objectSectionsByLeaf.clear();
		this._objectNodesBySection.clear();
		this._tabularAttrsByNode.clear();
		this._httpMethodsByNode.clear();
		this._nestedChildrenByNode.clear();
		this._nestedSubsystemChildrenByLeaf.clear();
		this._subsystemsBySource.clear();

		const expanded = this.expandedSources();
		for (const src of dto.sources) {
			const cfgRel = src.configurationXmlRelativePath;
			const cfgAbs = cfgRel.length > 0 ? path.join(workspaceRoot, cfgRel) : undefined;
			const metaAbs = path.join(workspaceRoot, src.metadataRootRelativePath);
			const unsupported = src.schemaSupported === false;
			const sItem = new MetadataSourceTreeItem(
				src.id,
				src.label,
				src.kind,
				cfgAbs,
				metaAbs,
				expanded?.has(src.id),
				src.support,
				src.supportEditingEnabled,
				src.supportGeneration,
				unsupported ? (src.schemaVersion ?? '') : undefined,
				src.version
			);
			const sourceIcon = metadataSourceIcon(src.kind, this._context.extensionUri);
			sItem.iconPath = sourceIcon;
			this._sourceItems.push(sItem);

			if (unsupported) {
				log.warn(
					`расширение ${src.label} в ${src.metadataRootRelativePath}: формат выгрузки ${src.schemaVersion} не поддерживается, состав не прочитан`
				);
				this._notesBySource.set(src.id, new MetadataSourceNoteTreeItem(src.id, src.schemaVersion ?? ''));
				this._groupsBySource.set(src.id, []);
				continue;
			}

			if (isExternalArtifactSourceKind(src.kind)) {
				const flat = src.groups.flatMap((g) =>
					g.items.map((it) => this.makeLeaf(src.id, g.id, undefined, it, workspaceRoot, undefined, undefined))
				);
				this._flatLeavesBySource.set(src.id, flat);
				this._groupsBySource.set(src.id, []);
				continue;
			}

			const groups: MetadataMdGroupTreeItem[] = [];
			const subsystemsIndex = new Map<string, MetadataLeafTreeItem>();
			for (const g of src.groups) {
				const subs = g.subgroups;
				const hasNested = (subs?.length ?? 0) > 0;
				const gItem = new MetadataMdGroupTreeItem(
					src.id,
					g.id,
					g.label,
					g.iconHint,
					hasNested || g.items.length > 0,
					hasNested,
					cfgAbs,
					metaAbs
				);
				gItem.iconPath = metadataGroupIcon(
					g.id,
					this._context.extensionUri,
					g.iconHint,
					preferredObjectType(g.id, g.items)
				);
				groups.push(gItem);
				const gKey = groupKey(src.id, g.id);

				if (hasNested && subs) {
					const subNodes: MetadataMdSubgroupTreeItem[] = [];
					for (const sg of subs) {
						const sgItem = new MetadataMdSubgroupTreeItem(
							src.id,
							g.id,
							sg.id,
							sg.label,
							sg.iconHint,
							sg.items.length > 0,
							cfgAbs,
							metaAbs
						);
						sgItem.iconPath = metadataGroupIcon(
							sg.id,
							this._context.extensionUri,
							sg.iconHint,
							preferredObjectType(sg.id, sg.items)
						);
						subNodes.push(sgItem);
						const leaves = sg.items.map((it) => {
							const leaf = this.makeLeaf(
								src.id,
								g.id,
								sg.id,
								it,
								workspaceRoot,
								cfgAbs,
								metaAbs,
								src.supportEditingEnabled === true,
								src.supportGeneration
							);
							if (normalizeMetadataObjectType(it.objectType) === 'Subsystem') {
								subsystemsIndex.set(it.name, leaf);
							}
							return leaf;
						});
						this._leavesBySubgroup.set(subgroupKey(src.id, g.id, sg.id), leaves);
					}
					this._subgroupsByGroup.set(gKey, subNodes);
				}

				this._leavesByGroup.set(
					gKey,
					g.items.map((it) =>
						this.makeLeaf(
							src.id,
							g.id,
							undefined,
							it,
							workspaceRoot,
							cfgAbs,
							metaAbs,
							src.supportEditingEnabled === true,
							src.supportGeneration
						)
					)
				);
			}
			this._subsystemsBySource.set(src.id, subsystemsIndex);
			this._groupsBySource.set(src.id, groups);
		}
	}

	async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
		if (!this._workspaceRoot) {
			return [];
		}
		if (!element) {
			if (this._notice) {
				return [new MetadataNoticeTreeItem(this._notice)];
			}
			if (this._lastError) {
				return [new MetadataErrorTreeItem(this._lastError.trim())];
			}
			if (this._textFilter && !this.anySourceHasMatches()) {
				const empty = new vscode.TreeItem(
					`Ничего не найдено: «${this._textFilter.query}»`,
					vscode.TreeItemCollapsibleState.None
				);
				empty.iconPath = new vscode.ThemeIcon('search');
				return [empty];
			}
			return this._sourceItems.filter((source) => this.sourceShown(source));
		}
		if (element instanceof MetadataSourceTreeItem) {
			const note = this._notesBySource.get(element.sourceId);
			if (note) {
				return [note];
			}
			const flat = this._flatLeavesBySource.get(element.sourceId);
			return flat ? this.filterLeaves(flat) : this.filterGroups(this._groupsBySource.get(element.sourceId) ?? []);
		}
		if (element instanceof MetadataMdGroupTreeItem) {
			const sk = groupKey(element.sourceId, element.groupId);
			const nested = this._subgroupsByGroup.get(sk);
			const leaves = this.filterLeaves(this._leavesByGroup.get(sk) ?? []);
			return nested && nested.length > 0 ? [...this.filterSubgroups(nested), ...leaves] : leaves;
		}
		if (element instanceof MetadataMdSubgroupTreeItem) {
			return this.filterLeaves(
				this._leavesBySubgroup.get(subgroupKey(element.sourceId, element.groupId, element.subgroupId)) ?? []
			);
		}
		if (element instanceof MetadataLeafTreeItem) {
			return normalizeMetadataObjectType(element.objectType) === 'Subsystem'
				? this.loadNestedSubsystemChildren(element)
				: this.loadObjectStructureSections(element);
		}
		if (element instanceof MetadataObjectSectionTreeItem) {
			return this._objectNodesBySection.get(element.key) ?? [];
		}
		if (element instanceof MetadataObjectNodeTreeItem) {
			if (element.nodeKind === 'tabularSection') {
				return this._tabularAttrsByNode.get(element.key) ?? [];
			}
			if (element.nodeKind === 'urlTemplate') {
				return this._httpMethodsByNode.get(element.key) ?? [];
			}
			if (
				element.nodeKind === 'table' ||
				element.nodeKind === 'cube' ||
				element.nodeKind === 'dimensionTable'
			) {
				return this._nestedChildrenByNode.get(element.key) ?? [];
			}
		}
		return [];
	}

	private sourceShown(source: MetadataSourceTreeItem): boolean {
		if (!this._textFilter && !this._subsystemFilter) {
			return true;
		}
		const flat = this._flatLeavesBySource.get(source.sourceId);
		return flat
			? this.filterLeaves(flat).length > 0
			: this.filterGroups(this._groupsBySource.get(source.sourceId) ?? []).length > 0;
	}

	private anySourceHasMatches(): boolean {
		return this._sourceItems.some((source) => this.sourceShown(source));
	}

	private filterGroups(groups: MetadataMdGroupTreeItem[]): MetadataMdGroupTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return groups;
		}
		return groups.filter((group) => {
			const key = groupKey(group.sourceId, group.groupId);
			const hasDirect = this.filterLeaves(this._leavesByGroup.get(key) ?? []).length > 0;
			const hasNested = this.filterSubgroups(this._subgroupsByGroup.get(key) ?? []).length > 0;
			if (!hasDirect && !hasNested) {
				return false;
			}
			if (group.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
				group.collapsibleState = this._textFilter
					? vscode.TreeItemCollapsibleState.Expanded
					: vscode.TreeItemCollapsibleState.Collapsed;
			}
			return true;
		});
	}

	private filterSubgroups(subgroups: MetadataMdSubgroupTreeItem[]): MetadataMdSubgroupTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return subgroups;
		}
		return subgroups.filter((subgroup) => {
			const hasMatches =
				this.filterLeaves(
					this._leavesBySubgroup.get(subgroupKey(subgroup.sourceId, subgroup.groupId, subgroup.subgroupId)) ??
						[]
				).length > 0;
			if (hasMatches && subgroup.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
				subgroup.collapsibleState = this._textFilter
					? vscode.TreeItemCollapsibleState.Expanded
					: vscode.TreeItemCollapsibleState.Collapsed;
			}
			return hasMatches;
		});
	}

	isHiddenByFilter(item: vscode.TreeItem): boolean {
		if (!this._subsystemFilter && !this._textFilter) {
			return false;
		}
		const leaf =
			item instanceof MetadataObjectNodeTreeItem || item instanceof MetadataObjectSectionTreeItem
				? item.owner
				: item;
		return leaf instanceof MetadataLeafTreeItem ? this.filterLeaves([leaf]).length === 0 : false;
	}

	private filterLeaves(leaves: MetadataLeafTreeItem[]): MetadataLeafTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return leaves;
		}
		return leaves.filter(
			(leaf) => this.isLeafAllowedBySubsystemFilter(leaf) && this.isLeafAllowedByTextFilter(leaf)
		);
	}

	private leafSearchKey(leaf: MetadataLeafTreeItem): string {
		let key = this._leafSearchText.get(leaf);
		if (key === undefined) {
			const labelStr = typeof leaf.label === 'string' ? leaf.label : leaf.label?.label ?? '';
			key = `${labelStr}\0${leaf.synonym ?? ''}\0${leaf.name}`.toLowerCase();
			this._leafSearchText.set(leaf, key);
		}
		return key;
	}

	private isLeafAllowedByTextFilter(leaf: MetadataLeafTreeItem): boolean {
		if (!this._textFilter) {
			return true;
		}
		const haystack = this.leafSearchKey(leaf);
		return this._textFilter.terms.every((term) => haystack.includes(term));
	}

	private isLeafAllowedBySubsystemFilter(leaf: MetadataLeafTreeItem): boolean {
		if (!this._subsystemFilter) {
			return true;
		}
		const subsystemNames = this._subsystemFilter.allowedSubsystemNames;
		if (normalizeMetadataObjectType(leaf.objectType) === 'Subsystem') {
			if (leaf.name === this._subsystemFilter.subsystemName || subsystemNames?.has(leaf.name)) {
				return true;
			}
		}
		const objectKey = `${normalizeMetadataObjectType(leaf.objectType)}.${leaf.name}`;
		return Boolean(
			this._subsystemFilter.allowedObjectKeys?.has(objectKey) ||
				this._subsystemFilter.allowedObjectNames.has(leaf.name)
		);
	}

	private countFilteredLeaves(leaves: readonly MetadataLeafTreeItem[]): number {
		if (!this._subsystemFilter && !this._textFilter) {
			return leaves.length;
		}
		let count = 0;
		for (const leaf of leaves) {
			if (this.isLeafAllowedBySubsystemFilter(leaf) && this.isLeafAllowedByTextFilter(leaf)) {
				count += 1;
			}
		}
		return count;
	}

	hasMetadataSources(): boolean {
		return this._sourceItems.length > 0 && !this._notice && !this._lastError;
	}

	hasSubgroups(sourceId: string, groupId: string): boolean {
		return (this._subgroupsByGroup.get(groupKey(sourceId, groupId))?.length ?? 0) > 0;
	}

	getSubgroupCount(subgroupId: string, sourceId?: string, groupId?: string): number {
		if (sourceId !== undefined && groupId !== undefined) {
			return this.countFilteredLeaves(this._leavesBySubgroup.get(subgroupKey(sourceId, groupId, subgroupId)) ?? []);
		}
		let total = 0;
		const suffix = `|${subgroupId}`;
		const prefix = sourceId !== undefined ? `${sourceId}|` : undefined;
		for (const [key, leaves] of this._leavesBySubgroup.entries()) {
			if (key.endsWith(suffix) && (!prefix || key.startsWith(prefix))) {
				total += this.countFilteredLeaves(leaves);
			}
		}
		return total;
	}

	getGroupCount(groupId: string, sourceId?: string): number {
		if (sourceId !== undefined) {
			const gk = groupKey(sourceId, groupId);
			let total = this.countFilteredLeaves(this._leavesByGroup.get(gk) ?? []);
			for (const sg of this._subgroupsByGroup.get(gk) ?? []) {
				total += this.getSubgroupCount(sg.subgroupId, sourceId, groupId);
			}
			return total;
		}
		let total = 0;
		const suffix = `|${groupId}`;
		for (const [key, leaves] of this._leavesByGroup.entries()) {
			if (key.endsWith(suffix)) {
				total += this.countFilteredLeaves(leaves);
			}
		}
		for (const [gk, subs] of this._subgroupsByGroup.entries()) {
			if (gk.endsWith(suffix)) {
				const sid = gk.slice(0, gk.length - suffix.length);
				for (const sg of subs) {
					total += this.getSubgroupCount(sg.subgroupId, sid, groupId);
				}
			}
		}
		return total;
	}

	getSourceCount(sourceId: string): number {
		const flat = this._flatLeavesBySource.get(sourceId);
		if (flat) {
			return this.countFilteredLeaves(flat);
		}
		return (this._groupsBySource.get(sourceId) ?? []).reduce(
			(sum, g) => sum + this.getGroupCount(g.groupId, sourceId),
			0
		);
	}

	getTotalObjectCount(): number {
		let total = 0;
		for (const leaves of this._flatLeavesBySource.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		for (const leaves of this._leavesByGroup.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		for (const leaves of this._leavesBySubgroup.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		return total;
	}

	collectNavigatorSearchMatches(maxMatches = 500): NavigatorSearchResult {
		const sources: NavigatorSearchSourceMatch[] = [];
		let totalMatches = 0;
		let truncated = false;

		const pickLeaves = (leaves: readonly MetadataLeafTreeItem[]): MetadataLeafTreeItem[] => {
			const matched: MetadataLeafTreeItem[] = [];
			for (const leaf of leaves) {
				if (!this.isLeafAllowedBySubsystemFilter(leaf) || !this.isLeafAllowedByTextFilter(leaf)) {
					continue;
				}
				if (totalMatches >= maxMatches) {
					truncated = true;
					break;
				}
				matched.push(leaf);
				totalMatches += 1;
			}
			return matched;
		};

		for (const src of this._sourceItems) {
			if (truncated) {
				break;
			}
			if (this._notesBySource.has(src.sourceId)) {
				continue;
			}
			const flat = this._flatLeavesBySource.get(src.sourceId);
			if (flat) {
				const flatLeaves = pickLeaves(flat);
				if (flatLeaves.length > 0) {
					sources.push({ source: src, flatLeaves, groups: [], matchCount: flatLeaves.length });
				}
				continue;
			}

			const groups: NavigatorSearchGroupMatch[] = [];
			let srcMatchCount = 0;
			for (const grp of this._groupsBySource.get(src.sourceId) ?? []) {
				if (truncated) {
					break;
				}
				const gk = groupKey(src.sourceId, grp.groupId);
				const directLeaves = pickLeaves(this._leavesByGroup.get(gk) ?? []);
				const subgroups: NavigatorSearchSubgroupMatch[] = [];
				let grpMatchCount = directLeaves.length;

				for (const sg of this._subgroupsByGroup.get(gk) ?? []) {
					if (truncated) {
						break;
					}
					const sgLeaves = pickLeaves(
						this._leavesBySubgroup.get(subgroupKey(src.sourceId, grp.groupId, sg.subgroupId)) ?? []
					);
					if (sgLeaves.length > 0) {
						subgroups.push({ subgroup: sg, leaves: sgLeaves });
						grpMatchCount += sgLeaves.length;
					}
				}
				if (grpMatchCount > 0) {
					groups.push({ group: grp, leaves: directLeaves, subgroups });
					srcMatchCount += grpMatchCount;
				}
			}
			if (groups.length > 0) {
				sources.push({ source: src, groups, matchCount: srcMatchCount });
			}
		}

		return { sources, totalMatches, truncated };
	}

	findLeafForFile(fileAbs: string): MetadataLeafTreeItem | undefined {
		for (const leaves of [
			...this._flatLeavesBySource.values(),
			...this._leavesByGroup.values(),
			...this._leavesBySubgroup.values(),
		]) {
			for (const leaf of leaves) {
				const objectXml = leaf.resourceUri?.fsPath;
				if (objectXml && metadataObjectOwnsFile(objectXml, fileAbs)) {
					return leaf;
				}
			}
		}
		return undefined;
	}

	async findNodeForFile(fileAbs: string): Promise<vscode.TreeItem | undefined> {
		const leaf = this.findLeafForFile(fileAbs);
		if (!leaf?.resourceUri) {
			const targetNorm = path.normalize(fileAbs).toLowerCase();
			return (
				leaf ??
				this._sourceItems.find(
					(s) => s.configurationXmlAbs && path.normalize(s.configurationXmlAbs).toLowerCase() === targetNorm
				)
			);
		}
		const child = objectChildFromFilePath(leaf.resourceUri.fsPath, fileAbs);
		if (!child) {
			return leaf;
		}
		const sections = await this.getChildren(leaf);
		const section = sections.find(
			(item): item is MetadataObjectSectionTreeItem =>
				item instanceof MetadataObjectSectionTreeItem && item.sectionKind === child.sectionKind
		);
		if (!section) {
			return leaf;
		}
		const nodes = await this.getChildren(section);
		return (
			nodes.find(
				(item): item is MetadataObjectNodeTreeItem =>
					item instanceof MetadataObjectNodeTreeItem && item.name === child.name
			) ?? leaf
		);
	}

	getParent(element: vscode.TreeItem): vscode.TreeItem | undefined {
		if (element instanceof MetadataObjectSectionTreeItem) {
			return element.owner;
		}
		if (element instanceof MetadataObjectNodeTreeItem) {
			if (element.nodeKind === 'tabularAttribute' || element.nodeKind === 'httpMethod') {
				const map = element.nodeKind === 'tabularAttribute' ? this._tabularAttrsByNode : this._httpMethodsByNode;
				for (const [nodeKey, children] of map.entries()) {
					if (children.some((it) => it.key === element.key)) {
						for (const sectionNodes of this._objectNodesBySection.values()) {
							const parent = sectionNodes.find((it) => it.key === nodeKey);
							if (parent) {
								return parent;
							}
						}
					}
				}
				return undefined;
			}
			for (const [sectionKey, children] of this._objectNodesBySection.entries()) {
				if (children.some((it) => it.key === element.key)) {
					for (const sections of this._objectSectionsByLeaf.values()) {
						const parent = sections.find((it) => it.key === sectionKey);
						if (parent) {
							return parent;
						}
					}
				}
			}
			return undefined;
		}
		if (element instanceof MetadataSourceNoteTreeItem) {
			return this._sourceItems.find((s) => s.sourceId === element.sourceId);
		}
		if (element instanceof MetadataLeafTreeItem) {
			if (element instanceof MetadataSubsystemChildTreeItem) {
				return element.parentLeaf;
			}
			if (element.subgroupId) {
				return this._subgroupsByGroup
					.get(groupKey(element.sourceId, element.groupId))
					?.find((s) => s.subgroupId === element.subgroupId);
			}
			return this._groupsBySource.get(element.sourceId)?.find((g) => g.groupId === element.groupId);
		}
		if (element instanceof MetadataMdSubgroupTreeItem) {
			return this._groupsBySource.get(element.sourceId)?.find((g) => g.groupId === element.groupId);
		}
		if (element instanceof MetadataMdGroupTreeItem) {
			return this._sourceItems.find((s) => s.sourceId === element.sourceId);
		}
		return undefined;
	}

	private async cachedTemplateTokenAsync(
		objectFile: string,
		templateName?: string,
		relativeTemplateDir?: string
	): Promise<TemplateMenuToken | undefined> {
		const cacheKey = `${objectFile}\0${templateName ?? ''}\0${relativeTemplateDir ?? ''}`;
		if (this._templateTokenCache.has(cacheKey)) {
			return this._templateTokenCache.get(cacheKey);
		}
		const token = await resolveTemplateMenuToken(objectFile, templateName, relativeTemplateDir);
		this._templateTokenCache.set(cacheKey, token);
		return token;
	}

	private async buildNestedTemplatesSection(
		leaf: MetadataLeafTreeItem,
		ownerKey: string,
		templates: ReadonlyArray<{ name: string }>,
		ownerTarget: EdtTemplateOwnerTarget,
		childSupport: (nodeKind: MetadataNodeKind, name: string) => string | undefined
	): Promise<MetadataObjectSectionTreeItem> {
		const tplSection = new MetadataObjectSectionTreeItem(
			`${ownerKey}|templates`,
			'templates',
			`Макеты (${templates.length})`,
			templates.length > 0,
			this._context.extensionUri,
			leaf,
			ownerTarget
		);
		const nodes = await Promise.all(
			templates.map(async (tpl, tIdx) => {
				const relDir = leaf.resourceUri
					? resolveNestedTemplateDir(leaf.resourceUri.fsPath, tpl.name, ownerTarget)
					: undefined;
				const token = leaf.resourceUri
					? await this.cachedTemplateTokenAsync(leaf.resourceUri.fsPath, tpl.name, relDir)
					: undefined;
				return new MetadataObjectNodeTreeItem(
					`${ownerKey}|tpl|${tpl.name}|${tIdx}`,
					'template',
					tpl.name,
					tpl.name,
					false,
					this._context.extensionUri,
					leaf,
					undefined,
					childSupport('template', tpl.name),
					undefined,
					ownerTarget,
					token
				);
			})
		);
		this._objectNodesBySection.set(tplSection.key, nodes);
		return tplSection;
	}

	private async loadObjectStructureSections(leaf: MetadataLeafTreeItem): Promise<vscode.TreeItem[]> {
		if (!leaf.resourceUri) {
			return [];
		}
		const sectionSpecs = sectionSpecsForObjectType(leaf.objectType);
		if (sectionSpecs.length === 0) {
			return [];
		}
		const leafKey = `${leaf.sourceId}|${leaf.groupId}|${leaf.subgroupId ?? ''}|${leaf.objectType}|${leaf.name}`;
		const cached = this._objectSectionsByLeaf.get(leafKey);
		if (cached) {
			return cached;
		}

		let dto: MdObjectStructureDto = {
			kind: '',
			internalName: leaf.name,
			attributes: [],
			tabularSections: [],
			forms: [],
			commands: [],
			templates: [],
		};
		if (STRUCTURE_SUPPORTED_OBJECT_TYPES.has(normalizeMetadataObjectType(leaf.objectType))) {
			try {
				if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
					throw new Error('Структура объекта поддерживается только в формате 1C:EDT (.mdo).');
				}
				const raw = readEdtObjectStructure(leaf.resourceUri.fsPath);
				dto = {
					...raw,
					forms: raw.forms.map((f) => (typeof f === 'string' ? f : f.name)),
					templates: raw.templates.map((t) => (typeof t === 'string' ? t : t.name)),
				};
			} catch (e) {
				log.warn(`структура: ${e instanceof Error ? e.message : String(e)}`);
			}
		}

		const childStates = await this.loadChildSupportStates(leaf);
		const childSupport = (nodeKind: MetadataNodeKind, name: string, tabularSection?: string): string | undefined => {
			const subdir = nodeKind === 'form' ? 'Forms' : nodeKind === 'template' ? 'Templates' : undefined;
			if (subdir && leaf.resourceUri) {
				const isEdt = formatOfFile(leaf.resourceUri.fsPath) === 'edt';
				const stem = path.basename(leaf.resourceUri.fsPath, isEdt ? '.mdo' : '.xml');
				return childStates.get(isEdt ? `${stem}/${subdir}/${name}` : `${stem}/${subdir}/${name}.xml`);
			}
			const elementKey = childSupportElementKey(nodeKind, name, tabularSection);
			return elementKey ? childStates.get(elementKey) : undefined;
		};

		const sections: MetadataObjectSectionTreeItem[] = [];
		for (const spec of sectionSpecs) {
			const sectionKey = `${leafKey}|${spec.kind}`;
			if (spec.source === 'tabularSections') {
				const tabularSections = objectStructureTabularSectionsList(dto.tabularSections);
				const tsSection = new MetadataObjectSectionTreeItem(
					sectionKey,
					spec.kind,
					`${spec.title} (${tabularSections.length})`,
					tabularSections.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(tsSection);
				const tsNodes = tabularSections.map((ts) => {
					const node = new MetadataObjectNodeTreeItem(
						`${sectionKey}|${ts.name}`,
						'tabularSection',
						ts.name,
						ts.name,
						ts.attributes.length > 0,
						this._context.extensionUri,
						leaf,
						ts.name,
						childSupport('tabularSection', ts.name)
					);
					this._tabularAttrsByNode.set(
						node.key,
						ts.attributes.map(
							(it, idx) =>
								new MetadataObjectNodeTreeItem(
									`${node.key}|${it.name}|${idx}`,
									'tabularAttribute',
									it.name,
									it.name,
									false,
									this._context.extensionUri,
									leaf,
									ts.name,
									childSupport('tabularAttribute', it.name, ts.name)
								)
						)
					);
					return node;
				});
				this._objectNodesBySection.set(sectionKey, tsNodes);
				continue;
			}

			if (spec.source === 'urlTemplates') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const methodsByTpl = await readHttpUrlTemplateMethodsAsync(leaf.resourceUri.fsPath);
				const urlSection = new MetadataObjectSectionTreeItem(
					sectionKey,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(urlSection);
				const urlNodes = items.map((itemName, index) => {
					const methods = methodsByTpl.get(itemName) ?? [];
					const urlNode = new MetadataObjectNodeTreeItem(
						`${sectionKey}|${itemName}|${index}`,
						'urlTemplate',
						itemName,
						itemName,
						methods.length > 0,
						this._context.extensionUri,
						leaf,
						undefined,
						childSupport('urlTemplate', itemName)
					);
					if (methods.length > 0) {
						this._httpMethodsByNode.set(
							urlNode.key,
							methods.map(
								(m, mIdx) =>
									new MetadataObjectNodeTreeItem(
										`${urlNode.key}|${m.name}|${mIdx}`,
										'httpMethod',
										m.name,
										m.httpMethod && m.httpMethod !== m.name ? `${m.name} (${m.httpMethod})` : m.name,
										false,
										this._context.extensionUri,
										leaf,
										undefined,
										undefined,
										m.handler
									)
							)
						);
					}
					return urlNode;
				});
				this._objectNodesBySection.set(sectionKey, urlNodes);
				continue;
			}

			if (spec.source === 'tables') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const section = new MetadataObjectSectionTreeItem(
					sectionKey,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(section);
				const nodes = await Promise.all(
					items.map(async (tableName, index) => {
						const nodeKey = `${sectionKey}|${tableName}|${index}`;
						const ownerTarget: EdtTemplateOwnerTarget = { kind: 'table', tableName };
						const tplSec = await this.buildNestedTemplatesSection(
							leaf,
							nodeKey,
							dto.nestedTemplates?.[`table:${tableName}`] ?? [],
							ownerTarget,
							childSupport
						);
						this._nestedChildrenByNode.set(nodeKey, [tplSec]);
						return new MetadataObjectNodeTreeItem(
							nodeKey,
							'table',
							tableName,
							tableName,
							true,
							this._context.extensionUri,
							leaf,
							undefined,
							childSupport('table', tableName),
							undefined,
							ownerTarget
						);
					})
				);
				this._objectNodesBySection.set(sectionKey, nodes);
				continue;
			}

			if (spec.source === 'cubes') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const section = new MetadataObjectSectionTreeItem(
					sectionKey,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(section);
				const nodes = await Promise.all(
					items.map(async (cubeName, index) => {
						const nodeKey = `${sectionKey}|${cubeName}|${index}`;
						const cubeTarget: EdtTemplateOwnerTarget = { kind: 'cube', cubeName };
						const cubeTplSec = await this.buildNestedTemplatesSection(
							leaf,
							nodeKey,
							dto.nestedTemplates?.[`cube:${cubeName}`] ?? [],
							cubeTarget,
							childSupport
						);
						const dimPrefix = `dimensionTable:${cubeName}::`;
						const dimEntries = Object.entries(dto.nestedTemplates ?? {}).filter(([k]) =>
							k.startsWith(dimPrefix)
						);
						const dimNodes = await Promise.all(
							dimEntries.map(async ([dimKey, dimTpls], dIdx) => {
								const dimName = dimKey.slice(dimPrefix.length);
								const dimNodeKey = `${nodeKey}|dim|${dimName}|${dIdx}`;
								const dimTarget: EdtTemplateOwnerTarget = {
									kind: 'dimensionTable',
									cubeName,
									dimensionTableName: dimName,
								};
								const dimTplSec = await this.buildNestedTemplatesSection(
									leaf,
									dimNodeKey,
									dimTpls,
									dimTarget,
									childSupport
								);
								this._nestedChildrenByNode.set(dimNodeKey, [dimTplSec]);
								return new MetadataObjectNodeTreeItem(
									dimNodeKey,
									'dimensionTable',
									dimName,
									dimName,
									true,
									this._context.extensionUri,
									leaf,
									undefined,
									undefined,
									undefined,
									dimTarget
								);
							})
						);
						this._nestedChildrenByNode.set(nodeKey, [cubeTplSec, ...dimNodes]);
						return new MetadataObjectNodeTreeItem(
							nodeKey,
							'cube',
							cubeName,
							cubeName,
							true,
							this._context.extensionUri,
							leaf,
							undefined,
							childSupport('cube', cubeName),
							undefined,
							cubeTarget
						);
					})
				);
				this._objectNodesBySection.set(sectionKey, nodes);
				continue;
			}

			const items = objectStructureItemsForSection(dto, spec.source);
			const section = new MetadataObjectSectionTreeItem(
				sectionKey,
				spec.kind,
				`${spec.title} (${items.length})`,
				items.length > 0,
				this._context.extensionUri,
				leaf
			);
			sections.push(section);
			const sectionNodes = await Promise.all(
				items.map(async (itemName, index) => {
					const token =
						spec.nodeKind === 'template' && leaf.resourceUri
							? await this.cachedTemplateTokenAsync(leaf.resourceUri.fsPath, itemName)
							: undefined;
					return new MetadataObjectNodeTreeItem(
						`${sectionKey}|${itemName}|${index}`,
						spec.nodeKind,
						itemName,
						itemName,
						false,
						this._context.extensionUri,
						leaf,
						undefined,
						childSupport(spec.nodeKind, itemName),
						undefined,
						undefined,
						token
					);
				})
			);
			this._objectNodesBySection.set(sectionKey, sectionNodes);
		}
		this._objectSectionsByLeaf.set(leafKey, sections);
		return sections;
	}

	private async loadChildSupportStates(leaf: MetadataLeafTreeItem): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		if (!supportEnabled() || !leaf.resourceUri || (leaf.support !== 'locked' && leaf.support !== 'editable')) {
			return out;
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			return out;
		}
		try {
			const states = await readEdtObjectSupportStates(leaf.resourceUri.fsPath);
			for (const [key, state] of Object.entries(states)) {
				if (typeof state === 'string' && state.length > 0) {
					out.set(key.startsWith('element:') ? key : key.split('/').slice(1).join('/'), state);
				}
			}
		} catch (e) {
			log.warn(`поддержка состава: ${e instanceof Error ? e.message : String(e)}`);
		}
		return out;
	}

	private async loadNestedSubsystemChildren(leaf: MetadataLeafTreeItem): Promise<vscode.TreeItem[]> {
		if (!leaf.resourceUri || !leaf.configurationXmlAbs || !leaf.metadataRootAbs) {
			return [];
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			return [];
		}
		const leafKey = `${leaf.sourceId}|${leaf.groupId}|${leaf.subgroupId ?? ''}|${leaf.objectType}|${leaf.name}|${leaf.relativePath ?? ''}`;
		const cached = this._nestedSubsystemChildrenByLeaf.get(leafKey);
		if (cached) {
			return cached;
		}
		try {
			const dto = await readEdtObjectProperties(leaf.resourceUri.fsPath);
			const nestedNames = (dto.nestedSubsystems ?? [])
				.filter((x): x is string => typeof x === 'string' && x.length > 0)
				.map((s) => (s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s));
			const sourceSubsystems = this._subsystemsBySource.get(leaf.sourceId) ?? new Map<string, MetadataLeafTreeItem>();
			const children: MetadataSubsystemChildTreeItem[] = [];
			for (const nestedName of nestedNames) {
				if (this.hasSubsystemAncestorWithName(leaf, nestedName)) {
					continue;
				}
				const tmpl = sourceSubsystems.get(nestedName) ?? (await this.deriveNestedSubsystemLeaf(leaf, nestedName));
				if (!tmpl) {
					continue;
				}
				const nestedAbs = tmpl.resourceUri?.fsPath;
				const hasNested = nestedAbs ? await hasNestedSubsystemChildrenAsync(nestedAbs) : false;
				children.push(
					new MetadataSubsystemChildTreeItem(
						leaf,
						tmpl.sourceId,
						tmpl.groupId,
						tmpl.subgroupId,
						tmpl.objectType,
						tmpl.name,
						tmpl.relativePath,
						tmpl.objectBelonging,
						this._workspaceRoot ?? '',
						this._context.extensionUri,
						tmpl.configurationXmlAbs,
						tmpl.metadataRootAbs,
						tmpl.open,
						tmpl.support,
						tmpl.supportRulesOpen,
						tmpl.supportGeneration,
						{ hasNestedSubsystems: hasNested }
					)
				);
			}
			this._nestedSubsystemChildrenByLeaf.set(leafKey, children);
			return children;
		} catch {
			return [];
		}
	}

	private hasSubsystemAncestorWithName(leaf: MetadataLeafTreeItem, subsystemName: string): boolean {
		let cursor: MetadataLeafTreeItem | undefined = leaf;
		while (cursor) {
			if (cursor.name === subsystemName) {
				return true;
			}
			cursor = cursor instanceof MetadataSubsystemChildTreeItem ? cursor.parentLeaf : undefined;
		}
		return false;
	}

	private async deriveNestedSubsystemLeaf(
		parentLeaf: MetadataLeafTreeItem,
		nestedName: string
	): Promise<MetadataLeafTreeItem | undefined> {
		if (!parentLeaf.resourceUri || !this._workspaceRoot) {
			return undefined;
		}
		const candidateAbs = nestedSubsystemFileOf(parentLeaf.resourceUri.fsPath, nestedName);
		if (!(await pathExistsAsync(candidateAbs))) {
			return undefined;
		}
		const rel = path.relative(this._workspaceRoot, candidateAbs).replaceAll('\\', '/');
		return new MetadataLeafTreeItem(
			parentLeaf.sourceId,
			parentLeaf.groupId,
			parentLeaf.subgroupId,
			'Subsystem',
			nestedName,
			rel,
			parentLeaf.objectBelonging,
			this._workspaceRoot,
			this._context.extensionUri,
			parentLeaf.configurationXmlAbs,
			parentLeaf.metadataRootAbs,
			{ action: 'properties' },
			parentLeaf.support,
			parentLeaf.supportRulesOpen,
			parentLeaf.supportGeneration
		);
	}
}

export { MetadataNavigatorController as MetadataTreeDataProvider };
