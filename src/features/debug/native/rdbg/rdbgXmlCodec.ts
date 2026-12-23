/**
 * Fast template-based XML encoder and reusable `fast-xml-parser` decoder for 1C RDBG HTTP.
 * Zero DOM allocation, zero runtime code emission, exact wire namespaces and BOM handling.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module rdbgXmlCodec
 */

import { XMLParser } from 'fast-xml-parser';
import {
	NULL_UUID,
	RDBG_NS,
	normalizeTargetType,
	type RdbgApiCapabilities,
	type RdbgAttachDebugUIResult,
	type RdbgAutoAttachSettings,
	type RdbgBaseValueInfo,
	type RdbgBreakpointInfo,
	type RdbgCalcResult,
	type RdbgCalcSourceData,
	type RdbgCollectionItemInfo,
	type RdbgContextPropInfo,
	type RdbgDebugAreaInfo,
	type RdbgDebugTargetId,
	type RdbgExceptionInfo,
	type RdbgInitialDebugSettings,
	type RdbgMeasureData,
	type RdbgMeasureLineWire,
	type RdbgMeasureModuleWire,
	type RdbgModifyValueResult,
	type RdbgModuleBpInfo,
	type RdbgModuleId,
	type RdbgModuleType,
	type RdbgPingCommand,
	type RdbgRteFilter,
	type RdbgStackItem,
	type RdbgStepAction,
	type RdbgTargetState,
	type RdbgTargetStateInfo,
} from './rdbgTypes';

const UTF8_BOM = '\uFEFF';
const XML_DECL = `${UTF8_BOM}<?xml version="1.0" encoding="UTF-8"?>`;

const ALWAYS_ARRAY_TAGS = new Set([
	'callStack',
	'moduleBPInfo',
	'bpInfo',
	'valueOfContextPropInfo',
	'valueOfCollectionInfo',
	'valueOfEnumInfo',
	'item',
	'moduleData',
	'lineInfo',
	'strTemplate',
	'areaName',
	'errorInfo',
	'stackTraceElement',
	'expr',
	'calcItem',
	'interfaces',
	'dsPairInfo',
	'userInfo',
	'debugAreaInfo',
	'addTargetID',
]);

const SHARED_PARSER = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	removeNSPrefix: true,
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: false,
	isArray: (tagName, jPath) => {
		const pathStr = typeof jPath === 'string' ? jPath : String(jPath);
		if (tagName === 'id') {
			return pathStr === 'response.id';
		}
		if (tagName === 'targetID') {
			return false;
		}
		if (tagName === 'targetType') {
			return pathStr.endsWith('.autoAttachSettings.targetType') || pathStr.endsWith('.debugAreaInfo.targetType');
		}
		if (tagName === 'result') {
			return pathStr === 'response.result';
		}
		return ALWAYS_ARRAY_TAGS.has(tagName);
	},
});

type XmlNode = Record<string, unknown>;

function isRecord(value: unknown): value is XmlNode {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray<T = unknown>(value: unknown): T[] {
	if (Array.isArray(value)) {
		return value as T[];
	}
	if (value === undefined || value === null || value === '') {
		return [];
	}
	return [value as T];
}

function asText(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (isRecord(value) && '#text' in value) {
		return asText(value['#text']);
	}
	return '';
}

function asBool(value: unknown, fallback = false): boolean {
	if (typeof value === 'boolean') {
		return value;
	}
	const text = asText(value).trim().toLowerCase();
	if (text === 'true' || text === '1') {
		return true;
	}
	if (text === 'false' || text === '0') {
		return false;
	}
	return fallback;
}

function asInt(value: unknown, fallback = 0): number {
	const text = asText(value).trim();
	if (!text) {
		return fallback;
	}
	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function asOptionalInt(value: unknown): number | undefined {
	const text = asText(value).trim();
	if (!text) {
		return undefined;
	}
	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&apos;');
}

export function encodeBase64Utf8(value: string): string {
	return Buffer.from(value, 'utf8').toString('base64');
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decodes a UTF-8 Base64 wire field, falling back to plain text if not encoded. */
export function decodeBase64Utf8(value: unknown): string {
	const raw = asText(value);
	if (!raw) {
		return '';
	}
	const compact = raw.replace(/\s+/g, '');
	if (compact.length === 0) {
		return '';
	}
	if (compact.length % 4 === 0 && BASE64_RE.test(compact)) {
		try {
			return Buffer.from(compact, 'base64').toString('utf8');
		} catch {
			return raw;
		}
	}
	return raw;
}

function stripBom(xml: string): string {
	return xml.charCodeAt(0) === 0xfeff ? xml.slice(1) : xml;
}

function parseRootXml(xml: string): XmlNode | undefined {
	const cleaned = stripBom(xml).trim();
	if (!cleaned) {
		return undefined;
	}
	const parsed: unknown = SHARED_PARSER.parse(cleaned);
	return isRecord(parsed) ? parsed : undefined;
}

function getResponseNode(xml: string): XmlNode | undefined {
	const root = parseRootXml(xml);
	if (!root) {
		return undefined;
	}
	if (isRecord(root.response)) {
		return root.response;
	}
	return root;
}

function wrapRequest(
	xsiType: string,
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	innerXml: string,
	extraNamespaces = ''
): string {
	return (
		`${XML_DECL}<request xmlns="${RDBG_NS.rdbg}" xmlns:rdbg="${RDBG_NS.rdbg}" ` +
		`xmlns:base="${RDBG_NS.base}" xmlns:xsi="${RDBG_NS.xsi}" xmlns:xs="${RDBG_NS.xs}"` +
		`${extraNamespaces} xsi:type="rdbg:${xsiType}">` +
		`<infoBaseAlias>${escapeXml(infoBaseAlias)}</infoBaseAlias>` +
		`<idOfDebuggerUI>${escapeXml(idOfDebuggerUI)}</idOfDebuggerUI>` +
		`${innerXml}</request>`
	);
}

function encodeModuleIdXml(tagName: string, moduleID: RdbgModuleId): string {
	const parts: string[] = [
		`<base:type>${moduleID.type}</base:type>`,
		moduleID.url ? `<base:URL>${escapeXml(moduleID.url)}</base:URL>` : '<base:URL/>',
		moduleID.extensionName
			? `<base:extensionName>${escapeXml(moduleID.extensionName)}</base:extensionName>`
			: '',
		`<base:objectID>${escapeXml(moduleID.objectID)}</base:objectID>`,
		`<base:propertyID>${escapeXml(moduleID.propertyID)}</base:propertyID>`,
		`<base:extId>${moduleID.extId ?? 0}</base:extId>`,
		moduleID.version ? `<base:version>${escapeXml(moduleID.version)}</base:version>` : '',
	];
	return `<${tagName}>${parts.join('')}</${tagName}>`;
}

function encodeTargetIdLightXml(tagName: string, targetId: string): string {
	return `<${tagName}><base:id>${escapeXml(targetId)}</base:id></${tagName}>`;
}

function encodeTargetIdFullXml(tagName: string, target: RdbgDebugTargetId): string {
	const parts: string[] = [
		`<base:id>${escapeXml(target.id)}</base:id>`,
		`<base:seanceId>${escapeXml(target.seanceId)}</base:seanceId>`,
		`<base:seanceNo>${target.seanceNo}</base:seanceNo>`,
		target.infoBaseInstanceID
			? `<base:infoBaseInstanceID>${escapeXml(target.infoBaseInstanceID)}</base:infoBaseInstanceID>`
			: '',
		`<base:infoBaseAlias>${escapeXml(target.infoBaseAlias)}</base:infoBaseAlias>`,
		`<base:isServerInfoBase>${target.isServerInfoBase ? 'true' : 'false'}</base:isServerInfoBase>`,
		`<base:userName>${escapeXml(target.userName)}</base:userName>`,
		target.configVersion ? `<base:configVersion>${escapeXml(target.configVersion)}</base:configVersion>` : '',
		`<base:targetType>${target.targetType}</base:targetType>`,
	];
	return `<${tagName}>${parts.join('')}</${tagName}>`;
}

function encodeBreakpointInfoXml(bp: RdbgBreakpointInfo, capabilities: RdbgApiCapabilities): string {
	const parts: string[] = [
		`<bp:line>${bp.line}</bp:line>`,
		`<bp:isActive>${bp.isActive ? 'true' : 'false'}</bp:isActive>`,
	];
	if (capabilities.supportsExtendedBreakpoints) {
		const breakOnCond = Boolean(bp.breakOnCondition ?? (bp.condition && bp.condition.length > 0));
		parts.push(`<bp:breakOnCondition>${breakOnCond ? 'true' : 'false'}</bp:breakOnCondition>`);
		parts.push(`<bp:condition>${escapeXml(bp.condition ?? '')}</bp:condition>`);
		const breakOnParent = Boolean(bp.breakOnParentMethod && bp.parentMethod);
		parts.push(`<bp:breakOnParentMethod>${breakOnParent ? 'true' : 'false'}</bp:breakOnParentMethod>`);
		parts.push(`<bp:parentMethod>${escapeXml(bp.parentMethod ?? '')}</bp:parentMethod>`);
		const breakOnHit = Boolean(bp.breakOnHitCount);
		parts.push(`<bp:breakOnHitCount>${breakOnHit ? 'true' : 'false'}</bp:breakOnHitCount>`);
		parts.push(`<bp:hitCountVariant>${bp.hitCountVariant ?? 0}</bp:hitCountVariant>`);
		parts.push(`<bp:hitCount>${bp.hitCount ?? 0}</bp:hitCount>`);
		const showMsg = Boolean(bp.showOutputMessage);
		parts.push(`<bp:showOutputMessage>${showMsg ? 'true' : 'false'}</bp:showOutputMessage>`);
		parts.push(`<bp:putDescription>${escapeXml(bp.putDescription ?? '')}</bp:putDescription>`);
		parts.push(`<bp:putExpressionResult>${escapeXml(bp.putExpressionResult ?? '')}</bp:putExpressionResult>`);
		parts.push(`<bp:putStackTrace>${bp.putStackTrace ? 'true' : 'false'}</bp:putStackTrace>`);
		parts.push(`<bp:putHitCount>${bp.putHitCount ? 'true' : 'false'}</bp:putHitCount>`);
		parts.push(`<bp:continueExecution>${bp.continueExecution ? 'true' : 'false'}</bp:continueExecution>`);
		if (bp.currentHitCounter !== undefined) {
			parts.push(`<bp:currentHitCounter>${bp.currentHitCounter}</bp:currentHitCounter>`);
		}
		if (bp.temp !== undefined) {
			parts.push(`<bp:temp>${bp.temp ? 'true' : 'false'}</bp:temp>`);
		}
		if (bp.user !== undefined) {
			parts.push(`<bp:user>${escapeXml(bp.user)}</bp:user>`);
		}
	} else {
		if (bp.condition) {
			parts.push(`<bp:breakOnCondition>true</bp:breakOnCondition>`);
			parts.push(`<bp:condition>${escapeXml(bp.condition)}</bp:condition>`);
		} else {
			parts.push(`<bp:breakOnCondition>false</bp:breakOnCondition>`);
			parts.push(`<bp:condition/>`);
		}
	}
	return `<bp:bpInfo>${parts.join('')}</bp:bpInfo>`;
}

function encodeBpWorkspaceItemsXml(modules: readonly RdbgModuleBpInfo[], capabilities: RdbgApiCapabilities): string {
	return modules
		.filter((mod) => mod.bpInfo.length > 0)
		.map((mod) => {
			const bps = mod.bpInfo.map((bp) => encodeBreakpointInfoXml(bp, capabilities)).join('');
			return `<bp:moduleBPInfo>${encodeModuleIdXml('bp:id', mod.id)}${bps}</bp:moduleBPInfo>`;
		})
		.join('');
}

function encodeRteFilterXml(tagName: string, filter: RdbgRteFilter): string {
	const items = filter.items
		.map(
			(item) =>
				`<rte:strTemplate><rte:include>${item.include ? 'true' : 'false'}</rte:include>` +
				`<rte:str>${escapeXml(item.str)}</rte:str></rte:strTemplate>`
		)
		.join('');
	return (
		`<${tagName}>` +
		`<rte:stopOnErrors>${filter.stopOnErrors ? 'true' : 'false'}</rte:stopOnErrors>` +
		`<rte:analyzeErrorStr>${filter.analyzeErrorStr ? 'true' : 'false'}</rte:analyzeErrorStr>` +
		`${items}</${tagName}>`
	);
}

function encodeAutoAttachXml(tagName: string, settings: RdbgAutoAttachSettings): string {
	const types = settings.targetTypes.map((t) => `<aa:targetType>${t}</aa:targetType>`).join('');
	const areas = settings.areaNames.map((a) => `<aa:areaName>${escapeXml(a)}</aa:areaName>`).join('');
	return `<${tagName}>${types}${areas}</${tagName}>`;
}

function encodeDebugAreaXml(area: RdbgDebugAreaInfo): string {
	const dsPairs = (area.dsPairs ?? [])
		.map(
			(p) =>
				`<area:dsPairInfo><area:name>${escapeXml(p.name)}</area:name>` +
				`<area:value>${escapeXml(p.value)}</area:value>` +
				`<area:use>${p.use ? 'true' : 'false'}</area:use></area:dsPairInfo>`
		)
		.join('');
	const types = (area.targetTypes ?? []).map((t) => `<area:targetType>${t}</area:targetType>`).join('');
	const users = (area.users ?? [])
		.map(
			(u) =>
				`<area:userInfo><area:name>${escapeXml(u.name)}</area:name>` +
				`<area:use>${u.use ? 'true' : 'false'}</area:use></area:userInfo>`
		)
		.join('');
	return (
		`<debugAreaInfo>` +
		`<area:name>${escapeXml(area.name)}</area:name>` +
		`<area:useMaskOfDSArea>${area.useMaskOfDSArea ? 'true' : 'false'}</area:useMaskOfDSArea>` +
		`${dsPairs}` +
		`<area:useMaskOfTargetTypes>${area.useMaskOfTargetTypes ? 'true' : 'false'}</area:useMaskOfTargetTypes>` +
		`${types}` +
		`<area:useMaskOfUsers>${area.useMaskOfUsers ? 'true' : 'false'}</area:useMaskOfUsers>` +
		`${users}</debugAreaInfo>`
	);
}

function encodeCalcSourceDataXml(
	tagName: string,
	expr: RdbgCalcSourceData,
	capabilities: RdbgApiCapabilities
): string {
	const calcItems = expr.path
		.map((item) => {
			if (item.itemType === 'expression') {
				return (
					`<calc:calcItem><calc:itemType>expression</calc:itemType>` +
					`<calc:expression>${escapeXml(item.expression)}</calc:expression>` +
					`<calc:property/></calc:calcItem>`
				);
			}
			if (item.itemType === 'property') {
				return (
					`<calc:calcItem><calc:itemType>property</calc:itemType>` +
					`<calc:expression/>` +
					`<calc:property>${escapeXml(item.property)}</calc:property></calc:calcItem>`
				);
			}
			return (
				`<calc:calcItem><calc:itemType>index</calc:itemType>` +
				`<calc:expression/><calc:property/>` +
				`<calc:index>${item.index}</calc:index></calc:calcItem>`
			);
		})
		.join('');
	const interfaces = expr.interfaces.map((iface) => `<calc:interfaces>${iface}</calc:interfaces>`).join('');
	const pagingXml =
		capabilities.supportsCollectionPaging && expr.startIndex !== undefined && expr.pageSize !== undefined
			? `<calc:startIndex>${expr.startIndex}</calc:startIndex><calc:pageSize>${expr.pageSize}</calc:pageSize>`
			: '';
	const maxTextSize = expr.maxTextSize ?? 0;
	const stopOnFirstEOL = expr.stopOnFirstEOL ? 'true' : 'false';
	const presXml = capabilities.supportsPresOptions
		? `<calc:presOptions><calc:maxTextSize>${maxTextSize}</calc:maxTextSize><calc:stopOnFirstEOL>${stopOnFirstEOL}</calc:stopOnFirstEOL></calc:presOptions>`
		: `<calc:maxTextSize>${maxTextSize}</calc:maxTextSize>`;

	return (
		`<${tagName}>` +
		`<calc:stackLevel>${expr.stackLevel}</calc:stackLevel>` +
		`<calc:srcCalcInfo>` +
		`<calc:expressionID>${escapeXml(expr.expressionID)}</calc:expressionID>` +
		`<calc:expressionResultID>${escapeXml(expr.expressionResultID)}</calc:expressionResultID>` +
		`${calcItems}${interfaces}${pagingXml}` +
		`</calc:srcCalcInfo>` +
		`${presXml}</${tagName}>`
	);
}

// ---------------------------------------------------------------------------
// Request Encoders
// ---------------------------------------------------------------------------

export function encodeAttachDebugUIRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	userName?: string,
	credentials?: string
): string {
	const parts: string[] = [];
	if (userName) {
		parts.push(`<userName>${encodeBase64Utf8(userName)}</userName>`);
	}
	if (credentials) {
		parts.push(`<credentials>${encodeBase64Utf8(credentials)}</credentials>`);
	}
	parts.push(`<options><foregroundAbility>true</foregroundAbility></options>`);
	return wrapRequest('RDBGAttachDebugUIRequest', infoBaseAlias, idOfDebuggerUI, parts.join(''));
}

export function encodeDetachDebugUIRequest(infoBaseAlias: string, idOfDebuggerUI: string): string {
	return wrapRequest('RDBGDetachDebugUIRequest', infoBaseAlias, idOfDebuggerUI, '');
}

export function encodeInitSettingsRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	settings: RdbgInitialDebugSettings,
	capabilities: RdbgApiCapabilities
): string {
	const dataParts: string[] = [];
	if (settings.breakOnNextLine !== undefined) {
		dataParts.push(`<breakOnNextLine>${settings.breakOnNextLine ? 'true' : 'false'}</breakOnNextLine>`);
	}
	if (settings.measureMode) {
		dataParts.push(`<measureMode>${escapeXml(settings.measureMode)}</measureMode>`);
	}
	if (settings.bpWorkspace && settings.bpWorkspace.length > 0) {
		dataParts.push(`<bpWorkspace>${encodeBpWorkspaceItemsXml(settings.bpWorkspace, capabilities)}</bpWorkspace>`);
	}
	if (settings.rteProcessing) {
		dataParts.push(encodeRteFilterXml('rteProcessing', settings.rteProcessing));
	}
	// Note exact 1C wire typo: `inacessibleModuleID` (single 'c').
	if (settings.inaccessibleModuleIDs && settings.inaccessibleModuleIDs.length > 0) {
		for (const modId of settings.inaccessibleModuleIDs) {
			dataParts.push(encodeModuleIdXml('inacessibleModuleID', modId));
		}
	}
	if (settings.debugAreaInfo && settings.debugAreaInfo.length > 0) {
		for (const area of settings.debugAreaInfo) {
			dataParts.push(encodeDebugAreaXml(area));
		}
	}
	if (settings.autoAttachSettings) {
		dataParts.push(encodeAutoAttachXml('autoAttachSettings', settings.autoAttachSettings));
	}
	const extraNs =
		` xmlns:bp="${RDBG_NS.bp}" xmlns:rte="${RDBG_NS.rteFilter}"` +
		` xmlns:aa="${RDBG_NS.autoAttach}" xmlns:area="${RDBG_NS.area}"`;
	const inner = dataParts.length > 0 ? `<data>${dataParts.join('')}</data>` : '';
	return wrapRequest('RDBGSetInitialDebugSettingsRequest', infoBaseAlias, idOfDebuggerUI, inner, extraNs);
}

export function encodeGetDbgTargetsRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	debugAreaName?: string
): string {
	// Note exact 1C wire typo: `degugAreaName`.
	const inner = debugAreaName ? `<degugAreaName>${escapeXml(debugAreaName)}</degugAreaName>` : '';
	return wrapRequest('RDBGSGetDbgTargetsRequest', infoBaseAlias, idOfDebuggerUI, inner);
}

export function encodeAttachDetachTargetsRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	attach: boolean,
	targetIds: readonly string[]
): string {
	const idsXml = targetIds.map((id) => encodeTargetIdLightXml('id', id)).join('');
	return wrapRequest(
		'RDBGAttachDetachDebugTargetsRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`<attach>${attach ? 'true' : 'false'}</attach>${idsXml}`
	);
}

export function encodeGetDbgTargetStateRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string
): string {
	return wrapRequest(
		'RDBGGetDbgTargetStateRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		encodeTargetIdLightXml('id', targetId)
	);
}

export function encodeSetAutoAttachSettingsRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	settings: RdbgAutoAttachSettings
): string {
	return wrapRequest(
		'RDBGSetAutoAttachSettingsRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		encodeAutoAttachXml('autoAttachSettings', settings),
		` xmlns:aa="${RDBG_NS.autoAttach}"`
	);
}

export function encodeSetListOfDebugAreaRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	areas: readonly RdbgDebugAreaInfo[]
): string {
	const inner = areas.map((a) => encodeDebugAreaXml(a)).join('');
	return wrapRequest(
		'RDBGSetListOfDebugAreaRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		inner,
		` xmlns:area="${RDBG_NS.area}"`
	);
}

export function encodeSetBreakpointsRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	modules: readonly RdbgModuleBpInfo[],
	capabilities: RdbgApiCapabilities
): string {
	const items = encodeBpWorkspaceItemsXml(modules, capabilities);
	return wrapRequest(
		'RDBGSetBreakpointsRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`<bpWorkspace>${items}</bpWorkspace>`,
		` xmlns:bp="${RDBG_NS.bp}"`
	);
}

export function encodeSetBreakOnRteRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	filter: RdbgRteFilter
): string {
	return wrapRequest(
		'RDBGSetRunTimeErrorProcessingRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		encodeRteFilterXml('state', filter),
		` xmlns:rte="${RDBG_NS.rteFilter}"`
	);
}

export function encodeSetBreakOnNextStatementRequest(infoBaseAlias: string, idOfDebuggerUI: string): string {
	// Note exact 1C wire typo: `RDBGSetBreamOnNextStatementRequest`.
	return wrapRequest('RDBGSetBreamOnNextStatementRequest', infoBaseAlias, idOfDebuggerUI, '');
}

export function encodeClearBreakOnNextStatementRequest(infoBaseAlias: string, idOfDebuggerUI: string): string {
	return wrapRequest('RDBGClearBreakOnNextStatementRequest', infoBaseAlias, idOfDebuggerUI, '');
}

export function encodeStepRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string,
	action: RdbgStepAction,
	simple = true
): string {
	return wrapRequest(
		'RDBGStepRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`${encodeTargetIdLightXml('targetID', targetId)}<action>${action}</action><simple>${simple ? 'true' : 'false'}</simple>`
	);
}

export function encodeGetCallStackRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string
): string {
	return wrapRequest(
		'RDBGGetCallStackRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		encodeTargetIdLightXml('id', targetId)
	);
}

export function encodeEvalLocalVariablesRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string,
	expr: RdbgCalcSourceData,
	calcWaitingTimeMs: number,
	capabilities: RdbgApiCapabilities
): string {
	return wrapRequest(
		'RDBGEvalLocalVariablesRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`<calcWaitingTime>${Math.max(0, Math.round(calcWaitingTimeMs))}</calcWaitingTime>` +
			`${encodeTargetIdLightXml('targetID', targetId)}` +
			`${encodeCalcSourceDataXml('expr', expr, capabilities)}`,
		` xmlns:calc="${RDBG_NS.calc}"`
	);
}

export function encodeEvalExprBatchRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string,
	expressions: readonly RdbgCalcSourceData[],
	calcWaitingTimeMs: number,
	capabilities: RdbgApiCapabilities
): string {
	const exprXml = expressions.map((e) => encodeCalcSourceDataXml('expr', e, capabilities)).join('');
	return wrapRequest(
		'RDBGEvalExprRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`<calcWaitingTime>${Math.max(0, Math.round(calcWaitingTimeMs))}</calcWaitingTime>` +
			`${encodeTargetIdLightXml('targetID', targetId)}` +
			`${exprXml}`,
		` xmlns:calc="${RDBG_NS.calc}"`
	);
}

export function encodeModifyValueRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targetId: string,
	modifyDataPath: RdbgCalcSourceData,
	valueExpression: string,
	timeoutMs: number,
	capabilities: RdbgApiCapabilities
): string {
	return wrapRequest(
		'RDBGModifyValueRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`${encodeTargetIdLightXml('targetID', targetId)}` +
			`${encodeCalcSourceDataXml('modifyDataPath', modifyDataPath, capabilities)}` +
			`<newValueInfo><calc:variant>expr</calc:variant>` +
			`<calc:valueExpression>${escapeXml(valueExpression)}</calc:valueExpression></newValueInfo>` +
			`<timeout>${Math.max(1000, Math.round(timeoutMs))}</timeout>`,
		` xmlns:calc="${RDBG_NS.calc}"`
	);
}

export function encodeSetMeasureModeRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	measureModeSeanceId: string | undefined
): string {
	const seanceId = measureModeSeanceId || NULL_UUID;
	return wrapRequest(
		'RDBGSetMeasureModeRequest',
		infoBaseAlias,
		idOfDebuggerUI,
		`<measureModeSeanceID>${escapeXml(seanceId)}</measureModeSeanceID>`
	);
}

export function encodeTerminateRequest(
	infoBaseAlias: string,
	idOfDebuggerUI: string,
	targets: readonly RdbgDebugTargetId[]
): string {
	const inner = targets.map((t) => encodeTargetIdFullXml('targetID', t)).join('');
	return wrapRequest('RDBGTerminateRequest', infoBaseAlias, idOfDebuggerUI, inner);
}

// ---------------------------------------------------------------------------
// Response Decoders
// ---------------------------------------------------------------------------

function decodeModuleId(node: unknown): RdbgModuleId {
	if (!isRecord(node)) {
		return { type: 'ConfigModule', objectID: NULL_UUID, propertyID: NULL_UUID };
	}
	const rawType = asText(node.type);
	const type: RdbgModuleType =
		rawType === 'SystemFormModule' ||
		rawType === 'SystemModule' ||
		rawType === 'ExtMDModule' ||
		rawType === 'ExtensionModule'
			? rawType
			: 'ConfigModule';
	const url = asText(node.URL);
	const extensionName = asText(node.extensionName);
	const version = asText(node.version);
	return {
		type,
		objectID: asText(node.objectID) || NULL_UUID,
		propertyID: asText(node.propertyID) || NULL_UUID,
		...(url ? { url } : {}),
		...(extensionName ? { extensionName } : {}),
		...(node.extId !== undefined ? { extId: asInt(node.extId, 0) } : {}),
		...(version ? { version } : {}),
	};
}

function decodeTargetId(node: unknown): RdbgDebugTargetId {
	const unwrapped = Array.isArray(node) ? node[0] : node;
	if (!isRecord(unwrapped)) {
		return {
			id: '',
			seanceId: '',
			seanceNo: 0,
			infoBaseAlias: '',
			targetType: 'Unknown',
			userName: '',
		};
	}
	const infoBaseInstanceID = asText(unwrapped.infoBaseInstanceID);
	const configVersion = asText(unwrapped.configVersion);
	const rawType = Array.isArray(unwrapped.targetType) ? unwrapped.targetType[0] : unwrapped.targetType;
	return {
		id: asText(unwrapped.id),
		seanceId: asText(unwrapped.seanceId),
		seanceNo: asInt(unwrapped.seanceNo, 0),
		infoBaseAlias: asText(unwrapped.infoBaseAlias),
		targetType: normalizeTargetType(asText(rawType)),
		userName: asText(unwrapped.userName),
		...(unwrapped.isServerInfoBase !== undefined ? { isServerInfoBase: asBool(unwrapped.isServerInfoBase) } : {}),
		...(infoBaseInstanceID ? { infoBaseInstanceID } : {}),
		...(configVersion ? { configVersion } : {}),
	};
}

function decodeStackItem(node: unknown): RdbgStackItem {
	if (!isRecord(node)) {
		return { moduleID: decodeModuleId(undefined), lineNo: 1, presentation: '' };
	}
	return {
		moduleID: decodeModuleId(node.moduleID),
		lineNo: asInt(node.lineNo, 1),
		presentation: decodeBase64Utf8(node.presentation),
		...(node.isFantom !== undefined ? { isFantom: asBool(node.isFantom) } : {}),
	};
}

function decodeBaseValueInfo(node: unknown, fallbackName = ''): RdbgBaseValueInfo {
	if (!isRecord(node)) {
		return {
			name: fallbackName,
			typeName: '',
			presentation: '',
			isExpandable: false,
			isContext: false,
			isIndexedCollection: false,
			isEnum: false,
		};
	}
	const typeName = asText(node.typeName);
	const typeCode = asOptionalInt(node.typeCode);
	const pres = decodeBase64Utf8(node.pres);
	const valueString = node.valueString !== undefined ? decodeBase64Utf8(node.valueString) : undefined;
	const isContext = asBool(node.isSupportIContext);
	const isIndexedCollection = asBool(node.isIIndexedCollectionRO ?? node.isIIndexedCollectionRo);
	const isEnum = asBool(node.isSupportIEnumValue);
	const isExpandable = isContext || isIndexedCollection || isEnum || asBool(node.isExpandable);
	const collectionSize = asOptionalInt(node.collectionSize);
	const errorStr = node.errorStr !== undefined ? decodeBase64Utf8(node.errorStr) : undefined;

	let presentation = pres;
	if (!presentation && typeCode === 0) {
		presentation = 'Неопределено';
	} else if (!presentation && typeCode === 1) {
		presentation = 'Null';
	} else if (!presentation && typeCode === 2 && node.valueBoolean !== undefined) {
		presentation = asBool(node.valueBoolean) ? 'Да' : 'Нет';
	} else if (!presentation && typeCode === 3 && node.valueDecimal !== undefined) {
		presentation = asText(node.valueDecimal);
	} else if (!presentation && typeCode === 4 && valueString !== undefined) {
		presentation = valueString;
	} else if (!presentation && typeCode === 5 && node.valueDateTime !== undefined) {
		presentation = asText(node.valueDateTime);
	} else if (!presentation && typeCode === 100 && typeName) {
		presentation = `${typeName}.ПустаяСсылка`;
	} else if (!presentation && valueString !== undefined) {
		presentation = valueString;
	}

	return {
		name: asText(node.name) || fallbackName,
		typeName,
		...(typeCode !== undefined ? { typeCode } : {}),
		presentation,
		...(valueString !== undefined ? { valueString } : {}),
		isExpandable,
		isContext,
		isIndexedCollection,
		isEnum,
		...(node.isWritable !== undefined ? { isWritable: asBool(node.isWritable) } : {}),
		...(collectionSize !== undefined ? { collectionSize } : {}),
		...(errorStr ? { errorStr } : {}),
	};
}

function decodeContextPropInfo(node: unknown): RdbgContextPropInfo | undefined {
	if (!isRecord(node)) {
		return undefined;
	}
	const propInfo = isRecord(node.propInfo) ? node.propInfo : undefined;
	const name = asText(node.name) || asText(propInfo?.propName) || asText(node.propName);
	const valueNode = isRecord(node.valueInfo) ? node.valueInfo : node;
	const isWritable =
		node.isWritable !== undefined
			? asBool(node.isWritable)
			: propInfo?.isWritable !== undefined
				? asBool(propInfo.isWritable)
				: undefined;
	const errorStr = node.errorStr !== undefined ? decodeBase64Utf8(node.errorStr) : undefined;
	return {
		name,
		valueInfo: decodeBaseValueInfo(valueNode, name),
		...(isWritable !== undefined ? { isWritable } : {}),
		...(errorStr ? { errorStr } : {}),
	};
}

function decodeCollectionItemInfo(node: unknown, fallbackIndex: number): RdbgCollectionItemInfo | undefined {
	if (!isRecord(node)) {
		return undefined;
	}
	const index = asInt(node.index ?? node.itemIndex, fallbackIndex);
	const valueNode = isRecord(node.valueInfo) ? node.valueInfo : node;
	const rawInlineProps = asArray(node.valueOfContextPropInfo);
	const inlineProps: RdbgContextPropInfo[] = [];
	for (const raw of rawInlineProps) {
		const decoded = decodeContextPropInfo(raw);
		if (decoded) {
			inlineProps.push(decoded);
		}
	}
	return {
		index,
		valueInfo: decodeBaseValueInfo(valueNode, `[${index}]`),
		...(inlineProps.length > 0 ? { contextProperties: inlineProps } : {}),
	};
}

function decodeCalcResult(node: unknown): RdbgCalcResult {
	if (!isRecord(node)) {
		return {
			expressionResultID: '',
			errorOccurred: false,
			contextProperties: [],
			collectionItems: [],
			enumItems: [],
		};
	}
	const calcRes = isRecord(node.calculationResult) ? node.calculationResult : node;
	const resultValueInfo = isRecord(node.resultValueInfo)
		? decodeBaseValueInfo(node.resultValueInfo)
		: isRecord(calcRes.resultValueInfo)
			? decodeBaseValueInfo(calcRes.resultValueInfo)
			: undefined;

	const contextProperties: RdbgContextPropInfo[] = [];
	for (const raw of asArray(calcRes.valueOfContextPropInfo)) {
		const decoded = decodeContextPropInfo(raw);
		if (decoded) {
			contextProperties.push(decoded);
		}
	}

	const collectionItems: RdbgCollectionItemInfo[] = [];
	const rawCols = asArray(calcRes.valueOfCollectionInfo);
	for (let i = 0; i < rawCols.length; i += 1) {
		const decoded = decodeCollectionItemInfo(rawCols[i], i);
		if (decoded) {
			collectionItems.push(decoded);
		}
	}

	const enumItems: RdbgCollectionItemInfo[] = [];
	const rawEnums = asArray(calcRes.valueOfEnumInfo);
	for (let i = 0; i < rawEnums.length; i += 1) {
		const decoded = decodeCollectionItemInfo(rawEnums[i], i);
		if (decoded) {
			enumItems.push(decoded);
		}
	}

	const exceptionStr = node.exceptionStr !== undefined ? decodeBase64Utf8(node.exceptionStr) : undefined;
	return {
		expressionResultID: asText(node.expressionResultID),
		errorOccurred: asBool(node.errorOccurred),
		...(exceptionStr ? { exceptionStr } : {}),
		...(resultValueInfo ? { resultValueInfo } : {}),
		contextProperties,
		collectionItems,
		enumItems,
	};
}

function decodeExceptionInfo(node: unknown): RdbgExceptionInfo {
	if (!isRecord(node)) {
		return { descr: 'Неизвестная ошибка времени выполнения' };
	}
	const descr = asText(node.descr) || decodeBase64Utf8(node.presentation) || 'Ошибка времени выполнения';
	const lineNo = asOptionalInt(node.lineNo);
	const code = asOptionalInt(node.code);
	const additionalInfo = asText(node.additionalInfo) || undefined;
	return {
		descr,
		...(code !== undefined ? { code } : {}),
		...(lineNo !== undefined ? { lineNo } : {}),
		...(isRecord(node.moduleID) ? { moduleID: decodeModuleId(node.moduleID) } : {}),
		...(additionalInfo ? { additionalInfo } : {}),
	};
}

function decodeBpWorkspace(rawWorkspace: unknown): RdbgModuleBpInfo[] {
	const rawModules = isRecord(rawWorkspace)
		? asArray(rawWorkspace.moduleBPInfo)
		: asArray(rawWorkspace);
	const modules: RdbgModuleBpInfo[] = [];
	for (const rawMod of rawModules) {
		if (!isRecord(rawMod)) {
			continue;
		}
		const bps: RdbgBreakpointInfo[] = [];
		for (const rawBp of asArray(rawMod.bpInfo)) {
			if (!isRecord(rawBp)) {
				continue;
			}
			bps.push({
				line: asInt(rawBp.line, 1),
				isActive: asBool(rawBp.isActive, true),
				condition: asText(rawBp.condition) || undefined,
				currentHitCounter: asOptionalInt(rawBp.currentHitCounter),
			});
		}
		modules.push({
			id: decodeModuleId(rawMod.id),
			bpInfo: bps,
		});
	}
	return modules;
}

function decodeMeasureData(node: unknown): RdbgMeasureData {
	if (!isRecord(node)) {
		return {
			totalDurability: 0,
			totalIndepServerWorkTime: 0,
			performanceFrequency: 1,
			modules: [],
		};
	}
	const modules: RdbgMeasureModuleWire[] = [];
	for (const rawMod of asArray(node.moduleData)) {
		if (!isRecord(rawMod)) {
			continue;
		}
		const lines: RdbgMeasureLineWire[] = [];
		for (const rawLine of asArray(rawMod.lineInfo)) {
			if (!isRecord(rawLine)) {
				continue;
			}
			lines.push({
				lineNo: asInt(rawLine.lineNo, 1),
				frequency: asInt(rawLine.frequency, 0),
				durability: asInt(rawLine.durability, 0),
				pureDurability: asInt(rawLine.pureDurability, 0),
				serverCallSignal: asBool(rawLine.serverCallSignal),
			});
		}
		modules.push({
			moduleID: decodeModuleId(rawMod.moduleID),
			lines,
		});
	}
	const sessionID = asText(node.sessionID) || undefined;
	return {
		...(isRecord(node.targetID) ? { targetID: decodeTargetId(node.targetID) } : {}),
		...(sessionID ? { sessionID } : {}),
		totalDurability: asInt(node.totalDurability, 0),
		totalIndepServerWorkTime: asInt(node.totalIndepServerWorkTime, 0),
		performanceFrequency: Math.max(1, asInt(node.performanceFrequency, 1)),
		modules,
	};
}

export function decodeApiVersionResponse(xml: string): string | undefined {
	const resp = getResponseNode(xml);
	const version = resp ? asText(resp.version).trim() : '';
	return version || undefined;
}

export function decodeAttachDebugUIResponse(xml: string): RdbgAttachDebugUIResult {
	const resp = getResponseNode(xml);
	const rawNode = resp ? (Array.isArray(resp.result) ? resp.result[0] : resp.result) : undefined;
	const raw = asText(rawNode).trim();
	switch (raw) {
		case 'registered':
		case 'credentialsRequired':
		case 'ibInDebug':
		case 'notRegistered':
		case 'fullCredentialsRequired':
			return raw;
		default:
			return 'unknown';
	}
}

export function decodeDetachDebugUIResponse(xml: string): boolean {
	const resp = getResponseNode(xml);
	const rawNode = resp ? (Array.isArray(resp.result) ? resp.result[0] : resp.result) : undefined;
	return rawNode !== undefined ? asBool(rawNode, true) : true;
}

export function decodeGetDbgTargetsResponse(xml: string): RdbgDebugTargetId[] {
	const resp = getResponseNode(xml);
	if (!resp) {
		return [];
	}
	return asArray(resp.id).map((node) => decodeTargetId(node));
}

export function decodeGetDbgTargetStateResponse(xml: string): RdbgTargetState {
	const resp = getResponseNode(xml);
	const raw = resp ? asText(resp.state).trim() : '';
	switch (raw) {
		case 'NotRegistered':
		case 'Registered':
		case 'WaitDebugger':
		case 'Worked':
		case 'StopOnNextLine':
		case 'Evaluating':
		case 'Terminating':
		case 'Last':
			return raw;
		default:
			return 'Undefined';
	}
}

export function decodeAttachDetachTargetsResponse(xml: string): RdbgTargetStateInfo[] {
	const resp = getResponseNode(xml);
	if (!resp) {
		return [];
	}
	return asArray(resp.item)
		.filter(isRecord)
		.map((item) => ({
			targetID: decodeTargetId(item.targetID),
			state: (asText(item.state).trim() || 'Undefined') as RdbgTargetState,
		}));
}

export function decodeStepResponse(xml: string): RdbgTargetStateInfo[] {
	return decodeAttachDetachTargetsResponse(xml);
}

export function decodeGetCallStackResponse(xml: string): RdbgStackItem[] {
	const resp = getResponseNode(xml);
	if (!resp) {
		return [];
	}
	return asArray(resp.callStack).map((node) => decodeStackItem(node));
}

export function decodeEvalLocalVariablesResponse(xml: string): RdbgCalcResult | undefined {
	const resp = getResponseNode(xml);
	if (!resp) {
		return undefined;
	}
	const results = asArray(resp.result);
	return results.length > 0 ? decodeCalcResult(results[0]) : undefined;
}

export function decodeEvalExprBatchResponse(xml: string): RdbgCalcResult[] {
	const resp = getResponseNode(xml);
	if (!resp) {
		return [];
	}
	return asArray(resp.result).map((node) => decodeCalcResult(node));
}

export function decodeModifyValueResponse(xml: string): RdbgModifyValueResult {
	const resp = getResponseNode(xml);
	if (!resp) {
		return { processed: true };
	}
	const errorDescr = resp.errorDescr !== undefined ? decodeBase64Utf8(resp.errorDescr) : undefined;
	const newValueState = isRecord(resp.newValueState) ? decodeBaseValueInfo(resp.newValueState) : undefined;
	return {
		processed: asBool(resp.processed, true),
		...(newValueState ? { newValueState } : {}),
		...(errorDescr ? { errorDescr } : {}),
	};
}

export function decodePingResponse(xml: string): RdbgPingCommand[] {
	const resp = getResponseNode(xml);
	if (!resp) {
		return [];
	}
	const commands: RdbgPingCommand[] = [];
	for (const raw of asArray(resp.result)) {
		if (!isRecord(raw)) {
			continue;
		}
		const cmdID = asText(raw.cmdID).trim();
		switch (cmdID) {
			case 'targetStarted':
				commands.push({ cmdID: 'targetStarted', targetID: decodeTargetId(raw.targetID) });
				break;
			case 'targetQuit':
				commands.push({ cmdID: 'targetQuit', targetID: decodeTargetId(raw.targetID) });
				break;
			case 'correctedBP':
				commands.push({ cmdID: 'correctedBP', bpWorkspace: decodeBpWorkspace(raw.bpWorkspace) });
				break;
			case 'rteProcessing':
				commands.push({
					cmdID: 'rteProcessing',
					targetID: decodeTargetId(raw.targetID),
					exception: decodeExceptionInfo(raw.exception),
					callStack: asArray(raw.callStack).map((s) => decodeStackItem(s)),
				});
				break;
			case 'rteOnBPConditionProcessing': {
				const errInfo = isRecord(raw.errorInfo) ? raw.errorInfo : asArray(raw.errorInfo)[0];
				const errRec = isRecord(errInfo) ? errInfo : raw;
				commands.push({
					cmdID: 'rteOnBPConditionProcessing',
					...(isRecord(raw.targetID) ? { targetID: decodeTargetId(raw.targetID) } : {}),
					bpCondition: asText(errRec.bpCondition),
					descr:
						asText(isRecord(errRec.exception) ? errRec.exception.descr : errRec.descr) ||
						'Ошибка условия точки останова',
					...(isRecord(errRec.moduleID) ? { moduleID: decodeModuleId(errRec.moduleID) } : {}),
					lineNo: asInt(errRec.lineNo, 1),
				});
				break;
			}
			case 'measureResultProcessing': {
				let measureData: RdbgMeasureData | undefined;
				if (isRecord(raw.measure)) {
					measureData = decodeMeasureData(raw.measure);
				} else if (typeof raw.measureStr === 'string' && raw.measureStr.trim()) {
					const inner = parseRootXml(raw.measureStr);
					if (inner) {
						const payload = isRecord(inner.PerformanceInfoMain) ? inner.PerformanceInfoMain : inner;
						measureData = decodeMeasureData(payload);
					}
				}
				if (measureData) {
					commands.push({ cmdID: 'measureResultProcessing', measure: measureData });
				}
				break;
			}
			case 'callStackFormed': {
				const hitCounter = asOptionalInt(raw.hitCounter);
				commands.push({
					cmdID: 'callStackFormed',
					targetID: decodeTargetId(raw.targetID),
					callStack: asArray(raw.callStack).map((s) => decodeStackItem(s)),
					stopByBP: asBool(raw.stopByBP, true),
					suspendedByOther: asBool(raw.suspendedByOther, false),
					sendMessageOnly: asBool(raw.sendMessageOnly, false),
					sendHitCounterOnly: asBool(raw.sendHitCounterOnly, false),
					showStack: asBool(raw.showStack, true),
					hasMessage: asBool(raw.hasMessage, false),
					message: asText(raw.message),
					...(hitCounter !== undefined ? { hitCounter } : {}),
				});
				break;
			}
			case 'exprEvaluated': {
				const resNode = raw.evalExprResBaseData ?? raw.result;
				commands.push({
					cmdID: 'exprEvaluated',
					...(isRecord(raw.targetID) ? { targetID: decodeTargetId(raw.targetID) } : {}),
					result: decodeCalcResult(resNode),
				});
				break;
			}
			case 'valueModified': {
				const exprResId = asText(raw.expressionResultID) || undefined;
				const errStr = raw.errorStr !== undefined ? decodeBase64Utf8(raw.errorStr) : undefined;
				commands.push({
					cmdID: 'valueModified',
					...(isRecord(raw.targetID) ? { targetID: decodeTargetId(raw.targetID) } : {}),
					...(exprResId ? { expressionResultID: exprResId } : {}),
					processed: asBool(raw.processed, true),
					...(errStr ? { errorStr: errStr } : {}),
				});
				break;
			}
			case 'errorViewInfo': {
				const firstErr = asArray(raw.errorInfo)[0];
				const errRec = isRecord(firstErr) ? firstErr : raw;
				commands.push({
					cmdID: 'errorViewInfo',
					...(isRecord(raw.targetID) ? { targetID: decodeTargetId(raw.targetID) } : {}),
					descr:
						decodeBase64Utf8(errRec.descr) ||
						asText(isRecord(errRec.exception) ? errRec.exception.descr : ''),
					callStack: asArray(errRec.callStack).map((s) => decodeStackItem(s)),
				});
				break;
			}
			case 'ForegroundHelperSet':
				commands.push({ cmdID: 'foregroundHelperSet' });
				break;
			case 'ForegroundHelperRequest':
				commands.push({ cmdID: 'foregroundHelperRequest' });
				break;
			case 'ForegroundHelperProcess':
				commands.push({ cmdID: 'foregroundHelperProcess' });
				break;
			case 'showMetadataObject':
				commands.push({ cmdID: 'showMetadataObject', metadataObjectName: asText(raw.metadataObjectName) });
				break;
			default:
				break;
		}
	}
	return commands;
}

/** Extracts a human-readable message from a 1C `<exception>` XML error body. */
export function decodeErrorXml(xml: string, fallback: string): string {
	const root = parseRootXml(xml);
	if (!root) {
		return fallback;
	}
	const exc = isRecord(root.exception) ? root.exception : root;
	const descr = asText(exc.descr).trim();
	return descr || fallback;
}
