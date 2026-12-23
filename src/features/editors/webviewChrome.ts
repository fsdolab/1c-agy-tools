/**
 * Общий каркас редакторов служебных файлов (пайплайны, хуки, кластеры, профиль).
 *
 * Один источник оформления и поведения: внешние ресурсы `editor-chrome.css` и
 * `editor-chrome.js` + `agy-studio-ui.css` без inline-стилей и inline-скриптов.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { agyUiCssUri, agyUiThemeHtmlAttrs, readAgyUiThemeConfig } from '../../shared/agyUiTheme';

/** Подписи действий: одни и те же во всех редакторах */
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
 * Возвращает Webview URI общих ресурсов каркаса и дизайн-системы `1C-AGY Studio UI`.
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

function readChromeAsset(fileName: string): string {
	const candidates = [
		path.resolve(__dirname, '..', 'resources', 'webview', fileName),
		path.resolve(__dirname, '..', '..', '..', 'resources', 'webview', fileName),
	];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate)) {
			return fs.readFileSync(candidate, 'utf8');
		}
	}
	return '';
}

/**
 * @deprecated Используйте {@link chromeAssets} и внешний `editor-chrome.css`.
 */
export function chromeStyles(): string {
	return readChromeAsset('editor-chrome.css');
}

/**
 * @deprecated Используйте {@link chromeAssets} и внешний `editor-chrome.js`.
 */
export function chromeScript(): string {
	return readChromeAsset('editor-chrome.js');
}

/**
 * Разметка панели сохранения: одинаковая во всех редакторах.
 *
 * @returns HTML нижней панели
 */
export function saveBarHtml(): string {
	return /* html */ `<div class="save-bar hidden" id="saveBar">
	<span class="status" id="saveStatus"></span>
	<button id="cancelButton">${CHROME_LABELS.cancel}</button>
	<button class="primary" id="saveButton">${CHROME_LABELS.save}</button>
</div>`;
}
