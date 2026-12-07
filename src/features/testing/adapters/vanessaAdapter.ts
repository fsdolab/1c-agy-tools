import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fssync from 'node:fs';
import { VRunnerManager } from '../../../shared/vrunnerManager';
import { TestFrameworkAdapter, AdapterRunPlan, RunUnit } from '../frameworkAdapter';
import { DiscoveredFile } from '../parsers/parserTypes';
import { parseFeatureFile } from '../parsers/featureParser';
import {
	ReportTarget,
	resolveConfigPath,
	vanessaReportTarget,
	vanessaSettingsPathFromEnv
} from '../projectTestConfig';
import { normalizeGlobBase, directorySegments } from './adapterUtils';
import { hasConfigurationSources } from './xunitAdapter';
import { DEFAULT_TESTING } from '../../../shared/pathDefaults';
import { projectConfiguration } from '../../../shared/projectConfiguration';
import {
	buildVanessaParamsJson,
	ensureVanessaAutomation,
	ensureVanessaExt,
	needsXvfbWrapper
} from '../../../shared/vanessaComponent';
import { buildElementExecutorArgs } from '../../../shared/elementScriptCore';
import { bundledSbslScriptPath, resolveProjectElementExecutor } from '../../../shared/elementScriptRunner';
import { resolvePlatformBinaryInRoots } from '../../../shared/platformBinary';
import { projectPlatformRoots } from '../../../shared/platformSettings';
import { readSpprSettings } from '../../sppr/spprFeature';
import { parseDotEnv } from '../../../shared/dotEnv';
import { normalizeDebugConnectionString } from '../../debug/debugConfigurations';

/**
 * Адаптер Vanessa Automation (BDD-сценарии в .feature файлах)
 *
 * Discovery: статический разбор Gherkin (Функционал → Сценарии).
 * Запуск:
 * - режим `vrunner`: через vanessa-runner (`vrunner vanessa`);
 * - режим `direct`: прямой запуск Vanessa Automation 1.2.043.1 + VanessaExt через `1cv8c` (поддержка Windows/Linux + xvfb-run + СППР);
 * - режим `element`: оркестрация через скрипт Языка 1С:Элемент (`vanessa_runner.sbsl`) с автооткатом на `direct`.
 *
 * Результаты читаются из файла vanessasettings (jUnit / Cucumber JSON) либо из каталога прогона для direct/element.
 *
 * Ограничение CLI: отдельный сценарий запустить нельзя — выполняется файл
 * целиком, статусы сценариев раскладываются из отчёта (testcase = сценарий).
 */
export class VanessaAdapter implements TestFrameworkAdapter {
	public readonly id = 'vanessa' as const;
	public readonly label = 'Vanessa Automation';
	public readonly usesVanessaRunner = true;

	constructor(
		private readonly vrunner: VRunnerManager,
		private readonly context?: vscode.ExtensionContext
	) {}

	public async isEnabled(): Promise<boolean> {
		const config = projectConfiguration(this.vrunner.getWorkspaceRoot());
		if (!config.get<boolean>('test.frameworks.vanessa', true)) {
			return false;
		}
		// VA выполняет сценарии в информационной базе — без конфигурации
		// (чистая OneScript-библиотека) каталог фич принадлежит 1bdd
		return hasConfigurationSources(this.vrunner);
	}

	public getIncludeGlobs(): string[] {
		const config = projectConfiguration(this.vrunner.getWorkspaceRoot());
		const base = normalizeGlobBase(config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath));
		return [`${base}/**/*.feature`];
	}

	public parseFile(content: string): DiscoveredFile | undefined {
		return parseFeatureFile(content);
	}

	public describeFileLocation(fileUri: vscode.Uri, workspaceRoot: string) {
		const config = projectConfiguration(workspaceRoot);
		const base = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
		return { segments: directorySegments(fileUri.fsPath, base, workspaceRoot) };
	}

	public async buildRunPlan(unit: RunUnit, reportDir: string): Promise<AdapterRunPlan> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		const runner = projectConfiguration(workspaceRoot).get<'vrunner' | 'direct' | 'element'>('test.vanessa.runner', 'direct');
		if (runner !== 'vrunner' && this.context) {
			return this.buildDirectRunPlan(unit.fileUri.fsPath, reportDir, runner === 'element');
		}

		// --settings активного профиля подставляет planIntent централизованно.
		const reportTarget = await this.findProjectReportTarget();
		const [args] = await this.vrunner.planIntent(
			{ kind: 'test.vanessa', featurePath: unit.fileUri.fsPath }
		);
		return reportTarget ? { tool: 'vrunner', args, reportTarget } : { tool: 'vrunner', args };
	}

	/**
	 * Состав прогона решается в buildBatchRunPlan, поэтому группа одна.
	 */
	public batchGroupKey(): string {
		return 'all';
	}

	/**
	 * Батч-прогон одним сеансом, когда выбор можно выразить одним путём.
	 *
	 * `--feature-path` принимает каталог или файл и не повторяется: две опции
	 * подряд оставляют последнюю. Поэтому одним сеансом идут только два случая:
	 * выбран весь набор проекта и выбран каталог целиком. Произвольная россыпь
	 * файлов возвращает undefined, и контроллер прогоняет их поштучно - иначе в
	 * прогон попали бы соседние фичи каталога.
	 *
	 * @param units - Файлы прогона
	 * @param reportDir - Каталог отчёта прогона
	 * @param discovered - Все обнаруженные фичи проекта
	 * @returns План батч-прогона либо undefined
	 */
	public async buildBatchRunPlan(
		units: RunUnit[],
		reportDir: string,
		discovered: readonly vscode.Uri[]
	): Promise<AdapterRunPlan | undefined> {
		const featurePath = singlePathForSelection(units, discovered);
		if (featurePath === undefined) {
			return undefined;
		}

		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		const config = projectConfiguration(workspaceRoot);
		const runner = config.get<'vrunner' | 'direct' | 'element'>('test.vanessa.runner', 'direct');
		if (runner !== 'vrunner' && this.context) {
			const baseFeatures = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
			const targetPath = featurePath === ''
				? path.resolve(workspaceRoot ?? process.cwd(), baseFeatures)
				: featurePath;
			return this.buildDirectRunPlan(targetPath, reportDir, runner === 'element');
		}

		const reportTarget = await this.findProjectReportTarget();
		// --settings активного профиля подставляет planIntent централизованно.
		const [args] = await this.vrunner.planIntent(
			featurePath === '' ? { kind: 'test.vanessa' } : { kind: 'test.vanessa', featurePath }
		);
		return reportTarget ? { tool: 'vrunner', args, reportTarget } : { tool: 'vrunner', args };
	}

	/**
	 * Строит план прямого запуска Vanessa Automation 1.2.043.1 + VanessaExt
	 * (через 1cv8c или через скрипт Языка 1С:Элемент `vanessa_runner.sbsl`).
	 */
	private async buildDirectRunPlan(
		featurePath: string,
		reportDir: string,
		preferElement: boolean
	): Promise<AdapterRunPlan> {
		const context = this.context!;
		const workspaceRoot = this.vrunner.getWorkspaceRoot() ?? process.cwd();
		const config = projectConfiguration(workspaceRoot);

		await fs.mkdir(reportDir, { recursive: true });
		const epfPath = await ensureVanessaAutomation(context, workspaceRoot);
		const useExt = config.get<boolean>('test.vanessa.useVanessaExt', true);
		const vanessaExtPath = useExt ? await ensureVanessaExt(context, workspaceRoot) : undefined;
		const spprSettings = readSpprSettings(workspaceRoot);
		const spprExchangeAbs = spprSettings.exchangeDir
			? path.resolve(workspaceRoot, spprSettings.exchangeDir)
			: '';

		const platformRoots = projectPlatformRoots(workspaceRoot);
		const platformBin =
			resolvePlatformBinaryInRoots(platformRoots, '1cv8c') ??
			resolvePlatformBinaryInRoots(platformRoots, '1cv8') ??
			(process.platform === 'win32' ? '1cv8c.exe' : '1cv8c');
		const dotEnvPath = path.join(workspaceRoot, '.env');
		let envMap = new Map<string, string>();
		if (fssync.existsSync(dotEnvPath)) {
			try {
				envMap = parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (n) => process.env[n]);
			} catch {
				envMap = new Map();
			}
		}
		const envRawConn =
			envMap.get('DEV_IB_CONNECTION')
			?? envMap.get('IB_CONNECTION')
			?? envMap.get('ONEC_IB_CONNECTION')
			?? '';
		const envNormConn = envRawConn ? normalizeDebugConnectionString(envRawConn) : undefined;
		const ibConnection = envNormConn ?? await this.vrunner.getIbConnectionValue();
		const fallbackCreds = envNormConn ? undefined : await this.vrunner.getIbCredentials();
		const user = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const password = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';

		const vaParams = buildVanessaParamsJson({
			featurePath,
			junitReportDir: reportDir,
			...(vanessaExtPath ? { vanessaExtPath } : {}),
			...(spprSettings.enabled && spprExchangeAbs
				? { sppr: { enabled: true, exchangeDir: spprExchangeAbs } }
				: {}),
			testClient: {
				connectionString: envRawConn || ibConnection,
				user,
				password,
			},
		});
		const vaParamsPath = path.join(reportDir, 'VAParams.json');
		await fs.writeFile(vaParamsPath, JSON.stringify(vaParams, null, 2), 'utf8');

		const useXvfb = needsXvfbWrapper();

		if (preferElement) {
			const executorPath = resolveProjectElementExecutor(workspaceRoot);
			const sbslPath = bundledSbslScriptPath(context, 'vanessa_runner.sbsl');
			if (executorPath && fssync.existsSync(sbslPath)) {
				const elementArgs = buildElementExecutorArgs(sbslPath, {
					method: 'ЗапуститьТесты',
					args: [platformBin, ibConnection, epfPath, vaParamsPath, useXvfb ? 'Истина' : 'Ложь'],
				});
				return {
					tool: 'shell',
					args: [quoteShellCommand([executorPath, ...elementArgs])],
					reportTarget: { format: 'junit', path: reportDir },
				};
			}
		}

		const connParts = ibConnection.match(/^(\/[SF])\s+(.+)$/i);
		const args1c: string[] = connParts
			? ['ENTERPRISE', connParts[1], connParts[2].replace(/^"|"$/g, '')]
			: ['ENTERPRISE', ibConnection];
		if (user) {
			args1c.push(`/N${user}`);
		}
		if (password) {
			args1c.push(`/P${password}`);
		}
		args1c.push(
			'/TESTMANAGER',
			'/DisableStartupMessages',
			'/DisableStartupDialogs',
			'/Execute',
			epfPath,
			`/CStartFeaturePlayer;VAParams=${vaParamsPath}`
		);

		if (process.platform === 'win32' && !useXvfb) {
			const psSingle = (value: string) => `'${value.replaceAll("'", "''")}'`;
			const psArg = (value: string) => (/[\s"&|<>^;]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value);
			const psArgs = args1c.map((a) => psSingle(psArg(a))).join(', ');
			const psScriptPath = path.join(reportDir, 'run-vanessa.ps1');
			const psScript = [
				`$bin = ${psSingle(platformBin)}`,
				`$vaParams = ${psSingle(vaParamsPath)}`,
				`$argList = @(${psArgs})`,
				`$p = Start-Process -FilePath $bin -ArgumentList $argList -PassThru -Wait`,
				`$code = if ($p) { $p.ExitCode } else { 0 }`,
				`Start-Sleep -Milliseconds 1500`,
				`while ($true) {`,
				`  $alive = Get-CimInstance Win32_Process -Filter "Name='1cv8c.exe' OR Name='1cv8.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($vaParams) }`,
				`  if (-not $alive) { break }`,
				`  foreach ($proc in $alive) { Wait-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue }`,
				`  Start-Sleep -Milliseconds 500`,
				`}`,
				`exit $code`,
			].join('\r\n');
			await fs.writeFile(psScriptPath, psScript, 'utf8');
			return {
				tool: 'shell',
				args: [quoteShellCommand(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScriptPath])],
				reportTarget: { format: 'junit', path: reportDir },
			};
		}

		const cmdParts = useXvfb ? ['xvfb-run', '-a', platformBin, ...args1c] : [platformBin, ...args1c];
		return {
			tool: 'shell',
			args: [quoteShellCommand(cmdParts)],
			reportTarget: { format: 'junit', path: reportDir },
		};
	}

	/**
	 * Цель отчёта из файла vanessasettings. Ключа нет: цели нет.
	 */
	private async findProjectReportTarget(): Promise<ReportTarget | undefined> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (!workspaceRoot) {
			return undefined;
		}

		const { settings, schema } = await this.vrunner.readActiveSettings();
		const vaSettingsRel = vanessaSettingsPathFromEnv(settings, schema);
		if (!vaSettingsRel) {
			return undefined;
		}
		const vaSettingsPath = resolveConfigPath(vaSettingsRel, workspaceRoot);
		const vaParams = JSON.parse(stripBom(await fs.readFile(vaSettingsPath, 'utf8'))) as Record<string, unknown>;
		return vanessaReportTarget(vaParams, workspaceRoot);
	}
}

/**
 * Путь, которым выражается выбор пользователя, если это возможно.
 *
 * @param units - Выбранные файлы
 * @param discovered - Все обнаруженные фичи
 * @returns Пустая строка - весь набор проекта; путь каталога - каталог целиком;
 *          undefined - одним путём выбор не выражается
 */
export function singlePathForSelection(
	units: readonly { fileUri: vscode.Uri }[],
	discovered: readonly vscode.Uri[]
): string | undefined {
	const chosen = new Set(units.map((unit) => unit.fileUri.fsPath));
	if (discovered.length > 0 && discovered.every((uri) => chosen.has(uri.fsPath))) {
		return '';
	}

	const dirs = new Set(units.map((unit) => path.dirname(unit.fileUri.fsPath)));
	if (dirs.size !== 1) {
		return undefined;
	}
	const dir = [...dirs][0];
	const inDir = discovered.filter((uri) => path.dirname(uri.fsPath) === dir);
	return inDir.every((uri) => chosen.has(uri.fsPath)) ? dir : undefined;
}

/** Убирает BOM в начале JSON-файла. */
function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Экранирует аргументы для передачи одной строкой в shell. */
function quoteShellCommand(parts: readonly string[]): string {
	return parts
		.map((part) => (/[\s"&|<>^;]/.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part))
		.join(' ');
}
