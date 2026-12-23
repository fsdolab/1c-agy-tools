import * as vscode from 'vscode';
import { logger } from '../shared/logger';
import { disposeClustersResources } from '../features/clusters/registerClustersFeature';
import { disposeWorkspaceMetadataIndexHost } from '../features/metadata/workspaceMetadataIndexHost';
import { bootstrapApp } from './bootstrapApp';
import type { AgyToolsApi } from './extensionApi';

const log = logger.scope('app');

export async function activate(context: vscode.ExtensionContext): Promise<AgyToolsApi> {
	const startedAt = Date.now();
	const version = (context.extension.packageJSON as { version?: string }).version ?? '?';
	log.info(`активация 1C-AGY Tools v${version}…`);
	let api: AgyToolsApi;
	try {
		api = await bootstrapApp(context);
	} catch (err) {
		log.error(`ошибка активации: ${err instanceof Error ? err.message : String(err)}`);
		throw err;
	}
	log.info(`активация завершена за ${Date.now() - startedAt} мс`);
	return api;
}

export async function deactivate() {
	disposeClustersResources();
	disposeWorkspaceMetadataIndexHost();
	logger.dispose();
}
