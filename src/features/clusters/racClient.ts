/**
 * Запуск утилиты администрирования кластера (rac).
 *
 * Слой отвечает только за процесс: найти бинарь, выполнить вызов, разобрать
 * вывод и записать в журнал. Доменные операции («список сеансов», «завершить
 * сеанс») живут в {@link ../clusters/clusterService.ClusterService}, аргументы —
 * в racArgs. Такое разделение позволяет проверять сборку аргументов и разбор
 * вывода тестами, не поднимая сервер администрирования.
 *
 * Аргументы передаются процессу массивом, без оболочки: имя базы или сообщение
 * блокировки могут содержать пробелы и кавычки, а через оболочку их пришлось бы
 * экранировать по правилам трёх разных ОС.
 */

import { execFile } from 'node:child_process';
import { logger } from '../../shared/logger';
import { projectPlatformRoots } from '../../shared/platformSettings';
import { untrustedWorkspaceBlocks, WORKSPACE_TRUST_REQUIRED } from '../../shared/workspaceTrust';
import { DEFAULT_RAC_TIMEOUT_MS } from './constants';
import { FastRacTransport, type FastRacTransportOptions } from './engine/clusterTransport';
import { describeRacNotFound, findRac } from './racLocator';
import {
	decodeRacOutput,
	describeRacFailure,
	formatRacCommandForLog,
	isRacUsageOutput,
	parseRacRecords,
	type RacFailure,
	type RacRecord,
} from './racOutput';
import { readClustersSettings } from './settings';

/** Предел объёма вывода одного вызова: список сеансов крупного кластера велик. */
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;

const log = logger.scope('clusters');

/** Результат вызова rac. */
export type RacResult =
	| { ok: true; records: RacRecord[]; stdout: string }
	| { ok: false; failure: RacFailure };

/** Параметры вызова, влияющие на выбор бинаря и ожидание. */
export interface RacRunOptions {
	/** Версия платформы для выбора rac; задаётся подключением, пусто — наибольшая установленная. */
	platformVersion?: string;
	/** Игнорировать negative-health кэш (например, при ручной проверке или обновлении). */
	bypassHealthCache?: boolean;
}

/**
 * Клиент утилиты rac.
 *
 * История вызовов пишется в общий журнал расширения со скоупом `clusters`:
 * своего канала Output у кластеров нет. Отдельный канал заводится только под
 * живой поток чужого долгоживущего процесса (так сделано у автономного сервера,
 * который транслирует вывод ibsrv), а короткие вызовы «запрос-ответ» вместе с
 * остальными событиями расширения удобнее читать в одном месте — с общим
 * уровнем подробности и фильтром.
 *
 * Пароли в журнал не попадают: аргументы проходят через маскирование.
 */
export class RacClient {
	private readonly transport: FastRacTransport;

	constructor(transportOptions?: FastRacTransportOptions) {
		this.transport = new FastRacTransport(transportOptions);
	}

	/** Сбрасывает кэш недоступности для указанного хоста/порта (после старта/стопа локального RAS). */
	invalidateHostHealth(host?: string, port?: number): void {
		this.transport.invalidateHostHealth(host, port);
	}

	/** Возвращает true, если указанный `host:port` недавно не прошёл TCP pre-flight. */
	isMarkedUnreachable(host: string, port: number): boolean {
		return this.transport.isMarkedUnreachable(host, port);
	}

	/**
	 * Выполняет вызов rac.
	 *
	 * Промис не отклоняется: любая неудача возвращается разобранной, чтобы дерево
	 * показало причину узлом, а не всплывающим исключением.
	 *
	 * @param args - Аргументы командной строки (без пути к rac)
	 * @param options - Версия платформы для выбора бинаря
	 * @returns Разобранные объекты или причина неудачи
	 */
	async run(args: string[], options: RacRunOptions = {}): Promise<RacResult> {
		if (untrustedWorkspaceBlocks(`rac ${args[0] ?? ''}`.trim())) {
			return { ok: false, failure: { kind: 'unknown', message: WORKSPACE_TRUST_REQUIRED } };
		}

		const settings = readClustersSettings();
		const roots = projectPlatformRoots();
		const timeoutMs = settings.timeoutMs || DEFAULT_RAC_TIMEOUT_MS;
		const startedAt = Date.now();

		const result = await this.transport.run({
			args,
			roots,
			requestedVersion: options.platformVersion,
			timeoutMs,
			bypassHealthCache: options.bypassHealthCache,
			onBinaryNotFound: () => {
				const lookup = findRac(roots, options.platformVersion);
				const message = describeRacNotFound(lookup);
				log.error(message);
				return { kind: 'notFound', message };
			},
			execute: async (request) => {
				const commandForLog = formatRacCommandForLog(request.binary, [...request.args]);
				log.debug(`старт: ${commandForLog}`);
				const execResult = await this.execute(request.binary, [...request.args], request.timeoutMs);
				const elapsed = Date.now() - startedAt;
				if (execResult.ok) {
					log.info(`${commandForLog} — готово за ${elapsed} мс, объектов: ${execResult.records.length}`);
				} else {
					log.warn(
						`${commandForLog} — неудача за ${elapsed} мс: ${execResult.failure.output ?? execResult.failure.message}`
					);
				}
				return execResult;
			},
		});

		return result;
	}

	/**
	 * Запускает процесс и приводит его итог к {@link RacResult}.
	 *
	 * @param binary - Путь к rac
	 * @param args - Аргументы вызова
	 * @param timeoutMs - Таймаут ожидания
	 * @returns Итог вызова
	 */
	private execute(binary: string, args: string[], timeoutMs: number): Promise<RacResult> {
		return new Promise<RacResult>((resolve) => {
			execFile(
				binary,
				args,
				{ encoding: 'buffer', timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true },
				(error, stdoutBuffer, stderrBuffer) => {
					const stdout = decodeRacOutput(stdoutBuffer);
					const stderr = decodeRacOutput(stderrBuffer);

					if (!error) {
						// Незнакомую команду rac ошибкой не считает: печатает справку и
						// завершается с нулевым кодом. Для нас это отказ, иначе действие,
						// которого нет в этой версии платформы, выглядело бы выполненным.
						if (isRacUsageOutput(stdout)) {
							resolve({
								ok: false,
								failure: {
									kind: 'version',
									message:
										'Утилита rac не знает такой команды: возможно, действие появилось в более новой версии платформы',
									output: stdout,
								},
							});
							return;
						}
						resolve({ ok: true, records: parseRacRecords(stdout), stdout });
						return;
					}

					const failure = error as NodeJS.ErrnoException & { killed?: boolean };
					if (failure.code === 'ENOENT') {
						resolve({
							ok: false,
							failure: {
								kind: 'notFound',
								message: 'Утилита rac не найдена: укажите каталог установки платформы в настройках',
								output: `Не удалось запустить ${binary}: файл не найден`,
							},
						});
						return;
					}
					if (failure.killed === true) {
						resolve({
							ok: false,
							failure: {
								kind: 'connection',
								message: `Сервер не ответил за ${Math.round(timeoutMs / 1000)} с: проверьте адрес или увеличьте таймаут`,
							},
						});
						return;
					}

					const exitCode = typeof failure.code === 'number' ? failure.code : -1;
					resolve({ ok: false, failure: describeRacFailure(exitCode, stdout, stderr) });
				}
			);
		});
	}
}
