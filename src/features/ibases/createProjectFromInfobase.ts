/**
 * Нативный мастер создания проекта 1C:EDT (и опционально расширений CFE) из информационной базы.
 *
 * Последовательность шагов:
 * 1. Выбор ИБ и проверка `assertSafeInfobaseOperation` (блокировка `DEMOAI27-STR`).
 * 2. Выбор режима расположения (`newWorkspace` / `existingWorkspace`), имени проекта и расширений CFE.
 * 3. Проверка конфликтов на диске и в `.metadata/`, отвязка старых регистраций (`1cedtcli -command delete`).
 * 4. Запрос/чтение учётных данных (пароль хранится только в `SecretStorage`).
 * 5. Выгрузка конфигурации в XML (`ibcmd` для файловой ИБ или `1cv8 DESIGNER /DumpConfigToFiles`).
 * 6. Импорт XML в рабочую область 1C:EDT (`1cedtcli -data <workspaceDir> -command import`).
 * 7. Сохранение привязки в `.agt/infobase-links.json` (в Workspace, основном проекте и CFE) + пароля в `SecretStorage`.
 * 8. Прогрев `.agt/metadata-index/v1/` и финальные действия (окно VS Code / 1C:EDT / Сравнение).
 *
 * @module createProjectFromInfobase
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { COMPARE_OPEN_COMMAND, type CompareOpenArgs } from '../../shared/compareCommandContract';
import { readInfobases, type InfobaseEntry } from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { PLATFORM_PATH_SETTING_TITLE } from '../../shared/runtime/platformLocator';
import { invalidateProjectLayoutsContaining } from '../../shared/workspace/layoutScanner';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import {
	createEdtStagingDir,
	edtEditorTaskDefinition,
	isProjectRegistered,
	readEdtSettings,
	resolveEdt,
} from '../edt/edtCliEngine';
import { clearMetadataSolutionRootCache } from '../metadata/metadataCatalogTree';
import { getOrCreateWorkspaceMetadataIndex } from '../metadata/workspaceMetadataIndexHost';
import {
	isClosedEdtProjectDeleteError,
	isEdtProjectMissingError,
	materializeMinimalEdtProjectStub,
	resolveRegisteredEdtProjectLocation,
} from '../projects/projectRemovalCore';
import { clearProjectSolutionsModelCache } from '../projects/projectSolutionsModel';
import { buildEdtImportArgs, parseIbConnectionArgs, readEdtProjectName } from '../repoSync/repoSyncCore';
import { createPlatformTask } from '../tasks/platformTask';
import {
	isValidEdtWorkspaceDir,
	planEdtWorkspaceCreate,
	resolveWizardInfobaseLinkTargets,
	sanitizeEdtProjectName,
	type EdtCreateWorkspaceMode,
	type EdtWorkspaceCreatePlan,
	type ProjectDeploymentLayout,
} from './edtWorkspaceLayout';
import { generateIgnoreFileContent, parseAndMergeDotEnv } from '../agy/agyCore';
import {
	HEAVY_IB_DUMP_TIMEOUT_MS,
	buildDesignerDumpAllExtensionsArgs,
	buildDesignerListExtensionsArgs,
	buildIbcmdListExtensionsArgs,
	extensionListCacheKey,
	findDumpedExtensionDir,
	formatDumpConfigFailure,
	formatElapsedDuration,
	parseInfobaseExtensionsOutput,
	toEdtShortRuntimeVersion,
	type EdtExtensionsImportPlan,
	type ExtensionImportSpec,
} from './infobaseExtensionsCore';
import {
	assertSafeInfobaseOperation,
	storeInfobasePassword,
	upsertInfobaseLink,
} from './infobaseLinksStore';
import {
	prepareNativeEdtCli,
	resolveOrPromptIbCredentials,
	resolvePlatformBinaryForIb,
	run1cv8WithVersionRetry,
	runNativeProcess,
	type IbCredentials,
} from './infobaseNativeOps';

const log = logger.scope('ibases');

export interface ImportProgressEvent {
	readonly phase: string;
	readonly message: string;
	readonly percent?: number;
}

export interface ListInfobaseExtensionsResult {
	readonly ok: boolean;
	readonly extensions: string[];
	readonly source: 'cache' | 'ibcmd' | '1cv8';
	readonly durationMs: number;
	readonly error?: string;
	readonly authError?: boolean;
}

export interface CreateProjectFromInfobaseRequest {
	readonly entry: Pick<InfobaseEntry, 'id' | 'name' | 'connect' | 'version'> & { ibUser?: string };
	readonly creds: IbCredentials;
	readonly mode: EdtCreateWorkspaceMode;
	readonly deploymentLayout?: ProjectDeploymentLayout;
	readonly baseDir: string;
	readonly workspaceName?: string;
	readonly projectName: string;
	readonly extensionSpecs?: readonly ExtensionImportSpec[];
	readonly platformVersion?: string;
	readonly bindInfobaseAfterImport?: boolean;
	readonly createStarterEnv?: boolean;
	readonly allowOverwrite?: boolean;
	readonly preferIbcmd?: boolean;
	readonly savePassword?: boolean;
	readonly context?: vscode.ExtensionContext;
	readonly token?: vscode.CancellationToken;
	readonly onProgress?: (event: ImportProgressEvent) => void;
}

export interface CreateProjectFromInfobaseResult {
	readonly ok: boolean;
	readonly cancelled?: boolean;
	readonly workspaceDir?: string;
	readonly projectDir?: string;
	readonly projectName?: string;
	readonly importedExtensions: string[];
	readonly failedExtensions: Array<{ readonly extName: string; readonly error: string }>;
	readonly error?: string;
}

export interface ImportExtensionsFromInfobaseRequest {
	readonly entry: Pick<InfobaseEntry, 'id' | 'name' | 'connect' | 'version'> & { ibUser?: string };
	readonly creds: IbCredentials;
	readonly plan: EdtExtensionsImportPlan;
	readonly platformVersion?: string;
	readonly allowOverwrite?: boolean;
	readonly refreshMetadataAfterImport?: boolean;
	readonly preferIbcmd?: boolean;
	readonly savePassword?: boolean;
	readonly context?: vscode.ExtensionContext;
	readonly token?: vscode.CancellationToken;
	readonly onProgress?: (event: ImportProgressEvent) => void;
}

export interface ImportExtensionsFromInfobaseResult {
	readonly ok: boolean;
	readonly cancelled?: boolean;
	readonly edtWorkspaceDir?: string;
	readonly importedExtensions: Array<{ readonly extName: string; readonly projectName: string; readonly projectDir: string }>;
	readonly failedExtensions: Array<{ readonly extName: string; readonly error: string }>;
	readonly error?: string;
}

const EXT_LIST_CACHE_TTL_MS = 5 * 60_000;
const extensionListCache = new Map<string, { fetchedAt: number; extensions: string[] }>();

/** Сбрасывает in-memory кэш списков расширений ИБ. */
export function clearInfobaseExtensionsCache(): void {
	extensionListCache.clear();
}

function isAuthErrorOutput(output: string): boolean {
	const lower = output.toLowerCase();
	return (
		lower.includes('аутентификаци') ||
		lower.includes('имя или пароль') ||
		lower.includes('пароль') && lower.includes('невер') ||
		lower.includes('authentication') ||
		lower.includes('invalid user') ||
		lower.includes('access denied') ||
		lower.includes('недостаточно прав')
	);
}

/**
 * Получает список расширений конфигурации из ИБ:
 * - кэш в памяти на 5 минут по `(connect, platformVersion)`;
 * - для файловой ИБ: быстрый путь `ibcmd extension list --db-path=...`, с fallback на `1cv8`;
 * - штатный путь платформы/1C:EDT: `1cv8 DESIGNER /DumpDBCfgList -AllExtensions /Out <log>`
 *   с автоповтором при несоответствии версии клиента и сервера.
 */
export async function listInfobaseExtensions(options: {
	readonly entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version'>;
	readonly creds?: IbCredentials;
	readonly platformVersion?: string;
	readonly forceRefresh?: boolean;
	readonly token?: vscode.CancellationToken;
}): Promise<ListInfobaseExtensionsResult> {
	const startedAt = Date.now();
	try {
		assertSafeInfobaseOperation(options.entry.connect);
	} catch (err) {
		return {
			ok: false,
			extensions: [],
			source: '1cv8',
			durationMs: Date.now() - startedAt,
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const requestedVersion = options.platformVersion?.trim() || options.entry.version;
	const cacheKey = extensionListCacheKey(options.entry.connect, requestedVersion);
	if (!options.forceRefresh) {
		const cached = extensionListCache.get(cacheKey);
		if (cached && Date.now() - cached.fetchedAt < EXT_LIST_CACHE_TTL_MS) {
			return {
				ok: true,
				extensions: [...cached.extensions],
				source: 'cache',
				durationMs: Date.now() - startedAt,
			};
		}
	}

	const creds: IbCredentials = options.creds ?? { user: '', password: '' };
	const fileDbDir = extractFileIbDirectory(options.entry.connect);
	const ibcmdBin = fileDbDir
		? resolvePlatformBinaryForIb('ibcmd', requestedVersion, undefined, options.platformVersion)
		: undefined;

	if (ibcmdBin && fileDbDir) {
		const ibcmdRes = await runNativeProcess({
			binary: ibcmdBin,
			args: buildIbcmdListExtensionsArgs({ dbPath: fileDbDir, creds }),
			timeoutMs: 60_000,
			token: options.token,
			secretsToMask: [creds.password],
		});
		if (ibcmdRes.cancelled) {
			return {
				ok: false,
				extensions: [],
				source: 'ibcmd',
				durationMs: Date.now() - startedAt,
				error: 'Загрузка списка расширений отменена.',
			};
		}
		if (ibcmdRes.ok) {
			const parsed = parseInfobaseExtensionsOutput(ibcmdRes.output);
			extensionListCache.set(cacheKey, { fetchedAt: Date.now(), extensions: parsed });
			return {
				ok: true,
				extensions: parsed,
				source: 'ibcmd',
				durationMs: Date.now() - startedAt,
			};
		}
		log.warn(`ibcmd extension list не удался (код ${ibcmdRes.exitCode}), fallback на 1cv8: ${ibcmdRes.output}`);
	}

	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', requestedVersion, undefined, options.platformVersion);
	if (!bin1cv8) {
		return {
			ok: false,
			extensions: [],
			source: '1cv8',
			durationMs: Date.now() - startedAt,
			error: `Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`,
		};
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-ext-list-'));
	const logPath = path.join(tmpDir, 'extensions.log');
	try {
		const res = await run1cv8WithVersionRetry({
			binary: bin1cv8,
			args: buildDesignerListExtensionsArgs({
				connect: options.entry.connect,
				creds,
				outLogPath: logPath,
			}),
			timeoutMs: 120_000,
			token: options.token,
			outLogPath: logPath,
			secretsToMask: [creds.password],
		});
		if (!res.ok) {
			return {
				ok: false,
				extensions: [],
				source: '1cv8',
				durationMs: Date.now() - startedAt,
				authError: isAuthErrorOutput(res.output),
				error: res.cancelled
					? 'Загрузка списка расширений отменена.'
					: res.output || `1cv8 /DumpDBCfgList завершился с кодом ${res.exitCode}.`,
			};
		}
		let rawList = res.output;
		if (fssync.existsSync(logPath)) {
			try {
				rawList = await fs.readFile(logPath, 'utf8');
			} catch {
				// fallback to combined stdout/stderr/log from runNativeProcess
			}
		}
		const extensions = parseInfobaseExtensionsOutput(rawList);
		extensionListCache.set(cacheKey, { fetchedAt: Date.now(), extensions });
		return {
			ok: true,
			extensions,
			source: '1cv8',
			durationMs: Date.now() - startedAt,
		};
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

export interface CreateProjectFromInfobaseOptions {
	readonly entry?: Pick<InfobaseEntry, 'id' | 'name' | 'connect' | 'version'> & { ibUser?: string };
	readonly context?: vscode.ExtensionContext;
	readonly targetDir?: string;
	readonly mode?: EdtCreateWorkspaceMode;
	readonly workspaceDir?: string;
	readonly projectName?: string;
	readonly extensionNames?: readonly string[];
	readonly preferIbcmd?: boolean;
}

/**
 * Извлекает путь к каталогу файловой ИБ, если строка подключения указывает на `File="..."`.
 */
export function extractFileIbDirectory(connect: string): string | undefined {
	const fileMatch = /File\s*=\s*"([^"]+)"/i.exec(connect);
	if (fileMatch?.[1]?.trim()) {
		return fileMatch[1].trim();
	}
	const args = parseIbConnectionArgs(connect);
	if (args[0] === '/F' && args[1]) {
		return args[1].trim();
	}
	return undefined;
}

/**
 * Формирует аргументы `ibcmd infobase config export` для автономной выгрузки XML из файловой ИБ.
 */
export function buildIbcmdExportXmlArgs(options: {
	readonly dbPath: string;
	readonly xmlDir: string;
	readonly creds?: IbCredentials;
	readonly extensionName?: string;
}): string[] {
	const args = ['infobase', 'config', 'export', `--db-path=${options.dbPath}`];
	if (options.creds?.user) {
		args.push(`--user=${options.creds.user}`);
		if (options.creds.password) {
			args.push(`--password=${options.creds.password}`);
		}
	}
	if (options.extensionName?.trim()) {
		args.push(`--extension=${options.extensionName.trim()}`);
	}
	args.push(options.xmlDir);
	return args;
}

function validateProjectNameInput(value: string): string | undefined {
	const trimmed = value.trim();
	if (!trimmed) {
		return 'Укажите имя проекта';
	}
	if (trimmed === '.' || trimmed === '..' || trimmed.includes('..') || /[\\/]/.test(trimmed)) {
		return 'Имя проекта не должно содержать разделители пути или «..»';
	}
	if (/[<>:"|?*]/.test(trimmed)) {
		return 'Имя проекта содержит недопустимые символы';
	}
	return undefined;
}

async function pickInfobaseForWizard(
	initial?: CreateProjectFromInfobaseOptions['entry']
): Promise<(Pick<InfobaseEntry, 'id' | 'name' | 'connect' | 'version'> & { ibUser?: string }) | undefined> {
	if (initial) {
		return initial;
	}
	const entries = readInfobases();
	const items: Array<vscode.QuickPickItem & { entry?: InfobaseEntry }> = entries.map((e) => ({
		label: e.name,
		description: e.connect,
		detail: e.folder === '/' ? undefined : e.folder,
		entry: e,
	}));
	items.push({
		label: '$(edit) Указать строку подключения вручную…',
		description: 'Srvr="...";Ref="..."; или File="...";',
	});

	const picked = await vscode.window.showQuickPick(items, {
		title: 'Создать проект 1C:EDT из информационной базы',
		placeHolder: 'Выберите информационную базу',
		matchOnDescription: true,
	});
	if (!picked) {
		return undefined;
	}
	if (picked.entry) {
		return picked.entry;
	}
	const connect = await vscode.window.showInputBox({
		title: 'Строка подключения к ИБ',
		prompt: 'Например: Srvr="127.0.0.1";Ref="DEMOAI27"; или File="C:\\Bases\\Demo";',
	});
	if (!connect?.trim()) {
		return undefined;
	}
	const name = await vscode.window.showInputBox({
		title: 'Имя информационной базы / проекта',
		value: 'NewEdtProject',
	});
	if (!name?.trim()) {
		return undefined;
	}
	return { name: name.trim(), connect: connect.trim() };
}

async function pickWorkspaceModeAndDirs(
	entry: Pick<InfobaseEntry, 'name'>,
	options: CreateProjectFromInfobaseOptions
): Promise<
	| {
			readonly mode: EdtCreateWorkspaceMode;
			readonly baseDir: string;
			readonly workspaceName?: string;
			readonly projectName: string;
	  }
	| undefined
> {
	const defaultProjectName = sanitizeEdtProjectName(options.projectName?.trim() || entry.name);

	if (options.workspaceDir?.trim()) {
		const wsResolved = path.resolve(options.workspaceDir.trim());
		const mode = options.mode ?? 'existingWorkspace';
		if (mode === 'newWorkspace') {
			return {
				mode: 'newWorkspace',
				baseDir: path.dirname(wsResolved),
				workspaceName: path.basename(wsResolved),
				projectName: defaultProjectName,
			};
		}
		return {
			mode: 'existingWorkspace',
			baseDir: wsResolved,
			projectName: defaultProjectName,
		};
	}

	if (options.targetDir?.trim()) {
		const targetResolved = path.resolve(options.targetDir.trim());
		if (options.mode === 'existingWorkspace') {
			return {
				mode: 'existingWorkspace',
				baseDir: targetResolved,
				projectName: defaultProjectName,
			};
		}
		const projName = sanitizeEdtProjectName(options.projectName?.trim() || path.basename(targetResolved));
		return {
			mode: 'newWorkspace',
			baseDir: path.dirname(targetResolved),
			workspaceName: path.basename(targetResolved),
			projectName: projName,
		};
	}

	let mode: EdtCreateWorkspaceMode | undefined = options.mode;
	if (!mode) {
		const modePick = await vscode.window.showQuickPick<
			vscode.QuickPickItem & { readonly mode: EdtCreateWorkspaceMode }
		>(
			[
				{
					label: '$(folder-library) Новая рабочая область EDT (рекомендуется)',
					description: 'Создаст <Папка>/<Имя>/<ИмяПроекта> и .metadata/ рабочей области',
					detail: '1C:EDT откроет конфигурацию и расширения сразу без ручного импорта',
					mode: 'newWorkspace',
				},
				{
					label: '$(folder-opened) Добавить в существующую рабочую область EDT',
					description: 'Создаст <Workspace>/<ИмяПроекта> внутри выбранного каталога с .metadata/',
					mode: 'existingWorkspace',
				},
			],
			{
				title: `Расположение проекта 1C:EDT для «${entry.name}»`,
				placeHolder: 'Выберите способ создания рабочей области 1C:EDT',
			}
		);
		if (!modePick) {
			return undefined;
		}
		mode = modePick.mode;
	}

	if (mode === 'newWorkspace') {
		const pickedParent = await vscode.window.showOpenDialog({
			title: `Выберите родительский каталог для новой рабочей области «${entry.name}»`,
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			openLabel: 'Выбрать папку',
		});
		if (!pickedParent?.[0]) {
			return undefined;
		}
		const baseDir = pickedParent[0].fsPath;
		const inputName = await vscode.window.showInputBox({
			title: 'Имя рабочей области и проекта 1C:EDT',
			prompt: `Будет создана рабочая область ${path.join(baseDir, '<Имя>')} и проект внутри неё`,
			value: defaultProjectName,
			validateInput: validateProjectNameInput,
		});
		if (!inputName?.trim()) {
			return undefined;
		}
		const cleanName = sanitizeEdtProjectName(inputName.trim(), defaultProjectName);
		return {
			mode: 'newWorkspace',
			baseDir,
			workspaceName: cleanName,
			projectName: cleanName,
		};
	}

	const pickedWorkspace = await vscode.window.showOpenDialog({
		title: `Выберите существующую рабочую область 1C:EDT (каталог с .metadata) для «${entry.name}»`,
		canSelectFiles: false,
		canSelectFolders: true,
		canSelectMany: false,
		openLabel: 'Выбрать рабочую область',
	});
	if (!pickedWorkspace?.[0]) {
		return undefined;
	}
	const workspaceDir = path.resolve(pickedWorkspace[0].fsPath);

	if (fssync.existsSync(path.join(workspaceDir, '.project'))) {
		void vscode.window.showWarningMessage(
			`Каталог «${workspaceDir}» является корнем плоского проекта EDT (.project в корне), а не рабочей областью EDT (.metadata/). Выберите корректную рабочую область или выполните «Мигрировать плоский EDT-проект в Workspace 1C:EDT».`,
			{ modal: true }
		);
		return undefined;
	}

	if (!isValidEdtWorkspaceDir(workspaceDir)) {
		const initChoice = await vscode.window.showWarningMessage(
			`В каталоге «${workspaceDir}» не найден подкаталог .metadata/ (рабочая область 1C:EDT). Инициализировать его как рабочую область EDT и создать подкаталог проекта?`,
			{ modal: true },
			'Продолжить'
		);
		if (initChoice !== 'Продолжить') {
			return undefined;
		}
	}

	const projInput = await vscode.window.showInputBox({
		title: 'Имя проекта 1C:EDT в рабочей области',
		prompt: `Проект будет создан в подкаталоге ${workspaceDir}`,
		value: defaultProjectName,
		validateInput: validateProjectNameInput,
	});
	if (!projInput?.trim()) {
		return undefined;
	}

	return {
		mode: 'existingWorkspace',
		baseDir: workspaceDir,
		projectName: sanitizeEdtProjectName(projInput.trim(), defaultProjectName),
	};
}

/**
 * Создаёт короткий каталог XML-стейджинга рядом с целевой рабочей областью
 * (тот же диск и меньше глубина пути против Windows MAX_PATH 260), с fallback на `os.tmpdir()`.
 */
async function createShortStagingRoot(workspaceDir: string, fallbackPrefix: string): Promise<string> {
	return createEdtStagingDir(workspaceDir, fallbackPrefix);
}

/**
 * Быстро подсчитывает количество выгруженных файлов (используется только для диагностики сбоя).
 */
async function countFilesFast(dir: string, limit = 50_000): Promise<number> {
	let count = 0;
	const stack: string[] = [dir];
	while (stack.length > 0 && count < limit) {
		const current = stack.pop()!;
		let entries: fssync.Dirent[];
		try {
			entries = await fs.readdir(current, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (entry.isDirectory()) {
				stack.push(path.join(current, entry.name));
			} else if (entry.isFile()) {
				count += 1;
				if (count >= limit) {
					break;
				}
			}
		}
	}
	return count;
}

async function exportXmlFromIb(options: {
	readonly entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version'>;
	readonly creds: IbCredentials;
	readonly xmlDir: string;
	readonly extensionName?: string;
	readonly platformVersion?: string;
	readonly preferIbcmd?: boolean;
	readonly logPath: string;
	readonly timeoutMs?: number;
	readonly token?: vscode.CancellationToken;
	readonly onTick?: (elapsedMs: number) => void;
}): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> {
	const timeoutMs = options.timeoutMs ?? HEAVY_IB_DUMP_TIMEOUT_MS;
	const requestedVersion = options.platformVersion?.trim() || options.entry.version;
	const fileDbDir = extractFileIbDirectory(options.entry.connect);
	const ibcmdBin =
		fileDbDir && options.preferIbcmd
			? resolvePlatformBinaryForIb('ibcmd', requestedVersion, undefined, options.platformVersion)
			: undefined;

	const startedAt = Date.now();
	const tickTimer = options.onTick
		? setInterval(() => options.onTick?.(Date.now() - startedAt), 5_000)
		: undefined;
	try {
		if (ibcmdBin && fileDbDir) {
			const res = await runNativeProcess({
				binary: ibcmdBin,
				args: buildIbcmdExportXmlArgs({
					dbPath: fileDbDir,
					xmlDir: options.xmlDir,
					creds: options.creds,
					extensionName: options.extensionName,
				}),
				timeoutMs,
				token: options.token,
				secretsToMask: [options.creds.password],
			});
			if (res.ok) {
				return { ok: true };
			}
			if (res.cancelled) {
				return { ok: false, cancelled: true, error: 'Операция отменена пользователем.' };
			}
			log.warn(`ibcmd config export не удался (код ${res.exitCode}), пробую 1cv8 DESIGNER: ${res.output}`);
		}

		const bin1cv8 = resolvePlatformBinaryForIb('1cv8', requestedVersion, undefined, options.platformVersion);
		if (!bin1cv8) {
			return {
				ok: false,
				error: `Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`,
			};
		}

		const ibArgs = parseIbConnectionArgs(options.entry.connect);
		if (ibArgs.length === 0) {
			return { ok: false, error: `Некорректная строка подключения: ${options.entry.connect}` };
		}

		const args = ['DESIGNER', '/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash', ...ibArgs];
		if (options.creds.user) {
			args.push('/N', options.creds.user);
			if (options.creds.password) {
				args.push('/P', options.creds.password);
			}
		}
		args.push('/DumpConfigToFiles', options.xmlDir);
		if (options.extensionName?.trim()) {
			args.push('-Extension', options.extensionName.trim());
		}
		args.push('/Out', options.logPath);

		const res = await run1cv8WithVersionRetry({
			binary: bin1cv8,
			args,
			timeoutMs,
			token: options.token,
			outLogPath: options.logPath,
			secretsToMask: [options.creds.password],
		});
		if (!res.ok) {
			const dumpedFileCount = res.cancelled ? 0 : await countFilesFast(options.xmlDir);
			const error = formatDumpConfigFailure({
				operation: options.extensionName
					? `1cv8 DumpConfigToFiles (-Extension ${options.extensionName})`
					: '1cv8 DumpConfigToFiles',
				exitCode: res.exitCode,
				timedOut: res.timedOut,
				cancelled: res.cancelled,
				output: res.output,
				durationMs: res.durationMs ?? Date.now() - startedAt,
				timeoutMs,
				binary: bin1cv8,
				xmlDir: options.xmlDir,
				dumpedFileCount,
			});
			if (!res.cancelled) {
				log.warn(`Сбой выгрузки XML из ИБ «${options.entry.name}»: ${error}`);
			}
			return {
				ok: false,
				cancelled: res.cancelled,
				error,
			};
		}
		return { ok: true };
	} finally {
		if (tickTimer) {
			clearInterval(tickTimer);
		}
	}
}

async function dumpAllExtensionsBatchFromIb(options: {
	readonly entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version'>;
	readonly creds: IbCredentials;
	readonly dumpDir: string;
	readonly platformVersion?: string;
	readonly logPath: string;
	readonly timeoutMs?: number;
	readonly token?: vscode.CancellationToken;
	readonly onTick?: (elapsedMs: number) => void;
}): Promise<{ ok: boolean; dirs: string[]; error?: string; cancelled?: boolean }> {
	const timeoutMs = options.timeoutMs ?? HEAVY_IB_DUMP_TIMEOUT_MS;
	const requestedVersion = options.platformVersion?.trim() || options.entry.version;
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', requestedVersion, undefined, options.platformVersion);
	if (!bin1cv8) {
		return {
			ok: false,
			dirs: [],
			error: `Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`,
		};
	}
	await fs.mkdir(options.dumpDir, { recursive: true });
	const startedAt = Date.now();
	const tickTimer = options.onTick
		? setInterval(() => options.onTick?.(Date.now() - startedAt), 5_000)
		: undefined;
	try {
		const res = await run1cv8WithVersionRetry({
			binary: bin1cv8,
			args: buildDesignerDumpAllExtensionsArgs({
				connect: options.entry.connect,
				creds: options.creds,
				dumpDir: options.dumpDir,
				outLogPath: options.logPath,
			}),
			timeoutMs,
			token: options.token,
			outLogPath: options.logPath,
			secretsToMask: [options.creds.password],
		});
		if (!res.ok) {
			const dumpedFileCount = res.cancelled ? 0 : await countFilesFast(options.dumpDir);
			const error = formatDumpConfigFailure({
				operation: '1cv8 DumpConfigToFiles (-AllExtensions)',
				exitCode: res.exitCode,
				timedOut: res.timedOut,
				cancelled: res.cancelled,
				output: res.output,
				durationMs: res.durationMs ?? Date.now() - startedAt,
				timeoutMs,
				binary: bin1cv8,
				xmlDir: options.dumpDir,
				dumpedFileCount,
			});
			if (!res.cancelled) {
				log.warn(`Сбой пакетной выгрузки расширений из ИБ «${options.entry.name}»: ${error}`);
			}
			return {
				ok: false,
				dirs: [],
				cancelled: res.cancelled,
				error,
			};
		}
		try {
			const entries = await fs.readdir(options.dumpDir, { withFileTypes: true });
			return {
				ok: true,
				dirs: entries.filter((e) => e.isDirectory()).map((e) => e.name),
			};
		} catch (err) {
			return { ok: false, dirs: [], error: err instanceof Error ? err.message : String(err) };
		}
	} finally {
		if (tickTimer) {
			clearInterval(tickTimer);
		}
	}
}

async function detachRegisteredProjectIfNeeded(options: {
	readonly cli: string;
	readonly prefixArgs: readonly string[];
	readonly timeoutMs: number;
	readonly workspaceDir: string;
	readonly projectName: string;
	readonly projectDir: string;
	readonly runtimeVersion?: string;
	readonly token?: vscode.CancellationToken;
}): Promise<{ ok: boolean; error?: string }> {
	const runEdtDelete = () =>
		runNativeProcess({
			binary: options.cli,
			args: [
				...options.prefixArgs,
				'-data',
				options.workspaceDir,
				'-command',
				'delete',
				'-y',
				'true',
				options.projectName,
			],
			cwd: options.workspaceDir,
			timeoutMs: options.timeoutMs,
			token: options.token,
		});

	if (await isProjectRegistered(options.workspaceDir, options.projectName)) {
		const res = await runEdtDelete();
		if (!res.ok && !isEdtProjectMissingError(res.output)) {
			if (isClosedEdtProjectDeleteError(res.output)) {
				log.info(
					`проект «${options.projectName}» помечен в .metadata/ как закрытый; пробую штатное восстановление и отвязку.`
				);
				const registeredLocation = resolveRegisteredEdtProjectLocation(
					options.workspaceDir,
					options.projectName
				);
				const stub = await materializeMinimalEdtProjectStub({
					targetDir: registeredLocation,
					workspaceDir: options.workspaceDir,
					projectName: options.projectName,
					runtimeVersion: options.runtimeVersion,
				});
				try {
					// Case A: в .root/*.tree ещё M_OPEN=true — достаточно заглушки на старом пути и повторного delete
					let finalDel = await runEdtDelete();
					// Case B: M_OPEN=false уже сохранён в .root/*.tree — сначала открываем проект через clean-up-source
					if (
						!finalDel.ok &&
						!isEdtProjectMissingError(finalDel.output) &&
						isClosedEdtProjectDeleteError(finalDel.output)
					) {
						await runNativeProcess({
							binary: options.cli,
							args: [
								...options.prefixArgs,
								'-data',
								options.workspaceDir,
								'-command',
								'clean-up-source',
								'--project-name',
								options.projectName,
							],
							cwd: options.workspaceDir,
							timeoutMs: options.timeoutMs,
							token: options.token,
						});
						finalDel = await runEdtDelete();
					}
					if (
						!finalDel.ok &&
						!isEdtProjectMissingError(finalDel.output) &&
						(await isProjectRegistered(options.workspaceDir, options.projectName))
					) {
						return {
							ok: false,
							error:
								finalDel.output ||
								`Не удалось отвязать закрытый проект «${options.projectName}» (код ${finalDel.exitCode}).`,
						};
					}
				} finally {
					await stub.cleanup();
				}
			} else {
				return {
					ok: false,
					error: res.output || `Не удалось отвязать проект «${options.projectName}» (код ${res.exitCode}).`,
				};
			}
		}
	}
	if (fssync.existsSync(options.projectDir)) {
		await fs.rm(options.projectDir, { recursive: true, force: true });
	}
	return { ok: true };
}

async function writeWizardInfobaseLinks(
	plan: EdtWorkspaceCreatePlan,
	importedExtensions: readonly string[],
	entry: Pick<InfobaseEntry, 'id' | 'name' | 'connect'>,
	creds: IbCredentials
): Promise<void> {
	const payload = {
		name: entry.name,
		connect: entry.connect,
		ibUser: creds.user || undefined,
		infobaseId: entry.id,
		isDefault: true,
		pinned: true,
		source: 'wizard' as const,
	};

	for (const dir of resolveWizardInfobaseLinkTargets(plan, importedExtensions)) {
		await upsertInfobaseLink(dir, payload);
	}
}

async function handleFinalAction(
	plan: EdtWorkspaceCreatePlan,
	entry: Pick<InfobaseEntry, 'name'>
): Promise<void> {
	const choice = await vscode.window.showInformationMessage(
		`Рабочая область 1C:EDT создана в «${plan.workspaceDir}» (проект «${plan.projectName}») и привязана к ИБ «${entry.name}».`,
		'Добавить в текущее окно',
		'Открыть в новом окне',
		'Открыть в 1C:EDT',
		'Сравнить с текущим проектом'
	);

	if (choice === 'Добавить в текущее окно') {
		const targetKey = path.resolve(plan.workspaceDir).toLowerCase();
		const alreadyInWindow = (vscode.workspace.workspaceFolders ?? []).some(
			(f) => path.resolve(f.uri.fsPath).toLowerCase() === targetKey
		);
		if (!alreadyInWindow) {
			const existingCount = vscode.workspace.workspaceFolders?.length ?? 0;
			vscode.workspace.updateWorkspaceFolders(existingCount, 0, {
				uri: vscode.Uri.file(plan.workspaceDir),
				name: path.basename(plan.workspaceDir),
			});
		}
		return;
	}

	if (choice === 'Открыть в новом окне') {
		await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(plan.workspaceDir), true);
		return;
	}

	if (choice === 'Открыть в 1C:EDT') {
		if (!ensureWorkspaceTrusted('запуск 1С:EDT')) {
			return;
		}
		const installation = resolveEdt(readEdtSettings(plan.projectDir));
		if (!installation) {
			void vscode.window.showErrorMessage(
				'1С:EDT не найдена. Укажите каталог установки в настройке «1c-agy-tools.edt.path».'
			);
			return;
		}
		if (!installation.gui) {
			void vscode.window.showErrorMessage(
				'Графический клиент 1С:EDT не найден рядом с 1cedtcli: проверьте настройку каталога установки.'
			);
			return;
		}
		const task = createPlatformTask({
			name: `EDT ${installation.version}`,
			command: buildProcessCommand(installation.gui, ['-data', plan.workspaceDir]),
			cwd: plan.workspaceDir,
			definition: edtEditorTaskDefinition(plan.workspaceDir),
		});
		await vscode.tasks.executeTask(task);
		return;
	}

	if (choice === 'Сравнить с текущим проектом') {
		const active = currentRoot();
		const hasOtherActive =
			Boolean(active) &&
			path.resolve(active!).toLowerCase() !== path.resolve(plan.projectDir).toLowerCase() &&
			path.resolve(active!).toLowerCase() !== path.resolve(plan.workspaceDir).toLowerCase();

		const compareArgs: CompareOpenArgs = hasOtherActive
			? {
					mode: 'twoWay',
					main: {
						kind: 'workspaceProject',
						target: active!,
						label: path.basename(active!),
					},
					other: {
						kind: 'fileSystem',
						target: plan.projectDir,
						label: plan.projectName,
					},
				}
			: {
					mode: 'twoWay',
					main: {
						kind: 'fileSystem',
						target: plan.projectDir,
						label: plan.projectName,
					},
				};
		await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, compareArgs);
	}
}

function invalidateCachesAfterImport(roots: readonly string[]): void {
	clearProjectSolutionsModelCache();
	clearMetadataSolutionRootCache();
	for (const r of roots) {
		if (r?.trim()) {
			invalidateProjectLayoutsContaining(r);
		}
	}
}

async function refreshMetadataAndProjectsAfterImport(
	context: vscode.ExtensionContext | undefined,
	warmupRoot: string
): Promise<void> {
	invalidateCachesAfterImport([warmupRoot]);
	if (context) {
		try {
			const index = await getOrCreateWorkspaceMetadataIndex(context, warmupRoot);
			await index.revalidateNow({ deep: true });
		} catch (err) {
			log.warn(`прогрев индекса метаданных не завершён: ${err instanceof Error ? err.message : String(err)}`);
		}
	}
	try {
		await vscode.commands.executeCommand('1c-agy-tools.projects.refresh');
	} catch {
		// панель проектов может быть ещё не открыта
	}
	try {
		await vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
	} catch {
		// навигатор метаданных может быть ещё не открыт
	}
}

/**
 * Выполняет создание рабочей области и проекта 1C:EDT (+ опциональные расширения CFE) из ИБ.
 * При выборе >= 2 расширений использует пакетную выгрузку `/DumpConfigToFiles -AllExtensions`
 * за один запуск `1cv8`.
 */
export async function executeCreateProjectFromInfobase(
	request: CreateProjectFromInfobaseRequest
): Promise<CreateProjectFromInfobaseResult> {
	const report = (phase: string, message: string, percent?: number): void => {
		request.onProgress?.({ phase, message, percent });
	};

	if (!ensureWorkspaceTrusted('создание проекта EDT из информационной базы')) {
		return { ok: false, importedExtensions: [], failedExtensions: [], error: 'Рабочая область не доверена.' };
	}
	try {
		assertSafeInfobaseOperation(request.entry.connect);
	} catch (err) {
		return {
			ok: false,
			importedExtensions: [],
			failedExtensions: [],
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const plan = planEdtWorkspaceCreate({
		mode: request.mode,
		deploymentLayout: request.deploymentLayout,
		baseDir: request.baseDir,
		workspaceName: request.workspaceName,
		projectName: request.projectName,
		extensionSpecs: request.extensionSpecs,
	});

	const allTargets: ReadonlyArray<{ readonly projectName: string; readonly projectDir: string }> = [
		{ projectName: plan.projectName, projectDir: plan.projectDir },
		...plan.extensions.map((e) => ({ projectName: e.projectName, projectDir: e.projectDir })),
	];

	const edt = prepareNativeEdtCli();
	if (edt.error || !edt.installation) {
		return {
			ok: false,
			importedExtensions: [],
			failedExtensions: [],
			error: edt.error ?? '1С:EDT не найдена.',
		};
	}

	const edtRuntimeVersion = toEdtShortRuntimeVersion(request.platformVersion);
	const dumpTimeoutMs = Math.max(HEAVY_IB_DUMP_TIMEOUT_MS, edt.timeoutMs);
	const stagingRoot = await createShortStagingRoot(plan.workspaceDir, '1c-agy-create-edt-');
	const xmlCfgDir = path.join(stagingRoot, 'c');
	await fs.mkdir(xmlCfgDir, { recursive: true });
	await fs.mkdir(plan.workspaceDir, { recursive: true });

	const importedExtensions: string[] = [];
	const failedExtensions: Array<{ readonly extName: string; readonly error: string }> = [];

	try {
		// Отвязываем существующие регистрации в обратном порядке (сначала CFE, затем база)
		for (const target of [...allTargets].reverse()) {
			if (request.token?.isCancellationRequested) {
				return { ok: false, cancelled: true, importedExtensions, failedExtensions };
			}
			if (
				request.allowOverwrite !== false &&
				((await isProjectRegistered(plan.workspaceDir, target.projectName)) || fssync.existsSync(target.projectDir))
			) {
				report('prepare', `Подготовка «${target.projectName}»…`, 8);
				const detached = await detachRegisteredProjectIfNeeded({
					cli: edt.installation.cli,
					prefixArgs: edt.prefixArgs,
					timeoutMs: edt.timeoutMs,
					workspaceDir: plan.workspaceDir,
					projectName: target.projectName,
					projectDir: target.projectDir,
					runtimeVersion: edtRuntimeVersion,
					token: request.token,
				});
				if (!detached.ok) {
					return {
						ok: false,
						importedExtensions,
						failedExtensions,
						error: detached.error ?? 'Ошибка отвязки старого проекта EDT.',
					};
				}
			}
		}

		await fs.mkdir(plan.projectDir, { recursive: true });

		report('dump-cfg', 'Выгрузка основной конфигурации ИБ в XML…', 18);
		const cfgDump = await exportXmlFromIb({
			entry: request.entry,
			creds: request.creds,
			xmlDir: xmlCfgDir,
			platformVersion: request.platformVersion,
			preferIbcmd: request.preferIbcmd,
			logPath: path.join(stagingRoot, 'cfg.log'),
			timeoutMs: dumpTimeoutMs,
			token: request.token,
			onTick: (elapsedMs) =>
				report('dump-cfg', `Выгрузка основной конфигурации ИБ в XML… (прошло ${formatElapsedDuration(elapsedMs)})`, 18),
		});
		if (!cfgDump.ok) {
			return {
				ok: false,
				cancelled: cfgDump.cancelled,
				importedExtensions,
				failedExtensions,
				error: cfgDump.error ?? 'Ошибка выгрузки XML из ИБ.',
			};
		}

		report('import-cfg', `Импорт «${plan.projectName}» в рабочую область 1C:EDT…`, 45);
		const importRes = await runNativeProcess({
			binary: edt.installation.cli,
			args: [
				...edt.prefixArgs,
				...buildEdtImportArgs({
					edtWorkspaceDir: plan.workspaceDir,
					xmlDir: xmlCfgDir,
					edtProjectDir: plan.projectDir,
					version: edtRuntimeVersion,
				}),
			],
			cwd: plan.workspaceDir,
			timeoutMs: edt.timeoutMs,
			token: request.token,
		});
		if (!importRes.ok) {
			return {
				ok: false,
				cancelled: importRes.cancelled,
				importedExtensions,
				failedExtensions,
				error: importRes.cancelled
					? 'Операция отменена пользователем.'
					: `Ошибка импорта в 1C:EDT: ${importRes.output || `код ${importRes.exitCode}`}`,
			};
		}

		const baseProjectName = readEdtProjectName(plan.projectDir) || plan.projectName;

		// Пакетная выгрузка всех расширений за 1 запуск 1cv8 при >= 2 расширениях
		let batchDumpDir: string | undefined;
		let batchDumpSubdirs: string[] = [];
		const fileDbDir = extractFileIbDirectory(request.entry.connect);
		if (plan.extensions.length >= 2 && !(fileDbDir && request.preferIbcmd)) {
			report('dump-ext', `Пакетная выгрузка расширений ИБ (${plan.extensions.length} шт.)…`, 60);
			const candidateDumpDir = path.join(stagingRoot, 'ea');
			const batchRes = await dumpAllExtensionsBatchFromIb({
				entry: request.entry,
				creds: request.creds,
				dumpDir: candidateDumpDir,
				platformVersion: request.platformVersion,
				logPath: path.join(stagingRoot, 'ea.log'),
				timeoutMs: dumpTimeoutMs,
				token: request.token,
				onTick: (elapsedMs) =>
					report(
						'dump-ext',
						`Пакетная выгрузка расширений ИБ (${plan.extensions.length} шт.)… (прошло ${formatElapsedDuration(elapsedMs)})`,
						60
					),
			});
			if (batchRes.cancelled) {
				return { ok: false, cancelled: true, importedExtensions, failedExtensions };
			}
			if (batchRes.ok) {
				batchDumpDir = candidateDumpDir;
				batchDumpSubdirs = batchRes.dirs;
			} else {
				log.warn(`пакетная выгрузка -AllExtensions не удалась, перехожу на поочерёдную: ${batchRes.error}`);
			}
		}

		for (let i = 0; i < plan.extensions.length; i += 1) {
			const ext = plan.extensions[i];
			if (request.token?.isCancellationRequested) {
				return { ok: false, cancelled: true, importedExtensions, failedExtensions };
			}
			const pct = Math.round(65 + ((i + 0.5) / Math.max(1, plan.extensions.length)) * 25);
			report('import-ext', `Импорт расширения «${ext.extName}» → «${ext.projectName}»…`, pct);

			let xmlExtDir = batchDumpDir ? findDumpedExtensionDir(batchDumpDir, ext.extName, batchDumpSubdirs) : undefined;
			if (!xmlExtDir) {
				xmlExtDir = path.join(stagingRoot, `e${i}`);
				await fs.mkdir(xmlExtDir, { recursive: true });
				const extDump = await exportXmlFromIb({
					entry: request.entry,
					creds: request.creds,
					xmlDir: xmlExtDir,
					extensionName: ext.extName,
					platformVersion: request.platformVersion,
					preferIbcmd: request.preferIbcmd,
					logPath: path.join(stagingRoot, `e${i}.log`),
					timeoutMs: dumpTimeoutMs,
					token: request.token,
					onTick: (elapsedMs) =>
						report(
							'import-ext',
							`Выгрузка расширения «${ext.extName}»… (прошло ${formatElapsedDuration(elapsedMs)})`,
							pct
						),
				});
				if (!extDump.ok) {
					if (extDump.cancelled) {
						return { ok: false, cancelled: true, importedExtensions, failedExtensions };
					}
					const errText = extDump.error ?? 'Ошибка выгрузки расширения из ИБ.';
					log.warn(`не удалось выгрузить расширение «${ext.extName}»: ${errText}`);
					failedExtensions.push({ extName: ext.extName, error: errText });
					continue;
				}
			}

			await fs.mkdir(ext.projectDir, { recursive: true });
			const extImportRes = await runNativeProcess({
				binary: edt.installation.cli,
				args: [
					...edt.prefixArgs,
					...buildEdtImportArgs({
						edtWorkspaceDir: plan.workspaceDir,
						xmlDir: xmlExtDir,
						edtProjectDir: ext.projectDir,
						baseProjectName,
						version: edtRuntimeVersion,
					}),
				],
				cwd: plan.workspaceDir,
				timeoutMs: edt.timeoutMs,
				token: request.token,
			});
			if (!extImportRes.ok) {
				if (extImportRes.cancelled) {
					return { ok: false, cancelled: true, importedExtensions, failedExtensions };
				}
				const errText = extImportRes.output || `код ${extImportRes.exitCode}`;
				log.warn(`не удалось импортировать расширение «${ext.extName}» в EDT: ${errText}`);
				failedExtensions.push({ extName: ext.extName, error: errText });
			} else {
				importedExtensions.push(ext.projectDir);
			}
		}

		report('link', 'Сохранение привязки ИБ и учётных данных…', 93);
		if (request.bindInfobaseAfterImport !== false) {
			await writeWizardInfobaseLinks(plan, importedExtensions, request.entry, request.creds);
		}
		if (request.createStarterEnv !== false && plan.mode === 'newWorkspace') {
			try {
				const envPath = path.join(plan.workspaceDir, '.env');
				const toPosixRel = (abs: string): string => {
					const r = path.relative(plan.workspaceDir, abs).replace(/\\/g, '/');
					return !r || r === '.' ? '.' : `./${r}`;
				};
				const cfgDirRel = toPosixRel(plan.projectDir);
				const cfgSrcRel = `${cfgDirRel}/src`;
				const primarySpec = request.extensionSpecs?.find((s) => s.isPrimary) ?? request.extensionSpecs?.[0];
				const primaryExtPlan = primarySpec
					? plan.extensions.find((e) => e.extName.toLowerCase() === primarySpec.extName.toLowerCase() && importedExtensions.includes(e.projectDir))
					: plan.extensions.find((e) => importedExtensions.includes(e.projectDir));
				const envUpdates: Record<string, string> = {
					PROJECT_LAYOUT: plan.deploymentLayout,
					EDT_PROJECT_SRC: cfgSrcRel,
					EDT_OUTPUT_DIR: './docs/metadata',
					EDT_EXT_OUTPUT_DIR: './docs/metadata_ext',
					SYNC_CFG_GIT_DIR: plan.deploymentLayout === 'grouped' ? './cfg' : '.',
					SYNC_CFG_EDT_DIR: cfgDirRel,
					DEV_IB_CONNECTION: request.entry.connect,
					DEV_IB_USER: request.creds.user || '',
				};
				if (primaryExtPlan) {
					const extDirRel = toPosixRel(primaryExtPlan.projectDir);
					envUpdates.EDT_EXT_SRC = `${extDirRel}/src`;
					envUpdates.SYNC_EXT_EDT_DIR = extDirRel;
					envUpdates.SYNC_EXT_GIT_DIR = plan.deploymentLayout === 'grouped' && primaryExtPlan.slug ? `./cfe/${primaryExtPlan.slug}` : '.';
					envUpdates.SYNC_REPO_EXT_NAME = primaryExtPlan.extName;
				}
				const existingEnv = fssync.existsSync(envPath) ? await fs.readFile(envPath, 'utf8') : '';
				await fs.writeFile(envPath, parseAndMergeDotEnv(existingEnv, envUpdates), 'utf8');
				const agIgn = path.join(plan.workspaceDir, '.antigravityignore');
				if (!fssync.existsSync(agIgn)) {
					const ignContent = generateIgnoreFileContent('', cfgSrcRel, './docs/metadata');
					await fs.writeFile(agIgn, ignContent, 'utf8');
					await fs.writeFile(path.join(plan.workspaceDir, '.geminiignore'), ignContent, 'utf8');
				}
			} catch (err) {
				log.warn(`не удалось создать стартовый .env: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
		if (request.context?.secrets && request.creds.password && request.savePassword !== false) {
			await storeInfobasePassword(request.context.secrets, request.entry.connect, request.creds.password);
		}

		report('index', 'Обновление индекса метаданных и списка проектов…', 97);
		const warmupRoot = plan.mode === 'newWorkspace' ? plan.workspaceDir : plan.projectDir;
		await refreshMetadataAndProjectsAfterImport(request.context, warmupRoot);

		report('done', 'Создание проекта завершено.', 100);
		return {
			ok: true,
			workspaceDir: plan.workspaceDir,
			projectDir: plan.projectDir,
			projectName: plan.projectName,
			importedExtensions,
			failedExtensions,
		};
	} finally {
		await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Импортирует одно или несколько расширений конфигурации из ИБ в существующий
 * базовый проект (`Base-Project`) либо как независимые проекты расширений.
 */
export async function executeImportExtensionsFromInfobase(
	request: ImportExtensionsFromInfobaseRequest
): Promise<ImportExtensionsFromInfobaseResult> {
	const report = (phase: string, message: string, percent?: number): void => {
		request.onProgress?.({ phase, message, percent });
	};

	if (!ensureWorkspaceTrusted('импорт расширений EDT из информационной базы')) {
		return { ok: false, importedExtensions: [], failedExtensions: [], error: 'Рабочая область не доверена.' };
	}
	try {
		assertSafeInfobaseOperation(request.entry.connect);
	} catch (err) {
		return {
			ok: false,
			importedExtensions: [],
			failedExtensions: [],
			error: err instanceof Error ? err.message : String(err),
		};
	}

	const { plan } = request;
	if (!plan.edtWorkspaceDir || plan.extensions.length === 0) {
		return {
			ok: false,
			importedExtensions: [],
			failedExtensions: [],
			error: 'Не указаны рабочая область EDT или расширения для импорта.',
		};
	}

	const edt = prepareNativeEdtCli(plan.baseSolutionRoot || plan.edtWorkspaceDir);
	if (edt.error || !edt.installation) {
		return {
			ok: false,
			importedExtensions: [],
			failedExtensions: [],
			error: edt.error ?? '1С:EDT не найдена.',
		};
	}

	const edtRuntimeVersion = toEdtShortRuntimeVersion(plan.runtimeVersion || request.platformVersion);
	const dumpTimeoutMs = Math.max(HEAVY_IB_DUMP_TIMEOUT_MS, edt.timeoutMs);
	const stagingRoot = await createShortStagingRoot(plan.baseSolutionRoot || plan.edtWorkspaceDir, '1c-agy-import-ext-');
	await fs.mkdir(plan.edtWorkspaceDir, { recursive: true });
	await fs.mkdir(plan.targetExtensionsDir, { recursive: true });

	const importedExtensions: Array<{ readonly extName: string; readonly projectName: string; readonly projectDir: string }> = [];
	const failedExtensions: Array<{ readonly extName: string; readonly error: string }> = [];

	try {
		if (request.allowOverwrite) {
			for (const ext of plan.extensions) {
				if (request.token?.isCancellationRequested) {
					return { ok: false, cancelled: true, importedExtensions, failedExtensions };
				}
				if ((await isProjectRegistered(plan.edtWorkspaceDir, ext.projectName)) || fssync.existsSync(ext.projectDir)) {
					report('prepare', `Подготовка «${ext.projectName}»…`, 10);
					const detached = await detachRegisteredProjectIfNeeded({
						cli: edt.installation.cli,
						prefixArgs: edt.prefixArgs,
						timeoutMs: edt.timeoutMs,
						workspaceDir: plan.edtWorkspaceDir,
						projectName: ext.projectName,
						projectDir: ext.projectDir,
						runtimeVersion: edtRuntimeVersion,
						token: request.token,
					});
					if (!detached.ok) {
						return {
							ok: false,
							importedExtensions,
							failedExtensions,
							error: detached.error ?? `Не удалось отвязать существующее расширение «${ext.projectName}».`,
						};
					}
				}
			}
		}

		let batchDumpDir: string | undefined;
		let batchDumpSubdirs: string[] = [];
		const fileDbDir = extractFileIbDirectory(request.entry.connect);
		if (plan.extensions.length >= 2 && !(fileDbDir && request.preferIbcmd)) {
			report('dump-ext', `Пакетная выгрузка расширений ИБ (${plan.extensions.length} шт.)…`, 25);
			const candidateDumpDir = path.join(stagingRoot, 'ea');
			const batchRes = await dumpAllExtensionsBatchFromIb({
				entry: request.entry,
				creds: request.creds,
				dumpDir: candidateDumpDir,
				platformVersion: request.platformVersion,
				logPath: path.join(stagingRoot, 'ea.log'),
				timeoutMs: dumpTimeoutMs,
				token: request.token,
				onTick: (elapsedMs) =>
					report(
						'dump-ext',
						`Пакетная выгрузка расширений ИБ (${plan.extensions.length} шт.)… (прошло ${formatElapsedDuration(elapsedMs)})`,
						25
					),
			});
			if (batchRes.cancelled) {
				return { ok: false, cancelled: true, importedExtensions, failedExtensions };
			}
			if (batchRes.ok) {
				batchDumpDir = candidateDumpDir;
				batchDumpSubdirs = batchRes.dirs;
			} else {
				log.warn(`пакетная выгрузка -AllExtensions не удалась, перехожу на поочерёдную: ${batchRes.error}`);
			}
		}

		for (let i = 0; i < plan.extensions.length; i += 1) {
			const ext = plan.extensions[i];
			if (request.token?.isCancellationRequested) {
				return { ok: false, cancelled: true, importedExtensions, failedExtensions };
			}
			const basePct = 40 + (i / Math.max(1, plan.extensions.length)) * 45;
			let xmlExtDir = batchDumpDir ? findDumpedExtensionDir(batchDumpDir, ext.extName, batchDumpSubdirs) : undefined;
			if (!xmlExtDir) {
				report('dump-ext', `Выгрузка расширения «${ext.extName}» из ИБ…`, Math.round(basePct));
				xmlExtDir = path.join(stagingRoot, `e${i}`);
				await fs.mkdir(xmlExtDir, { recursive: true });
				const extDump = await exportXmlFromIb({
					entry: request.entry,
					creds: request.creds,
					xmlDir: xmlExtDir,
					extensionName: ext.extName,
					platformVersion: request.platformVersion,
					preferIbcmd: request.preferIbcmd,
					logPath: path.join(stagingRoot, `e${i}.log`),
					timeoutMs: dumpTimeoutMs,
					token: request.token,
					onTick: (elapsedMs) =>
						report(
							'dump-ext',
							`Выгрузка расширения «${ext.extName}» из ИБ… (прошло ${formatElapsedDuration(elapsedMs)})`,
							Math.round(basePct)
						),
				});
				if (!extDump.ok) {
					if (extDump.cancelled) {
						return { ok: false, cancelled: true, importedExtensions, failedExtensions };
					}
					const errText = extDump.error ?? 'Ошибка выгрузки расширения из ИБ.';
					failedExtensions.push({ extName: ext.extName, error: errText });
					continue;
				}
			}

			report('import-ext', `Импорт «${ext.extName}» → «${ext.projectName}»…`, Math.round(basePct + 15));
			await fs.mkdir(ext.projectDir, { recursive: true });
			const extImportRes = await runNativeProcess({
				binary: edt.installation.cli,
				args: [
					...edt.prefixArgs,
					...buildEdtImportArgs({
						edtWorkspaceDir: plan.edtWorkspaceDir,
						xmlDir: xmlExtDir,
						edtProjectDir: ext.projectDir,
						baseProjectName: ext.baseProjectName,
						version: edtRuntimeVersion,
					}),
				],
				cwd: plan.edtWorkspaceDir,
				timeoutMs: edt.timeoutMs,
				token: request.token,
			});
			if (!extImportRes.ok) {
				if (extImportRes.cancelled) {
					return { ok: false, cancelled: true, importedExtensions, failedExtensions };
				}
				failedExtensions.push({
					extName: ext.extName,
					error: extImportRes.output || `1cedtcli завершился с кодом ${extImportRes.exitCode}.`,
				});
				continue;
			}
			importedExtensions.push({
				extName: ext.extName,
				projectName: ext.projectName,
				projectDir: ext.projectDir,
			});
		}

		if (request.context?.secrets && request.creds.password && request.savePassword !== false) {
			await storeInfobasePassword(request.context.secrets, request.entry.connect, request.creds.password);
		}

		if (importedExtensions.length > 0 && plan.baseSolutionRoot) {
			const envPath = path.join(plan.baseSolutionRoot, '.env');
			if (fssync.existsSync(envPath)) {
				try {
					const existingEnv = await fs.readFile(envPath, 'utf8');
					if (!/^\s*EDT_EXT_SRC\s*=\s*\S/m.test(existingEnv)) {
						const firstImported = importedExtensions[0];
						const firstPlan = plan.extensions.find(
							(e) => e.extName.toLowerCase() === firstImported.extName.toLowerCase()
						);
						const rel = path.relative(plan.baseSolutionRoot, firstImported.projectDir).replace(/\\/g, '/');
						const extDirRel = !rel || rel === '.' ? '.' : `./${rel}`;
						const envUpdates: Record<string, string> = {
							EDT_EXT_SRC: `${extDirRel}/src`,
							SYNC_EXT_EDT_DIR: extDirRel,
							SYNC_EXT_GIT_DIR:
								plan.deploymentLayout === 'grouped' && firstPlan?.slug
									? `./cfe/${firstPlan.slug}`
									: '.',
							SYNC_REPO_EXT_NAME: firstImported.extName,
						};
						await fs.writeFile(envPath, parseAndMergeDotEnv(existingEnv, envUpdates), 'utf8');
					}
				} catch (err) {
					log.warn(`не удалось обновить .env первым расширением: ${err instanceof Error ? err.message : String(err)}`);
				}
			}
		}

		const ok = importedExtensions.length > 0 || failedExtensions.length === 0;
		if (ok && request.refreshMetadataAfterImport !== false) {
			report('index', 'Обновление дерева метаданных и списка проектов…', 95);
			await refreshMetadataAndProjectsAfterImport(
				request.context,
				plan.baseSolutionRoot || plan.edtWorkspaceDir
			);
		} else {
			invalidateCachesAfterImport([plan.baseSolutionRoot || plan.edtWorkspaceDir, plan.targetExtensionsDir]);
		}

		report('done', ok ? 'Импорт расширений завершён.' : 'Импорт расширений завершился с ошибками.', 100);
		return {
			ok,
			edtWorkspaceDir: plan.edtWorkspaceDir,
			importedExtensions,
			failedExtensions,
			error:
				importedExtensions.length === 0 && failedExtensions.length > 0
					? failedExtensions.map((f) => `${f.extName}: ${f.error}`).join('\n')
					: undefined,
		};
	} finally {
		await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Запускает создание рабочей области и проекта 1C:EDT из информационной базы.
 * При полном наборе headless-аргументов выполняется напрямую; в интерактивном режиме
 * открывает единый мастер `1C-AGY Studio UI` (`InfobaseImportStudioPanel`).
 */
export async function createProjectFromInfobaseWizard(
	options: CreateProjectFromInfobaseOptions = {}
): Promise<string | undefined> {
	if (!ensureWorkspaceTrusted('создание проекта EDT из информационной базы')) {
		return undefined;
	}

	const isHeadless =
		Boolean(options.entry) &&
		Boolean(options.workspaceDir?.trim() || options.targetDir?.trim()) &&
		options.extensionNames !== undefined;

	if (!isHeadless) {
		const { openInfobaseImportPanel } = await import('./infobaseImportPanel.js');
		await openInfobaseImportPanel({
			mode: 'configuration',
			entry: options.entry,
			context: options.context,
		});
		return undefined;
	}

	const entry = await pickInfobaseForWizard(options.entry);
	if (!entry) {
		return undefined;
	}
	assertSafeInfobaseOperation(entry.connect);

	const locationChoice = await pickWorkspaceModeAndDirs(entry, options);
	if (!locationChoice) {
		return undefined;
	}

	const extensionSpecs = (options.extensionNames ?? [])
		.map((s) => s.trim())
		.filter(Boolean)
		.map((extName) => ({ extName, projectName: `${locationChoice.projectName}.${sanitizeEdtProjectName(extName, 'Extension')}` }));

	const creds = await resolveOrPromptIbCredentials(entry, options.context, undefined, {
		promptIfMissing: true,
	});
	if (!creds) {
		return undefined;
	}

	const res = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Создание проекта 1C:EDT из «${entry.name}»`,
			cancellable: true,
		},
		(progress, token) =>
			executeCreateProjectFromInfobase({
				entry,
				creds,
				mode: locationChoice.mode,
				baseDir: locationChoice.baseDir,
				workspaceName: locationChoice.workspaceName,
				projectName: locationChoice.projectName,
				extensionSpecs,
				preferIbcmd: options.preferIbcmd,
				context: options.context,
				token,
				onProgress: (step) => progress.report({ message: step.message }),
			})
	);

	if (!res.ok) {
		if (!res.cancelled && res.error) {
			void vscode.window.showErrorMessage(res.error);
		}
		return undefined;
	}

	const plan = planEdtWorkspaceCreate({
		mode: locationChoice.mode,
		baseDir: locationChoice.baseDir,
		workspaceName: locationChoice.workspaceName,
		projectName: locationChoice.projectName,
		extensionSpecs,
	});
	await handleFinalAction(plan, entry);
	return res.workspaceDir;
}
