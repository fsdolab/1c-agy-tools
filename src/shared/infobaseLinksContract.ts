/**
 * Общий контракт файла привязок информационных баз `.agt/infobase-links.json`
 * и схемы ключей хранения паролей в `SecretStorage`.
 *
 * Чистый Node-модуль без импорта `vscode`, используемый как в подсистеме проектов,
 * так и в подсистеме администрирования ИБ.
 *
 * @module infobaseLinksContract
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AGT_INFOBASE_LINKS_REL_PATH } from './projectStateDir';

export type InfobaseLinkSource = 'manual' | 'env' | 'wizard';

export type InfobaseClientKind = 'auto' | 'thin' | 'thick';

/** Описание одной привязанной информационной базы в `.agt/infobase-links.json`. */
export interface InfobaseLinkEntry {
	/** Стабильный идентификатор привязки внутри файла проекта. */
	readonly id: string;
	/** Отображаемое имя информационной базы (например, `DEMOAI27`). */
	readonly name: string;
	/** Строка подключения (`Srvr="…";Ref="…";` или `File="…";`). */
	readonly connect: string;
	/** Имя пользователя ИБ (без пароля). */
	readonly ibUser?: string;
	/** Идентификатор записи из `ibases.v8i` (`ID=`), если известен. */
	readonly infobaseId?: string;
	/** Признак основной (по умолчанию) ИБ для проекта. */
	readonly isDefault?: boolean;
	/** Признак закрепления в панели «Информационные базы». */
	readonly pinned?: boolean;
	/** Персональная версия платформы для этой ИБ (перекрывает `ibases.v8i` и работает для `CommonInfoBases`). */
	readonly platformVersion?: string;
	/** Режим клиента при запуске: `auto` (`1cestart`), `thin` (`1cv8c`), `thick` (`1cv8`). */
	readonly clientKind?: InfobaseClientKind;
	/** Дополнительные ключи запуска платформы (например `/Debug -http`, `/C ...`). */
	readonly extraArgs?: string;
	/** Источник создания привязки. */
	readonly source?: InfobaseLinkSource;
	/** Дата/время последнего обновления в ISO-формате. */
	readonly updatedAt?: string;
}

/** Структура файла `.agt/infobase-links.json`. */
export interface InfobaseLinksFile {
	readonly version: 1;
	readonly defaultLinkId?: string;
	readonly links: readonly InfobaseLinkEntry[];
}

export const INFOBASE_SECRET_KEY_PREFIX = '1c-agy-tools.ibases.pwd.';

const EMPTY_LINKS_FILE: InfobaseLinksFile = {
	version: 1,
	links: [],
};

/**
 * Детерминированный ключ для хранения пароля ИБ в `vscode.ExtensionContext.secrets`.
 * Не содержит открытую строку подключения или учётные данные.
 */
export function infobaseSecretKey(idOrConnect: string): string {
	const normalized = idOrConnect.trim();
	const digest = crypto
		.createHash('sha256')
		.update(normalized, 'utf8')
		.digest('hex')
		.slice(0, 16);
	return `${INFOBASE_SECRET_KEY_PREFIX}${digest}`;
}

function isValidLinkSource(value: unknown): value is InfobaseLinkSource {
	return value === 'manual' || value === 'env' || value === 'wizard';
}

function isValidClientKind(value: unknown): value is InfobaseClientKind {
	return value === 'auto' || value === 'thin' || value === 'thick';
}

function deriveFallbackLinkId(name: string, connect: string, infobaseId?: string): string {
	if (infobaseId) {
		return infobaseId;
	}
	return crypto
		.createHash('sha256')
		.update(`${name}\0${connect}`, 'utf8')
		.digest('hex')
		.slice(0, 12);
}

export function normalizeLinkEntry(raw: unknown): InfobaseLinkEntry | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return undefined;
	}
	const record = raw as Record<string, unknown>;
	const name = typeof record.name === 'string' ? record.name.trim() : '';
	const connect = typeof record.connect === 'string' ? record.connect.trim() : '';
	if (!name || !connect) {
		return undefined;
	}

	const infobaseId =
		typeof record.infobaseId === 'string' && record.infobaseId.trim()
			? record.infobaseId.trim()
			: undefined;
	const rawId = typeof record.id === 'string' ? record.id.trim() : '';
	const id = rawId || deriveFallbackLinkId(name, connect, infobaseId);

	const ibUser =
		typeof record.ibUser === 'string' && record.ibUser.trim()
			? record.ibUser.trim()
			: undefined;
	const updatedAt =
		typeof record.updatedAt === 'string' && record.updatedAt.trim()
			? record.updatedAt.trim()
			: undefined;
	const platformVersion =
		typeof record.platformVersion === 'string' && record.platformVersion.trim()
			? record.platformVersion.trim()
			: undefined;
	const extraArgs =
		typeof record.extraArgs === 'string' && record.extraArgs.trim()
			? record.extraArgs.trim()
			: undefined;

	return {
		id,
		name,
		connect,
		...(ibUser !== undefined ? { ibUser } : {}),
		...(infobaseId !== undefined ? { infobaseId } : {}),
		...(record.isDefault === true ? { isDefault: true } : {}),
		...(record.pinned === true ? { pinned: true } : {}),
		...(platformVersion !== undefined ? { platformVersion } : {}),
		...(isValidClientKind(record.clientKind) ? { clientKind: record.clientKind } : {}),
		...(extraArgs !== undefined ? { extraArgs } : {}),
		...(isValidLinkSource(record.source) ? { source: record.source } : {}),
		...(updatedAt !== undefined ? { updatedAt } : {}),
	};
}

/**
 * Разбирает JSON-содержимое `.agt/infobase-links.json`.
 * При пустом или некорректном содержимом возвращает пустую структуру `{ version: 1, links: [] }`.
 */
export function parseInfobaseLinksJson(raw: string): InfobaseLinksFile {
	const cleaned = raw.replace(/^\uFEFF/, '').trim();
	if (!cleaned) {
		return EMPTY_LINKS_FILE;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(cleaned);
	} catch {
		return EMPTY_LINKS_FILE;
	}

	let rawLinks: unknown[] = [];
	let defaultLinkId: string | undefined;

	if (Array.isArray(parsed)) {
		rawLinks = parsed;
	} else if (parsed && typeof parsed === 'object') {
		const obj = parsed as Record<string, unknown>;
		if (Array.isArray(obj.links)) {
			rawLinks = obj.links;
		}
		if (typeof obj.defaultLinkId === 'string' && obj.defaultLinkId.trim()) {
			defaultLinkId = obj.defaultLinkId.trim();
		}
	} else {
		return EMPTY_LINKS_FILE;
	}

	const links: InfobaseLinkEntry[] = [];
	const seenIds = new Set<string>();
	for (const item of rawLinks) {
		const normalized = normalizeLinkEntry(item);
		if (!normalized || seenIds.has(normalized.id)) {
			continue;
		}
		seenIds.add(normalized.id);
		links.push(normalized);
	}

	if (defaultLinkId && !seenIds.has(defaultLinkId)) {
		defaultLinkId = undefined;
	}
	if (!defaultLinkId) {
		const flagged = links.find((entry) => entry.isDefault === true);
		if (flagged) {
			defaultLinkId = flagged.id;
		}
	}

	return {
		version: 1,
		...(defaultLinkId !== undefined ? { defaultLinkId } : {}),
		links,
	};
}

/**
 * Синхронно читает `.agt/infobase-links.json` из корня проекта.
 * При отсутствии файла или ошибке чтения возвращает пустую структуру `{ version: 1, links: [] }`.
 */
export function readInfobaseLinksSync(projectRoot: string): InfobaseLinksFile {
	if (!projectRoot) {
		return EMPTY_LINKS_FILE;
	}
	const filePath = path.resolve(projectRoot, AGT_INFOBASE_LINKS_REL_PATH);
	try {
		const raw = fs.readFileSync(filePath, 'utf8');
		return parseInfobaseLinksJson(raw);
	} catch {
		return EMPTY_LINKS_FILE;
	}
}
