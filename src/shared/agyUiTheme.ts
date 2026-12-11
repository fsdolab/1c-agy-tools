/**
 * VS Code-адаптер дизайн-системы `1C-AGY Studio UI`: чтение настроек,
 * реактивное обновление открытых Webview и выдача URI `agy-studio-ui.css`.
 * @module agyUiTheme
 */

import * as vscode from 'vscode';
import {
	normalizeAgyUiTheme,
	type AgyUiThemeConfig,
	type FormEditorLayoutPreset,
	type MetadataNavigatorMode,
	type PropertyPaletteMode,
} from './agyUiThemeCore';

export * from './agyUiThemeCore';

export function readAgyUiThemeConfig(): AgyUiThemeConfig {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	return normalizeAgyUiTheme({
		visualStyle: cfg.get<string>('ui.visualStyle'),
		accentTheme: cfg.get<string>('ui.accentTheme'),
		formLayoutPreset: cfg.get<string>('formEditor.layoutPreset'),
		metadataNavigatorMode: cfg.get<string>('metadata.navigatorMode'),
		propertyPaletteMode: cfg.get<string>('ui.propertyPaletteMode'),
	});
}

export async function updateFormLayoutPreset(preset: FormEditorLayoutPreset): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	await cfg.update('formEditor.layoutPreset', preset, vscode.ConfigurationTarget.Global);
}

export async function updateMetadataNavigatorMode(mode: MetadataNavigatorMode): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	await cfg.update('metadata.navigatorMode', mode, vscode.ConfigurationTarget.Global);
}

export async function updatePropertyPaletteMode(mode: PropertyPaletteMode): Promise<void> {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	await cfg.update('ui.propertyPaletteMode', mode, vscode.ConfigurationTarget.Global);
}

export function onDidChangeAgyUiTheme(listener: (cfg: AgyUiThemeConfig) => void): vscode.Disposable {
	return vscode.workspace.onDidChangeConfiguration((e) => {
		if (
			e.affectsConfiguration('1c-agy-tools.ui.visualStyle') ||
			e.affectsConfiguration('1c-agy-tools.ui.accentTheme') ||
			e.affectsConfiguration('1c-agy-tools.formEditor.layoutPreset') ||
			e.affectsConfiguration('1c-agy-tools.metadata.navigatorMode') ||
			e.affectsConfiguration('1c-agy-tools.ui.propertyPaletteMode')
		) {
			listener(readAgyUiThemeConfig());
		}
	});
}

export function agyUiCssUri(webview: vscode.Webview, extensionUri: vscode.Uri): string {
	const cssUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'agy-studio-ui.css');
	return typeof webview?.asWebviewUri === 'function'
		? webview.asWebviewUri(cssUri).toString()
		: cssUri.toString();
}
