import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	checkDirectoryExists,
	commandError,
	commandSuccess,
	createCommandContext,
	ensureDirectoryExists,
	ensureProjectCwd,
	ensureWorkspace,
	getDirectories,
	getFilesByExtension,
} from '../../commands/commandExecutor';
import { createTestContext } from '../fixtures/helpers/testContext';

suite('commandExecutor', () => {
	let testContext: Awaited<ReturnType<typeof createTestContext>>;

	suiteSetup(async () => {
		testContext = await createTestContext({ template: 'minimal-1c-project' });
	});

	suiteTeardown(async () => {
		await testContext.cleanup();
	});

	test('ensureWorkspace и ensureProjectCwd корректно возвращают корень проекта', () => {
		const ctx = createCommandContext(undefined, { projectPath: testContext.workspacePath });
		assert.strictEqual(ensureProjectCwd(ctx), path.resolve(testContext.workspacePath));

		const workspaceRoot = ensureWorkspace(createCommandContext());
		if (workspaceRoot) {
			assert.ok(typeof workspaceRoot === 'string' && workspaceRoot.length > 0);
		}
	});

	test('commandError и commandSuccess строят структурированный результат', () => {
		assert.deepStrictEqual(commandError('сбой'), {
			success: false,
			exitCode: -1,
			stdout: '',
			stderr: 'сбой',
		});
		assert.deepStrictEqual(commandSuccess('готово', 'build/out.cf'), {
			success: true,
			exitCode: 0,
			stdout: 'готово',
			stderr: '',
			artifact: 'build/out.cf',
		});
	});

	test('checkDirectoryExists возвращает true для существующей директории', async () => {
		const exists = await checkDirectoryExists(testContext.workspacePath);
		assert.strictEqual(exists, true, 'Существующая директория должна возвращать true');
	});

	test('checkDirectoryExists возвращает false для несуществующей директории', async () => {
		const nonExistentPath = path.join(testContext.workspacePath, 'non-existent-dir-12345');
		const exists = await checkDirectoryExists(nonExistentPath);
		assert.strictEqual(exists, false, 'Несуществующая директория должна возвращать false');
	});

	test('getDirectories возвращает список директорий', async () => {
		const dirs = await getDirectories(testContext.workspacePath);
		assert.ok(Array.isArray(dirs), 'getDirectories должен возвращать массив');
	});

	test('getFilesByExtension возвращает файлы с указанным расширением', async () => {
		const files = await getFilesByExtension(testContext.workspacePath, '.json');
		assert.ok(Array.isArray(files), 'getFilesByExtension должен возвращать массив');
	});

	test('getFilesByExtension возвращает пустой массив для несуществующей директории', async () => {
		const nonExistentPath = path.join(testContext.workspacePath, 'non-existent-dir-12345');
		const files = await getFilesByExtension(nonExistentPath, '.json');
		assert.strictEqual(files.length, 0, 'Несуществующая директория должна возвращать пустой массив');
	});

	test('ensureDirectoryExists создает директорию, если она не существует', async () => {
		const newDirPath = path.join(testContext.workspacePath, 'test-dir-' + Date.now());
		const created = await ensureDirectoryExists(newDirPath);
		assert.strictEqual(created, true, 'Директория должна быть создана');

		const stats = await fs.stat(newDirPath);
		assert.ok(stats.isDirectory(), 'Созданный путь должен быть директорией');

		await fs.rm(newDirPath, { recursive: true, force: true });
	});

	test('ensureDirectoryExists возвращает true для существующей директории', async () => {
		const exists = await ensureDirectoryExists(testContext.workspacePath);
		assert.strictEqual(exists, true, 'Существующая директория должна возвращать true');
	});
});
