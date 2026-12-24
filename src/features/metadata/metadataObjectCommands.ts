/**
 * Clean-room команды CRUD объектов/подчинённых узлов, CFE-заимствований и правил поддержки (`0 sync_fs`).
 *
 * @module metadataObjectCommands
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { notifyQuiet } from '../../shared/runtime/structuredLogger';
import { currentRoot } from '../../shared/workspace/activeProjectState';
import { directoryKey, invalidateProjectLayout, sameOrUnder } from '../../shared/workspace/layoutScanner';
import { formContentFileOf, formatOfFile, templateContentFileOf } from '../../shared/workspace/metadataPaths';
import { detachProjectReliable } from '../edt/edtCliEngine';
import {
	adoptObjectToEdtExtension,
	getAvailableModulesForObjectKind,
	parseExtensionConfigurationMdo,
} from '../extensions/cfeAdoptCore';
import {
	findEdtWorkspaceRootForProject,
	resolveEmptySchemeBSlugParent,
} from '../projects/projectRemovalCore';
import { clearProjectSolutionsModelCache } from '../projects/projectSolutionsModel';
import { TaskOutputChain } from '../tasks/platformTask';
import { parseMdBoilerplateKindFromCommandArgs } from './edtBoilerplateNames';
import {
	childKindAddedMessage,
	childKindIsMutatable,
	childKindOfSection,
	childKindTitle,
	childSupportElementKey,
	type ChildMutationMode,
	type MutatableChildKind,
} from './edtChildMutationSpec';
import {
	addEdtMdChildNode,
	addEdtObjectForm,
	addEdtObjectTemplate,
	deleteEdtMdChildNode,
	deleteEdtMdObject,
	deleteEdtObjectForm,
	deleteEdtObjectTemplate,
	duplicateEdtMdChildNode,
	duplicateEdtMdObject,
	renameEdtMdChildNode,
	renameEdtMdObject,
	renameEdtObjectTemplate,
	resolveEdtTemplateDir,
	setEdtMainDataCompositionSchema,
	type EdtTemplateOwnerTarget,
} from './edtMdoMutator';
import type { EdtChildCollectionKind } from './edtMdoParser';
import {
	readEdtObjectPropertiesAdapted,
	readEdtRefTypesDictionary,
	writeEdtObjectPropertiesAdapted,
} from './edtObjectAdapter';
import { EDT_PRIMITIVE_TYPES, refTypeName } from './edtObjectFieldTypes';
import { mdObjectKindLabel } from './edtObjectRegistry';
import { createEdtObject, isEdtObjectKind, suggestEdtObjectName } from './edtRegisterBuilder';
import { removeEdtSupport, setEdtSupportElementMode, setEdtSupportObjectMode } from './edtSupportRules';
import { addExternalArtifact } from './metadataExternalCommands';
import {
	CLI_ERR_PREVIEW,
	EDT_ONLY_MESSAGE,
	isDirectoryAsync,
	pathExistsAsync,
	resolveCfPathsFromMetadataTree,
	resolveSelectedMetadataLeaf,
	type MetadataCommandDeps,
} from './metadataNavigationCommands';
import {
	MetadataLeafTreeItem,
	MetadataObjectNodeTreeItem,
	MetadataObjectSectionTreeItem,
	MetadataSourceTreeItem,
	childNodeSupport,
} from './metadataNavigatorController';
import { resolveMetadataSolutionRoot } from './metadataSolutionRoot';
import {
	escapeEdtXmlText,
	openCreatedTemplateContent,
	pickTemplateSourceFile,
	pickTemplateTypeSpec,
} from './metadataTemplateGenerators';
import { loadProjectMetadataTree } from './metadataCatalogTree';
import { disposeWorkspaceMetadataIndexForRoot } from './workspaceMetadataIndexHost';

const SUPPORT_RULE_PICKS: ReadonlyArray<{ readonly label: string; readonly mode: string }> = [
	{ label: 'Объект поставщика не редактируется', mode: '0' },
	{ label: 'Объект поставщика редактируется с сохранением поддержки', mode: '1' },
	{ label: 'Объект поставщика снят с поддержки', mode: '2' },
];

const SUPPORT_SCOPE_PICKS: ReadonlyArray<{ readonly label: string; readonly children: boolean }> = [
	{ label: 'Без подчинённых объектов', children: false },
	{ label: 'С подчинёнными объектами', children: true },
];

const METADATA_OBJECT_TYPE_TO_XML_TAG: Readonly<Record<string, string>> = {
	Catalog: 'Catalog',
	Enum: 'Enum',
	Constant: 'Constant',
	Document: 'Document',
	Report: 'Report',
	DataProcessor: 'DataProcessor',
	Task: 'Task',
	ChartOfAccounts: 'ChartOfAccounts',
	ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartOfCalculationTypes: 'ChartOfCalculationTypes',
	CommonModule: 'CommonModule',
	Subsystem: 'Subsystem',
	SessionParameter: 'SessionParameter',
	ExchangePlan: 'ExchangePlan',
	CommonAttribute: 'CommonAttribute',
	CommonPicture: 'CommonPicture',
	DocumentNumerator: 'DocumentNumerator',
	ExternalDataSource: 'ExternalDataSource',
	Role: 'Role',
	InformationRegister: 'InformationRegister',
	AccumulationRegister: 'AccumulationRegister',
	AccountingRegister: 'AccountingRegister',
	CalculationRegister: 'CalculationRegister',
	BusinessProcess: 'BusinessProcess',
	DocumentJournal: 'DocumentJournal',
	Sequence: 'Sequence',
	FilterCriterion: 'FilterCriterion',
	EventSubscription: 'EventSubscription',
	ScheduledJob: 'ScheduledJob',
	Bot: 'Bot',
	FunctionalOption: 'FunctionalOption',
	FunctionalOptionsParameter: 'FunctionalOptionsParameter',
	DefinedType: 'DefinedType',
	SettingsStorage: 'SettingsStorage',
	CommonCommand: 'CommonCommand',
	CommandGroup: 'CommandGroup',
	CommonForm: 'CommonForm',
	CommonTemplate: 'CommonTemplate',
	XDTOPackage: 'XDTOPackage',
	WebService: 'WebService',
	HTTPService: 'HTTPService',
	WSReference: 'WSReference',
	IntegrationService: 'IntegrationService',
	StyleItem: 'StyleItem',
	Style: 'Style',
	Language: 'Language',
};

const CHILD_KIND_TO_EDT: Readonly<Record<MutatableChildKind, EdtChildCollectionKind>> = {
	attribute: 'attribute',
	tabularSection: 'tabularSection',
	tabularAttribute: 'tabularAttribute',
	dimension: 'dimension',
	resource: 'resource',
	value: 'enumValue',
	command: 'command',
	template: 'template',
	accountingFlag: 'accountingFlag',
	extDimensionAccountingFlag: 'extDimensionAccountingFlag',
};

const DTO_LIST_BY_NODE_KIND: Readonly<Record<string, string>> = {
	attribute: 'attributes',
	tabularSection: 'tabularSections',
	value: 'enumValues',
	dimension: 'dimensions',
	resource: 'resources',
	form: 'forms',
	command: 'commands',
	template: 'templates',
	column: 'columns',
	accountingFlag: 'accountingFlags',
	extDimensionAccountingFlag: 'extDimensionAccountingFlags',
	addressingAttribute: 'addressingAttributes',
	operation: 'operations',
	urlTemplate: 'urlTemplates',
	channel: 'channels',
	function: 'functions',
};

type MutatableChildNode = MetadataObjectNodeTreeItem & {
	nodeKind: MutatableChildKind;
	owner: MetadataLeafTreeItem & { resourceUri: vscode.Uri };
};

async function askSupportRule(
	subject: string
): Promise<{ mode: string; label: string; children: boolean } | undefined> {
	const picked = await vscode.window.showQuickPick([...SUPPORT_RULE_PICKS], {
		placeHolder: `Правило поддержки: ${subject}`,
	});
	if (!picked) {
		return undefined;
	}
	const scope = await vscode.window.showQuickPick([...SUPPORT_SCOPE_PICKS], {
		placeHolder: 'Установить правило для подчинённых объектов?',
	});
	if (!scope) {
		return undefined;
	}
	return { mode: picked.mode, label: picked.label, children: scope.children };
}

async function resolveStandaloneExternalProject(mdoPath: string): Promise<{
	standalone: boolean;
	projectDir: string;
	containerDir: string;
	objectDir: string;
}> {
	const objectDir = path.dirname(mdoPath);
	const containerDir = path.dirname(objectDir);
	const srcDir = path.dirname(containerDir);
	const projectDir = path.dirname(srcDir);
	const standalone =
		path.basename(srcDir) === 'src' &&
		(await pathExistsAsync(path.join(projectDir, '.project'))) &&
		!(await pathExistsAsync(path.join(srcDir, 'Configuration', 'Configuration.mdo')));
	return { standalone, projectDir, containerDir, objectDir };
}

async function copyDirRecursive(srcDir: string, dstDir: string): Promise<void> {
	await fs.mkdir(dstDir, { recursive: true });
	for (const entry of await fs.readdir(srcDir, { withFileTypes: true })) {
		const s = path.join(srcDir, entry.name);
		const d = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			await copyDirRecursive(s, d);
		} else {
			await fs.copyFile(s, d);
		}
	}
}

async function renameEdtExternalArtifact(
	mdoPath: string,
	objectType: 'ExternalReport' | 'ExternalDataProcessor',
	oldName: string,
	newName: string
): Promise<void> {
	const { standalone, projectDir, containerDir, objectDir } = await resolveStandaloneExternalProject(mdoPath);
	const targetObjectDir = path.join(containerDir, newName);
	if (await pathExistsAsync(targetObjectDir)) {
		throw new Error(`Каталог внешнего объекта уже существует: ${targetObjectDir}`);
	}
	await fs.rename(objectDir, targetObjectDir);
	const renamedOldMdo = path.join(targetObjectDir, `${oldName}.mdo`);
	const targetMdo = path.join(targetObjectDir, `${newName}.mdo`);
	if (await pathExistsAsync(renamedOldMdo)) {
		await fs.rename(renamedOldMdo, targetMdo);
	}
	if (await pathExistsAsync(targetMdo)) {
		let xml = await fs.readFile(targetMdo, 'utf8');
		xml = xml
			.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`)
			.replaceAll(`${objectType}.${oldName}.`, `${objectType}.${newName}.`);
		await fs.writeFile(targetMdo, xml, 'utf8');
	}
	if (standalone) {
		const dotProject = path.join(projectDir, '.project');
		if (await pathExistsAsync(dotProject)) {
			const projXml = await fs.readFile(dotProject, 'utf8');
			await fs.writeFile(
				dotProject,
				projXml.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`),
				'utf8'
			);
		}
	}
}

async function deleteEdtExternalArtifact(mdoPath: string): Promise<void> {
	const { standalone, projectDir, objectDir } = await resolveStandaloneExternalProject(mdoPath);
	await fs.rm(standalone ? projectDir : objectDir, { recursive: true, force: true });
}

async function duplicateEdtExternalArtifact(
	mdoPath: string,
	objectType: 'ExternalReport' | 'ExternalDataProcessor',
	oldName: string,
	newName: string
): Promise<void> {
	const { standalone, projectDir, containerDir, objectDir } = await resolveStandaloneExternalProject(mdoPath);
	const folderName = path.basename(containerDir);
	let targetObjectDir: string;
	if (standalone) {
		const newProjectDir = path.join(path.dirname(projectDir), newName);
		if (await pathExistsAsync(newProjectDir)) {
			throw new Error(`Проект внешнего объекта уже существует: ${newProjectDir}`);
		}
		await copyDirRecursive(projectDir, newProjectDir);
		const copiedObjDir = path.join(newProjectDir, 'src', folderName, oldName);
		targetObjectDir = path.join(newProjectDir, 'src', folderName, newName);
		if ((await pathExistsAsync(copiedObjDir)) && copiedObjDir !== targetObjectDir) {
			await fs.rename(copiedObjDir, targetObjectDir);
		}
		const dotProject = path.join(newProjectDir, '.project');
		if (await pathExistsAsync(dotProject)) {
			const projXml = await fs.readFile(dotProject, 'utf8');
			await fs.writeFile(
				dotProject,
				projXml.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`),
				'utf8'
			);
		}
	} else {
		targetObjectDir = path.join(containerDir, newName);
		if (await pathExistsAsync(targetObjectDir)) {
			throw new Error(`Каталог внешнего объекта уже существует: ${targetObjectDir}`);
		}
		await copyDirRecursive(objectDir, targetObjectDir);
	}
	const oldMdo = path.join(targetObjectDir, `${oldName}.mdo`);
	const newMdo = path.join(targetObjectDir, `${newName}.mdo`);
	if ((await pathExistsAsync(oldMdo)) && oldMdo !== newMdo) {
		await fs.rename(oldMdo, newMdo);
	}
	if (await pathExistsAsync(newMdo)) {
		let xml = await fs.readFile(newMdo, 'utf8');
		xml = xml
			.replace(/\buuid="[0-9a-fA-F-]{36}"/g, () => `uuid="${randomUUID()}"`)
			.replace(/<name>[^<]*<\/name>/, `<name>${escapeEdtXmlText(newName)}</name>`)
			.replaceAll(`${objectType}.${oldName}.`, `${objectType}.${newName}.`);
		await fs.writeFile(newMdo, xml, 'utf8');
	}
}

function parseExternalArtifactSourceKindFromArgs(
	args: readonly unknown[]
): 'externalErf' | 'externalEpf' | undefined {
	for (const arg of args) {
		if (
			typeof arg === 'object' &&
			arg !== null &&
			'sourceKind' in arg &&
			((arg as { sourceKind?: unknown }).sourceKind === 'externalErf' ||
				(arg as { sourceKind?: unknown }).sourceKind === 'externalEpf')
		) {
			return (arg as { sourceKind: 'externalErf' | 'externalEpf' }).sourceKind;
		}
		if (Array.isArray(arg)) {
			const nested = parseExternalArtifactSourceKindFromArgs(arg);
			if (nested) {
				return nested;
			}
		}
	}
	return undefined;
}

function childSupportSubjectPath(node: MetadataObjectNodeTreeItem): string | undefined {
	const owner = node.owner;
	if (!owner.resourceUri || formatOfFile(owner.resourceUri.fsPath) !== 'edt') {
		return undefined;
	}
	if (node.nodeKind === 'form') {
		return path.dirname(formContentFileOf(owner.resourceUri.fsPath, node.name));
	}
	if (node.nodeKind === 'template') {
		return path.dirname(templateContentFileOf(owner.resourceUri.fsPath, node.name));
	}
	return undefined;
}

function refuseLockedBySupport(support: string | undefined, subject = 'Объект'): boolean {
	if (support !== 'locked') {
		return false;
	}
	void vscode.window.showInformationMessage(
		`${subject} на поддержке поставщика без возможности изменения.` +
			' Смените режим поддержки или снимите конфигурацию с поддержки.'
	);
	return true;
}

function findNodeInDto(
	dto: Record<string, unknown>,
	node: MutatableChildNode
): Record<string, unknown> | undefined {
	if (node.nodeKind === 'tabularAttribute' && node.tabularSectionName) {
		const sections = dto.tabularSections;
		const section = Array.isArray(sections)
			? (sections.find((item) => (item as { name?: string }).name === node.tabularSectionName) as
					| Record<string, unknown>
					| undefined)
			: undefined;
		const list = section?.attributes;
		return Array.isArray(list)
			? (list.find((item) => (item as { name?: string }).name === node.name) as
					| Record<string, unknown>
					| undefined)
			: undefined;
	}
	const listName = DTO_LIST_BY_NODE_KIND[node.nodeKind];
	const list = listName ? dto[listName] : undefined;
	return Array.isArray(list)
		? (list.find((item) => (item as { name?: string }).name === node.name) as
				| Record<string, unknown>
				| undefined)
		: undefined;
}

function typeListOf(type: unknown): string[] {
	const types = (type as { types?: unknown })?.types;
	return Array.isArray(types) ? types.filter((item): item is string => typeof item === 'string') : [];
}

function typePickItems(
	node: MutatableChildNode,
	current: readonly string[]
): (vscode.QuickPickItem & { value: string })[] {
	const items: (vscode.QuickPickItem & { value: string })[] = EDT_PRIMITIVE_TYPES.map((option) => ({
		label: option.label,
		description: option.value,
		value: option.value,
		picked: current.includes(option.value),
	}));
	const edtSrcRoot =
		node.owner.metadataRootAbs ??
		(node.owner.configurationXmlAbs ? path.dirname(path.dirname(node.owner.configurationXmlAbs)) : undefined);
	if (!edtSrcRoot) {
		return items;
	}
	let refTypesMap: Record<string, readonly string[]>;
	try {
		refTypesMap = readEdtRefTypesDictionary(edtSrcRoot);
	} catch (e) {
		void vscode.window.showWarningMessage(
			`Не удалось прочитать ссылочные типы: ${e instanceof Error ? e.message : String(e)}`.slice(
				0,
				CLI_ERR_PREVIEW
			)
		);
		return items;
	}
	for (const [objectType, types] of Object.entries(refTypesMap)) {
		const kind = mdObjectKindLabel(objectType) ?? objectType;
		for (const type of types) {
			items.push({
				label: refTypeName(type),
				description: kind,
				value: type,
				picked: current.includes(type),
			});
		}
	}
	const chosen = items.filter((item) => item.picked);
	const rest = items.filter((item) => !item.picked);
	return chosen.length === 0
		? items
		: [
				{ label: 'Выбрано', kind: vscode.QuickPickItemKind.Separator, value: '' },
				...chosen,
				{ label: 'Остальные типы', kind: vscode.QuickPickItemKind.Separator, value: '' },
				...rest,
			];
}

/** Регистрирует команды создания, изменения, удаления, заимствования и поддержки объектов метаданных. */
export function registerMetadataObjectCommands(deps: MetadataCommandDeps): vscode.Disposable[] {
	const {
		context,
		metadataTreeProvider,
		registerMetadataCommand,
		runMetadataMutation,
		getActiveMetadataSelection,
	} = deps;

	function resolveChildNodeForMutation(
		item: MetadataObjectNodeTreeItem | undefined,
		unsupportedMessage: string
	): MutatableChildNode | undefined {
		const node = getActiveMetadataSelection(item);
		if (!(node instanceof MetadataObjectNodeTreeItem)) {
			void vscode.window.showInformationMessage('Выберите узел метаданных.');
			return undefined;
		}
		if (!node.owner.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в выгрузке.');
			return undefined;
		}
		if (refuseLockedBySupport(node.owner.support)) {
			return undefined;
		}
		if (refuseLockedBySupport(node.support, 'Элемент объекта')) {
			return undefined;
		}
		if (!childKindIsMutatable(node.nodeKind)) {
			void vscode.window.showInformationMessage(unsupportedMessage);
			return undefined;
		}
		return node as MutatableChildNode;
	}

	async function deleteObjectFormFromTree(node: MetadataObjectNodeTreeItem): Promise<void> {
		const owner = node.owner;
		if (!owner.resourceUri) {
			return;
		}
		if (refuseLockedBySupport(childNodeSupport(owner.support, node.support, true), 'Форма')) {
			return;
		}
		const answer = await vscode.window.showWarningMessage(
			`Удалить форму «${node.name}» вместе с файлами?`,
			{ modal: true },
			'Удалить'
		);
		if (answer !== 'Удалить') {
			return;
		}
		if (formatOfFile(owner.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		try {
			deleteEdtObjectForm(owner.resourceUri.fsPath, node.name);
			notifyQuiet(`Форма «${node.name}» удалена`);
			void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось удалить форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
			);
		}
	}

	async function addObjectFormFromTree(leaf: MetadataLeafTreeItem): Promise<void> {
		if (!leaf.resourceUri) {
			void vscode.window.showInformationMessage('У объекта нет файла в проекте.');
			return;
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		if (refuseLockedBySupport(leaf.support)) {
			return;
		}
		const name = await vscode.window.showInputBox({
			title: 'Новая форма',
			placeHolder: 'Имя',
			validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
		});
		if (!name) {
			return;
		}
		try {
			addEdtObjectForm(leaf.resourceUri.fsPath, name.trim());
			notifyQuiet(`Форма «${name.trim()}» создана`);
			void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось создать форму. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
			);
		}
	}

	async function editChildNodeType(node: MutatableChildNode): Promise<void> {
		const objectXml = node.owner.resourceUri?.fsPath;
		if (!objectXml) {
			return;
		}
		if (formatOfFile(objectXml) !== 'edt') {
			void vscode.window.showWarningMessage(
				'100% 1C:EDT-first: изменение типа реквизита поддерживается только в формате 1C:EDT (.mdo).'
			);
			return;
		}
		let dtoValue: Record<string, unknown>;
		try {
			dtoValue = (await readEdtObjectPropertiesAdapted(objectXml)) as unknown as Record<string, unknown>;
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось прочитать свойства объекта. ${e instanceof Error ? e.message : String(e)}`.slice(
					0,
					CLI_ERR_PREVIEW
				)
			);
			return;
		}
		const target = findNodeInDto(dtoValue, node);
		if (!target) {
			void vscode.window.showWarningMessage(`Узел «${node.name}» не найден в свойствах объекта.`);
			return;
		}
		const current = typeListOf(target.type);
		const picked = await vscode.window.showQuickPick(typePickItems(node, current), {
			title: `Тип: ${node.name}`,
			placeHolder: 'Отметьте типы; несколько отмеченных дают составной тип',
			canPickMany: true,
			matchOnDescription: true,
		});
		if (!picked) {
			return;
		}
		if (picked.length === 0) {
			void vscode.window.showWarningMessage('Тип обязателен: платформа не примет узел без типа.');
			return;
		}
		const next = picked.map((option) => option.value);
		if (next.length === current.length && next.every((type, index) => type === current[index])) {
			return;
		}
		target.type = { ...(target.type as Record<string, unknown> | undefined), types: next };
		try {
			await writeEdtObjectPropertiesAdapted(objectXml, dtoValue);
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось записать тип. ${e instanceof Error ? e.message : String(e)}`.slice(
					0,
					CLI_ERR_PREVIEW
				)
			);
			return;
		}
		notifyQuiet(`Тип «${node.name}» записан`);
		void metadataTreeProvider.refresh();
	}

	async function runChildNodeMutation(
		node: MutatableChildNode,
		mode: Exclude<ChildMutationMode, 'add'>,
		name: string,
		successMessage: string
	): Promise<void> {
		if (formatOfFile(node.owner.resourceUri.fsPath) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		try {
			const edtKind = CHILD_KIND_TO_EDT[node.nodeKind];
			const mdoPath = node.owner.resourceUri.fsPath;
			const tabularName = node.tabularSectionName;
			if (node.nodeKind === 'template') {
				if (mode === 'rename') {
					renameEdtObjectTemplate(mdoPath, node.name, name, { ownerTarget: node.templateOwnerTarget });
				} else if (mode === 'delete') {
					deleteEdtObjectTemplate(mdoPath, node.name, { ownerTarget: node.templateOwnerTarget });
				}
			} else if (mode === 'rename') {
				renameEdtMdChildNode(mdoPath, edtKind, node.name, name, tabularName);
			} else if (mode === 'delete') {
				deleteEdtMdChildNode(mdoPath, edtKind, node.name, tabularName);
			} else {
				duplicateEdtMdChildNode(mdoPath, edtKind, node.name, name, tabularName);
			}
			notifyQuiet(successMessage);
			await metadataTreeProvider.refresh();
		} catch (e) {
			void vscode.window.showErrorMessage(
				(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
			);
		}
	}

	async function setSupportRuleForConfiguration(source: MetadataSourceTreeItem): Promise<void> {
		if (!source.configurationXmlAbs) {
			void vscode.window.showInformationMessage('Выберите конфигурацию в дереве.');
			return;
		}
		if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
			void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
			return;
		}
		if (source.supportEditingEnabled !== true) {
			void vscode.window.showInformationMessage(
				'Возможность изменения конфигурации не включена: включите её в 1С:EDT, либо снимите конфигурацию с поддержки.'
			);
			return;
		}
		const picked = await askSupportRule(typeof source.label === 'string' ? source.label : 'конфигурация');
		if (!picked) {
			return;
		}
		try {
			await setEdtSupportObjectMode(
				source.configurationXmlAbs,
				Number(picked.mode),
				picked.children,
				source.supportGeneration
			);
			notifyQuiet(`${picked.label}${picked.children ? ', включая подчинённые' : ''}`);
			void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
		} catch (e) {
			void vscode.window.showErrorMessage(
				`Не удалось сменить правило поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
			);
		}
	}

	return [
		registerMetadataCommand(
			'1c-agy-tools.metadata.addObject',
			async (...commandArgs: unknown[]) => {
				const sourceKind = parseExternalArtifactSourceKindFromArgs(commandArgs);
				if (sourceKind) {
					await runMetadataMutation(() => addExternalArtifact(deps, sourceKind));
					return;
				}
				await runMetadataMutation(async () => {
					const kind = parseMdBoilerplateKindFromCommandArgs(commandArgs);
					if (!kind) {
						void vscode.window.showInformationMessage('Выберите группу метаданных для добавления.');
						return;
					}
					const paths = resolveCfPathsFromMetadataTree(deps, commandArgs);
					if (!paths) {
						void vscode.window.showInformationMessage('Нет открытой папки проекта 1C:EDT.');
						return;
					}
					const { cfgPath } = paths;
					if (!(await pathExistsAsync(cfgPath))) {
						void vscode.window.showInformationMessage('Не найден файл описания конфигурации (Configuration.mdo).');
						return;
					}
					if (!cfgPath.toLowerCase().endsWith('.mdo')) {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					if (!isEdtObjectKind(kind)) {
						void vscode.window.showInformationMessage(
							`Добавление типа «${kind}» в формате 1C:EDT пока не поддерживается.`
						);
						return;
					}
					const templateSpec = kind === 'COMMON_TEMPLATE' ? await pickTemplateTypeSpec() : undefined;
					if (kind === 'COMMON_TEMPLATE' && !templateSpec) {
						return;
					}
					const suggested = await suggestEdtObjectName(cfgPath, kind);
					const entered = await vscode.window.showInputBox({
						title: 'Новый объект 1C:EDT',
						prompt: 'Введите имя объекта метаданных',
						value: suggested,
						validateInput: (v) =>
							/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(v.trim())
								? undefined
								: 'Допустимы буквы, цифры и подчёркивание; имя не должно начинаться с цифры.',
					});
					if (!entered?.trim()) {
						return;
					}
					const srcPrompt = templateSpec
						? await pickTemplateSourceFile(templateSpec)
						: { cancelled: false, sourceFilePath: undefined };
					if (srcPrompt.cancelled) {
						return;
					}
					try {
						const createdMdo = await createEdtObject(cfgPath, kind, entered.trim(), {
							templateType: templateSpec?.xmlValue,
							sourceFilePath: srcPrompt.sourceFilePath,
						});
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект метаданных «${entered.trim()}» добавлен`);
						if (templateSpec && !templateSpec.binary) {
							const cwd = path.dirname(path.dirname(cfgPath));
							await openCreatedTemplateContent({
								context,
								ownerMdoPath: createdMdo,
								title: entered.trim(),
								cwd,
								edtSrcRoot: cwd,
							});
						}
					} catch (e) {
						void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(deps, item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
						const nextName = await vscode.window.showInputBox({
							title: 'Переименование внешнего файла',
							placeHolder: 'Новое имя',
							value: node.name,
							validateInput: (value) => {
								const trimmed = value.trim();
								if (trimmed.length === 0) {
									return 'Введите имя.';
								}
								if (trimmed === node.name) {
									return 'Укажите имя, отличающееся от текущего.';
								}
								return null;
							},
						});
						if (!nextName) {
							return;
						}
						const workspaceRoot = currentRoot();
						try {
							await renameEdtExternalArtifact(
								node.resourceUri.fsPath,
								node.objectType,
								node.name,
								nextName.trim()
							);
							if (workspaceRoot) {
								invalidateProjectLayout(workspaceRoot);
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(`Внешний файл переименован: ${node.name} -> ${nextName.trim()}`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = METADATA_OBJECT_TYPE_TO_XML_TAG[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Переименование для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					const nextName = await vscode.window.showInputBox({
						title: 'Переименование объекта',
						placeHolder: 'Новое имя объекта',
						value: node.name,
						validateInput: (value) => {
							const trimmed = value.trim();
							if (trimmed.length === 0) {
								return 'Введите имя объекта.';
							}
							if (trimmed === node.name) {
								return 'Укажите имя, отличающееся от текущего.';
							}
							return null;
						},
					});
					if (!nextName) {
						return;
					}
					try {
						renameEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект переименован: ${node.name} -> ${nextName.trim()}`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(deps, item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
						const answer = await vscode.window.showWarningMessage(
							`Удалить внешний файл «${node.name}»?`,
							{ modal: true },
							'Удалить'
						);
						if (answer !== 'Удалить') {
							return;
						}
						const workspaceRoot = currentRoot();
						try {
							await deleteEdtExternalArtifact(node.resourceUri.fsPath);
							if (workspaceRoot) {
								invalidateProjectLayout(workspaceRoot);
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(`Внешний файл «${node.name}» удалён`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = METADATA_OBJECT_TYPE_TO_XML_TAG[node.objectType];
					if (!tag) {
						void vscode.window.showWarningMessage('Удаление для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					const answer = await vscode.window.showWarningMessage(
						`Удалить объект «${node.name}»?`,
						{ modal: true },
						'Удалить'
					);
					if (answer !== 'Удалить') {
						return;
					}
					try {
						deleteEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name);
						await metadataTreeProvider.refresh();
						notifyQuiet(`Объект «${node.name}» удалён`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.duplicateObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(deps, item);
					if (!(node instanceof MetadataLeafTreeItem) || !node.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект в дереве метаданных.');
						return;
					}
					if (refuseLockedBySupport(node.support)) {
						return;
					}
					if (node.objectType === 'ExternalReport' || node.objectType === 'ExternalDataProcessor') {
						if (formatOfFile(node.resourceUri.fsPath) !== 'edt') {
							void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
							return;
						}
						const nextName = await vscode.window.showInputBox({
							title: 'Дублирование внешнего файла',
							placeHolder: 'Имя копии',
							value: `${node.name}Копия`,
							validateInput: (value) => (value.trim().length === 0 ? 'Введите имя.' : null),
						});
						if (!nextName) {
							return;
						}
						const workspaceRoot = currentRoot();
						try {
							await duplicateEdtExternalArtifact(
								node.resourceUri.fsPath,
								node.objectType,
								node.name,
								nextName.trim()
							);
							if (workspaceRoot) {
								invalidateProjectLayout(workspaceRoot);
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(`Создана копия «${nextName.trim()}»`);
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const tag = METADATA_OBJECT_TYPE_TO_XML_TAG[node.objectType];
					if (!tag) {
						void vscode.window.showInformationMessage('Дублирование для этого типа пока недоступно.');
						return;
					}
					const cfgPath = node.configurationXmlAbs;
					const cfRoot = node.metadataRootAbs;
					if (!cfgPath || !cfRoot) {
						void vscode.window.showInformationMessage('Не найден Configuration.mdo проекта.');
						return;
					}
					if (formatOfFile(cfgPath) !== 'edt' && formatOfFile(node.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					const nextName = await vscode.window.showInputBox({
						title: 'Дублирование объекта',
						placeHolder: 'Имя копии',
						value: `${node.name}Копия`,
						validateInput: (value) => (value.trim().length === 0 ? 'Введите имя объекта.' : null),
					});
					if (!nextName) {
						return;
					}
					try {
						duplicateEdtMdObject(path.dirname(path.dirname(cfgPath)), tag, node.name, nextName.trim());
						await metadataTreeProvider.refresh();
						notifyQuiet(`Создана копия «${nextName.trim()}»`);
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.addChildNode',
			async (item?: MetadataObjectNodeTreeItem | MetadataObjectSectionTreeItem) => {
				await runMetadataMutation(async () => {
					const selected = getActiveMetadataSelection(item);
					let leaf: MetadataLeafTreeItem | undefined;
					let kind: MutatableChildKind | undefined;
					let tabularSection: string | undefined;
					let templateOwnerTarget: EdtTemplateOwnerTarget | undefined;
					if (selected instanceof MetadataObjectNodeTreeItem && selected.nodeKind === 'tabularSection') {
						leaf = selected.owner;
						kind = 'tabularAttribute';
						tabularSection = selected.name;
					} else if (
						selected instanceof MetadataObjectNodeTreeItem &&
						(selected.nodeKind === 'table' ||
							selected.nodeKind === 'cube' ||
							selected.nodeKind === 'dimensionTable')
					) {
						leaf = selected.owner;
						kind = 'template';
						templateOwnerTarget =
							selected.templateOwnerTarget ??
							(selected.nodeKind === 'table'
								? { kind: 'table', tableName: selected.name }
								: selected.nodeKind === 'cube'
									? { kind: 'cube', cubeName: selected.name }
									: undefined);
					} else if (selected instanceof MetadataObjectSectionTreeItem) {
						leaf = selected.owner;
						templateOwnerTarget = selected.templateOwnerTarget;
						if (selected.sectionKind === 'forms') {
							await addObjectFormFromTree(selected.owner);
							return;
						}
						kind = childKindOfSection(selected.sectionKind);
						if (!kind) {
							void vscode.window.showWarningMessage('В этот раздел добавление не поддерживается.');
							return;
						}
					} else {
						void vscode.window.showInformationMessage('Выберите раздел объекта или табличную часть.');
						return;
					}
					if (!leaf.resourceUri) {
						void vscode.window.showInformationMessage('У объекта нет файла в проекте.');
						return;
					}
					if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					if (refuseLockedBySupport(leaf.support)) {
						return;
					}
					if (kind === 'template') {
						const templateSpec = await pickTemplateTypeSpec();
						if (!templateSpec) {
							return;
						}
						const tplNameRaw = await vscode.window.showInputBox({
							title: childKindTitle('template'),
							placeHolder: 'Имя',
							validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
						});
						const tplName = tplNameRaw?.trim();
						if (!tplName) {
							return;
						}
						const srcPrompt = await pickTemplateSourceFile(templateSpec);
						if (srcPrompt.cancelled) {
							return;
						}
						try {
							const mdoPath = leaf.resourceUri.fsPath;
							addEdtObjectTemplate(mdoPath, tplName, {
								templateType: templateSpec.xmlValue,
								sourceFilePath: srcPrompt.sourceFilePath,
								ownerTarget: templateOwnerTarget,
							});
							if (
								templateSpec.xmlValue === 'DataCompositionSchema' &&
								(!templateOwnerTarget || templateOwnerTarget.kind === 'object') &&
								(leaf.objectType === 'Report' || leaf.objectType === 'ExternalReport')
							) {
								const setMainChoice = await vscode.window.showQuickPick(
									[
										{ label: 'Назначить основной СКД', value: true },
										{ label: 'Оставить без назначения', value: false },
									],
									{
										title: 'Основная схема компоновки данных',
										placeHolder: `Назначить «${tplName}» основной СКД отчёта?`,
									}
								);
								if (setMainChoice?.value) {
									setEdtMainDataCompositionSchema(mdoPath, tplName);
								}
							}
							await metadataTreeProvider.refresh();
							notifyQuiet(childKindAddedMessage('template', tplName));
							if (!templateSpec.binary) {
								const relTplDir =
									templateOwnerTarget && templateOwnerTarget.kind !== 'object'
										? path.relative(
												path.dirname(mdoPath),
												resolveEdtTemplateDir(mdoPath, tplName, templateOwnerTarget)
											)
										: undefined;
								await openCreatedTemplateContent({
									context,
									ownerMdoPath: mdoPath,
									templateName: tplName,
									relTemplateDir: relTplDir,
									title: `${leaf.name}.${tplName}`,
									cwd: leaf.metadataRootAbs ?? path.dirname(mdoPath),
									edtSrcRoot: leaf.metadataRootAbs,
								});
							}
						} catch (e) {
							void vscode.window.showErrorMessage(
								(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
							);
						}
						return;
					}
					const name = await vscode.window.showInputBox({
						title: childKindTitle(kind),
						placeHolder: 'Имя',
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!name) {
						return;
					}
					try {
						addEdtMdChildNode(leaf.resourceUri.fsPath, CHILD_KIND_TO_EDT[kind], name.trim(), {
							tabularName: tabularSection,
						});
						await metadataTreeProvider.refresh();
						notifyQuiet(childKindAddedMessage(kind, name.trim()));
					} catch (e) {
						void vscode.window.showErrorMessage(
							(e instanceof Error ? e.message : String(e)).slice(0, CLI_ERR_PREVIEW)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.renameChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя переименовать.');
					if (!node) {
						return;
					}
					const newName = await vscode.window.showInputBox({
						title: 'Переименование',
						value: node.name,
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!newName || newName.trim() === node.name) {
						return;
					}
					await runChildNodeMutation(
						node,
						'rename',
						newName.trim(),
						`Переименовано: ${node.name} -> ${newName.trim()}`
					);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.deleteChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
					const selectedNode = getActiveMetadataSelection(item);
					if (selectedNode instanceof MetadataObjectNodeTreeItem && selectedNode.nodeKind === 'form') {
						await deleteObjectFormFromTree(selectedNode);
						return;
					}
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя удалить.');
					if (!node) {
						return;
					}
					const answer = await vscode.window.showWarningMessage(
						`Удалить «${node.name}»?`,
						{ modal: true },
						'Удалить'
					);
					if (answer !== 'Удалить') {
						return;
					}
					await runChildNodeMutation(node, 'delete', node.name, `Удалено: «${node.name}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.setChildNodeType',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'У этого узла типа нет.');
					if (!node) {
						return;
					}
					await editChildNodeType(node);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.duplicateChildNode',
			async (item?: MetadataObjectNodeTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveChildNodeForMutation(item, 'Этот узел нельзя дублировать.');
					if (!node) {
						return;
					}
					const newName = await vscode.window.showInputBox({
						title: 'Имя копии',
						value: `${node.name}Копия`,
						validateInput: (value) => (!value.trim() ? 'Введите имя.' : null),
					});
					if (!newName) {
						return;
					}
					await runChildNodeMutation(node, 'duplicate', newName.trim(), `Создана копия «${newName.trim()}»`);
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.cfe.borrowObject',
			async (item?: MetadataLeafTreeItem) => {
				await runMetadataMutation(async () => {
					const node = resolveSelectedMetadataLeaf(
						deps,
						item instanceof MetadataLeafTreeItem ? item : undefined
					);
					if (!node?.resourceUri) {
						void vscode.window.showInformationMessage('Выберите объект конфигурации.');
						return;
					}
					const root = currentRoot();
					if (!root) {
						return;
					}
					const tree = await loadProjectMetadataTree(context, root);
					const extensions = tree.sources.filter(
						(source) => source.kind === 'extension' && source.schemaSupported !== false
					);
					if (extensions.length === 0) {
						void vscode.window.showInformationMessage(
							'В проекте нет расширений: создайте его командой «Создать новое расширение».'
						);
						return;
					}
					const picked =
						extensions.length === 1
							? extensions[0]
							: (
									await vscode.window.showQuickPick(
										extensions.map((source) => ({ label: source.label, source })),
										{ placeHolder: 'В какое расширение добавить объект' }
									)
								)?.source;
					if (!picked) {
						return;
					}
					const extensionConfiguration = path.join(
						tree.projectRoot || root,
						picked.configurationXmlRelativePath
					);
					if (
						formatOfFile(node.resourceUri.fsPath) !== 'edt' ||
						formatOfFile(extensionConfiguration) !== 'edt'
					) {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					try {
						const extMdoText = await fs.readFile(extensionConfiguration, 'utf8');
						const extInfo = parseExtensionConfigurationMdo(extMdoText, extensionConfiguration);
						if (!extInfo) {
							void vscode.window.showErrorMessage('Выбранный проект не является расширением 1C:EDT.');
							return;
						}
						const singleModules =
							node.objectType === 'CommonModule' ||
							node.objectType === 'HTTPService' ||
							node.objectType === 'WebService' ||
							node.objectType === 'Bot'
								? [...getAvailableModulesForObjectKind(node.objectType)]
								: [];
						await adoptObjectToEdtExtension({
							sourceObjectMdoPath: node.resourceUri.fsPath,
							objectKind: node.objectType,
							objectName: node.name,
							extension: extInfo,
							modulesToExtend: singleModules,
						});
						notifyQuiet(`«${node.name}» добавлен в расширение ${picked.label}`);
						void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
					} catch (e) {
						void vscode.window.showErrorMessage(
							`Не удалось добавить объект в расширение. ${e instanceof Error ? e.message : String(e)}`.slice(
								0,
								400
							)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.supportRemove',
			async (item?: MetadataSourceTreeItem) => {
				await runMetadataMutation(async () => {
					const source = item instanceof MetadataSourceTreeItem ? item : undefined;
					if (!source?.configurationXmlAbs) {
						void vscode.window.showInformationMessage('Выберите конфигурацию в дереве.');
						return;
					}
					if (formatOfFile(source.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					const answer = await vscode.window.showWarningMessage(
						'Снять с поддержки все объекты конфигурации? Правила и файл поставки будут удалены,' +
							' обновление от поставщика станет недоступно.',
						'Снять с поддержки'
					);
					if (answer !== 'Снять с поддержки') {
						return;
					}
					try {
						await removeEdtSupport(source.configurationXmlAbs, source.supportGeneration);
						notifyQuiet('Конфигурация снята с поддержки');
						void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
					} catch (e) {
						void vscode.window.showErrorMessage(
							`Не удалось снять с поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
						);
					}
				});
			}
		),
		registerMetadataCommand(
			'1c-agy-tools.metadata.supportSetObjectMode',
			async (item?: vscode.TreeItem) => {
				await runMetadataMutation(async () => {
					const selected = getActiveMetadataSelection(item);
					const sourceNode = selected instanceof MetadataSourceTreeItem ? selected : undefined;
					if (sourceNode) {
						await setSupportRuleForConfiguration(sourceNode);
						return;
					}
					const childNode = selected instanceof MetadataObjectNodeTreeItem ? selected : undefined;
					const node =
						childNode?.owner ??
						resolveSelectedMetadataLeaf(
							deps,
							selected instanceof MetadataLeafTreeItem ? selected : undefined
						);
					if (!node?.resourceUri || !node.configurationXmlAbs) {
						void vscode.window.showInformationMessage('Выберите объект конфигурации.');
						return;
					}
					if (formatOfFile(node.configurationXmlAbs) !== 'edt') {
						void vscode.window.showWarningMessage(EDT_ONLY_MESSAGE);
						return;
					}
					const childDescriptor = childNode ? childSupportSubjectPath(childNode) : undefined;
					const elementKey =
						childNode && !childDescriptor
							? childSupportElementKey(childNode.nodeKind, childNode.name, childNode.tabularSectionName)
							: undefined;
					const subjectXml =
						childDescriptor && (await pathExistsAsync(childDescriptor))
							? childDescriptor
							: node.resourceUri.fsPath;
					const subjectName =
						childDescriptor || elementKey ? `${node.name}.${childNode?.name ?? ''}` : node.name;
					if (node.support !== 'locked' && node.support !== 'editable') {
						void vscode.window.showInformationMessage('Объект не на поддержке поставщика.');
						return;
					}
					if (!node.supportRulesOpen) {
						void vscode.window.showInformationMessage(
							'Возможность изменения конфигурации не включена: включите её в 1С:EDT, либо снимите конфигурацию с поддержки.'
						);
						return;
					}
					const picked = await askSupportRule(subjectName);
					if (!picked) {
						return;
					}
					const includeChildren = picked.children && !childDescriptor && !elementKey;
					try {
						const modeNum = Number(picked.mode);
						if (elementKey) {
							await setEdtSupportElementMode(subjectXml, elementKey, modeNum, node.supportGeneration);
						} else {
							await setEdtSupportObjectMode(subjectXml, modeNum, includeChildren, node.supportGeneration);
						}
						notifyQuiet(`«${subjectName}»: ${picked.label.toLowerCase()}`);
						void vscode.commands.executeCommand('1c-agy-tools.metadata.refresh');
					} catch (e) {
						void vscode.window.showErrorMessage(
							`Не удалось сменить режим поддержки. ${e instanceof Error ? e.message : String(e)}`.slice(0, 400)
						);
					}
				});
			}
		),
		registerMetadataCommand('1c-agy-tools.metadata.deleteExtension', async (item?: vscode.TreeItem) => {
			const selected = item instanceof MetadataSourceTreeItem ? item : getActiveMetadataSelection();
			const source = selected instanceof MetadataSourceTreeItem ? selected : undefined;
			if (!source || source.sourceKind !== 'extension') {
				void vscode.window.showInformationMessage('Выберите расширение в дереве.');
				return;
			}
			const root = currentRoot();
			const dir = sourceDirectoryOf(source);
			const mainXml = metadataTreeProvider.configurationXml;
			let mainDir: string | undefined;
			if (mainXml) {
				mainDir = formatOfFile(mainXml) === 'edt' ? edtProjectDirOf(mainXml) : path.dirname(mainXml);
			}
			const solutionRoot = root ? await resolveMetadataSolutionRoot(root).catch(() => root) : undefined;
			if (
				!root ||
				!solutionRoot ||
				!dir ||
				!(await isDirectoryAsync(dir)) ||
				!sameOrUnder(dir, solutionRoot) ||
				directoryKey(dir) === directoryKey(root) ||
				directoryKey(dir) === directoryKey(solutionRoot) ||
				(mainDir !== undefined && directoryKey(dir) === directoryKey(mainDir))
			) {
				void vscode.window.showErrorMessage('Удалить это расширение нельзя.');
				return;
			}
			const name = typeof source.label === 'string' ? source.label : source.sourceId;
			const answer = await vscode.window.showWarningMessage(
				`Удалить расширение «${name}»?`,
				{ modal: true },
				'Удалить'
			);
			if (answer !== 'Удалить') {
				return;
			}
			disposeWorkspaceMetadataIndexForRoot(dir);
			const wsDir = findEdtWorkspaceRootForProject(dir, solutionRoot);
			if (wsDir) {
				await detachProjectReliable(dir, wsDir, wsDir, new TaskOutputChain(true));
			}
			try {
				await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
			} catch (e) {
				const msg = e instanceof Error ? e.message : String(e);
				void vscode.window.showErrorMessage(msg.slice(0, CLI_ERR_PREVIEW));
				return;
			}
			const emptySlugDir = resolveEmptySchemeBSlugParent(dir, solutionRoot);
			if (emptySlugDir) {
				await fs.rmdir(emptySlugDir).catch(() => undefined);
			}
			invalidateProjectLayout(solutionRoot);
			clearProjectSolutionsModelCache();
			await metadataTreeProvider.refresh();
			void Promise.resolve(vscode.commands.executeCommand('1c-agy-tools.projects.refresh')).catch(() => undefined);
			notifyQuiet(`Расширение «${name}» удалено`);
		}),
	];
}

export type MetadataCompileKind = 'configuration' | 'extension' | 'processor' | 'report';

export interface MetadataCompileTarget {
	readonly kind: MetadataCompileKind;
	readonly sourceUri: vscode.Uri;
}

/** Возвращает каталог проекта 1C:EDT по пути к `src/Configuration/Configuration.mdo`. */
export function edtProjectDirOf(configurationMdo: string): string {
	return path.dirname(path.dirname(path.dirname(configurationMdo)));
}

/** Определяет каталог исходников корневого узла дерева метаданных. */
export function sourceDirectoryOf(item: MetadataSourceTreeItem): string | undefined {
	const descriptor = item.configurationXmlAbs;
	if (descriptor && formatOfFile(descriptor) === 'edt') {
		return edtProjectDirOf(descriptor);
	}
	return item.metadataRootAbs;
}

/** Вычисляет цель сборки (`.cf` / `.cfe` / `.epf` / `.erf`) для выбранного узла метаданных. */
export function metadataCompileTarget(item: unknown): MetadataCompileTarget | undefined {
	if (item instanceof MetadataSourceTreeItem) {
		const sourceDir = sourceDirectoryOf(item);
		if (!sourceDir) {
			return undefined;
		}
		if (item.sourceKind === 'main') {
			return { kind: 'configuration', sourceUri: vscode.Uri.file(sourceDir) };
		}
		if (item.sourceKind === 'extension') {
			return { kind: 'extension', sourceUri: vscode.Uri.file(sourceDir) };
		}
		return undefined;
	}

	if (item instanceof MetadataLeafTreeItem && item.resourceUri) {
		const sourceUri = vscode.Uri.file(path.dirname(item.resourceUri.fsPath));
		if (item.objectType === 'ExternalDataProcessor') {
			return { kind: 'processor', sourceUri };
		}
		if (item.objectType === 'ExternalReport') {
			return { kind: 'report', sourceUri };
		}
	}

	return undefined;
}
