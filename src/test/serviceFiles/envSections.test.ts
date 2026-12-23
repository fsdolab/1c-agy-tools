import * as assert from 'node:assert';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEBUG_TYPE } from '../../features/debug/debugConstants';
import {
	LAUNCH_OPTIONAL_CONFIGURATIONS,
	mergeLaunchConfigurations,
} from '../../features/serviceFiles/envSections';
import { buildInfobaseLinksJson, buildVscodeLaunchJson } from '../../features/serviceFiles/envJsonBuilder';
import { INFOBASE_LINKS_DEFAULTS, VSCODE_LAUNCH_DEFAULTS } from '../../features/serviceFiles/envDefaults';

suite('serviceFiles/envSections', () => {
	test('без выбора — конфигурации пусты', () => {
		const result = mergeLaunchConfigurations({ version: '0.2.0', configurations: [] }, []);
		assert.strictEqual(result.version, '0.2.0');
		assert.deepStrictEqual(result.configurations, []);
	});

	test('выбранные конфигурации добавляются без дублирования и не мутируют базу', () => {
		const base = {
			version: '0.2.0',
			configurations: [{ ...LAUNCH_OPTIONAL_CONFIGURATIONS[0].configuration }],
		};
		const result = mergeLaunchConfigurations(base, ['thinClient', 'webClient']);
		assert.strictEqual(base.configurations.length, 1);
		assert.strictEqual(result.configurations.length, 2);
		assert.strictEqual(result.configurations[1].request, 'attach');
	});

	test('неизвестные id игнорируются', () => {
		const result = mergeLaunchConfigurations({ version: '0.2.0', configurations: [] }, ['unknown']);
		assert.deepStrictEqual(result.configurations, []);
	});

	test('buildInfobaseLinksJson и buildVscodeLaunchJson(true) возвращают валидный JSON по умолчанию', async () => {
		assert.deepStrictEqual(JSON.parse(buildInfobaseLinksJson()), INFOBASE_LINKS_DEFAULTS);
		const launchText = await buildVscodeLaunchJson(true);
		assert.ok(launchText);
		const parsed = JSON.parse(launchText) as { version: string; configurations: Record<string, unknown>[] };
		assert.strictEqual(parsed.version, VSCODE_LAUNCH_DEFAULTS.version);
		assert.strictEqual(parsed.configurations.length, LAUNCH_OPTIONAL_CONFIGURATIONS.length);
		assert.strictEqual(VSCODE_LAUNCH_DEFAULTS.configurations[0].name, '1C-AGY: Отладка 1С (запуск)');
		assert.strictEqual(LAUNCH_OPTIONAL_CONFIGURATIONS[0].configuration.name, '1C-AGY: Отладка 1С (запуск)');
		assert.strictEqual(LAUNCH_OPTIONAL_CONFIGURATIONS[1].configuration.name, '1C-AGY: Отладка 1С (подключение)');
	});

	test('шаблоны launch.json используют тип отладчика 1c-agy-tools и актуальные атрибуты без устаревших полей', async () => {
		const launchText = await buildVscodeLaunchJson(true);
		assert.ok(launchText);
		const parsed = JSON.parse(launchText) as { version: string; configurations: Record<string, unknown>[] };
		const allConfigs: Record<string, unknown>[] = [
			...VSCODE_LAUNCH_DEFAULTS.configurations,
			...LAUNCH_OPTIONAL_CONFIGURATIONS.map((option) => option.configuration),
			...parsed.configurations,
		];
		for (const cfg of allConfigs) {
			assert.strictEqual(cfg.type, '1c-agy-tools');
			assert.strictEqual(cfg.type, DEBUG_TYPE);
			assert.strictEqual(typeof cfg.rootProject, 'string');
			assert.ok((cfg.rootProject as string).length > 0);
			assert.strictEqual(typeof cfg.debugServerHost, 'string');
			assert.ok((cfg.debugServerHost as string).length > 0);
			assert.strictEqual(typeof cfg.debugServerPort, 'number');
			assert.ok(Array.isArray(cfg.autoAttachTypes));
			assert.ok((cfg.autoAttachTypes as unknown[]).length > 0);
			assert.strictEqual('clientType' in cfg, false);
			assert.strictEqual('debugServerAddress' in cfg, false);
		}
	});

	test('buildVscodeLaunchJson подставляет rootProject и extensions для Схемы Б', async () => {
		const tmpDir = fssync.mkdtempSync(path.join(os.tmpdir(), 'svc-schemeb-'));
		try {
			const cfgDir = path.join(tmpDir, 'cfg', 'DEMOAI27');
			fssync.mkdirSync(path.join(cfgDir, 'src', 'Configuration'), { recursive: true });
			fssync.mkdirSync(path.join(cfgDir, 'DT-INF'), { recursive: true });
			fssync.writeFileSync(
				path.join(cfgDir, '.project'),
				'<projectDescription><name>DEMOAI27</name><natures><nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature></natures></projectDescription>',
				'utf8'
			);
			fssync.writeFileSync(
				path.join(cfgDir, 'DT-INF', 'PROJECT.PMF'),
				'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\n',
				'utf8'
			);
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

			const launchText = await buildVscodeLaunchJson(true, tmpDir);
			assert.ok(launchText);
			const parsed = JSON.parse(launchText) as { version: string; configurations: Record<string, unknown>[] };
			assert.strictEqual(parsed.configurations.length, LAUNCH_OPTIONAL_CONFIGURATIONS.length);
			for (const cfg of parsed.configurations) {
				assert.strictEqual(cfg.type, DEBUG_TYPE);
				assert.strictEqual(cfg.rootProject, '${workspaceFolder}/cfg/DEMOAI27');
				assert.deepStrictEqual(cfg.extensions, ['${workspaceFolder}/cfe/osn/DEMOAI27.Osn']);
			}
		} finally {
			fssync.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
