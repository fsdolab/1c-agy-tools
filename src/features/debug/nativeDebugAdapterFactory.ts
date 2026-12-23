/**
 * VS Code inline DAP adapter host wrapping `OnecDebugSessionCore` via
 * `vscode.DebugAdapterInlineImplementation` (zero spawn, zero stdio JSON-RPC IPC).
 *
 * Wires the warm L1 `WorkspaceMetadataIndex` lookup (0 disk I/O when already loaded)
 * and registers active native sessions so `DebugSnapshotManager` reuses cached stop snapshots.
 *
 * @module nativeDebugAdapterFactory
 */

import * as vscode from 'vscode';
import { WorkspaceMetadataIndexHost } from '../metadata/workspaceMetadataIndexHost';
import type {
	ExternalMetadataIndexHit,
	ExternalMetadataIndexLookup,
} from './native/metadata/lazyModuleResolver';
import {
	OnecDebugSessionCore,
	type DapProtocolMessage,
} from './native/core/onecDebugSessionCore';
import type { CachedStopSnapshot } from './native/core/evaluationEngine';

const activeNativeSessions = new Map<string, OnecDebugSessionCore>();

/** Looks up an active native debug session for zero-HTTP cached snapshot capture. */
export function getActiveNativeDebugSession(sessionId: string): {
	captureCachedSnapshot(
		threadId: number | undefined,
		maxFrames?: number,
		maxVariables?: number
	): Promise<CachedStopSnapshot | undefined>;
} | undefined {
	return activeNativeSessions.get(sessionId);
}

/**
 * Builds an O(1) lookup backed strictly by an already-warm L1 `CompactCatalogSnapshot`.
 * Never triggers a cold metadata scan.
 */
function buildWarmMetadataIndexLookup(projectRoot: string | undefined): ExternalMetadataIndexLookup | undefined {
	if (!projectRoot) {
		return undefined;
	}
	const index = WorkspaceMetadataIndexHost.tryGet(projectRoot);
	const snapshot = index?.tryGetCatalogSnapshot();
	if (!snapshot) {
		return undefined;
	}
	const byUuid = new Map<string, ExternalMetadataIndexHit>();
	const byRelPath = new Map<string, ExternalMetadataIndexHit>();

	for (const source of snapshot.sources) {
		for (const [objectType, items] of Object.entries(source.itemsByType)) {
			for (const item of items) {
				if (!item.uuid) {
					continue;
				}
				const hit: ExternalMetadataIndexHit = {
					sourceId: source.id,
					sourceKind: source.kind,
					objectType,
					name: item.name,
					relativePath: item.relativePath,
					uuid: item.uuid.toLowerCase(),
				};
				byUuid.set(hit.uuid, hit);
				byRelPath.set(item.relativePath.replace(/\\/g, '/').toLowerCase(), hit);
			}
		}
	}

	return {
		findByUuid: (uuid: string) => byUuid.get(uuid.toLowerCase()),
		findByRelativePath: (relPath: string) => byRelPath.get(relPath.replace(/\\/g, '/').toLowerCase()),
	};
}

class InlineOnecDebugAdapter implements vscode.DebugAdapter {
	private readonly emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
	readonly onDidSendMessage: vscode.Event<vscode.DebugProtocolMessage> = this.emitter.event;
	private readonly core: OnecDebugSessionCore;

	constructor(
		private readonly sessionId: string,
		projectRoot: string | undefined,
		env: Record<string, string | undefined>
	) {
		this.core = new OnecDebugSessionCore({
			send: (msg: DapProtocolMessage) => {
				this.emitter.fire(msg as unknown as vscode.DebugProtocolMessage);
			},
			env,
			metadataIndexLookup: buildWarmMetadataIndexLookup(projectRoot),
		});
		activeNativeSessions.set(this.sessionId, this.core);
	}

	handleMessage(message: vscode.DebugProtocolMessage): void {
		this.core.handleMessage(message);
	}

	dispose(): void {
		activeNativeSessions.delete(this.sessionId);
		this.core.dispose();
		this.emitter.dispose();
	}
}

export function createNativeDebugAdapterDescriptor(
	session: vscode.DebugSession,
	projectRoot: string | undefined,
	env: Record<string, string | undefined>
): vscode.DebugAdapterInlineImplementation {
	const adapter = new InlineOnecDebugAdapter(session.id, projectRoot, env);
	return new vscode.DebugAdapterInlineImplementation(adapter);
}
