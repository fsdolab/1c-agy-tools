/**
 * Функциональные обработчики команд конвертации расширений (CFE) через 1С:EDT.
 *
 * @module commands/extensionsHandlers
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	CONVERTED_CONFIGURATION_DIR,
	convertSourcesWithEdt,
	designerExtensionBaseAsync,
	EDT_NOT_FOUND_MESSAGE,
	readEdtSettings,
	resolveEdt,
} from '../features/edt/edtCliEngine';
import { findExtension } from '../features/extensions/cfeSelectionStore';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { resolveProjectLayout } from '../shared/workspace/layoutScanner';
import {
	activeExtensions,
	createCommandContext,
	edtBaseProjectResolver,
	edtCommandResult,
	ensureWorkspace,
	pickOutputPath,
	reportUnavailable,
} from './commandExecutor';

/**
 * Конвертирует исходный код выбранного расширения между форматами EDT и конфигуратора.
 */
export async function convertExtensionSources(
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

	const extensions = (await activeExtensions(ctx)).map((extension) => ({
		...extension,
		folder: path.basename(extension.dir),
	}));
	if (extensions.length === 0) {
		return reportUnavailable('В рабочей области нет исходного кода расширений.', opts);
	}

	const wanted = opts?.extensions?.[0];
	let selected =
		wanted !== undefined
			? findExtension(extensions, wanted)
			: extensions.length === 1
				? extensions[0]
				: undefined;
	if (!selected && wanted === undefined && opts?.wait !== true) {
		selected = (
			await vscode.window.showQuickPick(
				extensions.map((extension) => ({
					label: extension.name,
					description: extension.dir,
					extension,
				})),
				{
					title: 'Расширение для конвертации',
					placeHolder: 'Исходный код какого расширения конвертировать',
				}
			)
		)?.extension;
		if (!selected) {
			return;
		}
	}
	if (!selected) {
		return reportUnavailable(
			wanted === undefined
				? 'Расширений несколько: укажите нужное параметром extensions.'
				: `Расширения «${wanted}» нет среди расширений активной конфигурации.`,
			opts
		);
	}

	const absolute = (dir: string) => path.resolve(workspaceRoot, dir);
	let baseProjectDir: string | undefined;
	if (selected.format === 'edt') {
		const resolveBase = await edtBaseProjectResolver(ctx, workspaceRoot);
		const base = await resolveBase(selected.dir);
		baseProjectDir = base === undefined ? undefined : absolute(base);
	} else {
		const layout = await resolveProjectLayout(workspaceRoot);
		const edtConfigurations = [...(layout.configuration ? [layout.configuration] : []), ...layout.others]
			.filter((root) => root.format === 'edt')
			.map((root) => root.dir);
		baseProjectDir = await designerExtensionBaseAsync(
			absolute(path.join(ctx.runtime.getOutPath(), CONVERTED_CONFIGURATION_DIR)),
			edtConfigurations
		);
		if (baseProjectDir === undefined) {
			return reportUnavailable(
				'Проекту расширения в формате EDT нужен базовый проект: сначала конвертируйте исходный код конфигурации.',
				opts
			);
		}
	}

	const defaultOut = path.join(ctx.runtime.getOutPath(), 'cfe-converted', selected.name);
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
			sourceDir: absolute(selected.dir),
			format: selected.format,
			outputPath: absolute(outputPath),
			baseProjectDir,
		},
		opts?.wait === true
	);
	return edtCommandResult(converted, outputPath, opts);
}
