import * as vscode from 'vscode';
import * as path from 'node:path';
import { BaseCommand } from './baseCommand';
import { buildCommand, buildProcessCommand, joinCommands, detectShellType, PROCESS_HOST_SHELL } from '../utils/commandUtils';
import { createPlatformTask } from '../features/tasks/platformTask';
import { findFreePort, isRemoteEnvironment, openLocalUrl } from '../shared/remoteEnv';
import { showComponentError } from '../shared/githubToken';
import {
	getVanessaTestsCommandName,
	getAllureReportCommandName,
	getYAxUnitTestsCommandName
} from '../features/tools/commandNames';
import { uniqueResultDirs, type DeclaredResultDir } from '../utils/allureResults';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';
import { DEFAULT_TESTING } from '../shared/pathDefaults';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import { resolveConfigPath, vanessaReportTarget, vanessaResultDirs } from '../features/testing/projectTestConfig';
import { readRunSummary, formatRunSummary, RunReportFormat } from '../features/testing/runReportSummary';
import { allureJavaHome, ensureAllure } from '../shared/allureComponent';
import { formatLaunchPreface } from '../features/testing/launchPreface';
import { VanessaAdapter } from '../features/testing/adapters/vanessaAdapter';
import { logger } from '../shared/logger';
import { runCancellableCommand, type ProcessCommand } from '../shared/cancellableProcess';
import { parseDotEnv } from '../shared/dotEnv';
import { decodeProcessOutput } from '../shared/processOutput';
import { projectConfiguration } from '../shared/projectConfiguration';
import { projectPlatformRoots } from '../shared/platformSettings';
import { needsXvfbWrapper } from '../shared/vanessaComponent';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	readYaxunitExitCode,
	resolveDirectPlatformBinary,
} from '../shared/yaxunitDirectCore';
import { acquireExclusiveLock, resolveIbLockPath } from '../features/configuration/ibExecutionGuard';
import { parseAllowedDbs, parseProtectedIbPatterns } from '../features/configuration/incrementalSyncCore';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import { notifyQuiet } from '../shared/notify';

const log = logger.scope('testing');

const NL = '\n';

/** Порт, с которого ищется свободный для отчёта Allure в удалённом окружении. */
const DEFAULT_ALLURE_PORT = 8090;

/** Цель отчёта прогона: путь и формат. */
interface RunReportTarget {
	path: string;
	format: RunReportFormat;
}

/** Убирает BOM в начале JSON-файла. */
function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Команды для тестирования
 *
 * Предоставляет методы для запуска тестов Vanessa Automation, YAxUnit и генерации Allure отчётов
 */
export class TestCommands extends BaseCommand {
	/**
	 * @param context - Контекст расширения: из него берётся кэш загружаемых
	 *   компонентов (Allure). Без него команда отчёта работает по PATH.
	 */
	constructor(private readonly context?: vscode.ExtensionContext) {
		super();
	}

	private async readEnvMap(workspaceRoot: string): Promise<Map<string, string>> {
		const dotEnvPath = path.join(workspaceRoot, '.env');
		if (!fssync.existsSync(dotEnvPath)) {
			return new Map();
		}
		try {
			return parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (n) => process.env[n]);
		} catch {
			return new Map();
		}
	}

	private resolveConfiguredPath(
		workspaceRoot: string,
		explicitSetting: string,
		envVarValue: string | undefined,
		defaultRel: string
	): string | undefined {
		const explicit = explicitSetting.trim() || envVarValue?.trim() || '';
		if (explicit) {
			return explicit;
		}
		return fssync.existsSync(path.join(workspaceRoot, defaultRel)) ? defaultRel : undefined;
	}

	/**
	 * Путь jUnit-отчёта прогона по конфигурации проекта.
	 *
	 * @returns Абсолютный путь к файлу/каталогу отчёта или undefined
	 */
	private async resolveRunReportTarget(
		framework: 'vanessa' | 'yaxunit',
		_opts?: CommandExecutionOptions
	): Promise<RunReportTarget | undefined> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		if (!workspaceRoot) {
			return undefined;
		}
		const config = projectConfiguration(workspaceRoot);
		const envMap = await this.readEnvMap(workspaceRoot);
		if (framework === 'yaxunit') {
			const effectiveConfigPath = this.resolveConfiguredPath(
				workspaceRoot,
				config.get<string>('test.path.yaxunitConfig', ''),
				envMap.get('YAXUNIT_CONFIG_PATH'),
				'tools/yaxunit.json'
			);
			if (effectiveConfigPath) {
				const parsed = await this.readJsonObject(resolveConfigPath(effectiveConfigPath, workspaceRoot));
				const reportPath = parsed?.['reportPath'];
				if (typeof reportPath === 'string' && reportPath.length > 0) {
					return { path: resolveConfigPath(reportPath, workspaceRoot), format: 'junit' };
				}
			}
			return {
				path: path.join(this.runtime.getOutPath(), 'yaxunit', 'junit.xml'),
				format: 'junit',
			};
		}
		const vaSettingsRel = this.resolveConfiguredPath(
			workspaceRoot,
			config.get<string>('test.path.vanessaSettings', ''),
			envMap.get('VANESSA_SETTINGS_PATH'),
			'tools/VAParams.json'
		);
		if (!vaSettingsRel) {
			return undefined;
		}
		const vaParams = await this.readJsonObject(resolveConfigPath(vaSettingsRel, workspaceRoot));
		if (!vaParams) {
			return undefined;
		}
		const target = vanessaReportTarget(vaParams, workspaceRoot);
		return target ? { path: target.path, format: target.format } : undefined;
	}

	/** Первая строка прогона, как у панели тестирования. */
	private async launchPreface(ids: readonly string[]): Promise<string | undefined> {
		const root = this.runtime.getWorkspaceRoot();
		if (!root) {
			return undefined;
		}
		const text = await formatLaunchPreface(this.runtime, root, ids);
		if (text === '') {
			return undefined;
		}
		log.info(text);
		return text;
	}

	/** JSON-объект файла настроек. Файла нет или он не разбирается: undefined. */
	private async readJsonObject(filePath: string): Promise<Record<string, unknown> | undefined> {
		try {
			return JSON.parse(stripBom(await fs.readFile(filePath, 'utf8'))) as Record<string, unknown>;
		} catch {
			return undefined;
		}
	}

	/**
	 * Создаёт каталог отчёта перед прогоном: vanessa-automation и генераторы
	 * jUnit не создают каталоги сами и молча пропускают выгрузку отчёта.
	 *
	 * @param framework - Фреймворк прогона (vanessa: путь — каталог, иначе файл)
	 * @param reportPath - Путь отчёта из конфигурации
	 */
	private async ensureReportDir(
		framework: 'vanessa' | 'xunit' | 'yaxunit',
		target: RunReportTarget | undefined
	): Promise<void> {
		if (!target) {
			return;
		}
		const dir = framework === 'vanessa' ? target.path : path.dirname(target.path);
		try {
			await fs.mkdir(dir, { recursive: true });
		} catch {
			// каталог не создался — прогон сам сообщит об отсутствии отчёта
		}
	}

	/**
	 * Дополняет структурированный результат прогона фактическим результатом
	 * тестов из jUnit-отчёта.
	 *
	 * Код возврата процесса не всегда отражает результат тестов: упавшие
	 * тесты, отсутствующий или устаревший отчёт дают success: false. Сводка
	 * добавляется в stdout и в поле tests.
	 */
	private async withRunReport(
		result: StructuredCommandResult | void,
		framework: 'vanessa' | 'yaxunit',
		startedAtMs: number,
		opts?: CommandExecutionOptions,
		resolvedTarget?: RunReportTarget
	): Promise<StructuredCommandResult | void> {
		if (opts?.wait !== true || result === undefined) {
			return result;
		}
		const target = resolvedTarget ?? await this.resolveRunReportTarget(framework, opts);
		if (!target) {
			return {
				...result,
				success: false,
				stderr: [result.stderr, 'Путь отчёта прогона (jUnit или Cucumber JSON) не настроен в конфигурации проекта; результат тестов неизвестен.']
					.filter(Boolean).join(NL),
			};
		}
		const stats = await readRunSummary(target.path, startedAtMs, target.format);
		if (!stats) {
			return {
				...result,
				success: false,
				stderr: [result.stderr, `Отчёт прогона не найден или не обновился (ожидался: ${target.path}); результат тестов неизвестен.`]
					.filter(Boolean).join(NL),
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

	/**
	 * Запускает Vanessa тесты напрямую через платформу 1С или 1С:Элемент.
	 */
	async runVanessa(
		mode: 'normal' = 'normal',
		opts?: CommandExecutionOptions
	): Promise<StructuredCommandResult | void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			if (opts?.wait === true) {
				return this.executionError('Откройте рабочую область с проектом 1С');
			}
			return;
		}
		if (!this.context) {
			return this.reportUnavailable('Для запуска Vanessa Automation требуется контекст расширения.', opts);
		}

		const commandName = getVanessaTestsCommandName(mode);
		const config = projectConfiguration(workspaceRoot);
		const runner = config.get<string>('test.vanessa.runner', 'direct');
		const baseFeatures = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
		const targetPath = path.resolve(workspaceRoot, baseFeatures);
		const startedAtMs = Date.now();
		const runTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-vanessa-'));

		try {
			const adapter = new VanessaAdapter(this.runtime, this.context);
			const plan = await adapter.buildDirectRunPlan(targetPath, runTmpDir, runner === 'element');
			const program: ProcessCommand | undefined = plan.tool === 'direct' ? plan.program : plan.args[0];
			if (!program) {
				return this.reportUnavailable('Не удалось сформировать план запуска Vanessa Automation.', opts);
			}
			return await this.runDirectTestPlan({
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
				diagnosticLogPaths: plan.diagnosticLogPaths ?? [],
				exitCodePath: plan.exitCodePath,
				opts,
			});
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			log.error(msg);
			return this.reportUnavailable(msg, opts);
		} finally {
			await fs.rm(runTmpDir, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async runDirectTestPlan(params: {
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
		diagnosticLogPaths?: readonly string[];
		exitCodePath?: string;
		outLogPath?: string;
		extraLogPath?: string;
		opts?: CommandExecutionOptions;
	}): Promise<StructuredCommandResult | void> {
		const {
			framework, frameworkTitle, progressTitle, workspaceRoot, program,
			ibConnection, secrets, timeoutMs, lockOperation, reportTarget,
			startedAtMs, exitCodePath, outLogPath, extraLogPath, opts,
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
					for (const p of [outLogPath, extraLogPath]) {
						if (p && fssync.existsSync(p)) {
							const decoded = maskSecrets(decodeProcessOutput(await fs.readFile(p)), secrets).trim();
							if (decoded) {
								extraTexts.push(decoded);
							}
						}
					}
					const effectiveCode = exitCodeFromFile ?? res.exitCode;
					const timeoutSec = Math.round(timeoutMs / 1000);
					const stderrText = timedOut && !token?.isCancellationRequested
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
				return this.withRunReport(procResult, framework, startedAtMs, opts, reportTarget);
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
				void vscode.window.showErrorMessage(`${frameworkTitle} завершился с кодом ${procResult.exitCode}. Подробности в журнале «1C-AGY Tools».`);
			}
		} finally {
			await lockHandle?.release().catch(() => undefined);
		}
	}

	/**
	 * Запускает тесты YAxUnit напрямую через `1cv8c` / `1cv8`
	 * с `/C RunUnitTests=<config>`.
	 *
	 * @param opts — опции выполнения; при wait: true — синхронный режим
	 * @returns void в UI-режиме, StructuredCommandResult при wait: true
	 */
	async runYAxUnit(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			if (opts?.wait === true) {
				return this.executionError('Откройте рабочую область с проектом 1С');
			}
			return;
		}
		return this.runYAxUnitDirect(workspaceRoot, opts);
	}

	private async runYAxUnitDirect(
		workspaceRoot: string,
		opts?: CommandExecutionOptions
	): Promise<StructuredCommandResult | void> {
		const yaxCmd = getYAxUnitTestsCommandName();
		const config = projectConfiguration(workspaceRoot);
		const startedAtMs = Date.now();
		const envMap = await this.readEnvMap(workspaceRoot);

		const envConn =
			opts?.ibConnection?.trim()
			|| envMap.get('DEV_IB_CONNECTION')
			|| envMap.get('IB_CONNECTION')
			|| envMap.get('ONEC_IB_CONNECTION')
			|| '';
		const ibConnection = envConn.trim() || (await this.runtime.getIbConnectionValue(workspaceRoot) ?? '');
		const fallbackCreds = envConn.trim() ? undefined : await this.runtime.getIbCredentials(workspaceRoot);
		const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';

		const configuredPath = this.resolveConfiguredPath(
			workspaceRoot,
			config.get<string>('test.path.yaxunitConfig', ''),
			envMap.get('YAXUNIT_CONFIG_PATH'),
			'tools/yaxunit.json'
		);
		const baseConfig = configuredPath
			? await this.readJsonObject(resolveConfigPath(configuredPath, workspaceRoot))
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
				return this.executionError(msg);
			}
			void vscode.window.showErrorMessage(msg);
			return;
		}

		const reportTarget = (await this.resolveRunReportTarget('yaxunit', opts)) ?? {
			path: path.join(this.runtime.getOutPath(), 'yaxunit', 'junit.xml'),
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
			return await this.runDirectTestPlan({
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
				return this.executionError(msg);
			}
			void vscode.window.showErrorMessage(msg);
		} finally {
			await fs.rm(runTmpDir, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	private async declaredResultDirs(workspaceRoot: string): Promise<string[]> {
		const declared: Array<{ value: string; kind: 'file' | 'dir'; run?: string; junit?: boolean }> = [];
		const config = projectConfiguration(workspaceRoot);
		const envMap = await this.readEnvMap(workspaceRoot);

		const vaSettingsRel = this.resolveConfiguredPath(
			workspaceRoot,
			config.get<string>('test.path.vanessaSettings', ''),
			envMap.get('VANESSA_SETTINGS_PATH'),
			'tools/VAParams.json'
		);
		if (vaSettingsRel) {
			const vaParams = await this.readJsonObject(resolveConfigPath(vaSettingsRel, workspaceRoot));
			if (vaParams) {
				for (const dir of vanessaResultDirs(vaParams, workspaceRoot)) {
					declared.push({ value: dir, kind: 'dir' });
				}
			}
		}

		const yaxunitRel = this.resolveConfiguredPath(
			workspaceRoot,
			config.get<string>('test.path.yaxunitConfig', ''),
			envMap.get('YAXUNIT_CONFIG_PATH'),
			'tools/yaxunit.json'
		);
		const yaxunitConfig = yaxunitRel
			? await this.readJsonObject(resolveConfigPath(yaxunitRel, workspaceRoot))
			: undefined;
		const yaxunitReport = typeof yaxunitConfig?.['reportPath'] === 'string' && yaxunitConfig['reportPath'].length > 0
			? yaxunitConfig['reportPath']
			: undefined;
		if (yaxunitReport) {
			declared.push({ value: yaxunitReport, kind: 'file' });
		}

		const outPath = this.runtime.getOutPath();
		for (const standardSubdir of ['vanessa', 'yaxunit', 'allure']) {
			declared.push({ value: path.join(outPath, standardSubdir), kind: 'dir' });
		}

		const found: DeclaredResultDir[] = [];
		for (const { value, kind, run, junit } of declared) {
			const dir = kind === 'file'
				? path.dirname(resolveConfigPath(value, workspaceRoot))
				: resolveConfigPath(value, workspaceRoot);
			const names = await fs.readdir(dir).catch(() => undefined);
			if (names && names.length > 0) {
				found.push({ dir, run, junit });
			}
		}
		return uniqueResultDirs(found);
	}

	/**
	 * Получает пути к результатам тестов для Allure
	 *
	 * @param workspaceRoot - Корень workspace
	 * @returns Массив путей к результатам тестов (относительно workspace)
	 */
	private async getAllureResultPaths(workspaceRoot: string): Promise<string[]> {
		const absoluteDirs = new Set<string>(await this.declaredResultDirs(workspaceRoot));
		return [...absoluteDirs].map((dir) => path.relative(workspaceRoot, dir));
	}

	/**
	 * Формирует команду для генерации Allure отчета
	 *
	 * @param allurePath - Путь к исполняемому файлу allure
	 * @param resultPaths - Пути к результатам тестов
	 * @param outputPath - Путь для сохранения отчета
	 * @param shellType - Тип оболочки терминала
	 * @returns Строка команды для генерации отчета
	 */
	private buildAllureGenerateCommand(
		allurePath: string,
		resultPaths: string[],
		outputPath: string,
		shellType: ReturnType<typeof detectShellType>
	): string {
		const args = [
			'generate',
			...resultPaths,
			'-c',
			'-o',
			outputPath
		];
		return buildCommand(allurePath, args, shellType);
	}

	/**
	 * Формирует команду для открытия Allure отчета
	 *
	 * @param allurePath - Путь к исполняемому файлу allure
	 * @param reportPath - Путь к сгенерированному отчету
	 * @param shellType - Тип оболочки терминала
	 * @returns Строка команды для открытия отчета
	 */
	private buildAllureOpenCommand(
		allurePath: string,
		reportPath: string,
		shellType: ReturnType<typeof detectShellType>
	): string {
		return buildCommand(allurePath, ['open', reportPath], shellType);
	}

	/**
	 * Формирует Allure отчет из результатов тестирования
	 *
	 * Выполняет `allure generate` по каталогам из профиля и открывает отчёт в браузере.
	 *
	 * @returns Промис, который разрешается после запуска команд
	 */
	async generateAllureReport(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const reject = this.rejectIfWait(
			opts,
			'Allure-отчёт открывается в браузере; wait: true недоступен'
		);
		if (reject) {
			return reject;
		}

		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}

		const outPath = this.runtime.getOutPath();
		const commandName = getAllureReportCommandName();
		const allureResultPaths = await this.getAllureResultPaths(workspaceRoot);
		if (allureResultPaths.length === 0) {
			void vscode.window.showWarningMessage(
				`Результаты тестов не найдены в «${outPath}». ` +
				'Сначала выполните прогон тестов (Vanessa или YAxUnit).'
			);
			return;
		}
		const outputPath = path.join(outPath, 'allure-report');
		let allurePath: string;
		try {
			allurePath = this.context
				? await ensureAllure(this.context, workspaceRoot)
				: this.runtime.getAllurePath();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			void showComponentError(`Не удалось подготовить Allure: ${message}`);
			return;
		}
		const javaHome = this.context ? await allureJavaHome(this.context, workspaceRoot) : undefined;
		const env = javaHome ? { JAVA_HOME: javaHome } : undefined;
		if (this.runtime.shouldUseTasks()) {
			const generateArgs = ['generate', ...allureResultPaths, '-c', '-o', outputPath];
			// В удалённом окружении браузера рядом с allure нет: фиксируем порт,
			// чтобы открыть отчёт у пользователя через проброс
			const port = isRemoteEnvironment() ? await findFreePort(DEFAULT_ALLURE_PORT) : undefined;
			const openArgs = port === undefined
				? ['open', outputPath]
				: ['open', outputPath, '-h', 'localhost', '-p', String(port)];
			const command = joinCommands(
				[buildProcessCommand(allurePath, generateArgs), buildProcessCommand(allurePath, openArgs)],
				PROCESS_HOST_SHELL
			);
			await vscode.tasks.executeTask(createPlatformTask({
				name: commandName.title,
				command,
				cwd: workspaceRoot,
				env,
				preface: await this.launchPreface(['vanessa', 'yaxunit']),
			}));
			if (port !== undefined) {
				await openLocalUrl(`http://localhost:${port}/`);
			}
			return;
		}

		const shellType = detectShellType();

		const generateCommand = this.buildAllureGenerateCommand(
			allurePath,
			allureResultPaths,
			outputPath,
			shellType
		);
		const openCommand = this.buildAllureOpenCommand(allurePath, outputPath, shellType);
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
}
