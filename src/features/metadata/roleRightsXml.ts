/**
 * Парсер, сериализатор и резолвер путей файлов прав ролей 1С (`Rights.rights` / `Ext/Rights.xml`).
 *
 * Чистый модуль без зависимости от `vscode`: пригоден как для расширения, так и для unit-тестов.
 * @module roleRightsXml
 */

import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';

/** Ограничение доступа к данным по условию (RLS) для одного права. */
export interface RoleRestrictionByCondition {
	fields: string[];
	condition: string;
}

/** Описание одного права объекта в файле роли. */
export interface RoleRightEntry {
	name: string;
	value: boolean;
	restrictionsByCondition: RoleRestrictionByCondition[];
}

/** Права роли на конкретный объект метаданных. */
export interface RoleObjectRights {
	name: string;
	rights: RoleRightEntry[];
}

/** Шаблон ограничения доступа (RLS), определённый в роли. */
export interface RoleRestrictionTemplate {
	name: string;
	condition: string;
}

/** Полная модель документа прав роли (`Rights.rights` / `Rights.xml`). */
export interface RoleRightsDocument {
	setForNewObjects: boolean;
	setForAttributesByDefault: boolean;
	independentRightsOfChildObjects: boolean;
	objects: RoleObjectRights[];
	restrictionTemplates: RoleRestrictionTemplate[];
	version?: string;
}

const ARRAY_TAGS = new Set([
	'object',
	'right',
	'restrictionByCondition',
	'field',
	'restrictionTemplate',
]);

const XML_ENTITY_RE = /&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g;

function createXmlParser(): XMLParser {
	return new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: false,
		processEntities: false,
		isArray: (tagName) => ARRAY_TAGS.has(tagName),
	});
}

/**
 * Декодирует именованные и числовые XML-сущности за один проход.
 */
export function decodeXmlEntities(text: string): string {
	if (!text.includes('&')) {
		return text;
	}
	return text.replace(XML_ENTITY_RE, (full, entity: string) => {
		switch (entity) {
			case 'lt':
				return '<';
			case 'gt':
				return '>';
			case 'amp':
				return '&';
			case 'quot':
				return '"';
			case 'apos':
				return "'";
			default: {
				if (entity.startsWith('#x') || entity.startsWith('#X')) {
					const code = Number.parseInt(entity.slice(2), 16);
					return Number.isFinite(code) ? String.fromCodePoint(code) : full;
				}
				if (entity.startsWith('#')) {
					const code = Number.parseInt(entity.slice(1), 10);
					return Number.isFinite(code) ? String.fromCodePoint(code) : full;
				}
				return full;
			}
		}
	});
}

/**
 * Экранирует спецсимволы XML в тексте элемента (`&`, `<`, `>`).
 */
export function escapeXmlText(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

function escapeXmlAttr(text: string): string {
	return escapeXmlText(text).replaceAll('"', '&quot;');
}

function normalizeNewlines(text: string): string {
	return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

function rawTextOf(node: unknown): string {
	if (typeof node === 'string') {
		return node;
	}
	if (typeof node === 'number' || typeof node === 'boolean') {
		return String(node);
	}
	if (node && typeof node === 'object' && '#text' in node) {
		const text = (node as Record<string, unknown>)['#text'];
		return typeof text === 'string' ? text : text === undefined ? '' : String(text);
	}
	return '';
}

function parseBooleanFlag(node: unknown): boolean {
	return decodeXmlEntities(rawTextOf(node)).trim().toLowerCase() === 'true';
}

function asArray(value: unknown): Record<string, unknown>[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
}

function parseRestrictionList(rawRight: Record<string, unknown>): RoleRestrictionByCondition[] {
	const result: RoleRestrictionByCondition[] = [];
	for (const rawRls of asArray(rawRight.restrictionByCondition)) {
		const fields: string[] = [];
		if (Array.isArray(rawRls.field)) {
			for (const rawField of rawRls.field) {
				const fieldName = decodeXmlEntities(rawTextOf(rawField)).trim();
				if (fieldName.length > 0) {
					fields.push(fieldName);
				}
			}
		}
		const condition = normalizeNewlines(decodeXmlEntities(rawTextOf(rawRls.condition)));
		result.push({ fields, condition });
	}
	return result;
}

/**
 * Разбирает XML-содержимое `Rights.rights` (EDT) или `Ext/Rights.xml` (Конфигуратор).
 */
export function parseRoleRightsXml(xmlText: string): RoleRightsDocument {
	const cleaned = xmlText.replace(/^\uFEFF/, '');
	if (!cleaned.trim()) {
		return {
			setForNewObjects: false,
			setForAttributesByDefault: false,
			independentRightsOfChildObjects: false,
			objects: [],
			restrictionTemplates: [],
		};
	}

	const parser = createXmlParser();
	const parsed = parser.parse(cleaned) as Record<string, unknown>;
	const root = (parsed.Rights ?? parsed['rights:Rights'] ?? {}) as Record<string, unknown>;
	const rawVersion = typeof root['@_version'] === 'string' ? root['@_version'].trim() : '';

	const objects: RoleObjectRights[] = [];
	for (const rawObj of asArray(root.object)) {
		const objectName = decodeXmlEntities(rawTextOf(rawObj.name)).trim();
		if (!objectName) {
			continue;
		}
		const rights: RoleRightEntry[] = [];
		for (const rawRight of asArray(rawObj.right)) {
			const rightName = decodeXmlEntities(rawTextOf(rawRight.name)).trim();
			if (!rightName) {
				continue;
			}
			rights.push({
				name: rightName,
				value: parseBooleanFlag(rawRight.value),
				restrictionsByCondition: parseRestrictionList(rawRight),
			});
		}
		objects.push({ name: objectName, rights });
	}

	const restrictionTemplates: RoleRestrictionTemplate[] = [];
	for (const rawTpl of asArray(root.restrictionTemplate)) {
		const tplName = decodeXmlEntities(rawTextOf(rawTpl.name)).trim();
		const tplCondition = normalizeNewlines(decodeXmlEntities(rawTextOf(rawTpl.condition)));
		if (!tplName && !tplCondition) {
			continue;
		}
		restrictionTemplates.push({ name: tplName, condition: tplCondition });
	}

	return {
		setForNewObjects: parseBooleanFlag(root.setForNewObjects),
		setForAttributesByDefault: parseBooleanFlag(root.setForAttributesByDefault),
		independentRightsOfChildObjects: parseBooleanFlag(root.independentRightsOfChildObjects),
		objects,
		restrictionTemplates,
		...(rawVersion ? { version: rawVersion } : {}),
	};
}

/**
 * Сериализует модель прав роли в валидный XML (`Rights.rights` / `Rights.xml`).
 * Пустые `<object>` (без прав) не записываются.
 */
export function serializeRoleRightsXml(doc: RoleRightsDocument): string {
	const nl = '\r\n';
	const lines: string[] = ['<?xml version="1.0" encoding="UTF-8"?>'];
	const versionAttr = doc.version ? ` version="${escapeXmlAttr(doc.version)}"` : '';
	lines.push(
		`<Rights xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://v8.1c.ru/8.2/roles" xsi:type="Rights"${versionAttr}>`
	);
	lines.push(`\t<setForNewObjects>${doc.setForNewObjects ? 'true' : 'false'}</setForNewObjects>`);
	lines.push(
		`\t<setForAttributesByDefault>${doc.setForAttributesByDefault ? 'true' : 'false'}</setForAttributesByDefault>`
	);
	lines.push(
		`\t<independentRightsOfChildObjects>${doc.independentRightsOfChildObjects ? 'true' : 'false'}</independentRightsOfChildObjects>`
	);

	for (const obj of doc.objects) {
		if (!obj.name.trim() || obj.rights.length === 0) {
			continue;
		}
		lines.push('\t<object>');
		lines.push(`\t\t<name>${escapeXmlText(obj.name.trim())}</name>`);
		for (const right of obj.rights) {
			if (!right.name.trim()) {
				continue;
			}
			lines.push('\t\t<right>');
			lines.push(`\t\t\t<name>${escapeXmlText(right.name.trim())}</name>`);
			lines.push(`\t\t\t<value>${right.value ? 'true' : 'false'}</value>`);
			for (const rls of right.restrictionsByCondition) {
				lines.push('\t\t\t<restrictionByCondition>');
				const conditionXml = escapeXmlText(normalizeNewlines(rls.condition).replaceAll('\n', nl));
				lines.push(`\t\t\t\t<condition>${conditionXml}</condition>`);
				for (const field of rls.fields) {
					const trimmedField = field.trim();
					if (trimmedField) {
						lines.push(`\t\t\t\t<field>${escapeXmlText(trimmedField)}</field>`);
					}
				}
				lines.push('\t\t\t</restrictionByCondition>');
			}
			lines.push('\t\t</right>');
		}
		lines.push('\t</object>');
	}

	for (const tpl of doc.restrictionTemplates) {
		lines.push('\t<restrictionTemplate>');
		lines.push(`\t\t<name>${escapeXmlText(tpl.name.trim())}</name>`);
		const conditionXml = escapeXmlText(normalizeNewlines(tpl.condition).replaceAll('\n', nl));
		lines.push(`\t\t<condition>${conditionXml}</condition>`);
		lines.push('\t</restrictionTemplate>');
	}

	lines.push('</Rights>');
	return lines.join(nl);
}

/**
 * Определяет путь к файлу прав роли и его формат по пути к описанию роли.
 *
 * - `Roles/<Имя>/<Имя>.mdo` -> `Roles/<Имя>/Rights.rights` (`edt`)
 * - `Roles/<Имя>.xml` -> `Roles/<Имя>/Ext/Rights.xml` (`xml`)
 * - `.../Rights.rights` -> тот же путь (`edt`)
 * - `.../Rights.xml` -> тот же путь (`xml`)
 */
export function resolveRoleRightsFilePath(roleDescriptorPath: string): {
	filePath: string;
	format: 'edt' | 'xml';
} {
	const base = path.basename(roleDescriptorPath).toLowerCase();
	if (base === 'rights.rights') {
		return { filePath: roleDescriptorPath, format: 'edt' };
	}
	if (base === 'rights.xml') {
		return { filePath: roleDescriptorPath, format: 'xml' };
	}
	const ext = path.extname(roleDescriptorPath).toLowerCase();
	if (ext === '.mdo') {
		return {
			filePath: path.join(path.dirname(roleDescriptorPath), 'Rights.rights'),
			format: 'edt',
		};
	}
	const roleName = ext ? path.basename(roleDescriptorPath, path.extname(roleDescriptorPath)) : base;
	return {
		filePath: path.join(path.dirname(roleDescriptorPath), roleName, 'Ext', 'Rights.xml'),
		format: 'xml',
	};
}
