/**
 * Конфигурация окружений и переменных запуска (0 импортов `vscode`):
 * - парсинг `.env` (UTF-8 BOM, многострочные кавычки, `${VAR}` / `${VAR:-fallback}`);
 * - обнаружение и подписи окружений (`.env`, `.env.<id>`, `.local`);
 * - слияние конфигураций `launch.json`;
 * - подстановка `${gitBranch}` и чтение `.git/HEAD` (обычный `.git`, worktree, подпроект).
 *
 * @module runtime/envConfigStore
 */

import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

// ---------------------------------------------------------------------------
// .env parser
// ---------------------------------------------------------------------------

const KEY_RE = /^[\p{L}\p{N}_.-]+$/u;
const REFERENCE_RE = /(\\?)\$\{([\p{L}\p{N}_.-]+)(?::-([^}]*))?\}/gu;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"' };

function closingQuote(body: string, quote: string): number {
	if (quote !== '"') {
		return body.indexOf(quote);
	}
	for (let index = 0; index < body.length; index++) {
		if (body[index] === '\\') {
			index++;
		} else if (body[index] === '"') {
			return index;
		}
	}
	return -1;
}

function expandEnvRefs(value: string, resolve: (name: string) => string | undefined): string {
	return value.replace(REFERENCE_RE, (whole: string, escaped: string, name: string, fallback: string | undefined) => {
		if (escaped) {
			return whole.slice(1);
		}
		const found = resolve(name);
		if (fallback !== undefined) {
			return found === undefined || found === '' ? fallback : found;
		}
		return found ?? '';
	});
}

/**
 * Разбирает текст файла `.env` с поддержкой BOM, многострочных кавычек и `${VAR:-fallback}`.
 */
export function parseDotEnv(
	text: string,
	lookup: (name: string) => string | undefined = () => undefined
): Map<string, string> {
	const result = new Map<string, string>();
	const resolve = (name: string): string | undefined => result.get(name) ?? lookup(name);
	const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
	for (let index = 0; index < lines.length; index++) {
		const line = lines[index].replace(/^\s*export\s+/, '');
		const trimmed = line.trim();
		if (trimmed === '' || trimmed.startsWith('#')) {
			continue;
		}
		const equals = line.indexOf('=');
		const key = equals < 0 ? '' : line.slice(0, equals).trim();
		if (!KEY_RE.test(key)) {
			continue;
		}
		const rest = line.slice(equals + 1).replace(/^[ \t]+/, '');
		const quote = rest[0];
		if (quote === '"' || quote === "'" || quote === '`') {
			let body = rest.slice(1);
			let close = closingQuote(body, quote);
			while (close < 0 && index + 1 < lines.length) {
				index++;
				body += `\n${lines[index]}`;
				close = closingQuote(body, quote);
			}
			const raw = close < 0 ? body : body.slice(0, close);
			result.set(
				key,
				quote === '"' ? expandEnvRefs(raw.replace(/\\([nrt\\"])/g, (_, char: string) => ESCAPES[char]), resolve) : raw
			);
			continue;
		}
		const comment = rest.search(/\s#/);
		result.set(key, expandEnvRefs((comment < 0 ? rest : rest.slice(0, comment)).trim(), resolve));
	}
	return result;
}

// ---------------------------------------------------------------------------
// .env environments
// ---------------------------------------------------------------------------

/** Общий файл окружения: действует при любом выбранном окружении. */
export const BASE_DOTENV_FILE = '.env';

const LOCAL_SUFFIX = '.local';
const TEMPLATES = new Set(['example', 'sample', 'template', 'dist']);
const NAMED_FILE_RE = /^\.env\.([A-Za-z0-9_.-]+)$/;

/** Подпись окружения без выбранного: действуют общие `.env` и `.env.local`. */
export const DEFAULT_ENVIRONMENT_LABEL = 'По умолчанию';

/** Подпись окружения без выбранного и без общих файлов. */
export const NO_ENVIRONMENT_FILE_LABEL = 'Нет файла окружения';

/** Окружение проекта. */
export interface Environment {
	id: string;
	files: string[];
}

/** Имя окружения для файла вида `.env.<id>` или `.env.<id>.local`. */
export function parseEnvironmentFileName(fileName: string): string | undefined {
	const match = NAMED_FILE_RE.exec(fileName.trim());
	if (!match || match[1] === LOCAL_SUFFIX.slice(1)) {
		return undefined;
	}
	const id = match[1].endsWith(LOCAL_SUFFIX) ? match[1].slice(0, -LOCAL_SUFFIX.length) : match[1];
	return id === '' || TEMPLATES.has(id.toLowerCase()) ? undefined : id;
}

/** Годится ли строка как идентификатор окружения. */
export function isEnvironmentId(id: string): boolean {
	return parseEnvironmentFileName(`${BASE_DOTENV_FILE}.${id}`) === id;
}

/** Свои файлы окружения от слабого к сильному (`[.env.<id>, .env.<id>.local]`). */
export function ownEnvironmentFiles(id?: string): string[] {
	const name = id === undefined ? BASE_DOTENV_FILE : `${BASE_DOTENV_FILE}.${id}`;
	return [name, `${name}${LOCAL_SUFFIX}`];
}

/** Действующие файлы при выбранном окружении от слабого к сильному. */
export function environmentFiles(id?: string): string[] {
	return id === undefined ? ownEnvironmentFiles() : [...ownEnvironmentFiles(), ...ownEnvironmentFiles(id)];
}

/** Окружения проекта по именам файлов его корня, отсортированные по алфавиту. */
export function buildEnvironments(fileNames: readonly string[]): Environment[] {
	const present = new Set(fileNames);
	const ids = new Set<string>();
	for (const name of fileNames) {
		const id = parseEnvironmentFileName(name);
		if (id !== undefined) {
			ids.add(id);
		}
	}
	return [...ids]
		.sort((a, b) => a.localeCompare(b))
		.map((id) => ({ id, files: ownEnvironmentFiles(id).filter((file) => present.has(file)) }));
}

/** Текст нового файла окружения с закомментированными переменными. */
export function newEnvironmentText(variables: readonly string[]): string {
	if (variables.length === 0) {
		return '# ИМЯ=значение\n';
	}
	return ['# Переменные, которые читает код проекта', ...variables.map((name) => `# ${name}=`), ''].join('\n');
}

/** Человекочитаемая подпись выбранного окружения. */
export function environmentLabel(id: string | undefined, files: readonly string[]): string {
	if (id !== undefined) {
		return id;
	}
	return files.length > 0 ? DEFAULT_ENVIRONMENT_LABEL : NO_ENVIRONMENT_FILE_LABEL;
}

// ---------------------------------------------------------------------------
// Launch variables & Git HEAD
// ---------------------------------------------------------------------------

/** Переменная имени ветки git в значениях профиля запуска. */
export const GIT_BRANCH_VARIABLE = '${gitBranch}';

const GIT_BRANCH_VARIABLE_RE = /\$\{gitBranch\}/g;
const DETACHED_SHA_LENGTH = 8;
const BRANCH_DIR_NAME_LIMIT = 64;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export function containsGitBranchVariable(value: string): boolean {
	return value.includes(GIT_BRANCH_VARIABLE);
}

/** Нормализует имя ветки git в безопасное имя каталога. */
export function normalizeBranchDirName(raw: string): string {
	let name = raw.trim().replace(/[^\p{L}\p{N}._-]+/gu, '-');
	name = name.replace(/-{2,}/g, '-');
	name = name.replace(/^[-.]+|[-.]+$/g, '');
	if (name.length > BRANCH_DIR_NAME_LIMIT) {
		name = name.slice(0, BRANCH_DIR_NAME_LIMIT).replace(/[-.]+$/g, '');
	}
	if (!name) {
		return 'branch';
	}
	if (WINDOWS_RESERVED_RE.test(name)) {
		return `git-${name}`;
	}
	return name;
}

/** Состояние HEAD репозитория. */
export interface GitHeadState {
	branch?: string;
	sha?: string;
}

/** Разбирает содержимое `.git/HEAD`. */
export function parseGitHead(content: string): GitHeadState | undefined {
	const trimmed = content.trim();
	if (trimmed.startsWith('ref:')) {
		const ref = trimmed.slice(4).trim();
		const branch = ref.replace(/^refs\/heads\//, '');
		return branch ? { branch } : undefined;
	}
	if (/^[0-9a-f]{40,64}$/i.test(trimmed)) {
		return { sha: trimmed.toLowerCase() };
	}
	return undefined;
}

/** Имя каталога для состояния HEAD. */
export function branchDirNameFromHead(head: GitHeadState | undefined): string | undefined {
	if (head?.branch) {
		return normalizeBranchDirName(head.branch);
	}
	if (head?.sha) {
		return head.sha.slice(0, DETACHED_SHA_LENGTH);
	}
	return undefined;
}

/** Подставляет имя ветки во все вхождения `${gitBranch}`. */
export function substituteGitBranch(value: string, branchDirName: string): string {
	return value.replace(GIT_BRANCH_VARIABLE_RE, branchDirName);
}

// ---------------------------------------------------------------------------
// Launch configurations merge
// ---------------------------------------------------------------------------

export interface LaunchConfigurationEntry {
	name?: string;
}

/** Складывает конфигурации рабочей области и папки (одноимённая из папки побеждает). */
export function mergeLaunchConfigurations<T extends LaunchConfigurationEntry>(
	workspace: readonly T[] | undefined,
	folder: readonly T[] | undefined
): T[] {
	const merged: T[] = [];
	const indexByName = new Map<string, number>();
	const add = (configs: readonly T[] | undefined): void => {
		if (!Array.isArray(configs)) {
			return;
		}
		for (const config of configs) {
			if (config === null || typeof config !== 'object') {
				continue;
			}
			const name = config.name;
			if (typeof name !== 'string' || name === '') {
				merged.push(config);
				continue;
			}
			const existing = indexByName.get(name);
			if (existing === undefined) {
				indexByName.set(name, merged.length);
				merged.push(config);
				continue;
			}
			merged[existing] = config;
		}
	};
	add(workspace);
	add(folder);
	return merged;
}

/** Читает конфигурации из `inspect('configurations')`. */
export function readLaunchConfigurations<T extends LaunchConfigurationEntry>(
	inspected: { workspaceValue?: T[]; workspaceFolderValue?: T[] } | undefined
): T[] {
	return mergeLaunchConfigurations(inspected?.workspaceValue, inspected?.workspaceFolderValue);
}

// ---------------------------------------------------------------------------
// Git directory & HEAD resolution (sync compat + async)
// ---------------------------------------------------------------------------

type GitProbe = { kind: 'absent' } | { kind: 'broken' } | { kind: 'dir'; path: string };

function probeGitSync(root: string): GitProbe {
	const dotGit = path.join(root, '.git');
	let stats: fsSync.Stats;
	try {
		stats = fsSync.statSync(dotGit);
	} catch {
		return { kind: 'absent' };
	}
	if (stats.isDirectory()) {
		return { kind: 'dir', path: dotGit };
	}
	try {
		const content = fsSync.readFileSync(dotGit, 'utf8');
		const match = /^gitdir:\s*(.+)\s*$/m.exec(content);
		if (match) {
			const gitDir = match[1].trim();
			return { kind: 'dir', path: path.isAbsolute(gitDir) ? gitDir : path.join(root, gitDir) };
		}
	} catch {
		// нечитаемый .git не перешагиваем
	}
	return { kind: 'broken' };
}

async function probeGitAsync(root: string): Promise<GitProbe> {
	const dotGit = path.join(root, '.git');
	let stats: fsSync.Stats;
	try {
		stats = await fsp.stat(dotGit);
	} catch {
		return { kind: 'absent' };
	}
	if (stats.isDirectory()) {
		return { kind: 'dir', path: dotGit };
	}
	try {
		const content = await fsp.readFile(dotGit, 'utf8');
		const match = /^gitdir:\s*(.+)\s*$/m.exec(content);
		if (match) {
			const gitDir = match[1].trim();
			return { kind: 'dir', path: path.isAbsolute(gitDir) ? gitDir : path.join(root, gitDir) };
		}
	} catch {
		// нечитаемый .git не перешагиваем
	}
	return { kind: 'broken' };
}

/** Синхронно находит каталог `.git` (или `gitdir:` для worktree/подмодуля). */
export function resolveGitDirectory(start: string): string | undefined {
	let current = path.resolve(start);
	for (;;) {
		const probe = probeGitSync(current);
		if (probe.kind === 'dir') {
			return probe.path;
		}
		if (probe.kind === 'broken') {
			return undefined;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}

/** Асинхронно находит каталог `.git` (0 `sync_fs`). */
export async function resolveGitDirectoryAsync(start: string): Promise<string | undefined> {
	let current = path.resolve(start);
	for (;;) {
		const probe = await probeGitAsync(current);
		if (probe.kind === 'dir') {
			return probe.path;
		}
		if (probe.kind === 'broken') {
			return undefined;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}

/** Синхронно возвращает путь к `.git/HEAD`. */
export function gitHeadFile(start: string): string | undefined {
	const gitDir = resolveGitDirectory(start);
	return gitDir === undefined ? undefined : path.join(gitDir, 'HEAD');
}

/** Асинхронно возвращает путь к `.git/HEAD` (0 `sync_fs`). */
export async function gitHeadFileAsync(start: string): Promise<string | undefined> {
	const gitDir = await resolveGitDirectoryAsync(start);
	return gitDir === undefined ? undefined : path.join(gitDir, 'HEAD');
}

/** Синхронно читает нормализованное имя ветки (или 8 символов SHA) из `.git/HEAD`. */
export function readGitBranchDirName(root: string): string | undefined {
	const headFile = gitHeadFile(root);
	if (!headFile) {
		return undefined;
	}
	try {
		const head = fsSync.readFileSync(headFile, 'utf8');
		return branchDirNameFromHead(parseGitHead(head));
	} catch {
		return undefined;
	}
}

/** Асинхронно читает нормализованное имя ветки (или 8 символов SHA) из `.git/HEAD` (0 `sync_fs`). */
export async function readGitBranchDirNameAsync(root: string): Promise<string | undefined> {
	const headFile = await gitHeadFileAsync(root);
	if (!headFile) {
		return undefined;
	}
	try {
		const head = await fsp.readFile(headFile, 'utf8');
		return branchDirNameFromHead(parseGitHead(head));
	} catch {
		return undefined;
	}
}
