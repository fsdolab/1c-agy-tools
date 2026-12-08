/**
 * Оркестрация контура синхронизации Хранилище Конфигурации 1С -> ИБ -> XML -> 1C:EDT -> ветка GitLab.
 * Поддерживает инкрементальный режим, многорепозиторную структуру (`cfg` + `cfe/*`),
 * хранение секретов в VS Code SecretStorage и генерацию .gitlab-ci.yml.
 *
 * @module repoSyncFeature
 */

import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/dotEnv';
import { bundledSbslScriptPath, resolveProjectElementExecutor, runElementScript } from '../../shared/elementScriptRunner';
import { logger } from '../../shared/logger';
import { notifyQuiet } from '../../shared/notify';
import { decodeProcessOutput } from '../../shared/processOutput';
import { parseAndMergeDotEnv } from '../agy/agyCore';
import {
	buildDesignerDumpXmlArgs,
	buildDesignerLoadXmlArgs,
	buildDesignerRepoUpdateArgs,
	buildEdtExportArgs,
	buildEdtImportArgs,
	extractGitlabProjectPath,
	generateGitlabSyncYaml,
	maskSecrets,
	parseGitlabOriginInfo,
	projectSecretKey,
	readEdtProjectName,
	type RepoSyncScope,
} from './repoSyncCore';

const log = logger.scope('repoSync');

const SECRET_IB_PASS = '1c-agy-tools.repoSync.ibPassword';
const SECRET_REPO_PASS = '1c-agy-tools.repoSync.repoPassword';
const SECRET_GITLAB_TOKEN = '1c-agy-tools.repoSync.gitlabToken';

export interface RepoSyncSettings {
	onecBinPath: string;
	edtCliPath: string;
	ibConnection: string;
	ibUser: string;
	repoCfgUrl: string;
	repoExtUrl: string;
	repoExtName: string;
	repoUser: string;
	cfgGitDir: string;
	cfgEdtDir: string;
	extGitDir: string;
	extEdtDir: string;
	xmlCfgDir: string;
	xmlExtDir: string;
	edtWorkspaceDir: string;
	targetBranch: string;
	scope: RepoSyncScope;
	incremental: boolean;
	autoPush: boolean;
	updateAgyDocs: boolean;
	hasIbPassword: boolean;
	hasRepoPassword: boolean;
}

interface ExecResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

function runProcess(
	command: string,
	args: string[],
	cwd: string,
	env?: NodeJS.ProcessEnv,
	onOutput?: (line: string) => void
): Promise<ExecResult> {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			cwd,
			env: env ?? process.env,
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		child.stdout?.on('data', (buf: Buffer) => {
			stdoutChunks.push(buf);
			onOutput?.(decodeProcessOutput(buf));
		});
		child.stderr?.on('data', (buf: Buffer) => {
			stderrChunks.push(buf);
			onOutput?.(decodeProcessOutput(buf));
		});
		child.on('error', (err) => {
			const stdout = decodeProcessOutput(Buffer.concat(stdoutChunks));
			const stderr = decodeProcessOutput(Buffer.concat(stderrChunks));
			resolve({ exitCode: 1, stdout, stderr: `${stderr}\n${err.message}`.trim() });
		});
		child.on('close', (code) => {
			const stdout = decodeProcessOutput(Buffer.concat(stdoutChunks));
			const stderr = decodeProcessOutput(Buffer.concat(stderrChunks));
			resolve({ exitCode: code ?? 1, stdout, stderr });
		});
	});
}

function getWorkspaceRoot(): string | undefined {
	const folders = vscode.workspace.workspaceFolders ?? [];
	return folders[0]?.uri.fsPath;
}

function resolve1cv8Binary(configuredPath: string): string {
	const trimmed = configuredPath.trim();
	if (!trimmed) {
		return process.platform === 'win32' ? '1cv8.exe' : '1cv8';
	}
	if (trimmed.toLowerCase().endsWith('1cv8.exe') || trimmed.endsWith('1cv8')) {
		return trimmed;
	}
	return path.join(trimmed, process.platform === 'win32' ? '1cv8.exe' : '1cv8');
}

function resolveEdtCliBinary(configuredPath: string): string {
	const trimmed = configuredPath.trim();
	if (!trimmed) {
		return process.platform === 'win32' ? '1cedtcli.bat' : '1cedtcli';
	}
	return trimmed;
}

function fileHashIfExists(filePath: string): string | undefined {
	if (!fssync.existsSync(filePath)) {
		return undefined;
	}
	return crypto.createHash('sha256').update(fssync.readFileSync(filePath)).digest('hex');
}

export class RepoSyncService {
	public constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly onLog?: (msg: string, level?: 'info' | 'warn' | 'error') => void
	) {}

	private emitLog(msg: string, level: 'info' | 'warn' | 'error' = 'info'): void {
		if (level === 'error') {
			log.error(msg);
		} else if (level === 'warn') {
			log.warn(msg);
		} else {
			log.info(msg);
		}
		this.onLog?.(msg, level);
	}

	private async getProjectSecret(baseKey: string, root: string): Promise<string | undefined> {
		const scoped = await this.context.secrets.get(projectSecretKey(baseKey, root));
		if (scoped !== undefined && scoped !== '') {
			return scoped;
		}
		return this.context.secrets.get(baseKey);
	}

	private async setProjectSecret(baseKey: string, root: string, value: string): Promise<void> {
		await this.context.secrets.store(projectSecretKey(baseKey, root), value);
	}

	public async readSettings(root: string): Promise<RepoSyncSettings> {
		const envPath = path.join(root, '.env');
		let env: Record<string, string> = {};
		if (fssync.existsSync(envPath)) {
			try {
				env = Object.fromEntries(parseDotEnv(await fs.readFile(envPath, 'utf8')));
			} catch {
				env = {};
			}
		}

		// Автоматическое определение многорепозиторной структуры (cfg + cfe/*), если .env ещё не заполнен
		const hasSplitCfg = fssync.existsSync(path.join(root, 'cfg', '.git'));
		const hasSplitExt = fssync.existsSync(path.join(root, 'cfe', 'osn', '.git'));
		const detectSingleSubdir = (baseDir: string, fallback: string): string => {
			try {
				const sub = fssync
					.readdirSync(baseDir, { withFileTypes: true })
					.find((d) => d.isDirectory() && !d.name.startsWith('.') && fssync.existsSync(path.join(baseDir, d.name, 'src')));
				return sub ? `./${path.relative(root, path.join(baseDir, sub.name)).replace(/\\/g, '/')}` : fallback;
			} catch {
				return fallback;
			}
		};

		const ibPass = await this.getProjectSecret(SECRET_IB_PASS, root);
		const repoPass = await this.getProjectSecret(SECRET_REPO_PASS, root);
		const rawScope = (env.SYNC_SCOPE ?? 'ext').trim();
		const scope: RepoSyncScope = rawScope === 'cfg' || rawScope === 'both' ? rawScope : 'ext';

		return {
			onecBinPath: env.ONEC_BIN_PATH ?? '',
			edtCliPath: env.EDT_CLI_PATH ?? '',
			ibConnection: env.SYNC_IB_CONNECTION ?? '',
			ibUser: env.SYNC_IB_USER ?? '',
			repoCfgUrl: env.SYNC_REPO_CFG_URL ?? '',
			repoExtUrl: env.SYNC_REPO_EXT_URL ?? '',
			repoExtName: env.SYNC_REPO_EXT_NAME ?? '',
			repoUser: env.SYNC_REPO_USER ?? '',
			cfgGitDir: env.SYNC_CFG_GIT_DIR ?? (hasSplitCfg ? './cfg' : '.'),
			cfgEdtDir: env.SYNC_CFG_EDT_DIR ?? (hasSplitCfg ? detectSingleSubdir(path.join(root, 'cfg'), './cfg/src') : './src'),
			extGitDir: env.SYNC_EXT_GIT_DIR ?? (hasSplitExt ? './cfe/osn' : '.'),
			extEdtDir: env.SYNC_EXT_EDT_DIR ?? (hasSplitExt ? detectSingleSubdir(path.join(root, 'cfe', 'osn'), './cfe/ext') : './ext'),
			xmlCfgDir: env.SYNC_XML_CFG_DIR ?? './build/xml-sync/cfg',
			xmlExtDir: env.SYNC_XML_EXT_DIR ?? './build/xml-sync/ext',
			edtWorkspaceDir: env.SYNC_EDT_WORKSPACE ?? './build/edt-workspace',
			targetBranch: env.SYNC_TARGET_BRANCH ?? '1C-REP',
			scope,
			incremental: env.SYNC_INCREMENTAL !== 'false',
			autoPush: env.SYNC_AUTO_PUSH === 'true',
			updateAgyDocs: env.SYNC_UPDATE_AGY_DOCS !== 'false',
			hasIbPassword: Boolean(ibPass),
			hasRepoPassword: Boolean(repoPass),
		};
	}

	public async saveSettings(
		root: string,
		settings: Partial<RepoSyncSettings>,
		secrets?: { ibPassword?: string; repoPassword?: string }
	): Promise<void> {
		const envPath = path.join(root, '.env');
		const existing = fssync.existsSync(envPath) ? await fs.readFile(envPath, 'utf8') : '';
		const updates: Record<string, string> = {};

		const stringMapping: Array<[keyof RepoSyncSettings, string]> = [
			['onecBinPath', 'ONEC_BIN_PATH'],
			['edtCliPath', 'EDT_CLI_PATH'],
			['ibConnection', 'SYNC_IB_CONNECTION'],
			['ibUser', 'SYNC_IB_USER'],
			['repoCfgUrl', 'SYNC_REPO_CFG_URL'],
			['repoExtUrl', 'SYNC_REPO_EXT_URL'],
			['repoExtName', 'SYNC_REPO_EXT_NAME'],
			['repoUser', 'SYNC_REPO_USER'],
			['cfgGitDir', 'SYNC_CFG_GIT_DIR'],
			['cfgEdtDir', 'SYNC_CFG_EDT_DIR'],
			['extGitDir', 'SYNC_EXT_GIT_DIR'],
			['extEdtDir', 'SYNC_EXT_EDT_DIR'],
			['xmlCfgDir', 'SYNC_XML_CFG_DIR'],
			['xmlExtDir', 'SYNC_XML_EXT_DIR'],
			['edtWorkspaceDir', 'SYNC_EDT_WORKSPACE'],
			['targetBranch', 'SYNC_TARGET_BRANCH'],
			['scope', 'SYNC_SCOPE'],
		];
		for (const [prop, envName] of stringMapping) {
			const val = settings[prop];
			if (typeof val === 'string') {
				updates[envName] = val;
			}
		}
		if (settings.incremental !== undefined) {
			updates.SYNC_INCREMENTAL = String(settings.incremental);
		}
		if (settings.autoPush !== undefined) {
			updates.SYNC_AUTO_PUSH = String(settings.autoPush);
		}
		if (settings.updateAgyDocs !== undefined) {
			updates.SYNC_UPDATE_AGY_DOCS = String(settings.updateAgyDocs);
		}

		if (Object.keys(updates).length > 0) {
			await fs.writeFile(envPath, parseAndMergeDotEnv(existing, updates), 'utf8');
		}
		if (secrets?.ibPassword !== undefined && secrets.ibPassword !== '') {
			await this.setProjectSecret(SECRET_IB_PASS, root, secrets.ibPassword);
		}
		if (secrets?.repoPassword !== undefined && secrets.repoPassword !== '') {
			await this.setProjectSecret(SECRET_REPO_PASS, root, secrets.repoPassword);
		}
	}

	public async promptPasswords(): Promise<void> {
		const root = getWorkspaceRoot();
		const ibPass = await vscode.window.showInputBox({
			prompt: 'Пароль администратора информационной базы (сохраняется в SecretStorage)',
			password: true,
			ignoreFocusOut: true,
		});
		if (ibPass !== undefined) {
			if (root) {
				await this.setProjectSecret(SECRET_IB_PASS, root, ibPass);
			} else {
				await this.context.secrets.store(SECRET_IB_PASS, ibPass);
			}
		}
		const repoPass = await vscode.window.showInputBox({
			prompt: 'Пароль пользователя Хранилища конфигурации 1С (сохраняется в SecretStorage)',
			password: true,
			ignoreFocusOut: true,
		});
		if (repoPass !== undefined) {
			if (root) {
				await this.setProjectSecret(SECRET_REPO_PASS, root, repoPass);
			} else {
				await this.context.secrets.store(SECRET_REPO_PASS, repoPass);
			}
		}
		notifyQuiet('Пароли для синхронизации сохранены в SecretStorage');
	}

	public async updateIbFromRepositories(rootOverride?: string): Promise<boolean> {
		const root = rootOverride ?? getWorkspaceRoot();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте папку проекта.');
			return false;
		}
		const s = await this.readSettings(root);
		if (!s.ibConnection.trim()) {
			void vscode.window.showWarningMessage('Укажите строку подключения к ИБ (SYNC_IB_CONNECTION) в настройках Хранилища.');
			return false;
		}

		const ibPass = await this.getProjectSecret(SECRET_IB_PASS, root);
		const repoPass = await this.getProjectSecret(SECRET_REPO_PASS, root);
		const secrets = [ibPass, repoPass];
		const bin1c = resolve1cv8Binary(s.onecBinPath);

		// Если доступен executor (1С:Элемент Скрипт), можно выполнить через repo_sync.sbsl,
		// иначе запускаем 1cv8 DESIGNER напрямую (кроссплатформенно и без диалогов).
		const executor = resolveProjectElementExecutor(root);
		const sbslPath = bundledSbslScriptPath(this.context, 'repo_sync.sbsl');
		if (executor && sbslPath && fssync.existsSync(sbslPath)) {
			this.emitLog('Обновление ИБ из Хранилища через 1С:Элемент Скрипт (repo_sync.sbsl)…');
			const env: NodeJS.ProcessEnv = {
				...process.env,
				ONEC_BIN_PATH: s.onecBinPath,
				SYNC_IB_CONNECTION: s.ibConnection,
				SYNC_IB_USER: s.ibUser,
				SYNC_IB_PASS: ibPass ?? '',
				SYNC_REPO_CFG_URL: s.repoCfgUrl,
				SYNC_REPO_EXT_URL: s.repoExtUrl,
				SYNC_REPO_EXT_NAME: s.repoExtName,
				SYNC_REPO_USER: s.repoUser,
				SYNC_REPO_PASS: repoPass ?? '',
				SYNC_SCOPE: s.scope,
			};
			const res = await runElementScript(sbslPath, { method: 'Скрипт', args: ['update-ib'], cwd: root, env }, root);
			if (res && res.exitCode === 0) {
				this.emitLog('ИБ успешно обновлена из Хранилища (1С:Элемент Скрипт).');
				return true;
			}
			this.emitLog('Запуск через executor не удался, перехожу на прямой запуск 1cv8 DESIGNER.', 'warn');
		}

		const runUpdate = async (repoUrl: string, extName?: string): Promise<boolean> => {
			const logFile = path.join(root, 'build', `repo-update-${extName ? 'ext' : 'cfg'}.log`);
			await fs.mkdir(path.dirname(logFile), { recursive: true });
			const args = buildDesignerRepoUpdateArgs({
				connectionString: s.ibConnection,
				ibUser: s.ibUser,
				ibPassword: ibPass,
				repoUrl,
				repoUser: s.repoUser,
				repoPassword: repoPass,
				extensionName: extName,
				outLogPath: logFile,
			});
			this.emitLog(`Запуск: ${bin1c} ${maskSecrets(args.join(' '), secrets)}`);
			const res = await runProcess(bin1c, args, root, undefined, (chunk) => {
				this.emitLog(maskSecrets(chunk, secrets));
			});
			if (fssync.existsSync(logFile)) {
				const logText = await fs.readFile(logFile, 'utf8').catch(() => '');
				if (logText.trim()) {
					this.emitLog(maskSecrets(logText, secrets));
				}
			}
			if (res.exitCode !== 0) {
				this.emitLog(`Ошибка обновления из хранилища (код ${res.exitCode}).`, 'error');
				return false;
			}
			return true;
		};

		if ((s.scope === 'both' || s.scope === 'cfg') && s.repoCfgUrl.trim()) {
			if (!(await runUpdate(s.repoCfgUrl))) {
				return false;
			}
		}
		if ((s.scope === 'both' || s.scope === 'ext') && s.repoExtUrl.trim() && s.repoExtName.trim()) {
			if (!(await runUpdate(s.repoExtUrl, s.repoExtName))) {
				return false;
			}
		}

		notifyQuiet('ИБ успешно обновлена из Хранилища');
		return true;
	}

	public async dumpAndConvertToEdt(rootOverride?: string): Promise<{ ok: boolean; changedRepos: string[] }> {
		const root = rootOverride ?? getWorkspaceRoot();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте папку проекта.');
			return { ok: false, changedRepos: [] };
		}
		const s = await this.readSettings(root);
		const ibPass = await this.getProjectSecret(SECRET_IB_PASS, root);
		const secrets = [ibPass];
		const bin1c = resolve1cv8Binary(s.onecBinPath);
		const edtCli = resolveEdtCliBinary(s.edtCliPath);
		const edtWs = path.resolve(root, s.edtWorkspaceDir);
		await fs.mkdir(edtWs, { recursive: true });

		const changedRepos: string[] = [];

		const processTarget = async (
			xmlRel: string,
			edtRel: string,
			gitRel: string,
			extName?: string,
			baseProjectName?: string
		): Promise<boolean> => {
			const xmlDir = path.resolve(root, xmlRel);
			const edtDir = path.resolve(root, edtRel);
			const gitDir = path.resolve(root, gitRel);
			await fs.mkdir(xmlDir, { recursive: true });
			await fs.mkdir(path.dirname(edtDir), { recursive: true });

			const dumpInfo = path.join(xmlDir, 'ConfigDumpInfo.xml');
			const beforeHash = fileHashIfExists(dumpInfo);
			const useIncremental = s.incremental && Boolean(beforeHash);

			const dumpArgs = buildDesignerDumpXmlArgs({
				connectionString: s.ibConnection,
				ibUser: s.ibUser,
				ibPassword: ibPass,
				xmlDir,
				extensionName: extName,
				incremental: useIncremental,
			});
			this.emitLog(`Выгрузка XML${useIncremental ? ' (инкрементально -update)' : ''}: ${bin1c} ${maskSecrets(dumpArgs.join(' '), secrets)}`);
			const dumpRes = await runProcess(bin1c, dumpArgs, root, undefined, (c) => this.emitLog(maskSecrets(c, secrets)));
			if (dumpRes.exitCode !== 0) {
				this.emitLog(`Ошибка DumpConfigToFiles (код ${dumpRes.exitCode}).`, 'error');
				return false;
			}

			const afterHash = fileHashIfExists(dumpInfo);
			if (useIncremental && beforeHash && afterHash === beforeHash && fssync.existsSync(path.join(edtDir, '.project'))) {
				this.emitLog(`Изменений в XML (${extName ?? 'основная конфигурация'}) не обнаружено — импорт в 1C:EDT пропущен (инкрементальность).`);
				return true;
			}

			const targetEdtName = readEdtProjectName(edtDir);
			const stagingKey = extName ? 'ext' : 'cfg';
			const stagingName = `${targetEdtName}_sync_${Date.now()}`;
			const stagingDir = path.join(root, 'build', 'edt-import-staging', stagingKey, stagingName);
			await fs.rm(stagingDir, { recursive: true, force: true });
			await fs.mkdir(path.dirname(stagingDir), { recursive: true });

			// На всякий случай отключаем старый проект с базовым именем, если он не базовый для расширения
			if (extName) {
				await runProcess(edtCli, ['-data', edtWs, '-command', 'delete', '-y', 'true', targetEdtName], root);
			}

			// Если импортируется расширение — сначала подключаем базовый проект конфигурации в workspace EDT
			if (baseProjectName) {
				const cfgEdtAbsForBase = path.resolve(root, s.cfgEdtDir);
				if (fssync.existsSync(path.join(cfgEdtAbsForBase, '.project'))) {
					this.emitLog(`Регистрация базового проекта в workspace EDT (${baseProjectName})…`);
					await runProcess(edtCli, ['-data', edtWs, '-command', 'import', '--project', cfgEdtAbsForBase], root);
				}
			}

			const importArgs = buildEdtImportArgs({
				edtWorkspaceDir: edtWs,
				xmlDir,
				edtProjectDir: stagingDir,
				baseProjectName,
			});
			this.emitLog(`Конвертация в 1C:EDT (через staging): ${edtCli} ${importArgs.join(' ')}`);
			const edtRes = await runProcess(edtCli, importArgs, root, undefined, (c) => this.emitLog(c));
			if (edtRes.exitCode !== 0) {
				this.emitLog(`Ошибка 1cedtcli import (код ${edtRes.exitCode}).`, 'error');
				return false;
			}

			this.emitLog(`Перенос обновлённых src/ и DT-INF/ в ${edtDir}…`);

			// Переносим актуальные src/ и DT-INF/ в целевой проект EDT (сохраняя .git, .project, .settings)
			await fs.mkdir(edtDir, { recursive: true });
			for (const sub of ['src', 'DT-INF']) {
				const fromSub = path.join(stagingDir, sub);
				const toSub = path.join(edtDir, sub);
				if (fssync.existsSync(fromSub)) {
					await fs.rm(toSub, { recursive: true, force: true });
					await fs.cp(fromSub, toSub, { recursive: true });
				}
			}
			for (const metaFile of ['.project']) {
				const fromMeta = path.join(stagingDir, metaFile);
				const toMeta = path.join(edtDir, metaFile);
				if (fssync.existsSync(fromMeta) && !fssync.existsSync(toMeta)) {
					await fs.copyFile(fromMeta, toMeta);
				}
			}
			// Отключаем временный staging-проект из workspace EDT и удаляем staging-папку
			await runProcess(edtCli, ['-data', edtWs, '-command', 'delete', '-y', 'true', stagingName], root);
			await fs.rm(stagingDir, { recursive: true, force: true });

			if (!changedRepos.includes(gitDir)) {
				changedRepos.push(gitDir);
			}
			return true;
		};

		const cfgEdtAbs = path.resolve(root, s.cfgEdtDir);
		const baseName = readEdtProjectName(cfgEdtAbs);

		if (s.scope === 'both' || s.scope === 'cfg') {
			if (!(await processTarget(s.xmlCfgDir, s.cfgEdtDir, s.cfgGitDir))) {
				return { ok: false, changedRepos };
			}
		}

		if ((s.scope === 'both' || s.scope === 'ext') && s.repoExtName.trim()) {
			if (!(await processTarget(s.xmlExtDir, s.extEdtDir, s.extGitDir, s.repoExtName, baseName))) {
				return { ok: false, changedRepos };
			}
		}

		notifyQuiet('XML выгружен и сконвертирован в 1C:EDT');
		return { ok: true, changedRepos };
	}

	public async syncToGitBranch(rootOverride?: string): Promise<boolean> {
		const root = rootOverride ?? getWorkspaceRoot();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте папку проекта.');
			return false;
		}
		const s = await this.readSettings(root);
		const targetBranch = s.targetBranch.trim() || '1C-REP';

		return vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Синхронизация Хранилище → EDT → ветка ${targetBranch}`,
				cancellable: false,
			},
			async (progress) => {
				progress.report({ message: '1/4 Обновление ИБ из Хранилища…' });
				const ibOk = await this.updateIbFromRepositories(root);
				if (!ibOk) {
					return false;
				}

				const gitDirs = new Set<string>();
				if (s.scope === 'both' || s.scope === 'cfg') {
					gitDirs.add(path.resolve(root, s.cfgGitDir));
				}
				if (s.scope === 'both' || s.scope === 'ext') {
					gitDirs.add(path.resolve(root, s.extGitDir));
				}

				const branchBackup = new Map<string, { prevBranch: string; stashed: boolean }>();
				progress.report({ message: `2/4 Переключение на ветку ${targetBranch}…` });

				for (const dir of gitDirs) {
					if (!fssync.existsSync(path.join(dir, '.git'))) {
						continue;
					}
					const headRes = await runProcess('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir);
					const prevBranch = headRes.stdout.trim() || 'main';
					const statusRes = await runProcess('git', ['status', '--porcelain'], dir);
					let stashed = false;
					if (statusRes.stdout.trim()) {
						await runProcess('git', ['stash', 'push', '-u', '-m', `1c-agy-sync-auto-${Date.now()}`], dir);
						stashed = true;
					}
					await runProcess('git', ['fetch', 'origin', targetBranch], dir);
					const checkoutRes = await runProcess('git', ['checkout', '-B', targetBranch], dir);
					if (checkoutRes.exitCode !== 0) {
						this.emitLog(`Не удалось переключить ветку ${targetBranch} в ${dir}: ${checkoutRes.stderr}`, 'error');
						return false;
					}
					branchBackup.set(dir, { prevBranch, stashed });
				}

				try {
					progress.report({ message: '3/4 Выгрузка XML и импорт в 1C:EDT…' });
					const edtResult = await this.dumpAndConvertToEdt(root);
					if (!edtResult.ok) {
						return false;
					}

					progress.report({ message: `4/4 Коммит в ${targetBranch}…` });
					for (const dir of gitDirs) {
						if (!fssync.existsSync(path.join(dir, '.git'))) {
							continue;
						}
						await runProcess('git', ['add', '-A'], dir);
						const diffRes = await runProcess('git', ['diff', '--cached', '--quiet'], dir);
						if (diffRes.exitCode !== 0) {
							const msg = `chore(${targetBranch}): sync from 1C configuration repository`;
							await runProcess('git', ['commit', '-m', msg], dir);
							this.emitLog(`Создан коммит в ${dir} (${targetBranch}).`);
							if (s.autoPush) {
								const pushRes = await runProcess('git', ['push', '-u', 'origin', targetBranch], dir);
								if (pushRes.exitCode === 0) {
									this.emitLog(`Ветка ${targetBranch} отправлена в origin (${dir}).`);
								} else {
									this.emitLog(`Не удалось выполнить git push в ${dir}: ${pushRes.stderr}`, 'warn');
								}
							}
						} else {
							this.emitLog(`В ${dir} нет изменений для коммита в ${targetBranch}.`);
						}
					}
				} finally {
					for (const [dir, info] of branchBackup) {
						if (info.prevBranch && info.prevBranch !== targetBranch) {
							await runProcess('git', ['checkout', info.prevBranch], dir);
						}
						if (info.stashed) {
							await runProcess('git', ['stash', 'pop'], dir);
						}
					}
				}

				if (s.updateAgyDocs) {
					void vscode.commands.executeCommand('1c-agy-tools.agy.syncEdtDocs');
				}
				notifyQuiet(`Синхронизация в ветку ${targetBranch} завершена`);
				return true;
			}
		);
	}

	public async generateGitlabCiFile(rootOverride?: string): Promise<void> {
		const root = rootOverride ?? getWorkspaceRoot();
		if (!root) {
			void vscode.window.showWarningMessage('Откройте папку проекта.');
			return;
		}
		const s = await this.readSettings(root);
		const cfgGitAbs = path.resolve(root, s.cfgGitDir);
		const extGitAbs = path.resolve(root, s.extGitDir);
		const cfgEdtAbs = path.resolve(root, s.cfgEdtDir);
		const extEdtAbs = path.resolve(root, s.extEdtDir);
		const baseProjectName = readEdtProjectName(cfgEdtAbs);
		const multiRepo = cfgGitAbs !== extGitAbs && fssync.existsSync(path.join(cfgGitAbs, '.git')) && fssync.existsSync(path.join(extGitAbs, '.git'));

		const relPosix = (fromDir: string, toDir: string): string => {
			const rel = path.relative(fromDir, toDir).replace(/\\/g, '/');
			return rel.startsWith('.') ? rel : `./${rel}`;
		};

		if (multiRepo) {
			const extOriginRes = await runProcess('git', ['remote', 'get-url', 'origin'], extGitAbs);
			const extProjectPath = extOriginRes.exitCode === 0 ? extractGitlabProjectPath(extOriginRes.stdout) : undefined;
			const cfgYaml = generateGitlabSyncYaml({
				targetBranch: s.targetBranch,
				scope: 'cfg',
				incremental: s.incremental,
				onecBin: s.onecBinPath,
				edtCli: s.edtCliPath,
				ibConnection: s.ibConnection,
				ibUser: s.ibUser,
				repoCfgUrl: s.repoCfgUrl,
				repoExtUrl: '',
				repoExtName: '',
				repoUser: s.repoUser,
				cfgEdtDir: relPosix(cfgGitAbs, cfgEdtAbs),
				baseProjectName,
				triggerProjects: extProjectPath ? [extProjectPath] : undefined,
			});
			const cfgOut = path.join(cfgGitAbs, '.gitlab-ci.yml');
			await fs.writeFile(cfgOut, cfgYaml, 'utf8');
			this.emitLog(`Сгенерирован ${cfgOut} (для репозитория основной конфигурации).`);

			const extYaml = generateGitlabSyncYaml({
				targetBranch: s.targetBranch,
				scope: 'ext',
				incremental: s.incremental,
				onecBin: s.onecBinPath,
				edtCli: s.edtCliPath,
				ibConnection: s.ibConnection,
				ibUser: s.ibUser,
				repoCfgUrl: '',
				repoExtUrl: s.repoExtUrl,
				repoExtName: s.repoExtName,
				repoUser: s.repoUser,
				extEdtDir: relPosix(extGitAbs, extEdtAbs),
				baseProjectName,
			});
			const extOut = path.join(extGitAbs, '.gitlab-ci.yml');
			await fs.writeFile(extOut, extYaml, 'utf8');
			this.emitLog(`Сгенерирован ${extOut} (для репозитория расширения).`);
			notifyQuiet('.gitlab-ci.yml создан в репозиториях cfg и ext');
			return;
		}

		const content = generateGitlabSyncYaml({
			targetBranch: s.targetBranch,
			scope: s.scope,
			incremental: s.incremental,
			onecBin: s.onecBinPath,
			edtCli: s.edtCliPath,
			ibConnection: s.ibConnection,
			ibUser: s.ibUser,
			repoCfgUrl: s.repoCfgUrl,
			repoExtUrl: s.repoExtUrl,
			repoExtName: s.repoExtName,
			repoUser: s.repoUser,
			cfgEdtDir: relPosix(root, cfgEdtAbs),
			extEdtDir: relPosix(root, extEdtAbs),
			baseProjectName,
		});
		const outPath = path.join(root, '.gitlab-ci.yml');
		await fs.writeFile(outPath, content, 'utf8');
		this.emitLog(`Сгенерирован файл ${outPath} (этап sync_1c_rep для GitLab Runner).`);
		notifyQuiet('.gitlab-ci.yml создан');
	}

	/**
	 * Выгружает исходники 1С:EDT в XML и загружает в базу разработки (`DEV_IB_CONNECTION`) с обновлением конфигурации БД.
	 * Сервисная база `SYNC_IB_CONNECTION` для этой операции не используется.
	 */
	public async updateDevIbFromEdt(scopeArg?: RepoSyncScope): Promise<boolean> {
		const root = getWorkspaceRoot();
		if (!root) {
			void vscode.window.showErrorMessage('Откройте рабочую область проекта 1С.');
			return false;
		}
		const s = await this.readSettings(root);
		const envPath = path.join(root, '.env');
		let envMap = new Map<string, string>();
		if (fssync.existsSync(envPath)) {
			try {
				envMap = parseDotEnv(await fs.readFile(envPath, 'utf8'), (n) => process.env[n]);
			} catch {
				envMap = new Map();
			}
		}

		const devConn =
			envMap.get('DEV_IB_CONNECTION')
			?? envMap.get('IB_CONNECTION')
			?? envMap.get('ONEC_IB_CONNECTION')
			?? '';
		if (!devConn.trim()) {
			void vscode.window.showErrorMessage(
				'Задайте DEV_IB_CONNECTION (базу разработки) в файле .env. Сервисная SYNC_IB_CONNECTION не используется.'
			);
			return false;
		}
		const devUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? '';
		const devPass = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? '';

		let targetScope: RepoSyncScope | undefined = scopeArg;
		if (!targetScope) {
			const picked = await vscode.window.showQuickPick(
				[
					{ label: 'Только расширение (быстро)', description: s.repoExtName || 'ОсновноеРасширение', scope: 'ext' as RepoSyncScope },
					{ label: 'Только основная конфигурация', description: s.cfgEdtDir, scope: 'cfg' as RepoSyncScope },
					{ label: 'Конфигурация + расширение', description: 'Оба проекта EDT', scope: 'both' as RepoSyncScope },
				],
				{ placeHolder: 'Что выгрузить из EDT и загрузить в базу разработки (DEV_IB)?' }
			);
			if (!picked) {
				return false;
			}
			targetScope = picked.scope;
		}

		const bin1c = resolve1cv8Binary(s.onecBinPath);
		const edtCli = resolveEdtCliBinary(s.edtCliPath);
		const edtWsAbs = path.resolve(root, 'build', 'edt-workspace-dev');
		const cfgEdtAbs = path.resolve(root, s.cfgEdtDir);
		const extEdtAbs = path.resolve(root, s.extEdtDir);
		const xmlDevBase = path.resolve(root, 'build', 'xml-dev');
		await fs.mkdir(edtWsAbs, { recursive: true });

		const regFile = path.join(edtWsAbs, '.registered.json');
		const hasMetadata = fssync.existsSync(path.join(edtWsAbs, '.metadata'));
		let registeredMap: Record<string, string> = {};
		if (hasMetadata && fssync.existsSync(regFile)) {
			try {
				registeredMap = JSON.parse(fssync.readFileSync(regFile, 'utf8')) as Record<string, string>;
			} catch {
				registeredMap = {};
			}
		}

		const ensureRegistered = async (projDir: string): Promise<void> => {
			const projName = readEdtProjectName(projDir);
			if (hasMetadata && registeredMap[projName] === projDir) {
				return;
			}
			await runProcess(edtCli, ['-data', edtWsAbs, '-command', 'delete', '-y', 'true', projName], root);
			const res = await runProcess(edtCli, ['-data', edtWsAbs, '-command', 'import', '--project', projDir], root);
			if (res.exitCode !== 0 && !res.stdout.includes('already') && !res.stderr.includes('already')) {
				throw new Error(`1cedtcli import (${projName}) завершился с кодом ${res.exitCode}:\n${res.stdout}\n${res.stderr}`);
			}
			const buildRes = await runProcess(edtCli, ['-data', edtWsAbs, '-command', 'build', '-y', 'true', projName], root);
			if (buildRes.exitCode !== 0) {
				this.emitLog(`1cedtcli build (${projName}): ${buildRes.stdout || buildRes.stderr}`, 'warn');
			}
			registeredMap[projName] = projDir;
			await fs.writeFile(regFile, JSON.stringify(registeredMap, null, 2), 'utf8');
		};

		const snapshotHashes = (dir: string): Map<string, string> => {
			const result = new Map<string, string>();
			if (!fssync.existsSync(dir)) {
				return result;
			}
			const walk = (cur: string): void => {
				for (const entry of fssync.readdirSync(cur, { withFileTypes: true })) {
					const full = path.join(cur, entry.name);
					if (entry.isDirectory()) {
						walk(full);
					} else if (entry.isFile()) {
						const lower = entry.name.toLowerCase();
						if (lower === 'load-dev-ib.log' || lower === 'configdumpinfo.xml' || lower === '.applied-hashes.json') {
							continue;
						}
						const rel = path.relative(dir, full);
						const hash = crypto.createHash('sha256').update(fssync.readFileSync(full)).digest('hex');
						result.set(rel, hash);
					}
				}
			};
			walk(dir);
			return result;
		};

		const loadAppliedHashes = async (appliedFile: string): Promise<Map<string, string>> => {
			if (!fssync.existsSync(appliedFile)) {
				return new Map();
			}
			try {
				const raw = JSON.parse(await fs.readFile(appliedFile, 'utf8')) as Record<string, string>;
				return new Map(Object.entries(raw));
			} catch {
				return new Map();
			}
		};

		const applyTarget = async (label: string, edtDir: string, xmlDir: string, extName?: string): Promise<void> => {
			const projName = readEdtProjectName(edtDir);
			const appliedFile = path.join(xmlDir, '.applied-hashes.json');
			const applied = await loadAppliedHashes(appliedFile);
			await fs.mkdir(xmlDir, { recursive: true });

			this.emitLog(`[DEV_IB] Экспорт ${label} (${projName}) из EDT в XML...`);
			const expArgs = buildEdtExportArgs({ edtWorkspaceDir: edtWsAbs, edtProjectName: projName, xmlDir });
			const expRes = await runProcess(edtCli, expArgs, root);
			if (expRes.exitCode !== 0) {
				throw new Error(`1cedtcli export (${projName}) завершился с кодом ${expRes.exitCode}:\n${expRes.stdout}\n${expRes.stderr}`);
			}

			const after = snapshotHashes(xmlDir);
			let addedOrRemoved = applied.size === 0;
			const changed: string[] = [];
			if (!addedOrRemoved) {
				for (const key of applied.keys()) {
					if (!after.has(key)) {
						addedOrRemoved = true;
						break;
					}
				}
				if (!addedOrRemoved) {
					for (const [key, hash] of after.entries()) {
						const prev = applied.get(key);
						if (prev === undefined) {
							addedOrRemoved = true;
							break;
						}
						if (prev !== hash) {
							changed.push(key);
						}
					}
				}
			}

			if (!addedOrRemoved && changed.length === 0) {
				this.emitLog(`[DEV_IB] Изменений в ${label} нет — загрузка в ИБ пропущена.`);
				return;
			}

			const partialFiles =
				!addedOrRemoved &&
				changed.length > 0 &&
				changed.length <= 50 &&
				!changed.some((r) => r.toLowerCase() === 'configuration.xml')
					? changed.map((r) => path.join(xmlDir, r))
					: undefined;

			const logPath = path.join(xmlDir, 'load-dev-ib.log');
			this.emitLog(
				partialFiles
					? `[DEV_IB] Частичная загрузка (${partialFiles.length} файл(ов)) и UpdateDBCfg для ${label}...`
					: `[DEV_IB] Полная загрузка XML и UpdateDBCfg для ${label}...`
			);
			const loadArgs = buildDesignerLoadXmlArgs({
				connectionString: devConn,
				ibUser: devUser,
				ibPassword: devPass,
				xmlDir,
				extensionName: extName,
				outLogPath: logPath,
				files: partialFiles,
			});
			const loadRes = await runProcess(bin1c, loadArgs, root);
			let logText = '';
			if (fssync.existsSync(logPath)) {
				logText = await fs.readFile(logPath, 'utf8').catch(() => '');
			}
			if (logText.trim()) {
				this.emitLog(logText.trim());
			}
			const hasBlockingLogError =
				/Ошибка исключительной блокировки|База данных заблокирована|Неустранимая ошибка|Ошибка обновления конфигурации/i.test(logText);
			if (loadRes.exitCode !== 0 || hasBlockingLogError) {
				const details = logText.trim() ? `\n${logText.trim()}` : '';
				throw new Error(`1cv8 /LoadConfigFromFiles & /UpdateDBCfg (${label}) завершился с ошибкой (код ${loadRes.exitCode}).${details}`);
			}

			await fs.writeFile(appliedFile, JSON.stringify(Object.fromEntries(after), null, 2), 'utf8');
		};

		let succeeded = false;
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: '1C-AGY-DEV: Обновление базы разработки (DEV_IB) из EDT',
				cancellable: false,
			},
			async () => {
				try {
					if (fssync.existsSync(path.join(cfgEdtAbs, '.project'))) {
						await ensureRegistered(cfgEdtAbs);
					}
					if (targetScope === 'cfg' || targetScope === 'both') {
						await applyTarget('Основная конфигурация', cfgEdtAbs, path.join(xmlDevBase, 'cfg'));
					}
					if (targetScope === 'ext' || targetScope === 'both') {
						if (fssync.existsSync(path.join(extEdtAbs, '.project'))) {
							await ensureRegistered(extEdtAbs);
						}
						const extName = s.repoExtName || 'ОсновноеРасширение';
						await applyTarget(`Расширение ${extName}`, extEdtAbs, path.join(xmlDevBase, 'ext'), extName);
					}
					this.emitLog('[DEV_IB] База разработки успешно обновлена из исходников EDT.');
					notifyQuiet('База разработки (DEV_IB) обновлена из EDT');
					succeeded = true;
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					this.emitLog(`[DEV_IB] Ошибка: ${msg}`, 'error');
					void vscode.window.showErrorMessage(`Ошибка обновления DEV_IB из EDT: ${msg}`);
				}
			}
		);
		return succeeded;
	}

	public async promptGitlabToken(): Promise<string | undefined> {
		const root = getWorkspaceRoot();
		if (!root) {
			return undefined;
		}
		const token = await vscode.window.showInputBox({
			prompt: 'Персональный или проектный токен GitLab с правом api (сохраняется в SecretStorage, не в .env)',
			password: true,
			ignoreFocusOut: true,
		});
		if (token && token.trim()) {
			await this.setProjectSecret(SECRET_GITLAB_TOKEN, root, token.trim());
			notifyQuiet('Токен GitLab CI сохранён в SecretStorage');
			return token.trim();
		}
		return undefined;
	}

	/**
	 * Запускает пайплайн синхронизации 1C-REP на сервере GitLab CI через REST API.
	 * Токен хранится в SecretStorage у каждого разработчика отдельно и не попадает в .env / Git.
	 */
	public async triggerGitlabCiPipeline(): Promise<void> {
		const root = getWorkspaceRoot();
		if (!root) {
			void vscode.window.showErrorMessage('Откройте рабочую область проекта 1С.');
			return;
		}
		const s = await this.readSettings(root);
		const cfgGitAbs = path.resolve(root, s.cfgGitDir);
		const originRes = await runProcess('git', ['remote', 'get-url', 'origin'], cfgGitAbs);
		const originInfo = originRes.exitCode === 0 ? parseGitlabOriginInfo(originRes.stdout) : undefined;
		if (!originInfo) {
			void vscode.window.showErrorMessage(`Не удалось определить GitLab URL из git remote origin в ${cfgGitAbs}.`);
			return;
		}

		let token = await this.getProjectSecret(SECRET_GITLAB_TOKEN, root);
		if (!token) {
			token = await this.promptGitlabToken();
			if (!token) {
				return;
			}
		}

		const apiUrl = `${originInfo.baseUrl}/api/v4/projects/${encodeURIComponent(originInfo.projectPath)}/pipeline?ref=main`;
		try {
			const res = await fetch(apiUrl, {
				method: 'POST',
				headers: { 'PRIVATE-TOKEN': token },
			});
			if (res.status === 401 || res.status === 403) {
				const retry = await vscode.window.showErrorMessage(
					`GitLab отклонил токен (${res.status}). Обновить токен в SecretStorage?`,
					'Обновить токен'
				);
				if (retry === 'Обновить токен') {
					await this.promptGitlabToken();
				}
				return;
			}
			const data = (await res.json().catch(() => ({}))) as { web_url?: string; id?: number; message?: unknown };
			if (!res.ok) {
				throw new Error(`HTTP ${res.status}: ${JSON.stringify(data.message ?? data)}`);
			}
			this.emitLog(`[GitLab CI] Пайплайн #${data.id ?? '?'} запущен: ${data.web_url ?? apiUrl}`);
			if (data.web_url) {
				const pick = await vscode.window.showInformationMessage(
					`Пайплайн синхронизации 1C-REP (#${data.id ?? '?'}) запущен в GitLab CI.`,
					'Открыть в браузере'
				);
				if (pick === 'Открыть в браузере') {
					await vscode.env.openExternal(vscode.Uri.parse(data.web_url));
				}
			} else {
				notifyQuiet('Пайплайн синхронизации 1C-REP запущен в GitLab CI');
			}
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			this.emitLog(`[GitLab CI] Ошибка запуска пайплайна: ${msg}`, 'error');
			void vscode.window.showErrorMessage(`Не удалось запустить пайплайн GitLab CI: ${msg}`);
		}
	}
}

export function registerRepoSyncFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const service = new RepoSyncService(context);
	return [
		vscode.commands.registerCommand('1c-agy-tools.repoSync.updateIbFromRepo', () => service.updateIbFromRepositories()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.dumpAndConvertToEdt', () => service.dumpAndConvertToEdt()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.syncToGitBranch', () => service.syncToGitBranch()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.setPasswords', () => service.promptPasswords()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.generateGitlabCi', () => service.generateGitlabCiFile()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.updateDevIbFromEdt', (scopeArg?: RepoSyncScope) =>
			service.updateDevIbFromEdt(scopeArg)
		),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.triggerGitlabCi', () => service.triggerGitlabCiPipeline()),
		vscode.commands.registerCommand('1c-agy-tools.repoSync.setGitlabToken', () => service.promptGitlabToken()),
	];
}
