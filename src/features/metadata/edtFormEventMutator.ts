/**
 * Безопасное чтение и запись обработчиков событий (`<handlers>`) в формате 1C:EDT `Form.form`
 * и генерация заглушек процедур в `Module.bsl`.
 * @module edtFormEventMutator
 */

import { declaresMethod } from '../../shared/bslDeclaration';
import { buildEventHandlerStub } from './formEventSpec';

const PROC_DECL_RE = /^\s*(?:Процедура|Функция|Procedure|Function)\s+([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)\s*\(/gim;

/** Извлекает имена всех процедур и функций из текста `Module.bsl`. */
export function extractBslProcedureNames(moduleText: string): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const match of moduleText.matchAll(PROC_DECL_RE)) {
		const name = match[1];
		const key = name.toLowerCase();
		if (!seen.has(key)) {
			seen.add(key);
			names.push(name);
		}
	}
	return names;
}

/** Добавляет шаблон процедуры-обработчика в `Module.bsl`, если процедура ещё не объявлена. */
export function ensureBslEventHandler(
	moduleText: string,
	eventName: string,
	handlerName: string
): { updated: string; created: boolean } {
	const trimmed = handlerName.trim();
	if (!trimmed) {
		return { updated: moduleText, created: false };
	}
	const lines = moduleText.split(/\r?\n/);
	if (lines.some((line) => declaresMethod(line, trimmed))) {
		return { updated: moduleText, created: false };
	}
	const stub = buildEventHandlerStub(eventName, trimmed);
	const sep = moduleText.endsWith('\n') || moduleText === '' ? '' : '\n';
	return { updated: `${moduleText}${sep}${stub}`, created: true };
}

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

/**
 * Находит границы тега `<items ...>...</items>`, содержащего прямой дочерний `<name>itemName</name>`.
 */
function findItemBlockRange(formXml: string, itemName: string): { start: number; end: number; indent: string } | undefined {
	const nameTag = `<name>${escapeXml(itemName)}</name>`;
	let searchFrom = 0;
	while (searchFrom < formXml.length) {
		const nameIdx = formXml.indexOf(nameTag, searchFrom);
		if (nameIdx === -1) {
			return undefined;
		}
		// Ищем ближайший открывающий <items ...> перед <name>
		const openIdx = formXml.lastIndexOf('<items ', nameIdx);
		if (openIdx === -1) {
			searchFrom = nameIdx + nameTag.length;
			continue;
		}
		// Проверяем, что между <items ...> и <name> нет вложенного <items или </items>
		const between = formXml.slice(openIdx, nameIdx);
		if (between.includes('</items>') || between.indexOf('<items ', 1) !== -1) {
			searchFrom = nameIdx + nameTag.length;
			continue;
		}
		// Находим парный </items> с учётом глубины вложенности
		let depth = 0;
		const tagRe = /<\/?items\b[^>]*>/g;
		tagRe.lastIndex = openIdx;
		let match: RegExpExecArray | null;
		while ((match = tagRe.exec(formXml)) !== null) {
			const tag = match[0];
			if (tag.startsWith('</items')) {
				depth -= 1;
				if (depth === 0) {
					const lineStart = formXml.lastIndexOf('\n', openIdx) + 1;
					const indentMatch = /^(\s*)/.exec(formXml.slice(lineStart, openIdx));
					const indent = indentMatch ? indentMatch[1] : '  ';
					return { start: openIdx, end: match.index + tag.length, indent };
				}
			} else if (!tag.endsWith('/>')) {
				depth += 1;
			}
		}
		searchFrom = nameIdx + nameTag.length;
	}
	return undefined;
}

/**
 * Добавляет, обновляет или удаляет `<handlers>` для события `eventName` у элемента `itemName` в EDT `Form.form`.
 */
export function upsertEdtFormItemEvent(
	formXml: string,
	itemName: string,
	eventName: string,
	handlerName: string
): string {
	const range = findItemBlockRange(formXml, itemName);
	if (!range) {
		throw new Error(`Элемент «${itemName}» не найден в Form.form.`);
	}
	const block = formXml.slice(range.start, range.end);
	const childIndent = `${range.indent}  `;
	const trimmedHandler = handlerName.trim();

	// Ищем существующий прямой <handlers> с этим <event>
	const handlerRe = new RegExp(
		`\\r?\\n?${childIndent}<handlers>\\s*\\r?\\n\\s*<event>${escapeXml(eventName)}</event>\\s*\\r?\\n\\s*<name>[^<]*</name>\\s*\\r?\\n\\s*</handlers>`,
		'g'
	);
	const existingMatch = handlerRe.exec(block);
	let updatedBlock: string;

	if (!trimmedHandler) {
		updatedBlock = existingMatch
			? block.slice(0, existingMatch.index) + block.slice(existingMatch.index + existingMatch[0].length)
			: block;
	} else {
		const newHandlerXml =
			`\n${childIndent}<handlers>` +
			`\n${childIndent}  <event>${escapeXml(eventName)}</event>` +
			`\n${childIndent}  <name>${escapeXml(trimmedHandler)}</name>` +
			`\n${childIndent}</handlers>`;
		if (existingMatch) {
			updatedBlock =
				block.slice(0, existingMatch.index) +
				newHandlerXml +
				block.slice(existingMatch.index + existingMatch[0].length);
		} else {
			// Вставляем сразу после </dataPath> или <id>...</id> или <name>...</name>
			const anchorMatch = /<\/dataPath>|<id>[^<]*<\/id>|<name>[^<]*<\/name>/.exec(block);
			if (!anchorMatch) {
				throw new Error(`Не удалось определить место вставки <handlers> для «${itemName}».`);
			}
			const insertAt = anchorMatch.index + anchorMatch[0].length;
			updatedBlock = block.slice(0, insertAt) + newHandlerXml + block.slice(insertAt);
		}
	}

	return formXml.slice(0, range.start) + updatedBlock + formXml.slice(range.end);
}

const FORM_EXTINFO_EVENTS = new Set([
	'OnReadAtServer',
	'BeforeWriteAtServer',
	'OnWriteAtServer',
	'AfterWriteAtServer',
	'BeforeWrite',
	'AfterWrite',
	'ValueChoice',
]);

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findRootExtInfoBlock(formXml: string): { start: number; end: number; indent: string } | undefined {
	const m = /\n([ ]{2})<extInfo\b[^>]*>[\s\S]*?\n\1<\/extInfo>/.exec(formXml);
	if (!m || m.index === undefined) {
		return undefined;
	}
	return { start: m.index + 1, end: m.index + m[0].length, indent: m[1] };
}

/**
 * Добавляет, обновляет или удаляет событие самой формы (`Форма`) в EDT `Form.form`.
 * События `FormExtInfo` (`OnReadAtServer`, `BeforeWriteAtServer`, `AfterWriteAtServer`, ...)
 * записываются внутрь корневого `<extInfo>`, остальные — на верхний уровень `<form:Form>`.
 */
export function upsertEdtFormRootEvent(formXml: string, eventName: string, handlerName: string): string {
	const trimmedHandler = handlerName.trim();
	const escapedEv = escapeRegExp(escapeXml(eventName));
	const isExtInfoEvent = FORM_EXTINFO_EVENTS.has(eventName);

	if (isExtInfoEvent) {
		const ext = findRootExtInfoBlock(formXml);
		if (ext) {
			const block = formXml.slice(ext.start, ext.end);
			const childIndent = `${ext.indent}  `;
			const existingRe = new RegExp(
				`\\r?\\n?${childIndent}<handlers>\\s*\\r?\\n\\s*<event>${escapedEv}</event>\\s*\\r?\\n\\s*<name>[^<]*</name>\\s*\\r?\\n\\s*</handlers>`,
				'g'
			);
			const match = existingRe.exec(block);
			if (!trimmedHandler) {
				if (!match) {
					return formXml;
				}
				const nextBlock = block.slice(0, match.index) + block.slice(match.index + match[0].length);
				return formXml.slice(0, ext.start) + nextBlock + formXml.slice(ext.end);
			}
			const handlerXml =
				`${childIndent}<handlers>\n` +
				`${childIndent}  <event>${escapeXml(eventName)}</event>\n` +
				`${childIndent}  <name>${escapeXml(trimmedHandler)}</name>\n` +
				`${childIndent}</handlers>`;
			let nextBlock: string;
			if (match) {
				nextBlock = block.slice(0, match.index) + `\n${handlerXml}` + block.slice(match.index + match[0].length);
			} else {
				const openEnd = block.indexOf('>');
				nextBlock = block.slice(0, openEnd + 1) + `\n${handlerXml}` + block.slice(openEnd + 1);
			}
			return formXml.slice(0, ext.start) + nextBlock + formXml.slice(ext.end);
		}
	}

	// Верхний уровень <form:Form> (отступ ровно 2 пробела)
	const rootHandlerRe = new RegExp(
		`\\r?\\n?  <handlers>\\s*\\r?\\n    <event>${escapedEv}</event>\\s*\\r?\\n    <name>[^<]*</name>\\s*\\r?\\n  </handlers>`,
		'g'
	);
	const existingMatch = rootHandlerRe.exec(formXml);
	if (!trimmedHandler) {
		if (!existingMatch) {
			return formXml;
		}
		return formXml.slice(0, existingMatch.index) + formXml.slice(existingMatch.index + existingMatch[0].length);
	}
	const handlerXml = `  <handlers>\n    <event>${escapeXml(eventName)}</event>\n    <name>${escapeXml(trimmedHandler)}</name>\n  </handlers>\n`;
	if (existingMatch) {
		return formXml.slice(0, existingMatch.index) + `\n${handlerXml.trimEnd()}` + formXml.slice(existingMatch.index + existingMatch[0].length);
	}
	for (const anchor of ['\n  <attributes>', '\n  <formCommands>', '\n  <parameters>', '\n  <extInfo', '\n</form:Form>']) {
		const idx = formXml.indexOf(anchor);
		if (idx !== -1) {
			return formXml.slice(0, idx + 1) + handlerXml + formXml.slice(idx + 1);
		}
	}
	throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
}

export interface EdtFormRootProperties {
	readonly title: string;
	readonly autoTitle?: boolean;
	readonly windowOpeningMode?: string;
	readonly width?: string;
	readonly height?: string;
	readonly group?: string;
	readonly childrenAlign?: string;
	readonly commandBarLocation?: string;
	readonly verticalScroll?: string;
	readonly saveDataInSettings?: string;
	readonly autoSaveDataInSettings?: string;
	readonly saveWindowSettings?: boolean;
	readonly autoFillCheck?: boolean;
	readonly allowFormCustomize?: boolean;
	readonly autoUrl?: boolean;
}

/** Читает корневые свойства `<form:Form>` на верхнем уровне файла `Form.form`. */
export function readEdtFormRootProperties(formXml: string): EdtFormRootProperties {
	const rootSectionEnd = formXml.search(/\n  <(?:items|attributes|formCommands|parameters|commandInterface|extInfo)\b/);
	const afterBodyStart = formXml.search(/\n  <\/autoCommandBar>/);
	const headerPart = rootSectionEnd >= 0 ? formXml.slice(0, rootSectionEnd) : formXml;
	const footerPart = afterBodyStart >= 0 ? formXml.slice(afterBodyStart) : formXml;
	const scan = (tag: string): string | undefined => {
		const re = new RegExp(`\\n  <${tag}>([^<]*)</${tag}>`);
		return re.exec(footerPart)?.[1] ?? re.exec(headerPart)?.[1];
	};
	const titleMatch = /\n  <title>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?\n  <\/title>/.exec(formXml);
	return {
		title: titleMatch?.[1] ?? '',
		autoTitle: scan('autoTitle') !== undefined ? scan('autoTitle') === 'true' : true,
		windowOpeningMode: scan('windowOpeningMode') || 'Independent',
		width: scan('width') ?? '0',
		height: scan('height') ?? '0',
		group: scan('group') || 'Vertical',
		childrenAlign: scan('childrenAlign') || 'ItemsLeftTitlesLeft',
		commandBarLocation: scan('commandBarLocation') || 'Top',
		verticalScroll: scan('verticalScroll') || 'Auto',
		saveDataInSettings: scan('saveDataInSettings') || 'DontUse',
		autoSaveDataInSettings: scan('autoSaveDataInSettings') || 'DontUse',
		saveWindowSettings: scan('saveWindowSettings') !== undefined ? scan('saveWindowSettings') === 'true' : true,
		autoFillCheck: scan('autoFillCheck') !== undefined ? scan('autoFillCheck') === 'true' : true,
		allowFormCustomize: scan('allowFormCustomize') !== undefined ? scan('allowFormCustomize') === 'true' : true,
		autoUrl: scan('autoUrl') !== undefined ? scan('autoUrl') === 'true' : true,
	};
}

/** Обновляет корневые свойства формы `<form:Form>` (отступ 2 пробела) в EDT `Form.form`. */
export function updateEdtFormRootProperties(formXml: string, updates: Record<string, string>): string {
	let out = formXml;
	for (const [key, rawValue] of Object.entries(updates)) {
		const val = rawValue.trim();
		if (key === 'title') {
			const titleRe = /\n  <title>[\s\S]*?\n  <\/title>/;
			if (!val) {
				out = out.replace(titleRe, '');
			} else {
				const xml = `\n  <title>\n    <key>ru</key>\n    <value>${escapeXml(val)}</value>\n  </title>`;
				if (titleRe.test(out)) {
					out = out.replace(titleRe, xml);
				} else {
					const idx = out.indexOf('\n  <autoCommandBar');
					const fallbackIdx = idx !== -1 ? idx : out.indexOf('\n  <attributes>');
					const pos = fallbackIdx !== -1 ? fallbackIdx : out.indexOf('\n</form:Form>');
					if (pos !== -1) {
						out = out.slice(0, pos) + xml + out.slice(pos);
					}
				}
			}
			continue;
		}
		if (!/^[a-z][A-Za-z0-9]*$/.test(key)) {
			continue;
		}
		const scalarRe = new RegExp(`\\n  <${key}>[^<]*</${key}>`);
		const xml = val ? `\n  <${key}>${escapeXml(val)}</${key}>` : '';
		if (scalarRe.test(out)) {
			out = out.replace(scalarRe, xml);
		} else if (val) {
			let insertPos = -1;
			for (const anchor of ['\n  <attributes>', '\n  <formCommands>', '\n  <parameters>', '\n  <extInfo', '\n</form:Form>']) {
				const idx = out.indexOf(anchor);
				if (idx !== -1) {
					insertPos = idx;
					break;
				}
			}
			if (insertPos !== -1) {
				out = out.slice(0, insertPos) + xml + out.slice(insertPos);
			}
		}
	}
	return out;
}
