import { configurationScope } from '../../../shared/activeConfiguration';
import { sameOrUnder, type SourceRoot } from '../../../shared/projectLayout';
import { runnerPath } from '../../../shared/projectPaths';
import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import { VRunnerManager } from '../../../shared/vrunnerManager';
import { TestFrameworkAdapter, AdapterRunPlan, RunUnit } from '../frameworkAdapter';
import { DiscoveredFile } from '../parsers/parserTypes';
import { parseBslTestModule } from '../parsers/bslTestParser';
import type { JUnitCase } from '../parsers/junitParser';
import { resolveConfigPath, yaxunitSectionFromEnv, type ReportTarget, type YaxunitProfileSection } from '../projectTestConfig';
import { projectConfiguration } from '../../../shared/projectConfiguration';
import type { YaxunitFilter } from '../../../shared/vrunnerCli';
import { parseDotEnv } from '../../../shared/dotEnv';
import { projectPlatformRoots } from '../../../shared/platformSettings';
import { needsXvfbWrapper } from '../../../shared/vanessaComponent';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	resolveDirectPlatformBinary,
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
 * Запуск: готовый конфиг из секции yaxunit активного профиля. Панель копирует
 * его в каталог прогона и меняет фильтр на выбранные тесты: с --yaxunit-config
 * раннер берёт файл как есть. Отчёт берётся из reportPath. Без конфига фильтр
 * уходит опциями команды, отчёт из report-path секции. Схемы 2 и 3 одинаковы.
 */
export class YaxunitAdapter implements TestFrameworkAdapter {
	public readonly id = 'yaxunit' as const;
	public readonly label = 'YAxUnit';

	public get usesVanessaRunner(): boolean {
		return this.runnerMode() === 'vrunner';
	}

	constructor(private readonly vrunner: VRunnerManager) {}

	private runnerMode(): 'direct' | 'vrunner' {
		const root = this.vrunner.getWorkspaceRoot();
		const raw = projectConfiguration(root).get<string>('test.yaxunit.runner', 'direct');
		return raw === 'vrunner' ? 'vrunner' : 'direct';
	}

	/** Корни, по которым идёт поиск; читаются вместе с масками, по ним файл получает место в дереве. */
	private roots: SourceRoot[] = [];

	public async isEnabled(): Promise<boolean> {
		const root = this.vrunner.getWorkspaceRoot();
		return projectConfiguration(root).get<boolean>('test.frameworks.yaxunit', true);
	}

	public async getIncludeGlobs(): Promise<string[]> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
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
		const connectionArgs = this.runnerMode() === 'vrunner' ? await this.vrunner.getIbConnectionParam() : undefined;
		return this.plan({ extensions, modules }, reportDir, connectionArgs);
	}

	public async buildRunPlan(unit: RunUnit, reportDir: string): Promise<AdapterRunPlan> {
		const moduleName = extractModuleName(unit.fileUri.fsPath);
		const extensions = await this.extensionNames([unit]);
		// Модуль целиком либо выбранные тесты
		const filter: YaxunitFilter =
			unit.caseNames && unit.caseNames.length > 0
				? { extensions, tests: unit.caseNames.map((name) => `${moduleName}.${name}`) }
				: { extensions, modules: [moduleName] };
		// --settings активного профиля подставляет planIntent централизованно.
		return this.plan(filter, reportDir);
	}

	/**
	 * План прогона по фильтру.
	 *
	 * По умолчанию (`test.yaxunit.runner = "direct"`) запускает `1cv8c` / `1cv8` напрямую
	 * с автосгенерированным `yaxunit-config.json` без `vrunner` и OneScript.
	 * В режиме `"vrunner"` сохранена обратная совместимость с профилями `vanessa-runner`.
	 */
	private async plan(filter: YaxunitFilter, reportDir: string, common?: string[]): Promise<AdapterRunPlan> {
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (this.runnerMode() === 'direct') {
			return this.buildDirectRunPlan(filter, reportDir, workspaceRoot);
		}

		const { settings, schema } = await this.vrunner.readActiveSettings();
		const profile = yaxunitSectionFromEnv(settings, schema);
		const baseConfig = await this.readBaseConfig(profile, workspaceRoot);
		const runOptions = {
			ordinaryApp: profile.ordinaryApp,
			exitCodePath: profile.exitCodePath,
			additional: profile.additional,
			noWait: profile.noWait,
		};

		if (baseConfig === undefined) {
			const [args] = await this.vrunner.planIntent({
				kind: 'test.yaxunit',
				filter,
				...runOptions,
				common,
			});
			return {
				tool: 'vrunner',
				args,
				reportTarget: junitTarget(profile.report, workspaceRoot),
				noReportHint: NO_REPORT_HINT,
			};
		}

		const baseFilter =
			baseConfig['filter'] && typeof baseConfig['filter'] === 'object'
				? (baseConfig['filter'] as Record<string, unknown>)
				: {};
		const reportPathRaw =
			typeof baseConfig['reportPath'] === 'string' && baseConfig['reportPath'].length > 0
				? baseConfig['reportPath']
				: undefined;
		const runConfig: Record<string, unknown> = {
			...baseConfig,
			filter: {
				...baseFilter,
				extensions: filter.extensions ?? null,
				modules: filter.modules ?? null,
				tests: filter.tests ?? null,
			},
		};
		const configPath = path.join(reportDir, 'yaxunit-config.json');
		await fs.writeFile(configPath, JSON.stringify(runConfig, null, 2), 'utf8');

		const [args] = await this.vrunner.planIntent({
			kind: 'test.yaxunit',
			configPath: await this.vrunner.runnerPath(configPath),
			...runOptions,
			common,
		});
		return {
			tool: 'vrunner',
			args,
			reportTarget: junitTarget(reportPathRaw, workspaceRoot),
			noReportHint: NO_REPORT_HINT,
		};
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

		let profile: YaxunitProfileSection = {};
		try {
			const { settings, schema } = await this.vrunner.readActiveSettings();
			profile = yaxunitSectionFromEnv(settings, schema);
		} catch {
			profile = {};
		}

		const envConn =
			envMap.get('DEV_IB_CONNECTION')
			?? envMap.get('IB_CONNECTION')
			?? envMap.get('ONEC_IB_CONNECTION')
			?? '';
		const ibConnection = envConn.trim() || (await this.vrunner.getIbConnectionValue?.() ?? '');
		const fallbackCreds = envConn.trim() ? undefined : await this.vrunner.getIbCredentials?.();
		const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';

		const configuredPath =
			config.get<string>('test.path.yaxunitConfig', '').trim()
			|| envMap.get('YAXUNIT_CONFIG_PATH')?.trim()
			|| profile.configPath;
		const baseConfig = configuredPath && workspaceRoot
			? await this.readBaseConfig({ configPath: configuredPath }, workspaceRoot)
			: undefined;

		const ordinaryApp = config.get<boolean>('test.yaxunit.ordinaryApp', false) || Boolean(profile.ordinaryApp);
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
				: profile.report;
		const reportPath = baseReportPath
			? resolveConfigPath(baseReportPath, workspaceRoot ?? reportDir)
			: path.join(reportDir, 'yaxunit-junit.xml');
		await fs.mkdir(path.dirname(reportPath), { recursive: true });

		const logFilePath = path.join(reportDir, 'yaxunit.log');
		const outLogPath = path.join(reportDir, '1c-out.log');
		const exitCodePath = profile.exitCodePath
			? resolveConfigPath(profile.exitCodePath, workspaceRoot ?? reportDir)
			: path.join(reportDir, 'yaxunit-exitcode.txt');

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
			additionalArgs: profile.additional,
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
		const workspaceRoot = this.vrunner.getWorkspaceRoot();
		if (!workspaceRoot) {
			return [];
		}
		const scope = await configurationScope(workspaceRoot);
		const roots = [...scope.extensions, ...scope.testExtensions];
		const names = units.map((unit) => owningRoot(roots, unit.fileUri.fsPath)?.name);
		return [...new Set(names.filter((name): name is string => name !== undefined && name.length > 0))];
	}

	/**
	 * Готовый конфиг прогона из секции профиля.
	 *
	 * Путь берётся из профиля, одинаково для схем 2 и 3. Ключа нет: конфига нет.
	 * Файл назван, но не читается: ошибка.
	 *
	 * @param profile - Секция yaxunit активного профиля
	 * @param workspaceRoot - Корень проекта
	 * @returns Содержимое конфига или undefined, когда профиль его не называет
	 */
	private async readBaseConfig(
		profile: YaxunitProfileSection,
		workspaceRoot: string | undefined
	): Promise<Record<string, unknown> | undefined> {
		if (!profile.configPath || !workspaceRoot) {
			return undefined;
		}
		const configPath = resolveConfigPath(profile.configPath, workspaceRoot);
		try {
			return JSON.parse(stripBom(await fs.readFile(configPath, 'utf8'))) as Record<string, unknown>;
		} catch (error) {
			throw new Error(`Конфиг YAxUnit из профиля не прочитан: ${configPath}. ${(error as Error).message}`);
		}
	}
}

/** Убирает BOM в начале JSON-файла. */
function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * Цель jUnit-отчёта по пути из профиля или конфига.
 *
 * @param reportPath - Путь, как он записан в настройках
 * @param workspaceRoot - Корень проекта
 */
function junitTarget(reportPath: string | undefined, workspaceRoot: string | undefined): ReportTarget | undefined {
	if (!reportPath) {
		return undefined;
	}
	return {
		format: 'junit',
		path: workspaceRoot ? resolveConfigPath(reportPath, workspaceRoot) : reportPath,
	};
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
