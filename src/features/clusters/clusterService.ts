/**
 * Доменные операции над кластером серверов.
 *
 * Здесь собраны действия администратора — список кластеров, сеансы, блокировки,
 * завершение сеанса — поверх трёх слоёв: сборки аргументов (racArgs), запуска
 * утилиты (racClient) и разбора объектов (model). Дерево и команды обращаются
 * только к этому слою и не знают ни об аргументах rac, ни о процессах.
 *
 * Пароль администратора информационной базы утилита требует только у части
 * операций и только если в базе есть администраторы. Подходящий набор
 * подставляется сам; если набора нет или его не приняли — уведомление в углу,
 * без диалога. См. {@link ClusterService.withInfobaseAuth}.
 */

import {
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
	type ClusterScope,
	type AdminRegistration,
	type ClusterUpdate,
	type InfobaseDropMode,
	type InfobaseUpdate,
	type RacCredentials,
	type RacScope,
} from './racArgs';
import type { ClusterCredentialStore, ConnectionRole } from './credentials';
import type { MissingCredentialsEvent, MissingCredentialsKind } from './credentialsNotify';
import type { RacClient, RacResult } from './racClient';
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
} from './engine/clusterSnapshotCache';
import { mapParallel, DEFAULT_RAC_CONCURRENCY } from './engine/clusterTransport';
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
	type ClusterConnection,
	type AdminInfo,
	type ClusterInfo,
	type ConnectionInfo,
	type InfobaseInfo,
	type LockInfo,
	type ManagerInfo,
	type ProcessInfo,
	type ServerInfo,
	type SessionInfo,
} from './model';
import { resolveConnectionEndpoints } from './rasManager';
import { attributeAuthFailure, type RacAuthRole, type RacFailure, type RacRecord } from './racOutput';

/** Итог проверки подключения. */
export interface ConnectionCheck {
	/** Кластеры сервера администрирования. */
	clusters: ClusterInfo[];
	/** Проверялся ли администратор кластера: без него проверять нечего. */
	adminChecked: boolean;
}

/** Итог доменной операции. */
export type ServiceResult<T> = { ok: true; value: T } | { ok: false; failure: RacFailure };

/** Сколько информационных баз читается одновременно. */
const INFOBASE_BATCH = 6;

/** Опции чтения сведений по списку ИБ (устранение N+1 шторма). */
export interface InfobaseRecordsOptions {
	/** По умолчанию читаем только ИБ, для которых уже есть учётные данные (исключает auth-шторм). */
	onlyWithCredentials?: boolean;
	/** Принудительно обновить, минуя кэш. */
	force?: boolean;
	/** Ограничение параллелизма. */
	concurrency?: number;
	/** Прогрессивный callback по мере готовности каждой ИБ. */
	onProgress?: (infobaseId: string, record: RacRecord) => void;
}

/** Результат пакетной операции завершения/разрыва. */
export interface BatchActionResult {
	readonly succeeded: number;
	readonly failures: readonly string[];
}

/**
 * Превращает итог вызова в список типизированных объектов.
 *
 * @param result - Итог вызова rac
 * @param map - Преобразование объекта вывода
 * @returns Список объектов или причина неудачи
 */
function toList<T>(result: RacResult, map: (record: RacRecord) => T): ServiceResult<T[]> {
	return result.ok
		? { ok: true, value: result.records.map(map) }
		: { ok: false, failure: result.failure };
}

/** Операции администрирования кластера. */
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

	/** Возвращает кэшированную топологию (`connection → clusters → infobases`) без сетевых запросов. */
	getCachedTopology(connectionIds?: readonly string[]): CachedTopologySnapshot {
		return this.snapshotCache.listCachedTopology(connectionIds);
	}

	/** Инвалидирует кэш подключения (и negative health cache транспорта). */
	invalidateConnection(
		connection: Pick<ClusterConnection, 'id' | 'host' | 'port' | 'rasMode' | 'ragentHost' | 'ragentPort'>
	): void {
		const ep = resolveConnectionEndpoints(connection);
		this.snapshotCache.invalidateConnection(connection.id);
		this.client.invalidateHostHealth?.(ep.rasHost, ep.rasPort);
	}

	/** Инвалидирует кэш одного кластера. */
	invalidateCluster(connectionId: string, clusterId: string): void {
		this.snapshotCache.invalidateCluster(connectionId, clusterId);
	}

	/** Инвалидирует кэш одной информационной базы. */
	invalidateInfobase(connectionId: string, clusterId: string, infobaseId: string): void {
		this.snapshotCache.invalidateInfobase(connectionId, clusterId, infobaseId);
	}

	/** Полностью очищает кэш снимков кластеров. */
	clearCache(): void {
		this.snapshotCache.clear();
		this.client.invalidateHostHealth?.();
	}

	/**
	 * Собирает общую часть вызова: адрес и администраторов из наборов.
	 *
	 * @param connection - Подключение к серверу администрирования
	 * @returns Адрес и учётные данные администраторов кластера и агента
	 */
	private async scope(connection: ClusterConnection): Promise<RacScope> {
		const ep = resolveConnectionEndpoints(connection);
		return {
			address: racAddress(ep.rasHost, ep.rasPort),
			cluster: await this.credentials.resolveRole('cluster', connection.id),
			agent: await this.credentials.resolveRole('agent', connection.id),
		};
	}

	/** Запускает rac с версией платформы подключения. */
	private run(
		connection: ClusterConnection,
		args: string[],
		options: { force?: boolean } = {}
	): Promise<RacResult> {
		return this.client.run(args, {
			platformVersion: connection.platformVersion,
			...(options.force ? { bypassHealthCache: true } : {}),
		});
	}

	/**
	 * Приписывает отказ роли и сообщает, что её набора нет или его не приняли.
	 *
	 * Прочие неудачи возвращаются как есть.
	 *
	 * @param failure - Разобранная неудача
	 * @param role - Чьи учётные данные передавал вызов
	 * @param hadSet - Уходил ли набор этой роли в вызов
	 * @param infobaseName - Имя базы для уведомления об администраторе базы
	 * @param notify - Показывать ли уведомление
	 * @returns Неудача с ролью и сообщением про неё
	 */
	private rejected(
		failure: RacFailure,
		role: RacAuthRole,
		hadSet: boolean,
		infobaseName?: string,
		notify = true
	): RacFailure {
		if (failure.kind !== 'auth') {
			return failure;
		}
		const kind: MissingCredentialsKind = `${role}${hadSet ? 'Rejected' : 'Missing'}`;
		if (notify) {
			this.notifyMissing(role === 'infobase' ? { kind, infobaseName } : { kind });
		}
		return attributeAuthFailure(failure, role);
	}

	/**
	 * Собирает часть вызова для операций внутри кластера.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @returns Область вызова с кластером
	 */
	private async clusterScope(
		connection: ClusterConnection,
		clusterId: string
	): Promise<ClusterScope> {
		const ep = resolveConnectionEndpoints(connection);
		return {
			address: racAddress(ep.rasHost, ep.rasPort),
			// Внутри кластера набор ищется точнее: сначала привязка к кластеру
			cluster: await this.credentials.resolveClusterAdmin(connection.id, clusterId),
			agent: await this.credentials.resolveRole('agent', connection.id),
			clusterId,
		};
	}

	/**
	 * Выполняет вызов и превращает объекты вывода в типизированные.
	 *
	 * @param connection - Подключение (задаёт версию платформы)
	 * @param scope - Область вызова: по ней видно, уходил ли набор роли
	 * @param args - Аргументы вызова
	 * @param map - Преобразование объекта вывода
	 * @param role - Чьи учётные данные защищают вызов
	 * @returns Список объектов или причина неудачи
	 */
	private async collect<T>(
		connection: ClusterConnection,
		scope: RacScope,
		args: string[],
		map: (record: RacRecord) => T,
		role: ConnectionRole = 'cluster',
		options: { force?: boolean } = {}
	): Promise<ServiceResult<T[]>> {
		const result = await this.run(connection, args, options);
		if (!result.ok) {
			return { ok: false, failure: this.rejected(result.failure, role, scope[role] !== undefined) };
		}
		return { ok: true, value: result.records.map(map) };
	}

	/**
	 * Выполняет вызов, ожидая один объект.
	 *
	 * @param connection - Подключение
	 * @param scope - Область вызова
	 * @param args - Аргументы вызова
	 * @returns Поля объекта или причина неудачи
	 */
	private async single(
		connection: ClusterConnection,
		scope: RacScope,
		args: string[]
	): Promise<ServiceResult<RacRecord>> {
		const result = await this.run(connection, args);
		if (!result.ok) {
			return {
				ok: false,
				failure: this.rejected(result.failure, 'cluster', scope.cluster !== undefined),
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

	/**
	 * Выполняет операцию над информационной базой с подходящим набором.
	 *
	 * Вызов идёт с привязанным набором администратора базы; базе без
	 * пользователей он не нужен. Отказ по аутентификации приписывается той
	 * роли, которую назвала платформа: закрытый кластер отвечает про своего
	 * администратора и при верном наборе базы.
	 *
	 * @param connection - Подключение
	 * @param scope - Область вызова с кластером
	 * @param infobaseId - Идентификатор информационной базы
	 * @param infobaseName - Имя базы для уведомления
	 * @param call - Вызов rac, принимающий учётные данные базы
	 * @param quiet - Не уведомлять об отказе базы: набор предложит вызывающий
	 * @returns Итог вызова
	 */
	private async withInfobaseAuth(
		connection: ClusterConnection,
		scope: ClusterScope,
		infobaseId: string,
		infobaseName: string,
		call: (infobase?: RacCredentials) => Promise<RacResult>,
		quiet = false
	): Promise<RacResult> {
		const known = await this.credentials.resolveInfobase(connection.id, infobaseId, scope.clusterId);
		const first = await call(known);
		if (first.ok || first.failure.kind !== 'auth') {
			return first;
		}
		const { role } = first.failure;
		if (role === 'cluster' || role === 'agent') {
			return { ok: false, failure: this.rejected(first.failure, role, scope[role] !== undefined) };
		}
		return {
			ok: false,
			failure: this.rejected(first.failure, 'infobase', known !== undefined, infobaseName, !quiet),
		};
	}

	/** Список кластеров сервера администрирования (с SWR-кэшем 60 с). */
	async listClusters(
		connection: ClusterConnection,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ClusterInfo[]>> {
		const key = clustersCacheKey(connection.id);
		return this.snapshotCache.getOrLoad(
			key,
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.scope(connection);
				const res = await this.collect(connection, scope, buildClusterListArgs(scope), toClusterInfo, 'cluster', options);
				if (res.ok) {
					this.snapshotCache.recordTopologyClusters(connection.id, res.value);
				}
				return res;
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/**
	 * Проверяет подключение: найдена ли утилита, отвечает ли сервер
	 * администрирования и принимает ли он администратора кластера.
	 *
	 * Одного `cluster list` мало: список кластеров платформа отдаёт без
	 * аутентификации даже на защищённом кластере, поэтому с неверным паролем
	 * проверка сказала бы «сервер отвечает», а всё остальное потом отказывало бы.
	 * Если администратор задан, проверка дополнительно запрашивает базы первого
	 * кластера — этот вызов уже требует прав.
	 *
	 * Проверку запускают из формы подключения или набора. Администратора кластера
	 * можно передать явно — в форме набора пароль ещё не сохранён. Иначе берётся
	 * набор, привязанный к подключению.
	 *
	 * @param connection - Проверяемое подключение (возможно, ещё не сохранённое)
	 * @param clusterAuth - Явные учётные данные администратора кластера
	 * @returns Найденные кластеры и признак проверки администратора
	 */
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

		const listed = await this.client.run(buildClusterListArgs(scope), {
			platformVersion: connection.platformVersion,
		});
		if (!listed.ok) {
			return { ok: false, failure: listed.failure };
		}
		const clusters = listed.records.map(toClusterInfo);

		const first = clusters[0];
		if (!resolved?.user || !first) {
			return { ok: true, value: { clusters, adminChecked: false } };
		}

		const probe = await this.client.run(
			buildInfobaseListArgs({ ...scope, clusterId: first.id }),
			{ platformVersion: connection.platformVersion }
		);
		if (!probe.ok) {
			return { ok: false, failure: probe.failure };
		}
		return { ok: true, value: { clusters, adminChecked: true } };
	}

	/**
	 * Проверяет учётные данные администратора конкретного кластера.
	 *
	 * Список баз кластера закрыт его администратором, поэтому годится как проба.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param clusterAuth - Проверяемые учётные данные
	 * @returns Итог проверки
	 */
	async checkClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		clusterAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const ep = resolveConnectionEndpoints(connection);
		const result = await this.client.run(
			buildInfobaseListArgs({
				address: racAddress(ep.rasHost, ep.rasPort),
				cluster: clusterAuth,
				clusterId,
			}),
			{ platformVersion: connection.platformVersion }
		);
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Проверяет учётные данные администратора центрального сервера.
	 *
	 * Список администраторов агента закрыт этой ролью, поэтому годится как
	 * проба: на сервере без администраторов вызов проходит с любыми данными —
	 * тогда и доступ открыт любым.
	 *
	 * @param connection - Подключение
	 * @param agentAuth - Проверяемые учётные данные
	 * @returns Итог проверки
	 */
	async checkAgentAdmin(
		connection: ClusterConnection,
		agentAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const ep = resolveConnectionEndpoints(connection);
		const scope: RacScope = {
			address: racAddress(ep.rasHost, ep.rasPort),
			agent: agentAuth,
		};
		const result = await this.client.run(buildAgentAdminListArgs(scope), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Проверяет учётные данные администратора информационной базы.
	 *
	 * Полные сведения базы закрыты её администратором, поэтому чтение — честная
	 * проба. Администратор кластера для области вызова берётся из наборов: без
	 * него платформа не пустит и к базе.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Кластер привязанной базы
	 * @param infobaseId - Идентификатор базы
	 * @param infobaseAuth - Проверяемые учётные данные
	 * @returns Итог проверки
	 */
	async checkInfobaseAdmin(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId: string,
		infobaseAuth: RacCredentials
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(
			buildInfobaseInfoArgs({ ...scope, infobaseId, infobase: infobaseAuth }),
			{ platformVersion: connection.platformVersion }
		);
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Меняет параметры кластера.
	 *
	 * Требует администратора центрального сервера: кластер — объект уровня агента,
	 * и администратор кластера его свойства менять не вправе.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param update - Изменённые параметры
	 * @returns Итог операции
	 */
	async updateCluster(
		connection: ClusterConnection,
		clusterId: string,
		update: ClusterUpdate
	): Promise<ServiceResult<void>> {
		const scope = await this.scope(connection);
		const result = await this.run(connection, buildClusterUpdateArgs({ ...scope, clusterId, update }));
		if (!result.ok) {
			return {
				ok: false,
				failure: this.rejected(result.failure, 'agent', scope.agent !== undefined),
			};
		}
		this.invalidateCluster(connection.id, clusterId);
		return { ok: true, value: undefined };
	}

	/**
	 * Версия агента кластера.
	 *
	 * Аутентификации не требует: пригодна как первичная диагностика связи и как
	 * подсказка, какую версию платформы указывать в подключении.
	 *
	 * @param connection - Подключение
	 * @returns Версия вида 8.5.1.1343
	 */
	async agentVersion(connection: ClusterConnection): Promise<ServiceResult<string>> {
		const scope = await this.scope(connection);
		const result = await this.client.run(buildAgentVersionArgs(scope), {
			platformVersion: connection.platformVersion,
		});
		return result.ok
			? { ok: true, value: result.stdout.trim().split(/\r?\n/)[0] ?? '' }
			: { ok: false, failure: result.failure };
	}

	/**
	 * Меняет параметры рабочего сервера.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param serverId - Идентификатор рабочего сервера
	 * @param update - Изменённые параметры
	 * @returns Итог операции
	 */
	async updateServer(
		connection: ClusterConnection,
		clusterId: string,
		serverId: string,
		update: Record<string, string>
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(buildServerUpdateArgs({ ...scope, serverId, update }), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/** Сведения о соединении. */
	async connectionDetails(
		connection: ClusterConnection,
		clusterId: string,
		connectionId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildConnectionInfoArgs({ ...scope, connectionId }));
	}

	/** Сведения о менеджере кластера. */
	async managerDetails(
		connection: ClusterConnection,
		clusterId: string,
		managerId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildManagerInfoArgs({ ...scope, managerId }));
	}

	/** Список администраторов кластера (с SWR-кэшем 60 с). */
	async listClusterAdmins(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<AdminInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'clusterAdmins'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildClusterAdminListArgs(scope), toAdminInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Список администраторов центрального сервера (с SWR-кэшем 60 с). */
	async listAgentAdmins(
		connection: ClusterConnection,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<AdminInfo[]>> {
		return this.snapshotCache.getOrLoad(
			connectionEntryCacheKey(connection.id, 'agentAdmins'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.scope(connection);
				return this.collect(connection, scope, buildAgentAdminListArgs(scope), toAdminInfo, 'agent', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/**
	 * Заводит администратора кластера.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param registration - Данные администратора
	 * @returns Итог операции
	 */
	async registerClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		registration: AdminRegistration
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(
			buildClusterAdminRegisterArgs({ ...scope, registration }),
			{ platformVersion: connection.platformVersion }
		);
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Удаляет администратора кластера.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param name - Имя администратора
	 * @returns Итог операции
	 */
	async removeClusterAdmin(
		connection: ClusterConnection,
		clusterId: string,
		name: string
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(buildClusterAdminRemoveArgs({ ...scope, name }), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Заводит администратора центрального сервера.
	 *
	 * @param connection - Подключение
	 * @param registration - Данные администратора
	 * @returns Итог операции
	 */
	async registerAgentAdmin(
		connection: ClusterConnection,
		registration: AdminRegistration
	): Promise<ServiceResult<void>> {
		const scope = await this.scope(connection);
		const result = await this.client.run(buildAgentAdminRegisterArgs({ ...scope, registration }), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Удаляет администратора центрального сервера.
	 *
	 * @param connection - Подключение
	 * @param name - Имя администратора
	 * @returns Итог операции
	 */
	async removeAgentAdmin(
		connection: ClusterConnection,
		name: string
	): Promise<ServiceResult<void>> {
		const scope = await this.scope(connection);
		const result = await this.client.run(buildAgentAdminRemoveArgs({ ...scope, name }), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/** Список менеджеров кластера (с SWR-кэшем 60 с). */
	async listManagers(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ManagerInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'managers'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildManagerListArgs(scope), toManagerInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Список рабочих серверов кластера (с SWR-кэшем 60 с). */
	async listServers(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<ServerInfo[]>> {
		return this.snapshotCache.getOrLoad(
			clusterEntryCacheKey(connection.id, clusterId, 'servers'),
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildServerListArgs(scope), toServerInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Список рабочих процессов кластера или одного сервера (с SWR-кэшем 5 с). */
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
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildProcessListArgs({ ...scope, serverId }), toProcessInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Список информационных баз кластера (с SWR-кэшем 60 с). */
	async listInfobases(
		connection: ClusterConnection,
		clusterId: string,
		options: { force?: boolean } = {}
	): Promise<ServiceResult<InfobaseInfo[]>> {
		const key = infobasesCacheKey(connection.id, clusterId);
		return this.snapshotCache.getOrLoad(
			key,
			TOPOLOGY_CACHE_TTL_MS,
			async () => {
				const scope = await this.clusterScope(connection, clusterId);
				const res = await this.collect(connection, scope, buildInfobaseListArgs(scope), toInfobaseInfo, 'cluster', options);
				if (res.ok) {
					this.snapshotCache.recordTopologyInfobases(connection.id, clusterId, res.value);
				}
				return res;
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/**
	 * Читает полные сведения о нескольких информационных базах.
	 *
	 * Устраняет N+1 шторм процессов `rac`:
	 * - по умолчанию пропускает ИБ без разрешённых учётных данных (`onlyWithCredentials: true`);
	 * - кэширует результат каждой ИБ на 60 с;
	 * - читает параллельно через ограниченный пул (`concurrency = 6`) с прогрессивным `onProgress`.
	 */
	async infobaseRecords(
		connection: ClusterConnection,
		clusterId: string,
		infobaseIds: string[],
		options: InfobaseRecordsOptions = {}
	): Promise<Map<string, RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		const records = new Map<string, RacRecord>();
		const onlyWithCreds = options.onlyWithCredentials === true;
		const toFetch: string[] = [];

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
			toFetch.push(id);
		}

		const concurrency = options.concurrency ?? INFOBASE_BATCH;
		await mapParallel(toFetch, concurrency, async (id) => {
			const result = await this.client.run(
				buildInfobaseInfoArgs({
					...scope,
					infobaseId: id,
					infobase: await this.credentials.resolveInfobase(connection.id, id, clusterId),
				}),
				{
					platformVersion: connection.platformVersion,
					...(options.force ? { bypassHealthCache: true } : {}),
				}
			);
			const record = result.ok ? result.records[0] : undefined;
			if (record) {
				this.snapshotCache.set(
					infobaseRecordCacheKey(connection.id, clusterId, id),
					record,
					TOPOLOGY_CACHE_TTL_MS
				);
				records.set(id, record);
				options.onProgress?.(id, record);
			}
		});

		return records;
	}

	/** Список сеансов кластера или одной информационной базы (с SWR-кэшем 5 с). */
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
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildSessionListArgs({ ...scope, infobaseId }), toSessionInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/**
	 * Список соединений кластера, процесса или информационной базы (с SWR-кэшем 5 с).
	 *
	 * Соединения одной базы платформа отдаёт её администратору, если в базе
	 * есть пользователи, поэтому отбор по базе идёт с её набором.
	 */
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
				const scope = await this.clusterScope(connection, clusterId);
				const platformFilters = filter.processId !== undefined && filter.infobaseId !== undefined;
				const args = (infobase?: RacCredentials) =>
					buildConnectionListArgs({
						...scope,
						infobaseId: filter.infobaseId,
						processId: platformFilters ? filter.processId : undefined,
						infobase,
					});
				const result =
					filter.infobaseId === undefined
						? await this.collect(connection, scope, args(), toConnectionInfo, 'cluster', options)
						: toList(
								await this.withInfobaseAuth(
									connection,
									scope,
									filter.infobaseId,
									filter.infobaseName ?? 'информационная база',
									(infobase) => this.run(connection, args(infobase), options)
								),
								toConnectionInfo
							);
				if (!result.ok || platformFilters || filter.processId === undefined) {
					return result;
				}
				return { ok: true, value: result.value.filter((item) => item.processId === filter.processId) };
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Список блокировок кластера или информационной базы (с SWR-кэшем 5 с). */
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
				const scope = await this.clusterScope(connection, clusterId);
				return this.collect(connection, scope, buildLockListArgs({ ...scope, infobaseId }), toLockInfo, 'cluster', options);
			},
			{ force: options.force, shouldCache: (res) => res.ok }
		);
	}

	/** Подробности кластера. */
	async clusterDetails(
		connection: ClusterConnection,
		clusterId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildClusterInfoArgs(scope));
	}

	/** Подробности рабочего сервера. */
	async serverDetails(
		connection: ClusterConnection,
		clusterId: string,
		serverId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildServerInfoArgs({ ...scope, serverId }));
	}

	/** Подробности рабочего процесса. */
	async processDetails(
		connection: ClusterConnection,
		clusterId: string,
		processId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildProcessInfoArgs({ ...scope, processId }));
	}

	/** Подробности сеанса. */
	async sessionDetails(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		return this.single(connection, scope, buildSessionInfoArgs({ ...scope, sessionId }));
	}

	/**
	 * Подробности информационной базы.
	 *
	 * Полная информация закрыта паролем администратора базы, поэтому вызов идёт
	 * через {@link withInfobaseAuth}.
	 *
	 * @param options - `quiet` — не уведомлять об отказе базы
	 */
	async infobaseDetails(
		connection: ClusterConnection,
		clusterId: string,
		infobaseId: string,
		infobaseName: string,
		options: { quiet?: boolean } = {}
	): Promise<ServiceResult<RacRecord>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobaseId,
			infobaseName,
			(infobase) =>
				this.client.run(buildInfobaseInfoArgs({ ...scope, infobaseId, infobase }), {
					platformVersion: connection.platformVersion,
				}),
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

	/** Принудительно завершает сеанс. */
	async terminateSession(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string,
		errorMessage?: string
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(
			buildSessionTerminateArgs({ ...scope, sessionId, errorMessage }),
			{ platformVersion: connection.platformVersion }
		);
		if (result.ok) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/** Параллельно завершает пачку сеансов (Semaphore 6). */
	async terminateSessionsBatch(
		connection: ClusterConnection,
		clusterId: string,
		sessionIds: readonly string[],
		errorMessage?: string,
		concurrency: number = DEFAULT_RAC_CONCURRENCY
	): Promise<BatchActionResult> {
		const scope = await this.clusterScope(connection, clusterId);
		const outcomes = await mapParallel(sessionIds, concurrency, async (sessionId) => {
			const result = await this.client.run(
				buildSessionTerminateArgs({ ...scope, sessionId, errorMessage }),
				{ platformVersion: connection.platformVersion }
			);
			return result.ok ? undefined : `${sessionId}: ${result.failure.message}`;
		});
		const failures = outcomes.filter((msg): msg is string => Boolean(msg));
		const succeeded = sessionIds.length - failures.length;
		if (succeeded > 0) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return { succeeded, failures };
	}

	/** Параллельно разрывает пачку соединений (Semaphore 6). */
	async disconnectConnectionsBatch(
		connection: ClusterConnection,
		clusterId: string,
		items: readonly { connectionId: string; processId: string; infobaseId?: string; infobaseName?: string }[],
		concurrency: number = DEFAULT_RAC_CONCURRENCY
	): Promise<BatchActionResult> {
		const outcomes = await mapParallel(items, concurrency, async (item) => {
			const result = await this.disconnectConnection(connection, clusterId, item);
			return result.ok ? undefined : `${item.connectionId}: ${result.failure.message}`;
		});
		const failures = outcomes.filter((msg): msg is string => Boolean(msg));
		const succeeded = items.length - failures.length;
		if (succeeded > 0) {
			this.invalidateCluster(connection.id, clusterId);
		}
		return { succeeded, failures };
	}

	/**
	 * Прерывает текущий серверный вызов сеанса.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param sessionId - Идентификатор сеанса
	 * @param errorMessage - Сообщение пользователю
	 * @returns Итог операции
	 */
	async interruptSessionCall(
		connection: ClusterConnection,
		clusterId: string,
		sessionId: string,
		errorMessage?: string
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(
			buildSessionInterruptArgs({ ...scope, sessionId, errorMessage }),
			{ platformVersion: connection.platformVersion }
		);
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Выключает рабочий процесс.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param processId - Идентификатор рабочего процесса
	 * @returns Итог операции
	 */
	async turnOffProcess(
		connection: ClusterConnection,
		clusterId: string,
		processId: string
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.client.run(buildProcessTurnOffArgs({ ...scope, processId }), {
			platformVersion: connection.platformVersion,
		});
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/** Разрывает соединение. */
	async disconnectConnection(
		connection: ClusterConnection,
		clusterId: string,
		target: { processId: string; connectionId: string; infobaseId?: string; infobaseName?: string }
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const call = (infobase?: RacCredentials) =>
			this.client.run(
				buildConnectionDisconnectArgs({
					...scope,
					processId: target.processId,
					connectionId: target.connectionId,
					infobase,
				}),
				{ platformVersion: connection.platformVersion }
			);
		const result = target.infobaseId
			? await this.withInfobaseAuth(
					connection,
					scope,
					target.infobaseId,
					target.infobaseName ?? 'информационная база',
					call
				)
			: await call();
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/** Изменяет параметры информационной базы: блокировки сеансов и заданий. */
	async updateInfobase(
		connection: ClusterConnection,
		clusterId: string,
		infobase: { id: string; name: string },
		update: InfobaseUpdate
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobase.id,
			infobase.name,
			(infobaseCredentials) =>
				this.client.run(
					buildInfobaseUpdateArgs({
						...scope,
						infobaseId: infobase.id,
						infobase: infobaseCredentials,
						update,
					}),
					{ platformVersion: connection.platformVersion }
				)
		);
		if (result.ok) {
			this.invalidateInfobase(connection.id, clusterId, infobase.id);
		}
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}

	/**
	 * Удаляет информационную базу из кластера.
	 *
	 * @param connection - Подключение
	 * @param clusterId - Идентификатор кластера
	 * @param infobase - Идентификатор и имя базы
	 * @param mode - Что делать с базой данных на сервере СУБД
	 * @returns Промис, который разрешается итогом операции
	 */
	async dropInfobase(
		connection: ClusterConnection,
		clusterId: string,
		infobase: { id: string; name: string },
		mode: InfobaseDropMode
	): Promise<ServiceResult<void>> {
		const scope = await this.clusterScope(connection, clusterId);
		const result = await this.withInfobaseAuth(
			connection,
			scope,
			infobase.id,
			infobase.name,
			(infobaseCredentials) =>
				this.client.run(
					buildInfobaseDropArgs({
						...scope,
						infobaseId: infobase.id,
						infobase: infobaseCredentials,
						mode,
					}),
					{ platformVersion: connection.platformVersion }
				)
		);
		if (result.ok) {
			this.invalidateInfobase(connection.id, clusterId, infobase.id);
		}
		return result.ok ? { ok: true, value: undefined } : { ok: false, failure: result.failure };
	}
}
