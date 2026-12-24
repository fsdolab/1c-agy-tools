import * as assert from 'node:assert';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { DEFAULT_PATHS } from '../../shared/runtime/conventions';
import { sameProjectRoot } from '../../shared/workspace/projectDiscovery';

type GetConfiguration = typeof vscode.workspace.getConfiguration;

suite('настройки проекта в ProjectRuntimeContext', () => {
	const runtime = ProjectRuntimeContext.getInstance();
	const workspace = vscode.workspace as unknown as { getConfiguration: GetConfiguration };
	const original = workspace.getConfiguration;
	const root = path.resolve('/w/проект-с-настройками-папки');
	const folderValues: Record<string, string> = {
		'path.out': 'out',
	};

	setup(() => {
		workspace.getConfiguration = ((section?: string, scope?: vscode.ConfigurationScope | null) => {
			const config = original(section, scope);
			const folder = scope instanceof vscode.Uri && sameProjectRoot(scope.fsPath, root);
			if (section !== '1c-agy-tools' || !folder) {
				return config;
			}
			return {
				get: (key: string, defaultValue?: unknown) => (key in folderValues ? folderValues[key] : config.get(key, defaultValue)),
				has: (key: string) => config.has(key),
				inspect: (key: string) => config.inspect(key),
				update: config.update.bind(config),
			} as vscode.WorkspaceConfiguration;
		}) as GetConfiguration;
	});

	teardown(() => {
		workspace.getConfiguration = original;
	});

	test('пути сборки читаются из папки проекта вызова', async () => {
		const read = () => [runtime.getOutPath(), runtime.getDistPath()];

		assert.deepStrictEqual(await runtime.runWithProjectRoot(root, async () => read()), [
			'out',
			'out/dist',
		]);
		assert.deepStrictEqual(await runtime.runWithProjectRoot(path.resolve('/w/другой-проект'), async () => read()), [
			DEFAULT_PATHS.out,
			`${DEFAULT_PATHS.out}/dist`,
		]);
	});
});
