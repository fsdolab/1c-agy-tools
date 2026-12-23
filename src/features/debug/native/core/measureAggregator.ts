/**
 * Incremental O(Δ) performance profiling aggregator with 150ms emission throttling.
 * Avoids the donor's O(K²) full re-sort and full JSON flood on every ping packet.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module measureAggregator
 */

import type { RdbgMeasureData, RdbgModuleId } from '../rdbg/rdbgTypes';

export interface MeasureLineSnapshot {
	line: number;
	count: number;
	seconds: number;
	ownSeconds: number;
	serverCall: boolean;
}

export interface MeasureModuleSnapshot {
	path: string;
	lines: MeasureLineSnapshot[];
}

export interface MeasureResultsSnapshot {
	totalSeconds: number;
	modules: MeasureModuleSnapshot[];
}

interface LineAccumulator {
	count: number;
	seconds: number;
	ownSeconds: number;
	serverCall: boolean;
}

export class MeasureAggregator {
	private readonly modules = new Map<string, { path: string; lines: Map<number, LineAccumulator> }>();
	private totalSeconds = 0;
	private emitTimer?: NodeJS.Timeout;
	private dirty = false;

	constructor(
		private readonly resolvePath: (moduleID: RdbgModuleId) => string | undefined,
		private readonly onEmit: (snapshot: MeasureResultsSnapshot) => void,
		private readonly throttleMs = 150
	) {}

	reset(): void {
		this.modules.clear();
		this.totalSeconds = 0;
		this.dirty = false;
		if (this.emitTimer) {
			clearTimeout(this.emitTimer);
			this.emitTimer = undefined;
		}
	}

	ingest(data: RdbgMeasureData): void {
		const freq = Math.max(1, data.performanceFrequency);
		this.totalSeconds += data.totalDurability / freq;

		for (const mod of data.modules) {
			const resolved = this.resolvePath(mod.moduleID);
			const modKey = (resolved ?? `${mod.moduleID.objectID}:${mod.moduleID.propertyID}`).toLowerCase();
			let modEntry = this.modules.get(modKey);
			if (!modEntry) {
				modEntry = {
					path: resolved ?? `${mod.moduleID.objectID}:${mod.moduleID.propertyID}`,
					lines: new Map(),
				};
				this.modules.set(modKey, modEntry);
			}
			for (const line of mod.lines) {
				let acc = modEntry.lines.get(line.lineNo);
				if (!acc) {
					acc = { count: 0, seconds: 0, ownSeconds: 0, serverCall: false };
					modEntry.lines.set(line.lineNo, acc);
				}
				acc.count += line.frequency;
				acc.seconds += line.durability / freq;
				acc.ownSeconds += line.pureDurability / freq;
				if (line.serverCallSignal) {
					acc.serverCall = true;
				}
			}
		}

		this.dirty = true;
		if (!this.emitTimer) {
			this.emitTimer = setTimeout(() => {
				this.emitTimer = undefined;
				this.flushNow();
			}, this.throttleMs);
		}
	}

	flushNow(): void {
		if (this.emitTimer) {
			clearTimeout(this.emitTimer);
			this.emitTimer = undefined;
		}
		if (!this.dirty && this.modules.size === 0) {
			return;
		}
		this.dirty = false;
		this.onEmit(this.buildSnapshot());
	}

	buildSnapshot(): MeasureResultsSnapshot {
		const modules: MeasureModuleSnapshot[] = [];
		for (const entry of this.modules.values()) {
			const lines: MeasureLineSnapshot[] = [];
			for (const [lineNo, acc] of entry.lines.entries()) {
				lines.push({
					line: lineNo,
					count: acc.count,
					seconds: acc.seconds,
					ownSeconds: acc.ownSeconds,
					serverCall: acc.serverCall,
				});
			}
			lines.sort((a, b) => a.line - b.line);
			modules.push({ path: entry.path, lines });
		}
		return {
			totalSeconds: this.totalSeconds,
			modules,
		};
	}

	dispose(): void {
		if (this.emitTimer) {
			clearTimeout(this.emitTimer);
			this.emitTimer = undefined;
		}
	}
}
