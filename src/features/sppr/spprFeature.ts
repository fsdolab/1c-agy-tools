/**
 * Интеграция 1С:СППР с проектом 1C:EDT и тестированием Vanessa Automation 1.2.043.1.
 * @module spprFeature
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import { bundledSbslScriptPath, runElementScript } from '../../shared/elementScriptRunner';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { projectConfiguration } from '../../shared/workspace/projectContextAdapter';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import {
	collectSpprTestReportStatus,
	exportVanessaStepsForSppr,
	importSpprScenariosAndRequirements,
} from './spprCore';

const log = logger.scope('sppr');

export interface SpprProjectSettings {
	enabled: boolean;
	exchangeDir: string;
	edtOutputDir: string;
}

/**
 * Читает параметры обмена с 1С:СППР из настроек VS Code и файла `.env` проекта.
 */
export function readSpprSettings(root: string | undefined = currentRoot()): SpprProjectSettings {
	const config = projectConfiguration(root);
	let envVars = new Map<string, string>();
	if (root) {
		const envPath = path.join(root, '.env');
		if (fssync.existsSync(envPath)) {
			try {
				envVars = parseDotEnv(fssync.readFileSync(envPath, 'utf8'));
			} catch {
				// Игнорируем ошибку чтения .env
			}
		}
	}

	const configuredDir = config.get<string>('sppr.path.exchange', '').trim();
	const exchangeDir = configuredDir || envVars.get('SPPR_EXCHANGE_DIR')?.trim() || './sppr';
	const edtOutputDir = envVars.get('EDT_OUTPUT_DIR')?.trim() || './docs/metadata';
	const enabled = config.get<boolean>('sppr.enabled', true);
	return { enabled, exchangeDir, edtOutputDir };
}

async function resolveExchangeDirInteractive(root: string, initialDir: string): Promise<string | undefined> {
	const resolved = path.resolve(root, initialDir);
	if (fssync.existsSync(resolved)) {
		return resolved;
	}
	const choice = await vscode.window.showWarningMessage(
		`Каталог обмена с 1С:СППР не найден: ${resolved}`,
		'Выбрать каталог…',
		'Создать каталог',
		'Отмена'
	);
	if (choice === 'Выбрать каталог…') {
		const picked = await vscode.window.showOpenDialog({
			canSelectFolders: true,
			canSelectMany: false,
			defaultUri: vscode.Uri.file(root),
			title: 'Выберите каталог обмена с 1С:СППР',
		});
		return picked?.[0]?.fsPath;
	}
	if (choice === 'Создать каталог') {
		fssync.mkdirSync(resolved, { recursive: true });
		return resolved;
	}
	return undefined;
}

/**
 * Регистрирует команды интеграции с 1С:СППР.
 */
export function registerSpprFeature(context: vscode.ExtensionContext): vscode.Disposable[] {
	return [
		vscode.commands.registerCommand('1c-agy-tools.sppr.importFromSppr', async () => {
			const root = currentRoot();
			if (!root) {
				void vscode.window.showWarningMessage('Откройте проект 1C:EDT для синхронизации с 1С:СППР.');
				return;
			}
			const settings = readSpprSettings(root);
			const exchangeDir = await resolveExchangeDirInteractive(root, settings.exchangeDir);
			if (!exchangeDir) {
				return;
			}

			try {
				// При наличии интерпретатора 1С:Элемент выполняем также сценарий sppr_bridge.sbsl
				const sbslPath = bundledSbslScriptPath(context, 'sppr_bridge.sbsl');
				if (fssync.existsSync(sbslPath)) {
					await runElementScript(
						sbslPath,
						{
							method: 'Синхронизировать',
							args: [exchangeDir, root, path.join(root, 'features', 'sppr')],
							cwd: root,
						},
						root
					);
				}

				const res = await importSpprScenariosAndRequirements(
					root,
					exchangeDir,
					settings.edtOutputDir
				);
				notifyQuiet(
					`1С:СППР: импортировано сценариев — ${res.featuresCopied}, требований — ${res.requirementFilesFound}`
				);
				void vscode.window.showInformationMessage(
					`1С:СППР: импортировано ${res.featuresCopied} .feature-файлов и учтено ${res.requirementFilesFound} файлов требований.`
				);
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				log.error(`Ошибка импорта из 1С:СППР: ${msg}`);
				void vscode.window.showErrorMessage(`Ошибка импорта из 1С:СППР: ${msg}`);
			}
		}),

		vscode.commands.registerCommand('1c-agy-tools.sppr.exportStepsToSppr', async () => {
			const root = currentRoot();
			if (!root) {
				void vscode.window.showWarningMessage('Откройте проект 1C:EDT для выгрузки шагов в 1С:СППР.');
				return;
			}
			const settings = readSpprSettings(root);
			try {
				const res = await exportVanessaStepsForSppr(root, settings.exchangeDir);
				notifyQuiet(`1С:СППР: выгружено шагов VA — ${res.stepsCount}`);
				void vscode.window.showInformationMessage(
					`Справочник шагов Vanessa Automation (${res.stepsCount} шагов) сохранён в ${res.outputFilePath}`
				);
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				log.error(`Ошибка выгрузки шагов для 1С:СППР: ${msg}`);
				void vscode.window.showErrorMessage(`Ошибка выгрузки шагов для 1С:СППР: ${msg}`);
			}
		}),

		vscode.commands.registerCommand('1c-agy-tools.sppr.syncAll', async () => {
			const root = currentRoot();
			if (!root) {
				void vscode.window.showWarningMessage('Откройте проект 1C:EDT для полной синхронизации с 1С:СППР.');
				return;
			}
			const settings = readSpprSettings(root);
			const exchangeDir = await resolveExchangeDirInteractive(root, settings.exchangeDir);
			if (!exchangeDir) {
				return;
			}

			try {
				const imported = await importSpprScenariosAndRequirements(root, exchangeDir, settings.edtOutputDir);
				const exported = await exportVanessaStepsForSppr(root, exchangeDir);
				const report = collectSpprTestReportStatus(root, exchangeDir);

				const summary =
					`1С:СППР синхронизирован: импорт .feature (${imported.featuresCopied}), ` +
					`требований (${imported.requirementFilesFound}), выгружено шагов VA (${exported.stepsCount}), ` +
					`файлов отчётов spprreport (${report.reportFiles.length}).`;
				log.info(summary);
				notifyQuiet('Синхронизация с 1С:СППР завершена');
				void vscode.window.showInformationMessage(summary);
			} catch (error) {
				const msg = error instanceof Error ? error.message : String(error);
				log.error(`Ошибка синхронизации с 1С:СППР: ${msg}`);
				void vscode.window.showErrorMessage(`Ошибка синхронизации с 1С:СППР: ${msg}`);
			}
		}),
	];
}
