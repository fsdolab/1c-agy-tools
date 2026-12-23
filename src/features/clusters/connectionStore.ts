/**
 * Список подключений к серверам администрирования.
 *
 * Список живёт в глобальном состоянии расширения и помечен как синхронизируемый
 * (`setKeysForSync`), поэтому переезжает между машинами штатной синхронизацией
 * параметров VS Code — без файла в облачной папке и без отдельной настройки.
 *
 * Паролей в списке нет: они живут в защищённом хранилище (см. credentials) и не
 * синхронизируются — это и правильно, доступ к серверу не возят через облако.
 */

import type * as vscode from 'vscode';
import { CONNECTIONS_STATE_KEY, DEFAULT_RAS_PORT, SYNCED_STATE_KEYS } from './constants';
import type { ClusterConnection, RasConnectionMode } from './model';
import { isLocalHost, isSameRagentTarget, resolveConnectionEndpoints } from './rasManager';

/** Глобальное состояние: у него, в отличие от рабочего, есть синхронизация. */
export type SyncedMemento = vscode.Memento & {
	setKeysForSync(keys: readonly string[]): void;
};

/** Данные подключения, вводимые пользователем. */
export interface ConnectionInput {
	name: string;
	host: string;
	port: number;
	platformVersion?: string;
	rasMode?: RasConnectionMode;
	ragentHost?: string;
	ragentPort?: number;
}

/**
 * Разбирает порт сервера администрирования.
 *
 * @param value - Введённое значение
 * @returns Порт или undefined, если значение не похоже на порт
 */
export function parseRasPort(value: string): number | undefined {
	const trimmed = value.trim();
	if (trimmed === '') {
		return DEFAULT_RAS_PORT;
	}
	if (!/^\d{1,5}$/.test(trimmed)) {
		return undefined;
	}
	const port = Number(trimmed);
	return port >= 1 && port <= 65535 ? port : undefined;
}

/**
 * Разбирает адрес сервера администрирования, введённый одной строкой.
 *
 * Администраторы пишут адрес привычным образом — `srv-1c:1545`, `srv-1c` или
 * с указанием протокола. Порт по умолчанию подставляется из платформы.
 *
 * @param value - Введённая строка
 * @returns Хост и порт либо undefined, если строку разобрать не удалось
 */
export function parseRasAddress(value: string): { host: string; port: number } | undefined {
	const trimmed = value.trim().replace(/^\w+:\/\//, '');
	if (trimmed === '') {
		return undefined;
	}
	const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(trimmed);
	if (!match) {
		return undefined;
	}
	const host = match[1];
	const port = match[2] === undefined ? DEFAULT_RAS_PORT : Number(match[2]);
	if (port < 1 || port > 65535) {
		return undefined;
	}
	return { host, port };
}

/**
 * Приводит сохранённую запись к подключению, подставляя умолчания.
 *
 * Состояние переживает обновления расширения и приезжает с другой машины,
 * поэтому неполные записи ожидаемы: запись без хоста пропускается, запись без
 * порта получает порт платформы.
 *
 * @param raw - Сохранённая запись
 * @param index - Номер записи (для имени по умолчанию)
 * @returns Подключение или undefined, если запись бесполезна
 */
export function normalizeStoredConnection(
	raw: Partial<ClusterConnection>,
	index: number
): ClusterConnection | undefined {
	const rawHost = typeof raw.host === 'string' ? raw.host.trim() : '';
	const isLocalProxy = raw.rasMode === 'localProxy';
	const rawRagentHost = typeof raw.ragentHost === 'string' ? raw.ragentHost.trim() : '';
	const host = isLocalProxy ? '127.0.0.1' : rawHost;
	if (!isLocalProxy && host === '') {
		return undefined;
	}
	const ragentHost = rawRagentHost || (isLocalProxy && rawHost && !isLocalHost(rawHost) ? rawHost : '');
	if (isLocalProxy && ragentHost === '' && rawHost === '') {
		return undefined;
	}
	const ragentPort =
		typeof raw.ragentPort === 'number' &&
		Number.isInteger(raw.ragentPort) &&
		raw.ragentPort >= 1 &&
		raw.ragentPort <= 65535
			? raw.ragentPort
			: undefined;
	const port = typeof raw.port === 'number' && raw.port >= 1 && raw.port <= 65535 ? raw.port : DEFAULT_RAS_PORT;
	const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : `connection-${index + 1}`;
	const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : `${host}:${port}`;
	return {
		id,
		name,
		host,
		port,
		platformVersion:
			typeof raw.platformVersion === 'string' && raw.platformVersion.trim() !== ''
				? raw.platformVersion.trim()
				: undefined,
		...(isLocalProxy ? { rasMode: 'localProxy' as const } : {}),
		...(ragentHost ? { ragentHost } : {}),
		...(ragentPort !== undefined ? { ragentPort } : {}),
	};
}

/** Хранилище подключений. */
export class ConnectionStore {
	private items: ClusterConnection[] = [];

	constructor(private readonly state: SyncedMemento) {
		// Список едет между машинами штатной синхронизацией параметров.
		this.state.setKeysForSync(SYNCED_STATE_KEYS);
		this.load();
	}

	/** Перечитывает список из состояния. */
	load(): void {
		const raw = this.state.get<Array<Partial<ClusterConnection>>>(CONNECTIONS_STATE_KEY, []);
		this.items = (Array.isArray(raw) ? raw : [])
			.map((item, index) => normalizeStoredConnection(item ?? {}, index))
			.filter((item): item is ClusterConnection => item !== undefined);
	}

	/** Список подключений в порядке добавления. */
	list(): ClusterConnection[] {
		return [...this.items];
	}

	/** Подключение по идентификатору. */
	get(id: string): ClusterConnection | undefined {
		return this.items.find((item) => item.id === id);
	}

	/** Подключение по адресу `host:port` (без учёта регистра). */
	findByAddress(host: string, port: number): ClusterConnection | undefined {
		const normalizedHost = host.trim().toLowerCase();
		return this.items.find(
			(item) => item.host.trim().toLowerCase() === normalizedHost && item.port === port
		);
	}

	/** Подключение, обслуживающее указанный `ragentHost:ragentPort`. */
	findByRagent(ragentHost: string, ragentPort: number): ClusterConnection | undefined {
		return this.items.find((item) =>
			isSameRagentTarget(resolveConnectionEndpoints(item), { ragentHost, ragentPort })
		);
	}

	/** Множество локальных портов RAS, занятых сохранёнными подключениями. */
	listLocalRasPorts(excludeId?: string): Set<number> {
		const ports = new Set<number>();
		for (const item of this.items) {
			if (excludeId && item.id === excludeId) {
				continue;
			}
			const ep = resolveConnectionEndpoints(item);
			if (ep.isLocalRas) {
				ports.add(ep.rasPort);
			}
		}
		return ports;
	}

	/** Есть ли хотя бы одно подключение. */
	isEmpty(): boolean {
		return this.items.length === 0;
	}

	/**
	 * Добавляет подключение.
	 *
	 * @param input - Данные подключения
	 * @returns Созданное подключение
	 */
	async add(input: ConnectionInput): Promise<ClusterConnection> {
		const isLocalProxy = input.rasMode === 'localProxy';
		const ragentHost = input.ragentHost?.trim() || undefined;
		const ragentPort =
			typeof input.ragentPort === 'number' &&
			Number.isInteger(input.ragentPort) &&
			input.ragentPort >= 1 &&
			input.ragentPort <= 65535
				? input.ragentPort
				: undefined;
		const connection: ClusterConnection = {
			id: this.nextId(),
			name: input.name,
			host: isLocalProxy ? '127.0.0.1' : input.host,
			port: input.port,
			platformVersion: input.platformVersion || undefined,
			...(isLocalProxy ? { rasMode: 'localProxy' as const } : {}),
			...(ragentHost ? { ragentHost } : {}),
			...(ragentPort !== undefined ? { ragentPort } : {}),
		};
		this.items.push(connection);
		await this.save();
		return connection;
	}

	/**
	 * Обновляет подключение.
	 *
	 * @param id - Идентификатор подключения
	 * @param input - Новые данные
	 * @returns Обновлённое подключение или undefined, если его нет
	 */
	async update(id: string, input: ConnectionInput): Promise<ClusterConnection | undefined> {
		const connection = this.get(id);
		if (!connection) {
			return undefined;
		}
		const isLocalProxy = input.rasMode === 'localProxy';
		const ragentHost = input.ragentHost?.trim() || undefined;
		const ragentPort =
			typeof input.ragentPort === 'number' &&
			Number.isInteger(input.ragentPort) &&
			input.ragentPort >= 1 &&
			input.ragentPort <= 65535
				? input.ragentPort
				: undefined;
		connection.name = input.name;
		connection.host = isLocalProxy ? '127.0.0.1' : input.host;
		connection.port = input.port;
		connection.platformVersion = input.platformVersion || undefined;
		if (isLocalProxy) {
			connection.rasMode = 'localProxy';
		} else {
			delete connection.rasMode;
		}
		if (ragentHost) {
			connection.ragentHost = ragentHost;
		} else {
			delete connection.ragentHost;
		}
		if (ragentPort !== undefined) {
			connection.ragentPort = ragentPort;
		} else {
			delete connection.ragentPort;
		}
		await this.save();
		return connection;
	}

	/**
	 * Удаляет подключение.
	 *
	 * @param id - Идентификатор подключения
	 * @returns Удалённое подключение или undefined
	 */
	async remove(id: string): Promise<ClusterConnection | undefined> {
		const index = this.items.findIndex((item) => item.id === id);
		if (index < 0) {
			return undefined;
		}
		const [removed] = this.items.splice(index, 1);
		await this.save();
		return removed;
	}

	/** Записывает список в состояние. */
	private async save(): Promise<void> {
		await this.state.update(CONNECTIONS_STATE_KEY, this.items);
	}

	/**
	 * Подбирает свободный идентификатор.
	 *
	 * Идентификатор попадает в ключ защищённого хранилища, поэтому он не должен
	 * повторяться даже после удаления подключений.
	 *
	 * @returns Идентификатор, которого нет в списке
	 */
	private nextId(): string {
		const used = new Set(this.items.map((item) => item.id));
		let index = this.items.length + 1;
		while (used.has(`connection-${index}`)) {
			index += 1;
		}
		return `connection-${index}`;
	}
}
