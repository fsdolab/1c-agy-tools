/**
 * Функциональные обработчики команд тестирования (Vanessa Automation, YAxUnit, Allure) (`0 *Sync(`).
 *
 * @module commands/testHandlers
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { acquireExclusiveLock, resolveIbLockPath } from '../features/configuration/ibExecutionGuard';
import { parseAllowedDbs, parseProtectedIbPatterns } from '../features/configuration/incrementalSyncCore';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import { formatRunSummary, readRunSummary, type RunReportFormat } from '../features/testing/core/reportParsers';
import {
	formatLaunchPreface,
	resolveConfigPath,
	vanessaReportTarget,
	vanessaResultDirs,
} from '../features/testing/core/testPlanScheduler';
import { VanessaAdapter } from '../features/testing/vanessaNativeRunner';
import { createPlatformTask } from '../features/tasks/platformTask';
import {
	getAllureReportCommandName,
	getVanessaTestsCommandName,
	getYAxUnitTestsCommandName,
} from '../features/tools/toolsModel';
import { allureJavaHome, ensureAllure, showComponentError } from '../shared/runtime/componentDownloader';
import { DEFAULT_TESTING } from '../shared/runtime/conventions';
import { findFreePort, isRemoteEnvironment, openLocalUrl } from '../shared/runtime/environmentDiagnostics';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { projectPlatformRoots } from '../shared/runtime/platformConfig';
import { decodeProcessOutput } from '../shared/runtime/processExecutor';
import {
	buildCommand,
	buildProcessCommand,
	detectShellType,
	joinCommands,
	PROCESS_HOST_SHELL,
	uniqueResultDirs,
	type DeclaredResultDir,
} from '../shared/runtime/shellCommandBuilder';
import { logger, notifyQuiet } from '../shared/runtime/structuredLogger';
import { runCancellableCommand, type ProcessCommand } from '../shared/runtime/vscodeProcessRunner';
import { needsXvfbWrapper } from '../shared/vanessaComponent';
import { projectConfiguration } from '../shared/workspace/projectContextAdapter';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	readYaxunitExitCode,
	resolveDirectPlatformBinary,
} from '../shared/yaxunitDirectCore';
import {
	commandError,
	type CommandContext,
	createCommandContext,
	ensureWorkspace,
	pathExists,
	readDotEnvMap,
	readJsonObject,
	rejectIfWait,
	reportUnavailable,
} from './commandExecutor';

const log = logger.scope('testing');
const NL = '\n';
const DEFAULT_ALLURE_PORT = 8090;

interface RunReportTarget {
	path: string;
	format: RunReportFormat;
}

async function resolveConfiguredPath(
	workspaceRoot: string,
	explicitSetting: string,
	envVarValue: string | undefined,
	defaultRel: string
): Promise<string | undefined> {
	const explicit = explicitSetting.trim() || envVarValue?.trim() || '';
	if (explicit) {
		return explicit;
	}
	return (await pathExists(path.join(workspaceRoot, defaultRel))) ? defaultRel : undefined;
}

async function resolveRunReportTarget(
	ctx: CommandContext,
	framework: 'vanessa' | 'yaxunit'
): Promise<RunReportTarget | undefined> {
	const workspaceRoot = ctx.runtime.getWorkspaceRoot();
	if (!workspaceRoot) {
		return undefined;
	}
	const config = projectConfiguration(workspaceRoot);
	const envMap = await readDotEnvMap(workspaceRoot);
	if (framework === 'yaxunit') {
		const effectiveConfigPath = await resolveConfiguredPath(
			workspaceRoot,
			config.get<string>('test.path.yaxunitConfig', ''),
			envMap.get('YAXUNIT_CONFIG_PATH'),
			'tools/yaxunit.json'
		);
		if (effectiveConfigPath) {
			const parsed = await readJsonObject(resolveConfigPath(effectiveConfigPath, workspaceRoot));
			const reportPath = parsed?.['reportPath'];
			if (typeof reportPath === 'string' && reportPath.length > 0) {
				return { path: resolveConfigPath(reportPath, workspaceRoot), format: 'junit' };
			}
		}
		return {
			path: path.join(ctx.runtime.getOutPath(), 'yaxunit', 'junit.xml'),
			format: 'junit',
		};
	}

	const vaSettingsRel = await resolveConfiguredPath(
		workspaceRoot,
		config.get<string>('test.path.vanessaSettings', ''),
		envMap.get('VANESSA_SETTINGS_PATH'),
		'tools/VAParams.json'
	);
	if (!vaSettingsRel) {
		return undefined;
	}
	const vaParams = await readJsonObject(resolveConfigPath(vaSettingsRel, workspaceRoot));
	if (!vaParams) {
		return undefined;
	}
	const target = vanessaReportTarget(vaParams, workspaceRoot);
	return target ? { path: target.path, format: target.format } : undefined;
}

async function launchPreface(ctx: CommandContext, ids: readonly string[]): Promise<string | undefined> {
	const root = ctx.runtime.getWorkspaceRoot();
	if (!root) {
		return undefined;
	}
	const text = await formatLaunchPreface(ctx.runtime, root, ids);
	if (text === '') {
		return undefined;
	}
	log.info(text);
	return text;
}

async function withRunReport(
	ctx: CommandContext,
	result: StructuredCommandResult | void,
	framework: 'vanessa' | 'yaxunit',
	startedAtMs: number,
	opts?: CommandExecutionOptions,
	resolvedTarget?: RunReportTarget
): Promise<StructuredCommandResult | void> {
	if (opts?.wait !== true || result === undefined) {
		return result;
	}
	const target = resolvedTarget ?? (await resolveRunReportTarget(ctx, framework));
	if (!target) {
		return {
			...result,
			success: false,
			stderr: [
				result.stderr,
				'Путь отчёта прогона (jUnit или Cucumber JSON) не настроен в конфигурации проекта; результат тестов неизвестен.',
			]
				.filter(Boolean)
				.join(NL),
		};
	}
	const stats = await readRunSummary(target.path, startedAtMs, target.format);
	if (!stats) {
		return {
			...result,
			success: false,
			stderr: [
				result.stderr,
				`Отчёт прогона не найден или не обновился (ожидался: ${target.path}); результат тестов неизвестен.`,
			]
				.filter(Boolean)
				.join(NL),
		};
	}
	const testsGreen = stats.failed === 0 && stats.errors === 0 && stats.total > 0;
	return {
		...result,
		success: result.success && testsGreen,
		stdout: [result.stdout, formatRunSummary(stats)].filter(Boolean).join(NL),
		tests: stats,
	};
}

async function runDirectTestPlan(
	ctx: CommandContext,
	params: {
		framework: 'vanessa' | 'yaxunit';
		frameworkTitle: string;
		progressTitle: string;
		workspaceRoot: string;
		program: ProcessCommand;
		ibConnection: string;
		secrets: string[];
		timeoutMs: number;
		lockOperation: string;
		reportTarget: RunReportTarget;
		startedAtMs: number;
		exitCodePath?: string;
		outLogPath?: string;
		extraLogPath?: string;
		opts?: CommandExecutionOptions;
	}
): Promise<StructuredCommandResult | void> {
	const {
		framework,
		frameworkTitle,
		progressTitle,
		workspaceRoot,
		program,
		ibConnection,
		secrets,
		timeoutMs,
		lockOperation,
		reportTarget,
		startedAtMs,
		exitCodePath,
		outLogPath,
		extraLogPath,
		opts,
	} = params;

	const lockHandle = ibConnection.trim()
		? await acquireExclusiveLock(resolveIbLockPath(workspaceRoot, ibConnection), {
				operation: lockOperation,
				targetLabel: framework,
			})
		: undefined;

	try {
		const executeWithToken = async (token?: vscode.CancellationToken) => {
			const linked = new vscode.CancellationTokenSource();
			let timedOut = false;
			const sub = token?.onCancellationRequested(() => linked.cancel());
			const timer = setTimeout(() => {
				timedOut = true;
				linked.cancel();
			}, timeoutMs);
			try {
				const res = await runCancellableCommand(program, {
					cwd: workspaceRoot,
					token: linked.token,
					onOutput: (chunk) => log.info(maskSecrets(chunk, secrets)),
				});
				const exitCodeFromFile = exitCodePath ? await readYaxunitExitCode(exitCodePath) : undefined;
				const extraTexts: string[] = [res.stdout];
				for (const logPath of [outLogPath, extraLogPath]) {
					if (logPath && (await pathExists(logPath))) {
						const decoded = maskSecrets(decodeProcessOutput(await fs.readFile(logPath)), secrets).trim();
						if (decoded) {
							extraTexts.push(decoded);
						}
					}
				}
				const effectiveCode = exitCodeFromFile ?? res.exitCode;
				const timeoutSec = Math.round(timeoutMs / 1000);
				const stderrText =
					timedOut && !token?.isCancellationRequested
						? [res.stderr, `Превышен таймаут ${frameworkTitle} (${timeoutSec} с).`].filter(Boolean).join(NL)
						: res.stderr;
				return {
					success: effectiveCode === 0 && !res.cancelled && !timedOut,
					exitCode: effectiveCode,
					stdout: maskSecrets(extraTexts.filter(Boolean).join(NL), secrets),
					stderr: maskSecrets(stderrText, secrets),
					cancelled: res.cancelled && !timedOut,
				};
			} finally {
				clearTimeout(timer);
				sub?.dispose();
				linked.dispose();
			}
		};

		if (opts?.wait === true) {
			const procResult = await executeWithToken();
			return withRunReport(ctx, procResult, framework, startedAtMs, opts, reportTarget);
		}

		const procResult = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: progressTitle,
				cancellable: true,
			},
			(_progress, token) => executeWithToken(token)
		);

		if (procResult.cancelled) {
			notifyQuiet(`Прогон ${frameworkTitle} отменён`);
			return;
		}
		const summary = await readRunSummary(reportTarget.path, startedAtMs, reportTarget.format);
		if (summary) {
			const summaryText = formatRunSummary(summary);
			log.info(summaryText);
			if (summary.failed === 0 && summary.errors === 0 && summary.total > 0) {
				notifyQuiet(summaryText);
			} else {
				void vscode.window.showWarningMessage(summaryText);
			}
		} else if (!procResult.success) {
			void vscode.window.showErrorMessage(
				`${frameworkTitle} завершился с кодом ${procResult.exitCode}. Подробности в журнале «1C-AGY Tools».`
			);
		}
	} finally {
		await lockHandle?.release().catch(() => undefined);
	}
}

/** Запускает тесты Vanessa Automation. */
export async function runVanessa(
	extensionContext?: vscode.ExtensionContext,
	mode: 'normal' = 'normal',
	opts?: CommandExecutionOptions
): Promise<StructuredCommandResult | void> {
	const ctx = createCommandContext(extensionContext, opts);
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		if (opts?.wait === true) {
			return commandError('Откройте рабочую область с проектом 1С');
		}
		return;
	}
	if (!extensionContext) {
		return reportUnavailable('Для запуска Vanessa Automation требуется контекст расширения.', opts);
	}

	const commandName = getVanessaTestsCommandName(mode);
	const config = projectConfiguration(workspaceRoot);
	const runner = config.get<string>('test.vanessa.runner', 'direct');
	const baseFeatures = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
	const targetPath = path.resolve(workspaceRoot, baseFeatures);
	const startedAtMs = Date.now();
	const runTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-vanessa-'));

	try {
		const adapter = new VanessaAdapter(ctx.runtime, extensionContext);
		const plan = await adapter.buildDirectRunPlan(targetPath, runTmpDir, runner === 'element');
		const program: ProcessCommand | undefined = plan.tool === 'direct' ? plan.program : plan.args[0];
		if (!program) {
			return reportUnavailable('Не удалось сформировать план запуска Vanessa Automation.', opts);
		}
		return await runDirectTestPlan(ctx, {
			framework: 'vanessa',
			frameworkTitle: 'Vanessa Automation',
			progressTitle: commandName.title,
			workspaceRoot,
			program,
			ibConnection: plan.ibLockConnection ?? '',
			secrets: [...(plan.secretsToMask ?? [])],
			timeoutMs: plan.timeoutMs ?? 600_000,
			lockOperation: 'vanessa.direct',
			reportTarget: plan.reportTarget ?? { path: runTmpDir, format: 'junit' },
			startedAtMs,
			exitCodePath: plan.exitCodePath,
			opts,
		});
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		log.error(msg);
		return reportUnavailable(msg, opts);
	} finally {
		await fs.rm(runTmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/** Запускает тесты YAxUnit напрямую через `1cv8c` / `1cv8`. */
export async function runYAxUnit(
	extensionContext?: vscode.ExtensionContext,
	opts?: CommandExecutionOptions
): Promise<StructuredCommandResult | void> {
	const ctx = createCommandContext(extensionContext, opts);
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		if (opts?.wait === true) {
			return commandError('Откройте рабочую область с проектом 1С');
		}
		return;
	}

	const yaxCmd = getYAxUnitTestsCommandName();
	const config = projectConfiguration(workspaceRoot);
	const startedAtMs = Date.now();
	const envMap = await readDotEnvMap(workspaceRoot);

	const envConn =
		opts?.ibConnection?.trim() ||
		envMap.get('DEV_IB_CONNECTION') ||
		envMap.get('IB_CONNECTION') ||
		envMap.get('ONEC_IB_CONNECTION') ||
		'';
	const ibConnection = envConn.trim() || ((await ctx.runtime.getIbConnectionValue(workspaceRoot)) ?? '');
	const fallbackCreds = envConn.trim() ? undefined : await ctx.runtime.getIbCredentials(workspaceRoot);
	const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
	const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';

	const configuredPath = await resolveConfiguredPath(
		workspaceRoot,
		config.get<string>('test.path.yaxunitConfig', ''),
		envMap.get('YAXUNIT_CONFIG_PATH'),
		'tools/yaxunit.json'
	);
	const baseConfig = configuredPath
		? await readJsonObject(resolveConfigPath(configuredPath, workspaceRoot))
		: undefined;

	const ordinaryApp = config.get<boolean>('test.yaxunit.ordinaryApp', false);
	const binName = ordinaryApp ? '1cv8' : '1cv8c';
	const platformBin = resolveDirectPlatformBinary(
		projectPlatformRoots(workspaceRoot),
		binName,
		envMap.get('ONEC_BIN_PATH')
	);
	if (!platformBin) {
		const msg = `Не найден исполняемый файл ${binName} для прямого запуска YAxUnit. Задайте ONEC_BIN_PATH в .env или 1c-agy-tools.platform.path.`;
		if (opts?.wait === true) {
			return commandError(msg);
		}
		void vscode.window.showErrorMessage(msg);
		return;
	}

	const reportTarget = (await resolveRunReportTarget(ctx, 'yaxunit')) ?? {
		path: path.join(ctx.runtime.getOutPath(), 'yaxunit', 'junit.xml'),
		format: 'junit' as const,
	};
	await fs.mkdir(path.dirname(reportTarget.path), { recursive: true }).catch(() => undefined);

	const runTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-yaxunit-'));
	const logFilePath = path.join(runTmpDir, 'yaxunit.log');
	const outLogPath = path.join(runTmpDir, '1c-out.log');
	const exitCodePath = path.join(runTmpDir, 'yaxunit-exitcode.txt');
	const configPath = path.join(runTmpDir, 'yaxunit-config.json');

	try {
		const directConfig = buildYaxunitDirectConfig({
			baseConfig,
			filter: {},
			reportPath: reportTarget.path,
			logFilePath,
			exitCodePath,
			projectPath: workspaceRoot,
		});
		await fs.writeFile(configPath, JSON.stringify(directConfig, null, 2), 'utf8');

		const program = buildYaxunitDirectProgramCall({
			platformBin,
			connectionString: ibConnection,
			ibUser,
			ibPassword,
			configPath,
			ordinaryApp,
			outLogPath,
			useXvfb: needsXvfbWrapper(),
			forbiddenSyncConnection: envMap.get('SYNC_IB_CONNECTION'),
			protectedPatterns: parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS')),
			allowedDbs: parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS')),
		});

		await fs.rm(exitCodePath, { force: true }).catch(() => undefined);
		const timeoutSeconds = Math.max(10, config.get<number>('test.yaxunit.timeoutSeconds', 300));
		return await runDirectTestPlan(ctx, {
			framework: 'yaxunit',
			frameworkTitle: 'YAxUnit',
			progressTitle: yaxCmd.title,
			workspaceRoot,
			program,
			ibConnection,
			secrets: ibPassword ? [ibPassword] : [],
			timeoutMs: timeoutSeconds * 1000,
			lockOperation: 'yaxunit.direct',
			reportTarget,
			startedAtMs,
			exitCodePath,
			outLogPath,
			extraLogPath: logFilePath,
			opts,
		});
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		log.error(msg);
		if (opts?.wait === true) {
			return commandError(msg);
		}
		void vscode.window.showErrorMessage(msg);
	} finally {
		await fs.rm(runTmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

async function declaredResultDirs(ctx: CommandContext, workspaceRoot: string): Promise<string[]> {
	const declared: Array<{ value: string; kind: 'file' | 'dir'; run?: string; junit?: boolean }> = [];
	const config = projectConfiguration(workspaceRoot);
	const envMap = await readDotEnvMap(workspaceRoot);

	const vaSettingsRel = await resolveConfiguredPath(
		workspaceRoot,
		config.get<string>('test.path.vanessaSettings', ''),
		envMap.get('VANESSA_SETTINGS_PATH'),
		'tools/VAParams.json'
	);
	if (vaSettingsRel) {
		const vaParams = await readJsonObject(resolveConfigPath(vaSettingsRel, workspaceRoot));
		if (vaParams) {
			for (const dir of vanessaResultDirs(vaParams, workspaceRoot)) {
				declared.push({ value: dir, kind: 'dir' });
			}
		}
	}

	const yaxunitRel = await resolveConfiguredPath(
		workspaceRoot,
		config.get<string>('test.path.yaxunitConfig', ''),
		envMap.get('YAXUNIT_CONFIG_PATH'),
		'tools/yaxunit.json'
	);
	const yaxunitConfig = yaxunitRel
		? await readJsonObject(resolveConfigPath(yaxunitRel, workspaceRoot))
		: undefined;
	const yaxunitReport =
		typeof yaxunitConfig?.['reportPath'] === 'string' && yaxunitConfig['reportPath'].length > 0
			? yaxunitConfig['reportPath']
			: undefined;
	if (yaxunitReport) {
		declared.push({ value: yaxunitReport, kind: 'file' });
	}

	const outPath = ctx.runtime.getOutPath();
	for (const standardSubdir of ['vanessa', 'yaxunit', 'allure']) {
		declared.push({ value: path.join(outPath, standardSubdir), kind: 'dir' });
	}

	const found: DeclaredResultDir[] = [];
	for (const { value, kind, run, junit } of declared) {
		const dir =
			kind === 'file'
				? path.dirname(resolveConfigPath(value, workspaceRoot))
				: resolveConfigPath(value, workspaceRoot);
		const names = await fs.readdir(dir).catch(() => undefined);
		if (names && names.length > 0) {
			found.push({ dir, run, junit });
		}
	}
	return uniqueResultDirs(found);
}

/** Собирает отчёт Allure из результатов тестов и открывает его в браузере. */
export async function generateAllureReport(
	extensionContext?: vscode.ExtensionContext,
	opts?: CommandExecutionOptions
): Promise<StructuredCommandResult | void> {
	const reject = rejectIfWait(opts, 'Allure-отчёт открывается в браузере; wait: true недоступен');
	if (reject) {
		return reject;
	}

	const ctx = createCommandContext(extensionContext, opts);
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}

	const outPath = ctx.runtime.getOutPath();
	const commandName = getAllureReportCommandName();
	const absoluteDirs = new Set<string>(await declaredResultDirs(ctx, workspaceRoot));
	const allureResultPaths = [...absoluteDirs].map((dir) => path.relative(workspaceRoot, dir));
	if (allureResultPaths.length === 0) {
		void vscode.window.showWarningMessage(
			`Результаты тестов не найдены в «${outPath}». Сначала выполните прогон тестов (Vanessa или YAxUnit).`
		);
		return;
	}

	const outputPath = path.join(outPath, 'allure-report');
	let allurePath: string;
	try {
		allurePath = extensionContext
			? await ensureAllure(extensionContext, workspaceRoot)
			: ctx.runtime.getAllurePath();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		void showComponentError(`Не удалось подготовить Allure: ${message}`);
		return;
	}

	const javaHome = extensionContext ? await allureJavaHome(extensionContext, workspaceRoot) : undefined;
	const env = javaHome ? { JAVA_HOME: javaHome } : undefined;

	if (ctx.runtime.shouldUseTasks()) {
		const generateArgs = ['generate', ...allureResultPaths, '-c', '-o', outputPath];
		const port = isRemoteEnvironment() ? await findFreePort(DEFAULT_ALLURE_PORT) : undefined;
		const openArgs =
			port === undefined
				? ['open', outputPath]
				: ['open', outputPath, '-h', 'localhost', '-p', String(port)];
		const command = joinCommands(
			[buildProcessCommand(allurePath, generateArgs), buildProcessCommand(allurePath, openArgs)],
			PROCESS_HOST_SHELL
		);
		await vscode.tasks.executeTask(
			createPlatformTask({
				name: commandName.title,
				command,
				cwd: workspaceRoot,
				env,
				preface: await launchPreface(ctx, ['vanessa', 'yaxunit']),
			})
		);
		if (port !== undefined) {
			await openLocalUrl(`http://localhost:${port}/`);
		}
		return;
	}

	const shellType = detectShellType();
	const generateCommand = buildCommand(allurePath, ['generate', ...allureResultPaths, '-c', '-o', outputPath], shellType);
	const openCommand = buildCommand(allurePath, ['open', outputPath], shellType);
	const fullCommand = joinCommands([generateCommand, openCommand], shellType);

	/* eslint-disable no-restricted-syntax -- execution.useTasks === false: терминал выбран пользователем */
	const terminal = vscode.window.createTerminal({
		name: commandName.title,
		cwd: workspaceRoot,
		env,
	});
	terminal.sendText(fullCommand);
	terminal.show();
	/* eslint-enable no-restricted-syntax */
}
