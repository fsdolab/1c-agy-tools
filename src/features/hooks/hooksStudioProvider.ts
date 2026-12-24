/**
 * Studio-редактор хуков команд (custom text editor для `.agt/hooks.json`).
 *
 * Использует внешний каркас Studio UI (`chromeAssets`, `saveBarHtml`) со строгим CSP
 * и синхронизирует тему через `onDidChangeAnyTheme` -> `agyThemeChanged`.
 *
 * @module features/hooks/hooksStudioProvider
 */

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import {
	HOOKS_WILDCARD,
	type HookPhase,
	type HooksModel,
	invalidateHooksCache,
	normalizeHooks,
	runHookPhaseDry,
	serializeHooks,
} from '../../shared/hooks/hooksEngine';
import { type CommandCatalogEntry, readCommandCatalog } from '../../shared/pipelineCommandCatalog';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	CHROME_LABELS,
	chromeAssets,
	registerFormPanel,
	saveBarHtml,
} from '../../shared/studio/studioPanelRegistry';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';

const log = logger.scope('hooks');

/** Идентификатор custom-редактора хуков. */
export const HOOKS_EDITOR_VIEW_TYPE = '1c-agy-tools.hooksEditor';

type HooksWebviewMessage =
	| { type: 'save'; data: HooksModel['hooks'] }
	| { type: 'pickCommand' }
	| { type: 'dryRun'; commandId: string; phase: HookPhase }
	| { type: 'error'; message: string }
	| { type: 'openJson' };

interface HooksEditorModel {
	hooks: HooksModel['hooks'];
	catalog: CommandCatalogEntry[];
	error?: string;
}

function projectRootForHooks(uri: vscode.Uri): string {
	return path.dirname(path.dirname(uri.fsPath));
}

/**
 * CustomTextEditorProvider для визуального редактора `.agt/hooks.json`.
 */
export class HooksStudioProvider implements vscode.CustomTextEditorProvider {
	private static readonly activePanels = new Set<vscode.WebviewPanel>();
	private static pendingCommandId: string | undefined;

	static revealCommand(commandId: string): void {
		if (HooksStudioProvider.activePanels.size === 0) {
			HooksStudioProvider.pendingCommandId = commandId;
			return;
		}
		for (const panel of HooksStudioProvider.activePanels) {
			void panel.webview.postMessage({ type: 'select', commandId });
		}
	}

	static register(extensionUri: vscode.Uri): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			HOOKS_EDITOR_VIEW_TYPE,
			new HooksStudioProvider(extensionUri),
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
		webviewPanel.webview.html = await renderHooksStudioHtml(webviewPanel.webview, this.extensionUri);

		const pushModel = (): void => {
			void webviewPanel.webview.postMessage({ type: 'model', model: this.createModel(document) });
		};
		const pushTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const docSub = vscode.workspace.onDidChangeTextDocument((event) => {
			if (event.document.uri.toString() === document.uri.toString()) {
				pushModel();
			}
		});
		const themeSub = onDidChangeAnyTheme((uiTheme) => pushTheme(uiTheme));

		HooksStudioProvider.activePanels.add(webviewPanel);
		registerFormPanel(webviewPanel);
		webviewPanel.onDidDispose(() => {
			HooksStudioProvider.activePanels.delete(webviewPanel);
			docSub.dispose();
			themeSub.dispose();
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: HooksWebviewMessage) => {
			if (message.type === 'save') {
				await this.saveDocument(document, message.data);
				invalidateHooksCache(projectRootForHooks(document.uri));
				void webviewPanel.webview.postMessage({ type: 'saved' });
				pushModel();
				await vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
				return;
			}
			if (message.type === 'dryRun') {
				const root = projectRootForHooks(document.uri);
				await document.save();
				invalidateHooksCache(root);
				const outcome = await runHookPhaseDry(root, message.commandId, message.phase);
				void webviewPanel.webview.postMessage({ type: 'dryRunResult', ...outcome });
				return;
			}
			if (message.type === 'pickCommand') {
				const pickedId = await pickHookCommand(this.createModel(document));
				if (pickedId !== undefined) {
					void webviewPanel.webview.postMessage({ type: 'addCommand', commandId: pickedId });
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

		pushTheme();
		pushModel();

		if (HooksStudioProvider.pendingCommandId !== undefined) {
			void webviewPanel.webview.postMessage({
				type: 'select',
				commandId: HooksStudioProvider.pendingCommandId,
			});
			HooksStudioProvider.pendingCommandId = undefined;
		}
	}

	private createModel(document: vscode.TextDocument): HooksEditorModel {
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

	private async saveDocument(document: vscode.TextDocument, hooks: HooksModel['hooks']): Promise<void> {
		const nextText = serializeHooks(normalizeHooks({ hooks }));
		if (nextText === document.getText()) {
			return;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), nextText);
		await vscode.workspace.applyEdit(edit);
		await document.save();
	}
}

async function pickHookCommand(model: HooksEditorModel): Promise<string | undefined> {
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

async function renderHooksStudioHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri
): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const assets = chromeAssets(webview, extensionUri);
	const cssUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'hooks-editor.css'))
		.toString();
	const jsUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'hooks-editor.js'))
		.toString();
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
