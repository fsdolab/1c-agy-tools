/**
 * Thread-safe (single-threaded event loop) registry for 1C RDBG debug targets and DAP threads:
 * - Monotonic `nextThreadId++` (fixes donor `Count + 1` collision bug!)
 * - Groups targets by `seanceId` for cross-tier Client ↔ Server call stack merging
 * - Safe terminate tracking so unrelated colleagues' sessions on shared clusters are never killed
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module targetRegistry
 */

import {
	isClientTargetType,
	targetTypeDisplayName,
	type RdbgDebugTargetId,
	type RdbgTargetType,
} from '../rdbg/rdbgTypes';

export interface RegisteredThread {
	readonly threadId: number;
	readonly target: RdbgDebugTargetId;
	readonly name: string;
	resumed: boolean;
}

export class TargetRegistry {
	private nextThreadId = 1;
	private readonly threadIdByTargetId = new Map<string, number>();
	private readonly attachedByTargetId = new Map<string, RegisteredThread>();
	private readonly attachedByThreadId = new Map<number, RegisteredThread>();
	private readonly allKnownTargets = new Map<string, RdbgDebugTargetId>();
	private readonly targetsBySeanceId = new Map<string, Set<string>>();
	private readonly targetsBeforeLaunch = new Set<string>();
	private launchUserNameLower?: string;

	recordTargetsBeforeLaunch(targets: readonly RdbgDebugTargetId[], launchUserName?: string): void {
		this.targetsBeforeLaunch.clear();
		for (const t of targets) {
			if (t.id) {
				this.targetsBeforeLaunch.add(t.id);
				this.rememberTarget(t);
			}
		}
		const trimmed = (launchUserName ?? '').trim();
		this.launchUserNameLower = trimmed ? trimmed.toLowerCase() : undefined;
	}

	rememberTarget(target: RdbgDebugTargetId): void {
		if (!target.id) {
			return;
		}
		this.allKnownTargets.set(target.id, target);
		if (target.seanceId) {
			let set = this.targetsBySeanceId.get(target.seanceId);
			if (!set) {
				set = new Set();
				this.targetsBySeanceId.set(target.seanceId, set);
			}
			set.add(target.id);
		}
	}

	attach(target: RdbgDebugTargetId): { thread: RegisteredThread; isNew: boolean } {
		this.rememberTarget(target);
		const existing = this.attachedByTargetId.get(target.id);
		if (existing) {
			return { thread: existing, isNew: false };
		}
		let threadId = this.threadIdByTargetId.get(target.id);
		if (threadId === undefined) {
			threadId = this.nextThreadId;
			this.nextThreadId += 1;
			this.threadIdByTargetId.set(target.id, threadId);
		}
		const typeTitle = targetTypeDisplayName(target.targetType);
		const userPart = target.userName || '—';
		const name = `${typeTitle} (${userPart}, ${target.seanceNo})`;
		const thread: RegisteredThread = {
			threadId,
			target,
			name,
			resumed: true,
		};
		this.attachedByTargetId.set(target.id, thread);
		this.attachedByThreadId.set(threadId, thread);
		return { thread, isNew: true };
	}

	detach(targetId: string): RegisteredThread | undefined {
		const thread = this.attachedByTargetId.get(targetId);
		if (thread) {
			this.attachedByTargetId.delete(targetId);
			this.attachedByThreadId.delete(thread.threadId);
		}
		const known = this.allKnownTargets.get(targetId);
		if (known?.seanceId) {
			const set = this.targetsBySeanceId.get(known.seanceId);
			set?.delete(targetId);
			if (set && set.size === 0) {
				this.targetsBySeanceId.delete(known.seanceId);
			}
		}
		this.allKnownTargets.delete(targetId);
		return thread;
	}

	getByThreadId(threadId: number): RegisteredThread | undefined {
		return this.attachedByThreadId.get(threadId);
	}

	getByTargetId(targetId: string): RegisteredThread | undefined {
		return this.attachedByTargetId.get(targetId);
	}

	isAttached(targetId: string): boolean {
		return this.attachedByTargetId.has(targetId);
	}

	setResumed(threadId: number, resumed: boolean): void {
		const thread = this.attachedByThreadId.get(threadId);
		if (thread) {
			thread.resumed = resumed;
		}
	}

	isResumed(threadId: number): boolean {
		return this.attachedByThreadId.get(threadId)?.resumed ?? true;
	}

	getAttachedThreads(): RegisteredThread[] {
		return [...this.attachedByThreadId.values()];
	}

	/** Returns unattached targets formatted for the extension's `DebugTargetsRequest` PascalCase contract. */
	getUnattachedTargetItems(freshTargets?: readonly RdbgDebugTargetId[]): Array<{
		Id: string;
		User: string;
		Seance: string;
		Type: string;
	}> {
		if (freshTargets) {
			for (const t of freshTargets) {
				this.rememberTarget(t);
			}
		}
		const items: Array<{ Id: string; User: string; Seance: string; Type: string }> = [];
		for (const target of this.allKnownTargets.values()) {
			if (this.attachedByTargetId.has(target.id)) {
				continue;
			}
			items.push({
				Id: target.id,
				User: target.userName,
				Seance: String(target.seanceNo),
				Type: targetTypeDisplayName(target.targetType),
			});
		}
		return items;
	}

	getTargetById(targetId: string): RdbgDebugTargetId | undefined {
		return this.allKnownTargets.get(targetId);
	}

	/**
	 * Finds the paired client debug target sharing the exact same `seanceId`
	 * as a suspended server target (for cross-tier Client → Server stack merging).
	 */
	findPairedClientTarget(serverTargetId: string): RdbgDebugTargetId | undefined {
		const server = this.allKnownTargets.get(serverTargetId);
		if (!server?.seanceId) {
			return undefined;
		}
		const peers = this.targetsBySeanceId.get(server.seanceId);
		if (!peers) {
			return undefined;
		}
		for (const peerId of peers) {
			if (peerId === serverTargetId) {
				continue;
			}
			const peer = this.allKnownTargets.get(peerId);
			if (peer && isClientTargetType(peer.targetType)) {
				return peer;
			}
		}
		return undefined;
	}

	private collectSeanceTargets(
		currentTargets: readonly RdbgDebugTargetId[],
		seeds: readonly RdbgDebugTargetId[]
	): RdbgDebugTargetId[] {
		const seedIds = new Set(seeds.map((t) => t.id).filter(Boolean));
		const ownedSeanceIds = new Set(seeds.map((t) => t.seanceId).filter(Boolean));
		const byId = new Map<string, RdbgDebugTargetId>();
		for (const target of currentTargets) {
			if (!target.id) {
				continue;
			}
			if (seedIds.has(target.id) || (target.seanceId && ownedSeanceIds.has(target.seanceId))) {
				byId.set(target.id, target);
			}
		}
		return [...byId.values()];
	}

	/**
	 * Selects ONLY targets owned by our launched client session (client + paired server targets
	 * sharing the same `seanceId`) so shared-cluster colleagues' sessions are never killed during
	 * terminate/disconnect.
	 */
	getOwnedClientTargetsForTerminate(currentTargets: readonly RdbgDebugTargetId[]): RdbgDebugTargetId[] {
		const fresh = currentTargets.filter((t) => t.id && !this.targetsBeforeLaunch.has(t.id));
		if (fresh.length === 0) {
			return [];
		}

		// Filter by launch username when known (critical for shared servers).
		const userScoped = this.launchUserNameLower
			? fresh.filter((t) => t.userName.trim().toLowerCase() === this.launchUserNameLower)
			: fresh;

		const pool = userScoped.length > 0 ? userScoped : [];
		if (pool.length === 0) {
			return [];
		}

		// Prefer client targets in a single seance; if multiple distinct client seances exist
		// and launch username wasn't specified, do NOT kill ambiguous sessions.
		const clients = pool.filter((t) => isClientTargetType(t.targetType));
		if (clients.length > 0) {
			const seances = new Set(clients.map((c) => c.seanceId || c.id));
			if (!this.launchUserNameLower && seances.size > 1) {
				return [];
			}
			return this.collectSeanceTargets(currentTargets, clients);
		}

		const fallbackTypes = new Set<RdbgTargetType>(['Server', 'ServerEmulation']);
		const servers = pool.filter((t) => fallbackTypes.has(t.targetType));
		if (!this.launchUserNameLower && new Set(servers.map((s) => s.seanceId || s.id)).size > 1) {
			return [];
		}
		return this.collectSeanceTargets(currentTargets, servers);
	}

	clear(): void {
		this.attachedByTargetId.clear();
		this.attachedByThreadId.clear();
		this.allKnownTargets.clear();
		this.targetsBySeanceId.clear();
	}
}
