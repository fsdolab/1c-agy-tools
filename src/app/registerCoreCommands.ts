import * as vscode from 'vscode';
import { registerCommands } from '../commands/commandRegistry';
import { ConfigurationCommands } from '../commands/configurationCommands';
import { ExtensionsCommands } from '../commands/extensionsCommands';
import { ProjectSetupCommands } from '../commands/projectSetupCommands';
import { RunCommands } from '../commands/runCommands';
import { TestCommands } from '../commands/testCommands';
import { PipelineCommands } from '../commands/pipelineCommands';
import { HooksCommands } from '../commands/hooksCommands';
import { WorkspaceTasksCommands } from '../commands/workspaceTasksCommands';
import { ArtifactCommands } from '../commands/artifactCommands';
import { ServiceFilesCommands } from '../commands/serviceFilesCommands';
import { ODataCommands } from '../commands/odataCommands';

export interface CoreCommands {
	workspaceTasks: WorkspaceTasksCommands;
}

export interface CoreCommandsRegistration {
	commands: CoreCommands;
	commandDisposables: vscode.Disposable[];
}

/**
 * Создаёт основные объекты команд и регистрирует команды расширения.
 */
export function registerCoreCommands(
	context: vscode.ExtensionContext
): CoreCommandsRegistration {
	const commandObjects = {
		configuration: new ConfigurationCommands(context),
		extensions: new ExtensionsCommands(context),
		artifact: new ArtifactCommands(),
		projectSetup: new ProjectSetupCommands(context),
		run: new RunCommands(),
		test: new TestCommands(context),
		pipelines: new PipelineCommands(),
		hooks: new HooksCommands(),
		workspaceTasks: new WorkspaceTasksCommands(),
		serviceFiles: new ServiceFilesCommands(),
		odata: new ODataCommands(context),
	};
	const commandDisposables = registerCommands(context, commandObjects);

	return {
		commands: {
			workspaceTasks: commandObjects.workspaceTasks,
		},
		commandDisposables,
	};
}
