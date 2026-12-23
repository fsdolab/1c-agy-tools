import { configurationScope } from '../../../shared/activeConfiguration';
import { sameOrUnder, type SourceRoot } from '../../../shared/projectLayout';
import { runnerPath } from '../../../shared/projectPaths';
import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import { ProjectRuntimeContext } from '../../../shared/projectRuntimeContext';
import { TestFrameworkAdapter, AdapterRunPlan, RunUnit } from '../frameworkAdapter';
import { DiscoveredFile } from '../parsers/parserTypes';
import { parseBslTestModule } from '../parsers/bslTestParser';
import type { JUnitCase } from '../parsers/junitParser';
import { resolveConfigPath } from '../projectTestConfig';
import { projectConfiguration } from '../../../shared/projectConfiguration';
import { parseDotEnv } from '../../../shared/dotEnv';
import { projectPlatformRoots } from '../../../shared/platformSettings';
import { needsXvfbWrapper } from '../../../shared/vanessaComponent';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	resolveDirectPlatformBinary,
	type YaxunitFilter,
} from '../../../shared/yaxunitDirectCore';
import { parseAllowedDbs, parseProtectedIbPatterns } from '../../configuration/incrementalSyncCore';

const NO_REPORT_HINT =
	'Для YAxUnit в информационной базе должны быть загружены: расширение-движок YAXUNIT ' +
	'(yaxunit.cfe с https://github.com/bia-technologies/yaxunit/releases) и тестовое расширение ' +
	'с вашими тестами. У обоих отключите «Безопасный режим» и «Защиту от опасных действий».';

/**
 * Адаптер YAxUnit (модульные тесты в расширении конфигурации)
 *
 * Discovery: общие модули тестового расширения с регистрацией тестов через
 * ДобавитьТест("..."). Смотрим оба корня расширений: и решения (path.cfe), и
 * тестовых (tests/cfe) - расширение с тестами держат отдельно от поставки,
 * но и внутри решения оно встречается.
 *
 * Запуск: прямой запуск `1cv8c` / `1cv8` с временным конфигом фильтра и путей отчётов.
 * Опционально читается базовый конфиг из `test.path.yaxunitConfig`, `YAXUNIT_CONFIG_PATH`
 * в `.env` или `tools/yaxunit.json` (если существует).
 */
export class YaxunitAdapter implements TestFrameworkAdapter {
	public readonly id = 'yaxunit' as const;
	public readonly label = 'YAxUnit';

	constructor(private readonly runtime: ProjectRuntimeContext) {}

	/** Корни, по которым идёт поиск; читаются вместе с масками, по ним файл получает место в дереве. */
	private roots: SourceRoot[] = [];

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
		// В формате EDT тесты YAxUnit живут и в проекте самой конфигурации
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
		// Файл модуля назван Module.bsl, а отчёт называет модуль с расширением:
		// по этому имени общий отчёт батч-прогона расходится по файлам
		return parsed && { ...parsed, label: reportModuleName(this.roots, fileUri.fsPath) };
	}

	public transformReportCases(cases: JUnitCase[]): JUnitCase[] {
		return cases.map(procedureCase);
	}

	public isTestFile(content: string): boolean {
		// glob матчит все общие модули расширений (включая сам фреймворк YAxUnit:
		// ЮТ*-модули). Тестовый — лишь модуль с фактически зарегистрированными
		// тестами (.ДобавитьТест("Имя")); по нему же parseFile строит кейсы.
		// Служебные модули фреймворка таких регистраций не содержат и отсекаются.
		return parseBslTestModule(content, 'yaxunit') !== undefined;
	}

	public describeFileLocation(fileUri: vscode.Uri, _workspaceRoot: string) {
		// В дереве: <Расширение> → <Модуль> (вместо бессмысленного Module.bsl).
		// Группу даёт корень раскладки: сегмент пути перед CommonModules у проекта
		// EDT это src, а не имя проекта
		const root = owningRoot(this.roots, fileUri.fsPath);
		const segments = fileUri.fsPath.split(/[\\/]/);
		const index = segments.lastIndexOf('CommonModules');
		const group = root ? root.name || path.basename(root.dir) : index >= 2 ? segments[index - 1] : undefined;
		return {
			segments: group ? [group] : [],
			label: extractModuleName(fileUri.fsPath)
		};
	}

	/**
	 * Модули тестового расширения прогоняются одним запуском 1С: фильтр YAxUnit
	 * принимает список модулей, отдельный сеанс на модуль только умножает время.
	 */
	public batchGroupKey(): string {
		return 'all';
	}

	/**
	 * Батч-прогон: один запуск 1С со списком модулей в фильтре.
	 *
	 * Отчёт общий, кейсы раскладываются по файлам по модулю из classname и
	 * расширению из package набора.
	 *
	 * @param units - Файлы прогона (модули тестового расширения)
	 * @param reportDir - Каталог отчёта прогона
	 * @returns План батч-прогона
	 */
	public async buildBatchRunPlan(units: RunUnit[], reportDir: string): Promise<AdapterRunPlan | undefined> {
		const modules = [...new Set(units.map((unit) => extractModuleName(unit.fileUri.fsPath)))];
		const extensions = await this.extensionNames(units);
		return this.buildDirectRunPlan({ extensions, modules }, reportDir, this.runtime.getWorkspaceRoot());
	}

	public async buildRunPlan(unit: RunUnit, reportDir: string): Promise<AdapterRunPlan> {
		const moduleName = extractModuleName(unit.fileUri.fsPath);
		const extensions = await this.extensionNames([unit]);
		// Модуль целиком либо выбранные тесты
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
			const dotEnvPath = path.join(workspaceRoot, '.env');
			if (fssync.existsSync(dotEnvPath)) {
				try {
					envMap = parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (n) => process.env[n]);
				} catch {
					envMap = new Map();
				}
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

		const explicitConfigPath =
			config.get<string>('test.path.yaxunitConfig', '').trim()
			|| envMap.get('YAXUNIT_CONFIG_PATH')?.trim();
		const defaultConfigPath = workspaceRoot && fssync.existsSync(path.join(workspaceRoot, 'tools', 'yaxunit.json'))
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
			forbiddenSyncConnection: envMap.get('SYNC_IB_CONNECTION'),
			protectedPatterns: parseProtectedIbPatterns(envMap.get('PROTECTED_IB_PATTERNS')),
			allowedDbs: parseAllowedDbs(envMap.get('RUNTIME_1C_ALLOWED_DBS')),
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

	/**
	 * Имена расширений, которым принадлежат запускаемые модули.
	 *
	 * Имя расширения для фильтра берётся из метаданных исходников.
	 * Оно может не совпадать с именем каталога.
	 *
	 * @param units - Файлы прогона
	 * @returns Имена расширений без повторов
	 */
	private async extensionNames(units: RunUnit[]): Promise<string[]> {
		const workspaceRoot = this.runtime.getWorkspaceRoot();
		if (!workspaceRoot) {
			return [];
		}
		const scope = await configurationScope(workspaceRoot);
		const roots = [...scope.extensions, ...scope.testExtensions];
		const names = units.map((unit) => owningRoot(roots, unit.fileUri.fsPath)?.name);
		return [...new Set(names.filter((name): name is string => name !== undefined && name.length > 0))];
	}

	/**
	 * Базовый конфиг прогона YAxUnit, если задан и существует на диске.
	 */
	private async readBaseConfig(
		configuredPath: string,
		workspaceRoot: string | undefined
	): Promise<Record<string, unknown> | undefined> {
		if (!configuredPath || !workspaceRoot) {
			return undefined;
		}
		const configPath = resolveConfigPath(configuredPath, workspaceRoot);
		try {
			return JSON.parse(stripBom(await fs.readFile(configPath, 'utf8'))) as Record<string, unknown>;
		} catch (error) {
			throw new Error(`Конфиг YAxUnit не прочитан: ${configPath}. ${(error as Error).message}`);
		}
	}
}

/** Убирает BOM в начале JSON-файла. */
function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Корень раскладки, которому принадлежит файл: из вложенных самый глубокий. */
function owningRoot(roots: readonly SourceRoot[], file: string): SourceRoot | undefined {
	let found: SourceRoot | undefined;
	for (const root of roots) {
		if (sameOrUnder(file, root.dir) && (!found || root.dir.length > found.dir.length)) {
			found = root;
		}
	}
	return found;
}

/**
 * Модуль, как его называет отчёт YAxUnit: «Расширение.Модуль».
 *
 * У модуля вне известных расширений остаётся одно имя модуля.
 *
 * @param roots - Корни раскладки
 * @param fsPath - Путь к модулю
 */
function reportModuleName(roots: readonly SourceRoot[], fsPath: string): string {
	const root = owningRoot(roots, fsPath);
	const moduleName = extractModuleName(fsPath);
	return root?.isExtension && root.name ? `${root.name}.${moduleName}` : moduleName;
}

/**
 * testcase YAxUnit с именами, как в дереве тестов.
 *
 * В name YAxUnit пишет представление теста: описание из регистрации, без него у
 * теста с параметрами имя метода с параметрами. Процедура есть только в classname
 * («Модуль.Метод»), расширение - в package набора. В дереве тест назван
 * процедурой, а модуль в отчёте называется «Расширение.Модуль».
 *
 * @param testCase - testcase из отчёта YAxUnit
 * @returns testcase с процедурой в name и модулем с расширением в className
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

export function extractModuleName(fsPath: string): string {
	const segments = fsPath.split(/[\\/]/);
	const index = segments.lastIndexOf('CommonModules');
	if (index >= 0 && index + 1 < segments.length) {
		return segments[index + 1];
	}
	return path.basename(path.dirname(fsPath));
}
