import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	TestingController,
	type AdapterRunPlan,
	type FileTreeLocation,
	type TestFrameworkAdapter,
	type TestFrameworkId,
} from '../../features/testing/vscodeTestController';
import { findProjectFiles } from '../../features/artifacts/artifactsCore';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { testingRuntime } from '../fixtures/helpers/testingRuntime';
import { buildProcessCommand } from '../../shared/runtime/shellCommandBuilder';
import { sameProjectRoot, type ProjectScanRoot } from '../../shared/workspace/projectDiscovery';
import { currentRoot } from '../../shared/workspace/activeProjectState';

/** Проект с подпроектом и зависимостями. */
const PROJECT = path.resolve(__dirname, '../../../src/test/fixtures/workspaceScan/проект');
const SUB_PROJECT = path.join(PROJECT, 'подпроект');

/** Адаптер, который запоминает корень, видимый при обнаружении и прогоне. */
class RecordingAdapter implements TestFrameworkAdapter {
	public readonly id: TestFrameworkId = 'vanessa';
	public readonly label: string = 'Vanessa Automation';
	public readonly usesReportDir = false;
	public readonly discoveryRoots: (string | undefined)[] = [];
	public readonly runRoots: (string | undefined)[] = [];

	public async isEnabled(): Promise<boolean> {
		return true;
	}

	public getIncludeGlobs(): string[] {
		this.discoveryRoots.push(currentRoot());
		return ['tests/**/*.os'];
	}

	public parseFile(): undefined {
		return undefined;
	}

	public describeFileLocation(): FileTreeLocation {
		return { segments: [] };
	}

	public async buildRunPlan(): Promise<AdapterRunPlan> {
		this.runRoots.push(currentRoot());
		throw new Error('процесс в проверке не запускается');
	}
}

/** Адаптер, чей прогон исполняет готовую команду оболочки. */
class ShellAdapter extends RecordingAdapter {
	constructor(private readonly command: string, private readonly report: string) {
		super();
	}

	public override async buildRunPlan(): Promise<AdapterRunPlan> {
		return { tool: 'shell', args: [this.command], reportTarget: { format: 'junit', path: this.report } };
	}
}

/** Дополнительный адаптер YAxUnit с файлами в каталоге features. */
class FeatureShellAdapter extends ShellAdapter {
	public override readonly id: TestFrameworkId = 'yaxunit';
	public override readonly label: string = 'YAxUnit';

	public override getIncludeGlobs(): string[] {
		return ['features/**/*.os'];
	}
}

interface ControllerInternals {
	controller: vscode.TestController;
	runHandler(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void>;
}

const scanRootOf = async (root: string): Promise<ProjectScanRoot> => ({
	root,
	excludeDirs: sameProjectRoot(root, PROJECT) ? [SUB_PROJECT] : [],
});

function fileItems(controller: vscode.TestController): vscode.TestItem[] {
	const files: vscode.TestItem[] = [];
	const visit = (item: vscode.TestItem) => {
		if (item.uri && path.extname(item.uri.fsPath) === '.os') {
			files.push(item);
		}
		item.children.forEach(visit);
	};
	controller.items.forEach(visit);
	return files;
}

const labels = (controller: vscode.TestController) => fileItems(controller).map((item) => item.label).sort();

const isRoot = (expected: string) => (root: string | undefined) => root !== undefined && sameProjectRoot(root, expected);

suite('тестирование: дерево текущего проекта', () => {
	test('поиск от корня проекта без подпроекта и зависимостей', async function () {
		this.timeout(60_000);
		const files = await findProjectFiles({ root: PROJECT, excludeDirs: [SUB_PROJECT] }, '**/*.os', ['oscript_modules']);

		assert.deepStrictEqual(
			files.map((uri) => path.relative(PROJECT, uri.fsPath).split(path.sep).join('/')),
			['tests/Проверка.os']
		);
	});

	test('смена проекта пересобирает дерево, адаптеры видят корень проекта', async function () {
		this.timeout(60_000);
		const adapter = new RecordingAdapter();
		const testing = new TestingController([adapter], testingRuntime(), { current: true }, {
			id: '1c-agy-tools-tests-project-switch',
			scanRootOf,
		});
		const internals = testing as unknown as ControllerInternals;
		try {
			testing.setProject(PROJECT);
			await testing.enqueueRebuild();
			assert.deepStrictEqual(labels(internals.controller), ['Проверка.os']);
			assert.ok(adapter.discoveryRoots.length > 0 && adapter.discoveryRoots.every(isRoot(PROJECT)));

			testing.setProject(SUB_PROJECT);
			await testing.enqueueRebuild();
			assert.deepStrictEqual(labels(internals.controller), ['Подпроект.os']);
			assert.ok(isRoot(SUB_PROJECT)(adapter.discoveryRoots.at(-1)));
		} finally {
			testing.dispose();
		}
	});

	test('прогон идёт в проекте, чьи файлы в дереве', async function () {
		this.timeout(60_000);
		const adapter = new RecordingAdapter();
		const testing = new TestingController([adapter], testingRuntime(), { current: true }, {
			id: '1c-agy-tools-tests-run-root',
			scanRootOf,
		});
		const internals = testing as unknown as ControllerInternals;
		const cancellation = new vscode.CancellationTokenSource();
		try {
			testing.setProject(PROJECT);
			await testing.enqueueRebuild();
			const [item] = fileItems(internals.controller);
			assert.ok(item);

			testing.setProject(SUB_PROJECT);
			await internals.runHandler(new vscode.TestRunRequest([item]), cancellation.token);

			assert.strictEqual(adapter.runRoots.length, 1);
			assert.ok(isRoot(PROJECT)(adapter.runRoots[0]));
		} finally {
			cancellation.dispose();
			testing.dispose();
		}
	});

	test('раннер получает окружение проекта', async function () {
		this.timeout(60_000);
		const output = path.join(os.tmpdir(), `agt-launch-env-${process.pid}.txt`);
		const envRoots: (string | undefined)[] = [];
		const runtime = testingRuntime({
			launchEnv: (extra?: NodeJS.ProcessEnv) => {
				envRoots.push(currentRoot());
				return { ...process.env, ...extra, LAUNCH_ENGINE: 'выбранный' };
			},
		});
		const adapter = new ShellAdapter(
			buildProcessCommand('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(output)}, process.env.LAUNCH_ENGINE ?? '')`]),
			`${output}.xml`
		);
		const testing = new TestingController([adapter], runtime, { current: true }, {
			id: '1c-agy-tools-tests-engine-env',
			scanRootOf,
		});
		const internals = testing as unknown as ControllerInternals;
		const cancellation = new vscode.CancellationTokenSource();
		try {
			testing.setProject(PROJECT);
			await testing.enqueueRebuild();
			const [item] = fileItems(internals.controller);
			assert.ok(item);

			await internals.runHandler(new vscode.TestRunRequest([item]), cancellation.token);

			assert.strictEqual(fs.readFileSync(output, 'utf8'), 'выбранный');
			assert.ok(envRoots.length === 1 && isRoot(PROJECT)(envRoots[0]));
		} finally {
			fs.rmSync(output, { force: true });
			cancellation.dispose();
			testing.dispose();
		}
	});
});

suite('тестирование: окружение запуска', () => {
	const runtime = ProjectRuntimeContext.getInstance();
	let root: string;
	let output: string;
	let adapter: ShellAdapter;
	let testing: TestingController;
	let internals: ControllerInternals;
	let cancellation: vscode.CancellationTokenSource;

	setup(async function () {
		this.timeout(60_000);
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'environment-run-'));
		output = path.join(root, 'вывод.txt');
		fs.mkdirSync(path.join(root, 'tests'));
		fs.writeFileSync(path.join(root, 'tests', 'Проверка.os'), '', 'utf8');
		fs.writeFileSync(path.join(root, '.env.dev'), 'RUN_INTEGRATION=true\n', 'utf8');
		adapter = new ShellAdapter(
			buildProcessCommand('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(output)}, process.env.RUN_INTEGRATION ?? 'нет')`]),
			path.join(root, 'junit.xml')
		);
		testing = new TestingController([adapter], runtime, { current: true }, {
			id: '1c-agy-tools-tests-environment',
			scanRootOf: async (scanned: string): Promise<ProjectScanRoot> => ({ root: scanned, excludeDirs: [] }),
		});
		internals = testing as unknown as ControllerInternals;
		cancellation = new vscode.CancellationTokenSource();
		testing.setProject(root);
		await testing.enqueueRebuild();
	});

	teardown(() => {
		cancellation.dispose();
		testing.dispose();
		fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	});

	async function run(environmentId: string | undefined): Promise<void> {
		await runtime.runWithProjectRoot(root, () => runtime.setActiveEnvironmentId(environmentId));
		const [item] = fileItems(internals.controller);
		assert.ok(item, 'дерево должно найти тестовый файл');
		await internals.runHandler(new vscode.TestRunRequest([item]), cancellation.token);
	}

	test('раннер получает переменные выбранного окружения, по умолчанию их нет', async function () {
		this.timeout(60_000);
		await run('dev');
		assert.strictEqual(fs.readFileSync(output, 'utf8'), 'true');
		await run(undefined);
		assert.strictEqual(fs.readFileSync(output, 'utf8'), 'нет');
	});

	test('выбранного окружения нет: прогон не начинается', async function () {
		this.timeout(60_000);
		await run('stage');
		assert.strictEqual(fs.existsSync(output), false);
	});

	test('при смене окружения оба адаптера получают выбранное окружение', async function () {
		this.timeout(60_000);
		const oneCOutput = path.join(root, 'тест-1с.txt');
		fs.mkdirSync(path.join(root, 'features'));
		fs.writeFileSync(path.join(root, 'features', 'Сценарий.os'), '', 'utf8');
		const oneC = new FeatureShellAdapter(
			buildProcessCommand('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(oneCOutput)}, process.env.RUN_INTEGRATION ?? 'нет')`]),
			path.join(root, 'junit-1c.xml')
		);
		const mixed = new TestingController([adapter, oneC], runtime, { current: true }, {
			id: '1c-agy-tools-tests-mixed-env',
			scanRootOf: async (scanned: string): Promise<ProjectScanRoot> => ({ root: scanned, excludeDirs: [] }),
		});
		const mixedInternals = mixed as unknown as ControllerInternals;
		try {
			mixed.setProject(root);
			await mixed.enqueueRebuild();
			await runtime.runWithProjectRoot(root, () => runtime.setActiveEnvironmentId('dev'));
			const items = fileItems(mixedInternals.controller);
			assert.strictEqual(items.length, 2, 'дерево должно найти оба тестовых файла');

			await mixedInternals.runHandler(new vscode.TestRunRequest(items), cancellation.token);

			assert.strictEqual(fs.readFileSync(output, 'utf8'), 'true');
			assert.strictEqual(fs.readFileSync(oneCOutput, 'utf8'), 'true');
		} finally {
			await runtime.runWithProjectRoot(root, () => runtime.setActiveEnvironmentId(undefined));
			mixed.dispose();
		}
	});
});
