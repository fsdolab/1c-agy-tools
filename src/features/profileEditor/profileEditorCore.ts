/**
 * Чистая (без импорта `vscode`) логика редактора профилей проекта:
 * - Валидация, нормализация и CRUD для `.agt/infobase-links.json`;
 * - Построчный парсер и патчер `.env` с сохранением комментариев, пустых строк,
 *   порядка переменных и кавычек;
 * - Маскирование секретов (`PASSWORD|PWD|SECRET|TOKEN|KEY|PASS`) без возврата
 *   открытых значений в DTO;
 * - Блокировка редактирования `SYNC_IB_*` и строгая защита от `DEMOAI27-STR` (`*-STR`).
 *
 * @module profileEditorCore
 */

import * as crypto from 'node:crypto';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import {
	normalizeLinkEntry,
	parseInfobaseLinksJson,
	type InfobaseClientKind,
	type InfobaseLinkEntry,
	type InfobaseLinkSource,
	type InfobaseLinksFile,
} from '../../shared/infobaseLinksContract';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';
import { assertSafeInfobaseOperation } from '../ibases/infobaseLinksStore';
import { assertSafeODataTarget } from '../odata/odataMetadataParser';

export const EMPTY_INFOBASE_LINKS_SCAFFOLD = `${JSON.stringify({ version: 1, links: [] }, null, 2)}\n`;

export const SECRET_MASK_VALUE = '••••••••';

const DOTENV_KEY_RE = /^[\p{L}\p{N}_.-]+$/u;
const DOTENV_ASSIGNMENT_RE = /^([ \t]*)(export[ \t]+)?([\p{L}\p{N}_.-]+)([ \t]*=)([ \t]*)(.*)$/u;
const SECRET_KEY_RE = /PASSWORD|PWD|SECRET|TOKEN|KEY|PASS/i;
const BLOCKED_SYNC_KEY_RE = /^SYNC_IB_/i;
const CONNECTION_ENV_KEYS = new Set(['DEV_IB_CONNECTION', 'IB_CONNECTION', 'ONEC_IB_CONNECTION']);
const IB_URL_ENV_KEYS = new Set(['DEV_IB_ODATA_URL', 'DEV_IB_URL', 'DATA_IB_URL']);
const STR_PATTERN_RE = /(?:^|[\\/="'])([^\s\\/";']+-STR)(?=$|[\\/";'\s])/i;
const DOTENV_REFERENCE_RE = /(\\?)\$\{([\p{L}\p{N}_.-]+)(?::-([^}]*))?\}/gu;

const DOUBLE_QUOTE_UNESCAPES: Readonly<Record<string, string>> = {
	n: '\n',
	r: '\r',
	t: '\t',
	'\\': '\\',
	'"': '"',
};

export type DotEnvQuoteStyle = 'none' | 'single' | 'double' | 'backtick';

/** Безопасное представление переменной `.env` для UI (без открытых секретов). */
export interface DotEnvEntryDto {
	readonly key: string;
	/** Значение только для несекретных ключей; для секретов ВСЕГДА `undefined`. */
	readonly value?: string;
	/** Маскированное отображение (`••••••••` при наличии значения, иначе `''`). */
	readonly displayValue: string;
	readonly isSecret: boolean;
	readonly hasValue: boolean;
	readonly isReadOnlyBlocked: boolean;
	readonly blockReason?: string;
	readonly quoteStyle: DotEnvQuoteStyle;
	readonly lineNumber: number;
	readonly hasExportPrefix: boolean;
	readonly inlineComment?: string;
}

export interface DotEnvParseResult {
	readonly entries: readonly DotEnvEntryDto[];
	readonly hasBom: boolean;
	readonly eol: '\r\n' | '\n';
}

export type DotEnvPatchOperation =
	| { readonly type: 'set'; readonly key: string; readonly value: string }
	| { readonly type: 'delete'; readonly key: string };

export interface UpsertInfobaseLinkDraft {
	readonly id?: string;
	readonly name: string;
	readonly connect: string;
	readonly ibUser?: string;
	readonly infobaseId?: string;
	readonly isDefault?: boolean;
	readonly pinned?: boolean;
	readonly platformVersion?: string;
	readonly clientKind?: InfobaseClientKind;
	readonly extraArgs?: string;
	readonly source?: InfobaseLinkSource;
}

export type ParsedInfobaseLinksDocument =
	| { readonly ok: true; readonly file: InfobaseLinksFile }
	| { readonly ok: false; readonly error: string };

export function isSecretDotEnvKey(key: string): boolean {
	return SECRET_KEY_RE.test(key.trim());
}

export function isBlockedDotEnvKey(key: string): boolean {
	return BLOCKED_SYNC_KEY_RE.test(key.trim());
}

export function isValidDotEnvKey(key: string): boolean {
	const trimmed = key.trim();
	return trimmed.length > 0 && DOTENV_KEY_RE.test(trimmed);
}

export function isInfobaseConnectionEnvKey(key: string): boolean {
	return CONNECTION_ENV_KEYS.has(key.trim().toUpperCase());
}

function blockedReasonForKey(key: string): string {
	return `Параметр «${key}» заблокирован для редактирования: ключи SYNC_IB_* относятся к сервисному контуру синхронизации Хранилища 1С (DEMOAI27-STR).`;
}

// -----------------------------------------------------------------------------
// .agt/infobase-links.json validation, normalization & pure CRUD
// -----------------------------------------------------------------------------

export function parseInfobaseLinksDocument(rawText: string): ParsedInfobaseLinksDocument {
	const cleaned = rawText.replace(/^\uFEFF/, '').trim();
	if (!cleaned) {
		return { ok: true, file: { version: 1, links: [] } };
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(cleaned);
	} catch (err) {
		return {
			ok: false,
			error: `Файл .agt/infobase-links.json содержит синтаксическую ошибку JSON: ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	if (Array.isArray(parsed)) {
		return { ok: true, file: parseInfobaseLinksJson(cleaned) };
	}

	if (!parsed || typeof parsed !== 'object') {
		return {
			ok: false,
			error: 'Содержимое .agt/infobase-links.json должно быть JSON-объектом вида { "version": 1, "links": [...] }.',
		};
	}

	const record = parsed as Record<string, unknown>;
	if (record.links !== undefined && !Array.isArray(record.links)) {
		return {
			ok: false,
			error: 'Поле "links" в .agt/infobase-links.json должно быть массивом.',
		};
	}

	return { ok: true, file: parseInfobaseLinksJson(cleaned) };
}

function cleanLinkEntry(entry: InfobaseLinkEntry): InfobaseLinkEntry {
	const normalized = normalizeLinkEntry(entry);
	if (!normalized) {
		throw new Error('Некорректная запись привязки информационной базы.');
	}
	return normalized;
}

export function serializeInfobaseLinksDocument(file: InfobaseLinksFile): string {
	const normalizedLinks: InfobaseLinkEntry[] = [];
	const seenIds = new Set<string>();
	for (const item of file.links) {
		const cleaned = normalizeLinkEntry(item);
		if (!cleaned || seenIds.has(cleaned.id)) {
			continue;
		}
		seenIds.add(cleaned.id);
		normalizedLinks.push(cleaned);
	}

	let defaultId: string | undefined;
	if (file.defaultLinkId && seenIds.has(file.defaultLinkId)) {
		defaultId = file.defaultLinkId;
	} else {
		defaultId = normalizedLinks.find((item) => item.isDefault === true)?.id;
	}

	const finalLinks = normalizedLinks.map((item) => {
		if (!defaultId) {
			return item;
		}
		if (item.id === defaultId) {
			return item.isDefault ? item : { ...item, isDefault: true };
		}
		if (!item.isDefault) {
			return item;
		}
		const copy = { ...item };
		delete (copy as { isDefault?: boolean }).isDefault;
		return copy;
	});

	const payload: InfobaseLinksFile = {
		version: 1,
		...(defaultId ? { defaultLinkId: defaultId } : {}),
		links: finalLinks,
	};

	return `${JSON.stringify(payload, null, 2)}\n`;
}

function computeDraftLinkId(name: string, connect: string, infobaseId?: string): string {
	if (infobaseId?.trim()) {
		return infobaseId.trim();
	}
	return crypto.createHash('sha256').update(`${name}\0${connect}`, 'utf8').digest('hex').slice(0, 12);
}

function sameConnect(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export function validateInfobaseLinkInput(
	input: UpsertInfobaseLinkDraft,
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): {
	readonly name: string;
	readonly connect: string;
	readonly clientKind?: InfobaseClientKind;
} {
	const name = typeof input.name === 'string' ? input.name.trim() : '';
	const connect = typeof input.connect === 'string' ? input.connect.trim() : '';
	if (!name) {
		throw new Error('Укажите имя информационной базы.');
	}
	if (!connect) {
		throw new Error('Укажите строку подключения к информационной базе.');
	}
	if (name.toUpperCase().endsWith('-STR') || STR_PATTERN_RE.test(name)) {
		throw new Error(`Привязка заблокирована: имя «${name}» указывает на сервисную базу Хранилища (*-STR).`);
	}

	assertSafeInfobaseOperation(connect, projectRoot, env);

	let clientKind: InfobaseClientKind | undefined;
	if (input.clientKind !== undefined) {
		if (input.clientKind !== 'auto' && input.clientKind !== 'thin' && input.clientKind !== 'thick') {
			throw new Error(`Недопустимый режим клиента: ${String(input.clientKind)}.`);
		}
		clientKind = input.clientKind;
	}

	return { name, connect, ...(clientKind ? { clientKind } : {}) };
}

export function upsertInfobaseLinkInModel(
	file: InfobaseLinksFile,
	input: UpsertInfobaseLinkDraft,
	options: {
		readonly projectRoot?: string;
		readonly env?: NodeJS.ProcessEnv;
		readonly nowIso?: string;
	} = {}
): InfobaseLinksFile {
	const validated = validateInfobaseLinkInput(input, options.projectRoot, options.env);
	const existingIndexById = input.id ? file.links.findIndex((item) => item.id === input.id) : -1;
	const existingIndex =
		existingIndexById >= 0
			? existingIndexById
			: file.links.findIndex(
					(item) =>
						(input.infobaseId && item.infobaseId === input.infobaseId) ||
						sameConnect(item.connect, validated.connect)
				);

	const existing = existingIndex >= 0 ? file.links[existingIndex] : undefined;
	const id = input.id?.trim() || existing?.id || computeDraftLinkId(validated.name, validated.connect, input.infobaseId);
	const isDefault = input.isDefault ?? existing?.isDefault ?? file.links.length === 0;
	const pinned = input.pinned ?? existing?.pinned ?? false;
	const ibUser = input.ibUser !== undefined ? input.ibUser.trim() || undefined : existing?.ibUser;
	const infobaseId = input.infobaseId !== undefined ? input.infobaseId.trim() || undefined : existing?.infobaseId;
	const platformVersion =
		input.platformVersion !== undefined
			? input.platformVersion.trim() || undefined
			: existing?.platformVersion;
	const clientKind = validated.clientKind ?? existing?.clientKind;
	const extraArgs = input.extraArgs !== undefined ? input.extraArgs.trim() || undefined : existing?.extraArgs;
	const source = input.source ?? existing?.source ?? 'manual';

	const nextEntry = cleanLinkEntry({
		id,
		name: validated.name,
		connect: validated.connect,
		...(ibUser ? { ibUser } : {}),
		...(infobaseId ? { infobaseId } : {}),
		...(isDefault ? { isDefault: true } : {}),
		...(pinned ? { pinned: true } : {}),
		...(platformVersion ? { platformVersion } : {}),
		...(clientKind ? { clientKind } : {}),
		...(extraArgs ? { extraArgs } : {}),
		source,
		updatedAt: options.nowIso ?? new Date().toISOString(),
	});

	const nextLinks = file.links.map((item) => {
		if (!isDefault || item.id === id) {
			return item;
		}
		if (!item.isDefault) {
			return item;
		}
		const copy = { ...item };
		delete (copy as { isDefault?: boolean }).isDefault;
		return copy;
	});

	if (existingIndex >= 0) {
		nextLinks[existingIndex] = nextEntry;
	} else {
		nextLinks.push(nextEntry);
	}

	let nextDefaultId: string | undefined;
	if (isDefault) {
		nextDefaultId = id;
	} else if (file.defaultLinkId === id) {
		// Пользователь явно снял флаг isDefault с текущей основной ИБ
		nextDefaultId = nextLinks.find((item) => item.id !== id && item.isDefault === true)?.id;
	} else {
		nextDefaultId = file.defaultLinkId ?? nextLinks.find((item) => item.isDefault === true)?.id;
	}

	return {
		version: 1,
		...(nextDefaultId ? { defaultLinkId: nextDefaultId } : {}),
		links: nextLinks,
	};
}

export function removeInfobaseLinkFromModel(file: InfobaseLinksFile, linkId: string): InfobaseLinksFile {
	const remaining = file.links.filter((item) => item.id !== linkId);
	let defaultLinkId = file.defaultLinkId === linkId ? undefined : file.defaultLinkId;
	if (!defaultLinkId && remaining.length > 0) {
		defaultLinkId = remaining[0].id;
		remaining[0] = { ...remaining[0], isDefault: true };
	}
	return {
		version: 1,
		...(defaultLinkId ? { defaultLinkId } : {}),
		links: remaining,
	};
}

export function setDefaultInfobaseLinkInModel(
	file: InfobaseLinksFile,
	linkId: string,
	nowIso: string = new Date().toISOString()
): InfobaseLinksFile {
	if (!file.links.some((item) => item.id === linkId)) {
		return file;
	}
	const links = file.links.map((item) => {
		if (item.id === linkId) {
			return { ...item, isDefault: true, updatedAt: nowIso };
		}
		if (!item.isDefault) {
			return item;
		}
		const copy = { ...item };
		delete (copy as { isDefault?: boolean }).isDefault;
		return copy;
	});
	return {
		version: 1,
		defaultLinkId: linkId,
		links,
	};
}

export function togglePinnedInfobaseLinkInModel(
	file: InfobaseLinksFile,
	linkId: string,
	pinned?: boolean,
	nowIso: string = new Date().toISOString()
): InfobaseLinksFile {
	const links = file.links.map((item) => {
		if (item.id !== linkId) {
			return item;
		}
		const nextPinned = pinned ?? !(item.pinned === true);
		const copy: InfobaseLinkEntry = {
			...item,
			...(nextPinned ? { pinned: true } : {}),
			updatedAt: nowIso,
		};
		if (!nextPinned) {
			delete (copy as { pinned?: boolean }).pinned;
		}
		return copy;
	});
	return {
		version: 1,
		...(file.defaultLinkId ? { defaultLinkId: file.defaultLinkId } : {}),
		links,
	};
}

// -----------------------------------------------------------------------------
// Line-preserving .env parser & patcher (Safe .env Editor)
// -----------------------------------------------------------------------------

interface ParsedDotEnvSpan {
	readonly startLine: number;
	readonly endLine: number;
	readonly indent: string;
	readonly exportPrefix: string;
	readonly key: string;
	readonly eqPart: string;
	readonly afterEqSpace: string;
	readonly rawValue: string;
	readonly quoteStyle: DotEnvQuoteStyle;
	readonly trailingSuffix: string;
}

function closingQuoteIndex(body: string, quote: string): number {
	if (quote !== '"') {
		return body.indexOf(quote);
	}
	for (let i = 0; i < body.length; i++) {
		if (body[i] === '\\') {
			i++;
		} else if (body[i] === '"') {
			return i;
		}
	}
	return -1;
}

function unescapeDoubleQuoted(raw: string): string {
	return raw.replace(/\\([nrt\\"])/g, (_, ch: string) => DOUBLE_QUOTE_UNESCAPES[ch] ?? ch);
}

function escapeDoubleQuoted(value: string): string {
	return value
		.replace(/\\/g, '\\\\')
		.replace(/"/g, '\\"')
		.replace(/\r/g, '\\r')
		.replace(/\n/g, '\\n')
		.replace(/\t/g, '\\t');
}

function detectEol(text: string): '\r\n' | '\n' {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function scanDotEnvSpans(text: string): {
	readonly hasBom: boolean;
	readonly eol: '\r\n' | '\n';
	readonly lines: string[];
	readonly spans: ParsedDotEnvSpan[];
} {
	const hasBom = text.startsWith('\uFEFF');
	const bodyText = hasBom ? text.slice(1) : text;
	const eol = detectEol(bodyText);
	const lines = bodyText === '' ? [] : bodyText.split(/\r?\n/);
	const spans: ParsedDotEnvSpan[] = [];

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const trimmed = line.trim();
		if (trimmed === '' || trimmed.startsWith('#')) {
			continue;
		}
		const match = DOTENV_ASSIGNMENT_RE.exec(line);
		if (!match) {
			continue;
		}

		const indent = match[1];
		const exportPrefix = match[2] ?? '';
		const key = match[3];
		const eqPart = match[4];
		const afterEqSpace = match[5];
		const rest = match[6];

		const quote = rest[0];
		if (quote === '"' || quote === "'" || quote === '`') {
			const quoteStyle: DotEnvQuoteStyle =
				quote === '"' ? 'double' : quote === "'" ? 'single' : 'backtick';
			let content = rest.slice(1);
			let endLine = index;
			let close = closingQuoteIndex(content, quote);
			while (close < 0 && endLine + 1 < lines.length) {
				endLine++;
				content += `\n${lines[endLine]}`;
				close = closingQuoteIndex(content, quote);
			}
			const inside = close < 0 ? content : content.slice(0, close);
			const trailingSuffix = close < 0 ? '' : content.slice(close + 1);
			const rawValue = quote === '"' ? unescapeDoubleQuoted(inside) : inside;
			spans.push({
				startLine: index,
				endLine,
				indent,
				exportPrefix,
				key,
				eqPart,
				afterEqSpace,
				rawValue,
				quoteStyle,
				trailingSuffix,
			});
			index = endLine;
			continue;
		}

		if (rest.startsWith('#') && afterEqSpace.length > 0) {
			spans.push({
				startLine: index,
				endLine: index,
				indent,
				exportPrefix,
				key,
				eqPart,
				afterEqSpace,
				rawValue: '',
				quoteStyle: 'none',
				trailingSuffix: rest,
			});
			continue;
		}

		const commentIdx = rest.search(/\s#/);
		const rawSegment = commentIdx < 0 ? rest : rest.slice(0, commentIdx);
		const trailingSuffix = commentIdx < 0 ? '' : rest.slice(commentIdx);
		spans.push({
			startLine: index,
			endLine: index,
			indent,
			exportPrefix,
			key,
			eqPart,
			afterEqSpace,
			rawValue: rawSegment.trim(),
			quoteStyle: 'none',
			trailingSuffix,
		});
	}

	return { hasBom, eol, lines, spans };
}

function toDto(span: ParsedDotEnvSpan): DotEnvEntryDto {
	const isSecret = isSecretDotEnvKey(span.key);
	const isReadOnlyBlocked = isBlockedDotEnvKey(span.key);
	const hasValue = span.rawValue.length > 0;
	const inlineComment = span.trailingSuffix.trim().startsWith('#')
		? span.trailingSuffix.trim()
		: undefined;

	return {
		key: span.key,
		value: isSecret ? undefined : span.rawValue,
		displayValue: isSecret ? (hasValue ? SECRET_MASK_VALUE : '') : span.rawValue,
		isSecret,
		hasValue,
		isReadOnlyBlocked,
		...(isReadOnlyBlocked ? { blockReason: blockedReasonForKey(span.key) } : {}),
		quoteStyle: span.quoteStyle,
		lineNumber: span.startLine + 1,
		hasExportPrefix: span.exportPrefix.length > 0,
		...(inlineComment ? { inlineComment } : {}),
	};
}

/**
 * Разбирает содержимое `.env` в список DTO для UI.
 * Секретные ключи (`/PASSWORD|PWD|SECRET|TOKEN|KEY|PASS/i`) НИКОГДА не содержат
 * открытого значения в поле `value` (только `hasValue` и маску `••••••••`).
 */
export function parseDotEnvEntries(text: string): DotEnvParseResult {
	const scanned = scanDotEnvSpans(text);
	const orderedKeys: string[] = [];
	const byKey = new Map<string, ParsedDotEnvSpan>();

	for (const span of scanned.spans) {
		if (!byKey.has(span.key)) {
			orderedKeys.push(span.key);
		}
		byKey.set(span.key, span);
	}

	const entries = orderedKeys
		.map((key) => byKey.get(key))
		.filter((span): span is ParsedDotEnvSpan => span !== undefined)
		.map(toDto);

	return {
		entries,
		hasBom: scanned.hasBom,
		eol: scanned.eol,
	};
}

function formatDotEnvValue(value: string, preferredStyle: DotEnvQuoteStyle): string {
	if (preferredStyle === 'double') {
		return `"${escapeDoubleQuoted(value)}"`;
	}
	if (preferredStyle === 'single') {
		if (!value.includes("'") && !value.includes('\n') && !value.includes('\r')) {
			return `'${value}'`;
		}
		return `"${escapeDoubleQuoted(value)}"`;
	}
	if (preferredStyle === 'backtick') {
		if (!value.includes('`')) {
			return `\`${value}\``;
		}
		return `"${escapeDoubleQuoted(value)}"`;
	}

	if (value === '') {
		return '';
	}
	const needsQuoting =
		/^\s|\s$/.test(value) ||
		/[\r\n]/.test(value) ||
		/(?:^|\s)#/.test(value) ||
		value.startsWith('"') ||
		value.startsWith("'") ||
		value.startsWith('`');
	if (!needsQuoting) {
		return value;
	}
	return `"${escapeDoubleQuoted(value)}"`;
}

function expandDotEnvReferences(value: string, resolve: (name: string) => string | undefined): string {
	return value.replace(
		DOTENV_REFERENCE_RE,
		(whole: string, escaped: string, name: string, fallback: string | undefined) => {
			if (escaped) {
				return whole.slice(1);
			}
			const found = resolve(name);
			if (fallback !== undefined) {
				return found === undefined || found === '' ? fallback : found;
			}
			return found ?? '';
		}
	);
}

function extractBaseNameFromSyncConnection(connect: string | undefined): string | undefined {
	if (!connect?.trim()) {
		return undefined;
	}
	const refMatch = /(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (refMatch?.[1]?.trim()) {
		return refMatch[1].trim();
	}
	const slashMatch = /^\/S\s*"?[^"\\]+\\([^"]+)"?/i.exec(connect.trim());
	if (slashMatch?.[1]?.trim()) {
		return slashMatch[1].trim();
	}
	const fileMatch = /(?:^|;)\s*File\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (fileMatch?.[1]?.trim()) {
		const parts = fileMatch[1].trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
		return parts.at(-1);
	}
	return undefined;
}

function buildEffectiveEnvOverlay(
	currentMap: ReadonlyMap<string, string>,
	env: NodeJS.ProcessEnv,
	proposed?: { readonly key: string; readonly value: string }
): NodeJS.ProcessEnv {
	const effectiveEnv: NodeJS.ProcessEnv = { ...env };
	for (const [entryKey, entryValue] of currentMap.entries()) {
		if (entryValue !== '' || effectiveEnv[entryKey] === undefined) {
			effectiveEnv[entryKey] = entryValue;
		}
	}
	if (proposed) {
		effectiveEnv[proposed.key] = proposed.value;
	}
	return effectiveEnv;
}

function isTargetGuardKey(key: string): boolean {
	const upperKey = key.trim().toUpperCase();
	return isInfobaseConnectionEnvKey(key) || upperKey === 'DEV_IB_NAME' || IB_URL_ENV_KEYS.has(upperKey);
}

function validateExpandedTargetValue(
	key: string,
	expandedValue: string,
	effectiveEnv: NodeJS.ProcessEnv,
	projectRoot?: string
): void {
	const upperKey = key.trim().toUpperCase();
	const forbiddenSyncConnection = effectiveEnv.SYNC_IB_CONNECTION?.trim() || undefined;
	const protectedPatterns = parseProtectedIbPatterns(effectiveEnv.PROTECTED_IB_PATTERNS?.trim());
	const allowedDbs = parseAllowedDbs(effectiveEnv.RUNTIME_1C_ALLOWED_DBS?.trim());

	if (isInfobaseConnectionEnvKey(key)) {
		assertSafeDevIbConnection(expandedValue, forbiddenSyncConnection, protectedPatterns, allowedDbs);
		if (projectRoot) {
			assertSafeInfobaseOperation(expandedValue, projectRoot, effectiveEnv);
		}
		return;
	}

	if (upperKey === 'DEV_IB_NAME') {
		if (expandedValue.toUpperCase().endsWith('-STR') || STR_PATTERN_RE.test(expandedValue)) {
			throw new Error(
				`Операция заблокирована: значение DEV_IB_NAME «${expandedValue}» указывает на сервисную базу Хранилища (*-STR).`
			);
		}
		const forbiddenBaseName = extractBaseNameFromSyncConnection(forbiddenSyncConnection);
		if (forbiddenBaseName && expandedValue.toLowerCase() === forbiddenBaseName.toLowerCase()) {
			throw new Error(
				`Операция заблокирована: значение DEV_IB_NAME «${expandedValue}» совпадает с сервисной базой синхронизации SYNC_IB_CONNECTION.`
			);
		}
		return;
	}

	if (IB_URL_ENV_KEYS.has(upperKey)) {
		assertSafeODataTarget(expandedValue, projectRoot, effectiveEnv);
	}
}

function validateDotEnvOperation(
	op: DotEnvPatchOperation,
	currentText: string,
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): void {
	const key = op.key.trim();
	if (!isValidDotEnvKey(key)) {
		throw new Error(`Недопустимое имя переменной .env: «${op.key}».`);
	}
	if (isBlockedDotEnvKey(key)) {
		throw new Error(blockedReasonForKey(key));
	}
	if (op.type !== 'set') {
		return;
	}

	const trimmedValue = op.value.trim();
	if (!trimmedValue) {
		return;
	}

	const currentMap = parseDotEnv(currentText, (name) => env[name]);
	const resolve = (name: string): string | undefined => (currentMap.has(name) ? currentMap.get(name) : env[name]);
	const expandedValue = expandDotEnvReferences(trimmedValue, resolve).trim();
	const effectiveEnv = buildEffectiveEnvOverlay(currentMap, env, { key, value: expandedValue });

	validateExpandedTargetValue(key, expandedValue, effectiveEnv, projectRoot);
}

function validateDependentTargetsAfterPatch(
	prevText: string,
	nextText: string,
	changedKey: string,
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): void {
	const prevMap = parseDotEnv(prevText, (name) => env[name]);
	const nextMap = parseDotEnv(nextText, (name) => env[name]);
	const effectiveEnv = buildEffectiveEnvOverlay(nextMap, env);

	for (const [entryKey, nextRaw] of nextMap.entries()) {
		if (entryKey === changedKey || !isTargetGuardKey(entryKey)) {
			continue;
		}
		const nextTrimmed = nextRaw.trim();
		const prevTrimmed = prevMap.get(entryKey)?.trim() ?? '';
		if (!nextTrimmed || nextTrimmed === prevTrimmed) {
			continue;
		}
		validateExpandedTargetValue(entryKey, nextTrimmed, effectiveEnv, projectRoot);
	}
}

/**
 * Применяет операции редактирования/удаления к `.env` с сохранением комментариев,
 * пустых строк, порядка переменных, отступов, префикса `export` и стиля кавычек.
 */
export function updateDotEnvPreservingLines(
	text: string,
	operations: readonly DotEnvPatchOperation[],
	options: { readonly projectRoot?: string; readonly env?: NodeJS.ProcessEnv } = {}
): string {
	let currentText = text;

	for (const rawOp of operations) {
		const op: DotEnvPatchOperation =
			rawOp.type === 'set'
				? { type: 'set', key: rawOp.key.trim(), value: rawOp.value }
				: { type: 'delete', key: rawOp.key.trim() };

		validateDotEnvOperation(op, currentText, options.projectRoot, options.env);

		const scanned = scanDotEnvSpans(currentText);
		const lines = [...scanned.lines];
		const matchingSpans = scanned.spans.filter((span) => span.key === op.key);
		let nextText: string;

		if (op.type === 'delete') {
			if (matchingSpans.length === 0) {
				continue;
			}
			for (let i = matchingSpans.length - 1; i >= 0; i--) {
				const span = matchingSpans[i];
				lines.splice(span.startLine, span.endLine - span.startLine + 1);
			}
			const joined = lines.join(scanned.eol);
			nextText = `${scanned.hasBom ? '\uFEFF' : ''}${joined}`;
		} else if (matchingSpans.length > 0) {
			// Обновляем последнее активное присваивание (оно побеждает в dotenv)
			const target = matchingSpans[matchingSpans.length - 1];
			const formattedVal = formatDotEnvValue(op.value, target.quoteStyle);
			const replacementLine = `${target.indent}${target.exportPrefix}${target.key}${target.eqPart}${target.afterEqSpace}${formattedVal}${target.trailingSuffix}`;
			lines.splice(target.startLine, target.endLine - target.startLine + 1, replacementLine);
			const joined = lines.join(scanned.eol);
			nextText = `${scanned.hasBom ? '\uFEFF' : ''}${joined}`;
		} else {
			// Добавление новой переменной в конец файла с сохранением перевода строки
			const newLine = `${op.key}=${formatDotEnvValue(op.value, 'none')}`;
			if (lines.length === 0) {
				nextText = `${scanned.hasBom ? '\uFEFF' : ''}${newLine}${scanned.eol}`;
			} else {
				const endsWithEmpty = lines[lines.length - 1] === '';
				if (endsWithEmpty) {
					lines.splice(lines.length - 1, 0, newLine);
				} else {
					lines.push(newLine);
				}
				nextText = `${scanned.hasBom ? '\uFEFF' : ''}${lines.join(scanned.eol)}`;
			}
		}

		validateDependentTargetsAfterPatch(currentText, nextText, op.key, options.projectRoot, options.env);
		currentText = nextText;
	}

	return currentText;
}

/**
 * Добавляет правило (по умолчанию `.env`) в `.gitignore`, если его там ещё нет.
 */
export function appendGitignoreRuleIfMissing(
	gitignoreText: string,
	rule: string = '.env'
): { readonly updated: string; readonly changed: boolean } {
	const normalizedRule = rule.trim();
	const eol = detectEol(gitignoreText);
	const lines = gitignoreText.replace(/^\uFEFF/, '').split(/\r?\n/);
	const alreadyPresent = lines.some((line) => {
		const trimmed = line.trim();
		return trimmed === normalizedRule || trimmed === `/${normalizedRule}`;
	});
	if (alreadyPresent) {
		return { updated: gitignoreText, changed: false };
	}

	const trimmedEnd = gitignoreText.replace(/[\r\n]+$/, '');
	if (!trimmedEnd) {
		return {
			updated: `# Переменные окружения и секреты проекта${eol}${normalizedRule}${eol}`,
			changed: true,
		};
	}

	return {
		updated: `${trimmedEnd}${eol}${eol}# Переменные окружения и секреты проекта${eol}${normalizedRule}${eol}`,
		changed: true,
	};
}
