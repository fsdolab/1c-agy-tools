/**
 * Чистое Node-ядро загрузки и кэширования внешних компонентов (0 импортов `vscode`):
 * - Keep-Alive HTTP/HTTPS клиент с ограничением редиректов (`MAX_REDIRECTS = 5`),
 *   таймаутом (`API_TIMEOUT_MS = 15_000`) и очисткой `Authorization`/`PRIVATE-TOKEN`
 *   при кросс-origin редиректах;
 * - потоковое скачивание с вычислением SHA-256 и атомарным стейджингом `_dl-<pid>`;
 * - безопасная распаковка ZIP через `yauzl` (0 `sync_fs`, фильтр `include`,
 *   пропуск симлинков `0o120000`, pre-write `safeEntryPath`, POSIX `0o111`);
 * - управление кэшем (`ComponentBusyError`, `removeUnlessBusy`, `processAlive`).
 *
 * @module runtime/componentDownloaderCore
 */

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import yauzl, { type Entry, type ZipFile } from 'yauzl';
import type { ComponentId } from '../componentSourceCore';
import { processAlive } from './processExecutor';

export { processAlive };

const execFileAsync = promisify(execFile);

const TRASH_PREFIX = '.trash-';
const BUSY_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'EACCES']);
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 100;

const FILE_TYPE_MASK = 0o170000;
const SYMLINK_TYPE = 0o120000;
const EXECUTE_BITS = 0o111;

const NO_INDENTATION = 0;
export const UPDATE_CHECK_TTL_MS = 8 * 60 * 1000;
export const DOWNLOAD_PREFIX = '_dl-';
export const API_TIMEOUT_MS = 15 * 1000;
export const MAX_REDIRECTS = 5;

export const OFFLINE_HINT =
	'Компонент не загружен, а источник релизов недоступен. Скачайте его на машине с доступом и укажите путь настройкой в разделе «Внешние компоненты».';

/** Общие Keep-Alive пулы сокетов для запросов к релизам и артефактам. */
export const SHARED_HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 6 });
export const SHARED_HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 6 });

/** Файлы компонента заняты процессом другого окна. */
export class ComponentBusyError extends Error {
	constructor(label: string) {
		super(`Файлы ${label} заняты другим процессом, например в другом окне. Повторите позже.`);
		this.name = 'ComponentBusyError';
	}
}

/**
 * Удаляет каталог/файл атомарно через временное переименование.
 * Возвращает `false` на Windows, если файл удерживается другим процессом.
 */
export async function removeUnlessBusy(dir: string): Promise<boolean> {
	const trash = path.join(path.dirname(dir), `${TRASH_PREFIX}${randomBytes(6).toString('hex')}`);
	for (let attempt = 1; ; attempt++) {
		try {
			await fsp.rename(dir, trash);
			break;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code ?? '';
			if (code === 'ENOENT') {
				return true;
			}
			if (process.platform !== 'win32' || !BUSY_CODES.has(code)) {
				throw error;
			}
			if (attempt >= RENAME_ATTEMPTS) {
				return false;
			}
			await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_MS));
		}
	}
	await fsp.rm(trash, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
	return true;
}

// ---------------------------------------------------------------------------
// Safe ZIP extraction (yauzl, 0 sync_fs)
// ---------------------------------------------------------------------------

function entryMode(entry: Entry): number {
	return (entry.externalFileAttributes >>> 16) & 0xffff;
}

function isSymlink(entry: Entry): boolean {
	return (entryMode(entry) & FILE_TYPE_MASK) === SYMLINK_TYPE;
}

function isDirectory(entry: Entry): boolean {
	return entry.fileName.endsWith('/');
}

/**
 * Проверяет, что путь записи архива остаётся внутри `outDir`.
 */
export function safeEntryPath(outDir: string, fileName: string): string | undefined {
	if (fileName.includes('\0')) {
		return undefined;
	}
	const root = path.resolve(outDir);
	const target = path.resolve(root, fileName.replace(/\\/g, '/'));
	const relative = path.relative(root, target);
	if (relative === '') {
		return undefined;
	}
	if (relative.startsWith('..') || path.isAbsolute(relative)) {
		return undefined;
	}
	return target;
}

async function writeZipEntry(zip: ZipFile, entry: Entry, target: string): Promise<void> {
	await fsp.mkdir(path.dirname(target), { recursive: true });
	const source = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
		zip.openReadStream(entry, (err, stream) => (err ? reject(err) : resolve(stream)));
	});
	await pipeline(source, fsSync.createWriteStream(target));

	const mode = entryMode(entry) & EXECUTE_BITS;
	if (process.platform !== 'win32' && mode !== 0) {
		await fsp.chmod(target, 0o644 | mode);
	}
}

/**
 * Безопасно распаковывает zip-архив (0 `sync_fs`): отклоняет path traversal,
 * пропускает симлинки и сохраняет POSIX права на исполнение.
 */
export async function extractZip(
	archivePath: string,
	outDir: string,
	include?: (fileName: string) => boolean,
	onWarn?: (message: string) => void
): Promise<void> {
	await fsp.mkdir(outDir, { recursive: true });
	const zip = await new Promise<ZipFile>((resolve, reject) => {
		yauzl.open(archivePath, { lazyEntries: true, autoClose: true }, (err, opened) =>
			err ? reject(err) : resolve(opened)
		);
	});

	await new Promise<void>((resolve, reject) => {
		let skippedLinks = 0;

		const fail = (error: unknown): void => {
			zip.close();
			reject(error instanceof Error ? error : new Error(String(error)));
		};

		zip.on('error', fail);
		zip.on('end', () => {
			if (skippedLinks > 0) {
				onWarn?.(`в архиве ${path.basename(archivePath)} пропущено ссылок: ${skippedLinks}`);
			}
			resolve();
		});
		zip.on('entry', (entry: Entry) => {
			if (include && !include(entry.fileName)) {
				zip.readEntry();
				return;
			}
			const target = safeEntryPath(outDir, entry.fileName);
			if (!target) {
				fail(new Error(`Архив ${path.basename(archivePath)}: запись «${entry.fileName}» ведёт за пределы каталога`));
				return;
			}
			if (isSymlink(entry)) {
				skippedLinks += 1;
				zip.readEntry();
				return;
			}
			if (isDirectory(entry)) {
				fsp.mkdir(target, { recursive: true }).then(() => zip.readEntry(), fail);
				return;
			}
			writeZipEntry(zip, entry, target).then(() => zip.readEntry(), fail);
		});

		zip.readEntry();
	});
}

// ---------------------------------------------------------------------------
// Release metadata, Keep-Alive HTTP client & streaming SHA-256
// ---------------------------------------------------------------------------

export interface GithubAsset {
	name: string;
	browser_download_url: string;
}

export interface GithubRelease {
	tag_name: string;
	prerelease: boolean;
	assets: GithubAsset[];
}

export interface ReleaseComponentSpec {
	id?: ComponentId;
	gitlabProject?: string;
	repoSlug: string;
	cacheSubdir: string;
	stampName: string;
	assetRegex: RegExp | RegExp[];
	label: string;
	extract: boolean;
	isCacheValid?: (assetPath: string) => boolean;
	beforeReplace?: () => Promise<void>;
	pinnedTag?: string;
}

export interface EnsuredComponent {
	tag: string;
	assetPath: string;
}

export interface StampInfo {
	tag?: string;
	assetPath?: string;
	assetName?: string;
	sha256?: string;
	lastCheckMs?: number;
	jarPath?: string;
}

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

/** Удаляет чувствительные заголовки при переходе на другой origin. */
export function stripCrossOriginAuthHeaders(
	headers: Record<string, string>,
	fromUrl: string,
	toUrl: string
): Record<string, string> {
	const fromOrigin = new URL(fromUrl).origin;
	const toOrigin = new URL(toUrl).origin;
	if (fromOrigin === toOrigin) {
		return { ...headers };
	}
	const filtered: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		const lower = key.toLowerCase();
		if (lower === 'authorization' || lower === 'private-token') {
			continue;
		}
		filtered[key] = value;
	}
	return filtered;
}

function isRedirectStatus(statusCode: number | undefined): boolean {
	return statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308;
}

/**
 * Выполняет HTTP/HTTPS GET через Keep-Alive агент с безопасной обработкой редиректов.
 */
export function openHttpStream(
	initialUrl: string,
	initialHeaders: Record<string, string>,
	timeoutMs?: number
): Promise<{ response: http.IncomingMessage; finalUrl: string }> {
	return new Promise((resolve, reject) => {
		const requestNext = (url: string, headers: Record<string, string>, redirectsLeft: number): void => {
			let parsed: URL;
			try {
				parsed = new URL(url);
			} catch (error) {
				reject(error);
				return;
			}
			const isHttps = parsed.protocol === 'https:';
			const transport = isHttps ? https : http;
			const agent = isHttps ? SHARED_HTTPS_AGENT : SHARED_HTTP_AGENT;

			const req = transport.request(
				parsed,
				{
					method: 'GET',
					headers,
					agent,
				},
				(res) => {
					if (isRedirectStatus(res.statusCode) && res.headers.location) {
						res.resume();
						if (redirectsLeft <= 0) {
							reject(new Error(`Слишком много перенаправлений при обращении к ${initialUrl}`));
							return;
						}
						const nextUrl = new URL(res.headers.location, parsed).toString();
						const nextHeaders = stripCrossOriginAuthHeaders(headers, url, nextUrl);
						requestNext(nextUrl, nextHeaders, redirectsLeft - 1);
						return;
					}
					resolve({ response: res, finalUrl: url });
				}
			);

			if (timeoutMs !== undefined && timeoutMs > 0) {
				req.setTimeout(timeoutMs, () => {
					req.destroy(new Error(`Превышено время ожидания (${timeoutMs} мс)`));
				});
			}

			req.on('error', reject);
			req.end();
		};

		requestNext(initialUrl, { ...initialHeaders }, MAX_REDIRECTS);
	});
}

async function readStreamText(stream: http.IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString('utf8');
}

export async function fetchJson(url: string, headers: Record<string, string>): Promise<unknown> {
	let response: http.IncomingMessage;
	try {
		({ response } = await openHttpStream(url, headers, API_TIMEOUT_MS));
	} catch (e) {
		rethrowNetworkError(url, e);
	}
	const status = response.statusCode ?? 0;
	const bodyText = await readStreamText(response);
	if (status < 200 || status >= 300) {
		throw new Error(`GitHub API ${status}: ${bodyText.slice(0, 500)}`);
	}
	return JSON.parse(bodyText) as unknown;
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

/**
 * Скачивает файл по потоковому HTTP/HTTPS с одновременным расчётом SHA-256.
 * Возвращает SHA-256 в hex.
 */
export async function streamDownload(url: string, dest: string, headers: Record<string, string>): Promise<string> {
	await fsp.mkdir(path.dirname(dest), { recursive: true });
	let response: http.IncomingMessage;
	try {
		({ response } = await openHttpStream(url, headers));
	} catch (e) {
		rethrowNetworkError(url, e);
	}
	const status = response.statusCode ?? 0;
	if (status < 200 || status >= 300) {
		response.resume();
		throw new Error(`Скачивание ${url}: HTTP ${status}`);
	}
	const hash = createHash('sha256');
	const hasher = new Transform({
		transform(chunk: Buffer, _encoding, callback): void {
			hash.update(chunk);
			callback(null, chunk);
		},
	});
	await pipeline(response, hasher, fsSync.createWriteStream(dest));
	return hash.digest('hex');
}

export async function computeFileSha256(filePath: string): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(fsSync.createReadStream(filePath), new Transform({
		transform(chunk: Buffer, _encoding, callback): void {
			hash.update(chunk);
			callback(null, chunk);
		},
	}));
	return hash.digest('hex');
}

export async function extractArchive(
	archivePath: string,
	outDir: string,
	onWarn?: (message: string) => void
): Promise<void> {
	await fsp.mkdir(outDir, { recursive: true });
	const lower = archivePath.toLowerCase();
	if (lower.endsWith('.zip')) {
		await extractZip(archivePath, outDir, undefined, onWarn);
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

export function stampAssetMatchesSpec(assetName: string | undefined, assetRegex: RegExp | RegExp[]): boolean {
	if (!assetName) {
		return true;
	}
	return findAsset([{ name: assetName, browser_download_url: '' }], assetRegex) !== undefined;
}

export function pickAsset(rel: GithubRelease, spec: ReleaseComponentSpec): GithubAsset {
	const asset = findAsset(rel.assets, spec.assetRegex);
	if (!asset) {
		throw new Error(
			`В релизе ${rel.tag_name} (${spec.repoSlug}) нет артефакта ${spec.assetRegex}. Опубликуйте релиз с нужным asset'ом.`
		);
	}
	return asset;
}

export function stampPathOf(baseDir: string, spec: ReleaseComponentSpec): string {
	return path.join(baseDir, spec.cacheSubdir, spec.stampName);
}

export async function readStamp(baseDir: string, spec: ReleaseComponentSpec): Promise<StampInfo | undefined> {
	try {
		const raw = await fsp.readFile(stampPathOf(baseDir, spec), 'utf8');
		return JSON.parse(raw) as StampInfo;
	} catch {
		return undefined;
	}
}

export async function writeStamp(baseDir: string, spec: ReleaseComponentSpec, info: StampInfo): Promise<void> {
	const stampPath = stampPathOf(baseDir, spec);
	await fsp.mkdir(path.dirname(stampPath), { recursive: true });
	await fsp.writeFile(stampPath, JSON.stringify(info, undefined, NO_INDENTATION), 'utf8');
}

export function tagDirOf(baseDir: string, spec: ReleaseComponentSpec, tag: string): string {
	return path.join(baseDir, spec.cacheSubdir, tag.replace(/[^\w.-]+/g, '_'));
}

export function versionDirOf(root: string, stamp: StampInfo | undefined): string | undefined {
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

export function downloadInProgress(entry: string): boolean {
	const owner = new RegExp(`^${DOWNLOAD_PREFIX}(\\d+)-`).exec(entry);
	return owner !== null && processAlive(Number(owner[1]));
}

export async function pathExistsAsync(target: string): Promise<boolean> {
	try {
		await fsp.access(target);
		return true;
	} catch {
		return false;
	}
}

const installing = new Set<string>();
const tidied = new Set<string>();

export async function dropOtherVersions(
	baseDir: string,
	spec: ReleaseComponentSpec,
	keepDir: string | undefined,
	onDebug?: (message: string) => void
): Promise<void> {
	const root = path.join(baseDir, spec.cacheSubdir);
	tidied.add(root);
	let entries: string[];
	try {
		entries = await fsp.readdir(root);
	} catch {
		return;
	}
	for (const entry of entries) {
		const full = path.join(root, entry);
		if (full === keepDir || entry === spec.stampName || installing.has(full) || downloadInProgress(entry)) {
			continue;
		}
		if (full === versionDirOf(root, await readStamp(baseDir, spec))) {
			continue;
		}
		if (!(await removeUnlessBusy(full).catch(() => false))) {
			onDebug?.(`${spec.label}: каталог оставлен: ${full}`);
		}
	}
}

export function tidyReleaseCache(
	baseDir: string,
	spec: ReleaseComponentSpec,
	onDebug?: (message: string) => void
): void {
	if (!tidied.has(path.join(baseDir, spec.cacheSubdir))) {
		void dropOtherVersions(baseDir, spec, undefined, onDebug).catch(() => undefined);
	}
}

export async function installReleaseAssetCore(
	baseDir: string,
	spec: ReleaseComponentSpec,
	install: { tag: string; assetName: string; sourceFile: string; sha256?: string },
	callbacks?: { onDebug?: (m: string) => void; onWarn?: (m: string) => void }
): Promise<EnsuredComponent> {
	const stamp = await readStamp(baseDir, spec);
	if (
		stamp?.tag === install.tag &&
		stamp.assetName === install.assetName &&
		stamp.assetPath !== undefined &&
		(await pathExistsAsync(stamp.assetPath))
	) {
		return { tag: stamp.tag, assetPath: stamp.assetPath };
	}
	await spec.beforeReplace?.();
	let destDir = tagDirOf(baseDir, spec, install.tag);
	if (!(await removeUnlessBusy(destDir))) {
		destDir = await fsp.mkdtemp(`${destDir}-`);
	}
	installing.add(destDir);
	try {
		await fsp.mkdir(destDir, { recursive: true });
		let assetPath: string;
		try {
			if (spec.extract) {
				await extractArchive(install.sourceFile, destDir, callbacks?.onWarn);
				assetPath = destDir;
			} else {
				assetPath = path.join(destDir, install.assetName);
				await fsp.copyFile(install.sourceFile, assetPath);
			}
		} catch (error) {
			await fsp.rm(destDir, { recursive: true, force: true }).catch(() => undefined);
			throw error;
		}

		await writeStamp(baseDir, spec, {
			tag: install.tag,
			assetPath,
			assetName: install.assetName,
			...(install.sha256 ? { sha256: install.sha256 } : {}),
			lastCheckMs: Date.now(),
		});
		await dropOtherVersions(baseDir, spec, destDir, callbacks?.onDebug);
		return { tag: install.tag, assetPath };
	} finally {
		installing.delete(destDir);
	}
}

export async function usableCachedComponentAsync(
	cached: StampInfo | undefined,
	spec: ReleaseComponentSpec,
	onInfo?: (message: string) => void
): Promise<EnsuredComponent | undefined> {
	const cachedPath = cached?.assetPath ?? cached?.jarPath;
	if (!cached?.tag || !cachedPath || !(await pathExistsAsync(cachedPath))) {
		return undefined;
	}
	if (!stampAssetMatchesSpec(cached.assetName, spec.assetRegex)) {
		onInfo?.(`${spec.label}: кэш отброшен (артефакт ${cached.assetName} не подходит для этой системы)`);
		return undefined;
	}
	if (spec.isCacheValid && !spec.isCacheValid(cachedPath)) {
		onInfo?.(`${spec.label}: кэш отброшен (содержимое не подходит для этой системы)`);
		return undefined;
	}
	return { tag: cached.tag, assetPath: cachedPath };
}

// ---------------------------------------------------------------------------
// Allure binary lookup (sync compat + 0-sync_fs async)
// ---------------------------------------------------------------------------

function allureBinaryName(): string {
	return process.platform === 'win32' ? 'allure.bat' : 'allure';
}

function isTargetAllureBin(parentDirName: string, entryName: string, wanted: string): boolean {
	if (parentDirName.toLowerCase() !== 'bin') {
		return false;
	}
	return process.platform === 'win32'
		? entryName.toLowerCase() === wanted.toLowerCase()
		: entryName === wanted;
}

/** Синхронный поиск бинаря Allure (совместимость для модульных тестов). */
export function findAllureBinary(extractRoot: string): string | undefined {
	const wanted = allureBinaryName();
	const walk = (dir: string): string | undefined => {
		let entries: fsSync.Dirent[];
		try {
			entries = fsSync.readdirSync(dir, { withFileTypes: true });
		} catch {
			return undefined;
		}
		const dirBase = path.basename(dir);
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isFile() && isTargetAllureBin(dirBase, entry.name, wanted)) {
				return full;
			}
		}
		for (const entry of entries) {
			if (entry.isDirectory()) {
				const nested = walk(path.join(dir, entry.name));
				if (nested) {
					return nested;
				}
			}
		}
		return undefined;
	};
	return walk(extractRoot);
}

/** Асинхронный поиск бинаря Allure в распакованном релизе (0 `sync_fs`). */
export async function findAllureBinaryAsync(extractRoot: string): Promise<string | undefined> {
	const wanted = allureBinaryName();
	const walk = async (dir: string): Promise<string | undefined> => {
		let entries: fsSync.Dirent[];
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true });
		} catch {
			return undefined;
		}
		const dirBase = path.basename(dir);
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isFile() && isTargetAllureBin(dirBase, entry.name, wanted)) {
				return full;
			}
		}
		for (const entry of entries) {
			if (entry.isDirectory()) {
				const nested = await walk(path.join(dir, entry.name));
				if (nested) {
					return nested;
				}
			}
		}
		return undefined;
	};
	return walk(extractRoot);
}
