import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { normalizeProjectRoot, type ProjectCandidate } from '../../shared/workspaceProjects';
import {
	buildCompareOpenArgs,
	resolveCompareTargetsFromSelection,
	type WorkspaceProjectsNode,
} from '../../features/projects/workspaceProjectCommands';
import { candidateDescription } from '../../features/projects/projectPresentation';
import { bindProjectDescription } from '../../features/projects/projectViewDescription';
import { projectPickItems } from '../../features/projects/workspaceProjectPicker';
import { initializeChoices } from '../../features/projects/projectInitialization';
import { listProjectsResult } from '../../features/projects/projectList';
import {
	at,
	copyFixtures,
	createCandidateFolder,
	detectedProjects,
	FIXTURES,
	resetLayout,
	sameNamedCandidates,
	seedAgyLinks,
	TWO_CONFIGURATIONS,
	type ProjectsFixture,
} from './workspaceProjectsFixture';

suite('проекты: окно выбора и описание видов', () => {
	let tmpDir: string;
	let projectRoot: string;
	let subProjectRoot: string;
	let candidateRoot: string;
	let fixture: ProjectsFixture;

	setup(async () => {
		resetLayout();
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-projects-picker-'));
		projectRoot = normalizeProjectRoot(path.join(tmpDir, 'проект'));
		fs.cpSync(path.join(FIXTURES, 'проект'), projectRoot, { recursive: true });
		subProjectRoot = normalizeProjectRoot(path.join(projectRoot, 'src', 'cfe', 'подпроект'));
		seedAgyLinks(subProjectRoot);
		candidateRoot = createCandidateFolder(tmpDir, 'кандидат');

		fixture = await detectedProjects([projectRoot, candidateRoot, TWO_CONFIGURATIONS]);
	});

	teardown(() => {
		fixture.instance.dispose();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test('окно выбора: проекты по корневым проектам с отметкой текущего, не проекты за разделителем', () => {
		const items = projectPickItems(fixture.source.snapshotNow(), projectRoot);

		assert.deepStrictEqual(
			items.map((item) => [item.label, item.description, (item.iconPath as vscode.ThemeIcon | undefined)?.id, item.kind]),
			[
				['проект', undefined, undefined, vscode.QuickPickItemKind.Separator],
				['проект', 'текущий · Конфигуратор · Основная', 'check', undefined],
				['подпроект', 'src/cfe/подпроект · Конфигуратор · Подпроект', 'file-submodule', undefined],
				['две-конфигурации', undefined, undefined, vscode.QuickPickItemKind.Separator],
				['две-конфигурации', 'Конфигуратор · Первая', 'repo', undefined],
				['Не проекты', undefined, undefined, vscode.QuickPickItemKind.Separator],
				['кандидат', 'dump · Конфигуратор · БезПроекта', 'folder', undefined],
				['поставка', 'вторая конфигурация · Конфигуратор · Вторая', 'warning', undefined],
				['учёт', 'вторая конфигурация · EDT · Учёт', 'warning', undefined],
			]
		);
		assert.deepStrictEqual(items.filter((item) => item.detail !== undefined), []);
	});

	test('окно выбора с одним корневым проектом: без разделителя, пути подпроектов от корневого проекта', async () => {
		const copy = copyFixtures('розница');
		const [retailRoot] = copy.roots;
		const retail = await detectedProjects([retailRoot]);
		try {
			const items = projectPickItems(retail.source.snapshotNow(), normalizeProjectRoot(path.join(retailRoot, 'src', 'cfe', 'метрики')));

			assert.deepStrictEqual(
				items.map((item) => [item.label, item.description, (item.iconPath as vscode.ThemeIcon | undefined)?.id, item.kind]),
				[
					['розница', 'Конфигуратор · Розница', 'repo', undefined],
					['менеджер-пакетов', 'src/cfe/менеджер-пакетов · Конфигуратор · БазаМенеджераПакетов', 'file-submodule', undefined],
					['метрики', 'текущий · src/cfe/метрики · Конфигуратор · БазаМетрик', 'check', undefined],
					['экспорт', 'src/cfe/метрики/src/cfe/экспорт · Конфигуратор · БазаЭкспорта', 'file-submodule', undefined],
				]
			);
		} finally {
			retail.instance.dispose();
			copy.dispose();
		}
	});

	test('описание вида следует за текущим проектом, когда проектов несколько', async () => {
		const view: { description?: string } = {};
		const binding = bindProjectDescription(view, fixture.source);

		assert.strictEqual(view.description, 'проект');
		await fixture.source.selectProject(TWO_CONFIGURATIONS);
		assert.strictEqual(view.description, 'две-конфигурации');
		binding.dispose();
	});

	test('совпадающие имена не проектов различаются в окне выбора, вариантах инициализации и списке', async () => {
		const copy = sameNamedCandidates();
		const local = await detectedProjects(copy.roots);
		try {
			const [first, , x, y] = copy.roots;

			const candidates = projectPickItems(local.source.snapshotNow(), first)
				.filter((item) => item.pick?.kind === 'candidate')
				.map((item) => item.label);
			assert.deepStrictEqual(candidates, [
				'поставка (первая)',
				'учёт (первая)',
				'поставка (вторая)',
				'учёт (вторая)',
				`кандидат (${x})`,
				`кандидат (${y})`,
			]);

			const extraChoices = initializeChoices(local.folders, await local.source.listCandidates())
				.filter((choice) => !copy.roots.includes(choice.dir))
				.map((choice) => choice.label);
			assert.deepStrictEqual(extraChoices, ['поставка (первая)', 'учёт (первая)', 'поставка (вторая)', 'учёт (вторая)']);

			const list = await listProjectsResult(local.source, () => ({}));
			assert.deepStrictEqual(
				list.data.candidates.map((candidate) => candidate.name),
				candidates
			);
		} finally {
			local.instance.dispose();
			copy.dispose();
		}
	});

	test('не проект с конфигурацией глубже корня показывает её каталог', () => {
		const root = normalizeProjectRoot(path.join(path.sep, 'w', 'инструмент'));
		const candidate = (dir: string): ProjectCandidate => ({
			root,
			name: 'инструмент',
			folder: root,
			kind: 'folder',
			configuration: { dir: path.join(root, dir), format: 'designer', name: 'Проверка', isExtension: false },
		});

		assert.strictEqual(candidateDescription(candidate(path.join('test', 'fixtures', 'cf'))), 'test/fixtures/cf · Конфигуратор · Проверка');
		assert.strictEqual(candidateDescription(candidate(path.join('src', 'cf'))), 'Конфигуратор · Проверка');
	});

	test('с одним проектом описание вида пустое', async () => {
		const single = await detectedProjects([TWO_CONFIGURATIONS]);
		const view: { description?: string } = { description: 'было' };

		const binding = bindProjectDescription(view, single.source);

		assert.strictEqual(view.description, undefined);
		binding.dispose();
		single.instance.dispose();
	});
});

suite('проекты 1C:EDT: мультивыбор для сравнения', () => {
	const EDT_WORKSPACE = at('..', 'projectLayout', 'edt-workspace');
	const SSL = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'ssl31'));
	const ACCOUNTING_EDT = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'учёт'));
	const ACCOUNTING_EXT = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'учёт.РасширениеУчёта'));

	setup(() => {
		resetLayout();
	});

	test('мультивыбор 2 и 3 проектов формирует payload 2-way / 3-way для COMPARE_OPEN_COMMAND', async () => {
		const fixture = await detectedProjects([SSL, ACCOUNTING_EDT, ACCOUNTING_EXT]);
		try {
			const projects = fixture.source.snapshotNow().projects;
			const sslProject = projects.find((project) => project.root === SSL);
			const accProject = projects.find((project) => project.root === ACCOUNTING_EDT);
			const extProject = projects.find((project) => project.root === ACCOUNTING_EXT);
			assert.ok(sslProject && accProject && extProject);

			const sslNode: WorkspaceProjectsNode = { kind: 'project', project: sslProject };
			const accNode: WorkspaceProjectsNode = { kind: 'project', project: accProject };
			const extNode: WorkspaceProjectsNode = { kind: 'project', project: extProject };

			const twoTargets = resolveCompareTargetsFromSelection([sslNode, accNode]);
			assert.deepStrictEqual(buildCompareOpenArgs(twoTargets), {
				mode: 'twoWay',
				main: { kind: 'workspaceProject', target: SSL, label: 'БиблиотекаСтандартныхПодсистемДемо' },
				other: { kind: 'workspaceProject', target: ACCOUNTING_EDT, label: 'УчётДемо' },
			});

			const threeTargets = resolveCompareTargetsFromSelection([sslNode, accNode, extNode]);
			assert.deepStrictEqual(buildCompareOpenArgs(threeTargets), {
				mode: 'threeWay',
				main: { kind: 'workspaceProject', target: SSL, label: 'БиблиотекаСтандартныхПодсистемДемо' },
				other: { kind: 'workspaceProject', target: ACCOUNTING_EDT, label: 'УчётДемо' },
				ancestor: { kind: 'workspaceProject', target: ACCOUNTING_EXT, label: 'РасширениеУчёта' },
			});

			assert.strictEqual(buildCompareOpenArgs([]), undefined);
		} finally {
			fixture.instance.dispose();
		}
	});
});
