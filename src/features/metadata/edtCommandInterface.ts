/**
 * Нативный TypeScript-парсер, обнаружение команд и мутатор секции `<commandInterface>`
 * управляемой формы 1C:EDT (`Form.form`).
 *
 * Clean-room реализация по спецификации EDT (`FormCommandInterface`, `FormCommandInterfaceItem`,
 * `AdjustableBoolean`) и реальному корпусу форм.
 * @module edtCommandInterface
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CommandsIndexSnapshot } from '../../shared/metadataIndexContract';

export type CommandInterfaceSection = 'navigationPanel' | 'commandBar';

export type CommandInterfaceItemType = 'Auto' | 'Added';

export interface CommandInterfaceRoleVisibility {
	readonly role: string;
	readonly value: boolean;
}

export interface CommandInterfaceItemDto {
	/** Стабильный идентификатор записи в секции (`navigationPanel:0`, `commandBar:1`). */
	readonly id: string;
	readonly section: CommandInterfaceSection;
	/** Полная ссылка команды (например `CommonCommand.Имя`, `Form.Command.Имя`, `AccumulationRegister.Х.StandardCommand.OpenByRecorder`). */
	readonly command: string;
	/** Человекочитаемое представление команды. */
	readonly presentation: string;
	readonly type: CommandInterfaceItemType;
	readonly commandParameter?: string;
	/** Канонический идентификатор группы командного интерфейса. */
	readonly group: string;
	/** Локализованный заголовок группы. */
	readonly groupTitle: string;
	/** Задан ли тег `<group>` явно в XML. */
	readonly hasExplicitGroup: boolean;
	readonly index?: number;
	/** Автопозиционирование (в EDT соответствует отсутствию `<group>` и `<index>`). */
	readonly autoPosition: boolean;
	/** Автовидимость (в EDT соответствует отсутствию `<userVisible>`). */
	readonly autoVisibility: boolean;
	/** Эффективная общая видимость (`userVisible.common`, по умолчанию `true` при автовидимости). */
	readonly userVisibleCommon: boolean;
	/** Индивидуальные переопределения видимости по ролям (`<for>`). */
	readonly userVisibleFor: readonly CommandInterfaceRoleVisibility[];
	/** Исходный 0-based индекс записи `<cmiFragmentRecord>` внутри секции XML. */
	readonly rawIndexInSection: number;
}

export interface CommandInterfaceGroupDto {
	readonly id: string;
	readonly title: string;
	readonly section: CommandInterfaceSection;
	readonly isStandard: boolean;
	readonly items: readonly CommandInterfaceItemDto[];
}

export interface AvailableCommandDto {
	readonly command: string;
	readonly name: string;
	readonly title: string;
	readonly sourceKind: 'CommonCommand' | 'ObjectCommand' | 'FormCommand' | 'StandardCommand';
	readonly ownerObject?: string;
	readonly ownerTitle?: string;
	readonly defaultGroup?: string;
	readonly suggestedSection: CommandInterfaceSection;
	readonly parameterTypes: readonly string[];
	readonly recommendedParameter?: string;
	readonly alreadyAdded: boolean;
}

export interface CommandInterfaceDto {
	readonly hasCommandInterfaceElement: boolean;
	readonly navigationPanel: readonly CommandInterfaceItemDto[];
	readonly commandBar: readonly CommandInterfaceItemDto[];
	readonly navigationGroups: readonly CommandInterfaceGroupDto[];
	readonly commandBarGroups: readonly CommandInterfaceGroupDto[];
	readonly customGroups: readonly {
		readonly id: string;
		readonly title: string;
		readonly section: CommandInterfaceSection;
	}[];
	readonly availableCommands: readonly AvailableCommandDto[];
}

export interface ParseCommandInterfaceAttributeHint {
	readonly name?: string;
	readonly type?: { readonly types?: readonly string[] };
	readonly main?: boolean;
}

export interface ParseCommandInterfaceContext {
	readonly edtSrcRoot?: string;
	readonly mdoPath?: string;
	readonly attributes?: readonly ParseCommandInterfaceAttributeHint[];
	readonly includeAvailableCommands?: boolean;
	readonly commandsSnapshot?: CommandsIndexSnapshot;
}

export type CommandInterfaceTarget = number | string;

export type CommandInterfaceMutation =
	| {
			readonly op: 'setVisibility';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly visible: boolean;
	  }
	| {
			readonly op: 'setAutoVisibility';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly autoVisibility: boolean;
	  }
	| {
			readonly op: 'setGroup';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly group: string;
	  }
	| {
			readonly op: 'setAutoPosition';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly autoPosition: boolean;
			readonly group?: string;
	  }
	| {
			readonly op: 'move';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly direction: 'up' | 'down';
	  }
	| {
			readonly op: 'add';
			readonly section: CommandInterfaceSection;
			readonly command: string;
			readonly type?: CommandInterfaceItemType;
			readonly commandParameter?: string;
			readonly group?: string;
			readonly index?: number;
			readonly visible?: boolean;
			readonly autoVisibility?: boolean;
	  }
	| {
			readonly op: 'remove';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
	  }
	| {
			readonly op: 'setCommandParameter';
			readonly section: CommandInterfaceSection;
			readonly target: CommandInterfaceTarget;
			readonly commandParameter?: string;
	  };

export const STANDARD_NAV_GROUPS: ReadonlyArray<{ readonly id: string; readonly title: string }> = [
	{ id: 'FormNavigationPanelImportant', title: 'Важное' },
	{ id: 'FormNavigationPanelGoTo', title: 'Перейти' },
	{ id: 'FormNavigationPanelSeeAlso', title: 'См. также' },
];

export const STANDARD_BAR_GROUPS: ReadonlyArray<{ readonly id: string; readonly title: string }> = [
	{ id: 'FormCommandBarImportant', title: 'Важное' },
	{ id: 'FormCommandBarCreateBasedOn', title: 'Создать на основании' },
];

const GROUP_TITLE_ALIASES: Readonly<Record<string, string>> = {
	FormNavigationPanelImportant: 'Важное',
	NavigationPanelImportant: 'Важное',
	FormNavigationPanelGoTo: 'Перейти',
	NavigationPanelGoTo: 'Перейти',
	NavigationPanelOrdinary: 'Перейти',
	FormNavigationPanelSeeAlso: 'См. также',
	NavigationPanelSeeAlso: 'См. также',
	FormCommandBarImportant: 'Важное',
	CommandBarImportant: 'Важное',
	FormCommandBarCreateBasedOn: 'Создать на основании',
	CommandBarCreateBasedOn: 'Создать на основании',
	ActionsPanelCreate: 'Создать',
	ActionsPanelTools: 'Сервис',
	ActionsPanelReports: 'Отчёты',
	FormCommandBarTools: 'Сервис',
	FormCommandBarReports: 'Отчёты',
};

const GROUP_CANONICAL_ALIASES: Readonly<Record<string, string>> = {
	NavigationPanelImportant: 'FormNavigationPanelImportant',
	NavigationPanelGoTo: 'FormNavigationPanelGoTo',
	NavigationPanelSeeAlso: 'FormNavigationPanelSeeAlso',
	CommandBarImportant: 'FormCommandBarImportant',
	CommandBarCreateBasedOn: 'FormCommandBarCreateBasedOn',
};

const STANDARD_COMMAND_LABELS: Readonly<Record<string, string>> = {
	OpenByRecorder: 'Движения документа',
	OpenByValue: 'Открыть по значению',
	CreateBasedOn: 'Создать на основании',
	OpenList: 'Список',
	OpenFolder: 'Группа',
	Create: 'Создать',
	CreateFolder: 'Создать группу',
};

const OBJECT_FOLDERS: ReadonlyArray<{ readonly folder: string; readonly mdKind: string }> = [
	{ folder: 'Catalogs', mdKind: 'Catalog' },
	{ folder: 'Documents', mdKind: 'Document' },
	{ folder: 'InformationRegisters', mdKind: 'InformationRegister' },
	{ folder: 'AccumulationRegisters', mdKind: 'AccumulationRegister' },
	{ folder: 'DataProcessors', mdKind: 'DataProcessor' },
	{ folder: 'Reports', mdKind: 'Report' },
	{ folder: 'BusinessProcesses', mdKind: 'BusinessProcess' },
	{ folder: 'Tasks', mdKind: 'Task' },
	{ folder: 'ChartsOfCharacteristicTypes', mdKind: 'ChartOfCharacteristicTypes' },
	{ folder: 'ChartsOfAccounts', mdKind: 'ChartOfAccounts' },
	{ folder: 'ChartsOfCalculationTypes', mdKind: 'ChartOfCalculationTypes' },
	{ folder: 'ExchangePlans', mdKind: 'ExchangePlan' },
	{ folder: 'AccountingRegisters', mdKind: 'AccountingRegister' },
	{ folder: 'CalculationRegisters', mdKind: 'CalculationRegister' },
	{ folder: 'DocumentJournals', mdKind: 'DocumentJournal' },
	{ folder: 'FilterCriteria', mdKind: 'FilterCriterion' },
];

interface TextRange {
	readonly start: number;
	readonly end: number;
	readonly innerStart: number;
	readonly innerEnd: number;
	readonly selfClosing: boolean;
}

interface ParsedXmlRecord {
	readonly start: number;
	readonly end: number;
	readonly rawXml: string;
	readonly command: string;
	readonly explicitType?: CommandInterfaceItemType;
	readonly type: CommandInterfaceItemType;
	readonly commandParameter?: string;
	readonly rawGroup?: string;
	readonly index?: number;
	readonly userVisibleRange?: TextRange;
	readonly hasDefaultVisible: boolean;
	readonly defaultVisibleValue?: boolean;
	readonly autoVisibility: boolean;
	readonly userVisibleCommon: boolean;
	readonly userVisibleFor: readonly CommandInterfaceRoleVisibility[];
	readonly preservedForBlocks: readonly string[];
}

interface DiscoveredGroupInfo {
	readonly id: string;
	readonly title: string;
	readonly section: CommandInterfaceSection;
}

interface DiscoveredMetadata {
	readonly commands: readonly {
		readonly command: string;
		readonly name: string;
		readonly title: string;
		readonly sourceKind: 'CommonCommand' | 'ObjectCommand';
		readonly ownerObject?: string;
		readonly ownerTitle?: string;
		readonly defaultGroup?: string;
		readonly suggestedSection: CommandInterfaceSection;
		readonly parameterTypes: readonly string[];
	}[];
	readonly commandByRef: ReadonlyMap<
		string,
		{
			readonly title: string;
			readonly defaultGroup?: string;
			readonly ownerTitle?: string;
		}
	>;
	readonly objectTitles: ReadonlyMap<string, string>;
	readonly customGroups: readonly DiscoveredGroupInfo[];
	readonly groupTitles: ReadonlyMap<string, string>;
}

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

function unescapeXml(value: string): string {
	return value
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&quot;', '"')
		.replaceAll('&apos;', "'")
		.replaceAll('&amp;', '&');
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectEol(text: string): string {
	const idx = text.indexOf('\n');
	if (idx > 0 && text[idx - 1] === '\r') {
		return '\r\n';
	}
	return '\n';
}

function detectLineIndent(text: string, pos: number): string {
	const lineStart = text.lastIndexOf('\n', pos) + 1;
	const match = /^[ \t]*/.exec(text.slice(lineStart, pos));
	return match ? match[1] : '';
}

/**
 * Маскирует XML-комментарии `<!-- ... -->` и `<![CDATA[ ... ]]>` пробелами
 * с сохранением точной длины и позиций строк для безопасного поиска тегов.
 */
function maskCommentsAndCdata(xml: string): string {
	if (!xml.includes('<!--') && !xml.includes('<![CDATA[')) {
		return xml;
	}
	return xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, (match) =>
		match.replace(/[^\r\n]/g, ' ')
	);
}

function findBalancedTagRange(
	maskedXml: string,
	tagName: string,
	searchFrom = 0,
	searchEnd = maskedXml.length
): TextRange | undefined {
	const re = new RegExp(`</?${escapeRegExp(tagName)}\\b[^>]*>`, 'g');
	re.lastIndex = searchFrom;
	let depth = 0;
	let start = -1;
	let innerStart = -1;
	let m: RegExpExecArray | null;
	while ((m = re.exec(maskedXml)) !== null) {
		if (m.index >= searchEnd) {
			break;
		}
		const full = m[0];
		const isClose = full.startsWith('</');
		const isSelfClosing = !isClose && full.endsWith('/>');
		if (isClose) {
			if (depth > 0) {
				depth -= 1;
				if (depth === 0) {
					return {
						start,
						end: m.index + full.length,
						innerStart,
						innerEnd: m.index,
						selfClosing: false,
					};
				}
			}
		} else if (isSelfClosing) {
			if (depth === 0) {
				return {
					start: m.index,
					end: m.index + full.length,
					innerStart: m.index + full.length,
					innerEnd: m.index + full.length,
					selfClosing: true,
				};
			}
		} else {
			if (depth === 0) {
				start = m.index;
				innerStart = m.index + full.length;
			}
			depth += 1;
		}
	}
	return undefined;
}

function findAllChildRanges(maskedXml: string, tagName: string, start: number, end: number): TextRange[] {
	const out: TextRange[] = [];
	let cursor = start;
	while (cursor < end) {
		const found = findBalancedTagRange(maskedXml, tagName, cursor, end);
		if (!found) {
			break;
		}
		out.push(found);
		cursor = found.end;
	}
	return out;
}

/**
 * Находит верхнеуровневый `<commandInterface>` внутри `<form:Form>` (игнорируя вложенные контейнеры).
 */
function findTopLevelCommandInterfaceRange(maskedXml: string): TextRange | undefined {
	const rootOpen = /<form:Form\b[^>]*>/.exec(maskedXml);
	const searchStart = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	const rootClose = maskedXml.lastIndexOf('</form:Form>');
	const searchEnd = rootClose !== -1 ? rootClose : maskedXml.length;

	const skipContainers = ['items', 'autoCommandBar', 'extInfo', 'attributes', 'formCommands', 'parameters', 'conditionalAppearance'];
	let cursor = searchStart;
	while (cursor < searchEnd) {
		const candidate = findBalancedTagRange(maskedXml, 'commandInterface', cursor, searchEnd);
		if (!candidate) {
			return undefined;
		}
		let insideOther = false;
		for (const other of skipContainers) {
			const otherRanges = findAllChildRanges(maskedXml, other, searchStart, candidate.start);
			for (const r of otherRanges) {
				if (candidate.start > r.start && candidate.end < r.end) {
					insideOther = true;
					cursor = r.end;
					break;
				}
			}
			if (insideOther) {
				break;
			}
		}
		if (!insideOther) {
			return candidate;
		}
	}
	return undefined;
}

function extractSimpleTag(rawXml: string, maskedXml: string, tagName: string): string | undefined {
	const r = findBalancedTagRange(maskedXml, tagName);
	if (!r || r.selfClosing) {
		return undefined;
	}
	return unescapeXml(rawXml.slice(r.innerStart, r.innerEnd).trim());
}

function extractLocalizedValue(xml: string, containerTag: 'synonym' | 'title' | 'toolTip'): string {
	const masked = maskCommentsAndCdata(xml);
	const containers = findAllChildRanges(masked, containerTag, 0, masked.length);
	let enFallback = '';
	let anyFallback = '';
	for (const container of containers) {
		if (container.selfClosing) {
			continue;
		}
		const body = xml.slice(container.innerStart, container.innerEnd);
		const kvMatch = /<key>\s*([^<]*?)\s*<\/key>\s*<value>([\s\S]*?)<\/value>/i.exec(body);
		if (kvMatch) {
			const lang = kvMatch[1].trim().toLowerCase();
			const val = unescapeXml(kvMatch[2].trim());
			if (lang === 'ru' && val) {
				return val;
			}
			if (lang === 'en' && val && !enFallback) {
				enFallback = val;
			}
			if (val && !anyFallback) {
				anyFallback = val;
			}
		} else {
			const anyMatch = /<value>([\s\S]*?)<\/value>/.exec(body);
			if (anyMatch) {
				const val = unescapeXml(anyMatch[1].trim());
				if (val && !anyFallback) {
					anyFallback = val;
				}
			}
		}
	}
	return enFallback || anyFallback;
}

function parseCmiFragmentRecord(rawXml: string, start: number, end: number): ParsedXmlRecord {
	const masked = maskCommentsAndCdata(rawXml);
	const command = extractSimpleTag(rawXml, masked, 'command') ?? '';
	const typeRaw = extractSimpleTag(rawXml, masked, 'type');
	const explicitType: CommandInterfaceItemType | undefined =
		typeRaw === 'Added' ? 'Added' : typeRaw === 'Auto' ? 'Auto' : undefined;
	const type: CommandInterfaceItemType = explicitType ?? 'Auto';
	const commandParameterRaw = extractSimpleTag(rawXml, masked, 'commandParameter');
	const commandParameter = commandParameterRaw && commandParameterRaw.length > 0 ? commandParameterRaw : undefined;
	const rawGroupVal = extractSimpleTag(rawXml, masked, 'group');
	const rawGroup = rawGroupVal && rawGroupVal.length > 0 ? rawGroupVal : undefined;
	const indexStr = extractSimpleTag(rawXml, masked, 'index');
	const indexParsed = indexStr !== undefined && /^-?\d+$/.test(indexStr) ? Number.parseInt(indexStr, 10) : undefined;

	const userVisibleRange = findBalancedTagRange(masked, 'userVisible');
	const defaultVisibleRaw = extractSimpleTag(rawXml, masked, 'defaultVisible');
	const hasDefaultVisible = defaultVisibleRaw !== undefined;
	const defaultVisibleValue =
		defaultVisibleRaw === 'false' ? false : defaultVisibleRaw === 'true' ? true : undefined;

	const userVisibleFor: CommandInterfaceRoleVisibility[] = [];
	const preservedForBlocks: string[] = [];
	let autoVisibility = true;
	let userVisibleCommon = true;

	if (userVisibleRange) {
		autoVisibility = false;
		if (userVisibleRange.selfClosing) {
			// В EDT EMF XMI пустой <userVisible/> означает common=false (значение по умолчанию AdjustableBoolean)
			userVisibleCommon = false;
		} else {
			const uvRaw = rawXml.slice(userVisibleRange.innerStart, userVisibleRange.innerEnd);
			const uvMasked = masked.slice(userVisibleRange.innerStart, userVisibleRange.innerEnd);
			const commonVal = extractSimpleTag(uvRaw, uvMasked, 'common');
			userVisibleCommon = commonVal === 'true';

			const forRanges = findAllChildRanges(uvMasked, 'for', 0, uvMasked.length);
			for (const fr of forRanges) {
				const fRaw = uvRaw.slice(fr.start, fr.end);
				preservedForBlocks.push(fRaw);
				if (!fr.selfClosing) {
					const fInnerRaw = uvRaw.slice(fr.innerStart, fr.innerEnd);
					const fInnerMasked = uvMasked.slice(fr.innerStart, fr.innerEnd);
					const role = extractSimpleTag(fInnerRaw, fInnerMasked, 'role') ?? '';
					const valStr = extractSimpleTag(fInnerRaw, fInnerMasked, 'value');
					if (role) {
						userVisibleFor.push({ role, value: valStr === 'true' });
					}
				}
			}
		}
	} else if (hasDefaultVisible && defaultVisibleValue !== undefined) {
		// Чтение legacy `<defaultVisible>` из выгрузки Конфигуратора
		autoVisibility = false;
		userVisibleCommon = defaultVisibleValue;
	}

	return {
		start,
		end,
		rawXml,
		command,
		explicitType,
		type,
		commandParameter,
		rawGroup,
		index: indexParsed,
		userVisibleRange,
		hasDefaultVisible,
		defaultVisibleValue,
		autoVisibility,
		userVisibleCommon,
		userVisibleFor,
		preservedForBlocks,
	};
}

function normalizeGroupId(rawGroup: string): string {
	return GROUP_CANONICAL_ALIASES[rawGroup] ?? rawGroup;
}

function inferDefaultGroup(
	section: CommandInterfaceSection,
	command: string,
	discoveredGroup?: string
): string {
	if (section === 'navigationPanel') {
		if (discoveredGroup && isNavigationGroupId(discoveredGroup)) {
			return normalizeGroupId(discoveredGroup);
		}
		return 'FormNavigationPanelGoTo';
	}
	if (/\.StandardCommand\.CreateBasedOn(?:\.|$)/.test(command)) {
		return 'FormCommandBarCreateBasedOn';
	}
	if (discoveredGroup && !isNavigationGroupId(discoveredGroup)) {
		return normalizeGroupId(discoveredGroup);
	}
	return 'FormCommandBarImportant';
}

function isNavigationGroupId(groupId: string): boolean {
	return (
		groupId === 'FormNavigationPanelImportant' ||
		groupId === 'FormNavigationPanelGoTo' ||
		groupId === 'FormNavigationPanelSeeAlso' ||
		groupId.startsWith('NavigationPanel')
	);
}

export function resolveCommandInterfaceGroupTitle(
	groupId: string,
	customGroupTitles?: ReadonlyMap<string, string>
): string {
	const canonical = normalizeGroupId(groupId);
	if (GROUP_TITLE_ALIASES[canonical]) {
		return GROUP_TITLE_ALIASES[canonical];
	}
	if (GROUP_TITLE_ALIASES[groupId]) {
		return GROUP_TITLE_ALIASES[groupId];
	}
	if (customGroupTitles?.has(groupId)) {
		return customGroupTitles.get(groupId)!;
	}
	if (groupId.startsWith('CommandGroup.')) {
		return groupId.slice('CommandGroup.'.length);
	}
	return groupId;
}

function inferCommandSectionFromGroup(groupId?: string, category?: string): CommandInterfaceSection {
	if (category === 'FormNavigationPanel' || category === 'NavigationPanel') {
		return 'navigationPanel';
	}
	if (groupId && isNavigationGroupId(groupId)) {
		return 'navigationPanel';
	}
	return 'commandBar';
}

async function safeReadDir(
	dirPath: string
): Promise<Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>> {
	try {
		return await fs.readdir(dirPath, { withFileTypes: true });
	} catch {
		return [];
	}
}

async function safeReadText(filePath: string): Promise<string | undefined> {
	try {
		return await fs.readFile(filePath, 'utf8');
	} catch {
		return undefined;
	}
}

function extractCommandParameterTypesFromXml(xml: string): string[] {
	const masked = maskCommentsAndCdata(xml);
	const paramRange = findBalancedTagRange(masked, 'commandParameterType');
	if (!paramRange || paramRange.selfClosing) {
		return [];
	}
	const block = xml.slice(paramRange.innerStart, paramRange.innerEnd);
	return [...block.matchAll(/<types>([^<]+)<\/types>/g)]
		.map((m) => unescapeXml(m[1].trim()).replace(/^cfg:/, ''))
		.filter(Boolean);
}

const DISCOVERY_CONCURRENCY = 32;
const MAX_DISCOVERY_CACHE_ENTRIES = 16;

interface CachedDiscoveryEntry {
	readonly size: number;
	readonly mtimeMs: number;
	readonly data: DiscoveredMetadata;
}

const discoveredMetadataCache = new Map<string, CachedDiscoveryEntry>();

function normalizeDiscoveryRootKey(edtSrcRoot: string): string {
	const resolved = path.resolve(edtSrcRoot);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Сбрасывает fallback-кэш обнаружения команд для `edtSrcRoot` или всех корней. */
export function invalidateCommandInterfaceMetadataCache(edtSrcRoot?: string): void {
	if (edtSrcRoot) {
		discoveredMetadataCache.delete(normalizeDiscoveryRootKey(edtSrcRoot));
		return;
	}
	discoveredMetadataCache.clear();
}

async function runWithConcurrency<T>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T) => Promise<void>
): Promise<void> {
	if (items.length === 0) {
		return;
	}
	const limit = Math.max(1, Math.min(concurrency, items.length));
	let nextIdx = 0;
	const runners = Array.from({ length: limit }, async () => {
		while (true) {
			const idx = nextIdx;
			nextIdx += 1;
			if (idx >= items.length) {
				return;
			}
			await worker(items[idx]);
		}
	});
	await Promise.all(runners);
}

function discoveredFromCommandsSnapshot(snapshot: CommandsIndexSnapshot): DiscoveredMetadata {
	const commandByRef = new Map<string, { readonly title: string; readonly defaultGroup?: string; readonly ownerTitle?: string }>();
	for (const cmd of snapshot.commands) {
		commandByRef.set(cmd.command, {
			title: cmd.title,
			defaultGroup: cmd.defaultGroup,
			ownerTitle: cmd.ownerTitle,
		});
	}
	const objectTitles = new Map<string, string>(Object.entries(snapshot.objectTitles));
	const customGroups: DiscoveredGroupInfo[] = snapshot.customGroups.map((g) => ({
		id: g.id,
		title: g.title,
		section: g.section,
	}));
	const groupTitles = new Map<string, string>(customGroups.map((g) => [g.id, g.title]));

	return {
		commands: snapshot.commands,
		commandByRef,
		objectTitles,
		customGroups,
		groupTitles,
	};
}

async function discoverMetadataFromEdtRoot(edtSrcRoot: string): Promise<DiscoveredMetadata> {
	const commands: Array<{
		readonly command: string;
		readonly name: string;
		readonly title: string;
		readonly sourceKind: 'CommonCommand' | 'ObjectCommand';
		readonly ownerObject?: string;
		readonly ownerTitle?: string;
		readonly defaultGroup?: string;
		readonly suggestedSection: CommandInterfaceSection;
		readonly parameterTypes: readonly string[];
	}> = [];
	const seenCommands = new Set<string>();
	const objectTitles = new Map<string, string>();
	const customGroups: DiscoveredGroupInfo[] = [];
	const groupTitles = new Map<string, string>();
	const groupCategories = new Map<string, string>();

	// 1. Группы команд (`CommandGroups/*/*.mdo` или `CommandGroups/*.mdo`)
	const cmdGroupsDir = path.join(edtSrcRoot, 'CommandGroups');
	const groupEntries = await safeReadDir(cmdGroupsDir);
	await runWithConcurrency(groupEntries, DISCOVERY_CONCURRENCY, async (entry) => {
		let mdoPath: string | undefined;
		let fallbackName = entry.name;
		if (entry.isDirectory()) {
			mdoPath = path.join(cmdGroupsDir, entry.name, `${entry.name}.mdo`);
		} else if (entry.isFile() && entry.name.endsWith('.mdo')) {
			fallbackName = entry.name.slice(0, -4);
			mdoPath = path.join(cmdGroupsDir, entry.name);
		}
		if (!mdoPath) {
			return;
		}
		const xml = await safeReadText(mdoPath);
		if (!xml) {
			return;
		}
		const masked = maskCommentsAndCdata(xml);
		const name = extractSimpleTag(xml, masked, 'name') || fallbackName;
		const id = `CommandGroup.${name}`;
		const title = extractLocalizedValue(xml, 'synonym') || name;
		const category = extractSimpleTag(xml, masked, 'category') || 'FormCommandBar';
		groupTitles.set(id, title);
		groupCategories.set(id, category);
		customGroups.push({
			id,
			title,
			section: inferCommandSectionFromGroup(id, category),
		});
	});

	// 2. Общие команды (`CommonCommands/*/*.mdo` и `CommonCommands/*.mdo`)
	const commonCmdDir = path.join(edtSrcRoot, 'CommonCommands');
	const commonEntries = await safeReadDir(commonCmdDir);
	await runWithConcurrency(commonEntries, DISCOVERY_CONCURRENCY, async (entry) => {
		let mdoPath: string | undefined;
		let fallbackName = entry.name;
		if (entry.isDirectory()) {
			mdoPath = path.join(commonCmdDir, entry.name, `${entry.name}.mdo`);
		} else if (entry.isFile() && entry.name.endsWith('.mdo')) {
			fallbackName = entry.name.slice(0, -4);
			mdoPath = path.join(commonCmdDir, entry.name);
		}
		if (!mdoPath) {
			return;
		}
		const xml = await safeReadText(mdoPath);
		if (!xml) {
			return;
		}
		const masked = maskCommentsAndCdata(xml);
		const name = extractSimpleTag(xml, masked, 'name') || fallbackName;
		const id = `CommonCommand.${name}`;
		if (seenCommands.has(id)) {
			return;
		}
		seenCommands.add(id);
		const title = extractLocalizedValue(xml, 'synonym') || name;
		const defaultGroup = extractSimpleTag(xml, masked, 'group') || 'ActionsPanelTools';
		const paramTypes = extractCommandParameterTypesFromXml(xml);
		const category = groupCategories.get(defaultGroup);
		commands.push({
			command: id,
			name,
			title,
			sourceKind: 'CommonCommand',
			defaultGroup,
			suggestedSection: inferCommandSectionFromGroup(defaultGroup, category),
			parameterTypes: paramTypes,
		});
	});

	// 3. Объектные команды (`<Folder>/<Obj>/<Obj>.mdo` -> `<commands>`, а также `<Folder>/<Obj>/Commands/*.mdo` и `Commands/*/*.mdo`)
	const objectTasks: Array<{ readonly folder: string; readonly mdKind: string; readonly objName: string }> = [];
	await runWithConcurrency(OBJECT_FOLDERS, DISCOVERY_CONCURRENCY, async ({ folder, mdKind }) => {
		const folderDir = path.join(edtSrcRoot, folder);
		const objEntries = await safeReadDir(folderDir);
		for (const objEntry of objEntries) {
			if (objEntry.isDirectory()) {
				objectTasks.push({ folder, mdKind, objName: objEntry.name });
			}
		}
	});

	await runWithConcurrency(objectTasks, DISCOVERY_CONCURRENCY, async ({ folder, mdKind, objName: entryName }) => {
		const objDir = path.join(edtSrcRoot, folder, entryName);
		const objMdoPath = path.join(objDir, `${entryName}.mdo`);
		const objXml = await safeReadText(objMdoPath);
		let objName = entryName;
		let objTitle = entryName;
		if (objXml) {
			const objMasked = maskCommentsAndCdata(objXml);
			objName = extractSimpleTag(objXml, objMasked, 'name') || entryName;
			objTitle = extractLocalizedValue(objXml, 'synonym') || objName;
			objectTitles.set(`${mdKind}.${objName}`, objTitle);

			if (objXml.includes('<commands')) {
				// (a) Встроенные блоки <commands> внутри <Obj>.mdo (стандартный формат EDT, в т.ч. DEMOAI27)
				const cmdBlocks = findAllChildRanges(objMasked, 'commands', 0, objMasked.length);
				for (const cr of cmdBlocks) {
					if (cr.selfClosing) {
						continue;
					}
					const blockRaw = objXml.slice(cr.innerStart, cr.innerEnd);
					const blockMasked = objMasked.slice(cr.innerStart, cr.innerEnd);
					const cmdName = extractSimpleTag(blockRaw, blockMasked, 'name');
					if (!cmdName) {
						continue;
					}
					const id = `${mdKind}.${objName}.Command.${cmdName}`;
					if (seenCommands.has(id)) {
						continue;
					}
					seenCommands.add(id);
					const title = extractLocalizedValue(blockRaw, 'synonym') || cmdName;
					const defaultGroup = extractSimpleTag(blockRaw, blockMasked, 'group') || 'FormCommandBarImportant';
					const paramTypes = extractCommandParameterTypesFromXml(blockRaw);
					const category = groupCategories.get(defaultGroup);
					commands.push({
						command: id,
						name: cmdName,
						title,
						sourceKind: 'ObjectCommand',
						ownerObject: `${mdKind}.${objName}`,
						ownerTitle: objTitle,
						defaultGroup,
						suggestedSection: inferCommandSectionFromGroup(defaultGroup, category),
						parameterTypes: paramTypes,
					});
				}
			}
		} else {
			objectTitles.set(`${mdKind}.${objName}`, objTitle);
		}

		// (b) Отдельные .mdo файлы в `<Obj>/Commands/*.mdo` или `<Obj>/Commands/*/*.mdo`
		const subCmdDir = path.join(objDir, 'Commands');
		const subEntries = await safeReadDir(subCmdDir);
		for (const sub of subEntries) {
			let cmdMdoPath: string | undefined;
			let fallbackCmdName = sub.name;
			if (sub.isDirectory()) {
				const candidate = path.join(subCmdDir, sub.name, `${sub.name}.mdo`);
				const candidateXml = await safeReadText(candidate);
				if (candidateXml !== undefined) {
					cmdMdoPath = candidate;
				}
			} else if (sub.isFile() && sub.name.endsWith('.mdo')) {
				fallbackCmdName = sub.name.slice(0, -4);
				cmdMdoPath = path.join(subCmdDir, sub.name);
			}
			if (!cmdMdoPath) {
				continue;
			}
			const cmdXml = await safeReadText(cmdMdoPath);
			if (!cmdXml) {
				continue;
			}
			const cmdMasked = maskCommentsAndCdata(cmdXml);
			const cmdName = extractSimpleTag(cmdXml, cmdMasked, 'name') || fallbackCmdName;
			const id = `${mdKind}.${objName}.Command.${cmdName}`;
			if (seenCommands.has(id)) {
				continue;
			}
			seenCommands.add(id);
			const title = extractLocalizedValue(cmdXml, 'synonym') || cmdName;
			const defaultGroup = extractSimpleTag(cmdXml, cmdMasked, 'group') || 'FormCommandBarImportant';
			const paramTypes = extractCommandParameterTypesFromXml(cmdXml);
			const category = groupCategories.get(defaultGroup);
			commands.push({
				command: id,
				name: cmdName,
				title,
				sourceKind: 'ObjectCommand',
				ownerObject: `${mdKind}.${objName}`,
				ownerTitle: objTitle,
				defaultGroup,
				suggestedSection: inferCommandSectionFromGroup(defaultGroup, category),
				parameterTypes: paramTypes,
			});
		}
	});

	const commandByRef = new Map<string, { readonly title: string; readonly defaultGroup?: string; readonly ownerTitle?: string }>();
	for (const cmd of commands) {
		commandByRef.set(cmd.command, {
			title: cmd.title,
			defaultGroup: cmd.defaultGroup,
			ownerTitle: cmd.ownerTitle,
		});
	}

	return {
		commands,
		commandByRef,
		objectTitles,
		customGroups,
		groupTitles,
	};
}

async function discoverMetadataFromEdtRootCached(edtSrcRoot: string): Promise<DiscoveredMetadata> {
	const rootKey = normalizeDiscoveryRootKey(edtSrcRoot);
	const configMdoPath = path.join(edtSrcRoot, 'Configuration', 'Configuration.mdo');
	let cfgStat: { size: number; mtimeMs: number } | undefined;
	try {
		const st = await fs.stat(configMdoPath);
		cfgStat = { size: st.size, mtimeMs: st.mtimeMs };
	} catch {
		cfgStat = undefined;
	}

	if (cfgStat) {
		const cached = discoveredMetadataCache.get(rootKey);
		if (cached && cached.size === cfgStat.size && cached.mtimeMs === cfgStat.mtimeMs) {
			return cached.data;
		}
	}

	const data = await discoverMetadataFromEdtRoot(edtSrcRoot);
	if (cfgStat) {
		if (discoveredMetadataCache.size >= MAX_DISCOVERY_CACHE_ENTRIES) {
			const firstKey = discoveredMetadataCache.keys().next().value;
			if (firstKey !== undefined) {
				discoveredMetadataCache.delete(firstKey);
			}
		}
		discoveredMetadataCache.set(rootKey, {
			size: cfgStat.size,
			mtimeMs: cfgStat.mtimeMs,
			data,
		});
	}
	return data;
}

function extractFormCommandsFromXml(formXml: string): Array<{ readonly command: string; readonly name: string; readonly title: string }> {
	const masked = maskCommentsAndCdata(formXml);
	const rootOpen = /<form:Form\b[^>]*>/.exec(masked);
	const start = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	const end = masked.lastIndexOf('</form:Form>');
	const searchEnd = end !== -1 ? end : masked.length;
	const ranges = findAllChildRanges(masked, 'formCommands', start, searchEnd);
	const out: Array<{ readonly command: string; readonly name: string; readonly title: string }> = [];
	for (const r of ranges) {
		if (r.selfClosing) {
			continue;
		}
		const raw = formXml.slice(r.innerStart, r.innerEnd);
		const m = masked.slice(r.innerStart, r.innerEnd);
		const name = extractSimpleTag(raw, m, 'name');
		if (!name) {
			continue;
		}
		const title = extractLocalizedValue(raw, 'title') || name;
		out.push({
			command: `Form.Command.${name}`,
			name,
			title,
		});
	}
	return out;
}

function extractFormAttributesFromXml(formXml: string): ParseCommandInterfaceAttributeHint[] {
	const masked = maskCommentsAndCdata(formXml);
	const rootOpen = /<form:Form\b[^>]*>/.exec(masked);
	const start = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	const end = masked.lastIndexOf('</form:Form>');
	const searchEnd = end !== -1 ? end : masked.length;
	const ranges = findAllChildRanges(masked, 'attributes', start, searchEnd);
	const out: ParseCommandInterfaceAttributeHint[] = [];
	for (const r of ranges) {
		if (r.selfClosing) {
			continue;
		}
		const raw = formXml.slice(r.innerStart, r.innerEnd);
		const m = masked.slice(r.innerStart, r.innerEnd);
		const name = extractSimpleTag(raw, m, 'name');
		const main = extractSimpleTag(raw, m, 'main') === 'true';
		const valueTypeRange = findBalancedTagRange(m, 'valueType');
		const types: string[] = [];
		if (valueTypeRange && !valueTypeRange.selfClosing) {
			const vtRaw = raw.slice(valueTypeRange.innerStart, valueTypeRange.innerEnd);
			for (const tm of vtRaw.matchAll(/<types>([^<]+)<\/types>/g)) {
				const t = unescapeXml(tm[1].trim()).replace(/^cfg:/, '');
				if (t) {
					types.push(t);
				}
			}
		}
		if (name) {
			out.push({ name, main, type: { types } });
		}
	}
	return out;
}

function deriveOwnerObjectFromMdoPath(mdoPath?: string): string | undefined {
	if (!mdoPath) {
		return undefined;
	}
	const normalized = mdoPath.replaceAll('\\', '/');
	for (const { folder, mdKind } of OBJECT_FOLDERS) {
		const re = new RegExp(`/${escapeRegExp(folder)}/([^/]+)/[^/]+\\.mdo$`);
		const m = re.exec(normalized);
		if (m) {
			return `${mdKind}.${m[1]}`;
		}
	}
	return undefined;
}

function resolveCommandPresentation(
	command: string,
	discovered: DiscoveredMetadata | undefined,
	formCommandTitles: ReadonlyMap<string, string>
): string {
	if (formCommandTitles.has(command)) {
		return formCommandTitles.get(command)!;
	}
	const disc = discovered?.commandByRef.get(command);
	if (disc?.title) {
		return disc.title;
	}
	const stdMatch = /^([A-Za-z]+)\.([^.]+)\.StandardCommand\.([^.]+)(?:\.(.+))?$/.exec(command);
	if (stdMatch) {
		const [, mdKind, objName, stdName, suffix] = stdMatch;
		const objKey = `${mdKind}.${objName}`;
		const objTitle = discovered?.objectTitles.get(objKey) || objName;
		const stdLabel = STANDARD_COMMAND_LABELS[stdName] || stdName;
		if (stdName === 'OpenByRecorder' || stdName === 'OpenByValue') {
			return suffix ? `${objTitle} (${suffix})` : objTitle;
		}
		if (stdName === 'CreateBasedOn') {
			return `${objTitle} (создать на основании)`;
		}
		return `${objTitle}: ${stdLabel}`;
	}
	const formStdMatch = /^Form\.StandardCommand\.([^.]+)$/.exec(command);
	if (formStdMatch) {
		return STANDARD_COMMAND_LABELS[formStdMatch[1]] || formStdMatch[1];
	}
	const segments = command.split('.');
	return segments[segments.length - 1] || command;
}

function buildSectionGroups(
	section: CommandInterfaceSection,
	items: readonly CommandInterfaceItemDto[],
	customGroups: readonly DiscoveredGroupInfo[],
	groupTitles: ReadonlyMap<string, string>
): CommandInterfaceGroupDto[] {
	const standardDefs = section === 'navigationPanel' ? STANDARD_NAV_GROUPS : STANDARD_BAR_GROUPS;
	const standardIdSet = new Set(standardDefs.map((g) => g.id));
	const buckets = new Map<string, CommandInterfaceItemDto[]>();
	const orderIds: string[] = [];

	const ensureBucket = (id: string): CommandInterfaceItemDto[] => {
		let list = buckets.get(id);
		if (!list) {
			list = [];
			buckets.set(id, list);
			orderIds.push(id);
		}
		return list;
	};

	for (const def of standardDefs) {
		ensureBucket(def.id);
	}
	for (const cg of customGroups) {
		if (cg.section === section) {
			ensureBucket(cg.id);
		}
	}
	for (const item of items) {
		ensureBucket(item.group).push(item);
	}

	const sortGroupItems = (list: CommandInterfaceItemDto[]): CommandInterfaceItemDto[] => {
		return [...list].sort((a, b) => {
			const aIndexed = a.index !== undefined;
			const bIndexed = b.index !== undefined;
			if (aIndexed && bIndexed) {
				if (a.index! !== b.index!) {
					return a.index! - b.index!;
				}
				return a.rawIndexInSection - b.rawIndexInSection;
			}
			if (aIndexed !== bIndexed) {
				return aIndexed ? -1 : 1;
			}
			return a.rawIndexInSection - b.rawIndexInSection;
		});
	};

	return orderIds.map((id) => ({
		id,
		title: resolveCommandInterfaceGroupTitle(id, groupTitles),
		section,
		isStandard: standardIdSet.has(id),
		items: sortGroupItems(buckets.get(id) ?? []),
	}));
}

function buildComparableTypeMap(attributes: readonly ParseCommandInterfaceAttributeHint[]): Map<string, string> {
	const typeToParam = new Map<string, string>();
	const sorted = [...attributes].sort((a, b) => Number(Boolean(b.main)) - Number(Boolean(a.main)));
	for (const attr of sorted) {
		const attrName = attr.name?.trim();
		if (!attrName) {
			continue;
		}
		const types = attr.type?.types ?? [];
		for (const rawType of types) {
			const cleaned = rawType.trim().replace(/^cfg:/, '');
			if (!cleaned) {
				continue;
			}
			if (!typeToParam.has(cleaned)) {
				typeToParam.set(cleaned, attrName);
			}
			const refVariant = cleaned.replace(/^([A-Za-z]+)Object\.(.+)$/, '$1Ref.$2');
			if (!typeToParam.has(refVariant)) {
				typeToParam.set(refVariant, attrName);
			}
			const objVariant = cleaned.replace(/^([A-Za-z]+)Ref\.(.+)$/, '$1Object.$2');
			if (!typeToParam.has(objVariant)) {
				typeToParam.set(objVariant, attrName);
			}
		}
	}
	return typeToParam;
}

interface ParsedSectionsRaw {
	readonly hasCommandInterfaceElement: boolean;
	readonly ciRange?: TextRange;
	readonly navRange?: TextRange;
	readonly barRange?: TextRange;
	readonly navRecords: readonly ParsedXmlRecord[];
	readonly barRecords: readonly ParsedXmlRecord[];
}

function parseSectionsRaw(formXml: string): ParsedSectionsRaw {
	const masked = maskCommentsAndCdata(formXml);
	const ciRange = findTopLevelCommandInterfaceRange(masked);
	if (!ciRange) {
		return {
			hasCommandInterfaceElement: false,
			navRecords: [],
			barRecords: [],
		};
	}
	if (ciRange.selfClosing) {
		return {
			hasCommandInterfaceElement: true,
			ciRange,
			navRecords: [],
			barRecords: [],
		};
	}

	const navRange = findBalancedTagRange(masked, 'navigationPanel', ciRange.innerStart, ciRange.innerEnd);
	const barRange = findBalancedTagRange(masked, 'commandBar', ciRange.innerStart, ciRange.innerEnd);

	const parseSectionRecords = (sectionRange?: TextRange): ParsedXmlRecord[] => {
		if (!sectionRange || sectionRange.selfClosing) {
			return [];
		}
		const recRanges = findAllChildRanges(masked, 'cmiFragmentRecord', sectionRange.innerStart, sectionRange.innerEnd);
		return recRanges.map((r) => parseCmiFragmentRecord(formXml.slice(r.start, r.end), r.start, r.end));
	};

	return {
		hasCommandInterfaceElement: true,
		ciRange,
		navRange,
		barRange,
		navRecords: parseSectionRecords(navRange),
		barRecords: parseSectionRecords(barRange),
	};
}

/**
 * Разбирает секцию `<commandInterface>` в EDT `Form.form` и (при указании `context.edtSrcRoot`)
 * обнаруживает доступные команды и группы команд конфигурации.
 */
export async function parseCommandInterface(
	formXml: string,
	context?: ParseCommandInterfaceContext
): Promise<CommandInterfaceDto> {
	const parsed = parseSectionsRaw(formXml);
	const includeAvailable = context?.includeAvailableCommands !== false;
	let discovered: DiscoveredMetadata | undefined;
	if (context?.commandsSnapshot) {
		discovered = discoveredFromCommandsSnapshot(context.commandsSnapshot);
	} else if (includeAvailable && context?.edtSrcRoot) {
		discovered = await discoverMetadataFromEdtRootCached(context.edtSrcRoot);
	}
	const formCommands = extractFormCommandsFromXml(formXml);
	const formCommandTitles = new Map(formCommands.map((c) => [c.command, c.title]));
	const groupTitles = discovered?.groupTitles ?? new Map<string, string>();
	const customGroups = discovered?.customGroups ?? [];

	const toDtoItems = (section: CommandInterfaceSection, records: readonly ParsedXmlRecord[]): CommandInterfaceItemDto[] => {
		return records.map((rec, idx) => {
			const disc = discovered?.commandByRef.get(rec.command);
			const hasExplicitGroup = Boolean(rec.rawGroup);
			const group = rec.rawGroup ? normalizeGroupId(rec.rawGroup) : inferDefaultGroup(section, rec.command, disc?.defaultGroup);
			const autoPosition = !hasExplicitGroup && rec.index === undefined;
			return {
				id: `${section}:${idx}`,
				section,
				command: rec.command,
				presentation: resolveCommandPresentation(rec.command, discovered, formCommandTitles),
				type: rec.type,
				...(rec.commandParameter !== undefined ? { commandParameter: rec.commandParameter } : {}),
				group,
				groupTitle: resolveCommandInterfaceGroupTitle(group, groupTitles),
				hasExplicitGroup,
				...(rec.index !== undefined ? { index: rec.index } : {}),
				autoPosition,
				autoVisibility: rec.autoVisibility,
				userVisibleCommon: rec.userVisibleCommon,
				userVisibleFor: rec.userVisibleFor,
				rawIndexInSection: idx,
			};
		});
	};

	const navigationPanel = toDtoItems('navigationPanel', parsed.navRecords);
	const commandBar = toDtoItems('commandBar', parsed.barRecords);

	const addedCommandSet = new Set<string>([
		...navigationPanel.map((i) => i.command),
		...commandBar.map((i) => i.command),
	]);

	const xmlAttributes = extractFormAttributesFromXml(formXml);
	const effectiveAttributes =
		context?.attributes && context.attributes.length > 0 ? context.attributes : xmlAttributes;
	const typeToParam = buildComparableTypeMap(effectiveAttributes);
	const ownerObject = deriveOwnerObjectFromMdoPath(context?.mdoPath);

	const availableCommands: AvailableCommandDto[] = [];
	const seenAvailable = new Set<string>();

	for (const fc of formCommands) {
		seenAvailable.add(fc.command);
		availableCommands.push({
			command: fc.command,
			name: fc.name,
			title: fc.title,
			sourceKind: 'FormCommand',
			defaultGroup: 'FormCommandBarImportant',
			suggestedSection: 'commandBar',
			parameterTypes: [],
			alreadyAdded: addedCommandSet.has(fc.command),
		});
	}

	if (includeAvailable && discovered) {
		for (const cmd of discovered.commands) {
			if (seenAvailable.has(cmd.command)) {
				continue;
			}
			seenAvailable.add(cmd.command);
			let recommendedParameter: string | undefined;
			for (const pt of cmd.parameterTypes) {
				const matched = typeToParam.get(pt);
				if (matched) {
					recommendedParameter = matched;
					break;
				}
			}
			availableCommands.push({
				command: cmd.command,
				name: cmd.name,
				title: cmd.title,
				sourceKind: cmd.sourceKind,
				...(cmd.ownerObject ? { ownerObject: cmd.ownerObject } : {}),
				...(cmd.ownerTitle ? { ownerTitle: cmd.ownerTitle } : {}),
				...(cmd.defaultGroup ? { defaultGroup: cmd.defaultGroup } : {}),
				suggestedSection: cmd.suggestedSection,
				parameterTypes: cmd.parameterTypes,
				...(recommendedParameter ? { recommendedParameter } : {}),
				alreadyAdded: addedCommandSet.has(cmd.command),
			});
		}
	}

	availableCommands.sort((a, b) => {
		const aScore = (a.recommendedParameter ? 4 : 0) + (ownerObject && a.ownerObject === ownerObject ? 2 : 0) + (a.sourceKind === 'CommonCommand' ? 1 : 0);
		const bScore = (b.recommendedParameter ? 4 : 0) + (ownerObject && b.ownerObject === ownerObject ? 2 : 0) + (b.sourceKind === 'CommonCommand' ? 1 : 0);
		if (aScore !== bScore) {
			return bScore - aScore;
		}
		return a.title.localeCompare(b.title, 'ru');
	});

	return {
		hasCommandInterfaceElement: parsed.hasCommandInterfaceElement,
		navigationPanel,
		commandBar,
		navigationGroups: buildSectionGroups('navigationPanel', navigationPanel, customGroups, groupTitles),
		commandBarGroups: buildSectionGroups('commandBar', commandBar, customGroups, groupTitles),
		customGroups: customGroups.map((g) => ({ id: g.id, title: g.title, section: g.section })),
		availableCommands,
	};
}

function resolveTargetRecordIndex(
	section: CommandInterfaceSection,
	records: readonly ParsedXmlRecord[],
	target: CommandInterfaceTarget
): number {
	if (typeof target === 'number') {
		return target >= 0 && target < records.length ? target : -1;
	}
	const trimmed = target.trim();
	const prefix = `${section}:`;
	if (trimmed.startsWith(prefix)) {
		const idxStr = trimmed.slice(prefix.length);
		if (/^\d+$/.test(idxStr)) {
			const idx = Number.parseInt(idxStr, 10);
			return idx >= 0 && idx < records.length ? idx : -1;
		}
	}
	if (/^\d+$/.test(trimmed)) {
		const idx = Number.parseInt(trimmed, 10);
		return idx >= 0 && idx < records.length ? idx : -1;
	}
	return records.findIndex((r) => r.command === target || r.command === trimmed);
}

interface RecordDraft {
	command: string;
	type?: CommandInterfaceItemType;
	commandParameter?: string;
	group?: string;
	index?: number;
	userVisible?: {
		common: boolean;
		preservedForBlocks: string[];
	};
	extraUnknownLines: string[];
}

const KNOWN_RECORD_TAGS = new Set([
	'command',
	'type',
	'commandParameter',
	'group',
	'index',
	'userVisible',
	'defaultVisible',
]);

function extractUnknownChildLines(rawRecordXml: string): string[] {
	const masked = maskCommentsAndCdata(rawRecordXml);
	const openEnd = rawRecordXml.indexOf('>');
	const closeStart = rawRecordXml.lastIndexOf('</cmiFragmentRecord>');
	if (openEnd === -1 || closeStart === -1 || closeStart <= openEnd) {
		return [];
	}
	const innerRaw = rawRecordXml.slice(openEnd + 1, closeStart);
	const innerMasked = masked.slice(openEnd + 1, closeStart);
	const unknown: string[] = [];

	const openRe = /<([A-Za-z_][A-Za-z0-9_:-]*)\b[^>]*>/g;
	let pos = 0;
	while (pos < innerMasked.length) {
		openRe.lastIndex = pos;
		const m = openRe.exec(innerMasked);
		if (!m) {
			break;
		}
		if (m[0].startsWith('</')) {
			pos = m.index + m[0].length;
			continue;
		}
		const tagName = m[1];
		const range = findBalancedTagRange(innerMasked, tagName, m.index, innerMasked.length);
		if (!range) {
			pos = m.index + m[0].length;
			continue;
		}
		if (!KNOWN_RECORD_TAGS.has(tagName)) {
			unknown.push(innerRaw.slice(range.start, range.end).trim());
		}
		pos = range.end;
	}
	return unknown;
}

function recordToDraft(rec: ParsedXmlRecord): RecordDraft {
	const draft: RecordDraft = {
		command: rec.command,
		type: rec.explicitType,
		commandParameter: rec.commandParameter,
		group: rec.rawGroup,
		index: rec.index,
		extraUnknownLines: extractUnknownChildLines(rec.rawXml),
	};
	if (rec.userVisibleRange) {
		draft.userVisible = {
			common: rec.userVisibleCommon,
			preservedForBlocks: [...rec.preservedForBlocks],
		};
	} else if (rec.hasDefaultVisible && rec.defaultVisibleValue !== undefined) {
		draft.userVisible = {
			common: rec.defaultVisibleValue,
			preservedForBlocks: [],
		};
	}
	return draft;
}

function serializeRecordDraft(draft: RecordDraft, indent: string, eol: string): string {
	const childIndent = `${indent}  `;
	const innerIndent = `${childIndent}  `;
	const lines: string[] = [`${indent}<cmiFragmentRecord>`];
	lines.push(`${childIndent}<command>${escapeXml(draft.command)}</command>`);
	if (draft.type) {
		lines.push(`${childIndent}<type>${draft.type}</type>`);
	}
	if (draft.commandParameter !== undefined && draft.commandParameter.trim() !== '') {
		lines.push(`${childIndent}<commandParameter>${escapeXml(draft.commandParameter.trim())}</commandParameter>`);
	}
	if (draft.group !== undefined && draft.group.trim() !== '') {
		lines.push(`${childIndent}<group>${escapeXml(draft.group.trim())}</group>`);
	}
	if (draft.index !== undefined) {
		lines.push(`${childIndent}<index>${draft.index}</index>`);
	}
	if (draft.userVisible) {
		lines.push(`${childIndent}<userVisible>`);
		lines.push(`${innerIndent}<common>${draft.userVisible.common ? 'true' : 'false'}</common>`);
		for (const fb of draft.userVisible.preservedForBlocks) {
			const reindented = fb
				.trim()
				.split(/\r?\n/)
				.map((l) => `${innerIndent}${l.trimStart()}`)
				.join(eol);
			lines.push(reindented);
		}
		lines.push(`${childIndent}</userVisible>`);
	}
	for (const extra of draft.extraUnknownLines) {
		const reindented = extra
			.split(/\r?\n/)
			.map((l) => `${childIndent}${l.trimStart()}`)
			.join(eol);
		lines.push(reindented);
	}
	lines.push(`${indent}</cmiFragmentRecord>`);
	return lines.join(eol);
}

function getEffectiveDraftGroup(section: CommandInterfaceSection, draft: RecordDraft): string {
	if (draft.group) {
		return normalizeGroupId(draft.group);
	}
	return inferDefaultGroup(section, draft.command);
}

function reindexGroupDrafts(section: CommandInterfaceSection, drafts: RecordDraft[], targetGroup: string): void {
	const canonicalTarget = normalizeGroupId(targetGroup);
	const inGroup: Array<{ draft: RecordDraft; origPos: number }> = [];
	for (let i = 0; i < drafts.length; i += 1) {
		if (getEffectiveDraftGroup(section, drafts[i]) === canonicalTarget && drafts[i].index !== undefined) {
			inGroup.push({ draft: drafts[i], origPos: i });
		}
	}
	if (inGroup.length === 0) {
		return;
	}
	inGroup.sort((a, b) => {
		if (a.draft.index! !== b.draft.index!) {
			return a.draft.index! - b.draft.index!;
		}
		return a.origPos - b.origPos;
	});
	for (let i = 0; i < inGroup.length; i += 1) {
		inGroup[i].draft.index = i;
	}
}

function replaceSectionXml(
	formXml: string,
	section: CommandInterfaceSection,
	drafts: readonly RecordDraft[]
): string {
	const eol = detectEol(formXml);
	const masked = maskCommentsAndCdata(formXml);
	const ciRange = findTopLevelCommandInterfaceRange(masked);

	if (!ciRange) {
		const rootOpen = /<form:Form\b[^>]*>/.exec(masked);
		const searchFrom = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
		const rootClose = masked.lastIndexOf('</form:Form>');
		const searchEnd = rootClose !== -1 ? rootClose : masked.length;

		let insertAt = -1;
		let baseIndent = '  ';
		const extRange = findAllChildRanges(masked, 'extInfo', searchFrom, searchEnd).pop();
		if (extRange) {
			const topExt = findBalancedTagRange(masked, 'extInfo', Math.max(searchFrom, searchEnd - 1500), searchEnd);
			const targetPos = topExt ? topExt.start : extRange.start;
			const lineStart = formXml.lastIndexOf('\n', targetPos) + 1;
			baseIndent = detectLineIndent(formXml, targetPos) || '  ';
			insertAt = lineStart;
		} else if (rootClose !== -1) {
			const lineStart = formXml.lastIndexOf('\n', rootClose) + 1;
			insertAt = lineStart;
		} else {
			throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
		}

		const secIndent = `${baseIndent}  `;
		const recIndent = `${secIndent}  `;
		const serializedRecords = drafts.map((d) => serializeRecordDraft(d, recIndent, eol)).join(eol);
		const navBlock =
			section === 'navigationPanel' && drafts.length > 0
				? `${secIndent}<navigationPanel>${eol}${serializedRecords}${eol}${secIndent}</navigationPanel>`
				: `${secIndent}<navigationPanel/>`;
		const barBlock =
			section === 'commandBar' && drafts.length > 0
				? `${secIndent}<commandBar>${eol}${serializedRecords}${eol}${secIndent}</commandBar>`
				: `${secIndent}<commandBar/>`;
		const ciBlock = `${baseIndent}<commandInterface>${eol}${navBlock}${eol}${barBlock}${eol}${baseIndent}</commandInterface>${eol}`;
		return formXml.slice(0, insertAt) + ciBlock + formXml.slice(insertAt);
	}

	if (ciRange.selfClosing) {
		const baseIndent = detectLineIndent(formXml, ciRange.start) || '  ';
		const secIndent = `${baseIndent}  `;
		const recIndent = `${secIndent}  `;
		const serializedRecords = drafts.map((d) => serializeRecordDraft(d, recIndent, eol)).join(eol);
		const navBlock =
			section === 'navigationPanel' && drafts.length > 0
				? `${secIndent}<navigationPanel>${eol}${serializedRecords}${eol}${secIndent}</navigationPanel>`
				: `${secIndent}<navigationPanel/>`;
		const barBlock =
			section === 'commandBar' && drafts.length > 0
				? `${secIndent}<commandBar>${eol}${serializedRecords}${eol}${secIndent}</commandBar>`
				: `${secIndent}<commandBar/>`;
		const replacement = `<commandInterface>${eol}${navBlock}${eol}${barBlock}${eol}${baseIndent}</commandInterface>`;
		return formXml.slice(0, ciRange.start) + replacement + formXml.slice(ciRange.end);
	}

	const ciIndent = detectLineIndent(formXml, ciRange.start) || '  ';
	const secRange = findBalancedTagRange(masked, section, ciRange.innerStart, ciRange.innerEnd);
	const secIndent = secRange ? detectLineIndent(formXml, secRange.start) || `${ciIndent}  ` : `${ciIndent}  `;
	const recIndent = `${secIndent}  `;

	const newSectionXml =
		drafts.length === 0
			? `<${section}/>`
			: `<${section}>${eol}${drafts.map((d) => serializeRecordDraft(d, recIndent, eol)).join(eol)}${eol}${secIndent}</${section}>`;

	if (secRange) {
		return formXml.slice(0, secRange.start) + newSectionXml + formXml.slice(secRange.end);
	}

	if (section === 'navigationPanel') {
		const barRange = findBalancedTagRange(masked, 'commandBar', ciRange.innerStart, ciRange.innerEnd);
		if (barRange) {
			const lineStart = formXml.lastIndexOf('\n', barRange.start) + 1;
			return formXml.slice(0, lineStart) + `${secIndent}${newSectionXml}${eol}` + formXml.slice(lineStart);
		}
	}
	const closeLineStart = formXml.lastIndexOf('\n', ciRange.innerEnd) + 1;
	return formXml.slice(0, closeLineStart) + `${secIndent}${newSectionXml}${eol}` + formXml.slice(closeLineStart);
}

/**
 * Применяет мутацию командного интерфейса (`<commandInterface>`) к тексту `Form.form`.
 * Для EDT всегда записывает `<userVisible>` (удаляя legacy `<defaultVisible>` при правке записи),
 * сохраняет `<for><role>...</role><value>...</value></for>` и пересчитывает смежные `<index>`.
 */
export function applyCommandInterfaceMutation(
	formXml: string,
	op: CommandInterfaceMutation
): { readonly xml: string; readonly changed: boolean } {
	const parsed = parseSectionsRaw(formXml);
	const rawRecords = op.section === 'navigationPanel' ? parsed.navRecords : parsed.barRecords;

	if (op.op === 'add') {
		const cmd = op.command.trim();
		if (!cmd) {
			return { xml: formXml, changed: false };
		}
		const drafts = rawRecords.map(recordToDraft);
		const itemType: CommandInterfaceItemType = op.type ?? 'Added';
		const targetGroup = op.group?.trim() || inferDefaultGroup(op.section, cmd);

		const indexedInGroup = drafts
			.map((d, pos) => ({ d, pos }))
			.filter((e) => getEffectiveDraftGroup(op.section, e.d) === normalizeGroupId(targetGroup) && e.d.index !== undefined);

		indexedInGroup.sort((a, b) => {
			if (a.d.index! !== b.d.index!) {
				return a.d.index! - b.d.index!;
			}
			return a.pos - b.pos;
		});

		const clampedIndex =
			op.index !== undefined
				? Math.max(0, Math.min(op.index, indexedInGroup.length))
				: indexedInGroup.length;

		for (let i = 0; i < indexedInGroup.length; i += 1) {
			indexedInGroup[i].d.index = i >= clampedIndex ? i + 1 : i;
		}

		const newDraft: RecordDraft = {
			command: cmd,
			...(itemType === 'Added' ? { type: 'Added' as const } : {}),
			...(op.commandParameter?.trim() ? { commandParameter: op.commandParameter.trim() } : {}),
			group: targetGroup,
			index: clampedIndex,
			...(itemType === 'Auto' && op.autoVisibility === true
				? {}
				: {
						userVisible: {
							common: op.visible ?? true,
							preservedForBlocks: [],
						},
					}),
			extraUnknownLines: [],
		};

		if (clampedIndex < indexedInGroup.length) {
			const anchorPos = indexedInGroup[clampedIndex].pos;
			drafts.splice(anchorPos, 0, newDraft);
		} else {
			drafts.push(newDraft);
		}

		reindexGroupDrafts(op.section, drafts, targetGroup);
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	const targetIdx = resolveTargetRecordIndex(op.section, rawRecords, op.target);
	if (targetIdx === -1) {
		return { xml: formXml, changed: false };
	}

	const drafts = rawRecords.map(recordToDraft);
	const targetDraft = drafts[targetIdx];

	if (op.op === 'remove') {
		const oldGroup = getEffectiveDraftGroup(op.section, targetDraft);
		drafts.splice(targetIdx, 1);
		reindexGroupDrafts(op.section, drafts, oldGroup);
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'setVisibility') {
		const targetRec = rawRecords[targetIdx];
		const alreadyExactEdt =
			targetRec.userVisibleRange !== undefined &&
			!targetRec.userVisibleRange.selfClosing &&
			!targetRec.hasDefaultVisible &&
			targetRec.userVisibleCommon === op.visible;
		if (alreadyExactEdt) {
			return { xml: formXml, changed: false };
		}
		targetDraft.userVisible = {
			common: op.visible,
			preservedForBlocks: targetDraft.userVisible?.preservedForBlocks ?? [],
		};
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'setAutoVisibility') {
		if (op.autoVisibility) {
			if (targetDraft.type === 'Added') {
				return { xml: formXml, changed: false };
			}
			if (!targetDraft.userVisible) {
				return { xml: formXml, changed: false };
			}
			delete targetDraft.userVisible;
		} else {
			if (targetDraft.userVisible && !rawRecords[targetIdx].hasDefaultVisible) {
				return { xml: formXml, changed: false };
			}
			targetDraft.userVisible = {
				common: targetDraft.userVisible?.common ?? true,
				preservedForBlocks: targetDraft.userVisible?.preservedForBlocks ?? [],
			};
		}
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'setGroup') {
		const nextGroup = op.group.trim();
		if (!nextGroup) {
			return { xml: formXml, changed: false };
		}
		const oldGroup = getEffectiveDraftGroup(op.section, targetDraft);
		if (targetDraft.group === nextGroup && oldGroup === normalizeGroupId(nextGroup)) {
			return { xml: formXml, changed: false };
		}
		targetDraft.group = nextGroup;
		const canonicalNext = normalizeGroupId(nextGroup);
		let maxIdx = -1;
		let countNext = 0;
		for (let i = 0; i < drafts.length; i += 1) {
			if (i === targetIdx) {
				continue;
			}
			if (getEffectiveDraftGroup(op.section, drafts[i]) === canonicalNext) {
				countNext += 1;
				if (drafts[i].index !== undefined) {
					maxIdx = Math.max(maxIdx, drafts[i].index!);
				}
			}
		}
		targetDraft.index = maxIdx >= 0 ? maxIdx + 1 : countNext;
		reindexGroupDrafts(op.section, drafts, oldGroup);
		reindexGroupDrafts(op.section, drafts, nextGroup);
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'setAutoPosition') {
		if (op.autoPosition) {
			if (targetDraft.type === 'Added') {
				return { xml: formXml, changed: false };
			}
			if (targetDraft.group === undefined && targetDraft.index === undefined) {
				return { xml: formXml, changed: false };
			}
			const oldGroup = getEffectiveDraftGroup(op.section, targetDraft);
			delete targetDraft.group;
			delete targetDraft.index;
			reindexGroupDrafts(op.section, drafts, oldGroup);
		} else {
			if (targetDraft.group !== undefined && targetDraft.index !== undefined) {
				return { xml: formXml, changed: false };
			}
			const groupToUse =
				op.group?.trim() ||
				targetDraft.group ||
				getEffectiveDraftGroup(op.section, targetDraft);
			targetDraft.group = groupToUse;
			const canonical = normalizeGroupId(groupToUse);
			let count = 0;
			for (let i = 0; i < drafts.length; i += 1) {
				if (
					i !== targetIdx &&
					getEffectiveDraftGroup(op.section, drafts[i]) === canonical &&
					drafts[i].index !== undefined
				) {
					count += 1;
				}
			}
			targetDraft.index = count;
			reindexGroupDrafts(op.section, drafts, groupToUse);
		}
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'setCommandParameter') {
		const nextParam = op.commandParameter?.trim() || undefined;
		if (targetDraft.commandParameter === nextParam) {
			return { xml: formXml, changed: false };
		}
		if (nextParam === undefined) {
			delete targetDraft.commandParameter;
		} else {
			targetDraft.commandParameter = nextParam;
		}
		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	if (op.op === 'move') {
		const groupId = getEffectiveDraftGroup(op.section, targetDraft);
		const groupSlots: number[] = [];
		const groupEntries: Array<{ draft: RecordDraft; slot: number }> = [];
		for (let i = 0; i < drafts.length; i += 1) {
			if (getEffectiveDraftGroup(op.section, drafts[i]) === groupId) {
				groupSlots.push(i);
				groupEntries.push({ draft: drafts[i], slot: i });
			}
		}
		if (groupEntries.length < 2) {
			return { xml: formXml, changed: false };
		}

		groupEntries.sort((a, b) => {
			const aHas = a.draft.index !== undefined;
			const bHas = b.draft.index !== undefined;
			if (aHas && bHas) {
				if (a.draft.index! !== b.draft.index!) {
					return a.draft.index! - b.draft.index!;
				}
				return a.slot - b.slot;
			}
			if (aHas !== bHas) {
				return aHas ? -1 : 1;
			}
			return a.slot - b.slot;
		});

		const curPos = groupEntries.findIndex((e) => e.slot === targetIdx);
		if (curPos === -1) {
			return { xml: formXml, changed: false };
		}
		const nextPos = op.direction === 'up' ? curPos - 1 : curPos + 1;
		if (nextPos < 0 || nextPos >= groupEntries.length) {
			return { xml: formXml, changed: false };
		}

		const swapped = groupEntries[curPos];
		groupEntries[curPos] = groupEntries[nextPos];
		groupEntries[nextPos] = swapped;

		for (let i = 0; i < groupEntries.length; i += 1) {
			const d = groupEntries[i].draft;
			if (!d.group) {
				d.group = groupId;
			}
			d.index = i;
			drafts[groupSlots[i]] = d;
		}

		const nextXml = replaceSectionXml(formXml, op.section, drafts);
		return { xml: nextXml, changed: nextXml !== formXml };
	}

	return { xml: formXml, changed: false };
}
