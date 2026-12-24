import * as assert from 'node:assert';
import * as path from 'node:path';
import { serviceFolderDecoration } from '../../features/serviceFiles/serviceFilesTreeProvider';

suite('метка каталога .agt', () => {
	const root = path.join(path.sep, 'work', 'erp');

	test('метку получает только сам каталог', () => {
		assert.strictEqual(serviceFolderDecoration(path.join(root, '.agt'))?.badge, 'AG');
		assert.strictEqual(serviceFolderDecoration(path.join(root, '.agt', 'pipelines.json')), undefined);
		assert.strictEqual(serviceFolderDecoration(path.join(root, '.agt', 'hooks.json')), undefined);
	});

	test('прочие пути без метки', () => {
		assert.strictEqual(serviceFolderDecoration(path.join(root, 'env.json')), undefined);
		assert.strictEqual(serviceFolderDecoration(path.join(root, '.agt', 'notes.md')), undefined);
		assert.strictEqual(serviceFolderDecoration(path.join(root, '.agt', 'sub', 'a.json')), undefined);
		assert.strictEqual(serviceFolderDecoration(path.join(root, 'x.agt')), undefined);
	});
});
