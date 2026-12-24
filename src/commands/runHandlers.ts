/**
 * Функциональные обработчики прямого запуска 1С:Предприятия и Конфигуратора (`0 *Sync(`).
 *
 * @module commands/runHandlers
 */

import { spawn } from 'node:child_process';
import { parseAllowedDbs, parseProtectedIbPatterns } from '../features/configuration/incrementalSyncCore';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import { getRunDesignerCommandName, getRunEnterpriseCommandName } from '../features/tools/toolsModel';
import { runWithHooks } from '../shared/hooks/hooksEngine';
import { confirmGuiCommandInRemote } from '../shared/runtime/environmentDiagnostics';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/runtime/executionContracts';
import { projectPlatformRoots, projectPlatformVersion } from '../shared/runtime/platformConfig';
import { resolvePlatformBinaryInRoots } from '../shared/runtime/platformLocator';
import { logger, notifyQuiet } from '../shared/runtime/structuredLogger';
import { runCancellableCommand } from '../shared/runtime/vscodeProcessRunner';
import { needsXvfbWrapper } from '../shared/vanessaComponent';
import { resolveDirectPlatformBinary } from '../shared/yaxunitDirectCore';
import {
	commandError,
	createCommandContext,
	ensureProjectCwd,
	ensureWorkspace,
	readDotEnvMap,
	reportUnavailable,
} from './commandExecutor';
import { buildNative1cRunCall } from './runCommandsCore';

const log = logger.scope('commands');

interface ResolvedRunConnection {
	ibConnection: string;
	ibUser: string;
	ibPassword: string;
	envMap: Map<string, string>;
}

async function resolveConnection(
	workspaceRoot: string,
	opts?: CommandExecutionOptions
): Promise<ResolvedRunConnection> {
	const ctx = createCommandContext(undefined, opts);
	const envMap = await readDotEnvMap(workspaceRoot);
	const explicitConn =
		opts?.ibConnection?.trim() ||
		envMap.get('DEV_IB_CONNECTION')?.trim() ||
		envMap.get('IB_CONNECTION')?.trim() ||
		envMap.get('ONEC_IB_CONNECTION')?.trim() ||
		'';
	const ibConnection = explicitConn || ((await ctx.runtime.getIbConnectionValue(workspaceRoot)) ?? '');
	const fallbackCreds = explicitConn ? undefined : await ctx.runtime.getIbCredentials(workspaceRoot);
	const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
	const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';
	return { ibConnection, ibUser, ibPassword, envMap };
}

async function launchClient(
	mode: 'ENTERPRISE' | 'DESIGNER',
	tool: '1cv8c' | '1cv8',
	commandId: string,
	title: string,
	opts?: CommandExecutionOptions,
	executePath?: string,
	cParam?: string
): Promise<StructuredCommandResult | void> {
	const ctx = createCommandContext(undefined, opts);
	const cwd = ensureProjectCwd(ctx);
	if (!cwd) {
		if (opts?.wait === true) {
			return commandError('Укажите projectPath или откройте рабочую область с проектом 1С');
		}
		ensureWorkspace(ctx);
		return;
	}
	if (opts?.wait !== true && !(await confirmGuiCommandInRemote(title))) {
		return;
	}

	try {
		const conn = await resolveConnection(cwd, opts);
		const explicitBinDir = conn.envMap.get('ONEC_BIN_PATH');
		const requestedVersion = projectPlatformVersion(cwd);
		const platformRoots = projectPlatformRoots(cwd);
		const platformBin = explicitBinDir
			? resolveDirectPlatformBinary(platformRoots, tool, explicitBinDir)
			: (resolvePlatformBinaryInRoots(platformRoots, tool, { requestedVersion }) ??
				resolveDirectPlatformBinary(platformRoots, tool));
		if (!platformBin) {
			return reportUnavailable(
				`Не найден исполняемый файл ${tool}. Задайте ONEC_BIN_PATH в .env или 1c-agy-tools.platform.path.`,
				opts
			);
		}

		const program = buildNative1cRunCall({
			mode,
			platformBin,
			connectionString: conn.ibConnection,
			ibUser: conn.ibUser,
			ibPassword: conn.ibPassword,
			executePath,
			cParam,
			useXvfb: needsXvfbWrapper(),
			forbiddenSyncConnection: conn.envMap.get('SYNC_IB_CONNECTION'),
			protectedPatterns: parseProtectedIbPatterns(conn.envMap.get('PROTECTED_IB_PATTERNS')),
			allowedDbs: parseAllowedDbs(conn.envMap.get('RUNTIME_1C_ALLOWED_DBS')),
		});
		const secrets = conn.ibPassword ? [conn.ibPassword] : [];
		log.info(`${title}: ${maskSecrets(`${program.file} ${program.args.join(' ')}`, secrets)}`);

		if (opts?.wait === true) {
			return await runWithHooks({
				commandId,
				cwd,
				args: [...program.args],
				workspaceRoot: cwd,
				run: async () => {
					const res = await runCancellableCommand(program, { cwd });
					return {
						success: res.success,
						exitCode: res.exitCode,
						stdout: maskSecrets(res.stdout, secrets),
						stderr: maskSecrets(res.stderr, secrets),
					};
				},
			});
		}

		await runWithHooks({
			commandId,
			cwd,
			args: [...program.args],
			workspaceRoot: cwd,
			run: async () => {
				const child = spawn(program.file, [...program.args], {
					cwd,
					detached: true,
					stdio: 'ignore',
				});
				child.unref();
				return { success: true, exitCode: 0, stdout: '', stderr: '' };
			},
		});
		notifyQuiet(`${title}: процесс запущен`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		log.error(message);
		return reportUnavailable(message, opts);
	}
}

/** Запускает 1С:Предприятие напрямую через `1cv8c`. */
export async function runEnterprise(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
	const commandName = getRunEnterpriseCommandName();
	const execute =
		typeof opts?.execute === 'string' && opts.execute.trim() !== '' ? opts.execute.trim() : undefined;
	const command =
		typeof opts?.command === 'string' && opts.command.trim() !== '' ? opts.command.trim() : undefined;
	return launchClient('ENTERPRISE', '1cv8c', commandName.id, commandName.title, opts, execute, command);
}

/** Запускает Конфигуратор 1С напрямую через `1cv8`. */
export async function runDesigner(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
	const commandName = getRunDesignerCommandName();
	return launchClient('DESIGNER', '1cv8', commandName.id, commandName.title, opts);
}
