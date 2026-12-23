/**
 * Тесты провайдера GitLab Releases API v4 и маршрутизации компонентов.
 * Запуск: npm run compile && node --test out/test/shared/componentSource.node.js
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
	DEFAULT_GITLAB_BASE_URL,
	DEFAULT_GITLAB_PROJECTS,
	gitlabHeaders,
	gitlabReleasesUrl,
	normalizeGitlabBaseUrl,
	parseGitlabRelease,
	pickLatestGitlabRelease,
	resolveGitlabProjectPath,
} from '../../shared/componentSourceCore';

describe('componentSourceCore (GitLab Releases API v4)', () => {
	test('формирует URL списка и конкретного тега с кодированием пути проекта', () => {
		assert.equal(
			gitlabReleasesUrl('https://gitlab.example.com/', 'ai/agy/allure'),
			'https://gitlab.example.com/api/v4/projects/ai%2Fagy%2Fallure/releases?per_page=10'
		);
		assert.equal(
			gitlabReleasesUrl('https://gitlab.example.com', '/ai/agy/vanessa-automation.git', '1.2.043.1'),
			'https://gitlab.example.com/api/v4/projects/ai%2Fagy%2Fvanessa-automation/releases/1.2.043.1'
		);
		assert.equal(normalizeGitlabBaseUrl('  '), DEFAULT_GITLAB_BASE_URL);
		assert.equal(DEFAULT_GITLAB_BASE_URL, '');
	});

	test('добавляет PRIVATE-TOKEN только при наличии токена', () => {
		assert.equal(gitlabHeaders('')['PRIVATE-TOKEN'], undefined);
		assert.equal(gitlabHeaders('demo-token-value')['PRIVATE-TOKEN'], 'demo-token-value');
	});

	test('парсит релиз GitLab с приоритетом direct_asset_url', () => {
		const parsed = parseGitlabRelease({
			tag_name: 'v1.2.3',
			upcoming_release: false,
			assets: {
				links: [
					{
						name: 'vanessa-automation-1.2.043.1.zip',
						url: 'https://gitlab.example.com/fallback.zip',
						direct_asset_url: 'https://gitlab.example.com/direct.zip',
					},
					{
						name: 'only-url.zip',
						url: 'https://gitlab.example.com/only-url.zip',
					},
				],
			},
		});

		assert.equal(parsed?.tag_name, 'v1.2.3');
		assert.equal(parsed?.prerelease, false);
		assert.deepEqual(parsed?.assets, [
			{ name: 'vanessa-automation-1.2.043.1.zip', browser_download_url: 'https://gitlab.example.com/direct.zip' },
			{ name: 'only-url.zip', browser_download_url: 'https://gitlab.example.com/only-url.zip' },
		]);
	});

	test('выбирает первый стабильный релиз, пропуская upcoming_release', () => {
		const picked = pickLatestGitlabRelease([
			{ tag_name: 'v2.0.0-rc1', upcoming_release: true, assets: { links: [] } },
			{ tag_name: 'v1.5.0', upcoming_release: false, assets: { links: [] } },
		]);
		assert.equal(picked.tag_name, 'v1.5.0');
	});

	test('учитывает переопределения путей проектов GitLab', () => {
		assert.equal(
			resolveGitlabProjectPath('vanessaAutomation', undefined, {}),
			DEFAULT_GITLAB_PROJECTS.vanessaAutomation
		);
		assert.equal(
			resolveGitlabProjectPath('allure', undefined, { allure: 'custom/fork/allure' }),
			'custom/fork/allure'
		);
		assert.equal('adapter' in DEFAULT_GITLAB_PROJECTS, false);
		assert.equal('jre' in DEFAULT_GITLAB_PROJECTS, false);
		assert.equal('metadataTree' in DEFAULT_GITLAB_PROJECTS, false);
		assert.equal('ovm' in DEFAULT_GITLAB_PROJECTS, false);
	});
});
