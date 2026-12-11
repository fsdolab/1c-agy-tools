/**
 * Нативный Clean-Room парсер и мутатор командного интерфейса подсистем 1C:EDT (`CommandInterface.cmi`).
 *
 * Заменяет вызовы `md-sparrow cf-md-subsystem-command-interface-get`,
 * `cf-md-subsystem-command-visibility-set`, `cf-md-subsystem-command-placement-set`,
 * `cf-md-subsystem-command-order-set`, `cf-md-subsystem-subsystems-order-set`,
 * `cf-md-subsystem-groups-order-set` без запуска Java/JRE.
 *
 * @module edtSubsystemCmi
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { XMLParser } from 'fast-xml-parser';

export interface SubsystemCmiRoleValue {
	role: string;
	value: string;
}

export interface SubsystemCmiCommandEntry {
	command: string;
	value: string;
	place?: string;
	roles?: SubsystemCmiRoleValue[];
}

export interface SubsystemCmiDto {
	visibility: SubsystemCmiCommandEntry[];
	placement: SubsystemCmiCommandEntry[];
	order: SubsystemCmiCommandEntry[];
	subsystemsOrder: string[];
	groupsOrder: string[];
	contentCommands?: string[];
}

const ARRAY_TAGS = new Set([
	'visibilityFragments',
	'placementFragments',
	'orderFragments',
	'commands',
	'subsystems',
	'groups',
	'for',
]);

function escapeXmlText(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;');
}

function rawText(node: unknown): string {
	if (typeof node === 'string') {
		return node;
	}
	if (typeof node === 'number' || typeof node === 'boolean') {
		return String(node);
	}
	if (node && typeof node === 'object' && '#text' in (node as Record<string, unknown>)) {
		return rawText((node as Record<string, unknown>)['#text']);
	}
	return '';
}

function asArray<T = Record<string, unknown>>(val: unknown): T[] {
	if (Array.isArray(val)) {
		return val as T[];
	}
	if (val !== undefined && val !== null) {
		return [val as T];
	}
	return [];
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
	return val && typeof val === 'object' && !Array.isArray(val) ? (val as Record<string, unknown>) : undefined;
}

/**
 * Определяет путь к `CommandInterface.cmi` по `.mdo` подсистемы (или возвращает переданный `.cmi`).
 */
export function resolveSubsystemCmiPath(subsystemMdoOrCmiPath: string): string {
	if (subsystemMdoOrCmiPath.toLowerCase().endsWith('.cmi')) {
		return path.resolve(subsystemMdoOrCmiPath);
	}
	return path.join(path.dirname(path.resolve(subsystemMdoOrCmiPath)), 'CommandInterface.cmi');
}

/**
 * Разбирает XML-содержимое `CommandInterface.cmi` в DTO.
 */
export function parseEdtSubsystemCmiXml(xmlText: string): SubsystemCmiDto {
	const dto: SubsystemCmiDto = {
		visibility: [],
		placement: [],
		order: [],
		subsystemsOrder: [],
		groupsOrder: [],
	};
	const cleaned = xmlText.replace(/^\uFEFF/, '').trim();
	if (!cleaned) {
		return dto;
	}

	const parser = new XMLParser({
		ignoreAttributes: false,
		attributeNamePrefix: '@_',
		parseTagValue: false,
		trimValues: false,
		isArray: (tagName) => ARRAY_TAGS.has(tagName),
	});
	const parsed = parser.parse(cleaned) as Record<string, unknown>;
	const root = asRecord(parsed['cmi:CommandInterface'] ?? parsed.CommandInterface);
	if (!root) {
		return dto;
	}

	for (const visSec of asArray(root.commandsVisibility)) {
		const secRec = asRecord(visSec);
		if (!secRec) {
			continue;
		}
		for (const frag of asArray(secRec.visibilityFragments)) {
			const fragRec = asRecord(frag);
			if (!fragRec) {
				continue;
			}
			const command = rawText(fragRec.command).trim();
			if (!command) {
				continue;
			}
			const visNode = asRecord(Array.isArray(fragRec.visible) ? fragRec.visible[0] : fragRec.visible);
			const common = visNode ? rawText(visNode.common).trim() === 'true' : false;
			const roles: SubsystemCmiRoleValue[] = [];
			if (visNode) {
				for (const roleItem of asArray(visNode.for)) {
					const roleRec = asRecord(roleItem);
					if (!roleRec) {
						continue;
					}
					const role = rawText(roleRec.role).trim();
					if (role) {
						const rawVal = rawText(roleRec.value).trim().toLowerCase();
						roles.push({
							role,
							value: rawVal === 'false' ? 'false' : 'true',
						});
					}
				}
			}
			dto.visibility.push({
				command,
				value: common ? 'true' : 'false',
				...(roles.length > 0 ? { roles } : { roles: [] }),
			});
		}
	}

	for (const plcSec of asArray(root.commandsPlacement)) {
		const secRec = asRecord(plcSec);
		if (!secRec) {
			continue;
		}
		for (const frag of asArray(secRec.placementFragments)) {
			const fragRec = asRecord(frag);
			if (!fragRec) {
				continue;
			}
			const group = rawText(fragRec.group).trim();
			for (const cmd of asArray(fragRec.commands)) {
				const command = rawText(cmd).trim();
				if (command) {
					dto.placement.push({ command, value: '', place: group });
				}
			}
		}
	}

	for (const ordSec of asArray(root.commandsOrder)) {
		const secRec = asRecord(ordSec);
		if (!secRec) {
			continue;
		}
		for (const frag of asArray(secRec.orderFragments)) {
			const fragRec = asRecord(frag);
			if (!fragRec) {
				continue;
			}
			const group = rawText(fragRec.group).trim();
			for (const cmd of asArray(fragRec.commands)) {
				const command = rawText(cmd).trim();
				if (command) {
					dto.order.push({ command, value: '', place: group });
				}
			}
		}
	}

	for (const subSec of asArray(root.subsystemsOrder)) {
		const secRec = asRecord(subSec);
		if (!secRec) {
			continue;
		}
		for (const sub of asArray(secRec.subsystems)) {
			const val = rawText(sub).trim();
			if (val) {
				dto.subsystemsOrder.push(val);
			}
		}
	}

	for (const grpSec of asArray(root.groupsOrder)) {
		const secRec = asRecord(grpSec);
		if (!secRec) {
			continue;
		}
		for (const grp of asArray(secRec.groups)) {
			const val = rawText(grp).trim();
			if (val) {
				dto.groupsOrder.push(val);
			}
		}
	}

	return dto;
}

/**
 * Сериализует DTO командного интерфейса подсистемы в XML `CommandInterface.cmi`.
 */
export function serializeEdtSubsystemCmiXml(dto: SubsystemCmiDto, eol = '\n'): string {
	const indent = '  ';
	const lines: string[] = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<cmi:CommandInterface xmlns:cmi="http://g5.1c.ru/v8/dt/cmi">',
	];

	if (dto.visibility.length > 0) {
		lines.push(`${indent}<commandsVisibility>`);
		for (const entry of dto.visibility) {
			lines.push(`${indent}${indent}<visibilityFragments>`);
			lines.push(`${indent}${indent}${indent}<command>${escapeXmlText(entry.command)}</command>`);
			const roles = (entry.roles ?? []).filter((r) => r.role.trim().length > 0);
			const common = entry.value === 'true';
			if (!common && roles.length === 0) {
				lines.push(`${indent}${indent}${indent}<visible/>`);
			} else {
				lines.push(`${indent}${indent}${indent}<visible>`);
				if (common) {
					lines.push(`${indent}${indent}${indent}${indent}<common>true</common>`);
				}
				for (const role of roles) {
					lines.push(`${indent}${indent}${indent}${indent}<for>`);
					if (role.value === 'false') {
						lines.push(`${indent}${indent}${indent}${indent}${indent}<value>false</value>`);
					}
					lines.push(`${indent}${indent}${indent}${indent}${indent}<role>${escapeXmlText(role.role.trim())}</role>`);
					lines.push(`${indent}${indent}${indent}${indent}</for>`);
				}
				lines.push(`${indent}${indent}${indent}</visible>`);
			}
			lines.push(`${indent}${indent}</visibilityFragments>`);
		}
		lines.push(`${indent}</commandsVisibility>`);
	}

	const appendGrouped = (section: string, fragment: string, entries: readonly SubsystemCmiCommandEntry[]): void => {
		if (entries.length === 0) {
			return;
		}
		lines.push(`${indent}<${section}>`);
		let openGroup: string | undefined;
		let isOpen = false;
		for (const entry of entries) {
			const group = (entry.place ?? entry.value ?? '').trim();
			if (!isOpen || group !== openGroup) {
				if (isOpen) {
					lines.push(`${indent}${indent}</${fragment}>`);
				}
				lines.push(`${indent}${indent}<${fragment}>`);
				if (group) {
					lines.push(`${indent}${indent}${indent}<group>${escapeXmlText(group)}</group>`);
				}
				openGroup = group;
				isOpen = true;
			}
			lines.push(`${indent}${indent}${indent}<commands>${escapeXmlText(entry.command)}</commands>`);
		}
		if (isOpen) {
			lines.push(`${indent}${indent}</${fragment}>`);
		}
		lines.push(`${indent}</${section}>`);
	};

	appendGrouped('commandsPlacement', 'placementFragments', dto.placement);
	appendGrouped('commandsOrder', 'orderFragments', dto.order);

	if (dto.subsystemsOrder.length > 0) {
		lines.push(`${indent}<subsystemsOrder>`);
		for (const sub of dto.subsystemsOrder) {
			if (sub.trim()) {
				lines.push(`${indent}${indent}<subsystems>${escapeXmlText(sub.trim())}</subsystems>`);
			}
		}
		lines.push(`${indent}</subsystemsOrder>`);
	}

	if (dto.groupsOrder.length > 0) {
		lines.push(`${indent}<groupsOrder>`);
		for (const grp of dto.groupsOrder) {
			if (grp.trim()) {
				lines.push(`${indent}${indent}<groups>${escapeXmlText(grp.trim())}</groups>`);
			}
		}
		lines.push(`${indent}</groupsOrder>`);
	}

	lines.push('</cmi:CommandInterface>');
	return lines.join(eol) + eol;
}

const STANDARD_SUBSYSTEM_COMMANDS_BY_PREFIX: Readonly<Record<string, readonly string[]>> = {
	Catalog: ['OpenList', 'Create', 'CreateFolder'],
	Document: ['OpenList', 'Create'],
	InformationRegister: ['OpenList'],
	AccumulationRegister: ['OpenList'],
	AccountingRegister: ['OpenList'],
	CalculationRegister: ['OpenList'],
	BusinessProcess: ['OpenList', 'Create'],
	Task: ['OpenList'],
	ExchangePlan: ['OpenList', 'Create'],
	ChartOfCharacteristicTypes: ['OpenList', 'Create', 'CreateFolder'],
	ChartOfAccounts: ['OpenList', 'Create'],
	ChartOfCalculationTypes: ['OpenList', 'Create'],
	DocumentJournal: ['OpenList'],
	Report: ['Open'],
	DataProcessor: ['Open'],
};

async function collectSubsystemContentCommands(subsystemMdoPath: string): Promise<string[]> {
	const out: string[] = [];
	try {
		const mdoXml = await fs.readFile(subsystemMdoPath, 'utf8');
		const contentRefs = [...mdoXml.matchAll(/<content>([^<]+)<\/content>/g)].map((m) => m[1].trim());
		for (const ref of contentRefs) {
			const dot = ref.indexOf('.');
			if (dot <= 0) {
				continue;
			}
			const kind = ref.slice(0, dot);
			if (kind === 'CommonCommand') {
				out.push(ref);
				continue;
			}
			const stdCmds = STANDARD_SUBSYSTEM_COMMANDS_BY_PREFIX[kind];
			if (stdCmds) {
				for (const cmd of stdCmds) {
					out.push(`${ref}.StandardCommand.${cmd}`);
				}
			}
		}
	} catch {
		// Не удалось прочитать .mdo
	}
	return out;
}

/**
 * Читает командный интерфейс подсистемы (`cf-md-subsystem-command-interface-get`).
 */
export async function readEdtSubsystemCmi(subsystemMdoOrCmiPath: string): Promise<SubsystemCmiDto> {
	const cmiPath = resolveSubsystemCmiPath(subsystemMdoOrCmiPath);
	let dto: SubsystemCmiDto = {
		visibility: [],
		placement: [],
		order: [],
		subsystemsOrder: [],
		groupsOrder: [],
	};
	try {
		const xml = await fs.readFile(cmiPath, 'utf8');
		dto = parseEdtSubsystemCmiXml(xml);
	} catch {
		// Файла CommandInterface.cmi ещё может не быть
	}
	if (subsystemMdoOrCmiPath.toLowerCase().endsWith('.mdo')) {
		dto.contentCommands = await collectSubsystemContentCommands(subsystemMdoOrCmiPath);
	}
	return dto;
}

async function detectEol(filePath: string): Promise<string> {
	try {
		const existing = await fs.readFile(filePath, 'utf8');
		return existing.includes('\r\n') ? '\r\n' : '\n';
	} catch {
		return '\n';
	}
}

async function updateSubsystemCmi(
	subsystemMdoOrCmiPath: string,
	updater: (dto: SubsystemCmiDto) => void
): Promise<void> {
	const cmiPath = resolveSubsystemCmiPath(subsystemMdoOrCmiPath);
	const eol = await detectEol(cmiPath);
	let dto: SubsystemCmiDto;
	try {
		dto = parseEdtSubsystemCmiXml(await fs.readFile(cmiPath, 'utf8'));
	} catch {
		dto = { visibility: [], placement: [], order: [], subsystemsOrder: [], groupsOrder: [] };
	}
	updater(dto);
	await fs.mkdir(path.dirname(cmiPath), { recursive: true });
	await fs.writeFile(cmiPath, serializeEdtSubsystemCmiXml(dto, eol), 'utf8');
}

export async function writeEdtSubsystemCmiVisibility(
	subsystemMdoOrCmiPath: string,
	visibility: readonly SubsystemCmiCommandEntry[]
): Promise<void> {
	await updateSubsystemCmi(subsystemMdoOrCmiPath, (dto) => {
		const existingRolesByCmd = new Map<string, SubsystemCmiRoleValue[]>();
		for (const prev of dto.visibility) {
			if (prev.roles && prev.roles.length > 0) {
				existingRolesByCmd.set(prev.command, prev.roles.map((r) => ({ ...r })));
			}
		}
		dto.visibility = visibility.map((e) => {
			const preservedRoles = e.roles !== undefined
				? e.roles.map((r) => ({ ...r }))
				: existingRolesByCmd.get(e.command);
			return {
				...e,
				...(preservedRoles ? { roles: preservedRoles } : {}),
			};
		});
	});
}

export async function writeEdtSubsystemCmiPlacement(
	subsystemMdoOrCmiPath: string,
	placement: readonly SubsystemCmiCommandEntry[]
): Promise<void> {
	await updateSubsystemCmi(subsystemMdoOrCmiPath, (dto) => {
		dto.placement = placement.map((e) => ({
			command: e.command,
			value: '',
			place: e.place ?? e.value,
		}));
	});
}

export async function writeEdtSubsystemCmiOrder(
	subsystemMdoOrCmiPath: string,
	order: readonly SubsystemCmiCommandEntry[]
): Promise<void> {
	await updateSubsystemCmi(subsystemMdoOrCmiPath, (dto) => {
		dto.order = order.map((e) => ({
			command: e.command,
			value: '',
			place: e.place ?? e.value,
		}));
	});
}

export async function writeEdtSubsystemCmiSubsystemsOrder(
	subsystemMdoOrCmiPath: string,
	subsystemsOrder: readonly string[]
): Promise<void> {
	await updateSubsystemCmi(subsystemMdoOrCmiPath, (dto) => {
		dto.subsystemsOrder = [...subsystemsOrder];
	});
}

export async function writeEdtSubsystemCmiGroupsOrder(
	subsystemMdoOrCmiPath: string,
	groupsOrder: readonly string[]
): Promise<void> {
	await updateSubsystemCmi(subsystemMdoOrCmiPath, (dto) => {
		dto.groupsOrder = [...groupsOrder];
	});
}
