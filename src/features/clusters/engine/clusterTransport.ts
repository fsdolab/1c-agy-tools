/**
 * Высокопроизводительный транспорт поверх `rac`:
 * - быстрый TCP pre-flight (`400 мс`) до запуска процесса `rac.exe`;
 * - negative health cache (`5 с`) для мгновенного отказа на недоступных серверах;
 * - singleflight-дедупликация одновременных одинаковых вызовов;
 * - ограничение параллелизма `Semaphore(6)`;
 * - автопереключение версии `rac.exe` при `version mismatch` (`8.5.1` ↔ `8.3.27`).
 *
 * Чистый Node-модуль без импорта `vscode`.
 */

import { probeTcpPort } from '../rasManager';
import type { RacFailure, RacRecord } from './racProtocol';
import {
	defaultRacRuntimeCache,
	selectFallbackRacVersions,
	type RacRuntimeCache,
} from './racRuntimeCache';

export const DEFAULT_PREFLIGHT_TIMEOUT_MS = 400;
export const DEFAULT_NEGATIVE_HEALTH_TTL_MS = 5_000;
export const DEFAULT_RAC_CONCURRENCY = 6;

export type TransportRacResult =
	| { ok: true; records: RacRecord[]; stdout: string }
	| { ok: false; failure: RacFailure };

/** Ограничитель параллельных асинхронных задач. */
export class Semaphore {
	private active = 0;
	private readonly waiters: Array<() => void> = [];

	constructor(private readonly maxConcurrency: number = DEFAULT_RAC_CONCURRENCY) {}

	async run<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= this.maxConcurrency) {
			await new Promise<void>((resolve) => {
				this.waiters.push(resolve);
			});
		}
		this.active += 1;
		try {
			return await task();
		} finally {
			this.active -= 1;
			const next = this.waiters.shift();
			if (next) {
				next();
			}
		}
	}
}

/**
 * Выполняет обработку массива с ограниченным числом одновременных задач.
 */
export async function mapParallel<T, R>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	if (items.length === 0) {
		return [];
	}
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results = new Array<R>(items.length);
	let cursor = 0;
	const runners = Array.from({ length: limit }, async () => {
		for (;;) {
			const idx = cursor;
			cursor += 1;
			if (idx >= items.length) {
				return;
			}
			results[idx] = await worker(items[idx], idx);
		}
	});
	await Promise.all(runners);
	return results;
}

/** Разбирает позиционный адрес `host[:port]` (включая IPv6 `[::1]:1545`) из аргументов `rac`. */
export function parseTargetAddress(address: string): { host: string; port: number } | undefined {
	const trimmed = address.trim();
	if (!trimmed || trimmed.startsWith('-')) {
		return undefined;
	}
	const ipv6Match = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(trimmed);
	if (ipv6Match) {
		const port = ipv6Match[2] ? Number.parseInt(ipv6Match[2], 10) : 1545;
		return port >= 1 && port <= 65535 ? { host: ipv6Match[1], port } : undefined;
	}
	const match = /^([^:\s]+)(?::(\d{1,5}))?$/.exec(trimmed);
	if (!match) {
		return undefined;
	}
	const port = match[2] ? Number.parseInt(match[2], 10) : 1545;
	return port >= 1 && port <= 65535 ? { host: match[1], port } : undefined;
}

export interface FastRacExecuteRequest {
	readonly binary: string;
	readonly args: readonly string[];
	readonly timeoutMs: number;
	readonly version?: string;
}

export interface FastRacTransportOptions {
	readonly probePort?: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
	readonly runtimeCache?: RacRuntimeCache;
	readonly preflightTimeoutMs?: number;
	readonly negativeHealthTtlMs?: number;
	readonly concurrency?: number;
	readonly now?: () => number;
}

export interface FastRacRunParams {
	readonly args: readonly string[];
	readonly roots: readonly string[];
	readonly requestedVersion?: string;
	readonly timeoutMs: number;
	readonly bypassHealthCache?: boolean;
	readonly platform?: NodeJS.Platform;
	readonly execute: (request: FastRacExecuteRequest) => Promise<TransportRacResult>;
	readonly onBinaryNotFound?: () => RacFailure;
}

interface UnreachableRecord {
	readonly expiresAt: number;
	readonly failure: RacFailure;
}

/**
 * Транспорт `rac` с TCP pre-flight, negative-health кэшем, singleflight и авто-ретраем версий.
 */
export class FastRacTransport {
	private readonly probePort: (host: string, port: number, timeoutMs?: number) => Promise<boolean>;
	private readonly runtimeCache: RacRuntimeCache;
	private readonly preflightTimeoutMs: number;
	private readonly negativeHealthTtlMs: number;
	private readonly semaphore: Semaphore;
	private readonly now: () => number;

	private readonly negativeHealth = new Map<string, UnreachableRecord>();
	private readonly inFlight = new Map<string, Promise<TransportRacResult>>();
	private readonly probeInFlight = new Map<string, Promise<boolean>>();

	constructor(options: FastRacTransportOptions = {}) {
		this.probePort = options.probePort ?? probeTcpPort;
		this.runtimeCache = options.runtimeCache ?? defaultRacRuntimeCache;
		this.preflightTimeoutMs = options.preflightTimeoutMs ?? DEFAULT_PREFLIGHT_TIMEOUT_MS;
		this.negativeHealthTtlMs = options.negativeHealthTtlMs ?? DEFAULT_NEGATIVE_HEALTH_TTL_MS;
		this.semaphore = new Semaphore(options.concurrency ?? DEFAULT_RAC_CONCURRENCY);
		this.now = options.now ?? (() => Date.now());
	}

	private addressKey(host: string, port: number): string {
		return `${host.trim().toLowerCase()}:${port}`;
	}

	/** Сбрасывает negative health cache для конкретного `host:port` (после запуска/остановки RAS). */
	invalidateHostHealth(host?: string, port?: number): void {
		if (!host) {
			this.negativeHealth.clear();
			return;
		}
		if (port !== undefined) {
			const normHost = host.trim().toLowerCase();
			this.negativeHealth.delete(this.addressKey(normHost, port));
			if (normHost === 'localhost' || normHost === '127.0.0.1') {
				this.negativeHealth.delete(this.addressKey('127.0.0.1', port));
				this.negativeHealth.delete(this.addressKey('localhost', port));
			}
			return;
		}
		const prefix = `${host.trim().toLowerCase()}:`;
		for (const key of [...this.negativeHealth.keys()]) {
			if (key.startsWith(prefix)) {
				this.negativeHealth.delete(key);
			}
		}
	}

	/** Возвращает true, если `host:port` недавно не прошёл TCP pre-flight. */
	isMarkedUnreachable(host: string, port: number): boolean {
		const rec = this.negativeHealth.get(this.addressKey(host, port));
		if (!rec) {
			return false;
		}
		if (rec.expiresAt <= this.now()) {
			this.negativeHealth.delete(this.addressKey(host, port));
			return false;
		}
		return true;
	}

	/**
	 * Проверяет TCP-доступность адреса с дедупликацией одновременных проб и кэшем отказов.
	 */
	async checkReachable(
		host: string,
		port: number,
		options: { bypassCache?: boolean } = {}
	): Promise<{ ok: true } | { ok: false; failure: RacFailure }> {
		const key = this.addressKey(host, port);
		const nowMs = this.now();
		if (!options.bypassCache) {
			const cached = this.negativeHealth.get(key);
			if (cached && cached.expiresAt > nowMs) {
				return { ok: false, failure: cached.failure };
			}
		} else {
			this.negativeHealth.delete(key);
		}

		let probePromise = this.probeInFlight.get(key);
		if (!probePromise) {
			probePromise = this.probePort(host, port, this.preflightTimeoutMs).finally(() => {
				this.probeInFlight.delete(key);
			});
			this.probeInFlight.set(key, probePromise);
		}
		const reachable = await probePromise;
		if (reachable) {
			this.negativeHealth.delete(key);
			return { ok: true };
		}
		const failure: RacFailure = {
			kind: 'connection',
			message: `Сервер администрирования (${host}:${port}) не отвечает: проверьте адрес, порт и что ras запущен`,
		};
		this.negativeHealth.set(key, {
			expiresAt: this.now() + this.negativeHealthTtlMs,
			failure,
		});
		return { ok: false, failure };
	}

	/**
	 * Выполняет вызов `rac` с pre-flight, singleflight и авто-ретраем версии при `version mismatch`.
	 */
	async run(params: FastRacRunParams): Promise<TransportRacResult> {
		const platform = params.platform ?? process.platform;
		const target = params.args.length > 0 ? parseTargetAddress(params.args[0]) : undefined;
		const targetKey = target ? this.addressKey(target.host, target.port) : '';

		// 1. Быстрый TCP pre-flight для сетевого адреса
		if (target) {
			const reach = await this.checkReachable(target.host, target.port, {
				bypassCache: params.bypassHealthCache,
			});
			if (!reach.ok) {
				return { ok: false, failure: reach.failure };
			}
		}

		// 2. Singleflight-дедупликация одновременных одинаковых вызовов
		const pinnedVersion = params.requestedVersion?.trim() || undefined;
		const rememberedVersion = !pinnedVersion && targetKey ? this.runtimeCache.getResolvedVersion(targetKey) : undefined;
		const initialVersion = pinnedVersion ?? rememberedVersion;
		const singleflightKey = `${targetKey}|${initialVersion ?? ''}|${params.args.join('\u0000')}`;

		const existing = this.inFlight.get(singleflightKey);
		if (existing && !params.bypassHealthCache) {
			return existing;
		}

		const promise = this.semaphore
			.run(() => this.runWithVersionRetry(params, platform, targetKey, initialVersion, Boolean(pinnedVersion)))
			.finally(() => {
				this.inFlight.delete(singleflightKey);
			});

		this.inFlight.set(singleflightKey, promise);
		return promise;
	}

	private async runWithVersionRetry(
		params: FastRacRunParams,
		platform: NodeJS.Platform,
		targetKey: string,
		initialVersion: string | undefined,
		isPinned: boolean
	): Promise<TransportRacResult> {
		const firstBinary = this.runtimeCache.findBinary(params.roots, 'rac', initialVersion, platform);
		if (!firstBinary) {
			return {
				ok: false,
				failure: params.onBinaryNotFound
					? params.onBinaryNotFound()
					: { kind: 'notFound', message: 'Утилита rac не найдена в каталогах установки платформы.' },
			};
		}

		const firstResult = await params.execute({
			binary: firstBinary,
			args: params.args,
			timeoutMs: params.timeoutMs,
			version: initialVersion,
		});

		if (firstResult.ok) {
			if (targetKey && initialVersion) {
				this.runtimeCache.setResolvedVersion(targetKey, initialVersion);
			}
			return firstResult;
		}

		// Не ретраим, если ошибка не связана с расхождением версий или версия задана жёстко
		if (firstResult.failure.kind !== 'version' || isPinned || !targetKey) {
			if (firstResult.failure.kind === 'connection' && targetKey) {
				const parsed = parseTargetAddress(targetKey);
				if (parsed) {
					this.negativeHealth.set(targetKey, {
						expiresAt: this.now() + this.negativeHealthTtlMs,
						failure: firstResult.failure,
					});
				}
			}
			return firstResult;
		}

		// Пробуем узнать версию агента и перебрать остальные установленные версии rac
		const installedVersions = this.runtimeCache.listVersions(params.roots, 'rac', platform);
		if (installedVersions.length <= 1) {
			return firstResult;
		}

		let serverAgentVersion: string | undefined;
		const agentVersionResult = await params.execute({
			binary: firstBinary,
			args: [params.args[0], 'agent', 'version'],
			timeoutMs: Math.min(params.timeoutMs, 4_000),
			version: initialVersion,
		});
		if (agentVersionResult.ok) {
			const candidate = agentVersionResult.stdout.trim().split(/\r?\n/)[0]?.trim();
			if (candidate && /^\d+(\.\d+){1,3}$/.test(candidate)) {
				serverAgentVersion = candidate;
			}
		}

		const attemptedVersion = initialVersion ?? installedVersions[0];
		const fallbacks = selectFallbackRacVersions(installedVersions, attemptedVersion, serverAgentVersion);

		for (const candidateVersion of fallbacks) {
			const bin = this.runtimeCache.findBinary(params.roots, 'rac', candidateVersion, platform);
			if (!bin || bin === firstBinary) {
				continue;
			}
			const retry = await params.execute({
				binary: bin,
				args: params.args,
				timeoutMs: params.timeoutMs,
				version: candidateVersion,
			});
			if (retry.ok) {
				this.runtimeCache.setResolvedVersion(targetKey, candidateVersion);
				return retry;
			}
			if (retry.failure.kind !== 'version') {
				// Авторизация / нет объекта / иная ошибка означает, что версия rac ПОДОШЛА!
				this.runtimeCache.setResolvedVersion(targetKey, candidateVersion);
				return retry;
			}
		}

		return firstResult;
	}
}
