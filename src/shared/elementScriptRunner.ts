/**
 * Интеграция раннера Языка 1С:Элемент Скрипт (`executor` / `*.sbsl`) с VS Code / Antigravity.
 * @module elementScriptRunner
 */

import * as fssync from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	executeElementScriptProcess,
	findElementExecutor,
	type ElementScriptOptions,
	type ElementScriptResult,
} from './elementScriptCore';
import { parseDotEnv } from './runtime/envConfigStore';
import { logger } from './runtime/structuredLogger';
import { projectConfiguration } from './workspace/projectContextAdapter';
import { currentRoot } from './workspace/activeProjectState';

const log = logger.scope('element');

/**
 * Возвращает путь к `executor` из настроек проекта, `.env` (`ELEMENT_EXECUTOR_PATH`),
 * системного PATH или стандартных путей ОС.
 */
export function resolveProjectElementExecutor(root: string | undefined = currentRoot()): string | undefined {
	const config = projectConfiguration(root);
	const fromSetting = config.get<string>('element.path', '').trim();
	if (fromSetting) {
		const found = findElementExecutor(fromSetting, process.env, root ?? process.cwd());
		if (found) {
			return found;
		}
	}

	if (root) {
		const envPath = path.join(root, '.env');
		if (fssync.existsSync(envPath)) {
			try {
				const envVars = parseDotEnv(fssync.readFileSync(envPath, 'utf8'));
				const fromDotEnv = envVars.get('ELEMENT_EXECUTOR_PATH')?.trim();
				if (fromDotEnv) {
					const found = findElementExecutor(fromDotEnv, process.env, root);
					if (found) {
						return found;
					}
				}
			} catch {
				// Игнорируем ошибку чтения .env, переходим к поиску в PATH
			}
		}
	}

	return findElementExecutor(undefined, process.env, root ?? process.cwd());
}

/**
 * Возвращает путь к встроенному в расширение `.sbsl`-скрипту из `resources/sbsl/`.
 */
export function bundledSbslScriptPath(context: vscode.ExtensionContext, fileName: string): string {
	return path.join(context.extensionPath, 'resources', 'sbsl', fileName);
}

/**
 * Запускает `.sbsl`-скрипт через `executor` с логированием в общий Output-канал.
 */
export async function runElementScript(
	scriptPath: string,
	options: ElementScriptOptions = {},
	root: string | undefined = currentRoot()
): Promise<ElementScriptResult | undefined> {
	const executorPath = resolveProjectElementExecutor(root);
	if (!executorPath) {
		log.warn('Интерпретатор 1С:Элемент Скрипт (executor) не найден.');
		return undefined;
	}

	log.info(`Запуск 1С:Элемент Скрипт: ${scriptPath}${options.method ? `::${options.method}` : ''}`);
	const result = await executeElementScriptProcess(executorPath, scriptPath, {
		...options,
		cwd: options.cwd ?? root,
	});
	if (result.stdout.trim()) {
		log.info(result.stdout.trim());
	}
	if (result.stderr.trim()) {
		log.warn(result.stderr.trim());
	}
	return result;
}
