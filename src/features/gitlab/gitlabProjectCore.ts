/**
 * Чистая (без `vscode`) логика планирования репозиториев GitLab (Схема Б / Схема А),
 * автоклассификации проектов при импорте из GitLab, генерации `.gitignore`,
 * скрипта установки Windows GitLab Runner (`install-runner.ps1`) и анализа `config.toml`.
 *
 * @module gitlab/gitlabProjectCore
 */

import * as path from 'node:path';
import type { DetectedProjectExtension } from '../agy/projectExtensionsCore';
import type { ProjectDeploymentLayout } from '../ibases/edtWorkspaceLayout';
import type { GitlabProject } from './gitlabApiCore';
import { normalizeGitlabBaseUrl, normalizeGitlabGroupPath } from './gitlabApiCore';

export const DEFAULT_GITLAB_RUNNER_URL =
	'https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest/binaries/gitlab-runner-windows-amd64.exe';
export const DEFAULT_GITLAB_RUNNER_DIR = 'C:\\GitLab-Runner';
export const DEFAULT_GITLAB_RUNNER_TAG = '1c-windows';

export type GitlabRemoteProtocol = 'ssh' | 'http';

export interface GitlabRepoSpec {
	readonly id: string;
	readonly kind: 'cfg' | 'ext' | 'mono';
	readonly label: string;
	readonly localGitDirRel: string;
	readonly localEdtDirRel: string;
	readonly gitlabPath: string;
	readonly remoteUrl: string;
	readonly slug?: string;
	readonly extName?: string;
	readonly enabled: boolean;
	readonly existsOnServer?: boolean;
}

export interface GitlabClonePlanItem {
	readonly projectId: number;
	readonly gitlabPath: string;
	readonly remoteUrl: string;
	readonly localRelDir: string;
	readonly role: 'cfg' | 'ext' | 'mono';
	readonly slug?: string;
}

export interface GitlabImportDiscovery {
	readonly detectedLayout: ProjectDeploymentLayout;
	readonly items: readonly GitlabClonePlanItem[];
}

export interface RunnerConfigInspection {
	readonly concurrent?: number;
	readonly urls: readonly string[];
	readonly executors: readonly string[];
	readonly warnings: readonly string[];
}

/**
 * Формирует Git remote URL (SSH или HTTP/HTTPS) для указанного пути проекта GitLab.
 */
export function buildRemoteUrl(
	baseUrlRaw: string,
	projectPathRaw: string,
	protocol: GitlabRemoteProtocol
): string {
	const base = normalizeGitlabBaseUrl(baseUrlRaw);
	const cleanPath = projectPathRaw.trim().replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
	if (protocol === 'http') {
		return `${base}/${cleanPath}.git`;
	}
	const parsed = new URL(base);
	if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
		return `ssh://git@${parsed.hostname}:${parsed.port}/${cleanPath}.git`;
	}
	return `git@${parsed.hostname}:${cleanPath}.git`;
}

/**
 * Строит план локальных ↔ удалённых репозиториев GitLab под выбранную схему раскладки.
 */
export function buildGitlabRepoPlan(input: {
	readonly baseUrl: string;
	readonly groupPath: string;
	readonly protocol: GitlabRemoteProtocol;
	readonly layout: ProjectDeploymentLayout;
	readonly projectSlug: string;
	readonly configProjectDirRel?: string;
	readonly extensions: readonly DetectedProjectExtension[];
	readonly existingPaths?: ReadonlySet<string>;
}): GitlabRepoSpec[] {
	const group = normalizeGitlabGroupPath(input.groupPath);
	const existing = input.existingPaths;
	const exists = (p: string): boolean | undefined => (existing ? existing.has(p.toLowerCase()) : undefined);

	if (input.layout === 'flat') {
		const slug = (input.projectSlug || 'project').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'project';
		const gitlabPath = group ? `${group}/${slug}` : slug;
		return [
			{
				id: 'mono',
				kind: 'mono',
				label: 'Весь проект (монорепозиторий)',
				localGitDirRel: '.',
				localEdtDirRel: input.configProjectDirRel || '.',
				gitlabPath,
				remoteUrl: buildRemoteUrl(input.baseUrl, gitlabPath, input.protocol),
				enabled: true,
				existsOnServer: exists(gitlabPath),
			},
		];
	}

	const result: GitlabRepoSpec[] = [];
	const cfgPath = group ? `${group}/cfg` : 'cfg';
	result.push({
		id: 'cfg',
		kind: 'cfg',
		label: 'Основная конфигурация (cfg)',
		localGitDirRel: './cfg',
		localEdtDirRel: input.configProjectDirRel || './cfg',
		gitlabPath: cfgPath,
		remoteUrl: buildRemoteUrl(input.baseUrl, cfgPath, input.protocol),
		enabled: true,
		existsOnServer: exists(cfgPath),
	});

	for (const ext of input.extensions) {
		const slug = ext.slug || 'ext';
		const extPath = group ? `${group}/cfe/${slug}` : `cfe/${slug}`;
		result.push({
			id: `ext:${slug}`,
			kind: 'ext',
			label: `Расширение: ${ext.name}`,
			localGitDirRel: `./cfe/${slug}`,
			localEdtDirRel: ext.projectDirRel,
			gitlabPath: extPath,
			remoteUrl: buildRemoteUrl(input.baseUrl, extPath, input.protocol),
			slug,
			extName: ext.name,
			enabled: ext.isPrimary,
			existsOnServer: exists(extPath),
		});
	}

	return result;
}

/**
 * Автоматически классифицирует список репозиториев группы GitLab при импорте
 * (Схема Б `cfg` + `cfe/*` vs плоская Схема А).
 */
export function classifyImportedGitlabRepos(
	projects: readonly GitlabProject[],
	groupPath: string,
	protocol: GitlabRemoteProtocol
): GitlabImportDiscovery {
	const groupPrefix = normalizeGitlabGroupPath(groupPath).toLowerCase();
	const items: GitlabClonePlanItem[] = [];
	let hasCfgOrCfe = false;

	for (const proj of projects) {
		const fullLower = proj.path_with_namespace.toLowerCase();
		const rel = groupPrefix && fullLower.startsWith(`${groupPrefix}/`)
			? proj.path_with_namespace.slice(groupPrefix.length + 1)
			: proj.path;
		const relParts = rel.split('/').filter(Boolean);
		const remoteUrl = protocol === 'ssh' ? proj.ssh_url_to_repo : proj.http_url_to_repo;

		if (relParts.length === 1 && relParts[0].toLowerCase() === 'cfg') {
			hasCfgOrCfe = true;
			items.push({
				projectId: proj.id,
				gitlabPath: proj.path_with_namespace,
				remoteUrl,
				localRelDir: './cfg',
				role: 'cfg',
			});
		} else if (relParts.length >= 2 && relParts[0].toLowerCase() === 'cfe') {
			hasCfgOrCfe = true;
			const slug = relParts[1].toLowerCase();
			items.push({
				projectId: proj.id,
				gitlabPath: proj.path_with_namespace,
				remoteUrl,
				localRelDir: `./cfe/${slug}`,
				role: 'ext',
				slug,
			});
		} else if (projects.length === 1) {
			items.push({
				projectId: proj.id,
				gitlabPath: proj.path_with_namespace,
				remoteUrl,
				localRelDir: '.',
				role: 'mono',
			});
		} else {
			items.push({
				projectId: proj.id,
				gitlabPath: proj.path_with_namespace,
				remoteUrl,
				localRelDir: `./${path.posix.basename(rel)}`,
				role: 'ext',
				slug: path.posix.basename(rel).toLowerCase(),
			});
		}
	}

	items.sort((a, b) => {
		const rank = (r: GitlabClonePlanItem['role']): number => (r === 'cfg' ? 0 : r === 'mono' ? 1 : 2);
		const diff = rank(a.role) - rank(b.role);
		return diff !== 0 ? diff : a.localRelDir.localeCompare(b.localRelDir, 'ru');
	});

	return {
		detectedLayout: hasCfgOrCfe ? 'grouped' : 'flat',
		items,
	};
}

/**
 * Генерирует стандартный `.gitignore` для проектов 1C:EDT + 1C AGY Tools.
 */
export function generateStandard1cGitignore(layout: ProjectDeploymentLayout): string {
	const lines = [
		'# Локальные секреты и окружение 1C AGY Tools',
		'.env',
		'',
		'# Служебные и временные каталоги',
		'build/',
		'.agt/',
		'.metadata/',
	];
	if (layout === 'flat') {
		lines.push('docs/metadata/', 'docs/metadata_ext/');
	}
	lines.push('');
	return lines.join('\n');
}

function escapePsSingle(value: string): string {
	return value.replaceAll("'", "''");
}

/**
 * Генерирует готовый PowerShell-скрипт установки и регистрации Windows GitLab Runner
 * (`shell` / `powershell`, `concurrent = 1`, служба Windows).
 */
export function buildWindowsRunnerInstallScript(opts: {
	readonly runnerDir: string;
	readonly downloadUrl: string;
	readonly gitlabUrl: string;
	readonly runnerToken: string;
	readonly runnerTag: string;
	readonly description?: string;
	readonly serviceUser?: string;
}): string {
	const runnerDir = escapePsSingle(opts.runnerDir.trim() || DEFAULT_GITLAB_RUNNER_DIR);
	const downloadUrl = escapePsSingle(opts.downloadUrl.trim() || DEFAULT_GITLAB_RUNNER_URL);
	const gitlabUrl = escapePsSingle(opts.gitlabUrl.trim());
	const runnerToken = escapePsSingle(opts.runnerToken.trim());
	const runnerTag = escapePsSingle(opts.runnerTag.trim() || DEFAULT_GITLAB_RUNNER_TAG);
	const description = escapePsSingle(opts.description?.trim() || '1c-windows-runner');
	const serviceUser = opts.serviceUser?.trim() ? escapePsSingle(opts.serviceUser.trim()) : '';

	const lines = [
		'# Auto-generated by 1C AGY Tools - Windows GitLab Runner setup',
		'# Run in PowerShell as Administrator.',
		'$ErrorActionPreference = "Stop"',
		'',
		`$runnerDir = '${runnerDir}'`,
		`$exePath = Join-Path $runnerDir 'gitlab-runner.exe'`,
		`$downloadUrl = '${downloadUrl}'`,
		`$gitlabUrl = '${gitlabUrl}'`,
		`$runnerToken = '${runnerToken}'`,
		`$runnerTag = '${runnerTag}'`,
		`$description = '${description}'`,
		'',
		'New-Item -ItemType Directory -Force -Path $runnerDir | Out-Null',
		'if (-not (Test-Path -LiteralPath $exePath)) {',
		'    Write-Host "Downloading gitlab-runner.exe..."',
		'    Invoke-WebRequest -Uri $downloadUrl -OutFile $exePath -UseBasicParsing',
		'}',
		'',
		'Set-Location -LiteralPath $runnerDir',
		'if ($runnerToken -and $gitlabUrl) {',
		'    $regArgs = @(',
		'        "register", "--non-interactive",',
		'        "--url", $gitlabUrl,',
		'        "--token", $runnerToken,',
		'        "--executor", "shell",',
		'        "--shell", "powershell",',
		'        "--description", $description',
		'    )',
		...(runnerToken && !runnerToken.startsWith('glrt-')
			? ['    $regArgs += @("--tag-list", $runnerTag)']
			: !runnerToken
				? ['    if (-not $runnerToken.StartsWith("glrt-")) {', '        $regArgs += @("--tag-list", $runnerTag)', '    }']
				: []),
		'    & $exePath @regArgs',
		'    if ($LASTEXITCODE -ne 0) { throw "gitlab-runner register failed ($LASTEXITCODE)" }',
		'} else {',
		'    Write-Warning "GITLAB_URL or registration token is not set - skipping register step."',
		'}',
		'',
		'$configPath = Join-Path $runnerDir "config.toml"',
		'if (Test-Path -LiteralPath $configPath) {',
		'    $toml = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8',
		'    if ($toml -match "(?m)^concurrent\\s*=") {',
		'        $toml = [regex]::Replace($toml, "(?m)^concurrent\\s*=\\s*\\d+", "concurrent = 1")',
		'    } else {',
		'        $toml = "concurrent = 1`r`n" + $toml',
		'    }',
		'    [System.IO.File]::WriteAllText($configPath, $toml, (New-Object System.Text.UTF8Encoding($false)))',
		'    Write-Host "Set concurrent = 1 in config.toml"',
		'}',
		'',
		'try {',
		'    & $exePath stop | Out-Null',
		'} catch {}',
	];

	if (serviceUser) {
		lines.push(
			`& $exePath install --user '${serviceUser}'`,
		);
	} else {
		lines.push('& $exePath install');
	}

	lines.push(
		'& $exePath start',
		'& $exePath status',
		'Write-Host "Done! Check runner status (Online) and tag $runnerTag in GitLab."',
		'',
	);
	return lines.join('\r\n');
}

/**
 * Разбирает `config.toml` GitLab Runner и проверяет критичные настройки для 1С (`concurrent = 1`, `shell`).
 */
export function inspectRunnerConfigToml(content: string): RunnerConfigInspection {
	const warnings: string[] = [];
	const concurrentMatch = /^\s*concurrent\s*=\s*(\d+)/m.exec(content);
	const concurrent = concurrentMatch ? Number.parseInt(concurrentMatch[1], 10) : undefined;
	if (concurrent !== undefined && concurrent > 1) {
		warnings.push(`concurrent = ${concurrent}: для 1С рекомендуется установить concurrent = 1, чтобы избежать конфликтов за сервисную ИБ *-STR и общий кэш EDT.`);
	}
	const urls = [...content.matchAll(/^\s*url\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
	const executors = [...content.matchAll(/^\s*executor\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
	if (executors.some((e) => e.toLowerCase() !== 'shell')) {
		warnings.push('Для Windows-сборок 1С (1cv8.exe / 1cedtcli.exe) требуется executor = "shell".');
	}
	return { concurrent, urls, executors, warnings };
}
