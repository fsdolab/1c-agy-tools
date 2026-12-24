/**
 * Clean-room регистрация команд навигации, открытия редакторов/модулей и отбора метаданных (`0 sync_fs`).
 *
 * @module metadataNavigationCommands
 */

import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { logger } from '../../shared/runtime/structuredLogger';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import {
	currentRoot,
	projectByRoot,
	projectDisplayName,
	projectOf,
} from '../../shared/workspace/activeProjectState';
import {
	configurationModuleFile,
	formContentFileOf,
	formDescriptorFileOf,
	formModuleFileOf,
	formModuleNextTo,
	formatOfFile,
	objectDirectoryOf,
	templateContentFileOf,
} from '../../shared/workspace/metadataPaths';
import { openSpreadsheetPanel } from '../spreadsheet/spreadsheetStudioPanel';
import { classifyTemplateContent, findTemplateContent } from '../spreadsheet/spreadsheetTemplateCatalog';
import { findBslQueryResultBlocks, isQueryStringLiteralAt } from './bslQueryWizard';
import { openDcsEditorPanel } from './dcsStudioPanel';
import { resolveDcsTemplatePath } from './edtDcsModel';
import { resolveEdtTemplateDir } from './edtMdoMutator';
import { readEdtObjectStructure } from './edtMdoParser';
import { mdObjectKindLabel } from './edtObjectRegistry';
import { computeSubsystemFilter, findSubsystemByName, loadSubsystemTrees } from './edtSubsystemFilter';
import type { ErScope } from './erModel';
import { openErCanvasPanel } from './erStudioPanel';
import { openFormViewer } from './formStudioPanel';
import {
	MetadataErrorTreeItem,
	MetadataLeafTreeItem,
	MetadataNoticeTreeItem,
	MetadataObjectNodeTreeItem,
	MetadataSourceTreeItem,
	defaultMetadataLeafOpenCommand,
	isMetadataCommonForm,
	metadataCommandConfiguration,
	objectModuleFilePath,
	objectModuleKindsForType,
	type MetadataNavigatorController,
	type ObjectModuleKind,
} from './metadataNavigatorController';
import type { MetadataNavigatorViewProvider } from './metadataNavigatorView';
import { METADATA_NAVIGATOR_VIEW_ID } from './metadataNavigatorView';
import { ensureBslModuleFile } from './metadataTemplateGenerators';
import { openPredefinedEditorPanel } from './predefinedEditorPanel';
import { isPredefinedSupportedKind } from './predefinedSpec';
import { openBslQueryBuilderPanel } from './queryBuilderPanel';
import { openRoleRightsPanel } from './roleRightsPanel';
import {
	openConfigurationEditor,
	openExternalArtifactEditor,
	openObjectEditor,
	openSourcePropertiesEditor,
	type StudioSelectChildTarget,
} from './studioObjectEditorPanel';

export const CLI_ERR_PREVIEW = 500;
export const EDT_ONLY_MESSAGE = 'Операция поддерживается только в формате 1C:EDT (.mdo).';
export const EDT_ONLY_PROPERTIES_MESSAGE =
	'100% 1C:EDT-first: редактирование свойств поддерживается только в формате 1C:EDT (.mdo).';

export type MetadataCommandHandler = Parameters<typeof vscode.commands.registerCommand>[1];

export interface MetadataCommandDeps {
	readonly context: vscode.ExtensionContext;
	readonly metadataTreeProvider: MetadataNavigatorController;
	readonly metadataNavigatorProvider?: MetadataNavigatorViewProvider;
	readonly registerMetadataCommand: (id: string, handler: MetadataCommandHandler) => vscode.Disposable;
	readonly runMetadataMutation: <T>(fn: () => Promise<T>) => Promise<T>;
	readonly getActiveMetadataSelection: (item?: vscode.TreeItem) => vscode.TreeItem | undefined;
}

interface ObjectChildrenDto {
	forms?: { name?: string; formType?: string; contentFile?: string }[];
}

export async function pathExistsAsync(targetPath: string): Promise<boolean> {
	try {
		await fs.access(targetPath);
		return true;
	} catch {
		return false;
	}
}

export async function isDirectoryAsync(targetPath: string): Promise<boolean> {
	try {
		return (await fs.stat(targetPath)).isDirectory();
	} catch {
		return false;
	}
}

export async function openTextFile(pathToOpen: string): Promise<void> {
	const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(pathToOpen));
	await vscode.window.showTextDocument(doc, { preview: false });
}

export async function openOrCreateModuleFile(modulePath: string): Promise<void> {
	try {
		const state = await ensureBslModuleFile(modulePath);
		if (state === 'binary') {
			void vscode.window.showInformationMessage(
				`Модуль защищён паролем и хранится двоичным: ${path.basename(modulePath, '.bsl')}.bin`
			);
			return;
		}
		await openTextFile(modulePath);
		if (state === 'created') {
			notifyQuiet(`Создан пустой модуль: ${path.basename(modulePath)}`);
		}
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		void vscode.window.showErrorMessage(`Не удалось открыть модуль: ${msg}`);
	}
}

export function resolveSelectedMetadataLeaf(
	deps: MetadataCommandDeps,
	item?: MetadataLeafTreeItem
): MetadataLeafTreeItem | undefined {
	if (item instanceof MetadataLeafTreeItem) {
		return item;
	}
	const selected = deps.getActiveMetadataSelection();
	return selected instanceof MetadataLeafTreeItem ? selected : undefined;
}

export function resolveSelectedMetadataSource(
	deps: MetadataCommandDeps,
	item?: MetadataSourceTreeItem
): MetadataSourceTreeItem | undefined {
	if (item instanceof MetadataSourceTreeItem) {
		return item;
	}
	const selected = deps.getActiveMetadataSelection();
	return selected instanceof MetadataSourceTreeItem ? selected : undefined;
}

export function resolveCfPathsFromMetadataTree(
	deps: MetadataCommandDeps,
	commandArgs: readonly unknown[] = []
): { cfgPath: string; cfRoot: string } | undefined {
	const fromTree = metadataCommandConfiguration(commandArgs, deps.getActiveMetadataSelection());
	if (fromTree) {
		return fromTree;
	}
	const cfgPath = deps.metadataTreeProvider.configurationXml;
	const cfRoot = deps.metadataTreeProvider.resolveCfRoot();
	if (cfgPath && cfRoot) {
		return { cfgPath, cfRoot };
	}
	return undefined;
}

async function resolveFirstXmlInDir(dir: string): Promise<string | undefined> {
	try {
		const entries = await fs.readdir(dir, { withFileTypes: true });
		const files = entries
			.filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b, 'ru'))
			.map((name) => path.join(dir, name));
		if (files.length > 0) {
			return files[0];
		}
		const dirs = entries
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.sort((a, b) => a.localeCompare(b, 'ru'));
		for (const subdir of dirs) {
			const nested = await resolveFirstXmlInDir(path.join(dir, subdir));
			if (nested) {
				return nested;
			}
		}
		return undefined;
	} catch {
		return undefined;
	}
}

async function resolveModulePathForSource(
	source: MetadataSourceTreeItem,
	moduleFileName: string
): Promise<string | undefined> {
	if (!source.metadataRootAbs) {
		return undefined;
	}
	const format = source.configurationXmlAbs ? formatOfFile(source.configurationXmlAbs) : 'designer';
	const exact = configurationModuleFile(source.metadataRootAbs, format, moduleFileName);
	return (await pathExistsAsync(exact)) ? exact : undefined;
}

async function listExternalArtifactXmlFromSource(
	source: MetadataSourceTreeItem
): Promise<Array<{ name: string; xmlPath: string; objectType: 'ExternalReport' | 'ExternalDataProcessor' }>> {
	if (!source.metadataRootAbs) {
		return [];
	}
	let entries: Dirent[];
	try {
		entries = await fs.readdir(source.metadataRootAbs, { withFileTypes: true });
	} catch {
		return [];
	}
	const dirs = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort((a, b) => a.localeCompare(b, 'ru'));
	const objectType: 'ExternalReport' | 'ExternalDataProcessor' =
		source.sourceKind === 'externalErf' ? 'ExternalReport' : 'ExternalDataProcessor';
	const out: Array<{ name: string; xmlPath: string; objectType: 'ExternalReport' | 'ExternalDataProcessor' }> = [];
	for (const dirName of dirs) {
		const dirPath = path.join(source.metadataRootAbs, dirName);
		let files: Dirent[];
		try {
			files = await fs.readdir(dirPath, { withFileTypes: true });
		} catch {
			continue;
		}
		const xml = files
			.filter((file) => file.isFile() && file.name.toLowerCase().endsWith('.xml'))
			.map((file) => file.name)
			.sort((a, b) => a.localeCompare(b, 'ru'))[0];
		if (xml) {
			out.push({
				name: path.basename(xml, '.xml'),
				xmlPath: path.join(dirPath, xml),
				objectType,
			});
		}
	}
	return out;
}

async function detectEdtSrcAsync(rootAbs: string | undefined): Promise<string | undefined> {
	if (!rootAbs) {
		return undefined;
	}
	const maybeSrc = path.join(rootAbs, 'src');
	if (await pathExistsAsync(path.join(maybeSrc, 'Configuration', 'Configuration.mdo'))) {
		return maybeSrc;
	}
	if (await pathExistsAsync(path.join(rootAbs, 'Configuration', 'Configuration.mdo'))) {
		return rootAbs;
	}
	return undefined;
}

function buildErScope(params: {
	kind: ErScope['kind'];
	label: string;
	seeds: readonly string[];
	hops?: number;
}): ErScope {
	return {
		kind: params.kind,
		label: params.label,
		seeds: params.seeds,
		hops: params.hops ?? (params.kind === 'selection' ? 0 : 1),
		objectTypes: [],
		relationKinds: null,
	};
}

/** Регистрирует все команды навигации, открытия форм/модулей/свойств/СКД/ER и BSL-провайдеры. */
export function registerMetadataNavigationCommands(deps: MetadataCommandDeps): vscode.Disposable[] {
	const {
		context,
		metadataTreeProvider,
		metadataNavigatorProvider,
		registerMetadataCommand,
		getActiveMetadataSelection,
	} = deps;

	async function revealMetadataObjectInTree(uri: vscode.Uri | undefined): Promise<void> {
		if (!uri || uri.scheme !== 'file') {
			void vscode.window.showInformationMessage('Нет открытого файла, для которого искать объект метаданных.');
			return;
		}
		if (!metadataTreeProvider.getCachedTree()) {
			await metadataTreeProvider.refresh();
		}
		const location = await metadataTreeProvider.locateFile(uri.fsPath, projectOf(uri));
		if (location && 'otherProject' in location) {
			const project = projectByRoot(location.otherProject);
			void vscode.window.showInformationMessage(
				`Файл относится к проекту ${project ? projectDisplayName(project) : location.otherProject}, а дерево метаданных показывает текущий проект.`
			);
			return;
		}
		if (!location) {
			void vscode.window.showInformationMessage(
				`Объект метаданных для файла не найден: ${path.basename(uri.fsPath)}`
			);
			return;
		}
		const leaf = location.node;
		if (metadataTreeProvider.isHiddenByFilter(leaf)) {
			const reset = 'Сбросить отбор';
			const answer = await vscode.window.showWarningMessage(
				'Объект скрыт поиском или отбором по подсистемам, поэтому в дереве его не видно.',
				reset
			);
			if (answer !== reset) {
				return;
			}
			metadataNavigatorProvider?.resetFilters();
		}
		if (metadataNavigatorProvider) {
			await vscode.commands.executeCommand(`${METADATA_NAVIGATOR_VIEW_ID}.focus`);
			await metadataNavigatorProvider.revealItem(leaf);
		}
	}

	async function openFormViewerForXml(
		formXml: string,
		moduleFsPath: string,
		title: string,
		owner: { metadataRootAbs?: string; configurationXmlAbs?: string; resourceUri: vscode.Uri }
	): Promise<void> {
		await openFormViewer(context, {
			formXmlFsPath: formXml,
			moduleFsPath,
			title,
			cwd: owner.metadataRootAbs ?? path.dirname(owner.resourceUri.fsPath),
			cfgPath: owner.configurationXmlAbs,
		});
	}

	async function openCommonFormFromLeaf(node: MetadataLeafTreeItem): Promise<void> {
		if (!node.resourceUri) {
			void vscode.window.showErrorMessage('Не удалось открыть форму.');
			return;
		}
		const formXml = formContentFileOf(node.resourceUri.fsPath);
		if (!(await pathExistsAsync(formXml))) {
			void vscode.window.showErrorMessage(`Не найден файл формы: ${formXml}`);
			return;
		}
		await openFormViewerForXml(formXml, formModuleNextTo(formXml), node.name, {
			metadataRootAbs: node.metadataRootAbs,
			configurationXmlAbs: node.configurationXmlAbs,
			resourceUri: node.resourceUri,
		});
	}

	async function openObjectPropertiesTab(node: MetadataLeafTreeItem, initialTabId?: string): Promise<void> {
		if (!node.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return;
		}
		if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(
				`100% 1C:EDT-first: редактирование свойств объекта поддерживается только в формате 1C:EDT (.mdo): ${path.basename(node.resourceUri.fsPath)}`
			);
			return;
		}
		await openObjectEditor(context, {
			mdoPath: node.resourceUri.fsPath,
			section: initialTabId,
			objectType: node.objectType,
			title: `${mdObjectKindLabel(node.objectType) ?? node.objectType}: ${node.name}`,
		});
	}

	async function openObjectModuleOfKind(
		item: MetadataLeafTreeItem | undefined,
		kind: ObjectModuleKind
	): Promise<void> {
		const node = resolveSelectedMetadataLeaf(deps, item);
		if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
			void vscode.window.showInformationMessage('Выберите объект метаданных в дереве.');
			return;
		}
		if (!objectModuleKindsForType(node.objectType).includes(kind)) {
			void vscode.window.showInformationMessage(`У объекта «${node.name}» нет такого модуля.`);
			return;
		}
		await openOrCreateModuleFile(objectModuleFilePath(node.resourceUri.fsPath, kind));
	}

	async function openExternalArtifactPropertiesEditor(objectXmlPath: string): Promise<void> {
		if (formatOfFile(objectXmlPath) !== 'edt') {
			void vscode.window.showWarningMessage(
				`100% 1C:EDT-first: редактирование свойств внешнего файла поддерживается только в формате 1C:EDT (.mdo): ${path.basename(objectXmlPath)}`
			);
			return;
		}
		await openExternalArtifactEditor(context, { mdoPath: objectXmlPath });
	}

	async function readObjectStructure(objectXml: string): Promise<ObjectChildrenDto | undefined> {
		if (formatOfFile(objectXml) !== 'edt') {
			return undefined;
		}
		try {
			return readEdtObjectStructure(objectXml) as unknown as ObjectChildrenDto;
		} catch {
			return undefined;
		}
	}

	return [
		registerMetadataCommand(
			'1c-agy-tools.metadata.er.openForObject',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(deps, item);
				if (!(node instanceof MetadataLeafTreeItem)) {
					void vscode.window.showInformationMessage('Выберите объект метаданных.');
					return;
				}
				const workspaceRoot = currentRoot();
				if (!workspaceRoot) {
					void vscode.window.showInformationMessage('Откройте папку проекта.');
					return;
				}
				try {
					await openErCanvasPanel({
						context,
						workspaceRoot,
						initialScope: buildErScope({
							kind: 'selection',
							label: `${node.objectType}.${node.name}`,
							seeds: [`${node.objectType}.${node.name}`],
							hops: 1,
						}),
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					void vscode.window.showErrorMessage(message.slice(0, CLI_ERR_PREVIEW));
				}
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.er.openCanvas', async () => {
			const workspaceRoot = currentRoot();
			if (!workspaceRoot) {
				void vscode.window.showInformationMessage('Откройте папку проекта.');
				return;
			}
			try {
				await openErCanvasPanel({
					context,
					workspaceRoot,
					initialScope: buildErScope({
						kind: 'selection',
						label: '',
						seeds: [],
						hops: 0,
					}),
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				void vscode.window.showErrorMessage(message.slice(0, CLI_ERR_PREVIEW));
			}
		}),
		registerMetadataCommand('1c-agy-tools.metadata.refresh', () => {
			void metadataTreeProvider.refresh({ forceRevalidate: true });
		}),
		registerMetadataCommand('1c-agy-tools.metadata.revealInTree', async (uri?: vscode.Uri) => {
			await revealMetadataObjectInTree(uri ?? vscode.window.activeTextEditor?.document.uri);
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.filterBySubsystem',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(deps, item);
				if (!(node instanceof MetadataLeafTreeItem) || node.objectType !== 'Subsystem' || !node.resourceUri) {
					void vscode.window.showInformationMessage('Выберите подсистему в дереве метаданных.');
					return;
				}
				const roots = await loadSubsystemTrees(context, metadataTreeProvider);
				const subsystem = findSubsystemByName(roots, node.name);
				if (!subsystem) {
					void vscode.window.showWarningMessage(`Не удалось прочитать подсистему: ${node.name}`);
					return;
				}
				const result = computeSubsystemFilter(roots, new Set([subsystem.xmlPath]), {
					includeNested: true,
					includeParents: false,
				});
				metadataTreeProvider.setSubsystemFilter(node.name, result.names, result.keys, result.subsystemNames);
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.clearSubsystemFilter', async () => {
			metadataTreeProvider.clearSubsystemFilter();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.copyObjectName',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(deps, item);
				if (!(node instanceof MetadataLeafTreeItem)) {
					void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
					return;
				}
				await vscode.env.clipboard.writeText(node.name);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.copyObjectPath',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(deps, item);
				if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
					void vscode.window.showInformationMessage('Выберите объект с файлом в дереве метаданных.');
					return;
				}
				await vscode.env.clipboard.writeText(node.resourceUri.fsPath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.copyError',
			async (item?: MetadataErrorTreeItem | MetadataNoticeTreeItem) => {
				if (item instanceof MetadataErrorTreeItem) {
					await vscode.env.clipboard.writeText(item.errorText);
				} else if (item instanceof MetadataNoticeTreeItem) {
					await vscode.env.clipboard.writeText(item.noticeText);
				}
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.showLog', () => {
			logger.show();
		}),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openExternalConnectionModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(deps, item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const modulePath = await resolveModulePathForSource(source, 'ExternalConnectionModule.bsl');
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль внешнего соединения не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openApplicationModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(deps, item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const managed = await resolveModulePathForSource(source, 'ManagedApplicationModule.bsl');
				const ordinary = await resolveModulePathForSource(source, 'OrdinaryApplicationModule.bsl');
				const modulePath = managed ?? ordinary;
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль приложения не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openSessionModule',
			async (item?: MetadataSourceTreeItem) => {
				const source = resolveSelectedMetadataSource(deps, item);
				if (!source || (source.sourceKind !== 'main' && source.sourceKind !== 'extension')) {
					void vscode.window.showInformationMessage('Выберите конфигурацию или расширение.');
					return;
				}
				const modulePath = await resolveModulePathForSource(source, 'SessionModule.bsl');
				if (!modulePath) {
					void vscode.window.showInformationMessage('Модуль сеанса не найден.');
					return;
				}
				await openTextFile(modulePath);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openObjectModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'object')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openRecordSetModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'recordset')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openManagerModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'manager')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openValueManagerModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'valueManager')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openModule',
			(item?: MetadataLeafTreeItem) => openObjectModuleOfKind(item, 'module')
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openHttpMethodHandler',
			async (item?: MetadataObjectNodeTreeItem) => {
				const node = getActiveMetadataSelection(item);
				if (!(node instanceof MetadataObjectNodeTreeItem) || node.nodeKind !== 'httpMethod' || !node.owner.resourceUri) {
					return;
				}
				const modulePath = objectModuleFilePath(node.owner.resourceUri.fsPath, 'module');
				await openOrCreateModuleFile(modulePath);
				const handler = node.handlerName?.trim();
				if (!handler) {
					return;
				}
				const editor = vscode.window.activeTextEditor;
				if (!editor) {
					return;
				}
				const text = editor.document.getText();
				const escaped = handler.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				const match = new RegExp(`^\\s*(?:Процедура|Функция)\\s+${escaped}\\s*\\(`, 'im').exec(text);
				if (match) {
					const pos = editor.document.positionAt(match.index);
					editor.selection = new vscode.Selection(pos, pos);
					editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
				}
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openFormModule',
			async (item?: MetadataLeafTreeItem | MetadataObjectNodeTreeItem) => {
				const node = getActiveMetadataSelection(item);
				if (node instanceof MetadataObjectNodeTreeItem && node.nodeKind === 'form') {
					const owner = node.owner;
					if (!owner.resourceUri) {
						void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
						return;
					}
					await openOrCreateModuleFile(formModuleFileOf(owner.resourceUri.fsPath, node.name));
					return;
				}
				if (node instanceof MetadataLeafTreeItem && isMetadataCommonForm(node.objectType)) {
					await openObjectModuleOfKind(node, 'form');
					return;
				}
				void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.bsl.queryWizard',
			async (uri?: vscode.Uri, overrideOffset?: number) => {
				const editor = uri
					? await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
							preview: false,
						})
					: vscode.window.activeTextEditor;
				if (!editor || path.extname(editor.document.uri.fsPath).toLowerCase() !== '.bsl') {
					void vscode.window.showInformationMessage('Откройте модуль `.bsl` для запуска Конструктора запроса.');
					return;
				}
				await openBslQueryBuilderPanel(context, editor, 'literal', overrideOffset);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.bsl.queryWizardWithResult',
			async (uri?: vscode.Uri, overrideOffset?: number) => {
				const editor = uri
					? await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), {
							preview: false,
						})
					: vscode.window.activeTextEditor;
				if (!editor || path.extname(editor.document.uri.fsPath).toLowerCase() !== '.bsl') {
					void vscode.window.showInformationMessage(
						'Откройте модуль `.bsl` для запуска Конструктора запроса с обработкой результата.'
					);
					return;
				}
				await openBslQueryBuilderPanel(context, editor, 'withResult', overrideOffset);
			}
		),
		vscode.languages.registerCodeLensProvider(
			{ language: 'bsl', scheme: 'file' },
			{
				provideCodeLenses(document) {
					return findBslQueryResultBlocks(document.getText()).map((block) => {
						const range = new vscode.Range(block.startLine, 0, block.startLine, 0);
						return new vscode.CodeLens(range, {
							title: '$(database) Открыть в конструкторе запроса',
							command: '1c-agy-tools.bsl.queryWizardWithResult',
							arguments: [document.uri, block.startOffset],
						});
					});
				},
			}
		),
		vscode.languages.registerCodeActionsProvider(
			{ language: 'bsl', scheme: 'file' },
			{
				provideCodeActions(document, range) {
					const offset = document.offsetAt(range.start);
					if (!isQueryStringLiteralAt(document.getText(), offset)) {
						return undefined;
					}
					const action = new vscode.CodeAction(
						'Редактировать в конструкторе запроса...',
						vscode.CodeActionKind.Refactor
					);
					action.command = {
						title: 'Редактировать в конструкторе запроса...',
						command: '1c-agy-tools.bsl.queryWizard',
						arguments: [document.uri, offset],
					};
					return [action];
				},
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.open',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(deps, item);
				if (!node) {
					void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
					return;
				}
				const command = defaultMetadataLeafOpenCommand(node);
				if (!command) {
					void vscode.window.showInformationMessage('Для этого объекта нечего открывать.');
					return;
				}
				await vscode.commands.executeCommand(command, node);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openForm',
			async (item?: MetadataObjectNodeTreeItem | MetadataLeafTreeItem) => {
				const node = getActiveMetadataSelection(item);
				if (node instanceof MetadataLeafTreeItem) {
					if (!isMetadataCommonForm(node.objectType)) {
						void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
						return;
					}
					await openCommonFormFromLeaf(node);
					return;
				}
				if (!(node instanceof MetadataObjectNodeTreeItem) || node.nodeKind !== 'form') {
					void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
					return;
				}
				const owner = node.owner;
				if (!owner.resourceUri) {
					void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
					return;
				}
				const objectFile = owner.resourceUri.fsPath;
				const structure = await readObjectStructure(objectFile);
				const form = structure?.forms?.find((entry) => entry.name === node.name);
				if (form?.formType === 'ORDINARY') {
					void vscode.window.showInformationMessage(
						`Форма «${node.name}» обычная: её показывает только конфигуратор. Модуль формы открывается отсюда.`
					);
					return;
				}
				const formXml = form?.contentFile
					? path.join(objectDirectoryOf(objectFile), form.contentFile)
					: formContentFileOf(objectFile, node.name);
				await openFormViewerForXml(formXml, formModuleNextTo(formXml), `${owner.name}.${node.name}`, {
					metadataRootAbs: owner.metadataRootAbs,
					configurationXmlAbs: owner.configurationXmlAbs,
					resourceUri: owner.resourceUri,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openProperties',
			async (item?: vscode.TreeItem | vscode.Uri) => {
				if (item instanceof vscode.Uri) {
					await openSourcePropertiesEditor(context, { fsPath: item.fsPath });
					return;
				}
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataObjectNodeTreeItem) {
					const ownerUri = selected.owner.resourceUri;
					if (!ownerUri || formatOfFile(ownerUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_PROPERTIES_MESSAGE);
						return;
					}
					const collectionByNodeKind: Readonly<Record<string, string>> = {
						attribute: 'attributes',
						tabularSection: 'tabularSections',
						tabularAttribute: 'tabularSections',
						command: 'commands',
						dimension: 'dimensions',
						resource: 'resources',
						value: 'enumValues',
						column: 'columns',
						accountingFlag: 'accountingFlags',
						extDimensionAccountingFlag: 'extDimensionAccountingFlags',
						recalculation: 'recalculations',
						addressingAttribute: 'addressingAttributes',
						form: 'forms',
						template: 'templates',
						operation: 'operations',
						urlTemplate: 'urlTemplates',
						httpMethod: 'urlTemplates',
						channel: 'channels',
						table: 'tables',
						cube: 'cubes',
						function: 'functions',
					};
					let selectChild: StudioSelectChildTarget = selected.name;
					let focusPath: string | undefined;
					if (selected.nodeKind === 'tabularAttribute') {
						selectChild = {
							collectionKey: 'tabularSections',
							name: selected.tabularSectionName ?? selected.name,
						};
						focusPath = selected.name;
					} else if (selected.nodeKind === 'httpMethod') {
						const parts = selected.key.split('|');
						const urlTemplateName = parts.length >= 5 ? parts[parts.length - 4] : selected.name;
						selectChild = {
							collectionKey: 'urlTemplates',
							name: urlTemplateName,
						};
						focusPath = selected.name;
					} else {
						const collectionKey = collectionByNodeKind[selected.nodeKind];
						selectChild = collectionKey ? { collectionKey, name: selected.name } : selected.name;
					}
					if (
						selected.owner.objectType === 'ExternalReport' ||
						selected.owner.objectType === 'ExternalDataProcessor'
					) {
						await openExternalArtifactEditor(context, {
							mdoPath: ownerUri.fsPath,
							selectChild,
							...(focusPath ? { focusPath } : {}),
						});
					} else {
						await openObjectEditor(context, {
							mdoPath: ownerUri.fsPath,
							selectChild,
							...(focusPath ? { focusPath } : {}),
						});
					}
					return;
				}
				const source = resolveSelectedMetadataSource(
					deps,
					item instanceof MetadataSourceTreeItem ? item : undefined
				);
				if (source?.configurationXmlAbs && source.metadataRootAbs) {
					if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(
							'100% 1C:EDT-first: редактирование свойств конфигурации поддерживается только в формате 1C:EDT (Configuration.mdo).'
						);
						return;
					}
					await openConfigurationEditor(context, { configMdoPath: source.configurationXmlAbs });
					return;
				}
				if (source?.sourceKind === 'externalErf' || source?.sourceKind === 'externalEpf') {
					const items = await listExternalArtifactXmlFromSource(source);
					if (items.length === 0) {
						void vscode.window.showInformationMessage('Внешние файлы не найдены.');
						return;
					}
					if (items.length === 1) {
						await openExternalArtifactPropertiesEditor(items[0].xmlPath);
						return;
					}
					const picked = await vscode.window.showQuickPick(
						items.map((entry) => ({ label: entry.name, description: entry.xmlPath, item: entry })),
						{ title: 'Выберите внешний файл' }
					);
					if (picked) {
						await openExternalArtifactPropertiesEditor(picked.item.xmlPath);
					}
					return;
				}
				const node = resolveSelectedMetadataLeaf(
					deps,
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
					void vscode.window.showInformationMessage('Свойства для выбранного узла недоступны.');
					return;
				}
				if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
					await openExternalArtifactPropertiesEditor(node.resourceUri.fsPath);
					return;
				}
				await openObjectPropertiesTab(node);
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openFormContentXml',
			async (item?: MetadataObjectNodeTreeItem | MetadataLeafTreeItem) => {
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataLeafTreeItem && isMetadataCommonForm(selected.objectType)) {
					if (!selected.resourceUri) {
						void vscode.window.showInformationMessage('У формы нет файла в выгрузке.');
						return;
					}
					await openTextFile(formContentFileOf(selected.resourceUri.fsPath));
					return;
				}
				if (!(selected instanceof MetadataObjectNodeTreeItem) || selected.nodeKind !== 'form') {
					void vscode.window.showInformationMessage('Выберите форму в дереве метаданных.');
					return;
				}
				const owner = selected.owner;
				if (!owner.resourceUri) {
					void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
					return;
				}
				await openTextFile(formContentFileOf(owner.resourceUri.fsPath, selected.name));
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openSourceXml',
			async (item?: MetadataSourceTreeItem | MetadataLeafTreeItem) => {
				const source = resolveSelectedMetadataSource(
					deps,
					item instanceof MetadataSourceTreeItem ? item : undefined
				);
				if (source?.configurationXmlAbs) {
					await openTextFile(source.configurationXmlAbs);
					return;
				}
				if (source?.metadataRootAbs) {
					const firstXml = await resolveFirstXmlInDir(source.metadataRootAbs);
					if (firstXml) {
						await openTextFile(firstXml);
						return;
					}
				}
				const selected = getActiveMetadataSelection(item);
				if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'form') {
					const owner = selected.owner;
					if (!owner.resourceUri) {
						void vscode.window.showInformationMessage('У формы нет объекта-владельца.');
						return;
					}
					const descriptor = formDescriptorFileOf(owner.resourceUri.fsPath, selected.name);
					await openTextFile(descriptor ?? owner.resourceUri.fsPath);
					return;
				}
				const node = resolveSelectedMetadataLeaf(
					deps,
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (node?.resourceUri) {
					await openTextFile(node.resourceUri.fsPath);
					return;
				}
				void vscode.window.showInformationMessage('XML для выбранного узла не найден.');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openCommandInterface',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(
					deps,
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (!node) {
					void vscode.window.showInformationMessage('Выберите подсистему в дереве.');
					return;
				}
				await openObjectPropertiesTab(node, 'commandInterface');
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openRoleRights',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(
					deps,
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (!node?.resourceUri || node.objectType !== 'Role') {
					void vscode.window.showInformationMessage('Выберите роль в дереве метаданных.');
					return;
				}
				await openRoleRightsPanel(context, {
					roleName: node.name,
					roleDescriptorPath: node.resourceUri.fsPath,
					configurationRoot: node.metadataRootAbs,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openPredefined',
			async (item?: MetadataLeafTreeItem) => {
				const node = resolveSelectedMetadataLeaf(
					deps,
					item instanceof MetadataLeafTreeItem ? item : undefined
				);
				if (!node?.resourceUri || !isPredefinedSupportedKind(node.objectType)) {
					void vscode.window.showInformationMessage(
						'Выберите справочник, план видов характеристик, план счетов или план видов расчёта.'
					);
					return;
				}
				await openPredefinedEditorPanel(context, {
					objectKind: node.objectType,
					objectName: node.name,
					objectDescriptorPath: node.resourceUri.fsPath,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openTemplate',
			async (item?: vscode.TreeItem) => {
				const selected = getActiveMetadataSelection(item);
				let objectFile: string | undefined;
				let templateName: string | undefined;
				let relTplDir: string | undefined;
				let title = '';
				let cwd: string | undefined;
				if (
					selected instanceof MetadataObjectNodeTreeItem &&
					selected.nodeKind === 'template' &&
					selected.owner.resourceUri
				) {
					objectFile = selected.owner.resourceUri.fsPath;
					templateName = selected.name;
					if (selected.templateOwnerTarget && selected.templateOwnerTarget.kind !== 'object') {
						relTplDir = path.relative(
							path.dirname(objectFile),
							resolveEdtTemplateDir(objectFile, selected.name, selected.templateOwnerTarget)
						);
					}
					title = `${selected.owner.name}.${selected.name}`;
					cwd = selected.owner.metadataRootAbs ?? path.dirname(objectFile);
				} else if (
					selected instanceof MetadataLeafTreeItem &&
					selected.objectType === 'CommonTemplate' &&
					selected.resourceUri
				) {
					objectFile = selected.resourceUri.fsPath;
					title = selected.name;
					cwd = selected.metadataRootAbs ?? path.dirname(objectFile);
				}
				if (!objectFile || !cwd) {
					void vscode.window.showInformationMessage('Выберите макет в дереве.');
					return;
				}
				const content = await findTemplateContent(objectFile, templateName, relTplDir);
				if (!content) {
					void vscode.window.showInformationMessage('Файл макета не найден.');
					return;
				}
				const kind = await classifyTemplateContent(content);
				if (kind === 'dcs') {
					await vscode.commands.executeCommand('1c-agy-tools.metadata.openDcs', selected);
					return;
				}
				if (kind === 'binary') {
					return;
				}
				if (kind === 'text') {
					await openTextFile(content);
					return;
				}
				await openSpreadsheetPanel(context, {
					templateXmlFsPath: content,
					title,
					cwd,
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.openDcs',
			async (item?: vscode.TreeItem | vscode.Uri) => {
				const selected =
					(item instanceof vscode.Uri ? item : getActiveMetadataSelection(item)) ??
					vscode.window.activeTextEditor?.document.uri;
				let candidatePath: string | undefined;
				let title = '';
				let cwd: string | undefined;
				let edtSrcRoot: string | undefined;

				if (
					selected instanceof MetadataObjectNodeTreeItem &&
					selected.nodeKind === 'template' &&
					selected.owner.resourceUri
				) {
					const objectFile = selected.owner.resourceUri.fsPath;
					cwd = selected.owner.metadataRootAbs ?? path.dirname(objectFile);
					title = `${selected.owner.name}.${selected.name}`;
					edtSrcRoot = await detectEdtSrcAsync(selected.owner.metadataRootAbs);
					const relTplDir =
						selected.templateOwnerTarget && selected.templateOwnerTarget.kind !== 'object'
							? path.relative(
									path.dirname(objectFile),
									resolveEdtTemplateDir(objectFile, selected.name, selected.templateOwnerTarget)
								)
							: undefined;
					candidatePath =
						(await findTemplateContent(objectFile, selected.name, relTplDir)) ??
						templateContentFileOf(objectFile, relTplDir ?? selected.name);
				} else if (selected instanceof MetadataLeafTreeItem && selected.resourceUri) {
					const file = selected.resourceUri.fsPath;
					cwd = selected.metadataRootAbs ?? path.dirname(file);
					title = selected.name;
					edtSrcRoot = await detectEdtSrcAsync(selected.metadataRootAbs);
					candidatePath = (await findTemplateContent(file)) ?? file;
				} else if (selected instanceof vscode.Uri) {
					candidatePath = selected.fsPath;
					cwd = path.dirname(candidatePath);
				} else if (
					selected &&
					typeof selected === 'object' &&
					'resourceUri' in selected &&
					selected.resourceUri instanceof vscode.Uri
				) {
					candidatePath = selected.resourceUri.fsPath;
					cwd = path.dirname(candidatePath);
				}

				if (!candidatePath) {
					void vscode.window.showInformationMessage('Выберите макет в дереве.');
					return;
				}
				const resolved = await resolveDcsTemplatePath(candidatePath);
				if (!resolved) {
					void vscode.window.showInformationMessage('Макет не является схемой компоновки данных.');
					return;
				}
				const kind = await classifyTemplateContent(resolved.dcsFsPath);
				if (kind !== 'dcs') {
					void vscode.window.showInformationMessage('Макет не является схемой компоновки данных.');
					return;
				}
				await openDcsEditorPanel(context, {
					templateXmlFsPath: resolved.dcsFsPath,
					title: title || resolved.title,
					cwd: cwd ?? path.dirname(resolved.dcsFsPath),
					edtSrcRoot,
				});
			}
		),
	];
}
