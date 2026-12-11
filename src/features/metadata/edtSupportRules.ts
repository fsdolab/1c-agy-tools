/**
 * Нативный Clean-Room парсер и редактор правил поддержки 1C:EDT (`Configuration/Configuration.distr`).
 *
 * Заменяет вызовы `md-sparrow cf-support-get`, `cf-support-object-get`, `cf-support-object-states`,
 * `cf-support-object-mode-set`, `cf-support-element-mode-set`, `cf-support-remove` без запуска Java/JRE.
 *
 * @module edtSupportRules
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export const EDT_SUPPORT_RULES_FILE = 'Configuration.distr';
export const EDT_MODE_NOT_EDITABLE = 0;
export const EDT_MODE_EDITABLE = 1;
export const EDT_MODE_REMOVED = 2;

const LITERAL_TO_MODE: Readonly<Record<string, number>> = {
	ChangesNotAllowed: EDT_MODE_NOT_EDITABLE,
	ChangesAllowed: EDT_MODE_EDITABLE,
	NotSupported: EDT_MODE_REMOVED,
};

const MODE_TO_LITERAL: Readonly<Record<number, string>> = {
	[EDT_MODE_NOT_EDITABLE]: 'ChangesNotAllowed',
	[EDT_MODE_EDITABLE]: 'ChangesAllowed',
	[EDT_MODE_REMOVED]: 'NotSupported',
};

const ELEMENT_OP_BY_NODE: Readonly<Record<string, string>> = {
	attributes: 'cf-md-attribute',
	tabularSections: 'cf-md-tabular-section',
	dimensions: 'cf-md-dimension',
	resources: 'cf-md-resource',
	enumValues: 'cf-md-enum-value',
	commands: 'cf-md-command',
	accountingFlags: 'cf-md-accounting-flag',
	extDimensionAccountingFlags: 'cf-md-ext-dimension-accounting-flag',
};

export interface EdtSupportRulesModel {
	readonly vendor: string;
	readonly version: string;
	readonly name: string;
	readonly editingEnabled: boolean;
	readonly generationId: string;
	readonly modeByUuid: ReadonlyMap<string, number>;
	isEmpty(): boolean;
	effectiveState(uuid: string | undefined): 'locked' | 'editable' | undefined;
	configurationState(): 'locked' | 'editable' | undefined;
}

export interface EdtObjectSupportInfo {
	readonly state?: 'locked' | 'editable';
	readonly editable?: boolean;
	readonly reason?: string;
	readonly vendor?: string;
	readonly version?: string;
	readonly name?: string;
	readonly editingEnabled?: boolean;
	readonly generationId?: string;
}

function decodeXmlAttr(val: string): string {
	return val
		.replaceAll('&quot;', '"')
		.replaceAll('&amp;', '&')
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>');
}

function parseAttributes(tagText: string): Record<string, string> {
	const out: Record<string, string> = {};
	const attrRe = /\b(\w+)="([^"]*)"/g;
	let m: RegExpExecArray | null;
	while ((m = attrRe.exec(tagText)) !== null) {
		out[m[1]] = decodeXmlAttr(m[2]);
	}
	return out;
}

function computeGenerationId(bytes: Buffer): string {
	return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/**
 * Находит корень `src/` проекта EDT, поднимаясь вверх до `Configuration/Configuration.mdo`.
 */
export async function findEdtSourceRoot(anyPath: string): Promise<string | undefined> {
	let cur = path.resolve(anyPath);
	try {
		const st = await fs.stat(cur);
		if (st.isFile()) {
			cur = path.dirname(cur);
		}
	} catch {
		cur = path.dirname(cur);
	}
	while (true) {
		const candidate = path.join(cur, 'Configuration', 'Configuration.mdo');
		try {
			await fs.access(candidate);
			return cur;
		} catch {
			const parent = path.dirname(cur);
			if (parent === cur) {
				return undefined;
			}
			cur = parent;
		}
	}
}

/**
 * Возвращает путь к `Configuration/Configuration.distr` для любого файла проекта EDT.
 */
export async function findEdtRulesFile(anyPath: string): Promise<string | undefined> {
	const srcRoot = await findEdtSourceRoot(anyPath);
	if (!srcRoot) {
		return undefined;
	}
	return path.join(srcRoot, 'Configuration', EDT_SUPPORT_RULES_FILE);
}

/**
 * Быстро читает корневой `uuid` из шапки `.mdo`.
 */
export async function readEdtRootUuid(objectMdoPath: string): Promise<string | undefined> {
	try {
		const fd = await fs.open(objectMdoPath, 'r');
		try {
			const buf = Buffer.alloc(4096);
			const { bytesRead } = await fd.read(buf, 0, 4096, 0);
			const head = buf.subarray(0, bytesRead).toString('utf8');
			const m = /<mdclass:[A-Za-z]+\b[^>]*\buuid="([0-9a-fA-F-]+)"/.exec(head);
			return m?.[1];
		} finally {
			await fd.close();
		}
	} catch {
		return undefined;
	}
}

function emptyRules(): EdtSupportRulesModel {
	const modeByUuid = new Map<string, number>();
	return {
		vendor: '',
		version: '',
		name: '',
		editingEnabled: false,
		generationId: '',
		modeByUuid,
		isEmpty: () => true,
		effectiveState: () => undefined,
		configurationState: () => undefined,
	};
}

/**
 * Разбирает содержимое `Configuration.distr`.
 */
export function parseEdtSupportRulesXml(bytes: Buffer): EdtSupportRulesModel {
	const xml = bytes.toString('utf8');
	const generationId = computeGenerationId(bytes);

	let vendor = '';
	let version = '';
	let name = '';
	const infoMatch = /<parentConfigurationInfos\b[^>]*>/.exec(xml);
	if (infoMatch) {
		const attrs = parseAttributes(infoMatch[0]);
		vendor = attrs.providerName ?? '';
		version = attrs.configRelease ?? '';
		name = attrs.configName ?? '';
	}

	const rootMatch = /<distributionSupport:DistributionSupport\b[^>]*>/.exec(xml);
	const fileState = rootMatch ? (parseAttributes(rootMatch[0]).fileState ?? '') : '';
	const editingEnabled = fileState !== 'Distributive';

	const modeByUuid = new Map<string, number>();
	const itemRe = /<items\b([^>]*)>/g;
	let m: RegExpExecArray | null;
	while ((m = itemRe.exec(xml)) !== null) {
		const attrs = parseAttributes(m[0]);
		const userId = attrs.userId;
		const userMode = attrs.userMode;
		if (!userId || !userMode) {
			continue;
		}
		const mode = LITERAL_TO_MODE[userMode];
		if (mode !== undefined) {
			modeByUuid.set(userId.toLowerCase(), mode);
		}
	}

	const isEmpty = () => modeByUuid.size === 0;
	const effectiveState = (uuid: string | undefined): 'locked' | 'editable' | undefined => {
		if (!uuid) {
			return undefined;
		}
		const mode = modeByUuid.get(uuid.toLowerCase());
		if (mode === undefined || mode === EDT_MODE_REMOVED) {
			return undefined;
		}
		return !editingEnabled || mode === EDT_MODE_NOT_EDITABLE ? 'locked' : 'editable';
	};
	const configurationState = (): 'locked' | 'editable' | undefined => {
		if (isEmpty()) {
			return undefined;
		}
		return editingEnabled ? 'editable' : 'locked';
	};

	return {
		vendor,
		version,
		name,
		editingEnabled,
		generationId,
		modeByUuid,
		isEmpty,
		effectiveState,
		configurationState,
	};
}

/**
 * Читает правила поддержки для любого файла EDT-проекта.
 */
export async function readEdtSupportRules(anyPath: string): Promise<EdtSupportRulesModel> {
	const rulesFile = await findEdtRulesFile(anyPath);
	if (!rulesFile) {
		return emptyRules();
	}
	try {
		const bytes = await fs.readFile(rulesFile);
		return parseEdtSupportRulesXml(bytes);
	} catch {
		return emptyRules();
	}
}

async function resolveObjectMdoForFile(filePath: string): Promise<string | undefined> {
	let current = path.resolve(filePath);
	try {
		const st = await fs.stat(current);
		if (st.isFile() && current.toLowerCase().endsWith('.mdo')) {
			return current;
		}
		if (st.isFile()) {
			current = path.dirname(current);
		}
	} catch {
		current = path.dirname(current);
	}
	while (true) {
		const dirName = path.basename(current);
		const candidate = path.join(current, `${dirName}.mdo`);
		try {
			await fs.access(candidate);
			return candidate;
		} catch {
			if (dirName === 'Configuration') {
				const cfg = path.join(current, 'Configuration.mdo');
				try {
					await fs.access(cfg);
					return cfg;
				} catch {
					// continue
				}
			}
		}
		const parent = path.dirname(current);
		if (parent === current) {
			return undefined;
		}
		current = parent;
	}
}

interface MdoChildEntry {
	tag: string;
	name: string;
	uuid: string;
	nestedAttributes?: Array<{ name: string; uuid: string }>;
}

function extractMdoChildUuids(mdoXml: string): MdoChildEntry[] {
	const out: MdoChildEntry[] = [];
	// Mask <tabularSections>...</tabularSections> so nested <attributes> are not matched as top-level attributes.
	const tsRe = /<tabularSections\b[^>]*\buuid="([0-9a-fA-F-]+)"[^>]*>([\s\S]*?)<\/tabularSections>/g;
	let xmlWithoutTabular = '';
	let cursor = 0;
	let tsMatch: RegExpExecArray | null;
	while ((tsMatch = tsRe.exec(mdoXml)) !== null) {
		xmlWithoutTabular += mdoXml.slice(cursor, tsMatch.index);
		cursor = tsMatch.index + tsMatch[0].length;
		const uuid = tsMatch[1];
		const body = tsMatch[2];
		const nameMatch = /<name>([^<]+)<\/name>/.exec(body);
		const name = nameMatch?.[1]?.trim() ?? '';
		if (name) {
			const nested: Array<{ name: string; uuid: string }> = [];
			const attrRe = /<attributes\b[^>]*\buuid="([0-9a-fA-F-]+)"[^>]*>([\s\S]*?)<\/attributes>/g;
			let am: RegExpExecArray | null;
			while ((am = attrRe.exec(body)) !== null) {
				const attrName = /<name>([^<]+)<\/name>/.exec(am[2])?.[1]?.trim() ?? '';
				if (attrName) {
					nested.push({ name: attrName, uuid: am[1] });
				}
			}
			out.push({ tag: 'tabularSections', name, uuid, nestedAttributes: nested });
		}
	}
	xmlWithoutTabular += mdoXml.slice(cursor);

	const otherTags = ['forms', 'templates', ...Object.keys(ELEMENT_OP_BY_NODE)].filter((t) => t !== 'tabularSections');
	for (const tag of otherTags) {
		const re = new RegExp(`<${tag}\\b[^>]*\\buuid="([0-9a-fA-F-]+)"[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'g');
		let m: RegExpExecArray | null;
		while ((m = re.exec(xmlWithoutTabular)) !== null) {
			const uuid = m[1];
			const body = m[2];
			const nameMatch = /<name>([^<]+)<\/name>/.exec(body);
			const name = nameMatch?.[1]?.trim() ?? '';
			if (name) {
				out.push({ tag, name, uuid });
			}
		}
	}
	return out;
}

async function resolveSubjectUuid(filePath: string): Promise<{ uuid?: string; objectMdo?: string }> {
	const normalized = path.resolve(filePath);
	const objectMdo = await resolveObjectMdoForFile(normalized);
	if (!objectMdo) {
		return {};
	}
	if (normalized.toLowerCase() === path.resolve(objectMdo).toLowerCase()) {
		return { uuid: await readEdtRootUuid(objectMdo), objectMdo };
	}
	const rel = path.relative(path.dirname(objectMdo), normalized);
	const parts = rel.split(path.sep).filter(Boolean);
	if (parts.length >= 2 && (parts[0] === 'Forms' || parts[0] === 'Templates')) {
		const sectionTag = parts[0] === 'Forms' ? 'forms' : 'templates';
		const childName = parts[1];
		const xml = await fs.readFile(objectMdo, 'utf8');
		const entries = extractMdoChildUuids(xml);
		const found = entries.find((e) => e.tag === sectionTag && e.name === childName);
		return { uuid: found?.uuid, objectMdo };
	}
	return { uuid: await readEdtRootUuid(objectMdo), objectMdo };
}

/**
 * Возвращает состояние поддержки для объекта, формы, макета или модуля (`cf-support-object-get`).
 */
export async function readEdtObjectSupport(anyPath: string): Promise<EdtObjectSupportInfo> {
	const rules = await readEdtSupportRules(anyPath);
	if (rules.isEmpty()) {
		return {};
	}
	const { uuid } = await resolveSubjectUuid(anyPath);
	const state = rules.effectiveState(uuid);
	const editable = state !== 'locked';
	const reason =
		state === 'locked'
			? `Объект на поддержке поставщика «${rules.vendor || 'Поставщик'}» без возможности изменения.`
			: undefined;
	return {
		...(state ? { state } : {}),
		editable,
		...(reason ? { reason } : {}),
		vendor: rules.vendor,
		version: rules.version,
		name: rules.name,
		editingEnabled: rules.editingEnabled,
		generationId: rules.generationId,
	};
}

/**
 * Возвращает состояния объекта, его форм, макетов и элементов (`cf-support-object-states`).
 */
export async function readEdtObjectSupportStates(anyPath: string): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	const rules = await readEdtSupportRules(anyPath);
	const srcRoot = await findEdtSourceRoot(anyPath);
	const objectMdo = await resolveObjectMdoForFile(anyPath);
	if (rules.isEmpty() || !srcRoot || !objectMdo) {
		return out;
	}

	const mdoXml = await fs.readFile(objectMdo, 'utf8');
	const rootUuid = await readEdtRootUuid(objectMdo);
	const objectDirRel = path.relative(srcRoot, path.dirname(objectMdo)).replaceAll('\\', '/');
	const objectMdoRel = path.relative(srcRoot, objectMdo).replaceAll('\\', '/');

	const rootState = rules.effectiveState(rootUuid);
	if (rootState) {
		out[objectMdoRel] = rootState;
	}

	for (const entry of extractMdoChildUuids(mdoXml)) {
		const st = rules.effectiveState(entry.uuid);
		if (entry.tag === 'forms' && st) {
			out[`${objectDirRel}/Forms/${entry.name}`] = st;
		} else if (entry.tag === 'templates' && st) {
			out[`${objectDirRel}/Templates/${entry.name}`] = st;
		} else {
			const op = ELEMENT_OP_BY_NODE[entry.tag];
			if (op && st) {
				out[`element:${op}:${entry.name}`] = st;
			}
			if (entry.nestedAttributes) {
				for (const nested of entry.nestedAttributes) {
					const nState = rules.effectiveState(nested.uuid);
					if (nState) {
						out[`element:cf-md-tabular-attribute:${entry.name}/${nested.name}`] = nState;
					}
				}
			}
		}
	}
	return out;
}

async function applyModeUpdate(
	rulesFile: string,
	targetUuids: readonly string[],
	mode: number,
	expectedGeneration?: string
): Promise<void> {
	const literal = MODE_TO_LITERAL[mode];
	if (!literal) {
		throw new Error(`Режим поддержки должен быть 0, 1 или 2, получено: ${mode}`);
	}
	const bytes = await fs.readFile(rulesFile);
	if (expectedGeneration && expectedGeneration.trim()) {
		const actual = computeGenerationId(bytes);
		if (actual !== expectedGeneration.trim()) {
			throw new Error('Файл поставки изменился с момента чтения, обновите данные и повторите.');
		}
	}
	const xml = bytes.toString('utf8');
	const wantedSet = new Set(targetUuids.map((u) => u.toLowerCase()));
	let changed = 0;
	const updated = xml.replace(
		/<items\b[^>]*>/g,
		(full) => {
			const attrs = parseAttributes(full);
			if (!attrs.userId || !wantedSet.has(attrs.userId.toLowerCase())) {
				return full;
			}
			changed += 1;
			if (/\buserMode="[^"]*"/.test(full)) {
				return full.replace(/\buserMode="[^"]*"/, () => `userMode="${literal}"`);
			}
			return full.replace(/(\s*\/?>)$/, () => ` userMode="${literal}"$1`);
		}
	);
	if (changed === 0) {
		throw new Error('Объекта нет в поставке: правило поддержки не найдено.');
	}
	await fs.writeFile(rulesFile, updated, 'utf8');
}

/**
 * Устанавливает режим поддержки объекта (`cf-support-object-mode-set`).
 */
export async function setEdtSupportObjectMode(
	anyPath: string,
	mode: number,
	includeChildren: boolean,
	expectedGeneration?: string
): Promise<void> {
	const rulesFile = await findEdtRulesFile(anyPath);
	if (!rulesFile) {
		throw new Error('Конфигурация не на поддержке: файла Configuration.distr нет.');
	}
	try {
		await fs.access(rulesFile);
	} catch {
		throw new Error('Конфигурация не на поддержке: файла Configuration.distr нет.');
	}
	const { uuid, objectMdo } = await resolveSubjectUuid(anyPath);
	if (!uuid) {
		throw new Error(`У файла нет субъекта поддержки: ${anyPath}`);
	}
	const uuids: string[] = [uuid];
	if (includeChildren && objectMdo) {
		if (path.basename(path.dirname(objectMdo)) === 'Configuration') {
			const rules = await readEdtSupportRules(anyPath);
			for (const u of rules.modeByUuid.keys()) {
				uuids.push(u);
			}
		} else {
			const mdoXml = await fs.readFile(objectMdo, 'utf8');
			for (const child of extractMdoChildUuids(mdoXml)) {
				uuids.push(child.uuid);
				for (const nested of child.nestedAttributes ?? []) {
					uuids.push(nested.uuid);
				}
			}
		}
	}
	await applyModeUpdate(rulesFile, uuids, mode, expectedGeneration);
}

/**
 * Устанавливает режим поддержки для элемента объекта (`cf-support-element-mode-set`).
 */
export async function setEdtSupportElementMode(
	objectMdoPath: string,
	elementKey: string,
	mode: number,
	expectedGeneration?: string
): Promise<void> {
	const rulesFile = await findEdtRulesFile(objectMdoPath);
	if (!rulesFile) {
		throw new Error('Конфигурация не на поддержке: файла Configuration.distr нет.');
	}
	const mdoXml = await fs.readFile(objectMdoPath, 'utf8');
	const byKey = new Map<string, string>();
	for (const entry of extractMdoChildUuids(mdoXml)) {
		const op = ELEMENT_OP_BY_NODE[entry.tag];
		if (op) {
			byKey.set(`element:${op}:${entry.name}`, entry.uuid);
		}
		for (const nested of entry.nestedAttributes ?? []) {
			byKey.set(`element:cf-md-tabular-attribute:${entry.name}/${nested.name}`, nested.uuid);
		}
	}
	const targetUuid = byKey.get(elementKey);
	if (!targetUuid) {
		throw new Error(`В описании объекта нет элемента: ${elementKey}`);
	}
	const uuids = [targetUuid];
	const suffixPrefix = `${elementKey.slice(elementKey.lastIndexOf(':') + 1)}/`;
	for (const [k, u] of byKey.entries()) {
		const part = k.slice(k.lastIndexOf(':') + 1);
		if (part.startsWith(suffixPrefix)) {
			uuids.push(u);
		}
	}
	await applyModeUpdate(rulesFile, uuids, mode, expectedGeneration);
}

/**
 * Снимает конфигурацию с поддержки, удаляя `Configuration.distr` (`cf-support-remove`).
 */
export async function removeEdtSupport(anyPath: string, expectedGeneration?: string): Promise<void> {
	const rulesFile = await findEdtRulesFile(anyPath);
	if (!rulesFile) {
		throw new Error('Конфигурация не на поддержке: файла поставки нет.');
	}
	let bytes: Buffer;
	try {
		bytes = await fs.readFile(rulesFile);
	} catch {
		throw new Error('Конфигурация не на поддержке: файла поставки нет.');
	}
	if (expectedGeneration && expectedGeneration.trim()) {
		if (computeGenerationId(bytes) !== expectedGeneration.trim()) {
			throw new Error('Файл поставки изменился с момента чтения, обновите данные и повторите.');
		}
	}
	await fs.unlink(rulesFile);
}
