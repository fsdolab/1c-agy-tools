import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	isCommandExposedToMcp,
	commandSupportsWait,
	commandRunsInProject,
	commandTargetsDirectory,
} from '../../shared/mcpCommandPolicy';

suite('mcpCommandPolicy: проекты окна', () => {
	test('список проектов и выбор текущего доступны агенту и возвращают исход', () => {
		for (const id of ['1c-agy-tools.project.list', '1c-agy-tools.project.select']) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
			assert.strictEqual(commandSupportsWait(id), true, id);
			assert.strictEqual(commandRunsInProject(id), false, id);
		}
	});

	test('инициализация проекта доступна агенту, работает с каталогом из projectPath и возвращает исход', () => {
		for (const id of ['1c-agy-tools.project.initialize', '1c-agy-tools.dependencies.initializePackagedef']) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
			assert.strictEqual(commandSupportsWait(id), true, id);
			assert.strictEqual(commandRunsInProject(id), true, id);
			assert.strictEqual(commandTargetsDirectory(id), true, id);
		}
		for (const id of ['1c-agy-tools.cf.load', '1c-agy-tools.project.select']) {
			assert.strictEqual(commandTargetsDirectory(id), false, id);
		}
	});

	test('действия над строкой вида проектов агенту не публикуются', () => {
		for (const id of [
			'1c-agy-tools.project.makeCurrent',
			'1c-agy-tools.project.separateConfiguration',
			'1c-agy-tools.project.openInNewWindow',
			'1c-agy-tools.project.revealInExplorer',
			'1c-agy-tools.project.openTerminal',
			'1c-agy-tools.project.copyPath',
			'1c-agy-tools.project.createFromWelcome',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), false, id);
		}
	});

	test('рабочие команды выполняются в проекте вызова', () => {
		for (const id of ['1c-agy-tools.cf.load', '1c-agy-tools.env.status', '1c-agy-tools.pipelines.run']) {
			assert.strictEqual(commandRunsInProject(id), true, id);
		}
	});
});

suite('mcpCommandPolicy', () => {
	test('чужие команды VS Code агенту не публикуются', () => {
		assert.strictEqual(isCommandExposedToMcp('workbench.action.files.save'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.debug.connectTarget'), false);
	});

	test('рабочие команды публикуются', () => {
		for (const id of [
			'1c-agy-tools.cf.load',
			'1c-agy-tools.infobase.updateDb',
			'1c-agy-tools.test.runXUnit',
			'1c-agy-tools.env.status',
			'1c-agy-tools.epf.run',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
		}
	});

	test('запуск платформы возвращает исход старта: шаг пайплайна знает, получилось ли', () => {
		for (const id of ['1c-agy-tools.run.designer', '1c-agy-tools.run.enterprise']) {
			assert.strictEqual(commandSupportsWait(id), true, id);
		}
	});

	test('интерактивные мастера и навигация скрыты', () => {
		for (const id of [
			'1c-agy-tools.help.openCreateIssue',
			'1c-agy-tools.help.copyEnvironmentSummary',
			'1c-agy-tools.help.openGetStarted',
			'1c-agy-tools.tools.openSettings',
			'1c-agy-tools.tools.refresh',
			'1c-agy-tools.agy.openControlCenter',
			'1c-agy-tools.sppr.syncAll',
			'1c-agy-tools.element.runScript',
			'1c-agy-tools.metadata.openViewer',
			'1c-agy-tools.env.createProfile',
			'1c-agy-tools.env.setOverrides',
			'1c-agy-tools.projects.create',
			'1c-agy-tools.infobaseList.open',
			'1c-agy-tools.infobaseList.launchEnterprise',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), false, id);
		}
	});

	test('команды vanessa-runner возвращают исход операции', () => {
		for (const id of [
			'1c-agy-tools.cf.load',
			'1c-agy-tools.infobase.updateDb',
			'1c-agy-tools.syntaxCheck.run',
			'1c-agy-tools.cfe.compile',
			'1c-agy-tools.env.selectProfile',
			'1c-agy-tools.env.clearOverrides',
			'1c-agy-tools.test.configure',
		]) {
			assert.strictEqual(commandSupportsWait(id), true, id);
		}
	});

	test('запуск задачи по имени агенту не отдаётся', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.tasks.run'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.tasks.edit'), true);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.tasks.view'), true);
	});

	test('команды без синхронного результата помечены', () => {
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

	test('обновление компонентов агенту не отдаётся: список выбирают галочками', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.components.update'), false);
	});

	test('скрытые команды и признак синхронности не конфликтуют', () => {
		// Скрытая команда до агента не доходит, поэтому её признак роли не играет,
		// но опубликованная команда обязана иметь осмысленный признак
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.server.menu'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.server.start'), true);
		assert.strictEqual(commandSupportsWait('1c-agy-tools.server.start'), false);
	});
});

suite('mcpCommandPolicy: служебные команды VS Code', () => {
	test('команды контейнера представлений не публикуются', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.open'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.resetViewLocation'), false);
	});

	test('похожие рабочие команды не задеты', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.server.openInBrowser'), true);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.openConfiguration'), true);
	});
});

suite('mcpCommandPolicy: сборка и разбор', () => {
	test('доступна одна команда на действие, в домене объекта', () => {
		for (const id of [
			'1c-agy-tools.cf.compile',
			'1c-agy-tools.cf.decompile',
			'1c-agy-tools.cfe.compile',
			'1c-agy-tools.cfe.decompile',
			'1c-agy-tools.epf.compileProcessor',
			'1c-agy-tools.epf.decompileProcessor',
			'1c-agy-tools.epf.compileReport',
			'1c-agy-tools.epf.decompileReport',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
		}
	});
});

suite('mcpCommandPolicy: служебные команды представлений', () => {
	test('команды, которые заводит сам VS Code, скрыты', () => {
		for (const id of [
			'1c-agy-tools.open',
			'1c-agy-tools.removeView',
			'1c-agy-tools.toggleVisibility',
			'1c-agy-tools.resetViewLocation',
			'1c-agy-tools.resetViewContainerLocation',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), false, id);
		}
	});

	test('внутренние команды расширения скрыты', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.refresh'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.open'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.recreate'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.revealInTree'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.baseSetReady'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.ensure'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.createBuildFile'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.addVariant'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.row.dG9vbHMvc3ludGF4'), false);
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.server.statusBarRefresh'), false);
		// создание служебных файлов по конкретному виду агенту доступно
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.serviceFiles.createEnvJson'), true);
	});
});

suite('mcpCommandPolicy: сеансы информационной базы', () => {
	test('команды сеансов доступны агенту и возвращают исход', () => {
		for (const id of [
			'1c-agy-tools.session.lock',
			'1c-agy-tools.session.unlock',
			'1c-agy-tools.session.kill',
			'1c-agy-tools.session.checkClosed',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
			assert.strictEqual(commandSupportsWait(id), true, id);
		}
	});
});

suite('mcpCommandPolicy: регламентные задания', () => {
	test('команды заданий доступны агенту и возвращают исход', () => {
		for (const id of ['1c-agy-tools.session.lockJobs', '1c-agy-tools.session.unlockJobs']) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
			assert.strictEqual(commandSupportsWait(id), true, id);
		}
	});
});

suite('mcpCommandPolicy: пайплайны', () => {
	test('запуск цепочки доступен агенту и возвращает исход', () => {
		assert.strictEqual(isCommandExposedToMcp('1c-agy-tools.pipelines.run'), true);
		assert.strictEqual(commandSupportsWait('1c-agy-tools.pipelines.run'), true);
	});

	test('конструкторы агенту не публикуются: файлы он правит напрямую', () => {
		for (const id of [
			'1c-agy-tools.pipelines.openEditor',
			'1c-agy-tools.hooks.openEditor',
		]) {
			assert.strictEqual(isCommandExposedToMcp(id), false, id);
		}
	});
});

suite('mcpCommandPolicy: стандартный интерфейс OData', () => {
	test('запрос и состав интерфейса доступны агенту и возвращают исход', () => {
		for (const id of ['1c-agy-tools.odata.query', '1c-agy-tools.odata.setup']) {
			assert.strictEqual(isCommandExposedToMcp(id), true, id);
			assert.strictEqual(commandSupportsWait(id), true, id);
			assert.strictEqual(commandRunsInProject(id), true, id);
		}
	});
});

suite('mcpCommandPolicy: регрессия удаления OneScript и OVM (v0.9.83)', () => {
	const extensionRoot = path.resolve(__dirname, '../../..');

	test('удалённые команды OneScript/зависимостей не упоминаются и не классифицируются устаревшими списками в mcpCommandPolicy.ts', () => {
		const policySource = fs.readFileSync(path.join(extensionRoot, 'src/shared/mcpCommandPolicy.ts'), 'utf8');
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
				policySource.includes(suffix),
				false,
				`mcpCommandPolicy.ts содержит устаревшее упоминание удалённой команды ${suffix}`
			);
		}
		for (const suffix of removedHidden) {
			const id = `1c-agy-tools.${suffix}`;
			assert.strictEqual(
				isCommandExposedToMcp(id),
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
