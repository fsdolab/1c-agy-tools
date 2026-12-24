/**
 * Доменная модель, константы, презентация и табличные представления консоли кластеров 1С.
 *
 * Чистый Node-модуль без импорта `vscode`.
 * Объединяет:
 * - идентификаторы и ключи состояния консоли кластеров;
 * - модели объектов кластера и их парсеры/сортировщики из `RacRecord`;
 * - человекочитаемое форматирование подписей, дат, объёмов и узлов;
 * - колонки, ячейки, сортировку, фильтрацию и CSV-экспорт таблиц активности.
 *
 * @module clusterDomainModel
 */

import { DEFAULT_RAGENT_PORT, resolveConnectionEndpoints, type RasOwnershipStatus } from '../rasManager';
import type { RacRecord } from './racProtocol';

// ============================================================================
// 1. Идентификаторы и константы
// ============================================================================

export const CLUSTERS_VIEW_ID = '1c-agy-tools-admin-clusters';
export const CLUSTERS_COMMAND_PREFIX = '1c-agy-tools.clusters.';
export const DEFAULT_RAS_PORT = 1545;
export const AUTO_REFRESH_CONTEXT_KEY = '1c-agy-tools.clusters.autoRefresh';
export const DEFAULT_RAC_TIMEOUT_MS = 30_000;
export const EMPTY_UUID = '00000000-0000-0000-0000-000000000000';

export const CONNECTIONS_STATE_KEY = '1c-agy-tools.clusters.connections';
export const CREDENTIAL_SETS_STATE_KEY = '1c-agy-tools.clusters.credentialSets';
export const INFOBASE_BINDINGS_STATE_KEY = '1c-agy-tools.clusters.infobaseBindings';
export const CONNECTION_BINDINGS_STATE_KEY = '1c-agy-tools.clusters.connectionBindings';
export const CLUSTER_BINDINGS_STATE_KEY = '1c-agy-tools.clusters.clusterAdminBindings';
export const DEFAULT_INFOBASE_BINDINGS_STATE_KEY = '1c-agy-tools.clusters.defaultInfobaseBindings';

export const SYNCED_STATE_KEYS: readonly string[] = [
	CONNECTIONS_STATE_KEY,
	CREDENTIAL_SETS_STATE_KEY,
	INFOBASE_BINDINGS_STATE_KEY,
	CONNECTION_BINDINGS_STATE_KEY,
	CLUSTER_BINDINGS_STATE_KEY,
	DEFAULT_INFOBASE_BINDINGS_STATE_KEY,
];

// ============================================================================
// 2. Модели объектов кластера и разбор RacRecord
// ============================================================================

export type RasConnectionMode = 'direct' | 'localProxy';

export interface ClusterConnection {
	id: string;
	name: string;
	host: string;
	port: number;
	platformVersion?: string;
	rasMode?: RasConnectionMode;
	ragentHost?: string;
	ragentPort?: number;
}

export interface ClusterInfo {
	id: string;
	name: string;
	host: string;
	port: string;
	record: RacRecord;
}

export interface ServerInfo {
	id: string;
	name: string;
	host: string;
	port: string;
	using: string;
	record: RacRecord;
}

export interface ProcessInfo {
	id: string;
	host: string;
	port: string;
	pid: string;
	running: boolean;
	enabled: boolean;
	connections: string;
	memorySize: string;
	record: RacRecord;
}

export interface ManagerInfo {
	id: string;
	pid: string;
	host: string;
	port: string;
	using: string;
	descr: string;
	record: RacRecord;
}

export interface AdminInfo {
	name: string;
	auth: string;
	osUser: string;
	descr: string;
	record: RacRecord;
}

export interface InfobaseInfo {
	id: string;
	name: string;
	descr: string;
	record: RacRecord;
}

export interface InfobaseState {
	sessionsDeny: boolean;
	scheduledJobsDeny: boolean;
	deniedFrom: string;
	deniedTo: string;
}

export interface SessionInfo {
	id: string;
	number: string;
	userName: string;
	host: string;
	appId: string;
	startedAt: string;
	lastActiveAt: string;
	infobaseId: string;
	connectionId: string;
	processId: string;
	blockedByDbms: boolean;
	blockedByLs: boolean;
	hibernate: boolean;
	record: RacRecord;
}

export interface ConnectionInfo {
	id: string;
	connId: string;
	host: string;
	processId: string;
	infobaseId: string;
	application: string;
	connectedAt: string;
	sessionNumber: string;
	record: RacRecord;
}

export interface LockInfo {
	connectionId: string;
	sessionId: string;
	object: string;
	locked: string;
	descr: string;
	record: RacRecord;
}

function readField(record: RacRecord, key: string): string {
	return record[key] ?? '';
}

export function isRacFlagOn(value: string): boolean {
	const norm = value.trim().toLowerCase();
	return norm === 'yes' || norm === 'on' || norm === 'true' || norm === '1';
}

export function isEmptyRef(id: string): boolean {
	return id === '' || id === EMPTY_UUID;
}

export function toClusterInfo(record: RacRecord): ClusterInfo {
	return {
		id: readField(record, 'cluster'),
		name: readField(record, 'name'),
		host: readField(record, 'host'),
		port: readField(record, 'port'),
		record,
	};
}

export function toServerInfo(record: RacRecord): ServerInfo {
	return {
		id: readField(record, 'server'),
		name: readField(record, 'name'),
		host: readField(record, 'agent-host'),
		port: readField(record, 'agent-port'),
		using: readField(record, 'using'),
		record,
	};
}

export function toProcessInfo(record: RacRecord): ProcessInfo {
	return {
		id: readField(record, 'process'),
		host: readField(record, 'host'),
		port: readField(record, 'port'),
		pid: readField(record, 'pid'),
		running: isRacFlagOn(readField(record, 'running')),
		enabled: isRacFlagOn(readField(record, 'turned-on') || readField(record, 'is-enable')),
		connections: readField(record, 'connections'),
		memorySize: readField(record, 'memory-size'),
		record,
	};
}

export function toManagerInfo(record: RacRecord): ManagerInfo {
	return {
		id: readField(record, 'manager'),
		pid: readField(record, 'pid'),
		host: readField(record, 'host'),
		port: readField(record, 'port'),
		using: readField(record, 'using'),
		descr: readField(record, 'descr'),
		record,
	};
}

export function toAdminInfo(record: RacRecord): AdminInfo {
	return {
		name: readField(record, 'name'),
		auth: readField(record, 'auth'),
		osUser: readField(record, 'os-user'),
		descr: readField(record, 'descr'),
		record,
	};
}

export function toInfobaseInfo(record: RacRecord): InfobaseInfo {
	return {
		id: readField(record, 'infobase'),
		name: readField(record, 'name'),
		descr: readField(record, 'descr'),
		record,
	};
}

export function toInfobaseState(record: RacRecord): InfobaseState {
	return {
		sessionsDeny: isRacFlagOn(readField(record, 'sessions-deny')),
		scheduledJobsDeny: isRacFlagOn(readField(record, 'scheduled-jobs-deny')),
		deniedFrom: readField(record, 'denied-from'),
		deniedTo: readField(record, 'denied-to'),
	};
}

export function toSessionInfo(record: RacRecord): SessionInfo {
	const dbms = readField(record, 'blocked-by-dbms');
	const ls = readField(record, 'blocked-by-ls');
	return {
		id: readField(record, 'session'),
		number: readField(record, 'session-id'),
		userName: readField(record, 'user-name'),
		host: readField(record, 'host'),
		appId: readField(record, 'app-id'),
		startedAt: readField(record, 'started-at'),
		lastActiveAt: readField(record, 'last-active-at'),
		infobaseId: readField(record, 'infobase'),
		connectionId: readField(record, 'connection'),
		processId: readField(record, 'process'),
		blockedByDbms: !isEmptyRef(dbms) && dbms !== '0',
		blockedByLs: !isEmptyRef(ls) && ls !== '0',
		hibernate: isRacFlagOn(readField(record, 'hibernate')),
		record,
	};
}

export function toConnectionInfo(record: RacRecord): ConnectionInfo {
	return {
		id: readField(record, 'connection'),
		connId: readField(record, 'conn-id'),
		host: readField(record, 'host'),
		processId: readField(record, 'process'),
		infobaseId: readField(record, 'infobase'),
		application: readField(record, 'application') || readField(record, 'app-id'),
		connectedAt: readField(record, 'connected-at'),
		sessionNumber: readField(record, 'session-number'),
		record,
	};
}

export function toLockInfo(record: RacRecord): LockInfo {
	return {
		connectionId: readField(record, 'connection'),
		sessionId: readField(record, 'session'),
		object: readField(record, 'object'),
		locked: readField(record, 'locked'),
		descr: readField(record, 'descr'),
		record,
	};
}

export function compareNumeric(a: string, b: string): number {
	const left = Number(a);
	const right = Number(b);
	const leftOk = a.trim() !== '' && Number.isFinite(left);
	const rightOk = b.trim() !== '' && Number.isFinite(right);
	if (leftOk && rightOk) {
		return left - right;
	}
	if (leftOk !== rightOk) {
		return leftOk ? -1 : 1;
	}
	return a.localeCompare(b, 'ru');
}

export function sortInfobases(items: readonly InfobaseInfo[]): InfobaseInfo[] {
	return [...items].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export function sortServers(items: readonly ServerInfo[]): ServerInfo[] {
	return [...items].sort((a, b) => {
		if (a.using !== b.using) {
			return a.using === 'main' ? -1 : b.using === 'main' ? 1 : 0;
		}
		return (a.name || a.host).localeCompare(b.name || b.host, 'ru');
	});
}

export function sortProcesses(items: readonly ProcessInfo[]): ProcessInfo[] {
	return [...items].sort((a, b) => a.host.localeCompare(b.host, 'ru') || compareNumeric(a.port, b.port));
}

export function sortSessions(items: readonly SessionInfo[]): SessionInfo[] {
	return [...items].sort((a, b) => compareNumeric(a.number, b.number));
}

export function sortConnections(items: readonly ConnectionInfo[]): ConnectionInfo[] {
	return [...items].sort((a, b) => compareNumeric(a.connId, b.connId));
}

export function sortAdmins(items: readonly AdminInfo[]): AdminInfo[] {
	return [...items].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export function sortManagers(items: readonly ManagerInfo[]): ManagerInfo[] {
	return [...items].sort((a, b) => {
		if (a.using !== b.using) {
			return a.using === 'main' ? -1 : 1;
		}
		return compareNumeric(a.port, b.port);
	});
}

// ============================================================================
// 3. Презентация узлов и форматирование
// ============================================================================

export interface NodePresentation {
	label: string;
	description?: string;
	tooltip: string[];
}

const APP_TITLES: Readonly<Record<string, string>> = {
	'1CV8': 'Толстый клиент',
	'1CV8C': 'Тонкий клиент',
	WebClient: 'Веб-клиент',
	Designer: 'Конфигуратор',
	SrvrConsole: 'Консоль кластера',
	COMConnection: 'COM-соединение',
	WSConnection: 'Web-сервис',
	HTTPServiceConnection: 'HTTP-сервис',
	BackgroundJob: 'Фоновое задание',
	JobScheduler: 'Планировщик заданий',
	SystemBackgroundJob: 'Системное фоновое задание',
	Debugger: 'Отладчик',
	RAS: 'Сервер администрирования',
	RAC: 'Клиент администрирования',
};

export function appTitle(appId: string): string {
	return APP_TITLES[appId] ?? (appId || 'Неизвестное приложение');
}

export function formatRacDateTime(value: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value.trim());
	if (!match) {
		return value;
	}
	const [, year, month, day, hours, minutes, seconds] = match;
	return `${day}.${month}.${year} ${hours}:${minutes}:${seconds ?? '00'}`;
}

export function formatRacDateTimeShort(value: string): string {
	return formatRacDateTime(value).replace(/(\d{2}:\d{2}):\d{2}$/, '$1');
}

export function formatBytes(value: string): string {
	const bytes = Number(value);
	if (!Number.isFinite(bytes) || value.trim() === '') {
		return value;
	}
	const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
	let size = Math.abs(bytes);
	let unit = 0;
	while (size >= 1024 && unit < units.length - 1) {
		size /= 1024;
		unit += 1;
	}
	const sign = bytes < 0 ? '-' : '';
	const formatted = unit === 0 ? String(Math.round(size)) : size.toFixed(size < 10 ? 1 : 0);
	return `${sign}${formatted} ${units[unit]}`;
}

export function connectionPresentation(
	connection: ClusterConnection,
	rasStatus?: RasOwnershipStatus
): NodePresentation {
	const ep = resolveConnectionEndpoints(connection);
	const address =
		ep.rasMode === 'localProxy'
			? `127.0.0.1:${ep.rasPort} → ${ep.ragentHost}:${ep.ragentPort}`
			: `${ep.rasHost}:${ep.rasPort}`;
	const statusLabel =
		rasStatus === 'owned'
			? 'локальный RAS (запущен расширением)'
			: rasStatus === 'external'
				? 'RAS подключён'
				: undefined;
	const tooltip = [connection.name, `Сервер администрирования: ${ep.rasHost}:${ep.rasPort}`];
	if (ep.rasMode === 'localProxy') {
		tooltip.push(`Режим: локальный RAS-прокси → ${ep.ragentHost}:${ep.ragentPort}`);
	} else if (connection.ragentPort !== undefined && ep.ragentPort !== DEFAULT_RAGENT_PORT) {
		tooltip.push(`Агент сервера (ragent): ${ep.ragentHost}:${ep.ragentPort}`);
	}
	if (statusLabel) {
		tooltip.push(`Статус RAS: ${statusLabel}`);
	}
	if (connection.platformVersion) {
		tooltip.push(`Версия платформы: ${connection.platformVersion}`);
	}
	return {
		label: connection.name,
		description: statusLabel ? `${address} · ${statusLabel}` : address,
		tooltip,
	};
}

export function clusterPresentation(cluster: ClusterInfo): NodePresentation {
	const address = cluster.port ? `${cluster.host}:${cluster.port}` : cluster.host;
	return {
		label: cluster.name || address || 'Кластер',
		description: address,
		tooltip: [cluster.name || 'Кластер', `Центральный сервер: ${address}`, `Идентификатор: ${cluster.id}`],
	};
}

export function serverPresentation(server: ServerInfo): NodePresentation {
	const address = server.port ? `${server.host}:${server.port}` : server.host;
	const role = server.using === 'main' ? 'центральный' : '';
	return {
		label: server.name || address || 'Рабочий сервер',
		description: [address, role].filter(Boolean).join(' · '),
		tooltip: [
			server.name || 'Рабочий сервер',
			`Агент сервера: ${address}`,
			`Использование: ${server.using === 'main' ? 'центральный сервер' : 'обычный сервер'}`,
			`Идентификатор: ${server.id}`,
		],
	};
}

export function processPresentation(proc: ProcessInfo): NodePresentation {
	const address = proc.port ? `${proc.host}:${proc.port}` : proc.host;
	const state = proc.running ? 'работает' : 'остановлен';
	const parts = [`pid ${proc.pid || 'нет данных'}`, state];
	if (proc.connections) {
		parts.push(`соединений: ${proc.connections}`);
	}
	return {
		label: address || 'Рабочий процесс',
		description: parts.join(' · '),
		tooltip: [
			`Рабочий процесс ${address}`,
			`Состояние: ${state}${proc.enabled ? '' : ', выключен администратором'}`,
			`Идентификатор процесса ОС: ${proc.pid || 'нет данных'}`,
			`Памяти занято: ${formatBytes(proc.memorySize)}`,
			`Идентификатор: ${proc.id}`,
		],
	};
}

function formatDeniedPeriod(state: InfobaseState): string {
	const from = formatRacDateTimeShort(state.deniedFrom);
	const to = formatRacDateTimeShort(state.deniedTo);
	if (from && to) {
		return `с ${from} по ${to}`;
	}
	if (from) {
		return `с ${from}`;
	}
	return to ? `по ${to}` : '';
}

export function infobasePresentation(
	infobase: InfobaseInfo,
	state?: InfobaseState,
	credentialSetName?: string
): NodePresentation {
	const marks: string[] = [];
	if (state?.sessionsDeny) {
		marks.push('начало сеансов запрещено');
	}
	if (state?.scheduledJobsDeny) {
		marks.push('регламентные задания запрещены');
	}
	const period = state?.sessionsDeny ? formatDeniedPeriod(state) : '';
	return {
		label: infobase.name || 'Информационная база',
		description: [infobase.descr, period].filter(Boolean).join(' · ') || undefined,
		tooltip: [
			infobase.name || 'Информационная база',
			...(infobase.descr ? [infobase.descr] : []),
			...marks.map((mark) => `Состояние: ${mark}`),
			...(period ? [`Блокировка ${period}`] : []),
			...(credentialSetName ? [`Учётные данные: ${credentialSetName}`] : []),
			`Идентификатор: ${infobase.id}`,
		],
	};
}

export function sessionPresentation(session: SessionInfo): NodePresentation {
	const user = session.userName || 'пользователь не указан';
	const marks: string[] = [];
	if (session.blockedByDbms) {
		marks.push('ждёт блокировку СУБД');
	}
	if (session.blockedByLs) {
		marks.push('ждёт управляемую блокировку');
	}
	if (session.hibernate) {
		marks.push('спящий');
	}
	return {
		label: session.number ? `№ ${session.number} · ${user}` : user,
		description: [appTitle(session.appId), session.host, ...marks].filter(Boolean).join(' · '),
		tooltip: [
			`Сеанс № ${session.number || 'нет данных'}`,
			`Пользователь: ${user}`,
			`Приложение: ${appTitle(session.appId)} (${session.appId || 'нет данных'})`,
			`Компьютер: ${session.host || 'нет данных'}`,
			`Начат: ${formatRacDateTime(session.startedAt) || 'нет данных'}`,
			`Последняя активность: ${formatRacDateTime(session.lastActiveAt) || 'нет данных'}`,
			...marks.map((mark) => `Состояние: ${mark}`),
			`Идентификатор: ${session.id}`,
		],
	};
}

export function connectionInfoPresentation(connection: ConnectionInfo): NodePresentation {
	const application = appTitle(connection.application);
	return {
		label: connection.connId ? `№ ${connection.connId} · ${application}` : application,
		description: [connection.host, formatRacDateTime(connection.connectedAt)].filter(Boolean).join(' · '),
		tooltip: [
			`Соединение № ${connection.connId || 'нет данных'}`,
			`Приложение: ${application} (${connection.application || 'нет данных'})`,
			`Компьютер: ${connection.host || 'нет данных'}`,
			`Установлено: ${formatRacDateTime(connection.connectedAt) || 'нет данных'}`,
			`Сеанс: ${connection.sessionNumber || 'нет данных'}`,
			`Идентификатор: ${connection.id}`,
		],
	};
}

export function adminPresentation(admin: AdminInfo): NodePresentation {
	const ways: string[] = [];
	if (admin.auth.includes('pwd')) {
		ways.push('пароль');
	}
	if (admin.auth.includes('os')) {
		ways.push(admin.osUser ? `ОС: ${admin.osUser}` : 'средства ОС');
	}
	return {
		label: admin.name || 'Администратор',
		description: [admin.descr, ways.join(', ')].filter(Boolean).join(' · '),
		tooltip: [
			admin.name || 'Администратор',
			...(admin.descr ? [admin.descr] : []),
			`Аутентификация: ${ways.join(', ') || 'не указана'}`,
		],
	};
}

export function managerPresentation(manager: ManagerInfo): NodePresentation {
	const isMain = manager.using === 'main';
	return {
		label: manager.descr || `Менеджер ${manager.host}:${manager.port}`,
		description: [`${manager.host}:${manager.port}`, isMain ? 'главный' : undefined]
			.filter(Boolean)
			.join(' · '),
		tooltip: [
			manager.descr || 'Менеджер кластера',
			`Адрес: ${manager.host}:${manager.port}`,
			`Процесс ОС: ${manager.pid || 'нет данных'}`,
			isMain ? 'Главный менеджер кластера' : 'Менеджер сервисов',
		],
	};
}

export function lockPresentation(lock: LockInfo): NodePresentation {
	return {
		label: lock.descr || 'Блокировка',
		description: formatRacDateTime(lock.locked) || undefined,
		tooltip: [
			lock.descr || 'Блокировка',
			`Установлена: ${formatRacDateTime(lock.locked) || 'нет данных'}`,
			`Соединение: ${lock.connectionId || 'нет данных'}`,
			`Сеанс: ${lock.sessionId || 'нет данных'}`,
			`Объект: ${lock.object || 'нет данных'}`,
		],
	};
}

// ============================================================================
// 4. Таблицы активности кластера
// ============================================================================

export type ColumnKind =
	| 'text'
	| 'number'
	| 'bytes'
	| 'millis'
	| 'date'
	| 'app'
	| 'infobase'
	| 'deny';

export interface ActivityColumn {
	key: string;
	title: string;
	kind: ColumnKind;
}

export type ActivityKind = 'infobases' | 'sessions' | 'connections' | 'locks';

export interface ActivityCell {
	text: string;
	sort: string | number;
}

export interface ActivityRow {
	id: string;
	processId: string;
	label: string;
	cells: ActivityCell[];
}

export const SESSION_COLUMNS: ActivityColumn[] = [
	{ key: 'session-id', title: '№', kind: 'number' },
	{ key: 'user-name', title: 'Пользователь', kind: 'text' },
	{ key: 'app-id', title: 'Приложение', kind: 'app' },
	{ key: 'host', title: 'Компьютер', kind: 'text' },
	{ key: 'infobase', title: 'База', kind: 'infobase' },
	{ key: 'started-at', title: 'Начат', kind: 'date' },
	{ key: 'last-active-at', title: 'Активность', kind: 'date' },
	{ key: 'memory-current', title: 'Память, вызов', kind: 'bytes' },
	{ key: 'memory-total', title: 'Память, всего', kind: 'bytes' },
	{ key: 'duration-current', title: 'Тек. вызов', kind: 'millis' },
	{ key: 'duration-all', title: 'Вызовы, время', kind: 'millis' },
	{ key: 'calls-all', title: 'Вызовы', kind: 'number' },
	{ key: 'cpu-time-total', title: 'Процессор', kind: 'millis' },
	{ key: 'dbms-bytes-all', title: 'СУБД, объём', kind: 'bytes' },
	{ key: 'duration-all-dbms', title: 'СУБД, время', kind: 'millis' },
	{ key: 'bytes-all', title: 'Обмен', kind: 'bytes' },
];

export const CONNECTION_COLUMNS: ActivityColumn[] = [
	{ key: 'conn-id', title: '№', kind: 'number' },
	{ key: 'session-number', title: 'Сеанс', kind: 'number' },
	{ key: 'application', title: 'Приложение', kind: 'app' },
	{ key: 'host', title: 'Компьютер', kind: 'text' },
	{ key: 'infobase', title: 'База', kind: 'infobase' },
	{ key: 'connected-at', title: 'Установлено', kind: 'date' },
	{ key: 'blocked-by-ls', title: 'Ждёт блокировку', kind: 'number' },
];

export const INFOBASE_COLUMNS: ActivityColumn[] = [
	{ key: 'name', title: 'Имя', kind: 'text' },
	{ key: 'descr', title: 'Описание', kind: 'text' },
	{ key: 'sessions-deny', title: 'Начало сеансов', kind: 'deny' },
	{ key: 'scheduled-jobs-deny', title: 'Регламентные задания', kind: 'deny' },
	{ key: 'denied-from', title: 'Блокировка с', kind: 'date' },
	{ key: 'denied-to', title: 'Блокировка по', kind: 'date' },
	{ key: 'denied-message', title: 'Сообщение блокировки', kind: 'text' },
	{ key: 'dbms', title: 'СУБД', kind: 'text' },
	{ key: 'db-server', title: 'Сервер баз данных', kind: 'text' },
	{ key: 'db-name', title: 'База данных', kind: 'text' },
];

export const LOCK_COLUMNS: ActivityColumn[] = [
	{ key: 'descr', title: 'Блокировка', kind: 'text' },
	{ key: 'object', title: 'Объект', kind: 'text' },
	{ key: 'locked', title: 'Установлена', kind: 'date' },
];

const ACTIVITY_COLUMN_MAP: Record<ActivityKind, ActivityColumn[]> = {
	infobases: INFOBASE_COLUMNS,
	sessions: SESSION_COLUMNS,
	connections: CONNECTION_COLUMNS,
	locks: LOCK_COLUMNS,
};

export function activityColumns(kind: ActivityKind): ActivityColumn[] {
	const cols = ACTIVITY_COLUMN_MAP[kind];
	if (!cols) {
		throw new Error(`Неизвестный список кластера: ${String(kind)}`);
	}
	return cols;
}

export function formatMillis(value: string): string {
	const millis = Number(value);
	if (!Number.isFinite(millis) || value.trim() === '') {
		return value;
	}
	if (millis === 0) {
		return '';
	}
	if (millis < 1000) {
		return `${millis} мс`;
	}
	const seconds = millis / 1000;
	if (seconds < 60) {
		return `${seconds.toFixed(seconds < 10 ? 1 : 0)} с`;
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return `${minutes} мин ${Math.round(seconds % 60)} с`;
	}
	return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}

export function buildCell(
	column: ActivityColumn,
	record: RacRecord,
	infobaseNames: Record<string, string> = {}
): ActivityCell {
	const raw = record[column.key] ?? '';
	switch (column.kind) {
		case 'number': {
			const num = Number(raw);
			return { text: raw, sort: Number.isFinite(num) ? num : -1 };
		}
		case 'bytes':
			return { text: raw === '' || raw === '0' ? '' : formatBytes(raw), sort: Number(raw) || 0 };
		case 'millis':
			return { text: formatMillis(raw), sort: Number(raw) || 0 };
		case 'date':
			return { text: formatRacDateTime(raw), sort: raw };
		case 'app': {
			const title = appTitle(raw);
			return { text: title, sort: title };
		}
		case 'deny': {
			const denied = isRacFlagOn(raw);
			return { text: denied ? 'запрещено' : '', sort: denied ? 1 : 0 };
		}
		case 'infobase': {
			if (isEmptyRef(raw)) {
				return { text: '', sort: '' };
			}
			const name = infobaseNames[raw] ?? raw;
			return { text: name, sort: name };
		}
		default:
			return { text: raw, sort: raw };
	}
}

function buildActivityRowId(record: RacRecord, kind: ActivityKind): string {
	switch (kind) {
		case 'infobases':
			return record.infobase ?? '';
		case 'sessions':
			return record.session ?? '';
		case 'connections':
			return record.connection ?? '';
		case 'locks':
			return [record.connection, record.session, record.object].filter(Boolean).join(':');
		default:
			throw new Error(`Неизвестный список кластера: ${String(kind)}`);
	}
}

function buildActivityRowLabel(record: RacRecord, kind: ActivityKind): string {
	switch (kind) {
		case 'infobases':
			return `база «${record.name ?? ''}»`;
		case 'sessions': {
			const user = record['user-name'];
			return `сеанс № ${record['session-id'] ?? '?'}${user ? ` (${user})` : ''}`;
		}
		case 'connections': {
			const app = appTitle(record.application ?? '');
			const num = record['conn-id'] ?? '?';
			return app ? `соединение № ${num} (${app})` : `соединение № ${num}`;
		}
		case 'locks':
			return record.descr || 'блокировка';
		default:
			throw new Error(`Неизвестный список кластера: ${String(kind)}`);
	}
}

export function buildActivityRows(
	records: RacRecord[],
	kind: ActivityKind,
	infobaseNames: Record<string, string> = {}
): ActivityRow[] {
	const columns = activityColumns(kind);
	return records.map((record) => ({
		id: buildActivityRowId(record, kind),
		processId: record.process ?? '',
		label: buildActivityRowLabel(record, kind),
		cells: columns.map((col) => buildCell(col, record, infobaseNames)),
	}));
}

export function sortActivityRows(rows: ActivityRow[], index: number, ascending: boolean): ActivityRow[] {
	const sorted = [...rows].sort((a, b) => {
		const left = a.cells[index]?.sort ?? '';
		const right = b.cells[index]?.sort ?? '';
		if (typeof left === 'number' && typeof right === 'number') {
			return left - right;
		}
		return String(left).localeCompare(String(right), 'ru');
	});
	return ascending ? sorted : sorted.reverse();
}

export function filterActivityRows(rows: ActivityRow[], query: string): ActivityRow[] {
	const needle = query.trim().toLowerCase();
	if (!needle) {
		return rows;
	}
	return rows.filter((row) => row.cells.some((cell) => cell.text.toLowerCase().includes(needle)));
}

export function activityRowCountLabel(visible: number, total: number, query: string): string {
	return query.trim() === '' ? String(total) : `${visible} из ${total}`;
}

export function activityCsv(columns: ActivityColumn[], rows: ActivityRow[]): string {
	const escape = (val: string): string => (/[";\n]/.test(val) ? `"${val.replaceAll('"', '""')}"` : val);
	const header = columns.map((c) => escape(c.title)).join(';');
	const body = rows.map((r) => r.cells.map((c) => escape(c.text)).join(';'));
	return [header, ...body].join('\n');
}
