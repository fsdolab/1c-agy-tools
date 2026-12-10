/**
 * Чистый инспектор значений отладчика 1С (без зависимости от vscode):
 * классификация коллекций 1С, нормализация в табличную модель, экспорт и
 * извлечение BSL-идентификатора под курсором.
 *
 * @module debugValueInspector
 */

/** Минимальное представление переменной DAP. */
export interface DapVariableLike {
	name: string;
	value: string;
	type?: string;
	variablesReference: number;
	evaluateName?: string;
	indexedVariables?: number;
	namedVariables?: number;
}

/** Дочерний элемент для key-value коллекций с опциональными вложенными парами (Соответствие). */
export interface DapKeyValueChild extends DapVariableLike {
	children?: readonly DapVariableLike[];
}

/** Входная строка для ТаблицыЗначений / ДереваЗначений с дочерними колонками. */
export interface DapTableRowInput {
	name: string;
	value?: string;
	variablesReference?: number;
	evaluateName?: string;
	columns: readonly DapVariableLike[];
}

/** Распознанный вид значения 1С для инспектора. */
export type InspectedCollectionKind =
	| 'ValueTable'
	| 'ValueTree'
	| 'Structure'
	| 'Map'
	| 'Array'
	| 'ValueList'
	| 'TempTablesManager'
	| 'Object'
	| 'Scalar';

/** Строка нормализованной таблицы инспектора. */
export interface InspectedTableRow {
	key: string;
	cells: Record<string, string>;
	childVariablesReference?: number;
	evaluateName?: string;
}

/** Табличная модель значения отладчика для отображения и экспорта. */
export interface InspectedTableModel {
	kind: InspectedCollectionKind;
	expression: string;
	type: string;
	summary: string;
	columns: string[];
	rows: InspectedTableRow[];
	totalHint?: number;
	truncated: boolean;
}

const PRIMITIVE_TYPES = new Set([
	'строка',
	'string',
	'число',
	'number',
	'булево',
	'boolean',
	'дата',
	'date',
	'неопределено',
	'undefined',
	'null',
]);

const COLLECTION_PATTERNS: ReadonlyArray<{ kind: InspectedCollectionKind; pattern: RegExp }> = [
	{ kind: 'ValueTable', pattern: /^(?:таблицазначений|valuetable)$/i },
	{ kind: 'ValueTree', pattern: /^(?:деревозначений|valuetree)$/i },
	{ kind: 'Structure', pattern: /^(?:(?:фиксированная)?структура|(?:fixed)?structure)$/i },
	{ kind: 'Map', pattern: /^(?:(?:фиксированное)?соответствие|(?:fixed)?map)$/i },
	{ kind: 'Array', pattern: /^(?:(?:фиксированный)?массив|(?:fixed)?array)$/i },
	{ kind: 'ValueList', pattern: /^(?:списокзначений|valuelist)$/i },
	{ kind: 'TempTablesManager', pattern: /^(?:менеджервременныхтаблиц|temptablesmanager)$/i },
];

/**
 * Убирает из строки типа/сводки хвост вида ` (10)` или ` [10]` для сопоставления имени типа.
 */
function normalizeTypeToken(raw: string | undefined): string {
	if (!raw) {
		return '';
	}
	return raw
		.trim()
		.replace(/\s*(?:\([^)]*\)|\[[^\]]*\])\s*$/, '')
		.trim();
}

function matchCollectionKind(token: string): InspectedCollectionKind | undefined {
	if (!token) {
		return undefined;
	}
	for (const entry of COLLECTION_PATTERNS) {
		if (entry.pattern.test(token)) {
			return entry.kind;
		}
	}
	return undefined;
}

/**
 * Классифицирует значение 1С по имени типа, превью значения и наличию дочерних элементов.
 */
export function classifyOnecValueKind(
	typeName: string | undefined,
	valuePreview: string | undefined,
	hasChildren: boolean
): InspectedCollectionKind {
	const typeToken = normalizeTypeToken(typeName);
	if (typeToken) {
		const byType = matchCollectionKind(typeToken);
		if (byType) {
			return byType;
		}
		if (PRIMITIVE_TYPES.has(typeToken.toLowerCase()) && !hasChildren) {
			return 'Scalar';
		}
	} else {
		const previewToken = normalizeTypeToken(valuePreview);
		const byPreview = matchCollectionKind(previewToken);
		if (byPreview) {
			return byPreview;
		}
	}

	return hasChildren ? 'Object' : 'Scalar';
}

function isMapKeyProperty(name: string): boolean {
	return /^(?:ключ|key)$/i.test(name.trim());
}

function isMapValueProperty(name: string): boolean {
	return /^(?:значение|value)$/i.test(name.trim());
}

/**
 * Строит табличную модель для key-value коллекций (`Structure`, `Map`, `Object`).
 * Для `Map` поддерживает элементы вида `{ Ключ, Значение }` во вложенных `children`.
 */
export function buildKeyValueTable(
	expression: string,
	type: string,
	summary: string,
	children: readonly DapKeyValueChild[],
	kind: InspectedCollectionKind = 'Structure',
	maxRows = 200,
	totalHint?: number
): InspectedTableModel {
	const keyCol = kind === 'Map' ? 'Ключ' : 'Свойство';
	const columns = [keyCol, 'Значение', 'Тип'];
	const limit = Math.max(0, maxRows);
	const sliced = children.slice(0, limit);
	const rows: InspectedTableRow[] = [];

	for (let i = 0; i < sliced.length; i += 1) {
		const child = sliced[i];
		let displayKey = child.name;
		let displayValue = child.value;
		let displayType = child.type ?? '';
		let childRef = child.variablesReference > 0 ? child.variablesReference : undefined;
		let evalName = child.evaluateName;

		if (kind === 'Map' && Array.isArray(child.children) && child.children.length > 0) {
			const keyProp = child.children.find((item) => isMapKeyProperty(item.name));
			const valueProp = child.children.find((item) => isMapValueProperty(item.name));
			if (keyProp || valueProp) {
				displayKey = keyProp?.value ?? child.name;
				displayValue = valueProp?.value ?? child.value;
				displayType = valueProp?.type ?? child.type ?? '';
				if (valueProp) {
					childRef = valueProp.variablesReference > 0 ? valueProp.variablesReference : undefined;
					evalName = valueProp.evaluateName ?? evalName;
				}
			}
		}

		rows.push({
			key: String(i),
			cells: {
				[keyCol]: displayKey,
				'Значение': displayValue,
				'Тип': displayType,
			},
			...(childRef !== undefined ? { childVariablesReference: childRef } : {}),
			...(evalName !== undefined ? { evaluateName: evalName } : {}),
		});
	}

	const effectiveTotal = totalHint ?? (children.length > sliced.length ? children.length : undefined);
	const truncated = children.length > sliced.length || (totalHint !== undefined && totalHint > sliced.length);

	return {
		kind,
		expression,
		type,
		summary,
		columns,
		rows,
		...(effectiveTotal !== undefined ? { totalHint: effectiveTotal } : {}),
		truncated,
	};
}

/**
 * Строит табличную модель для индексированных коллекций (`Array`, `ValueList`, список таблиц `TempTablesManager`).
 */
export function buildIndexedTable(
	expression: string,
	type: string,
	summary: string,
	children: readonly DapVariableLike[],
	kind: InspectedCollectionKind = 'Array',
	maxRows = 200,
	totalHint?: number
): InspectedTableModel {
	const columns = ['Индекс', 'Значение', 'Тип'];
	const limit = Math.max(0, maxRows);
	const sliced = children.slice(0, limit);
	const rows: InspectedTableRow[] = sliced.map((child, index) => {
		const idxLabel = child.name || `[${index}]`;
		return {
			key: String(index),
			cells: {
				'Индекс': idxLabel,
				'Значение': child.value,
				'Тип': child.type ?? '',
			},
			...(child.variablesReference > 0 ? { childVariablesReference: child.variablesReference } : {}),
			...(child.evaluateName !== undefined ? { evaluateName: child.evaluateName } : {}),
		};
	});

	const effectiveTotal = totalHint ?? (children.length > sliced.length ? children.length : undefined);
	const truncated = children.length > sliced.length || (totalHint !== undefined && totalHint > sliced.length);

	return {
		kind,
		expression,
		type,
		summary,
		columns,
		rows,
		...(effectiveTotal !== undefined ? { totalHint: effectiveTotal } : {}),
		truncated,
	};
}

/**
 * Строит матрицу `InspectedTableModel` для `ТаблицаЗначений` / `ДеревоЗначений`
 * по строкам и их дочерним колонкам (собирая все имена колонок в порядке появления).
 */
export function buildValueTableFromRows(
	expression: string,
	type: string,
	summary: string,
	rowEntries: readonly DapTableRowInput[],
	maxRows = 200,
	kind: InspectedCollectionKind = 'ValueTable',
	totalHint?: number
): InspectedTableModel {
	const limit = Math.max(0, maxRows);
	const sliced = rowEntries.slice(0, limit);
	const columnSet = new Set<string>();
	let hasAnyColumn = false;

	for (const entry of sliced) {
		for (const col of entry.columns) {
			hasAnyColumn = true;
			columnSet.add(col.name);
		}
	}

	const columns = hasAnyColumn
		? [...columnSet]
		: sliced.some((entry) => entry.value !== undefined)
			? ['Значение']
			: [];

	const rows: InspectedTableRow[] = sliced.map((entry, index) => {
		const cells: Record<string, string> = {};
		if (hasAnyColumn) {
			const byCol = new Map<string, string>();
			for (const col of entry.columns) {
				if (!byCol.has(col.name)) {
					byCol.set(col.name, col.value);
				}
			}
			for (const colName of columns) {
				cells[colName] = byCol.get(colName) ?? '';
			}
		} else if (columns.length === 1) {
			cells['Значение'] = entry.value ?? '';
		}

		return {
			key: entry.name || String(index),
			cells,
			...(entry.variablesReference !== undefined && entry.variablesReference > 0
				? { childVariablesReference: entry.variablesReference }
				: {}),
			...(entry.evaluateName !== undefined ? { evaluateName: entry.evaluateName } : {}),
		};
	});

	const effectiveTotal = totalHint ?? (rowEntries.length > sliced.length ? rowEntries.length : undefined);
	const truncated = rowEntries.length > sliced.length || (totalHint !== undefined && totalHint > sliced.length);

	return {
		kind,
		expression,
		type,
		summary,
		columns,
		rows,
		...(effectiveTotal !== undefined ? { totalHint: effectiveTotal } : {}),
		truncated,
	};
}

function escapeCsvCell(value: string): string {
	if (value.includes(';') || value.includes('"') || value.includes('\n') || value.includes('\r')) {
		return `"${value.replaceAll('"', '""')}"`;
	}
	return value;
}

/**
 * Экспортирует табличную модель в CSV с разделителем `;` и экранированием по RFC 4180.
 */
export function exportInspectedTableToCsv(model: InspectedTableModel): string {
	if (model.columns.length === 0) {
		return escapeCsvCell(model.summary);
	}
	const lines: string[] = [model.columns.map(escapeCsvCell).join(';')];
	for (const row of model.rows) {
		const line = model.columns.map((col) => escapeCsvCell(row.cells[col] ?? '')).join(';');
		lines.push(line);
	}
	return lines.join('\n');
}

/**
 * Экспортирует табличную модель в JSON-массив объектов по строкам.
 */
export function exportInspectedTableToJson(model: InspectedTableModel): string {
	const items = model.rows.map((row) => {
		const record: Record<string, string> = {};
		for (const col of model.columns) {
			record[col] = row.cells[col] ?? '';
		}
		return record;
	});
	return JSON.stringify(items, null, 2);
}

function escapeMarkdownCell(value: string): string {
	return value.replaceAll('|', '\\|').replace(/\r\n|\r|\n/g, '<br>');
}

/**
 * Экспортирует табличную модель в валидную GFM-таблицу Markdown с экранированием `|` и переносов строк.
 */
export function exportInspectedTableToMarkdown(model: InspectedTableModel): string {
	if (model.columns.length === 0) {
		return escapeMarkdownCell(model.summary);
	}
	const header = `| ${model.columns.map(escapeMarkdownCell).join(' | ')} |`;
	const separator = `| ${model.columns.map(() => '---').join(' | ')} |`;
	const body = model.rows.map(
		(row) => `| ${model.columns.map((col) => escapeMarkdownCell(row.cells[col] ?? '')).join(' | ')} |`
	);
	return [header, separator, ...body].join('\n');
}

const IDENT_CHAR_RE = /[A-Za-zА-Яа-яЁё0-9_]/;
const IDENT_SEGMENT_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;

/**
 * Извлекает BSL-идентификатор или цепочку через точку (например, `Запрос.МенеджерВременныхТаблиц`
 * или `ТЗ`) под позицией курсора в строке редактора.
 */
export function extractIdentifierAtPosition(lineText: string, charIndex: number): string | undefined {
	if (!lineText) {
		return undefined;
	}
	let pos = Math.max(0, Math.min(charIndex, lineText.length));
	if (pos === lineText.length || !IDENT_CHAR_RE.test(lineText[pos])) {
		if (pos > 0 && IDENT_CHAR_RE.test(lineText[pos - 1])) {
			pos -= 1;
		} else {
			return undefined;
		}
	}

	let end = pos;
	while (end + 1 < lineText.length && IDENT_CHAR_RE.test(lineText[end + 1])) {
		end += 1;
	}

	let start = pos;
	while (start > 0) {
		const prev = lineText[start - 1];
		if (IDENT_CHAR_RE.test(prev)) {
			start -= 1;
			continue;
		}
		if (prev === '.' && start >= 2 && IDENT_CHAR_RE.test(lineText[start - 2])) {
			start -= 1;
			continue;
		}
		break;
	}

	const candidate = lineText.slice(start, end + 1);
	if (!candidate || candidate.startsWith('.') || candidate.endsWith('.')) {
		return undefined;
	}
	const segments = candidate.split('.');
	if (segments.some((seg) => !IDENT_SEGMENT_RE.test(seg))) {
		return undefined;
	}
	return candidate;
}
