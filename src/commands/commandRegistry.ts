import * as vscode from 'vscode';
import { ConfigurationCommands } from './configurationCommands';
import { ExtensionsCommands } from './extensionsCommands';
import { ProjectSetupCommands } from './projectSetupCommands';
import { RunCommands } from './runCommands';
import { TestCommands } from './testCommands';
import { PipelineCommands } from './pipelineCommands';
import { HooksCommands } from './hooksCommands';
import { WorkspaceTasksCommands } from './workspaceTasksCommands';
import { ArtifactCommands } from './artifactCommands';
import { ServiceFilesCommands } from './serviceFilesCommands';
import { ODataCommands } from './odataCommands';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';
import { isAgentOptions, agentInteractiveError, uiOnlyHandler } from '../shared/agentGate';
import { askGithubToken, forgetGithubToken } from '../shared/githubToken';
import { withWorkspaceTrust } from '../shared/workspaceTrust';
import { inCurrentProject, inProjectOf } from './projectScope';

/** Команда, которая выполняется в проекте, текущем на момент вызова. */
function registerProjectCommand<A extends unknown[], R>(id: string, handler: (...args: A) => R): vscode.Disposable {
	return vscode.commands.registerCommand(id, inCurrentProject(handler));
}

/**
 * Объект со всеми командами расширения
 */
interface Commands {
	configuration: ConfigurationCommands;
	extensions: ExtensionsCommands;
	projectSetup: ProjectSetupCommands;
	run: RunCommands;
	test: TestCommands;
	workspaceTasks: WorkspaceTasksCommands;
	artifact: ArtifactCommands;
	serviceFiles: ServiceFilesCommands;
	pipelines: PipelineCommands;
	hooks: HooksCommands;
	odata: ODataCommands;
}

/**
 * Регистрация доверенной команды проекта с поддержкой CommandExecutionOptions (MCP wait: true).
 */
function registerRuntimeCommand(
	id: string,
	handler: (opts?: CommandExecutionOptions) => Promise<StructuredCommandResult | void>
): vscode.Disposable {
	return registerProjectCommand(id, withWorkspaceTrust(id, handler));
}

/**
 * Доверенная команда проекта с произвольными аргументами.
 */
function registerRunningCommand<A extends unknown[]>(
	id: string,
	handler: (...args: A) => unknown
): vscode.Disposable {
	return registerProjectCommand(id, withWorkspaceTrust(id, handler));
}

/**
 * Регистрирует все команды расширения
 *
 * @param context - Контекст расширения VS Code
 * @param commands - Объекты команд
 * @returns Массив Disposable для подписки в context.subscriptions
 */
export function registerCommands(
	context: vscode.ExtensionContext,
	commands: Commands
): vscode.Disposable[] {
	const disposables: vscode.Disposable[] = [];

	// Команды служебных файлов
	const serviceFilesCommands = [
		registerProjectCommand('1c-agy-tools.serviceFiles.create', uiOnlyHandler(
			'Используйте serviceFiles.createRecommendedSet, createGitignore, createGitattributes или serviceFiles.ensure с id файла.',
			() => commands.serviceFiles.pickAndCreate()
		)),
		registerProjectCommand('1c-agy-tools.serviceFiles.ensure', (specId?: unknown, opts?: unknown) => {
			if (typeof specId === 'string') {
				// второй аргумент-объект — агентный вызов: без окна выбора секций
				return commands.serviceFiles.ensure(specId, isAgentOptions(opts), createOnlyOf(opts));
			}
			if (isAgentOptions(specId)) {
				return agentInteractiveError('Передайте id служебного файла строкой (например, launchProfile).');
			}
			return commands.serviceFiles.pickAndCreate();
		}),
		registerProjectCommand('1c-agy-tools.serviceFiles.createGitignore', () =>
			commands.serviceFiles.createGitignore()
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.createGitattributes', () =>
			commands.serviceFiles.createGitattributes()
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.createRecommendedSet', () =>
			commands.serviceFiles.createRecommendedSet()
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.baseSetReady', () =>
			commands.serviceFiles.createRecommendedSet()
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.recreate', (element?: unknown) =>
			commands.serviceFiles.recreate(element)
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.createBuildFile', (relPath?: unknown, opts?: unknown) =>
			commands.serviceFiles.createBuildFile(relPath, createOnlyOf(opts))
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addVariant', (kind?: unknown) =>
			commands.serviceFiles.addVariant(kind)
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addVanessa', () =>
			commands.serviceFiles.addVariant('vanessa')
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addYaxunit', () =>
			commands.serviceFiles.addVariant('yaxunit')
		),
	];
	disposables.push(...serviceFilesCommands);

	// Пайплайны и хуки: автоматизация вокруг команд расширения
	const pipelineCommands = [
		registerRuntimeCommand('1c-agy-tools.pipelines.run', (opts) =>
			commands.pipelines.run(opts)
		),
		registerRunningCommand('1c-agy-tools.pipelines.runWith', uiOnlyHandler(
			'Окружение прогона выбирается в окне VS Code; агенту — pipelines.run с параметром environment.',
			(source?: unknown) => commands.pipelines.runWith(source as { pipelineId?: string } | undefined)
		)),
		registerProjectCommand('1c-agy-tools.pipelines.openEditor', (pipelineId?: string) =>
			commands.pipelines.openEditor(typeof pipelineId === 'string' ? pipelineId : undefined)
		),
		registerProjectCommand('1c-agy-tools.pipelines.addTemplates', () =>
			commands.pipelines.addTemplates()
		),
		registerProjectCommand('1c-agy-tools.hooks.openEditor', (commandId?: string) =>
			commands.hooks.openEditor(typeof commandId === 'string' ? commandId : undefined)
		),
	];

	// Команды конвертации исходников конфигурации и расширений (1С:EDT)
	const configurationCommands = [
		registerRuntimeCommand('1c-agy-tools.cf.convert', (opts) =>
			commands.configuration.convertSources(opts)
		),
		registerRuntimeCommand('1c-agy-tools.cfe.convert', (opts) =>
			commands.extensions.convertExtensionSources(opts)
		),
	];

	// Команды настройки проекта и компонентов
	const projectSetupCommands = [
		// Создают проект и делают его текущим: корень вызова не закрепляется
		vscode.commands.registerCommand('1c-agy-tools.dependencies.initializeProjectStructure', () => {
			commands.projectSetup.initializeProjectStructure();
		}),
		vscode.commands.registerCommand('1c-agy-tools.projects.create', () => {
			commands.projectSetup.createProjectFromWelcome(context);
		}),
		registerProjectCommand('1c-agy-tools.components.setGithubToken', uiOnlyHandler(
			'Токен вводит пользователь в поле с маскировкой; агенту секрет не передаётся.',
			() => askGithubToken()
		)),
		registerProjectCommand('1c-agy-tools.components.forgetGithubToken', () => {
			void forgetGithubToken();
		})
	];

	// Команды запуска 1С
	const runCommands = [
		registerRuntimeCommand('1c-agy-tools.run.enterprise', (opts) =>
			commands.run.runEnterprise(opts)
		),
		registerRuntimeCommand('1c-agy-tools.run.designer', (opts) =>
			commands.run.runDesigner(opts)
		)
	];

	// Стандартный интерфейс OData: запросы к данным
	const odataCommands = [
		registerRuntimeCommand('1c-agy-tools.odata.query', (opts) => commands.odata.query(opts)),
		registerProjectCommand('1c-agy-tools.odata.openConsole', () => commands.odata.openConsole()),
	];

	// Команды тестирования
	const testCommands = [
		registerRuntimeCommand('1c-agy-tools.test.vanessa', (opts) =>
			commands.test.runVanessa('normal', opts)
		),
		registerRuntimeCommand('1c-agy-tools.test.yaxunit', (opts) =>
			commands.test.runYAxUnit(opts)
		),
		registerRuntimeCommand('1c-agy-tools.test.allure', (opts) =>
			commands.test.generateAllureReport(opts)
		),
	];

	// Узел артефакта выполняется в проекте своего файла, выбор проекта не меняется
	const onArtifactNode = (handler: (uri: vscode.Uri) => Promise<void>) => (element: vscode.TreeItem): void => {
		const uri = element.resourceUri;
		if (uri) {
			void inProjectOf(uri, () => handler(uri));
		}
	};
	const artifactCommands = [
		vscode.commands.registerCommand('1c-agy-tools.artifacts.open', (element: vscode.TreeItem) => {
			const openUri =
				(element as vscode.TreeItem & { openTargetUri?: vscode.Uri }).openTargetUri ??
				element.resourceUri;
			if (openUri) {
				void inProjectOf(openUri, () => commands.artifact.open(openUri));
			}
		}),
		// Удаление файла сборки процессов не запускает
		vscode.commands.registerCommand(
			'1c-agy-tools.artifacts.delete',
			onArtifactNode((uri) => commands.artifact.delete(uri))
		),
	];

	disposables.push(
		...pipelineCommands,
		...configurationCommands,
		...projectSetupCommands,
		...runCommands,
		...odataCommands,
		...testCommands,
		...artifactCommands
	);

	return disposables;
}

/** Щелчок по отсутствующей строке панели: создать файл и не открывать его. */
function createOnlyOf(opts: unknown): boolean {
	return typeof opts === 'object' && opts !== null && (opts as { createOnly?: unknown }).createOnly === true;
}

