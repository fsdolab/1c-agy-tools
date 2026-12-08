import * as vscode from 'vscode';
import { registerRunCommandFileWatcher } from '../shared/runCommandFromFileWatcher';
import { registerServiceFolderDecoration } from '../features/serviceFiles/serviceFolderDecoration';

/**
 * Регистрирует инфраструктурные сервисы расширения (без запуска IPC-канала Cursor MCP).
 */
export function registerInfrastructure(context: vscode.ExtensionContext): void {
	registerRunCommandFileWatcher(context);
	registerServiceFolderDecoration(context);
}
