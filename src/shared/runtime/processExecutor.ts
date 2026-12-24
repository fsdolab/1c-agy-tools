/**
 * Чистый Node-исполнитель дочерних процессов (0 импортов `vscode`):
 * - потоковое декодирование вывода (UTF-8, UTF-16LE с BOM/эвристикой, CP866, CP1251);
 * - запуск процессов с `AbortSignal`, опциональным `timeoutMs` (по умолчанию без таймаута)
 *   и кольцевым буфером хвоста stdout/stderr (по умолчанию 4 МБ);
 * - завершение дерева процессов (`taskkill /T /F` на Windows, `-pid` на POSIX);
 * - ожидание фактического выхода процесса (`signalUntilExit`, `waitProcessGone`);
 * - поиск исполняемых файлов по `PATH` / `PATHEXT` (`findExecutable`, `findExecutableAsync`).
 *
 * @module runtime/processExecutor
 */

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

/** Предел накопления хвоста stdout/stderr по умолчанию: 4 МБ. */
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

const GONE_POLL_INTERVAL_MS = 100;
const TASKKILL_TIMEOUT_MS = 800;
const POSIX_KILL_GRACE_MS = 2000;

type FallbackEncoding = 'ibm866' | 'windows-1251';
type Utf8Scan = 'valid' | 'truncated' | 'invalid';

/**
 * Проверяет буфер на корректный UTF-8 (`truncated` — неполная последовательность в конце).
 */
export function scanUtf8(buffer: Buffer): Utf8Scan {
	let index = 0;
	while (index < buffer.length) {
		const lead = buffer[index];
		if (lead < 0x80) {
			index++;
			continue;
		}

		let length: number;
		let codePoint: number;
		if (lead >= 0xc2 && lead <= 0xdf) {
			length = 2;
			codePoint = lead & 0x1f;
		} else if (lead >= 0xe0 && lead <= 0xef) {
			length = 3;
			codePoint = lead & 0x0f;
		} else if (lead >= 0xf0 && lead <= 0xf4) {
			length = 4;
			codePoint = lead & 0x07;
		} else {
			return 'invalid';
		}

		if (index + length > buffer.length) {
			return 'truncated';
		}

		for (let offset = 1; offset < length; offset++) {
			const next = buffer[index + offset];
			if (next < 0x80 || next > 0xbf) {
				return 'invalid';
			}
			codePoint = (codePoint << 6) | (next & 0x3f);
		}

		const tooSmall = (length === 3 && codePoint < 0x800) || (length === 4 && codePoint < 0x10000);
		const surrogate = codePoint >= 0xd800 && codePoint <= 0xdfff;
		if (tooSmall || surrogate || codePoint > 0x10ffff) {
			return 'invalid';
		}

		index += length;
	}
	return 'valid';
}

/**
 * Выбирает однобайтовую кодировку Windows (CP866 vs Windows-1251) по статистике байтов.
 */
export function pickFallbackEncoding(buffer: Buffer): FallbackEncoding {
	let score866 = 0;
	let score1251 = 0;
	for (const byte of buffer) {
		if (byte < 0x80) {
			continue;
		}
		if (byte <= 0x9f) {
			score866 += 2;
		} else if (byte <= 0xaf) {
			score866 += 1;
		} else if (byte >= 0xf0) {
			score1251 += 2;
		} else if (byte >= 0xe0) {
			score866 += 1;
			score1251 += 1;
		} else if (byte >= 0xc0) {
			score1251 += 1;
		}
	}
	return score1251 > score866 ? 'windows-1251' : 'ibm866';
}

/**
 * Проверяет, похож ли поток байтов на UTF-16LE (BOM или пары «ASCII, 0x00»).
 */
export function looksUtf16le(buffer: Buffer): boolean {
	if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
		return true;
	}
	const length = Math.min(buffer.length, 64) & ~1;
	let asciiPairs = 0;
	for (let index = 0; index < length; index += 2) {
		if (buffer[index + 1] !== 0) {
			continue;
		}
		if (buffer[index] === 0) {
			return false;
		}
		asciiPairs++;
	}
	return asciiPairs >= 2;
}

/**
 * Потоковый декодер вывода процесса с автоопределением UTF-8 / UTF-16LE / CP866 / CP1251.
 */
export class ProcessOutputDecoder {
	private pending: Buffer = Buffer.alloc(0);
	private decoder: TextDecoder | undefined = undefined;

	public push(chunk: Buffer): string {
		this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);

		if (this.decoder === undefined) {
			if (this.pending.length >= 2 && this.pending[0] === 0xff && this.pending[1] === 0xfe) {
				this.decoder = new TextDecoder('utf-16le');
				return this.take(this.pending.length);
			}
			if (this.pending.length < 4) {
				return '';
			}
			if (looksUtf16le(this.pending)) {
				this.decoder = new TextDecoder('utf-16le');
				return this.take(this.pending.length);
			}

			const firstHighByte = this.pending.findIndex((byte) => byte >= 0x80);
			if (firstHighByte === -1) {
				return this.take(this.pending.length);
			}

			const scan = scanUtf8(this.pending);
			if (scan === 'truncated') {
				return this.take(firstHighByte);
			}
			this.decoder = new TextDecoder(scan === 'valid' ? 'utf-8' : pickFallbackEncoding(this.pending));
		}

		return this.take(this.pending.length);
	}

	public flush(): string {
		if (this.pending.length === 0) {
			return '';
		}
		if (this.decoder === undefined) {
			this.decoder = new TextDecoder(
				looksUtf16le(this.pending)
					? 'utf-16le'
					: scanUtf8(this.pending) === 'valid'
						? 'utf-8'
						: pickFallbackEncoding(this.pending)
			);
		}
		const rest = this.pending;
		this.pending = Buffer.alloc(0);
		return this.decoder.decode(rest);
	}

	private take(length: number): string {
		if (length === 0) {
			return '';
		}
		const head = this.pending.subarray(0, length);
		this.pending = this.pending.subarray(length);
		if (this.decoder === undefined) {
			return head.toString('latin1');
		}
		return this.decoder.decode(head, { stream: true });
	}
}

/**
 * Декодирует готовый буфер вывода процесса целиком.
 */
export function decodeProcessOutput(buffer: Buffer): string {
	const decoder = new ProcessOutputDecoder();
	return decoder.push(buffer) + decoder.flush();
}

/** Кольцевой буфер хвоста строки фиксированного размера. */
class BoundedOutputTail {
	private readonly chunks: string[] = [];
	private totalLength = 0;

	public constructor(private readonly limit: number) {}

	public append(text: string): void {
		if (text.length === 0 || this.limit <= 0) {
			return;
		}
		if (text.length >= this.limit) {
			this.chunks.length = 0;
			this.chunks.push(text.slice(text.length - this.limit));
			this.totalLength = this.limit;
			return;
		}
		this.chunks.push(text);
		this.totalLength += text.length;
		while (this.totalLength > this.limit && this.chunks.length > 0) {
			const excess = this.totalLength - this.limit;
			const head = this.chunks[0];
			if (head.length <= excess) {
				this.chunks.shift();
				this.totalLength -= head.length;
			} else {
				this.chunks[0] = head.slice(excess);
				this.totalLength -= excess;
			}
		}
	}

	public toString(): string {
		return this.chunks.join('');
	}
}

/** Результат выполнения отменяемого процесса. */
export interface CancellableProcessResult {
	success: boolean;
	stdout: string;
	stderr: string;
	exitCode: number;
	cancelled: boolean;
}

/** Программа со списком аргументов: запускается без оболочки. */
export interface ProgramCall {
	file: string;
	args: readonly string[];
}

/** Строка для оболочки дочернего процесса либо программа с аргументами. */
export type ProcessCommand = string | ProgramCall;

/** Команда запуска вместе с её окружением и уборкой. */
export interface CommandRun {
	command: ProcessCommand;
	env?: NodeJS.ProcessEnv;
	onCancel?: () => void | Promise<void>;
	onCancelled?: () => void;
	onExit?: () => void;
}

/** Опции выполнения процесса в Node.js. */
export interface ExecuteProcessOptions {
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	signal?: AbortSignal;
	/** Необязательный таймаут, мс (по умолчанию `undefined` — без ограничения). */
	timeoutMs?: number;
	/** Предел накопления хвоста stdout и stderr, символов/байт (по умолчанию 4 МБ). */
	maxOutputBytes?: number;
	onOutput?: (chunk: string) => void;
	onCancel?: () => void | Promise<void>;
	onCancelled?: () => void;
	onExit?: () => void;
	onWarn?: (message: string) => void;
}

/**
 * Принудительно завершает процесс вместе со всеми дочерними.
 */
export function killProcessTree(pid: number, onWarn?: (message: string) => void): void {
	if (process.platform === 'win32') {
		const fallbackKill = (): void => {
			try {
				process.kill(pid);
			} catch {
				// Процесс уже завершился или недоступен
			}
		};
		try {
			const killer = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], {
				windowsHide: true,
				stdio: 'ignore',
			});
			killer.unref();
			const killTimer = setTimeout(() => {
				try {
					killer.kill();
				} catch {
					// taskkill уже завершился
				}
				onWarn?.(`taskkill для pid ${pid} превысил таймаут ${TASKKILL_TIMEOUT_MS} мс`);
				fallbackKill();
			}, TASKKILL_TIMEOUT_MS);
			killTimer.unref();
			killer.once('error', (error) => {
				clearTimeout(killTimer);
				onWarn?.(`taskkill для pid ${pid} завершился с ошибкой: ${error.message}`);
				fallbackKill();
			});
			killer.once('exit', (code) => {
				clearTimeout(killTimer);
				if (code !== 0) {
					onWarn?.(`taskkill для pid ${pid} завершился с кодом ${code ?? 'null'}`);
					fallbackKill();
				}
			});
		} catch (error) {
			onWarn?.(`Не удалось запустить taskkill для pid ${pid}: ${(error as Error).message}`);
			fallbackKill();
		}
		return;
	}
	try {
		process.kill(-pid, 'SIGTERM');
		setTimeout(() => {
			try {
				process.kill(-pid, 'SIGKILL');
			} catch {
				// Группа процессов уже завершилась
			}
		}, POSIX_KILL_GRACE_MS).unref();
	} catch (error) {
		onWarn?.(`Не удалось завершить группу процессов ${pid}: ${(error as Error).message}`);
	}
}

/**
 * Запускает процесс в Node.js с поддержкой `AbortSignal`, опционального `timeoutMs`
 * и кольцевого буфера хвоста stdout/stderr (по умолчанию 4 МБ).
 */
export function executeProcess(
	command: ProcessCommand,
	options?: ExecuteProcessOptions
): Promise<CancellableProcessResult> {
	return new Promise((settle) => {
		const maxBytes = options?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
		const stdoutTail = new BoundedOutputTail(maxBytes);
		const stderrTail = new BoundedOutputTail(maxBytes);
		let cancelled = false;
		let timedOut = false;
		let settled = false;
		let timeoutTimer: NodeJS.Timeout | undefined;
		let child: ChildProcess | undefined;

		const resolve = (result: CancellableProcessResult): void => {
			try {
				options?.onExit?.();
			} catch (error) {
				options?.onWarn?.(`Уборка после запуска не удалась: ${(error as Error).message}`);
			}
			settle(result);
		};

		if (options?.signal?.aborted) {
			resolve({ success: false, stdout: '', stderr: '', exitCode: -1, cancelled: true });
			return;
		}

		const spawnOptions = {
			cwd: options?.cwd,
			env: options?.env ? { ...process.env, ...options.env } : process.env,
			windowsHide: true,
			detached: process.platform !== 'win32',
		};

		try {
			child = typeof command === 'string'
				? spawn(command, { ...spawnOptions, shell: true })
				: spawn(command.file, command.args, { ...spawnOptions, shell: false });
		} catch (error) {
			const message = (error as Error).message;
			options?.onOutput?.(message);
			resolve({ success: false, stdout: '', stderr: message, exitCode: -1, cancelled: false });
			return;
		}

		const terminateChild = (): void => {
			if (settled || !child || child.exitCode !== null || child.signalCode !== null) {
				return;
			}
			const target = child;
			if (target.pid !== undefined) {
				killProcessTree(target.pid, options?.onWarn);
			} else {
				try {
					target.kill();
				} catch {
					// Процесс уже завершился
				}
			}
		};

		const onAbort = (): void => {
			cancelled = true;
			void Promise.resolve()
				.then(() => options?.onCancel?.())
				.catch((error: unknown) =>
					options?.onWarn?.(`Уборка при отмене не удалась: ${(error as Error).message}`)
				)
				.then(() => {
					terminateChild();
				});
		};

		const finish = (exitCode: number): void => {
			if (settled) {
				return;
			}
			settled = true;
			if (timeoutTimer !== undefined) {
				clearTimeout(timeoutTimer);
				timeoutTimer = undefined;
			}
			options?.signal?.removeEventListener('abort', onAbort);
			if (cancelled) {
				options?.onCancelled?.();
			}
			resolve({
				success: exitCode === 0 && !cancelled && !timedOut,
				stdout: stdoutTail.toString(),
				stderr: stderrTail.toString(),
				exitCode,
				cancelled,
			});
		};

		options?.signal?.addEventListener('abort', onAbort, { once: true });

		if (options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
			timeoutTimer = setTimeout(() => {
				if (settled) {
					return;
				}
				timedOut = true;
				terminateChild();
			}, options.timeoutMs);
			timeoutTimer.unref();
		}

		const stdoutDecoder = new ProcessOutputDecoder();
		const stderrDecoder = new ProcessOutputDecoder();

		child.stdout?.on('data', (chunk: Buffer) => {
			const text = stdoutDecoder.push(chunk);
			if (text !== '') {
				stdoutTail.append(text);
				options?.onOutput?.(text);
			}
		});

		child.stderr?.on('data', (chunk: Buffer) => {
			const text = stderrDecoder.push(chunk);
			if (text !== '') {
				stderrTail.append(text);
				options?.onOutput?.(text);
			}
		});

		child.on('error', (error) => {
			stderrTail.append(error.message);
			options?.onOutput?.(error.message);
			finish(-1);
		});

		child.on('close', (code) => {
			const outRest = stdoutDecoder.flush();
			if (outRest !== '') {
				stdoutTail.append(outRest);
				options?.onOutput?.(outRest);
			}
			const errRest = stderrDecoder.flush();
			if (errRest !== '') {
				stderrTail.append(errRest);
				options?.onOutput?.(errRest);
			}
			finish(code ?? -1);
		});
	});
}

/** Проверяет, жив ли процесс по PID. */
export function processAlive(pid: number): boolean {
	if (pid === process.pid) {
		return true;
	}
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM';
	}
}

/** Сигнал остановки и длительность ожидания выхода процесса, мс. */
export interface StopSignal {
	readonly signal: NodeJS.Signals;
	readonly waitMs: number;
}

export type ExitWaiter = (timeoutMs: number) => Promise<boolean>;
export type SignalSender = (signal: NodeJS.Signals) => void;

/**
 * Последовательно отправляет сигналы остановки до выхода процесса.
 */
export async function signalUntilExit(
	send: SignalSender,
	signals: readonly StopSignal[],
	waitExit: ExitWaiter,
	onRepeat?: (next: StopSignal, previous: StopSignal) => void
): Promise<boolean> {
	let previous: StopSignal | undefined;
	for (const step of signals) {
		if (previous) {
			onRepeat?.(step, previous);
		}
		send(step.signal);
		if (await waitExit(step.waitMs)) {
			return true;
		}
		previous = step;
	}
	return false;
}

/**
 * Создаёт отправитель сигналов по PID для сторонних процессов (игнорирует `ESRCH`).
 */
export function pidSignalSender(pid: number): SignalSender {
	return (signal) => {
		try {
			process.kill(pid, signal);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
				throw error;
			}
		}
	};
}

/** Промис, разрешающийся при выходе дочернего процесса. */
export function childExit(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve();
	}
	return new Promise((resolve) => child.once('exit', () => resolve()));
}

/** Проверяет, разрешается ли промис за `timeoutMs`. */
export function settlesWithin(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<boolean>((resolve) => {
		timer = setTimeout(() => resolve(false), timeoutMs);
	});
	const settled = promise.then(() => true, () => true);
	return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}

/** Ожидает исчезновения стороннего процесса по PID. */
export async function waitProcessGone(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (processAlive(pid)) {
		const left = deadline - Date.now();
		if (left <= 0) {
			return false;
		}
		await new Promise((resolve) => setTimeout(resolve, Math.min(GONE_POLL_INTERVAL_MS, left)));
	}
	return true;
}

function lookupEnvCaseInsensitive(env: NodeJS.ProcessEnv, name: string): string | undefined {
	const key = Object.keys(env).find((candidate) => candidate.toUpperCase() === name);
	return key === undefined ? undefined : env[key];
}

function isExecutableFileSync(file: string): boolean {
	try {
		if (!fs.statSync(file).isFile()) {
			return false;
		}
		if (process.platform !== 'win32') {
			fs.accessSync(file, fs.constants.X_OK);
		}
		return true;
	} catch {
		return false;
	}
}

async function isExecutableFileAsync(file: string): Promise<boolean> {
	try {
		const stat = await fsp.stat(file);
		if (!stat.isFile()) {
			return false;
		}
		if (process.platform !== 'win32') {
			await fsp.access(file, fs.constants.X_OK);
		}
		return true;
	} catch {
		return false;
	}
}

function executableCandidates(base: string, env: NodeJS.ProcessEnv): string[] {
	if (process.platform === 'win32' && path.extname(base) === '') {
		const extensions = (lookupEnvCaseInsensitive(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD')
			.split(';')
			.filter((ext) => ext !== '');
		return extensions.map((ext) => base + ext.toLowerCase());
	}
	return [base];
}

/**
 * Синхронно находит исполняемый файл по `PATH` / `PATHEXT` (или относительно `cwd`).
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv, cwd = process.cwd()): string | undefined {
	if (path.isAbsolute(name) || name.includes('/') || name.includes(path.sep)) {
		return executableCandidates(path.resolve(cwd, name), env).find(isExecutableFileSync);
	}
	for (const dir of (lookupEnvCaseInsensitive(env, 'PATH') ?? '').split(path.delimiter)) {
		if (dir.trim() === '') {
			continue;
		}
		const found = executableCandidates(path.join(dir.replace(/^"(.*)"$/, '$1'), name), env).find(isExecutableFileSync);
		if (found) {
			return found;
		}
	}
	return undefined;
}

/**
 * Асинхронно находит исполняемый файл по `PATH` / `PATHEXT` (без `sync_fs`).
 */
export async function findExecutableAsync(
	name: string,
	env: NodeJS.ProcessEnv,
	cwd = process.cwd()
): Promise<string | undefined> {
	if (path.isAbsolute(name) || name.includes('/') || name.includes(path.sep)) {
		for (const candidate of executableCandidates(path.resolve(cwd, name), env)) {
			if (await isExecutableFileAsync(candidate)) {
				return candidate;
			}
		}
		return undefined;
	}
	for (const dir of (lookupEnvCaseInsensitive(env, 'PATH') ?? '').split(path.delimiter)) {
		if (dir.trim() === '') {
			continue;
		}
		for (const candidate of executableCandidates(path.join(dir.replace(/^"(.*)"$/, '$1'), name), env)) {
			if (await isExecutableFileAsync(candidate)) {
				return candidate;
			}
		}
	}
	return undefined;
}
