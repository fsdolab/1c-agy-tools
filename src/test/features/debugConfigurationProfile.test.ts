import * as assert from 'node:assert';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { OnecDebugConfigurationProvoider, normalizeDebugConnectionString } from '../../features/debug/debugConfigurations';
import { DEBUG_TYPE } from '../../features/debug/debugConstants';
import type { VRunnerManager } from '../../shared/vrunnerManager';
import { runWithProject } from '../../shared/workspaceProjects';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');
const PROJECT = path.join(EXTENSION_ROOT, 'src', 'test', 'fixtures', 'workspaceScan', 'проект');

/**
 * Профиль запуска из env.json.
 *
 * @param launchReady - Выбранные профиль и окружение есть в проекте
 */
function vrunnerWithProfile(launchReady = true): VRunnerManager {
	return {
		ensureLaunchReady: () => launchReady,
		readActiveProfileSettingSync: (option: string) =>
			option === 'ibconnection' ? '/Slocalhost\\ib' : undefined,
		getActiveV8Version: async () => undefined,
	} as unknown as VRunnerManager;
}

suite('отладка: профиль запуска', () => {
	test('строка подключения читается из активного профиля без определения версии vrunner', async () => {
		const provider = new OnecDebugConfigurationProvoider(vrunnerWithProfile());
		const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

		const resolved = await runWithProject(PROJECT, () => provider.resolveDebugConfiguration(undefined, config));

		assert.strictEqual(resolved?.connectionString, '/Slocalhost\\ib');
	});

	test('без выбранных профиля или окружения отладка не начинается', async () => {
		const provider = new OnecDebugConfigurationProvoider(vrunnerWithProfile(false));
		const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

		const resolved = await runWithProject(PROJECT, () => provider.resolveDebugConfiguration(undefined, config));

		assert.strictEqual(resolved, undefined);
	});

	test('работает без vrunner через connectionString в launch.json или .env', async () => {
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
			const provider = new OnecDebugConfigurationProvoider(vrunnerWithProfile(false));
			const config: vscode.DebugConfiguration = { type: DEBUG_TYPE, request: 'attach', name: 'Отладка' };

			const resolved = await runWithProject(tmpDir, () => provider.resolveDebugConfiguration(undefined, config));

			assert.strictEqual(resolved?.connectionString, '/S 127.0.0.1\\MyBase');
			assert.strictEqual(resolved?.user, 'admin');
			assert.strictEqual(resolved?.password, 'secret');
		} finally {
			fssync.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
