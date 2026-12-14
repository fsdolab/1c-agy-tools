/**
 * Чистое ядро Studio-навигатора метаданных (без зависимостей от `vscode`).
 * Используется провайдером `MetadataNavigatorViewProvider` и модульными тестами `node --test`.
 * @module metadataNavigatorCore
 */

export type NavigatorNodeKind =
	| 'source'
	| 'group'
	| 'subgroup'
	| 'object'
	| 'section'
	| 'childNode'
	| 'note'
	| 'notice'
	| 'error'
	| 'oscriptGroup'
	| 'oscriptMember'
	| 'oscriptTask'
	| 'empty';

export type NavigatorCategoryChipId =
	| 'all'
	| 'catalog'
	| 'document'
	| 'register'
	| 'reportProc'
	| 'common'
	| 'cfe';

export interface NavigatorCategoryChip {
	readonly id: NavigatorCategoryChipId;
	readonly label: string;
}

export interface NavigatorQuickAction {
	readonly command: string;
	readonly label: string;
	readonly icon: 'form' | 'module' | 'properties' | 'add' | 'run' | 'copy' | 'log';
}

export interface NavigatorContextMenuItem {
	readonly command: string;
	readonly label: string;
	readonly group: string;
	readonly danger?: boolean;
}

export interface NavigatorNodeDto {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly tooltip?: string;
	readonly nodeKind: NavigatorNodeKind;
	readonly category: NavigatorCategoryChipId;
	readonly objectType?: string;
	readonly iconKey: string;
	readonly badge?: string;
	readonly count?: number;
	readonly hasChildren: boolean;
	readonly expanded: boolean;
	readonly childrenLoaded: boolean;
	readonly children?: readonly NavigatorNodeDto[];
	readonly contextTokens: readonly string[];
	readonly quickActions: readonly NavigatorQuickAction[];
	readonly defaultCommand?: string;
	readonly isAdopted?: boolean;
	readonly support?: 'locked' | 'editable';
}

export interface NavigatorContextMenuOptions {
	readonly subsystemFilterActive?: boolean;
}

export const NAVIGATOR_SEARCH_MAX_MATCHES = 500;

export const NAVIGATOR_CATEGORY_CHIPS: readonly NavigatorCategoryChip[] = [
	{ id: 'all', label: 'Все' },
	{ id: 'catalog', label: 'Справочники' },
	{ id: 'document', label: 'Документы' },
	{ id: 'register', label: 'Регистры' },
	{ id: 'reportProc', label: 'Отчёты и обработки' },
	{ id: 'common', label: 'Общие' },
	{ id: 'cfe', label: 'Расширения (CFE)' },
] as const;

const OBJECT_TYPE_ALIASES: Readonly<Record<string, string>> = {
	BusinessProcesses: 'BusinessProcess',
	Catalogs: 'Catalog',
	Documents: 'Document',
	DocumentJournals: 'DocumentJournal',
	DocumentNumerators: 'DocumentNumerator',
	Sequences: 'Sequence',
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
	Constants: 'Constant',
	Subsystems: 'Subsystem',
	CommonModules: 'CommonModule',
	SessionParameters: 'SessionParameter',
	Roles: 'Role',
	CommonAttributes: 'CommonAttribute',
	EventSubscriptions: 'EventSubscription',
	ScheduledJobs: 'ScheduledJob',
	FunctionalOptions: 'FunctionalOption',
	FunctionalOptionsParameters: 'FunctionalOptionsParameter',
	DefinedTypes: 'DefinedType',
	CommonCommands: 'CommonCommand',
	CommandGroups: 'CommandGroup',
	CommonForms: 'CommonForm',
	CommonTemplates: 'CommonTemplate',
	CommonPictures: 'CommonPicture',
	XDTOPackages: 'XDTOPackage',
	WSReferences: 'WSReference',
	WebSocketClients: 'WebSocketClient',
	StyleItems: 'StyleItem',
	Styles: 'Style',
	Languages: 'Language',
	PaletteColors: 'PaletteColor',
	Queues: 'Queue',
	Interfaces: 'Interface',
};

function normalizeObjectType(objectType: string | undefined): string {
	if (!objectType) {
		return '';
	}
	return OBJECT_TYPE_ALIASES[objectType] ?? objectType;
}

function isAdoptedBelonging(objectBelonging: unknown): boolean {
	return typeof objectBelonging === 'string' && objectBelonging.trim().toLowerCase() === 'adopted';
}

const CATALOG_OBJECT_TYPES = new Set([
	'Catalog',
	'Enum',
	'Constant',
	'ChartOfCharacteristicTypes',
	'ChartOfAccounts',
	'ChartOfCalculationTypes',
]);

const CATALOG_GROUP_IDS = new Set([
	'catalogs',
	'enums',
	'constants',
	'chartOfCharacteristicTypes',
	'chartsOfCharacteristicTypes',
	'chartOfAccounts',
	'chartsOfAccounts',
	'chartOfCalculationTypes',
	'chartsOfCalculationTypes',
]);

const DOCUMENT_OBJECT_TYPES = new Set([
	'Document',
	'DocumentJournal',
	'DocumentNumerator',
	'Sequence',
	'BusinessProcess',
	'Task',
]);

const DOCUMENT_GROUP_IDS = new Set([
	'documents',
	'documentJournals',
	'documentNumerators',
	'sequences',
	'businessProcesses',
	'tasks',
]);

const REGISTER_OBJECT_TYPES = new Set([
	'InformationRegister',
	'AccumulationRegister',
	'AccountingRegister',
	'CalculationRegister',
]);

const REGISTER_GROUP_IDS = new Set([
	'informationRegisters',
	'accumulationRegisters',
	'accountingRegisters',
	'calculationRegisters',
]);

const REPORT_PROC_OBJECT_TYPES = new Set([
	'Report',
	'DataProcessor',
	'ExternalReport',
	'ExternalDataProcessor',
]);

const REPORT_PROC_GROUP_IDS = new Set([
	'reports',
	'dataProcessors',
	'externalReports',
	'externalDataProcessors',
]);

const COMMON_OBJECT_TYPES = new Set([
	'Subsystem',
	'CommonModule',
	'SessionParameter',
	'Role',
	'CommonAttribute',
	'ExchangePlan',
	'FilterCriterion',
	'EventSubscription',
	'ScheduledJob',
	'Bot',
	'FunctionalOption',
	'FunctionalOptionsParameter',
	'DefinedType',
	'SettingsStorage',
	'CommonCommand',
	'CommandGroup',
	'CommonForm',
	'CommonTemplate',
	'CommonPicture',
	'XDTOPackage',
	'WebService',
	'HTTPService',
	'WSReference',
	'WebSocketClient',
	'IntegrationService',
	'Interface',
	'StyleItem',
	'Style',
	'Language',
	'PaletteColor',
	'Queue',
	'ExternalDataSource',
]);

const COMMON_GROUP_IDS = new Set([
	'common',
	'externalDataSources',
]);

export interface ResolveCategoryInput {
	readonly nodeKind?: NavigatorNodeKind;
	readonly sourceKind?: string;
	readonly objectBelonging?: string;
	readonly objectType?: string;
	readonly groupId?: string;
	readonly subgroupId?: string;
	readonly contextTokens?: readonly string[] | string;
	readonly ownerCategory?: NavigatorCategoryChipId;
}

/**
 * Определяет категорию узла навигатора для фильтрации по быстрым чипам.
 */
export function resolveCategoryForMetadataNode(input: ResolveCategoryInput): NavigatorCategoryChipId {
	const tokens = parseContextTokens(input.contextTokens);
	if (
		input.sourceKind === 'extension' ||
		isAdoptedBelonging(input.objectBelonging) ||
		tokens.has('metadataExtensionRoot')
	) {
		return 'cfe';
	}

	if (input.sourceKind === 'externalErf' || input.sourceKind === 'externalEpf') {
		return 'reportProc';
	}

	const objectType = normalizeObjectType(input.objectType);
	if (objectType) {
		if (CATALOG_OBJECT_TYPES.has(objectType)) {
			return 'catalog';
		}
		if (DOCUMENT_OBJECT_TYPES.has(objectType)) {
			return 'document';
		}
		if (REGISTER_OBJECT_TYPES.has(objectType)) {
			return 'register';
		}
		if (REPORT_PROC_OBJECT_TYPES.has(objectType)) {
			return 'reportProc';
		}
		if (COMMON_OBJECT_TYPES.has(objectType)) {
			return 'common';
		}
	}

	const subgroupId = input.subgroupId ?? '';
	if (subgroupId) {
		if (DOCUMENT_GROUP_IDS.has(subgroupId)) {
			return 'document';
		}
		if (subgroupId.startsWith('common_') || COMMON_GROUP_IDS.has(subgroupId)) {
			return 'common';
		}
	}

	const groupId = input.groupId ?? '';
	if (groupId) {
		if (CATALOG_GROUP_IDS.has(groupId)) {
			return 'catalog';
		}
		if (DOCUMENT_GROUP_IDS.has(groupId)) {
			return 'document';
		}
		if (REGISTER_GROUP_IDS.has(groupId)) {
			return 'register';
		}
		if (REPORT_PROC_GROUP_IDS.has(groupId)) {
			return 'reportProc';
		}
		if (COMMON_GROUP_IDS.has(groupId) || groupId.startsWith('common_')) {
			return 'common';
		}
	}

	if ((input.nodeKind === 'section' || input.nodeKind === 'childNode') && input.ownerCategory) {
		return input.ownerCategory;
	}

	return 'all';
}

/**
 * Проверяет, подходит ли узел (или его загруженные потомки) под выбранный чип категории.
 */
export function matchesCategoryChip(
	node: Pick<NavigatorNodeDto, 'category' | 'nodeKind' | 'contextTokens' | 'isAdopted' | 'children'>,
	chipId: NavigatorCategoryChipId
): boolean {
	if (chipId === 'all') {
		return true;
	}
	if (chipId === 'cfe') {
		if (
			node.category === 'cfe' ||
			node.isAdopted === true ||
			node.contextTokens.includes('metadataExtensionRoot')
		) {
			return true;
		}
		return Array.isArray(node.children) && node.children.some((child) => matchesCategoryChip(child, 'cfe'));
	}
	if (node.category === chipId) {
		return true;
	}
	return Array.isArray(node.children) && node.children.some((child) => matchesCategoryChip(child, chipId));
}

export type NavigatorIconKey =
	| 'catalog'
	| 'document'
	| 'register'
	| 'report'
	| 'dataProcessor'
	| 'common'
	| 'module'
	| 'form'
	| 'command'
	| 'template'
	| 'role'
	| 'subsystem'
	| 'cfe'
	| 'locked'
	| 'editable'
	| 'source'
	| 'extension'
	| 'external'
	| 'folder'
	| 'attribute'
	| 'tabularSection'
	| 'error'
	| 'info'
	| 'oscript';

export interface ResolveIconKeyInput {
	readonly nodeKind?: NavigatorNodeKind;
	readonly childKind?: string;
	readonly sectionKind?: string;
	readonly sourceKind?: string;
	readonly objectType?: string;
	readonly groupId?: string;
	readonly subgroupId?: string;
	readonly support?: string;
	readonly isAdopted?: boolean;
}

const ICON_BY_OBJECT_TYPE: Readonly<Record<string, NavigatorIconKey>> = {
	Catalog: 'catalog',
	Enum: 'catalog',
	Constant: 'catalog',
	ChartOfCharacteristicTypes: 'catalog',
	ChartOfAccounts: 'catalog',
	ChartOfCalculationTypes: 'catalog',
	Document: 'document',
	DocumentJournal: 'document',
	DocumentNumerator: 'document',
	Sequence: 'document',
	BusinessProcess: 'document',
	Task: 'document',
	InformationRegister: 'register',
	AccumulationRegister: 'register',
	AccountingRegister: 'register',
	CalculationRegister: 'register',
	Report: 'report',
	ExternalReport: 'report',
	DataProcessor: 'dataProcessor',
	ExternalDataProcessor: 'dataProcessor',
	CommonModule: 'module',
	CommonForm: 'form',
	Interface: 'form',
	CommonCommand: 'command',
	CommandGroup: 'command',
	CommonTemplate: 'template',
	Role: 'role',
	Subsystem: 'subsystem',
	Language: 'common',
	CommonAttribute: 'attribute',
};

const ICON_BY_GROUP_OR_SUBGROUP: Readonly<Record<string, NavigatorIconKey>> = {
	catalogs: 'catalog',
	enums: 'catalog',
	constants: 'catalog',
	chartOfCharacteristicTypes: 'catalog',
	chartsOfCharacteristicTypes: 'catalog',
	chartOfAccounts: 'catalog',
	chartsOfAccounts: 'catalog',
	chartOfCalculationTypes: 'catalog',
	chartsOfCalculationTypes: 'catalog',
	documents: 'document',
	documentJournals: 'document',
	documentNumerators: 'document',
	sequences: 'document',
	businessProcesses: 'document',
	tasks: 'document',
	informationRegisters: 'register',
	accumulationRegisters: 'register',
	accountingRegisters: 'register',
	calculationRegisters: 'register',
	reports: 'report',
	externalReports: 'report',
	dataProcessors: 'dataProcessor',
	externalDataProcessors: 'dataProcessor',
	common: 'common',
	common_subsystem: 'subsystem',
	common_commonmodule: 'module',
	common_role: 'role',
	common_commonform: 'form',
	common_commoncommand: 'command',
	common_commandgroup: 'command',
	common_commontemplate: 'template',
	common_commonattribute: 'attribute',
	cfe: 'cfe',
};

const ICON_BY_CHILD_OR_SECTION: Readonly<Record<string, NavigatorIconKey>> = {
	form: 'form',
	forms: 'form',
	command: 'command',
	commands: 'command',
	httpMethod: 'command',
	function: 'command',
	functions: 'command',
	template: 'template',
	templates: 'template',
	module: 'module',
	tabularSection: 'tabularSection',
	tabularSections: 'tabularSection',
	table: 'tabularSection',
	tables: 'tabularSection',
	attribute: 'attribute',
	attributes: 'attribute',
	tabularAttribute: 'attribute',
	value: 'attribute',
	values: 'attribute',
	column: 'attribute',
	columns: 'attribute',
	addressingAttribute: 'attribute',
	addressingAttributes: 'attribute',
	operation: 'command',
	operations: 'command',
	urlTemplate: 'common',
	urlTemplates: 'common',
	channel: 'common',
	channels: 'common',
	dimension: 'register',
	dimensions: 'register',
	resource: 'register',
	resources: 'register',
	accountingFlag: 'register',
	accountingFlags: 'register',
	extDimensionAccountingFlag: 'register',
	extDimensionAccountingFlags: 'register',
	recalculation: 'register',
	recalculations: 'register',
	cube: 'catalog',
	cubes: 'catalog',
};

/**
 * Возвращает ключ векторной иконки для узла Studio-навигатора.
 */
export function iconKeyForMetadataNode(input: ResolveIconKeyInput): NavigatorIconKey {
	if (input.nodeKind === 'error') {
		return 'error';
	}
	if (input.nodeKind === 'notice' || input.nodeKind === 'note' || input.nodeKind === 'empty') {
		return 'info';
	}
	if (
		input.nodeKind === 'oscriptGroup' ||
		input.nodeKind === 'oscriptMember' ||
		input.nodeKind === 'oscriptTask'
	) {
		return 'oscript';
	}
	if (input.nodeKind === 'source') {
		if (input.sourceKind === 'extension') {
			return 'extension';
		}
		if (input.sourceKind === 'externalErf' || input.sourceKind === 'externalEpf') {
			return 'external';
		}
		return 'source';
	}

	const childOrSection = input.childKind ?? input.sectionKind;
	if (childOrSection && ICON_BY_CHILD_OR_SECTION[childOrSection]) {
		return ICON_BY_CHILD_OR_SECTION[childOrSection];
	}

	const normalizedType = normalizeObjectType(input.objectType);
	if (normalizedType) {
		if (ICON_BY_OBJECT_TYPE[normalizedType]) {
			return ICON_BY_OBJECT_TYPE[normalizedType];
		}
		if (COMMON_OBJECT_TYPES.has(normalizedType)) {
			return 'common';
		}
	}

	if (input.subgroupId && ICON_BY_GROUP_OR_SUBGROUP[input.subgroupId]) {
		return ICON_BY_GROUP_OR_SUBGROUP[input.subgroupId];
	}
	if (input.groupId && ICON_BY_GROUP_OR_SUBGROUP[input.groupId]) {
		return ICON_BY_GROUP_OR_SUBGROUP[input.groupId];
	}
	if (input.subgroupId?.startsWith('common_')) {
		return 'common';
	}

	if (input.nodeKind === 'group' || input.nodeKind === 'subgroup') {
		return 'folder';
	}

	if (input.support === 'locked') {
		return 'locked';
	}
	if (input.support === 'editable') {
		return 'editable';
	}
	if (input.isAdopted) {
		return 'cfe';
	}

	return 'common';
}

/**
 * Формирует детерминированный идентификатор узла с привязкой к родителю (без коллизий между
 * одинаковыми объектами в основной ветке и вложенных подсистемах).
 */
export function buildNavigatorNodeId(parentId: string | undefined, segment: string): string {
	const safeSegment = segment.replaceAll('%', '%25').replaceAll('::', '%3A%3A');
	if (!parentId) {
		return safeSegment;
	}
	return `${parentId}::${safeSegment}`;
}

function parseContextTokens(contextTokens: readonly string[] | string | undefined): Set<string> {
	if (!contextTokens) {
		return new Set();
	}
	if (typeof contextTokens === 'string') {
		return new Set(contextTokens.trim().split(/\s+/).filter((t) => t.length > 0));
	}
	const out = new Set<string>();
	for (const entry of contextTokens) {
		for (const part of entry.trim().split(/\s+/)) {
			if (part.length > 0) {
				out.add(part);
			}
		}
	}
	return out;
}

function hasTokenPrefix(tokens: ReadonlySet<string>, prefix: string): boolean {
	for (const token of tokens) {
		if (token.startsWith(prefix)) {
			return true;
		}
	}
	return false;
}

export interface BuildQuickActionsInput {
	readonly nodeKind?: NavigatorNodeKind;
	readonly contextTokens: readonly string[] | string;
	readonly objectType?: string;
	readonly defaultCommand?: string;
}

/**
 * Собирает компактный набор быстрых hover-действий для строки дерева (максимум 3 кнопки).
 */
export function buildNavigatorQuickActions(input: BuildQuickActionsInput): NavigatorQuickAction[] {
	const tokens = parseContextTokens(input.contextTokens);
	const actions: NavigatorQuickAction[] = [];
	const pushUnique = (action: NavigatorQuickAction): void => {
		if (!actions.some((existing) => existing.command === action.command)) {
			actions.push(action);
		}
	};

	if (
		tokens.has('mdCanAdd') ||
		tokens.has('metadataSourceExternalArtifact') ||
		tokens.has('oneScriptPackageGroupClass') ||
		tokens.has('oneScriptPackageGroupModule') ||
		tokens.has('oneScriptPackageGroupExecutable') ||
		tokens.has('oneScriptTasksGroup')
	) {
		pushUnique({ command: '1c-agy-tools.metadata.addObject', label: '+ Добавить', icon: 'add' });
	}

	if (tokens.has('mdSectionAdd') || tokens.has('mdChildAdd')) {
		pushUnique({ command: '1c-agy-tools.metadata.addChildNode', label: '+ Добавить', icon: 'add' });
	}

	if (tokens.has('mdFormModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openForm', label: 'Форма', icon: 'form' });
		pushUnique({ command: '1c-agy-tools.metadata.openFormModule', label: 'Модуль', icon: 'module' });
	} else if (tokens.has('mdObjModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openObjectModule', label: 'Модуль', icon: 'module' });
	} else if (tokens.has('mdRecModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openRecordSetModule', label: 'Модуль', icon: 'module' });
	} else if (tokens.has('mdValModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openValueManagerModule', label: 'Модуль', icon: 'module' });
	} else if (tokens.has('mdModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openModule', label: 'Модуль', icon: 'module' });
	} else if (tokens.has('mdMgrModule')) {
		pushUnique({ command: '1c-agy-tools.metadata.openManagerModule', label: 'Модуль', icon: 'module' });
	}

	if (tokens.has('mdSpreadsheet')) {
		pushUnique({ command: '1c-agy-tools.metadata.openTemplate', label: 'Макет', icon: 'form' });
	}
	if (tokens.has('mdDcs')) {
		pushUnique({ command: '1c-agy-tools.metadata.openDcs', label: 'СКД', icon: 'form' });
	}
	if (tokens.has('oneScriptTask')) {
		pushUnique({ command: '1c-agy-tools.metadata.runTask', label: 'Запустить', icon: 'run' });
	}
	if (tokens.has('metadataError') || tokens.has('metadataNotice')) {
		pushUnique({ command: '1c-agy-tools.metadata.copyError', label: 'Копировать', icon: 'copy' });
		pushUnique({ command: '1c-agy-tools.metadata.showLog', label: 'Журнал', icon: 'log' });
	}

	if (
		tokens.has('metadataSourceConfigLike') ||
		tokens.has('metadataObjectProperties') ||
		tokens.has('metadataObjectPropertiesSubsystem') ||
		tokens.has('metadataLeafFile') ||
		hasTokenPrefix(tokens, 'metadataChild_')
	) {
		pushUnique({ command: '1c-agy-tools.metadata.openProperties', label: 'Свойства', icon: 'properties' });
	}

	return actions.slice(0, 3);
}

interface ContextMenuRule {
	readonly command: string;
	readonly label: string;
	readonly group: string;
	readonly danger?: boolean;
	readonly matches: (tokens: ReadonlySet<string>, options?: NavigatorContextMenuOptions) => boolean;
}

const hasAnyObjectLike = (tokens: ReadonlySet<string>): boolean =>
	tokens.has('metadataObjectProperties') ||
	tokens.has('metadataObjectPropertiesSubsystem') ||
	tokens.has('metadataLeafFile');

const CONTEXT_MENU_RULES: readonly ContextMenuRule[] = [
	// 1_open@*
	{
		command: '1c-agy-tools.metadata.openForm',
		label: 'Открыть форму',
		group: '1_open@1',
		matches: (tokens) => tokens.has('mdFormModule'),
	},
	{
		command: '1c-agy-tools.metadata.openTemplate',
		label: 'Открыть макет',
		group: '1_open@1',
		matches: (tokens) => tokens.has('mdSpreadsheet'),
	},
	{
		command: '1c-agy-tools.metadata.openRoleRights',
		label: 'Редактор прав роли',
		group: '1_open@1',
		matches: (tokens) => tokens.has('mdRoleRights'),
	},
	{
		command: '1c-agy-tools.metadata.openExternalConnectionModule',
		label: 'Открыть модуль внешнего соединения',
		group: '1_open@2',
		matches: (tokens) => tokens.has('metadataSourceConfigLike'),
	},
	{
		command: '1c-agy-tools.metadata.openObjectModule',
		label: 'Открыть модуль объекта',
		group: '1_open@2',
		matches: (tokens) => tokens.has('mdObjModule'),
	},
	{
		command: '1c-agy-tools.metadata.openRecordSetModule',
		label: 'Открыть модуль набора записей',
		group: '1_open@2',
		matches: (tokens) => tokens.has('mdRecModule'),
	},
	{
		command: '1c-agy-tools.metadata.openValueManagerModule',
		label: 'Открыть модуль менеджера значения',
		group: '1_open@2',
		matches: (tokens) => tokens.has('mdValModule'),
	},
	{
		command: '1c-agy-tools.metadata.openModule',
		label: 'Открыть модуль',
		group: '1_open@2',
		matches: (tokens) => tokens.has('mdModule'),
	},
	{
		command: '1c-agy-tools.metadata.openApplicationModule',
		label: 'Открыть модуль приложения',
		group: '1_open@3',
		matches: (tokens) => tokens.has('metadataSourceConfigLike'),
	},
	{
		command: '1c-agy-tools.metadata.openManagerModule',
		label: 'Открыть модуль менеджера',
		group: '1_open@3',
		matches: (tokens) => tokens.has('mdMgrModule'),
	},
	{
		command: '1c-agy-tools.metadata.openSessionModule',
		label: 'Открыть модуль сеанса',
		group: '1_open@4',
		matches: (tokens) => tokens.has('metadataSourceConfigLike'),
	},
	{
		command: '1c-agy-tools.metadata.openFormModule',
		label: 'Открыть модуль формы',
		group: '1_open@4',
		matches: (tokens) => tokens.has('mdFormModule'),
	},
	{
		command: '1c-agy-tools.metadata.openDcs',
		label: 'Открыть схему компоновки',
		group: '1_open@5',
		matches: (tokens) => tokens.has('mdDcs'),
	},
	{
		command: '1c-agy-tools.metadata.openCommandInterface',
		label: 'Командный интерфейс',
		group: '1_open@6',
		matches: (tokens) => tokens.has('metadataObjectPropertiesSubsystem'),
	},
	{
		command: '1c-agy-tools.metadata.openPredefined',
		label: 'Предопределённые элементы',
		group: '1_open@7',
		matches: (tokens) => tokens.has('mdHasPredefined'),
	},
	// 1_run@*
	{
		command: '1c-agy-tools.metadata.runTask',
		label: 'Запустить',
		group: '1_run@1',
		matches: (tokens) => tokens.has('oneScriptTask'),
	},
	// 2_reveal@*
	{
		command: '1c-agy-tools.metadata.openSourceXml',
		label: 'Открыть XML',
		group: '2_reveal@1',
		matches: (tokens) =>
			tokens.has('metadataSourceConfigLike') ||
			tokens.has('metadataSourceUnsupported') ||
			hasAnyObjectLike(tokens) ||
			tokens.has('metadataObjectForm'),
	},
	{
		command: '1c-agy-tools.metadata.openFormContentXml',
		label: 'Открыть XML содержимого',
		group: '2_reveal@2',
		matches: (tokens) => tokens.has('metadataObjectForm') || tokens.has('mdFormModule'),
	},
	{
		command: '1c-agy-tools.metadata.er.openForObject',
		label: 'Открыть ER-диаграмму объекта',
		group: '2_reveal@3',
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	// 3_create@*
	{
		command: '1c-agy-tools.metadata.addObject',
		label: 'Добавить объект',
		group: '3_create@1',
		matches: (tokens) =>
			tokens.has('mdCanAdd') ||
			tokens.has('metadataSourceExternalArtifact') ||
			tokens.has('oneScriptPackageGroupClass') ||
			tokens.has('oneScriptPackageGroupModule') ||
			tokens.has('oneScriptPackageGroupExecutable') ||
			tokens.has('oneScriptTasksGroup'),
	},
	{
		command: '1c-agy-tools.metadata.addChildNode',
		label: 'Добавить',
		group: '3_create@2',
		matches: (tokens) => tokens.has('mdSectionAdd') || tokens.has('mdChildAdd'),
	},
	{
		command: '1c-agy-tools.epf.addBspRegistration',
		label: 'Добавить регистрацию БСП',
		group: '3_create@8',
		matches: (tokens) => tokens.has('metadataLeafFile'),
	},
	{
		command: '1c-agy-tools.cfe.borrowObject',
		label: 'Добавить объект в расширение',
		group: '3_create@9',
		matches: (tokens) => tokens.has('metadataObjectProperties') && tokens.has('mdMainSource'),
	},
	{
		command: '1c-agy-tools.cfe.adoptObjectWithModules',
		label: 'Добавить объект с модулями в расширение (EDT)',
		group: '3_create@10',
		matches: (tokens) => tokens.has('metadataObjectProperties') && tokens.has('mdMainSource'),
	},
	// 4_build@*
	{
		command: '1c-agy-tools.metadata.compile',
		label: 'Собрать',
		group: '4_build@1',
		matches: (tokens) =>
			tokens.has('metadataSourceConfigLike') ||
			tokens.has('metadataSourceUnsupported') ||
			tokens.has('metadataSourceExternalArtifact') ||
			tokens.has('metadataLeafFile'),
	},
	// 5_edit@*
	{
		command: '1c-agy-tools.metadata.renameChildNode',
		label: 'Переименовать',
		group: '5_edit@1',
		matches: (tokens) => tokens.has('mdChildEdit') || tokens.has('metadataChildMutatable'),
	},
	{
		command: '1c-agy-tools.metadata.renameObject',
		label: 'Переименовать',
		group: '5_edit@1',
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	{
		command: '1c-agy-tools.metadata.setChildNodeType',
		label: 'Изменить тип',
		group: '5_edit@2',
		matches: (tokens) => tokens.has('mdChildTyped') || tokens.has('metadataChildHasType'),
	},
	{
		command: '1c-agy-tools.metadata.duplicateChildNode',
		label: 'Дублировать',
		group: '5_edit@2',
		matches: (tokens) => tokens.has('mdChildDuplicate') || tokens.has('metadataChildCanDuplicate'),
	},
	{
		command: '1c-agy-tools.metadata.duplicateObject',
		label: 'Дублировать',
		group: '5_edit@2',
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	// 5_support@*
	{
		command: '1c-agy-tools.metadata.supportSetObjectMode',
		label: 'Режим поддержки',
		group: '5_support@1',
		matches: (tokens) => tokens.has('mdSupportRule'),
	},
	{
		command: '1c-agy-tools.metadata.supportRemove',
		label: 'Снять с поддержки',
		group: '5_support@2',
		matches: (tokens) => tokens.has('mdSupportRules'),
	},
	// 6_copy@*
	{
		command: '1c-agy-tools.metadata.copyObjectName',
		label: 'Копировать имя',
		group: '6_copy@1',
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	{
		command: '1c-agy-tools.metadata.copyError',
		label: 'Копировать текст ошибки',
		group: '6_copy@1',
		matches: (tokens) => tokens.has('metadataError') || tokens.has('metadataNotice'),
	},
	{
		command: '1c-agy-tools.metadata.copyObjectPath',
		label: 'Копировать путь',
		group: '6_copy@2',
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	// 7_delete@*
	{
		command: '1c-agy-tools.metadata.registerEdtProject',
		label: 'Подключить к рабочей области 1С:EDT',
		group: '7_delete@0',
		matches: (tokens) => tokens.has('metadataExtensionRoot'),
	},
	{
		command: '1c-agy-tools.metadata.deleteChildNode',
		label: 'Удалить',
		group: '7_delete@1',
		danger: true,
		matches: (tokens) =>
			tokens.has('mdChildEdit') || tokens.has('metadataChildMutatable') || tokens.has('mdChildDelete'),
	},
	{
		command: '1c-agy-tools.metadata.deleteObject',
		label: 'Удалить',
		group: '7_delete@1',
		danger: true,
		matches: (tokens) => hasAnyObjectLike(tokens),
	},
	{
		command: '1c-agy-tools.metadata.deleteOneScriptMember',
		label: 'Удалить',
		group: '7_delete@1',
		danger: true,
		matches: (tokens) => tokens.has('oneScriptPackageMemberDeletable') || tokens.has('oneScriptTask'),
	},
	{
		command: '1c-agy-tools.metadata.deleteExtension',
		label: 'Удалить',
		group: '7_delete@1',
		danger: true,
		matches: (tokens) => tokens.has('metadataExtensionRoot'),
	},
	// 7_log@*
	{
		command: '1c-agy-tools.metadata.showLog',
		label: 'Показать журнал',
		group: '7_log@1',
		matches: (tokens) => tokens.has('metadataError') || tokens.has('metadataNotice'),
	},
	// 8_filter@*
	{
		command: '1c-agy-tools.metadata.filterBySubsystem',
		label: 'Фильтр по подсистеме',
		group: '8_filter@1',
		matches: (tokens) => tokens.has('metadataObjectPropertiesSubsystem'),
	},
	{
		command: '1c-agy-tools.metadata.clearSubsystemFilter',
		label: 'Сбросить фильтр подсистемы',
		group: '8_filter@2',
		matches: (_tokens, options) => options?.subsystemFilterActive === true,
	},
	// 9_check@*
	{
		command: '1c-agy-tools.metadata.validateDump',
		label: 'Проверить выгрузку',
		group: '9_check@1',
		matches: (tokens) => tokens.has('metadataSourceConfigLike'),
	},
	// 9_properties@*
	{
		command: '1c-agy-tools.metadata.openProperties',
		label: 'Свойства',
		group: '9_properties@1',
		matches: (tokens) =>
			tokens.has('metadataSourceConfigLike') ||
			hasAnyObjectLike(tokens) ||
			tokens.has('metadataChild') ||
			hasTokenPrefix(tokens, 'metadataChild_'),
	},
];

/**
 * Детерминированно формирует пункты контекстного меню узла Studio-навигатора
 * в полном соответствии с правилами `menus["view/item/context"]` для `1c-agy-tools-metadata-tree` в `package.json`.
 */
export function buildNavigatorContextMenu(
	contextTokens: readonly string[] | string,
	options?: NavigatorContextMenuOptions
): NavigatorContextMenuItem[] {
	const tokens = parseContextTokens(contextTokens);
	const items: NavigatorContextMenuItem[] = [];
	const seenCommands = new Set<string>();

	for (const rule of CONTEXT_MENU_RULES) {
		if (!rule.matches(tokens, options)) {
			continue;
		}
		if (seenCommands.has(rule.command)) {
			continue;
		}
		seenCommands.add(rule.command);
		items.push(
			rule.danger
				? { command: rule.command, label: rule.label, group: rule.group, danger: true }
				: { command: rule.command, label: rule.label, group: rule.group }
		);
	}

	items.sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0));
	return items;
}
