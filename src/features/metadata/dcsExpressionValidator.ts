/**
 * Быстрая локальная валидация выражений и запросов СКД (DCS) на базе грамматик
 * `Expressions.xtext` и `QlDcs.xtext` (1C:EDT 2026.2, Clean-Room).
 *
 * Позволяет мгновенно отловить синтаксические ошибки до запуска `md-sparrow`.
 * @module dcsExpressionValidator
 */

export interface DcsValidationResult {
	readonly ok: boolean;
	readonly error?: string;
}

const VALID: DcsValidationResult = { ok: true };

function fail(error: string): DcsValidationResult {
	return { ok: false, error };
}

interface Token {
	readonly kind: 'word' | 'string' | 'number' | 'punct' | 'param';
	readonly value: string;
}

/** Токенизатор выражений и запросов СКД: строки `"..."`, `[...]`, `&Параметр`, слова, числа, скобки. */
function tokenize(input: string, allowLineComments: boolean): { tokens: Token[]; error?: string } {
	const tokens: Token[] = [];
	let i = 0;
	const n = input.length;

	while (i < n) {
		const ch = input[i];
		if (/\s/.test(ch)) {
			i += 1;
			continue;
		}
		if (allowLineComments && ch === '/' && input[i + 1] === '/') {
			while (i < n && input[i] !== '\n') {
				i += 1;
			}
			continue;
		}
		if (ch === '"') {
			let j = i + 1;
			let closed = false;
			while (j < n) {
				if (input[j] === '"') {
					if (input[j + 1] === '"') {
						j += 2;
						continue;
					}
					closed = true;
					j += 1;
					break;
				}
				j += 1;
			}
			if (!closed) {
				return { tokens, error: 'Незакрытый строковый литерал `"`.' };
			}
			tokens.push({ kind: 'string', value: input.slice(i, j) });
			i = j;
			continue;
		}
		if (ch === '[') {
			const end = input.indexOf(']', i + 1);
			if (end === -1) {
				return { tokens, error: 'Незакрытая квадратная скобка `[`.' };
			}
			tokens.push({ kind: 'word', value: input.slice(i, end + 1) });
			i = end + 1;
			continue;
		}
		if (ch === '&') {
			let j = i + 1;
			while (j < n && /[A-Za-zА-Яа-яЁё0-9_.]/.test(input[j])) {
				j += 1;
			}
			if (j === i + 1) {
				return { tokens, error: 'Ожидалось имя параметра после `&`.' };
			}
			tokens.push({ kind: 'param', value: input.slice(i, j) });
			i = j;
			continue;
		}
		if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
			let j = i;
			while (j < n && /[0-9.]/.test(input[j])) {
				j += 1;
			}
			tokens.push({ kind: 'number', value: input.slice(i, j) });
			i = j;
			continue;
		}
		if (/[A-Za-zА-Яа-яЁё_]/.test(ch)) {
			let j = i + 1;
			while (j < n && /[A-Za-zА-Яа-яЁё0-9_]/.test(input[j])) {
				j += 1;
			}
			tokens.push({ kind: 'word', value: input.slice(i, j) });
			i = j;
			continue;
		}
		tokens.push({ kind: 'punct', value: ch });
		i += 1;
	}
	return { tokens };
}

function checkBalancedPairs(tokens: readonly Token[], allowBraces: boolean): string | undefined {
	let parens = 0;
	let braces = 0;
	const caseStack: { hasWhen: boolean; hasThen: boolean }[] = [];

	for (const tok of tokens) {
		if (tok.kind === 'punct') {
			if (tok.value === '(') {
				parens += 1;
			} else if (tok.value === ')') {
				parens -= 1;
				if (parens < 0) {
					return 'Лишняя закрывающая скобка `)`.';
				}
			} else if (allowBraces && tok.value === '{') {
				braces += 1;
			} else if (allowBraces && tok.value === '}') {
				braces -= 1;
				if (braces < 0) {
					return 'Лишняя закрывающая фигурная скобка `}`.';
				}
			}
			continue;
		}
		if (tok.kind !== 'word') {
			continue;
		}
		const upper = tok.value.toUpperCase();
		if (upper === 'ВЫБОР' || upper === 'CASE') {
			caseStack.push({ hasWhen: false, hasThen: false });
		} else if (upper === 'КОГДА' || upper === 'WHEN') {
			const top = caseStack[caseStack.length - 1];
			if (!top) {
				return 'Ключевое слово `Когда` / `When` вне блока `Выбор` / `Case`.';
			}
			top.hasWhen = true;
		} else if (upper === 'ТОГДА' || upper === 'THEN') {
			const top = caseStack[caseStack.length - 1];
			if (!top || !top.hasWhen) {
				return 'Ключевое слово `Тогда` / `Then` без предшествующего `Когда` / `When`.';
			}
			top.hasThen = true;
		} else if (upper === 'КОНЕЦ' || upper === 'END') {
			const top = caseStack.pop();
			if (!top) {
				return 'Лишнее ключевое слово `Конец` / `End` без `Выбор` / `Case`.';
			}
			if (!top.hasWhen || !top.hasThen) {
				return 'В конструкции `Выбор ... Конец` отсутствует ветка `Когда ... Тогда`.';
			}
		}
	}

	if (parens > 0) {
		return 'Не закрыта круглая скобка `(`.';
	}
	if (braces > 0) {
		return 'Не закрыта фигурная скобка `{` секции СКД.';
	}
	if (caseStack.length > 0) {
		return 'Не закрыта конструкция `Выбор ... Конец` (`Case ... End`).';
	}
	return undefined;
}

/**
 * Проверяет синтаксис выражения вычисляемого/итогового поля СКД (`Expressions.xtext`).
 */
export function validateDcsExpression(expression: string): DcsValidationResult {
	if (!expression.trim()) {
		return fail('Выражение СКД не может быть пустым.');
	}
	const { tokens, error } = tokenize(expression, false);
	if (error) {
		return fail(error);
	}
	const balanceError = checkBalancedPairs(tokens, false);
	if (balanceError) {
		return fail(balanceError);
	}

	for (let i = 0; i < tokens.length; i += 1) {
		const tok = tokens[i];
		if (tok.kind !== 'word') {
			continue;
		}
		const upper = tok.value.toUpperCase();
		if ((upper === 'ДАТАВРЕМЯ' || upper === 'DATETIME') && tokens[i + 1]?.value === '(') {
			let argCount = 0;
			let depth = 0;
			let hasContent = false;
			for (let j = i + 1; j < tokens.length; j += 1) {
				const t = tokens[j];
				if (t.value === '(') {
					depth += 1;
				} else if (t.value === ')') {
					depth -= 1;
					if (depth === 0) {
						if (hasContent) {
							argCount += 1;
						}
						break;
					}
				} else if (depth === 1 && t.value === ',') {
					argCount += 1;
					hasContent = false;
				} else if (depth === 1) {
					hasContent = true;
				}
			}
			if (argCount !== 3 && argCount !== 6) {
				return fail('Функция `ДатаВремя(...)` принимает 3 (год, месяц, день) или 6 аргументов.');
			}
		}
	}
	return VALID;
}

/**
 * Проверяет базовый синтаксис запроса СКД (`QlDcs.xtext`), включая `{...}`-секции и `ПЕРВЫЕ <N>`.
 */
export function validateDcsQuery(query: string): DcsValidationResult {
	if (!query.trim()) {
		return fail('Текст запроса СКД не может быть пустым.');
	}
	const { tokens, error } = tokenize(query, true);
	if (error) {
		return fail(error);
	}
	const balanceError = checkBalancedPairs(tokens, true);
	if (balanceError) {
		return fail(balanceError);
	}

	for (let i = 0; i < tokens.length - 1; i += 1) {
		const tok = tokens[i];
		if (tok.kind !== 'word') {
			continue;
		}
		const upper = tok.value.toUpperCase();
		if (upper === 'ПЕРВЫЕ' || upper === 'TOP') {
			const next = tokens[i + 1];
			if (next.kind === 'param') {
				return fail('После `ПЕРВЫЕ` / `TOP` должна идти числовая константа, а не параметр `&...`.');
			}
		}
	}
	return VALID;
}
