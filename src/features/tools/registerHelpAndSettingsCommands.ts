import * as vscode from 'vscode';
import { collectEnvironmentSummary } from '../../shared/collectEnvironmentSummary';
import { formatEnvironmentSummary } from '../../shared/environmentSummary';
import { logger } from '../../shared/logger';
import { notifyQuiet } from '../../shared/notify';
import { openExtensionSettings } from './settingsSections';

const log = logger.scope('help');

export const PROJECT_GITHUB_REPO = 'https://github.com/fsdolab/1c-agy-tools';

/**
 * Регистрирует команды помощи и открытия настроек.
 *
 * @param context - Контекст расширения
 * @returns Подписки команд
 */
export function registerHelpAndSettingsCommands(context: vscode.ExtensionContext): vscode.Disposable[] {
	const openCreateIssueCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.openCreateIssue',
		() => {
			void vscode.env.openExternal(
				vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/issues/new?template=bug_report.md`)
			);
		}
	);

	const openDocsCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.openDocs',
		() => {
			void vscode.env.openExternal(
				vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/blob/main/docs/README.md`)
			);
		}
	);

	const openWriteReviewCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.openWriteReview',
		() => {
			void vscode.env.openExternal(
				vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/discussions`)
			);
		}
	);

	const openSponsorCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.openSponsor',
		() => {
			void vscode.env.openExternal(
				vscode.Uri.parse(`${PROJECT_GITHUB_REPO}/blob/main/docs/pro-modules.md`)
			);
		}
	);

	const copyEnvironmentSummaryCommand = vscode.commands.registerCommand(
		'1c-agy-tools.help.copyEnvironmentSummary',
		async () => {
			try {
				const text = formatEnvironmentSummary(await collectEnvironmentSummary(context));
				await vscode.env.clipboard.writeText(text);
				notifyQuiet('Сводка скопирована');
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				log.error(`не удалось скопировать сводку окружения: ${message}`);
				void vscode.window.showWarningMessage('Не удалось скопировать сводку');
			}
		}
	);

	/** Шестерёнка любой панели открывает один и тот же список настроек расширения. */
	const registerSettingsCommand = (commandId: string): vscode.Disposable =>
		vscode.commands.registerCommand(commandId, () => openExtensionSettings());

	const settingsOpenProjectsCommand = registerSettingsCommand('1c-agy-tools.projects.openSettings');
	const settingsOpenToolsCommand = registerSettingsCommand('1c-agy-tools.tools.openSettings');
	const settingsOpenTodoCommand = registerSettingsCommand('1c-agy-tools.todo.openSettings');
	const settingsOpenArtifactsCommand = registerSettingsCommand('1c-agy-tools.artifacts.openSettings');
	const settingsOpenMetadataCommand = registerSettingsCommand('1c-agy-tools.metadata.openSettings');

	return [
		openCreateIssueCommand,
		openDocsCommand,
		openWriteReviewCommand,
		openSponsorCommand,
		copyEnvironmentSummaryCommand,
		settingsOpenProjectsCommand,
		settingsOpenToolsCommand,
		settingsOpenTodoCommand,
		settingsOpenArtifactsCommand,
		settingsOpenMetadataCommand,
	];
}
