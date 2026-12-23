/**
 * Дерево метаданных проекта: источники (основная конфигурация и расширения), группы и объекты (нативный разбор 1C:EDT).
 * @module metadataTreeView
 */

import { CONVENTIONAL_PATHS } from '../../shared/projectPaths';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { logger } from '../../shared/logger';
import { canAddMetadataObjectForContext } from './metadataBoilerplateNames';
import {
	loadProjectMetadataTree,
	resolveMetadataOpen,
	type MetadataItemDto,
	type MetadataObjectOpen,
	type MetadataSourceDto,
	type ProjectMetadataTreeDto,
} from './metadataTreeService';
import { isSameOrUnderSolutionPath } from './metadataSolutionRoot';
import { WorkspaceMetadataIndexHost } from './workspaceMetadataIndexHost';
import { readEdtObjectProperties, readEdtObjectStructure } from './edtMdoParser';
import { resolveEdtTemplateDir, type EdtTemplateOwnerTarget } from './edtMdoMutator';
import { readEdtObjectSupportStates } from './edtSupportRules';
import { offerGithubTokenOnRateLimit } from '../../shared/githubToken';
import { configurationScope, type ConfigurationScope } from '../../shared/activeConfiguration';
import { externalEntry, resolveProjectLayout, type ExternalRoot, type ProjectLayout } from '../../shared/projectLayout';
import { currentRoot, outsideProject, sameProjectRoot } from '../../shared/workspaceProjects';
import { METADATA_EXPANDED_SOURCES_STATE, projectMemento } from '../../shared/projectState';
import { ADOPTED_HINT, SUPPORT_HINTS, adoptedIcon, initAdoptedIcons, isAdopted, supportIcon } from './objectBelonging';
import {
	childKindHasType,
	childKindIsMutatable,
	childKindOfSection,
	childKindSupportsDuplicate,
	childSupportElementKey,
} from './metadataChildMutations';
import {
	METADATA_OBJECT_NON_EXPANDABLE_TYPES,
	METADATA_SECTION_TITLE_BY_SOURCE,
	METADATA_OBJECT_SECTION_SOURCES_BY_TYPE,
	type MetadataObjectSectionSource,
} from './edtObjectRegistry';
import { templateMenuToken, type TemplateMenuToken } from '../spreadsheet/templateContent';
import { isPredefinedSupportedKind } from './predefinedSpec';
import {
	formatOfFile,
	formModuleFileOf,
	moduleFileOf,
	nestedSubsystemFileOf,
	nestedSubsystemsDirectoryOf,
	objectDirectoryOf,
} from '../../shared/objectPaths';

const log = logger.scope('metadata');

function supportEnabled(): boolean {
	return vscode.workspace.getConfiguration('1c-agy-tools').get<boolean>('metadata.supportEnabled') !== false;
}

interface MdObjectStructureDto {
	readonly kind: string;
	readonly internalName: string;
	readonly attributes: Array<{ name: string; synonym: string; comment: string }>;
	readonly tabularSections: Array<{
		name: string;
		synonym: string;
		comment: string;
		attributes: Array<{ name: string; synonym: string; comment: string }>;
	}>;
	readonly forms: string[];
	readonly commands: string[];
	readonly templates: string[];
	readonly values?: unknown[];
	readonly columns?: unknown[];
	readonly accountingFlags?: unknown[];
	readonly extDimensionAccountingFlags?: unknown[];
	readonly dimensions?: unknown[];
	readonly resources?: unknown[];
	readonly recalculations?: unknown[];
	readonly addressingAttributes?: unknown[];
	readonly operations?: unknown[];
	readonly urlTemplates?: unknown[];
	readonly channels?: unknown[];
	readonly tables?: unknown[];
	readonly cubes?: unknown[];
	readonly functions?: unknown[];
	readonly nestedTemplates?: Readonly<Record<string, ReadonlyArray<{ name: string; templateType?: string; contentFile?: string }>>>;
}

const METADATA_OBJECT_TYPE_ALIASES: Record<string, string> = {
	BusinessProcesses: 'BusinessProcess',
	Catalogs: 'Catalog',
	Documents: 'Document',
	DocumentJournals: 'DocumentJournal',
	Enums: 'Enum',
	Reports: 'Report',
	DataProcessors: 'DataProcessor',
	ChartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ChartsOfAccounts: 'ChartOfAccounts',
	ChartsOfCalculationTypes: 'ChartOfCalculationTypes',
	InformationRegisters: 'InformationRegister',
	AccumulationRegisters: 'AccumulationRegister',
	AccountingRegisters: 'AccountingRegister',
	CalculationRegisters: 'CalculationRegister',
	Tasks: 'Task',
	ExternalDataSources: 'ExternalDataSource',
	ExchangePlans: 'ExchangePlan',
	FilterCriteria: 'FilterCriterion',
	SettingsStorages: 'SettingsStorage',
	WebServices: 'WebService',
	HTTPServices: 'HTTPService',
	IntegrationServices: 'IntegrationService',
	Bots: 'Bot',
};

interface HttpUrlTemplateMethodInfo {
	readonly name: string;
	readonly httpMethod: string;
	readonly handler: string;
}

/**
 * Читает методы шаблонов URL HTTP-сервиса из `.mdo` (EDT) или `.xml` (выгрузка конфигуратора).
 */
function readHttpUrlTemplateMethods(objectFileFsPath: string): Map<string, HttpUrlTemplateMethodInfo[]> {
	const result = new Map<string, HttpUrlTemplateMethodInfo[]>();
	if (!fs.existsSync(objectFileFsPath)) {
		return result;
	}
	let xml = '';
	try {
		xml = fs.readFileSync(objectFileFsPath, 'utf8');
	} catch {
		return result;
	}
	const readTag = (block: string, tag: string): string => {
		const m = new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i').exec(block);
		return m?.[1]?.trim() ?? '';
	};
	if (objectFileFsPath.toLowerCase().endsWith('.mdo')) {
		const tplRe = /<urlTemplates\b[^>]*>([\s\S]*?)<\/urlTemplates>/g;
		let tplMatch: RegExpExecArray | null;
		while ((tplMatch = tplRe.exec(xml)) !== null) {
			const tplBody = tplMatch[1];
			const tplName = readTag(tplBody, 'name');
			if (!tplName) {
				continue;
			}
			const methods: HttpUrlTemplateMethodInfo[] = [];
			const mRe = /<methods\b[^>]*>([\s\S]*?)<\/methods>/g;
			let mMatch: RegExpExecArray | null;
			while ((mMatch = mRe.exec(tplBody)) !== null) {
				const mBody = mMatch[1];
				const name = readTag(mBody, 'name');
				if (!name) {
					continue;
				}
				methods.push({
					name,
					httpMethod: readTag(mBody, 'httpMethod') || name,
					handler: readTag(mBody, 'handler'),
				});
			}
			if (methods.length > 0) {
				result.set(tplName, methods);
			}
		}
		return result;
	}
	// Формат выгрузки конфигуратора (.xml)
	const xmlTplRe = /<URLTemplate\b[^>]*>([\s\S]*?)<\/URLTemplate>/g;
	let xmlTplMatch: RegExpExecArray | null;
	while ((xmlTplMatch = xmlTplRe.exec(xml)) !== null) {
		const tplBody = xmlTplMatch[1];
		const tplName = readTag(tplBody, 'Name');
		if (!tplName) {
			continue;
		}
		const methods: HttpUrlTemplateMethodInfo[] = [];
		const mRe = /<Method\b[^>]*>([\s\S]*?)<\/Method>/g;
		let mMatch: RegExpExecArray | null;
		while ((mMatch = mRe.exec(tplBody)) !== null) {
			const mBody = mMatch[1];
			const name = readTag(mBody, 'Name');
			if (!name) {
				continue;
			}
			methods.push({
				name,
				httpMethod: readTag(mBody, 'HTTPMethod') || name,
				handler: readTag(mBody, 'Handler'),
			});
		}
		if (methods.length > 0) {
			result.set(tplName, methods);
		}
	}
	return result;
}

function normalizeMetadataObjectType(objectType: string): string {
	return METADATA_OBJECT_TYPE_ALIASES[objectType] ?? objectType;
}

/** Общая форма — сама объект, не узел «Формы» у справочника. */
export function isMetadataCommonForm(objectType: string): boolean {
	return normalizeMetadataObjectType(objectType) === 'CommonForm';
}

/** Вид модуля объекта метаданных, доступного для открытия из дерева. */
export type ObjectModuleKind =
	| 'object'
	| 'manager'
	| 'recordset'
	| 'valueManager'
	| 'module'
	| 'form';

interface ObjectModuleDescriptor {
	/** Токен в contextValue листа для when-условия пункта меню. */
	readonly contextToken: string;
}

const OBJECT_MODULE_DESCRIPTORS: Record<ObjectModuleKind, ObjectModuleDescriptor> = {
	object: { contextToken: 'mdObjModule' },
	manager: { contextToken: 'mdMgrModule' },
	recordset: { contextToken: 'mdRecModule' },
	valueManager: { contextToken: 'mdValModule' },
	module: { contextToken: 'mdModule' },
	form: { contextToken: 'mdFormModule' },
};

/**
 * Виды модулей по нормализованному типу объекта (формат выгрузки конфигуратора:
 * модули лежат файлами в `<Объект>/Ext`). Набор фиксирован по типу — пункты меню
 * стабильны и не зависят от наличия файла модуля на диске. Проверено по реальной
 * выгрузке (БСП 3.1): модули нигде не объявляются в XML, только файлами в `Ext`.
 */
const OBJECT_MODULE_KINDS_BY_TYPE: Record<string, ObjectModuleKind[]> = {
	Catalog: ['object', 'manager'],
	Document: ['object', 'manager'],
	Report: ['object', 'manager'],
	DataProcessor: ['object', 'manager'],
	ChartOfCharacteristicTypes: ['object', 'manager'],
	ChartOfAccounts: ['object', 'manager'],
	ChartOfCalculationTypes: ['object', 'manager'],
	ExchangePlan: ['object', 'manager'],
	BusinessProcess: ['object', 'manager'],
	Task: ['object', 'manager'],
	InformationRegister: ['recordset', 'manager'],
	AccumulationRegister: ['recordset', 'manager'],
	AccountingRegister: ['recordset', 'manager'],
	CalculationRegister: ['recordset', 'manager'],
	DocumentJournal: ['manager'],
	Enum: ['manager'],
	FilterCriterion: ['manager'],
	SettingsStorage: ['manager'],
	Constant: ['valueManager', 'manager'],
	CommonModule: ['module'],
	HTTPService: ['module'],
	WebService: ['module'],
	Bot: ['module'],
	CommonForm: ['form'],
};

/** Виды модулей, доступных для типа объекта метаданных (пусто — модулей нет). */
export function objectModuleKindsForType(objectType: string): ObjectModuleKind[] {
	return OBJECT_MODULE_KINDS_BY_TYPE[normalizeMetadataObjectType(objectType)] ?? [];
}

/**
 * Команда щелчка по объекту - главное содержимое: форма, модуль, иначе свойства.
 *
 * Повторный щелчок ничего не дублирует: вкладка ищется по объекту в реестре
 * открытых вкладок, поэтому двойной щелчок показывает ту же вкладку, а не вторую.
 */
export function defaultMetadataLeafOpenCommand(item: MetadataLeafTreeItem): string | undefined {
	if (!item.resourceUri) {
		return undefined;
	}
	const type = normalizeMetadataObjectType(item.objectType);
	if (isMetadataCommonForm(type)) {
		return '1c-agy-tools.metadata.openForm';
	}
	if (type === 'CommonTemplate') {
		return '1c-agy-tools.metadata.openTemplate';
	}
	if (objectModuleKindsForType(type).includes('module')) {
		return '1c-agy-tools.metadata.openModule';
	}
	return '1c-agy-tools.metadata.openProperties';
}

function assignMetadataLeafOpenCommand(item: MetadataLeafTreeItem): void {
	const command = defaultMetadataLeafOpenCommand(item);
	if (!command) {
		return;
	}
	item.command = {
		command,
		title: 'Открыть',
		arguments: [item],
	};
}

/**
 * Признак формата в contextValue: команды, которых у проекта EDT нет (проверка
 * выгрузки, заимствование в расширение), в меню требуют признак конфигуратора.
 */
function withFormatToken(contextValue: string, file: string | undefined): string {
	if (!file) {
		return contextValue;
	}
	return `${contextValue} ${formatOfFile(file) === 'edt' ? 'mdEdt' : 'mdDesigner'}`;
}

/** У объекта бывают реквизиты или табличные части. */
export function objectAcceptsChildNodes(objectType: string): boolean {
	const sources = METADATA_OBJECT_SECTION_SOURCES_BY_TYPE[normalizeMetadataObjectType(objectType)];
	return !!sources && (sources.includes('attributes') || sources.includes('tabularSections'));
}

/** Абсолютный путь к файлу модуля объекта: раскладку решает формат файла описания. */
export function objectModuleFilePath(objectXmlFsPath: string, kind: ObjectModuleKind): string {
	if (kind === 'form') {
		return formModuleFileOf(objectXmlFsPath);
	}
	return moduleFileOf(objectXmlFsPath, kind === 'recordset' ? 'recordSet' : kind);
}

/** Корень дерева: основная конфигурация, расширение или блок внешних отчётов/обработок. */
export class MetadataSourceTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		label: string,
		public readonly sourceKind: string,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined,
		expanded?: boolean,
		/** Правило поддержки самого корня конфигурации: locked либо editable. */
		public readonly support?: string,
		/** Возможность изменения включена конфигуратором: без неё правила не правятся. */
		public readonly supportEditingEnabled?: boolean,
		/** Отпечаток правил поддержки: правка сверяется с ним. */
		public readonly supportGeneration?: string,
		/** Версия формата, не поддерживаемая анализатором: узел без состава. */
		public readonly unsupportedSchemaVersion?: string,
		version?: string
	) {
		const shown = version?.trim();
		super(
			label,
			(expanded ?? sourceKind === 'main')
				? vscode.TreeItemCollapsibleState.Expanded
				: vscode.TreeItemCollapsibleState.Collapsed
		);
		this.contextValue = 'metadataSource';
		if (shown) {
			this.description = shown;
		}
		if (unsupportedSchemaVersion !== undefined) {
			// Состав не прочитан: из действий остаются файл выгрузки и сборка
			this.contextValue = 'metadataSourceUnsupported';
		} else if (sourceKind === 'main' || sourceKind === 'extension') {
			this.contextValue = 'metadataSourceConfigLike';
		} else if (sourceKind === 'externalErf' || sourceKind === 'externalEpf') {
			this.contextValue = 'metadataSourceExternalArtifact';
		}
		if (sourceKind === 'main') {
			this.contextValue = `${this.contextValue} mdMainSource`;
		} else if (sourceKind === 'extension') {
			this.contextValue = `${this.contextValue} metadataExtensionRoot`;
		}
		const onSupport = support === 'locked' || support === 'editable' || supportEditingEnabled === true;
		if (onSupport) {
			this.contextValue = `${this.contextValue} mdSupportRules`;
		}
		// Правило корня ставится, пока конфигуратор включил возможность изменения
		if (supportEditingEnabled === true) {
			this.contextValue = `${this.contextValue} mdSupportRule`;
		}
		this.contextValue = withFormatToken(this.contextValue, configurationXmlAbs);
		this.iconPath = new vscode.ThemeIcon('root-folder');
		if (onSupport) {
			this.tooltip = supportEditingEnabled === true
				? `Конфигурация поставщика, возможность изменения включена. Правило корня: ${
					support === 'editable' ? 'редактируется с сохранением поддержки' : 'не редактируется'
				}`
				: 'Конфигурация поставщика: возможность изменения включают в конфигураторе.'
					+ ' Из дерева метаданных доступно только снятие с поддержки';
		}
	}
}

/** Узел под расширением чужого формата вместо состава. */
export class MetadataSourceNoteTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		schemaVersion: string
	) {
		super(
			schemaVersion
				? `Формат выгрузки ${schemaVersion} не поддерживается, состав не показан`
				: 'Формат выгрузки не определён, состав не показан',
			vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = 'metadataSourceNote';
		this.iconPath = new vscode.ThemeIcon('warning');
	}
}

/** Пояснение без ошибки: те же копирование и журнал, что у сообщения о сбое. */
export class MetadataNoticeTreeItem extends vscode.TreeItem {
	constructor(
		/** Текст пояснения: его копирует команда строки. */
		public readonly noticeText: string
	) {
		super(noticeText, vscode.TreeItemCollapsibleState.None);
		this.contextValue = 'metadataNotice';
		this.iconPath = new vscode.ThemeIcon('info');
	}
}

/** Ошибка чтения дерева: в подписи первая строка текста, подробности остаются в журнале. */
export class MetadataErrorTreeItem extends vscode.TreeItem {
	constructor(
		/** Текст ошибки целиком: копируется вместе с подробностями. */
		public readonly errorText: string
	) {
		super(errorText.split(/\r?\n/)[0], vscode.TreeItemCollapsibleState.None);
		this.contextValue = 'metadataError';
		this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
	}
}

/** Группа типов метаданных (Общие, Справочники, …). */
export class MetadataMdGroupTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		label: string,
		iconHint: string,
		hasItems: boolean,
		nestedSubgroupLayout: boolean,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined
	) {
		super(
			label,
			nestedSubgroupLayout
				? vscode.TreeItemCollapsibleState.Collapsed
				: hasItems
					? vscode.TreeItemCollapsibleState.Collapsed
					: vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = contextValueForMetadataGroup(sourceId, groupId);
		this.iconPath = themeIconFromGroupHint(iconHint);
	}
}

/** Подгруппа внутри «Общие» или «Документы». */
export class MetadataMdSubgroupTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		public readonly subgroupId: string,
		label: string,
		iconHint: string,
		hasItems: boolean,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined
	) {
		super(
			label,
			hasItems ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
		);
		this.contextValue = contextValueForMetadataSubgroup(sourceId, groupId, subgroupId);
		this.iconPath = themeIconFromGroupHint(iconHint);
	}
}

/** Лист: объект метаданных или внешний отчёт/обработка. */
/**
 * Файл принадлежит объекту метаданных: это сам XML объекта либо файл из каталога рядом с ним.
 * Выгрузка кладёт модули, формы и макеты объекта в каталог с тем же именем, что у XML.
 */
export function metadataObjectOwnsFile(objectXmlAbs: string, fileAbs: string): boolean {
	const object = path.normalize(objectXmlAbs);
	const file = path.normalize(fileAbs);
	if (object.toLowerCase() === file.toLowerCase()) {
		return true;
	}
	const dir = objectDirectoryOf(object) + path.sep;
	return file.toLowerCase().startsWith(dir.toLowerCase());
}

/** Каталог раздела в выгрузке -> раздел объекта в дереве. */
const SECTION_KIND_BY_OBJECT_SUBDIR: Readonly<Record<string, MetadataSectionKind>> = {
	forms: 'forms',
	commands: 'commands',
	templates: 'templates',
};

/**
 * Узел объекта, которому принадлежит файл: раздел и имя.
 *
 * Выгрузка раскладывает формы, команды и макеты одинаково: `<Объект>/<Раздел>/<Имя>.xml` рядом с
 * каталогом `<Объект>/<Раздел>/<Имя>/…`, где лежат содержимое и модуль. Поэтому и файл описания,
 * и содержимое, и модуль ведут к одному узлу дерева.
 *
 * <p>У общей формы и общего модуля такого раздела нет - они сами объекты метаданных.
 */
export function objectChildFromFilePath(
	objectXmlAbs: string,
	fileAbs: string
): { readonly sectionKind: MetadataSectionKind; readonly name: string } | undefined {
	const dir = objectDirectoryOf(path.normalize(objectXmlAbs)) + path.sep;
	const file = path.normalize(fileAbs);
	if (!file.toLowerCase().startsWith(dir.toLowerCase())) {
		return undefined;
	}
	const parts = file.slice(dir.length).split(path.sep);
	const sectionKind = parts.length >= 2 ? SECTION_KIND_BY_OBJECT_SUBDIR[parts[0].toLowerCase()] : undefined;
	if (!sectionKind) {
		return undefined;
	}
	const name = parts[1].replace(/\.[^.]+$/, '');
	return name.length > 0 ? { sectionKind, name } : undefined;
}

export class MetadataLeafTreeItem extends vscode.TreeItem {
	constructor(
		public readonly sourceId: string,
		public readonly groupId: string,
		public readonly subgroupId: string | undefined,
		public readonly objectType: string,
		public readonly name: string,
		public readonly relativePath: string | undefined,
		/** Принадлежность объекта расширения; у основной конфигурации пусто. */
		public readonly objectBelonging: string | undefined,
		workspaceRoot: string,
		extensionUri: vscode.Uri,
		public readonly configurationXmlAbs: string | undefined,
		public readonly metadataRootAbs: string | undefined,
		/** Необязательная цель открытия из дерева метаданных; клик работает и без неё. */
		public readonly open?: MetadataObjectOpen,
		/** Поддержка поставщика: locked - изменение запрещено, editable - разрешено. */
		public readonly support?: string,
		/** Правила поставщика открыты: смена режима объекта доступна. */
		public readonly supportRulesOpen?: boolean,
		/** Отпечаток правил поддержки: правка сверяется с ним. */
		public readonly supportGeneration?: string,
		/** Синоним объекта: по нему ищут в дереве, в подписи он не показывается. */
		public readonly synonym?: string
	) {
		const absFromRelativePath =
			relativePath && relativePath.length > 0
				? path.join(workspaceRoot, relativePath)
				: undefined;
		const normalizedObjectType = normalizeMetadataObjectType(objectType);
		const abs =
			absFromRelativePath ??
			inferMetadataObjectXmlAbsPath(normalizedObjectType, name, metadataRootAbs);
		const hasObjectPath = !!abs;
		const hasMetadataStructure = hasObjectPath && canExpandMetadataObject(normalizedObjectType);
		const hasNestedSubsystems =
			hasObjectPath && normalizedObjectType === 'Subsystem' && hasNestedSubsystemChildren(abs);
		super(
			name,
			hasMetadataStructure || hasNestedSubsystems
				? vscode.TreeItemCollapsibleState.Collapsed
				: vscode.TreeItemCollapsibleState.None
		);
		if (abs) {
			this.resourceUri = vscode.Uri.file(abs);
			this.tooltip = abs;
		}
		if (
			abs &&
			(normalizedObjectType === 'ExternalReport' || normalizedObjectType === 'ExternalDataProcessor')
		) {
			this.contextValue = 'metadataLeafFile';
		} else if (abs) {
			this.contextValue =
				normalizedObjectType === 'Subsystem' ? 'metadataObjectPropertiesSubsystem' : 'metadataObjectProperties';
		} else {
			this.contextValue = 'metadataLeafNoFile';
			this.tooltip = name;
		}
		// Стабильные токены по виду объекта, а не по наличию файла: набор пунктов меню
		// у объекта одного вида всегда одинаковый.
		if (abs) {
			const tokens: string[] = [];
			if (sourceId === 'main') {
				tokens.push('mdMainSource');
			}
			const moduleKinds = OBJECT_MODULE_KINDS_BY_TYPE[normalizedObjectType];
			if (moduleKinds) {
				tokens.push(...moduleKinds.map((kind) => OBJECT_MODULE_DESCRIPTORS[kind].contextToken));
			}
			// Пока правила поставки закрыты, конфигуратор не даёт менять режим объекта
			if (supportRulesOpen && (support === 'locked' || support === 'editable')) {
				tokens.push('mdSupportRule');
			}
			if (normalizedObjectType === 'CommonTemplate') {
				const token = cachedTemplateMenuToken(abs);
				if (token) {
					tokens.push(token);
				}
			}
			if (normalizedObjectType === 'Role') {
				tokens.push('mdRoleRights');
			}
			if (isPredefinedSupportedKind(normalizedObjectType)) {
				tokens.push('mdHasPredefined');
			}
			if (tokens.length > 0) {
				this.contextValue = [this.contextValue, ...tokens].join(' ');
			}
			this.contextValue = withFormatToken(this.contextValue, configurationXmlAbs ?? abs);
		}
		this.iconPath = metadataObjectTypeIcon(
			normalizedObjectType,
			extensionUri,
			objectBelonging,
			groupId,
			subgroupId,
			support
		);
		const hint = isAdopted(objectBelonging)
			? ADOPTED_HINT
			: support === 'locked' || support === 'editable'
				? SUPPORT_HINTS[support]
				: undefined;
		if (hint) {
			this.tooltip = this.tooltip ? `${hint}
${this.tooltip}` : hint;
		}
		this.description = '';
		assignMetadataLeafOpenCommand(this);
	}

}

/**
 * Конфигурация, к которой относится команда дерева: основная или расширение.
 *
 * Кнопка в строке дерева выделение не меняет, поэтому узел из аргументов команды важнее
 * выделения: иначе объект уходил бы не в то расширение или в основную конфигурацию.
 *
 * @param commandArgs Аргументы команды: узел, на котором её вызвали, и выделенные узлы
 * @param selected Выделенный узел дерева
 * @returns Пути `Configuration.xml` и корня выгрузки либо пусто, если ни один узел их не дал
 */
export function metadataCommandConfiguration(
	commandArgs: readonly unknown[],
	selected: unknown
): { cfgPath: string; cfRoot: string } | undefined {
	for (const node of [...commandArgs, selected]) {
		if (
			(node instanceof MetadataMdGroupTreeItem ||
				node instanceof MetadataMdSubgroupTreeItem ||
				node instanceof MetadataLeafTreeItem) &&
			node.configurationXmlAbs &&
			node.metadataRootAbs
		) {
			return { cfgPath: node.configurationXmlAbs, cfRoot: node.metadataRootAbs };
		}
	}
	return undefined;
}

const METADATA_OBJECT_XML_SUBDIR_BY_TYPE: Record<string, string> = {
	Catalog: 'Catalogs',
	Constant: 'Constants',
	Enum: 'Enums',
	Document: 'Documents',
	DocumentJournal: 'DocumentJournals',
	Report: 'Reports',
	DataProcessor: 'DataProcessors',
	Task: 'Tasks',
	ChartOfAccounts: 'ChartsOfAccounts',
	ChartOfCharacteristicTypes: 'ChartsOfCharacteristicTypes',
	ChartOfCalculationTypes: 'ChartsOfCalculationTypes',
	CommonModule: 'CommonModules',
	SessionParameter: 'SessionParameters',
	ExchangePlan: 'ExchangePlans',
	FilterCriterion: 'FilterCriteria',
	EventSubscription: 'EventSubscriptions',
	ScheduledJob: 'ScheduledJobs',
	FunctionalOption: 'FunctionalOptions',
	FunctionalOptionsParameter: 'FunctionalOptionsParameters',
	DefinedType: 'DefinedTypes',
	SettingsStorage: 'SettingsStorages',
	CommonCommand: 'CommonCommands',
	CommandGroup: 'CommandGroups',
	CommonForm: 'CommonForms',
	CommonTemplate: 'CommonTemplates',
	CommonAttribute: 'CommonAttributes',
	CommonPicture: 'CommonPictures',
	XDTOPackage: 'XDTOPackages',
	WebService: 'WebServices',
	HTTPService: 'HTTPServices',
	Interface: 'Interfaces',
	WSReference: 'WSReferences',
	WebSocketClient: 'WebSocketClients',
	IntegrationService: 'IntegrationServices',
	Bot: 'Bots',
	StyleItem: 'StyleItems',
	Style: 'Styles',
	Language: 'Languages',
	PaletteColor: 'PaletteColors',
	DocumentNumerator: 'DocumentNumerators',
	Sequence: 'Sequences',
	InformationRegister: 'InformationRegisters',
	AccumulationRegister: 'AccumulationRegisters',
	AccountingRegister: 'AccountingRegisters',
	CalculationRegister: 'CalculationRegisters',
	BusinessProcess: 'BusinessProcesses',
	ExternalDataSource: 'ExternalDataSources',
	Role: 'Roles',
};

function inferMetadataObjectXmlAbsPath(
	objectType: string,
	name: string,
	metadataRootAbs: string | undefined
): string | undefined {
	if (!metadataRootAbs || !name) {
		return undefined;
	}
	const normalizedObjectType = normalizeMetadataObjectType(objectType);
	const subdir = METADATA_OBJECT_XML_SUBDIR_BY_TYPE[normalizedObjectType];
	if (!subdir) {
		return undefined;
	}
	const candidate = path.join(metadataRootAbs, subdir, `${name}.xml`);
	return fs.existsSync(candidate) ? candidate : undefined;
}

export class MetadataSubsystemChildTreeItem extends MetadataLeafTreeItem {
	constructor(
		public readonly parentLeaf: MetadataLeafTreeItem,
		sourceId: string,
		groupId: string,
		subgroupId: string | undefined,
		objectType: string,
		name: string,
		relativePath: string | undefined,
		objectBelonging: string | undefined,
		workspaceRoot: string,
		extensionUri: vscode.Uri,
		configurationXmlAbs: string | undefined,
		metadataRootAbs: string | undefined,
		open?: MetadataObjectOpen,
		support?: string,
		supportRulesOpen?: boolean,
		supportGeneration?: string
	) {
		super(
			sourceId,
			groupId,
			subgroupId,
			objectType,
			name,
			relativePath,
			objectBelonging,
			workspaceRoot,
			extensionUri,
			configurationXmlAbs,
			metadataRootAbs,
			open,
			support,
			supportRulesOpen,
			supportGeneration
		);
	}
}

type MetadataSectionKind =
	| 'attributes'
	| 'tabularSections'
	| 'forms'
	| 'commands'
	| 'templates'
	| 'operations'
	| 'urlTemplates'
	| 'channels'
	| 'values'
	| 'columns'
	| 'accountingFlags'
	| 'extDimensionAccountingFlags'
	| 'dimensions'
	| 'resources'
	| 'recalculations'
	| 'addressingAttributes'
	| 'tables'
	| 'cubes'
	| 'functions';
type MetadataNodeKind =
	| 'attribute'
	| 'tabularSection'
	| 'tabularAttribute'
	| 'form'
	| 'command'
	| 'template'
	| 'operation'
	| 'urlTemplate'
	| 'httpMethod'
	| 'channel'
	| 'value'
	| 'column'
	| 'accountingFlag'
	| 'extDimensionAccountingFlag'
	| 'dimension'
	| 'resource'
	| 'recalculation'
	| 'addressingAttribute'
	| 'table'
	| 'cube'
	| 'dimensionTable'
	| 'function';

type MdNamedNode = { name: string; synonym: string; comment: string };
type MdTabularSection = { name: string; synonym: string; comment: string; attributes: MdNamedNode[] };

interface MetadataSectionSpec {
	readonly kind: MetadataSectionKind;
	readonly title: string;
	readonly nodeKind: MetadataNodeKind;
	readonly source: MetadataObjectSectionSource;
}

const SECTION_NODE_KIND_BY_SOURCE: Record<
	MetadataObjectSectionSource,
	{ kind: MetadataSectionKind; nodeKind: MetadataNodeKind }
> = {
	attributes: { kind: 'attributes', nodeKind: 'attribute' },
	tabularSections: { kind: 'tabularSections', nodeKind: 'tabularSection' },
	forms: { kind: 'forms', nodeKind: 'form' },
	commands: { kind: 'commands', nodeKind: 'command' },
	templates: { kind: 'templates', nodeKind: 'template' },
	values: { kind: 'values', nodeKind: 'value' },
	columns: { kind: 'columns', nodeKind: 'column' },
	accountingFlags: { kind: 'accountingFlags', nodeKind: 'accountingFlag' },
	extDimensionAccountingFlags: { kind: 'extDimensionAccountingFlags', nodeKind: 'extDimensionAccountingFlag' },
	dimensions: { kind: 'dimensions', nodeKind: 'dimension' },
	resources: { kind: 'resources', nodeKind: 'resource' },
	recalculations: { kind: 'recalculations', nodeKind: 'recalculation' },
	addressingAttributes: { kind: 'addressingAttributes', nodeKind: 'addressingAttribute' },
	operations: { kind: 'operations', nodeKind: 'operation' },
	urlTemplates: { kind: 'urlTemplates', nodeKind: 'urlTemplate' },
	channels: { kind: 'channels', nodeKind: 'channel' },
	tables: { kind: 'tables', nodeKind: 'table' },
	cubes: { kind: 'cubes', nodeKind: 'cube' },
	functions: { kind: 'functions', nodeKind: 'function' },
};

function sectionSpecFromSource(source: MetadataObjectSectionSource): MetadataSectionSpec {
	const meta = SECTION_NODE_KIND_BY_SOURCE[source];
	return {
		kind: meta.kind,
		title: METADATA_SECTION_TITLE_BY_SOURCE[source],
		nodeKind: meta.nodeKind,
		source,
	};
}

function buildObjectSectionSpecByType(): Record<string, readonly MetadataSectionSpec[]> {
	const out: Record<string, readonly MetadataSectionSpec[]> = {};
	for (const [objectType, sources] of Object.entries(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE)) {
		out[objectType] = sources.map(sectionSpecFromSource);
	}
	return out;
}

const OBJECT_SECTION_NON_EXPANDABLE_TYPES = new Set<string>(
	METADATA_OBJECT_NON_EXPANDABLE_TYPES.map((type) => normalizeMetadataObjectType(type))
);

const OBJECT_SECTION_SPEC_BY_TYPE = buildObjectSectionSpecByType();

const STRUCTURE_SUPPORTED_OBJECT_TYPES = new Set<string>(
	Object.keys(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE).map((type) => normalizeMetadataObjectType(type))
);

export class MetadataObjectSectionTreeItem extends vscode.TreeItem {
	constructor(
		public readonly key: string,
		public readonly sectionKind: MetadataSectionKind,
		label: string,
		hasChildren: boolean,
		extensionUri: vscode.Uri,
		public readonly owner: MetadataLeafTreeItem,
		public readonly templateOwnerTarget?: EdtTemplateOwnerTarget
	) {
		super(label, hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		// Токен вместо перечисления видов в условиях меню: новый вид раздела
		// получает пункт «Добавить» сам, как только нативный движок его поддерживает
		this.contextValue = withFormatToken(
			childKindOfSection(sectionKind) || sectionKind === 'forms'
				? 'metadataObjectSection mdSectionAdd'
				: 'metadataObjectSection',
			owner.configurationXmlAbs ?? owner.resourceUri?.fsPath
		);
		this.iconPath = ownerAwareIcon(metadataSectionIcon(sectionKind, extensionUri), owner);
	}
}

/** Замочек владельца распространяется на его разделы и узлы состава. */
function ownerAwareIcon(
	icon: vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri },
	owner: MetadataLeafTreeItem,
	ownSupport?: string,
	ownFile = true
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	const support = childNodeSupport(owner.support, ownSupport, ownFile);
	if (icon instanceof vscode.ThemeIcon) {
		return icon;
	}
	return supportIcon(icon, support ?? '');
}

/**
 * Действующее правило узла состава.
 *
 * Своё правило важнее правила объекта, пока у узла свой файл: форму разрешают
 * отдельно. Элемент живёт в файле объекта, поэтому запрет объекта закрывает и
 * его - правка всё равно пишет в закрытый файл.
 *
 * @param ownFile У узла свой файл выгрузки: форма, макет.
 */
export function childNodeSupport(
	ownerSupport: string | undefined,
	ownSupport: string | undefined,
	ownFile: boolean
): string | undefined {
	if (ownSupport === undefined) {
		return ownerSupport;
	}
	if (ownFile) {
		return ownSupport;
	}
	return ownerSupport === 'locked' ? 'locked' : ownSupport;
}

/**
 * contextValue узла состава: вид узла плюс токены возможностей.
 *
 * Меню отбирает по токенам, поэтому подключение нового вида не
 * требует правки условий в манифесте.
 */
export function childNodeContextValue(nodeKind: MetadataNodeKind, isEdt = true): string {
	const parts = [`metadataChild_${nodeKind}`];
	if (nodeKind === 'form') {
		parts.push('metadataObjectForm', 'mdFormModule', 'mdChildDelete');
	}
	if (nodeKind === 'template') {
		if (isEdt) {
			parts.push('mdChildDelete', 'mdChildEdit');
		}
		return parts.join(' ');
	}
	if (childKindIsMutatable(nodeKind)) {
		parts.push('mdChildEdit');
	}
	if (childKindHasType(nodeKind)) {
		parts.push('mdChildTyped');
	}
	if (childKindSupportsDuplicate(nodeKind)) {
		parts.push('mdChildDuplicate');
	}
	if (nodeKind === 'tabularSection' || nodeKind === 'table' || nodeKind === 'cube' || nodeKind === 'dimensionTable') {
		parts.push('mdChildAdd');
	}
	return parts.join(' ');
}

export class MetadataObjectNodeTreeItem extends vscode.TreeItem {
	constructor(
		public readonly key: string,
		public readonly nodeKind: MetadataNodeKind,
		public readonly name: string,
		label: string,
		hasChildren: boolean,
		extensionUri: vscode.Uri,
		public readonly owner: MetadataLeafTreeItem,
		public readonly tabularSectionName?: string,
		/** Своё правило поддержки: у формы и макета оно отдельное от объекта. */
		public readonly support?: string,
		/** Имя процедуры/функции обработчика метода HTTP-сервиса. */
		public readonly handlerName?: string,
		/** Целевой владелец макета (для вложенных макетов ВнешнегоИсточникаДанных). */
		public readonly templateOwnerTarget?: EdtTemplateOwnerTarget
	) {
		super(label, hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
		const formatAnchor = owner.configurationXmlAbs ?? owner.resourceUri?.fsPath;
		const isEdt = !formatAnchor || formatOfFile(formatAnchor) === 'edt';
		this.contextValue = withFormatToken(
			childNodeContextValue(nodeKind, isEdt),
			formatAnchor
		);
		const ownFile = nodeKind === 'form' || nodeKind === 'template';
		const effectiveSupport = childNodeSupport(owner.support, support, ownFile);
		if (owner.supportRulesOpen && (effectiveSupport === 'locked' || effectiveSupport === 'editable')) {
			this.contextValue = `${this.contextValue} mdSupportRule`;
		}
		if (nodeKind === 'attribute' || nodeKind === 'tabularAttribute') {
			this.iconPath = ownerAwareIcon(metadataSvgIcon(extensionUri, 'attribute.svg'), owner, support, ownFile);
			this.command = {
				command: '1c-agy-tools.metadata.openProperties',
				title: 'Свойства',
				arguments: [this],
			};
			return;
		}
		if (nodeKind === 'tabularSection') {
			this.iconPath = ownerAwareIcon(metadataSvgIcon(extensionUri, 'tabularSection.svg'), owner, support, ownFile);
			this.command = {
				command: '1c-agy-tools.metadata.openProperties',
				title: 'Свойства',
				arguments: [this],
			};
			return;
		}
		this.iconPath = ownerAwareIcon(metadataNodeKindIcon(nodeKind, extensionUri), owner, support, ownFile);
		if (nodeKind === 'httpMethod') {
			if (handlerName) {
				this.description = handlerName;
			}
			this.command = {
				command: '1c-agy-tools.metadata.openHttpMethodHandler',
				title: 'Открыть обработчик метода',
				arguments: [this],
			};
			return;
		}
		if (nodeKind === 'form') {
			this.command = {
				command: '1c-agy-tools.metadata.openForm',
				title: 'Открыть форму',
				arguments: [this],
			};
			return;
		}
		if (nodeKind === 'template') {
			const relTplDir =
				owner.resourceUri && templateOwnerTarget && templateOwnerTarget.kind !== 'object'
					? path.relative(
						path.dirname(owner.resourceUri.fsPath),
						resolveEdtTemplateDir(owner.resourceUri.fsPath, name, templateOwnerTarget)
					)
					: undefined;
			const token = owner.resourceUri
				? cachedTemplateMenuToken(owner.resourceUri.fsPath, name, relTplDir)
				: undefined;
			if (token) {
				this.contextValue = `${this.contextValue} ${token}`;
			}
			this.command = {
				command: token === 'mdDcs' ? '1c-agy-tools.metadata.openDcs' : '1c-agy-tools.metadata.openTemplate',
				title: token === 'mdDcs' ? 'Открыть схему компоновки' : 'Открыть макет',
				arguments: [this],
			};
			return;
		}
		this.command = {
			command: '1c-agy-tools.metadata.openProperties',
			title: 'Свойства',
			arguments: [this],
		};
	}
}

function metadataSectionIcon(
	sectionKind: MetadataSectionKind,
	extensionUri: vscode.Uri
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	const iconBySectionKind: Record<MetadataSectionKind, string> = {
		attributes: 'attribute.svg',
		tabularSections: 'tabularSection.svg',
		forms: 'form.svg',
		commands: 'command.svg',
		templates: 'template.svg',
		operations: 'operation.svg',
		urlTemplates: 'urlTemplate.svg',
		channels: 'wsLink.svg',
		values: 'attribute.svg',
		columns: 'column.svg',
		accountingFlags: 'accountingFlag.svg',
		extDimensionAccountingFlags: 'extDimensionAccountingFlag.svg',
		dimensions: 'dimension.svg',
		resources: 'resource.svg',
		recalculations: 'sequence.svg',
		addressingAttributes: 'attribute.svg',
		tables: 'tabularSection.svg',
		cubes: 'catalog.svg',
		functions: 'command.svg',
	};
	return metadataSvgIcon(extensionUri, iconBySectionKind[sectionKind] ?? 'common.svg');
}

const metadataSvgIconCache = new Map<string, { light: vscode.Uri; dark: vscode.Uri }>();
const nestedSubsystemChildrenCache = new Map<string, boolean>();
const templateMenuTokenCache = new Map<string, TemplateMenuToken | undefined>();

function cachedTemplateMenuToken(
	objectFile: string,
	templateName?: string,
	relativeTemplateDir?: string
): TemplateMenuToken | undefined {
	const cacheKey = `${objectFile}\0${templateName ?? ''}\0${relativeTemplateDir ?? ''}`;
	if (templateMenuTokenCache.has(cacheKey)) {
		return templateMenuTokenCache.get(cacheKey);
	}
	const token = templateMenuToken(objectFile, templateName, relativeTemplateDir);
	templateMenuTokenCache.set(cacheKey, token);
	return token;
}

function metadataSvgIcon(
	extensionUri: vscode.Uri,
	fileName: string
): { light: vscode.Uri; dark: vscode.Uri } {
	const cacheKey = `${extensionUri.fsPath}\0${fileName}`;
	const cached = metadataSvgIconCache.get(cacheKey);
	if (cached) {
		return cached;
	}
	const lightFsPath = path.join(extensionUri.fsPath, 'resources', 'metadata-tree-icons', fileName);
	const darkFsPath = path.join(
		extensionUri.fsPath,
		'resources',
		'metadata-tree-icons',
		'dark',
		fileName
	);
	const lightUri = vscode.Uri.file(lightFsPath);
	const darkUri = fs.existsSync(darkFsPath) ? vscode.Uri.file(darkFsPath) : lightUri;
	const pair = { light: lightUri, dark: darkUri };
	metadataSvgIconCache.set(cacheKey, pair);
	return pair;
}

function metadataNodeKindIcon(
	nodeKind: MetadataNodeKind,
	extensionUri: vscode.Uri
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	const iconByNodeKind: Record<MetadataNodeKind, string> = {
		attribute: 'attribute.svg',
		tabularSection: 'tabularSection.svg',
		tabularAttribute: 'attribute.svg',
		form: 'form.svg',
		command: 'command.svg',
		template: 'template.svg',
		operation: 'operation.svg',
		urlTemplate: 'urlTemplate.svg',
		httpMethod: 'command.svg',
		channel: 'wsLink.svg',
		value: 'attribute.svg',
		column: 'column.svg',
		accountingFlag: 'accountingFlag.svg',
		extDimensionAccountingFlag: 'extDimensionAccountingFlag.svg',
		dimension: 'dimension.svg',
		resource: 'resource.svg',
		recalculation: 'sequence.svg',
		addressingAttribute: 'attribute.svg',
		table: 'tabularSection.svg',
		cube: 'catalog.svg',
		dimensionTable: 'catalog.svg',
		function: 'command.svg',
	};
	return metadataSvgIcon(extensionUri, iconByNodeKind[nodeKind] ?? 'common.svg');
}

function sectionSpecsForObjectType(objectType: string): readonly MetadataSectionSpec[] {
	const normalizedObjectType = normalizeMetadataObjectType(objectType);
	if (OBJECT_SECTION_NON_EXPANDABLE_TYPES.has(normalizedObjectType)) {
		return [];
	}
	return OBJECT_SECTION_SPEC_BY_TYPE[normalizedObjectType] ?? [];
}

function canExpandMetadataObject(objectType: string): boolean {
	return sectionSpecsForObjectType(objectType).length > 0;
}

/**
 * Есть ли у подсистемы вложенные.
 *
 * У конфигуратора вложенная подсистема лежит файлом в каталоге `Subsystems`, у EDT
 * каталогом с описанием внутри.
 */
function hasNestedSubsystemChildren(subsystemFile: string): boolean {
	const normalized = path.normalize(subsystemFile);
	const cached = nestedSubsystemChildrenCache.get(normalized);
	if (cached !== undefined) {
		return cached;
	}
	const nestedDir = nestedSubsystemsDirectoryOf(normalized);
	let result = false;
	if (fs.existsSync(nestedDir)) {
		try {
			result = fs.readdirSync(nestedDir, { withFileTypes: true }).some((entry) =>
				entry.isFile()
					? entry.name.toLowerCase().endsWith('.xml')
					: fs.existsSync(path.join(nestedDir, entry.name, `${entry.name}.mdo`))
			);
		} catch {
			result = false;
		}
	}
	nestedSubsystemChildrenCache.set(normalized, result);
	return result;
}

function objectStructureValueAsName(value: unknown): string {
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value !== 'object' || value === null) {
		return '';
	}
	const record = value as Record<string, unknown>;
	for (const key of ['name', 'Name', 'value', 'Value']) {
		const raw = record[key];
		if (typeof raw === 'string' && raw.trim().length > 0) {
			return raw.trim();
		}
	}
	return '';
}

function objectStructureStringList(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const names = value.map(objectStructureValueAsName).filter((name) => name.length > 0);
	return Array.from(new Set(names));
}

function objectStructureNamedList(value: unknown): MdNamedNode[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: MdNamedNode[] = [];
	for (const item of value) {
		const name = objectStructureValueAsName(item);
		if (!name) {
			continue;
		}
		if (typeof item === 'object' && item !== null) {
			const record = item as Record<string, unknown>;
			out.push({
				name,
				synonym: typeof record.synonym === 'string' ? record.synonym : '',
				comment: typeof record.comment === 'string' ? record.comment : '',
			});
			continue;
		}
		out.push({ name, synonym: '', comment: '' });
	}
	return out;
}

function objectStructureTabularSectionsList(value: unknown): MdTabularSection[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: MdTabularSection[] = [];
	for (const item of value) {
		if (typeof item !== 'object' || item === null) {
			continue;
		}
		const record = item as Record<string, unknown>;
		const name = objectStructureValueAsName(record.name ?? record.Name ?? record);
		if (!name) {
			continue;
		}
		out.push({
			name,
			synonym: typeof record.synonym === 'string' ? record.synonym : '',
			comment: typeof record.comment === 'string' ? record.comment : '',
			attributes: objectStructureNamedList(record.attributes),
		});
	}
	return out;
}

function objectStructureItemsForSection(dto: MdObjectStructureDto, source: MetadataSectionSpec['source']): string[] {
	switch (source) {
		case 'attributes':
			return objectStructureNamedList(dto.attributes).map((it) => it.name);
		case 'forms':
			return objectStructureStringList(dto.forms);
		case 'commands':
			return objectStructureStringList(dto.commands);
		case 'templates':
			return objectStructureStringList(dto.templates);
		case 'values':
			return objectStructureStringList(dto.values);
		case 'columns':
			return objectStructureStringList(dto.columns);
		case 'accountingFlags':
			return objectStructureStringList(dto.accountingFlags);
		case 'extDimensionAccountingFlags':
			return objectStructureStringList(dto.extDimensionAccountingFlags);
		case 'dimensions':
			return objectStructureStringList(dto.dimensions);
		case 'resources':
			return objectStructureStringList(dto.resources);
		case 'recalculations':
			return objectStructureStringList(dto.recalculations);
		case 'addressingAttributes':
			return objectStructureStringList(dto.addressingAttributes);
		case 'operations':
			return objectStructureStringList(dto.operations);
		case 'urlTemplates':
			return objectStructureStringList(dto.urlTemplates);
		case 'channels':
			return objectStructureStringList(dto.channels);
		case 'tables':
			return objectStructureStringList(dto.tables);
		case 'cubes':
			return objectStructureStringList(dto.cubes);
		case 'functions':
			return objectStructureStringList(dto.functions);
		case 'tabularSections':
			return objectStructureTabularSectionsList(dto.tabularSections).map((it) => it.name);
	}
}

const METADATA_OBJECT_TYPE_ICON_BY_TYPE: Record<string, string> = {
	Subsystem: 'subsystem.svg',
	CommonModule: 'commonModule.svg',
	SessionParameter: 'sessionParameter.svg',
	Role: 'role.svg',
	CommonAttribute: 'attribute.svg',
	FilterCriterion: 'filterCriteria.svg',
	ExchangePlan: 'exchangePlan.svg',
	EventSubscription: 'eventSubscription.svg',
	ScheduledJob: 'scheduledJob.svg',
	FunctionalOption: 'functionalOption.svg',
	FunctionalOptionsParameter: 'functionalOptionsParameter.svg',
	DefinedType: 'enum.svg',
	CommonCommand: 'command.svg',
	CommandGroup: 'command.svg',
	CommonForm: 'form.svg',
	CommonTemplate: 'template.svg',
	CommonPicture: 'picture.svg',
	XDTOPackage: 'ws.svg',
	WebService: 'ws.svg',
	HTTPService: 'http.svg',
	WSReference: 'wsLink.svg',
	Interface: 'form.svg',
	WebSocketClient: 'wsLink.svg',
	IntegrationService: 'wsLink.svg',
	Bot: 'wsLink.svg',
	StyleItem: 'style.svg',
	Style: 'style.svg',
	Language: 'subsystem.svg',
	PaletteColor: 'style.svg',
	SettingsStorage: 'externalDataSource.svg',
	Constant: 'constant.svg',
	Catalog: 'catalog.svg',
	Document: 'document.svg',
	DocumentNumerator: 'documentNumerator.svg',
	Sequence: 'sequence.svg',
	DocumentJournal: 'documentJournal.svg',
	Enum: 'enum.svg',
	Report: 'report.svg',
	DataProcessor: 'dataProcessor.svg',
	ChartOfCharacteristicTypes: 'chartsOfCharacteristicType.svg',
	ChartOfAccounts: 'chartsOfAccount.svg',
	ChartOfCalculationTypes: 'chartsOfCalculationType.svg',
	InformationRegister: 'informationRegister.svg',
	AccumulationRegister: 'accumulationRegister.svg',
	AccountingRegister: 'accountingRegister.svg',
	CalculationRegister: 'calculationRegister.svg',
	BusinessProcess: 'businessProcess.svg',
	Task: 'task.svg',
	ExternalDataSource: 'externalDataSource.svg',
	ExternalReport: 'report.svg',
	ExternalDataProcessor: 'dataProcessor.svg',
};

const METADATA_CONTAINER_OBJECT_TYPE_BY_ID: Record<string, string> = {
	subsystems: 'Subsystem',
	common_subsystem: 'Subsystem',
	commonModules: 'CommonModule',
	common_commonmodule: 'CommonModule',
	sessionParameters: 'SessionParameter',
	common_sessionparam: 'SessionParameter',
	roles: 'Role',
	common_role: 'Role',
	commonAttributes: 'CommonAttribute',
	common_commonattribute: 'CommonAttribute',
	exchangePlans: 'ExchangePlan',
	common_exchangeplan: 'ExchangePlan',
	filterCriteria: 'FilterCriterion',
	common_filtercriterion: 'FilterCriterion',
	eventSubscriptions: 'EventSubscription',
	common_eventsubscription: 'EventSubscription',
	scheduledJobs: 'ScheduledJob',
	common_scheduledjob: 'ScheduledJob',
	commonForms: 'CommonForm',
	common_commonform: 'CommonForm',
	commonTemplates: 'CommonTemplate',
	common_commontemplate: 'CommonTemplate',
	commonPictures: 'CommonPicture',
	common_commonpicture: 'CommonPicture',
	common_xdtopackage: 'XDTOPackage',
	webServices: 'WebService',
	common_webservice: 'WebService',
	httpServices: 'HTTPService',
	common_httpservice: 'HTTPService',
	wsReferences: 'WSReference',
	common_wsreference: 'WSReference',
	common_websocketclient: 'WebSocketClient',
	common_integrationservice: 'IntegrationService',
	common_bot: 'Bot',
	styles: 'Style',
	common_styleitem: 'StyleItem',
	common_style: 'Style',
	common_language: 'Language',
	common_palettecolor: 'PaletteColor',
	common_settingsstorage: 'SettingsStorage',
	common_commoncommand: 'CommonCommand',
	common_commandgroup: 'CommandGroup',
	common_functionaloption: 'FunctionalOption',
	common_functionaloptionsparam: 'FunctionalOptionsParameter',
	common_definedtype: 'DefinedType',
	common_interface: 'Interface',
	constants: 'Constant',
	catalogs: 'Catalog',
	documents: 'Document',
	documentNumerators: 'DocumentNumerator',
	sequences: 'Sequence',
	documentJournals: 'DocumentJournal',
	enums: 'Enum',
	reports: 'Report',
	dataProcessors: 'DataProcessor',
	chartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	chartsOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	chartOfAccounts: 'ChartOfAccounts',
	chartsOfAccounts: 'ChartOfAccounts',
	chartOfCalculationTypes: 'ChartOfCalculationTypes',
	chartsOfCalculationTypes: 'ChartOfCalculationTypes',
	informationRegisters: 'InformationRegister',
	accumulationRegisters: 'AccumulationRegister',
	accountingRegisters: 'AccountingRegister',
	calculationRegisters: 'CalculationRegister',
	businessProcesses: 'BusinessProcess',
	tasks: 'Task',
	externalDataSources: 'ExternalDataSource',
};

function metadataObjectTypeIconFileName(
	objectType: string,
	_groupId?: string,
	_subgroupId?: string
): string {
	const normalizedObjectType = normalizeMetadataObjectType(objectType);
	return METADATA_OBJECT_TYPE_ICON_BY_TYPE[normalizedObjectType] ?? 'common.svg';
}

function preferredObjectType(
	groupOrSubgroupId: string,
	items: readonly { objectType: string }[]
): string | undefined {
	const candidate = items[0]?.objectType ?? METADATA_CONTAINER_OBJECT_TYPE_BY_ID[groupOrSubgroupId];
	return candidate ? normalizeMetadataObjectType(candidate) : undefined;
}

function metadataObjectTypeIcon(
	objectType: string,
	extensionUri: vscode.Uri,
	objectBelonging: string | undefined,
	groupId?: string,
	subgroupId?: string,
	support?: string
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	const icon = metadataSvgIcon(extensionUri, metadataObjectTypeIconFileName(objectType, groupId, subgroupId));
	if (isAdopted(objectBelonging)) {
		return adoptedIcon(icon);
	}
	return supportIcon(icon, support ?? '');
}

function metadataGroupIcon(
	groupOrSubgroupId: string,
	extensionUri: vscode.Uri,
	iconHint: string,
	representativeObjectType?: string
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	// Если в группе уже есть листья, иконка группы должна совпадать с их объектной иконкой.
	if (representativeObjectType) {
		const fileName = metadataObjectTypeIconFileName(representativeObjectType, groupOrSubgroupId, groupOrSubgroupId);
		return metadataSvgIcon(extensionUri, fileName);
	}

	const byId: Record<string, string> = {
		common: 'common.svg',
	};
	const byHint: Record<string, string> = {
		'symbol-namespace': 'subsystem.svg',
		'symbol-numeric': 'documentNumerator.svg',
		'symbol-color': 'style.svg',
		person: 'role.svg',
		'symbol-method': 'commonModule.svg',
		globe: 'ws.svg',
		terminal: 'commonModule.svg',
		layout: 'form.svg',
		plug: 'wsLink.svg',
		library: 'catalog.svg',
		file: 'document.svg',
		book: 'report.svg',
		bracket: 'enum.svg',
		graph: 'businessProcess.svg',
		tools: 'dataProcessor.svg',
		table: 'informationRegister.svg',
		account: 'accountingRegister.svg',
		layers: 'sequence.svg',
		tasklist: 'task.svg',
		database: 'externalDataSource.svg',
		report: 'report.svg',
		'run-below': 'eventSubscription.svg',
	};
	const fileName = byId[groupOrSubgroupId] ?? byHint[iconHint] ?? 'folder.svg';
	return metadataSvgIcon(extensionUri, fileName);
}

function metadataSourceIcon(
	sourceKind: string,
	extensionUri: vscode.Uri
): vscode.ThemeIcon | { light: vscode.Uri; dark: vscode.Uri } {
	if (sourceKind === 'externalErf') {
		return metadataSvgIcon(extensionUri, 'report.svg');
	}
	if (sourceKind === 'externalEpf') {
		return metadataSvgIcon(extensionUri, 'dataProcessor.svg');
	}
	if (sourceKind === 'extension') {
		return metadataSvgIcon(extensionUri, 'extension.svg');
	}
	return metadataSvgIcon(extensionUri, 'folder.svg');
}

function contextValueForMetadataGroup(sourceId: string, groupId: string): string {
	const main = sourceId === 'main';
	const base = main ? `metadataGroup_${groupId}` : `metadataGroupExt_${groupId}`;
	return canAddMetadataObjectForContext(base) ? `${base} mdCanAdd` : base;
}

function contextValueForMetadataSubgroup(
	sourceId: string,
	groupId: string,
	subgroupId: string
): string {
	const main = sourceId === 'main';
	const base = main
		? `metadataSubgroup_${groupId}_${subgroupId}`
		: `metadataSubgroupExt_${groupId}_${subgroupId}`;
	return canAddMetadataObjectForContext(base) ? `${base} mdCanAdd` : base;
}

function themeIconFromGroupHint(hint: string): vscode.ThemeIcon {
	const map: Record<string, string> = {
		'symbol-namespace': 'symbol-namespace',
		'symbol-numeric': 'symbol-numeric',
		'symbol-color': 'palette',
		person: 'person',
		'symbol-method': 'symbol-method',
		globe: 'globe',
		'symbol-misc': 'symbol-misc',
		terminal: 'terminal',
		layout: 'layout-panel',
		plug: 'plug',
		library: 'library',
		file: 'file',
		book: 'book',
		bracket: 'symbol-enum',
		graph: 'graph',
		tools: 'tools',
		table: 'table',
		account: 'account',
		layers: 'layers',
		'circle-outline': 'circle-outline',
		'symbol-operator': 'symbol-operator',
		'git-branch': 'git-branch',
		tasklist: 'tasklist',
		database: 'database',
		report: 'report',
		'run-below': 'symbol-event',
		question: 'question',
	};
	const id = map[hint] ?? 'folder';
	return new vscode.ThemeIcon(id, new vscode.ThemeColor('icon.foreground'));
}

/**
 * Файл, по которому команда над узлом дерева узнаёт свой проект.
 *
 * @param arg - Аргумент команды: узел дерева или адрес файла
 */
export function metadataCommandTarget(arg: unknown): vscode.Uri | string | undefined {
	if (arg instanceof vscode.Uri) {
		return arg;
	}
	if (arg instanceof MetadataObjectNodeTreeItem || arg instanceof MetadataObjectSectionTreeItem) {
		return metadataCommandTarget(arg.owner);
	}
	if (
		arg instanceof MetadataSourceTreeItem ||
		arg instanceof MetadataMdGroupTreeItem ||
		arg instanceof MetadataMdSubgroupTreeItem ||
		arg instanceof MetadataLeafTreeItem
	) {
		return arg.resourceUri ?? arg.configurationXmlAbs ?? arg.metadataRootAbs;
	}
	if (arg instanceof vscode.TreeItem) {
		return arg.resourceUri;
	}
	return undefined;
}

/** Узел дерева метаданных. */
function isMetadataTreeNode(arg: unknown): boolean {
	return (
		arg instanceof MetadataSourceTreeItem ||
		arg instanceof MetadataMdGroupTreeItem ||
		arg instanceof MetadataMdSubgroupTreeItem ||
		arg instanceof MetadataLeafTreeItem ||
		arg instanceof MetadataObjectSectionTreeItem ||
		arg instanceof MetadataObjectNodeTreeItem
	);
}

/**
 * Проект команды: у узла дерева метаданных проект дерева, у файла проект файла.
 *
 * @param args - Аргументы команды
 * @param treeRoot - Корень проекта, который показывает дерево
 * @param projectOfFile - Проект файла
 */
export function metadataCommandRoot(
	args: readonly unknown[],
	treeRoot: string | undefined,
	projectOfFile: (target: vscode.Uri | string) => string | undefined
): string | undefined {
	for (const arg of args) {
		const target = metadataCommandTarget(arg);
		if (target !== undefined) {
			return treeRoot !== undefined && isMetadataTreeNode(arg) ? treeRoot : projectOfFile(target);
		}
	}
	return undefined;
}

/** Каталоги расширений раскладки в стабильном порядке: ими дерево сверяет состав. */
export function extensionDirsOf(scope: ConfigurationScope): readonly string[] {
	return [...scope.extensions, ...scope.testExtensions]
		.map((item) => item.dir)
		.sort((left, right) => left.localeCompare(right));
}

function sameExtensionDirs(left: readonly string[], right: readonly string[]): boolean {
	return left.length === right.length && left.every((dir, index) => dir === right[index]);
}

/** Состав внешних отчётов и обработок: дерево перечитывается, когда он меняется. */
export function externalSignature(layout: ProjectLayout): string {
	return [...layout.processors, ...layout.reports, ...layout.testProcessors]
		.map((item) => `${item.kind}:${item.format}:${item.name}:${item.dir}`)
		.sort((left, right) => left.localeCompare(right))
		.join('\n');
}

/**
 * Внешние отчёты и обработки из раскладки, в том виде, в каком их отдаёт дерево.
 *
 * Выпущенный разбор без конфигурации до этих объектов не доходит. Раскладка их уже нашла.
 */
export function externalSourcesFromLayout(root: string, layout: ProjectLayout): ProjectMetadataTreeDto {
	const objects = [...layout.processors, ...layout.reports, ...layout.testProcessors];
	const reports = objects.filter((item) => item.kind === 'report').sort(byExternalName);
	const processors = objects.filter((item) => item.kind === 'processor').sort(byExternalName);
	const sources = [
		externalSource(root, 'externalErf', 'external-erf', 'Внешние отчёты', 'report', 'ExternalReport', reports),
		externalSource(root, 'externalEpf', 'external-epf', 'Внешние обработки', 'run-below', 'ExternalDataProcessor', processors),
	].filter((source): source is MetadataSourceDto => source !== undefined);
	return { projectRoot: root, mainSchemaVersion: '', mainSchemaVersionFlag: '', sources };
}

/** Разбор без конфигурации отказывает этой фразой и состав не отдаёт. */
function refusedWithoutConfiguration(message: string): boolean {
	return message.split(/\r?\n/)[0].startsWith('Нет ни выгрузки конфигуратора');
}

function byExternalName(left: ExternalRoot, right: ExternalRoot): number {
	return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' });
}

function externalSource(
	root: string,
	kind: string,
	id: string,
	label: string,
	iconHint: string,
	objectType: string,
	items: readonly ExternalRoot[]
): MetadataSourceDto | undefined {
	if (items.length === 0) {
		return undefined;
	}
	return {
		kind,
		id,
		label,
		configurationXmlRelativePath: '',
		metadataRootRelativePath: '',
		schemaSupported: true,
		groups: [{
			id: 'content',
			label: '',
			iconHint,
			items: items.map((item) => ({
				objectType,
				name: item.name,
				relativePath: path.relative(root, externalEntry(item)).split(path.sep).join('/'),
			})),
		}],
	};
}

export interface NavigatorSearchSubgroupMatch {
	readonly subgroup: MetadataMdSubgroupTreeItem;
	readonly leaves: readonly MetadataLeafTreeItem[];
}

export interface NavigatorSearchGroupMatch {
	readonly group: MetadataMdGroupTreeItem;
	readonly leaves: readonly MetadataLeafTreeItem[];
	readonly subgroups: readonly NavigatorSearchSubgroupMatch[];
}

export interface NavigatorSearchSourceMatch {
	readonly source: MetadataSourceTreeItem;
	readonly flatLeaves?: readonly MetadataLeafTreeItem[];
	readonly groups: readonly NavigatorSearchGroupMatch[];
	readonly matchCount: number;
}

export interface NavigatorSearchResult {
	readonly sources: readonly NavigatorSearchSourceMatch[];
	readonly totalMatches: number;
	readonly truncated: boolean;
}

export class MetadataTreeDataProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
	private readonly _onDidChange = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
	readonly onDidChangeTreeData = this._onDidChange.event;

	private _dto: ProjectMetadataTreeDto | undefined;
	private _lastError: string | undefined;
	/** Почему дерева нет, когда это не ошибка. */
	private _notice: string | undefined;
	private _workspaceRoot: string | undefined;
	private _indexDeltaSub: { dispose(): void } | undefined;
	private _indexDeltaRoot: string | undefined;
	private _activeRefreshCount = 0;
	private _initialRefreshPromise: Promise<void> | undefined;
	private _resolveInitialRefresh: (() => void) | undefined;
	private _initialRefreshSettled = false;
	private _disposed = false;
	private _subsystemFilter:
		| {
				readonly subsystemName: string;
				readonly allowedObjectNames: ReadonlySet<string>;
				readonly allowedObjectKeys?: ReadonlySet<string>;
				readonly allowedSubsystemNames?: ReadonlySet<string>;
				readonly caption?: string;
		  }
		| undefined;
	/** Поиск по дереву: исходный запрос и его слова в нижнем регистре. */
	private _textFilter: { readonly query: string; readonly terms: readonly string[] } | undefined;

	/** Кэш последнего успешного дерева (для API). */
	private _sourceItems: MetadataSourceTreeItem[] = [];
	/** Номер последнего чтения: ответ, прочитанный для прежнего проекта, в дерево не попадает. */
	private _refreshGeneration = 0;
	private readonly _groupsBySource = new Map<string, MetadataMdGroupTreeItem[]>();
	private readonly _subgroupsByGroup = new Map<string, MetadataMdSubgroupTreeItem[]>();
	private readonly _leavesByGroup = new Map<string, MetadataLeafTreeItem[]>();
	private readonly _leavesBySubgroup = new Map<string, MetadataLeafTreeItem[]>();
	/** Источники внешних отчётов/обработок: листья сразу под корнем, без групп. */
	private readonly _flatLeavesBySource = new Map<string, MetadataLeafTreeItem[]>();
	/** Узлы о версии выгрузки под расширениями чужого формата. */
	private readonly _notesBySource = new Map<string, MetadataSourceNoteTreeItem>();
	private readonly _objectSectionsByLeaf = new Map<string, MetadataObjectSectionTreeItem[]>();
	private readonly _objectNodesBySection = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _tabularAttrsByNode = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _httpMethodsByNode = new Map<string, MetadataObjectNodeTreeItem[]>();
	private readonly _nestedChildrenByNode = new Map<string, Array<MetadataObjectSectionTreeItem | MetadataObjectNodeTreeItem>>();
	private readonly _nestedSubsystemChildrenByLeaf = new Map<string, MetadataSubsystemChildTreeItem[]>();
	private readonly _subsystemsBySource = new Map<string, Map<string, MetadataLeafTreeItem>>();
	private readonly _leafSearchText = new WeakMap<MetadataLeafTreeItem, string>();
	/** Конфигурация, чей состав прочитан в дерево. */
	private _contentConfigurationDir: string | undefined;
	/** Расширения, чей состав прочитан в дерево. Пусто, пока дерево ещё не читали. */
	private _contentExtensionDirs: readonly string[] | undefined;
	/** Внешние отчёты и обработки, уже показанные в дереве. */
	private _contentExternalKey = '';
	constructor(private readonly _context: vscode.ExtensionContext) {
		initAdoptedIcons(path.join(_context.globalStorageUri.fsPath, 'metadata-tree-icons'));
	}

	get isRefreshing(): boolean {
		return this._activeRefreshCount > 0;
	}

	whenInitialRefreshDone(): Promise<void> {
		if (this._activeRefreshCount > 0 && this._initialRefreshPromise) {
			return this._initialRefreshPromise;
		}
		return Promise.resolve();
	}

	dispose(): void {
		this._disposed = true;
		if (!this._initialRefreshSettled) {
			this._initialRefreshSettled = true;
			this._resolveInitialRefresh?.();
			this._resolveInitialRefresh = undefined;
		}
		this._indexDeltaSub?.dispose();
		this._indexDeltaSub = undefined;
		this._indexDeltaRoot = undefined;
		this._onDidChange.dispose();
	}

	private bindIndexDeltaWatcher(root: string): void {
		if (this._disposed) {
			return;
		}
		if (this._indexDeltaRoot && sameProjectRoot(this._indexDeltaRoot, root) && this._indexDeltaSub) {
			return;
		}
		this._indexDeltaSub?.dispose();
		this._indexDeltaSub = undefined;
		this._indexDeltaRoot = root;

		const index = WorkspaceMetadataIndexHost.tryGet(root);
		if (!index) {
			return;
		}
		this._indexDeltaSub = index.onDidChangeDelta((event) => {
			if (
				this._disposed ||
				this._activeRefreshCount > 0 ||
				!this._workspaceRoot ||
				!sameProjectRoot(this._workspaceRoot, event.projectRoot)
			) {
				return;
			}
			if (event.kind === 'delta' && event.changedPaths.length === 0) {
				return;
			}
			void this.applyIndexDeltaRefresh(event.projectRoot);
		});
	}

	private async applyIndexDeltaRefresh(root: string): Promise<void> {
		const generation = this._refreshGeneration;
		try {
			const dto = await loadProjectMetadataTree(this._context, root);
			const treeRoot = dto.projectRoot || root;
			if (this._disposed || generation !== this._refreshGeneration || !this.showsProject(treeRoot)) {
				return;
			}
			nestedSubsystemChildrenCache.clear();
			templateMenuTokenCache.clear();
			this._workspaceRoot = treeRoot;
			this._dto = dto;
			this.rebuildItemCache(treeRoot, dto);
			this._notice = this._sourceItems.length === 0 ? 'Исходный код не найден' : undefined;
			this._onDidChange.fire(undefined);
		} catch (e) {
			log.warn(`фоновое обновление индекса метаданных: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/**
	 * Текущий проект сменился: отбор по подсистемам снимается, состав прежнего проекта
	 * убирается сразу, состав нового читается заново.
	 */
	async refreshForCurrentProject(): Promise<void> {
		this._subsystemFilter = undefined;
		const refreshing = this.refresh();
		this._onDidChange.fire(undefined);
		await refreshing;
	}

	/** Раскладка проекта изменилась: дерево перечитывается, когда сменились конфигурация, расширения или внешние объекты. */
	async syncWithProjectLayout(): Promise<void> {
		const root = this._workspaceRoot;
		if (!root) {
			return;
		}
		try {
			const scope = await configurationScope(root);
			const externalKey = externalSignature(await resolveProjectLayout(root));
			if (
				scope.configuration?.dir !== this._contentConfigurationDir
				|| !sameExtensionDirs(this._contentExtensionDirs ?? [], extensionDirsOf(scope))
				|| externalKey !== this._contentExternalKey
			) {
				await this.refresh();
			}
		} catch (e) {
			log.warn(`раскладка проекта: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	/**
	 * Раскрытые источники проекта дерева; пусто - состояние ещё не сохраняли. Дерево
	 * перестраивается целиком, и без этого каждое обновление возвращало бы раскрытой
	 * основную конфигурацию, а свёрнутыми - расширения.
	 */
	private expandedSources(): Set<string> | undefined {
		const saved = projectMemento(this._workspaceRoot).get<string[]>(METADATA_EXPANDED_SOURCES_STATE);
		return saved === undefined ? undefined : new Set(saved);
	}

	/**
	 * Запоминает, раскрыт ли узел верхнего уровня. Хранится только он: глубже узлы создаются
	 * по мере раскрытия, и восстанавливать их всё равно нечем.
	 *
	 * @param sourceId Идентификатор: конфигурация, расширение или внешние файлы.
	 */
	rememberSourceExpanded(sourceId: string, expanded: boolean): void {
		const current = this.expandedSources() ?? new Set(
			this._sourceItems.filter((s) => s.sourceKind === 'main').map((s) => s.sourceId)
		);
		if (expanded) {
			current.add(sourceId);
		} else {
			current.delete(sourceId);
		}
		void projectMemento(this._workspaceRoot).update(METADATA_EXPANDED_SOURCES_STATE, [...current]);
	}

	/**
	 * Последнее дерево после успешного refresh; иначе `undefined`.
	 */
	getCachedTree(): ProjectMetadataTreeDto | undefined {
		return this._dto;
	}

	/** Корень проекта, чей состав показывает дерево. */
	get projectRoot(): string | undefined {
		return this._workspaceRoot;
	}

	/**
	 * Узел файла в дереве; без узла проект файла, если дерево показывает другой проект.
	 *
	 * @param fileAbs - Абсолютный путь файла
	 * @param fileProject - Проект файла
	 */
	async locateFile(
		fileAbs: string,
		fileProject: string | undefined
	): Promise<{ node: vscode.TreeItem } | { otherProject: string } | undefined> {
		const node = await this.findNodeForFile(fileAbs);
		if (node) {
			return { node };
		}
		return fileProject !== undefined && this._workspaceRoot !== undefined && !this.isFileProjectShownInTree(fileProject)
			? { otherProject: fileProject }
			: undefined;
	}

	private isFileProjectShownInTree(fileProject: string): boolean {
		if (!this._workspaceRoot) {
			return false;
		}
		if (sameProjectRoot(fileProject, this._workspaceRoot)) {
			return true;
		}
		return this._sourceItems.some(
			(item) =>
				item.metadataRootAbs !== undefined &&
				(sameProjectRoot(fileProject, item.metadataRootAbs) ||
					sameProjectRoot(fileProject, path.dirname(item.metadataRootAbs)))
		);
	}

	/**
	 * Прочитанное дерево, если оно принадлежит проекту `root`.
	 *
	 * @param root - Корень проекта
	 */
	cachedTreeOf(root: string | undefined): ProjectMetadataTreeDto | undefined {
		return this.showsProject(root) ? this._dto : undefined;
	}

	showsProject(root: string | undefined): boolean {
		return (
			root !== undefined &&
			root.length > 0 &&
			this._workspaceRoot !== undefined &&
			this._workspaceRoot.length > 0 &&
			(sameProjectRoot(root, this._workspaceRoot) || isSameOrUnderSolutionPath(root, this._workspaceRoot))
		);
	}

	/** Дерево показывает выбранный проект, а не корень вызова команды. */
	private selectedRoot(): string | undefined {
		return outsideProject(() => currentRoot());
	}

	/**
	 * Каталог исходников активной конфигурации.
	 *
	 * Пока дерево прочитано, каталог берётся из него: у проекта EDT это
	 * подкаталог src проекта, а не настроенный путь выгрузки.
	 */
	resolveCfRoot(): string | undefined {
		const main = this.mainSource();
		if (main?.metadataRootAbs) {
			return main.metadataRootAbs;
		}
		const root = currentRoot();
		if (!root) {
			return undefined;
		}
		return path.normalize(path.join(root, CONVENTIONAL_PATHS.cf));
	}

	/** Описание активной конфигурации: Configuration.xml выгрузки либо Configuration.mdo проекта EDT. */
	get configurationXml(): string | undefined {
		const main = this.mainSource();
		if (main?.configurationXmlAbs) {
			return main.configurationXmlAbs;
		}
		const cf = this.resolveCfRoot();
		if (!cf) {
			return undefined;
		}
		return path.join(cf, 'Configuration.xml');
	}

	/** Основная конфигурация из дерева, если дерево показывает проект, в котором выполняется вызов. */
	private mainSource(): MetadataSourceTreeItem | undefined {
		if (!this.showsProject(currentRoot())) {
			return undefined;
		}
		return this._sourceItems.find((item) => item.sourceKind === 'main');
	}

	/** Оставляет в дереве только внешние отчёты и обработки. */
	private applyExternalSources(root: string, dto: ProjectMetadataTreeDto): void {
		const sources = dto.sources.filter((source) => source.kind === 'externalErf' || source.kind === 'externalEpf');
		const external = { ...dto, sources };
		this._dto = external;
		this.rebuildItemCache(root, external);
	}

	async refresh(options?: { forceRevalidate?: boolean }): Promise<void> {
		const generation = ++this._refreshGeneration;
		this._activeRefreshCount += 1;
		if (!this._initialRefreshSettled && !this._initialRefreshPromise) {
			this._initialRefreshPromise = new Promise<void>((resolve) => {
				this._resolveInitialRefresh = resolve;
			});
		}
		let shouldFire = false;
		try {
			this._lastError = undefined;
			this._notice = undefined;
			this._dto = undefined;
			this._sourceItems = [];
			this._groupsBySource.clear();
			this._subgroupsByGroup.clear();
			this._leavesByGroup.clear();
			this._leavesBySubgroup.clear();
			this._flatLeavesBySource.clear();
			this._notesBySource.clear();
			this._objectSectionsByLeaf.clear();
			this._objectNodesBySection.clear();
			this._tabularAttrsByNode.clear();
			this._httpMethodsByNode.clear();
			this._nestedSubsystemChildrenByLeaf.clear();
			this._subsystemsBySource.clear();
			nestedSubsystemChildrenCache.clear();
			templateMenuTokenCache.clear();

			const root = this.selectedRoot();
			this._workspaceRoot = root;
			if (!root) {
				this._indexDeltaSub?.dispose();
				this._indexDeltaSub = undefined;
				this._indexDeltaRoot = undefined;
				this._contentExternalKey = '';
				this._notice = 'Нет открытой папки workspace';
				shouldFire = true;
				return;
			}

			try {
				const dto = await loadProjectMetadataTree(this._context, root, {
					forceRevalidate: options?.forceRevalidate,
				});
				if (generation !== this._refreshGeneration) {
					return;
				}
				const treeRoot = dto.projectRoot || root;
				this._workspaceRoot = treeRoot;
				const scope = await configurationScope(treeRoot);
				this._contentConfigurationDir = scope.configuration?.dir;
				this._contentExtensionDirs = extensionDirsOf(scope);
				this._contentExternalKey = externalSignature(await resolveProjectLayout(treeRoot));
				this._dto = dto;
				this.rebuildItemCache(treeRoot, dto);
				this.bindIndexDeltaWatcher(treeRoot);
				if (this._sourceItems.length === 0) {
					this._notice = 'Исходный код не найден';
				}
				// Панель дерева показывает проверку выгрузки только конфигуратору: у проекта EDT своя проверка
				const main = this._dto.sources.find((source) => source.kind === 'main');
				void vscode.commands.executeCommand(
					'setContext',
					'1c-agy-tools.metadata.mainFormat',
					main?.configurationXmlRelativePath ? formatOfFile(main.configurationXmlRelativePath) : 'designer'
				);
			} catch (e) {
				if (generation !== this._refreshGeneration) {
					return;
				}
				const msg = e instanceof Error ? e.message : String(e);
				if (refusedWithoutConfiguration(msg)) {
					log.warn(`дерево: ${msg}`);
					const layout = await resolveProjectLayout(root);
					this._contentExternalKey = externalSignature(layout);
					const fromLayout = externalSourcesFromLayout(root, layout);
					if (fromLayout.sources.length > 0) {
						this.applyExternalSources(root, fromLayout);
					} else {
						this._notice = 'Исходный код не найден';
					}
				} else {
					log.error(`дерево: ${msg}`);
					this._lastError = msg;
					void offerGithubTokenOnRateLimit(msg);
				}
			}
			shouldFire = true;
		} finally {
			this._activeRefreshCount = Math.max(0, this._activeRefreshCount - 1);
			if (this._activeRefreshCount === 0 && !this._initialRefreshSettled) {
				this._initialRefreshSettled = true;
				this._resolveInitialRefresh?.();
				this._resolveInitialRefresh = undefined;
			}
		}
		if (shouldFire && !this._disposed) {
			this._onDidChange.fire(undefined);
		}
	}

	setSubsystemFilter(
		subsystemName: string,
		allowedObjectNames: ReadonlySet<string>,
		allowedObjectKeys?: ReadonlySet<string>,
		allowedSubsystemNames?: ReadonlySet<string>,
		caption?: string
	): void {
		this._subsystemFilter = { subsystemName, allowedObjectNames, allowedObjectKeys, allowedSubsystemNames, caption };
		this._onDidChange.fire(undefined);
	}

	/**
	 * Поиск по имени объекта: пустая строка снимает фильтр. Запрос из нескольких слов
	 * ищет объекты, где встречается каждое слово («демо замет» находит «_ДемоЗаметки»).
	 */
	setTextFilter(query: string): void {
		const terms = query
			.trim()
			.toLowerCase()
			.split(/\s+/)
			.filter((term) => term.length > 0);
		const next = terms.length > 0 ? { query: query.trim(), terms } : undefined;
		if (next?.query === this._textFilter?.query) {
			return;
		}
		this._textFilter = next;
		this._onDidChange.fire(undefined);
	}

	getTextFilter(): string | undefined {
		return this._textFilter?.query;
	}

	/** Подсистемы всех источников — кандидаты для фильтра по подсистеме. */
	listSubsystemLeaves(): MetadataLeafTreeItem[] {
		const out: MetadataLeafTreeItem[] = [];
		for (const bySource of this._subsystemsBySource.values()) {
			out.push(...bySource.values());
		}
		return out;
	}

	clearSubsystemFilter(): void {
		if (!this._subsystemFilter) {
			return;
		}
		this._subsystemFilter = undefined;
		this._onDidChange.fire(undefined);
	}

	getSubsystemFilterName(): string | undefined {
		return this._subsystemFilter?.subsystemName;
	}

	/** Подпись действующего отбора по подсистемам для строки над деревом. */
	getSubsystemFilterCaption(): string | undefined {
		const filter = this._subsystemFilter;
		return filter ? filter.caption ?? `подсистема «${filter.subsystemName}»` : undefined;
	}

	private rebuildItemCache(workspaceRoot: string, dto: ProjectMetadataTreeDto): void {
		this._sourceItems = [];
		this._groupsBySource.clear();
		this._subgroupsByGroup.clear();
		this._leavesByGroup.clear();
		this._leavesBySubgroup.clear();
		this._flatLeavesBySource.clear();
		this._notesBySource.clear();
		this._objectSectionsByLeaf.clear();
		this._objectNodesBySection.clear();
		this._tabularAttrsByNode.clear();
		this._httpMethodsByNode.clear();
		this._nestedSubsystemChildrenByLeaf.clear();
		this._subsystemsBySource.clear();
		for (const src of dto.sources) {
			const cfgRel = src.configurationXmlRelativePath;
			const cfgAbs = cfgRel.length > 0 ? path.join(workspaceRoot, cfgRel) : undefined;
			const metaAbs = path.join(workspaceRoot, src.metadataRootRelativePath);
			const expanded = this.expandedSources();
			const unsupported = src.schemaSupported === false;
			const sItem = new MetadataSourceTreeItem(
				src.id, src.label, src.kind, cfgAbs, metaAbs, expanded?.has(src.id), src.support,
				src.supportEditingEnabled, src.supportGeneration,
				unsupported ? (src.schemaVersion ?? '') : undefined,
				src.version);
			const sourceIcon = metadataSourceIcon(src.kind, this._context.extensionUri);
			// Возможность изменения не включена: правки закрыты целиком, остаётся снятие с поддержки
			const editingOff = (sItem.contextValue ?? '').includes('mdSupportRules') && src.supportEditingEnabled !== true;
			sItem.iconPath =
				sourceIcon instanceof vscode.ThemeIcon
					? sourceIcon
					: supportIcon(sourceIcon, src.support ?? '', editingOff);
			this._sourceItems.push(sItem);

			if (unsupported) {
				log.warn(
					`расширение ${src.label} в ${src.metadataRootRelativePath}: формат выгрузки ${src.schemaVersion} не поддерживается, состав не прочитан`
				);
				this._notesBySource.set(src.id, new MetadataSourceNoteTreeItem(src.id, src.schemaVersion ?? ''));
				this._groupsBySource.set(src.id, []);
				continue;
			}

			if (isExternalArtifactSourceKind(src.kind)) {
				const flat: MetadataLeafTreeItem[] = [];
				for (const g of src.groups) {
					for (const it of g.items) {
						const leaf = createMetadataLeaf(
							src.id,
							g.id,
							undefined,
							it,
							workspaceRoot,
							this._context.extensionUri,
							undefined,
							undefined
						);
						this.leafSearchKey(leaf);
						flat.push(leaf);
					}
				}
				this._flatLeavesBySource.set(src.id, flat);
				this._groupsBySource.set(src.id, []);
				continue;
			}

			const groups: MetadataMdGroupTreeItem[] = [];
			const subsystemsIndex = new Map<string, MetadataLeafTreeItem>();
			for (const g of src.groups) {
				const subs = g.subgroups;
				const hasNested = (subs?.length ?? 0) > 0;
				const hasFlatItems = g.items.length > 0;
				const groupHasChildren = hasNested || hasFlatItems;
				const gItem = new MetadataMdGroupTreeItem(
					src.id,
					g.id,
					g.label,
					g.iconHint,
					groupHasChildren,
					hasNested,
					cfgAbs,
					metaAbs
				);
				gItem.iconPath = metadataGroupIcon(
					g.id,
					this._context.extensionUri,
					g.iconHint,
					preferredObjectType(g.id, g.items)
				);
				groups.push(gItem);
				const gKey = groupKey(src.id, g.id);

				if (hasNested && subs) {
					const subNodes: MetadataMdSubgroupTreeItem[] = [];
					for (const sg of subs) {
						const sgItem = new MetadataMdSubgroupTreeItem(
							src.id,
							g.id,
							sg.id,
							sg.label,
							sg.iconHint,
							sg.items.length > 0,
							cfgAbs,
							metaAbs
						);
						sgItem.iconPath = metadataGroupIcon(
							sg.id,
							this._context.extensionUri,
							sg.iconHint,
							preferredObjectType(sg.id, sg.items)
						);
						subNodes.push(sgItem);
						const sk = subgroupKey(src.id, g.id, sg.id);
						const leaves: MetadataLeafTreeItem[] = [];
						for (const it of sg.items) {
							const leaf = createMetadataLeaf(
								src.id,
								g.id,
								sg.id,
								it,
								workspaceRoot,
								this._context.extensionUri,
								cfgAbs,
								metaAbs,
								src.supportEditingEnabled === true,
								src.supportGeneration
							);
							this.leafSearchKey(leaf);
							leaves.push(leaf);
							if (normalizeMetadataObjectType(it.objectType) === 'Subsystem') {
								subsystemsIndex.set(it.name, leaf);
							}
						}
						this._leavesBySubgroup.set(sk, leaves);
					}
					this._subgroupsByGroup.set(gKey, subNodes);
					const flatLeaves: MetadataLeafTreeItem[] = [];
					for (const it of g.items) {
						const leaf = createMetadataLeaf(
							src.id,
							g.id,
							undefined,
							it,
							workspaceRoot,
							this._context.extensionUri,
							cfgAbs,
							metaAbs,
							src.supportEditingEnabled === true,
							src.supportGeneration
						);
						this.leafSearchKey(leaf);
						flatLeaves.push(leaf);
					}
					this._leavesByGroup.set(gKey, flatLeaves);
				} else {
					const leaves: MetadataLeafTreeItem[] = [];
					for (const it of g.items) {
						const leaf = createMetadataLeaf(
							src.id,
							g.id,
							undefined,
							it,
							workspaceRoot,
							this._context.extensionUri,
							cfgAbs,
							metaAbs,
							src.supportEditingEnabled === true,
							src.supportGeneration
						);
						this.leafSearchKey(leaf);
						leaves.push(leaf);
					}
					this._leavesByGroup.set(gKey, leaves);
				}
			}
			this._subsystemsBySource.set(src.id, subsystemsIndex);
			this._groupsBySource.set(src.id, groups);
		}
	}

	getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
		return element;
	}

	resolveTreeItem(
		item: vscode.TreeItem,
		element: vscode.TreeItem,
		_token: vscode.CancellationToken
	): vscode.ProviderResult<vscode.TreeItem> {
		if (element instanceof MetadataLeafTreeItem) {
			item.description = '';
			return item;
		}
		return undefined;
	}

	private savedTopLevelExpanded(id: string): boolean | undefined {
		const saved = this.expandedSources();
		return saved === undefined ? undefined : saved.has(id);
	}

	private searchMiss(): vscode.TreeItem {
		const empty = new vscode.TreeItem(
			`Ничего не найдено: «${this._textFilter?.query ?? ''}»`,
			vscode.TreeItemCollapsibleState.None
		);
		empty.iconPath = new vscode.ThemeIcon('search');
		return empty;
	}

	private textMatches(value: string): boolean {
		if (!this._textFilter) {
			return true;
		}
		const haystack = value.toLowerCase();
		return this._textFilter.terms.every((term) => haystack.includes(term));
	}

	private sourceShown(source: MetadataSourceTreeItem): boolean {
		if (!this._textFilter && !this._subsystemFilter) {
			return true;
		}
		const flat = this._flatLeavesBySource.get(source.sourceId);
		if (flat) {
			return this.filterLeaves(flat).length > 0;
		}
		return this.filterGroups(this._groupsBySource.get(source.sourceId) ?? []).length > 0;
	}

	async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
		if (!this._workspaceRoot) {
			return [];
		}
		if (!element) {
			if (this._notice) {
				return [new MetadataNoticeTreeItem(this._notice)];
			}
			if (this._lastError) {
				return [new MetadataErrorTreeItem(this._lastError.trim())];
			}
			if (this._textFilter && !this.anySourceHasMatches()) {
				return [this.searchMiss()];
			}
			return this._sourceItems.filter((source) => this.sourceShown(source));
		}
		if (element instanceof MetadataSourceTreeItem) {
			const note = this._notesBySource.get(element.sourceId);
			if (note) {
				return [note];
			}
			const flat = this._flatLeavesBySource.get(element.sourceId);
			if (flat) {
				return this.filterLeaves(flat);
			}
			const groups = this._groupsBySource.get(element.sourceId) ?? [];
			return this.filterGroups(groups);
		}
		if (element instanceof MetadataMdGroupTreeItem) {
			const sk = groupKey(element.sourceId, element.groupId);
			const nested = this._subgroupsByGroup.get(sk);
			const leaves = this.filterLeaves(this._leavesByGroup.get(sk) ?? []);
			if (nested && nested.length > 0) {
				return [...this.filterSubgroups(nested), ...leaves];
			}
			return leaves;
		}
		if (element instanceof MetadataMdSubgroupTreeItem) {
			return this.filterLeaves(
				this._leavesBySubgroup.get(
					subgroupKey(element.sourceId, element.groupId, element.subgroupId)
				) ?? []
			);
		}
		if (element instanceof MetadataLeafTreeItem) {
			if (normalizeMetadataObjectType(element.objectType) === 'Subsystem') {
				return this.loadNestedSubsystemChildren(element);
			}
			return this.loadObjectStructureSections(element);
		}
		if (element instanceof MetadataObjectSectionTreeItem) {
			return this._objectNodesBySection.get(element.key) ?? [];
		}
		if (element instanceof MetadataObjectNodeTreeItem && element.nodeKind === 'tabularSection') {
			return this._tabularAttrsByNode.get(element.key) ?? [];
		}
		if (element instanceof MetadataObjectNodeTreeItem && element.nodeKind === 'urlTemplate') {
			return this._httpMethodsByNode.get(element.key) ?? [];
		}
		if (
			element instanceof MetadataObjectNodeTreeItem &&
			(element.nodeKind === 'table' || element.nodeKind === 'cube' || element.nodeKind === 'dimensionTable')
		) {
			return this._nestedChildrenByNode.get(element.key) ?? [];
		}
		return [];
	}

	private filterGroups(groups: MetadataMdGroupTreeItem[]): MetadataMdGroupTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return groups;
		}
		const filtered: MetadataMdGroupTreeItem[] = [];
		for (const group of groups) {
			const key = groupKey(group.sourceId, group.groupId);
			const leaves = this.filterLeaves(this._leavesByGroup.get(key) ?? []);
			const subgroups = this.filterSubgroups(this._subgroupsByGroup.get(key) ?? []);
			if (leaves.length > 0 || subgroups.length > 0) {
				this.expandWhenSearching(group);
				filtered.push(group);
			}
		}
		return filtered;
	}

	private filterSubgroups(subgroups: MetadataMdSubgroupTreeItem[]): MetadataMdSubgroupTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return subgroups;
		}
		const filtered: MetadataMdSubgroupTreeItem[] = [];
		for (const subgroup of subgroups) {
			const leaves = this.filterLeaves(
				this._leavesBySubgroup.get(
					subgroupKey(subgroup.sourceId, subgroup.groupId, subgroup.subgroupId)
				) ?? []
			);
			if (leaves.length > 0) {
				this.expandWhenSearching(subgroup);
				filtered.push(subgroup);
			}
		}
		return filtered;
	}

	/** При поиске ветки с совпадениями раскрыты: иначе результат надо разворачивать руками. */
	private expandWhenSearching(item: vscode.TreeItem): void {
		if (item.collapsibleState === vscode.TreeItemCollapsibleState.None) {
			return;
		}
		item.collapsibleState = this._textFilter
			? vscode.TreeItemCollapsibleState.Expanded
			: vscode.TreeItemCollapsibleState.Collapsed;
	}

	/**
	 * Узел скрыт активным поиском или отбором по подсистемам.
	 *
	 * Дерево такой узел не покажет, поэтому переход к нему молча ничего не сделает - о причине
	 * нужно сказать вслух.
	 */
	isHiddenByFilter(item: vscode.TreeItem): boolean {
		if (!this._subsystemFilter && !this._textFilter) {
			return false;
		}
		const leaf = item instanceof MetadataObjectNodeTreeItem || item instanceof MetadataObjectSectionTreeItem
			? item.owner
			: item;
		if (!(leaf instanceof MetadataLeafTreeItem)) {
			return false;
		}
		return this.filterLeaves([leaf]).length === 0;
	}

	private filterLeaves(leaves: MetadataLeafTreeItem[]): MetadataLeafTreeItem[] {
		if (!this._subsystemFilter && !this._textFilter) {
			return leaves;
		}
		return leaves.filter(
			(leaf) => this.isLeafAllowedBySubsystemFilter(leaf) && this.isLeafAllowedByTextFilter(leaf)
		);
	}

	private leafSearchKey(leaf: MetadataLeafTreeItem): string {
		let key = this._leafSearchText.get(leaf);
		if (key === undefined) {
			const labelStr = typeof leaf.label === 'string' ? leaf.label : leaf.label?.label ?? '';
			key = `${labelStr}\0${leaf.synonym ?? ''}\0${leaf.name}`.toLowerCase();
			this._leafSearchText.set(leaf, key);
		}
		return key;
	}

	private countFilteredLeaves(leaves: readonly MetadataLeafTreeItem[]): number {
		if (!this._subsystemFilter && !this._textFilter) {
			return leaves.length;
		}
		let count = 0;
		for (let i = 0; i < leaves.length; i += 1) {
			const leaf = leaves[i];
			if (this.isLeafAllowedBySubsystemFilter(leaf) && this.isLeafAllowedByTextFilter(leaf)) {
				count += 1;
			}
		}
		return count;
	}

	hasMetadataSources(): boolean {
		return this._sourceItems.length > 0 && !this._notice && !this._lastError;
	}

	hasSubgroups(sourceId: string, groupId: string): boolean {
		return (this._subgroupsByGroup.get(groupKey(sourceId, groupId))?.length ?? 0) > 0;
	}

	getSubgroupCount(subgroupId: string, sourceId?: string, groupId?: string): number {
		if (sourceId !== undefined && groupId !== undefined) {
			const leaves = this._leavesBySubgroup.get(subgroupKey(sourceId, groupId, subgroupId));
			return leaves ? this.countFilteredLeaves(leaves) : 0;
		}
		let total = 0;
		const suffix = `|${subgroupId}`;
		const prefix = sourceId !== undefined ? `${sourceId}|` : undefined;
		for (const [key, leaves] of this._leavesBySubgroup.entries()) {
			if (key.endsWith(suffix) && (!prefix || key.startsWith(prefix))) {
				total += this.countFilteredLeaves(leaves);
			}
		}
		return total;
	}

	getGroupCount(groupId: string, sourceId?: string): number {
		if (sourceId !== undefined) {
			const gk = groupKey(sourceId, groupId);
			let total = this.countFilteredLeaves(this._leavesByGroup.get(gk) ?? []);
			const subs = this._subgroupsByGroup.get(gk);
			if (subs) {
				for (let i = 0; i < subs.length; i += 1) {
					total += this.getSubgroupCount(subs[i].subgroupId, sourceId, groupId);
				}
			}
			return total;
		}
		let total = 0;
		const suffix = `|${groupId}`;
		for (const [key, leaves] of this._leavesByGroup.entries()) {
			if (key.endsWith(suffix)) {
				total += this.countFilteredLeaves(leaves);
			}
		}
		for (const [gk, subs] of this._subgroupsByGroup.entries()) {
			if (gk.endsWith(suffix)) {
				const sid = gk.slice(0, gk.length - suffix.length);
				for (let i = 0; i < subs.length; i += 1) {
					total += this.getSubgroupCount(subs[i].subgroupId, sid, groupId);
				}
			}
		}
		return total;
	}

	getSourceCount(sourceId: string): number {
		const flat = this._flatLeavesBySource.get(sourceId);
		if (flat) {
			return this.countFilteredLeaves(flat);
		}
		let total = 0;
		const groups = this._groupsBySource.get(sourceId) ?? [];
		for (let i = 0; i < groups.length; i += 1) {
			total += this.getGroupCount(groups[i].groupId, sourceId);
		}
		return total;
	}

	getTotalObjectCount(): number {
		let total = 0;
		for (const leaves of this._flatLeavesBySource.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		for (const leaves of this._leavesByGroup.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		for (const leaves of this._leavesBySubgroup.values()) {
			total += this.countFilteredLeaves(leaves);
		}
		return total;
	}

	/**
	 * Однопроходный поиск по прединдексированным строкам `(label + '\0' + synonym + '\0' + name).toLowerCase()`
	 * с безопасным ограничением числа совпадений для Studio-навигатора.
	 */
	collectNavigatorSearchMatches(maxMatches = 500): NavigatorSearchResult {
		const matchedSources: NavigatorSearchSourceMatch[] = [];
		let totalMatches = 0;
		let truncated = false;

		const collectFromList = (leaves: readonly MetadataLeafTreeItem[]): MetadataLeafTreeItem[] => {
			const out: MetadataLeafTreeItem[] = [];
			for (let i = 0; i < leaves.length; i += 1) {
				const leaf = leaves[i];
				if (!this.isLeafAllowedBySubsystemFilter(leaf) || !this.isLeafAllowedByTextFilter(leaf)) {
					continue;
				}
				if (totalMatches >= maxMatches) {
					truncated = true;
					break;
				}
				out.push(leaf);
				totalMatches += 1;
			}
			return out;
		};

		for (const src of this._sourceItems) {
			if (totalMatches >= maxMatches && truncated) {
				break;
			}
			if (this._notesBySource.has(src.sourceId)) {
				continue;
			}
			const flat = this._flatLeavesBySource.get(src.sourceId);
			if (flat) {
				const matchedFlat = collectFromList(flat);
				if (matchedFlat.length > 0) {
					matchedSources.push({
						source: src,
						flatLeaves: matchedFlat,
						groups: [],
						matchCount: matchedFlat.length,
					});
				}
				continue;
			}

			const matchedGroups: NavigatorSearchGroupMatch[] = [];
			let srcMatchCount = 0;
			const groups = this._groupsBySource.get(src.sourceId) ?? [];
			for (const grp of groups) {
				if (truncated) {
					break;
				}
				const gk = groupKey(src.sourceId, grp.groupId);
				const directLeaves = collectFromList(this._leavesByGroup.get(gk) ?? []);
				const matchedSubgroups: NavigatorSearchSubgroupMatch[] = [];
				let grpMatchCount = directLeaves.length;

				const subs = this._subgroupsByGroup.get(gk) ?? [];
				for (const sg of subs) {
					if (truncated) {
						break;
					}
					const sk = subgroupKey(src.sourceId, grp.groupId, sg.subgroupId);
					const sgLeaves = collectFromList(this._leavesBySubgroup.get(sk) ?? []);
					if (sgLeaves.length > 0) {
						matchedSubgroups.push({ subgroup: sg, leaves: sgLeaves });
						grpMatchCount += sgLeaves.length;
					}
				}

				if (grpMatchCount > 0) {
					matchedGroups.push({
						group: grp,
						leaves: directLeaves,
						subgroups: matchedSubgroups,
					});
					srcMatchCount += grpMatchCount;
				}
			}

			if (matchedGroups.length > 0) {
				matchedSources.push({
					source: src,
					groups: matchedGroups,
					matchCount: srcMatchCount,
				});
			}
		}

		return {
			sources: matchedSources,
			totalMatches,
			truncated,
		};
	}

	private isLeafAllowedByTextFilter(leaf: MetadataLeafTreeItem): boolean {
		if (!this._textFilter) {
			return true;
		}
		// Синоним участвует в поиске, но в подписи узла его не показываем
		const haystack = this.leafSearchKey(leaf);
		return this._textFilter.terms.every((term) => haystack.includes(term));
	}

	private anySourceHasMatches(): boolean {
		for (const source of this._sourceItems) {
			const flat = this._flatLeavesBySource.get(source.sourceId);
			if (flat && this.filterLeaves(flat).length > 0) {
				return true;
			}
			if (this.filterGroups(this._groupsBySource.get(source.sourceId) ?? []).length > 0) {
				return true;
			}
		}
		return false;
	}

	private isLeafAllowedBySubsystemFilter(leaf: MetadataLeafTreeItem): boolean {
		if (!this._subsystemFilter) {
			return true;
		}
		const subsystemNames = this._subsystemFilter.allowedSubsystemNames;
		if (normalizeMetadataObjectType(leaf.objectType) === 'Subsystem') {
			if (leaf.name === this._subsystemFilter.subsystemName) {
				return true;
			}
			if (subsystemNames && subsystemNames.has(leaf.name)) {
				return true;
			}
		}
		const objectKey = `${normalizeMetadataObjectType(leaf.objectType)}.${leaf.name}`;
		const objectKeys = this._subsystemFilter.allowedObjectKeys;
		if (objectKeys && objectKeys.has(objectKey)) {
			return true;
		}
		return this._subsystemFilter.allowedObjectNames.has(leaf.name);
	}

	/**
	 * Лист дерева, которому принадлежит файл: сам XML объекта либо что-то из его каталога
	 * (модуль, форма, макет).
	 *
	 * @param fileAbs Абсолютный путь открытого файла.
	 */
	findLeafForFile(fileAbs: string): MetadataLeafTreeItem | undefined {
		const groups: Iterable<MetadataLeafTreeItem[]> = [
			...this._flatLeavesBySource.values(),
			...this._leavesByGroup.values(),
			...this._leavesBySubgroup.values(),
		];
		for (const leaves of groups) {
			for (const leaf of leaves) {
				const objectXml = leaf.resourceUri?.fsPath;
				if (objectXml && metadataObjectOwnsFile(objectXml, fileAbs)) {
					return leaf;
				}
			}
		}
		return undefined;
	}

	/**
	 * Узел дерева, которому принадлежит файл: у формы это её узел под объектом, у остального - сам объект.
	 *
	 * Состав объекта дерево читает по мере раскрытия, поэтому секции здесь загружаются явно.
	 *
	 * @param fileAbs Абсолютный путь открытого файла.
	 */
	async findNodeForFile(fileAbs: string): Promise<vscode.TreeItem | undefined> {
		const leaf = this.findLeafForFile(fileAbs);
		if (!leaf?.resourceUri) {
			return leaf ?? this.findSourceForFile(fileAbs);
		}
		const child = objectChildFromFilePath(leaf.resourceUri.fsPath, fileAbs);
		if (!child) {
			return leaf;
		}
		const sections = await this.getChildren(leaf);
		const section = sections.find(
			(item): item is MetadataObjectSectionTreeItem =>
				item instanceof MetadataObjectSectionTreeItem && item.sectionKind === child.sectionKind
		);
		if (!section) {
			return leaf;
		}
		const nodes = await this.getChildren(section);
		const node = nodes.find(
			(item): item is MetadataObjectNodeTreeItem =>
				item instanceof MetadataObjectNodeTreeItem && item.name === child.name
		);
		return node ?? leaf;
	}

	/** Корень выгрузки: `Configuration.xml` объектом метаданных не является, но в дереве у него свой узел. */
	private findSourceForFile(fileAbs: string): MetadataSourceTreeItem | undefined {
		const file = path.normalize(fileAbs).toLowerCase();
		return this._sourceItems.find(
			(source) =>
				source.configurationXmlAbs !== undefined &&
				path.normalize(source.configurationXmlAbs).toLowerCase() === file
		);
	}

	getParent(element: vscode.TreeItem): vscode.TreeItem | undefined {
		if (element instanceof MetadataObjectSectionTreeItem) {
			return element.owner;
		}
		if (element instanceof MetadataObjectNodeTreeItem) {
			if (element.nodeKind === 'tabularAttribute' || element.nodeKind === 'httpMethod') {
				const map = element.nodeKind === 'tabularAttribute' ? this._tabularAttrsByNode : this._httpMethodsByNode;
				for (const [nodeKey, children] of map.entries()) {
					if (children.some((it) => it.key === element.key)) {
						for (const sectionNodes of this._objectNodesBySection.values()) {
							const parent = sectionNodes.find((it) => it.key === nodeKey);
							if (parent) {
								return parent;
							}
						}
					}
				}
				return undefined;
			}
			for (const [sectionKey, children] of this._objectNodesBySection.entries()) {
				if (children.some((it) => it.key === element.key)) {
					for (const sections of this._objectSectionsByLeaf.values()) {
						const parent = sections.find((it) => it.key === sectionKey);
						if (parent) {
							return parent;
						}
					}
				}
			}
			return undefined;
		}
		if (element instanceof MetadataSourceNoteTreeItem) {
			return this._sourceItems.find((s) => s.sourceId === element.sourceId);
		}
		if (element instanceof MetadataLeafTreeItem) {
			if (element instanceof MetadataSubsystemChildTreeItem) {
				return element.parentLeaf;
			}
			if (element.subgroupId) {
				return this._subgroupsByGroup
					.get(groupKey(element.sourceId, element.groupId))
					?.find((s) => s.subgroupId === element.subgroupId);
			}
			const groups = this._groupsBySource.get(element.sourceId);
			return groups?.find((g) => g.groupId === element.groupId);
		}
		if (element instanceof MetadataMdSubgroupTreeItem) {
			return this._groupsBySource
				.get(element.sourceId)
				?.find((g) => g.groupId === element.groupId);
		}
		if (element instanceof MetadataMdGroupTreeItem) {
			return this._sourceItems.find((s) => s.sourceId === element.sourceId);
		}
		return undefined;
	}

	private async loadObjectStructureSections(leaf: MetadataLeafTreeItem): Promise<vscode.TreeItem[]> {
		if (!leaf.resourceUri) {
			return [];
		}
		const sectionSpecs = sectionSpecsForObjectType(leaf.objectType);
		if (sectionSpecs.length === 0) {
			return [];
		}
		const leafKey = `${leaf.sourceId}|${leaf.groupId}|${leaf.subgroupId ?? ''}|${leaf.objectType}|${leaf.name}`;
		const cached = this._objectSectionsByLeaf.get(leafKey);
		if (cached) {
			return cached;
		}
		let dto: MdObjectStructureDto = {
			kind: '',
			internalName: leaf.name,
			attributes: [],
			tabularSections: [],
			forms: [],
			commands: [],
			templates: [],
		};
		if (STRUCTURE_SUPPORTED_OBJECT_TYPES.has(normalizeMetadataObjectType(leaf.objectType))) {
			try {
				dto = await this.loadObjectStructure(leaf);
			} catch (e) {
				log.warn(`структура: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		// Состояния подчинённых субъектов одним чтением: своё правило есть у
		// формы, макета и каждого элемента объекта
		const childStates = await this.loadChildSupportStates(leaf);
		const childSupport = (
			nodeKind: MetadataNodeKind,
			name: string,
			tabularSection?: string
		): string | undefined => {
			const subdir = nodeKind === 'form' ? 'Forms' : nodeKind === 'template' ? 'Templates' : undefined;
			if (subdir) {
				if (!leaf.resourceUri) {
					return undefined;
				}
				// У выгрузки форма и макет описаны своим файлом, у проекта EDT лежат своим каталогом
				const edt = formatOfFile(leaf.resourceUri.fsPath) === 'edt';
				const stem = path.basename(leaf.resourceUri.fsPath, edt ? '.mdo' : '.xml');
				return childStates.get(edt ? `${stem}/${subdir}/${name}` : `${stem}/${subdir}/${name}.xml`);
			}
			const elementKey = childSupportElementKey(nodeKind, name, tabularSection);
			return elementKey ? childStates.get(elementKey) : undefined;
		};
		const sections: MetadataObjectSectionTreeItem[] = [];
		for (const spec of sectionSpecs) {
			if (spec.source === 'tabularSections') {
				const tabularSections = objectStructureTabularSectionsList(dto.tabularSections);
				const tsSection = new MetadataObjectSectionTreeItem(
					`${leafKey}|${spec.kind}`,
					spec.kind,
					`${spec.title} (${tabularSections.length})`,
					tabularSections.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(tsSection);
				const tsNodes: MetadataObjectNodeTreeItem[] = [];
				for (const ts of tabularSections) {
					const node = new MetadataObjectNodeTreeItem(
						`${tsSection.key}|${ts.name}`,
						'tabularSection',
						ts.name,
						ts.name,
						ts.attributes.length > 0,
						this._context.extensionUri,
						leaf,
						ts.name,
						childSupport('tabularSection', ts.name)
					);
					tsNodes.push(node);
					this._tabularAttrsByNode.set(
						node.key,
						ts.attributes.map(
							(it, index) =>
								new MetadataObjectNodeTreeItem(
									`${node.key}|${it.name}|${index}`,
									'tabularAttribute',
									it.name,
									it.name,
									false,
									this._context.extensionUri,
									leaf,
									ts.name,
									childSupport('tabularAttribute', it.name, ts.name)
								)
						)
					);
				}
				this._objectNodesBySection.set(tsSection.key, tsNodes);
				continue;
			}

			if (spec.source === 'urlTemplates') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const methodsByTemplate = readHttpUrlTemplateMethods(leaf.resourceUri.fsPath);
				const urlSection = new MetadataObjectSectionTreeItem(
					`${leafKey}|${spec.kind}`,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(urlSection);
				const urlNodes: MetadataObjectNodeTreeItem[] = [];
				for (let index = 0; index < items.length; index++) {
					const itemName = items[index];
					const methods = methodsByTemplate.get(itemName) ?? [];
					const urlNode = new MetadataObjectNodeTreeItem(
						`${urlSection.key}|${itemName}|${index}`,
						'urlTemplate',
						itemName,
						itemName,
						methods.length > 0,
						this._context.extensionUri,
						leaf,
						undefined,
						childSupport('urlTemplate', itemName)
					);
					urlNodes.push(urlNode);
					if (methods.length > 0) {
						this._httpMethodsByNode.set(
							urlNode.key,
							methods.map(
								(m, mIndex) =>
									new MetadataObjectNodeTreeItem(
										`${urlNode.key}|${m.name}|${mIndex}`,
										'httpMethod',
										m.name,
										m.httpMethod && m.httpMethod !== m.name ? `${m.name} (${m.httpMethod})` : m.name,
										false,
										this._context.extensionUri,
										leaf,
										undefined,
										undefined,
										m.handler
									)
							)
						);
					}
				}
				this._objectNodesBySection.set(urlSection.key, urlNodes);
				continue;
			}

			if (spec.source === 'tables') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const section = new MetadataObjectSectionTreeItem(
					`${leafKey}|${spec.kind}`,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(section);
				const nodes = items.map((tableName, index) => {
					const nestedTpls = dto.nestedTemplates?.[`table:${tableName}`] ?? [];
					const nodeKey = `${section.key}|${tableName}|${index}`;
					const ownerTarget: EdtTemplateOwnerTarget = { kind: 'table', tableName };
					const tableNode = new MetadataObjectNodeTreeItem(
						nodeKey,
						'table',
						tableName,
						tableName,
						true,
						this._context.extensionUri,
						leaf,
						undefined,
						childSupport('table', tableName),
						undefined,
						ownerTarget
					);
					const tplSection = new MetadataObjectSectionTreeItem(
						`${nodeKey}|templates`,
						'templates',
						`Макеты (${nestedTpls.length})`,
						nestedTpls.length > 0,
						this._context.extensionUri,
						leaf,
						ownerTarget
					);
					this._objectNodesBySection.set(
						tplSection.key,
						nestedTpls.map(
							(tpl, tIdx) =>
								new MetadataObjectNodeTreeItem(
									`${nodeKey}|tpl|${tpl.name}|${tIdx}`,
									'template',
									tpl.name,
									tpl.name,
									false,
									this._context.extensionUri,
									leaf,
									undefined,
									childSupport('template', tpl.name),
									undefined,
									ownerTarget
								)
						)
					);
					this._nestedChildrenByNode.set(nodeKey, [tplSection]);
					return tableNode;
				});
				this._objectNodesBySection.set(section.key, nodes);
				continue;
			}

			if (spec.source === 'cubes') {
				const items = objectStructureItemsForSection(dto, spec.source);
				const section = new MetadataObjectSectionTreeItem(
					`${leafKey}|${spec.kind}`,
					spec.kind,
					`${spec.title} (${items.length})`,
					items.length > 0,
					this._context.extensionUri,
					leaf
				);
				sections.push(section);
				const nodes = items.map((cubeName, index) => {
					const cubeTpls = dto.nestedTemplates?.[`cube:${cubeName}`] ?? [];
					const dimPrefix = `dimensionTable:${cubeName}::`;
					const dimEntries = Object.entries(dto.nestedTemplates ?? {}).filter(([k]) => k.startsWith(dimPrefix));
					const nodeKey = `${section.key}|${cubeName}|${index}`;
					const cubeTarget: EdtTemplateOwnerTarget = { kind: 'cube', cubeName };
					const cubeTplSection = new MetadataObjectSectionTreeItem(
						`${nodeKey}|templates`,
						'templates',
						`Макеты (${cubeTpls.length})`,
						cubeTpls.length > 0,
						this._context.extensionUri,
						leaf,
						cubeTarget
					);
					this._objectNodesBySection.set(
						cubeTplSection.key,
						cubeTpls.map(
							(tpl, tIdx) =>
								new MetadataObjectNodeTreeItem(
									`${nodeKey}|tpl|${tpl.name}|${tIdx}`,
									'template',
									tpl.name,
									tpl.name,
									false,
									this._context.extensionUri,
									leaf,
									undefined,
									childSupport('template', tpl.name),
									undefined,
									cubeTarget
								)
						)
					);
					const cubeChildren: Array<MetadataObjectSectionTreeItem | MetadataObjectNodeTreeItem> = [cubeTplSection];
					for (let dIdx = 0; dIdx < dimEntries.length; dIdx += 1) {
						const [dimKey, dimTpls] = dimEntries[dIdx];
						const dimName = dimKey.slice(dimPrefix.length);
						const dimNodeKey = `${nodeKey}|dim|${dimName}|${dIdx}`;
						const dimTarget: EdtTemplateOwnerTarget = {
							kind: 'dimensionTable',
							cubeName,
							dimensionTableName: dimName,
						};
						const dimNode = new MetadataObjectNodeTreeItem(
							dimNodeKey,
							'dimensionTable',
							dimName,
							dimName,
							true,
							this._context.extensionUri,
							leaf,
							undefined,
							undefined,
							undefined,
							dimTarget
						);
						const dimTplSection = new MetadataObjectSectionTreeItem(
							`${dimNodeKey}|templates`,
							'templates',
							`Макеты (${dimTpls.length})`,
							dimTpls.length > 0,
							this._context.extensionUri,
							leaf,
							dimTarget
						);
						this._objectNodesBySection.set(
							dimTplSection.key,
							dimTpls.map(
								(tpl, tIdx) =>
									new MetadataObjectNodeTreeItem(
										`${dimNodeKey}|tpl|${tpl.name}|${tIdx}`,
										'template',
										tpl.name,
										tpl.name,
										false,
										this._context.extensionUri,
										leaf,
										undefined,
										childSupport('template', tpl.name),
										undefined,
										dimTarget
									)
							)
						);
						this._nestedChildrenByNode.set(dimNodeKey, [dimTplSection]);
						cubeChildren.push(dimNode);
					}
					const cubeNode = new MetadataObjectNodeTreeItem(
						nodeKey,
						'cube',
						cubeName,
						cubeName,
						true,
						this._context.extensionUri,
						leaf,
						undefined,
						childSupport('cube', cubeName),
						undefined,
						cubeTarget
					);
					this._nestedChildrenByNode.set(nodeKey, cubeChildren);
					return cubeNode;
				});
				this._objectNodesBySection.set(section.key, nodes);
				continue;
			}

			const items = objectStructureItemsForSection(dto, spec.source);
			const section = new MetadataObjectSectionTreeItem(
				`${leafKey}|${spec.kind}`,
				spec.kind,
				`${spec.title} (${items.length})`,
				items.length > 0,
				this._context.extensionUri,
				leaf
			);
			sections.push(section);
			this._objectNodesBySection.set(
				section.key,
				items.map(
					(itemName, index) =>
						new MetadataObjectNodeTreeItem(
							`${section.key}|${itemName}|${index}`,
							spec.nodeKind,
							itemName,
							itemName,
							false,
							this._context.extensionUri,
							leaf,
							undefined,
							childSupport(spec.nodeKind, itemName)
						)
				)
			);
		}
		this._objectSectionsByLeaf.set(leafKey, sections);
		return sections;
	}

	/**
	 * Состояния поддержки объекта и его форм с макетами: путь файла внутри
	 * выгрузки -> locked либо editable. Вне поддержки карта пустая.
	 */
	private async loadChildSupportStates(leaf: MetadataLeafTreeItem): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		if (!supportEnabled() || !leaf.resourceUri || (leaf.support !== 'locked' && leaf.support !== 'editable')) {
			return out;
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			return out;
		}
		try {
			const states = await readEdtObjectSupportStates(leaf.resourceUri.fsPath);
			for (const [key, state] of Object.entries(states)) {
				if (typeof state !== 'string' || state.length === 0) {
					continue;
				}
				// Ключ элемента приходит готовым, у файла путь режется до каталога объекта
				out.set(key.startsWith('element:') ? key : key.split('/').slice(1).join('/'), state);
			}
		} catch (e) {
			log.warn(`поддержка состава: ${e instanceof Error ? e.message : String(e)}`);
		}
		return out;
	}

	private async loadObjectStructure(leaf: MetadataLeafTreeItem): Promise<MdObjectStructureDto> {
		if (!leaf.resourceUri) {
			throw new Error('Нет данных для загрузки структуры объекта.');
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			throw new Error('Структура объекта поддерживается только в формате 1C:EDT (.mdo).');
		}
		const raw = readEdtObjectStructure(leaf.resourceUri.fsPath);
		return {
			...raw,
			forms: raw.forms.map((f) => (typeof f === 'string' ? f : f.name)),
			templates: raw.templates.map((t) => (typeof t === 'string' ? t : t.name)),
		};
	}

	private async loadNestedSubsystemChildren(leaf: MetadataLeafTreeItem): Promise<vscode.TreeItem[]> {
		if (!leaf.resourceUri || !leaf.configurationXmlAbs || !leaf.metadataRootAbs) {
			return [];
		}
		if (formatOfFile(leaf.resourceUri.fsPath) !== 'edt') {
			return [];
		}
		const leafKey = this.leafCacheKey(leaf);
		const cached = this._nestedSubsystemChildrenByLeaf.get(leafKey);
		if (cached) {
			return cached;
		}
		try {
			const dto = await readEdtObjectProperties(leaf.resourceUri.fsPath);
			const nestedNames = (dto.nestedSubsystems ?? [])
				.filter((x): x is string => typeof x === 'string' && x.length > 0)
				.map((s) => (s.includes('.') ? s.slice(s.lastIndexOf('.') + 1) : s));
			const sourceSubsystems = this._subsystemsBySource.get(leaf.sourceId) ?? new Map<string, MetadataLeafTreeItem>();
			const children: MetadataSubsystemChildTreeItem[] = [];
			for (const nestedName of nestedNames) {
				if (this.hasSubsystemAncestorWithName(leaf, nestedName)) {
					continue;
				}
				const original = sourceSubsystems.get(nestedName);
				let childTemplate: MetadataLeafTreeItem | undefined = original;
				if (!childTemplate) {
					const derived = this.deriveNestedSubsystemLeaf(leaf, nestedName);
					if (derived) {
						childTemplate = derived;
					}
				}
				if (!childTemplate) {
					continue;
				}
				children.push(
					new MetadataSubsystemChildTreeItem(
						leaf,
						childTemplate.sourceId,
						childTemplate.groupId,
						childTemplate.subgroupId,
						childTemplate.objectType,
						childTemplate.name,
						childTemplate.relativePath,
						childTemplate.objectBelonging,
						this._workspaceRoot ?? '',
						this._context.extensionUri,
						childTemplate.configurationXmlAbs,
						childTemplate.metadataRootAbs,
						childTemplate.open,
						childTemplate.support,
						childTemplate.supportRulesOpen,
						childTemplate.supportGeneration
					)
				);
			}
			this._nestedSubsystemChildrenByLeaf.set(leafKey, children);
			return children;
		} catch {
			return [];
		}
	}

	private hasSubsystemAncestorWithName(leaf: MetadataLeafTreeItem, subsystemName: string): boolean {
		if (leaf.name === subsystemName) {
			return true;
		}
		let cursor: MetadataLeafTreeItem | undefined = leaf;
		while (cursor instanceof MetadataSubsystemChildTreeItem) {
			if (cursor.parentLeaf.name === subsystemName) {
				return true;
			}
			cursor = cursor.parentLeaf;
		}
		return false;
	}

	private leafCacheKey(leaf: MetadataLeafTreeItem): string {
		return `${leaf.sourceId}|${leaf.groupId}|${leaf.subgroupId ?? ''}|${leaf.objectType}|${leaf.name}|${leaf.relativePath ?? ''}`;
	}

	private deriveNestedSubsystemLeaf(parentLeaf: MetadataLeafTreeItem, nestedName: string): MetadataLeafTreeItem | undefined {
		if (!parentLeaf.resourceUri || !this._workspaceRoot) {
			return undefined;
		}
		const candidateAbs = nestedSubsystemFileOf(parentLeaf.resourceUri.fsPath, nestedName);
		if (!fs.existsSync(candidateAbs)) {
			return undefined;
		}
		const rel = path.relative(this._workspaceRoot, candidateAbs).replaceAll('\\', '/');
		return new MetadataLeafTreeItem(
			parentLeaf.sourceId,
			parentLeaf.groupId,
			parentLeaf.subgroupId,
			'Subsystem',
			nestedName,
			rel,
			parentLeaf.objectBelonging,
			this._workspaceRoot,
			this._context.extensionUri,
			parentLeaf.configurationXmlAbs,
			parentLeaf.metadataRootAbs,
			{ action: 'properties' },
			parentLeaf.support,
			parentLeaf.supportRulesOpen,
			parentLeaf.supportGeneration
		);
	}
}

function createMetadataLeaf(
	sourceId: string,
	groupId: string,
	subgroupId: string | undefined,
	item: MetadataItemDto,
	workspaceRoot: string,
	extensionUri: vscode.Uri,
	configurationXmlAbs: string | undefined,
	metadataRootAbs: string | undefined,
	supportRulesOpen?: boolean,
	supportGeneration?: string
): MetadataLeafTreeItem {
	const rel = item.relativePath?.length ? item.relativePath : undefined;
	return new MetadataLeafTreeItem(
		sourceId,
		groupId,
		subgroupId,
		item.objectType,
		item.name,
		rel,
		item.objectBelonging,
		workspaceRoot,
		extensionUri,
		configurationXmlAbs,
		metadataRootAbs,
		resolveMetadataOpen(item.open, workspaceRoot),
		item.support,
		supportRulesOpen,
		supportGeneration,
		item.synonym
	);
}

function groupKey(sourceId: string, groupId: string): string {
	return `${sourceId}|${groupId}`;
}

function subgroupKey(sourceId: string, groupId: string, subgroupId: string): string {
	return `${sourceId}|${groupId}|${subgroupId}`;
}

function isExternalArtifactSourceKind(kind: string): boolean {
	return kind === 'externalErf' || kind === 'externalEpf';
}
