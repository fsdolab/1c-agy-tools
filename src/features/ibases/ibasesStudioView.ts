/**
 * Studio WebviewView-провайдер верхней панели «Информационные базы» (`1c-agy-tools-admin-infobases`).
 *
 * Заменяет стандартное TreeView на единый стиль `1C-AGY Studio UI` с:
 * - закреплёнными / основными ИБ активного проекта сверху;
 * - живым поиском и чипами (`Все`, `★ Закреплённые`, `Серверные`, `Файловые`);
 * - сворачиваемыми папками `ibases.v8i`;
 * - быстрыми inline-кнопками (`▶`, `🔧`, `🐛`) и контекстным меню всех существующих команд;
 * - мостом в `Консоль кластеров 1С` (`1c-agy-tools.infobaseList.openInClusterStudio`).
 */

import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
	agyUiCssUri,
	agyUiThemeHtmlAttrs,
	onDidChangeAnyTheme,
	readAgyUiThemeConfig,
} from '../../shared/agyUiTheme';
import {
	readInfobasesWithOrigin,
	type InfobaseEntry,
	type InfobaseEntryWithOrigin,
} from '../../shared/runtime/platformLocator';
import { logger } from '../../shared/runtime/structuredLogger';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import {
	detectDevInfobaseFromEnv,
	readInfobaseLinksSync,
	type InfobaseLinkEntry,
} from './infobaseLinksStore';
import { linkEntryToInfobaseLike } from './infobaseNativeOps';
import {
	buildIbasesStudioSnapshot,
	type IbaseStudioFilter,
	type InfobaseCommandNode,
} from './ibasesStudioModel';

/** Идентификатор Studio-представления списка информационных баз. */
export const IBASES_VIEW_ID = '1c-agy-tools-admin-infobases';

const log = logger.scope('ibases');

interface StudioMessage {
	readonly type?: string;
	readonly query?: string;
	readonly chip?: IbaseStudioFilter;
	readonly command?: string;
	readonly connect?: string;
	readonly section?: 'pinned' | 'all';
}

function defaultReadLinksForActiveProject(): InfobaseLinkEntry[] {
	const root = currentRoot();
	if (!root) {
		return [];
	}
	const file = readInfobaseLinksSync(root);
	if (file.links.length > 0) {
		return [...file.links];
	}
	try {
		const envDetected = detectDevInfobaseFromEnv(root);
		return envDetected ? [envDetected.entry] : [];
	} catch {
		return [];
	}
}

export class IbasesStudioViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
	private view: vscode.WebviewView | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private entries: Array<InfobaseEntry | InfobaseEntryWithOrigin> = [];
	private links: InfobaseLinkEntry[] = [];
	private filterText = '';
	private activeChip: IbaseStudioFilter = 'all';

	constructor(
		private readonly extensionUri: vscode.Uri,
		private readonly read: () => Array<InfobaseEntry | InfobaseEntryWithOrigin> = readInfobasesWithOrigin,
		private readonly readLinks: () => InfobaseLinkEntry[] = defaultReadLinksForActiveProject
	) {
		this.reload();
		this.disposables.push(
			onDidChangeAnyTheme((uiTheme) => {
				this.post({ type: 'agyThemeChanged', uiTheme });
			})
		);
	}

	getFilter(): string {
		return this.filterText;
	}

	setFilter(query: string): void {
		this.filterText = query.trim();
		this.pushState();
	}

	refresh(): void {
		this.reload();
		this.pushState();
	}

	dispose(): void {
		for (const d of this.disposables) {
			d.dispose();
		}
		this.disposables.length = 0;
	}

	async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
		this.view = webviewView;
		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview')],
		};
		webviewView.webview.html = await buildHtml(webviewView.webview, this.extensionUri);
		webviewView.webview.onDidReceiveMessage((msg: StudioMessage) => {
			void this.handleMessage(msg).catch((err) => {
				log.warn(`ошибка ibases-studio: ${err instanceof Error ? err.message : String(err)}`);
			});
		});
		webviewView.onDidChangeVisibility(() => {
			if (webviewView.visible) {
				this.refresh();
			}
		});
		webviewView.onDidDispose(() => {
			this.view = undefined;
		});
		this.pushState();
	}

	private reload(): void {
		this.entries = this.read();
		this.links = this.readLinks();
	}

	private pushState(): void {
		if (!this.view) {
			return;
		}
		const snapshot = buildIbasesStudioSnapshot({
			entries: this.entries,
			links: this.links,
			filterText: this.filterText,
			activeChip: this.activeChip,
			linkToEntry: linkEntryToInfobaseLike,
		});
		this.post({
			type: 'state',
			snapshot,
			uiTheme: readAgyUiThemeConfig(),
		});
	}

	private post(payload: Record<string, unknown>): void {
		void this.view?.webview.postMessage(payload);
	}

	private buildCommandNode(
		connect: string,
		section: 'pinned' | 'all' = 'all'
	): InfobaseCommandNode | undefined {
		const norm = connect.trim().toLowerCase();
		const link = this.links.find((l) => l.connect.trim().toLowerCase() === norm);
		const entry =
			this.entries.find((e) => e.connect.trim().toLowerCase() === norm) ??
			(link ? linkEntryToInfobaseLike(link) : undefined);
		if (!entry) {
			return undefined;
		}
		const readOnly = 'readOnly' in entry ? Boolean(entry.readOnly) : false;
		return { entry, link, readOnly, section };
	}

	private async handleMessage(msg: StudioMessage): Promise<void> {
		switch (msg.type) {
			case 'ready':
				this.refresh();
				return;
			case 'refresh':
				this.refresh();
				return;
			case 'setFilter':
				this.filterText = (msg.query ?? '').trim();
				this.pushState();
				return;
			case 'setChip':
				this.activeChip = msg.chip ?? 'all';
				this.pushState();
				return;
			case 'runGlobalCommand':
				if (msg.command) {
					await vscode.commands.executeCommand(msg.command);
				}
				return;
			case 'runItemCommand':
				if (msg.command && msg.connect) {
					const item = this.buildCommandNode(msg.connect, msg.section ?? 'all');
					if (item) {
						await vscode.commands.executeCommand(msg.command, item);
					}
				}
				return;
		}
	}
}

async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const uiTheme = readAgyUiThemeConfig();
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'ibases-studio.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'ibases-studio.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'ibases-studio.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(uiTheme),
		CSS_URI: cssUri,
		JS_URI: jsUri,
	});
}
