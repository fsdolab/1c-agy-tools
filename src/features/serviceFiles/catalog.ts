/**
 * Поиск служебных файлов проекта 1С:EDT / AGY по имени.
 *
 * Каталоги `src`, `build`, `.git`, `.metadata` и `node_modules` не обходятся: там исходники
 * и артефакты сборки. Файлы конфигурации окружения лежат в корне, `.agt/` хранит привязки ИБ,
 * хуки и пайплайны, `.vscode/launch.json` — конфигурации запуска/отладки, `tools/` — настройки
 * тестирования и синтаксического контроля.
 */

import * as fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import { BASE_DOTENV_FILE } from '../../shared/environments';
import {
	AGT_HOOKS_REL_PATH,
	AGT_INFOBASE_LINKS_REL_PATH,
	AGT_PIPELINES_REL_PATH,
	PROJECT_STATE_DIR,
} from '../../shared/projectStateDir';

/** Каталоги, в которые обход не заходит. */
export const SKIP_DIRS = new Set(['src', 'build', '.git', '.metadata', 'node_modules']);

/** Образцы `.env`, которые окружением не являются. */
const DOTENV_TEMPLATES = new Set(['example', 'sample', 'template', 'dist']);

/** Вид служебного файла в дереве панели. */
export type ServiceFileKind =
	| 'infobaseLinks'
	| 'vscodeLaunch'
	| 'environment'
	| 'edtProject'
	| 'defaultVrd'
	| 'gitignore'
	| 'gitattributes'
	| 'hooks'
	| 'pipelines'
	| 'vanessa'
	| 'yaxunit'
	| 'syntax';

/** Найденный файл. */
export interface DiscoveredServiceFile {
	kind: ServiceFileKind;
	/** Путь от корня проекта через `/` */
	relPath: string;
}

/** Строка группы: найденный файл или место, куда панель создаёт новый. */
export interface ServiceFileRow {
	kind: ServiceFileKind;
	relPath: string;
	exists: boolean;
}

const VARIANT_STEMS: Partial<Record<ServiceFileKind, string>> = {
	vanessa: 'VAParams',
	yaxunit: 'yaxunit',
};

const SINGLE_FILES: { kind: ServiceFileKind; relPath: string }[] = [
	{ kind: 'infobaseLinks', relPath: AGT_INFOBASE_LINKS_REL_PATH },
	{ kind: 'vscodeLaunch', relPath: '.vscode/launch.json' },
	{ kind: 'edtProject', relPath: 'DT-INF/PROJECT.PMF' },
	{ kind: 'defaultVrd', relPath: 'default.vrd' },
	{ kind: 'gitignore', relPath: '.gitignore' },
	{ kind: 'gitattributes', relPath: '.gitattributes' },
	{ kind: 'hooks', relPath: AGT_HOOKS_REL_PATH },
	{ kind: 'pipelines', relPath: AGT_PIPELINES_REL_PATH },
	{ kind: 'syntax', relPath: 'tools/syntax-check-excludes.txt' },
];

/**
 * Узнаёт вид файла по относительному пути.
 *
 * @param relPath - Путь от корня проекта
 * @returns Вид или undefined, если имя панели ни о чём не говорит
 */
export function classifyServiceFile(relPath: string): ServiceFileKind | undefined {
	const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
	const segments = normalized.split('/');
	if (segments.some((segment) => SKIP_DIRS.has(segment))) {
		return undefined;
	}
	const name = segments[segments.length - 1] ?? '';
	const atRoot = segments.length === 1;
	if (atRoot && name === '.gitignore') {
		return 'gitignore';
	}
	if (atRoot && name === '.gitattributes') {
		return 'gitattributes';
	}
	if (normalized === AGT_INFOBASE_LINKS_REL_PATH) {
		return 'infobaseLinks';
	}
	if (normalized === AGT_HOOKS_REL_PATH) {
		return 'hooks';
	}
	if (normalized === AGT_PIPELINES_REL_PATH) {
		return 'pipelines';
	}
	if (normalized === '.vscode/launch.json') {
		return 'vscodeLaunch';
	}
	if (normalized === 'DT-INF/PROJECT.PMF' || normalized.endsWith('/DT-INF/PROJECT.PMF') || name === '.project') {
		return 'edtProject';
	}
	if (name.toLowerCase() === 'default.vrd') {
		return 'defaultVrd';
	}
	if (atRoot && isEnvironmentName(name)) {
		return 'environment';
	}
	if (/^VAParams.*\.json$/i.test(name) || name === 'vanessaConf.json') {
		return 'vanessa';
	}
	if (/^yaxunit.*\.json$/i.test(name)) {
		return 'yaxunit';
	}
	if (/syntax-check.*\.txt$/i.test(name)) {
		return 'syntax';
	}
	return undefined;
}

/**
 * Оставляет узнаваемые файлы и сортирует их по пути.
 *
 * @param relPaths - Пути от корня проекта
 * @returns Найденные служебные файлы
 */
export function discoverServiceFiles(relPaths: readonly string[]): DiscoveredServiceFile[] {
	const found: DiscoveredServiceFile[] = [];
	for (const relPath of relPaths) {
		const kind = classifyServiceFile(relPath);
		if (kind) {
			found.push({ kind, relPath: relPath.replace(/\\/g, '/') });
		}
	}
	return found.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

/** Обходит проект и возвращает узнаваемые служебные файлы. */
export async function scanServiceFiles(root: string): Promise<DiscoveredServiceFile[]> {
	const found: string[] = [];
	await walk(root, '', found);
	return discoverServiceFiles(found);
}

async function walk(dir: string, prefix: string, found: string[]): Promise<void> {
	let entries: Dirent[];
	try {
		entries = await fs.readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (SKIP_DIRS.has(entry.name)) {
			continue;
		}
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			await walk(path.join(dir, entry.name), rel, found);
		} else if (entry.isFile()) {
			found.push(rel);
		}
	}
}

/** Личный файл окружения: действует всегда и не коммитится. */
export const LOCAL_DOTENV_FILE = '.env.local';

/**
 * Строки группы «Окружение».
 *
 * `.env` есть всегда, даже пока файла нет. `.env.local` показывается, только если уже лежит. Личная половина
 * именованного окружения (`.env.<имя>.local`) в список не входит: она
 * применяется вместе с ним.
 *
 * @param discovered - Найденные файлы проекта
 * @returns Строки группы
 */
export function environmentFileRows(discovered: readonly DiscoveredServiceFile[]): ServiceFileRow[] {
	const rows = rowsOf('environment', discovered).filter((row) => {
		const name = row.relPath.split('/').pop() ?? '';
		return name === LOCAL_DOTENV_FILE || !name.endsWith('.local');
	});
	for (const relPath of [BASE_DOTENV_FILE]) {
		if (!rows.some((row) => row.relPath === relPath)) {
			rows.unshift({ kind: 'environment', relPath, exists: false });
		}
	}
	return rows;
}

/**
 * Строки одной группы: места для новых файлов и всё, что уже нашлось.
 *
 * @param kind - Вид группы
 * @param discovered - Найденные файлы проекта
 * @returns Строки в порядке показа
 */
export function rowsOf(kind: ServiceFileKind, discovered: readonly DiscoveredServiceFile[]): ServiceFileRow[] {
	const existing = discovered.filter((file) => file.kind === kind).map((file) => file.relPath).sort((a, b) => a.localeCompare(b, 'ru'));
	const known = new Set(existing);
	const defaults = kind === 'edtProject' && existing.length > 0
		? []
		: defaultPaths(kind).filter((relPath) => !known.has(relPath));
	return [
		...existing.map((relPath) => ({ kind, relPath, exists: true })),
		...defaults.map((relPath) => ({ kind, relPath, exists: false })),
	];
}

/**
 * Путь нового варианта: идентификатор в середине имени.
 *
 * @param kind - Вид файла сборки
 * @param id - Идентификатор
 * @returns Путь `tools/<имя>.<id>.json` или undefined, если у вида нет вариантов
 */
export function variantPath(kind: ServiceFileKind, id: string): string | undefined {
	const stem = VARIANT_STEMS[kind];
	if (!stem || !/^[A-Za-z0-9_.-]+$/.test(id)) {
		return undefined;
	}
	return `tools/${stem}.${id}.json`;
}

/**
 * Путь лежит не там, куда панель кладёт новый файл этого вида.
 *
 * @param kind - Вид файла
 * @param relPath - Путь от корня
 * @returns true, если в подписи нужен сам путь
 */
export function pathIsNotable(kind: ServiceFileKind, relPath: string): boolean {
	if (kind === 'environment' || kind === 'gitignore' || kind === 'gitattributes' || kind === 'defaultVrd') {
		return relPath.includes('/');
	}
	if (kind === 'infobaseLinks' || kind === 'hooks' || kind === 'pipelines') {
		return !relPath.startsWith(`${PROJECT_STATE_DIR}/`);
	}
	if (kind === 'vscodeLaunch') {
		return relPath !== '.vscode/launch.json';
	}
	if (kind === 'edtProject') {
		return relPath !== 'DT-INF/PROJECT.PMF' && relPath !== '.project';
	}
	return !relPath.startsWith('tools/');
}

function defaultPaths(kind: ServiceFileKind): readonly string[] {
	switch (kind) {
		case 'vanessa':
			return ['tools/VAParams.json', 'tools/VAParams.init.json'];
		case 'yaxunit':
			return ['tools/yaxunit.json'];
		case 'syntax':
			return ['tools/syntax-check-excludes.txt'];
		case 'infobaseLinks':
		case 'vscodeLaunch':
		case 'edtProject':
		case 'defaultVrd':
		case 'gitignore':
		case 'gitattributes':
		case 'hooks':
		case 'pipelines':
			return SINGLE_FILES.filter((file) => file.kind === kind).map((file) => file.relPath);
		case 'environment':
			return [];
		default: {
			const neverKind: never = kind;
			return neverKind;
		}
	}
}

/** Постоянные строки. Свой файл идёт после них и место постоянной строки не занимает. */
const FILE_ORDER = [
	'.env',
	'.env.local',
	'infobase-links.json',
	'launch.json',
	'PROJECT.PMF',
	'.project',
	'default.vrd',
	'.gitignore',
	'.gitattributes',
	'VAParams.json',
	'VAParams.init.json',
	'yaxunit.json',
	'syntax-check-excludes.txt',
	'syntax-check-exception-file.txt',
	'hooks.json',
	'pipelines.json',
];

/**
 * Строки в постоянном порядке: знакомое имя, затем путь.
 *
 * Наличие файла на место не влияет.
 *
 * @param rows - Строки группы
 * @returns Те же строки в порядке показа
 */
export function sortServiceRows(rows: readonly ServiceFileRow[]): ServiceFileRow[] {
	return [...rows].sort((left, right) => {
		const order = fileOrder(left.relPath) - fileOrder(right.relPath);
		return order !== 0 ? order : left.relPath.localeCompare(right.relPath, 'ru');
	});
}

function fileOrder(relPath: string): number {
	const name = relPath.split('/').pop() ?? relPath;
	const index = FILE_ORDER.indexOf(name);
	return index === -1 ? FILE_ORDER.length : index;
}

function isEnvironmentName(name: string): boolean {
	if (name === '.env' || name === '.env.local') {
		return true;
	}
	if (!name.startsWith('.env.')) {
		return false;
	}
	const rest = name.slice('.env.'.length);
	const id = rest.endsWith('.local') ? rest.slice(0, -'.local'.length) : rest;
	return id.length > 0 && !DOTENV_TEMPLATES.has(id.toLowerCase()) && /^[A-Za-z0-9_.-]+$/.test(id);
}
