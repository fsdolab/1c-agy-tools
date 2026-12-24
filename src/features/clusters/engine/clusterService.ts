/**
 * Доменный сервис операций над кластерами серверов 1С поверх `RacClient`,
 * `ClusterSnapshotCache` и `FastRacTransport`.
 *
 * Чистый Node-модуль без импорта `vscode`.
 *
 * @module clusterService
 */

import type { ClusterCredentialStore } from '../credentialStore';
import { resolveConnectionEndpoints } from '../rasManager';
import type {
	ConnectionRole,
	MissingCredentialsEvent,
	MissingCredentialsKind,
} from './clusterCredentialsCore';
import {
	toAdminInfo,
	toClusterInfo,
	toConnectionInfo,
	toInfobaseInfo,
	toLockInfo,
	toManagerInfo,
	toProcessInfo,
	toServerInfo,
	toSessionInfo,
	type AdminInfo,
	type ClusterConnection,
	type ClusterInfo,
	type ConnectionInfo,
	type InfobaseInfo,
	type LockInfo,
	type ManagerInfo,
	type ProcessInfo,
	type ServerInfo,
	type SessionInfo,
} from './clusterDomainModel';
import {
	clusterEntryCacheKey,
	clustersCacheKey,
	ClusterSnapshotCache,
	connectionEntryCacheKey,
	infobaseRecordCacheKey,
	infobasesCacheKey,
	OPERATIONAL_CACHE_TTL_MS,
	TOPOLOGY_CACHE_TTL_MS,
	type CachedTopologySnapshot,
} from './clusterSnapshotCache';
import { DEFAULT_RAC_CONCURRENCY, mapParallel } from './clusterTransport';
import {
	attributeAuthFailure,
	buildAgentAdminListArgs,
	buildAgentAdminRegisterArgs,
	buildAgentAdminRemoveArgs,
	buildAgentVersionArgs,
	buildClusterAdminListArgs,
	buildClusterAdminRegisterArgs,
	buildClusterAdminRemoveArgs,
	buildClusterInfoArgs,
	buildClusterListArgs,
	buildClusterUpdateArgs,
	buildConnectionDisconnectArgs,
	buildConnectionInfoArgs,
	buildConnectionListArgs,
	buildInfobaseDropArgs,
	buildInfobaseInfoArgs,
	buildInfobaseListArgs,
	buildInfobaseUpdateArgs,
	buildLockListArgs,
	buildManagerInfoArgs,
	buildManagerListArgs,
	buildProcessInfoArgs,
	buildProcessListArgs,
	buildProcessTurnOffArgs,
	buildServerInfoArgs,
	buildServerListArgs,
	buildServerUpdateArgs,
	buildSessionInfoArgs,
	buildSessionInterruptArgs,
	buildSessionListArgs,
	buildSessionTerminateArgs,
	racAddress,
	type AdminRegistration,
	type ClusterScope,
	type ClusterUpdate,
	type InfobaseDropMode,
	type InfobaseUpdate,
	type RacAuthRole,
	type RacClient,
	type RacCredentials,
	type RacFailure,
	type RacRecord,
	type RacResult,
	type RacScope,
} from './racProtocol';

export interface ConnectionCheck {
	clusters: ClusterInfo[];
	adminChecked: boolean;
}

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; failure: RacFailure };

export interface InfobaseRecordsOptions {
	onlyWithCredentials?: boolean;
	force?: boolean;
	concurrency?: number;
	onProgress?: (infobaseId: string, record: RacRecord) => void;
}

export interface BatchActionResult {
	readonly succeeded: number;
	readonly failures: readonly string[];
}

const INFOBASE_BATCH_CONCURRENCY = 6;

function mapRacResultList<T>(result: RacResult, mapper: (record: RacRecord) => T): ServiceResult<T[]> {
	return result.ok
		? { ok: true, value: result.records.map(mapper) }
		: { ok: false, failure: result.failure };
}

function asVoidResult(result: RacResult): ServiceResult<void> {
	return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
}

/** Высокоуровневый сервис администрирования кластеров 1С с SWR-кэшированием. */
export class ClusterService {
	private readonly snapshotCache: ClusterSnapshotCache;

	constructor(
		private readonly client: RacClient,
		private readonly credentials: ClusterCredentialStore,
		private readonly notifyMissing: (event: MissingCredentialsEvent) => void = () => undefined,
		snapshotCache?: ClusterSnapshotCache
	) {
		this.snapshotCache = snapshotCache ?? new ClusterSnapshotCache();
	}

	getCachedTopology(connectionIds?: readonly string[]): CachedTopologySnapshot {
		return this.snapshotCache.listCachedTopology(connectionIds);
	}

	invalidateConnection(
		connection: Pick<ClusterConnection, 'id' | 'host' | 'port' | 'rasMode' | 'ragentHost' | 'ragentPort'>
	): void {
		const ep = resolveConnectionEndpoints(connection);
		this.snapshotCache.invalidateConnection(connection.id);
		this.client.invalidateHostHealth?.(ep.rasHost, ep.rasPort);
	}

	invalidateCluster(connectionId: string, clusterId: string): void {
		this.snapshotCache.invalidateCluster(connectionId, clusterId);
	}

	invalidateInfobase(connectionId: string, clusterId: string, infobaseId: string): void {
		this.snapshotCache.invalidateInfobase(connectionId, clusterId, infobaseId);
	}

	clearCache(): void {
		this.snapshotCache.clear();
		this.client.invalidateHostHealth?.();
	}

	private async buildScope(connection: ClusterConnection): Promise<RacScope> {
		const ep = resolveConnectionEndpoints(connection);
		return {
			address: racAddress(ep.rasHost, ep.rasPort),
			cluster: await this.credentials.resolveRole('cluster', connection.id),
			agent: await this.credentials.resolveRole('agent', connection.id),
		};
	}

	private async buildClusterScope(connection: ClusterConnection, clusterId: string): Promise<ClusterScope> {
		const ep = resolveConnectionEndpoints(connection);
		return {
			address: racAddress(ep.rasHost, ep.rasPort),
			cluster: await this.credentials.resolveClusterAdmin(connection.id, clusterId),
			agent: await this.credentials.resolveRole('agent', connection.id),
			clusterId,
		};
	}

	private runRac(
		connection: ClusterConnection,
		args: string[],
		options: { force?: boolean } = {}
	): Promise<RacResult> {
		return this.client.run(args, {
			platformVersion: connection.platformVersion,
			...(options.force ? { bypassHealthCache: true } : {}),
		});
	}

	private handleAuthFailure(
		failure: RacFailure,
		role: RacAuthRole,
		hadCredentials: boolean,
		infobaseName?: string,
		notify = true
	): RacFailure {
		if (failure.kind !== 'auth') {
			return failure;
		}
		const kind: MissingCredentialsKind = `${role}${hadCredentials ? 'Rejected' : 'Missing'}`;
		if (notify) {
			this.notifyMissing(role === 'infobase' ? { kind, infobaseName } : { kind });
		}
		return attributeAuthFailure(failure, role);
	}

	private async collectRecords<T>(
		connection: ClusterConnection,
		scope: RacScope,
		args: string[],
		mapper: (record: RacRecord) => T,
		role: ConnectionRole = 'cluster',
		options: { force?: boolean } = {}
	): Promise<ServiceResult<T[]>> {
		const result = await this.runRac(connection, args, options);
		if (!result.ok) {
			return {
				ok: false,
				failure: this.handleAuthFailure(result.failure, role, scope[role] !== undefined),
			};
		}
		return { ok: true, value: result.records.map(mapper) };
	}

	private async fetchSingleRecord(
		connection: ClusterConnection,
		scope: RacScope,
		args: string[]
	): Promise<ServiceResult<RacRecord>> {
		const result = await this.runRac(connection, args);
		if (!result.ok) {
			return {
				ok: false,
				failure: this.handleAuthFailure(result.failure, 'cluster', scope.cluster !== undefined),
			};
		}
		const record = result.records[0];
		if (!record) {
			return {
				ok: false,
				failure: { kind: 'notFound', message: 'Утилита rac не вернула данных об объекте' },
			};
		}
		return { ok: true, value: record };
	}

	private async withInfobaseAuth(
		connection: ClusterConnection,
		scope: ClusterScope,
		infobaseId: string,
		infobaseName: string,
		call: (infobase?: RacCredentials) => Promise<RacResult>,
		quiet = false
	): Promise<RacResult> {
		const known = await this.credentials.resolveInfobase(connection.id, infobaseId, scope.clusterId);
		const result = await call(known);
		if (result.ok || result.failure.kind !== 'auth') {
			return result;
		}
		const { role } = result.failure;
		if (role === 'cluster' || role === 'agent') {
			return {
				ok: false,
				failure: this.handleAuthFailure(result.failure, role, scope[role] !== undefined),
			};
		}
		return {
			ok: false,
			failure: this.handleAuthFailure(result.failure, 'infobase', known !== undefined, infobaseName, !quiet),
		};
	}

	async listClusters(
		connection: ClusterConnection,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ClusterInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clustersCacheKey(connection.id),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildScope(connection);
				const res = await this.collectRecords(
					connection,
					scope,
					buildClusterListArgs(scope),
					toClusterInfo,
					'cluster',
					options
				);
				if (res.ok) {
					this.snapshotCache.recordTopologyClusters(connection.id, res.value);
				}
				return res;
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async checkConnection(
		connection: ClusterConnection,
		clusterAuth?: RacCredentials
	): Promise<ServiceResult<ConnectionCheck>> {
		const ep = resolveConnectionEndpoints(connection);
		const resolved = clusterAuth ?? (await this.credentials.resolveRole('cluster', connection.id));
		const scope: RacScope = {
			address: racAddress(ep.rasHost, ep.rasPort),
			cluster: resolved,
		};

		const listed = await this.runRac(connection, buildClusterListArgs(scope));
		if (!listed.ok) {
			return { ok: false, failure: listed.failure };
		}
		const clusters = listed.records.map(toClusterInfo);
		const first = clusters[0];
		if (!resolved?.user || !first) {
			return { ok: true, value: { clusters, adminChecked: false } };
		}

		const probe = await this.runRac(connection, buildInfobaseListArgs({ ...scope, clusterId: first.id }));
		if (!probe.ok) {
			return { ok: false, failure: probe.failure };
		}
		return { ok: true, value: { clusters, adminChecked: true } };
	}

	async checkClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		clusterAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const ep = resolveConnectionEndpoints(connection);
		const result = await this.runRac(
			connection,
			buildInfobaseListArgs({
				address: racAddress(ep.rasHost, ep.rasPort),
				cluster: clusterAuth,
				clusterId,
			})
		);
		return asVoidResult(result);
	}

	async checkAgentAdmin(
		connection: ClusterConnection,
		agentAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const ep = resolveConnectionEndpoints(connection);
		const scope: RacScope = {
			address: racAddress(ep.rasHost, ep.rasPort),
			agent: agentAuth,
		};
		return asVoidResult(await this.runRac(connection, buildAgentAdminListArgs(scope)));
	}

	async checkInfobaseAdmin(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId: string,
		infobaseAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildInfobaseInfoArgs({ ...scope, infobaseId, infobase: infobaseAuth }))
		);
	}

	async updateCluster(
		connection: ClusterConnection,
		clusterId: string,
		update: ClusterUpdate
	): Promise<ServiceResult<void>> {
		const scope = await this.buildScope(connection);
		const result = await this.runRac(connection, buildClusterUpdateArgs({ ...scope, clusterId, update }));
		if (!result.ok) {
			return {
				ok: false,
				failure: this.handleAuthFailure(result.failure, 'agent', scope.agent !== undefined),
			};
		}
		this.invalidateCluster(connection.id, clusterId);
		return { ok: true, value: undefined };
	}

	async agentVersion(connection: ClusterConnection): Promise<ServiceResult<string>> {
		const scope = await this.buildScope(connection);
		const result = await this.runRac(connection, buildAgentVersionArgs(scope));
		return result.ok
			? { ok: true, value: result.stdout.trim().split(/\r?\n/)[0] ?? '' }
			: { ok: false, failure: result.failure };
	}

	async updateServer(
		connection: ClusterConnection,
		clusterId: string,
		serverId: string,
		update: Record<string, string>
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildServerUpdateArgs({ ...scope, serverId, update }))
		);
	}

	async connectionDetails(
		connection: ClusterConnection,
		clusterId: string,
		connectionId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildConnectionInfoArgs({ ...scope, connectionId }));
	}

	async managerDetails(
		connection: ClusterConnection,
		clusterId: string,
		managerId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildManagerInfoArgs({ ...scope, managerId }));
	}

	async listClusterAdmins(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<AdminInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'clusterAdmins'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildClusterAdminListArgs(scope),
					toAdminInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listAgentAdmins(
		connection: ClusterConnection,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<AdminInfo[]>> {
		return this.snapshotCache.getOrLoad(
			connectionEntryCacheKey(connection.id, 'agentAdmins'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildScope(connection);
				return this.collectRecords(
					connection,
					scope,
					buildAgentAdminListArgs(scope),
					toAdminInfo,
					'agent',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async registerClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		registration: AdminRegistration
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildClusterAdminRegisterArgs({ ...scope, registration }))
		);
	}

	async removeClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		name: string
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildClusterAdminRemoveArgs({ ...scope, name }))
		);
	}

	async registerAgentAdmin(
		connection: ClusterConnection,
		registration: AdminRegistration
	): Promise<ServiceResult<void>> {
		const scope = await this.buildScope(connection);
		return asVoidResult(
			await this.runRac(connection, buildAgentAdminRegisterArgs({ ...scope, registration }))
		);
	}

	async removeAgentAdmin(connection: ClusterConnection, name: string): Promise<ServiceResult<void>> {
		const scope = await this.buildScope(connection);
		return asVoidResult(await this.runRac(connection, buildAgentAdminRemoveArgs({ ...scope, name })));
	}

	async listManagers(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ManagerInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'managers'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildManagerListArgs(scope),
					toManagerInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listServers(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ServerInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'servers'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildServerListArgs(scope),
					toServerInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listProcesses(
		connection: ClusterConnection,
		clusterId: string,
		serverId?: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ProcessInfo[]>> {
		const kind = serverId ? `processes:srv:${serverId}` : 'processes';
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, kind),
			OPERATIONAL_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildProcessListArgs({ ...scope, serverId }),
					toProcessInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listInfobases(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<InfobaseInfo[]>> {
		return this.snapshotCache.getOrLoad(
			infobasesCacheKey(connection.id, clusterId),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				const res = await this.collectRecords(
					connection,
					scope,
					buildInfobaseListArgs(scope),
					toInfobaseInfo,
					'cluster',
					options
				);
				if (res.ok) {
					this.snapshotCache.recordTopologyInfobases(connection.id, clusterId, res.value);
				}
				return res;
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async infobaseRecords(
		connection: ClusterConnection,
		clusterId: string,
		infobaseIds: string[],
		options: InfobaseRecordsOptions = {}
	): Promise<Map<string, RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const records = new Map<string, RacRecord>();
		const onlyWithCreds = options.onlyWithCredentials === true;
		const pendingIds: string[] = [];

		for (const id of infobaseIds) {
			if (!options.force) {
				const cached = this.snapshotCache.get<RacRecord>(infobaseRecordCacheKey(connection.id, clusterId, id));
				if (cached && !cached.stale) {
					records.set(id, cached.value);
					options.onProgress?.(id, cached.value);
					continue;
				}
			}
			if (onlyWithCreds) {
				const resolved = this.credentials.resolveInfobaseWithSource?.(connection.id, clusterId, id);
				if (!resolved) {
					continue;
				}
			}
			pendingIds.push(id);
		}

		await mapParallel(pendingIds, options.concurrency ?? INFOBASE_BATCH_CONCURRENCY, async (id) => {
			const result = await this.runRac(
				connection,
				buildInfobaseInfoArgs({
					...scope,
					infobaseId: id,
					infobase: await this.credentials.resolveInfobase(connection.id, id, clusterId),
				}),
				{ force: options.force }
			);
			const record = result.ok ? result.records[0] : undefined;
			if (record) {
				this.snapshotCache.set(infobaseRecordCacheKey(connection.id, clusterId, id), record, TOPOLOGY_CACHE_TTL_MS);
				records.set(id, record);
				options.onProgress?.(id, record);
			}
		});

		return records;
	}

	async listSessions(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId?: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<SessionInfo[]>> {
		const kind = infobaseId ? `sessions:ib:${infobaseId}` : 'sessions';
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, kind),
			OPERATIONAL_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildSessionListArgs({ ...scope, infobaseId }),
					toSessionInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listConnections(
		connection: ClusterConnection,
		clusterId: string,
		filter: { processId?: string; infobaseId?: string; infobaseName?: string } = {},
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ConnectionInfo[]>> {
		const kind = filter.infobaseId
			? `connections:ib:${filter.infobaseId}:p:${filter.processId ?? ''}`
			: filter.processId
				? `connections:p:${filter.processId}`
				: 'connections';
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, kind),
			OPERATIONAL_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				const hasBothFilters = filter.processId !== undefined && filter.infobaseId !== undefined;
				const argsFor = (infobase?: RacCredentials) =>
					buildConnectionListArgs({
						...scope,
						infobaseId: filter.infobaseId,
						processId: hasBothFilters ? filter.processId : undefined,
						infobase,
					});
				const result =
					filter.infobaseId === undefined
						? await this.collectRecords(connection, scope, argsFor(), toConnectionInfo, 'cluster', options)
						: mapRacResultList(
								await this.withInfobaseAuth(
									connection,
									scope,
									filter.infobaseId,
									filter.infobaseName ?? 'информационная база',
									(infobase) => this.runRac(connection, argsFor(infobase), options)
								),
								toConnectionInfo
							);
				if (!result.ok || hasBothFilters || filter.processId === undefined) {
					return result;
				}
				return { ok: true, value: result.value.filter((item) => item.processId === filter.processId) };
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async listLocks(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId?: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<LockInfo[]>> {
		const kind = infobaseId ? `locks:ib:${infobaseId}` : 'locks';
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, kind),
			OPERATIONAL_CACHE_TTL_MS,
			async () => {
				const scope = await this.buildClusterScope(connection, clusterId);
				return this.collectRecords(
					connection,
					scope,
					buildLockListArgs({ ...scope, infobaseId }),
					toLockInfo,
					'cluster',
					options
				);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	async clusterDetails(connection: ClusterConnection, clusterId: string): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildClusterInfoArgs(scope));
	}

	async serverDetails(
		connection: ClusterConnection,
		clusterId: string,
		serverId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildServerInfoArgs({ ...scope, serverId }));
	}

	async processDetails(
		connection: ClusterConnection,
		clusterId: string,
		processId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildProcessInfoArgs({ ...scope, processId }));
	}

	async sessionDetails(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return this.fetchSingleRecord(connection, scope, buildSessionInfoArgs({ ...scope, sessionId }));
	}

	async infobaseDetails(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId: string,
		infobaseName: string,
		options: { quiet?: boolean } = {}
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobaseId,
			infobaseName,
			(infobase) => this.runRac(connection, buildInfobaseInfoArgs({ ...scope, infobaseId, infobase })),
			options.quiet === true
		);
		if (!result.ok) {
			return { ok: false, failure: result.failure };
		}
		const record = result.records[0];
		return record
			? { ok: true, value: record }
			: {
					ok: false,
					failure: { kind: 'notFound', message: 'Утилита rac не вернула данных об информационной базе' },
				};
	}

	async terminateSession(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string,
		errorMessage?: string
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const result = await this.runRac(
			connection,
			buildSessionTerminateArgs({ ...scope, sessionId, errorMessage })
		);
		if (result.ok) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return asVoidResult(result);
	}

	async terminateSessionsBatch(
		connection: ClusterConnection,
		clusterId: string,
		sessionIds: readonly string[],
		errorMessage?: string,
		concurrency: number = DEFAULT_RAC_CONCURRENCY
	): Promise<BatchActionResult> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const outcomes = await mapParallel(sessionIds, concurrency, async (sessionId) => {
			const res = await this.runRac(
				connection,
				buildSessionTerminateArgs({ ...scope, sessionId, errorMessage })
			);
			return res.ok ? undefined : `${sessionId}: ${res.failure.message}`;
		});
		const failures = outcomes.filter((msg): msg is string => Boolean(msg));
		const succeeded = sessionIds.length - failures.length;
		if (succeeded > 0) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return { succeeded, failures };
	}

	async disconnectConnectionsBatch(
		connection: ClusterConnection,
		clusterId: string,
		items: readonly { connectionId: string; processId: string; infobaseId?: string; infobaseName?: string }[],
		concurrency: number = DEFAULT_RAC_CONCURRENCY
	): Promise<BatchActionResult> {
		const outcomes = await mapParallel(items, concurrency, async (item) => {
			const res = await this.disconnectConnection(connection, clusterId, item);
			return res.ok ? undefined : `${item.connectionId}: ${res.failure.message}`;
		});
		const failures = outcomes.filter((msg): msg is string => Boolean(msg));
		const succeeded = items.length - failures.length;
		if (succeeded > 0) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return { succeeded, failures };
	}

	async interruptSessionCall(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string,
		errorMessage?: string
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildSessionInterruptArgs({ ...scope, sessionId, errorMessage }))
		);
	}

	async turnOffProcess(
		connection: ClusterConnection,
		clusterId: string,
		processId: string
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		return asVoidResult(
			await this.runRac(connection, buildProcessTurnOffArgs({ ...scope, processId }))
		);
	}

	async disconnectConnection(
		connection: ClusterConnection,
		clusterId: string,
		target: { processId: string; connectionId: string; infobaseId?: string; infobaseName?: string }
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const invoke = (infobase?: RacCredentials) =>
			this.runRac(
				connection,
				buildConnectionDisconnectArgs({
					...scope,
					processId: target.processId,
					connectionId: target.connectionId,
					infobase,
				})
			);
		const result = target.infobaseId
			? await this.withInfobaseAuth(
					connection,
					scope,
					target.infobaseId,
					target.infobaseName ?? 'информационная база',
					invoke
				)
			: await invoke();
		return asVoidResult(result);
	}

	async updateInfobase(
		connection: ClusterConnection,
		clusterId: string,
		infobase: { id: string; name: string },
		update: InfobaseUpdate
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobase.id,
			infobase.name,
			(infobaseCredentials) =>
				this.runRac(
					connection,
					buildInfobaseUpdateArgs({
						...scope,
						infobaseId: infobase.id,
						infobase: infobaseCredentials,
						update,
					})
				)
		);
		if (result.ok) {
			this.invalidateInfobase(connection.id, clusterId, infobase.id);
		}
		return asVoidResult(result);
	}

	async dropInfobase(
		connection: ClusterConnection,
		clusterId: string,
		infobase: { id: string; name: string },
		mode: InfobaseDropMode
	): Promise<ServiceResult<void>> {
		const scope = await this.buildClusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobase.id,
			infobase.name,
			(infobaseCredentials) =>
				this.runRac(
					connection,
					buildInfobaseDropArgs({
						...scope,
						infobaseId: infobase.id,
						infobase: infobaseCredentials,
						mode,
					})
				)
		);
		if (result.ok) {
			this.invalidateInfobase(connection.id, clusterId, infobase.id);
		}
		return asVoidResult(result);
	}
}
