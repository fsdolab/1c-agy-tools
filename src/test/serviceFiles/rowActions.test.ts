import * as assert from 'node:assert';
import { clickCommand, type ServiceSelection } from '../../features/serviceFiles/serviceFilesTreeProvider';
import type { ServiceFileKind, ServiceFileRow } from '../../features/serviceFiles/serviceFilesCatalog';

const NOTHING_SELECTED: ServiceSelection = { environmentFile: '.env.ci' };

function row(kind: ServiceFileKind, relPath: string, exists = true): ServiceFileRow {
	return { kind, relPath, exists };
}

function click(target: ServiceFileRow, selection = NOTHING_SELECTED): { command?: string; arguments?: unknown[] } {
	const action = clickCommand(target, selection);
	return { command: action?.command, arguments: action?.arguments };
}

suite('служебные файлы: щелчок по строке', () => {
	test('окружение выбирается', () => {
		assert.deepStrictEqual(click(row('environment', '.env')), {
			command: '1c-agy-tools.env.selectEnvironment',
			arguments: [''],
		});
		assert.deepStrictEqual(click(row('environment', '.env.dev')), {
			command: '1c-agy-tools.env.selectEnvironment',
			arguments: ['dev'],
		});
	});

	test('по выбранной строке окружения щелчок ничего не делает', () => {
		const selection: ServiceSelection = { environmentFile: '.env.ci' };
		assert.strictEqual(clickCommand(row('environment', '.env.ci'), selection), undefined);
	});

	test('где выбирать нечего, щелчок открывает файл в профильном редакторе или текстом', () => {
		assert.strictEqual(click(row('environment', '.env.local')).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('infobaseLinks', '.agt/infobase-links.json')).command, 'vscode.openWith');
		assert.strictEqual(click(row('vscodeLaunch', '.vscode/launch.json')).command, 'vscode.open');
		assert.strictEqual(click(row('defaultVrd', 'default.vrd')).command, 'vscode.open');
		assert.strictEqual(click(row('edtProject', 'DT-INF/PROJECT.PMF')).command, 'vscode.open');
		assert.strictEqual(click(row('gitignore', '.gitignore')).command, 'vscode.open');
		assert.strictEqual(click(row('yaxunit', 'tools/yaxunit.json')).command, 'vscode.open');
		assert.strictEqual(click(row('hooks', '.agt/hooks.json')).command, '1c-agy-tools.hooks.openEditor');
		assert.strictEqual(click(row('pipelines', '.agt/pipelines.json')).command, '1c-agy-tools.pipelines.openEditor');
	});

	test('отсутствующий файл щелчок создаёт, а не выбирает', () => {
		assert.strictEqual(click(row('infobaseLinks', '.agt/infobase-links.json', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('vscodeLaunch', '.vscode/launch.json', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('defaultVrd', 'default.vrd', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('environment', '.env', false)).command, '1c-agy-tools.serviceFiles.ensure');
		assert.strictEqual(click(row('edtProject', 'DT-INF/PROJECT.PMF', false)).command, '1c-agy-tools.edt.import');
		assert.strictEqual(click(row('vanessa', 'tools/VAParams.json', false)).command, '1c-agy-tools.serviceFiles.createBuildFile');
	});
});
