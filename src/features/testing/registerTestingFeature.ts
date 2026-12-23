import { onDidChangeProjectLayout } from '../../shared/projectLayoutWatch';
import { onDidChangeCurrentProject, onDidChangeProjects } from '../../shared/workspaceProjects';
import * as vscode from 'vscode';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { TestingController, type TestingControllerOptions } from './testController';
import { TestFrameworkAdapter } from './frameworkAdapter';
import { VanessaAdapter } from './adapters/vanessaAdapter';
import { YaxunitAdapter } from './adapters/yaxunitAdapter';
import { registerConfigureTestingCommand } from './configureTestingCommand';

/**
 * Результат регистрации фичи тестирования
 */
export interface TestingFeature {
	/** Disposable'ы для context.subscriptions */
	disposables: vscode.Disposable[];
	/** Пересобрать дерево тестов (например, после создания проекта из палитры) */
	rebuild: () => void;
}

/**
 * Дерево тестов в панели тестирования VS Code
 */
export interface TestExplorer extends TestingFeature {
	controller: TestingController;
}

/**
 * Регистрирует интеграцию тестов 1С с панелью тестирования VS Code
 *
 * @param params - Параметры регистрации
 * @returns Disposable'ы и пересборка дерева
 */
export function registerTestingFeature(params: {
	isProjectRef: { current: boolean };
	context?: vscode.ExtensionContext;
}): TestingFeature {
	const runtime = ProjectRuntimeContext.getInstance(params.context);
	const configureCommand = registerConfigureTestingCommand(runtime);
	const explorer = registerTestExplorer({
		isProjectRef: params.isProjectRef,
		adapters: [
			new VanessaAdapter(runtime, params.context),
			new YaxunitAdapter(runtime),
		],
		runtime
	});
	return {
		disposables: [
			...explorer.disposables,
			configureCommand,
		],
		rebuild: explorer.rebuild
	};
}

/**
 * Создаёт TestController текущего проекта и пересобирает дерево при смене проекта,
 * его раскладки и настроек группы test
 *
 * Контроллер есть всегда: выключенная у проекта панель (test.panelEnabled) даёт пустое
 * дерево, и оно строится, когда панель включают или выбирают другой проект.
 *
 * @param params - Адаптеры фреймворков и параметры контроллера
 * @returns Контроллер, его подписки и пересборка дерева
 */
export function registerTestExplorer(params: {
	isProjectRef: { current: boolean };
	adapters: TestFrameworkAdapter[];
	runtime: ProjectRuntimeContext;
	controllerOptions?: TestingControllerOptions;
}): TestExplorer {
	const controller = new TestingController(
		params.adapters,
		params.runtime,
		params.isProjectRef,
		params.controllerOptions
	);

	// Чистим устаревшие каталоги отчётов прошлых сессий и строим дерево
	void controller.cleanupAllReports().then(() => controller.scheduleRebuild());

	const onConfigChange = vscode.workspace.onDidChangeConfiguration((event) => {
		const root = controller.root;
		if (event.affectsConfiguration('1c-agy-tools.test', root ? vscode.Uri.file(root) : undefined)) {
			controller.scheduleRebuild();
		}
	});
	// Корни поиска тестов берутся из раскладки: новое расширение или обработка меняет состав дерева
	const onLayoutChange = onDidChangeProjectLayout(() => controller.scheduleRebuild());
	const onProjectsChange = onDidChangeProjects(() => controller.scheduleRebuild());
	const onCurrentProjectChange = onDidChangeCurrentProject((change) => controller.setProject(change.current));

	// FileSystemWatcher не шлёт события по файлам при переименовании/удалении
	// КАТАЛОГА — пересобираем дерево, чтобы не оставались элементы со старыми URI
	const onRename = vscode.workspace.onDidRenameFiles(() => controller.scheduleRebuild());
	const onDelete = vscode.workspace.onDidDeleteFiles(() => controller.scheduleRebuild());

	return {
		controller,
		disposables: [
			controller,
			onConfigChange,
			onLayoutChange,
			onProjectsChange,
			onCurrentProjectChange,
			onRename,
			onDelete
		],
		rebuild: () => controller.scheduleRebuild()
	};
}
