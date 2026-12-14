/**
 * VS Code-адаптер дизайн-системы `1C-AGY Studio UI`: чтение настроек,
 * реактивное обновление открытых Webview и выдача URI `agy-studio-ui.css`.
 * @module agyUiTheme
 */

import * as vscode from 'vscode';
import {
	normalizeAgyUiTheme,
	type AgyColorThemeKind,
	type AgyUiThemeConfig,
	type FormEditorLayoutPreset,
	type MetadataNavigatorMode,
} from './agyUiThemeCore';

export * from './agyUiThemeCore';

export function activeColorThemeKindToAgy(kind?: vscode.ColorThemeKind): AgyColorThemeKind | undefined {
	switch (kind) {
		case vscode.ColorThemeKind.Light:
			return 'light';
		case vscode.ColorThemeKind.Dark:
			return 'dark';
		case vscode.ColorThemeKind.HighContrast:
			return 'highContrast';
		case vscode.ColorThemeKind.HighContrastLight:
			return 'highContrastLight';
		default:
			return undefined;
	}
}

export function readAgyUiThemeConfig(): AgyUiThemeConfig {
	const cfg = vscode.workspace.getConfiguration('1c-agy-tools');
	const colorThemeKind = activeColorThemeKindToAgy(vscode.window?.activeColorTheme?.kind);
	return normalizeAgyUiTheme({
		visualStyle: cfg.get<string>('ui.visualStyle'),
		accentTheme: cfg.get<string>('ui.accentTheme'),
		formLayoutPreset: cfg.get<string>('formEditor.layoutPreset'),
		metadataNavigatorMode: cfg.get<string>('metadata.navigatorMode'),
		...(colorThemeKind ? { colorThemeKind } : {}),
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

export function onDidChangeAgyUiTheme(listener: (cfg: AgyUiThemeConfig) => void): vscode.Disposable {
	return vscode.workspace.onDidChangeConfiguration((e) => {
		if (
			e.affectsConfiguration('1c-agy-tools.ui.visualStyle') ||
			e.affectsConfiguration('1c-agy-tools.ui.accentTheme') ||
			e.affectsConfiguration('1c-agy-tools.formEditor.layoutPreset') ||
			e.affectsConfiguration('1c-agy-tools.metadata.navigatorMode')
		) {
			listener(readAgyUiThemeConfig());
		}
	});
}

export function onDidChangeAnyTheme(listener: (theme: AgyUiThemeConfig) => void): vscode.Disposable {
	const cfgSub = onDidChangeAgyUiTheme(listener);
	const colorSub = typeof vscode.window?.onDidChangeActiveColorTheme === 'function'
		? vscode.window.onDidChangeActiveColorTheme(() => {
			listener(readAgyUiThemeConfig());
		})
		: { dispose: () => undefined };
	return vscode.Disposable.from(cfgSub, colorSub);
}

export function agyUiCssUri(webview: vscode.Webview, extensionUri: vscode.Uri): string {
	const cssUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'agy-studio-ui.css');
	return typeof webview?.asWebviewUri === 'function'
		? webview.asWebviewUri(cssUri).toString()
		: cssUri.toString();
}
