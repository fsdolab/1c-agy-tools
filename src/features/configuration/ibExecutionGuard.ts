/**
 * Производственные межпроцессные блокировки ИБ/EDT и контроль поколения конфигурации (GetConfigGenerationID).
 * Состояние хранится в `<projectRoot>/.agt/` в формате, совместимом с MCP-сервером `runtime_1c`.
 * Чистый модуль без зависимости от VS Code API.
 *
 * @module ibExecutionGuard
 */

import * as crypto from 'node:crypto';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseIbConnectionArgs } from '../repoSync/repoSyncCore';
import { projectStatePath } from '../../shared/projectStateDir';

export interface LockMetadata {
	operation: string;
	targetLabel: string;
}

export interface LockFilePayload extends LockMetadata {
	pid: number;
	host: string;
	startedAt: string;
}

export interface ExclusiveLockHandle {
	readonly lockFilePath: string;
	readonly payload: LockFilePayload;
	release(): Promise<void>;
}

export interface GetGenerationIdDesignerOptions {
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	extensionName?: string;
	outLogPath: string;
}

export interface IbGenerationTargetState {
	generationId: string;
	updatedAt: string;
	source: 'ide' | 'mcp';
	filesCount?: number;
}

export interface IbGenerationStateFile {
	version: 1;
	ibKey: string;
	targets: Record<string, IbGenerationTargetState>;
}

const GENERATION_ID_RE = /\b([0-9a-fA-F]{40})\b/;

/**
 * Вычисляет канонический ключ-хэш ИБ (16 hex-символов SHA-256) по строке подключения.
 * Алгоритм синхронизирован с MCP-сервером `runtime_1c` для общих блокировок и состояния.
 */
export function canonicalIbLockKey(connectionString: string): string {
	const args = parseIbConnectionArgs(connectionString);
	let canonical: string;
	if (args.length >= 2) {
		const flag = args[0].toUpperCase();
		const normalizedTarget = args[1]
			.trim()
			.replace(/[\\/]+$/, '')
			.replace(/\\/g, '/')
			.toLowerCase();
		canonical = `${flag}:${normalizedTarget}`;
	} else {
		canonical = connectionString.trim().toLowerCase();
	}
	return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Возвращает путь к lock-файлу ИБ внутри `<projectRoot>/.agt/locks/`.
 */
export function resolveIbLockPath(projectRoot: string, connectionString: string): string {
	const key = canonicalIbLockKey(connectionString);
	return projectStatePath(projectRoot, 'locks', `ib-${key}.lock.json`);
}

/**
 * Проверяет, жив ли локальный процесс с указанным PID.
 */
function isLocalProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		// EPERM означает, что процесс существует, но принадлежит другому пользователю
		return code === 'EPERM';
	}
}

async function readLockPayload(lockFilePath: string): Promise<Partial<LockFilePayload> | undefined> {
	try {
		const raw = await fs.readFile(lockFilePath, 'utf8');
		const parsed = JSON.parse(raw) as unknown;
		if (parsed && typeof parsed === 'object') {
			return parsed as Partial<LockFilePayload>;
		}
	} catch {
		// Игнорируем ошибку чтения/разбора
	}
	return undefined;
}

/**
 * Захватывает эксклюзивную файловую блокировку через атомарный флаг `wx` (`O_CREAT | O_EXCL`).
 * Автоматически восстанавливает устаревшие (stale) блокировки умерших локальных процессов.
 */
export async function acquireExclusiveLock(
	lockFilePath: string,
	meta: LockMetadata
): Promise<ExclusiveLockHandle> {
	await fs.mkdir(path.dirname(lockFilePath), { recursive: true });
	const currentHost = os.hostname();
	const payload: LockFilePayload = {
		pid: process.pid,
		host: currentHost,
		startedAt: new Date().toISOString(),
		operation: meta.operation,
		targetLabel: meta.targetLabel,
	};
	const serialized = `${JSON.stringify(payload, null, 2)}\n`;

	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const handle = await fs.open(lockFilePath, 'wx');
			try {
				await handle.writeFile(serialized, 'utf8');
			} finally {
				await handle.close();
			}
			return {
				lockFilePath,
				payload,
				async release(): Promise<void> {
					const existing = await readLockPayload(lockFilePath);
					if (
						existing &&
						existing.pid === payload.pid &&
						existing.startedAt === payload.startedAt &&
						existing.host === payload.host
					) {
						await fs.rm(lockFilePath, { force: true }).catch(() => undefined);
					}
				},
			};
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== 'EEXIST') {
				throw err;
			}

			const existing = await readLockPayload(lockFilePath);
			if (
				attempt === 0 &&
				existing &&
				existing.host === currentHost &&
				typeof existing.pid === 'number' &&
				!isLocalProcessAlive(existing.pid)
			) {
				await fs.rm(lockFilePath, { force: true }).catch(() => undefined);
				continue;
			}

			if (existing && (existing.operation || existing.pid)) {
				throw new Error(
					`ИБ занята операцией «${existing.operation ?? 'неизвестно'}» ` +
						`(PID ${existing.pid ?? '?'}, хост ${existing.host ?? '?'}, ` +
						`цель ${existing.targetLabel ?? '?'}, старт ${existing.startedAt ?? '?'}). ` +
						`Файл блокировки: ${lockFilePath}`
				);
			}
			throw new Error(`ИБ заблокирована другим процессом. Файл блокировки: ${lockFilePath}`);
		}
	}

	throw new Error(`Не удалось захватить блокировку ${lockFilePath}`);
}

/**
 * Извлекает 40-символьный hex идентификатор поколения конфигурации из лога `/GetConfigGenerationID`.
 */
export function parseConfigGenerationId(logText: string): string | undefined {
	if (!logText) {
		return undefined;
	}
	const match = GENERATION_ID_RE.exec(logText);
	return match?.[1]?.toLowerCase();
}

/**
 * Формирует аргументы `1cv8 DESIGNER` для чтения идентификатора поколения конфигурации (`/GetConfigGenerationID`).
 */
export function buildGetGenerationIdDesignerArgs(options: GetGenerationIdDesignerOptions): string[] {
	const args: string[] = [
		'DESIGNER',
		...parseIbConnectionArgs(options.connectionString),
	];

	if (options.ibUser?.trim()) {
		args.push('/N', options.ibUser.trim());
	}
	if (options.ibPassword !== undefined && options.ibPassword !== '') {
		args.push('/P', options.ibPassword);
	}

	args.push(
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		'/GetConfigGenerationID'
	);

	const extName = options.extensionName?.trim();
	if (extName) {
		args.push('-Extension', extName);
	}

	args.push('/Out', options.outLogPath);
	return args;
}

/**
 * Возвращает ключ цели внутри файла состояния поколения (`cfg` или `ext:<ИмяРасширения>`).
 */
export function generationTargetKey(extensionName?: string): string {
	const trimmed = extensionName?.trim();
	return trimmed ? `ext:${trimmed}` : 'cfg';
}

function ibStateFilePath(projectRoot: string, ibKey: string): string {
	return projectStatePath(projectRoot, 'ib-state', `${ibKey}.json`);
}

/**
 * Читает сохранённое состояние идентификаторов поколения для указанной ИБ.
 */
export async function readIbGenerationState(
	projectRoot: string,
	ibKey: string
): Promise<IbGenerationStateFile> {
	const filePath = ibStateFilePath(projectRoot, ibKey);
	if (!fssync.existsSync(filePath)) {
		return { version: 1, ibKey, targets: {} };
	}
	try {
		const raw = await fs.readFile(filePath, 'utf8');
		const parsed = JSON.parse(raw) as Partial<IbGenerationStateFile>;
		if (parsed && typeof parsed === 'object' && parsed.targets && typeof parsed.targets === 'object') {
			return {
				version: 1,
				ibKey: typeof parsed.ibKey === 'string' && parsed.ibKey ? parsed.ibKey : ibKey,
				targets: parsed.targets,
			};
		}
	} catch {
		// При повреждении файла возвращаем пустое состояние
	}
	return { version: 1, ibKey, targets: {} };
}

/**
 * Атомарно сохраняет идентификатор поколения для цели (`cfg` или `ext:<name>`) внутри `.agt/ib-state/<ibKey>.json`.
 */
export async function writeIbGenerationState(
	projectRoot: string,
	ibKey: string,
	targetKey: string,
	entry: IbGenerationTargetState
): Promise<void> {
	const filePath = ibStateFilePath(projectRoot, ibKey);
	const dir = path.dirname(filePath);
	await fs.mkdir(dir, { recursive: true });

	const current = await readIbGenerationState(projectRoot, ibKey);
	const next: IbGenerationStateFile = {
		version: 1,
		ibKey,
		targets: {
			...current.targets,
			[targetKey]: entry,
		},
	};

	const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
	try {
		await fs.writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
		await fs.rename(tmpPath, filePath);
	} catch (err) {
		await fs.rm(tmpPath, { force: true }).catch(() => undefined);
		throw err;
	}
}
