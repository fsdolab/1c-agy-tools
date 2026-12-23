/**
 * Studio-панель «OData Studio Console» (`1C-AGY Studio UI`).
 *
 * Возможности:
 * - Выбор целевой ИБ: активный `ibsrv`, `.agt/infobase-links.json`, `.env` (`DEV_IB_*`, `DATA_IB_*`) или произвольный HTTP(S) URL;
 * - Жёсткая изоляция и блокировка `DEMOAI27-STR` / `SYNC_IB_*` (`assertSafeODataTarget`) до любых `fetch()` / `1cv8`;
 * - Пароли читаются только на стороне хоста из `SecretStorage` / `.env` / `showInputBox({ password: true })`,
 *   маскируются в логах (`maskSecrets`) и никогда не передаются в Webview;
 * - Загрузка `$metadata` с `AbortController` («Отмена»), кэшем по `serviceRoot` и кнопкой «Обновить $metadata»;
 * - Конструктор запросов (`GET`/`POST`/`PUT`/`PATCH`/`DELETE`, `$select`, `$filter`, `$orderby`, `$top`, `$skip`, `$expand`, `$inlinecount`),
 *   история последних 25 запросов в `workspaceState` без учётных данных, просмотр Таблица/JSON, копирование JSON/CSV, экспорт в файл;
 * - Вкладка управления составом `standard.odata` (`odataComposition.ts`).
 *
 * @module odataStudioPanel
 */

import { randomBytes } from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
	type AgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import { logger } from '../../shared/logger';
import { resolveODataEndpoint } from '../../shared/odataEndpoint';
import { resolvePlatformBinaryInRoots } from '../../shared/platformBinary';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { currentRoot } from '../../shared/workspaceProjects';
import { projectMemento } from '../../shared/projectState';
import { ensureWorkspaceTrusted } from '../../shared/workspaceTrust';
import { resolveDirectPlatformBinary } from '../../shared/yaxunitDirectCore';
import {
	deleteInfobasePassword,
	getInfobasePassword,
	readInfobaseLinks,
	readProjectDotEnvSync,
	resolveInfobasePassword,
	storeInfobasePassword,
} from '../ibases/infobaseLinksStore';
import { runNativeProcess } from '../ibases/infobaseNativeOps';
import { loadProjectMetadataTree } from '../metadata/metadataTreeService';
import { maskSecrets, parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { callOData, type FetchLike, type ODataCredentials } from './odataClient';
import {
	buildCompositionRequest,
	compositionObjects,
	parseCompositionResponse,
	PROCESSOR_NAME,
	processorSourceFiles,
	processorSourceHash,
	REQUEST_FILE,
	RESPONSE_FILE,
} from './odataComposition';
import {
	assertSafeODataTarget,
	formatODataRowsAsCsv,
	ODATA_CATEGORY_LABELS,
	ODATA_CATEGORY_ORDER,
	parseODataMetadataXml,
	sanitizeODataHistoryEntry,
	toWebviewCredentialsState,
	type ODataEntitySet,
	type ODataHistoryEntry,
	type ParsedODataMetadata,
} from './odataMetadataParser';
import {
	parseODataMethod,
	serviceRootFromUrl,
	type ODataQueryOptions,
} from './odataRequest';

const log = logger.scope('odata-studio');

export const ODATA_STUDIO_VIEW_TYPE = '1c-agy-tools.odataStudio';

const HISTORY_STATE_KEY = '1c-agy-tools.odata.studioHistory.v1';
const TARGET_URLS_STATE_KEY = '1c-agy-tools.odata.studioTargetUrls.v1';
const SELECTED_TARGET_STATE_KEY = '1c-agy-tools.odata.studioSelectedTarget.v1';
const MAX_HISTORY_ITEMS = 25;
const METADATA_TIMEOUT_MS = 120_000;

export interface ODataTargetDescriptor {
	readonly id: string;
	readonly label: string;
	readonly source: 'ibsrv' | 'link' | 'env' | 'custom';
	readonly serviceRoot: string;
	readonly connect?: string;
	readonly user: string;
	readonly hasPassword: boolean;
	readonly linkId?: string;
	readonly infobaseId?: string;
}

interface InternalTargetEntry extends ODataTargetDescriptor {
	readonly envPassword?: string;
}

interface WebviewIncomingMessage {
	readonly type?: string;
	readonly targetId?: string;
	readonly serviceRoot?: string;
	readonly user?: string;
	readonly refresh?: boolean;
	readonly entitySetName?: string;
	readonly method?: string;
	readonly resource?: string;
	readonly filter?: string;
	readonly select?: string;
	readonly expand?: string;
	readonly orderby?: string;
	readonly top?: string | number;
	readonly skip?: string | number;
	readonly inlinecount?: boolean;
	readonly body?: string;
	readonly format?: 'json' | 'csv';
	readonly data?: unknown;
	readonly include?: string[];
	readonly exclude?: string[];
}

function combineAbortSignals(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
	if (!a) {
		return b;
	}
	if (typeof AbortSignal.any === 'function') {
		return AbortSignal.any([a, b]);
	}
	const combined = new AbortController();
	const onAbort = (): void => combined.abort();
	if (a.aborted || b.aborted) {
		combined.abort();
	} else {
		a.addEventListener('abort', onAbort, { once: true });
		b.addEventListener('abort', onAbort, { once: true });
	}
	return combined.signal;
}

function deriveODataUrlFromConnect(connect: string): string {
	const srvrMatch = /(?:^|;)\s*Srvr\s*=\s*"?([^";]+)"?/i.exec(connect);
	const refMatch = /(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (srvrMatch?.[1]?.trim() && refMatch?.[1]?.trim()) {
		const rawHost = srvrMatch[1].trim();
		const host = rawHost.includes(':') ? rawHost : rawHost;
		const ref = encodeURIComponent(refMatch[1].trim());
		return `http://${host}/${ref}/odata/standard.odata/`;
	}
	const slashMatch = /^\/S\s*"?([^"\\]+)\\([^"]+)"?$/i.exec(connect.trim());
	if (slashMatch?.[1]?.trim() && slashMatch?.[2]?.trim()) {
		return `http://${slashMatch[1].trim()}/${encodeURIComponent(slashMatch[2].trim())}/odata/standard.odata/`;
	}
	return '';
}

function safeServiceRoot(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		return '';
	}
	try {
		return serviceRootFromUrl(trimmed);
	} catch {
		return '';
	}
}

function optionalPositiveInt(value: unknown): number | undefined {
	if (value === undefined || value === null || value === '') {
		return undefined;
	}
	const num = typeof value === 'string' ? Number(value.trim()) : Number(value);
	return Number.isInteger(num) && num >= 0 ? num : undefined;
}

function toEntitySummary(entity: ODataEntitySet): {
	name: string;
	entityTypeName: string;
	category: ODataEntitySet['category'];
	keys: readonly string[];
	propCount: number;
	navCount: number;
} {
	return {
		name: entity.name,
		entityTypeName: entity.entityTypeName,
		category: entity.category,
		keys: entity.keys,
		propCount: entity.properties.length,
		navCount: entity.navigationProperties.length,
	};
}

class ODataStudioPanelController {
	private panel: vscode.WebviewPanel | undefined;
	private disposables: vscode.Disposable[] = [];
	private uiTheme: AgyUiThemeConfig;
	private readonly metadataCache = new Map<string, ParsedODataMetadata>();
	private activeMetadataAbort: AbortController | undefined;
	private activeQueryAbort: AbortController | undefined;
	private targets: InternalTargetEntry[] = [];

	constructor(private readonly context: vscode.ExtensionContext) {
		this.uiTheme = readAgyUiThemeConfig();
	}

	async open(): Promise<void> {
		if (this.panel) {
			this.panel.reveal(vscode.ViewColumn.Active);
			await this.pushBootstrapState();
			return;
		}

		const webviewRoot = vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview');
		const panel = vscode.window.createWebviewPanel(
			ODATA_STUDIO_VIEW_TYPE,
			'1С: OData Studio Console',
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [webviewRoot],
			}
		);
		this.panel = panel;
		this.uiTheme = readAgyUiThemeConfig();

		const themeSub = onDidChangeAnyTheme((nextTheme) => {
			this.uiTheme = nextTheme;
			this.postTheme();
		});

		const visibilitySub = panel.onDidChangeViewState((event) => {
			if (event.webviewPanel.visible) {
				this.uiTheme = readAgyUiThemeConfig();
				this.postTheme();
			}
		});

		const msgSub = panel.webview.onDidReceiveMessage((rawMsg: unknown) => {
			void this.handleMessage((rawMsg ?? {}) as WebviewIncomingMessage);
		});

		const disposeSub = panel.onDidDispose(() => {
			this.activeMetadataAbort?.abort();
			this.activeMetadataAbort = undefined;
			this.activeQueryAbort?.abort();
			this.activeQueryAbort = undefined;
			for (const d of this.disposables) {
				d.dispose();
			}
			this.disposables = [];
			this.panel = undefined;
		});

		this.disposables.push(themeSub, visibilitySub, msgSub, disposeSub);
		panel.webview.html = await this.renderHtml(panel.webview);
	}

	private postTheme(): void {
		this.postMessage({
			type: 'agyThemeChanged',
			uiTheme: this.uiTheme,
		});
	}

	private postMessage(msg: Record<string, unknown>): void {
		if (this.panel) {
			void this.panel.webview.postMessage(msg);
		}
	}

	private async renderHtml(webview: vscode.Webview): Promise<string> {
		const nonce = randomBytes(16).toString('hex');
		const template = await loadWebviewTemplate(this.context.extensionUri, 'odata-studio.html');
		const cssUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'odata-studio.css')
		).toString();
		const jsUri = webview.asWebviewUri(
			vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'webview', 'odata-studio.js')
		).toString();

		return fillWebviewTemplate(template, {
			CSP_SOURCE: webview.cspSource,
			NONCE: nonce,
			AGY_UI_CSS_URI: agyUiCssUri(webview, this.context.extensionUri),
			CSS_URI: cssUri,
			JS_URI: jsUri,
			AGY_UI_STYLE: this.uiTheme.visualStyle,
			AGY_UI_ACCENT: this.uiTheme.accentTheme,
			AGY_UI_COLOR_KIND: this.uiTheme.colorThemeKind ?? '',
		});
	}

	private stateMemento(): vscode.Memento {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		return projectMemento(root, this.context.workspaceState);
	}

	private getSavedTargetUrls(): Record<string, string> {
		return this.stateMemento().get<Record<string, string>>(TARGET_URLS_STATE_KEY) ?? {};
	}

	private async saveTargetUrl(targetId: string, serviceRoot: string): Promise<void> {
		const current = { ...this.getSavedTargetUrls() };
		current[targetId] = serviceRoot;
		await this.stateMemento().update(TARGET_URLS_STATE_KEY, current);
	}

	private getHistory(): ODataHistoryEntry[] {
		const raw = this.stateMemento().get<unknown>(HISTORY_STATE_KEY);
		if (!Array.isArray(raw)) {
			return [];
		}
		return raw
			.filter((item): item is ODataHistoryEntry => Boolean(item && typeof item === 'object'))
			.map((item) => sanitizeODataHistoryEntry(item))
			.slice(0, MAX_HISTORY_ITEMS);
	}

	private async pushHistory(entry: ODataHistoryEntry): Promise<ODataHistoryEntry[]> {
		const sanitized = sanitizeODataHistoryEntry(entry);
		const prev = this.getHistory();
		const next = [sanitized, ...prev.filter((item) => item.id !== sanitized.id)].slice(0, MAX_HISTORY_ITEMS);
		await this.stateMemento().update(HISTORY_STATE_KEY, next);
		return next;
	}

	private async discoverTargets(): Promise<InternalTargetEntry[]> {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const savedUrls = this.getSavedTargetUrls();
		const list: InternalTargetEntry[] = [];
		const dotEnv = root ? readProjectDotEnvSync(root) : new Map<string, string>();
		const envUser =
			dotEnv.get('DEV_IB_USER')?.trim() ||
			dotEnv.get('DATA_IB_USER')?.trim() ||
			dotEnv.get('IB_USER')?.trim() ||
			'';
		const envPassword =
			dotEnv.get('DEV_IB_PASSWORD') ??
			dotEnv.get('DATA_IB_PASSWORD') ??
			dotEnv.get('IB_PASSWORD') ??
			undefined;

		// 1. Активный автономный сервер (ibsrv)
		const ibsrvEndpoint = resolveODataEndpoint(root);
		if ('serviceRoot' in ibsrvEndpoint) {
			try {
				assertSafeODataTarget(ibsrvEndpoint.serviceRoot, root);
				const defaultLink = root ? await ProjectRuntimeContext.getInstance().getDefaultInfobaseLink(root).catch(() => undefined) : undefined;
				let pwd = defaultLink ? await resolveInfobasePassword(this.context.secrets, defaultLink) : undefined;
				let user = defaultLink?.ibUser?.trim() || envUser;
				if (!pwd) {
					pwd = (await getInfobasePassword(this.context.secrets, 'odata:ibsrv')) ?? envPassword;
				}
				const credsState = toWebviewCredentialsState(user, pwd);
				list.push({
					id: 'ibsrv',
					label: 'Автономный сервер (ibsrv)',
					source: 'ibsrv',
					serviceRoot: ibsrvEndpoint.serviceRoot,
					...(defaultLink?.connect ? { connect: defaultLink.connect } : {}),
					user: credsState.user,
					hasPassword: credsState.hasPassword,
					...(defaultLink?.id ? { linkId: defaultLink.id } : {}),
					...(defaultLink?.infobaseId ? { infobaseId: defaultLink.infobaseId } : {}),
					envPassword: pwd,
				});
			} catch (error) {
				log.warn(`Пропуск ibsrv OData из-за политики безопасности: ${(error as Error).message}`);
			}
		}

		// 2. Привязки .agt/infobase-links.json
		if (root) {
			const linksFile = await readInfobaseLinks(root).catch(() => ({ version: 1 as const, links: [] }));
			for (const link of linksFile.links) {
				try {
					assertSafeODataTarget(link.connect, root);
				} catch {
					continue;
				}
				const targetId = `link:${link.id}`;
				const resolvedUrl =
					safeServiceRoot(savedUrls[targetId] ?? '') ||
					safeServiceRoot(deriveODataUrlFromConnect(link.connect));
				if (resolvedUrl) {
					try {
						assertSafeODataTarget(resolvedUrl, root);
					} catch {
						continue;
					}
				}
				const secretPwd =
					(await resolveInfobasePassword(this.context.secrets, link)) ??
					(await getInfobasePassword(this.context.secrets, `odata:${targetId}`));
				const user = link.ibUser?.trim() || envUser;
				const fallbackEnvPwd =
					secretPwd === undefined && (!link.ibUser || !envUser || link.ibUser === envUser)
						? envPassword
						: undefined;
				const effectivePwd = secretPwd ?? fallbackEnvPwd;
				const credsState = toWebviewCredentialsState(user, effectivePwd);
				list.push({
					id: targetId,
					label: `${link.name} (.agt/infobase-links.json)`,
					source: 'link',
					serviceRoot: resolvedUrl,
					connect: link.connect,
					user: credsState.user,
					hasPassword: credsState.hasPassword,
					linkId: link.id,
					...(link.infobaseId ? { infobaseId: link.infobaseId } : {}),
					envPassword: effectivePwd,
				});
			}
		}

		// 3. Переменные .env (DEV_IB_ODATA_URL, DEV_IB_URL, DATA_IB_URL, DEV_IB_CONNECTION)
		if (root) {
			const envUrlCandidates: Array<{ key: string; raw: string }> = [
				{ key: 'DEV_IB_ODATA_URL', raw: dotEnv.get('DEV_IB_ODATA_URL')?.trim() ?? '' },
				{ key: 'DEV_IB_URL', raw: dotEnv.get('DEV_IB_URL')?.trim() ?? '' },
				{ key: 'DATA_IB_URL', raw: dotEnv.get('DATA_IB_URL')?.trim() ?? '' },
			];
			const devConn = dotEnv.get('DEV_IB_CONNECTION')?.trim() ?? '';
			if (devConn && !envUrlCandidates.some((c) => c.raw !== '')) {
				const derived = deriveODataUrlFromConnect(devConn);
				if (derived) {
					envUrlCandidates.push({ key: 'DEV_IB_CONNECTION', raw: derived });
				}
			}

			for (const candidate of envUrlCandidates) {
				if (!candidate.raw) {
					continue;
				}
				const serviceRoot = safeServiceRoot(savedUrls[`env:${candidate.key}`] ?? candidate.raw);
				if (!serviceRoot) {
					continue;
				}
				try {
					assertSafeODataTarget(serviceRoot, root);
					if (devConn) {
						assertSafeODataTarget(devConn, root);
					}
				} catch {
					continue;
				}
				if (list.some((existing) => existing.serviceRoot.toLowerCase() === serviceRoot.toLowerCase())) {
					continue;
				}
				const targetId = `env:${candidate.key}`;
				const secretPwd =
					(await getInfobasePassword(this.context.secrets, `odata:${targetId}`)) ??
					(devConn ? await getInfobasePassword(this.context.secrets, devConn) : undefined) ??
					envPassword;
				const credsState = toWebviewCredentialsState(envUser, secretPwd);
				list.push({
					id: targetId,
					label: `.env (${candidate.key})`,
					source: 'env',
					serviceRoot,
					...(devConn ? { connect: devConn } : {}),
					user: credsState.user,
					hasPassword: credsState.hasPassword,
					envPassword: secretPwd,
				});
			}
		}

		// 4. Произвольный HTTP(S) URL
		const customUrl = safeServiceRoot(savedUrls.custom ?? '');
		const customPwd = await getInfobasePassword(this.context.secrets, 'odata:custom');
		const customCreds = toWebviewCredentialsState('', customPwd);
		list.push({
			id: 'custom',
			label: 'Произвольный URL (HTTP/HTTPS)',
			source: 'custom',
			serviceRoot: customUrl,
			user: customCreds.user,
			hasPassword: customCreds.hasPassword,
			envPassword: customPwd,
		});

		return list;
	}

	private toPublicTarget(t: InternalTargetEntry): ODataTargetDescriptor {
		return {
			id: t.id,
			label: t.label,
			source: t.source,
			serviceRoot: t.serviceRoot,
			...(t.connect ? { connect: t.connect } : {}),
			user: t.user,
			hasPassword: t.hasPassword,
			...(t.linkId ? { linkId: t.linkId } : {}),
			...(t.infobaseId ? { infobaseId: t.infobaseId } : {}),
		};
	}

	private async resolveServerCredentials(
		target: InternalTargetEntry | undefined,
		overrideUser?: string
	): Promise<ODataCredentials> {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const user = overrideUser?.trim() || target?.user || '';
		let password = '';
		if (target) {
			if (target.connect) {
				password =
					(await resolveInfobasePassword(this.context.secrets, {
						id: target.linkId,
						infobaseId: target.infobaseId,
						connect: target.connect,
					})) ?? '';
			}
			if (!password) {
				password = (await getInfobasePassword(this.context.secrets, `odata:${target.id}`)) ?? '';
			}
			if (!password && target.envPassword) {
				password = target.envPassword;
			}
		}
		if (!password && root && !target?.connect) {
			const runtimeCreds = await ProjectRuntimeContext.getInstance().getIbCredentials(root).catch(() => ({
				user: '',
				password: '',
			}));
			if (!user && runtimeCreds.user) {
				return runtimeCreds;
			}
			if (runtimeCreds.password && (!user || user === runtimeCreds.user)) {
				password = runtimeCreds.password;
			}
		}
		return { user, password };
	}

	private async pushBootstrapState(): Promise<void> {
		this.targets = await this.discoverTargets();
		const savedTargetId = this.stateMemento().get<string>(SELECTED_TARGET_STATE_KEY);
		const selectedTarget =
			this.targets.find((t) => t.id === savedTargetId) ??
			this.targets.find((t) => t.serviceRoot !== '') ??
			this.targets[0];

		this.postMessage({
			type: 'bootstrap',
			targets: this.targets.map((t) => this.toPublicTarget(t)),
			selectedTargetId: selectedTarget?.id ?? 'custom',
			history: this.getHistory(),
			categoryOrder: ODATA_CATEGORY_ORDER,
			categoryLabels: ODATA_CATEGORY_LABELS,
		});
	}

	private resolveAndValidateServiceRoot(
		targetId: string | undefined,
		rawUrl: string | undefined
	): { target: InternalTargetEntry | undefined; serviceRoot: string } {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const target = this.targets.find((t) => t.id === targetId);
		if (target?.connect) {
			assertSafeODataTarget(target.connect, root);
		}
		const candidate = rawUrl?.trim() || target?.serviceRoot || '';
		if (!candidate) {
			throw new Error('Укажите URL публикации OData (например http://localhost:8314/ib/odata/standard.odata/).');
		}
		assertSafeODataTarget(candidate, root);
		const serviceRoot = serviceRootFromUrl(candidate);
		assertSafeODataTarget(serviceRoot, root);
		return { target, serviceRoot };
	}

	private async handleMessage(msg: WebviewIncomingMessage): Promise<void> {
		switch (msg.type) {
			case 'ready': {
				await this.pushBootstrapState();
				break;
			}
			case 'refreshTargets': {
				await this.pushBootstrapState();
				break;
			}
			case 'selectTarget': {
				if (msg.targetId) {
					await this.stateMemento().update(SELECTED_TARGET_STATE_KEY, msg.targetId);
				}
				break;
			}
			case 'promptPassword': {
				await this.handlePromptPassword(msg.targetId, msg.user);
				break;
			}
			case 'clearPassword': {
				await this.handleClearPassword(msg.targetId);
				break;
			}
			case 'loadMetadata': {
				await this.handleLoadMetadata(msg);
				break;
			}
			case 'cancelMetadata': {
				this.activeMetadataAbort?.abort();
				break;
			}
			case 'selectEntity': {
				this.handleSelectEntity(msg.serviceRoot, msg.entitySetName);
				break;
			}
			case 'executeQuery': {
				await this.handleExecuteQuery(msg);
				break;
			}
			case 'cancelQuery': {
				this.activeQueryAbort?.abort();
				break;
			}
			case 'copyText': {
				const text = typeof msg.data === 'string' ? msg.data : JSON.stringify(msg.data ?? null, null, 2);
				await vscode.env.clipboard.writeText(text);
				void vscode.window.showInformationMessage('Скопировано в буфер обмена.');
				break;
			}
			case 'copyCsv': {
				const csv = formatODataRowsAsCsv(msg.data);
				if (!csv) {
					void vscode.window.showWarningMessage('Нет табличных строк для копирования в CSV.');
					return;
				}
				await vscode.env.clipboard.writeText(csv);
				void vscode.window.showInformationMessage('Таблица скопирована в буфер обмена (CSV).');
				break;
			}
			case 'exportResult': {
				await this.handleExportResult(msg.format ?? 'json', msg.data);
				break;
			}
			case 'clearHistory': {
				await this.stateMemento().update(HISTORY_STATE_KEY, []);
				this.postMessage({ type: 'historyUpdated', history: [] });
				break;
			}
			case 'loadComposition': {
				await this.handleLoadComposition(msg.targetId, msg.serviceRoot);
				break;
			}
			case 'applyComposition': {
				await this.handleApplyComposition(msg);
				break;
			}
			default:
				break;
		}
	}

	private async handlePromptPassword(targetId?: string, userInput?: string): Promise<void> {
		const target = this.targets.find((t) => t.id === targetId);
		const label = target?.label ?? targetId ?? 'OData';
		const password = await vscode.window.showInputBox({
			title: `Пароль ИБ для «${label}»`,
			prompt: 'Пароль сохраняется только в защищённом SecretStorage VS Code и никогда не передаётся в Webview.',
			password: true,
			ignoreFocusOut: true,
		});
		if (password === undefined) {
			return;
		}
		const storageKey = target?.connect || `odata:${target?.id ?? 'custom'}`;
		await storeInfobasePassword(this.context.secrets, storageKey, password);
		if (target?.id) {
			await storeInfobasePassword(this.context.secrets, `odata:${target.id}`, password);
		}
		await this.pushBootstrapState();
		if (userInput !== undefined && target) {
			this.postMessage({
				type: 'credentialsUpdated',
				targetId: target.id,
				credentials: toWebviewCredentialsState(userInput, password),
			});
		}
	}

	private async handleClearPassword(targetId?: string): Promise<void> {
		const target = this.targets.find((t) => t.id === targetId);
		if (target?.connect) {
			await deleteInfobasePassword(this.context.secrets, target.connect);
		}
		if (target?.linkId) {
			await deleteInfobasePassword(this.context.secrets, target.linkId);
		}
		if (target?.infobaseId) {
			await deleteInfobasePassword(this.context.secrets, target.infobaseId);
		}
		await deleteInfobasePassword(this.context.secrets, `odata:${target?.id ?? targetId ?? 'custom'}`);
		await this.pushBootstrapState();
	}

	private async handleLoadMetadata(msg: WebviewIncomingMessage): Promise<void> {
		this.activeMetadataAbort?.abort();
		const abort = new AbortController();
		this.activeMetadataAbort = abort;

		try {
			const { target, serviceRoot } = this.resolveAndValidateServiceRoot(msg.targetId, msg.serviceRoot);
			if (msg.targetId) {
				await this.saveTargetUrl(msg.targetId, serviceRoot);
				await this.stateMemento().update(SELECTED_TARGET_STATE_KEY, msg.targetId);
			}

			if (!msg.refresh) {
				const cached = this.metadataCache.get(serviceRoot);
				if (cached) {
					this.postMetadataResult(serviceRoot, cached, true);
					return;
				}
			}

			const credentials = await this.resolveServerCredentials(target, msg.user);
			this.postMessage({ type: 'metadataLoading', loading: true, serviceRoot });

			log.info(maskSecrets(`GET ${serviceRoot}$metadata (refresh=${Boolean(msg.refresh)})`, [credentials.password]));

			const fetchWithAbort: FetchLike = (url, init) =>
				fetch(url, { ...init, signal: combineAbortSignals(init.signal, abort.signal) });

			const outcome = await callOData(
				{
					serviceRoot,
					method: 'GET',
					resource: '$metadata',
					credentials,
					fullBody: true,
					timeoutMs: METADATA_TIMEOUT_MS,
				},
				fetchWithAbort
			);

			if (abort.signal.aborted) {
				this.postMessage({
					type: 'metadataError',
					error: 'Загрузка $metadata отменена пользователем.',
					cancelled: true,
				});
				return;
			}

			if (!outcome.success) {
				this.postMessage({
					type: 'metadataError',
					error: maskSecrets(outcome.error ?? outcome.summary, [credentials.password]),
				});
				return;
			}

			const xmlText = typeof outcome.data === 'string' ? outcome.data : String(outcome.data ?? '');
			const parsed = parseODataMetadataXml(xmlText);
			this.metadataCache.set(serviceRoot, parsed);
			this.postMetadataResult(serviceRoot, parsed, false);
		} catch (error) {
			if (abort.signal.aborted) {
				this.postMessage({
					type: 'metadataError',
					error: 'Загрузка $metadata отменена пользователем.',
					cancelled: true,
				});
				return;
			}
			this.postMessage({
				type: 'metadataError',
				error: (error as Error).message,
			});
		} finally {
			if (this.activeMetadataAbort === abort) {
				this.activeMetadataAbort = undefined;
			}
			this.postMessage({ type: 'metadataLoading', loading: false });
		}
	}

	private postMetadataResult(serviceRoot: string, parsed: ParsedODataMetadata, fromCache: boolean): void {
		const categoriesSummary: Record<string, ReturnType<typeof toEntitySummary>[]> = {};
		for (const cat of ODATA_CATEGORY_ORDER) {
			categoriesSummary[cat] = parsed.categories[cat].map(toEntitySummary);
		}
		this.postMessage({
			type: 'metadataLoaded',
			serviceRoot,
			fromCache,
			totalEntitySets: parsed.totalEntitySets,
			enumCount: parsed.enumTypes.length,
			categories: categoriesSummary,
		});
	}

	private handleSelectEntity(rawServiceRoot: string | undefined, entitySetName: string | undefined): void {
		if (!rawServiceRoot || !entitySetName) {
			return;
		}
		const serviceRoot = safeServiceRoot(rawServiceRoot);
		const parsed = this.metadataCache.get(serviceRoot);
		if (!parsed) {
			return;
		}
		const entity = parsed.entitySets.find((item) => item.name === entitySetName);
		if (!entity) {
			return;
		}
		this.postMessage({
			type: 'entityDetail',
			serviceRoot,
			entity,
		});
	}

	private async handleExecuteQuery(msg: WebviewIncomingMessage): Promise<void> {
		this.activeQueryAbort?.abort();
		const abort = new AbortController();
		this.activeQueryAbort = abort;

		const startedAt = Date.now();
		try {
			const { target, serviceRoot } = this.resolveAndValidateServiceRoot(msg.targetId, msg.serviceRoot);
			if (msg.targetId) {
				await this.saveTargetUrl(msg.targetId, serviceRoot);
			}
			const method = parseODataMethod(msg.method);
			if (!method) {
				throw new Error(`Метод ${String(msg.method)} не поддерживается.`);
			}
			const resource = (msg.resource ?? '').trim();
			if (!resource) {
				throw new Error('Укажите ресурс OData (например Catalog_Номенклатура или $metadata).');
			}

			const options: ODataQueryOptions = {
				...(msg.filter?.trim() ? { filter: msg.filter.trim() } : {}),
				...(msg.select?.trim() ? { select: msg.select.trim() } : {}),
				...(msg.expand?.trim() ? { expand: msg.expand.trim() } : {}),
				...(msg.orderby?.trim() ? { orderby: msg.orderby.trim() } : {}),
				...(optionalPositiveInt(msg.top) !== undefined ? { top: optionalPositiveInt(msg.top) } : {}),
				...(optionalPositiveInt(msg.skip) !== undefined ? { skip: optionalPositiveInt(msg.skip) } : {}),
				...(msg.inlinecount ? { count: true } : {}),
			};

			const credentials = await this.resolveServerCredentials(target, msg.user);
			this.postMessage({ type: 'queryLoading', loading: true });

			log.info(maskSecrets(`${method} ${serviceRoot}${resource}`, [credentials.password]));

			const fetchWithAbort: FetchLike = (url, init) =>
				fetch(url, { ...init, signal: combineAbortSignals(init.signal, abort.signal) });

			const explicitTop = options.top !== undefined || /(?:\?|&)\$top=/.test(resource);
			const outcome = await callOData(
				{
					serviceRoot,
					method,
					resource,
					options,
					body: msg.body?.trim() ? msg.body : undefined,
					credentials,
					fullBody: method !== 'GET' || explicitTop || resource === '$metadata',
					timeoutMs: METADATA_TIMEOUT_MS,
				},
				fetchWithAbort
			);

			if (abort.signal.aborted) {
				this.postMessage({
					type: 'queryResult',
					success: false,
					error: 'Выполнение запроса отменено пользователем.',
					durationMs: Date.now() - startedAt,
				});
				return;
			}

			const history = await this.pushHistory({
				id: `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
				timestamp: new Date().toISOString(),
				targetId: target?.id ?? 'custom',
				targetLabel: target?.label ?? serviceRoot,
				serviceRoot,
				method,
				resource,
				filter: options.filter,
				select: options.select,
				expand: options.expand,
				orderby: options.orderby,
				top: options.top,
				skip: options.skip,
				inlinecount: options.count,
				body: msg.body,
				status: outcome.status,
				summary: maskSecrets(outcome.summary, [credentials.password]),
			});

			this.postMessage({
				type: 'queryResult',
				success: outcome.success,
				status: outcome.status,
				url: outcome.url,
				summary: maskSecrets(outcome.summary, [credentials.password]),
				notes: outcome.notes,
				error: outcome.error ? maskSecrets(outcome.error, [credentials.password]) : undefined,
				data: outcome.data,
				durationMs: Date.now() - startedAt,
				history,
			});
		} catch (error) {
			if (abort.signal.aborted) {
				this.postMessage({
					type: 'queryResult',
					success: false,
					error: 'Выполнение запроса отменено пользователем.',
					durationMs: Date.now() - startedAt,
				});
				return;
			}
			this.postMessage({
				type: 'queryResult',
				success: false,
				error: (error as Error).message,
				durationMs: Date.now() - startedAt,
			});
		} finally {
			if (this.activeQueryAbort === abort) {
				this.activeQueryAbort = undefined;
			}
			this.postMessage({ type: 'queryLoading', loading: false });
		}
	}

	private async handleExportResult(format: 'json' | 'csv', data: unknown): Promise<void> {
		const isCsv = format === 'csv';
		const content = isCsv
			? formatODataRowsAsCsv(data)
			: typeof data === 'string'
				? data
				: JSON.stringify(data ?? null, null, 2);

		if (!content) {
			void vscode.window.showWarningMessage('Нет данных для экспорта.');
			return;
		}
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const defaultFile = isCsv ? 'odata-result.csv' : 'odata-result.json';
		const uri = await vscode.window.showSaveDialog({
			defaultUri: root ? vscode.Uri.file(path.join(root, defaultFile)) : undefined,
			filters: isCsv ? { CSV: ['csv'] } : { JSON: ['json'] },
			title: 'Экспорт результата OData',
		});
		if (!uri) {
			return;
		}
		await fs.writeFile(uri.fsPath, isCsv ? `\uFEFF${content}` : content, 'utf8');
		void vscode.window.showInformationMessage(`Результат сохранён: ${path.basename(uri.fsPath)}`);
	}

	private async handleLoadComposition(targetId?: string, rawUrl?: string): Promise<void> {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		let serviceRoot = '';
		try {
			if (rawUrl?.trim() || targetId) {
				serviceRoot = this.resolveAndValidateServiceRoot(targetId, rawUrl).serviceRoot;
			}
		} catch (error) {
			this.postMessage({
				type: 'compositionError',
				error: (error as Error).message,
			});
			return;
		}

		const parsed = serviceRoot ? this.metadataCache.get(serviceRoot) : undefined;
		const includedSets = parsed
			? [
					...parsed.entitySets.map((e) => e.name),
					...parsed.enumTypes.map((e) => `Enum_${e.name}`),
				].sort((a, b) => a.localeCompare(b, 'ru'))
			: [];

		let projectObjects: Array<{ name: string; entitySet: string }> = [];
		if (root) {
			try {
				const tree = await loadProjectMetadataTree(this.context, root);
				projectObjects = compositionObjects(tree);
			} catch (err) {
				log.debug(`Не удалось прочитать дерево метаданных для состава OData: ${(err as Error).message}`);
			}
		}

		const target = this.targets.find((t) => t.id === targetId);
		const includedSetLookup = new Set(includedSets);
		const available = projectObjects
			.filter((o) => !includedSetLookup.has(o.entitySet))
			.map((o) => ({ name: o.name, entitySet: o.entitySet }));

		this.postMessage({
			type: 'compositionState',
			serviceRoot,
			hasMetadata: Boolean(parsed),
			canApplyDirect: Boolean(target?.connect),
			connect: target?.connect ?? '',
			included: includedSets,
			available,
			totalProjectObjects: projectObjects.length,
		});
	}

	private async handleApplyComposition(msg: WebviewIncomingMessage): Promise<void> {
		const root = currentRoot() ?? ProjectRuntimeContext.getInstance().getWorkspaceRoot();
		const include = Array.isArray(msg.include) ? msg.include.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
		const exclude = Array.isArray(msg.exclude) ? msg.exclude.filter((s) => typeof s === 'string' && s.trim() !== '') : [];
		if (include.length === 0 && exclude.length === 0) {
			this.postMessage({ type: 'compositionError', error: 'Выберите объекты для включения или исключения.' });
			return;
		}

		const target = this.targets.find((t) => t.id === msg.targetId);
		const connect = target?.connect?.trim();
		if (!connect) {
			this.postMessage({
				type: 'compositionError',
				error: 'Для изменения состава standard.odata требуется привязанная ИБ (.agt/infobase-links.json или DEV_IB_CONNECTION в .env) со строкой подключения 1С.',
			});
			return;
		}

		try {
			assertSafeODataTarget(connect, root);
			if (msg.serviceRoot?.trim()) {
				assertSafeODataTarget(msg.serviceRoot, root);
			}
		} catch (error) {
			this.postMessage({ type: 'compositionError', error: (error as Error).message });
			return;
		}

		if (!ensureWorkspaceTrusted('изменение состава стандартного интерфейса OData в информационной базе')) {
			this.postMessage({ type: 'compositionError', error: 'Операция отклонена: рабочая область не является доверенной.' });
			return;
		}

		const requestedVersion = ProjectRuntimeContext.getInstance().getEffectivePlatformVersion();
		const platformRoots = projectPlatformRoots(root);
		const designerBin =
			resolvePlatformBinaryInRoots(platformRoots, '1cv8', { requestedVersion }) ??
			resolveDirectPlatformBinary(platformRoots, '1cv8');
		const clientBin =
			resolvePlatformBinaryInRoots(platformRoots, '1cv8c', { requestedVersion }) ??
			resolveDirectPlatformBinary(platformRoots, '1cv8c') ??
			designerBin;

		if (!designerBin || !clientBin) {
			this.postMessage({
				type: 'compositionError',
				error: 'Не найден исполняемый файл платформы 1С (1cv8 / 1cv8c). Укажите 1c-agy-tools.platform.path в настройках.',
			});
			return;
		}

		const ibArgs = parseIbConnectionArgs(connect);
		if (ibArgs.length === 0) {
			this.postMessage({
				type: 'compositionError',
				error: `Не удалось разобрать строку подключения ИБ: ${connect}`,
			});
			return;
		}

		const credentials = await this.resolveServerCredentials(target, msg.user);
		const authArgs: string[] = [];
		if (credentials.user) {
			authArgs.push('/N', credentials.user);
			if (credentials.password) {
				authArgs.push('/P', credentials.password);
			}
		}

		const workDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-odata-comp-'));
		try {
			const srcDir = path.join(workDir, 'src');
			const epfCacheDir = path.join(os.tmpdir(), '1c-agy-odata-epf-cache');
			await fs.mkdir(epfCacheDir, { recursive: true });
			const epfPath = path.join(epfCacheDir, `${PROCESSOR_NAME}-${processorSourceHash().slice(0, 12)}.epf`);

			if (!fssync.existsSync(epfPath)) {
				for (const [rel, content] of Object.entries(processorSourceFiles())) {
					const fullPath = path.join(srcDir, rel);
					await fs.mkdir(path.dirname(fullPath), { recursive: true });
					await fs.writeFile(fullPath, content, 'utf8');
				}
				const rootXml = path.join(srcDir, `${PROCESSOR_NAME}.xml`);
				const compileLog = path.join(workDir, 'compile.log');
				const compileRes = await runNativeProcess({
					binary: designerBin,
					args: [
						'DESIGNER',
						...ibArgs,
						...authArgs,
						'/LoadExternalDataProcessorOrReportFromFiles',
						rootXml,
						epfPath,
						'/DisableStartupDialogs',
						'/DisableStartupMessages',
						'/Out',
						compileLog,
					],
					cwd: workDir,
					timeoutMs: 120_000,
					outLogPath: compileLog,
					secretsToMask: [credentials.password],
				});
				if (!compileRes.ok || !fssync.existsSync(epfPath)) {
					this.postMessage({
						type: 'compositionError',
						error: `Не удалось собрать служебную обработку ${PROCESSOR_NAME}: ${maskSecrets(compileRes.output, [credentials.password])}`,
					});
					return;
				}
			}

			const runDir = path.join(workDir, 'run');
			await fs.mkdir(runDir, { recursive: true });
			await fs.writeFile(
				path.join(runDir, REQUEST_FILE),
				JSON.stringify(buildCompositionRequest(include, exclude), null, 2),
				'utf8'
			);

			const runRes = await runNativeProcess({
				binary: clientBin,
				args: [
					'ENTERPRISE',
					...ibArgs,
					...authArgs,
					'/Execute',
					epfPath,
					'/C',
					runDir,
					'/DisableStartupDialogs',
					'/DisableStartupMessages',
				],
				cwd: workDir,
				timeoutMs: 120_000,
				secretsToMask: [credentials.password],
			});

			const responsePath = path.join(runDir, RESPONSE_FILE);
			if (!fssync.existsSync(responsePath)) {
				this.postMessage({
					type: 'compositionError',
					error: `Обработка не вернула ${RESPONSE_FILE}: ${maskSecrets(runRes.output, [credentials.password])}`,
				});
				return;
			}

			const responseRaw = await fs.readFile(responsePath, 'utf8');
			const parsed = parseCompositionResponse(responseRaw);
			if (!parsed.success) {
				const notFoundHint = parsed.notFound.length > 0 ? ` Не найдены: ${parsed.notFound.join(', ')}.` : '';
				this.postMessage({
					type: 'compositionError',
					error: `${parsed.error ?? 'Ошибка изменения состава OData.'}${notFoundHint}`,
				});
				return;
			}

			this.postMessage({
				type: 'compositionApplied',
				added: parsed.added,
				removed: parsed.removed,
				composition: parsed.composition,
			});

			if (msg.serviceRoot?.trim()) {
				await this.handleLoadMetadata({
					targetId: msg.targetId,
					serviceRoot: msg.serviceRoot,
					user: msg.user,
					refresh: true,
				});
			}
		} catch (error) {
			this.postMessage({
				type: 'compositionError',
				error: maskSecrets((error as Error).message, [credentials.password]),
			});
		} finally {
			await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
		}
	}
}

let activeController: ODataStudioPanelController | undefined;

/**
 * Открывает или активирует Studio-панель «OData Studio Console».
 */
export async function openODataStudioPanel(context?: vscode.ExtensionContext): Promise<void> {
	const resolvedContext = context ?? ProjectRuntimeContext.getInstance().getExtensionContext();
	if (!resolvedContext) {
		void vscode.window.showErrorMessage('Не удалось открыть OData Studio Console: контекст расширения не инициализирован.');
		return;
	}
	if (!activeController) {
		activeController = new ODataStudioPanelController(resolvedContext);
	}
	await activeController.open();
}
