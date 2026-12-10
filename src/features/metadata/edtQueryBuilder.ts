/**
 * Модель, генератор и парсер запросов 1С для встроенного Конструктора запросов
 * и настройки динамического списка в формате 1C:EDT.
 * @module edtQueryBuilder
 */

import type { DynamicListKeyTypeValue } from './edtFormAttributeMutator';

export interface QueryTableItem {
	readonly table: string;
	readonly alias: string;
	readonly virtualParams?: string;
}

export interface QueryFieldItem {
	readonly expression: string;
	readonly alias: string;
	readonly aggregate?: '' | 'SUM' | 'COUNT' | 'MIN' | 'MAX' | 'AVG';
}

export type QueryJoinKind = 'LEFT' | 'INNER' | 'RIGHT' | 'FULL';

export interface QueryJoinItem {
	readonly leftTable: string;
	readonly rightTable: string;
	readonly joinType: QueryJoinKind;
	readonly allLeft?: boolean;
	readonly allRight?: boolean;
	readonly condition: string;
}

export interface QueryConditionItem {
	readonly active: boolean;
	readonly field: string;
	readonly operator: string;
	readonly value: string;
	readonly raw?: string;
}

export interface QueryOrderItem {
	readonly field: string;
	readonly direction: 'ASC' | 'DESC';
}

export interface QueryBuilderOptions {
	readonly distinct: boolean;
	readonly topCount?: number;
	readonly allowed: boolean;
	readonly autoOrder: boolean;
}

export interface QueryTotalsAggregateItem {
	readonly expression: string;
	readonly alias: string;
}

export interface QueryTotalsSpec {
	readonly aggregates: readonly QueryTotalsAggregateItem[];
	readonly byFields: readonly string[];
	readonly overall?: boolean;
}

export interface QueryUnionItem {
	readonly all: boolean;
	readonly rawQuery: string;
}

export interface QueryBuilderModel {
	readonly tables: readonly QueryTableItem[];
	readonly fields: readonly QueryFieldItem[];
	readonly joins: readonly QueryJoinItem[];
	readonly groupByFields: readonly string[];
	readonly conditions: readonly QueryConditionItem[];
	readonly orderBy: readonly QueryOrderItem[];
	readonly options: QueryBuilderOptions;
	readonly tempTableName?: string;
	readonly destroyTempTableName?: string;
	readonly indexByFields?: readonly string[];
	readonly totals?: QueryTotalsSpec;
	readonly unions?: readonly QueryUnionItem[];
}

export interface QueryLanguageFunctionItem {
	readonly name: string;
	readonly template: string;
	readonly hint: string;
}

export interface QueryLanguageFunctionCategory {
	readonly id: string;
	readonly label: string;
	readonly items: readonly QueryLanguageFunctionItem[];
}

/**
 * Справочник встроенных функций и операторов языка запросов 1С (по грамматике Ql.xtext).
 */
export const QUERY_LANGUAGE_FUNCTIONS: readonly QueryLanguageFunctionCategory[] = [
	{
		id: 'aggregate',
		label: 'Агрегатные',
		items: [
			{ name: 'СУММА', template: 'СУММА(<Выражение>)', hint: 'Сумма значений выражения в группе' },
			{ name: 'КОЛИЧЕСТВО', template: 'КОЛИЧЕСТВО(<Выражение>)', hint: 'Количество не-NULL значений' },
			{ name: 'КОЛИЧЕСТВО(РАЗЛИЧНЫЕ)', template: 'КОЛИЧЕСТВО(РАЗЛИЧНЫЕ <Выражение>)', hint: 'Количество уникальных значений' },
			{ name: 'МИНИМУМ', template: 'МИНИМУМ(<Выражение>)', hint: 'Минимальное значение в группе' },
			{ name: 'МАКСИМУМ', template: 'МАКСИМУМ(<Выражение>)', hint: 'Максимальное значение в группе' },
			{ name: 'СРЕДНЕЕ', template: 'СРЕДНЕЕ(<Выражение>)', hint: 'Среднее арифметическое не-NULL значений' },
		],
	},
	{
		id: 'dates',
		label: 'Работа с датами',
		items: [
			{ name: 'ГОД', template: 'ГОД(<Дата>)', hint: 'Извлекает год из даты' },
			{ name: 'КВАРТАЛ', template: 'КВАРТАЛ(<Дата>)', hint: 'Номер квартала (1–4)' },
			{ name: 'МЕСЯЦ', template: 'МЕСЯЦ(<Дата>)', hint: 'Номер месяца (1–12)' },
			{ name: 'ДЕНЬ', template: 'ДЕНЬ(<Дата>)', hint: 'День месяца (1–31)' },
			{ name: 'ДЕНЬГОДА', template: 'ДЕНЬГОДА(<Дата>)', hint: 'Порядковый номер дня в году' },
			{ name: 'ДЕНЬНЕДЕЛИ', template: 'ДЕНЬНЕДЕЛИ(<Дата>)', hint: 'День недели (1–7)' },
			{ name: 'НЕДЕЛЯ', template: 'НЕДЕЛЯ(<Дата>)', hint: 'Номер недели в году' },
			{ name: 'ЧАС', template: 'ЧАС(<Дата>)', hint: 'Час (0–23)' },
			{ name: 'МИНУТА', template: 'МИНУТА(<Дата>)', hint: 'Минута (0–59)' },
			{ name: 'СЕКУНДА', template: 'СЕКУНДА(<Дата>)', hint: 'Секунда (0–59)' },
			{ name: 'НАЧАЛОПЕРИОДА', template: 'НАЧАЛОПЕРИОДА(<Дата>, МЕСЯЦ)', hint: 'Начало периода (ГОД, КВАРТАЛ, МЕСЯЦ, НЕДЕЛЯ, ДЕНЬ, ДЕКАДА, ПОЛУГОДИЕ, ЧАС, МИНУТА)' },
			{ name: 'КОНЕЦПЕРИОДА', template: 'КОНЕЦПЕРИОДА(<Дата>, МЕСЯЦ)', hint: 'Конец периода указанного вида' },
			{ name: 'ДОБАВИТЬКДАТЕ', template: 'ДОБАВИТЬКДАТЕ(<Дата>, ДЕНЬ, 1)', hint: 'Прибавляет указанное число периодов к дате' },
			{ name: 'РАЗНОСТЬДАТ', template: 'РАЗНОСТЬДАТ(<Дата1>, <Дата2>, ДЕНЬ)', hint: 'Разность между двумя датами в единицах периода' },
			{ name: 'ДАТАВРЕМЯ', template: 'ДАТАВРЕМЯ(2025, 1, 1)', hint: 'Литерал даты/времени: ДАТАВРЕМЯ(Год, Месяц, День[, Час, Мин, Сек])' },
		],
	},
	{
		id: 'strings',
		label: 'Работа со строками',
		items: [
			{ name: 'ПОДСТРОКА', template: 'ПОДСТРОКА(<Строка>, 1, 10)', hint: 'Извлекает подстроку с позиции (1-based) заданной длины' },
			{ name: 'СТРДЛИНА', template: 'СТРДЛИНА(<Строка>)', hint: 'Возвращает длину строки (8.3.16+)' },
			{ name: 'ВРЕГ', template: 'ВРЕГ(<Строка>)', hint: 'Преобразует строку в верхний регистр' },
			{ name: 'НРЕГ', template: 'НРЕГ(<Строка>)', hint: 'Преобразует строку в нижний регистр' },
			{ name: 'ЛЕВ', template: 'ЛЕВ(<Строка>, 5)', hint: 'Первые N символов слева (8.3.16+)' },
			{ name: 'ПРАВ', template: 'ПРАВ(<Строка>, 5)', hint: 'Последние N символов справа (8.3.16+)' },
			{ name: 'СОКРЛП', template: 'СОКРЛП(<Строка>)', hint: 'Удаляет ведущие и хвостовые пробелы (8.3.16+)' },
			{ name: 'СТРНАЙТИ', template: 'СТРНАЙТИ(<Строка>, "<Подстрока>")', hint: 'Позиция первого вхождения подстроки (8.3.16+)' },
			{ name: 'СТРЗАМЕНИТЬ', template: 'СТРЗАМЕНИТЬ(<Строка>, "<Что>", "<НаЧто>")', hint: 'Заменяет вхождения подстроки (8.3.16+)' },
			{ name: 'ПОДОБНО', template: '<Поле> ПОДОБНО "%<Текст>%"', hint: 'Проверка строки по шаблону (%, _, [...])' },
		],
	},
	{
		id: 'types',
		label: 'Работа с типами / ЕСТЬNULL / ВЫБОР / ВЫРАЗИТЬ',
		items: [
			{ name: 'ЕСТЬNULL', template: 'ЕСТЬNULL(<Выражение>, 0)', hint: 'Возвращает замену, если выражение равно NULL' },
			{ name: 'ВЫБОР', template: 'ВЫБОР\n\tКОГДА <Условие>\n\t\tТОГДА <Значение1>\n\tИНАЧЕ <Значение2>\nКОНЕЦ', hint: 'Условное выражение ВЫБОР КОГДА ... ТОГДА ... ИНАЧЕ ... КОНЕЦ' },
			{ name: 'ВЫРАЗИТЬ', template: 'ВЫРАЗИТЬ(<Выражение> КАК ЧИСЛО(15, 2))', hint: 'Приведение составного типа (ЧИСЛО, СТРОКА, БУЛЕВО, ДАТА, Справочник...)' },
			{ name: 'ТИП', template: 'ТИП(<Справочник.Имя>)', hint: 'Тип ссылки/примитива для сравнения с ТИПЗНАЧЕНИЯ()' },
			{ name: 'ТИПЗНАЧЕНИЯ', template: 'ТИПЗНАЧЕНИЯ(<Выражение>)', hint: 'Возвращает тип значения выражения' },
			{ name: 'ЗНАЧЕНИЕ', template: 'ЗНАЧЕНИЕ(<Перечисление.Имя.Элемент>)', hint: 'Предопределённое значение, перечисление или ПустаяСсылка' },
			{ name: 'ПРЕДСТАВЛЕНИЕ', template: 'ПРЕДСТАВЛЕНИЕ(<Выражение>)', hint: 'Строковое представление значения' },
			{ name: 'ПРЕДСТАВЛЕНИЕССЫЛКИ', template: 'ПРЕДСТАВЛЕНИЕССЫЛКИ(<Выражение>)', hint: 'Строковое представление ссылки' },
			{ name: 'ССЫЛКА', template: '<Поле> ССЫЛКА <Справочник.Имя>', hint: 'Проверка принадлежности ссылки к таблице' },
			{ name: 'ЕСТЬ NULL', template: '<Поле> ЕСТЬ NULL', hint: 'Проверка значения на NULL' },
			{ name: 'ЕСТЬ НЕ NULL', template: '<Поле> ЕСТЬ НЕ NULL', hint: 'Проверка значения на НЕ NULL' },
			{ name: 'МЕЖДУ', template: '<Поле> МЕЖДУ &Начало И &Конец', hint: 'Проверка вхождения значения в диапазон' },
			{ name: 'В ИЕРАРХИИ', template: '<Поле> В ИЕРАРХИИ (&СписокИлиГруппа)', hint: 'Проверка вхождения в иерархию справочника' },
		],
	},
	{
		id: 'math',
		label: 'Математические',
		items: [
			{ name: 'ОКР', template: 'ОКР(<Число>, 2)', hint: 'Округление числа до указанной точности (8.3.14+)' },
			{ name: 'ЦЕЛ', template: 'ЦЕЛ(<Число>)', hint: 'Целая часть числа (8.3.14+)' },
			{ name: 'ABS', template: 'ABS(<Число>)', hint: 'Модуль числа (8.3.14+)' },
			{ name: 'POW', template: 'POW(<Основание>, <Степень>)', hint: 'Возведение в степень (8.3.14+)' },
			{ name: 'SQRT', template: 'SQRT(<Число>)', hint: 'Квадратный корень (8.3.14+)' },
			{ name: 'LOG', template: 'LOG(<Число>)', hint: 'Натуральный логарифм' },
			{ name: 'LOG10', template: 'LOG10(<Число>)', hint: 'Десятичный логарифм' },
			{ name: 'EXP', template: 'EXP(<Число>)', hint: 'Экспонента e^x' },
			{ name: 'SIN', template: 'SIN(<Угол>)', hint: 'Синус угла в радианах' },
			{ name: 'COS', template: 'COS(<Угол>)', hint: 'Косинус угла в радианах' },
			{ name: 'TAN', template: 'TAN(<Угол>)', hint: 'Тангенс угла в радианах' },
		],
	},
];

export interface QuerySourceTableCandidate {
	readonly queryTable: string;
	readonly edtMainTable: string;
	readonly label: string;
}

export interface DynamicListQueryValidationResult {
	readonly errors: readonly string[];
	readonly warnings: readonly string[];
}

const QL_PREFIX_RU_TO_EDT: Readonly<Record<string, string>> = {
	Справочник: 'Catalog',
	Catalog: 'Catalog',
	Документ: 'Document',
	Document: 'Document',
	РегистрСведений: 'InformationRegister',
	InformationRegister: 'InformationRegister',
	РегистрНакопления: 'AccumulationRegister',
	AccumulationRegister: 'AccumulationRegister',
	РегистрБухгалтерии: 'AccountingRegister',
	AccountingRegister: 'AccountingRegister',
	РегистрРасчета: 'CalculationRegister',
	CalculationRegister: 'CalculationRegister',
	ПланВидовХарактеристик: 'ChartOfCharacteristicTypes',
	ChartOfCharacteristicTypes: 'ChartOfCharacteristicTypes',
	ПланСчетов: 'ChartOfAccounts',
	ChartOfAccounts: 'ChartOfAccounts',
	ПланВидовРасчета: 'ChartOfCalculationTypes',
	ChartOfCalculationTypes: 'ChartOfCalculationTypes',
	БизнесПроцесс: 'BusinessProcess',
	BusinessProcess: 'BusinessProcess',
	Задача: 'Task',
	Task: 'Task',
	ПланОбмена: 'ExchangePlan',
	ExchangePlan: 'ExchangePlan',
	ЖурналДокументов: 'DocumentJournal',
	DocumentJournal: 'DocumentJournal',
	КритерийОтбора: 'FilterCriterion',
	FilterCriterion: 'FilterCriterion',
	Перечисление: 'Enum',
	Enum: 'Enum',
};

const QL_PREFIX_EDT_TO_RU: Readonly<Record<string, string>> = {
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
	Enum: 'Перечисление',
};

const VIRTUAL_TABLE_SUFFIXES = new Set([
	'СрезПоследних',
	'SliceLast',
	'СрезПервых',
	'SliceFirst',
	'Остатки',
	'Balance',
	'Обороты',
	'Turnovers',
	'ОстаткиИОбороты',
	'BalanceAndTurnovers',
	'ДвиженияССубконто',
	'RecordsWithExtDimensions',
	'Субконто',
	'ExtDimensions',
	'База',
	'Base',
	'ДанныеГрафика',
	'ScheduleData',
	'ФактическийПериодДействия',
	'ActualActionPeriod',
]);

const AGGREGATE_RU: Readonly<Record<string, string>> = {
	SUM: 'СУММА',
	COUNT: 'КОЛИЧЕСТВО',
	MIN: 'МИНИМУМ',
	MAX: 'МАКСИМУМ',
	AVG: 'СРЕДНЕЕ',
};

const AGGREGATE_FN_BY_NAME: Readonly<Record<string, QueryFieldItem['aggregate']>> = {
	СУММА: 'SUM',
	SUM: 'SUM',
	КОЛИЧЕСТВО: 'COUNT',
	COUNT: 'COUNT',
	МИНИМУМ: 'MIN',
	MIN: 'MIN',
	МАКСИМУМ: 'MAX',
	MAX: 'MAX',
	СРЕДНЕЕ: 'AVG',
	AVG: 'AVG',
};

const REGISTERS_PREFIXES = new Set([
	'InformationRegister',
	'AccumulationRegister',
	'AccountingRegister',
	'CalculationRegister',
]);

/** Преобразует имя таблицы языка запросов 1С в формат `mainTable` EDT (например `Справочник.Товары` -> `Catalog.Товары`). */
export function queryTableNameToEdtMainTable(queryTable: string): string {
	const cleaned = String(queryTable || '')
		.trim()
		.replace(/\([\s\S]*\)$/, '')
		.trim();
	const parts = cleaned.split('.').filter(Boolean);
	if (parts.length < 2) {
		return '';
	}
	const edtPrefix = QL_PREFIX_RU_TO_EDT[parts[0]];
	if (!edtPrefix) {
		return '';
	}
	const objName = parts[1];
	const third = parts[2];
	if (!third) {
		return `${edtPrefix}.${objName}`;
	}
	if (VIRTUAL_TABLE_SUFFIXES.has(third)) {
		return REGISTERS_PREFIXES.has(edtPrefix) ? `${edtPrefix}.${objName}` : `${edtPrefix}.${objName}`;
	}
	// Табличная часть или точка таблицы изменений (.Изменения / .Changes)
	if (third === 'Изменения' || third === 'Changes') {
		return `${edtPrefix}.${objName}`;
	}
	return `${edtPrefix}.${objName}.${third}`;
}

/** Преобразует `edtMainTable` (`Catalog.Товары`) или имя таблицы QL в русское имя для отображения. */
export function formatQueryTableRuLabel(tableOrEdtPath: string): string {
	const cleaned = String(tableOrEdtPath || '')
		.trim()
		.replace(/^cfg:/, '')
		.replace(/\([\s\S]*\)$/, '')
		.trim();
	const parts = cleaned.split('.').filter(Boolean);
	if (parts.length < 2) {
		return cleaned;
	}
	const ru = QL_PREFIX_EDT_TO_RU[parts[0]] ?? parts[0];
	return [ru, ...parts.slice(1)].join('.');
}

function stripCommentsAndStringsForScan(sql: string, keepQuotedSpace = false): string {
	let out = '';
	let i = 0;
	while (i < sql.length) {
		if (sql[i] === '/' && sql[i + 1] === '/') {
			while (i < sql.length && sql[i] !== '\n') {
				out += ' ';
				i += 1;
			}
			continue;
		}
		if (sql[i] === '"') {
			out += keepQuotedSpace ? ' ' : '"';
			i += 1;
			while (i < sql.length) {
				if (sql[i] === '"') {
					if (sql[i + 1] === '"') {
						out += keepQuotedSpace ? '  ' : '""';
						i += 2;
						continue;
					}
					out += keepQuotedSpace ? ' ' : '"';
					i += 1;
					break;
				}
				out += keepQuotedSpace ? ' ' : sql[i];
				i += 1;
			}
			continue;
		}
		out += sql[i];
		i += 1;
	}
	return out;
}

/** Разбивает строку по верхнеуровневому разделителю (вне скобок и кавычек). */
function splitTopLevel(text: string, separatorRegex: RegExp): string[] {
	const parts: string[] = [];
	let current = '';
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	let i = 0;

	while (i < text.length) {
		const ch = text[i];
		if (ch === '"') {
			inString = !inString;
			current += ch;
			i += 1;
			continue;
		}
		if (!inString) {
			if (ch === '(') {
				depth += 1;
			} else if (ch === ')' && depth > 0) {
				depth -= 1;
			} else if (ch === '{') {
				braceDepth += 1;
			} else if (ch === '}' && braceDepth > 0) {
				braceDepth -= 1;
			} else if (depth === 0 && braceDepth === 0) {
				const rest = text.slice(i);
				const m = separatorRegex.exec(rest);
				if (m && m.index === 0) {
					if (current.trim()) {
						parts.push(current.trim());
					}
					current = '';
					i += m[0].length;
					continue;
				}
			}
		}
		current += ch;
		i += 1;
	}
	if (current.trim()) {
		parts.push(current.trim());
	}
	return parts;
}

/** Разбивает текст пакетного запроса 1С по верхнеуровневому `;` (игнорируя `;` в строках и комментариях). */
export function splitQueryBatches(queryText: string): string[] {
	const text = String(queryText || '');
	if (!text.trim()) {
		return [];
	}
	const rawBatches: string[] = [];
	let current = '';
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	let inComment = false;

	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (inComment) {
			current += ch;
			if (ch === '\n') {
				inComment = false;
			}
			continue;
		}
		if (inString) {
			current += ch;
			if (ch === '"') {
				if (text[i + 1] === '"') {
					current += '"';
					i += 1;
				} else {
					inString = false;
				}
			}
			continue;
		}
		if (ch === '/' && text[i + 1] === '/') {
			inComment = true;
			current += '//';
			i += 1;
			continue;
		}
		if (ch === '"') {
			inString = true;
			current += ch;
			continue;
		}
		if (ch === '(') {
			depth += 1;
		} else if (ch === ')' && depth > 0) {
			depth -= 1;
		} else if (ch === '{') {
			braceDepth += 1;
		} else if (ch === '}' && braceDepth > 0) {
			braceDepth -= 1;
		} else if (ch === ';' && depth === 0 && braceDepth === 0) {
			const normalized = normalizeBatchSegment(current);
			if (normalized) {
				rawBatches.push(normalized);
			}
			current = '';
			continue;
		}
		current += ch;
	}
	const tail = normalizeBatchSegment(current);
	if (tail) {
		rawBatches.push(tail);
	}
	return rawBatches;
}

function normalizeBatchSegment(segment: string): string {
	// Убираем чисто разделительные строки-линейки `////...`, но сохраняем содержательные комментарии
	const lines = segment.replace(/\r\n/g, '\n').split('\n');
	while (lines.length > 0 && /^\s*(?:\/{4,}\s*)?$/.test(lines[0])) {
		lines.shift();
	}
	while (lines.length > 0 && /^\s*(?:\/{4,}\s*)?$/.test(lines[lines.length - 1])) {
		lines.pop();
	}
	const trimmed = lines.join('\n').trim();
	if (!trimmed) {
		return '';
	}
	if (!stripCommentsAndStringsForScan(trimmed, false).trim()) {
		return '';
	}
	return trimmed;
}

/** Разбивает запрос по верхнеуровневым операторам ОБЪЕДИНИТЬ / ОБЪЕДИНИТЬ ВСЕ (UNION / UNION ALL). */
function splitTopLevelUnions(text: string): Array<{ all: boolean; text: string }> {
	const result: Array<{ all: boolean; text: string }> = [];
	const unionRe = /^(?:ОБЪЕДИНИТЬ(?:\s+ВСЕ)?|UNION(?:\s+ALL)?)(?![\p{L}\p{N}_])/iu;
	let current = '';
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	let nextAll = false;

	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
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
			} else if (ch === '{') {
				braceDepth += 1;
			} else if (ch === '}' && braceDepth > 0) {
				braceDepth -= 1;
			} else if (depth === 0 && braceDepth === 0) {
				const prevChar = i > 0 ? text[i - 1] : '';
				if (!prevChar || !/[\p{L}\p{N}_]/u.test(prevChar)) {
					const m = unionRe.exec(text.slice(i));
					if (m && m.index === 0) {
						result.push({ all: nextAll, text: current.trim() });
						nextAll = /\s+(?:ВСЕ|ALL)$/iu.test(m[0]);
						current = '';
						i += m[0].length - 1;
						continue;
					}
				}
			}
		}
		current += ch;
	}
	result.push({ all: nextAll, text: current.trim() });
	return result;
}

/** Отделяет хвостовые секции пакета (УПОРЯДОЧИТЬ ПО, АВТОУПОРЯДОЧИВАНИЕ, ИНДЕКСИРОВАТЬ ПО, ИТОГИ) от последнего UNION-оператора. */
function splitOuterTailFromUnionBranch(text: string): { core: string; tail: string } {
	const tailRe =
		/^(?:УПОРЯДОЧИТЬ\s+ПО|ORDER\s+BY|АВТОУПОРЯДОЧИВАНИЕ|AUTOORDER|ИНДЕКСИРОВАТЬ\s+ПО|INDEX\s+BY|ИТОГИ|TOTALS)(?![\p{L}\p{N}_])/iu;
	let depth = 0;
	let braceDepth = 0;
	let inString = false;

	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (inString) {
			continue;
		}
		if (ch === '(') {
			depth += 1;
		} else if (ch === ')' && depth > 0) {
			depth -= 1;
		} else if (ch === '{') {
			braceDepth += 1;
		} else if (ch === '}' && braceDepth > 0) {
			braceDepth -= 1;
		} else if (depth === 0 && braceDepth === 0) {
			const prevChar = i > 0 ? text[i - 1] : '';
			if (!prevChar || !/[\p{L}\p{N}_]/u.test(prevChar)) {
				const m = tailRe.exec(text.slice(i));
				if (m && m.index === 0) {
					return {
						core: text.slice(0, i).trim(),
						tail: text.slice(i).trim(),
					};
				}
			}
		}
	}
	return { core: text.trim(), tail: '' };
}

/** Находит верхнеуровневые секции последнего SELECT-запроса пакета. */
function splitLastSelectOperator(queryText: string): string {
	const cleaned = stripCommentsAndStringsForScan(queryText, false).trim();
	if (!cleaned) {
		return '';
	}
	const batchParts = splitTopLevel(cleaned, /^;/);
	for (let idx = batchParts.length - 1; idx >= 0; idx -= 1) {
		const candidate = batchParts[idx].trim();
		if (candidate && /(?<![\p{L}\p{N}_])(?:ВЫБРАТЬ|SELECT)(?![\p{L}\p{N}_])/iu.test(candidate)) {
			const unionParts = splitTopLevel(
				candidate,
				/^(?:ОБЪЕДИНИТЬ(?:\s+ВСЕ)?|UNION(?:\s+ALL)?)(?![\p{L}\p{N}_])/iu
			);
			return unionParts[unionParts.length - 1] ?? candidate;
		}
	}
	return cleaned;
}

interface QueryClauseSlices {
	readonly select: string;
	readonly into?: string;
	readonly from: string;
	readonly where: string;
	readonly groupBy: string;
	readonly having: string;
	readonly orderBy: string;
	readonly indexBy: string;
	readonly totals: string;
}

function sliceTopLevelClauses(operatorText: string): QueryClauseSlices {
	const clauseRe =
		/(?<![\p{L}\p{N}_])(ВЫБРАТЬ|SELECT|ПОМЕСТИТЬ|INTO|ИЗ|FROM|ГДЕ|WHERE|СГРУППИРОВАТЬ\s+ПО|GROUP\s+BY|ИМЕЮЩИЕ|HAVING|УПОРЯДОЧИТЬ\s+ПО|ORDER\s+BY|АВТОУПОРЯДОЧИВАНИЕ|AUTOORDER|ИНДЕКСИРОВАТЬ\s+ПО|INDEX\s+BY|ИТОГИ|TOTALS|ДЛЯ\s+ИЗМЕНЕНИЯ|FOR\s+UPDATE)(?![\p{L}\p{N}_])/giu;

	const markers: Array<{ kind: string; index: number; endIndex: number }> = [];
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	for (let i = 0; i < operatorText.length; i += 1) {
		const ch = operatorText[i];
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (inString) {
			continue;
		}
		if (ch === '(') {
			depth += 1;
			continue;
		}
		if (ch === ')' && depth > 0) {
			depth -= 1;
			continue;
		}
		if (ch === '{') {
			braceDepth += 1;
			continue;
		}
		if (ch === '}' && braceDepth > 0) {
			braceDepth -= 1;
			continue;
		}
		if (depth === 0 && braceDepth === 0) {
			clauseRe.lastIndex = i;
			const m = clauseRe.exec(operatorText);
			if (m && m.index === i) {
				const kw = m[1].toUpperCase().replace(/\s+/g, ' ');
				let kind = kw;
				if (kw === 'SELECT' || kw === 'ВЫБРАТЬ') {kind = 'SELECT';}
				else if (kw === 'INTO' || kw === 'ПОМЕСТИТЬ') {kind = 'INTO';}
				else if (kw === 'FROM' || kw === 'ИЗ') {kind = 'FROM';}
				else if (kw === 'WHERE' || kw === 'ГДЕ') {kind = 'WHERE';}
				else if (kw === 'GROUP BY' || kw === 'СГРУППИРОВАТЬ ПО') {kind = 'GROUP';}
				else if (kw === 'HAVING' || kw === 'ИМЕЮЩИЕ') {kind = 'HAVING';}
				else if (kw === 'ORDER BY' || kw === 'УПОРЯДОЧИТЬ ПО') {kind = 'ORDER';}
				else if (kw === 'INDEX BY' || kw === 'ИНДЕКСИРОВАТЬ ПО') {kind = 'INDEX';}
				else if (kw === 'TOTALS' || kw === 'ИТОГИ') {kind = 'TOTALS';}
				else {kind = 'OTHER';}
				markers.push({ kind, index: m.index, endIndex: m.index + m[0].length });
				i = m.index + m[0].length - 1;
			}
		}
	}

	const result: Record<string, string> = {};
	for (let idx = 0; idx < markers.length; idx += 1) {
		const cur = markers[idx];
		const nextStart = idx + 1 < markers.length ? markers[idx + 1].index : operatorText.length;
		const body = operatorText.slice(cur.endIndex, nextStart).trim();
		if (cur.kind !== 'OTHER' && result[cur.kind] === undefined) {
			result[cur.kind] = body;
		}
	}

	return {
		select: result.SELECT ?? '',
		into: result.INTO,
		from: result.FROM ?? '',
		where: result.WHERE ?? '',
		groupBy: result.GROUP ?? '',
		having: result.HAVING ?? '',
		orderBy: result.ORDER ?? '',
		indexBy: result.INDEX ?? '',
		totals: result.TOTALS ?? '',
	};
}

function parseTableSpec(spec: string): QueryTableItem | undefined {
	const cleaned = spec.trim();
	if (!cleaned || cleaned.startsWith('(')) {
		return undefined;
	}
	let body = cleaned;
	let alias = '';
	const aliasMatch = /(?<![\p{L}\p{N}_])(?:КАК|AS)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*$/iu.exec(body);
	if (aliasMatch) {
		alias = aliasMatch[1];
		body = body.slice(0, aliasMatch.index).trim();
	}
	let virtualParams: string | undefined;
	const parenIdx = body.indexOf('(');
	if (parenIdx !== -1 && body.endsWith(')')) {
		virtualParams = body.slice(parenIdx + 1, -1).trim();
		body = body.slice(0, parenIdx).trim();
	}
	if (!body) {
		return undefined;
	}
	const parts = body.split('.').filter(Boolean);
	const defaultAlias = parts[parts.length - 1] || 'Таблица';
	return {
		table: body,
		alias: alias || defaultAlias,
		...(virtualParams !== undefined ? { virtualParams } : {}),
	};
}

function parseFromAndJoins(fromText: string): { tables: QueryTableItem[]; joins: QueryJoinItem[] } {
	const tables: QueryTableItem[] = [];
	const joins: QueryJoinItem[] = [];
	if (!fromText.trim()) {
		return { tables, joins };
	}

	// Разбиваем верхнеуровневый FROM по запятым (декартово) или по JOIN-ключевым словам
	const joinSepRe =
		/(?<![\p{L}\p{N}_])((?:ЛЕВОЕ|LEFT|ПРАВОЕ|RIGHT|ПОЛНОЕ|FULL)(?:\s+(?:ВНЕШНЕЕ|OUTER))?\s+(?:СОЕДИНЕНИЕ|JOIN)|(?:ВНУТРЕННЕЕ|INNER)\s+(?:СОЕДИНЕНИЕ|JOIN)|СОЕДИНЕНИЕ|JOIN)(?![\p{L}\p{N}_])/giu;

	const tokens: Array<{ kind: 'BASE' | QueryJoinKind; text: string }> = [];
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	let lastCut = 0;
	let pendingKind: 'BASE' | QueryJoinKind = 'BASE';

	for (let i = 0; i < fromText.length; i += 1) {
		const ch = fromText[i];
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (inString) {
			continue;
		}
		if (ch === '(') {
			depth += 1;
			continue;
		}
		if (ch === ')' && depth > 0) {
			depth -= 1;
			continue;
		}
		if (ch === '{') {
			braceDepth += 1;
			continue;
		}
		if (ch === '}' && braceDepth > 0) {
			braceDepth -= 1;
			continue;
		}
		if (depth === 0 && braceDepth === 0) {
			joinSepRe.lastIndex = i;
			const jm = joinSepRe.exec(fromText);
			if (jm && jm.index === i) {
				const seg = fromText.slice(lastCut, jm.index).trim();
				if (seg) {
					tokens.push({ kind: pendingKind, text: seg });
				}
				const kw = jm[1].toUpperCase();
				if (kw.includes('ЛЕВОЕ') || kw.includes('LEFT')) {pendingKind = 'LEFT';}
				else if (kw.includes('ПРАВОЕ') || kw.includes('RIGHT')) {pendingKind = 'RIGHT';}
				else if (kw.includes('ПОЛНОЕ') || kw.includes('FULL')) {pendingKind = 'FULL';}
				else {pendingKind = 'INNER';}
				lastCut = jm.index + jm[0].length;
				i = lastCut - 1;
			}
		}
	}
	const tail = fromText.slice(lastCut).trim();
	if (tail) {
		tokens.push({ kind: pendingKind, text: tail });
	}

	const onRe = /(?<![\p{L}\p{N}_])(?:ПО|ON)(?![\p{L}\p{N}_])/iu;
	for (const tok of tokens) {
		if (tok.kind === 'BASE') {
			for (const basePart of splitTopLevel(tok.text, /^,/)) {
				const parsed = parseTableSpec(basePart);
				if (parsed) {
					tables.push(parsed);
				}
			}
			continue;
		}
		// Ищем ПО / ON на 0-м уровне скобок
		let onIdx = -1;
		let onLen = 0;
		let d = 0;
		let s = false;
		for (let i = 0; i < tok.text.length; i += 1) {
			const c = tok.text[i];
			if (c === '"') {
				s = !s;
				continue;
			}
			if (s) {continue;}
			if (c === '(') {d += 1;}
			else if (c === ')' && d > 0) {d -= 1;}
			else if (d === 0) {
				onRe.lastIndex = i;
				const m = onRe.exec(tok.text.slice(i));
				if (m && m.index === 0) {
					onIdx = i;
					onLen = m[0].length;
					break;
				}
			}
		}
		const tablePart = onIdx !== -1 ? tok.text.slice(0, onIdx).trim() : tok.text.trim();
		const condPart = onIdx !== -1 ? tok.text.slice(onIdx + onLen).trim() : '';
		const parsedTable = parseTableSpec(tablePart);
		if (parsedTable) {
			const leftAlias = tables[tables.length - 1]?.alias ?? '';
			tables.push(parsedTable);
			joins.push({
				leftTable: leftAlias,
				rightTable: parsedTable.alias,
				joinType: tok.kind,
				allLeft: tok.kind === 'LEFT' || tok.kind === 'FULL',
				allRight: tok.kind === 'RIGHT' || tok.kind === 'FULL',
				condition: condPart,
			});
		}
	}

	return { tables, joins };
}

function emptyQueryBuilderModel(): QueryBuilderModel {
	return {
		tables: [],
		fields: [],
		joins: [],
		groupByFields: [],
		conditions: [],
		orderBy: [],
		options: { distinct: false, allowed: false, autoOrder: false },
	};
}

function parseTotalsClause(totalsText: string): QueryTotalsSpec | undefined {
	const text = totalsText.trim();
	if (!text) {
		return undefined;
	}
	let poIdx = -1;
	let poLen = 0;
	let depth = 0;
	let braceDepth = 0;
	let inString = false;
	const poRe = /^(?:ПО|BY)(?![\p{L}\p{N}_])/iu;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (ch === '"') {
			inString = !inString;
			continue;
		}
		if (inString) {
			continue;
		}
		if (ch === '(') {
			depth += 1;
		} else if (ch === ')' && depth > 0) {
			depth -= 1;
		} else if (ch === '{') {
			braceDepth += 1;
		} else if (ch === '}' && braceDepth > 0) {
			braceDepth -= 1;
		} else if (depth === 0 && braceDepth === 0) {
			const prevChar = i > 0 ? text[i - 1] : '';
			if (!prevChar || !/[\p{L}\p{N}_]/u.test(prevChar)) {
				const m = poRe.exec(text.slice(i));
				if (m && m.index === 0) {
					poIdx = i;
					poLen = m[0].length;
					break;
				}
			}
		}
	}

	const aggPart = poIdx !== -1 ? text.slice(0, poIdx).trim() : text;
	const byPart = poIdx !== -1 ? text.slice(poIdx + poLen).trim() : '';

	const aggregates: QueryTotalsAggregateItem[] = [];
	if (aggPart) {
		for (const rawItem of splitTopLevel(aggPart, /^,/)) {
			let expr = rawItem.trim();
			if (!expr) {
				continue;
			}
			let alias = '';
			const aliasMatch = /(?<![\p{L}\p{N}_])(?:КАК|AS)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*$/iu.exec(expr);
			if (aliasMatch) {
				alias = aliasMatch[1];
				expr = expr.slice(0, aliasMatch.index).trim();
			}
			if (expr) {
				aggregates.push({ expression: expr, alias });
			}
		}
	}

	const byFields: string[] = [];
	let overall = false;
	if (byPart) {
		for (const rawBy of splitTopLevel(byPart, /^,/)) {
			const fld = rawBy.trim();
			if (!fld) {
				continue;
			}
			if (/^(?:ОБЩИЕ|OVERALL)$/iu.test(fld)) {
				overall = true;
			} else {
				byFields.push(fld);
			}
		}
	}

	if (aggregates.length === 0 && byFields.length === 0 && !overall) {
		return undefined;
	}
	return {
		aggregates,
		byFields,
		...(overall ? { overall: true } : {}),
	};
}

function parseSingleBatchToModel(batchText: string): QueryBuilderModel {
	const cleaned = stripCommentsAndStringsForScan(batchText, false).trim();
	if (!cleaned) {
		return emptyQueryBuilderModel();
	}

	const dropMatch = /^\s*(?:УНИЧТОЖИТЬ|DROP)(?![\p{L}\p{N}_])\s+([A-Za-zА-Яа-яЁё_#][A-Za-zА-Яа-яЁё0-9_.]*)\s*$/iu.exec(cleaned);
	if (dropMatch) {
		return {
			...emptyQueryBuilderModel(),
			destroyTempTableName: dropMatch[1].trim(),
		};
	}

	const unionParts = splitTopLevelUnions(cleaned);
	let opText = cleaned;
	let unions: QueryUnionItem[] | undefined;
	if (unionParts.length > 1) {
		const lastRaw = unionParts[unionParts.length - 1].text;
		const { core, tail } = splitOuterTailFromUnionBranch(lastRaw);
		opText = unionParts[0].text + (tail ? `\n${tail}` : '');
		unions = unionParts.slice(1).map((u, idx) => ({
			all: u.all,
			rawQuery: idx === unionParts.length - 2 ? core : u.text,
		}));
	}

	const clauses = sliceTopLevelClauses(opText);
	let selectBody = clauses.select;
	let distinct = false;
	let topCount: number | undefined;
	let allowed = false;

	// Модификаторы SELECT: РАЗЛИЧНЫЕ, ПЕРВЫЕ N, РАЗРЕШЕННЫЕ
	for (let pass = 0; pass < 4; pass += 1) {
		const mAllow = /^(?:РАЗРЕШЕННЫЕ|ALLOWED)(?![\p{L}\p{N}_])\s*/iu.exec(selectBody);
		if (mAllow) {
			allowed = true;
			selectBody = selectBody.slice(mAllow[0].length).trim();
			continue;
		}
		const mDist = /^(?:РАЗЛИЧНЫЕ|DISTINCT)(?![\p{L}\p{N}_])\s*/iu.exec(selectBody);
		if (mDist) {
			distinct = true;
			selectBody = selectBody.slice(mDist[0].length).trim();
			continue;
		}
		const mTop = /^(?:ПЕРВЫЕ|TOP)(?![\p{L}\p{N}_])\s+(\d+)\s*/iu.exec(selectBody);
		if (mTop) {
			topCount = Number(mTop[1]);
			selectBody = selectBody.slice(mTop[0].length).trim();
			continue;
		}
		break;
	}

	const fields: QueryFieldItem[] = [];
	for (const rawExpr of splitTopLevel(selectBody, /^,/)) {
		let expr = rawExpr.trim();
		if (!expr) {continue;}
		let alias = '';
		const aliasMatch = /(?<![\p{L}\p{N}_])(?:КАК|AS)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*$/iu.exec(expr);
		if (aliasMatch) {
			alias = aliasMatch[1];
			expr = expr.slice(0, aliasMatch.index).trim();
		}
		let aggregate: QueryFieldItem['aggregate'] = '';
		const aggMatch = /^([A-Za-zА-Яа-яЁё]+)\s*\(([\s\S]*)\)$/u.exec(expr);
		if (aggMatch) {
			const aggKey = AGGREGATE_FN_BY_NAME[aggMatch[1].toUpperCase()];
			if (aggKey) {
				aggregate = aggKey;
				expr = aggMatch[2].trim();
			}
		}
		if (!alias) {
			const cleanExpr = expr.replace(/\s+/g, '');
			const dotIdx = cleanExpr.lastIndexOf('.');
			const tail = dotIdx >= 0 ? cleanExpr.slice(dotIdx + 1) : cleanExpr;
			if (/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(tail)) {
				alias = tail;
			}
		}
		fields.push({ expression: expr, alias, ...(aggregate ? { aggregate } : {}) });
	}

	const { tables, joins } = parseFromAndJoins(clauses.from);

	const groupByFields = clauses.groupBy
		? splitTopLevel(clauses.groupBy, /^,/).map((s) => s.trim()).filter(Boolean)
		: [];

	const conditions: QueryConditionItem[] = [];
	if (clauses.where) {
		const condParts = splitTopLevel(clauses.where, /^(?:И|AND)(?![\p{L}\p{N}_])/iu);
		for (const cp of condParts) {
			const m = /^([A-Za-zА-Яа-яЁё0-9_.]+)\s*(=|<>|>=|<=|>|<|(?<![\p{L}\p{N}_])(?:ПОДОБНО|LIKE|В|IN|ЕСТЬ\s+NULL|IS\s+NULL|ЕСТЬ\s+НЕ\s+NULL|IS\s+NOT\s+NULL)(?![\p{L}\p{N}_]))\s*([\s\S]*)$/iu.exec(
				cp.trim()
			);
			if (m) {
				conditions.push({
					active: true,
					field: m[1].trim(),
					operator: m[2].trim().toUpperCase(),
					value: m[3].trim(),
				});
			} else {
				conditions.push({
					active: true,
					field: cp.trim(),
					operator: 'ПР',
					value: '',
					raw: cp.trim(),
				});
			}
		}
	}

	const orderBy: QueryOrderItem[] = [];
	if (clauses.orderBy) {
		for (const ordRaw of splitTopLevel(clauses.orderBy, /^,/)) {
			let dir: 'ASC' | 'DESC' = 'ASC';
			let fld = ordRaw.trim();
			const dirMatch = /(?<![\p{L}\p{N}_])(УБЫВ|DESC|ВОЗР|ASC)\s*$/iu.exec(fld);
			if (dirMatch) {
				const kw = dirMatch[1].toUpperCase();
				dir = kw === 'УБЫВ' || kw === 'DESC' ? 'DESC' : 'ASC';
				fld = fld.slice(0, dirMatch.index).trim();
			}
			if (fld) {
				orderBy.push({ field: fld, direction: dir });
			}
		}
	}

	const autoOrder = /(?<![\p{L}\p{N}_])(?:АВТОУПОРЯДОЧИВАНИЕ|AUTOORDER)(?![\p{L}\p{N}_])/iu.test(opText);
	const tempTableName = clauses.into?.trim().split(/\s+/)[0] || undefined;
	const indexByFields = clauses.indexBy.trim()
		? splitTopLevel(clauses.indexBy, /^,/).map((s) => s.trim()).filter(Boolean)
		: undefined;
	const totals = parseTotalsClause(clauses.totals);

	return {
		tables,
		fields,
		joins,
		groupByFields,
		conditions,
		orderBy,
		options: { distinct, ...(topCount !== undefined ? { topCount } : {}), allowed, autoOrder },
		...(tempTableName ? { tempTableName } : {}),
		...(indexByFields && indexByFields.length > 0 ? { indexByFields } : {}),
		...(totals ? { totals } : {}),
		...(unions && unions.length > 0 ? { unions } : {}),
	};
}

/** Разбирает текст запроса 1С в структурированную модель Конструктора запросов. */
export function parseQueryTextToModel(queryText: string): QueryBuilderModel {
	const batches = splitQueryBatches(queryText);
	if (batches.length === 0) {
		return emptyQueryBuilderModel();
	}
	if (batches.length === 1) {
		return parseSingleBatchToModel(batches[0]);
	}
	for (let idx = batches.length - 1; idx >= 0; idx -= 1) {
		if (/(?<![\p{L}\p{N}_])(?:ВЫБРАТЬ|SELECT)(?![\p{L}\p{N}_])/iu.test(batches[idx])) {
			return parseSingleBatchToModel(batches[idx]);
		}
	}
	return parseSingleBatchToModel(batches[batches.length - 1]);
}

/** Разбирает пакетный текст запроса 1С в массив моделей пакетов. */
export function parseQueryBatches(queryText: string): QueryBuilderModel[] {
	return splitQueryBatches(queryText).map(parseSingleBatchToModel);
}

/** Формирует чистый текст запроса 1С по модели Конструктора запросов. */
export function generateQueryText(model: QueryBuilderModel): string {
	if (model.destroyTempTableName?.trim()) {
		return `УНИЧТОЖИТЬ ${model.destroyTempTableName.trim()}`;
	}
	const hasUnions = Boolean(model.unions && model.unions.some((u) => u.rawQuery.trim()));
	if (model.tables.length === 0 && model.fields.length === 0 && !hasUnions) {
		return '';
	}
	const headMods: string[] = [];
	if (model.options.allowed) {headMods.push('РАЗРЕШЕННЫЕ');}
	if (model.options.distinct) {headMods.push('РАЗЛИЧНЫЕ');}
	if (model.options.topCount && model.options.topCount > 0) {
		headMods.push(`ПЕРВЫЕ ${Math.trunc(model.options.topCount)}`);
	}
	const selectHeader = headMods.length > 0 ? `ВЫБРАТЬ ${headMods.join(' ')}` : 'ВЫБРАТЬ';

	const selectLines =
		model.fields.length > 0
			? model.fields.map((f) => {
					const baseExpr = f.aggregate && AGGREGATE_RU[f.aggregate]
						? `${AGGREGATE_RU[f.aggregate]}(${f.expression})`
						: f.expression;
					const alias = f.alias.trim();
					return alias && !baseExpr.endsWith('.*') && baseExpr !== '*'
						? `\t${baseExpr} КАК ${alias}`
						: `\t${baseExpr}`;
				})
			: ['\t*'];

	const lines: string[] = [selectHeader, selectLines.join(',\n')];

	if (model.tempTableName?.trim()) {
		lines.push(`ПОМЕСТИТЬ ${model.tempTableName.trim()}`);
	}

	if (model.tables.length > 0) {
		lines.push('ИЗ');
		const joinsByRight = new Map<string, QueryJoinItem>();
		for (const j of model.joins) {
			if (j.rightTable) {
				joinsByRight.set(j.rightTable.toLowerCase(), j);
			}
		}
		const fromChunks: string[] = [];
		model.tables.forEach((t, idx) => {
			const vtSuffix = t.virtualParams !== undefined ? `(${t.virtualParams})` : '';
			const tableDecl = `${t.table}${vtSuffix} КАК ${t.alias}`;
			const joinInfo = idx > 0 ? joinsByRight.get(t.alias.toLowerCase()) : undefined;
			if (joinInfo) {
				const joinKw =
					joinInfo.joinType === 'INNER'
						? 'ВНУТРЕННЕЕ СОЕДИНЕНИЕ'
						: joinInfo.joinType === 'RIGHT'
							? 'ПРАВОЕ СОЕДИНЕНИЕ'
							: joinInfo.joinType === 'FULL'
								? 'ПОЛНОЕ СОЕДИНЕНИЕ'
								: 'ЛЕВОЕ СОЕДИНЕНИЕ';
				const cond = joinInfo.condition.trim() || 'ИСТИНА';
				fromChunks.push(`\t\t${joinKw} ${tableDecl}\n\t\tПО ${cond}`);
			} else if (idx === 0) {
				fromChunks.push(`\t${tableDecl}`);
			} else {
				// Если связь не задана явно — запятая в ИЗ (кроме явного JOIN)
				fromChunks[fromChunks.length - 1] += `,\n\t${tableDecl}`;
			}
		});
		lines.push(fromChunks.join('\n'));
	}

	const activeConds = model.conditions.filter((c) => c.active && (c.raw?.trim() || c.field.trim()));
	if (activeConds.length > 0) {
		lines.push('ГДЕ');
		const condLines = activeConds.map((c, idx) => {
			const prefix = idx === 0 ? '\t' : '\tИ ';
			if (c.raw?.trim()) {
				return `${prefix}${c.raw.trim()}`;
			}
			const op = c.operator.trim();
			const val = c.value.trim();
			return val ? `${prefix}${c.field.trim()} ${op} ${val}` : `${prefix}${c.field.trim()} ${op}`;
		});
		lines.push(condLines.join('\n'));
	}

	if (model.groupByFields.length > 0) {
		lines.push('СГРУППИРОВАТЬ ПО');
		lines.push(model.groupByFields.map((g) => `\t${g.trim()}`).join(',\n'));
	}

	for (const u of model.unions ?? []) {
		const body = u.rawQuery.trim();
		if (!body) {
			continue;
		}
		lines.push(u.all ? 'ОБЪЕДИНИТЬ ВСЕ' : 'ОБЪЕДИНИТЬ');
		lines.push(body);
	}

	if (model.orderBy.length > 0) {
		lines.push('УПОРЯДОЧИТЬ ПО');
		lines.push(
			model.orderBy
				.map((o) => `\t${o.field.trim()}${o.direction === 'DESC' ? ' УБЫВ' : ' ВОЗР'}`)
				.join(',\n')
		);
	}

	if (model.options.autoOrder) {
		lines.push('АВТОУПОРЯДОЧИВАНИЕ');
	}

	const indexFields = (model.indexByFields ?? []).map((f) => f.trim()).filter(Boolean);
	if (indexFields.length > 0) {
		lines.push('ИНДЕКСИРОВАТЬ ПО');
		lines.push(indexFields.map((f) => `\t${f}`).join(',\n'));
	}

	if (model.totals) {
		const aggs = model.totals.aggregates
			.map((a) => {
				const expr = a.expression.trim();
				const alias = a.alias.trim();
				if (!expr) {
					return '';
				}
				return alias ? `\t${expr} КАК ${alias}` : `\t${expr}`;
			})
			.filter(Boolean);
		const byParts: string[] = [];
		if (model.totals.overall) {
			byParts.push('\tОБЩИЕ');
		}
		for (const bf of model.totals.byFields) {
			const t = bf.trim();
			if (t) {
				byParts.push(`\t${t}`);
			}
		}
		if (aggs.length > 0 || byParts.length > 0) {
			lines.push('ИТОГИ');
			if (aggs.length > 0) {
				lines.push(aggs.join(',\n'));
			}
			if (byParts.length > 0) {
				lines.push('ПО');
				lines.push(byParts.join(',\n'));
			}
		}
	}

	return lines.join('\n');
}

/** Собирает текст пакетного запроса, разделяя пакеты стандартным разделителем 1С. */
export function generateQueryBatchesText(batches: readonly QueryBuilderModel[]): string {
	return batches
		.map((b) => generateQueryText(b).trim())
		.filter(Boolean)
		.join(';\n\n////////////////////////////////////////////////////////////////////////////////\n');
}

/**
 * Возвращает активные временные таблицы (созданные через ПОМЕСТИТЬ и ещё не уничтоженные через УНИЧТОЖИТЬ)
 * из предыдущих пакетов `[0 .. batchIndex - 1]` вместе с их выходными полями.
 */
export function collectTempTablesBeforeBatch(
	batches: readonly QueryBuilderModel[],
	batchIndex: number
): Array<{ name: string; fields: string[] }> {
	const limit = Math.max(0, Math.min(batchIndex, batches.length));
	const active = new Map<string, { name: string; fields: string[] }>();

	for (let i = 0; i < limit; i += 1) {
		const b = batches[i];
		const destroyName = b.destroyTempTableName?.trim();
		if (destroyName) {
			active.delete(destroyName.toLowerCase());
			continue;
		}
		const tempName = b.tempTableName?.trim();
		if (!tempName) {
			continue;
		}
		const fieldNames: string[] = [];
		const seenFields = new Set<string>();
		for (const f of b.fields) {
			const rawAlias = f.alias.trim();
			let candidate = rawAlias;
			if (!candidate) {
				const expr = f.expression.trim();
				if (expr === '*' || expr.endsWith('.*')) {
					continue;
				}
				const dotIdx = expr.lastIndexOf('.');
				candidate = dotIdx >= 0 ? expr.slice(dotIdx + 1).trim() : expr;
			}
			if (!candidate || !/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(candidate)) {
				continue;
			}
			if (!seenFields.has(candidate.toLowerCase())) {
				seenFields.add(candidate.toLowerCase());
				fieldNames.push(candidate);
			}
		}
		active.set(tempName.toLowerCase(), { name: tempName, fields: fieldNames });
	}

	return Array.from(active.values());
}

/**
 * Извлекает уникальные физические таблицы из `ИЗ`/`СОЕДИНЕНИЕ` последнего оператора запроса
 * для выпадающего списка «Основная таблица» в окне настройки динамического списка.
 */
export function extractQuerySourceTables(queryText: string): QuerySourceTableCandidate[] {
	const parsed = parseQueryTextToModel(queryText);
	const out: QuerySourceTableCandidate[] = [];
	const seen = new Set<string>();
	for (const t of parsed.tables) {
		const edtMainTable = queryTableNameToEdtMainTable(t.table);
		if (!edtMainTable || seen.has(edtMainTable.toLowerCase())) {
			continue;
		}
		seen.add(edtMainTable.toLowerCase());
		out.push({
			queryTable: t.table,
			edtMainTable,
			label: formatQueryTableRuLabel(edtMainTable),
		});
	}
	return out;
}

/** Извлекает уникальные имена параметров (`&ИмяПараметра`) из текста запроса 1С. */
export function extractQueryParameters(queryText: string): string[] {
	const masked = stripCommentsAndStringsForScan(queryText, true);
	const seen = new Set<string>();
	const params: string[] = [];
	for (const m of masked.matchAll(/&([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)/g)) {
		const name = m[1];
		if (!seen.has(name.toLowerCase())) {
			seen.add(name.toLowerCase());
			params.push(name);
		}
	}
	return params;
}

/**
 * Валидация настроек динамического списка при нажатии ОК по правилам 1C:EDT.
 * Важно: пустая `Основная таблица` при заполненном произвольном запросе полностью допустима!
 */
export function validateDynamicListQuery(input: {
	readonly queryText?: string;
	readonly mainTable?: string;
	readonly customQuery?: boolean;
	readonly keyType?: DynamicListKeyTypeValue;
	readonly keyField?: readonly string[];
}): DynamicListQueryValidationResult {
	const errors: string[] = [];
	const warnings: string[] = [];
	const queryText = (input.queryText ?? '').trim();
	const mainTable = (input.mainTable ?? '').trim();
	const customQuery = input.customQuery ?? Boolean(queryText);
	const keyType = input.keyType ?? 'Auto';
	const keyFields = (input.keyField ?? []).map((s) => s.trim()).filter(Boolean);

	if (customQuery && !queryText && !mainTable) {
		warnings.push('Не задан текст произвольного запроса и не выбрана основная таблица.');
	}

	if (mainTable && queryText) {
		const op = splitLastSelectOperator(queryText);
		const clauses = sliceTopLevelClauses(op);
		if (clauses.orderBy.trim()) {
			errors.push(
				'Запрос динамического списка с заданной основной таблицей не может содержать секцию УПОРЯДОЧИТЬ ПО.'
			);
		}
	}

	if (!mainTable) {
		if (keyType === 'RowNumber' && keyFields.length > 0) {
			errors.push('При виде ключа «Номер строки» поля ключа не задаются.');
		}
		if (keyType === 'FieldValue' && keyFields.length !== 1) {
			errors.push('При виде ключа «Значение поля» должно быть указано ровно одно поле ключа.');
		}
		if (keyType === 'RowKey' && keyFields.length === 0) {
			errors.push('При виде ключа «Ключ строки» необходимо указать хотя бы одно поле ключа.');
		}
	}

	return { errors, warnings };
}
