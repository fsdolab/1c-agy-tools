/**
 * Хост регистрации команд и наблюдателей подсистемы метаданных (`0 sync_fs`).
 *
 * @module metadata/metadataFeatureHost
 */

import * as vscode from 'vscode';
import { projectOf, runWithProject } from '../../shared/workspace/activeProjectState';
import { registerMetadataExternalCommands } from './metadataExternalCommands';
import { registerMetadataWatchers } from './metadataFileSync';
import {
	registerMetadataNavigationCommands,
	type MetadataCommandDeps,
	type MetadataCommandHandler,
} from './metadataNavigationCommands';
import { metadataCommandRoot, type MetadataNavigatorController } from './metadataNavigatorController';
import type { MetadataNavigatorViewProvider } from './metadataNavigatorView';
import { registerMetadataObjectCommands } from './metadataObjectCommands';

export interface RegisterMetadataFeatureParams {
	context: vscode.ExtensionContext;
	metadataTreeProvider: MetadataNavigatorController;
	metadataNavigatorProvider?: MetadataNavigatorViewProvider;
}

function createMutationQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
	let tail: Promise<unknown> = Promise.resolve();
	return <T>(fn: () => Promise<T>): Promise<T> => {
		const next = tail.then(fn, fn);
		tail = next.catch(() => undefined);
		return next;
	};
}

function bindMetadataCommand(
	id: string,
	handler: MetadataCommandHandler,
	getRoot: () => string | undefined
): vscode.Disposable {
	return vscode.commands.registerCommand(id, (...args: unknown[]) =>
		runWithProject(metadataCommandRoot(args, getRoot(), projectOf), () => handler(...args))
	);
}

/** Регистрирует команды навигации, мутаций объектов, внешних артефактов и наблюдателей метаданных. */
export function registerMetadataFeature(params: RegisterMetadataFeatureParams): vscode.Disposable[] {
	const { context, metadataTreeProvider, metadataNavigatorProvider } = params;

	const deps: MetadataCommandDeps = {
		context,
		metadataTreeProvider,
		metadataNavigatorProvider,
		registerMetadataCommand: (id, handler) =>
			bindMetadataCommand(id, handler, () => metadataTreeProvider.projectRoot),
		runMetadataMutation: createMutationQueue(),
		getActiveMetadataSelection: (item) => item ?? metadataNavigatorProvider?.selectedItem,
	};

	return [
		...registerMetadataNavigationCommands(deps),
		...registerMetadataObjectCommands(deps),
		...registerMetadataExternalCommands(deps),
		...registerMetadataWatchers(metadataTreeProvider, metadataNavigatorProvider),
	];
}
