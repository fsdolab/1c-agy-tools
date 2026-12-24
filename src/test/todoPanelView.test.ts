import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { TodoPanelTreeDataProvider } from '../features/todo/todoTreeProvider';
import { clearTodoCache, scanWorkspaceForTodos, type TodoEntry, type TodoScanResult } from '../features/todo/todoEngine';
import type { ProjectScanRoot } from '../shared/workspace/projectDiscovery';
import { createMockExtensionContext } from './fixtures/mocks/vscodeMocks';

function createTodoPanelFixtureWorkspace(): {
	tempRoot: string;
	projectDir: string;
	subProjectDir: string;
	withoutSubProject: ProjectScanRoot[];
	withSubProject: ProjectScanRoot[];
} {
	const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-todo-panel-')));
	const projectDir = path.join(tempRoot, 'проект');
	const subProjectDir = path.join(projectDir, 'подпроект');

	fs.mkdirSync(path.join(projectDir, 'tests'), { recursive: true });
	fs.mkdirSync(path.join(subProjectDir, 'tests'), { recursive: true });
	fs.mkdirSync(path.join(projectDir, 'oscript_modules', 'пакет', 'tests'), { recursive: true });

	fs.writeFileSync(
		path.join(projectDir, 'tests', 'Проверка.bsl'),
		'// TODO: проверить сложение\n&Тест\nПроцедура ПроверитьСложение() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);
	fs.writeFileSync(
		path.join(subProjectDir, 'tests', 'Подпроект.bsl'),
		'// FIXME: тест подпроекта\n&Тест\nПроцедура ПроверитьПодпроект() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);
	fs.writeFileSync(
		path.join(projectDir, 'oscript_modules', 'пакет', 'tests', 'Пакет.bsl'),
		'// TODO: чужой пакет\n&Тест\nПроцедура ПроверитьПакет() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);

	return {
		tempRoot,
		projectDir,
		subProjectDir,
		withoutSubProject: [{ root: projectDir, excludeDirs: [] }],
		withSubProject: [
			{ root: projectDir, excludeDirs: [subProjectDir] },
			{ root: subProjectDir, excludeDirs: [] },
		],
	};
}

suite('список дел: панель', () => {
	let tempRoot = '';
	let projectDir = '';
	let subProjectDir = '';
	let withoutSubProject: ProjectScanRoot[] = [];
	let withSubProject: ProjectScanRoot[] = [];
	const providersToDispose: TodoPanelTreeDataProvider[] = [];

	setup(() => {
		({ tempRoot, projectDir, subProjectDir, withoutSubProject, withSubProject } = createTodoPanelFixtureWorkspace());
	});

	teardown(() => {
		while (providersToDispose.length > 0) {
			providersToDispose.pop()?.dispose();
		}
		clearTodoCache();
		if (tempRoot) {
			fs.rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test('новый проект во время скана: скан повторяется с новым списком проектов', async function () {
		this.timeout(60_000);
		let roots = withoutSubProject;
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const scanned: string[][] = [];
		const scan = async (): Promise<TodoScanResult> => {
			const scanRoots = roots;
			scanned.push(scanRoots.map((scanRoot) => scanRoot.root));
			if (scanned.length === 2) {
				await gate;
			}
			return scanWorkspaceForTodos(scanRoots);
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => roots);
		providersToDispose.push(provider);

		await provider.refresh();
		const running = provider.refresh();
		roots = withSubProject;
		provider.projectsChanged();
		release();
		await running;

		assert.deepStrictEqual(scanned, [[projectDir], [projectDir], [projectDir, subProjectDir]]);
		const groups = provider.getChildren().map((node) =>
			node.kind === 'project' ? [node.root, node.entries.map((entry) => entry.tag)] : node.kind
		);
		assert.deepStrictEqual(groups, [
			[projectDir, ['TODO']],
			[subProjectDir, ['FIXME']],
		]);
	});

	test('обновление во время скана с тем же списком проектов: найденное показывается, скан повторяется', async function () {
		this.timeout(60_000);
		const gates: (() => void)[] = [];
		let scans = 0;
		const scan = async (): Promise<TodoScanResult> => {
			scans += 1;
			await new Promise<void>((resolve) => gates.push(resolve));
			return scanWorkspaceForTodos(withSubProject);
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withSubProject);
		providersToDispose.push(provider);

		const running = provider.refresh();
		void provider.refresh();
		await waitUntil(() => gates.length === 1);
		gates[0]();
		await waitUntil(() => gates.length === 2);

		assert.strictEqual(provider.getLastFilteredCount(), 2);
		gates[1]();
		await running;
		assert.strictEqual(scans, 2);
	});

	test('сохранённый файл: его дела заменяются без скана проектов', async function () {
		this.timeout(60_000);
		let scans = 0;
		const scan = (): Promise<TodoScanResult> => {
			scans += 1;
			return scanWorkspaceForTodos(withSubProject);
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withSubProject);
		providersToDispose.push(provider);
		await provider.refresh();

		provider.documentSaved(savedDocument(path.join(projectDir, 'tests', 'Проверка.bsl'), '// FIXME: первое\n\n// HACK: второе\n'));
		provider.documentSaved(savedDocument(path.join(subProjectDir, 'tests', 'Подпроект.bsl'), 'Процедура Пусто()\n'));
		provider.documentSaved(savedDocument(path.join(projectDir, 'oscript_modules', 'пакет', 'tests', 'Пакет.bsl'), '// TODO: зависимость\n'));

		assert.strictEqual(scans, 1);
		const groups = provider.getChildren().map((node) =>
			node.kind === 'project' ? [node.root, node.entries.map((entry) => `${entry.tag}:${entry.line}`)] : node.kind
		);
		assert.deepStrictEqual(groups, [[projectDir, ['FIXME:1', 'HACK:3']]]);
	});

	test('сохранение до первого скана ничего не сканирует', () => {
		let scans = 0;
		const scan = async (): Promise<TodoScanResult> => {
			scans += 1;
			return { roots: [], entries: [] };
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withSubProject);
		providersToDispose.push(provider);

		provider.documentSaved(savedDocument(path.join(projectDir, 'tests', 'Проверка.bsl'), '// TODO: дело\n'));
		provider.pathsChanged([vscode.Uri.file(path.join(projectDir, 'tests'))], true);

		assert.strictEqual(scans, 0);
		assert.strictEqual(provider.getLastFilteredCount(), 0);
		provider.dispose();
	});

	test('удалённые файл и каталог: их дела убираются без скана проектов', async function () {
		this.timeout(60_000);
		const found = await scanWorkspaceForTodos([withSubProject[0]]);
		const removed = (file: string): TodoEntry => ({ ...found.entries[0], uri: vscode.Uri.file(file) });
		let scans = 0;
		const scan = async (): Promise<TodoScanResult> => {
			scans += 1;
			return {
				roots: found.roots,
				entries: [
					...found.entries,
					removed(path.join(projectDir, 'удалённое', 'Модуль.bsl')),
					removed(path.join(projectDir, 'Удалённый.bsl')),
				],
			};
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withSubProject);
		providersToDispose.push(provider);
		await provider.refresh();
		assert.strictEqual(provider.getLastFilteredCount(), 3);

		provider.pathsChanged([vscode.Uri.file(path.join(projectDir, 'удалённое'))], true);
		provider.pathsChanged([vscode.Uri.file(path.join(projectDir, 'Удалённый.bsl'))], true);
		provider.pathsChanged([vscode.Uri.file(path.join(projectDir, 'tests'))], false);
		await waitUntil(() => provider.getLastFilteredCount() === 1);

		assert.strictEqual(scans, 1);
		assert.deepStrictEqual(projectGroups(provider), [['tests/Проверка.bsl', ['TODO:1']]]);
		provider.dispose();
	});

	test('созданный каталог и изменённый файл: их дела читаются без скана проектов', async function () {
		this.timeout(60_000);
		let scans = 0;
		const scan = async (): Promise<TodoScanResult> => {
			scans += 1;
			return { roots: [projectDir, subProjectDir], entries: [] };
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withSubProject);
		providersToDispose.push(provider);
		await provider.refresh();

		provider.pathsChanged(
			[vscode.Uri.file(path.join(projectDir, 'tests')), vscode.Uri.file(path.join(projectDir, 'oscript_modules'))],
			true
		);
		provider.pathsChanged([vscode.Uri.file(path.join(subProjectDir, 'tests', 'Подпроект.bsl'))], false);
		await waitUntil(() => provider.getLastFilteredCount() === 2);

		assert.strictEqual(scans, 1);
		assert.deepStrictEqual(projectGroups(provider), [
			[projectDir, ['TODO:1']],
			[subProjectDir, ['FIXME:1']],
		]);
		provider.dispose();
	});

	test('изменения на диске во время скана читаются после него', async function () {
		this.timeout(60_000);
		let release: () => void = () => undefined;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let scans = 0;
		const scan = async (): Promise<TodoScanResult> => {
			scans += 1;
			if (scans === 2) {
				await gate;
			}
			return { roots: [projectDir], entries: [] };
		};
		const provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withoutSubProject);
		providersToDispose.push(provider);
		await provider.refresh();

		const running = provider.refresh();
		provider.pathsChanged([vscode.Uri.file(path.join(projectDir, 'tests', 'Проверка.bsl'))], false);
		release();
		await running;
		await waitUntil(() => provider.getLastFilteredCount() === 1);

		assert.strictEqual(scans, 2);
		provider.dispose();
	});

	test('обновление сразу после конца скана не теряется', async function () {
		this.timeout(60_000);
		const result: TodoScanResult = { roots: [projectDir], entries: [] };
		for (let depth = 0; depth <= 8; depth++) {
			let scans = 0;
			let provider: TodoPanelTreeDataProvider | undefined;
			const scan = (): Promise<TodoScanResult> => {
				scans += 1;
				const done = Promise.resolve(result);
				if (scans === 1) {
					let tick = done.then(() => undefined);
					for (let step = 0; step < depth; step++) {
						tick = tick.then(() => undefined);
					}
					void tick.then(() => provider?.refresh());
				}
				return done;
			};
			provider = new TodoPanelTreeDataProvider(createMockExtensionContext(), scan, () => withoutSubProject);
			providersToDispose.push(provider);

			await provider.refresh();
			await waitUntil(() => scans === 2, `обновление через ${depth} микрозадач потеряно`);
		}
	});
});

/** Группы по проектам или файлам: корень или путь и дела как «тег:строка». */
function projectGroups(provider: TodoPanelTreeDataProvider): unknown[] {
	return provider.getChildren().map((node) => {
		if (node.kind === 'project' || node.kind === 'file') {
			return [node.kind === 'project' ? node.root : node.path, node.entries.map((entry) => `${entry.tag}:${entry.line}`)];
		}
		return node.kind;
	});
}

/** Сохранённый документ с текстом, которого нет на диске. */
function savedDocument(file: string, text: string): vscode.TextDocument {
	return { uri: vscode.Uri.file(file), languageId: 'bsl', getText: () => text } as unknown as vscode.TextDocument;
}

async function waitUntil(condition: () => boolean, message = 'не дождались'): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (!condition()) {
		assert.ok(Date.now() < deadline, message);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}
