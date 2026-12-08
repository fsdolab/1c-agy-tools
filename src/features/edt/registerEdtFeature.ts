/**
 * Подключение команд 1С:EDT.
 *
 * @module registerEdtFeature
 */

import * as vscode from 'vscode';
import { inCurrentProject } from '../../commands/projectScope';
import {
	exportFromEdt,
	formatEdtModules,
	importToEdt,
	openInEdt,
	showEdtProjectInfo,
	sortEdtProject,
	validateEdtProject,
} from './edtCommands';
import { disposeEdtDiagnostics } from './edtDiagnostics';

/**
 * Регистрирует команды EDT.
 *
 * @returns Подписки фичи
 */
export function registerEdtFeature(): vscode.Disposable[] {
	return [
		new vscode.Disposable(disposeEdtDiagnostics),
		vscode.commands.registerCommand('1c-agy-tools.edt.import', inCurrentProject(importToEdt)),
		vscode.commands.registerCommand('1c-agy-tools.edt.export', inCurrentProject(exportFromEdt)),
		vscode.commands.registerCommand('1c-agy-tools.edt.validate', inCurrentProject(validateEdtProject)),
		vscode.commands.registerCommand('1c-agy-tools.edt.formatModules', inCurrentProject(formatEdtModules)),
		vscode.commands.registerCommand('1c-agy-tools.edt.sortProject', inCurrentProject(sortEdtProject)),
		vscode.commands.registerCommand('1c-agy-tools.edt.projectInfo', inCurrentProject(showEdtProjectInfo)),
		vscode.commands.registerCommand('1c-agy-tools.run.edt', inCurrentProject(openInEdt)),
	];
}
