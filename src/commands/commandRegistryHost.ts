/**
 * Хост регистрации основных команд расширения без `BaseCommand` и `sync_fs`.
 *
 * Сохраняет буквальные вызовы регистрации команд расширения и
 * обёртки `registerRuntimeCommand` / `registerRunningCommand` с `withWorkspaceTrust`
 * для всех доверенных команд запуска и конвертации.
 *
 * @module commands/commandRegistryHost
 */

import * as vscode from 'vscode';
import { isExecutionOptions } from '../shared/pipelineCommandCatalog';
import { askGithubToken, forgetGithubToken } from '../shared/runtime/componentDownloader';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { withWorkspaceTrust } from '../shared/workspace/projectContextAdapter';
import { deleteArtifact, openArtifact } from './artifactHandlers';
import { inCurrentProject, inProjectOf } from './commandExecutor';
import { convertConfigurationSources } from './configurationHandlers';
import { convertExtensionSources } from './extensionsHandlers';
import { openHooksEditor } from './hooksHandlers';
import { executeODataQuery, openODataConsole } from './odataHandlers';
import {
	addPipelineTemplates,
	openPipelineEditor,
	runPipelineCommand,
	runPipelineWithOptions,
} from './pipelineHandlers';
import { createProjectFromWelcome, initializeProjectStructure } from './projectSetupHandlers';
import { runDesigner, runEnterprise } from './runHandlers';
import {
	addServiceVariantCommand,
	createBuildFileCommand,
	createGitattributes,
	createGitignore,
	createRecommendedSet,
	ensureServiceFile,
	pickAndCreateServiceFile,
	recreateServiceFileCommand,
} from './serviceFilesHandlers';
import { generateAllureReport, runVanessa, runYAxUnit } from './testHandlers';

function registerProjectCommand<A extends unknown[], R>(id: string, handler: (...args: A) => R): vscode.Disposable {
	return vscode.commands.registerCommand(id, inCurrentProject(handler));
}

/**
 * Регистрация доверенной команды проекта с поддержкой `CommandExecutionOptions` (`wait: true`).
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

function createOnlyOf(opts: unknown): boolean {
	return typeof opts === 'object' && opts !== null && (opts as { createOnly?: unknown }).createOnly === true;
}

/**
 * Регистрирует основные команды расширения в VS Code.
 */
export function registerCommands(context: vscode.ExtensionContext): vscode.Disposable[] {
	const serviceFilesCommands = [
		registerProjectCommand('1c-agy-tools.serviceFiles.create', () => pickAndCreateServiceFile()),
		registerProjectCommand('1c-agy-tools.serviceFiles.ensure', (specId?: unknown, opts?: unknown) => {
			if (typeof specId === 'string') {
				return ensureServiceFile(specId, isExecutionOptions(opts), createOnlyOf(opts));
			}
			if (isExecutionOptions(specId)) {
				return {
					success: false,
					exitCode: 1,
					stdout: '',
					stderr: 'Передайте id служебного файла строкой (например, launchProfile).',
				};
			}
			return pickAndCreateServiceFile();
		}),
		registerProjectCommand('1c-agy-tools.serviceFiles.createGitignore', () => createGitignore()),
		registerProjectCommand('1c-agy-tools.serviceFiles.createGitattributes', () => createGitattributes()),
		registerProjectCommand('1c-agy-tools.serviceFiles.createRecommendedSet', () => createRecommendedSet()),
		registerProjectCommand('1c-agy-tools.serviceFiles.baseSetReady', () => createRecommendedSet()),
		registerProjectCommand('1c-agy-tools.serviceFiles.recreate', (element?: unknown) =>
			recreateServiceFileCommand(element)
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.createBuildFile', (relPath?: unknown, opts?: unknown) =>
			createBuildFileCommand(relPath, createOnlyOf(opts))
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addVariant', (kind?: unknown) =>
			addServiceVariantCommand(kind)
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addVanessa', () =>
			addServiceVariantCommand('vanessa')
		),
		registerProjectCommand('1c-agy-tools.serviceFiles.addYaxunit', () =>
			addServiceVariantCommand('yaxunit')
		),
	];

	const pipelineCommands = [
		registerRuntimeCommand('1c-agy-tools.pipelines.run', (opts) => runPipelineCommand(opts)),
		registerRunningCommand('1c-agy-tools.pipelines.runWith', (source?: unknown) =>
			runPipelineWithOptions(source as { pipelineId?: string } | undefined)
		),
		registerProjectCommand('1c-agy-tools.pipelines.openEditor', (pipelineId?: string) =>
			openPipelineEditor(typeof pipelineId === 'string' ? pipelineId : undefined)
		),
		registerProjectCommand('1c-agy-tools.pipelines.addTemplates', () => addPipelineTemplates()),
		registerProjectCommand('1c-agy-tools.hooks.openEditor', (commandId?: string) =>
			openHooksEditor(typeof commandId === 'string' ? commandId : undefined)
		),
	];

	const configurationCommands = [
		registerRuntimeCommand('1c-agy-tools.cf.convert', (opts) => convertConfigurationSources(opts)),
		registerRuntimeCommand('1c-agy-tools.cfe.convert', (opts) => convertExtensionSources(opts)),
	];

	const projectSetupCommands = [
		vscode.commands.registerCommand('1c-agy-tools.dependencies.initializeProjectStructure', () =>
			initializeProjectStructure()
		),
		vscode.commands.registerCommand('1c-agy-tools.projects.create', () => createProjectFromWelcome(context)),
		registerProjectCommand('1c-agy-tools.components.setGithubToken', () => askGithubToken()),
		registerProjectCommand('1c-agy-tools.components.forgetGithubToken', () => {
			void forgetGithubToken();
		}),
	];

	const runCommands = [
		registerRuntimeCommand('1c-agy-tools.run.enterprise', (opts) => runEnterprise(opts)),
		registerRuntimeCommand('1c-agy-tools.run.designer', (opts) => runDesigner(opts)),
	];

	const odataCommands = [
		registerRuntimeCommand('1c-agy-tools.odata.query', (opts) => executeODataQuery(opts)),
		registerProjectCommand('1c-agy-tools.odata.openConsole', () => openODataConsole(context)),
	];

	const testCommands = [
		registerRuntimeCommand('1c-agy-tools.test.vanessa', (opts) => runVanessa(context, 'normal', opts)),
		registerRuntimeCommand('1c-agy-tools.test.yaxunit', (opts) => runYAxUnit(context, opts)),
		registerRuntimeCommand('1c-agy-tools.test.allure', (opts) => generateAllureReport(context, opts)),
	];

	const onArtifactNode = (handler: (uri: vscode.Uri) => Promise<void>) => (element: vscode.TreeItem): void => {
		const uri = element.resourceUri;
		if (uri) {
			void inProjectOf(uri, () => handler(uri));
		}
	};
	const artifactCommands = [
		vscode.commands.registerCommand('1c-agy-tools.artifacts.open', (element: vscode.TreeItem) => {
			const openUri =
				(element as vscode.TreeItem & { openTargetUri?: vscode.Uri }).openTargetUri ?? element.resourceUri;
			if (openUri) {
				void inProjectOf(openUri, () => openArtifact(openUri));
			}
		}),
		vscode.commands.registerCommand(
			'1c-agy-tools.artifacts.delete',
			onArtifactNode((uri) => deleteArtifact(uri))
		),
	];

	return [
		...serviceFilesCommands,
		...pipelineCommands,
		...configurationCommands,
		...projectSetupCommands,
		...runCommands,
		...odataCommands,
		...testCommands,
		...artifactCommands,
	];
}
