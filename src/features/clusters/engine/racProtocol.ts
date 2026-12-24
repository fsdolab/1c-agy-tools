/**
 * Протокол утилиты администрирования кластера 1С (`rac`):
 * - сборка аргументов командной строки;
 * - декодирование вывода (UTF-8 / CP866), разбор блоков `ключ : значение`,
 *   распознавание ошибок аутентификации/соединения/версии и маскирование паролей;
 * - клиент `RacClient` поверх `FastRacTransport` с ленивой привязкой к хосту VS Code
 *   (чистый Node в `.node.ts` тестах и проверка доверия/настроек/журнала в расширении).
 *
 * Модуль не имеет статического импорта `vscode`.
 *
 * @module racProtocol
 */

import { execFile } from 'node:child_process';
import {
	PLATFORM_PATH_SETTING_TITLE,
	platformBinaryFileName,
	platformInstallRoots,
} from '../../../shared/runtime/platformLocator';
import { FastRacTransport, type FastRacTransportOptions } from './clusterTransport';

const DEFAULT_RAC_TIMEOUT_MS = 30_000;
const WORKSPACE_TRUST_MESSAGE = 'Папка не доверенная: запуск программы запрещён.';
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

// ============================================================================
// 1. Сборка аргументов rac
// ============================================================================

/** Учётные данные администратора: кластера, агента или информационной базы. */
export interface RacCredentials {
	/** Имя администратора; пусто — вызов без аутентификации. */
	user?: string;
	/** Пароль администратора. */
	password?: string;
}

/** Общая часть вызова: адрес RAS и администраторы. */
export interface RacScope {
	/** Адрес сервера администрирования, `host:port`. */
	address: string;
	/** Администратор кластера: нужен всему, что внутри кластера. */
	cluster?: RacCredentials;
	/** Администратор центрального сервера: нужен правке самого кластера. */
	agent?: RacCredentials;
}

/** Вызов в пределах одного кластера. */
export interface ClusterScope extends RacScope {
	/** Идентификатор кластера. */
	clusterId: string;
}

/** Изменение параметров информационной базы: блокировки сеансов и заданий. */
export interface InfobaseUpdate {
	sessionsDeny?: boolean;
	scheduledJobsDeny?: boolean;
	deniedMessage?: string;
	permissionCode?: string;
	deniedFrom?: string;
	deniedTo?: string;
	licenseDistribution?: 'allow' | 'deny';
	descr?: string;
	securityProfile?: string;
	safeModeSecurityProfile?: string;
}

/** Судьба базы данных при удалении информационной базы. */
export type InfobaseDropMode = 'keep' | 'drop' | 'clear';

/** Изменение параметров кластера. */
export type ClusterUpdate = Record<string, string>;

/** Новый администратор: пароль обязателен только при парольной аутентификации. */
export interface AdminRegistration {
	name: string;
	password?: string;
	descr?: string;
	auth: 'pwd' | 'os' | 'pwd,os';
	osUser?: string;
}

/** Собирает адрес сервера администрирования `host:port`. */
export function racAddress(host: string, port: number): string {
	return `${host}:${port}`;
}

/** Превращает учётные данные в опции rac. */
export function credentialOptions(
	prefix: 'cluster' | 'agent' | 'infobase',
	credentials?: RacCredentials
): string[] {
	const user = credentials?.user?.trim();
	if (!user) {
		return [];
	}
	return [`--${prefix}-user=${user}`, `--${prefix}-pwd=${credentials?.password ?? ''}`];
}

function buildRacInvocation(
	mode: string,
	subcommand: readonly string[],
	options: readonly string[],
	address: string
): string[] {
	return [address, mode, ...subcommand, ...options];
}

/** Форматирует локальную дату без часового пояса для опций `--denied-from` / `--denied-to`. */
export function formatRacDate(date: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

export function buildClusterListArgs(scope: RacScope): string[] {
	return buildRacInvocation('cluster', ['list'], [], scope.address);
}

export function buildClusterInfoArgs(scope: ClusterScope): string[] {
	return buildRacInvocation('cluster', ['info'], [`--cluster=${scope.clusterId}`], scope.address);
}

export function buildServerListArgs(scope: ClusterScope): string[] {
	return buildRacInvocation(
		'server',
		['list'],
		[`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)],
		scope.address
	);
}

export function buildServerInfoArgs(scope: ClusterScope & { serverId: string }): string[] {
	return buildRacInvocation(
		'server',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--server=${scope.serverId}`,
		],
		scope.address
	);
}

export function buildProcessListArgs(scope: ClusterScope & { serverId?: string }): string[] {
	const opts = [`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)];
	if (scope.serverId) {
		opts.push(`--server=${scope.serverId}`);
	}
	return buildRacInvocation('process', ['list'], opts, scope.address);
}

export function buildProcessInfoArgs(scope: ClusterScope & { processId: string }): string[] {
	return buildRacInvocation(
		'process',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--process=${scope.processId}`,
		],
		scope.address
	);
}

export function buildInfobaseListArgs(scope: ClusterScope): string[] {
	return buildRacInvocation(
		'infobase',
		['summary', 'list'],
		[`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)],
		scope.address
	);
}

export function buildInfobaseInfoArgs(
	scope: ClusterScope & { infobaseId: string; infobase?: RacCredentials }
): string[] {
	return buildRacInvocation(
		'infobase',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--infobase=${scope.infobaseId}`,
			...credentialOptions('infobase', scope.infobase),
		],
		scope.address
	);
}

export function buildInfobaseUpdateArgs(
	scope: ClusterScope & {
		infobaseId: string;
		infobase?: RacCredentials;
		update: InfobaseUpdate;
	}
): string[] {
	const { update } = scope;
	const options: string[] = [
		`--cluster=${scope.clusterId}`,
		...credentialOptions('cluster', scope.cluster),
		`--infobase=${scope.infobaseId}`,
		...credentialOptions('infobase', scope.infobase),
	];
	if (update.sessionsDeny !== undefined) {
		options.push(`--sessions-deny=${update.sessionsDeny ? 'on' : 'off'}`);
	}
	if (update.scheduledJobsDeny !== undefined) {
		options.push(`--scheduled-jobs-deny=${update.scheduledJobsDeny ? 'on' : 'off'}`);
	}
	if (update.deniedMessage !== undefined) {
		options.push(`--denied-message=${update.deniedMessage}`);
	}
	if (update.permissionCode !== undefined) {
		options.push(`--permission-code=${update.permissionCode}`);
	}
	if (update.deniedFrom !== undefined) {
		options.push(`--denied-from=${update.deniedFrom}`);
	}
	if (update.deniedTo !== undefined) {
		options.push(`--denied-to=${update.deniedTo}`);
	}
	if (update.licenseDistribution !== undefined) {
		options.push(`--license-distribution=${update.licenseDistribution}`);
	}
	if (update.descr !== undefined) {
		options.push(`--descr=${update.descr}`);
	}
	if (update.securityProfile !== undefined) {
		options.push(`--security-profile-name=${update.securityProfile}`);
	}
	if (update.safeModeSecurityProfile !== undefined) {
		options.push(`--safe-mode-security-profile-name=${update.safeModeSecurityProfile}`);
	}
	return buildRacInvocation('infobase', ['update'], options, scope.address);
}

export function buildInfobaseDropArgs(
	scope: ClusterScope & {
		infobaseId: string;
		infobase?: RacCredentials;
		mode: InfobaseDropMode;
	}
): string[] {
	const options: string[] = [
		`--cluster=${scope.clusterId}`,
		...credentialOptions('cluster', scope.cluster),
		`--infobase=${scope.infobaseId}`,
		...credentialOptions('infobase', scope.infobase),
	];
	if (scope.mode === 'drop') {
		options.push('--drop-database');
	} else if (scope.mode === 'clear') {
		options.push('--clear-database');
	}
	return buildRacInvocation('infobase', ['drop'], options, scope.address);
}

export function buildSessionListArgs(scope: ClusterScope & { infobaseId?: string }): string[] {
	const opts = [`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)];
	if (scope.infobaseId) {
		opts.push(`--infobase=${scope.infobaseId}`);
	}
	return buildRacInvocation('session', ['list'], opts, scope.address);
}

export function buildSessionInfoArgs(scope: ClusterScope & { sessionId: string }): string[] {
	return buildRacInvocation(
		'session',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--session=${scope.sessionId}`,
		],
		scope.address
	);
}

export function buildSessionTerminateArgs(
	scope: ClusterScope & { sessionId: string; errorMessage?: string }
): string[] {
	const opts = [
		`--cluster=${scope.clusterId}`,
		...credentialOptions('cluster', scope.cluster),
		`--session=${scope.sessionId}`,
	];
	if (scope.errorMessage) {
		opts.push(`--error-message=${scope.errorMessage}`);
	}
	return buildRacInvocation('session', ['terminate'], opts, scope.address);
}

export function buildSessionInterruptArgs(
	scope: ClusterScope & { sessionId: string; errorMessage?: string }
): string[] {
	const opts = [
		`--cluster=${scope.clusterId}`,
		...credentialOptions('cluster', scope.cluster),
		`--session=${scope.sessionId}`,
	];
	if (scope.errorMessage) {
		opts.push(`--error-message=${scope.errorMessage}`);
	}
	return buildRacInvocation('session', ['interrupt-current-server-call'], opts, scope.address);
}

export function buildProcessTurnOffArgs(scope: ClusterScope & { processId: string }): string[] {
	return buildRacInvocation(
		'process',
		['turn-off'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--process=${scope.processId}`,
		],
		scope.address
	);
}

export function buildConnectionListArgs(
	scope: ClusterScope & {
		processId?: string;
		infobaseId?: string;
		infobase?: RacCredentials;
	}
): string[] {
	const opts = [`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)];
	if (scope.processId) {
		opts.push(`--process=${scope.processId}`);
	}
	if (scope.infobaseId) {
		opts.push(`--infobase=${scope.infobaseId}`);
	}
	opts.push(...credentialOptions('infobase', scope.infobase));
	return buildRacInvocation('connection', ['list'], opts, scope.address);
}

export function buildConnectionDisconnectArgs(
	scope: ClusterScope & {
		processId: string;
		connectionId: string;
		infobase?: RacCredentials;
	}
): string[] {
	return buildRacInvocation(
		'connection',
		['disconnect'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--process=${scope.processId}`,
			`--connection=${scope.connectionId}`,
			...credentialOptions('infobase', scope.infobase),
		],
		scope.address
	);
}

export function buildLockListArgs(scope: ClusterScope & { infobaseId?: string }): string[] {
	const opts = [`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)];
	if (scope.infobaseId) {
		opts.push(`--infobase=${scope.infobaseId}`);
	}
	return buildRacInvocation('lock', ['list'], opts, scope.address);
}

export function buildServerUpdateArgs(
	scope: ClusterScope & { serverId: string; update: Record<string, string> }
): string[] {
	return buildRacInvocation(
		'server',
		['update'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--server=${scope.serverId}`,
			...Object.entries(scope.update).map(([k, v]) => `--${k}=${v}`),
		],
		scope.address
	);
}

export function buildConnectionInfoArgs(scope: ClusterScope & { connectionId: string }): string[] {
	return buildRacInvocation(
		'connection',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--connection=${scope.connectionId}`,
		],
		scope.address
	);
}

export function buildManagerInfoArgs(scope: ClusterScope & { managerId: string }): string[] {
	return buildRacInvocation(
		'manager',
		['info'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--manager=${scope.managerId}`,
		],
		scope.address
	);
}

export function buildManagerListArgs(scope: ClusterScope): string[] {
	return buildRacInvocation(
		'manager',
		['list'],
		[`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)],
		scope.address
	);
}

export function buildClusterUpdateArgs(
	scope: RacScope & { clusterId: string; update: ClusterUpdate }
): string[] {
	return buildRacInvocation(
		'cluster',
		['update'],
		[
			`--cluster=${scope.clusterId}`,
			...Object.entries(scope.update).map(([k, v]) => `--${k}=${v}`),
			...credentialOptions('agent', scope.agent),
		],
		scope.address
	);
}

export function buildAgentVersionArgs(scope: RacScope): string[] {
	return buildRacInvocation('agent', ['version'], [], scope.address);
}

export function buildClusterAdminListArgs(scope: ClusterScope): string[] {
	return buildRacInvocation(
		'cluster',
		['admin', 'list'],
		[`--cluster=${scope.clusterId}`, ...credentialOptions('cluster', scope.cluster)],
		scope.address
	);
}

export function buildAgentAdminListArgs(scope: RacScope): string[] {
	return buildRacInvocation('agent', ['admin', 'list'], credentialOptions('agent', scope.agent), scope.address);
}

function buildAdminRegistrationOptions(registration: AdminRegistration): string[] {
	const opts = [`--name=${registration.name}`, `--auth=${registration.auth}`];
	if (registration.password !== undefined) {
		opts.push(`--pwd=${registration.password}`);
	}
	if (registration.descr) {
		opts.push(`--descr=${registration.descr}`);
	}
	if (registration.osUser) {
		opts.push(`--os-user=${registration.osUser}`);
	}
	return opts;
}

export function buildClusterAdminRegisterArgs(
	scope: ClusterScope & { registration: AdminRegistration }
): string[] {
	return buildRacInvocation(
		'cluster',
		['admin', 'register'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			...buildAdminRegistrationOptions(scope.registration),
			...credentialOptions('agent', scope.agent),
		],
		scope.address
	);
}

export function buildClusterAdminRemoveArgs(scope: ClusterScope & { name: string }): string[] {
	return buildRacInvocation(
		'cluster',
		['admin', 'remove'],
		[
			`--cluster=${scope.clusterId}`,
			...credentialOptions('cluster', scope.cluster),
			`--name=${scope.name}`,
		],
		scope.address
	);
}

export function buildAgentAdminRegisterArgs(
	scope: RacScope & { registration: AdminRegistration }
): string[] {
	return buildRacInvocation(
		'agent',
		['admin', 'register'],
		[...buildAdminRegistrationOptions(scope.registration), ...credentialOptions('agent', scope.agent)],
		scope.address
	);
}

export function buildAgentAdminRemoveArgs(scope: RacScope & { name: string }): string[] {
	return buildRacInvocation(
		'agent',
		['admin', 'remove'],
		[`--name=${scope.name}`, ...credentialOptions('agent', scope.agent)],
		scope.address
	);
}

// ============================================================================
// 2. Разбор вывода и диагностика ошибок rac
// ============================================================================

/** Объект кластера как набор полей вывода rac. */
export type RacRecord = Record<string, string>;

/** Категория неудачи вызова rac. */
export type RacFailureKind = 'connection' | 'auth' | 'notFound' | 'version' | 'unknown';

/** Чьи учётные данные отверг сервер. */
export type RacAuthRole = 'cluster' | 'agent' | 'infobase';

/** Разобранная неудача вызова rac. */
export interface RacFailure {
	kind: RacFailureKind;
	role?: RacAuthRole;
	message: string;
	output?: string;
}

const RAC_FIELD_LINE_RE = /^\s*([a-z0-9_.-]+)\s*:(.*)$/;

function decodeCp866Byte(byte: number): string {
	if (byte >= 0x80 && byte <= 0xaf) {
		return String.fromCharCode(0x0410 + (byte - 0x80));
	}
	if (byte >= 0xe0 && byte <= 0xef) {
		return String.fromCharCode(0x0440 + (byte - 0xe0));
	}
	if (byte === 0xf0) {
		return 'Ё';
	}
	if (byte === 0xf1) {
		return 'ё';
	}
	return '?';
}

/** Декодирует вывод rac (UTF-8 с автооткатом в OEM CP866 при наличии U+FFFD). */
export function decodeRacOutput(buffer: Buffer): string {
	const text = buffer.toString('utf8');
	if (!text.includes('\uFFFD')) {
		return text;
	}
	const out: string[] = [];
	for (const byte of buffer) {
		out.push(byte < 0x80 ? String.fromCharCode(byte) : decodeCp866Byte(byte));
	}
	return out.join('');
}

/** Снимает внешние двойные кавычки и восстанавливает удвоенные внутренние кавычки. */
export function unquoteRacValue(value: string): string {
	const trimmed = value.trim();
	if (trimmed.length >= 2 && trimmed[0] === '"' && trimmed[trimmed.length - 1] === '"') {
		return trimmed.slice(1, -1).replaceAll('""', '"');
	}
	return trimmed;
}

/** Разбирает блоки вывода `ключ : значение`, разделённые пустыми строками. */
export function parseRacRecords(output: string): RacRecord[] {
	const result: RacRecord[] = [];
	let current: RacRecord | undefined;

	for (const line of output.split(/\r?\n/)) {
		if (line.trim() === '') {
			if (current) {
				result.push(current);
				current = undefined;
			}
			continue;
		}
		const match = RAC_FIELD_LINE_RE.exec(line);
		if (!match) {
			continue;
		}
		current ??= {};
		current[match[1]] = unquoteRacValue(match[2]);
	}
	if (current) {
		result.push(current);
	}
	return result;
}

/** Разбирает первый объект из вывода rac. */
export function parseRacRecord(output: string): RacRecord | undefined {
	return parseRacRecords(output)[0];
}

/** True, если rac вывел справку вместо выполнения команды. */
export function isRacUsageOutput(output: string): boolean {
	const head = output.slice(0, 400);
	return /Remote Administrative Client Utility/i.test(head) || /^\s*Использование:/m.test(head);
}

const FAILURE_PATTERNS: ReadonlyArray<{ readonly pattern: string; readonly kind: RacFailureKind }> = [
	{ pattern: 'не аутентифицирован', kind: 'auth' },
	{ pattern: 'администратор центрального сервера', kind: 'auth' },
	{ pattern: 'администрирование кластера не разрешено', kind: 'auth' },
	{ pattern: 'администрирование агента кластера не разрешено', kind: 'auth' },
	{ pattern: 'cluster administrator is not authenticated', kind: 'auth' },
	{ pattern: 'central server administrator is not authenticated', kind: 'auth' },
	{ pattern: 'неверное имя или пароль', kind: 'auth' },
	{ pattern: 'идентификация пользователя не выполнена', kind: 'auth' },
	{ pattern: 'administrator name or password', kind: 'auth' },
	{ pattern: 'authentication', kind: 'auth' },
	{ pattern: 'недостаточно прав пользователя', kind: 'auth' },
	{ pattern: 'insufficient user rights', kind: 'auth' },
	{ pattern: 'несовпадение версий', kind: 'version' },
	{ pattern: 'version mismatch', kind: 'version' },
	{ pattern: 'не обнаружен', kind: 'notFound' },
	{ pattern: 'не найден', kind: 'notFound' },
	{ pattern: 'not found', kind: 'notFound' },
	{ pattern: 'ошибка соединения', kind: 'connection' },
	{ pattern: 'connection to server', kind: 'connection' },
	{ pattern: 'connection refused', kind: 'connection' },
	{ pattern: 'econnrefused', kind: 'connection' },
	{ pattern: 'сервер администрирования', kind: 'connection' },
	{ pattern: 'timed out', kind: 'connection' },
	{ pattern: 'операция превысила', kind: 'connection' },
];

const AUTH_ROLE_PATTERNS: ReadonlyArray<{ readonly pattern: string; readonly role: RacAuthRole }> = [
	{ pattern: 'центрального сервера', role: 'agent' },
	{ pattern: 'агента кластера', role: 'agent' },
	{ pattern: 'central server administrator', role: 'agent' },
	{ pattern: 'cluster agent', role: 'agent' },
	{ pattern: 'администратор кластера', role: 'cluster' },
	{ pattern: 'администрирование кластера', role: 'cluster' },
	{ pattern: 'cluster administrator', role: 'cluster' },
	{ pattern: 'информационн', role: 'infobase' },
	{ pattern: 'infobase', role: 'infobase' },
	{ pattern: 'пользовател', role: 'infobase' },
];

const FAILURE_DEFAULT_MESSAGES: Record<RacFailureKind, string | undefined> = {
	connection: 'Сервер администрирования не отвечает: проверьте адрес, порт и что ras запущен',
	auth: 'Администратор не принят: откройте учётные данные',
	notFound: 'Объект не найден: обновите дерево',
	version: 'Версия rac не совпадает с версией сервера: укажите версию платформы в подключении',
	unknown: undefined,
};

const ROLE_AUTH_MESSAGES: Record<RacAuthRole, string> = {
	cluster: 'Администратор кластера не принят: откройте учётные данные',
	agent: 'Администратор центрального сервера не принят: откройте учётные данные',
	infobase: 'Администратор информационной базы не принят: откройте учётные данные',
};

/** Приписывает отказ по аутентификации роли, чьи учётные данные передавал вызов. */
export function attributeAuthFailure(failure: RacFailure, role: RacAuthRole): RacFailure {
	if (failure.kind !== 'auth') {
		return failure;
	}
	return { ...failure, role, message: ROLE_AUTH_MESSAGES[role] };
}

/** Классифицирует неудачу вызова rac по stdout и stderr. */
export function describeRacFailure(exitCode: number, stdout: string, stderr: string): RacFailure {
	const lines = [stderr, stdout]
		.join('\n')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const output = lines.join('\n');
	const lower = output.toLowerCase();

	const kind = FAILURE_PATTERNS.find((entry) => lower.includes(entry.pattern))?.kind ?? 'unknown';
	const role = kind === 'auth' ? AUTH_ROLE_PATTERNS.find((entry) => lower.includes(entry.pattern))?.role : undefined;
	const message =
		(role ? ROLE_AUTH_MESSAGES[role] : FAILURE_DEFAULT_MESSAGES[kind]) ??
		lines[0] ??
		`Утилита rac завершилась с кодом ${exitCode}`;

	return {
		kind,
		...(role ? { role } : {}),
		message,
		output: output || undefined,
	};
}

/** Скрывает значения парольных опций в аргументах для безопасного логирования. */
export function maskRacSecrets(args: string[]): string[] {
	return args.map((arg) => arg.replace(/^(--[a-z-]*pwd)=.*/i, '$1=***'));
}

/** Формирует строку запуска rac для журнала без паролей. */
export function formatRacCommandForLog(binary: string, args: string[]): string {
	return [binary, ...maskRacSecrets(args)].join(' ');
}

// ============================================================================
// 3. Клиент запуска процесса rac
// ============================================================================

/** Результат вызова rac. */
export type RacResult =
	| { ok: true; records: RacRecord[]; stdout: string }
	| { ok: false; failure: RacFailure };

/** Параметры одного вызова rac. */
export interface RacRunOptions {
	platformVersion?: string;
	bypassHealthCache?: boolean;
}

/** Логгер, используемый клиентом rac. */
export interface RacClientLogger {
	error(message: string): void;
	debug(message: string): void;
	info(message: string): void;
	warn(message: string): void;
}

/** Параметры конструктора {@link RacClient} (все опциональны; 0 аргументов работает и в VS Code, и в Node). */
export interface RacClientOptions extends FastRacTransportOptions {
	readonly isUntrusted?: (actionLabel: string) => boolean;
	readonly getPlatformRoots?: () => string[];
	readonly getTimeoutMs?: () => number;
	readonly logger?: RacClientLogger;
}

interface ResolvedHostRuntime {
	isUntrusted: (actionLabel: string) => boolean;
	untrustedMessage: string;
	getPlatformRoots: () => string[];
	getTimeoutMs: () => number;
	log: RacClientLogger;
}

const NOOP_RAC_LOGGER: RacClientLogger = {
	error: () => undefined,
	debug: () => undefined,
	info: () => undefined,
	warn: () => undefined,
};

function resolveHostRuntime(overrides: RacClientOptions): ResolvedHostRuntime {
	let isUntrusted = overrides.isUntrusted;
	let untrustedMessage = WORKSPACE_TRUST_MESSAGE;
	let getPlatformRoots = overrides.getPlatformRoots;
	let getTimeoutMs = overrides.getTimeoutMs;
	let log = overrides.logger;

	if (!isUntrusted || !getPlatformRoots || !getTimeoutMs || !log) {
		try {
			// Ленивая загрузка VS Code-адаптеров: в чистом Node `require('vscode')` бросает
			// MODULE_NOT_FOUND до обращения к модулям, импортирующим `vscode`.
			require('vscode');
			if (!isUntrusted) {
				const adapter = require('../../../shared/workspace/projectContextAdapter') as typeof import('../../../shared/workspace/projectContextAdapter');
				isUntrusted = adapter.untrustedWorkspaceBlocks;
				untrustedMessage = adapter.WORKSPACE_TRUST_REQUIRED;
			}
			if (!getPlatformRoots) {
				const cfg = require('../../../shared/runtime/platformConfig') as typeof import('../../../shared/runtime/platformConfig');
				getPlatformRoots = cfg.projectPlatformRoots;
			}
			if (!getTimeoutMs) {
				const helpers = require('../clustersHostHelpers') as typeof import('../clustersHostHelpers');
				getTimeoutMs = () => helpers.readClustersSettings().timeoutMs || DEFAULT_RAC_TIMEOUT_MS;
			}
			if (!log) {
				const structured = require('../../../shared/runtime/structuredLogger') as typeof import('../../../shared/runtime/structuredLogger');
				log = structured.logger.scope('clusters');
			}
		} catch {
			// Вне среды VS Code используем чистые Node-реализации по умолчанию
		}
	}

	return {
		isUntrusted: isUntrusted ?? (() => false),
		untrustedMessage,
		getPlatformRoots: getPlatformRoots ?? (() => platformInstallRoots()),
		getTimeoutMs: getTimeoutMs ?? (() => DEFAULT_RAC_TIMEOUT_MS),
		log: log ?? NOOP_RAC_LOGGER,
	};
}

function formatBinaryMissingMessage(roots: readonly string[]): string {
	const fileName = platformBinaryFileName('rac', process.platform);
	const bases = roots.length > 0 ? roots.join(', ') : 'каталоги установки не определены';
	return (
		`Утилита ${fileName} не найдена. Проверены каталоги: ${bases}. ` +
		`Укажите каталог установки платформы в настройке ${PLATFORM_PATH_SETTING_TITLE}.`
	);
}

/** Клиент утилиты rac поверх {@link FastRacTransport}. */
export class RacClient {
	private readonly transport: FastRacTransport;
	private readonly clientOptions: RacClientOptions;

	constructor(options: RacClientOptions = {}) {
		this.clientOptions = options;
		this.transport = new FastRacTransport(options);
	}

	/** Сбрасывает кэш недоступности для указанного хоста/порта. */
	invalidateHostHealth(host?: string, port?: number): void {
		this.transport.invalidateHostHealth(host, port);
	}

	/** Возвращает true, если `host:port` недавно не прошёл TCP pre-flight. */
	isMarkedUnreachable(host: string, port: number): boolean {
		return this.transport.isMarkedUnreachable(host, port);
	}

	/** Выполняет вызов rac, возвращая разобранный результат или ошибку без выброса исключений. */
	async run(args: string[], options: RacRunOptions = {}): Promise<RacResult> {
		const runtime = resolveHostRuntime(this.clientOptions);
		if (runtime.isUntrusted(`rac ${args[0] ?? ''}`.trim())) {
			return { ok: false, failure: { kind: 'unknown', message: runtime.untrustedMessage } };
		}

		const roots = runtime.getPlatformRoots();
		const timeoutMs = runtime.getTimeoutMs() || DEFAULT_RAC_TIMEOUT_MS;
		const startedAt = Date.now();

		return this.transport.run({
			args,
			roots,
			requestedVersion: options.platformVersion,
			timeoutMs,
			bypassHealthCache: options.bypassHealthCache,
			onBinaryNotFound: () => {
				const message = formatBinaryMissingMessage(roots);
				runtime.log.error(message);
				return { kind: 'notFound', message };
			},
			execute: async (request) => {
				const maskedCmd = formatRacCommandForLog(request.binary, [...request.args]);
				runtime.log.debug(`старт: ${maskedCmd}`);
				const outcome = await this.spawnRacProcess(request.binary, [...request.args], request.timeoutMs);
				const elapsed = Date.now() - startedAt;
				if (outcome.ok) {
					runtime.log.info(`${maskedCmd} — готово за ${elapsed} мс, объектов: ${outcome.records.length}`);
				} else {
					runtime.log.warn(
						`${maskedCmd} — неудача за ${elapsed} мс: ${outcome.failure.output ?? outcome.failure.message}`
					);
				}
				return outcome;
			},
		});
	}

	private spawnRacProcess(binary: string, args: string[], timeoutMs: number): Promise<RacResult> {
		return new Promise<RacResult>((resolve) => {
			execFile(
				binary,
				args,
				{ encoding: 'buffer', timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
				(error, stdoutBuffer, stderrBuffer) => {
					const stdout = decodeRacOutput(stdoutBuffer);
					const stderr = decodeRacOutput(stderrBuffer);

					if (!error) {
						if (isRacUsageOutput(stdout)) {
							resolve({
								ok: false,
								failure: {
									kind: 'version',
									message:
										'Утилита rac не знает такой команды: возможно, действие появилось в более новой версии платформы',
									output: stdout,
								},
							});
							return;
						}
						resolve({ ok: true, records: parseRacRecords(stdout), stdout });
						return;
					}

					const execErr = error as NodeJS.ErrnoException & { killed?: boolean };
					if (execErr.code === 'ENOENT') {
						resolve({
							ok: false,
							failure: {
								kind: 'notFound',
								message: 'Утилита rac не найдена: укажите каталог установки платформы в настройках',
								output: `Не удалось запустить ${binary}: файл не найден`,
							},
						});
						return;
					}
					if (execErr.killed === true) {
						resolve({
							ok: false,
							failure: {
								kind: 'connection',
								message: `Сервер не ответил за ${Math.round(timeoutMs / 1000)} с: проверьте адрес или увеличьте таймаут`,
							},
						});
						return;
					}

					const exitCode = typeof execErr.code === 'number' ? execErr.code : -1;
					resolve({ ok: false, failure: describeRacFailure(exitCode, stdout, stderr) });
				}
			);
		});
	}
}
