/**
 * Асинхронный загрузчик HTML-шаблонов webview из `resources/webview`
 * через `vscode.workspace.fs.readFile`.
 *
 * @module studio/webviewTemplate
 */

import * as vscode from 'vscode';

const utf8Decoder = new TextDecoder('utf-8');

const TEMPLATE_FRAGMENT_PATHS: Readonly<Record<string, readonly string[]>> = {
	QB_BODY_FRAGMENT: ['fragments', 'query-builder-body.html'],
};

/** Читает HTML-шаблон из `resources/webview/<file>`. */
export async function loadWebviewTemplate(extensionUri: vscode.Uri, file: string): Promise<string> {
	const targetUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', file);
	const raw = await vscode.workspace.fs.readFile(targetUri);
	return utf8Decoder.decode(raw);
}

/** Подставляет значения в плейсхолдеры вида `{{KEY}}`. */
export function fillWebviewTemplate(template: string, values: Readonly<Record<string, string>>): string {
	return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => values[key] ?? match);
}

/** Разворачивает переиспользуемые HTML-фрагменты из `resources/webview/fragments/`. */
export async function resolveWebviewFragments(extensionUri: vscode.Uri, template: string): Promise<string> {
	let output = template;
	for (const [key, relSegments] of Object.entries(TEMPLATE_FRAGMENT_PATHS)) {
		const token = `{{${key}}}`;
		if (!output.includes(token)) {
			continue;
		}
		const fragmentUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', ...relSegments);
		const fragmentText = utf8Decoder.decode(await vscode.workspace.fs.readFile(fragmentUri));
		output = output.replaceAll(token, () => fragmentText);
	}
	return output;
}

/** Читает HTML-шаблон из `resources/webview/<file>` и разворачивает встроенные фрагменты. */
export async function loadWebviewTemplateWithFragments(extensionUri: vscode.Uri, file: string): Promise<string> {
	const template = await loadWebviewTemplate(extensionUri, file);
	return resolveWebviewFragments(extensionUri, template);
}
