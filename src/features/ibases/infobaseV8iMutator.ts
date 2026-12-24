/**
 * Безопасный CRUD по списку информационных баз 1С (`ibases.v8i`).
 *
 * Сохраняет UTF-8 BOM (`\uFEFF`), переводы строк CRLF (`\r\n`), секции-папки
 * (без `Connect=`) и все существующие/неизвестные ключи (`External`,
 * `ClientConnectionSpeed`, `App`, `WA`, `DefaultApp`, `AdditionalParameters` и т.д.).
 *
 * Пароли в `ibases.v8i` никогда не записываются.
 * Записи из общих списков `CommonInfoBases` (`1cestart.cfg`) защищены от изменения.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module infobaseV8iMutator
 */

import { spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	commonInfobaseListPaths,
	normalizeFolder,
	parseInfobaseList,
	readPlatformText,
	startupDirectory,
} from '../../shared/runtime/platformLocator';
import { decodeProcessOutput } from '../../shared/runtime/processExecutor';
import { maskSecrets } from '../repoSync/repoSyncCore';
import { assertSafeInfobaseOperation } from './infobaseLinksStore';

export interface V8iProperty {
	readonly key: string;
	readonly value: string;
}

export interface V8iSection {
	readonly name: string;
	readonly properties: V8iProperty[];
	/** Неформатные строки внутри секции, если встречались. */
	readonly extraLines: string[];
}

export interface V8iDocument {
	readonly hasBom: boolean;
	readonly eol: '\r\n' | '\n';
	readonly preamble: string[];
	readonly sections: V8iSection[];
}

export interface V8iInfobaseTarget {
	readonly id?: string;
	readonly name?: string;
	readonly connect?: string;
}

export interface AddInfobaseV8iInput {
	readonly name: string;
	readonly connect: string;
	readonly folder?: string;
	readonly id?: string;
	readonly version?: string;
	readonly app?: string;
	readonly wa?: string;
	readonly additionalParameters?: string;
	readonly extraProperties?: Readonly<Record<string, string>>;
}

export interface UpdateInfobaseV8iPatch {
	readonly name?: string;
	readonly connect?: string;
	readonly folder?: string;
	readonly version?: string;
	readonly app?: string;
	readonly wa?: string;
	readonly additionalParameters?: string;
	readonly extraProperties?: Readonly<Record<string, string | undefined>>;
}

export interface V8iMutationOptions {
	readonly startupDir?: string;
	readonly projectRoot?: string;
	readonly allowDuplicateName?: boolean;
	readonly env?: NodeJS.ProcessEnv;
}

export interface V8iMutatedEntry {
	readonly name: string;
	readonly connect: string;
	readonly folder: string;
	readonly id: string;
	readonly version?: string;
}

const FORBIDDEN_PASSWORD_KEYS = new Set(['pwd', 'password', 'ibpassword']);

function isForbiddenPasswordKey(key: string): boolean {
	return FORBIDDEN_PASSWORD_KEYS.has(key.trim().toLowerCase());
}

/**
 * Разбирает сырой буфер `ibases.v8i` с сохранением BOM, перевода строк, секций-папок и всех ключей.
 */
export function parseV8iBuffer(rawBuffer: Buffer): V8iDocument {
	const hasBom =
		rawBuffer.length >= 3 && rawBuffer[0] === 0xef && rawBuffer[1] === 0xbb && rawBuffer[2] === 0xbf;
	const text = (hasBom ? rawBuffer.subarray(3) : rawBuffer).toString('utf8');
	const eol: '\r\n' | '\n' = text.includes('\r\n') || !text.includes('\n') ? '\r\n' : '\n';

	const preamble: string[] = [];
	const sections: V8iSection[] = [];
	let current: V8iSection | undefined;

	const lines = text.length === 0 ? [] : text.split(/\r?\n/);
	// Если файл оканчивался переводом строки, последний пустой элемент после split не является отдельной строкой секции
	if (lines.length > 0 && lines[lines.length - 1] === '') {
		lines.pop();
	}

	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith('[') && trimmed.endsWith(']') && trimmed.length >= 2) {
			current = {
				name: trimmed.slice(1, -1),
				properties: [],
				extraLines: [],
			};
			sections.push(current);
			continue;
		}
		if (!current) {
			if (trimmed !== '') {
				preamble.push(line);
			}
			continue;
		}
		if (trimmed === '') {
			continue;
		}
		const eq = line.indexOf('=');
		if (eq > 0) {
			const key = line.slice(0, eq).trim();
			const value = line.slice(eq + 1).trim();
			if (!isForbiddenPasswordKey(key)) {
				current.properties.push({ key, value });
			}
		} else {
			current.extraLines.push(line);
		}
	}

	return { hasBom, eol, preamble, sections };
}

/**
 * Сериализует `V8iDocument` обратно в `Buffer` с точным сохранением BOM, EOL и порядка ключей.
 */
export function serializeV8iDocument(doc: V8iDocument): Buffer {
	const lines: string[] = [...doc.preamble];
	for (const section of doc.sections) {
		lines.push(`[${section.name}]`);
		for (const prop of section.properties) {
			if (isForbiddenPasswordKey(prop.key)) {
				continue;
			}
			lines.push(`${prop.key}=${prop.value}`);
		}
		for (const extra of section.extraLines) {
			lines.push(extra);
		}
	}
	const body = lines.length > 0 ? `${lines.join(doc.eol)}${doc.eol}` : '';
	const bodyBuf = Buffer.from(body, 'utf8');
	return doc.hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bodyBuf]) : bodyBuf;
}

function readV8iDocument(v8iPath: string): V8iDocument {
	if (!fs.existsSync(v8iPath)) {
		return { hasBom: true, eol: '\r\n', preamble: [], sections: [] };
	}
	return parseV8iBuffer(fs.readFileSync(v8iPath));
}

/**
 * Атомарная запись `ibases.v8i` через временный файл в том же каталоге.
 */
function writeV8iBufferAtomic(v8iPath: string, data: Buffer): void {
	const dir = path.dirname(v8iPath);
	fs.mkdirSync(dir, { recursive: true });
	const tmpPath = path.join(
		dir,
		`.${path.basename(v8iPath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
	);
	try {
		fs.writeFileSync(tmpPath, data);
		try {
			fs.renameSync(tmpPath, v8iPath);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code === 'EXDEV' || code === 'EPERM' || code === 'EEXIST') {
				fs.copyFileSync(tmpPath, v8iPath);
				fs.rmSync(tmpPath, { force: true });
			} else {
				throw err;
			}
		}
	} catch (err) {
		try {
			fs.rmSync(tmpPath, { force: true });
		} catch {
			// ignore
		}
		throw err;
	}
}

function getProp(section: V8iSection, key: string): string | undefined {
	const wanted = key.toLowerCase();
	return section.properties.find((p) => p.key.toLowerCase() === wanted)?.value;
}

function sanitizeV8iSingleLine(value: string): string {
	return value.replace(/[\r\n]+/g, ' ');
}

function setProp(section: V8iSection, key: string, value: string): void {
	if (isForbiddenPasswordKey(key)) {
		return;
	}
	const sanitizedValue = sanitizeV8iSingleLine(value);
	const wanted = key.toLowerCase();
	const existing = section.properties.find((p) => p.key.toLowerCase() === wanted);
	if (existing) {
		(existing as { value: string }).value = sanitizedValue;
	} else {
		section.properties.push({ key, value: sanitizedValue });
	}
}

function deleteProp(section: V8iSection, key: string): void {
	const wanted = key.toLowerCase();
	for (let i = section.properties.length - 1; i >= 0; i--) {
		if (section.properties[i].key.toLowerCase() === wanted) {
			section.properties.splice(i, 1);
		}
	}
}

function normalizePathKey(p: string): string {
	const resolved = path.resolve(p);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Проверяет, не является ли `v8iPath` или целевая база записью из общего списка `CommonInfoBases` (`1cestart.cfg`).
 */
export function assertEditableInfobaseTarget(
	v8iPath: string,
	target?: V8iInfobaseTarget,
	startupDir?: string
): void {
	const effectiveStartup = startupDir ?? path.dirname(v8iPath);
	const commonFiles = commonInfobaseListPaths(effectiveStartup);
	const targetPathKey = normalizePathKey(v8iPath);
	if (commonFiles.some((file) => normalizePathKey(file) === targetPathKey)) {
		throw new Error(
			`Файл «${v8iPath}» подключён через CommonInfoBases в 1cestart.cfg и доступен только для чтения.`
		);
	}
	if (!target) {
		return;
	}
	// Проверяем, есть ли запись в личном файле
	const personalDoc = readV8iDocument(v8iPath);
	const inPersonal = findSectionIndex(personalDoc, target) >= 0;
	if (inPersonal) {
		return;
	}
	for (const commonFile of commonFiles) {
		const text = readPlatformText(commonFile);
		if (!text) {
			continue;
		}
		const entries = parseInfobaseList(text);
		const matched = entries.find((entry) => {
			if (target.id && entry.id && entry.id.toLowerCase() === target.id.toLowerCase()) {
				return true;
			}
			if (target.name && target.connect) {
				return entry.name === target.name && entry.connect === target.connect;
			}
			if (target.name) {
				return entry.name === target.name;
			}
			if (target.connect) {
				return entry.connect === target.connect;
			}
			return false;
		});
		if (matched) {
			throw new Error(
				`Запись «${matched.name}» находится в общем списке CommonInfoBases (${path.basename(commonFile)}) и доступна только для чтения.`
			);
		}
	}
}

function findSectionIndex(doc: V8iDocument, target: V8iInfobaseTarget): number {
	if (target.id) {
		const wantedId = target.id.trim().toLowerCase();
		const byId = doc.sections.findIndex((s) => (getProp(s, 'ID') ?? '').trim().toLowerCase() === wantedId);
		if (byId >= 0) {
			return byId;
		}
	}
	if (target.name && target.connect) {
		const byBoth = doc.sections.findIndex(
			(s) => s.name === target.name && (getProp(s, 'Connect') ?? '') === target.connect
		);
		if (byBoth >= 0) {
			return byBoth;
		}
	}
	if (target.connect) {
		const byConn = doc.sections.findIndex((s) => (getProp(s, 'Connect') ?? '') === target.connect);
		if (byConn >= 0) {
			return byConn;
		}
	}
	if (target.name) {
		return doc.sections.findIndex((s) => s.name === target.name && Boolean(getProp(s, 'Connect')));
	}
	return -1;
}

function ensureFolderSections(doc: V8iDocument, folder: string): void {
	const normalized = normalizeFolder(folder);
	if (normalized === '/') {
		return;
	}
	const parts = normalized.split('/').filter(Boolean);
	let parent = '/';
	for (const part of parts) {
		const currentPath = parent === '/' ? `/${part}` : `${parent}/${part}`;
		const exists = doc.sections.some(
			(s) => !getProp(s, 'Connect') && s.name === part && normalizeFolder(getProp(s, 'Folder') ?? '/') === parent
		);
		if (!exists) {
			doc.sections.push({
				name: part,
				properties: [
					{ key: 'ID', value: crypto.randomUUID() },
					{ key: 'OrderInList', value: '-1' },
					{ key: 'Folder', value: parent },
					{ key: 'OrderInTree', value: String((doc.sections.length + 1) * 512) },
					{ key: 'External', value: '0' },
				],
				extraLines: [],
			});
		}
		parent = currentPath;
	}
}

function toMutatedEntry(section: V8iSection): V8iMutatedEntry {
	const version = getProp(section, 'Version');
	return {
		name: section.name,
		connect: getProp(section, 'Connect') ?? '',
		folder: normalizeFolder(getProp(section, 'Folder') ?? '/'),
		id: getProp(section, 'ID') ?? '',
		...(version ? { version } : {}),
	};
}

/**
 * Добавляет новую запись информационной базы в `ibases.v8i`.
 */
export function addInfobaseEntry(
	v8iPath: string,
	input: AddInfobaseV8iInput,
	options: V8iMutationOptions = {}
): V8iMutatedEntry {
	const name = sanitizeV8iSingleLine(input.name).trim();
	const connect = sanitizeV8iSingleLine(input.connect).trim();
	if (!name) {
		throw new Error('Имя информационной базы не может быть пустым.');
	}
	if (!connect) {
		throw new Error('Строка подключения Connect не может быть пустой.');
	}
	assertEditableInfobaseTarget(v8iPath, undefined, options.startupDir);
	assertSafeInfobaseOperation(connect, options.projectRoot, options.env);

	const doc = readV8iDocument(v8iPath);
	if (!options.allowDuplicateName) {
		const duplicate = doc.sections.find((s) => s.name === name && Boolean(getProp(s, 'Connect')));
		if (duplicate) {
			throw new Error(`Информационная база с именем «${name}» уже существует в списке.`);
		}
	}

	const folder = normalizeFolder(input.folder ?? '/');
	ensureFolderSections(doc, folder);

	const id = input.id?.trim() || crypto.randomUUID();
	const properties: V8iProperty[] = [
		{ key: 'Connect', value: connect },
		{ key: 'ID', value: id },
		{ key: 'OrderInList', value: '-1' },
		{ key: 'Folder', value: folder },
		{ key: 'OrderInTree', value: String((doc.sections.length + 1) * 512) },
		{ key: 'External', value: '0' },
	];

	const section: V8iSection = { name, properties, extraLines: [] };
	if (input.version?.trim()) {
		setProp(section, 'Version', input.version.trim());
	}
	if (input.app?.trim()) {
		setProp(section, 'App', input.app.trim());
	}
	if (input.wa?.trim()) {
		setProp(section, 'WA', input.wa.trim());
	}
	if (input.additionalParameters) {
		const sanitizedAdditional = sanitizeV8iSingleLine(input.additionalParameters).trim();
		if (sanitizedAdditional) {
			setProp(section, 'AdditionalParameters', sanitizedAdditional);
		}
	}
	if (input.extraProperties) {
		for (const [k, v] of Object.entries(input.extraProperties)) {
			if (k.trim() && v !== undefined && !isForbiddenPasswordKey(k)) {
				setProp(section, k.trim(), v);
			}
		}
	}

	doc.sections.push(section);
	writeV8iBufferAtomic(v8iPath, serializeV8iDocument(doc));
	return toMutatedEntry(section);
}

/**
 * Обновляет существующую запись ИБ в `ibases.v8i`, сохраняя все нетронутые и неизвестные ключи.
 */
export function updateInfobaseEntry(
	v8iPath: string,
	target: V8iInfobaseTarget,
	patch: UpdateInfobaseV8iPatch,
	options: V8iMutationOptions = {}
): V8iMutatedEntry {
	assertEditableInfobaseTarget(v8iPath, target, options.startupDir);
	if (patch.connect !== undefined) {
		assertSafeInfobaseOperation(patch.connect, options.projectRoot, options.env);
	}

	const doc = readV8iDocument(v8iPath);
	const index = findSectionIndex(doc, target);
	if (index < 0) {
		throw new Error(`Информационная база «${target.name ?? target.id ?? target.connect ?? ''}» не найдена в ${v8iPath}.`);
	}
	const section = doc.sections[index];

	if (patch.name !== undefined) {
		const nextName = sanitizeV8iSingleLine(patch.name).trim();
		if (!nextName) {
			throw new Error('Имя информационной базы не может быть пустым.');
		}
		(section as { name: string }).name = nextName;
	}
	if (patch.connect !== undefined) {
		const nextConnect = sanitizeV8iSingleLine(patch.connect).trim();
		if (!nextConnect) {
			throw new Error('Строка подключения Connect не может быть пустой.');
		}
		setProp(section, 'Connect', nextConnect);
	}
	if (patch.folder !== undefined) {
		const nextFolder = normalizeFolder(patch.folder);
		ensureFolderSections(doc, nextFolder);
		setProp(section, 'Folder', nextFolder);
	}
	if (patch.version !== undefined) {
		if (patch.version.trim()) {
			setProp(section, 'Version', patch.version.trim());
		} else {
			deleteProp(section, 'Version');
		}
	}
	if (patch.app !== undefined) {
		if (patch.app.trim()) {
			setProp(section, 'App', patch.app.trim());
		} else {
			deleteProp(section, 'App');
		}
	}
	if (patch.wa !== undefined) {
		if (patch.wa.trim()) {
			setProp(section, 'WA', patch.wa.trim());
		} else {
			deleteProp(section, 'WA');
		}
	}
	if (patch.additionalParameters !== undefined) {
		const sanitizedAdditional = sanitizeV8iSingleLine(patch.additionalParameters).trim();
		if (sanitizedAdditional) {
			setProp(section, 'AdditionalParameters', sanitizedAdditional);
		} else {
			deleteProp(section, 'AdditionalParameters');
		}
	}
	if (patch.extraProperties) {
		for (const [k, v] of Object.entries(patch.extraProperties)) {
			if (!k.trim() || isForbiddenPasswordKey(k)) {
				continue;
			}
			if (v === undefined) {
				deleteProp(section, k.trim());
			} else {
				setProp(section, k.trim(), v);
			}
		}
	}

	writeV8iBufferAtomic(v8iPath, serializeV8iDocument(doc));
	return toMutatedEntry(section);
}

/**
 * Переносит информационную базу в другую папку дерева `ibases.v8i`.
 */
export function moveInfobaseFolder(
	v8iPath: string,
	target: V8iInfobaseTarget,
	newFolder: string,
	options: V8iMutationOptions = {}
): V8iMutatedEntry {
	return updateInfobaseEntry(v8iPath, target, { folder: newFolder }, options);
}

/**
 * Удаляет запись информационной базы из `ibases.v8i`.
 */
export function deleteInfobaseEntry(
	v8iPath: string,
	target: V8iInfobaseTarget,
	options: Pick<V8iMutationOptions, 'startupDir'> = {}
): boolean {
	assertEditableInfobaseTarget(v8iPath, target, options.startupDir);
	const doc = readV8iDocument(v8iPath);
	const index = findSectionIndex(doc, target);
	if (index < 0) {
		return false;
	}
	doc.sections.splice(index, 1);
	writeV8iBufferAtomic(v8iPath, serializeV8iDocument(doc));
	return true;
}

/**
 * Возвращает путь к личному `ibases.v8i` по умолчанию.
 */
export function defaultPersonalV8iPath(dir = startupDirectory()): string {
	return path.join(dir, 'ibases.v8i');
}

export interface CreateInfobaseCliOptions {
	readonly connectionString: string;
	readonly ibName?: string;
	readonly templatePath?: string;
	readonly addInList?: boolean;
	readonly locale?: string;
	readonly outLogPath?: string;
	readonly projectRoot?: string;
	readonly env?: NodeJS.ProcessEnv;
}

/**
 * Формирует аргументы `1cv8 CREATEINFOBASE` для создания пустой файловой/серверной ИБ.
 * Проверяет защиту `DEMOAI27-STR`.
 */
export function buildCreateInfobaseArgs(options: CreateInfobaseCliOptions): string[] {
	assertSafeInfobaseOperation(options.connectionString, options.projectRoot, options.env);
	const conn = options.connectionString.trim();
	const args: string[] = ['CREATEINFOBASE', conn];
	if (options.addInList) {
		args.push('/AddInList');
		if (options.ibName?.trim()) {
			args.push(options.ibName.trim());
		}
	}
	if (options.templatePath?.trim()) {
		args.push('/UseTemplate', options.templatePath.trim());
	}
	if (options.locale?.trim()) {
		args.push('/L', options.locale.trim());
	}
	args.push('/DisableStartupDialogs');
	if (options.outLogPath?.trim()) {
		args.push('/Out', options.outLogPath.trim());
	}
	return args;
}

export interface ExecuteCreateInfobaseOptions extends CreateInfobaseCliOptions {
	readonly binary1cv8: string;
	readonly timeoutMs?: number;
	readonly secretsToMask?: readonly string[];
	readonly onAbort?: (kill: () => void) => void;
}

export interface ExecuteCreateInfobaseResult {
	readonly ok: boolean;
	readonly exitCode: number;
	readonly output: string;
	readonly error?: string;
}

/**
 * Выполняет `1cv8 CREATEINFOBASE` с таймаутом, декодированием CP866/UTF-8 и маскированием секретов.
 */
export async function executeCreateInfobase(
	options: ExecuteCreateInfobaseOptions
): Promise<ExecuteCreateInfobaseResult> {
	const args = buildCreateInfobaseArgs(options);
	const timeoutMs = options.timeoutMs ?? 120_000;
	const secrets = options.secretsToMask ?? [];

	return new Promise<ExecuteCreateInfobaseResult>((resolve) => {
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		let settled = false;
		let timedOut = false;

		const child = spawn(options.binary1cv8, args, {
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});

		const finish = (exitCode: number, errMsg?: string): void => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimeout(timer);
			let logText = '';
			if (options.outLogPath && fs.existsSync(options.outLogPath)) {
				try {
					logText = decodeProcessOutput(fs.readFileSync(options.outLogPath));
				} catch {
					// ignore
				}
			}
			const combined = [
				decodeProcessOutput(Buffer.concat(stdoutChunks)),
				decodeProcessOutput(Buffer.concat(stderrChunks)),
				logText,
			]
				.filter(Boolean)
				.join('\n')
				.trim();
			const masked = maskSecrets(combined, secrets);
			const ok = exitCode === 0 && !timedOut && !errMsg;
			resolve({
				ok,
				exitCode,
				output: masked,
				...(ok
					? {}
					: {
							error:
								errMsg ||
								(timedOut ? `Превышен таймаут CREATEINFOBASE (${Math.round(timeoutMs / 1000)} с).` : undefined) ||
								masked ||
								`1cv8 CREATEINFOBASE завершился с кодом ${exitCode}.`,
						}),
			});
		};

		const timer = setTimeout(() => {
			timedOut = true;
			try {
				child.kill();
			} catch {
				// ignore
			}
		}, timeoutMs);

		options.onAbort?.(() => {
			try {
				child.kill();
			} catch {
				// ignore
			}
		});

		child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
		child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
		child.on('error', (err) => finish(-1, maskSecrets(err.message, secrets)));
		child.on('close', (code) => finish(code ?? -1));
	});
}
