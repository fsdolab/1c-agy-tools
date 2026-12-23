/**
 * Основной движок 2-way / 3-way сравнения и подготовки объединения 1C:EDT.
 *
 * Реализует:
 * - Быстрое сопоставление по `MatchingStrategy` (`UUID` | `NAME` | `UUID_THEN_NAME`)
 *   и ручным соответствиям (`setCorrespondence` / `breakCorrespondence`);
 * - Fast-Path Skip по SHA-1 `aggregateHash` без парсинга XML/BSL;
 * - 3-way классификацию `twiceChanged` (`CONFLICTING_CHANGES` vs `TWICE_CHANGED_SAME`);
 * - Обогащение правилами поддержки из `Configuration.distr` (`edtSupportRules.ts`)
 *   и авто-расстановку правил обновления ERP/КА (`applyErpUpgradePreset`);
 * - Ленивое глубокое раскрытие узла (`expandNodeDeep`: `.mdo`, `Rights.rights`,
 *   `Predefined.xml` / `<predefined>`, структурный BSL-diff).
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module compareEngine
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { EdtSupportRulesModel } from '../metadata/edtSupportRules';
import { compareBslModules } from './bslStructuralCompare';
import { indexCompareSource } from './compareIndexer';
import {
	resolveAllCompareSources,
	type ResolveSourceOptions,
} from './compareSourceResolver';
import type {
	BslFileCompareResult,
	CompareDeepDetail,
	CompareMode,
	CompareNodeDto,
	CompareNodeStatus,
	CompareOptions,
	CompareSession,
	CompareSourceSpec,
	ComparisonFilterKind,
	IndexedObjectEntry,
	IndexedObjectFile,
	IndexedSourceSnapshot,
	ManualCorrespondenceEntry,
	MatchingStrategy,
	MergeRule,
	OtherFileDiffEntry,
	PredefinedTabularDiff,
	ResolvedCompareSource,
	RightsTabularDiff,
	SupportState,
} from './compareTypes';
import { diffMdoXml, diffPredefinedData, diffRightsFiles } from './mdoDiffEngine';

export interface CreateCompareSessionInput {
	readonly main: ResolvedCompareSource | IndexedSourceSnapshot | string;
	readonly other: ResolvedCompareSource | IndexedSourceSnapshot | string;
	readonly ancestor?: ResolvedCompareSource | IndexedSourceSnapshot | string;
	readonly options?: Partial<CompareOptions>;
}

const PREDEFINED_OWNER_TYPES = new Set([
	'Catalog',
	'ChartOfCharacteristicTypes',
	'ChartOfAccounts',
	'ChartOfCalculationTypes',
]);

const ALL_FILTER_KINDS: readonly ComparisonFilterKind[] = [
	'ALL',
	'DIFFS_ONLY',
	'TWICE_CHANGED',
	'CONFLICTING_CHANGES',
	'TWICE_CHANGED_SAME',
	'ONLY_OTHER_CHANGED',
	'ONLY_MAIN_CHANGED',
	'ONLY_MAIN',
	'ONLY_OTHER',
	'ADDED_IN_OTHER',
	'DELETED_IN_OTHER',
	'SUPPORTED_CHANGED',
	'ORDER_CHANGED',
	'BSL_ONLY',
	'METADATA_ONLY',
];

function isIndexedSnapshot(v: unknown): v is IndexedSourceSnapshot {
	return typeof v === 'object' && v !== null && 'objects' in v && 'byId' in v && 'byUuid' in v;
}

function isResolvedSource(v: unknown): v is ResolvedCompareSource {
	return typeof v === 'object' && v !== null && 'srcDir' in v && 'formatDetected' in v;
}

function toSourceSummary(
	input: ResolvedCompareSource | IndexedSourceSnapshot | string,
	snapshot: IndexedSourceSnapshot
): CompareSession['mainSource'] {
	if (isResolvedSource(input)) {
		return {
			kind: input.kind,
			originalTarget: input.originalTarget,
			label: input.label,
			projectRoot: input.projectRoot,
			srcDir: input.srcDir,
			formatDetected: input.formatDetected,
		};
	}
	const srcDir = snapshot.srcDir;
	const projectRoot = path.basename(srcDir).toLowerCase() === 'src' ? path.dirname(srcDir) : srcDir;
	return {
		kind: 'fileSystem',
		originalTarget: srcDir,
		label: snapshot.label,
		projectRoot,
		srcDir,
		formatDetected: 'edt',
	};
}

function resolveSupportState(
	rules: EdtSupportRulesModel | undefined,
	entry: IndexedObjectEntry | undefined
): SupportState {
	if (!entry || !rules || rules.isEmpty()) {
		return 'custom';
	}
	if (entry.mdType === 'Configuration') {
		return rules.configurationState() ?? 'custom';
	}
	return rules.effectiveState(entry.uuid) ?? 'custom';
}

function detectFileKindFlags(
	main?: IndexedObjectEntry,
	other?: IndexedObjectEntry,
	ancestor?: IndexedObjectEntry
): { readonly hasBslDiff: boolean; readonly hasMetadataDiff: boolean } {
	const fileHashMap = (entry?: IndexedObjectEntry): Map<string, string> => {
		const map = new Map<string, string>();
		if (!entry) {
			return map;
		}
		for (const f of entry.files) {
			map.set(f.relPath.toLowerCase(), f.sha1);
		}
		return map;
	};

	const mFiles = fileHashMap(main);
	const oFiles = fileHashMap(other);
	const aFiles = ancestor ? fileHashMap(ancestor) : undefined;
	const allRel = new Set<string>([...mFiles.keys(), ...oFiles.keys(), ...(aFiles ? aFiles.keys() : [])]);

	let hasBslDiff = false;
	let hasMetadataDiff = false;

	for (const rel of allRel) {
		const mHash = mFiles.get(rel);
		const oHash = oFiles.get(rel);
		const aHash = aFiles?.get(rel);
		const differs = aFiles
			? mHash !== oHash || mHash !== aHash || oHash !== aHash
			: mHash !== oHash;
		if (!differs) {
			continue;
		}
		if (rel.endsWith('.bsl')) {
			hasBslDiff = true;
		} else {
			hasMetadataDiff = true;
		}
		if (hasBslDiff && hasMetadataDiff) {
			break;
		}
	}

	return { hasBslDiff, hasMetadataDiff };
}

function buildCompareNode(params: {
	readonly mode: CompareMode;
	readonly main?: IndexedObjectEntry;
	readonly other?: IndexedObjectEntry;
	readonly ancestor?: IndexedObjectEntry;
	readonly matchedBy: CompareNodeDto['matchedBy'];
	readonly manualPaired: boolean;
	readonly mainRules?: EdtSupportRulesModel;
	readonly otherRules?: EdtSupportRulesModel;
	readonly allowDeleteMainObjects: boolean;
}): CompareNodeDto {
	const { mode, main, other, ancestor, matchedBy, manualPaired, mainRules, otherRules, allowDeleteMainObjects } = params;
	const primary = main ?? other ?? ancestor;
	if (!primary) {
		throw new Error('Невозможно построить узел сравнения без хотя бы одного объекта.');
	}

	const id =
		main && other && main.id !== other.id
			? `${main.id}::${other.id}`
			: main?.id ?? other?.id ?? ancestor?.id ?? '';

	const supportState = resolveSupportState(mainRules, main);
	const supportStateOther = other ? resolveSupportState(otherRules, other) : undefined;

	const subsystemSet = new Set<string>([
		...(main?.subsystemIds ?? []),
		...(other?.subsystemIds ?? []),
		...(ancestor?.subsystemIds ?? []),
	]);

	// Fast-Path Skip по aggregateHash
	if (mode === 'twoWay') {
		if (main && other && main.aggregateHash === other.aggregateHash) {
			return {
				id,
				mdType: main.mdType,
				name: main.name,
				otherName: other.name,
				label: main.synonym || main.name,
				uuidMain: main.uuid || undefined,
				uuidOther: other.uuid || undefined,
				mdoRelPathMain: main.mdoRelPath,
				mdoRelPathOther: other.mdoRelPath,
				dirRelPathMain: main.dirRelPath,
				dirRelPathOther: other.dirRelPath,
				aggregateHashMain: main.aggregateHash,
				aggregateHashOther: other.aggregateHash,
				status: 'IDENTICAL',
				twiceChanged: false,
				conflicting: false,
				twiceChangedSame: false,
				mainChanged: false,
				otherChanged: false,
				orderChanged: false,
				hasBslDiff: false,
				hasMetadataDiff: false,
				supportState,
				supportStateOther,
				mergeRule: 'SKIP',
				reviewed: false,
				subsystemIds: [...subsystemSet],
				matchedBy,
				manualPaired,
				fastSkipped: true,
			};
		}

		const status: CompareNodeStatus = main && other ? 'MODIFIED' : main ? 'ONLY_MAIN' : 'ONLY_OTHER';
		const flags = detectFileKindFlags(main, other);
		const mergeRule: MergeRule =
			status === 'ONLY_MAIN'
				? 'TAKE_MAIN'
				: status === 'ONLY_OTHER'
					? 'TAKE_OTHER'
					: 'UNDECIDED';

		return {
			id,
			mdType: primary.mdType,
			name: main?.name ?? other?.name ?? primary.name,
			...(other ? { otherName: other.name } : {}),
			label: main?.synonym || other?.synonym || primary.name,
			...(main?.uuid ? { uuidMain: main.uuid } : {}),
			...(other?.uuid ? { uuidOther: other.uuid } : {}),
			...(main ? { mdoRelPathMain: main.mdoRelPath, dirRelPathMain: main.dirRelPath, aggregateHashMain: main.aggregateHash } : {}),
			...(other ? { mdoRelPathOther: other.mdoRelPath, dirRelPathOther: other.dirRelPath, aggregateHashOther: other.aggregateHash } : {}),
			status,
			twiceChanged: false,
			conflicting: false,
			twiceChangedSame: false,
			mainChanged: main !== undefined && (!other || main.aggregateHash !== other.aggregateHash),
			otherChanged: other !== undefined && (!main || main.aggregateHash !== other.aggregateHash),
			orderChanged: false,
			hasBslDiff: flags.hasBslDiff,
			hasMetadataDiff: flags.hasMetadataDiff,
			supportState,
			...(supportStateOther ? { supportStateOther } : {}),
			mergeRule,
			reviewed: false,
			subsystemIds: [...subsystemSet],
			matchedBy,
			manualPaired,
			fastSkipped: false,
		};
	}

	// 3-Way Fast-Path Skip
	if (
		main &&
		other &&
		ancestor &&
		main.aggregateHash === other.aggregateHash &&
		main.aggregateHash === ancestor.aggregateHash
	) {
		return {
			id,
			mdType: main.mdType,
			name: main.name,
			otherName: other.name,
			ancestorName: ancestor.name,
			label: main.synonym || main.name,
			uuidMain: main.uuid || undefined,
			uuidOther: other.uuid || undefined,
			uuidAncestor: ancestor.uuid || undefined,
			mdoRelPathMain: main.mdoRelPath,
			mdoRelPathOther: other.mdoRelPath,
			mdoRelPathAncestor: ancestor.mdoRelPath,
			dirRelPathMain: main.dirRelPath,
			dirRelPathOther: other.dirRelPath,
			dirRelPathAncestor: ancestor.dirRelPath,
			aggregateHashMain: main.aggregateHash,
			aggregateHashOther: other.aggregateHash,
			aggregateHashAncestor: ancestor.aggregateHash,
			status: 'IDENTICAL',
			twiceChanged: false,
			conflicting: false,
			twiceChangedSame: false,
			mainChanged: false,
			otherChanged: false,
			orderChanged: false,
			hasBslDiff: false,
			hasMetadataDiff: false,
			supportState,
			supportStateOther,
			mergeRule: 'SKIP',
			reviewed: false,
			subsystemIds: [...subsystemSet],
			matchedBy,
			manualPaired,
			fastSkipped: true,
		};
	}

	const mainChanged =
		(main !== undefined) !== (ancestor !== undefined) ||
		(main !== undefined && ancestor !== undefined && main.aggregateHash !== ancestor.aggregateHash);
	const otherChanged =
		(other !== undefined) !== (ancestor !== undefined) ||
		(other !== undefined && ancestor !== undefined && other.aggregateHash !== ancestor.aggregateHash);

	const twiceChanged = mainChanged && otherChanged;
	const twiceChangedSame =
		twiceChanged &&
		((main === undefined && other === undefined) ||
			(main !== undefined && other !== undefined && main.aggregateHash === other.aggregateHash));
	const conflicting = twiceChanged && !twiceChangedSame;

	let status: CompareNodeStatus;
	if (!mainChanged && !otherChanged) {
		status = 'IDENTICAL';
	} else if (!ancestor && !main && other) {
		status = 'ADDED_IN_OTHER';
	} else if (ancestor && main && !other) {
		status = 'DELETED_IN_OTHER';
	} else if (!ancestor && main && !other) {
		status = 'ONLY_MAIN';
	} else if (ancestor && !main && other) {
		status = conflicting ? 'CONFLICT' : 'ONLY_OTHER';
	} else if (conflicting) {
		status = 'CONFLICT';
	} else {
		status = 'MODIFIED';
	}

	let mergeRule: MergeRule = 'SKIP';
	if (status === 'IDENTICAL') {
		mergeRule = 'SKIP';
	} else if (status === 'ADDED_IN_OTHER') {
		mergeRule = 'TAKE_OTHER';
	} else if (status === 'DELETED_IN_OTHER') {
		mergeRule = allowDeleteMainObjects ? 'TAKE_OTHER' : 'TAKE_MAIN';
	} else if (status === 'ONLY_MAIN' || (mainChanged && !otherChanged)) {
		mergeRule = 'TAKE_MAIN';
	} else if (!mainChanged && otherChanged) {
		mergeRule = 'TAKE_OTHER';
	} else if (twiceChangedSame) {
		mergeRule = 'TAKE_MAIN';
	} else if (conflicting) {
		mergeRule = 'UNDECIDED';
	}

	const flags = detectFileKindFlags(main, other, ancestor);

	return {
		id,
		mdType: primary.mdType,
		name: main?.name ?? other?.name ?? ancestor?.name ?? primary.name,
		...(other ? { otherName: other.name } : {}),
		...(ancestor ? { ancestorName: ancestor.name } : {}),
		label: main?.synonym || other?.synonym || ancestor?.synonym || primary.name,
		...(main?.uuid ? { uuidMain: main.uuid } : {}),
		...(other?.uuid ? { uuidOther: other.uuid } : {}),
		...(ancestor?.uuid ? { uuidAncestor: ancestor.uuid } : {}),
		...(main ? { mdoRelPathMain: main.mdoRelPath, dirRelPathMain: main.dirRelPath, aggregateHashMain: main.aggregateHash } : {}),
		...(other ? { mdoRelPathOther: other.mdoRelPath, dirRelPathOther: other.dirRelPath, aggregateHashOther: other.aggregateHash } : {}),
		...(ancestor
			? {
					mdoRelPathAncestor: ancestor.mdoRelPath,
					dirRelPathAncestor: ancestor.dirRelPath,
					aggregateHashAncestor: ancestor.aggregateHash,
				}
			: {}),
		status,
		twiceChanged,
		conflicting,
		twiceChangedSame,
		mainChanged,
		otherChanged,
		orderChanged: false,
		hasBslDiff: flags.hasBslDiff,
		hasMetadataDiff: flags.hasMetadataDiff,
		supportState,
		...(supportStateOther ? { supportStateOther } : {}),
		mergeRule,
		reviewed: false,
		subsystemIds: [...subsystemSet],
		matchedBy,
		manualPaired,
		fastSkipped: false,
	};
}

function matchSourceObjects(params: {
	readonly mode: CompareMode;
	readonly matchingStrategy: MatchingStrategy;
	readonly mainSnapshot: IndexedSourceSnapshot;
	readonly otherSnapshot: IndexedSourceSnapshot;
	readonly ancestorSnapshot?: IndexedSourceSnapshot;
	readonly manualCorrespondences: readonly ManualCorrespondenceEntry[];
	readonly brokenIds: ReadonlySet<string>;
	readonly allowDeleteMainObjects: boolean;
	readonly previousNodes?: ReadonlyMap<string, CompareNodeDto>;
}): CompareNodeDto[] {
	const {
		mode,
		matchingStrategy,
		mainSnapshot,
		otherSnapshot,
		ancestorSnapshot,
		manualCorrespondences,
		brokenIds,
		allowDeleteMainObjects,
		previousNodes,
	} = params;

	const usedMain = new Set<string>();
	const usedOther = new Set<string>();
	const usedAncestor = new Set<string>();
	const usedNodeIds = new Set<string>();

	const nodes: CompareNodeDto[] = [];

	const findByStrategy = (
		snap: IndexedSourceSnapshot | undefined,
		used: Set<string>,
		source: IndexedObjectEntry,
		isBroken: boolean
	): { readonly entry?: IndexedObjectEntry; readonly matchedBy: CompareNodeDto['matchedBy'] } => {
		if (!snap || isBroken) {
			return { matchedBy: 'NONE' };
		}
		if (source.mdType === 'Configuration') {
			const cfg = snap.byId.get('Configuration.Configuration');
			if (cfg && !used.has(cfg.id)) {
				return { entry: cfg, matchedBy: source.uuid && cfg.uuid && source.uuid.toLowerCase() === cfg.uuid.toLowerCase() ? 'UUID' : 'NAME' };
			}
		}
		if (matchingStrategy === 'UUID' || matchingStrategy === 'UUID_THEN_NAME') {
			if (source.uuid) {
				const byU = snap.byUuid.get(source.uuid.toLowerCase());
				if (byU && !used.has(byU.id) && byU.mdType === source.mdType) {
					return { entry: byU, matchedBy: 'UUID' };
				}
			}
			if (matchingStrategy === 'UUID') {
				return { matchedBy: 'NONE' };
			}
		}
		const byIdExact = snap.byId.get(source.id);
		if (byIdExact && !used.has(byIdExact.id)) {
			return { entry: byIdExact, matchedBy: 'NAME' };
		}
		const targetKey = `${source.mdType}.${source.name}`.toLowerCase();
		for (const candidate of snap.objects) {
			if (used.has(candidate.id)) {
				continue;
			}
			if (`${candidate.mdType}.${candidate.name}`.toLowerCase() === targetKey) {
				return { entry: candidate, matchedBy: 'NAME' };
			}
		}
		return { matchedBy: 'NONE' };
	};

	const pushNode = (
		main: IndexedObjectEntry | undefined,
		other: IndexedObjectEntry | undefined,
		ancestor: IndexedObjectEntry | undefined,
		matchedBy: CompareNodeDto['matchedBy'],
		manualPaired: boolean
	): void => {
		const rawNode = buildCompareNode({
			mode,
			main,
			other,
			ancestor,
			matchedBy,
			manualPaired,
			mainRules: mainSnapshot.supportRules,
			otherRules: otherSnapshot.supportRules,
			allowDeleteMainObjects,
		});
		let uniqueId = rawNode.id;
		if (usedNodeIds.has(uniqueId)) {
			const suffix = main && !other ? 'main' : !main && other ? 'other' : 'extra';
			let candidate = `${uniqueId}::${suffix}`;
			let counter = 2;
			while (usedNodeIds.has(candidate)) {
				candidate = `${uniqueId}::${suffix}${counter}`;
				counter += 1;
			}
			uniqueId = candidate;
		}
		usedNodeIds.add(uniqueId);
		const node: CompareNodeDto = uniqueId === rawNode.id ? rawNode : { ...rawNode, id: uniqueId };
		const prev = previousNodes?.get(node.id);
		if (prev) {
			node.reviewed = prev.reviewed;
			if (prev.customMergedText !== undefined) {
				node.customMergedText = prev.customMergedText;
			}
			if (prev.customMergedFiles !== undefined) {
				node.customMergedFiles = prev.customMergedFiles;
			}
			if (prev.mergeRule === 'CUSTOM_MERGE') {
				node.mergeRule = 'CUSTOM_MERGE';
			}
		}
		nodes.push(node);
	};

	// 1. Сначала применяем явные ручные соответствия
	for (const mc of manualCorrespondences) {
		const m = mainSnapshot.byId.get(mc.mainId);
		const o = otherSnapshot.byId.get(mc.otherId);
		const a = mc.ancestorId && ancestorSnapshot ? ancestorSnapshot.byId.get(mc.ancestorId) : undefined;
		if (!m || !o) {
			continue;
		}
		if (usedMain.has(m.id) || usedOther.has(o.id)) {
			continue;
		}
		usedMain.add(m.id);
		usedOther.add(o.id);
		const ancEntry = a && !usedAncestor.has(a.id) ? a : findByStrategy(ancestorSnapshot, usedAncestor, m, false).entry;
		if (ancEntry) {
			usedAncestor.add(ancEntry.id);
		}
		pushNode(m, o, ancEntry, 'MANUAL', true);
	}

	// 2. Автоматическое сопоставление для объектов Main
	for (const m of mainSnapshot.objects) {
		if (usedMain.has(m.id)) {
			continue;
		}
		usedMain.add(m.id);
		const broken = brokenIds.has(m.id);
		const oMatch = findByStrategy(otherSnapshot, usedOther, m, broken);
		if (oMatch.entry) {
			usedOther.add(oMatch.entry.id);
		}
		const aMatch = findByStrategy(ancestorSnapshot, usedAncestor, m, broken);
		if (aMatch.entry) {
			usedAncestor.add(aMatch.entry.id);
		}
		pushNode(m, oMatch.entry, aMatch.entry, oMatch.entry || aMatch.entry ? (oMatch.matchedBy !== 'NONE' ? oMatch.matchedBy : aMatch.matchedBy) : 'NONE', false);
	}

	// 3. Оставшиеся объекты Other (новые или переименованные без соответствия)
	for (const o of otherSnapshot.objects) {
		if (usedOther.has(o.id)) {
			continue;
		}
		usedOther.add(o.id);
		const broken = brokenIds.has(o.id);
		const aMatch = findByStrategy(ancestorSnapshot, usedAncestor, o, broken);
		if (aMatch.entry) {
			usedAncestor.add(aMatch.entry.id);
		}
		pushNode(undefined, o, aMatch.entry, aMatch.matchedBy, false);
	}

	// 4. Оставшиеся объекты Ancestor (удалённые и в Main, и в Other — пропускаем или фиксируем только если присутствуют в одной из сторон)
	// Примечание: объекты, удалённые одновременно в Main и Other, отсутствуют в итоговой конфигурации и не требуют слияния.

	nodes.sort((a, b) => {
		if (a.mdType === 'Configuration' && b.mdType !== 'Configuration') {
			return -1;
		}
		if (b.mdType === 'Configuration' && a.mdType !== 'Configuration') {
			return 1;
		}
		if (a.mdType !== b.mdType) {
			return a.mdType.localeCompare(b.mdType, 'ru');
		}
		return a.name.localeCompare(b.name, 'ru');
	});

	return nodes;
}

/**
 * Проверяет, проходит ли узел указанный фильтр `ComparisonFilterKind`.
 */
export function matchesComparisonFilter(
	node: CompareNodeDto,
	filter: ComparisonFilterKind,
	mode: CompareMode
): boolean {
	switch (filter) {
		case 'ALL':
			return true;
		case 'DIFFS_ONLY':
			return node.status !== 'IDENTICAL';
		case 'TWICE_CHANGED':
			return node.twiceChanged;
		case 'CONFLICTING_CHANGES':
			return node.conflicting;
		case 'TWICE_CHANGED_SAME':
			return node.twiceChangedSame;
		case 'ONLY_OTHER_CHANGED':
			return node.status === 'MODIFIED' && !node.mainChanged && node.otherChanged;
		case 'ONLY_MAIN_CHANGED':
			return node.status === 'MODIFIED' && node.mainChanged && !node.otherChanged;
		case 'ONLY_MAIN':
			return node.status === 'ONLY_MAIN';
		case 'ONLY_OTHER':
			return node.status === 'ONLY_OTHER' || node.status === 'ADDED_IN_OTHER';
		case 'ADDED_IN_OTHER':
			return node.status === 'ADDED_IN_OTHER' || (mode === 'twoWay' && node.status === 'ONLY_OTHER');
		case 'DELETED_IN_OTHER':
			return node.status === 'DELETED_IN_OTHER' || (mode === 'twoWay' && node.status === 'ONLY_MAIN');
		case 'SUPPORTED_CHANGED':
			return (
				node.status !== 'IDENTICAL' &&
				(node.supportState === 'locked' ||
					node.supportState === 'editable' ||
					node.supportStateOther === 'locked' ||
					node.supportStateOther === 'editable')
			);
		case 'ORDER_CHANGED':
			return node.orderChanged;
		case 'BSL_ONLY':
			return node.status !== 'IDENTICAL' && node.hasBslDiff;
		case 'METADATA_ONLY':
			return node.status !== 'IDENTICAL' && node.hasMetadataDiff;
	}
}

/**
 * Пересчитывает счётчики всех фильтров и агрегированную статистику сессии.
 */
export function recomputeSessionMetrics(session: CompareSession, durationMsOverride?: number): void {
	const counts = {} as Record<ComparisonFilterKind, number>;
	for (const kind of ALL_FILTER_KINDS) {
		counts[kind] = 0;
	}

	let identical = 0;
	let fastSkipped = 0;
	let modified = 0;
	let onlyMain = 0;
	let onlyOther = 0;
	let addedInOther = 0;
	let deletedInOther = 0;
	let twiceChanged = 0;
	let conflicting = 0;
	let twiceChangedSame = 0;
	let reviewed = 0;

	for (const node of session.nodes) {
		for (const kind of ALL_FILTER_KINDS) {
			if (matchesComparisonFilter(node, kind, session.mode)) {
				counts[kind] += 1;
			}
		}
		if (node.status === 'IDENTICAL') {
			identical += 1;
		} else if (node.status === 'MODIFIED' || node.status === 'CONFLICT') {
			modified += 1;
		} else if (node.status === 'ONLY_MAIN') {
			onlyMain += 1;
		} else if (node.status === 'ONLY_OTHER') {
			onlyOther += 1;
		} else if (node.status === 'ADDED_IN_OTHER') {
			addedInOther += 1;
		} else if (node.status === 'DELETED_IN_OTHER') {
			deletedInOther += 1;
		}
		if (node.fastSkipped) {
			fastSkipped += 1;
		}
		if (node.twiceChanged) {
			twiceChanged += 1;
		}
		if (node.conflicting) {
			conflicting += 1;
		}
		if (node.twiceChangedSame) {
			twiceChangedSame += 1;
		}
		if (node.reviewed) {
			reviewed += 1;
		}
	}

	session.filterCounts = counts;
	session.stats = {
		total: session.nodes.length,
		identical,
		fastSkipped,
		modified,
		onlyMain,
		onlyOther,
		addedInOther,
		deletedInOther,
		twiceChanged,
		conflicting,
		twiceChangedSame,
		reviewed,
		durationMs: durationMsOverride ?? session.stats.durationMs,
	};
}

/**
 * Применяет авто-правила объединения для сценария «Обновление конфигурации ERP/КА (3-Way)».
 */
export function applyErpUpgradePreset(session: CompareSession): void {
	const allowDelete = Boolean(session.options.allowDeleteMainObjects);
	for (const node of session.nodes) {
		if (node.mergeRule === 'CUSTOM_MERGE') {
			continue;
		}
		if (node.status === 'IDENTICAL') {
			node.mergeRule = 'SKIP';
			continue;
		}
		if (node.status === 'ADDED_IN_OTHER') {
			node.mergeRule = 'TAKE_OTHER';
			continue;
		}
		if (node.status === 'DELETED_IN_OTHER') {
			node.mergeRule = allowDelete ? 'TAKE_OTHER' : 'TAKE_MAIN';
			continue;
		}
		if (node.status === 'ONLY_MAIN' || (node.mainChanged && !node.otherChanged)) {
			node.mergeRule = 'TAKE_MAIN';
			continue;
		}
		if (!node.mainChanged && node.otherChanged) {
			node.mergeRule = 'TAKE_OTHER';
			continue;
		}
		if (node.twiceChangedSame) {
			node.mergeRule = 'TAKE_MAIN';
			continue;
		}
		if (node.conflicting) {
			node.mergeRule = node.supportState === 'locked' ? 'TAKE_OTHER' : 'UNDECIDED';
			continue;
		}
		// 2-way fallback
		if (node.status === 'ONLY_OTHER') {
			node.mergeRule = 'TAKE_OTHER';
		} else {
			node.mergeRule = node.supportState === 'locked' ? 'TAKE_OTHER' : 'UNDECIDED';
		}
	}
	recomputeSessionMetrics(session);
}

/**
 * Создаёт сессию сравнения из готовых источников (`ResolvedCompareSource`, `IndexedSourceSnapshot` или пути к EDT `src/`).
 */
export async function createCompareSession(input: CreateCompareSessionInput): Promise<CompareSession> {
	const startedAt = Date.now();
	const mode: CompareMode = input.ancestor ? 'threeWay' : input.options?.mode ?? 'twoWay';
	const matchingStrategy: MatchingStrategy = input.options?.matchingStrategy ?? 'UUID_THEN_NAME';
	const options: CompareOptions = {
		mode,
		matchingStrategy,
		allowDeleteMainObjects: input.options?.allowDeleteMainObjects ?? false,
		compareBslWithStructure: input.options?.compareBslWithStructure ?? true,
		readOnly: input.options?.readOnly ?? false,
		useWorkers: input.options?.useWorkers ?? true,
		preset: input.options?.preset ?? (mode === 'threeWay' ? 'erpUpgrade3Way' : 'default'),
		signal: input.options?.signal,
		onProgress: input.options?.onProgress,
	};

	const toSnapshot = async (
		src: ResolvedCompareSource | IndexedSourceSnapshot | string,
		fallbackLabel: string
	): Promise<IndexedSourceSnapshot> => {
		if (isIndexedSnapshot(src)) {
			return src;
		}
		const srcDir = isResolvedSource(src) ? src.srcDir : path.resolve(src);
		const label = isResolvedSource(src) ? src.label : fallbackLabel;
		return indexCompareSource(srcDir, {
			label,
			useWorkers: options.useWorkers,
			signal: options.signal,
			onProgress: options.onProgress,
		});
	};

	const [mainSnapshot, otherSnapshot, ancestorSnapshot] = await Promise.all([
		toSnapshot(input.main, 'Главный'),
		toSnapshot(input.other, 'Второй'),
		input.ancestor ? toSnapshot(input.ancestor, 'Общий предок') : Promise.resolve(undefined),
	]);

	options.onProgress?.({
		phase: 'matching',
		message: 'Сопоставление объектов конфигурации…',
	});

	const manualCorrespondences: ManualCorrespondenceEntry[] = [];
	const brokenCorrespondenceNodeIds = new Set<string>();

	const nodes = matchSourceObjects({
		mode,
		matchingStrategy,
		mainSnapshot,
		otherSnapshot,
		ancestorSnapshot,
		manualCorrespondences,
		brokenIds: brokenCorrespondenceNodeIds,
		allowDeleteMainObjects: Boolean(options.allowDeleteMainObjects),
	});

	const nodeById = new Map<string, CompareNodeDto>();
	for (const n of nodes) {
		nodeById.set(n.id, n);
	}

	const subsystemMap = new Map<string, { readonly id: string; readonly name: string; readonly title: string }>();
	for (const s of [...mainSnapshot.subsystems, ...otherSnapshot.subsystems]) {
		if (!subsystemMap.has(s.name)) {
			subsystemMap.set(s.name, { id: s.name, name: s.name, title: s.title });
		}
	}

	const session: CompareSession = {
		id: crypto.randomUUID(),
		createdAt: Date.now(),
		mode,
		matchingStrategy,
		options,
		mainSource: toSourceSummary(input.main, mainSnapshot),
		otherSource: toSourceSummary(input.other, otherSnapshot),
		...(ancestorSnapshot && input.ancestor ? { ancestorSource: toSourceSummary(input.ancestor, ancestorSnapshot) } : {}),
		nodes,
		nodeById,
		manualCorrespondences,
		brokenCorrespondenceNodeIds,
		subsystems: [...subsystemMap.values()].sort((a, b) => a.title.localeCompare(b.title, 'ru')),
		stats: {
			total: 0,
			identical: 0,
			fastSkipped: 0,
			modified: 0,
			onlyMain: 0,
			onlyOther: 0,
			addedInOther: 0,
			deletedInOther: 0,
			twiceChanged: 0,
			conflicting: 0,
			twiceChangedSame: 0,
			reviewed: 0,
			durationMs: 0,
		},
		filterCounts: {} as Record<ComparisonFilterKind, number>,
		mainSnapshot,
		otherSnapshot,
		...(ancestorSnapshot ? { ancestorSnapshot } : {}),
	};

	if (options.preset === 'erpUpgrade3Way') {
		applyErpUpgradePreset(session);
	} else {
		recomputeSessionMetrics(session, Date.now() - startedAt);
	}
	session.stats = {
		...session.stats,
		durationMs: Date.now() - startedAt,
	};

	return session;
}

/**
 * Удобная обёртка: нормализует все 5 типов `CompareSourceSpec` и создаёт сессию сравнения.
 */
export async function createCompareSessionFromSpecs(
	specs: {
		readonly main: CompareSourceSpec;
		readonly other: CompareSourceSpec;
		readonly ancestor?: CompareSourceSpec;
	},
	options?: Partial<CompareOptions>,
	resolverOptions?: ResolveSourceOptions
): Promise<{ readonly session: CompareSession; disposeSources(): Promise<void> }> {
	const resolved = await resolveAllCompareSources(specs, {
		...resolverOptions,
		signal: options?.signal ?? resolverOptions?.signal,
		onProgress: options?.onProgress ?? resolverOptions?.onProgress,
	});
	try {
		const session = await createCompareSession({
			main: resolved.main,
			other: resolved.other,
			ancestor: resolved.ancestor,
			options,
		});
		return {
			session,
			disposeSources: resolved.disposeAll,
		};
	} catch (err) {
		await resolved.disposeAll();
		throw err;
	}
}

function rebuildSessionNodes(session: CompareSession): void {
	const previousNodes = session.nodeById;
	const nodes = matchSourceObjects({
		mode: session.mode,
		matchingStrategy: session.matchingStrategy,
		mainSnapshot: session.mainSnapshot,
		otherSnapshot: session.otherSnapshot,
		ancestorSnapshot: session.ancestorSnapshot,
		manualCorrespondences: session.manualCorrespondences,
		brokenIds: session.brokenCorrespondenceNodeIds,
		allowDeleteMainObjects: Boolean(session.options.allowDeleteMainObjects),
		previousNodes,
	});
	session.nodes = nodes;
	const nextMap = new Map<string, CompareNodeDto>();
	for (const n of nodes) {
		nextMap.set(n.id, n);
	}
	session.nodeById = nextMap;
	if (session.options.preset === 'erpUpgrade3Way') {
		applyErpUpgradePreset(session);
	} else {
		recomputeSessionMetrics(session);
	}
}

/**
 * Задаёт ручное соответствие между объектами Main, Other (и опционально Ancestor).
 */
export function setCorrespondence(
	session: CompareSession,
	mainId: string,
	otherId: string,
	ancestorId?: string
): CompareNodeDto {
	if (!session.mainSnapshot.byId.has(mainId)) {
		throw new Error(`Объект главного источника не найден: ${mainId}`);
	}
	if (!session.otherSnapshot.byId.has(otherId)) {
		throw new Error(`Объект второго источника не найден: ${otherId}`);
	}

	// Удаляем конфликтующие старые ручные пары и снимаем блокировку авторазрыва
	for (let i = session.manualCorrespondences.length - 1; i >= 0; i -= 1) {
		const item = session.manualCorrespondences[i];
		if (item.mainId === mainId || item.otherId === otherId) {
			session.manualCorrespondences.splice(i, 1);
		}
	}
	session.brokenCorrespondenceNodeIds.delete(mainId);
	session.brokenCorrespondenceNodeIds.delete(otherId);
	session.manualCorrespondences.push({
		mainId,
		otherId,
		...(ancestorId ? { ancestorId } : {}),
	});

	rebuildSessionNodes(session);
	const createdId = mainId === otherId ? mainId : `${mainId}::${otherId}`;
	const node = session.nodeById.get(createdId);
	if (!node) {
		throw new Error(`Не удалось создать сопоставление для ${mainId} и ${otherId}`);
	}
	return node;
}

/**
 * Разрывает автоматическое или ручное соответствие узла, разделяя стороны в `ONLY_MAIN` / `ONLY_OTHER`.
 */
export function breakCorrespondence(session: CompareSession, nodeId: string): void {
	const node = session.nodeById.get(nodeId);
	if (!node) {
		throw new Error(`Узел сравнения не найден: ${nodeId}`);
	}
	const mainObjId = node.dirRelPathMain ? `${node.mdType}.${node.name}` : undefined;
	const otherObjId = node.dirRelPathOther ? `${node.mdType}.${node.otherName ?? node.name}` : undefined;

	for (let i = session.manualCorrespondences.length - 1; i >= 0; i -= 1) {
		const mc = session.manualCorrespondences[i];
		if (mc.mainId === mainObjId || mc.otherId === otherObjId) {
			session.manualCorrespondences.splice(i, 1);
		}
	}
	if (mainObjId) {
		session.brokenCorrespondenceNodeIds.add(mainObjId);
	}
	if (otherObjId) {
		session.brokenCorrespondenceNodeIds.add(otherObjId);
	}
	rebuildSessionNodes(session);
}

/**
 * Изменяет правило объединения для узла (включая ручной текст `CUSTOM_MERGE`).
 */
export function setNodeMergeRule(
	session: CompareSession,
	nodeId: string,
	rule: MergeRule,
	customMergedText?: string,
	fileRelPath?: string
): CompareNodeDto {
	const node = session.nodeById.get(nodeId);
	if (!node) {
		throw new Error(`Узел сравнения не найден: ${nodeId}`);
	}
	node.mergeRule = rule;
	if (customMergedText !== undefined) {
		if (fileRelPath) {
			node.customMergedFiles = {
				...(node.customMergedFiles ?? {}),
				[fileRelPath]: customMergedText,
			};
		} else {
			node.customMergedText = customMergedText;
		}
	}
	return node;
}

/**
 * Переключает флаг «Проверено» (`reviewed`) для трекера ревью и пересчитывает статистику.
 */
export function setNodeReviewed(session: CompareSession, nodeId: string, reviewed: boolean): CompareNodeDto {
	const node = session.nodeById.get(nodeId);
	if (!node) {
		throw new Error(`Узел сравнения не найден: ${nodeId}`);
	}
	node.reviewed = reviewed;
	recomputeSessionMetrics(session);
	return node;
}

/**
 * Фильтрует узлы сессии по фильтру ERP/КА, подсистеме, состоянию поддержки и строке поиска.
 */
export function filterCompareNodes(
	session: CompareSession,
	opts: {
		readonly filter?: ComparisonFilterKind;
		readonly search?: string;
		readonly subsystemId?: string;
		readonly supportState?: SupportState;
	} = {}
): CompareNodeDto[] {
	const filter = opts.filter ?? 'ALL';
	const search = opts.search?.trim().toLowerCase() ?? '';
	const subsystemId = opts.subsystemId?.trim() ?? '';
	const supportState = opts.supportState;

	return session.nodes.filter((node) => {
		if (!matchesComparisonFilter(node, filter, session.mode)) {
			return false;
		}
		if (subsystemId && !node.subsystemIds.includes(subsystemId)) {
			return false;
		}
		if (supportState && node.supportState !== supportState) {
			return false;
		}
		if (search) {
			const hay = `${node.mdType}.${node.name} ${node.label} ${node.otherName ?? ''}`.toLowerCase();
			if (!hay.includes(search)) {
				return false;
			}
		}
		return true;
	});
}

async function readOptionalUtf8(filePath?: string): Promise<string | undefined> {
	if (!filePath) {
		return undefined;
	}
	try {
		return await fs.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function findSnapshotEntryForNode(
	snap: IndexedSourceSnapshot | undefined,
	mdType: string,
	name: string | undefined,
	mdoRelPath: string | undefined
): IndexedObjectEntry | undefined {
	if (!snap) {
		return undefined;
	}
	if (name) {
		const byId = snap.byId.get(`${mdType}.${name}`);
		if (byId) {
			return byId;
		}
	}
	if (mdoRelPath) {
		return snap.objects.find((o) => o.mdoRelPath === mdoRelPath);
	}
	return undefined;
}

/**
 * Лениво загружает детальный diff объекта (свойства `.mdo`, дочерние коллекции,
 * `Rights.rights`, `Predefined.xml` / `<predefined>`, структурный BSL-diff всех модулей объекта).
 */
export async function expandNodeDeep(session: CompareSession, nodeId: string): Promise<CompareDeepDetail> {
	const node = session.nodeById.get(nodeId);
	if (!node) {
		throw new Error(`Узел сравнения не найден: ${nodeId}`);
	}
	if (node.deepDetail) {
		return node.deepDetail;
	}

	const mainEntry = findSnapshotEntryForNode(session.mainSnapshot, node.mdType, node.name, node.mdoRelPathMain);
	const otherEntry = findSnapshotEntryForNode(
		session.otherSnapshot,
		node.mdType,
		node.otherName ?? node.name,
		node.mdoRelPathOther
	);
	const ancEntry = findSnapshotEntryForNode(
		session.ancestorSnapshot,
		node.mdType,
		node.ancestorName ?? node.name,
		node.mdoRelPathAncestor
	);

	const mainMdoPath = node.mdoRelPathMain ? path.join(session.mainSnapshot.srcDir, node.mdoRelPathMain) : undefined;
	const otherMdoPath = node.mdoRelPathOther ? path.join(session.otherSnapshot.srcDir, node.mdoRelPathOther) : undefined;
	const ancMdoPath =
		node.mdoRelPathAncestor && session.ancestorSnapshot
			? path.join(session.ancestorSnapshot.srcDir, node.mdoRelPathAncestor)
			: undefined;

	const [mainMdoXml, otherMdoXml, ancMdoXml] = await Promise.all([
		readOptionalUtf8(mainMdoPath),
		readOptionalUtf8(otherMdoPath),
		readOptionalUtf8(ancMdoPath),
	]);

	const mdoDiff = diffMdoXml({
		mdType: node.mdType,
		mainXml: mainMdoXml,
		otherXml: otherMdoXml,
		ancestorXml: session.mode === 'threeWay' ? ancMdoXml ?? '' : undefined,
		matchingStrategy: session.matchingStrategy,
	});

	// Права роли (Rights.rights)
	const findFileRel = (entry: IndexedObjectEntry | undefined, suffixLower: string): IndexedObjectFile | undefined =>
		entry?.files.find((f) => f.relPath.toLowerCase() === suffixLower || f.relPath.toLowerCase().endsWith(`/${suffixLower}`));

	const mRightsFile = findFileRel(mainEntry, 'rights.rights') ?? findFileRel(mainEntry, 'rights.xml');
	const oRightsFile = findFileRel(otherEntry, 'rights.rights') ?? findFileRel(otherEntry, 'rights.xml');
	const aRightsFile = findFileRel(ancEntry, 'rights.rights') ?? findFileRel(ancEntry, 'rights.xml');

	let rightsDiff: RightsTabularDiff | undefined;
	if (mRightsFile || oRightsFile || aRightsFile || node.mdType === 'Role') {
		const [mR, oR, aR] = await Promise.all([
			mRightsFile && node.dirRelPathMain
				? readOptionalUtf8(path.join(session.mainSnapshot.srcDir, node.dirRelPathMain, mRightsFile.relPath))
				: Promise.resolve(undefined),
			oRightsFile && node.dirRelPathOther
				? readOptionalUtf8(path.join(session.otherSnapshot.srcDir, node.dirRelPathOther, oRightsFile.relPath))
				: Promise.resolve(undefined),
			aRightsFile && node.dirRelPathAncestor && session.ancestorSnapshot
				? readOptionalUtf8(path.join(session.ancestorSnapshot.srcDir, node.dirRelPathAncestor, aRightsFile.relPath))
				: Promise.resolve(undefined),
		]);
		if (mR !== undefined || oR !== undefined || aR !== undefined) {
			rightsDiff = diffRightsFiles({
				mainXml: mR,
				otherXml: oR,
				ancestorXml: session.mode === 'threeWay' ? aR ?? '' : undefined,
			});
		}
	}

	// Предопределённые элементы (Predefined.xml или EDT <predefined> внутри .mdo)
	const mPredFile = findFileRel(mainEntry, 'predefined.xml');
	const oPredFile = findFileRel(otherEntry, 'predefined.xml');
	const aPredFile = findFileRel(ancEntry, 'predefined.xml');

	let predefinedDiff: PredefinedTabularDiff | undefined;
	if (mPredFile || oPredFile || aPredFile) {
		const [mP, oP, aP] = await Promise.all([
			mPredFile && node.dirRelPathMain
				? readOptionalUtf8(path.join(session.mainSnapshot.srcDir, node.dirRelPathMain, mPredFile.relPath))
				: Promise.resolve(undefined),
			oPredFile && node.dirRelPathOther
				? readOptionalUtf8(path.join(session.otherSnapshot.srcDir, node.dirRelPathOther, oPredFile.relPath))
				: Promise.resolve(undefined),
			aPredFile && node.dirRelPathAncestor && session.ancestorSnapshot
				? readOptionalUtf8(path.join(session.ancestorSnapshot.srcDir, node.dirRelPathAncestor, aPredFile.relPath))
				: Promise.resolve(undefined),
		]);
		predefinedDiff = diffPredefinedData({
			mainXml: mP,
			otherXml: oP,
			ancestorXml: session.mode === 'threeWay' ? aP ?? '' : undefined,
			matchingStrategy: session.matchingStrategy,
		});
	} else if (
		PREDEFINED_OWNER_TYPES.has(node.mdType) ||
		mainMdoXml?.includes('<predefined') ||
		otherMdoXml?.includes('<predefined') ||
		ancMdoXml?.includes('<predefined')
	) {
		const pd = diffPredefinedData({
			mainXml: mainMdoXml,
			otherXml: otherMdoXml,
			ancestorXml: session.mode === 'threeWay' ? ancMdoXml ?? '' : undefined,
			matchingStrategy: session.matchingStrategy,
		});
		if (pd.rows.length > 0) {
			predefinedDiff = pd;
		}
	}

	// Сбор всех файлов внутри объекта (BSL + прочие)
	const mapFilesByLower = (entry?: IndexedObjectEntry): Map<string, IndexedObjectFile> => {
		const map = new Map<string, IndexedObjectFile>();
		for (const f of entry?.files ?? []) {
			map.set(f.relPath.toLowerCase(), f);
		}
		return map;
	};
	const mFileMap = mapFilesByLower(mainEntry);
	const oFileMap = mapFilesByLower(otherEntry);
	const aFileMap = mapFilesByLower(ancEntry);
	const allLowerKeys = [...new Set([...mFileMap.keys(), ...oFileMap.keys(), ...aFileMap.keys()])].sort((a, b) =>
		a.localeCompare(b)
	);

	const bslFiles: BslFileCompareResult[] = [];
	const otherFilesDiff: OtherFileDiffEntry[] = [];
	let bslOrderChanged = false;

	const mdoBaseLower = node.mdoRelPathMain ? path.basename(node.mdoRelPathMain).toLowerCase() : `${node.name}.mdo`.toLowerCase();
	const oMdoBaseLower = node.mdoRelPathOther
		? path.basename(node.mdoRelPathOther).toLowerCase()
		: `${node.otherName ?? node.name}.mdo`.toLowerCase();

	for (const key of allLowerKeys) {
		const mf = mFileMap.get(key);
		const of = oFileMap.get(key);
		const af = aFileMap.get(key);
		const relPath = mf?.relPath ?? of?.relPath ?? af?.relPath ?? key;

		if (key.endsWith('.bsl')) {
			const [mTxt, oTxt, aTxt] = await Promise.all([
				mf && node.dirRelPathMain
					? readOptionalUtf8(path.join(session.mainSnapshot.srcDir, node.dirRelPathMain, mf.relPath))
					: Promise.resolve(undefined),
				of && node.dirRelPathOther
					? readOptionalUtf8(path.join(session.otherSnapshot.srcDir, node.dirRelPathOther, of.relPath))
					: Promise.resolve(undefined),
				af && node.dirRelPathAncestor && session.ancestorSnapshot
					? readOptionalUtf8(path.join(session.ancestorSnapshot.srcDir, node.dirRelPathAncestor, af.relPath))
					: Promise.resolve(undefined),
			]);
			const bslRes = compareBslModules({
				mainText: mTxt ?? '',
				otherText: oTxt ?? '',
				ancestorText: session.mode === 'threeWay' ? aTxt ?? '' : undefined,
				compareWithStructure: session.options.compareBslWithStructure !== false,
			});
			if (bslRes.orderChanged) {
				bslOrderChanged = true;
			}
			const mainDiffersAnc = session.mode === 'threeWay' && (mTxt ?? '') !== (aTxt ?? '');
			const otherDiffersAnc = session.mode === 'threeWay' && (oTxt ?? '') !== (aTxt ?? '');
			const twiceChanged = session.mode === 'threeWay' && mainDiffersAnc && otherDiffersAnc;
			const conflicting = session.mode === 'threeWay' ? bslRes.hasConflicts : !bslRes.identical;
			let fStatus: CompareNodeStatus = 'IDENTICAL';
			if (!bslRes.identical) {
				if (session.mode === 'twoWay') {
					fStatus = mf && of ? 'MODIFIED' : mf ? 'ONLY_MAIN' : 'ONLY_OTHER';
				} else if (!af && !mf && of) {
					fStatus = 'ADDED_IN_OTHER';
				} else if (af && mf && !of) {
					fStatus = 'DELETED_IN_OTHER';
				} else if (bslRes.hasConflicts) {
					fStatus = 'CONFLICT';
				} else {
					fStatus = 'MODIFIED';
				}
			}
			bslFiles.push({
				relPath,
				status: fStatus,
				twiceChanged,
				conflicting,
				compare: bslRes,
			});
			continue;
		}

		// Исключаем корневой .mdo, Rights.rights и Predefined.xml, уже разобранные структурно
		if (
			key === mdoBaseLower ||
			key === oMdoBaseLower ||
			key === 'rights.rights' ||
			key.endsWith('/rights.rights') ||
			key === 'predefined.xml' ||
			key.endsWith('/predefined.xml')
		) {
			continue;
		}

		const mHash = mf?.sha1;
		const oHash = of?.sha1;
		const aHash = af?.sha1;
		const identical =
			session.mode === 'twoWay' ? mHash === oHash : mHash === oHash && mHash === aHash;
		if (identical) {
			continue;
		}
		const mCh = session.mode === 'threeWay' && mHash !== aHash;
		const oCh = session.mode === 'threeWay' && oHash !== aHash;
		const tc = mCh && oCh;
		const conf = tc && mHash !== oHash;
		let fStatus: CompareNodeStatus = 'MODIFIED';
		if (session.mode === 'twoWay') {
			fStatus = mf && of ? 'MODIFIED' : mf ? 'ONLY_MAIN' : 'ONLY_OTHER';
		} else if (!af && !mf && of) {
			fStatus = 'ADDED_IN_OTHER';
		} else if (af && mf && !of) {
			fStatus = 'DELETED_IN_OTHER';
		} else if (conf) {
			fStatus = 'CONFLICT';
		}
		otherFilesDiff.push({
			relPath,
			...(mHash ? { mainHash: mHash } : {}),
			...(oHash ? { otherHash: oHash } : {}),
			...(aHash ? { ancestorHash: aHash } : {}),
			status: fStatus,
			twiceChanged: tc,
			conflicting: conf,
		});
	}

	const deepDetail: CompareDeepDetail = {
		nodeId,
		loadedAt: Date.now(),
		properties: mdoDiff.properties,
		childCollections: mdoDiff.childCollections,
		...(rightsDiff ? { rightsDiff } : {}),
		...(predefinedDiff ? { predefinedDiff } : {}),
		bslFiles,
		otherFilesDiff,
	};

	node.deepDetail = deepDetail;
	node.hasBslDiff = bslFiles.some((b) => !b.compare.identical);
	node.hasMetadataDiff =
		mdoDiff.hasChanges ||
		Boolean(rightsDiff?.hasChanges) ||
		Boolean(predefinedDiff?.hasChanges) ||
		otherFilesDiff.length > 0;
	node.orderChanged = mdoDiff.orderChanged || bslOrderChanged;

	recomputeSessionMetrics(session);
	return deepDetail;
}
