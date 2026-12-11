/**
 * Загрузка ER-графа метаданных проекта через md-sparrow CLI ({@code cf-md-graph}) и его кэширование.
 *
 * Кэш по отпечатку исходного кода: см. {@link mdSparrowCache}.
 *
 * @module er/erGraphService
 */

import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../../shared/logger';
import { detectedSourceDirs } from '../../../shared/sourcePaths';
import { resolveProjectLayout } from '../../../shared/projectLayout';
import { buildEdtErGraph } from '../edtErGraph';
import { buildEdtProjectMetadataTree, discoverEdtSources } from '../edtMetadataTree';
import { ensureMdSparrowRuntime } from '../mdSparrowBootstrap';
import { cacheFilePath, readCachedEntry, runtimeSalt, sourceFingerprint, writeCached } from '../mdSparrowCache';
import { isMdSparrowUnknownCommandError, MdSparrowOutdatedError } from '../mdSparrowErrors';
import { runMdSparrowParamsRead, supportEnabled } from '../mdSparrowParams';
import type { ErGraph, ErNode, ErEdge } from './erTypes';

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

function normalizeStringArray(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((it): it is string => typeof it === 'string');
}

function parseGraph(raw: string): ErGraph {
	const parsed = JSON.parse(raw) as Record<string, unknown>;
	if (!parsed || typeof parsed !== 'object') {
		throw new Error('Ожидался JSON-объект графа.');
	}
	const nodes: ErNode[] = Array.isArray(parsed.nodes)
		? parsed.nodes.map((n) => {
				const o = (n ?? {}) as Record<string, unknown>;
				return {
					key: String(o.key ?? ''),
					objectType: String(o.objectType ?? ''),
					name: String(o.name ?? ''),
					synonym: String(o.synonym ?? ''),
					sourceId: String(o.sourceId ?? ''),
					relativePath: String(o.relativePath ?? ''),
					subsystemKeys: normalizeStringArray(o.subsystemKeys),
					partial: Boolean(o.partial),
				} satisfies ErNode;
			})
		: [];
	const edges: ErEdge[] = Array.isArray(parsed.edges)
		? parsed.edges.map((e) => {
				const o = (e ?? {}) as Record<string, unknown>;
				return {
					sourceKey: String(o.sourceKey ?? ''),
					targetKey: String(o.targetKey ?? ''),
					kind: String(o.kind ?? ''),
					cardinality: String(o.cardinality ?? '0..*'),
					via: normalizeStringArray(o.via),
				} satisfies ErEdge;
			})
		: [];
	const graph: ErGraph = {
		projectRoot: String(parsed.projectRoot ?? ''),
		mainSchemaVersion: String(parsed.mainSchemaVersion ?? ''),
		mainSchemaVersionFlag: String(parsed.mainSchemaVersionFlag ?? ''),
		nodeCount: typeof parsed.nodeCount === 'number' ? parsed.nodeCount : nodes.length,
		edgeCount: typeof parsed.edgeCount === 'number' ? parsed.edgeCount : edges.length,
		nodes,
		edges,
	};
	return graph;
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

function mergeErGraphs(primary: ErGraph, secondary: ErGraph): ErGraph {
	const nodeMap = new Map<string, ErNode>();
	for (const n of primary.nodes) {
		nodeMap.set(n.key, n);
	}
	for (const n of secondary.nodes) {
		if (!nodeMap.has(n.key)) {
			nodeMap.set(n.key, n);
		}
	}
	const edgeMap = new Map<string, ErEdge>();
	for (const e of primary.edges) {
		edgeMap.set(`${e.sourceKey}|${e.targetKey}|${e.kind}`, e);
	}
	for (const e of secondary.edges) {
		const id = `${e.sourceKey}|${e.targetKey}|${e.kind}`;
		if (!edgeMap.has(id)) {
			edgeMap.set(id, e);
		}
	}
	const nodes = [...nodeMap.values()];
	const edges = [...edgeMap.values()];
	return {
		...primary,
		nodeCount: nodes.length,
		edgeCount: edges.length,
		nodes,
		edges,
	};
}

/**
 * Загружает граф метаданных проекта: нативно для 1C:EDT и через md-sparrow для выгрузок конфигуратора.
 */
export async function loadErGraph(
	context: vscode.ExtensionContext,
	workspaceRoot: string,
	options: ErGraphLoadOptions = {}
): Promise<ErGraphLoadResult> {
	const cacheFile = cacheFilePath(context, 'er-graph', workspaceRoot);
	const graphDirs = await detectedSourceDirs(workspaceRoot);
	const { hasDesigner, hasEdt, edtExternalFolders } = await detectErWorkspaceFormats(workspaceRoot);

	if (!hasDesigner && hasEdt) {
		const salt = ['cf-md-graph-edt-native', JSON.stringify(graphDirs)];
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
		const edtTree = await buildEdtProjectMetadataTree(workspaceRoot, { externalFolders: edtExternalFolders });
		const graph = await buildEdtErGraph(workspaceRoot, { tree: edtTree });
		const fingerprint = await fingerprintPromise;
		await writeCached(cacheFile, fingerprint, graph);
		return { graph, fromCache: false, fingerprint };
	}

	const runtime = await ensureMdSparrowRuntime(context);
	const salt = async () => [
		'cf-md-graph',
		hasEdt ? 'with-edt-native' : 'designer-only',
		await runtimeSalt(runtime),
		`поддержка:${supportEnabled()}`,
		JSON.stringify(graphDirs),
	];
	const entry = await readCachedEntry(cacheFile, isErGraph);
	if (entry) {
		options.progress?.report({ message: 'ER: вычисление отпечатка проекта' });
		if ((await sourceFingerprint(workspaceRoot, await salt())) === entry.fingerprint) {
			log.debug(`кэш найден: ${cacheFile}`);
			return { graph: entry.payload, fromCache: true, fingerprint: entry.fingerprint };
		}
	}
	options.progress?.report({ message: 'ER: построение графа (md-sparrow cf-md-graph)' });
	const fingerprintPromise = salt().then((items) => sourceFingerprint(workspaceRoot, items));
	const res = await runMdSparrowParamsRead(
		runtime,
		{
			op: 'cf-md-graph',
			projectRoot: workspaceRoot,
			cfDir: graphDirs.cf,
			cfeDir: graphDirs.cfe,
			epfDir: graphDirs.epf,
			erfDir: graphDirs.erf,
			cfeDirs: graphDirs.cfeDirs,
			epfDirs: graphDirs.epfDirs,
			erfDirs: graphDirs.erfDirs,
		},
		{ cwd: workspaceRoot, token: options.token }
	);
	if (res.exitCode !== 0) {
		const errText = res.stderr.trim() || res.stdout.trim() || `код ${res.exitCode}`;
		if (isMdSparrowUnknownCommandError(res.stderr, res.stdout)) {
			throw new MdSparrowOutdatedError();
		}
		throw new Error(`md-sparrow cf-md-graph: ${errText}`);
	}
	const stdout = res.stdout.trim();
	if (!stdout.startsWith('{')) {
		throw new Error(`Ожидался JSON-граф, получено: ${stdout.slice(0, 200)}`);
	}
	let graph: ErGraph;
	try {
		graph = parseGraph(stdout);
	} catch (e) {
		throw new Error(`Не удалось разобрать JSON графа: ${e instanceof Error ? e.message : String(e)}`);
	}
	if (hasEdt) {
		const edtTree = await buildEdtProjectMetadataTree(workspaceRoot, { externalFolders: edtExternalFolders });
		const edtGraph = await buildEdtErGraph(workspaceRoot, { tree: edtTree });
		graph = mergeErGraphs(graph, edtGraph);
	}
	const fingerprint = await fingerprintPromise;
	await writeCached(cacheFile, fingerprint, graph);
	return { graph, fromCache: false, fingerprint };
}
