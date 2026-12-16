/**
 * Чистый конструктор прямого (direct) запуска YAxUnit через `1cv8c` / `1cv8`
 * без OneScript и `vanessa-runner` (для Windows и Linux, включая headless `xvfb-run`).
 * Не зависит от VS Code API и покрывается модульными тестами `node --test`.
 *
 * @module yaxunitDirectCore
 */

import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	assertSafeDevIbConnection,
} from '../features/configuration/incrementalSyncCore';
import { parseIbConnectionArgs } from '../features/repoSync/repoSyncCore';
import type { ProgramCall } from './cancellableProcess';
import { platformBinaryFileName, resolvePlatformBinaryInRoots, type PlatformTool } from './platformBinary';

export interface YaxunitFilter {
	extensions?: readonly string[];
	modules?: readonly string[];
	tests?: readonly string[];
}

export interface YaxunitDirectConfigInput {
	baseConfig?: Record<string, unknown>;
	filter: YaxunitFilter;
	reportPath: string;
	logFilePath?: string;
	exitCodePath?: string;
	projectPath?: string;
}

export interface YaxunitDirectProgramOptions {
	platformBin: string;
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	configPath: string;
	ordinaryApp?: boolean;
	outLogPath?: string;
	additionalArgs?: string | readonly string[];
	useXvfb?: boolean;
	forbiddenSyncConnection?: string;
	protectedPatterns?: readonly string[];
	allowedDbs?: readonly string[];
}

/**
 * Разбирает строку дополнительных аргументов CLI с учётом кавычек (без запуска shell).
 */
export function parseAdditionalCliArgs(raw?: string | readonly string[]): string[] {
	if (!raw) {
		return [];
	}
	if (Array.isArray(raw)) {
		return raw.map((item) => String(item).trim()).filter(Boolean);
	}
	const text = String(raw).trim();
	if (!text) {
		return [];
	}

	const result: string[] = [];
	let current = '';
	let quote: '"' | "'" | undefined;
	let escaping = false;

	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (escaping) {
			current += ch;
			escaping = false;
			continue;
		}
		if (ch === '\\' && quote === '"') {
			escaping = true;
			continue;
		}
		if (quote) {
			if (ch === quote) {
				quote = undefined;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (/\s/.test(ch)) {
			if (current.length > 0) {
				result.push(current);
				current = '';
			}
			continue;
		}
		current += ch;
	}

	if (current.length > 0) {
		result.push(current);
	}
	return result;
}

/**
 * Формирует JSON-конфигурацию для прямого запуска YAxUnit (`/C RunUnitTests=<config.json>`),
 * сохраняя пользовательские настройки из `baseConfig` и подставляя актуальный фильтр и пути отчётов.
 */
export function buildYaxunitDirectConfig(input: YaxunitDirectConfigInput): Record<string, unknown> {
	const base = input.baseConfig ?? {};
	const baseFilter =
		base.filter && typeof base.filter === 'object' && !Array.isArray(base.filter)
			? (base.filter as Record<string, unknown>)
			: {};
	const baseLogging =
		base.logging && typeof base.logging === 'object' && !Array.isArray(base.logging)
			? (base.logging as Record<string, unknown>)
			: {};

	const extensions = input.filter.extensions?.filter(Boolean) ?? [];
	const modules = input.filter.modules?.filter(Boolean) ?? [];
	const tests = input.filter.tests?.filter(Boolean) ?? [];

	const config: Record<string, unknown> = {
		...base,
		reportFormat: 'jUnit',
		reportPath: input.reportPath,
		closeAfterTests: true,
		showReport: false,
		logging: {
			...baseLogging,
			...(input.logFilePath ? { file: input.logFilePath } : {}),
			console: typeof baseLogging.console === 'boolean' ? baseLogging.console : true,
		},
		filter: {
			...baseFilter,
			extensions: extensions.length > 0 ? extensions : null,
			modules: modules.length > 0 ? modules : null,
			tests: tests.length > 0 ? tests : null,
		},
	};

	if (input.exitCodePath) {
		config.exitCode = input.exitCodePath;
	}
	if (input.projectPath) {
		config.projectPath = input.projectPath;
	}

	return config;
}

/**
 * Формирует безопасный `ProgramCall` (`shell: false`) для нативного запуска YAxUnit в 1С.
 * Блокирует запуск на сервисных базах `*-STR`, `SYNC_IB_CONNECTION` и защищённых ИБ `PROTECTED_IB_PATTERNS`.
 */
export function buildYaxunitDirectProgramCall(options: YaxunitDirectProgramOptions): ProgramCall {
	assertSafeDevIbConnection(
		options.connectionString,
		options.forbiddenSyncConnection,
		options.protectedPatterns,
		options.allowedDbs
	);

	const connArgs = parseIbConnectionArgs(options.connectionString);
	const args1c: string[] = ['ENTERPRISE', ...connArgs];

	if (options.ibUser?.trim()) {
		args1c.push('/N', options.ibUser.trim());
	}
	if (options.ibPassword !== undefined && options.ibPassword !== '') {
		args1c.push('/P', options.ibPassword);
	}

	args1c.push('/DisableStartupDialogs', '/DisableStartupMessages', '/DisableSplash');

	if (options.ordinaryApp) {
		args1c.push('/RunModeOrdinaryApplication');
	}

	args1c.push('/C', `RunUnitTests=${options.configPath}`);

	if (options.outLogPath?.trim()) {
		args1c.push('/Out', options.outLogPath.trim());
	}

	args1c.push(...parseAdditionalCliArgs(options.additionalArgs));

	if (options.useXvfb) {
		return {
			file: 'xvfb-run',
			args: ['-a', options.platformBin, ...args1c],
		};
	}

	return {
		file: options.platformBin,
		args: args1c,
	};
}

/**
 * Разрешает путь к исполняемому файлу 1С (`1cv8c` / `1cv8`) из `ONEC_BIN_PATH` или корней платформы.
 */
export function resolveDirectPlatformBinary(
	platformRoots: readonly string[],
	preferredTool: PlatformTool,
	onecBinEnv?: string
): string | undefined {
	const trimmed = onecBinEnv?.trim();
	if (trimmed) {
		const binName = platformBinaryFileName(preferredTool, process.platform);
		const fallbackName = platformBinaryFileName('1cv8', process.platform);
		const dirBase = fssync.existsSync(trimmed) && fssync.statSync(trimmed).isFile()
			? path.dirname(trimmed)
			: trimmed;

		for (const candidate of [
			path.join(dirBase, binName),
			path.join(dirBase, 'bin', binName),
			trimmed,
			path.join(dirBase, fallbackName),
			path.join(dirBase, 'bin', fallbackName),
		]) {
			if (candidate && fssync.existsSync(candidate) && fssync.statSync(candidate).isFile()) {
				return candidate;
			}
		}
	}

	return (
		resolvePlatformBinaryInRoots(platformRoots, preferredTool) ??
		(preferredTool !== '1cv8' ? resolvePlatformBinaryInRoots(platformRoots, '1cv8') : undefined)
	);
}

/**
 * Читает числовой код возврата YAxUnit из файла `exitCode`.
 */
export async function readYaxunitExitCode(exitCodePath: string): Promise<number | undefined> {
	if (!exitCodePath || !fssync.existsSync(exitCodePath)) {
		return undefined;
	}
	try {
		const raw = (await fs.readFile(exitCodePath, 'utf8')).replace(/^\uFEFF/, '').trim();
		if (!raw) {
			return undefined;
		}
		const num = Number.parseInt(raw, 10);
		return Number.isFinite(num) ? num : undefined;
	} catch {
		return undefined;
	}
}
