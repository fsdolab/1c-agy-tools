/**
 * Наблюдатель за файлом `HEAD` git-репозитория проекта.
 *
 * @module runtime/gitRefWatcher
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { gitHeadFile } from './envConfigStore';

/**
 * Следит за файлом `HEAD`, откуда читается `${gitBranch}`.
 */
export function watchGitHead(root: string, onChange: () => void): vscode.Disposable {
	const head = gitHeadFile(root);
	if (head === undefined) {
		return new vscode.Disposable(() => undefined);
	}
	const watcher = vscode.workspace.createFileSystemWatcher(
		new vscode.RelativePattern(path.dirname(head), path.basename(head))
	);
	return vscode.Disposable.from(
		watcher,
		watcher.onDidChange(onChange),
		watcher.onDidCreate(onChange),
		watcher.onDidDelete(onChange)
	);
}
