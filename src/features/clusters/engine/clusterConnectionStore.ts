/**
 * Хранилище подключений к серверам администрирования 1С (RAS) в глобальном
 * синхронизируемом состоянии VS Code (`SyncedMemento`).
 *
 * Пароли в этот список не сохраняются — они живут отдельно в `SecretStorage`.
 *
 * @module clusters/engine/clusterConnectionStore
 */

import { isLocalHost, isSameRagentTarget, resolveConnectionEndpoints } from '../rasManager';
import {
	CONNECTIONS_STATE_KEY,
	DEFAULT_RAS_PORT,
	SYNCED_STATE_KEYS,
	type ClusterConnection,
	type RasConnectionMode,
} from './clusterDomainModel';

/** Структурный интерфейс хранилища состояния, совместимый с `vscode.Memento` без зависимости от `vscode`. */
export interface MementoLike {
	keys(): readonly string[];
	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	update(key: string, value: unknown): PromiseLike<void>;
}

/** Глобальное состояние с поддержкой синхронизации настроек между устройствами. */
export interface SyncedMemento extends MementoLike {
	setKeysForSync(keys: readonly string[]): void;
}

/** Входные поля подключения RAS при создании или редактировании записи. */
export interface ConnectionInput {
	name: string;
	host: string;
	port: number;
	platformVersion?: string;
	rasMode?: RasConnectionMode;
	ragentHost?: string;
	ragentPort?: number;
}

function checkPortRange(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** Разбирает строковый порт RAS; пустое значение возвращает стандартный порт 1545. */
export function parseRasPort(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) {
		return DEFAULT_RAS_PORT;
	}
	if (!/^\d{1,5}$/.test(trimmed)) {
		return undefined;
	}
	const port = Number(trimmed);
	return checkPortRange(port) ? port : undefined;
}

/** Разбирает адрес формата `host[:port]` или `[ipv6][:port]` (без схемы протокола). */
export function parseRasAddress(raw: string): { host: string; port: number } | undefined {
	const normalized = raw.trim().replace(/^\w+:\/\//, '');
	if (!normalized) {
		return undefined;
	}
	const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(normalized);
	if (!parts) {
		return undefined;
	}
	const host = parts[1];
	const port = parts[2] === undefined ? DEFAULT_RAS_PORT : Number(parts[2]);
	return checkPortRange(port) ? { host, port } : undefined;
}

/** Приводит сырую запись из Memento к валидному виду `ClusterConnection` или отбрасывает её. */
export function normalizeStoredConnection(
	raw: Partial<ClusterConnection>,
	index: number
): ClusterConnection | undefined {
	const rawHost = typeof raw.host === 'string' ? raw.host.trim() : '';
	const proxyMode = raw.rasMode === 'localProxy';
	const rawRagentHost = typeof raw.ragentHost === 'string' ? raw.ragentHost.trim() : '';
	const host = proxyMode ? '127.0.0.1' : rawHost;
	if (!proxyMode && !host) {
		return undefined;
	}
	const ragentHost = rawRagentHost || (proxyMode && rawHost && !isLocalHost(rawHost) ? rawHost : '');
	if (proxyMode && !ragentHost && !rawHost) {
		return undefined;
	}
	const ragentPort = checkPortRange(raw.ragentPort) ? raw.ragentPort : undefined;
	const port = checkPortRange(raw.port) ? raw.port : DEFAULT_RAS_PORT;
	const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : `connection-${index + 1}`;
	const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : `${host}:${port}`;
	const platformVersion =
		typeof raw.platformVersion === 'string' && raw.platformVersion.trim() !== ''
			? raw.platformVersion.trim()
			: undefined;

	return {
		id,
		name,
		host,
		port,
		platformVersion,
		...(proxyMode ? { rasMode: 'localProxy' as const } : {}),
		...(ragentHost ? { ragentHost } : {}),
		...(ragentPort !== undefined ? { ragentPort } : {}),
	};
}

/** Менеджер сохранённых подключений к RAS. */
export class ConnectionStore {
	private entries: ClusterConnection[] = [];

	constructor(private readonly state: SyncedMemento) {
		this.state.setKeysForSync(SYNCED_STATE_KEYS);
		this.load();
	}

	load(): void {
		const raw = this.state.get<Array<Partial<ClusterConnection>>>(CONNECTIONS_STATE_KEY, []);
		this.entries = (Array.isArray(raw) ? raw : [])
			.map((item, idx) => normalizeStoredConnection(item ?? {}, idx))
			.filter((item): item is ClusterConnection => item !== undefined);
	}

	list(): ClusterConnection[] {
		return [...this.entries];
	}

	get(id: string): ClusterConnection | undefined {
		return this.entries.find((item) => item.id === id);
	}

	findByAddress(host: string, port: number): ClusterConnection | undefined {
		const lowered = host.trim().toLowerCase();
		return this.entries.find(
			(item) => item.host.trim().toLowerCase() === lowered && item.port === port
		);
	}

	findByRagent(ragentHost: string, ragentPort: number): ClusterConnection | undefined {
		return this.entries.find((item) =>
			isSameRagentTarget(resolveConnectionEndpoints(item), { ragentHost, ragentPort })
		);
	}

	listLocalRasPorts(excludeId?: string): Set<number> {
		const ports = new Set<number>();
		for (const item of this.entries) {
			if (excludeId && item.id === excludeId) {
				continue;
			}
			const endpoints = resolveConnectionEndpoints(item);
			if (endpoints.isLocalRas) {
				ports.add(endpoints.rasPort);
			}
		}
		return ports;
	}

	isEmpty(): boolean {
		return this.entries.length === 0;
	}

	async add(input: ConnectionInput): Promise<ClusterConnection> {
		const proxyMode = input.rasMode === 'localProxy';
		const ragentHost = input.ragentHost?.trim() || undefined;
		const ragentPort = checkPortRange(input.ragentPort) ? input.ragentPort : undefined;

		const created: ClusterConnection = {
			id: this.nextId(),
			name: input.name,
			host: proxyMode ? '127.0.0.1' : input.host,
			port: input.port,
			platformVersion: input.platformVersion || undefined,
			...(proxyMode ? { rasMode: 'localProxy' as const } : {}),
			...(ragentHost ? { ragentHost } : {}),
			...(ragentPort !== undefined ? { ragentPort } : {}),
		};
		this.entries.push(created);
		await this.save();
		return created;
	}

	async update(id: string, input: ConnectionInput): Promise<ClusterConnection | undefined> {
		const existing = this.get(id);
		if (!existing) {
			return undefined;
		}
		const proxyMode = input.rasMode === 'localProxy';
		const ragentHost = input.ragentHost?.trim() || undefined;
		const ragentPort = checkPortRange(input.ragentPort) ? input.ragentPort : undefined;

		existing.name = input.name;
		existing.host = proxyMode ? '127.0.0.1' : input.host;
		existing.port = input.port;
		existing.platformVersion = input.platformVersion || undefined;

		if (proxyMode) {
			existing.rasMode = 'localProxy';
		} else {
			delete existing.rasMode;
		}
		if (ragentHost) {
			existing.ragentHost = ragentHost;
		} else {
			delete existing.ragentHost;
		}
		if (ragentPort !== undefined) {
			existing.ragentPort = ragentPort;
		} else {
			delete existing.ragentPort;
		}
		await this.save();
		return existing;
	}

	async remove(id: string): Promise<ClusterConnection | undefined> {
		const idx = this.entries.findIndex((item) => item.id === id);
		if (idx < 0) {
			return undefined;
		}
		const [removed] = this.entries.splice(idx, 1);
		await this.save();
		return removed;
	}

	private async save(): Promise<void> {
		await this.state.update(CONNECTIONS_STATE_KEY, this.entries);
	}

	private nextId(): string {
		const taken = new Set(this.entries.map((item) => item.id));
		let counter = this.entries.length + 1;
		while (taken.has(`connection-${counter}`)) {
			counter += 1;
		}
		return `connection-${counter}`;
	}
}
