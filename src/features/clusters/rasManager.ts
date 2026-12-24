/**
 * Управление локальным сервером администрирования 1С (`ras` / `ras.exe`),
 * быстрая TCP-диагностика портов (`ragent:1540`, `ras:1545`) и извлечение серверов из `ibases.v8i`.
 *
 * Чистый Node-модуль без импорта `vscode`.
 * Безопасность:
 * - перед запуском `ras` проверяется доступность порта (если порт уже занят внешним
 *   процессом или другим окном VS Code, расширение подключается read-only и никогда не убивает чужой процесс);
 * - PID собственных процессов фиксируется в `<os.tmpdir()>/1c-agy-tools/ras-<port>.pid`;
 * - `dispose()` / `disposeClustersResources()` останавливает только процессы, запущенные данным расширением.
 *
 * @module rasManager
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseServerConnectAddress, type InfobaseEntry } from '../../shared/runtime/platformLocator';
import {
	PLATFORM_PATH_SETTING_TITLE,
	platformBinaryFileName,
	resolvePlatformBinaryInRoots,
} from '../../shared/runtime/platformLocator';
import { decodeProcessOutput } from '../../shared/runtime/processExecutor';
import type { ClusterConnection, RasConnectionMode } from './engine/clusterDomainModel';

export const DEFAULT_RAGENT_PORT = 1540;
export const DEFAULT_RAS_PORT = 1545;
export const DEFAULT_TCP_PROBE_TIMEOUT_MS = 600;

export type RasOwnershipStatus = 'owned' | 'external' | 'stopped';

export interface ResolvedConnectionEndpoints {
	readonly rasMode: RasConnectionMode;
	readonly rasHost: string;
	readonly rasPort: number;
	readonly ragentHost: string;
	readonly ragentPort: number;
	readonly isLocalRas: boolean;
}

export interface OwnedRasInfo {
	readonly port: number;
	readonly pid: number;
	readonly ragentHost: string;
	readonly ragentPort: number;
	readonly platformVersion?: string;
}

export interface ConnectionRasEvaluation {
	readonly status: RasOwnershipStatus;
	readonly conflict?: string;
	readonly ownedTarget?: string;
}

/** True, если хост указывает на локальную машину (`localhost`, `127.0.0.1`, `::1`). */
export function isLocalHost(host: string): boolean {
	const norm = host.trim().toLowerCase();
	return norm === 'localhost' || norm === '127.0.0.1' || norm === '::1' || norm === '[::1]';
}

/** Приводит хост к каноническому виду для сравнения (локальные адреса → `127.0.0.1`). */
export function normalizeHostForCompare(host: string): string {
	const norm = host.trim().toLowerCase();
	return isLocalHost(norm) ? '127.0.0.1' : norm;
}

/** Подбирает типовой порт RAS по порту ragent (`1540→1545`, `1640→1645`, `2040→2045`). */
export function suggestRasPort(ragentPort: number): number {
	if (Number.isInteger(ragentPort) && ragentPort >= 1000 && ragentPort <= 65530 && ragentPort % 100 === 40) {
		return ragentPort + 5;
	}
	return DEFAULT_RAS_PORT;
}

/** Выводит типовой порт ragent по порту RAS (`1545→1540`, `1645→1640`, `2045→2040`). */
export function inferRagentPort(rasPort: number): number {
	if (Number.isInteger(rasPort) && rasPort >= 1005 && rasPort <= 65535 && rasPort % 100 === 45) {
		return rasPort - 5;
	}
	return DEFAULT_RAGENT_PORT;
}

/** True, если порт похож на порт агента сервера `ragent` (`1540`, `1640`, `2040`, …). */
export function isLikelyRagentPort(port: number): boolean {
	return Number.isInteger(port) && port >= 1000 && port <= 65535 && port % 100 === 40;
}

/** Вычисляет фактические адреса RAS и ragent с учётом режима `direct` / `localProxy`. */
export function resolveConnectionEndpoints(
	conn: Pick<ClusterConnection, 'host' | 'port' | 'rasMode' | 'ragentHost' | 'ragentPort'>
): ResolvedConnectionEndpoints {
	const rasMode: RasConnectionMode = conn.rasMode === 'localProxy' ? 'localProxy' : 'direct';
	const rasPort = conn.port;
	const rasHost = rasMode === 'localProxy' ? '127.0.0.1' : conn.host.trim();
	const ragentHost = conn.ragentHost?.trim() || conn.host.trim() || '127.0.0.1';
	const ragentPort =
		typeof conn.ragentPort === 'number' &&
		Number.isInteger(conn.ragentPort) &&
		conn.ragentPort >= 1 &&
		conn.ragentPort <= 65535
			? conn.ragentPort
			: inferRagentPort(rasPort);
	const isLocalRas = rasMode === 'localProxy' || isLocalHost(rasHost);
	return { rasMode, rasHost, rasPort, ragentHost, ragentPort, isLocalRas };
}

/** True, если два описания указывают на один и тот же `ragentHost:ragentPort`. */
export function isSameRagentTarget(
	a: { readonly ragentHost: string; readonly ragentPort: number },
	b: { readonly ragentHost: string; readonly ragentPort: number }
): boolean {
	return (
		normalizeHostForCompare(a.ragentHost) === normalizeHostForCompare(b.ragentHost) &&
		a.ragentPort === b.ragentPort
	);
}

/**
 * Подбирает первый свободный локальный порт для `ras.exe`, начиная с `preferredPort`,
 * пропуская `reservedPorts` и занятые TCP-порты на `127.0.0.1`.
 */
export async function findFreeLocalRasPort(
	preferredPort: number,
	reservedPorts: ReadonlySet<number> = new Set(),
	probePort: (host: string, port: number, timeoutMs?: number) => Promise<boolean> = probeTcpPort,
	maxScan = 64
): Promise<number> {
	let start = Number.isInteger(preferredPort) && preferredPort >= 1 && preferredPort <= 65535
		? preferredPort
		: DEFAULT_RAS_PORT;
	const checked = new Set<number>();
	for (let offset = 0; offset <= maxScan; offset++) {
		let candidate = start + offset;
		if (candidate > 65535) {
			start = 1546 - offset;
			candidate = 1546;
		}
		if (candidate < 1 || candidate > 65535 || checked.has(candidate)) {
			continue;
		}
		checked.add(candidate);
		if (reservedPorts.has(candidate)) {
			continue;
		}
		const busy = await probePort('127.0.0.1', candidate, 250);
		if (!busy) {
			return candidate;
		}
	}
	return start;
}

/**
 * Оценивает реальный статус RAS для подключения с учётом конфликтов портов
 * (например, когда на локальном `2045` уже висит RAS другого сервера/платформы).
 */
export function evaluateConnectionRasStatus(
	conn: Pick<ClusterConnection, 'host' | 'port' | 'rasMode' | 'ragentHost' | 'ragentPort'>,
	rawStatus: RasOwnershipStatus,
	rasManager?: Pick<RasManager, 'getOwnedInfo' | 'getForeignPidInfo'>
): ConnectionRasEvaluation {
	const ep = resolveConnectionEndpoints(conn);
	if (ep.isLocalRas) {
		const owned = rasManager?.getOwnedInfo(ep.rasPort);
		if (owned) {
			if (isSameRagentTarget(owned, ep)) {
				return { status: 'owned', ownedTarget: `${owned.ragentHost}:${owned.ragentPort}` };
			}
			return {
				status: 'stopped',
				conflict: `Локальный порт ${ep.rasPort} занят RAS для ${owned.ragentHost}:${owned.ragentPort} (PID ${owned.pid}). Подберите другой свободный локальный порт.`,
			};
		}
		if (rawStatus === 'external' && ep.rasMode === 'localProxy' && !isLocalHost(ep.ragentHost)) {
			const foreign = rasManager?.getForeignPidInfo(ep.rasPort);
			if (foreign) {
				if (isSameRagentTarget(foreign, ep)) {
					return { status: 'external', ownedTarget: `${foreign.ragentHost}:${foreign.ragentPort}` };
				}
				return {
					status: 'stopped',
					conflict: `Локальный порт ${ep.rasPort} занят RAS другого окна для ${foreign.ragentHost}:${foreign.ragentPort} (PID ${foreign.pid}). Подберите свободный локальный порт.`,
				};
			}
			return {
				status: 'stopped',
				conflict: `Локальный порт ${ep.rasPort} занят внешним процессом (вероятно, локальной службой RAS 1С). Подберите другой свободный локальный порт для прокси к ${ep.ragentHost}:${ep.ragentPort}.`,
			};
		}
	}
	return { status: rawStatus };
}

export interface InfobaseServerCandidate {
	readonly host: string;
	readonly ragentPort: number;
	readonly rasPort: number;
	readonly infobaseNames: readonly string[];
}

export interface RasPidRecord {
	readonly pid: number;
	readonly port: number;
	readonly ragentHost: string;
	readonly ragentPort: number;
	readonly platformVersion?: string;
	readonly ownerPid: number;
	readonly startedAt: string;
}

export interface ManagedRasChild {
	readonly pid?: number;
	readonly exitCode: number | null;
	readonly killed: boolean;
	readonly stderr?: NodeJS.ReadableStream | null;
	kill(signal?: NodeJS.Signals | number): boolean;
	on(event: 'exit', listener: (code: number | null) => void): unknown;
	on(event: 'error', listener: (err: Error) => void): unknown;
}

export interface RasManagerDeps {
	readonly pidBaseDir?: string;
	readonly probePort?: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
	readonly spawnProcess?: (command: string, args: readonly string[]) => ManagedRasChild;
	readonly isPidAlive?: (pid: number) => boolean;
	readonly resolveRas?: (roots: readonly string[], requestedVersion?: string) => string | undefined;
	readonly isTrusted?: () => boolean;
	readonly startupPollAttempts?: number;
	readonly startupPollIntervalMs?: number;
}

export interface StartLocalRasOptions {
	readonly ragentHost: string;
	readonly ragentPort?: number;
	readonly rasPort?: number;
	readonly platformRoots: readonly string[];
	readonly requestedVersion?: string;
}

export interface StartLocalRasResult {
	readonly ok: boolean;
	readonly status: RasOwnershipStatus;
	readonly port: number;
	readonly pid?: number;
	readonly reused?: boolean;
	readonly message: string;
}

export interface StopLocalRasResult {
	readonly stoppedPorts: readonly number[];
	readonly skippedExternalPorts: readonly number[];
}

export interface DiagnosticStepResult {
	readonly step: number;
	readonly name: string;
	readonly ok: boolean;
	readonly detail: string;
}

/**
 * Быстрый TCP-зонд порта (`ragent:1540`, `ras:1545`).
 */
export function probeTcpPort(
	host: string,
	port: number,
	timeoutMs: number = DEFAULT_TCP_PROBE_TIMEOUT_MS
): Promise<boolean> {
	if (!host.trim() || !Number.isInteger(port) || port < 1 || port > 65535) {
		return Promise.resolve(false);
	}
	return new Promise<boolean>((resolve) => {
		let settled = false;
		const socket = net.createConnection({ host: host.trim(), port });
		const done = (ok: boolean): void => {
			if (settled) {
				return;
			}
			settled = true;
			socket.destroy();
			resolve(ok);
		};
		socket.setTimeout(timeoutMs);
		socket.once('connect', () => done(true));
		socket.once('timeout', () => done(false));
		socket.once('error', () => done(false));
	});
}

/**
 * Извлекает уникальные серверы 1С (`Srvr="host[:port]"`) из записей `ibases.v8i`.
 */
export function extractServersFromInfobases(entries: readonly InfobaseEntry[]): InfobaseServerCandidate[] {
	const grouped = new Map<string, { host: string; ragentPort: number; names: Set<string> }>();
	for (const entry of entries) {
		const parsed = parseServerConnectAddress(entry.connect);
		if (!parsed) {
			continue;
		}
		const ragentPort = parsed.port ?? DEFAULT_RAGENT_PORT;
		const key = `${parsed.host.toLowerCase()}:${ragentPort}`;
		let bucket = grouped.get(key);
		if (!bucket) {
			bucket = { host: parsed.host, ragentPort, names: new Set() };
			grouped.set(key, bucket);
		}
		if (entry.name.trim()) {
			bucket.names.add(entry.name.trim());
		}
	}
	return [...grouped.values()]
		.map((item) => ({
			host: item.host,
			ragentPort: item.ragentPort,
			rasPort: suggestRasPort(item.ragentPort),
			infobaseNames: [...item.names].sort((a, b) => a.localeCompare(b, 'ru')),
		}))
		.sort((a, b) => a.host.localeCompare(b.host, 'ru') || a.ragentPort - b.ragentPort);
}

/**
 * Формирует аргументы запуска локального `ras` / `ras.exe`.
 */
export function buildRasClusterArgs(options: {
	readonly rasPort?: number;
	readonly ragentHost: string;
	readonly ragentPort?: number;
}): string[] {
	const rasPort = options.rasPort ?? DEFAULT_RAS_PORT;
	const host = options.ragentHost.trim() || '127.0.0.1';
	const ragentPort = options.ragentPort ?? DEFAULT_RAGENT_PORT;
	return ['cluster', `--port=${rasPort}`, `${host}:${ragentPort}`];
}

/**
 * Путь к PID-файлу управляемого локального RAS.
 */
export function pidFilePathForPort(port: number, tmpBaseDir: string = os.tmpdir()): string {
	return path.join(tmpBaseDir, '1c-agy-tools', `ras-${port}.pid`);
}

function defaultIsPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) {
		return false;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		return code === 'EPERM';
	}
}

function defaultSpawnRas(command: string, args: readonly string[]): ChildProcess {
	return spawn(command, args, {
		stdio: ['ignore', 'ignore', 'pipe'],
		windowsHide: true,
		detached: false,
	});
}

function readPidRecord(pidFile: string): RasPidRecord | undefined {
	try {
		if (!fs.existsSync(pidFile)) {
			return undefined;
		}
		const parsed = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as Partial<RasPidRecord>;
		if (
			typeof parsed.pid === 'number' &&
			typeof parsed.port === 'number' &&
			typeof parsed.ownerPid === 'number'
		) {
			return {
				pid: parsed.pid,
				port: parsed.port,
				ragentHost: typeof parsed.ragentHost === 'string' ? parsed.ragentHost : '127.0.0.1',
				ragentPort: typeof parsed.ragentPort === 'number' ? parsed.ragentPort : DEFAULT_RAGENT_PORT,
				...(typeof parsed.platformVersion === 'string' && parsed.platformVersion.trim()
					? { platformVersion: parsed.platformVersion.trim() }
					: {}),
				ownerPid: parsed.ownerPid,
				startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
			};
		}
	} catch {
		// ignore corrupt pid file
	}
	return undefined;
}

function writePidRecord(pidFile: string, record: RasPidRecord): void {
	fs.mkdirSync(path.dirname(pidFile), { recursive: true });
	fs.writeFileSync(pidFile, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

function removePidFileIfOwned(pidFile: string, expectedPid?: number): void {
	try {
		if (!fs.existsSync(pidFile)) {
			return;
		}
		if (expectedPid !== undefined) {
			const record = readPidRecord(pidFile);
			if (record && record.pid !== expectedPid && record.ownerPid !== process.pid) {
				return;
			}
		}
		fs.rmSync(pidFile, { force: true });
	} catch {
		// ignore
	}
}

interface OwnedRasProcess {
	readonly port: number;
	readonly pid: number;
	readonly child: ManagedRasChild;
	readonly pidFile: string;
	readonly ragentHost: string;
	readonly ragentPort: number;
	readonly platformVersion?: string;
	exited: boolean;
}

const activeManagers = new Set<RasManager>();

/**
 * Освобождает все ресурсы консоли кластеров и останавливает только собственные процессы `ras`.
 * Вызывается из `registerClustersFeature` и `activate.ts:deactivate()`.
 */
export function disposeClustersResources(): void {
	for (const manager of [...activeManagers]) {
		try {
			manager.dispose();
		} catch {
			// ignore
		}
	}
	activeManagers.clear();
}

/**
 * Менеджер управляемого локального процесса `ras` / `ras.exe`.
 */
export class RasManager {
	private readonly pidBaseDir: string;
	private readonly probePort: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
	private readonly spawnProcess: (command: string, args: readonly string[]) => ManagedRasChild;
	private readonly isPidAlive: (pid: number) => boolean;
	private readonly resolveRas: (roots: readonly string[], requestedVersion?: string) => string | undefined;
	private readonly isTrusted: () => boolean;
	private readonly startupPollAttempts: number;
	private readonly startupPollIntervalMs: number;

	private readonly ownedByPort = new Map<number, OwnedRasProcess>();
	private readonly statusCache = new Map<string, RasOwnershipStatus>();

	constructor(deps: RasManagerDeps = {}) {
		this.pidBaseDir = deps.pidBaseDir ?? os.tmpdir();
		this.probePort = deps.probePort ?? probeTcpPort;
		this.spawnProcess = deps.spawnProcess ?? defaultSpawnRas;
		this.isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;
		this.resolveRas =
			deps.resolveRas ??
			((roots, requestedVersion) => resolvePlatformBinaryInRoots(roots, 'ras', { requestedVersion }));
		this.isTrusted = deps.isTrusted ?? (() => true);
		this.startupPollAttempts = deps.startupPollAttempts ?? 12;
		this.startupPollIntervalMs = deps.startupPollIntervalMs ?? 200;
		activeManagers.add(this);
	}

	/** Возвращает последний известный статус `ras` для `host:port`. */
	getCachedStatus(host: string, port: number): RasOwnershipStatus | undefined {
		if (this.isOwnedPort(port) && isLocalHost(host)) {
			return 'owned';
		}
		return this.statusCache.get(`${host.trim().toLowerCase()}:${port}`);
	}

	/** True, если указанный порт контролируется запущенным этим расширением процессом `ras`. */
	isOwnedPort(port: number): boolean {
		const owned = this.ownedByPort.get(port);
		return Boolean(owned && !owned.exited && this.isPidAlive(owned.pid));
	}

	/** Сведения об управляемом процессе `ras` на указанном порту, если он жив. */
	getOwnedInfo(port: number): OwnedRasInfo | undefined {
		const owned = this.ownedByPort.get(port);
		if (!owned || owned.exited || !this.isPidAlive(owned.pid)) {
			return undefined;
		}
		return {
			port: owned.port,
			pid: owned.pid,
			ragentHost: owned.ragentHost,
			ragentPort: owned.ragentPort,
			...(owned.platformVersion ? { platformVersion: owned.platformVersion } : {}),
		};
	}

	/** Список всех живых управляемых процессов `ras`. */
	listOwned(): OwnedRasInfo[] {
		const result: OwnedRasInfo[] = [];
		for (const port of this.ownedByPort.keys()) {
			const info = this.getOwnedInfo(port);
			if (info) {
				result.push(info);
			}
		}
		return result.sort((a, b) => a.port - b.port);
	}

	/** Живой PID-файл процесса `ras`, запущенного другим окном VS Code на этом порту. */
	getForeignPidInfo(port: number): RasPidRecord | undefined {
		const record = readPidRecord(pidFilePathForPort(port, this.pidBaseDir));
		if (record && record.ownerPid !== process.pid && this.isPidAlive(record.pid)) {
			return record;
		}
		return undefined;
	}

	/** Подбирает свободный локальный порт для `ras`, исключая `reservedPorts` и собственные занятые порты. */
	findFreeLocalPort(preferredPort: number, reservedPorts: ReadonlySet<number> = new Set()): Promise<number> {
		const combined = new Set<number>(reservedPorts);
		for (const owned of this.listOwned()) {
			combined.add(owned.port);
		}
		return findFreeLocalRasPort(preferredPort, combined, this.probePort);
	}

	/**
	 * Проверяет состояние `ras` на `host:port` (TCP-зонд + владение PID).
	 */
	async getPortStatus(host: string, port: number): Promise<RasOwnershipStatus> {
		const key = `${host.trim().toLowerCase()}:${port}`;
		if (isLocalHost(host) && this.isOwnedPort(port)) {
			this.statusCache.set(key, 'owned');
			return 'owned';
		}
		const reachable = await this.probePort(host, port, DEFAULT_TCP_PROBE_TIMEOUT_MS);
		const status: RasOwnershipStatus = reachable ? 'external' : 'stopped';
		this.statusCache.set(key, status);
		return status;
	}

	/**
	 * Параллельно проверяет статус `ras` для набора адресов (вместо последовательного опроса).
	 */
	async getPortStatusesBatch(
		targets: readonly { host: string; port: number }[]
	): Promise<Map<string, RasOwnershipStatus>> {
		const unique = new Map<string, { host: string; port: number }>();
		for (const target of targets) {
			const key = `${target.host.trim().toLowerCase()}:${target.port}`;
			if (!unique.has(key)) {
				unique.set(key, target);
			}
		}
		const result = new Map<string, RasOwnershipStatus>();
		await Promise.all(
			[...unique.entries()].map(async ([key, target]) => {
				result.set(key, await this.getPortStatus(target.host, target.port));
			})
		);
		return result;
	}

	/**
	 * Запускает локальный `ras cluster --port=<rasPort> <ragentHost>:<ragentPort>`
	 * или подключается read-only, если порт уже слушается внешним процессом / другим окном VS Code.
	 */
	async startLocalRas(options: StartLocalRasOptions): Promise<StartLocalRasResult> {
		const rasPort = options.rasPort ?? DEFAULT_RAS_PORT;
		const ragentHost = options.ragentHost.trim() || '127.0.0.1';
		const ragentPort = options.ragentPort ?? DEFAULT_RAGENT_PORT;

		if (!this.isTrusted()) {
			return {
				ok: false,
				status: 'stopped',
				port: rasPort,
				message: 'Папка не доверенная: запуск локального RAS заблокирован.',
			};
		}

		// 1. Проверяем собственный живой процесс на этом порту
		const requestedVersion = options.requestedVersion?.trim() || undefined;
		const existing = this.ownedByPort.get(rasPort);
		if (existing && !existing.exited && this.isPidAlive(existing.pid)) {
			const sameTarget = isSameRagentTarget(existing, { ragentHost, ragentPort });
			const versionConflict = Boolean(
				requestedVersion && existing.platformVersion && requestedVersion !== existing.platformVersion
			);
			if (!sameTarget || versionConflict) {
				const reason = !sameTarget
					? `для ${existing.ragentHost}:${existing.ragentPort}`
					: `версии ${existing.platformVersion}`;
				return {
					ok: false,
					status: 'owned',
					port: rasPort,
					pid: existing.pid,
					message: `Локальный порт ${rasPort} уже занят управляемым RAS ${reason} (PID ${existing.pid}). Укажите другой локальный порт или остановите текущий процесс.`,
				};
			}
			this.statusCache.set(`127.0.0.1:${rasPort}`, 'owned');
			this.statusCache.set(`localhost:${rasPort}`, 'owned');
			return {
				ok: true,
				status: 'owned',
				port: rasPort,
				pid: existing.pid,
				reused: true,
				message: `Локальный RAS уже запущен расширением на порту ${rasPort} → ${existing.ragentHost}:${existing.ragentPort} (PID ${existing.pid}).`,
			};
		}

		// 2. Проверяем внешний порт и PID-файл от других окон VS Code (никогда не убиваем чужой процесс!)
		const pidFile = pidFilePathForPort(rasPort, this.pidBaseDir);
		const foreignPidRecord = readPidRecord(pidFile);
		const foreignAlive =
			foreignPidRecord !== undefined &&
			foreignPidRecord.ownerPid !== process.pid &&
			this.isPidAlive(foreignPidRecord.pid);

		const alreadyListening = await this.probePort('127.0.0.1', rasPort, DEFAULT_TCP_PROBE_TIMEOUT_MS);
		if (foreignAlive && foreignPidRecord) {
			if (!isSameRagentTarget(foreignPidRecord, { ragentHost, ragentPort })) {
				return {
					ok: false,
					status: 'external',
					port: rasPort,
					message: `Локальный порт ${rasPort} занят RAS другого окна для ${foreignPidRecord.ragentHost}:${foreignPidRecord.ragentPort} (PID ${foreignPidRecord.pid}). Выберите другой свободный локальный порт.`,
				};
			}
			this.statusCache.set(`127.0.0.1:${rasPort}`, 'external');
			this.statusCache.set(`localhost:${rasPort}`, 'external');
			return {
				ok: true,
				status: 'external',
				port: rasPort,
				reused: true,
				message: `Локальный RAS (PID ${foreignPidRecord.pid}) уже запущен в другом окне на порту ${rasPort} → ${foreignPidRecord.ragentHost}:${foreignPidRecord.ragentPort} — подключено без перехвата.`,
			};
		}
		if (alreadyListening) {
			if (!isLocalHost(ragentHost)) {
				return {
					ok: false,
					status: 'external',
					port: rasPort,
					message: `Локальный порт ${rasPort} уже занят внешним процессом (например, локальной службой RAS 1С). Выберите другой свободный локальный порт для прокси к ${ragentHost}:${ragentPort}.`,
				};
			}
			this.statusCache.set(`127.0.0.1:${rasPort}`, 'external');
			this.statusCache.set(`localhost:${rasPort}`, 'external');
			return {
				ok: true,
				status: 'external',
				port: rasPort,
				reused: true,
				message: `Порт ${rasPort} уже слушается внешним процессом RAS — подключено в режиме чтения.`,
			};
		}

		// Удаляем осиротевший PID-файл, если процесс действительно мёртв
		removePidFileIfOwned(pidFile);

		// 3. Ищем бинарь ras
		const rasBin = this.resolveRas(options.platformRoots, requestedVersion);
		if (!rasBin) {
			const exeName = platformBinaryFileName('ras', process.platform);
			const versionSuffix = requestedVersion ? ` (версия ${requestedVersion})` : '';
			return {
				ok: false,
				status: 'stopped',
				port: rasPort,
				message: `Исполняемый файл ${exeName}${versionSuffix} не найден. Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`,
			};
		}

		const args = buildRasClusterArgs({ rasPort, ragentHost, ragentPort });
		let child: ManagedRasChild;
		try {
			child = this.spawnProcess(rasBin, args);
		} catch (err) {
			return {
				ok: false,
				status: 'stopped',
				port: rasPort,
				message: `Не удалось запустить ${path.basename(rasBin)}: ${err instanceof Error ? err.message : String(err)}`,
			};
		}

		const pid = child.pid ?? 0;
		const stderrChunks: Buffer[] = [];
		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderrChunks.length < 32) {
				stderrChunks.push(chunk);
			}
		});

		const owned: OwnedRasProcess = {
			port: rasPort,
			pid,
			child,
			pidFile,
			ragentHost,
			ragentPort,
			...(requestedVersion ? { platformVersion: requestedVersion } : {}),
			exited: false,
		};
		this.ownedByPort.set(rasPort, owned);

		if (pid > 0) {
			writePidRecord(pidFile, {
				pid,
				port: rasPort,
				ragentHost,
				ragentPort,
				...(requestedVersion ? { platformVersion: requestedVersion } : {}),
				ownerPid: process.pid,
				startedAt: new Date().toISOString(),
			});
		}

		let spawnError: string | undefined;
		child.on('error', (err) => {
			owned.exited = true;
			spawnError = err.message;
			this.cleanupOwnedEntry(rasPort, pid);
		});
		child.on('exit', () => {
			owned.exited = true;
			this.cleanupOwnedEntry(rasPort, pid);
		});

		// Ожидаем открытия порта или раннего падения процесса
		for (let i = 0; i < this.startupPollAttempts; i++) {
			if (owned.exited) {
				const errText =
					spawnError ||
					decodeProcessOutput(Buffer.concat(stderrChunks)).trim() ||
					`Процесс ras завершился (код ${child.exitCode ?? -1}).`;
				return {
					ok: false,
					status: 'stopped',
					port: rasPort,
					message: errText,
				};
			}
			const ready = await this.probePort('127.0.0.1', rasPort, 300);
			if (ready) {
				this.statusCache.set(`127.0.0.1:${rasPort}`, 'owned');
				this.statusCache.set(`localhost:${rasPort}`, 'owned');
				return {
					ok: true,
					status: 'owned',
					port: rasPort,
					pid,
					message: `Локальный RAS запущен на порту ${rasPort} → ${ragentHost}:${ragentPort} (PID ${pid}).`,
				};
			}
			await new Promise((resolve) => setTimeout(resolve, this.startupPollIntervalMs));
		}

		// Процесс жив, но порт ещё не открылся в пределах короткого ожидания
		if (!owned.exited) {
			this.statusCache.set(`127.0.0.1:${rasPort}`, 'owned');
			this.statusCache.set(`localhost:${rasPort}`, 'owned');
			return {
				ok: true,
				status: 'owned',
				port: rasPort,
				pid,
				message: `Локальный RAS запущен на порту ${rasPort} → ${ragentHost}:${ragentPort} (PID ${pid}).`,
			};
		}

		return {
			ok: false,
			status: 'stopped',
			port: rasPort,
			message:
				decodeProcessOutput(Buffer.concat(stderrChunks)).trim() ||
				`Не удалось запустить локальный RAS на порту ${rasPort}.`,
		};
	}

	/**
	 * Останавливает локальный `ras`, запущенный этим расширением. Внешние процессы не трогает.
	 */
	async stopLocalRas(port?: number): Promise<StopLocalRasResult> {
		const targetPorts = port !== undefined ? [port] : [...this.ownedByPort.keys()];
		const stoppedPorts: number[] = [];
		const skippedExternalPorts: number[] = [];

		for (const p of targetPorts) {
			const owned = this.ownedByPort.get(p);
			if (!owned) {
				if (await this.probePort('127.0.0.1', p, 300)) {
					skippedExternalPorts.push(p);
				}
				continue;
			}
			this.stopOwnedRecord(owned);
			stoppedPorts.push(p);
		}
		return { stoppedPorts, skippedExternalPorts };
	}

	/**
	 * Синхронно останавливает все собственные дочерние процессы `ras` при деактивации.
	 */
	dispose(): void {
		for (const owned of [...this.ownedByPort.values()]) {
			this.stopOwnedRecord(owned);
		}
		this.ownedByPort.clear();
		this.statusCache.clear();
		activeManagers.delete(this);
	}

	private stopOwnedRecord(owned: OwnedRasProcess): void {
		owned.exited = true;
		try {
			if (!owned.child.killed) {
				owned.child.kill();
			}
		} catch {
			// ignore
		}
		this.cleanupOwnedEntry(owned.port, owned.pid);
	}

	private cleanupOwnedEntry(port: number, pid: number): void {
		const current = this.ownedByPort.get(port);
		if (current && current.pid === pid) {
			this.ownedByPort.delete(port);
		}
		removePidFileIfOwned(pidFilePathForPort(port, this.pidBaseDir), pid);
		this.statusCache.delete(`127.0.0.1:${port}`);
		this.statusCache.delete(`localhost:${port}`);
	}
}
