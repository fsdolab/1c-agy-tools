/**
 * Панель управления и графический интерфейс «1C: AGY Фабрика & Настройка»
 * для конфигурирования `.env`, индексатора 1C:EDT, RAG-базы pgvector (Docker + .venv),
 * тестирования (Vanessa Automation 1.2.043.1 + VanessaExt), Языка 1С:Элемент Скрипт,
 * интеграции 1С:СППР и установки плагина `1c-agy-plugin` в Antigravity IDE.
 * @module agyControlCenterProvider
 */

import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { globSync } from 'glob';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { defaultExecutorCandidates } from '../../shared/elementScriptCore';
import { bundledSbslScriptPath, resolveProjectElementExecutor, runElementScript } from '../../shared/elementScriptRunner';
import { logger } from '../../shared/runtime/structuredLogger';
import { agyUiCssUri, agyUiThemeHtmlAttrs, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { configurationWriteTarget } from '../../shared/workspace/projectContextAdapter';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import { resolveAgyVenvDir, resolveConfiguredFileOrDir } from '../../shared/sharedStorageCore';
import {
	cachedVanessaAutomationPath,
	cachedVanessaAutomationTag,
	cachedVanessaExtPath,
	downloadVanessaAutomation,
	downloadVanessaExt,
	PINNED_VANESSA_TAG,
} from '../../shared/vanessaComponent';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import {
	currentRoot,
	onDidChangeCurrentProject,
	projectOf,
} from '../../shared/workspace/activeProjectState';
import { openFolderInCurrentWindowClean } from '../../shared/workspace/projectContextAdapter';
import { readSpprSettings } from '../sppr/spprFeature';
import { RepoSyncService, type RepoSyncSettings } from '../repoSync/repoSyncFeature';
import {
	generateIgnoreFileContent,
	getSystemPythonCandidates,
	getVenvPythonPath,
	installBundledAgyPlugin,
	parseAndMergeDotEnv,
	resolveAntigravityPluginDir,
	resolvePythonVenvPackages,
	writeActiveProjectEnvPointer,
} from './agyCore';
import {
	evaluateOptionalModules,
	normalizeOptionalModuleMode,
	type OptionalModuleMode,
	type OptionalModulesStateMap,
} from './moduleAvailability';
import {
	executeFlatToGroupedMigration,
	inspectProjectStructure,
	planFlatToGroupedMigration,
	type DetectedProjectExtension,
	type ProjectDeploymentLayout,
	type ProjectStructureSnapshot,
} from './projectExtensionsCore';
import { GitlabProvisionService, type LocalRunnerStatus } from '../gitlab/gitlabProvisionService';
import { normalizeGitlabGroupPath, type GitlabPipelineSummary } from '../gitlab/gitlabApiCore';
import {
	buildGitlabRepoPlan,
	DEFAULT_GITLAB_RUNNER_DIR,
	DEFAULT_GITLAB_RUNNER_TAG,
	DEFAULT_GITLAB_RUNNER_URL,
	type GitlabClonePlanItem,
	type GitlabRemoteProtocol,
	type GitlabRepoSpec,
} from '../gitlab/gitlabProjectCore';

const log = logger.scope('agy');

interface ProcessRunOutput {
	exitCode: number;
	stdout: string;
	stderr: string;
}

interface ControlCenterState {
	projectRoot: string;
	envExists: boolean;
	env: Record<string, string>;
	status: {
		venvReady: boolean;
		venvPythonPath: string;
		pluginInstalled: boolean;
		pluginTargetDir: string;
		executorPath: string;
		executorHint: string;
		vanessaTag: string;
		vanessaCached: boolean;
		vanessaExtCached: boolean;
		dockerStatus: string;
	};
	settings: {
		vanessaRunner: string;
		useVanessaExt: boolean;
		elementPath: string;
		spprEnabled: boolean;
		spprExchangePath: string;
		moduleRag: OptionalModuleMode;
		moduleTechlogCh: OptionalModuleMode;
		moduleDataConnector: OptionalModuleMode;
		moduleRepoSync: OptionalModuleMode;
		moduleRuntime: OptionalModuleMode;
		agyPluginPath: string;
	};
	modules: OptionalModulesStateMap;
	repoSync: RepoSyncSettings;
	structure: ProjectStructureSnapshot;
	gitlab: {
		url: string;
		groupPath: string;
		protocol: GitlabRemoteProtocol;
		hasToken: boolean;
		repoPlan: GitlabRepoSpec[];
		latestPipeline?: GitlabPipelineSummary;
		runnerStatus: LocalRunnerStatus;
	};
}

type WebviewIncomingMessage =
	| { type: 'ready' }
	| { type: 'openCreateFromIb' }
	| { type: 'copyText'; text: string; label?: string }
	| { type: 'selectPrimaryExtension'; ext: DetectedProjectExtension | null }
	| { type: 'migrateLayoutToGrouped' }
	| { type: 'gitlabRefreshPlan'; env?: Record<string, string> }
	| { type: 'gitlabSave'; env?: Record<string, string>; token?: string }
	| { type: 'gitlabCheck'; gitlabUrl: string; groupPath: string; protocol: GitlabRemoteProtocol; token?: string }
	| { type: 'gitlabTriggerPipeline' }
	| {
			type: 'gitlabProvision';
			gitlabUrl: string;
			groupPath: string;
			protocol: GitlabRemoteProtocol;
			layout: ProjectDeploymentLayout;
			token?: string;
			repos: GitlabRepoSpec[];
			pushVariables: boolean;
			initialCommitAndPush: boolean;
			createSchedule: boolean;
			createRunnerToken: boolean;
			runnerTag?: string;
			targetBranch?: string;
	  }
	| { type: 'gitlabDiscoverImport'; gitlabUrl: string; groupPath: string; protocol: GitlabRemoteProtocol; token?: string }
	| {
			type: 'gitlabImport';
			gitlabUrl: string;
			groupPath: string;
			protocol: GitlabRemoteProtocol;
			layout: ProjectDeploymentLayout;
			targetDir: string;
			projectPrefix?: string;
			items: GitlabClonePlanItem[];
			token?: string;
	  }
	| { type: 'gitlabCreateRunnerToken'; gitlabUrl: string; groupPath: string; runnerTag: string; token?: string }
	| { type: 'runnerCheck'; runnerDir: string }
	| { type: 'runnerDownload'; runnerDir: string; downloadUrl: string }
	| { type: 'runnerWriteScript'; runnerDir: string; downloadUrl: string; gitlabUrl: string; runnerToken: string; runnerTag: string }
	| { type: 'runnerLaunchElevated'; runnerDir: string; downloadUrl: string; gitlabUrl: string; runnerToken: string; runnerTag: string; scriptPath?: string }
	| { type: 'ready' }
	| { type: 'pickFolder'; targetField: string }
	| { type: 'pickFile'; targetField: string; filters?: Record<string, string[]> }
	| { type: 'saveEnv'; env: Record<string, string>; settings?: Partial<ControlCenterState['settings']> }
	| { type: 'generateIgnores'; env: Record<string, string> }
	| { type: 'syncEdtDocs'; env?: Record<string, string> }
	| { type: 'setupPythonEnv' }
	| { type: 'startRagDocker'; env?: Record<string, string> }
	| { type: 'initRagDb'; env?: Record<string, string> }
	| { type: 'loadRagKb'; env?: Record<string, string> }
	| { type: 'queryRag'; query: string }
	| { type: 'installPlugin'; env?: Record<string, string>; settings?: Partial<ControlCenterState['settings']> }
	| { type: 'testDataIb'; env?: Record<string, string> }
	| { type: 'testTechlogCh'; env?: Record<string, string> }
	| { type: 'testRuntime1c'; env?: Record<string, string>; settings?: Partial<ControlCenterState['settings']> }
	| { type: 'buildDataConnectorCfe' }
	| { type: 'downloadVanessa' }
	| { type: 'spprImport' }
	| { type: 'spprExport' }
	| { type: 'spprSyncAll' }
	| { type: 'runElementScript'; scriptName: 'edt_automation.sbsl' | 'vanessa_runner.sbsl' | 'sppr_bridge.sbsl' | 'custom' }
	| { type: 'saveRepoSync'; repoSync: Partial<RepoSyncSettings>; ibPassword?: string; repoPassword?: string }
	| { type: 'repoSyncUpdateIb'; repoSync: Partial<RepoSyncSettings>; ibPassword?: string; repoPassword?: string }
	| { type: 'repoSyncDumpEdt'; repoSync: Partial<RepoSyncSettings>; ibPassword?: string; repoPassword?: string }
	| { type: 'repoSyncFull'; repoSync: Partial<RepoSyncSettings>; ibPassword?: string; repoPassword?: string }
	| { type: 'repoSyncGenCi'; repoSync: Partial<RepoSyncSettings>; ibPassword?: string; repoPassword?: string };

function runChildProcess(
	command: string,
	args: readonly string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv; onOutput?: (chunk: string) => void; timeoutMs?: number } = {}
): Promise<ProcessRunOutput> {
	return new Promise((resolve, reject) => {
		const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
		const child = spawn(command, [...args], {
			cwd: options.cwd,
			env: options.env ?? process.env,
			shell: isCmd,
			windowsHide: true,
		});

		let stdout = '';
		let stderr = '';
		const timer = options.timeoutMs
			? setTimeout(() => {
				try {
					child.kill();
				} catch {
					// ignore
				}
			}, options.timeoutMs)
			: undefined;
		child.stdout?.on('data', (chunk: Buffer) => {
			const text = chunk.toString('utf8');
			stdout += text;
			options.onOutput?.(text);
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			const text = chunk.toString('utf8');
			stderr += text;
			options.onOutput?.(text);
		});
		child.on('error', (err) => {
			if (timer) {
				clearTimeout(timer);
			}
			reject(err);
		});
		child.on('close', (code) => {
			if (timer) {
				clearTimeout(timer);
			}
			resolve({ exitCode: code ?? 1, stdout, stderr });
		});
	});
}

function getWorkspaceRootFallback(): string | undefined {
	const current = currentRoot();
	if (current) {
		return current;
	}
	const activeUri = vscode.window.activeTextEditor?.document.uri;
	if (activeUri) {
		const byEditor = projectOf(activeUri);
		if (byEditor) {
			return byEditor;
		}
		const folderOfActive = vscode.workspace.getWorkspaceFolder(activeUri);
		if (folderOfActive) {
			return folderOfActive.uri.fsPath;
		}
	}
	const folders = vscode.workspace.workspaceFolders ?? [];
	for (const folder of folders) {
		const root = folder.uri.fsPath;
		if (
			fssync.existsSync(path.join(root, '.env')) ||
			fssync.existsSync(path.join(root, 'src', 'Configuration', 'Configuration.mdo')) ||
			fssync.existsSync(path.join(root, 'Configuration', 'Configuration.mdo')) ||
			fssync.existsSync(path.join(root, 'DT-INF', 'PROJECT.PMF'))
		) {
			return root;
		}
	}
	for (const folder of folders) {
		return folder.uri.fsPath;
	}
	return undefined;
}

function detectDefaultEdtSrc(root: string): string {
	const direct = path.join(root, 'src', 'Configuration', 'Configuration.mdo');
	if (fssync.existsSync(direct)) {
		return './src';
	}
	const rootMdo = path.join(root, 'Configuration', 'Configuration.mdo');
	if (fssync.existsSync(rootMdo)) {
		return '.';
	}
	const hits = globSync('**/Configuration/Configuration.mdo', {
		cwd: root,
		ignore: ['**/node_modules/**', '**/.git/**', '**/build/**', '**/docs/**'],
	});
	const mainHit = hits.find((rel) => {
		try {
			const head = fssync.readFileSync(path.join(root, rel), 'utf8').slice(0, 4096);
			return !head.includes('<configurationExtensionPurpose>') && !head.includes('<objectBelonging>Adopted</objectBelonging>');
		} catch {
			return false;
		}
	});
	const chosen = mainHit ?? hits[0];
	if (chosen) {
		const relDir = path.dirname(path.dirname(chosen)).replace(/\\/g, '/');
		return relDir === '.' ? '.' : `./${relDir}`;
	}
	return './src';
}

export class AgyControlCenterProvider {
	private panel: vscode.WebviewPanel | undefined;
	private themeSubscription: vscode.Disposable | undefined;
	private projectChangeSubscription: vscode.Disposable | undefined;
	private pendingTabActivation: { tab: string; scrollToId?: string } | undefined;

	constructor(private readonly context: vscode.ExtensionContext) {}

	public async openPanel(initialTab?: string, scrollToId?: string): Promise<void> {
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.One);
			await this.postState();
			if (initialTab) {
				void this.panel.webview.postMessage({ type: 'activateTab', tab: initialTab, scrollToId });
			}
			return;
		}
		this.pendingTabActivation = initialTab ? { tab: initialTab, scrollToId } : undefined;

		this.panel = vscode.window.createWebviewPanel(
			'1cAgyTools.agyControlCenter',
			'1C: AGY Фабрика & Настройка',
			vscode.ViewColumn.One,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview')],
			}
		);

		this.themeSubscription?.dispose();
		this.themeSubscription = onDidChangeAnyTheme((uiTheme) => {
			void this.panel?.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});

		this.projectChangeSubscription?.dispose();
		this.projectChangeSubscription = onDidChangeCurrentProject(() => {
			void this.postState();
		});

		this.panel.onDidDispose(() => {
			this.themeSubscription?.dispose();
			this.themeSubscription = undefined;
			this.projectChangeSubscription?.dispose();
			this.projectChangeSubscription = undefined;
			this.panel = undefined;
		});

		this.panel.webview.onDidReceiveMessage((msg: WebviewIncomingMessage) => {
			void this.handleMessage(msg);
		});

		const nonce = crypto.randomBytes(16).toString('hex');
		const uiTheme = readAgyUiThemeConfig();
		const cssUri = this.panel.webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'agy-control-center.css')
		).toString();
		const jsUri = this.panel.webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'agy-control-center.js')
		).toString();
		const template = await loadWebviewTemplate(this.context.extensionUri, 'agy-control-center.html');
		this.panel.webview.html = fillWebviewTemplate(template, {
			NONCE: nonce,
			CSP_SOURCE: this.panel.webview.cspSource,
			AGY_UI_CSS_URI: agyUiCssUri(this.panel.webview, this.context.extensionUri),
			CSS_URI: cssUri,
			JS_URI: jsUri,
			AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
			PINNED_VANESSA_TAG,
		});
	}

	private postLog(text: string, level: 'info' | 'warn' | 'error' = 'info'): void {
		const trimmed = text.trimEnd();
		if (trimmed) {
			if (level === 'error') {
				log.error(trimmed);
			} else if (level === 'warn') {
				log.warn(trimmed);
			} else {
				log.info(trimmed);
			}
		}
		void this.panel?.webview.postMessage({ type: 'log', level, text });
	}

	private getVenvDir(): string {
		const isRealIde =
			this.context.extensionMode === vscode.ExtensionMode.Production ||
			this.context.extensionMode === vscode.ExtensionMode.Development;
		return resolveAgyVenvDir(this.context.globalStorageUri.fsPath, { isTestMode: !isRealIde });
	}

	private getPreferredPython(): { command: string; isVenv: boolean } {
		const venvPy = getVenvPythonPath(this.getVenvDir());
		if (fssync.existsSync(venvPy)) {
			return { command: venvPy, isVenv: true };
		}
		return { command: getSystemPythonCandidates()[0], isVenv: false };
	}

	private getProjectEnvPath(root?: string): string | undefined {
		return root ? path.join(root, '.env') : undefined;
	}

	private buildPythonEnv(root?: string): NodeJS.ProcessEnv {
		const envPath = this.getProjectEnvPath(root);
		const extra: NodeJS.ProcessEnv = {
			...process.env,
			PYTHONIOENCODING: 'utf-8',
		};
		if (envPath && fssync.existsSync(envPath)) {
			extra.AGY_PROJECT_ENV = envPath;
			extra.ENV_FILE = envPath;
		}
		return extra;
	}

	private async readProjectEnv(root: string): Promise<{ exists: boolean; values: Record<string, string> }> {
		const envPath = path.join(root, '.env');
		const exists = fssync.existsSync(envPath);
		let raw = new Map<string, string>();
		if (exists) {
			try {
				raw = parseDotEnv(await fs.readFile(envPath, 'utf8'));
			} catch {
				raw = new Map<string, string>();
			}
		}
		const detectedSrc = detectDefaultEdtSrc(root);
		return {
			exists,
			values: {
				PROJECT_PREFIX: raw.get('PROJECT_PREFIX') ?? '',
				EDT_PROJECT_SRC: raw.get('EDT_PROJECT_SRC') ?? detectedSrc,
				EDT_OUTPUT_DIR: raw.get('EDT_OUTPUT_DIR') ?? './docs/metadata',
				EDT_EXT_SRC: raw.get('EDT_EXT_SRC') ?? '',
				EDT_EXT_OUTPUT_DIR: raw.get('EDT_EXT_OUTPUT_DIR') ?? './docs/metadata_ext',
				KB_1C_ROOT: raw.get('KB_1C_ROOT') ?? raw.get('1C_KB_ROOT') ?? './knowledge_base',
				SPPR_EXCHANGE_DIR: raw.get('SPPR_EXCHANGE_DIR') ?? './sppr',
				ELEMENT_EXECUTOR_PATH: raw.get('ELEMENT_EXECUTOR_PATH') ?? '',
				VANESSA_AUTOMATION_EPF: raw.get('VANESSA_AUTOMATION_EPF') ?? '',
				VANESSA_EXT_PATH: raw.get('VANESSA_EXT_PATH') ?? '',
				PGHOST: raw.get('PGHOST') ?? 'localhost',
				PGPORT: raw.get('PGPORT') ?? '5433',
				PGDATABASE: raw.get('PGDATABASE') ?? 'rag_1c_db',
				PGUSER: raw.get('PGUSER') ?? 'postgres',
				PGPASSWORD: raw.get('PGPASSWORD') ?? '',
				DATA_IB_URL: raw.get('DATA_IB_URL') ?? '',
				DATA_IB_USER: raw.get('DATA_IB_USER') ?? '',
				DATA_IB_PASSWORD: raw.get('DATA_IB_PASSWORD') ?? '',
				DATA_IB_ANONYMIZE: raw.get('DATA_IB_ANONYMIZE') ?? 'false',
				DATA_IB_ANONYMIZE_NER: raw.get('DATA_IB_ANONYMIZE_NER') ?? 'false',
				DATA_IB_TIMEOUT: raw.get('DATA_IB_TIMEOUT') ?? '30',
				TECHLOG_CH_URL: raw.get('TECHLOG_CH_URL') ?? '',
				TECHLOG_CH_USER: raw.get('TECHLOG_CH_USER') ?? 'default',
				TECHLOG_CH_PASSWORD: raw.get('TECHLOG_CH_PASSWORD') ?? '',
				TECHLOG_CH_DATABASE: raw.get('TECHLOG_CH_DATABASE') ?? 'techlog',
				TECHLOG_CH_TIMEOUT: raw.get('TECHLOG_CH_TIMEOUT') ?? '15',
				TECHLOG_CH_PROCESS_NAME: raw.get('TECHLOG_CH_PROCESS_NAME') ?? '',
				TECHLOG_REPORTS_DIR: raw.get('TECHLOG_REPORTS_DIR') ?? './reports/techlog',
				TECHLOG_ALL_REPORTS_DIR: raw.get('TECHLOG_ALL_REPORTS_DIR') ?? '',
				DEV_IB_CONNECTION: raw.get('DEV_IB_CONNECTION') ?? '',
				DEV_IB_USER: raw.get('DEV_IB_USER') ?? '',
				DEV_IB_PASSWORD: raw.get('DEV_IB_PASSWORD') ?? '',
				ONEC_BIN_PATH: raw.get('ONEC_BIN_PATH') ?? '',
				EDT_CLI_PATH: raw.get('EDT_CLI_PATH') ?? '',
				PROTECTED_IB_PATTERNS: raw.get('PROTECTED_IB_PATTERNS') ?? '',
				RUNTIME_1C_ALLOWED_DBS: raw.get('RUNTIME_1C_ALLOWED_DBS') ?? '',
				RUNTIME_1C_EDT_PERSISTENT: raw.get('RUNTIME_1C_EDT_PERSISTENT') ?? 'true',
				YAXUNIT_CONFIG_PATH: raw.get('YAXUNIT_CONFIG_PATH') ?? '',
				PROJECT_LAYOUT: raw.get('PROJECT_LAYOUT') ?? 'grouped',
				GITLAB_URL: raw.get('GITLAB_URL') ?? '',
				GITLAB_GROUP_PATH: raw.get('GITLAB_GROUP_PATH') ?? '',
				GITLAB_REMOTE_PROTOCOL: raw.get('GITLAB_REMOTE_PROTOCOL') ?? 'ssh',
				GITLAB_RUNNER_DIR: raw.get('GITLAB_RUNNER_DIR') ?? DEFAULT_GITLAB_RUNNER_DIR,
				GITLAB_RUNNER_TAG: raw.get('GITLAB_RUNNER_TAG') ?? DEFAULT_GITLAB_RUNNER_TAG,
				GITLAB_RUNNER_DOWNLOAD_URL: raw.get('GITLAB_RUNNER_DOWNLOAD_URL') ?? DEFAULT_GITLAB_RUNNER_URL,
			},
		};
	}

	private async saveProjectEnv(root: string, updates: Record<string, string>): Promise<void> {
		const envPath = path.join(root, '.env');
		let existingText = '';
		if (fssync.existsSync(envPath)) {
			existingText = await fs.readFile(envPath, 'utf8');
		}
		const mergedUpdates: Record<string, string> = {
			...updates,
			...(updates.KB_1C_ROOT !== undefined ? { '1C_KB_ROOT': updates.KB_1C_ROOT } : {}),
			...(updates.GITLAB_GROUP_PATH !== undefined ? { GITLAB_GROUP_PATH: normalizeGitlabGroupPath(updates.GITLAB_GROUP_PATH) } : {}),
		};
		const nextText = parseAndMergeDotEnv(existingText, mergedUpdates);
		await fs.writeFile(envPath, nextText, 'utf8');
		await writeActiveProjectEnvPointer(root).catch(() => false);
	}

	private async saveExtensionSettings(root: string | undefined, settings?: Partial<ControlCenterState['settings']>): Promise<void> {
		if (!settings) {
			return;
		}
		const config = projectConfiguration(root);
		const target = root ? configurationWriteTarget(root) : vscode.ConfigurationTarget.Global;

		if (settings.vanessaRunner !== undefined) {
			await config.update('test.vanessa.runner', settings.vanessaRunner, target);
		}
		if (settings.useVanessaExt !== undefined) {
			await config.update('test.vanessa.useVanessaExt', settings.useVanessaExt, target);
		}
		if (settings.elementPath !== undefined) {
			await config.update('element.path', settings.elementPath, target);
		}
		if (settings.spprEnabled !== undefined) {
			await config.update('sppr.enabled', settings.spprEnabled, target);
		}
		if (settings.spprExchangePath !== undefined) {
			await config.update('sppr.path.exchange', settings.spprExchangePath, target);
		}
		if (settings.moduleRag !== undefined) {
			await config.update('modules.rag.enabled', normalizeOptionalModuleMode(settings.moduleRag), target);
		}
		if (settings.moduleTechlogCh !== undefined) {
			await config.update('modules.techlogCh.enabled', normalizeOptionalModuleMode(settings.moduleTechlogCh), target);
		}
		if (settings.moduleDataConnector !== undefined) {
			await config.update('modules.dataConnector.enabled', normalizeOptionalModuleMode(settings.moduleDataConnector), target);
		}
		if (settings.moduleRepoSync !== undefined) {
			await config.update('modules.repoSync.enabled', normalizeOptionalModuleMode(settings.moduleRepoSync), target);
		}
		if (settings.moduleRuntime !== undefined) {
			await config.update('modules.runtime.enabled', normalizeOptionalModuleMode(settings.moduleRuntime), target);
		}
		if (settings.agyPluginPath !== undefined) {
			await config.update('modules.agyPlugin.path', settings.agyPluginPath.trim(), target);
		}
	}

	private readModuleModes(root: string | undefined): {
		rag: OptionalModuleMode;
		techlogCh: OptionalModuleMode;
		dataConnector: OptionalModuleMode;
		repoSync: OptionalModuleMode;
		runtime: OptionalModuleMode;
		agyPluginPath: string;
	} {
		const config = projectConfiguration(root);
		return {
			rag: normalizeOptionalModuleMode(config.get<string>('modules.rag.enabled', 'auto')),
			techlogCh: normalizeOptionalModuleMode(config.get<string>('modules.techlogCh.enabled', 'auto')),
			dataConnector: normalizeOptionalModuleMode(config.get<string>('modules.dataConnector.enabled', 'auto')),
			repoSync: normalizeOptionalModuleMode(config.get<string>('modules.repoSync.enabled', 'auto')),
			runtime: normalizeOptionalModuleMode(config.get<string>('modules.runtime.enabled', 'auto')),
			agyPluginPath: config.get<string>('modules.agyPlugin.path', '').trim(),
		};
	}

	private async collectState(): Promise<ControlCenterState> {
		const root = getWorkspaceRootFallback() ?? process.cwd();
		const envData = await this.readProjectEnv(root);
		const venvPy = getVenvPythonPath(this.getVenvDir());
		const pluginDir = resolveAntigravityPluginDir();
		const pluginInstalled = fssync.existsSync(path.join(pluginDir, 'plugin.json'));
		const executorPath = resolveProjectElementExecutor(root) ?? '';
		const config = projectConfiguration(root);
		const vaConfigured =
			resolveConfiguredFileOrDir(config.get<string>('components.path.vanessaAutomation', ''), root) ??
			resolveConfiguredFileOrDir(envData.values.VANESSA_AUTOMATION_EPF, root);
		const extConfigured =
			resolveConfiguredFileOrDir(config.get<string>('components.path.vanessaExt', ''), root) ??
			resolveConfiguredFileOrDir(envData.values.VANESSA_EXT_PATH, root);

		const vaCached = Boolean(await cachedVanessaAutomationPath(this.context)) || Boolean(vaConfigured);
		const vaTag = (await cachedVanessaAutomationTag(this.context)) ?? PINNED_VANESSA_TAG;
		const extCached = Boolean(await cachedVanessaExtPath(this.context)) || Boolean(extConfigured);

		const sppr = readSpprSettings(root);
		const repoSyncService = new RepoSyncService(this.context);
		const repoSync = await repoSyncService.readSettings(root);
		const moduleModes = this.readModuleModes(root);
		const envForModules: Record<string, string | undefined> = {
			...envData.values,
			SYNC_IB_CONNECTION: repoSync.ibConnection,
			SYNC_REPO_CFG_URL: repoSync.repoCfgUrl,
			SYNC_REPO_EXT_URL: repoSync.repoExtUrl,
			SYNC_TARGET_BRANCH: repoSync.targetBranch,
		};
		const modules = evaluateOptionalModules(moduleModes, envForModules);

		let dockerStatus = modules.rag.status === 'disabled' ? 'Отключён (RAG выключен)' : 'Не проверялся';
		if (modules.rag.status !== 'disabled') {
			try {
				const res = await runChildProcess('docker', ['ps', '-a', '--filter', 'name=pg-rag-18', '--format', '{{.Status}}'], { cwd: root });
				if (res.exitCode === 0) {
					dockerStatus = res.stdout.trim() || 'Контейнер pg-rag-18 не создан (опционально)';
				} else {
					dockerStatus = 'Docker недоступен (опционально)';
				}
			} catch {
				dockerStatus = 'Docker CLI не найден (опционально)';
			}
		}

		const envForInspection: Record<string, string> = {
			...envData.values,
			SYNC_IB_CONNECTION: repoSync.ibConnection,
			SYNC_CFG_EDT_DIR: repoSync.cfgEdtDir,
			SYNC_EXT_EDT_DIR: repoSync.extEdtDir,
		};
		const structure = inspectProjectStructure(root, envForInspection, {
			elementPath: config.get<string>('element.path', ''),
		});
		const effectiveLayout: ProjectDeploymentLayout =
			envData.values.PROJECT_LAYOUT === 'flat'
				? 'flat'
				: envData.values.PROJECT_LAYOUT === 'grouped'
					? 'grouped'
					: (structure.detectedLayout === 'flat' ? 'flat' : 'grouped');
		const glProtocol: GitlabRemoteProtocol = envData.values.GITLAB_REMOTE_PROTOCOL === 'http' ? 'http' : 'ssh';
		const glService = new GitlabProvisionService(this.context);
		const glUrl = envData.values.GITLAB_URL || '';
		const glGroup = envData.values.GITLAB_GROUP_PATH || '';
		const glHasToken = await glService.hasSavedToken(root, glUrl);
		let glRepoPlan: GitlabRepoSpec[] = [];
		if (glUrl.trim()) {
			try {
				glRepoPlan = buildGitlabRepoPlan({
					baseUrl: glUrl,
					groupPath: glGroup || path.basename(root).toLowerCase(),
					protocol: glProtocol,
					layout: effectiveLayout,
					projectSlug: (structure.configName || path.basename(root)).toLowerCase(),
					configProjectDirRel: structure.configProjectDirRel,
					extensions: structure.extensions,
				});
			} catch {
				glRepoPlan = [];
			}
		}
		const runnerStatus = await glService.inspectLocalRunner(envData.values.GITLAB_RUNNER_DIR || DEFAULT_GITLAB_RUNNER_DIR);
		const latestPipeline = glHasToken && glUrl && glGroup
			? await glService.getLatestPipelineStatus(root, glUrl, glGroup)
			: undefined;

		return {
			projectRoot: root,
			envExists: envData.exists,
			env: envData.values,
			status: {
				venvReady: fssync.existsSync(venvPy),
				venvPythonPath: venvPy,
				pluginInstalled,
				pluginTargetDir: pluginDir,
				executorPath,
				executorHint: defaultExecutorCandidates()[0] ?? '',
				vanessaTag: vaTag,
				vanessaCached: vaCached,
				vanessaExtCached: extCached,
				dockerStatus,
			},
			settings: {
				vanessaRunner: config.get<string>('test.vanessa.runner', 'direct'),
				useVanessaExt: config.get<boolean>('test.vanessa.useVanessaExt', true),
				elementPath: config.get<string>('element.path', ''),
				spprEnabled: sppr.enabled,
				spprExchangePath: config.get<string>('sppr.path.exchange', envData.values.SPPR_EXCHANGE_DIR || './sppr'),
				moduleRag: moduleModes.rag,
				moduleTechlogCh: moduleModes.techlogCh,
				moduleDataConnector: moduleModes.dataConnector,
				moduleRepoSync: moduleModes.repoSync,
				moduleRuntime: moduleModes.runtime,
				agyPluginPath: moduleModes.agyPluginPath,
			},
			modules,
			repoSync,
			structure,
			gitlab: {
				url: glUrl,
				groupPath: glGroup,
				protocol: glProtocol,
				hasToken: glHasToken,
				repoPlan: glRepoPlan,
				...(latestPipeline ? { latestPipeline } : {}),
				runnerStatus,
			},
		};
	}

	public async postState(): Promise<void> {
		if (!this.panel) {
			return;
		}
		const state = await this.collectState();
		if (state.projectRoot && state.envExists) {
			void writeActiveProjectEnvPointer(state.projectRoot).catch(() => false);
		}
		void this.panel.webview.postMessage({ type: 'state', state });
	}

	private async handleMessage(msg: WebviewIncomingMessage): Promise<void> {
		const root = getWorkspaceRootFallback();
		switch (msg.type) {
			case 'ready':
				await this.postState();
				if (this.pendingTabActivation) {
					const act = this.pendingTabActivation;
					this.pendingTabActivation = undefined;
					void this.panel?.webview.postMessage({ type: 'activateTab', tab: act.tab, scrollToId: act.scrollToId });
				}
				break;

			case 'openCreateFromIb':
				await vscode.commands.executeCommand('1c-agy-tools.infobaseList.createProject');
				break;

			case 'copyText':
				await vscode.env.clipboard.writeText(msg.text || '');
				notifyQuiet(msg.label || 'Скопировано в буфер обмена');
				break;

			case 'selectPrimaryExtension': {
				if (!root) {
					return;
				}
				if (msg.ext) {
					await this.saveProjectEnv(root, {
						EDT_EXT_SRC: msg.ext.srcDirRel,
						SYNC_REPO_EXT_NAME: msg.ext.name,
						SYNC_EXT_EDT_DIR: msg.ext.projectDirRel,
						SYNC_EXT_GIT_DIR: msg.ext.gitDirRel,
					});
					this.postLog(`Основное расширение CFE: ${msg.ext.name} (${msg.ext.srcDirRel})`);
				} else {
					await this.saveProjectEnv(root, {
						EDT_EXT_SRC: '',
						SYNC_REPO_EXT_NAME: '',
					});
					this.postLog('Основное расширение CFE сброшено.');
				}
				await this.postState();
				break;
			}

			case 'migrateLayoutToGrouped': {
				if (!root) {
					return;
				}
				const envData = await this.readProjectEnv(root);
				const snap = inspectProjectStructure(root, envData.values);
				const plan = planFlatToGroupedMigration(root, snap);
				if (plan.conflicts.length > 0) {
					this.postLog(`Конфликты миграции: ${plan.conflicts.join('; ')}`, 'error');
					void vscode.window.showErrorMessage(`Невозможно перенести структуру: ${plan.conflicts.join('; ')}`);
					return;
				}
				if (plan.steps.length === 0) {
					this.postLog('Проект уже соответствует Схеме Б (cfg/ + cfe/).');
					return;
				}
				const preview = plan.steps.map((st) => `${st.fromRel} → ${st.toRel}`).join('\n');
				const confirm = await vscode.window.showWarningMessage(
					`Перенести ${plan.steps.length} каталог(ов) в Схему Б (cfg/ + cfe/) и обновить .env?\n${preview}`,
					{ modal: true },
					'Перенести'
				);
				if (confirm !== 'Перенести') {
					return;
				}
				const res = await executeFlatToGroupedMigration(root, plan);
				if (res.ok) {
					const ignoreContent = generateIgnoreFileContent(
						envData.values.PROJECT_PREFIX ?? '',
						plan.envUpdates.EDT_PROJECT_SRC ?? envData.values.EDT_PROJECT_SRC ?? './src',
						envData.values.EDT_OUTPUT_DIR ?? './docs/metadata'
					);
					await fs.writeFile(path.join(root, '.antigravityignore'), ignoreContent, 'utf8');
					await fs.writeFile(path.join(root, '.geminiignore'), ignoreContent, 'utf8');
					this.postLog(`Структура переведена в Схему Б (перенесено: ${res.moved}). Обновлены .env и ignore-файлы.`);
					notifyQuiet('Проект переведён в Схему Б');
				} else {
					this.postLog(res.error || 'Ошибка миграции', 'error');
					void vscode.window.showErrorMessage(res.error || 'Ошибка миграции');
				}
				await this.postState();
				break;
			}

			case 'gitlabRefreshPlan': {
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.postState();
				break;
			}

			case 'gitlabSave': {
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				if (msg.token?.trim()) {
					await glSvc.saveToken(root, msg.env?.GITLAB_URL, msg.token.trim());
				}
				this.postLog('Настройки GitLab сохранены (токен — в SecretStorage).');
				notifyQuiet('Настройки GitLab сохранены');
				await this.postState();
				break;
			}

			case 'gitlabCheck': {
				const cleanGroupPath = normalizeGitlabGroupPath(msg.groupPath);
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.testConnection(root, msg.gitlabUrl, cleanGroupPath, msg.token);
				if (res.ok) {
					this.postLog(`[GitLab] Подключено как ${res.userLabel}. Группа «${cleanGroupPath}»: ${res.groupExists ? `найдена (проектов: ${res.projects.length})` : 'будет создана при авторазвороте'}.`);
				} else {
					this.postLog(`[GitLab] Ошибка подключения: ${res.error}`, 'error');
				}
				void this.panel?.webview.postMessage({ type: 'gitlabCheckResult', result: res });
				await this.postState();
				break;
			}

			case 'gitlabTriggerPipeline':
				await vscode.commands.executeCommand('1c-agy-tools.repoSync.triggerGitlabCi');
				await this.postState();
				break;

			case 'gitlabProvision': {
				if (!root) {
					void vscode.window.showWarningMessage('Откройте папку проекта для авторазворота на GitLab.');
					return;
				}
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.provisionProjectToGitlab(root, {
					gitlabUrl: msg.gitlabUrl,
					groupPath: normalizeGitlabGroupPath(msg.groupPath),
					protocol: msg.protocol,
					layout: msg.layout,
					repos: msg.repos,
					tokenOverride: msg.token,
					pushVariables: msg.pushVariables,
					initialCommitAndPush: msg.initialCommitAndPush,
					createSchedule: msg.createSchedule,
					createRunnerToken: msg.createRunnerToken,
					runnerTag: msg.runnerTag,
					targetBranch: msg.targetBranch,
				});
				if (res.runnerToken) {
					void this.panel?.webview.postMessage({ type: 'gitlabRunnerToken', token: res.runnerToken });
				}
				if (res.ok) {
					notifyQuiet(res.summary);
				} else {
					void vscode.window.showErrorMessage(`Ошибка авторазворота GitLab: ${res.summary}`);
				}
				await this.postState();
				break;
			}

			case 'gitlabDiscoverImport': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.discoverGroupForImport(root, msg.gitlabUrl, msg.groupPath, msg.protocol, msg.token);
				if (res.ok && res.discovery) {
					this.postLog(`[GitLab Import] Найдено репозиториев: ${res.discovery.items.length} (схема: ${res.discovery.detectedLayout === 'grouped' ? 'Схема Б' : 'Схема А'}).`);
					void this.panel?.webview.postMessage({ type: 'gitlabDiscoveryResult', discovery: res.discovery });
				} else {
					this.postLog(`[GitLab Import] ${res.error}`, 'error');
					void vscode.window.showErrorMessage(res.error || 'Не удалось найти проекты в группе GitLab.');
				}
				break;
			}

			case 'gitlabImport': {
				const targetDir = msg.targetDir?.trim();
				if (!targetDir) {
					void vscode.window.showWarningMessage('Укажите целевой каталог на диске для импорта проекта.');
					return;
				}
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.importFromGitlab(targetDir, msg.items, {
					gitlabUrl: msg.gitlabUrl,
					groupPath: msg.groupPath,
					protocol: msg.protocol,
					tokenOverride: msg.token,
					layout: msg.layout,
					projectPrefix: msg.projectPrefix,
				});
				if (res.ok) {
					const pick = await vscode.window.showInformationMessage(
						`Импорт из GitLab завершён (${res.cloned} реп.). Открыть ${targetDir}?`,
						'Открыть в текущем окне',
						'Открыть в новом окне'
					);
					if (pick === 'Открыть в текущем окне') {
						await openFolderInCurrentWindowClean(targetDir);
					} else if (pick === 'Открыть в новом окне') {
						await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(targetDir), true);
					}
				} else {
					void vscode.window.showErrorMessage(res.error || 'Ошибка импорта из GitLab.');
				}
				break;
			}

			case 'gitlabCreateRunnerToken': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.createRunnerTokenOnly(root, msg.gitlabUrl, normalizeGitlabGroupPath(msg.groupPath), msg.runnerTag, msg.token);
				if (res.ok && res.token) {
					this.postLog(`[Runner] Токен регистрации создан (тег: ${msg.runnerTag}).`);
					void this.panel?.webview.postMessage({ type: 'gitlabRunnerToken', token: res.token });
					notifyQuiet('Токен GitLab Runner создан');
				} else {
					this.postLog(`[Runner] ${res.error}`, 'warn');
					void vscode.window.showWarningMessage(res.error || 'Не удалось создать токен раннера.');
				}
				break;
			}

			case 'runnerCheck': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const status = await glSvc.inspectLocalRunner(msg.runnerDir);
				this.postLog(`[Runner] ${status.runnerDir}: EXE=${status.exeExists ? 'OK' : 'нет'}, config=${status.configExists ? 'OK' : 'нет'}, служба=${status.serviceStatus}`);
				void this.panel?.webview.postMessage({ type: 'runnerStatus', status });
				break;
			}

			case 'runnerDownload': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.downloadGitlabRunner(msg.runnerDir, msg.downloadUrl);
				if (res.ok) {
					notifyQuiet('gitlab-runner.exe загружен');
					const status = await glSvc.inspectLocalRunner(msg.runnerDir);
					void this.panel?.webview.postMessage({ type: 'runnerStatus', status });
				} else {
					void vscode.window.showErrorMessage(`Ошибка загрузки GitLab Runner: ${res.error}`);
				}
				break;
			}

			case 'runnerWriteScript': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				const res = await glSvc.writeRunnerInstallScript({
					runnerDir: msg.runnerDir,
					downloadUrl: msg.downloadUrl,
					gitlabUrl: msg.gitlabUrl,
					runnerToken: msg.runnerToken,
					runnerTag: msg.runnerTag,
				});
				void this.panel?.webview.postMessage({ type: 'runnerScriptCreated', scriptPath: res.scriptPath });
				notifyQuiet('Создан install-runner.ps1');
				break;
			}

			case 'runnerLaunchElevated': {
				const glSvc = new GitlabProvisionService(this.context, (m, lvl) => this.postLog(m, lvl));
				let scriptPath = msg.scriptPath?.trim();
				if (!scriptPath || !fssync.existsSync(scriptPath)) {
					const written = await glSvc.writeRunnerInstallScript({
						runnerDir: msg.runnerDir,
						downloadUrl: msg.downloadUrl,
						gitlabUrl: msg.gitlabUrl,
						runnerToken: msg.runnerToken,
						runnerTag: msg.runnerTag,
					});
					scriptPath = written.scriptPath;
					void this.panel?.webview.postMessage({ type: 'runnerScriptCreated', scriptPath });
				}
				await glSvc.launchRunnerInstallElevated(scriptPath);
				break;
			}

			case 'pickFolder': {
				const uris = await vscode.window.showOpenDialog({
					canSelectFolders: true,
					canSelectFiles: false,
					canSelectMany: false,
					defaultUri: root ? vscode.Uri.file(root) : undefined,
					title: 'Выберите каталог',
				});
				if (uris?.[0] && root) {
					const rel = path.relative(root, uris[0].fsPath);
					const chosen = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
						? `./${rel.replace(/\\/g, '/')}`
						: uris[0].fsPath;
					void this.panel?.webview.postMessage({ type: 'pickedPath', targetField: msg.targetField, value: chosen });
				}
				break;
			}

			case 'pickFile': {
				const uris = await vscode.window.showOpenDialog({
					canSelectFolders: false,
					canSelectFiles: true,
					canSelectMany: false,
					defaultUri: root ? vscode.Uri.file(root) : undefined,
					filters: msg.filters,
					title: 'Выберите файл',
				});
				if (uris?.[0]) {
					void this.panel?.webview.postMessage({ type: 'pickedPath', targetField: msg.targetField, value: uris[0].fsPath });
				}
				break;
			}

			case 'saveEnv': {
				if (!root) {
					void vscode.window.showWarningMessage('Откройте папку проекта для сохранения .env.');
					return;
				}
				await this.saveProjectEnv(root, msg.env);
				await this.saveExtensionSettings(root, msg.settings);
				const agIgnorePath = path.join(root, '.antigravityignore');
				const gemIgnorePath = path.join(root, '.geminiignore');
				if (!fssync.existsSync(agIgnorePath) || !fssync.existsSync(gemIgnorePath)) {
					const ignoreContent = generateIgnoreFileContent(
						msg.env.PROJECT_PREFIX ?? '',
						msg.env.EDT_PROJECT_SRC ?? './src',
						msg.env.EDT_OUTPUT_DIR ?? './docs/metadata'
					);
					if (!fssync.existsSync(agIgnorePath)) {
						await fs.writeFile(agIgnorePath, ignoreContent, 'utf8');
					}
					if (!fssync.existsSync(gemIgnorePath)) {
						await fs.writeFile(gemIgnorePath, ignoreContent, 'utf8');
					}
				}
				this.postLog(`.env и настройки проекта сохранены в ${root}`);
				notifyQuiet('.env сохранён');
				await this.postState();
				break;
			}

			case 'generateIgnores': {
				if (!root) {
					void vscode.window.showWarningMessage('Откройте папку проекта для генерации ignore-файлов.');
					return;
				}
				await this.saveProjectEnv(root, msg.env);
				const content = generateIgnoreFileContent(
					msg.env.PROJECT_PREFIX ?? '',
					msg.env.EDT_PROJECT_SRC ?? './src',
					msg.env.EDT_OUTPUT_DIR ?? './docs/metadata'
				);
				await fs.writeFile(path.join(root, '.antigravityignore'), content, 'utf8');
				await fs.writeFile(path.join(root, '.geminiignore'), content, 'utf8');
				this.postLog('Сгенерированы файлы .antigravityignore и .geminiignore.');
				notifyQuiet('.antigravityignore и .geminiignore созданы');
				break;
			}

			case 'syncEdtDocs': {
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.runSyncEdtDocs();
				await this.postState();
				break;
			}

			case 'setupPythonEnv':
				await this.setupPythonVenv({ includeRag: true });
				await this.postState();
				break;

			case 'startRagDocker':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.startRagDockerContainer();
				await this.postState();
				break;

			case 'initRagDb':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.initRagSchema();
				await this.postState();
				break;

			case 'loadRagKb':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.loadRagKnowledgeBase();
				await this.postState();
				break;

			case 'queryRag':
				await this.queryRagDatabase(msg.query);
				break;

			case 'installPlugin':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				if (msg.settings) {
					await this.saveExtensionSettings(root, msg.settings);
				}
				await this.installPluginToAntigravity();
				await this.postState();
				break;

			case 'testDataIb':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.testDataIbConnection(msg.env);
				break;

			case 'testTechlogCh':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				await this.testTechlogChConnection(msg.env);
				break;

			case 'testRuntime1c':
				if (root && msg.env) {
					await this.saveProjectEnv(root, msg.env);
				}
				if (msg.settings) {
					await this.saveExtensionSettings(root, msg.settings);
				}
				await this.testRuntime1cConnection();
				await this.postState();
				break;

			case 'buildDataConnectorCfe':
				await this.buildDataConnectorCfe();
				break;

			case 'downloadVanessa':
				await this.downloadVanessaComponents();
				await this.postState();
				break;

			case 'spprImport':
				await vscode.commands.executeCommand('1c-agy-tools.sppr.importFromSppr');
				await this.postState();
				break;

			case 'spprExport':
				await vscode.commands.executeCommand('1c-agy-tools.sppr.exportStepsToSppr');
				await this.postState();
				break;

			case 'spprSyncAll':
				await vscode.commands.executeCommand('1c-agy-tools.sppr.syncAll');
				await this.postState();
				break;

			case 'runElementScript':
				await this.runBundledElementAction(msg.scriptName);
				break;

			case 'saveRepoSync':
			case 'repoSyncUpdateIb':
			case 'repoSyncDumpEdt':
			case 'repoSyncFull':
			case 'repoSyncGenCi': {
				if (!root) {
					void vscode.window.showWarningMessage('Откройте папку проекта для синхронизации.');
					return;
				}
				const repoService = new RepoSyncService(this.context, (m, lvl) => this.postLog(m, lvl));
				await repoService.saveSettings(root, msg.repoSync, {
					ibPassword: msg.ibPassword,
					repoPassword: msg.repoPassword,
				});
				if (msg.type === 'saveRepoSync') {
					this.postLog(`Настройки Хранилища и 1C-REP сохранены в .env (пароли — в SecretStorage).`);
					notifyQuiet('Настройки Хранилища сохранены');
				} else if (msg.type === 'repoSyncUpdateIb') {
					await repoService.updateIbFromRepositories(root);
				} else if (msg.type === 'repoSyncDumpEdt') {
					await repoService.dumpAndConvertToEdt(root);
				} else if (msg.type === 'repoSyncFull') {
					await repoService.syncToGitBranch(root);
				} else if (msg.type === 'repoSyncGenCi') {
					await repoService.generateGitlabCiFile(root);
				}
				await this.postState();
				break;
			}
		}
	}

	public async setupPythonVenv(options?: { includeRag?: boolean; includeNatasha?: boolean }): Promise<string | undefined> {
		const root = getWorkspaceRootFallback();
		const moduleModes = this.readModuleModes(root);
		const envData = root ? await this.readProjectEnv(root) : { exists: false, values: {} as Record<string, string> };
		const modulesState = evaluateOptionalModules(moduleModes, envData.values);
		const nerEnabled = ['1', 'true', 'yes', 'on'].includes(
			(envData.values.DATA_IB_ANONYMIZE_NER ?? '').trim().toLowerCase()
		);
		const packages = resolvePythonVenvPackages({
			rag: modulesState.rag.mode !== 'disabled' && (Boolean(options?.includeRag) || modulesState.rag.registerMcp),
			dataConnector: modulesState.dataConnector.registerMcp,
			dataAnonymizeNer: Boolean(options?.includeNatasha) || nerEnabled,
			techlogCh: modulesState.techlogCh.registerMcp,
			runtime: modulesState.runtime.registerMcp,
		});

		const venvDir = this.getVenvDir();
		const venvPy = getVenvPythonPath(venvDir);
		await fs.mkdir(path.dirname(venvDir), { recursive: true });

		return vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Настройка изолированного Python .venv для AGY MCP',
				cancellable: false,
			},
			async (progress) => {
				if (!fssync.existsSync(venvPy)) {
					progress.report({ message: 'Создание виртуального окружения .venv…' });
					let created = false;
					let lastErr = '';
					for (const candidate of getSystemPythonCandidates()) {
						const args = candidate === 'py' ? ['-3', '-m', 'venv', venvDir] : ['-m', 'venv', venvDir];
						try {
							this.postLog(`Создание .venv: ${candidate} ${args.join(' ')}`);
							const res = await runChildProcess(candidate, args, {
								onOutput: (chunk) => this.postLog(chunk),
							});
							if (res.exitCode === 0 && fssync.existsSync(venvPy)) {
								created = true;
								break;
							}
							lastErr = res.stderr || res.stdout;
						} catch (error) {
							lastErr = error instanceof Error ? error.message : String(error);
						}
					}
					if (!created) {
						const msg = `Не удалось создать .venv (на Ubuntu 24.04 установите python3-venv). Детали: ${lastErr}`;
						this.postLog(msg, 'error');
						void vscode.window.showErrorMessage(msg);
						return undefined;
					}
				}

				const pkgSummary = packages.join(', ');
				progress.report({ message: `Установка пакетов ${pkgSummary}…` });
				const pipArgs = ['-m', 'pip', 'install', '--upgrade', 'pip', ...packages];
				this.postLog(`Установка зависимостей (${pkgSummary}) в ${venvPy}…`);
				const pipRes = await runChildProcess(venvPy, pipArgs, {
					onOutput: (chunk) => this.postLog(chunk),
				});
				if (pipRes.exitCode !== 0) {
					const msg = `Ошибка установки pip-пакетов в .venv (код ${pipRes.exitCode}).`;
					this.postLog(msg, 'error');
					void vscode.window.showErrorMessage(msg);
					return undefined;
				}
				this.postLog(`Python .venv готов: ${venvPy}`);
				notifyQuiet('Python .venv настроен');
				return venvPy;
			}
		);
	}

	public async runSyncEdtDocs(): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте проект 1C:EDT для парсинга метаданных.');
			return;
		}
		const scriptPath = path.join(this.context.extensionPath, 'resources', 'agy-plugin', 'scripts', 'full_edt_project_parser.py');
		if (!fssync.existsSync(scriptPath)) {
			void vscode.window.showErrorMessage(`Скрипт парсера не найден: ${scriptPath}`);
			return;
		}

		const envData = await this.readProjectEnv(root);
		const sppr = readSpprSettings(root);
		const { command: pythonCmd } = this.getPreferredPython();
		const args = [
			scriptPath,
			'--src', path.resolve(root, envData.values.EDT_PROJECT_SRC || './src'),
			'--out', path.resolve(root, envData.values.EDT_OUTPUT_DIR || './docs/metadata'),
			'--prefix', envData.values.PROJECT_PREFIX || '',
		];
		if (envData.values.EDT_EXT_SRC.trim()) {
			args.push(
				'--ext', path.resolve(root, envData.values.EDT_EXT_SRC.trim()),
				'--ext-out', path.resolve(root, envData.values.EDT_EXT_OUTPUT_DIR || './docs/metadata_ext')
			);
		}
		if (sppr.enabled && sppr.exchangeDir.trim()) {
			args.push('--sppr-dir', path.resolve(root, sppr.exchangeDir.trim()));
		}

		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Парсинг конфигурации 1C:EDT в Markdown…',
				cancellable: false,
			},
			async () => {
				this.postLog(`Запуск парсера EDT: ${pythonCmd} ${args.join(' ')}`);
				try {
					const res = await runChildProcess(pythonCmd, args, {
						cwd: root,
						env: this.buildPythonEnv(root),
						onOutput: (chunk) => this.postLog(chunk),
					});
					if (res.exitCode === 0) {
						notifyQuiet('База знаний метаданных EDT обновлена');
					} else {
						void vscode.window.showErrorMessage(`Парсер EDT завершился с кодом ${res.exitCode}.`);
					}
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					this.postLog(`Ошибка запуска парсера EDT: ${msg}`, 'error');
					void vscode.window.showErrorMessage(`Ошибка запуска Python: ${msg}`);
				}
			}
		);
	}

	public async startRagDockerContainer(): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (this.readModuleModes(root).rag === 'disabled') {
			const msg = 'Модуль RAG pgvector отключён в настройках (1c-agy-tools.modules.rag.enabled = disabled).';
			this.postLog(msg, 'warn');
			void vscode.window.showWarningMessage(msg);
			return;
		}
		const envData = root ? await this.readProjectEnv(root) : { values: { PGPORT: '5433', PGDATABASE: 'rag_1c_db', PGUSER: 'postgres', PGPASSWORD: '' } };
		const port = envData.values.PGPORT || '5433';
		const db = envData.values.PGDATABASE || 'rag_1c_db';
		const user = envData.values.PGUSER || 'postgres';
		let password = envData.values.PGPASSWORD || '';

		if (!password) {
			password = crypto.randomBytes(12).toString('base64url');
			if (root) {
				await this.saveProjectEnv(root, { PGPASSWORD: password });
				this.postLog('PGPASSWORD не был задан в .env — сгенерирован случайный пароль и сохранён в локальный .env.');
			}
		}

		this.postLog(`Проверка / запуск Docker-контейнера pg-rag-18 (pgvector/pgvector:pg16) на порту ${port}…`);
		const inspect = await runChildProcess('docker', ['ps', '-a', '-q', '--filter', 'name=^/pg-rag-18$']);
		if (inspect.exitCode === 0 && inspect.stdout.trim()) {
			const startRes = await runChildProcess('docker', ['start', 'pg-rag-18'], {
				onOutput: (chunk) => this.postLog(chunk),
			});
			if (startRes.exitCode === 0) {
				notifyQuiet('Docker-контейнер pg-rag-18 запущен');
			} else {
				void vscode.window.showErrorMessage('Не удалось запустить контейнер pg-rag-18. Проверьте Docker.');
			}
			return;
		}

		const runRes = await runChildProcess(
			'docker',
			[
				'run', '-d',
				'--name', 'pg-rag-18',
				'-e', `POSTGRES_USER=${user}`,
				'-e', `POSTGRES_PASSWORD=${password}`,
				'-e', `POSTGRES_DB=${db}`,
				'-p', `${port}:5432`,
				'-v', 'pg_rag_18_data:/var/lib/postgresql/data',
				'pgvector/pgvector:pg16',
			],
			{ onOutput: (chunk) => this.postLog(chunk) }
		);
		if (runRes.exitCode === 0) {
			notifyQuiet('Контейнер pg-rag-18 (pgvector) создан и запущен');
		} else {
			void vscode.window.showErrorMessage('Не удалось создать контейнер pg-rag-18. Убедитесь, что Docker Desktop / Docker Engine запущен.');
		}
	}

	public async initRagSchema(): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте проект с .env для инициализации схемы pgvector.');
			return;
		}
		if (this.readModuleModes(root).rag === 'disabled') {
			void vscode.window.showWarningMessage('Модуль RAG pgvector отключён в настройках (1c-agy-tools.modules.rag.enabled = disabled).');
			return;
		}
		const sqlPath = path.join(this.context.extensionPath, 'resources', 'agy-plugin', 'scripts', 'init_rag_1c_db.sql');
		if (!fssync.existsSync(sqlPath)) {
			void vscode.window.showErrorMessage(`Файл схемы SQL не найден: ${sqlPath}`);
			return;
		}
		let pythonCmd = this.getPreferredPython();
		if (!pythonCmd.isVenv) {
			const installed = await this.setupPythonVenv({ includeRag: true });
			if (!installed) {
				return;
			}
			pythonCmd = { command: installed, isVenv: true };
		}

		const envData = await this.readProjectEnv(root);
		const pySnippet = [
			'import os, sys, psycopg2',
			'sql_path = sys.argv[1]',
			'conn = psycopg2.connect(host=sys.argv[2], port=int(sys.argv[3]), dbname=sys.argv[4], user=sys.argv[5], password=sys.argv[6])',
			'conn.autocommit = True',
			'with open(sql_path, "r", encoding="utf-8") as f: sql = f.read()',
			'with conn.cursor() as cur: cur.execute(sql)',
			'conn.close()',
			'print("RAG pgvector schema initialized successfully.")',
		].join('\n');

		this.postLog(`Инициализация схемы pgvector (${sqlPath})…`);
		const res = await runChildProcess(
			pythonCmd.command,
			[
				'-c', pySnippet,
				sqlPath,
				envData.values.PGHOST || 'localhost',
				envData.values.PGPORT || '5433',
				envData.values.PGDATABASE || 'rag_1c_db',
				envData.values.PGUSER || 'postgres',
				envData.values.PGPASSWORD || '',
			],
			{
				cwd: root,
				env: this.buildPythonEnv(root),
				onOutput: (chunk) => this.postLog(chunk),
			}
		);
		if (res.exitCode === 0) {
			notifyQuiet('Схема pgvector инициализирована');
		} else {
			void vscode.window.showErrorMessage('Не удалось применить init_rag_1c_db.sql. Проверьте подключение PostgreSQL и PGPASSWORD.');
		}
	}

	public async loadRagKnowledgeBase(): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте проект с .env для загрузки базы знаний в RAG.');
			return;
		}
		if (this.readModuleModes(root).rag === 'disabled') {
			void vscode.window.showWarningMessage('Модуль RAG pgvector отключён в настройках (1c-agy-tools.modules.rag.enabled = disabled).');
			return;
		}
		const scriptPath = path.join(this.context.extensionPath, 'resources', 'agy-plugin', 'scripts', 'load_knowledge_base_pgvector.py');
		let pythonCmd = this.getPreferredPython();
		if (!pythonCmd.isVenv) {
			const installed = await this.setupPythonVenv({ includeRag: true });
			if (!installed) {
				return;
			}
			pythonCmd = { command: installed, isVenv: true };
		}

		const envData = await this.readProjectEnv(root);
		const kbRoot = path.resolve(root, envData.values.KB_1C_ROOT || './knowledge_base');

		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Векторизация и загрузка базы знаний 1С в pgvector…',
				cancellable: false,
			},
			async () => {
				this.postLog(`Запуск load_knowledge_base_pgvector.py --kb-root ${kbRoot}`);
				const res = await runChildProcess(
					pythonCmd.command,
					['-u', scriptPath, '--kb-root', kbRoot],
					{
						cwd: root,
						env: { ...this.buildPythonEnv(root), PYTHONUNBUFFERED: '1' },
						onOutput: (chunk) => this.postLog(chunk),
					}
				);
				if (res.exitCode === 0) {
					notifyQuiet('База знаний 1С загружена в pgvector');
				} else {
					void vscode.window.showErrorMessage(`Загрузка RAG завершилась с кодом ${res.exitCode}.`);
				}
			}
		);
	}

	public async queryRagDatabase(initialQuery?: string): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (this.readModuleModes(root).rag === 'disabled') {
			void vscode.window.showWarningMessage('Модуль RAG pgvector отключён в настройках (1c-agy-tools.modules.rag.enabled = disabled).');
			return;
		}
		const queryText = initialQuery?.trim() || await vscode.window.showInputBox({
			prompt: 'Введите поисковый запрос к базе знаний 1С (v8std, БСП, платформа 8.3.27, КА/ERP 2.5)',
			placeHolder: 'Например: v8std:455 запросы в цикле или БлокировкаДанных',
		});
		if (!queryText) {
			return;
		}
		const scriptPath = path.join(this.context.extensionPath, 'resources', 'agy-plugin', 'scripts', 'query_rag.py');
		const { command: pythonCmd } = this.getPreferredPython();

		this.postLog(`Тестовый запрос RAG: "${queryText}"`);
		const res = await runChildProcess(
			pythonCmd,
			[scriptPath, '--query', queryText, '--top-k', '5'],
			{
				cwd: root,
				env: this.buildPythonEnv(root),
				onOutput: (chunk) => this.postLog(chunk),
			}
		);
		if (res.exitCode === 0) {
			void this.panel?.webview.postMessage({ type: 'ragQueryResult', query: queryText, output: res.stdout });
		}
	}

	public async installPluginToAntigravity(): Promise<void> {
		const root = getWorkspaceRootFallback();
		const moduleModes = this.readModuleModes(root);
		const customPluginDir = moduleModes.agyPluginPath
			? (path.isAbsolute(moduleModes.agyPluginPath) || !root
				? moduleModes.agyPluginPath
				: path.resolve(root, moduleModes.agyPluginPath))
			: '';
		const bundledDir = customPluginDir && fssync.existsSync(customPluginDir)
			? customPluginDir
			: path.join(this.context.extensionPath, 'resources', 'agy-plugin');
		const targetDir = resolveAntigravityPluginDir();
		let venvPy = getVenvPythonPath(this.getVenvDir());

		const envData = root ? await this.readProjectEnv(root) : { exists: false, values: {} as Record<string, string> };
		const modulesState = evaluateOptionalModules(moduleModes, envData.values);
		const needVenv =
			modulesState.rag.registerMcp ||
			modulesState.dataConnector.registerMcp ||
			modulesState.techlogCh.registerMcp ||
			modulesState.runtime.registerMcp;

		if (needVenv && !fssync.existsSync(venvPy)) {
			const choice = await vscode.window.showInformationMessage(
				'Изолированный Python .venv ещё не создан. Создать .venv с зависимостями для активных MCP-модулей?',
				'Создать .venv и установить',
				'Установить без .venv'
			);
			if (!choice) {
				return;
			}
			if (choice === 'Создать .venv и установить') {
				const created = await this.setupPythonVenv();
				if (created) {
					venvPy = created;
				}
			}
		}

		// НЕ записываем AGY_PROJECT_ENV в глобальный mcp_config.json, чтобы разные проекты
		// не перетирали окружение друг друга; каждый MCP-сервер сам читает .env из своего CWD.
		const result = await installBundledAgyPlugin(bundledDir, targetDir, {
			venvPythonPath: fssync.existsSync(venvPy) ? venvPy : undefined,
			enabledMcpServers: {
				rag_1c: modulesState.rag.registerMcp,
				data_1c: modulesState.dataConnector.registerMcp,
				techlog_ch: modulesState.techlogCh.registerMcp,
				runtime_1c: modulesState.runtime.registerMcp,
			},
		});
		if (root) {
			await writeActiveProjectEnvPointer(root).catch(() => false);
		}

		const regText = result.registeredMcpServers.length > 0
			? `активные MCP: ${result.registeredMcpServers.join(', ')}`
			: 'MCP-серверы не подключены (опциональные модули не настроены — агенты работают по метаданным EDT без ошибок)';
		const skipText = result.skippedMcpServers.length > 0
			? `; пропущены: ${result.skippedMcpServers.join(', ')}`
			: '';
		const msg = `Плагин 1c-agy-plugin (${result.installedFiles} файлов) установлен в ${result.targetDir} (${regText}${skipText}).`;
		this.postLog(msg);
		notifyQuiet('1c-agy-plugin установлен в Antigravity');
		void vscode.window.showInformationMessage(msg);
	}

	private async testDataIbConnection(envOverride?: Record<string, string>): Promise<void> {
		const root = getWorkspaceRootFallback();
		const envData = root ? await this.readProjectEnv(root) : { exists: false, values: {} as Record<string, string> };
		const baseUrl = (envOverride?.DATA_IB_URL ?? envData.values.DATA_IB_URL ?? '').trim().replace(/\/+$/, '');
		const user = (envOverride?.DATA_IB_USER ?? envData.values.DATA_IB_USER ?? '').trim();
		const password = envOverride?.DATA_IB_PASSWORD ?? envData.values.DATA_IB_PASSWORD ?? '';
		const timeoutSec = Math.max(5, Number.parseInt(envOverride?.DATA_IB_TIMEOUT ?? envData.values.DATA_IB_TIMEOUT ?? '30', 10) || 30);

		if (!baseUrl) {
			const msg = 'Укажите URL HTTP-сервиса (DATA_IB_URL), например http://127.0.0.1:8080/MyBase/hs/agydata';
			this.postLog(msg);
			void vscode.window.showWarningMessage(msg);
			return;
		}

		const pingUrl = `${baseUrl}/ping`;
		this.postLog(`Проверка связи с 1С (GET ${pingUrl})…`);
		const headers: Record<string, string> = { Accept: 'application/json' };
		if (user) {
			headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
		}

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
		try {
			const resp = await fetch(pingUrl, { method: 'GET', headers, signal: controller.signal });
			const text = await resp.text();
			if (!resp.ok) {
				const errMsg = `HTTP ${resp.status} от ${pingUrl}: ${text}`;
				this.postLog(errMsg);
				void vscode.window.showErrorMessage(errMsg);
				return;
			}
			const parsed = JSON.parse(text) as { config_name?: string; config_version?: string; user?: string; server_time?: string };
			const okMsg = `Связь с 1С установлена: ${parsed.config_name ?? '?'} ${parsed.config_version ?? ''} (пользователь: ${parsed.user ?? '?'}, время: ${parsed.server_time ?? ''})`;
			this.postLog(okMsg);
			notifyQuiet('Связь с data_1c (hs/agydata) установлена');
			void vscode.window.showInformationMessage(okMsg);
		} catch (err) {
			const errMsg = `Ошибка подключения к ${pingUrl}: ${err instanceof Error ? err.message : String(err)}`;
			this.postLog(errMsg);
			void vscode.window.showErrorMessage(errMsg);
		} finally {
			clearTimeout(timer);
		}
	}

	private async testTechlogChConnection(envOverride?: Record<string, string>): Promise<void> {
		const root = getWorkspaceRootFallback();
		const envData = root ? await this.readProjectEnv(root) : { exists: false, values: {} as Record<string, string> };
		const baseUrl = (envOverride?.TECHLOG_CH_URL ?? envData.values.TECHLOG_CH_URL ?? '').trim().replace(/\/+$/, '');
		const user = (envOverride?.TECHLOG_CH_USER ?? envData.values.TECHLOG_CH_USER ?? 'default').trim();
		const password = envOverride?.TECHLOG_CH_PASSWORD ?? envData.values.TECHLOG_CH_PASSWORD ?? '';
		const database = (envOverride?.TECHLOG_CH_DATABASE ?? envData.values.TECHLOG_CH_DATABASE ?? 'techlog').trim() || 'techlog';
		const processName = (envOverride?.TECHLOG_CH_PROCESS_NAME ?? envData.values.TECHLOG_CH_PROCESS_NAME ?? '').trim();
		const timeoutSec = Math.max(3, Number.parseInt(envOverride?.TECHLOG_CH_TIMEOUT ?? envData.values.TECHLOG_CH_TIMEOUT ?? '15', 10) || 15);

		if (!baseUrl) {
			const msg = 'Укажите URL ClickHouse (TECHLOG_CH_URL), например http://127.0.0.1:8123';
			this.postLog(msg);
			void vscode.window.showWarningMessage(msg);
			return;
		}
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(database)) {
			const msg = `Недопустимое имя БД ClickHouse (TECHLOG_CH_DATABASE): ${database}`;
			this.postLog(msg);
			void vscode.window.showWarningMessage(msg);
			return;
		}

		const queryUrl = `${baseUrl}/?database=${encodeURIComponent(database)}&default_format=JSON&readonly=1&param_db=${encodeURIComponent(database)}`;
		const sql = "SELECT version() AS version, countIf(database = {db:String} AND name IN ('events', 'hourly_stats')) AS tables_found FROM system.tables";
		this.postLog(`Проверка связи с ClickHouse (${baseUrl}, БД ${database})…`);

		const headers: Record<string, string> = {
			'Content-Type': 'text/plain; charset=utf-8',
			Accept: 'application/json',
		};
		if (user) {
			headers['X-ClickHouse-User'] = user;
			if (password) {
				headers['X-ClickHouse-Key'] = password;
			}
		}

		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
		try {
			const resp = await fetch(queryUrl, { method: 'POST', headers, body: sql, signal: controller.signal });
			const text = await resp.text();
			if (!resp.ok) {
				const errMsg = `ClickHouse HTTP ${resp.status}: ${text}`;
				this.postLog(errMsg);
				void vscode.window.showErrorMessage(errMsg);
				return;
			}
			const parsed = JSON.parse(text) as { data?: Array<{ version?: string; tables_found?: string | number }> };
			const row = parsed.data?.[0];
			const ver = row?.version ?? '?';
			const tablesFound = Number(row?.tables_found ?? 0);
			const okMsg = `Связь с ClickHouse установлена (версия ${ver}, таблиц ТЖ в '${database}': ${tablesFound}/2).`;
			this.postLog(okMsg);
			if (processName && tablesFound > 0) {
				const cntUrl = `${baseUrl}/?database=${encodeURIComponent(database)}&default_format=JSON&readonly=1&param_proc=${encodeURIComponent(processName)}`;
				const cntSql = 'SELECT count() AS cnt FROM events WHERE ts >= now() - INTERVAL 24 HOUR AND process_name = {proc:String}';
				const cntResp = await fetch(cntUrl, { method: 'POST', headers, body: cntSql, signal: controller.signal });
				if (cntResp.ok) {
					const cntJson = JSON.parse(await cntResp.text()) as { data?: Array<{ cnt?: string | number }> };
					const procCnt = Number(cntJson.data?.[0]?.cnt ?? 0);
					this.postLog(`Событий за 24 ч по базе '${processName}': ${procCnt}.`);
				}
			}
			notifyQuiet('Связь с techlog_ch (ClickHouse) установлена');
			void vscode.window.showInformationMessage(okMsg);
		} catch (err) {
			const errMsg = `Ошибка подключения к ClickHouse (${baseUrl}): ${err instanceof Error ? err.message : String(err)}`;
			this.postLog(errMsg);
			void vscode.window.showErrorMessage(errMsg);
		} finally {
			clearTimeout(timer);
		}
	}

	private async testRuntime1cConnection(): Promise<void> {
		const root = getWorkspaceRootFallback();
		const moduleModes = this.readModuleModes(root);
		if (moduleModes.runtime === 'disabled') {
			const msg = 'Модуль runtime_1c отключён в настройках (1c-agy-tools.modules.runtime.enabled = disabled).';
			this.postLog(msg);
			void vscode.window.showWarningMessage(msg);
			return;
		}
		const customPluginDir = moduleModes.agyPluginPath
			? (path.isAbsolute(moduleModes.agyPluginPath) || !root
				? moduleModes.agyPluginPath
				: path.resolve(root, moduleModes.agyPluginPath))
			: '';
		const customScript = customPluginDir
			? path.join(customPluginDir, 'scripts', 'mcp_1c_runtime_server.py')
			: '';
		const scriptsDir = customScript && fssync.existsSync(customScript)
			? path.dirname(customScript)
			: path.join(this.context.extensionPath, 'resources', 'agy-plugin', 'scripts');

		const { command: pythonCmd } = this.getPreferredPython();
		const pySnippet = [
			'import json, sys',
			'sys.path.insert(0, sys.argv[1])',
			'import mcp_1c_runtime_server as srv',
			'ws = sys.argv[2] or None',
			'st = json.loads(srv.runtime_1c_status(workspace_root=ws))',
			'conn_res = None',
			'if st.get("ib", {}).get("configured") and st.get("ib", {}).get("safe") and st.get("binaries", {}).get("1cv8"):',
			'    conn_res = json.loads(srv.runtime_1c_check_connection(timeout_sec=45, workspace_root=ws))',
			'print(json.dumps({"status": st, "connection": conn_res}, ensure_ascii=False))',
		].join('\n');

		this.postLog('Проверка runtime_1c (статус инструментов и подключение к ИБ разработки)…');
		const procRes = await runChildProcess(
			pythonCmd,
			['-c', pySnippet, scriptsDir, root ?? ''],
			{
				cwd: root,
				env: this.buildPythonEnv(root),
				timeoutMs: 65_000,
			}
		);
		if (procRes.exitCode !== 0 && !procRes.stdout.trim()) {
			const errMsg = `Ошибка проверки runtime_1c (код ${procRes.exitCode}): ${procRes.stderr || 'нет вывода'}`;
			this.postLog(errMsg, 'error');
			void vscode.window.showErrorMessage(errMsg);
			return;
		}
		let parsed: {
			status?: {
				ok?: boolean;
				status?: string;
				env_file?: string | null;
				resolved_vanessa_epf?: string | null;
				binaries?: Record<string, string | null>;
				ib?: { configured?: boolean; safe?: boolean; target?: string | null; safety_note?: string };
			};
			connection?: {
				ok?: boolean;
				status?: string;
				generation_id?: string | null;
				message?: string;
				output_tail?: string;
			} | null;
		};
		try {
			const lastLine = procRes.stdout.trim().split(/\r?\n/).pop() ?? '{}';
			parsed = JSON.parse(lastLine) as typeof parsed;
		} catch (err) {
			const errMsg = `Не удалось разобрать ответ runtime_1c: ${err instanceof Error ? err.message : String(err)}`;
			this.postLog(`${errMsg}\n${procRes.stdout}`, 'error');
			void vscode.window.showErrorMessage(errMsg);
			return;
		}

		const st = parsed.status;
		const bins = st?.binaries ?? {};
		const foundBins = Object.entries(bins)
			.filter(([, v]) => Boolean(v))
			.map(([k]) => k)
			.join(', ') || 'не найдены';
		this.postLog(
			`runtime_1c статус: ${st?.status ?? '?'} | env=${st?.env_file ?? 'не найден'} | бинарники: ${foundBins} | ` +
			`ИБ: ${st?.ib?.target ?? 'не задана'} (guard=${st?.ib?.safety_note ?? '?'})` +
			(st?.resolved_vanessa_epf ? ` | Vanessa EPF: ${st.resolved_vanessa_epf}` : '')
		);

		const conn = parsed.connection;
		if (conn) {
			if (conn.ok) {
				const okMsg = `runtime_1c: связь с ${st?.ib?.target ?? 'ИБ'} установлена (ConfigGenerationID=${conn.generation_id ?? 'н/д'}).`;
				this.postLog(okMsg);
				notifyQuiet('runtime_1c: подключение к ИБ разработки подтверждено');
				void vscode.window.showInformationMessage(okMsg);
			} else {
				const warnMsg = `runtime_1c: проверка ИБ завершилась со статусом ${conn.status ?? 'failed'}: ${conn.message ?? conn.output_tail ?? ''}`;
				this.postLog(warnMsg, 'warn');
				void vscode.window.showWarningMessage(warnMsg);
			}
		} else {
			const infoMsg = st?.ib?.configured && !st?.ib?.safe
				? `runtime_1c: подключение к ${st.ib.target} заблокировано защитой (${st.ib.safety_note}).`
				: `runtime_1c: статус проверен (бинарники: ${foundBins}).`;
			void vscode.window.showInformationMessage(infoMsg);
		}
	}

	private async buildDataConnectorCfe(): Promise<void> {
		const root = getWorkspaceRootFallback();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте папку проекта для сборки AGY_DataConnector.cfe.');
			return;
		}

		const srcEdtDir = path.join(this.context.extensionUri.fsPath, 'resources', 'data-connector-edt', 'AGY_DataConnector');
		if (!fssync.existsSync(srcEdtDir)) {
			void vscode.window.showErrorMessage(`Исходники расширения не найдены: ${srcEdtDir}`);
			return;
		}

		const rawEnv = fssync.existsSync(path.join(root, '.env')) ? parseDotEnv(await fs.readFile(path.join(root, '.env'), 'utf8')) : new Map<string, string>();
		const cfg = projectConfiguration(root);
		const onecBinDir = (rawEnv.get('ONEC_BIN_PATH') ?? cfg.get<string>('platform.path', '') ?? '').trim();
		const edtCliRaw = (rawEnv.get('EDT_CLI_PATH') ?? cfg.get<string>('edt.path', '') ?? '').trim();

		const isWin = process.platform === 'win32';
		const edtCli = edtCliRaw || (isWin ? '1cedtcli.exe' : '1cedtcli');
		const ibcmd = onecBinDir ? path.join(onecBinDir, isWin ? 'ibcmd.exe' : 'ibcmd') : (isWin ? 'ibcmd.exe' : 'ibcmd');
		const v8 = onecBinDir ? path.join(onecBinDir, isWin ? '1cv8.exe' : '1cv8') : (isWin ? '1cv8.exe' : '1cv8');

		const outDir = fssync.existsSync(path.join(root, 'cfe')) ? path.join(root, 'cfe') : path.join(root, 'build');
		await fs.mkdir(outDir, { recursive: true });
		const outCfe = path.join(outDir, 'AGY_DataConnector.cfe');

		const stageDir = path.join(root, 'build', 'agy-connector-stage');
		const wsDir = path.join(stageDir, 'edt-ws');
		const xmlDir = path.join(stageDir, 'xml');
		const tmpIbDir = path.join(stageDir, 'tmp-ib');
		await fs.rm(stageDir, { recursive: true, force: true });
		await fs.mkdir(stageDir, { recursive: true });

		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: 'Сборка AGY_DataConnector.cfe…',
				cancellable: false,
			},
			async (progress) => {
				try {
					progress.report({ message: '1/4 Импорт и экспорт EDT → XML…' });
					this.postLog(`Сборка AGY_DataConnector.cfe из ${srcEdtDir}…`);

					const impRes = await runChildProcess(edtCli, ['-data', wsDir, '-command', 'import', '--project', srcEdtDir], { cwd: root });
					if (impRes.exitCode !== 0) {
						throw new Error(`1cedtcli import завершился с кодом ${impRes.exitCode}: ${impRes.stderr || impRes.stdout}`);
					}
					const expRes = await runChildProcess(edtCli, ['-data', wsDir, '-command', 'export', '--project-name', 'AGY_КоннекторДанных', '--configuration-files', xmlDir], { cwd: root });
					if (expRes.exitCode !== 0) {
						throw new Error(`1cedtcli export завершился с кодом ${expRes.exitCode}: ${expRes.stderr || expRes.stdout}`);
					}

					progress.report({ message: '2/4 Создание временной ИБ и расширения (ibcmd)…' });
					const ibRes = await runChildProcess(ibcmd, ['infobase', 'create', `--database-path=${tmpIbDir}`], { cwd: root });
					if (ibRes.exitCode !== 0) {
						throw new Error(`ibcmd infobase create завершился с кодом ${ibRes.exitCode}: ${ibRes.stderr || ibRes.stdout}`);
					}
					const extRes = await runChildProcess(ibcmd, ['extension', 'create', `--database-path=${tmpIbDir}`, '--name=AGY_КоннекторДанных', '--name-prefix=аги_', '--purpose=add-on'], { cwd: root });
					if (extRes.exitCode !== 0) {
						throw new Error(`ibcmd extension create завершился с кодом ${extRes.exitCode}: ${extRes.stderr || extRes.stdout}`);
					}

					progress.report({ message: '3/4 Загрузка XML и обновление БД (1cv8)…' });
					const commonDesigner = ['DESIGNER', '/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash', '/F', tmpIbDir];
					const loadRes = await runChildProcess(v8, [...commonDesigner, '/LoadConfigFromFiles', xmlDir, '-Extension', 'AGY_КоннекторДанных', '/Out', path.join(stageDir, 'load.log')], { cwd: root });
					if (loadRes.exitCode !== 0) {
						throw new Error(`1cv8 LoadConfigFromFiles завершился с кодом ${loadRes.exitCode}`);
					}
					const updRes = await runChildProcess(v8, [...commonDesigner, '/UpdateDBCfg', '-Extension', 'AGY_КоннекторДанных', '/Out', path.join(stageDir, 'upd.log')], { cwd: root });
					if (updRes.exitCode !== 0) {
						throw new Error(`1cv8 UpdateDBCfg завершился с кодом ${updRes.exitCode}`);
					}

					progress.report({ message: '4/4 Выгрузка .cfe…' });
					const dumpRes = await runChildProcess(v8, [...commonDesigner, '/DumpCfg', outCfe, '-Extension', 'AGY_КоннекторДанных', '/Out', path.join(stageDir, 'dump.log')], { cwd: root });
					if (dumpRes.exitCode !== 0) {
						throw new Error(`1cv8 DumpCfg завершился с кодом ${dumpRes.exitCode}`);
					}

					this.postLog(`Универсальное расширение собрано: ${outCfe}`);
					notifyQuiet('AGY_DataConnector.cfe собран');
					void vscode.window.showInformationMessage(`Расширение собрано: ${outCfe}`);
				} catch (err) {
					const errMsg = `Ошибка сборки AGY_DataConnector.cfe: ${err instanceof Error ? err.message : String(err)}`;
					this.postLog(errMsg);
					void vscode.window.showErrorMessage(errMsg);
				}
			}
		);
	}

	private async downloadVanessaComponents(): Promise<void> {
		const root = getWorkspaceRootFallback();
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Загрузка Vanessa Automation ${PINNED_VANESSA_TAG} и VanessaExt…`,
				cancellable: false,
			},
			async (progress) => {
				try {
					progress.report({ message: `Vanessa Automation ${PINNED_VANESSA_TAG}…` });
					const vaPath = await downloadVanessaAutomation(this.context);
					this.postLog(`Vanessa Automation ${PINNED_VANESSA_TAG} загружена: ${vaPath}`);

					progress.report({ message: 'VanessaExt…' });
					const extPath = await downloadVanessaExt(this.context);
					this.postLog(`VanessaExt загружен: ${extPath}`);

					if (root) {
						await this.saveProjectEnv(root, {
							VANESSA_AUTOMATION_EPF: vaPath,
							VANESSA_EXT_PATH: extPath,
						});
					}
					notifyQuiet('Компоненты Vanessa загружены');
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					this.postLog(`Ошибка загрузки Vanessa: ${msg}`, 'error');
					void vscode.window.showErrorMessage(`Ошибка загрузки Vanessa: ${msg}`);
				}
			}
		);
	}

	public async runBundledElementAction(
		action: 'edt_automation.sbsl' | 'vanessa_runner.sbsl' | 'sppr_bridge.sbsl' | 'custom'
	): Promise<void> {
		const root = getWorkspaceRootFallback();
		const executorPath = resolveProjectElementExecutor(root);
		if (!executorPath) {
			const msg = 'Интерпретатор «1С:Предприятие.Элемент Скрипт» (executor) не найден. Укажите путь в настройке 1c-agy-tools.element.path или ELEMENT_EXECUTOR_PATH в .env.';
			this.postLog(msg, 'warn');
			void vscode.window.showWarningMessage(msg);
			return;
		}

		let scriptPath: string | undefined;
		let method: string | undefined;
		let scriptArgs: string[] = [];

		if (action === 'custom') {
			const activeDoc = vscode.window.activeTextEditor?.document;
			if (activeDoc && activeDoc.fileName.endsWith('.sbsl')) {
				scriptPath = activeDoc.fileName;
			} else {
				const uris = await vscode.window.showOpenDialog({
					canSelectFolders: false,
					canSelectFiles: true,
					canSelectMany: false,
					defaultUri: root ? vscode.Uri.file(root) : undefined,
					filters: { 'Скрипты 1С:Элемент (*.sbsl)': ['sbsl'] },
					title: 'Выберите скрипт 1С:Элемент (.sbsl)',
				});
				scriptPath = uris?.[0]?.fsPath;
			}
		} else {
			scriptPath = bundledSbslScriptPath(this.context, action);
			if (action === 'edt_automation.sbsl' && root) {
				const envData = await this.readProjectEnv(root);
				method = 'ПроверитьПроект';
				scriptArgs = [
					path.resolve(root, envData.values.EDT_PROJECT_SRC || './src'),
					path.join(root, 'build', 'edt-workspace'),
				];
			} else if (action === 'sppr_bridge.sbsl' && root) {
				const sppr = readSpprSettings(root);
				method = 'Синхронизировать';
				scriptArgs = [
					path.resolve(root, sppr.exchangeDir),
					root,
					path.join(root, 'features', 'sppr'),
				];
			}
		}

		if (!scriptPath) {
			return;
		}

		const result = await runElementScript(scriptPath, { method, args: scriptArgs, cwd: root }, root);
		if (!result) {
			return;
		}
		if (result.stdout) {
			this.postLog(result.stdout);
		}
		if (result.stderr) {
			this.postLog(result.stderr, result.exitCode === 0 ? 'info' : 'error');
		}
		if (result.exitCode === 0) {
			notifyQuiet(`Скрипт 1С:Элемент выполнен (${path.basename(scriptPath)})`);
		} else {
			void vscode.window.showErrorMessage(`Скрипт ${path.basename(scriptPath)} завершился с кодом ${result.exitCode}.`);
		}
	}
}

class AgyQuickActionItem extends vscode.TreeItem {
	constructor(
		label: string,
		iconId: string,
		commandId: string,
		tooltip: string,
	) {
		super(label, vscode.TreeItemCollapsibleState.None);
		this.iconPath = new vscode.ThemeIcon(iconId);
		this.tooltip = tooltip;
		this.command = {
			command: commandId,
			title: label,
		};
	}
}

class AgyQuickActionsTreeProvider implements vscode.TreeDataProvider<AgyQuickActionItem> {
	getTreeItem(element: AgyQuickActionItem): vscode.TreeItem {
		return element;
	}

	getChildren(): AgyQuickActionItem[] {
		return [
			new AgyQuickActionItem(
				'Открыть AGY Фабрику & Настройки',
				'settings-gear',
				'1c-agy-tools.agy.openControlCenter',
				'Открыть единый графический центр настройки .env, RAG, Vanessa, 1С:Элемент и СППР',
			),
			new AgyQuickActionItem(
				'Настройки расширения (1C-AGY Tools)',
				'gear',
				'1c-agy-tools.tools.openSettings',
				'Открыть параметры 1C-AGY Tools в настройках редактора',
			),
			new AgyQuickActionItem(
				'Установить 1c-agy-plugin в Antigravity',
				'rocket',
				'1c-agy-tools.agy.installPlugin',
				'Установить встроенный плагин 1c-agy-plugin в ~/.gemini/config/plugins/1c-agy-plugin',
			),
			new AgyQuickActionItem(
				'Обновить Markdown-базу EDT',
				'book',
				'1c-agy-tools.agy.syncEdtDocs',
				'Сгенерировать Markdown-описание метаданных 1C:EDT',
			),
			new AgyQuickActionItem(
				'Настроить Python .venv для RAG',
				'terminal',
				'1c-agy-tools.agy.setupPythonEnv',
				'Создать локальное виртуальное окружение Python и установить зависимости RAG',
			),
			new AgyQuickActionItem(
				'Запустить Docker PostgreSQL pgvector',
				'server-environment',
				'1c-agy-tools.agy.startRagDocker',
				'Запустить или создать контейнер pg-rag-18',
			),
			new AgyQuickActionItem(
				'Инициализировать схему RAG БД',
				'database',
				'1c-agy-tools.agy.initRagDb',
				'Создать таблицы и векторные индексы pgvector',
			),
			new AgyQuickActionItem(
				'Загрузить базу знаний 1С в RAG',
				'cloud-upload',
				'1c-agy-tools.agy.loadRagKb',
				'Проиндексировать документацию и метаданные в PostgreSQL pgvector',
			),
			new AgyQuickActionItem(
				'Тестовый поиск по RAG 1С',
				'search',
				'1c-agy-tools.agy.queryRag',
				'Выполнить тестовый семантический запрос к базе знаний RAG',
			),
			new AgyQuickActionItem(
				'Выполнить скрипт 1С:Элемент (.sbsl)',
				'play',
				'1c-agy-tools.element.runScript',
				'Запустить сценарий 1С:Элемент Скрипт через executor',
			),
			new AgyQuickActionItem(
				'СППР: Полная синхронизация',
				'sync',
				'1c-agy-tools.sppr.syncAll',
				'Импорт сценариев/требований и выгрузка шагов Vanessa в 1С:СППР',
			),
			new AgyQuickActionItem(
				'Хранилище → EDT (ветка 1C-REP)',
				'repo-sync',
				'1c-agy-tools.repoSync.syncToGitBranch',
				'Обновить ИБ из Хранилища 1С, выгрузить XML, сконвертировать в EDT и обновить ветку Git',
			),
			new AgyQuickActionItem(
				'Инструкция: настройка, отладка, тесты',
				'question',
				'1c-agy-tools.agy.openGuide',
				'Открыть подробное руководство по настройке, отладке и тестированию 1C-AGY Tools',
			),
		];
	}
}

/**
 * Регистрирует панель управления «1C: AGY Фабрика & Настройка» и все команды AGY / 1С:Элемент.
 */
export function registerAgyFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const provider = new AgyControlCenterProvider(context);
	const treeProvider = new AgyQuickActionsTreeProvider();

	return [
		vscode.window.registerTreeDataProvider('1c-agy-tools-quick-actions', treeProvider),
		vscode.commands.registerCommand('1c-agy-tools.agy.openControlCenter', () => provider.openPanel()),
		vscode.commands.registerCommand('1c-agy-tools.gitlab.importProject', () => provider.openPanel('gitlab', 'gl-import-card')),
		vscode.commands.registerCommand('1c-agy-tools.agy.openGuide', async () => {
			const guideUri = vscode.Uri.file(path.join(context.extensionPath, 'README.md'));
			await vscode.commands.executeCommand('markdown.showPreview', guideUri);
		}),
		vscode.commands.registerCommand('1c-agy-tools.agy.syncEdtDocs', () => provider.runSyncEdtDocs()),
		vscode.commands.registerCommand('1c-agy-tools.agy.setupPythonEnv', () => provider.setupPythonVenv()),
		vscode.commands.registerCommand('1c-agy-tools.agy.startRagDocker', () => provider.startRagDockerContainer()),
		vscode.commands.registerCommand('1c-agy-tools.agy.initRagDb', () => provider.initRagSchema()),
		vscode.commands.registerCommand('1c-agy-tools.agy.loadRagKb', () => provider.loadRagKnowledgeBase()),
		vscode.commands.registerCommand('1c-agy-tools.agy.queryRag', (q?: string) => provider.queryRagDatabase(q)),
		vscode.commands.registerCommand('1c-agy-tools.agy.installPlugin', () => provider.installPluginToAntigravity()),
		vscode.commands.registerCommand('1c-agy-tools.element.runScript', () => provider.runBundledElementAction('custom')),
	];
}
