import * as vscode from 'vscode';
import { PROPERTY_PALETTE_VIEW_ID, PropertyPaletteViewProvider } from '../features/properties/propertyPaletteView';
import { readAgyUiThemeConfig, updatePropertyPaletteMode } from '../shared/agyUiTheme';

/**
 * Регистрирует панель «1С: Свойства». Панель отдельная: её наполняют разные источники,
 * поэтому провайдер возвращается наружу и передаётся тем, кто показывает выделение.
 */
export function registerPropertiesFlow(context: vscode.ExtensionContext): PropertyPaletteViewProvider {
	const propertyPaletteProvider = new PropertyPaletteViewProvider(context.extensionUri);
	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(PROPERTY_PALETTE_VIEW_ID, propertyPaletteProvider, {
			webviewOptions: { retainContextWhenHidden: true },
		})
	);
	context.subscriptions.push(
		vscode.commands.registerCommand('1c-agy-tools.properties.show', async () => {
			const mode = readAgyUiThemeConfig().propertyPaletteMode;
			if (mode === 'sidebar') {
				await vscode.commands.executeCommand(`${PROPERTY_PALETTE_VIEW_ID}.focus`);
				return;
			}
			if (mode === 'beside') {
				await propertyPaletteProvider.openBeside();
				return;
			}
			const choice = await vscode.window.showInformationMessage(
				'Внешняя палитра свойств отключена настройкой «1c-agy-tools.ui.propertyPaletteMode».',
				'Открыть справа один раз',
				'Включить режим beside'
			);
			if (choice === 'Открыть справа один раз') {
				await propertyPaletteProvider.openBeside();
			} else if (choice === 'Включить режим beside') {
				await updatePropertyPaletteMode('beside');
				await propertyPaletteProvider.openBeside();
			}
		}),
		vscode.commands.registerCommand('1c-agy-tools.properties.openBeside', () => {
			void propertyPaletteProvider.openBeside();
		})
	);
	return propertyPaletteProvider;
}
