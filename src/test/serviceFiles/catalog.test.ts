import * as assert from 'node:assert';
import { classifyServiceFile, discoverServiceFiles, environmentFileRows, pathIsNotable, profileFileRows, rowsOf, sortServiceRows } from '../../features/serviceFiles/catalog';

suite('служебные файлы: поиск по имени', () => {
	test('узнаёт файлы сборки и не заходит в исходники', () => {
		assert.strictEqual(classifyServiceFile('tools/VAParams.ci.json'), 'vanessa');
		assert.strictEqual(classifyServiceFile('ci/VAParams.json'), 'vanessa');
		assert.strictEqual(classifyServiceFile('src/cfe/tools/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('oscript_modules/x/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('build/VAParams.json'), undefined);
		assert.strictEqual(classifyServiceFile('.git/VAParams.json'), undefined);
	});

	test('packagedef только в корне, строка есть и без файла', () => {
		assert.strictEqual(classifyServiceFile('packagedef'), 'packagedef');
		assert.strictEqual(classifyServiceFile('tools/packagedef'), undefined);
		assert.deepStrictEqual(rowsOf('packagedef', discoverServiceFiles([])).map((row) => `${row.relPath}:${row.exists}`), ['packagedef:false']);
		assert.strictEqual(pathIsNotable('packagedef', 'packagedef'), false);
	});

	test('профиль и окружение только в корне', () => {
		assert.strictEqual(classifyServiceFile('autumn-properties.json'), 'profile');
		assert.strictEqual(classifyServiceFile('env.dev.json'), 'profile');
		assert.strictEqual(classifyServiceFile('env.local.json'), undefined);
		assert.strictEqual(classifyServiceFile('autumn-properties.local.json'), undefined);
		assert.strictEqual(classifyServiceFile('.env'), 'environment');
		assert.strictEqual(classifyServiceFile('.env.ci'), 'environment');
		assert.strictEqual(classifyServiceFile('.env.example'), undefined);
		assert.strictEqual(classifyServiceFile('tools/.env.ci'), undefined);
	});

	test('основной профиль остаётся первым после создания именованного', () => {
		const v3 = sortServiceRows(profileFileRows(discoverServiceFiles([
			'autumn-properties.ci.json',
			'autumn-properties.json',
			'env.json',
		]), 'v3'));
		assert.deepStrictEqual(v3.map((row) => `${row.relPath}:${row.exists}`), [
			'autumn-properties.json:true',
			'autumn-properties.ci.json:true',
		]);
		const v2 = sortServiceRows(profileFileRows(discoverServiceFiles([
			'env.ci.json',
			'env.json',
			'autumn-properties.json',
		]), 'v2'));
		assert.deepStrictEqual(v2.map((row) => `${row.relPath}:${row.exists}`), [
			'env.json:true',
			'env.ci.json:true',
		]);
		const onlyNamed = sortServiceRows(profileFileRows(discoverServiceFiles(['autumn-properties.ci.json']), 'v3'));
		assert.deepStrictEqual(onlyNamed.map((row) => `${row.relPath}:${row.exists}`), [
			'autumn-properties.json:false',
			'autumn-properties.ci.json:true',
		]);
	});

	test('профиль запуска берёт только файлы текущей схемы', () => {
		const discovered = discoverServiceFiles([
			'env.json',
			'env.dev.json',
			'autumn-properties.json',
			'autumn-properties.ci.json',
		]);
		assert.deepStrictEqual(
			profileFileRows(discovered, 'v3').map((row) => row.relPath).sort(),
			['autumn-properties.ci.json', 'autumn-properties.json']
		);
		assert.deepStrictEqual(
			profileFileRows(discovered, 'v2').map((row) => row.relPath).sort(),
			['env.dev.json', 'env.json']
		);
		assert.deepStrictEqual(
			profileFileRows(discoverServiceFiles(['env.json']), 'v3').map((row) => `${row.relPath}:${row.exists}`),
			['autumn-properties.json:false']
		);
	});

	test('окружение показывает общий и личный файлы, личную половину имени прячет', () => {
		const rows = sortServiceRows(environmentFileRows(discoverServiceFiles(['.env.ci', '.env.ci.local'])));
		assert.deepStrictEqual(rows.map((row) => `${row.relPath}:${row.exists}`), [
			'.env:false',
			'.env.ci:true',
		]);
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
