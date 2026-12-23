import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { isExcludedFromLayout, setLayoutExclusions } from '../../shared/projectLayout';

suite('папка хоста vscode-test', () => {
	const repository = path.resolve(__dirname, '../../..');

	teardown(() => {
		setLayoutExclusions(() => []);
	});

	test('каталоги фикстур с конфигурациями 1С исключены из обхода папки хоста', () => {
		const settings = parseJsonc(fs.readFileSync(path.join(repository, '.vscode', 'settings.json'), 'utf8')) as Record<string, unknown>;
		const exclude = settings['1c-agy-tools.artifacts.exclude'];
		assert.ok(Array.isArray(exclude));
		setLayoutExclusions(() => exclude as string[]);

		const fixtures = path.join(repository, 'src', 'test', 'fixtures');
		const projects = fs
			.readdirSync(fixtures, { recursive: true, encoding: 'utf8' })
			.filter((entry) => path.basename(entry) === 'Configuration.xml' || path.basename(entry) === 'Configuration.mdo')
			.map((entry) => path.dirname(path.join(fixtures, entry)));

		assert.ok(projects.length > 0);
		assert.deepStrictEqual(projects.filter((dir) => !isExcludedFromLayout(repository, dir)), []);
	});
});
