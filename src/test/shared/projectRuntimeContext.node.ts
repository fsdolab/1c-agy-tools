import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { infobaseSecretKey } from '../../shared/infobaseLinksContract';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';
import { BUILD_SUBDIRS, DEFAULT_PATHS } from '../../shared/runtime/conventions';

type ConfigStore = Map<string, unknown>;

const mockState = {
	folders: [] as Array<{ name: string; uri: { scheme: string; fsPath: string; toString: () => string } }>,
	config: new Map<string, unknown>() as ConfigStore,
	warnings: [] as Array<{ message: string; items: string[] }>,
	nextWarningChoice: undefined as string | undefined,
	executedCommands: [] as Array<{ command: string; args: unknown[] }>,
};

class MockEventEmitter<T> {
	private listeners = new Set<(e: T) => void>();
	public readonly event = (listener: (e: T) => void) => {
		this.listeners.add(listener);
		return { dispose: () => this.listeners.delete(listener) };
	};
	public fire(data: T): void {
		for (const listener of [...this.listeners]) {
			listener(data);
		}
	}
	public dispose(): void {
		this.listeners.clear();
	}
}

function makeUri(fsPath: string) {
	const normalized = fsPath.replace(/\\/g, '/');
	return {
		scheme: 'file',
		fsPath,
		path: normalized,
		toString: () => `file://${normalized.startsWith('/') ? '' : '/'}${normalized}`,
	};
}

const mockVscode = {
	Uri: { file: makeUri },
	EventEmitter: MockEventEmitter,
	Disposable: {
		from: (...items: Array<{ dispose?: () => void }>) => ({
			dispose: () => {
				for (const item of items) {
					item.dispose?.();
				}
			},
		}),
	},
	workspace: {
		get workspaceFolders() {
			return mockState.folders;
		},
		getConfiguration(section?: string) {
			return {
				get<T>(key: string, defaultValue?: T): T {
					const fullKey = section ? `${section}.${key}` : key;
					if (mockState.config.has(fullKey)) {
						return mockState.config.get(fullKey) as T;
					}
					if (mockState.config.has(key)) {
						return mockState.config.get(key) as T;
					}
					return defaultValue as T;
				},
			};
		},
	},
	window: {
		createOutputChannel() {
			return {
				trace() {},
				debug() {},
				info() {},
				warn() {},
				error() {},
				appendLine() {},
				append() {},
				show() {},
				dispose() {},
			};
		},
		showWarningMessage(message: string, ...items: string[]) {
			mockState.warnings.push({ message, items });
			return Promise.resolve(mockState.nextWarningChoice);
		},
	},
	commands: {
		executeCommand(command: string, ...args: unknown[]) {
			mockState.executedCommands.push({ command, args });
			return Promise.resolve(undefined);
		},
	},
};

const nodeModule = Module as unknown as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = nodeModule._load;
nodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean) {
	if (request === 'vscode') {
		return mockVscode;
	}
	return originalLoad.call(this, request, parent, isMain);
};

const { ProjectRuntimeContext } = require('../../shared/projectRuntimeContext') as typeof import('../../shared/projectRuntimeContext');

class MemoryMemento {
	private readonly values = new Map<string, unknown>();
	keys(): readonly string[] {
		return [...this.values.keys()];
	}
	get<T>(key: string, defaultValue?: T): T | undefined {
		return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
	}
	update(key: string, value: unknown): Thenable<void> {
		if (value === undefined) {
			this.values.delete(key);
		} else {
			this.values.set(key, value);
		}
		return Promise.resolve();
	}
}

class MemorySecretStorage {
	private readonly values = new Map<string, string>();
	get(key: string): Thenable<string | undefined> {
		return Promise.resolve(this.values.get(key));
	}
	store(key: string, value: string): Thenable<void> {
		this.values.set(key, value);
		return Promise.resolve();
	}
	delete(key: string): Thenable<void> {
		this.values.delete(key);
		return Promise.resolve();
	}
}

function createMockExtensionContext(extensionPath: string) {
	return {
		extensionPath,
		workspaceState: new MemoryMemento(),
		secrets: new MemorySecretStorage(),
	} as unknown as import('vscode').ExtensionContext;
}

describe('ProjectRuntimeContext', () => {
	let tempDir: string;
	let extContext: import('vscode').ExtensionContext;

	beforeEach(() => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-runtime-ctx-'));
		mockState.folders = [{ name: 'proj', uri: makeUri(tempDir) }];
		mockState.config.clear();
		mockState.warnings = [];
		mockState.nextWarningChoice = undefined;
		mockState.executedCommands = [];
		ProjectRuntimeContext.resetForTests();
		extContext = createMockExtensionContext(path.join(tempDir, '_ext'));
	});

	afterEach(() => {
		ProjectRuntimeContext.resetForTests();
		fs.rmSync(tempDir, { recursive: true, force: true });
	});

	it('resolves project paths from configuration and pathDefaults', () => {
		const runtime = ProjectRuntimeContext.getInstance(extContext);
		assert.equal(runtime.getExtensionPath(), path.join(tempDir, '_ext'));
		assert.equal(runtime.getOutPath(), DEFAULT_PATHS.out);
		assert.equal(runtime.getDistPath(), `${DEFAULT_PATHS.out}/${BUILD_SUBDIRS.dist}`);
		assert.equal(runtime.getStagingPath(), `${DEFAULT_PATHS.out}/${BUILD_SUBDIRS.staging}`);
		assert.equal(runtime.getBuildSubdirPath('cfe'), `${DEFAULT_PATHS.out}/${BUILD_SUBDIRS.cfe}`);
		assert.equal(runtime.getCfPath(), DEFAULT_PATHS.cf);
		assert.equal(runtime.getCfePath(), DEFAULT_PATHS.cfe);
		assert.equal(runtime.getEpfPath(), DEFAULT_PATHS.epf);
		assert.equal(runtime.getErfPath(), DEFAULT_PATHS.erf);
		assert.equal(runtime.getAllurePath(), 'allure');
		assert.equal(runtime.shouldUseTasks(), true);

		mockState.config.set('1c-agy-tools.path.out', 'custom/out');
		mockState.config.set('1c-agy-tools.components.path.allure', 'C:\\tools\\allure.bat');
		mockState.config.set('1c-agy-tools.execution.useTasks', false);
		assert.equal(runtime.getOutPath(), 'custom/out');
		assert.equal(runtime.getDistPath(), 'custom/out/dist');
		assert.equal(runtime.getAllurePath(), 'C:\\tools\\allure.bat');
		assert.equal(runtime.shouldUseTasks(), false);
	});

	it('discovers .env environments, layers variables, and tracks active environment', async () => {
		fs.writeFileSync(path.join(tempDir, '.env'), 'FOO=base\nCOMMON=1\n', 'utf8');
		fs.writeFileSync(path.join(tempDir, '.env.local'), 'LOCAL_ONLY=yes\n', 'utf8');
		fs.writeFileSync(path.join(tempDir, '.env.dev'), 'FOO=dev\nDEV_ONLY=2\n', 'utf8');
		fs.writeFileSync(path.join(tempDir, '.env.dev.local'), 'FOO=dev-local\n', 'utf8');
		fs.writeFileSync(path.join(tempDir, '.env.example'), 'IGNORED=1\n', 'utf8');

		const runtime = ProjectRuntimeContext.getInstance(extContext);
		await runtime.runWithProjectRoot(tempDir, async () => {
			assert.equal(runtime.getWorkspaceRoot()?.toLowerCase(), path.resolve(tempDir).toLowerCase());
			assert.equal(runtime.getWorkspaceUri()?.fsPath.toLowerCase(), path.resolve(tempDir).toLowerCase());

			const envs = runtime.discoverEnvironments();
			assert.deepEqual(envs, [{ id: 'dev', files: ['.env.dev', '.env.dev.local'] }]);
			assert.deepEqual(runtime.discoverEnvFiles(), ['.env', '.env.local', '.env.dev', '.env.dev.local']);

			const events: Array<string | undefined> = [];
			let stateChanges = 0;
			runtime.onDidChangeActiveEnvironment((id) => events.push(id));
			runtime.onDidChangeRuntimeState(() => {
				stateChanges += 1;
			});

			const baseEnv = runtime.activeEnvironment();
			assert.equal(baseEnv.id, undefined);
			assert.equal(baseEnv.variables.FOO, 'base');
			assert.equal(baseEnv.variables.LOCAL_ONLY, 'yes');
			assert.deepEqual(baseEnv.files, ['.env', '.env.local']);

			await runtime.setActiveEnvironmentId('dev');
			assert.deepEqual(events, ['dev']);
			assert.equal(stateChanges, 1);
			assert.equal(runtime.getActiveEnvironmentId(), 'dev');
			assert.equal(runtime.environmentProblem(), undefined);
			assert.equal(runtime.ensureEnvironmentReady(), true);

			const devEnv = runtime.activeEnvironment();
			assert.equal(devEnv.variables.FOO, 'dev-local');
			assert.equal(devEnv.variables.COMMON, '1');
			assert.equal(devEnv.variables.DEV_ONLY, '2');
			assert.equal(runtime.launchEnv({ EXTRA: 'ok' }).FOO, 'dev-local');
			assert.equal(runtime.launchEnv({ EXTRA: 'ok' }).EXTRA, 'ok');

			await runtime.setActiveEnvironmentId('missing');
			assert.match(runtime.environmentProblem() ?? '', /missing/);
			assert.equal(runtime.ensureLaunchReady(), false);
			assert.equal(mockState.warnings.length, 1);
		});
	});

	it('prioritizes .agt/infobase-links.json + SecretStorage over .env and always returns {user, password}', async () => {
		const runtime = ProjectRuntimeContext.getInstance(extContext);

		// Empty project: getIbCredentials still returns non-undefined { user: '', password: '' }
		const emptyCreds = await runtime.getIbCredentials(tempDir);
		assert.deepEqual(emptyCreds, { user: '', password: '' });
		assert.equal(await runtime.getIbConnectionValue(tempDir), undefined);
		assert.equal(runtime.getIbConnectionValueSync(tempDir), undefined);

		// Fallback to .env DEV_IB_*
		fs.writeFileSync(
			path.join(tempDir, '.env'),
			[
				'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
				'DEV_IB_USER=EnvUser',
				'DEV_IB_PASSWORD=EnvPassword',
				'ONEC_VERSION=8.3.27.1936',
			].join('\n'),
			'utf8'
		);
		assert.equal(runtime.getIbConnectionValueSync(tempDir), 'Srvr="127.0.0.1";Ref="DEMOAI27";');
		assert.equal(await runtime.getIbConnectionValue(tempDir), 'Srvr="127.0.0.1";Ref="DEMOAI27";');
		assert.deepEqual(await runtime.getIbCredentials(tempDir), {
			user: 'EnvUser',
			password: 'EnvPassword',
		});

		// .agt/infobase-links.json + SecretStorage overrides .env
		const linkPath = path.join(tempDir, AGT_INFOBASE_LINKS_REL_PATH);
		fs.mkdirSync(path.dirname(linkPath), { recursive: true });
		fs.writeFileSync(
			linkPath,
			JSON.stringify(
				{
					version: 1,
					defaultLinkId: 'link-dev',
					links: [
						{
							id: 'link-other',
							name: 'Other',
							connect: 'File="C:\\Bases\\Other";',
							ibUser: 'OtherUser',
						},
						{
							id: 'link-dev',
							name: 'DEMOAI27_LINK',
							connect: 'Srvr="127.0.0.1";Ref="DEMOAI27_LINK";',
							ibUser: 'LinkUser',
							platformVersion: '8.3.27.2214',
							isDefault: true,
						},
					],
				},
				null,
				2
			),
			'utf8'
		);
		await extContext.secrets.store(infobaseSecretKey('link-dev'), 'SecretStoragePass!');

		const defaultLink = await runtime.getDefaultInfobaseLink(tempDir);
		assert.equal(defaultLink?.id, 'link-dev');
		assert.equal(runtime.getIbConnectionValueSync(tempDir), 'Srvr="127.0.0.1";Ref="DEMOAI27_LINK";');
		assert.equal(await runtime.getIbConnectionValue(tempDir), 'Srvr="127.0.0.1";Ref="DEMOAI27_LINK";');
		assert.deepEqual(await runtime.getIbCredentials(tempDir), {
			user: 'LinkUser',
			password: 'SecretStoragePass!',
		});

		await runtime.runWithProjectRoot(tempDir, async () => {
			assert.equal(runtime.getEffectivePlatformVersion(), '8.3.27.2214');
			assert.equal(await runtime.getActiveV8Version(), '8.3.27.1936');
			const summary = runtime.launchSummary();
			assert.equal(summary.infobaseName, 'DEMOAI27_LINK');
			assert.equal(summary.connect, 'Srvr="127.0.0.1";Ref="DEMOAI27_LINK";');
			assert.deepEqual(summary.envFiles, ['.env']);
		});
	});

	it('blocks DEMOAI27-STR and SYNC_IB_CONNECTION via assertSafeInfobaseOperation', async () => {
		const runtime = ProjectRuntimeContext.getInstance(extContext);

		fs.writeFileSync(
			path.join(tempDir, '.env'),
			'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27-STR";\n',
			'utf8'
		);
		assert.throws(() => runtime.getIbConnectionValueSync(tempDir), /STR/i);
		await assert.rejects(() => runtime.getIbConnectionValue(tempDir), /STR/i);

		fs.writeFileSync(
			path.join(tempDir, '.env'),
			[
				'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="CustomSyncBase";',
				'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="CustomSyncBase";',
			].join('\n'),
			'utf8'
		);
		assert.throws(() => runtime.getIbConnectionValueSync(tempDir), /SYNC_IB_CONNECTION/i);
		await assert.rejects(() => runtime.getIbCredentials(tempDir), /SYNC_IB_CONNECTION/i);

		const linkPath = path.join(tempDir, AGT_INFOBASE_LINKS_REL_PATH);
		fs.mkdirSync(path.dirname(linkPath), { recursive: true });
		fs.writeFileSync(
			linkPath,
			JSON.stringify({
				version: 1,
				defaultLinkId: 'bad',
				links: [{ id: 'bad', name: 'Bad', connect: '/S 127.0.0.1\\DEMOAI27-STR', isDefault: true }],
			}),
			'utf8'
		);
		await assert.rejects(() => runtime.getDefaultInfobaseLink(tempDir), /STR/i);
	});
});
