import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	EdtChildCollectionKind,
	EdtLocalStringEntry,
	EdtTypeDescriptionDto,
	ExchangePlanContentItemDto,
	readEdtConfigurationLanguageCode,
} from './edtMdoParser';
import { normalizeTemplateTypeToXml, writeEdtTemplatePayload } from './edtTemplateScaffold';

/**
 * Clean-room native 1C:EDT `.mdo` & project scaffold mutator.
 * Implements deterministic surgical XML edits preserving formatting and UUIDs
 * (`write-md-properties`, `write-cf-config-properties`, `add-md-object`,
 * `rename-md-object`, `duplicate-md-object`, `delete-md-object`, `add-md-child`,
 * `rename-md-child`, `delete-md-child`, `duplicate-md-child`, `reorder-md-child`,
 * `add-md-form`, `rename-md-form`, `delete-md-form`, `init-empty-configuration`,
 * `init-empty-cfe`, `add-external-artifact`).
 */

export interface EdtObjectTypeInfo {
	folder: string;
	xmlTag: string;
	configTag: string;
	refPrefix: string;
	defaultModules: string[];
}

const OBJECT_TYPE_MAP: Record<string, EdtObjectTypeInfo> = {
	CATALOG: { folder: 'Catalogs', xmlTag: 'Catalog', configTag: 'catalogs', refPrefix: 'Catalog', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	ENUM: { folder: 'Enums', xmlTag: 'Enum', configTag: 'enums', refPrefix: 'Enum', defaultModules: ['ManagerModule.bsl'] },
	CONSTANT: { folder: 'Constants', xmlTag: 'Constant', configTag: 'constants', refPrefix: 'Constant', defaultModules: ['ValueManagerModule.bsl'] },
	DOCUMENT: { folder: 'Documents', xmlTag: 'Document', configTag: 'documents', refPrefix: 'Document', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	REPORT: { folder: 'Reports', xmlTag: 'Report', configTag: 'reports', refPrefix: 'Report', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	DATA_PROCESSOR: { folder: 'DataProcessors', xmlTag: 'DataProcessor', configTag: 'dataProcessors', refPrefix: 'DataProcessor', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	TASK: { folder: 'Tasks', xmlTag: 'Task', configTag: 'tasks', refPrefix: 'Task', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	CHART_OF_ACCOUNTS: { folder: 'ChartsOfAccounts', xmlTag: 'ChartOfAccounts', configTag: 'chartsOfAccounts', refPrefix: 'ChartOfAccounts', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	CHART_OF_CHARACTERISTIC_TYPES: { folder: 'ChartsOfCharacteristicTypes', xmlTag: 'ChartOfCharacteristicTypes', configTag: 'chartsOfCharacteristicTypes', refPrefix: 'ChartOfCharacteristicTypes', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	CHART_OF_CALCULATION_TYPES: { folder: 'ChartsOfCalculationTypes', xmlTag: 'ChartOfCalculationTypes', configTag: 'chartsOfCalculationTypes', refPrefix: 'ChartOfCalculationTypes', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	COMMON_MODULE: { folder: 'CommonModules', xmlTag: 'CommonModule', configTag: 'commonModules', refPrefix: 'CommonModule', defaultModules: ['Module.bsl'] },
	SUBSYSTEM: { folder: 'Subsystems', xmlTag: 'Subsystem', configTag: 'subsystems', refPrefix: 'Subsystem', defaultModules: [] },
	SESSION_PARAMETER: { folder: 'SessionParameters', xmlTag: 'SessionParameter', configTag: 'sessionParameters', refPrefix: 'SessionParameter', defaultModules: [] },
	EXCHANGE_PLAN: { folder: 'ExchangePlans', xmlTag: 'ExchangePlan', configTag: 'exchangePlans', refPrefix: 'ExchangePlan', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	COMMON_ATTRIBUTE: { folder: 'CommonAttributes', xmlTag: 'CommonAttribute', configTag: 'commonAttributes', refPrefix: 'CommonAttribute', defaultModules: [] },
	COMMON_PICTURE: { folder: 'CommonPictures', xmlTag: 'CommonPicture', configTag: 'commonPictures', refPrefix: 'CommonPicture', defaultModules: [] },
	DOCUMENT_NUMERATOR: { folder: 'DocumentNumerators', xmlTag: 'DocumentNumerator', configTag: 'documentNumerators', refPrefix: 'DocumentNumerator', defaultModules: [] },
	EXTERNAL_DATA_SOURCE: { folder: 'ExternalDataSources', xmlTag: 'ExternalDataSource', configTag: 'externalDataSources', refPrefix: 'ExternalDataSource', defaultModules: [] },
	ROLE: { folder: 'Roles', xmlTag: 'Role', configTag: 'roles', refPrefix: 'Role', defaultModules: [] },
	INFORMATION_REGISTER: { folder: 'InformationRegisters', xmlTag: 'InformationRegister', configTag: 'informationRegisters', refPrefix: 'InformationRegister', defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'] },
	ACCUMULATION_REGISTER: { folder: 'AccumulationRegisters', xmlTag: 'AccumulationRegister', configTag: 'accumulationRegisters', refPrefix: 'AccumulationRegister', defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'] },
	ACCOUNTING_REGISTER: { folder: 'AccountingRegisters', xmlTag: 'AccountingRegister', configTag: 'accountingRegisters', refPrefix: 'AccountingRegister', defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'] },
	CALCULATION_REGISTER: { folder: 'CalculationRegisters', xmlTag: 'CalculationRegister', configTag: 'calculationRegisters', refPrefix: 'CalculationRegister', defaultModules: ['RecordSetModule.bsl', 'ManagerModule.bsl'] },
	BUSINESS_PROCESS: { folder: 'BusinessProcesses', xmlTag: 'BusinessProcess', configTag: 'businessProcesses', refPrefix: 'BusinessProcess', defaultModules: ['ObjectModule.bsl', 'ManagerModule.bsl'] },
	DOCUMENT_JOURNAL: { folder: 'DocumentJournals', xmlTag: 'DocumentJournal', configTag: 'documentJournals', refPrefix: 'DocumentJournal', defaultModules: ['ManagerModule.bsl'] },
	SEQUENCE: { folder: 'Sequences', xmlTag: 'Sequence', configTag: 'sequences', refPrefix: 'Sequence', defaultModules: [] },
	FILTER_CRITERION: { folder: 'FilterCriteria', xmlTag: 'FilterCriterion', configTag: 'filterCriteria', refPrefix: 'FilterCriterion', defaultModules: ['ManagerModule.bsl'] },
	EVENT_SUBSCRIPTION: { folder: 'EventSubscriptions', xmlTag: 'EventSubscription', configTag: 'eventSubscriptions', refPrefix: 'EventSubscription', defaultModules: [] },
	SCHEDULED_JOB: { folder: 'ScheduledJobs', xmlTag: 'ScheduledJob', configTag: 'scheduledJobs', refPrefix: 'ScheduledJob', defaultModules: [] },
	BOT: { folder: 'Bots', xmlTag: 'Bot', configTag: 'bots', refPrefix: 'Bot', defaultModules: [] },
	FUNCTIONAL_OPTION: { folder: 'FunctionalOptions', xmlTag: 'FunctionalOption', configTag: 'functionalOptions', refPrefix: 'FunctionalOption', defaultModules: [] },
	FUNCTIONAL_OPTIONS_PARAMETER: { folder: 'FunctionalOptionsParameters', xmlTag: 'FunctionalOptionsParameter', configTag: 'functionalOptionsParameters', refPrefix: 'FunctionalOptionsParameter', defaultModules: [] },
	DEFINED_TYPE: { folder: 'DefinedTypes', xmlTag: 'DefinedType', configTag: 'definedTypes', refPrefix: 'DefinedType', defaultModules: [] },
	SETTINGS_STORAGE: { folder: 'SettingsStorages', xmlTag: 'SettingsStorage', configTag: 'settingsStorages', refPrefix: 'SettingsStorage', defaultModules: ['ManagerModule.bsl'] },
	COMMON_COMMAND: { folder: 'CommonCommands', xmlTag: 'CommonCommand', configTag: 'commonCommands', refPrefix: 'CommonCommand', defaultModules: ['CommandModule.bsl'] },
	COMMAND_GROUP: { folder: 'CommandGroups', xmlTag: 'CommandGroup', configTag: 'commandGroups', refPrefix: 'CommandGroup', defaultModules: [] },
	COMMON_FORM: { folder: 'CommonForms', xmlTag: 'CommonForm', configTag: 'commonForms', refPrefix: 'CommonForm', defaultModules: [] },
	COMMON_TEMPLATE: { folder: 'CommonTemplates', xmlTag: 'CommonTemplate', configTag: 'commonTemplates', refPrefix: 'CommonTemplate', defaultModules: [] },
	XDTO_PACKAGE: { folder: 'XDTOPackages', xmlTag: 'XDTOPackage', configTag: 'xdtoPackages', refPrefix: 'XDTOPackage', defaultModules: [] },
	WEB_SERVICE: { folder: 'WebServices', xmlTag: 'WebService', configTag: 'webServices', refPrefix: 'WebService', defaultModules: ['Module.bsl'] },
	HTTP_SERVICE: { folder: 'HTTPServices', xmlTag: 'HTTPService', configTag: 'httpServices', refPrefix: 'HTTPService', defaultModules: ['Module.bsl'] },
	WS_REFERENCE: { folder: 'WSReferences', xmlTag: 'WSReference', configTag: 'wsReferences', refPrefix: 'WSReference', defaultModules: [] },
	INTEGRATION_SERVICE: { folder: 'IntegrationServices', xmlTag: 'IntegrationService', configTag: 'integrationServices', refPrefix: 'IntegrationService', defaultModules: ['Module.bsl'] },
	STYLE_ITEM: { folder: 'StyleItems', xmlTag: 'StyleItem', configTag: 'styleItems', refPrefix: 'StyleItem', defaultModules: [] },
	STYLE: { folder: 'Styles', xmlTag: 'Style', configTag: 'styles', refPrefix: 'Style', defaultModules: [] },
	LANGUAGE: { folder: 'Languages', xmlTag: 'Language', configTag: 'languages', refPrefix: 'Language', defaultModules: [] },
};

const CHILD_XML_TAG_BY_KIND: Record<EdtChildCollectionKind, string> = {
	attribute: 'attributes',
	tabularSection: 'tabularSections',
	tabularAttribute: 'attributes',
	form: 'forms',
	command: 'commands',
	template: 'templates',
	enumValue: 'enumValues',
	dimension: 'dimensions',
	resource: 'resources',
	recalculation: 'recalculations',
	addressingAttribute: 'addressingAttributes',
	column: 'columns',
	accountingFlag: 'accountingFlags',
	extDimensionAccountingFlag: 'extDimensionAccountingFlags',
	operation: 'operations',
	urlTemplate: 'urlTemplates',
	channel: 'channels',
	table: 'tables',
	cube: 'cubes',
	function: 'functions',
	operationParameter: 'parameters',
	httpMethod: 'methods',
	tableField: 'fields',
	dimensionTable: 'dimensionTables',
};

const NON_SCALAR_PATCH_KEYS = new Set<string>([
	'kind',
	'internalName',
	'languageCode',
	'localStringProperties',
	'propertyStates',
	'extendable',
	'extendableProperties',
	'standardAttributes',
	'attributes',
	'tabularSections',
	'enumValues',
	'dimensions',
	'resources',
	'forms',
	'commands',
	'templates',
	'columns',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'addressingAttributes',
	'recalculations',
	'operations',
	'urlTemplates',
	'channels',
	'tables',
	'cubes',
	'functions',
	'documents',
	'registerRecords',
	'nestedSubsystems',
	'contentRefs',
	'contentMembers',
	'scalars',
	'scalarMeta',
	'type',
	'catalog',
	'document',
	'enumeration',
	'constant',
	'commonModule',
	'register',
	'report',
	'documentJournal',
	'exchangePlan',
	'chartOfCharacteristicTypes',
	'task',
	'businessProcess',
	'chartOfAccounts',
	'chartOfCalculationTypes',
	'sessionParameter',
	'documentNumerator',
	'eventSubscription',
	'scheduledJob',
	'commonCommand',
	'commonAttribute',
	'commonPicture',
	'role',
	'externalDataSource',
]);

function detectEol(text: string): string {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function escapeXml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function escapeRegex(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveEdtObjectTypeInfo(kindOrTag: string): EdtObjectTypeInfo {
	const raw = kindOrTag.trim();
	const upper = raw.toUpperCase();
	if (OBJECT_TYPE_MAP[upper]) {
		return OBJECT_TYPE_MAP[upper];
	}
	const snake = raw
		.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
		.replace(/[\s-]+/g, '_')
		.toUpperCase();
	if (OBJECT_TYPE_MAP[snake]) {
		return OBJECT_TYPE_MAP[snake];
	}
	for (const info of Object.values(OBJECT_TYPE_MAP)) {
		if (info.xmlTag.toLowerCase() === raw.toLowerCase() || info.folder.toLowerCase() === raw.toLowerCase()) {
			return info;
		}
	}
	throw new Error(`Unsupported EDT metadata object kind: ${kindOrTag}`);
}

function getRootBodyBounds(xmlText: string): { openTagEnd: number; closeTagStart: number; rootIndent: string; eol: string } {
	const eol = detectEol(xmlText);
	const rootOpenMatch = /<mdclass:[A-Za-z0-9_]+\b[^>]*>/.exec(xmlText);
	if (!rootOpenMatch) {
		throw new Error('Could not locate <mdclass:...> root tag in .mdo file.');
	}
	const openTagEnd = rootOpenMatch.index + rootOpenMatch[0].length;
	const closeMatch = /<\/mdclass:[A-Za-z0-9_]+>\s*$/.exec(xmlText);
	if (!closeMatch) {
		throw new Error('Could not locate closing </mdclass:...> root tag in .mdo file.');
	}
	return {
		openTagEnd,
		closeTagStart: closeMatch.index,
		rootIndent: '  ',
		eol,
	};
}

function serializeLocalStringBlock(tag: string, entries: EdtLocalStringEntry[], indent: string, eol: string): string {
	return entries
		.map((entry) =>
			`${indent}<${tag}>${eol}` +
			`${indent}  <key>${escapeXml(entry.key || 'ru')}</key>${eol}` +
			`${indent}  <value>${escapeXml(entry.value ?? '')}</value>${eol}` +
			`${indent}</${tag}>`,
		)
		.join(eol);
}

function serializeTypeDescriptionBlock(typeDto: EdtTypeDescriptionDto, indent: string, eol: string): string {
	const lines: string[] = [`${indent}<type>`];
	for (const t of typeDto.types ?? []) {
		lines.push(`${indent}  <types>${escapeXml(t)}</types>`);
	}
	if (typeDto.stringQualifiers) {
		lines.push(`${indent}  <stringQualifiers>`);
		if (typeDto.stringQualifiers.length !== undefined) {
			lines.push(`${indent}    <length>${typeDto.stringQualifiers.length}</length>`);
		}
		if (typeDto.stringQualifiers.allowedLength) {
			lines.push(`${indent}    <allowedLength>${escapeXml(typeDto.stringQualifiers.allowedLength)}</allowedLength>`);
		}
		lines.push(`${indent}  </stringQualifiers>`);
	}
	if (typeDto.numberQualifiers) {
		lines.push(`${indent}  <numberQualifiers>`);
		if (typeDto.numberQualifiers.precision !== undefined) {
			lines.push(`${indent}    <precision>${typeDto.numberQualifiers.precision}</precision>`);
		}
		if (typeDto.numberQualifiers.scale !== undefined) {
			lines.push(`${indent}    <scale>${typeDto.numberQualifiers.scale}</scale>`);
		}
		if (typeDto.numberQualifiers.nonNegative !== undefined) {
			lines.push(`${indent}    <nonNegative>${Boolean(typeDto.numberQualifiers.nonNegative)}</nonNegative>`);
		}
		lines.push(`${indent}  </numberQualifiers>`);
	}
	if (typeDto.dateQualifiers) {
		lines.push(`${indent}  <dateQualifiers>`);
		if (typeDto.dateQualifiers.dateFractions) {
			lines.push(`${indent}    <dateFractions>${escapeXml(typeDto.dateQualifiers.dateFractions)}</dateFractions>`);
		}
		lines.push(`${indent}  </dateQualifiers>`);
	}
	lines.push(`${indent}</type>`);
	return lines.join(eol);
}

const VALID_XML_TAG_RE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;

interface DirectChildSpan {
	start: number;
	end: number;
	innerStart: number;
	innerEnd: number;
	selfClosing: boolean;
}

function getContainerBodyBounds(xmlText: string): { openTagEnd: number; closeTagStart: number } {
	const firstOpen = /<[A-Za-z_][A-Za-z0-9_.:-]*(?:\s+[^>]*)?>/.exec(xmlText);
	if (!firstOpen) {
		return { openTagEnd: 0, closeTagStart: xmlText.length };
	}
	const openTagEnd = firstOpen.index + firstOpen[0].length;
	const lastClose = xmlText.lastIndexOf('</');
	const closeTagStart = lastClose >= openTagEnd ? lastClose : xmlText.length;
	return { openTagEnd, closeTagStart };
}

function findDirectChildSpans(xmlText: string, bodyStart: number, bodyEnd: number, targetTag: string): DirectChildSpan[] {
	const spans: DirectChildSpan[] = [];
	let depth = 0;
	let pos = bodyStart;
	let activeStart = -1;
	let activeInnerStart = -1;

	while (pos < bodyEnd) {
		const lt = xmlText.indexOf('<', pos);
		if (lt < 0 || lt >= bodyEnd) {
			break;
		}
		if (xmlText.startsWith('<!--', lt)) {
			const endComment = xmlText.indexOf('-->', lt + 4);
			pos = endComment >= 0 ? endComment + 3 : bodyEnd;
			continue;
		}
		if (xmlText.startsWith('<![CDATA[', lt)) {
			const endCdata = xmlText.indexOf(']]>', lt + 9);
			pos = endCdata >= 0 ? endCdata + 3 : bodyEnd;
			continue;
		}
		if (xmlText.startsWith('<?', lt)) {
			const endPi = xmlText.indexOf('?>', lt + 2);
			pos = endPi >= 0 ? endPi + 2 : bodyEnd;
			continue;
		}
		const gt = xmlText.indexOf('>', lt + 1);
		if (gt < 0 || gt >= bodyEnd) {
			break;
		}
		const tagBody = xmlText.slice(lt + 1, gt);
		const tagEnd = gt + 1;
		if (tagBody.startsWith('/')) {
			const closeName = tagBody.slice(1).trim();
			if (depth > 0) {
				depth -= 1;
				if (depth === 0 && activeStart >= 0 && closeName === targetTag) {
					spans.push({
						start: activeStart,
						end: tagEnd,
						innerStart: activeInnerStart,
						innerEnd: lt,
						selfClosing: false,
					});
					activeStart = -1;
					activeInnerStart = -1;
				}
			}
			pos = tagEnd;
			continue;
		}

		const selfClosing = tagBody.trimEnd().endsWith('/');
		const nameMatch = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(tagBody);
		const openName = nameMatch ? nameMatch[1] : '';

		if (depth === 0 && openName === targetTag) {
			let lineStart = lt;
			while (lineStart > bodyStart && (xmlText[lineStart - 1] === ' ' || xmlText[lineStart - 1] === '\t')) {
				lineStart -= 1;
			}
			const spanStart = (lineStart === bodyStart || xmlText[lineStart - 1] === '\n') ? lineStart : lt;
			if (selfClosing) {
				spans.push({
					start: spanStart,
					end: tagEnd,
					innerStart: -1,
					innerEnd: -1,
					selfClosing: true,
				});
			} else {
				activeStart = spanStart;
				activeInnerStart = tagEnd;
				depth = 1;
			}
		} else if (!selfClosing) {
			depth += 1;
		}
		pos = tagEnd;
	}
	return spans;
}

function replaceOrInsertAllBlocks(
	xmlSection: string,
	tag: string,
	newBlocksXml: string,
	indent: string,
	eol: string,
	insertAnchorIndex?: number,
): string {
	if (!VALID_XML_TAG_RE.test(tag)) {
		throw new Error(`Invalid XML tag name: ${tag}`);
	}
	const { openTagEnd, closeTagStart } = getContainerBodyBounds(xmlSection);
	const spans = findDirectChildSpans(xmlSection, openTagEnd, closeTagStart, tag);

	if (spans.length === 0) {
		if (!newBlocksXml) {
			return xmlSection;
		}
		const anchor = insertAnchorIndex !== undefined ? Math.min(insertAnchorIndex, closeTagStart) : closeTagStart;
		const before = xmlSection.slice(0, anchor).replace(/[ \t]+$/, '');
		const after = xmlSection.slice(anchor).replace(/^[ \t]+/, '');
		const sepBefore = before.endsWith(eol) || before.length === 0 ? '' : eol;
		const closeIndent = indent.slice(0, Math.max(0, indent.length - 2));
		return `${before}${sepBefore}${newBlocksXml}${eol}${closeIndent}${after}`;
	}

	const firstSpanStart = spans[0].start;
	let result = '';
	let cursor = 0;
	for (let i = 0; i < spans.length; i++) {
		const sp = spans[i];
		result += xmlSection.slice(cursor, sp.start);
		if (i === 0 && newBlocksXml) {
			result += newBlocksXml;
		} else {
			// Skip trailing newline immediately after removed span to avoid blank lines
			if (xmlSection.slice(sp.end).startsWith(eol)) {
				cursor = sp.end + eol.length;
				continue;
			}
		}
		cursor = sp.end;
	}
	result += xmlSection.slice(cursor);
	if (newBlocksXml) {
		const afterFirst = result.slice(firstSpanStart + newBlocksXml.length);
		if (afterFirst.length > 0 && !afterFirst.startsWith(eol) && !afterFirst.startsWith('\n')) {
			result = result.slice(0, firstSpanStart + newBlocksXml.length) + eol + afterFirst;
		}
	}
	return result;
}

function setScalarTagInSection(sectionXml: string, tag: string, value: unknown, indent: string, eol: string): string {
	if (value === undefined || value === null) {
		return sectionXml;
	}
	if (!VALID_XML_TAG_RE.test(tag)) {
		throw new Error(`Invalid XML tag name: ${tag}`);
	}
	if (Array.isArray(value)) {
		const blocks = value.map((item) => `${indent}<${tag}>${escapeXml(String(item))}</${tag}>`).join(eol);
		return replaceOrInsertAllBlocks(sectionXml, tag, blocks, indent, eol);
	}
	const strVal = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
	const { openTagEnd, closeTagStart } = getContainerBodyBounds(sectionXml);
	const spans = findDirectChildSpans(sectionXml, openTagEnd, closeTagStart, tag);
	if (spans.length > 0) {
		const first = spans[0];
		const escaped = escapeXml(strVal);
		if (first.selfClosing) {
			const leading = sectionXml.slice(first.start, first.end).replace(/^([ \t]*)[\s\S]*$/, '$1');
			return `${sectionXml.slice(0, first.start)}${leading}<${tag}>${escaped}</${tag}>${sectionXml.slice(first.end)}`;
		}
		return `${sectionXml.slice(0, first.innerStart)}${escaped}${sectionXml.slice(first.innerEnd)}`;
	}
	return replaceOrInsertAllBlocks(sectionXml, tag, `${indent}<${tag}>${escapeXml(strVal)}</${tag}>`, indent, eol);
}

interface XmlTagBlock {
	start: number;
	end: number;
	text: string;
	name: string;
}

function findDirectChildBlocks(containerXml: string, tag: string): XmlTagBlock[] {
	const { openTagEnd, closeTagStart } = getContainerBodyBounds(containerXml);
	const spans = findDirectChildSpans(containerXml, openTagEnd, closeTagStart, tag);
	return spans.map((sp) => {
		const text = containerXml.slice(sp.start, sp.end);
		let name = '';
		if (!sp.selfClosing && sp.innerStart >= 0 && sp.innerEnd >= sp.innerStart) {
			const nameSpans = findDirectChildSpans(containerXml, sp.innerStart, sp.innerEnd, 'name');
			if (nameSpans.length > 0 && nameSpans[0].innerStart >= 0 && nameSpans[0].innerEnd >= nameSpans[0].innerStart) {
				name = containerXml.slice(nameSpans[0].innerStart, nameSpans[0].innerEnd).trim();
			}
		}
		return { start: sp.start, end: sp.end, text, name };
	});
}

function extractDirectLocalStringEntries(sectionXml: string, tag: string): EdtLocalStringEntry[] {
	const { openTagEnd, closeTagStart } = getContainerBodyBounds(sectionXml);
	const spans = findDirectChildSpans(sectionXml, openTagEnd, closeTagStart, tag);
	const entries: EdtLocalStringEntry[] = [];
	const unescape = (s: string): string =>
		s.replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
	for (const sp of spans) {
		if (sp.selfClosing || sp.innerStart < 0 || sp.innerEnd < sp.innerStart) {
			continue;
		}
		const inner = sectionXml.slice(sp.innerStart, sp.innerEnd);
		const keyMatch = /<key>([\s\S]*?)<\/key>/.exec(inner);
		const valMatch = /<value>([\s\S]*?)<\/value>/.exec(inner);
		if (keyMatch || valMatch) {
			entries.push({
				key: keyMatch ? unescape(keyMatch[1].trim()) : 'ru',
				value: valMatch ? unescape(valMatch[1]) : '',
			});
		}
	}
	return entries;
}

function mergeLocalStringEntries(
	existingEntries: readonly EdtLocalStringEntry[],
	languageCode: string,
	val: string,
): EdtLocalStringEntry[] {
	const lowerLang = languageCode.toLowerCase();
	const merged: EdtLocalStringEntry[] = [];
	let replaced = false;
	for (const entry of existingEntries) {
		if (entry.key.toLowerCase() === lowerLang) {
			if (!replaced && val) {
				merged.push({ key: entry.key, value: val });
			}
			replaced = true;
		} else {
			merged.push({ key: entry.key, value: entry.value });
		}
	}
	if (!replaced && val && (existingEntries.length === 0 || val !== existingEntries[0].value)) {
		merged.push({ key: languageCode, value: val });
	}
	return merged;
}

function patchChildBlockXml(blockXml: string, patch: Record<string, unknown>, languageCode: string, indent: string, eol: string): string {
	let updated = blockXml;
	const childIndent = indent;
	if (patch.propertyStates && typeof patch.propertyStates === 'object' && !Array.isArray(patch.propertyStates)) {
		const tagMatch = /^<([A-Za-z0-9_]+)\b/.exec(updated.trimStart());
		const childTag = tagMatch ? tagMatch[1] : 'BasicFeature';
		updated = patchExtensionBlockXml(
			updated,
			patch.propertyStates as Record<string, unknown>,
			childTag,
			childIndent,
			eol,
		);
	}
	const lsProps = (patch.localStringProperties && typeof patch.localStringProperties === 'object')
		? patch.localStringProperties as Record<string, unknown>
		: undefined;
	for (const lsKey of ['synonym', 'toolTip', 'inputHint', 'extendedPresentation', 'explanation'] as const) {
		if (typeof patch[lsKey] === 'string') {
			const val = patch[lsKey] as string;
			const rawEntries = lsProps?.[lsKey];
			const baseEntries = Array.isArray(rawEntries)
				? (rawEntries as EdtLocalStringEntry[])
				: extractDirectLocalStringEntries(updated, lsKey);
			const merged = mergeLocalStringEntries(baseEntries, languageCode, val);
			updated = replaceOrInsertAllBlocks(
				updated,
				lsKey,
				merged.length > 0 ? serializeLocalStringBlock(lsKey, merged, childIndent, eol) : '',
				childIndent,
				eol,
			);
		}
	}
	if (lsProps) {
		for (const [lsKey, entries] of Object.entries(lsProps)) {
			if (
				(lsKey === 'synonym' || lsKey === 'toolTip' || lsKey === 'inputHint' || lsKey === 'extendedPresentation' || lsKey === 'explanation') &&
				typeof patch[lsKey] === 'string'
			) {
				continue;
			}
			if (Array.isArray(entries)) {
				const lsBlock = serializeLocalStringBlock(lsKey, entries as EdtLocalStringEntry[], childIndent, eol);
				updated = replaceOrInsertAllBlocks(updated, lsKey, lsBlock, childIndent, eol);
			}
		}
	}
	if (typeof patch.comment === 'string') {
		if (patch.comment !== '' || /<comment\b/i.test(updated)) {
			updated = setScalarTagInSection(updated, 'comment', patch.comment, childIndent, eol);
		}
	}
	if (patch.type && typeof patch.type === 'object') {
		const typeBlock = serializeTypeDescriptionBlock(patch.type as EdtTypeDescriptionDto, childIndent, eol);
		updated = replaceOrInsertAllBlocks(updated, 'type', typeBlock, childIndent, eol);
	}
	const scalarsRec = patch.scalars && typeof patch.scalars === 'object'
		? patch.scalars as Record<string, unknown>
		: undefined;
	const mergedScalars: Record<string, unknown> = {
		...(scalarsRec ?? {}),
		...patch,
		...(scalarsRec && Object.prototype.hasOwnProperty.call(scalarsRec, 'templateType')
			? { templateType: scalarsRec.templateType }
			: {}),
	};
	for (const [k, v] of Object.entries(mergedScalars)) {
		if (
			k === 'name' ||
			k === 'synonym' ||
			k === 'comment' ||
			k === 'type' ||
			k === 'toolTip' ||
			k === 'inputHint' ||
			k === 'extendedPresentation' ||
			k === 'explanation' ||
			k === 'help' ||
			k === 'objectBelonging' ||
			k === 'propertyStates' ||
			k === 'extendable' ||
			k === 'uuid' ||
			k === 'localStringProperties' ||
			k === 'scalars' ||
			k === 'attributes' ||
			k === 'parameters' ||
			k === 'methods' ||
			k === 'fields' ||
			k === 'dimensionTables' ||
			k === 'templates' ||
			!VALID_XML_TAG_RE.test(k)
		) {
			continue;
		}
		if (k === 'formType' && v === 'Managed' && !/<formType\b/i.test(updated)) {
			continue;
		}
		if (k === 'templateType') {
			const normalized = normalizeTemplateTypeToXml(String(v ?? ''));
			if (normalized === 'SpreadsheetDocument') {
				updated = replaceOrInsertAllBlocks(updated, 'templateType', '', childIndent, eol);
			} else {
				updated = setScalarTagInSection(updated, 'templateType', normalized, childIndent, eol);
			}
			continue;
		}
		if (k === 'usePurposes') {
			const purposes = typeof v === 'string'
				? v.split(',').map((s) => s.trim()).filter(Boolean)
				: Array.isArray(v)
					? v.map((item) => String(item).trim()).filter(Boolean)
					: [];
			updated = setScalarTagInSection(updated, 'usePurposes', purposes, childIndent, eol);
			continue;
		}
		updated = setScalarTagInSection(updated, k, v, childIndent, eol);
	}
	return updated;
}

function patchTopLevelBlocks(
	xmlText: string,
	tag: string,
	patches: unknown,
	languageCode: string,
	indent: string,
	eol: string,
): string {
	if (!Array.isArray(patches) || patches.length === 0) {
		return xmlText;
	}
	const patchByName = new Map<string, Record<string, unknown>>();
	for (const entry of patches) {
		if (entry && typeof entry === 'object') {
			const rec = entry as Record<string, unknown>;
			if (typeof rec.name === 'string' && rec.name.trim()) {
				patchByName.set(rec.name.trim(), rec);
			}
		}
	}
	if (patchByName.size === 0) {
		return xmlText;
	}

	const blocks = findDirectChildBlocks(xmlText, tag);
	let out = '';
	let cursor = 0;
	for (const block of blocks) {
		out += xmlText.slice(cursor, block.start);
		const p = patchByName.get(block.name);
		if (p) {
			let patched = patchChildBlockXml(block.text, p, languageCode, indent, eol);
			if (tag === 'tabularSections' && Array.isArray(p.attributes)) {
				patched = patchTopLevelBlocks(patched, 'attributes', p.attributes, languageCode, `${indent}  `, eol);
			} else if (tag === 'operations' && Array.isArray(p.parameters)) {
				patched = patchTopLevelBlocks(patched, 'parameters', p.parameters, languageCode, `${indent}  `, eol);
			} else if (tag === 'urlTemplates' && Array.isArray(p.methods)) {
				patched = patchTopLevelBlocks(patched, 'methods', p.methods, languageCode, `${indent}  `, eol);
			} else if (tag === 'tables') {
				if (Array.isArray(p.fields)) {
					patched = patchTopLevelBlocks(patched, 'fields', p.fields, languageCode, `${indent}  `, eol);
				}
				if (Array.isArray(p.templates)) {
					patched = patchTopLevelBlocks(patched, 'templates', p.templates, languageCode, `${indent}  `, eol);
				}
			} else if (tag === 'cubes') {
				if (Array.isArray(p.dimensionTables)) {
					patched = patchTopLevelBlocks(patched, 'dimensionTables', p.dimensionTables, languageCode, `${indent}  `, eol);
				}
				if (Array.isArray(p.templates)) {
					patched = patchTopLevelBlocks(patched, 'templates', p.templates, languageCode, `${indent}  `, eol);
				}
			} else if (tag === 'dimensionTables' && Array.isArray(p.templates)) {
				patched = patchTopLevelBlocks(patched, 'templates', p.templates, languageCode, `${indent}  `, eol);
			}
			out += patched;
		} else {
			out += block.text;
		}
		cursor = block.end;
	}
	out += xmlText.slice(cursor);
	return out;
}

function patchExtensionBlockXml(
	xmlText: string,
	propertyStates: Record<string, unknown>,
	rootTagName: string,
	indent: string,
	eol: string,
): string {
	const { openTagEnd, closeTagStart } = getContainerBodyBounds(xmlText);
	const spans = findDirectChildSpans(xmlText, openTagEnd, closeTagStart, 'extension');
	const entries = Object.entries(propertyStates).filter(
		([k, v]) => VALID_XML_TAG_RE.test(k) && typeof v === 'string' && v.trim().length > 0,
	) as Array<[string, string]>;

	if (spans.length === 0) {
		const nonNone = entries.filter(([, v]) => v !== 'None');
		if (nonNone.length === 0) {
			return xmlText;
		}
		const xsiType = `mdclassExtension:${rootTagName}Extension`;
		const body = nonNone.map(([k, v]) => `${indent}  <${k}>${escapeXml(v)}</${k}>`).join(eol);
		const block = `${indent}<extension xsi:type="${escapeXml(xsiType)}">${eol}${body}${eol}${indent}</extension>`;
		return replaceOrInsertAllBlocks(xmlText, 'extension', block, indent, eol);
	}

	const first = spans[0];
	const fullSpan = xmlText.slice(first.start, first.end);
	let sectionXml: string;
	if (first.selfClosing) {
		const openOnly = fullSpan.replace(/\s*\/>$/, '>');
		sectionXml = `${openOnly}${eol}${indent}</extension>`;
	} else {
		sectionXml = fullSpan;
	}
	for (const [k, rawState] of entries) {
		const state = rawState.trim();
		if (!state || state === 'None') {
			sectionXml = replaceOrInsertAllBlocks(sectionXml, k, '', `${indent}  `, eol);
		} else {
			sectionXml = setScalarTagInSection(sectionXml, k, state, `${indent}  `, eol);
		}
	}
	return xmlText.slice(0, first.start) + sectionXml + xmlText.slice(first.end);
}

function patchStandardAttributesBlocks(
	xmlText: string,
	stdPatches: unknown,
	languageCode: string,
	indent: string,
	eol: string,
): string {
	if (!Array.isArray(stdPatches) || stdPatches.length === 0) {
		return xmlText;
	}
	const patchByName = new Map<string, Record<string, unknown>>();
	for (const entry of stdPatches) {
		if (entry && typeof entry === 'object') {
			const rec = entry as Record<string, unknown>;
			if (typeof rec.name === 'string' && rec.name.trim()) {
				patchByName.set(rec.name.trim(), rec);
			}
		}
	}
	if (patchByName.size === 0) {
		return xmlText;
	}

	const blocks = findDirectChildBlocks(xmlText, 'standardAttributes');
	const handledNames = new Set<string>();
	let out = '';
	let cursor = 0;
	for (const block of blocks) {
		out += xmlText.slice(cursor, block.start);
		const p = patchByName.get(block.name);
		if (p) {
			handledNames.add(block.name);
			let patched = patchChildBlockXml(block.text, p, languageCode, `${indent}  `, eol);
			if (p.propertyStates && typeof p.propertyStates === 'object' && !Array.isArray(p.propertyStates)) {
				patched = patchExtensionBlockXml(
					patched,
					p.propertyStates as Record<string, unknown>,
					'StandardAttribute',
					`${indent}  `,
					eol,
				);
			}
			out += patched;
		} else {
			out += block.text;
		}
		cursor = block.end;
	}
	out += xmlText.slice(cursor);

	const newBlocks: string[] = [];
	for (const [name, p] of patchByName.entries()) {
		if (handledNames.has(name)) {
			continue;
		}
		const hasEdits = Object.entries(p).some(([k, v]) => k !== 'name' && v !== undefined && v !== '');
		if (!hasEdits) {
			continue;
		}
		let fresh = `${indent}<standardAttributes>${eol}${indent}  <name>${escapeXml(name)}</name>${eol}${indent}</standardAttributes>`;
		fresh = patchChildBlockXml(fresh, p, languageCode, `${indent}  `, eol);
		if (p.propertyStates && typeof p.propertyStates === 'object' && !Array.isArray(p.propertyStates)) {
			fresh = patchExtensionBlockXml(
				fresh,
				p.propertyStates as Record<string, unknown>,
				'StandardAttribute',
				`${indent}  `,
				eol,
			);
		}
		newBlocks.push(fresh);
	}
	if (newBlocks.length > 0) {
		const { closeTagStart } = getRootBodyBounds(out);
		const before = out.slice(0, closeTagStart).replace(/[ \t]+$/, '');
		const sep = before.endsWith(eol) || before.length === 0 ? '' : eol;
		out = `${before}${sep}${newBlocks.join(eol)}${eol}${out.slice(closeTagStart)}`;
	}
	return out;
}

export function writeEdtObjectProperties(mdoPath: string, patch: Record<string, unknown>): void {
	let xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const languageCode = (typeof patch.languageCode === 'string' && patch.languageCode.trim())
		? patch.languageCode.trim()
		: readEdtConfigurationLanguageCode(mdoPath);

	const { closeTagStart, rootIndent } = getRootBodyBounds(xmlText);
	const headEnd = closeTagStart;
	void headEnd;

	const rootTagMatch = /<mdclass:([A-Za-z0-9_]+)\b/.exec(xmlText);
	const rootTagName = rootTagMatch ? rootTagMatch[1] : 'MdObject';
	if (patch.propertyStates && typeof patch.propertyStates === 'object' && !Array.isArray(patch.propertyStates)) {
		xmlText = patchExtensionBlockXml(
			xmlText,
			patch.propertyStates as Record<string, unknown>,
			rootTagName,
			rootIndent,
			eol,
		);
	}
	if (Array.isArray(patch.standardAttributes)) {
		xmlText = patchStandardAttributesBlocks(xmlText, patch.standardAttributes, languageCode, rootIndent, eol);
	}

	if (typeof patch.synonym === 'string') {
		const synBlock = patch.synonym
			? serializeLocalStringBlock('synonym', [{ key: languageCode, value: patch.synonym }], rootIndent, eol)
			: '';
		xmlText = replaceOrInsertAllBlocks(xmlText, 'synonym', synBlock, rootIndent, eol);
	}
	if (patch.localStringProperties && typeof patch.localStringProperties === 'object') {
		for (const [lsKey, entries] of Object.entries(patch.localStringProperties as Record<string, unknown>)) {
			if (Array.isArray(entries)) {
				const lsBlock = serializeLocalStringBlock(lsKey, entries as EdtLocalStringEntry[], rootIndent, eol);
				xmlText = replaceOrInsertAllBlocks(xmlText, lsKey, lsBlock, rootIndent, eol);
			}
		}
	}
	if (typeof patch.comment === 'string') {
		xmlText = setScalarTagInSection(xmlText, 'comment', patch.comment, rootIndent, eol);
	}
	if (patch.type && typeof patch.type === 'object') {
		const typeBlock = serializeTypeDescriptionBlock(patch.type as EdtTypeDescriptionDto, rootIndent, eol);
		xmlText = replaceOrInsertAllBlocks(xmlText, 'type', typeBlock, rootIndent, eol);
	}
	const docBridge = patch.document && typeof patch.document === 'object' && !Array.isArray(patch.document)
		? patch.document as Record<string, unknown>
		: undefined;
	const registerRecords = Array.isArray(docBridge?.registerRecords)
		? docBridge.registerRecords
		: (Array.isArray(patch.registerRecords) ? patch.registerRecords : undefined);
	if (registerRecords) {
		xmlText = setScalarTagInSection(xmlText, 'registerRecords', registerRecords, rootIndent, eol);
	}
	const djBridge = patch.documentJournal && typeof patch.documentJournal === 'object' && !Array.isArray(patch.documentJournal)
		? patch.documentJournal as Record<string, unknown>
		: undefined;
	const registeredDocuments = Array.isArray(djBridge?.registeredDocuments)
		? djBridge.registeredDocuments
		: (Array.isArray(patch.documents) ? patch.documents : undefined);
	if (registeredDocuments) {
		xmlText = setScalarTagInSection(xmlText, 'registeredDocuments', registeredDocuments, rootIndent, eol);
	}
	const caBridge = patch.commonAttribute && typeof patch.commonAttribute === 'object' && !Array.isArray(patch.commonAttribute)
		? patch.commonAttribute as Record<string, unknown>
		: undefined;
	const rawContentMembers = Array.isArray(patch.contentMembers)
		? patch.contentMembers
		: (Array.isArray(caBridge?.content) ? caBridge.content : undefined);
	if (rawContentMembers && rootTagName !== 'ExchangePlan') {
		const blocks = rawContentMembers
			.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
			.map((entry) => ({
				mdObject: String(entry.mdObject ?? entry.metadata ?? '').trim(),
				use: String(entry.use ?? entry.autoRecord ?? 'Use').trim() || 'Use',
			}))
			.filter((entry) => entry.mdObject.length > 0)
			.map((entry) =>
				`${rootIndent}<content>${eol}` +
				`${rootIndent}  <metadata>${escapeXml(entry.mdObject)}</metadata>${eol}` +
				`${rootIndent}  <use>${escapeXml(entry.use)}</use>${eol}` +
				`${rootIndent}</content>`,
			)
			.join(eol);
		xmlText = replaceOrInsertAllBlocks(xmlText, 'content', blocks, rootIndent, eol);
	} else if (Array.isArray(patch.contentRefs)) {
		xmlText = setScalarTagInSection(xmlText, 'content', patch.contentRefs, rootIndent, eol);
	}

	const scalarSources: Array<Record<string, unknown>> = [];
	const directScalars: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(patch)) {
		if (!NON_SCALAR_PATCH_KEYS.has(k) && k !== 'synonym' && k !== 'comment') {
			directScalars[k] = v;
		}
	}
	if (Object.keys(directScalars).length > 0) {
		scalarSources.push(directScalars);
	}
	for (const bridgeKey of [
		'catalog', 'document', 'enumeration', 'constant', 'commonModule', 'register',
		'report', 'documentJournal', 'exchangePlan', 'chartOfCharacteristicTypes', 'task',
		'businessProcess', 'chartOfAccounts', 'chartOfCalculationTypes', 'sessionParameter',
		'documentNumerator', 'eventSubscription', 'scheduledJob', 'commonCommand',
		'commonAttribute', 'commonPicture', 'role', 'externalDataSource',
	]) {
		const sub = patch[bridgeKey];
		if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
			scalarSources.push(sub as Record<string, unknown>);
		}
	}
	if (patch.scalars && typeof patch.scalars === 'object') {
		scalarSources.push(patch.scalars as Record<string, unknown>);
	}

	const appliedScalars = new Set<string>();
	for (const source of scalarSources) {
		for (const [k, v] of Object.entries(source)) {
			if (
				appliedScalars.has(k) ||
				NON_SCALAR_PATCH_KEYS.has(k) ||
				k === 'registerKind' ||
				k === 'reportKind' ||
				k === 'content' ||
				k === 'registerRecords' ||
				k === 'registeredDocuments' ||
				!VALID_XML_TAG_RE.test(k)
			) {
				continue;
			}
			appliedScalars.add(k);
			if (k === 'templateType') {
				const normalized = normalizeTemplateTypeToXml(String(v ?? ''));
				if (normalized === 'SpreadsheetDocument') {
					xmlText = replaceOrInsertAllBlocks(xmlText, 'templateType', '', rootIndent, eol);
				} else {
					xmlText = setScalarTagInSection(xmlText, 'templateType', normalized, rootIndent, eol);
				}
				continue;
			}
			xmlText = setScalarTagInSection(xmlText, k, v, rootIndent, eol);
		}
	}

	const childTagMap: Array<[string, string]> = [
		['attributes', 'attributes'],
		['tabularSections', 'tabularSections'],
		['enumValues', 'enumValues'],
		['dimensions', 'dimensions'],
		['resources', 'resources'],
		['forms', 'forms'],
		['commands', 'commands'],
		['templates', 'templates'],
		['columns', 'columns'],
		['accountingFlags', 'accountingFlags'],
		['extDimensionAccountingFlags', 'extDimensionAccountingFlags'],
		['addressingAttributes', 'addressingAttributes'],
		['recalculations', 'recalculations'],
		['operations', 'operations'],
		['urlTemplates', 'urlTemplates'],
		['channels', 'channels'],
		['tables', 'tables'],
		['cubes', 'cubes'],
		['functions', 'functions'],
	];
	for (const [patchKey, xmlTag] of childTagMap) {
		xmlText = patchTopLevelBlocks(xmlText, xmlTag, patch[patchKey], languageCode, '    ', eol);
	}

	fs.writeFileSync(mdoPath, xmlText, 'utf8');
}

export function writeEdtConfigurationProperties(configMdoPath: string, patch: Record<string, unknown>): void {
	let xmlText = fs.readFileSync(configMdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const languageCode = (typeof patch.languageCode === 'string' && patch.languageCode.trim())
		? patch.languageCode.trim()
		: readEdtConfigurationLanguageCode(configMdoPath);
	const indent = '  ';

	for (const lsKey of ['synonym', 'briefInformation', 'detailedInformation', 'copyright', 'vendorInformationAddress', 'configurationInformationAddress', 'caption', 'shortCaption']) {
		if (typeof patch[lsKey] === 'string') {
			const val = patch[lsKey] as string;
			const block = val ? serializeLocalStringBlock(lsKey, [{ key: languageCode, value: val }], indent, eol) : '';
			xmlText = replaceOrInsertAllBlocks(xmlText, lsKey, block, indent, eol);
		}
	}
	if (patch.localStringProperties && typeof patch.localStringProperties === 'object') {
		for (const [k, entries] of Object.entries(patch.localStringProperties as Record<string, unknown>)) {
			if (Array.isArray(entries)) {
				const block = serializeLocalStringBlock(k, entries as EdtLocalStringEntry[], indent, eol);
				xmlText = replaceOrInsertAllBlocks(xmlText, k, block, indent, eol);
			}
		}
	}

	if (patch.propertyStates && typeof patch.propertyStates === 'object' && !Array.isArray(patch.propertyStates)) {
		xmlText = patchExtensionBlockXml(
			xmlText,
			patch.propertyStates as Record<string, unknown>,
			'Configuration',
			indent,
			eol,
		);
	}

	const scalarFields = [
		'name',
		'comment',
		'defaultRunMode',
		'usePurposes',
		'scriptVariant',
		'defaultRoles',
		'defaultLanguage',
		'vendor',
		'version',
		'updateCatalogAddress',
		'dataLockControlMode',
		'objectAutonumerationMode',
		'modalityUseMode',
		'synchronousExtensionAndAddInCallUseMode',
		'synchronousPlatformExtensionAndAddInCallUseMode',
		'interfaceCompatibilityMode',
		'compatibilityMode',
		'configurationExtensionCompatibilityMode',
		'namePrefix',
		'configurationExtensionPurpose',
		'keepMappingToExtendedConfigurationObjectsByIDs',
		'homePageWorkArea',
		'startPageWorkingArea',
		'mainClientApplicationWindowMode',
		'clientApplicationTheme',
		'mainClientApplicationWindowInterfaceVariant',
		'clientApplicationWindowsOpenVariant',
		'version85InterfaceMigrationMode',
		'defaultStyle',
		'defaultReportAppearanceTemplate',
		'binaryDataStorageMode',
		'databaseTablespacesUseMode',
		'binaryDataBlockStorageUseMode',
	];
	for (const field of scalarFields) {
		if (patch[field] !== undefined) {
			xmlText = setScalarTagInSection(xmlText, field, patch[field], indent, eol);
		}
	}

	fs.writeFileSync(configMdoPath, xmlText, 'utf8');
}

export function setEdtConfigurationVersion(configMdoPath: string, version: string): void {
	writeEdtConfigurationProperties(configMdoPath, { version });
}

export function writeEdtExchangePlanContent(mdoPath: string, items: ExchangePlanContentItemDto[]): void {
	let xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const blocks = items
		.filter((item) => item.mdObject.trim())
		.map((item) =>
			`  <content>${eol}` +
			`    <mdObject>${escapeXml(item.mdObject.trim())}</mdObject>${eol}` +
			`    <autoRecord>${escapeXml(item.autoRecord.trim() || 'Allow')}</autoRecord>${eol}` +
			`  </content>`,
		)
		.join(eol);
	xmlText = replaceOrInsertAllBlocks(xmlText, 'content', blocks, '  ', eol);
	fs.writeFileSync(mdoPath, xmlText, 'utf8');
}

export function writeEdtExternalArtifactProperties(mdoPath: string, patch: Record<string, unknown>): void {
	writeEdtObjectProperties(mdoPath, patch);
}

function addConfigReference(configMdoPath: string, configTag: string, refValue: string): void {
	if (!fs.existsSync(configMdoPath)) {
		return;
	}
	let xml = fs.readFileSync(configMdoPath, 'utf8');
	const eol = detectEol(xml);
	const exactTag = `<${configTag}>${escapeXml(refValue)}</${configTag}>`;
	if (xml.includes(exactTag)) {
		return;
	}
	const closeTag = '</mdclass:Configuration>';
	const closeIdx = xml.lastIndexOf(closeTag);
	if (closeIdx < 0) {
		return;
	}
	const existingMatches = Array.from(xml.matchAll(new RegExp(`^[ \\t]*<${escapeRegex(configTag)}>[^<]+<\\/${escapeRegex(configTag)}>`, 'gm')));
	const insertPos = existingMatches.length > 0
		? existingMatches[existingMatches.length - 1].index! + existingMatches[existingMatches.length - 1][0].length
		: closeIdx;
	const prefix = insertPos === closeIdx ? '' : eol;
	const suffix = insertPos === closeIdx ? eol : '';
	xml = `${xml.slice(0, insertPos)}${prefix}  ${exactTag}${suffix}${xml.slice(insertPos)}`;
	fs.writeFileSync(configMdoPath, xml, 'utf8');
}

function removeConfigReference(configMdoPath: string, configTag: string, refValue: string): void {
	if (!fs.existsSync(configMdoPath)) {
		return;
	}
	const xml = fs.readFileSync(configMdoPath, 'utf8');
	const eol = detectEol(xml);
	const lineRe = new RegExp(`^[ \\t]*<${escapeRegex(configTag)}>${escapeRegex(refValue)}<\\/${escapeRegex(configTag)}>\\r?\\n?`, 'gm');
	const updated = xml.replace(lineRe, '');
	if (updated !== xml) {
		fs.writeFileSync(configMdoPath, updated.replace(new RegExp(`(${escapeRegex(eol)}){3,}`, 'g'), `${eol}${eol}`), 'utf8');
	}
}

function renameConfigReference(configMdoPath: string, configTag: string, oldRef: string, newRef: string): void {
	if (!fs.existsSync(configMdoPath)) {
		return;
	}
	const xml = fs.readFileSync(configMdoPath, 'utf8');
	const updated = xml.replace(
		new RegExp(`<${escapeRegex(configTag)}>${escapeRegex(oldRef)}<\\/${escapeRegex(configTag)}>`, 'g'),
		`<${configTag}>${escapeXml(newRef)}</${configTag}>`,
	);
	if (updated !== xml) {
		fs.writeFileSync(configMdoPath, updated, 'utf8');
	}
}

function buildMinimalObjectMdo(
	info: EdtObjectTypeInfo,
	name: string,
	synonym: string,
	languageCode: string,
	extraXml = '',
): string {
	const uuid = crypto.randomUUID();
	const lines: string[] = [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<mdclass:${info.xmlTag} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${uuid}">`,
		`  <name>${escapeXml(name)}</name>`,
	];
	if (synonym) {
		lines.push(
			`  <synonym>`,
			`    <key>${escapeXml(languageCode)}</key>`,
			`    <value>${escapeXml(synonym)}</value>`,
			`  </synonym>`,
		);
	}
	if (info.xmlTag === 'Language') {
		lines.push(`  <languageCode>${escapeXml(languageCode)}</languageCode>`);
	}
	if (info.xmlTag === 'CommonModule') {
		lines.push(`  <server>true</server>`, `  <externalConnection>true</externalConnection>`, `  <clientOrdinaryApplication>true</clientOrdinaryApplication>`);
	}
	if (info.xmlTag === 'Subsystem') {
		lines.push(`  <includeHelpInContents>true</includeHelpInContents>`, `  <includeInCommandInterface>true</includeInCommandInterface>`);
	}
	if (info.xmlTag === 'HTTPService') {
		lines.push(`  <rootURL>${escapeXml(name.toLowerCase())}</rootURL>`);
	}
	if (extraXml) {
		lines.push(extraXml);
	}
	lines.push(`</mdclass:${info.xmlTag}>`, ``);
	return lines.join('\n');
}

export function addEdtMdObject(
	srcRoot: string,
	kindOrTag: string,
	name: string,
	options?: { synonym?: string; languageCode?: string; createModules?: boolean },
): { mdoPath: string; configMdoPath: string } {
	const info = resolveEdtObjectTypeInfo(kindOrTag);
	const configMdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');
	const languageCode = options?.languageCode || readEdtConfigurationLanguageCode(configMdoPath);
	const synonym = options?.synonym ?? name;
	const objDir = path.join(srcRoot, info.folder, name);
	const mdoPath = path.join(objDir, `${name}.mdo`);
	if (fs.existsSync(mdoPath)) {
		throw new Error(`Metadata object already exists: ${mdoPath}`);
	}
	fs.mkdirSync(objDir, { recursive: true });
	fs.writeFileSync(mdoPath, buildMinimalObjectMdo(info, name, synonym, languageCode), 'utf8');
	if (options?.createModules !== false) {
		for (const modFile of info.defaultModules) {
			fs.writeFileSync(path.join(objDir, modFile), '', 'utf8');
		}
	}
	if (info.xmlTag === 'CommonForm') {
		fs.writeFileSync(path.join(objDir, 'Form.form'), buildMinimalFormXml(name), 'utf8');
		fs.writeFileSync(path.join(objDir, 'Module.bsl'), '', 'utf8');
	}
	addConfigReference(configMdoPath, info.configTag, `${info.refPrefix}.${name}`);
	return { mdoPath, configMdoPath };
}

export function renameEdtMdObject(
	srcRoot: string,
	kindOrTag: string,
	oldName: string,
	newName: string,
): { mdoPath: string } {
	const info = resolveEdtObjectTypeInfo(kindOrTag);
	const oldDir = path.join(srcRoot, info.folder, oldName);
	const newDir = path.join(srcRoot, info.folder, newName);
	if (!fs.existsSync(oldDir)) {
		throw new Error(`Source metadata object directory not found: ${oldDir}`);
	}
	if (fs.existsSync(newDir)) {
		throw new Error(`Target metadata object directory already exists: ${newDir}`);
	}
	fs.renameSync(oldDir, newDir);
	const oldMdo = path.join(newDir, `${oldName}.mdo`);
	const newMdo = path.join(newDir, `${newName}.mdo`);
	if (fs.existsSync(oldMdo)) {
		fs.renameSync(oldMdo, newMdo);
	}
	if (fs.existsSync(newMdo)) {
		let xml = fs.readFileSync(newMdo, 'utf8');
		xml = xml.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(newName)}</name>`);
		fs.writeFileSync(newMdo, xml, 'utf8');
	}
	const configMdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');
	renameConfigReference(configMdoPath, info.configTag, `${info.refPrefix}.${oldName}`, `${info.refPrefix}.${newName}`);
	return { mdoPath: newMdo };
}

function regenerateUuidsInXml(xmlText: string): string {
	return xmlText.replace(/\buuid="[0-9a-fA-F-]{36}"/g, () => `uuid="${crypto.randomUUID()}"`);
}

function copyDirectoryRecursive(srcDir: string, dstDir: string): void {
	fs.mkdirSync(dstDir, { recursive: true });
	for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
		const s = path.join(srcDir, entry.name);
		const d = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			copyDirectoryRecursive(s, d);
		} else {
			fs.copyFileSync(s, d);
		}
	}
}

export function duplicateEdtMdObject(
	srcRoot: string,
	kindOrTag: string,
	sourceName: string,
	newName: string,
): { mdoPath: string } {
	const info = resolveEdtObjectTypeInfo(kindOrTag);
	const srcDir = path.join(srcRoot, info.folder, sourceName);
	const dstDir = path.join(srcRoot, info.folder, newName);
	if (!fs.existsSync(srcDir)) {
		throw new Error(`Source metadata object not found: ${srcDir}`);
	}
	if (fs.existsSync(dstDir)) {
		throw new Error(`Target metadata object already exists: ${dstDir}`);
	}
	copyDirectoryRecursive(srcDir, dstDir);
	const copiedOldMdo = path.join(dstDir, `${sourceName}.mdo`);
	const targetMdo = path.join(dstDir, `${newName}.mdo`);
	if (fs.existsSync(copiedOldMdo)) {
		fs.renameSync(copiedOldMdo, targetMdo);
	}
	if (fs.existsSync(targetMdo)) {
		let xml = fs.readFileSync(targetMdo, 'utf8');
		xml = regenerateUuidsInXml(xml);
		xml = xml.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(newName)}</name>`);
		fs.writeFileSync(targetMdo, xml, 'utf8');
	}
	const configMdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');
	addConfigReference(configMdoPath, info.configTag, `${info.refPrefix}.${newName}`);
	return { mdoPath: targetMdo };
}

export function deleteEdtMdObject(srcRoot: string, kindOrTag: string, name: string): void {
	const info = resolveEdtObjectTypeInfo(kindOrTag);
	const objDir = path.join(srcRoot, info.folder, name);
	if (fs.existsSync(objDir)) {
		fs.rmSync(objDir, { recursive: true, force: true });
	}
	const configMdoPath = path.join(srcRoot, 'Configuration', 'Configuration.mdo');
	removeConfigReference(configMdoPath, info.configTag, `${info.refPrefix}.${name}`);
}

function buildChildNodeXml(
	childKind: EdtChildCollectionKind,
	name: string,
	synonym: string,
	languageCode: string,
	indent: string,
	eol: string,
	options?: { type?: EdtTypeDescriptionDto; formType?: string; templateType?: string },
): string {
	const xmlTag = CHILD_XML_TAG_BY_KIND[childKind];
	const uuid = crypto.randomUUID();
	const lines: string[] = [
		`${indent}<${xmlTag} uuid="${uuid}">`,
		`${indent}  <name>${escapeXml(name)}</name>`,
	];
	if (synonym) {
		lines.push(
			`${indent}  <synonym>`,
			`${indent}    <key>${escapeXml(languageCode)}</key>`,
			`${indent}    <value>${escapeXml(synonym)}</value>`,
			`${indent}  </synonym>`,
		);
	}
	if (
		childKind === 'attribute' ||
		childKind === 'tabularAttribute' ||
		childKind === 'dimension' ||
		childKind === 'resource' ||
		childKind === 'addressingAttribute' ||
		childKind === 'tableField' ||
		(childKind === 'operationParameter' && options?.type)
	) {
		const typeDto: EdtTypeDescriptionDto = options?.type ?? {
			types: [childKind === 'resource' ? 'Number' : 'String'],
			...(childKind === 'resource'
				? { numberQualifiers: { precision: 15, scale: 2, nonNegative: false } }
				: { stringQualifiers: { length: 100, allowedLength: 'Variable' } }),
		};
		lines.push(serializeTypeDescriptionBlock(typeDto, `${indent}  `, eol));
	}
	if (childKind === 'httpMethod') {
		lines.push(`${indent}  <httpMethod>GET</httpMethod>`);
	}
	if (childKind === 'form') {
		lines.push(`${indent}  <formType>${escapeXml(options?.formType || 'Managed')}</formType>`);
	}
	if (childKind === 'template') {
		const xmlType = normalizeTemplateTypeToXml(options?.templateType);
		if (xmlType !== 'SpreadsheetDocument') {
			lines.push(`${indent}  <templateType>${escapeXml(xmlType)}</templateType>`);
		}
	}
	lines.push(`${indent}</${xmlTag}>`);
	return lines.join(eol);
}

const NESTED_PARENT_BY_CHILD_KIND: Partial<Record<EdtChildCollectionKind, { parentTag: string; childTag: string; label: string }>> = {
	tabularAttribute: { parentTag: 'tabularSections', childTag: 'attributes', label: 'Tabular section' },
	operationParameter: { parentTag: 'operations', childTag: 'parameters', label: 'Operation' },
	httpMethod: { parentTag: 'urlTemplates', childTag: 'methods', label: 'URL template' },
	tableField: { parentTag: 'tables', childTag: 'fields', label: 'External data source table' },
	dimensionTable: { parentTag: 'cubes', childTag: 'dimensionTables', label: 'Cube' },
};

function mutateChildContainer(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	tabularName: string | undefined,
	mutator: (containerXml: string, tag: string, indent: string, eol: string, lang: string) => string,
): void {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const languageCode = readEdtConfigurationLanguageCode(mdoPath);
	const xmlTag = CHILD_XML_TAG_BY_KIND[childKind];

	const nested = NESTED_PARENT_BY_CHILD_KIND[childKind];
	if (nested) {
		if (!tabularName) {
			throw new Error(`Parent item name is required for ${childKind} operations.`);
		}
		const parentBlocks = findDirectChildBlocks(xmlText, nested.parentTag);
		const targetParent = parentBlocks.find((b) => b.name === tabularName);
		if (!targetParent) {
			throw new Error(`${nested.label} not found: ${tabularName}`);
		}
		const updatedParent = mutator(targetParent.text, nested.childTag, '    ', eol, languageCode);
		const result = xmlText.slice(0, targetParent.start) + updatedParent + xmlText.slice(targetParent.end);
		fs.writeFileSync(mdoPath, result, 'utf8');
		return;
	}

	const result = mutator(xmlText, xmlTag, '  ', eol, languageCode);
	fs.writeFileSync(mdoPath, result, 'utf8');
}

export function addEdtMdChildNode(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	name: string,
	options?: { synonym?: string; tabularName?: string; type?: EdtTypeDescriptionDto; formType?: string; templateType?: string },
): void {
	mutateChildContainer(mdoPath, childKind, options?.tabularName, (container, tag, indent, eol, lang) => {
		const existing = findDirectChildBlocks(container, tag);
		if (existing.some((b) => b.name === name)) {
			throw new Error(`Child ${childKind} '${name}' already exists in ${mdoPath}`);
		}
		const newBlock = buildChildNodeXml(childKind, name, options?.synonym ?? name, lang, indent, eol, options);
		if (existing.length > 0) {
			const last = existing[existing.length - 1];
			return `${container.slice(0, last.end)}${eol}${newBlock}${container.slice(last.end)}`;
		}
		const closeIdx = container.lastIndexOf('</');
		if (closeIdx < 0) {
			return container;
		}
		const before = container.slice(0, closeIdx).replace(/[ \t]+$/, '');
		const sep = before.endsWith(eol) ? '' : eol;
		return `${before}${sep}${newBlock}${eol}${container.slice(closeIdx).replace(/^[ \t]+/, '')}`;
	});
}

export function renameEdtMdChildNode(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	oldName: string,
	newName: string,
	tabularName?: string,
): void {
	mutateChildContainer(mdoPath, childKind, tabularName, (container, tag) => {
		const blocks = findDirectChildBlocks(container, tag);
		const target = blocks.find((b) => b.name === oldName);
		if (!target) {
			throw new Error(`Child ${childKind} '${oldName}' not found in ${mdoPath}`);
		}
		if (blocks.some((b) => b.name === newName)) {
			throw new Error(`Target child ${childKind} '${newName}' already exists in ${mdoPath}`);
		}
		const renamed = target.text.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(newName)}</name>`);
		return container.slice(0, target.start) + renamed + container.slice(target.end);
	});
}

export function deleteEdtMdChildNode(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	name: string,
	tabularName?: string,
): void {
	mutateChildContainer(mdoPath, childKind, tabularName, (container, tag, _indent, eol) => {
		const blocks = findDirectChildBlocks(container, tag);
		const target = blocks.find((b) => b.name === name);
		if (!target) {
			return container;
		}
		let afterEnd = target.end;
		if (container.slice(afterEnd).startsWith(eol)) {
			afterEnd += eol.length;
		}
		return container.slice(0, target.start) + container.slice(afterEnd);
	});
}

export function duplicateEdtMdChildNode(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	sourceName: string,
	newName: string,
	tabularName?: string,
): void {
	mutateChildContainer(mdoPath, childKind, tabularName, (container, tag, _indent, eol) => {
		const blocks = findDirectChildBlocks(container, tag);
		const source = blocks.find((b) => b.name === sourceName);
		if (!source) {
			throw new Error(`Source child ${childKind} '${sourceName}' not found in ${mdoPath}`);
		}
		if (blocks.some((b) => b.name === newName)) {
			throw new Error(`Target child ${childKind} '${newName}' already exists in ${mdoPath}`);
		}
		let copy = regenerateUuidsInXml(source.text);
		copy = copy.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(newName)}</name>`);
		return `${container.slice(0, source.end)}${eol}${copy}${container.slice(source.end)}`;
	});
}

export function reorderEdtMdChildNodes(
	mdoPath: string,
	childKind: EdtChildCollectionKind,
	orderedNames: string[],
	tabularName?: string,
): void {
	mutateChildContainer(mdoPath, childKind, tabularName, (container, tag, _indent, eol) => {
		const blocks = findDirectChildBlocks(container, tag);
		if (blocks.length <= 1) {
			return container;
		}
		const byName = new Map<string, string>();
		for (const b of blocks) {
			byName.set(b.name, b.text);
		}
		const orderedBlocks: string[] = [];
		const used = new Set<string>();
		for (const n of orderedNames) {
			const txt = byName.get(n);
			if (txt && !used.has(n)) {
				orderedBlocks.push(txt);
				used.add(n);
			}
		}
		for (const b of blocks) {
			if (!used.has(b.name)) {
				orderedBlocks.push(b.text);
			}
		}
		const firstStart = blocks[0].start;
		const lastEnd = blocks[blocks.length - 1].end;
		return container.slice(0, firstStart) + orderedBlocks.join(eol) + container.slice(lastEnd);
	});
}

function buildMinimalFormXml(formName: string): string {
	return [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">`,
		`  <autoCommandBar>`,
		`    <name>ФормаКоманднаяПанель</name>`,
		`    <id>-1</id>`,
		`    <autoFill>true</autoFill>`,
		`  </autoCommandBar>`,
		`  <attributes>`,
		`    <name>Объект</name>`,
		`    <id>1</id>`,
		`    <main>true</main>`,
		`  </attributes>`,
		`  <commandInterface>`,
		`    <navigationPanel/>`,
		`    <commandBar/>`,
		`  </commandInterface>`,
		`  <!-- ${escapeXml(formName)} -->`,
		`</form:Form>`,
		``,
	].join('\n');
}

export function addEdtObjectForm(
	mdoPath: string,
	formName: string,
	options?: { synonym?: string; formType?: string },
): { formXmlPath: string; modulePath: string } {
	addEdtMdChildNode(mdoPath, 'form', formName, {
		synonym: options?.synonym ?? formName,
		formType: options?.formType ?? 'Managed',
	});
	const formDir = path.join(path.dirname(mdoPath), 'Forms', formName);
	fs.mkdirSync(formDir, { recursive: true });
	const formXmlPath = path.join(formDir, 'Form.form');
	const modulePath = path.join(formDir, 'Module.bsl');
	if (!fs.existsSync(formXmlPath)) {
		fs.writeFileSync(formXmlPath, buildMinimalFormXml(formName), 'utf8');
	}
	if (!fs.existsSync(modulePath)) {
		fs.writeFileSync(modulePath, '', 'utf8');
	}
	return { formXmlPath, modulePath };
}

export function renameEdtObjectForm(mdoPath: string, oldName: string, newName: string): void {
	renameEdtMdChildNode(mdoPath, 'form', oldName, newName);
	const formsRoot = path.join(path.dirname(mdoPath), 'Forms');
	const oldDir = path.join(formsRoot, oldName);
	const newDir = path.join(formsRoot, newName);
	if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
		fs.renameSync(oldDir, newDir);
	}
}

export function deleteEdtObjectForm(mdoPath: string, formName: string): void {
	deleteEdtMdChildNode(mdoPath, 'form', formName);
	const formDir = path.join(path.dirname(mdoPath), 'Forms', formName);
	if (fs.existsSync(formDir)) {
		fs.rmSync(formDir, { recursive: true, force: true });
	}
}

export type EdtTemplateOwnerTarget =
	| { kind: 'object' }
	| { kind: 'table'; tableName: string }
	| { kind: 'cube'; cubeName: string }
	| { kind: 'dimensionTable'; cubeName: string; dimensionTableName: string };

export function resolveEdtTemplateDir(
	mdoPath: string,
	templateName: string,
	ownerTarget?: EdtTemplateOwnerTarget,
): string {
	const objDir = path.dirname(mdoPath);
	if (ownerTarget?.kind === 'table') {
		return path.join(objDir, 'Tables', ownerTarget.tableName, 'Templates', templateName);
	}
	if (ownerTarget?.kind === 'cube') {
		return path.join(objDir, 'Cubes', ownerTarget.cubeName, 'Templates', templateName);
	}
	if (ownerTarget?.kind === 'dimensionTable') {
		return path.join(
			objDir,
			'Cubes',
			ownerTarget.cubeName,
			'DimensionTables',
			ownerTarget.dimensionTableName,
			'Templates',
			templateName,
		);
	}
	return path.join(objDir, 'Templates', templateName);
}

function mutateTemplateContainer(
	mdoPath: string,
	ownerTarget: EdtTemplateOwnerTarget | undefined,
	mutator: (containerXml: string, tag: string, indent: string, eol: string, lang: string) => string,
): void {
	if (!ownerTarget || ownerTarget.kind === 'object') {
		mutateChildContainer(mdoPath, 'template', undefined, mutator);
		return;
	}
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const lang = readEdtConfigurationLanguageCode(mdoPath);
	if (ownerTarget.kind === 'table') {
		const tables = findDirectChildBlocks(xmlText, 'tables');
		const target = tables.find((b) => b.name === ownerTarget.tableName);
		if (!target) {
			throw new Error(`External data source table not found: ${ownerTarget.tableName}`);
		}
		const updated = mutator(target.text, 'templates', '    ', eol, lang);
		fs.writeFileSync(mdoPath, xmlText.slice(0, target.start) + updated + xmlText.slice(target.end), 'utf8');
		return;
	}
	if (ownerTarget.kind === 'cube') {
		const cubes = findDirectChildBlocks(xmlText, 'cubes');
		const target = cubes.find((b) => b.name === ownerTarget.cubeName);
		if (!target) {
			throw new Error(`Cube not found: ${ownerTarget.cubeName}`);
		}
		const updated = mutator(target.text, 'templates', '    ', eol, lang);
		fs.writeFileSync(mdoPath, xmlText.slice(0, target.start) + updated + xmlText.slice(target.end), 'utf8');
		return;
	}
	const cubes = findDirectChildBlocks(xmlText, 'cubes');
	const cube = cubes.find((b) => b.name === ownerTarget.cubeName);
	if (!cube) {
		throw new Error(`Cube not found: ${ownerTarget.cubeName}`);
	}
	const dims = findDirectChildBlocks(cube.text, 'dimensionTables');
	const dim = dims.find((b) => b.name === ownerTarget.dimensionTableName);
	if (!dim) {
		throw new Error(`Dimension table not found: ${ownerTarget.dimensionTableName}`);
	}
	const updatedDim = mutator(dim.text, 'templates', '      ', eol, lang);
	const updatedCube = cube.text.slice(0, dim.start) + updatedDim + cube.text.slice(dim.end);
	fs.writeFileSync(mdoPath, xmlText.slice(0, cube.start) + updatedCube + xmlText.slice(cube.end), 'utf8');
}

function appendOrInsertChildXml(
	container: string,
	tag: string,
	newBlock: string,
	eol: string,
): string {
	const existing = findDirectChildBlocks(container, tag);
	if (existing.length > 0) {
		const last = existing[existing.length - 1];
		return `${container.slice(0, last.end)}${eol}${newBlock}${container.slice(last.end)}`;
	}
	const closeIdx = container.lastIndexOf('</');
	if (closeIdx < 0) {
		return container;
	}
	const before = container.slice(0, closeIdx).replace(/[ \t]+$/, '');
	const sep = before.endsWith(eol) ? '' : eol;
	return `${before}${sep}${newBlock}${eol}${container.slice(closeIdx).replace(/^[ \t]+/, '')}`;
}

export function addEdtObjectTemplate(
	mdoPath: string,
	templateName: string,
	options?: {
		synonym?: string;
		templateType?: string;
		sourceFilePath?: string;
		ownerTarget?: EdtTemplateOwnerTarget;
	},
): { templateDir: string; primaryFile: string; createdFiles: string[] } {
	const normalizedType = normalizeTemplateTypeToXml(options?.templateType);
	mutateTemplateContainer(mdoPath, options?.ownerTarget, (container, tag, indent, eol, lang) => {
		const existing = findDirectChildBlocks(container, tag);
		if (existing.some((b) => b.name === templateName)) {
			throw new Error(`Child template '${templateName}' already exists in ${mdoPath}`);
		}
		const newBlock = buildChildNodeXml('template', templateName, options?.synonym ?? templateName, lang, indent, eol, {
			templateType: normalizedType,
		});
		return appendOrInsertChildXml(container, tag, newBlock, eol);
	});
	const templateDir = resolveEdtTemplateDir(mdoPath, templateName, options?.ownerTarget);
	const written = writeEdtTemplatePayload(templateDir, {
		templateType: normalizedType,
		sourceFilePath: options?.sourceFilePath,
	});
	return {
		templateDir,
		primaryFile: written.primaryFile,
		createdFiles: written.createdFiles,
	};
}

function syncMainDataCompositionSchemaOnTemplateChange(
	mdoPath: string,
	oldTemplateName: string,
	newTemplateName?: string,
): void {
	const xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const match = xmlText.match(/<mainDataCompositionSchema>([^<]*)<\/mainDataCompositionSchema>/);
	if (!match) {
		return;
	}
	const currentRef = match[1].trim();
	const suffix = `.Template.${oldTemplateName}`;
	if (!currentRef.endsWith(suffix)) {
		return;
	}
	let updated: string;
	if (newTemplateName) {
		const nextRef = `${currentRef.slice(0, -suffix.length)}.Template.${newTemplateName}`;
		updated = setScalarTagInSection(xmlText, 'mainDataCompositionSchema', nextRef, '  ', eol);
	} else {
		updated = replaceOrInsertAllBlocks(xmlText, 'mainDataCompositionSchema', '', '  ', eol);
	}
	fs.writeFileSync(mdoPath, updated, 'utf8');
}

export function renameEdtObjectTemplate(
	mdoPath: string,
	oldName: string,
	newName: string,
	options?: { ownerTarget?: EdtTemplateOwnerTarget },
): void {
	mutateTemplateContainer(mdoPath, options?.ownerTarget, (container, tag) => {
		const blocks = findDirectChildBlocks(container, tag);
		const target = blocks.find((b) => b.name === oldName);
		if (!target) {
			throw new Error(`Child template '${oldName}' not found in ${mdoPath}`);
		}
		if (blocks.some((b) => b.name === newName)) {
			throw new Error(`Target child template '${newName}' already exists in ${mdoPath}`);
		}
		const renamed = target.text.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(newName)}</name>`);
		return container.slice(0, target.start) + renamed + container.slice(target.end);
	});
	const oldDir = resolveEdtTemplateDir(mdoPath, oldName, options?.ownerTarget);
	const newDir = resolveEdtTemplateDir(mdoPath, newName, options?.ownerTarget);
	if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) {
		fs.mkdirSync(path.dirname(newDir), { recursive: true });
		fs.renameSync(oldDir, newDir);
	}
	if (!options?.ownerTarget || options.ownerTarget.kind === 'object') {
		syncMainDataCompositionSchemaOnTemplateChange(mdoPath, oldName, newName);
	}
}

export function deleteEdtObjectTemplate(
	mdoPath: string,
	templateName: string,
	options?: { ownerTarget?: EdtTemplateOwnerTarget },
): void {
	mutateTemplateContainer(mdoPath, options?.ownerTarget, (container, tag, _indent, eol) => {
		const blocks = findDirectChildBlocks(container, tag);
		const target = blocks.find((b) => b.name === templateName);
		if (!target) {
			return container;
		}
		let afterEnd = target.end;
		if (container.slice(afterEnd).startsWith(eol)) {
			afterEnd += eol.length;
		}
		return container.slice(0, target.start) + container.slice(afterEnd);
	});
	const tplDir = resolveEdtTemplateDir(mdoPath, templateName, options?.ownerTarget);
	if (fs.existsSync(tplDir)) {
		fs.rmSync(tplDir, { recursive: true, force: true });
	}
	if (!options?.ownerTarget || options.ownerTarget.kind === 'object') {
		syncMainDataCompositionSchemaOnTemplateChange(mdoPath, templateName, undefined);
	}
}

export function setEdtMainDataCompositionSchema(mdoPath: string, templateName?: string): void {
	let xmlText = fs.readFileSync(mdoPath, 'utf8');
	const eol = detectEol(xmlText);
	const clean = templateName?.trim() ?? '';
	if (!clean) {
		xmlText = replaceOrInsertAllBlocks(xmlText, 'mainDataCompositionSchema', '', '  ', eol);
		fs.writeFileSync(mdoPath, xmlText, 'utf8');
		return;
	}
	const rootMatch = xmlText.match(/<mdclass:([A-Za-z0-9_]+)\b/);
	const rootKind = rootMatch?.[1] ?? 'Report';
	const nameMatch = xmlText.match(/<name>([^<]+)<\/name>/);
	const objName = nameMatch?.[1]?.trim() || path.basename(mdoPath, '.mdo');
	const refValue = clean.includes('.') ? clean : `${rootKind}.${objName}.Template.${clean}`;
	xmlText = setScalarTagInSection(xmlText, 'mainDataCompositionSchema', refValue, '  ', eol);
	fs.writeFileSync(mdoPath, xmlText, 'utf8');
}

export function initEmptyEdtCfe(
	targetDir: string,
	options: {
		name: string;
		synonym?: string;
		namePrefix?: string;
		purpose?: 'Customization' | 'AddOn' | 'Patch';
		compatibilityMode?: string;
		languageCode?: string;
		platformVersion?: string;
	},
): { projectDir: string; configMdoPath: string } {
	const name = options.name.trim();
	const namePrefix = options.namePrefix ?? `${name}_`;
	const synonym = options.synonym ?? name;
	const purpose = options.purpose ?? 'Customization';
	const compat = options.compatibilityMode ?? 'Version8_3_24';
	const langCode = options.languageCode ?? 'ru';
	const platformVer = options.platformVersion ?? '8.3.27';

	const srcDir = path.join(targetDir, 'src');
	const dtInfDir = path.join(targetDir, 'DT-INF');
	const cfgDir = path.join(srcDir, 'Configuration');
	const langDir = path.join(srcDir, 'Languages', 'Русский');
	fs.mkdirSync(dtInfDir, { recursive: true });
	fs.mkdirSync(cfgDir, { recursive: true });
	fs.mkdirSync(langDir, { recursive: true });

	fs.writeFileSync(
		path.join(dtInfDir, 'PROJECT.PMF'),
		`Manifest-Version: 1.0\nRuntime-Version: ${platformVer}\n`,
		'utf8',
	);
	fs.writeFileSync(
		path.join(targetDir, '.project'),
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<projectDescription>`,
			`  <name>${escapeXml(name)}</name>`,
			`  <comment></comment>`,
			`  <projects></projects>`,
			`  <buildSpec>`,
			`    <buildCommand>`,
			`      <name>org.eclipse.xtext.ui.shared.xtextBuilder</name>`,
			`      <arguments></arguments>`,
			`    </buildCommand>`,
			`  </buildSpec>`,
			`  <natures>`,
			`    <nature>org.eclipse.xtext.ui.shared.xtextNature</nature>`,
			`    <nature>com._1c.g5.v8.dt.core.V8ExtensionNature</nature>`,
			`  </natures>`,
			`</projectDescription>`,
			``,
		].join('\n'),
		'utf8',
	);

	const langUuid = crypto.randomUUID();
	fs.writeFileSync(
		path.join(langDir, 'Русский.mdo'),
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${langUuid}">`,
			`  <name>Русский</name>`,
			`  <synonym>`,
			`    <key>${escapeXml(langCode)}</key>`,
			`    <value>Русский</value>`,
			`  </synonym>`,
			`  <languageCode>${escapeXml(langCode)}</languageCode>`,
			`</mdclass:Language>`,
			``,
		].join('\n'),
		'utf8',
	);

	const cfgUuid = crypto.randomUUID();
	const configMdoPath = path.join(cfgDir, 'Configuration.mdo');
	fs.writeFileSync(
		configMdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Configuration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${cfgUuid}">`,
			`  <name>${escapeXml(name)}</name>`,
			`  <synonym>`,
			`    <key>${escapeXml(langCode)}</key>`,
			`    <value>${escapeXml(synonym)}</value>`,
			`  </synonym>`,
			`  <objectBelonging>Adopted</objectBelonging>`,
			`  <extension xsi:type="mdclassExtension:ConfigurationExtension"/>`,
			`  <containedObjects classId="9cd510cd-abfc-11d4-9434-004095e12fc7" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="9fcd25a0-4822-11d4-9414-008048da11f9" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="e3687481-0a87-462c-a166-9f34594f9bba" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="9de14907-ec23-4a07-96f0-85521cb6b53b" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="51f2d5d8-ea4d-4064-8892-82951750031e" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="e68182ea-4237-4383-967f-90c1e3370bc7" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="fb282519-a103-4dd3-bc12-cb271d631dfc" objectId="${crypto.randomUUID()}"/>`,
			`  <configurationExtensionCompatibilityMode>${escapeXml(compat)}</configurationExtensionCompatibilityMode>`,
			`  <configurationExtensionPurpose>${escapeXml(purpose)}</configurationExtensionPurpose>`,
			`  <namePrefix>${escapeXml(namePrefix)}</namePrefix>`,
			`  <defaultRunMode>ManagedApplication</defaultRunMode>`,
			`  <usePurposes>PlatformApplication</usePurposes>`,
			`  <scriptVariant>Russian</scriptVariant>`,
			`  <defaultLanguage>Language.Русский</defaultLanguage>`,
			`  <languages>Language.Русский</languages>`,
			`</mdclass:Configuration>`,
			``,
		].join('\n'),
		'utf8',
	);

	return { projectDir: targetDir, configMdoPath };
}

export function initEmptyEdtConfiguration(
	targetDir: string,
	options: {
		name: string;
		synonym?: string;
		compatibilityMode?: string;
		languageCode?: string;
		platformVersion?: string;
	},
): { projectDir: string; configMdoPath: string } {
	const name = options.name.trim();
	const synonym = options.synonym ?? name;
	const compat = options.compatibilityMode ?? '8.3.27';
	const langCode = options.languageCode ?? 'ru';
	const platformVer = options.platformVersion ?? '8.3.27';

	const srcDir = path.join(targetDir, 'src');
	const dtInfDir = path.join(targetDir, 'DT-INF');
	const cfgDir = path.join(srcDir, 'Configuration');
	const langDir = path.join(srcDir, 'Languages', 'Русский');
	fs.mkdirSync(dtInfDir, { recursive: true });
	fs.mkdirSync(cfgDir, { recursive: true });
	fs.mkdirSync(langDir, { recursive: true });

	fs.writeFileSync(
		path.join(dtInfDir, 'PROJECT.PMF'),
		`Manifest-Version: 1.0\nRuntime-Version: ${platformVer}\n`,
		'utf8',
	);
	fs.writeFileSync(
		path.join(targetDir, '.project'),
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<projectDescription>`,
			`  <name>${escapeXml(name)}</name>`,
			`  <comment></comment>`,
			`  <projects></projects>`,
			`  <buildSpec>`,
			`    <buildCommand>`,
			`      <name>org.eclipse.xtext.ui.shared.xtextBuilder</name>`,
			`      <arguments></arguments>`,
			`    </buildCommand>`,
			`  </buildSpec>`,
			`  <natures>`,
			`    <nature>org.eclipse.xtext.ui.shared.xtextNature</nature>`,
			`    <nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature>`,
			`  </natures>`,
			`</projectDescription>`,
			``,
		].join('\n'),
		'utf8',
	);

	const langUuid = crypto.randomUUID();
	fs.writeFileSync(
		path.join(langDir, 'Русский.mdo'),
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${langUuid}">`,
			`  <name>Русский</name>`,
			`  <synonym>`,
			`    <key>${escapeXml(langCode)}</key>`,
			`    <value>Русский</value>`,
			`  </synonym>`,
			`  <languageCode>${escapeXml(langCode)}</languageCode>`,
			`</mdclass:Language>`,
			``,
		].join('\n'),
		'utf8',
	);

	const cfgUuid = crypto.randomUUID();
	const configMdoPath = path.join(cfgDir, 'Configuration.mdo');
	fs.writeFileSync(
		configMdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${cfgUuid}">`,
			`  <name>${escapeXml(name)}</name>`,
			`  <synonym>`,
			`    <key>${escapeXml(langCode)}</key>`,
			`    <value>${escapeXml(synonym)}</value>`,
			`  </synonym>`,
			`  <containedObjects classId="9cd510cd-abfc-11d4-9434-004095e12fc7" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="9fcd25a0-4822-11d4-9414-008048da11f9" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="e3687481-0a87-462c-a166-9f34594f9bba" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="9de14907-ec23-4a07-96f0-85521cb6b53b" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="51f2d5d8-ea4d-4064-8892-82951750031e" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="e68182ea-4237-4383-967f-90c1e3370bc7" objectId="${crypto.randomUUID()}"/>`,
			`  <containedObjects classId="fb282519-a103-4dd3-bc12-cb271d631dfc" objectId="${crypto.randomUUID()}"/>`,
			`  <configurationExtensionCompatibilityMode>${escapeXml(compat)}</configurationExtensionCompatibilityMode>`,
			`  <defaultRunMode>ManagedApplication</defaultRunMode>`,
			`  <usePurposes>PersonalComputer</usePurposes>`,
			`  <scriptVariant>Russian</scriptVariant>`,
			`  <defaultLanguage>Language.Русский</defaultLanguage>`,
			`  <dataLockControlMode>Managed</dataLockControlMode>`,
			`  <objectAutonumerationMode>NotAutoFree</objectAutonumerationMode>`,
			`  <modalityUseMode>DontUse</modalityUseMode>`,
			`  <synchronousPlatformExtensionAndAddInCallUseMode>DontUse</synchronousPlatformExtensionAndAddInCallUseMode>`,
			`  <compatibilityMode>${escapeXml(compat)}</compatibilityMode>`,
			`  <languages>Language.Русский</languages>`,
			`</mdclass:Configuration>`,
			``,
		].join('\n'),
		'utf8',
	);

	return { projectDir: targetDir, configMdoPath };
}

export function addEdtExternalArtifact(
	targetRoot: string,
	kind: 'ExternalDataProcessor' | 'ExternalReport',
	name: string,
	options?: { synonym?: string; languageCode?: string; createDefaultForm?: boolean },
): { mdoPath: string; objectDir: string } {
	const folder = kind === 'ExternalReport' ? 'ExternalReports' : 'ExternalDataProcessors';
	const langCode = options?.languageCode ?? 'ru';
	const synonym = options?.synonym ?? name;
	const objDir = path.join(targetRoot, folder, name);
	const mdoPath = path.join(objDir, `${name}.mdo`);
	if (fs.existsSync(mdoPath)) {
		throw new Error(`External artifact already exists: ${mdoPath}`);
	}
	fs.mkdirSync(objDir, { recursive: true });
	const uuid = crypto.randomUUID();
	const formUuid = crypto.randomUUID();
	const createForm = options?.createDefaultForm !== false;
	const lines: string[] = [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<mdclass:${kind} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${uuid}">`,
		`  <name>${escapeXml(name)}</name>`,
		`  <synonym>`,
		`    <key>${escapeXml(langCode)}</key>`,
		`    <value>${escapeXml(synonym)}</value>`,
		`  </synonym>`,
	];
	if (createForm) {
		lines.push(
			`  <defaultForm>${kind}.${escapeXml(name)}.Form.Форма</defaultForm>`,
			`  <forms uuid="${formUuid}">`,
			`    <name>Форма</name>`,
			`    <synonym>`,
			`      <key>${escapeXml(langCode)}</key>`,
			`      <value>Форма</value>`,
			`    </synonym>`,
			`    <formType>Managed</formType>`,
			`  </forms>`,
		);
	}
	lines.push(`</mdclass:${kind}>`, ``);
	fs.writeFileSync(mdoPath, lines.join('\n'), 'utf8');
	fs.writeFileSync(path.join(objDir, 'ObjectModule.bsl'), '', 'utf8');
	if (createForm) {
		const formDir = path.join(objDir, 'Forms', 'Форма');
		fs.mkdirSync(formDir, { recursive: true });
		fs.writeFileSync(path.join(formDir, 'Form.form'), buildMinimalFormXml('Форма'), 'utf8');
		fs.writeFileSync(path.join(formDir, 'Module.bsl'), '', 'utf8');
	}
	return { mdoPath, objectDir: objDir };
}
