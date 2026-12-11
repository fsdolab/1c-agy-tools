/**
 * Панель визуального редактора прав ролей (`Rights.rights` / `Ext/Rights.xml`) и RLS.
 *
 * Поддерживает:
 * - дедупликацию открытых вкладок по пути файла роли;
 * - автоматическое сканирование объектов конфигурации (форматы EDT и Конфигуратор XML);
 * - каскадные зависимости прав и редактирование ограничений RLS и шаблонов ограничений;
 * - сохранение по кнопке и по `Ctrl+S` через {@link registerFormPanel};
 * - отслеживание внешних изменений файла на диске.
 *
 * @module roleRightsPanel
 */

import { randomUUID } from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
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
	getRightsForObjectKind,
	parseObjectKindFromFullName,
	RIGHT_LABELS_RU,
	RIGHTS_BY_OBJECT_KIND,
	RLS_SUPPORTED_RIGHTS,
	type RightSpec,
} from './roleRightsSpec';
import {
	parseRoleRightsXml,
	resolveRoleRightsFilePath,
	serializeRoleRightsXml,
	type RoleObjectRights,
	type RoleRestrictionTemplate,
	type RoleRightEntry,
	type RoleRightsDocument,
} from './roleRightsXml';

const log = logger.scope('metadata');

/** Описание объекта конфигурации для дерева редактора прав. */
export interface RoleCatalogObject {
	/** Полное имя, например `Document.РасходТовара` или `Configuration.Имя`. */
	fullName: string;
	/** Вид объекта (`Document`, `Catalog`, `Attribute`, `TabularSection`, `Command`, `Configuration` и т.д.). */
	kind: string;
	/** Имя объекта. */
	name: string;
	/** Синоним (если задан). */
	synonym?: string;
	/** Полное имя родительского объекта (для подчинённых объектов и вложенных подсистем). */
	parentFullName?: string;
	/** Поля объекта (реквизиты, измерения, ресурсы, стандартные реквизиты) для подсказок в RLS. */
	fields?: readonly string[];
}

/** Входные параметры открытия панели прав роли. */
export interface OpenRoleRightsInput {
	roleName: string;
	roleDescriptorPath: string;
	configurationRoot?: string;
	configurationName?: string;
	objectsCatalog?: readonly RoleCatalogObject[];
}

interface RoleRightsInitialData {
	roleName: string;
	filePath: string;
	format: 'edt' | 'xml';
	document: RoleRightsDocument;
	objectsCatalog: RoleCatalogObject[];
	rightSpecsByKind: Record<string, readonly RightSpec[]>;
	rightLabelsRu: Readonly<Record<string, string>>;
	rlsSupportedRights: string[];
	categoryLabels: Readonly<Record<string, string>>;
	categoryOrder: readonly string[];
}

interface RoleRightsWebviewMessage {
	type?: string;
	document?: unknown;
}

const openPanelsByFile = new Map<string, vscode.WebviewPanel>();

function fileKey(filePath: string): string {
	const resolved = path.resolve(filePath);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Порядок и русские названия категорий верхнего уровня в дереве объектов. */
const CATEGORY_ENTRIES: ReadonlyArray<readonly [string, string]> = [
	['Configuration', 'Конфигурация'],
	['Subsystem', 'Подсистемы'],
	['SessionParameter', 'Параметры сеанса'],
	['CommonAttribute', 'Общие реквизиты'],
	['ExchangePlan', 'Планы обмена'],
	['FilterCriterion', 'Критерии отбора'],
	['CommonForm', 'Общие формы'],
	['CommonCommand', 'Общие команды'],
	['Constant', 'Константы'],
	['Catalog', 'Справочники'],
	['Document', 'Документы'],
	['Sequence', 'Последовательности'],
	['DocumentJournal', 'Журналы документов'],
	['Enum', 'Перечисления'],
	['Report', 'Отчёты'],
	['DataProcessor', 'Обработки'],
	['ChartOfCharacteristicTypes', 'Планы видов характеристик'],
	['ChartOfAccounts', 'Планы счетов'],
	['ChartOfCalculationTypes', 'Планы видов расчёта'],
	['InformationRegister', 'Регистры сведений'],
	['AccumulationRegister', 'Регистры накопления'],
	['AccountingRegister', 'Регистры бухгалтерии'],
	['CalculationRegister', 'Регистры расчёта'],
	['BusinessProcess', 'Бизнес-процессы'],
	['Task', 'Задачи'],
	['ExternalDataSource', 'Внешние источники данных'],
	['WebService', 'Web-сервисы'],
	['HTTPService', 'HTTP-сервисы'],
	['IntegrationService', 'Сервисы интеграции'],
	['SettingsStorage', 'Хранилища настроек'],
	['Bot', 'Боты'],
];

const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(CATEGORY_ENTRIES);
const CATEGORY_ORDER: string[] = CATEGORY_ENTRIES.map(([kind]) => kind);

/** Каталоги исходников -> вид объекта метаданных. */
const DIRECTORY_TO_KIND: ReadonlyArray<readonly [string, string]> = [
	['Subsystems', 'Subsystem'],
	['SessionParameters', 'SessionParameter'],
	['CommonAttributes', 'CommonAttribute'],
	['ExchangePlans', 'ExchangePlan'],
	['FilterCriteria', 'FilterCriterion'],
	['CommonForms', 'CommonForm'],
	['CommonCommands', 'CommonCommand'],
	['Constants', 'Constant'],
	['Catalogs', 'Catalog'],
	['Documents', 'Document'],
	['Sequences', 'Sequence'],
	['DocumentJournals', 'DocumentJournal'],
	['Enums', 'Enum'],
	['Reports', 'Report'],
	['DataProcessors', 'DataProcessor'],
	['ChartsOfCharacteristicTypes', 'ChartOfCharacteristicTypes'],
	['ChartsOfAccounts', 'ChartOfAccounts'],
	['ChartsOfCalculationTypes', 'ChartOfCalculationTypes'],
	['InformationRegisters', 'InformationRegister'],
	['AccumulationRegisters', 'AccumulationRegister'],
	['AccountingRegisters', 'AccountingRegister'],
	['CalculationRegisters', 'CalculationRegister'],
	['BusinessProcesses', 'BusinessProcess'],
	['Tasks', 'Task'],
	['ExternalDataSources', 'ExternalDataSource'],
	['WebServices', 'WebService'],
	['HTTPServices', 'HTTPService'],
	['IntegrationServices', 'IntegrationService'],
	['SettingsStorages', 'SettingsStorage'],
	['Bots', 'Bot'],
];

const METADATA_ARRAY_TAGS = new Set([
	'synonym',
	'v8:item',
	'attributes',
	'dimensions',
	'resources',
	'addressingAttributes',
	'accountingFlags',
	'extDimensionAccountingFlags',
	'columns',
	'tabularSections',
	'commands',
	'recalculations',
	'operations',
	'urlTemplates',
	'methods',
	'channels',
	'tables',
	'cubes',
	'dimensionTables',
	'fields',
	'functions',
	'standardAttributes',
	'Attribute',
	'Dimension',
	'Resource',
	'AddressingAttribute',
	'AccountingFlag',
	'ExtDimensionAccountingFlag',
	'Column',
	'TabularSection',
	'Command',
	'Recalculation',
	'Operation',
	'URLTemplate',
	'Method',
	'IntegrationServiceChannel',
	'Table',
	'Cube',
	'DimensionTable',
	'Field',
	'Function',
	'Subsystem',
]);

function createMetadataParser(): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: true,
		isArray: (tagName) => METADATA_ARRAY_TAGS.has(tagName),
	});
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function asRecordList(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
}

function textValue(value: unknown): string {
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (value && typeof value === 'object' && '#text' in value) {
		return String((value as Record<string, unknown>)['#text'] ?? '').trim();
	}
	return '';
}

function extractEdtSynonym(node: Record<string, unknown>): string | undefined {
	const list = asRecordList(node.synonym);
	let first: string | undefined;
	for (const entry of list) {
		const val = textValue(entry.value);
		if (!val) {
			continue;
		}
		if (!first) {
			first = val;
		}
		if (textValue(entry.key).toLowerCase() === 'ru') {
			return val;
		}
	}
	return first;
}

function extractXmlSynonym(props: Record<string, unknown>): string | undefined {
	const syn = asRecord(props.Synonym);
	if (!syn) {
		return undefined;
	}
	const items = asRecordList(syn['v8:item'] ?? syn.item);
	let first: string | undefined;
	for (const item of items) {
		const content = textValue(item['v8:content'] ?? item.content);
		if (!content) {
			continue;
		}
		if (!first) {
			first = content;
		}
		if (textValue(item['v8:lang'] ?? item.lang).toLowerCase() === 'ru') {
			return content;
		}
	}
	return first;
}

function inferConfigurationSourceDir(
	roleDescriptorPath: string,
	format: 'edt' | 'xml',
	explicitRoot?: string
): string | undefined {
	if (explicitRoot) {
		if (
			format === 'edt' &&
			fssync.existsSync(path.join(explicitRoot, 'src', 'Configuration', 'Configuration.mdo'))
		) {
			return path.join(explicitRoot, 'src');
		}
		return explicitRoot;
	}

	let current = path.dirname(path.resolve(roleDescriptorPath));
	for (let depth = 0; depth < 6; depth += 1) {
		if (format === 'edt' && fssync.existsSync(path.join(current, 'Configuration', 'Configuration.mdo'))) {
			return current;
		}
		if (format === 'xml' && fssync.existsSync(path.join(current, 'Configuration.xml'))) {
			return current;
		}
		const parent = path.dirname(current);
		if (parent === current) {
			break;
		}
		current = parent;
	}
	return undefined;
}

async function readXmlFileSafe(filePath: string): Promise<Record<string, unknown> | undefined> {
	try {
		const content = await fs.readFile(filePath, 'utf8');
		const parser = createMetadataParser();
		return parser.parse(content.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

function findFirstObjectNode(parsed: Record<string, unknown>, prefix: string): Record<string, unknown> | undefined {
	for (const [key, value] of Object.entries(parsed)) {
		if (key.startsWith('?')) {
			continue;
		}
		if (key === prefix || key.endsWith(`:${prefix}`)) {
			return asRecord(value);
		}
	}
	return undefined;
}

function collectEdtChildNodes(
	node: Record<string, unknown>,
	parentFullName: string,
	parentKind: string,
	out: RoleCatalogObject[],
	fieldsOut: string[]
): void {
	const pushChild = (
		items: unknown,
		segment: string,
		kind: string,
		collectAsField = false
	): Record<string, unknown>[] => {
		const list = asRecordList(items);
		for (const child of list) {
			const childName = textValue(child.name);
			if (!childName) {
				continue;
			}
			const fullName = `${parentFullName}.${segment}.${childName}`;
			out.push({
				fullName,
				kind,
				name: childName,
				synonym: extractEdtSynonym(child),
				parentFullName,
			});
			if (collectAsField) {
				fieldsOut.push(childName);
			}
		}
		return list;
	};

	pushChild(node.attributes, 'Attribute', 'Attribute', true);
	pushChild(node.dimensions, 'Dimension', parentKind === 'Cube' ? 'Dimension' : 'BasicFeature', true);
	pushChild(node.resources, 'Resource', parentKind === 'Cube' ? 'Resource' : 'BasicFeature', true);
	pushChild(node.addressingAttributes, 'AddressingAttribute', 'AddressingAttribute', true);
	pushChild(node.accountingFlags, 'AccountingFlag', 'AccountingFlag', true);
	pushChild(node.extDimensionAccountingFlags, 'ExtDimensionAccountingFlag', 'ExtDimensionAccountingFlag', true);
	pushChild(node.columns, 'Column', 'Column', true);
	pushChild(node.commands, 'Command', 'Command');
	pushChild(node.recalculations, 'Recalculation', 'Recalculation');
	pushChild(node.operations, 'Operation', 'Operation');
	pushChild(node.channels, 'IntegrationServiceChannel', 'IntegrationServiceChannel');
	pushChild(node.functions, 'Function', 'Function');

	for (const stdAttr of asRecordList(node.standardAttributes)) {
		const attrName = textValue(stdAttr.name);
		if (attrName) {
			fieldsOut.push(attrName);
		}
	}

	for (const ts of asRecordList(node.tabularSections)) {
		const tsName = textValue(ts.name);
		if (!tsName) {
			continue;
		}
		const tsFullName = `${parentFullName}.TabularSection.${tsName}`;
		out.push({
			fullName: tsFullName,
			kind: 'TabularSection',
			name: tsName,
			synonym: extractEdtSynonym(ts),
			parentFullName,
		});
		for (const tsAttr of asRecordList(ts.attributes)) {
			const attrName = textValue(tsAttr.name);
			if (!attrName) {
				continue;
			}
			out.push({
				fullName: `${tsFullName}.Attribute.${attrName}`,
				kind: 'Attribute',
				name: attrName,
				synonym: extractEdtSynonym(tsAttr),
				parentFullName: tsFullName,
			});
			fieldsOut.push(`${tsName}.${attrName}`);
		}
	}

	for (const urlTpl of asRecordList(node.urlTemplates)) {
		const tplName = textValue(urlTpl.name);
		if (!tplName) {
			continue;
		}
		for (const method of asRecordList(urlTpl.methods)) {
			const methodName = textValue(method.name);
			if (!methodName) {
				continue;
			}
			out.push({
				fullName: `${parentFullName}.URLTemplate.${tplName}.Method.${methodName}`,
				kind: 'Method',
				name: `${tplName}.${methodName}`,
				synonym: extractEdtSynonym(method),
				parentFullName,
			});
		}
	}

	for (const table of asRecordList(node.tables)) {
		const tableName = textValue(table.name);
		if (!tableName) {
			continue;
		}
		const tableFullName = `${parentFullName}.Table.${tableName}`;
		const tableFields: string[] = [];
		for (const field of asRecordList(table.fields)) {
			const fieldName = textValue(field.name);
			if (!fieldName) {
				continue;
			}
			tableFields.push(fieldName);
			out.push({
				fullName: `${tableFullName}.Field.${fieldName}`,
				kind: 'Field',
				name: fieldName,
				synonym: extractEdtSynonym(field),
				parentFullName: tableFullName,
			});
		}
		out.push({
			fullName: tableFullName,
			kind: 'Table',
			name: tableName,
			synonym: extractEdtSynonym(table),
			parentFullName,
			fields: tableFields,
		});
	}

	for (const cube of asRecordList(node.cubes)) {
		const cubeName = textValue(cube.name);
		if (!cubeName) {
			continue;
		}
		const cubeFullName = `${parentFullName}.Cube.${cubeName}`;
		out.push({
			fullName: cubeFullName,
			kind: 'Cube',
			name: cubeName,
			synonym: extractEdtSynonym(cube),
			parentFullName,
		});
		collectEdtChildNodes(cube, cubeFullName, 'Cube', out, []);
		for (const dimTable of asRecordList(cube.dimensionTables)) {
			const dimTableName = textValue(dimTable.name);
			if (!dimTableName) {
				continue;
			}
			out.push({
				fullName: `${cubeFullName}.DimensionTable.${dimTableName}`,
				kind: 'DimensionTable',
				name: dimTableName,
				synonym: extractEdtSynonym(dimTable),
				parentFullName: cubeFullName,
			});
		}
	}
}

function collectXmlChildNodes(
	childObjects: Record<string, unknown> | undefined,
	parentFullName: string,
	parentKind: string,
	out: RoleCatalogObject[],
	fieldsOut: string[]
): void {
	if (!childObjects) {
		return;
	}
	const pushChild = (
		tag: string,
		segment: string,
		kind: string,
		collectAsField = false
	): void => {
		for (const child of asRecordList(childObjects[tag])) {
			const props = asRecord(child.Properties);
			const childName = textValue(props?.Name ?? child.Name);
			if (!childName) {
				continue;
			}
			const fullName = `${parentFullName}.${segment}.${childName}`;
			out.push({
				fullName,
				kind,
				name: childName,
				synonym: props ? extractXmlSynonym(props) : undefined,
				parentFullName,
			});
			if (collectAsField) {
				fieldsOut.push(childName);
			}
		}
	};

	pushChild('Attribute', 'Attribute', 'Attribute', true);
	pushChild('Dimension', 'Dimension', parentKind === 'Cube' ? 'Dimension' : 'BasicFeature', true);
	pushChild('Resource', 'Resource', parentKind === 'Cube' ? 'Resource' : 'BasicFeature', true);
	pushChild('AddressingAttribute', 'AddressingAttribute', 'AddressingAttribute', true);
	pushChild('AccountingFlag', 'AccountingFlag', 'AccountingFlag', true);
	pushChild('ExtDimensionAccountingFlag', 'ExtDimensionAccountingFlag', 'ExtDimensionAccountingFlag', true);
	pushChild('Column', 'Column', 'Column', true);
	pushChild('Command', 'Command', 'Command');
	pushChild('Recalculation', 'Recalculation', 'Recalculation');
	pushChild('Operation', 'Operation', 'Operation');
	pushChild('IntegrationServiceChannel', 'IntegrationServiceChannel', 'IntegrationServiceChannel');
	pushChild('Function', 'Function', 'Function');

	for (const ts of asRecordList(childObjects.TabularSection)) {
		const tsProps = asRecord(ts.Properties);
		const tsName = textValue(tsProps?.Name);
		if (!tsName) {
			continue;
		}
		const tsFullName = `${parentFullName}.TabularSection.${tsName}`;
		out.push({
			fullName: tsFullName,
			kind: 'TabularSection',
			name: tsName,
			synonym: tsProps ? extractXmlSynonym(tsProps) : undefined,
			parentFullName,
		});
		const tsChildren = asRecord(ts.ChildObjects);
		for (const tsAttr of asRecordList(tsChildren?.Attribute)) {
			const attrProps = asRecord(tsAttr.Properties);
			const attrName = textValue(attrProps?.Name);
			if (!attrName) {
				continue;
			}
			out.push({
				fullName: `${tsFullName}.Attribute.${attrName}`,
				kind: 'Attribute',
				name: attrName,
				synonym: attrProps ? extractXmlSynonym(attrProps) : undefined,
				parentFullName: tsFullName,
			});
			fieldsOut.push(`${tsName}.${attrName}`);
		}
	}

	for (const urlTpl of asRecordList(childObjects.URLTemplate)) {
		const tplProps = asRecord(urlTpl.Properties);
		const tplName = textValue(tplProps?.Name);
		if (!tplName) {
			continue;
		}
		const tplChildren = asRecord(urlTpl.ChildObjects);
		for (const method of asRecordList(tplChildren?.Method)) {
			const mProps = asRecord(method.Properties);
			const methodName = textValue(mProps?.Name);
			if (!methodName) {
				continue;
			}
			out.push({
				fullName: `${parentFullName}.URLTemplate.${tplName}.Method.${methodName}`,
				kind: 'Method',
				name: `${tplName}.${methodName}`,
				synonym: mProps ? extractXmlSynonym(mProps) : undefined,
				parentFullName,
			});
		}
	}

	for (const table of asRecordList(childObjects.Table)) {
		const tProps = asRecord(table.Properties);
		const tableName = textValue(tProps?.Name);
		if (!tableName) {
			continue;
		}
		const tableFullName = `${parentFullName}.Table.${tableName}`;
		const tableFields: string[] = [];
		const tChildren = asRecord(table.ChildObjects);
		for (const field of asRecordList(tChildren?.Field)) {
			const fProps = asRecord(field.Properties);
			const fieldName = textValue(fProps?.Name);
			if (!fieldName) {
				continue;
			}
			tableFields.push(fieldName);
			out.push({
				fullName: `${tableFullName}.Field.${fieldName}`,
				kind: 'Field',
				name: fieldName,
				synonym: fProps ? extractXmlSynonym(fProps) : undefined,
				parentFullName: tableFullName,
			});
		}
		out.push({
			fullName: tableFullName,
			kind: 'Table',
			name: tableName,
			synonym: tProps ? extractXmlSynonym(tProps) : undefined,
			parentFullName,
			fields: tableFields,
		});
	}

	for (const cube of asRecordList(childObjects.Cube)) {
		const cProps = asRecord(cube.Properties);
		const cubeName = textValue(cProps?.Name);
		if (!cubeName) {
			continue;
		}
		const cubeFullName = `${parentFullName}.Cube.${cubeName}`;
		out.push({
			fullName: cubeFullName,
			kind: 'Cube',
			name: cubeName,
			synonym: cProps ? extractXmlSynonym(cProps) : undefined,
			parentFullName,
		});
		const cChildren = asRecord(cube.ChildObjects);
		collectXmlChildNodes(cChildren, cubeFullName, 'Cube', out, []);
		for (const dimTable of asRecordList(cChildren?.DimensionTable)) {
			const dtProps = asRecord(dimTable.Properties);
			const dtName = textValue(dtProps?.Name);
			if (!dtName) {
				continue;
			}
			out.push({
				fullName: `${cubeFullName}.DimensionTable.${dtName}`,
				kind: 'DimensionTable',
				name: dtName,
				synonym: dtProps ? extractXmlSynonym(dtProps) : undefined,
				parentFullName: cubeFullName,
			});
		}
	}
}

async function scanEdtSubsystems(
	subsystemsDir: string,
	parentFullName: string | undefined,
	out: RoleCatalogObject[]
): Promise<void> {
	let entries: fssync.Dirent[];
	try {
		entries = await fs.readdir(subsystemsDir, { withFileTypes: true });
	} catch {
		return;
	}
	entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
	for (const entry of entries) {
		if (!entry.isDirectory()) {
			continue;
		}
		const subDir = path.join(subsystemsDir, entry.name);
		const mdoPath = path.join(subDir, `${entry.name}.mdo`);
		const parsed = await readXmlFileSafe(mdoPath);
		const node = parsed ? findFirstObjectNode(parsed, 'Subsystem') : undefined;
		const name = (node ? textValue(node.name) : '') || entry.name;
		const fullName = parentFullName ? `${parentFullName}.Subsystem.${name}` : `Subsystem.${name}`;
		out.push({
			fullName,
			kind: 'Subsystem',
			name,
			synonym: node ? extractEdtSynonym(node) : undefined,
			parentFullName,
		});
		const nestedDir = path.join(subDir, 'Subsystems');
		if (fssync.existsSync(nestedDir)) {
			await scanEdtSubsystems(nestedDir, fullName, out);
		}
	}
}

async function scanXmlSubsystems(
	subsystemsDir: string,
	parentFullName: string | undefined,
	out: RoleCatalogObject[]
): Promise<void> {
	let entries: fssync.Dirent[];
	try {
		entries = await fs.readdir(subsystemsDir, { withFileTypes: true });
	} catch {
		return;
	}
	entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
	for (const entry of entries) {
		if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.xml')) {
			continue;
		}
		const baseName = path.basename(entry.name, path.extname(entry.name));
		const xmlPath = path.join(subsystemsDir, entry.name);
		const parsed = await readXmlFileSafe(xmlPath);
		const mdRoot = parsed ? findFirstObjectNode(parsed, 'MetaDataObject') : undefined;
		const node = mdRoot ? findFirstObjectNode(mdRoot, 'Subsystem') : undefined;
		const props = node ? asRecord(node.Properties) : undefined;
		const name = (props ? textValue(props.Name) : '') || baseName;
		const fullName = parentFullName ? `${parentFullName}.Subsystem.${name}` : `Subsystem.${name}`;
		out.push({
			fullName,
			kind: 'Subsystem',
			name,
			synonym: props ? extractXmlSynonym(props) : undefined,
			parentFullName,
		});
		const nestedDir = path.join(subsystemsDir, baseName, 'Subsystems');
		if (fssync.existsSync(nestedDir)) {
			await scanXmlSubsystems(nestedDir, fullName, out);
		}
	}
}

async function scanConfigurationCatalog(
	sourceDir: string | undefined,
	format: 'edt' | 'xml',
	explicitConfigName: string | undefined,
	doc: RoleRightsDocument
): Promise<RoleCatalogObject[]> {
	const catalog: RoleCatalogObject[] = [];
	let configName = explicitConfigName?.trim() || '';
	let configSynonym: string | undefined;

	if (sourceDir) {
		if (format === 'edt') {
			const cfgParsed = await readXmlFileSafe(path.join(sourceDir, 'Configuration', 'Configuration.mdo'));
			const cfgNode = cfgParsed ? findFirstObjectNode(cfgParsed, 'Configuration') : undefined;
			if (cfgNode) {
				if (!configName) {
					configName = textValue(cfgNode.name);
				}
				configSynonym = extractEdtSynonym(cfgNode);
			}
		} else {
			const cfgParsed = await readXmlFileSafe(path.join(sourceDir, 'Configuration.xml'));
			const mdRoot = cfgParsed ? findFirstObjectNode(cfgParsed, 'MetaDataObject') : undefined;
			const cfgNode = mdRoot ? findFirstObjectNode(mdRoot, 'Configuration') : undefined;
			const props = cfgNode ? asRecord(cfgNode.Properties) : undefined;
			if (props) {
				if (!configName) {
					configName = textValue(props.Name);
				}
				configSynonym = extractXmlSynonym(props);
			}
		}
	}

	const existingConfigObj = doc.objects.find(
		(obj) => obj.name === 'Configuration' || obj.name.startsWith('Configuration.')
	);
	const configFullName =
		existingConfigObj?.name ?? (configName ? `Configuration.${configName}` : 'Configuration');
	catalog.push({
		fullName: configFullName,
		kind: 'Configuration',
		name: configName || 'Конфигурация',
		synonym: configSynonym ?? 'Корневой узел конфигурации',
	});

	if (sourceDir) {
		for (const [dirName, kind] of DIRECTORY_TO_KIND) {
			const dirPath = path.join(sourceDir, dirName);
			if (!fssync.existsSync(dirPath)) {
				continue;
			}
			if (kind === 'Subsystem') {
				if (format === 'edt') {
					await scanEdtSubsystems(dirPath, undefined, catalog);
				} else {
					await scanXmlSubsystems(dirPath, undefined, catalog);
				}
				continue;
			}

			let entries: fssync.Dirent[];
			try {
				entries = await fs.readdir(dirPath, { withFileTypes: true });
			} catch {
				continue;
			}
			entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

			for (const entry of entries) {
				if (format === 'edt') {
					if (!entry.isDirectory()) {
						continue;
					}
					const mdoPath = path.join(dirPath, entry.name, `${entry.name}.mdo`);
					const parsed = await readXmlFileSafe(mdoPath);
					const node = parsed ? findFirstObjectNode(parsed, kind) : undefined;
					const objName = (node ? textValue(node.name) : '') || entry.name;
					const fullName = `${kind}.${objName}`;
					const fields: string[] = [];
					const children: RoleCatalogObject[] = [];
					if (node) {
						collectEdtChildNodes(node, fullName, kind, children, fields);
					}
					catalog.push({
						fullName,
						kind,
						name: objName,
						synonym: node ? extractEdtSynonym(node) : undefined,
						fields,
					});
					catalog.push(...children);
				} else {
					if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.xml')) {
						continue;
					}
					const baseName = path.basename(entry.name, path.extname(entry.name));
					const parsed = await readXmlFileSafe(path.join(dirPath, entry.name));
					const mdRoot = parsed ? findFirstObjectNode(parsed, 'MetaDataObject') : undefined;
					const node = mdRoot ? findFirstObjectNode(mdRoot, kind) : undefined;
					const props = node ? asRecord(node.Properties) : undefined;
					const objName = (props ? textValue(props.Name) : '') || baseName;
					const fullName = `${kind}.${objName}`;
					const fields: string[] = [];
					const children: RoleCatalogObject[] = [];
					if (node) {
						collectXmlChildNodes(asRecord(node.ChildObjects), fullName, kind, children, fields);
					}
					catalog.push({
						fullName,
						kind,
						name: objName,
						synonym: props ? extractXmlSynonym(props) : undefined,
						fields,
					});
					catalog.push(...children);
				}
			}
		}
	}

	return catalog;
}

function inferParentFullName(fullName: string): string | undefined {
	const parts = fullName.split('.');
	if (parts.length <= 2) {
		return undefined;
	}
	if (parts.length === 3 && (parts[2] === 'ExtDimensionTypes' || parts[2] === 'BaseCalculationTypes')) {
		return `${parts[0]}.${parts[1]}`;
	}
	if (parts.length >= 6 && parts[parts.length - 4] === 'URLTemplate' && parts[parts.length - 2] === 'Method') {
		return parts.slice(0, parts.length - 4).join('.');
	}
	return parts.slice(0, parts.length - 2).join('.');
}

function inferShortName(fullName: string): string {
	const parts = fullName.split('.');
	if (parts[0] === 'Configuration') {
		return parts[1] ?? 'Конфигурация';
	}
	return parts[parts.length - 1] ?? fullName;
}

function mergeCatalogWithDocumentObjects(
	baseCatalog: readonly RoleCatalogObject[],
	doc: RoleRightsDocument,
	configurationName?: string
): RoleCatalogObject[] {
	const byFullName = new Map<string, RoleCatalogObject>();
	for (const item of baseCatalog) {
		if (!byFullName.has(item.fullName)) {
			byFullName.set(item.fullName, { ...item });
		}
	}

	const hasConfig = Array.from(byFullName.values()).some((item) => item.kind === 'Configuration');
	if (!hasConfig) {
		const existingConfig = doc.objects.find(
			(obj) => obj.name === 'Configuration' || obj.name.startsWith('Configuration.')
		);
		const cfgFullName =
			existingConfig?.name ??
			(configurationName?.trim() ? `Configuration.${configurationName.trim()}` : 'Configuration');
		byFullName.set(cfgFullName, {
			fullName: cfgFullName,
			kind: 'Configuration',
			name: configurationName?.trim() || inferShortName(cfgFullName),
			synonym: 'Корневой узел конфигурации',
		});
	}

	for (const obj of doc.objects) {
		if (byFullName.has(obj.name)) {
			continue;
		}
		const kind = parseObjectKindFromFullName(obj.name);
		if (!kind) {
			continue;
		}
		const parentFullName = inferParentFullName(obj.name);
		if (parentFullName && !byFullName.has(parentFullName)) {
			const parentKind = parseObjectKindFromFullName(parentFullName);
			if (parentKind) {
				byFullName.set(parentFullName, {
					fullName: parentFullName,
					kind: parentKind,
					name: inferShortName(parentFullName),
					parentFullName: inferParentFullName(parentFullName),
				});
			}
		}
		byFullName.set(obj.name, {
			fullName: obj.name,
			kind,
			name: inferShortName(obj.name),
			parentFullName,
		});
	}

	return Array.from(byFullName.values());
}

function collectRightSpecsForCatalog(
	catalog: readonly RoleCatalogObject[],
	doc: RoleRightsDocument
): Record<string, readonly RightSpec[]> {
	const result: Record<string, readonly RightSpec[]> = { ...RIGHTS_BY_OBJECT_KIND };
	for (const item of catalog) {
		if (!(item.kind in result)) {
			result[item.kind] = getRightsForObjectKind(item.kind);
		}
	}
	for (const obj of doc.objects) {
		const kind = parseObjectKindFromFullName(obj.name);
		if (kind && !(kind in result)) {
			result[kind] = getRightsForObjectKind(kind);
		}
	}
	return result;
}

function sanitizeIncomingDocument(raw: unknown, fallbackVersion?: string): RoleRightsDocument | string {
	if (!raw || typeof raw !== 'object') {
		return 'Некорректная структура документа прав роли.';
	}
	const obj = raw as Record<string, unknown>;
	const objects: RoleObjectRights[] = [];
	if (Array.isArray(obj.objects)) {
		for (const rawEntry of obj.objects) {
			if (!rawEntry || typeof rawEntry !== 'object') {
				continue;
			}
			const entry = rawEntry as Record<string, unknown>;
			const name = typeof entry.name === 'string' ? entry.name.trim() : '';
			if (!name) {
				continue;
			}
			const rights: RoleRightEntry[] = [];
			if (Array.isArray(entry.rights)) {
				for (const rawRight of entry.rights) {
					if (!rawRight || typeof rawRight !== 'object') {
						continue;
					}
					const r = rawRight as Record<string, unknown>;
					const rightName = typeof r.name === 'string' ? r.name.trim() : '';
					if (!rightName) {
						continue;
					}
					const restrictionsByCondition = Array.isArray(r.restrictionsByCondition)
						? r.restrictionsByCondition
								.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
								.map((item) => ({
									fields: Array.isArray(item.fields)
										? item.fields
												.filter((f): f is string => typeof f === 'string')
												.map((f) => f.trim())
												.filter(Boolean)
										: [],
									condition: typeof item.condition === 'string' ? item.condition : '',
								}))
						: [];
					rights.push({
						name: rightName,
						value: Boolean(r.value),
						restrictionsByCondition,
					});
				}
			}
			if (rights.length > 0) {
				objects.push({ name, rights });
			}
		}
	}

	const restrictionTemplates: RoleRestrictionTemplate[] = [];
	if (Array.isArray(obj.restrictionTemplates)) {
		for (const rawTpl of obj.restrictionTemplates) {
			if (!rawTpl || typeof rawTpl !== 'object') {
				continue;
			}
			const tpl = rawTpl as Record<string, unknown>;
			const name = typeof tpl.name === 'string' ? tpl.name.trim() : '';
			const condition = typeof tpl.condition === 'string' ? tpl.condition : '';
			if (!name && !condition) {
				continue;
			}
			restrictionTemplates.push({ name, condition });
		}
	}

	const version = typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : fallbackVersion;
	return {
		setForNewObjects: Boolean(obj.setForNewObjects),
		setForAttributesByDefault: Boolean(obj.setForAttributesByDefault),
		independentRightsOfChildObjects: Boolean(obj.independentRightsOfChildObjects),
		objects,
		restrictionTemplates,
		...(version ? { version } : {}),
	};
}

/**
 * Открывает визуальный редактор прав роли (`Rights.rights` / `Ext/Rights.xml`) и RLS.
 */
export async function openRoleRightsPanel(
	context: vscode.ExtensionContext,
	input: OpenRoleRightsInput
): Promise<void> {
	const { filePath, format } = resolveRoleRightsFilePath(input.roleDescriptorPath);
	const key = fileKey(filePath);
	const existingPanel = openPanelsByFile.get(key);
	if (existingPanel) {
		existingPanel.reveal(existingPanel.viewColumn ?? vscode.ViewColumn.Active);
		return;
	}

	let doc: RoleRightsDocument;
	let knownVersion = await metadataFileVersion(filePath);
	try {
		const rawXml = await fs.readFile(filePath, 'utf8');
		doc = parseRoleRightsXml(rawXml);
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
			doc = {
				setForNewObjects: false,
				setForAttributesByDefault: true,
				independentRightsOfChildObjects: false,
				objects: [],
				restrictionTemplates: [],
			};
		} else {
			const msg = error instanceof Error ? error.message : String(error);
			void vscode.window.showErrorMessage(`Не удалось прочитать файл прав роли: ${msg}`);
			return;
		}
	}

	const baseCatalog = input.objectsCatalog
		? [...input.objectsCatalog]
		: await scanConfigurationCatalog(
				inferConfigurationSourceDir(input.roleDescriptorPath, format, input.configurationRoot),
				format,
				input.configurationName,
				doc
			);
	const objectsCatalog = mergeCatalogWithDocumentObjects(baseCatalog, doc, input.configurationName);
	const initialData: RoleRightsInitialData = {
		roleName: input.roleName,
		filePath,
		format,
		document: doc,
		objectsCatalog,
		rightSpecsByKind: collectRightSpecsForCatalog(objectsCatalog, doc),
		rightLabelsRu: RIGHT_LABELS_RU,
		rlsSupportedRights: Array.from(RLS_SUPPORTED_RIGHTS),
		categoryLabels: CATEGORY_LABELS,
		categoryOrder: CATEGORY_ORDER,
	};

	const webviewRoot = vscode.Uri.joinPath(context.extensionUri, 'resources', 'webview');
	const panel = vscode.window.createWebviewPanel(
		'1cRoleRightsEditor',
		`Права роли: ${input.roleName}`,
		vscode.ViewColumn.Active,
		{
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [webviewRoot],
		}
	);
	openPanelsByFile.set(key, panel);
	registerFormPanel(panel);

	const watcher: MetadataFileWatch = watchMetadataFile(filePath, knownVersion);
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

	let currentVersion = doc.version;
	messageSubscription = panel.webview.onDidReceiveMessage(
		async (msg: RoleRightsWebviewMessage) => {
			if (!msg || typeof msg !== 'object') {
				return;
			}
			if (msg.type === 'save') {
				const sanitized = sanitizeIncomingDocument(msg.document, currentVersion);
				if (typeof sanitized === 'string') {
					void panel.webview.postMessage({ type: 'saved', ok: false, error: sanitized });
					return;
				}
				try {
					await watcher.run(async () => {
						await fs.mkdir(path.dirname(filePath), { recursive: true });
						const xmlOut = serializeRoleRightsXml(sanitized);
						await fs.writeFile(filePath, xmlOut, 'utf8');
						knownVersion = await metadataFileVersion(filePath);
						await watcher.remember();
					});
					currentVersion = sanitized.version;
					notifyMetadataFilesChanged([filePath]);
					void panel.webview.postMessage({ type: 'saved', ok: true, document: sanitized });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					log.error(`Ошибка сохранения файла прав ${filePath}: ${message}`);
					void panel.webview.postMessage({ type: 'saved', ok: false, error: message });
				}
				return;
			}
			if (msg.type === 'reload') {
				try {
					await watcher.remember();
					const rawXml = await fs.readFile(filePath, 'utf8');
					const reloaded = parseRoleRightsXml(rawXml);
					currentVersion = reloaded.version;
					const mergedCatalog = mergeCatalogWithDocumentObjects(baseCatalog, reloaded, input.configurationName);
					void panel.webview.postMessage({
						type: 'reloaded',
						ok: true,
						document: reloaded,
						objectsCatalog: mergedCatalog,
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
	initialData: RoleRightsInitialData
): Promise<string> {
	const templateUri = vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'role-rights.html');
	const bytes = await vscode.workspace.fs.readFile(templateUri);
	const template = new TextDecoder('utf-8').decode(bytes);
	const agyCssUri = agyUiCssUri(webview, extensionUri);
	const uiTheme = readAgyUiThemeConfig();
	const baseCssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'metadata-object.css')
	);
	const cssUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'role-rights.css')
	);
	const jsUri = webview.asWebviewUri(
		vscode.Uri.joinPath(extensionUri, 'resources', 'webview', 'role-rights.js')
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
		.replaceAll('{{ROLE_NAME}}', () => escapeHtml(initialData.roleName))
		.replaceAll('{{FILE_PATH}}', () => escapeHtml(initialData.filePath))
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
