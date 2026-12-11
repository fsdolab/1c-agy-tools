import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	pickLocalizedText,
	parseMdoXml,
	readEdtConfigurationLanguageCode,
} from './edtMdoParser';
import {
	EDT_SUPPORT_RULES_FILE,
	parseEdtSupportRulesXml,
	EdtSupportRulesModel,
} from './edtSupportRules';

/**
 * Clean-room native 1C:EDT project metadata tree builder (`ProjectMetadataTreeDto`).
 * Replaces `md-sparrow build-metadata-tree` without spawning Java.
 */

export interface MetadataItemOpenDto {
	action: 'form' | 'module' | 'properties';
	relativePath?: string;
	moduleRelativePath?: string;
}

export interface MetadataItemDto {
	objectType: string;
	name: string;
	relativePath: string;
	objectBelonging?: string;
	support?: string;
	synonym?: string;
	templateKind?: string;
	open?: MetadataItemOpenDto;
}

export interface MetadataSubgroupDto {
	id: string;
	label: string;
	iconHint: string;
	items: MetadataItemDto[];
}

export interface MetadataGroupDto {
	id: string;
	label: string;
	iconHint: string;
	items: MetadataItemDto[];
	subgroups?: MetadataSubgroupDto[];
}

export interface MetadataSourceDto {
	kind: 'main' | 'extension' | string;
	id: string;
	label: string;
	configurationXmlRelativePath: string;
	metadataRootRelativePath: string;
	schemaVersion?: string;
	version?: string;
	schemaSupported?: boolean;
	support?: string;
	supportEditingEnabled?: boolean;
	supportGeneration?: string;
	groups: MetadataGroupDto[];
}

export interface ProjectMetadataTreeDto {
	projectRoot: string;
	mainSchemaVersion: string;
	mainSchemaVersionFlag: string;
	sources: MetadataSourceDto[];
}

export interface EdtMetadataTreeOptions {
	includeEmptyGroups?: boolean;
	includeNestedSubsystems?: boolean;
	externalFolders?: string[];
}

interface ConfigCollectionMapping {
	configTag: string;
	objectType: string;
	folder: string;
	groupId: string;
	subgroupId?: string;
}

const COMMON_SUBGROUP_DEFS: Array<{ id: string; label: string; iconHint: string }> = [
	{ id: 'common_subsystem', label: 'Подсистемы', iconHint: 'subsystem' },
	{ id: 'common_commonmodule', label: 'Общие модули', iconHint: 'commonModule' },
	{ id: 'common_sessionparam', label: 'Параметры сеанса', iconHint: 'sessionParameter' },
	{ id: 'common_role', label: 'Роли', iconHint: 'role' },
	{ id: 'common_commonattribute', label: 'Общие реквизиты', iconHint: 'commonAttribute' },
	{ id: 'common_exchangeplan', label: 'Планы обмена', iconHint: 'exchangePlan' },
	{ id: 'common_filtercriterion', label: 'Критерии отбора', iconHint: 'filterCriterion' },
	{ id: 'common_eventsubscription', label: 'Подписки на события', iconHint: 'eventSubscription' },
	{ id: 'common_scheduledjob', label: 'Регламентные задания', iconHint: 'scheduledJob' },
	{ id: 'common_bot', label: 'Боты', iconHint: 'bot' },
	{ id: 'common_functionaloption', label: 'Функциональные опции', iconHint: 'functionalOption' },
	{ id: 'common_functionaloptionsparam', label: 'Параметры функциональных опций', iconHint: 'functionalOptionsParameter' },
	{ id: 'common_definedtype', label: 'Определяемые типы', iconHint: 'definedType' },
	{ id: 'common_settingsstorage', label: 'Хранилища настроек', iconHint: 'settingsStorage' },
	{ id: 'common_commoncommand', label: 'Общие команды', iconHint: 'commonCommand' },
	{ id: 'common_commandgroup', label: 'Группы команд', iconHint: 'commandGroup' },
	{ id: 'common_commonform', label: 'Общие формы', iconHint: 'commonForm' },
	{ id: 'common_commontemplate', label: 'Общие макеты', iconHint: 'commonTemplate' },
	{ id: 'common_commonpicture', label: 'Общие картинки', iconHint: 'commonPicture' },
	{ id: 'common_xdtopackage', label: 'Пакеты XDTO', iconHint: 'xdtoPackage' },
	{ id: 'common_webservice', label: 'Web-сервисы', iconHint: 'webService' },
	{ id: 'common_httpservice', label: 'HTTP-сервисы', iconHint: 'httpService' },
	{ id: 'common_interface', label: 'Интерфейсы', iconHint: 'interface' },
	{ id: 'common_wsreference', label: 'WS-ссылки', iconHint: 'wsReference' },
	{ id: 'common_websocketclient', label: 'WebSocket-клиенты', iconHint: 'webSocketClient' },
	{ id: 'common_integrationservice', label: 'Сервисы интеграции', iconHint: 'integrationService' },
	{ id: 'common_styleitem', label: 'Элементы стиля', iconHint: 'styleItem' },
	{ id: 'common_style', label: 'Стили', iconHint: 'style' },
	{ id: 'common_language', label: 'Языки', iconHint: 'language' },
	{ id: 'common_palettecolor', label: 'Цвета палитры', iconHint: 'paletteColor' },
	{ id: 'common_queue', label: 'Очереди', iconHint: 'queue' },
];

const TOP_GROUP_DEFS: Array<{ id: string; label: string; iconHint: string; subgroupIds?: string[] }> = [
	{ id: 'common', label: 'Общие', iconHint: 'common', subgroupIds: COMMON_SUBGROUP_DEFS.map((s) => s.id) },
	{ id: 'constants', label: 'Константы', iconHint: 'constant' },
	{ id: 'catalogs', label: 'Справочники', iconHint: 'catalog' },
	{ id: 'documents', label: 'Документы', iconHint: 'document', subgroupIds: ['documentNumerators', 'sequences'] },
	{ id: 'documentJournals', label: 'Журналы документов', iconHint: 'documentJournal' },
	{ id: 'enums', label: 'Перечисления', iconHint: 'enum' },
	{ id: 'reports', label: 'Отчеты', iconHint: 'report' },
	{ id: 'dataProcessors', label: 'Обработки', iconHint: 'dataProcessor' },
	{ id: 'chartOfCharacteristicTypes', label: 'Планы видов характеристик', iconHint: 'chartOfCharacteristicTypes' },
	{ id: 'chartOfAccounts', label: 'Планы счетов', iconHint: 'chartOfAccounts' },
	{ id: 'chartOfCalculationTypes', label: 'Планы видов расчета', iconHint: 'chartOfCalculationTypes' },
	{ id: 'informationRegisters', label: 'Регистры сведений', iconHint: 'informationRegister' },
	{ id: 'accumulationRegisters', label: 'Регистры накопления', iconHint: 'accumulationRegister' },
	{ id: 'accountingRegisters', label: 'Регистры бухгалтерии', iconHint: 'accountingRegister' },
	{ id: 'calculationRegisters', label: 'Регистры расчета', iconHint: 'calculationRegister' },
	{ id: 'businessProcesses', label: 'Бизнес-процессы', iconHint: 'businessProcess' },
	{ id: 'tasks', label: 'Задачи', iconHint: 'task' },
	{ id: 'externalDataSources', label: 'Внешние источники данных', iconHint: 'externalDataSource' },
];

const DOCUMENT_SUBGROUP_DEFS: Array<{ id: string; label: string; iconHint: string }> = [
	{ id: 'documentNumerators', label: 'Нумераторы', iconHint: 'documentNumerator' },
	{ id: 'sequences', label: 'Последовательности', iconHint: 'sequence' },
];

const COLLECTION_MAPPINGS: ConfigCollectionMapping[] = [
	{ configTag: 'subsystems', objectType: 'Subsystem', folder: 'Subsystems', groupId: 'common', subgroupId: 'common_subsystem' },
	{ configTag: 'commonModules', objectType: 'CommonModule', folder: 'CommonModules', groupId: 'common', subgroupId: 'common_commonmodule' },
	{ configTag: 'sessionParameters', objectType: 'SessionParameter', folder: 'SessionParameters', groupId: 'common', subgroupId: 'common_sessionparam' },
	{ configTag: 'roles', objectType: 'Role', folder: 'Roles', groupId: 'common', subgroupId: 'common_role' },
	{ configTag: 'commonAttributes', objectType: 'CommonAttribute', folder: 'CommonAttributes', groupId: 'common', subgroupId: 'common_commonattribute' },
	{ configTag: 'exchangePlans', objectType: 'ExchangePlan', folder: 'ExchangePlans', groupId: 'common', subgroupId: 'common_exchangeplan' },
	{ configTag: 'filterCriteria', objectType: 'FilterCriterion', folder: 'FilterCriteria', groupId: 'common', subgroupId: 'common_filtercriterion' },
	{ configTag: 'eventSubscriptions', objectType: 'EventSubscription', folder: 'EventSubscriptions', groupId: 'common', subgroupId: 'common_eventsubscription' },
	{ configTag: 'scheduledJobs', objectType: 'ScheduledJob', folder: 'ScheduledJobs', groupId: 'common', subgroupId: 'common_scheduledjob' },
	{ configTag: 'bots', objectType: 'Bot', folder: 'Bots', groupId: 'common', subgroupId: 'common_bot' },
	{ configTag: 'functionalOptions', objectType: 'FunctionalOption', folder: 'FunctionalOptions', groupId: 'common', subgroupId: 'common_functionaloption' },
	{ configTag: 'functionalOptionsParameters', objectType: 'FunctionalOptionsParameter', folder: 'FunctionalOptionsParameters', groupId: 'common', subgroupId: 'common_functionaloptionsparam' },
	{ configTag: 'definedTypes', objectType: 'DefinedType', folder: 'DefinedTypes', groupId: 'common', subgroupId: 'common_definedtype' },
	{ configTag: 'settingsStorages', objectType: 'SettingsStorage', folder: 'SettingsStorages', groupId: 'common', subgroupId: 'common_settingsstorage' },
	{ configTag: 'commonCommands', objectType: 'CommonCommand', folder: 'CommonCommands', groupId: 'common', subgroupId: 'common_commoncommand' },
	{ configTag: 'commandGroups', objectType: 'CommandGroup', folder: 'CommandGroups', groupId: 'common', subgroupId: 'common_commandgroup' },
	{ configTag: 'commonForms', objectType: 'CommonForm', folder: 'CommonForms', groupId: 'common', subgroupId: 'common_commonform' },
	{ configTag: 'commonTemplates', objectType: 'CommonTemplate', folder: 'CommonTemplates', groupId: 'common', subgroupId: 'common_commontemplate' },
	{ configTag: 'commonPictures', objectType: 'CommonPicture', folder: 'CommonPictures', groupId: 'common', subgroupId: 'common_commonpicture' },
	{ configTag: 'xdtoPackages', objectType: 'XDTOPackage', folder: 'XDTOPackages', groupId: 'common', subgroupId: 'common_xdtopackage' },
	{ configTag: 'webServices', objectType: 'WebService', folder: 'WebServices', groupId: 'common', subgroupId: 'common_webservice' },
	{ configTag: 'httpServices', objectType: 'HTTPService', folder: 'HTTPServices', groupId: 'common', subgroupId: 'common_httpservice' },
	{ configTag: 'interfaces', objectType: 'Interface', folder: 'Interfaces', groupId: 'common', subgroupId: 'common_interface' },
	{ configTag: 'wsReferences', objectType: 'WSReference', folder: 'WSReferences', groupId: 'common', subgroupId: 'common_wsreference' },
	{ configTag: 'webSocketClients', objectType: 'WebSocketClient', folder: 'WebSocketClients', groupId: 'common', subgroupId: 'common_websocketclient' },
	{ configTag: 'integrationServices', objectType: 'IntegrationService', folder: 'IntegrationServices', groupId: 'common', subgroupId: 'common_integrationservice' },
	{ configTag: 'styleItems', objectType: 'StyleItem', folder: 'StyleItems', groupId: 'common', subgroupId: 'common_styleitem' },
	{ configTag: 'styles', objectType: 'Style', folder: 'Styles', groupId: 'common', subgroupId: 'common_style' },
	{ configTag: 'languages', objectType: 'Language', folder: 'Languages', groupId: 'common', subgroupId: 'common_language' },
	{ configTag: 'paletteColors', objectType: 'PaletteColor', folder: 'PaletteColors', groupId: 'common', subgroupId: 'common_palettecolor' },
	{ configTag: 'queues', objectType: 'Queue', folder: 'Queues', groupId: 'common', subgroupId: 'common_queue' },
	{ configTag: 'constants', objectType: 'Constant', folder: 'Constants', groupId: 'constants' },
	{ configTag: 'catalogs', objectType: 'Catalog', folder: 'Catalogs', groupId: 'catalogs' },
	{ configTag: 'documents', objectType: 'Document', folder: 'Documents', groupId: 'documents' },
	{ configTag: 'documentNumerators', objectType: 'DocumentNumerator', folder: 'DocumentNumerators', groupId: 'documents', subgroupId: 'documentNumerators' },
	{ configTag: 'sequences', objectType: 'Sequence', folder: 'Sequences', groupId: 'documents', subgroupId: 'sequences' },
	{ configTag: 'documentJournals', objectType: 'DocumentJournal', folder: 'DocumentJournals', groupId: 'documentJournals' },
	{ configTag: 'enums', objectType: 'Enum', folder: 'Enums', groupId: 'enums' },
	{ configTag: 'reports', objectType: 'Report', folder: 'Reports', groupId: 'reports' },
	{ configTag: 'dataProcessors', objectType: 'DataProcessor', folder: 'DataProcessors', groupId: 'dataProcessors' },
	{ configTag: 'chartsOfCharacteristicTypes', objectType: 'ChartOfCharacteristicTypes', folder: 'ChartsOfCharacteristicTypes', groupId: 'chartOfCharacteristicTypes' },
	{ configTag: 'chartsOfAccounts', objectType: 'ChartOfAccounts', folder: 'ChartsOfAccounts', groupId: 'chartOfAccounts' },
	{ configTag: 'chartsOfCalculationTypes', objectType: 'ChartOfCalculationTypes', folder: 'ChartsOfCalculationTypes', groupId: 'chartOfCalculationTypes' },
	{ configTag: 'informationRegisters', objectType: 'InformationRegister', folder: 'InformationRegisters', groupId: 'informationRegisters' },
	{ configTag: 'accumulationRegisters', objectType: 'AccumulationRegister', folder: 'AccumulationRegisters', groupId: 'accumulationRegisters' },
	{ configTag: 'accountingRegisters', objectType: 'AccountingRegister', folder: 'AccountingRegisters', groupId: 'accountingRegisters' },
	{ configTag: 'calculationRegisters', objectType: 'CalculationRegister', folder: 'CalculationRegisters', groupId: 'calculationRegisters' },
	{ configTag: 'businessProcesses', objectType: 'BusinessProcess', folder: 'BusinessProcesses', groupId: 'businessProcesses' },
	{ configTag: 'tasks', objectType: 'Task', folder: 'Tasks', groupId: 'tasks' },
	{ configTag: 'externalDataSources', objectType: 'ExternalDataSource', folder: 'ExternalDataSources', groupId: 'externalDataSources' },
];

export interface DiscoveredEdtSource {
	kind: 'main' | 'extension' | 'external';
	id: string;
	label: string;
	projectDir: string;
	srcDir: string;
	configMdoPath: string;
}

function normalizePosixRel(fromRoot: string, targetPath: string): string {
	return path.relative(fromRoot, targetPath).replace(/\\/g, '/');
}

function asArray<T>(v: unknown): T[] {
	if (Array.isArray(v)) {
		return v as T[];
	}
	if (v === undefined || v === null) {
		return [];
	}
	return [v as T];
}

function asStr(v: unknown): string {
	return typeof v === 'string' ? v : (v !== undefined && v !== null ? String(v) : '');
}

function formatSchemaVersion(rawCompat: string): string {
	if (!rawCompat) {
		return '';
	}
	const m = /Version(\d+)_(\d+)_(\d+)/.exec(rawCompat);
	if (m) {
		return `${m[1]}.${m[2]}.${m[3]}`;
	}
	return rawCompat;
}

function decodeXmlEntities(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

function readFastMdoHeader(mdoPath: string): {
	uuid: string;
	name: string;
	synonym: string;
	objectBelonging?: string;
	templateKind?: string;
	defaultForm?: string;
} {
	if (!fs.existsSync(mdoPath)) {
		return { uuid: '', name: path.basename(mdoPath, '.mdo'), synonym: '' };
	}
	const text = fs.readFileSync(mdoPath, 'utf8');
	const rootOpen = /<mdclass:[A-Za-z0-9_]+\b([^>]*)>/.exec(text);
	const uuidMatch = rootOpen ? /\buuid="([^"]+)"/.exec(rootOpen[1]) : /\buuid="([^"]+)"/.exec(text);

	let name = '';
	let objectBelonging: string | undefined;
	let templateKind: string | undefined;
	let defaultForm: string | undefined;
	let synonym = '';
	let fallbackSyn = '';

	const bodyStart = rootOpen ? rootOpen.index + rootOpen[0].length : 0;
	let depth = 0;
	let pos = bodyStart;
	let currentRootTag = '';
	let currentRootInnerStart = -1;

	while (pos < text.length) {
		const lt = text.indexOf('<', pos);
		if (lt < 0) {
			break;
		}
		if (text.startsWith('<!--', lt)) {
			const endC = text.indexOf('-->', lt + 4);
			pos = endC >= 0 ? endC + 3 : text.length;
			continue;
		}
		if (text.startsWith('<?', lt)) {
			const endPi = text.indexOf('?>', lt + 2);
			pos = endPi >= 0 ? endPi + 2 : text.length;
			continue;
		}
		const gt = text.indexOf('>', lt + 1);
		if (gt < 0) {
			break;
		}
		const tagBody = text.slice(lt + 1, gt);
		const tagEnd = gt + 1;
		if (tagBody.startsWith('/')) {
			if (depth === 0) {
				break; // Reached closing </mdclass:...>
			}
			depth -= 1;
			if (depth === 0 && currentRootTag) {
				const inner = text.slice(currentRootInnerStart, lt);
				if (currentRootTag === 'name' && !name) {
					name = decodeXmlEntities(inner).trim();
				} else if (currentRootTag === 'objectBelonging' && !objectBelonging) {
					objectBelonging = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'templateType' && !templateKind) {
					templateKind = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'defaultForm' && !defaultForm) {
					defaultForm = decodeXmlEntities(inner).trim() || undefined;
				} else if (currentRootTag === 'synonym') {
					const kMatch = /<key>([^<]*)<\/key>/.exec(inner);
					const vMatch = /<value>([^<]*)<\/value>/.exec(inner);
					const k = kMatch ? decodeXmlEntities(kMatch[1]).trim().toLowerCase() : '';
					const v = vMatch ? decodeXmlEntities(vMatch[1]) : '';
					if (!fallbackSyn && v) {
						fallbackSyn = v;
					}
					if (k === 'ru' && v && !synonym) {
						synonym = v;
					}
				}
				currentRootTag = '';
				currentRootInnerStart = -1;
			}
			pos = tagEnd;
			continue;
		}

		const selfClosing = tagBody.trimEnd().endsWith('/');
		if (!selfClosing) {
			if (depth === 0) {
				const nm = /^([A-Za-z_][A-Za-z0-9_.:-]*)/.exec(tagBody);
				const tagName = nm ? nm[1] : '';
				if (
					tagName === 'name' ||
					tagName === 'synonym' ||
					tagName === 'objectBelonging' ||
					tagName === 'templateType' ||
					tagName === 'defaultForm'
				) {
					currentRootTag = tagName;
					currentRootInnerStart = tagEnd;
				}
			}
			depth += 1;
		}
		pos = tagEnd;
	}

	return {
		uuid: uuidMatch ? uuidMatch[1] : '',
		name: name || path.basename(mdoPath, '.mdo'),
		synonym: synonym || fallbackSyn,
		objectBelonging,
		templateKind,
		defaultForm,
	};
}

function resolveOpenDescriptor(
	projectRoot: string,
	objectType: string,
	objDir: string,
	mdoRel: string,
): MetadataItemOpenDto {
	if (objectType === 'CommonForm') {
		const formPath = path.join(objDir, 'Form.form');
		const modPath = path.join(objDir, 'Module.bsl');
		return {
			action: 'form',
			relativePath: fs.existsSync(formPath) ? normalizePosixRel(projectRoot, formPath) : mdoRel,
			moduleRelativePath: fs.existsSync(modPath) ? normalizePosixRel(projectRoot, modPath) : undefined,
		};
	}
	if (objectType === 'CommonModule' || objectType === 'HTTPService' || objectType === 'WebService' || objectType === 'IntegrationService') {
		const modPath = path.join(objDir, 'Module.bsl');
		return {
			action: 'module',
			relativePath: mdoRel,
			moduleRelativePath: fs.existsSync(modPath) ? normalizePosixRel(projectRoot, modPath) : undefined,
		};
	}
	if (objectType === 'CommonCommand') {
		const modPath = path.join(objDir, 'CommandModule.bsl');
		return {
			action: 'module',
			relativePath: mdoRel,
			moduleRelativePath: fs.existsSync(modPath) ? normalizePosixRel(projectRoot, modPath) : undefined,
		};
	}
	const candidateMods = ['ObjectModule.bsl', 'RecordSetModule.bsl', 'ValueManagerModule.bsl', 'ManagerModule.bsl'];
	let modRel: string | undefined;
	for (const cm of candidateMods) {
		const p = path.join(objDir, cm);
		if (fs.existsSync(p)) {
			modRel = normalizePosixRel(projectRoot, p);
			break;
		}
	}
	return {
		action: 'properties',
		relativePath: mdoRel,
		moduleRelativePath: modRel,
	};
}

function resolveSupportModeLabel(rules: EdtSupportRulesModel | undefined, uuid: string): string | undefined {
	if (!rules || !uuid) {
		return undefined;
	}
	return rules.effectiveState(uuid);
}

function inspectDirForConfigMdo(dir: string): string | undefined {
	const direct = path.join(dir, 'Configuration', 'Configuration.mdo');
	if (fs.existsSync(direct)) {
		return direct;
	}
	const underSrc = path.join(dir, 'src', 'Configuration', 'Configuration.mdo');
	if (fs.existsSync(underSrc)) {
		return underSrc;
	}
	return undefined;
}

export function discoverEdtSources(projectRoot: string): DiscoveredEdtSource[] {
	const resolvedRoot = path.resolve(projectRoot);
	const sources: DiscoveredEdtSource[] = [];
	const seenConfigMdos = new Set<string>();

	const tryRegisterProjectDir = (candidateDir: string, forcedKind?: 'main' | 'extension'): void => {
		const cfgMdo = inspectDirForConfigMdo(candidateDir);
		if (!cfgMdo) {
			return;
		}
		const normCfg = path.resolve(cfgMdo).toLowerCase();
		if (seenConfigMdos.has(normCfg)) {
			return;
		}
		seenConfigMdos.add(normCfg);
		const srcDir = path.dirname(path.dirname(cfgMdo));
		const header = readFastMdoHeader(cfgMdo);
		const isExt = forcedKind === 'extension' || header.objectBelonging === 'Adopted';
		sources.push({
			kind: isExt ? 'extension' : 'main',
			id: isExt ? `ext:${header.name || path.basename(candidateDir)}` : 'main',
			label: header.synonym || header.name || path.basename(candidateDir),
			projectDir: candidateDir,
			srcDir,
			configMdoPath: cfgMdo,
		});
	};

	// 1. Check root itself
	tryRegisterProjectDir(resolvedRoot);

	// 2. Check cfg/ subtree (e.g. DEMOAI27/cfg/DEMOAI27)
	const cfgParent = path.join(resolvedRoot, 'cfg');
	if (fs.existsSync(cfgParent) && fs.statSync(cfgParent).isDirectory()) {
		tryRegisterProjectDir(cfgParent, 'main');
		for (const entry of fs.readdirSync(cfgParent, { withFileTypes: true })) {
			if (entry.isDirectory() && !entry.name.startsWith('.')) {
				tryRegisterProjectDir(path.join(cfgParent, entry.name), 'main');
			}
		}
	}

	// 3. Check immediate children of root (if not cfg/cfe)
	if (fs.existsSync(resolvedRoot) && fs.statSync(resolvedRoot).isDirectory()) {
		for (const entry of fs.readdirSync(resolvedRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'cfg' || entry.name === 'cfe') {
				continue;
			}
			tryRegisterProjectDir(path.join(resolvedRoot, entry.name));
		}
	}

	// 4. Check cfe/ subtree (extensions)
	const cfeParent = path.join(resolvedRoot, 'cfe');
	if (fs.existsSync(cfeParent) && fs.statSync(cfeParent).isDirectory()) {
		const walkCfe = (dir: string, depth: number): void => {
			if (depth > 3) {
				return;
			}
			tryRegisterProjectDir(dir, 'extension');
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'src' && entry.name !== 'DT-INF') {
					walkCfe(path.join(dir, entry.name), depth + 1);
				}
			}
		};
		walkCfe(cfeParent, 0);
	}

	// Ensure main comes first, extensions sorted by id
	sources.sort((a, b) => {
		if (a.kind === b.kind) {
			return a.id.localeCompare(b.id, 'ru');
		}
		return a.kind === 'main' ? -1 : 1;
	});
	return sources;
}

function buildSourceFromConfig(
	projectRoot: string,
	discovered: DiscoveredEdtSource,
	options?: EdtMetadataTreeOptions,
): { source: MetadataSourceDto; compatMode: string; schemaVersion: string } {
	const xmlText = fs.readFileSync(discovered.configMdoPath, 'utf8');
	const { root } = parseMdoXml(xmlText);
	const languageCode = readEdtConfigurationLanguageCode(discovered.configMdoPath);

	const cfgName = asStr(root.name).trim() || discovered.label;
	const cfgSyn = pickLocalizedText(root.synonym, languageCode);
	const version = asStr(root.version).trim();
	const rawCompat = asStr(root.compatibilityMode).trim() || asStr(root.configurationExtensionCompatibilityMode).trim();
	const schemaVersion = formatSchemaVersion(rawCompat);

	const distrPath = path.join(path.dirname(discovered.configMdoPath), EDT_SUPPORT_RULES_FILE);
	let rules: EdtSupportRulesModel | undefined;
	if (fs.existsSync(distrPath)) {
		try {
			rules = parseEdtSupportRulesXml(fs.readFileSync(distrPath));
		} catch {
			rules = undefined;
		}
	}
	const rootSupport = rules && !rules.isEmpty() ? rules.configurationState() : undefined;

	const groupItems = new Map<string, MetadataItemDto[]>();
	const subgroupItems = new Map<string, MetadataItemDto[]>();
	for (const g of TOP_GROUP_DEFS) {
		groupItems.set(g.id, []);
	}
	for (const sg of [...COMMON_SUBGROUP_DEFS, ...DOCUMENT_SUBGROUP_DEFS]) {
		subgroupItems.set(sg.id, []);
	}

	for (const mapping of COLLECTION_MAPPINGS) {
		const rawRefs = asArray<unknown>(root[mapping.configTag])
			.map((x) => asStr(x).trim())
			.filter(Boolean);
		const seenNames = new Set<string>();
		for (const rawRef of rawRefs) {
			const objName = rawRef.includes('.') ? rawRef.slice(rawRef.indexOf('.') + 1) : rawRef;
			if (!objName || seenNames.has(objName)) {
				continue;
			}
			seenNames.add(objName);

			const objDir = path.join(discovered.srcDir, mapping.folder, objName);
			const mdoPath = path.join(objDir, `${objName}.mdo`);
			const mdoRel = normalizePosixRel(projectRoot, mdoPath);
			const header = readFastMdoHeader(mdoPath);
			const support = resolveSupportModeLabel(rules, header.uuid);

			const item: MetadataItemDto = {
				objectType: mapping.objectType,
				name: objName,
				relativePath: mdoRel,
				...(header.objectBelonging ? { objectBelonging: header.objectBelonging } : {}),
				...(support ? { support } : {}),
				...(header.synonym ? { synonym: header.synonym } : {}),
				...(header.templateKind ? { templateKind: header.templateKind } : {}),
				open: resolveOpenDescriptor(projectRoot, mapping.objectType, objDir, mdoRel),
			};

			if (mapping.subgroupId) {
				subgroupItems.get(mapping.subgroupId)?.push(item);
			} else {
				groupItems.get(mapping.groupId)?.push(item);
			}
		}
	}

	const includeEmpty = options?.includeEmptyGroups !== false;
	const groups: MetadataGroupDto[] = [];
	for (const def of TOP_GROUP_DEFS) {
		const items = groupItems.get(def.id) ?? [];
		let subgroups: MetadataSubgroupDto[] | undefined;
		if (def.subgroupIds) {
			const subDefs = def.id === 'common' ? COMMON_SUBGROUP_DEFS : DOCUMENT_SUBGROUP_DEFS;
			const builtSubs: MetadataSubgroupDto[] = [];
			for (const sDef of subDefs) {
				const sItems = subgroupItems.get(sDef.id) ?? [];
				if (includeEmpty || sItems.length > 0) {
					builtSubs.push({
						id: sDef.id,
						label: sDef.label,
						iconHint: sDef.iconHint,
						items: sItems,
					});
				}
			}
			subgroups = builtSubs;
		}
		const hasAnySubItems = subgroups?.some((sg) => sg.items.length > 0) ?? false;
		if (includeEmpty || items.length > 0 || hasAnySubItems) {
			groups.push({
				id: def.id,
				label: def.label,
				iconHint: def.iconHint,
				items,
				...(subgroups ? { subgroups } : {}),
			});
		}
	}

	return {
		compatMode: rawCompat,
		schemaVersion,
		source: {
			kind: discovered.kind === 'extension' ? 'extension' : 'main',
			id: discovered.id,
			label: discovered.kind === 'extension'
				? `${cfgName}${cfgSyn && cfgSyn !== cfgName ? ` (${cfgSyn})` : ''}`
				: (cfgSyn || cfgName),
			configurationXmlRelativePath: normalizePosixRel(projectRoot, discovered.configMdoPath),
			metadataRootRelativePath: normalizePosixRel(projectRoot, discovered.srcDir),
			...(schemaVersion ? { schemaVersion } : {}),
			...(version ? { version } : {}),
			schemaSupported: true,
			...(rootSupport ? { support: rootSupport } : {}),
			...(rules && !rules.isEmpty() ? { supportEditingEnabled: rules.editingEnabled, supportGeneration: rules.generationId } : {}),
			groups,
		},
	};
}

function scanExternalArtifacts(projectRoot: string, extraFolders?: string[]): MetadataSourceDto | undefined {
	const candidateBases = [
		projectRoot,
		path.join(projectRoot, 'ExternalDataProcessors'),
		path.join(projectRoot, 'ExternalReports'),
		...(extraFolders ?? []).map((f) => (path.isAbsolute(f) ? f : path.join(projectRoot, f))),
	];

	const procItems: MetadataItemDto[] = [];
	const repItems: MetadataItemDto[] = [];
	const seenMdo = new Set<string>();

	const visitExternalDir = (dir: string, depth: number): void => {
		if (depth > 2 || !fs.existsSync(dir)) {
			return;
		}
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith('.')) {
				continue;
			}
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				const innerMdo = path.join(full, `${entry.name}.mdo`);
				if (fs.existsSync(innerMdo)) {
					const norm = path.resolve(innerMdo).toLowerCase();
					if (seenMdo.has(norm)) {
						continue;
					}
					const content = fs.readFileSync(innerMdo, 'utf8');
					const isProc = content.includes('<mdclass:ExternalDataProcessor');
					const isRep = content.includes('<mdclass:ExternalReport');
					if (isProc || isRep) {
						seenMdo.add(norm);
						const header = readFastMdoHeader(innerMdo);
						const rel = normalizePosixRel(projectRoot, innerMdo);
						const item: MetadataItemDto = {
							objectType: isRep ? 'ExternalReport' : 'ExternalDataProcessor',
							name: header.name,
							relativePath: rel,
							...(header.synonym ? { synonym: header.synonym } : {}),
							open: resolveOpenDescriptor(projectRoot, isRep ? 'ExternalReport' : 'ExternalDataProcessor', full, rel),
						};
						if (isRep) {
							repItems.push(item);
						} else {
							procItems.push(item);
						}
					}
				} else if (entry.name === 'ExternalDataProcessors' || entry.name === 'ExternalReports' || depth === 0) {
					visitExternalDir(full, depth + 1);
				}
			}
		}
	};

	for (const base of candidateBases) {
		visitExternalDir(base, 0);
	}

	if (procItems.length === 0 && repItems.length === 0) {
		return undefined;
	}

	const groups: MetadataGroupDto[] = [];
	if (repItems.length > 0) {
		groups.push({ id: 'reports', label: 'Внешние отчеты', iconHint: 'report', items: repItems });
	}
	if (procItems.length > 0) {
		groups.push({ id: 'dataProcessors', label: 'Внешние обработки', iconHint: 'dataProcessor', items: procItems });
	}

	return {
		kind: 'external',
		id: 'external',
		label: 'Внешние обработки и отчеты',
		configurationXmlRelativePath: '',
		metadataRootRelativePath: '.',
		schemaSupported: true,
		groups,
	};
}

export function buildEdtProjectMetadataTree(
	projectRoot: string,
	options?: EdtMetadataTreeOptions,
): ProjectMetadataTreeDto {
	const resolvedRoot = path.resolve(projectRoot);
	const discovered = discoverEdtSources(resolvedRoot);
	const sources: MetadataSourceDto[] = [];
	let mainSchemaVersion = '8.3.24';
	let mainSchemaVersionFlag = 'Version8_3_24';

	for (const src of discovered) {
		const built = buildSourceFromConfig(resolvedRoot, src, options);
		sources.push(built.source);
		if (src.kind === 'main' && built.compatMode) {
			mainSchemaVersion = built.schemaVersion || mainSchemaVersion;
			mainSchemaVersionFlag = built.compatMode;
		}
	}

	const externalSrc = scanExternalArtifacts(resolvedRoot, options?.externalFolders);
	if (externalSrc) {
		sources.push(externalSrc);
	}

	return {
		projectRoot: resolvedRoot,
		mainSchemaVersion,
		mainSchemaVersionFlag,
		sources,
	};
}
