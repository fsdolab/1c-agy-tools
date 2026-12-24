/**
 * VS Code-сервис автоматизации GitLab (REST API v4) и Windows GitLab Runner:
 * - хранение PAT/токенов строго в `SecretStorage` (per-project + fallback по хосту);
 * - проверка подключения, создание иерархии групп/репозиториев, Group/Project Access Token,
 *   проброс `SYNC_IB_PASS` / `SYNC_REPO_PASS` / `GIT_PUSH_TOKEN` в Group CI/CD Variables;
 * - генерация `.gitignore`, `.gitlab-ci.yml`, `git init` / `origin` / первый `push` (без токена в `.git/config`);
 * - импорт (клонирование) существующих проектов из GitLab с автодетектом Схемы Б / А и генерацией `.env`;
 * - загрузка `gitlab-runner.exe`, генерация `install-runner.ps1`, инспекция `config.toml` и запуск через UAC.
 *
 * @module gitlab/gitlabProvisionService
 */

import { spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { generateIgnoreFileContent, parseAndMergeDotEnv } from '../agy/agyCore';
import { inspectProjectStructure, type ProjectDeploymentLayout } from '../agy/projectExtensionsCore';
import { projectSecretKey } from '../repoSync/repoSyncCore';
import { RepoSyncService } from '../repoSync/repoSyncFeature';
import {
	GitlabApiClient,
	normalizeGitlabBaseUrl,
	normalizeGitlabGroupPath,
	type GitlabPipelineSummary,
	type GitlabProject,
} from './gitlabApiCore';
import {
	buildWindowsRunnerInstallScript,
	classifyImportedGitlabRepos,
	DEFAULT_GITLAB_RUNNER_DIR,
	DEFAULT_GITLAB_RUNNER_TAG,
	DEFAULT_GITLAB_RUNNER_URL,
	generateStandard1cGitignore,
	inspectRunnerConfigToml,
	type GitlabClonePlanItem,
	type GitlabImportDiscovery,
	type GitlabRemoteProtocol,
	type GitlabRepoSpec,
	type RunnerConfigInspection,
} from './gitlabProjectCore';

const SECRET_GITLAB_ADMIN_TOKEN = '1c-agy-tools.repoSync.gitlabToken';
const SECRET_GITLAB_PUSH_TOKEN = '1c-agy-tools.gitlab.pushToken';
const SECRET_IB_PASS = '1c-agy-tools.repoSync.ibPassword';
const SECRET_REPO_PASS = '1c-agy-tools.repoSync.repoPassword';

function hostSecretKey(baseKey: string, gitlabUrl: string): string {
	try {
		const norm = normalizeGitlabBaseUrl(gitlabUrl).toLowerCase();
		return `${baseKey}.host.${norm.replace(/[^a-z0-9.-]+/g, '_')}`;
	} catch {
		return `${baseKey}.host.default`;
	}
}

interface GitResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
}

function runGit(args: readonly string[], cwd: string, extraEnv?: NodeJS.ProcessEnv): Promise<GitResult> {
	return new Promise((resolve) => {
		const child = spawn('git', [...args], {
			cwd,
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(extraEnv ?? {}) },
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout?.on('data', (b: Buffer) => out.push(b));
		child.stderr?.on('data', (b: Buffer) => err.push(b));
		child.on('error', (e) => resolve({ exitCode: 1, stdout: '', stderr: e.message }));
		child.on('close', (code) => {
			resolve({
				exitCode: code ?? 1,
				stdout: Buffer.concat(out).toString('utf8'),
				stderr: Buffer.concat(err).toString('utf8'),
			});
		});
	});
}

function gitAuthConfigArgs(remoteUrl: string, token?: string): string[] {
	if (!token || !/^https?:\/\//i.test(remoteUrl)) {
		return [];
	}
	const basic = Buffer.from(`oauth2:${token}`, 'utf8').toString('base64');
	return ['-c', `http.extraHeader=Authorization: Basic ${basic}`];
}

export interface GitlabConnectionCheckResult {
	readonly ok: boolean;
	readonly userLabel?: string;
	readonly groupExists: boolean;
	readonly groupId?: number;
	readonly groupFullPath?: string;
	readonly projects: readonly GitlabProject[];
	readonly error?: string;
}

export interface GitlabProvisionOptions {
	readonly gitlabUrl: string;
	readonly groupPath: string;
	readonly protocol: GitlabRemoteProtocol;
	readonly layout: ProjectDeploymentLayout;
	readonly repos: readonly GitlabRepoSpec[];
	readonly tokenOverride?: string;
	readonly pushVariables: boolean;
	readonly initialCommitAndPush: boolean;
	readonly createSchedule: boolean;
	readonly scheduleCron?: string;
	readonly createRunnerToken: boolean;
	readonly runnerTag?: string;
	readonly targetBranch?: string;
}

export interface LocalRunnerStatus {
	readonly runnerDir: string;
	readonly exeExists: boolean;
	readonly exeSizeMb?: number;
	readonly configExists: boolean;
	readonly config?: RunnerConfigInspection;
	readonly serviceStatus: string;
}

export class GitlabProvisionService {
	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly onLog: (msg: string, level?: 'info' | 'warn' | 'error') => void = () => undefined
	) {}

	public async getToken(root: string | undefined, gitlabUrl?: string): Promise<string | undefined> {
		if (root?.trim()) {
			const scoped = await this.context.secrets.get(projectSecretKey(SECRET_GITLAB_ADMIN_TOKEN, root));
			if (scoped?.trim()) {
				return scoped.trim();
			}
		}
		if (gitlabUrl?.trim()) {
			const byHost = await this.context.secrets.get(hostSecretKey(SECRET_GITLAB_ADMIN_TOKEN, gitlabUrl));
			if (byHost?.trim()) {
				return byHost.trim();
			}
		}
		const globalFallback = await this.context.secrets.get(SECRET_GITLAB_ADMIN_TOKEN);
		return globalFallback?.trim() || undefined;
	}

	public async saveToken(root: string | undefined, gitlabUrl: string | undefined, token: string): Promise<void> {
		const clean = token.trim();
		if (!clean) {
			return;
		}
		if (root?.trim()) {
			await this.context.secrets.store(projectSecretKey(SECRET_GITLAB_ADMIN_TOKEN, root), clean);
		}
		if (gitlabUrl?.trim()) {
			await this.context.secrets.store(hostSecretKey(SECRET_GITLAB_ADMIN_TOKEN, gitlabUrl), clean);
		}
	}

	public async hasSavedToken(root: string | undefined, gitlabUrl?: string): Promise<boolean> {
		return Boolean(await this.getToken(root, gitlabUrl));
	}

	public async testConnection(
		root: string | undefined,
		gitlabUrl: string,
		groupPath: string,
		tokenOverride?: string
	): Promise<GitlabConnectionCheckResult> {
		const cleanUrl = gitlabUrl.trim();
		if (!cleanUrl) {
			return { ok: false, groupExists: false, projects: [], error: 'Укажите URL сервера GitLab.' };
		}
		if (tokenOverride?.trim()) {
			await this.saveToken(root, cleanUrl, tokenOverride.trim());
		}
		const token = tokenOverride?.trim() || (await this.getToken(root, cleanUrl));
		if (!token) {
			return { ok: false, groupExists: false, projects: [], error: 'Введите токен GitLab (PAT с областью api).' };
		}
		try {
			const client = new GitlabApiClient({ baseUrl: cleanUrl, token });
			const user = await client.getCurrentUser();
			const cleanGroup = normalizeGitlabGroupPath(groupPath);
			const group = cleanGroup ? await client.findGroupByPath(cleanGroup) : undefined;
			const projects = group ? await client.listGroupProjects(group.id, true) : [];
			return {
				ok: true,
				userLabel: `${user.name} (@${user.username})`,
				groupExists: Boolean(group),
				groupId: group?.id,
				groupFullPath: group?.full_path,
				projects,
			};
		} catch (err) {
			return {
				ok: false,
				groupExists: false,
				projects: [],
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}

	public async getLatestPipelineStatus(
		root: string,
		gitlabUrl: string,
		groupPath: string
	): Promise<GitlabPipelineSummary | undefined> {
		const cleanUrl = gitlabUrl.trim();
		const token = await this.getToken(root, cleanUrl);
		const cleanGroup = normalizeGitlabGroupPath(groupPath);
		if (!cleanUrl || !token || !cleanGroup) {
			return undefined;
		}
		try {
			const client = new GitlabApiClient({ baseUrl: cleanUrl, token });
			const group = await client.findGroupByPath(cleanGroup);
			if (!group) {
				return undefined;
			}
			const projects = await client.listGroupProjects(group.id, true);
			const cfgProj = projects.find((p) => p.path.toLowerCase() === 'cfg') ?? projects[0];
			if (!cfgProj) {
				return undefined;
			}
			return await client.getLatestPipeline(cfgProj.id);
		} catch {
			return undefined;
		}
	}

	public async provisionProjectToGitlab(
		root: string,
		opts: GitlabProvisionOptions
	): Promise<{ ok: boolean; runnerToken?: string; summary: string }> {
		const baseUrl = normalizeGitlabBaseUrl(opts.gitlabUrl);
		const cleanGroup = normalizeGitlabGroupPath(opts.groupPath);
		if (!cleanGroup) {
			return { ok: false, summary: 'Укажите путь группы GitLab (например, demoai27).' };
		}
		if (opts.tokenOverride?.trim()) {
			await this.saveToken(root, baseUrl, opts.tokenOverride.trim());
		}
		const token = opts.tokenOverride?.trim() || (await this.getToken(root, baseUrl));
		if (!token) {
			return { ok: false, summary: 'Не задан токен GitLab (PAT с областью api).' };
		}

		const activeRepos = opts.repos.filter((r) => r.enabled);
		if (activeRepos.length === 0) {
			return { ok: false, summary: 'Не выбран ни один репозиторий для разворота.' };
		}

		const runnerTag = opts.runnerTag?.trim() || DEFAULT_GITLAB_RUNNER_TAG;
		const targetBranch = opts.targetBranch?.trim() || '1C-REP';
		const client = new GitlabApiClient({ baseUrl, token });

		try {
			this.onLog(`[GitLab] Проверка пользователя и создание группы «${cleanGroup}»…`);
			await client.getCurrentUser();
			const rootGroup = await client.ensureGroupHierarchy(cleanGroup, 'private');
			const groupCache = new Map<string, number>([[rootGroup.full_path.toLowerCase(), rootGroup.id]]);

			const ensureParentGroup = async (gitlabPath: string): Promise<number> => {
				const parts = gitlabPath.split('/').filter(Boolean);
				const parentPath = parts.slice(0, -1).join('/') || cleanGroup;
				const key = parentPath.toLowerCase();
				const cached = groupCache.get(key);
				if (cached !== undefined) {
					return cached;
				}
				const created = await client.ensureGroupHierarchy(parentPath, 'private');
				groupCache.set(key, created.id);
				return created.id;
			};

			const createdOrFound: Array<{ spec: GitlabRepoSpec; project: GitlabProject }> = [];
			for (const spec of activeRepos) {
				const parentId = await ensureParentGroup(spec.gitlabPath);
				const { project, created } = await client.ensureProject(parentId, spec.gitlabPath);
				this.onLog(`[GitLab] ${created ? 'Создан' : 'Найден'} репозиторий: ${project.path_with_namespace}`);
				createdOrFound.push({ spec, project });
			}

			// Сохраняем настройки в .env
			const envPath = path.join(root, '.env');
			const existingEnv = fssync.existsSync(envPath) ? await fs.readFile(envPath, 'utf8') : '';
			const existingMap = parseDotEnv(existingEnv);
			const envUpdates: Record<string, string> = {
				PROJECT_LAYOUT: opts.layout,
				GITLAB_URL: baseUrl,
				GITLAB_GROUP_PATH: cleanGroup,
				GITLAB_REMOTE_PROTOCOL: opts.protocol,
				GITLAB_RUNNER_TAG: runnerTag,
				SYNC_TARGET_BRANCH: targetBranch,
			};
			const cfgEntry = createdOrFound.find((x) => x.spec.kind === 'cfg');
			if (cfgEntry) {
				envUpdates.SYNC_CFG_GIT_DIR = cfgEntry.spec.localGitDirRel;
			}
			const existingExtEdt = (existingMap.get('SYNC_EXT_EDT_DIR') ?? '').trim().replace(/\\/g, '/').toLowerCase();
			const existingExtGit = (existingMap.get('SYNC_EXT_GIT_DIR') ?? '').trim();
			const normDirPrefix = (rel: string): string => rel.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
			const matchingPrimaryExt = existingExtEdt
				? createdOrFound.find(
						(x) =>
							x.spec.kind === 'ext' &&
							existingExtEdt.startsWith(`${normDirPrefix(x.spec.localGitDirRel)}/`)
					)
				: undefined;
			if (matchingPrimaryExt) {
				envUpdates.SYNC_EXT_GIT_DIR = matchingPrimaryExt.spec.localGitDirRel;
			} else if (!existingExtGit || !fssync.existsSync(path.resolve(root, existingExtGit))) {
				const fallbackExt = createdOrFound.find((x) => x.spec.kind === 'ext');
				if (fallbackExt) {
					envUpdates.SYNC_EXT_GIT_DIR = fallbackExt.spec.localGitDirRel;
				}
			}
			await fs.writeFile(envPath, parseAndMergeDotEnv(existingEnv, envUpdates), 'utf8');

			// Проброс CI/CD переменных в группу
			if (opts.pushVariables) {
				this.onLog('[GitLab] Настройка групповых переменных CI/CD…');
				const ibPass = await this.context.secrets.get(projectSecretKey(SECRET_IB_PASS, root));
				const repoPass = await this.context.secrets.get(projectSecretKey(SECRET_REPO_PASS, root));
				if (ibPass) {
					const st = await client.upsertGroupVariable(rootGroup.id, 'SYNC_IB_PASS', ibPass, { masked: true });
					this.onLog(`[GitLab] SYNC_IB_PASS: ${st}`);
				} else {
					this.onLog('[GitLab] SYNC_IB_PASS пропущен — не сохранён на вкладке «Хранилище и 1C-REP».', 'warn');
				}
				if (repoPass) {
					const st = await client.upsertGroupVariable(rootGroup.id, 'SYNC_REPO_PASS', repoPass, { masked: true });
					this.onLog(`[GitLab] SYNC_REPO_PASS: ${st}`);
				} else {
					this.onLog('[GitLab] SYNC_REPO_PASS пропущен — не сохранён на вкладке «Хранилище и 1C-REP».', 'warn');
				}

				const projIds = createdOrFound.map((x) => x.project.id);
				const pushTokRes = await client.ensurePushToken(rootGroup.id, projIds);
				if (pushTokRes.ok) {
					await this.context.secrets.store(projectSecretKey(SECRET_GITLAB_PUSH_TOKEN, root), pushTokRes.token);
					const st = await client.upsertGroupVariable(rootGroup.id, 'GIT_PUSH_TOKEN', pushTokRes.token, { masked: true });
					this.onLog(`[GitLab] GIT_PUSH_TOKEN (${pushTokRes.scope}): ${st}`);
				} else {
					this.onLog(`[GitLab] ${pushTokRes.reason}`, 'warn');
				}
			}

			// Локальный git init, .gitignore, origin
			const gitignoreContent = generateStandard1cGitignore(opts.layout);
			for (const { spec, project } of createdOrFound) {
				const localGitAbs = path.resolve(root, spec.localGitDirRel);
				await fs.mkdir(localGitAbs, { recursive: true });
				const giPath = path.join(localGitAbs, '.gitignore');
				if (!fssync.existsSync(giPath)) {
					await fs.writeFile(giPath, gitignoreContent, 'utf8');
				}
				if (!fssync.existsSync(path.join(localGitAbs, '.git'))) {
					const initRes = await runGit(['init', '-b', 'main'], localGitAbs);
					if (initRes.exitCode !== 0) {
						await runGit(['init'], localGitAbs);
					}
				}
				const targetRemote = opts.protocol === 'ssh' ? project.ssh_url_to_repo : project.http_url_to_repo;
				const hasOrigin = (await runGit(['remote', 'get-url', 'origin'], localGitAbs)).exitCode === 0;
				await runGit(hasOrigin ? ['remote', 'set-url', 'origin', targetRemote] : ['remote', 'add', 'origin', targetRemote], localGitAbs);
				this.onLog(`[Git] ${spec.localGitDirRel} → origin = ${targetRemote}`);
			}

			// Генерация .gitlab-ci.yml (автоматически учитывает все cfe/*/.git)
			const repoSync = new RepoSyncService(this.context, this.onLog);
			await repoSync.generateGitlabCiFile(root);

			// Первый commit & push
			if (opts.initialCommitAndPush) {
				for (const { spec, project } of createdOrFound) {
					const localGitAbs = path.resolve(root, spec.localGitDirRel);
					await runGit(['add', '-A'], localGitAbs);
					const diffRes = await runGit(['diff', '--cached', '--quiet'], localGitAbs);
					if (diffRes.exitCode !== 0) {
						const cRes = await runGit(['commit', '-m', 'chore: initial project layout & GitLab CI'], localGitAbs);
						if (cRes.exitCode !== 0) {
							this.onLog(`[Git] Ошибка commit в ${spec.localGitDirRel}: ${cRes.stderr}`, 'warn');
							continue;
						}
					}
					const targetRemote = opts.protocol === 'ssh' ? project.ssh_url_to_repo : project.http_url_to_repo;
					const authArgs = gitAuthConfigArgs(targetRemote, token);
					const pushRes = await runGit([...authArgs, 'push', '-u', 'origin', 'HEAD:main'], localGitAbs);
					if (pushRes.exitCode === 0) {
						this.onLog(`[Git] Push ${spec.localGitDirRel} → main OK`);
					} else {
						this.onLog(`[Git] Push ${spec.localGitDirRel} не удался: ${pushRes.stderr.trim() || pushRes.stdout.trim()}`, 'warn');
					}
				}
			}

			// Pipeline Schedule (только для cfg или mono)
			const schedTarget = createdOrFound.find((x) => x.spec.kind === 'cfg') ?? createdOrFound[0];
			if (opts.createSchedule && schedTarget) {
				try {
					const cron = opts.scheduleCron?.trim() || '0 2 * * *';
					const sched = await client.ensurePipelineSchedule(schedTarget.project.id, {
						description: `1C-REP Auto Sync (${cleanGroup})`,
						ref: 'main',
						cron,
					});
					this.onLog(`[GitLab] Pipeline Schedule #${sched.id} (${sched.created ? 'создан' : 'уже существует'}, cron: ${cron})`);
				} catch (err) {
					this.onLog(`[GitLab] Не удалось создать расписание: ${err instanceof Error ? err.message : String(err)}`, 'warn');
				}
			}

			// Токен Group Runner
			let runnerToken: string | undefined;
			if (opts.createRunnerToken) {
				const rt = await client.createGroupRunnerToken(rootGroup.id, [runnerTag], `${cleanGroup.replace(/\//g, '-')}-win-runner`);
				if (rt.ok) {
					runnerToken = rt.token;
					this.onLog(`[GitLab] Создан токен Group Runner (id=${rt.id}, тег: ${runnerTag}).`);
				} else {
					this.onLog(`[GitLab] ${rt.reason}`, 'warn');
				}
			}

			const summary = `Развёрнуто репозиториев: ${createdOrFound.length} в группе ${cleanGroup}.`;
			this.onLog(`[GitLab] Готово! ${summary}`);
			return { ok: true, runnerToken, summary };
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.onLog(`[GitLab] Ошибка авторазворота: ${msg}`, 'error');
			return { ok: false, summary: msg };
		}
	}

	public async createRunnerTokenOnly(
		root: string | undefined,
		gitlabUrl: string,
		groupPath: string,
		runnerTag: string,
		tokenOverride?: string
	): Promise<{ ok: boolean; token?: string; error?: string }> {
		const baseUrl = normalizeGitlabBaseUrl(gitlabUrl);
		if (tokenOverride?.trim()) {
			await this.saveToken(root, baseUrl, tokenOverride.trim());
		}
		const token = tokenOverride?.trim() || (await this.getToken(root, baseUrl));
		if (!token) {
			return { ok: false, error: 'Сначала укажите PAT GitLab (с областью api).' };
		}
		try {
			const cleanGroup = normalizeGitlabGroupPath(groupPath);
			const client = new GitlabApiClient({ baseUrl, token });
			const group = await client.findGroupByPath(cleanGroup);
			if (!group) {
				return { ok: false, error: `Группа «${cleanGroup || groupPath}» не найдена на сервере GitLab.` };
			}
			const res = await client.createGroupRunnerToken(group.id, [runnerTag.trim() || DEFAULT_GITLAB_RUNNER_TAG]);
			return res.ok ? { ok: true, token: res.token } : { ok: false, error: res.reason };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	public async discoverGroupForImport(
		root: string | undefined,
		gitlabUrl: string,
		groupPath: string,
		protocol: GitlabRemoteProtocol,
		tokenOverride?: string
	): Promise<{ ok: boolean; discovery?: GitlabImportDiscovery; error?: string }> {
		const cleanGroup = normalizeGitlabGroupPath(groupPath);
		const check = await this.testConnection(root, gitlabUrl, cleanGroup, tokenOverride);
		if (!check.ok) {
			return { ok: false, error: check.error };
		}
		if (!check.groupExists) {
			return { ok: false, error: `Группа «${groupPath}» не найдена в GitLab.` };
		}
		if (check.projects.length === 0) {
			return { ok: false, error: `В группе «${groupPath}» пока нет репозиториев.` };
		}
		return {
			ok: true,
			discovery: classifyImportedGitlabRepos(check.projects, groupPath, protocol),
		};
	}

	public async importFromGitlab(
		targetRoot: string,
		items: readonly GitlabClonePlanItem[],
		opts: {
			readonly gitlabUrl: string;
			readonly groupPath: string;
			readonly protocol: GitlabRemoteProtocol;
			readonly tokenOverride?: string;
			readonly layout: ProjectDeploymentLayout;
			readonly projectPrefix?: string;
		}
	): Promise<{ ok: boolean; cloned: number; error?: string }> {
		const rootAbs = path.resolve(targetRoot);
		const baseUrl = normalizeGitlabBaseUrl(opts.gitlabUrl);
		const token = opts.tokenOverride?.trim() || (await this.getToken(undefined, baseUrl));
		await fs.mkdir(rootAbs, { recursive: true });

		let cloned = 0;
		for (const item of items) {
			const destAbs = path.resolve(rootAbs, item.localRelDir);
			if (fssync.existsSync(path.join(destAbs, '.git'))) {
				this.onLog(`[GitLab Import] Каталог ${item.localRelDir} уже содержит .git — пропуск.`);
				continue;
			}
			await fs.mkdir(path.dirname(destAbs), { recursive: true });
			const authArgs = gitAuthConfigArgs(item.remoteUrl, token);
			this.onLog(`[GitLab Import] Клонирование ${item.gitlabPath} → ${item.localRelDir}…`);
			const res = await runGit([...authArgs, 'clone', item.remoteUrl, destAbs], rootAbs);
			if (res.exitCode !== 0) {
				const errText = res.stderr.trim() || res.stdout.trim();
				this.onLog(`[GitLab Import] Ошибка клонирования ${item.gitlabPath}: ${errText}`, 'error');
				return { ok: false, cloned, error: `Ошибка клонирования ${item.gitlabPath}: ${errText}` };
			}
			cloned += 1;
		}

		// Автозаполнение .env и ignore-файлов на основе фактически склонированной раскладки
		const envPath = path.join(rootAbs, '.env');
		const existingEnv = fssync.existsSync(envPath) ? await fs.readFile(envPath, 'utf8') : '';
		const parsedExisting = existingEnv ? Object.fromEntries(parseDotEnv(existingEnv)) : {};
		const snap = inspectProjectStructure(rootAbs, parsedExisting);
		const primaryExt = snap.extensions.find((e) => e.slug === 'osn') ?? snap.extensions[0];
		const updates: Record<string, string> = {
			PROJECT_LAYOUT: snap.detectedLayout === 'unknown' ? opts.layout : snap.detectedLayout,
			GITLAB_URL: baseUrl,
			GITLAB_GROUP_PATH: normalizeGitlabGroupPath(opts.groupPath),
			GITLAB_REMOTE_PROTOCOL: opts.protocol,
			EDT_OUTPUT_DIR: './docs/metadata',
			EDT_EXT_OUTPUT_DIR: './docs/metadata_ext',
		};
		if (opts.projectPrefix?.trim()) {
			updates.PROJECT_PREFIX = opts.projectPrefix.trim();
		}
		if (snap.configSrcDirRel) {
			updates.EDT_PROJECT_SRC = snap.configSrcDirRel;
		}
		if (snap.configProjectDirRel) {
			updates.SYNC_CFG_EDT_DIR = snap.configProjectDirRel;
		}
		if (snap.configGitDirRel) {
			updates.SYNC_CFG_GIT_DIR = snap.configGitDirRel;
		}
		if (primaryExt) {
			updates.EDT_EXT_SRC = primaryExt.srcDirRel;
			updates.SYNC_EXT_EDT_DIR = primaryExt.projectDirRel;
			updates.SYNC_EXT_GIT_DIR = primaryExt.gitDirRel;
			updates.SYNC_REPO_EXT_NAME = primaryExt.name;
		}
		await fs.writeFile(envPath, parseAndMergeDotEnv(existingEnv, updates), 'utf8');

		const ignoreContent = generateIgnoreFileContent(
			updates.PROJECT_PREFIX ?? parsedExisting.PROJECT_PREFIX ?? '',
			updates.EDT_PROJECT_SRC ?? './src',
			'./docs/metadata'
		);
		await fs.writeFile(path.join(rootAbs, '.antigravityignore'), ignoreContent, 'utf8');
		await fs.writeFile(path.join(rootAbs, '.geminiignore'), ignoreContent, 'utf8');

		this.onLog(`[GitLab Import] Готово! Склонировано репозиториев: ${cloned}. Созданы .env и ignore-файлы.`);
		return { ok: true, cloned };
	}

	public async inspectLocalRunner(runnerDirRaw?: string): Promise<LocalRunnerStatus> {
		const runnerDir = (runnerDirRaw?.trim() || DEFAULT_GITLAB_RUNNER_DIR);
		const exePath = path.join(runnerDir, 'gitlab-runner.exe');
		const cfgPath = path.join(runnerDir, 'config.toml');
		let exeExists = false;
		let exeSizeMb: number | undefined;
		try {
			const st = await fs.stat(exePath);
			if (st.isFile()) {
				exeExists = true;
				exeSizeMb = Math.round((st.size / (1024 * 1024)) * 10) / 10;
			}
		} catch {
			exeExists = false;
		}

		let configExists = false;
		let config: RunnerConfigInspection | undefined;
		if (fssync.existsSync(cfgPath)) {
			configExists = true;
			try {
				config = inspectRunnerConfigToml(await fs.readFile(cfgPath, 'utf8'));
			} catch {
				config = { urls: [], executors: [], warnings: ['Не удалось прочитать config.toml (требуются права).'] };
			}
		}

		let serviceStatus = 'не проверен';
		if (process.platform === 'win32') {
			serviceStatus = await new Promise<string>((resolve) => {
				const child = spawn('sc.exe', ['query', 'gitlab-runner'], { windowsHide: true });
				const out: Buffer[] = [];
				child.stdout?.on('data', (b: Buffer) => out.push(b));
				child.on('error', () => resolve('недоступен'));
				child.on('close', (code) => {
					const txt = Buffer.concat(out).toString('utf8');
					if (code !== 0) {
						resolve(/1060/.test(txt) ? 'служба не установлена' : 'не удалось проверить (права?)');
						return;
					}
					if (/RUNNING/i.test(txt)) {
						resolve('RUNNING');
					} else if (/STOPPED/i.test(txt)) {
						resolve('STOPPED');
					} else {
						resolve('установлена');
					}
				});
			});
		}

		return { runnerDir, exeExists, exeSizeMb, configExists, config, serviceStatus };
	}

	public async downloadGitlabRunner(runnerDirRaw: string, downloadUrlRaw: string): Promise<{ ok: boolean; exePath?: string; error?: string }> {
		const runnerDir = runnerDirRaw.trim() || DEFAULT_GITLAB_RUNNER_DIR;
		const downloadUrl = downloadUrlRaw.trim() || DEFAULT_GITLAB_RUNNER_URL;
		const exePath = path.join(runnerDir, 'gitlab-runner.exe');
		const partPath = `${exePath}.part`;

		try {
			await fs.mkdir(runnerDir, { recursive: true });
			this.onLog(`[Runner] Скачивание ${downloadUrl} → ${exePath}…`);
			const res = await fetch(downloadUrl, { signal: AbortSignal.timeout(180_000) });
			if (!res.ok) {
				throw new Error(`HTTP ${res.status} ${res.statusText}`);
			}
			const arr = Buffer.from(await res.arrayBuffer());
			if (arr.length < 1_000_000 || arr[0] !== 0x4d || arr[1] !== 0x5a) {
				throw new Error('Загруженный файл не похож на корректный Windows EXE (ожидался заголовок MZ, > 1 МБ).');
			}
			await fs.writeFile(partPath, arr);
			await fs.rename(partPath, exePath);
			const mb = Math.round((arr.length / (1024 * 1024)) * 10) / 10;
			this.onLog(`[Runner] Загружен gitlab-runner.exe (${mb} МБ): ${exePath}`);
			return { ok: true, exePath };
		} catch (err) {
			await fs.rm(partPath, { force: true }).catch(() => undefined);
			const msg = err instanceof Error ? err.message : String(err);
			this.onLog(`[Runner] Ошибка скачивания: ${msg}`, 'error');
			return { ok: false, error: msg };
		}
	}

	public async writeRunnerInstallScript(opts: {
		readonly runnerDir: string;
		readonly downloadUrl: string;
		readonly gitlabUrl: string;
		readonly runnerToken: string;
		readonly runnerTag: string;
	}): Promise<{ scriptPath: string; content: string }> {
		const runnerDir = opts.runnerDir.trim() || DEFAULT_GITLAB_RUNNER_DIR;
		await fs.mkdir(runnerDir, { recursive: true });
		const scriptPath = path.join(runnerDir, 'install-runner.ps1');
		const content = buildWindowsRunnerInstallScript({
			runnerDir,
			downloadUrl: opts.downloadUrl.trim() || DEFAULT_GITLAB_RUNNER_URL,
			gitlabUrl: opts.gitlabUrl,
			runnerToken: opts.runnerToken,
			runnerTag: opts.runnerTag.trim() || DEFAULT_GITLAB_RUNNER_TAG,
		});
		await fs.writeFile(scriptPath, `\uFEFF${content}`, 'utf8');
		this.onLog(`[Runner] Сгенерирован скрипт установки: ${scriptPath}`);
		return { scriptPath, content };
	}

	public async launchRunnerInstallElevated(scriptPath: string): Promise<boolean> {
		if (process.platform !== 'win32') {
			void vscode.window.showWarningMessage('Автозапуск службы Windows доступен только на Windows.');
			return false;
		}
		const confirm = await vscode.window.showWarningMessage(
			`Запустить установку службы GitLab Runner от имени Администратора (UAC)?\n${scriptPath}`,
			{ modal: true },
			'Запустить от Администратора'
		);
		if (confirm !== 'Запустить от Администратора') {
			return false;
		}
		return new Promise((resolve) => {
			const escaped = scriptPath.replaceAll("'", "''");
			const child = spawn(
				'powershell.exe',
				[
					'-NoProfile',
					'-Command',
					`Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit','-ExecutionPolicy','Bypass','-File','${escaped}'`,
				],
				{ windowsHide: true }
			);
			child.on('error', () => resolve(false));
			child.on('close', (code) => resolve(code === 0));
		});
	}
}
