/**
 * Функциональные обработчики команд редактора хуков (`.agt/hooks.json`).
 *
 * @module commands/hooksHandlers
 */

import * as vscode from 'vscode';
import { HOOKS_EDITOR_VIEW_TYPE, HooksStudioProvider } from '../features/hooks/hooksStudioProvider';
import {
	HOOKS_FILE_REL_PATH,
	HOOKS_FILE_VERSION,
	hooksFilePath,
	writeHooks,
} from '../shared/hooks/hooksEngine';
import { logger } from '../shared/runtime/structuredLogger';
import { createCommandContext, ensureWorkspace } from './commandExecutor';

const log = logger.scope('hooks');

/** Открывает `.agt/hooks.json` в Studio-редакторе хуков, создавая файл при отсутствии. */
export async function openHooksEditor(commandId?: string): Promise<void> {
	const ctx = createCommandContext();
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	const uri = vscode.Uri.file(hooksFilePath(workspaceRoot));
	try {
		await vscode.workspace.fs.stat(uri);
	} catch {
		await writeHooks(workspaceRoot, { version: HOOKS_FILE_VERSION, hooks: {} });
		log.info(`Создан ${HOOKS_FILE_REL_PATH}`);
	}
	await vscode.commands.executeCommand('vscode.openWith', uri, HOOKS_EDITOR_VIEW_TYPE);
	if (typeof commandId === 'string' && commandId !== '') {
		HooksStudioProvider.revealCommand(commandId);
	}
}
