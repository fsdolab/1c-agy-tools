import * as vscode from 'vscode';
import { VRunnerManager } from '../../shared/vrunnerManager';
import { SyntaxCheckDiagnostics } from './syntaxCheckDiagnostics';
import { BslEdtDiagnostics } from './bslEdtDiagnostics';

/**
 * Регистрирует диагностику синтаксического контроля (ошибки vrunner syntax-check
 * в панели Problems) и команды ручного обновления/очистки.
 *
 * @returns Disposable'ы фичи (коллекция диагностик, watcher'ы, команды)
 */
export function registerDiagnosticsFeature(): vscode.Disposable[] {
	const vrunner = VRunnerManager.getInstance();
	const diagnostics = new SyntaxCheckDiagnostics(vrunner);
	const bslEdtDiagnostics = new BslEdtDiagnostics();

	return [
		diagnostics,
		bslEdtDiagnostics,
		vscode.commands.registerCommand('1c-agy-tools.syntaxCheck.refresh', () =>
			diagnostics.refresh()
		),
		vscode.commands.registerCommand('1c-agy-tools.syntaxCheck.clear', () =>
			diagnostics.clear()
		),
	];
}
