/**
 * Чистые Node-контракты выполнения команд, шаблонов выходных файлов сборки,
 * реестра монопольного доступа к файловой ИБ и переопределения окружения запуска
 * (0 импортов `vscode`).
 *
 * Консолидирует бывшие `commandExecutionTypes.ts`, `buildOutput.ts`,
 * `exclusiveInfobase.ts` и `launchSelection.ts`.
 *
 * @module runtime/executionContracts
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// Command execution contracts (wait: true)
// ---------------------------------------------------------------------------

/** Параметры программного/пайплайн-вызова команды расширения. */
export interface CommandExecutionOptions {
	/** При `true` команда выполняется синхронно и возвращает `StructuredCommandResult`. */
	wait?: boolean;
	/** Путь к корню проекта (передаётся явно вместо или вместе с контекстом workspace). */
	projectPath?: string;
	/** Каталог, в котором команда инициализации создаёт проект AGY. */
	root?: string;
	/** Устаревший параметр (не используется). */
	settingsFile?: string;
	/** Явная строка подключения к ИБ. */
	ibConnection?: string;
	/** SHA коммита для инкрементальной загрузки (пустая строка — полная загрузка). */
	sha?: string;
	/** Обновлять ли конфигурацию БД сразу после загрузки. */
	updateDb?: boolean;
	/** Явный список имён расширений; без него — сохранённый выбор проекта. */
	extensions?: string[];
	/** Профиль запуска для совместимости вызовов. */
	profile?: string;
	/** Имя `.env.<id>` окружения на этот прогон; пустая строка — по умолчанию. */
	environment?: string;
	/** Ключи включаемых тестовых фреймворков (`test.configure`). */
	frameworks?: string[];
	/** Путь к внешней обработке/отчёту для запуска в Предприятии (`/Execute`). */
	execute?: string;
	/** Строка параметров запуска `/C`. */
	command?: string;
	/** Сообщение при попытке начать сеанс в заблокированной базе. */
	lockMessage?: string;
	/** Код допуска в заблокированную базу. */
	accessCode?: string;
	/** Время начала блокировки сеансов (2.x). */
	lockStart?: string;
	/** Время окончания блокировки сеансов (2.x). */
	lockEnd?: string;
	/** Отбор сеансов (`appid=Designer|name=Администратор`). */
	sessionFilter?: string;
	/** Режим отбора сеансов (`ONLY`, `OFF`, `EXCEPT`, `DEFAULT`, `ALL`). */
	sessionFilterMode?: string;
	/** Не запрещать начало сеансов при их завершении. */
	keepSessionsUnlocked?: boolean;
	/** Ожидание завершения сеансов, секунды (3.x). */
	sessionTimeout?: number;
	/** Число попыток завершения зависших сеансов (3.x). */
	sessionRetry?: number;
	/** Показывать соединения ИБ вместе с сеансами (3.x). */
	sessionConnections?: boolean;
	/** Идентификатор или название пайплайна (`pipelines.run`). */
	pipeline?: string;
	/** Каталог собранных файлов: относительно корня проекта или абсолютный, с переменными. */
	outputDirectory?: string;
	/** Имя собранного файла без расширения, с переменными `${name}`, `${folder}`, `${version}`, `${gitBranch}`. */
	outputName?: string;
	/** Метод HTTP-запроса к OData (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`). */
	method?: string;
	/** Ресурс OData: набор, элемент, свойство или `$metadata`. */
	resource?: string;
	/** Адрес публикации ИБ для `odata.query`. */
	url?: string;
	/** Отбор `$filter`. */
	filter?: string;
	/** Поля `$select` через запятую. */
	select?: string;
	/** Связанные данные `$expand`. */
	expand?: string;
	/** Сортировка `$orderby`. */
	orderby?: string;
	/** Число записей `$top`. */
	top?: number;
	/** Пропуск записей `$skip`. */
	skip?: number;
	/** Тело `POST`/`PUT`/`PATCH`: объект или строка JSON. */
	body?: unknown;
	/** Объекты для включения в состав стандартного интерфейса OData. */
	include?: string[];
	/** Объекты для исключения из состава стандартного интерфейса OData. */
	exclude?: string[];
	/** Вернуть все доступные к публикации объекты OData. */
	available?: boolean;
}

/** Сводка прогона тестов по jUnit-отчёту. */
export interface TestRunStats {
	total: number;
	passed: number;
	failed: number;
	errors: number;
	skipped: number;
	reportPath: string;
	failedTests: string[];
}

/** Ошибка синтаксического контроля с координатами исходника. */
export interface SyntaxCheckError {
	filepath: string;
	metadataPath: string;
	severity: 'error' | 'warning';
	message: string;
}

/** Структурированный результат выполнения команды при `wait: true`. */
export interface StructuredCommandResult {
	success: boolean;
	exitCode: number;
	stdout: string;
	stderr: string;
	artifact?: string;
	artifacts?: string[];
	tests?: TestRunStats;
	errors?: SyntaxCheckError[];
	data?: unknown;
}

// ---------------------------------------------------------------------------
// Build output path templating
// ---------------------------------------------------------------------------

/** Тип собираемого артефакта 1С (расширение файла). */
export type BuildFileType = 'cf' | 'cfe' | 'epf' | 'erf';

/** Поддерживаемые переменные шаблона выходного файла. */
export const BUILD_OUTPUT_VARIABLES = ['name', 'folder', 'version', 'gitBranch'] as const;

export type BuildOutputVariable = (typeof BUILD_OUTPUT_VARIABLES)[number];

/** Параметры вызова с шаблонами пути и имени результата сборки. */
export interface BuildOutputOptions {
	outputDirectory?: unknown;
	outputName?: unknown;
}

/** Описание собираемого объекта для подстановки переменных шаблона. */
export interface BuildOutputTarget {
	label: string;
	type: BuildFileType;
	directory: string;
	name: string;
	variables: Partial<Record<BuildOutputVariable, string>>;
	unavailable?: Partial<Record<BuildOutputVariable, string>>;
}

const TEMPLATE_VAR_RX = /\$\{([^}]*)\}/g;
const INVALID_WIN_CHARS_RX = /[<>:"/\\|?*\u0000-\u001f]/g;

function extractStringOption(
	options: BuildOutputOptions,
	field: keyof BuildOutputOptions
): { value?: string } | { error: string } {
	const raw = options[field];
	if (raw === undefined || raw === null) {
		return {};
	}
	if (typeof raw !== 'string') {
		return { error: `Параметр ${field} должен быть строкой` };
	}
	const trimmed = raw.trim();
	return trimmed.length > 0 ? { value: trimmed } : {};
}

/** Возвращает `true`, если задан хотя бы один параметр пути результата. */
export function hasBuildOutput(options: BuildOutputOptions | undefined): boolean {
	if (!options) {
		return false;
	}
	return (['outputDirectory', 'outputName'] as const).some((field) => {
		const parsed = extractStringOption(options, field);
		return 'error' in parsed || parsed.value !== undefined;
	});
}

/** Извлекает набор переменных, используемых в `outputDirectory` и `outputName`, либо ошибку валидации. */
export function buildOutputVariables(
	options: BuildOutputOptions
): { variables: Set<BuildOutputVariable> } | { error: string } {
	const variables = new Set<BuildOutputVariable>();
	for (const field of ['outputDirectory', 'outputName'] as const) {
		const parsed = extractStringOption(options, field);
		if ('error' in parsed) {
			return parsed;
		}
		for (const match of (parsed.value ?? '').matchAll(TEMPLATE_VAR_RX)) {
			const varName = match[1];
			const found = BUILD_OUTPUT_VARIABLES.find((candidate) => candidate === varName);
			if (found === undefined) {
				const allowed = BUILD_OUTPUT_VARIABLES.map((candidate) => `\${${candidate}}`).join(', ');
				return { error: `Неизвестная переменная \${${varName}} в ${field}, доступны ${allowed}` };
			}
			variables.add(found);
		}
	}
	return { variables };
}

function applyTemplateVariables(
	template: string,
	target: BuildOutputTarget
): { value: string } | { error: string } {
	let missingVar: BuildOutputVariable | undefined;
	const rendered = template.replace(TEMPLATE_VAR_RX, (_, rawName: string) => {
		const variable = rawName as BuildOutputVariable;
		const resolved = target.variables[variable]?.replace(INVALID_WIN_CHARS_RX, '_').trim();
		if (!resolved) {
			missingVar ??= variable;
			return '';
		}
		return resolved;
	});
	if (missingVar === undefined) {
		return { value: rendered };
	}
	const reason = target.unavailable?.[missingVar];
	return { error: `Нет значения \${${missingVar}} для ${target.label}${reason ? `: ${reason}` : ''}` };
}

function normalizePosixDir(rawDir: string): string {
	const forward = rawDir.replaceAll('\\', '/');
	if (path.posix.isAbsolute(forward) || path.win32.isAbsolute(forward)) {
		return forward.length > 1 ? forward.replace(/\/+$/, '') : forward;
	}
	return path.posix.normalize(forward).replace(/\/+$/, '') || '.';
}

function resolveTargetFileName(
	template: string,
	target: BuildOutputTarget
): { name: string } | { error: string } {
	if (/[/\\]/.test(template)) {
		return { error: 'outputName задаёт только имя файла, каталог передаётся в outputDirectory' };
	}
	const rendered = applyTemplateVariables(template, target);
	if ('error' in rendered) {
		return rendered;
	}
	let cleanName = rendered.value.trim();
	const ext = `.${target.type}`;
	if (cleanName.toLowerCase().endsWith(ext)) {
		cleanName = cleanName.slice(0, -ext.length);
	}
	if (new RegExp(INVALID_WIN_CHARS_RX.source).test(cleanName)) {
		return { error: `В имени файла «${cleanName}» есть недопустимые символы` };
	}
	if (cleanName === '' || cleanName === '.' || cleanName === '..') {
		return { error: `Пустое имя файла для ${target.label}` };
	}
	return { name: cleanName };
}

function resolveSingleOutput(
	target: BuildOutputTarget,
	dirTemplate: string | undefined,
	nameTemplate: string | undefined
): { file: string } | { error: string } {
	let directory = target.directory;
	if (dirTemplate !== undefined) {
		const renderedDir = applyTemplateVariables(dirTemplate, target);
		if ('error' in renderedDir) {
			return renderedDir;
		}
		directory = renderedDir.value;
	}
	let fileName = target.name;
	if (nameTemplate !== undefined) {
		const resolvedName = resolveTargetFileName(nameTemplate, target);
		if ('error' in resolvedName) {
			return resolvedName;
		}
		fileName = resolvedName.name;
	}
	return { file: path.posix.join(normalizePosixDir(directory), `${fileName}.${target.type}`) };
}

/**
 * Разрешает пути итоговых собранных файлов для списка объектов и проверяет
 * отсутствие коллизий имён выходных файлов (без учёта регистра).
 */
export function resolveBuildOutputs(
	targets: readonly BuildOutputTarget[],
	options: BuildOutputOptions
): { files: string[] } | { error: string } {
	const dirOption = extractStringOption(options, 'outputDirectory');
	if ('error' in dirOption) {
		return dirOption;
	}
	const nameOption = extractStringOption(options, 'outputName');
	if ('error' in nameOption) {
		return nameOption;
	}

	const files: string[] = [];
	const collisionMap = new Map<string, { file: string; labels: string[] }>();

	for (const target of targets) {
		const single = resolveSingleOutput(target, dirOption.value, nameOption.value);
		if ('error' in single) {
			return single;
		}
		files.push(single.file);
		const lowerKey = single.file.toLowerCase();
		const entry = collisionMap.get(lowerKey) ?? { file: single.file, labels: [] };
		entry.labels.push(target.label);
		collisionMap.set(lowerKey, entry);
	}

	const collisions = [...collisionMap.values()]
		.filter((entry) => entry.labels.length > 1)
		.map((entry) => `${entry.file}: для ${entry.labels.join(' и ')}`);
	if (collisions.length > 0) {
		return { error: `Несколько объектов получают один файл\n${collisions.join('\n')}` };
	}
	return { files };
}

// ---------------------------------------------------------------------------
// Exclusive file infobase registry
// ---------------------------------------------------------------------------

/** Держатель файловой ИБ, способный временно освободить её и восстановить работу. */
export interface InfobaseHolder {
	readonly label: string;
	heldInfobase(): string | undefined;
	release(): Promise<boolean>;
	restore(): Promise<void>;
}

const activeInfobaseHolders = new Set<InfobaseHolder>();

/** Регистрирует держателя файловой ИБ и возвращает хэндл снятия регистрации. */
export function registerInfobaseHolder(holder: InfobaseHolder): { dispose(): void } {
	activeInfobaseHolders.add(holder);
	return {
		dispose: () => {
			activeInfobaseHolders.delete(holder);
		},
	};
}

/** Нормализует путь к каталогу файловой ИБ в ключ сравнения (case-insensitive на Windows). */
export function infobaseKey(infobase: string): string {
	const resolved = path.resolve(infobase);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Возвращает держателя, удерживающего указанный каталог файловой ИБ в данный момент. */
export function infobaseHolder(infobase: string): InfobaseHolder | undefined {
	const targetKey = infobaseKey(infobase);
	for (const holder of activeInfobaseHolders) {
		const held = holder.heldInfobase();
		if (held !== undefined && infobaseKey(held) === targetKey) {
			return holder;
		}
	}
	return undefined;
}

/** Формирует диагностическую строку журнала перед запуском команды над базой. */
export function exclusiveInfobaseLogLine(project: string, profile: string, connection: string): string {
	return `Проект: ${project}, профиль: ${profile}, база: ${connection}`;
}

// ---------------------------------------------------------------------------
// Scoped launch environment selection (AsyncLocalStorage)
// ---------------------------------------------------------------------------

/** Контекст переопределения окружения на время выполнения шага цепочки. */
export interface LaunchSelection {
	/** @deprecated Устаревшее поле legacy-пайплайнов (игнорируется). */
	profile?: string;
	/** Имя `.env.<id>` окружения; `null` — принудительно базовое окружение без `.env.<id>`. */
	environment?: string | null;
}

const launchSelectionStorage = new AsyncLocalStorage<LaunchSelection>();

/** Выполняет `fn` с переопределённым окружением запуска в асинхронном контексте. */
export function runWithLaunchSelection<T>(selection: LaunchSelection, fn: () => T): T {
	return launchSelectionStorage.run(selection, fn);
}

/** Возвращает текущее переопределение окружения запуска, если активно. */
export function launchSelectionOverride(): LaunchSelection | undefined {
	return launchSelectionStorage.getStore();
}

/** Выполняет `fn` вне контекста `runWithLaunchSelection` (с выбором редактора). */
export function outsideLaunchSelection<T>(fn: () => T): T {
	return launchSelectionStorage.exit(fn);
}
