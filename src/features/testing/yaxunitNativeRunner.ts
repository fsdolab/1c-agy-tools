/**
 * Нативный раннер модульных тестов YAxUnit (`1cv8c` / `1cv8` direct execution, `0 sync_fs`).
 *
 * @module testing/yaxunitNativeRunner
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import { needsXvfbWrapper } from '../../shared/vanessaComponent';
import { configurationScope, runnerPath, sameOrUnder, type SourceRoot } from '../../shared/workspace/layoutScanner';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	resolveDirectPlatformBinary,
	type YaxunitFilter,
} from '../../shared/yaxunitDirectCore';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { parseBslTestModule, type DiscoveredFile } from './core/bslTestScanner';
import type { JUnitCase } from './core/reportParsers';
import {
	resolveConfigPath,
	type AdapterRunPlan,
	type FileTreeLocation,
	type RunUnit,
	type TestFrameworkAdapter,
} from './core/testPlanScheduler';

const NO_REPORT_HINT =
	'Для YAxUnit в информационной базе должны быть загружены: расширение-движок YAXUNIT ' +
	'(yaxunit.cfe с https://github.com/bia-technologies/yaxunit/releases) и тестовое расширение ' +
	'с вашими тестами. У обоих отключите «Безопасный режим» и «Защиту от опасных действий».';

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

function owningRoot(roots: readonly SourceRoot[], file: string): SourceRoot | undefined {
	let found: SourceRoot | undefined;
	for (const root of roots) {
		if (sameOrUnder(file, root.dir) && (!found || root.dir.length > found.dir.length)) {
			found = root;
		}
	}
	return found;
}

function reportModuleName(roots: readonly SourceRoot[], fsPath: string): string {
	const root = owningRoot(roots, fsPath);
	const moduleName = extractModuleName(fsPath);
	return root?.isExtension && root.name ? `${root.name}.${moduleName}` : moduleName;
}

/**
 * Преобразует testcase YAxUnit к виду дерева тестов (`Расширение.Модуль` и имя процедуры).
 */
export function procedureCase(testCase: JUnitCase): JUnitCase {
	const separator = testCase.className.indexOf('.');
	if (separator <= 0 || separator === testCase.className.length - 1) {
		return testCase;
	}
	const moduleName = testCase.className.slice(0, separator);
	return {
		...testCase,
		className: testCase.suitePackage ? `${testCase.suitePackage}.${moduleName}` : moduleName,
		name: testCase.className.slice(separator + 1),
	};
}

/**
 * Извлекает имя общего модуля из пути к `Module.bsl`.
 */
export function extractModuleName(fsPath: string): string {
	const segments = fsPath.split(/[\\/]/);
	const index = segments.lastIndexOf('CommonModules');
	if (index >= 0 && index + 1 < segments.length) {
		return segments[index + 1];
	}
	return path.basename(path.dirname(fsPath));
}

/**
 * Адаптер YAxUnit (модульные тесты в расширении или EDT-проекте конфигурации).
 */
export class YaxunitAdapter implements TestFrameworkAdapter<vscode.Uri> {
	public readonly id = 'yaxunit' as const;
	public readonly label = 'YAxUnit';

	private roots: SourceRoot[] = [];

	constructor(private readonly runtime: ProjectRuntimeContext) {}

	public async isEnabled(): Promise<boolean> {
		const root = this.runtime.getWorkspaceRoot();
		return projectConfiguration(root).get<boolean>('test.frameworks.yaxunit', true);
	}

	public async getIncludeGlobs(): Promise<string[]> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		if (!workspaceRoot) {
			return [];
		}
		const scope = await configurationScope(workspaceRoot);
		const prefix = (dir: string) => {
			const relative = runnerPath(workspaceRoot, dir);
			return relative === '.' ? '' : `${relative}/`;
		};
		this.roots = [
			...(scope.configuration?.format === 'edt' ? [scope.configuration] : []),
			...scope.extensions,
			...scope.testExtensions,
		];
		const designer = this.roots
			.filter((root) => root.format === 'designer')
			.map((root) => `${prefix(root.dir)}CommonModules/*/Ext/Module.bsl`);
		const edt = this.roots
			.filter((root) => root.format === 'edt')
			.map((root) => `${prefix(root.dir)}src/CommonModules/*/Module.bsl`);

		return [...designer, ...edt].filter((glob, index, all) => all.indexOf(glob) === index);
	}

	public parseFile(content: string, fileUri: vscode.Uri): DiscoveredFile | undefined {
		const parsed = parseBslTestModule(content, 'yaxunit');
		return parsed && { ...parsed, label: this.reportLabelForPath(fileUri.fsPath) };
	}

	public reportLabelForPath(fsPath: string): string {
		return reportModuleName(this.roots, fsPath);
	}

	public transformReportCases(cases: JUnitCase[]): JUnitCase[] {
		return cases.map(procedureCase);
	}

	public isTestFile(content: string): boolean {
		return parseBslTestModule(content, 'yaxunit') !== undefined;
	}

	public describeFileLocation(fileUri: vscode.Uri, _workspaceRoot: string): FileTreeLocation {
		const root = owningRoot(this.roots, fileUri.fsPath);
		const segments = fileUri.fsPath.split(/[\\/]/);
		const index = segments.lastIndexOf('CommonModules');
		const group = root ? root.name || path.basename(root.dir) : index >= 2 ? segments[index - 1] : undefined;
		return {
			segments: group ? [group] : [],
			label: extractModuleName(fileUri.fsPath),
		};
	}

	public batchGroupKey(): string {
		return 'all';
	}

	public async buildBatchRunPlan(
		units: RunUnit<vscode.Uri>[],
		reportDir: string
	): Promise<AdapterRunPlan | undefined> {
		const modules = [...new Set(units.map((unit) => extractModuleName(unit.fileUri.fsPath)))];
		const extensions = await this.extensionNames(units);
		return this.buildDirectRunPlan({ extensions, modules }, reportDir, this.runtime.getWorkspaceRoot());
	}

	public async buildRunPlan(unit: RunUnit<vscode.Uri>, reportDir: string): Promise<AdapterRunPlan> {
		const moduleName = extractModuleName(unit.fileUri.fsPath);
		const extensions = await this.extensionNames([unit]);
		const filter: YaxunitFilter =
			unit.caseNames && unit.caseNames.length > 0
				? { extensions, tests: unit.caseNames.map((name) => `${moduleName}.${name}`) }
				: { extensions, modules: [moduleName] };
		return this.buildDirectRunPlan(filter, reportDir, this.runtime.getWorkspaceRoot());
	}

	private async buildDirectRunPlan(
		filter: YaxunitFilter,
		reportDir: string,
		workspaceRoot: string | undefined
	): Promise<AdapterRunPlan> {
		await fs.mkdir(reportDir, { recursive: true });
		const config = projectConfiguration(workspaceRoot);

		let envMap = new Map<string, string>();
		if (workspaceRoot) {
			try {
				const rawEnv = await fs.readFile(path.join(workspaceRoot, '.env'), 'utf8');
				envMap = parseDotEnv(rawEnv, (n) => process.env[n]);
			} catch {
				envMap = new Map();
			}
		}

		const envConn =
			envMap.get('DEV_IB_CONNECTION')
			?? envMap.get('IB_CONNECTION')
			?? envMap.get('ONEC_IB_CONNECTION')
			?? '';
		const ibConnection = envConn.trim() || (await this.runtime.getIbConnectionValue(workspaceRoot) ?? '');
		const fallbackCreds = envConn.trim() ? undefined : await this.runtime.getIbCredentials(workspaceRoot);
		const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';

		const forbiddenSyncConnection = envMap.get('SYNC_IB_CONNECTION');
		const protectedPatterns = parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS'));
		const allowedDbs = parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS'));
		assertSafeDevIbConnection(ibConnection, forbiddenSyncConnection, protectedPatterns, allowedDbs);

		const explicitConfigPath =
			config.get<string>('test.path.yaxunitConfig', '').trim()
			|| envMap.get('YAXUNIT_CONFIG_PATH')?.trim();
		const defaultConfigPath =
			workspaceRoot && (await fileExists(path.join(workspaceRoot, 'tools', 'yaxunit.json')))
				? 'tools/yaxunit.json'
				: undefined;
		const configuredPath = explicitConfigPath || defaultConfigPath;
		const baseConfig = configuredPath && workspaceRoot
			? await this.readBaseConfig(configuredPath, workspaceRoot)
			: undefined;

		const ordinaryApp = config.get<boolean>('test.yaxunit.ordinaryApp', false);
		const binName = ordinaryApp ? '1cv8' : '1cv8c';
		const platformBin = resolveDirectPlatformBinary(
			projectPlatformRoots(workspaceRoot),
			binName,
			envMap.get('ONEC_BIN_PATH')
		);
		if (!platformBin) {
			throw new Error(
				`Не найден исполняемый файл ${binName} для прямого запуска YAxUnit. ` +
				'Задайте ONEC_BIN_PATH в .env или настройку 1c-agy-tools.platform.path.'
			);
		}

		const baseReportPath =
			typeof baseConfig?.['reportPath'] === 'string' && baseConfig['reportPath'].trim().length > 0
				? baseConfig['reportPath'].trim()
				: undefined;
		const reportPath = baseReportPath
			? resolveConfigPath(baseReportPath, workspaceRoot ?? reportDir)
			: path.join(reportDir, 'yaxunit-junit.xml');
		await fs.mkdir(path.dirname(reportPath), { recursive: true });

		const logFilePath = path.join(reportDir, 'yaxunit.log');
		const outLogPath = path.join(reportDir, '1c-out.log');
		const exitCodePath = path.join(reportDir, 'yaxunit-exitcode.txt');

		const directConfig = buildYaxunitDirectConfig({
			baseConfig,
			filter,
			reportPath,
			logFilePath,
			exitCodePath,
			projectPath: workspaceRoot,
		});
		const configPath = path.join(reportDir, 'yaxunit-config.json');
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
			forbiddenSyncConnection,
			protectedPatterns,
			allowedDbs,
		});

		const timeoutSeconds = Math.max(10, config.get<number>('test.yaxunit.timeoutSeconds', 300));
		return {
			tool: 'direct',
			program,
			ibLockConnection: ibConnection,
			exitCodePath,
			...(ibPassword ? { secretsToMask: [ibPassword] } : {}),
			args: [],
			timeoutMs: timeoutSeconds * 1000,
			diagnosticLogPaths: [logFilePath, outLogPath],
			reportTarget: { format: 'junit', path: reportPath },
			noReportHint: NO_REPORT_HINT,
		};
	}

	private async extensionNames(units: RunUnit<vscode.Uri>[]): Promise<string[]> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		if (!workspaceRoot) {
			return [];
		}
		const scope = await configurationScope(workspaceRoot);
		const roots = [...scope.extensions, ...scope.testExtensions];
		const names = units.map((unit) => owningRoot(roots, unit.fileUri.fsPath)?.name);
		return [...new Set(names.filter((name): name is string => name !== undefined && name.length > 0))];
	}

	private async readBaseConfig(
		configuredPath: string,
		workspaceRoot: string
	): Promise<Record<string, unknown>> {
		const configPath = resolveConfigPath(configuredPath, workspaceRoot);
		try {
			return JSON.parse(stripBom(await fs.readFile(configPath, 'utf8'))) as Record<string, unknown>;
		} catch (error) {
			throw new Error(`Конфиг YAxUnit не прочитан: ${configPath}. ${(error as Error).message}`);
		}
	}
}
