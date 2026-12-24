/**
 * Асинхронный Pure-Node построитель ER-графа на базе `WorkspaceMetadataIndex` / `IMetadataIndexReader`
 * с дочитыванием типизированных полей `.mdo` и `Rights.rights` (0 импортов `vscode`).
 *
 * @module metadata/erGraphBuilder
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
	CommandsIndexSnapshot,
	CompactCatalogSnapshot,
	CompactCatalogSource,
	IMetadataIndexReader,
	ObjectStructureSummary,
} from '../../shared/metadataIndexContract';
import { METADATA_INDEX_FORMAT_VERSION } from '../../shared/metadataIndexContract';
import { resolveProjectLayout } from '../../shared/workspace/layoutScanner';
import { normalizeEdtReferenceToObjectKey } from './edtErGraph';
import {
	discoverEdtSourcesAsync,
	runWithBoundedConcurrency,
	type DiscoveredEdtSourceAsync,
} from './edtFastScanner';
import { parseMdoXml, pickLocalizedText } from './edtMdoParser';
import type { ErEdge, ErGraph, ErNode, ErRelationKind } from './erModel';
import { parseRoleRightsXml } from './roleRightsXml';
import type { WorkspaceMetadataIndex } from './workspaceMetadataIndex';

const MDO_READ_CONCURRENCY = 32;

export interface ErGraphBuildOptions {
	readonly projectRoot?: string;
	readonly sourceId?: string;
	readonly includePartialTargets?: boolean;
	readonly snapshot?: CompactCatalogSnapshot;
}

export interface ErProjectFormats {
	readonly hasDesigner: boolean;
	readonly hasEdt: boolean;
	readonly edtExternalFolders: string[];
	readonly edtSources: DiscoveredEdtSourceAsync[];
}

interface PendingMdoItem {
	readonly key: string;
	readonly objectType: string;
	readonly name: string;
	readonly sourceId: string;
	readonly mdoPath: string;
}

/** Асинхронно определяет форматы исходного кода проекта (`designer` / `edt`). */
export async function detectErProjectFormats(projectRoot: string): Promise<ErProjectFormats> {
	const [layout, edtSources] = await Promise.all([
		resolveProjectLayout(projectRoot),
		discoverEdtSourcesAsync(projectRoot),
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
		edtSources.length > 0 ||
		edtExternalFolders.length > 0 ||
		roots.some((root) => root.format === 'edt');
	return { hasDesigner, hasEdt, edtExternalFolders, edtSources };
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asArray<T>(v: unknown): T[] {
	if (Array.isArray(v)) {
		return v as T[];
	}
	if (v === undefined || v === null) {
		return [];
	}
	return [v as T];
}

function asStr(v: unknown): string {
	return typeof v === 'string' ? v.trim() : v !== undefined && v !== null ? String(v).trim() : '';
}

function normalizeRef(rawRef: string): string | undefined {
	const stripped = rawRef.trim().replace(/^cfg:/, '');
	return normalizeEdtReferenceToObjectKey(stripped);
}

function collectTypeRefs(typeNode: unknown): string[] {
	if (!isRecord(typeNode)) {
		return [];
	}
	return asArray<unknown>(typeNode.types)
		.map((t) => asStr(t))
		.filter(Boolean);
}

function toCamelShardKind(objectType: string): string {
	if (!objectType) {
		return objectType;
	}
	if (objectType === 'HTTPService') {
		return 'httpService';
	}
	if (objectType === 'WSReference') {
		return 'wsReference';
	}
	if (objectType === 'XDTOPackage') {
		return 'xdtoPackage';
	}
	return objectType.charAt(0).toLowerCase() + objectType.slice(1);
}

async function resolveSnapshot(
	index: IMetadataIndexReader | WorkspaceMetadataIndex,
	options?: ErGraphBuildOptions
): Promise<CompactCatalogSnapshot> {
	if (options?.snapshot) {
		return options.snapshot;
	}
	const maybeFacade = index as Partial<WorkspaceMetadataIndex>;
	if (typeof maybeFacade.getCatalogSnapshot === 'function') {
		return maybeFacade.getCatalogSnapshot();
	}
	const manifest = await index.readManifest();
	if (!manifest) {
		return {
			version: METADATA_INDEX_FORMAT_VERSION,
			projectRoot: options?.projectRoot ?? '',
			mainSchemaVersion: '',
			mainSchemaVersionFlag: '',
			generatedAt: 0,
			sources: [],
		};
	}
	const catalogs = await Promise.all(manifest.sources.map((s) => index.readCatalog(s.id)));
	const sources: CompactCatalogSource[] = catalogs.filter((c): c is CompactCatalogSource => Boolean(c));
	const main = sources.find((s) => s.kind === 'main');
	return {
		version: METADATA_INDEX_FORMAT_VERSION,
		projectRoot: options?.projectRoot ?? manifest.projectRoot,
		mainSchemaVersion: main?.schemaVersion ?? '',
		mainSchemaVersionFlag: main?.compatMode ?? '',
		generatedAt: manifest.updatedAt,
		sources,
	};
}

/**
 * Строит {@link ErGraph} на базе L1/L2 индекса `WorkspaceMetadataIndex` (или `IMetadataIndexReader`).
 *
 * - Инвентарь узлов и путей берётся из `CompactCatalogSnapshot` (без лишнего обхода каталогов).
 * - Используются уже проиндексированные шарды `ObjectStructureSummary` и `CommandsIndexSnapshot`.
 * - Типизированные поля, не хранящиеся в компактных шардах, дочитываются с ограниченной
 *   конкурентностью (`CONC = 32`) асинхронным `fs.promises.readFile` по `.mdo` и `Rights.rights`.
 */
export async function buildErGraphFromIndex(
	index: IMetadataIndexReader | WorkspaceMetadataIndex,
	options?: ErGraphBuildOptions
): Promise<ErGraph> {
	const snapshot = await resolveSnapshot(index, options);
	const rawRoot = options?.projectRoot ?? snapshot.projectRoot;
	const resolvedRoot = rawRoot ? path.resolve(rawRoot) : '';

	const sources = options?.sourceId
		? snapshot.sources.filter((s) => s.id === options.sourceId)
		: snapshot.sources;

	const nodeMap = new Map<string, ErNode>();
	const subsystemMemberships = new Map<string, Set<string>>();
	const edgeMap = new Map<
		string,
		{ sourceKey: string; targetKey: string; kind: ErRelationKind; cardinality: string; via: Set<string> }
	>();
	const pendingItems: PendingMdoItem[] = [];
	const parsedMdoKeys = new Set<string>();

	const ensureTargetNode = (targetKey: string, sourceId: string): boolean => {
		if (nodeMap.has(targetKey)) {
			return true;
		}
		if (options?.includePartialTargets === false) {
			return false;
		}
		const dot = targetKey.indexOf('.');
		const objectType = dot > 0 ? targetKey.slice(0, dot) : 'Unknown';
		const name = dot > 0 ? targetKey.slice(dot + 1) : targetKey;
		nodeMap.set(targetKey, {
			key: targetKey,
			objectType,
			name,
			synonym: name,
			sourceId,
			relativePath: '',
			subsystemKeys: [],
			partial: true,
		});
		return true;
	};

	const addEdge = (
		sourceKey: string,
		rawTarget: string,
		kind: ErRelationKind,
		viaLabel: string,
		sourceId: string,
		cardinality = '1:N'
	): string | undefined => {
		const targetKey = normalizeRef(rawTarget);
		if (!targetKey || targetKey === sourceKey) {
			return undefined;
		}
		if (!ensureTargetNode(targetKey, sourceId)) {
			return undefined;
		}
		const mapKey = `${sourceKey}|${targetKey}|${kind}`;
		let edge = edgeMap.get(mapKey);
		if (!edge) {
			edge = { sourceKey, targetKey, kind, cardinality, via: new Set<string>() };
			edgeMap.set(mapKey, edge);
		}
		if (viaLabel) {
			edge.via.add(viaLabel);
		}
		return targetKey;
	};

	const addDirectEdge = (
		sourceKey: string,
		targetKey: string,
		kind: ErRelationKind,
		viaLabel: string,
		sourceId: string,
		cardinality = '1:N'
	): void => {
		if (!targetKey || targetKey === sourceKey) {
			return;
		}
		if (!ensureTargetNode(targetKey, sourceId)) {
			return;
		}
		const mapKey = `${sourceKey}|${targetKey}|${kind}`;
		let edge = edgeMap.get(mapKey);
		if (!edge) {
			edge = { sourceKey, targetKey, kind, cardinality, via: new Set<string>() };
			edgeMap.set(mapKey, edge);
		}
		if (viaLabel) {
			edge.via.add(viaLabel);
		}
	};

	const recordSubsystemMembership = (targetKey: string, subsystemKey: string): void => {
		let set = subsystemMemberships.get(targetKey);
		if (!set) {
			set = new Set<string>();
			subsystemMemberships.set(targetKey, set);
		}
		set.add(subsystemKey);
	};

	// 1. Инвентарь узлов из CompactCatalogSnapshot
	for (const src of sources) {
		for (const items of Object.values(src.itemsByType)) {
			for (const item of items) {
				const key = `${item.objectType}.${item.name}`;
				if (!nodeMap.has(key)) {
					nodeMap.set(key, {
						key,
						objectType: item.objectType,
						name: item.name,
						synonym: item.synonym || item.name,
						sourceId: src.id,
						relativePath: item.relativePath,
						subsystemKeys: [],
						partial: false,
					});
				}
				if (item.relativePath) {
					const mdoPath = path.isAbsolute(item.relativePath)
						? item.relativePath
						: resolvedRoot
							? path.join(resolvedRoot, item.relativePath)
							: item.relativePath;
					pendingItems.push({
						key,
						objectType: item.objectType,
						name: item.name,
						sourceId: src.id,
						mdoPath,
					});
				}
			}
		}
	}

	// 2. Асинхронное чтение .mdo и Rights.rights (bounded concurrency = 32)
	const nestedSubsystems: PendingMdoItem[] = [];
	const seenSubsystemPaths = new Set<string>(
		pendingItems.filter((it) => it.objectType === 'Subsystem').map((it) => path.resolve(it.mdoPath).toLowerCase())
	);

	const parseMdoItem = async (item: PendingMdoItem, isNestedSubsystem = false): Promise<void> => {
		let xmlText: string;
		try {
			xmlText = await fs.readFile(item.mdoPath, 'utf8');
		} catch {
			return;
		}
		let root: Record<string, unknown>;
		try {
			root = parseMdoXml(xmlText).root;
		} catch {
			return;
		}

		parsedMdoKeys.add(item.key);

		if (isNestedSubsystem) {
			const syn = pickLocalizedText(root.synonym, 'ru') || asStr(root.name) || item.name;
			const relPath = resolvedRoot
				? path.relative(resolvedRoot, item.mdoPath).replace(/\\/g, '/')
				: item.mdoPath;
			const existing = nodeMap.get(item.key);
			if (!existing || existing.partial) {
				nodeMap.set(item.key, {
					key: item.key,
					objectType: 'Subsystem',
					name: item.name,
					synonym: syn,
					sourceId: item.sourceId,
					relativePath: relPath,
					subsystemKeys: existing?.subsystemKeys ?? [],
					partial: false,
				});
			}
		}

		// Attributes, dimensions, resources, columns, addressingAttributes
		for (const [colTag, viaPrefix, relKind] of [
			['attributes', 'attributes', 'typeComposite'],
			['dimensions', 'dimensions', 'registerDimensionType'],
			['resources', 'resources', 'registerResourceType'],
			['columns', 'columns', 'typeComposite'],
			['addressingAttributes', 'addressingAttributes', 'typeComposite'],
		] as const) {
			for (const child of asArray<unknown>(root[colTag])) {
				if (!isRecord(child)) {
					continue;
				}
				const cName = asStr(child.name) || colTag;
				const refs = collectTypeRefs(child.type);
				for (let idx = 0; idx < refs.length; idx += 1) {
					addEdge(item.key, refs[idx], relKind, `${viaPrefix}.${cName}.type[${idx}]`, item.sourceId, 'N:1');
				}
			}
		}

		// Tabular sections & their attributes
		for (const ts of asArray<unknown>(root.tabularSections)) {
			if (!isRecord(ts)) {
				continue;
			}
			const tsName = asStr(ts.name);
			for (const attr of asArray<unknown>(ts.attributes)) {
				if (!isRecord(attr)) {
					continue;
				}
				const aName = asStr(attr.name);
				const refs = collectTypeRefs(attr.type);
				for (let idx = 0; idx < refs.length; idx += 1) {
					addEdge(
						item.key,
						refs[idx],
						'typeComposite',
						`tabularSections.${tsName}.attributes.${aName}.type[${idx}]`,
						item.sourceId,
						'1:N'
					);
				}
			}
		}

		// Catalog owners
		const owners = asArray<unknown>(root.owners);
		for (let idx = 0; idx < owners.length; idx += 1) {
			const s = asStr(owners[idx]);
			if (s) {
				addEdge(item.key, s, 'catalogOwners', `owners[${idx}]`, item.sourceId, 'N:1');
			}
		}

		// BasedOn (Document, BusinessProcess, Task)
		const basedOnList = asArray<unknown>(root.basedOn);
		for (let idx = 0; idx < basedOnList.length; idx += 1) {
			const s = asStr(basedOnList[idx]);
			if (s) {
				addEdge(item.key, s, 'documentBasedOn', `basedOn[${idx}]`, item.sourceId, 'N:1');
			}
		}

		// Document registerRecords
		const regRecords = asArray<unknown>(root.registerRecords);
		for (let idx = 0; idx < regRecords.length; idx += 1) {
			const s = asStr(regRecords[idx]);
			if (s) {
				addEdge(item.key, s, 'documentPostingRegisters', `registerRecords[${idx}]`, item.sourceId, '1:N');
			}
		}

		// DocumentJournal registeredDocuments
		const regDocs = asArray<unknown>(root.registeredDocuments);
		for (let idx = 0; idx < regDocs.length; idx += 1) {
			const s = asStr(regDocs[idx]);
			if (s) {
				addEdge(item.key, s, 'documentJournalEntries', `registeredDocuments[${idx}]`, item.sourceId, '1:N');
			}
		}

		// Sequence documents & registers
		const seqDocs = asArray<unknown>(root.documents);
		for (let idx = 0; idx < seqDocs.length; idx += 1) {
			const s = asStr(seqDocs[idx]);
			if (s) {
				addEdge(item.key, s, 'sequenceDocuments', `documents[${idx}]`, item.sourceId, '1:N');
			}
		}
		const seqRegs = asArray<unknown>(root.registers);
		for (let idx = 0; idx < seqRegs.length; idx += 1) {
			const s = asStr(seqRegs[idx]);
			if (s) {
				addEdge(item.key, s, 'sequenceRegisters', `registers[${idx}]`, item.sourceId, '1:N');
			}
		}

		// AccountingRegister / CalculationRegister / ChartOfAccounts / ChartOfCharacteristicTypes
		const chartOfAccounts = asStr(root.chartOfAccounts);
		if (chartOfAccounts) {
			addEdge(item.key, chartOfAccounts, 'registerChartOfAccounts', 'chartOfAccounts', item.sourceId, 'N:1');
		}
		const chartOfCalculationTypes = asStr(root.chartOfCalculationTypes);
		if (chartOfCalculationTypes) {
			addEdge(
				item.key,
				chartOfCalculationTypes,
				'registerChartOfCalculationTypes',
				'chartOfCalculationTypes',
				item.sourceId,
				'N:1'
			);
		}
		const extDimensionTypes = asStr(root.extDimensionTypes);
		if (extDimensionTypes) {
			addEdge(
				item.key,
				extDimensionTypes,
				'chartOfAccountsExtDimensions',
				'extDimensionTypes',
				item.sourceId,
				'N:1'
			);
		}
		const characteristicExtValues = asStr(root.characteristicExtValues);
		if (characteristicExtValues) {
			addEdge(
				item.key,
				characteristicExtValues,
				'characteristicExtValues',
				'characteristicExtValues',
				item.sourceId,
				'N:1'
			);
		}

		// DefinedType / ChartOfCharacteristicTypes / Constant / SessionParameter / FunctionalOptionsParameter / FilterCriterion type
		if (isRecord(root.type)) {
			const kind: ErRelationKind =
				item.objectType === 'FilterCriterion' ? 'filterCriterionType' : 'typeComposite';
			for (const t of collectTypeRefs(root.type)) {
				addEdge(item.key, t, kind, 'type', item.sourceId, '1:1');
			}
		}

		// FunctionalOptionsParameter use
		if (item.objectType === 'FunctionalOptionsParameter') {
			const uses = asArray<unknown>(root.use);
			for (let idx = 0; idx < uses.length; idx += 1) {
				const s = asStr(uses[idx]);
				if (s) {
					addEdge(item.key, s, 'fopUseBinding', `use[${idx}]`, item.sourceId, '1:N');
				}
			}
		}

		// Subsystem content + nested subsystems (включая includeInCommandInterface=false)
		if (item.objectType === 'Subsystem') {
			const content = asArray<unknown>(root.content);
			for (let idx = 0; idx < content.length; idx += 1) {
				const c = content[idx];
				const s = isRecord(c) ? asStr(c.mdObject || c.metadata) : asStr(c);
				if (!s) {
					continue;
				}
				const targetKey = addEdge(item.key, s, 'subsystemMembership', `content[${idx}]`, item.sourceId, '1:N');
				if (targetKey) {
					recordSubsystemMembership(targetKey, item.key);
				}
			}
			const subList = asArray<unknown>(root.subsystems);
			for (let idx = 0; idx < subList.length; idx += 1) {
				const rawSub = asStr(subList[idx]);
				if (!rawSub) {
					continue;
				}
				const childName = rawSub.includes('.') ? rawSub.slice(rawSub.lastIndexOf('.') + 1) : rawSub;
				if (!childName) {
					continue;
				}
				const childKey = `Subsystem.${childName}`;
				addDirectEdge(item.key, childKey, 'subsystemNesting', `subsystems[${idx}]`, item.sourceId, '1:N');
				recordSubsystemMembership(childKey, item.key);
				const childMdoPath = path.join(path.dirname(item.mdoPath), 'Subsystems', childName, `${childName}.mdo`);
				const normChild = path.resolve(childMdoPath).toLowerCase();
				if (!seenSubsystemPaths.has(normChild)) {
					seenSubsystemPaths.add(normChild);
					nestedSubsystems.push({
						key: childKey,
						objectType: 'Subsystem',
						name: childName,
						sourceId: item.sourceId,
						mdoPath: childMdoPath,
					});
				}
			}
		}

		// FunctionalOption content & location
		if (item.objectType === 'FunctionalOption') {
			const loc = asStr(root.location);
			if (loc) {
				addEdge(item.key, loc, 'functionalOptionLocation', 'location', item.sourceId, 'N:1');
			}
			const content = asArray<unknown>(root.content);
			for (let idx = 0; idx < content.length; idx += 1) {
				const s = asStr(content[idx]);
				if (s) {
					addEdge(item.key, s, 'functionalOptionAffected', `content[${idx}]`, item.sourceId, '1:N');
				}
			}
		}

		// FilterCriterion content
		if (item.objectType === 'FilterCriterion') {
			const content = asArray<unknown>(root.content);
			for (let idx = 0; idx < content.length; idx += 1) {
				const s = asStr(content[idx]);
				if (s) {
					addEdge(item.key, s, 'filterCriterionContent', `content[${idx}]`, item.sourceId, '1:N');
				}
			}
		}

		// CommonAttribute content
		if (item.objectType === 'CommonAttribute') {
			const content = asArray<unknown>(root.content);
			for (let idx = 0; idx < content.length; idx += 1) {
				const c = content[idx];
				const s = isRecord(c) ? asStr(c.metadata || c.mdObject) : asStr(c);
				if (s) {
					addEdge(item.key, s, 'commonAttributeUsage', `content[${idx}]`, item.sourceId, '1:N');
				}
			}
		}

		// ExchangePlan content
		if (item.objectType === 'ExchangePlan') {
			const content = asArray<unknown>(root.content);
			for (let idx = 0; idx < content.length; idx += 1) {
				const c = content[idx];
				const s = isRecord(c) ? asStr(c.mdObject || c.metadata) : asStr(c);
				if (s) {
					addEdge(item.key, s, 'exchangePlanContent', `content[${idx}]`, item.sourceId, '1:N');
				}
			}
		}

		// EventSubscription source + handler
		if (item.objectType === 'EventSubscription') {
			if (isRecord(root.source)) {
				const refs = collectTypeRefs(root.source);
				for (let idx = 0; idx < refs.length; idx += 1) {
					addEdge(item.key, refs[idx], 'subscriptionSource', `source[${idx}]`, item.sourceId, 'N:1');
				}
			}
			const handler = asStr(root.handler);
			if (handler) {
				addEdge(item.key, handler, 'subscriptionHandler', 'handler', item.sourceId, 'N:1');
			}
		}

		// ScheduledJob methodName
		if (item.objectType === 'ScheduledJob') {
			const method = asStr(root.methodName);
			if (method) {
				addEdge(item.key, method, 'scheduledJobHandler', 'methodName', item.sourceId, 'N:1');
			}
		}

		// CommonCommand.commandParameterType и объектные <commands>
		if (item.objectType === 'CommonCommand' && isRecord(root.commandParameterType)) {
			const refs = collectTypeRefs(root.commandParameterType);
			for (let idx = 0; idx < refs.length; idx += 1) {
				addEdge(item.key, refs[idx], 'commandParameterType', `commandParameterType[${idx}]`, item.sourceId, 'N:1');
			}
		}
		for (const cmd of asArray<unknown>(root.commands)) {
			if (!isRecord(cmd) || !isRecord(cmd.commandParameterType)) {
				continue;
			}
			const refs = collectTypeRefs(cmd.commandParameterType);
			for (let idx = 0; idx < refs.length; idx += 1) {
				addEdge(item.key, refs[idx], 'commandParameterType', `commandParameterType[${idx}]`, item.sourceId, 'N:1');
			}
		}

		// Role Rights.rights
		if (item.objectType === 'Role') {
			const rightsPath = path.join(path.dirname(item.mdoPath), 'Rights.rights');
			try {
				const rightsXml = await fs.readFile(rightsPath, 'utf8');
				const rights = parseRoleRightsXml(rightsXml);
				for (const obj of rights.objects) {
					addEdge(item.key, obj.name, 'roleObjectRights', 'Rights.rights', item.sourceId, 'N:M');
				}
			} catch {
				// ignore missing or malformed rights file
			}
		}
	};

	await runWithBoundedConcurrency(pendingItems, MDO_READ_CONCURRENCY, async (item) => {
		await parseMdoItem(item, false);
	});

	// Рекурсивно дочитываем вложенные подсистемы BFS-волнами
	while (nestedSubsystems.length > 0) {
		const wave = nestedSubsystems.splice(0, nestedSubsystems.length);
		await runWithBoundedConcurrency(wave, MDO_READ_CONCURRENCY, async (item) => {
			await parseMdoItem(item, true);
		});
	}

	// 3. Дополнение из индексированных шардов ObjectStructureSummary и CommandsIndexSnapshot
	// (используется для объектов, чьи .mdo не были прочитаны с диска, и для командных связей)
	const readSummaryTypeList = (
		sourceKey: string,
		rawTypeStr: string | undefined,
		viaPrefix: string,
		sourceId: string
	): void => {
		if (!rawTypeStr) {
			return;
		}
		const parts = rawTypeStr
			.split(/\s*\|\s*|\s*,\s*/)
			.map((p) => p.trim())
			.filter(Boolean);
		for (let idx = 0; idx < parts.length; idx += 1) {
			addEdge(sourceKey, parts[idx], 'typeComposite', `${viaPrefix}[${idx}]`, sourceId, 'N:1');
		}
	};

	const applyStructureSummary = (
		key: string,
		objectType: string,
		summary: ObjectStructureSummary,
		sourceId: string
	): void => {
		for (const attr of summary.attributes) {
			readSummaryTypeList(key, attr.type, `attributes.${attr.name}.type`, sourceId);
		}
		for (const ts of summary.tabularSections) {
			for (const attr of ts.attributes) {
				readSummaryTypeList(key, attr.type, `tabularSections.${ts.name}.attributes.${attr.name}.type`, sourceId);
			}
		}
		if (summary.registerRecords) {
			for (let idx = 0; idx < summary.registerRecords.length; idx += 1) {
				addEdge(key, summary.registerRecords[idx], 'documentPostingRegisters', `registerRecords[${idx}]`, sourceId, '1:N');
			}
		}
		if (summary.definedTypes) {
			for (const dt of summary.definedTypes) {
				addEdge(key, dt, 'typeComposite', 'type', sourceId, '1:1');
			}
		}
		if (objectType === 'EventSubscription' && summary.eventSubscription) {
			const srcs = summary.eventSubscription.source ?? [];
			for (let idx = 0; idx < srcs.length; idx += 1) {
				addEdge(key, srcs[idx], 'subscriptionSource', `source[${idx}]`, sourceId, 'N:1');
			}
			if (summary.eventSubscription.handler) {
				addEdge(key, summary.eventSubscription.handler, 'subscriptionHandler', 'handler', sourceId, 'N:1');
			}
		}
		if (objectType === 'ScheduledJob' && summary.scheduledJob?.methodName) {
			addEdge(key, summary.scheduledJob.methodName, 'scheduledJobHandler', 'methodName', sourceId, 'N:1');
		}
		if (objectType === 'FunctionalOption' && summary.functionalOption) {
			if (summary.functionalOption.location) {
				addEdge(key, summary.functionalOption.location, 'functionalOptionLocation', 'location', sourceId, 'N:1');
			}
			const content = summary.functionalOption.content ?? [];
			for (let idx = 0; idx < content.length; idx += 1) {
				addEdge(key, content[idx], 'functionalOptionAffected', `content[${idx}]`, sourceId, '1:N');
			}
		}
		if (objectType === 'CommonAttribute' && summary.commonAttribute) {
			const types = summary.commonAttribute.type ?? [];
			for (const t of types) {
				addEdge(key, t, 'typeComposite', 'type', sourceId, '1:1');
			}
			const content = summary.commonAttribute.content ?? [];
			for (let idx = 0; idx < content.length; idx += 1) {
				addEdge(key, content[idx].mdObject, 'commonAttributeUsage', `content[${idx}]`, sourceId, '1:N');
			}
		}
	};

	for (const src of sources) {
		const objectTypes = Object.keys(src.itemsByType);
		const [commandsSnap, shardPairs] = await Promise.all([
			index.readCommands(src.id).catch(() => undefined),
			Promise.all(
				objectTypes.map(async (objType) => {
					const shard =
						(await index.readShard(src.id, objType).catch(() => undefined)) ??
						(await index.readShard(src.id, toCamelShardKind(objType)).catch(() => undefined));
					return [objType, shard] as const;
				})
			),
		]);

		for (const [objType, shard] of shardPairs) {
			if (!shard) {
				continue;
			}
			for (const [objName, summary] of Object.entries(shard)) {
				const key = `${objType}.${objName}`;
				if (!parsedMdoKeys.has(key)) {
					applyStructureSummary(key, objType, summary, src.id);
				}
			}
		}

		if (commandsSnap) {
			applyCommandsSnapshot(commandsSnap, src.id, parsedMdoKeys, addEdge, recordSubsystemMembership);
		}
	}

	// Заполняем subsystemKeys на узлах
	for (const [targetKey, subKeys] of subsystemMemberships.entries()) {
		const node = nodeMap.get(targetKey);
		if (node) {
			nodeMap.set(targetKey, {
				...node,
				subsystemKeys: Array.from(subKeys).sort((a, b) => a.localeCompare(b, 'ru')),
			});
		}
	}

	const nodes = Array.from(nodeMap.values()).sort((a, b) => a.key.localeCompare(b.key, 'ru'));
	const edges: ErEdge[] = Array.from(edgeMap.values())
		.map((e) => ({
			sourceKey: e.sourceKey,
			targetKey: e.targetKey,
			kind: e.kind,
			cardinality: e.cardinality,
			via: Array.from(e.via),
		}))
		.sort((a, b) =>
			`${a.sourceKey}|${a.kind}|${a.targetKey}`.localeCompare(`${b.sourceKey}|${b.kind}|${b.targetKey}`, 'ru')
		);

	return {
		projectRoot: resolvedRoot,
		mainSchemaVersion: snapshot.mainSchemaVersion,
		mainSchemaVersionFlag: snapshot.mainSchemaVersionFlag,
		nodeCount: nodes.length,
		edgeCount: edges.length,
		nodes,
		edges,
	};
}

function applyCommandsSnapshot(
	commandsSnap: CommandsIndexSnapshot,
	sourceId: string,
	parsedMdoKeys: ReadonlySet<string>,
	addEdge: (
		sourceKey: string,
		rawTarget: string,
		kind: ErRelationKind,
		viaLabel: string,
		sourceId: string,
		cardinality?: string
	) => string | undefined,
	recordSubsystemMembership: (targetKey: string, subsystemKey: string) => void
): void {
	for (const cmd of commandsSnap.commands) {
		if (!cmd.parameterTypes || cmd.parameterTypes.length === 0) {
			continue;
		}
		const sourceKey =
			cmd.sourceKind === 'CommonCommand'
				? `CommonCommand.${cmd.name}`
				: cmd.ownerObject ?? '';
		if (!sourceKey) {
			continue;
		}
		for (let idx = 0; idx < cmd.parameterTypes.length; idx += 1) {
			addEdge(
				sourceKey,
				cmd.parameterTypes[idx],
				'commandParameterType',
				`commandParameterType[${idx}]`,
				sourceId,
				'N:1'
			);
		}
	}

	for (const sub of commandsSnap.subsystems) {
		const subKey = `Subsystem.${sub.name}`;
		if (parsedMdoKeys.has(subKey)) {
			continue;
		}
		for (let idx = 0; idx < sub.content.length; idx += 1) {
			const targetKey = addEdge(subKey, sub.content[idx], 'subsystemMembership', `content[${idx}]`, sourceId, '1:N');
			if (targetKey) {
				recordSubsystemMembership(targetKey, subKey);
			}
		}
	}
}
