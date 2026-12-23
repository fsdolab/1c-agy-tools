/**
 * Native Node.js process orchestration for 1C:Enterprise debugging:
 * - Semver-aware platform version resolution (`8.3.27` > `8.3.9`)
 * - Connection string parsing (`/F`, `/S`, and `Srvr="...";Ref="...";`)
 * - Deadlock-free local `dbgs` startup (`stdio: 'ignore'`, `fs.watch` + 15ms timer, IPv6-safe port parse)
 * - Direct detached `1cv8c`/`1cv8` launch (no second CLR / helper process!)
 *
 * IMPORTANT: Zero `vscode` imports allowed.
 *
 * @module processOrchestrator
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface ParsedDebugConnection {
	readonly isFileInfoBase: boolean;
	readonly flag: '/F' | '/S';
	readonly target: string;
	readonly infoBaseAlias: string;
	readonly cliConnectionArgs: readonly string[];
}

export interface LocalDbgsHandle {
	readonly host: string;
	readonly port: number;
	readonly baseUrl: string;
	dispose(): void;
}

export type OnecClientType = 'thin' | 'thick';

function stripQuotes(raw: string): string {
	const trimmed = raw.trim();
	if (
		trimmed.length >= 2 &&
		((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
			(trimmed.startsWith("'") && trimmed.endsWith("'")))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
}

/**
 * Parses `/F ...`, `/S ...`, or `Srvr="...";Ref="...";` connection strings cleanly.
 * Never leaves trailing quotes inside `infoBaseAlias`.
 */
export function parseDebugConnection(raw: string): ParsedDebugConnection {
	const trimmed = raw.trim();
	if (/^\/F\b/i.test(trimmed)) {
		const target = stripQuotes(trimmed.slice(2));
		return {
			isFileInfoBase: true,
			flag: '/F',
			target,
			infoBaseAlias: 'DefAlias',
			cliConnectionArgs: ['/F', target],
		};
	}
	if (/^\/S\b/i.test(trimmed)) {
		const target = stripQuotes(trimmed.slice(2));
		const slashIdx = Math.max(target.lastIndexOf('\\'), target.lastIndexOf('/'));
		const alias = (slashIdx >= 0 ? target.slice(slashIdx + 1) : target).trim() || 'DefAlias';
		return {
			isFileInfoBase: false,
			flag: '/S',
			target,
			infoBaseAlias: alias,
			cliConnectionArgs: ['/S', target],
		};
	}

	const kv: Record<string, string> = {};
	const pairRe = /([A-Za-zА-Яа-яЁё0-9_]+)\s*=\s*(?:"([^"]*)"|([^;]*))/g;
	let match: RegExpExecArray | null;
	while ((match = pairRe.exec(trimmed)) !== null) {
		const key = match[1].trim().toLowerCase();
		const value = (match[2] ?? match[3] ?? '').trim();
		kv[key] = value;
	}
	if (kv.file) {
		return {
			isFileInfoBase: true,
			flag: '/F',
			target: kv.file,
			infoBaseAlias: 'DefAlias',
			cliConnectionArgs: ['/F', kv.file],
		};
	}
	if (kv.srvr && kv.ref) {
		const target = `${kv.srvr}\\${kv.ref}`;
		return {
			isFileInfoBase: false,
			flag: '/S',
			target,
			infoBaseAlias: kv.ref,
			cliConnectionArgs: ['/S', target],
		};
	}

	throw new Error(
		`Неподдерживаемый формат строки подключения: "${trimmed.slice(0, 60)}". Ожидается /F, /S или Srvr="...";Ref="...";.`
	);
}

function compareVersionsDesc(a: string, b: string): number {
	const ap = a.split('.').map((n) => Number(n));
	const bp = b.split('.').map((n) => Number(n));
	const len = Math.max(ap.length, bp.length);
	for (let i = 0; i < len; i += 1) {
		const av = Number.isFinite(ap[i]) ? ap[i] : 0;
		const bv = Number.isFinite(bp[i]) ? bp[i] : 0;
		if (av !== bv) {
			return bv - av;
		}
	}
	return 0;
}

/**
 * Resolves the 1C platform `bin` directory using numeric version comparison
 * (fixes lexicographic bug where `8.3.9` sorts above `8.3.27`).
 */
export function resolvePlatformBinDir(
	platformPath: string,
	requestedVersion?: string
): string | undefined {
	if (!platformPath || !fsSync.existsSync(platformPath)) {
		return undefined;
	}
	const trimmedPath = platformPath.replace(/[\\/]+$/, '');
	const base = path.basename(trimmedPath).toLowerCase();
	if (base === 'bin') {
		return trimmedPath;
	}
	if (/^\d+\.\d+\.\d+\.\d+$/.test(path.basename(trimmedPath))) {
		const directBin = path.join(trimmedPath, 'bin');
		return fsSync.existsSync(directBin) ? directBin : undefined;
	}

	let entries: fsSync.Dirent[];
	try {
		entries = fsSync.readdirSync(trimmedPath, { withFileTypes: true });
	} catch {
		return undefined;
	}
	const versions = entries
		.filter((e) => e.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(e.name))
		.map((e) => e.name)
		.sort(compareVersionsDesc);
	if (versions.length === 0) {
		return undefined;
	}

	const req = (requestedVersion ?? '').trim();
	const picked = req
		? versions.find((v) => v === req) ?? versions.find((v) => v.startsWith(req)) ?? versions[0]
		: versions[0];
	const binDir = path.join(trimmedPath, picked, 'bin');
	return fsSync.existsSync(binDir) ? binDir : undefined;
}

export function resolveExecutablePath(binDir: string, stem: 'dbgs' | '1cv8c' | '1cv8'): string {
	const name = process.platform === 'win32' ? `${stem}.exe` : stem;
	return path.join(binDir, name);
}

/** Parses `dbgs` notify content (`host:port` or `[::1]:port`) safely including IPv6. */
export function parseDbgsNotifyPort(raw: string): number | undefined {
	const trimmed = raw.trim();
	if (!trimmed) {
		return undefined;
	}
	const idx = trimmed.lastIndexOf(':');
	if (idx < 0 || idx === trimmed.length - 1) {
		return undefined;
	}
	const port = Number(trimmed.slice(idx + 1).trim());
	return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

export interface StartLocalDbgsOptions {
	readonly dbgsPath: string;
	readonly host: string;
	readonly startPort: number;
	readonly ownerPid?: number;
	readonly timeoutMs?: number;
	readonly signal?: AbortSignal;
	readonly onTrace?: (message: string) => void;
}

/**
 * Starts a local `dbgs` process for file infobase launch debugging.
 * Uses `stdio: 'ignore'` (zero pipe deadlock) and non-spinning `fs.watch` + 15ms poll.
 */
export async function startLocalDbgs(options: StartLocalDbgsOptions): Promise<LocalDbgsHandle> {
	const host = options.host || '127.0.0.1';
	const startPort = options.startPort || 1550;
	const endPort = Math.min(65535, startPort + 9);
	const ownerPid = options.ownerPid ?? process.pid;
	const timeoutMs = options.timeoutMs ?? 10_000;
	const notifyFile = path.join(os.tmpdir(), `1c-agy-dbgs-${ownerPid}-${randomUUID().slice(0, 8)}.notify`);

	const args = [
		`--addr=${host}`,
		`--portRange=${startPort}:${endPort}`,
		`--ownerPID=${ownerPid}`,
		`--notify=${notifyFile}`,
	];

	options.onTrace?.(`starting local dbgs: ${options.dbgsPath} ${args.join(' ')}`);
	const child: ChildProcess = spawn(options.dbgsPath, args, {
		stdio: 'ignore',
		windowsHide: true,
		detached: false,
	});

	let exited = false;
	let exitErr: string | undefined;
	child.once('exit', (code, signal) => {
		exited = true;
		exitErr = `dbgs завершился раньше времени (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
	});
	child.once('error', (err) => {
		exited = true;
		exitErr = `Не удалось запустить dbgs: ${err.message}`;
	});

	const cleanupNotify = (): void => {
		try {
			if (fsSync.existsSync(notifyFile)) {
				fsSync.unlinkSync(notifyFile);
			}
		} catch {
			// ignore temp cleanup failure
		}
	};

	const stopChild = (): void => {
		cleanupNotify();
		if (!exited && child.pid) {
			try {
				child.kill();
			} catch {
				// already exited
			}
		}
	};

	try {
		const port = await waitForDbgsPort(notifyFile, timeoutMs, () => exited, () => exitErr, options.signal);
		const formattedHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
		const baseUrl = `http://${formattedHost}:${port}`;
		options.onTrace?.(`local dbgs ready at ${baseUrl}`);
		return {
			host,
			port,
			baseUrl,
			dispose: stopChild,
		};
	} catch (error) {
		stopChild();
		throw error;
	}
}

function waitForDbgsPort(
	notifyFile: string,
	timeoutMs: number,
	isExited: () => boolean,
	getExitErr: () => string | undefined,
	signal?: AbortSignal
): Promise<number> {
	return new Promise<number>((resolve, reject) => {
		let settled = false;
		let watcher: fsSync.FSWatcher | undefined;
		let pollTimer: NodeJS.Timeout | undefined;

		const cleanup = (): void => {
			clearTimeout(timeoutTimer);
			if (pollTimer) {
				clearInterval(pollTimer);
				pollTimer = undefined;
			}
			if (watcher) {
				try {
					watcher.close();
				} catch {
					// ignore
				}
				watcher = undefined;
			}
			signal?.removeEventListener('abort', onAbort);
		};

		const tryRead = (): void => {
			if (settled) {
				return;
			}
			if (isExited()) {
				settled = true;
				cleanup();
				reject(new Error(getExitErr() ?? 'dbgs завершился неожиданно'));
				return;
			}
			try {
				if (!fsSync.existsSync(notifyFile)) {
					return;
				}
				const content = fsSync.readFileSync(notifyFile, 'utf8');
				const port = parseDbgsNotifyPort(content);
				if (port !== undefined) {
					settled = true;
					cleanup();
					resolve(port);
				}
			} catch {
				// transient sharing violation while dbgs is writing — retry on next tick
			}
		};

		const onAbort = (): void => {
			if (settled) {
				return;
			}
			settled = true;
			cleanup();
			reject(new Error('Запуск dbgs отменён'));
		};

		const timeoutTimer = setTimeout(() => {
			if (settled) {
				return;
			}
			settled = true;
			cleanup();
			reject(new Error(`Превышено время ожидания запуска dbgs (${timeoutMs} мс)`));
		}, timeoutMs);

		try {
			watcher = fsSync.watch(path.dirname(notifyFile), (_event, filename) => {
				if (!filename || filename === path.basename(notifyFile)) {
					tryRead();
				}
			});
		} catch {
			// fs.watch is optional; interval poll below guarantees completion
		}

		signal?.addEventListener('abort', onAbort, { once: true });
		pollTimer = setInterval(tryRead, 15);
		tryRead();
	});
}

export interface LaunchOnecClientOptions {
	readonly clientExe: string;
	readonly connection: ParsedDebugConnection;
	readonly debugServerUrl: string;
	readonly user?: string;
	readonly password?: string;
	readonly extraArgs?: readonly string[];
	readonly env?: Record<string, string | undefined>;
	readonly onTrace?: (message: string) => void;
}

export interface LaunchedClientExitInfo {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
	readonly error?: Error;
}

export interface LaunchedClientHandle {
	readonly pid?: number;
	readonly hasExited: boolean;
	readonly exitCode: number | null;
	readonly exited: Promise<LaunchedClientExitInfo>;
	onExit(listener: (info: LaunchedClientExitInfo) => void): () => void;
	dispose(): void;
}

/**
 * Spawns `1cv8c` or `1cv8` detached from the extension host process tree while still
 * observing process exit/error events so the debug session ends automatically when
 * the user closes the 1C window. Never kills the child on `dispose()`.
 * Takes ~5–15ms with zero helper process or secondary runtime cold-start.
 */
export function launchOnecClient(options: LaunchOnecClientOptions): LaunchedClientHandle {
	const args: string[] = [
		...options.connection.cliConnectionArgs,
		'/TCOMP',
		'-SDC',
		'/DisableStartupMessages',
		'/DisplayPerformance',
		'/TechnicalSpecialistMode',
		'/DEBUG',
		'-http',
		'-attach',
		'/DEBUGGERURL',
		options.debugServerUrl,
		'/O',
		'Normal',
	];
	if (options.user && options.user.length > 0) {
		args.push('/WA-');
		args.push(`/N${options.user}`);
		if (options.password !== undefined) {
			args.push(`/P${options.password}`);
		}
	}
	if (options.extraArgs && options.extraArgs.length > 0) {
		args.push(...options.extraArgs);
	}

	const redactedArgs = args.map((a) => (a.startsWith('/P') ? '/P***' : a));
	options.onTrace?.(`launching detached 1C client: ${options.clientExe} ${redactedArgs.join(' ')}`);

	const child = spawn(options.clientExe, args, {
		detached: true,
		stdio: 'ignore',
		windowsHide: false,
		env: options.env ?? process.env,
	});

	let exitInfo: LaunchedClientExitInfo | undefined;
	let resolveExited!: (info: LaunchedClientExitInfo) => void;
	const exited = new Promise<LaunchedClientExitInfo>((resolve) => {
		resolveExited = resolve;
	});
	const listeners = new Set<(info: LaunchedClientExitInfo) => void>();

	const finish = (info: LaunchedClientExitInfo): void => {
		if (exitInfo) {
			return;
		}
		exitInfo = info;
		resolveExited(info);
		for (const listener of [...listeners]) {
			try {
				listener(info);
			} catch {
				// isolate listener errors during shutdown
			}
		}
		listeners.clear();
	};

	const onChildExit = (code: number | null, signal: NodeJS.Signals | null): void => {
		finish({ code, signal });
	};
	const onChildError = (error: Error): void => {
		finish({ code: null, signal: null, error });
	};

	child.once('exit', onChildExit);
	child.once('error', onChildError);
	child.unref();

	if (child.exitCode !== null || child.signalCode !== null) {
		finish({ code: child.exitCode, signal: child.signalCode });
	}

	return {
		pid: child.pid,
		get hasExited(): boolean {
			return exitInfo !== undefined;
		},
		get exitCode(): number | null {
			return exitInfo?.code ?? null;
		},
		exited,
		onExit(listener: (info: LaunchedClientExitInfo) => void): () => void {
			if (exitInfo) {
				const snapshot = exitInfo;
				queueMicrotask(() => {
					try {
						listener(snapshot);
					} catch {
						// isolate listener errors
					}
				});
				return () => undefined;
			}
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		dispose(): void {
			listeners.clear();
			child.removeListener('exit', onChildExit);
			child.removeListener('error', onChildError);
		},
	};
}
