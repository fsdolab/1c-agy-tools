import * as assert from 'node:assert';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	OnecDebugConfigurationProvoider,
	isEmptyDebugConfiguration,
	normalizeDebugConnectionString,
	resolveDebugPlatform,
	resolveDebugPreLaunchUpdateMode,
} from '../../features/debug/native/core/debugLaunchConfig';
import { DEBUG_TYPE } from '../../features/debug/debugConstants';
import { projectPlatformRoots } from '../../shared/runtime/platformConfig';
import type { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { runWithProject } from '../../shared/workspace/activeProjectState';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');
const PROJECT = path.join(EXTENSION_ROOT, 'src', 'test', 'fixtures', 'workspaceScan', 'проект');

function createSchemeBFixture(): string {
	const tmpDir = fssync.mkdtempSync(path.join(os.tmpdir(), 'dbg-schemeb-'));
	fssync.mkdirSync(path.join(tmpDir, '.agt'), { recursive: true });
	fssync.writeFileSync(path.join(tmpDir, '.agt', 'infobase-links.json'), '{"version":1,"links":[]}', 'utf8');
	fssync.writeFileSync(path.join(tmpDir, '.env'), 'EDT_PROJECT_SRC=./cfg/DEMOAI27/src\n', 'utf8');

	const cfgDir = path.join(tmpDir, 'cfg', 'DEMOAI27');
	fssync.mkdirSync(path.join(cfgDir, 'src', 'Configuration'), { recursive: true });
	fssync.mkdirSync(path.join(cfgDir, 'DT-INF'), { recursive: true });
	fssync.writeFileSync(
		path.join(cfgDir, '.project'),
		'<projectDescription><name>DEMOAI27</name><natures><nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature></natures></projectDescription>',
		'utf8'
	);
	fssync.writeFileSync(path.join(cfgDir, 'DT-INF', 'PROJECT.PMF'), 'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\n', 'utf8');
	fssync.writeFileSync(
		path.join(cfgDir, 'src', 'Configuration', 'Configuration.mdo'),
		'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>DEMOAI27</name></mdclass:Configuration>',
		'utf8'
	);

	const extDir = path.join(tmpDir, 'cfe', 'osn', 'DEMOAI27.Osn');
	fssync.mkdirSync(path.join(extDir, 'src', 'Configuration'), { recursive: true });
	fssync.mkdirSync(path.join(extDir, 'DT-INF'), { recursive: true });
	fssync.writeFileSync(
		path.join(extDir, '.project'),
		'<projectDescription><name>DEMOAI27.Osn</name><natures><nature>com._1c.g5.v8.dt.core.V8ExtensionNature</nature></natures></projectDescription>',
		'utf8'
	);
	fssync.writeFileSync(
		path.join(extDir, 'DT-INF', 'PROJECT.PMF'),
		'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\nBase-Project: DEMOAI27\n',
		'utf8'
	);
	fssync.writeFileSync(
		path.join(extDir, 'src', 'Configuration', 'Configuration.mdo'),
		'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Osn</name><objectBelonging>Adopted</objectBelonging></mdclass:Configuration>',
		'utf8'
	);
	return tmpDir;
}

function runtimeWithLink(launchReady = true, onGetConnection?: () => void): ProjectRuntimeContext {
	return {
		ensureLaunchReady: () => launchReady,
		getIbConnectionValue: async () => {
			onGetConnection?.();
			return '/Slocalhost\\ib';
		},
		getIbCredentials: async () => ({ user: '', password: '' }),
		getActiveV8Version: async () => undefined,
	} as unknown as ProjectRuntimeContext;
}

suite('отладка: привязка ИБ и профиль запуска', () => {
	test('строка подключения читается из контекста проекта без определения версии', async () => {
		const provider = new OnecDebugConfigurationProvoider(runtimeWithLink());
		const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

		const resolved = await runWithProject(PROJECT, () => provider.resolveDebugConfiguration(undefined, config));

		assert.strictEqual(resolved?.connectionString, '/Slocalhost\\ib');
	});

	test('при неготовности окружения без connectionString/.env отладка не начинается', async () => {
		const provider = new OnecDebugConfigurationProvoider(runtimeWithLink(false));
		const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

		const resolved = await runWithProject(PROJECT, () => provider.resolveDebugConfiguration(undefined, config));

		assert.strictEqual(resolved, undefined);
	});

	test('работает через connectionString в launch.json или .env', async () => {
		assert.strictEqual(
			normalizeDebugConnectionString('Srvr="127.0.0.1";Ref="MyBase-STR";'),
			'/S 127.0.0.1\\MyBase-STR'
		);

		const tmpDir = fssync.mkdtempSync(path.join(os.tmpdir(), 'dbg-dotenv-'));
		try {
			fssync.writeFileSync(
				path.join(tmpDir, '.env'),
				'DEV_IB_CONNECTION="Srvr=\\"127.0.0.1\\";Ref=\\"MyBase\\";"\nDEV_IB_USER=admin\nDEV_IB_PASSWORD=secret\n',
				'utf8'
			);
			const provider = new OnecDebugConfigurationProvoider(runtimeWithLink(false));
			const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

			const resolved = await runWithProject(tmpDir, () => provider.resolveDebugConfiguration(undefined, config));

			assert.strictEqual(resolved?.connectionString, '/S 127.0.0.1\\MyBase');
			assert.strictEqual(resolved?.user, 'admin');
			assert.strictEqual(resolved?.password, 'secret');
		} finally {
			fssync.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('isEmptyDebugConfiguration и чужой тип отладчика обрабатываются корректно', async () => {
		assert.strictEqual(isEmptyDebugConfiguration({} as vscode.DebugConfiguration), true);
		assert.strictEqual(isEmptyDebugConfiguration({ type: '  ', request: '', name: '' }), true);
		assert.strictEqual(isEmptyDebugConfiguration({ type: 'node', request: 'launch', name: 'Node' }), false);

		const provider = new OnecDebugConfigurationProvoider(runtimeWithLink());
		const foreign: vscode.DebugConfiguration = { type: 'node', request: 'launch', name: 'Node' };
		const resolved = await provider.resolveDebugConfiguration(undefined, foreign);
		assert.strictEqual(resolved, foreign);
	});

	test('resolveDebugConfiguration({}) (Run and Debug без launch.json) не возвращает пустой объект и подхватывает Схему Б', async () => {
		const tmpDir = createSchemeBFixture();
		try {
			const folder: vscode.WorkspaceFolder = {
				uri: vscode.Uri.file(tmpDir),
				name: 'DEMOAI27',
				index: 0,
			};
			let connectionRequested = false;
			const provider = new OnecDebugConfigurationProvoider(
				runtimeWithLink(true, () => {
					connectionRequested = true;
				})
			);
			const resolved = await runWithProject(tmpDir, () =>
				provider.resolveDebugConfiguration(folder, {} as vscode.DebugConfiguration)
			);
			assert.strictEqual(connectionRequested, true, 'пустая конфигурация {} должна проходить через resolveInProject');

			const hasPlatform =
				resolveDebugPlatform({} as vscode.DebugConfiguration, undefined, projectPlatformRoots(tmpDir)).platformPath !==
				undefined;
			if (hasPlatform) {
				assert.ok(resolved);
				assert.strictEqual(resolved.type, DEBUG_TYPE);
				assert.strictEqual(resolved.request, 'launch');
				assert.strictEqual(resolved.rootProject, '${workspaceFolder}/cfg/DEMOAI27');
				assert.deepStrictEqual(resolved.extensions, ['${workspaceFolder}/cfe/osn/DEMOAI27.Osn']);
				assert.strictEqual(resolved.debugServerPort, 1550);
				assert.strictEqual(resolved.connectionString, '/Slocalhost\\ib');
			}
		} finally {
			fssync.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('provideDebugConfigurations на Схеме Б (корень и подпроект cfg/DEMOAI27) возвращает launch и attach с CFE', async () => {
		const tmpDir = createSchemeBFixture();
		try {
			const folder: vscode.WorkspaceFolder = {
				uri: vscode.Uri.file(tmpDir),
				name: 'DEMOAI27',
				index: 0,
			};
			const provider = new OnecDebugConfigurationProvoider(runtimeWithLink());

			for (const activeRoot of [tmpDir, path.join(tmpDir, 'cfg', 'DEMOAI27')]) {
				const configs = await runWithProject(activeRoot, () => provider.provideDebugConfigurations(folder));
				assert.strictEqual(configs.length, 2);
				assert.strictEqual(configs[0].request, 'launch');
				assert.strictEqual(configs[0].name, '1C-AGY: Отладка 1С (запуск)');
				assert.strictEqual(configs[1].request, 'attach');
				assert.strictEqual(configs[1].name, '1C-AGY: Отладка 1С (подключение)');
				for (const cfg of configs) {
					assert.strictEqual(cfg.type, DEBUG_TYPE);
					assert.strictEqual(cfg.rootProject, '${workspaceFolder}/cfg/DEMOAI27');
					assert.deepStrictEqual(cfg.extensions, ['${workspaceFolder}/cfe/osn/DEMOAI27.Osn']);
					assert.strictEqual(cfg.debugServerPort, 1550);
					assert.deepStrictEqual(cfg.autoAttachTypes, ['ManagedClient', 'Server']);
				}
			}
		} finally {
			fssync.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('resolveDebugPreLaunchUpdateMode: учитывает config override, настройку и пропускает attach', () => {
		const launch: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'launch', name: 'L' };
		const attach: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'A' };
		assert.strictEqual(resolveDebugPreLaunchUpdateMode(launch, undefined), 'both');
		assert.strictEqual(resolveDebugPreLaunchUpdateMode(launch, 'cfg'), 'cfg');
		assert.strictEqual(resolveDebugPreLaunchUpdateMode(launch, 'off'), 'off');
		assert.strictEqual(
			resolveDebugPreLaunchUpdateMode({ ...launch, updateDevIbBeforeLaunch: 'ext' }, 'off'),
			'ext'
		);
		assert.strictEqual(
			resolveDebugPreLaunchUpdateMode({ ...launch, updateDevIbBeforeLaunch: 'off' }, 'both'),
			'off'
		);
		assert.strictEqual(resolveDebugPreLaunchUpdateMode(attach, 'both'), 'off');
		assert.strictEqual(
			resolveDebugPreLaunchUpdateMode({ ...attach, updateDevIbBeforeLaunch: 'both' }, 'both'),
			'off'
		);
	});
});
