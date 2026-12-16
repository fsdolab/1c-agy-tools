import * as assert from 'node:assert';
import { clickCommand, type ServiceSelection } from '../../features/serviceFiles/serviceFilesTree';
import type { ServiceFileKind, ServiceFileRow } from '../../features/serviceFiles/catalog';

const NOTHING_SELECTED: ServiceSelection = { profile: 'autumn-properties.json', environmentFile: '.env.ci' };

function row(kind: ServiceFileKind, relPath: string, exists = true): ServiceFileRow {
	return { kind, relPath, exists };
}

function click(target: ServiceFileRow, selection = NOTHING_SELECTED): { command?: string; arguments?: unknown[] } {
	const action = clickCommand(target, 'v3', selection);
	return { command: action?.command, arguments: action?.arguments };
}

suite('служебные файлы: щелчок по строке', () => {
	test('профиль и окружение выбираются', () => {
		assert.deepStrictEqual(click(row('profile', 'autumn-properties.dev.json')), {
			command: '1c-agy-tools.env.selectProfile',
			arguments: ['dev'],
		});
		assert.deepStrictEqual(click(row('environment', '.env')), {
			command: '1c-agy-tools.env.selectEnvironment',
			arguments: [''],
		});
		assert.deepStrictEqual(click(row('environment', '.env.dev')), {
			command: '1c-agy-tools.env.selectEnvironment',
			arguments: ['dev'],
		});
	});

	test('по выбранной строке щелчок ничего не делает', () => {
		const selection: ServiceSelection = { profile: 'autumn-properties.dev.json', environmentFile: '.env.ci' };
		assert.strictEqual(clickCommand(row('profile', 'autumn-properties.dev.json'), 'v3', selection), undefined);
		assert.strictEqual(clickCommand(row('environment', '.env.ci'), 'v3', selection), undefined);
	});

	test('где выбирать нечего, щелчок открывает файл', () => {
		assert.strictEqual(click(row('environment', '.env.local')).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('gitignore', '.gitignore')).command, 'vscode.open');
		assert.strictEqual(click(row('packagedef', 'packagedef')).command, 'vscode.open');
		assert.strictEqual(click(row('yaxunit', 'tools/yaxunit.json')).command, 'vscode.open');
		assert.strictEqual(click(row('hooks', '.agt/hooks.json')).command, '1c-agy-tools.hooks.openEditor');
		assert.strictEqual(click(row('pipelines', '.agt/pipelines.json')).command, '1c-agy-tools.pipelines.openEditor');
	});

	test('отсутствующий файл щелчок создаёт, а не выбирает', () => {
		assert.strictEqual(click(row('profile', 'autumn-properties.json', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('environment', '.env', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('vanessa', 'tools/VAParams.json', false)).command, '1c-agy-tools.serviceFiles.createBuildFile');
	});
});