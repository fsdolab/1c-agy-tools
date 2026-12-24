/**
 * Чистое ядро «Привязки 2.0» учётных данных кластеров 1С.
 *
 * Чистый Node-модуль без импорта `vscode`.
 * Реализует:
 * - каскадное разрешение набора ИБ: явная привязка ИБ → дефолт кластера → дефолт подключения;
 * - атомарные батч-обновления массовых привязок для Binding Drawer 2.0;
 * - сбор кандидатов привязки из SWR-кэша кластера + подсказок `ibases.v8i`;
 * - безопасный импорт dev-учётки из `.env` (с блокировкой `DEMOAI27-STR` / `SYNC_IB_CONNECTION`).
 */

import { parseServerConnectAddress, type InfobaseEntry } from '../../../shared/runtime/platformLocator';
import {
	assertSafeInfobaseOperation,
	readProjectDotEnvSync,
} from '../../ibases/infobaseLinksStore';
import type { ClusterService } from './clusterService';
import type { ClusterCredentialStore } from '../credentialStore';
import type { ClusterConnection, ClusterInfo, InfobaseInfo } from './clusterDomainModel';
import type { RacCredentials, RacFailure } from './racProtocol';

/** Роль набора: она же его вид. */
export type CredentialRole = 'cluster' | 'agent' | 'infobase';

/** Цвет точки набора в списках: роли различимы издалека. */
export const CREDENTIAL_ROLE_COLORS: Record<CredentialRole, string> = {
	cluster: 'var(--vscode-charts-orange, #d18616)',
	agent: 'var(--vscode-charts-purple, #b180d7)',
	infobase: 'var(--vscode-charts-blue, #3794ff)',
};

/** Набор учётных данных: без пароля. */
export interface CredentialSet {
	id: string;
	name: string;
	user: string;
	kind: CredentialRole;
}

/** Данные набора, которые вводит пользователь. */
export interface CredentialSetInput {
	name: string;
	user: string;
	kind: CredentialRole;
}

/** Явная привязка набора к информационной базе. */
export interface InfobaseBinding {
	connectionId: string;
	clusterId: string;
	infobaseId: string;
	setId: string;
	connectionName: string;
	infobaseName: string;
}

/** Роль набора на уровне подключения: администратор кластера или агента. */
export type ConnectionRole = Exclude<CredentialRole, 'infobase'>;

/** Привязка набора к подключению: выбор в карточке подключения. */
export interface ConnectionBinding {
	connectionId: string;
	role: ConnectionRole;
	setId: string;
}

/** Привязка набора к кластеру. */
export interface ClusterBinding {
	connectionId: string;
	clusterId: string;
	setId: string;
	connectionName: string;
	clusterName: string;
}

/** Почему набор не подошёл. */
export type MissingCredentialsKind =
	| 'clusterMissing'
	| 'clusterRejected'
	| 'agentMissing'
	| 'agentRejected'
	| 'infobaseMissing'
	| 'infobaseRejected';

/** Событие отсутствующих или отклонённых учётных данных. */
export interface MissingCredentialsEvent {
	kind: MissingCredentialsKind;
	infobaseName?: string;
}

/** Собирает короткий текст уведомления об отсутствии или отклонении учётных данных. */
export function missingCredentialsMessage(event: MissingCredentialsEvent): string {
	switch (event.kind) {
		case 'clusterMissing':
			return 'Нет учётных данных администратора кластера';
		case 'clusterRejected':
			return 'Набор администратора кластера не принят';
		case 'agentMissing':
			return 'Нет учётных данных администратора центрального сервера';
		case 'agentRejected':
			return 'Набор администратора центрального сервера не принят';
		case 'infobaseMissing':
			return event.infobaseName
				? `Нет учётных данных для базы «${event.infobaseName}»`
				: 'Нет учётных данных информационной базы';
		case 'infobaseRejected':
			return event.infobaseName
				? `Набор не принят для базы «${event.infobaseName}»`
				: 'Набор информационной базы не принят';
		default: {
			const exhaustive: never = event.kind;
			return exhaustive;
		}
	}
}

function isCredentialRole(value: unknown): value is CredentialRole {
	return value === 'cluster' || value === 'agent' || value === 'infobase';
}

/** Проверяет заполненность набора перед записью. */
export function validateCredentialSetInput(input: Pick<CredentialSetInput, 'name' | 'user'>): string[] {
	const problems: string[] = [];
	if (input.name.trim() === '') {
		problems.push('не задано название');
	}
	if (input.user.trim() === '') {
		problems.push('не задано имя пользователя');
	}
	return problems;
}

/** Приводит сохранённую запись к набору учётных данных. */
export function normalizeStoredSet(raw: Partial<CredentialSet>, index: number): CredentialSet | undefined {
	const name = typeof raw.name === 'string' ? raw.name.trim() : '';
	const user = typeof raw.user === 'string' ? raw.user.trim() : '';
	if (name === '' || user === '' || !isCredentialRole(raw.kind)) {
		return undefined;
	}
	const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : `set-${index + 1}`;
	return { id, name, user, kind: raw.kind };
}

/** Приводит сохранённую привязку к кластеру. */
export function normalizeStoredClusterBinding(raw: Partial<ClusterBinding>): ClusterBinding | undefined {
	const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : '';
	const clusterId = typeof raw.clusterId === 'string' ? raw.clusterId.trim() : '';
	const setId = typeof raw.setId === 'string' ? raw.setId.trim() : '';
	if (connectionId === '' || clusterId === '' || setId === '') {
		return undefined;
	}
	return {
		connectionId,
		clusterId,
		setId,
		connectionName: typeof raw.connectionName === 'string' ? raw.connectionName : '',
		clusterName: typeof raw.clusterName === 'string' ? raw.clusterName : '',
	};
}

/** Приводит сохранённую привязку к подключению. */
export function normalizeStoredConnectionBinding(raw: Partial<ConnectionBinding>): ConnectionBinding | undefined {
	const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : '';
	const setId = typeof raw.setId === 'string' ? raw.setId.trim() : '';
	if (connectionId === '' || setId === '' || (raw.role !== 'cluster' && raw.role !== 'agent')) {
		return undefined;
	}
	return { connectionId, role: raw.role, setId };
}

/** Приводит сохранённую привязку к информационной базе. */
export function normalizeStoredBinding(raw: Partial<InfobaseBinding>): InfobaseBinding | undefined {
	const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : '';
	const infobaseId = typeof raw.infobaseId === 'string' ? raw.infobaseId.trim() : '';
	const setId = typeof raw.setId === 'string' ? raw.setId.trim() : '';
	if (connectionId === '' || infobaseId === '' || setId === '') {
		return undefined;
	}
	return {
		connectionId,
		clusterId: typeof raw.clusterId === 'string' ? raw.clusterId : '',
		infobaseId,
		setId,
		connectionName: typeof raw.connectionName === 'string' ? raw.connectionName : '',
		infobaseName: typeof raw.infobaseName === 'string' ? raw.infobaseName : '',
	};
}

/** Набор ИБ по умолчанию: для кластера (`clusterId` задан) или для всего подключения (`clusterId` пуст). */
export interface DefaultInfobaseBinding {
	connectionId: string;
	clusterId?: string;
	setId: string;
	connectionName?: string;
	clusterName?: string;
}

export type InfobaseBindingSource = 'explicit' | 'clusterDefault' | 'connectionDefault';

export interface ResolvedInfobaseBinding {
	readonly setId: string;
	readonly source: InfobaseBindingSource;
}

export interface BatchInfobaseTarget {
	readonly connectionId: string;
	readonly clusterId: string;
	readonly infobaseId: string;
	readonly connectionName: string;
	readonly infobaseName: string;
}

export interface BatchClusterTarget {
	readonly connectionId: string;
	readonly clusterId: string;
	readonly connectionName: string;
	readonly clusterName: string;
}

export interface BindingCandidateInfobase {
	readonly connectionId: string;
	readonly clusterId: string;
	readonly infobaseId: string;
	readonly infobaseName: string;
	readonly descr: string;
	readonly boundSetId?: string;
	readonly boundSetName?: string;
	readonly boundSource?: InfobaseBindingSource;
	readonly fromV8iHint?: boolean;
}

export interface BindingCandidateCluster {
	readonly connectionId: string;
	readonly clusterId: string;
	readonly clusterName: string;
	readonly host: string;
	readonly port: string;
	readonly boundClusterSetId?: string;
	readonly boundClusterSetName?: string;
	readonly defaultInfobaseSetId?: string;
	readonly defaultInfobaseSetName?: string;
	readonly infobases: BindingCandidateInfobase[];
}

export interface BindingCandidateGroup {
	readonly connectionId: string;
	readonly connectionName: string;
	readonly host: string;
	readonly port: number;
	readonly defaultInfobaseSetId?: string;
	readonly defaultInfobaseSetName?: string;
	readonly clusters: BindingCandidateCluster[];
	readonly v8iHints: string[];
}

export interface EnvInfobaseCredentialCandidate {
	readonly name: string;
	readonly user: string;
	readonly password: string;
	readonly connectionString: string;
	readonly serverHost?: string;
	readonly infobaseRef?: string;
}

/**
 * Возвращает пароль для проверки/применения черновика набора учётных данных:
 * непустой ввод пользователя имеет приоритет, а пустая строка/undefined
 * сохраняет пароль из SecretStorage (соответствует подсказке «сохранён, оставьте пустым»).
 */
export function resolveDraftCredentialPassword(
	draftPassword: string | undefined,
	storedPassword: string | undefined
): string {
	if (typeof draftPassword === 'string' && draftPassword !== '') {
		return draftPassword;
	}
	return storedPassword ?? '';
}

/** Нормализует сохранённую запись дефолтной привязки ИБ. */
export function normalizeStoredDefaultInfobaseBinding(
	raw: Partial<DefaultInfobaseBinding>
): DefaultInfobaseBinding | undefined {
	const connectionId = typeof raw.connectionId === 'string' ? raw.connectionId.trim() : '';
	const setId = typeof raw.setId === 'string' ? raw.setId.trim() : '';
	if (!connectionId || !setId) {
		return undefined;
	}
	const clusterId = typeof raw.clusterId === 'string' && raw.clusterId.trim() !== ''
		? raw.clusterId.trim()
		: undefined;
	return {
		connectionId,
		...(clusterId ? { clusterId } : {}),
		setId,
		...(typeof raw.connectionName === 'string' && raw.connectionName ? { connectionName: raw.connectionName } : {}),
		...(typeof raw.clusterName === 'string' && raw.clusterName ? { clusterName: raw.clusterName } : {}),
	};
}

/** Относится ли отказ к самой информационной базе (а не к кластеру или центральному серверу). */
export function isInfobaseRejection(failure: RacFailure): boolean {
	return failure.kind === 'auth' && failure.role !== 'cluster' && failure.role !== 'agent';
}

export interface InfobaseCredentialsTarget {
	connection: ClusterConnection;
	clusterId: string;
	infobase: { id: string; name: string };
}

export type AccessChoice = { setId: string } | { name: string; user: string; password: string };

export type GrantResult =
	| { ok: true; set: CredentialSet }
	| { ok: false; message: string; rejected: boolean };

/**
 * Проверяет набор учётных данных на указанной ИБ и при успехе привязывает его.
 * Новый набор сохраняется только после успешной проверки.
 */
export async function grantInfobaseCredentials(
	deps: { credentials: ClusterCredentialStore; service: ClusterService },
	target: InfobaseCredentialsTarget,
	choice: AccessChoice
): Promise<GrantResult> {
	const { credentials, service } = deps;
	const { connection, clusterId, infobase } = target;
	const existing = 'setId' in choice ? credentials.get(choice.setId) : undefined;
	let user: string;
	let password: string;
	let name = '';
	if ('setId' in choice) {
		if (!existing) {
			return { ok: false, message: 'Набор не найден', rejected: false };
		}
		user = existing.user;
		password = (await credentials.password(existing.id)) ?? '';
	} else {
		user = choice.user.trim();
		password = choice.password;
		name = choice.name.trim() || user;
		if (user === '') {
			return { ok: false, message: 'Не задано имя пользователя', rejected: false };
		}
	}
	const auth: RacCredentials = { user, password };
	const check = await service.checkInfobaseAdmin(connection, clusterId, infobase.id, auth);
	if (!check.ok) {
		const rejected = isInfobaseRejection(check.failure);
		return {
			ok: false,
			message: rejected ? `База не приняла пользователя «${user}»` : check.failure.message,
			rejected,
		};
	}
	const set = existing ?? (await credentials.add({ name, user, kind: 'infobase' }, password));
	await credentials.bindInfobase({
		connectionId: connection.id,
		clusterId,
		infobaseId: infobase.id,
		setId: set.id,
		connectionName: connection.name,
		infobaseName: infobase.name,
	});
	return { ok: true, set };
}

/**
 * Каскадное разрешение набора администратора ИБ:
 * 1) явная привязка ИБ;
 * 2) набор ИБ по умолчанию для кластера;
 * 3) набор ИБ по умолчанию для подключения.
 */
export function resolveInfobaseSetId(
	connectionId: string,
	clusterId: string | undefined,
	infobaseId: string,
	state: {
		readonly bindings: readonly InfobaseBinding[];
		readonly defaultBindings: readonly DefaultInfobaseBinding[];
		readonly sets: readonly CredentialSet[];
	}
): ResolvedInfobaseBinding | undefined {
	const existingSetIds = new Set(state.sets.map((s) => s.id));

	const explicit = state.bindings.find(
		(b) => b.connectionId === connectionId && b.infobaseId === infobaseId && existingSetIds.has(b.setId)
	);
	if (explicit) {
		return { setId: explicit.setId, source: 'explicit' };
	}

	if (clusterId) {
		const clusterDef = state.defaultBindings.find(
			(b) => b.connectionId === connectionId && b.clusterId === clusterId && existingSetIds.has(b.setId)
		);
		if (clusterDef) {
			return { setId: clusterDef.setId, source: 'clusterDefault' };
		}
	}

	const connDef = state.defaultBindings.find(
		(b) => b.connectionId === connectionId && !b.clusterId && existingSetIds.has(b.setId)
	);
	if (connDef) {
		return { setId: connDef.setId, source: 'connectionDefault' };
	}

	return undefined;
}

/**
 * Атомарно заменяет набор явных привязок ИБ для указанного `setId`.
 * Привязки к тем же ИБ у других наборов перезаписываются (1 ИБ → 1 явный набор).
 */
export function applyBatchInfobaseBindings(
	currentBindings: readonly InfobaseBinding[],
	setId: string,
	desiredTargets: readonly BatchInfobaseTarget[]
): InfobaseBinding[] {
	const desiredKeys = new Set(desiredTargets.map((t) => `${t.connectionId}:${t.infobaseId}`));
	const kept = currentBindings.filter((b) => {
		const key = `${b.connectionId}:${b.infobaseId}`;
		if (desiredKeys.has(key)) {
			return false;
		}
		if (b.setId === setId) {
			return false;
		}
		return true;
	});
	const next: InfobaseBinding[] = desiredTargets.map((t) => ({
		connectionId: t.connectionId,
		clusterId: t.clusterId,
		infobaseId: t.infobaseId,
		setId,
		connectionName: t.connectionName,
		infobaseName: t.infobaseName,
	}));
	return [...kept, ...next];
}

/**
 * Атомарно заменяет набор привязок кластеров для указанного `setId`.
 */
export function applyBatchClusterBindings(
	currentClusterBindings: readonly ClusterBinding[],
	setId: string,
	desiredTargets: readonly BatchClusterTarget[]
): ClusterBinding[] {
	const desiredKeys = new Set(desiredTargets.map((t) => `${t.connectionId}:${t.clusterId}`));
	const kept = currentClusterBindings.filter((b) => {
		const key = `${b.connectionId}:${b.clusterId}`;
		if (desiredKeys.has(key)) {
			return false;
		}
		if (b.setId === setId) {
			return false;
		}
		return true;
	});
	const next: ClusterBinding[] = desiredTargets.map((t) => ({
		connectionId: t.connectionId,
		clusterId: t.clusterId,
		setId,
		connectionName: t.connectionName,
		clusterName: t.clusterName,
	}));
	return [...kept, ...next];
}

/**
 * Строит дерево кандидатов для Binding Drawer 2.0 из SWR-кэша кластеров и подсказок `ibases.v8i`.
 */
export function buildBindingCandidates(params: {
	readonly connections: readonly ClusterConnection[];
	readonly cachedClustersByConn: Record<string, readonly ClusterInfo[]>;
	readonly cachedInfobasesByCluster: Record<string, readonly InfobaseInfo[]>;
	readonly v8iEntries: readonly InfobaseEntry[];
	readonly existingBindings: readonly InfobaseBinding[];
	readonly clusterBindings: readonly ClusterBinding[];
	readonly defaultBindings: readonly DefaultInfobaseBinding[];
	readonly sets: readonly CredentialSet[];
}): BindingCandidateGroup[] {
	const setById = new Map(params.sets.map((s) => [s.id, s]));

	const v8iByHost = new Map<string, string[]>();
	for (const entry of params.v8iEntries) {
		const parsed = parseServerConnectAddress(entry.connect);
		if (!parsed) {
			continue;
		}
		const hostKey = parsed.host.trim().toLowerCase();
		const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(entry.connect);
		const refName = refMatch?.[1]?.trim() || entry.name.trim();
		if (!refName) {
			continue;
		}
		const list = v8iByHost.get(hostKey) ?? [];
		if (!list.includes(refName)) {
			list.push(refName);
			v8iByHost.set(hostKey, list);
		}
	}

	const getV8iHints = (host: string): string[] => {
		const key = host.trim().toLowerCase();
		const direct = v8iByHost.get(key) ?? [];
		if (key === 'localhost') {
			return [...new Set([...direct, ...(v8iByHost.get('127.0.0.1') ?? [])])];
		}
		if (key === '127.0.0.1') {
			return [...new Set([...direct, ...(v8iByHost.get('localhost') ?? [])])];
		}
		return direct;
	};

	return params.connections.map((conn) => {
		const connDefault = params.defaultBindings.find(
			(b) => b.connectionId === conn.id && !b.clusterId
		);
		const connDefaultSet = connDefault ? setById.get(connDefault.setId) : undefined;
		const cachedClusters = params.cachedClustersByConn[conn.id] ?? [];

		const clusters: BindingCandidateCluster[] = cachedClusters.map((cluster) => {
			const clusterKey = `${conn.id}::${cluster.id}`;
			const clusterAdmin = params.clusterBindings.find(
				(b) => b.connectionId === conn.id && b.clusterId === cluster.id
			);
			const clusterAdminSet = clusterAdmin ? setById.get(clusterAdmin.setId) : undefined;
			const clusterDefault = params.defaultBindings.find(
				(b) => b.connectionId === conn.id && b.clusterId === cluster.id
			);
			const clusterDefaultSet = clusterDefault ? setById.get(clusterDefault.setId) : undefined;

			const ibs = params.cachedInfobasesByCluster[clusterKey] ?? [];
			const infobases: BindingCandidateInfobase[] = ibs
				.map((ib) => {
					const resolved = resolveInfobaseSetId(conn.id, cluster.id, ib.id, {
						bindings: params.existingBindings,
						defaultBindings: params.defaultBindings,
						sets: params.sets,
					});
					const boundSet = resolved ? setById.get(resolved.setId) : undefined;
					return {
						connectionId: conn.id,
						clusterId: cluster.id,
						infobaseId: ib.id,
						infobaseName: ib.name,
						descr: ib.descr,
						boundSetId: boundSet?.id,
						boundSetName: boundSet?.name,
						boundSource: resolved?.source,
					};
				})
				.sort((a, b) => a.infobaseName.localeCompare(b.infobaseName, 'ru'));

			return {
				connectionId: conn.id,
				clusterId: cluster.id,
				clusterName: cluster.name || cluster.host,
				host: cluster.host,
				port: cluster.port,
				boundClusterSetId: clusterAdminSet?.id,
				boundClusterSetName: clusterAdminSet?.name,
				defaultInfobaseSetId: clusterDefaultSet?.id,
				defaultInfobaseSetName: clusterDefaultSet?.name,
				infobases,
			};
		});

		return {
			connectionId: conn.id,
			connectionName: conn.name,
			host: conn.host,
			port: conn.port,
			defaultInfobaseSetId: connDefaultSet?.id,
			defaultInfobaseSetName: connDefaultSet?.name,
			clusters,
			v8iHints: [
				...new Set([
					...getV8iHints(conn.host),
					...(conn.ragentHost && conn.ragentHost.trim().toLowerCase() !== conn.host.trim().toLowerCase()
						? getV8iHints(conn.ragentHost)
						: []),
				]),
			].sort((a, b) => a.localeCompare(b, 'ru')),
		};
	});
}

/**
 * Читает кандидата набора учётных данных ИБ из `.env` проекта (`DEV_IB_*`).
 * Строго игнорирует `DEMOAI27-STR` и любые защищённые ИБ (`SYNC_IB_CONNECTION`, `PROTECTED_IB_PATTERNS`).
 */
export function extractEnvInfobaseCredentialCandidate(
	projectRoot: string | undefined,
	env: NodeJS.ProcessEnv = process.env
): EnvInfobaseCredentialCandidate | undefined {
	if (!projectRoot) {
		return undefined;
	}
	const dotEnv = readProjectDotEnvSync(projectRoot, env);
	const conn = dotEnv.get('DEV_IB_CONNECTION')?.trim() || '';
	const user = dotEnv.get('DEV_IB_USER')?.trim() || '';
	const password = dotEnv.get('DEV_IB_PASSWORD') ?? '';
	if (!conn || !user) {
		return undefined;
	}
	try {
		assertSafeInfobaseOperation(conn, projectRoot, env);
	} catch {
		return undefined;
	}
	const parsed = parseServerConnectAddress(conn);
	const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(conn);
	const infobaseRef = refMatch?.[1]?.trim() || undefined;
	const name = infobaseRef ? `${infobaseRef}_${user}` : `DEV_${user}`;
	return {
		name,
		user,
		password,
		connectionString: conn,
		serverHost: parsed?.host,
		infobaseRef,
	};
}
