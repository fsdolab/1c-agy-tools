import * as assert from 'node:assert';
import * as os from 'node:os';
import * as path from 'node:path';
import { currentProjectStatus, ProjectStorage } from '../../features/projects/projectRegistryStore';
import { copyFixtures, detectedProjects, resetLayout, type ProjectsFixture } from './workspaceProjectsFixture';

suite('проекты: строка состояния', () => {
	let fixture: ProjectsFixture;
	let copied: { roots: string[]; dispose: () => void };
	let RETAIL: string;
	let TWO_CONFIGURATIONS: string;
	let METRICS: string;

	setup(async () => {
		resetLayout();
		copied = copyFixtures('розница', 'две-конфигурации');
		[RETAIL, TWO_CONFIGURATIONS] = copied.roots;
		METRICS = path.join(RETAIL, 'src', 'cfe', 'метрики');
		fixture = await detectedProjects([RETAIL, TWO_CONFIGURATIONS]);
	});

	teardown(() => {
		fixture.instance.dispose();
		copied.dispose();
	});

	test('строка состояния: имя из избранного с тем же корнем, иначе имя проекта, в подсказке путь', async () => {
		await fixture.source.selectProject(METRICS);
		const projects = fixture.source.snapshotNow().projects;
		const metrics = projects.find((project) => project.root === METRICS);
		assert.ok(metrics);
		const storage = new ProjectStorage(path.join(os.tmpdir(), 'projects-status-bar.json'));
		storage.add('Розница', RETAIL);

		assert.deepStrictEqual(currentProjectStatus(metrics, storage, projects), { text: '$(folder) метрики', tooltip: METRICS });

		storage.add('Метрики', process.platform === 'win32' ? METRICS.toUpperCase() : METRICS);
		assert.deepStrictEqual(currentProjectStatus(metrics, storage, projects), { text: '$(folder) Метрики', tooltip: METRICS });

		storage.rename('Метрики', 'Сбор метрик');
		assert.strictEqual(currentProjectStatus(metrics, storage, projects).text, '$(folder) Сбор метрик');
	});
});
