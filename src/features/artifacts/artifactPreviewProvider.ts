/**
 * Карточка бинарного файла 1С (custom editor для .cf, .cfe, .dt, .epf, .erf).
 *
 * Показывает вид файла, размер, дату изменения и нативные действия:
 * - «Сравнить с проектом» (`COMPARE_OPEN_COMMAND` для `.cf`/`.cfe`)
 * - «Загрузить в ИБ» (`pickInfobaseTargetForArtifact` + `loadConfigFromFile`/`restoreInfobaseFromDt`)
 * - «Распаковать в EDT» (`1cv8 DESIGNER /DumpConfigToFiles` + `convertSourcesWithEdt` для `.cf`/`.cfe`)
 * - «Показать в проводнике»
 *
 * @module artifactPreviewProvider
 */

import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { agyUiCssUri, agyUiThemeHtmlAttrs, onDidChangeAnyTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { COMPARE_OPEN_COMMAND, type CompareOpenArgs } from '../../shared/compareCommandContract';
import { PLATFORM_PATH_SETTING_TITLE } from '../../shared/platformBinary';
import { resolveProjectLayout } from '../../shared/projectLayout';
import { fillWebviewTemplate, loadWebviewTemplate } from '../../shared/webviewTemplate';
import { currentRoot } from '../../shared/workspaceProjects';
import { ensureWorkspaceTrusted } from '../../shared/workspaceTrust';
import { formatBytes } from '../clusters/presentation';
import { convertSourcesWithEdt } from '../edt/edtConvert';
import {
	loadConfigFromFile,
	pickInfobaseTargetForArtifact,
	pickWorkspaceProjectForIb,
	resolvePlatformBinaryForIb,
	restoreInfobaseFromDt,
	run1cv8WithVersionRetry,
	runNativeProcess,
} from '../ibases/infobaseNativeOps';
import { binaryArtifactKind } from './artifactKinds';

export const ARTIFACT_PREVIEW_VIEW_TYPE = '1c-agy-tools.artifactPreview';

type WebviewMessage =
	| { type: 'openCompare' }
	| { type: 'loadIntoIb' }
	| { type: 'unpackToEdt' }
	| { type: 'reveal' };

interface ArtifactCardModel {
	readonly fileName: string;
	readonly ext: string;
	readonly kindLabel: string;
	readonly lightIconUri: string;
	readonly darkIconUri: string;
	readonly exists: boolean;
	readonly rows: ReadonlyArray<{ label: string; value: string }>;
	readonly canCompare: boolean;
	readonly canLoadIntoIb: boolean;
	readonly canUnpackToEdt: boolean;
}

export class ArtifactPreviewProvider implements vscode.CustomReadonlyEditorProvider {
	private constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly extensionUri: vscode.Uri,
		private readonly iconsRoot: vscode.Uri
	) {}

	static register(context: vscode.ExtensionContext): vscode.Disposable {
		const iconsRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'metadata-tree-icons');
		return vscode.window.registerCustomEditorProvider(
			ARTIFACT_PREVIEW_VIEW_TYPE,
			new ArtifactPreviewProvider(context, context.extensionUri, iconsRoot),
			{ supportsMultipleEditorsPerDocument: true }
		);
	}

	openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => undefined };
	}

	async resolveCustomEditor(document: vscode.CustomDocument, webviewPanel: vscode.WebviewPanel): Promise<void> {
		const { uri } = document;
		const webview = webviewPanel.webview;
		webview.options = {
			enableScripts: true,
			localResourceRoots: [
				this.iconsRoot,
				vscode.Uri.joinPath(this.extensionUri, 'resources', 'webview'),
			],
		};

		const render = async (): Promise<void> => {
			const stat = await vscode.workspace.fs.stat(uri).then(
				(value) => value,
				() => undefined
			);
			webview.html = await buildHtml(this.extensionUri, webview, this.iconsRoot, uri, stat);
		};

		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), path.basename(uri.fsPath))
		);
		watcher.onDidChange(() => void render());
		watcher.onDidCreate(() => void render());
		watcher.onDidDelete(() => void render());
		const themeSubscription = onDidChangeAnyTheme((uiTheme) => {
			void webview.postMessage({ type: 'agyThemeChanged', uiTheme });
		});
		webviewPanel.onDidDispose(() => {
			watcher.dispose();
			themeSubscription.dispose();
		});

		webview.onDidReceiveMessage(async (message: WebviewMessage) => {
			if (!message || typeof message.type !== 'string') {
				return;
			}
			const ext = path.extname(uri.fsPath).toLowerCase();
			if (message.type === 'reveal') {
				await vscode.commands.executeCommand('revealInExplorer', uri);
				return;
			}
			if (message.type === 'openCompare') {
				if (ext !== '.cf' && ext !== '.cfe') {
					return;
				}
				const root = await pickWorkspaceProjectForIb(currentRoot());
				if (!root) {
					return;
				}
				const args: CompareOpenArgs = {
					mode: 'twoWay',
					main: {
						kind: 'workspaceProject',
						target: root,
						label: path.basename(root),
					},
					other: {
						kind: 'configFile',
						target: uri.fsPath,
						label: path.basename(uri.fsPath),
					},
				};
				await vscode.commands.executeCommand(COMPARE_OPEN_COMMAND, args);
				return;
			}
			if (message.type === 'loadIntoIb') {
				if (ext !== '.cf' && ext !== '.cfe' && ext !== '.dt') {
					return;
				}
				const entry = await pickInfobaseTargetForArtifact(currentRoot());
				if (!entry) {
					return;
				}
				if (ext === '.dt') {
					await restoreInfobaseFromDt(entry, this.context, { filePath: uri.fsPath });
				} else {
					await loadConfigFromFile(entry, this.context, { filePath: uri.fsPath });
				}
				return;
			}
			if (message.type === 'unpackToEdt') {
				if (ext !== '.cf' && ext !== '.cfe') {
					return;
				}
				await unpackArtifactToEdt(uri);
			}
		});

		await render();
	}
}

async function unpackArtifactToEdt(uri: vscode.Uri): Promise<void> {
	if (!ensureWorkspaceTrusted('распаковка файла в проект 1С:EDT')) {
		return;
	}
	const workspaceRoot = currentRoot();
	const bin1cv8 = resolvePlatformBinaryForIb('1cv8', undefined, workspaceRoot);
	if (!bin1cv8) {
		void vscode.window.showErrorMessage(
			`Не найден 1cv8. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
		);
		return;
	}

	const ext = path.extname(uri.fsPath).toLowerCase();
	const isCfe = ext === '.cfe';
	let extensionName: string | undefined;
	if (isCfe) {
		extensionName = (
			await vscode.window.showInputBox({
				title: 'Имя расширения',
				prompt: 'Укажите имя расширения для распаковки .cfe',
				value: path.basename(uri.fsPath, path.extname(uri.fsPath)),
			})
		)?.trim();
		if (!extensionName) {
			return;
		}
	}

	const pickedDir = await vscode.window.showOpenDialog({
		title: 'Выберите каталог назначения для проекта 1С:EDT',
		canSelectFolders: true,
		canSelectFiles: false,
		canSelectMany: false,
		openLabel: 'Распаковать в этот каталог',
		defaultUri: vscode.Uri.file(workspaceRoot ?? path.dirname(uri.fsPath)),
	});
	const targetBase = pickedDir?.[0]?.fsPath;
	if (!targetBase) {
		return;
	}
	const projectDirName = path.basename(uri.fsPath, path.extname(uri.fsPath)) || 'edt-project';
	const outputPath = path.join(targetBase, `${projectDirName}-edt`);

	let baseProjectDir: string | undefined;
	if (isCfe && workspaceRoot) {
		const layout = await resolveProjectLayout(workspaceRoot);
		if (layout.configuration?.format === 'edt') {
			baseProjectDir = path.resolve(workspaceRoot, layout.configuration.dir);
		}
	}

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-unpack-'));
	const tmpIbDir = path.join(tmpDir, 'ib');
	const xmlDir = path.join(tmpDir, 'xml');
	const createLog = path.join(tmpDir, 'create.log');
	const loadLog = path.join(tmpDir, 'load.log');
	const dumpLog = path.join(tmpDir, 'dump.log');

	try {
		await fs.mkdir(xmlDir, { recursive: true });
		await vscode.window.withProgress(
			{
				location: vscode.ProgressLocation.Notification,
				title: `Распаковка «${path.basename(uri.fsPath)}» в 1С:EDT`,
				cancellable: true,
			},
			async (progress, token) => {
				progress.report({ message: 'Создание временной файловой ИБ…' });
				const createRes = await runNativeProcess({
					binary: bin1cv8,
					args: [
						'CREATEINFOBASE',
						`File=${tmpIbDir}`,
						'/DisableStartupDialogs',
						'/DisableStartupMessages',
						'/Out',
						createLog,
					],
					token,
					outLogPath: createLog,
				});
				if (!createRes.ok) {
					void vscode.window.showErrorMessage(
						`Не удалось создать временную ИБ: ${createRes.output || `код ${createRes.exitCode}`}`
					);
					return;
				}

				progress.report({ message: 'Загрузка файла во временную ИБ…' });
				const loadArgs = [
					'DESIGNER',
					'/DisableStartupDialogs',
					'/DisableStartupMessages',
					'/DisableSplash',
					'/F',
					tmpIbDir,
					'/LoadCfg',
					uri.fsPath,
					...(isCfe && extensionName ? ['-Extension', extensionName] : []),
					'/Out',
					loadLog,
				];
				const loadRes = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args: loadArgs,
					token,
					outLogPath: loadLog,
					projectRoot: workspaceRoot,
				});
				if (!loadRes.ok) {
					void vscode.window.showErrorMessage(
						`Ошибка загрузки «${path.basename(uri.fsPath)}»: ${loadRes.output || `код ${loadRes.exitCode}`}`
					);
					return;
				}

				progress.report({ message: 'Выгрузка конфигурации в XML…' });
				const dumpArgs = [
					'DESIGNER',
					'/DisableStartupDialogs',
					'/DisableStartupMessages',
					'/DisableSplash',
					'/F',
					tmpIbDir,
					'/DumpConfigToFiles',
					xmlDir,
					...(isCfe && extensionName ? ['-Extension', extensionName] : []),
					'/Out',
					dumpLog,
				];
				const dumpRes = await run1cv8WithVersionRetry({
					binary: bin1cv8,
					args: dumpArgs,
					token,
					outLogPath: dumpLog,
					projectRoot: workspaceRoot,
				});
				if (!dumpRes.ok) {
					void vscode.window.showErrorMessage(
						`Ошибка выгрузки XML: ${dumpRes.output || `код ${dumpRes.exitCode}`}`
					);
					return;
				}

				progress.report({ message: 'Импорт XML в проект 1С:EDT…' });
				const edtRoot = workspaceRoot ?? targetBase;
				const edtRes = await convertSourcesWithEdt(
					edtRoot,
					{
						sourceDir: xmlDir,
						format: 'designer',
						outputPath,
						...(baseProjectDir ? { baseProjectDir } : {}),
					},
					true
				);
				if (edtRes.exitCode !== 0) {
					void vscode.window.showErrorMessage(
						`Ошибка импорта в 1С:EDT (код ${edtRes.exitCode}). Подробности в канале вывода.`
					);
					return;
				}
				void vscode.window.showInformationMessage(`Проект 1С:EDT создан: ${outputPath}`);
			}
		);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
	}
}

function escapeAttr(text: string): string {
	return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function resolveKindLabel(ext: string, kindLabel: string | undefined): string {
	if (kindLabel) {
		return kindLabel;
	}
	if (ext === '.dt') {
		return 'Выгрузка информационной базы (.dt)';
	}
	return 'Файл 1С';
}

/** HTML карточки: Studio Card, внешние стили/скрипты, строгий CSP с nonce. */
async function buildHtml(
	extensionUri: vscode.Uri,
	webview: vscode.Webview,
	iconsRoot: vscode.Uri,
	uri: vscode.Uri,
	stat: vscode.FileStat | undefined
): Promise<string> {
	const nonce = randomBytes(16).toString('base64');
	const ext = path.extname(uri.fsPath).toLowerCase();
	const kind = binaryArtifactKind(uri.fsPath);
	const iconUri = (theme: string[]): string =>
		kind?.icon ? webview.asWebviewUri(vscode.Uri.joinPath(iconsRoot, ...theme, kind.icon)).toString() : '';

	const rows: Array<{ label: string; value: string }> = stat
		? [
				{ label: 'Размер', value: formatBytes(String(stat.size)) },
				{ label: 'Изменён', value: new Date(stat.mtime).toLocaleString('ru-RU') },
				{ label: 'Путь', value: vscode.workspace.asRelativePath(uri, false) },
			]
		: [{ label: 'Путь', value: vscode.workspace.asRelativePath(uri, false) }];

	const isConfig = ext === '.cf' || ext === '.cfe';
	const isLoadable = isConfig || ext === '.dt';

	const model: ArtifactCardModel = {
		fileName: path.basename(uri.fsPath),
		ext,
		kindLabel: resolveKindLabel(ext, kind?.label),
		lightIconUri: iconUri([]),
		darkIconUri: iconUri(['dark']),
		exists: stat !== undefined,
		rows,
		canCompare: stat !== undefined && isConfig,
		canLoadIntoIb: stat !== undefined && isLoadable,
		canUnpackToEdt: stat !== undefined && isConfig,
	};

	const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'artifact-preview.css')).toString();
	const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'artifact-preview.js')).toString();
	const template = await loadWebviewTemplate(extensionUri, 'artifact-preview.html');

	return fillWebviewTemplate(template, {
		CSP_SOURCE: webview.cspSource,
		NONCE: nonce,
		AGY_UI_CSS_URI: agyUiCssUri(webview, extensionUri),
		AGY_UI_ATTRS: agyUiThemeHtmlAttrs(readAgyUiThemeConfig()),
		CSS_URI: cssUri,
		JS_URI: jsUri,
		MODEL_ATTR: escapeAttr(JSON.stringify(model)),
	});
}
