/**
 * Чистые функции конфигурации источника внешних компонентов (GitLab / GitHub) и разбора GitLab Releases API v4.
 * Без зависимости от `vscode` для запуска в `node --test`.
 * @module componentSourceCore
 */

export type ComponentSourceKind = 'gitlab' | 'github';

export type ComponentId =
	| 'adapter'
	| 'metadataTree'
	| 'jre'
	| 'ovm'
	| 'allure'
	| 'vanessaAutomation'
	| 'vanessaExt'
	| 'yaxunit';

export const DEFAULT_GITLAB_BASE_URL = '';

export const DEFAULT_GITLAB_PROJECTS: Record<ComponentId, string> = {
	adapter: 'ai/agy/onec-debug-adapter',
	metadataTree: 'ai/agy/md-sparrow',
	jre: 'ai/agy/portable-jre',
	vanessaAutomation: 'ai/agy/vanessa-automation',
	vanessaExt: 'ai/agy/vanessa-ext',
	allure: 'ai/agy/allure',
	ovm: 'ai/agy/ovm',
	yaxunit: 'ai/agy/yaxunit',
};

export interface ReleaseAssetLike {
	name: string;
	browser_download_url: string;
}

export interface ReleaseLike {
	tag_name: string;
	prerelease: boolean;
	assets: ReleaseAssetLike[];
}

/** Нормализует базовый URL GitLab (без завершающих слэшей); пустая строка, если не задан. */
export function normalizeGitlabBaseUrl(raw: string | undefined): string {
	return (raw ?? '').trim().replace(/\/+$/, '');
}

/** Базовый URL GitLab REST API v4. */
export function gitlabApiBase(baseUrl: string): string {
	const normalized = normalizeGitlabBaseUrl(baseUrl);
	if (!normalized) {
		throw new Error('Не задан базовый URL GitLab (1c-agy-tools.components.gitlabBaseUrl).');
	}
	return `${normalized}/api/v4`;
}

/**
 * URL GitLab Releases API v4 для проекта.
 *
 * @param baseUrl - Базовый URL GitLab
 * @param projectPath - Путь проекта (например `ai/agy/onec-debug-adapter`)
 * @param tag - Конкретный тег (если не задан — список последних релизов)
 */
export function gitlabReleasesUrl(baseUrl: string, projectPath: string, tag?: string): string {
	const encodedProject = encodeURIComponent(projectPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, ''));
	const base = `${gitlabApiBase(baseUrl)}/projects/${encodedProject}/releases`;
	return tag ? `${base}/${encodeURIComponent(tag)}` : `${base}?per_page=10`;
}

/** HTTP-заголовки для запросов к GitLab API и скачивания артефактов. */
export function gitlabHeaders(token: string): Record<string, string> {
	const headers: Record<string, string> = {
		Accept: 'application/json',
		'User-Agent': '1c-agy-tools',
	};
	if (token) {
		headers['PRIVATE-TOKEN'] = token;
	}
	return headers;
}

/** Преобразует один объект релиза GitLab API v4 в унифицированный формат. */
export function parseGitlabRelease(item: unknown): ReleaseLike | undefined {
	if (item === null || typeof item !== 'object') {
		return undefined;
	}
	const record = item as Record<string, unknown>;
	if (typeof record.tag_name !== 'string' || record.tag_name.trim() === '') {
		return undefined;
	}
	const assetsObj = record.assets as Record<string, unknown> | undefined;
	const links = Array.isArray(assetsObj?.links) ? (assetsObj.links as Array<Record<string, unknown>>) : [];
	const assets: ReleaseAssetLike[] = [];
	for (const link of links) {
		if (link === null || typeof link !== 'object') {
			continue;
		}
		const name = typeof link.name === 'string' ? link.name.trim() : '';
		const url =
			(typeof link.direct_asset_url === 'string' && link.direct_asset_url.trim()) ||
			(typeof link.url === 'string' && link.url.trim()) ||
			'';
		if (name && url) {
			assets.push({ name, browser_download_url: url });
		}
	}
	return {
		tag_name: record.tag_name,
		prerelease: record.upcoming_release === true,
		assets,
	};
}

/** Выбирает последний стабильный релиз из ответа `GET /projects/:id/releases`. */
export function pickLatestGitlabRelease(response: unknown): ReleaseLike {
	if (!Array.isArray(response) || response.length === 0) {
		throw new Error('В GitLab нет опубликованных релизов.');
	}
	const parsed = response
		.map((item) => parseGitlabRelease(item))
		.filter((rel): rel is ReleaseLike => rel !== undefined);
	if (parsed.length === 0) {
		throw new Error('В ответе GitLab Releases нет корректных релизов.');
	}
	return parsed.find((rel) => !rel.prerelease) ?? parsed[0];
}

/** Возвращает путь проекта в GitLab для компонента с учётом пользовательских переопределений. */
export function resolveGitlabProjectPath(
	id: ComponentId | undefined,
	defaultProject: string | undefined,
	overrides: Partial<Record<ComponentId, string>> | undefined
): string | undefined {
	const custom = id ? overrides?.[id]?.trim() : undefined;
	if (custom) {
		return custom;
	}
	if (id && DEFAULT_GITLAB_PROJECTS[id]) {
		return DEFAULT_GITLAB_PROJECTS[id];
	}
	return defaultProject?.trim() || undefined;
}
