/**
 * SWR-кэш снимков кластеров 1С (Stale-While-Revalidate) с раздельными TTL
 * и точечной инвалидацией.
 *
 * Чистый Node-модуль без импорта `vscode`.
 */

import type { ClusterInfo, InfobaseInfo } from './clusterDomainModel';

export const TOPOLOGY_CACHE_TTL_MS = 60_000;
export const OPERATIONAL_CACHE_TTL_MS = 5_000;

export interface CacheReadResult<T> {
	readonly value: T;
	readonly stale: boolean;
	readonly updatedAt: number;
}

interface CacheSlot<T = unknown> {
	readonly value: T;
	readonly updatedAt: number;
	readonly expiresAt: number;
}

export interface CachedTopologySnapshot {
	readonly clustersByConnection: Record<string, ClusterInfo[]>;
	readonly infobasesByCluster: Record<string, InfobaseInfo[]>;
}

/** Формирует ключ кэша для кластеров подключения. */
export function clustersCacheKey(connectionId: string): string {
	return `conn:${connectionId}/clusters`;
}

/** Формирует ключ кэша для списка баз кластера. */
export function infobasesCacheKey(connectionId: string, clusterId: string): string {
	return `conn:${connectionId}/cluster:${clusterId}/infobases`;
}

/** Формирует ключ кэша для полных сведений ИБ. */
export function infobaseRecordCacheKey(connectionId: string, clusterId: string, infobaseId: string): string {
	return `conn:${connectionId}/cluster:${clusterId}/infobase:${infobaseId}/record`;
}

/** Формирует ключ кэша внутри кластера. */
export function clusterEntryCacheKey(connectionId: string, clusterId: string, kind: string): string {
	return `conn:${connectionId}/cluster:${clusterId}/${kind}`;
}

/** Формирует ключ кэша подключения (уровень агента). */
export function connectionEntryCacheKey(connectionId: string, kind: string): string {
	return `conn:${connectionId}/${kind}`;
}

/**
 * Хранилище SWR-снимков с точечной инвалидацией и дедупликацией загрузок.
 */
export class ClusterSnapshotCache {
	private readonly entries = new Map<string, CacheSlot>();
	private readonly inFlight = new Map<string, Promise<unknown>>();
	private readonly topologyClusters = new Map<string, ClusterInfo[]>();
	private readonly topologyInfobases = new Map<string, InfobaseInfo[]>();
	private readonly now: () => number;

	constructor(options: { now?: () => number } = {}) {
		this.now = options.now ?? (() => Date.now());
	}

	/** Читает значение из кэша, сообщая, устарело ли оно. */
	get<T>(key: string): CacheReadResult<T> | undefined {
		const slot = this.entries.get(key) as CacheSlot<T> | undefined;
		if (!slot) {
			return undefined;
		}
		return {
			value: slot.value,
			stale: slot.expiresAt <= this.now(),
			updatedAt: slot.updatedAt,
		};
	}

	/** Сохраняет значение с указанным TTL. */
	set<T>(key: string, value: T, ttlMs: number): void {
		const updatedAt = this.now();
		this.entries.set(key, {
			value,
			updatedAt,
			expiresAt: updatedAt + Math.max(0, ttlMs),
		});
	}

	/**
	 * Читает свежее значение из кэша либо вызывает `loader` (с дедупликацией параллельных вызовов).
	 */
	async getOrLoad<T>(
		key: string,
		ttlMs: number,
		loader: () => Promise<T>,
		options: {
			force?: boolean;
			shouldCache?: (value: T) => boolean;
		} = {}
	): Promise<T> {
		if (!options.force) {
			const cached = this.get<T>(key);
			if (cached && !cached.stale) {
				return cached.value;
			}
		}

		const pending = this.inFlight.get(key) as Promise<T> | undefined;
		if (pending && !options.force) {
			return pending;
		}

		const promise = loader()
			.then((value) => {
				if (!options.shouldCache || options.shouldCache(value)) {
					this.set(key, value, ttlMs);
				}
				return value;
			})
			.finally(() => {
				if (this.inFlight.get(key) === promise) {
					this.inFlight.delete(key);
				}
			});

		this.inFlight.set(key, promise);
		return promise;
	}

	/** Сохраняет кластеры подключения для мгновенного чтения в Binding Drawer 2.0. */
	recordTopologyClusters(connectionId: string, clusters: readonly ClusterInfo[]): void {
		this.topologyClusters.set(connectionId, [...clusters]);
	}

	/** Сохраняет базы кластера для мгновенного чтения в Binding Drawer 2.0. */
	recordTopologyInfobases(connectionId: string, clusterId: string, infobases: readonly InfobaseInfo[]): void {
		this.topologyInfobases.set(`${connectionId}::${clusterId}`, [...infobases]);
	}

	/** Возвращает кэшированную топологию (`connection → clusters → infobases`) без сетевых запросов. */
	listCachedTopology(connectionIds?: readonly string[]): CachedTopologySnapshot {
		const allowed = connectionIds ? new Set(connectionIds) : undefined;
		const clustersByConnection: Record<string, ClusterInfo[]> = {};
		const infobasesByCluster: Record<string, InfobaseInfo[]> = {};

		for (const [connId, clusters] of this.topologyClusters.entries()) {
			if (!allowed || allowed.has(connId)) {
				clustersByConnection[connId] = [...clusters];
			}
		}
		for (const [key, infobases] of this.topologyInfobases.entries()) {
			const connId = key.split('::', 1)[0];
			if (!allowed || allowed.has(connId)) {
				infobasesByCluster[key] = [...infobases];
			}
		}

		return { clustersByConnection, infobasesByCluster };
	}

	/** Инвалидирует всё поддерево одного подключения. */
	invalidateConnection(connectionId: string): void {
		this.deleteByPrefix(`conn:${connectionId}/`);
		this.topologyClusters.delete(connectionId);
		for (const key of [...this.topologyInfobases.keys()]) {
			if (key.startsWith(`${connectionId}::`)) {
				this.topologyInfobases.delete(key);
			}
		}
	}

	/** Инвалидирует кэш одного кластера (не затрагивая другие кластеры и подключения). */
	invalidateCluster(connectionId: string, clusterId: string): void {
		this.deleteByPrefix(`conn:${connectionId}/cluster:${clusterId}/`);
	}

	/** Инвалидирует оперативные данные и карточку одной ИБ. */
	invalidateInfobase(connectionId: string, clusterId: string, infobaseId: string): void {
		const prefix = `conn:${connectionId}/cluster:${clusterId}/`;
		this.entries.delete(`${prefix}infobase:${infobaseId}/record`);
		this.entries.delete(`${prefix}infobases`);
		this.entries.delete(`${prefix}sessions`);
		this.entries.delete(`${prefix}connections`);
		this.entries.delete(`${prefix}locks`);
		this.deleteByPrefix(`${prefix}sessions:ib:${infobaseId}`);
		this.deleteByPrefix(`${prefix}connections:ib:${infobaseId}`);
		this.deleteByPrefix(`${prefix}locks:ib:${infobaseId}`);
	}

	/** Полностью очищает кэш. */
	clear(): void {
		this.entries.clear();
		this.inFlight.clear();
		this.topologyClusters.clear();
		this.topologyInfobases.clear();
	}

	private deleteByPrefix(prefix: string): void {
		for (const key of [...this.entries.keys()]) {
			if (key.startsWith(prefix)) {
				this.entries.delete(key);
			}
		}
	}
}
