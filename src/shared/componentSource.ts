/**
 * Конфигурация источника внешних компонентов (GitLab / GitHub) в контексте VS Code.
 * @module componentSource
 */

import * as vscode from 'vscode';
import { projectConfiguration } from './workspace/projectContextAdapter';
import { currentRoot } from './workspace/activeProjectState';
import {
	type ComponentId,
	type ComponentSourceKind,
	DEFAULT_GITLAB_BASE_URL,
	DEFAULT_GITLAB_PROJECTS,
	gitlabApiBase,
	gitlabHeaders,
	gitlabReleasesUrl,
	normalizeGitlabBaseUrl,
	parseGitlabRelease,
	pickLatestGitlabRelease,
	type ReleaseAssetLike,
	type ReleaseLike,
	resolveGitlabProjectPath,
} from './componentSourceCore';

export {
	type ComponentId,
	type ComponentSourceKind,
	DEFAULT_GITLAB_BASE_URL,
	DEFAULT_GITLAB_PROJECTS,
	gitlabApiBase,
	gitlabHeaders,
	gitlabReleasesUrl,
	normalizeGitlabBaseUrl,
	parseGitlabRelease,
	pickLatestGitlabRelease,
	type ReleaseAssetLike,
	type ReleaseLike,
	resolveGitlabProjectPath,
};

export interface ComponentSourceConfig {
	source: ComponentSourceKind;
	gitlabBaseUrl: string;
	gitlabProjects: Record<ComponentId, string>;
	gitlabToken: string;
}

/** Читает токен GitLab из переменных окружения (для приватных репозиториев). */
export function resolveGitlabToken(): string {
	return (process.env.AGY_GITLAB_TOKEN ?? process.env.GITLAB_TOKEN ?? '').trim();
}

/** Читает базовый URL GitLab из переменных окружения (если не задан в настройках VS Code). */
export function resolveEnvGitlabBaseUrl(): string {
	return normalizeGitlabBaseUrl(process.env.AGY_GITLAB_BASE_URL ?? process.env.GITLAB_BASE_URL ?? '');
}

/**
 * Читает активную конфигурацию источника компонентов для проекта.
 * По умолчанию используется публичный GitHub Releases; для корпоративного GitLab
 * укажите `1c-agy-tools.components.source = "gitlab"` и `1c-agy-tools.components.gitlabBaseUrl`
 * (или переменные окружения `AGY_COMPONENTS_SOURCE` / `AGY_GITLAB_BASE_URL`).
 */
export function resolveComponentSourceConfig(root: string | undefined = currentRoot()): ComponentSourceConfig {
	let cfg: vscode.WorkspaceConfiguration | undefined;
	try {
		cfg = projectConfiguration(root);
	} catch {
		cfg = undefined;
	}
	const envSource = (process.env.AGY_COMPONENTS_SOURCE ?? '').trim().toLowerCase();
	const rawSource = cfg?.get<string>('components.source', '')?.trim().toLowerCase() || envSource || 'github';
	const gitlabBaseUrl =
		normalizeGitlabBaseUrl(cfg?.get<string>('components.gitlabBaseUrl', DEFAULT_GITLAB_BASE_URL)) ||
		resolveEnvGitlabBaseUrl();
	// Если выбран gitlab, но URL сервера не задан — безопасно откатываемся на публичный GitHub
	const source: ComponentSourceKind = rawSource === 'gitlab' && gitlabBaseUrl !== '' ? 'gitlab' : 'github';
	const overrides = cfg?.get<Partial<Record<ComponentId, string>>>('components.gitlabProjects', {});
	const gitlabProjects: Record<ComponentId, string> = { ...DEFAULT_GITLAB_PROJECTS };
	if (overrides && typeof overrides === 'object') {
		for (const key of Object.keys(DEFAULT_GITLAB_PROJECTS) as ComponentId[]) {
			const val = overrides[key];
			if (typeof val === 'string' && val.trim() !== '') {
				gitlabProjects[key] = val.trim();
			}
		}
	}
	return {
		source,
		gitlabBaseUrl,
		gitlabProjects,
		gitlabToken: resolveGitlabToken(),
	};
}
