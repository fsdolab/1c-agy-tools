/**
 * Хранилище наборов учётных данных и уведомления об отсутствующих/отклонённых правах.
 *
 * Пароли хранятся в `vscode.SecretStorage` и никогда не синхронизируются;
 * метаданные наборов и привязки хранятся в глобальном `SyncedMemento`.
 *
 * @module credentialStore
 */

import * as vscode from 'vscode';
import type { SyncedMemento } from './engine/clusterConnectionStore';
import {
	applyBatchClusterBindings,
	applyBatchInfobaseBindings,
	CREDENTIAL_ROLE_COLORS,
	missingCredentialsMessage,
	normalizeStoredBinding,
	normalizeStoredClusterBinding,
	normalizeStoredConnectionBinding,
	normalizeStoredDefaultInfobaseBinding,
	normalizeStoredSet,
	resolveInfobaseSetId,
	validateCredentialSetInput,
	type BatchClusterTarget,
	type BatchInfobaseTarget,
	type ClusterBinding,
	type ConnectionBinding,
	type ConnectionRole,
	type CredentialRole,
	type CredentialSet,
	type CredentialSetInput,
	type DefaultInfobaseBinding,
	type InfobaseBinding,
	type InfobaseBindingSource,
	type MissingCredentialsEvent,
} from './engine/clusterCredentialsCore';
import {
	CLUSTER_BINDINGS_STATE_KEY,
	CONNECTION_BINDINGS_STATE_KEY,
	CREDENTIAL_SETS_STATE_KEY,
	DEFAULT_INFOBASE_BINDINGS_STATE_KEY,
	INFOBASE_BINDINGS_STATE_KEY,
	SYNCED_STATE_KEYS,
} from './engine/clusterDomainModel';
import type { RacCredentials } from './engine/racProtocol';

export {
	CREDENTIAL_ROLE_COLORS,
	missingCredentialsMessage,
	normalizeStoredBinding,
	normalizeStoredClusterBinding,
	normalizeStoredConnectionBinding,
	normalizeStoredSet,
	validateCredentialSetInput,
	type BatchClusterTarget,
	type BatchInfobaseTarget,
	type ClusterBinding,
	type ConnectionBinding,
	type ConnectionRole,
	type CredentialRole,
	type CredentialSet,
	type CredentialSetInput,
	type DefaultInfobaseBinding,
	type InfobaseBinding,
	type InfobaseBindingSource,
	type MissingCredentialsEvent,
};

const SECRET_PREFIX = '1c-agy-tools.clusters.sets.';
const NOTIFY_OPEN_LABEL = 'Открыть';
const NOTIFY_COOLDOWN_MS = 45_000;

function secretKeyFor(setId: string): string {
	return `${SECRET_PREFIX}${setId}.pwd`;
}

function infobaseKey(connectionId: string, infobaseId: string): string {
	return `${connectionId}:${infobaseId}`;
}

/**
 * Создаёт обработчик уведомлений об отсутствующих/отклонённых учётных данных с анти-спам задержкой.
 */
export function createCredentialsNotifier(
	openForm: (event: MissingCredentialsEvent) => void
): (event: MissingCredentialsEvent) => void {
	const lastNotifiedAt = new Map<string, number>();
	return (event) => {
		const cacheKey = `${event.kind}:${event.infobaseName ?? ''}`;
		const now = Date.now();
		if ((lastNotifiedAt.get(cacheKey) ?? 0) + NOTIFY_COOLDOWN_MS > now) {
			return;
		}
		lastNotifiedAt.set(cacheKey, now);
		void vscode.window
			.showInformationMessage(missingCredentialsMessage(event), NOTIFY_OPEN_LABEL)
			.then((choice) => {
				if (choice === NOTIFY_OPEN_LABEL) {
					openForm(event);
				}
			});
	};
}

/** Хранилище наборов учётных данных (Memento + SecretStorage). */
export class ClusterCredentialStore {
	private sets: CredentialSet[] = [];
	private bindings: InfobaseBinding[] = [];
	private connectionBindings: ConnectionBinding[] = [];
	private clusterBindings: ClusterBinding[] = [];
	private defaultInfobaseBindings: DefaultInfobaseBinding[] = [];

	constructor(
		private readonly state: SyncedMemento,
		private readonly secrets: vscode.SecretStorage
	) {
		this.state.setKeysForSync(SYNCED_STATE_KEYS);
		this.load();
	}

	load(): void {
		const rawSets = this.state.get<Array<Partial<CredentialSet>>>(CREDENTIAL_SETS_STATE_KEY, []);
		this.sets = (Array.isArray(rawSets) ? rawSets : [])
			.map((item, idx) => normalizeStoredSet(item ?? {}, idx))
			.filter((item): item is CredentialSet => item !== undefined);

		const rawBindings = this.state.get<Array<Partial<InfobaseBinding>>>(INFOBASE_BINDINGS_STATE_KEY, []);
		this.bindings = (Array.isArray(rawBindings) ? rawBindings : [])
			.map((item) => normalizeStoredBinding(item ?? {}))
			.filter((item): item is InfobaseBinding => item !== undefined);

		const rawConnBindings = this.state.get<Array<Partial<ConnectionBinding>>>(
			CONNECTION_BINDINGS_STATE_KEY,
			[]
		);
		this.connectionBindings = (Array.isArray(rawConnBindings) ? rawConnBindings : [])
			.map((item) => normalizeStoredConnectionBinding(item ?? {}))
			.filter((item): item is ConnectionBinding => item !== undefined);

		const rawClusterBindings = this.state.get<Array<Partial<ClusterBinding>>>(
			CLUSTER_BINDINGS_STATE_KEY,
			[]
		);
		this.clusterBindings = (Array.isArray(rawClusterBindings) ? rawClusterBindings : [])
			.map((item) => normalizeStoredClusterBinding(item ?? {}))
			.filter((item): item is ClusterBinding => item !== undefined);

		const rawDefaults = this.state.get<Array<Partial<DefaultInfobaseBinding>>>(
			DEFAULT_INFOBASE_BINDINGS_STATE_KEY,
			[]
		);
		this.defaultInfobaseBindings = (Array.isArray(rawDefaults) ? rawDefaults : [])
			.map((item) => normalizeStoredDefaultInfobaseBinding(item ?? {}))
			.filter((item): item is DefaultInfobaseBinding => item !== undefined);
	}

	list(kind?: CredentialRole): CredentialSet[] {
		return this.sets.filter((s) => kind === undefined || s.kind === kind).map((s) => ({ ...s }));
	}

	get(id: string): CredentialSet | undefined {
		const found = this.sets.find((s) => s.id === id);
		return found ? { ...found } : undefined;
	}

	async add(input: CredentialSetInput, password: string): Promise<CredentialSet> {
		const created: CredentialSet = {
			id: this.allocateId(),
			name: input.name.trim(),
			user: input.user.trim(),
			kind: input.kind,
		};
		this.sets.push(created);
		await this.setPassword(created.id, password);
		await this.persistSets();
		return { ...created };
	}

	async update(id: string, input: CredentialSetInput, password?: string): Promise<CredentialSet | undefined> {
		const existing = this.sets.find((s) => s.id === id);
		if (!existing) {
			return undefined;
		}
		existing.name = input.name.trim();
		existing.user = input.user.trim();
		existing.kind = input.kind;
		// Непустой пароль обновляет SecretStorage; пустая строка сохраняет прежний пароль.
		if (password !== undefined && password !== '') {
			await this.setPassword(id, password);
		}
		await this.persistSets();
		return this.get(id);
	}

	async remove(id: string): Promise<void> {
		this.sets = this.sets.filter((s) => s.id !== id);
		this.bindings = this.bindings.filter((b) => b.setId !== id);
		this.connectionBindings = this.connectionBindings.filter((b) => b.setId !== id);
		this.clusterBindings = this.clusterBindings.filter((b) => b.setId !== id);
		this.defaultInfobaseBindings = this.defaultInfobaseBindings.filter((b) => b.setId !== id);
		await this.secrets.delete(secretKeyFor(id));
		await this.persistSets();
		await this.persistBindings();
		await this.persistConnectionBindings();
		await this.persistClusterBindings();
		await this.persistDefaultBindings();
	}

	async password(setId: string): Promise<string | undefined> {
		return this.secrets.get(secretKeyFor(setId));
	}

	async setPassword(setId: string, password: string): Promise<void> {
		const key = secretKeyFor(setId);
		if (password === '') {
			await this.secrets.delete(key);
			return;
		}
		await this.secrets.store(key, password);
	}

	async resolveRole(role: ConnectionRole, connectionId: string): Promise<RacCredentials | undefined> {
		const set = this.boundConnectionSet(connectionId, role);
		return set ? this.toRacCredentials(set) : undefined;
	}

	boundConnectionSet(connectionId: string, role: ConnectionRole): CredentialSet | undefined {
		const match = this.connectionBindings.find((b) => b.connectionId === connectionId && b.role === role);
		return match ? this.get(match.setId) : undefined;
	}

	hasRoleFor(role: ConnectionRole, connectionId: string): boolean {
		return this.boundConnectionSet(connectionId, role) !== undefined;
	}

	listConnectionBindings(): ConnectionBinding[] {
		return this.connectionBindings.map((b) => ({ ...b }));
	}

	async bindConnectionRole(connectionId: string, role: ConnectionRole, setId?: string): Promise<void> {
		this.connectionBindings = this.connectionBindings.filter(
			(b) => !(b.connectionId === connectionId && b.role === role)
		);
		if (setId !== undefined && setId !== '' && this.get(setId)) {
			this.connectionBindings.push({ connectionId, role, setId });
		}
		await this.persistConnectionBindings();
	}

	listClusterBindings(): ClusterBinding[] {
		return this.clusterBindings.map((b) => ({ ...b }));
	}

	clusterBindingsForSet(setId: string): ClusterBinding[] {
		return this.clusterBindings.filter((b) => b.setId === setId).map((b) => ({ ...b }));
	}

	boundClusterSet(connectionId: string, clusterId: string): CredentialSet | undefined {
		const match = this.clusterBindings.find(
			(b) => b.connectionId === connectionId && b.clusterId === clusterId
		);
		return match ? this.get(match.setId) : undefined;
	}

	async bindCluster(binding: ClusterBinding): Promise<void> {
		this.clusterBindings = this.clusterBindings.filter(
			(b) => !(b.connectionId === binding.connectionId && b.clusterId === binding.clusterId)
		);
		this.clusterBindings.push({ ...binding });
		await this.persistClusterBindings();
	}

	async unbindCluster(connectionId: string, clusterId: string): Promise<void> {
		this.clusterBindings = this.clusterBindings.filter(
			(b) => !(b.connectionId === connectionId && b.clusterId === clusterId)
		);
		await this.persistClusterBindings();
	}

	async resolveClusterAdmin(connectionId: string, clusterId: string): Promise<RacCredentials | undefined> {
		const exact = this.boundClusterSet(connectionId, clusterId);
		if (exact) {
			return this.toRacCredentials(exact);
		}
		return this.resolveRole('cluster', connectionId);
	}

	async resolveInfobase(
		connectionId: string,
		infobaseId: string,
		clusterId?: string
	): Promise<RacCredentials | undefined> {
		const resolved = this.resolveInfobaseWithSource(connectionId, clusterId, infobaseId);
		return resolved ? this.toRacCredentials(resolved.set) : undefined;
	}

	resolveInfobaseWithSource(
		connectionId: string,
		clusterId: string | undefined,
		infobaseId: string
	): { set: CredentialSet; source: InfobaseBindingSource } | undefined {
		const resolved = resolveInfobaseSetId(connectionId, clusterId, infobaseId, {
			bindings: this.bindings,
			defaultBindings: this.defaultInfobaseBindings,
			sets: this.sets,
		});
		if (!resolved) {
			return undefined;
		}
		const set = this.get(resolved.setId);
		return set ? { set, source: resolved.source } : undefined;
	}

	listDefaultInfobaseBindings(): DefaultInfobaseBinding[] {
		return this.defaultInfobaseBindings.map((b) => ({ ...b }));
	}

	defaultInfobaseBindingsForSet(setId: string): DefaultInfobaseBinding[] {
		return this.defaultInfobaseBindings.filter((b) => b.setId === setId).map((b) => ({ ...b }));
	}

	boundDefaultInfobaseSet(connectionId: string, clusterId?: string): CredentialSet | undefined {
		const normCluster = clusterId?.trim() || undefined;
		const match = this.defaultInfobaseBindings.find(
			(b) => b.connectionId === connectionId && (b.clusterId || undefined) === normCluster
		);
		return match ? this.get(match.setId) : undefined;
	}

	async bindDefaultInfobase(binding: DefaultInfobaseBinding): Promise<void> {
		const normCluster = binding.clusterId?.trim() || undefined;
		this.defaultInfobaseBindings = this.defaultInfobaseBindings.filter(
			(b) => !(b.connectionId === binding.connectionId && (b.clusterId || undefined) === normCluster)
		);
		if (binding.setId && this.get(binding.setId)) {
			this.defaultInfobaseBindings.push({
				connectionId: binding.connectionId,
				...(normCluster ? { clusterId: normCluster } : {}),
				setId: binding.setId,
				...(binding.connectionName ? { connectionName: binding.connectionName } : {}),
				...(binding.clusterName ? { clusterName: binding.clusterName } : {}),
			});
		}
		await this.persistDefaultBindings();
	}

	async unbindDefaultInfobase(connectionId: string, clusterId?: string): Promise<void> {
		const normCluster = clusterId?.trim() || undefined;
		this.defaultInfobaseBindings = this.defaultInfobaseBindings.filter(
			(b) => !(b.connectionId === connectionId && (b.clusterId || undefined) === normCluster)
		);
		await this.persistDefaultBindings();
	}

	async setInfobaseBindingsForSet(setId: string, targets: readonly BatchInfobaseTarget[]): Promise<void> {
		this.bindings = applyBatchInfobaseBindings(this.bindings, setId, targets);
		await this.persistBindings();
	}

	async setClusterBindingsForSet(setId: string, targets: readonly BatchClusterTarget[]): Promise<void> {
		this.clusterBindings = applyBatchClusterBindings(this.clusterBindings, setId, targets);
		await this.persistClusterBindings();
	}

	listBindings(): InfobaseBinding[] {
		return this.bindings.map((b) => ({ ...b }));
	}

	bindingsForSet(setId: string): InfobaseBinding[] {
		return this.bindings.filter((b) => b.setId === setId).map((b) => ({ ...b }));
	}

	boundSet(connectionId: string, infobaseId: string): CredentialSet | undefined {
		const key = infobaseKey(connectionId, infobaseId);
		const match = this.bindings.find((b) => infobaseKey(b.connectionId, b.infobaseId) === key);
		return match ? this.get(match.setId) : undefined;
	}

	boundSetName(connectionId: string, infobaseId: string): string | undefined {
		return this.boundSet(connectionId, infobaseId)?.name;
	}

	async bindInfobase(binding: InfobaseBinding): Promise<void> {
		const key = infobaseKey(binding.connectionId, binding.infobaseId);
		this.bindings = this.bindings.filter((b) => infobaseKey(b.connectionId, b.infobaseId) !== key);
		this.bindings.push({ ...binding });
		await this.persistBindings();
	}

	async unbindInfobase(connectionId: string, infobaseId: string): Promise<void> {
		const key = infobaseKey(connectionId, infobaseId);
		this.bindings = this.bindings.filter((b) => infobaseKey(b.connectionId, b.infobaseId) !== key);
		await this.persistBindings();
	}

	async forgetConnection(connectionId: string): Promise<void> {
		this.bindings = this.bindings.filter((b) => b.connectionId !== connectionId);
		this.connectionBindings = this.connectionBindings.filter((b) => b.connectionId !== connectionId);
		this.clusterBindings = this.clusterBindings.filter((b) => b.connectionId !== connectionId);
		this.defaultInfobaseBindings = this.defaultInfobaseBindings.filter((b) => b.connectionId !== connectionId);
		await this.persistBindings();
		await this.persistConnectionBindings();
		await this.persistClusterBindings();
		await this.persistDefaultBindings();
	}

	private async toRacCredentials(set: CredentialSet): Promise<RacCredentials> {
		return { user: set.user, password: (await this.password(set.id)) ?? '' };
	}

	private async persistSets(): Promise<void> {
		await this.state.update(CREDENTIAL_SETS_STATE_KEY, this.sets);
	}

	private async persistBindings(): Promise<void> {
		await this.state.update(INFOBASE_BINDINGS_STATE_KEY, this.bindings);
	}

	private async persistConnectionBindings(): Promise<void> {
		await this.state.update(CONNECTION_BINDINGS_STATE_KEY, this.connectionBindings);
	}

	private async persistClusterBindings(): Promise<void> {
		await this.state.update(CLUSTER_BINDINGS_STATE_KEY, this.clusterBindings);
	}

	private async persistDefaultBindings(): Promise<void> {
		await this.state.update(DEFAULT_INFOBASE_BINDINGS_STATE_KEY, this.defaultInfobaseBindings);
	}

	private allocateId(): string {
		const used = new Set(this.sets.map((s) => s.id));
		let idx = this.sets.length + 1;
		while (used.has(`set-${idx}`)) {
			idx += 1;
		}
		return `set-${idx}`;
	}
}
