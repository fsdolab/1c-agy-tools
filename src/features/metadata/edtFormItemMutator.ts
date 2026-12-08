/**
 * Безопасное добавление, переупорядочивание, перемещение по группам, генерация колонок таблиц
 * и удаление элементов формы (`<items>`) в формате 1C:EDT `Form.form`.
 * @module edtFormItemMutator
 */

import {
	type AddFormItemKind,
	EXT_INFO_XSI_BY_FIELD_TYPE,
	getDefaultFieldTypeForDataType,
	getFormItemTypeOption,
	isCommandBarContainer,
} from './edtFormItemSpec';

export type { AddFormItemKind } from './edtFormItemSpec';

export interface FormItemXmlNode {
	readonly name: string;
	readonly xsiType: string;
	readonly itemType: string;
	readonly start: number;
	readonly end: number;
	readonly openTagEnd: number;
	readonly indent: string;
	readonly parentName?: string;
	readonly children: FormItemXmlNode[];
}

export interface AddFormItemInput {
	readonly kind: AddFormItemKind;
	readonly name?: string;
	readonly title?: string;
	readonly parentName?: string;
	readonly afterItemName?: string;
	readonly dataPath?: string;
	readonly fieldType?: string;
	readonly isDynamicList?: boolean;
}

export interface ReparentFormItemTarget {
	readonly targetParentName?: string;
	readonly beforeItemName?: string;
	readonly afterItemName?: string;
}

export interface TableColumnSeed {
	readonly name: string;
	readonly title?: string;
	readonly types?: readonly string[];
}

const AUX_CONTAINER_TAGS = new Set([
	'autoCommandBar',
	'contextMenu',
	'extendedTooltip',
	'searchStringAddition',
	'viewStatusAddition',
	'searchControlAddition',
]);

function escapeXml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

/** Добавляет `xmlns:<prefix>="<uri>"` в корневой тег `<form:Form ...>`, если его ещё нет. */
export function ensureXmlNamespace(formXml: string, prefix: string, uri: string): string {
	const decl = `xmlns:${prefix}="${uri}"`;
	if (formXml.includes(`xmlns:${prefix}=`)) {
		return formXml;
	}
	return formXml.replace(/<form:Form\b([^>]*)>/, `<form:Form$1 ${decl}>`);
}

function detectIndent(xml: string, pos: number): string {
	const lineStart = xml.lastIndexOf('\n', pos) + 1;
	const match = /^([ \t]*)/.exec(xml.slice(lineStart, pos));
	return match ? match[1] : '  ';
}

function extractDirectItemType(headerXml: string, xsiType: string): string {
	const m = /<type>([^<]+)<\/type>/.exec(headerXml);
	if (m) {
		return m[1].trim();
	}
	return xsiType.replace(/^form:/, '');
}

/**
 * Сканирует все `<items>` в EDT `Form.form` в сбалансированное дерево,
 * исключая служебные подконтейнеры (`<autoCommandBar>`, `<contextMenu>`, `<extendedTooltip>`,
 * `<searchStringAddition>`, `<viewStatusAddition>`, `<searchControlAddition>`).
 */
export function scanEdtFormItems(formXml: string): FormItemXmlNode[] {
	const roots: FormItemXmlNode[] = [];
	interface StackFrame {
		openStart: number;
		openTagEnd: number;
		xsiType: string;
		indent: string;
		children: FormItemXmlNode[];
		firstChildStart?: number;
	}
	const itemStack: StackFrame[] = [];
	let auxDepth = 0;

	const tagRe =
		/<\/?(items|autoCommandBar|contextMenu|extendedTooltip|searchStringAddition|viewStatusAddition|searchControlAddition)\b([^>]*)>/g;
	let match: RegExpExecArray | null;

	const attachFinishedNode = (frame: StackFrame, endPos: number): void => {
		const headerEnd = frame.firstChildStart ?? endPos;
		const headerXml = formXml.slice(frame.openTagEnd, headerEnd);
		const nameMatch = /<name>([^<]+)<\/name>/.exec(headerXml);
		const name = nameMatch ? nameMatch[1].trim() : '';
		const itemType = extractDirectItemType(headerXml, frame.xsiType);
		const parent = itemStack.length > 0 ? itemStack[itemStack.length - 1] : undefined;
		const node: FormItemXmlNode = {
			name,
			xsiType: frame.xsiType,
			itemType,
			start: frame.openStart,
			end: endPos,
			openTagEnd: frame.openTagEnd,
			indent: frame.indent,
			parentName: undefined,
			children: frame.children,
		};
		if (parent) {
			parent.children.push(node);
		} else {
			roots.push(node);
		}
	};

	while ((match = tagRe.exec(formXml)) !== null) {
		const full = match[0];
		const tagName = match[1];
		const isClose = full.startsWith('</');
		const isSelfClosing = !isClose && full.endsWith('/>');

		if (AUX_CONTAINER_TAGS.has(tagName)) {
			if (!isSelfClosing) {
				if (isClose) {
					if (auxDepth > 0) {
						auxDepth -= 1;
					}
				} else {
					auxDepth += 1;
				}
			}
			continue;
		}

		if (auxDepth > 0) {
			continue;
		}

		if (isClose) {
			const frame = itemStack.pop();
			if (frame) {
				attachFinishedNode(frame, match.index + full.length);
			}
			continue;
		}

		const attrs = match[2] ?? '';
		const xsiMatch = /xsi:type="([^"]+)"/.exec(attrs);
		const xsiType = xsiMatch ? xsiMatch[1] : 'form:FormItem';
		const frame: StackFrame = {
			openStart: match.index,
			openTagEnd: match.index + full.length,
			xsiType,
			indent: detectIndent(formXml, match.index),
			children: [],
		};
		if (itemStack.length > 0 && itemStack[itemStack.length - 1].firstChildStart === undefined) {
			itemStack[itemStack.length - 1].firstChildStart = match.index;
		}
		if (isSelfClosing) {
			attachFinishedNode(frame, match.index + full.length);
		} else {
			itemStack.push(frame);
		}
	}

	const assignParents = (list: FormItemXmlNode[], parentName?: string): FormItemXmlNode[] =>
		list.map((n) => ({
			...n,
			parentName,
			children: assignParents(n.children, n.name || parentName),
		}));

	return assignParents(roots);
}

interface LocatedItem {
	readonly node: FormItemXmlNode;
	readonly siblings: readonly FormItemXmlNode[];
	readonly index: number;
}

function findItemByName(roots: readonly FormItemXmlNode[], itemName: string): LocatedItem | undefined {
	for (let i = 0; i < roots.length; i += 1) {
		const node = roots[i];
		if (node.name === itemName) {
			return { node, siblings: roots, index: i };
		}
		const nested = findItemByName(node.children, itemName);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}

function containsItemName(node: FormItemXmlNode, targetName: string): boolean {
	if (node.name === targetName) {
		return true;
	}
	return node.children.some((c) => containsItemName(c, targetName));
}

function collectAllNames(formXml: string): Set<string> {
	const names = new Set<string>();
	for (const m of formXml.matchAll(/<name>([^<]+)<\/name>/g)) {
		names.add(m[1].trim().toLowerCase());
	}
	return names;
}

function makeUniqueName(existingLower: Set<string>, preferredBase: string): string {
	const clean = preferredBase.trim().replace(/[^A-Za-zА-Яа-яЁё0-9_]/g, '') || 'Элемент';
	const safeStart = /^[A-Za-zА-Яа-яЁё_]/.test(clean) ? clean : `П_${clean}`;
	if (!existingLower.has(safeStart.toLowerCase())) {
		existingLower.add(safeStart.toLowerCase());
		return safeStart;
	}
	for (let i = 1; i < 10000; i += 1) {
		const cand = `${safeStart}${i}`;
		if (!existingLower.has(cand.toLowerCase())) {
			existingLower.add(cand.toLowerCase());
			return cand;
		}
	}
	const fallback = `${safeStart}${Date.now()}`;
	existingLower.add(fallback.toLowerCase());
	return fallback;
}

/** Вычисляет максимальный `<id>N</id>` по всему файлу формы и возвращает `max + 1`. */
export function nextEdtFormItemId(formXml: string): number {
	let maxId = 0;
	for (const m of formXml.matchAll(/<id>(\d+)<\/id>/g)) {
		const n = Number(m[1]);
		if (n > maxId) {
			maxId = n;
		}
	}
	return maxId + 1;
}

/** Подбирает свободное уникальное имя нового элемента формы (`Поле1`, `Группа1`, `Таблица1`, ...). */
export function suggestEdtFormItemName(
	formXml: string,
	kind: AddFormItemKind,
	preferredBase?: string
): string {
	const base = (preferredBase ?? '').trim() || getFormItemTypeOption(kind).baseName;
	const existing = collectAllNames(formXml);
	for (let i = 1; i < 10000; i += 1) {
		const candidate = `${base}${i}`;
		if (!existing.has(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return `${base}${Date.now()}`;
}

function reIndentBlock(blockWithoutFirstIndent: string, oldIndent: string, newIndent: string): string {
	if (oldIndent === newIndent) {
		return blockWithoutFirstIndent;
	}
	const lines = blockWithoutFirstIndent.split('\n');
	return lines
		.map((line, idx) => {
			if (idx === 0 || line === '') {
				return line;
			}
			if (line.startsWith(oldIndent)) {
				return newIndent + line.slice(oldIndent.length);
			}
			return line;
		})
		.join('\n');
}

function lineRemovalRange(formXml: string, node: FormItemXmlNode): { delStart: number; delEnd: number } {
	const lineStart = formXml.lastIndexOf('\n', node.start);
	const delStart = lineStart === -1 ? node.start : lineStart + 1;
	const afterEnd = formXml.slice(node.end);
	const nlMatch = /^[ \t]*\r?\n/.exec(afterEnd);
	const delEnd = nlMatch ? node.end + nlMatch[0].length : node.end;
	return { delStart, delEnd };
}

function findEmptyContainerInsertOffset(formXml: string, parentNode: FormItemXmlNode): number | undefined {
	const slice = formXml.slice(parentNode.openTagEnd, parentNode.end);
	if (parentNode.xsiType === 'form:Table' || parentNode.itemType === 'Table') {
		for (const anchor of [
			'<commandBarLocation',
			'<autoCommandBar',
			'<searchStringAddition',
			'<viewStatusAddition',
			'<searchControlAddition',
			'<extendedTooltip',
			'<contextMenu',
			'<extInfo',
		]) {
			const idx = slice.indexOf(anchor);
			if (idx !== -1) {
				const absIdx = parentNode.openTagEnd + idx;
				const lineStart = formXml.lastIndexOf('\n', absIdx);
				return lineStart !== -1 ? lineStart + 1 : absIdx;
			}
		}
	}
	const idMatch = /<id>\d+<\/id>|<name>[^<]+<\/name>/.exec(slice);
	if (idMatch) {
		const absPos = parentNode.openTagEnd + idMatch.index + idMatch[0].length;
		const nlPos = formXml.indexOf('\n', absPos);
		return nlPos === -1 ? absPos : nlPos + 1;
	}
	return undefined;
}

/** Меняет порядок элемента среди его соседей в EDT `Form.form` (`up` / `down`). */
export function moveEdtFormItem(formXml: string, itemName: string, direction: 'up' | 'down'): string {
	const roots = scanEdtFormItems(formXml);
	const located = findItemByName(roots, itemName);
	if (!located) {
		throw new Error(`Элемент формы «${itemName}» не найден.`);
	}
	const { siblings, index } = located;
	const targetIdx = direction === 'up' ? index - 1 : index + 1;
	if (targetIdx < 0 || targetIdx >= siblings.length) {
		return formXml;
	}
	const first = direction === 'up' ? siblings[targetIdx] : siblings[index];
	const second = direction === 'up' ? siblings[index] : siblings[targetIdx];
	const firstBlock = formXml.slice(first.start, first.end);
	const between = formXml.slice(first.end, second.start);
	const secondBlock = formXml.slice(second.start, second.end);
	return formXml.slice(0, first.start) + secondBlock + between + firstBlock + formXml.slice(second.end);
}

/** Перемещает элемент формы (с его вложенными подэлементами) в указанную позицию / группу. */
export function reparentEdtFormItem(formXml: string, itemName: string, target: ReparentFormItemTarget): string {
	const roots = scanEdtFormItems(formXml);
	const located = findItemByName(roots, itemName);
	if (!located) {
		throw new Error(`Элемент формы «${itemName}» не найден.`);
	}
	if (target.beforeItemName === itemName || target.afterItemName === itemName || target.targetParentName === itemName) {
		return formXml;
	}
	const guardTargetName = target.targetParentName || target.beforeItemName || target.afterItemName;
	if (guardTargetName && containsItemName(located.node, guardTargetName)) {
		throw new Error('Нельзя переместить группу внутрь самой себя или своего дочернего элемента.');
	}

	const rawBlock = formXml.slice(located.node.start, located.node.end);
	const oldIndent = located.node.indent;
	const { delStart, delEnd } = lineRemovalRange(formXml, located.node);
	const strippedXml = formXml.slice(0, delStart) + formXml.slice(delEnd);

	const nextRoots = scanEdtFormItems(strippedXml);

	if (target.beforeItemName) {
		const beforeLoc = findItemByName(nextRoots, target.beforeItemName);
		if (!beforeLoc) {
			throw new Error(`Целевой элемент «${target.beforeItemName}» не найден.`);
		}
		const newIndent = beforeLoc.node.indent;
		const formatted = `${newIndent}${reIndentBlock(rawBlock, oldIndent, newIndent)}\n`;
		const lineStart = strippedXml.lastIndexOf('\n', beforeLoc.node.start) + 1;
		return strippedXml.slice(0, lineStart) + formatted + strippedXml.slice(lineStart);
	}

	if (target.afterItemName) {
		const afterLoc = findItemByName(nextRoots, target.afterItemName);
		if (!afterLoc) {
			throw new Error(`Целевой элемент «${target.afterItemName}» не найден.`);
		}
		const newIndent = afterLoc.node.indent;
		const formatted = `${newIndent}${reIndentBlock(rawBlock, oldIndent, newIndent)}\n`;
		const nlPos = strippedXml.indexOf('\n', afterLoc.node.end);
		const insertAt = nlPos === -1 ? afterLoc.node.end : nlPos + 1;
		return strippedXml.slice(0, insertAt) + formatted + strippedXml.slice(insertAt);
	}

	if (target.targetParentName) {
		const parentLoc = findItemByName(nextRoots, target.targetParentName);
		if (!parentLoc) {
			throw new Error(`Целевая группа «${target.targetParentName}» не найден.`);
		}
		const newIndent = `${parentLoc.node.indent}  `;
		const formatted = `${newIndent}${reIndentBlock(rawBlock, oldIndent, newIndent)}\n`;
		if (parentLoc.node.children.length > 0) {
			const lastChild = parentLoc.node.children[parentLoc.node.children.length - 1];
			const nlPos = strippedXml.indexOf('\n', lastChild.end);
			const insertAt = nlPos === -1 ? lastChild.end : nlPos + 1;
			return strippedXml.slice(0, insertAt) + formatted + strippedXml.slice(insertAt);
		}
		const insertAt = findEmptyContainerInsertOffset(strippedXml, parentLoc.node);
		if (insertAt !== undefined) {
			return strippedXml.slice(0, insertAt) + formatted + strippedXml.slice(insertAt);
		}
	}

	const newIndent = '  ';
	const formatted = `${newIndent}${reIndentBlock(rawBlock, oldIndent, newIndent)}\n`;
	if (nextRoots.length > 0) {
		const lastRoot = nextRoots[nextRoots.length - 1];
		const nlPos = strippedXml.indexOf('\n', lastRoot.end);
		const insertAt = nlPos === -1 ? lastRoot.end : nlPos + 1;
		return strippedXml.slice(0, insertAt) + formatted + strippedXml.slice(insertAt);
	}
	for (const anchor of ['<autoCommandBar', '<attributes>', '<formCommands>', '<parameters>', '<commandInterface>', '</form:Form>']) {
		const idx = strippedXml.indexOf(anchor);
		if (idx !== -1) {
			const lineStart = strippedXml.lastIndexOf('\n', idx) + 1;
			return strippedXml.slice(0, lineStart) + formatted + strippedXml.slice(lineStart);
		}
	}
	throw new Error('Не найдена точка вставки элемента в Form.form.');
}

function buildExtendedTooltipLines(name: string, tooltipId: number, indent: string): string[] {
	const sub = `${indent}  `;
	return [
		`${indent}<extendedTooltip>`,
		`${sub}<name>${escapeXml(name)}ExtendedTooltip</name>`,
		`${sub}<id>${tooltipId}</id>`,
		`${sub}<type>Label</type>`,
		`${sub}<autoMaxWidth>true</autoMaxWidth>`,
		`${sub}<autoMaxHeight>true</autoMaxHeight>`,
		`${sub}<extInfo xsi:type="form:LabelDecorationExtInfo">`,
		`${sub}  <horizontalAlign>Left</horizontalAlign>`,
		`${sub}</extInfo>`,
		`${indent}</extendedTooltip>`,
	];
}

function buildContextMenuLines(name: string, ctxId: number, indent: string): string[] {
	const sub = `${indent}  `;
	return [
		`${indent}<contextMenu>`,
		`${sub}<name>${escapeXml(name)}КонтекстноеМеню</name>`,
		`${sub}<id>${ctxId}</id>`,
		`${sub}<autoFill>true</autoFill>`,
		`${indent}</contextMenu>`,
	];
}

function buildFieldExtInfoLines(fieldType: string, sub: string): string[] {
	const xsi = EXT_INFO_XSI_BY_FIELD_TYPE[fieldType] ?? 'form:InputFieldExtInfo';
	if (fieldType === 'InputField') {
		return [
			`${sub}<extInfo xsi:type="${xsi}">`,
			`${sub}  <autoMaxWidth>true</autoMaxWidth>`,
			`${sub}  <autoMaxHeight>true</autoMaxHeight>`,
			`${sub}  <chooseType>true</chooseType>`,
			`${sub}  <typeDomainEnabled>true</typeDomainEnabled>`,
			`${sub}  <textEdit>true</textEdit>`,
			`${sub}</extInfo>`,
		];
	}
	if (fieldType === 'CheckBoxField') {
		return [
			`${sub}<extInfo xsi:type="${xsi}">`,
			`${sub}  <checkBoxType>Auto</checkBoxType>`,
			`${sub}</extInfo>`,
		];
	}
	if (fieldType === 'RadioButtonField') {
		return [
			`${sub}<extInfo xsi:type="${xsi}">`,
			`${sub}  <radioButtonType>Auto</radioButtonType>`,
			`${sub}</extInfo>`,
		];
	}
	if (fieldType === 'PictureField') {
		return [
			`${sub}<extInfo xsi:type="${xsi}">`,
			`${sub}  <pictureSize>RealSize</pictureSize>`,
			`${sub}  <fileDragMode>AsFileRef</fileDragMode>`,
			`${sub}</extInfo>`,
		];
	}
	return [
		`${sub}<extInfo xsi:type="${xsi}">`,
		`${sub}  <autoMaxWidth>true</autoMaxWidth>`,
		`${sub}  <autoMaxHeight>true</autoMaxHeight>`,
		`${sub}</extInfo>`,
	];
}

function buildFormFieldXmlLines(params: {
	name: string;
	title?: string;
	id: number;
	tooltipId: number;
	ctxId: number;
	indent: string;
	dataPath?: string;
	fieldType: string;
	inTable: boolean;
}): string[] {
	const { name, title, id, tooltipId, ctxId, indent, dataPath, fieldType, inTable } = params;
	const sub = `${indent}  `;
	const lines = [
		`${indent}<items xsi:type="form:FormField">`,
		`${sub}<name>${escapeXml(name)}</name>`,
		`${sub}<id>${id}</id>`,
	];
	if (title && title !== name) {
		lines.push(
			`${sub}<title>`,
			`${sub}  <key>ru</key>`,
			`${sub}  <value>${escapeXml(title)}</value>`,
			`${sub}</title>`
		);
	}
	lines.push(
		`${sub}<visible>true</visible>`,
		`${sub}<enabled>true</enabled>`,
		`${sub}<userVisible>`,
		`${sub}  <common>true</common>`,
		`${sub}</userVisible>`
	);
	if (dataPath && dataPath.trim()) {
		lines.push(
			`${sub}<dataPath xsi:type="form:DataPath">`,
			`${sub}  <segments>${escapeXml(dataPath.trim())}</segments>`,
			`${sub}</dataPath>`
		);
	}
	lines.push(...buildExtendedTooltipLines(name, tooltipId, sub));
	lines.push(...buildContextMenuLines(name, ctxId, sub));
	lines.push(
		`${sub}<type>${escapeXml(fieldType)}</type>`,
		`${sub}<editMode>${inTable ? 'EnterOnInput' : 'Enter'}</editMode>`,
		`${sub}<showInHeader>true</showInHeader>`,
		`${sub}<headerHorizontalAlign>Left</headerHorizontalAlign>`,
		`${sub}<showInFooter>true</showInFooter>`,
		`${sub}<footerHorizontalAlign>Left</footerHorizontalAlign>`,
		...buildFieldExtInfoLines(fieldType, sub),
		`${indent}</items>`
	);
	return lines;
}

function buildFormItemXmlLines(params: {
	kind: AddFormItemKind;
	name: string;
	title: string;
	startId: number;
	indent: string;
	parentType?: string;
	dataPath?: string;
	fieldType?: string;
	isDynamicList?: boolean;
}): string[] {
	const { kind, name, title, startId, indent, parentType, dataPath, fieldType, isDynamicList } = params;
	const sub = `${indent}  `;
	let nextId = startId;
	const allocId = (): number => {
		const cur = nextId;
		nextId += 1;
		return cur;
	};
	const id = allocId();

	switch (kind) {
		case 'UsualGroup': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<title>`,
				`${sub}  <key>ru</key>`,
				`${sub}  <value>${escapeXml(title)}</value>`,
				`${sub}</title>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>UsualGroup</type>`,
				`${sub}<extInfo xsi:type="form:UsualGroupExtInfo">`,
				`${sub}  <group>HorizontalIfPossible</group>`,
				`${sub}  <representation>WeakSeparation</representation>`,
				`${sub}  <showLeftMargin>true</showLeftMargin>`,
				`${sub}  <united>true</united>`,
				`${sub}  <showTitle>true</showTitle>`,
				`${sub}  <throughAlign>Auto</throughAlign>`,
				`${sub}  <currentRowUse>Auto</currentRowUse>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'UsualGroupNotVisual': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>UsualGroup</type>`,
				`${sub}<extInfo xsi:type="form:UsualGroupExtInfo">`,
				`${sub}  <group>HorizontalIfPossible</group>`,
				`${sub}  <representation>None</representation>`,
				`${sub}  <showLeftMargin>true</showLeftMargin>`,
				`${sub}  <united>true</united>`,
				`${sub}  <showTitle>false</showTitle>`,
				`${sub}  <throughAlign>Auto</throughAlign>`,
				`${sub}  <currentRowUse>Auto</currentRowUse>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Pages': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>Pages</type>`,
				`${sub}<extInfo xsi:type="form:PagesGroupExtInfo">`,
				`${sub}  <pagesRepresentation>TabsOnTop</pagesRepresentation>`,
				`${sub}  <currentRowUse>Auto</currentRowUse>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Page': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<title>`,
				`${sub}  <key>ru</key>`,
				`${sub}  <value>${escapeXml(title)}</value>`,
				`${sub}</title>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>Page</type>`,
				`${sub}<extInfo xsi:type="form:PageGroupExtInfo">`,
				`${sub}  <group>Vertical</group>`,
				`${sub}  <showTitle>true</showTitle>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'CommandBar': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>CommandBar</type>`,
				`${sub}<extInfo xsi:type="form:CommandBarExtInfo">`,
				`${sub}  <horizontalAlign>Left</horizontalAlign>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Popup': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<title>`,
				`${sub}  <key>ru</key>`,
				`${sub}  <value>${escapeXml(title)}</value>`,
				`${sub}</title>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>Popup</type>`,
				`${sub}<extInfo xsi:type="form:PopupGroupExtInfo">`,
				`${sub}  <representation>Auto</representation>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'ButtonGroup': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>ButtonGroup</type>`,
				`${sub}<extInfo xsi:type="form:ButtonGroupExtInfo">`,
				`${sub}  <representation>Auto</representation>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'ColumnGroup': {
			const tooltipId = allocId();
			return [
				`${indent}<items xsi:type="form:FormGroup">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<title>`,
				`${sub}  <key>ru</key>`,
				`${sub}  <value>${escapeXml(title)}</value>`,
				`${sub}</title>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>ColumnGroup</type>`,
				`${sub}<extInfo xsi:type="form:ColumnGroupExtInfo">`,
				`${sub}  <group>Vertical</group>`,
				`${sub}  <showTitle>true</showTitle>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Button': {
			const tooltipId = allocId();
			const btnType = isCommandBarContainer(parentType) ? 'CommandBarButton' : 'UsualButton';
			return [
				`${indent}<items xsi:type="form:Button">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tooltipId, sub),
				`${sub}<type>${btnType}</type>`,
				`${sub}<representation>Auto</representation>`,
				`${sub}<autoMaxWidth>true</autoMaxWidth>`,
				`${sub}<autoMaxHeight>true</autoMaxHeight>`,
				`${sub}<placementArea>UserCmds</placementArea>`,
				`${indent}</items>`,
			];
		}
		case 'Table': {
			const autoCmdId = allocId();
			const ssId = allocId();
			const ssTipId = allocId();
			const ssCtxId = allocId();
			const vsId = allocId();
			const vsTipId = allocId();
			const vsCtxId = allocId();
			const scId = allocId();
			const scTipId = allocId();
			const scCtxId = allocId();
			const tipId = allocId();
			const ctxId = allocId();
			const sub2 = `${sub}  `;
			const lines = [
				`${indent}<items xsi:type="form:Table">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
			];
			if (dataPath && dataPath.trim()) {
				lines.push(
					`${sub}<dataPath xsi:type="form:DataPath">`,
					`${sub}  <segments>${escapeXml(dataPath.trim())}</segments>`,
					`${sub}</dataPath>`
				);
			}
			lines.push(
				`${sub}<titleLocation>None</titleLocation>`,
				`${sub}<autoCommandBar>`,
				`${sub2}<name>${escapeXml(name)}КоманднаяПанель</name>`,
				`${sub2}<id>${autoCmdId}</id>`,
				`${sub2}<horizontalAlign>Left</horizontalAlign>`,
				`${sub2}<autoFill>true</autoFill>`,
				`${sub}</autoCommandBar>`,
				`${sub}<searchStringAddition>`,
				`${sub2}<name>${escapeXml(name)}СтрокаПоиска</name>`,
				`${sub2}<id>${ssId}</id>`,
				...buildExtendedTooltipLines(`${name}СтрокаПоиска`, ssTipId, sub2),
				...buildContextMenuLines(`${name}СтрокаПоиска`, ssCtxId, sub2),
				`${sub2}<source>${escapeXml(name)}</source>`,
				`${sub2}<extInfo xsi:type="form:SearchStringAdditionExtInfo">`,
				`${sub2}  <autoMaxWidth>true</autoMaxWidth>`,
				`${sub2}</extInfo>`,
				`${sub}</searchStringAddition>`,
				`${sub}<viewStatusAddition>`,
				`${sub2}<name>${escapeXml(name)}СостояниеПросмотра</name>`,
				`${sub2}<id>${vsId}</id>`,
				...buildExtendedTooltipLines(`${name}СостояниеПросмотра`, vsTipId, sub2),
				...buildContextMenuLines(`${name}СостояниеПросмотра`, vsCtxId, sub2),
				`${sub2}<type>ViewStatusAddition</type>`,
				`${sub2}<source>${escapeXml(name)}</source>`,
				`${sub2}<extInfo xsi:type="form:ViewStatusAdditionExtInfo">`,
				`${sub2}  <autoMaxWidth>true</autoMaxWidth>`,
				`${sub2}</extInfo>`,
				`${sub}</viewStatusAddition>`,
				`${sub}<searchControlAddition>`,
				`${sub2}<name>${escapeXml(name)}УправлениеПоиском</name>`,
				`${sub2}<id>${scId}</id>`,
				...buildExtendedTooltipLines(`${name}УправлениеПоиском`, scTipId, sub2),
				...buildContextMenuLines(`${name}УправлениеПоиском`, scCtxId, sub2),
				`${sub2}<type>SearchControlAddition</type>`,
				`${sub2}<source>${escapeXml(name)}</source>`,
				`${sub2}<extInfo xsi:type="form:SearchControlAdditionExtInfo">`,
				`${sub2}  <autoMaxWidth>true</autoMaxWidth>`,
				`${sub2}</extInfo>`,
				`${sub}</searchControlAddition>`,
				...buildExtendedTooltipLines(name, tipId, sub),
				...buildContextMenuLines(name, ctxId, sub),
				`${sub}<representation>HierarchicalList</representation>`,
				`${sub}<changeRowSet>true</changeRowSet>`,
				`${sub}<changeRowOrder>true</changeRowOrder>`,
				`${sub}<autoMaxWidth>true</autoMaxWidth>`,
				`${sub}<autoMaxHeight>true</autoMaxHeight>`,
				`${sub}<autoMaxRowsCount>true</autoMaxRowsCount>`,
				`${sub}<selectionMode>MultiRow</selectionMode>`,
				`${sub}<header>true</header>`,
				`${sub}<headerHeight>1</headerHeight>`,
				`${sub}<footerHeight>1</footerHeight>`,
				`${sub}<horizontalScrollBar>AutoUse</horizontalScrollBar>`,
				`${sub}<verticalScrollBar>AutoUse</verticalScrollBar>`,
				`${sub}<horizontalLines>true</horizontalLines>`,
				`${sub}<verticalLines>true</verticalLines>`,
				`${sub}<useAlternationRowColor>true</useAlternationRowColor>`,
				`${sub}<searchOnInput>Auto</searchOnInput>`,
				`${sub}<initialListView>Auto</initialListView>`,
				`${sub}<horizontalStretch>true</horizontalStretch>`,
				`${sub}<verticalStretch>true</verticalStretch>`,
				`${sub}<fileDragMode>AsFileRef</fileDragMode>`
			);
			if (isDynamicList) {
				lines.push(
					`${sub}<extInfo xsi:type="form:DynamicListTableExtInfo">`,
					`${sub2}<autoRefreshPeriod>60</autoRefreshPeriod>`,
					`${sub2}<showRoot>true</showRoot>`,
					`${sub2}<allowGettingCurrentRowURL>true</allowGettingCurrentRowURL>`,
					`${sub}</extInfo>`
				);
			} else if (dataPath) {
				lines.push(
					`${sub}<autoInsertNewRow>true</autoInsertNewRow>`,
					`${sub}<enableStartDrag>true</enableStartDrag>`,
					`${sub}<enableDrag>true</enableDrag>`,
					`${sub}<rowFilter xsi:type="core:UndefinedValue"/>`
				);
			}
			lines.push(`${indent}</items>`);
			return lines;
		}
		case 'LabelDecoration': {
			const tipId = allocId();
			const ctxId = allocId();
			return [
				`${indent}<items xsi:type="form:Decoration">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<title>`,
				`${sub}  <key>ru</key>`,
				`${sub}  <value>${escapeXml(title)}</value>`,
				`${sub}</title>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tipId, sub),
				...buildContextMenuLines(name, ctxId, sub),
				`${sub}<type>Label</type>`,
				`${sub}<autoMaxWidth>true</autoMaxWidth>`,
				`${sub}<autoMaxHeight>true</autoMaxHeight>`,
				`${sub}<extInfo xsi:type="form:LabelDecorationExtInfo">`,
				`${sub}  <horizontalAlign>Left</horizontalAlign>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'PictureDecoration': {
			const tipId = allocId();
			const ctxId = allocId();
			return [
				`${indent}<items xsi:type="form:Decoration">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tipId, sub),
				...buildContextMenuLines(name, ctxId, sub),
				`${sub}<type>Picture</type>`,
				`${sub}<autoMaxWidth>true</autoMaxWidth>`,
				`${sub}<autoMaxHeight>true</autoMaxHeight>`,
				`${sub}<extInfo xsi:type="form:PictureDecorationExtInfo">`,
				`${sub}  <pictureSize>RealSize</pictureSize>`,
				`${sub}  <fileDragMode>AsFileRef</fileDragMode>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Addition': {
			const tipId = allocId();
			const ctxId = allocId();
			return [
				`${indent}<items xsi:type="form:Addition">`,
				`${sub}<name>${escapeXml(name)}</name>`,
				`${sub}<id>${id}</id>`,
				`${sub}<visible>true</visible>`,
				`${sub}<enabled>true</enabled>`,
				`${sub}<userVisible>`,
				`${sub}  <common>true</common>`,
				`${sub}</userVisible>`,
				...buildExtendedTooltipLines(name, tipId, sub),
				...buildContextMenuLines(name, ctxId, sub),
				`${sub}<type>SearchStringAddition</type>`,
				`${sub}<extInfo xsi:type="form:SearchStringAdditionExtInfo">`,
				`${sub}  <autoMaxWidth>true</autoMaxWidth>`,
				`${sub}</extInfo>`,
				`${indent}</items>`,
			];
		}
		case 'Field':
		case 'InputField':
		default: {
			const tooltipId = allocId();
			const ctxId = allocId();
			const inTable = parentType === 'Table' || parentType === 'ColumnGroup';
			const resolvedFieldType = (fieldType ?? '').trim() || 'InputField';
			return buildFormFieldXmlLines({
				name,
				id,
				tooltipId,
				ctxId,
				indent,
				dataPath,
				fieldType: resolvedFieldType,
				inTable,
			});
		}
	}
}

/** Добавляет новый элемент (любого вида EDT) в `Form.form`. */
export function addEdtFormItem(formXml: string, input: AddFormItemInput): string {
	const name = (input.name ?? '').trim() || suggestEdtFormItemName(formXml, input.kind);
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name)) {
		throw new Error(`Недопустимое имя элемента формы: «${name}».`);
	}
	if (collectAllNames(formXml).has(name.toLowerCase())) {
		throw new Error(`Элемент или объект с именем «${name}» уже существует на форме.`);
	}

	const roots = scanEdtFormItems(formXml);
	let insertAt = -1;
	let indent = '  ';
	let parentType: string | undefined;

	if (input.afterItemName) {
		const afterLoc = findItemByName(roots, input.afterItemName);
		if (afterLoc) {
			indent = afterLoc.node.indent;
			const nlPos = formXml.indexOf('\n', afterLoc.node.end);
			insertAt = nlPos === -1 ? afterLoc.node.end : nlPos + 1;
			if (afterLoc.node.parentName) {
				parentType = findItemByName(roots, afterLoc.node.parentName)?.node.itemType;
			}
		}
	}
	if (insertAt === -1 && input.parentName) {
		const parentLoc = findItemByName(roots, input.parentName);
		if (parentLoc) {
			parentType = parentLoc.node.itemType;
			indent = `${parentLoc.node.indent}  `;
			if (parentLoc.node.children.length > 0) {
				const last = parentLoc.node.children[parentLoc.node.children.length - 1];
				const nlPos = formXml.indexOf('\n', last.end);
				insertAt = nlPos === -1 ? last.end : nlPos + 1;
			} else {
				const emptyInsert = findEmptyContainerInsertOffset(formXml, parentLoc.node);
				if (emptyInsert !== undefined) {
					insertAt = emptyInsert;
				}
			}
		}
	}
	if (insertAt === -1) {
		if (roots.length > 0) {
			const last = roots[roots.length - 1];
			indent = last.indent;
			const nlPos = formXml.indexOf('\n', last.end);
			insertAt = nlPos === -1 ? last.end : nlPos + 1;
		} else {
			for (const anchor of ['<autoCommandBar', '<attributes>', '<formCommands>', '<parameters>', '<commandInterface>', '</form:Form>']) {
				const idx = formXml.indexOf(anchor);
				if (idx !== -1) {
					insertAt = formXml.lastIndexOf('\n', idx) + 1;
					break;
				}
			}
		}
	}
	if (insertAt === -1) {
		throw new Error('Не найден подходящий узел для вставки элемента в Form.form.');
	}

	const startId = nextEdtFormItemId(formXml);
	const title = (input.title ?? '').trim() || name;
	const lines = buildFormItemXmlLines({
		kind: input.kind,
		name,
		title,
		startId,
		indent,
		parentType,
		dataPath: input.dataPath,
		fieldType: input.fieldType,
		isDynamicList: input.isDynamicList,
	});

	const block = `${lines.join('\n')}\n`;
	let updated = formXml.slice(0, insertAt) + block + formXml.slice(insertAt);
	if (block.includes('core:')) {
		updated = ensureXmlNamespace(updated, 'core', 'http://g5.1c.ru/v8/dt/mcore');
	}
	return updated;
}

/**
 * Автоматически заполняет (и при необходимости пересоздаёт) колонки элемента `Table`
 * в EDT `Form.form` по описанию колонок источника данных (`DynamicList`, `ValueTable`,
 * `ValueTree` или табличной части объекта).
 */
export function replaceEdtTableColumns(
	formXml: string,
	tableName: string,
	tableDataPath: string,
	columns: readonly TableColumnSeed[],
	options: { isDynamicList: boolean; clearExistingNonGroups?: boolean }
): { xml: string; addedNames: string[] } {
	let currentXml = formXml;
	const roots0 = scanEdtFormItems(currentXml);
	const tableLoc0 = findItemByName(roots0, tableName);
	if (!tableLoc0) {
		throw new Error(`Таблица «${tableName}» не найдена на форме.`);
	}

	if (options.clearExistingNonGroups !== false) {
		// Удаляем прямые дочерние колонки (не группы) с конца к началу, чтобы не смещать индексы
		const directNonGroups = tableLoc0.node.children.filter(
			(child) => child.xsiType !== 'form:FormGroup'
		);
		for (let i = directNonGroups.length - 1; i >= 0; i -= 1) {
			const { delStart, delEnd } = lineRemovalRange(currentXml, directNonGroups[i]);
			currentXml = currentXml.slice(0, delStart) + currentXml.slice(delEnd);
		}
	}

	const roots = scanEdtFormItems(currentXml);
	const tableLoc = findItemByName(roots, tableName);
	if (!tableLoc) {
		throw new Error(`Таблица «${tableName}» не найдена после очистки колонок.`);
	}

	let insertAt: number | undefined;
	if (tableLoc.node.children.length > 0) {
		const lastChild = tableLoc.node.children[tableLoc.node.children.length - 1];
		const nlPos = currentXml.indexOf('\n', lastChild.end);
		insertAt = nlPos === -1 ? lastChild.end : nlPos + 1;
	} else {
		insertAt = findEmptyContainerInsertOffset(currentXml, tableLoc.node);
	}
	if (insertAt === undefined) {
		throw new Error(`Не найдена точка вставки колонок в таблице «${tableName}».`);
	}

	const existingNames = collectAllNames(currentXml);
	let nextId = nextEdtFormItemId(currentXml);
	const colIndent = `${tableLoc.node.indent}  `;
	const addedNames: string[] = [];
	const allLines: string[] = [];

	for (const col of columns) {
		const colBase = (col.name || '').trim();
		if (!colBase) {
			continue;
		}
		const colItemName = makeUniqueName(existingNames, `${tableName}${colBase}`);
		const fieldType = getDefaultFieldTypeForDataType(col.types ?? [], options.isDynamicList);
		const id = nextId;
		const tooltipId = nextId + 1;
		const ctxId = nextId + 2;
		nextId += 3;

		const colDataPath = `${tableDataPath}.${colBase}`;
		const lines = buildFormFieldXmlLines({
			name: colItemName,
			title: col.title && col.title !== colBase ? col.title : undefined,
			id,
			tooltipId,
			ctxId,
			indent: colIndent,
			dataPath: colDataPath,
			fieldType,
			inTable: true,
		});
		allLines.push(...lines);
		addedNames.push(colItemName);
	}

	if (allLines.length === 0) {
		return { xml: currentXml, addedNames: [] };
	}

	const block = `${allLines.join('\n')}\n`;
	return {
		xml: currentXml.slice(0, insertAt) + block + currentXml.slice(insertAt),
		addedNames,
	};
}

/** Удаляет элемент `<items>` (и всё его поддерево) из EDT `Form.form`. */
export function deleteEdtFormItem(formXml: string, itemName: string): string {
	const roots = scanEdtFormItems(formXml);
	const located = findItemByName(roots, itemName);
	if (!located) {
		throw new Error(`Элемент формы «${itemName}» не найден.`);
	}
	const { delStart, delEnd } = lineRemovalRange(formXml, located.node);
	return formXml.slice(0, delStart) + formXml.slice(delEnd);
}
