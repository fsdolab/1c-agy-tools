/**
 * Загрузка ER-графа метаданных проекта 1C:EDT и его кэширование.
 *
 * Кэш по отпечатку исходного кода: см. {@link metadataCache}.
 *
 * @module er/erGraphService
 */

import * as path from 'node:path';
import type * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { detectedSourceDirs } from '../../../shared/sourcePaths';
import { resolveProjectLayout } from '../../../shared/projectLayout';
import { buildEdtErGraph } from '../edtErGraph';
import { buildEdtProjectMetadataTree, discoverEdtSources } from '../edtMetadataTree';
import { cacheFilePath, readCachedEntry, runtimeSalt, sourceFingerprint, writeCached } from '../metadataCache';
import type { ErGraph } from './erTypes';

const log = logger.scope('er');

export interface ErGraphLoadOptions {
	readonly progress?: vscode.Progress<{ message?: string; increment?: number }>;
	readonly token?: vscode.CancellationToken;
}

export interface ErGraphLoadResult {
	readonly graph: ErGraph;
	readonly fromCache: boolean;
	readonly fingerprint: string;
}

function isErGraph(value: unknown): value is ErGraph {
	const graph = value as Partial<ErGraph> | null;
	return graph !== null && typeof graph === 'object' && Array.isArray(graph.nodes) && Array.isArray(graph.edges);
}

async function detectErWorkspaceFormats(workspaceRoot: string): Promise<{
	hasDesigner: boolean;
	hasEdt: boolean;
	edtExternalFolders: string[];
}> {
	const [layout, edtConfigSources] = await Promise.all([
		resolveProjectLayout(workspaceRoot),
		discoverEdtSources(workspaceRoot),
	]);
	const roots = [
		...(layout.configuration ? [layout.configuration] : []),
		...layout.extensions,
		...layout.testExtensions,
		...layout.others,
		...layout.processors,
		...layout.reports,
		...layout.testProcessors,
	];
	const hasDesigner = roots.some((root) => root.format === 'designer');
	const edtExternalFolders = Array.from(
		new Set([
			...layout.externals,
			...layout.externals.map((d) => path.join(d, 'src')),
			...layout.processors.filter((r) => r.format === 'edt').map((r) => r.dir),
			...layout.reports.filter((r) => r.format === 'edt').map((r) => r.dir),
			...layout.testProcessors.filter((r) => r.format === 'edt').map((r) => r.dir),
		])
	);
	const hasEdt =
		edtConfigSources.length > 0 ||
		edtExternalFolders.length > 0 ||
		roots.some((root) => root.format === 'edt');
	return { hasDesigner, hasEdt, edtExternalFolders };
}

/**
 * Загружает ER-граф метаданных проекта 1C:EDT нативно без Java.
 * Для выгрузок конфигуратора без `.mdo` возвращает пустой граф.
 */
export async function loadErGraph(
	context: vscode.ExtensionContext,
	workspaceRoot: string,
	options: ErGraphLoadOptions = {}
): Promise<ErGraphLoadResult> {
	const cacheFile = cacheFilePath(context, 'er-graph', workspaceRoot);
	const graphDirs = await detectedSourceDirs(workspaceRoot);
	const { hasDesigner, hasEdt, edtExternalFolders } = await detectErWorkspaceFormats(workspaceRoot);

	if (!hasEdt) {
		if (hasDesigner) {
			log.info('ER: построение графа поддерживается только для формата 1C:EDT (.mdo)');
		}
		return {
			graph: {
				projectRoot: workspaceRoot,
				mainSchemaVersion: '',
				mainSchemaVersionFlag: '',
				nodeCount: 0,
				edgeCount: 0,
				nodes: [],
				edges: [],
			},
			fromCache: false,
			fingerprint: '',
		};
	}

	const salt = ['cf-md-graph-edt-native', await runtimeSalt(), JSON.stringify(graphDirs)];
	const entry = await readCachedEntry(cacheFile, isErGraph);
	if (entry) {
		options.progress?.report({ message: 'ER: вычисление отпечатка проекта' });
		if ((await sourceFingerprint(workspaceRoot, salt)) === entry.fingerprint) {
			log.debug(`кэш найден: ${cacheFile}`);
			return { graph: entry.payload, fromCache: true, fingerprint: entry.fingerprint };
		}
	}
	options.progress?.report({ message: 'ER: построение графа (EDT)' });
	const fingerprintPromise = sourceFingerprint(workspaceRoot, salt);
	const edtTree = buildEdtProjectMetadataTree(workspaceRoot, { externalFolders: edtExternalFolders });
	const graph = buildEdtErGraph(workspaceRoot, { tree: edtTree });
	const fingerprint = await fingerprintPromise;
	await writeCached(cacheFile, fingerprint, graph);
	return { graph, fromCache: false, fingerprint };
}
