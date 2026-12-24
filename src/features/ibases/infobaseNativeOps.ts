/**
 * Нативные операции над информационными базами 1С (`1cv8`, `1cv8c`, `ibcmd`, `1cedtcli`, RDBG, Compare).
 *
 * Нулевая зависимость от `vrunner` и `OneScript`.
 * Все операции проверяют доверие к рабочей области (`ensureWorkspaceTrusted`),
 * блокировку сервисной базы `DEMOAI27-STR` (`assertSafeInfobaseOperation`),
 * берут пароли исключительно из `SecretStorage` и маскируют секреты в логах.
 *
 * @module infobaseNativeOps
 */

import { exec, spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { COMPARE_OPEN_COMMAND, type CompareOpenArgs } from '../../shared/compareCommandContract';
import {
	edtStartDataDirectory,
	findEdtInstallations,
	pickEdtInstallation,
	type EdtInstallation,
} from '../../shared/runtime/edtInstallLocator';
import { readInfobases, type InfobaseEntry } from '../../shared/runtime/platformLocator';
import { readInfobaseLinksSync } from '../../shared/infobaseLinksContract';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	parseServerVersionMismatch,
	PLATFORM_PATH_SETTING_TITLE,
	resolvePlatformBinaryInRoots,
	resolvePlatformVersionInRoots,
	type PlatformTool,
} from '../../shared/runtime/platformLocator';
import { projectPlatformRoots, projectPlatformVersion } from '../../shared/runtime/platformConfig';
import { decodeProcessOutput } from '../../shared/runtime/processExecutor';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import { isEdtProject, resolveProjectLayout } from '../../shared/workspace/layoutScanner';
import { currentRoot, listProjects } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import { normalizeDebugConnectionString } from '../debug/native/core/debugLaunchConfig';
import { DEBUG_TYPE } from '../debug/debugConstants';
import {
	analyzeExclusiveLockFailure,
	buildEdtExportArgs,
	maskSecrets,
	parseIbConnectionArgs,
	readEdtProjectName,
} from '../repoSync/repoSyncCore';
import { iniSetVm, launcherJava } from './platformLauncher';
import {
	assertSafeInfobaseOperation,
	detectDevInfobaseFromEnv,
	getInfobaseLaunchProfile,
	readInfobaseLinks,
	resolveInfobasePassword,
	storeInfobasePassword,
	type InfobaseLinkEntry,
} from './infobaseLinksStore';

const log = logger.scope('ibases');

export const DEFAULT_IB_OP_TIMEOUT_MS = 600_000;

export interface IbCredentials {
	readonly user: string;
	readonly password: string;
}

export interface NativeProcessResult {
	readonly ok: boolean;
	readonly exitCode: number;
	readonly output: string;
	readonly timedOut: boolean;
	readonly cancelled: boolean;
	readonly durationMs?: number;
}

function killTree(pid: number | undefined): void {
	if (pid === undefined || pid <= 0) {
		return;
	}
	if (process.platform === 'win32') {
		exec(`taskkill /pid ${pid} /t /f`, () => undefined);
	} else {
		try {
			process.kill(-pid, 'SIGTERM');
			setTimeout(() => {
				try {
					process.kill(-pid, 'SIGKILL');
				} catch {
					// ignore
				}
			}, 2000).unref();
		} catch {
			// ignore
		}
	}
}

/**
 * Запускает нативный бинарь (`1cv8`, `ibcmd`, `1cedtcli`) с таймаутом, `CancellationToken`,
 * декодированием CP866/UTF-8 и маскированием секретов.
 */
export function runNativeProcess(options: {
	readonly binary: string;
	readonly args: readonly string[];
	readonly cwd?: string;
	readonly timeoutMs?: number;
	readonly token?: vscode.CancellationToken;
	readonly outLogPath?: string;
	readonly secretsToMask?: readonly (string | undefined)[];
}): Promise<NativeProcessResult> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_IB_OP_TIMEOUT_MS;
	const secrets = options.secretsToMask ?? [];

	return new Promise<NativeProcessResult>((resolve) => {
		const startedAt = Date.now();
		if (options.token?.isCancellationRequested) {
			resolve({ ok: false, exitCode: -1, output: '', timedOut: false, cancelled: true, durationMs: 0 });
			return;
		}

		let settled = false;
		let timedOut = false;
		let cancelled = false;
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];

		const child = spawn(options.binary, options.args, {
			cwd: options.cwd,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
			detached: process.platform !== 'win32',
		});

		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child.pid);
		}, timeoutMs);

		const cancelSub = options.token?.onCancellationRequested(() => {
			cancelled = true;
			killTree(child.pid);
		});

		const finish = (exitCode: number): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			cancelSub?.dispose();

			let fileLog = '';
			if (options.outLogPath && fssync.existsSync(options.outLogPath)) {
				try {
					fileLog = decodeProcessOutput(fssync.readFileSync(options.outLogPath)).replace(/^\uFEFF/, '').trim();
				} catch {
					// ignore
				}
			}

			const combined = [
				decodeProcessOutput(Buffer.concat(stdoutChunks)),
				decodeProcessOutput(Buffer.concat(stderrChunks)),
				fileLog,
			]
				.filter(Boolean)
				.join('\n')
				.trim();

			const output = maskSecrets(combined, secrets);
			resolve({
				ok: exitCode === 0 && !timedOut && !cancelled,
				exitCode,
				output,
				timedOut,
				cancelled,
				durationMs: Date.now() - startedAt,
			});
		};

		child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
		child.on('error', (err) => {
			stderrChunks.push(Buffer.from(err.message, 'utf8'));
			finish(-1);
		});
		child.on('close', (code) => finish(code ?? -1));
	});
}

/**
 * Разрешает бинарь платформы 1С (`1cv8`, `1cv8c`, `ibcmd`, `rac`, `ras`) с учётом
 * строгого приоритета версий: `ibLaunchVersion` → `v8iVersion` → `1c-agy-tools.platform.version` →
 * `DT-INF/PROJECT.PMF` → `1cestart.cfg DefaultVersion` → максимальная установленная.
 */
export function resolvePlatformBinaryForIb(
	tool: PlatformTool,
	requestedVersion?: string,
	projectRoot?: string,
	ibLaunchVersion?: string
): string | undefined {
	const effectiveVersion = projectPlatformVersion(projectRoot, {
		ibLaunchVersion,
		v8iVersion: requestedVersion,
	});
	return resolvePlatformBinaryInRoots(projectPlatformRoots(projectRoot), tool, {
		requestedVersion: effectiveVersion,
	});
}

/**
 * Выполняет вызов `1cv8` и при ошибке несоответствия версий клиента и сервера (`X - Y`)
 * один раз автоматически повторяет его локальным `1cv8` нужной версии сервера `Y`.
 */
export async function run1cv8WithVersionRetry(options: {
	readonly binary: string;
	readonly args: readonly string[];
	readonly cwd?: string;
	readonly timeoutMs?: number;
	readonly token?: vscode.CancellationToken;
	readonly outLogPath?: string;
	readonly secretsToMask?: readonly (string | undefined)[];
	readonly projectRoot?: string;
	readonly runProcess?: typeof runNativeProcess;
	readonly resolveBinary?: (version: string) => string | undefined;
}): Promise<NativeProcessResult> {
	const execFn = options.runProcess ?? runNativeProcess;
	const firstRes = await execFn({
		binary: options.binary,
		args: options.args,
		cwd: options.cwd,
		timeoutMs: options.timeoutMs,
		token: options.token,
		outLogPath: options.outLogPath,
		secretsToMask: options.secretsToMask,
	});
	if (firstRes.ok || firstRes.cancelled || firstRes.timedOut) {
		return firstRes;
	}
	const mismatch = parseServerVersionMismatch(firstRes.output);
	if (!mismatch) {
		return firstRes;
	}
	const resolveFn =
		options.resolveBinary ??
		((ver: string) =>
			resolvePlatformBinaryInRoots(projectPlatformRoots(options.projectRoot), '1cv8', {
				requestedVersion: ver,
			}));
	const retryBinary = resolveFn(mismatch.serverVersion);
	if (!retryBinary || path.resolve(retryBinary).toLowerCase() === path.resolve(options.binary).toLowerCase()) {
		return firstRes;
	}
	log.info(
		`автоподбор версии платформы 1cv8: ${mismatch.clientVersion} → ${mismatch.serverVersion} (${retryBinary})`
	);
	return execFn({
		binary: retryBinary,
		args: options.args,
		cwd: options.cwd,
		timeoutMs: options.timeoutMs,
		token: options.token,
		outLogPath: options.outLogPath,
		secretsToMask: options.secretsToMask,
	});
}

/**
 * Готовит аргументы `1cedtcli` (без зависимости от `VRunnerManager`) с корректной JVM через `-ini-file`.
 */
export function prepareNativeEdtCli(projectRoot?: string): {
	readonly installation?: EdtInstallation;
	readonly prefixArgs: string[];
	readonly timeoutMs: number;
	readonly error?: string;
} {
	const cfg = projectConfiguration(projectRoot);
	const edtPath = cfg.get<string>('edt.path', '');
	const edtVersion = cfg.get<string>('edt.version', '');
	const edtJava = cfg.get<string>('edt.java', '').trim();
	const edtVmArgs = cfg.get<string[]>('edt.vmargs', []);
	const timeoutSec = cfg.get<number>('edt.timeoutSeconds', 1800);

	const { installations } = findEdtInstallations(edtPath);
	const installation = pickEdtInstallation(installations, edtVersion);
	if (!installation) {
		return {
			prefixArgs: [],
			timeoutMs: timeoutSec * 1000,
			error: '1С:EDT не найдена. Установите 1С:EDT или укажите каталог в настройке «1c-agy-tools.edt.path».',
		};
	}

	let iniFile: string | undefined;
	const iniPath = path.join(path.dirname(installation.cli), '1cedt.ini');
	const iniText = fssync.existsSync(iniPath) ? fssync.readFileSync(iniPath, 'utf8') : undefined;
	let binDir: string | undefined;
	if (edtJava) {
		const base = path.basename(edtJava).toLowerCase();
		binDir =
			base === 'java' || base === 'java.exe' || base === 'javaw' || base === 'javaw.exe'
				? path.dirname(edtJava)
				: edtJava;
	} else if (iniText) {
		const prefsPath = path.join(edtStartDataDirectory(), 'preferences.json');
		const prefsText = fssync.existsSync(prefsPath) ? fssync.readFileSync(prefsPath, 'utf8') : undefined;
		const exe = launcherJava(iniText, prefsText, true);
		if (exe) {
			binDir = path.dirname(exe);
		}
	}
	if (binDir) {
		const tmpIni = path.join(
			os.tmpdir(),
			'1c-agy-tools',
			'edt-ini',
			`${installation.cli.replace(/[^\w.+-]+/g, '_')}.ini`
		);
		fssync.mkdirSync(path.dirname(tmpIni), { recursive: true });
		fssync.writeFileSync(tmpIni, iniSetVm(iniText ?? '', binDir), 'utf8');
		iniFile = tmpIni;
	}

	const prefixArgs: string[] = [...(iniFile ? ['-ini-file', iniFile] : [])];
	if (edtVmArgs.length > 0) {
		prefixArgs.push('-vmargs', ...edtVmArgs);
	}
	return {
		installation,
		prefixArgs,
		timeoutMs: Math.max(60_000, timeoutSec * 1000),
	};
}

/**
 * Разрешает учётные данные ИБ из привязок/SecretStorage/`.env` и при необходимости запрашивает у пользователя.
 */
export async function resolveOrPromptIbCredentials(
	entry: { id?: string; infobaseId?: string; name: string; connect: string; ibUser?: string },
	context: vscode.ExtensionContext | undefined,
	projectRoot?: string,
	options: { promptIfMissing?: boolean; forcePrompt?: boolean } = {}
): Promise<IbCredentials | undefined> {
	let knownUser = entry.ibUser?.trim() || '';
	if (!knownUser && projectRoot) {
		const links = await readInfobaseLinks(projectRoot);
		const matched = links.links.find(
			(l) => l.connect.trim().toLowerCase() === entry.connect.trim().toLowerCase()
		);
		if (matched?.ibUser) {
			knownUser = matched.ibUser;
		} else {
			try {
				const envDetected = detectDevInfobaseFromEnv(projectRoot);
				if (
					envDetected &&
					envDetected.entry.connect.trim().toLowerCase() === entry.connect.trim().toLowerCase()
				) {
					knownUser = envDetected.entry.ibUser ?? '';
				}
			} catch {
				// ignore unsafe env in lookup
			}
		}
	}

	let knownPwd = await resolveInfobasePassword(context?.secrets, entry);
	if (knownPwd === undefined && projectRoot) {
		try {
			const envDetected = detectDevInfobaseFromEnv(projectRoot);
			if (
				envDetected &&
				envDetected.entry.connect.trim().toLowerCase() === entry.connect.trim().toLowerCase() &&
				envDetected.password
			) {
				knownPwd = envDetected.password;
			}
		} catch {
			// ignore
		}
	}

	if (!options.forcePrompt && (knownUser || !options.promptIfMissing)) {
		return { user: knownUser, password: knownPwd ?? '' };
	}
	if (!options.promptIfMissing && !options.forcePrompt) {
		return { user: knownUser, password: knownPwd ?? '' };
	}

	const userInput = await vscode.window.showInputBox({
		title: `Учётные данные ИБ «${entry.name}»`,
		prompt: 'Имя пользователя ИБ (оставьте пустым для аутентификации ОС / без пароля)',
		value: knownUser,
	});
	if (userInput === undefined) {
		return undefined;
	}
	const user = userInput.trim();
	if (!user) {
		return { user: '', password: '' };
	}
	const pwdInput = await vscode.window.showInputBox({
		title: `Пароль пользователя «${user}» (${entry.name})`,
		prompt: 'Пароль ИБ (будет сохранён в SecretStorage)',
		password: true,
		value: '',
	});
	if (pwdInput === undefined) {
		return undefined;
	}
	if (context?.secrets && pwdInput) {
		await storeInfobasePassword(context.secrets, entry.connect, pwdInput);
	}
	return { user, password: pwdInput };
}

function buildBaseDesignerArgs(connect: string, creds?: IbCredentials, outLogPath?: string): string[] {
	const ibArgs = parseIbConnectionArgs(connect);
	if (ibArgs.length === 0) {
		throw new Error(`Не удалось разобрать строку подключения к ИБ: ${connect}`);
	}
	const args = ['DESIGNER', '/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash', ...ibArgs];
	if (creds?.user) {
		args.push('/N', creds.user);
		if (creds.password) {
			args.push('/P', creds.password);
		}
	}
	if (outLogPath) {
		args.push('/Out', outLogPath);
	}
	return args;
}

/**
 * Выбирает проект рабочей области для операций над ИБ.
 */
export async function pickWorkspaceProjectForIb(
	preferredRoot?: string
): Promise<string | undefined> {
	if (preferredRoot && fssync.existsSync(preferredRoot)) {
		return preferredRoot;
	}
	const current = currentRoot();
	const all = await listProjects();
	if (all.length === 0) {
		const picked = await vscode.window.showOpenDialog({
			canSelectFolders: true,
			canSelectFiles: false,
			canSelectMany: false,
			openLabel: 'Выбрать каталог проекта 1С',
		});
		return picked?.[0]?.fsPath;
	}
	if (all.length === 1) {
		return all[0].root;
	}
	const choice = await vscode.window.showQuickPick(
		all.map((p) => ({
			label: p.name,
			description: p.root,
			detail: p.root === current ? 'текущий проект' : undefined,
			root: p.root,
		})),
		{ title: 'Выберите проект 1С', placeHolder: 'Проект для операции с ИБ' }
	);
	return choice?.root;
}

/**
 * Обновляет информационную базу из исходников проекта (EDT → XML через `1cedtcli`, затем `1cv8 DESIGNER /LoadConfigFromFiles /UpdateDBCfg`).
 */
export async function updateInfobaseFromProject(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	projectRoot: string,
	context: vscode.ExtensionContext | undefined
): Promise<boolean> {
	if (!ensureWorkspaceTrusted('обновление ИБ из проекта')) {
		return false;
	}
	assertSafeInfobaseOperation(entry.connect, projectRoot);

	const launchProfile = getInfobaseLaunchProfile(entry, projectRoot, context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, projectRoot, launchProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return false;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, projectRoot, { promptIfMissing: false });
	if (!creds) {
		return false;
	}

	const layout = await resolveProjectLayout(projectRoot);
	const cfgSource = layout.configuration;
	if (!cfgSource) {
		void vscode.window.showErrorMessage(`В проекте «${projectRoot}» не найдена конфигурация 1С.`);
		return false;
	}
	const cfgDir = path.resolve(projectRoot, cfgSource.dir);
	const stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-ib-upd-'));

	try {
		return await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Обновление ИБ «${entry.name}» из проекта`,
				cancellable: true,
			},
			async (progress, token) => {
				let xmlDir = cfgDir;
				if (cfgSource.format === 'edt' || isEdtProject(cfgDir)) {
					progress.report({ message: 'Экспорт проекта 1C:EDT в XML…' });
					const edt = prepareNativeEdtCli(projectRoot);
					if (edt.error || !edt.installation) {
						void vscode.window.showErrorMessage(edt.error ?? '1С:EDT не найдена.');
						return false;
					}
					const edtWs = path.join(stagingRoot, 'edt-ws');
					xmlDir = path.join(stagingRoot, 'xml');
					await fs.mkdir(edtWs, { recursive: true });
					await fs.mkdir(xmlDir, { recursive: true });

					const projectName = readEdtProjectName(cfgDir);
					// Импорт существующего проекта в изолированную workspace + export
					const regRes = await runNativeProcess({
						binary: edt.installation.cli,
						args: [...edt.prefixArgs, '-data', edtWs, '-command', 'import', '--project', cfgDir],
						cwd: projectRoot,
						timeoutMs: edt.timeoutMs,
						token,
					});
					if (!regRes.ok && !regRes.output.toLowerCase().includes('already exist')) {
						void vscode.window.showErrorMessage(
							`Ошибка подключения проекта к 1cedtcli: ${regRes.output || `код ${regRes.exitCode}`}`
						);
						return false;
					}
					const expRes = await runNativeProcess({
						binary: edt.installation.cli,
						args: [
							...edt.prefixArgs,
							...buildEdtExportArgs({ edtWorkspaceDir: edtWs, edtProjectName: projectName, xmlDir }),
						],
						cwd: projectRoot,
						timeoutMs: edt.timeoutMs,
						token,
					});
					if (!expRes.ok) {
						void vscode.window.showErrorMessage(
							`Ошибка экспорта EDT в XML: ${expRes.output || `код ${expRes.exitCode}`}`
						);
						return false;
					}
				}

				progress.report({ message: 'Загрузка конфигурации и обновление БД…' });
				const outLog = path.join(stagingRoot, 'designer-update.log');
				const loadArgs = buildBaseDesignerArgs(entry.connect, creds);
				loadArgs.push('/LoadConfigFromFiles', xmlDir, '/UpdateDBCfg', '-Server', '-Dynamic-', '/Out', outLog);
				let res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args: loadArgs,
					cwd: projectRoot,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot,
				});

				if (!res.ok) {
					const lockInfo = analyzeExclusiveLockFailure(res.output);
					let shouldForceRetry = false;
					if (lockInfo.isExclusiveLock) {
						if (lockInfo.onlyBackgroundJobs) {
							log.warn(
								`обновление ИБ «${entry.name}»: обнаружены блокирующие фоновые задания (${lockInfo.blockingApps.length}) — повтор с -SessionTerminate force`
							);
							progress.report({ message: 'Завершение фоновых заданий и повторное обновление БД…' });
							shouldForceRetry = true;
						} else {
							const uniqueApps = [...new Set(lockInfo.blockingApps)];
							const appsHint = uniqueApps.length > 0 ? ` (${uniqueApps.join(', ')})` : '';
							const choice = await vscode.window.showWarningMessage(
								`ИБ «${entry.name}» заблокирована активными сеансами${appsHint}. Завершить их и повторить обновление конфигурации БД?`,
								{ modal: true },
								'Завершить сеансы и обновить БД',
								'Отмена'
							);
							shouldForceRetry = choice === 'Завершить сеансы и обновить БД';
						}
					}
					if (shouldForceRetry) {
						const retryArgs = buildBaseDesignerArgs(entry.connect, creds);
						if (lockInfo.hasUpdateDbStage) {
							retryArgs.push('/UpdateDBCfg', '-Server', '-Dynamic-', '-SessionTerminate', 'force', '/Out', outLog);
						} else {
							retryArgs.push(
								'/LoadConfigFromFiles',
								xmlDir,
								'/UpdateDBCfg',
								'-Server',
								'-Dynamic-',
								'-SessionTerminate',
								'force',
								'/Out',
								outLog
							);
						}
						res = await run1cv8WithVersionRetry({
							binary: bin1cv8,
							args: retryArgs,
							cwd: projectRoot,
							timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
							token,
							outLogPath: outLog,
							secretsToMask: [creds.password],
							projectRoot,
						});
					}
				}

				if (!res.ok) {
					log.warn(`обновление ИБ «${entry.name}» завершилось с ошибкой (${res.exitCode}): ${res.output}`);
					void vscode.window.showErrorMessage(
						`Не удалось обновить ИБ «${entry.name}»: ${res.output || `код ${res.exitCode}`}`
					);
					return false;
				}
				void vscode.window.showInformationMessage(`ИБ «${entry.name}» успешно обновлена из проекта.`);
				return true;
			}
		);
	} finally {
		await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Выгружает конфигурацию (`.cf`) или расширение (`.cfe`) из ИБ через `1cv8 DESIGNER /DumpCfg`.
 */
export async function dumpConfigToFile(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	context: vscode.ExtensionContext | undefined,
	options: { extensionName?: string } = {}
): Promise<string | undefined> {
	if (!ensureWorkspaceTrusted('выгрузка конфигурации ИБ')) {
		return undefined;
	}
	assertSafeInfobaseOperation(entry.connect, currentRoot());

	const dumpLaunchProfile = getInfobaseLaunchProfile(entry, currentRoot(), context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, currentRoot(), dumpLaunchProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return undefined;
	}

	const isCfe = Boolean(options.extensionName?.trim());
	const uri = await vscode.window.showSaveDialog({
		title: isCfe ? `Сохранить расширение (${options.extensionName})` : `Сохранить конфигурацию (${entry.name})`,
		defaultUri: vscode.Uri.file(
			path.join(currentRoot() ?? os.homedir(), `${options.extensionName || entry.name}.${isCfe ? 'cfe' : 'cf'}`)
		),
		filters: isCfe ? { 'Расширение 1С': ['cfe'] } : { 'Конфигурация 1С': ['cf'] },
	});
	if (!uri) {
		return undefined;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, currentRoot(), { promptIfMissing: false });
	if (!creds) {
		return undefined;
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-dumpcfg-'));
	const outLog = path.join(tmpDir, 'dumpcfg.log');
	try {
		const ok = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Выгрузка ${isCfe ? 'расширения' : 'конфигурации'} «${entry.name}»`,
				cancellable: true,
			},
			async (_progress, token) => {
				const args = buildBaseDesignerArgs(entry.connect, creds);
				args.push('/DumpCfg', uri.fsPath);
				if (options.extensionName?.trim()) {
					args.push('-Extension', options.extensionName.trim());
				}
				args.push('/Out', outLog);
				const res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot: currentRoot(),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(`Ошибка выгрузки: ${res.output || `код ${res.exitCode}`}`);
					return false;
				}
				return true;
			}
		);
		if (ok) {
			void vscode.window.showInformationMessage(`Файл сохранён: ${uri.fsPath}`);
			return uri.fsPath;
		}
		return undefined;
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Выбирает целевую информационную базу для загрузки артефакта (`.cf`/`.cfe`/`.dt`)
 * из `.agt/infobase-links.json`, `.env` (`DEV_IB_*`) и общего списка `ibases.v8i`.
 * Защищено проверкой `assertSafeInfobaseOperation`.
 */
export async function pickInfobaseTargetForArtifact(
	projectRoot?: string
): Promise<(Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string }) | undefined> {
	const root = projectRoot ?? currentRoot();
	type TargetCandidate = Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & {
		ibUser?: string;
		source: string;
	};
	const candidates: TargetCandidate[] = [];
	const seen = new Set<string>();

	const tryAdd = (candidate: TargetCandidate): void => {
		const connect = candidate.connect?.trim();
		if (!connect) {
			return;
		}
		try {
			assertSafeInfobaseOperation(connect, root);
		} catch {
			return;
		}
		const key = connect.toLowerCase();
		if (seen.has(key)) {
			return;
		}
		seen.add(key);
		candidates.push({ ...candidate, connect });
	};

	if (root) {
		const linksFile = readInfobaseLinksSync(root);
		for (const link of linksFile.links) {
			tryAdd({
				id: link.infobaseId ?? link.id,
				name: link.name,
				connect: link.connect,
				version: link.platformVersion,
				ibUser: link.ibUser,
				source: 'Привязка проекта',
			});
		}
		try {
			const envDetected = detectDevInfobaseFromEnv(root);
			if (envDetected) {
				tryAdd({
					id: envDetected.entry.id,
					name: envDetected.entry.name,
					connect: envDetected.entry.connect,
					version: envDetected.entry.platformVersion,
					ibUser: envDetected.entry.ibUser,
					source: '.env',
				});
			}
		} catch {
			// ignore unsafe .env connection
		}
	}

	for (const ib of readInfobases()) {
		tryAdd({
			id: ib.id,
			name: ib.name,
			connect: ib.connect,
			version: ib.version,
			source: 'Список ИБ (v8i)',
		});
	}

	if (candidates.length === 0) {
		void vscode.window.showWarningMessage(
			'Не найдено доступных информационных баз для загрузки артефакта. Добавьте привязку в .agt/infobase-links.json или .env.'
		);
		return undefined;
	}

	const picked = await vscode.window.showQuickPick(
		candidates.map((c) => ({
			label: c.name,
			description: c.source,
			detail: c.connect,
			entry: c,
		})),
		{
			title: 'Выберите целевую информационную базу',
			placeHolder: 'Информационная база для загрузки артефакта',
			matchOnDescription: true,
			matchOnDetail: true,
		}
	);
	return picked?.entry;
}

/**
 * Загружает `.cf` или `.cfe` в информационную базу (`/LoadCfg` + `/UpdateDBCfg`).
 */
export async function loadConfigFromFile(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	context: vscode.ExtensionContext | undefined,
	options: { extensionName?: string; filePath?: string } = {}
): Promise<boolean> {
	if (!ensureWorkspaceTrusted('загрузка конфигурации в ИБ')) {
		return false;
	}
	assertSafeInfobaseOperation(entry.connect, currentRoot());

	const loadLaunchProfile = getInfobaseLaunchProfile(entry, currentRoot(), context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, currentRoot(), loadLaunchProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return false;
	}

	let filePath = options.filePath?.trim();
	if (!filePath) {
		const picked = await vscode.window.showOpenDialog({
			title: `Загрузить файл конфигурации в «${entry.name}»`,
			canSelectMany: false,
			filters: { 'Конфигурация / Расширение 1С': ['cf', 'cfe'] },
		});
		filePath = picked?.[0]?.fsPath;
	}
	if (!filePath) {
		return false;
	}

	const isCfe = filePath.toLowerCase().endsWith('.cfe');
	let extensionName = options.extensionName?.trim();
	if (isCfe && !extensionName) {
		extensionName = (
			await vscode.window.showInputBox({
				title: 'Имя расширения',
				prompt: 'Укажите имя расширения в ИБ для загрузки .cfe',
				value: path.basename(filePath, path.extname(filePath)),
			})
		)?.trim();
		if (!extensionName) {
			return false;
		}
	}

	const confirm = await vscode.window.showWarningMessage(
		`Загрузить «${path.basename(filePath)}» в ИБ «${entry.name}» и обновить конфигурацию БД?`,
		{ modal: true },
		'Загрузить'
	);
	if (confirm !== 'Загрузить') {
		return false;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, currentRoot(), { promptIfMissing: false });
	if (!creds) {
		return false;
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-loadcfg-'));
	const outLog = path.join(tmpDir, 'loadcfg.log');
	try {
		return await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Загрузка «${path.basename(filePath)}» в ИБ «${entry.name}»`,
				cancellable: true,
			},
			async (_progress, token) => {
				const args = buildBaseDesignerArgs(entry.connect, creds);
				args.push('/LoadCfg', filePath);
				if (extensionName) {
					args.push('-Extension', extensionName);
				}
				args.push('/UpdateDBCfg', '/Out', outLog);
				const res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot: currentRoot(),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(`Ошибка загрузки: ${res.output || `код ${res.exitCode}`}`);
					return false;
				}
				void vscode.window.showInformationMessage(`Конфигурация «${path.basename(filePath)}» загружена в «${entry.name}».`);
				return true;
			}
		);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Выгружает информационную базу в `.dt` (`/DumpIB`).
 */
export async function dumpInfobaseToDt(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	context: vscode.ExtensionContext | undefined
): Promise<string | undefined> {
	if (!ensureWorkspaceTrusted('выгрузка ИБ в .dt')) {
		return undefined;
	}
	assertSafeInfobaseOperation(entry.connect, currentRoot());

	const dumpDtProfile = getInfobaseLaunchProfile(entry, currentRoot(), context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, currentRoot(), dumpDtProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return undefined;
	}

	const uri = await vscode.window.showSaveDialog({
		title: `Выгрузить ИБ «${entry.name}» в .dt`,
		defaultUri: vscode.Uri.file(path.join(currentRoot() ?? os.homedir(), `${entry.name}.dt`)),
		filters: { 'Выгрузка ИБ 1С': ['dt'] },
	});
	if (!uri) {
		return undefined;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, currentRoot(), { promptIfMissing: false });
	if (!creds) {
		return undefined;
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-dumpib-'));
	const outLog = path.join(tmpDir, 'dumpib.log');
	try {
		const ok = await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Выгрузка ИБ «${entry.name}» в .dt`,
				cancellable: true,
			},
			async (_progress, token) => {
				const args = buildBaseDesignerArgs(entry.connect, creds, outLog);
				args.push('/DumpIB', uri.fsPath);
				const res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot: currentRoot(),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(`Ошибка выгрузки .dt: ${res.output || `код ${res.exitCode}`}`);
					return false;
				}
				return true;
			}
		);
		if (ok) {
			void vscode.window.showInformationMessage(`Выгрузка ИБ сохранена: ${uri.fsPath}`);
			return uri.fsPath;
		}
		return undefined;
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Загружает информационную базу из `.dt` (`/RestoreIB`) с обязательным модальным подтверждением.
 */
export async function restoreInfobaseFromDt(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	context: vscode.ExtensionContext | undefined,
	options: { filePath?: string } = {}
): Promise<boolean> {
	if (!ensureWorkspaceTrusted('загрузка ИБ из .dt')) {
		return false;
	}
	assertSafeInfobaseOperation(entry.connect, currentRoot());

	const restoreDtProfile = getInfobaseLaunchProfile(entry, currentRoot(), context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, currentRoot(), restoreDtProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return false;
	}

	let dtPath = options.filePath?.trim();
	if (!dtPath) {
		const picked = await vscode.window.showOpenDialog({
			title: `Восстановить ИБ «${entry.name}» из .dt`,
			canSelectMany: false,
			filters: { 'Выгрузка ИБ 1С': ['dt'] },
		});
		dtPath = picked?.[0]?.fsPath;
	}
	if (!dtPath) {
		return false;
	}

	const confirm = await vscode.window.showWarningMessage(
		`Восстановить ИБ «${entry.name}» из «${path.basename(dtPath)}»? Текущие данные базы будут полностью перезаписаны!`,
		{ modal: true },
		'Восстановить'
	);
	if (confirm !== 'Восстановить') {
		return false;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, currentRoot(), { promptIfMissing: false });
	if (!creds) {
		return false;
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-restoreib-'));
	const outLog = path.join(tmpDir, 'restoreib.log');
	try {
		return await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Восстановление ИБ «${entry.name}» из .dt`,
				cancellable: true,
			},
			async (_progress, token) => {
				const args = buildBaseDesignerArgs(entry.connect, creds, outLog);
				args.push('/RestoreIB', dtPath);
				const res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot: currentRoot(),
				});
				if (!res.ok) {
					void vscode.window.showErrorMessage(
						`Ошибка восстановления из .dt: ${res.output || `код ${res.exitCode}`}`
					);
					return false;
				}
				void vscode.window.showInformationMessage(`ИБ «${entry.name}» восстановлена из «${path.basename(dtPath)}».`);
				return true;
			}
		);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Запускает проверку конфигурации ИБ (`1cv8 DESIGNER /CheckConfig`).
 */
export async function checkInfobaseConfig(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	context: vscode.ExtensionContext | undefined
): Promise<boolean> {
	if (!ensureWorkspaceTrusted('проверка конфигурации ИБ')) {
		return false;
	}
	assertSafeInfobaseOperation(entry.connect, currentRoot());

	const checkLaunchProfile = getInfobaseLaunchProfile(entry, currentRoot(), context?.globalState);
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', entry.version, currentRoot(), checkLaunchProfile.platformVersion);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return false;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, currentRoot(), { promptIfMissing: false });
	if (!creds) {
		return false;
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-checkcfg-'));
	const outLog = path.join(tmpDir, 'checkcfg.log');
	try {
		return await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Проверка конфигурации ИБ «${entry.name}»`,
				cancellable: true,
			},
			async (_progress, token) => {
				const args = buildBaseDesignerArgs(entry.connect, creds, outLog);
				args.push('/CheckConfig', '-ConfigLogIntegrity', '-ThinClient', '-Server');
				const res = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args,
					timeoutMs: DEFAULT_IB_OP_TIMEOUT_MS,
					token,
					outLogPath: outLog,
					secretsToMask: [creds.password],
					projectRoot: currentRoot(),
				});
				if (res.output) {
					log.info(`CheckConfig «${entry.name}»:\n${res.output}`);
				}
				if (!res.ok) {
					const choice = await vscode.window.showWarningMessage(
						`Проверка конфигурации «${entry.name}» выявила ошибки (код ${res.exitCode}).`,
						'Открыть журнал'
					);
					if (choice === 'Открыть журнал') {
						logger.show();
					}
					return false;
				}
				void vscode.window.showInformationMessage(`Проверка конфигурации ИБ «${entry.name}» завершена без ошибок.`);
				return true;
			}
		);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

/**
 * Запускает отладку RDBG (`type: '1c-agy-tools'`) для выбранной информационной базы и проекта.
 */
export async function launchInfobaseRdbgDebug(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'version' | 'id'> & { ibUser?: string },
	projectRoot: string | undefined,
	context: vscode.ExtensionContext | undefined
): Promise<boolean> {
	if (!ensureWorkspaceTrusted('отладка 1С (RDBG)')) {
		return false;
	}
	assertSafeInfobaseOperation(entry.connect, projectRoot);

	const resolvedRoot = await pickWorkspaceProjectForIb(projectRoot);
	if (!resolvedRoot) {
		void vscode.window.showWarningMessage('Для запуска отладки RDBG выберите каталог проекта с исходным кодом 1С.');
		return false;
	}

	const normalizedConn = normalizeDebugConnectionString(entry.connect);
	if (!normalizedConn) {
		void vscode.window.showErrorMessage(`Не удалось разобрать строку подключения для отладки: ${entry.connect}`);
		return false;
	}

	const creds = await resolveOrPromptIbCredentials(entry, context, resolvedRoot, { promptIfMissing: false });
	const layout = await resolveProjectLayout(resolvedRoot);
	const rootProject = layout.configuration ? path.resolve(resolvedRoot, layout.configuration.dir) : resolvedRoot;
	const extensions = layout.extensions.map((ext) => path.resolve(resolvedRoot, ext.dir));
	const rdbgProfile = getInfobaseLaunchProfile(entry, resolvedRoot, context?.globalState);
	const effectiveVersion = projectPlatformVersion(resolvedRoot, {
		ibLaunchVersion: rdbgProfile.platformVersion,
		v8iVersion: entry.version,
	});
	const platform = resolvePlatformVersionInRoots(projectPlatformRoots(resolvedRoot), effectiveVersion);

	const debugConfig: vscode.DebugConfiguration = {
		name: `Отладка 1С: ${entry.name}`,
		type: DEBUG_TYPE,
		request: 'launch',
		rootProject,
		connectionString: normalizedConn,
		debugServerHost: 'localhost',
		debugServerPort: 1550,
		autoAttachTypes: ['ManagedClient', 'Server'],
		...(extensions.length > 0 ? { extensions } : {}),
		...(creds?.user ? { user: creds.user } : {}),
		...(creds?.password ? { password: creds.password } : {}),
		...(platform ? { platformPath: platform.root, platformVersion: platform.version } : {}),
	};

	const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(resolvedRoot));
	return vscode.debug.startDebugging(folder, debugConfig);
}

/**
 * Открывает окно сравнения ИБ с проектом через общий контракт `COMPARE_OPEN_COMMAND`.
 */
export async function compareInfobaseWithProject(
	entry: Pick<InfobaseEntry, 'name' | 'connect' | 'id'> & { ibUser?: string },
	projectRoot?: string
): Promise<void> {
	assertSafeInfobaseOperation(entry.connect, projectRoot);
	const resolvedRoot = await pickWorkspaceProjectForIb(projectRoot);
	if (!resolvedRoot) {
		return;
	}
	const args: CompareOpenArgs = {
		mode: 'twoWay',
		main: {
			kind: 'workspaceProject',
			target: resolvedRoot,
			label: path.basename(resolvedRoot),
		},
		other: {
			kind: 'infobase',
			target: entry.connect,
			label: entry.name,
			...(entry.ibUser ? { ibUser: entry.ibUser } : {}),
		},
	};
	await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, args);
}

export function linkEntryToInfobaseLike(link: InfobaseLinkEntry): InfobaseEntry & { ibUser?: string } {
	return {
		id: link.infobaseId ?? link.id,
		name: link.name,
		connect: link.connect,
		folder: '/',
		orderInList: 0,
		orderInTree: 0,
		...(link.ibUser ? { ibUser: link.ibUser } : {}),
	};
}
