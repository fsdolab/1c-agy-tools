/**
 * Редактор хуков команд (custom editor поверх `.agt/hooks.json`).
 *
 * Слева команды, у которых заданы хуки, справа три раздела шагов: до команды,
 * после команды и при ошибке.
 */

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { CommandCatalogEntry, readCommandCatalog } from '../../shared/commandCatalog';
import { invalidateHooksCache, runHookPhaseDry } from '../../shared/commandHooks';
import {
	HOOKS_WILDCARD,
	HooksModel,
	normalizeHooks,
	serializeHooks,
} from '../../shared/hooks/hooksModel';
import { logger } from '../../shared/logger';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { registerFormPanel } from '../editors/formPanels';
import { chromeAssets, saveBarHtml, CHROME_LABELS } from '../editors/webviewChrome';

const log = logger.scope('hooks');

export const HOOKS_EDITOR_VIEW_TYPE = '1c-agy-tools.hooksEditor';

/** Корень проекта файла хуков: `<корень>/.agt/hooks.json`. */
function hooksProjectRoot(uri: vscode.Uri): string {
	return path.dirname(path.dirname(uri.fsPath));
}

/** Сообщения из формы в расширение */
type WebviewMessage =
	| { type: 'save'; data: HooksModel['hooks'] }
	| { type: 'pickCommand' }
	| { type: 'dryRun'; commandId: string; phase: 'pre' | 'post' | 'onError' }
	| { type: 'error'; message: string }
	| { type: 'openJson' };

/** Модель для формы */
interface EditorModel {
	hooks: HooksModel['hooks'];
	catalog: CommandCatalogEntry[];
	error?: string;
}

export class HooksEditorProvider implements vscode.CustomTextEditorProvider {
	private static readonly panels = new Set<vscode.WebviewPanel>();
	private static pending: string | undefined;

	static revealCommand(commandId: string): void {
		if (HooksEditorProvider.panels.size === 0) {
			HooksEditorProvider.pending = commandId;
			return;
		}
		for (const panel of HooksEditorProvider.panels) {
			void panel.webview.postMessage({ type: 'select', commandId });
		}
	}

	static register(extensionUri: vscode.Uri): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			HOOKS_EDITOR_VIEW_TYPE,
			new HooksEditorProvider(extensionUri),
			{ webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: false }
		);
	}

	constructor(private readonly extensionUri: vscode.Uri) {}

	async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel
	): Promise<void> {
		webviewPanel.webview.options = {
			enableScripts: true,
			localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview')],
		};
		webviewPanel.webview.html = await buildHtml(webviewPanel.webview, this.extensionUri);

		const post = (): void => {
			void webviewPanel.webview.postMessage({ type: 'model', model: this.buildModel(document) });
		};
		const postTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const subscription = vscode.workspace.onDidChangeTextDocument((event) => {
			if (event.document.uri.toString() === document.uri.toString()) {
				post();
			}
		});
		const themeSubscription = onDidChangeAnyTheme((uiTheme) => postTheme(uiTheme));
		HooksEditorProvider.panels.add(webviewPanel);
		registerFormPanel(webviewPanel);
		webviewPanel.onDidDispose(() => {
			HooksEditorProvider.panels.delete(webviewPanel);
			subscription.dispose();
			themeSubscription.dispose();
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
			if (message.type === 'save') {
				await this.save(document, message.data);
				invalidateHooksCache(hooksProjectRoot(document.uri));
				void webviewPanel.webview.postMessage({ type: 'saved' });
				post();
				await vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
				return;
			}
			if (message.type === 'dryRun') {
				const root = hooksProjectRoot(document.uri);
				await document.save();
				invalidateHooksCache(root);
				const result = await runHookPhaseDry(root, message.commandId, message.phase);
				void webviewPanel.webview.postMessage({ type: 'dryRunResult', ...result });
				return;
			}
			if (message.type === 'pickCommand') {
				const commandId = await pickCommand(this.buildModel(document));
				if (commandId !== undefined) {
					void webviewPanel.webview.postMessage({ type: 'addCommand', commandId });
				}
				return;
			}
			if (message.type === 'error') {
				log.error(`Ошибка формы редактора: ${message.message}`);
				return;
			}
			if (message.type === 'openJson') {
				await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
			}
		});

		postTheme();
		post();

		if (HooksEditorProvider.pending !== undefined) {
			void webviewPanel.webview.postMessage({ type: 'select', commandId: HooksEditorProvider.pending });
			HooksEditorProvider.pending = undefined;
		}
	}

	private buildModel(document: vscode.TextDocument): EditorModel {
		const catalog = readCommandCatalog();
		const text = document.getText().trim();
		if (text === '') {
			return { hooks: {}, catalog };
		}
		try {
			return { hooks: normalizeHooks(JSON.parse(text)).hooks, catalog };
		} catch (error) {
			return {
				hooks: {},
				catalog,
				error: `Файл не разбирается как JSON: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	private async save(document: vscode.TextDocument, hooks: HooksModel['hooks']): Promise<void> {
		const next = serializeHooks(normalizeHooks({ hooks }));
		if (next === document.getText()) {
			return;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), next);
		await vscode.workspace.applyEdit(edit);
		await document.save();
	}
}

async function pickCommand(model: EditorModel): Promise<string | undefined> {
	const items: Array<vscode.QuickPickItem & { id: string }> = [
		{
			id: HOOKS_WILDCARD,
			label: 'Все команды',
			description: HOOKS_WILDCARD,
			detail: 'Шаги выполняются вокруг каждой команды расширения',
		},
		...model.catalog
			.filter((entry) => model.hooks[entry.id] === undefined)
			.map((entry) => ({
				id: entry.id,
				label: entry.title ?? entry.id,
				description: entry.category,
				detail: entry.id,
			})),
	];
	const picked = await vscode.window.showQuickPick(items, {
		title: 'Хуки команды',
		placeHolder: 'Выберите команду расширения',
		matchOnDetail: true,
	});
	return picked?.id;
}

/** HTML формы: внешние стили и скрипты Studio UI со строгим CSP. */
async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const assets = chromeAssets(webview, extensionUri);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'hooks-editor.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'hooks-editor.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'hooks-editor.html');
	return fillWebviewTemplate(template, {
		CSP_SOURCE: assets.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: assets.agyUiCssUri,
		AGY_UI_ATTRS: assets.agyUiAttrs,
		CHROME_CSS_URI: assets.chromeCssUri,
		CHROME_JS_URI: assets.chromeJsUri,
		CSS_URI: cssUri,
		JS_URI: jsUri,
		JSON_LABEL: CHROME_LABELS.json,
		ADD_LABEL: CHROME_LABELS.add,
		SAVE_BAR: saveBarHtml(),
	});
}
