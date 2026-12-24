/**
 * Чистые Node-соглашения и константы путей проекта, строк подключения ИБ,
 * адреса стандартного интерфейса OData и объявлений методов BSL
 * (0 импортов `vscode`).
 *
 * Консолидирует бывшие `pathDefaults.ts`, `ibConnectionPath.ts`,
 * `odataEndpoint.ts` и `bslDeclaration.ts`.
 *
 * @module runtime/conventions
 */

import * as path from 'node:path';

// ---------------------------------------------------------------------------
// Path defaults & Scheme A / Scheme B conventions
// ---------------------------------------------------------------------------

/** Относительные пути исходников по умолчанию и каталог результатов сборки (`path.out`). */
export const DEFAULT_PATHS = {
	/** Исходники конфигурации (Схема А / Конфигуратор). */
	cf: 'src/cf',
	/** Исходники расширений (Схема А / Конфигуратор). */
	cfe: 'src/cfe',
	/** Исходники внешних обработок. */
	epf: 'src/epf',
	/** Исходники внешних отчётов. */
	erf: 'src/erf',
	/** Базовый каталог артефактов сборки (`path.out`). */
	out: 'build/out',
} as const;

/** Каталоги Схемы Б (`cfg/` + `cfe/<slug>/`) в проектах 1C:EDT. */
export const SCHEME_B_DIRS = {
	cfg: 'cfg',
	cfe: 'cfe',
} as const;

/** Фиксированные подкаталоги внутри каталога тестов. */
export const TESTS_SUBDIRS = {
	cfe: 'cfe',
	epf: 'epf',
} as const;

function trimRelativePath(value: string): string {
	return value
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\.\//, '')
		.replace(/\/+$/, '');
}

/** Возвращает путь подкаталога тестов относительно корня проекта через `/`. */
export function testsSubPath(testsRoot: string, subdir: string): string {
	const clean = trimRelativePath(testsRoot);
	return clean.length > 0 ? `${clean}/${subdir}` : subdir;
}

/** Подкаталоги результатов сборки внутри `path.out` (включая каталоги Схемы Б). */
export const BUILD_SUBDIRS = {
	/** Конфигурация (Схема Б): `build/out/cfg`. */
	cfg: 'cfg',
	/** Расширения решения: `build/out/cfe`. */
	cfe: 'cfe',
	/** Внешние обработки: `build/out/epf`. */
	epf: 'epf',
	/** Внешние отчёты: `build/out/erf`. */
	erf: 'erf',
	/** Тестовые расширения: `build/out/tests/cfe`. */
	testsCfe: 'tests/cfe',
	/** Тестовые обработки: `build/out/tests/epf`. */
	testsEpf: 'tests/epf',
	/** Промежуточный каталог сборки с переименованием файлов. */
	staging: 'staging',
	/** Временные файлы тест-раннера: `build/out/testapi`. */
	testapi: 'testapi',
	/** Шаблоны поставки: `build/out/dist`. */
	dist: 'dist',
	/** Данные автономного сервера: `build/out/ibsrv`. */
	ibsrv: 'ibsrv',
} as const;

/** Значения по умолчанию для группы настроек `1c-agy-tools.test.*`. */
export const DEFAULT_TESTING = {
	directoryName: 'tests',
	featuresPath: 'features',
} as const;

/** Соответствие ключей настроек `package.json` их константам по умолчанию. */
export const SETTING_DEFAULTS: ReadonlyArray<{ readonly key: string; readonly value: string }> = [
	{ key: '1c-agy-tools.path.out', value: DEFAULT_PATHS.out },
	{ key: '1c-agy-tools.test.directoryName', value: DEFAULT_TESTING.directoryName },
	{ key: '1c-agy-tools.test.path.features', value: DEFAULT_TESTING.featuresPath },
];

// ---------------------------------------------------------------------------
// Infobase connection string normalization (file & server paths)
// ---------------------------------------------------------------------------

/** Строка подключения к файловой ИБ по умолчанию. */
export const DEFAULT_IB_CONNECTION = '/F./build/ib';

const WIN_DRIVE_RX = /^[a-zA-Z]:[/\\]/;

function isWinPath(candidate: string): boolean {
	return WIN_DRIVE_RX.test(candidate) || /^[a-zA-Z]:$/.test(candidate);
}

function isAbsoluteAnyPlatform(candidate: string): boolean {
	return path.isAbsolute(candidate) || isWinPath(candidate) || candidate.startsWith('\\\\');
}

function normalizeResolvedPath(candidate: string): string {
	if (process.platform === 'win32') {
		return path.win32.normalize(candidate);
	}
	if (isWinPath(candidate) || candidate.startsWith('\\\\')) {
		return path.win32.normalize(candidate).replaceAll('\\', '/');
	}
	return path.normalize(candidate);
}

function resolveAgainstWorkspace(root: string, relOrAbs: string): string {
	if (isWinPath(root) || root.startsWith('\\\\')) {
		return normalizeResolvedPath(path.win32.resolve(root, relOrAbs));
	}
	return normalizeResolvedPath(path.resolve(root, relOrAbs));
}

/**
 * Извлекает абсолютный путь к каталогу файловой ИБ из строки подключения `/F…`,
 * снимая кавычки и разворачивая относительный путь от `workspaceRoot`.
 */
export function resolveFileIbAbsolutePath(fileConnectionString: string, workspaceRoot: string): string {
	const raw = fileConnectionString.trim().slice(2).trim().replace(/^["']|["']$/g, '');
	if (isAbsoluteAnyPlatform(raw)) {
		return normalizeResolvedPath(raw);
	}
	return resolveAgainstWorkspace(workspaceRoot, raw);
}

/**
 * Приводит файловую строку подключения `/F…` к каноническому абсолютному виду `/F<путь>` без кавычек.
 * Серверные строки `/S…` возвращаются без изменений.
 */
export function resolveFileIbConnectionString(connectionString: string, workspaceRoot: string): string {
	const trimmed = connectionString.trim();
	if (!trimmed.startsWith('/F')) {
		return trimmed;
	}
	return `/F${resolveFileIbAbsolutePath(trimmed, workspaceRoot)}`;
}

/**
 * Заключает путь файловой ИБ с пробелами в кавычки: `/F<путь>` -> `/F"<путь>"`.
 * Строки `/S…`, пути без пробелов и уже закавыченные пути не изменяются.
 */
export function quoteFileIbConnection(connectionString: string): string {
	const trimmed = connectionString.trim();
	if (!trimmed.startsWith('/F')) {
		return trimmed;
	}
	const rawPath = trimmed.slice(2);
	if (!rawPath || rawPath.startsWith('"') || !/\s/.test(rawPath)) {
		return trimmed;
	}
	return `/F"${rawPath}"`;
}

// ---------------------------------------------------------------------------
// OData endpoint registry
// ---------------------------------------------------------------------------

/** Результат разрешения корневого адреса OData: URL или текст причины недоступности. */
export type ODataEndpoint = { serviceRoot: string } | { problem: string };

/** Поставщик адреса OData текущего автономного сервера. */
export interface ODataEndpointProvider {
	resolve(root: string | undefined): ODataEndpoint;
}

let activeODataProvider: ODataEndpointProvider | undefined;

/** Регистрирует поставщика адреса OData; возвращает хэндл отмены регистрации. */
export function registerODataEndpointProvider(next: ODataEndpointProvider): { dispose(): void } {
	activeODataProvider = next;
	return {
		dispose: () => {
			if (activeODataProvider === next) {
				activeODataProvider = undefined;
			}
		},
	};
}

/** Возвращает адрес стандартного интерфейса OData проекта от активного поставщика. */
export function resolveODataEndpoint(root: string | undefined): ODataEndpoint {
	return (
		activeODataProvider?.resolve(root) ?? {
			problem: 'Автономный сервер недоступен в этом окне. Передайте адрес своей публикации в параметре url.',
		}
	);
}

// ---------------------------------------------------------------------------
// BSL procedure / function declaration matching
// ---------------------------------------------------------------------------

const BSL_IDENT = '[\\wа-яёА-ЯЁ]+';
const BSL_DECL_PREFIX = '^\\s*(?:Асинх|Async)?\\s*(?:Процедура|Функция|Procedure|Function)\\s+';

/** Регулярное выражение объявления процедуры/функции BSL; группа 1 — имя метода. */
export const METHOD_DECLARATION = new RegExp(`${BSL_DECL_PREFIX}(${BSL_IDENT})\\s*\\(`, 'i');

/** Проверяет, является ли строка модуля объявлением процедуры или функции BSL. */
export function isMethodDeclaration(line: string): boolean {
	return METHOD_DECLARATION.test(line);
}

/** Извлекает имя метода из строки объявления BSL или возвращает `undefined`. */
export function declaredMethodName(line: string): string | undefined {
	return METHOD_DECLARATION.exec(line)?.[1];
}

/** Проверяет без учёта регистра, что строка объявляет метод с указанным именем. */
export function declaresMethod(line: string, name: string): boolean {
	const declared = declaredMethodName(line);
	return declared !== undefined && declared.toLowerCase() === name.toLowerCase();
}
