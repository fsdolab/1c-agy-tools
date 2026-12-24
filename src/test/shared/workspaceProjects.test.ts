import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEFAULT_TESTING } from '../../shared/runtime/conventions';
import {
	invalidateProjectLayout,
	invalidateProjectLayoutsAffectedBy,
	invalidateProjectLayoutsForFile,
	invalidateProjectLayoutsForRemoval,
	resolveProjectLayout,
	setLayoutBoundaries,
	setLayoutExclusions,
	setTestsDirectory,
	type SourceRoot,
} from '../../shared/workspace/layoutScanner';
import { changesConfigurations, type ProjectLayoutChange } from '../../shared/workspace/projectContextAdapter';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import {
	ProjectFileExistsError,
	deepestProject,
	defaultProjectPaths,
	detectWorkspaceProjects,
	nestedWorkspaceFolders,
	normalizeProjectRoot,
	projectTargetDir,
	resolveCurrentRoot,
	sameProjectRoot,
	scanRootsOf,
	type CurrentProjectChange,
	type WorkspaceFolderRef,
	type WorkspaceProject,
} from '../../shared/workspace/projectDiscovery';
import {
	CURRENT_PROJECT_KEY,
	DETECTING_CONTEXT,
	HAS_CANDIDATES_CONTEXT,
	IS_1C_PROJECT_CONTEXT,
	MULTIPLE_PROJECTS_CONTEXT,
	PROJECT_KIND_CONTEXT,
	WorkspaceProjects,
	projectDisplayName,
	projectOverride,
	runWithProject,
	workspaceFolderOf,
} from '../../shared/workspace/activeProjectState';

const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/workspaceProjects');
const at = (...parts: string[]) => normalizeProjectRoot(path.join(FIXTURES, ...parts));

const EMPTY = at('пустая');
const TWO_CONFIGURATIONS = at('две-конфигурации');
const DELIVERY = at('две-конфигурации', 'поставка');
const NESTED_PARENT = at('вложенная-папка');
const NESTED_FOLDER = at('вложенная-папка', 'app');

const folder = (root: string): WorkspaceFolderRef => ({ name: path.basename(root), root });

/** На Windows то же написание другим регистром; на остальных системах путь как есть. */
const otherCase = (root: string) => (process.platform === 'win32' ? root.toUpperCase() : root);

/** workspaceState в памяти. */
function memoryMemento(): vscode.Memento {
	const values = new Map<string, unknown>();
	return {
		keys: () => [...values.keys()],
		get: (key: string, defaultValue?: unknown) => (values.has(key) ? values.get(key) : defaultValue),
		update: async (key: string, value: unknown) => {
			values.set(key, value);
		},
	} as vscode.Memento;
}

function seedAgyLinks(dir: string): string {
	const file = path.join(dir, AGT_INFOBASE_LINKS_REL_PATH);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ version: 1, links: [] }, null, 2), 'utf8');
	return file;
}

/** Копия каталога фикстуры во временном каталоге. */
function copyFixture(name: string): { root: string; dispose: () => void } {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-projects-'));
	const root = normalizeProjectRoot(path.join(base, name));
	fs.cpSync(path.join(FIXTURES, name), root, { recursive: true });
	if (name === 'проект') {
		seedAgyLinks(path.join(root, 'src', 'cfe', 'подпроект'));
	} else if (name === 'розница') {
		seedAgyLinks(path.join(root, 'src', 'cfe', 'менеджер-пакетов'));
		seedAgyLinks(path.join(root, 'src', 'cfe', 'метрики'));
		seedAgyLinks(path.join(root, 'src', 'cfe', 'метрики', 'src', 'cfe', 'экспорт'));
	}
	return { root, dispose: () => fs.rmSync(base, { recursive: true, force: true }) };
}

/** Неинициализированный кандидат: конфигурация лежит глубже `src/cf`. */
function createCandidateDir(parent: string, name = 'кандидат'): string {
	const root = normalizeProjectRoot(path.join(parent, name));
	fs.cpSync(path.join(FIXTURES, 'без-packagedef', 'src', 'cf'), path.join(root, 'dump'), { recursive: true });
	return root;
}

/** Ждёт первого события. */
function nextEvent<T>(event: vscode.Event<T>, read: (value: T) => unknown): Promise<unknown> {
	return new Promise((resolve) => {
		const subscription = event((value) => {
			subscription.dispose();
			resolve(read(value));
		});
	});
}

suite('проекты рабочей области: обнаружение', () => {
	let tmpDir: string;
	let PROJECT: string;
	let SUB_PROJECT: string;
	let NOT_PROJECT: string;
	let FOLDERS: WorkspaceFolderRef[];

	setup(() => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		invalidateProjectLayout();
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-detect-'));
		PROJECT = normalizeProjectRoot(path.join(tmpDir, 'проект'));
		fs.cpSync(path.join(FIXTURES, 'проект'), PROJECT, { recursive: true });
		SUB_PROJECT = normalizeProjectRoot(path.join(PROJECT, 'src', 'cfe', 'подпроект'));
		seedAgyLinks(SUB_PROJECT);
		NOT_PROJECT = createCandidateDir(tmpDir, 'кандидат');
		FOLDERS = [folder(PROJECT), folder(NOT_PROJECT), folder(EMPTY), folder(TWO_CONFIGURATIONS)];
	});

	teardown(() => {
		setLayoutBoundaries(() => []);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test('проекты по порядку, подпроект с маркером AGY вслед за родителем', async () => {
		const { projects, complete } = await detectWorkspaceProjects(FOLDERS);

		assert.strictEqual(complete, true);
		assert.deepStrictEqual(
			projects.map((project) => [project.root, project.name, project.folder, project.parent, project.subProject, project.configuration?.name]),
			[
				[PROJECT, 'проект', PROJECT, undefined, false, 'Основная'],
				[SUB_PROJECT, 'подпроект', PROJECT, PROJECT, true, 'Подпроект'],
				[TWO_CONFIGURATIONS, 'две-конфигурации', TWO_CONFIGURATIONS, undefined, false, 'Первая'],
			]
		);
	});

	test('конфигурация подпроекта проекту не принадлежит, расширения подпроекта принадлежат', async () => {
		const parent = await resolveProjectLayout(PROJECT);
		const child = await resolveProjectLayout(SUB_PROJECT);

		assert.deepStrictEqual(parent.subProjects.map(normalizeProjectRoot), [SUB_PROJECT]);
		assert.strictEqual(parent.configuration?.name, 'Основная');
		assert.deepStrictEqual(parent.extensions.map((root) => root.name), ['РасширениеПодпроекта']);
		assert.deepStrictEqual(parent.others, []);
		assert.strictEqual(child.configuration?.name, 'Подпроект');
		assert.deepStrictEqual(child.extensions.map((root) => root.name), ['РасширениеПодпроекта']);
		assert.deepStrictEqual(child.subProjects, []);
	});

	test('не проекты: папка с исходным кодом глубже корня и вторые конфигурации проекта', async () => {
		const { candidates } = await detectWorkspaceProjects(FOLDERS);

		assert.deepStrictEqual(
			candidates.map((candidate) => [candidate.kind, candidate.root, candidate.parent, candidate.configuration.name]),
			[
				['folder', NOT_PROJECT, undefined, 'БезПроекта'],
				['extraConfiguration', DELIVERY, TWO_CONFIGURATIONS, 'Вторая'],
				['extraConfiguration', at('две-конфигурации', 'учёт'), TWO_CONFIGURATIONS, 'Учёт'],
			]
		);
	});

	test('папка без исходного кода не проект и не кандидат', async () => {
		const found = await detectWorkspaceProjects([folder(EMPTY)]);

		assert.deepStrictEqual(found.projects, []);
		assert.deepStrictEqual(found.candidates, []);
	});

	test('вид проекта: AGY (onec), проект и подпроект в формате конфигуратора', async () => {
		const agyOnly = normalizeProjectRoot(path.join(tmpDir, 'agy-only'));
		seedAgyLinks(agyOnly);
		const { projects } = await detectWorkspaceProjects([folder(agyOnly), folder(PROJECT)]);

		assert.deepStrictEqual(
			projects.map((project) => [project.root, project.kind]),
			[
				[agyOnly, 'onec'],
				[PROJECT, 'designer'],
				[SUB_PROJECT, 'designer'],
			]
		);
	});

	test('подпроект, открытый отдельной папкой, стоит корневым проектом один раз', async () => {
		const { projects } = await detectWorkspaceProjects([folder(PROJECT), folder(SUB_PROJECT)]);

		assert.deepStrictEqual(
			projects.map((project) => [project.root, project.subProject]),
			[[PROJECT, false], [SUB_PROJECT, false]]
		);
	});

	test('папка-контейнер с проектами внутри: проекты верхнего уровня и подпроект', async () => {
		const copy = copyFixture('монорепозиторий');
		try {
			const library = normalizeProjectRoot(path.join(copy.root, 'библиотека'));
			const application = normalizeProjectRoot(path.join(copy.root, 'приложение'));
			const mod = normalizeProjectRoot(path.join(application, 'src', 'cfe', 'модуль'));
			seedAgyLinks(mod);

			const { projects, candidates } = await detectWorkspaceProjects([folder(copy.root)]);

			assert.deepStrictEqual(
				projects.map((project) => [project.root, project.name, project.folder, project.parent, project.subProject, project.configuration?.name]),
				[
					[library, 'библиотека', copy.root, undefined, false, 'Библиотека'],
					[application, 'приложение', copy.root, undefined, false, 'Приложение'],
					[mod, 'модуль', copy.root, application, true, 'Модуль'],
				]
			);
			assert.deepStrictEqual(candidates, []);
		} finally {
			copy.dispose();
		}
	});

	test('папка-контейнер со своей конфигурацией глубже корня вне проектов остаётся кандидатом', async () => {
		const container = normalizeProjectRoot(path.join(tmpDir, 'монорепозиторий-с-конфигурацией'));
		fs.cpSync(path.join(FIXTURES, 'монорепозиторий-с-конфигурацией', 'src', 'cf'), path.join(container, 'dump'), { recursive: true });
		const service = normalizeProjectRoot(path.join(container, 'сервис'));
		fs.cpSync(path.join(FIXTURES, 'монорепозиторий-с-конфигурацией', 'сервис'), service, { recursive: true });

		const { projects, candidates } = await detectWorkspaceProjects([folder(container)]);

		assert.deepStrictEqual(projects.map((project) => [project.root, project.subProject]), [[service, false]]);
		assert.deepStrictEqual(
			candidates.map((candidate) => [candidate.kind, candidate.root, candidate.configuration.name]),
			[['folder', container, 'Общая']]
		);
	});

	test('подпроекты с маркером AGY и своей конфигурацией вложены, репозиторий расширения часть проекта', async () => {
		const copy = copyFixture('розница');
		try {
			const packageManager = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'менеджер-пакетов'));
			const metrics = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'метрики'));
			const exp = normalizeProjectRoot(path.join(metrics, 'src', 'cfe', 'экспорт'));

			const { projects, candidates } = await detectWorkspaceProjects([folder(copy.root)]);

			assert.deepStrictEqual(
				projects.map((project) => [project.root, project.parent, project.subProject, project.configuration?.name]),
				[
					[copy.root, undefined, false, 'Розница'],
					[packageManager, copy.root, true, 'БазаМенеджераПакетов'],
					[metrics, copy.root, true, 'БазаМетрик'],
					[exp, metrics, true, 'БазаЭкспорта'],
				]
			);
			assert.deepStrictEqual(candidates, []);
		} finally {
			copy.dispose();
		}
	});

	test('подпроект без выгрузки конфигурации остаётся подпроектом и текущим', async () => {
		const copy = copyFixture('розница');
		const packageManager = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'менеджер-пакетов'));
		const metrics = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'метрики'));
		const local = new WorkspaceProjects({ folders: () => [folder(copy.root)] });
		try {
			await local.refresh();
			assert.strictEqual(await local.selectProject(packageManager), true);
			const configuration = path.join(packageManager, 'src', 'cf');
			fs.rmSync(configuration, { recursive: true });

			assert.strictEqual(local.pathsRemoved([configuration]), true);
			const projects = await local.listProjects();

			assert.deepStrictEqual(
				projects.map((project) => [project.root, project.parent, project.subProject, project.configuration?.name]),
				[
					[copy.root, undefined, false, 'Розница'],
					[packageManager, copy.root, true, undefined],
					[metrics, copy.root, true, 'БазаМетрик'],
					[normalizeProjectRoot(path.join(metrics, 'src', 'cfe', 'экспорт')), metrics, true, 'БазаЭкспорта'],
				]
			);
			assert.strictEqual(local.currentRoot(), packageManager);
			const retail = await resolveProjectLayout(copy.root);
			assert.deepStrictEqual(retail.extensions.map((root) => root.name), ['Адаптер', 'Доработки', 'МенеджерПакетов', 'КлиентМетрик', 'ЭкспортМетрик']);
			assert.deepStrictEqual(retail.testExtensions, []);

			fs.cpSync(path.join(FIXTURES, 'розница', 'src', 'cfe', 'менеджер-пакетов', 'src', 'cf'), configuration, { recursive: true });
			assert.strictEqual(invalidateProjectLayoutsForFile(path.join(configuration, 'Configuration.xml')), true);
			await local.refresh();
			assert.strictEqual(local.projectByRoot(packageManager)?.configuration?.name, 'БазаМенеджераПакетов');
			assert.deepStrictEqual((await resolveProjectLayout(copy.root)).others, []);
		} finally {
			local.dispose();
			copy.dispose();
		}
	});

	test('удаление и появление .agt/infobase-links.json решают о каталоге заново', async () => {
		const copy = copyFixture('розница');
		const packageManager = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'менеджер-пакетов'));
		const metrics = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'метрики'));
		const exported = normalizeProjectRoot(path.join(metrics, 'src', 'cfe', 'экспорт'));
		const file = path.join(packageManager, AGT_INFOBASE_LINKS_REL_PATH);
		const local = new WorkspaceProjects({ folders: () => [folder(copy.root)] });
		try {
			await local.refresh();
			const configuration = path.join(packageManager, 'src', 'cf');
			fs.rmSync(configuration, { recursive: true });
			assert.strictEqual(local.pathsRemoved([configuration]), true);
			assert.strictEqual((await local.listProjects()).some((project) => project.root === packageManager), true);

			fs.rmSync(file);
			assert.strictEqual(local.projectFileChanged(file, false), true);
			assert.deepStrictEqual((await local.listProjects()).map((project) => project.root), [copy.root, metrics, exported]);
			assert.deepStrictEqual((await resolveProjectLayout(copy.root)).testExtensions.map((root) => root.name), ['ТестыМенеджераПакетов']);

			seedAgyLinks(packageManager);
			assert.strictEqual(local.projectFileChanged(file, true), true);
			assert.deepStrictEqual((await local.listProjects()).map((project) => project.root), [copy.root, packageManager, metrics, exported]);
		} finally {
			local.dispose();
			copy.dispose();
		}
	});

	test('внешняя обработка и безмаркерный каталог принадлежат проекту', async () => {
		const tools = at('инструменты');
		const print = at('инструменты', 'src', 'epf', 'печать');
		const local = new WorkspaceProjects({ folders: () => [folder(tools)] });
		try {
			assert.deepStrictEqual(
				(await local.listProjects()).map((project) => [project.root, project.subProject, project.configuration?.name]),
				[[tools, false, 'Инструменты']]
			);
			assert.deepStrictEqual(await local.listCandidates(), []);
			const layout = await resolveProjectLayout(tools);
			assert.deepStrictEqual(layout.processors.map((root) => [root.file, normalizeProjectRoot(root.dir)]), [['Печать', print]]);
			assert.deepStrictEqual(layout.subProjects, []);
			assert.strictEqual(local.projectOf(path.join(print, 'Печать.xml')), tools);
		} finally {
			local.dispose();
		}
	});

	test('расширения подпроектов входят в проект без тестовых, у подпроекта своя раскладка', async () => {
		const copy = copyFixture('розница');
		try {
			const retailDir = copy.root;
			const packageManagerDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'менеджер-пакетов'));
			const metricsDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'метрики'));
			const exportDir = normalizeProjectRoot(path.join(metricsDir, 'src', 'cfe', 'экспорт'));

			const retail = await resolveProjectLayout(retailDir);
			const packageManager = await resolveProjectLayout(packageManagerDir);
			const metrics = await resolveProjectLayout(metricsDir);

			assert.deepStrictEqual(retail.subProjects.map(normalizeProjectRoot), [packageManagerDir, metricsDir]);
			assert.deepStrictEqual(
				retail.extensions.map((root) => [root.name, normalizeProjectRoot(root.dir)]),
				[
					['Адаптер', normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'адаптер'))],
					['Доработки', normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'доработки'))],
					['МенеджерПакетов', path.join(packageManagerDir, 'src', 'cfe', 'МенеджерПакетов')],
					['КлиентМетрик', path.join(metricsDir, 'src', 'cfe', 'КлиентМетрик')],
					['ЭкспортМетрик', path.join(exportDir, 'src', 'cfe', 'ЭкспортМетрик')],
				]
			);
			assert.deepStrictEqual(retail.testExtensions, []);
			assert.deepStrictEqual(retail.others, []);
			assert.strictEqual(packageManager.configuration?.name, 'БазаМенеджераПакетов');
			assert.deepStrictEqual(packageManager.extensions.map((root) => root.name), ['МенеджерПакетов']);
			assert.deepStrictEqual(packageManager.testExtensions.map((root) => root.name), ['ТестыМенеджераПакетов']);
			assert.deepStrictEqual(metrics.extensions.map((root) => root.name), ['КлиентМетрик', 'ЭкспортМетрик']);
			assert.deepStrictEqual(metrics.subProjects.map(normalizeProjectRoot), [exportDir]);
		} finally {
			copy.dispose();
		}
	});

	test('каталоги поиска: репозиторий расширения у проекта, подпроекты отдельно', async () => {
		const copy = copyFixture('розница');
		try {
			const retailDir = copy.root;
			const packageManagerDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'менеджер-пакетов'));
			const metricsDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'метрики'));
			const exportDir = normalizeProjectRoot(path.join(metricsDir, 'src', 'cfe', 'экспорт'));

			const snapshot = await detectWorkspaceProjects([folder(retailDir)]);

			assert.deepStrictEqual(scanRootsOf(snapshot, [folder(retailDir)]), [
				{ root: retailDir, excludeDirs: [packageManagerDir, metricsDir] },
				{ root: packageManagerDir, excludeDirs: [] },
				{ root: metricsDir, excludeDirs: [exportDir] },
				{ root: exportDir, excludeDirs: [] },
			]);
		} finally {
			copy.dispose();
		}
	});

	test('вложенная папка рабочей области: не кандидат дважды', async () => {
		const folders = [folder(TWO_CONFIGURATIONS), folder(DELIVERY)];

		const { candidates } = await detectWorkspaceProjects(folders);

		assert.deepStrictEqual(
			candidates.map((candidate) => [candidate.kind, candidate.root]),
			[['folder', DELIVERY], ['extraConfiguration', at('две-конфигурации', 'учёт')]]
		);
	});

	test('вложенная папка рабочей области не конфигурация проекта и не вторая конфигурация', async () => {
		const folders = [folder(NESTED_PARENT), folder(NESTED_FOLDER)];
		setLayoutBoundaries((root) => nestedWorkspaceFolders(folders, root));

		const { projects, candidates } = await detectWorkspaceProjects(folders);

		assert.deepStrictEqual(projects.map((project) => [project.root, project.configuration?.name]), [[NESTED_PARENT, 'Своя']]);
		assert.deepStrictEqual(
			candidates.map((candidate) => [candidate.kind, candidate.root, candidate.configuration.name]),
			[['folder', NESTED_FOLDER, 'Вложенная']]
		);
	});

	test('маркер проекта ставится над src/cf выгрузки конфигуратора, иначе в каталог конфигурации', () => {
		const root = (dir: string, format: SourceRoot['format']): SourceRoot => ({ dir, format, name: '', isExtension: false });

		assert.strictEqual(projectTargetDir(root(path.join('/w', 'p', 'src', 'cf'), 'designer')), path.resolve('/w/p'));
		assert.strictEqual(projectTargetDir(root(path.join('/w', 'p', 'cf'), 'designer')), path.resolve('/w/p/cf'));
		assert.strictEqual(projectTargetDir(root(path.join('/w', 'учёт'), 'edt')), path.resolve('/w/учёт'));
	});

	test('маркер второй конфигурации не выше и не в корне родительского проекта', () => {
		const second: SourceRoot = { dir: path.resolve('/w/x/src/cf'), format: 'designer', name: '', isExtension: false };

		assert.strictEqual(projectTargetDir(second, path.resolve('/w/x/src')), path.resolve('/w/x/src/cf'));
		assert.strictEqual(projectTargetDir(second, path.resolve('/w/x')), path.resolve('/w/x/src/cf'));
		assert.strictEqual(projectTargetDir(second, path.resolve('/w')), path.resolve('/w/x'));
	});

	test('путь принадлежит самому глубокому проекту', async () => {
		const { projects } = await detectWorkspaceProjects(FOLDERS);

		assert.strictEqual(deepestProject(projects, path.join(SUB_PROJECT, 'src', 'cf', 'Configuration.xml'))?.root, SUB_PROJECT);
		assert.strictEqual(deepestProject(projects, path.join(PROJECT, 'src', 'cf'))?.root, PROJECT);
		assert.strictEqual(deepestProject(projects, NOT_PROJECT), undefined);
	});

	test('удаление каталога забывает раскладки, которые его видели', async () => {
		await resolveProjectLayout(PROJECT);
		await resolveProjectLayout(SUB_PROJECT);

		assert.strictEqual(invalidateProjectLayoutsAffectedBy(path.join(PROJECT, 'src', 'cf', 'Catalogs')), false);
		assert.strictEqual(invalidateProjectLayoutsAffectedBy(path.join(PROJECT, 'node_modules')), false);
		assert.strictEqual(invalidateProjectLayoutsAffectedBy(path.join(PROJECT, 'src', 'cfe')), true);
		assert.strictEqual(invalidateProjectLayoutsAffectedBy(path.join(PROJECT, 'src', 'cfe')), false);
	});

	test('файл в пропускаемом каталоге раскладку не сбрасывает', async () => {
		const layout = await resolveProjectLayout(PROJECT);

		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(PROJECT, 'node_modules', 'pkg', 'src', 'cf', 'Configuration.xml')), false);
		assert.strictEqual(await resolveProjectLayout(PROJECT), layout);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(PROJECT, 'src', 'cf', 'Configuration.xml')), true);
		assert.notStrictEqual(await resolveProjectLayout(PROJECT), layout);
	});

	test('состав проектов ищется заново только по файлам конфигураций', () => {
		assert.strictEqual(changesConfigurations(path.join(PROJECT, 'src', 'cf', 'Configuration.xml')), true);
		assert.strictEqual(changesConfigurations(path.join(TWO_CONFIGURATIONS, 'учёт', 'src', 'Configuration', 'Configuration.mdo')), true);
		assert.strictEqual(changesConfigurations(path.join(TWO_CONFIGURATIONS, 'учёт', '.project')), true);
		assert.strictEqual(changesConfigurations(path.join(PROJECT, 'src', 'cf', 'Catalogs', 'Товары.xml')), false);
	});

	test('на Windows корень с другим регистром тот же', async () => {
		assert.strictEqual(sameProjectRoot(otherCase(PROJECT), PROJECT), true);
		assert.strictEqual(await resolveProjectLayout(otherCase(PROJECT)), await resolveProjectLayout(PROJECT));
	});
});

suite('проекты рабочей области: имена и каталоги поиска', () => {
	const r = (dir: string) => normalizeProjectRoot(dir);
	const project = (root: string, name: string, folderRoot: string, parent?: string): WorkspaceProject => ({
		root: r(root),
		name,
		folder: r(folderRoot),
		parent: parent === undefined ? undefined : r(parent),
		subProject: parent !== undefined,
	});

	test('одинаковые имена различаются родителем, затем путём', () => {
		const a = project('/w/a', 'a', '/w/a');
		const appOfA = project('/w/a/src/app', 'app', '/w/a', '/w/a');
		const b = project('/w/b', 'b', '/w/b');
		const appOfB = project('/w/b/app', 'app', '/w/b', '/w/b');
		const all = [a, appOfA, b, appOfB];

		assert.strictEqual(projectDisplayName(a, all), 'a');
		assert.strictEqual(projectDisplayName(appOfA, all), 'app (a)');
		assert.strictEqual(projectDisplayName(appOfB, all), 'app (b)');

		const first = project('/w/one/app', 'app', '/w/one');
		const second = project('/w/two/app', 'app', '/w/two');
		assert.strictEqual(projectDisplayName(first, [first, second]), 'app (one/app)');
		assert.strictEqual(projectDisplayName(second, [first, second]), 'app (two/app)');
	});

	test('каталоги поиска: проект без подпроектов и вложенных папок', async () => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		invalidateProjectLayout();
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-scan-roots-'));
		try {
			const proj = normalizeProjectRoot(path.join(tmp, 'проект'));
			fs.cpSync(path.join(FIXTURES, 'проект'), proj, { recursive: true });
			const sub = normalizeProjectRoot(path.join(proj, 'src', 'cfe', 'подпроект'));
			seedAgyLinks(sub);
			const notProj = createCandidateDir(tmp, 'кандидат');
			const folders = [folder(proj), folder(notProj), folder(EMPTY), folder(TWO_CONFIGURATIONS)];
			const snapshot = await detectWorkspaceProjects(folders);

			assert.deepStrictEqual(scanRootsOf(snapshot, [...folders, folder(DELIVERY)]), [
				{ root: proj, excludeDirs: [sub] },
				{ root: sub, excludeDirs: [] },
				{ root: TWO_CONFIGURATIONS, excludeDirs: [DELIVERY] },
			]);
			assert.deepStrictEqual(scanRootsOf({ projects: [], candidates: [], complete: true }, [folder(notProj)], notProj), [
				{ root: notProj, excludeDirs: [] },
			]);
			assert.deepStrictEqual(scanRootsOf({ projects: [], candidates: [], complete: true }, folders), []);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('папка рабочей области корня: самая глубокая из содержащих', () => {
		const workspaceFolder = (root: string, index: number): vscode.WorkspaceFolder => ({
			uri: vscode.Uri.file(root),
			name: path.basename(root),
			index,
		});
		const outer = workspaceFolder(FIXTURES, 0);
		const inner = workspaceFolder(at('проект'), 1);
		const folders = [outer, inner, { ...workspaceFolder(TWO_CONFIGURATIONS, 2), uri: vscode.Uri.parse('untitled:две') }];

		assert.strictEqual(workspaceFolderOf(at('проект', 'src', 'cfe', 'подпроект'), folders), inner);
		assert.strictEqual(workspaceFolderOf(otherCase(at('проект', 'src', 'cfe', 'подпроект')), folders), inner);
		assert.strictEqual(workspaceFolderOf(TWO_CONFIGURATIONS, folders), outer);
		assert.strictEqual(workspaceFolderOf(path.parse(FIXTURES).root, folders), undefined);
	});
});

suite('текущий проект: порядок выбора', () => {
	const r = (dir: string) => normalizeProjectRoot(dir);
	const folders: WorkspaceFolderRef[] = [
		{ name: 'a', root: r('/w/a') },
		{ name: 'b', root: r('/w/b') },
	];
	const projects: WorkspaceProject[] = [
		{ root: r('/w/a'), name: 'a', folder: r('/w/a'), subProject: false },
		{ root: r('/w/a/sub'), name: 'sub', folder: r('/w/a'), parent: r('/w/a'), subProject: true },
		{ root: r('/w/b'), name: 'b', folder: r('/w/b'), subProject: false },
	];
	const isProject = (root: string) => projects.some((project) => sameProjectRoot(project.root, root));
	const base = { folders, projects, isProject };

	test('корень вызова важнее выбора', () => {
		assert.strictEqual(resolveCurrentRoot({ ...base, override: r('/w/b'), persisted: r('/w/a') }), r('/w/b'));
	});

	test('сохранённый выбор действует, пока такой проект есть', () => {
		assert.strictEqual(resolveCurrentRoot({ ...base, persisted: r('/w/a/sub'), defaultSetting: 'b' }), r('/w/a/sub'));
		assert.strictEqual(resolveCurrentRoot({ ...base, persisted: r('/w/нет'), defaultSetting: 'b' }), r('/w/b'));
	});

	test('настройка: абсолютный путь, путь от первой папки, имя папки', () => {
		assert.strictEqual(resolveCurrentRoot({ ...base, defaultSetting: r('/w/b') }), r('/w/b'));
		assert.strictEqual(resolveCurrentRoot({ ...base, defaultSetting: 'sub' }), r('/w/a/sub'));
		assert.strictEqual(resolveCurrentRoot({ ...base, defaultSetting: 'b' }), r('/w/b'));
		assert.strictEqual(resolveCurrentRoot({ ...base, defaultSetting: 'нет' }), r('/w/a'));
		assert.deepStrictEqual(defaultProjectPaths('  ', folders), []);
	});

	test('без выбора и настройки первый корневой проект', () => {
		assert.strictEqual(resolveCurrentRoot({ ...base, projects: [projects[1], projects[2], projects[0]] }), r('/w/b'));
	});

	test('проект в корне папки важнее проекта, найденного в папке-контейнере', () => {
		const nested: WorkspaceProject = { root: r('/w/c/fixtures/x'), name: 'x', folder: r('/w/c'), subProject: false };

		assert.strictEqual(resolveCurrentRoot({ ...base, projects: [nested, ...projects] }), r('/w/a'));
		assert.strictEqual(resolveCurrentRoot({ ...base, projects: [nested] }), r('/w/c/fixtures/x'));
	});

	test('без проектов единственная папка, иначе корня нет', () => {
		const none = { projects: [], isProject: () => false };

		assert.strictEqual(resolveCurrentRoot({ ...none, folders: [folders[0]] }), r('/w/a'));
		assert.strictEqual(resolveCurrentRoot({ ...none, folders }), undefined);
	});
});

suite('текущий проект: выбор и события', () => {
	let tmpDir: string;
	let PROJECT: string;
	let SUB_PROJECT: string;
	let NOT_PROJECT: string;
	let FOLDERS: WorkspaceFolderRef[];
	let memento: vscode.Memento;
	let contexts: Map<string, boolean | string>;
	let service: WorkspaceProjects;
	const disposables: vscode.Disposable[] = [];

	const track = <T extends vscode.Disposable>(item: T): T => {
		disposables.push(item);
		return item;
	};

	setup(() => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		invalidateProjectLayout();
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-select-'));
		PROJECT = normalizeProjectRoot(path.join(tmpDir, 'проект'));
		fs.cpSync(path.join(FIXTURES, 'проект'), PROJECT, { recursive: true });
		SUB_PROJECT = normalizeProjectRoot(path.join(PROJECT, 'src', 'cfe', 'подпроект'));
		seedAgyLinks(SUB_PROJECT);
		NOT_PROJECT = createCandidateDir(tmpDir, 'кандидат');
		FOLDERS = [folder(PROJECT), folder(NOT_PROJECT), folder(EMPTY), folder(TWO_CONFIGURATIONS)];
		memento = memoryMemento();
		contexts = new Map();
		service = track(
			new WorkspaceProjects({
				folders: () => FOLDERS,
				memento,
				setContext: (key, value) => contexts.set(key, value),
			})
		);
	});

	teardown(() => {
		for (const item of disposables.splice(0)) {
			item.dispose();
		}
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test('без выбора текущий первый проект', async () => {
		assert.strictEqual(service.currentRoot(), PROJECT);
		await service.refresh();
		assert.strictEqual(service.currentRoot(), PROJECT);
		assert.strictEqual(service.currentProject()?.configuration?.name, 'Основная');
	});

	test('выбор сохраняется, событие одно, выбор того же корня молчит', async () => {
		const changes: CurrentProjectChange[] = [];
		service.onDidChangeCurrentProject((change) => changes.push(change));

		assert.strictEqual(await service.selectProject(SUB_PROJECT), true);
		assert.strictEqual(await service.selectProject(SUB_PROJECT), true);

		assert.strictEqual(memento.get(CURRENT_PROJECT_KEY), SUB_PROJECT);
		assert.strictEqual(service.currentRoot(), SUB_PROJECT);
		assert.deepStrictEqual(changes, [{ previous: PROJECT, current: SUB_PROJECT }]);
	});

	test('не проект выбрать нельзя', async () => {
		assert.strictEqual(await service.selectProject(NOT_PROJECT), false);
		assert.strictEqual(memento.get(CURRENT_PROJECT_KEY), undefined);
		assert.strictEqual(service.currentRoot(), PROJECT);
		assert.strictEqual(service.projectByRoot(NOT_PROJECT), undefined);
	});

	test('сохранённый выбор без проекта не действует и не стирается', async () => {
		const missing = at('удалённый');
		await memento.update(CURRENT_PROJECT_KEY, missing);
		const restored = track(new WorkspaceProjects({ folders: () => FOLDERS, memento }));

		await restored.refresh();
		assert.strictEqual(restored.currentRoot(), PROJECT);
		assert.strictEqual(memento.get(CURRENT_PROJECT_KEY), missing);
	});

	test('сохранённый подпроект действует и до конца обхода', async () => {
		await memento.update(CURRENT_PROJECT_KEY, SUB_PROJECT);
		const restored = track(new WorkspaceProjects({ folders: () => FOLDERS, memento }));

		assert.strictEqual(restored.snapshotNow().complete, false);
		assert.strictEqual(restored.currentRoot(), SUB_PROJECT);
	});

	test('до конца обхода каталог в node_modules не текущий, после обхода смены нет', async () => {
		const ignoredPkg = normalizeProjectRoot(path.join(PROJECT, 'node_modules', 'пакет'));
		seedAgyLinks(ignoredPkg);
		await memento.update(CURRENT_PROJECT_KEY, ignoredPkg);
		const restored = track(new WorkspaceProjects({ folders: () => FOLDERS, memento }));
		const configured = track(new WorkspaceProjects({ folders: () => FOLDERS, defaultSetting: () => 'node_modules/пакет' }));
		const changes: CurrentProjectChange[] = [];
		restored.onDidChangeCurrentProject((change) => changes.push(change));
		configured.onDidChangeCurrentProject((change) => changes.push(change));

		assert.strictEqual(restored.currentRoot(), PROJECT);
		assert.strictEqual(configured.currentRoot(), PROJECT);
		await restored.refresh();
		await configured.refresh();
		assert.deepStrictEqual(changes, []);
	});

	test('до конца обхода сохранённый проект внутри папки-контейнера действует', async () => {
		const copy = copyFixture('монорепозиторий');
		try {
			const mod = normalizeProjectRoot(path.join(copy.root, 'приложение', 'src', 'cfe', 'модуль'));
			seedAgyLinks(mod);
			await memento.update(CURRENT_PROJECT_KEY, mod);
			const restored = track(new WorkspaceProjects({ folders: () => [folder(copy.root)], memento }));
			const changes: CurrentProjectChange[] = [];
			restored.onDidChangeCurrentProject((change) => changes.push(change));

			assert.strictEqual(restored.currentRoot(), mod);
			await restored.refresh();
			assert.strictEqual(restored.currentRoot(), mod);
			assert.deepStrictEqual(changes, []);
		} finally {
			copy.dispose();
		}
	});

	test('настройка по умолчанию задаёт проект без выбора', () => {
		const configured = track(new WorkspaceProjects({ folders: () => FOLDERS, defaultSetting: () => 'две-конфигурации' }));

		assert.strictEqual(configured.currentRoot(), TWO_CONFIGURATIONS);
	});

	test('корень вызова перекрывает выбор только внутри вызова', async () => {
		await service.selectProject(SUB_PROJECT);

		const inside = await runWithProject(TWO_CONFIGURATIONS, async () => {
			await new Promise((resolve) => setImmediate(resolve));
			return service.currentRoot();
		});

		assert.strictEqual(inside, TWO_CONFIGURATIONS);
		assert.strictEqual(service.currentRoot(), SUB_PROJECT);
		assert.strictEqual(runWithProject(undefined, () => service.currentRoot()), SUB_PROJECT);
	});

	test('слушатели событий не видят корень вызова, из которого пришла смена', async () => {
		const seen: Array<string | undefined> = [];
		service.onDidChangeProjects(() => seen.push(`projects:${service.currentRoot()}:${projectOverride()}`));
		service.onDidChangeCurrentProject(() => seen.push(`current:${service.currentRoot()}:${projectOverride()}`));

		await runWithProject(NOT_PROJECT, () => service.refresh());
		await runWithProject(TWO_CONFIGURATIONS, () => service.selectProject(SUB_PROJECT));

		assert.deepStrictEqual(seen, [`projects:${PROJECT}:undefined`, `current:${SUB_PROJECT}:undefined`]);
	});

	test('отложенное обнаружение не наследует корень вызова', async () => {
		const seen = nextEvent(service.onDidChangeProjects, () => [service.currentRoot(), projectOverride()]);

		runWithProject(NOT_PROJECT, () => service.scheduleRefresh());

		assert.deepStrictEqual(await seen, [PROJECT, undefined]);
	});

	test('проект файла: самый глубокий из найденных', async () => {
		await service.refresh();

		assert.strictEqual(service.projectOf(vscode.Uri.file(path.join(SUB_PROJECT, 'src', 'cf', 'Configuration.xml'))), SUB_PROJECT);
		assert.strictEqual(service.projectOf(path.join(PROJECT, 'src', 'cf')), PROJECT);
		assert.strictEqual(service.projectOf(NOT_PROJECT), undefined);
		assert.strictEqual(service.projectOf(vscode.Uri.parse('untitled:Без имени')), undefined);
	});

	test('на Windows корень с другим регистром: тот же проект в написании списка', async () => {
		await service.refresh();

		assert.strictEqual(service.projectOf(otherCase(path.join(SUB_PROJECT, 'src'))), SUB_PROJECT);
		assert.strictEqual(service.projectByRoot(otherCase(SUB_PROJECT))?.root, SUB_PROJECT);
		assert.strictEqual(runWithProject(otherCase(TWO_CONFIGURATIONS), () => service.currentRoot()), TWO_CONFIGURATIONS);
		assert.strictEqual(await service.selectProject(otherCase(SUB_PROJECT)), true);
		assert.strictEqual(memento.get(CURRENT_PROJECT_KEY), SUB_PROJECT);
		assert.strictEqual(service.currentRoot(), SUB_PROJECT);
	});

	test('обход обновляет ключи контекста и шлёт событие списка только при изменениях', async () => {
		let fired = 0;
		service.onDidChangeProjects(() => fired++);
		service.attach({});

		assert.strictEqual(contexts.get(DETECTING_CONTEXT), true);
		await service.refresh();
		await service.refresh();

		assert.strictEqual(fired, 1);
		assert.strictEqual(contexts.get(IS_1C_PROJECT_CONTEXT), true);
		assert.strictEqual(contexts.get(MULTIPLE_PROJECTS_CONTEXT), true);
		assert.strictEqual(contexts.get(HAS_CANDIDATES_CONTEXT), true);
		assert.strictEqual(contexts.get(DETECTING_CONTEXT), false);
		assert.strictEqual(contexts.get(PROJECT_KIND_CONTEXT), 'designer');
	});

	test('проект AGY без конфигурации: вид onec в ключе контекста', async () => {
		const agy = normalizeProjectRoot(path.join(tmpDir, 'agy-proj'));
		seedAgyLinks(agy);
		const onecService = track(
			new WorkspaceProjects({
				folders: () => [folder(agy)],
				setContext: (key, value) => contexts.set(key, value),
			})
		);

		const projects = (await onecService.refresh()).projects;
		assert.deepStrictEqual(
			projects.map((project) => [path.basename(project.root), project.kind]),
			[['agy-proj', 'onec']]
		);
		assert.strictEqual(contexts.get(PROJECT_KIND_CONTEXT), 'onec');
	});

	test('без проектов корня нет, папка с конфигурацией глубже корня в не проектах', async () => {
		const bare = track(
			new WorkspaceProjects({
				folders: () => [folder(NOT_PROJECT), folder(EMPTY)],
				setContext: (key, value) => contexts.set(key, value),
			})
		);

		await bare.refresh();
		assert.strictEqual(bare.currentRoot(), undefined);
		assert.strictEqual(bare.hasProjects(), false);
		assert.strictEqual(contexts.get(IS_1C_PROJECT_CONTEXT), false);
		assert.strictEqual(contexts.get(MULTIPLE_PROJECTS_CONTEXT), false);
		assert.strictEqual(contexts.get(HAS_CANDIDATES_CONTEXT), true);
		assert.deepStrictEqual((await bare.listCandidates()).map((candidate) => candidate.root), [NOT_PROJECT]);
	});

	test('смена папок сразу убирает проекты удалённой папки, остальное после обхода', async () => {
		let folders: WorkspaceFolderRef[] = FOLDERS;
		const changing = track(
			new WorkspaceProjects({ folders: () => folders, setContext: (key, value) => contexts.set(key, value) })
		);
		await changing.refresh();
		const changes: CurrentProjectChange[] = [];
		let listChanges = 0;
		changing.onDidChangeCurrentProject((change) => changes.push(change));
		changing.onDidChangeProjects(() => listChanges++);

		folders = [folder(NOT_PROJECT), folder(TWO_CONFIGURATIONS)];
		const detection = changing.foldersChanged();

		assert.strictEqual(changing.currentRoot(), TWO_CONFIGURATIONS);
		assert.strictEqual(changing.snapshotNow().complete, false);
		assert.deepStrictEqual(changing.snapshotNow().projects.map((project) => project.root), [TWO_CONFIGURATIONS]);
		assert.deepStrictEqual(changes, [{ previous: PROJECT, current: TWO_CONFIGURATIONS }]);
		assert.strictEqual(listChanges, 1);
		assert.strictEqual(contexts.get(MULTIPLE_PROJECTS_CONTEXT), false);

		await detection;
		assert.strictEqual(changing.snapshotNow().complete, true);
		assert.strictEqual(changes.length, 1);

		folders = [folder(NOT_PROJECT)];
		void changing.foldersChanged();
		assert.strictEqual(changing.hasProjects(), false);
		assert.strictEqual(contexts.get(IS_1C_PROJECT_CONTEXT), false);
		assert.strictEqual(changing.currentRoot(), NOT_PROJECT);
	});

	test('переименование и удаление подпроекта: список обновляется, текущий возвращается к проекту', async () => {
		const copy = copyFixture('проект');
		try {
			const oldSub = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'подпроект'));
			const renamed = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'переименованный'));
			const local = track(new WorkspaceProjects({ folders: () => [folder(copy.root)], memento }));
			assert.strictEqual(await local.selectProject(oldSub), true);
			const changes: CurrentProjectChange[] = [];
			local.onDidChangeCurrentProject((change) => changes.push(change));

			assert.strictEqual(local.pathsRemoved([path.join(copy.root, 'src', 'cf', 'Catalogs')]), false);
			fs.renameSync(oldSub, renamed);
			assert.strictEqual(local.pathsRemoved([oldSub], [renamed]), true);

			assert.deepStrictEqual((await local.listProjects()).map((project) => project.root), [copy.root, renamed]);
			assert.strictEqual(local.currentRoot(), copy.root);
			assert.deepStrictEqual(changes, [{ previous: oldSub, current: copy.root }]);

			fs.rmSync(renamed, { recursive: true });
			assert.strictEqual(local.pathsRemoved([renamed]), true);
			assert.deepStrictEqual((await local.listProjects()).map((project) => project.root), [copy.root]);
		} finally {
			copy.dispose();
		}
	});

	test('маркер в пропускаемом каталоге и уже найденный проект обнаружение не запускают', async () => {
		await service.refresh();
		const ignored = path.join(PROJECT, 'node_modules', 'pkg', AGT_INFOBASE_LINKS_REL_PATH);
		const subLinks = path.join(SUB_PROJECT, AGT_INFOBASE_LINKS_REL_PATH);

		assert.strictEqual(service.projectFileChanged(ignored, true), false);
		assert.strictEqual(service.projectFileChanged(subLinks, true), false);
		assert.strictEqual(service.projectFileChanged(path.join(path.parse(PROJECT).root, '.env'), true), false);
		assert.strictEqual(service.projectFileChanged(subLinks, false), true);
	});

	test('создание .agt/infobase-links.json: проект найден, выбран, события по одному', async () => {
		const cand = createCandidateDir(tmpDir, 'cand-create');
		const local = track(
			new WorkspaceProjects({ folders: () => [folder(cand), folder(TWO_CONFIGURATIONS)], memento })
		);
		await local.refresh();
		assert.deepStrictEqual((await local.listCandidates()).map((candidate) => candidate.root).slice(0, 1), [cand]);
		let listChanges = 0;
		const changes: CurrentProjectChange[] = [];
		local.onDidChangeProjects(() => listChanges++);
		local.onDidChangeCurrentProject((change) => changes.push(change));

		assert.strictEqual(await local.createProjectFile(cand), cand);

		const linksPath = path.join(cand, AGT_INFOBASE_LINKS_REL_PATH);
		assert.deepStrictEqual(JSON.parse(fs.readFileSync(linksPath, 'utf-8')), { version: 1, links: [] });
		assert.strictEqual(local.currentRoot(), cand);
		assert.strictEqual(local.projectByRoot(cand)?.configuration?.name, 'БезПроекта');
		assert.strictEqual(listChanges, 1);
		assert.deepStrictEqual(changes, [{ previous: TWO_CONFIGURATIONS, current: cand }]);
		assert.strictEqual(local.projectFileChanged(linksPath, true), false);

		await assert.rejects(local.createProjectFile(cand), ProjectFileExistsError);
		assert.strictEqual(await local.createProjectFile(cand, { overwrite: true }), cand);
	});
});

suite('раскладка: удаление и изменение файлов', () => {
	let tmpDir: string;
	let PROJECT: string;
	let SUB_PROJECT: string;

	setup(() => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		setTestsDirectory(() => DEFAULT_TESTING.directoryName);
		invalidateProjectLayout();
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-layout-'));
		PROJECT = normalizeProjectRoot(path.join(tmpDir, 'проект'));
		fs.cpSync(path.join(FIXTURES, 'проект'), PROJECT, { recursive: true });
		SUB_PROJECT = normalizeProjectRoot(path.join(PROJECT, 'src', 'cfe', 'подпроект'));
		seedAgyLinks(SUB_PROJECT);
	});

	teardown(() => {
		setLayoutExclusions(() => []);
		setTestsDirectory(() => DEFAULT_TESTING.directoryName);
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	test('удаление обычного файла раскладку не сбрасывает, удаление расширения не ищет проекты заново', async () => {
		await resolveProjectLayout(SUB_PROJECT);

		assert.deepStrictEqual(invalidateProjectLayoutsForRemoval(path.join(SUB_PROJECT, 'docs', 'readme.md')), { forgotten: false, projects: false });
		assert.deepStrictEqual(
			invalidateProjectLayoutsForRemoval(path.join(SUB_PROJECT, 'src', 'cf', 'Catalogs', 'Товары.xml')),
			{ forgotten: false, projects: false }
		);
		assert.deepStrictEqual(
			invalidateProjectLayoutsForRemoval(path.join(SUB_PROJECT, 'src', 'cfe', 'РасширениеПодпроекта')),
			{ forgotten: true, projects: false }
		);
		await resolveProjectLayout(SUB_PROJECT);
		assert.deepStrictEqual(invalidateProjectLayoutsForRemoval(path.join(SUB_PROJECT, 'src', 'cf')), { forgotten: true, projects: true });
	});

	test('изменения в подпроекте сбрасывают раскладку родителя, если их видит обход подпроекта', async () => {
		const copy = copyFixture('розница');
		try {
			const retailDir = copy.root;
			const packageManagerDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'менеджер-пакетов'));
			const metricsDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'метрики'));
			const exportDir = normalizeProjectRoot(path.join(metricsDir, 'src', 'cfe', 'экспорт'));
			const adapterDir = normalizeProjectRoot(path.join(retailDir, 'src', 'cfe', 'адаптер'));

			const layout = await resolveProjectLayout(retailDir);

			assert.deepStrictEqual(invalidateProjectLayoutsForRemoval(path.join(metricsDir, 'docs')), { forgotten: false, projects: false });
			assert.strictEqual(invalidateProjectLayoutsForFile(path.join(exportDir, 'src', 'cf', 'Catalogs', 'Товары.xml')), false);
			assert.strictEqual(invalidateProjectLayoutsForFile(path.join(adapterDir, 'Catalogs', 'Товары.xml')), false);
			assert.strictEqual(await resolveProjectLayout(retailDir), layout);

			assert.strictEqual(invalidateProjectLayoutsForFile(path.join(metricsDir, 'src', 'cfe', 'Новое', 'Configuration.xml')), true);
			await resolveProjectLayout(retailDir);
			assert.deepStrictEqual(
				invalidateProjectLayoutsForRemoval(path.join(exportDir, 'src', 'cfe', 'ЭкспортМетрик')),
				{ forgotten: true, projects: false }
			);
			await resolveProjectLayout(retailDir);
			assert.deepStrictEqual(invalidateProjectLayoutsForRemoval(path.join(packageManagerDir, 'src', 'cf')), { forgotten: true, projects: true });
		} finally {
			copy.dispose();
		}
	});

	test('файл внутри найденной конфигурации и подпроекта раскладку не сбрасывает, описание сбрасывает', async () => {
		const layout = await resolveProjectLayout(PROJECT);

		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(PROJECT, 'src', 'cf', 'Catalogs', 'Товары.xml')), false);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(SUB_PROJECT, 'src', 'cf', 'Catalogs', 'Товары.xml')), false);
		assert.strictEqual(await resolveProjectLayout(PROJECT), layout);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(PROJECT, 'docs', 'Configuration.xml')), true);
		await resolveProjectLayout(PROJECT);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(PROJECT, 'src', 'cf', 'Configuration.xml')), true);
		await resolveProjectLayout(PROJECT);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(SUB_PROJECT, 'src', 'cf', 'Configuration.xml')), true);
	});

	test('исключения из настроек не читаются на каждое событие', async () => {
		let reads = 0;
		setLayoutExclusions(() => {
			reads += 1;
			return [];
		});
		await resolveProjectLayout(PROJECT);
		const before = reads;

		for (let index = 0; index < 20; index += 1) {
			invalidateProjectLayoutsForRemoval(path.join(PROJECT, 'docs', `${index}.md`));
			invalidateProjectLayoutsForFile(path.join(PROJECT, 'src', 'cf', 'Catalogs', `${index}.xml`));
		}

		assert.strictEqual(reads, before);
	});

	test('раскладка, найденное в которой менялось все повторы обхода, обычные файлы в счёт не берёт', async () => {
		let resolving = true;
		let index = 0;
		setTestsDirectory(() => {
			if (resolving) {
				index += 1;
				invalidateProjectLayoutsForFile(path.join(SUB_PROJECT, 'docs', `${index}.xml`));
			}
			return DEFAULT_TESTING.directoryName;
		});

		const layout = await resolveProjectLayout(SUB_PROJECT);
		resolving = false;

		assert.deepStrictEqual(invalidateProjectLayoutsForRemoval(path.join(SUB_PROJECT, 'docs', 'readme.md')), { forgotten: false, projects: false });
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(SUB_PROJECT, 'src', 'cf', 'Catalogs', 'Товары.xml')), false);
		assert.notStrictEqual(await resolveProjectLayout(SUB_PROJECT), layout, 'такую раскладку следующий вызов обходит заново');
	});

	test('описания внутри внешнего объекта конфигуратора раскладку не сбрасывают, у EDT сбрасывают до каталога объекта', async () => {
		const layouts = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout');
		const designer = path.join(layouts, 'designer');
		const processor = path.join(designer, 'src', 'epf', 'ПечатьСчёта');
		const edt = path.join(layouts, 'edt-workspace');
		const edtObjects = path.join(edt, 'dp', 'src', 'ExternalDataProcessors');

		await resolveProjectLayout(designer);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(processor, 'Forms', 'Форма.xml')), false);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(processor, 'Templates', 'Макет.xml')), false);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(processor, 'Forms', 'Форма', 'Ext', 'Form.xml')), false);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(processor, 'Другое.xml')), true);

		await resolveProjectLayout(edt);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(edtObjects, 'ТестоваяВнешняяОбработка', 'Forms', 'Форма', 'Form.mdo')), false);
		assert.strictEqual(invalidateProjectLayoutsForFile(path.join(edtObjects, 'Новая', 'Новая.mdo')), true);
	});

	test('изменения во время обхода: обход не забывается и повторяется, только если удалено найденное', async () => {
		const copy = copyFixture('проект');
		try {
			const sub = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'подпроект'));
			const extension = path.join(sub, 'src', 'cfe', 'РасширениеПодпроекта');
			const during: unknown[] = [];
			let calls = 0;
			setTestsDirectory(() => {
				calls += 1;
				if (calls === 2) {
					during.push(invalidateProjectLayoutsForRemoval(path.join(sub, 'readme.md')));
					during.push(invalidateProjectLayoutsForFile(path.join(sub, 'src', 'cf', 'Catalogs', 'Товары.xml')));
					fs.rmSync(extension, { recursive: true });
					during.push(invalidateProjectLayoutsForRemoval(extension));
				}
				return DEFAULT_TESTING.directoryName;
			});

			const layout = await resolveProjectLayout(sub);

			assert.deepStrictEqual(during, [{ forgotten: false, projects: false }, false, { forgotten: false, projects: false }]);
			assert.strictEqual(layout.configuration?.name, 'Подпроект');
			assert.deepStrictEqual(layout.extensions, []);
			assert.strictEqual(await resolveProjectLayout(sub), layout);
		} finally {
			copy.dispose();
		}
	});
});

suite('проекты рабочей области: создание, переименование, недостижимые каталоги', () => {
	const disposables: vscode.Disposable[] = [];

	const track = <T extends vscode.Disposable>(item: T): T => {
		disposables.push(item);
		return item;
	};

	setup(() => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		invalidateProjectLayout();
	});

	teardown(() => {
		for (const item of disposables.splice(0)) {
			item.dispose();
		}
	});

	test('событие своего .agt/infobase-links.json до конца создания обнаружение не запускает', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-own-file-'));
		const cand = createCandidateDir(tmp, 'cand');
		try {
			const notified: ProjectLayoutChange[] = [];
			const file = path.join(cand, AGT_INFOBASE_LINKS_REL_PATH);
			const local = track(
				new WorkspaceProjects({
					folders: () => [folder(cand)],
					memento: memoryMemento(),
					notifyLayout: (change) => notified.push(change),
				})
			);
			await local.refresh();

			const creating = local.createProjectFile(cand);
			assert.strictEqual(local.projectFileChanged(file, true), false);
			assert.strictEqual(await creating, cand);
			assert.strictEqual(local.projectFileChanged(file, true), false);
			assert.deepStrictEqual(notified, []);

			assert.strictEqual(local.projectFileChanged(file, false), true);
			assert.deepStrictEqual(notified, [{ projects: true }]);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('правка .env проекта планирует обновление раскладки, .env вне проектов не в счёт', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-env-edit-'));
		const agy = normalizeProjectRoot(path.join(tmp, 'agy'));
		const outside = normalizeProjectRoot(path.join(tmp, 'outside'));
		fs.mkdirSync(outside, { recursive: true });
		seedAgyLinks(agy);
		try {
			const local = track(new WorkspaceProjects({ folders: () => [folder(agy)] }));
			assert.strictEqual((await local.listProjects())[0].kind, 'onec');

			fs.writeFileSync(path.join(agy, '.env'), 'DEV_IB_CONNECTION=/F./build/ib\n', 'utf-8');
			assert.strictEqual(local.projectFileEdited(path.join(outside, '.env')), false);
			const refreshed = nextEvent(local.onDidChangeProjects, () => local.projectByRoot(agy)?.kind);
			assert.strictEqual(local.projectFileEdited(path.join(agy, '.env')), true);
			assert.strictEqual(await refreshed, 'onec');
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('проигравший параллельный вызов создания не снимает защиту от события своего файла проекта', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-race-'));
		const cand = createCandidateDir(tmp, 'cand');
		try {
			const notified: ProjectLayoutChange[] = [];
			const file = path.join(cand, AGT_INFOBASE_LINKS_REL_PATH);
			const local = track(
				new WorkspaceProjects({
					folders: () => [folder(cand)],
					memento: memoryMemento(),
					notifyLayout: (change) => notified.push(change),
				})
			);
			await local.refresh();

			const changedAtRejection: boolean[] = [];
			const settle = (creating: Promise<string>): Promise<unknown> =>
				creating.then(
					() => undefined,
					(error: unknown) => {
						changedAtRejection.push(local.projectFileChanged(file, true));
						return error;
					}
				);

			const errors = (await Promise.all([settle(local.createProjectFile(cand)), settle(local.createProjectFile(cand))])).filter(
				(error) => error !== undefined
			);

			assert.strictEqual(errors.length, 1);
			assert.ok(errors[0] instanceof ProjectFileExistsError);
			assert.deepStrictEqual(changedAtRejection, [false]);
			assert.strictEqual(local.projectFileChanged(file, true), false);
			assert.deepStrictEqual(notified, []);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('первый проект окна: в слушателе списка текущий корень уже новый, смена текущего следом', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-first-'));
		const cand = createCandidateDir(tmp, 'cand');
		try {
			const local = track(new WorkspaceProjects({ folders: () => [folder(cand), folder(EMPTY)] }));
			await local.refresh();
			assert.strictEqual(local.currentRoot(), undefined);
			const seen: string[] = [];
			local.onDidChangeProjects(() => seen.push(`projects:${local.currentRoot()}`));
			local.onDidChangeCurrentProject((change) => seen.push(`current:${change.previous}:${change.current}`));

			await local.createProjectFile(cand);

			assert.deepStrictEqual(seen, [`projects:${cand}`, `current:undefined:${cand}`]);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('переименование приносит проект, лежащий глубже, из пропускаемого каталога', async () => {
		const copy = copyFixture('проект');
		try {
			const sub = normalizeProjectRoot(path.join(copy.root, 'src', 'cfe', 'подпроект'));
			const hidden = path.join(copy.root, 'node_modules');
			const pkgInHidden = path.join(hidden, 'пакет');
			seedAgyLinks(pkgInHidden);
			const local = track(new WorkspaceProjects({ folders: () => [folder(copy.root)] }));
			assert.deepStrictEqual((await local.listProjects()).map((project) => project.root), [copy.root, sub]);

			const docs = path.join(copy.root, 'docs');
			fs.mkdirSync(docs, { recursive: true });
			fs.renameSync(docs, path.join(copy.root, 'документы'));
			assert.strictEqual(local.pathsRemoved([docs], [path.join(copy.root, 'документы')]), false);

			const visible = path.join(copy.root, 'пакеты');
			fs.renameSync(hidden, visible);
			assert.strictEqual(local.pathsRemoved([hidden], [visible]), true);

			assert.deepStrictEqual(
				(await local.listProjects()).map((project) => project.root),
				[copy.root, sub, normalizeProjectRoot(path.join(visible, 'пакет'))]
			);
		} finally {
			copy.dispose();
		}
	});

	test('до конца обхода сохранённый или настроенный каталог, в который обход не заходит, не текущий', async () => {
		const root = at('недостижимые');
		const unreachable = [
			at('недостижимые', 'src', 'cf', 'внутри'),
			at('недостижимые', 'обработки', 'Обработка', 'внутри'),
			at('недостижимые', 'edt', 'Расширение', 'внутри'),
		];

		for (const saved of unreachable) {
			const memento = memoryMemento();
			await memento.update(CURRENT_PROJECT_KEY, saved);
			const restored = track(new WorkspaceProjects({ folders: () => [folder(root)], memento }));
			const configured = track(new WorkspaceProjects({ folders: () => [folder(root)], defaultSetting: () => saved }));
			const changes: CurrentProjectChange[] = [];
			restored.onDidChangeCurrentProject((change) => changes.push(change));
			configured.onDidChangeCurrentProject((change) => changes.push(change));

			assert.strictEqual(restored.currentRoot(), root, saved);
			assert.strictEqual(configured.currentRoot(), root, saved);
			await restored.refresh();
			await configured.refresh();
			assert.deepStrictEqual(changes, [], saved);
			assert.deepStrictEqual((await restored.listProjects()).map((project) => project.root), [root]);
		}
	});

	test('совпадающие имена не проектов различаются родительским проектом', async () => {
		const base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-candidates-'));
		try {
			const first = normalizeProjectRoot(path.join(base, 'первая'));
			const second = normalizeProjectRoot(path.join(base, 'вторая'));
			const notProj = createCandidateDir(base, 'без-проекта');
			fs.cpSync(TWO_CONFIGURATIONS, first, { recursive: true });
			fs.cpSync(TWO_CONFIGURATIONS, second, { recursive: true });
			const local = track(new WorkspaceProjects({ folders: () => [folder(first), folder(second), folder(notProj)] }));

			assert.deepStrictEqual(
				(await local.listCandidates()).map((candidate) => [candidate.name, candidate.displayName]),
				[
					['поставка', 'поставка (первая)'],
					['учёт', 'учёт (первая)'],
					['поставка', 'поставка (вторая)'],
					['учёт', 'учёт (вторая)'],
					['без-проекта', 'без-проекта'],
				]
			);
		} finally {
			fs.rmSync(base, { recursive: true, force: true });
		}
	});
});

suite('проекты 1C:EDT', () => {
	const EDT_WORKSPACE = at('..', 'projectLayout', 'edt-workspace');

	setup(() => {
		setLayoutExclusions(() => []);
		setLayoutBoundaries(() => []);
		invalidateProjectLayout();
	});

	test('прямые папки 1C:EDT распознаются как проекты с версиями и Base-Project', async () => {
		const ssl = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'ssl31'));
		const accounting = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'учёт'));
		const accountingExt = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'учёт.РасширениеУчёта'));
		const dp = normalizeProjectRoot(path.join(EDT_WORKSPACE, 'dp'));

		const { projects, candidates } = await detectWorkspaceProjects([
			folder(ssl),
			folder(accounting),
			folder(accountingExt),
			folder(dp),
		]);

		assert.deepStrictEqual(candidates, []);
		assert.deepStrictEqual(
			projects.map((p) => [p.root, p.kind, p.configuration?.name, p.configuration?.version, p.runtimeVersion, p.baseProject]),
			[
				[ssl, 'edt', 'БиблиотекаСтандартныхПодсистемДемо', '3.1.11.392', undefined, undefined],
				[accounting, 'edt', 'УчётДемо', undefined, undefined, undefined],
				[accountingExt, 'edt', 'РасширениеУчёта', '1.0.1.14', '8.3.24', 'УчётДемо'],
				[dp, 'edt', undefined, undefined, '8.3.24', undefined],
			]
		);
	});

	test('контейнер с вложенными проектами EDT находит все проекты и не дублирует не-проекты', async () => {
		const { projects, candidates } = await detectWorkspaceProjects([folder(EDT_WORKSPACE)]);
		const foundRoots = projects.map((p) => path.basename(p.root));
		assert.ok(foundRoots.includes('ssl31'));
		assert.ok(foundRoots.includes('учёт'));
		assert.ok(foundRoots.includes('учёт.РасширениеУчёта'));
		assert.ok(foundRoots.includes('dp'));
		assert.ok(projects.every((p) => p.kind === 'edt'));
		assert.deepStrictEqual(candidates, []);
	});
});
