import { spawn } from 'node:child_process';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { BaseCommand } from './baseCommand';
import { buildNative1cRunCall } from './runCommandsCore';
import { parseAllowedDbs, parseProtectedIbPatterns } from '../features/configuration/incrementalSyncCore';
import { maskSecrets } from '../features/repoSync/repoSyncCore';
import { getRunDesignerCommandName, getRunEnterpriseCommandName } from '../features/tools/commandNames';
import { runCancellableCommand } from '../shared/cancellableProcess';
import type { CommandExecutionOptions, StructuredCommandResult } from '../shared/commandExecutionTypes';
import { runWithHooks } from '../shared/commandHooks';
import { parseDotEnv } from '../shared/dotEnv';
import { logger } from '../shared/logger';
import { notifyQuiet } from '../shared/notify';
import { resolvePlatformBinaryInRoots } from '../shared/platformBinary';
import { projectPlatformRoots, projectPlatformVersion } from '../shared/platformSettings';
import { confirmGuiCommandInRemote } from '../shared/remoteEnv';
import { needsXvfbWrapper } from '../shared/vanessaComponent';
import { resolveDirectPlatformBinary } from '../shared/yaxunitDirectCore';

const log = logger.scope('commands');

interface ResolvedRunConnection {
	ibConnection: string;
	ibUser: string;
	ibPassword: string;
	envMap: Map<string, string>;
}

/**
 * Команды запуска 1С:Предприятия и Конфигуратора напрямую через бинарники платформы.
 */
export class RunCommands extends BaseCommand {
	private async readEnvMap(workspaceRoot: string): Promise<Map<string, string>> {
		const dotEnvPath = path.join(workspaceRoot, '.env');
		if (!fssync.existsSync(dotEnvPath)) {
			return new Map();
		}
		try {
			return parseDotEnv(await fs.readFile(dotEnvPath, 'utf8'), (name) => process.env[name]);
		} catch {
			return new Map();
		}
	}

	private async resolveConnection(
		workspaceRoot: string,
		opts?: CommandExecutionOptions
	): Promise<ResolvedRunConnection> {
		const envMap = await this.readEnvMap(workspaceRoot);
		const explicitConn = opts?.ibConnection?.trim()
			|| envMap.get('DEV_IB_CONNECTION')?.trim()
			|| envMap.get('IB_CONNECTION')?.trim()
			|| envMap.get('ONEC_IB_CONNECTION')?.trim()
			|| '';
		const ibConnection = explicitConn || (await this.runtime.getIbConnectionValue(workspaceRoot) ?? '');
		const fallbackCreds = explicitConn ? undefined : await this.runtime.getIbCredentials(workspaceRoot);
		const ibUser = envMap.get('DEV_IB_USER') ?? envMap.get('IB_USER') ?? fallbackCreds?.user ?? '';
		const ibPassword = envMap.get('DEV_IB_PASSWORD') ?? envMap.get('IB_PASSWORD') ?? fallbackCreds?.password ?? '';
		return { ibConnection, ibUser, ibPassword, envMap };
	}

	/**
	 * Запускает 1С:Предприятие напрямую через `1cv8c`.
	 */
	async runEnterprise(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const commandName = getRunEnterpriseCommandName();
		const execute = typeof opts?.execute === 'string' && opts.execute.trim() !== ''
			? opts.execute.trim()
			: undefined;
		const command = typeof opts?.command === 'string' && opts.command.trim() !== ''
			? opts.command.trim()
			: undefined;
		return this.launchClient('ENTERPRISE', '1cv8c', commandName.id, commandName.title, opts, execute, command);
	}

	/**
	 * Запускает Конфигуратор 1С напрямую через `1cv8`.
	 */
	async runDesigner(opts?: CommandExecutionOptions): Promise<StructuredCommandResult | void> {
		const commandName = getRunDesignerCommandName();
		return this.launchClient('DESIGNER', '1cv8', commandName.id, commandName.title, opts);
	}

	private async launchClient(
		mode: 'ENTERPRISE' | 'DESIGNER',
		tool: '1cv8c' | '1cv8',
		commandId: string,
		title: string,
		opts?: CommandExecutionOptions,
		executePath?: string,
		cParam?: string
	): Promise<StructuredCommandResult | void> {
		const cwd = this.getExecutionCwd(opts);
		if (!cwd) {
			if (opts?.wait === true) {
				return this.executionError('Укажите projectPath или откройте рабочую область с проектом 1С');
			}
			this.ensureWorkspace();
			return;
		}
		if (opts?.wait !== true && !(await confirmGuiCommandInRemote(title))) {
			return;
		}

		try {
			const conn = await this.resolveConnection(cwd, opts);
			const explicitBinDir = conn.envMap.get('ONEC_BIN_PATH');
			const requestedVersion = projectPlatformVersion(cwd);
			const platformRoots = projectPlatformRoots(cwd);
			const platformBin = explicitBinDir
				? resolveDirectPlatformBinary(platformRoots, tool, explicitBinDir)
				: (resolvePlatformBinaryInRoots(platformRoots, tool, { requestedVersion })
					?? resolveDirectPlatformBinary(platformRoots, tool));
			if (!platformBin) {
				return this.reportUnavailable(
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
			return this.reportUnavailable(message, opts);
		}
	}
}
