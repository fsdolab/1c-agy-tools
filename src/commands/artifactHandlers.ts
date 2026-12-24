/**
 * Функциональные обработчики команд панели «Артефакты проекта».
 *
 * @module commands/artifactHandlers
 */

import * as path from 'node:path';
import * as vscode from 'vscode';

/** Открывает артефакт проекта в редакторе VS Code. */
export async function openArtifact(artifactUri: vscode.Uri): Promise<void> {
	await vscode.commands.executeCommand('vscode.open', artifactUri);
}

/** Удаляет выбранный артефакт проекта после подтверждения пользователем. */
export async function deleteArtifact(artifactUri: vscode.Uri): Promise<void> {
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
