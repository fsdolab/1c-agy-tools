/**
 * Кэшированный резолвер бинарников `rac` / `ras` и версий платформы 1С.
 *
 * Чистый Node-модуль без импорта `vscode`.
 * Устраняет повторный синхронный скан `Program Files\1cv8\*` на каждый вызов `rac`
 * и хранит подобранную рабочую версию утилиты для каждого адреса `host:port`
 * (автопереключение при `version mismatch` между 8.3.27 / 8.5.1).
 */

import {
	listPlatformVersionsInRoots,
	resolvePlatformBinaryInRoots,
	type PlatformTool,
} from '../../../shared/runtime/platformLocator';

export const DEFAULT_RUNTIME_CACHE_TTL_MS = 30_000;

interface CacheEntry<T> {
	readonly value: T;
	readonly expiresAt: number;
}

export interface RacRuntimeCacheOptions {
	readonly ttlMs?: number;
	readonly now?: () => number;
	readonly resolveBinary?: (
		roots: readonly string[],
		tool: PlatformTool,
		requestedVersion: string | undefined,
		platform: NodeJS.Platform
	) => string | undefined;
	readonly listVersions?: (
		roots: readonly string[],
		tool: PlatformTool,
		platform: NodeJS.Platform
	) => string[];
}

/**
 * Извлекает префикс вида `8.3.27` или `8.5.1` из полной версии платформы.
 */
export function platformVersionMinorPrefix(version: string): string {
	const parts = version.trim().split('.').filter(Boolean);
	return parts.length >= 3 ? parts.slice(0, 3).join('.') : version.trim();
}

/**
 * Сравнивает две версии платформы от новых к старым.
 */
export function comparePlatformVersionsDesc(left: string, right: string): number {
	const a = left.split('.').map((p) => Number.parseInt(p, 10) || 0);
	const b = right.split('.').map((p) => Number.parseInt(p, 10) || 0);
	const len = Math.max(a.length, b.length);
	for (let i = 0; i < len; i += 1) {
		const diff = (b[i] ?? 0) - (a[i] ?? 0);
		if (diff !== 0) {
			return diff;
		}
	}
	return 0;
}

/**
 * Подбирает резервные установленные версии `rac` при расхождении версий с сервером.
 * Приоритет: совпадение мажор.минор.релиз с `serverAgentVersion`, затем мажор.минор,
 * затем остальные установленные версии (кроме уже отвергнутой `failedVersion`).
 */
export function selectFallbackRacVersions(
	installedVersions: readonly string[],
	failedVersion: string | undefined,
	serverAgentVersion?: string
): string[] {
	const normalizedFailed = failedVersion?.trim() ?? '';
	const candidates = [...new Set(installedVersions.map((v) => v.trim()).filter(Boolean))]
		.filter((v) => v !== normalizedFailed)
		.sort(comparePlatformVersionsDesc);

	if (!serverAgentVersion?.trim()) {
		return candidates;
	}

	const agentTrimmed = serverAgentVersion.trim();
	const agentMinor = platformVersionMinorPrefix(agentTrimmed);
	const agentMajorMinor = agentTrimmed.split('.').slice(0, 2).join('.');

	const score = (ver: string): number => {
		if (ver === agentTrimmed) {
			return 0;
		}
		if (platformVersionMinorPrefix(ver) === agentMinor) {
			return 1;
		}
		if (ver.split('.').slice(0, 2).join('.') === agentMajorMinor) {
			return 2;
		}
		return 3;
	};

	return candidates.sort((a, b) => score(a) - score(b) || comparePlatformVersionsDesc(a, b));
}

/**
 * Кэш путей `rac`/`ras`, списка версий и сопоставления `host:port → рабочая версия`.
 */
export class RacRuntimeCache {
	private readonly ttlMs: number;
	private readonly now: () => number;
	private readonly resolveBinaryFn: NonNullable<RacRuntimeCacheOptions['resolveBinary']>;
	private readonly listVersionsFn: NonNullable<RacRuntimeCacheOptions['listVersions']>;

	private readonly binaryCache = new Map<string, CacheEntry<string | undefined>>();
	private readonly versionsCache = new Map<string, CacheEntry<string[]>>();
	private readonly resolvedVersionByAddress = new Map<string, string>();

	constructor(options: RacRuntimeCacheOptions = {}) {
		this.ttlMs = options.ttlMs ?? DEFAULT_RUNTIME_CACHE_TTL_MS;
		this.now = options.now ?? (() => Date.now());
		this.resolveBinaryFn =
			options.resolveBinary ??
			((roots, tool, requestedVersion, platform) =>
				resolvePlatformBinaryInRoots(roots, tool, { requestedVersion, platform }));
		this.listVersionsFn =
			options.listVersions ??
			((roots, tool, platform) => listPlatformVersionsInRoots(roots, tool, platform));
	}

	private rootsKey(roots: readonly string[], platform: NodeJS.Platform): string {
		return `${platform}::${roots.map((r) => r.trim().toLowerCase()).join('|')}`;
	}

	private normalizeAddress(address: string): string {
		return address.trim().toLowerCase();
	}

	/**
	 * Возвращает кэшированный путь к `rac` / `ras` в указанных каталогах платформы.
	 */
	findBinary(
		roots: readonly string[],
		tool: PlatformTool,
		requestedVersion?: string,
		platform: NodeJS.Platform = process.platform
	): string | undefined {
		const ver = requestedVersion?.trim() || '';
		const key = `${tool}::${this.rootsKey(roots, platform)}::${ver}`;
		const nowMs = this.now();
		const hit = this.binaryCache.get(key);
		if (hit && hit.expiresAt > nowMs) {
			return hit.value;
		}
		const value = this.resolveBinaryFn(roots, tool, ver || undefined, platform);
		this.binaryCache.set(key, { value, expiresAt: nowMs + this.ttlMs });
		return value;
	}

	/**
	 * Возвращает кэшированный список установленных версий платформы с указанной утилитой.
	 */
	listVersions(
		roots: readonly string[],
		tool: PlatformTool = 'rac',
		platform: NodeJS.Platform = process.platform
	): string[] {
		const key = `${tool}::${this.rootsKey(roots, platform)}`;
		const nowMs = this.now();
		const hit = this.versionsCache.get(key);
		if (hit && hit.expiresAt > nowMs) {
			return [...hit.value];
		}
		const value = this.listVersionsFn(roots, tool, platform);
		this.versionsCache.set(key, { value: [...value], expiresAt: nowMs + this.ttlMs });
		return [...value];
	}

	/** Возвращает успешно проверенную версию `rac` для адреса `host:port`. */
	getResolvedVersion(address: string): string | undefined {
		return this.resolvedVersionByAddress.get(this.normalizeAddress(address));
	}

	/** Запоминает рабочую версию `rac` для адреса `host:port`. */
	setResolvedVersion(address: string, version: string): void {
		const trimmed = version.trim();
		if (trimmed) {
			this.resolvedVersionByAddress.set(this.normalizeAddress(address), trimmed);
		}
	}

	/** Сбрасывает сопоставленную версию для конкретного адреса `host:port`. */
	forgetResolvedVersion(address: string): void {
		this.resolvedVersionByAddress.delete(this.normalizeAddress(address));
	}

	/** Очищает весь кэш путей и версий (например, при изменении настроек платформы). */
	clear(): void {
		this.binaryCache.clear();
		this.versionsCache.clear();
		this.resolvedVersionByAddress.clear();
	}
}

export const defaultRacRuntimeCache = new RacRuntimeCache();

export function clearRacRuntimeCache(): void {
	defaultRacRuntimeCache.clear();
}
