/**
 * Чистый конструктор конфигурации VAParams.json и параметров запуска
 * Vanessa Automation 1.2.043.1 + VanessaExt + интеграция с 1С:СППР.
 * Не зависит от VS Code API и покрывается модульными тестами в Node.js.
 * @module vanessaConfigBuilder
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import { globSync } from 'glob';

/** Зафиксированная версия релиза Pr-Mex/vanessa-automation. */
export const PINNED_VANESSA_TAG = '1.2.043.1';

/** Параметры генерации файла VAParams.json. */
export interface VanessaParamsInput {
	/** Каталог или файл .feature сценариев. */
	featurePath: string;
	/** Каталог отчёта JUnit XML. */
	junitReportDir?: string;
	/** Каталог отчёта Allure. */
	allureReportDir?: string;
	/** Каталог отчёта Cucumber JSON. */
	cucumberReportDir?: string;
	/** Путь к нативной компоненте VanessaExt (zip/dll/so). */
	vanessaExtPath?: string;
	/** Настройки интеграции с 1С:СППР. */
	sppr?: {
		enabled: boolean;
		exchangeDir: string;
		reportDir?: string;
	};
	/** Параметры автоподключения TestClient (без ручного ввода пароля). */
	testClient?: {
		name?: string;
		connectionString: string;
		user?: string;
		password?: string;
	};
	/** Закрывать клиент тестирования после выполнения. */
	exitAfterRun?: boolean;
}

/**
 * Ищет основной файл обработки Vanessa Automation (`vanessa-automation-single.epf` или `vanessa-automation.epf`)
 * в распакованном кэше релиза.
 */
export function findVanessaEpf(extractRoot: string): string | undefined {
	if (fssync.existsSync(extractRoot) && fssync.statSync(extractRoot).isFile()) {
		return extractRoot.toLowerCase().endsWith('.epf') ? extractRoot : undefined;
	}
	const singleHits = globSync('**/vanessa-automation-single.epf', {
		cwd: extractRoot,
		absolute: true,
		nocase: true,
	});
	if (singleHits.length > 0) {
		return singleHits[0];
	}
	const baseHits = globSync('**/vanessa-automation.epf', {
		cwd: extractRoot,
		absolute: true,
		nocase: true,
	});
	return baseHits[0];
}

/**
 * Ищет файл нативной внешней компоненты VanessaExt под текущую платформу
 * (Windows 11 `.dll` / `.zip` или Ubuntu 24.04 `.so` / `.zip`).
 */
export function findVanessaExtBinary(
	extractRoot: string,
	platform: NodeJS.Platform = process.platform
): string | undefined {
	if (fssync.existsSync(extractRoot) && fssync.statSync(extractRoot).isFile()) {
		return extractRoot;
	}
	const allCandidates = globSync('**/*.{zip,dll,so}', {
		cwd: extractRoot,
		absolute: true,
		nocase: true,
	}).sort();

	if (allCandidates.length === 0) {
		return undefined;
	}

	const isLinuxArtifact = (file: string): boolean => {
		const lower = path.basename(file).toLowerCase();
		return lower.endsWith('.so') || /(?:linux|ubuntu|lin)/.test(lower);
	};
	const isWinArtifact = (file: string): boolean => {
		const lower = path.basename(file).toLowerCase();
		return lower.endsWith('.dll') || (!isLinuxArtifact(file) && /(?:win|win32|win64)/.test(lower));
	};

	if (platform === 'win32') {
		const isWin64 = (file: string): boolean => /(?:win64|x64|amd64)/i.test(path.basename(file));
		if (process.arch === 'x64') {
			return allCandidates.find((f) => isWinArtifact(f) && isWin64(f))
				?? allCandidates.find(isWinArtifact)
				?? allCandidates.find((f) => !isLinuxArtifact(f))
				?? allCandidates[0];
		}
		return allCandidates.find(isWinArtifact)
			?? allCandidates.find((f) => !isLinuxArtifact(f))
			?? allCandidates[0];
	}
	return allCandidates.find(isLinuxArtifact)
		?? allCandidates.find((f) => !isWinArtifact(f))
		?? allCandidates[0];
}

/**
 * Формирует объект конфигурации `VAParams.json` для Vanessa Automation 1.2.043.1
 * с подключением VanessaExt и опциональной выгрузкой отчётов в 1С:СППР.
 */
export function buildVanessaParamsJson(input: VanessaParamsInput): Record<string, unknown> {
	const params: Record<string, unknown> = {
		ВерсияПлатформыДляГенерацииСкриншотов: '',
		ВыполнитьСценарии: true,
		ЗавершитьРаботуСистемы: input.exitAfterRun ?? true,
		ЗакрытьTestClientПослеЗапускаСценариев: true,
		КаталогФич: input.featurePath,
		ИспользоватьГласнуюСинхронизацию: false,
		ДелатьСкриншотПриВозникновенииОшибки: Boolean(input.vanessaExtPath),
		ИспользоватьВнешнююКомпоненту: Boolean(input.vanessaExtPath),
		ИспользоватьБыстрыйПарсерGherkin: Boolean(input.vanessaExtPath),
	};

	if (input.vanessaExtPath) {
		params.ПутьКВнешнейКомпоненте = input.vanessaExtPath;
		params.ИспользоватьКомпонентуVanessaExt = true;
		params.ТихаяУстановкаVanessaExt = true;
		params.ИспользоватьВнешнююКомпонентуДляСкриншотов = true;
		params.СпособСнятияСкриншотовВнешнейКомпонентой = 2;
		if (input.junitReportDir) {
			params.КаталогВыгрузкиСкриншотов = path.join(input.junitReportDir, 'screenshots');
		}
	}

	if (input.junitReportDir) {
		params.ДелатьОтчетВФорматеjUnit = true;
		params.ОтчетJUnit = {
			КаталогВыгрузкиJUnit: input.junitReportDir,
		};
	}
	if (input.allureReportDir) {
		params.ДелатьОтчетВФорматеАллюр = true;
		params.ОтчетAllure = {
			КаталогВыгрузкиAllure: input.allureReportDir,
		};
	}
	if (input.cucumberReportDir) {
		params.ДелатьОтчетВФорматеCucumberJson = true;
		params.ОтчетCucumber = {
			КаталогВыгрузкиCucumberJson: input.cucumberReportDir,
		};
	}

	if (input.testClient?.connectionString) {
		const clientName = input.testClient.name ?? 'Этот клиент';
		const extraParams: string[] = [];
		if (input.testClient.user) {
			extraParams.push(`/N"${input.testClient.user}"`);
		}
		if (input.testClient.password) {
			extraParams.push(`/P"${input.testClient.password}"`);
		}
		params.КлиентТестирования = {
			ЗапускатьКлиентТестированияСМаксимизированнымОкном: true,
			ДанныеКлиентовТестирования: [
				{
					Имя: clientName,
					Синоним: '',
					ТипКлиента: 'Тонкий',
					ПутьКИнфобазе: input.testClient.connectionString,
					ДопПараметры: extraParams.join(' '),
					ИмяКомпьютера: 'localhost',
				},
			],
		};
	}

	if (input.sppr?.enabled && input.sppr.exchangeDir.trim()) {
		const spprReportDir = input.sppr.reportDir?.trim()
			|| path.join(input.sppr.exchangeDir.trim(), 'spprreport');
		params.ВыгружатьСтатусВыполненияСценариевВСППР = true;
		params.КаталогВыгрузкиСППР = spprReportDir;
	}

	return params;
}

/**
 * Проверяет, нужен ли запуск через `xvfb-run -a` на Linux (Ubuntu 24.04+ без DISPLAY).
 */
export function needsXvfbWrapper(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env
): boolean {
	if (platform !== 'linux') {
		return false;
	}
	return !env.DISPLAY && !env.WAYLAND_DISPLAY;
}
