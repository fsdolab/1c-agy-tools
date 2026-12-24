/**
 * Нативный раннер BDD-сценариев Vanessa Automation 1.2.043.1 + VanessaExt
 * (режимы `direct` через `1cv8c` и `element` через `vanessa_runner.sbsl` с откатом на `direct`,
 * `0 sync_fs`).
 *
 * @module testing/vanessaNativeRunner
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { buildElementExecutorArgs } from '../../shared/elementScriptCore';
import { bundledSbslScriptPath, resolveProjectElementExecutor } from '../../shared/elementScriptRunner';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { DEFAULT_TESTING } from '../../shared/runtime/conventions';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import { resolvePlatformBinaryInRootsAsync } from '../../shared/runtime/platformLocator';
import {
	buildVanessaParamsJson,
	ensureVanessaAutomation,
	ensureVanessaExt,
	needsXvfbWrapper,
} from '../../shared/vanessaComponent';
import { resolveProjectLayout } from '../../shared/workspace/layoutScanner';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { normalizeDebugConnectionString } from '../debug/native/core/debugLaunchConfig';
import { readSpprSettings } from '../sppr/spprFeature';
import { parseFeatureFile, type DiscoveredFile } from './core/gherkinScanner';
import type {
	AdapterRunPlan,
	FileTreeLocation,
	RunUnit,
	TestFrameworkAdapter,
	UriLike,
} from './core/testPlanScheduler';

function normalizeBase(configured: string): string {
	let base = configured.trim().replaceAll('\\', '/');
	while (base.startsWith('./')) {
		base = base.slice(2);
	}
	base = base.replace(/\/+$/, '');
	return base === '' || base === '.' ? '*' : base;
}

function relativeDirectorySegments(
	fileFsPath: string,
	baseSetting: string,
	workspaceRoot: string
): string[] {
	const base = normalizeBase(baseSetting);
	const baseFsPath = base === '*' ? workspaceRoot : path.join(workspaceRoot, base);
	const relative = path.relative(baseFsPath, path.dirname(fileFsPath));
	if (relative === '' || relative === '.' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return [];
	}
	return relative.split(/[\\/]/).filter((segment) => segment.length > 0);
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

/**
 * Путь, которым выражается выбор пользователя, если это возможно.
 *
 * @returns Пустая строка — весь набор проекта; путь каталога — каталог целиком;
 *          undefined — одним путём выбор не выражается
 */
export function singlePathForSelection(
	units: readonly { fileUri: UriLike }[],
	discovered: readonly UriLike[]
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

/**
 * Адаптер Vanessa Automation (BDD-сценарии в `.feature` файлах).
 */
export class VanessaAdapter implements TestFrameworkAdapter<vscode.Uri> {
	public readonly id = 'vanessa' as const;
	public readonly label = 'Vanessa Automation';

	constructor(
		private readonly runtime: ProjectRuntimeContext,
		private readonly context?: vscode.ExtensionContext
	) {}

	public async isEnabled(): Promise<boolean> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		const config = projectConfiguration(workspaceRoot);
		if (!config.get<boolean>('test.frameworks.vanessa', true) || !workspaceRoot) {
			return false;
		}
		return (await resolveProjectLayout(workspaceRoot)).configuration !== undefined;
	}

	public getIncludeGlobs(): string[] {
		const config = projectConfiguration(this.runtime.getWorkspaceRoot());
		const base = normalizeBase(config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath));
		return [`${base}/**/*.feature`];
	}

	public parseFile(content: string): DiscoveredFile | undefined {
		return parseFeatureFile(content);
	}

	public describeFileLocation(fileUri: vscode.Uri, workspaceRoot: string): FileTreeLocation {
		const config = projectConfiguration(workspaceRoot);
		const base = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
		return { segments: relativeDirectorySegments(fileUri.fsPath, base, workspaceRoot) };
	}

	public async buildRunPlan(unit: RunUnit<vscode.Uri>, reportDir: string): Promise<AdapterRunPlan> {
		if (!this.context) {
			throw new Error('Для прямого запуска Vanessa Automation требуется контекст расширения.');
		}
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		const runner = projectConfiguration(workspaceRoot).get<'direct' | 'element'>('test.vanessa.runner', 'direct');
		return this.buildDirectRunPlan(unit.fileUri.fsPath, reportDir, runner === 'element');
	}

	public batchGroupKey(): string {
		return 'all';
	}

	public async buildBatchRunPlan(
		units: RunUnit<vscode.Uri>[],
		reportDir: string,
		discovered: readonly vscode.Uri[]
	): Promise<AdapterRunPlan | undefined> {
		const featurePath = singlePathForSelection(units, discovered);
		if (featurePath === undefined) {
			return undefined;
		}
		if (!this.context) {
			throw new Error('Для прямого запуска Vanessa Automation требуется контекст расширения.');
		}

		const workspaceRoot = this.runtime.getWorkspaceRoot();
		const config = projectConfiguration(workspaceRoot);
		const runner = config.get<'direct' | 'element'>('test.vanessa.runner', 'direct');
		const baseFeatures = config.get<string>('test.path.features', DEFAULT_TESTING.featuresPath);
		const targetPath =
			featurePath === ''
				? path.resolve(workspaceRoot ?? process.cwd(), baseFeatures)
				: featurePath;
		return this.buildDirectRunPlan(targetPath, reportDir, runner === 'element');
	}

	/**
	 * Строит план прямого запуска Vanessa Automation 1.2.043.1 + VanessaExt
	 * (через `1cv8c` или через скрипт Языка 1С:Элемент `vanessa_runner.sbsl` с откатом на `direct`).
	 */
	public async buildDirectRunPlan(
		featurePath: string,
		reportDir: string,
		preferElement: boolean
	): Promise<AdapterRunPlan> {
		const context = this.context;
		if (!context) {
			throw new Error('Для прямого запуска Vanessa Automation требуется контекст расширения.');
		}
		const workspaceRoot = this.runtime.getWorkspaceRoot() ?? process.cwd();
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
			(await resolvePlatformBinaryInRootsAsync(platformRoots, '1cv8c')) ??
			(await resolvePlatformBinaryInRootsAsync(platformRoots, '1cv8')) ??
			(process.platform === 'win32' ? '1cv8c.exe' : '1cv8c');

		let envMap = new Map<string, string>();
		try {
			const rawEnv = await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8');
			envMap = parseDotEnv(rawEnv, (n) => process.env[n]);
		} catch {
			envMap = new Map();
		}

		const envRawConn =
			envMap.get('DEV_IB_CONNECTION')
			?? envMap.get('IB_CONNECTION')
			?? envMap.get('ONEC_IB_CONNECTION')
			?? '';
		const envNormConn = envRawConn ? normalizeDebugConnectionString(envRawConn) : undefined;
		const ibConnection = envNormConn ?? (await this.runtime.getIbConnectionValue(workspaceRoot)) ?? '';
		assertSafeDevIbConnection(
			ibConnection,
			envMap.get('SYNC_IB_CONNECTION'),
			parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS')),
			parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS'))
		);

		const fallbackCreds = envNormConn ? undefined : await this.runtime.getIbCredentials(workspaceRoot);
		const user = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const password = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';
		const secretsToMask = password ? [password] : undefined;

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
			if (executorPath && (await fileExists(sbslPath))) {
				const elementArgs = buildElementExecutorArgs(sbslPath, {
					method: 'ЗапуститьТесты',
					args: [platformBin, ibConnection, epfPath, vaParamsPath, useXvfb ? 'Истина' : 'Ложь'],
				});
				return {
					tool: 'direct',
					program: { file: executorPath, args: elementArgs },
					args: [],
					ibLockConnection: ibConnection,
					...(secretsToMask ? { secretsToMask } : {}),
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
				tool: 'direct',
				program: {
					file: 'powershell.exe',
					args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScriptPath],
				},
				args: [],
				ibLockConnection: ibConnection,
				...(secretsToMask ? { secretsToMask } : {}),
				reportTarget: { format: 'junit', path: reportDir },
			};
		}

		return {
			tool: 'direct',
			program: useXvfb
				? { file: 'xvfb-run', args: ['-a', platformBin, ...args1c] }
				: { file: platformBin, args: args1c },
			args: [],
			ibLockConnection: ibConnection,
			...(secretsToMask ? { secretsToMask } : {}),
			reportTarget: { format: 'junit', path: reportDir },
		};
	}
}
