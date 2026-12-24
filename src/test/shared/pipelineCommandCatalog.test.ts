import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	commandSupportsWait,
	commandTitle,
	isCommandExposedToPipeline,
	isExecutionOptions,
	isPlainObject,
	readCommandCatalog,
} from '../../shared/pipelineCommandCatalog';
import { rootArgument } from '../../features/projects/projectRegistryStore';
import { PlatformTreeItem, TreeItemType } from '../../features/tools/toolsTreeProvider';

class RootNode extends vscode.TreeItem {
	readonly root = 'C:/projects/other';
}

suite('pipelineCommandCatalog: экспозиция команд и wait', () => {
	test('чужие команды VS Code и служебные команды представлений скрыты', () => {
		for (const id of [
			'workbench.action.files.save',
			'1c-agy-tools.open',
			'1c-agy-tools.removeView',
			'1c-agy-tools.toggleVisibility',
			'1c-agy-tools.resetViewLocation',
			'1c-agy-tools.resetViewContainerLocation',
			'1c-agy-tools.debug.connectTarget',
		]) {
			assert.strictEqual(isCommandExposedToPipeline(id), false, id);
		}
	});

	test('рабочие команды сборки, тестов, сеансов, OData и проектов открыты', () => {
		for (const id of [
			'1c-agy-tools.project.list',
			'1c-agy-tools.project.select',
			'1c-agy-tools.project.initialize',
			'1c-agy-tools.cf.load',
			'1c-agy-tools.cf.convert',
			'1c-agy-tools.cfe.convert',
			'1c-agy-tools.infobase.updateDb',
			'1c-agy-tools.test.runXUnit',
			'1c-agy-tools.env.status',
			'1c-agy-tools.env.selectEnvironment',
			'1c-agy-tools.epf.run',
			'1c-agy-tools.session.lock',
			'1c-agy-tools.session.unlock',
			'1c-agy-tools.session.kill',
			'1c-agy-tools.session.checkClosed',
			'1c-agy-tools.session.lockJobs',
			'1c-agy-tools.session.unlockJobs',
			'1c-agy-tools.pipelines.run',
			'1c-agy-tools.odata.query',
			'1c-agy-tools.serviceFiles.createGitignore',
		]) {
			assert.strictEqual(isCommandExposedToPipeline(id), true, id);
		}
	});

	test('интерактивные мастера, виды, токены и консоль OData скрыты', () => {
		for (const id of [
			'1c-agy-tools.help.openCreateIssue',
			'1c-agy-tools.tools.openSettings',
			'1c-agy-tools.agy.openControlCenter',
			'1c-agy-tools.metadata.openViewer',
			'1c-agy-tools.projects.create',
			'1c-agy-tools.project.makeCurrent',
			'1c-agy-tools.infobaseList.open',
			'1c-agy-tools.components.setGithubToken',
			'1c-agy-tools.components.forgetGithubToken',
			'1c-agy-tools.components.update',
			'1c-agy-tools.serviceFiles.create',
			'1c-agy-tools.serviceFiles.ensure',
			'1c-agy-tools.pipelines.openEditor',
			'1c-agy-tools.pipelines.runWith',
			'1c-agy-tools.hooks.openEditor',
			'1c-agy-tools.tasks.run',
			'1c-agy-tools.server.menu',
			'1c-agy-tools.server.statusBarRefresh',
			'1c-agy-tools.odata.openConsole',
		]) {
			assert.strictEqual(isCommandExposedToPipeline(id), false, id);
		}
	});

	test('признак синхронного результата commandSupportsWait различает команды', () => {
		for (const id of [
			'1c-agy-tools.project.list',
			'1c-agy-tools.project.select',
			'1c-agy-tools.project.initialize',
			'1c-agy-tools.run.designer',
			'1c-agy-tools.run.enterprise',
			'1c-agy-tools.cf.convert',
			'1c-agy-tools.cfe.convert',
			'1c-agy-tools.pipelines.run',
			'1c-agy-tools.odata.query',
		]) {
			assert.strictEqual(commandSupportsWait(id), true, id);
		}

		for (const id of [
			'1c-agy-tools.server.start',
			'1c-agy-tools.debug.measure.start',
			'1c-agy-tools.syntaxCheck.refresh',
			'1c-agy-tools.tasks.run',
			'1c-agy-tools.components.update',
		]) {
			assert.strictEqual(commandSupportsWait(id), false, id);
		}
	});
});

suite('pipelineCommandCatalog: чтение манифеста и заголовков', () => {
	test('commandTitle и readCommandCatalog читают команды из манифеста', () => {
		const title = commandTitle('1c-agy-tools.odata.query');
		assert.ok(typeof title === 'string' && title.length > 0, 'заголовок odata.query должен читаться из манифеста');

		const catalog = readCommandCatalog();
		assert.ok(catalog.length > 20, `ожидается >= 20 команд в каталоге, получено ${catalog.length}`);
		assert.ok(
			catalog.some((entry) => entry.id === '1c-agy-tools.pipelines.run' && entry.supportsWait === true),
			'pipelines.run должен присутствовать в каталоге с supportsWait: true'
		);
		assert.strictEqual(
			catalog.some((entry) => entry.id === '1c-agy-tools.odata.openConsole'),
			false,
			'odata.openConsole не должен попадать в каталог'
		);
	});
});

suite('pipelineCommandCatalog: isExecutionOptions и rootArgument', () => {
	const treeItem = new PlatformTreeItem('Команда', TreeItemType.Task, vscode.TreeItemCollapsibleState.None);

	test('опции программного вызова распознаются, элементы дерева и прочие типы отклоняются', () => {
		assert.strictEqual(isExecutionOptions({ wait: true, projectPath: 'C:/projects/app' }), true);
		assert.strictEqual(isExecutionOptions({}), true);
		assert.strictEqual(isExecutionOptions(JSON.parse('{"command":"x"}')), true);

		assert.ok('command' in treeItem);
		assert.strictEqual(isExecutionOptions(treeItem), false);
		assert.strictEqual(isExecutionOptions(undefined), false);
		assert.strictEqual(isExecutionOptions(null), false);
		assert.strictEqual(isExecutionOptions([]), false);
		assert.strictEqual(isExecutionOptions(['a']), false);
		assert.strictEqual(isPlainObject(treeItem), false);
		assert.strictEqual(isPlainObject({ root: 'x' }), true);
	});

	test('корень берётся из простого объекта, но не из чужого элемента дерева', () => {
		assert.strictEqual(rootArgument({ root: ' C:/projects/app ' }), 'C:/projects/app');
		assert.strictEqual(rootArgument(new RootNode('Узел')), undefined);
		assert.strictEqual(rootArgument(treeItem), undefined);
	});
});

suite('pipelineCommandCatalog: регрессия удаления OneScript и OVM (v0.9.83)', () => {
	const extensionRoot = path.resolve(__dirname, '../../..');

	test('удалённые команды OneScript/зависимостей не упоминаются в pipelineCommandCatalog.ts', () => {
		const catalogSource = fs.readFileSync(path.join(extensionRoot, 'src/shared/pipelineCommandCatalog.ts'), 'utf8');
		const removedHidden = [
			'dependencies.setupGit',
			'tasks.addOscript',
		];
		const removedWithSyncResult = [
			'dependencies.check',
			'dependencies.doctor',
			'dependencies.upgrade',
		];
		for (const suffix of [...removedHidden, ...removedWithSyncResult]) {
			assert.strictEqual(
				catalogSource.includes(suffix),
				false,
				`pipelineCommandCatalog.ts содержит устаревшее упоминание удалённой команды ${suffix}`
			);
		}
		for (const suffix of removedHidden) {
			const id = `1c-agy-tools.${suffix}`;
			assert.strictEqual(
				isCommandExposedToPipeline(id),
				true,
				`${id} не должен скрываться через устаревшую запись в HIDDEN_PREFIXES`
			);
		}
		for (const suffix of removedWithSyncResult) {
			const id = `1c-agy-tools.${suffix}`;
			assert.strictEqual(
				commandSupportsWait(id),
				false,
				`${id} не должен помечаться withSyncResult через устаревшую запись в WITH_SYNC_RESULT_EXACT`
			);
		}
	});

	test('описания настроек components.source/autoload/gitlabProjects в package.json не упоминают ovm/OVM', () => {
		const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8')) as {
			contributes?: {
				configuration?: Array<{
					properties?: Record<string, { description?: string; enumDescriptions?: string[] }>;
				}>;
			};
		};
		const allProps: Record<string, { description?: string; enumDescriptions?: string[] }> = {};
		for (const section of pkg.contributes?.configuration ?? []) {
			Object.assign(allProps, section.properties ?? {});
		}
		assert.strictEqual(
			Object.prototype.hasOwnProperty.call(allProps, '1c-agy-tools.components.autoload.ovm'),
			false,
			'настройка 1c-agy-tools.components.autoload.ovm должна быть удалена'
		);
		const checkedKeys = [
			'1c-agy-tools.components.source',
			'1c-agy-tools.components.gitlabProjects',
			...Object.keys(allProps).filter((key) => key.startsWith('1c-agy-tools.components.autoload.')),
		];
		for (const key of checkedKeys) {
			const prop = allProps[key];
			assert.ok(prop, `ожидается свойство конфигурации ${key}`);
			const texts = [prop.description ?? '', ...(prop.enumDescriptions ?? [])];
			for (const text of texts) {
				assert.strictEqual(
					/\bovm\b/i.test(text),
					false,
					`описание ${key} не должно упоминать ovm/OVM: ${text}`
				);
			}
		}
	});
});
