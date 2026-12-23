/**
 * Чистый Node-клиент GitLab REST API v4 (без зависимостей от VS Code API).
 * Использует встроенный `fetch` с инъекцией для unit-тестирования.
 *
 * Поддерживает:
 * - проверку токена и прав (`getCurrentUser`);
 * - поиск и пошаговое создание иерархии групп/подгрупп (`ensureGroupHierarchy`);
 * - поиск и создание репозиториев (`ensureProject`);
 * - создание `GIT_PUSH_TOKEN` (Group Access Token с fallback на Project Access Token);
 * - upsert CI/CD-переменных группы (`upsertGroupVariable`);
 * - создание токена Group Runner `glrt-...` (GitLab 15.10+ `POST /api/v4/user/runners`);
 * - настройку Pipeline Schedule и чтение статуса последнего пайплайна.
 *
 * @module gitlab/gitlabApiCore
 */

export interface GitlabUser {
	readonly id: number;
	readonly username: string;
	readonly name: string;
	readonly is_admin?: boolean;
}

export interface GitlabGroup {
	readonly id: number;
	readonly name: string;
	readonly path: string;
	readonly full_path: string;
	readonly web_url?: string;
	readonly visibility?: string;
}

export interface GitlabProject {
	readonly id: number;
	readonly name: string;
	readonly path: string;
	readonly path_with_namespace: string;
	readonly http_url_to_repo: string;
	readonly ssh_url_to_repo: string;
	readonly web_url: string;
	readonly default_branch?: string;
}

export interface GitlabPipelineSummary {
	readonly id: number;
	readonly status: string;
	readonly ref: string;
	readonly web_url: string;
	readonly updated_at?: string;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class GitlabApiError extends Error {
	constructor(
		public readonly status: number,
		message: string,
		public readonly body?: unknown
	) {
		super(message);
		this.name = 'GitlabApiError';
	}
}

/**
 * Нормализует базовый URL сервера GitLab (убирает завершающий `/`, добавляет `http://` если схема опущена).
 */
/**
 * Нормализует путь группы GitLab: принимает как относительный путь (`demo27/demoai27`),
 * так и полный HTTP/HTTPS/SSH URL или SCP-строку (`git@host:group/sub.git`).
 */
export function normalizeGitlabGroupPath(raw: string): string {
	let value = raw.trim();
	if (!value) {
		return '';
	}
	if (/^(?:https?|ssh):\/\//i.test(value)) {
		try {
			value = new URL(value).pathname;
		} catch {
			value = value.replace(/^(?:https?|ssh):\/\/[^/]+/i, '');
		}
	} else {
		const scpMatch = /^[^@\s]+@[^:\s/]+:(.+)$/.exec(value);
		if (scpMatch) {
			value = scpMatch[1];
		}
	}
	value = value.replace(/^\/+|\/+$/g, '');
	value = value.replace(/^groups\//i, '');
	const dashIdx = value.indexOf('/-/');
	if (dashIdx !== -1) {
		value = value.slice(0, dashIdx);
	}
	value = value.replace(/\.git$/i, '');
	return value
		.split('/')
		.map((s) => s.trim())
		.filter(Boolean)
		.join('/');
}

const GITLAB_GROUP_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;

function assertValidGitlabGroupSegment(seg: string): void {
	if (
		!GITLAB_GROUP_SEGMENT_RE.test(seg)
		|| /^[-_.]/.test(seg)
		|| /[-_.]$/.test(seg)
		|| /\.(?:git|atom)$/i.test(seg)
	) {
		throw new Error(
			`Недопустимый сегмент пути группы GitLab: «${seg}». `
			+ 'Укажите относительный путь группы (например, demo27/demoai27): только латиница, цифры, "_", "-", "."; '
			+ 'не начинать/не заканчивать на "-", "_", "." и не заканчивать на ".git" или ".atom".'
		);
	}
}

export function normalizeGitlabBaseUrl(raw: string): string {
	const trimmed = raw.trim().replace(/\/+$/, '');
	if (!trimmed) {
		throw new Error('Не указан URL сервера GitLab.');
	}
	if (/^https?:\/\//i.test(trimmed)) {
		const parsed = new URL(trimmed);
		return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
	}
	const parsed = new URL(`http://${trimmed}`);
	return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

function defaultExpiryDate(daysAhead = 360): string {
	const dt = new Date(Date.now() + daysAhead * 86_400_000);
	return dt.toISOString().slice(0, 10);
}

export class GitlabApiClient {
	private readonly baseUrl: string;
	private readonly token: string;
	private readonly fetchFn: FetchLike;
	private readonly timeoutMs: number;

	constructor(options: {
		readonly baseUrl: string;
		readonly token: string;
		readonly fetchFn?: FetchLike;
		readonly timeoutMs?: number;
	}) {
		this.baseUrl = normalizeGitlabBaseUrl(options.baseUrl);
		this.token = options.token.trim();
		this.fetchFn = options.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
		this.timeoutMs = options.timeoutMs ?? 20_000;
	}

	private async request<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
		const url = `${this.baseUrl}/api/v4${apiPath}`;
		const headers: Record<string, string> = {};
		if (this.token) {
			headers['PRIVATE-TOKEN'] = this.token;
		}
		if (body !== undefined) {
			headers['Content-Type'] = 'application/json';
		}

		const res = await this.fetchFn(url, {
			method,
			headers,
			body: body !== undefined ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(this.timeoutMs),
		});

		const text = await res.text();
		let parsed: unknown;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = text;
			}
		}

		if (!res.ok) {
			const msgDetail =
				typeof parsed === 'object' && parsed !== null && 'message' in parsed
					? JSON.stringify((parsed as { message: unknown }).message)
					: typeof parsed === 'string' && parsed.trim()
						? parsed.trim().slice(0, 300)
						: res.statusText;
			throw new GitlabApiError(res.status, `GitLab API ${method} ${apiPath} → HTTP ${res.status}: ${msgDetail}`, parsed);
		}
		return parsed as T;
	}

	public async getCurrentUser(): Promise<GitlabUser> {
		return this.request<GitlabUser>('GET', '/user');
	}

	public async findGroupByPath(fullPath: string): Promise<GitlabGroup | undefined> {
		const clean = normalizeGitlabGroupPath(fullPath);
		if (!clean) {
			return undefined;
		}
		try {
			return await this.request<GitlabGroup>('GET', `/groups/${encodeURIComponent(clean)}`);
		} catch (err) {
			if (err instanceof GitlabApiError && err.status === 404) {
				return undefined;
			}
			throw err;
		}
	}

	public async ensureGroupHierarchy(
		fullPath: string,
		visibility: 'private' | 'internal' | 'public' = 'private'
	): Promise<GitlabGroup> {
		const normalized = normalizeGitlabGroupPath(fullPath);
		const segments = normalized
			.split('/')
			.map((s) => s.trim())
			.filter(Boolean);
		if (segments.length === 0) {
			throw new Error('Путь группы GitLab не может быть пустым.');
		}
		for (const seg of segments) {
			assertValidGitlabGroupSegment(seg);
		}

		let current: GitlabGroup | undefined;
		let accPath = '';
		for (const seg of segments) {
			accPath = accPath ? `${accPath}/${seg}` : seg;
			const existing = await this.findGroupByPath(accPath);
			if (existing) {
				current = existing;
				continue;
			}
			const payload: Record<string, unknown> = {
				name: seg,
				path: seg,
				visibility,
			};
			if (current) {
				payload.parent_id = current.id;
			}
			current = await this.request<GitlabGroup>('POST', '/groups', payload);
		}
		return current!;
	}

	public async listGroupProjects(groupId: number, includeSubgroups = true): Promise<GitlabProject[]> {
		const query = `include_subgroups=${includeSubgroups ? 'true' : 'false'}&per_page=100`;
		return this.request<GitlabProject[]>('GET', `/groups/${groupId}/projects?${query}`);
	}

	public async findProjectByPath(fullPath: string): Promise<GitlabProject | undefined> {
		const clean = fullPath.trim().replace(/^\/+|\/+$/g, '');
		if (!clean) {
			return undefined;
		}
		try {
			return await this.request<GitlabProject>('GET', `/projects/${encodeURIComponent(clean)}`);
		} catch (err) {
			if (err instanceof GitlabApiError && err.status === 404) {
				return undefined;
			}
			throw err;
		}
	}

	public async ensureProject(
		groupId: number,
		fullPathOrSlug: string,
		displayName?: string,
		defaultBranch = 'main'
	): Promise<{ project: GitlabProject; created: boolean }> {
		const clean = fullPathOrSlug.trim().replace(/^\/+|\/+$/g, '');
		const existing = await this.findProjectByPath(clean);
		if (existing) {
			return { project: existing, created: false };
		}
		const slug = clean.split('/').pop() || clean;
		const project = await this.request<GitlabProject>('POST', '/projects', {
			name: displayName?.trim() || slug,
			path: slug,
			namespace_id: groupId,
			visibility: 'private',
			default_branch: defaultBranch,
			initialize_with_readme: false,
		});
		return { project, created: true };
	}

	public async ensurePushToken(
		groupId: number,
		projectIds: readonly number[],
		tokenName = '1c-agy-sync-push'
	): Promise<{ ok: true; token: string; scope: 'group' | 'project' } | { ok: false; reason: string }> {
		const expiresAt = defaultExpiryDate(360);
		try {
			const res = await this.request<{ token?: string }>(
				'POST',
				`/groups/${groupId}/access_tokens`,
				{
					name: tokenName,
					scopes: ['write_repository'],
					access_level: 40,
					expires_at: expiresAt,
				}
			);
			if (res.token) {
				return { ok: true, token: res.token, scope: 'group' };
			}
		} catch (err) {
			if (!(err instanceof GitlabApiError && (err.status === 403 || err.status === 404 || err.status === 400))) {
				return { ok: false, reason: err instanceof Error ? err.message : String(err) };
			}
		}

		// Fallback для GitLab CE / ограниченных прав группы → Project Access Token
		const firstProjectId = projectIds[0];
		if (firstProjectId !== undefined) {
			try {
				const res = await this.request<{ token?: string }>(
					'POST',
					`/projects/${firstProjectId}/access_tokens`,
					{
						name: tokenName,
						scopes: ['write_repository'],
						access_level: 40,
						expires_at: expiresAt,
					}
				);
				if (res.token) {
					return { ok: true, token: res.token, scope: 'project' };
				}
			} catch (err) {
				return {
					ok: false,
					reason: `Не удалось создать токен автоматически (Group/Project Access Token недоступен): ${err instanceof Error ? err.message : String(err)}`,
				};
			}
		}

		return {
			ok: false,
			reason: 'Не удалось создать Group/Project Access Token автоматически. Создайте токен с областью write_repository в GitLab UI.',
		};
	}

	public async upsertGroupVariable(
		groupId: number,
		key: string,
		value: string,
		opts?: { readonly masked?: boolean; readonly protected?: boolean }
	): Promise<'created' | 'updated'> {
		const payload = {
			key,
			value,
			masked: opts?.masked ?? true,
			protected: opts?.protected ?? false,
			variable_type: 'env_var',
		};
		try {
			await this.request('PUT', `/groups/${groupId}/variables/${encodeURIComponent(key)}`, payload);
			return 'updated';
		} catch (err) {
			if (err instanceof GitlabApiError && err.status === 404) {
				await this.request('POST', `/groups/${groupId}/variables`, payload);
				return 'created';
			}
			throw err;
		}
	}

	public async createGroupRunnerToken(
		groupId: number,
		tags: readonly string[],
		description = '1c-windows-runner'
	): Promise<{ ok: true; token: string; id: number } | { ok: false; reason: string }> {
		try {
			const res = await this.request<{ id: number; token?: string }>('POST', '/user/runners', {
				runner_type: 'group_type',
				group_id: groupId,
				tag_list: [...tags],
				description,
				run_untagged: false,
			});
			if (res.token) {
				return { ok: true, token: res.token, id: res.id };
			}
			return { ok: false, reason: 'GitLab не вернул токен раннера.' };
		} catch (err) {
			if (err instanceof GitlabApiError && (err.status === 404 || err.status === 403 || err.status === 400)) {
				return {
					ok: false,
					reason: 'API создания раннера недоступно (требуется GitLab 15.10+ и права Maintainer/Owner). Создайте раннер вручную в Group → Settings → CI/CD → Runners.',
				};
			}
			return { ok: false, reason: err instanceof Error ? err.message : String(err) };
		}
	}

	public async ensurePipelineSchedule(
		projectId: number,
		opts: { readonly description: string; readonly ref: string; readonly cron: string }
	): Promise<{ id: number; created: boolean }> {
		const schedules = await this.request<Array<{ id: number; description: string }>>(
			'GET',
			`/projects/${projectId}/pipeline_schedules`
		);
		const found = schedules.find((s) => s.description === opts.description);
		if (found) {
			return { id: found.id, created: false };
		}
		const created = await this.request<{ id: number }>(
			'POST',
			`/projects/${projectId}/pipeline_schedules`,
			{
				description: opts.description,
				ref: opts.ref,
				cron: opts.cron,
				cron_timezone: 'Europe/Moscow',
				active: true,
			}
		);
		return { id: created.id, created: true };
	}

	public async getLatestPipeline(projectId: number): Promise<GitlabPipelineSummary | undefined> {
		const list = await this.request<GitlabPipelineSummary[]>(
			'GET',
			`/projects/${projectId}/pipelines?per_page=1`
		);
		return list[0];
	}
}
