/**
 * Чистый Node-движок хуков команд: модель `.agt/hooks.json`, сериализация,
 * mtime-кэш конфигурации и выполнение pre/post/onError фаз.
 *
 * Не импортирует `vscode` напрямую и не использует синхронных операций ФС (`*Sync`).
 *
 * @module shared/hooks/hooksEngine
 */

import { exec } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { AGT_HOOKS_REL_PATH, HOOKS_SCHEMA, projectStatePath } from '../projectStateDir';
import { projectRootKey } from '../workspace/projectDiscovery';

const execAsync = promisify(exec);

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_HOOK_BUFFER = 10 * 1024 * 1024;
const FALLBACK_TRUST_ERROR = 'Действие заблокировано: рабочая область не помечена как доверенная.';

/** Фаза выполнения шага хука. */
export type HookPhase = 'pre' | 'post' | 'onError';

/** Все фазы хука в порядке отображения. */
export const HOOK_PHASES: HookPhase[] = ['pre', 'post', 'onError'];

/** Путь к файлу хуков относительно корня проекта. */
export const HOOKS_FILE_REL_PATH = AGT_HOOKS_REL_PATH;

/** Ключ wildcard-секции, действующей на все команды. */
export const HOOKS_WILDCARD = '*';

/** Текущая версия формата файла `.agt/hooks.json`. */
export const HOOKS_FILE_VERSION = 1;

/** Шаг хука: командная строка с параметрами выполнения. */
export interface HookAction {
	command: string;
	continueOnError?: boolean;
	timeout?: number;
}

/** Шаги одной команды по фазам. */
export type HookEntry = Partial<Record<HookPhase, HookAction[]>>;

/** Нормализованная модель `.agt/hooks.json`. */
export interface HooksModel {
	version?: number;
	hooks: Record<string, HookEntry>;
}

/** Параметры запуска терминальной задачи под управлением хуков. */
export interface TerminalHookOptions {
	commandId: string;
	cwd: string;
	args: string[];
	workspaceRoot: string;
}

type CommandResult = { success: boolean; exitCode: number } | void;

/** Параметры запуска команды с pre/post/onError-хуками. */
export interface RunWithHooksOptions<T extends CommandResult> {
	commandId: string;
	cwd: string;
	args: string[];
	workspaceRoot: string;
	run: () => Promise<T>;
}

type HookStepInput = string | HookAction;

interface RawHookEntry {
	pre?: HookStepInput | HookStepInput[];
	post?: HookStepInput | HookStepInput[];
	onError?: HookStepInput | HookStepInput[];
}

interface RawHooksConfig {
	version?: number;
	hooks?: Record<string, RawHookEntry>;
}

interface CachedHooks {
	stamp: string;
	config: RawHooksConfig | undefined;
}

const configCache = new Map<string, CachedHooks>();

function getHooksLogger(): { info(msg: string): void; warn(msg: string): void } | undefined {
	try {
		const mod = require('../runtime/structuredLogger') as {
			logger?: { scope(name: string): { info(msg: string): void; warn(msg: string): void } };
		};
		return mod.logger?.scope('hooks');
	} catch {
		return undefined;
	}
}

function checkUntrustedWorkspace(actionLabel: string): string | undefined {
	try {
		const adapter = require('../workspace/projectContextAdapter') as {
			untrustedWorkspaceBlocks?: (action: string) => boolean;
			WORKSPACE_TRUST_REQUIRED?: string;
		};
		if (adapter.untrustedWorkspaceBlocks?.(actionLabel)) {
			return adapter.WORKSPACE_TRUST_REQUIRED ?? FALLBACK_TRUST_ERROR;
		}
	} catch {
		// Pure Node test context without vscode
	}
	return undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function sanitizeHookAction(raw: unknown): HookAction | undefined {
	if (typeof raw === 'string') {
		return { command: raw.trim() };
	}
	if (!isPlainRecord(raw) || typeof raw.command !== 'string') {
		return undefined;
	}
	const action: HookAction = { command: raw.command.trim() };
	if (raw.continueOnError === true) {
		action.continueOnError = true;
	}
	if (typeof raw.timeout === 'number' && Number.isFinite(raw.timeout) && raw.timeout > 0) {
		action.timeout = raw.timeout;
	}
	return action;
}

function sanitizeHookSteps(raw: unknown): HookAction[] {
	const items = Array.isArray(raw) ? raw : [raw];
	return items.map(sanitizeHookAction).filter((item): item is HookAction => item !== undefined);
}

/** Приводит сырой JSON файла хуков к нормализованной модели. */
export function normalizeHooks(raw: unknown): HooksModel {
	const source = isPlainRecord(raw) && isPlainRecord(raw.hooks) ? raw.hooks : {};
	const hooks: Record<string, HookEntry> = {};
	for (const [commandId, rawEntry] of Object.entries(source)) {
		if (!isPlainRecord(rawEntry)) {
			continue;
		}
		const entry: HookEntry = {};
		for (const phase of HOOK_PHASES) {
			if (rawEntry[phase] === undefined) {
				continue;
			}
			const steps = sanitizeHookSteps(rawEntry[phase]);
			if (steps.length > 0) {
				entry[phase] = steps;
			}
		}
		if (Object.keys(entry).length > 0) {
			hooks[commandId] = entry;
		}
	}
	return { version: HOOKS_FILE_VERSION, hooks };
}

/** Сериализует модель хуков в компактный JSON со ссылкой на JSON-схему. */
export function serializeHooks(model: HooksModel): string {
	const hooks: Record<string, Record<string, unknown>> = {};
	for (const [commandId, entry] of Object.entries(model.hooks)) {
		const compact: Record<string, unknown> = {};
		for (const phase of HOOK_PHASES) {
			const steps = entry[phase];
			if (!steps || steps.length === 0) {
				continue;
			}
			const items = steps.map((step) =>
				step.continueOnError === undefined && step.timeout === undefined ? step.command : step
			);
			compact[phase] = items.length === 1 ? items[0] : items;
		}
		if (Object.keys(compact).length > 0) {
			hooks[commandId] = compact;
		}
	}
	const payload = { $schema: HOOKS_SCHEMA, version: HOOKS_FILE_VERSION, hooks };
	return `${JSON.stringify(payload, null, 4)}\n`;
}

/** Полный путь к `.agt/hooks.json` проекта. */
export function hooksFilePath(workspaceRoot: string): string {
	return projectStatePath(workspaceRoot, 'hooks.json');
}

/** Читает и нормализует хуки проекта. */
export async function readHooks(workspaceRoot: string): Promise<HooksModel> {
	try {
		const text = await fs.readFile(hooksFilePath(workspaceRoot), 'utf8');
		return normalizeHooks(JSON.parse(stripBom(text)));
	} catch {
		return { version: HOOKS_FILE_VERSION, hooks: {} };
	}
}

/** Записывает хуки проекта в `.agt/hooks.json`. */
export async function writeHooks(workspaceRoot: string, model: HooksModel): Promise<void> {
	const target = hooksFilePath(workspaceRoot);
	await fs.mkdir(path.dirname(target), { recursive: true });
	await fs.writeFile(target, serializeHooks(model), 'utf8');
}

/** Краткое описание числа шагов по фазам для подписи в дереве. */
export function describeHookEntry(entry: HookEntry): string {
	const labels: Record<HookPhase, string> = { pre: 'до', post: 'после', onError: 'при ошибке' };
	const parts: string[] = [];
	for (const phase of HOOK_PHASES) {
		const steps = entry[phase];
		if (steps && steps.length > 0) {
			parts.push(`${labels[phase]} ${steps.length}`);
		}
	}
	return parts.join(', ');
}

/** Сбрасывает кэш разобранного файла хуков для корня проекта. */
export function invalidateHooksCache(workspaceRoot: string): void {
	configCache.delete(projectRootKey(workspaceRoot));
}

async function loadRawConfig(workspaceRoot: string): Promise<RawHooksConfig | undefined> {
	const key = projectRootKey(workspaceRoot);
	const file = hooksFilePath(workspaceRoot);
	let stamp: string;
	try {
		const stat = await fs.stat(file);
		stamp = `${stat.mtimeMs}:${stat.size}`;
	} catch {
		configCache.delete(key);
		return undefined;
	}
	const cached = configCache.get(key);
	if (cached?.stamp === stamp) {
		return cached.config;
	}
	let config: RawHooksConfig | undefined;
	try {
		config = JSON.parse(stripBom(await fs.readFile(file, 'utf8'))) as RawHooksConfig;
	} catch {
		config = undefined;
	}
	configCache.set(key, { stamp, config });
	return config;
}

function resolveRawEntry(config: RawHooksConfig, commandId: string): RawHookEntry | undefined {
	const hooks = config.hooks ?? {};
	return hooks[commandId] ?? hooks[HOOKS_WILDCARD];
}

function expandHookSteps(step: HookStepInput | HookStepInput[] | undefined): HookAction[] {
	if (!step) {
		return [];
	}
	const arr = Array.isArray(step) ? step : [step];
	return arr.map((item) => (typeof item === 'string' ? { command: item } : item));
}

async function runShellHookStep(
	step: HookAction,
	env: NodeJS.ProcessEnv,
	cwd: string
): Promise<{ exitCode: number; output: string }> {
	const blocked = checkUntrustedWorkspace(`хук: ${step.command}`);
	if (blocked !== undefined) {
		return { exitCode: 1, output: blocked };
	}
	const timeoutMs = (step.timeout ?? DEFAULT_TIMEOUT_MS / 1000) * 1000;
	try {
		const { stdout, stderr } = await execAsync(step.command, {
			cwd,
			env,
			timeout: timeoutMs,
			maxBuffer: MAX_HOOK_BUFFER,
			windowsHide: true,
		});
		return { exitCode: 0, output: [stdout, stderr].filter(Boolean).join('\n') };
	} catch (error: unknown) {
		const errObj = error as { code?: number; stdout?: string; stderr?: string };
		return {
			exitCode: errObj.code ?? 1,
			output: [errObj.stdout, errObj.stderr].filter(Boolean).join('\n'),
		};
	}
}

async function executePhase(
	steps: HookAction[],
	env: NodeJS.ProcessEnv,
	cwd: string,
	phaseName: HookPhase
): Promise<boolean> {
	const log = getHooksLogger();
	for (const step of steps) {
		if (step.command.trim() === '') {
			continue;
		}
		log?.info(`[${phaseName}] ${step.command}`);
		const { exitCode, output } = await runShellHookStep(step, env, cwd);
		if (output) {
			for (const line of output.split('\n')) {
				if (line.trim()) {
					log?.info(`[${phaseName}] ${line}`);
				}
			}
		}
		if (exitCode !== 0) {
			log?.warn(`[${phaseName}] завершился с кодом ${exitCode}`);
			if (!step.continueOnError) {
				return false;
			}
		}
	}
	return true;
}

function buildHookEnv(
	commandId: string,
	cwd: string,
	args: string[],
	phase: HookPhase,
	exitCode?: number
): NodeJS.ProcessEnv {
	return {
		...process.env,
		AGY_COMMAND_ID: commandId,
		AGY_CWD: cwd,
		AGY_ARGS: args.join(' '),
		AGY_PHASE: phase,
		...(exitCode !== undefined ? { AGY_EXIT_CODE: String(exitCode) } : {}),
	};
}

async function dispatchTerminalBody(opts: {
	runTracked: () => Promise<number>;
	runUntracked: () => void | Promise<void>;
	trackCompletion?: boolean;
}): Promise<void> {
	if (opts.trackCompletion) {
		await opts.runTracked();
		return;
	}
	await opts.runUntracked();
}

/** Оборачивает запуск терминальной задачи в pre/post/onError-хуки. */
export async function runHooksAroundTerminalTask(
	opts: TerminalHookOptions & {
		runTracked: () => Promise<number>;
		runUntracked: () => void | Promise<void>;
		trackCompletion?: boolean;
	}
): Promise<void> {
	const { commandId, cwd, args, workspaceRoot } = opts;
	const config = await loadRawConfig(workspaceRoot);
	const entry = config ? resolveRawEntry(config, commandId) : undefined;
	if (!entry) {
		await dispatchTerminalBody(opts);
		return;
	}

	const preSteps = expandHookSteps(entry.pre);
	const postSteps = expandHookSteps(entry.post);
	const onErrorSteps = expandHookSteps(entry.onError);

	if (preSteps.length > 0) {
		const ok = await executePhase(preSteps, buildHookEnv(commandId, cwd, args, 'pre'), cwd, 'pre');
		if (!ok) {
			if (onErrorSteps.length > 0) {
				await executePhase(onErrorSteps, buildHookEnv(commandId, cwd, args, 'onError', 1), cwd, 'onError');
			}
			return;
		}
	}

	if (postSteps.length === 0 && onErrorSteps.length === 0) {
		await dispatchTerminalBody(opts);
		return;
	}

	const exitCode = await opts.runTracked();
	if (exitCode === 0) {
		if (postSteps.length > 0) {
			await executePhase(postSteps, buildHookEnv(commandId, cwd, args, 'post', exitCode), cwd, 'post');
		}
	} else if (onErrorSteps.length > 0) {
		await executePhase(onErrorSteps, buildHookEnv(commandId, cwd, args, 'onError', exitCode), cwd, 'onError');
	}
}

/** Выполняет команду в обрамлении pre/post/onError-хуков. */
export async function runWithHooks<T extends CommandResult>(
	opts: RunWithHooksOptions<T>
): Promise<T | undefined> {
	const { commandId, cwd, args, workspaceRoot } = opts;
	const config = await loadRawConfig(workspaceRoot);
	const entry = config ? resolveRawEntry(config, commandId) : undefined;
	if (!entry) {
		return opts.run();
	}

	const preSteps = expandHookSteps(entry.pre);
	const postSteps = expandHookSteps(entry.post);
	const onErrorSteps = expandHookSteps(entry.onError);

	if (preSteps.length > 0) {
		const shouldProceed = await executePhase(preSteps, buildHookEnv(commandId, cwd, args, 'pre'), cwd, 'pre');
		if (!shouldProceed) {
			if (onErrorSteps.length > 0) {
				await executePhase(onErrorSteps, buildHookEnv(commandId, cwd, args, 'onError', 1), cwd, 'onError');
			}
			return undefined;
		}
	}

	let result: T;
	let commandExitCode = 0;
	let commandFailed = false;
	try {
		result = await opts.run();
		const outcome = result as { success?: boolean; exitCode?: number } | undefined;
		if (outcome && outcome.success === false) {
			commandFailed = true;
			commandExitCode = outcome.exitCode ?? 1;
		}
	} catch (error) {
		commandExitCode = 1;
		if (onErrorSteps.length > 0) {
			await executePhase(onErrorSteps, buildHookEnv(commandId, cwd, args, 'onError', commandExitCode), cwd, 'onError');
		}
		throw error;
	}

	if (commandFailed) {
		if (onErrorSteps.length > 0) {
			await executePhase(onErrorSteps, buildHookEnv(commandId, cwd, args, 'onError', commandExitCode), cwd, 'onError');
		}
	} else if (postSteps.length > 0) {
		await executePhase(postSteps, buildHookEnv(commandId, cwd, args, 'post', commandExitCode), cwd, 'post');
	}

	return result;
}

/** Выполняет шаги выбранной фазы хука вхолостую (проверка из редактора хуков). */
export async function runHookPhaseDry(
	workspaceRoot: string,
	commandId: string,
	phase: HookPhase
): Promise<{ success: boolean; output: string }> {
	const config = await loadRawConfig(workspaceRoot);
	const entry = config ? resolveRawEntry(config, commandId) : undefined;
	const steps = expandHookSteps(entry?.[phase]);
	if (steps.length === 0) {
		return { success: true, output: 'шагов нет' };
	}

	const lines: string[] = [];
	const env = { ...process.env, ONEC_PROJECT_PATH: workspaceRoot, ONEC_COMMAND_ID: commandId };
	for (const step of steps) {
		if (step.command.trim() === '') {
			continue;
		}
		lines.push(`> ${step.command}`);
		const { exitCode, output } = await runShellHookStep(step, env, workspaceRoot);
		if (output.trim() !== '') {
			lines.push(output.trim());
		}
		if (exitCode !== 0) {
			lines.push(`шаг завершился с кодом ${exitCode}`);
			if (step.continueOnError !== true) {
				return { success: false, output: lines.join('\n') };
			}
		}
	}
	return { success: true, output: lines.join('\n') };
}
