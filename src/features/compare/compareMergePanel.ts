/**
 * Единое Studio-окно «Сравнение и объединение проектов 1C:EDT» в стиле Araxis Merge + 1C:EDT.
 *
 * Реализует:
 * - Поддержку 2-way / 3-way сравнения по всем 5 источникам (`workspaceProject`, `fileSystem`,
 *   `infobase`, `configFile`, `gitRef`) с автоочисткой временных каталогов и worktree в `dispose()`;
 * - Защиту сервисной базы `DEMOAI27-STR` (`assertSafeDevIbConnection` / `assertSafeInfobaseOperation`),
 *   хранение паролей исключительно в `context.secrets` (`infobaseSecretKey`), проверку доверия к рабочей
 *   области (`ensureWorkspaceTrusted`) перед запуском внешних утилит и проверку несохранённых файлов
 *   (`checkDirtyFiles` -> `vscode.workspace.textDocuments`) перед записью объединения;
 * - Реактивное обновление тем `1C-AGY Studio UI` (`onDidChangeAnyTheme` -> `agyThemeChanged`).
 *
 * @module compareMergePanel
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fssync from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import type { CompareOpenArgs, CompareOpenSourceArg } from '../../shared/compareCommandContract';
import { infobaseSecretKey } from '../../shared/infobaseLinksContract';
import { readInfobases } from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { type WorkspaceProject } from '../../shared/workspace/projectDiscovery';
import { currentRoot, listProjects } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { assertSafeDevIbConnection, parseAllowedDbs, parseProtectedIbPatterns } from '../configuration/incrementalSyncCore';
import {
	assertSafeInfobaseOperation,
	detectDevInfobaseFromEnv,
	readInfobaseLinks,
	resolveInfobasePassword,
	storeInfobasePassword,
} from '../ibases/infobaseLinksStore';
import { OneCLocator } from '../projects/projectRegistryStore';
import {
	applyErpUpgradePreset,
	breakCorrespondence,
	createCompareSessionFromSpecs,
	expandNodeDeep,
	recomputeSessionMetrics,
	setCorrespondence,
	setNodeMergeRule,
	setNodeReviewed,
} from './compareEngine';
import { writeCompareReportToFile, type CompareReportFormat } from './compareReportExporter';
import { detectSourceDirectoryLayout, listContainerSources } from './compareSourceResolver';
import type {
	CompareDeepDetail,
	CompareMode,
	CompareNodeDto,
	CompareSession,
	CompareSourceKind,
	CompareSourceSpec,
	ComparisonFilterKind,
	MatchingStrategy,
	MergeRule,
	SupportState,
} from './compareTypes';
import { executeMerge } from './mergeExecutor';
import {
	applyImportedMergeSettings,
	exportEdtMergeSettingsToFile,
	importMergeSettingsFromPath,
} from './mergeSettingsSerializer';

const execFileAsync = promisify(execFile);
const log = logger.scope('compare');

export const COMPARE_MERGE_VIEW_TYPE = '1cAgyCompareMerge';

/** Элемент списка доступных источников сравнения (из окна VS Code или с диска). */
export interface CompareAvailableSourceItem {
	readonly kind: 'workspaceProject' | 'fileSystem';
	readonly target: string;
	readonly label: string;
	readonly group: 'workspace' | 'disk';
	readonly isExtension: boolean;
	readonly solutionName?: string;
}

type SourceSide = 'main' | 'other' | 'ancestor';

interface WebviewNodeSummary {
	readonly id: string;
	readonly mdType: string;
	readonly name: string;
	readonly otherName?: string;
	readonly ancestorName?: string;
	readonly label: string;
	readonly status: CompareNodeDto['status'];
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly twiceChangedSame: boolean;
	readonly mainChanged: boolean;
	readonly otherChanged: boolean;
	readonly orderChanged: boolean;
	readonly hasBslDiff: boolean;
	readonly hasMetadataDiff: boolean;
	readonly supportState: SupportState;
	readonly supportStateOther?: SupportState;
	readonly mergeRule: MergeRule;
	readonly reviewed: boolean;
	readonly subsystemIds: readonly string[];
	readonly matchedBy: CompareNodeDto['matchedBy'];
	readonly manualPaired: boolean;
	readonly fastSkipped: boolean;
	readonly hasMain: boolean;
	readonly hasOther: boolean;
	readonly hasAncestor: boolean;
	readonly hasCustomMerge: boolean;
}

interface CompareRunPayload {
	readonly mode: CompareMode;
	readonly preset?: 'default' | 'erpUpgrade3Way';
	readonly matchingStrategy: MatchingStrategy;
	readonly allowDeleteMainObjects: boolean;
	readonly compareBslWithStructure: boolean;
	readonly readOnly: boolean;
	readonly main: CompareSourceSpec;
	readonly other: CompareSourceSpec;
	readonly ancestor?: CompareSourceSpec;
	readonly externalSettingsPath?: string;
}

interface CompareWebviewMessage {
	readonly type?: string;
	readonly side?: SourceSide;
	readonly kind?: CompareSourceKind;
	readonly target?: string;
	readonly settingsKind?: 'file' | 'dir';
	readonly payload?: CompareRunPayload;
	readonly nodeId?: string;
	readonly rule?: MergeRule;
	readonly reviewed?: boolean;
	readonly fileRelPath?: string;
	readonly text?: string;
	readonly scope?: 'property' | 'childItem' | 'rightsFlag' | 'rightsRow' | 'predefinedRow' | 'bslSection';
	readonly collectionKey?: string;
	readonly itemId?: string;
	readonly mainId?: string;
	readonly otherId?: string;
	readonly ancestorId?: string;
	readonly format?: CompareReportFormat;
	readonly filter?: ComparisonFilterKind;
	readonly search?: string;
	readonly subsystemId?: string;
	readonly supportState?: SupportState;
	readonly relPath?: string;
	readonly allowLockedEdits?: boolean;
}

function normalizeFsKey(p: string): string {
	const resolved = path.resolve(p);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function resolveContainerTargetIfNeeded(spec: CompareOpenSourceArg): CompareOpenSourceArg {
	if (spec.kind !== 'workspaceProject' && spec.kind !== 'fileSystem') {
		return spec;
	}
	const trimmed = spec.target?.trim();
	if (!trimmed) {
		return spec;
	}
	const layout = detectSourceDirectoryLayout(trimmed);
	if (layout.kind === 'unknown') {
		return spec;
	}
	if (normalizeFsKey(layout.projectRoot) === normalizeFsKey(trimmed)) {
		return spec;
	}
	const origBase = path.basename(trimmed);
	const resolvedBase = path.basename(layout.projectRoot);
	return {
		...spec,
		target: layout.projectRoot,
		label: spec.label && normalizeFsKey(spec.label) !== normalizeFsKey(origBase) ? spec.label : resolvedBase,
	};
}

function resolveOpenArgsContainers(args: CompareOpenArgs | undefined): CompareOpenArgs | undefined {
	if (!args) {
		return undefined;
	}
	return {
		...args,
		...(args.main ? { main: resolveContainerTargetIfNeeded(args.main) } : {}),
		...(args.other ? { other: resolveContainerTargetIfNeeded(args.other) } : {}),
		...(args.ancestor ? { ancestor: resolveContainerTargetIfNeeded(args.ancestor) } : {}),
	};
}

function buildAvailableSources(
	workspaceProjects: readonly WorkspaceProject[],
	diskRoots: readonly string[]
): CompareAvailableSourceItem[] {
	const seen = new Set<string>();
	const wsItems: CompareAvailableSourceItem[] = [];
	const diskItems: CompareAvailableSourceItem[] = [];

	const collectFromRoot = (
		rootPath: string,
		group: 'workspace' | 'disk',
		kind: 'workspaceProject' | 'fileSystem',
		fallbackSolutionName?: string
	): void => {
		const candidates = listContainerSources(rootPath);
		if (candidates.length === 0) {
			return;
		}
		const mainCandidate = candidates.find((c) => !c.isExtension);
		const containerSolution = mainCandidate?.name || fallbackSolutionName;
		const bucket = group === 'workspace' ? wsItems : diskItems;

		for (const candidate of candidates) {
			const key = normalizeFsKey(candidate.projectRoot);
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			const solutionName = candidate.isExtension
				? candidate.baseProject || containerSolution
				: candidate.name || containerSolution;
			const label = candidate.isExtension
				? solutionName
					? `${solutionName} → ${candidate.name} (CFE)`
					: `${candidate.name} (CFE)`
				: `${candidate.name} (Конфигурация)`;
			bucket.push({
				kind,
				target: candidate.projectRoot,
				label,
				group,
				isExtension: candidate.isExtension,
				...(solutionName ? { solutionName } : {}),
			});
		}
	};

	for (const p of workspaceProjects) {
		const fallbackSolution = p.parent ? path.basename(p.parent) : p.baseProject;
		collectFromRoot(p.root, 'workspace', 'workspaceProject', fallbackSolution);
	}

	for (const diskRoot of diskRoots) {
		if (!diskRoot?.trim()) {
			continue;
		}
		collectFromRoot(diskRoot, 'disk', 'fileSystem');
	}

	const sortBucket = (a: CompareAvailableSourceItem, b: CompareAvailableSourceItem): number => {
		const extDiff = (a.isExtension ? 1 : 0) - (b.isExtension ? 1 : 0);
		if (extDiff !== 0) {
			return extDiff;
		}
		return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
	};
	wsItems.sort(sortBucket);
	diskItems.sort(sortBucket);

	return [...wsItems, ...diskItems];
}

function toWebviewNodeSummary(node: CompareNodeDto): WebviewNodeSummary {
	return {
		id: node.id,
		mdType: node.mdType,
		name: node.name,
		...(node.otherName ? { otherName: node.otherName } : {}),
		...(node.ancestorName ? { ancestorName: node.ancestorName } : {}),
		label: node.label,
		status: node.status,
		twiceChanged: node.twiceChanged,
		conflicting: node.conflicting,
		twiceChangedSame: node.twiceChangedSame,
		mainChanged: node.mainChanged,
		otherChanged: node.otherChanged,
		orderChanged: node.orderChanged,
		hasBslDiff: node.hasBslDiff,
		hasMetadataDiff: node.hasMetadataDiff,
		supportState: node.supportState,
		...(node.supportStateOther ? { supportStateOther: node.supportStateOther } : {}),
		mergeRule: node.mergeRule,
		reviewed: node.reviewed,
		subsystemIds: node.subsystemIds,
		matchedBy: node.matchedBy,
		manualPaired: node.manualPaired,
		fastSkipped: node.fastSkipped,
		hasMain: Boolean(node.dirRelPathMain || node.mdoRelPathMain),
		hasOther: Boolean(node.dirRelPathOther || node.mdoRelPathOther),
		hasAncestor: Boolean(node.dirRelPathAncestor || node.mdoRelPathAncestor),
		hasCustomMerge:
			node.mergeRule === 'CUSTOM_MERGE' ||
			node.customMergedText !== undefined ||
			(node.customMergedFiles !== undefined && Object.keys(node.customMergedFiles).length > 0),
	};
}

function serializeSessionForWebview(session: CompareSession): Record<string, unknown> {
	return {
		id: session.id,
		mode: session.mode,
		matchingStrategy: session.matchingStrategy,
		options: {
			mode: session.options.mode,
			matchingStrategy: session.options.matchingStrategy,
			allowDeleteMainObjects: Boolean(session.options.allowDeleteMainObjects),
			compareBslWithStructure: session.options.compareBslWithStructure !== false,
			readOnly: Boolean(session.options.readOnly),
			preset: session.options.preset ?? 'default',
		},
		mainSource: session.mainSource,
		otherSource: session.otherSource,
		ancestorSource: session.ancestorSource,
		subsystems: session.subsystems,
		stats: session.stats,
		filterCounts: session.filterCounts,
		nodes: session.nodes.map(toWebviewNodeSummary),
	};
}

function collectDirtyFilesInTargets(absPaths: readonly string[]): string[] {
	const normalizedTargets = absPaths.map((p) => normalizeFsKey(p));
	const dirty: string[] = [];
	for (const doc of vscode.workspace.textDocuments) {
		if (!doc.isDirty || doc.uri.scheme !== 'file') {
			continue;
		}
		const docKey = normalizeFsKey(doc.uri.fsPath);
		const matched = normalizedTargets.some(
			(target) =>
				docKey === target ||
				docKey.startsWith(`${target}${path.sep.toLowerCase()}`) ||
				docKey.startsWith(`${target}/`)
		);
		if (matched) {
			dirty.push(doc.uri.fsPath);
		}
	}
	return dirty;
}

function assertSafeInfobaseSpec(target: string, projectRoot?: string): void {
	assertSafeDevIbConnection(
		target,
		process.env.SYNC_IB_CONNECTION,
		parseProtectedIbPatterns(process.env.PROTECTED_IB_PATTERNS),
		parseAllowedDbs(process.env.RUNTIME_1C_ALLOWED_DBS)
	);
	assertSafeInfobaseOperation(target, projectRoot);
}

function requiresExternalTool(spec: CompareSourceSpec): boolean {
	if (spec.kind === 'infobase' || spec.kind === 'configFile' || spec.kind === 'gitRef') {
		return true;
	}
	if (spec.kind === 'workspaceProject' || spec.kind === 'fileSystem') {
		const layout = detectSourceDirectoryLayout(spec.target);
		return layout.kind === 'designerXml';
	}
	return false;
}

async function listGitRefsForRepo(repoDir: string): Promise<string[]> {
	if (!ensureWorkspaceTrusted('получение списка веток и тегов Git')) {
		return ['HEAD'];
	}
	try {
		const { stdout } = await execFileAsync(
			'git',
			['-C', repoDir, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes', 'refs/tags'],
			{ timeout: 10_000 }
		);
		const refs = stdout
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean);
		return [...new Set(['HEAD', ...refs])].slice(0, 100);
	} catch {
		return ['HEAD'];
	}
}

class CompareMergePanelController {
	private panel: vscode.WebviewPanel | undefined;
	private disposables: vscode.Disposable[] = [];
	private activeSession: CompareSession | undefined;
	private disposeActiveSources: (() => Promise<void>) | undefined;
	private activeAbort: AbortController | undefined;
	private uiTheme: AgyUiThemeConfig;
	private pendingOpenArgs: CompareOpenArgs | undefined;
	private locator: OneCLocator | undefined;
	private diskLocatePromise: Promise<void> | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.uiTheme = readAgyUiThemeConfig();
	}

	private getLocator(): OneCLocator {
		if (!this.locator) {
			this.locator = new OneCLocator(this.context);
		}
		return this.locator;
	}

	private triggerBackgroundDiskLocate(locator: OneCLocator): void {
		if (this.diskLocatePromise) {
			return;
		}
		this.diskLocatePromise = locator
			.locateProjects()
			.then(async () => {
				if (!this.panel) {
					return;
				}
				const projects = await listProjects().catch(() => []);
				const availableSources = buildAvailableSources(projects, locator.projectList);
				this.postMessage({
					type: 'availableSourcesUpdated',
					availableSources,
				});
			})
			.catch((err) => {
				log.warn(`Фоновый поиск проектов 1С для сравнения завершился с ошибкой: ${err instanceof Error ? err.message : String(err)}`);
			})
			.finally(() => {
				this.diskLocatePromise = undefined;
			});
	}

	async open(initialArgs?: CompareOpenArgs): Promise<void> {
		const resolvedArgs = resolveOpenArgsContainers(initialArgs);
		this.pendingOpenArgs = resolvedArgs;
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.Active);
			if (resolvedArgs) {
				void this.panel.webview.postMessage({
					type: 'applyOpenArgs',
					openArgs: resolvedArgs,
				});
			}
			return;
		}

		const webviewRoot = vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview');
		const panel = vscode.window.createWebviewPanel(
			COMPARE_MERGE_VIEW_TYPE,
			'Сравнение и объединение 1С',
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [webviewRoot],
			}
		);
		this.panel = panel;

		const themeSub = onDidChangeAnyTheme((nextTheme) => {
			this.uiTheme = nextTheme;
			if (this.panel) {
				void this.panel.webview.postMessage({
					type: 'agyThemeChanged',
					uiTheme: nextTheme,
				});
			}
		});

		const msgSub = panel.webview.onDidReceiveMessage((rawMsg: unknown) => {
			void this.handleMessage(rawMsg);
		});

		const disposeSub = panel.onDidDispose(() => {
			void this.cleanupSessionResources();
			for (const d of this.disposables) {
				d.dispose();
			}
			this.disposables = [];
			this.panel = undefined;
		});

		this.disposables.push(themeSub, msgSub, disposeSub);
		panel.webview.html = await this.renderHtml(panel.webview);
	}

	async triggerExecuteMergeCommand(): Promise<boolean> {
		if (!this.panel || !this.activeSession) {
			await this.open();
			void vscode.window.showInformationMessage('Сначала выберите источники и выполните сравнение проектов.');
			return false;
		}
		this.panel.reveal(vscode.ViewColumn.Active);
		await this.handleExecuteMerge({});
		return true;
	}

	private async renderHtml(webview: vscode.Webview): Promise<string> {
		const nonce = randomBytes(16).toString('hex');
		const template = await loadWebviewTemplate(this.context.extensionUri, 'compare-merge.html');
		const cssUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'compare-merge.css')
		).toString();
		const jsUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'compare-merge.js')
		).toString();
		const initialState = await this.buildInitialStatePayload();
		const initialJson = JSON.stringify(initialState).replace(/</g, '\\u003c');

		return fillWebviewTemplate(template, {
			CSP_SOURCE: webview.cspSource,
			NONCE: nonce,
			AGY_UI_CSS_URI: agyUiCssUri(webview, this.context.extensionUri),
			CSS_URI: cssUri,
			JS_URI: jsUri,
			AGY_UI_STYLE: this.uiTheme.visualStyle,
			AGY_UI_ACCENT: this.uiTheme.accentTheme,
			AGY_UI_COLOR_KIND: this.uiTheme.colorThemeKind ?? '',
			INITIAL_JSON: initialJson,
		});
	}

	private async buildInitialStatePayload(): Promise<Record<string, unknown>> {
		const projects = await listProjects().catch(() => []);
		const locator = this.getLocator();
		const availableSources = buildAvailableSources(projects, locator.projectList);
		if (!locator.isAlreadyLocated() || locator.projectList.length === 0) {
			this.triggerBackgroundDiskLocate(locator);
		}

		const activeRoot = currentRoot() ?? projects[0]?.root;
		const resolvedActiveRoot = activeRoot
			? resolveContainerTargetIfNeeded({ kind: 'workspaceProject', target: activeRoot }).target
			: undefined;
		const infobases = readInfobases();
		const links = activeRoot ? (await readInfobaseLinks(activeRoot).catch(() => ({ version: 1 as const, links: [] }))).links : [];
		const envIb = activeRoot ? detectDevInfobaseFromEnv(activeRoot) : undefined;

		let openArgs = resolveOpenArgsContainers(this.pendingOpenArgs);
		if (!openArgs && resolvedActiveRoot) {
			openArgs = {
				mode: 'twoWay',
				main: {
					kind: 'workspaceProject',
					target: resolvedActiveRoot,
					label: path.basename(resolvedActiveRoot),
				},
			};
		}

		return {
			uiTheme: this.uiTheme,
			activeProjectRoot: resolvedActiveRoot ?? '',
			workspaceProjects: projects.map((p) => ({
				root: p.root,
				name: p.configuration?.name || p.name,
				kind: p.kind,
			})),
			availableSources,
			infobases: infobases.map((ib) => ({
				id: ib.id ?? '',
				name: ib.name,
				connect: ib.connect,
				folder: ib.folder,
			})),
			linkedInfobases: links.map((l) => ({
				id: l.id,
				infobaseId: l.infobaseId ?? '',
				name: l.name,
				connect: l.connect,
				ibUser: l.ibUser ?? '',
			})),
			...(envIb
				? {
						envInfobase: {
							name: envIb.entry.name,
							connect: envIb.entry.connect,
							ibUser: envIb.entry.ibUser ?? '',
						},
					}
				: {}),
			openArgs,
			session: this.activeSession ? serializeSessionForWebview(this.activeSession) : null,
		};
	}

	private async cleanupSessionResources(): Promise<void> {
		if (this.activeAbort) {
			this.activeAbort.abort();
			this.activeAbort = undefined;
		}
		if (this.disposeActiveSources) {
			const disposeFn = this.disposeActiveSources;
			this.disposeActiveSources = undefined;
			await disposeFn().catch((err) => {
				log.warn(`Ошибка очистки временных источников сравнения: ${err instanceof Error ? err.message : String(err)}`);
			});
		}
		this.activeSession = undefined;
	}

	private postMessage(msg: Record<string, unknown>): void {
		if (this.panel) {
			void this.panel.webview.postMessage(msg);
		}
	}

	private async handleMessage(rawMsg: unknown): Promise<void> {
		if (!rawMsg || typeof rawMsg !== 'object') {
			return;
		}
		const msg = rawMsg as CompareWebviewMessage;
		try {
			switch (msg.type) {
				case 'ready': {
					const payload = await this.buildInitialStatePayload();
					this.postMessage({ type: 'stateInit', ...payload });
					break;
				}
				case 'browseSource':
					await this.handleBrowseSource(msg.side ?? 'main', msg.kind ?? 'workspaceProject', msg.target);
					break;
				case 'browseSettingsPath':
					await this.handleBrowseSettingsPath(msg.settingsKind ?? 'file');
					break;
				case 'runCompare':
					if (msg.payload) {
						await this.handleRunCompare(msg.payload);
					}
					break;
				case 'cancelCompare':
					this.activeAbort?.abort();
					break;
				case 'expandNode':
					if (msg.nodeId) {
						await this.handleExpandNode(msg.nodeId);
					}
					break;
				case 'setMergeRule':
					if (msg.nodeId && msg.rule) {
						this.handleSetMergeRule(msg.nodeId, msg.rule, msg.text, msg.fileRelPath);
					}
					break;
				case 'setSubMergeRule':
					if (msg.nodeId && msg.scope && msg.itemId && msg.rule) {
						this.handleSetSubMergeRule(msg);
					}
					break;
				case 'saveCustomBsl':
					if (msg.nodeId && msg.fileRelPath !== undefined && msg.text !== undefined) {
						this.handleSaveCustomBsl(msg.nodeId, msg.fileRelPath, msg.text);
					}
					break;
				case 'setReviewed':
					if (msg.nodeId !== undefined && typeof msg.reviewed === 'boolean') {
						this.handleSetReviewed(msg.nodeId, msg.reviewed);
					}
					break;
				case 'setCorrespondence':
					if (msg.mainId && msg.otherId) {
						this.handleSetCorrespondence(msg.mainId, msg.otherId, msg.ancestorId);
					}
					break;
				case 'breakCorrespondence':
					if (msg.nodeId) {
						this.handleBreakCorrespondence(msg.nodeId);
					}
					break;
				case 'applyErpPreset':
					this.handleApplyErpPreset();
					break;
				case 'importSettings':
					await this.handleImportSettings(msg.settingsKind ?? 'file');
					break;
				case 'exportSettings':
					await this.handleExportSettings();
					break;
				case 'exportReport':
					await this.handleExportReport(msg);
					break;
				case 'openVscodeDiff':
					if (msg.nodeId) {
						await this.handleOpenVscodeDiff(msg.nodeId, msg.relPath);
					}
					break;
				case 'executeMerge':
					await this.handleExecuteMerge(msg);
					break;
				default:
					break;
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			log.error(`Ошибка обработки сообщения CompareMergePanel (${String(msg.type)}): ${message}`);
			this.postMessage({ type: 'error', message });
			void vscode.window.showErrorMessage(`Сравнение и объединение 1С: ${message}`);
		}
	}

	private async handleBrowseSource(side: SourceSide, kind: CompareSourceKind, currentTarget?: string): Promise<void> {
		if (kind === 'workspaceProject') {
			const locator = this.getLocator();
			if (!locator.isAlreadyLocated() && locator.projectList.length === 0) {
				await locator.locateProjects().catch(() => []);
			}
			const projects = await listProjects().catch(() => []);
			const available = buildAvailableSources(projects, locator.projectList);
			if (available.length === 0 && projects.length === 0) {
				void vscode.window.showInformationMessage('В рабочей области и на диске не найдено проектов 1С.');
				return;
			}

			type SourcePickItem = vscode.QuickPickItem & {
				sourceKind?: CompareSourceKind;
				root?: string;
				cleanLabel?: string;
			};
			const items: SourcePickItem[] = [];
			const wsItems = available.filter((item) => item.group === 'workspace');
			const diskItems = available.filter((item) => item.group === 'disk');

			if (wsItems.length > 0) {
				items.push({ label: 'В окне', kind: vscode.QuickPickItemKind.Separator });
				for (const item of wsItems) {
					items.push({
						label: item.label,
						description: item.target,
						detail: item.isExtension ? 'Расширение CFE (рабочая область)' : 'Конфигурация (рабочая область)',
						sourceKind: item.kind,
						root: item.target,
						cleanLabel: item.label,
					});
				}
			}
			if (diskItems.length > 0) {
				items.push({ label: 'На диске (все проекты)', kind: vscode.QuickPickItemKind.Separator });
				for (const item of diskItems) {
					items.push({
						label: item.label,
						description: item.target,
						detail: item.isExtension ? 'Расширение CFE (на диске)' : 'Конфигурация (на диске)',
						sourceKind: item.kind,
						root: item.target,
						cleanLabel: item.label,
					});
				}
			}
			if (items.length === 0) {
				for (const p of projects) {
					const label = p.configuration?.name || p.name;
					items.push({
						label,
						description: p.root,
						detail: p.kind,
						sourceKind: 'workspaceProject',
						root: p.root,
						cleanLabel: label,
					});
				}
			}

			const picked = await vscode.window.showQuickPick(items, {
				placeHolder: 'Выберите конфигурацию или расширение CFE (из окна или с диска)',
				matchOnDescription: true,
			});
			if (picked?.root) {
				this.postMessage({
					type: 'sourcePicked',
					side,
					source: {
						kind: picked.sourceKind ?? kind,
						target: picked.root,
						label: picked.cleanLabel ?? picked.label,
					},
				});
			}
			return;
		}

		if (kind === 'fileSystem') {
			const picked = await vscode.window.showOpenDialog({
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
				openLabel: 'Выбрать каталог исходников 1C:EDT / XML',
			});
			if (picked?.[0]) {
				const fsPath = picked[0].fsPath;
				this.postMessage({
					type: 'sourcePicked',
					side,
					source: { kind, target: fsPath, label: path.basename(fsPath) },
				});
			}
			return;
		}

		if (kind === 'configFile') {
			const picked = await vscode.window.showOpenDialog({
				canSelectFiles: true,
				canSelectFolders: false,
				canSelectMany: false,
				filters: { 'Файлы конфигурации 1С (.cf, .cfe)': ['cf', 'cfe'] },
				openLabel: 'Выбрать файл .cf или .cfe',
			});
			if (picked?.[0]) {
				const fsPath = picked[0].fsPath;
				this.postMessage({
					type: 'sourcePicked',
					side,
					source: { kind, target: fsPath, label: path.basename(fsPath) },
				});
			}
			return;
		}

		if (kind === 'infobase') {
			const activeRoot = currentRoot();
			const links = activeRoot ? (await readInfobaseLinks(activeRoot).catch(() => ({ version: 1 as const, links: [] }))).links : [];
			const v8iList = readInfobases();
			const items: Array<vscode.QuickPickItem & { connect?: string; ibName?: string; ibUser?: string; id?: string }> = [];

			for (const l of links) {
				items.push({
					label: `$(link) ${l.name}`,
					description: l.connect,
					detail: 'Привязанная ИБ проекта',
					connect: l.connect,
					ibName: l.name,
					ibUser: l.ibUser,
					id: l.infobaseId ?? l.id,
				});
			}
			for (const ib of v8iList) {
				items.push({
					label: ib.name,
					description: ib.connect,
					detail: ib.folder === '/' ? 'ibases.v8i' : `ibases.v8i · ${ib.folder}`,
					connect: ib.connect,
					ibName: ib.name,
					id: ib.id,
				});
			}
			items.push({
				label: '$(edit) Ввести строку подключения вручную…',
				description: 'Srvr="...";Ref="..."; или File="...";',
			});

			const picked = await vscode.window.showQuickPick(items, {
				placeHolder: 'Выберите информационную базу для сравнения (кроме DEMOAI27-STR)',
				matchOnDescription: true,
			});
			if (!picked) {
				return;
			}
			let connect = picked.connect ?? '';
			let ibName = picked.ibName ?? 'Информационная база';
			if (!connect) {
				const inputConn = await vscode.window.showInputBox({
					prompt: 'Введите строку подключения к ИБ (Srvr="...";Ref="..."; или File="...";)',
					placeHolder: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
				});
				if (!inputConn?.trim()) {
					return;
				}
				connect = inputConn.trim();
				ibName = connect;
			}

			assertSafeInfobaseSpec(connect, activeRoot);

			let ibUser = picked.ibUser;
			if (ibUser === undefined) {
				const enteredUser = await vscode.window.showInputBox({
					prompt: `Пользователь ИБ «${ibName}» (необязательно)`,
					placeHolder: 'Администратор',
				});
				if (enteredUser === undefined) {
					return;
				}
				ibUser = enteredUser.trim() || undefined;
			}

			const existingPwd = await resolveInfobasePassword(this.context.secrets, {
				connect,
				id: picked.id,
				infobaseId: picked.id,
			});
			if (existingPwd === undefined && ibUser) {
				const enteredPwd = await vscode.window.showInputBox({
					prompt: `Пароль пользователя «${ibUser}» (сохраняется только в SecretStorage)`,
					password: true,
				});
				if (enteredPwd !== undefined && enteredPwd.length > 0) {
					await storeInfobasePassword(this.context.secrets, connect, enteredPwd);
				}
			}

			this.postMessage({
				type: 'sourcePicked',
				side,
				source: {
					kind,
					target: connect,
					label: ibName,
					...(ibUser ? { ibUser } : {}),
				},
			});
			return;
		}

		if (kind === 'gitRef') {
			const projects = await listProjects();
			let repoDir: string | undefined = currentTarget?.trim() || currentRoot() || projects[0]?.root;
			if (!repoDir) {
				const folderPick = await vscode.window.showOpenDialog({
					canSelectFiles: false,
					canSelectFolders: true,
					canSelectMany: false,
					openLabel: 'Выбрать каталог Git-репозитория',
				});
				repoDir = folderPick?.[0]?.fsPath;
			}
			if (!repoDir) {
				return;
			}
			const refs = await listGitRefsForRepo(repoDir);
			const CUSTOM_SENTINEL = '$(edit) Указать хэш коммита или ссылку вручную…';
			const pickedRef = await vscode.window.showQuickPick([...refs, CUSTOM_SENTINEL], {
				placeHolder: `Выберите ветку/тег/коммит в ${path.basename(repoDir)}`,
			});
			if (!pickedRef) {
				return;
			}
			let gitRef = pickedRef;
			if (pickedRef === CUSTOM_SENTINEL) {
				const custom = await vscode.window.showInputBox({
					prompt: 'Введите имя ветки, тега или SHA коммита Git',
					value: 'HEAD',
				});
				if (!custom?.trim()) {
					return;
				}
				gitRef = custom.trim();
			}
			this.postMessage({
				type: 'sourcePicked',
				side,
				source: {
					kind,
					target: repoDir,
					gitRef,
					label: `${path.basename(repoDir)}@${gitRef}`,
				},
			});
		}
	}

	private async handleBrowseSettingsPath(kind: 'file' | 'dir'): Promise<void> {
		const picked = await vscode.window.showOpenDialog({
			canSelectFiles: kind === 'file',
			canSelectFolders: kind === 'dir',
			canSelectMany: false,
			...(kind === 'file' ? { filters: { 'Настройки объединения XML': ['xml'] } } : {}),
			openLabel: kind === 'file' ? 'Выбрать файл настроек XML' : 'Выбрать каталог настроек XML',
		});
		if (picked?.[0]) {
			this.postMessage({ type: 'settingsPathPicked', path: picked[0].fsPath });
		}
	}

	private async enrichSourceCredentials(spec: CompareSourceSpec): Promise<CompareSourceSpec> {
		if (spec.kind !== 'infobase') {
			return spec;
		}
		const activeRoot = currentRoot();
		assertSafeInfobaseSpec(spec.target, activeRoot);

		const links = activeRoot ? (await readInfobaseLinks(activeRoot).catch(() => ({ version: 1 as const, links: [] }))).links : [];
		const matchedLink = links.find((l) => l.connect === spec.target);
		const v8iMatch = readInfobases().find((ib) => ib.connect === spec.target);

		// Читаем пароль исключительно из context.secrets (SecretStorage) по ключу infobaseSecretKey
		let password =
			(await this.context.secrets.get(infobaseSecretKey(spec.target))) ??
			(await resolveInfobasePassword(this.context.secrets, {
				connect: spec.target,
				id: matchedLink?.id ?? v8iMatch?.id,
				infobaseId: matchedLink?.infobaseId ?? v8iMatch?.id,
			}));

		if (password === undefined && activeRoot) {
			const envIb = detectDevInfobaseFromEnv(activeRoot);
			if (envIb && envIb.entry.connect === spec.target && envIb.password !== undefined) {
				password = envIb.password;
				await storeInfobasePassword(this.context.secrets, spec.target, envIb.password);
			}
		}

		return {
			...spec,
			...(spec.ibUser ? {} : matchedLink?.ibUser ? { ibUser: matchedLink.ibUser } : {}),
			...(password !== undefined ? { ibPassword: password } : {}),
		};
	}

	private async handleRunCompare(payload: CompareRunPayload): Promise<void> {
		const specsToCheck = [payload.main, payload.other, ...(payload.mode === 'threeWay' && payload.ancestor ? [payload.ancestor] : [])];
		for (const spec of specsToCheck) {
			if (!spec.target?.trim()) {
				throw new Error('Укажите путь или подключение для всех выбранных источников сравнения.');
			}
			if (spec.kind === 'infobase') {
				assertSafeInfobaseSpec(spec.target, currentRoot());
			}
			if (requiresExternalTool(spec) && !ensureWorkspaceTrusted('сравнение с запуском внешних инструментов (1cv8 / 1cedtcli / git)')) {
				return;
			}
		}

		await this.cleanupSessionResources();
		const abortController = new AbortController();
		this.activeAbort = abortController;

		const [mainSpec, otherSpec, ancestorSpec] = await Promise.all([
			this.enrichSourceCredentials(payload.main),
			this.enrichSourceCredentials(payload.other),
			payload.mode === 'threeWay' && payload.ancestor
				? this.enrichSourceCredentials(payload.ancestor)
				: Promise.resolve(undefined),
		]);

		const progressHandler = (info: { phase: string; message: string; completed?: number; total?: number }): void => {
			this.postMessage({
				type: 'compareProgress',
				phase: info.phase,
				message: info.message,
				completed: info.completed,
				total: info.total,
			});
		};

		const result = await createCompareSessionFromSpecs(
			{
				main: mainSpec,
				other: otherSpec,
				...(ancestorSpec ? { ancestor: ancestorSpec } : {}),
			},
			{
				mode: ancestorSpec ? 'threeWay' : 'twoWay',
				matchingStrategy: payload.matchingStrategy ?? 'UUID_THEN_NAME',
				allowDeleteMainObjects: Boolean(payload.allowDeleteMainObjects),
				compareBslWithStructure: payload.compareBslWithStructure !== false,
				readOnly: Boolean(payload.readOnly),
				preset: payload.preset ?? (ancestorSpec ? 'erpUpgrade3Way' : 'default'),
				useWorkers: true,
				signal: abortController.signal,
				onProgress: progressHandler,
			},
			{
				forbiddenSyncConnection: process.env.SYNC_IB_CONNECTION,
				protectedPatterns: parseProtectedIbPatterns(process.env.PROTECTED_IB_PATTERNS),
				allowedDbs: parseAllowedDbs(process.env.RUNTIME_1C_ALLOWED_DBS),
				signal: abortController.signal,
				onProgress: progressHandler,
			}
		);

		this.activeSession = result.session;
		this.disposeActiveSources = result.disposeSources;

		if (payload.externalSettingsPath?.trim()) {
			const imported = await importMergeSettingsFromPath(payload.externalSettingsPath.trim());
			applyImportedMergeSettings(result.session, imported);
		}

		this.postMessage({
			type: 'compareResult',
			session: serializeSessionForWebview(result.session),
		});
	}

	private async handleExpandNode(nodeId: string): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const detail: CompareDeepDetail = await expandNodeDeep(this.activeSession, nodeId);
		const node = this.activeSession.nodeById.get(nodeId);
		this.postMessage({
			type: 'nodeDetail',
			nodeId,
			detail,
			node: node ? toWebviewNodeSummary(node) : undefined,
			customMergedText: node?.customMergedText,
			customMergedFiles: node?.customMergedFiles,
			stats: this.activeSession.stats,
			filterCounts: this.activeSession.filterCounts,
		});
	}

	private handleSetMergeRule(nodeId: string, rule: MergeRule, customText?: string, fileRelPath?: string): void {
		if (!this.activeSession) {
			return;
		}
		const node = setNodeMergeRule(this.activeSession, nodeId, rule, customText, fileRelPath);
		recomputeSessionMetrics(this.activeSession);
		this.postMessage({
			type: 'nodeUpdated',
			node: toWebviewNodeSummary(node),
			stats: this.activeSession.stats,
			filterCounts: this.activeSession.filterCounts,
		});
	}

	private handleSaveCustomBsl(nodeId: string, fileRelPath: string, text: string): void {
		if (!this.activeSession) {
			return;
		}
		const node = setNodeMergeRule(this.activeSession, nodeId, 'CUSTOM_MERGE', text, fileRelPath);
		recomputeSessionMetrics(this.activeSession);
		this.postMessage({
			type: 'customBslSaved',
			nodeId,
			fileRelPath,
			node: toWebviewNodeSummary(node),
			stats: this.activeSession.stats,
			filterCounts: this.activeSession.filterCounts,
		});
	}

	private handleSetSubMergeRule(msg: CompareWebviewMessage): void {
		if (!this.activeSession || !msg.nodeId || !msg.scope || !msg.itemId || !msg.rule) {
			return;
		}
		const node = this.activeSession.nodeById.get(msg.nodeId);
		if (!node?.deepDetail) {
			return;
		}
		const detail = node.deepDetail;
		if (msg.scope === 'property') {
			const prop = detail.properties.find((p) => p.key === msg.itemId);
			if (prop) {
				prop.mergeRule = msg.rule;
			}
		} else if (msg.scope === 'childItem') {
			for (const col of detail.childCollections) {
				if (msg.collectionKey && col.collectionKey !== msg.collectionKey) {
					continue;
				}
				const it = col.items.find((x) => x.id === msg.itemId);
				if (it) {
					it.mergeRule = msg.rule;
					break;
				}
			}
		} else if (msg.scope === 'rightsFlag' && detail.rightsDiff) {
			const f = detail.rightsDiff.flags.find((x) => x.key === msg.itemId);
			if (f) {
				f.mergeRule = msg.rule;
			}
		} else if (msg.scope === 'rightsRow' && detail.rightsDiff) {
			const r = detail.rightsDiff.rows.find((x) => x.id === msg.itemId);
			if (r) {
				r.mergeRule = msg.rule;
			}
		} else if (msg.scope === 'predefinedRow' && detail.predefinedDiff) {
			const r = detail.predefinedDiff.rows.find((x) => x.id === msg.itemId);
			if (r) {
				r.mergeRule = msg.rule;
			}
		} else if (msg.scope === 'bslSection') {
			const bsl = detail.bslFiles.find((b) => !msg.fileRelPath || b.relPath === msg.fileRelPath);
			const sec = bsl?.compare.sections.find((s) => s.id === msg.itemId);
			if (sec) {
				sec.mergeRule = msg.rule;
			}
		}

		if (node.mergeRule === 'UNDECIDED' || node.mergeRule === 'SKIP' || node.mergeRule === 'TAKE_MAIN' || node.mergeRule === 'TAKE_OTHER') {
			node.mergeRule = 'MERGE';
		}
		recomputeSessionMetrics(this.activeSession);
		this.postMessage({
			type: 'nodeDetailUpdated',
			nodeId: node.id,
			detail,
			node: toWebviewNodeSummary(node),
			stats: this.activeSession.stats,
			filterCounts: this.activeSession.filterCounts,
		});
	}

	private handleSetReviewed(nodeId: string, reviewed: boolean): void {
		if (!this.activeSession) {
			return;
		}
		const node = setNodeReviewed(this.activeSession, nodeId, reviewed);
		this.postMessage({
			type: 'nodeUpdated',
			node: toWebviewNodeSummary(node),
			stats: this.activeSession.stats,
			filterCounts: this.activeSession.filterCounts,
		});
	}

	private handleSetCorrespondence(mainId: string, otherId: string, ancestorId?: string): void {
		if (!this.activeSession) {
			return;
		}
		const node = setCorrespondence(this.activeSession, mainId, otherId, ancestorId);
		this.postMessage({
			type: 'sessionNodesUpdated',
			selectedNodeId: node.id,
			session: serializeSessionForWebview(this.activeSession),
		});
	}

	private handleBreakCorrespondence(nodeId: string): void {
		if (!this.activeSession) {
			return;
		}
		breakCorrespondence(this.activeSession, nodeId);
		this.postMessage({
			type: 'sessionNodesUpdated',
			session: serializeSessionForWebview(this.activeSession),
		});
	}

	private handleApplyErpPreset(): void {
		if (!this.activeSession) {
			return;
		}
		applyErpUpgradePreset(this.activeSession);
		this.postMessage({
			type: 'sessionNodesUpdated',
			session: serializeSessionForWebview(this.activeSession),
		});
	}

	private async handleImportSettings(kind: 'file' | 'dir'): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const picked = await vscode.window.showOpenDialog({
			canSelectFiles: kind === 'file',
			canSelectFolders: kind === 'dir',
			canSelectMany: false,
			...(kind === 'file' ? { filters: { 'Настройки объединения XML': ['xml'] } } : {}),
			openLabel: 'Импортировать настройки объединения',
		});
		if (!picked?.[0]) {
			return;
		}
		const parsed = await importMergeSettingsFromPath(picked[0].fsPath);
		const res = applyImportedMergeSettings(this.activeSession, parsed);
		this.postMessage({
			type: 'sessionNodesUpdated',
			session: serializeSessionForWebview(this.activeSession),
		});
		void vscode.window.showInformationMessage(
			`Настройки объединения применены: объектов ${res.objectsMatched}, соответствий ${res.correspondencesApplied}.`
		);
	}

	private async handleExportSettings(): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const target = await vscode.window.showSaveDialog({
			filters: { 'Настройки объединения EDT (XML)': ['xml'] },
			defaultUri: vscode.Uri.file(
				path.join(this.activeSession.mainSource.projectRoot, 'merge-settings.xml')
			),
			saveLabel: 'Сохранить настройки объединения',
		});
		if (!target) {
			return;
		}
		await exportEdtMergeSettingsToFile(this.activeSession, target.fsPath);
		void vscode.window.showInformationMessage(`Настройки объединения сохранены: ${target.fsPath}`);
	}

	private async handleExportReport(msg: CompareWebviewMessage): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const format: CompareReportFormat = msg.format === 'markdown' ? 'markdown' : 'html';
		const ext = format === 'html' ? 'html' : 'md';
		const target = await vscode.window.showSaveDialog({
			filters: format === 'html' ? { 'Отчёт HTML': ['html'] } : { 'Отчёт Markdown': ['md'] },
			defaultUri: vscode.Uri.file(
				path.join(this.activeSession.mainSource.projectRoot, `compare-report.${ext}`)
			),
			saveLabel: 'Сохранить отчёт сравнения',
		});
		if (!target) {
			return;
		}
		await writeCompareReportToFile(this.activeSession, target.fsPath, format, {
			filter: msg.filter,
			search: msg.search,
			subsystemId: msg.subsystemId,
			supportState: msg.supportState,
		});
		const action = await vscode.window.showInformationMessage(
			`Отчёт сохранён: ${target.fsPath}`,
			'Открыть файл'
		);
		if (action === 'Открыть файл') {
			await vscode.commands.executeCommand('vscode.open', target);
		}
	}

	private async handleOpenVscodeDiff(nodeId: string, relPath?: string): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const node = this.activeSession.nodeById.get(nodeId);
		if (!node) {
			return;
		}
		let mainFile: string | undefined;
		let otherFile: string | undefined;

		if (relPath && node.dirRelPathMain) {
			mainFile = path.join(this.activeSession.mainSource.srcDir, node.dirRelPathMain, relPath);
		} else if (node.mdoRelPathMain) {
			mainFile = path.join(this.activeSession.mainSource.srcDir, node.mdoRelPathMain);
		}

		if (relPath && node.dirRelPathOther) {
			otherFile = path.join(this.activeSession.otherSource.srcDir, node.dirRelPathOther, relPath);
		} else if (node.mdoRelPathOther) {
			otherFile = path.join(this.activeSession.otherSource.srcDir, node.mdoRelPathOther);
		}

		const mainExists = mainFile ? fssync.existsSync(mainFile) : false;
		const otherExists = otherFile ? fssync.existsSync(otherFile) : false;

		if (mainExists && otherExists && mainFile && otherFile) {
			const title = `${node.mdType}.${node.name}${relPath ? ` (${relPath})` : ''} — Главный ↔ Второй`;
			await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(mainFile), vscode.Uri.file(otherFile), title);
			return;
		}

		const existing = mainExists ? mainFile : otherExists ? otherFile : undefined;
		if (existing) {
			const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(existing));
			await vscode.window.showTextDocument(doc, { preview: false });
			return;
		}

		void vscode.window.showInformationMessage(`Файлы объекта «${node.id}» недоступны на диске для встроенного Diff.`);
	}

	private async handleExecuteMerge(msg: CompareWebviewMessage): Promise<void> {
		if (!this.activeSession) {
			return;
		}
		const session = this.activeSession;
		if (session.options.readOnly) {
			throw new Error('Сессия открыта в режиме «Только просмотр». Отключите флаг перед выполнением объединения.');
		}

		const undecidedCount = session.nodes.filter((n) => n.mergeRule === 'UNDECIDED').length;
		const lockedMutating = session.nodes.filter(
			(n) =>
				n.supportState === 'locked' &&
				n.status !== 'IDENTICAL' &&
				n.mergeRule !== 'SKIP' &&
				n.mergeRule !== 'TAKE_MAIN' &&
				n.mergeRule !== 'UNDECIDED'
		);

		let allowLockedEdits = Boolean(msg.allowLockedEdits);
		if (lockedMutating.length > 0 && !allowLockedEdits) {
			const choice = await vscode.window.showWarningMessage(
				`Выбраны изменения для ${lockedMutating.length} объектов на закрытой поддержке (locked). Применить их или пропустить?`,
				{ modal: true },
				'Применить в т.ч. замкнутые',
				'Пропустить замкнутые'
			);
			if (!choice) {
				return;
			}
			allowLockedEdits = choice === 'Применить в т.ч. замкнутые';
		}

		const confirmText = undecidedCount > 0
			? `Осталось неразрешённых объектов: ${undecidedCount} (они будут пропущены). Выполнить объединение в «${session.mainSource.label}»?`
			: `Применить правила объединения к главному проекту «${session.mainSource.label}»?`;

		const confirmed = await vscode.window.showInformationMessage(
			confirmText,
			{ modal: true },
			'Выполнить объединение'
		);
		if (confirmed !== 'Выполнить объединение') {
			return;
		}

		const mergeResult = await executeMerge(session, {
			allowMainDelete: Boolean(session.options.allowDeleteMainObjects),
			allowLockedEdits,
			checkDirtyFiles: (absPaths) => collectDirtyFilesInTargets(absPaths),
			onProgress: (info) => {
				this.postMessage({
					type: 'mergeProgress',
					completed: info.completed,
					total: info.total,
					nodeId: info.nodeId,
					message: info.message,
				});
			},
		});

		this.postMessage({
			type: 'mergeExecuted',
			result: mergeResult,
		});

		const openReportChoice = await vscode.window.showInformationMessage(
			`Объединение завершено: применено ${mergeResult.appliedCount} (добавлено ${mergeResult.addedCount}, обновлено ${mergeResult.updatedCount}, удалено ${mergeResult.deletedCount}).`,
			'Сохранить отчёт HTML'
		);
		if (openReportChoice === 'Сохранить отчёт HTML') {
			const reportUri = await vscode.window.showSaveDialog({
				filters: { 'Отчёт HTML': ['html'] },
				defaultUri: vscode.Uri.file(
					path.join(session.mainSource.projectRoot, 'merge-audit-report.html')
				),
			});
			if (reportUri) {
				await writeCompareReportToFile(session, reportUri.fsPath, 'html', { mergeResult });
				await vscode.commands.executeCommand('vscode.open', reportUri);
			}
		}
	}
}

let activeController: CompareMergePanelController | undefined;

function getController(context: vscode.ExtensionContext): CompareMergePanelController {
	if (!activeController) {
		activeController = new CompareMergePanelController(context);
	}
	return activeController;
}

/**
 * Открывает или активирует единое Studio-окно «Сравнение и объединение 1С».
 */
export async function openCompareMergePanel(
	context: vscode.ExtensionContext,
	initialArgs?: CompareOpenArgs
): Promise<void> {
	await getController(context).open(initialArgs);
}

/**
 * Запускает применение объединения в активной панели сравнения.
 */
export async function triggerExecuteMergeOnActivePanel(context: vscode.ExtensionContext): Promise<boolean> {
	return getController(context).triggerExecuteMergeCommand();
}

export function normalizeCompareOpenArgs(rawArg: unknown): CompareOpenArgs | undefined {
	if (!rawArg) {
		return undefined;
	}
	if (rawArg instanceof vscode.Uri) {
		return resolveOpenArgsContainers({
			mode: 'twoWay',
			main: {
				kind: 'fileSystem',
				target: rawArg.fsPath,
				label: path.basename(rawArg.fsPath),
			},
		});
	}
	if (typeof rawArg === 'string' && rawArg.trim()) {
		const target = rawArg.trim();
		return resolveOpenArgsContainers({
			mode: 'twoWay',
			main: {
				kind: 'fileSystem',
				target,
				label: path.basename(target),
			},
		});
	}
	if (typeof rawArg === 'object') {
		const rec = rawArg as Record<string, unknown>;
		if ('main' in rec || 'other' in rec || 'mode' in rec || 'preset' in rec) {
			return resolveOpenArgsContainers(rawArg as CompareOpenArgs);
		}
		if (typeof rec.root === 'string' && rec.root.trim()) {
			const main: CompareOpenSourceArg = {
				kind: 'workspaceProject',
				target: rec.root.trim(),
				label: path.basename(rec.root.trim()),
			};
			return resolveOpenArgsContainers({ mode: 'twoWay', main });
		}
		if (typeof rec.fsPath === 'string' && rec.fsPath.trim()) {
			return resolveOpenArgsContainers({
				mode: 'twoWay',
				main: {
					kind: 'fileSystem',
					target: rec.fsPath.trim(),
					label: path.basename(rec.fsPath.trim()),
				},
			});
		}
	}
	return undefined;
}
