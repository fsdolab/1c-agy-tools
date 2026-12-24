/**
 * Pure Node асинхронный сканер 1C:EDT (`.mdo` шапки по 4 КБ/16 КБ, детерминированные пути модулей,
 * извлечение `ObjectStructureSummary`, `CommandsIndexSnapshot` и параллельный пул `node:worker_threads`).
 *
 * ВАЖНО: модуль НЕ должен импортировать `vscode` ни прямо, ни косвенно.
 *
 * @module edtFastScanner
 */

import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { isMainThread, Worker } from 'node:worker_threads';
import type {
	CommandsIndexEntry,
	CommandsIndexGroup,
	CommandsIndexSnapshot,
	CommandsIndexSubsystem,
	CommonAttributeSummary,
	CommonModuleSummary,
	CompactCatalogItem,
	CompactCatalogSnapshot,
	CompactCatalogSource,
	EventSubscriptionSummary,
	FunctionalOptionSummary,
	HttpServiceSummary,
	HttpServiceUrlTemplateSummary,
	MetadataIndexSourceManifestEntry,
	ObjectStructureAttrSummary,
	ObjectStructureSummary,
	ObjectStructureTabularSummary,
	ScheduledJobSummary,
} from '../../shared/metadataIndexContract';
import { METADATA_INDEX_FORMAT_VERSION } from '../../shared/metadataIndexContract';
import { readEdtProjectMetadata } from '../../shared/workspace/layoutScanner';
import {
	formatTypeSummary,
	parseEdtTypeDescription,
	parseMdoXml,
	pickLocalizedText,
	STANDARD_ATTRIBUTE_LABELS,
} from './edtMdoParser';
import {
	EDT_SUPPORT_RULES_FILE,
	parseEdtSupportRulesXml,
	type EdtSupportRulesModel,
} from './edtSupportRules';

const HEAD_INITIAL_BYTES = 4096;
const HEAD_EXPANDED_BYTES = 16384;
export const DEFAULT_HEADER_SCAN_CONCURRENCY = 64;
export const DEFAULT_COMMANDS_SCAN_CONCURRENCY = 48;
export const WORKER_POOL_THRESHOLD = 200;

const TARGET_HEADER_TAGS = new Set([
	'name',
	'synonym',
	'objectBelonging',
	'templateType',
	'defaultForm',
]);

const CHILD_COLLECTION_STOP_TAGS = new Set([
	'attributes',
	'tabularSections',
	'forms',
	'commands',
	'templates',
	'dimensions',
	'resources',
	'enumValues',
	'recalculations',
	'addressingAttributes',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'operations',
	'urlTemplates',
	'channels',
	'tables',
	'cubes',
	'functions',
]);

export interface EdtCollectionMapping {
	readonly configTag: string;
	readonly objectType: string;
	readonly folder: string;
	readonly groupId: string;
	readonly subgroupId?: string;
}

export const EDT_COLLECTION_MAPPINGS: readonly EdtCollectionMapping[] = [
	{ configTag: 'subsystems', objectType: 'Subsystem', folder: 'Subsystems', groupId: 'common', subgroupId: 'common_subsystem' },
	{ configTag: 'commonModules', objectType: 'CommonModule', folder: 'CommonModules', groupId: 'common', subgroupId: 'common_commonmodule' },
	{ configTag: 'sessionParameters', objectType: 'SessionParameter', folder: 'SessionParameters', groupId: 'common', subgroupId: 'common_sessionparam' },
	{ configTag: 'roles', objectType: 'Role', folder: 'Roles', groupId: 'common', subgroupId: 'common_role' },
	{ configTag: 'commonAttributes', objectType: 'CommonAttribute', folder: 'CommonAttributes', groupId: 'common', subgroupId: 'common_commonattribute' },
	{ configTag: 'exchangePlans', objectType: 'ExchangePlan', folder: 'ExchangePlans', groupId: 'common', subgroupId: 'common_exchangeplan' },
	{ configTag: 'filterCriteria', objectType: 'FilterCriterion', folder: 'FilterCriteria', groupId: 'common', subgroupId: 'common_filtercriterion' },
	{ configTag: 'eventSubscriptions', objectType: 'EventSubscription', folder: 'EventSubscriptions', groupId: 'common', subgroupId: 'common_eventsubscription' },
	{ configTag: 'scheduledJobs', objectType: 'ScheduledJob', folder: 'ScheduledJobs', groupId: 'common', subgroupId: 'common_scheduledjob' },
	{ configTag: 'bots', objectType: 'Bot', folder: 'Bots', groupId: 'common', subgroupId: 'common_bot' },
	{ configTag: 'functionalOptions', objectType: 'FunctionalOption', folder: 'FunctionalOptions', groupId: 'common', subgroupId: 'common_functionaloption' },
	{ configTag: 'functionalOptionsParameters', objectType: 'FunctionalOptionsParameter', folder: 'FunctionalOptionsParameters', groupId: 'common', subgroupId: 'common_functionaloptionsparam' },
	{ configTag: 'definedTypes', objectType: 'DefinedType', folder: 'DefinedTypes', groupId: 'common', subgroupId: 'common_definedtype' },
	{ configTag: 'settingsStorages', objectType: 'SettingsStorage', folder: 'SettingsStorages', groupId: 'common', subgroupId: 'common_settingsstorage' },
	{ configTag: 'commonCommands', objectType: 'CommonCommand', folder: 'CommonCommands', groupId: 'common', subgroupId: 'common_commoncommand' },
	{ configTag: 'commandGroups', objectType: 'CommandGroup', folder: 'CommandGroups', groupId: 'common', subgroupId: 'common_commandgroup' },
	{ configTag: 'commonForms', objectType: 'CommonForm', folder: 'CommonForms', groupId: 'common', subgroupId: 'common_commonform' },
	{ configTag: 'commonTemplates', objectType: 'CommonTemplate', folder: 'CommonTemplates', groupId: 'common', subgroupId: 'common_commontemplate' },
	{ configTag: 'commonPictures', objectType: 'CommonPicture', folder: 'CommonPictures', groupId: 'common', subgroupId: 'common_commonpicture' },
	{ configTag: 'xdtoPackages', objectType: 'XDTOPackage', folder: 'XDTOPackages', groupId: 'common', subgroupId: 'common_xdtopackage' },
	{ configTag: 'webServices', objectType: 'WebService', folder: 'WebServices', groupId: 'common', subgroupId: 'common_webservice' },
	{ configTag: 'httpServices', objectType: 'HTTPService', folder: 'HTTPServices', groupId: 'common', subgroupId: 'common_httpservice' },
	{ configTag: 'interfaces', objectType: 'Interface', folder: 'Interfaces', groupId: 'common', subgroupId: 'common_interface' },
	{ configTag: 'wsReferences', objectType: 'WSReference', folder: 'WSReferences', groupId: 'common', subgroupId: 'common_wsreference' },
	{ configTag: 'webSocketClients', objectType: 'WebSocketClient', folder: 'WebSocketClients', groupId: 'common', subgroupId: 'common_websocketclient' },
	{ configTag: 'integrationServices', objectType: 'IntegrationService', folder: 'IntegrationServices', groupId: 'common', subgroupId: 'common_integrationservice' },
	{ configTag: 'styleItems', objectType: 'StyleItem', folder: 'StyleItems', groupId: 'common', subgroupId: 'common_styleitem' },
	{ configTag: 'styles', objectType: 'Style', folder: 'Styles', groupId: 'common', subgroupId: 'common_style' },
	{ configTag: 'languages', objectType: 'Language', folder: 'Languages', groupId: 'common', subgroupId: 'common_language' },
	{ configTag: 'paletteColors', objectType: 'PaletteColor', folder: 'PaletteColors', groupId: 'common', subgroupId: 'common_palettecolor' },
	{ configTag: 'queues', objectType: 'Queue', folder: 'Queues', groupId: 'common', subgroupId: 'common_queue' },
	{ configTag: 'constants', objectType: 'Constant', folder: 'Constants', groupId: 'constants' },
	{ configTag: 'catalogs', objectType: 'Catalog', folder: 'Catalogs', groupId: 'catalogs' },
	{ configTag: 'documents', objectType: 'Document', folder: 'Documents', groupId: 'documents' },
	{ configTag: 'documentNumerators', objectType: 'DocumentNumerator', folder: 'DocumentNumerators', groupId: 'documents', subgroupId: 'documentNumerators' },
	{ configTag: 'sequences', objectType: 'Sequence', folder: 'Sequences', groupId: 'documents', subgroupId: 'sequences' },
	{ configTag: 'documentJournals', objectType: 'DocumentJournal', folder: 'DocumentJournals', groupId: 'documentJournals' },
	{ configTag: 'enums', objectType: 'Enum', folder: 'Enums', groupId: 'enums' },
	{ configTag: 'reports', objectType: 'Report', folder: 'Reports', groupId: 'reports' },
	{ configTag: 'dataProcessors', objectType: 'DataProcessor', folder: 'DataProcessors', groupId: 'dataProcessors' },
	{ configTag: 'chartsOfCharacteristicTypes', objectType: 'ChartOfCharacteristicTypes', folder: 'ChartsOfCharacteristicTypes', groupId: 'chartOfCharacteristicTypes' },
	{ configTag: 'chartsOfAccounts', objectType: 'ChartOfAccounts', folder: 'ChartsOfAccounts', groupId: 'chartOfAccounts' },
	{ configTag: 'chartsOfCalculationTypes', objectType: 'ChartOfCalculationTypes', folder: 'ChartsOfCalculationTypes', groupId: 'chartOfCalculationTypes' },
	{ configTag: 'informationRegisters', objectType: 'InformationRegister', folder: 'InformationRegisters', groupId: 'informationRegisters' },
	{ configTag: 'accumulationRegisters', objectType: 'AccumulationRegister', folder: 'AccumulationRegisters', groupId: 'accumulationRegisters' },
	{ configTag: 'accountingRegisters', objectType: 'AccountingRegister', folder: 'AccountingRegisters', groupId: 'accountingRegisters' },
	{ configTag: 'calculationRegisters', objectType: 'CalculationRegister', folder: 'CalculationRegisters', groupId: 'calculationRegisters' },
	{ configTag: 'businessProcesses', objectType: 'BusinessProcess', folder: 'BusinessProcesses', groupId: 'businessProcesses' },
	{ configTag: 'tasks', objectType: 'Task', folder: 'Tasks', groupId: 'tasks' },
	{ configTag: 'externalDataSources', objectType: 'ExternalDataSource', folder: 'ExternalDataSources', groupId: 'externalDataSources' },
];

const COMMAND_OBJECT_FOLDERS: ReadonlyArray<{ readonly folder: string; readonly mdKind: string }> = [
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

const KIND_STANDARD_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
	catalog: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'IsFolder', 'Owner', 'Parent', 'Description', 'Code'],
	document: ['Ref', 'DeletionMark', 'Date', 'Number', 'Posted'],
	enum: ['Order', 'Ref'],
	chartOfCharacteristicTypes: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'ValueType', 'IsFolder', 'Parent', 'Description', 'Code'],
	chartOfAccounts: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'Parent', 'Description', 'Code', 'Order', 'Type', 'OffBalance'],
	chartOfCalculationTypes: ['PredefinedDataName', 'Predefined', 'Ref', 'DeletionMark', 'Description', 'Code'],
	exchangePlan: ['Ref', 'DeletionMark', 'Code', 'Description', 'ThisNode', 'SentNo', 'ReceivedNo'],
	businessProcess: ['Ref', 'DeletionMark', 'Date', 'Number', 'Started', 'Completed', 'HeadTask'],
	task: ['Ref', 'DeletionMark', 'Date', 'Number', 'Executed', 'RoutePoint', 'BusinessProcess'],
	informationRegister: ['Active', 'LineNumber', 'Recorder', 'Period'],
	accumulationRegister: ['Active', 'LineNumber', 'Recorder', 'Period', 'RecordType'],
	accountingRegister: ['Active', 'Period', 'Recorder', 'LineNumber', 'Account', 'AccountDr', 'AccountCr'],
	calculationRegister: ['Active', 'Recorder', 'LineNumber', 'RegistrationPeriod', 'CalculationType', 'ReversingEntry'],
	documentJournal: ['Type', 'Ref', 'Date', 'Number', 'Posted', 'DeletionMark'],
};

const GROUP_CANONICAL_ALIASES: Readonly<Record<string, string>> = {
	NavigationPanelImportant: 'FormNavigationPanelImportant',
	NavigationPanelGoTo: 'FormNavigationPanelGoTo',
	NavigationPanelSeeAlso: 'FormNavigationPanelSeeAlso',
	CommandBarImportant: 'FormCommandBarImportant',
	CommandBarCreateBasedOn: 'FormCommandBarCreateBasedOn',
};

export interface FastMdoHeader {
	readonly uuid: string;
	readonly name: string;
	readonly synonym: string;
	readonly objectBelonging?: string;
	readonly templateKind?: string;
	readonly defaultForm?: string;
	readonly rootTag?: string;
	readonly mtimeMs?: number;
	readonly size?: number;
	readonly exists?: boolean;
}

export interface FastScannerOptions {
	readonly concurrency?: number;
	readonly useWorkers?: boolean;
}

export interface HeaderScanInput {
	readonly id: string;
	readonly mdoPath: string;
}

export interface HeaderScanResult {
	readonly id: string;
	readonly header: FastMdoHeader;
}

export interface StructureScanInput {
	readonly id: string;
	readonly mdoPath: string;
	readonly mdoRelPath?: string;
	readonly languageCode?: string;
}

export interface StructureScanResult {
	readonly id: string;
	readonly summary?: ObjectStructureSummary;
}

export interface CommandObjectScanInput {
	readonly folder: string;
	readonly mdKind: string;
	readonly entryName: string;
	readonly objDir: string;
}

export interface CommandObjectScanOutput {
	readonly objectKey: string;
	readonly objectTitle: string;
	readonly commands: ReadonlyArray<{
		readonly command: string;
		readonly name: string;
		readonly title: string;
		readonly sourceKind: 'ObjectCommand';
		readonly ownerObject: string;
		readonly ownerTitle: string;
		readonly defaultGroup: string;
		readonly group: string;
		readonly representation: string;
		readonly toolTip: string;
		readonly category?: string;
		readonly parameterTypes: readonly string[];
	}>;
}

export interface DiscoveredEdtSourceAsync {
	readonly kind: 'main' | 'extension' | 'external';
	readonly id: string;
	readonly label: string;
	readonly projectDir: string;
	readonly srcDir: string;
	readonly configMdoPath: string;
}

export interface EdtFastCatalogScanResult {
	readonly snapshot: CompactCatalogSnapshot;
	readonly supportBySource: ReadonlyMap<string, EdtSupportRulesModel>;
	readonly manifestEntries: readonly MetadataIndexSourceManifestEntry[];
}

export function normalizePosixRel(fromRoot: string, targetPath: string): string {
	return path.relative(fromRoot, targetPath).replace(/\\/g, '/');
}

function decodeXmlEntities(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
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

function asString(v: unknown): string {
	if (typeof v === 'string') {
		return v;
	}
	if (typeof v === 'number' || typeof v === 'boolean') {
		return String(v);
	}
	if (isRecord(v) && typeof v['#text'] === 'string') {
		return v['#text'];
	}
	return '';
}

function toBool(v: unknown, defaultValue = false): boolean {
	if (typeof v === 'boolean') {
		return v;
	}
	const s = asString(v).trim().toLowerCase();
	if (s === 'true' || s === '1') {
		return true;
	}
	if (s === 'false' || s === '0') {
		return false;
	}
	return defaultValue;
}

function formatSchemaVersion(rawCompat: string): string {
	if (!rawCompat) {
		return '';
	}
	const m = /Version(\d+)_(\d+)_(\d+)/.exec(rawCompat);
	if (m) {
		return `${m[1]}.${m[2]}.${m[3]}`;
	}
	return rawCompat;
}

interface ParsedHeaderState {
	readonly header: FastMdoHeader;
	readonly rootClosed: boolean;
	readonly stoppedOnCollection: boolean;
	readonly openTargetTag: string;
	readonly seenName: boolean;
	readonly seenSynonym: boolean;
}

function parseFastMdoHeaderInternal(text: string, fallbackName: string): ParsedHeaderState {
	const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	const rootOpen = /<mdclass:([A-Za-z0-9_]+)\b([^>]*)>/.exec(cleanText);
	const uuidMatch = rootOpen ? /\buuid="([^"]+)"/.exec(rootOpen[2]) : /\buuid="([^"]+)"/.exec(cleanText);
	const rootTag = rootOpen?.[1];

	let name = '';
	let objectBelonging: string | undefined;
	let templateKind: string | undefined;
	let defaultForm: string | undefined;
	let synonym = '';
	let fallbackSyn = '';
	let seenName = false;
	let seenSynonym = false;
	let rootClosed = false;
	let stoppedOnCollection = false;

	const bodyStart = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	let depth = 0;
	let pos = bodyStart;
	let currentRootTag = '';
	let currentRootInnerStart = -1;

	while (pos < cleanText.length) {
		const lt = cleanText.indexOf('<', pos);
		if (lt < 0) {
			break;
		}
		if (cleanText.startsWith('<!--', lt)) {
			const endC = cleanText.indexOf('-->', lt + 4);
			if (endC < 0) {
				break;
			}
			pos = endC + 3;
			continue;
		}
		if (cleanText.startsWith('<?', lt)) {
			const endPi = cleanText.indexOf('?>', lt + 2);
			if (endPi < 0) {
				break;
			}
			pos = endPi + 2;
			continue;
		}
		const gt = cleanText.indexOf('>', lt + 1);
		if (gt < 0) {
			break;
		}
		const tagBody = cleanText.slice(lt + 1, gt);
		const tagEnd = gt + 1;
		if (tagBody.startsWith('/')) {
			if (depth === 0) {
				rootClosed = true;
				break;
			}
			depth -= 1;
			if (depth === 0 && currentRootTag) {
				const inner = cleanText.slice(currentRootInnerStart, lt);
				if (currentRootTag === 'name') {
					seenName = true;
					if (!name) {
						name = decodeXmlEntities(inner).trim();
					}
				} else if (currentRootTag === 'objectBelonging' && !objectBelonging) {
					objectBelonging = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'templateType' && !templateKind) {
					templateKind = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'defaultForm' && !defaultForm) {
					defaultForm = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'synonym') {
					seenSynonym = true;
					const kMatch = /<key>([^<]*)<\/key>/.exec(inner);
					const vMatch = /<value>([^<]*)<\/value>/.exec(inner);
					const k = kMatch ? decodeXmlEntities(kMatch[1]).trim().toLowerCase() : '';
					const v = vMatch ? decodeXmlEntities(vMatch[1]) : '';
					if (!fallbackSyn && v) {
						fallbackSyn = v;
					}
					if (k === 'ru' && v && !synonym) {
						synonym = v;
					}
				}
				currentRootTag = '';
				currentRootInnerStart = -1;
			}
			pos = tagEnd;
			continue;
		}

		const selfClosing = tagBody.trimEnd().endsWith('/');
		if (!selfClosing) {
			if (depth === 0) {
				const nm = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(tagBody);
				const tagName = nm ? nm[1] : '';
				if (CHILD_COLLECTION_STOP_TAGS.has(tagName)) {
					stoppedOnCollection = true;
					break;
				}
				if (TARGET_HEADER_TAGS.has(tagName)) {
					currentRootTag = tagName;
					currentRootInnerStart = tagEnd;
				}
			}
			depth += 1;
		}
		pos = tagEnd;
	}

	return {
		header: {
			uuid: uuidMatch ? uuidMatch[1] : '',
			name: name || fallbackName,
			synonym: synonym || fallbackSyn,
			...(objectBelonging ? { objectBelonging } : {}),
			...(templateKind ? { templateKind } : {}),
			...(defaultForm ? { defaultForm } : {}),
			...(rootTag ? { rootTag } : {}),
		},
		rootClosed,
		stoppedOnCollection,
		openTargetTag: currentRootTag,
		seenName,
		seenSynonym,
	};
}

/**
 * Синхронный/чистый разбор шапки `.mdo` из готового буфера или строки с ранним выходом
 * до дочерних коллекций (`<attributes`, `<tabularSections`, `<forms`, `<commands`, ...).
 */
export function parseFastMdoHeaderFromXml(text: string, fallbackName = ''): FastMdoHeader {
	return parseFastMdoHeaderInternal(text, fallbackName).header;
}

/**
 * Асинхронно читает шапку `.mdo` чанком 4 КБ, расширяя чтение до 16 КБ только при незакрытых
 * тегах шапки (`<name>`, `<synonym>`, `<objectBelonging>`, `<templateType>`, `<defaultForm>`).
 */
export async function readMdoHeaderAsync(mdoPath: string): Promise<FastMdoHeader> {
	const fallbackName = path.basename(mdoPath, '.mdo');
	let fd: fs.FileHandle | undefined;
	try {
		fd = await fs.open(mdoPath, 'r');
		const st = await fd.stat();
		const buf = Buffer.allocUnsafe(Math.min(HEAD_EXPANDED_BYTES, Math.max(HEAD_INITIAL_BYTES, st.size)));
		const firstRead = await fd.read(buf, 0, Math.min(HEAD_INITIAL_BYTES, buf.length), 0);
		let totalBytes = firstRead.bytesRead;
		let headText = buf.subarray(0, totalBytes).toString('utf8');
		let parsed = parseFastMdoHeaderInternal(headText, fallbackName);

		const needsExpand =
			totalBytes >= HEAD_INITIAL_BYTES &&
			st.size > totalBytes &&
			!parsed.rootClosed &&
			!parsed.stoppedOnCollection &&
			(parsed.openTargetTag !== '' || !parsed.seenName || !parsed.seenSynonym);

		if (needsExpand && buf.length > totalBytes) {
			const secondRead = await fd.read(buf, totalBytes, buf.length - totalBytes, totalBytes);
			if (secondRead.bytesRead > 0) {
				totalBytes += secondRead.bytesRead;
				headText = buf.subarray(0, totalBytes).toString('utf8');
				parsed = parseFastMdoHeaderInternal(headText, fallbackName);
			}
		}

		return {
			...parsed.header,
			mtimeMs: st.mtimeMs,
			size: st.size,
			exists: true,
		};
	} catch {
		return {
			uuid: '',
			name: fallbackName,
			synonym: '',
			exists: false,
		};
	} finally {
		if (fd) {
			await fd.close().catch(() => undefined);
		}
	}
}

export interface DeterministicOpenInfo {
	readonly action: 'form' | 'module' | 'properties';
	readonly relativePath: string;
	readonly moduleRelativePath?: string;
	readonly formRelPath?: string;
}

/**
 * Детерминированно вычисляет пути модулей и форм объекта по правилам 1C:EDT и `OBJECT_MODULE_KINDS_BY_TYPE`
 * без ~80k синхронных проверок `fs.existsSync`.
 */
export function resolveDeterministicOpenDescriptor(
	projectRoot: string,
	objectType: string,
	objDir: string,
	mdoRel: string
): DeterministicOpenInfo {
	if (objectType === 'CommonForm') {
		const formRel = normalizePosixRel(projectRoot, path.join(objDir, 'Form.form'));
		const modRel = normalizePosixRel(projectRoot, path.join(objDir, 'Module.bsl'));
		return {
			action: 'form',
			relativePath: formRel,
			moduleRelativePath: modRel,
			formRelPath: formRel,
		};
	}
	if (
		objectType === 'CommonModule' ||
		objectType === 'HTTPService' ||
		objectType === 'WebService' ||
		objectType === 'IntegrationService' ||
		objectType === 'Bot'
	) {
		return {
			action: 'module',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'Module.bsl')),
		};
	}
	if (objectType === 'CommonCommand') {
		return {
			action: 'module',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'CommandModule.bsl')),
		};
	}
	if (objectType === 'Constant') {
		return {
			action: 'properties',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'ValueManagerModule.bsl')),
		};
	}
	if (
		objectType === 'DocumentJournal' ||
		objectType === 'Enum' ||
		objectType === 'FilterCriterion' ||
		objectType === 'SettingsStorage'
	) {
		return {
			action: 'properties',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'ManagerModule.bsl')),
		};
	}
	if (
		objectType === 'InformationRegister' ||
		objectType === 'AccumulationRegister' ||
		objectType === 'AccountingRegister' ||
		objectType === 'CalculationRegister'
	) {
		return {
			action: 'properties',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'RecordSetModule.bsl')),
		};
	}
	if (
		objectType === 'Catalog' ||
		objectType === 'Document' ||
		objectType === 'Report' ||
		objectType === 'DataProcessor' ||
		objectType === 'ChartOfCharacteristicTypes' ||
		objectType === 'ChartOfAccounts' ||
		objectType === 'ChartOfCalculationTypes' ||
		objectType === 'ExchangePlan' ||
		objectType === 'BusinessProcess' ||
		objectType === 'Task' ||
		objectType === 'ExternalDataProcessor' ||
		objectType === 'ExternalReport'
	) {
		return {
			action: 'properties',
			relativePath: mdoRel,
			moduleRelativePath: normalizePosixRel(projectRoot, path.join(objDir, 'ObjectModule.bsl')),
		};
	}
	return {
		action: 'properties',
		relativePath: mdoRel,
	};
}

function extractCommonModuleSummary(root: Record<string, unknown>): CommonModuleSummary {
	return {
		global: toBool(root.global),
		server: toBool(root.server),
		serverCall: toBool(root.serverCall),
		clientManagedApplication: toBool(root.clientManagedApplication),
		clientOrdinaryApplication: toBool(root.clientOrdinaryApplication),
		externalConnection: toBool(root.externalConnection),
		privileged: toBool(root.privileged),
		returnValuesReuse: asString(root.returnValuesReuse).trim() || 'DontUse',
	};
}

function extractEventSubscriptionSummary(root: Record<string, unknown>): EventSubscriptionSummary {
	let source: string[] | undefined;
	if (isRecord(root.source)) {
		const types = parseEdtTypeDescription(root.source).types;
		if (types.length > 0) {
			source = types;
		}
	} else if (root.source !== undefined) {
		const raw = asArray<unknown>(root.source).map((x) => asString(x).trim()).filter(Boolean);
		if (raw.length > 0) {
			source = raw;
		}
	}
	const event = asString(root.event).trim() || undefined;
	const handler = asString(root.handler).trim() || undefined;
	return {
		...(source ? { source } : {}),
		...(event ? { event } : {}),
		...(handler ? { handler } : {}),
	};
}

function extractScheduledJobSummary(root: Record<string, unknown>): ScheduledJobSummary {
	const methodName = asString(root.methodName).trim() || undefined;
	const key = asString(root.key).trim() || undefined;
	return {
		...(methodName ? { methodName } : {}),
		...(root.use !== undefined ? { use: toBool(root.use) } : {}),
		...(root.predefined !== undefined ? { predefined: toBool(root.predefined) } : {}),
		...(key ? { key } : {}),
	};
}

function extractFunctionalOptionSummary(root: Record<string, unknown>): FunctionalOptionSummary {
	const location = asString(root.location).trim() || undefined;
	const content = asArray<unknown>(root.content)
		.map((c) => asString(c).trim())
		.filter(Boolean);
	return {
		...(location ? { location } : {}),
		...(root.privilegedGetMode !== undefined ? { privilegedGetMode: toBool(root.privilegedGetMode) } : {}),
		...(content.length > 0 ? { content } : {}),
	};
}

function extractCommonAttributeSummary(root: Record<string, unknown>): CommonAttributeSummary {
	const type = isRecord(root.type) ? parseEdtTypeDescription(root.type).types : [];
	const autoUse = asString(root.autoUse).trim() || undefined;
	const content: Array<{ readonly mdObject: string; readonly use: string }> = [];
	for (const entry of asArray<unknown>(root.content)) {
		if (!isRecord(entry)) {
			continue;
		}
		const mdObject = asString(entry.metadata ?? entry.mdObject).trim();
		const use = asString(entry.use ?? entry.autoRecord).trim() || 'Use';
		if (mdObject) {
			content.push({ mdObject, use });
		}
	}
	return {
		...(type.length > 0 ? { type } : {}),
		...(autoUse ? { autoUse } : {}),
		...(content.length > 0 ? { content } : {}),
	};
}

function extractHttpServiceSummary(root: Record<string, unknown>): HttpServiceSummary {
	const rootURL = asString(root.rootURL).trim() || undefined;
	const urlTemplates: HttpServiceUrlTemplateSummary[] = [];
	for (const tpl of asArray<unknown>(root.urlTemplates)) {
		if (!isRecord(tpl)) {
			continue;
		}
		const name = asString(tpl.name).trim();
		if (!name) {
			continue;
		}
		const template = asString(tpl.template).trim() || undefined;
		const methods: Array<{ readonly name: string; readonly httpMethod?: string; readonly handler?: string }> = [];
		for (const m of asArray<unknown>(tpl.methods)) {
			if (!isRecord(m)) {
				continue;
			}
			const mName = asString(m.name).trim();
			if (!mName) {
				continue;
			}
			const httpMethod = asString(m.httpMethod).trim() || undefined;
			const handler = asString(m.handler).trim() || undefined;
			methods.push({
				name: mName,
				...(httpMethod ? { httpMethod } : {}),
				...(handler ? { handler } : {}),
			});
		}
		urlTemplates.push({
			name,
			...(template ? { template } : {}),
			...(methods.length > 0 ? { methods } : {}),
		});
	}
	return {
		...(rootURL ? { rootURL } : {}),
		...(urlTemplates.length > 0 ? { urlTemplates } : {}),
	};
}

function buildStdAttrInfo(
	kind: string,
	node: Record<string, unknown>,
	languageCode: string,
	extraNames: readonly string[] = []
): { readonly standardAttributes: string[]; readonly standardAttributeSynonyms: Record<string, string> } {
	const set = new Set<string>(KIND_STANDARD_ATTRIBUTES[kind] ?? []);
	const synonyms: Record<string, string> = {};
	for (const std of asArray<unknown>(node.standardAttributes)) {
		if (!isRecord(std)) {
			continue;
		}
		const name = asString(std.name).trim();
		if (!name) {
			continue;
		}
		set.add(name);
		const syn = pickLocalizedText(std.synonym, languageCode);
		if (syn) {
			synonyms[name] = syn;
		}
	}
	for (const extra of extraNames) {
		set.add(extra);
	}
	for (const name of set) {
		if (!synonyms[name] && STANDARD_ATTRIBUTE_LABELS[name]) {
			synonyms[name] = STANDARD_ATTRIBUTE_LABELS[name];
		}
	}
	return {
		standardAttributes: Array.from(set),
		standardAttributeSynonyms: synonyms,
	};
}

/**
 * Извлекает компактную сводку структуры объекта `ObjectStructureSummary` (включая все BSL-поля из R1).
 */
export function extractObjectStructureSummary(
	mdoXml: string,
	meta?: {
		readonly fallbackName?: string;
		readonly mdoRelPath?: string;
		readonly mtimeMs?: number;
		readonly size?: number;
		readonly languageCode?: string;
	}
): ObjectStructureSummary {
	const languageCode = meta?.languageCode ?? 'ru';
	const { kind, root } = parseMdoXml(mdoXml);
	const internalName = asString(root.name).trim() || meta?.fallbackName || '';
	const synonym = pickLocalizedText(root.synonym, languageCode) || undefined;
	const uuid = asString(root['@_uuid']).trim() || undefined;
	const objectBelonging = asString(root.objectBelonging).trim() || undefined;

	const childSynonyms: Record<string, string> = {};
	const commandSynonyms: Record<string, string> = {};

	const mapAttrNodes = (nodes: unknown, prefix = ''): ObjectStructureAttrSummary[] => {
		const out: ObjectStructureAttrSummary[] = [];
		for (const item of asArray<unknown>(nodes)) {
			if (!isRecord(item)) {
				continue;
			}
			const name = asString(item.name).trim();
			if (!name) {
				continue;
			}
			const attrSyn = pickLocalizedText(item.synonym, languageCode);
			if (attrSyn) {
				childSynonyms[prefix ? `${prefix}.${name}` : name] = attrSyn;
			}
			const typeStr = formatTypeSummary(parseEdtTypeDescription(item.type));
			out.push({
				name,
				...(attrSyn ? { synonym: attrSyn } : {}),
				...(typeStr ? { type: typeStr } : {}),
			});
		}
		return out;
	};

	const attributes = mapAttrNodes(root.attributes);
	const tabularSections: ObjectStructureTabularSummary[] = [];
	for (const tsNode of asArray<unknown>(root.tabularSections)) {
		if (!isRecord(tsNode)) {
			continue;
		}
		const tsName = asString(tsNode.name).trim();
		if (!tsName) {
			continue;
		}
		const tsSyn = pickLocalizedText(tsNode.synonym, languageCode);
		if (tsSyn) {
			childSynonyms[tsName] = tsSyn;
		}
		const tsStd = buildStdAttrInfo('tabularSection', tsNode, languageCode, ['LineNumber']);
		tabularSections.push({
			name: tsName,
			...(tsSyn ? { synonym: tsSyn } : {}),
			attributes: mapAttrNodes(tsNode.attributes, tsName),
			...(Object.keys(tsStd.standardAttributeSynonyms).length > 0
				? { standardAttributeSynonyms: tsStd.standardAttributeSynonyms }
				: {}),
		});
	}

	const extractSimpleNames = (nodes: unknown, isCommand = false): string[] => {
		const result: string[] = [];
		for (const item of asArray<unknown>(nodes)) {
			if (!isRecord(item)) {
				continue;
			}
			const n = asString(item.name).trim();
			if (!n) {
				continue;
			}
			result.push(n);
			const syn = pickLocalizedText(item.synonym, languageCode);
			if (syn) {
				childSynonyms[n] = syn;
				if (isCommand) {
					commandSynonyms[n] = syn;
				}
			}
		}
		return result;
	};

	const forms = extractSimpleNames(root.forms);
	const templates = extractSimpleNames(root.templates);
	const commands = extractSimpleNames(root.commands, true);

	const dimensions = extractSimpleNames(root.dimensions);
	const resources = extractSimpleNames(root.resources);
	const enumValues = extractSimpleNames(root.enumValues);
	const recalculations = extractSimpleNames(root.recalculations);
	const addressingAttributes = extractSimpleNames(root.addressingAttributes);
	const columns = extractSimpleNames(root.columns);
	const accountingFlags = extractSimpleNames(root.accountingFlags);
	const extDimensionAccountingFlags = extractSimpleNames(root.extDimensionAccountingFlags);
	const operations = extractSimpleNames(root.operations);
	const urlTemplates = extractSimpleNames(root.urlTemplates);
	const channels = extractSimpleNames(root.channels);
	const tables = extractSimpleNames(root.tables);
	const cubes = extractSimpleNames(root.cubes);
	const functions = extractSimpleNames(root.functions);

	const stdInfo = buildStdAttrInfo(kind, root, languageCode);

	const definedTypes = kind === 'definedType' && isRecord(root.type)
		? parseEdtTypeDescription(root.type).types
		: undefined;
	const registerRecords = asArray<unknown>(root.registerRecords)
		.map((r) => asString(r).trim())
		.filter(Boolean);

	return {
		kind,
		internalName,
		...(synonym ? { synonym } : {}),
		...(uuid ? { uuid } : {}),
		...(objectBelonging ? { objectBelonging } : {}),
		...(meta?.mdoRelPath ? { mdoRelPath: meta.mdoRelPath } : {}),
		...(meta?.mtimeMs !== undefined ? { mtimeMs: meta.mtimeMs } : {}),
		...(meta?.size !== undefined ? { size: meta.size } : {}),
		attributes,
		tabularSections,
		forms,
		templates,
		commands,
		...(dimensions.length > 0 ? { dimensions } : {}),
		...(resources.length > 0 ? { resources } : {}),
		...(enumValues.length > 0 ? { enumValues } : {}),
		...(recalculations.length > 0 ? { recalculations } : {}),
		...(addressingAttributes.length > 0 ? { addressingAttributes } : {}),
		...(columns.length > 0 ? { columns } : {}),
		...(accountingFlags.length > 0 ? { accountingFlags } : {}),
		...(extDimensionAccountingFlags.length > 0 ? { extDimensionAccountingFlags } : {}),
		...(operations.length > 0 ? { operations } : {}),
		...(urlTemplates.length > 0 ? { urlTemplates } : {}),
		...(channels.length > 0 ? { channels } : {}),
		...(tables.length > 0 ? { tables } : {}),
		...(cubes.length > 0 ? { cubes } : {}),
		...(functions.length > 0 ? { functions } : {}),
		...(stdInfo.standardAttributes.length > 0 ? { standardAttributes: stdInfo.standardAttributes } : {}),
		...(Object.keys(stdInfo.standardAttributeSynonyms).length > 0 ? { standardAttributeSynonyms: stdInfo.standardAttributeSynonyms } : {}),
		...(Object.keys(childSynonyms).length > 0 ? { childSynonyms } : {}),
		...(Object.keys(commandSynonyms).length > 0 ? { commandSynonyms } : {}),
		...(kind === 'commonModule' ? { commonModule: extractCommonModuleSummary(root) } : {}),
		...(definedTypes && definedTypes.length > 0 ? { definedTypes } : {}),
		...(registerRecords.length > 0 ? { registerRecords } : {}),
		...(kind === 'eventSubscription' ? { eventSubscription: extractEventSubscriptionSummary(root) } : {}),
		...(kind === 'scheduledJob' ? { scheduledJob: extractScheduledJobSummary(root) } : {}),
		...(kind === 'functionalOption' ? { functionalOption: extractFunctionalOptionSummary(root) } : {}),
		...(kind === 'commonAttribute' ? { commonAttribute: extractCommonAttributeSummary(root) } : {}),
		...(kind === 'httpService' ? { httpService: extractHttpServiceSummary(root) } : {}),
	};
}

export async function runWithBoundedConcurrency<T>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<void>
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
			await worker(items[idx], idx);
		}
	});
	await Promise.all(runners);
}

/**
 * Ищет скомпилированный бандл воркера `out/features/metadata/edtScannerWorker.js`
 * относительно как `out/extension.js`, так и `out/test/metadata/*.node.js`.
 */
export function resolveEdtScannerWorkerPath(): string | undefined {
	const candidates = [
		path.join(__dirname, 'edtScannerWorker.js'),
		path.join(__dirname, 'features', 'metadata', 'edtScannerWorker.js'),
		path.resolve(__dirname, '..', '..', 'features', 'metadata', 'edtScannerWorker.js'),
		path.resolve(__dirname, '..', 'features', 'metadata', 'edtScannerWorker.js'),
		path.resolve(__dirname, '..', '..', '..', 'out', 'features', 'metadata', 'edtScannerWorker.js'),
	];
	for (const candidate of candidates) {
		try {
			if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
				return candidate;
			}
		} catch {
			// ignore
		}
	}
	return undefined;
}

async function runWorkerPoolChunks<TIn, TOut>(
	workerPath: string,
	task: 'scanHeaders' | 'scanStructures' | 'scanCommands',
	items: readonly TIn[]
): Promise<TOut[]> {
	const cpuCount = Math.max(1, os.cpus().length - 1);
	const workerCount = Math.min(cpuCount, 4, items.length);
	const chunkSize = Math.ceil(items.length / workerCount);
	const chunks: Array<{ readonly chunkId: number; readonly items: readonly TIn[] }> = [];
	for (let i = 0; i < items.length; i += chunkSize) {
		chunks.push({ chunkId: chunks.length, items: items.slice(i, i + chunkSize) });
	}

	const workers: Worker[] = [];
	try {
		const chunkOutputs = await Promise.all(
			chunks.map(
				(chunk) =>
					new Promise<TOut[]>((resolve, reject) => {
						const worker = new Worker(workerPath);
						workers.push(worker);
						let settled = false;
						const finishError = (err: unknown): void => {
							if (settled) {
								return;
							}
							settled = true;
							reject(err instanceof Error ? err : new Error(String(err)));
						};
						worker.once('message', (msg: { chunkId?: number; results?: TOut[]; error?: string }) => {
							if (settled) {
								return;
							}
							settled = true;
							if (msg.error) {
								reject(new Error(msg.error));
								return;
							}
							resolve(msg.results ?? []);
						});
						worker.once('error', finishError);
						worker.once('exit', (code) => {
							if (!settled) {
								settled = true;
								reject(new Error(`edtScannerWorker exited unexpectedly with code ${code}`));
							}
						});
						worker.postMessage({ task, chunkId: chunk.chunkId, items: chunk.items });
					})
			)
		);
		return chunkOutputs.flat();
	} finally {
		await Promise.allSettled(workers.map((w) => w.terminate()));
	}
}

export async function scanMdoHeadersInProcess(
	items: readonly HeaderScanInput[],
	concurrency = DEFAULT_HEADER_SCAN_CONCURRENCY
): Promise<HeaderScanResult[]> {
	const results = new Array<HeaderScanResult>(items.length);
	await runWithBoundedConcurrency(items, concurrency, async (item, idx) => {
		const header = await readMdoHeaderAsync(item.mdoPath);
		results[idx] = { id: item.id, header };
	});
	return results;
}

export async function scanMdoHeadersAsync(
	items: readonly HeaderScanInput[],
	options?: FastScannerOptions
): Promise<HeaderScanResult[]> {
	if (items.length === 0) {
		return [];
	}
	const workerPath = isMainThread && options?.useWorkers !== false && items.length >= WORKER_POOL_THRESHOLD
		? resolveEdtScannerWorkerPath()
		: undefined;
	if (workerPath) {
		try {
			return await runWorkerPoolChunks<HeaderScanInput, HeaderScanResult>(workerPath, 'scanHeaders', items);
		} catch {
			// Прозрачный fallback в текущий процесс
		}
	}
	return scanMdoHeadersInProcess(items, options?.concurrency ?? DEFAULT_HEADER_SCAN_CONCURRENCY);
}

export async function scanObjectStructuresInProcess(
	items: readonly StructureScanInput[],
	concurrency = DEFAULT_HEADER_SCAN_CONCURRENCY
): Promise<StructureScanResult[]> {
	const results = new Array<StructureScanResult>(items.length);
	await runWithBoundedConcurrency(items, concurrency, async (item, idx) => {
		try {
			const [st, xml] = await Promise.all([
				fs.stat(item.mdoPath),
				fs.readFile(item.mdoPath, 'utf8'),
			]);
			const summary = extractObjectStructureSummary(xml, {
				fallbackName: path.basename(item.mdoPath, '.mdo'),
				mdoRelPath: item.mdoRelPath,
				mtimeMs: st.mtimeMs,
				size: st.size,
				languageCode: item.languageCode,
			});
			results[idx] = { id: item.id, summary };
		} catch {
			results[idx] = { id: item.id, summary: undefined };
		}
	});
	return results;
}

export async function scanObjectStructuresAsync(
	items: readonly StructureScanInput[],
	options?: FastScannerOptions
): Promise<StructureScanResult[]> {
	if (items.length === 0) {
		return [];
	}
	const workerPath = isMainThread && options?.useWorkers !== false && items.length >= WORKER_POOL_THRESHOLD
		? resolveEdtScannerWorkerPath()
		: undefined;
	if (workerPath) {
		try {
			return await runWorkerPoolChunks<StructureScanInput, StructureScanResult>(workerPath, 'scanStructures', items);
		} catch {
			// Прозрачный fallback в текущий процесс
		}
	}
	return scanObjectStructuresInProcess(items, options?.concurrency ?? DEFAULT_HEADER_SCAN_CONCURRENCY);
}

async function safeReadDir(dirPath: string): Promise<fsSync.Dirent[]> {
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

function extractSimpleXmlTag(block: string, tag: string): string {
	const re = new RegExp(`<${tag}>([^<]*)</${tag}>`);
	return decodeXmlEntities(re.exec(block)?.[1]?.trim() ?? '');
}

function extractRuOrAnyXmlValue(block: string, tag: 'synonym' | 'toolTip'): string {
	const re = new RegExp(`<${tag}(?:\\s+[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
	let enFallback = '';
	let anyFallback = '';
	let m: RegExpExecArray | null;
	while ((m = re.exec(block)) !== null) {
		const inner = m[1];
		const kv = /<key>\s*([^<]*?)\s*<\/key>\s*<value>([\s\S]*?)<\/value>/i.exec(inner);
		if (kv) {
			const lang = kv[1].trim().toLowerCase();
			const val = decodeXmlEntities(kv[2].trim());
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
			const v = /<value>([\s\S]*?)<\/value>/.exec(inner);
			if (v) {
				const val = decodeXmlEntities(v[1].trim());
				if (val && !anyFallback) {
					anyFallback = val;
				}
			}
		}
	}
	return enFallback || anyFallback;
}

function extractCommandParameterTypesFast(block: string): string[] {
	const m = /<commandParameterType>([\s\S]*?)<\/commandParameterType>/.exec(block);
	if (!m) {
		return [];
	}
	return [...m[1].matchAll(/<types>([^<]+)<\/types>/g)]
		.map((x) => decodeXmlEntities(x[1].trim()).replace(/^cfg:/, ''))
		.filter(Boolean);
}

function isNavigationGroupIdFast(groupId: string): boolean {
	return (
		groupId === 'FormNavigationPanelImportant' ||
		groupId === 'FormNavigationPanelGoTo' ||
		groupId === 'FormNavigationPanelSeeAlso' ||
		groupId.startsWith('NavigationPanel')
	);
}

function inferCommandSectionFast(groupId?: string, category?: string): 'navigationPanel' | 'commandBar' {
	if (category === 'FormNavigationPanel' || category === 'NavigationPanel') {
		return 'navigationPanel';
	}
	if (groupId && isNavigationGroupIdFast(groupId)) {
		return 'navigationPanel';
	}
	return 'commandBar';
}

export async function scanCommandObjectsInProcess(
	items: readonly CommandObjectScanInput[],
	concurrency = DEFAULT_COMMANDS_SCAN_CONCURRENCY
): Promise<CommandObjectScanOutput[]> {
	const results = new Array<CommandObjectScanOutput>(items.length);
	await runWithBoundedConcurrency(items, concurrency, async (item, idx) => {
		const objMdoPath = path.join(item.objDir, `${item.entryName}.mdo`);
		const objXml = await safeReadText(objMdoPath);
		let objName = item.entryName;
		let objTitle = item.entryName;
		const cmds: CommandObjectScanOutput['commands'][number][] = [];
		const seenCmd = new Set<string>();

		if (objXml) {
			objName = extractSimpleXmlTag(objXml, 'name') || item.entryName;
			objTitle = extractRuOrAnyXmlValue(objXml, 'synonym') || objName;
			if (objXml.includes('<commands')) {
				for (const m of objXml.matchAll(/<commands(?:\s+[^>]*)?>([\s\S]*?)<\/commands>/g)) {
					const block = m[1];
					const cmdName = extractSimpleXmlTag(block, 'name');
					if (!cmdName) {
						continue;
					}
					const id = `${item.mdKind}.${objName}.Command.${cmdName}`;
					if (seenCmd.has(id)) {
						continue;
					}
					seenCmd.add(id);
					const title = extractRuOrAnyXmlValue(block, 'synonym') || cmdName;
					const defaultGroup = extractSimpleXmlTag(block, 'group') || 'FormCommandBarImportant';
					const representation = extractSimpleXmlTag(block, 'representation') || 'Auto';
					const toolTip = extractRuOrAnyXmlValue(block, 'toolTip');
					const parameterTypes = extractCommandParameterTypesFast(block);
					cmds.push({
						command: id,
						name: cmdName,
						title,
						sourceKind: 'ObjectCommand',
						ownerObject: `${item.mdKind}.${objName}`,
						ownerTitle: objTitle,
						defaultGroup,
						group: defaultGroup,
						representation,
						toolTip,
						parameterTypes,
					});
				}
			}
		}

		const subCmdDir = path.join(item.objDir, 'Commands');
		const subEntries = await safeReadDir(subCmdDir);
		for (const sub of subEntries) {
			let cmdMdoPath: string | undefined;
			let fallbackCmdName = sub.name;
			if (sub.isDirectory()) {
				cmdMdoPath = path.join(subCmdDir, sub.name, `${sub.name}.mdo`);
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
			const cmdName = extractSimpleXmlTag(cmdXml, 'name') || fallbackCmdName;
			const id = `${item.mdKind}.${objName}.Command.${cmdName}`;
			if (seenCmd.has(id)) {
				continue;
			}
			seenCmd.add(id);
			const title = extractRuOrAnyXmlValue(cmdXml, 'synonym') || cmdName;
			const defaultGroup = extractSimpleXmlTag(cmdXml, 'group') || 'FormCommandBarImportant';
			const representation = extractSimpleXmlTag(cmdXml, 'representation') || 'Auto';
			const toolTip = extractRuOrAnyXmlValue(cmdXml, 'toolTip');
			const parameterTypes = extractCommandParameterTypesFast(cmdXml);
			cmds.push({
				command: id,
				name: cmdName,
				title,
				sourceKind: 'ObjectCommand',
				ownerObject: `${item.mdKind}.${objName}`,
				ownerTitle: objTitle,
				defaultGroup,
				group: defaultGroup,
				representation,
				toolTip,
				parameterTypes,
			});
		}

		results[idx] = {
			objectKey: `${item.mdKind}.${objName}`,
			objectTitle: objTitle,
			commands: cmds,
		};
	});
	return results;
}

/**
 * Единый асинхронный сканер индекса команд конфигурации 1C:EDT (`CONC = 48` + worker pool для >= 200 объектов).
 */
export async function scanCommandsIndexAsync(
	edtSrcRoot: string,
	sourceId = 'main',
	options?: FastScannerOptions
): Promise<CommandsIndexSnapshot> {
	const concurrency = options?.concurrency ?? DEFAULT_COMMANDS_SCAN_CONCURRENCY;
	const customGroups: CommandsIndexGroup[] = [];
	const groupCategories = new Map<string, string>();

	// 1. Группы команд (`CommandGroups`)
	const cmdGroupsDir = path.join(edtSrcRoot, 'CommandGroups');
	const groupEntries = await safeReadDir(cmdGroupsDir);
	await runWithBoundedConcurrency(groupEntries, concurrency, async (entry) => {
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
		const name = extractSimpleXmlTag(xml, 'name') || fallbackName;
		const id = `CommandGroup.${name}`;
		const title = extractRuOrAnyXmlValue(xml, 'synonym') || name;
		const category = extractSimpleXmlTag(xml, 'category') || 'FormCommandBar';
		groupCategories.set(id, category);
		customGroups.push({
			id,
			title,
			section: inferCommandSectionFast(id, category),
		});
	});

	const commands: CommandsIndexEntry[] = [];
	const seenCommands = new Set<string>();

	// 2. Общие команды (`CommonCommands`)
	const commonCmdDir = path.join(edtSrcRoot, 'CommonCommands');
	const commonEntries = await safeReadDir(commonCmdDir);
	await runWithBoundedConcurrency(commonEntries, concurrency, async (entry) => {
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
		const name = extractSimpleXmlTag(xml, 'name') || fallbackName;
		const id = `CommonCommand.${name}`;
		if (seenCommands.has(id)) {
			return;
		}
		seenCommands.add(id);
		const title = extractRuOrAnyXmlValue(xml, 'synonym') || name;
		const defaultGroup = extractSimpleXmlTag(xml, 'group') || 'ActionsPanelTools';
		const representation = extractSimpleXmlTag(xml, 'representation') || 'Auto';
		const toolTip = extractRuOrAnyXmlValue(xml, 'toolTip');
		const parameterTypes = extractCommandParameterTypesFast(xml);
		const category = groupCategories.get(GROUP_CANONICAL_ALIASES[defaultGroup] ?? defaultGroup) ?? groupCategories.get(defaultGroup);
		commands.push({
			command: id,
			name,
			title,
			sourceKind: 'CommonCommand',
			defaultGroup,
			group: defaultGroup,
			representation,
			toolTip,
			suggestedSection: inferCommandSectionFast(defaultGroup, category),
			parameterTypes,
		});
	});

	// 3. Подсистемы (`Subsystems`)
	const subsystems: CommandsIndexSubsystem[] = [];
	const subsystemsDir = path.join(edtSrcRoot, 'Subsystems');
	const subEntries = await safeReadDir(subsystemsDir);
	const subDirs = subEntries.filter((d) => d.isDirectory());
	await runWithBoundedConcurrency(subDirs, concurrency, async (d) => {
		const mdoPath = path.join(subsystemsDir, d.name, `${d.name}.mdo`);
		const xml = await safeReadText(mdoPath);
		if (!xml || /<includeInCommandInterface>false<\/includeInCommandInterface>/.test(xml)) {
			return;
		}
		const name = extractSimpleXmlTag(xml, 'name') || d.name;
		const title = extractRuOrAnyXmlValue(xml, 'synonym') || name;
		const content = [...xml.matchAll(/<content>([^<]+)<\/content>/g)].map((m) => decodeXmlEntities(m[1].trim()));
		subsystems.push({
			name,
			title,
			desktop: name === 'Главное' || name === 'Основная',
			content,
		});
	});

	// 4. Объектные команды (`OBJECT_FOLDERS`)
	const objectInputs: CommandObjectScanInput[] = [];
	await runWithBoundedConcurrency(COMMAND_OBJECT_FOLDERS, concurrency, async ({ folder, mdKind }) => {
		const folderDir = path.join(edtSrcRoot, folder);
		const entries = await safeReadDir(folderDir);
		for (const entry of entries) {
			if (entry.isDirectory()) {
				objectInputs.push({
					folder,
					mdKind,
					entryName: entry.name,
					objDir: path.join(folderDir, entry.name),
				});
			}
		}
	});

	let objectOutputs: CommandObjectScanOutput[];
	const workerPath = isMainThread && options?.useWorkers !== false && objectInputs.length >= WORKER_POOL_THRESHOLD
		? resolveEdtScannerWorkerPath()
		: undefined;
	if (workerPath) {
		try {
			objectOutputs = await runWorkerPoolChunks<CommandObjectScanInput, CommandObjectScanOutput>(
				workerPath,
				'scanCommands',
				objectInputs
			);
		} catch {
			objectOutputs = await scanCommandObjectsInProcess(objectInputs, concurrency);
		}
	} else {
		objectOutputs = await scanCommandObjectsInProcess(objectInputs, concurrency);
	}

	const objectTitles: Record<string, string> = {};
	for (const obj of objectOutputs) {
		objectTitles[obj.objectKey] = obj.objectTitle;
		for (const c of obj.commands) {
			if (seenCommands.has(c.command)) {
				continue;
			}
			seenCommands.add(c.command);
			const category = groupCategories.get(GROUP_CANONICAL_ALIASES[c.defaultGroup] ?? c.defaultGroup) ?? groupCategories.get(c.defaultGroup);
			commands.push({
				command: c.command,
				name: c.name,
				title: c.title,
				sourceKind: 'ObjectCommand',
				ownerObject: c.ownerObject,
				ownerTitle: c.ownerTitle,
				defaultGroup: c.defaultGroup,
				group: c.group,
				representation: c.representation,
				toolTip: c.toolTip,
				suggestedSection: inferCommandSectionFast(c.defaultGroup, category),
				parameterTypes: c.parameterTypes,
			});
		}
	}

	return {
		version: METADATA_INDEX_FORMAT_VERSION,
		sourceId,
		generatedAt: Date.now(),
		commands,
		objectTitles,
		customGroups,
		subsystems,
	};
}

async function inspectDirForConfigMdoAsync(dir: string): Promise<string | undefined> {
	const direct = path.join(dir, 'Configuration', 'Configuration.mdo');
	try {
		await fs.access(direct);
		return direct;
	} catch {
		// ignore
	}
	const underSrc = path.join(dir, 'src', 'Configuration', 'Configuration.mdo');
	try {
		await fs.access(underSrc);
		return underSrc;
	} catch {
		return undefined;
	}
}

const EXTERNAL_DISCOVERY_SKIP_DIRS = new Set([
	'src',
	'DT-INF',
	'cfg',
	'cfe',
	'node_modules',
	'oscript_modules',
	'Ext',
	'out',
	'build',
	'dist',
	'target',
	'coverage',
	'backups',
	'articles',
	'SRC',
	'docs',
	'knowledge_base',
	'reports',
	'bin',
]);

async function hasExternalMdoInCollectionDirAsync(collectionDir: string): Promise<boolean> {
	const entries = await safeReadDir(collectionDir);
	for (const entry of entries) {
		if (!entry.isDirectory() || entry.name.startsWith('.')) {
			continue;
		}
		const mdoPath = path.join(collectionDir, entry.name, `${entry.name}.mdo`);
		try {
			await fs.access(mdoPath);
			return true;
		} catch {
			// continue checking sibling entries
		}
	}
	return false;
}

async function hasExternalArtifactsAtDirAsync(dir: string): Promise<boolean> {
	const markerParents = [
		path.join(dir, 'src', 'ExternalDataProcessors'),
		path.join(dir, 'src', 'ExternalReports'),
		path.join(dir, 'ExternalDataProcessors'),
		path.join(dir, 'ExternalReports'),
	];
	const checks = await Promise.all(markerParents.map((p) => hasExternalMdoInCollectionDirAsync(p)));
	return checks.some(Boolean);
}

/**
 * Быстро обнаруживает каталоги с внешними обработками и отчётами 1C:EDT
 * (`ExternalDataProcessors/<Name>/<Name>.mdo`, `ExternalReports/<Name>/<Name>.mdo`)
 * на глубине 0..2 от `solutionRoot` без обхода `src/` метаданных.
 */
export async function discoverEdtExternalFoldersAsync(solutionRoot: string): Promise<string[]> {
	const resolvedRoot = path.normalize(path.resolve(solutionRoot));
	const matched: string[] = [];

	const visit = async (dir: string, depth: number): Promise<void> => {
		if (await hasExternalArtifactsAtDirAsync(dir)) {
			matched.push(dir);
		}
		if (depth >= 2) {
			return;
		}
		const entries = await safeReadDir(dir);
		const subDirs = entries.filter(
			(entry) =>
				entry.isDirectory() &&
				!entry.name.startsWith('.') &&
				!EXTERNAL_DISCOVERY_SKIP_DIRS.has(entry.name)
		);
		await Promise.all(subDirs.map((entry) => visit(path.join(dir, entry.name), depth + 1)));
	};

	await visit(resolvedRoot, 0);

	const deduped = new Map<string, string>();
	for (const dir of matched) {
		const normalized = path.normalize(dir);
		const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
		if (!deduped.has(key)) {
			deduped.set(key, normalized);
		}
	}
	return Array.from(deduped.values()).sort((a, b) => a.localeCompare(b));
}

/**
 * Асинхронно обнаруживает корни конфигураций и расширений 1C:EDT (эквивалент `discoverEdtSources`).
 */
export async function discoverEdtSourcesAsync(projectRoot: string): Promise<DiscoveredEdtSourceAsync[]> {
	const resolvedRoot = path.resolve(projectRoot);
	const sources: DiscoveredEdtSourceAsync[] = [];
	const seenConfigMdos = new Set<string>();

	const tryRegisterProjectDir = async (candidateDir: string, forcedKind?: 'main' | 'extension'): Promise<void> => {
		const cfgMdo = await inspectDirForConfigMdoAsync(candidateDir);
		if (!cfgMdo) {
			return;
		}
		const normCfg = path.resolve(cfgMdo).toLowerCase();
		if (seenConfigMdos.has(normCfg)) {
			return;
		}
		seenConfigMdos.add(normCfg);
		const srcDir = path.dirname(path.dirname(cfgMdo));
		const header = await readMdoHeaderAsync(cfgMdo);
		let isExt = forcedKind === 'extension' || header.objectBelonging === 'Adopted';
		if (!isExt) {
			const edtMeta = await readEdtProjectMetadata(candidateDir);
			if (edtMeta?.baseProject) {
				isExt = true;
			} else if (edtMeta && edtMeta.natures.includes('extension') && !edtMeta.natures.includes('configuration')) {
				isExt = true;
			}
		}
		sources.push({
			kind: isExt ? 'extension' : 'main',
			id: isExt ? `ext:${header.name || path.basename(candidateDir)}` : 'main',
			label: header.synonym || header.name || path.basename(candidateDir),
			projectDir: candidateDir,
			srcDir,
			configMdoPath: cfgMdo,
		});
	};

	await tryRegisterProjectDir(resolvedRoot);

	const cfgParent = path.join(resolvedRoot, 'cfg');
	try {
		const st = await fs.stat(cfgParent);
		if (st.isDirectory()) {
			await tryRegisterProjectDir(cfgParent, 'main');
			for (const entry of await safeReadDir(cfgParent)) {
				if (entry.isDirectory() && !entry.name.startsWith('.')) {
					await tryRegisterProjectDir(path.join(cfgParent, entry.name), 'main');
				}
			}
		}
	} catch {
		// ignore
	}

	for (const entry of await safeReadDir(resolvedRoot)) {
		if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'cfg' || entry.name === 'cfe') {
			continue;
		}
		await tryRegisterProjectDir(path.join(resolvedRoot, entry.name));
	}

	const cfeParent = path.join(resolvedRoot, 'cfe');
	try {
		const st = await fs.stat(cfeParent);
		if (st.isDirectory()) {
			const walkCfe = async (dir: string, depth: number): Promise<void> => {
				if (depth > 3) {
					return;
				}
				await tryRegisterProjectDir(dir, 'extension');
				for (const entry of await safeReadDir(dir)) {
					if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'src' && entry.name !== 'DT-INF') {
						await walkCfe(path.join(dir, entry.name), depth + 1);
					}
				}
			};
			await walkCfe(cfeParent, 0);
		}
	} catch {
		// ignore
	}

	sources.sort((a, b) => {
		if (a.kind === b.kind) {
			return a.id.localeCompare(b.id, 'ru');
		}
		return a.kind === 'main' ? -1 : 1;
	});
	return sources;
}

async function readEdtConfigLanguageCodeAsync(configMdoPath: string, xmlText: string): Promise<string> {
	try {
		const m = /<languages>Language\.([^<]+)<\/languages>/.exec(xmlText);
		if (m) {
			const langName = m[1].trim();
			const langFile = path.join(path.dirname(path.dirname(configMdoPath)), 'Languages', langName, `${langName}.mdo`);
			const langContent = await safeReadText(langFile);
			if (langContent) {
				const codeMatch = /<languageCode>([^<]+)<\/languageCode>/.exec(langContent);
				if (codeMatch?.[1]?.trim()) {
					return codeMatch[1].trim();
				}
			}
			if (/english|английский/i.test(langName)) {
				return 'en';
			}
		}
	} catch {
		// ignore
	}
	return 'ru';
}

async function buildCompactSourceAsync(
	projectRoot: string,
	discovered: DiscoveredEdtSourceAsync,
	options?: FastScannerOptions
): Promise<{
	readonly source: CompactCatalogSource;
	readonly compatMode: string;
	readonly schemaVersion: string;
	readonly supportRules?: EdtSupportRulesModel;
	readonly manifestEntry: MetadataIndexSourceManifestEntry;
}> {
	const [cfgStat, xmlText] = await Promise.all([
		fs.stat(discovered.configMdoPath),
		fs.readFile(discovered.configMdoPath, 'utf8'),
	]);
	const { root } = parseMdoXml(xmlText);
	const languageCode = await readEdtConfigLanguageCodeAsync(discovered.configMdoPath, xmlText);

	const cfgName = asString(root.name).trim() || discovered.label;
	const cfgSyn = pickLocalizedText(root.synonym, languageCode);
	const version = asString(root.version).trim();
	const rawCompat = asString(root.compatibilityMode).trim() || asString(root.configurationExtensionCompatibilityMode).trim();
	const schemaVersion = formatSchemaVersion(rawCompat);

	const distrPath = path.join(path.dirname(discovered.configMdoPath), EDT_SUPPORT_RULES_FILE);
	let rules: EdtSupportRulesModel | undefined;
	let distrStat: { mtimeMs: number; size: number } | undefined;
	try {
		const [st, bytes] = await Promise.all([fs.stat(distrPath), fs.readFile(distrPath)]);
		distrStat = { mtimeMs: st.mtimeMs, size: st.size };
		rules = parseEdtSupportRulesXml(bytes);
	} catch {
		rules = undefined;
	}
	const rootSupport = rules && !rules.isEmpty() ? rules.configurationState() : undefined;

	interface PendingItem {
		readonly id: string;
		readonly mapping: EdtCollectionMapping;
		readonly objName: string;
		readonly objDir: string;
		readonly mdoPath: string;
		readonly mdoRel: string;
	}

	const pending: PendingItem[] = [];
	for (const mapping of EDT_COLLECTION_MAPPINGS) {
		const rawRefs = asArray<unknown>(root[mapping.configTag])
			.map((x) => asString(x).trim())
			.filter(Boolean);
		const seenNames = new Set<string>();
		for (const rawRef of rawRefs) {
			const objName = rawRef.includes('.') ? rawRef.slice(rawRef.indexOf('.') + 1) : rawRef;
			if (!objName || seenNames.has(objName)) {
				continue;
			}
			seenNames.add(objName);
			const objDir = path.join(discovered.srcDir, mapping.folder, objName);
			const mdoPath = path.join(objDir, `${objName}.mdo`);
			const mdoRel = normalizePosixRel(projectRoot, mdoPath);
			pending.push({
				id: `${mapping.objectType}:${objName}`,
				mapping,
				objName,
				objDir,
				mdoPath,
				mdoRel,
			});
		}
	}

	const headerResults = await scanMdoHeadersAsync(
		pending.map((p) => ({ id: p.id, mdoPath: p.mdoPath })),
		options
	);

	const itemsByType: Record<string, CompactCatalogItem[]> = {};
	for (let i = 0; i < pending.length; i += 1) {
		const p = pending[i];
		const header = headerResults[i]?.header ?? { uuid: '', name: p.objName, synonym: '' };
		const support = rules && header.uuid ? rules.effectiveState(header.uuid) : undefined;
		const openInfo = resolveDeterministicOpenDescriptor(projectRoot, p.mapping.objectType, p.objDir, p.mdoRel);

		const item: CompactCatalogItem = {
			objectType: p.mapping.objectType,
			name: p.objName,
			relativePath: p.mdoRel,
			...(header.uuid ? { uuid: header.uuid } : {}),
			...(header.synonym ? { synonym: header.synonym } : {}),
			...(header.objectBelonging ? { objectBelonging: header.objectBelonging } : {}),
			...(support ? { support } : {}),
			...(header.templateKind ? { templateKind: header.templateKind } : {}),
			...(openInfo.moduleRelativePath ? { moduleRelPath: openInfo.moduleRelativePath } : {}),
			...(openInfo.formRelPath ? { formRelPath: openInfo.formRelPath } : {}),
			...(header.mtimeMs !== undefined ? { mtimeMs: header.mtimeMs } : {}),
			...(header.size !== undefined ? { size: header.size } : {}),
		};
		let list = itemsByType[p.mapping.objectType];
		if (!list) {
			list = [];
			itemsByType[p.mapping.objectType] = list;
		}
		list.push(item);
	}

	const source: CompactCatalogSource = {
		kind: discovered.kind === 'extension' ? 'extension' : 'main',
		id: discovered.id,
		label:
			discovered.kind === 'extension'
				? `${cfgName}${cfgSyn && cfgSyn !== cfgName ? ` (${cfgSyn})` : ''}`
				: cfgSyn || cfgName,
		configurationXmlRelativePath: normalizePosixRel(projectRoot, discovered.configMdoPath),
		metadataRootRelativePath: normalizePosixRel(projectRoot, discovered.srcDir),
		...(schemaVersion ? { schemaVersion } : {}),
		...(rawCompat ? { compatMode: rawCompat } : {}),
		...(version ? { version } : {}),
		schemaSupported: true,
		...(rootSupport ? { support: rootSupport } : {}),
		...(rules && !rules.isEmpty()
			? { supportEditingEnabled: rules.editingEnabled, supportGeneration: rules.generationId }
			: {}),
		itemsByType,
	};

	const manifestEntry: MetadataIndexSourceManifestEntry = {
		id: discovered.id,
		kind: source.kind,
		configMdoRelPath: source.configurationXmlRelativePath,
		configMdoMtimeMs: cfgStat.mtimeMs,
		configMdoSize: cfgStat.size,
		...(distrStat
			? {
				distrRelPath: normalizePosixRel(projectRoot, distrPath),
				distrMtimeMs: distrStat.mtimeMs,
				distrSize: distrStat.size,
				distrGenerationId: rules?.generationId,
			}
			: {}),
		objectCount: pending.length,
		shardKinds: Object.keys(itemsByType),
	};

	return {
		source,
		compatMode: rawCompat,
		schemaVersion,
		...(rules ? { supportRules: rules } : {}),
		manifestEntry,
	};
}

/**
 * Асинхронно сканирует внешние обработки и отчёты 1C:EDT (`ExternalDataProcessors`, `ExternalReports`).
 */
export async function scanExternalArtifactsCompactAsync(
	projectRoot: string,
	extraFolders?: readonly string[]
): Promise<CompactCatalogSource | undefined> {
	const rawCandidateBases = [
		projectRoot,
		path.join(projectRoot, 'ExternalDataProcessors'),
		path.join(projectRoot, 'ExternalReports'),
		...(extraFolders ?? []).map((f) => (path.isAbsolute(f) ? f : path.join(projectRoot, f))),
	];
	const baseMap = new Map<string, string>();
	for (const base of rawCandidateBases) {
		if (!base) {
			continue;
		}
		const normalized = path.normalize(path.resolve(base));
		const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
		if (!baseMap.has(key)) {
			baseMap.set(key, normalized);
		}
	}
	const candidateBases = Array.from(baseMap.values());

	const candidateMdos: Array<{ readonly dir: string; readonly mdoPath: string }> = [];
	const seenMdo = new Set<string>();

	const visitExternalDir = async (dir: string, depth: number): Promise<void> => {
		if (depth > 2) {
			return;
		}
		const entries = await safeReadDir(dir);
		for (const entry of entries) {
			if (!entry.isDirectory() || entry.name.startsWith('.')) {
				continue;
			}
			const full = path.join(dir, entry.name);
			const innerMdo = path.join(full, `${entry.name}.mdo`);
			try {
				await fs.access(innerMdo);
				const norm = path.resolve(innerMdo).toLowerCase();
				if (seenMdo.has(norm)) {
					continue;
				}
				seenMdo.add(norm);
				candidateMdos.push({ dir: full, mdoPath: innerMdo });
			} catch {
				if (entry.name === 'ExternalDataProcessors' || entry.name === 'ExternalReports' || depth === 0) {
					await visitExternalDir(full, depth + 1);
				}
			}
		}
	};

	for (const base of candidateBases) {
		await visitExternalDir(base, 0);
	}

	if (candidateMdos.length === 0) {
		return undefined;
	}

	const headers = await scanMdoHeadersInProcess(
		candidateMdos.map((c, idx) => ({ id: String(idx), mdoPath: c.mdoPath })),
		DEFAULT_HEADER_SCAN_CONCURRENCY
	);

	const repItems: CompactCatalogItem[] = [];
	const procItems: CompactCatalogItem[] = [];

	for (let i = 0; i < candidateMdos.length; i += 1) {
		const c = candidateMdos[i];
		const header = headers[i]?.header;
		if (!header) {
			continue;
		}
		const isProc = header.rootTag === 'ExternalDataProcessor';
		const isRep = header.rootTag === 'ExternalReport';
		if (!isProc && !isRep) {
			continue;
		}
		const objectType = isRep ? 'ExternalReport' : 'ExternalDataProcessor';
		const rel = normalizePosixRel(projectRoot, c.mdoPath);
		const openInfo = resolveDeterministicOpenDescriptor(projectRoot, objectType, c.dir, rel);
		const item: CompactCatalogItem = {
			objectType,
			name: header.name,
			relativePath: rel,
			...(header.uuid ? { uuid: header.uuid } : {}),
			...(header.synonym ? { synonym: header.synonym } : {}),
			...(openInfo.moduleRelativePath ? { moduleRelPath: openInfo.moduleRelativePath } : {}),
			...(header.mtimeMs !== undefined ? { mtimeMs: header.mtimeMs } : {}),
			...(header.size !== undefined ? { size: header.size } : {}),
		};
		if (isRep) {
			repItems.push(item);
		} else {
			procItems.push(item);
		}
	}

	if (repItems.length === 0 && procItems.length === 0) {
		return undefined;
	}

	const itemsByType: Record<string, readonly CompactCatalogItem[]> = {
		...(repItems.length > 0 ? { ExternalReport: repItems } : {}),
		...(procItems.length > 0 ? { ExternalDataProcessor: procItems } : {}),
	};

	return {
		kind: 'external',
		id: 'external',
		label: 'Внешние обработки и отчеты',
		configurationXmlRelativePath: '',
		metadataRootRelativePath: '.',
		schemaSupported: true,
		itemsByType,
	};
}

/**
 * Полное быстрое асинхронное сканирование 1C:EDT проекта в `CompactCatalogSnapshot` + правила поддержки.
 */
export async function scanEdtProjectCompactAsync(
	projectRoot: string,
	options?: FastScannerOptions & { readonly externalFolders?: readonly string[] }
): Promise<EdtFastCatalogScanResult> {
	const resolvedRoot = path.resolve(projectRoot);
	const [discovered, discoveredExternalFolders] = await Promise.all([
		discoverEdtSourcesAsync(resolvedRoot),
		discoverEdtExternalFoldersAsync(resolvedRoot),
	]);
	const mergedExternalMap = new Map<string, string>();
	for (const folder of [...discoveredExternalFolders, ...(options?.externalFolders ?? [])]) {
		if (!folder) {
			continue;
		}
		const absFolder = path.normalize(path.isAbsolute(folder) ? folder : path.resolve(resolvedRoot, folder));
		const key = process.platform === 'win32' ? absFolder.toLowerCase() : absFolder;
		if (!mergedExternalMap.has(key)) {
			mergedExternalMap.set(key, absFolder);
		}
	}
	const mergedExternalFolders = Array.from(mergedExternalMap.values());
	const sources: CompactCatalogSource[] = [];
	const supportBySource = new Map<string, EdtSupportRulesModel>();
	const manifestEntries: MetadataIndexSourceManifestEntry[] = [];

	let mainSchemaVersion = '8.3.24';
	let mainSchemaVersionFlag = 'Version8_3_24';

	for (const src of discovered) {
		const built = await buildCompactSourceAsync(resolvedRoot, src, options);
		sources.push(built.source);
		if (built.supportRules) {
			supportBySource.set(src.id, built.supportRules);
		}
		manifestEntries.push(built.manifestEntry);
		if (src.kind === 'main' && built.compatMode) {
			mainSchemaVersion = built.schemaVersion || mainSchemaVersion;
			mainSchemaVersionFlag = built.compatMode;
		}
	}

	const externalSource = await scanExternalArtifactsCompactAsync(resolvedRoot, mergedExternalFolders);
	if (externalSource) {
		sources.push(externalSource);
		const extCount = Object.values(externalSource.itemsByType).reduce((acc, list) => acc + list.length, 0);
		manifestEntries.push({
			id: externalSource.id,
			kind: externalSource.kind,
			configMdoRelPath: '',
			configMdoMtimeMs: 0,
			configMdoSize: 0,
			objectCount: extCount,
			shardKinds: Object.keys(externalSource.itemsByType),
		});
	}

	return {
		snapshot: {
			version: METADATA_INDEX_FORMAT_VERSION,
			projectRoot: resolvedRoot,
			mainSchemaVersion,
			mainSchemaVersionFlag,
			generatedAt: Date.now(),
			sources,
		},
		supportBySource,
		manifestEntries,
	};
}
