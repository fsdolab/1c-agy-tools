import * as assert from 'node:assert';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { createExtensionApi, hasEdtWorkspaceMarkersInRoots } from '../../app/extensionLifecycle';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');

suite('app lifecycle (M7.4)', () => {
	test('hasEdtWorkspaceMarkersInRoots распознаёт маркеры EDT, Конфигуратора, Схемы Б и .env', async () => {
		const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'agy-m74-markers-'));
		try {
			const emptyDir = path.join(base, 'empty');
			await fsp.mkdir(emptyDir, { recursive: true });
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([emptyDir]), false);

			// Схема Б: нужны оба каталога cfg и cfe
			const onlyCfg = path.join(base, 'only-cfg');
			await fsp.mkdir(path.join(onlyCfg, 'cfg'), { recursive: true });
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([onlyCfg]), false);

			const schemeB = path.join(base, 'scheme-b');
			await fsp.mkdir(path.join(schemeB, 'cfg'), { recursive: true });
			await fsp.mkdir(path.join(schemeB, 'cfe'), { recursive: true });
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([schemeB]), true);

			// EDT src/Configuration/Configuration.mdo
			const edtDir = path.join(base, 'edt');
			await fsp.mkdir(path.join(edtDir, 'src', 'Configuration'), { recursive: true });
			await fsp.writeFile(path.join(edtDir, 'src', 'Configuration', 'Configuration.mdo'), '<mdo/>', 'utf8');
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([edtDir]), true);

			// .env без 1С-переменных vs с EDT_PROJECT_SRC
			const envEmpty = path.join(base, 'env-other');
			await fsp.mkdir(envEmpty, { recursive: true });
			await fsp.writeFile(path.join(envEmpty, '.env'), 'FOO=bar\n', 'utf8');
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([envEmpty]), false);

			const env1c = path.join(base, 'env-1c');
			await fsp.mkdir(env1c, { recursive: true });
			await fsp.writeFile(path.join(env1c, '.env'), 'EDT_PROJECT_SRC=./src\n', 'utf8');
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([env1c]), true);

			// .agt/infobase-links.json
			const linksDir = path.join(base, 'links');
			await fsp.mkdir(path.join(linksDir, '.agt'), { recursive: true });
			await fsp.writeFile(path.join(linksDir, '.agt', 'infobase-links.json'), '{}', 'utf8');
			assert.strictEqual(await hasEdtWorkspaceMarkersInRoots([linksDir]), true);
		} finally {
			await fsp.rm(base, { recursive: true, force: true });
		}
	});

	test('createExtensionApi сохраняет обратную совместимость getMcpWindow', async () => {
		const api = createExtensionApi();
		assert.strictEqual(await api.getMcpWindow(), undefined);
	});

	test('extensionLifecycle.ts и extensionHost.ts не используют sync_fs и откладывают тяжёлый прогрев с isDeactivated', async () => {
		const lifecycleSrc = await fsp.readFile(
			path.join(EXTENSION_ROOT, 'src', 'app', 'extensionLifecycle.ts'),
			'utf8'
		);
		const bootstrapSrc = await fsp.readFile(
			path.join(EXTENSION_ROOT, 'src', 'app', 'extensionHost.ts'),
			'utf8'
		);

		for (const [name, src] of [
			['extensionLifecycle.ts', lifecycleSrc],
			['extensionHost.ts', bootstrapSrc],
		] as const) {
			assert.ok(!/from\s+['"]node:fs['"]/.test(src), `${name} не должен импортировать sync node:fs`);
			assert.ok(!/Sync\s*\(/.test(src), `${name} не должен вызывать синхронные *Sync API`);
		}

		assert.ok(bootstrapSrc.includes('isDeactivated'), 'extensionHost.ts должен содержать guard isDeactivated');
		assert.ok(
			bootstrapSrc.includes('критическая фаза активации за'),
			'extensionHost.ts должен логировать время критической фазы'
		);
		assert.ok(
			!/await\s+tryLoadBslProEngine/.test(bootstrapSrc),
			'extensionHost.ts не должен блокировать критическую фазу ожиданием tryLoadBslProEngine'
		);
	});
});
