/**
 * Панель полиморфного редактора предопределённых элементов (`<predefined>` в `.mdo` и `Ext/Predefined.xml`).
 *
 * Поддерживает:
 * - дедупликацию открытых вкладок по пути файла предопределённых данных (`dataFilePath`);
 * - форматы 1C:EDT (`.mdo`, с точечной lossless-заменой `<predefined>`) и Конфигуратора (`Ext/Predefined.xml`);
 * - 4 вида метаданных: `Catalog`, `ChartOfCharacteristicTypes`, `ChartOfAccounts`, `ChartOfCalculationTypes`;
 * - сохранение по кнопке и по `Ctrl+S` через {@link registerFormPanel};
 * - отслеживание внешних изменений файла через {@link watchMetadataFile}.
 *
 * @module predefinedEditorPanel
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { agyUiCssUri, onDidChangeAgyUiTheme, readAgyUiThemeConfig } from '../../shared/agyUiTheme';
import { registerFormPanel } from '../editors/formPanels';
import {
	metadataFileVersion,
	notifyMetadataFilesChanged,
	watchMetadataFile,
	type MetadataFileWatch,
} from './metadataFileChanges';
import {
	parseConfiguratorObjectMeta,
	parseConfiguratorPredefinedXml,
	parseEdtMdoPredefined,
	PREDEFINED_KIND_LABELS_RU,
	resolvePredefinedFileTarget,
	serializeConfiguratorPredefinedXml,
	updateEdtMdoPredefined,
	validatePredefinedDocument,
	type PredefinedAccountType,
	type PredefinedDocument,
	type PredefinedExtDimensionEntry,
	type PredefinedItemDto,
	type PredefinedOwnerKind,
	type PredefinedOwnerMeta,
} from './predefinedSpec';

const log = logger.scope('metadata');

/** Входные параметры открытия редактора предопределённых элементов. */
export interface OpenPredefinedEditorInput {
	objectKind: PredefinedOwnerKind;
	objectName: string;
	objectDescriptorPath: string;
}

interface PredefinedEditorInitialData {
	objectKind: PredefinedOwnerKind;
	kindLabel: string;
	objectName: string;
	format: 'edt' | 'xml';
	metaFilePath: string;
	dataFilePath: string;
	document: PredefinedDocument;
}

interface PredefinedWebviewMessage {
	type?: string;
	items?: unknown;
}

const openPanelsByFile = new Map<string, vscode.WebviewPanel>();

function fileKey(filePath: string): string {
	const resolved = path.resolve(filePath);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizeAccountType(raw: unknown): PredefinedAccountType {
	if (raw === 'Passive' || raw === 'ActivePassive') {
		return raw;
	}
	return 'Active';
}

function sanitizeStringArray(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) {
		return undefined;
	}
	const list = raw
		.filter((item): item is string => typeof item === 'string')
		.map((item) => item.trim())
		.filter(Boolean);
	return list.length > 0 ? list : undefined;
}

function sanitizeExtDimensionTypes(raw: unknown): PredefinedExtDimensionEntry[] | undefined {
	if (!Array.isArray(raw)) {
		return undefined;
	}
	const result: PredefinedExtDimensionEntry[] = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object') {
			continue;
		}
		const rec = entry as Record<string, unknown>;
		const name = typeof rec.name === 'string' ? rec.name.trim() : '';
		if (!name) {
			continue;
		}
		const turnoversOnly = typeof rec.turnoversOnly === 'boolean' ? rec.turnoversOnly : undefined;
		const accountingFlags = sanitizeStringArray(rec.accountingFlags);
		result.push({
			name,
			...(turnoversOnly !== undefined ? { turnoversOnly } : {}),
			...(accountingFlags ? { accountingFlags } : {}),
		});
	}
	return result.length > 0 ? result : undefined;
}

function sanitizeIncomingItems(raw: unknown, kind: PredefinedOwnerKind): PredefinedItemDto[] | string {
	if (!Array.isArray(raw)) {
		return 'Некорректная структура списка предопределённых элементов.';
	}

	const convertList = (list: unknown[]): PredefinedItemDto[] => {
		const out: PredefinedItemDto[] = [];
		for (const entry of list) {
			if (!entry || typeof entry !== 'object') {
				continue;
			}
			const rec = entry as Record<string, unknown>;
			const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : randomUUID();
			const name = typeof rec.name === 'string' ? rec.name.trim() : '';
			const description = typeof rec.description === 'string' ? rec.description : '';
			const code = typeof rec.code === 'string' ? rec.code : '';
			const children = Array.isArray(rec.children) ? convertList(rec.children) : [];

			const dto: PredefinedItemDto = {
				id,
				name,
				description,
				code,
				children,
			};

			if (kind === 'Catalog') {
				if (typeof rec.isFolder === 'boolean') {
					dto.isFolder = rec.isFolder;
				}
			} else if (kind === 'ChartOfCharacteristicTypes') {
				if (typeof rec.isFolder === 'boolean') {
					dto.isFolder = rec.isFolder;
				}
				const types = sanitizeStringArray(rec.types);
				if (types) {
					dto.types = types;
				}
			} else if (kind === 'ChartOfAccounts') {
				dto.accountType = sanitizeAccountType(rec.accountType);
				dto.offBalance = Boolean(rec.offBalance);
				if (typeof rec.order === 'string') {
					dto.order = rec.order.trim();
				}
				const accountingFlags = sanitizeStringArray(rec.accountingFlags);
				if (accountingFlags) {
					dto.accountingFlags = accountingFlags;
				}
				const extDimensionTypes = sanitizeExtDimensionTypes(rec.extDimensionTypes);
				if (extDimensionTypes) {
					dto.extDimensionTypes = extDimensionTypes;
				}
			} else if (kind === 'ChartOfCalculationTypes') {
				if (typeof rec.actionPeriodIsBase === 'boolean') {
					dto.actionPeriodIsBase = rec.actionPeriodIsBase;
				}
				const base = sanitizeStringArray(rec.base);
				const leading = sanitizeStringArray(rec.leading);
				const displaced = sanitizeStringArray(rec.displaced);
				if (base) {
					dto.base = base;
				}
				if (leading) {
					dto.leading = leading;
				}
				if (displaced) {
					dto.displaced = displaced;
				}
			}

			out.push(dto);
		}
		return out;
	};

	return convertList(raw);
}

async function readPredefinedDocument(
	input: OpenPredefinedEditorInput,
	target: { format: 'edt' | 'xml'; metaFilePath: string; dataFilePath: string }
): Promise<PredefinedDocument> {
	if (target.format === 'edt') {
		const rawMdo = await fs.readFile(target.dataFilePath, 'utf8');
		return parseEdtMdoPredefined(rawMdo, input.objectKind, input.objectName);
	}

	let meta: PredefinedOwnerMeta;
	try {
		const rawObjXml = await fs.readFile(target.metaFilePath, 'utf8');
		meta = parseConfiguratorObjectMeta(rawObjXml, input.objectKind, input.objectName);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
			meta = {
				kind: input.objectKind,
				objectName: input.objectName,
				format: 'xml',
				codeLength: 9,
				codeType: 'String',
				codeAllowedLength: input.objectKind === 'ChartOfAccounts' ? 'Fixed' : 'Variable',
				descriptionLength: 25,
				checkUnique: input.objectKind !== 'ChartOfCalculationTypes',
				hierarchical: input.objectKind === 'ChartOfAccounts',
				...(input.objectKind === 'ChartOfAccounts' ? { hierarchyType: 'HierarchyOfItems' as const } : {}),
			};
		} else {
			throw error;
		}
	}

	let items: PredefinedItemDto[] = [];
	try {
		const rawPredefXml = await fs.readFile(target.dataFilePath, 'utf8');
		items = parseConfiguratorPredefinedXml(rawPredefXml, meta);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
			throw error;
		}
	}

	return { meta, items };
}

/**
 * Открывает полиморфную панель редактирования предопределённых элементов (`<predefined>` / `Ext/Predefined.xml`).
 */
export async function openPredefinedEditorPanel(
	context: vscode.ExtensionContext,
	input: OpenPredefinedEditorInput
): Promise<void> {
	const target = resolvePredefinedFileTarget(input.objectDescriptorPath);
	const key = fileKey(target.dataFilePath);
	const existingPanel = openPanelsByFile.get(key);
	if (existingPanel) {
		existingPanel.reveal(existingPanel.viewColumn ?? vscode.ViewColumn.Active);
		return;
	}

	let currentDoc: PredefinedDocument;
	try {
		currentDoc = await readPredefinedDocument(input, target);
	} catch (error) {
		const msg = error instanceof Error ? error.message : String(error);
		void vscode.window.showErrorMessage(`Не удалось прочитать предопределённые элементы: ${msg}`);
		return;
	}

	const knownVersion = await metadataFileVersion(target.dataFilePath);
	const kindLabel = PREDEFINED_KIND_LABELS_RU[input.objectKind];
	const initialData: PredefinedEditorInitialData = {
		objectKind: input.objectKind,
		kindLabel,
		objectName: currentDoc.meta.objectName || input.objectName,
		format: target.format,
		metaFilePath: target.metaFilePath,
		dataFilePath: target.dataFilePath,
		document: currentDoc,
	};

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		'1cPredefinedEditor',
		`Предопределённые: ${initialData.objectName}`,
		vscode.ViewColumn.Active,
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [webviewRoot],
		}
	);
	openPanelsByFile.set(key, panel);
	registerFormPanel(panel);

	const watcher: MetadataFileWatch = watchMetadataFile(target.dataFilePath, knownVersion);
	const watcherSubscription = watcher.onDidChange(() => {
		void panel.webview.postMessage({ type: 'externalChange' });
	});

	let messageSubscription: vscode.Disposable | undefined;
	const themeSubscription = onDidChangeAgyUiTheme((uiTheme) => {
		void panel.webview.postMessage({ type: 'agyThemeChanged', uiTheme });
	});
	panel.onDidDispose(() => {
		if (openPanelsByFile.get(key) === panel) {
			openPanelsByFile.delete(key);
		}
		themeSubscription.dispose();
		messageSubscription?.dispose();
		watcherSubscription.dispose();
		watcher.dispose();
	});

	panel.webview.html = await loadHtml(panel.webview, context.extensionUri, initialData);

	messageSubscription = panel.webview.onDidReceiveMessage(
		async (msg: PredefinedWebviewMessage) => {
			if (!msg || typeof msg !== 'object') {
				return;
			}
			if (msg.type === 'save') {
				const sanitizedItems = sanitizeIncomingItems(msg.items, input.objectKind);
				if (typeof sanitizedItems === 'string') {
					void panel.webview.postMessage({ type: 'saved', ok: false, error: sanitizedItems });
					return;
				}
				const issues = validatePredefinedDocument(sanitizedItems, currentDoc.meta);
				const errors = issues.filter((issue) => issue.severity === 'error');
				if (errors.length > 0) {
					void panel.webview.postMessage({
						type: 'saved',
						ok: false,
						error: errors[0].message,
						issues,
					});
					return;
				}

				try {
					await watcher.run(async () => {
						if (target.format === 'edt') {
							const latestMdo = await fs.readFile(target.dataFilePath, 'utf8');
							const updatedMdo = updateEdtMdoPredefined(latestMdo, sanitizedItems, currentDoc.meta);
							await fs.writeFile(target.dataFilePath, updatedMdo, 'utf8');
						} else {
							await fs.mkdir(path.dirname(target.dataFilePath), { recursive: true });
							const xmlOut = serializeConfiguratorPredefinedXml(sanitizedItems, currentDoc.meta);
							await fs.writeFile(target.dataFilePath, xmlOut, 'utf8');
						}
						await watcher.remember();
					});
					currentDoc = { meta: currentDoc.meta, items: sanitizedItems };
					notifyMetadataFilesChanged([target.dataFilePath]);
					void panel.webview.postMessage({
						type: 'saved',
						ok: true,
						document: currentDoc,
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					log.error(`Ошибка сохранения предопределённых элементов ${target.dataFilePath}: ${message}`);
					void panel.webview.postMessage({ type: 'saved', ok: false, error: message });
				}
				return;
			}
			if (msg.type === 'reload') {
				try {
					await watcher.remember();
					const reloaded = await readPredefinedDocument(input, target);
					currentDoc = reloaded;
					void panel.webview.postMessage({
						type: 'reloaded',
						ok: true,
						document: reloaded,
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					void panel.webview.postMessage({ type: 'reloaded', ok: false, error: message });
				}
			}
		}
	);
}

async function loadHtml(
	webview: vscode.Webview,
	extensionUri: vscode.Uri,
	initialData: PredefinedEditorInitialData
): Promise<string> {
	const templateUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'predefined-editor.html');
	const bytes = await vscode.workspace.fs.readFile(templateUri);
	const template = new TextDecoder('utf-8').decode(bytes);
	const agyCssUri = agyUiCssUri(webview, extensionUri);
	const uiTheme = readAgyUiThemeConfig();
	const baseCssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'metadata-object.css')
	);
	const cssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'predefined-editor.css')
	);
	const jsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'predefined-editor.js')
	);
	const nonce = randomUUID();
	const initialJson = JSON.stringify({ ...initialData, uiTheme }).replaceAll('<', String.raw`\u003c`);
	return template
		.replaceAll('{{CSP_SOURCE}}', () => webview.cspSource)
		.replaceAll('{{NONCE}}', () => nonce)
		.replaceAll('{{AGY_UI_CSS_URI}}', () => agyCssUri)
		.replaceAll('{{AGY_UI_STYLE}}', () => uiTheme.visualStyle)
		.replaceAll('{{AGY_UI_ACCENT}}', () => uiTheme.accentTheme)
		.replaceAll('{{BASE_CSS_URI}}', () => baseCssUri.toString())
		.replaceAll('{{CSS_URI}}', () => cssUri.toString())
		.replaceAll('{{JS_URI}}', () => jsUri.toString())
		.replaceAll('{{OBJECT_NAME}}', () => escapeHtml(initialData.objectName))
		.replaceAll('{{KIND_LABEL}}', () => escapeHtml(initialData.kindLabel))
		.replaceAll('{{FILE_PATH}}', () => escapeHtml(initialData.dataFilePath))
		.replaceAll('{{INITIAL_JSON}}', () => initialJson);
}

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');
}
