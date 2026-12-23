/**
 * Чистая (без VS Code API) логика контура синхронизации:
 * Хранилище Конфигурации 1С -> ИБ -> XML -> 1C:EDT -> ветка GitLab (1C-REP).
 *
 * @module repoSyncCore
 */

import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as path from 'node:path';

export type RepoSyncScope = 'ext' | 'cfg' | 'both';

export interface RepoSyncExtensionEntry {
	slug: string;
	name: string;
	repoUrl: string;
	gitDir: string;
	edtDir: string;
	enabled: boolean;
	isPrimary: boolean;
}

export interface DetectedRepoExtensionRef {
	readonly slug: string;
	readonly name: string;
	readonly gitDirRel: string;
	readonly projectDirRel: string;
	readonly isPrimary: boolean;
}

/**
 * Нормализует `slug` расширения в безопасный суффикс ключа `.env` (верхний регистр, `[A-Z0-9_]`).
 */
export function repoExtSlugKey(slug: string): string {
	const cleaned = slug
		.trim()
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	return cleaned || 'EXT';
}

/** Имя переменной `.env` для URL Хранилища 1С конкретного расширения. */
export function repoExtUrlEnvKey(slug: string): string {
	return `SYNC_EXT_${repoExtSlugKey(slug)}_REPO_URL`;
}

/** Имя переменной `.env` для флага включения расширения в синхронизацию 1C-REP. */
export function repoExtEnabledEnvKey(slug: string): string {
	return `SYNC_EXT_${repoExtSlugKey(slug)}_ENABLED`;
}

/**
 * Проверяет, что строка подключения сервисной ИБ пуста или содержит плейсхолдер `MyBase-STR`.
 */
export function isPlaceholderIbConnection(ibConnection: string | undefined): boolean {
	const trimmed = ibConnection?.trim() ?? '';
	if (!trimmed) {
		return true;
	}
	return /Ref\s*=\s*"?MyBase-STR"?/i.test(trimmed);
}

/**
 * Собирает список настроек расширений CFE из структуры проекта и ключей `.env`.
 */
export function resolveRepoSyncExtensions(
	detected: readonly DetectedRepoExtensionRef[],
	env: Readonly<Record<string, string | undefined>>
): RepoSyncExtensionEntry[] {
	return detected.map((ext) => {
		const urlKey = repoExtUrlEnvKey(ext.slug);
		const enKey = repoExtEnabledEnvKey(ext.slug);
		const repoUrl = (env[urlKey] ?? (ext.isPrimary ? env.SYNC_REPO_EXT_URL : '') ?? '').trim();
		const rawEn = env[enKey];
		const enabled =
			rawEn !== undefined && rawEn.trim() !== ''
				? !/^(0|false|no|off)$/i.test(rawEn.trim())
				: Boolean(ext.isPrimary || repoUrl.length > 0);
		return {
			slug: ext.slug,
			name: ext.name,
			repoUrl,
			gitDir: ext.gitDirRel,
			edtDir: ext.projectDirRel,
			enabled,
			isPrimary: ext.isPrimary,
		};
	});
}

/**
 * Сериализует список расширений CFE в плоские ключи `.env` и зеркалирует основное расширение в legacy-ключи.
 */
export function serializeRepoSyncExtensionsEnv(
	extensions: readonly RepoSyncExtensionEntry[]
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const ext of extensions) {
		out[repoExtUrlEnvKey(ext.slug)] = ext.repoUrl.trim();
		out[repoExtEnabledEnvKey(ext.slug)] = ext.enabled ? 'true' : 'false';
	}
	const primary = extensions.find((e) => e.isPrimary) ?? extensions.find((e) => e.enabled) ?? extensions[0];
	if (primary) {
		out.SYNC_REPO_EXT_URL = primary.repoUrl.trim();
		out.SYNC_REPO_EXT_NAME = primary.name.trim();
		out.SYNC_EXT_GIT_DIR = primary.gitDir.trim();
		out.SYNC_EXT_EDT_DIR = primary.edtDir.trim();
	}
	return out;
}

export interface IbConnectionOptions {
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	outLogPath?: string;
}

export interface RepoUpdateOptions extends IbConnectionOptions {
	repoUrl: string;
	repoUser?: string;
	repoPassword?: string;
	extensionName?: string;
}

export interface DumpXmlOptions extends IbConnectionOptions {
	xmlDir: string;
	extensionName?: string;
	incremental: boolean;
}

export interface EdtImportOptions {
	edtWorkspaceDir: string;
	xmlDir: string;
	edtProjectDir: string;
	baseProjectName?: string;
	version?: string;
}

export interface GitlabSyncConfig {
	runnerTag?: string;
	targetBranch?: string;
	scope?: RepoSyncScope;
	incremental?: boolean;
	onecBin?: string;
	edtCli?: string;
	ibConnection?: string;
	ibUser?: string;
	repoCfgUrl?: string;
	repoExtUrl?: string;
	repoExtName?: string;
	repoUser?: string;
	cfgEdtDir?: string;
	extEdtDir?: string;
	baseProjectName?: string;
	baseProjectRepoUrl?: string;
	cacheRoot?: string;
	xmlCfgDir?: string;
	xmlExtDir?: string;
	triggerProjects?: string[];
	triggerBranch?: string;
}

/**
 * Извлекает базовый HTTP URL и путь проекта GitLab из SSH/HTTP URL remote.
 */
export function parseGitlabOriginInfo(remoteUrl: string): { baseUrl: string; projectPath: string } | undefined {
	const raw = remoteUrl.trim();
	if (!raw) {
		return undefined;
	}
	const sshMatch = /^[^@]+@([^:]+):(.+)$/.exec(raw);
	if (sshMatch && !raw.startsWith('ssh://')) {
		const host = sshMatch[1];
		const projectPath = sshMatch[2].replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
		return projectPath ? { baseUrl: `http://${host}`, projectPath } : undefined;
	}
	try {
		const parsed = new URL(raw);
		const projectPath = parsed.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
		const protocol = parsed.protocol === 'https:' ? 'https:' : 'http:';
		return projectPath ? { baseUrl: `${protocol}//${parsed.host}`, projectPath } : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Извлекает путь проекта GitLab (например, `myorg/cfe/ext`) из SSH/HTTP URL remote.
 */
export function extractGitlabProjectPath(remoteUrl: string): string | undefined {
	return parseGitlabOriginInfo(remoteUrl)?.projectPath;
}

/**
 * Преобразует строку подключения 1С (`Srvr="...";Ref="...";`, `File="...";`, `/S ...`, `/F ...`, `host\base`, файловые пути)
 * в пару аргументов командной строки `1cv8`. Алгоритм синхронизирован с `mcp_1c_runtime_server.py`.
 */
export function parseIbConnectionArgs(raw: string): string[] {
	const trimmed = raw.trim();
	if (!trimmed) {
		return [];
	}

	const unquoted = trimmed.replace(/^"(.*)"$/, '$1').trim();

	const srvrMatch = /(?:^|;)\s*Srvr\s*=\s*"?([^";]+)"?/i.exec(trimmed);
	const refMatch = /(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?/i.exec(trimmed);
	if (srvrMatch && refMatch) {
		return ['/S', `${srvrMatch[1].trim()}\\${refMatch[1].trim()}`];
	}

	const fileMatch = /(?:^|;)\s*File\s*=\s*"?([^";]+)"?/i.exec(trimmed);
	if (fileMatch) {
		return ['/F', fileMatch[1].trim()];
	}

	if (/^(?:[A-Za-z]:[\\/]|\\\\)/.test(unquoted)) {
		return ['/F', unquoted];
	}

	const explicitWs = /^(\/([SF]))\s+(.+)$/i.exec(trimmed);
	if (explicitWs) {
		const flag = `/${explicitWs[2].toUpperCase()}`;
		const value = explicitWs[3].trim().replace(/^"(.*)"$/, '$1');
		return [flag, value];
	}

	const explicitQuoted = /^(\/([SF]))"([^"]*)"$/i.exec(trimmed);
	if (explicitQuoted) {
		return [`/${explicitQuoted[2].toUpperCase()}`, explicitQuoted[3]];
	}

	const compactFWin = /^\/F([A-Za-z]:[\\/].*|\\\\.*)$/i.exec(trimmed);
	if (compactFWin) {
		return ['/F', compactFWin[1]];
	}

	const compactFPosix = /^\/F(\/.*)$/.exec(trimmed);
	if (compactFPosix) {
		return ['/F', compactFPosix[1]];
	}

	const compactS = /^\/S([^\s\\/"']+\\[^\s\\/"']+)$/i.exec(trimmed);
	if (compactS) {
		return ['/S', compactS[1]];
	}

	if (unquoted.startsWith('/')) {
		return ['/F', unquoted];
	}

	if (unquoted.includes('\\') || unquoted.includes('/')) {
		return ['/S', unquoted];
	}

	return ['/F', unquoted];
}

function baseDesignerArgs(opts: IbConnectionOptions): string[] {
	const args = [
		'DESIGNER',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		...parseIbConnectionArgs(opts.connectionString),
	];
	if (opts.ibUser?.trim()) {
		args.push('/N', opts.ibUser.trim());
	}
	if (opts.ibPassword) {
		args.push('/P', opts.ibPassword);
	}
	return args;
}

/**
 * Формирует аргументы `1cv8 DESIGNER` для неинтерактивного обновления ИБ из Хранилища 1С.
 */
export function buildDesignerRepoUpdateArgs(opts: RepoUpdateOptions): string[] {
	const args = baseDesignerArgs(opts);
	args.push('/ConfigurationRepositoryF', opts.repoUrl.trim());
	if (opts.repoUser?.trim()) {
		args.push('/ConfigurationRepositoryN', opts.repoUser.trim());
	}
	if (opts.repoPassword) {
		args.push('/ConfigurationRepositoryP', opts.repoPassword);
	}
	args.push('/ConfigurationRepositoryUpdateCfg');
	if (opts.extensionName?.trim()) {
		args.push('-Extension', opts.extensionName.trim());
	}
	args.push('-force');
	args.push('/UpdateDBCfg');
	if (!opts.extensionName?.trim()) {
		args.push('-Server', '-Dynamic-');
	}
	if (opts.outLogPath?.trim()) {
		args.push('/Out', opts.outLogPath.trim());
	}
	return args;
}

/**
 * Формирует аргументы `1cv8 DESIGNER` для выгрузки конфигурации или расширения в XML.
 */
export function buildDesignerDumpXmlArgs(opts: DumpXmlOptions): string[] {
	const args = baseDesignerArgs(opts);
	args.push('/DumpConfigToFiles', opts.xmlDir);
	if (opts.extensionName?.trim()) {
		args.push('-Extension', opts.extensionName.trim());
	}
	if (opts.incremental) {
		args.push('-update', '-force');
	}
	if (opts.outLogPath?.trim()) {
		args.push('/Out', opts.outLogPath.trim());
	}
	return args;
}

/** Результат разбора ошибки исключительной блокировки ИБ из лога `1cv8 DESIGNER`. */
export interface ExclusiveLockAnalysis {
	readonly isExclusiveLock: boolean;
	readonly hasUpdateDbStage: boolean;
	readonly blockingApps: readonly string[];
	readonly onlyBackgroundJobs: boolean;
	readonly hasUserSessions: boolean;
}

const EXCLUSIVE_LOCK_RE = /Ошибка исключительной блокировки|База данных заблокирована|Exclusive lock|Database is locked/i;
const UPDATE_DB_STAGE_RE = /Обновление конфигурации базы данных|Обработка структуры базы данных|UpdateDBCfg|Database configuration update/i;
const BACKGROUND_JOB_APP_RE = /^(?:Фоновое задание|Background job|BackgroundJob)$/i;

/**
 * Разбирает лог `/Out` от `1cv8 DESIGNER` на предмет исключительной блокировки БД
 * и определяет, мешают ли только фоновые задания или также пользовательские сеансы.
 */
export function analyzeExclusiveLockFailure(logText: string): ExclusiveLockAnalysis {
	const isExclusiveLock = EXCLUSIVE_LOCK_RE.test(logText);
	const hasUpdateDbStage = UPDATE_DB_STAGE_RE.test(logText);
	if (!isExclusiveLock) {
		return {
			isExclusiveLock: false,
			hasUpdateDbStage,
			blockingApps: [],
			onlyBackgroundJobs: false,
			hasUserSessions: false,
		};
	}
	const blockingApps: string[] = [];
	const appRe = /(?:приложение|application)\s*:\s*([^;\r\n]+)/gi;
	let match: RegExpExecArray | null;
	while ((match = appRe.exec(logText)) !== null) {
		const app = match[1].trim();
		if (app) {
			blockingApps.push(app);
		}
	}
	const onlyBackgroundJobs =
		blockingApps.length > 0 && blockingApps.every((app) => BACKGROUND_JOB_APP_RE.test(app));
	const hasUserSessions = blockingApps.some((app) => !BACKGROUND_JOB_APP_RE.test(app));
	return {
		isExclusiveLock: true,
		hasUpdateDbStage,
		blockingApps,
		onlyBackgroundJobs,
		hasUserSessions,
	};
}

/**
 * Формирует аргументы `1cv8 DESIGNER` для загрузки XML в ИБ разработки и обновления конфигурации БД.
 */
export function buildDesignerLoadXmlArgs(
	opts: Omit<DumpXmlOptions, 'incremental'> & {
		files?: string[];
		sessionTerminate?: 'disable' | 'force';
	}
): string[] {
	const args = baseDesignerArgs(opts);
	args.push('/LoadConfigFromFiles', opts.xmlDir);
	if (opts.files && opts.files.length > 0) {
		args.push('-files', opts.files.join(','), '-Format', 'Hierarchical');
	}
	if (opts.extensionName?.trim()) {
		args.push('-Extension', opts.extensionName.trim());
	}
	args.push('/UpdateDBCfg');
	if (!opts.extensionName?.trim()) {
		args.push('-Server', '-Dynamic-');
	}
	if (opts.sessionTerminate === 'force') {
		args.push('-SessionTerminate', 'force');
	}
	if (opts.outLogPath?.trim()) {
		args.push('/Out', opts.outLogPath.trim());
	}
	return args;
}

/**
 * Формирует аргументы `1cv8 DESIGNER /UpdateDBCfg` (без повторной загрузки XML),
 * например для безопасного повтора после исключительной блокировки БД.
 */
export function buildDesignerUpdateDbOnlyArgs(
	opts: IbConnectionOptions & {
		extensionName?: string;
		outLogPath?: string;
		sessionTerminate?: 'disable' | 'force';
	}
): string[] {
	const args = baseDesignerArgs(opts);
	args.push('/UpdateDBCfg');
	if (opts.extensionName?.trim()) {
		args.push('-Extension', opts.extensionName.trim());
	} else {
		args.push('-Server', '-Dynamic-');
	}
	if (opts.sessionTerminate === 'force') {
		args.push('-SessionTerminate', 'force');
	}
	if (opts.outLogPath?.trim()) {
		args.push('/Out', opts.outLogPath.trim());
	}
	return args;
}

/** Сохранённый отпечаток исходников проекта 1C:EDT для быстрого пропуска экспорта/загрузки. */
export interface EdtFingerprintRecord {
	readonly fingerprint: string;
	readonly connectionKey: string;
	readonly updatedAt: string;
}

const EDT_IGNORED_DIRS = new Set(['.git', '.settings', 'build', 'node_modules', '.metadata']);

/** Канонический ключ строки подключения ИБ для инвалидации кэша при смене базы. */
export function normalizeConnectionKey(connectionString: string): string {
	try {
		return parseIbConnectionArgs(connectionString).join(' ').trim().toLowerCase();
	} catch {
		return connectionString.trim().toLowerCase();
	}
}

/**
 * Вычисляет быстрый отпечаток исходников EDT (`stat`: `relPath|size|mtimeMs`, без чтения тел файлов).
 * Выполняется за единицы миллисекунд на проектах уровня `DEMOAI27` без запуска JVM `1cedtcli`.
 */
export function computeEdtSourceFingerprint(edtDir: string): string {
	if (!edtDir || !fssync.existsSync(edtDir)) {
		return '';
	}
	const entries: string[] = [];
	const pushFile = (fullPath: string): void => {
		try {
			const stat = fssync.statSync(fullPath);
			if (!stat.isFile()) {
				return;
			}
			const rel = path.relative(edtDir, fullPath).replace(/\\/g, '/');
			entries.push(`${rel}|${stat.size}|${Math.trunc(stat.mtimeMs)}`);
		} catch {
			// skip transient/unreadable entry
		}
	};

	const walk = (dir: string): void => {
		let dirItems: fssync.Dirent[];
		try {
			dirItems = fssync.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const item of dirItems) {
			if (EDT_IGNORED_DIRS.has(item.name)) {
				continue;
			}
			const full = path.join(dir, item.name);
			if (item.isDirectory()) {
				walk(full);
			} else if (item.isFile()) {
				pushFile(full);
			}
		}
	};

	const srcDir = path.join(edtDir, 'src');
	if (fssync.existsSync(srcDir)) {
		walk(srcDir);
		const pmfPath = path.join(edtDir, 'DT-INF', 'PROJECT.PMF');
		if (fssync.existsSync(pmfPath)) {
			pushFile(pmfPath);
		}
	} else {
		walk(edtDir);
	}

	if (entries.length === 0) {
		return '';
	}
	entries.sort();
	return crypto.createHash('sha256').update(entries.join('\n'), 'utf8').digest('hex');
}

/**
 * Проверяет, совпадает ли текущий отпечаток исходников EDT и целевая ИБ с последним успешным обновлением.
 */
export function isEdtFingerprintMatch(
	saved: Partial<EdtFingerprintRecord> | undefined,
	currentFingerprint: string,
	connectionString: string
): boolean {
	if (!saved || !currentFingerprint) {
		return false;
	}
	if (saved.fingerprint !== currentFingerprint) {
		return false;
	}
	return saved.connectionKey === normalizeConnectionKey(connectionString);
}

/**
 * Формирует аргументы `1cedtcli export` для выгрузки проекта 1C:EDT в XML-файлы конфигуратора.
 */
export function buildEdtExportArgs(opts: {
	edtWorkspaceDir: string;
	edtProjectName: string;
	xmlDir: string;
}): string[] {
	return [
		'-data',
		opts.edtWorkspaceDir,
		'-command',
		'export',
		'--project-name',
		opts.edtProjectName,
		'--configuration-files',
		opts.xmlDir,
	];
}

/**
 * Формирует аргументы `1cedtcli import` для конвертации XML в проект 1C:EDT.
 */
export function buildEdtImportArgs(opts: EdtImportOptions): string[] {
	const args = [
		'-data',
		opts.edtWorkspaceDir,
		'-command',
		'import',
		'--configuration-files',
		opts.xmlDir,
		'--project',
		opts.edtProjectDir,
	];
	if (opts.version?.trim()) {
		args.push('--version', opts.version.trim());
	}
	if (opts.baseProjectName?.trim()) {
		args.push('--base-project-name', opts.baseProjectName.trim());
	}
	return args;
}

/**
 * Читает имя проекта Eclipse/EDT из `.project`.
 */
export function readEdtProjectName(edtProjectDir: string): string {
	const projectFile = path.join(edtProjectDir, '.project');
	if (fssync.existsSync(projectFile)) {
		try {
			const content = fssync.readFileSync(projectFile, 'utf8');
			const m = /<name>\s*([^<]+?)\s*<\/name>/i.exec(content);
			if (m?.[1]?.trim()) {
				return m[1].trim();
			}
		} catch {
			// Возвращаем имя каталога ниже
		}
	}
	return path.basename(edtProjectDir);
}

/**
 * Возвращает уникальный ключ SecretStorage, привязанный к корню проекта,
 * чтобы разные проекты (кдм, гмф, фдм) не перезаписывали пароли друг друга.
 */
export function projectSecretKey(baseKey: string, projectRoot: string): string {
	const normalized = path.resolve(projectRoot).replace(/\\/g, '/').toLowerCase();
	const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
	return `${baseKey}.${hash}`;
}

/**
 * Маскирует секреты (пароли) в строке лога.
 */
export function maskSecrets(text: string, secrets: readonly (string | undefined)[]): string {
	let masked = text;
	for (const secret of secrets) {
		if (secret && secret.length > 0) {
			masked = masked.split(secret).join('***');
		}
	}
	return masked;
}

/**
 * Генерирует рабочий `.gitlab-ci.yml` для Windows GitLab Runner (PowerShell, без executor),
 * с инкрементальным кешем XML, staging-импортом `1cedtcli` и пушем в `1C-REP`.
 */
export function generateGitlabSyncYaml(cfg: GitlabSyncConfig): string {
	const branch = cfg.targetBranch?.trim() || '1C-REP';
	const tag = cfg.runnerTag?.trim() || '1c-windows';
	const scope = cfg.scope ?? 'ext';
	const incremental = cfg.incremental !== false ? 'true' : 'false';
	const onecBin = cfg.onecBin?.trim() || '1cv8.exe';
	const edtCli = cfg.edtCli?.trim() || '1cedtcli.exe';
	const ibConn = cfg.ibConnection?.trim() || 'Srvr="127.0.0.1";Ref="MyBase-STR";';
	const ibUser = cfg.ibUser?.trim() || '';
	const repoCfg = cfg.repoCfgUrl?.trim() || '';
	const repoExt = cfg.repoExtUrl?.trim() || '';
	const extName = cfg.repoExtName?.trim() || 'ОсновноеРасширение';
	const extNameB64 = Buffer.from(extName, 'utf8').toString('base64');
	const repoUser = cfg.repoUser?.trim() || '';
	const cfgEdt = cfg.cfgEdtDir?.trim() || './MyConfig';
	const extEdt = cfg.extEdtDir?.trim() || './MyConfig.Extension';
	const baseProjName = cfg.baseProjectName?.trim() || 'MyConfig';
	const cacheRoot = cfg.cacheRoot?.trim() || 'C:\\1c-sync-cache';
	const triggerProjects = (cfg.triggerProjects ?? []).map(p => p.trim()).filter(Boolean);
	const triggerBranch = cfg.triggerBranch?.trim() || 'main';
	const stagesBlock = triggerProjects.length > 0
		? `stages:\n  - sync_1c_rep\n  - trigger_extensions`
		: `stages:\n  - sync_1c_rep`;
	const triggerJobsBlock = triggerProjects
		.map((proj, idx) => {
			const jobName = triggerProjects.length === 1 ? 'trigger_ext_sync' : `trigger_ext_sync_${idx + 1}`;
			return `
${jobName}:
  stage: trigger_extensions
  needs:
    - sync_from_1c_repository
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule"
    - if: $CI_PIPELINE_SOURCE == "web"
    - if: $CI_PIPELINE_SOURCE == "api"
    - if: $CI_PIPELINE_SOURCE == "pipeline"
  trigger:
    project: ${proj}
    branch: ${triggerBranch}
    strategy: depend
    forward:
      yaml_variables: false
      pipeline_variables: false`;
		})
		.join('\n');

	return `# Автоматически сгенерировано расширением 1C-AGY Tools (Windows PowerShell GitLab Runner)
# В GitLab -> Settings -> CI/CD -> Variables (Masked) задайте:
#   SYNC_IB_PASS    - пароль администратора ИБ
#   SYNC_REPO_PASS  - пароль пользователя Хранилища 1С
#   GIT_PUSH_TOKEN  - (опционально) токен с правом write_repository для HTTP push в 1C-REP

${stagesBlock}

variables:
  SYNC_TARGET_BRANCH: "${branch}"
  SYNC_SCOPE: "${scope}"
  SYNC_INCREMENTAL: "${incremental}"
  ONEC_BIN_PATH: '${onecBin}'
  EDT_CLI_PATH: '${edtCli}'
  SYNC_IB_CONNECTION: '${ibConn}'
  SYNC_IB_USER: "${ibUser}"
  SYNC_REPO_CFG_URL: "${repoCfg}"
  SYNC_REPO_EXT_URL: "${repoExt}"
  SYNC_REPO_EXT_NAME: "${extName}"
  SYNC_REPO_EXT_NAME_B64: "${extNameB64}"
  SYNC_REPO_USER: "${repoUser}"
  SYNC_CFG_EDT_DIR: "${cfgEdt}"
  SYNC_EXT_EDT_DIR: "${extEdt}"
  SYNC_BASE_EDT_NAME: "${baseProjName}"
  SYNC_CACHE_ROOT: '${cacheRoot}'

sync_from_1c_repository:
  stage: sync_1c_rep
  tags:
    - ${tag}
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule"
    - if: $CI_PIPELINE_SOURCE == "web"
    - if: $CI_PIPELINE_SOURCE == "api"
    - if: $CI_PIPELINE_SOURCE == "pipeline"
  script:
    - |
      $ErrorActionPreference = "Continue"
      if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
        $PSNativeCommandUseErrorActionPreference = $false
      }
      function Resolve-1cv8([string]$p) {
        if ($p -match '1cv8(\\.exe)?$') { return $p }
        return (Join-Path $p "1cv8.exe")
      }
      function Parse-IbArgs([string]$raw) {
        if ($raw -match 'Srvr\\s*=\\s*"?([^";]+)"?.*Ref\\s*=\\s*"?([^";]+)"?') {
          return @("/S", "$($Matches[1])\\$($Matches[2])")
        }
        return @("/S", $raw)
      }
      function Invoke-1cv8([string]$bin1c, [string[]]$argList, [string]$logFile) {
        $fullArgs = $argList + @("/Out", $logFile)
        $proc = Start-Process -FilePath $bin1c -ArgumentList $fullArgs -Wait -PassThru -NoNewWindow
        if (Test-Path $logFile) {
          $bytes = [System.IO.File]::ReadAllBytes($logFile)
          $txt = [System.Text.Encoding]::GetEncoding(866).GetString($bytes)
          Write-Host $txt
        }
        return $proc.ExitCode
      }
      function Invoke-SyncTarget([string]$repoUrl, [string]$extName, [string]$xmlDir, [string]$edtRelDir, [string]$baseName) {
        $bin1c = Resolve-1cv8 $env:ONEC_BIN_PATH
        $edtCli = $env:EDT_CLI_PATH
        $ibArgs = @("DESIGNER", "/DisableStartupDialogs", "/DisableStartupMessages", "/DisableSplash") + (Parse-IbArgs $env:SYNC_IB_CONNECTION)
        if ($env:SYNC_IB_USER) { $ibArgs += @("/N", $env:SYNC_IB_USER) }
        if ($env:SYNC_IB_PASS) { $ibArgs += @("/P", $env:SYNC_IB_PASS) }

        New-Item -ItemType Directory -Force -Path $xmlDir | Out-Null
        if ($repoUrl) {
          $updArgs = $ibArgs + @("/ConfigurationRepositoryF", $repoUrl)
          if ($env:SYNC_REPO_USER) { $updArgs += @("/ConfigurationRepositoryN", $env:SYNC_REPO_USER) }
          if ($env:SYNC_REPO_PASS) { $updArgs += @("/ConfigurationRepositoryP", $env:SYNC_REPO_PASS) }
          $updArgs += @("/ConfigurationRepositoryUpdateCfg")
          if ($extName) { $updArgs += @("-Extension", $extName) }
          $updArgs += @("-force", "/UpdateDBCfg")
          if (-not $extName) { $updArgs += @("-Server", "-Dynamic-") }
          $updLog = Join-Path $xmlDir "repo-update.log"
          $code = Invoke-1cv8 $bin1c $updArgs $updLog
          if ($code -ne 0) { throw "1cv8 UpdateCfg failed ($code)" }
        }

        $dumpInfo = Join-Path $xmlDir "ConfigDumpInfo.xml"
        $beforeHash = if (Test-Path $dumpInfo) { (Get-FileHash $dumpInfo -Algorithm SHA256).Hash } else { "" }
        $dumpArgs = $ibArgs + @("/DumpConfigToFiles", $xmlDir)
        if ($extName) { $dumpArgs += @("-Extension", $extName) }
        if ($env:SYNC_INCREMENTAL -eq "true" -and $beforeHash) { $dumpArgs += @("-update", "-force") }
        $dumpLog = Join-Path $xmlDir "dump-xml.log"
        $code = Invoke-1cv8 $bin1c $dumpArgs $dumpLog
        if ($code -ne 0) { throw "1cv8 DumpConfigToFiles failed ($code)" }

        $afterHash = if (Test-Path $dumpInfo) { (Get-FileHash $dumpInfo -Algorithm SHA256).Hash } else { "" }
        $edtDir = (Resolve-Path -LiteralPath ".").Path | Join-Path -ChildPath $edtRelDir
        if ($env:SYNC_INCREMENTAL -eq "true" -and $beforeHash -and ($beforeHash -eq $afterHash) -and (Test-Path (Join-Path $edtDir ".project"))) {
          Write-Host "XML unchanged ($edtRelDir) - skipping 1cedtcli import."
          return
        }

        $wsDir = Join-Path $env:SYNC_CACHE_ROOT "edt-workspace"
        New-Item -ItemType Directory -Force -Path $wsDir | Out-Null
        $projName = Split-Path $edtDir -Leaf
        $stgName = "$($projName)_ci_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())"
        $stgDir = Join-Path (Join-Path $env:SYNC_CACHE_ROOT "staging") $stgName
        if (Test-Path $stgDir) { Remove-Item -Recurse -Force $stgDir }
        New-Item -ItemType Directory -Force -Path (Split-Path $stgDir -Parent) | Out-Null

        $impArgs = @("-data", $wsDir, "-command", "import", "--configuration-files", $xmlDir, "--project", $stgDir)
        if ($baseName) { $impArgs += @("--base-project-name", $baseName) }
        & $edtCli @impArgs
        if ($LASTEXITCODE -ne 0) { throw "1cedtcli import failed ($LASTEXITCODE)" }

        New-Item -ItemType Directory -Force -Path $edtDir | Out-Null
        foreach ($sub in @("src", "DT-INF")) {
          $from = Join-Path $stgDir $sub
          $to = Join-Path $edtDir $sub
          if (Test-Path $from) {
            if (Test-Path $to) { Remove-Item -Recurse -Force $to }
            Copy-Item -Recurse -Force $from $to
          }
        }
        & $edtCli -data $wsDir -command delete -y true $stgName | Out-Null
        Remove-Item -Recurse -Force $stgDir -ErrorAction SilentlyContinue
        if (-not $extName -and (Test-Path (Join-Path $edtDir ".project"))) {
          & $edtCli -data $wsDir -command import --project $edtDir | Out-Null
        }
      }

      git config user.name "1C-AGY Sync Bot"
      git config user.email "sync-bot@local"
      git fetch origin $env:SYNC_TARGET_BRANCH
      git checkout -B $env:SYNC_TARGET_BRANCH
      if ($LASTEXITCODE -ne 0) { throw "git checkout failed ($LASTEXITCODE)" }

      $extNameResolved = if ($env:SYNC_REPO_EXT_NAME_B64) {
        [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SYNC_REPO_EXT_NAME_B64))
      } else {
        $env:SYNC_REPO_EXT_NAME
      }
      $projCache = Join-Path $env:SYNC_CACHE_ROOT $env:CI_PROJECT_NAME
      if ($env:SYNC_SCOPE -eq "both" -or $env:SYNC_SCOPE -eq "cfg") {
        Invoke-SyncTarget $env:SYNC_REPO_CFG_URL "" (Join-Path $projCache "xml-cfg") $env:SYNC_CFG_EDT_DIR ""
      }
      if (($env:SYNC_SCOPE -eq "both" -or $env:SYNC_SCOPE -eq "ext") -and $extNameResolved) {
        Invoke-SyncTarget $env:SYNC_REPO_EXT_URL $extNameResolved (Join-Path $projCache "xml-ext") $env:SYNC_EXT_EDT_DIR $env:SYNC_BASE_EDT_NAME
      }

      git add -A
      git diff --cached --quiet
      if ($LASTEXITCODE -ne 0) {
        git commit -m "chore($env:SYNC_TARGET_BRANCH): sync from 1C configuration repository"
        if ($LASTEXITCODE -ne 0) { throw "git commit failed ($LASTEXITCODE)" }
        if ($env:GIT_PUSH_TOKEN) {
          $proto = if ($env:CI_REPOSITORY_URL -match '^(https?)://') { $Matches[1] } else { "http" }
          $pushUrl = $env:CI_REPOSITORY_URL -replace '^https?://[^@]*@?', "$($proto)://gitlab-ci-token:$($env:GIT_PUSH_TOKEN)@"
          git push $pushUrl $env:SYNC_TARGET_BRANCH
        } else {
          git push -u origin $env:SYNC_TARGET_BRANCH
        }
        if ($LASTEXITCODE -ne 0) { throw "git push failed ($LASTEXITCODE)" }
      } else {
        Write-Host "No changes to commit into $env:SYNC_TARGET_BRANCH."
      }
${triggerJobsBlock}`;
}
