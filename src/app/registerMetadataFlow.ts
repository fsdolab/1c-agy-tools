import * as vscode from 'vscode';
import { registerMetadataFeature } from '../features/metadata/registerMetadataFeature';
import { registerMetadataView } from '../features/metadata/registerMetadataView';
import type { MetadataNavigatorViewProvider } from '../features/metadata/metadataNavigatorView';
import type { MetadataTreeDataProvider } from '../features/metadata/metadataTreeView';

export interface MetadataFlow {
	metadataTreeProvider: MetadataTreeDataProvider;
	metadataNavigatorProvider: MetadataNavigatorViewProvider;
}

/**
 * Инициализирует flow фичи «1С: Метаданные»: view, команды и первичное обновление.
 */
export function registerMetadataFlow(
	context: vscode.ExtensionContext,
	isProject: boolean
): MetadataFlow {
	const {
		metadataTreeProvider,
		metadataTreeView,
		metadataSearchProvider,
		metadataFilterProvider,
		metadataNavigatorProvider,
	} = registerMetadataView(context);

	const metadataFeatureDisposables = registerMetadataFeature({
		context,
		metadataTreeProvider,
		metadataTreeView,
		metadataSearchProvider,
		metadataFilterProvider,
		metadataNavigatorProvider,
	});
	context.subscriptions.push(...metadataFeatureDisposables);

	if (isProject) {
		void metadataTreeProvider.refresh();
	}

	return { metadataTreeProvider, metadataNavigatorProvider };
}
