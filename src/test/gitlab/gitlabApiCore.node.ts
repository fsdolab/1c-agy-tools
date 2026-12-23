import test from 'node:test';
import assert from 'node:assert/strict';
import { GitlabApiClient, normalizeGitlabBaseUrl, normalizeGitlabGroupPath } from '../../features/gitlab/gitlabApiCore';

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

test('normalizeGitlabBaseUrl cleans trailing slashes and adds default scheme', () => {
	assert.equal(normalizeGitlabBaseUrl('http://gitlab.example.local/'), 'http://gitlab.example.local');
	assert.equal(normalizeGitlabBaseUrl('https://git.example.com///'), 'https://git.example.com');
	assert.equal(normalizeGitlabBaseUrl('gitlab.local:8080'), 'http://gitlab.local:8080');
});

test('normalizeGitlabGroupPath extracts clean group path from raw path, URLs and SCP SSH', () => {
	assert.equal(normalizeGitlabGroupPath('demo27/demoai27'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath('http://gitlab.example.local/demo27/demoai27'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath('https://gitlab.example.local/groups/demo27/demoai27/-/settings'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath('ssh://git@gitlab.example.local:2222/demo27/demoai27.git'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath('git@gitlab.example.local:demo27/demoai27.git'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath('/demo27/demoai27/'), 'demo27/demoai27');
	assert.equal(normalizeGitlabGroupPath(''), '');
});

test('GitlabApiClient creates group hierarchy, projects, push token fallback, variables, runner token and schedule', async () => {
	const calls: Array<{ method: string; url: string; body?: unknown; token?: string | null }> = [];
	const groups = new Map<string, { id: number; name: string; path: string; full_path: string }>();
	let nextGroupId = 10;

	const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
		const method = init?.method ?? 'GET';
		const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
		const headers = new Headers(init?.headers);
		calls.push({ method, url, body: parsedBody, token: headers.get('PRIVATE-TOKEN') });

		const u = new URL(url);
		const p = u.pathname;

		if (method === 'GET' && p === '/api/v4/user') {
			return jsonResponse({ id: 1, username: 'admin', name: 'Admin' });
		}
		if (method === 'GET' && p.startsWith('/api/v4/groups/') && !p.includes('/projects')) {
			const key = decodeURIComponent(p.slice('/api/v4/groups/'.length));
			const found = groups.get(key);
			return found ? jsonResponse(found) : jsonResponse({ message: '404 Group Not Found' }, 404);
		}
		if (method === 'POST' && p === '/api/v4/groups') {
			const b = parsedBody as { name: string; path: string; parent_id?: number };
			const parent = [...groups.values()].find((g) => g.id === b.parent_id);
			const fullPath = parent ? `${parent.full_path}/${b.path}` : b.path;
			const g = { id: nextGroupId++, name: b.name, path: b.path, full_path: fullPath };
			groups.set(fullPath, g);
			return jsonResponse(g, 201);
		}
		if (method === 'GET' && p.startsWith('/api/v4/projects/') && !p.endsWith('/pipeline_schedules')) {
			return jsonResponse({ message: 'Not Found' }, 404);
		}
		if (method === 'POST' && p === '/api/v4/projects') {
			const b = parsedBody as { name: string; path: string; namespace_id: number };
			return jsonResponse({
				id: 100,
				name: b.name,
				path: b.path,
				path_with_namespace: `demoai27/${b.path}`,
				http_url_to_repo: `http://gitlab.local/demoai27/${b.path}.git`,
				ssh_url_to_repo: `git@gitlab.local:demoai27/${b.path}.git`,
				web_url: `http://gitlab.local/demoai27/${b.path}`,
			}, 201);
		}
		if (method === 'POST' && /\/groups\/\d+\/access_tokens$/.test(p)) {
			// Simulate restricted group token -> force fallback to project token
			return jsonResponse({ message: 'Forbidden' }, 403);
		}
		if (method === 'POST' && p === '/api/v4/projects/100/access_tokens') {
			return jsonResponse({ token: 'glpat-proj-123' }, 201);
		}
		if (method === 'PUT' && /\/groups\/\d+\/variables\//.test(p)) {
			return jsonResponse({ message: 'Not Found' }, 404);
		}
		if (method === 'POST' && /\/groups\/\d+\/variables$/.test(p)) {
			return jsonResponse({ key: (parsedBody as { key: string }).key }, 201);
		}
		if (method === 'POST' && p === '/api/v4/user/runners') {
			return jsonResponse({ id: 77, token: 'glrt-abc-xyz' }, 201);
		}
		if (method === 'GET' && p === '/api/v4/projects/100/pipeline_schedules') {
			return jsonResponse([]);
		}
		if (method === 'POST' && p === '/api/v4/projects/100/pipeline_schedules') {
			return jsonResponse({ id: 55 }, 201);
		}
		return jsonResponse({ message: `Unhandled ${method} ${p}` }, 500);
	};

	const client = new GitlabApiClient({
		baseUrl: 'http://gitlab.local',
		token: 'pat-secret',
		fetchFn: mockFetch,
	});

	const user = await client.getCurrentUser();
	assert.equal(user.username, 'admin');

	const cfeGroup = await client.ensureGroupHierarchy('demoai27/cfe');
	assert.equal(cfeGroup.full_path, 'demoai27/cfe');
	assert.equal(groups.size, 2);

	const urlGroup = await client.ensureGroupHierarchy('http://gitlab.example.local/demo27/demoai27');
	assert.equal(urlGroup.full_path, 'demo27/demoai27');
	assert.ok(!groups.has('http:'), 'URL scheme must not be created as a GitLab group segment');

	await assert.rejects(
		() => client.ensureGroupHierarchy('demo27/неверная группа'),
		/Недопустимый сегмент пути группы GitLab/
	);

	const rootGroup = groups.get('demoai27')!;
	const ensured = await client.ensureProject(rootGroup.id, 'demoai27/cfg', 'cfg');
	assert.equal(ensured.created, true);

	const pushTok = await client.ensurePushToken(rootGroup.id, [ensured.project.id]);
	assert.deepEqual(pushTok, { ok: true, token: 'glpat-proj-123', scope: 'project' });

	const varRes = await client.upsertGroupVariable(rootGroup.id, 'SYNC_IB_PASS', 's3cr3t', { masked: true });
	assert.equal(varRes, 'created');

	const runnerRes = await client.createGroupRunnerToken(rootGroup.id, ['1c-windows'], 'win-runner');
	assert.deepEqual(runnerRes, { ok: true, token: 'glrt-abc-xyz', id: 77 });

	const sched = await client.ensurePipelineSchedule(ensured.project.id, {
		description: '1C-REP Auto Sync',
		ref: 'main',
		cron: '0 2 * * *',
	});
	assert.deepEqual(sched, { id: 55, created: true });
	assert.ok(calls.every((c) => c.token === 'pat-secret'));
});
