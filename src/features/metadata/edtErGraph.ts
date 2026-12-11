import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ErEdge, ErGraph, ErNode, ErRelationKind } from './er/erTypes';
import { buildEdtProjectMetadataTree, ProjectMetadataTreeDto } from './edtMetadataTree';
import { parseMdoXml } from './edtMdoParser';
import { parseRoleRightsXml } from './roleRightsXml';

/**
 * Clean-room native 1C:EDT ER graph builder (`ErGraph`).
 * Replaces `md-sparrow build-er-graph` without spawning Java.
 */

export interface EdtErGraphOptions {
	sourceId?: string;
	includePartialTargets?: boolean;
	tree?: ProjectMetadataTreeDto;
}

const REF_PREFIX_TO_OBJECT_TYPE: Array<[string, string]> = [
	['CatalogRef.', 'Catalog'],
	['CatalogObject.', 'Catalog'],
	['CatalogManager.', 'Catalog'],
	['CatalogSelection.', 'Catalog'],
	['CatalogList.', 'Catalog'],
	['DocumentRef.', 'Document'],
	['DocumentObject.', 'Document'],
	['DocumentManager.', 'Document'],
	['DocumentSelection.', 'Document'],
	['DocumentList.', 'Document'],
	['EnumRef.', 'Enum'],
	['EnumManager.', 'Enum'],
	['ChartOfCharacteristicTypesRef.', 'ChartOfCharacteristicTypes'],
	['ChartOfCharacteristicTypesObject.', 'ChartOfCharacteristicTypes'],
	['ChartOfAccountsRef.', 'ChartOfAccounts'],
	['ChartOfAccountsObject.', 'ChartOfAccounts'],
	['ChartOfCalculationTypesRef.', 'ChartOfCalculationTypes'],
	['ChartOfCalculationTypesObject.', 'ChartOfCalculationTypes'],
	['ExchangePlanRef.', 'ExchangePlan'],
	['ExchangePlanObject.', 'ExchangePlan'],
	['BusinessProcessRef.', 'BusinessProcess'],
	['BusinessProcessObject.', 'BusinessProcess'],
	['TaskRef.', 'Task'],
	['TaskObject.', 'Task'],
	['InformationRegisterRecordSet.', 'InformationRegister'],
	['InformationRegisterManager.', 'InformationRegister'],
	['AccumulationRegisterRecordSet.', 'AccumulationRegister'],
	['AccumulationRegisterManager.', 'AccumulationRegister'],
	['AccountingRegisterRecordSet.', 'AccountingRegister'],
	['CalculationRegisterRecordSet.', 'CalculationRegister'],
	['DefinedType.', 'DefinedType'],
	['Role.', 'Role'],
	['Subsystem.', 'Subsystem'],
	['CommonModule.', 'CommonModule'],
	['CommonAttribute.', 'CommonAttribute'],
	['CommonCommand.', 'CommonCommand'],
	['CommandGroup.', 'CommandGroup'],
	['CommonForm.', 'CommonForm'],
	['CommonTemplate.', 'CommonTemplate'],
	['CommonPicture.', 'CommonPicture'],
	['FunctionalOption.', 'FunctionalOption'],
	['FunctionalOptionsParameter.', 'FunctionalOptionsParameter'],
	['FilterCriterion.', 'FilterCriterion'],
	['EventSubscription.', 'EventSubscription'],
	['ScheduledJob.', 'ScheduledJob'],
	['DocumentJournal.', 'DocumentJournal'],
	['DocumentNumerator.', 'DocumentNumerator'],
	['Sequence.', 'Sequence'],
	['Constant.', 'Constant'],
	['Report.', 'Report'],
	['DataProcessor.', 'DataProcessor'],
	['InformationRegister.', 'InformationRegister'],
	['AccumulationRegister.', 'AccumulationRegister'],
	['AccountingRegister.', 'AccountingRegister'],
	['CalculationRegister.', 'CalculationRegister'],
	['BusinessProcess.', 'BusinessProcess'],
	['Task.', 'Task'],
	['Catalog.', 'Catalog'],
	['Document.', 'Document'],
	['Enum.', 'Enum'],
	['ExchangePlan.', 'ExchangePlan'],
	['ChartOfCharacteristicTypes.', 'ChartOfCharacteristicTypes'],
	['ChartOfAccounts.', 'ChartOfAccounts'],
	['ChartOfCalculationTypes.', 'ChartOfCalculationTypes'],
	['WebService.', 'WebService'],
	['HTTPService.', 'HTTPService'],
	['XDTOPackage.', 'XDTOPackage'],
	['ExternalDataSource.', 'ExternalDataSource'],
];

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
	return typeof v === 'string' ? v.trim() : (v !== undefined && v !== null ? String(v).trim() : '');
}

export function normalizeEdtReferenceToObjectKey(rawRef: string): string | undefined {
	const trimmed = rawRef.trim();
	if (!trimmed) {
		return undefined;
	}
	for (const [prefix, objType] of REF_PREFIX_TO_OBJECT_TYPE) {
		if (trimmed.startsWith(prefix)) {
			const rest = trimmed.slice(prefix.length);
			const objName = rest.includes('.') ? rest.slice(0, rest.indexOf('.')) : rest;
			if (objName) {
				return `${objType}.${objName}`;
			}
		}
	}
	return undefined;
}

function collectTypeRefs(typeNode: unknown): string[] {
	if (!isRecord(typeNode)) {
		return [];
	}
	return asArray<unknown>(typeNode.types)
		.map((t) => asStr(t))
		.filter(Boolean);
}

export function buildEdtErGraph(projectRoot: string, options?: EdtErGraphOptions): ErGraph {
	const resolvedRoot = path.resolve(projectRoot);
	const tree = options?.tree ?? buildEdtProjectMetadataTree(resolvedRoot, { includeEmptyGroups: false });
	const nodeMap = new Map<string, ErNode>();
	const subsystemMemberships = new Map<string, Set<string>>();

	const sources = options?.sourceId
		? tree.sources.filter((s) => s.id === options.sourceId)
		: tree.sources;

	const itemPaths: Array<{ key: string; objectType: string; name: string; sourceId: string; mdoPath: string }> = [];

	const registerItem = (
		sourceId: string,
		objectType: string,
		name: string,
		synonym: string,
		relPath: string,
	): void => {
		const key = `${objectType}.${name}`;
		if (!nodeMap.has(key)) {
			nodeMap.set(key, {
				key,
				objectType,
				name,
				synonym: synonym || name,
				sourceId,
				relativePath: relPath,
				subsystemKeys: [],
				partial: false,
			});
		}
		if (relPath) {
			itemPaths.push({
				key,
				objectType,
				name,
				sourceId,
				mdoPath: path.isAbsolute(relPath) ? relPath : path.join(resolvedRoot, relPath),
			});
		}
	};

	for (const src of sources) {
		for (const group of src.groups) {
			for (const item of group.items) {
				registerItem(src.id, item.objectType, item.name, item.synonym || item.name, item.relativePath);
			}
			for (const sub of group.subgroups ?? []) {
				for (const item of sub.items) {
					registerItem(src.id, item.objectType, item.name, item.synonym || item.name, item.relativePath);
				}
			}
		}
	}

	// Edge accumulator: key = sourceKey|targetKey|kind
	const edgeMap = new Map<string, { sourceKey: string; targetKey: string; kind: ErRelationKind; cardinality: string; via: Set<string> }>();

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
		cardinality = '1:N',
	): void => {
		const targetKey = normalizeEdtReferenceToObjectKey(rawTarget);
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

	for (const item of itemPaths) {
		if (!fs.existsSync(item.mdoPath)) {
			continue;
		}
		let root: Record<string, unknown>;
		try {
			root = parseMdoXml(fs.readFileSync(item.mdoPath, 'utf8')).root;
		} catch {
			continue;
		}

		// Attributes, dimensions, resources, columns, addressingAttributes
		for (const [colTag, prefix, relKind] of [
			['attributes', 'Attribute', 'typeComposite'],
			['dimensions', 'Dimension', 'registerDimensionType'],
			['resources', 'Resource', 'registerResourceType'],
			['columns', 'Column', 'typeComposite'],
			['addressingAttributes', 'AddressingAttribute', 'typeComposite'],
		] as const) {
			for (const child of asArray<unknown>(root[colTag])) {
				if (!isRecord(child)) {
					continue;
				}
				const cName = asStr(child.name) || prefix;
				for (const t of collectTypeRefs(child.type)) {
					addEdge(item.key, t, relKind, `${prefix}.${cName}`, item.sourceId, 'N:1');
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
				for (const t of collectTypeRefs(attr.type)) {
					addEdge(item.key, t, 'typeComposite', `TabularSection.${tsName}.${aName}`, item.sourceId, '1:N');
				}
			}
		}

		// Catalog owners
		for (const own of asArray<unknown>(root.owners)) {
			const s = asStr(own);
			if (s) {
				addEdge(item.key, s, 'catalogOwners', 'owners', item.sourceId, 'N:1');
			}
		}

		// BasedOn (Document, BusinessProcess, Task)
		for (const bo of asArray<unknown>(root.basedOn)) {
			const s = asStr(bo);
			if (s) {
				addEdge(item.key, s, 'documentBasedOn', 'basedOn', item.sourceId, 'N:1');
			}
		}

		// Document registerRecords
		for (const rr of asArray<unknown>(root.registerRecords)) {
			const s = asStr(rr);
			if (s) {
				addEdge(item.key, s, 'documentPostingRegisters', 'registerRecords', item.sourceId, '1:N');
			}
		}

		// DocumentJournal registeredDocuments
		for (const rd of asArray<unknown>(root.registeredDocuments)) {
			const s = asStr(rd);
			if (s) {
				addEdge(item.key, s, 'documentJournalEntries', 'registeredDocuments', item.sourceId, '1:N');
			}
		}

		// Sequence documents
		for (const docRef of asArray<unknown>(root.documents)) {
			const s = asStr(docRef);
			if (s) {
				addEdge(item.key, s, 'sequenceDocuments', 'documents', item.sourceId, '1:N');
			}
		}

		// DefinedType / ChartOfCharacteristicTypes / Constant / SessionParameter / FunctionalOptionsParameter type
		if (isRecord(root.type)) {
			const kind: ErRelationKind = item.objectType === 'FilterCriterion' ? 'filterCriterionType' : 'typeComposite';
			for (const t of collectTypeRefs(root.type)) {
				addEdge(item.key, t, kind, 'type', item.sourceId, '1:1');
			}
		}

		// Subsystem content + subsystemKeys membership
		if (item.objectType === 'Subsystem') {
			for (const c of asArray<unknown>(root.content)) {
				const s = isRecord(c) ? asStr(c.mdObject || c.metadata) : asStr(c);
				if (s) {
					addEdge(item.key, s, 'subsystemMembership', 'content', item.sourceId, '1:N');
					const targetKey = normalizeEdtReferenceToObjectKey(s);
					if (targetKey) {
						let set = subsystemMemberships.get(targetKey);
						if (!set) {
							set = new Set<string>();
							subsystemMemberships.set(targetKey, set);
						}
						set.add(item.key);
					}
				}
			}
		}

		// FunctionalOption content & location
		if (item.objectType === 'FunctionalOption') {
			const loc = asStr(root.location);
			if (loc) {
				addEdge(item.key, loc, 'functionalOptionLocation', 'location', item.sourceId, 'N:1');
			}
			for (const c of asArray<unknown>(root.content)) {
				const s = asStr(c);
				if (s) {
					addEdge(item.key, s, 'functionalOptionAffected', 'content', item.sourceId, '1:N');
				}
			}
		}

		// FilterCriterion content
		if (item.objectType === 'FilterCriterion') {
			for (const c of asArray<unknown>(root.content)) {
				const s = asStr(c);
				if (s) {
					addEdge(item.key, s, 'filterCriterionContent', 'content', item.sourceId, '1:N');
				}
			}
		}

		// CommonAttribute content
		if (item.objectType === 'CommonAttribute') {
			for (const c of asArray<unknown>(root.content)) {
				const s = isRecord(c) ? asStr(c.metadata || c.mdObject) : asStr(c);
				if (s) {
					addEdge(item.key, s, 'commonAttributeUsage', 'content', item.sourceId, '1:N');
				}
			}
		}

		// ExchangePlan content
		if (item.objectType === 'ExchangePlan') {
			for (const c of asArray<unknown>(root.content)) {
				const s = isRecord(c) ? asStr(c.mdObject || c.metadata) : asStr(c);
				if (s) {
					addEdge(item.key, s, 'exchangePlanContent', 'content', item.sourceId, '1:N');
				}
			}
		}

		// EventSubscription source + handler
		if (item.objectType === 'EventSubscription') {
			if (isRecord(root.source)) {
				for (const t of collectTypeRefs(root.source)) {
					addEdge(item.key, t, 'subscriptionSource', 'source', item.sourceId, 'N:1');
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

		// Role Rights.rights
		if (item.objectType === 'Role') {
			const rightsPath = path.join(path.dirname(item.mdoPath), 'Rights.rights');
			if (fs.existsSync(rightsPath)) {
				try {
					const rights = parseRoleRightsXml(fs.readFileSync(rightsPath, 'utf8'));
					for (const obj of rights.objects) {
						addEdge(item.key, obj.name, 'roleObjectRights', 'Rights.rights', item.sourceId, 'N:M');
					}
				} catch {
					// ignore malformed rights file
				}
			}
		}
	}

	// Populate subsystemKeys on nodes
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
		.sort((a, b) => `${a.sourceKey}|${a.kind}|${a.targetKey}`.localeCompare(`${b.sourceKey}|${b.kind}|${b.targetKey}`, 'ru'));

	return {
		projectRoot: tree.projectRoot,
		mainSchemaVersion: tree.mainSchemaVersion,
		mainSchemaVersionFlag: tree.mainSchemaVersionFlag,
		nodeCount: nodes.length,
		edgeCount: edges.length,
		nodes,
		edges,
	};
}
