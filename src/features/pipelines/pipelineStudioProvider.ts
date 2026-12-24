/**
 * Studio-редактор графа пайплайнов (custom text editor для `.agt/pipelines.json`).
 *
 * Использует внешний каркас Studio UI (`chromeAssets`, `saveBarHtml`) со строгим CSP,
 * синхронизирует темы через `onDidChangeAnyTheme` -> `agyThemeChanged` и подсвечивает
 * шаги по событиям `onPipelineRunEvent`.
 *
 * @module features/pipelines/pipelineStudioProvider
 */

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { type CommandCatalogEntry, readCommandCatalog } from '../../shared/pipelineCommandCatalog';
import {
	normalizePipelines,
	onPipelineRunEvent,
	type Pipeline,
	serializePipelines,
} from '../../shared/pipelines/pipelineEngine';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { logger } from '../../shared/runtime/structuredLogger';
import {
	CHROME_LABELS,
	chromeAssets,
	registerFormPanel,
	saveBarHtml,
} from '../../shared/studio/studioPanelRegistry';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/studio/webviewTemplate';
import { runWithProject } from '../../shared/workspace/activeProjectState';

const log = logger.scope('pipelines');

/** Идентификатор custom-редактора пайплайнов. */
export const PIPELINE_EDITOR_VIEW_TYPE = '1c-agy-tools.pipelineEditor';

type StudioWebviewMessage =
	| { type: 'save'; data: Pipeline[] }
	| { type: 'run'; pipelineId: string }
	| { type: 'error'; message: string }
	| { type: 'openJson' };

interface StudioEditorModel {
	pipelines: Pipeline[];
	catalog: CommandCatalogEntry[];
	environments: string[];
	error?: string;
}

function projectRootForDocument(document: vscode.TextDocument): string {
	return path.dirname(path.dirname(document.uri.fsPath));
}

/**
 * CustomTextEditorProvider для визуального редактора `.agt/pipelines.json`.
 */
export class PipelineStudioProvider implements vscode.CustomTextEditorProvider {
	private static readonly activePanels = new Set<vscode.WebviewPanel>();
	private static pendingSelection: string | undefined;

	static revealPipeline(pipelineId: string): void {
		if (PipelineStudioProvider.activePanels.size === 0) {
			PipelineStudioProvider.pendingSelection = pipelineId;
			return;
		}
		for (const panel of PipelineStudioProvider.activePanels) {
			void panel.webview.postMessage({ type: 'select', pipelineId });
		}
	}

	static register(extensionUri: vscode.Uri): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			PIPELINE_EDITOR_VIEW_TYPE,
			new PipelineStudioProvider(extensionUri),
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
		webviewPanel.webview.html = await renderPipelineStudioHtml(webviewPanel.webview, this.extensionUri);

		const root = projectRootForDocument(document);
		const pushModel = (): void => {
			void webviewPanel.webview.postMessage({ type: 'model', model: this.createModel(document) });
		};
		const pushTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const envWatcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(root, '{.env,.env.*,.agt/infobase-links.json}')
		);
		const disposables: Array<{ dispose(): void }> = [
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.toString() === document.uri.toString()) {
					pushModel();
				}
			}),
			onPipelineRunEvent((event) => {
				void webviewPanel.webview.postMessage({ type: 'run', event });
			}),
			onDidChangeAnyTheme((uiTheme) => pushTheme(uiTheme)),
			envWatcher,
			envWatcher.onDidCreate(pushModel),
			envWatcher.onDidDelete(pushModel),
		];

		PipelineStudioProvider.activePanels.add(webviewPanel);
		registerFormPanel(webviewPanel);
		webviewPanel.onDidDispose(() => {
			PipelineStudioProvider.activePanels.delete(webviewPanel);
			for (const item of disposables) {
				item.dispose();
			}
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: StudioWebviewMessage) => {
			if (message.type === 'save') {
				await this.saveDocument(document, message.data);
				void webviewPanel.webview.postMessage({ type: 'saved' });
				pushModel();
				await vscode.commands.executeCommand('1c-agy-tools.tools.refresh', { silent: true });
				return;
			}
			if (message.type === 'run') {
				await runWithProject(root, () =>
					vscode.commands.executeCommand('1c-agy-tools.pipelines.run', {
						pipeline: message.pipelineId,
					})
				);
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

		if (PipelineStudioProvider.pendingSelection !== undefined) {
			void webviewPanel.webview.postMessage({
				type: 'select',
				pipelineId: PipelineStudioProvider.pendingSelection,
			});
			PipelineStudioProvider.pendingSelection = undefined;
		}
	}

	private createModel(document: vscode.TextDocument): StudioEditorModel {
		const runtime = ProjectRuntimeContext.getInstance();
		const base = runtime.runWithProjectRoot(projectRootForDocument(document), () => ({
			catalog: readCommandCatalog(),
			environments: runtime.discoverEnvironments().map(({ id }) => id),
		}));
		const text = document.getText().trim();
		if (text === '') {
			return { ...base, pipelines: [] };
		}
		try {
			return { ...base, pipelines: normalizePipelines(JSON.parse(text)) };
		} catch (error) {
			return {
				...base,
				pipelines: [],
				error: `Файл не разбирается как JSON: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
	}

	private async saveDocument(document: vscode.TextDocument, pipelines: Pipeline[]): Promise<void> {
		const nextText = serializePipelines(normalizePipelines({ pipelines }));
		if (nextText === document.getText()) {
			return;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), nextText);
		await vscode.workspace.applyEdit(edit);
		await document.save();
	}
}

async function renderPipelineStudioHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri
): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const assets = chromeAssets(webview, extensionUri);
	const cssUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'pipeline-editor.css'))
		.toString();
	const jsUri = webview
		.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'pipeline-editor.js'))
		.toString();
	const template = await loadWebviewTemplate(extensionUri, 'pipeline-editor.html');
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
