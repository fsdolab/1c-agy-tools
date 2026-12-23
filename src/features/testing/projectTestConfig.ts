import * as path from 'node:path';

/**
 * Чтение тестовой конфигурации проекта (VAParams, отчёты YAxUnit / VA).
 * Чистые функции, тестируются без vscode.
 */

/**
 * Цель отчёта прогона: где и в каком формате искать результаты
 */
export interface ReportTarget {
	/** Формат отчёта */
	format: 'junit' | 'cucumber';
	/** Абсолютный путь к файлу или каталогу отчёта */
	path: string;
}

/**
 * Подставляет $workspaceRoot и разрешает относительный путь от корня workspace
 *
 * @param value - Путь из конфига (например '$workspaceRoot/build/out' или './tools/x.json')
 * @param workspaceRoot - Абсолютный путь к корню workspace
 * @returns Абсолютный нормализованный путь
 */
export function resolveConfigPath(value: string, workspaceRoot: string): string {
	let result = value.trim().replace(/^\$workspaceRoot[\\/]?/, '');
	if (!path.isAbsolute(result)) {
		result = path.join(workspaceRoot, result);
	}
	return path.normalize(result);
}

/**
 * Истина в терминах настроек VA: булево true либо строки «Истина»/«True».
 *
 * @param value - Значение флага из VAParams
 * @returns true, если флаг включён
 */
export function vaFlagOn(value: unknown): boolean {
	if (typeof value === 'boolean') {
		return value;
	}
	if (typeof value === 'string') {
		const lowered = value.trim().toLowerCase();
		return lowered === 'истина' || lowered === 'true';
	}
	return false;
}

/**
 * Каталог выгрузки отчёта VA: плоское поле или вложенная секция.
 *
 * Vanessa Automation принимает оба написания настроек, в живых конфигах
 * встречаются оба; регистр буквы j в именах ключей также различается.
 *
 * @param vaParams - Разобранное содержимое VAParams
 * @param flatKeys - Имена плоских полей каталога
 * @param sections - Пары «секция, ключ каталога»
 * @returns Каталог как записан в конфиге или undefined
 */
function vaReportDir(
	vaParams: Record<string, unknown>,
	flatKeys: string[],
	sections: [string, string][]
): string | undefined {
	for (const key of flatKeys) {
		const value = vaParams[key];
		if (typeof value === 'string' && value.length > 0) {
			return value;
		}
	}
	for (const [section, key] of sections) {
		const sectionValue = vaParams[section];
		if (typeof sectionValue === 'object' && sectionValue !== null) {
			const value = (sectionValue as Record<string, unknown>)[key];
			if (typeof value === 'string' && value.length > 0) {
				return value;
			}
		}
	}
	return undefined;
}

/**
 * Отчёт VA, который прогон читает: сначала jUnit, затем Cucumber JSON.
 *
 * @param vaParams - Разобранное содержимое файла настроек VA
 * @returns Формат и каталог как записан в файле
 */
export function vanessaReportSpec(
	vaParams: Record<string, unknown>,
): { format: 'junit' | 'cucumber'; path: string } | undefined {
	if (vaFlagOn(vaParams['ДелатьОтчетВФорматеjUnit'])) {
		const dir = vaReportDir(
			vaParams,
			['КаталогВыгрузкиJUnit', 'КаталогВыгрузкиjUnit', 'КаталогОтчетаJUnit'],
			[['ОтчетJUnit', 'КаталогВыгрузкиJUnit'], ['ОтчетjUnit', 'КаталогВыгрузкиjUnit']],
		);
		if (dir) {
			return { format: 'junit', path: dir };
		}
	}
	if (vaFlagOn(vaParams['ДелатьОтчетВФорматеCucumberJson'])) {
		const dir = vaReportDir(
			vaParams,
			['КаталогВыгрузкиCucumberJson'],
			[['ОтчетCucumber', 'КаталогВыгрузкиCucumberJson']],
		);
		if (dir) {
			return { format: 'cucumber', path: dir };
		}
	}
	return undefined;
}

/**
 * Абсолютный каталог отчёта VA, который прогон читает.
 *
 * @param vaParams - Разобранное содержимое файла настроек VA
 * @param workspaceRoot - Корень проекта
 * @returns Каталог на диске или undefined, если отчёт не задан
 */
export function vanessaReportTarget(
	vaParams: Record<string, unknown>,
	workspaceRoot: string
): ReportTarget | undefined {
	const spec = vanessaReportSpec(vaParams);
	return spec === undefined ? undefined : { format: spec.format, path: resolveConfigPath(spec.path, workspaceRoot) };
}

/**
 * Каталоги отчётов VA, которые в файле включены: jUnit, Cucumber JSON и Allure.
 *
 * @param vaParams - Разобранное содержимое файла настроек VA
 * @param workspaceRoot - Корень проекта
 * @returns Абсолютные пути каталогов
 */
export function vanessaResultDirs(vaParams: Record<string, unknown>, workspaceRoot: string): string[] {
	const dirs: string[] = [];
	const add = (on: boolean, flatKeys: string[], sections: [string, string][]) => {
		if (!on) {
			return;
		}
		const dir = vaReportDir(vaParams, flatKeys, sections);
		if (dir) {
			dirs.push(resolveConfigPath(dir, workspaceRoot));
		}
	};
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеjUnit']),
		['КаталогВыгрузкиJUnit', 'КаталогВыгрузкиjUnit', 'КаталогОтчетаJUnit'],
		[['ОтчетJUnit', 'КаталогВыгрузкиJUnit'], ['ОтчетjUnit', 'КаталогВыгрузкиjUnit']],
	);
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеCucumberJson']),
		['КаталогВыгрузкиCucumberJson'],
		[['ОтчетCucumber', 'КаталогВыгрузкиCucumberJson']],
	);
	add(
		vaFlagOn(vaParams['ДелатьОтчетВФорматеАллюр']),
		['КаталогВыгрузкиAllure'],
		[['ОтчетAllure', 'КаталогВыгрузкиAllure']],
	);
	return dirs;
}
