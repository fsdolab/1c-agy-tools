/**
 * Структурный дифф `.mdo`-метаданных 1C:EDT, табличный дифф `Rights.rights`
 * и предопределённых элементов (`Predefined.xml` / EDT `<predefined>`).
 *
 * Чистый Node-модуль на базе `fast-xml-parser` без зависимости от `vscode` и `edtMdoParser.ts`.
 *
 * @module mdoDiffEngine
 */

import { XMLParser } from 'fast-xml-parser';
import type {
	CompareMode,
	CompareNodeStatus,
	MatchingStrategy,
	MdoChildCollectionDiff,
	MdoChildItemDiff,
	MdoPropertyDiffEntry,
	MergeRule,
	PredefinedTabularDiff,
	PredefinedTabularDiffRow,
	RightsTabularDiff,
	RightsTabularDiffRow,
} from './compareTypes';

const MDO_CHILD_COLLECTION_SPECS: ReadonlyArray<{ readonly key: string; readonly label: string }> = [
	{ key: 'attributes', label: 'Реквизиты' },
	{ key: 'tabularSections', label: 'Табличные части' },
	{ key: 'dimensions', label: 'Измерения' },
	{ key: 'resources', label: 'Ресурсы' },
	{ key: 'enumValues', label: 'Значения перечисления' },
	{ key: 'forms', label: 'Формы' },
	{ key: 'templates', label: 'Макеты' },
	{ key: 'commands', label: 'Команды' },
	{ key: 'standardAttributes', label: 'Стандартные реквизиты' },
	{ key: 'accountingFlags', label: 'Признаки учёта' },
	{ key: 'extDimensionAccountingFlags', label: 'Признаки учёта субконто' },
	{ key: 'recalculations', label: 'Перерасчёты' },
	{ key: 'addressingAttributes', label: 'Реквизиты адресации' },
	{ key: 'columns', label: 'Графы' },
	{ key: 'operations', label: 'Операции' },
	{ key: 'urlTemplates', label: 'Шаблоны URL' },
	{ key: 'channels', label: 'Каналы' },
	{ key: 'tables', label: 'Таблицы' },
	{ key: 'cubes', label: 'Кубы' },
	{ key: 'functions', label: 'Функции' },
];

const MDO_ARRAY_TAGS = new Set([
	...MDO_CHILD_COLLECTION_SPECS.map((c) => c.key),
	'synonym',
	'toolTip',
	'listPresentation',
	'extendedListPresentation',
	'objectPresentation',
	'extendedObjectPresentation',
	'types',
	'content',
	'registerRecords',
	'inputByString',
	'items',
	'childItems',
	'object',
	'right',
	'restrictionByCondition',
	'field',
	'restrictionTemplate',
	'Item',
	'v8:Type',
	'v8:TypeSet',
	'Flag',
	'ExtDimensionType',
	'CalculationType',
]);

const MDO_IGNORED_PROPS = new Set(['producedTypes', 'predefined']);

function createXmlParser(): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: false,
		processEntities: true,
		isArray: (tagName) => MDO_ARRAY_TAGS.has(tagName),
	});
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArray<T>(value: unknown): T[] {
	if (Array.isArray(value)) {
		return value as T[];
	}
	if (value === undefined || value === null) {
		return [];
	}
	return [value as T];
}

function findRootElement(parsed: Record<string, unknown>): Record<string, unknown> {
	for (const [key, value] of Object.entries(parsed)) {
		if (key.startsWith('?') || key.startsWith('#')) {
			continue;
		}
		if (isRecord(value)) {
			return value;
		}
	}
	return {};
}

function findRootByLocalName(parsed: Record<string, unknown>, expectedLocal: string): Record<string, unknown> | undefined {
	for (const [key, value] of Object.entries(parsed)) {
		if (key.startsWith('?') || key.startsWith('#')) {
			continue;
		}
		const local = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
		if (local === expectedLocal && isRecord(value)) {
			return value;
		}
	}
	return undefined;
}

function rawText(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (isRecord(value) && '#text' in value) {
		return rawText(value['#text']);
	}
	return '';
}

function formatXmlValueCompact(value: unknown): string | undefined {
	if (value === undefined || value === null) {
		return undefined;
	}
	if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (Array.isArray(value)) {
		const parts = value.map((item) => formatXmlValueCompact(item)).filter((x): x is string => x !== undefined && x !== '');
		return parts.join(', ');
	}
	if (isRecord(value)) {
		// Локализованный текст (<key>ru</key><value>...</value>)
		if ('key' in value && 'value' in value) {
			return `${rawText(value.key)}=${rawText(value.value)}`;
		}
		// Тип (<types>...</types>)
		if ('types' in value) {
			return formatXmlValueCompact(value.types);
		}
		// Обычный узел с #text и/или атрибутами
		const entries = Object.entries(value)
			.filter(([k]) => !k.startsWith('@_xmlns') && k !== '@_xsi:type')
			.map(([k, v]) => {
				if (k === '#text') {
					return rawText(v);
				}
				const sub = formatXmlValueCompact(v);
				return sub !== undefined ? `${k}:${sub}` : '';
			})
			.filter(Boolean);
		if (entries.length === 0) {
			const xsi = value['@_xsi:type'];
			return typeof xsi === 'string' ? xsi : '';
		}
		return entries.join('; ');
	}
	return undefined;
}

function defaultRuleForThreeWay(
	changed: boolean,
	twiceChanged: boolean,
	conflicting: boolean,
	mainChanged: boolean,
	otherChanged: boolean
): MergeRule {
	if (!changed) {
		return 'SKIP';
	}
	if (twiceChanged) {
		return conflicting ? 'UNDECIDED' : 'TAKE_MAIN';
	}
	if (otherChanged && !mainChanged) {
		return 'TAKE_OTHER';
	}
	return 'TAKE_MAIN';
}

function computeThreeWayFlags(
	mode: CompareMode,
	mainVal: string | undefined,
	otherVal: string | undefined,
	ancestorVal: string | undefined
): {
	readonly changed: boolean;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly mainChanged: boolean;
	readonly otherChanged: boolean;
	readonly mergeRule: MergeRule;
} {
	if (mode === 'twoWay') {
		const changed = mainVal !== otherVal;
		return {
			changed,
			twiceChanged: false,
			conflicting: false,
			mainChanged: changed,
			otherChanged: changed,
			mergeRule: changed ? 'UNDECIDED' : 'SKIP',
		};
	}

	const mainChanged = mainVal !== ancestorVal;
	const otherChanged = otherVal !== ancestorVal;
	const twiceChanged = mainChanged && otherChanged;
	const conflicting = twiceChanged && mainVal !== otherVal;
	const changed = mainVal !== otherVal || mainChanged || otherChanged;
	return {
		changed,
		twiceChanged,
		conflicting,
		mainChanged,
		otherChanged,
		mergeRule: defaultRuleForThreeWay(changed, twiceChanged, conflicting, mainChanged, otherChanged),
	};
}

function extractScalarProperties(node: Record<string, unknown>, collectionKeys: ReadonlySet<string>): Map<string, string> {
	const map = new Map<string, string>();
	for (const [key, val] of Object.entries(node)) {
		if (key.startsWith('#') || key.startsWith('@_') || collectionKeys.has(key) || MDO_IGNORED_PROPS.has(key)) {
			continue;
		}
		const formatted = formatXmlValueCompact(val);
		if (formatted !== undefined) {
			map.set(key, formatted);
		}
	}
	return map;
}

function diffPropertyMaps(
	mode: CompareMode,
	mainProps: ReadonlyMap<string, string>,
	otherProps: ReadonlyMap<string, string>,
	ancestorProps: ReadonlyMap<string, string>
): MdoPropertyDiffEntry[] {
	const keys = new Set<string>([...mainProps.keys(), ...otherProps.keys(), ...ancestorProps.keys()]);
	const sorted = [...keys].sort((a, b) => a.localeCompare(b));
	const entries: MdoPropertyDiffEntry[] = [];

	for (const key of sorted) {
		const mainValue = mainProps.get(key);
		const otherValue = otherProps.get(key);
		const ancestorValue = mode === 'threeWay' ? ancestorProps.get(key) : undefined;
		const flags = computeThreeWayFlags(mode, mainValue, otherValue, ancestorValue);
		if (!flags.changed) {
			continue;
		}
		entries.push({
			key,
			label: key,
			...(mainValue !== undefined ? { mainValue } : {}),
			...(otherValue !== undefined ? { otherValue } : {}),
			...(ancestorValue !== undefined ? { ancestorValue } : {}),
			changed: flags.changed,
			twiceChanged: flags.twiceChanged,
			conflicting: flags.conflicting,
			mergeRule: flags.mergeRule,
		});
	}
	return entries;
}

interface NormalizedChildItem {
	readonly uuid: string;
	readonly name: string;
	readonly raw: Record<string, unknown>;
}

function normalizeChildList(rawItems: unknown): NormalizedChildItem[] {
	const out: NormalizedChildItem[] = [];
	for (const item of asArray<unknown>(rawItems)) {
		if (!isRecord(item)) {
			continue;
		}
		const uuid = typeof item['@_uuid'] === 'string' ? item['@_uuid'].trim() : '';
		const name = rawText(item.name).trim();
		if (!name && !uuid) {
			continue;
		}
		out.push({ uuid, name: name || uuid, raw: item });
	}
	return out;
}

interface MatchedChildTuple<T> {
	readonly id: string;
	readonly name: string;
	readonly main?: T;
	readonly other?: T;
	readonly ancestor?: T;
}

function matchNormalizedItems<T extends { readonly uuid: string; readonly name: string }>(
	mainList: readonly T[],
	otherList: readonly T[],
	ancestorList: readonly T[],
	strategy: MatchingStrategy
): { readonly tuples: MatchedChildTuple<T>[]; readonly orderChanged: boolean } {
	const usedOther = new Set<number>();
	const usedAncestor = new Set<number>();

	const findMatchIdx = (list: readonly T[], used: Set<number>, item: T): number => {
		const itemUuid = item.uuid.toLowerCase();
		const itemName = item.name.toLowerCase();

		if (strategy === 'UUID' || strategy === 'UUID_THEN_NAME') {
			if (itemUuid) {
				const idx = list.findIndex((c, i) => !used.has(i) && c.uuid.toLowerCase() === itemUuid);
				if (idx >= 0) {
					return idx;
				}
			}
			if (strategy === 'UUID') {
				return -1;
			}
		}

		if (itemName) {
			const idx = list.findIndex((c, i) => !used.has(i) && c.name.toLowerCase() === itemName);
			if (idx >= 0) {
				return idx;
			}
		}
		return -1;
	};

	const tuples: MatchedChildTuple<T>[] = [];
	const mainMatchedOtherIndices: number[] = [];

	for (const m of mainList) {
		const oIdx = findMatchIdx(otherList, usedOther, m);
		if (oIdx >= 0) {
			usedOther.add(oIdx);
			mainMatchedOtherIndices.push(oIdx);
		}
		const aIdx = findMatchIdx(ancestorList, usedAncestor, m);
		if (aIdx >= 0) {
			usedAncestor.add(aIdx);
		}
		const other = oIdx >= 0 ? otherList[oIdx] : undefined;
		const ancestor = aIdx >= 0 ? ancestorList[aIdx] : undefined;
		tuples.push({
			id: m.name || m.uuid,
			name: m.name,
			main: m,
			other,
			ancestor,
		});
	}

	for (let oIdx = 0; oIdx < otherList.length; oIdx += 1) {
		if (usedOther.has(oIdx)) {
			continue;
		}
		const o = otherList[oIdx];
		const aIdx = findMatchIdx(ancestorList, usedAncestor, o);
		if (aIdx >= 0) {
			usedAncestor.add(aIdx);
		}
		tuples.push({
			id: o.name || o.uuid,
			name: o.name,
			other: o,
			ancestor: aIdx >= 0 ? ancestorList[aIdx] : undefined,
		});
	}

	for (let aIdx = 0; aIdx < ancestorList.length; aIdx += 1) {
		if (usedAncestor.has(aIdx)) {
			continue;
		}
		const a = ancestorList[aIdx];
		tuples.push({
			id: a.name || a.uuid,
			name: a.name,
			ancestor: a,
		});
	}

	let orderChanged = false;
	for (let i = 1; i < mainMatchedOtherIndices.length; i += 1) {
		if (mainMatchedOtherIndices[i] < mainMatchedOtherIndices[i - 1]) {
			orderChanged = true;
			break;
		}
	}

	return { tuples, orderChanged };
}

function classifyPresenceStatus(
	mode: CompareMode,
	hasMain: boolean,
	hasOther: boolean,
	hasAncestor: boolean,
	hasInnerDiff: boolean
): {
	readonly status: CompareNodeStatus;
	readonly twiceChanged: boolean;
	readonly conflicting: boolean;
	readonly mergeRule: MergeRule;
} {
	if (mode === 'twoWay') {
		if (hasMain && hasOther) {
			return {
				status: hasInnerDiff ? 'MODIFIED' : 'IDENTICAL',
				twiceChanged: false,
				conflicting: false,
				mergeRule: hasInnerDiff ? 'UNDECIDED' : 'SKIP',
			};
		}
		if (hasMain && !hasOther) {
			return {
				status: 'ONLY_MAIN',
				twiceChanged: false,
				conflicting: false,
				mergeRule: 'TAKE_MAIN',
			};
		}
		return {
			status: 'ONLY_OTHER',
			twiceChanged: false,
			conflicting: false,
			mergeRule: 'TAKE_OTHER',
		};
	}

	// 3-way
	if (hasMain && hasOther && hasAncestor) {
		if (!hasInnerDiff) {
			return { status: 'IDENTICAL', twiceChanged: false, conflicting: false, mergeRule: 'SKIP' };
		}
		return { status: 'MODIFIED', twiceChanged: false, conflicting: false, mergeRule: 'UNDECIDED' };
	}
	if (!hasAncestor && hasMain && hasOther) {
		return {
			status: hasInnerDiff ? 'CONFLICT' : 'MODIFIED',
			twiceChanged: true,
			conflicting: hasInnerDiff,
			mergeRule: hasInnerDiff ? 'UNDECIDED' : 'TAKE_MAIN',
		};
	}
	if (!hasAncestor && !hasMain && hasOther) {
		return {
			status: 'ADDED_IN_OTHER',
			twiceChanged: false,
			conflicting: false,
			mergeRule: 'TAKE_OTHER',
		};
	}
	if (!hasAncestor && hasMain && !hasOther) {
		return {
			status: 'ONLY_MAIN',
			twiceChanged: false,
			conflicting: false,
			mergeRule: 'TAKE_MAIN',
		};
	}
	if (hasAncestor && hasMain && !hasOther) {
		return {
			status: 'DELETED_IN_OTHER',
			twiceChanged: false,
			conflicting: false,
			mergeRule: 'TAKE_MAIN',
		};
	}
	if (hasAncestor && !hasMain && hasOther) {
		return {
			status: 'ONLY_OTHER',
			twiceChanged: false,
			conflicting: false,
			mergeRule: 'TAKE_OTHER',
		};
	}
	return { status: 'IDENTICAL', twiceChanged: false, conflicting: false, mergeRule: 'SKIP' };
}

/**
 * Разбирает и сравнивает `.mdo`-файлы 1C:EDT (свойства и дочерние коллекции с учётом `MatchingStrategy`).
 */
export function diffMdoXml(opts: {
	readonly mdType: string;
	readonly mainXml?: string;
	readonly otherXml?: string;
	readonly ancestorXml?: string;
	readonly matchingStrategy: MatchingStrategy;
}): {
	readonly properties: readonly MdoPropertyDiffEntry[];
	readonly childCollections: readonly MdoChildCollectionDiff[];
	readonly hasChanges: boolean;
	readonly orderChanged: boolean;
} {
	const mode: CompareMode = opts.ancestorXml !== undefined ? 'threeWay' : 'twoWay';
	const parser = createXmlParser();
	const parseRoot = (xml?: string): Record<string, unknown> => {
		if (!xml || !xml.trim()) {
			return {};
		}
		const parsed = parser.parse(xml.replace(/^\uFEFF/, '')) as Record<string, unknown>;
		return findRootElement(parsed);
	};

	const mainRoot = parseRoot(opts.mainXml);
	const otherRoot = parseRoot(opts.otherXml);
	const ancestorRoot = opts.ancestorXml !== undefined ? parseRoot(opts.ancestorXml) : {};

	const collectionKeySet = new Set(MDO_CHILD_COLLECTION_SPECS.map((c) => c.key));

	const mainProps = extractScalarProperties(mainRoot, collectionKeySet);
	const otherProps = extractScalarProperties(otherRoot, collectionKeySet);
	const ancestorProps = mode === 'threeWay' ? extractScalarProperties(ancestorRoot, collectionKeySet) : new Map<string, string>();
	const properties = diffPropertyMaps(mode, mainProps, otherProps, ancestorProps);

	const childCollections: MdoChildCollectionDiff[] = [];
	let anyOrderChanged = false;
	const emptyCollectionSet = new Set<string>();

	for (const spec of MDO_CHILD_COLLECTION_SPECS) {
		const mainItems = normalizeChildList(mainRoot[spec.key]);
		const otherItems = normalizeChildList(otherRoot[spec.key]);
		const ancestorItems = mode === 'threeWay' ? normalizeChildList(ancestorRoot[spec.key]) : [];

		if (mainItems.length === 0 && otherItems.length === 0 && ancestorItems.length === 0) {
			continue;
		}

		const { tuples, orderChanged } = matchNormalizedItems(mainItems, otherItems, ancestorItems, opts.matchingStrategy);
		if (orderChanged) {
			anyOrderChanged = true;
		}

		const itemDiffs: MdoChildItemDiff[] = [];
		for (const t of tuples) {
			const mProps = t.main ? extractScalarProperties(t.main.raw, emptyCollectionSet) : new Map<string, string>();
			const oProps = t.other ? extractScalarProperties(t.other.raw, emptyCollectionSet) : new Map<string, string>();
			const aProps =
				mode === 'threeWay' && t.ancestor
					? extractScalarProperties(t.ancestor.raw, emptyCollectionSet)
					: new Map<string, string>();
			const itemPropDiffs = diffPropertyMaps(mode, mProps, oProps, aProps);

			const hasInnerDiff = itemPropDiffs.length > 0;
			const presence = classifyPresenceStatus(
				mode,
				Boolean(t.main),
				Boolean(t.other),
				Boolean(t.ancestor),
				hasInnerDiff
			);

			let twiceChanged = presence.twiceChanged || itemPropDiffs.some((p) => p.twiceChanged);
			let conflicting = presence.conflicting || itemPropDiffs.some((p) => p.conflicting);
			let status = presence.status;
			let mergeRule = presence.mergeRule;

			if (mode === 'threeWay' && t.main && t.other && t.ancestor) {
				const anyMain = itemPropDiffs.some((p) => p.mainValue !== p.ancestorValue);
				const anyOther = itemPropDiffs.some((p) => p.otherValue !== p.ancestorValue);
				if (anyMain && anyOther) {
					twiceChanged = true;
					conflicting = itemPropDiffs.some((p) => p.conflicting);
					status = conflicting ? 'CONFLICT' : 'MODIFIED';
					mergeRule = conflicting ? 'UNDECIDED' : 'TAKE_MAIN';
				} else if (anyOther && !anyMain) {
					status = 'MODIFIED';
					mergeRule = 'TAKE_OTHER';
				} else if (anyMain && !anyOther) {
					status = 'MODIFIED';
					mergeRule = 'TAKE_MAIN';
				}
			}

			if (status === 'IDENTICAL' && !orderChanged) {
				continue;
			}

			itemDiffs.push({
				id: t.id,
				name: t.name,
				...(t.main?.uuid ? { uuidMain: t.main.uuid } : {}),
				...(t.other?.uuid ? { uuidOther: t.other.uuid } : {}),
				...(t.ancestor?.uuid ? { uuidAncestor: t.ancestor.uuid } : {}),
				status,
				twiceChanged,
				conflicting,
				orderChanged: false,
				properties: itemPropDiffs,
				mergeRule,
			});
		}

		if (itemDiffs.length > 0 || orderChanged) {
			childCollections.push({
				collectionKey: spec.key,
				label: spec.label,
				orderChanged,
				items: itemDiffs,
			});
		}
	}

	const hasChanges = properties.length > 0 || childCollections.length > 0;
	return {
		properties,
		childCollections,
		hasChanges,
		orderChanged: anyOrderChanged,
	};
}

interface ParsedRightsFlat {
	readonly setForNewObjects: string;
	readonly setForAttributesByDefault: string;
	readonly independentRightsOfChildObjects: string;
	readonly rightsByKey: Map<string, { readonly objectName: string; readonly rightName: string; readonly value: boolean; readonly rls: string }>;
	readonly templates: Map<string, string>;
}

function parseRightsForCompare(xml?: string): ParsedRightsFlat {
	const rightsByKey = new Map<
		string,
		{ readonly objectName: string; readonly rightName: string; readonly value: boolean; readonly rls: string }
	>();
	const templates = new Map<string, string>();
	if (!xml || !xml.trim()) {
		return {
			setForNewObjects: 'false',
			setForAttributesByDefault: 'false',
			independentRightsOfChildObjects: 'false',
			rightsByKey,
			templates,
		};
	}

	const parser = createXmlParser();
	const parsed = parser.parse(xml.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const root =
		findRootByLocalName(parsed, 'Rights') ??
		(isRecord(parsed.Rights) ? parsed.Rights : findRootElement(parsed));

	const boolStr = (v: unknown): string => (rawText(v).trim().toLowerCase() === 'true' ? 'true' : 'false');

	for (const obj of asArray<unknown>(root.object)) {
		if (!isRecord(obj)) {
			continue;
		}
		const objectName = rawText(obj.name).trim();
		if (!objectName) {
			continue;
		}
		for (const right of asArray<unknown>(obj.right)) {
			if (!isRecord(right)) {
				continue;
			}
			const rightName = rawText(right.name).trim();
			if (!rightName) {
				continue;
			}
			const value = rawText(right.value).trim().toLowerCase() === 'true';
			const rlsParts: string[] = [];
			for (const rls of asArray<unknown>(right.restrictionByCondition)) {
				if (!isRecord(rls)) {
					continue;
				}
				const cond = rawText(rls.condition).trim();
				const fields = asArray<unknown>(rls.field)
					.map((f) => rawText(f).trim())
					.filter(Boolean)
					.join(',');
				rlsParts.push(fields ? `[${fields}] ${cond}` : cond);
			}
			const key = `${objectName}::${rightName}`;
			rightsByKey.set(key, {
				objectName,
				rightName,
				value,
				rls: rlsParts.join(' | '),
			});
		}
	}

	for (const tpl of asArray<unknown>(root.restrictionTemplate)) {
		if (!isRecord(tpl)) {
			continue;
		}
		const name = rawText(tpl.name).trim();
		const condition = rawText(tpl.condition).trim();
		if (name) {
			templates.set(name, condition);
		}
	}

	return {
		setForNewObjects: boolStr(root.setForNewObjects),
		setForAttributesByDefault: boolStr(root.setForAttributesByDefault),
		independentRightsOfChildObjects: boolStr(root.independentRightsOfChildObjects),
		rightsByKey,
		templates,
	};
}

/**
 * Строит табличный 2-way / 3-way diff для файла прав роли `Rights.rights`.
 */
export function diffRightsFiles(opts: {
	readonly mainXml?: string;
	readonly otherXml?: string;
	readonly ancestorXml?: string;
}): RightsTabularDiff {
	const mode: CompareMode = opts.ancestorXml !== undefined ? 'threeWay' : 'twoWay';
	const main = parseRightsForCompare(opts.mainXml);
	const other = parseRightsForCompare(opts.otherXml);
	const ancestor = opts.ancestorXml !== undefined ? parseRightsForCompare(opts.ancestorXml) : undefined;

	const flagKeys: Array<{ readonly key: keyof Pick<ParsedRightsFlat, 'setForNewObjects' | 'setForAttributesByDefault' | 'independentRightsOfChildObjects'>; readonly label: string }> = [
		{ key: 'setForNewObjects', label: 'Устанавливать права для новых объектов' },
		{ key: 'setForAttributesByDefault', label: 'Устанавливать права для реквизитов по умолчанию' },
		{ key: 'independentRightsOfChildObjects', label: 'Независимые права подчинённых объектов' },
	];

	const flags: MdoPropertyDiffEntry[] = [];
	for (const fk of flagKeys) {
		const mVal = opts.mainXml !== undefined ? main[fk.key] : undefined;
		const oVal = opts.otherXml !== undefined ? other[fk.key] : undefined;
		const aVal = ancestor ? ancestor[fk.key] : undefined;
		const f = computeThreeWayFlags(mode, mVal, oVal, aVal);
		if (f.changed) {
			flags.push({
				key: fk.key,
				label: fk.label,
				...(mVal !== undefined ? { mainValue: mVal } : {}),
				...(oVal !== undefined ? { otherValue: oVal } : {}),
				...(aVal !== undefined ? { ancestorValue: aVal } : {}),
				changed: f.changed,
				twiceChanged: f.twiceChanged,
				conflicting: f.conflicting,
				mergeRule: f.mergeRule,
			});
		}
	}

	const allKeys = new Set<string>([
		...main.rightsByKey.keys(),
		...other.rightsByKey.keys(),
		...(ancestor ? ancestor.rightsByKey.keys() : []),
	]);

	const rows: RightsTabularDiffRow[] = [];
	for (const key of [...allKeys].sort((a, b) => a.localeCompare(b))) {
		const m = main.rightsByKey.get(key);
		const o = other.rightsByKey.get(key);
		const a = ancestor?.rightsByKey.get(key);
		const sig = (entry?: { value: boolean; rls: string }): string | undefined =>
			entry ? `${entry.value ? '1' : '0'}|${entry.rls}` : undefined;

		const f = computeThreeWayFlags(mode, sig(m), sig(o), sig(a));
		if (!f.changed) {
			continue;
		}
		const sample = m ?? o ?? a;
		if (!sample) {
			continue;
		}

		let status: CompareNodeStatus = 'MODIFIED';
		if (mode === 'twoWay') {
			status = m && o ? 'MODIFIED' : m ? 'ONLY_MAIN' : 'ONLY_OTHER';
		} else if (!a && !m && o) {
			status = 'ADDED_IN_OTHER';
		} else if (a && m && !o) {
			status = 'DELETED_IN_OTHER';
		} else if (f.conflicting) {
			status = 'CONFLICT';
		} else if (!m && o) {
			status = 'ONLY_OTHER';
		} else if (m && !o) {
			status = 'ONLY_MAIN';
		}

		rows.push({
			id: key,
			objectName: sample.objectName,
			rightName: sample.rightName,
			...(m !== undefined ? { mainValue: m.value, mainRls: m.rls } : {}),
			...(o !== undefined ? { otherValue: o.value, otherRls: o.rls } : {}),
			...(a !== undefined ? { ancestorValue: a.value, ancestorRls: a.rls } : {}),
			status,
			twiceChanged: f.twiceChanged,
			conflicting: f.conflicting,
			mergeRule: f.mergeRule,
		});
	}

	const templates = diffPropertyMaps(mode, main.templates, other.templates, ancestor?.templates ?? new Map());

	return {
		flags,
		rows,
		templates,
		hasChanges: flags.length > 0 || rows.length > 0 || templates.length > 0,
	};
}

interface FlatPredefinedEntry {
	readonly uuid: string;
	readonly name: string;
	readonly path: string;
	readonly description: string;
	readonly code: string;
	readonly isFolder?: boolean;
	readonly extra: string;
}

function flattenPredefinedItems(xml?: string): FlatPredefinedEntry[] {
	if (!xml || !xml.trim()) {
		return [];
	}
	const parser = createXmlParser();
	const parsed = parser.parse(xml.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const out: FlatPredefinedEntry[] = [];

	// 1. Формат Конфигуратора Predefined.xml (<PredefinedData><Item id="...">...</Item></PredefinedData>)
	const predefinedDataRoot = findRootByLocalName(parsed, 'PredefinedData');
	if (predefinedDataRoot) {
		const visitXmlItem = (item: Record<string, unknown>, prefix: string): void => {
			const uuid = typeof item['@_id'] === 'string' ? item['@_id'].trim() : '';
			const name = rawText(item.Name).trim();
			if (!name && !uuid) {
				return;
			}
			const curPath = prefix ? `${prefix}/${name || uuid}` : name || uuid;
			const description = rawText(item.Description).trim();
			const code = rawText(item.Code).trim();
			const isFolder = 'IsFolder' in item ? rawText(item.IsFolder).trim().toLowerCase() === 'true' : undefined;
			const accountType = rawText(item.AccountType).trim();
			const offBalance = rawText(item.OffBalance).trim();
			const extra = [accountType, offBalance ? `OffBalance=${offBalance}` : ''].filter(Boolean).join(', ');
			out.push({ uuid, name: name || uuid, path: curPath, description, code, isFolder, extra });

			const childContainer = isRecord(item.ChildItems) ? item.ChildItems : undefined;
			if (childContainer) {
				for (const ch of asArray<unknown>(childContainer.Item)) {
					if (isRecord(ch)) {
						visitXmlItem(ch, curPath);
					}
				}
			}
		};

		for (const item of asArray<unknown>(predefinedDataRoot.Item)) {
			if (isRecord(item)) {
				visitXmlItem(item, '');
			}
		}
		return out;
	}

	// 2. Формат EDT .mdo (<mdclass:*><predefined><items id="...">...</items></predefined></mdclass:*>)
	const root = findRootElement(parsed);
	const predefinedBlock = isRecord(root.predefined) ? root.predefined : undefined;
	if (!predefinedBlock) {
		return out;
	}

	const visitEdtItem = (item: Record<string, unknown>, prefix: string): void => {
		const uuid = typeof item['@_id'] === 'string' ? item['@_id'].trim() : '';
		const name = rawText(item.name).trim();
		if (!name && !uuid) {
			return;
		}
		const curPath = prefix ? `${prefix}/${name || uuid}` : name || uuid;
		const description = rawText(item.description).trim();
		const code = isRecord(item.code) ? rawText(item.code.value ?? item.code).trim() : rawText(item.code).trim();
		const isFolder = 'isFolder' in item ? rawText(item.isFolder).trim().toLowerCase() === 'true' : undefined;
		const accountType = rawText(item.accountType).trim();
		const offBalance = rawText(item.offBalance).trim();
		const extra = [accountType, offBalance ? `offBalance=${offBalance}` : ''].filter(Boolean).join(', ');
		out.push({ uuid, name: name || uuid, path: curPath, description, code, isFolder, extra });

		for (const ch of [...asArray<unknown>(item.content), ...asArray<unknown>(item.childItems)]) {
			if (isRecord(ch)) {
				visitEdtItem(ch, curPath);
			}
		}
	};

	for (const item of asArray<unknown>(predefinedBlock.items)) {
		if (isRecord(item)) {
			visitEdtItem(item, '');
		}
	}
	return out;
}

/**
 * Строит табличный 2-way / 3-way diff для предопределённых элементов (`Predefined.xml` или `<predefined>` в `.mdo`).
 */
export function diffPredefinedData(opts: {
	readonly mainXml?: string;
	readonly otherXml?: string;
	readonly ancestorXml?: string;
	readonly matchingStrategy?: MatchingStrategy;
}): PredefinedTabularDiff {
	const mode: CompareMode = opts.ancestorXml !== undefined ? 'threeWay' : 'twoWay';
	const strategy = opts.matchingStrategy ?? 'UUID_THEN_NAME';

	const mainItems = flattenPredefinedItems(opts.mainXml);
	const otherItems = flattenPredefinedItems(opts.otherXml);
	const ancestorItems = mode === 'threeWay' ? flattenPredefinedItems(opts.ancestorXml) : [];

	const { tuples } = matchNormalizedItems(mainItems, otherItems, ancestorItems, strategy);

	const rows: PredefinedTabularDiffRow[] = [];
	const sig = (entry?: FlatPredefinedEntry): string | undefined =>
		entry
			? `${entry.name}|${entry.code}|${entry.description}|${entry.isFolder ? '1' : '0'}|${entry.extra}`
			: undefined;

	for (const t of tuples) {
		const f = computeThreeWayFlags(mode, sig(t.main), sig(t.other), sig(t.ancestor));
		if (!f.changed) {
			continue;
		}
		const sample = t.main ?? t.other ?? t.ancestor;
		if (!sample) {
			continue;
		}

		let status: CompareNodeStatus = 'MODIFIED';
		if (mode === 'twoWay') {
			status = t.main && t.other ? 'MODIFIED' : t.main ? 'ONLY_MAIN' : 'ONLY_OTHER';
		} else if (!t.ancestor && !t.main && t.other) {
			status = 'ADDED_IN_OTHER';
		} else if (t.ancestor && t.main && !t.other) {
			status = 'DELETED_IN_OTHER';
		} else if (f.conflicting) {
			status = 'CONFLICT';
		} else if (!t.main && t.other) {
			status = 'ONLY_OTHER';
		} else if (t.main && !t.other) {
			status = 'ONLY_MAIN';
		}

		rows.push({
			id: sample.path,
			path: sample.path,
			name: sample.name,
			...(t.main?.uuid ? { uuidMain: t.main.uuid } : {}),
			...(t.other?.uuid ? { uuidOther: t.other.uuid } : {}),
			...(t.ancestor?.uuid ? { uuidAncestor: t.ancestor.uuid } : {}),
			...(t.main ? { descriptionMain: t.main.description, codeMain: t.main.code, extraMain: t.main.extra } : {}),
			...(t.other ? { descriptionOther: t.other.description, codeOther: t.other.code, extraOther: t.other.extra } : {}),
			...(t.ancestor
				? {
						descriptionAncestor: t.ancestor.description,
						codeAncestor: t.ancestor.code,
						extraAncestor: t.ancestor.extra,
					}
				: {}),
			...(sample.isFolder !== undefined ? { isFolder: sample.isFolder } : {}),
			status,
			twiceChanged: f.twiceChanged,
			conflicting: f.conflicting,
			mergeRule: f.mergeRule,
		});
	}

	return {
		rows,
		hasChanges: rows.length > 0,
	};
}
