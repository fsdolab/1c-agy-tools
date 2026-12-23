import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	AGY_ENV_KEYS,
	MCP_PYTHON_PACKAGE_SPEC,
	generateIgnoreFileContent,
	getVenvPythonPath,
	installBundledAgyPlugin,
	parseAndMergeDotEnv,
	resolveAntigravityPluginDir,
	resolvePythonVenvPackages,
	writeActiveProjectEnvPointer,
} from '../../features/agy/agyCore';

test('parseAndMergeDotEnv: сохраняет комментарии, обновляет ключи с цифрой в начале и экранирует пробелы', () => {
	assert.ok(AGY_ENV_KEYS.includes('DEV_IB_CONNECTION'));
	assert.ok(AGY_ENV_KEYS.includes('RUNTIME_1C_ALLOWED_DBS'));
	assert.ok(AGY_ENV_KEYS.includes('RUNTIME_1C_EDT_PERSISTENT'));

	const existing = [
		'# Комментарий',
		'PROJECT_PREFIX=старый',
		'1C_KB_ROOT=./old_kb',
		'CUSTOM_KEEP=1',
		'',
	].join('\n');

	const merged = parseAndMergeDotEnv(existing, {
		PROJECT_PREFIX: 'app_',
		'1C_KB_ROOT': './Knowledge Base',
		PGPASSWORD: 'secret#pass',
	});

	assert.ok(merged.includes('# Комментарий'));
	assert.ok(merged.includes('PROJECT_PREFIX=app_'));
	assert.ok(merged.includes('1C_KB_ROOT="./Knowledge Base"'));
	assert.ok(merged.includes('CUSTOM_KEEP=1'));
	assert.ok(merged.includes('PGPASSWORD="secret#pass"'));
});

test('generateIgnoreFileContent, getVenvPythonPath и resolveAntigravityPluginDir кроссплатформенны', () => {
	const ignore = generateIgnoreFileContent('app_', './MyCfg/src', './MyCfg/docs/metadata');
	assert.ok(ignore.includes('MyCfg/src/Catalogs/**'));
	assert.ok(ignore.includes('!MyCfg/src/**/*app_*'));
	assert.ok(ignore.includes('!MyCfg/docs/metadata/**'));
	assert.ok(ignore.includes('.agt/edt-mcp-workspace/**'));
	assert.ok(ignore.includes('.agt/locks/**'));
	assert.ok(ignore.includes('.agt/reports/**'));

	assert.strictEqual(getVenvPythonPath('C:\\venv', 'win32'), path.win32.join('C:\\venv', 'Scripts', 'python.exe'));
	assert.strictEqual(getVenvPythonPath('/opt/venv', 'linux'), path.posix.join('/opt/venv', 'bin', 'python'));
	assert.strictEqual(
		resolveAntigravityPluginDir('/home/user'),
		path.join('/home/user', '.gemini', 'config', 'plugins', '1c-agy-plugin')
	);
});

test('installBundledAgyPlugin: копирует файлы плагина и обновляет mcp_config.json', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-install-'));
	try {
		const bundled = path.join(tmp, 'src-plugin');
		const target = path.join(tmp, 'target-plugin');
		await fs.mkdir(path.join(bundled, 'scripts'), { recursive: true });
		await fs.writeFile(path.join(bundled, 'plugin.json'), '{"name":"1c-agy-plugin"}', 'utf8');
		await fs.writeFile(path.join(bundled, 'scripts', 'mcp_pgvector_server.py'), '# mcp', 'utf8');
		await fs.writeFile(
			path.join(bundled, 'mcp_config.json'),
			JSON.stringify({ mcpServers: { rag_1c: { command: 'python', args: [] } } }),
			'utf8'
		);

		const venvPy = '/custom/.venv/bin/python';
		const envFile = path.join(tmp, '.env');
		const res = await installBundledAgyPlugin(bundled, target, {
			venvPythonPath: venvPy,
			projectEnvFile: envFile,
		});

		assert.strictEqual(res.installedFiles, 3);
		const cfg = JSON.parse(await fs.readFile(res.mcpConfigPath, 'utf8')) as {
			mcpServers: {
				rag_1c: { command: string; args: string[]; env: Record<string, string> };
				data_1c: { command: string; args: string[]; env: Record<string, string> };
				techlog_ch: { command: string; args: string[]; env: Record<string, string> };
				runtime_1c: { command: string; args: string[]; env: Record<string, string> };
			};
		};
		assert.strictEqual(cfg.mcpServers.rag_1c.command, venvPy);
		assert.strictEqual(cfg.mcpServers.rag_1c.args[0], path.join(target, 'scripts', 'mcp_pgvector_server.py'));
		assert.strictEqual(cfg.mcpServers.rag_1c.env.AGY_PROJECT_ENV, envFile);
		assert.strictEqual(cfg.mcpServers.data_1c.args[0], path.join(target, 'scripts', 'mcp_1c_data_server.py'));
		assert.strictEqual(cfg.mcpServers.techlog_ch.command, venvPy);
		assert.strictEqual(cfg.mcpServers.techlog_ch.args[0], path.join(target, 'scripts', 'mcp_techlog_ch_server.py'));
		assert.strictEqual(cfg.mcpServers.techlog_ch.env.AGY_PROJECT_ENV, envFile);
		assert.strictEqual(cfg.mcpServers.runtime_1c.args[0], path.join(target, 'scripts', 'mcp_1c_runtime_server.py'));
		assert.deepStrictEqual(res.registeredMcpServers, ['rag_1c', 'data_1c', 'techlog_ch', 'runtime_1c']);
		assert.deepStrictEqual(res.skippedMcpServers, []);

		// Повторная установка с отключёнными опциональными MCP удаляет их из mcp_config.json
		const resFiltered = await installBundledAgyPlugin(bundled, target, {
			venvPythonPath: venvPy,
			projectEnvFile: envFile,
			enabledMcpServers: { rag_1c: true, data_1c: false, techlog_ch: false, runtime_1c: false },
		});
		const cfgFiltered = JSON.parse(await fs.readFile(resFiltered.mcpConfigPath, 'utf8')) as {
			mcpServers: Record<string, unknown>;
		};
		assert.ok('rag_1c' in cfgFiltered.mcpServers);
		assert.ok(!('data_1c' in cfgFiltered.mcpServers));
		assert.ok(!('techlog_ch' in cfgFiltered.mcpServers));
		assert.ok(!('runtime_1c' in cfgFiltered.mcpServers));
		assert.deepStrictEqual(resFiltered.registeredMcpServers, ['rag_1c']);
		assert.deepStrictEqual(resFiltered.skippedMcpServers, ['data_1c', 'techlog_ch', 'runtime_1c']);

		// Повторная установка без projectEnvFile удаляет устаревший AGY_PROJECT_ENV (изоляция нескольких проектов)
		await installBundledAgyPlugin(bundled, target, {
			venvPythonPath: venvPy,
		});
		const cfgClean = JSON.parse(await fs.readFile(res.mcpConfigPath, 'utf8')) as {
			mcpServers: Record<string, { env: Record<string, string> }>;
		};
		for (const key of ['rag_1c', 'data_1c', 'techlog_ch', 'runtime_1c']) {
			assert.strictEqual(cfgClean.mcpServers[key].env.AGY_PROJECT_ENV, undefined);
		}
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});

test('resolvePythonVenvPackages: модульный состав пакетов и фиксация mcp>=1.2,<3', () => {
	assert.strictEqual(MCP_PYTHON_PACKAGE_SPEC, 'mcp>=1.2,<3');
	assert.deepStrictEqual(resolvePythonVenvPackages(), ['mcp>=1.2,<3']);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ techlogCh: true, runtime: true }),
		['mcp>=1.2,<3']
	);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ dataConnector: true, dataAnonymizeNer: false }),
		['mcp>=1.2,<3']
	);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ dataConnector: true, dataAnonymizeNer: true }),
		['mcp>=1.2,<3', 'natasha']
	);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ dataConnector: false, dataAnonymizeNer: true }),
		['mcp>=1.2,<3']
	);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ rag: true }),
		['mcp>=1.2,<3', 'psycopg2-binary', 'sentence-transformers']
	);
	assert.deepStrictEqual(
		resolvePythonVenvPackages({ rag: true, dataConnector: true, dataAnonymizeNer: true, techlogCh: true, runtime: true }),
		['mcp>=1.2,<3', 'psycopg2-binary', 'sentence-transformers', 'natasha']
	);
});

test('writeActiveProjectEnvPointer: пишет JSON только при наличии .env в корне проекта', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-ptr-'));
	try {
		const pointer = path.join(tmp, 'state', 'active-project-env.json');
		const emptyDir = path.join(tmp, 'no-env');
		await fs.mkdir(emptyDir, { recursive: true });
		assert.strictEqual(await writeActiveProjectEnvPointer(emptyDir, pointer), false);

		const projectDir = path.join(tmp, 'with-env');
		await fs.mkdir(projectDir, { recursive: true });
		await fs.writeFile(path.join(projectDir, '.env'), 'TECHLOG_CH_URL=http://127.0.0.1:8123\n', 'utf8');
		assert.strictEqual(await writeActiveProjectEnvPointer(projectDir, pointer), true);

		const saved = JSON.parse(await fs.readFile(pointer, 'utf8')) as {
			workspaceRoot: string;
			envPath: string;
			updatedAt: string;
		};
		assert.strictEqual(saved.workspaceRoot, path.resolve(projectDir));
		assert.strictEqual(saved.envPath, path.resolve(path.join(projectDir, '.env')));
		assert.ok(typeof saved.updatedAt === 'string' && saved.updatedAt.length > 0);
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});
