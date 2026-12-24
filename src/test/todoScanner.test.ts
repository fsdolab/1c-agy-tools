import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { projectRelativePath } from '../features/artifacts/artifactsCore';
import {
	clearTodoCache,
	scanTodoDocument,
	scanTodoPaths,
	scanWorkspaceForTodos,
	type TodoEntry,
} from '../features/todo/todoEngine';

const describeEntries = (entries: TodoEntry[], root: string) =>
	entries
		.filter((entry) => entry.root === root)
		.map((entry) => `${entry.tag} ${projectRelativePath(root, entry.uri.fsPath)}:${entry.line}`);

function createTodoFixtureWorkspace(): { tempRoot: string; projectDir: string; subProjectDir: string } {
	const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-todo-scan-')));
	const projectDir = path.join(tempRoot, 'проект');
	const subProjectDir = path.join(projectDir, 'подпроект');

	fs.mkdirSync(path.join(projectDir, 'tests'), { recursive: true });
	fs.mkdirSync(path.join(subProjectDir, 'tests'), { recursive: true });
	fs.mkdirSync(path.join(projectDir, 'oscript_modules', 'пакет', 'tests'), { recursive: true });

	fs.writeFileSync(
		path.join(projectDir, 'tests', 'Проверка.bsl'),
		'// TODO: проверить сложение\n&Тест\nПроцедура ПроверитьСложение() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);
	fs.writeFileSync(
		path.join(subProjectDir, 'tests', 'Подпроект.bsl'),
		'// FIXME: тест подпроекта\n&Тест\nПроцедура ПроверитьПодпроект() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);
	fs.writeFileSync(
		path.join(projectDir, 'oscript_modules', 'пакет', 'tests', 'Пакет.bsl'),
		'// TODO: чужой пакет\n&Тест\nПроцедура ПроверитьПакет() Экспорт\nКонецПроцедуры\n',
		'utf8'
	);

	return { tempRoot, projectDir, subProjectDir };
}

suite('список дел: скан проектов', () => {
	let tempRoot = '';
	let projectDir = '';
	let subProjectDir = '';
	let prevGlobalInclude: string[] | undefined;

	setup(() => {
		({ tempRoot, projectDir, subProjectDir } = createTodoFixtureWorkspace());
		prevGlobalInclude = vscode.workspace
			.getConfiguration('1c-agy-tools')
			.inspect<string[]>('todo.include')?.globalValue;
	});

	teardown(async () => {
		clearTodoCache();
		await vscode.workspace
			.getConfiguration('1c-agy-tools')
			.update('todo.include', prevGlobalInclude, vscode.ConfigurationTarget.Global);
		if (tempRoot) {
			fs.rmSync(tempRoot, { recursive: true, force: true });
		}
	});

	test('маска с ./ или обратной косой чертой: файл сверяется с ней так же, как ищет скан', async function () {
		this.timeout(60_000);
		const scanRoot = { root: projectDir, excludeDirs: [subProjectDir] };
		const file = vscode.Uri.file(path.join(projectDir, 'tests', 'Проверка.bsl'));
		const saved = { uri: file, getText: () => '// FIXME: сохранённое\n' } as unknown as vscode.TextDocument;
		for (const mask of ['./tests/**/*.bsl', String.raw`.\tests\**\*.bsl`]) {
			await vscode.workspace
				.getConfiguration('1c-agy-tools')
				.update('todo.include', [mask], vscode.ConfigurationTarget.Global);

			const { entries } = await scanWorkspaceForTodos([scanRoot]);
			assert.deepStrictEqual(describeEntries(entries, projectDir), ['TODO tests/Проверка.bsl:1'], mask);
			assert.deepStrictEqual(
				describeEntries(scanTodoDocument(scanRoot, saved) ?? [], projectDir),
				['FIXME tests/Проверка.bsl:1'],
				mask
			);
			const changed = await scanTodoPaths(scanRoot, [{ uri: file, tree: false }]);
			assert.deepStrictEqual(describeEntries(changed, projectDir), ['TODO tests/Проверка.bsl:1'], mask);
		}
	});

	test('дела подпроекта только у него, зависимости не сканируются', async function () {
		this.timeout(60_000);
		const { roots, entries } = await scanWorkspaceForTodos([
			{ root: projectDir, excludeDirs: [subProjectDir] },
			{ root: subProjectDir, excludeDirs: [] },
		]);

		assert.deepStrictEqual(roots, [projectDir, subProjectDir]);
		assert.deepStrictEqual(describeEntries(entries, projectDir), ['TODO tests/Проверка.bsl:1']);
		assert.deepStrictEqual(describeEntries(entries, subProjectDir), ['FIXME tests/Подпроект.bsl:1']);
		assert.strictEqual(entries.length, 2);
	});

	test('без проектов нечего сканировать', async () => {
		assert.deepStrictEqual(await scanWorkspaceForTodos([]), { roots: [], entries: [] });
	});
});
