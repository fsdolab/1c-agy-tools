import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { writeBuildFile } from '../../features/serviceFiles/buildFile';
import { HOOKS_DEFAULTS, INFOBASE_LINKS_DEFAULTS } from '../../features/serviceFiles/envDefaults';
import { canRecreateServiceFile, recreatePicksParts, recreateServiceFile } from '../../features/serviceFiles/recreate';

const extensionPath = path.resolve(__dirname, '../../..');

suite('служебные файлы: пересоздание', () => {
	test('пересоздаются файлы, у которых есть шаблон или значения по умолчанию', () => {
		for (const relPath of [
			'.gitignore',
			'.gitattributes',
			'.agt/infobase-links.json',
			'.vscode/launch.json',
			'default.vrd',
			'.env',
			'.env.local',
			'.env.ci',
			'.agt/hooks.json',
			'.agt/pipelines.json',
			'tools/VAParams.json',
			'tools/VAParams.init.json',
			'tools/yaxunit.json',
			'tools/syntax-check-excludes.txt',
		]) {
			assert.strictEqual(canRecreateServiceFile(relPath), true, relPath);
		}
	});

	test('манифест EDT и файл со своим именем без шаблона не пересоздаются', () => {
		for (const relPath of [
			'DT-INF/PROJECT.PMF',
			'.project',
			'vanessaConf.json',
			'tools/syntax-check-exception-file.txt',
			'README.md',
		]) {
			assert.strictEqual(canRecreateServiceFile(relPath), false, relPath);
		}
	});

	test('пайплайны не перезаписываются, а дополняются типовыми цепочками проекта 1С', () => {
		assert.strictEqual(recreatePicksParts('.agt/pipelines.json'), true);
		assert.strictEqual(recreatePicksParts('.agt/hooks.json'), false);
		assert.strictEqual(canRecreateServiceFile('.agt/pipelines.json'), true);
		assert.strictEqual(canRecreateServiceFile('.agt/hooks.json'), true);
	});

	test('пересозданный файл совпадает с созданным', async () => {
		const created = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-created-'));
		const recreated = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-recreated-'));
		try {
			for (const relPath of [
				'tools/VAParams.json',
				'tools/yaxunit.json',
				'tools/syntax-check-excludes.txt',
				'.agt/infobase-links.json',
				'default.vrd',
			]) {
				await writeBuildFile(created, relPath, extensionPath);
				await fs.mkdir(path.dirname(path.join(recreated, relPath)), { recursive: true });
				await fs.writeFile(path.join(recreated, relPath), 'правка человека', 'utf8');
				const written = await recreateServiceFile(recreated, relPath, { extensionPath });
				assert.strictEqual(written, true, relPath);
				assert.strictEqual(
					await fs.readFile(path.join(recreated, relPath), 'utf8'),
					await fs.readFile(path.join(created, relPath), 'utf8'),
					relPath
				);
			}
			assert.deepStrictEqual(
				JSON.parse(await fs.readFile(path.join(recreated, '.agt/infobase-links.json'), 'utf8')),
				INFOBASE_LINKS_DEFAULTS
			);
		} finally {
			await fs.rm(created, { recursive: true, force: true });
			await fs.rm(recreated, { recursive: true, force: true });
		}
	});

	test('хуки пересоздаются значениями по умолчанию', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svc-hooks-'));
		try {
			await fs.mkdir(path.join(root, '.agt'));
			await fs.writeFile(path.join(root, '.agt/hooks.json'), '{"hooks":{}}', 'utf8');
			await recreateServiceFile(root, '.agt/hooks.json', { extensionPath });
			assert.deepStrictEqual(JSON.parse(await fs.readFile(path.join(root, '.agt/hooks.json'), 'utf8')), HOOKS_DEFAULTS);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
