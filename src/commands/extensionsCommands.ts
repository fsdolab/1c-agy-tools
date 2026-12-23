/**
 * Команды работы с исходным кодом расширений (конвертация форматов EDT ↔ Конфигуратор).
 *
 * @module extensionsCommands
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { BaseCommand } from './baseCommand';
import { findExtension } from '../features/extensions/extensionSelection';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';
import { resolveProjectLayout } from '../shared/projectLayout';
import { CONVERTED_CONFIGURATION_DIR, convertSourcesWithEdt, designerExtensionBase } from '../features/edt/edtConvert';
import { EDT_NOT_FOUND_MESSAGE, readEdtSettings, resolveEdt } from '../features/edt/edtRunner';

/**
 * Команды работы с расширениями через 1С:EDT.
 */
export class ExtensionsCommands extends BaseCommand {
	constructor(_context?: unknown) {
		super();
	}

	/**
	 * Конвертирует исходный код расширения между форматами EDT и конфигуратора.
	 *
	 * @param opts - Опции выполнения
	 */
	async convertExtensionSources(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const workspaceRoot = this.ensureWorkspace();
		if (!workspaceRoot) {
			return;
		}
		if (!resolveEdt(readEdtSettings(workspaceRoot))) {
			return this.reportUnavailable(EDT_NOT_FOUND_MESSAGE, opts);
		}

		const extensions = (await this.activeExtensions()).map((extension) => ({
			...extension,
			folder: path.basename(extension.dir),
		}));
		if (extensions.length === 0) {
			return this.reportUnavailable('В рабочей области нет исходного кода расширений.', opts);
		}

		const wanted = opts?.extensions?.[0];
		let selected = wanted !== undefined
			? findExtension(extensions, wanted)
			: extensions.length === 1 ? extensions[0] : undefined;
		if (!selected && wanted === undefined && opts?.wait !== true) {
			selected = (await vscode.window.showQuickPick(
				extensions.map((extension) => ({ label: extension.name, description: extension.dir, extension })),
				{ title: 'Расширение для конвертации', placeHolder: 'Исходный код какого расширения конвертировать' }
			))?.extension;
			if (!selected) {
				return;
			}
		}
		if (!selected) {
			return this.reportUnavailable(
				wanted === undefined
					? 'Расширений несколько: укажите нужное параметром extensions.'
					: `Расширения «${wanted}» нет среди расширений активной конфигурации.`,
				opts
			);
		}

		const absolute = (dir: string) => path.resolve(workspaceRoot, dir);
		let baseProjectDir: string | undefined;
		if (selected.format === 'edt') {
			const base = (await this.edtBaseProjectResolver(workspaceRoot))(selected.dir);
			baseProjectDir = base === undefined ? undefined : absolute(base);
		} else {
			const layout = await resolveProjectLayout(workspaceRoot);
			const edtConfigurations = [...(layout.configuration ? [layout.configuration] : []), ...layout.others]
				.filter((root) => root.format === 'edt')
				.map((root) => root.dir);
			baseProjectDir = designerExtensionBase(
				absolute(path.join(this.runtime.getOutPath(), CONVERTED_CONFIGURATION_DIR)),
				edtConfigurations
			);
			if (baseProjectDir === undefined) {
				return this.reportUnavailable(
					'Проекту расширения в формате EDT нужен базовый проект: сначала конвертируйте исходный код конфигурации.',
					opts
				);
			}
		}

		const defaultOut = path.join(this.runtime.getOutPath(), 'cfe-converted', selected.name);
		const outputPath = opts?.wait === true
			? defaultOut
			: await this.pickOutputPath(defaultOut, 'Каталог для конвертированного исходного кода');
		if (!outputPath) {
			return;
		}

		const converted = await convertSourcesWithEdt(
			workspaceRoot,
			{
				sourceDir: absolute(selected.dir),
				format: selected.format,
				outputPath: absolute(outputPath),
				baseProjectDir,
			},
			opts?.wait === true
		);
		return this.edtCommandResult(converted, outputPath, opts);
	}
}
