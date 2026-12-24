/**
 * Функциональные обработчики команд конвертации исходников конфигурации (1С:EDT).
 *
 * @module commands/configurationHandlers
 */

import * as path from 'node:path';
import {
	CONVERTED_CONFIGURATION_DIR,
	convertSourcesWithEdt,
	EDT_NOT_FOUND_MESSAGE,
	readEdtSettings,
	resolveEdt,
} from '../features/edt/edtCliEngine';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { configurationScope } from '../shared/workspace/layoutScanner';
import {
	createCommandContext,
	edtCommandResult,
	ensureWorkspace,
	pickOutputPath,
	reportUnavailable,
} from './commandExecutor';

/**
 * Конвертирует исходный код конфигурации между форматами 1С:EDT и конфигуратора.
 */
export async function convertConfigurationSources(
	opts?: CommandExecutionOptions
): Promise<StructuredCommandResult | void> {
	const ctx = createCommandContext(undefined, opts);
	const workspaceRoot = ensureWorkspace(ctx);
	if (!workspaceRoot) {
		return;
	}
	if (!resolveEdt(readEdtSettings(workspaceRoot))) {
		return reportUnavailable(EDT_NOT_FOUND_MESSAGE, opts);
	}

	const source = (await configurationScope(workspaceRoot)).configuration;
	if (!source) {
		return reportUnavailable('В рабочей области нет исходного кода конфигурации.', opts);
	}

	const suffix = source.format === 'edt' ? 'cf-designer' : CONVERTED_CONFIGURATION_DIR;
	const defaultOut = path.join(ctx.runtime.getOutPath(), suffix);
	const outputPath =
		opts?.wait === true
			? defaultOut
			: await pickOutputPath(ctx, defaultOut, 'Каталог для конвертированного исходного кода');
	if (!outputPath) {
		return;
	}

	const converted = await convertSourcesWithEdt(
		workspaceRoot,
		{
			sourceDir: source.dir,
			format: source.format,
			outputPath: path.resolve(workspaceRoot, outputPath),
		},
		opts?.wait === true
	);
	return edtCommandResult(converted, outputPath, opts);
}
