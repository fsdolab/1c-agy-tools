/**
 * Единая Studio-панель «Импорт из информационной базы 1С» (`1C-AGY Studio UI`).
 *
 * Два режима (аналог мастеров 1C:EDT 2026.2.2):
 * 1. `configuration` — создание рабочей области и проекта конфигурации 1C:EDT
 *    вместе с выбранными расширениями CFE;
 * 2. `extensions` — добавление расширений из ИБ в существующий базовый проект
 *    (`Base-Project` в `DT-INF/PROJECT.PMF`) либо создание независимых проектов расширений.
 *
 * Безопасность:
 * - CSP `default-src 'none'; style-src {{CSP_SOURCE}}; script-src 'nonce-{{NONCE}}';`
 * - пароли хранятся строго в `SecretStorage`, никогда не отправляются обратно в Webview;
 * - блокировка сервисной базы `DEMOAI27-STR` (`assertSafeInfobaseOperation`).
 *
 * @module infobaseImportPanel
 */

import { randomBytes } from 'node:crypto';
import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { COMPARE_OPEN_COMMAND, type CompareOpenArgs } from '../../shared/compareCommandContract';
import { readInfobases, type InfobaseEntry } from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { listPlatformVersionsInRoots } from '../../shared/runtime/platformLocator';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { currentRoot, listProjects } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted, openFolderInCurrentWindowClean } from '../../shared/workspace/projectContextAdapter';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import {
	edtEditorTaskDefinition,
	listRegisteredProjects,
	readEdtSettings,
	resolveEdt,
} from '../edt/edtCliEngine';
import { buildProjectSolutionsModel } from '../projects/projectSolutionsModel';
import { createPlatformTask } from '../tasks/platformTask';
import {
	executeCreateProjectFromInfobase,
	executeImportExtensionsFromInfobase,
	extractFileIbDirectory,
	listInfobaseExtensions,
} from './createProjectFromInfobase';
import {
	inspectFlatEdtProjectSync,
	isValidEdtWorkspaceDir,
	suggestExtensionSlug,
	type EdtCreateWorkspaceMode,
	type ProjectDeploymentLayout,
} from './edtWorkspaceLayout';
import {
	classifyExtensionRows,
	detectBaseProjectDeploymentLayout,
	isNonEmptyOrProjectDirectory,
	planEdtExtensionsImport,
	readProjectLayoutFromEnvFile,
	reclassifyExtensionRows,
	resolveExtensionTargetLayout,
	toEdtShortRuntimeVersion,
	validateImportForm,
	type BaseProjectOption,
	type InfobaseExtensionRow,
	type InfobaseImportMode,
} from './infobaseExtensionsCore';
import {
	assertSafeInfobaseOperation,
	detectDevInfobaseFromEnv,
	readInfobaseLinksSync,
	resolveInfobasePassword,
	storeInfobasePassword,
} from './infobaseLinksStore';

const log = logger.scope('ibases');

export const INFOBASE_IMPORT_VIEW_TYPE = '1cAgyInfobaseImport';
const LAST_PARENT_DIR_STATE_KEY = '1c-agy-tools.ibImport.lastParentDir.v1';

export interface InfobaseImportPanelProviders {
	readonly getDiskProjectRoots?: () => readonly string[];
	readonly getFavoriteRoots?: () => readonly string[];
}

export interface InfobaseImportPanelOpenOptions {
	readonly mode: InfobaseImportMode;
	readonly context?: vscode.ExtensionContext;
	readonly entry?: Pick<InfobaseEntry, 'id' | 'name' | 'connect' | 'version'> & { ibUser?: string };
	readonly baseProjectSolutionRoot?: string;
	readonly linkedInfobase?: { readonly name?: string; readonly connect?: string };
	readonly onImportCompleted?: () => void;
}

interface InfobaseDto {
	readonly id: string;
	readonly name: string;
	readonly connect: string;
	readonly version?: string;
	readonly folder: string;
	readonly isFile: boolean;
	readonly blockedReason?: string;
}

interface CredentialsStateDto {
	readonly ibUser: string;
	readonly hasSavedPassword: boolean;
	readonly source: 'secret' | 'env' | 'link' | 'none';
}

interface LastResultDto {
	readonly ok: boolean;
	readonly mode: InfobaseImportMode;
	readonly title: string;
	readonly detail: string;
	readonly openTargetDir?: string;
	readonly edtWorkspaceDir?: string;
	readonly projectDir?: string;
	readonly importedCount: number;
	readonly failedExtensions: readonly { readonly extName: string; readonly error: string }[];
}

interface PanelMessage {
	readonly type?: string;
	readonly mode?: InfobaseImportMode;
	readonly infobaseId?: string;
	readonly manualName?: string;
	readonly manualConnect?: string;
	readonly projectName?: string;
	readonly platformVersion?: string;
	readonly workspaceMode?: EdtCreateWorkspaceMode;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly baseDir?: string;
	readonly baseProjectId?: string;
	readonly customTargetDir?: string;
	readonly ibUser?: string;
	readonly ibPassword?: string;
	readonly savePassword?: boolean;
	readonly forceRefresh?: boolean;
	readonly extName?: string;
	readonly checked?: boolean;
	readonly value?: string;
	readonly bindInfobaseAfterImport?: boolean;
	readonly createStarterEnv?: boolean;
	readonly refreshMetadataAfterImport?: boolean;
	readonly allowOverwrite?: boolean;
	readonly postAction?: 'openInWindow' | 'openInNewWindow' | 'none';
	readonly target?: 'baseDir' | 'customTargetDir';
	readonly action?: 'openInCurrentWindow' | 'openInNewWindow' | 'openInEdt' | 'revealInExplorer' | 'compareWithCurrent' | 'openControlCenter';
}

let panelProviders: InfobaseImportPanelProviders = {};

/** Подключает поставщиков кэшированных списков проектов (из `bootstrapApp`). */
export function configureInfobaseImportPanelProviders(providers: InfobaseImportPanelProviders): void {
	panelProviders = providers;
}

let currentPanel: InfobaseImportStudioPanel | undefined;

/**
 * Открывает (или переиспользует) единую Studio-панель импорта из ИБ.
 */
export async function openInfobaseImportPanel(options: InfobaseImportPanelOpenOptions): Promise<void> {
	if (currentPanel) {
		await currentPanel.reconfigure(options);
		currentPanel.reveal();
		return;
	}
	const panel = new InfobaseImportStudioPanel(options);
	currentPanel = panel;
	await panel.initialize(options);
}

function samePath(a: string, b: string): boolean {
	const na = path.resolve(a).replace(/[\\/]+$/, '');
	const nb = path.resolve(b).replace(/[\\/]+$/, '');
	return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function sameConnect(a: string, b: string): boolean {
	return a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
}

function checkSafetyMessage(connect: string): string | undefined {
	if (!connect.trim()) {
		return undefined;
	}
	try {
		assertSafeInfobaseOperation(connect);
		return undefined;
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

function dirExistsSync(dir: string): boolean {
	return isNonEmptyOrProjectDirectory(dir);
}

function sanitizeDefaultProjectName(name: string): string {
	const clean = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '');
	return clean || 'EdtProject';
}

class InfobaseImportStudioPanel {
	private readonly panel: vscode.WebviewPanel;
	private readonly disposables: vscode.Disposable[] = [];
	private readonly context?: vscode.ExtensionContext;
	private onImportCompleted?: () => void;
	private pendingInitialIbUser?: string;

	private mode: InfobaseImportMode;
	private infobases: InfobaseDto[] = [];
	private baseProjects: BaseProjectOption[] = [];
	private platformVersions: string[] = [];

	private selectedInfobaseId = '';
	private manualInfobase?: InfobaseDto;
	private selectedBaseProjectId = '';
	private projectName = '';
	private platformVersion = 'auto';
	private workspaceMode: EdtCreateWorkspaceMode = 'newWorkspace';
	private deploymentLayout: ProjectDeploymentLayout = 'grouped';
	private baseDir = '';
	private customTargetDir = '';
	private bindInfobaseAfterImport = true;
	private createStarterEnv = true;
	private refreshMetadataAfterImport = true;
	private allowOverwrite = false;
	private postAction: 'openInWindow' | 'openInNewWindow' | 'none' = 'openInWindow';

	private credsState: CredentialsStateDto = { ibUser: '', hasSavedPassword: false, source: 'none' };
	private extensionRows: InfobaseExtensionRow[] = [];
	private extensionsLoading = false;
	private extensionsLoadError = '';
	private extensionsAuthNeeded = false;
	private extensionsMeta = '';

	private running = false;
	private progressPhase = '';
	private progressMessage = '';
	private progressPercent = 0;
	private runLog: string[] = [];
	private lastResult?: LastResultDto;

	private activeListCts?: vscode.CancellationTokenSource;
	private activeRunCts?: vscode.CancellationTokenSource;
	private uiTheme: AgyUiThemeConfig = readAgyUiThemeConfig();
	private disposed = false;
	private readonly registeredProjectsByWs = new Map<string, Set<string>>();

	constructor(options: InfobaseImportPanelOpenOptions) {
		this.context = options.context;
		this.onImportCompleted = options.onImportCompleted;
		this.mode = options.mode;

		this.panel = vscode.window.createWebviewPanel(
			INFOBASE_IMPORT_VIEW_TYPE,
			this.panelTitle(),
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: options.context
					? [vscode.Uri.joinPath(options.context.extensionUri, 'resources')]
					: [],
			}
		);

		this.baseDir = this.context?.globalState.get<string>(LAST_PARENT_DIR_STATE_KEY) ?? '';

		this.disposables.push(
			this.panel.webview.onDidReceiveMessage((msg: PanelMessage) => {
				void this.handleMessage(msg);
			}),
			this.panel.onDidChangeViewState((event) => {
				if (event.webviewPanel.visible && !this.running && !this.lastResult?.ok) {
					void this.refreshOnFocus();
				}
			}),
			this.panel.onDidDispose(() => {
				this.dispose();
			}),
			onDidChangeAnyTheme((nextTheme) => {
				this.uiTheme = nextTheme;
				this.postMessage({ type: 'agyThemeChanged', uiTheme: nextTheme });
			})
		);
	}

	private panelTitle(): string {
		return this.mode === 'extensions'
			? 'Импорт расширений из ИБ 1С'
			: 'Создание проекта 1C:EDT из ИБ';
	}

	reveal(): void {
		this.panel.reveal(vscode.ViewColumn.Active);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.activeListCts?.cancel();
		this.activeListCts?.dispose();
		this.activeRunCts?.cancel();
		this.activeRunCts?.dispose();
		for (const d of this.disposables) {
			d.dispose();
		}
		this.disposables.length = 0;
		if (currentPanel === this) {
			currentPanel = undefined;
		}
	}

	async initialize(options: InfobaseImportPanelOpenOptions): Promise<void> {
		this.pendingInitialIbUser = options.entry?.ibUser;
		await this.loadCatalogs(options);
		this.panel.webview.html = await this.buildHtml();
	}

	private async buildHtml(): Promise<string> {
		const extUri = this.context?.extensionUri ?? vscode.extensions.getExtension('1c-agy-tools')?.extensionUri;
		if (!extUri) {
			throw new Error('Не удалось определить extensionUri для мастера импорта ИБ.');
		}
		const template = await loadWebviewTemplate(extUri, 'infobase-import.html');
		const cssUri = this.panel.webview.asWebviewUri(
			vscode.Uri.joinPath(extUri, 'resources', 'webview', 'infobase-import.css')
		);
		const jsUri = this.panel.webview.asWebviewUri(
			vscode.Uri.joinPath(extUri, 'resources', 'webview', 'infobase-import.js')
		);
		const nonce = randomBytes(16).toString('base64');
		return fillWebviewTemplate(template, {
			CSP_SOURCE: this.panel.webview.cspSource,
			NONCE: nonce,
			AGY_UI_CSS_URI: agyUiCssUri(this.panel.webview, extUri),
			CSS_URI: cssUri.toString(),
			JS_URI: jsUri.toString(),
			AGY_UI_STYLE: this.uiTheme.visualStyle,
			AGY_UI_ACCENT: this.uiTheme.accentTheme,
			AGY_UI_COLOR_KIND: this.uiTheme.colorThemeKind ?? '',
		});
	}

	async reconfigure(options: InfobaseImportPanelOpenOptions): Promise<void> {
		this.onImportCompleted = options.onImportCompleted ?? this.onImportCompleted;
		this.mode = options.mode;
		this.panel.title = this.panelTitle();
		this.projectName = '';
		this.allowOverwrite = false;
		this.lastResult = undefined;
		this.runLog = [];
		this.extensionRows = [];
		this.extensionsLoadError = '';
		this.extensionsAuthNeeded = false;
		this.extensionsMeta = '';
		await this.loadCatalogs(options);
		this.postFullState();
		await this.autoLoadCredentialsAndExtensions(options.entry?.ibUser);
	}

	private async refreshOnFocus(): Promise<void> {
		if (this.disposed || this.running || this.lastResult?.ok) {
			return;
		}
		this.infobases = this.readInfobaseDtos();
		this.baseProjects = await this.loadBaseProjectOptions();
		await this.refreshRegisteredProjectsCache();
		this.reclassifyCurrentRows(false);
		this.postFullState();
	}

	private normalizeWsKey(wsDir: string): string {
		const resolved = path.resolve(wsDir).replace(/[\\/]+$/, '');
		return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
	}

	private currentTargetWorkspaceDirs(): string[] {
		const dirs = new Set<string>();
		if (this.mode === 'configuration') {
			const ws = this.computeConfigWorkspaceDir();
			if (ws) {
				dirs.add(path.resolve(ws));
			}
		} else {
			const bp = this.getSelectedBaseProject();
			const layout = resolveExtensionTargetLayout(bp, this.customTargetDir);
			if (layout.edtWorkspaceDir) {
				dirs.add(path.resolve(layout.edtWorkspaceDir));
			}
		}
		for (const bp of this.baseProjects) {
			if (bp.edtWorkspaceDir) {
				dirs.add(path.resolve(bp.edtWorkspaceDir));
			}
		}
		return [...dirs];
	}

	private async refreshRegisteredProjectsCache(): Promise<void> {
		const dirs = this.currentTargetWorkspaceDirs();
		const entries = await Promise.all(
			dirs.map(async (dir) => [this.normalizeWsKey(dir), await listRegisteredProjects(dir)] as const)
		);
		this.registeredProjectsByWs.clear();
		for (const [key, set] of entries) {
			this.registeredProjectsByWs.set(key, set);
		}
	}

	private isProjectRegisteredCached(wsDir: string, projName: string): boolean {
		if (!wsDir || !projName) {
			return false;
		}
		return Boolean(this.registeredProjectsByWs.get(this.normalizeWsKey(wsDir))?.has(projName));
	}

	private async loadCatalogs(options?: InfobaseImportPanelOpenOptions): Promise<void> {
		this.platformVersions = listPlatformVersionsInRoots(projectPlatformRoots(), '1cv8');
		this.infobases = this.readInfobaseDtos();
		this.baseProjects = await this.loadBaseProjectOptions();

		// Предвыбор базового проекта
		if (options?.baseProjectSolutionRoot) {
			const match = this.baseProjects.find(
				(bp) =>
					samePath(bp.solutionRoot, options.baseProjectSolutionRoot!) ||
					samePath(bp.configRoot, options.baseProjectSolutionRoot!)
			);
			if (match) {
				this.selectedBaseProjectId = match.id;
				this.customTargetDir = match.defaultExtensionsDir;
				if (match.runtimeVersion) {
					this.platformVersion = match.runtimeVersion;
				}
			}
		} else if (this.mode === 'extensions' && !this.selectedBaseProjectId) {
			const active = currentRoot();
			if (active) {
				const match = this.baseProjects.find(
					(bp) => samePath(bp.solutionRoot, active) || samePath(bp.configRoot, active)
				);
				if (match) {
					this.selectedBaseProjectId = match.id;
					this.customTargetDir = match.defaultExtensionsDir;
				}
			}
		}

		// Предвыбор ИБ
		if (options?.entry) {
			const byConnect = this.infobases.find((ib) => sameConnect(ib.connect, options.entry!.connect));
			if (byConnect) {
				this.selectedInfobaseId = byConnect.id;
				this.manualInfobase = undefined;
			} else {
				const manualId = '__manual__';
				this.manualInfobase = {
					id: manualId,
					name: options.entry.name,
					connect: options.entry.connect,
					version: options.entry.version,
					folder: '/',
					isFile: Boolean(extractFileIbDirectory(options.entry.connect)),
					blockedReason: checkSafetyMessage(options.entry.connect),
				};
				this.selectedInfobaseId = manualId;
			}
		} else if (options?.linkedInfobase?.connect) {
			const byLinked = this.infobases.find((ib) => sameConnect(ib.connect, options.linkedInfobase!.connect!));
			if (byLinked) {
				this.selectedInfobaseId = byLinked.id;
			}
		} else if (!this.selectedInfobaseId) {
			const bp = this.getSelectedBaseProject();
			if (bp?.linkedInfobaseConnect) {
				const byBp = this.infobases.find((ib) => sameConnect(ib.connect, bp.linkedInfobaseConnect!));
				if (byBp) {
					this.selectedInfobaseId = byBp.id;
				}
			}
			if (!this.selectedInfobaseId && this.infobases.length > 0) {
				const safe = this.infobases.find((ib) => !ib.blockedReason);
				this.selectedInfobaseId = (safe ?? this.infobases[0]).id;
			}
		}

		const selectedIb = this.getSelectedInfobase();
		if (selectedIb && !this.projectName) {
			this.projectName = sanitizeDefaultProjectName(selectedIb.name);
		}
		if (this.platformVersion === 'auto' && selectedIb?.version) {
			const shortVer = toEdtShortRuntimeVersion(selectedIb.version);
			if (shortVer) {
				this.platformVersion = shortVer;
			}
		}
		if (!this.baseDir) {
			const active = currentRoot();
			if (active) {
				this.baseDir = path.dirname(path.resolve(active));
			}
		}
		await this.refreshRegisteredProjectsCache();
	}

	private readInfobaseDtos(): InfobaseDto[] {
		return readInfobases()
			.map((entry) => ({
				id: entry.id || `${entry.name}|${entry.connect}`,
				name: entry.name,
				connect: entry.connect,
				version: entry.version,
				folder: entry.folder || '/',
				isFile: Boolean(extractFileIbDirectory(entry.connect)),
				blockedReason: checkSafetyMessage(entry.connect),
			}))
			.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
	}

	private async loadBaseProjectOptions(): Promise<BaseProjectOption[]> {
		const workspaceFolderRoots = (vscode.workspace.workspaceFolders ?? [])
			.filter((f) => f.uri.scheme === 'file')
			.map((f) => f.uri.fsPath);
		const diskRoots = panelProviders.getDiskProjectRoots?.() ?? [];
		const favRoots = panelProviders.getFavoriteRoots?.() ?? [];

		const model = await buildProjectSolutionsModel({
			windowProjects: await listProjects(),
			diskProjectRoots: diskRoots,
			workspaceFolderRoots,
			currentProjectRoot: currentRoot(),
			favoriteRoots: favRoots,
		});

		const options: BaseProjectOption[] = [];
		for (const sol of model.allSolutions) {
			// Конфигурация обязана быть в формате EDT (или иметь EDT-корень)
			if (sol.kind !== 'edt') {
				continue;
			}
			const solutionRoot = path.resolve(sol.solutionRoot);
			const configRoot = path.resolve(sol.configRoot);
			const edtWorkspaceDir = this.resolveWorkspaceDirForSolution(solutionRoot, configRoot);
			const hasCfeDir =
				fssync.existsSync(path.join(solutionRoot, 'cfe')) &&
				fssync.statSync(path.join(solutionRoot, 'cfe')).isDirectory();
			const envProjectLayout = readProjectLayoutFromEnvFile(solutionRoot);
			const deploymentLayout = detectBaseProjectDeploymentLayout({
				solutionRoot,
				configRoot,
				hasCfeDir,
				envProjectLayout,
			});
			const defaultExtensionsDir =
				deploymentLayout === 'grouped' ? path.join(solutionRoot, 'cfe') : edtWorkspaceDir;
			const edtProjectName = (sol.edtProjectName || sol.name || path.basename(configRoot)).trim();

			options.push({
				id: sol.id,
				name: sol.configurationName || sol.name,
				edtProjectName,
				solutionRoot,
				configRoot,
				edtWorkspaceDir,
				defaultExtensionsDir,
				hasCfeDir,
				deploymentLayout,
				runtimeVersion: toEdtShortRuntimeVersion(sol.runtimeVersion),
				linkedInfobaseName: sol.linkedInfobase?.name,
				linkedInfobaseConnect: sol.linkedInfobase?.connect,
				existingExtensionNames: sol.extensions
					.map((e) => e.configurationName || e.name)
					.filter(Boolean),
				existingExtensionProjectNames: sol.extensions
					.map((e) => e.edtProjectName || e.name)
					.filter(Boolean),
			});
		}

		return options;
	}

	private resolveWorkspaceDirForSolution(solutionRoot: string, configRoot: string): string {
		if (samePath(solutionRoot, configRoot)) {
			const parent = path.dirname(configRoot);
			if (parent !== configRoot && fssync.existsSync(path.join(parent, '.metadata'))) {
				return parent;
			}
		}
		return solutionRoot;
	}

	private getSelectedInfobase(): InfobaseDto | undefined {
		if (this.selectedInfobaseId === '__manual__' && this.manualInfobase) {
			return this.manualInfobase;
		}
		return this.infobases.find((ib) => ib.id === this.selectedInfobaseId);
	}

	private getSelectedBaseProject(): BaseProjectOption | undefined {
		if (!this.selectedBaseProjectId) {
			return undefined;
		}
		return this.baseProjects.find((bp) => bp.id === this.selectedBaseProjectId);
	}

	private currentPrefix(): string | undefined {
		if (this.mode === 'configuration') {
			return this.projectName.trim() || undefined;
		}
		const bp = this.getSelectedBaseProject();
		return bp ? (bp.edtProjectName || bp.name) : undefined;
	}

	private async resolveSavedCredentialsState(
		ib: InfobaseDto,
		explicitUser?: string
	): Promise<{ state: CredentialsStateDto; password: string }> {
		let ibUser = explicitUser?.trim() ?? '';
		let source: CredentialsStateDto['source'] = ibUser ? 'link' : 'none';
		let password = '';

		// Ищем привязанного пользователя в .agt/infobase-links.json и .env активного/базового проекта
		const probeRoots = [
			this.getSelectedBaseProject()?.solutionRoot,
			currentRoot(),
		].filter((r): r is string => Boolean(r));

		for (const root of probeRoots) {
			if (!ibUser) {
				try {
					const links = readInfobaseLinksSync(root).links;
					const matched = links.find((l) => sameConnect(l.connect, ib.connect));
					if (matched?.ibUser?.trim()) {
						ibUser = matched.ibUser.trim();
						source = 'link';
					}
				} catch {
					// ignore
				}
			}
			try {
				const envDetected = detectDevInfobaseFromEnv(root);
				if (envDetected && sameConnect(envDetected.entry.connect, ib.connect)) {
					if (!ibUser && envDetected.entry.ibUser?.trim()) {
						ibUser = envDetected.entry.ibUser.trim();
						source = 'env';
					}
					if (!password && envDetected.password) {
						password = envDetected.password;
						source = 'env';
					}
				}
			} catch {
				// ignore
			}
		}

		if (this.context?.secrets) {
			try {
				const saved = await resolveInfobasePassword(this.context.secrets, { id: ib.id, connect: ib.connect });
				if (saved) {
					password = saved;
					source = 'secret';
				}
			} catch {
				// ignore
			}
		}

		return {
			state: {
				ibUser,
				hasSavedPassword: Boolean(password),
				source,
			},
			password,
		};
	}

	private async autoLoadCredentialsAndExtensions(explicitUser?: string): Promise<void> {
		const ib = this.getSelectedInfobase();
		if (!ib || ib.blockedReason) {
			this.credsState = { ibUser: '', hasSavedPassword: false, source: 'none' };
			this.extensionRows = [];
			this.extensionsLoadError = '';
			this.extensionsAuthNeeded = false;
			this.postFullState();
			return;
		}
		const resolved = await this.resolveSavedCredentialsState(ib, explicitUser);
		this.credsState = resolved.state;
		this.postFullState();

		// Автозагрузка при наличии сохранённого пароля или для файловой ИБ без пользователя
		const canAutoLoad =
			resolved.state.hasSavedPassword ||
			(ib.isFile && !resolved.state.ibUser);
		if (canAutoLoad) {
			await this.loadExtensionsFromIb({
				ibUser: resolved.state.ibUser,
				ibPassword: resolved.password,
				forceRefresh: false,
				savePassword: false,
			});
		} else {
			this.extensionsAuthNeeded = true;
			this.extensionsLoadError = '';
			this.postFullState();
		}
	}

	private async loadExtensionsFromIb(opts: {
		readonly ibUser: string;
		readonly ibPassword?: string;
		readonly forceRefresh: boolean;
		readonly savePassword: boolean;
	}): Promise<void> {
		const ib = this.getSelectedInfobase();
		if (!ib) {
			return;
		}
		if (ib.blockedReason) {
			this.extensionsLoadError = ib.blockedReason;
			this.postFullState();
			return;
		}

		this.activeListCts?.cancel();
		this.activeListCts?.dispose();
		const cts = new vscode.CancellationTokenSource();
		this.activeListCts = cts;

		let password = opts.ibPassword ?? '';
		if (!password && this.context?.secrets) {
			password = (await resolveInfobasePassword(this.context.secrets, { id: ib.id, connect: ib.connect })) ?? '';
		}
		if (!password) {
			const resolved = await this.resolveSavedCredentialsState(ib, opts.ibUser);
			password = resolved.password;
		}

		if (opts.savePassword && this.context?.secrets && opts.ibPassword) {
			await storeInfobasePassword(this.context.secrets, ib.connect, opts.ibPassword);
			this.credsState = {
				ibUser: opts.ibUser,
				hasSavedPassword: true,
				source: 'secret',
			};
		} else {
			this.credsState = {
				...this.credsState,
				ibUser: opts.ibUser,
				hasSavedPassword: Boolean(password),
			};
		}

		this.extensionsLoading = true;
		this.extensionsLoadError = '';
		this.extensionsAuthNeeded = false;
		this.extensionsMeta = '';
		this.postFullState();

		const res = await listInfobaseExtensions({
			entry: { name: ib.name, connect: ib.connect, version: ib.version },
			creds: { user: opts.ibUser, password },
			platformVersion: this.platformVersion !== 'auto' ? this.platformVersion : undefined,
			forceRefresh: opts.forceRefresh,
			token: cts.token,
		});

		if (cts.token.isCancellationRequested || this.disposed || this.activeListCts !== cts) {
			return;
		}

		this.extensionsLoading = false;
		if (!res.ok) {
			this.extensionsLoadError = res.error ?? 'Не удалось получить список расширений из ИБ.';
			this.extensionsAuthNeeded = Boolean(res.authError);
			this.postFullState();
			return;
		}

		const bp = this.mode === 'extensions' ? this.getSelectedBaseProject() : undefined;
		const layout =
			this.mode === 'extensions'
				? resolveExtensionTargetLayout(bp, this.customTargetDir)
				: {
						edtWorkspaceDir: this.computeConfigWorkspaceDir(),
						targetExtensionsDir:
							this.computeConfigWorkspaceDir() && this.deploymentLayout === 'grouped'
								? path.join(this.computeConfigWorkspaceDir(), 'cfe')
								: this.computeConfigWorkspaceDir(),
						deploymentLayout: this.deploymentLayout,
					};

		await this.refreshRegisteredProjectsCache();
		const rawRows = classifyExtensionRows({
			ibExtensions: res.extensions,
			mode: this.mode,
			basePrefix: this.currentPrefix(),
			deploymentLayout: layout.deploymentLayout,
			existingExtensionNames: bp?.existingExtensionNames,
			existingExtensionProjectNames: bp?.existingExtensionProjectNames,
			targetExtensionsDir: layout.targetExtensionsDir,
			edtWorkspaceDir: layout.edtWorkspaceDir,
			prevRows: this.extensionRows,
			dirExists: dirExistsSync,
			isRegistered: (wsDir, projName) => this.isProjectRegisteredCached(wsDir, projName),
		});
		const usedSlugs = new Set<string>();
		const hasExistingPrimary = rawRows.some((r) => r.isPrimary);
		const defaultPrimaryIdx = hasExistingPrimary
			? -1
			: Math.max(0, rawRows.findIndex((r) => /основное/i.test(r.extName)));
		this.extensionRows = rawRows.map((r, idx) => ({
			...r,
			slug: r.slug || suggestExtensionSlug(r.extName, usedSlugs),
			isPrimary: r.isPrimary ?? (rawRows.length > 0 && idx === defaultPrimaryIdx),
		}));

		const srcLabel = res.source === 'cache' ? 'из кэша' : res.source === 'ibcmd' ? 'ibcmd' : '1cv8';
		this.extensionsMeta =
			res.extensions.length === 0
				? `В ИБ нет расширений (${srcLabel}, ${(res.durationMs / 1000).toFixed(1)} с)`
				: `${res.extensions.length} шт. (${srcLabel}, ${(res.durationMs / 1000).toFixed(1)} с)`;
		this.postFullState();
	}

	private computeConfigWorkspaceDir(): string {
		if (!this.baseDir.trim() || !this.projectName.trim()) {
			return '';
		}
		if (this.workspaceMode === 'existingWorkspace') {
			return path.resolve(this.baseDir.trim());
		}
		return path.resolve(this.baseDir.trim(), sanitizeDefaultProjectName(this.projectName));
	}

	private reclassifyCurrentRows(resetCheckedByStatus = false): void {
		const bp = this.mode === 'extensions' ? this.getSelectedBaseProject() : undefined;
		const layout =
			this.mode === 'extensions'
				? resolveExtensionTargetLayout(bp, this.customTargetDir)
				: {
						edtWorkspaceDir: this.computeConfigWorkspaceDir(),
						targetExtensionsDir:
							this.computeConfigWorkspaceDir() && this.deploymentLayout === 'grouped'
								? path.join(this.computeConfigWorkspaceDir(), 'cfe')
								: this.computeConfigWorkspaceDir(),
						deploymentLayout: this.deploymentLayout,
					};

		this.extensionRows = reclassifyExtensionRows({
			rows: this.extensionRows,
			basePrefix: this.currentPrefix(),
			deploymentLayout: layout.deploymentLayout,
			existingExtensionNames: bp?.existingExtensionNames,
			existingExtensionProjectNames: bp?.existingExtensionProjectNames,
			targetExtensionsDir: layout.targetExtensionsDir,
			edtWorkspaceDir: layout.edtWorkspaceDir,
			dirExists: dirExistsSync,
			isRegistered: (wsDir, projName) => this.isProjectRegisteredCached(wsDir, projName),
			resetCheckedByStatus,
		});
	}

	private buildValidation() {
		const ib = this.getSelectedInfobase();
		const bp = this.mode === 'extensions' ? this.getSelectedBaseProject() : undefined;
		const layout =
			this.mode === 'extensions'
				? resolveExtensionTargetLayout(bp, this.customTargetDir)
				: undefined;
		const wsCandidate =
			this.mode === 'configuration'
				? this.workspaceMode === 'existingWorkspace'
					? this.baseDir.trim()
					: ''
				: !bp
					? this.customTargetDir.trim()
					: '';
		const isFlatWorkspaceRoot = wsCandidate ? inspectFlatEdtProjectSync(wsCandidate).isFlat : false;

		return validateImportForm({
			mode: this.mode,
			infobaseConnect: ib?.connect,
			checkInfobaseSafety: checkSafetyMessage,
			projectName: this.projectName,
			workspaceMode: this.workspaceMode,
			deploymentLayout: this.mode === 'extensions' ? layout?.deploymentLayout : this.deploymentLayout,
			baseDir: this.baseDir,
			isFlatWorkspaceRoot,
			baseProject: bp,
			customTargetDir: this.customTargetDir,
			extensions: this.extensionRows,
			allowOverwrite: this.allowOverwrite,
			dirExists: dirExistsSync,
			isRegistered: (wsDir, projName) => this.isProjectRegisteredCached(wsDir, projName),
		});
	}

	private buildStatePayload(): Record<string, unknown> {
		const bp = this.mode === 'extensions' ? this.getSelectedBaseProject() : undefined;
		const layout =
			this.mode === 'extensions'
				? resolveExtensionTargetLayout(bp, this.customTargetDir)
				: {
						edtWorkspaceDir: this.computeConfigWorkspaceDir(),
						targetExtensionsDir:
							this.computeConfigWorkspaceDir() && this.deploymentLayout === 'grouped'
								? path.join(this.computeConfigWorkspaceDir(), 'cfe')
								: this.computeConfigWorkspaceDir(),
						deploymentLayout: this.deploymentLayout,
						baseProjectName: undefined,
					};
		const validation =
			this.running || this.lastResult?.ok
				? { valid: !this.running, errors: [] as string[], warnings: [] as string[], conflicts: [] as string[] }
				: this.buildValidation();
		const effectiveWsDir =
			this.mode === 'configuration' ? this.baseDir.trim() : this.customTargetDir.trim();
		const showInitWsHint =
			((this.mode === 'configuration' && this.workspaceMode === 'existingWorkspace') ||
				(this.mode === 'extensions' && !bp)) &&
			Boolean(effectiveWsDir) &&
			!isValidEdtWorkspaceDir(effectiveWsDir) &&
			!inspectFlatEdtProjectSync(effectiveWsDir).isFlat;

		return {
			mode: this.mode,
			uiTheme: this.uiTheme,
			infobases: this.infobases,
			manualInfobase: this.manualInfobase,
			selectedInfobaseId: this.selectedInfobaseId,
			baseProjects: this.baseProjects,
			selectedBaseProjectId: this.selectedBaseProjectId,
			platformVersions: this.platformVersions,
			platformVersion: this.platformVersion,
			projectName: this.projectName,
			workspaceMode: this.workspaceMode,
			deploymentLayout: this.deploymentLayout,
			baseDir: this.baseDir,
			customTargetDir: this.customTargetDir,
			resolvedWorkspaceDir: layout.edtWorkspaceDir,
			resolvedExtensionsDir: layout.targetExtensionsDir,
			resolvedDeploymentLayout: layout.deploymentLayout,
			resolvedBaseProjectName: layout.baseProjectName ?? '',
			showInitWsHint,
			bindInfobaseAfterImport: this.bindInfobaseAfterImport,
			createStarterEnv: this.createStarterEnv,
			refreshMetadataAfterImport: this.refreshMetadataAfterImport,
			allowOverwrite: this.allowOverwrite,
			postAction: this.postAction,
			credsState: this.credsState,
			extensionRows: this.extensionRows,
			extensionsLoading: this.extensionsLoading,
			extensionsLoadError: this.extensionsLoadError,
			extensionsAuthNeeded: this.extensionsAuthNeeded,
			extensionsMeta: this.extensionsMeta,
			validation,
			running: this.running,
			progressPhase: this.progressPhase,
			progressMessage: this.progressMessage,
			progressPercent: this.progressPercent,
			runLog: this.runLog,
			lastResult: this.lastResult,
		};
	}

	private postMessage(msg: unknown): void {
		if (!this.disposed) {
			void this.panel.webview.postMessage(msg);
		}
	}

	private postFullState(): void {
		this.postMessage({ type: 'stateUpdate', payload: this.buildStatePayload() });
	}

	private async handleMessage(msg: PanelMessage): Promise<void> {
		if (!msg?.type || this.disposed) {
			return;
		}
		switch (msg.type) {
			case 'ready': {
				const initialUser = this.pendingInitialIbUser;
				this.pendingInitialIbUser = undefined;
				this.postFullState();
				await this.autoLoadCredentialsAndExtensions(initialUser);
				return;
			}
			case 'switchMode': {
				if (msg.mode === 'configuration' || msg.mode === 'extensions') {
					this.mode = msg.mode;
					this.panel.title = this.panelTitle();
					this.allowOverwrite = false;
					this.lastResult = undefined;
					if (this.mode === 'extensions') {
						const bp = this.getSelectedBaseProject();
						if (bp) {
							this.customTargetDir = bp.defaultExtensionsDir;
							if (bp.runtimeVersion) {
								this.platformVersion = bp.runtimeVersion;
							}
						}
					}
					await this.refreshRegisteredProjectsCache();
					this.reclassifyCurrentRows(this.mode === 'extensions');
					this.postFullState();
				}
				return;
			}
			case 'refreshInfobases': {
				this.infobases = this.readInfobaseDtos();
				this.baseProjects = await this.loadBaseProjectOptions();
				await this.refreshRegisteredProjectsCache();
				this.postFullState();
				return;
			}
			case 'selectInfobase': {
				if (msg.infobaseId === '__manual__') {
					const connect = msg.manualConnect?.trim() ?? '';
					if (!connect) {
						return;
					}
					const name = msg.manualName?.trim() || 'ManualInfobase';
					this.manualInfobase = {
						id: '__manual__',
						name,
						connect,
						folder: '/',
						isFile: Boolean(extractFileIbDirectory(connect)),
						blockedReason: checkSafetyMessage(connect),
					};
					this.selectedInfobaseId = '__manual__';
				} else if (typeof msg.infobaseId === 'string') {
					this.selectedInfobaseId = msg.infobaseId;
				}
				const ib = this.getSelectedInfobase();
				if (this.mode === 'configuration' && ib) {
					this.projectName = sanitizeDefaultProjectName(ib.name);
					if (ib.version) {
						this.platformVersion = toEdtShortRuntimeVersion(ib.version) ?? this.platformVersion;
					}
				}
				this.allowOverwrite = false;
				this.lastResult = undefined;
				this.extensionRows = [];
				this.extensionsLoadError = '';
				this.extensionsMeta = '';
				await this.refreshRegisteredProjectsCache();
				this.reclassifyCurrentRows(false);
				await this.autoLoadCredentialsAndExtensions();
				return;
			}
			case 'selectBaseProject': {
				this.selectedBaseProjectId = typeof msg.baseProjectId === 'string' ? msg.baseProjectId : '';
				this.allowOverwrite = false;
				this.lastResult = undefined;
				const bp = this.getSelectedBaseProject();
				if (bp) {
					this.customTargetDir = bp.defaultExtensionsDir;
					if (bp.runtimeVersion) {
						this.platformVersion = bp.runtimeVersion;
					}
					if (bp.linkedInfobaseConnect) {
						const matched = this.infobases.find((ib) => sameConnect(ib.connect, bp.linkedInfobaseConnect!));
						if (matched && matched.id !== this.selectedInfobaseId) {
							this.selectedInfobaseId = matched.id;
							this.extensionRows = [];
							await this.refreshRegisteredProjectsCache();
							this.reclassifyCurrentRows(true);
							await this.autoLoadCredentialsAndExtensions();
							return;
						}
					}
				} else {
					this.customTargetDir = this.baseDir;
				}
				await this.refreshRegisteredProjectsCache();
				this.reclassifyCurrentRows(true);
				this.postFullState();
				return;
			}
			case 'updateField': {
				let needsLayoutRefresh = false;
				if (typeof msg.projectName === 'string') {
					this.projectName = msg.projectName;
					this.allowOverwrite = false;
					needsLayoutRefresh = true;
				}
				if (typeof msg.platformVersion === 'string') {
					this.platformVersion = msg.platformVersion;
				}
				if (msg.workspaceMode === 'newWorkspace' || msg.workspaceMode === 'existingWorkspace') {
					this.workspaceMode = msg.workspaceMode;
					this.allowOverwrite = false;
					needsLayoutRefresh = true;
				}
				if (msg.deploymentLayout === 'grouped' || msg.deploymentLayout === 'flat') {
					this.deploymentLayout = msg.deploymentLayout;
					this.allowOverwrite = false;
					needsLayoutRefresh = true;
				}
				if (typeof msg.baseDir === 'string') {
					this.baseDir = msg.baseDir;
					this.allowOverwrite = false;
					needsLayoutRefresh = true;
				}
				if (typeof msg.customTargetDir === 'string') {
					this.customTargetDir = msg.customTargetDir;
					this.allowOverwrite = false;
					needsLayoutRefresh = true;
				}
				if (needsLayoutRefresh) {
					await this.refreshRegisteredProjectsCache();
					this.reclassifyCurrentRows(false);
				}
				if (typeof msg.bindInfobaseAfterImport === 'boolean') {
					this.bindInfobaseAfterImport = msg.bindInfobaseAfterImport;
				}
				if (typeof msg.createStarterEnv === 'boolean') {
					this.createStarterEnv = msg.createStarterEnv;
				}
				if (typeof msg.refreshMetadataAfterImport === 'boolean') {
					this.refreshMetadataAfterImport = msg.refreshMetadataAfterImport;
				}
				if (typeof msg.allowOverwrite === 'boolean') {
					this.allowOverwrite = msg.allowOverwrite;
				}
				if (msg.postAction === 'openInWindow' || msg.postAction === 'openInNewWindow' || msg.postAction === 'none') {
					this.postAction = msg.postAction;
				}
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'browseFolder': {
				const picked = await vscode.window.showOpenDialog({
					title:
						msg.target === 'customTargetDir'
							? 'Выберите каталог рабочей области / расширений 1C:EDT'
							: this.workspaceMode === 'existingWorkspace'
								? 'Выберите существующую рабочую область 1C:EDT (.metadata/)'
								: 'Выберите родительский каталог для рабочей области 1C:EDT',
					canSelectFiles: false,
					canSelectFolders: true,
					canSelectMany: false,
					openLabel: 'Выбрать папку',
				});
				if (!picked?.[0]) {
					return;
				}
				const selected = picked[0].fsPath;
				if (msg.target === 'customTargetDir') {
					this.customTargetDir = selected;
				} else {
					this.baseDir = selected;
					void this.context?.globalState.update(LAST_PARENT_DIR_STATE_KEY, selected);
				}
				this.allowOverwrite = false;
				this.lastResult = undefined;
				await this.refreshRegisteredProjectsCache();
				this.reclassifyCurrentRows(false);
				this.postFullState();
				return;
			}
			case 'loadExtensions': {
				this.lastResult = undefined;
				await this.loadExtensionsFromIb({
					ibUser: typeof msg.ibUser === 'string' ? msg.ibUser : this.credsState.ibUser,
					ibPassword: typeof msg.ibPassword === 'string' ? msg.ibPassword : undefined,
					forceRefresh: Boolean(msg.forceRefresh),
					savePassword: msg.savePassword !== false,
				});
				return;
			}
			case 'toggleExtension': {
				const extName = typeof msg.extName === 'string' ? msg.extName : '';
				this.extensionRows = this.extensionRows.map((r) =>
					r.extName.toLowerCase() === extName.toLowerCase() ? { ...r, checked: Boolean(msg.checked) } : r
				);
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'editExtensionProjectName': {
				const extName = typeof msg.extName === 'string' ? msg.extName : '';
				const nextVal = typeof msg.value === 'string' ? msg.value : '';
				this.extensionRows = this.extensionRows.map((r) =>
					r.extName.toLowerCase() === extName.toLowerCase()
						? { ...r, projectName: nextVal, manualProjectName: true }
						: r
				);
				this.allowOverwrite = false;
				this.lastResult = undefined;
				await this.refreshRegisteredProjectsCache();
				this.reclassifyCurrentRows(false);
				this.postFullState();
				return;
			}
			case 'editExtensionSlug': {
				const extName = typeof msg.extName === 'string' ? msg.extName : '';
				const nextVal = suggestExtensionSlug(typeof msg.value === 'string' ? msg.value : extName);
				this.extensionRows = this.extensionRows.map((r) =>
					r.extName.toLowerCase() === extName.toLowerCase() ? { ...r, slug: nextVal } : r
				);
				this.lastResult = undefined;
				await this.refreshRegisteredProjectsCache();
				this.reclassifyCurrentRows(false);
				this.postFullState();
				return;
			}
			case 'setPrimaryExtension': {
				const extName = typeof msg.extName === 'string' ? msg.extName : '';
				this.extensionRows = this.extensionRows.map((r) => ({
					...r,
					isPrimary: Boolean(extName) && r.extName.toLowerCase() === extName.toLowerCase(),
				}));
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'selectAllExtensions': {
				this.extensionRows = this.extensionRows.map((r) => ({ ...r, checked: true }));
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'deselectAllExtensions': {
				this.extensionRows = this.extensionRows.map((r) => ({ ...r, checked: false }));
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'selectOnlyNewExtensions': {
				this.extensionRows = this.extensionRows.map((r) => ({ ...r, checked: r.status === 'new' }));
				this.lastResult = undefined;
				this.postFullState();
				return;
			}
			case 'addManualExtension': {
				const extName = (typeof msg.extName === 'string' ? msg.extName : '').trim();
				if (!extName) {
					return;
				}
				this.allowOverwrite = false;
				this.lastResult = undefined;
				const exists = this.extensionRows.some((r) => r.extName.toLowerCase() === extName.toLowerCase());
				if (exists) {
					this.extensionRows = this.extensionRows.map((r) =>
						r.extName.toLowerCase() === extName.toLowerCase() ? { ...r, checked: true } : r
					);
				} else {
					const bp = this.mode === 'extensions' ? this.getSelectedBaseProject() : undefined;
					const layout =
						this.mode === 'extensions'
							? resolveExtensionTargetLayout(bp, this.customTargetDir)
							: {
									edtWorkspaceDir: this.computeConfigWorkspaceDir(),
									targetExtensionsDir:
										this.computeConfigWorkspaceDir() && this.deploymentLayout === 'grouped'
											? path.join(this.computeConfigWorkspaceDir(), 'cfe')
											: this.computeConfigWorkspaceDir(),
									deploymentLayout: this.deploymentLayout,
								};
					const newRow: InfobaseExtensionRow = {
						extName,
						projectName: this.currentPrefix() ? `${this.currentPrefix()}.${extName}` : extName,
						checked: true,
						manualProjectName: false,
						slug: suggestExtensionSlug(extName),
						status: 'new',
						manualEntry: true,
					};
					await this.refreshRegisteredProjectsCache();
					this.extensionRows = reclassifyExtensionRows({
						rows: [...this.extensionRows, newRow],
						basePrefix: this.currentPrefix(),
						deploymentLayout: layout.deploymentLayout,
						existingExtensionNames: bp?.existingExtensionNames,
						existingExtensionProjectNames: bp?.existingExtensionProjectNames,
						targetExtensionsDir: layout.targetExtensionsDir,
						edtWorkspaceDir: layout.edtWorkspaceDir,
						dirExists: dirExistsSync,
						isRegistered: (wsDir, projName) => this.isProjectRegisteredCached(wsDir, projName),
					});
				}
				this.postFullState();
				return;
			}
			case 'runImport': {
				await this.runImport(msg);
				return;
			}
			case 'cancelImport': {
				this.activeRunCts?.cancel();
				this.activeListCts?.cancel();
				return;
			}
			case 'postAction': {
				await this.handlePostAction(msg.action);
				return;
			}
			case 'close': {
				this.panel.dispose();
				return;
			}
		}
	}

	private async runImport(msg: PanelMessage): Promise<void> {
		if (this.running) {
			return;
		}
		if (!ensureWorkspaceTrusted('импорт из информационной базы 1С')) {
			return;
		}
		const ib = this.getSelectedInfobase();
		const validation =
			this.running || this.lastResult?.ok
				? { valid: !this.running, errors: [] as string[], warnings: [] as string[], conflicts: [] as string[] }
				: this.buildValidation();
		if (!ib || !validation.valid) {
			this.postFullState();
			return;
		}

		const ibUser = typeof msg.ibUser === 'string' ? msg.ibUser.trim() : this.credsState.ibUser;
		let ibPassword = typeof msg.ibPassword === 'string' ? msg.ibPassword : '';
		if (!ibPassword && this.context?.secrets) {
			ibPassword = (await resolveInfobasePassword(this.context.secrets, { id: ib.id, connect: ib.connect })) ?? '';
		}
		if (!ibPassword) {
			const resolved = await this.resolveSavedCredentialsState(ib, ibUser);
			ibPassword = resolved.password;
		}

		const cts = new vscode.CancellationTokenSource();
		this.activeRunCts = cts;
		this.running = true;
		this.lastResult = undefined;
		this.runLog = [];
		this.progressPhase = 'start';
		this.progressMessage = 'Подготовка…';
		this.progressPercent = 2;
		this.postFullState();

		const onProgress = (step: { phase: string; message: string; percent?: number }): void => {
			this.progressPhase = step.phase;
			this.progressMessage = step.message;
			if (typeof step.percent === 'number') {
				this.progressPercent = step.percent;
			}
			this.runLog.push(step.message);
			this.postFullState();
		};

		try {
			const selectedSpecs = this.extensionRows
				.filter((r) => r.checked)
				.map((r) => ({
					extName: r.extName,
					projectName: r.projectName.trim(),
					...(r.slug ? { slug: r.slug } : {}),
					...(r.isPrimary ? { isPrimary: true } : {}),
				}));

			if (this.mode === 'configuration') {
				if (this.baseDir.trim()) {
					void this.context?.globalState.update(LAST_PARENT_DIR_STATE_KEY, this.baseDir.trim());
				}
				const res = await executeCreateProjectFromInfobase({
					entry: { id: ib.id, name: ib.name, connect: ib.connect, version: ib.version, ibUser },
					creds: { user: ibUser, password: ibPassword },
					mode: this.workspaceMode,
					deploymentLayout: this.deploymentLayout,
					baseDir: this.baseDir.trim(),
					workspaceName: this.workspaceMode === 'newWorkspace' ? this.projectName.trim() : undefined,
					projectName: this.projectName.trim(),
					extensionSpecs: selectedSpecs,
					platformVersion: this.platformVersion !== 'auto' ? this.platformVersion : undefined,
					bindInfobaseAfterImport: this.bindInfobaseAfterImport,
					createStarterEnv: this.createStarterEnv,
					allowOverwrite: this.allowOverwrite,
					savePassword: msg.savePassword !== false,
					context: this.context,
					token: cts.token,
					onProgress,
				});

				if (res.ok && res.workspaceDir) {
					this.allowOverwrite = false;
					this.lastResult = {
						ok: true,
						mode: 'configuration',
						title: `Проект «${res.projectName ?? this.projectName}» создан`,
						detail:
							res.failedExtensions.length > 0
								? `Рабочая область: ${res.workspaceDir}. Импортировано расширений: ${res.importedExtensions.length}, ошибок: ${res.failedExtensions.length}.`
								: `Рабочая область: ${res.workspaceDir}. Расширений импортировано: ${res.importedExtensions.length}.`,
						openTargetDir: res.workspaceDir,
						edtWorkspaceDir: res.workspaceDir,
						projectDir: res.projectDir,
						importedCount: res.importedExtensions.length,
						failedExtensions: res.failedExtensions,
					};
					this.onImportCompleted?.();
					if (this.postAction === 'openInWindow') {
						await this.addFolderToCurrentWindow(res.workspaceDir);
					} else if (this.postAction === 'openInNewWindow') {
						await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(res.workspaceDir), true);
					}
				} else {
					this.lastResult = {
						ok: false,
						mode: 'configuration',
						title: res.cancelled ? 'Операция отменена' : 'Не удалось создать проект',
						detail: res.error ?? (res.cancelled ? 'Импорт отменён пользователем.' : 'Неизвестная ошибка.'),
						importedCount: res.importedExtensions.length,
						failedExtensions: res.failedExtensions,
					};
				}
			} else {
				const bp = this.getSelectedBaseProject();
				const plan = planEdtExtensionsImport({
					baseProject: bp,
					customTargetDir: this.customTargetDir,
					runtimeVersion: this.platformVersion !== 'auto' ? this.platformVersion : undefined,
					selectedExtensions: selectedSpecs,
				});
				const res = await executeImportExtensionsFromInfobase({
					entry: { id: ib.id, name: ib.name, connect: ib.connect, version: ib.version, ibUser },
					creds: { user: ibUser, password: ibPassword },
					plan,
					platformVersion: this.platformVersion !== 'auto' ? this.platformVersion : undefined,
					allowOverwrite: this.allowOverwrite,
					refreshMetadataAfterImport: this.refreshMetadataAfterImport,
					savePassword: msg.savePassword !== false,
					context: this.context,
					token: cts.token,
					onProgress,
				});

				if (res.ok) {
					this.allowOverwrite = false;
					const targetLabel = bp ? `в «${bp.name}»` : 'как независимые проекты';
					this.lastResult = {
						ok: true,
						mode: 'extensions',
						title: `Импортировано расширений: ${res.importedExtensions.length} (${targetLabel})`,
						detail:
							res.failedExtensions.length > 0
								? `Рабочая область: ${res.edtWorkspaceDir}. Ошибок: ${res.failedExtensions.length}.`
								: `Каталог: ${plan.targetExtensionsDir}`,
						openTargetDir: plan.baseSolutionRoot ?? res.edtWorkspaceDir,
						edtWorkspaceDir: res.edtWorkspaceDir,
						projectDir: res.importedExtensions[0]?.projectDir,
						importedCount: res.importedExtensions.length,
						failedExtensions: res.failedExtensions,
					};
					this.onImportCompleted?.();
					this.baseProjects = await this.loadBaseProjectOptions();
					await this.refreshRegisteredProjectsCache();
					this.reclassifyCurrentRows(false);
				} else {
					this.lastResult = {
						ok: false,
						mode: 'extensions',
						title: res.cancelled ? 'Операция отменена' : 'Ошибка импорта расширений',
						detail: res.error ?? (res.cancelled ? 'Импорт отменён пользователем.' : 'Неизвестная ошибка.'),
						importedCount: res.importedExtensions.length,
						failedExtensions: res.failedExtensions,
					};
				}
			}
		} catch (err) {
			log.error(`ошибка выполнения мастера импорта ИБ: ${err instanceof Error ? err.message : String(err)}`);
			this.lastResult = {
				ok: false,
				mode: this.mode,
				title: 'Непредвиденная ошибка импорта',
				detail: err instanceof Error ? err.message : String(err),
				importedCount: 0,
				failedExtensions: [],
			};
		} finally {
			this.running = false;
			if (this.activeRunCts === cts) {
				this.activeRunCts.dispose();
				this.activeRunCts = undefined;
			}
			this.postFullState();
		}
	}

	private async addFolderToCurrentWindow(dir: string): Promise<void> {
		await openFolderInCurrentWindowClean(dir);
	}

	private async handlePostAction(action: PanelMessage['action']): Promise<void> {
		const result = this.lastResult;
		if (!result?.ok || !action) {
			return;
		}
		const target = result.openTargetDir ?? result.edtWorkspaceDir;
		if (!target) {
			return;
		}
		switch (action) {
			case 'openInCurrentWindow':
				await this.addFolderToCurrentWindow(target);
				return;
			case 'openInNewWindow':
				await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target), true);
				return;
			case 'revealInExplorer':
				await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.projectDir ?? target));
				return;
			case 'openInEdt': {
				if (!ensureWorkspaceTrusted('запуск 1С:EDT')) {
					return;
				}
				const installation = resolveEdt(readEdtSettings(target));
				if (!installation?.gui) {
					void vscode.window.showErrorMessage(
						'Графический клиент 1С:EDT не найден. Проверьте настройку «1c-agy-tools.edt.path».'
					);
					return;
				}
				const wsDir = result.edtWorkspaceDir ?? target;
				const task = createPlatformTask({
					name: `EDT ${installation.version}`,
					command: buildProcessCommand(installation.gui, ['-data', wsDir]),
					cwd: wsDir,
					definition: edtEditorTaskDefinition(wsDir),
				});
				await vscode.tasks.executeTask(task);
				return;
			}
			case 'compareWithCurrent': {
				const projDir = result.projectDir ?? target;
				const active = currentRoot();
				const hasOther = Boolean(active) && !samePath(active!, projDir) && !samePath(active!, target);
				const args: CompareOpenArgs = hasOther
					? {
							mode: 'twoWay',
							main: { kind: 'workspaceProject', target: active!, label: path.basename(active!) },
							other: { kind: 'fileSystem', target: projDir, label: path.basename(projDir) },
						}
					: {
							mode: 'twoWay',
							main: { kind: 'fileSystem', target: projDir, label: path.basename(projDir) },
						};
				await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, args);
				return;
			}
			case 'openControlCenter': {
				await this.addFolderToCurrentWindow(target);
				await vscode.commands.executeCommand('1c-agy-tools.agy.openControlCenter');
				return;
			}
		}
	}
}
