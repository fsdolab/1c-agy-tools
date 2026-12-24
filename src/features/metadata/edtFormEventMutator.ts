/**
 * Безопасное чтение и запись обработчиков событий (`<handlers>`) в формате 1C:EDT `Form.form`
 * (включая маршрутизацию в `<extInfo><handlers>` и раскрытие самозакрывающихся `<extInfo .../>`)
 * и генерация заглушек процедур в `Module.bsl`.
 * @module edtFormEventMutator
 */

import { declaresMethod } from '../../shared/runtime/conventions';
import { EXT_INFO_XSI_BY_FIELD_TYPE } from './edtFormItemSpec';
import {
	buildEventHandlerStub,
	isFormExtInfoEvent,
	isItemExtInfoEvent,
} from './formEventSpec';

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

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Раскрывает самозакрывающийся тег `<extInfo .../>` (на указанном уровне отступа `tagIndent`)
 * в парный `<extInfo ...>\n${tagIndent}</extInfo>` для последующей вставки `<handlers>`.
 */
export function expandSelfClosingExtInfo(xmlBlock: string, tagIndent: string): string {
	if (tagIndent) {
		const indentedRe = new RegExp(`(\\r?\\n${escapeRegExp(tagIndent)}<extInfo\\b[^>]*?)\\s*/>`);
		if (indentedRe.test(xmlBlock)) {
			return xmlBlock.replace(indentedRe, `$1>\n${tagIndent}</extInfo>`);
		}
	}
	const directRe = /^(\s*<extInfo\b[^>]*?)\s*\/>/;
	if (directRe.test(xmlBlock)) {
		return xmlBlock.replace(directRe, `$1>\n${tagIndent}</extInfo>`);
	}
	return xmlBlock.replace(/(<extInfo\b[^>]*?)\s*\/>/, `$1>\n${tagIndent}</extInfo>`);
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
		const openIdx = formXml.lastIndexOf('<items ', nameIdx);
		if (openIdx === -1) {
			searchFrom = nameIdx + nameTag.length;
			continue;
		}
		const between = formXml.slice(openIdx, nameIdx);
		if (between.includes('</items>') || between.indexOf('<items ', 1) !== -1) {
			searchFrom = nameIdx + nameTag.length;
			continue;
		}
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

const ITEM_CHILD_NESTED_TAGS = [
	'items',
	'autoCommandBar',
	'contextMenu',
	'extendedTooltip',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
	'extInfo',
] as const;

function maskDirectNestedItemBlocks(itemBlock: string, childIndent: string): string {
	let masked = itemBlock;
	for (const tag of ITEM_CHILD_NESTED_TAGS) {
		const openRe = new RegExp(`\\n${escapeRegExp(childIndent)}<${tag}\\b[^>]*>`, 'g');
		const closeRe = new RegExp(`</?${tag}\\b[^>]*>`, 'g');
		let m: RegExpExecArray | null;
		while ((m = openRe.exec(masked)) !== null) {
			const start = m.index + 1;
			const openTag = m[0].slice(1);
			if (openTag.endsWith('/>')) {
				const spaces = ' '.repeat(openTag.length);
				masked = masked.slice(0, start) + spaces + masked.slice(start + openTag.length);
				continue;
			}
			let depth = 0;
			closeRe.lastIndex = start;
			let cm: RegExpExecArray | null;
			while ((cm = closeRe.exec(masked)) !== null) {
				if (cm[0].startsWith(`</${tag}`)) {
					depth -= 1;
					if (depth === 0) {
						const end = cm.index + cm[0].length;
						const replacement = masked.slice(start, end).replace(/[^\n]/g, ' ');
						masked = masked.slice(0, start) + replacement + masked.slice(end);
						openRe.lastIndex = end;
						break;
					}
				} else if (!cm[0].endsWith('/>')) {
					depth += 1;
				}
			}
		}
	}
	return masked;
}

function findDirectExtInfoRange(
	itemBlock: string,
	childIndent: string
): { start: number; end: number; selfClosing: boolean; xsiType?: string } | undefined {
	const re = new RegExp(`\\n${escapeRegExp(childIndent)}<extInfo\\b([^>]*)>`, 'g');
	let m: RegExpExecArray | null;
	while ((m = re.exec(itemBlock)) !== null) {
		const start = m.index + 1;
		const fullOpen = itemBlock.slice(start, start + m[0].length - 1);
		const xsiType = /xsi:type="([^"]+)"/.exec(m[1])?.[1];
		if (fullOpen.endsWith('/>')) {
			return { start, end: start + fullOpen.length, selfClosing: true, xsiType };
		}
		const closeIdx = itemBlock.indexOf('</extInfo>', start);
		if (closeIdx === -1) {
			return undefined;
		}
		return { start, end: closeIdx + '</extInfo>'.length, selfClosing: false, xsiType };
	}
	return undefined;
}

function resolveDefaultItemExtInfoXsi(itemXsiType: string, itemType: string | undefined): string | undefined {
	if (itemXsiType === 'form:Table') {
		return 'form:DynamicListTableExtInfo';
	}
	if (itemXsiType === 'form:FormGroup') {
		if (itemType === 'Pages') {
			return 'form:PagesGroupExtInfo';
		}
		if (itemType === 'UsualGroup') {
			return 'form:UsualGroupExtInfo';
		}
		if (itemType === 'Popup') {
			return 'form:PopupGroupExtInfo';
		}
		if (itemType === 'ButtonGroup') {
			return 'form:ButtonGroupExtInfo';
		}
		return undefined;
	}
	if (itemXsiType === 'form:Decoration') {
		return itemType === 'Picture' || itemType === 'PictureDecoration'
			? 'form:PictureDecorationExtInfo'
			: 'form:LabelDecorationExtInfo';
	}
	if (itemType && EXT_INFO_XSI_BY_FIELD_TYPE[itemType]) {
		return EXT_INFO_XSI_BY_FIELD_TYPE[itemType];
	}
	return undefined;
}

function upsertHandlerInContainer(
	containerXml: string,
	handlerIndent: string,
	eventName: string,
	trimmedHandler: string,
	insertAtFallback: () => number
): string {
	const escapedEv = escapeRegExp(escapeXml(eventName));
	const handlerRe = new RegExp(
		`\\r?\\n?${escapeRegExp(handlerIndent)}<handlers>\\s*\\r?\\n\\s*<event>${escapedEv}</event>\\s*\\r?\\n\\s*<name>[^<]*</name>\\s*\\r?\\n\\s*</handlers>`,
		'g'
	);
	const existingMatch = handlerRe.exec(containerXml);
	if (!trimmedHandler) {
		return existingMatch
			? containerXml.slice(0, existingMatch.index) + containerXml.slice(existingMatch.index + existingMatch[0].length)
			: containerXml;
	}
	const newHandlerXml =
		`\n${handlerIndent}<handlers>` +
		`\n${handlerIndent}  <event>${escapeXml(eventName)}</event>` +
		`\n${handlerIndent}  <name>${escapeXml(trimmedHandler)}</name>` +
		`\n${handlerIndent}</handlers>`;
	if (existingMatch) {
		return (
			containerXml.slice(0, existingMatch.index) +
			newHandlerXml +
			containerXml.slice(existingMatch.index + existingMatch[0].length)
		);
	}
	const insertAt = insertAtFallback();
	return containerXml.slice(0, insertAt) + newHandlerXml + containerXml.slice(insertAt);
}

/**
 * Добавляет, обновляет или удаляет `<handlers>` для события `eventName` у элемента `itemName` в EDT `Form.form`.
 *
 * События расширения поля/таблицы/группы (`CalendarField`, `PlannerField`, `ChartField`,
 * `DynamicListTableExtInfo`, `InputFieldExtInfo` и др.) автоматически маршрутизируются
 * внутрь `<extInfo><handlers>` (с раскрытием самозакрывающегося `<extInfo .../>` при необходимости).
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
	let block = formXml.slice(range.start, range.end);
	const childIndent = `${range.indent}  `;
	const trimmedHandler = handlerName.trim();

	const itemXsiType = /^<items\b[^>]*\bxsi:type="([^"]+)"/.exec(block)?.[1] ?? '';
	const maskedHeader = maskDirectNestedItemBlocks(block, childIndent);
	const explicitType = /<type>([^<]+)<\/type>/.exec(maskedHeader)?.[1]?.trim();

	let resolvedItemType = explicitType;
	if (!resolvedItemType) {
		if (itemXsiType === 'form:Table') {
			resolvedItemType = 'Table';
		} else if (itemXsiType === 'form:FormField') {
			resolvedItemType = 'InputField';
		}
	}

	const directExtInfo = findDirectExtInfoRange(block, childIndent);
	const effectiveItemType =
		itemXsiType === 'form:Table' &&
		(directExtInfo?.xsiType === 'form:DynamicListTableExtInfo' || isItemExtInfoEvent('DynamicListTable', eventName))
			? 'DynamicListTable'
			: resolvedItemType;

	const routeToExtInfo = isItemExtInfoEvent(effectiveItemType, eventName);

	if (routeToExtInfo) {
		let ext = directExtInfo;
		if (ext?.selfClosing) {
			block = expandSelfClosingExtInfo(block, childIndent);
			ext = findDirectExtInfoRange(block, childIndent);
		} else if (!ext && trimmedHandler) {
			const xsi = resolveDefaultItemExtInfoXsi(itemXsiType, explicitType ?? resolvedItemType);
			if (xsi) {
				const closeIdx = block.lastIndexOf('</items>');
				const lineStart = block.lastIndexOf('\n', closeIdx);
				const insertPos = lineStart !== -1 ? lineStart + 1 : closeIdx;
				const emptyExt = `${childIndent}<extInfo xsi:type="${xsi}">\n${childIndent}</extInfo>\n`;
				block = block.slice(0, insertPos) + emptyExt + block.slice(insertPos);
				ext = findDirectExtInfoRange(block, childIndent);
			}
		}

		if (ext && !ext.selfClosing) {
			const extBlock = block.slice(ext.start, ext.end);
			const updatedExt = upsertHandlerInContainer(
				extBlock,
				`${childIndent}  `,
				eventName,
				trimmedHandler,
				() => {
					const openEnd = extBlock.indexOf('>');
					return openEnd !== -1 ? openEnd + 1 : 0;
				}
			);
			block = block.slice(0, ext.start) + updatedExt + block.slice(ext.end);
			// При удалении или переносе очищаем возможный legacy <handlers> на уровне <items>
			if (!trimmedHandler) {
				block = upsertHandlerInContainer(block, childIndent, eventName, '', () => 0);
			}
			return formXml.slice(0, range.start) + block + formXml.slice(range.end);
		}
	}

	// Базовое событие на уровне самого <items>
	const updatedBlock = upsertHandlerInContainer(
		block,
		childIndent,
		eventName,
		trimmedHandler,
		() => {
			const headerOnly = maskDirectNestedItemBlocks(block, childIndent);
			const anchorMatch = /<\/dataPath>|<id>[^<]*<\/id>|<name>[^<]*<\/name>/.exec(headerOnly);
			if (!anchorMatch) {
				throw new Error(`Не удалось определить место вставки <handlers> для «${itemName}».`);
			}
			return anchorMatch.index + anchorMatch[0].length;
		}
	);

	// При удалении также очищаем из <extInfo>, если обработчик был записан там
	let finalBlock = updatedBlock;
	if (!trimmedHandler) {
		const ext = findDirectExtInfoRange(finalBlock, childIndent);
		if (ext && !ext.selfClosing) {
			const extBlock = finalBlock.slice(ext.start, ext.end);
			const cleanedExt = upsertHandlerInContainer(extBlock, `${childIndent}  `, eventName, '', () => 0);
			finalBlock = finalBlock.slice(0, ext.start) + cleanedExt + finalBlock.slice(ext.end);
		}
	}

	return formXml.slice(0, range.start) + finalBlock + formXml.slice(range.end);
}

const FORM_EXTINFO_EVENTS = new Set([
	'OnReadAtServer',
	'BeforeWriteAtServer',
	'OnWriteAtServer',
	'AfterWriteAtServer',
	'BeforeWrite',
	'AfterWrite',
	'ValueChoice',
	'BeforeStart',
	'BeforeExecute',
	'BeforeLoadVariantAtServer',
	'OnLoadVariantAtServer',
	'OnSaveVariantAtServer',
	'BeforeLoadUserSettingsAtServer',
	'OnLoadUserSettingsAtServer',
	'OnSaveUserSettingsAtServer',
	'OnUpdateUserSettingSetAtServer',
]);

function findRootExtInfoBlock(formXml: string): { start: number; end: number; indent: string } | undefined {
	const m = /\n([ ]{2})<extInfo\b[^>]*>[\s\S]*?\n\1<\/extInfo>/.exec(formXml);
	if (!m || m.index === undefined) {
		return undefined;
	}
	return { start: m.index + 1, end: m.index + m[0].length, indent: m[1] };
}

function hasSelfClosingRootExtInfo(formXml: string): boolean {
	return /\n[ ]{2}<extInfo\b[^>]*\/>/.test(formXml);
}

/**
 * Добавляет, обновляет или удаляет событие самой формы (`Форма`) в EDT `Form.form`.
 * События `FormExtInfo` (`OnReadAtServer`, `BeforeWriteAtServer`, `AfterWriteAtServer`,
 * `ValueChoice`, `BeforeLoadVariantAtServer` и др.) записываются внутрь корневого `<extInfo>`
 * (раскрывая самозакрывающийся `<extInfo .../>`), остальные — на верхний уровень `<form:Form>`.
 */
export function upsertEdtFormRootEvent(formXml: string, eventName: string, handlerName: string): string {
	const trimmedHandler = handlerName.trim();
	const escapedEv = escapeRegExp(escapeXml(eventName));
	const isExtInfoEvent = FORM_EXTINFO_EVENTS.has(eventName) || isFormExtInfoEvent(eventName);

	if (isExtInfoEvent) {
		let workingXml = formXml;
		if (!findRootExtInfoBlock(workingXml) && hasSelfClosingRootExtInfo(workingXml) && trimmedHandler) {
			workingXml = expandSelfClosingExtInfo(workingXml, '  ');
		}
		const ext = findRootExtInfoBlock(workingXml);
		if (ext) {
			const block = workingXml.slice(ext.start, ext.end);
			const childIndent = `${ext.indent}  `;
			const existingRe = new RegExp(
				`\\r?\\n?${childIndent}<handlers>\\s*\\r?\\n\\s*<event>${escapedEv}</event>\\s*\\r?\\n\\s*<name>[^<]*</name>\\s*\\r?\\n\\s*</handlers>`,
				'g'
			);
			const match = existingRe.exec(block);
			if (!trimmedHandler) {
				if (!match) {
					return workingXml;
				}
				const nextBlock = block.slice(0, match.index) + block.slice(match.index + match[0].length);
				return workingXml.slice(0, ext.start) + nextBlock + workingXml.slice(ext.end);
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
			return workingXml.slice(0, ext.start) + nextBlock + workingXml.slice(ext.end);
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
	readonly enterKeyBehavior?: string;
	readonly width?: string;
	readonly height?: string;
	readonly scalingMode?: string;
	readonly group?: string;
	readonly childrenAlign?: string;
	readonly commandBarLocation?: string;
	readonly verticalScroll?: string;
	readonly showTitle?: boolean;
	readonly showCloseButton?: boolean;
	readonly saveDataInSettings?: string;
	readonly autoSaveDataInSettings?: string;
	readonly saveWindowSettings?: boolean;
	readonly autoFillCheck?: boolean;
	readonly allowFormCustomize?: boolean;
	readonly autoUrl?: boolean;
}

const ROOT_CONTAINER_TAGS = [
	'items',
	'autoCommandBar',
	'attributes',
	'formCommands',
	'parameters',
	'commandInterface',
	'extInfo',
	'handlers',
	'conditionalAppearance',
	'excludedCommands',
	'commandPanelGlobalCommandSource',
] as const;

/**
 * Маскирует все дочерние контейнерные блоки верхнего уровня `<form:Form>` (на отступе 2 пробела),
 * оставляя только прямые скалярные свойства формы и корневой `<title>`, с сохранением смещений символов.
 */
function maskRootContainerBlocks(formXml: string): string {
	let masked = formXml;
	for (const tag of ROOT_CONTAINER_TAGS) {
		const openRe = new RegExp(`\\n  <${tag}\\b[^>]*>`, 'g');
		const closeRe = new RegExp(`</?${tag}\\b[^>]*>`, 'g');
		let m: RegExpExecArray | null;
		while ((m = openRe.exec(masked)) !== null) {
			const start = m.index + 1;
			const openTag = m[0].slice(1);
			if (openTag.endsWith('/>')) {
				const replacement = openTag.replace(/[^\n]/g, ' ');
				masked = masked.slice(0, start) + replacement + masked.slice(start + openTag.length);
				continue;
			}
			let depth = 0;
			closeRe.lastIndex = start;
			let cm: RegExpExecArray | null;
			while ((cm = closeRe.exec(masked)) !== null) {
				if (cm[0].startsWith(`</${tag}`)) {
					depth -= 1;
					if (depth === 0) {
						const end = cm.index + cm[0].length;
						const replacement = masked.slice(start, end).replace(/[^\n]/g, ' ');
						masked = masked.slice(0, start) + replacement + masked.slice(end);
						openRe.lastIndex = end;
						break;
					}
				} else if (!cm[0].endsWith('/>')) {
					depth += 1;
				}
			}
		}
	}
	return masked;
}

/** Читает корневые свойства `<form:Form>` строго на верхнем уровне файла `Form.form`. */
export function readEdtFormRootProperties(formXml: string): EdtFormRootProperties {
	const rootSlices = maskRootContainerBlocks(formXml);
	const scan = (tag: string): string | undefined => {
		const re = new RegExp(`\\n  <${tag}>([^<]*)</${tag}>`);
		return re.exec(rootSlices)?.[1]?.trim();
	};
	const titleMatch = /\n  <title>[\s\S]*?<value>([^<]*)<\/value>[\s\S]*?\n  <\/title>/.exec(rootSlices);
	return {
		title: titleMatch?.[1] ?? '',
		autoTitle: scan('autoTitle') !== undefined ? scan('autoTitle') === 'true' : true,
		windowOpeningMode: scan('windowOpeningMode') || 'Independent',
		enterKeyBehavior: scan('enterKeyBehavior') || 'ControlNavigation',
		width: scan('width') ?? '0',
		height: scan('height') ?? '0',
		scalingMode: scan('scalingMode') || 'Auto',
		group: scan('group') || 'Vertical',
		childrenAlign: scan('childrenAlign') || 'ItemsLeftTitlesLeft',
		commandBarLocation: scan('commandBarLocation') || 'Top',
		verticalScroll: scan('verticalScroll') || 'Auto',
		showTitle: scan('showTitle') !== undefined ? scan('showTitle') === 'true' : true,
		showCloseButton: scan('showCloseButton') !== undefined ? scan('showCloseButton') === 'true' : true,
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
		const masked = maskRootContainerBlocks(out);
		if (key === 'title') {
			const titleRe = /\n  <title>[\s\S]*?\n  <\/title>/;
			const match = titleRe.exec(masked);
			if (!val) {
				if (match && match.index !== undefined) {
					out = out.slice(0, match.index) + out.slice(match.index + match[0].length);
				}
			} else {
				const xml = `\n  <title>\n    <key>ru</key>\n    <value>${escapeXml(val)}</value>\n  </title>`;
				if (match && match.index !== undefined) {
					out = out.slice(0, match.index) + xml + out.slice(match.index + match[0].length);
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
		const match = scalarRe.exec(masked);
		const xml = val ? `\n  <${key}>${escapeXml(val)}</${key}>` : '';
		if (match && match.index !== undefined) {
			out = out.slice(0, match.index) + xml + out.slice(match.index + match[0].length);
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
