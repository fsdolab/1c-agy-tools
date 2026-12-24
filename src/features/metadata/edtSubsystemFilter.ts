/**
 * Отбор объектов дерева метаданных по подсистемам 1C:EDT (`.mdo`).
 * Clean-room реализация без синхронных операций ФС.
 * @module edtSubsystemFilter
 */

import * as path from 'node:path';
import type * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { buildEdtSubsystemTree } from './edtMdoParser';
import type { ProjectMetadataTreeDto } from './metadataCatalogTree';

const log = logger.scope('metadata');

export interface SubsystemNode {
	readonly name: string;
	readonly xmlPath: string;
	readonly contentRefs: readonly string[];
	readonly children: readonly SubsystemNode[];
}

export interface SubsystemFilterOptions {
	readonly includeNested: boolean;
	readonly includeParents: boolean;
}

export interface SubsystemFilterResult {
	readonly names: Set<string>;
	readonly keys: Set<string>;
	readonly subsystemNames: Set<string>;
}

export interface SubsystemTreeSource {
	getCachedTree(): ProjectMetadataTreeDto | undefined;
	readonly projectRoot: string | undefined;
}

const VALID_REF_OBJECT_TYPES = new Set<string>([
	'Catalog',
	'Constant',
	'Enum',
	'Document',
	'DocumentJournal',
	'Report',
	'DataProcessor',
	'ChartOfCharacteristicTypes',
	'ChartOfAccounts',
	'ChartOfCalculationTypes',
	'InformationRegister',
	'AccumulationRegister',
	'AccountingRegister',
	'CalculationRegister',
	'BusinessProcess',
	'Task',
	'ExchangePlan',
	'CommonModule',
	'CommonPicture',
	'CommonAttribute',
	'Subsystem',
	'Role',
	'SessionParameter',
	'ExternalDataSource',
	'DocumentNumerator',
]);

/**
 * Загружает деревья подсистем для всех поддерживаемых источников 1C:EDT текущего дерева.
 */
export async function loadSubsystemTrees(
	_context: vscode.ExtensionContext,
	controller: SubsystemTreeSource
): Promise<SubsystemNode[]> {
	const cachedTree = controller.getCachedTree();
	const rootDir = controller.projectRoot;
	if (!cachedTree || !rootDir) {
		return [];
	}

	const mdoPaths = cachedTree.sources
		.filter((src) => src.configurationXmlRelativePath && src.schemaSupported !== false)
		.map((src) => path.join(rootDir, src.configurationXmlRelativePath))
		.filter((cfgPath) => cfgPath.toLowerCase().endsWith('.mdo'));

	const batches = await Promise.all(
		mdoPaths.map(async (cfgPath): Promise<readonly SubsystemNode[]> => {
			try {
				const parsed = await buildEdtSubsystemTree(cfgPath);
				return Array.isArray(parsed) ? parsed : [];
			} catch (err) {
				log.error(`подсистемы: ${err instanceof Error ? err.message : String(err)}`);
				return [];
			}
		})
	);

	return batches.flat();
}

function addNodeToFilter(node: SubsystemNode, target: SubsystemFilterResult): void {
	target.subsystemNames.add(node.name);
	target.names.add(node.name);
	target.keys.add(`Subsystem.${node.name}`);

	for (const objName of parseContentRefsToObjectNames([...node.contentRefs])) {
		target.names.add(objName);
	}
	for (const objKey of parseContentRefsToObjectKeys([...node.contentRefs])) {
		target.keys.add(objKey);
	}
}

function addSubtreeToFilter(node: SubsystemNode, target: SubsystemFilterResult): void {
	addNodeToFilter(node, target);
	for (const child of node.children) {
		addSubtreeToFilter(child, target);
	}
}

/**
 * Вычисляет множества разрешённых имён и ключей объектов по выбранным подсистемам.
 */
export function computeSubsystemFilter(
	roots: readonly SubsystemNode[],
	checkedPaths: ReadonlySet<string>,
	options: SubsystemFilterOptions
): SubsystemFilterResult {
	const result: SubsystemFilterResult = {
		names: new Set<string>(),
		keys: new Set<string>(),
		subsystemNames: new Set<string>(),
	};
	if (checkedPaths.size === 0) {
		return result;
	}

	const visit = (node: SubsystemNode, parentChain: readonly SubsystemNode[]): void => {
		if (checkedPaths.has(node.xmlPath)) {
			addNodeToFilter(node, result);
			if (options.includeNested) {
				for (const child of node.children) {
					addSubtreeToFilter(child, result);
				}
			}
			if (options.includeParents) {
				for (const ancestor of parentChain) {
					addNodeToFilter(ancestor, result);
				}
			}
		}
		const nextChain = [...parentChain, node];
		for (const child of node.children) {
			visit(child, nextChain);
		}
	};

	for (const root of roots) {
		visit(root, []);
	}
	return result;
}

/**
 * Ищет узел подсистемы по имени на любом уровне вложенности.
 */
export function findSubsystemByName(
	roots: readonly SubsystemNode[],
	name: string
): SubsystemNode | undefined {
	for (const node of roots) {
		if (node.name === name) {
			return node;
		}
		const nested = findSubsystemByName(node.children, name);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

/**
 * Извлекает имена объектов из ссылок состава (`Catalog.Номенклатура`, `Catalogs/Номенклатура.xml`).
 */
export function parseContentRefsToObjectNames(contentRefs: string[]): Set<string> {
	const names = new Set<string>();
	for (const rawRef of contentRefs) {
		const trimmed = rawRef.trim();
		if (!trimmed) {
			continue;
		}
		const segments = trimmed.split(/[\\/]/g).filter((part) => part.length > 0);
		const tail = (segments[segments.length - 1] ?? '').replace(/\.xml$/i, '');
		const dotParts = tail.split('.').filter((part) => part.length > 0);
		const objectName = dotParts[dotParts.length - 1] ?? '';
		if (objectName) {
			names.add(objectName);
		}
	}
	return names;
}

/**
 * Извлекает канонические ключи `<ТипОбъекта>.<Имя>` из ссылок состава подсистемы.
 */
export function parseContentRefsToObjectKeys(contentRefs: string[]): Set<string> {
	const keys = new Set<string>();
	for (const rawRef of contentRefs) {
		const trimmed = rawRef.trim();
		if (!trimmed) {
			continue;
		}
		const dotIndex = trimmed.indexOf('.');
		if (dotIndex <= 0) {
			continue;
		}
		const typePrefix = trimmed.slice(0, dotIndex).trim();
		const objectName = trimmed.slice(dotIndex + 1).trim();
		if (objectName && VALID_REF_OBJECT_TYPES.has(typePrefix)) {
			keys.add(`${typePrefix}.${objectName}`);
		}
	}
	return keys;
}
