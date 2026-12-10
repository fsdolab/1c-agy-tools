/**
 * Чистые функции формирования и форматирования снимка состояния отладчика 1С
 * (без зависимости от vscode, для использования в расширении и Node-тестах).
 *
 * @module debugSnapshotCore
 */

/** Кадр стека вызовов в снимке отладки. */
export interface DebugSnapshotFrameDto {
	id: number;
	name: string;
	source?: string;
	line?: number;
	column?: number;
}

/** Переменная верхнего кадра в снимке отладки. */
export interface DebugSnapshotVariableDto {
	name: string;
	value: string;
	type?: string;
	scope?: string;
	variablesReference?: number;
}

/** Снимок состояния отладчика 1С при останове (Вариант А — без MCP). */
export interface DebugSnapshotDto {
	timestamp: string;
	sessionId: string;
	sessionName: string;
	sessionType: string;
	reason: string;
	description?: string;
	threadId?: number;
	frames: DebugSnapshotFrameDto[];
	variables: DebugSnapshotVariableDto[];
}

/** Максимальная длина строкового значения в снимке по умолчанию. */
export const DEFAULT_SNAPSHOT_VALUE_MAX_LEN = 500;

/**
 * Усекает длинное значение переменной до `maxLen` символов с пометкой `… (всего N симв.)`.
 */
export function truncateSnapshotValue(value: string, maxLen = DEFAULT_SNAPSHOT_VALUE_MAX_LEN): string {
	const limit = Math.max(0, maxLen);
	if (value.length <= limit) {
		return value;
	}
	return `${value.slice(0, limit)}… (всего ${value.length} симв.)`;
}

function escapeMarkdownCell(text: string): string {
	return text.replaceAll('|', '\\|').replace(/\r\n|\r|\n/g, ' ');
}

/**
 * Формирует компактную Markdown-сводку снимка отладки (сессия, причина останова,
 * стек вызовов до 50 кадров и локальные переменные верхнего кадра) для вставки в чат агенту.
 */
export function formatDebugSnapshotMarkdown(snapshot: DebugSnapshotDto): string {
	const lines: string[] = [];
	lines.push('# Снимок отладки 1С');
	lines.push('');
	lines.push(`- **Сессия:** ${snapshot.sessionName} (\`${snapshot.sessionType}\`)`);
	lines.push(
		`- **Причина останова:** ${snapshot.reason}${snapshot.description ? ` — ${snapshot.description}` : ''}`
	);
	lines.push(`- **Время:** ${snapshot.timestamp}`);
	if (snapshot.threadId !== undefined) {
		lines.push(`- **Поток:** ${snapshot.threadId}`);
	}

	lines.push('');
	lines.push(`## Стек вызовов (${snapshot.frames.length})`);
	if (snapshot.frames.length === 0) {
		lines.push('_Стек вызовов пуст._');
	} else {
		const frames = snapshot.frames.slice(0, 50);
		for (let i = 0; i < frames.length; i += 1) {
			const frame = frames[i];
			const location = frame.source
				? `${frame.source}${frame.line !== undefined ? `:${frame.line}` : ''}`
				: undefined;
			lines.push(`${i + 1}. **${frame.name}**${location ? ` — \`${location}\`` : ''}`);
		}
	}

	lines.push('');
	lines.push(`## Локальные переменные верхнего кадра (${snapshot.variables.length})`);
	if (snapshot.variables.length === 0) {
		lines.push('_Нет переменных._');
	} else {
		lines.push('| Имя | Тип | Значение |');
		lines.push('| --- | --- | --- |');
		for (const variable of snapshot.variables) {
			const name = escapeMarkdownCell(variable.name);
			const type = escapeMarkdownCell(variable.type ?? '');
			const value = escapeMarkdownCell(truncateSnapshotValue(variable.value));
			lines.push(`| ${name} | ${type} | ${value} |`);
		}
	}

	return lines.join('\n');
}
