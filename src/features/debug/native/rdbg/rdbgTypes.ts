/**
 * Pure Node types and enums for the 1C:Enterprise RDBG HTTP debug protocol (8.3.8–8.3.27+).
 * Clean-Room specification extracted from the public RDBG HTTP wire schema.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module rdbgTypes
 */

export const NULL_UUID = '00000000-0000-0000-0000-000000000000';

/** Wire XML namespaces used by 1C RDBG HTTP protocol. */
export const RDBG_NS = {
	core: 'http://v8.1c.ru/8.1/data/core',
	vrs: 'http://v8.1c.ru/8.2/virtual-resource-system',
	bsl: 'http://v8.1c.ru/8.2/bsl',
	xsi: 'http://www.w3.org/2001/XMLSchema-instance',
	xs: 'http://www.w3.org/2001/XMLSchema',
	base: 'http://v8.1c.ru/8.3/debugger/debugBaseData',
	area: 'http://v8.1c.ru/8.3/debugger/debugArea',
	autoAttach: 'http://v8.1c.ru/8.3/debugger/debugAutoAttach',
	bp: 'http://v8.1c.ru/8.3/debugger/debugBreakpoints',
	calc: 'http://v8.1c.ru/8.3/debugger/debugCalculations',
	cmd: 'http://v8.1c.ru/8.3/debugger/debugDBGUICommands',
	rteFilter: 'http://v8.1c.ru/8.3/debugger/debugRTEFilter',
	rteInfo: 'http://v8.1c.ru/8.3/debugger/debugRTEInfo',
	rdbg: 'http://v8.1c.ru/8.3/debugger/debugRDBGRequestResponse',
	measure: 'http://v8.1c.ru/8.3/debugger/debugMeasure',
	fg: 'http://v8.1c.ru/8.3/debugger/debugForegroundData',
} as const;

/** All 19 wire values of `DebugTargetType` (exact casing required by 1C RDBG). */
export type RdbgTargetType =
	| 'Unknown'
	| 'Client'
	| 'ManagedClient'
	| 'WEBClient'
	| 'COMConnector'
	| 'Server'
	| 'ServerEmulation'
	| 'WEBService'
	| 'HTTPService'
	| 'OData'
	| 'WebSocket'
	| 'WebSocketFileMode'
	| 'JOB'
	| 'JobFileMode'
	| 'MobileClient'
	| 'MobileServer'
	| 'MobileJobFileMode'
	| 'MobileManagedClient'
	| 'MobileManagedServer';

const TARGET_TYPE_ALIASES: Readonly<Record<string, RdbgTargetType>> = {
	unknown: 'Unknown',
	client: 'Client',
	managedclient: 'ManagedClient',
	webclient: 'WEBClient',
	comconnector: 'COMConnector',
	server: 'Server',
	serveremulation: 'ServerEmulation',
	webservice: 'WEBService',
	httpservice: 'HTTPService',
	odata: 'OData',
	websocket: 'WebSocket',
	websocketfilemode: 'WebSocketFileMode',
	job: 'JOB',
	jobfilemode: 'JobFileMode',
	mobileclient: 'MobileClient',
	mobileserver: 'MobileServer',
	mobilejobfilemode: 'MobileJobFileMode',
	mobilemanagedclient: 'MobileManagedClient',
	mobilemanagedserver: 'MobileManagedServer',
};

const TARGET_TYPE_LABELS_RU: Readonly<Record<RdbgTargetType, string>> = {
	Unknown: 'Неизвестно',
	Client: 'Толстый клиент',
	ManagedClient: 'Тонкий клиент',
	WEBClient: 'Веб-клиент',
	COMConnector: 'COM-соединение',
	Server: 'Сервер',
	ServerEmulation: 'Сервер (файловый)',
	WEBService: 'Web-сервис',
	HTTPService: 'HTTP-сервис',
	OData: 'OData',
	WebSocket: 'WebSocket',
	WebSocketFileMode: 'WebSocket (файловый)',
	JOB: 'Фоновое задание',
	JobFileMode: 'Фоновое задание (файловый)',
	MobileClient: 'Мобильный клиент',
	MobileServer: 'Мобильный сервер',
	MobileJobFileMode: 'Мобильное фоновое задание',
	MobileManagedClient: 'Мобильный клиент (автономный)',
	MobileManagedServer: 'Мобильный сервер (автономный)',
};

const CLIENT_TARGET_TYPES = new Set<RdbgTargetType>([
	'Client',
	'ManagedClient',
	'WEBClient',
	'MobileClient',
	'MobileManagedClient',
]);

const SERVER_TARGET_TYPES = new Set<RdbgTargetType>([
	'Server',
	'ServerEmulation',
	'MobileServer',
	'MobileManagedServer',
]);

/** Converts a `launch.json` or wire target type name into canonical RDBG wire enum value. */
export function normalizeTargetType(raw: string | undefined): RdbgTargetType {
	if (!raw) {
		return 'Unknown';
	}
	return TARGET_TYPE_ALIASES[raw.trim().toLowerCase()] ?? 'Unknown';
}

/** Human-readable Russian title for a target type. */
export function targetTypeDisplayName(type: RdbgTargetType): string {
	return TARGET_TYPE_LABELS_RU[type] ?? type;
}

export function isClientTargetType(type: RdbgTargetType): boolean {
	return CLIENT_TARGET_TYPES.has(type);
}

export function isServerTargetType(type: RdbgTargetType): boolean {
	return SERVER_TARGET_TYPES.has(type);
}

export type RdbgTargetState =
	| 'Undefined'
	| 'NotRegistered'
	| 'Registered'
	| 'WaitDebugger'
	| 'Worked'
	| 'StopOnNextLine'
	| 'Evaluating'
	| 'Terminating'
	| 'Last';

export type RdbgModuleType =
	| 'ConfigModule'
	| 'SystemFormModule'
	| 'SystemModule'
	| 'ExtMDModule'
	| 'ExtensionModule';

export interface RdbgModuleId {
	readonly type: RdbgModuleType;
	readonly objectID: string;
	readonly propertyID: string;
	readonly extensionName?: string;
	readonly url?: string;
	readonly extId?: number;
	readonly version?: string;
}

/** Numeric capability matrix derived from `getRDbgAPIVer`. */
export interface RdbgApiCapabilities {
	readonly version: string;
	readonly major: number;
	readonly minor: number;
	readonly patch: number;
	readonly supportsPresOptions: boolean;
	readonly supportsExtensions: boolean;
	readonly supportsStructuredRteStack: boolean;
	readonly supportsMobileManagedServer: boolean;
	readonly supportsCollectionPaging: boolean;
	readonly supportsExtendedBreakpoints: boolean;
	readonly supportsWebSocketTargets: boolean;
}

function versionAtLeast(
	major: number,
	minor: number,
	patch: number,
	reqMajor: number,
	reqMinor: number,
	reqPatch: number
): boolean {
	if (major !== reqMajor) {
		return major > reqMajor;
	}
	if (minor !== reqMinor) {
		return minor > reqMinor;
	}
	return patch >= reqPatch;
}

/** Parses an RDBG API version string (e.g. `8.3.27` or `8.3.27.1500`) into protocol feature flags. */
export function parseRdbgApiCapabilities(versionRaw: string | undefined): RdbgApiCapabilities {
	const cleaned = (versionRaw ?? '').trim();
	const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(cleaned);
	const major = match ? Number(match[1]) : 8;
	const minor = match ? Number(match[2]) : 3;
	const patch = match && match[3] !== undefined ? Number(match[3]) : 27;
	const version = cleaned || `${major}.${minor}.${patch}`;
	return {
		version,
		major,
		minor,
		patch,
		supportsPresOptions: versionAtLeast(major, minor, patch, 8, 3, 10),
		supportsExtensions: versionAtLeast(major, minor, patch, 8, 3, 10),
		supportsStructuredRteStack: versionAtLeast(major, minor, patch, 8, 3, 15),
		supportsMobileManagedServer: versionAtLeast(major, minor, patch, 8, 3, 20),
		supportsCollectionPaging: versionAtLeast(major, minor, patch, 8, 3, 21),
		supportsExtendedBreakpoints: versionAtLeast(major, minor, patch, 8, 3, 24),
		supportsWebSocketTargets: versionAtLeast(major, minor, patch, 8, 3, 27),
	};
}

export interface RdbgDebugTargetId {
	readonly id: string;
	readonly seanceId: string;
	readonly seanceNo: number;
	readonly infoBaseAlias: string;
	readonly targetType: RdbgTargetType;
	readonly userName: string;
	readonly isServerInfoBase?: boolean;
	readonly infoBaseInstanceID?: string;
	readonly configVersion?: string;
}

export interface RdbgTargetStateInfo {
	readonly targetID: RdbgDebugTargetId;
	readonly state: RdbgTargetState;
}

export interface RdbgStackItem {
	readonly moduleID: RdbgModuleId;
	readonly lineNo: number;
	readonly presentation: string;
	readonly isFantom?: boolean;
}

export type RdbgHitCountVariant = 0 | 1 | 2 | 3;

export interface RdbgBreakpointInfo {
	readonly line: number;
	readonly isActive: boolean;
	readonly breakOnCondition?: boolean;
	readonly condition?: string;
	readonly breakOnParentMethod?: boolean;
	readonly parentMethod?: string;
	readonly breakOnHitCount?: boolean;
	readonly hitCountVariant?: RdbgHitCountVariant;
	readonly hitCount?: number;
	readonly showOutputMessage?: boolean;
	readonly putDescription?: string;
	readonly putExpressionResult?: string;
	readonly putStackTrace?: boolean;
	readonly putHitCount?: boolean;
	readonly continueExecution?: boolean;
	readonly currentHitCounter?: number;
	readonly temp?: boolean;
	readonly user?: string;
}

export interface RdbgModuleBpInfo {
	readonly id: RdbgModuleId;
	readonly bpInfo: RdbgBreakpointInfo[];
}

export interface RdbgRteFilterItem {
	readonly include: boolean;
	readonly str: string;
}

export interface RdbgRteFilter {
	readonly stopOnErrors: boolean;
	readonly analyzeErrorStr: boolean;
	readonly items: RdbgRteFilterItem[];
}

export interface RdbgDebugAreaInfo {
	readonly name: string;
	readonly useMaskOfDSArea?: boolean;
	readonly dsPairs?: ReadonlyArray<{ readonly name: string; readonly value: string; readonly use: boolean }>;
	readonly useMaskOfTargetTypes?: boolean;
	readonly targetTypes?: readonly RdbgTargetType[];
	readonly useMaskOfUsers?: boolean;
	readonly users?: ReadonlyArray<{ readonly name: string; readonly use: boolean }>;
}

export interface RdbgAutoAttachSettings {
	readonly targetTypes: readonly RdbgTargetType[];
	readonly areaNames: readonly string[];
}

export interface RdbgInitialDebugSettings {
	readonly breakOnNextLine?: boolean;
	readonly measureMode?: string;
	readonly bpWorkspace?: readonly RdbgModuleBpInfo[];
	readonly rteProcessing?: RdbgRteFilter;
	readonly inaccessibleModuleIDs?: readonly RdbgModuleId[];
	readonly debugAreaInfo?: readonly RdbgDebugAreaInfo[];
	readonly autoAttachSettings?: RdbgAutoAttachSettings;
}

export type RdbgStepAction = 'Step' | 'StepIn' | 'StepOut' | 'Continue';

export type RdbgViewInterface = 'none' | 'context' | 'collection' | 'enum';

export type RdbgCalcPathItem =
	| { readonly itemType: 'expression'; readonly expression: string }
	| { readonly itemType: 'property'; readonly property: string }
	| { readonly itemType: 'index'; readonly index: number };

export interface RdbgCalcSourceData {
	readonly expressionID: string;
	readonly expressionResultID: string;
	readonly stackLevel: number;
	readonly path: readonly RdbgCalcPathItem[];
	readonly interfaces: readonly RdbgViewInterface[];
	readonly maxTextSize?: number;
	readonly stopOnFirstEOL?: boolean;
	readonly startIndex?: number;
	readonly pageSize?: number;
}

export interface RdbgBaseValueInfo {
	readonly name: string;
	readonly typeName: string;
	readonly typeCode?: number;
	readonly presentation: string;
	readonly valueString?: string;
	readonly isExpandable: boolean;
	readonly isContext: boolean;
	readonly isIndexedCollection: boolean;
	readonly isEnum: boolean;
	readonly isWritable?: boolean;
	readonly collectionSize?: number;
	readonly errorStr?: string;
}

export interface RdbgContextPropInfo {
	readonly name: string;
	readonly valueInfo: RdbgBaseValueInfo;
	readonly isWritable?: boolean;
	readonly errorStr?: string;
}

export interface RdbgCollectionItemInfo {
	readonly index: number;
	readonly valueInfo: RdbgBaseValueInfo;
	readonly contextProperties?: readonly RdbgContextPropInfo[];
}

export interface RdbgCalcResult {
	readonly expressionResultID: string;
	readonly errorOccurred: boolean;
	readonly exceptionStr?: string;
	readonly resultValueInfo?: RdbgBaseValueInfo;
	readonly contextProperties: readonly RdbgContextPropInfo[];
	readonly collectionItems: readonly RdbgCollectionItemInfo[];
	readonly enumItems: readonly RdbgCollectionItemInfo[];
}

export interface RdbgModifyValueResult {
	readonly processed: boolean;
	readonly newValueState?: RdbgBaseValueInfo;
	readonly errorDescr?: string;
}

export interface RdbgMeasureLineWire {
	readonly lineNo: number;
	readonly frequency: number;
	readonly durability: number;
	readonly pureDurability: number;
	readonly serverCallSignal: boolean;
}

export interface RdbgMeasureModuleWire {
	readonly moduleID: RdbgModuleId;
	readonly lines: readonly RdbgMeasureLineWire[];
}

export interface RdbgMeasureData {
	readonly targetID?: RdbgDebugTargetId;
	readonly sessionID?: string;
	readonly totalDurability: number;
	readonly totalIndepServerWorkTime: number;
	readonly performanceFrequency: number;
	readonly modules: readonly RdbgMeasureModuleWire[];
}

export type RdbgAttachDebugUIResult =
	| 'unknown'
	| 'registered'
	| 'credentialsRequired'
	| 'ibInDebug'
	| 'notRegistered'
	| 'fullCredentialsRequired';

export interface RdbgExceptionInfo {
	readonly descr: string;
	readonly code?: number;
	readonly lineNo?: number;
	readonly moduleID?: RdbgModuleId;
	readonly additionalInfo?: string;
}

/** Discriminated union of all 14 `DBGUIExtCmds` events delivered via `pingDebugUIParams`. */
export type RdbgPingCommand =
	| { readonly cmdID: 'targetStarted'; readonly targetID: RdbgDebugTargetId }
	| { readonly cmdID: 'targetQuit'; readonly targetID: RdbgDebugTargetId }
	| { readonly cmdID: 'correctedBP'; readonly bpWorkspace: readonly RdbgModuleBpInfo[] }
	| {
		readonly cmdID: 'rteProcessing';
		readonly targetID: RdbgDebugTargetId;
		readonly exception: RdbgExceptionInfo;
		readonly callStack: readonly RdbgStackItem[];
	}
	| {
		readonly cmdID: 'rteOnBPConditionProcessing';
		readonly targetID?: RdbgDebugTargetId;
		readonly bpCondition: string;
		readonly descr: string;
		readonly moduleID?: RdbgModuleId;
		readonly lineNo: number;
	}
	| { readonly cmdID: 'measureResultProcessing'; readonly measure: RdbgMeasureData }
	| {
		readonly cmdID: 'callStackFormed';
		readonly targetID: RdbgDebugTargetId;
		readonly callStack: readonly RdbgStackItem[];
		readonly stopByBP: boolean;
		readonly suspendedByOther: boolean;
		readonly sendMessageOnly: boolean;
		readonly sendHitCounterOnly: boolean;
		readonly showStack: boolean;
		readonly hasMessage: boolean;
		readonly message: string;
		readonly hitCounter?: number;
	}
	| {
		readonly cmdID: 'exprEvaluated';
		readonly targetID?: RdbgDebugTargetId;
		readonly result: RdbgCalcResult;
	}
	| {
		readonly cmdID: 'valueModified';
		readonly targetID?: RdbgDebugTargetId;
		readonly expressionResultID?: string;
		readonly processed: boolean;
		readonly errorStr?: string;
	}
	| {
		readonly cmdID: 'errorViewInfo';
		readonly targetID?: RdbgDebugTargetId;
		readonly descr: string;
		readonly callStack: readonly RdbgStackItem[];
	}
	| { readonly cmdID: 'foregroundHelperSet' }
	| { readonly cmdID: 'foregroundHelperRequest' }
	| { readonly cmdID: 'foregroundHelperProcess' }
	| { readonly cmdID: 'showMetadataObject'; readonly metadataObjectName: string };

/** Typed error for non-2xx RDBG HTTP responses and XML `<exception>` payloads. */
export class RdbgProtocolError extends Error {
	constructor(
		public readonly statusCode: number,
		message: string,
		public readonly rawBody?: string
	) {
		super(message);
		this.name = 'RdbgProtocolError';
	}
}
