/**
 * Единый загрузчик внешних компонентов из GitHub Releases (onec-debug-adapter, Vanessa, Allure, YAxUnit и др.).
 * Кэширует артефакт в globalStorage, отслеживает выход новых релизов и качает свежий.
 * @module githubReleaseLoader
 */

import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import * as fssync from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import * as vscode from 'vscode';
import { ComponentBusyError, processAlive, removeUnlessBusy } from './cacheDir';
import { extractZip } from './zipExtract';
import { logger } from './logger';
import { githubSessionSettled, githubTokenFromSession, githubTokenFromStore } from './githubToken';
import {
	isSharedComponentsBaseDir,
	listComponentSearchDirs,
	resolveSharedComponentsDir,
} from './sharedStorageCore';
import {
	type ComponentId,
	gitlabHeaders,
	gitlabReleasesUrl,
	parseGitlabRelease,
	pickLatestGitlabRelease,
	resolveComponentSourceConfig,
	resolveGitlabProjectPath,
} from './componentSource';

const log = logger.scope('releases');

const execFileAsync = promisify(execFile);
const NO_INDENTATION = 0;
/** Не опрашивать GitHub чаще, чем раз в это время (8 минут). */
const UPDATE_CHECK_THROTTLE_MS = 8 * 60 * 1000;
/** Префикс каталога загрузки в кэше компонента; за ним номер процесса, который качает. */
const DOWNLOAD_PREFIX = '_dl-';
/** Каталоги версий, которые этот процесс сейчас заполняет. */
const installing = new Set<string>();
/** Кэши компонентов, которые этот процесс уже убирал. */
const tidied = new Set<string>();
/** Сколько ждать ответа GitHub API: дольше ждать нечего, дальше работаем на кэше. */
const API_TIMEOUT_MS = 15 * 1000;
/** Подсказка на машине, которой источник компонентов недоступен. */
export const OFFLINE_HINT =
	'Компонент не загружен, а источник релизов недоступен. Скачайте его на машине с доступом и укажите путь настройкой в разделе «Внешние компоненты».';

export interface GithubAsset {
	name: string;
	browser_download_url: string;
}

export interface GithubRelease {
	tag_name: string;
	prerelease: boolean;
	assets: GithubAsset[];
}

/** Описание компонента, загружаемого из релизов (GitLab / GitHub). */
export interface ReleaseComponentSpec {
	/** Идентификатор компонента для маршрутизации в GitLab. */
	id?: ComponentId;
	/** Путь проекта в GitLab (например `ai/agy/onec-debug-adapter`). */
	gitlabProject?: string;
	/** Репозиторий в форме `owner/repo` (используется в режиме GitHub). */
	repoSlug: string;
	/** Подкаталог кэша в globalStorage (например `onec-debug-adapter`, `allure`). */
	cacheSubdir: string;
	/** Имя файла-штампа с информацией о загрузке. */
	stampName: string;
	/** Регэксп имени нужного asset'а релиза; массив задаёт приоритет: берётся первый совпавший. */
	assetRegex: RegExp | RegExp[];
	/** Человекочитаемое имя для статус-бара/логов. */
	label: string;
	/** Распаковать архив (true) или сохранить файл как есть (false). */
	extract: boolean;
	/**
	 * Дополнительная проверка распакованного кэша. Нужна, когда в штампе ещё нет имени asset'а
	 * (старый кэш): например, в каталоге лежат нативные библиотеки чужой ОС.
	 */
	isCacheValid?: (assetPath: string) => boolean;
	/** Освобождает файлы кэша перед заменой и удалением: на Windows живой процесс держит их открытыми. */
	beforeReplace?: () => Promise<void>;
	/** Фиксированный тег релиза (если задан, скачивается именно он вместо releases/latest). */
	pinnedTag?: string;
}

/** Результат загрузки: путь к файлу (extract=false) или к каталогу распаковки (extract=true). */
export interface EnsuredComponent {
	tag: string;
	assetPath: string;
}

interface StampInfo {
	tag?: string;
	assetPath?: string;
	/** Имя скачанного asset'а релиза — чтобы не оставлять в кэше сборку чужой платформы. */
	assetName?: string;
	/** Время последней проверки обновления (ms) — троттлинг фоновых опросов GitHub. */
	lastCheckMs?: number;
	/** Легаси-поле штампа совместимости прежнего кэша. */
	jarPath?: string;
}

/**
 * Строго ли тег {@code candidate} новее {@code current} (теги стабильных релизов вида `v1.2.3`/`1.2.3`).
 * Сравнение посегментно по числам; нечисловые теги — по строковому неравенству (консервативно).
 */
/**
 * Как часто спрашиваем GitHub о новой версии компонента: между проверками отдаём кэш.
 * Столько же ждёт vsc-language-1c-bsl, на который мы ориентируемся.
 */
const UPDATE_CHECK_TTL_MS = 8 * 60 * 1000;

/**
 * Пора ли спрашивать GitHub о новой версии.
 *
 * @param lastCheckMs время последней проверки из штампа; пусто — не проверяли ни разу
 */
export function updateCheckDue(lastCheckMs: number | undefined, nowMs: number = Date.now()): boolean {
	if (!lastCheckMs) {
		return true;
	}
	return nowMs - lastCheckMs >= UPDATE_CHECK_TTL_MS;
}

export function isNewerTag(candidate: string, current: string): boolean {
	const parts = (t: string): number[] =>
		t
			.replace(/^[vV]/, '')
			.split(/[.\-+]/)
			.map((s) => Number.parseInt(s, 10))
			.filter((n) => !Number.isNaN(n));
	const a = parts(candidate);
	const b = parts(current);
	if (a.length === 0 && b.length === 0) {
		return candidate !== current;
	}
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const x = a[i] ?? 0;
		const y = b[i] ?? 0;
		if (x !== y) {
			return x > y;
		}
	}
	return false;
}

export function githubHeaders(token: string): Record<string, string> {
	const h: Record<string, string> = {
		Accept: 'application/vnd.github+json',
		'X-GitHub-Api-Version': '2022-11-28',
		'User-Agent': '1c-agy-tools',
	};
	if (token) {
		h.Authorization = `Bearer ${token}`;
	}
	return h;
}

let lastIdeGlobalStorageDir: string | undefined;

function isRealIdeContext(context: vscode.ExtensionContext): boolean {
	return (
		context.extensionMode === vscode.ExtensionMode.Production ||
		context.extensionMode === vscode.ExtensionMode.Development
	);
}

/**
 * Базовый каталог установки внешних компонентов (общий для всех IDE: ~/.1c-agy-tools/components).
 * В тестовом режиме (ExtensionMode.Test) изолирован в context.globalStorageUri.fsPath.
 */
export function installBaseDir(context: vscode.ExtensionContext): string {
	if (!isRealIdeContext(context)) {
		return context.globalStorageUri.fsPath;
	}
	lastIdeGlobalStorageDir = context.globalStorageUri.fsPath;
	return resolveSharedComponentsDir();
}

/**
 * Список каталогов поиска уже установленного компонента (общий кэш -> текущая IDE -> соседние IDE).
 */
export function componentReadDirs(baseDir: string): string[] {
	return listComponentSearchDirs(baseDir, { currentGlobalStorageDir: lastIdeGlobalStorageDir });
}

/**
 * Единый источник GitHub-токена для всех загружаемых компонентов: сначала
 * сохранённый командой «Указать токен GitHub», затем переменная окружения
 * {@code AGY_GITHUB_TOKEN}, затем сессия редактора; иначе {@code ''} (анонимный доступ).
 * Пустые/пробельные значения пропускаются.
 * Токен нужен лишь против лимита GitHub (60→5000 запросов/час) и для приватных репозиториев.
 */
export function resolveGithubToken(): string {
	const candidates = [
		githubTokenFromStore(),
		process.env.AGY_GITHUB_TOKEN,
		githubTokenFromSession(),
	];
	for (const candidate of candidates) {
		const token = candidate?.trim();
		if (token) {
			return token;
		}
	}
	return '';
}

/**
 * Токен запроса к GitHub: без токена из хранилища и окружения сначала дожидается
 * сессии редактора, которая читается в фоне с активации.
 *
 * @param token - Токен, известный вызывающему
 * @returns Токен или пустая строка для анонимного запроса
 */
async function requestToken(token: string): Promise<string> {
	if (token !== '') {
		return token;
	}
	await githubSessionSettled();
	return resolveGithubToken();
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
	const parts = slug.split('/').filter(Boolean);
	if (parts.length !== 2) {
		throw new Error(`Ожидается owner/repo, получено: ${slug}`);
	}
	return { owner: parts[0], repo: parts[1] };
}

function rethrowNetworkError(url: string, err: unknown): never {
	const msg = err instanceof Error ? err.message : String(err);
	throw new Error(`Сеть: запрос не выполнен (${url}): ${msg}. Проверьте сеть и прокси.`);
}

export async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
	let res: Response;
	try {
		// За закрытым наружу шлюзом запрос не отвергается, а молчит: без срока ожидания
		// проверка обновления держала бы команду, которой хватило бы кэша
		res = await fetch(url, { headers, signal: AbortSignal.timeout(API_TIMEOUT_MS) });
	} catch (e) {
		rethrowNetworkError(url, e);
	}
	if (!res.ok) {
		const t = await res.text();
		throw new Error(`GitHub API ${res.status}: ${t.slice(0, 500)}`);
	}
	return res.json() as Promise<unknown>;
}

export async function fetchLatestStableRelease(
	owner: string,
	repo: string,
	headers: Record<string, string>
): Promise<GithubRelease> {
	return (await fetchJson(
		`https://api.github.com/repos/${owner}/${repo}/releases/latest`,
		headers
	)) as GithubRelease;
}

export async function fetchReleaseByTag(
	owner: string,
	repo: string,
	tag: string,
	headers: Record<string, string>
): Promise<GithubRelease> {
	return (await fetchJson(
		`https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`,
		headers
	)) as GithubRelease;
}

export async function fetchGitlabLatestRelease(
	baseUrl: string,
	projectPath: string,
	headers: Record<string, string>
): Promise<GithubRelease> {
	const data = await fetchJson(gitlabReleasesUrl(baseUrl, projectPath), headers);
	return pickLatestGitlabRelease(data);
}

export async function fetchGitlabReleaseByTag(
	baseUrl: string,
	projectPath: string,
	tag: string,
	headers: Record<string, string>
): Promise<GithubRelease> {
	const data = await fetchJson(gitlabReleasesUrl(baseUrl, projectPath, tag), headers);
	const parsed = parseGitlabRelease(data);
	if (!parsed) {
		throw new Error(`В GitLab (${projectPath}) не найден релиз с тегом ${tag}.`);
	}
	return parsed;
}

export async function streamDownload(url: string, dest: string, headers: Record<string, string>): Promise<void> {
	await fs.mkdir(path.dirname(dest), { recursive: true });
	let res: Response;
	try {
		res = await fetch(url, { headers, redirect: 'follow' });
	} catch (e) {
		rethrowNetworkError(url, e);
	}
	if (!res.ok || !res.body) {
		throw new Error(`Скачивание ${url}: HTTP ${res.status}`);
	}
	const nodeReadable = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
	await pipeline(nodeReadable, createWriteStream(dest));
}

export async function extractArchive(archivePath: string, outDir: string): Promise<void> {
	await fs.mkdir(outDir, { recursive: true });
	const lower = archivePath.toLowerCase();
	if (lower.endsWith('.zip')) {
		await extractZip(archivePath, outDir);
		return;
	}
	if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
		try {
			await execFileAsync('tar', ['-xzf', archivePath, '-C', outDir], { windowsHide: true });
		} catch (e) {
			throw new Error(`Не удалось распаковать архив (tar): ${e instanceof Error ? e.message : String(e)}`);
		}
		return;
	}
	throw new Error(`Неподдерживаемый архив: ${archivePath}`);
}

export function showStatus(message: string): vscode.Disposable {
	return vscode.window.setStatusBarMessage(`$(sync~spin) ${message}`);
}

/** Артефакт релиза по первому подошедшему регэкспу спецификации; undefined — совпадений нет. */
export function findAsset(assets: GithubAsset[] | undefined, assetRegex: RegExp | RegExp[]): GithubAsset | undefined {
	const patterns = Array.isArray(assetRegex) ? assetRegex : [assetRegex];
	for (const pattern of patterns) {
		const asset = assets?.find((a) => pattern.test(a.name));
		if (asset) {
			return asset;
		}
	}
	return undefined;
}

/**
 * Имя asset'а из штампа подходит под текущие регэксп спецификации.
 * Пустое имя — штамп старого формата, пригодность кэша проверяет {@link ReleaseComponentSpec.isCacheValid}.
 */
export function stampAssetMatchesSpec(assetName: string | undefined, assetRegex: RegExp | RegExp[]): boolean {
	if (!assetName) {
		return true;
	}
	return findAsset([{ name: assetName, browser_download_url: '' }], assetRegex) !== undefined;
}

function pickAsset(rel: GithubRelease, spec: ReleaseComponentSpec): GithubAsset {
	const asset = findAsset(rel.assets, spec.assetRegex);
	if (!asset) {
		throw new Error(
			`В релизе ${rel.tag_name} (${spec.repoSlug}) нет артефакта ${spec.assetRegex}. Опубликуйте релиз с нужным asset'ом.`
		);
	}
	return asset;
}

function stampPathOf(baseDir: string, spec: ReleaseComponentSpec): string {
	return path.join(baseDir, spec.cacheSubdir, spec.stampName);
}

async function readStamp(baseDir: string, spec: ReleaseComponentSpec): Promise<StampInfo | undefined> {
	try {
		const raw = await fs.readFile(stampPathOf(baseDir, spec), 'utf8');
		return JSON.parse(raw) as StampInfo;
	} catch {
		return undefined;
	}
}

async function writeStamp(baseDir: string, spec: ReleaseComponentSpec, info: StampInfo): Promise<void> {
	const stampPath = stampPathOf(baseDir, spec);
	await fs.mkdir(path.dirname(stampPath), { recursive: true });
	await fs.writeFile(stampPath, JSON.stringify(info, undefined, NO_INDENTATION), 'utf8');
}

/** Каталог кэша под один тег компонента. */
function tagDirOf(baseDir: string, spec: ReleaseComponentSpec, tag: string): string {
	return path.join(baseDir, spec.cacheSubdir, tag.replace(/[^\w.-]+/g, '_'));
}

/**
 * Каталог версии, в котором лежит артефакт из штампа.
 *
 * @param root каталог кэша компонента
 * @param stamp штамп
 */
function versionDirOf(root: string, stamp: StampInfo | undefined): string | undefined {
	const assetPath = stamp?.assetPath ?? stamp?.jarPath;
	if (!assetPath) {
		return undefined;
	}
	const relative = path.relative(root, assetPath);
	if (relative === '' || path.isAbsolute(relative) || relative.startsWith('..')) {
		return undefined;
	}
	return path.join(root, relative.split(path.sep)[0]);
}

/** Каталог загрузки живого процесса. */
function downloadInProgress(entry: string): boolean {
	const owner = new RegExp(`^${DOWNLOAD_PREFIX}(\\d+)-`).exec(entry);
	return owner !== null && processAlive(Number(owner[1]));
}

/**
 * Раз за сеанс убирает в фоне прежние версии и загрузки завершившихся окон.
 *
 * @param baseDir каталог globalStorage расширения
 * @param spec описание компонента
 */
function tidyReleaseCache(baseDir: string, spec: ReleaseComponentSpec): void {
	if (!tidied.has(path.join(baseDir, spec.cacheSubdir))) {
		void dropOtherVersions(baseDir, spec, undefined).catch(() => undefined);
	}
}

/**
 * Убирает каталоги прежних версий компонента, оставляя текущую. Занятые остаются до следующей уборки.
 *
 * @param baseDir каталог globalStorage расширения
 * @param spec описание компонента
 * @param keepDir каталог версии, которая осталась в работе
 */
async function dropOtherVersions(baseDir: string, spec: ReleaseComponentSpec, keepDir: string | undefined): Promise<void> {
	const root = path.join(baseDir, spec.cacheSubdir);
	tidied.add(root);
	let entries: string[];
	try {
		entries = await fs.readdir(root);
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = path.join(root, entry);
		if (full === keepDir || entry === spec.stampName || installing.has(full) || downloadInProgress(entry)) {
			continue;
		}
		// Штамп перечитывается: другое окно могло переключить его на свою версию
		if (full === versionDirOf(root, await readStamp(baseDir, spec))) {
			continue;
		}
		if (!(await removeUnlessBusy(full).catch(() => false))) {
			log.debug(`${spec.label}: каталог оставлен: ${full}`);
		}
	}
}

/**
 * Кладёт скачанный артефакт в кэш компонента: распаковывает или копирует и пишет штамп.
 *
 * Отделена от загрузки, чтобы прежняя версия оставалась рабочей, пока новая не получена целиком.
 *
 * @param baseDir каталог globalStorage расширения
 * @param spec описание компонента
 * @param install тег релиза, имя артефакта и путь к скачанному файлу
 * @returns тег и путь артефакта в кэше
 */
export async function installReleaseAsset(
	baseDir: string,
	spec: ReleaseComponentSpec,
	install: { tag: string; assetName: string; sourceFile: string }
): Promise<EnsuredComponent> {
	// Ту же версию могло поставить другое окно, пока шла загрузка
	const stamp = await readStamp(baseDir, spec);
	if (
		stamp?.tag === install.tag &&
		stamp.assetName === install.assetName &&
		stamp.assetPath !== undefined &&
		fssync.existsSync(stamp.assetPath)
	) {
		return { tag: stamp.tag, assetPath: stamp.assetPath };
	}
	await spec.beforeReplace?.();
	let destDir = tagDirOf(baseDir, spec, install.tag);
	// Ту же версию может держать запущенный процесс: она остаётся ему, новая ложится рядом
	if (!(await removeUnlessBusy(destDir))) {
		destDir = await fs.mkdtemp(`${destDir}-`);
	}
	installing.add(destDir);
	try {
		await fs.mkdir(destDir, { recursive: true });
		let assetPath: string;
		try {
			if (spec.extract) {
				await extractArchive(install.sourceFile, destDir);
				assetPath = destDir;
			} else {
				assetPath = path.join(destDir, install.assetName);
				await fs.copyFile(install.sourceFile, assetPath);
			}
		} catch (error) {
			await fs.rm(destDir, { recursive: true, force: true }).catch(() => undefined);
			throw error;
		}

		await writeStamp(baseDir, spec, {
			tag: install.tag,
			assetPath,
			assetName: install.assetName,
			lastCheckMs: Date.now(),
		});
		await dropOtherVersions(baseDir, spec, destDir);
		return { tag: install.tag, assetPath };
	} finally {
		installing.delete(destDir);
	}
}

/**
 * Гарантирует наличие компонента из GitHub Releases: отдаёт кэш, иначе качает последний стабильный релиз.
 *
 * @param baseDir каталог globalStorage расширения
 * @param spec описание компонента
 * @param token GitHub-токен (может быть пустым)
 */
function usableCachedComponent(
	cached: StampInfo | undefined,
	spec: ReleaseComponentSpec
): EnsuredComponent | undefined {
	const cachedPath = cached?.assetPath ?? cached?.jarPath;
	if (!cached?.tag || !cachedPath || !fssync.existsSync(cachedPath)) {
		return undefined;
	}
	if (!stampAssetMatchesSpec(cached.assetName, spec.assetRegex)) {
		log.info(
			`${spec.label}: кэш отброшен (артефакт ${cached.assetName} не подходит для этой системы)`
		);
		return undefined;
	}
	if (spec.isCacheValid && !spec.isCacheValid(cachedPath)) {
		log.info(`${spec.label}: кэш отброшен (содержимое не подходит для этой системы)`);
		return undefined;
	}
	return { tag: cached.tag, assetPath: cachedPath };
}

interface FoundCachedComponent {
	dir: string;
	stamp: StampInfo;
	component: EnsuredComponent;
}

async function readCachedStampWithFallback(
	baseDir: string,
	spec: ReleaseComponentSpec
): Promise<FoundCachedComponent | undefined> {
	for (const dir of componentReadDirs(baseDir)) {
		const stamp = await readStamp(dir, spec);
		const component = usableCachedComponent(stamp, spec);
		if (stamp && component) {
			return { dir, stamp, component };
		}
	}
	return undefined;
}

export async function ensureReleaseComponent(
	baseDir: string,
	spec: ReleaseComponentSpec,
	token: string
): Promise<EnsuredComponent> {
	const found = await readCachedStampWithFallback(baseDir, spec);
	const cached = found?.stamp;
	const inCache = found?.component;
	if (found && inCache && !updateCheckDue(cached?.lastCheckMs)) {
		log.debug(`${spec.label} из кэша: ${inCache.assetPath} (${inCache.tag})`);
		tidyReleaseCache(found.dir, spec);
		return inCache;
	}

	const sourceConfig = resolveComponentSourceConfig();
	const gitlabProject =
		sourceConfig.source === 'gitlab'
			? resolveGitlabProjectPath(spec.id, spec.gitlabProject, sourceConfig.gitlabProjects)
			: undefined;
	const useGitlab = sourceConfig.source === 'gitlab' && sourceConfig.gitlabBaseUrl !== '' && gitlabProject !== undefined;
	const { owner, repo } = useGitlab ? { owner: '', repo: '' } : parseRepoSlug(spec.repoSlug);
	const headers = useGitlab
		? gitlabHeaders(sourceConfig.gitlabToken)
		: githubHeaders(await requestToken(token));
	let status = showStatus(`${spec.label}: проверка обновлений…`);
	try {
		let rel: GithubRelease;
		try {
			if (useGitlab && gitlabProject) {
				rel = spec.pinnedTag
					? await fetchGitlabReleaseByTag(sourceConfig.gitlabBaseUrl, gitlabProject, spec.pinnedTag, headers)
					: await fetchGitlabLatestRelease(sourceConfig.gitlabBaseUrl, gitlabProject, headers);
			} else {
				rel = spec.pinnedTag
					? await fetchReleaseByTag(owner, repo, spec.pinnedTag, headers)
					: await fetchLatestStableRelease(owner, repo, headers);
			}
		} catch (e) {
			if (!found || !inCache) {
				throw new Error(`${spec.label}: ${e instanceof Error ? e.message : String(e)} ${OFFLINE_HINT}`);
			}
			// Без сети работаем на том, что уже загружено.
			log.warn(`${spec.label}: не удалось проверить обновление: ${e instanceof Error ? e.message : String(e)}`);
			tidyReleaseCache(found.dir, spec);
			return inCache;
		}
		const alreadyActual = spec.pinnedTag
			? inCache && inCache.tag === rel.tag_name
			: inCache && !isNewerTag(rel.tag_name, inCache.tag);
		if (alreadyActual && found && inCache) {
			await writeStamp(found.dir, spec, {
				tag: inCache.tag,
				assetPath: inCache.assetPath,
				assetName: cached?.assetName,
				lastCheckMs: Date.now(),
			});
			log.debug(`${spec.label} актуален: ${inCache.tag}`);
			tidyReleaseCache(found.dir, spec);
			return inCache;
		}
		log.info(
			useGitlab
				? `Загрузка ${spec.label} ${rel.tag_name} с GitLab (${gitlabProject})…`
				: `Загрузка ${spec.label} ${rel.tag_name} с GitHub (${owner}/${repo})…`
		);
		status.dispose();
		status = showStatus(`${spec.label}: загрузка…`);
		const asset = pickAsset(rel, spec);
		// Качаем рядом с кэшем: прежняя версия остаётся рабочей, пока новая не легла целиком.
		// У каждой загрузки свой каталог: то же самое может качать другое окно
		const cacheRoot = path.join(baseDir, spec.cacheSubdir);
		await fs.mkdir(cacheRoot, { recursive: true });
		const downloadDir = await fs.mkdtemp(path.join(cacheRoot, `${DOWNLOAD_PREFIX}${process.pid}-`));
		const downloaded = path.join(downloadDir, asset.name);
		try {
			await streamDownload(asset.browser_download_url, downloaded, {
				...headers,
				Accept: 'application/octet-stream',
			});
			const installed = await installReleaseAsset(baseDir, spec, {
				tag: rel.tag_name,
				assetName: asset.name,
				sourceFile: downloaded,
			});
			log.info(`${spec.label}: ${installed.assetPath} (${installed.tag})`);
			return installed;
		} finally {
			await fs.rm(downloadDir, { recursive: true, force: true }).catch(() => undefined);
		}
	} finally {
		status.dispose();
	}
}

/**
 * Сброс кэша компонента — следующий {@link ensureReleaseComponent} скачает заново.
 *
 * @throws ComponentBusyError - текущую версию держит запущенный процесс, кэш не тронут
 */
export async function clearReleaseCache(baseDir: string, spec: ReleaseComponentSpec): Promise<void> {
	await spec.beforeReplace?.();
	const dirs = [baseDir];
	if (isSharedComponentsBaseDir(baseDir) && lastIdeGlobalStorageDir) {
		dirs.push(lastIdeGlobalStorageDir);
	}
	for (const dir of [...new Set(dirs)]) {
		const root = path.join(dir, spec.cacheSubdir);
		const current = versionDirOf(root, await readStamp(dir, spec));
		if (current !== undefined && !(await removeUnlessBusy(current))) {
			throw new ComponentBusyError(spec.label);
		}
		await fs.rm(stampPathOf(dir, spec), { force: true });
		await dropOtherVersions(dir, spec, undefined);
		await fs.rmdir(root).catch(() => undefined);
	}
}

/** Тег релиза в кэше компонента; undefined — кэш пуст или повреждён. */
export async function cachedReleaseTag(baseDir: string, spec: ReleaseComponentSpec): Promise<string | undefined> {
	return (await cachedReleaseComponent(baseDir, spec))?.tag;
}

/**
 * Тег и путь компонента из кэша, без загрузки.
 *
 * @param baseDir - Каталог кэша компонентов
 * @param spec - Описание компонента
 * @returns Кэш или undefined, если его нет или он непригоден
 */
export async function cachedReleaseComponent(
	baseDir: string,
	spec: ReleaseComponentSpec
): Promise<EnsuredComponent | undefined> {
	return (await readCachedStampWithFallback(baseDir, spec))?.component;
}

/**
 * Фоновая проверка нового релиза (стабильного — endpoint `releases/latest`, без выбора prerelease).
 * Опрос троттлится ({@link UPDATE_CHECK_THROTTLE_MS}); обновление применяется только если тег СТРОГО новее
 * ({@link isNewerTag}) — снимает отметку о проверке и зовёт onUpdate, а загрузку делает следующий
 * {@link ensureReleaseComponent}. Загруженная версия остаётся в кэше до тех пор, пока новая не встанет
 * целиком: иначе пропавшая посреди обновления сеть оставляла бы расширение без компонента.
 * Молча завершается при недоступности сети/кэша.
 */
export function checkReleaseUpdateInBackground(
	baseDir: string,
	spec: ReleaseComponentSpec,
	token: string,
	onUpdate: () => void
): void {
	void (async () => {
		try {
			const cached = await readStamp(baseDir, spec);
			if (!cached?.tag) {
				return;
			}
			if (cached.lastCheckMs && Date.now() - cached.lastCheckMs < UPDATE_CHECK_THROTTLE_MS) {
				return;
			}
			const sourceConfig = resolveComponentSourceConfig();
			const gitlabProject =
				sourceConfig.source === 'gitlab'
					? resolveGitlabProjectPath(spec.id, spec.gitlabProject, sourceConfig.gitlabProjects)
					: undefined;
			let latest: GithubRelease;
			try {
				if (sourceConfig.source === 'gitlab' && sourceConfig.gitlabBaseUrl !== '' && gitlabProject) {
					latest = await fetchGitlabLatestRelease(
						sourceConfig.gitlabBaseUrl,
						gitlabProject,
						gitlabHeaders(sourceConfig.gitlabToken)
					);
				} else {
					const { owner, repo } = parseRepoSlug(spec.repoSlug);
					latest = await fetchLatestStableRelease(owner, repo, githubHeaders(await requestToken(token)));
				}
			} catch {
				return;
			}
			if (!isNewerTag(latest.tag_name, cached.tag)) {
				await writeStamp(baseDir, spec, { ...cached, lastCheckMs: Date.now() });
				return;
			}
			log.info(`${spec.label}: доступна новая версия ${latest.tag_name} (было ${cached.tag}), обновляем кэш.`);
			await writeStamp(baseDir, spec, { ...cached, lastCheckMs: undefined });
			onUpdate();
		} catch {
			/* фоновая проверка — ошибки не показываем */
		}
	})();
}
