/**
 * Команды работы с исходным кодом конфигурации (конвертация форматов EDT ↔ Конфигуратор).
 *
 * @module configurationCommands
 */

import * as path from 'node:path';
import { BaseCommand } from './baseCommand';
import { configurationScope } from '../shared/activeConfiguration';
import { CONVERTED_CONFIGURATION_DIR, convertSourcesWithEdt } from '../features/edt/edtConvert';
import { EDT_NOT_FOUND_MESSAGE, readEdtSettings, resolveEdt } from '../features/edt/edtRunner';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';

/**
 * Команды работы с конфигурацией через 1С:EDT.
 */
export class ConfigurationCommands extends BaseCommand {
	constructor(_context?: unknown) {
		super();
	}

	/**
	 * Конвертирует исходный код конфигурации между форматами EDT и конфигуратора.
	 *
	 * @param opts - Опции выполнения
	 */
	async convertSources(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		if (!resolveEdt(readEdtSettings(workspaceRoot))) {
			return this.reportUnavailable(EDT_NOT_FOUND_MESSAGE, opts);
		}

		const source = (await configurationScope(workspaceRoot)).configuration;
		if (!source) {
			return this.reportUnavailable('В рабочей области нет исходного кода конфигурации.', opts);
		}

		const suffix = source.format === 'edt' ? 'cf-designer' : CONVERTED_CONFIGURATION_DIR;
		const defaultOut = path.join(this.runtime.getOutPath(), suffix);
		const outputPath = opts?.wait === true
			? defaultOut
			: await this.pickOutputPath(defaultOut, 'Каталог для конвертированного исходного кода');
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
		return this.edtCommandResult(converted, outputPath, opts);
	}
}
