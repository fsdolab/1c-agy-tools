/**
 * Единый реестр открытых панелей Studio, маршрутизации сохранения `Ctrl+S` и
 * общих ассетов каркаса редакторов служебных файлов (`1C-AGY Studio UI`).
 *
 * @module studioPanelRegistry
 */

import * as vscode from 'vscode';
import { agyUiCssUri, agyUiThemeHtmlAttrs, readAgyUiThemeConfig } from '../agyUiTheme';

/** Вид открытой вкладки: одному файлу могут соответствовать разные панели. */
export type OpenPanelKind = 'objectProperties' | 'sourceProperties' | 'form' | 'dcsEditor' | 'spreadsheet';

const openPanels = new Map<string, vscode.WebviewPanel>();
const pendingOpens = new Set<string>();

function panelKey(kind: OpenPanelKind, target: string): string {
	return `${kind} ${target.toLowerCase()}`;
}

/**
 * Бронирует открытие вкладки на время асинхронного чтения данных.
 *
 * @returns `false`, если вкладка для этого объекта уже открывается
 */
export function beginOpenPanel(kind: OpenPanelKind, target: string): boolean {
	const key = panelKey(kind, target);
	if (pendingOpens.has(key)) {
		return false;
	}
	pendingOpens.add(key);
	return true;
}

/** Снимает бронь открытия вкладки (после показа или при ошибке). */
export function endOpenPanel(kind: OpenPanelKind, target: string): void {
	pendingOpens.delete(panelKey(kind, target));
}

/**
 * Выводит уже открытую вкладку указанного вида и пути на передний план.
 *
 * @returns Открытая панель или `undefined`
 */
export function revealOpenPanel(kind: OpenPanelKind, target: string): vscode.WebviewPanel | undefined {
	const panel = openPanels.get(panelKey(kind, target));
	if (!panel) {
		return undefined;
	}
	panel.reveal(panel.viewColumn ?? vscode.ViewColumn.Active);
	return panel;
}

/**
 * Регистрирует открытую панель и автоматически удаляет запись при её закрытии.
 */
export function trackOpenPanel(kind: OpenPanelKind, target: string, panel: vscode.WebviewPanel): void {
	const key = panelKey(kind, target);
	openPanels.set(key, panel);
	panel.onDidDispose(() => {
		if (openPanels.get(key) === panel) {
			openPanels.delete(key);
		}
	});
}

/** Сообщение формам при нажатии `Ctrl+S`. */
export const SAVE_REQUEST_MESSAGE = { type: 'saveRequested' } as const;

const formPanels = new Set<vscode.WebviewPanel>();

interface FocusedSaveHandler {
	focused: () => boolean;
	save: () => void;
}

const focusedSaves: FocusedSaveHandler[] = [];

/**
 * Регистрирует обработчик сохранения для боковой панели в фокусе.
 */
export function registerFocusedSave(focused: () => boolean, save: () => void): vscode.Disposable {
	const entry: FocusedSaveHandler = { focused, save };
	focusedSaves.push(entry);
	return new vscode.Disposable(() => {
		const index = focusedSaves.indexOf(entry);
		if (index >= 0) {
			focusedSaves.splice(index, 1);
		}
	});
}

/**
 * Ставит панель формы на учёт для маршрутизации сохранения по `Ctrl+S`.
 */
export function registerFormPanel(panel: vscode.WebviewPanel): void {
	formPanels.add(panel);
	panel.onDidDispose(() => formPanels.delete(panel));
}

/**
 * Запрашивает сохранение в сфокусированной боковой панели или активной вкладке формы.
 */
export function requestSaveInActiveForm(): void {
	const focused = focusedSaves.find((entry) => entry.focused());
	if (focused) {
		focused.save();
		return;
	}
	for (const panel of formPanels) {
		if (panel.active) {
			void panel.webview.postMessage(SAVE_REQUEST_MESSAGE);
			return;
		}
	}
}

/**
 * Регистрирует команду сохранения активной формы (`1c-agy-tools.editors.save`).
 */
export function registerFormSaveCommand(): vscode.Disposable {
	return vscode.commands.registerCommand('1c-agy-tools.editors.save', () => requestSaveInActiveForm());
}

/** Общие подписи действий каркаса редакторов служебных файлов. */
export const CHROME_LABELS = {
	add: '＋',
	remove: 'Удалить',
	json: 'JSON',
	save: 'Сохранить',
	cancel: 'Отменить',
	dirty: 'Есть несохранённые изменения',
	saved: 'Сохранено',
} as const;

export interface ChromeAssets {
	readonly chromeCssUri: string;
	readonly chromeJsUri: string;
	readonly agyUiCssUri: string;
	readonly agyUiAttrs: string;
	readonly cspSource: string;
}

/**
 * Возвращает Webview URI общих ассетов каркаса и дизайн-системы `1C-AGY Studio UI`.
 */
export function chromeAssets(webview: vscode.Webview, extensionUri: vscode.Uri): ChromeAssets {
	const chromeCss = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'editor-chrome.css');
	const chromeJs = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'editor-chrome.js');
	const toUri = (uri: vscode.Uri): string =>
		typeof webview?.asWebviewUri === 'function' ? webview.asWebviewUri(uri).toString() : uri.toString();

	return {
		chromeCssUri: toUri(chromeCss),
		chromeJsUri: toUri(chromeJs),
		agyUiCssUri: agyUiCssUri(webview, extensionUri),
		agyUiAttrs: agyUiThemeHtmlAttrs(readAgyUiThemeConfig()),
		cspSource: webview?.cspSource ?? '',
	};
}

/**
 * Возвращает HTML-разметку нижней панели сохранения, общую для редакторов.
 */
export function saveBarHtml(): string {
	return /* html */ `<div class="save-bar hidden" id="saveBar">
	<span class="status" id="saveStatus"></span>
	<button id="cancelButton">${CHROME_LABELS.cancel}</button>
	<button class="primary" id="saveButton">${CHROME_LABELS.save}</button>
</div>`;
}
