/**
 * Единый контекст рантайма проекта 1С: пути, `.env`-окружения, привязки ИБ
 * (`.agt/infobase-links.json` + `SecretStorage`), версия платформы и сводка запуска.
 *
 * @module projectRuntimeContext
 */

import * as fsSync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	assertSafeInfobaseOperation,
	resolveInfobasePassword,
	type SecretStorageLike,
} from '../features/ibases/infobaseLinksStore';
import { parseDotEnv } from './runtime/envConfigStore';
import {
	buildEnvironments,
	environmentFiles,
	ownEnvironmentFiles,
	type Environment,
} from './runtime/envConfigStore';
import { readGitBranchDirName } from './runtime/envConfigStore';
import {
	readInfobaseLinksSync,
	type InfobaseLinkEntry,
	type InfobaseLinksFile,
} from './infobaseLinksContract';
import { launchSelectionOverride, outsideLaunchSelection } from './runtime/executionContracts';
import { containsGitBranchVariable, substituteGitBranch } from './runtime/envConfigStore';
import { logger } from './runtime/structuredLogger';
import { BUILD_SUBDIRS, DEFAULT_PATHS } from './runtime/conventions';
import { projectPlatformVersion } from './runtime/platformConfig';
import { projectConfiguration } from './workspace/projectContextAdapter';
import { ACTIVE_ENVIRONMENT_STATE, projectMemento } from './workspace/activeProjectState';
import { infobaseLinksFilePath } from './projectStateDir';
import { currentRoot, runWithProject } from './workspace/activeProjectState';
import { parseInfobaseLinksJson } from './infobaseLinksContract';
import * as fs from 'node:fs/promises';

const log = logger.scope('runtime');

export type EnvironmentEntry = Environment;

/** Разрешённое окружение запуска (`.env` + `.env.<id>` + `.local`). */
export interface ResolvedEnvironment {
	/** Имя выбранного окружения; без него действуют только общие `.env` и `.env.local`. */
	readonly id?: string;
	/** Переменные окружения после наложения слоёв. */
	readonly variables: Record<string, string>;
	/** Прочитанные файлы от слабого к сильному. */
	readonly files: string[];
	/** Ошибка чтения файла окружения, если возникла. */
	readonly error?: string;
}

/** Псевдоним совместимости для потребителей. */
export type LaunchEnvironment = ResolvedEnvironment;

/** Сводка параметров запуска текущего проекта. */
export interface ProjectLaunchSummary {
	readonly infobaseName?: string;
	readonly connect?: string;
	readonly envId?: string;
	readonly envFiles: readonly string[];
	readonly platformVersion?: string;
}

/** Результат выполнения внешнего процесса. */
export interface ProcessExecutionResult {
	success: boolean;
	stdout: string;
	stderr: string;
	exitCode: number;
}

const IB_CONNECTION_ENV_KEYS = ['DEV_IB_CONNECTION', 'IB_CONNECTION', 'ONEC_IB_CONNECTION'] as const;
const IB_USER_ENV_KEYS = ['DEV_IB_USER', 'IB_USER', 'ONEC_IB_USER'] as const;
const IB_PASSWORD_ENV_KEYS = ['DEV_IB_PASSWORD', 'IB_PASSWORD', 'ONEC_IB_PASSWORD'] as const;
const PLATFORM_VERSION_ENV_KEYS = ['ONEC_VERSION', 'V8_VERSION'] as const;

/**
 * Имя переменной из `env`: на Windows ищет уже существующий ключ без учёта
 * регистра, чтобы не дублировать `Path` и `PATH`.
 */
function envName(env: NodeJS.ProcessEnv, name: string): string {
	if (process.platform === 'win32') {
		const lower = name.toLowerCase();
		const existing = Object.keys(env).find((key) => key.toLowerCase() === lower);
		if (existing !== undefined) {
			return existing;
		}
	}
	return name;
}

function firstNonEmptyEnvVar(variables: Readonly<Record<string, string>>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = variables[key]?.trim();
		if (value) {
			return value;
		}
	}
	return undefined;
}

function firstDefinedEnvVar(variables: Readonly<Record<string, string>>, keys: readonly string[]): string | undefined {
	for (const key of keys) {
		const value = variables[key];
		if (value !== undefined && value !== '') {
			return value;
		}
	}
	return undefined;
}

function pickDefaultLink(file: InfobaseLinksFile): InfobaseLinkEntry | undefined {
	if (file.links.length === 0) {
		return undefined;
	}
	if (file.defaultLinkId) {
		const byId = file.links.find((entry) => entry.id === file.defaultLinkId);
		if (byId) {
			return byId;
		}
	}
	return file.links.find((entry) => entry.isDefault === true) ?? file.links[0];
}

function inferInfobaseName(connect: string, root: string): string {
	const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (refMatch?.[1]?.trim()) {
		return refMatch[1].trim();
	}
	const fileMatch = /File\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (fileMatch?.[1]?.trim()) {
		const cleaned = fileMatch[1].trim().replace(/[\\/]+$/, '');
		return path.basename(cleaned) || path.basename(root) || 'Infobase';
	}
	const slashMatch = /[/\\]([^/\\"]+)$/.exec(connect);
	if (slashMatch?.[1]?.trim()) {
		return slashMatch[1].trim();
	}
	return path.basename(root) || 'Infobase';
}

/**
 * Единый синглтон контекста рантайма проекта 1С.
 */
export class ProjectRuntimeContext {
	private static instance: ProjectRuntimeContext | undefined;

	private extensionContext: vscode.ExtensionContext | undefined;
	private extensionPath: string | undefined;
	private memento: vscode.Memento | undefined;
	private secrets: SecretStorageLike | undefined;

	private readonly _onDidChangeActiveEnvironment = new vscode.EventEmitter<string | undefined>();
	public readonly onDidChangeActiveEnvironment: vscode.Event<string | undefined> =
		this._onDidChangeActiveEnvironment.event;

	private readonly _onDidChangeRuntimeState = new vscode.EventEmitter<void>();
	public readonly onDidChangeRuntimeState: vscode.Event<void> =
		this._onDidChangeRuntimeState.event;

	private constructor(context?: vscode.ExtensionContext) {
		if (context) {
			this.setExtensionContext(context);
		}
	}

	/**
	 * Возвращает экземпляр `ProjectRuntimeContext` (синглтон).
	 */
	public static getInstance(context?: vscode.ExtensionContext): ProjectRuntimeContext {
		if (!ProjectRuntimeContext.instance) {
			ProjectRuntimeContext.instance = new ProjectRuntimeContext(context);
		} else if (context) {
			if (!ProjectRuntimeContext.instance.extensionContext) {
				ProjectRuntimeContext.instance.setExtensionContext(context);
			} else {
				if (!ProjectRuntimeContext.instance.extensionPath) {
					ProjectRuntimeContext.instance.extensionPath = context.extensionPath;
				}
				if (!ProjectRuntimeContext.instance.memento) {
					ProjectRuntimeContext.instance.memento = context.workspaceState;
				}
				if (!ProjectRuntimeContext.instance.secrets) {
					ProjectRuntimeContext.instance.secrets = context.secrets;
				}
			}
		}
		return ProjectRuntimeContext.instance;
	}

	/** Сбрасывает синглтон (только для модульных тестов). */
	public static resetForTests(): void {
		ProjectRuntimeContext.instance?._onDidChangeActiveEnvironment.dispose();
		ProjectRuntimeContext.instance?._onDidChangeRuntimeState.dispose();
		ProjectRuntimeContext.instance = undefined;
	}

	/** Сохраняет или обновляет контекст расширения (`extensionPath`, `workspaceState`, `secrets`). */
	public setExtensionContext(context: vscode.ExtensionContext): void {
		this.extensionContext = context;
		this.extensionPath = context.extensionPath;
		this.memento = context.workspaceState;
		this.secrets = context.secrets;
	}

	public getExtensionContext(): vscode.ExtensionContext | undefined {
		return this.extensionContext;
	}

	public getWorkspaceMemento(): vscode.Memento | undefined {
		return this.memento;
	}

	public getExtensionPath(): string | undefined {
		return this.extensionPath;
	}

	public getWorkspaceRoot(): string | undefined {
		return currentRoot();
	}

	public getWorkspaceUri(): vscode.Uri | undefined {
		const root = this.getWorkspaceRoot();
		return root === undefined ? undefined : vscode.Uri.file(root);
	}

	public runWithProjectRoot<T>(root: string, fn: () => T): T {
		return runWithProject(root, fn);
	}

	// -------------------------------------------------------------------------
	// Project paths
	// -------------------------------------------------------------------------

	public getOutPath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('path.out', DEFAULT_PATHS.out);
	}

	public getBuildSubdirPath(subdir: keyof typeof BUILD_SUBDIRS): string {
		return path.posix.join(this.getOutPath().replace(/\\/g, '/'), BUILD_SUBDIRS[subdir]);
	}

	public getDistPath(): string {
		return this.getBuildSubdirPath('dist');
	}

	public getStagingPath(): string {
		return this.getBuildSubdirPath('staging');
	}

	public getCfPath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('path.cf', DEFAULT_PATHS.cf);
	}

	public getCfePath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('path.cfe', DEFAULT_PATHS.cfe);
	}

	public getEpfPath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('path.epf', DEFAULT_PATHS.epf);
	}

	public getErfPath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('path.erf', DEFAULT_PATHS.erf);
	}

	public getAllurePath(): string {
		return projectConfiguration(this.getWorkspaceRoot()).get<string>('components.path.allure', '').trim() || 'allure';
	}

	public getGitBranchDirName(): string | undefined {
		const root = this.getWorkspaceRoot();
		return root ? readGitBranchDirName(root) : undefined;
	}

	public shouldUseTasks(): boolean {
		return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('execution.useTasks', true);
	}

	// -------------------------------------------------------------------------
	// Environments (.env / .env.<id> / .env.*.local)
	// -------------------------------------------------------------------------

	private rootFileNames(root: string | undefined = this.getWorkspaceRoot()): string[] {
		if (!root) {
			return [];
		}
		try {
			return fsSync
				.readdirSync(root, { withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => entry.name);
		} catch {
			return [];
		}
	}

	public discoverEnvironments(): Environment[] {
		return buildEnvironments(this.rootFileNames());
	}

	public discoverEnvFiles(): string[] {
		const names = this.rootFileNames();
		const present = new Set(names);
		const base = ownEnvironmentFiles().filter((file) => present.has(file));
		const envSpecific = buildEnvironments(names).flatMap((env) => env.files);
		return [...base, ...envSpecific];
	}

	private getActiveEnvironmentIdForRoot(root: string | undefined): string | undefined {
		const selected = launchSelectionOverride()?.environment;
		if (selected !== undefined) {
			return selected ?? undefined;
		}
		const value = projectMemento(root, this.memento).get<unknown>(ACTIVE_ENVIRONMENT_STATE);
		return typeof value === 'string' && value !== '' ? value : undefined;
	}

	public getActiveEnvironmentId(): string | undefined {
		return this.getActiveEnvironmentIdForRoot(this.getWorkspaceRoot());
	}

	public async setActiveEnvironmentId(id: string | undefined): Promise<void> {
		const root = this.getWorkspaceRoot();
		await projectMemento(root, this.memento).update(ACTIVE_ENVIRONMENT_STATE, id);
		outsideLaunchSelection(() => {
			this._onDidChangeActiveEnvironment.fire(id);
			this._onDidChangeRuntimeState.fire();
		});
	}

	private resolveEnvironmentForRoot(root: string | undefined): ResolvedEnvironment {
		const id = this.getActiveEnvironmentIdForRoot(root);
		const variables: Record<string, string> = {};
		const files: string[] = [];
		if (!root) {
			return { id, variables, files };
		}
		const lookup = (name: string): string | undefined => variables[name] ?? process.env[name];
		for (const file of environmentFiles(id)) {
			let text: string;
			try {
				text = fsSync.readFileSync(path.join(root, file), 'utf8');
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					continue;
				}
				return { id, variables, files, error: `Файл окружения ${file} не прочитан: ${(error as Error).message}` };
			}
			files.push(file);
			for (const [name, value] of parseDotEnv(text, lookup)) {
				variables[name] = value;
			}
		}
		return { id, variables, files };
	}

	public activeEnvironment(): ResolvedEnvironment {
		return this.resolveEnvironmentForRoot(this.getWorkspaceRoot());
	}

	public getActiveEnvFiles(): string[] {
		return [...this.activeEnvironment().files];
	}

	public environmentProblem(): string | undefined {
		const environment = this.activeEnvironment();
		if (environment.id !== undefined && !this.discoverEnvironments().some((candidate) => candidate.id === environment.id)) {
			return `Окружение «${environment.id}» не найдено в проекте. Выберите другое окружение.`;
		}
		return environment.error;
	}

	public ensureEnvironmentReady(): boolean {
		const problem = this.environmentProblem();
		if (problem === undefined) {
			return true;
		}
		log.warn(problem);
		void this.offerLaunchFix(problem);
		return false;
	}

	private launchEnvForRoot(root: string | undefined, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		const env: NodeJS.ProcessEnv = { ...process.env };
		for (const [name, value] of Object.entries(this.resolveEnvironmentForRoot(root).variables)) {
			env[envName(env, name)] = value;
		}
		return { ...env, ...extra };
	}

	public launchEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		return this.launchEnvForRoot(this.getWorkspaceRoot(), extra);
	}

	// -------------------------------------------------------------------------
	// Infobases (.agt/infobase-links.json + .env + SecretStorage)
	// -------------------------------------------------------------------------

	private substituteConnectionVariables(connect: string, root: string): string {
		if (!containsGitBranchVariable(connect)) {
			return connect;
		}
		const branch = readGitBranchDirName(root);
		return branch === undefined ? connect : substituteGitBranch(connect, branch);
	}

	private guardConnection(connect: string, root: string, env: NodeJS.ProcessEnv): string {
		const resolved = this.substituteConnectionVariables(connect.trim(), root);
		assertSafeInfobaseOperation(resolved, root, env);
		return resolved;
	}

	public async getInfobaseLinks(root?: string): Promise<InfobaseLinksFile> {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return { version: 1, links: [] };
		}
		try {
			const raw = await fs.readFile(infobaseLinksFilePath(targetRoot), 'utf8');
			return parseInfobaseLinksJson(raw);
		} catch {
			return { version: 1, links: [] };
		}
	}

	public getDefaultInfobaseLinkSync(root?: string): InfobaseLinkEntry | undefined {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return undefined;
		}
		const linksFile = readInfobaseLinksSync(targetRoot);
		const entry = pickDefaultLink(linksFile);
		if (!entry) {
			return undefined;
		}
		const env = this.launchEnvForRoot(targetRoot);
		this.guardConnection(entry.connect, targetRoot, env);
		return entry;
	}

	public async getDefaultInfobaseLink(root?: string): Promise<InfobaseLinkEntry | undefined> {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return undefined;
		}
		const linksFile = await this.getInfobaseLinks(targetRoot);
		const entry = pickDefaultLink(linksFile);
		if (!entry) {
			return undefined;
		}
		const env = this.launchEnvForRoot(targetRoot);
		this.guardConnection(entry.connect, targetRoot, env);
		return entry;
	}

	public getIbConnectionValueSync(root?: string): string | undefined {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return undefined;
		}
		const env = this.launchEnvForRoot(targetRoot);
		const linksFile = readInfobaseLinksSync(targetRoot);
		const defaultLink = pickDefaultLink(linksFile);
		if (defaultLink?.connect.trim()) {
			return this.guardConnection(defaultLink.connect, targetRoot, env);
		}
		const envVars = this.resolveEnvironmentForRoot(targetRoot).variables;
		const envConn = firstNonEmptyEnvVar(envVars, IB_CONNECTION_ENV_KEYS);
		if (envConn) {
			return this.guardConnection(envConn, targetRoot, env);
		}
		return undefined;
	}

	public async getIbConnectionValue(root?: string): Promise<string | undefined> {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return undefined;
		}
		const env = this.launchEnvForRoot(targetRoot);
		const defaultLink = await this.getDefaultInfobaseLink(targetRoot);
		if (defaultLink?.connect.trim()) {
			return this.guardConnection(defaultLink.connect, targetRoot, env);
		}
		const envVars = this.resolveEnvironmentForRoot(targetRoot).variables;
		const envConn = firstNonEmptyEnvVar(envVars, IB_CONNECTION_ENV_KEYS);
		if (envConn) {
			return this.guardConnection(envConn, targetRoot, env);
		}
		return undefined;
	}

	public async getActiveIbConnectionValue(root?: string): Promise<string | undefined> {
		return this.getIbConnectionValue(root);
	}

	public async getIbCredentials(root?: string): Promise<{ user: string; password: string }> {
		const targetRoot = root ?? this.getWorkspaceRoot();
		if (!targetRoot) {
			return { user: '', password: '' };
		}
		const env = this.launchEnvForRoot(targetRoot);
		const envVars = this.resolveEnvironmentForRoot(targetRoot).variables;
		const envUser = firstNonEmptyEnvVar(envVars, IB_USER_ENV_KEYS);
		const envPassword = firstDefinedEnvVar(envVars, IB_PASSWORD_ENV_KEYS);

		const defaultLink = await this.getDefaultInfobaseLink(targetRoot);
		if (defaultLink) {
			const secretPwd = await resolveInfobasePassword(this.secrets, defaultLink);
			const linkUser = defaultLink.ibUser?.trim();
			const user = linkUser || envUser || '';
			const canFallbackEnvPwd = !linkUser || !envUser || linkUser === envUser;
			const password = secretPwd ?? (canFallbackEnvPwd ? envPassword : undefined) ?? '';
			return { user, password };
		}

		const envConn = firstNonEmptyEnvVar(envVars, IB_CONNECTION_ENV_KEYS);
		if (envConn) {
			this.guardConnection(envConn, targetRoot, env);
		}

		return {
			user: envUser ?? '',
			password: envPassword ?? '',
		};
	}

	public getEffectivePlatformVersion(options?: { ibLaunchVersion?: string; v8iVersion?: string }): string | undefined {
		const root = this.getWorkspaceRoot();
		let ibLaunchVersion = options?.ibLaunchVersion?.trim() || undefined;
		if (!ibLaunchVersion && root) {
			const linksFile = readInfobaseLinksSync(root);
			const defaultLink = pickDefaultLink(linksFile);
			ibLaunchVersion = defaultLink?.platformVersion?.trim() || undefined;
		}
		return projectPlatformVersion(root, {
			ibLaunchVersion,
			v8iVersion: options?.v8iVersion,
		});
	}

	public async getActiveV8Version(): Promise<string | undefined> {
		const envVersion = firstNonEmptyEnvVar(this.activeEnvironment().variables, PLATFORM_VERSION_ENV_KEYS);
		if (envVersion) {
			return envVersion;
		}
		return this.getEffectivePlatformVersion();
	}

	// -------------------------------------------------------------------------
	// Launch summary & diagnostics
	// -------------------------------------------------------------------------

	public launchSummary(): ProjectLaunchSummary {
		const root = this.getWorkspaceRoot();
		const environment = this.activeEnvironment();
		let infobaseName: string | undefined;
		let connect: string | undefined;
		let linkPlatformVersion: string | undefined;

		if (root) {
			const defaultLink = pickDefaultLink(readInfobaseLinksSync(root));
			if (defaultLink) {
				infobaseName = defaultLink.name;
				connect = this.substituteConnectionVariables(defaultLink.connect, root);
				linkPlatformVersion = defaultLink.platformVersion;
			} else {
				const envConn = firstNonEmptyEnvVar(environment.variables, IB_CONNECTION_ENV_KEYS);
				if (envConn) {
					connect = this.substituteConnectionVariables(envConn, root);
					infobaseName =
						environment.variables.DEV_IB_NAME?.trim() || inferInfobaseName(connect, root);
				}
			}
		}

		const envPlatformVersion = firstNonEmptyEnvVar(environment.variables, PLATFORM_VERSION_ENV_KEYS);
		const platformVersion =
			envPlatformVersion ??
			this.getEffectivePlatformVersion(
				linkPlatformVersion ? { ibLaunchVersion: linkPlatformVersion } : undefined
			);

		return {
			...(infobaseName ? { infobaseName } : {}),
			...(connect ? { connect } : {}),
			...(environment.id !== undefined ? { envId: environment.id } : {}),
			envFiles: environment.files,
			...(platformVersion ? { platformVersion } : {}),
		};
	}

	public launchProblem(): string | undefined {
		return this.environmentProblem();
	}

	public ensureLaunchReady(): boolean {
		return this.ensureEnvironmentReady();
	}

	public async offerLaunchFix(problem?: string): Promise<void> {
		const message = problem ?? this.launchProblem();
		if (!message) {
			return;
		}
		const fixTitle = 'Выбрать окружение';
		const action = await vscode.window.showWarningMessage(message, fixTitle);
		if (action === fixTitle) {
			await vscode.commands.executeCommand('1c-agy-tools.env.selectEnvironment');
		}
	}

	public notifyRuntimeStateChanged(): void {
		this._onDidChangeRuntimeState.fire();
	}
}
