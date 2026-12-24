/**
 * Асинхронный движок CLI 1С:EDT (`1cedtcli`, `0 *Sync(` вызовов, `0` инъекции в терминал):
 * - per-workspace FIFO-очередь (`workspaceQueues`) против гонок за `.metadata/.lock`;
 * - неразрушающий контроль блокировки рабочей области (`editorHoldsWorkspace` + `detectGuiEdtProcessForWorkspace`)
 *   и однократный повтор с задержкой при переходной блокировке после завершения предыдущей CLI-команды;
 * - уникальный временный `-ini-file` на каждый запуск с очисткой в `finally`;
 * - надёжная отвязка проекта `detachProjectReliable` с восстановлением закрытых/повреждённых проектов Eclipse;
 * - конвертация `convertSourcesWithEdt` и экспорт `runEdtExports` для `incrementalSync`.
 *
 * @module edt/edtCliEngine
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	findEdtInstallations,
	findEdtInstallationsAsync,
	pickEdtInstallation,
	type EdtInstallation,
} from '../../shared/runtime/edtInstallLocator';
import { edtStartDataDirectory } from '../../shared/runtime/edtInstallLocator';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import { logger } from '../../shared/runtime/structuredLogger';
import { runCancellableCommand } from '../../shared/runtime/vscodeProcessRunner';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import {
	directoryKey,
	edtTemporaryDir,
	isEdtProject,
	type SourceFormat,
} from '../../shared/workspace/layoutScanner';
import {
	ensureWorkspaceTrusted,
	projectConfiguration,
	WORKSPACE_TRUST_REQUIRED,
} from '../../shared/workspace/projectContextAdapter';
import {
	iniSetVm,
	javaExecutable,
	launcherJava,
	recordedJavaFeatures,
	requiredJavaFeature,
	vmFromIni,
} from '../ibases/platformLauncher';
import {
	isClosedEdtProjectDeleteError,
	materializeMinimalEdtProjectStub,
	resolveEdtExtensionMetadataRegistrationDir,
	resolveRegisteredEdtProjectLocation,
} from '../projects/projectRemovalCore';
import { createPlatformTask, TaskOutputChain } from '../tasks/platformTask';
import {
	baseProjectOfManifest,
	buildEdtArgs,
	cleanupStaleEdtStagingDirs,
	CONVERTED_CONFIGURATION_DIR,
	createEdtStagingDir,
	describeEdtFailure,
	designerExtensionBase,
	designerExtensionBaseAsync,
	detectGuiEdtProcessForWorkspace,
	EDT_NOT_FOUND_MESSAGE,
	EDT_TASK_TYPE,
	EDT_WORKSPACE_BUSY_MESSAGE,
	edtBaseProjectOf,
	edtBaseProjectOfAsync,
	EdtCommandError,
	edtErrorLine,
	edtExitMessage,
	edtFailureMessage,
	edtJavaRequiredMessage,
	edtProjectName,
	edtRunResult,
	explainEdtFailure,
	isEdtWorkspaceBusyOutput,
	isGuiEdtCommandForWorkspace,
	isProjectRegistered,
	listRegisteredProjects,
	outputTail,
	withBaseProject,
	type EdtBaseLookup,
	type EdtBaseLookupAsync,
	type EdtCommand,
	type EdtRunResult,
	type EdtSettings,
	type TaskOutputChainLike,
} from './edtCliCore';

export {
	baseProjectOfManifest,
	buildEdtArgs,
	cleanupStaleEdtStagingDirs,
	CONVERTED_CONFIGURATION_DIR,
	createEdtStagingDir,
	describeEdtFailure,
	designerExtensionBase,
	designerExtensionBaseAsync,
	detectGuiEdtProcessForWorkspace,
	EDT_NOT_FOUND_MESSAGE,
	EDT_TASK_TYPE,
	EDT_WORKSPACE_BUSY_MESSAGE,
	edtBaseProjectOf,
	edtBaseProjectOfAsync,
	EdtCommandError,
	edtErrorLine,
	edtExitMessage,
	edtFailureMessage,
	edtJavaRequiredMessage,
	edtProjectName,
	edtRunResult,
	explainEdtFailure,
	isEdtWorkspaceBusyOutput,
	isGuiEdtCommandForWorkspace,
	isProjectRegistered,
	listRegisteredProjects,
	outputTail,
	withBaseProject,
	type EdtBaseLookup,
	type EdtBaseLookupAsync,
	type EdtCommand,
	type EdtRunResult,
	type EdtSettings,
	type TaskOutputChainLike,
};

const log = logger.scope('edt');

/** Рабочая область по умолчанию: рядом со сборкой проекта. */
const DEFAULT_WORKSPACE_DIR = 'edt-workspace';

/** Задержка перед однократным повтором при переходной блокировке `.metadata/.lock`, мс. */
const LOCK_RETRY_BACKOFF_MS = 1500;

/** Окно времени после завершения прошлой CLI-команды, в котором возможна гонка за снятие `.metadata/.lock`. */
const RECENT_CLI_EXIT_WINDOW_MS = 15_000;

/** Ограничение на число отслеживаемых рабочих областей в памяти. */
const MAX_CLI_EXIT_TRACKING = 128;

/** Очереди запуска по нормализованному пути рабочей области (`directoryKey(path.resolve(workspaceDir))`). */
const workspaceQueues = new Map<string, Promise<void>>();

/** Время последнего завершения `1cedtcli` по ключу рабочей области. */
const lastCliExitByWorkspace = new Map<string, number>();

function workspaceQueueKey(workspaceDir: string): string {
	return directoryKey(path.resolve(workspaceDir));
}

function recordWorkspaceCliExit(wsKey: string): void {
	const now = Date.now();
	lastCliExitByWorkspace.set(wsKey, now);
	if (lastCliExitByWorkspace.size > MAX_CLI_EXIT_TRACKING) {
		for (const [k, ts] of lastCliExitByWorkspace) {
			if (now - ts > RECENT_CLI_EXIT_WINDOW_MS) {
				lastCliExitByWorkspace.delete(k);
			}
		}
		if (lastCliExitByWorkspace.size > MAX_CLI_EXIT_TRACKING) {
			const oldest = lastCliExitByWorkspace.keys().next().value;
			if (oldest !== undefined) {
				lastCliExitByWorkspace.delete(oldest);
			}
		}
	}
}

function enqueueWorkspaceOperation<T>(workspaceDir: string, operation: () => Promise<T>): Promise<T> {
	const key = workspaceQueueKey(workspaceDir);
	const previous = workspaceQueues.get(key) ?? Promise.resolve();
	const current = previous.catch(() => undefined).then(operation);
	const tail = current.then(
		() => undefined,
		() => undefined
	);
	workspaceQueues.set(key, tail);
	void tail.finally(() => {
		if (workspaceQueues.get(key) === tail) {
			workspaceQueues.delete(key);
		}
	});
	return current;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

async function readOptional(filePath: string): Promise<string | undefined> {
	try {
		return await fs.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

/**
 * Определение задачи графической EDT на рабочей области: по нему команды
 * узнают, что редактор держит рабочую область.
 */
export function edtEditorTaskDefinition(workspaceDir: string): vscode.TaskDefinition {
	return { type: EDT_TASK_TYPE, command: 'open', workspace: path.resolve(workspaceDir) };
}

/** Открыта ли графическая EDT на рабочей области командой «Запустить EDT». */
function editorHoldsWorkspace(workspaceDir: string): boolean {
	const wanted = workspaceQueueKey(workspaceDir);
	return vscode.tasks.taskExecutions.some((execution) => {
		const definition = execution.task.definition;
		return (
			definition.type === EDT_TASK_TYPE &&
			definition.command === 'open' &&
			typeof definition.workspace === 'string' &&
			workspaceQueueKey(definition.workspace) === wanted
		);
	});
}

/**
 * Читает настройки EDT проекта.
 */
export function readEdtSettings(root: string | undefined = currentRoot()): EdtSettings {
	const config = projectConfiguration(root);
	return {
		path: config.get<string>('edt.path', ''),
		version: config.get<string>('edt.version', ''),
		workspace: config.get<string>('edt.workspace', ''),
		timeoutSeconds: config.get<number>('edt.timeoutSeconds', 3600),
		vmargs: config.get<string[]>('edt.vmargs', []),
		java: config.get<string>('edt.java', ''),
	};
}

/**
 * Синхронно разрешает установку EDT, которой выполняются команды.
 */
export function resolveEdt(settings: EdtSettings = readEdtSettings()): EdtInstallation | undefined {
	const { installations } = findEdtInstallations(settings.path);
	return pickEdtInstallation(installations, settings.version);
}

/**
 * Асинхронно разрешает установку EDT (`0 sync_fs`).
 */
export async function resolveEdtAsync(settings: EdtSettings = readEdtSettings()): Promise<EdtInstallation | undefined> {
	const { installations } = await findEdtInstallationsAsync(settings.path);
	return pickEdtInstallation(installations, settings.version);
}

/**
 * Корень выгрузок/стейджинга: каталог сборки, а у проекта EDT, открытого как рабочая область,
 * временный каталог.
 */
export function edtStagingRoot(workspaceRoot: string, buildPath: string): string {
	return isEdtProject(workspaceRoot) ? edtTemporaryDir(workspaceRoot) : buildPath;
}

/**
 * Каталог рабочей области для команд EDT.
 */
export function edtWorkspaceDir(
	workspaceRoot: string,
	buildPath: string,
	settings: EdtSettings = readEdtSettings(workspaceRoot)
): string {
	const configured = settings.workspace.trim();
	if (configured) {
		return path.isAbsolute(configured) ? configured : path.join(workspaceRoot, configured);
	}
	if (isEdtProject(workspaceRoot)) {
		return path.join(edtTemporaryDir(workspaceRoot), DEFAULT_WORKSPACE_DIR);
	}
	return path.join(workspaceRoot, buildPath, DEFAULT_WORKSPACE_DIR);
}

function javaBin(vmPath: string): string {
	const base = path.basename(vmPath).toLowerCase();
	if (base === 'java' || base === 'java.exe' || base === 'javaw' || base === 'javaw.exe') {
		return path.dirname(vmPath);
	}
	return vmPath;
}

async function javaExistsAsync(bin: string): Promise<boolean> {
	const java = javaExecutable(bin, process.platform, true);
	const javaw = javaExecutable(bin, process.platform, false);
	return (await fileExists(java)) || (await fileExists(javaw));
}

async function configuredJavaBinAsync(configured: string): Promise<{ bin?: string; error?: string }> {
	const value = configured.trim();
	if (value === '') {
		return {};
	}
	if (value.includes('${')) {
		return { error: 'Укажите полный путь к java.exe для команд 1С:EDT.' };
	}
	const bin = javaBin(value);
	if (!(await javaExistsAsync(bin))) {
		return { error: 'Файл Java для команд 1С:EDT не найден.' };
	}
	return { bin };
}

async function javaBinFromStarterAsync(ini: string): Promise<string | undefined> {
	const preferences = await readOptional(path.join(edtStartDataDirectory(), 'preferences.json'));
	const exe = launcherJava(ini, preferences, true);
	return exe === undefined ? undefined : path.dirname(exe);
}

async function writePrivateIniAsync(
	ini: string,
	bin: string
): Promise<{ iniFile: string; cleanup: () => Promise<void> }> {
	const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-edt-ini-'));
	const iniFile = path.join(tempDir, '1cedt.ini');
	await fs.writeFile(iniFile, iniSetVm(ini, bin), 'utf8');
	return {
		iniFile,
		cleanup: async () => {
			await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
		},
	};
}

/**
 * Асинхронно готовит уникальный временный `-ini-file` с Java для `1cedtcli`.
 */
async function javaForEdtCliAsync(
	installation: EdtInstallation,
	configured: string
): Promise<{ error?: string; iniFile?: string; cleanup?: () => Promise<void> }> {
	const iniPath = path.join(path.dirname(installation.cli), '1cedt.ini');
	const ini = await readOptional(iniPath);
	const chosen = await configuredJavaBinAsync(configured);
	if (chosen.error) {
		return { error: chosen.error };
	}
	if (ini === undefined) {
		if (!chosen.bin) {
			return {};
		}
		return writePrivateIniAsync('', chosen.bin);
	}
	const bin = chosen.bin ?? (vmFromIni(ini) ? undefined : await javaBinFromStarterAsync(ini));
	if (bin) {
		return writePrivateIniAsync(ini, bin);
	}
	if (vmFromIni(ini)) {
		return {};
	}
	const required = requiredJavaFeature(ini);
	if (required === undefined) {
		return {};
	}
	const preferences = await readOptional(path.join(edtStartDataDirectory(), 'preferences.json'));
	const found = preferences === undefined ? [] : recordedJavaFeatures(preferences);
	return { error: edtJavaRequiredMessage(installation.version, required, found) };
}

/**
 * Отключает проект от рабочей области, файлы на диске остаются.
 */
export async function detachProject(
	projectDir: string,
	workspaceDir: string,
	cwd: string,
	output?: TaskOutputChain
): Promise<EdtRunResult> {
	if (!(await fileExists(path.join(projectDir, '.project')))) {
		return { exitCode: 0 };
	}
	const projectName = await edtProjectName(projectDir);
	if (!(await isProjectRegistered(workspaceDir, projectName))) {
		return { exitCode: 0 };
	}
	return runEdtCommand({
		command: 'delete',
		args: ['-y', 'true', projectName],
		title: `EDT: отключение ${projectName}`,
		workspaceDir,
		cwd,
		output,
	});
}

/**
 * Надёжно отключает проект/расширение от рабочей области 1C:EDT (`.metadata/`):
 * сначала пробует штатный `1cedtcli -command delete`, при ошибке закрытого проекта
 * или отсутствии `.project` восстанавливает минимальную заглушку и повторяет `delete` / `clean-up-source`,
 * а при остающейся регистрации выполняет аккуратное удаление каталога `.metadata/.plugins/.../.projects/<name>`.
 */
export async function detachProjectReliable(
	projectDir: string,
	workspaceDir: string,
	cwd: string,
	output?: TaskOutputChain
): Promise<{ detached: boolean; fallbackCleaned: boolean }> {
	const hasDotProject = await fileExists(path.join(projectDir, '.project'));
	const projectName = hasDotProject ? await edtProjectName(projectDir) : path.basename(projectDir);
	if (!(await isProjectRegistered(workspaceDir, projectName))) {
		return { detached: false, fallbackCleaned: false };
	}

	const firstRes = hasDotProject
		? await detachProject(projectDir, workspaceDir, cwd, output).catch(
				(): EdtRunResult => ({ exitCode: 1 })
			)
		: undefined;

	if (!(await isProjectRegistered(workspaceDir, projectName))) {
		return { detached: true, fallbackCleaned: false };
	}

	const shouldTryStubRecovery =
		!hasDotProject || (firstRes !== undefined && isClosedEdtProjectDeleteError(firstRes.error ?? ''));
	if (shouldTryStubRecovery) {
		const registeredLocation = resolveRegisteredEdtProjectLocation(workspaceDir, projectName);
		const stub = await materializeMinimalEdtProjectStub({
			targetDir: registeredLocation,
			workspaceDir,
			projectName,
		});
		try {
			const retryDel = await runEdtCommand({
				command: 'delete',
				args: ['-y', 'true', projectName],
				title: `EDT: отключение ${projectName}`,
				workspaceDir,
				cwd,
				output,
			}).catch((): EdtRunResult => ({ exitCode: 1 }));
			if (
				(await isProjectRegistered(workspaceDir, projectName)) &&
				isClosedEdtProjectDeleteError(retryDel.error ?? '')
			) {
				await runEdtCommand({
					command: 'clean-up-source',
					args: ['--project-name', projectName],
					title: `EDT: восстановление ${projectName}`,
					workspaceDir,
					cwd,
					output,
				}).catch((): EdtRunResult => ({ exitCode: 1 }));
				await runEdtCommand({
					command: 'delete',
					args: ['-y', 'true', projectName],
					title: `EDT: отключение ${projectName}`,
					workspaceDir,
					cwd,
					output,
				}).catch((): EdtRunResult => ({ exitCode: 1 }));
			}
		} finally {
			await stub.cleanup();
		}
		if (!(await isProjectRegistered(workspaceDir, projectName))) {
			return { detached: true, fallbackCleaned: false };
		}
	}

	const regDir = resolveEdtExtensionMetadataRegistrationDir(workspaceDir, projectName);
	if (regDir) {
		await fs
			.rm(regDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
			.catch(() => undefined);
	}
	return { detached: !(await isProjectRegistered(workspaceDir, projectName)), fallbackCleaned: true };
}

/**
 * Подключает проект к рабочей области, если он ещё не подключён.
 */
export async function ensureProjectRegistered(
	projectDir: string,
	workspaceDir: string,
	cwd: string,
	output?: TaskOutputChain,
	installation?: EdtInstallation
): Promise<EdtRunResult> {
	const projectName = await edtProjectName(projectDir);
	if (await isProjectRegistered(workspaceDir, projectName)) {
		return { exitCode: 0 };
	}

	return runEdtCommand({
		command: 'import',
		args: ['--project', projectDir],
		title: `EDT: подключение проекта ${projectName}`,
		workspaceDir,
		cwd,
		output,
		installation,
	});
}

interface EdtExecutionAttempt {
	exitCode: number;
	output: string;
	cancelled: boolean;
}

async function runInBackground(
	command: string,
	cwd: string,
	env: NodeJS.ProcessEnv,
	onOutput: (chunk: string) => void
): Promise<number> {
	const { exitCode } = await runCancellableCommand(command, { cwd, env, onOutput });
	return exitCode >= 0 ? exitCode : 1;
}

async function executeEdtAttempt(
	command: string,
	request: EdtCommand,
	env: NodeJS.ProcessEnv,
	background: boolean,
	wsKey: string
): Promise<EdtExecutionAttempt> {
	let output = '';
	let cancelled = false;
	const onOutput = (chunk: string): void => {
		output = outputTail(output + chunk);
	};

	try {
		let exitCode: number;
		if (background) {
			exitCode = await runInBackground(command, request.cwd, env, onOutput);
		} else {
			exitCode = await new Promise<number>((resolve) => {
				const task = createPlatformTask({
					name: request.title,
					command: () => ({
						command,
						onCancel: () => {
							cancelled = true;
						},
					}),
					cwd: request.cwd,
					env,
					definition: { type: EDT_TASK_TYPE, command: request.command },
					exitCallback: resolve,
					appendOutput: request.output?.append?.(),
					onOutput,
				});
				void vscode.tasks.executeTask(task);
			});
		}
		return { exitCode, output, cancelled };
	} finally {
		recordWorkspaceCliExit(wsKey);
	}
}

function finalizeEdtAttempt(
	request: EdtCommand,
	attempt: EdtExecutionAttempt,
	background: boolean
): EdtRunResult {
	if (background && attempt.output.trim() !== '') {
		log.info(`Вывод «${request.title}»:\n${attempt.output.trim()}`);
	}
	if (attempt.exitCode !== 0) {
		const line = edtErrorLine(attempt.output);
		log.warn(`EDT ${request.command}: код возврата ${attempt.exitCode}${line === undefined ? '' : `: ${line}`}`);
	}
	return edtRunResult(attempt.exitCode, attempt.output, attempt.cancelled);
}

function notStarted(error: string, background: boolean): EdtRunResult {
	if (background) {
		log.warn(error);
	} else {
		void vscode.window.showErrorMessage(error);
	}
	return { exitCode: 1, error };
}

/**
 * Выполняет команду `1cedtcli` задачей VS Code либо в фоне (`output.background = true`).
 * Операции на одной и той же рабочей области `workspaceDir` сериализуются строго FIFO,
 * а разные рабочие области исполняются параллельно с уникальными временными `.ini`.
 */
export async function runEdtCommand(request: EdtCommand): Promise<EdtRunResult> {
	const background = request.output?.background === true;
	if (!ensureWorkspaceTrusted(`EDT ${request.command}`)) {
		return { exitCode: 1, error: WORKSPACE_TRUST_REQUIRED };
	}

	const runtime = ProjectRuntimeContext.getInstance();
	const environmentProblem = runtime.environmentProblem();
	if (environmentProblem) {
		if (!background) {
			void runtime.offerLaunchFix(environmentProblem);
		}
		log.warn(environmentProblem);
		return { exitCode: 1, error: environmentProblem };
	}

	const settings = readEdtSettings();
	const installation = request.installation ?? (await resolveEdtAsync(settings));
	if (!installation) {
		return notStarted(EDT_NOT_FOUND_MESSAGE, background);
	}

	return enqueueWorkspaceOperation(request.workspaceDir, async () => {
		if (editorHoldsWorkspace(request.workspaceDir) || (await detectGuiEdtProcessForWorkspace(request.workspaceDir))) {
			return notStarted(EDT_WORKSPACE_BUSY_MESSAGE, background);
		}

		const java = await javaForEdtCliAsync(installation, settings.java);
		if (java.error) {
			return notStarted(java.error, background);
		}

		try {
			const args = buildEdtArgs(request, settings, java.iniFile);
			const command = buildProcessCommand(installation.cli, args);
			log.info(`EDT ${installation.version}: ${request.command}`);

			const env = runtime.launchEnv();
			const wsKey = workspaceQueueKey(request.workspaceDir);
			const priorExitAt = lastCliExitByWorkspace.get(wsKey);
			const hadRecentPriorCli = priorExitAt !== undefined && Date.now() - priorExitAt <= RECENT_CLI_EXIT_WINDOW_MS;

			const attempt1 = await executeEdtAttempt(command, request, env, background, wsKey);
			if (attempt1.exitCode !== 0 && !attempt1.cancelled && isEdtWorkspaceBusyOutput(attempt1.output)) {
				if (editorHoldsWorkspace(request.workspaceDir) || (await detectGuiEdtProcessForWorkspace(request.workspaceDir))) {
					log.warn(`EDT ${request.command}: рабочая область занята графической EDT`);
					return { exitCode: attempt1.exitCode, error: EDT_WORKSPACE_BUSY_MESSAGE };
				}
				if (hadRecentPriorCli) {
					log.info(
						`EDT ${request.command}: обнаружена переходная блокировка рабочей области после предыдущего CLI, повтор через ${LOCK_RETRY_BACKOFF_MS} мс`
					);
					await delay(LOCK_RETRY_BACKOFF_MS);
					const attempt2 = await executeEdtAttempt(command, request, env, background, wsKey);
					if (attempt2.exitCode !== 0 && !attempt2.cancelled && isEdtWorkspaceBusyOutput(attempt2.output)) {
						log.warn(`EDT ${request.command}: рабочая область остаётся занята после повтора`);
						return { exitCode: attempt2.exitCode, error: EDT_WORKSPACE_BUSY_MESSAGE };
					}
					return finalizeEdtAttempt(request, attempt2, background);
				}
				log.warn(`EDT ${request.command}: рабочая область занята`);
				return { exitCode: attempt1.exitCode, error: EDT_WORKSPACE_BUSY_MESSAGE };
			}

			return finalizeEdtAttempt(request, attempt1, background);
		} finally {
			await java.cleanup?.();
		}
	});
}

// ---------------------------------------------------------------------------
// Conversion & Export helpers (0 sync_fs, 0 vanessa-runner staging)
// ---------------------------------------------------------------------------

/** Что и куда конвертируется; каталоги абсолютные. */
export interface EdtConversion {
	/** Проект EDT или выгрузка конфигуратора. */
	sourceDir: string;
	/** Формат исходного кода: результат будет в другом. */
	format: SourceFormat;
	/** Каталог результата. */
	outputPath: string;
	/** Базовый проект EDT, когда конвертируется расширение. */
	baseProjectDir?: string;
}

/**
 * Конвертирует исходный код между форматами 1С:EDT и конфигуратора.
 */
export async function convertSourcesWithEdt(
	workspaceRoot: string,
	conversion: EdtConversion,
	background = false
): Promise<EdtRunResult> {
	const workspaceDir = edtWorkspaceDir(workspaceRoot, ProjectRuntimeContext.getInstance().getOutPath());
	const output = new TaskOutputChain(background);

	if (conversion.baseProjectDir !== undefined) {
		const registered = await ensureProjectRegistered(conversion.baseProjectDir, workspaceDir, workspaceRoot, output);
		if (registered.exitCode !== 0) {
			return registered;
		}
	}

	if (conversion.format === 'edt') {
		const registered = await ensureProjectRegistered(conversion.sourceDir, workspaceDir, workspaceRoot, output);
		if (registered.exitCode !== 0) {
			return registered;
		}
		await fs.rm(conversion.outputPath, { recursive: true, force: true });
		const name = await edtProjectName(conversion.sourceDir);
		return runEdtCommand({
			command: 'export',
			args: ['--project-name', name, '--configuration-files', conversion.outputPath],
			title: `EDT: выгрузка ${name} в формат конфигуратора`,
			workspaceDir,
			cwd: workspaceRoot,
			output,
		});
	}

	const detached = await detachProject(conversion.outputPath, workspaceDir, workspaceRoot, output);
	if (detached.exitCode !== 0) {
		return detached;
	}
	await fs.rm(conversion.outputPath, { recursive: true, force: true });
	const baseArgs =
		conversion.baseProjectDir === undefined
			? []
			: ['--base-project-name', await edtProjectName(conversion.baseProjectDir)];
	return runEdtCommand({
		command: 'import',
		args: ['--configuration-files', conversion.sourceDir, '--project', conversion.outputPath, ...baseArgs],
		title: `EDT: импорт ${path.basename(conversion.sourceDir)} в проект`,
		workspaceDir,
		cwd: workspaceRoot,
		output,
	});
}

/** Описание шага экспорта проекта 1С:EDT в XML конфигуратора. */
export interface EdtExportProjectStep {
	/** Каталог проекта относительно рабочей области либо абсолютный. */
	projectDir: string;
	/** Каталог выгрузки относительно рабочей области либо абсолютный. */
	target: string;
	/** Каталог базового проекта относительно рабочей области либо абсолютный. */
	baseProjectDir?: string;
}

/** Контекст пакетного экспорта проектов 1С:EDT. */
export interface EdtExportContext {
	/** Корень рабочей области VS Code. */
	workspaceRoot: string;
	/** Каталог сборки относительно рабочей области. */
	buildDir: string;
	/** Вывод шагов: общий терминал или фон. */
	output?: TaskOutputChain;
	/** Явная установка EDT (например, из `EDT_CLI_PATH` в `.env`). */
	installation?: EdtInstallation;
}

/**
 * Минимальный асинхронный экспорт проектов 1С:EDT в формат конфигуратора (для `incrementalSync`).
 */
export async function runEdtExports(
	steps: readonly EdtExportProjectStep[],
	context: EdtExportContext
): Promise<EdtRunResult> {
	if (steps.length === 0) {
		return { exitCode: 0 };
	}
	const workspaceDir = edtWorkspaceDir(context.workspaceRoot, context.buildDir);
	for (const step of steps) {
		if (step.baseProjectDir !== undefined) {
			const regBase = await ensureProjectRegistered(
				path.resolve(context.workspaceRoot, step.baseProjectDir),
				workspaceDir,
				context.workspaceRoot,
				context.output,
				context.installation
			);
			if (regBase.exitCode !== 0) {
				return regBase;
			}
		}
		const projectAbs = path.resolve(context.workspaceRoot, step.projectDir);
		const regProj = await ensureProjectRegistered(
			projectAbs,
			workspaceDir,
			context.workspaceRoot,
			context.output,
			context.installation
		);
		if (regProj.exitCode !== 0) {
			return regProj;
		}
		const target = path.resolve(context.workspaceRoot, step.target);
		await fs.rm(target, { recursive: true, force: true });
		const name = await edtProjectName(projectAbs);
		const exported = await runEdtCommand({
			command: 'export',
			args: ['--project-name', name, '--configuration-files', target],
			title: `EDT: выгрузка ${name}`,
			workspaceDir,
			cwd: context.workspaceRoot,
			output: context.output,
			installation: context.installation,
		});
		if (exported.exitCode !== 0) {
			return exported;
		}
	}
	return { exitCode: 0 };
}
