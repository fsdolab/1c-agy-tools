import * as assert from 'node:assert';
import {
	classifyServiceFile,
	discoverServiceFiles,
	environmentFileRows,
	pathIsNotable,
	rowsOf,
	sortServiceRows,
} from '../../features/serviceFiles/serviceFilesCatalog';

suite('служебные файлы: поиск по имени', () => {
	test('узнаёт файлы сборки и не заходит в исходники и каталоги сборки', () => {
		assert.strictEqual(classifyServiceFile('tools/VAParams.ci.json'), 'vanessa');
		assert.strictEqual(classifyServiceFile('ci/VAParams.json'), 'vanessa');
		assert.strictEqual(classifyServiceFile('src/cfe/tools/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('node_modules/x/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('build/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('.git/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('.metadata/VAParams.json'), undefined);
	});

	test('опознаёт нативные файлы EDT/AGY: .agt/*, launch.json, PROJECT.PMF, .project, default.vrd', () => {
		assert.strictEqual(classifyServiceFile('.agt/infobase-links.json'), 'infobaseLinks');
		assert.strictEqual(classifyServiceFile('.agt/hooks.json'), 'hooks');
		assert.strictEqual(classifyServiceFile('.agt/pipelines.json'), 'pipelines');
		assert.strictEqual(classifyServiceFile('.vscode/launch.json'), 'vscodeLaunch');
		assert.strictEqual(classifyServiceFile('DT-INF/PROJECT.PMF'), 'edtProject');
		assert.strictEqual(classifyServiceFile('cfg/DT-INF/PROJECT.PMF'), 'edtProject');
		assert.strictEqual(classifyServiceFile('.project'), 'edtProject');
		assert.strictEqual(classifyServiceFile('default.vrd'), 'defaultVrd');
		assert.strictEqual(classifyServiceFile('publish/default.vrd'), 'defaultVrd');
		assert.strictEqual(pathIsNotable('infobaseLinks', '.agt/infobase-links.json'), false);
		assert.strictEqual(pathIsNotable('vscodeLaunch', '.vscode/launch.json'), false);
		assert.strictEqual(pathIsNotable('edtProject', 'DT-INF/PROJECT.PMF'), false);
		assert.strictEqual(pathIsNotable('edtProject', 'cfg/DT-INF/PROJECT.PMF'), true);
		assert.strictEqual(pathIsNotable('defaultVrd', 'default.vrd'), false);
		assert.strictEqual(pathIsNotable('defaultVrd', 'publish/default.vrd'), true);
	});

	test('окружение только в корне, образцы .env пропускаются', () => {
		assert.strictEqual(classifyServiceFile('.env'), 'environment');
		assert.strictEqual(classifyServiceFile('.env.ci'), 'environment');
		assert.strictEqual(classifyServiceFile('.env.local'), 'environment');
		assert.strictEqual(classifyServiceFile('.env.example'), undefined);
		assert.strictEqual(classifyServiceFile('tools/.env.ci'), undefined);
	});

	test('окружение показывает общий и личный файлы, личную половину именованного прячет', () => {
		const rows = sortServiceRows(environmentFileRows(discoverServiceFiles(['.env.ci', '.env.ci.local', '.env.local'])));
		assert.deepStrictEqual(rows.map((row) => `${row.relPath}:${row.exists}`), [
			'.env:false',
			'.env.local:true',
			'.env.ci:true',
		]);
	});

	test('проект EDT показывает найденные маркеры, а без них — место под DT-INF/PROJECT.PMF', () => {
		assert.deepStrictEqual(
			rowsOf('edtProject', discoverServiceFiles([])).map((row) => `${row.relPath}:${row.exists}`),
			['DT-INF/PROJECT.PMF:false']
		);
		assert.deepStrictEqual(
			rowsOf('edtProject', discoverServiceFiles(['.project'])).map((row) => `${row.relPath}:${row.exists}`),
			['.project:true']
		);
	});

	test('свой файл не встаёт между постоянными строками', () => {
		const vanessa = sortServiceRows(rowsOf('vanessa', discoverServiceFiles(['tools/VAParams.ci.json'])));
		assert.deepStrictEqual(vanessa.map((row) => `${row.relPath}:${row.exists}`), [
			'tools/VAParams.json:false',
			'tools/VAParams.init.json:false',
			'tools/VAParams.ci.json:true',
		]);
	});

	test('создание файла не меняет порядок', () => {
		const missing = [
			{ kind: 'vanessa' as const, relPath: 'tools/VAParams.json', exists: false },
			{ kind: 'vanessa' as const, relPath: 'tools/VAParams.init.json', exists: false },
		];
		const created = [
			{ kind: 'vanessa' as const, relPath: 'tools/VAParams.init.json', exists: true },
			{ kind: 'vanessa' as const, relPath: 'tools/VAParams.json', exists: false },
		];
		assert.deepStrictEqual(
			sortServiceRows(missing).map((row) => row.relPath),
			sortServiceRows(created).map((row) => row.relPath)
		);
		assert.deepStrictEqual(sortServiceRows(created).map((row) => row.relPath), [
			'tools/VAParams.json',
			'tools/VAParams.init.json',
		]);
	});

	test('YAxUnit предлагает один файл, без init', () => {
		assert.deepStrictEqual(rowsOf('yaxunit', discoverServiceFiles([])).map((row) => row.relPath), ['tools/yaxunit.json']);
		assert.deepStrictEqual(
			rowsOf('vanessa', discoverServiceFiles([])).map((row) => row.relPath),
			['tools/VAParams.json', 'tools/VAParams.init.json']
		);
	});

	test('строки группы держат места для новых файлов и уже найденные', () => {
		const rows = rowsOf('vanessa', discoverServiceFiles(['tools/VAParams.json', 'ci/VAParams_ssl.json']));
		assert.deepStrictEqual(rows.map((row) => row.relPath), [
			'ci/VAParams_ssl.json',
			'tools/VAParams.json',
			'tools/VAParams.init.json',
		]);
		assert.strictEqual(rows.find((row) => row.relPath === 'tools/VAParams.json')?.exists, true);
		assert.strictEqual(rows.find((row) => row.relPath === 'tools/VAParams.ci.json'), undefined);
		assert.strictEqual(rows.find((row) => row.relPath === 'tools/VAParams.init.json')?.exists, false);
		assert.strictEqual(pathIsNotable('vanessa', 'ci/VAParams_ssl.json'), true);
		assert.strictEqual(pathIsNotable('vanessa', 'tools/VAParams.json'), false);
	});
});
