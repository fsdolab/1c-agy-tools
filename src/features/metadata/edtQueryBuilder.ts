/**
 * Модель, генератор и парсер запросов 1С для встроенного Конструктора запросов
 * и настройки динамического списка (Clean-Room по `DynamicListAttributeService.java`,
 * `DynamicListQueryDialog.java`, `QueryWizardControl.java` 1C:EDT 2026.2.2).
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

export interface QueryBuilderModel {
	readonly tables: readonly QueryTableItem[];
	readonly fields: readonly QueryFieldItem[];
	readonly joins: readonly QueryJoinItem[];
	readonly groupByFields: readonly string[];
	readonly conditions: readonly QueryConditionItem[];
	readonly orderBy: readonly QueryOrderItem[];
	readonly options: QueryBuilderOptions;
}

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
}

function sliceTopLevelClauses(operatorText: string): QueryClauseSlices {
	const clauseRe =
		/(?<![\p{L}\p{N}_])(ВЫБРАТЬ|SELECT|ПОМЕСТИТЬ|INTO|ИЗ|FROM|ГДЕ|WHERE|СГРУППИРОВАТЬ\s+ПО|GROUP\s+BY|ИМЕЮЩИЕ|HAVING|УПОРЯДОЧИТЬ\s+ПО|ORDER\s+BY|АВТОУПОРЯДОЧИВАНИЕ|AUTOORDER|ИТОГИ|TOTALS|ДЛЯ\s+ИЗМЕНЕНИЯ|FOR\s+UPDATE)(?![\p{L}\p{N}_])/giu;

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

/** Разбирает текст запроса 1С в структурированную модель Конструктора запросов. */
export function parseQueryTextToModel(queryText: string): QueryBuilderModel {
	const opText = splitLastSelectOperator(queryText);
	if (!opText) {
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

	return {
		tables,
		fields,
		joins,
		groupByFields,
		conditions,
		orderBy,
		options: { distinct, ...(topCount !== undefined ? { topCount } : {}), allowed, autoOrder },
	};
}

/** Формирует чистый текст запроса 1С по модели Конструктора запросов. */
export function generateQueryText(model: QueryBuilderModel): string {
	if (model.tables.length === 0 && model.fields.length === 0) {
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

	return lines.join('\n');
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
 * Валидация настроек динамического списка при нажатии ОК
 * в точности по правилам `DynamicListQueryDialog.okPressed` (1C:EDT 2026.2.2).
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
