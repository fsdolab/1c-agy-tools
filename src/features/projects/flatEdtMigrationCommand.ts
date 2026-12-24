/**
 * Команда безопасной миграции «плоского» проекта 1C:EDT (`.project` + `DT-INF/PROJECT.PMF`
 * в корне каталога) в стандартную структуру рабочей области 1C:EDT (`<dir>/<ProjectName>/` + `.metadata/`).
 *
 * @module flatEdtMigrationCommand
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { isPlainObject } from '../../shared/pipelineCommandCatalog';
import { logger } from '../../shared/runtime/structuredLogger';
import { invalidateProjectLayout } from '../../shared/workspace/layoutScanner';
import { ensureWorkspaceTrusted } from '../../shared/workspace/projectContextAdapter';
import {
	EDT_PROJECT_MOVE_ENTRIES,
	inspectFlatEdtProjectSync,
	migrateFlatEdtProjectFiles,
	type FlatEdtMigrationResult,
} from '../ibases/edtWorkspaceLayout';
import { prepareNativeEdtCli, runNativeProcess } from '../ibases/infobaseNativeOps';

const log = logger.scope('projects');

export const MIGRATE_FLAT_EDT_PROJECT_COMMAND = '1c-agy-tools.projects.migrateFlatEdtProject';

function extractDirectoryArg(arg: unknown): string | undefined {
	if (typeof arg === 'string') {
		return arg.trim() || undefined;
	}
	if (arg instanceof vscode.Uri) {
		return arg.scheme === 'file' ? arg.fsPath : undefined;
	}
	if (isPlainObject(arg)) {
		for (const key of ['solutionRoot', 'root', 'configRoot'] as const) {
			const val = arg[key];
			if (typeof val === 'string' && val.trim()) {
				return val.trim();
			}
		}
	}
	return undefined;
}

/**
 * Выполняет интерактивную проверку, подтверждение и миграцию плоского проекта 1C:EDT
 * в структуру Workspace (`<dir>/<ProjectName>/` + `.metadata/`).
 */
export async function runMigrateFlatEdtProjectCommand(
	arg?: unknown,
	onCompleted?: () => Promise<void> | void
): Promise<FlatEdtMigrationResult | undefined> {
	if (!ensureWorkspaceTrusted('миграция плоского проекта 1C:EDT')) {
		return undefined;
	}

	let targetDir = extractDirectoryArg(arg);
	if (!targetDir) {
		const picked = await vscode.window.showOpenDialog({
			title: 'Выберите плоский проект 1C:EDT для миграции в Workspace',
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			openLabel: 'Выбрать папку проекта',
		});
		targetDir = picked?.[0]?.fsPath;
	}
	if (!targetDir) {
		return undefined;
	}

	const inspection = inspectFlatEdtProjectSync(targetDir);
	if (!inspection.isFlat) {
		void vscode.window.showWarningMessage(
			`Каталог «${inspection.rootDir}» не является плоским проектом 1C:EDT (в корне должны присутствовать .project и DT-INF/PROJECT.PMF или src/Configuration/Configuration.mdo).`
		);
		return undefined;
	}

	if (inspection.foreignMetadataProjects.length > 0) {
		void vscode.window.showErrorMessage(
			`В «${inspection.rootDir}/.metadata» обнаружены другие проекты 1C:EDT (${inspection.foreignMetadataProjects.join(', ')}). Миграция отменена без изменения файлов.`
		);
		return undefined;
	}

	if (inspection.conflicts.length > 0) {
		void vscode.window.showErrorMessage(
			`Невозможно выполнить миграцию проекта «${inspection.projectName}»: ${inspection.conflicts.join('; ')}`
		);
		return undefined;
	}

	const entriesToMove = EDT_PROJECT_MOVE_ENTRIES.filter((entry) =>
		fssync.existsSync(path.join(inspection.rootDir, entry))
	);
	const metadataHint = inspection.hasRootMetadata
		? ' Старая папка .metadata/ будет предварительно сохранена в .agt/migration-backup/.'
		: '';
	const confirm = await vscode.window.showWarningMessage(
		`Перенести файлы проекта 1C:EDT (${entriesToMove.join(', ')}) из «${inspection.rootDir}» в подкаталог «${inspection.targetProjectDir}»? Пользовательские папки (.agt, .env, .git, docs и др.) останутся в корне рабочей области.${metadataHint}`,
		{ modal: true },
		'Мигрировать'
	);
	if (confirm !== 'Мигрировать') {
		return undefined;
	}

	const result = await vscode.window.withProgress(
		{
			location: vscode.ProgressLocation.Notification,
			title: `Миграция проекта 1C:EDT «${inspection.projectName}»`,
			cancellable: true,
		},
		async (progress, token) => {
			progress.report({ message: 'Перенос файлов проекта в подкаталог Workspace…' });
			return migrateFlatEdtProjectFiles(inspection.rootDir, {
				registerProject: async (wsDir, projDir) => {
					progress.report({ message: 'Регистрация проекта в рабочей области 1C:EDT…' });
					const edt = prepareNativeEdtCli(wsDir);
					if (edt.error || !edt.installation) {
						return { ok: false, error: edt.error ?? '1cedtcli не найден.' };
					}
					const res = await runNativeProcess({
						binary: edt.installation.cli,
						args: [...edt.prefixArgs, '-data', wsDir, '-command', 'import', '--project', projDir],
						cwd: wsDir,
						timeoutMs: edt.timeoutMs,
						token,
					});
					if (res.ok) {
						return { ok: true };
					}
					return {
						ok: false,
						error: res.cancelled
							? 'Регистрация в 1C:EDT отменена пользователем.'
							: res.output || `1cedtcli завершился с кодом ${res.exitCode}.`,
					};
				},
			});
		}
	);

	if (result.ok) {
		invalidateProjectLayout(inspection.rootDir);
		try {
			await onCompleted?.();
		} catch (err) {
			log.warn(`не удалось обновить список проектов после миграции: ${err instanceof Error ? err.message : String(err)}`);
		}
		if (result.registeredInEdt) {
			void vscode.window.showInformationMessage(
				`Проект «${result.projectName}» перенесён в «${result.projectDir}» и зарегистрирован в рабочей области 1C:EDT.`
			);
		} else {
			void vscode.window.showWarningMessage(
				result.warning ??
					`Файлы проекта перенесены в «${result.projectDir}», но регистрация в 1C:EDT не выполнена.`
			);
		}
	} else {
		void vscode.window.showErrorMessage(result.error ?? 'Не удалось выполнить миграцию проекта 1C:EDT.');
	}

	return result;
}

/**
 * Регистрирует команду миграции плоского проекта 1C:EDT в VS Code.
 */
export function registerFlatEdtMigrationCommand(
	context: vscode.ExtensionContext,
	onCompleted?: () => Promise<void> | void
): vscode.Disposable {
	const disposable = vscode.commands.registerCommand(
		'1c-agy-tools.projects.migrateFlatEdtProject',
		(arg?: unknown) => runMigrateFlatEdtProjectCommand(arg, onCompleted)
	);
	context.subscriptions.push(disposable);
	return disposable;
}
