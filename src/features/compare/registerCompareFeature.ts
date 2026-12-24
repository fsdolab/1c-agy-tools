/**
 * Регистрация команд сравнения и объединения конфигураций 1С:EDT.
 *
 * Поддерживает:
 * - `1c-agy-tools.compare.open` (`COMPARE_OPEN_COMMAND`, принимает `CompareOpenArgs`, URI или узел проекта);
 * - `1c-agy-tools.compare.withGitRef` (сравнение проекта с веткой, тегом или коммитом Git);
 * - `1c-agy-tools.compare.withDirectory` (сравнение проекта с каталогом EDT / XML или `.cf`/`.cfe`);
 * - `1c-agy-tools.compare.withInfobase` (сравнение проекта с информационной базой 1С, с защитой `DEMOAI27-STR`);
 * - `1c-agy-tools.compare.executeMerge` (применение объединения в активной панели сравнения).
 *
 * @module registerCompareFeature
 */

import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { COMPARE_OPEN_COMMAND, type CompareOpenArgs } from '../../shared/compareCommandContract';
import { readInfobaseLinksSync } from '../../shared/infobaseLinksContract';
import { readInfobases } from '../../shared/runtime/platformLocator';
import { currentRoot, listProjects } from '../../shared/workspace/activeProjectState';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { assertSafeInfobaseOperation } from '../ibases/infobaseLinksStore';
import {
	normalizeCompareOpenArgs,
	openCompareMergePanel,
	triggerExecuteMergeOnActivePanel,
} from './compareMergePanel';

const execFileAsync = promisify(execFile);

export { COMPARE_OPEN_COMMAND };
export const COMPARE_WITH_GIT_REF_COMMAND = '1c-agy-tools.compare.withGitRef';
export const COMPARE_WITH_DIRECTORY_COMMAND = '1c-agy-tools.compare.withDirectory';
export const COMPARE_WITH_INFOBASE_COMMAND = '1c-agy-tools.compare.withInfobase';
export const COMPARE_EXECUTE_MERGE_COMMAND = '1c-agy-tools.compare.executeMerge';

async function resolveProjectRootForCommand(rawArg?: unknown): Promise<string | undefined> {
	if (rawArg instanceof vscode.Uri && rawArg.scheme === 'file') {
		return rawArg.fsPath;
	}
	if (typeof rawArg === 'string' && rawArg.trim()) {
		return rawArg.trim();
	}
	if (rawArg && typeof rawArg === 'object') {
		const rec = rawArg as Record<string, unknown>;
		if (typeof rec.root === 'string' && rec.root.trim()) {
			return rec.root.trim();
		}
		if (rec.project && typeof rec.project === 'object') {
			const proj = rec.project as Record<string, unknown>;
			if (typeof proj.root === 'string' && proj.root.trim()) {
				return proj.root.trim();
			}
		}
	}

	const active = currentRoot();
	if (active) {
		return active;
	}
	const projects = await listProjects();
	if (projects.length === 1) {
		return projects[0].root;
	}
	if (projects.length > 1) {
		const picked = await vscode.window.showQuickPick(
			projects.map((p) => ({
				label: p.configuration?.name || p.name,
				description: p.root,
				root: p.root,
			})),
			{ placeHolder: 'Выберите основной проект для сравнения' }
		);
		return picked?.root;
	}
	return undefined;
}

async function pickGitRef(repoDir: string): Promise<string | undefined> {
	let refs: string[] = ['HEAD'];
	try {
		const { stdout } = await execFileAsync(
			'git',
			['-C', repoDir, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes', 'refs/tags'],
			{ timeout: 10_000 }
		);
		const parsed = stdout
			.split(/\r?\n/)
			.map((l) => l.trim())
			.filter(Boolean);
		refs = [...new Set(['HEAD', ...parsed])].slice(0, 100);
	} catch {
		refs = ['HEAD'];
	}

	const CUSTOM_REF = '$(edit) Ввести имя ветки, тега или хэш коммита…';
	const picked = await vscode.window.showQuickPick([...refs, CUSTOM_REF], {
		placeHolder: `Выберите ветку, тег или коммит Git для сравнения с «${path.basename(repoDir)}»`,
	});
	if (!picked) {
		return undefined;
	}
	if (picked === CUSTOM_REF) {
		const custom = await vscode.window.showInputBox({
			prompt: 'Укажите ветку, тег или SHA коммита Git',
			value: 'HEAD',
		});
		return custom?.trim() || undefined;
	}
	return picked;
}

/**
 * Регистрирует команды и окно сравнения и объединения 1C:EDT.
 */
export function registerCompareFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	const openCmd = vscode.commands.registerCommand('1c-agy-tools.compare.open', async (arg?: unknown) => {
		const normalized = normalizeCompareOpenArgs(arg);
		await openCompareMergePanel(context, normalized);
	});

	const withGitRefCmd = vscode.commands.registerCommand('1c-agy-tools.compare.withGitRef', async (arg?: unknown) => {
		if (!ensureWorkspaceTrusted('сравнение проекта с веткой или коммитом Git')) {
			return;
		}
		const root = await resolveProjectRootForCommand(arg);
		if (!root) {
			void vscode.window.showWarningMessage('Не найден проект 1С для сравнения с Git.');
			return;
		}
		const gitRef = await pickGitRef(root);
		if (!gitRef) {
			return;
		}
		const args: CompareOpenArgs = {
			mode: 'twoWay',
			main: {
				kind: 'workspaceProject',
				target: root,
				label: path.basename(root),
			},
			other: {
				kind: 'gitRef',
				target: root,
				gitRef,
				label: `${path.basename(root)}@${gitRef}`,
			},
		};
		await openCompareMergePanel(context, args);
	});

	const withDirectoryCmd = vscode.commands.registerCommand('1c-agy-tools.compare.withDirectory', async (arg?: unknown) => {
		const root = await resolveProjectRootForCommand(arg);
		if (!root) {
			void vscode.window.showWarningMessage('Не найден основной проект 1С для сравнения с каталогом.');
			return;
		}
		const picked = await vscode.window.showOpenDialog({
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			openLabel: 'Выбрать каталог EDT или XML для сравнения',
		});
		if (!picked?.[0]) {
			return;
		}
		const otherDir = picked[0].fsPath;
		const args: CompareOpenArgs = {
			mode: 'twoWay',
			main: {
				kind: 'workspaceProject',
				target: root,
				label: path.basename(root),
			},
			other: {
				kind: 'fileSystem',
				target: otherDir,
				label: path.basename(otherDir),
			},
		};
		await openCompareMergePanel(context, args);
	});

	const withInfobaseCmd = vscode.commands.registerCommand('1c-agy-tools.compare.withInfobase', async (arg?: unknown) => {
		if (!ensureWorkspaceTrusted('сравнение проекта с информационной базой 1С')) {
			return;
		}
		const root = await resolveProjectRootForCommand(arg);
		if (!root) {
			void vscode.window.showWarningMessage('Не найден основной проект 1С для сравнения с ИБ.');
			return;
		}

		const links = readInfobaseLinksSync(root).links;
		const v8i = readInfobases();
		const items: Array<vscode.QuickPickItem & { connect?: string; ibName?: string; ibUser?: string }> = [];

		for (const link of links) {
			items.push({
				label: `$(link) ${link.name}`,
				description: link.connect,
				detail: 'Привязанная ИБ проекта',
				connect: link.connect,
				ibName: link.name,
				ibUser: link.ibUser,
			});
		}
		for (const ib of v8i) {
			items.push({
				label: ib.name,
				description: ib.connect,
				detail: ib.folder === '/' ? 'ibases.v8i' : `ibases.v8i · ${ib.folder}`,
				connect: ib.connect,
				ibName: ib.name,
			});
		}

		if (items.length === 0) {
			const manual = await vscode.window.showInputBox({
				prompt: 'Укажите строку подключения к ИБ (кроме DEMOAI27-STR)',
				placeHolder: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			});
			if (!manual?.trim()) {
				return;
			}
			items.push({ label: manual.trim(), connect: manual.trim(), ibName: 'Информационная база' });
		}

		const picked = items.length === 1 && !links.length && !v8i.length
			? items[0]
			: await vscode.window.showQuickPick(items, {
					placeHolder: 'Выберите информационную базу 1С для сравнения',
					matchOnDescription: true,
				});
		if (!picked?.connect) {
			return;
		}

		assertSafeDevIbConnection(
			picked.connect,
			process.env.SYNC_IB_CONNECTION,
			parseProtectedIbPatterns(process.env.PROTECTED_IB_PATTERNS),
			parseAllowedDbs(process.env.RUNTIME_1C_ALLOWED_DBS)
		);
		assertSafeInfobaseOperation(picked.connect, root);

		const args: CompareOpenArgs = {
			mode: 'twoWay',
			main: {
				kind: 'workspaceProject',
				target: root,
				label: path.basename(root),
			},
			other: {
				kind: 'infobase',
				target: picked.connect,
				label: picked.ibName ?? picked.label,
				...(picked.ibUser ? { ibUser: picked.ibUser } : {}),
			},
		};
		await openCompareMergePanel(context, args);
	});

	const executeMergeCmd = vscode.commands.registerCommand('1c-agy-tools.compare.executeMerge', async () => {
		await triggerExecuteMergeOnActivePanel(context);
	});

	return [openCmd, withGitRefCmd, withDirectoryCmd, withInfobaseCmd, executeMergeCmd];
}
