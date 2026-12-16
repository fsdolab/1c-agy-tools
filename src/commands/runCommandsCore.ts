/**
 * Чистое построение вызовов `1cv8c` / `1cv8` для прямого запуска 1С без vrunner.
 *
 * @module runCommandsCore
 */

import { assertSafeDevIbConnection } from '../features/configuration/incrementalSyncCore';
import { parseIbConnectionArgs } from '../features/repoSync/repoSyncCore';
import type { ProgramCall } from '../shared/cancellableProcess';
import { parseAdditionalCliArgs } from '../shared/yaxunitDirectCore';

export interface Native1cRunInput {
	mode: 'ENTERPRISE' | 'DESIGNER';
	platformBin: string;
	connectionString: string;
	ibUser?: string;
	ibPassword?: string;
	executePath?: string;
	cParam?: string;
	additionalArgs?: string | readonly string[];
	useXvfb?: boolean;
	forbiddenSyncConnection?: string;
	protectedPatterns?: readonly string[];
	allowedDbs?: readonly string[];
}

/**
 * Формирует прямой вызов `1cv8c` / `1cv8` для запуска Предприятия или Конфигуратора без vrunner.
 */
export function buildNative1cRunCall(input: Native1cRunInput): ProgramCall {
	assertSafeDevIbConnection(
		input.connectionString,
		input.forbiddenSyncConnection,
		input.protectedPatterns ?? [],
		input.allowedDbs ?? []
	);
	const ibArgs = parseIbConnectionArgs(input.connectionString);
	if (ibArgs.length === 0) {
		throw new Error(`Не удалось разобрать строку подключения к ИБ: ${input.connectionString}`);
	}

	const args: string[] = [input.mode, ...ibArgs];
	if (input.ibUser?.trim()) {
		args.push('/N', input.ibUser.trim());
		if (input.ibPassword) {
			args.push('/P', input.ibPassword);
		}
	}
	if (input.executePath?.trim()) {
		args.push('/Execute', input.executePath.trim());
	}
	if (input.cParam?.trim()) {
		args.push('/C', input.cParam.trim());
	}
	args.push(...parseAdditionalCliArgs(input.additionalArgs));

	if (input.useXvfb) {
		return {
			file: 'xvfb-run',
			args: ['-a', input.platformBin, ...args],
		};
	}
	return { file: input.platformBin, args };
}
