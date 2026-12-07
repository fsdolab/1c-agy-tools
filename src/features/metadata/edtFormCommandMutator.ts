/**
 * Чтение и мутация команд формы (`<formCommands>`), параметров (`<parameters>`)
 * и исключённых стандартных команд (`<excludedCommands>`) в формате 1C:EDT `Form.form`
 * (Clean-Room по `FormCommand.java`, `FormParameter.java` и `FeatureNames_ru.properties`).
 * @module edtFormCommandMutator
 */

import { buildValueTypeXml, parseValueTypeXml, type ParsedValueType, type ValueTypeQualifiers } from './edtFormAttributeMutator';

export interface EdtFormCommandDetails {
	readonly name: string;
	readonly title: string;
	readonly id: number;
	readonly toolTip: string;
	readonly use: string;
	readonly shortcut: string;
	readonly picture: string;
	readonly action: string;
	readonly actionPurpose: string;
	readonly representation: string;
	readonly modifiesStoredData: boolean;
	readonly currentRowUse: string;
	readonly selectedRowsUse: string;
	readonly functionalOptions: string;
	readonly comment: string;
}

export interface FormCommandInput {
	readonly name: string;
	readonly title?: string;
	readonly toolTip?: string;
	readonly action?: string;
	readonly shortcut?: string;
	readonly picture?: string;
	readonly representation?: string;
	readonly modifiesStoredData?: boolean;
	readonly currentRowUse?: string;
	readonly selectedRowsUse?: string;
	readonly use?: string;
	readonly comment?: string;
}

export interface FormCommandUpdate {
	readonly name?: string;
	readonly title?: string;
	readonly toolTip?: string;
	readonly action?: string;
	readonly actionPurpose?: string;
	readonly shortcut?: string;
	readonly picture?: string;
	readonly representation?: string;
	readonly modifiesStoredData?: boolean;
	readonly currentRowUse?: string;
	readonly selectedRowsUse?: string;
	readonly use?: string;
	readonly functionalOptions?: string;
	readonly comment?: string;
}

export interface EdtFormParameterDetails {
	readonly name: string;
	readonly valueType: ParsedValueType;
	readonly keyParameter: boolean;
	readonly comment: string;
}

export interface FormParameterInput {
	readonly name: string;
	readonly type?: string;
	readonly types?: readonly string[];
	readonly qualifiers?: ValueTypeQualifiers;
	readonly keyParameter?: boolean;
	readonly comment?: string;
}

export interface FormParameterUpdate {
	readonly name?: string;
	readonly type?: string;
	readonly types?: readonly string[];
	readonly qualifiers?: ValueTypeQualifiers;
	readonly keyParameter?: boolean;
	readonly comment?: string;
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

function findTopLevelBlocks(
	formXml: string,
	tagName: 'formCommands' | 'parameters'
): Array<{ start: number; end: number; block: string; name: string; id: number }> {
	const out: Array<{ start: number; end: number; block: string; name: string; id: number }> = [];
	const openRe = new RegExp(`<${tagName}\\b[^>]*>`, 'g');
	const closeTag = `</${tagName}>`;
	let match: RegExpExecArray | null;
	while ((match = openRe.exec(formXml)) !== null) {
		const start = match.index;
		const closeIdx = formXml.indexOf(closeTag, start);
		if (closeIdx === -1) {
			break;
		}
		const end = closeIdx + closeTag.length;
		const block = formXml.slice(start, end);
		const lineStart = formXml.lastIndexOf('\n', start) + 1;
		const indent = formXml.slice(lineStart, start);
		if (indent.length <= 4) {
			const nameMatch = /<name>([^<]*)<\/name>/.exec(block);
			const idMatch = /<id>(\d+)<\/id>/.exec(block);
			out.push({
				start,
				end,
				block,
				name: nameMatch ? nameMatch[1] : '',
				id: idMatch ? Number(idMatch[1]) : 0,
			});
		}
		openRe.lastIndex = end;
	}
	return out;
}

function readLocalizedValue(block: string, tagName: 'title' | 'toolTip'): string {
	const re = new RegExp(`<${tagName}>[\\s\\S]*?<value>([^<]*)</value>[\\s\\S]*?</${tagName}>`);
	return re.exec(block)?.[1] ?? '';
}

function readScalarTag(block: string, tagName: string): string {
	const re = new RegExp(`<${tagName}>([^<]*)</${tagName}>`);
	return re.exec(block)?.[1] ?? '';
}

function readTopLevelNameTag(block: string): string {
	// Берём первый <name> блока до вложенных <action>/<handler>
	const head = block.split(/<action\b|<use\b|<picture\b|<functionalOptions\b/)[0] ?? block;
	return /<name>([^<]*)<\/name>/.exec(head)?.[1] ?? '';
}

function upsertLocalizedTag(block: string, tagName: 'title' | 'toolTip', value: string, indent: string): string {
	const re = new RegExp(`\\n?\\s*<${tagName}>[\\s\\S]*?</${tagName}>`);
	const trimmed = value.trim();
	if (!trimmed) {
		return block.replace(re, '');
	}
	const replacement = `${indent}<${tagName}>\n${indent}  <key>ru</key>\n${indent}  <value>${escapeXml(trimmed)}</value>\n${indent}</${tagName}>`;
	if (re.test(block)) {
		return block.replace(re, `\n${replacement}`);
	}
	const anchor = tagName === 'title' ? /(<name>[^<]*<\/name>)/ : /(<id>\d+<\/id>|<name>[^<]*<\/name>)/;
	return block.replace(anchor, `$1\n${replacement}`);
}

function upsertScalarTag(
	block: string,
	tagName: string,
	value: string | undefined,
	indent: string,
	closingTag: '</formCommands>' | '</parameters>'
): string {
	const re = new RegExp(`\\n?\\s*<${tagName}>[^<]*</${tagName}>`);
	const trimmed = (value ?? '').trim();
	if (!trimmed) {
		return block.replace(re, '');
	}
	const xml = `${indent}<${tagName}>${escapeXml(trimmed)}</${tagName}>`;
	if (re.test(block)) {
		return block.replace(re, `\n${xml}`);
	}
	return block.replace(closingTag, `${xml.trimStart()}\n  ${closingTag}`);
}

/** Читает полные свойства всех `<formCommands>` из EDT `Form.form`. */
export function readEdtFormCommands(formXml: string): EdtFormCommandDetails[] {
	return findTopLevelBlocks(formXml, 'formCommands').map(({ block, id }) => {
		const actionBlock = /<action\b[^>]*>[\s\S]*?<\/action>/.exec(block)?.[0] ?? '';
		const actionName = /<handler>\s*<name>([^<]*)<\/name>\s*<\/handler>/.exec(actionBlock)?.[1] ?? '';
		const picture = /<picture>([^<]*)<\/picture>/.exec(block)?.[1] ?? '';
		const useBlock = /<use>([\s\S]*?)<\/use>/.exec(block)?.[1] ?? '';
		const useCommon = /<common>(true|false)<\/common>/.exec(useBlock)?.[1];
		const foList = [...block.matchAll(/<functionalOptions>([^<]+)<\/functionalOptions>/g)].map((m) => m[1]);
		const name = readTopLevelNameTag(block);
		return {
			name,
			title: readLocalizedValue(block, 'title'),
			id,
			toolTip: readLocalizedValue(block, 'toolTip'),
			use: useCommon ?? 'true',
			shortcut: readScalarTag(block, 'shortcut'),
			picture,
			action: actionName,
			actionPurpose: readScalarTag(block, 'actionPurpose') || 'Perform',
			representation: readScalarTag(block, 'representation') || 'Auto',
			modifiesStoredData: /<modifiesStoredData>true<\/modifiesStoredData>/.test(block),
			currentRowUse: readScalarTag(block, 'currentRowUse') || 'Auto',
			selectedRowsUse: readScalarTag(block, 'selectedRowsUse') || 'Auto',
			functionalOptions: foList.join(', '),
			comment: readScalarTag(block, 'comment'),
		};
	});
}

/** Предлагает свободное имя новой команды формы (`Команда1`, `Команда2`, ...). */
export function suggestEdtFormCommandName(formXml: string, base = 'Команда'): string {
	const existing = new Set(readEdtFormCommands(formXml).map((c) => c.name.toLowerCase()));
	for (let i = 1; i < 1000; i += 1) {
		const candidate = `${base}${i}`;
		if (!existing.has(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return `${base}${Date.now()}`;
}

/** Добавляет команду формы `<formCommands>` в EDT `Form.form`. */
export function addEdtFormCommand(formXml: string, input: FormCommandInput): string {
	const name = input.name.trim();
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name)) {
		throw new Error(`Недопустимое имя команды формы: «${input.name}».`);
	}
	const existing = findTopLevelBlocks(formXml, 'formCommands');
	if (existing.some((b) => readTopLevelNameTag(b.block).toLowerCase() === name.toLowerCase())) {
		throw new Error(`Команда «${name}» уже существует на форме.`);
	}
	const nextId = existing.reduce((max, b) => Math.max(max, b.id), 0) + 1;
	const title = (input.title ?? '').trim() || name;
	const action = (input.action ?? '').trim();
	const lines = [
		'  <formCommands>',
		`    <name>${escapeXml(name)}</name>`,
		'    <title>',
		'      <key>ru</key>',
		`      <value>${escapeXml(title)}</value>`,
		'    </title>',
		`    <id>${nextId}</id>`,
		...(input.toolTip?.trim()
			? ['    <toolTip>', '      <key>ru</key>', `      <value>${escapeXml(input.toolTip.trim())}</value>`, '    </toolTip>']
			: []),
		'    <use>',
		`      <common>${input.use === 'false' ? 'false' : 'true'}</common>`,
		'    </use>',
		...(input.shortcut?.trim() ? [`    <shortcut>${escapeXml(input.shortcut.trim())}</shortcut>`] : []),
		...(action
			? [
					'    <action xsi:type="form:FormCommandHandlerContainer">',
					'      <handler>',
					`        <name>${escapeXml(action)}</name>`,
					'      </handler>',
					'    </action>',
				]
			: []),
		...(input.modifiesStoredData ? ['    <modifiesStoredData>true</modifiesStoredData>'] : []),
		...(input.representation && input.representation !== 'Auto'
			? [`    <representation>${escapeXml(input.representation)}</representation>`]
			: []),
		`    <currentRowUse>${escapeXml(input.currentRowUse || 'DontUse')}</currentRowUse>`,
		...(input.selectedRowsUse && input.selectedRowsUse !== 'Auto'
			? [`    <selectedRowsUse>${escapeXml(input.selectedRowsUse)}</selectedRowsUse>`]
			: []),
		...(input.comment?.trim() ? [`    <comment>${escapeXml(input.comment.trim())}</comment>`] : []),
		'  </formCommands>',
	];
	const block = `${lines.join('\n')}\n`;

	if (existing.length > 0) {
		const last = existing[existing.length - 1];
		const lineEnd = formXml.indexOf('\n', last.end);
		const insertAt = lineEnd === -1 ? last.end : lineEnd + 1;
		return formXml.slice(0, insertAt) + block + formXml.slice(insertAt);
	}
	for (const anchor of ['<parameters>', '<commandInterface>', '<extInfo', '</form:Form>']) {
		const idx = formXml.indexOf(anchor);
		if (idx !== -1) {
			const lineStart = formXml.lastIndexOf('\n', idx) + 1;
			return formXml.slice(0, lineStart) + block + formXml.slice(lineStart);
		}
	}
	throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
}

/** Обновляет свойства команды формы `<formCommands>` в EDT `Form.form`. */
export function updateEdtFormCommand(formXml: string, currentName: string, updates: FormCommandUpdate): string {
	const blocks = findTopLevelBlocks(formXml, 'formCommands');
	const target = blocks.find((b) => readTopLevelNameTag(b.block) === currentName);
	if (!target) {
		throw new Error(`Команда «${currentName}» не найдена в Form.form.`);
	}
	let block = target.block;

	if (updates.name !== undefined && updates.name.trim() && updates.name.trim() !== currentName) {
		const nextName = updates.name.trim();
		if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(nextName)) {
			throw new Error(`Недопустимое имя команды формы: «${updates.name}».`);
		}
		if (blocks.some((b) => readTopLevelNameTag(b.block).toLowerCase() === nextName.toLowerCase() && b !== target)) {
			throw new Error(`Команда «${nextName}» уже существует на форме.`);
		}
		block = block.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(nextName)}</name>`);
	}

	if (updates.title !== undefined) {
		block = upsertLocalizedTag(block, 'title', updates.title, '    ');
	}
	if (updates.toolTip !== undefined) {
		block = upsertLocalizedTag(block, 'toolTip', updates.toolTip, '    ');
	}
	if (updates.use !== undefined) {
		const commonVal = updates.use === 'false' ? 'false' : 'true';
		if (/<use>[\s\S]*?<\/use>/.test(block)) {
			block = block.replace(/<use>[\s\S]*?<\/use>/, `<use>\n      <common>${commonVal}</common>\n    </use>`);
		} else {
			block = block.replace('</formCommands>', `  <use>\n      <common>${commonVal}</common>\n    </use>\n  </formCommands>`);
		}
	}
	if (updates.action !== undefined) {
		const handler = updates.action.trim();
		const actionRe = /\n?\s*<action\b[^>]*>[\s\S]*?<\/action>/;
		if (!handler) {
			block = block.replace(actionRe, '');
		} else {
			const actionXml = [
				'    <action xsi:type="form:FormCommandHandlerContainer">',
				'      <handler>',
				`        <name>${escapeXml(handler)}</name>`,
				'      </handler>',
				'    </action>',
			].join('\n');
			if (actionRe.test(block)) {
				block = block.replace(actionRe, `\n${actionXml}`);
			} else {
				block = block.replace('</formCommands>', `  ${actionXml.trimStart()}\n  </formCommands>`);
			}
		}
	}
	if (updates.picture !== undefined) {
		const pic = updates.picture.trim();
		const picRe = /\n?\s*<picture\b[^>]*>[\s\S]*?<\/picture>/;
		if (!pic) {
			block = block.replace(picRe, '');
		} else {
			const picXml = `    <picture xsi:type="core:PictureRef">\n      <picture>${escapeXml(pic)}</picture>\n    </picture>`;
			block = picRe.test(block)
				? block.replace(picRe, `\n${picXml}`)
				: block.replace('</formCommands>', `  ${picXml.trimStart()}\n  </formCommands>`);
		}
	}
	if (updates.shortcut !== undefined) {
		block = upsertScalarTag(block, 'shortcut', updates.shortcut, '    ', '</formCommands>');
	}
	if (updates.actionPurpose !== undefined) {
		block = upsertScalarTag(
			block,
			'actionPurpose',
			updates.actionPurpose === 'Perform' ? '' : updates.actionPurpose,
			'    ',
			'</formCommands>'
		);
	}
	if (updates.representation !== undefined) {
		block = upsertScalarTag(
			block,
			'representation',
			updates.representation === 'Auto' ? '' : updates.representation,
			'    ',
			'</formCommands>'
		);
	}
	if (updates.modifiesStoredData !== undefined) {
		block = upsertScalarTag(
			block,
			'modifiesStoredData',
			updates.modifiesStoredData ? 'true' : '',
			'    ',
			'</formCommands>'
		);
	}
	if (updates.currentRowUse !== undefined) {
		block = upsertScalarTag(
			block,
			'currentRowUse',
			updates.currentRowUse === 'Auto' ? '' : updates.currentRowUse,
			'    ',
			'</formCommands>'
		);
	}
	if (updates.selectedRowsUse !== undefined) {
		block = upsertScalarTag(
			block,
			'selectedRowsUse',
			updates.selectedRowsUse === 'Auto' ? '' : updates.selectedRowsUse,
			'    ',
			'</formCommands>'
		);
	}
	if (updates.comment !== undefined) {
		block = upsertScalarTag(block, 'comment', updates.comment, '    ', '</formCommands>');
	}

	return formXml.slice(0, target.start) + block + formXml.slice(target.end);
}

/** Удаляет команду формы `<formCommands>` из EDT `Form.form`. */
export function deleteEdtFormCommand(formXml: string, commandName: string): string {
	const blocks = findTopLevelBlocks(formXml, 'formCommands');
	const target = blocks.find((b) => readTopLevelNameTag(b.block) === commandName);
	if (!target) {
		throw new Error(`Команда «${commandName}» не найдена в Form.form.`);
	}
	const lineStart = formXml.lastIndexOf('\n', target.start);
	const removeFrom = lineStart === -1 ? target.start : lineStart;
	return formXml.slice(0, removeFrom) + formXml.slice(target.end);
}

/** Читает параметры `<parameters>` из EDT `Form.form`. */
export function readEdtFormParameters(formXml: string): EdtFormParameterDetails[] {
	return findTopLevelBlocks(formXml, 'parameters').map(({ block }) => ({
		name: readTopLevelNameTag(block),
		valueType: parseValueTypeXml(block),
		keyParameter: /<keyParameter>true<\/keyParameter>/.test(block),
		comment: readScalarTag(block, 'comment'),
	}));
}

/** Предлагает свободное имя нового параметра формы (`Параметр1`, `Параметр2`, ...). */
export function suggestEdtFormParameterName(formXml: string, base = 'Параметр'): string {
	const existing = new Set(readEdtFormParameters(formXml).map((p) => p.name.toLowerCase()));
	for (let i = 1; i < 1000; i += 1) {
		const candidate = `${base}${i}`;
		if (!existing.has(candidate.toLowerCase())) {
			return candidate;
		}
	}
	return `${base}${Date.now()}`;
}

/** Добавляет параметр формы `<parameters>` в EDT `Form.form`. */
export function addEdtFormParameter(formXml: string, input: FormParameterInput): string {
	const name = input.name.trim();
	if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(name)) {
		throw new Error(`Недопустимое имя параметра формы: «${input.name}».`);
	}
	const existing = findTopLevelBlocks(formXml, 'parameters');
	if (existing.some((b) => readTopLevelNameTag(b.block).toLowerCase() === name.toLowerCase())) {
		throw new Error(`Параметр «${name}» уже существует на форме.`);
	}
	const lines = [
		'  <parameters>',
		`    <name>${escapeXml(name)}</name>`,
		buildValueTypeXml(
			{
				type: input.type,
				types: input.types,
				qualifiers: input.qualifiers,
			},
			'    '
		),
		...(input.keyParameter ? ['    <keyParameter>true</keyParameter>'] : []),
		...(input.comment?.trim() ? [`    <comment>${escapeXml(input.comment.trim())}</comment>`] : []),
		'  </parameters>',
	];
	const block = `${lines.join('\n')}\n`;

	if (existing.length > 0) {
		const last = existing[existing.length - 1];
		const lineEnd = formXml.indexOf('\n', last.end);
		const insertAt = lineEnd === -1 ? last.end : lineEnd + 1;
		return formXml.slice(0, insertAt) + block + formXml.slice(insertAt);
	}
	for (const anchor of ['<commandInterface>', '<extInfo', '</form:Form>']) {
		const idx = formXml.indexOf(anchor);
		if (idx !== -1) {
			const lineStart = formXml.lastIndexOf('\n', idx) + 1;
			return formXml.slice(0, lineStart) + block + formXml.slice(lineStart);
		}
	}
	throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
}

/** Обновляет параметр формы `<parameters>` в EDT `Form.form`. */
export function updateEdtFormParameter(formXml: string, currentName: string, updates: FormParameterUpdate): string {
	const blocks = findTopLevelBlocks(formXml, 'parameters');
	const target = blocks.find((b) => readTopLevelNameTag(b.block) === currentName);
	if (!target) {
		throw new Error(`Параметр «${currentName}» не найден в Form.form.`);
	}
	let block = target.block;

	if (updates.name !== undefined && updates.name.trim() && updates.name.trim() !== currentName) {
		const nextName = updates.name.trim();
		if (!/^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/.test(nextName)) {
			throw new Error(`Недопустимое имя параметра формы: «${updates.name}».`);
		}
		if (blocks.some((b) => readTopLevelNameTag(b.block).toLowerCase() === nextName.toLowerCase() && b !== target)) {
			throw new Error(`Параметр «${nextName}» уже существует на форме.`);
		}
		block = block.replace(/<name>[^<]*<\/name>/, `<name>${escapeXml(nextName)}</name>`);
	}

	const hasTypeUpdate =
		(updates.types !== undefined && updates.types.length > 0) ||
		updates.type !== undefined ||
		updates.qualifiers !== undefined;
	if (hasTypeUpdate) {
		const existingParsed = parseValueTypeXml(block);
		const nextTypes = updates.types ?? (updates.type ? updates.type.split(',').map((s) => s.trim()).filter(Boolean) : existingParsed.types);
		const vtXml = buildValueTypeXml(
			{
				types: nextTypes,
				qualifiers: { ...existingParsed.qualifiers, ...(updates.qualifiers ?? {}) },
			},
			'    '
		).trimStart();
		if (/<valueType(?:\s*\/>|>[\s\S]*?<\/valueType>)/.test(block)) {
			block = block.replace(/<valueType(?:\s*\/>|>[\s\S]*?<\/valueType>)/, vtXml);
		} else {
			block = block.replace(/(<name>[^<]*<\/name>)/, `$1\n    ${vtXml}`);
		}
	}

	if (updates.keyParameter !== undefined) {
		block = upsertScalarTag(block, 'keyParameter', updates.keyParameter ? 'true' : '', '    ', '</parameters>');
	}
	if (updates.comment !== undefined) {
		block = upsertScalarTag(block, 'comment', updates.comment, '    ', '</parameters>');
	}

	return formXml.slice(0, target.start) + block + formXml.slice(target.end);
}

/** Удаляет параметр формы `<parameters>` из EDT `Form.form`. */
export function deleteEdtFormParameter(formXml: string, paramName: string): string {
	const blocks = findTopLevelBlocks(formXml, 'parameters');
	const target = blocks.find((b) => readTopLevelNameTag(b.block) === paramName);
	if (!target) {
		throw new Error(`Параметр «${paramName}» не найден в Form.form.`);
	}
	const lineStart = formXml.lastIndexOf('\n', target.start);
	const removeFrom = lineStart === -1 ? target.start : lineStart;
	return formXml.slice(0, removeFrom) + formXml.slice(target.end);
}

/** Переключает стандартную команду в `<excludedCommands>` формы в EDT `Form.form`. */
export function toggleEdtExcludedCommand(formXml: string, commandRef: string, excluded: boolean): string {
	const trimmed = commandRef.trim();
	if (!trimmed) {
		return formXml;
	}
	const tagRe = new RegExp(`\\r?\\n?\\s*<excludedCommands>${escapeRegExp(escapeXml(trimmed))}</excludedCommands>`);
	if (!excluded) {
		return formXml.replace(tagRe, '');
	}
	if (tagRe.test(formXml)) {
		return formXml;
	}
	const line = `  <excludedCommands>${escapeXml(trimmed)}</excludedCommands>\n`;
	for (const anchor of ['<excludedCommands>', '<attributes>', '<formCommands>', '<parameters>', '</form:Form>']) {
		const idx = formXml.indexOf(anchor);
		if (idx !== -1) {
			const lineStart = formXml.lastIndexOf('\n', idx) + 1;
			return formXml.slice(0, lineStart) + line + formXml.slice(lineStart);
		}
	}
	throw new Error('Не найден закрывающий тег </form:Form> в Form.form.');
}

/** Генерирует шаблон обработчика команды формы `&НаКлиенте Процедура <Имя>(Команда)`. */
export function buildCommandHandlerStub(handlerName: string): string {
	return [
		'',
		'&НаКлиенте',
		`Процедура ${handlerName.trim()}(Команда)`,
		'\t// TODO: обработчик команды формы',
		'КонецПроцедуры',
		'',
	].join('\n');
}
