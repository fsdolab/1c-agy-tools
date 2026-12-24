/**
 * Хранилище привязок информационных баз к проекту (`.agt/infobase-links.json`),
 * автодетект `DEV_IB_CONNECTION` из `.env`, проверка безопасности `DEMOAI27-STR`
 * и работа с паролями исключительно через `SecretStorage`.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module infobaseLinksStore
 */

import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import {
	infobaseSecretKey,
	parseInfobaseLinksJson,
	readInfobaseLinksSync,
	type InfobaseClientKind,
	type InfobaseLinkEntry,
	type InfobaseLinkSource,
	type InfobaseLinksFile,
} from '../../shared/infobaseLinksContract';
import { infobaseLinksFilePath } from '../../shared/projectStateDir';
import {
	assertSafeDevIbConnection,
	parseAllowedDbs,
	parseProtectedIbPatterns,
} from '../configuration/incrementalSyncCore';

export {
	infobaseSecretKey,
	parseInfobaseLinksJson,
	readInfobaseLinksSync,
	type InfobaseClientKind,
	type InfobaseLinkEntry,
	type InfobaseLinkSource,
	type InfobaseLinksFile,
};

/** Структурный контракт `vscode.SecretStorage` без зависимости от модуля `vscode`. */
export interface SecretStorageLike {
	get(key: string): Thenable<string | undefined>;
	store(key: string, value: string): Thenable<void>;
	delete(key: string): Thenable<void>;
}

export interface UpsertInfobaseLinkInput {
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

/** Локальный профиль запуска ИБ (работает и для `CommonInfoBases` без изменения `v8i`). */
export interface InfobaseLaunchProfile {
	readonly platformVersion?: string;
	readonly clientKind?: InfobaseClientKind;
	readonly ibUser?: string;
	readonly extraArgs?: string;
}

export interface EnvDetectedInfobase {
	readonly entry: InfobaseLinkEntry;
	readonly password?: string;
}

/**
 * Читает `.env` в корне проекта синхронно.
 */
export function readProjectDotEnvSync(
	projectRoot: string,
	env: NodeJS.ProcessEnv = process.env
): Map<string, string> {
	if (!projectRoot) {
		return new Map();
	}
	const envPath = path.join(projectRoot, '.env');
	try {
		if (!fssync.existsSync(envPath)) {
			return new Map();
		}
		const raw = fssync.readFileSync(envPath, 'utf8');
		return parseDotEnv(raw, (key) => env[key]);
	} catch {
		return new Map();
	}
}

/**
 * Собирает параметры защиты ИБ (`SYNC_IB_CONNECTION`, `PROTECTED_IB_PATTERNS`, `RUNTIME_1C_ALLOWED_DBS`)
 * из `.env` проекта и переменных окружения процесса.
 */
export function resolveSafetyGuardConfig(
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): {
	forbiddenSyncConnection?: string;
	protectedPatterns: string[];
	allowedDbs: string[];
} {
	const dotEnv = projectRoot ? readProjectDotEnvSync(projectRoot, env) : new Map<string, string>();
	const forbiddenSyncConnection =
		dotEnv.get('SYNC_IB_CONNECTION')?.trim() || env.SYNC_IB_CONNECTION?.trim() || undefined;
	const protectedRaw =
		dotEnv.get('PROTECTED_IB_PATTERNS')?.trim() || env.PROTECTED_IB_PATTERNS?.trim() || undefined;
	const allowedRaw =
		dotEnv.get('RUNTIME_1C_ALLOWED_DBS')?.trim() || env.RUNTIME_1C_ALLOWED_DBS?.trim() || undefined;
	return {
		forbiddenSyncConnection,
		protectedPatterns: parseProtectedIbPatterns(protectedRaw),
		allowedDbs: parseAllowedDbs(allowedRaw),
	};
}

/**
 * Блокирует любые операции над сервисной базой `DEMOAI27-STR` (`*-STR`, `SYNC_IB_CONNECTION`)
 * и защищёнными ИБ из `PROTECTED_IB_PATTERNS` / `RUNTIME_1C_ALLOWED_DBS`.
 */
export function assertSafeInfobaseOperation(
	connectionString: string,
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): void {
	const guard = resolveSafetyGuardConfig(projectRoot, env);
	assertSafeDevIbConnection(
		connectionString,
		guard.forbiddenSyncConnection,
		guard.protectedPatterns,
		guard.allowedDbs
	);
}

/**
 * Нормализует строку подключения из `.env` (например `/S 127.0.0.1\DEMOAI27` или `Srvr="...";Ref="...";`)
 * к каноническому виду для `InfobaseLinkEntry`.
 */
export function normalizeConnectStringForLink(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) {
		return '';
	}
	if (/Srvr\s*=|File\s*=/i.test(trimmed)) {
		return trimmed;
	}
	const srvMatch = /^\/S\s*"?([^"\\]+)\\([^"]+)"?$/i.exec(trimmed);
	if (srvMatch) {
		return `Srvr="${srvMatch[1].trim()}";Ref="${srvMatch[2].trim()}";`;
	}
	const fileMatch = /^\/F\s*"?([^"]+)"?$/i.exec(trimmed);
	if (fileMatch) {
		return `File="${fileMatch[1].trim()}";`;
	}
	return trimmed;
}

function inferInfobaseNameFromConnect(connect: string, projectRoot: string): string {
	const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (refMatch?.[1]?.trim()) {
		return refMatch[1].trim();
	}
	const fileMatch = /File\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (fileMatch?.[1]?.trim()) {
		const cleaned = fileMatch[1].trim().replace(/[\\/]+$/, '');
		return path.basename(cleaned) || path.basename(projectRoot) || 'Infobase';
	}
	const slashMatch = /[/\\]([^/\\"]+)$/.exec(connect);
	if (slashMatch?.[1]?.trim()) {
		return slashMatch[1].trim();
	}
	return path.basename(projectRoot) || 'Infobase';
}

function computeLinkId(name: string, connect: string, infobaseId?: string): string {
	if (infobaseId?.trim()) {
		return infobaseId.trim();
	}
	return crypto.createHash('sha256').update(`${name}\0${connect}`, 'utf8').digest('hex').slice(0, 12);
}

/**
 * Автоопределение ИБ разработки из `.env` (`DEV_IB_CONNECTION`, `DEV_IB_USER`, `DEV_IB_PASSWORD`).
 * Пароль возвращается отдельно в памяти и никогда не сохраняется в `InfobaseLinkEntry`.
 */
export function detectDevInfobaseFromEnv(
	projectRoot: string,
	env: NodeJS.ProcessEnv = process.env
): EnvDetectedInfobase | undefined {
	if (!projectRoot) {
		return undefined;
	}
	const dotEnv = readProjectDotEnvSync(projectRoot, env);
	const rawConnect = dotEnv.get('DEV_IB_CONNECTION')?.trim();
	if (!rawConnect) {
		return undefined;
	}
	assertSafeInfobaseOperation(rawConnect, projectRoot, env);

	const connect = normalizeConnectStringForLink(rawConnect);
	const name = dotEnv.get('DEV_IB_NAME')?.trim() || inferInfobaseNameFromConnect(connect, projectRoot);
	const ibUser = dotEnv.get('DEV_IB_USER')?.trim() || undefined;
	const password = dotEnv.get('DEV_IB_PASSWORD');

	const entry: InfobaseLinkEntry = {
		id: computeLinkId(name, connect),
		name,
		connect,
		...(ibUser ? { ibUser } : {}),
		isDefault: true,
		pinned: true,
		source: 'env',
	};

	return {
		entry,
		...(password !== undefined && password !== '' ? { password } : {}),
	};
}

/**
 * Читает `.agt/infobase-links.json` асинхронно.
 */
export async function readInfobaseLinks(projectRoot: string): Promise<InfobaseLinksFile> {
	if (!projectRoot) {
		return { version: 1, links: [] };
	}
	const filePath = infobaseLinksFilePath(projectRoot);
	try {
		const raw = await fs.readFile(filePath, 'utf8');
		return parseInfobaseLinksJson(raw);
	} catch {
		return { version: 1, links: [] };
	}
}

function sanitizeLinkForDisk(entry: InfobaseLinkEntry): InfobaseLinkEntry {
	return {
		id: entry.id,
		name: entry.name,
		connect: entry.connect,
		...(entry.ibUser ? { ibUser: entry.ibUser } : {}),
		...(entry.infobaseId ? { infobaseId: entry.infobaseId } : {}),
		...(entry.isDefault === true ? { isDefault: true } : {}),
		...(entry.pinned === true ? { pinned: true } : {}),
		...(entry.source ? { source: entry.source } : {}),
		...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
	};
}

/**
 * Атомарно записывает `.agt/infobase-links.json` (без каких-либо паролей).
 */
export async function writeInfobaseLinks(projectRoot: string, file: InfobaseLinksFile): Promise<void> {
	if (!projectRoot) {
		throw new Error('Не указан корень проекта для записи .agt/infobase-links.json.');
	}
	const targetPath = infobaseLinksFilePath(projectRoot);
	await fs.mkdir(path.dirname(targetPath), { recursive: true });

	const sanitizedLinks = file.links.map(sanitizeLinkForDisk);
	const defaultId =
		file.defaultLinkId && sanitizedLinks.some((link) => link.id === file.defaultLinkId)
			? file.defaultLinkId
			: sanitizedLinks.find((link) => link.isDefault === true)?.id;

	const payload: InfobaseLinksFile = {
		version: 1,
		...(defaultId ? { defaultLinkId: defaultId } : {}),
		links: sanitizedLinks,
	};

	const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
	const json = `${JSON.stringify(payload, null, 2)}\n`;
	try {
		await fs.writeFile(tmpPath, json, 'utf8');
		await fs.rename(tmpPath, targetPath);
	} catch (err) {
		try {
			await fs.rm(tmpPath, { force: true });
		} catch {
			// ignore cleanup failure
		}
		throw err;
	}
}

function sameConnect(left: string, right: string): boolean {
	return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * Добавляет или обновляет привязку ИБ к проекту (с проверкой `assertSafeInfobaseOperation`).
 */
export async function upsertInfobaseLink(
	projectRoot: string,
	input: UpsertInfobaseLinkInput,
	env: NodeJS.ProcessEnv = process.env
): Promise<InfobaseLinksFile> {
	const name = input.name.trim();
	const connect = input.connect.trim();
	if (!name) {
		throw new Error('Не задано имя информационной базы для привязки.');
	}
	assertSafeInfobaseOperation(connect, projectRoot, env);

	const current = await readInfobaseLinks(projectRoot);
	const existingIndex = current.links.findIndex(
		(item) =>
			(input.id && item.id === input.id) ||
			(input.infobaseId && item.infobaseId === input.infobaseId) ||
			sameConnect(item.connect, connect)
	);

	const existing = existingIndex >= 0 ? current.links[existingIndex] : undefined;
	const id = input.id?.trim() || existing?.id || computeLinkId(name, connect, input.infobaseId);
	const isDefault = input.isDefault ?? existing?.isDefault ?? current.links.length === 0;
	const pinned = input.pinned ?? existing?.pinned ?? true;
	const ibUser = input.ibUser !== undefined ? input.ibUser.trim() || undefined : existing?.ibUser;
	const infobaseId = input.infobaseId?.trim() || existing?.infobaseId;
	const platformVersion =
		input.platformVersion !== undefined
			? input.platformVersion.trim() || undefined
			: existing?.platformVersion;
	const clientKind = input.clientKind !== undefined ? input.clientKind : existing?.clientKind;
	const extraArgs =
		input.extraArgs !== undefined ? input.extraArgs.trim() || undefined : existing?.extraArgs;
	const source = input.source ?? existing?.source ?? 'manual';

	const nextEntry: InfobaseLinkEntry = {
		id,
		name,
		connect,
		...(ibUser ? { ibUser } : {}),
		...(infobaseId ? { infobaseId } : {}),
		...(isDefault ? { isDefault: true } : {}),
		...(pinned ? { pinned: true } : {}),
		...(platformVersion ? { platformVersion } : {}),
		...(clientKind ? { clientKind } : {}),
		...(extraArgs ? { extraArgs } : {}),
		source,
		updatedAt: new Date().toISOString(),
	};

	const nextLinks = current.links.map((item) => {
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

	const nextFile: InfobaseLinksFile = {
		version: 1,
		defaultLinkId: isDefault ? id : current.defaultLinkId ?? nextLinks.find((l) => l.isDefault)?.id,
		links: nextLinks,
	};
	await writeInfobaseLinks(projectRoot, nextFile);
	return readInfobaseLinks(projectRoot);
}

/**
 * Удаляет привязку ИБ по `linkId`.
 */
export async function removeInfobaseLink(projectRoot: string, linkId: string): Promise<InfobaseLinksFile> {
	const current = await readInfobaseLinks(projectRoot);
	const remaining = current.links.filter((item) => item.id !== linkId);
	let defaultLinkId = current.defaultLinkId === linkId ? undefined : current.defaultLinkId;
	if (!defaultLinkId && remaining.length > 0) {
		defaultLinkId = remaining[0].id;
		remaining[0] = { ...remaining[0], isDefault: true };
	}
	const nextFile: InfobaseLinksFile = {
		version: 1,
		...(defaultLinkId ? { defaultLinkId } : {}),
		links: remaining,
	};
	await writeInfobaseLinks(projectRoot, nextFile);
	return readInfobaseLinks(projectRoot);
}

/**
 * Назначает указанную привязку основной (`isDefault`) для проекта.
 */
export async function setDefaultInfobaseLink(projectRoot: string, linkId: string): Promise<InfobaseLinksFile> {
	const current = await readInfobaseLinks(projectRoot);
	const exists = current.links.some((item) => item.id === linkId);
	if (!exists) {
		return current;
	}
	const links = current.links.map((item) => {
		if (item.id === linkId) {
			return { ...item, isDefault: true, updatedAt: new Date().toISOString() };
		}
		if (!item.isDefault) {
			return item;
		}
		const copy = { ...item };
		delete (copy as { isDefault?: boolean }).isDefault;
		return copy;
	});
	const nextFile: InfobaseLinksFile = {
		version: 1,
		defaultLinkId: linkId,
		links,
	};
	await writeInfobaseLinks(projectRoot, nextFile);
	return readInfobaseLinks(projectRoot);
}

/**
 * Переключает флаг закрепления `pinned` у привязки.
 */
export async function togglePinnedInfobaseLink(
	projectRoot: string,
	linkId: string,
	pinned?: boolean
): Promise<InfobaseLinksFile> {
	const current = await readInfobaseLinks(projectRoot);
	const links = current.links.map((item) => {
		if (item.id !== linkId) {
			return item;
		}
		const nextPinned = pinned ?? !(item.pinned === true);
		const copy: InfobaseLinkEntry = {
			...item,
			...(nextPinned ? { pinned: true } : {}),
			updatedAt: new Date().toISOString(),
		};
		if (!nextPinned) {
			delete (copy as { pinned?: boolean }).pinned;
		}
		return copy;
	});
	const nextFile: InfobaseLinksFile = {
		version: 1,
		...(current.defaultLinkId ? { defaultLinkId: current.defaultLinkId } : {}),
		links,
	};
	await writeInfobaseLinks(projectRoot, nextFile);
	return readInfobaseLinks(projectRoot);
}

/**
 * Автоматически подхватывает `DEV_IB_CONNECTION` из `.env` в `.agt/infobase-links.json`,
 * если такой привязки ещё нет. Пароль (при наличии `DEV_IB_PASSWORD`) кладётся только в `SecretStorage`.
 */
export async function syncDevInfobaseFromEnv(
	projectRoot: string,
	secrets?: SecretStorageLike,
	env: NodeJS.ProcessEnv = process.env
): Promise<InfobaseLinksFile> {
	const current = await readInfobaseLinks(projectRoot);
	let detected: EnvDetectedInfobase | undefined;
	try {
		detected = detectDevInfobaseFromEnv(projectRoot, env);
	} catch {
		return current;
	}
	if (!detected) {
		return current;
	}
	const alreadyPresent = current.links.some((item) => sameConnect(item.connect, detected.entry.connect));
	if (alreadyPresent) {
		if (secrets && detected.password !== undefined) {
			const existingPwd = await resolveInfobasePassword(secrets, detected.entry);
			if (existingPwd === undefined) {
				await storeInfobasePassword(secrets, detected.entry.connect, detected.password);
			}
		}
		return current;
	}
	const updated = await upsertInfobaseLink(
		projectRoot,
		{
			id: detected.entry.id,
			name: detected.entry.name,
			connect: detected.entry.connect,
			ibUser: detected.entry.ibUser,
			isDefault: current.links.length === 0,
			pinned: true,
			source: 'env',
		},
		env
	);
	if (secrets && detected.password !== undefined) {
		await storeInfobasePassword(secrets, detected.entry.connect, detected.password);
	}
	return updated;
}

/** Возвращает пароль ИБ из `SecretStorage`. */
export async function getInfobasePassword(
	secrets: SecretStorageLike | undefined,
	idOrConnect: string
): Promise<string | undefined> {
	if (!secrets || !idOrConnect.trim()) {
		return undefined;
	}
	return secrets.get(infobaseSecretKey(idOrConnect));
}

/** Сохраняет пароль ИБ в `SecretStorage` (пустая строка удаляет запись). */
export async function storeInfobasePassword(
	secrets: SecretStorageLike | undefined,
	idOrConnect: string,
	password: string
): Promise<void> {
	if (!secrets || !idOrConnect.trim()) {
		return;
	}
	const key = infobaseSecretKey(idOrConnect);
	if (!password) {
		await secrets.delete(key);
		return;
	}
	await secrets.store(key, password);
}

/** Удаляет пароль ИБ из `SecretStorage`. */
export async function deleteInfobasePassword(
	secrets: SecretStorageLike | undefined,
	idOrConnect: string
): Promise<void> {
	if (!secrets || !idOrConnect.trim()) {
		return;
	}
	await secrets.delete(infobaseSecretKey(idOrConnect));
}

/** Ищет пароль в `SecretStorage` по `infobaseId`, `connect` или `id`. */
export async function resolveInfobasePassword(
	secrets: SecretStorageLike | undefined,
	target: { id?: string; infobaseId?: string; connect: string }
): Promise<string | undefined> {
	if (!secrets) {
		return undefined;
	}
	const candidates = [target.connect, target.infobaseId, target.id].filter(
		(v): v is string => typeof v === 'string' && v.trim().length > 0
	);
	for (const candidate of new Set(candidates)) {
		const pwd = await getInfobasePassword(secrets, candidate);
		if (pwd !== undefined) {
			return pwd;
		}
	}
	return undefined;
}

/**
 * Структурный контракт `vscode.Memento` для хранения профилей запуска ИБ без привязки к проекту.
 */
export interface MementoLike {
	get<T>(key: string): T | undefined;
	update(key: string, value: unknown): Thenable<void>;
}

const GLOBAL_LAUNCH_PROFILES_KEY = '1c-agy-tools.ibases.launchProfiles.v1';

function launchProfileKey(target: { id?: string; infobaseId?: string; connect: string }): string {
	return (target.infobaseId?.trim() || target.connect.trim() || target.id?.trim() || '').toLowerCase();
}

/**
 * Читает сохранённый профиль запуска ИБ (сначала из `.agt/infobase-links.json` проекта,
 * затем из `globalState` — работает и для `CommonInfoBases` / `ibaseReadOnly`).
 */
export function getInfobaseLaunchProfile(
	entry: { id?: string; infobaseId?: string; connect: string },
	projectRoot?: string,
	fallbackStore?: MementoLike
): InfobaseLaunchProfile {
	if (projectRoot) {
		const links = readInfobaseLinksSync(projectRoot).links;
		const matched = links.find(
			(item) =>
				(entry.id && item.infobaseId === entry.id) ||
				(entry.infobaseId && item.infobaseId === entry.infobaseId) ||
				sameConnect(item.connect, entry.connect)
		);
		if (
			matched &&
			(matched.platformVersion !== undefined ||
				matched.clientKind !== undefined ||
				matched.ibUser !== undefined ||
				matched.extraArgs !== undefined)
		) {
			return {
				...(matched.platformVersion ? { platformVersion: matched.platformVersion } : {}),
				...(matched.clientKind ? { clientKind: matched.clientKind } : {}),
				...(matched.ibUser ? { ibUser: matched.ibUser } : {}),
				...(matched.extraArgs ? { extraArgs: matched.extraArgs } : {}),
			};
		}
	}
	if (fallbackStore) {
		const map = fallbackStore.get<Record<string, InfobaseLaunchProfile>>(GLOBAL_LAUNCH_PROFILES_KEY) ?? {};
		const key = launchProfileKey(entry);
		const stored = map[key] ?? map[entry.connect.trim().toLowerCase()];
		if (stored) {
			return {
				...(stored.platformVersion ? { platformVersion: stored.platformVersion } : {}),
				...(stored.clientKind ? { clientKind: stored.clientKind } : {}),
				...(stored.ibUser ? { ibUser: stored.ibUser } : {}),
				...(stored.extraArgs ? { extraArgs: stored.extraArgs } : {}),
			};
		}
	}
	return {};
}

/**
 * Сохраняет профиль запуска ИБ (в `.agt/infobase-links.json`, если есть привязка или безопасный проект,
 * и всегда в `globalState` для поддержки read-only `CommonInfoBases` и работы вне проекта).
 */
export async function saveInfobaseLaunchProfile(
	entry: { id?: string; infobaseId?: string; name: string; connect: string },
	patch: InfobaseLaunchProfile,
	projectRoot?: string,
	fallbackStore?: MementoLike
): Promise<InfobaseLaunchProfile> {
	const normalized: InfobaseLaunchProfile = {
		...(patch.platformVersion?.trim() ? { platformVersion: patch.platformVersion.trim() } : {}),
		...(patch.clientKind ? { clientKind: patch.clientKind } : {}),
		...(patch.ibUser?.trim() ? { ibUser: patch.ibUser.trim() } : {}),
		...(patch.extraArgs?.trim() ? { extraArgs: patch.extraArgs.trim() } : {}),
	};

	if (fallbackStore) {
		const existingMap = {
			...(fallbackStore.get<Record<string, InfobaseLaunchProfile>>(GLOBAL_LAUNCH_PROFILES_KEY) ?? {}),
		};
		const key = launchProfileKey(entry);
		if (Object.keys(normalized).length === 0) {
			delete existingMap[key];
		} else {
			existingMap[key] = normalized;
		}
		await fallbackStore.update(GLOBAL_LAUNCH_PROFILES_KEY, existingMap);
	}

	if (projectRoot) {
		const links = await readInfobaseLinks(projectRoot);
		const existing = links.links.find(
			(item) =>
				(entry.id && item.infobaseId === entry.id) ||
				(entry.infobaseId && item.infobaseId === entry.infobaseId) ||
				sameConnect(item.connect, entry.connect)
		);
		if (existing) {
			await upsertInfobaseLink(projectRoot, {
				id: existing.id,
				name: existing.name,
				connect: existing.connect,
				infobaseId: existing.infobaseId,
				isDefault: existing.isDefault,
				pinned: existing.pinned,
				source: existing.source,
				ibUser: normalized.ibUser ?? '',
				platformVersion: normalized.platformVersion ?? '',
				clientKind: normalized.clientKind ?? 'auto',
				extraArgs: normalized.extraArgs ?? '',
			});
		}
	}

	return normalized;
}
