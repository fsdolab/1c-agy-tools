/**
 * VS Code-адаптер загрузки, кэширования и реестра внешних компонентов:
 * - токен GitHub (`SecretStorage`, переменная окружения, сессия редактора без scope);
 * - маршрутизация GitHub / GitLab Releases с Keep-Alive и стейджингом `_dl-<pid>`;
 * - компонент Allure (`ensureAllure`, `allureJavaHome`, `downloadAllure`, кэш);
 * - реестр загружаемых компонентов `COMPONENTS`, `readComponentStates`, `describeComponentState`.
 *
 * @module runtime/componentDownloader
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	gitlabHeaders,
	gitlabReleasesUrl,
	parseGitlabRelease,
	pickLatestGitlabRelease,
	resolveComponentSourceConfig,
	resolveGitlabProjectPath,
} from '../componentSource';
import { projectConfiguration } from '../workspace/projectContextAdapter';
import {
	isSharedComponentsBaseDir,
	listComponentSearchDirs,
	resolveSharedComponentsDir,
} from '../sharedStorageCore';
import {
	cachedVanessaAutomationPath,
	cachedVanessaAutomationTag,
	cachedVanessaExtPath,
	cachedVanessaExtTag,
	clearVanessaAutomationCache,
	clearVanessaExtCache,
	downloadVanessaAutomation,
	downloadVanessaExt,
	PINNED_VANESSA_TAG,
} from '../vanessaComponent';
import { currentRoot } from '../workspace/activeProjectState';
import {
	ComponentBusyError,
	DOWNLOAD_PREFIX,
	OFFLINE_HINT,
	UPDATE_CHECK_TTL_MS,
	dropOtherVersions,
	extractArchive,
	extractZip,
	fetchJson,
	fetchLatestStableRelease,
	fetchReleaseByTag,
	findAllureBinary,
	findAllureBinaryAsync,
	findAsset,
	githubHeaders,
	installReleaseAssetCore,
	isNewerTag,
	parseRepoSlug,
	pathExistsAsync,
	pickAsset,
	processAlive,
	readStamp,
	removeUnlessBusy,
	safeEntryPath,
	stampAssetMatchesSpec,
	stampPathOf,
	streamDownload,
	tidyReleaseCache,
	updateCheckDue,
	usableCachedComponentAsync,
	versionDirOf,
	writeStamp,
	type EnsuredComponent,
	type GithubAsset,
	type GithubRelease,
	type ReleaseComponentSpec,
	type StampInfo,
} from './componentDownloaderCore';
import { logger, notifyQuiet } from './structuredLogger';

export {
	ComponentBusyError,
	OFFLINE_HINT,
	UPDATE_CHECK_TTL_MS,
	extractArchive,
	extractZip,
	fetchJson,
	fetchLatestStableRelease,
	fetchReleaseByTag,
	findAllureBinary,
	findAllureBinaryAsync,
	findAsset,
	githubHeaders,
	isNewerTag,
	parseRepoSlug,
	processAlive,
	removeUnlessBusy,
	safeEntryPath,
	stampAssetMatchesSpec,
	streamDownload,
	updateCheckDue,
	type EnsuredComponent,
	type GithubAsset,
	type GithubRelease,
	type ReleaseComponentSpec,
};

const releasesLog = logger.scope('releases');
const componentsLog = logger.scope('components');

const UPDATE_CHECK_THROTTLE_MS = UPDATE_CHECK_TTL_MS;
const SECRET_KEY = '1c-agy-tools.githubToken';
const SESSION_WAIT_MS = 10_000;

let secretStorage: vscode.SecretStorage | undefined;
let storedToken = '';
let sessionToken = '';
let sessionAccount = '';
let sessionRead: Promise<void> = Promise.resolve();
let lastIdeGlobalStorageDir: string | undefined;

// ---------------------------------------------------------------------------
// GitHub token management
// ---------------------------------------------------------------------------

async function readGithubSession(silent: boolean): Promise<string> {
	try {
		const session = await vscode.authentication.getSession('github', [], silent ? { silent: true } : { createIfNone: true });
		sessionAccount = session?.account.label ?? '';
		return session?.accessToken ?? '';
	} catch (error) {
		componentsLog.warn(`Сессия GitHub недоступна: ${(error as Error).message}`);
		return '';
	}
}

export async function initGithubToken(context: vscode.ExtensionContext): Promise<void> {
	secretStorage = context.secrets;
	try {
		storedToken = (await context.secrets.get(SECRET_KEY))?.trim() ?? '';
	} catch (error) {
		componentsLog.warn(`Не удалось прочитать токен GitHub: ${(error as Error).message}`);
		storedToken = '';
	}

	sessionRead = readGithubSession(true).then((token) => {
		sessionToken = token;
		componentsLog.info(`Токен GitHub: ${githubTokenSource()}`);
	});
	context.subscriptions.push(
		vscode.authentication.onDidChangeSessions(async (event) => {
			if (event.provider.id === 'github') {
				sessionToken = await readGithubSession(true);
			}
		})
	);
}

export async function signInToGithub(): Promise<boolean> {
	sessionToken = await readGithubSession(false);
	if (sessionToken !== '') {
		notifyQuiet('Вход в GitHub выполнен');
	}
	return sessionToken !== '';
}

export function githubTokenFromStore(): string {
	return storedToken;
}

export function githubTokenSource(): string {
	if (storedToken !== '') {
		return 'сохранённый командой';
	}
	if (process.env.AGY_GITHUB_TOKEN?.trim()) {
		return 'переменная окружения';
	}
	if (sessionToken !== '') {
		return `сессия редактора (${sessionAccount || 'учётная запись без имени'})`;
	}
	return 'нет, запросы анонимные';
}

export function githubTokenFromSession(): string {
	return sessionToken;
}

export function githubSessionSettled(): Promise<void> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, SESSION_WAIT_MS);
	});
	return Promise.race([sessionRead, timeout]).finally(() => clearTimeout(timer));
}

export async function askGithubToken(): Promise<void> {
	if (!secretStorage) {
		return;
	}
	const entered = await vscode.window.showInputBox({
		title: 'Токен GitHub',
		prompt: 'Нужен только против лимита анонимных запросов. Достаточно classic token без единого scope.',
		placeHolder: storedToken ? 'Токен сохранён, новый заменит его. Пустая строка сотрёт' : 'ghp_…',
		password: true,
		ignoreFocusOut: true,
	});
	if (entered === undefined) {
		return;
	}
	const token = entered.trim();
	if (token === '') {
		await forgetGithubToken();
		return;
	}
	await secretStorage.store(SECRET_KEY, token);
	storedToken = token;
	notifyQuiet('Токен GitHub сохранён');
}

export async function forgetGithubToken(): Promise<void> {
	if (!secretStorage) {
		return;
	}
	await secretStorage.delete(SECRET_KEY);
	storedToken = '';
	const fromEnv = process.env.AGY_GITHUB_TOKEN?.trim();
	notifyQuiet(fromEnv ? 'Токен GitHub забыт, остался токен из переменной окружения' : 'Токен GitHub забыт');
}

export function isGithubRateLimit(message: string): boolean {
	return message.includes('403') && message.includes('rate limit');
}

export async function offerGithubTokenOnRateLimit(message: string): Promise<boolean> {
	if (!isGithubRateLimit(message)) {
		return false;
	}
	const buttons = sessionToken === ''
		? ['Войти в GitHub', 'Указать токен', 'Подробнее']
		: ['Указать токен', 'Подробнее'];
	const action = await vscode.window.showErrorMessage(
		'Лимит анонимных запросов GitHub исчерпан. С учётной записью или токеном лимит выше.',
		...buttons
	);
	if (action === 'Войти в GitHub') {
		await signInToGithub();
	} else if (action === 'Указать токен') {
		await askGithubToken();
	} else if (action === 'Подробнее') {
		logger.show();
	}
	return true;
}

export async function showComponentError(message: string): Promise<void> {
	componentsLog.error(message);
	if (await offerGithubTokenOnRateLimit(message)) {
		return;
	}
	if (await vscode.window.showErrorMessage(message, 'Подробнее') === 'Подробнее') {
		logger.show();
	}
}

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

async function requestToken(token: string): Promise<string> {
	if (token !== '') {
		return token;
	}
	await githubSessionSettled();
	return resolveGithubToken();
}

// ---------------------------------------------------------------------------
// Release download & cache management
// ---------------------------------------------------------------------------

function isRealIdeContext(context: vscode.ExtensionContext): boolean {
	return (
		context.extensionMode === vscode.ExtensionMode.Production ||
		context.extensionMode === vscode.ExtensionMode.Development
	);
}

export function installBaseDir(context: vscode.ExtensionContext): string {
	if (!isRealIdeContext(context)) {
		return context.globalStorageUri.fsPath;
	}
	lastIdeGlobalStorageDir = context.globalStorageUri.fsPath;
	return resolveSharedComponentsDir();
}

export function componentReadDirs(baseDir: string): string[] {
	return listComponentSearchDirs(baseDir, { currentGlobalStorageDir: lastIdeGlobalStorageDir });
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

export function showStatus(message: string): vscode.Disposable {
	return vscode.window.setStatusBarMessage(`$(sync~spin) ${message}`);
}

export async function installReleaseAsset(
	baseDir: string,
	spec: ReleaseComponentSpec,
	install: { tag: string; assetName: string; sourceFile: string; sha256?: string }
): Promise<EnsuredComponent> {
	return installReleaseAssetCore(baseDir, spec, install, {
		onDebug: (msg) => releasesLog.debug(msg),
		onWarn: (msg) => releasesLog.warn(msg),
	});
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
		const component = await usableCachedComponentAsync(stamp, spec, (msg) => releasesLog.info(msg));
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
		releasesLog.debug(`${spec.label} из кэша: ${inCache.assetPath} (${inCache.tag})`);
		tidyReleaseCache(found.dir, spec, (msg) => releasesLog.debug(msg));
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
			releasesLog.warn(`${spec.label}: не удалось проверить обновление: ${e instanceof Error ? e.message : String(e)}`);
			tidyReleaseCache(found.dir, spec, (msg) => releasesLog.debug(msg));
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
				sha256: cached?.sha256,
				lastCheckMs: Date.now(),
			});
			releasesLog.debug(`${spec.label} актуален: ${inCache.tag}`);
			tidyReleaseCache(found.dir, spec, (msg) => releasesLog.debug(msg));
			return inCache;
		}
		releasesLog.info(
			useGitlab
				? `Загрузка ${spec.label} ${rel.tag_name} с GitLab (${gitlabProject})…`
				: `Загрузка ${spec.label} ${rel.tag_name} с GitHub (${owner}/${repo})…`
		);
		status.dispose();
		status = showStatus(`${spec.label}: загрузка…`);
		const asset = pickAsset(rel, spec);
		const cacheRoot = path.join(baseDir, spec.cacheSubdir);
		await fsp.mkdir(cacheRoot, { recursive: true });
		const downloadDir = await fsp.mkdtemp(path.join(cacheRoot, `${DOWNLOAD_PREFIX}${process.pid}-`));
		const downloaded = path.join(downloadDir, asset.name);
		try {
			const sha256 = await streamDownload(asset.browser_download_url, downloaded, {
				...headers,
				Accept: 'application/octet-stream',
			});
			const installed = await installReleaseAsset(baseDir, spec, {
				tag: rel.tag_name,
				assetName: asset.name,
				sourceFile: downloaded,
				sha256,
			});
			releasesLog.info(`${spec.label}: ${installed.assetPath} (${installed.tag})`);
			return installed;
		} finally {
			await fsp.rm(downloadDir, { recursive: true, force: true }).catch(() => undefined);
		}
	} finally {
		status.dispose();
	}
}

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
		await fsp.rm(stampPathOf(dir, spec), { force: true });
		await dropOtherVersions(dir, spec, undefined, (msg) => releasesLog.debug(msg));
		await fsp.rmdir(root).catch(() => undefined);
	}
}

export async function cachedReleaseTag(baseDir: string, spec: ReleaseComponentSpec): Promise<string | undefined> {
	return (await cachedReleaseComponent(baseDir, spec))?.tag;
}

export async function cachedReleaseComponent(
	baseDir: string,
	spec: ReleaseComponentSpec
): Promise<EnsuredComponent | undefined> {
	return (await readCachedStampWithFallback(baseDir, spec))?.component;
}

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
			releasesLog.info(`${spec.label}: доступна новая версия ${latest.tag_name} (было ${cached.tag}), обновляем кэш.`);
			await writeStamp(baseDir, spec, { ...cached, lastCheckMs: undefined });
			onUpdate();
		} catch {
			/* фоновая проверка — ошибки не показываем */
		}
	})();
}

// ---------------------------------------------------------------------------
// Allure component (0 sync_fs)
// ---------------------------------------------------------------------------

const ALLURE_SPEC: ReleaseComponentSpec = {
	id: 'allure',
	gitlabProject: 'ai/agy/allure',
	repoSlug: 'allure-framework/allure2',
	cacheSubdir: 'allure',
	stampName: '.allure.json',
	assetRegex: /^allure-\d+(\.\d+)*\.zip$/i,
	label: 'Allure',
	extract: true,
};

function allureBinaryName(): string {
	return process.platform === 'win32' ? 'allure.bat' : 'allure';
}

export async function ensureAllure(
	context: vscode.ExtensionContext,
	root: string | undefined = currentRoot()
): Promise<string> {
	const config = projectConfiguration(root);
	const override = config.get<string>('components.path.allure', '').trim();
	if (override) {
		if (override.includes('${')) {
			throw new Error('1c-agy-tools.components.path.allure: укажите полный путь к allure.');
		}
		if (path.isAbsolute(override) && !(await pathExistsAsync(override))) {
			throw new Error(`1c-agy-tools.components.path.allure не найден: ${override}.`);
		}
		return override;
	}

	if (!config.get<boolean>('components.autoload.allure', true)) {
		const cached = await cachedReleaseComponent(installBaseDir(context), ALLURE_SPEC);
		return (cached ? await findAllureBinaryAsync(cached.assetPath) : undefined) ?? 'allure';
	}

	const ensured = await ensureReleaseComponent(installBaseDir(context), ALLURE_SPEC, resolveGithubToken());
	const binary = await findAllureBinaryAsync(ensured.assetPath);
	if (!binary) {
		throw new Error(
			`В релизе Allure ${ensured.tag} не найден ${allureBinaryName()}. ` +
			'Укажите свой путь настройкой 1c-agy-tools.components.path.allure.'
		);
	}
	return binary;
}

export async function allureJavaHome(
	_context: vscode.ExtensionContext,
	root: string | undefined = currentRoot()
): Promise<string | undefined> {
	const override = projectConfiguration(root).get<string>('components.path.java', '').trim();
	const java = override && !override.includes('${') && path.isAbsolute(override) ? override : undefined;
	if (!java) {
		return undefined;
	}
	const bin = path.dirname(java);
	return path.basename(bin).toLowerCase() === 'bin' ? path.dirname(bin) : bin;
}

export async function downloadAllure(context: vscode.ExtensionContext): Promise<string> {
	const ensured = await ensureReleaseComponent(installBaseDir(context), ALLURE_SPEC, resolveGithubToken());
	return ensured.assetPath;
}

export async function cachedAllureTag(context: vscode.ExtensionContext): Promise<string | undefined> {
	return cachedReleaseTag(installBaseDir(context), ALLURE_SPEC);
}

export async function cachedAllurePath(context: vscode.ExtensionContext): Promise<string | undefined> {
	return (await cachedReleaseComponent(installBaseDir(context), ALLURE_SPEC))?.assetPath;
}

export async function clearAllureCache(context: vscode.ExtensionContext): Promise<void> {
	await clearReleaseCache(installBaseDir(context), ALLURE_SPEC);
}

// ---------------------------------------------------------------------------
// Components registry
// ---------------------------------------------------------------------------

export interface ComponentSpec {
	id: 'allure' | 'vanessaAutomation' | 'vanessaExt';
	title: string;
	pathSetting: string;
	autoloadSetting: string;
	version: (context: vscode.ExtensionContext) => Promise<string | undefined>;
	clear: (context: vscode.ExtensionContext) => Promise<void>;
	download: (context: vscode.ExtensionContext) => Promise<unknown>;
	cachePath: (context: vscode.ExtensionContext) => Promise<string | undefined>;
}

export const COMPONENTS: ComponentSpec[] = [
	{
		id: 'allure',
		title: 'Allure (отчёты о прогонах тестов)',
		pathSetting: 'components.path.allure',
		autoloadSetting: 'components.autoload.allure',
		version: cachedAllureTag,
		clear: clearAllureCache,
		download: downloadAllure,
		cachePath: cachedAllurePath,
	},
	{
		id: 'vanessaAutomation',
		title: `Vanessa Automation ${PINNED_VANESSA_TAG} (BDD-тестирование)`,
		pathSetting: 'components.path.vanessaAutomation',
		autoloadSetting: 'components.autoload.vanessaAutomation',
		version: cachedVanessaAutomationTag,
		clear: clearVanessaAutomationCache,
		download: downloadVanessaAutomation,
		cachePath: cachedVanessaAutomationPath,
	},
	{
		id: 'vanessaExt',
		title: 'VanessaExt (нативная компонента для Vanessa Automation)',
		pathSetting: 'components.path.vanessaExt',
		autoloadSetting: 'components.autoload.vanessaExt',
		version: cachedVanessaExtTag,
		clear: clearVanessaExtCache,
		download: downloadVanessaExt,
		cachePath: cachedVanessaExtPath,
	},
];

export interface ComponentState {
	spec: ComponentSpec;
	version: string | undefined;
	overridden: boolean;
	autoloadOff: boolean;
}

export async function readComponentStates(
	context: vscode.ExtensionContext,
	root: string | undefined = currentRoot()
): Promise<ComponentState[]> {
	const config = projectConfiguration(root);
	return Promise.all(
		COMPONENTS.map(async (spec) => ({
			spec,
			version: await spec.version(context).catch(() => undefined),
			overridden: config.get<string>(spec.pathSetting, '').trim() !== '',
			autoloadOff: config.get<boolean>(spec.autoloadSetting, true) === false,
		}))
	);
}

export function describeComponentState(state: ComponentState): string {
	const parts = [state.version ?? 'не загружен'];
	if (state.overridden) {
		parts.push(`свой путь: ${state.spec.pathSetting}`);
	}
	if (state.autoloadOff) {
		parts.push('автозагрузка выключена');
	}
	return parts.join(' · ');
}
