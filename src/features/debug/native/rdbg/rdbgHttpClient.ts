/**
 * High-performance HTTP/HTTPS Keep-Alive client for the 1C:Enterprise RDBG protocol.
 * Single shared connection pool per debug session, per-command timeouts, AbortSignal support.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module rdbgHttpClient
 */

import * as http from 'node:http';
import * as https from 'node:https';
import {
	RdbgProtocolError,
	parseRdbgApiCapabilities,
	type RdbgApiCapabilities,
	type RdbgAttachDebugUIResult,
	type RdbgAutoAttachSettings,
	type RdbgCalcResult,
	type RdbgCalcSourceData,
	type RdbgDebugAreaInfo,
	type RdbgDebugTargetId,
	type RdbgInitialDebugSettings,
	type RdbgModifyValueResult,
	type RdbgModuleBpInfo,
	type RdbgPingCommand,
	type RdbgRteFilter,
	type RdbgStackItem,
	type RdbgStepAction,
	type RdbgTargetState,
	type RdbgTargetStateInfo,
} from './rdbgTypes';
import {
	decodeApiVersionResponse,
	decodeAttachDebugUIResponse,
	decodeAttachDetachTargetsResponse,
	decodeDetachDebugUIResponse,
	decodeErrorXml,
	decodeEvalExprBatchResponse,
	decodeEvalLocalVariablesResponse,
	decodeGetCallStackResponse,
	decodeGetDbgTargetStateResponse,
	decodeGetDbgTargetsResponse,
	decodeModifyValueResponse,
	decodePingResponse,
	decodeStepResponse,
	encodeAttachDebugUIRequest,
	encodeAttachDetachTargetsRequest,
	encodeClearBreakOnNextStatementRequest,
	encodeDetachDebugUIRequest,
	encodeEvalExprBatchRequest,
	encodeEvalLocalVariablesRequest,
	encodeGetCallStackRequest,
	encodeGetDbgTargetStateRequest,
	encodeGetDbgTargetsRequest,
	encodeInitSettingsRequest,
	encodeModifyValueRequest,
	encodeSetAutoAttachSettingsRequest,
	encodeSetBreakOnNextStatementRequest,
	encodeSetBreakOnRteRequest,
	encodeSetBreakpointsRequest,
	encodeSetListOfDebugAreaRequest,
	encodeSetMeasureModeRequest,
	encodeStepRequest,
	encodeTerminateRequest,
} from './rdbgXmlCodec';

export interface RdbgHttpClientOptions {
	readonly baseUrl: string;
	readonly infoBaseAlias: string;
	readonly idOfDebuggerUI: string;
	readonly onTrace?: (message: string) => void;
	readonly rejectUnauthorized?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 3_000;
// 1C RDBG server may hold `pingDebugUIParams` open while waiting for events (long-poll).
const PING_TIMEOUT_MS = 30_000;
const MODIFY_TIMEOUT_MS = 15_000;

export class RdbgHttpClient {
	private readonly url: URL;
	private readonly isHttps: boolean;
	private readonly agent: http.Agent | https.Agent;
	private readonly sessionAbort = new AbortController();
	private capabilities: RdbgApiCapabilities = parseRdbgApiCapabilities('8.3.27');
	private disposed = false;

	constructor(private readonly options: RdbgHttpClientOptions) {
		this.url = new URL(options.baseUrl.replace(/\/+$/, ''));
		this.isHttps = this.url.protocol === 'https:';
		this.agent = this.isHttps
			? new https.Agent({
				keepAlive: true,
				keepAliveMsecs: 60_000,
				maxSockets: 8,
				maxFreeSockets: 4,
				rejectUnauthorized: options.rejectUnauthorized ?? false,
			})
			: new http.Agent({
				keepAlive: true,
				keepAliveMsecs: 60_000,
				maxSockets: 8,
				maxFreeSockets: 4,
			});
	}

	get apiCapabilities(): RdbgApiCapabilities {
		return this.capabilities;
	}

	setApiVersion(version: string): RdbgApiCapabilities {
		this.capabilities = parseRdbgApiCapabilities(version);
		return this.capabilities;
	}

	get idOfDebuggerUI(): string {
		return this.options.idOfDebuggerUI;
	}

	get infoBaseAlias(): string {
		return this.options.infoBaseAlias;
	}

	/** Checks RDBG endpoint availability (`/e1crdbg/rdbgTest?cmd=test`). */
	async test(): Promise<void> {
		await this.postXml('/e1crdbg/rdbgTest?cmd=test', undefined, TEST_TIMEOUT_MS);
	}

	/** Queries RDBG server API version and caches protocol capability flags. */
	async getApiVersion(): Promise<RdbgApiCapabilities> {
		try {
			const body = await this.postXml('/e1crdbg/rdbg?cmd=getRDbgAPIVer', undefined, TEST_TIMEOUT_MS);
			const version = body ? decodeApiVersionResponse(body) : undefined;
			if (version) {
				this.capabilities = parseRdbgApiCapabilities(version);
			}
		} catch (error) {
			// Older builds or proxies may not expose getRDbgAPIVer; keep default 8.3.27 flags.
			this.trace(`getRDbgAPIVer fallback (${this.capabilities.version}): ${String(error)}`);
		}
		return this.capabilities;
	}

	async attachDebugUI(userName?: string, credentials?: string): Promise<RdbgAttachDebugUIResult> {
		const xml = encodeAttachDebugUIRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			userName,
			credentials
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=attachDebugUI', xml, DEFAULT_TIMEOUT_MS);
		return body ? decodeAttachDebugUIResponse(body) : 'unknown';
	}

	async detachDebugUI(): Promise<boolean> {
		const xml = encodeDetachDebugUIRequest(this.options.infoBaseAlias, this.options.idOfDebuggerUI);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=detachDebugUI', xml, TEST_TIMEOUT_MS);
		return body ? decodeDetachDebugUIResponse(body) : true;
	}

	async initSettings(settings: RdbgInitialDebugSettings): Promise<void> {
		const xml = encodeInitSettingsRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			settings,
			this.capabilities
		);
		await this.postXml('/e1crdbg/rdbg?cmd=initSettings', xml, DEFAULT_TIMEOUT_MS);
	}

	async ping(): Promise<RdbgPingCommand[]> {
		const dbgui = encodeURIComponent(this.options.idOfDebuggerUI);
		const body = await this.postXml(`/e1crdbg/rdbg?cmd=pingDebugUIParams&dbgui=${dbgui}`, undefined, PING_TIMEOUT_MS);
		return body ? decodePingResponse(body) : [];
	}

	async getDbgTargets(debugAreaName?: string): Promise<RdbgDebugTargetId[]> {
		const xml = encodeGetDbgTargetsRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			debugAreaName
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=getDbgTargets', xml, DEFAULT_TIMEOUT_MS);
		return body ? decodeGetDbgTargetsResponse(body) : [];
	}

	async attachDetachDbgTargets(attach: boolean, targetIds: readonly string[]): Promise<RdbgTargetStateInfo[]> {
		if (targetIds.length === 0) {
			return [];
		}
		const xml = encodeAttachDetachTargetsRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			attach,
			targetIds
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=attachDetachDbgTargets', xml, DEFAULT_TIMEOUT_MS);
		return body ? decodeAttachDetachTargetsResponse(body) : [];
	}

	async getDbgTargetState(targetId: string): Promise<RdbgTargetState> {
		const xml = encodeGetDbgTargetStateRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=getDbgTargetState', xml, DEFAULT_TIMEOUT_MS);
		return body ? decodeGetDbgTargetStateResponse(body) : 'Undefined';
	}

	async setAutoAttachSettings(settings: RdbgAutoAttachSettings): Promise<void> {
		const xml = encodeSetAutoAttachSettingsRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			settings
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setAutoAttachSettings', xml, DEFAULT_TIMEOUT_MS);
	}

	async setListOfDebugArea(areas: readonly RdbgDebugAreaInfo[]): Promise<void> {
		const xml = encodeSetListOfDebugAreaRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			areas
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setListOfDebugArea', xml, DEFAULT_TIMEOUT_MS);
	}

	async setBreakpoints(modules: readonly RdbgModuleBpInfo[]): Promise<void> {
		const xml = encodeSetBreakpointsRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			modules,
			this.capabilities
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setBreakpoints', xml, DEFAULT_TIMEOUT_MS);
	}

	async setBreakOnRTE(filter: RdbgRteFilter): Promise<void> {
		const xml = encodeSetBreakOnRteRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			filter
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setBreakOnRTE', xml, DEFAULT_TIMEOUT_MS);
	}

	async setBreakOnNextStatement(): Promise<void> {
		const xml = encodeSetBreakOnNextStatementRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setBreakOnNextStatement', xml, DEFAULT_TIMEOUT_MS);
	}

	async clearBreakOnNextStatement(): Promise<void> {
		const xml = encodeClearBreakOnNextStatementRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI
		);
		await this.postXml('/e1crdbg/rdbg?cmd=clearBreakOnNextStatement', xml, DEFAULT_TIMEOUT_MS);
	}

	async step(targetId: string, action: RdbgStepAction, simple = true): Promise<RdbgTargetStateInfo[]> {
		const xml = encodeStepRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId,
			action,
			simple
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=step', xml, DEFAULT_TIMEOUT_MS);
		return body ? decodeStepResponse(body) : [];
	}

	async getCallStack(targetId: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<RdbgStackItem[]> {
		const xml = encodeGetCallStackRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=getCallStack', xml, timeoutMs);
		return body ? decodeGetCallStackResponse(body) : [];
	}

	async evalLocalVariables(
		targetId: string,
		expr: RdbgCalcSourceData,
		calcWaitingTimeMs: number
	): Promise<RdbgCalcResult | undefined> {
		const xml = encodeEvalLocalVariablesRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId,
			expr,
			calcWaitingTimeMs,
			this.capabilities
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=evalLocalVariables', xml, calcWaitingTimeMs + 5_000);
		return body ? decodeEvalLocalVariablesResponse(body) : undefined;
	}

	async evalExprBatch(
		targetId: string,
		expressions: readonly RdbgCalcSourceData[],
		calcWaitingTimeMs: number
	): Promise<RdbgCalcResult[]> {
		if (expressions.length === 0) {
			return [];
		}
		const xml = encodeEvalExprBatchRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId,
			expressions,
			calcWaitingTimeMs,
			this.capabilities
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=evalExpr', xml, calcWaitingTimeMs + 5_000);
		return body ? decodeEvalExprBatchResponse(body) : [];
	}

	async modifyValue(
		targetId: string,
		modifyDataPath: RdbgCalcSourceData,
		valueExpression: string,
		timeoutMs = 10_000
	): Promise<RdbgModifyValueResult> {
		const xml = encodeModifyValueRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			targetId,
			modifyDataPath,
			valueExpression,
			timeoutMs,
			this.capabilities
		);
		const body = await this.postXml('/e1crdbg/rdbg?cmd=modifyValue', xml, Math.max(MODIFY_TIMEOUT_MS, timeoutMs + 5_000));
		return body ? decodeModifyValueResponse(body) : { processed: true };
	}

	async setMeasureMode(measureModeSeanceId: string | undefined): Promise<void> {
		const xml = encodeSetMeasureModeRequest(
			this.options.infoBaseAlias,
			this.options.idOfDebuggerUI,
			measureModeSeanceId
		);
		await this.postXml('/e1crdbg/rdbg?cmd=setMeasureMode', xml, DEFAULT_TIMEOUT_MS);
	}

	async terminateDbgTarget(targets: readonly RdbgDebugTargetId[]): Promise<void> {
		if (targets.length === 0) {
			return;
		}
		const xml = encodeTerminateRequest(this.options.infoBaseAlias, this.options.idOfDebuggerUI, targets);
		await this.postXml('/e1crdbg/rdbg?cmd=terminateDbgTarget', xml, TEST_TIMEOUT_MS);
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.sessionAbort.abort();
		this.agent.destroy();
	}

	private trace(message: string): void {
		this.options.onTrace?.(message);
	}

	private postXml(pathAndQuery: string, bodyXml: string | undefined, timeoutMs: number): Promise<string | undefined> {
		if (this.disposed) {
			return Promise.reject(new RdbgProtocolError(0, 'RDBG client is disposed'));
		}
		const payload = bodyXml !== undefined ? Buffer.from(bodyXml, 'utf8') : undefined;
		const headers: Record<string, string | number> = {
			'User-Agent': '1CV8',
			'1C-ApplicationName': '1C:Enterprise DT',
			Accept: 'application/xml',
			Connection: 'keep-alive',
		};
		if (payload) {
			headers['Content-Type'] = 'application/xml';
			headers['Content-Length'] = payload.byteLength;
		} else {
			headers['Content-Length'] = 0;
		}

		const requestUrl = new URL(pathAndQuery, this.url);
		const transport = this.isHttps ? https : http;
		const startedAt = this.options.onTrace ? performance.now() : 0;

		return new Promise<string | undefined>((resolve, reject) => {
			let settled = false;
			const finish = (fn: () => void): void => {
				if (settled) {
					return;
				}
				settled = true;
				clearTimeout(timer);
				this.sessionAbort.signal.removeEventListener('abort', onAbort);
				fn();
			};

			const req = transport.request(
				{
					protocol: requestUrl.protocol,
					hostname: requestUrl.hostname,
					port: requestUrl.port || (this.isHttps ? 443 : 80),
					path: `${requestUrl.pathname}${requestUrl.search}`,
					method: 'POST',
					headers,
					agent: this.agent,
				},
				(res) => {
					const statusCode = res.statusCode ?? 0;
					const chunks: Buffer[] = [];
					res.on('data', (chunk: Buffer) => chunks.push(chunk));
					res.on('error', (err) => finish(() => reject(new RdbgProtocolError(statusCode, err.message))));
					res.on('end', () => {
						const raw = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : '';
						if (this.options.onTrace && !pathAndQuery.includes('pingDebugUIParams')) {
							const elapsed = (performance.now() - startedAt).toFixed(1);
							this.trace(`RDBG ${pathAndQuery} -> HTTP ${statusCode} (${raw.length} B, ${elapsed} ms)`);
						}
						if (statusCode === 204 || (statusCode >= 200 && statusCode < 300 && !raw.trim())) {
							finish(() => resolve(undefined));
							return;
						}
						if (statusCode >= 200 && statusCode < 300) {
							finish(() => resolve(raw));
							return;
						}
						const msg = decodeErrorXml(raw, `HTTP ${statusCode} from ${pathAndQuery}`);
						finish(() => reject(new RdbgProtocolError(statusCode, msg, raw)));
					});
				}
			);

			const onAbort = (): void => {
				req.destroy();
				finish(() => reject(new RdbgProtocolError(0, 'RDBG request aborted')));
			};

			const timer = setTimeout(() => {
				req.destroy();
				finish(() => reject(new RdbgProtocolError(0, `RDBG request timeout (${timeoutMs} ms): ${pathAndQuery}`)));
			}, timeoutMs);

			this.sessionAbort.signal.addEventListener('abort', onAbort, { once: true });
			req.on('error', (err) => finish(() => reject(new RdbgProtocolError(0, err.message))));
			if (payload) {
				req.write(payload);
			}
			req.end();
		});
	}
}
