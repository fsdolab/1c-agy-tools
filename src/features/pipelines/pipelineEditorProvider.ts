/**
 * Визуальный редактор пайплайнов (custom editor поверх `.agt/pipelines.json`).
 *
 * Полотно с блоками и связями: блок - шаг (команда расширения, команда
 * оболочки, пауза), связь - переход по исходу шага. Блоки таскаются мышью,
 * связи тянутся от выходного порта к входному, ветка выбирается портом:
 * успех, ошибка, в любом случае. Слева палитра действий, справа свойства
 * выделенного блока.
 *
 * Файл остаётся источником истины: правки формы пишутся в документ целиком,
 * а изменения документа перерисовывают полотно. Во время прогона блоки
 * подсвечиваются по событиям выполнения.
 */

import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { readAgyUiThemeConfig, onDidChangeAnyTheme } from '../../shared/agyUiTheme';
import { CommandCatalogEntry, readCommandCatalog } from '../../shared/commandCatalog';
import { logger } from '../../shared/logger';
import { onPipelineRunEvent } from '../../shared/pipelines/pipelineEvents';
import { serializePipelines } from '../../shared/pipelines/pipelineFile';
import { normalizePipelines, Pipeline } from '../../shared/pipelines/pipelineTypes';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { runWithProject } from '../../shared/workspaceProjects';
import { registerFormPanel } from '../editors/formPanels';
import { chromeAssets, saveBarHtml, CHROME_LABELS } from '../editors/webviewChrome';

const log = logger.scope('pipelines');

export const PIPELINE_EDITOR_VIEW_TYPE = '1c-agy-tools.pipelineEditor';

/** Сообщения из формы в расширение */
type WebviewMessage =
	| { type: 'save'; data: Pipeline[] }
	| { type: 'run'; pipelineId: string }
	| { type: 'error'; message: string }
	| { type: 'openJson' };

/** Модель для формы */
interface EditorModel {
	pipelines: Pipeline[];
	catalog: CommandCatalogEntry[];
	/** Окружения проекта: из них выбирают у пайплайна и шага */
	environments: string[];
	error?: string;
}

/** Корень проекта файла `<корень>/.agt/pipelines.json` */
function projectRootOf(document: vscode.TextDocument): string {
	return path.dirname(path.dirname(document.uri.fsPath));
}

export class PipelineEditorProvider implements vscode.CustomTextEditorProvider {
	/** Открытые полотна: команда открытия просит выделить нужную цепочку */
	private static readonly panels = new Set<vscode.WebviewPanel>();

	/** Цепочка, которую нужно выделить, когда полотно откроется */
	private static pending: string | undefined;

	static revealPipeline(pipelineId: string): void {
		if (PipelineEditorProvider.panels.size === 0) {
			PipelineEditorProvider.pending = pipelineId;
			return;
		}
		for (const panel of PipelineEditorProvider.panels) {
			void panel.webview.postMessage({ type: 'select', pipelineId });
		}
	}

	static register(extensionUri: vscode.Uri): vscode.Disposable {
		return vscode.window.registerCustomEditorProvider(
			PIPELINE_EDITOR_VIEW_TYPE,
			new PipelineEditorProvider(extensionUri),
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
		const root = projectRootOf(document);

		const post = (): void => {
			void webviewPanel.webview.postMessage({ type: 'model', model: this.buildModel(document) });
		};
		const postTheme = (uiTheme = readAgyUiThemeConfig()): void => {
			void webviewPanel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		};

		const launchFiles = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(root, '{.env,.env.*,.agt/infobase-links.json}')
		);
		const subscriptions = [
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.toString() === document.uri.toString()) {
					post();
				}
			}),
			onPipelineRunEvent((event) => {
				void webviewPanel.webview.postMessage({ type: 'run', event });
			}),
			onDidChangeAnyTheme((uiTheme) => postTheme(uiTheme)),
			launchFiles,
			launchFiles.onDidCreate(post),
			launchFiles.onDidDelete(post),
		];
		PipelineEditorProvider.panels.add(webviewPanel);
		registerFormPanel(webviewPanel);
		webviewPanel.onDidDispose(() => {
			PipelineEditorProvider.panels.delete(webviewPanel);
			subscriptions.forEach((item) => item.dispose());
		});

		webviewPanel.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
			if (message.type === 'save') {
				await this.save(document, message.data);
				void webviewPanel.webview.postMessage({ type: 'saved' });
				post();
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

		postTheme();
		post();

		if (PipelineEditorProvider.pending !== undefined) {
			void webviewPanel.webview.postMessage({ type: 'select', pipelineId: PipelineEditorProvider.pending });
			PipelineEditorProvider.pending = undefined;
		}
	}

	private buildModel(document: vscode.TextDocument): EditorModel {
		const runtime = ProjectRuntimeContext.getInstance();
		const base = runtime.runWithProjectRoot(projectRootOf(document), () => ({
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

	private async save(document: vscode.TextDocument, pipelines: Pipeline[]): Promise<void> {
		const next = serializePipelines(normalizePipelines({ pipelines }));
		if (next === document.getText()) {
			return;
		}
		const edit = new vscode.WorkspaceEdit();
		edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), next);
		await vscode.workspace.applyEdit(edit);
		await document.save();
	}
}

/** HTML редактора: внешние стили и скрипты Studio UI со строгим CSP. */
async function buildHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const assets = chromeAssets(webview, extensionUri);
	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'pipeline-editor.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'pipeline-editor.js')).toString();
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
