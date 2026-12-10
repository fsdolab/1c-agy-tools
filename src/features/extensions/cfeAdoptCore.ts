/**
 * Чистая логика нативного заимствования объектов метаданных 1C:EDT в CFE-расширение
 * и генерации методов-перехватчиков BSL (`&Перед`, `&После`, `&Вместо`, `&ИзменениеИКонтроль`).
 *
 * Модуль не зависит от `vscode` и полностью тестируется в Node.
 * @module cfeAdoptCore
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Вид перехвата метода в CFE-расширении 1С. */
export type CfeInterceptKind = 'Before' | 'After' | 'Around' | 'ChangeAndValidate';

/** Описание найденного проекта CFE-расширения 1C:EDT. */
export interface EdtExtensionInfo {
	readonly name: string;
	readonly namePrefix: string;
	readonly purpose?: string;
	readonly srcRoot: string;
	readonly configurationMdoPath: string;
}

/** Разобранный параметр метода BSL. */
export interface BslMethodParam {
	readonly raw: string;
	readonly name: string;
	readonly byVal: boolean;
	readonly defaultValue?: string;
}

/** Аннотация расширения над методом BSL. */
export interface BslMethodAnnotation {
	readonly kind: string;
	readonly target?: string;
}

/** Разобранный метод модуля BSL. */
export interface BslParsedMethod {
	readonly kind: 'Procedure' | 'Function';
	readonly isAsync: boolean;
	readonly name: string;
	readonly params: readonly BslMethodParam[];
	readonly isExport: boolean;
	readonly directives: readonly string[];
	readonly annotations: readonly BslMethodAnnotation[];
	readonly startLine: number;
	readonly headerEndLine: number;
	readonly endLine: number;
	readonly bodyText: string;
}

/** Вид файла модуля в раскладке 1C:EDT. */
export type CfeModuleFileKind =
	| 'Module'
	| 'ObjectModule'
	| 'ManagerModule'
	| 'RecordSetModule'
	| 'ValueManagerModule'
	| 'CommandModule'
	| 'FormModule';

/** Расположение `.bsl` файла в иерархии `src/` проекта 1C:EDT. */
export interface CfeObjectLocation {
	readonly srcRoot: string;
	readonly collectionDir: string;
	readonly objectKind: string;
	readonly objectName: string;
	readonly objectMdoPath: string;
	readonly moduleKind?: CfeModuleFileKind;
	readonly formName?: string;
}

/** Параметры генерации перехватчика метода BSL. */
export interface BuildMethodInterceptOptions {
	readonly kind: CfeInterceptKind;
	readonly namePrefix: string;
	readonly existingExtensionBslText: string;
}

/** Результат генерации перехватчика метода BSL. */
export interface BuildMethodInterceptResult {
	readonly code: string;
	readonly generatedMethodName: string;
}

/** Параметры заимствования объекта метаданных в CFE-расширение 1C:EDT. */
export interface AdoptObjectToEdtExtensionOptions {
	readonly sourceObjectMdoPath: string;
	readonly objectKind: string;
	readonly objectName: string;
	readonly extension: EdtExtensionInfo;
	readonly modulesToExtend: readonly CfeModuleFileKind[];
	readonly formName?: string;
}

/** Результат заимствования объекта в CFE-расширение. */
export interface AdoptObjectToEdtExtensionResult {
	readonly objectMdoPath: string;
	readonly createdMdo: boolean;
	readonly createdModules: readonly string[];
	readonly updatedConfigurationMdo: boolean;
}

interface EdtObjectKindSpec {
	readonly collectionDir: string;
	readonly configTag: string;
	readonly extensionType: string;
	readonly modules: readonly CfeModuleFileKind[];
}

const OBJECT_KIND_SPECS: Readonly<Record<string, EdtObjectKindSpec>> = {
	CommonModule: {
		collectionDir: 'CommonModules',
		configTag: 'commonModules',
		extensionType: 'mdclassExtension:CommonModuleExtension',
		modules: ['Module'],
	},
	Document: {
		collectionDir: 'Documents',
		configTag: 'documents',
		extensionType: 'mdclassExtension:DocumentExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	Catalog: {
		collectionDir: 'Catalogs',
		configTag: 'catalogs',
		extensionType: 'mdclassExtension:CatalogExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	InformationRegister: {
		collectionDir: 'InformationRegisters',
		configTag: 'informationRegisters',
		extensionType: 'mdclassExtension:InformationRegisterExtension',
		modules: ['RecordSetModule', 'ManagerModule'],
	},
	AccumulationRegister: {
		collectionDir: 'AccumulationRegisters',
		configTag: 'accumulationRegisters',
		extensionType: 'mdclassExtension:AccumulationRegisterExtension',
		modules: ['RecordSetModule', 'ManagerModule'],
	},
	AccountingRegister: {
		collectionDir: 'AccountingRegisters',
		configTag: 'accountingRegisters',
		extensionType: 'mdclassExtension:AccountingRegisterExtension',
		modules: ['RecordSetModule', 'ManagerModule'],
	},
	CalculationRegister: {
		collectionDir: 'CalculationRegisters',
		configTag: 'calculationRegisters',
		extensionType: 'mdclassExtension:CalculationRegisterExtension',
		modules: ['RecordSetModule', 'ManagerModule'],
	},
	Report: {
		collectionDir: 'Reports',
		configTag: 'reports',
		extensionType: 'mdclassExtension:ReportExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	DataProcessor: {
		collectionDir: 'DataProcessors',
		configTag: 'dataProcessors',
		extensionType: 'mdclassExtension:DataProcessorExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	Constant: {
		collectionDir: 'Constants',
		configTag: 'constants',
		extensionType: 'mdclassExtension:ConstantExtension',
		modules: ['ValueManagerModule', 'ManagerModule'],
	},
	ExchangePlan: {
		collectionDir: 'ExchangePlans',
		configTag: 'exchangePlans',
		extensionType: 'mdclassExtension:ExchangePlanExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	BusinessProcess: {
		collectionDir: 'BusinessProcesses',
		configTag: 'businessProcesses',
		extensionType: 'mdclassExtension:BusinessProcessExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	Task: {
		collectionDir: 'Tasks',
		configTag: 'tasks',
		extensionType: 'mdclassExtension:TaskExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	ChartOfCharacteristicTypes: {
		collectionDir: 'ChartsOfCharacteristicTypes',
		configTag: 'chartsOfCharacteristicTypes',
		extensionType: 'mdclassExtension:ChartOfCharacteristicTypesExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	ChartOfAccounts: {
		collectionDir: 'ChartsOfAccounts',
		configTag: 'chartsOfAccounts',
		extensionType: 'mdclassExtension:ChartOfAccountsExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	ChartOfCalculationTypes: {
		collectionDir: 'ChartsOfCalculationTypes',
		configTag: 'chartsOfCalculationTypes',
		extensionType: 'mdclassExtension:ChartOfCalculationTypesExtension',
		modules: ['ObjectModule', 'ManagerModule'],
	},
	DocumentJournal: {
		collectionDir: 'DocumentJournals',
		configTag: 'documentJournals',
		extensionType: 'mdclassExtension:DocumentJournalExtension',
		modules: ['ManagerModule'],
	},
	Enum: {
		collectionDir: 'Enums',
		configTag: 'enums',
		extensionType: 'mdclassExtension:EnumExtension',
		modules: ['ManagerModule'],
	},
	FilterCriterion: {
		collectionDir: 'FilterCriteria',
		configTag: 'filterCriteria',
		extensionType: 'mdclassExtension:FilterCriterionExtension',
		modules: ['ManagerModule'],
	},
	SettingsStorage: {
		collectionDir: 'SettingsStorages',
		configTag: 'settingsStorages',
		extensionType: 'mdclassExtension:SettingsStorageExtension',
		modules: ['ManagerModule'],
	},
	HTTPService: {
		collectionDir: 'HTTPServices',
		configTag: 'httpServices',
		extensionType: 'mdclassExtension:HTTPServiceExtension',
		modules: ['Module'],
	},
	WebService: {
		collectionDir: 'WebServices',
		configTag: 'webServices',
		extensionType: 'mdclassExtension:WebServiceExtension',
		modules: ['Module'],
	},
	Bot: {
		collectionDir: 'Bots',
		configTag: 'bots',
		extensionType: 'mdclassExtension:BotExtension',
		modules: ['Module'],
	},
	CommonForm: {
		collectionDir: 'CommonForms',
		configTag: 'commonForms',
		extensionType: 'mdclassExtension:CommonFormExtension',
		modules: ['FormModule'],
	},
	CommonCommand: {
		collectionDir: 'CommonCommands',
		configTag: 'commonCommands',
		extensionType: 'mdclassExtension:BasicCommandExtension',
		modules: ['CommandModule'],
	},
	DefinedType: {
		collectionDir: 'DefinedTypes',
		configTag: 'definedTypes',
		extensionType: 'mdclassExtension:DefinedTypeExtension',
		modules: [],
	},
	IntegrationService: {
		collectionDir: 'IntegrationServices',
		configTag: 'integrationServices',
		extensionType: 'mdclassExtension:IntegrationServiceExtension',
		modules: ['Module'],
	},
	Role: {
		collectionDir: 'Roles',
		configTag: 'roles',
		extensionType: 'mdclassExtension:RoleExtension',
		modules: [],
	},
	CommonAttribute: {
		collectionDir: 'CommonAttributes',
		configTag: 'commonAttributes',
		extensionType: 'mdclassExtension:CommonAttributeExtension',
		modules: [],
	},
	EventSubscription: {
		collectionDir: 'EventSubscriptions',
		configTag: 'eventSubscriptions',
		extensionType: 'mdclassExtension:EventSubscriptionExtension',
		modules: [],
	},
	ScheduledJob: {
		collectionDir: 'ScheduledJobs',
		configTag: 'scheduledJobs',
		extensionType: 'mdclassExtension:MdObjectExtension',
		modules: [],
	},
	SessionParameter: {
		collectionDir: 'SessionParameters',
		configTag: 'sessionParameters',
		extensionType: 'mdclassExtension:SessionParameterExtension',
		modules: [],
	},
	FunctionalOption: {
		collectionDir: 'FunctionalOptions',
		configTag: 'functionalOptions',
		extensionType: 'mdclassExtension:FunctionalOptionExtension',
		modules: [],
	},
	StyleItem: {
		collectionDir: 'StyleItems',
		configTag: 'styleItems',
		extensionType: 'mdclassExtension:StyleItemExtension',
		modules: [],
	},
};

const COLLECTION_DIR_TO_KIND: Readonly<Record<string, string>> = (() => {
	const map: Record<string, string> = {
		Configuration: 'Configuration',
	};
	for (const [kind, spec] of Object.entries(OBJECT_KIND_SPECS)) {
		map[spec.collectionDir] = kind;
	}
	return map;
})();

const MODULE_FILE_TO_KIND: Readonly<Record<string, CfeModuleFileKind>> = {
	'module.bsl': 'Module',
	'objectmodule.bsl': 'ObjectModule',
	'managermodule.bsl': 'ManagerModule',
	'recordsetmodule.bsl': 'RecordSetModule',
	'valuemanagermodule.bsl': 'ValueManagerModule',
	'commandmodule.bsl': 'CommandModule',
};

const MODULE_KIND_TO_FILE: Readonly<Record<CfeModuleFileKind, string>> = {
	Module: 'Module.bsl',
	ObjectModule: 'ObjectModule.bsl',
	ManagerModule: 'ManagerModule.bsl',
	RecordSetModule: 'RecordSetModule.bsl',
	ValueManagerModule: 'ValueManagerModule.bsl',
	CommandModule: 'CommandModule.bsl',
	FormModule: 'Module.bsl',
};

const MODULE_KIND_TO_EXTENSION_TAG: Readonly<Record<CfeModuleFileKind, string>> = {
	Module: 'module',
	ObjectModule: 'objectModule',
	ManagerModule: 'managerModule',
	RecordSetModule: 'recordSetModule',
	ValueManagerModule: 'valueManagerModule',
	CommandModule: 'commandModule',
	FormModule: 'form',
};

const SKIP_DISCOVERY_DIRS = new Set([
	'.git',
	'node_modules',
	'build',
	'out',
	'.metadata',
	'backups',
	'dist',
	'oscript_modules',
	'target',
]);

const MAX_DISCOVERY_DEPTH = 4;

const INTERCEPT_ANNOTATION_RU: Readonly<Record<CfeInterceptKind, string>> = {
	Before: 'Перед',
	After: 'После',
	Around: 'Вместо',
	ChangeAndValidate: 'ИзменениеИКонтроль',
};

const COMMON_MODULE_CONTEXT_FLAGS = [
	'global',
	'clientManagedApplication',
	'server',
	'externalConnection',
	'serverCall',
	'clientOrdinaryApplication',
] as const;

const DIRECTIVE_RE = /^&(НаКлиентеНаСервереБезКонтекста|НаКлиентеНаСервере|НаСервереБезКонтекста|НаКлиенте|НаСервере|AtClientAtServerNoContext|AtClientAtServer|AtServerNoContext|AtClient|AtServer)(?=\s*(?:\/\/.*)?$)/i;
const ANNOTATION_RE = /^&(Перед|После|Вместо|ИзменениеИКонтроль|Before|After|Around|Instead|ChangeAndValidate)\s*(?:\(\s*"([^"]*)"\s*\))?\s*(?:\/\/.*)?$/i;
const METHOD_START_RE = /^\s*(?:(Асинх|Async)\s+)?(Процедура|Функция|Procedure|Function)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/i;
const METHOD_END_RE = /^\s*(?:КонецПроцедуры|КонецФункции|EndProcedure|EndFunction)(?![A-Za-zА-Яа-яЁё0-9_])/i;
const EXPORT_WORD_RE = /(?<![A-Za-zА-Яа-яЁё0-9_])(?:Экспорт|Export)(?![A-Za-zА-Яа-яЁё0-9_])/i;

function readFirstXmlTag(xml: string, tagName: string): string | undefined {
	const re = new RegExp(`<${tagName}\\b[^>]*>([^<]*)</${tagName}>`, 'i');
	const m = re.exec(xml);
	return m ? m[1].trim() : undefined;
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeInterceptAnnotationKind(rawKind: string): CfeInterceptKind | undefined {
	switch (rawKind.toLowerCase()) {
		case 'перед':
		case 'before':
			return 'Before';
		case 'после':
		case 'after':
			return 'After';
		case 'вместо':
		case 'around':
		case 'instead':
			return 'Around';
		case 'изменениеиконтроль':
		case 'changeandvalidate':
			return 'ChangeAndValidate';
		default:
			return undefined;
	}
}

/**
 * Разбирает `Configuration.mdo` проекта 1C:EDT и возвращает описание CFE-расширения
 * либо `undefined`, если это основная конфигурация или некорректный файл.
 */
export function parseExtensionConfigurationMdo(
	mdoText: string,
	configurationMdoPath: string
): EdtExtensionInfo | undefined {
	if (!mdoText.trim()) {
		return undefined;
	}
	const isExtension =
		/<configurationExtensionPurpose\b[^>]*>[^<]+<\/configurationExtensionPurpose>/i.test(mdoText) ||
		/<objectBelonging\b[^>]*>\s*Adopted\s*<\/objectBelonging>/i.test(mdoText);
	if (!isExtension) {
		return undefined;
	}

	const absMdo = path.resolve(configurationMdoPath);
	const srcRoot = path.dirname(path.dirname(absMdo));
	const rawName = readFirstXmlTag(mdoText, 'name');
	const name = rawName && rawName.length > 0 ? rawName : path.basename(path.dirname(srcRoot));
	const namePrefix = readFirstXmlTag(mdoText, 'namePrefix') ?? '';
	const purposeRaw = readFirstXmlTag(mdoText, 'configurationExtensionPurpose');
	const purpose = purposeRaw && purposeRaw.length > 0 ? purposeRaw : undefined;

	return {
		name,
		namePrefix,
		purpose,
		srcRoot,
		configurationMdoPath: absMdo,
	};
}

/**
 * Рекурсивно (до глубины 4) находит все проекты CFE-расширений 1C:EDT в указанных корневых каталогах.
 */
export async function discoverEdtExtensionsInRoots(searchRoots: readonly string[]): Promise<EdtExtensionInfo[]> {
	const results: EdtExtensionInfo[] = [];
	const seenMdoPaths = new Set<string>();

	const tryRegisterMdo = async (candidateMdoPath: string): Promise<boolean> => {
		const resolved = path.resolve(candidateMdoPath);
		const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
		if (seenMdoPaths.has(key)) {
			return true;
		}
		let text: string;
		try {
			text = await fs.readFile(resolved, 'utf8');
		} catch {
			return false;
		}
		seenMdoPaths.add(key);
		const info = parseExtensionConfigurationMdo(text, resolved);
		if (info) {
			results.push(info);
		}
		return true;
	};

	const walk = async (dir: string, depth: number): Promise<void> => {
		const hasSrcProject = await tryRegisterMdo(path.join(dir, 'src', 'Configuration', 'Configuration.mdo'));
		if (depth === 0 && !hasSrcProject) {
			await tryRegisterMdo(path.join(dir, 'Configuration', 'Configuration.mdo'));
		}
		if (depth >= MAX_DISCOVERY_DEPTH) {
			return;
		}

		let entries: Array<import('node:fs').Dirent>;
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}

		for (const entry of entries) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (entry.name.startsWith('.') || SKIP_DISCOVERY_DIRS.has(entry.name)) {
				continue;
			}
			if (hasSrcProject && entry.name.toLowerCase() === 'src') {
				continue;
			}
			await walk(path.join(dir, entry.name), depth + 1);
		}
	};

	for (const root of searchRoots) {
		if (!root) {
			continue;
		}
		await walk(path.resolve(root), 0);
	}

	return results.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/**
 * По пути к `.bsl`-файлу определяет расположение объекта в `src/` проекта 1C:EDT.
 */
export function resolveBslLocationInEdt(bslFilePath: string): CfeObjectLocation | undefined {
	if (!bslFilePath || path.extname(bslFilePath).toLowerCase() !== '.bsl') {
		return undefined;
	}
	const resolved = path.resolve(bslFilePath);
	const parsed = path.parse(resolved);
	const relativeFromRoot = resolved.slice(parsed.root.length);
	const parts = relativeFromRoot.split(/[\\/]+/).filter(Boolean);

	let srcIdx = -1;
	for (let i = parts.length - 2; i >= 0; i -= 1) {
		if (parts[i].toLowerCase() === 'src' && COLLECTION_DIR_TO_KIND[parts[i + 1]]) {
			srcIdx = i;
			break;
		}
	}
	if (srcIdx === -1) {
		return undefined;
	}

	const srcRoot = path.join(parsed.root, ...parts.slice(0, srcIdx + 1));
	const collectionDir = parts[srcIdx + 1];
	const objectKind = COLLECTION_DIR_TO_KIND[collectionDir];
	const rest = parts.slice(srcIdx + 2);

	if (collectionDir === 'Configuration') {
		if (rest.length !== 1) {
			return undefined;
		}
		return {
			srcRoot,
			collectionDir,
			objectKind,
			objectName: 'Configuration',
			objectMdoPath: path.join(srcRoot, 'Configuration', 'Configuration.mdo'),
			moduleKind: 'Module',
		};
	}

	if (rest.length < 2) {
		return undefined;
	}

	const objectName = rest[0];
	const objectMdoPath = path.join(srcRoot, collectionDir, objectName, `${objectName}.mdo`);

	if (collectionDir === 'CommonForms' && rest.length === 2 && rest[1].toLowerCase() === 'module.bsl') {
		return {
			srcRoot,
			collectionDir,
			objectKind,
			objectName,
			objectMdoPath,
			moduleKind: 'FormModule',
		};
	}

	if (rest.length === 4 && rest[1] === 'Forms' && rest[3].toLowerCase() === 'module.bsl') {
		return {
			srcRoot,
			collectionDir,
			objectKind,
			objectName,
			objectMdoPath,
			moduleKind: 'FormModule',
			formName: rest[2],
		};
	}

	if (rest.length === 4 && rest[1] === 'Commands' && rest[3].toLowerCase() === 'commandmodule.bsl') {
		return {
			srcRoot,
			collectionDir,
			objectKind,
			objectName,
			objectMdoPath,
			moduleKind: 'CommandModule',
		};
	}

	if (rest.length === 2) {
		const moduleKind = MODULE_FILE_TO_KIND[rest[1].toLowerCase()];
		if (moduleKind) {
			return {
				srcRoot,
				collectionDir,
				objectKind,
				objectName,
				objectMdoPath,
				moduleKind,
			};
		}
	}

	return {
		srcRoot,
		collectionDir,
		objectKind,
		objectName,
		objectMdoPath,
	};
}

/**
 * Продвигает состояние строкового литерала BSL на одну строку, возвращая часть строки вне комментариев/строк
 * и обновлённый флаг незакрытой многострочной строки.
 */
function scanBslLineCodeState(
	line: string,
	inStringAtStart: boolean
): { codePart: string; inStringAtEnd: boolean } {
	let inString = inStringAtStart;
	let i = 0;

	if (inString) {
		// В продолжении многострочной строки допустимы пробелы/табы до `|` или комментарий `//`
		const trimmed = line.trimStart();
		if (trimmed.startsWith('//')) {
			return { codePart: '', inStringAtEnd: true };
		}
		const pipeIdx = line.indexOf('|');
		if (pipeIdx !== -1 && /^\s*$/.test(line.slice(0, pipeIdx))) {
			i = pipeIdx + 1;
		} else {
			// Нестандартное продолжение без `|` — строка закрыта
			inString = false;
		}
	}

	let codePart = '';
	while (i < line.length) {
		const ch = line[i];
		const next = i + 1 < line.length ? line[i + 1] : '';
		if (!inString) {
			if (ch === '/' && next === '/') {
				break;
			}
			codePart += ch;
			if (ch === '"') {
				inString = true;
			}
		} else if (ch === '"') {
			if (next === '"') {
				i += 1;
			} else {
				inString = false;
				codePart += '"';
			}
		}
		i += 1;
	}

	return { codePart, inStringAtEnd: inString };
}

function parseSingleBslParam(rawParam: string): BslMethodParam | undefined {
	const raw = rawParam.trim();
	if (!raw) {
		return undefined;
	}
	const valMatch = /^(?:Знач|Val)\s+([\s\S]+)$/i.exec(raw);
	const byVal = Boolean(valMatch);
	const rest = (valMatch ? valMatch[1] : raw).trim();

	let inString = false;
	let eqIndex = -1;
	for (let i = 0; i < rest.length; i += 1) {
		const ch = rest[i];
		if (ch === '"') {
			if (inString && rest[i + 1] === '"') {
				i += 1;
			} else {
				inString = !inString;
			}
		} else if (!inString && ch === '=') {
			eqIndex = i;
			break;
		}
	}

	if (eqIndex !== -1) {
		const name = rest.slice(0, eqIndex).trim();
		const defaultValue = rest.slice(eqIndex + 1).trim();
		return { raw, name, byVal, defaultValue };
	}

	return { raw, name: rest, byVal };
}

function parseBslMethodHeaderParams(
	lines: readonly string[],
	startLine: number,
	openParenIndex: number
): { params: BslMethodParam[]; headerEndLine: number; isExport: boolean } {
	const params: BslMethodParam[] = [];
	let currentParam = '';
	let parenDepth = 1;
	let inString = false;
	let headerEndLine = startLine;
	let isExport = false;

	for (let lineIdx = startLine; lineIdx < lines.length; lineIdx += 1) {
		const line = lines[lineIdx];
		let col = lineIdx === startLine ? openParenIndex + 1 : 0;

		if (lineIdx > startLine) {
			if (inString) {
				const trimmed = line.trimStart();
				if (trimmed.startsWith('//')) {
					continue;
				}
				const pipeIdx = line.indexOf('|');
				if (pipeIdx !== -1 && /^\s*$/.test(line.slice(0, pipeIdx))) {
					currentParam += '\n|';
					col = pipeIdx + 1;
				} else {
					inString = false;
				}
			} else if (currentParam.length > 0 && !currentParam.endsWith(' ')) {
				currentParam += ' ';
			}
		}

		let closed = false;
		while (col < line.length) {
			const ch = line[col];
			const next = col + 1 < line.length ? line[col + 1] : '';

			if (!inString && ch === '/' && next === '/') {
				break;
			}

			if (ch === '"') {
				if (inString && next === '"') {
					currentParam += '""';
					col += 2;
					continue;
				}
				inString = !inString;
				currentParam += '"';
				col += 1;
				continue;
			}

			if (!inString) {
				if (ch === '(') {
					parenDepth += 1;
				} else if (ch === ')') {
					parenDepth -= 1;
					if (parenDepth === 0) {
						const parsed = parseSingleBslParam(currentParam);
						if (parsed) {
							params.push(parsed);
						}
						headerEndLine = lineIdx;
						const tailRaw = line.slice(col + 1);
						const tailCode = scanBslLineCodeState(tailRaw, false).codePart;
						isExport = EXPORT_WORD_RE.test(tailCode);
						closed = true;
						break;
					}
				} else if (ch === ',' && parenDepth === 1) {
					const parsed = parseSingleBslParam(currentParam);
					if (parsed) {
						params.push(parsed);
					}
					currentParam = '';
					col += 1;
					continue;
				}

				if (/\s/.test(ch)) {
					if (currentParam.length > 0 && !currentParam.endsWith(' ')) {
						currentParam += ' ';
					}
					col += 1;
					continue;
				}
			}

			currentParam += ch;
			col += 1;
		}

		if (closed) {
			break;
		}
	}

	return { params, headerEndLine, isExport };
}

/**
 * Построчный парсер методов модуля BSL (`Процедура` / `Функция`, `Асинх`, директивы, аннотации расширений).
 */
export function parseBslMethods(bslText: string): BslParsedMethod[] {
	const lines = bslText.split(/\r?\n/);
	const methods: BslParsedMethod[] = [];

	let pendingDirectives: string[] = [];
	let pendingAnnotations: BslMethodAnnotation[] = [];
	let inModuleString = false;

	for (let i = 0; i < lines.length; i += 1) {
		const rawLine = lines[i];
		const state = scanBslLineCodeState(rawLine, inModuleString);
		inModuleString = state.inStringAtEnd;

		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith('//')) {
			continue;
		}

		if (state.inStringAtEnd) {
			pendingDirectives = [];
			pendingAnnotations = [];
			continue;
		}

		const annMatch = ANNOTATION_RE.exec(trimmed);
		if (annMatch) {
			const normalizedKind = normalizeInterceptAnnotationKind(annMatch[1]) ?? annMatch[1];
			pendingAnnotations.push({
				kind: normalizedKind,
				target: annMatch[2],
			});
			continue;
		}

		const dirMatch = DIRECTIVE_RE.exec(trimmed);
		if (dirMatch) {
			pendingDirectives.push(`&${dirMatch[1]}`);
			continue;
		}

		const methodMatch = METHOD_START_RE.exec(state.codePart);
		if (!methodMatch) {
			pendingDirectives = [];
			pendingAnnotations = [];
			continue;
		}

		const isAsync = Boolean(methodMatch[1]);
		const kindRaw = methodMatch[2].toLowerCase();
		const kind: 'Procedure' | 'Function' =
			kindRaw === 'процедура' || kindRaw === 'procedure' ? 'Procedure' : 'Function';
		const name = methodMatch[3];
		const openParenIndex = rawLine.indexOf('(', rawLine.indexOf(name) + name.length);
		if (openParenIndex === -1) {
			pendingDirectives = [];
			pendingAnnotations = [];
			continue;
		}

		const header = parseBslMethodHeaderParams(lines, i, openParenIndex);

		let endLine = lines.length - 1;
		let inBodyString = false;
		let foundEnd = false;
		for (let j = header.headerEndLine + 1; j < lines.length; j += 1) {
			const bodyState = scanBslLineCodeState(lines[j], inBodyString);
			const wasInString = inBodyString;
			inBodyString = bodyState.inStringAtEnd;
			if (!wasInString && !bodyState.inStringAtEnd && METHOD_END_RE.test(bodyState.codePart)) {
				endLine = j;
				foundEnd = true;
				break;
			}
		}

		const bodyLines = foundEnd
			? lines.slice(header.headerEndLine + 1, endLine)
			: lines.slice(header.headerEndLine + 1);

		methods.push({
			kind,
			isAsync,
			name,
			params: header.params,
			isExport: header.isExport,
			directives: pendingDirectives,
			annotations: pendingAnnotations,
			startLine: i,
			headerEndLine: header.headerEndLine,
			endLine,
			bodyText: bodyLines.join('\n'),
		});

		pendingDirectives = [];
		pendingAnnotations = [];
		i = endLine;
		inModuleString = false;
	}

	return methods;
}

/**
 * Находит метод BSL, в диапазоне строк которого находится курсор (`line0` — индекс с 0).
 */
export function findMethodAtLine(
	methods: readonly BslParsedMethod[],
	line0: number
): BslParsedMethod | undefined {
	for (const method of methods) {
		if (line0 >= method.startLine && line0 <= method.endLine) {
			return method;
		}
	}
	return undefined;
}

/**
 * Возвращает разрешённые виды перехвата для процедуры или функции BSL.
 */
export function allowedInterceptKindsForMethod(method: BslParsedMethod): readonly CfeInterceptKind[] {
	return method.kind === 'Procedure'
		? ['Before', 'After', 'Around', 'ChangeAndValidate']
		: ['Around', 'ChangeAndValidate'];
}

/**
 * Ищет в BSL-модуле расширения уже существующий перехватчик указанного вида для целевого метода (без учёта регистра).
 */
export function findExistingIntercept(
	extensionBslText: string,
	targetMethodName: string,
	kind: CfeInterceptKind
): BslParsedMethod | undefined {
	const methods = parseBslMethods(extensionBslText);
	const expectedTarget = targetMethodName.toLowerCase();
	for (const method of methods) {
		for (const ann of method.annotations) {
			const annKind = normalizeInterceptAnnotationKind(ann.kind) ?? ann.kind;
			if (annKind === kind && (ann.target ?? '').toLowerCase() === expectedTarget) {
				return method;
			}
		}
	}
	return undefined;
}

/**
 * Генерирует готовый фрагмент кода перехватчика BSL для вставки в модуль CFE-расширения.
 */
export function buildMethodInterceptSnippet(
	method: BslParsedMethod,
	options: BuildMethodInterceptOptions
): BuildMethodInterceptResult {
	const existingNames = new Set(
		parseBslMethods(options.existingExtensionBslText).map((m) => m.name.toLowerCase())
	);

	const baseName = `${options.namePrefix}${method.name}`;
	let generatedMethodName = baseName;
	if (existingNames.has(generatedMethodName.toLowerCase())) {
		const suffixedBase = `${baseName}_${INTERCEPT_ANNOTATION_RU[options.kind]}`;
		generatedMethodName = suffixedBase;
		let counter = 2;
		while (existingNames.has(generatedMethodName.toLowerCase())) {
			generatedMethodName = `${suffixedBase}_${counter}`;
			counter += 1;
		}
	}

	const lines: string[] = [];
	for (const directive of method.directives) {
		lines.push(directive);
	}
	lines.push(`&${INTERCEPT_ANNOTATION_RU[options.kind]}("${method.name}")`);

	const asyncPrefix = method.isAsync ? 'Асинх ' : '';
	const kindKw = method.kind === 'Procedure' ? 'Процедура' : 'Функция';
	const endKw = method.kind === 'Procedure' ? 'КонецПроцедуры' : 'КонецФункции';
	const paramsList = method.params.map((p) => p.raw).join(', ');
	lines.push(`${asyncPrefix}${kindKw} ${generatedMethodName}(${paramsList})`);

	if (options.kind === 'Before' || options.kind === 'After') {
		lines.push('\t// TODO: добавьте код перехватчика');
	} else if (options.kind === 'Around') {
		const argNames = method.params.map((p) => p.name).join(', ');
		const awaitPrefix = method.isAsync ? 'Ждать ' : '';
		if (method.kind === 'Procedure') {
			lines.push(`\t${awaitPrefix}ПродолжитьВызов(${argNames});`);
		} else {
			lines.push(`\tРезультат = ${awaitPrefix}ПродолжитьВызов(${argNames});`);
			lines.push('\tВозврат Результат;');
		}
	} else {
		lines.push('\t// #Вставка / #КонецВставки — добавьте доработки, не меняя остальной код');
		lines.push('\t#Вставка');
		lines.push('');
		lines.push('\t#КонецВставки');
		if (method.bodyText.trim().length > 0) {
			lines.push(method.bodyText);
		}
	}

	lines.push(endKw);

	return {
		code: lines.join('\n'),
		generatedMethodName,
	};
}

/**
 * Возвращает список доступных модулей `.bsl` для указанного вида объекта метаданных.
 */
export function getAvailableModulesForObjectKind(objectKind: string): readonly CfeModuleFileKind[] {
	return OBJECT_KIND_SPECS[objectKind]?.modules ?? [];
}

function regenerateProducedTypesXml(sourceXml: string): string | undefined {
	// Берём только корневой блок <producedTypes> (до дочерних <tabularSections> и т.п.)
	const beforeChild = sourceXml.split(/<(?:tabularSections|attributes|forms|templates|commands)\b/i)[0] ?? sourceXml;
	const match = /<producedTypes\b[^>]*>([\s\S]*?)<\/producedTypes>/i.exec(beforeChild);
	if (!match) {
		return undefined;
	}
	const inner = match[1]
		.replace(/\btypeId="[^"]*"/gi, () => `typeId="${crypto.randomUUID()}"`)
		.replace(/\bvalueTypeId="[^"]*"/gi, () => `valueTypeId="${crypto.randomUUID()}"`);
	return `  <producedTypes>${inner}</producedTypes>`;
}

function extractTopLevelXmlBlock(xml: string, tagName: string): string | undefined {
	const re = new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?</${tagName}>`, 'i');
	const m = re.exec(xml);
	return m ? m[0] : undefined;
}

function buildAdoptedMdoContent(
	objectKind: string,
	objectName: string,
	sourceXml: string,
	modulesToExtend: readonly CfeModuleFileKind[],
	formName?: string
): string {
	const spec = OBJECT_KIND_SPECS[objectKind];
	const extensionType = spec?.extensionType ?? 'mdclassExtension:MdObjectExtension';
	const uuid = crypto.randomUUID();

	const extensionTags: string[] = [];
	const seenExtTags = new Set<string>();
	const pushExtTag = (tag: string, state: 'Extended' | 'Checked'): void => {
		if (!seenExtTags.has(tag)) {
			seenExtTags.add(tag);
			extensionTags.push(`    <${tag}>${state}</${tag}>`);
		}
	};

	for (const modKind of modulesToExtend) {
		if (modKind === 'FormModule' && objectKind !== 'CommonForm') {
			continue;
		}
		pushExtTag(MODULE_KIND_TO_EXTENSION_TAG[modKind], 'Extended');
	}

	const extraBodyLines: string[] = [];

	if (objectKind === 'CommonModule') {
		for (const flag of COMMON_MODULE_CONTEXT_FLAGS) {
			pushExtTag(flag, 'Checked');
			const value = readFirstXmlTag(sourceXml, flag);
			if (value !== undefined && value.length > 0) {
				extraBodyLines.push(`  <${flag}>${escapeXml(value)}</${flag}>`);
			}
		}
	} else if (objectKind === 'InformationRegister') {
		pushExtTag('informationRegisterPeriodicity', 'Checked');
		pushExtTag('writeMode', 'Checked');
		const periodicity = readFirstXmlTag(sourceXml, 'informationRegisterPeriodicity');
		if (periodicity) {
			extraBodyLines.push(`  <informationRegisterPeriodicity>${escapeXml(periodicity)}</informationRegisterPeriodicity>`);
		}
		const writeMode = readFirstXmlTag(sourceXml, 'writeMode');
		if (writeMode) {
			extraBodyLines.push(`  <writeMode>${escapeXml(writeMode)}</writeMode>`);
		}
	} else if (objectKind === 'AccumulationRegister') {
		pushExtTag('registerType', 'Checked');
		const regType = readFirstXmlTag(sourceXml, 'registerType');
		if (regType) {
			extraBodyLines.push(`  <registerType>${escapeXml(regType)}</registerType>`);
		}
	} else if (objectKind === 'DefinedType') {
		pushExtTag('type', 'Checked');
		const typeBlock = extractTopLevelXmlBlock(sourceXml, 'type');
		if (typeBlock) {
			const indented = typeBlock
				.split(/\r?\n/)
				.map((line) => (line.startsWith('  ') ? line : `  ${line}`))
				.join('\n');
			extraBodyLines.push(indented);
		}
	}

	if (formName && objectKind !== 'CommonForm') {
		extraBodyLines.push(`  <forms uuid="${crypto.randomUUID()}">`);
		extraBodyLines.push(`    <name>${escapeXml(formName)}</name>`);
		extraBodyLines.push('    <objectBelonging>Adopted</objectBelonging>');
		extraBodyLines.push('    <extension xsi:type="mdclassExtension:BasicFormExtension">');
		extraBodyLines.push('      <form>Extended</form>');
		extraBodyLines.push('    </extension>');
		extraBodyLines.push('  </forms>');
	}

	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<mdclass:${objectKind} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" xmlns:mdclassExtension="http://g5.1c.ru/v8/dt/metadata/mdclass/extension" uuid="${uuid}">`,
	];

	const producedTypesXml = regenerateProducedTypesXml(sourceXml);
	if (producedTypesXml) {
		lines.push(producedTypesXml);
	}

	lines.push(`  <name>${escapeXml(objectName)}</name>`);
	lines.push('  <objectBelonging>Adopted</objectBelonging>');

	if (extensionTags.length > 0) {
		lines.push(`  <extension xsi:type="${extensionType}">`);
		lines.push(...extensionTags);
		lines.push('  </extension>');
	} else {
		lines.push(`  <extension xsi:type="${extensionType}"/>`);
	}

	lines.push(...extraBodyLines);
	lines.push(`</mdclass:${objectKind}>`);

	return `${lines.join('\n')}\n`;
}

function mergeExtensionModuleTagsIntoMdo(
	existingMdo: string,
	objectKind: string,
	modulesToExtend: readonly CfeModuleFileKind[],
	formName?: string
): { xml: string; changed: boolean } {
	let xml = existingMdo;
	let changed = false;

	const tagsToEnsure: string[] = [];
	for (const modKind of modulesToExtend) {
		if (modKind === 'FormModule' && objectKind !== 'CommonForm') {
			continue;
		}
		const tag = MODULE_KIND_TO_EXTENSION_TAG[modKind];
		if (!tagsToEnsure.includes(tag)) {
			tagsToEnsure.push(tag);
		}
	}

	const missingTags = tagsToEnsure.filter(
		(tag) => !new RegExp(`<${tag}\\b[^>]*>\\s*Extended\\s*</${tag}>`, 'i').test(xml)
	);

	if (missingTags.length > 0) {
		const selfClosingExtRe = /(<extension\b[^>]*?)\s*\/>/i;
		const fullExtRe = /(<extension\b[^>]*>)([\s\S]*?)(<\/extension>)/i;
		const inserted = missingTags.map((tag) => `    <${tag}>Extended</${tag}>`).join('\n');

		if (fullExtRe.test(xml)) {
			xml = xml.replace(fullExtRe, (_m, open: string, body: string, close: string) => {
				const trimmedBody = body.replace(/\s+$/, '');
				return trimmedBody.length > 0
					? `${open}${trimmedBody}\n${inserted}\n  ${close}`
					: `${open}\n${inserted}\n  ${close}`;
			});
			changed = true;
		} else if (selfClosingExtRe.test(xml)) {
			xml = xml.replace(
				selfClosingExtRe,
				(_m, open: string) => `${open}>\n${inserted}\n  </extension>`
			);
			changed = true;
		} else {
			const spec = OBJECT_KIND_SPECS[objectKind];
			const extType = spec?.extensionType ?? 'mdclassExtension:MdObjectExtension';
			const extBlock = `  <extension xsi:type="${extType}">\n${inserted}\n  </extension>`;
			const anchorRe = /(<objectBelonging\b[^>]*>[\s\S]*?<\/objectBelonging>)/i;
			if (anchorRe.test(xml)) {
				xml = xml.replace(anchorRe, `$1\n${extBlock}`);
			} else {
				xml = xml.replace(
					new RegExp(`</mdclass:${escapeRegExp(objectKind)}>`, 'i'),
					`${extBlock}\n</mdclass:${objectKind}>`
				);
			}
			changed = true;
		}
	}

	if (formName && objectKind !== 'CommonForm') {
		const formExistsRe = new RegExp(
			`<forms\\b[^>]*>[\\s\\S]*?<name>\\s*${escapeRegExp(formName)}\\s*</name>[\\s\\S]*?</forms>`,
			'i'
		);
		if (!formExistsRe.test(xml)) {
			const formBlock = [
				`  <forms uuid="${crypto.randomUUID()}">`,
				`    <name>${escapeXml(formName)}</name>`,
				'    <objectBelonging>Adopted</objectBelonging>',
				'    <extension xsi:type="mdclassExtension:BasicFormExtension">',
				'      <form>Extended</form>',
				'    </extension>',
				'  </forms>',
			].join('\n');
			xml = xml.replace(
				new RegExp(`</mdclass:${escapeRegExp(objectKind)}>`, 'i'),
				`${formBlock}\n</mdclass:${objectKind}>`
			);
			changed = true;
		}
	}

	return { xml, changed };
}

function registerObjectInConfigurationMdo(
	configXml: string,
	configTag: string,
	objectFqn: string
): { xml: string; updated: boolean } {
	const entryPattern = new RegExp(
		`<${escapeRegExp(configTag)}\\b[^>]*>\\s*${escapeRegExp(objectFqn)}\\s*</${escapeRegExp(configTag)}>`,
		'i'
	);
	if (entryPattern.test(configXml)) {
		return { xml: configXml, updated: false };
	}

	const newLine = `  <${configTag}>${escapeXml(objectFqn)}</${configTag}>`;
	const sameTagRe = new RegExp(`(<${escapeRegExp(configTag)}\\b[^>]*>[^<]*</${escapeRegExp(configTag)}>)`, 'gi');
	let lastMatch: RegExpExecArray | null = null;
	let match: RegExpExecArray | null;
	while ((match = sameTagRe.exec(configXml)) !== null) {
		lastMatch = match;
	}

	if (lastMatch) {
		const insertAt = lastMatch.index + lastMatch[0].length;
		const xml = `${configXml.slice(0, insertAt)}\n${newLine}${configXml.slice(insertAt)}`;
		return { xml, updated: true };
	}

	const closeRootRe = /<\/mdclass:Configuration>/i;
	if (closeRootRe.test(configXml)) {
		const xml = configXml.replace(closeRootRe, `${newLine}\n</mdclass:Configuration>`);
		return { xml, updated: true };
	}

	return { xml: configXml, updated: false };
}

async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

async function ensureAdoptedFormFiles(
	sourceFormPath: string,
	targetFormDir: string
): Promise<void> {
	const baseFormDir = path.join(targetFormDir, 'BaseForm');
	const targetBaseFormPath = path.join(baseFormDir, 'Form.form');
	const targetFormPath = path.join(targetFormDir, 'Form.form');

	if (!(await fileExists(targetBaseFormPath)) && (await fileExists(sourceFormPath))) {
		await fs.mkdir(baseFormDir, { recursive: true });
		await fs.copyFile(sourceFormPath, targetBaseFormPath);
	}

	if (!(await fileExists(targetFormPath))) {
		await fs.mkdir(targetFormDir, { recursive: true });
		const minimalFormXml = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">',
			'</form:Form>',
			'',
		].join('\n');
		await fs.writeFile(targetFormPath, minimalFormXml, 'utf8');
	}
}

/**
 * Идемпотентно заимствует объект метаданных из основной конфигурации в CFE-расширение 1C:EDT:
 * создаёт/дополняет `<Объект>.mdo`, создаёт файлы выбранных модулей `.bsl`,
 * при наличии `formName` (или `CommonForm`) заимствует `Form.form` в `BaseForm/Form.form`
 * и регистрирует объект в `Configuration.mdo` расширения.
 */
export async function adoptObjectToEdtExtension(
	options: AdoptObjectToEdtExtensionOptions
): Promise<AdoptObjectToEdtExtensionResult> {
	const { sourceObjectMdoPath, objectKind, objectName, extension, modulesToExtend, formName } = options;

	if (objectKind === 'Configuration') {
		return {
			objectMdoPath: extension.configurationMdoPath,
			createdMdo: false,
			createdModules: [],
			updatedConfigurationMdo: false,
		};
	}

	const spec = OBJECT_KIND_SPECS[objectKind];
	if (!spec) {
		throw new Error(`Неподдерживаемый вид объекта метаданных для CFE-заимствования: ${objectKind}`);
	}

	const targetObjectDir = path.join(extension.srcRoot, spec.collectionDir, objectName);
	const targetObjectMdoPath = path.join(targetObjectDir, `${objectName}.mdo`);
	await fs.mkdir(targetObjectDir, { recursive: true });

	let sourceXml = '';
	try {
		sourceXml = await fs.readFile(sourceObjectMdoPath, 'utf8');
	} catch {
		sourceXml = '';
	}

	let createdMdo = false;
	if (!(await fileExists(targetObjectMdoPath))) {
		const content = buildAdoptedMdoContent(
			objectKind,
			objectName,
			sourceXml,
			modulesToExtend,
			formName
		);
		await fs.writeFile(targetObjectMdoPath, content, 'utf8');
		createdMdo = true;
	} else {
		const existingMdo = await fs.readFile(targetObjectMdoPath, 'utf8');
		const merged = mergeExtensionModuleTagsIntoMdo(existingMdo, objectKind, modulesToExtend, formName);
		if (merged.changed) {
			await fs.writeFile(targetObjectMdoPath, merged.xml, 'utf8');
		}
	}

	if (objectKind === 'CommonForm') {
		const sourceFormPath = path.join(path.dirname(sourceObjectMdoPath), 'Form.form');
		await ensureAdoptedFormFiles(sourceFormPath, targetObjectDir);
	} else if (formName) {
		const sourceFormPath = path.join(path.dirname(sourceObjectMdoPath), 'Forms', formName, 'Form.form');
		const targetFormDir = path.join(targetObjectDir, 'Forms', formName);
		await ensureAdoptedFormFiles(sourceFormPath, targetFormDir);
	}

	const createdModules: string[] = [];
	for (const modKind of modulesToExtend) {
		let moduleFilePath: string;
		if (modKind === 'FormModule') {
			moduleFilePath =
				objectKind === 'CommonForm' || !formName
					? path.join(targetObjectDir, 'Module.bsl')
					: path.join(targetObjectDir, 'Forms', formName, 'Module.bsl');
		} else {
			moduleFilePath = path.join(targetObjectDir, MODULE_KIND_TO_FILE[modKind]);
		}

		await fs.mkdir(path.dirname(moduleFilePath), { recursive: true });
		if (!(await fileExists(moduleFilePath))) {
			await fs.writeFile(moduleFilePath, '', 'utf8');
			createdModules.push(moduleFilePath);
		}
	}

	const configXml = await fs.readFile(extension.configurationMdoPath, 'utf8');
	const configReg = registerObjectInConfigurationMdo(
		configXml,
		spec.configTag,
		`${objectKind}.${objectName}`
	);
	if (configReg.updated) {
		await fs.writeFile(extension.configurationMdoPath, configReg.xml, 'utf8');
	}

	return {
		objectMdoPath: targetObjectMdoPath,
		createdMdo,
		createdModules,
		updatedConfigurationMdo: configReg.updated,
	};
}
