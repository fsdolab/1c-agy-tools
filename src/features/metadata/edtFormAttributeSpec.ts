/**
 * Единая спецификация профилей типов реквизитов и колонок формы 1C:EDT.
 * Clean-Room по `FormAttributeDescriptor.java`, `FormAttributeColumnDescriptor.java`,
 * `ExtInfoManagementService.java`, `FormObjectFactory.java`, `FormAttributeService.java`,
 * `DynamicListPropertyInfoProvider.java`, `ValueListPropertyInfoProvider.java` (1C:EDT 2026.2.2).
 * @module edtFormAttributeSpec
 */

export type FormAttributeExtInfoType =
	| 'form:DynamicListExtInfo'
	| 'form:ValueListExtInfo'
	| 'form:SpreadsheetDocumentExtInfo'
	| 'form:ChartExtInfo'
	| 'form:GanttChartExtInfo'
	| 'form:DendrogramExtInfo'
	| 'form:GeographicalSchemaExtInfo'
	| 'form:GraphicalSchemeExtInfo'
	| 'form:PlannerExtInfo';

export type ObjectSectionKind = 'dynamicList' | 'valueList' | 'planner' | 'none';

export interface StaticSubNodeSpec {
	readonly name: string;
	readonly type: string;
	readonly englishName?: string;
}

export interface FormAttributeTypeProfile {
	readonly normalizedTypes: readonly string[];
	readonly isComposite: boolean;
	readonly extInfoXsiType?: FormAttributeExtInfoType;
	readonly canBeMain: boolean;
	readonly supportsColumns: boolean;
	readonly showSavedData: boolean;
	readonly showFillChecking: boolean;
	readonly showUsageSection: boolean;
	readonly objectSectionKind: ObjectSectionKind;
	readonly staticSubNodes: readonly StaticSubNodeSpec[];
}

export interface DynamicListValidationWarning {
	readonly code: 'missingExtInfo' | 'missingSource';
	readonly severity: 'error' | 'warning';
	readonly message: string;
}

export interface DynamicListExtInfoLike {
	readonly mainTable?: string;
	readonly customQuery?: boolean;
	readonly queryText?: string;
	readonly hasXmlExtInfo?: boolean;
}

const RAW_TO_EDT_TYPE: Readonly<Record<string, string>> = {
	'xs:string': 'String',
	string: 'String',
	'xs:decimal': 'Number',
	decimal: 'Number',
	'xs:boolean': 'Boolean',
	boolean: 'Boolean',
	'xs:dateTime': 'Date',
	dateTime: 'Date',
	ValueListType: 'ValueList',
};

/** Карта типов реквизита (одиночный тип) -> `xsi:type` для `<extInfo>`. */
export const FORM_ATTRIBUTE_EXT_INFO_BY_TYPE: Readonly<Record<string, FormAttributeExtInfoType>> = {
	DynamicList: 'form:DynamicListExtInfo',
	ValueList: 'form:ValueListExtInfo',
	SpreadsheetDocument: 'form:SpreadsheetDocumentExtInfo',
	Chart: 'form:ChartExtInfo',
	GanttChart: 'form:GanttChartExtInfo',
	Dendrogram: 'form:DendrogramExtInfo',
	GeographicalSchema: 'form:GeographicalSchemaExtInfo',
	GraphicalSchema: 'form:GraphicalSchemeExtInfo',
	Planner: 'form:PlannerExtInfo',
};

const MAIN_ATTRIBUTE_EXACT_TYPES = new Set([
	'DynamicList',
	'ConstantsSet',
	'DataCompositionSettingsComposer',
]);

const MAIN_ATTRIBUTE_PREFIXES = [
	'CatalogObject.',
	'DocumentObject.',
	'ChartOfCharacteristicTypesObject.',
	'ChartOfAccountsObject.',
	'ChartOfCalculationTypesObject.',
	'BusinessProcessObject.',
	'TaskObject.',
	'ExchangePlanObject.',
	'DataProcessorObject.',
	'ReportObject.',
	'InformationRegisterRecordManager.',
	'InformationRegisterRecordSet.',
	'AccumulationRegisterRecordSet.',
	'AccountingRegisterRecordSet.',
	'CalculationRegisterRecordSet.',
	'ExternalDataSourceCubeDimensionTableObject.',
	'ExternalDataSourceTableObject.',
] as const;

/** Стоп-лист `FillChecking` для реквизитов формы (FormAttributeDescriptor.java:207-242). */
const FILL_CHECKING_EXCLUDED_ATTRIBUTE_TOKENS = new Set([
	'Arbitrary',
	'SpreadsheetDocument',
	'Planner',
	'UUID',
	'DynamicList',
	'FormattedString',
	'ConstantsSet',
	'FormattedDocument',
	'PDFDocument',
	'TextDocument',
	'DataCompositionSettingsComposer',
	'Chart',
	'GeographicalSchema',
	'Dendrogram',
	'GanttChart',
	'GraphicalSchema',
	'Characteristic',
	'DataProcessorObject',
	'ReportObject',
	'CatalogObject',
	'DocumentObject',
	'TaskObject',
	'BusinessProcessObject',
	'ChartOfAccountsObject',
	'ChartOfCalculationTypesObject',
	'ChartOfCharacteristicTypesObject',
	'AccountingRegisterRecordSet',
	'AccumulationRegisterRecordSet',
	'InformationRegisterRecordSet',
	'InformationRegisterRecordManager',
	'CalculationRegisterRecordSet',
	'TypeDescription',
	'Picture',
	'Color',
	'Font',
]);

/** Дополнительный стоп-лист `FillChecking` для колонок реквизитов (FormAttributeColumnDescriptor.java:77-99). */
const FILL_CHECKING_EXCLUDED_COLUMN_EXTRA_TOKENS = new Set([
	'DataCompositionSettings',
	'DataCompositionUserSettings',
	'DataCompositionFilter',
	'DataCompositionFieldPlacement',
	'DataCompositionDataParameterValues',
	'DataCompositionGroupFields',
	'DataCompositionSelectedFields',
	'DataCompositionOrder',
	'DataCompositionConditionalAppearance',
	'DataCompositionOutputParameterValues',
	'DataCompositionUserFields',
	'DataCompositionAvailableFields',
	'DataCompositionSettingStructure',
	'DataCompositionAppearance',
	'DataCompositionField',
	'DataCompositionAppearanceFields',
	'DataCompositionEditParameters',
	'DataCompositionPredefinedValue',
	'Filter',
	'Order',
	'ConditionalAppearance',
	'AppearanceSetting',
	'AppearanceArea',
]);

/** Статические подчинённые узлы `DynamicList` в точном порядке 1C:EDT (`DynamicListPropertyInfoProvider.java:165-208`). */
export const DYNAMIC_LIST_STATIC_SUB_NODES: readonly StaticSubNodeSpec[] = [
	{ name: 'Порядок', englishName: 'Order', type: 'ПорядокКомпоновкиДанных' },
	{ name: 'Отбор', englishName: 'Filter', type: 'ОтборКомпоновкиДанных' },
	{ name: 'Группировка', englishName: 'Group', type: 'ПоляГруппировкиКомпоновкиДанных' },
	{ name: 'УсловноеОформление', englishName: 'ConditionalAppearance', type: 'УсловноеОформлениеКомпоновкиДанных' },
	{ name: 'Параметры', englishName: 'Parameters', type: 'ЗначенияПараметровДанныхКомпоновкиДанных' },
	{ name: 'КомпоновщикНастроек', englishName: 'SettingsComposer', type: 'КомпоновщикНастроекКомпоновкиДанных' },
];

/** Статические подчинённые узлы `ValueList` (`ValueListPropertyInfoProvider.java:26-80`). */
export const VALUE_LIST_STATIC_SUB_NODES: readonly StaticSubNodeSpec[] = [
	{ name: 'Значение', englishName: 'Value', type: 'Произвольный' },
	{ name: 'Представление', englishName: 'Presentation', type: 'Строка' },
	{ name: 'Пометка', englishName: 'Check', type: 'Булево' },
	{ name: 'Картинка', englishName: 'Picture', type: 'Картинка' },
	{ name: 'ТипЗначения', englishName: 'ValueType', type: 'ОписаниеТипов' },
	{ name: 'КоличествоСтрок', englishName: 'RowsCount', type: 'Число' },
];

const TABLE_PREFIX_EDT_TO_QUERY_RU: Readonly<Record<string, string>> = {
	Catalog: 'Справочник',
	Document: 'Документ',
	InformationRegister: 'РегистрСведений',
	AccumulationRegister: 'РегистрНакопления',
	AccountingRegister: 'РегистрБухгалтерии',
	CalculationRegister: 'РегистрРасчета',
	ChartOfCharacteristicTypes: 'ПланВидовХарактеристик',
	ChartOfAccounts: 'ПланСчетов',
	ChartOfCalculationTypes: 'ПланВидовРасчета',
	BusinessProcess: 'БизнесПроцесс',
	Task: 'Задача',
	ExchangePlan: 'ПланОбмена',
	DocumentJournal: 'ЖурналДокументов',
	FilterCriterion: 'КритерийОтбора',
};

/** Приводит сырое имя типа (`cfg:CatalogRef.Валюты`, `v8:DynamicList`, `xs:string`) к каноническому EDT-имени. */
export function normalizeEdtTypeName(rawType: string): string {
	const trimmed = String(rawType || '').trim();
	if (!trimmed) {
		return '';
	}
	if (RAW_TO_EDT_TYPE[trimmed]) {
		return RAW_TO_EDT_TYPE[trimmed];
	}
	const withoutNs = trimmed.replace(/^(?:cfg|v8|xs):/, '');
	return RAW_TO_EDT_TYPE[withoutNs] ?? withoutNs;
}

/** Определяет `xsi:type` для `<extInfo>` реквизита формы по списку типов (`ExtInfoManagementService.java:520-573`). */
export function resolveFormAttributeExtInfoType(types: readonly string[]): FormAttributeExtInfoType | undefined {
	const normalized = types.map(normalizeEdtTypeName).filter(Boolean);
	if (normalized.length !== 1) {
		return undefined;
	}
	return FORM_ATTRIBUTE_EXT_INFO_BY_TYPE[normalized[0]];
}

/** Допустимо ли назначать реквизит основным (`FormAttributeService.isMainType`). */
export function canBeMainAttribute(types: readonly string[]): boolean {
	const normalized = types.map(normalizeEdtTypeName).filter(Boolean);
	if (normalized.length !== 1) {
		return false;
	}
	const single = normalized[0];
	if (MAIN_ATTRIBUTE_EXACT_TYPES.has(single)) {
		return true;
	}
	return MAIN_ATTRIBUTE_PREFIXES.some((prefix) => single.startsWith(prefix));
}

/** Поддерживает ли реквизит дочерние колонки (`ValueTable`, `ValueTree`). */
export function supportsAttributeColumns(types: readonly string[]): boolean {
	const normalized = types.map(normalizeEdtTypeName).filter(Boolean);
	return normalized.length === 1 && (normalized[0] === 'ValueTable' || normalized[0] === 'ValueTree');
}

/** Проверяет доступность свойства «Проверка заполнения» (`FillChecking`) по правилам EDT. */
export function isFillCheckingSupported(types: readonly string[], isColumn = false): boolean {
	const normalized = types.map(normalizeEdtTypeName).filter(Boolean);
	if (normalized.length === 0) {
		return false;
	}
	for (const typeName of normalized) {
		const headToken = typeName.includes('.') ? typeName.slice(0, typeName.indexOf('.')) : typeName;
		if (FILL_CHECKING_EXCLUDED_ATTRIBUTE_TOKENS.has(typeName) || FILL_CHECKING_EXCLUDED_ATTRIBUTE_TOKENS.has(headToken)) {
			return false;
		}
		if (
			isColumn &&
			(FILL_CHECKING_EXCLUDED_COLUMN_EXTRA_TOKENS.has(typeName) ||
				FILL_CHECKING_EXCLUDED_COLUMN_EXTRA_TOKENS.has(headToken))
		) {
			return false;
		}
	}
	return true;
}

/** Возвращает полный профиль реквизита / колонки формы для UI и XML-мутаторов. */
export function getFormAttributeTypeProfile(
	types: readonly string[],
	isColumn = false
): FormAttributeTypeProfile {
	const normalizedTypes = [...new Set(types.map(normalizeEdtTypeName).filter(Boolean))];
	const isComposite = normalizedTypes.length > 1;
	const single = normalizedTypes.length === 1 ? normalizedTypes[0] : undefined;
	const extInfoXsiType = isColumn ? undefined : resolveFormAttributeExtInfoType(normalizedTypes);
	const isDynamicList = !isColumn && single === 'DynamicList';
	const isValueList = !isColumn && single === 'ValueList';
	const isPlanner = !isColumn && single === 'Planner';

	return {
		normalizedTypes,
		isComposite,
		extInfoXsiType,
		canBeMain: !isColumn && canBeMainAttribute(normalizedTypes),
		supportsColumns: !isColumn && supportsAttributeColumns(normalizedTypes),
		showSavedData: !isColumn && !isDynamicList,
		showFillChecking: isFillCheckingSupported(normalizedTypes, isColumn),
		showUsageSection: true,
		objectSectionKind: isDynamicList ? 'dynamicList' : isValueList ? 'valueList' : isPlanner ? 'planner' : 'none',
		staticSubNodes: isDynamicList
			? DYNAMIC_LIST_STATIC_SUB_NODES
			: isValueList
				? VALUE_LIST_STATIC_SUB_NODES
				: [],
	};
}

/** Проверяет корректность конфигурации `DynamicList` и предупреждает об ошибках, мешающих запуску в 1С. */
export function validateDynamicListConfig(
	dl: DynamicListExtInfoLike | undefined
): readonly DynamicListValidationWarning[] {
	if (!dl) {
		return [
			{
				code: 'missingExtInfo',
				severity: 'error',
				message: 'В Form.form отсутствует <extInfo xsi:type="form:DynamicListExtInfo"> — список некорректен для 1C:EDT.',
			},
			{
				code: 'missingSource',
				severity: 'warning',
				message: 'Не задана «Основная таблица» и не указан «Произвольный запрос» — в 1С форма выдаст ошибку запуска.',
			},
		];
	}
	const warnings: DynamicListValidationWarning[] = [];
	if (dl.hasXmlExtInfo === false) {
		warnings.push({
			code: 'missingExtInfo',
			severity: 'error',
			message: 'В Form.form отсутствует <extInfo xsi:type="form:DynamicListExtInfo"> — 1C:EDT не распознаёт свойства списка.',
		});
	}
	const hasMainTable = Boolean((dl.mainTable ?? '').trim());
	const hasQuery = Boolean(dl.customQuery && (dl.queryText ?? '').trim());
	if (!hasMainTable && !hasQuery) {
		warnings.push({
			code: 'missingSource',
			severity: 'warning',
			message: dl.customQuery
				? 'Включён «Произвольный запрос», но текст запроса пустой — задайте запрос.'
				: 'Не задана «Основная таблица» (или «Произвольный запрос») — при открытии формы в 1С возникнет ошибка.',
		});
	}
	return warnings;
}

/** Преобразует путь таблицы EDT (`Catalog.Контрагенты`, `Document.Заказ.Товары`) в имя таблицы языка запросов 1С. */
export function edtMainTableToQueryName(mainTable: string): string {
	const cleaned = mainTable.trim().replace(/^cfg:/, '');
	if (!cleaned) {
		return '';
	}
	const parts = cleaned.split('.');
	if (parts.length < 2) {
		return cleaned;
	}
	const ruPrefix = TABLE_PREFIX_EDT_TO_QUERY_RU[parts[0]];
	if (!ruPrefix) {
		return cleaned;
	}
	return [ruPrefix, ...parts.slice(1)].join('.');
}

/** Формирует базовый текст запроса 1С по выбранной основной таблице и списку её полей. */
export function buildDefaultDynamicListQuery(mainTable: string, fieldNames: readonly string[]): string {
	const queryTable = edtMainTableToQueryName(mainTable);
	if (!queryTable) {
		return '';
	}
	const parts = queryTable.split('.');
	const aliasRaw = parts[parts.length - 1] || 'Таблица';
	const alias = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(aliasRaw) ? aliasRaw : 'Таблица';
	const uniqueFields = [...new Set(fieldNames.map((f) => f.trim()).filter(Boolean))];
	const selectCols = uniqueFields.length > 0
		? uniqueFields.map((field) => `\t${alias}.${field} КАК ${field}`)
		: [`\t${alias}.*`];
	return [
		'ВЫБРАТЬ',
		selectCols.join(',\n'),
		'ИЗ',
		`\t${queryTable} КАК ${alias}`,
	].join('\n');
}

/** Разбирает верхнеуровневые поля выборки (`ВЫБРАТЬ ... ИЗ`) из текста произвольного запроса 1С. */
export function extractSelectFieldsFromQuery(queryText: string): readonly { name: string }[] {
	const cleaned = String(queryText || '')
		.replace(/\/\/[^\r\n]*/g, '')
		.trim();
	if (!cleaned) {
		return [];
	}
	const selectMatch = /(?:^|[\s;(])(?:ВЫБРАТЬ|SELECT)(?![\p{L}\p{N}_])([\s\S]*?)(?<![\p{L}\p{N}_])(?:ИЗ|FROM)(?![\p{L}\p{N}_])/iu.exec(
		cleaned
	);
	if (!selectMatch) {
		return [];
	}
	let body = selectMatch[1].trim();
	body = body.replace(/^(?:РАЗЛИЧНЫЕ|DISTINCT)(?![\p{L}\p{N}_])\s*/iu, '');
	body = body.replace(/^(?:ПЕРВЫЕ|TOP)(?![\p{L}\p{N}_])\s+\d+\s*/iu, '');

	// Делим выражения только на 0-м уровне скобок и вне строковых литералов
	const expressions: string[] = [];
	let current = '';
	let depth = 0;
	let inString = false;
	for (let i = 0; i < body.length; i += 1) {
		const ch = body[i];
		if (ch === '"') {
			inString = !inString;
			current += ch;
			continue;
		}
		if (!inString) {
			if (ch === '(') {
				depth += 1;
			} else if (ch === ')' && depth > 0) {
				depth -= 1;
			} else if (ch === ',' && depth === 0) {
				expressions.push(current.trim());
				current = '';
				continue;
			}
		}
		current += ch;
	}
	if (current.trim()) {
		expressions.push(current.trim());
	}

	const fields: { name: string }[] = [];
	const seen = new Set<string>();
	for (const expr of expressions) {
		if (!expr || expr === '*' || expr.endsWith('.*')) {
			continue;
		}
		const aliasMatch = /(?<![\p{L}\p{N}_])(?:КАК|AS)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*$/iu.exec(expr);
		let colName = aliasMatch?.[1] ?? '';
		if (!colName) {
			const cleanExpr = expr.replace(/\s+/g, '');
			const dotIdx = cleanExpr.lastIndexOf('.');
			const tail = dotIdx >= 0 ? cleanExpr.slice(dotIdx + 1) : cleanExpr;
			if (/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(tail)) {
				colName = tail;
			}
		}
		if (colName && !seen.has(colName.toLowerCase())) {
			seen.add(colName.toLowerCase());
			fields.push({ name: colName });
		}
	}
	return fields;
}
