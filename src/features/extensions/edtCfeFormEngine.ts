/**
 * Движок работы с формами CFE-расширений в формате 1C:EDT (`Form.form` + `BaseForm/Form.form` + `Module.bsl`).
 *
 * Обеспечивает:
 * - Точное определение заимствованных CFE-форм (без ложных срабатываний на собственные формы расширения);
 * - Поиск и разрешение базовой формы (`BaseForm/Form.form` или родительская конфигурация в workspace);
 * - Сравнение состава и свойств (diff-движок `CfeFormDiffDto` для элементов, реквизитов, команд, параметров, событий);
 * - Мутации заимствования (`borrowEntity`), сброса (`resetEntity`), удаления из расширения (`unadoptEntity`);
 * - Синхронное редактирование `<callType>` (`Before` | `After` | `Override` | `ChangeAndValidate`) в `Form.form` и `Module.bsl`.
 *
 * Модуль не зависит от `vscode` и внешних Java-утилит, полностью тестируется в Node.
 * @module edtCfeFormEngine
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import {
	parseBslMethods,
	parseExtensionConfigurationMdo,
	type EdtExtensionInfo,
} from './cfeAdoptCore';
import {
	insertBslHandlerInRegion,
	selectFormHandlerRegion,
	type BslCfeCallType,
} from '../metadata/bslRegionInserter';
import {
	defaultEventHandlerName,
	getEventSpec,
	isFormExtInfoEvent,
	isItemExtInfoEvent,
} from '../metadata/formEventSpec';
import { expandSelfClosingExtInfo } from '../metadata/edtFormEventMutator';

export type CfeEntityState =
	| 'base-unadopted'
	| 'adopted-unchanged'
	| 'adopted-modified'
	| 'extension-own';

export type CfeCallType = 'Before' | 'After' | 'Override' | 'ChangeAndValidate';

export type CfeEntityKind = 'item' | 'attribute' | 'command' | 'parameter' | 'event';

export interface CfeExtensionMetaSummary {
	readonly name: string;
	readonly prefix?: string;
	readonly purpose?: string;
	readonly srcRoot: string;
	readonly configurationMdoPath: string;
}

export interface CfeExtensionDetectionResult {
	readonly isExtensionForm: boolean;
	readonly objectBelonging: 'Adopted' | 'Own';
	readonly detectionReason?: 'baseFormFile' | 'baseFormXmlTag' | 'mdoFormAdopted';
	readonly baseFormPath?: string;
	readonly baseFormSource?: 'BaseForm' | 'ParentConfig';
	readonly baseConditionalAppearancePath?: string;
	readonly extensionInfo?: CfeExtensionMetaSummary;
	readonly objectKind?: string;
	readonly objectName?: string;
	readonly formName?: string;
	readonly objectMdoPath?: string;
}

export interface CfeDiffEntry {
	readonly kind: CfeEntityKind;
	readonly name: string;
	readonly id?: string;
	readonly cfeState: CfeEntityState;
	readonly userChangedProperties?: readonly string[];
	readonly changedProperties?: readonly string[];
	readonly baseProperties?: Readonly<Record<string, string>>;
	readonly callType?: CfeCallType | string;
	readonly handler?: string;
	readonly targetName?: string;
}

export interface CfeBaseItemSummary {
	readonly name: string;
	readonly id?: string;
	readonly itemType?: string;
	readonly xsiType?: string;
	readonly parentName?: string;
	readonly dataPath?: string;
	readonly title?: string;
}

export interface CfeBaseAttributeSummary {
	readonly name: string;
	readonly id?: string;
	readonly title?: string;
	readonly types: readonly string[];
	readonly main?: boolean;
}

export interface CfeBaseCommandSummary {
	readonly name: string;
	readonly id?: number;
	readonly title?: string;
	readonly action?: string;
}

export interface CfeBaseParameterSummary {
	readonly name: string;
	readonly types: readonly string[];
	readonly key?: boolean;
}

export interface CfeBaseEventSummary {
	readonly targetName: string;
	readonly event: string;
	readonly handler: string;
	readonly callType?: string;
}

export interface CfeFormDiffDto {
	readonly isExtensionForm: boolean;
	readonly baseFormPath?: string;
	readonly items: Readonly<Record<string, CfeDiffEntry>>;
	readonly itemsById: Readonly<Record<string, CfeDiffEntry>>;
	readonly attributes: Readonly<Record<string, CfeDiffEntry>>;
	readonly commands: Readonly<Record<string, CfeDiffEntry>>;
	readonly parameters: Readonly<Record<string, CfeDiffEntry>>;
	readonly events: Readonly<Record<string, CfeDiffEntry>>;
	readonly eventEntries: readonly CfeDiffEntry[];
	readonly baseOnlyItems: readonly CfeBaseItemSummary[];
	readonly baseOnlyAttributes: readonly CfeBaseAttributeSummary[];
	readonly baseOnlyCommands: readonly CfeBaseCommandSummary[];
	readonly baseOnlyParameters: readonly CfeBaseParameterSummary[];
	readonly baseOnlyEvents: readonly CfeBaseEventSummary[];
	readonly counters: {
		readonly adopted: number;
		readonly modified: number;
		readonly own: number;
		readonly baseUnadopted: number;
	};
}

export interface BorrowCfeEntityOptions {
	readonly mdoPath?: string;
	readonly formName?: string;
	readonly ensureMdoAdopted?: boolean;
}

export interface UnadoptCfeEntityOptions {
	readonly baseFormXml?: string;
	readonly force?: boolean;
}

export interface SetCfeCallTypeOptions {
	readonly formXml: string;
	readonly moduleBslText: string;
	readonly entityKind: 'event' | 'command';
	readonly targetName: string;
	readonly eventOrAction: string;
	readonly callType: CfeCallType;
	readonly handlerName?: string;
	readonly baseHandlerName?: string;
	readonly namePrefix?: string;
}

export interface SetCfeCallTypeResult {
	readonly formXml: string;
	readonly moduleBslText: string;
	readonly handlerName: string;
	readonly baseHandlerName: string;
	readonly createdStub: boolean;
	readonly formChanged: boolean;
	readonly bslChanged: boolean;
}

interface EdtFormLocation {
	readonly formPath: string;
	readonly formDir: string;
	readonly srcRoot: string;
	readonly collectionDir: string;
	readonly objectKind: string;
	readonly objectName: string;
	readonly formName: string;
	readonly objectMdoPath: string;
	readonly configurationMdoPath: string;
	readonly relativeFromSrc: string;
}

const COLLECTION_TO_KIND: Readonly<Record<string, string>> = {
	Catalogs: 'Catalog',
	Documents: 'Document',
	DataProcessors: 'DataProcessor',
	Reports: 'Report',
	InformationRegisters: 'InformationRegister',
	AccumulationRegisters: 'AccumulationRegister',
	AccountingRegisters: 'AccountingRegister',
	CalculationRegisters: 'CalculationRegister',
	ChartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartsOfAccounts: 'ChartOfAccounts',
	ChartsOfCalculationTypes: 'ChartOfCalculationTypes',
	BusinessProcesses: 'BusinessProcess',
	Tasks: 'Task',
	ExchangePlans: 'ExchangePlan',
	DocumentJournals: 'DocumentJournal',
	Enums: 'Enum',
	FilterCriteria: 'FilterCriterion',
	SettingsStorages: 'SettingsStorage',
	CommonForms: 'CommonForm',
	ExternalDataSources: 'ExternalDataSource',
};

const AUX_ITEM_TAGS = new Set([
	'autoCommandBar',
	'contextMenu',
	'extendedTooltip',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
]);

const SKIP_DIRS = new Set([
	'.git',
	'node_modules',
	'build',
	'out',
	'.metadata',
	'backups',
	'dist',
	'target',
]);

const CFE_CALL_TYPE_TO_RU: Readonly<Record<CfeCallType, string>> = {
	Before: 'Перед',
	After: 'После',
	Override: 'Вместо',
	ChangeAndValidate: 'ИзменениеИКонтроль',
};

const INTERCEPT_ANNOTATION_LINE_RE =
	/^(\s*)&(Перед|После|Вместо|ИзменениеИКонтроль|Before|After|Around|Instead|ChangeAndValidate)\s*(?:\(\s*"([^"]*)"\s*\))?\s*(\/\/.*)?$/i;
const DIRECTIVE_LINE_RE =
	/^\s*&(НаКлиентеНаСервереБезКонтекста|НаКлиентеНаСервере|НаСервереБезКонтекста|НаКлиенте|НаСервере|AtClientAtServerNoContext|AtClientAtServer|AtServerNoContext|AtClient|AtServer)(?=\s*(?:\/\/.*)?$)/i;

const ORDERED_XML_PARSER = new XMLParser({
	preserveOrder: true,
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	trimValues: true,
	commentPropName: '#comment',
});

type OrderedXmlNode = Record<string, unknown>;

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fileExists(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

function detectEol(text: string): '\r\n' | '\n' {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function ensureNamespace(formXml: string, prefix: string, uri: string): string {
	if (formXml.includes(`xmlns:${prefix}=`)) {
		return formXml;
	}
	return formXml.replace(/<form:Form\b([^>]*)>/, `<form:Form$1 xmlns:${prefix}="${uri}">`);
}

function resolveEdtFormLocation(formPath: string): EdtFormLocation | undefined {
	if (!formPath) {
		return undefined;
	}
	const resolved = path.resolve(formPath);
	const formDir = path.dirname(resolved);
	const parsed = path.parse(resolved);
	const parts = resolved.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);

	let srcIdx = -1;
	for (let i = parts.length - 2; i >= 0; i -= 1) {
		if (parts[i].toLowerCase() === 'src' && COLLECTION_TO_KIND[parts[i + 1]]) {
			srcIdx = i;
			break;
		}
	}
	if (srcIdx === -1) {
		return undefined;
	}

	const srcRoot = path.join(parsed.root, ...parts.slice(0, srcIdx + 1));
	const collectionDir = parts[srcIdx + 1];
	const objectKind = COLLECTION_TO_KIND[collectionDir];
	const rest = parts.slice(srcIdx + 2);
	const configurationMdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');

	if (collectionDir === 'CommonForms' && rest.length === 2 && rest[1].toLowerCase() === 'form.form') {
		const objectName = rest[0];
		return {
			formPath: resolved,
			formDir,
			srcRoot,
			collectionDir,
			objectKind,
			objectName,
			formName: objectName,
			objectMdoPath: path.join(srcRoot, collectionDir, objectName, `${objectName}.mdo`),
			configurationMdoPath,
			relativeFromSrc: path.join(collectionDir, objectName, 'Form.form'),
		};
	}

	if (rest.length === 4 && rest[1] === 'Forms' && rest[3].toLowerCase() === 'form.form') {
		const objectName = rest[0];
		const formName = rest[2];
		return {
			formPath: resolved,
			formDir,
			srcRoot,
			collectionDir,
			objectKind,
			objectName,
			formName,
			objectMdoPath: path.join(srcRoot, collectionDir, objectName, `${objectName}.mdo`),
			configurationMdoPath,
			relativeFromSrc: path.join(collectionDir, objectName, 'Forms', formName, 'Form.form'),
		};
	}

	return undefined;
}

/**
 * Проверяет, объявлена ли форма в `.mdo` объекта-владельца как заимствованная (`objectBelonging=Adopted`).
 * Никогда не возвращает `true` для собственных форм расширения (даже если само расширение имеет `<configurationExtensionPurpose>`).
 */
export function isFormAdoptedInMdoXml(
	mdoXml: string,
	formName: string,
	objectKind?: string
): boolean {
	if (!mdoXml || !mdoXml.trim()) {
		return false;
	}
	if (objectKind === 'CommonForm') {
		const withoutChildren = mdoXml.split(/<(?:attributes|forms|commands|templates|tabularSections)\b/i)[0] ?? mdoXml;
		return /<objectBelonging\b[^>]*>\s*Adopted\s*<\/objectBelonging>/i.test(withoutChildren);
	}
	const formBlocks = mdoXml.match(/<forms\b[^>]*>[\s\S]*?<\/forms>/gi) ?? [];
	for (const block of formBlocks) {
		const nameMatch = /<name\b[^>]*>([^<]*)<\/name>/i.exec(block);
		if (!nameMatch) {
			continue;
		}
		if (nameMatch[1].trim().toLowerCase() !== formName.trim().toLowerCase()) {
			continue;
		}
		if (/<objectBelonging\b[^>]*>\s*Adopted\s*<\/objectBelonging>/i.test(block)) {
			return true;
		}
		if (/<extension\b[^>]*\bxsi:type="mdclassExtension:BasicFormExtension"[\s\S]*?<form>\s*Extended\s*<\/form>/i.test(block)) {
			return true;
		}
	}
	return false;
}

function hasBaseFormXmlTag(formXml: string): boolean {
	return /<(?:form:)?baseForm\b/i.test(formXml);
}

async function isNonExtensionSrcDir(candidateSrcDir: string): Promise<boolean> {
	const cfgMdo = path.join(candidateSrcDir, 'Configuration', 'Configuration.mdo');
	if (!(await fileExists(cfgMdo))) {
		return false;
	}
	try {
		const xml = await fs.readFile(cfgMdo, 'utf8');
		return parseExtensionConfigurationMdo(xml, cfgMdo) === undefined;
	} catch {
		return false;
	}
}

/**
 * Ищет базовую форму для CFE-формы:
 * 1) соседний файл `BaseForm/Form.form`;
 * 2) родительская конфигурация (`cfg/src/...`) в переданных `workspaceRoots` или соседних каталогах проекта.
 */
export async function resolveCfeBaseFormPath(
	formPath: string,
	options?: { readonly workspaceRoots?: readonly string[] }
): Promise<{
	readonly baseFormPath?: string;
	readonly baseFormSource?: 'BaseForm' | 'ParentConfig';
	readonly baseConditionalAppearancePath?: string;
}> {
	const resolvedForm = path.resolve(formPath);
	const formDir = path.dirname(resolvedForm);
	const siblingBase = path.join(formDir, 'BaseForm', 'Form.form');
	if (await fileExists(siblingBase)) {
		const baseCa = path.join(formDir, 'BaseForm', 'ConditionalAppearance.dcssca');
		return {
			baseFormPath: siblingBase,
			baseFormSource: 'BaseForm',
			baseConditionalAppearancePath: (await fileExists(baseCa)) ? baseCa : undefined,
		};
	}

	const loc = resolveEdtFormLocation(resolvedForm);
	if (!loc) {
		return {};
	}

	const candidateSrcDirs: string[] = [];
	const seenDirs = new Set<string>();
	const addCandidateSrc = (dir: string): void => {
		const norm = path.resolve(dir);
		const key = process.platform === 'win32' ? norm.toLowerCase() : norm;
		const ownKey = process.platform === 'win32' ? loc.srcRoot.toLowerCase() : loc.srcRoot;
		if (!seenDirs.has(key) && key !== ownKey) {
			seenDirs.add(key);
			candidateSrcDirs.push(norm);
		}
	};

	const searchRoots: string[] = [];
	if (options?.workspaceRoots) {
		searchRoots.push(...options.workspaceRoots);
	}
	let cursor = path.dirname(loc.srcRoot);
	for (let i = 0; i < 4; i += 1) {
		searchRoots.push(cursor);
		const parent = path.dirname(cursor);
		if (parent === cursor) {
			break;
		}
		cursor = parent;
	}

	for (const root of searchRoots) {
		if (!root) {
			continue;
		}
		addCandidateSrc(path.join(root, 'src'));
		addCandidateSrc(path.join(root, 'cfg', 'src'));
		addCandidateSrc(path.join(root, 'src', 'cf'));
		try {
			const entries = await fs.readdir(root, { withFileTypes: true });
			for (const entry of entries) {
				if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) {
					continue;
				}
				addCandidateSrc(path.join(root, entry.name, 'src'));
			}
		} catch {
			// игнорируем недоступные корни
		}
	}

	for (const srcDir of candidateSrcDirs) {
		const candidateForm = path.join(srcDir, loc.relativeFromSrc);
		if (!(await fileExists(candidateForm))) {
			continue;
		}
		if (await isNonExtensionSrcDir(srcDir)) {
			const baseCa = path.join(path.dirname(candidateForm), 'ConditionalAppearance.dcssca');
			return {
				baseFormPath: candidateForm,
				baseFormSource: 'ParentConfig',
				baseConditionalAppearancePath: (await fileExists(baseCa)) ? baseCa : undefined,
			};
		}
	}

	return {};
}

function toExtensionMetaSummary(info: EdtExtensionInfo): CfeExtensionMetaSummary {
	return {
		name: info.name,
		prefix: info.namePrefix || undefined,
		purpose: info.purpose,
		srcRoot: info.srcRoot,
		configurationMdoPath: info.configurationMdoPath,
	};
}

/**
 * Точно определяет, является ли форма заимствованной формой CFE-расширения:
 * `isExtensionForm === true` ТОЛЬКО если:
 * 1) существует `BaseForm/Form.form` рядом с `Form.form`, ИЛИ
 * 2) в тексте `Form.form` присутствует тег `<baseForm>`, ИЛИ
 * 3) в `.mdo` объекта-владельца целевая форма явно помечена `<objectBelonging>Adopted</objectBelonging>`.
 *
 * Собственные формы расширения (например, `аги_ПанельФронтШлюза`) возвращают `isExtensionForm: false`, `objectBelonging: 'Own'`,
 * при этом `extensionInfo` всё равно заполняется из `Configuration.mdo`.
 */
export async function detectCfeExtensionForm(
	formPath: string,
	options?: {
		readonly formXml?: string;
		readonly workspaceRoots?: readonly string[];
	}
): Promise<CfeExtensionDetectionResult> {
	const resolved = path.resolve(formPath);
	const loc = resolveEdtFormLocation(resolved);

	let extensionInfo: CfeExtensionMetaSummary | undefined;
	if (loc && (await fileExists(loc.configurationMdoPath))) {
		try {
			const cfgXml = await fs.readFile(loc.configurationMdoPath, 'utf8');
			const parsedExt = parseExtensionConfigurationMdo(cfgXml, loc.configurationMdoPath);
			if (parsedExt) {
				extensionInfo = toExtensionMetaSummary(parsedExt);
			}
		} catch {
			// игнорируем ошибки чтения Configuration.mdo
		}
	}

	const baseFromSiblingPath = path.join(path.dirname(resolved), 'BaseForm', 'Form.form');
	const hasSiblingBaseForm = await fileExists(baseFromSiblingPath);

	let formXml = options?.formXml;
	if (formXml === undefined && (await fileExists(resolved))) {
		try {
			formXml = await fs.readFile(resolved, 'utf8');
		} catch {
			formXml = undefined;
		}
	}

	const hasBaseFormTag = formXml !== undefined && hasBaseFormXmlTag(formXml);

	let hasMdoAdoptedForm = false;
	if (loc && (await fileExists(loc.objectMdoPath))) {
		try {
			const mdoXml = await fs.readFile(loc.objectMdoPath, 'utf8');
			hasMdoAdoptedForm = isFormAdoptedInMdoXml(mdoXml, loc.formName, loc.objectKind);
		} catch {
			hasMdoAdoptedForm = false;
		}
	}

	let detectionReason: CfeExtensionDetectionResult['detectionReason'];
	if (hasSiblingBaseForm) {
		detectionReason = 'baseFormFile';
	} else if (hasBaseFormTag) {
		detectionReason = 'baseFormXmlTag';
	} else if (hasMdoAdoptedForm) {
		detectionReason = 'mdoFormAdopted';
	}

	const isExtensionForm = Boolean(detectionReason);
	let baseFormPath: string | undefined;
	let baseFormSource: 'BaseForm' | 'ParentConfig' | undefined;
	let baseConditionalAppearancePath: string | undefined;

	if (isExtensionForm) {
		const resolvedBase = await resolveCfeBaseFormPath(resolved, {
			workspaceRoots: options?.workspaceRoots,
		});
		baseFormPath = resolvedBase.baseFormPath;
		baseFormSource = resolvedBase.baseFormSource;
		baseConditionalAppearancePath = resolvedBase.baseConditionalAppearancePath;
	}

	return {
		isExtensionForm,
		objectBelonging: isExtensionForm ? 'Adopted' : 'Own',
		detectionReason,
		baseFormPath,
		baseFormSource,
		baseConditionalAppearancePath,
		extensionInfo,
		objectKind: loc?.objectKind,
		objectName: loc?.objectName,
		formName: loc?.formName,
		objectMdoPath: loc?.objectMdoPath,
	};
}

// ---------------------------------------------------------------------------
// Разбор XML формы для точного сравнения (Diff Engine)
// ---------------------------------------------------------------------------

function nodeTagName(node: OrderedXmlNode): string | undefined {
	for (const key of Object.keys(node)) {
		if (key !== ':@' && key !== '#text' && key !== '#comment') {
			return key;
		}
	}
	return undefined;
}

function nodeChildren(node: OrderedXmlNode, tagName: string): OrderedXmlNode[] {
	const val = node[tagName];
	return Array.isArray(val) ? (val as OrderedXmlNode[]) : [];
}

function nodeAttrs(node: OrderedXmlNode): Record<string, string> {
	const raw = node[':@'];
	return raw && typeof raw === 'object' ? (raw as Record<string, string>) : {};
}

function nodeText(children: readonly OrderedXmlNode[]): string {
	let out = '';
	for (const child of children) {
		if (typeof child['#text'] === 'string' || typeof child['#text'] === 'number' || typeof child['#text'] === 'boolean') {
			out += String(child['#text']);
		}
	}
	return out.trim();
}

function findDirectChild(children: readonly OrderedXmlNode[], tagName: string): OrderedXmlNode | undefined {
	return children.find((c) => nodeTagName(c) === tagName);
}

function findDirectChildren(children: readonly OrderedXmlNode[], tagName: string): OrderedXmlNode[] {
	return children.filter((c) => nodeTagName(c) === tagName);
}

function extractLocalizedFromNode(node: OrderedXmlNode, tagName: string): string {
	const children = nodeChildren(node, tagName);
	const entries: Array<{ lang: string; value: string }> = [];
	let fallbackText = '';
	let currentLang = '';
	for (const child of children) {
		const ct = nodeTagName(child);
		if (ct === 'key') {
			currentLang = nodeText(nodeChildren(child, 'key'));
		} else if (ct === 'value') {
			const v = nodeText(nodeChildren(child, 'value'));
			entries.push({ lang: currentLang, value: v });
			currentLang = '';
		} else if (ct === 'item') {
			const itemCh = nodeChildren(child, 'item');
			const k = findDirectChild(itemCh, 'v8:lang') ?? findDirectChild(itemCh, 'lang');
			const v = findDirectChild(itemCh, 'v8:content') ?? findDirectChild(itemCh, 'content');
			const lang = k ? nodeText(nodeChildren(k, nodeTagName(k)!)) : '';
			const val = v ? nodeText(nodeChildren(v, nodeTagName(v)!)) : '';
			entries.push({ lang, value: val });
		} else if (typeof child['#text'] === 'string') {
			fallbackText = child['#text'].trim();
		}
	}
	if (entries.length === 0) {
		return fallbackText;
	}
	for (const preferred of ['ru', 'en', '']) {
		const found = entries.find((e) => e.lang.toLowerCase() === preferred);
		if (found) {
			return found.value;
		}
	}
	return entries[0].value;
}

function canonicalizeSubtree(children: readonly OrderedXmlNode[]): string {
	const parts: string[] = [];
	for (const child of children) {
		if (child['#comment'] !== undefined) {
			continue;
		}
		if (child['#text'] !== undefined) {
			const t = String(child['#text']).trim();
			if (t) {
				parts.push(t);
			}
			continue;
		}
		const tag = nodeTagName(child);
		if (!tag) {
			continue;
		}
		const attrs = nodeAttrs(child);
		const attrKeys = Object.keys(attrs).sort();
		const attrStr = attrKeys.map((k) => `${k}=${attrs[k]}`).join(' ');
		const inner = canonicalizeSubtree(nodeChildren(child, tag));
		parts.push(attrStr ? `<${tag} ${attrStr}>${inner}</${tag}>` : `<${tag}>${inner}</${tag}>`);
	}
	return parts.join('');
}

function collectUserChangedProperties(children: readonly OrderedXmlNode[]): string[] {
	const out: string[] = [];
	for (const node of findDirectChildren(children, 'userChangedProperties')) {
		const ch = nodeChildren(node, 'userChangedProperties');
		const keyNode = findDirectChild(ch, 'key');
		const valNode = findDirectChild(ch, 'value');
		if (keyNode) {
			const key = nodeText(nodeChildren(keyNode, 'key'));
			const val = valNode ? nodeText(nodeChildren(valNode, 'value')) : 'true';
			if (key && val.toLowerCase() !== 'false') {
				out.push(key);
			}
		} else {
			const txt = nodeText(ch);
			if (txt) {
				out.push(txt);
			}
		}
	}
	return out;
}

function collectHandlersFromChildren(
	children: readonly OrderedXmlNode[],
	targetName: string
): ParsedEventEntry[] {
	const out: ParsedEventEntry[] = [];
	for (const hNode of findDirectChildren(children, 'handlers')) {
		const attrs = nodeAttrs(hNode);
		const xsiType = attrs['@_xsi:type'] ?? '';
		const ch = nodeChildren(hNode, 'handlers');
		const evNode = findDirectChild(ch, 'event');
		const nameNode = findDirectChild(ch, 'name');
		const callTypeNode = findDirectChild(ch, 'callType');
		const event = evNode ? nodeText(nodeChildren(evNode, 'event')) : '';
		const handler = nameNode ? nodeText(nodeChildren(nameNode, 'name')) : '';
		const callType = callTypeNode ? nodeText(nodeChildren(callTypeNode, 'callType')) : undefined;
		if (event || handler) {
			out.push({
				targetName,
				event,
				handler,
				callType: callType || undefined,
				isExtensionHandler: xsiType === 'form:EventHandlerExtension' || Boolean(callType),
			});
		}
	}
	return out;
}

interface ParsedItemEntry {
	readonly name: string;
	readonly id?: string;
	readonly itemType?: string;
	readonly xsiType?: string;
	readonly parentName?: string;
	readonly isAux: boolean;
	readonly auxTag?: string;
	readonly dataPath?: string;
	readonly title?: string;
	readonly positionChanged: boolean;
	readonly userChangedProperties: readonly string[];
	readonly propMap: Readonly<Record<string, string>>;
	readonly directChildOrder: readonly string[];
}

interface ParsedAttributeEntry {
	readonly name: string;
	readonly id?: string;
	readonly title?: string;
	readonly types: readonly string[];
	readonly main: boolean;
	readonly adopted?: boolean;
	readonly unchanged?: boolean;
	readonly propMap: Readonly<Record<string, string>>;
}

interface ParsedCommandEntry {
	readonly name: string;
	readonly id?: number;
	readonly title?: string;
	readonly action?: string;
	readonly callType?: string;
	readonly hasExtensionActionWrapper: boolean;
	readonly adopted?: boolean;
	readonly unchanged?: boolean;
	readonly propMap: Readonly<Record<string, string>>;
}

interface ParsedParameterEntry {
	readonly name: string;
	readonly types: readonly string[];
	readonly key: boolean;
	readonly adopted?: boolean;
	readonly unchanged?: boolean;
	readonly propMap: Readonly<Record<string, string>>;
}

interface ParsedEventEntry {
	readonly targetName: string;
	readonly event: string;
	readonly handler: string;
	readonly callType?: string;
	readonly isExtensionHandler: boolean;
}

interface ParsedFormSnapshot {
	readonly rootUserChangedProperties: readonly string[];
	readonly rootPropMap: Readonly<Record<string, string>>;
	readonly items: readonly ParsedItemEntry[];
	readonly attributes: readonly ParsedAttributeEntry[];
	readonly commands: readonly ParsedCommandEntry[];
	readonly parameters: readonly ParsedParameterEntry[];
	readonly events: readonly ParsedEventEntry[];
}

const ITEM_IGNORED_DIFF_TAGS = new Set([
	'name',
	'id',
	'items',
	'autoCommandBar',
	'contextMenu',
	'extendedTooltip',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
	'handlers',
	'userChangedProperties',
	'positionChanged',
	'adopted',
	'unchanged',
	'objectBelonging',
]);

const ROOT_IGNORED_DIFF_TAGS = new Set([
	'items',
	'attributes',
	'formCommands',
	'parameters',
	'handlers',
	'autoCommandBar',
	'commandInterface',
	'conditionalAppearance',
	'baseForm',
	'userChangedProperties',
	'adopted',
	'unchanged',
]);

const ATTR_IGNORED_DIFF_TAGS = new Set([
	'name',
	'id',
	'adopted',
	'unchanged',
	'objectBelonging',
]);

const CMD_IGNORED_DIFF_TAGS = new Set([
	'name',
	'id',
	'adopted',
	'unchanged',
	'objectBelonging',
]);

const PARAM_IGNORED_DIFF_TAGS = new Set([
	'name',
	'adopted',
	'unchanged',
	'objectBelonging',
]);

function extractScalarProps(
	children: readonly OrderedXmlNode[],
	ignoredTags: ReadonlySet<string>,
	prefix = ''
): Record<string, string> {
	const map: Record<string, string> = {};
	const multiCounters: Record<string, number> = {};

	for (const child of children) {
		const tag = nodeTagName(child);
		if (!tag || ignoredTags.has(tag)) {
			continue;
		}
		const ch = nodeChildren(child, tag);
		const attrs = nodeAttrs(child);
		if (tag === 'extInfo') {
			const extXsi = attrs['@_xsi:type'] ?? '';
			if (extXsi) {
				map[`${prefix}extInfo.@type`] = extXsi;
			}
			const extInner = extractScalarProps(ch, new Set(['handlers']), `${prefix}extInfo.`);
			Object.assign(map, extInner);
			continue;
		}
		if (tag === 'title' || tag === 'toolTip' || tag === 'inputHint') {
			const val = extractLocalizedFromNode(child, tag);
			if (val !== '') {
				map[`${prefix}${tag}`] = val;
			}
			continue;
		}
		if (tag === 'dataPath') {
			const segs = findDirectChildren(ch, 'segments').map((s) => nodeText(nodeChildren(s, 'segments')));
			map[`${prefix}dataPath`] = segs.join('.');
			continue;
		}

		const canonical = canonicalizeSubtree(ch);
		const attrParts = Object.keys(attrs)
			.filter((k) => k !== '@_uuid')
			.sort()
			.map((k) => `${k}=${attrs[k]}`)
			.join(' ');
		const serialized = attrParts ? `[${attrParts}]${canonical}` : canonical;

		const key = `${prefix}${tag}`;
		if (key in map) {
			const idx = (multiCounters[key] ?? 1) + 1;
			multiCounters[key] = idx;
			map[`${key}#${idx}`] = serialized;
		} else {
			map[key] = serialized;
		}
	}
	return map;
}

function parseValueTypesFromChildren(children: readonly OrderedXmlNode[]): string[] {
	const vt = findDirectChild(children, 'valueType');
	if (!vt) {
		return [];
	}
	return findDirectChildren(nodeChildren(vt, 'valueType'), 'types').map((t) =>
		nodeText(nodeChildren(t, 'types'))
	);
}

function parseFormSnapshot(formXml: string): ParsedFormSnapshot {
	const parsedArr = ORDERED_XML_PARSER.parse(formXml) as OrderedXmlNode[];
	const formNode = parsedArr.find((n) => {
		const t = nodeTagName(n);
		return t === 'form:Form' || t === 'Form';
	});
	if (!formNode) {
		return {
			rootUserChangedProperties: [],
			rootPropMap: {},
			items: [],
			attributes: [],
			commands: [],
			parameters: [],
			events: [],
		};
	}

	const rootTag = nodeTagName(formNode)!;
	const rootChildren = nodeChildren(formNode, rootTag);
	const rootUserChangedProperties = collectUserChangedProperties(rootChildren);
	const rootPropMap = extractScalarProps(rootChildren, ROOT_IGNORED_DIFF_TAGS);

	const items: ParsedItemEntry[] = [];
	const events: ParsedEventEntry[] = [];

	events.push(...collectHandlersFromChildren(rootChildren, 'Form'));
	const rootExtInfo = findDirectChild(rootChildren, 'extInfo');
	if (rootExtInfo) {
		events.push(...collectHandlersFromChildren(nodeChildren(rootExtInfo, 'extInfo'), 'Form'));
	}

	const visitItemNode = (
		itemNode: OrderedXmlNode,
		tagName: string,
		parentName: string | undefined,
		isAux: boolean,
		auxTag: string | undefined
	): string | undefined => {
		const ch = nodeChildren(itemNode, tagName);
		const attrs = nodeAttrs(itemNode);
		const xsiType = attrs['@_xsi:type'] ?? '';
		const nameNode = findDirectChild(ch, 'name');
		const idNode = findDirectChild(ch, 'id');
		const typeNode = findDirectChild(ch, 'type');
		const posChangedNode = findDirectChild(ch, 'positionChanged');
		const name = nameNode ? nodeText(nodeChildren(nameNode, 'name')) : '';
		const id = idNode ? nodeText(nodeChildren(idNode, 'id')) : undefined;
		const itemType = typeNode ? nodeText(nodeChildren(typeNode, 'type')) : xsiType.replace(/^form:/, '');
		const title = extractLocalizedFromNode(itemNode, 'title');
		const dataPathNode = findDirectChild(ch, 'dataPath');
		const dataPath = dataPathNode
			? findDirectChildren(nodeChildren(dataPathNode, 'dataPath'), 'segments')
					.map((s) => nodeText(nodeChildren(s, 'segments')))
					.join('.')
			: undefined;
		const positionChanged = posChangedNode
			? nodeText(nodeChildren(posChangedNode, 'positionChanged')).toLowerCase() === 'true'
			: false;
		const userChangedProperties = collectUserChangedProperties(ch);
		const propMap = extractScalarProps(ch, ITEM_IGNORED_DIFF_TAGS);
		if (xsiType) {
			propMap['@xsi:type'] = xsiType;
		}

		if (name) {
			events.push(...collectHandlersFromChildren(ch, name));
			const itemExtInfo = findDirectChild(ch, 'extInfo');
			if (itemExtInfo) {
				events.push(...collectHandlersFromChildren(nodeChildren(itemExtInfo, 'extInfo'), name));
			}
		}

		const directChildOrder: string[] = [];
		for (const sub of ch) {
			const subTag = nodeTagName(sub);
			if (!subTag) {
				continue;
			}
			if (subTag === 'items') {
				const childName = visitItemNode(sub, 'items', name || parentName, false, undefined);
				if (childName) {
					directChildOrder.push(childName);
				}
			} else if (AUX_ITEM_TAGS.has(subTag)) {
				visitItemNode(sub, subTag, name || parentName, true, subTag);
			}
		}

		if (name) {
			items.push({
				name,
				id,
				itemType: itemType || undefined,
				xsiType: xsiType || undefined,
				parentName,
				isAux,
				auxTag,
				dataPath: dataPath || undefined,
				title: title || undefined,
				positionChanged,
				userChangedProperties,
				propMap,
				directChildOrder,
			});
		}
		return name || undefined;
	};

	const rootAutoCmdBar = findDirectChild(rootChildren, 'autoCommandBar');
	if (rootAutoCmdBar) {
		visitItemNode(rootAutoCmdBar, 'autoCommandBar', undefined, true, 'autoCommandBar');
	}
	for (const itemNode of findDirectChildren(rootChildren, 'items')) {
		visitItemNode(itemNode, 'items', undefined, false, undefined);
	}

	const attributes: ParsedAttributeEntry[] = [];
	for (const attrNode of findDirectChildren(rootChildren, 'attributes')) {
		const ch = nodeChildren(attrNode, 'attributes');
		const nameNode = findDirectChild(ch, 'name');
		const name = nameNode ? nodeText(nodeChildren(nameNode, 'name')) : '';
		if (!name) {
			continue;
		}
		const idNode = findDirectChild(ch, 'id');
		const mainNode = findDirectChild(ch, 'main');
		const adoptedNode = findDirectChild(ch, 'adopted');
		const unchangedNode = findDirectChild(ch, 'unchanged');
		const title = extractLocalizedFromNode(attrNode, 'title');
		const types = parseValueTypesFromChildren(ch);
		const propMap = extractScalarProps(ch, ATTR_IGNORED_DIFF_TAGS);
		attributes.push({
			name,
			id: idNode ? nodeText(nodeChildren(idNode, 'id')) : undefined,
			title: title || undefined,
			types,
			main: mainNode ? nodeText(nodeChildren(mainNode, 'main')).toLowerCase() === 'true' : false,
			adopted: adoptedNode ? nodeText(nodeChildren(adoptedNode, 'adopted')).toLowerCase() === 'true' : undefined,
			unchanged: unchangedNode
				? nodeText(nodeChildren(unchangedNode, 'unchanged')).toLowerCase() === 'true'
				: undefined,
			propMap,
		});
	}

	const commands: ParsedCommandEntry[] = [];
	for (const cmdNode of findDirectChildren(rootChildren, 'formCommands')) {
		const ch = nodeChildren(cmdNode, 'formCommands');
		const nameNode = findDirectChild(ch, 'name');
		const name = nameNode ? nodeText(nodeChildren(nameNode, 'name')) : '';
		if (!name) {
			continue;
		}
		const idNode = findDirectChild(ch, 'id');
		const adoptedNode = findDirectChild(ch, 'adopted');
		const unchangedNode = findDirectChild(ch, 'unchanged');
		const title = extractLocalizedFromNode(cmdNode, 'title');

		let action: string | undefined;
		let callType: string | undefined;
		let hasExtensionActionWrapper = false;
		const actionNode = findDirectChild(ch, 'action');
		if (actionNode) {
			const actionXsi = nodeAttrs(actionNode)['@_xsi:type'] ?? '';
			const actionCh = nodeChildren(actionNode, 'action');
			if (actionXsi === 'form:FormExtensionCommandHandlerContainer') {
				hasExtensionActionWrapper = true;
				const hNode = findDirectChild(actionCh, 'handlers');
				if (hNode) {
					const hCh = nodeChildren(hNode, 'handlers');
					const hName = findDirectChild(hCh, 'name');
					const hCallType = findDirectChild(hCh, 'callType');
					action = hName ? nodeText(nodeChildren(hName, 'name')) : undefined;
					callType = hCallType ? nodeText(nodeChildren(hCallType, 'callType')) : undefined;
				}
			} else {
				const hNode = findDirectChild(actionCh, 'handler');
				if (hNode) {
					const hCh = nodeChildren(hNode, 'handler');
					const hName = findDirectChild(hCh, 'name');
					const hCallType = findDirectChild(hCh, 'callType');
					action = hName ? nodeText(nodeChildren(hName, 'name')) : undefined;
					callType = hCallType ? nodeText(nodeChildren(hCallType, 'callType')) : undefined;
				}
			}
		}

		const propMap = extractScalarProps(ch, CMD_IGNORED_DIFF_TAGS);
		const rawId = idNode ? Number(nodeText(nodeChildren(idNode, 'id'))) : undefined;
		commands.push({
			name,
			id: Number.isFinite(rawId) ? rawId : undefined,
			title: title || undefined,
			action: action || undefined,
			callType: callType || undefined,
			hasExtensionActionWrapper,
			adopted: adoptedNode ? nodeText(nodeChildren(adoptedNode, 'adopted')).toLowerCase() === 'true' : undefined,
			unchanged: unchangedNode
				? nodeText(nodeChildren(unchangedNode, 'unchanged')).toLowerCase() === 'true'
				: undefined,
			propMap,
		});
	}

	const parameters: ParsedParameterEntry[] = [];
	for (const paramNode of findDirectChildren(rootChildren, 'parameters')) {
		const ch = nodeChildren(paramNode, 'parameters');
		const nameNode = findDirectChild(ch, 'name');
		const name = nameNode ? nodeText(nodeChildren(nameNode, 'name')) : '';
		if (!name) {
			continue;
		}
		const keyNode = findDirectChild(ch, 'keyParameter');
		const adoptedNode = findDirectChild(ch, 'adopted');
		const unchangedNode = findDirectChild(ch, 'unchanged');
		const types = parseValueTypesFromChildren(ch);
		const propMap = extractScalarProps(ch, PARAM_IGNORED_DIFF_TAGS);
		parameters.push({
			name,
			types,
			key: keyNode ? nodeText(nodeChildren(keyNode, 'keyParameter')).toLowerCase() === 'true' : false,
			adopted: adoptedNode ? nodeText(nodeChildren(adoptedNode, 'adopted')).toLowerCase() === 'true' : undefined,
			unchanged: unchangedNode
				? nodeText(nodeChildren(unchangedNode, 'unchanged')).toLowerCase() === 'true'
				: undefined,
			propMap,
		});
	}

	return {
		rootUserChangedProperties,
		rootPropMap,
		items,
		attributes,
		commands,
		parameters,
		events,
	};
}

function diffPropMaps(
	extProps: Readonly<Record<string, string>>,
	baseProps: Readonly<Record<string, string>>
): { changedProperties: string[]; baseProperties: Record<string, string> } {
	const changedProperties: string[] = [];
	const baseProperties: Record<string, string> = {};
	const allKeys = new Set([...Object.keys(extProps), ...Object.keys(baseProps)]);
	for (const key of allKeys) {
		const extVal = extProps[key] ?? '';
		const baseVal = baseProps[key] ?? '';
		if (extVal !== baseVal) {
			changedProperties.push(key);
			baseProperties[key] = baseVal;
		}
	}
	return { changedProperties, baseProperties };
}

function detectReorderedItems(
	extItems: readonly ParsedItemEntry[],
	baseItems: readonly ParsedItemEntry[]
): Set<string> {
	const reordered = new Set<string>();
	const baseNonAux = baseItems.filter((i) => !i.isAux);
	const extNonAux = extItems.filter((i) => !i.isAux);

	const baseByParent = new Map<string, string[]>();
	for (const item of baseNonAux) {
		const key = item.parentName ?? '__ROOT__';
		const list = baseByParent.get(key) ?? [];
		list.push(item.name);
		baseByParent.set(key, list);
	}

	const extByParent = new Map<string, string[]>();
	for (const item of extNonAux) {
		const key = item.parentName ?? '__ROOT__';
		const list = extByParent.get(key) ?? [];
		list.push(item.name);
		extByParent.set(key, list);
	}

	for (const [parentKey, extList] of extByParent) {
		const baseList = baseByParent.get(parentKey);
		if (!baseList) {
			continue;
		}
		const baseSet = new Set(baseList);
		const extCommon = extList.filter((name) => baseSet.has(name));
		const extSet = new Set(extCommon);
		const baseCommon = baseList.filter((name) => extSet.has(name));
		for (let i = 0; i < extCommon.length; i += 1) {
			if (extCommon[i] !== baseCommon[i]) {
				reordered.add(extCommon[i]);
			}
		}
	}

	return reordered;
}

function isFallbackOwnByIdOrPrefix(
	id: number | string | undefined,
	name: string,
	namePrefix?: string
): boolean {
	if (id !== undefined) {
		const num = typeof id === 'number' ? id : Number(id);
		if (Number.isFinite(num) && num >= 1000001) {
			return true;
		}
	}
	if (namePrefix && namePrefix.length > 0 && name.toLowerCase().startsWith(namePrefix.toLowerCase())) {
		return true;
	}
	return false;
}

export function eventDiffKey(targetName: string, eventName: string, handlerName: string): string {
	return `${targetName}::${eventName}::${handlerName}`;
}

/**
 * Вычисляет детальный diff между формой расширения и её базовой формой (`BaseForm/Form.form` или родительской).
 * Если базовая форма не передана/не найдена, использует fallback-эвристику (`userChangedProperties`, `callType`, `id >= 1000001`, `namePrefix`).
 */
export function computeCfeFormDiff(
	extensionFormXml: string,
	baseFormXml?: string,
	options?: {
		readonly isExtensionForm?: boolean;
		readonly baseFormPath?: string;
		readonly namePrefix?: string;
	}
): CfeFormDiffDto {
	const isExtensionForm = options?.isExtensionForm ?? true;
	const extSnap = parseFormSnapshot(extensionFormXml);
	const baseSnap = baseFormXml ? parseFormSnapshot(baseFormXml) : undefined;
	const prefix = options?.namePrefix;

	const itemsRecord: Record<string, CfeDiffEntry> = {};
	const itemsByIdRecord: Record<string, CfeDiffEntry> = {};
	const attributesRecord: Record<string, CfeDiffEntry> = {};
	const commandsRecord: Record<string, CfeDiffEntry> = {};
	const parametersRecord: Record<string, CfeDiffEntry> = {};
	const eventsRecord: Record<string, CfeDiffEntry> = {};
	const eventEntries: CfeDiffEntry[] = [];

	const baseOnlyItems: CfeBaseItemSummary[] = [];
	const baseOnlyAttributes: CfeBaseAttributeSummary[] = [];
	const baseOnlyCommands: CfeBaseCommandSummary[] = [];
	const baseOnlyParameters: CfeBaseParameterSummary[] = [];
	const baseOnlyEvents: CfeBaseEventSummary[] = [];

	let adoptedCount = 0;
	let modifiedCount = 0;
	let ownCount = 0;
	let baseUnadoptedCount = 0;

	const bumpCounter = (state: CfeEntityState): void => {
		if (state === 'base-unadopted') {
			baseUnadoptedCount += 1;
		} else if (state === 'adopted-unchanged') {
			adoptedCount += 1;
		} else if (state === 'adopted-modified') {
			adoptedCount += 1;
			modifiedCount += 1;
		} else if (state === 'extension-own') {
			ownCount += 1;
		}
	};

	// --- 1. Элементы формы ---
	const baseItemByName = new Map<string, ParsedItemEntry>();
	const baseItemById = new Map<string, ParsedItemEntry>();
	if (baseSnap) {
		for (const bi of baseSnap.items) {
			baseItemByName.set(bi.name, bi);
			if (bi.id !== undefined) {
				baseItemById.set(bi.id, bi);
			}
		}
	}

	const reorderedItems = baseSnap ? detectReorderedItems(extSnap.items, baseSnap.items) : new Set<string>();
	const matchedBaseItemNames = new Set<string>();

	const extEventsByTarget = new Map<string, ParsedEventEntry[]>();
	for (const ev of extSnap.events) {
		const list = extEventsByTarget.get(ev.targetName) ?? [];
		list.push(ev);
		extEventsByTarget.set(ev.targetName, list);
	}

	for (const extItem of extSnap.items) {
		let baseItem = baseItemByName.get(extItem.name);
		if (!baseItem && extItem.id !== undefined) {
			baseItem = baseItemById.get(extItem.id);
		}

		const itemExtHandlers = (extEventsByTarget.get(extItem.name) ?? []).filter((e) => e.isExtensionHandler);

		let entry: CfeDiffEntry;
		if (baseSnap) {
			if (baseItem) {
				matchedBaseItemNames.add(baseItem.name);
				const { changedProperties, baseProperties } = diffPropMaps(extItem.propMap, baseItem.propMap);
				if ((extItem.positionChanged || reorderedItems.has(extItem.name)) && !changedProperties.includes('order')) {
					changedProperties.push('order');
				}
				if (extItem.parentName !== baseItem.parentName && !changedProperties.includes('parent')) {
					changedProperties.push('parent');
					baseProperties.parent = baseItem.parentName ?? '';
				}
				for (const ucp of extItem.userChangedProperties) {
					if (!changedProperties.includes(ucp)) {
						changedProperties.push(ucp);
					}
				}
				if (itemExtHandlers.length > 0 && !changedProperties.includes('handlers')) {
					changedProperties.push('handlers');
				}

				const isModified = changedProperties.length > 0;
				const state: CfeEntityState = isModified ? 'adopted-modified' : 'adopted-unchanged';
				entry = {
					kind: 'item',
					name: extItem.name,
					id: extItem.id,
					cfeState: state,
					userChangedProperties: extItem.userChangedProperties,
					changedProperties,
					baseProperties,
				};
			} else {
				entry = {
					kind: 'item',
					name: extItem.name,
					id: extItem.id,
					cfeState: 'extension-own',
				};
			}
		} else {
			const isOwn = isFallbackOwnByIdOrPrefix(extItem.id, extItem.name, prefix);
			const isModified =
				!isOwn &&
				(extItem.userChangedProperties.length > 0 || extItem.positionChanged || itemExtHandlers.length > 0);
			const state: CfeEntityState = isOwn
				? 'extension-own'
				: isModified
					? 'adopted-modified'
					: 'adopted-unchanged';
			entry = {
				kind: 'item',
				name: extItem.name,
				id: extItem.id,
				cfeState: state,
				userChangedProperties: extItem.userChangedProperties,
				changedProperties: extItem.userChangedProperties,
			};
		}

		itemsRecord[extItem.name] = entry;
		if (extItem.id !== undefined) {
			itemsByIdRecord[extItem.id] = entry;
		}
		if (!extItem.isAux) {
			bumpCounter(entry.cfeState);
		}
	}

	if (baseSnap) {
		for (const baseItem of baseSnap.items) {
			if (!matchedBaseItemNames.has(baseItem.name)) {
				const entry: CfeDiffEntry = {
					kind: 'item',
					name: baseItem.name,
					id: baseItem.id,
					cfeState: 'base-unadopted',
				};
				itemsRecord[baseItem.name] = entry;
				if (baseItem.id !== undefined) {
					itemsByIdRecord[baseItem.id] = entry;
				}
				if (!baseItem.isAux) {
					baseOnlyItems.push({
						name: baseItem.name,
						id: baseItem.id,
						itemType: baseItem.itemType,
						xsiType: baseItem.xsiType,
						parentName: baseItem.parentName,
						dataPath: baseItem.dataPath,
						title: baseItem.title,
					});
					bumpCounter('base-unadopted');
				}
			}
		}
	}

	// --- 2. Реквизиты формы ---
	const baseAttrMap = new Map(baseSnap?.attributes.map((a) => [a.name, a]) ?? []);
	const matchedAttrNames = new Set<string>();
	for (const extAttr of extSnap.attributes) {
		const baseAttr = baseAttrMap.get(extAttr.name);
		let entry: CfeDiffEntry;
		if (baseSnap) {
			if (baseAttr) {
				matchedAttrNames.add(baseAttr.name);
				const { changedProperties, baseProperties } = diffPropMaps(extAttr.propMap, baseAttr.propMap);
				const isModified = changedProperties.length > 0 || extAttr.unchanged === false;
				entry = {
					kind: 'attribute',
					name: extAttr.name,
					id: extAttr.id,
					cfeState: isModified ? 'adopted-modified' : 'adopted-unchanged',
					changedProperties,
					baseProperties,
				};
			} else {
				entry = {
					kind: 'attribute',
					name: extAttr.name,
					id: extAttr.id,
					cfeState: 'extension-own',
				};
			}
		} else {
			const isOwn =
				extAttr.adopted === undefined && isFallbackOwnByIdOrPrefix(extAttr.id, extAttr.name, prefix);
			const isModified = !isOwn && extAttr.unchanged === false;
			entry = {
				kind: 'attribute',
				name: extAttr.name,
				id: extAttr.id,
				cfeState: isOwn ? 'extension-own' : isModified ? 'adopted-modified' : 'adopted-unchanged',
			};
		}
		attributesRecord[extAttr.name] = entry;
		bumpCounter(entry.cfeState);
	}
	if (baseSnap) {
		for (const baseAttr of baseSnap.attributes) {
			if (!matchedAttrNames.has(baseAttr.name)) {
				const entry: CfeDiffEntry = {
					kind: 'attribute',
					name: baseAttr.name,
					id: baseAttr.id,
					cfeState: 'base-unadopted',
				};
				attributesRecord[baseAttr.name] = entry;
				baseOnlyAttributes.push({
					name: baseAttr.name,
					id: baseAttr.id,
					title: baseAttr.title,
					types: baseAttr.types,
					main: baseAttr.main || undefined,
				});
				bumpCounter('base-unadopted');
			}
		}
	}

	// --- 3. Команды формы ---
	const baseCmdMap = new Map(baseSnap?.commands.map((c) => [c.name, c]) ?? []);
	const matchedCmdNames = new Set<string>();
	for (const extCmd of extSnap.commands) {
		const baseCmd = baseCmdMap.get(extCmd.name);
		let entry: CfeDiffEntry;
		if (baseSnap) {
			if (baseCmd) {
				matchedCmdNames.add(baseCmd.name);
				const { changedProperties, baseProperties } = diffPropMaps(extCmd.propMap, baseCmd.propMap);
				const hasCallTypeIntercept = Boolean(extCmd.callType) || extCmd.hasExtensionActionWrapper;
				if (hasCallTypeIntercept && !changedProperties.includes('callType')) {
					changedProperties.push('callType');
				}
				const isModified = changedProperties.length > 0 || extCmd.unchanged === false;
				entry = {
					kind: 'command',
					name: extCmd.name,
					id: extCmd.id !== undefined ? String(extCmd.id) : undefined,
					cfeState: isModified ? 'adopted-modified' : 'adopted-unchanged',
					changedProperties,
					baseProperties,
					callType: extCmd.callType,
					handler: extCmd.action,
				};
			} else {
				entry = {
					kind: 'command',
					name: extCmd.name,
					id: extCmd.id !== undefined ? String(extCmd.id) : undefined,
					cfeState: 'extension-own',
					callType: extCmd.callType,
					handler: extCmd.action,
				};
			}
		} else {
			const isOwn =
				extCmd.adopted === undefined && isFallbackOwnByIdOrPrefix(extCmd.id, extCmd.name, prefix);
			const isModified =
				!isOwn && (Boolean(extCmd.callType) || extCmd.hasExtensionActionWrapper || extCmd.unchanged === false);
			entry = {
				kind: 'command',
				name: extCmd.name,
				id: extCmd.id !== undefined ? String(extCmd.id) : undefined,
				cfeState: isOwn ? 'extension-own' : isModified ? 'adopted-modified' : 'adopted-unchanged',
				callType: extCmd.callType,
				handler: extCmd.action,
			};
		}
		commandsRecord[extCmd.name] = entry;
		bumpCounter(entry.cfeState);
	}
	if (baseSnap) {
		for (const baseCmd of baseSnap.commands) {
			if (!matchedCmdNames.has(baseCmd.name)) {
				const entry: CfeDiffEntry = {
					kind: 'command',
					name: baseCmd.name,
					id: baseCmd.id !== undefined ? String(baseCmd.id) : undefined,
					cfeState: 'base-unadopted',
					handler: baseCmd.action,
				};
				commandsRecord[baseCmd.name] = entry;
				baseOnlyCommands.push({
					name: baseCmd.name,
					id: baseCmd.id,
					title: baseCmd.title,
					action: baseCmd.action,
				});
				bumpCounter('base-unadopted');
			}
		}
	}

	// --- 4. Параметры формы ---
	const baseParamMap = new Map(baseSnap?.parameters.map((p) => [p.name, p]) ?? []);
	const matchedParamNames = new Set<string>();
	for (const extParam of extSnap.parameters) {
		const baseParam = baseParamMap.get(extParam.name);
		let entry: CfeDiffEntry;
		if (baseSnap) {
			if (baseParam) {
				matchedParamNames.add(baseParam.name);
				const { changedProperties, baseProperties } = diffPropMaps(extParam.propMap, baseParam.propMap);
				const isModified = changedProperties.length > 0 || extParam.unchanged === false;
				entry = {
					kind: 'parameter',
					name: extParam.name,
					cfeState: isModified ? 'adopted-modified' : 'adopted-unchanged',
					changedProperties,
					baseProperties,
				};
			} else {
				entry = {
					kind: 'parameter',
					name: extParam.name,
					cfeState: 'extension-own',
				};
			}
		} else {
			const isOwn = extParam.adopted === undefined && isFallbackOwnByIdOrPrefix(undefined, extParam.name, prefix);
			const isModified = !isOwn && extParam.unchanged === false;
			entry = {
				kind: 'parameter',
				name: extParam.name,
				cfeState: isOwn ? 'extension-own' : isModified ? 'adopted-modified' : 'adopted-unchanged',
			};
		}
		parametersRecord[extParam.name] = entry;
		bumpCounter(entry.cfeState);
	}
	if (baseSnap) {
		for (const baseParam of baseSnap.parameters) {
			if (!matchedParamNames.has(baseParam.name)) {
				const entry: CfeDiffEntry = {
					kind: 'parameter',
					name: baseParam.name,
					cfeState: 'base-unadopted',
				};
				parametersRecord[baseParam.name] = entry;
				baseOnlyParameters.push({
					name: baseParam.name,
					types: baseParam.types,
					key: baseParam.key || undefined,
				});
				bumpCounter('base-unadopted');
			}
		}
	}

	// --- 5. События формы и элементов ---
	const baseEventByKey = new Map<string, ParsedEventEntry>();
	const baseEventsByTargetAndEvent = new Map<string, ParsedEventEntry[]>();
	if (baseSnap) {
		for (const be of baseSnap.events) {
			baseEventByKey.set(eventDiffKey(be.targetName, be.event, be.handler), be);
			const teKey = `${be.targetName}::${be.event}`;
			const list = baseEventsByTargetAndEvent.get(teKey) ?? [];
			list.push(be);
			baseEventsByTargetAndEvent.set(teKey, list);
		}
	}

	const matchedBaseEventKeys = new Set<string>();
	for (const extEv of extSnap.events) {
		const exactKey = eventDiffKey(extEv.targetName, extEv.event, extEv.handler);
		const targetState = extEv.targetName === 'Form' ? 'adopted-unchanged' : itemsRecord[extEv.targetName]?.cfeState;
		let state: CfeEntityState;

		if (extEv.isExtensionHandler || extEv.callType) {
			state = 'adopted-modified';
		} else if (baseSnap) {
			const exactBase = baseEventByKey.get(exactKey);
			if (exactBase) {
				matchedBaseEventKeys.add(exactKey);
				state = 'adopted-unchanged';
			} else if (targetState === 'extension-own') {
				state = 'extension-own';
			} else {
				const sameEvInBase = baseEventsByTargetAndEvent.get(`${extEv.targetName}::${extEv.event}`);
				state = sameEvInBase && sameEvInBase.length > 0 ? 'adopted-modified' : 'extension-own';
			}
		} else {
			state =
				targetState === 'extension-own' || isFallbackOwnByIdOrPrefix(undefined, extEv.handler, prefix)
					? 'extension-own'
					: 'adopted-unchanged';
		}

		const entry: CfeDiffEntry = {
			kind: 'event',
			name: extEv.event,
			targetName: extEv.targetName,
			handler: extEv.handler,
			callType: extEv.callType,
			cfeState: state,
		};
		eventsRecord[exactKey] = entry;
		eventEntries.push(entry);
	}

	if (baseSnap) {
		for (const baseEv of baseSnap.events) {
			const exactKey = eventDiffKey(baseEv.targetName, baseEv.event, baseEv.handler);
			if (!matchedBaseEventKeys.has(exactKey)) {
				const entry: CfeDiffEntry = {
					kind: 'event',
					name: baseEv.event,
					targetName: baseEv.targetName,
					handler: baseEv.handler,
					callType: baseEv.callType,
					cfeState: 'base-unadopted',
				};
				eventsRecord[exactKey] = entry;
				eventEntries.push(entry);
				baseOnlyEvents.push({
					targetName: baseEv.targetName,
					event: baseEv.event,
					handler: baseEv.handler,
					callType: baseEv.callType,
				});
			}
		}
	}

	return {
		isExtensionForm,
		baseFormPath: options?.baseFormPath,
		items: itemsRecord,
		itemsById: itemsByIdRecord,
		attributes: attributesRecord,
		commands: commandsRecord,
		parameters: parametersRecord,
		events: eventsRecord,
		eventEntries,
		baseOnlyItems,
		baseOnlyAttributes,
		baseOnlyCommands,
		baseOnlyParameters,
		baseOnlyEvents,
		counters: {
			adopted: adoptedCount,
			modified: modifiedCount,
			own: ownCount,
			baseUnadopted: baseUnadoptedCount,
		},
	};
}

// ---------------------------------------------------------------------------
// Поиск сбалансированных XML-узлов и мутации Form.form
// ---------------------------------------------------------------------------

interface XmlBlockSpan {
	readonly tagName: string;
	readonly start: number;
	readonly end: number;
	readonly openTagEnd: number;
	readonly indent: string;
	readonly block: string;
}

interface ItemBlockMatch extends XmlBlockSpan {
	readonly name: string;
	readonly parentChain: readonly string[];
	readonly isAux: boolean;
}

function findBalancedElementSpans(xml: string, tagName: string, rangeStart = 0, rangeEnd = xml.length): XmlBlockSpan[] {
	const out: XmlBlockSpan[] = [];
	const re = new RegExp(`</?${escapeRegExp(tagName)}\\b[^>]*>`, 'g');
	re.lastIndex = rangeStart;
	let depth = 0;
	let openStart = -1;
	let openTagEnd = -1;
	let match: RegExpExecArray | null;

	while ((match = re.exec(xml)) !== null) {
		if (match.index >= rangeEnd) {
			break;
		}
		const tag = match[0];
		if (tag.startsWith('</')) {
			if (depth > 0) {
				depth -= 1;
				if (depth === 0) {
					const end = match.index + tag.length;
					const lineStart = xml.lastIndexOf('\n', openStart) + 1;
					const indentMatch = /^([ \t]*)/.exec(xml.slice(lineStart, openStart));
					const indent = indentMatch ? indentMatch[1] : '';
					out.push({
						tagName,
						start: openStart,
						end,
						openTagEnd,
						indent,
						block: xml.slice(openStart, end),
					});
				}
			}
		} else if (tag.endsWith('/>')) {
			if (depth === 0) {
				const end = match.index + tag.length;
				const lineStart = xml.lastIndexOf('\n', match.index) + 1;
				const indentMatch = /^([ \t]*)/.exec(xml.slice(lineStart, match.index));
				out.push({
					tagName,
					start: match.index,
					end,
					openTagEnd: end,
					indent: indentMatch ? indentMatch[1] : '',
					block: tag,
				});
			}
		} else {
			if (depth === 0) {
				openStart = match.index;
				openTagEnd = match.index + tag.length;
			}
			depth += 1;
		}
	}
	return out;
}

function readDirectChildName(block: string, childIndentLen: number): string {
	const lines = block.split(/\r?\n/);
	for (let i = 1; i < lines.length - 1; i += 1) {
		const line = lines[i];
		const m = /^([ \t]*)<name\b[^>]*>([^<]*)<\/name>\s*$/.exec(line);
		if (m && m[1].length <= childIndentLen + 2) {
			return m[2].trim();
		}
	}
	const fallback = /<name\b[^>]*>([^<]*)<\/name>/.exec(block);
	return fallback ? fallback[1].trim() : '';
}

function scanTopLevelFormChildren(formXml: string, tagName: string): Array<XmlBlockSpan & { name: string }> {
	const formOpen = /<form:Form\b[^>]*>/.exec(formXml);
	const formCloseIdx = formXml.lastIndexOf('</form:Form>');
	if (!formOpen || formCloseIdx === -1) {
		return [];
	}
	const rootStart = formOpen.index + formOpen[0].length;
	const spans = findBalancedElementSpans(formXml, tagName, rootStart, formCloseIdx);
	return spans
		.filter((s) => s.indent.length <= 4)
		.map((s) => ({
			...s,
			name: readDirectChildName(s.block, s.indent.length + 2),
		}));
}

function findDirectChildSpans(parentBlock: string, parentIndentLen: number, tagName: string): XmlBlockSpan[] {
	const openEnd = parentBlock.indexOf('>') + 1;
	const closeStart = parentBlock.lastIndexOf('</');
	if (openEnd <= 0 || closeStart <= openEnd) {
		return [];
	}
	return findBalancedElementSpans(parentBlock, tagName, openEnd, closeStart).filter(
		(s) => s.indent.length <= parentIndentLen + 4
	);
}

function scanAllItemsWithParents(formXml: string): ItemBlockMatch[] {
	const results: ItemBlockMatch[] = [];
	const rootOpen = /<form:Form\b[^>]*>/.exec(formXml);
	const rootCloseIdx = formXml.lastIndexOf('</form:Form>');
	if (!rootOpen || rootCloseIdx === -1) {
		return results;
	}

	const visitContainer = (
		rangeStart: number,
		rangeEnd: number,
		containerIndentLen: number,
		parentChain: readonly string[]
	): void => {
		const directItems = findBalancedElementSpans(formXml, 'items', rangeStart, rangeEnd).filter(
			(s) => s.indent.length <= containerIndentLen + 4
		);
		for (const span of directItems) {
			const name = readDirectChildName(span.block, span.indent.length + 2);
			results.push({ ...span, name, parentChain, isAux: false });
			const innerStart = span.openTagEnd;
			const innerEnd = span.end - '</items>'.length;
			if (innerEnd > innerStart) {
				const nextChain = name ? [...parentChain, name] : parentChain;
				visitContainer(innerStart, innerEnd, span.indent.length, nextChain);
				for (const auxTag of ['autoCommandBar', 'contextMenu'] as const) {
					const auxSpans = findBalancedElementSpans(formXml, auxTag, innerStart, innerEnd).filter(
						(s) => s.indent.length <= span.indent.length + 4
					);
					for (const aux of auxSpans) {
						const auxName = readDirectChildName(aux.block, aux.indent.length + 2);
						if (auxName) {
							results.push({ ...aux, name: auxName, parentChain: nextChain, isAux: true });
						}
						const auxInnerEnd = aux.end - `</${auxTag}>`.length;
						if (auxInnerEnd > aux.openTagEnd) {
							visitContainer(
								aux.openTagEnd,
								auxInnerEnd,
								aux.indent.length,
								auxName ? [...nextChain, auxName] : nextChain
							);
						}
					}
				}
			}
		}
	};

	const rootStart = rootOpen.index + rootOpen[0].length;
	const rootAuto = findBalancedElementSpans(formXml, 'autoCommandBar', rootStart, rootCloseIdx).filter(
		(s) => s.indent.length <= 4
	);
	for (const aux of rootAuto) {
		const auxName = readDirectChildName(aux.block, aux.indent.length + 2);
		if (auxName) {
			results.push({ ...aux, name: auxName, parentChain: [], isAux: true });
		}
		const auxInnerEnd = aux.end - '</autoCommandBar>'.length;
		if (auxInnerEnd > aux.openTagEnd) {
			visitContainer(aux.openTagEnd, auxInnerEnd, aux.indent.length, auxName ? [auxName] : []);
		}
	}

	visitContainer(rootStart, rootCloseIdx, 0, []);
	return results;
}

function reindentXmlBlock(block: string, targetIndent: string): string {
	const eol = detectEol(block);
	const lines = block.split(/\r?\n/);
	if (lines.length === 0) {
		return block;
	}
	const firstLine = lines[0];
	const baseIndentMatch = /^([ \t]*)/.exec(firstLine);
	const sourceIndent = baseIndentMatch ? baseIndentMatch[1] : '';
	return lines
		.map((line, idx) => {
			if (idx === 0) {
				return `${targetIndent}${line.trimStart()}`;
			}
			if (line.trim() === '') {
				return '';
			}
			if (sourceIndent && line.startsWith(sourceIndent)) {
				return `${targetIndent}${line.slice(sourceIndent.length)}`;
			}
			const leadingMatch = /^([ \t]*)/.exec(line);
			const leading = leadingMatch ? leadingMatch[1] : '';
			if (leading.length >= sourceIndent.length) {
				return `${targetIndent}${line.slice(sourceIndent.length)}`;
			}
			return `${targetIndent}${line.trimStart()}`;
		})
		.join(eol);
}

function stripExtensionRuntimeTags(block: string): string {
	return block
		.replace(/\r?\n[ \t]*<objectBelonging>[^<]*<\/objectBelonging>/g, '')
		.replace(/\r?\n[ \t]*<userChangedProperties>[\s\S]*?<\/userChangedProperties>/g, '')
		.replace(/\r?\n[ \t]*<positionChanged>[^<]*<\/positionChanged>/g, '')
		.replace(/\r?\n[ \t]*<adopted>[^<]*<\/adopted>/g, '')
		.replace(/\r?\n[ \t]*<unchanged>[^<]*<\/unchanged>/g, '');
}

function removeSpanCleanly(xml: string, start: number, end: number): string {
	const before = xml.slice(0, start);
	const after = xml.slice(end);
	const nlBefore = /\r?\n[ \t]*$/.exec(before);
	if (nlBefore) {
		return before.slice(0, before.length - nlBefore[0].length) + after;
	}
	const nlAfter = /^[ \t]*\r?\n/.exec(after);
	if (nlAfter) {
		return before + after.slice(nlAfter[0].length);
	}
	return before + after;
}

function findBestSiblingInsertionPos(
	baseSiblingNames: readonly string[],
	targetName: string,
	existingSiblings: ReadonlyArray<{ name: string; start: number; end: number }>
): { pos: number; insertBefore: boolean } | undefined {
	const targetIdx = baseSiblingNames.indexOf(targetName);
	const existingByName = new Map(existingSiblings.map((s) => [s.name, s]));

	if (targetIdx !== -1) {
		for (let i = targetIdx - 1; i >= 0; i -= 1) {
			const prev = existingByName.get(baseSiblingNames[i]);
			if (prev) {
				return { pos: prev.end, insertBefore: false };
			}
		}
		for (let i = targetIdx + 1; i < baseSiblingNames.length; i += 1) {
			const next = existingByName.get(baseSiblingNames[i]);
			if (next) {
				return { pos: next.start, insertBefore: true };
			}
		}
	}

	if (existingSiblings.length > 0) {
		return { pos: existingSiblings[existingSiblings.length - 1].end, insertBefore: false };
	}
	return undefined;
}

function insertBlockWithNewline(xml: string, pos: number, block: string, insertBeforeExistingStart: boolean): string {
	const eol = detectEol(xml);
	if (insertBeforeExistingStart) {
		const lineStart = xml.lastIndexOf('\n', pos) + 1;
		return `${xml.slice(0, lineStart)}${block}${eol}${xml.slice(lineStart)}`;
	}
	return `${xml.slice(0, pos)}${eol}${block}${xml.slice(pos)}`;
}

function ensureNeededNamespacesFromNode(targetFormXml: string, borrowedBlock: string): string {
	let xml = targetFormXml;
	if (borrowedBlock.includes('core:')) {
		xml = ensureNamespace(xml, 'core', 'http://g5.1c.ru/v8/dt/mcore');
	}
	if (borrowedBlock.includes('dcsset:')) {
		xml = ensureNamespace(xml, 'dcsset', 'http://v8.1c.ru/8.1/data-composition-system/settings');
	}
	if (borrowedBlock.includes('v8ui:')) {
		xml = ensureNamespace(xml, 'v8ui', 'http://v8.1c.ru/8.1/data/ui');
	}
	return xml;
}

function ensureFormAdoptedInMdo(mdoXml: string, formName: string): { xml: string; changed: boolean } {
	const blocks = mdoXml.match(/<forms\b[^>]*>[\s\S]*?<\/forms>/gi) ?? [];
	for (const block of blocks) {
		const nameMatch = /<name\b[^>]*>([^<]*)<\/name>/i.exec(block);
		if (nameMatch && nameMatch[1].trim().toLowerCase() === formName.trim().toLowerCase()) {
			if (/<objectBelonging\b[^>]*>\s*Adopted\s*<\/objectBelonging>/i.test(block)) {
				return { xml: mdoXml, changed: false };
			}
			const updatedBlock = block.replace(
				/(<name\b[^>]*>[^<]*<\/name>)/i,
				'$1\n    <objectBelonging>Adopted</objectBelonging>'
			);
			return { xml: mdoXml.replace(block, updatedBlock), changed: true };
		}
	}
	const closeTagMatch = /<\/mdclass:[A-Za-z]+>/i.exec(mdoXml);
	if (!closeTagMatch) {
		return { xml: mdoXml, changed: false };
	}
	const newFormBlock = [
		'  <forms>',
		`    <name>${escapeXml(formName)}</name>`,
		'    <objectBelonging>Adopted</objectBelonging>',
		'    <extension xsi:type="mdclassExtension:BasicFormExtension">',
		'      <form>Extended</form>',
		'    </extension>',
		'  </forms>',
	].join('\n');
	const xml = `${mdoXml.slice(0, closeTagMatch.index)}${newFormBlock}\n${mdoXml.slice(closeTagMatch.index)}`;
	return { xml, changed: true };
}

function parseEventSelector(name: string): { targetName?: string; eventName: string; handlerName?: string } {
	const parts = name.split('::');
	if (parts.length >= 3) {
		return { targetName: parts[0], eventName: parts[1], handlerName: parts[2] };
	}
	if (parts.length === 2) {
		return { targetName: parts[0], eventName: parts[1] };
	}
	return { eventName: name };
}

function findHandlersInXmlRange(
	xml: string,
	rangeStart: number,
	rangeEnd: number,
	indentLenMax: number
): Array<XmlBlockSpan & { event: string; handler: string; callType?: string }> {
	return findBalancedElementSpans(xml, 'handlers', rangeStart, rangeEnd)
		.filter((s) => s.indent.length <= indentLenMax)
		.map((s) => {
			const event = /<event>([^<]*)<\/event>/.exec(s.block)?.[1]?.trim() ?? '';
			const handler = /<name>([^<]*)<\/name>/.exec(s.block)?.[1]?.trim() ?? '';
			const callType = /<callType>([^<]*)<\/callType>/.exec(s.block)?.[1]?.trim();
			return { ...s, event, handler, callType };
		});
}

function resolveItemTypeFromBlock(itemBlock: string): string | undefined {
	const itemXsiType = /^<[A-Za-z]+\b[^>]*\bxsi:type="([^"]+)"/.exec(itemBlock)?.[1] ?? '';
	const explicitType = /<type>([^<]+)<\/type>/.exec(itemBlock)?.[1]?.trim();
	if (explicitType) {
		return explicitType;
	}
	if (itemXsiType === 'form:Table') {
		return /<extInfo\b[^>]*xsi:type="form:DynamicListTableExtInfo"/.test(itemBlock)
			? 'DynamicListTable'
			: 'Table';
	}
	if (itemXsiType === 'form:FormField') {
		return 'InputField';
	}
	if (itemXsiType === 'form:Button') {
		return 'UsualButton';
	}
	if (itemXsiType === 'form:FormGroup') {
		return 'UsualGroup';
	}
	if (itemXsiType === 'form:Decoration') {
		return 'Label';
	}
	return undefined;
}

/**
 * Заимствует элемент, реквизит, команду, параметр или обработчик события из `BaseForm/Form.form`
 * в `Form.form` расширения с сохранением валидной структуры EDT `Form.ecore` и ближайшей
 * относительной позиции (НИКОГДА не записывает `<objectBelonging>Adopted</objectBelonging>` внутрь `<items>`).
 */
export async function borrowEntity(
	formXml: string,
	baseFormXml: string,
	entityKind: CfeEntityKind,
	name: string,
	options?: BorrowCfeEntityOptions
): Promise<string> {
	const targetName = name.trim();
	if (!targetName) {
		throw new Error('Имя заимствуемой сущности не может быть пустым.');
	}

	let updatedXml = formXml;

	if (entityKind === 'item') {
		const extItems = scanAllItemsWithParents(formXml);
		if (extItems.some((i) => i.name === targetName)) {
			return formXml;
		}
		const baseItems = scanAllItemsWithParents(baseFormXml);
		const baseTarget = baseItems.find((i) => i.name === targetName);
		if (!baseTarget) {
			throw new Error(`Элемент «${targetName}» не найден в базовой форме.`);
		}

		const parentName = baseTarget.parentChain.length > 0 ? baseTarget.parentChain[baseTarget.parentChain.length - 1] : undefined;
		const extParent = parentName ? extItems.find((i) => i.name === parentName) : undefined;
		const baseSiblings = baseItems
			.filter((i) => !i.isAux && (i.parentChain[i.parentChain.length - 1] ?? undefined) === parentName)
			.map((i) => i.name);

		if (extParent) {
			const childIndent = `${extParent.indent}  `;
			const borrowedBlock = reindentXmlBlock(stripExtensionRuntimeTags(baseTarget.block), childIndent);
			const extSiblings = extItems.filter(
				(i) => !i.isAux && (i.parentChain[i.parentChain.length - 1] ?? undefined) === parentName
			);
			const best = findBestSiblingInsertionPos(baseSiblings, targetName, extSiblings);
			if (best) {
				updatedXml = insertBlockWithNewline(updatedXml, best.pos, borrowedBlock, best.insertBefore);
			} else {
				const anchorPos = extParent.openTagEnd;
				updatedXml = insertBlockWithNewline(updatedXml, anchorPos, borrowedBlock, false);
			}
		} else {
			const rootIndent = '  ';
			const borrowedBlock = reindentXmlBlock(stripExtensionRuntimeTags(baseTarget.block), rootIndent);
			const extRootItems = extItems.filter((i) => !i.isAux && i.parentChain.length === 0);
			const rootBaseNames = parentName
				? baseItems.filter((i) => !i.isAux && i.parentChain.length === 0).map((i) => i.name)
				: baseSiblings;
			const anchorName = parentName ? baseTarget.parentChain[0] : targetName;
			const best = findBestSiblingInsertionPos(rootBaseNames, anchorName, extRootItems);
			if (best) {
				updatedXml = insertBlockWithNewline(updatedXml, best.pos, borrowedBlock, best.insertBefore);
			} else {
				const anchorMatch =
					/<commandBarLocation\b|<autoCommandBar\b|<handlers\b|<attributes\b|<formCommands\b|<parameters\b|<commandInterface\b|<extInfo\b|<\/form:Form>/.exec(
						updatedXml
					);
				const insertPos = anchorMatch ? anchorMatch.index : updatedXml.lastIndexOf('</form:Form>');
				if (insertPos === -1) {
					throw new Error('Не найден закрывающий тег </form:Form>.');
				}
				updatedXml = insertBlockWithNewline(updatedXml, insertPos, borrowedBlock, true);
			}
		}
		updatedXml = ensureNeededNamespacesFromNode(updatedXml, baseTarget.block);
	} else if (entityKind === 'attribute' || entityKind === 'command' || entityKind === 'parameter') {
		const tagName =
			entityKind === 'attribute' ? 'attributes' : entityKind === 'command' ? 'formCommands' : 'parameters';
		const extBlocks = scanTopLevelFormChildren(formXml, tagName);
		if (extBlocks.some((b) => b.name === targetName)) {
			return formXml;
		}
		const baseBlocks = scanTopLevelFormChildren(baseFormXml, tagName);
		const baseTarget = baseBlocks.find((b) => b.name === targetName);
		if (!baseTarget) {
			throw new Error(`Сущность «${targetName}» (${tagName}) не найдена в базовой форме.`);
		}

		const borrowedBlock = reindentXmlBlock(stripExtensionRuntimeTags(baseTarget.block), '  ');
		const best = findBestSiblingInsertionPos(
			baseBlocks.map((b) => b.name),
			targetName,
			extBlocks
		);
		if (best) {
			updatedXml = insertBlockWithNewline(updatedXml, best.pos, borrowedBlock, best.insertBefore);
		} else {
			const anchors =
				entityKind === 'attribute'
					? ['<formCommands', '<parameters', '<commandInterface', '<extInfo', '</form:Form>']
					: entityKind === 'command'
						? ['<parameters', '<commandInterface', '<extInfo', '</form:Form>']
						: ['<commandInterface', '<extInfo', '</form:Form>'];
			let insertPos = -1;
			for (const anchor of anchors) {
				const idx = updatedXml.indexOf(anchor);
				if (idx !== -1) {
					insertPos = idx;
					break;
				}
			}
			if (insertPos === -1) {
				throw new Error('Не найден закрывающий тег </form:Form>.');
			}
			updatedXml = insertBlockWithNewline(updatedXml, insertPos, borrowedBlock, true);
		}
		updatedXml = ensureNeededNamespacesFromNode(updatedXml, baseTarget.block);
	} else if (entityKind === 'event') {
		const sel = parseEventSelector(targetName);
		const isFormRoot = !sel.targetName || sel.targetName === 'Form' || sel.targetName === 'Форма';

		if (isFormRoot) {
			const rootOpen = /<form:Form\b[^>]*>/.exec(baseFormXml);
			const rootClose = baseFormXml.lastIndexOf('</form:Form>');
			if (!rootOpen || rootClose === -1) {
				throw new Error('Некорректный XML базовой формы.');
			}
			const baseRootHandlers = findHandlersInXmlRange(
				baseFormXml,
				rootOpen.index + rootOpen[0].length,
				rootClose,
				2
			);
			const baseEv = baseRootHandlers.find(
				(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
			);
			if (!baseEv) {
				throw new Error(`Событие формы «${sel.eventName}» не найдено в базовой форме.`);
			}
			const extOpen = /<form:Form\b[^>]*>/.exec(updatedXml);
			const extClose = updatedXml.lastIndexOf('</form:Form>');
			if (!extOpen || extClose === -1) {
				throw new Error('Некорректный XML формы расширения.');
			}
			const extHandlers = findHandlersInXmlRange(updatedXml, extOpen.index + extOpen[0].length, extClose, 2);
			if (extHandlers.some((h) => h.event === baseEv.event && h.handler === baseEv.handler)) {
				return formXml;
			}
			const borrowedBlock = reindentXmlBlock(stripExtensionRuntimeTags(baseEv.block), '  ');
			const anchorMatch = /<saveWindowSettings\b|<autoTitle\b|<autoUrl\b|<attributes\b|<formCommands\b|<parameters\b|<commandInterface\b|<extInfo\b|<\/form:Form>/.exec(
				updatedXml
			);
			const insertPos = anchorMatch ? anchorMatch.index : extClose;
			updatedXml = insertBlockWithNewline(updatedXml, insertPos, borrowedBlock, true);
		} else {
			const baseItem = scanAllItemsWithParents(baseFormXml).find((i) => i.name === sel.targetName);
			if (!baseItem) {
				throw new Error(`Элемент «${sel.targetName}» не найден в базовой форме.`);
			}
			const baseHandlers = findHandlersInXmlRange(
				baseFormXml,
				baseItem.openTagEnd,
				baseItem.end,
				baseItem.indent.length + 6
			);
			const baseEv = baseHandlers.find(
				(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
			);
			if (!baseEv) {
				throw new Error(`Событие «${sel.eventName}» элемента «${sel.targetName}» не найдено в базовой форме.`);
			}
			const extItem = scanAllItemsWithParents(updatedXml).find((i) => i.name === sel.targetName);
			if (!extItem) {
				throw new Error(`Элемент «${sel.targetName}» отсутствует в форме расширения — сначала заимствуйте его.`);
			}
			const extHandlers = findHandlersInXmlRange(
				updatedXml,
				extItem.openTagEnd,
				extItem.end,
				extItem.indent.length + 6
			);
			if (extHandlers.some((h) => h.event === baseEv.event && h.handler === baseEv.handler)) {
				return formXml;
			}
			const borrowedBlock = reindentXmlBlock(stripExtensionRuntimeTags(baseEv.block), `${extItem.indent}  `);
			const closeIdx = extItem.end - `</${extItem.tagName}>`.length;
			updatedXml = insertBlockWithNewline(updatedXml, closeIdx, borrowedBlock, true);
		}
	}

	if (options?.mdoPath && options?.formName && options.ensureMdoAdopted !== false) {
		try {
			if (await fileExists(options.mdoPath)) {
				const mdoXml = await fs.readFile(options.mdoPath, 'utf8');
				const mdoRes = ensureFormAdoptedInMdo(mdoXml, options.formName);
				if (mdoRes.changed) {
					await fs.writeFile(options.mdoPath, mdoRes.xml, 'utf8');
				}
			}
		} catch {
			// не блокируем XML-мутацию формы при read-only .mdo
		}
	}

	return updatedXml;
}

/**
 * Сбрасывает изменённый заимствованный узел в `Form.form` расширения обратно к эталону из `BaseForm/Form.form`.
 * Для контейнеров (`FormGroup`, `Table`) сохраняет собственные элементы расширения (`extension-own`), добавленные внутрь.
 */
export function resetEntity(
	formXml: string,
	baseFormXml: string,
	entityKind: CfeEntityKind,
	name: string
): string {
	const targetName = name.trim();
	if (entityKind === 'item') {
		const extItems = scanAllItemsWithParents(formXml);
		const baseItems = scanAllItemsWithParents(baseFormXml);
		const extTarget = extItems.find((i) => i.name === targetName);
		const baseTarget = baseItems.find((i) => i.name === targetName);
		if (!extTarget) {
			throw new Error(`Элемент «${targetName}» не найден в форме расширения.`);
		}
		if (!baseTarget) {
			throw new Error(`Элемент «${targetName}» не найден в базовой форме (это собственный элемент расширения).`);
		}

		let replacement = reindentXmlBlock(stripExtensionRuntimeTags(baseTarget.block), extTarget.indent);

		// Сохраняем собственные вложенные <items>, если они есть внутри сбрасываемого контейнера
		const baseChildSet = new Set(
			baseItems
				.filter((i) => !i.isAux && i.parentChain[i.parentChain.length - 1] === targetName)
				.map((i) => i.name)
		);
		const ownDirectChildren = extItems.filter(
			(i) => !i.isAux && i.parentChain[i.parentChain.length - 1] === targetName && !baseChildSet.has(i.name)
		);
		if (ownDirectChildren.length > 0) {
			const childIndent = `${extTarget.indent}  `;
			const ownBlocks = ownDirectChildren.map((c) => reindentXmlBlock(c.block, childIndent)).join(detectEol(replacement));
			const replacementItems = findDirectChildSpans(replacement, extTarget.indent.length, 'items');
			if (replacementItems.length > 0) {
				const last = replacementItems[replacementItems.length - 1];
				replacement = insertBlockWithNewline(replacement, last.end, ownBlocks, false);
			} else {
				const closeIdx = replacement.lastIndexOf(`</${extTarget.tagName}>`);
				replacement = insertBlockWithNewline(replacement, closeIdx, ownBlocks, true);
			}
		}

		const updated = `${formXml.slice(0, extTarget.start)}${replacement}${formXml.slice(extTarget.end)}`;
		return ensureNeededNamespacesFromNode(updated, replacement);
	}

	if (entityKind === 'attribute' || entityKind === 'command' || entityKind === 'parameter') {
		const tagName =
			entityKind === 'attribute' ? 'attributes' : entityKind === 'command' ? 'formCommands' : 'parameters';
		const extTarget = scanTopLevelFormChildren(formXml, tagName).find((b) => b.name === targetName);
		const baseTarget = scanTopLevelFormChildren(baseFormXml, tagName).find((b) => b.name === targetName);
		if (!extTarget) {
			throw new Error(`Сущность «${targetName}» не найдена в форме расширения.`);
		}
		if (!baseTarget) {
			throw new Error(`Сущность «${targetName}» не найдена в базовой форме.`);
		}
		const replacement = reindentXmlBlock(stripExtensionRuntimeTags(baseTarget.block), extTarget.indent);
		const updated = `${formXml.slice(0, extTarget.start)}${replacement}${formXml.slice(extTarget.end)}`;
		return ensureNeededNamespacesFromNode(updated, replacement);
	}

	// event
	const sel = parseEventSelector(targetName);
	const isFormRoot = !sel.targetName || sel.targetName === 'Form' || sel.targetName === 'Форма';
	if (isFormRoot) {
		const extOpen = /<form:Form\b[^>]*>/.exec(formXml);
		const extClose = formXml.lastIndexOf('</form:Form>');
		const baseOpen = /<form:Form\b[^>]*>/.exec(baseFormXml);
		const baseClose = baseFormXml.lastIndexOf('</form:Form>');
		if (!extOpen || extClose === -1 || !baseOpen || baseClose === -1) {
			throw new Error('Некорректный XML формы.');
		}
		const extHandlers = findHandlersInXmlRange(formXml, extOpen.index + extOpen[0].length, extClose, 4);
		const baseHandlers = findHandlersInXmlRange(baseFormXml, baseOpen.index + baseOpen[0].length, baseClose, 4);
		const extEv = extHandlers.find(
			(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
		);
		const baseEv = baseHandlers.find((h) => h.event === sel.eventName);
		if (!extEv) {
			throw new Error(`Обработчик события «${sel.eventName}» не найден в форме расширения.`);
		}
		if (!baseEv) {
			return removeSpanCleanly(formXml, extEv.start, extEv.end);
		}
		const replacement = reindentXmlBlock(stripExtensionRuntimeTags(baseEv.block), extEv.indent);
		return `${formXml.slice(0, extEv.start)}${replacement}${formXml.slice(extEv.end)}`;
	}

	const extItem = scanAllItemsWithParents(formXml).find((i) => i.name === sel.targetName);
	const baseItem = scanAllItemsWithParents(baseFormXml).find((i) => i.name === sel.targetName);
	if (!extItem) {
		throw new Error(`Элемент «${sel.targetName}» не найден в форме расширения.`);
	}
	const extHandlers = findHandlersInXmlRange(formXml, extItem.openTagEnd, extItem.end, extItem.indent.length + 6);
	const extEv = extHandlers.find(
		(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
	);
	if (!extEv) {
		throw new Error(`Обработчик «${sel.eventName}» у элемента «${sel.targetName}» не найден.`);
	}
	const baseHandlers = baseItem
		? findHandlersInXmlRange(baseFormXml, baseItem.openTagEnd, baseItem.end, baseItem.indent.length + 6)
		: [];
	const baseEv = baseHandlers.find((h) => h.event === sel.eventName);
	if (!baseEv) {
		return removeSpanCleanly(formXml, extEv.start, extEv.end);
	}
	const replacement = reindentXmlBlock(stripExtensionRuntimeTags(baseEv.block), extEv.indent);
	return `${formXml.slice(0, extEv.start)}${replacement}${formXml.slice(extEv.end)}`;
}

/**
 * Удаляет заимствованную сущность (элемент, реквизит, команду, параметр или событие) из `Form.form` расширения.
 * При удалении реквизита проверяет, не ссылаются ли на него собственные элементы расширения (`extension-own`), если не указан `force: true`.
 */
export function unadoptEntity(
	formXml: string,
	entityKind: CfeEntityKind,
	name: string,
	options?: UnadoptCfeEntityOptions
): string {
	const targetName = name.trim();
	if (entityKind === 'item') {
		const extTarget = scanAllItemsWithParents(formXml).find((i) => i.name === targetName);
		if (!extTarget) {
			return formXml;
		}
		return removeSpanCleanly(formXml, extTarget.start, extTarget.end);
	}

	if (entityKind === 'attribute') {
		const extTarget = scanTopLevelFormChildren(formXml, 'attributes').find((b) => b.name === targetName);
		if (!extTarget) {
			return formXml;
		}
		if (!options?.force) {
			const snap = parseFormSnapshot(formXml);
			const baseNames = options?.baseFormXml
				? new Set(parseFormSnapshot(options.baseFormXml).items.map((i) => i.name))
				: undefined;
			const blockingItems = snap.items.filter((item) => {
				if (!item.dataPath) {
					return false;
				}
				const rootSeg = item.dataPath.split('.')[0];
				if (rootSeg !== targetName) {
					return false;
				}
				if (baseNames) {
					return !baseNames.has(item.name);
				}
				return isFallbackOwnByIdOrPrefix(item.id, item.name);
			});
			if (blockingItems.length > 0) {
				const names = blockingItems.map((i) => i.name).join(', ');
				throw new Error(
					`Невозможно удалить реквизит «${targetName}»: на него ссылаются собственные элементы расширения (${names}).`
				);
			}
		}
		return removeSpanCleanly(formXml, extTarget.start, extTarget.end);
	}

	if (entityKind === 'command') {
		const extTarget = scanTopLevelFormChildren(formXml, 'formCommands').find((b) => b.name === targetName);
		if (!extTarget) {
			return formXml;
		}
		return removeSpanCleanly(formXml, extTarget.start, extTarget.end);
	}

	if (entityKind === 'parameter') {
		const extTarget = scanTopLevelFormChildren(formXml, 'parameters').find((b) => b.name === targetName);
		if (!extTarget) {
			return formXml;
		}
		return removeSpanCleanly(formXml, extTarget.start, extTarget.end);
	}

	// event
	const sel = parseEventSelector(targetName);
	const isFormRoot = !sel.targetName || sel.targetName === 'Form' || sel.targetName === 'Форма';
	if (isFormRoot) {
		const extOpen = /<form:Form\b[^>]*>/.exec(formXml);
		const extClose = formXml.lastIndexOf('</form:Form>');
		if (!extOpen || extClose === -1) {
			return formXml;
		}
		const extHandlers = findHandlersInXmlRange(formXml, extOpen.index + extOpen[0].length, extClose, 4);
		const extEv = extHandlers.find(
			(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
		);
		return extEv ? removeSpanCleanly(formXml, extEv.start, extEv.end) : formXml;
	}

	const extItem = scanAllItemsWithParents(formXml).find((i) => i.name === sel.targetName);
	if (!extItem) {
		return formXml;
	}
	const extHandlers = findHandlersInXmlRange(formXml, extItem.openTagEnd, extItem.end, extItem.indent.length + 6);
	const extEv = extHandlers.find(
		(h) => h.event === sel.eventName && (!sel.handlerName || h.handler === sel.handlerName)
	);
	return extEv ? removeSpanCleanly(formXml, extEv.start, extEv.end) : formXml;
}

// ---------------------------------------------------------------------------
// Синхронизация <callType> в Form.form и &Перед/&После/&Вместо/&ИзменениеИКонтроль в Module.bsl
// ---------------------------------------------------------------------------

function updateHandlerBlockWithCallType(block: string, callType: CfeCallType, blockIndent: string): string {
	let updated = block.replace(/^<handlers\b[^>]*>/, '<handlers xsi:type="form:EventHandlerExtension">');
	if (/<callType>[^<]*<\/callType>/.test(updated)) {
		updated = updated.replace(/<callType>[^<]*<\/callType>/, `<callType>${callType}</callType>`);
	} else {
		updated = updated.replace(
			/<\/handlers>\s*$/,
			`${blockIndent}  <callType>${callType}</callType>${detectEol(block)}${blockIndent}</handlers>`
		);
	}
	return updated;
}

function findRootExtInfoBlock(formXml: string): XmlBlockSpan | undefined {
	const rootOpen = /<form:Form\b[^>]*>/.exec(formXml);
	const rootClose = formXml.lastIndexOf('</form:Form>');
	if (!rootOpen || rootClose === -1) {
		return undefined;
	}
	const spans = findBalancedElementSpans(formXml, 'extInfo', rootOpen.index + rootOpen[0].length, rootClose);
	return spans.find((s) => s.indent.length <= 2);
}

function updateBslAnnotationForHandler(
	moduleBslText: string,
	handlerName: string,
	callType: CfeCallType,
	baseHandlerName: string,
	options: {
		readonly entityKind: 'event' | 'command';
		readonly targetName: string;
		readonly eventOrAction: string;
	}
): { updated: string; createdStub: boolean; effectiveBaseName: string } {
	const ruDirective = CFE_CALL_TYPE_TO_RU[callType];
	const methods = parseBslMethods(moduleBslText);
	const existing = methods.find((m) => m.name.toLowerCase() === handlerName.toLowerCase());

	let effectiveBaseName = baseHandlerName;
	if (existing) {
		const existingExtAnn = existing.annotations.find((a) => Boolean(a.target));
		if (!baseHandlerName && existingExtAnn?.target) {
			effectiveBaseName = existingExtAnn.target;
		}
		if (!effectiveBaseName) {
			effectiveBaseName = handlerName;
		}

		const eol = detectEol(moduleBslText);
		const hadTrailingNl = moduleBslText.endsWith('\n');
		const lines = moduleBslText.split(/\r?\n/);

		// Ищем строку аннотации расширения над методом (до ближайшего пустого разделителя или другого метода)
		let annLineIdx = -1;
		let topDirectiveIdx = existing.startLine;
		for (let i = existing.startLine - 1; i >= 0; i -= 1) {
			const trimmed = lines[i].trim();
			if (trimmed === '' || trimmed.startsWith('//')) {
				if (i < existing.startLine - 3) {
					break;
				}
				continue;
			}
			if (INTERCEPT_ANNOTATION_LINE_RE.test(lines[i])) {
				annLineIdx = i;
				break;
			}
			if (DIRECTIVE_LINE_RE.test(lines[i])) {
				topDirectiveIdx = i;
				continue;
			}
			break;
		}

		if (annLineIdx !== -1) {
			const match = INTERCEPT_ANNOTATION_LINE_RE.exec(lines[annLineIdx])!;
			const indent = match[1] ?? '';
			const targetArg = match[3] || effectiveBaseName;
			const commentSuffix = match[4] ? ` ${match[4]}` : '';
			lines[annLineIdx] = `${indent}&${ruDirective}("${targetArg}")${commentSuffix}`;
			effectiveBaseName = targetArg;
		} else {
			const indentMatch = /^([ \t]*)/.exec(lines[topDirectiveIdx]);
			const indent = indentMatch ? indentMatch[1] : '';
			lines.splice(topDirectiveIdx, 0, `${indent}&${ruDirective}("${effectiveBaseName}")`);
		}

		let joined = lines.join(eol);
		if (hadTrailingNl && !joined.endsWith(eol)) {
			joined += eol;
		}
		return { updated: joined, createdStub: false, effectiveBaseName };
	}

	// Процедура отсутствует — вставляем заглушку через bslRegionInserter
	const isFormTarget =
		options.entityKind === 'event' &&
		(!options.targetName || options.targetName === 'Form' || options.targetName === 'Форма');
	const targetRegion = selectFormHandlerRegion({
		kind: options.entityKind === 'command' ? 'command' : isFormTarget ? 'formEvent' : 'itemEvent',
	});
	const evSpec = options.entityKind === 'event' ? getEventSpec(options.eventOrAction) : undefined;
	const executionMode = evSpec?.server ? 'atServer' : 'atClient';
	const params =
		options.entityKind === 'command' ? ['Команда'] : evSpec?.params ? [...evSpec.params] : ['Элемент'];

	if (!effectiveBaseName) {
		effectiveBaseName = handlerName;
	}

	const inserted = insertBslHandlerInRegion(moduleBslText, {
		handlerName,
		params,
		executionMode,
		targetRegion,
		cfeCallType: callType as BslCfeCallType,
		baseHandlerName: effectiveBaseName,
	});
	return {
		updated: inserted.updated,
		createdStub: inserted.created,
		effectiveBaseName,
	};
}

/**
 * Атомарно обновляет `<callType>` (`Before` | `After` | `Override` | `ChangeAndValidate`) в `Form.form`
 * и синхронизирует директиву расширения (`&Перед` / `&После` / `&Вместо` / `&ИзменениеИКонтроль`) в `Module.bsl`.
 * Если процедура-обработчик в `Module.bsl` отсутствует — вставляет заготовку через `bslRegionInserter.ts`.
 */
export function setCallType(options: SetCfeCallTypeOptions): SetCfeCallTypeResult {
	let updatedForm = options.formXml;
	const eol = detectEol(updatedForm);
	let effectiveHandlerName = (options.handlerName ?? '').trim();
	let baseHandlerName = (options.baseHandlerName ?? '').trim();

	if (options.entityKind === 'event') {
		const isFormRoot = !options.targetName || options.targetName === 'Form' || options.targetName === 'Форма';
		const eventName = options.eventOrAction.trim();
		const prefix = options.namePrefix ?? '';

		if (isFormRoot) {
			const extInfoEvent = isFormExtInfoEvent(eventName);
			if (extInfoEvent && !findRootExtInfoBlock(updatedForm) && /\n[ ]{2}<extInfo\b[^>]*\/>/.test(updatedForm)) {
				updatedForm = expandSelfClosingExtInfo(updatedForm, '  ');
			}
			const rootOpen = /<form:Form\b[^>]*>/.exec(updatedForm);
			const rootClose = updatedForm.lastIndexOf('</form:Form>');
			const rootExt = findRootExtInfoBlock(updatedForm);

			const rootHandlers = rootOpen && rootClose !== -1
				? findHandlersInXmlRange(updatedForm, rootOpen.index + rootOpen[0].length, rootClose, 2)
				: [];
			const extHandlers = rootExt
				? findHandlersInXmlRange(updatedForm, rootExt.openTagEnd, rootExt.end, rootExt.indent.length + 2)
				: [];
			const allCandidates = [...extHandlers, ...rootHandlers];
			const match = allCandidates.find(
				(h) => h.event === eventName && (!effectiveHandlerName || h.handler === effectiveHandlerName)
			);

			if (match) {
				effectiveHandlerName = match.handler || effectiveHandlerName || `${prefix}${eventName}`;
				const newBlock = updateHandlerBlockWithCallType(match.block, options.callType, match.indent);
				updatedForm = `${updatedForm.slice(0, match.start)}${newBlock}${updatedForm.slice(match.end)}`;
			} else {
				if (!effectiveHandlerName) {
					effectiveHandlerName = `${prefix}${defaultEventHandlerName(undefined, eventName)}`;
				}
				const targetExt = extInfoEvent ? rootExt : undefined;
				const indent = targetExt ? `${targetExt.indent}  ` : '  ';
				const newBlock = [
					`${indent}<handlers xsi:type="form:EventHandlerExtension">`,
					`${indent}  <event>${escapeXml(eventName)}</event>`,
					`${indent}  <name>${escapeXml(effectiveHandlerName)}</name>`,
					`${indent}  <callType>${options.callType}</callType>`,
					`${indent}</handlers>`,
				].join(eol);
				if (targetExt) {
					const closeIdx = targetExt.end - '</extInfo>'.length;
					updatedForm = insertBlockWithNewline(updatedForm, closeIdx, newBlock, true);
				} else {
					const anchorMatch =
						/<saveWindowSettings\b|<autoTitle\b|<autoUrl\b|<attributes\b|<formCommands\b|<parameters\b|<commandInterface\b|<extInfo\b|<\/form:Form>/.exec(
							updatedForm
						);
					const insertPos = anchorMatch ? anchorMatch.index : updatedForm.lastIndexOf('</form:Form>');
					updatedForm = insertBlockWithNewline(updatedForm, insertPos, newBlock, true);
				}
			}
		} else {
			const item = scanAllItemsWithParents(updatedForm).find((i) => i.name === options.targetName);
			if (!item) {
				throw new Error(`Элемент «${options.targetName}» не найден в Form.form.`);
			}
			let itemBlock = item.block;
			const childIndent = `${item.indent}  `;
			const resolvedType = resolveItemTypeFromBlock(itemBlock);
			const useExtInfo = isItemExtInfoEvent(resolvedType, eventName);
			let itemExt = findDirectChildSpans(itemBlock, item.indent.length, 'extInfo')[0];
			if (useExtInfo && itemExt && itemExt.block.endsWith('/>')) {
				itemBlock = expandSelfClosingExtInfo(itemBlock, childIndent);
				itemExt = findDirectChildSpans(itemBlock, item.indent.length, 'extInfo')[0];
			}

			const directHandlers = findHandlersInXmlRange(
				itemBlock,
				itemBlock.indexOf('>') + 1,
				itemBlock.lastIndexOf(`</${item.tagName}>`),
				item.indent.length + 2
			);
			const extHandlers =
				itemExt && !itemExt.block.endsWith('/>')
					? findHandlersInXmlRange(itemBlock, itemExt.openTagEnd, itemExt.end, itemExt.indent.length + 2)
					: [];
			const match = [...extHandlers, ...directHandlers].find(
				(h) => h.event === eventName && (!effectiveHandlerName || h.handler === effectiveHandlerName)
			);

			if (match) {
				effectiveHandlerName = match.handler || effectiveHandlerName || `${prefix}${eventName}`;
				const newBlock = updateHandlerBlockWithCallType(match.block, options.callType, match.indent);
				itemBlock = `${itemBlock.slice(0, match.start)}${newBlock}${itemBlock.slice(match.end)}`;
			} else {
				if (!effectiveHandlerName) {
					effectiveHandlerName = `${prefix}${defaultEventHandlerName(options.targetName, eventName)}`;
				}
				const targetExt = useExtInfo && itemExt && !itemExt.block.endsWith('/>') ? itemExt : undefined;
				const indent = targetExt ? `${targetExt.indent}  ` : childIndent;
				const newBlock = [
					`${indent}<handlers xsi:type="form:EventHandlerExtension">`,
					`${indent}  <event>${escapeXml(eventName)}</event>`,
					`${indent}  <name>${escapeXml(effectiveHandlerName)}</name>`,
					`${indent}  <callType>${options.callType}</callType>`,
					`${indent}</handlers>`,
				].join(eol);
				if (targetExt) {
					itemBlock = insertBlockWithNewline(itemBlock, targetExt.end - '</extInfo>'.length, newBlock, true);
				} else {
					const anchorMatch = /<\/dataPath>|<id>[^<]*<\/id>|<name>[^<]*<\/name>/.exec(itemBlock);
					const insertPos = anchorMatch ? anchorMatch.index + anchorMatch[0].length : itemBlock.indexOf('>') + 1;
					itemBlock = insertBlockWithNewline(itemBlock, insertPos, newBlock, false);
				}
			}
			updatedForm = `${updatedForm.slice(0, item.start)}${itemBlock}${updatedForm.slice(item.end)}`;
		}
	} else {
		// command
		const cmdSpan = scanTopLevelFormChildren(updatedForm, 'formCommands').find(
			(c) => c.name === options.targetName
		);
		if (!cmdSpan) {
			throw new Error(`Команда «${options.targetName}» не найдена в Form.form.`);
		}
		let cmdBlock = cmdSpan.block;
		const cmdChildIndent = `${cmdSpan.indent}  `;
		const actionSpan = findDirectChildSpans(cmdBlock, cmdSpan.indent.length, 'action')[0];

		if (actionSpan) {
			const isExtContainer = /xsi:type="form:FormExtensionCommandHandlerContainer"/.test(actionSpan.block);
			const subTag = isExtContainer ? 'handlers' : 'handler';
			const handlerSpan = findBalancedElementSpans(actionSpan.block, subTag)[0];
			if (handlerSpan) {
				const existingName = /<name>([^<]*)<\/name>/.exec(handlerSpan.block)?.[1]?.trim() ?? '';
				if (!baseHandlerName && existingName && !effectiveHandlerName) {
					baseHandlerName = existingName;
				}
				effectiveHandlerName = effectiveHandlerName || existingName || options.eventOrAction.trim() || options.targetName;
				let newHandlerBlock = handlerSpan.block;
				if (!existingName && effectiveHandlerName) {
					newHandlerBlock = newHandlerBlock.replace(
						new RegExp(`<${subTag}\\b[^>]*>`),
						(open) => `${open}${eol}${handlerSpan.indent}  <name>${escapeXml(effectiveHandlerName)}</name>`
					);
				}
				if (/<callType>[^<]*<\/callType>/.test(newHandlerBlock)) {
					newHandlerBlock = newHandlerBlock.replace(
						/<callType>[^<]*<\/callType>/,
						`<callType>${options.callType}</callType>`
					);
				} else {
					newHandlerBlock = newHandlerBlock.replace(
						new RegExp(`</${subTag}>\\s*$`),
						`${handlerSpan.indent}  <callType>${options.callType}</callType>${eol}${handlerSpan.indent}</${subTag}>`
					);
				}
				const newActionBlock = `${actionSpan.block.slice(0, handlerSpan.start)}${newHandlerBlock}${actionSpan.block.slice(handlerSpan.end)}`;
				cmdBlock = `${cmdBlock.slice(0, actionSpan.start)}${newActionBlock}${cmdBlock.slice(actionSpan.end)}`;
			} else {
				effectiveHandlerName = effectiveHandlerName || options.eventOrAction.trim() || options.targetName;
				const inner = [
					`${actionSpan.indent}<action xsi:type="form:FormCommandHandlerContainer">`,
					`${actionSpan.indent}  <handler>`,
					`${actionSpan.indent}    <name>${escapeXml(effectiveHandlerName)}</name>`,
					`${actionSpan.indent}    <callType>${options.callType}</callType>`,
					`${actionSpan.indent}  </handler>`,
					`${actionSpan.indent}</action>`,
				].join(eol);
				cmdBlock = `${cmdBlock.slice(0, actionSpan.start)}${inner}${cmdBlock.slice(actionSpan.end)}`;
			}
		} else {
			effectiveHandlerName =
				effectiveHandlerName ||
				`${options.namePrefix ?? ''}${options.eventOrAction.trim() || options.targetName}`;
			if (!baseHandlerName) {
				baseHandlerName = options.eventOrAction.trim() || options.targetName;
			}
			const newActionBlock = [
				`${cmdChildIndent}<action xsi:type="form:FormCommandHandlerContainer">`,
				`${cmdChildIndent}  <handler>`,
				`${cmdChildIndent}    <name>${escapeXml(effectiveHandlerName)}</name>`,
				`${cmdChildIndent}    <callType>${options.callType}</callType>`,
				`${cmdChildIndent}  </handler>`,
				`${cmdChildIndent}</action>`,
			].join(eol);
			const anchorMatch = /<modifiesStoredData\b|<representation\b|<currentRowUse\b|<selectedRowsUse\b|<functionalOptions\b|<comment\b|<\/formCommands>/.exec(
				cmdBlock
			);
			const insertPos = anchorMatch ? anchorMatch.index : cmdBlock.lastIndexOf('</formCommands>');
			cmdBlock = insertBlockWithNewline(cmdBlock, insertPos, newActionBlock, true);
		}
		updatedForm = `${updatedForm.slice(0, cmdSpan.start)}${cmdBlock}${updatedForm.slice(cmdSpan.end)}`;
	}

	if (!baseHandlerName) {
		baseHandlerName =
			options.entityKind === 'command'
				? options.eventOrAction.trim() || options.targetName
				: effectiveHandlerName;
	}

	const bslSync = updateBslAnnotationForHandler(
		options.moduleBslText,
		effectiveHandlerName,
		options.callType,
		baseHandlerName,
		{
			entityKind: options.entityKind,
			targetName: options.targetName,
			eventOrAction: options.eventOrAction,
		}
	);

	return {
		formXml: updatedForm,
		moduleBslText: bslSync.updated,
		handlerName: effectiveHandlerName,
		baseHandlerName: bslSync.effectiveBaseName,
		createdStub: bslSync.createdStub,
		formChanged: updatedForm !== options.formXml,
		bslChanged: bslSync.updated !== options.moduleBslText,
	};
}
