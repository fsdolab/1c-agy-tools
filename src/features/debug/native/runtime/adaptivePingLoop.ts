/**
 * Adaptive burst-ping loop for 1C RDBG `pingDebugUIParams`:
 * - Immediately wakes at `minDelayMs` (default 15ms) when `wakeNow()` is called
 *   (after `step`, `continue`, `pause`, async `eval`, or `setMeasureMode`).
 * - Exponentially backs off to `maxDelayMs` (default 200ms) while idle.
 * - Isolates command handler exceptions so a single bad event never kills polling or trips liveness.
 * - Treats HTTP 400 as immediate debug server restart; transient errors allow a 10s grace window.
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module adaptivePingLoop
 */

import { RdbgProtocolError, type RdbgPingCommand } from '../rdbg/rdbgTypes';

export interface AdaptivePingLoopOptions {
	readonly pingFn: () => Promise<RdbgPingCommand[]>;
	readonly onCommand: (cmd: RdbgPingCommand) => Promise<void> | void;
	readonly onServerLost: (reason: string) => void;
	readonly onLog?: (message: string) => void;
	readonly minDelayMs?: number;
	readonly maxDelayMs?: number;
	readonly unavailableTimeoutMs?: number;
}

export class AdaptivePingLoop {
	private readonly minDelayMs: number;
	private readonly maxDelayMs: number;
	private readonly unavailableTimeoutMs: number;
	private currentDelayMs: number;
	private running = false;
	private timer?: NodeJS.Timeout;
	private wakeResolve?: () => void;
	private failingSinceMs?: number;
	private lastErrorMessage?: string;

	constructor(private readonly options: AdaptivePingLoopOptions) {
		this.minDelayMs = Math.max(5, options.minDelayMs ?? 15);
		this.maxDelayMs = Math.max(this.minDelayMs, options.maxDelayMs ?? 200);
		this.unavailableTimeoutMs = Math.max(1000, options.unavailableTimeoutMs ?? 10_000);
		this.currentDelayMs = this.minDelayMs;
	}

	start(): void {
		if (this.running) {
			return;
		}
		this.running = true;
		this.currentDelayMs = this.minDelayMs;
		void this.loop();
	}

	/** Immediately cancels the current sleep interval and switches back to burst delay. */
	wakeNow(): void {
		this.currentDelayMs = this.minDelayMs;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		const resolve = this.wakeResolve;
		this.wakeResolve = undefined;
		resolve?.();
	}

	stop(): void {
		this.running = false;
		if (this.timer) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		const resolve = this.wakeResolve;
		this.wakeResolve = undefined;
		resolve?.();
	}

	private sleep(delayMs: number): Promise<void> {
		if (!this.running) {
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => {
			this.wakeResolve = resolve;
			this.timer = setTimeout(() => {
				this.timer = undefined;
				this.wakeResolve = undefined;
				resolve();
			}, delayMs);
		});
	}

	private async loop(): Promise<void> {
		while (this.running) {
			try {
				const commands = await this.options.pingFn();
				if (!this.running) {
					break;
				}
				this.failingSinceMs = undefined;
				this.lastErrorMessage = undefined;

				if (commands.length > 0) {
					this.currentDelayMs = this.minDelayMs;
					for (const cmd of commands) {
						if (!this.running) {
							break;
						}
						try {
							await this.options.onCommand(cmd);
						} catch (handlerError) {
							this.options.onLog?.(
								`Ошибка обработчика RDBG-события ${cmd.cmdID}: ${handlerError instanceof Error ? handlerError.message : String(handlerError)}`
							);
						}
					}
				} else {
					this.currentDelayMs = Math.min(this.maxDelayMs, this.currentDelayMs * 2);
				}
			} catch (error) {
				if (!this.running) {
					break;
				}
				const msg = error instanceof Error ? error.message : String(error);
				if (error instanceof RdbgProtocolError && error.statusCode === 400) {
					this.running = false;
					this.options.onServerLost(
						`Сервер отладки перезапущен или сессия сброшена (HTTP 400): ${msg}`
					);
					break;
				}
				const now = Date.now();
				if (this.failingSinceMs === undefined) {
					this.failingSinceMs = now;
				}
				if (msg !== this.lastErrorMessage) {
					this.lastErrorMessage = msg;
					this.options.onLog?.(`Ошибка опроса сервера отладки: ${msg}`);
				}
				if (now - this.failingSinceMs >= this.unavailableTimeoutMs) {
					this.running = false;
					this.options.onServerLost(
						`Сервер отладки недоступен более ${Math.round(this.unavailableTimeoutMs / 1000)} с: ${msg}`
					);
					break;
				}
				this.currentDelayMs = this.maxDelayMs;
			}

			await this.sleep(this.currentDelayMs);
		}
	}
}
