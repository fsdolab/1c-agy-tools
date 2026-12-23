import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { hasAgyProjectMarkersSync } from '../../shared/projectLayout';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { runWithProject } from '../../shared/workspaceProjects';
import { initializeProjectCommand } from '../../features/projects/workspaceProjectCommands';
import {
	initializeChoices,
	initializeProject,
	initializeProjectResult,
	type InitializeChoice,
	type InitializeProjectUi,
} from '../../features/projects/projectInitialization';
import {
	ACCOUNTING,
	copyFixtures,
	createCandidateFolder,
	DELIVERY,
	detectedProjects,
	resetLayout,
	TWO_CONFIGURATIONS,
} from './workspaceProjectsFixture';

/** Ответы пользователя и что у него спрашивали. */
function recordingUi(answers: { pick?: string } = {}) {
	const asked = { choices: [] as InitializeChoice[][], opened: [] as string[], noFolder: 0 };
	const ui: InitializeProjectUi = {
		pickDirectory: async (choices) => {
			asked.choices.push([...choices]);
			return answers.pick;
		},
		openProjectFile: async (file) => {
			asked.opened.push(file);
		},
		noFolder: () => {
			asked.noFolder += 1;
		},
	};
	return { ui, asked };
}

suite('проекты: инициализация', () => {
	setup(() => {
		resetLayout();
	});

	test('единственная папка: создаётся .agt/infobase-links.json, проект текущий, файл открыт', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'init-single-'));
		const root = createCandidateFolder(tmp);
		const fixture = await detectedProjects([root]);
		const { ui, asked } = recordingUi();
		try {
			const created = await initializeProject(fixture.source, undefined, ui);

			const file = path.join(root, AGT_INFOBASE_LINKS_REL_PATH);
			assert.strictEqual(created, root);
			assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, links: [] });
			assert.deepStrictEqual(asked.choices, []);
			assert.deepStrictEqual(asked.opened, [file]);
			assert.strictEqual(fixture.instance.currentRoot(), root);
			assert.deepStrictEqual((await fixture.source.listProjects()).map((project) => project.root), [root]);
			assert.deepStrictEqual(await fixture.source.listCandidates(), []);
		} finally {
			fixture.instance.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('.agt/infobase-links.json уже есть: перезаписывается без вопроса', async () => {
		const copy = copyFixtures('пустая');
		const [root] = copy.roots;
		const file = path.join(root, AGT_INFOBASE_LINKS_REL_PATH);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, '{"version":1,"links":[{"id":"old"}]}', 'utf8');
		const fixture = await detectedProjects([root]);
		try {
			const ui = recordingUi();
			assert.strictEqual(await initializeProject(fixture.source, root, ui.ui), root);
			assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, links: [] });
		} finally {
			fixture.instance.dispose();
			copy.dispose();
		}
	});

	test('несколько папок: спрашивает каталог, отказ ничего не создаёт', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'init-multi-'));
		const source = createCandidateFolder(tmp, 'кандидат');
		const copy = copyFixtures('пустая');
		const [empty] = copy.roots;
		const fixture = await detectedProjects([source, empty]);
		const { ui, asked } = recordingUi();
		try {
			assert.strictEqual(await initializeProject(fixture.source, undefined, ui), undefined);

			assert.deepStrictEqual(
				asked.choices.map((choices) => choices.map((choice) => [choice.dir, choice.label, choice.description])),
				[[[source, 'кандидат', 'dump · Конфигуратор · БезПроекта'], [empty, 'пустая', undefined]]]
			);
			assert.strictEqual(hasAgyProjectMarkersSync(source), false);
			assert.strictEqual(hasAgyProjectMarkersSync(empty), false);
		} finally {
			fixture.instance.dispose();
			copy.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('каталог без исходного кода 1С: инициализируется как проект 1С (onec)', async () => {
		const copy = copyFixtures('пустая');
		const [empty] = copy.roots;
		const fixture = await detectedProjects([empty]);
		const { ui } = recordingUi();
		try {
			assert.strictEqual(await initializeProject(fixture.source, undefined, ui), empty);

			const file = path.join(empty, AGT_INFOBASE_LINKS_REL_PATH);
			assert.strictEqual(fs.existsSync(file), true);
			assert.strictEqual((await fixture.source.listProjects())[0].kind, 'onec');
		} finally {
			fixture.instance.dispose();
			copy.dispose();
		}
	});

	test('несколько папок: выбранный каталог становится проектом', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'init-pick-'));
		const source = createCandidateFolder(tmp, 'кандидат');
		const copy = copyFixtures('пустая');
		const [, ] = [source, copy.roots[0]];
		const empty = copy.roots[0];
		const fixture = await detectedProjects([source, empty]);
		const { ui } = recordingUi({ pick: empty });
		try {
			assert.strictEqual(await initializeProject(fixture.source, undefined, ui), empty);
			assert.strictEqual(hasAgyProjectMarkersSync(empty), true);
			assert.strictEqual(fixture.instance.currentRoot(), empty);
		} finally {
			fixture.instance.dispose();
			copy.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('варианты: папки рабочей области, затем вторые конфигурации', async () => {
		const fixture = await detectedProjects([TWO_CONFIGURATIONS]);
		try {
			const choices = initializeChoices(fixture.folders, await fixture.source.listCandidates());

			assert.deepStrictEqual(
				choices.map((choice) => [choice.dir, choice.label, choice.description]),
				[
					[TWO_CONFIGURATIONS, 'две-конфигурации', 'уже проект'],
					[DELIVERY, 'поставка', 'вторая конфигурация · Конфигуратор · Вторая'],
					[ACCOUNTING, 'учёт', 'вторая конфигурация · EDT · Учёт'],
				]
			);
		} finally {
			fixture.instance.dispose();
		}
	});

	test('для агента: без каталога при нескольких вариантах отказ с вариантами, с каталогом проект', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'init-agent-'));
		const source = createCandidateFolder(tmp, 'кандидат');
		const copy = copyFixtures('пустая');
		const [empty] = copy.roots;
		const fixture = await detectedProjects([source, empty]);
		try {
			const refused = await initializeProjectResult(fixture.source, undefined);
			assert.strictEqual(refused.success, false);
			assert.ok(refused.stderr.includes(source) && refused.stderr.includes(empty), refused.stderr);

			const created = await initializeProjectResult(fixture.source, source);
			assert.strictEqual(created.success, true);
			assert.deepStrictEqual(created.data, { root: source, current: source });

			const exists = await initializeProjectResult(fixture.source, source);
			assert.strictEqual(exists.success, false);
			assert.strictEqual(
				exists.stderr,
				`Файл проекта уже есть: ${path.join(source, AGT_INFOBASE_LINKS_REL_PATH)}`
			);
		} finally {
			fixture.instance.dispose();
			copy.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('команда для агента: каталог из projectPath, root или корня вызова, без вопросов', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'init-cmd-'));
		const source = createCandidateFolder(tmp, 'кандидат');
		const copy = copyFixtures('пустая');
		const [empty] = copy.roots;
		const fixture = await detectedProjects([source, empty]);
		try {
			const byPath = await initializeProjectCommand(fixture.source, { wait: true, projectPath: empty });
			assert.deepStrictEqual(byPath?.data, { root: empty, current: empty });
			assert.strictEqual(byPath?.stdout, '');

			const byCallRoot = await runWithProject(source, () => initializeProjectCommand(fixture.source, {}));
			assert.deepStrictEqual(byCallRoot?.data, { root: source, current: source });
			assert.strictEqual(hasAgyProjectMarkersSync(source), true);

			const byRoot = await initializeProjectCommand(fixture.source, { root: empty }, { wait: true });
			assert.strictEqual(
				byRoot?.stderr,
				`Файл проекта уже есть: ${path.join(empty, AGT_INFOBASE_LINKS_REL_PATH)}`
			);
		} finally {
			fixture.instance.dispose();
			copy.dispose();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
