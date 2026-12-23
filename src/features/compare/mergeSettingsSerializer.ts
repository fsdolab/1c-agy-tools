/**
 * Сериализация и парсинг настроек объединения 1C:EDT (`<Settings Format_version="2.0">`)
 * и импорт настроек объединения Конфигуратора (из файла или каталога).
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module mergeSettingsSerializer
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { recomputeSessionMetrics, setCorrespondence } from './compareEngine';
import type {
	CompareMode,
	CompareNodeDto,
	CompareSession,
	MatchingStrategy,
	MergeRule,
} from './compareTypes';

export const EDT_MERGE_SETTINGS_FORMAT_VERSION = '2.0';

export type SettingsOrderSide = 'main' | 'other';

export interface SerializedCorrespondenceEntry {
	readonly mainId: string;
	readonly otherId: string;
	readonly ancestorId?: string;
}

export interface SerializedPropertyMergeSetting {
	readonly key: string;
	readonly mergeRule: MergeRule;
}

export interface SerializedChildItemMergeSetting {
	readonly id: string;
	readonly mergeRule: MergeRule;
}

export interface SerializedChildCollectionSetting {
	readonly collectionKey: string;
	readonly orderSide?: SettingsOrderSide;
	readonly items: readonly SerializedChildItemMergeSetting[];
}

export interface SerializedBslSectionMergeSetting {
	readonly id: string;
	readonly mergeRule: MergeRule;
}

export interface SerializedBslFileMergeSetting {
	readonly relPath: string;
	readonly mergeRule?: MergeRule;
	readonly customMergedText?: string;
	readonly sections: readonly SerializedBslSectionMergeSetting[];
}

export interface SerializedRightsMergeSetting {
	readonly flags: readonly SerializedPropertyMergeSetting[];
	readonly rows: readonly SerializedChildItemMergeSetting[];
}

export interface SerializedPredefinedMergeSetting {
	readonly rows: readonly SerializedChildItemMergeSetting[];
}

export interface SerializedObjectMergeSetting {
	readonly id: string;
	readonly mdType?: string;
	readonly name?: string;
	readonly mergeRule: MergeRule;
	readonly orderSide?: SettingsOrderSide;
	readonly reviewed?: boolean;
	readonly customMergedText?: string;
	readonly customMergedFiles?: Readonly<Record<string, string>>;
	readonly properties?: readonly SerializedPropertyMergeSetting[];
	readonly childCollections?: readonly SerializedChildCollectionSetting[];
	readonly rights?: SerializedRightsMergeSetting;
	readonly predefined?: SerializedPredefinedMergeSetting;
	readonly bslFiles?: readonly SerializedBslFileMergeSetting[];
}

export interface SerializedMergeSettings {
	readonly format: 'edt-v2' | 'configurator';
	readonly formatVersion: string;
	readonly mode?: CompareMode;
	readonly matchingStrategy?: MatchingStrategy;
	readonly allowDeleteMainObjects?: boolean;
	readonly compareBslWithStructure?: boolean;
	readonly correspondences: readonly SerializedCorrespondenceEntry[];
	readonly objects: readonly SerializedObjectMergeSetting[];
}

export interface ApplyMergeSettingsResult {
	readonly correspondencesApplied: number;
	readonly objectsMatched: number;
	readonly unmatchedObjectIds: readonly string[];
}

const VALID_MERGE_RULES = new Set<MergeRule>([
	'TAKE_MAIN',
	'TAKE_OTHER',
	'MERGE',
	'MERGE_PREFER_MAIN',
	'MERGE_PREFER_OTHER',
	'CUSTOM_MERGE',
	'SKIP',
	'UNDECIDED',
]);

const RUSSIAN_MD_TYPE_TO_EDT: Readonly<Record<string, string>> = {
	конфигурация: 'Configuration',
	подсистема: 'Subsystem',
	общиймодуль: 'CommonModule',
	параметрсеанса: 'SessionParameter',
	роль: 'Role',
	общийреквизит: 'CommonAttribute',
	планобмена: 'ExchangePlan',
	критерийотбора: 'FilterCriterion',
	подписканасобытие: 'EventSubscription',
	регламентноезадание: 'ScheduledJob',
	бот: 'Bot',
	функциональнаяопция: 'FunctionalOption',
	параметрфункциональнойопции: 'FunctionalOptionsParameter',
	определяемыйтип: 'DefinedType',
	хранилищенастроек: 'SettingsStorage',
	общаякоманда: 'CommonCommand',
	группакоманд: 'CommandGroup',
	общаяформа: 'CommonForm',
	общиймакет: 'CommonTemplate',
	общаякартинка: 'CommonPicture',
	пакетxdto: 'XDTOPackage',
	webсервис: 'WebService',
	httpсервис: 'HTTPService',
	интерфейс: 'Interface',
	wsссылка: 'WSReference',
	websocketклиент: 'WebSocketClient',
	сервисинтеграции: 'IntegrationService',
	элементстиля: 'StyleItem',
	стиль: 'Style',
	язык: 'Language',
	цветпалитры: 'PaletteColor',
	очередь: 'Queue',
	константа: 'Constant',
	справочник: 'Catalog',
	документ: 'Document',
	нумератордокументов: 'DocumentNumerator',
	последовательность: 'Sequence',
	журналдокументов: 'DocumentJournal',
	перечисление: 'Enum',
	отчет: 'Report',
	отчёт: 'Report',
	обработка: 'DataProcessor',
	планвидовхарактеристик: 'ChartOfCharacteristicTypes',
	плансчетов: 'ChartOfAccounts',
	планвидоврасчета: 'ChartOfCalculationTypes',
	планвидоврасчёта: 'ChartOfCalculationTypes',
	регистрсведений: 'InformationRegister',
	регистрнакопления: 'AccumulationRegister',
	регистрбухгалтерии: 'AccountingRegister',
	регистррасчета: 'CalculationRegister',
	регистррасчёта: 'CalculationRegister',
	бизнеспроцесс: 'BusinessProcess',
	задача: 'Task',
	внешнийисточникданных: 'ExternalDataSource',
	внешняяобработка: 'ExternalDataProcessor',
	внешнийотчет: 'ExternalReport',
	внешнийотчёт: 'ExternalReport',
};

const appliedDeepSettingsBySession = new WeakMap<CompareSession, Map<string, SerializedObjectMergeSetting>>();

function createSettingsXmlParser(): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: false,
		processEntities: true,
		cdataPropName: '#cdata',
		isArray: (tagName) =>
			new Set([
				'Correspondence',
				'correspondence',
				'Object',
				'object',
				'MetadataObject',
				'Rule',
				'MergeObject',
				'Item',
				'item',
				'Property',
				'property',
				'Collection',
				'collection',
				'Flag',
				'flag',
				'Row',
				'row',
				'BslFile',
				'bslFile',
				'Section',
				'section',
				'CustomFile',
				'customFile',
			]).has(tagName),
	});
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

function readText(v: unknown): string {
	if (typeof v === 'string') {
		return v;
	}
	if (typeof v === 'number' || typeof v === 'boolean') {
		return String(v);
	}
	if (Array.isArray(v)) {
		return v.map((item) => readText(item)).join('');
	}
	if (isRecord(v)) {
		const parts: string[] = [];
		if ('#cdata' in v && v['#cdata'] !== undefined) {
			parts.push(readText(v['#cdata']));
		}
		if ('#text' in v && v['#text'] !== undefined) {
			parts.push(readText(v['#text']));
		}
		if (parts.length > 0) {
			return parts.join('');
		}
	}
	return '';
}

function escapeXmlAttr(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/"/g, '&quot;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function wrapCdata(text: string): string {
	return `<![CDATA[${text.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

function normalizeMergeRule(raw: unknown, fallback: MergeRule = 'UNDECIDED'): MergeRule {
	if (typeof raw !== 'string') {
		return fallback;
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return fallback;
	}
	const upper = trimmed.toUpperCase() as MergeRule;
	if (VALID_MERGE_RULES.has(upper)) {
		return upper;
	}
	const compact = trimmed.toLowerCase().replace(/[\s_-]+/g, '');
	switch (compact) {
		case 'getfromfile':
		case 'takefromfile':
		case 'fromfile':
		case 'takeother':
		case 'replace':
		case 'usenew':
		case 'взятьизфайла':
		case 'взятьизвторого':
		case 'заменить':
			return 'TAKE_OTHER';
		case 'takefrommain':
		case 'takemain':
		case 'keepmain':
		case 'frommain':
		case 'взятьизосновной':
		case 'взятьизглавного':
		case 'незаменять':
			return 'TAKE_MAIN';
		case 'donotchange':
		case 'skip':
		case 'leaveasis':
		case 'неизменять':
		case 'пропустить':
			return 'SKIP';
		case 'merge':
		case 'объединить':
			return 'MERGE';
		case 'mergeprefermain':
		case 'mergewithprioritymain':
		case 'объединитьсприоритетомосновной':
		case 'объединитьсприоритетомглавного':
			return 'MERGE_PREFER_MAIN';
		case 'mergepreferfile':
		case 'mergepreferother':
		case 'mergewithpriorityfile':
		case 'объединитьсприоритетомфайла':
		case 'объединитьсприоритетомвторого':
			return 'MERGE_PREFER_OTHER';
		case 'custommerge':
		case 'custom':
		case 'ручноеобъединение':
			return 'CUSTOM_MERGE';
		case 'undecided':
		case 'нерешено':
			return 'UNDECIDED';
		default:
			return fallback;
	}
}

function normalizeOrderSide(raw: unknown): SettingsOrderSide | undefined {
	if (typeof raw !== 'string') {
		return undefined;
	}
	const c = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
	if (c === 'main' || c === 'takefrommain' || c === 'donotchange' || c === 'основная' || c === 'главный') {
		return 'main';
	}
	if (c === 'other' || c === 'getfromfile' || c === 'takefromfile' || c === 'файл' || c === 'второй') {
		return 'other';
	}
	return undefined;
}

function normalizeMdType(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		return '';
	}
	const mapped = RUSSIAN_MD_TYPE_TO_EDT[trimmed.toLowerCase()];
	return mapped ?? trimmed;
}

function normalizeObjectIdentifier(raw: string, explicitType?: string, explicitName?: string): {
	readonly id: string;
	readonly mdType?: string;
	readonly name?: string;
} {
	const cleanRaw = raw.trim();
	const dotIdx = cleanRaw.indexOf('.');
	if (dotIdx > 0) {
		const mdType = normalizeMdType(cleanRaw.slice(0, dotIdx));
		const name = cleanRaw.slice(dotIdx + 1).trim();
		if (mdType && name) {
			return { id: `${mdType}.${name}`, mdType, name };
		}
	}
	const mdType = explicitType ? normalizeMdType(explicitType) : undefined;
	const name = explicitName?.trim() || cleanRaw || undefined;
	if (mdType && name) {
		return { id: `${mdType}.${name}`, mdType, name };
	}
	return {
		id: cleanRaw || name || '',
		...(mdType ? { mdType } : {}),
		...(name ? { name } : {}),
	};
}

function shouldSerializeNode(node: CompareNodeDto, includeSkipped: boolean): boolean {
	if (includeSkipped) {
		return true;
	}
	if (node.status !== 'IDENTICAL') {
		return true;
	}
	if (
		node.mergeRule !== 'SKIP' ||
		node.reviewed ||
		node.manualPaired ||
		node.customMergedText !== undefined ||
		(node.customMergedFiles !== undefined && Object.keys(node.customMergedFiles).length > 0) ||
		node.deepDetail !== undefined
	) {
		return true;
	}
	return false;
}

/**
 * Сериализует правила объединения и ручные соответствия сессии в формат XML 1C:EDT `<Settings Format_version="2.0">`.
 */
export function serializeEdtMergeSettings(
	session: CompareSession,
	options: { readonly includeSkipped?: boolean } = {}
): string {
	const includeSkipped = options.includeSkipped ?? false;
	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<Settings Format_version="${EDT_MERGE_SETTINGS_FORMAT_VERSION}" mode="${escapeXmlAttr(session.mode)}" matchingStrategy="${escapeXmlAttr(session.matchingStrategy)}" allowDeleteMainObjects="${String(Boolean(session.options.allowDeleteMainObjects))}" compareBslWithStructure="${String(session.options.compareBslWithStructure !== false)}">`,
	];

	lines.push('  <Correspondences>');
	for (const c of session.manualCorrespondences) {
		const ancAttr = c.ancestorId ? ` ancestorId="${escapeXmlAttr(c.ancestorId)}"` : '';
		lines.push(
			`    <Correspondence mainId="${escapeXmlAttr(c.mainId)}" otherId="${escapeXmlAttr(c.otherId)}"${ancAttr} />`
		);
	}
	lines.push('  </Correspondences>');

	lines.push('  <MergeSettings>');
	const extraDeep = appliedDeepSettingsBySession.get(session);

	for (const node of session.nodes) {
		if (!shouldSerializeNode(node, includeSkipped)) {
			continue;
		}
		const savedDeep = extraDeep?.get(node.id);
		const orderAttr = savedDeep?.orderSide ? ` orderSide="${savedDeep.orderSide}"` : '';
		const attrs = [
			`id="${escapeXmlAttr(node.id)}"`,
			`mdType="${escapeXmlAttr(node.mdType)}"`,
			`name="${escapeXmlAttr(node.name)}"`,
			`mergeRule="${escapeXmlAttr(node.mergeRule)}"`,
			`reviewed="${String(Boolean(node.reviewed))}"`,
		].join(' ');

		const inner: string[] = [];

		if (node.customMergedText !== undefined) {
			inner.push(`      <CustomMergedText>${wrapCdata(node.customMergedText)}</CustomMergedText>`);
		}

		// Свойства .mdo
		const props = node.deepDetail?.properties.length
			? node.deepDetail.properties.map((p) => ({ key: p.key, mergeRule: p.mergeRule }))
			: savedDeep?.properties ?? [];
		if (props.length > 0) {
			inner.push('      <Properties>');
			for (const p of props) {
				inner.push(`        <Property key="${escapeXmlAttr(p.key)}" mergeRule="${escapeXmlAttr(p.mergeRule)}" />`);
			}
			inner.push('      </Properties>');
		}

		// Дочерние коллекции .mdo
		const colls = node.deepDetail?.childCollections.length
			? node.deepDetail.childCollections.map((c) => ({
					collectionKey: c.collectionKey,
					orderSide: savedDeep?.childCollections?.find((sc) => sc.collectionKey === c.collectionKey)?.orderSide,
					items: c.items.map((it) => ({ id: it.id, mergeRule: it.mergeRule })),
				}))
			: savedDeep?.childCollections ?? [];
		if (colls.length > 0) {
			inner.push('      <ChildCollections>');
			for (const c of colls) {
				const cOrder = c.orderSide ? ` orderSide="${c.orderSide}"` : '';
				inner.push(`        <Collection key="${escapeXmlAttr(c.collectionKey)}"${cOrder}>`);
				for (const item of c.items) {
					inner.push(`          <Item id="${escapeXmlAttr(item.id)}" mergeRule="${escapeXmlAttr(item.mergeRule)}" />`);
				}
				inner.push('        </Collection>');
			}
			inner.push('      </ChildCollections>');
		}

		// Права роли
		const rightsFlags = node.deepDetail?.rightsDiff?.flags.length
			? node.deepDetail.rightsDiff.flags.map((f) => ({ key: f.key, mergeRule: f.mergeRule }))
			: savedDeep?.rights?.flags ?? [];
		const rightsRows = node.deepDetail?.rightsDiff?.rows.length
			? node.deepDetail.rightsDiff.rows.map((r) => ({ id: r.id, mergeRule: r.mergeRule }))
			: savedDeep?.rights?.rows ?? [];
		if (rightsFlags.length > 0 || rightsRows.length > 0) {
			inner.push('      <Rights>');
			for (const f of rightsFlags) {
				inner.push(`        <Flag key="${escapeXmlAttr(f.key)}" mergeRule="${escapeXmlAttr(f.mergeRule)}" />`);
			}
			for (const r of rightsRows) {
				inner.push(`        <Row id="${escapeXmlAttr(r.id)}" mergeRule="${escapeXmlAttr(r.mergeRule)}" />`);
			}
			inner.push('      </Rights>');
		}

		// Предопределённые
		const predRows = node.deepDetail?.predefinedDiff?.rows.length
			? node.deepDetail.predefinedDiff.rows.map((r) => ({ id: r.id, mergeRule: r.mergeRule }))
			: savedDeep?.predefined?.rows ?? [];
		if (predRows.length > 0) {
			inner.push('      <Predefined>');
			for (const r of predRows) {
				inner.push(`        <Row id="${escapeXmlAttr(r.id)}" mergeRule="${escapeXmlAttr(r.mergeRule)}" />`);
			}
			inner.push('      </Predefined>');
		}

		// BSL-файлы и произвольные файлы customMergedFiles
		const emittedRelPaths = new Set<string>();
		const bslBlockLines: string[] = [];
		const customFilesMap = node.customMergedFiles ?? savedDeep?.customMergedFiles ?? {};

		const deepBslFiles = node.deepDetail?.bslFiles ?? [];
		for (const bsl of deepBslFiles) {
			emittedRelPaths.add(bsl.relPath);
			const customTxt = customFilesMap[bsl.relPath] ?? savedDeep?.bslFiles?.find((b) => b.relPath === bsl.relPath)?.customMergedText;
			const hasSec = bsl.compare.sections.length > 0;
			if (!hasSec && customTxt === undefined) {
				continue;
			}
			const bslRuleAttr = customTxt !== undefined ? ' mergeRule="CUSTOM_MERGE"' : '';
			bslBlockLines.push(`        <BslFile relPath="${escapeXmlAttr(bsl.relPath)}"${bslRuleAttr}>`);
			if (hasSec) {
				bslBlockLines.push('          <Sections>');
				for (const sec of bsl.compare.sections) {
					bslBlockLines.push(`            <Section id="${escapeXmlAttr(sec.id)}" mergeRule="${escapeXmlAttr(sec.mergeRule)}" />`);
				}
				bslBlockLines.push('          </Sections>');
			}
			if (customTxt !== undefined) {
				bslBlockLines.push(`          <CustomText>${wrapCdata(customTxt)}</CustomText>`);
			}
			bslBlockLines.push('        </BslFile>');
		}

		// Если deepDetail не загружен или в customMergedFiles есть прочие файлы
		for (const savedBsl of savedDeep?.bslFiles ?? []) {
			if (emittedRelPaths.has(savedBsl.relPath)) {
				continue;
			}
			emittedRelPaths.add(savedBsl.relPath);
			const customTxt = customFilesMap[savedBsl.relPath] ?? savedBsl.customMergedText;
			const bslRuleAttr = savedBsl.mergeRule ? ` mergeRule="${escapeXmlAttr(savedBsl.mergeRule)}"` : '';
			bslBlockLines.push(`        <BslFile relPath="${escapeXmlAttr(savedBsl.relPath)}"${bslRuleAttr}>`);
			if (savedBsl.sections.length > 0) {
				bslBlockLines.push('          <Sections>');
				for (const sec of savedBsl.sections) {
					bslBlockLines.push(`            <Section id="${escapeXmlAttr(sec.id)}" mergeRule="${escapeXmlAttr(sec.mergeRule)}" />`);
				}
				bslBlockLines.push('          </Sections>');
			}
			if (customTxt !== undefined) {
				bslBlockLines.push(`          <CustomText>${wrapCdata(customTxt)}</CustomText>`);
			}
			bslBlockLines.push('        </BslFile>');
		}

		const extraCustomFiles: Array<{ relPath: string; content: string }> = [];
		for (const [relPath, content] of Object.entries(customFilesMap)) {
			if (emittedRelPaths.has(relPath)) {
				continue;
			}
			if (relPath.toLowerCase().endsWith('.bsl')) {
				bslBlockLines.push(`        <BslFile relPath="${escapeXmlAttr(relPath)}" mergeRule="CUSTOM_MERGE">`);
				bslBlockLines.push(`          <CustomText>${wrapCdata(content)}</CustomText>`);
				bslBlockLines.push('        </BslFile>');
			} else {
				extraCustomFiles.push({ relPath, content });
			}
		}

		if (bslBlockLines.length > 0) {
			inner.push('      <BslFiles>', ...bslBlockLines, '      </BslFiles>');
		}
		if (extraCustomFiles.length > 0) {
			inner.push('      <CustomFiles>');
			for (const cf of extraCustomFiles) {
				inner.push(`        <CustomFile relPath="${escapeXmlAttr(cf.relPath)}">${wrapCdata(cf.content)}</CustomFile>`);
			}
			inner.push('      </CustomFiles>');
		}

		if (inner.length === 0) {
			lines.push(`    <Object ${attrs}${orderAttr} />`);
		} else {
			lines.push(`    <Object ${attrs}${orderAttr}>`, ...inner, '    </Object>');
		}
	}

	lines.push('  </MergeSettings>', '</Settings>', '');
	return lines.join('\n');
}

function findRootTagRecord(parsed: Record<string, unknown>): { readonly tagName: string; readonly root: Record<string, unknown> } | undefined {
	for (const [k, v] of Object.entries(parsed)) {
		if (k.startsWith('?') || k.startsWith('#')) {
			continue;
		}
		if (isRecord(v)) {
			return { tagName: k, root: v };
		}
	}
	return undefined;
}

function parseCorrespondencesContainer(container: unknown): SerializedCorrespondenceEntry[] {
	if (!isRecord(container)) {
		return [];
	}
	const out: SerializedCorrespondenceEntry[] = [];
	const items = [
		...asArray<unknown>(container.Correspondence),
		...asArray<unknown>(container.correspondence),
		...asArray<unknown>(container.Item),
		...asArray<unknown>(container.item),
	];
	for (const item of items) {
		if (!isRecord(item)) {
			continue;
		}
		const mainId =
			(typeof item['@_mainId'] === 'string' && item['@_mainId']) ||
			(typeof item['@_main'] === 'string' && item['@_main']) ||
			(typeof item['@_Main'] === 'string' && item['@_Main']) ||
			readText(item.mainId ?? item.Main ?? item.main);
		const otherId =
			(typeof item['@_otherId'] === 'string' && item['@_otherId']) ||
			(typeof item['@_other'] === 'string' && item['@_other']) ||
			(typeof item['@_Other'] === 'string' && item['@_Other']) ||
			readText(item.otherId ?? item.Other ?? item.other);
		const ancestorId =
			(typeof item['@_ancestorId'] === 'string' && item['@_ancestorId']) ||
			(typeof item['@_ancestor'] === 'string' && item['@_ancestor']) ||
			(typeof item['@_Ancestor'] === 'string' && item['@_Ancestor']) ||
			readText(item.ancestorId ?? item.Ancestor ?? item.ancestor);

		if (mainId.trim() && otherId.trim()) {
			const mNorm = normalizeObjectIdentifier(mainId);
			const oNorm = normalizeObjectIdentifier(otherId);
			const aNorm = ancestorId.trim() ? normalizeObjectIdentifier(ancestorId) : undefined;
			out.push({
				mainId: mNorm.id,
				otherId: oNorm.id,
				...(aNorm?.id ? { ancestorId: aNorm.id } : {}),
			});
		}
	}
	return out;
}

/**
 * Разбирает XML настроек объединения 1C:EDT формата `<Settings Format_version="2.0">`.
 */
export function parseEdtMergeSettingsXml(xml: string): SerializedMergeSettings {
	const cleaned = xml.replace(/^\uFEFF/, '');
	const parser = createSettingsXmlParser();
	const parsed = parser.parse(cleaned) as Record<string, unknown>;
	const rootInfo = findRootTagRecord(parsed);
	if (!rootInfo) {
		throw new Error('Некорректный XML настроек объединения EDT: отсутствует корневой элемент.');
	}
	const root = rootInfo.root;
	const formatVersion = String(root['@_Format_version'] ?? root['@_formatVersion'] ?? EDT_MERGE_SETTINGS_FORMAT_VERSION);

	const modeRaw = root['@_mode'];
	const mode: CompareMode | undefined = modeRaw === 'twoWay' || modeRaw === 'threeWay' ? modeRaw : undefined;
	const strategyRaw = root['@_matchingStrategy'];
	const matchingStrategy: MatchingStrategy | undefined =
		strategyRaw === 'UUID' || strategyRaw === 'NAME' || strategyRaw === 'UUID_THEN_NAME' ? strategyRaw : undefined;

	const correspondences = parseCorrespondencesContainer(root.Correspondences ?? root.correspondences);
	const mergeContainer = isRecord(root.MergeSettings ?? root.mergeSettings)
		? ((root.MergeSettings ?? root.mergeSettings) as Record<string, unknown>)
		: root;

	const rawObjects = [
		...asArray<unknown>(mergeContainer.Object),
		...asArray<unknown>(mergeContainer.object),
	];

	const objects: SerializedObjectMergeSetting[] = [];
	for (const rawObj of rawObjects) {
		if (!isRecord(rawObj)) {
			continue;
		}
		const id = String(rawObj['@_id'] ?? readText(rawObj.id) ?? '').trim();
		const mdType = rawObj['@_mdType'] ? String(rawObj['@_mdType']).trim() : undefined;
		const name = rawObj['@_name'] ? String(rawObj['@_name']).trim() : undefined;
		const norm = normalizeObjectIdentifier(id, mdType, name);
		if (!norm.id) {
			continue;
		}

		const mergeRule = normalizeMergeRule(rawObj['@_mergeRule'] ?? rawObj['@_rule'] ?? rawObj['@_mode'] ?? readText(rawObj.mergeRule), 'UNDECIDED');
		const orderSide = normalizeOrderSide(rawObj['@_orderSide'] ?? rawObj['@_orderMode']);
		const reviewedRaw = rawObj['@_reviewed'];
		const reviewed = typeof reviewedRaw === 'string' ? reviewedRaw.trim().toLowerCase() === 'true' : undefined;
		const customMergedText = 'CustomMergedText' in rawObj ? readText(rawObj.CustomMergedText) : undefined;

		const properties: SerializedPropertyMergeSetting[] = [];
		const propsNode = rawObj.Properties ?? rawObj.properties;
		if (isRecord(propsNode)) {
			for (const p of [...asArray<unknown>(propsNode.Property), ...asArray<unknown>(propsNode.property)]) {
				if (!isRecord(p)) {
					continue;
				}
				const key = String(p['@_key'] ?? readText(p.key) ?? '').trim();
				if (key) {
					properties.push({ key, mergeRule: normalizeMergeRule(p['@_mergeRule'] ?? p['@_rule']) });
				}
			}
		}

		const childCollections: SerializedChildCollectionSetting[] = [];
		const collsNode = rawObj.ChildCollections ?? rawObj.childCollections;
		if (isRecord(collsNode)) {
			for (const c of [...asArray<unknown>(collsNode.Collection), ...asArray<unknown>(collsNode.collection)]) {
				if (!isRecord(c)) {
					continue;
				}
				const collectionKey = String(c['@_key'] ?? '').trim();
				if (!collectionKey) {
					continue;
				}
				const items: SerializedChildItemMergeSetting[] = [];
				for (const it of [...asArray<unknown>(c.Item), ...asArray<unknown>(c.item)]) {
					if (!isRecord(it)) {
						continue;
					}
					const itemId = String(it['@_id'] ?? it['@_name'] ?? '').trim();
					if (itemId) {
						items.push({ id: itemId, mergeRule: normalizeMergeRule(it['@_mergeRule'] ?? it['@_rule']) });
					}
				}
				const cOrder = normalizeOrderSide(c['@_orderSide']);
				childCollections.push({
					collectionKey,
					...(cOrder ? { orderSide: cOrder } : {}),
					items,
				});
			}
		}

		let rights: SerializedRightsMergeSetting | undefined;
		const rightsNode = rawObj.Rights ?? rawObj.rights;
		if (isRecord(rightsNode)) {
			const rFlags: SerializedPropertyMergeSetting[] = [];
			const rRows: SerializedChildItemMergeSetting[] = [];
			for (const f of [...asArray<unknown>(rightsNode.Flag), ...asArray<unknown>(rightsNode.flag)]) {
				if (isRecord(f)) {
					const k = String(f['@_key'] ?? '').trim();
					if (k) {
						rFlags.push({ key: k, mergeRule: normalizeMergeRule(f['@_mergeRule']) });
					}
				}
			}
			for (const r of [...asArray<unknown>(rightsNode.Row), ...asArray<unknown>(rightsNode.row)]) {
				if (isRecord(r)) {
					const rid = String(r['@_id'] ?? '').trim();
					if (rid) {
						rRows.push({ id: rid, mergeRule: normalizeMergeRule(r['@_mergeRule']) });
					}
				}
			}
			if (rFlags.length > 0 || rRows.length > 0) {
				rights = { flags: rFlags, rows: rRows };
			}
		}

		let predefined: SerializedPredefinedMergeSetting | undefined;
		const predNode = rawObj.Predefined ?? rawObj.predefined;
		if (isRecord(predNode)) {
			const pRows: SerializedChildItemMergeSetting[] = [];
			for (const r of [...asArray<unknown>(predNode.Row), ...asArray<unknown>(predNode.row)]) {
				if (isRecord(r)) {
					const rid = String(r['@_id'] ?? '').trim();
					if (rid) {
						pRows.push({ id: rid, mergeRule: normalizeMergeRule(r['@_mergeRule']) });
					}
				}
			}
			if (pRows.length > 0) {
				predefined = { rows: pRows };
			}
		}

		const bslFiles: SerializedBslFileMergeSetting[] = [];
		const customMergedFiles: Record<string, string> = {};
		const bslNode = rawObj.BslFiles ?? rawObj.bslFiles;
		if (isRecord(bslNode)) {
			for (const bf of [...asArray<unknown>(bslNode.BslFile), ...asArray<unknown>(bslNode.bslFile)]) {
				if (!isRecord(bf)) {
					continue;
				}
				const relPath = String(bf['@_relPath'] ?? '').trim();
				if (!relPath) {
					continue;
				}
				const bRule = bf['@_mergeRule'] ? normalizeMergeRule(bf['@_mergeRule']) : undefined;
				const bCustomText = 'CustomText' in bf ? readText(bf.CustomText) : undefined;
				if (bCustomText !== undefined) {
					customMergedFiles[relPath] = bCustomText;
				}
				const sections: SerializedBslSectionMergeSetting[] = [];
				const secNode = bf.Sections ?? bf.sections;
				if (isRecord(secNode)) {
					for (const s of [...asArray<unknown>(secNode.Section), ...asArray<unknown>(secNode.section)]) {
						if (isRecord(s)) {
							const sid = String(s['@_id'] ?? '').trim();
							if (sid) {
								sections.push({ id: sid, mergeRule: normalizeMergeRule(s['@_mergeRule']) });
							}
						}
					}
				}
				bslFiles.push({
					relPath,
					...(bRule ? { mergeRule: bRule } : {}),
					...(bCustomText !== undefined ? { customMergedText: bCustomText } : {}),
					sections,
				});
			}
		}

		const cfNode = rawObj.CustomFiles ?? rawObj.customFiles;
		if (isRecord(cfNode)) {
			for (const cf of [...asArray<unknown>(cfNode.CustomFile), ...asArray<unknown>(cfNode.customFile)]) {
				if (isRecord(cf)) {
					const relPath = String(cf['@_relPath'] ?? '').trim();
					if (relPath) {
						customMergedFiles[relPath] = readText(cf);
					}
				}
			}
		}

		objects.push({
			id: norm.id,
			...(norm.mdType ? { mdType: norm.mdType } : {}),
			...(norm.name ? { name: norm.name } : {}),
			mergeRule,
			...(orderSide ? { orderSide } : {}),
			...(reviewed !== undefined ? { reviewed } : {}),
			...(customMergedText !== undefined ? { customMergedText } : {}),
			...(Object.keys(customMergedFiles).length > 0 ? { customMergedFiles } : {}),
			...(properties.length > 0 ? { properties } : {}),
			...(childCollections.length > 0 ? { childCollections } : {}),
			...(rights ? { rights } : {}),
			...(predefined ? { predefined } : {}),
			...(bslFiles.length > 0 ? { bslFiles } : {}),
		});
	}

	return {
		format: 'edt-v2',
		formatVersion,
		...(mode ? { mode } : {}),
		...(matchingStrategy ? { matchingStrategy } : {}),
		...(root['@_allowDeleteMainObjects'] !== undefined
			? { allowDeleteMainObjects: String(root['@_allowDeleteMainObjects']).toLowerCase() === 'true' }
			: {}),
		...(root['@_compareBslWithStructure'] !== undefined
			? { compareBslWithStructure: String(root['@_compareBslWithStructure']).toLowerCase() === 'true' }
			: {}),
		correspondences,
		objects,
	};
}

/**
 * Разбирает XML настроек объединения Конфигуратора 1С (включая `GetFromFile`, `Merge`, `DoNotChange`, `TakeFromMain`, `TakeFromFile`).
 */
export function parseConfiguratorMergeSettingsXml(xml: string): SerializedMergeSettings {
	const cleaned = xml.replace(/^\uFEFF/, '');
	const parser = createSettingsXmlParser();
	const parsed = parser.parse(cleaned) as Record<string, unknown>;
	const rootInfo = findRootTagRecord(parsed);
	if (!rootInfo) {
		throw new Error('Некорректный XML настроек объединения Конфигуратора: отсутствует корневой элемент.');
	}

	const root = rootInfo.root;
	const correspondences = parseCorrespondencesContainer(root.Correspondences ?? root.correspondences);
	const objects: SerializedObjectMergeSetting[] = [];
	const seenById = new Map<string, number>();

	const pushSetting = (setting: SerializedObjectMergeSetting): void => {
		const idx = seenById.get(setting.id);
		if (idx !== undefined) {
			objects[idx] = setting;
		} else {
			seenById.set(setting.id, objects.length);
			objects.push(setting);
		}
	};

	const visitObjectEntries = (container: Record<string, unknown>): void => {
		const candidates = [
			...asArray<unknown>(container.Object),
			...asArray<unknown>(container.object),
			...asArray<unknown>(container.MetadataObject),
			...asArray<unknown>(container.MergeObject),
			...asArray<unknown>(container.Rule),
			...asArray<unknown>(container.Item),
			...asArray<unknown>(container.item),
		];
		for (const item of candidates) {
			if (!isRecord(item)) {
				continue;
			}
			const rawName = String(
				item['@_fullName'] ??
					item['@_id'] ??
					item['@_object'] ??
					item['@_name'] ??
					readText(item.FullName ?? item.Object ?? item.MetadataObject ?? item.Name ?? item.name ?? item.id)
			).trim();
			const rawType = String(item['@_type'] ?? item['@_mdType'] ?? readText(item.Type ?? item.MdType)).trim();
			const norm = normalizeObjectIdentifier(rawName, rawType || undefined);

			const rawRule =
				item['@_mode'] ??
				item['@_rule'] ??
				item['@_mergeRule'] ??
				item['@_action'] ??
				readText(item.Mode ?? item.MergeMode ?? item.Rule ?? item.Action ?? item.mode ?? item.rule);

			if (norm.id && rawRule !== undefined && String(rawRule).trim() !== '') {
				const mergeRule = normalizeMergeRule(rawRule, 'UNDECIDED');
				const orderSide = normalizeOrderSide(
					item['@_orderMode'] ?? item['@_orderSide'] ?? readText(item.OrderMode ?? item.OrderSide)
				);

				const props: SerializedPropertyMergeSetting[] = [];
				const propsContainer = item.Properties ?? item.properties;
				if (isRecord(propsContainer)) {
					for (const p of [...asArray<unknown>(propsContainer.Property), ...asArray<unknown>(propsContainer.Item)]) {
						if (!isRecord(p)) {
							continue;
						}
						const pKey = String(p['@_key'] ?? p['@_name'] ?? readText(p.Name ?? p.Key)).trim();
						const pRule = p['@_mode'] ?? p['@_rule'] ?? p['@_mergeRule'] ?? readText(p.Mode ?? p.Rule);
						if (pKey && pRule) {
							props.push({ key: pKey, mergeRule: normalizeMergeRule(pRule) });
						}
					}
				}

				const childCollections: SerializedChildCollectionSetting[] = [];
				const childTags: Array<{ readonly tag: string; readonly key: string }> = [
					{ tag: 'Attributes', key: 'attributes' },
					{ tag: 'TabularSections', key: 'tabularSections' },
					{ tag: 'Forms', key: 'forms' },
					{ tag: 'Templates', key: 'templates' },
					{ tag: 'Commands', key: 'commands' },
					{ tag: 'Dimensions', key: 'dimensions' },
					{ tag: 'Resources', key: 'resources' },
					{ tag: 'EnumValues', key: 'enumValues' },
				];
				for (const ct of childTags) {
					const colNode = item[ct.tag] ?? item[ct.key];
					if (!isRecord(colNode)) {
						continue;
					}
					const items: SerializedChildItemMergeSetting[] = [];
					for (const ci of [...asArray<unknown>(colNode.Item), ...asArray<unknown>(colNode.Object), ...asArray<unknown>(colNode.Rule)]) {
						if (!isRecord(ci)) {
							continue;
						}
						const cid = String(ci['@_name'] ?? ci['@_id'] ?? readText(ci.Name)).trim();
						const cRule = ci['@_mode'] ?? ci['@_rule'] ?? ci['@_mergeRule'] ?? readText(ci.Mode ?? ci.Rule);
						if (cid && cRule) {
							items.push({ id: cid, mergeRule: normalizeMergeRule(cRule) });
						}
					}
					const colOrder = normalizeOrderSide(colNode['@_orderMode'] ?? colNode['@_orderSide']);
					if (items.length > 0 || colOrder) {
						childCollections.push({
							collectionKey: ct.key,
							...(colOrder ? { orderSide: colOrder } : {}),
							items,
						});
					}
				}

				pushSetting({
					id: norm.id,
					...(norm.mdType ? { mdType: norm.mdType } : {}),
					...(norm.name ? { name: norm.name } : {}),
					mergeRule,
					...(orderSide ? { orderSide } : {}),
					...(props.length > 0 ? { properties: props } : {}),
					...(childCollections.length > 0 ? { childCollections } : {}),
				});
			}

			// Рекурсивный обход вложенных контейнеров (например, подсистем или папок правил)
			for (const nestedKey of ['Objects', 'Rules', 'Children', 'ChildObjects', 'Items', 'MergeSettings']) {
				const nested = item[nestedKey];
				if (isRecord(nested)) {
					visitObjectEntries(nested);
				}
			}
		}

		for (const subKey of ['Objects', 'Rules', 'MergeSettings', 'ConfigurationMergeSettings', 'MetadataObjects']) {
			const sub = container[subKey];
			if (isRecord(sub)) {
				visitObjectEntries(sub);
			}
		}
	};

	visitObjectEntries(root);

	return {
		format: 'configurator',
		formatVersion: String(root['@_Format_version'] ?? root['@_version'] ?? '1.0'),
		correspondences,
		objects,
	};
}

function isEdtFormatV2Xml(xml: string): boolean {
	return /<Settings\b[^>]*Format_version\s*=\s*["']2(?:\.0)?["']/i.test(xml);
}

/**
 * Автоматически определяет формат (EDT `Format_version="2.0"` или XML Конфигуратора)
 * и загружает настройки из файла или каталога с XML-файлами.
 */
export async function importMergeSettingsFromPath(fileOrDirPath: string): Promise<SerializedMergeSettings> {
	const resolved = path.resolve(fileOrDirPath);
	const st = await fs.stat(resolved);

	if (st.isFile()) {
		const xml = await fs.readFile(resolved, 'utf8');
		return isEdtFormatV2Xml(xml) ? parseEdtMergeSettingsXml(xml) : parseConfiguratorMergeSettingsXml(xml);
	}

	if (!st.isDirectory()) {
		throw new Error(`Указанный путь настроек не является файлом или каталогом: ${resolved}`);
	}

	const xmlFiles: string[] = [];
	const collectXml = async (dir: string): Promise<void> => {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await collectXml(full);
			} else if (entry.isFile() && entry.name.toLowerCase().endsWith('.xml')) {
				xmlFiles.push(full);
			}
		}
	};
	await collectXml(resolved);

	if (xmlFiles.length === 0) {
		throw new Error(`В каталоге настроек объединения не найдено ни одного .xml файла: ${resolved}`);
	}

	const correspondences: SerializedCorrespondenceEntry[] = [];
	const corrSeen = new Set<string>();
	const objectMap = new Map<string, SerializedObjectMergeSetting>();
	let detectedFormat: SerializedMergeSettings['format'] = 'configurator';
	let formatVersion = '1.0';
	let mode: CompareMode | undefined;
	let matchingStrategy: MatchingStrategy | undefined;

	for (const file of xmlFiles) {
		const xml = await fs.readFile(file, 'utf8');
		const parsed = isEdtFormatV2Xml(xml)
			? parseEdtMergeSettingsXml(xml)
			: parseConfiguratorMergeSettingsXml(xml);
		if (parsed.format === 'edt-v2') {
			detectedFormat = 'edt-v2';
			formatVersion = parsed.formatVersion;
		}
		if (parsed.mode) {
			mode = parsed.mode;
		}
		if (parsed.matchingStrategy) {
			matchingStrategy = parsed.matchingStrategy;
		}
		for (const c of parsed.correspondences) {
			const ck = `${c.mainId}::${c.otherId}`;
			if (!corrSeen.has(ck)) {
				corrSeen.add(ck);
				correspondences.push(c);
			}
		}
		for (const obj of parsed.objects) {
			objectMap.set(obj.id, obj);
		}
	}

	return {
		format: detectedFormat,
		formatVersion,
		...(mode ? { mode } : {}),
		...(matchingStrategy ? { matchingStrategy } : {}),
		correspondences,
		objects: [...objectMap.values()],
	};
}

/**
 * Сохраняет настройки объединения сессии в XML-файл формата `<Settings Format_version="2.0">`.
 */
export async function exportEdtMergeSettingsToFile(
	session: CompareSession,
	filePath: string,
	options: { readonly includeSkipped?: boolean } = {}
): Promise<void> {
	const resolved = path.resolve(filePath);
	await fs.mkdir(path.dirname(resolved), { recursive: true });
	const xml = serializeEdtMergeSettings(session, options);
	await fs.writeFile(resolved, xml, 'utf8');
}

function findNodeForSetting(session: CompareSession, setting: SerializedObjectMergeSetting): CompareNodeDto | undefined {
	const exact = session.nodeById.get(setting.id);
	if (exact) {
		return exact;
	}
	const fqnLower = (
		setting.mdType && setting.name ? `${setting.mdType}.${setting.name}` : setting.id
	).toLowerCase();

	for (const node of session.nodes) {
		if (`${node.mdType}.${node.name}`.toLowerCase() === fqnLower) {
			return node;
		}
		if (node.otherName && `${node.mdType}.${node.otherName}`.toLowerCase() === fqnLower) {
			return node;
		}
	}
	return undefined;
}

/**
 * Применяет импортированные настройки объединения (соответствия и правила узлов/секций) к активной `CompareSession`.
 */
export function applyImportedMergeSettings(
	session: CompareSession,
	settings: SerializedMergeSettings
): ApplyMergeSettingsResult {
	let correspondencesApplied = 0;
	for (const c of settings.correspondences) {
		if (session.mainSnapshot.byId.has(c.mainId) && session.otherSnapshot.byId.has(c.otherId)) {
			setCorrespondence(session, c.mainId, c.otherId, c.ancestorId);
			correspondencesApplied += 1;
		}
	}

	let store = appliedDeepSettingsBySession.get(session);
	if (!store) {
		store = new Map<string, SerializedObjectMergeSetting>();
		appliedDeepSettingsBySession.set(session, store);
	}

	let objectsMatched = 0;
	const unmatchedObjectIds: string[] = [];

	for (const objSetting of settings.objects) {
		const node = findNodeForSetting(session, objSetting);
		if (!node) {
			unmatchedObjectIds.push(objSetting.id);
			continue;
		}

		objectsMatched += 1;
		node.mergeRule = objSetting.mergeRule;
		if (objSetting.reviewed !== undefined) {
			node.reviewed = objSetting.reviewed;
		}
		if (objSetting.customMergedText !== undefined) {
			node.customMergedText = objSetting.customMergedText;
		}
		if (objSetting.customMergedFiles !== undefined) {
			node.customMergedFiles = {
				...(node.customMergedFiles ?? {}),
				...objSetting.customMergedFiles,
			};
		}

		store.set(node.id, objSetting);

		if (node.deepDetail) {
			if (objSetting.properties) {
				const pMap = new Map(objSetting.properties.map((p) => [p.key, p.mergeRule]));
				for (const prop of node.deepDetail.properties) {
					const rule = pMap.get(prop.key);
					if (rule) {
						prop.mergeRule = rule;
					}
				}
			}
			if (objSetting.childCollections) {
				const cMap = new Map(objSetting.childCollections.map((c) => [c.collectionKey, c]));
				for (const col of node.deepDetail.childCollections) {
					const savedCol = cMap.get(col.collectionKey);
					if (!savedCol) {
						continue;
					}
					const iMap = new Map(savedCol.items.map((it) => [it.id, it.mergeRule]));
					for (const item of col.items) {
						const rule = iMap.get(item.id);
						if (rule) {
							item.mergeRule = rule;
						}
					}
				}
			}
			if (objSetting.rights && node.deepDetail.rightsDiff) {
				const fMap = new Map(objSetting.rights.flags.map((f) => [f.key, f.mergeRule]));
				for (const f of node.deepDetail.rightsDiff.flags) {
					const rule = fMap.get(f.key);
					if (rule) {
						f.mergeRule = rule;
					}
				}
				const rMap = new Map(objSetting.rights.rows.map((r) => [r.id, r.mergeRule]));
				for (const r of node.deepDetail.rightsDiff.rows) {
					const rule = rMap.get(r.id);
					if (rule) {
						r.mergeRule = rule;
					}
				}
			}
			if (objSetting.predefined && node.deepDetail.predefinedDiff) {
				const pMap = new Map(objSetting.predefined.rows.map((r) => [r.id, r.mergeRule]));
				for (const r of node.deepDetail.predefinedDiff.rows) {
					const rule = pMap.get(r.id);
					if (rule) {
						r.mergeRule = rule;
					}
				}
			}
			if (objSetting.bslFiles) {
				const bMap = new Map(objSetting.bslFiles.map((b) => [b.relPath.toLowerCase(), b]));
				for (const bsl of node.deepDetail.bslFiles) {
					const savedBsl = bMap.get(bsl.relPath.toLowerCase());
					if (!savedBsl) {
						continue;
					}
					const sMap = new Map(savedBsl.sections.map((s) => [s.id.toLowerCase(), s.mergeRule]));
					for (const sec of bsl.compare.sections) {
						const rule = sMap.get(sec.id.toLowerCase());
						if (rule) {
							sec.mergeRule = rule;
						}
					}
				}
			}
		}
	}

	recomputeSessionMetrics(session);
	return {
		correspondencesApplied,
		objectsMatched,
		unmatchedObjectIds,
	};
}

/**
 * Возвращает сохранённые детальные настройки слияния для узла (если были импортированы до `expandNodeDeep`).
 */
export function getAppliedDeepSettings(
	session: CompareSession,
	nodeId: string
): SerializedObjectMergeSetting | undefined {
	return appliedDeepSettingsBySession.get(session)?.get(nodeId);
}
