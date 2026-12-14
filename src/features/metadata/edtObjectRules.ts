/**
 * Правила доступности, видимости и живой валидации объектов метаданных 1C:EDT 2026.2.
 *
 * Реализует правила совместимости версий платформы (8.3.x / 8.5.x),
 * мобильного режима, заимствования в расширениях (CFE: Adopted / Checked / Extended / Notify)
 * и проверки корректности свойств в реальном времени (Pure Node, без `vscode`).
 *
 * @module edtObjectRules
 */

import type {
	ConfigurationPropertiesDto,
	ExternalArtifactPropertiesDto,
	MdObjectPropertiesDto,
} from './edtMdoParser';
import type { EdtObjectSupportInfo } from './edtSupportRules';
import { resolveEdtObjectDescriptor } from './edtObjectRegistry';
import {
	edtLiteralToConst,
	propertyStateKey,
	propertyStatesOf,
	extendableOf,
	toPalettePropertyState,
	type EdtValidationIssue,
	type MetadataEditField,
	type MetadataEditGroup,
	type MetadataEditTabSpec,
	type MdPropertyState,
} from './edtObjectFieldTypes';

/** Контекст вычисления правил доступности и видимости полей в 1C:EDT. */
export interface EdtRulesContext {
	readonly v8Version?: string;
	readonly compatibilityMode?: string;
	readonly interfaceCompatibilityMode?: string;
	readonly isMobileApplicationOnly?: boolean;
	readonly isExtension?: boolean;
	readonly hasManyEditingObjects?: boolean;
	readonly objectSupport?: EdtObjectSupportInfo['state'] | string;
	readonly filterModifiedOnly?: boolean;
	readonly baseObjectDto?: MdObjectPropertiesDto | ConfigurationPropertiesDto | Record<string, unknown> | null;
	readonly baseProjectExists?: boolean;
}

/** Контекст валидации объекта метаданных. */
export interface EdtValidationContext extends EdtRulesContext {
	readonly existingObjectNames?: ReadonlySet<string>;
}

/** Базовый набор DTO, принимаемых движком правил и валидации. */
export type AnyEdtDto =
	| MdObjectPropertiesDto
	| ConfigurationPropertiesDto
	| ExternalArtifactPropertiesDto
	| Record<string, unknown>;

const V8_KEYWORDS_LOWER = new Set([
	'если', 'тогда', 'иначе', 'иначеесли', 'конецесли',
	'для', 'каждого', 'из', 'по', 'цикл', 'пока', 'конеццикла',
	'прервать', 'продолжить', 'возврат', 'попытка', 'исключение', 'конецпопытки',
	'вызватьисключение', 'перейти', 'процедура', 'конецпроцедуры',
	'функция', 'конецфункции', 'перем', 'знач', 'экспорт', 'новый',
	'не', 'и', 'или', 'истина', 'ложь', 'неопределено', 'null',
	'if', 'then', 'else', 'elsif', 'endif',
	'for', 'each', 'in', 'to', 'do', 'while', 'enddo',
	'break', 'continue', 'return', 'try', 'except', 'endtry',
	'raise', 'goto', 'procedure', 'endprocedure',
	'function', 'endfunction', 'var', 'val', 'export', 'new',
	'not', 'and', 'or', 'true', 'false', 'undefined',
	'async', 'await', 'асинх', 'ждать',
]);

const IDENTIFIER_1C_REGEX = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
const HANDLER_1C_REGEX = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*\.[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
const ISO_LANG_REGEX = /^[a-z]{2,3}(?:_[A-Z]{2})?$/;

type FieldEffect = {
	enabled?: boolean;
	visible?: boolean;
	readonly?: boolean;
	disabledReason?: string;
};

interface ParsedVersion {
	major: number;
	minor: number;
	patch: number;
	isLatest: boolean;
}

function parseVersion(raw: string | undefined): ParsedVersion {
	if (!raw) {
		return { major: 8, minor: 3, patch: 27, isLatest: false };
	}
	const trimmed = raw.trim();
	if (!trimmed || /^dont\s*use$/i.test(trimmed) || /^DONT_USE$/i.test(trimmed)) {
		return { major: 99, minor: 99, patch: 99, isLatest: true };
	}
	const match = /(\d+)[._](\d+)(?:[._](\d+))?/.exec(trimmed);
	if (!match) {
		return { major: 8, minor: 3, patch: 27, isLatest: false };
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: match[3] ? Number(match[3]) : 0,
		isLatest: false,
	};
}

function compareVersions(a: ParsedVersion, b: [number, number, number]): number {
	if (a.major !== b[0]) {
		return a.major - b[0];
	}
	if (a.minor !== b[1]) {
		return a.minor - b[1];
	}
	return a.patch - b[2];
}

function isVersionAtLeast(raw: string | undefined, target: [number, number, number]): boolean {
	return compareVersions(parseVersion(raw), target) >= 0;
}

function isVersionBelow(raw: string | undefined, target: [number, number, number]): boolean {
	return compareVersions(parseVersion(raw), target) < 0;
}

function isVersionAtMost(raw: string | undefined, target: [number, number, number]): boolean {
	return compareVersions(parseVersion(raw), target) <= 0;
}

function isTaxi85Mode(raw: string | undefined): boolean {
	const norm = String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
	return (
		norm.includes('85') ||
		norm.includes('VERSION85') ||
		norm.includes('TAXIENABLEVERSION85')
	);
}

function readPath(source: unknown, dotPath: string): unknown {
	let current: unknown = source;
	for (const part of dotPath.split('.')) {
		if (typeof current !== 'object' || current === null) {
			return undefined;
		}
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function getDtoValue(dto: AnyEdtDto, key: string, bridgePrefix?: string): unknown {
	const rec = dto as Record<string, unknown>;
	if (bridgePrefix) {
		const bridge = rec[bridgePrefix];
		if (bridge && typeof bridge === 'object' && key in (bridge as Record<string, unknown>)) {
			return (bridge as Record<string, unknown>)[key];
		}
	}
	if (key in rec) {
		return rec[key];
	}
	const scalars = rec.scalars;
	if (scalars && typeof scalars === 'object') {
		const scalarRec = scalars as Record<string, unknown>;
		if (key in scalarRec) {
			return scalarRec[key];
		}
		const pascal = key.charAt(0).toUpperCase() + key.slice(1);
		if (pascal in scalarRec) {
			return scalarRec[pascal];
		}
	}
	return undefined;
}

function getBool(dto: AnyEdtDto, key: string, bridgePrefix?: string, defaultVal = false): boolean {
	const val = getDtoValue(dto, key, bridgePrefix);
	if (typeof val === 'boolean') {
		return val;
	}
	if (typeof val === 'string') {
		const low = val.trim().toLowerCase();
		if (low === 'true') {
			return true;
		}
		if (low === 'false') {
			return false;
		}
	}
	return defaultVal;
}

function getNum(dto: AnyEdtDto, key: string, bridgePrefix?: string, defaultVal = 0): number {
	const val = getDtoValue(dto, key, bridgePrefix);
	if (typeof val === 'number' && Number.isFinite(val)) {
		return val;
	}
	if (typeof val === 'string' && val.trim() !== '') {
		const n = Number(val);
		if (Number.isFinite(n)) {
			return n;
		}
	}
	return defaultVal;
}

function normEnum(val: unknown): string {
	if (val === undefined || val === null) {
		return '';
	}
	const str = String(val).trim();
	if (!str) {
		return '';
	}
	if (/^[A-Z0-9_]+$/.test(str)) {
		return str;
	}
	return String(edtLiteralToConst(str)).toUpperCase();
}

function getTypeList(dto: AnyEdtDto, bridgePrefix?: string): {
	types: string[];
	stringLength?: number;
} {
	const rec = dto as Record<string, unknown>;
	const candidate =
		(bridgePrefix ? readPath(rec, `${bridgePrefix}.type`) : undefined) ??
		rec.type ??
		readPath(rec, 'valueType');
	if (!candidate || typeof candidate !== 'object') {
		return { types: [] };
	}
	const typeObj = candidate as Record<string, unknown>;
	const rawTypes = Array.isArray(typeObj.types)
		? typeObj.types.filter((t): t is string => typeof t === 'string' && t.length > 0)
		: [];
	let stringLength: number | undefined;
	if (typeObj.stringQualifiers && typeof typeObj.stringQualifiers === 'object') {
		const len = (typeObj.stringQualifiers as Record<string, unknown>).length;
		if (typeof len === 'number' && Number.isFinite(len)) {
			stringLength = len;
		} else if (typeof len === 'string' && len.trim() !== '') {
			const parsed = Number(len);
			if (Number.isFinite(parsed)) {
				stringLength = parsed;
			}
		}
	}
	return { types: rawTypes, stringLength };
}

function hasPrimitive(types: readonly string[], kind: 'String' | 'Number' | 'Date' | 'Boolean' | 'ValueStorage'): boolean {
	const map: Record<typeof kind, string[]> = {
		String: ['string', 'xs:string'],
		Number: ['number', 'xs:decimal'],
		Date: ['date', 'xs:date', 'xs:datetime'],
		Boolean: ['boolean', 'xs:boolean'],
		ValueStorage: ['valuestorage', 'v8:valuestorage'],
	};
	const targets = map[kind];
	return types.some((t) => targets.includes(t.trim().toLowerCase()));
}

function hasRefType(types: readonly string[], prefix?: string): boolean {
	return types.some((t) => {
		const low = t.trim().toLowerCase();
		if (prefix) {
			return low.startsWith(prefix.toLowerCase());
		}
		return low.includes('ref.') || low.endsWith('ref');
	});
}

function resolveObjectKind(dto: AnyEdtDto): string {
	const rec = dto as Record<string, unknown>;
	if (typeof rec.objectType === 'string' && rec.objectType) {
		return resolveEdtObjectDescriptor(rec.objectType)?.objectType ?? rec.objectType;
	}
	if (typeof rec.kind === 'string' && rec.kind) {
		return resolveEdtObjectDescriptor(rec.kind)?.objectType ?? rec.kind;
	}
	if ('configurationExtensionPurpose' in rec || 'defaultRunMode' in rec || 'compatibilityMode' in rec) {
		return 'Configuration';
	}
	return '';
}

function detectExtension(dto: AnyEdtDto, ctx: EdtRulesContext): boolean {
	if (ctx.isExtension !== undefined) {
		return ctx.isExtension;
	}
	const rec = dto as Record<string, unknown>;
	if (rec.objectBelonging === 'Adopted' || rec.objectBelonging === 'ADOPTED') {
		return true;
	}
	if (typeof rec.configurationExtensionPurpose === 'string' && rec.configurationExtensionPurpose.length > 0) {
		return true;
	}
	if (typeof rec.namePrefix === 'string' && rec.namePrefix.length > 0) {
		return true;
	}
	return false;
}

function mergeEffect(map: Map<string, FieldEffect>, prop: string, patch: FieldEffect): void {
	const prev = map.get(prop) ?? {};
	const next: FieldEffect = { ...prev };
	if (patch.visible === false) {
		next.visible = false;
	} else if (patch.visible === true && next.visible === undefined) {
		next.visible = true;
	}
	if (patch.enabled === false) {
		next.enabled = false;
		next.readonly = true;
		if (patch.disabledReason && !next.disabledReason) {
			next.disabledReason = patch.disabledReason;
		}
	} else if (patch.readonly === true) {
		next.readonly = true;
		if (patch.disabledReason && !next.disabledReason) {
			next.disabledReason = patch.disabledReason;
		}
	}
	map.set(prop, next);
}

function hideProps(map: Map<string, FieldEffect>, props: readonly string[], reason?: string): void {
	for (const p of props) {
		mergeEffect(map, p, { visible: false, ...(reason ? { disabledReason: reason } : {}) });
	}
}

function disableProps(map: Map<string, FieldEffect>, props: readonly string[], reason: string): void {
	for (const p of props) {
		mergeEffect(map, p, { enabled: false, readonly: true, disabledReason: reason });
	}
}

const AUXILIARY_FORM_PROPS = [
	'auxiliaryObjectForm',
	'auxiliaryListForm',
	'auxiliaryChoiceForm',
	'auxiliaryFolderForm',
	'auxiliaryFolderChoiceForm',
	'auxiliaryForm',
	'auxiliaryRecordForm',
] as const;

function applyAuxiliaryFormsRule(
	map: Map<string, FieldEffect>,
	v8: string,
	ifaceCompat: string | undefined,
): void {
	if (isVersionBelow(v8, [8, 5, 1]) || !isTaxi85Mode(ifaceCompat)) {
		hideProps(map, AUXILIARY_FORM_PROPS, 'Доступно только с платформы 8.5.1 в режиме совместимости интерфейса 8.5 Такси');
	}
}

function applyDataHistoryRule(
	map: Map<string, FieldEffect>,
	v8: string,
	dataHistoryVal: unknown,
): void {
	const dependentFields = [
		'updateDataHistoryImmediatelyAfterWrite',
		'executeAfterWriteDataHistoryVersionProcessing',
	] as const;
	if (isVersionBelow(v8, [8, 3, 15])) {
		hideProps(map, ['dataHistory', ...dependentFields], 'История данных поддерживается с версии 8.3.15');
		return;
	}
	if (normEnum(dataHistoryVal) === 'DONT_USE') {
		disableProps(map, dependentFields, 'История данных для объекта отключена');
	}
}

function applyMobileBasicDbRules(
	map: Map<string, FieldEffect>,
	isMobile: boolean,
	v8: string,
): void {
	if (!isMobile) {
		return;
	}
	disableProps(
		map,
		['createOnInput', 'choiceDataGetModeOnInputByString', 'includeHelpInContents', 'help'],
		'Свойство недоступно в мобильном приложении',
	);
	if (isVersionBelow(v8, [8, 3, 15])) {
		disableProps(
			map,
			['searchStringModeOnInputByString'],
			'Режим поиска строки ввода в мобильном приложении поддерживается с версии 8.3.15',
		);
	}
}

function applyTypedRules(
	map: Map<string, FieldEffect>,
	types: readonly string[],
): void {
	if (types.length === 0) {
		return;
	}
	const isString = hasPrimitive(types, 'String');
	const isNumber = hasPrimitive(types, 'Number');
	const isDate = hasPrimitive(types, 'Date');
	const isBoolean = hasPrimitive(types, 'Boolean');
	const isComposite = types.length > 1;
	const hasAnyRef = hasRefType(types);
	const hasCatalogOrCharRef =
		hasRefType(types, 'CatalogRef') ||
		hasRefType(types, 'ChartOfCharacteristicTypesRef');

	if (!isString) {
		hideProps(map, ['passwordMode', 'mask', 'multiLine', 'extendedEdit']);
	}
	if (!isNumber && !isDate && !isBoolean) {
		hideProps(map, ['format', 'editFormat']);
	}
	if (!isNumber) {
		hideProps(map, ['markNegatives', 'minValue', 'maxValue']);
	}
	if (isComposite || !hasCatalogOrCharRef) {
		hideProps(map, ['choiceFoldersAndItems']);
	}
	if (!hasAnyRef) {
		hideProps(map, ['choiceForm']);
		if (!isString) {
			hideProps(map, ['choiceParameters', 'choiceParameterLinks']);
		}
	}
}

function computeFieldEffects(dto: AnyEdtDto, ctx: EdtRulesContext): Map<string, FieldEffect> {
	const map = new Map<string, FieldEffect>();
	const kind = resolveObjectKind(dto);
	const v8 = ctx.v8Version ?? '8.3.27';
	const compat = ctx.compatibilityMode ?? (getDtoValue(dto, 'compatibilityMode') as string | undefined) ?? v8;
	const ifaceCompat = ctx.interfaceCompatibilityMode ?? (getDtoValue(dto, 'interfaceCompatibilityMode') as string | undefined);
	const isMobile = Boolean(ctx.isMobileApplicationOnly);
	const isExtension = detectExtension(dto, ctx);

	const effectiveIface = ifaceCompat ?? (isVersionAtLeast(v8, [8, 5, 1]) ? 'Version8_5Taxi' : 'Taxi');
	if (kind !== 'Configuration') {
		applyAuxiliaryFormsRule(map, v8, effectiveIface);
	}

	switch (kind) {
		case 'Catalog': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const codeLen = getNum(dto, 'codeLength', 'catalog', 9);
			const codeType = normEnum(getDtoValue(dto, 'codeType', 'catalog'));
			const hierarchical = getBool(dto, 'hierarchical', 'catalog', false);
			const limitLevelCount = getBool(dto, 'limitLevelCount', 'catalog', false);
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'catalog'));
			if (codeType === 'NUMBER') {
				disableProps(map, ['codeAllowedLength'], 'Допустимая длина кода задаётся только для строкового кода');
			}
			if (codeLen <= 0) {
				disableProps(
					map,
					['codeType', 'codeAllowedLength', 'checkUnique', 'autonumbering', 'codeSeries'],
					'Код отключён (длина кода = 0)',
				);
			}
			if (!hierarchical) {
				disableProps(
					map,
					['hierarchyType', 'limitLevelCount', 'levelCount', 'foldersOnTop', 'defaultFolderForm', 'defaultFolderChoiceForm', 'auxiliaryFolderForm', 'auxiliaryFolderChoiceForm'],
					'Иерархия не включена',
				);
			} else if (!limitLevelCount) {
				disableProps(map, ['levelCount'], 'Ограничение количества уровней не включено');
			}
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'catalog'));
			break;
		}
		case 'Document': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const numLen = getNum(dto, 'numberLength', 'document', 9);
			const numType = normEnum(getDtoValue(dto, 'numberType', 'document'));
			const posting = normEnum(getDtoValue(dto, 'posting', 'document'));
			if (numType === 'NUMBER') {
				disableProps(map, ['numberAllowedLength'], 'Допустимая длина номера задаётся только для строкового номера');
			}
			if (numLen <= 0) {
				disableProps(
					map,
					['numberType', 'numberAllowedLength', 'checkUnique', 'autonumbering', 'numberPeriodicity', 'numberSeries'],
					'Нумерация отключена (длина номера = 0)',
				);
			}
			if (posting === 'DENY') {
				disableProps(
					map,
					['realTimePosting', 'registerRecordsDeletion', 'registerRecordsWritingOnPost', 'postInPrivilegedMode', 'unpostInPrivilegedMode', 'sequenceFillingAuto'],
					'Проведение документа запрещено',
				);
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'document'));
			break;
		}
		case 'BusinessProcess': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const numLen = getNum(dto, 'numberLength', 'businessProcess', 9);
			const numType = normEnum(getDtoValue(dto, 'numberType', 'businessProcess'));
			if (numType === 'NUMBER') {
				disableProps(map, ['numberAllowedLength'], 'Допустимая длина номера задаётся только для строкового номера');
			}
			if (numLen <= 0) {
				disableProps(
					map,
					['numberType', 'numberAllowedLength', 'checkUnique', 'autonumbering', 'numberPeriodicity'],
					'Нумерация отключена (длина номера = 0)',
				);
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'businessProcess'));
			break;
		}
		case 'Task': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const numLen = getNum(dto, 'numberLength', 'task', 9);
			const numType = normEnum(getDtoValue(dto, 'numberType', 'task'));
			if (numType === 'NUMBER') {
				disableProps(map, ['numberAllowedLength'], 'Допустимая длина номера задаётся только для строкового номера');
			}
			if (numLen <= 0) {
				disableProps(
					map,
					['numberType', 'numberAllowedLength', 'checkUnique', 'autonumbering', 'numberPeriodicity'],
					'Нумерация отключена (длина номера = 0)',
				);
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'task'));
			break;
		}
		case 'CommonAttribute': {
			const { types, stringLength } = getTypeList(dto, 'commonAttribute');
			applyTypedRules(map, types);
			if (isVersionBelow(v8, [8, 3, 10])) {
				hideProps(map, ['configurationExtensionsSeparation'], 'Разделение расширений конфигурации доступно с версии 8.3.10');
			}
			const sep = normEnum(getDtoValue(dto, 'dataSeparation', 'commonAttribute'));
			if (sep === 'DONT_USE' || !sep) {
				hideProps(
					map,
					['autoUse', 'dataSeparationUse', 'dataSeparationValue', 'usersSeparation', 'authenticationSeparation', 'configurationExtensionsSeparation'],
					'Разделение данных отключено',
				);
			} else if (sep === 'SEPARATE') {
				disableProps(map, ['indexing', 'dataHistory'], 'Индексирование и история данных недоступны при разделении данных');
				if (isVersionAtMost(compat, [8, 3, 9])) {
					disableProps(map, ['configurationExtensionsSeparation'], 'В режиме совместимости <= 8.3.9 разделение расширений недоступно');
				}
			}
			if (hasPrimitive(types, 'ValueStorage') || (hasPrimitive(types, 'String') && stringLength === 0)) {
				disableProps(map, ['dataSeparation', 'indexing'], 'Разделение и индексирование недоступны для ХранилищаЗначения и неограниченной строки');
			}
			if (isMobile && isVersionBelow(v8, [8, 3, 16])) {
				disableProps(
					map,
					['autoUse', 'dataSeparation', 'dataSeparationUse', 'dataSeparationValue', 'usersSeparation', 'authenticationSeparation', 'configurationExtensionsSeparation', 'indexing', 'dataHistory', 'content'],
					'Общие реквизиты в мобильном приложении поддерживаются с версии 8.3.16',
				);
			}
			if (ctx.hasManyEditingObjects) {
				hideProps(map, ['content'], 'Состав недоступен при множественном редактировании');
			}
			break;
		}
		case 'ChartOfAccounts': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const codeLen = getNum(dto, 'codeLength', 'chartOfAccounts', 9);
			const extDimTypes = getDtoValue(dto, 'extDimensionTypes', 'chartOfAccounts');
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'chartOfAccounts'));
			if (!extDimTypes || String(extDimTypes).trim() === '') {
				disableProps(map, ['maxExtDimensionCount'], 'Не указан вид субконто (план видов характеристик)');
			}
			if (codeLen <= 0) {
				disableProps(map, ['checkUnique', 'codeSeries', 'autoOrderByCode', 'orderLength', 'codeMask'], 'Код счёта отключён (длина кода = 0)');
			}
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'chartOfAccounts'));
			break;
		}
		case 'ChartOfCharacteristicTypes': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const hierarchical = getBool(dto, 'hierarchical', 'chartOfCharacteristicTypes', false);
			const codeLen = getNum(dto, 'codeLength', 'chartOfCharacteristicTypes', 9);
			const codeType = normEnum(getDtoValue(dto, 'codeType', 'chartOfCharacteristicTypes'));
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'chartOfCharacteristicTypes'));
			const { types } = getTypeList(dto, 'chartOfCharacteristicTypes');
			applyTypedRules(map, types);
			if (!hierarchical) {
				disableProps(
					map,
					['foldersOnTop', 'defaultFolderForm', 'defaultFolderChoiceForm', 'auxiliaryFolderForm', 'auxiliaryFolderChoiceForm'],
					'Иерархия не включена',
				);
			}
			if (codeType === 'NUMBER') {
				disableProps(map, ['codeAllowedLength'], 'Допустимая длина кода задаётся только для строкового кода');
			}
			if (codeLen <= 0) {
				disableProps(map, ['codeType', 'codeAllowedLength', 'checkUnique', 'autonumbering'], 'Код отключён (длина кода = 0)');
			}
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'chartOfCharacteristicTypes'));
			break;
		}
		case 'ChartOfCalculationTypes': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const codeLen = getNum(dto, 'codeLength', 'chartOfCalculationTypes', 9);
			const codeType = normEnum(getDtoValue(dto, 'codeType', 'chartOfCalculationTypes'));
			const dep = normEnum(getDtoValue(dto, 'dependenceOnCalculationTypes', 'chartOfCalculationTypes'));
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'chartOfCalculationTypes'));
			if (codeLen <= 0) {
				disableProps(map, ['codeType', 'codeAllowedLength', 'checkUnique', 'autonumbering'], 'Код отключён (длина кода = 0)');
			} else if (codeType && codeType !== 'STRING') {
				disableProps(map, ['codeAllowedLength'], 'Допустимая длина кода задаётся только для строкового кода');
			}
			if (dep === 'DONT_USE') {
				disableProps(map, ['baseCalculationTypes'], 'Зависимость от видов расчёта отключена');
			}
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'chartOfCalculationTypes'));
			break;
		}
		case 'InformationRegister': {
			const periodicity = normEnum(getDtoValue(dto, 'informationRegisterPeriodicity', 'register'));
			if (periodicity === 'NONPERIODICAL') {
				disableProps(
					map,
					['mainFilterOnPeriod', 'enableTotalsSplitting', 'adjustApplicationColor'],
					'Недоступно для непериодического регистра сведений',
				);
			}
			if (isMobile) {
				disableProps(map, ['includeHelpInContents', 'help', 'dataLockControlMode'], 'Свойство недоступно в мобильном приложении');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'register'));
			break;
		}
		case 'AccumulationRegister': {
			const regType = normEnum(getDtoValue(dto, 'registerType', 'register'));
			if (regType === 'BALANCE' || isExtension) {
				hideProps(map, ['aggregates'], 'Агрегаты недоступны для регистра остатков и в расширениях');
			}
			if (isMobile) {
				disableProps(map, ['dataLockControlMode', 'aggregates', 'includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			break;
		}
		case 'AccountingRegister': {
			const chartOfAccounts = getDtoValue(dto, 'chartOfAccounts', 'register');
			if (!chartOfAccounts || String(chartOfAccounts).trim() === '') {
				disableProps(map, ['correspondence'], 'Корреспонденция недоступна без указанного плана счетов');
			}
			if (isMobile) {
				disableProps(map, ['dataLockControlMode', 'includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			break;
		}
		case 'CalculationRegister': {
			const actionPeriod = getBool(dto, 'actionPeriod', 'register', false);
			if (!actionPeriod) {
				disableProps(map, ['schedule', 'scheduleDate', 'scheduleValue'], 'График недоступен без периода действия');
			}
			if (isMobile) {
				disableProps(map, ['dataLockControlMode', 'includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			break;
		}
		case 'ExchangePlan': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'exchangePlan'));
			const dist = getBool(dto, 'distributedInfoBase', 'exchangePlan', false);
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			if (isVersionBelow(v8, [8, 3, 12])) {
				hideProps(map, ['includeConfigurationExtensions'], 'Передача расширений конфигурации в РИБ поддерживается с версии 8.3.12');
			} else if (!dist || isMobile) {
				disableProps(map, ['includeConfigurationExtensions'], 'Включение расширений доступно только для РИБ вне мобильного приложения');
			}
			break;
		}
		case 'Configuration': {
			const runMode = normEnum(getDtoValue(dto, 'defaultRunMode'));
			const ui85Fields = [
				'clientApplicationTheme',
				'mainClientApplicationWindowInterfaceVariant',
				'clientApplicationWindowsOpenVariant',
				'version85InterfaceMigrationMode',
			] as const;
			if (isVersionBelow(v8, [8, 5, 1])) {
				disableProps(map, ['interfaceCompatibilityMode', ...ui85Fields], 'Интерфейс 8.5 поддерживается с версии 8.5.1');
			} else if (!isTaxi85Mode(ifaceCompat)) {
				disableProps(map, ui85Fields, 'Доступно только в режиме совместимости интерфейса 8.5 Такси');
			}
			if (isVersionAtLeast(v8, [8, 3, 9])) {
				hideProps(map, ['startPageWorkingArea'], 'Заменено на homePageWorkArea с версии 8.3.9');
				hideProps(map, ['synchronousExtensionAndAddInCallUseMode'], 'Заменено на synchronousPlatformExtensionAndAddInCallUseMode с версии 8.3.9');
			} else {
				hideProps(map, ['homePageWorkArea', 'synchronousPlatformExtensionAndAddInCallUseMode'], 'Доступно с версии 8.3.9');
			}
			if (runMode === 'MANAGED_APPLICATION') {
				hideProps(map, ['ordinaryApplicationModule', 'useManagedFormInOrdinaryApplication'], 'Не используется в режиме управляемого приложения');
			} else if (runMode === 'ORDINARY_APPLICATION') {
				disableProps(map, ['mainClientApplicationWindowMode'], 'Настройка главного окна недоступна в обычном приложении');
			}
			if (isMobile) {
				disableProps(
					map,
					[
						'ordinaryApplicationModule',
						'externalConnectionModule',
						'mainClientApplicationWindowMode',
						'help',
						'includeHelpInContents',
						'dataLockControlMode',
						'modalityUseMode',
						'externalConnection',
					],
					'Недоступно в мобильном приложении',
				);
			}
			if (isExtension && isVersionAtMost(compat, [8, 3, 12])) {
				disableProps(map, ['defaultStyle'], 'Основной стиль в расширении запрещён при режиме совместимости <= 8.3.12');
			}
			break;
		}
		case 'CommonModule': {
			const server = getBool(dto, 'server', 'commonModule', false);
			const global = getBool(dto, 'global', 'commonModule', false);
			const clientManaged = getBool(dto, 'clientManagedApplication', 'commonModule', false);
			const clientOrdinary = getBool(dto, 'clientOrdinaryApplication', 'commonModule', false);
			const externalConn = getBool(dto, 'externalConnection', 'commonModule', false);
			if (!server) {
				disableProps(map, ['serverCall', 'returnValuesReuse'], 'Вызов сервера и повторное использование доступны только при флаге "Сервер"');
			}
			if (global && server) {
				disableProps(
					map,
					['clientManagedApplication', 'clientOrdinaryApplication', 'externalConnection'],
					'Глобальный серверный модуль не может быть одновременно клиентским',
				);
			}
			if (!server && (clientManaged || clientOrdinary) && !externalConn) {
				disableProps(map, ['privileged'], 'Привилегированный режим недоступен для клиентских модулей');
			}
			if (isExtension) {
				disableProps(map, ['privileged'], 'Привилегированный режим общего модуля в расширении требует особой проверки');
			}
			if (isMobile) {
				disableProps(map, ['externalConnection'], 'Внешнее соединение недоступно в мобильном приложении');
			}
			break;
		}
		case 'Constant': {
			const { types } = getTypeList(dto, 'constant');
			applyTypedRules(map, types);
			if (isMobile) {
				disableProps(map, ['dataLockControlMode', 'includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			applyDataHistoryRule(map, v8, getDtoValue(dto, 'dataHistory', 'constant'));
			break;
		}
		case 'Enum': {
			applyMobileBasicDbRules(map, isMobile, v8);
			const choiceMode = normEnum(getDtoValue(dto, 'choiceMode', 'enum'));
			if (choiceMode && choiceMode !== 'BOTH_WAYS') {
				disableProps(map, ['quickChoice'], 'Быстрый выбор доступен только при режиме выбора "Оба способа"');
			}
			break;
		}
		case 'DocumentJournal': {
			if (isMobile) {
				disableProps(map, ['includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			break;
		}
		case 'Report':
		case 'DataProcessor': {
			if (isMobile) {
				disableProps(map, ['includeHelpInContents', 'help'], 'Свойство недоступно в мобильном приложении');
			}
			break;
		}
		case 'DefinedType':
		case 'SessionParameter':
		case 'FunctionalOptionsParameter': {
			const { types } = getTypeList(dto);
			applyTypedRules(map, types);
			break;
		}
		default:
			break;
	}

	return map;
}

/** Применяет правила доступности, видимости и заимствования (CFE) к вкладкам схемы. */
export function evaluateEdtObjectRules(
	dto: AnyEdtDto,
	tabs: readonly MetadataEditTabSpec[],
	ctx: EdtRulesContext = {},
): MetadataEditTabSpec[] {
	const effects = computeFieldEffects(dto, ctx);
	const isLockedSupport = ctx.objectSupport === 'locked';
	const isExtension = detectExtension(dto, ctx);
	const states = propertyStatesOf(dto);
	const extendable = extendableOf(dto);
	const allowedSet = extendable ? new Set([...extendable, 'comment']) : undefined;
	const filterModifiedOnly = Boolean(ctx.filterModifiedOnly);

	const outTabs: MetadataEditTabSpec[] = [];
	for (const tab of tabs) {
		const outGroups: MetadataEditGroup[] = [];
		for (const group of tab.groups) {
			const outFields: MetadataEditField[] = [];
			for (const field of group.fields) {
				const key = propertyStateKey(field.feature ?? field.path);
				const effect = effects.get(key) ?? effects.get(field.path);

				let visible = effect?.visible ?? field.visible ?? true;
				let enabled = effect?.enabled ?? field.enabled ?? true;
				let readonly = effect?.readonly ?? field.readonly ?? false;
				let disabledReason = effect?.disabledReason ?? field.disabledReason;

				const rawState = states?.[key];
				const validMdState: MdPropertyState | undefined =
					rawState === 'None' || rawState === 'Checked' || rawState === 'Extended' || rawState === 'Notify'
						? rawState
						: field.propertyState;
				const paletteState = toPalettePropertyState(rawState) ?? field.state;

				let isExtendable = field.extendable;
				if (isExtension && allowedSet && field.path && field.path !== 'internalName' && field.path !== 'objectBelonging') {
					isExtendable = allowedSet.has(key);
					if (!isExtendable) {
						readonly = true;
						enabled = false;
						disabledReason = disabledReason ?? 'Свойство недоступно для изменения в расширении';
					}
				}

				if (isLockedSupport && field.path && field.path !== 'internalName') {
					readonly = true;
					enabled = false;
					disabledReason = disabledReason ?? 'Объект заблокирован правилами поддержки конфигурации';
				}

				if (filterModifiedOnly && isExtension && field.path && field.path !== 'internalName' && field.path !== 'objectBelonging') {
					const isModified = validMdState === 'Extended' || validMdState === 'Notify' || paletteState?.changed === true;
					if (!isModified) {
						visible = false;
					}
				}

				if (!visible) {
					continue;
				}

				outFields.push({
					...field,
					visible,
					enabled,
					readonly,
					...(disabledReason ? { disabledReason } : {}),
					...(paletteState ? { state: paletteState } : {}),
					...(validMdState ? { propertyState: validMdState } : {}),
					...(isExtendable !== undefined ? { extendable: isExtendable } : {}),
				});
			}
			if (outFields.length > 0) {
				outGroups.push({ ...group, fields: outFields });
			}
		}

		if (outGroups.length > 0 || (tab.kind && tab.kind !== 'scalar' && !filterModifiedOnly)) {
			outTabs.push({ ...tab, groups: outGroups });
		}
	}
	return outTabs;
}

function validateIdentifier(
	name: string,
	path: string,
	issues: EdtValidationIssue[],
	label = 'Имя',
): void {
	const trimmed = name.trim();
	if (!trimmed) {
		issues.push({
			code: 'identifier-empty',
			severity: 'error',
			message: `${label} не может быть пустым`,
			path,
		});
		return;
	}
	if (trimmed.length > 80) {
		issues.push({
			code: 'identifier-too-long',
			severity: 'error',
			message: `${label} "${trimmed}" превышает 80 символов (${trimmed.length})`,
			path,
		});
	}
	if (!IDENTIFIER_1C_REGEX.test(trimmed)) {
		issues.push({
			code: 'identifier-invalid',
			severity: 'error',
			message: `${label} "${trimmed}" содержит недопустимые символы для идентификатора 1С`,
			path,
		});
	}
	if (V8_KEYWORDS_LOWER.has(trimmed.toLowerCase())) {
		issues.push({
			code: 'identifier-keyword',
			severity: 'error',
			message: `${label} "${trimmed}" совпадает с ключевым словом встроенного языка 1С`,
			path,
		});
	}
}

function checkUniqueChildNames(
	items: unknown,
	collectionKey: string,
	issues: EdtValidationIssue[],
): void {
	if (!Array.isArray(items)) {
		return;
	}
	const seen = new Map<string, number>();
	items.forEach((raw, idx) => {
		if (!raw || typeof raw !== 'object') {
			return;
		}
		const rec = raw as Record<string, unknown>;
		const name = typeof rec.name === 'string' ? rec.name : '';
		validateIdentifier(name, `${collectionKey}[${idx}].name`, issues, 'Имя элемента');
		const norm = name.trim().toLowerCase();
		if (norm) {
			if (seen.has(norm)) {
				issues.push({
					code: 'duplicate-child-name',
					severity: 'error',
					message: `Дублируется имя дочернего элемента "${name}" в коллекции ${collectionKey}`,
					path: `${collectionKey}[${idx}].name`,
					section: collectionKey,
				});
			} else {
				seen.set(norm, idx);
			}
		}
		if (Array.isArray(rec.attributes)) {
			checkUniqueChildNames(rec.attributes, `${collectionKey}[${idx}].attributes`, issues);
		}
	});
}

function normalizeComparable(val: unknown): string {
	if (val === undefined || val === null) {
		return '';
	}
	if (typeof val === 'boolean' || typeof val === 'number') {
		return String(val);
	}
	if (typeof val === 'string') {
		return normEnum(val);
	}
	if (typeof val === 'object') {
		return JSON.stringify(val);
	}
	return String(val);
}

/** Выполняет статическую и контекстную валидацию DTO объекта или конфигурации 1C:EDT. */
export function validateEdtObject(
	dto: AnyEdtDto,
	projectCtx: EdtValidationContext = {},
): EdtValidationIssue[] {
	const issues: EdtValidationIssue[] = [];
	const rec = dto as Record<string, unknown>;
	const kind = resolveObjectKind(dto);
	const isExtension = detectExtension(dto, projectCtx);
	const compat = projectCtx.compatibilityMode ?? (getDtoValue(dto, 'compatibilityMode') as string | undefined) ?? projectCtx.v8Version ?? '8.3.27';

	if (typeof rec.internalName === 'string' && kind !== 'Configuration') {
		validateIdentifier(rec.internalName, 'internalName', issues, 'Имя объекта');
	}

	const childKeys = [
		'attributes', 'tabularSections', 'dimensions', 'resources',
		'recalculations', 'addressingAttributes', 'columns', 'accountingFlags',
		'extDimensionAccountingFlags', 'forms', 'commands', 'templates',
		'enumValues', 'operations', 'urlTemplates', 'channels', 'tables', 'cubes', 'functions',
	];
	for (const ck of childKeys) {
		if (Array.isArray(rec[ck])) {
			checkUniqueChildNames(rec[ck], ck, issues);
		}
	}

	if (kind === 'CommonModule') {
		const server = getBool(dto, 'server', 'commonModule', false);
		const global = getBool(dto, 'global', 'commonModule', false);
		const serverCall = getBool(dto, 'serverCall', 'commonModule', false);
		const privileged = getBool(dto, 'privileged', 'commonModule', false);
		const clientManaged = getBool(dto, 'clientManagedApplication', 'commonModule', false);
		const clientOrdinary = getBool(dto, 'clientOrdinaryApplication', 'commonModule', false);
		const externalConn = getBool(dto, 'externalConnection', 'commonModule', false);

		if (serverCall && !server) {
			issues.push({
				code: 'common-module-server-call-without-server',
				severity: 'error',
				message: 'Флаг "Вызов сервера" может быть установлен только при включённом флаге "Сервер"',
				path: 'commonModule.serverCall',
			});
		}
		if (privileged && !server && (clientManaged || clientOrdinary) && !externalConn) {
			issues.push({
				code: 'common-module-privileged-client',
				severity: 'error',
				message: 'Привилегированный режим несовместим с клиентским общим модулем без флага "Сервер"',
				path: 'commonModule.privileged',
			});
		}
		if (global && server && (clientManaged || clientOrdinary || externalConn)) {
			issues.push({
				code: 'common-module-global-server-client',
				severity: 'error',
				message: 'Глобальный серверный модуль не может совмещаться с клиентскими флагами или внешним соединением',
				path: 'commonModule.global',
			});
		}
		if (isExtension) {
			if (global && server) {
				issues.push({
					code: 'cfe-common-module-global-server',
					severity: 'warning',
					message: 'Глобальные серверные модули в расширении (CFE) не рекомендуются и ограничены режимом совместимости',
					path: 'commonModule.global',
				});
			}
			if (privileged) {
				issues.push({
					code: 'cfe-common-module-privileged',
					severity: 'warning',
					message: 'Привилегированный общий модуль в расширении требует безопасного режима / проверки прав',
					path: 'commonModule.privileged',
				});
			}
		}
	}

	if (kind === 'Configuration' && isExtension) {
		const prefix = typeof rec.namePrefix === 'string' ? rec.namePrefix.trim() : '';
		if (!prefix) {
			issues.push({
				code: 'cfe-name-prefix-required',
				severity: 'error',
				message: 'Для расширения конфигурации необходимо заполнить префикс имён (namePrefix)',
				path: 'namePrefix',
			});
		} else {
			validateIdentifier(prefix, 'namePrefix', issues, 'Префикс имён расширения');
		}
		if (rec.defaultStyle && isVersionAtMost(compat, [8, 3, 12])) {
			issues.push({
				code: 'cfe-default-style-compat',
				severity: 'error',
				message: 'Основной стиль в расширении запрещён при режиме совместимости <= 8.3.12',
				path: 'defaultStyle',
			});
		}
	}

	if (rec.objectBelonging === 'Adopted') {
		if (projectCtx.baseProjectExists === false || projectCtx.baseObjectDto === null) {
			issues.push({
				code: 'adopted-source-missing',
				severity: 'warning',
				message: 'Не найден исходный объект в расширяемой конфигурации для сверки контролируемых свойств (Checked)',
				path: 'objectBelonging',
			});
		} else if (projectCtx.baseObjectDto && typeof projectCtx.baseObjectDto === 'object') {
			const states = propertyStatesOf(dto);
			const baseRec = projectCtx.baseObjectDto as Record<string, unknown>;
			if (states) {
				for (const [propKey, state] of Object.entries(states)) {
					if (state !== 'Checked') {
						continue;
					}
					const adoptedVal = getDtoValue(dto, propKey) ?? readPath(rec, propKey);
					const baseVal = getDtoValue(baseRec, propKey) ?? readPath(baseRec, propKey);
					if (adoptedVal !== undefined && baseVal !== undefined && normalizeComparable(adoptedVal) !== normalizeComparable(baseVal)) {
						issues.push({
							code: 'checked-state-mismatch',
							severity: 'error',
							message: `Контролируемое свойство "${propKey}" (Checked) не совпадает со значением в расширяемой конфигурации`,
							path: propKey,
						});
					}
				}
			}
		}
	}

	if (kind === 'HTTPService') {
		const rootUrl = String(getDtoValue(dto, 'rootURL') ?? '').trim();
		if (!rootUrl) {
			issues.push({
				code: 'http-service-empty-root-url',
				severity: 'error',
				message: 'Корневой URL HTTP-сервиса не может быть пустым',
				path: 'scalars.rootURL',
			});
		} else if (/\s/.test(rootUrl)) {
			issues.push({
				code: 'http-service-invalid-root-url',
				severity: 'error',
				message: `Корневой URL "${rootUrl}" не должен содержать пробелы`,
				path: 'scalars.rootURL',
			});
		}
		if (Array.isArray(rec.urlTemplates)) {
			rec.urlTemplates.forEach((tpl, idx) => {
				if (!tpl || typeof tpl !== 'object') {
					return;
				}
				const tplText = String((tpl as Record<string, unknown>).template ?? (tpl as { scalars?: Record<string, unknown> }).scalars?.template ?? '').trim();
				if (tplText) {
					const open = (tplText.match(/\{/g) ?? []).length;
					const close = (tplText.match(/\}/g) ?? []).length;
					if (open !== close || /\s/.test(tplText)) {
						issues.push({
							code: 'http-service-invalid-url-template',
							severity: 'error',
							message: `Некорректный шаблон URL "${tplText}"`,
							path: `urlTemplates[${idx}].template`,
						});
					}
				}
			});
		}
	}

	if (kind === 'Language') {
		const langCode = String(getDtoValue(dto, 'languageCode') ?? '').trim();
		if (!langCode || !ISO_LANG_REGEX.test(langCode)) {
			issues.push({
				code: 'language-invalid-code',
				severity: 'error',
				message: `Код языка "${langCode}" должен соответствовать ISO-формату (например, ru, en, ru_RU)`,
				path: 'scalars.languageCode',
			});
		}
	}

	if (kind === 'EventSubscription' || kind === 'ScheduledJob') {
		const handler = String(getDtoValue(dto, 'handler') ?? getDtoValue(dto, 'methodName') ?? '').trim();
		if (handler && !HANDLER_1C_REGEX.test(handler)) {
			issues.push({
				code: 'handler-invalid-syntax',
				severity: 'error',
				message: `Обработчик "${handler}" должен иметь формат "ИмяМодуля.ИмяМетода"`,
				path: kind === 'EventSubscription' ? 'scalars.handler' : 'scalars.methodName',
			});
		}
	}

	if (kind === 'Constant' || kind === 'CommonAttribute' || kind === 'DefinedType' || kind === 'SessionParameter' || kind === 'FunctionalOptionsParameter') {
		const bridge = kind === 'Constant' ? 'constant' : kind === 'CommonAttribute' ? 'commonAttribute' : undefined;
		const { types } = getTypeList(dto, bridge);
		if (types.length === 0) {
			issues.push({
				code: 'type-description-empty',
				severity: 'error',
				message: `Для объекта вида "${kind}" должен быть задан хотя бы один тип значения`,
				path: bridge ? `${bridge}.type` : 'type',
			});
		}
	}

	return issues;
}
