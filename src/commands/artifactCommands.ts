/**
 * Базовые действия над артефактами в дереве «Артефакты проекта» (открыть, удалить).
 *
 * @module artifactCommands
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { BaseCommand } from './baseCommand';

/**
 * Команды управления артефактами (без vrunner-сборки/разборки).
 */
export class ArtifactCommands extends BaseCommand {
	/**
	 * Открыть в редакторе. URI уже разрешён: для исходников артефактов — корневой XML, не каталог.
	 */
	async open(artifactUri: vscode.Uri): Promise<void> {
		await vscode.commands.executeCommand('vscode.open', artifactUri);
	}

	/** Удалить артефакт (файл или каталог). */
	async delete(artifactUri: vscode.Uri): Promise<void> {
		const name = path.basename(artifactUri.fsPath);
		const confirm = await vscode.window.showWarningMessage(
			`Удалить «${name}»?`,
			{ modal: true },
			'Удалить'
		);
		if (confirm !== 'Удалить') {
			return;
		}
		await vscode.workspace.fs.delete(artifactUri, { recursive: true });
		await vscode.commands.executeCommand('1c-agy-tools.artifacts.refresh');
	}
}
