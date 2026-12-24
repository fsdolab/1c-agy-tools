/**
 * Node-тесты кэша метаданных (`metadataCache.ts`):
 * отпечатки исходников, кэш в памяти, чтение/запись на диск и устойчивость к битому JSON.
 * Запуск: npm run compile && node --test out/test/metadata/metadataCache.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, test } from 'node:test';

const nodeRequire = createRequire(__filename);
const NodeModule = nodeRequire('node:module') as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = NodeModule._load;
NodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
	if (request === 'vscode') {
		class EventEmitter {
			event = () => ({ dispose: () => undefined });
			fire() {}
			dispose() {}
		}
		return {
			EventEmitter,
			Disposable: { from: () => ({ dispose: () => undefined }) },
			ExtensionMode: { Production: 1, Development: 2, Test: 3 },
			Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }) },
			window: {
				createOutputChannel: () => ({
					error: () => undefined,
					warn: () => undefined,
					info: () => undefined,
					debug: () => undefined,
					trace: () => undefined,
					appendLine: () => undefined,
					show: () => undefined,
					dispose: () => undefined,
				}),
			},
			workspace: {
				workspaceFolders: [],
				onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
				onDidChangeConfiguration: () => ({ dispose: () => undefined }),
				getConfiguration: () => ({ get: () => undefined }),
			},
			commands: {},
			env: {},
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const { invalidateProjectLayout, setLayoutExclusions } = require('../../shared/workspace/layoutScanner') as typeof import('../../shared/workspace/layoutScanner');
const {
	EDT_METADATA_CACHE_SALT,
	cachedByFiles,
	cacheFilePath,
	forgetCachedReads,
	readCachedEntry,
	runtimeSalt,
	sourceFingerprint,
	sourceRoots,
	subsystemDirectoriesOf,
	writeCached,
} = require('../../features/metadata/metadataCache') as typeof import('../../features/metadata/metadataCache');
const { createMockExtensionContext } = require('../fixtures/mocks/vscodeMocks') as typeof import('../fixtures/mocks/vscodeMocks');

const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout');

function copyFixture(name: string): string {
	const target = fs.mkdtempSync(path.join(os.tmpdir(), 'metadata-cache-'));
	fs.cpSync(path.join(FIXTURES, name), target, { recursive: true });
	return target;
}

describe('metadataCache', () => {
	beforeEach(() => {
		setLayoutExclusions(() => []);
		invalidateProjectLayout();
		forgetCachedReads();
	});

	test('sourceRoots включает конфигурации, расширения и внешние объекты, включая тестовые', async () => {
		const roots = await sourceRoots(path.join(FIXTURES, 'designer'));
		const relative = roots
			.map((root) => path.relative(path.join(FIXTURES, 'designer'), root).split(path.sep).join('/'))
			.sort();

		assert.deepEqual(relative, [
			'src/cf',
			'src/cfe/МоёРасширение',
			'src/cfe/подмодуль/src/cf',
			'src/cfe/подмодуль/src/cfe/Вложенное',
			'src/epf/ПечатьСчёта',
			'src/erf/ОстаткиТоваров',
			'src/erf/ОтчётПоОстаткам',
			'tests/cfe/Тесты',
			'tests/epf/Тесты_Арифметика',
		]);
	});

	test('sourceFingerprint стабилен, меняется от соли и от правки описания', async () => {
		const root = copyFixture('designer');
		try {
			const first = await sourceFingerprint(root, ['a']);
			assert.equal(await sourceFingerprint(root, ['a']), first);
			assert.notEqual(await sourceFingerprint(root, ['b']), first);

			const descriptor = path.join(root, 'src', 'cf', 'Configuration.xml');
			const later = new Date(fs.statSync(descriptor).mtimeMs + 5000);
			fs.utimesSync(descriptor, later, later);
			invalidateProjectLayout();
			assert.notEqual(await sourceFingerprint(root, ['a']), first);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('права роли проекта EDT меняют sourceFingerprint', async () => {
		const root = copyFixture('edt-workspace');
		try {
			const rights = path.join(root, 'ssl31', 'src', 'Roles', 'Роль', 'Rights.rights');
			fs.mkdirSync(path.dirname(rights), { recursive: true });
			fs.writeFileSync(rights, '<Rights/>', 'utf8');
			invalidateProjectLayout();
			const before = await sourceFingerprint(root, ['a']);

			fs.writeFileSync(rights, '<Rights><object/></Rights>', 'utf8');
			invalidateProjectLayout();
			assert.notEqual(await sourceFingerprint(root, ['a']), before);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('runtimeSalt возвращает edt-metadata по умолчанию и нормализует пользовательскую метку', async () => {
		assert.equal(await runtimeSalt(), EDT_METADATA_CACHE_SALT);
		assert.equal(await runtimeSalt('   '), EDT_METADATA_CACHE_SALT);
		assert.equal(await runtimeSalt(' custom-tag '), 'custom-tag');
	});

	test('cachedByFiles и forgetCachedReads кэшируют в памяти, пока файлы и соль не менялись', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metadata-cache-file-'));
		const file = path.join(dir, 'Catalog.mdo');
		fs.writeFileSync(file, '<mdclass:Catalog/>');
		let reads = 0;
		const read = async () => {
			reads += 1;
			return { ok: true, value: `ответ ${reads}` };
		};
		try {
			const first = await cachedByFiles('op|file', [file], ['соль'], read, (value) => value.ok);
			const second = await cachedByFiles('op|file', [file], ['соль'], read, (value) => value.ok);
			assert.equal(second.value, first.value);
			assert.equal(reads, 1);

			await cachedByFiles('op|file', [file], ['другая'], read, (value) => value.ok);
			assert.equal(reads, 2);

			const later = new Date(fs.statSync(file).mtimeMs + 5000);
			fs.utimesSync(file, later, later);
			await cachedByFiles('op|file', [file], ['другая'], read, (value) => value.ok);
			assert.equal(reads, 3);

			forgetCachedReads();
			await cachedByFiles('op|file', [file], ['другая'], read, (value) => value.ok);
			assert.equal(reads, 4);

			let failures = 0;
			const failing = async () => {
				failures += 1;
				return { ok: false, value: '' };
			};
			await cachedByFiles('op|fail', [file], ['соль'], failing, (value) => value.ok);
			await cachedByFiles('op|fail', [file], ['соль'], failing, (value) => value.ok);
			assert.equal(failures, 2);
		} finally {
			forgetCachedReads();
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('readCachedEntry и writeCached проверяют форму ответа и устойчивы к битому JSON', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metadata-cache-entry-'));
		const file = path.join(dir, 'deep', 'tree.json');
		const isTree = (value: unknown): value is { sources: unknown[] } =>
			typeof value === 'object' && value !== null && Array.isArray((value as { sources?: unknown }).sources);
		try {
			await writeCached(file, 'f1', { sources: [1, 2] });
			assert.deepEqual(await readCachedEntry(file, isTree), { fingerprint: 'f1', payload: { sources: [1, 2] } });
			assert.equal(await readCachedEntry(path.join(dir, 'missing.json'), isTree), undefined);

			await writeCached(file, 'f1', { sources: 'не список' });
			assert.equal(await readCachedEntry(file, isTree), undefined);

			fs.writeFileSync(file, '{corrupt json', 'utf8');
			assert.equal(await readCachedEntry(file, isTree), undefined);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	test('cacheFilePath уникален для проекта и конфигурации', () => {
		const context = createMockExtensionContext();
		const first = path.join(os.tmpdir(), 'проекты', 'учёт');
		const second = path.join(os.tmpdir(), 'проекты', 'склад');

		const tree = cacheFilePath(context, 'project-metadata-tree', first, 'src/cf');
		assert.notEqual(cacheFilePath(context, 'project-metadata-tree', second, 'src/cf'), tree);
		assert.notEqual(cacheFilePath(context, 'project-metadata-tree', first, 'ssl31'), tree);
		assert.equal(
			cacheFilePath(context, 'project-metadata-tree', first, path.join(first, 'src', 'cf')),
			tree,
			'каталог конфигурации относительно проекта и абсолютный дают один файл',
		);
		if (process.platform === 'win32') {
			assert.equal(cacheFilePath(context, 'project-metadata-tree', first.toUpperCase(), 'SRC/CF'), tree);
		}
	});

	test('subsystemDirectoriesOf определяет каталог подсистем для .mdo и .xml', () => {
		assert.deepEqual(
			subsystemDirectoriesOf(path.join('w', 'src', 'cf', 'Configuration.xml')),
			[path.join('w', 'src', 'cf', 'Subsystems')],
		);
		assert.deepEqual(
			subsystemDirectoriesOf(path.join('w', 'ssl31', 'src', 'Configuration', 'Configuration.mdo')),
			[path.join('w', 'ssl31', 'src', 'Subsystems')],
		);
		assert.deepEqual(subsystemDirectoriesOf(''), []);
	});
});
