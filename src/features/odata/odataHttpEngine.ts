/**
 * Чистый HTTP-движок стандартного интерфейса OData 1С:
 * - пулированный Keep-Alive транспорт (`http.Agent` / `https.Agent`, `maxSockets: 6`) с поддержкой `AbortSignal`;
 * - встроенный барьер безопасности `DEMOAI27-STR` (`assertSafeODataTarget`) до любых сетевых запросов;
 * - потоковое чтение ответа с лимитом 256 КБ (исключение 16 МБ для `$metadata`, где `<EntityContainer>` в конце схемы);
 * - защита от зависшего 405 без длины на 8.3.27 (`declaresBody`) и `PATCH → GET + PUT` fallback.
 *
 * Нулевая зависимость от `vscode`.
 *
 * @module odataHttpEngine
 */

import * as http from 'node:http';
import * as https from 'node:https';
import { assertSafeODataTarget } from './odataMetadataParser';
import {
	basicAuthorization,
	buildODataUrl,
	entitySetOf,
	limitPayload,
	metadataHasEntitySet,
	parseODataError,
	readsWholeSet,
	serializeRequestBody,
	type ODataMethod,
	type ODataQueryOptions,
} from './odataQueryBuilder';
import { metadataEntitySets } from './odataSchemaNavigator';

/** Предел ответа агенту по длине, символов. */
export const ODATA_PAYLOAD_LIMIT = 60_000;

/** Сколько записей читается из набора, когда `top` не задан. */
export const ODATA_DEFAULT_TOP = 100;

/** Таймаут HTTP-запроса по умолчанию, мс. */
export const ODATA_TIMEOUT_MS = 120_000;

/** Потоковый лимит тела обычного ответа OData, байт (256 КБ). */
export const ODATA_RESPONSE_BYTE_CAP = 256 * 1024;

/** Потоковый лимит схемы `$metadata` и `fullBody`-запросов, байт (16 МБ). */
export const ODATA_METADATA_BYTE_CAP = 16 * 1024 * 1024;

/** Учётная запись пользователя ИБ. */
export interface ODataCredentials {
	user: string;
	password: string;
}

/** Параметры вызова OData. */
export interface ODataCall {
	/** Корень интерфейса: `http://host/base/odata/standard.odata/`. */
	serviceRoot: string;
	method: ODataMethod;
	/** Ресурс: `Catalog_Товары`, `Catalog_Товары(guid'…')`, `$metadata`. */
	resource: string;
	options?: ODataQueryOptions;
	/** Тело для POST, PUT и PATCH: объект или строка JSON. */
	body?: unknown;
	/** Учётная запись; без неё запрос идёт без авторизации. */
	credentials?: ODataCredentials;
	timeoutMs?: number;
	/** Вернуть тело целиком без урезания для агента (`$metadata`, чтение перед `PUT`). */
	fullBody?: boolean;
	/** Внешний сигнал отмены запроса. */
	signal?: AbortSignal;
}

/** Исход вызова OData. */
export interface ODataOutcome {
	success: boolean;
	/** Адрес запроса без учётных данных. */
	url: string;
	/** Код HTTP, если сервер ответил. */
	status?: number;
	/** Строка итога: метод, адрес, код ответа. */
	summary: string;
	/** Пояснения: урезанная выборка и т.п. */
	notes: string[];
	/** Текст ошибки с подсказкой, что делать. */
	error?: string;
	/** Тело ответа: разобранный JSON или текст. */
	data?: unknown;
}

/** Минимальный контракт ответа HTTP, совместимый с тестами и потоковым транспортом. */
export interface FetchResponseLike {
	status: number;
	statusText: string;
	ok: boolean;
	headers: { get(name: string): string | null };
	text(): Promise<string>;
	body?: ReadableStream<Uint8Array> | null;
}

/** Минимальный контракт HTTP-вызова. */
export type FetchLike = (
	url: string,
	init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<FetchResponseLike>;

/** Подсказка, когда публикация не отвечает или OData на ней не опубликован. */
export const PUBLICATION_HINT =
	'Для автономного сервера включите пункт «OData» в «Выбрать публикуемые сервисы» и запустите сервер (server_start) ' +
	'или перезапустите его (server_restart); для своей публикации передайте её адрес в параметре url ' +
	'и проверьте, что при публикации отмечен стандартный интерфейс OData.';

const sharedHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 6 });
const sharedHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 6 });

/** Возвращает пул Keep-Alive агентов HTTP/HTTPS (для диагностики и тестов). */
export function getODataKeepAliveAgents(): { readonly httpAgent: http.Agent; readonly httpsAgent: https.Agent } {
	return { httpAgent: sharedHttpAgent, httpsAgent: sharedHttpsAgent };
}

/** Закрывает все простаивающие/активные сокеты Keep-Alive пула (используется при завершении и в тестах). */
export function destroyODataKeepAliveAgents(): void {
	sharedHttpAgent.destroy();
	sharedHttpsAgent.destroy();
}

class ResponseSizeLimitError extends Error {
	constructor(readonly limitBytes: number, readonly receivedBytes: number) {
		super(`Response body exceeded limit of ${limitBytes} bytes (received ${receivedBytes} bytes).`);
		this.name = 'ResponseSizeLimitError';
	}
}

function combineAbortSignals(a: AbortSignal | undefined, b: AbortSignal): AbortSignal {
	if (!a) {
		return b;
	}
	if (typeof AbortSignal.any === 'function') {
		return AbortSignal.any([a, b]);
	}
	const combined = new AbortController();
	const onAbort = (): void => combined.abort();
	if (a.aborted || b.aborted) {
		combined.abort();
	} else {
		a.addEventListener('abort', onAbort, { once: true });
		b.addEventListener('abort', onAbort, { once: true });
	}
	return combined.signal;
}

function createHeaderLookup(rawHeaders: http.IncomingHttpHeaders): { get(name: string): string | null } {
	return {
		get(name: string): string | null {
			const value = rawHeaders[name.toLowerCase()];
			if (value === undefined) {
				return null;
			}
			return Array.isArray(value) ? value.join(', ') : value;
		},
	};
}

function incomingMessageToStream(res: http.IncomingMessage, signal?: AbortSignal): ReadableStream<Uint8Array> {
	let settled = false;
	let onAbort: (() => void) | undefined;

	return new ReadableStream<Uint8Array>({
		start(controller) {
			const detachAbort = (): void => {
				if (onAbort && signal) {
					signal.removeEventListener('abort', onAbort);
					onAbort = undefined;
				}
			};
			const onData = (chunk: Buffer | string): void => {
				if (settled) {
					return;
				}
				const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
				controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
				if (controller.desiredSize !== null && controller.desiredSize <= 0) {
					res.pause();
				}
			};
			const onEnd = (): void => {
				if (settled) {
					return;
				}
				settled = true;
				detachAbort();
				controller.close();
			};
			const onError = (err: Error): void => {
				if (settled) {
					return;
				}
				settled = true;
				detachAbort();
				controller.error(err);
			};
			const onClose = (): void => {
				if (settled) {
					return;
				}
				settled = true;
				detachAbort();
				if (res.destroyed && !res.complete) {
					controller.error(new Error('Connection closed prematurely'));
				} else {
					controller.close();
				}
			};

			if (signal) {
				onAbort = () => {
					const err =
						signal.reason instanceof Error
							? signal.reason
							: new DOMException('The operation was aborted', 'AbortError');
					settled = true;
					detachAbort();
					res.destroy();
					controller.error(err);
				};
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener('abort', onAbort, { once: true });
			}

			res.on('data', onData);
			res.on('end', onEnd);
			res.on('error', onError);
			res.on('close', onClose);
		},
		pull() {
			res.resume();
		},
		cancel() {
			settled = true;
			if (onAbort && signal) {
				signal.removeEventListener('abort', onAbort);
				onAbort = undefined;
			}
			res.destroy();
		},
	});
}

async function readStreamText(stream: ReadableStream<Uint8Array>): Promise<string> {
	const reader = stream.getReader();
	const chunks: Uint8Array[] = [];
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (value && value.byteLength > 0) {
				chunks.push(value);
			}
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks).toString('utf8');
}

const keepAliveHttpTransport: FetchLike = (url, init) =>
	new Promise<FetchResponseLike>((resolve, reject) => {
		if (init.signal?.aborted) {
			const err =
				init.signal.reason instanceof Error
					? init.signal.reason
					: new DOMException('The operation was aborted', 'AbortError');
			reject(err);
			return;
		}

		const parsed = new URL(url);
		const isHttps = parsed.protocol === 'https:';
		const transport = isHttps ? https : http;
		const agent = isHttps ? sharedHttpsAgent : sharedHttpAgent;
		const headers: Record<string, string> = { ...init.headers };
		if (init.body !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
			headers['Content-Length'] = String(Buffer.byteLength(init.body, 'utf8'));
		}

		let settled = false;
		let onAbort: (() => void) | undefined;

		const req = transport.request(
			parsed,
			{
				method: init.method,
				headers,
				agent,
			},
			(res) => {
				if (settled) {
					res.destroy();
					return;
				}
				settled = true;
				if (onAbort && init.signal) {
					init.signal.removeEventListener('abort', onAbort);
					onAbort = undefined;
				}
				const status = res.statusCode ?? 0;
				const bodyStream = incomingMessageToStream(res, init.signal);
				resolve({
					status,
					statusText: res.statusMessage ?? '',
					ok: status >= 200 && status < 300,
					headers: createHeaderLookup(res.headers),
					body: bodyStream,
					text: () => readStreamText(bodyStream),
				});
			}
		);

		if (init.signal) {
			onAbort = () => {
				if (settled) {
					return;
				}
				settled = true;
				const err =
					init.signal?.reason instanceof Error
						? init.signal.reason
						: new DOMException('The operation was aborted', 'AbortError');
				req.destroy(err);
				reject(err);
			};
			init.signal.addEventListener('abort', onAbort, { once: true });
		}

		req.on('error', (err) => {
			if (settled) {
				return;
			}
			settled = true;
			if (onAbort && init.signal) {
				init.signal.removeEventListener('abort', onAbort);
				onAbort = undefined;
			}
			reject(err);
		});

		if (init.body !== undefined) {
			req.write(init.body, 'utf8');
		}
		req.end();
	});

function networkCause(error: unknown): string {
	const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
	if (cause?.code) {
		return cause.code;
	}
	if (cause?.message) {
		return cause.message;
	}
	const code = (error as { code?: string })?.code;
	if (code) {
		return code;
	}
	if (error instanceof DOMException) {
		return error.name;
	}
	return error instanceof Error ? error.message : String(error);
}

/**
 * Проверяет по заголовкам HTTP, объявил ли сервер тело ответа.
 *
 * Автономный сервер 8.3.27 отвечает на неподдерживаемый метод кодом 405 без
 * `Content-Length` и без `Transfer-Encoding: chunked`, оставляя сокет открытым.
 */
export function declaresBody(headers: { get(name: string): string | null }): boolean {
	const length = headers.get('content-length');
	if (length !== null) {
		return length.trim() !== '0';
	}
	return (headers.get('transfer-encoding') ?? '').toLowerCase().includes('chunked');
}

async function readResponseTextWithCap(response: FetchResponseLike, maxBytes: number): Promise<string> {
	const rawLength = response.headers.get('content-length');
	if (rawLength !== null) {
		const declaredBytes = Number(rawLength.trim());
		if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
			if (response.body && typeof response.body.cancel === 'function') {
				await response.body.cancel().catch(() => undefined);
			}
			throw new ResponseSizeLimitError(maxBytes, declaredBytes);
		}
	}

	if (response.body && typeof response.body.getReader === 'function') {
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let totalBytes = 0;
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) {
					break;
				}
				if (value && value.byteLength > 0) {
					totalBytes += value.byteLength;
					if (totalBytes > maxBytes) {
						await reader.cancel().catch(() => undefined);
						throw new ResponseSizeLimitError(maxBytes, totalBytes);
					}
					chunks.push(value);
				}
			}
		} finally {
			reader.releaseLock();
		}
		return Buffer.concat(chunks).toString('utf8');
	}

	const text = await response.text();
	const byteLength = Buffer.byteLength(text, 'utf8');
	if (byteLength > maxBytes) {
		throw new ResponseSizeLimitError(maxBytes, byteLength);
	}
	return text;
}

function parseBody(text: string, contentType: string): unknown {
	const clean = text.replace(/^\uFEFF/, '');
	const trimmed = clean.trim();
	if (trimmed === '') {
		return undefined;
	}
	if (contentType.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			return JSON.parse(trimmed);
		} catch {
			return clean;
		}
	}
	return clean;
}

/**
 * Выполняет HTTP-запрос к стандартному интерфейсу OData 1С.
 *
 * Если `fetchImpl` не передан, используется встроенный пулированный Keep-Alive транспорт.
 */
export async function callOData(call: ODataCall, fetchImpl?: FetchLike): Promise<ODataOutcome> {
	const transport = fetchImpl ?? keepAliveHttpTransport;

	try {
		assertSafeODataTarget(call.serviceRoot);
	} catch (error) {
		const safeRoot = call.serviceRoot.replace(/\/\/[^@/]+@/, '//');
		return {
			success: false,
			url: safeRoot,
			summary: `${call.method} ${safeRoot}`,
			notes: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}

	const capped = call.method === 'GET' && !call.fullBody && readsWholeSet(call.resource, call.options);
	const options = capped ? { ...call.options, top: ODATA_DEFAULT_TOP, count: true } : call.options;
	const url = buildODataUrl(call.serviceRoot, call.resource, options);
	const fail = (error: string, status?: number, summary = `${call.method} ${url}`): ODataOutcome => ({
		success: false,
		url,
		status,
		summary,
		notes: [],
		error,
	});

	let body: string | undefined;
	if (call.method === 'POST' || call.method === 'PUT' || call.method === 'PATCH') {
		if (call.body === undefined || call.body === null || call.body === '') {
			return fail(`Для ${call.method} нужно тело запроса: параметр body с полями объекта в JSON.`);
		}
		try {
			body = serializeRequestBody(call.body);
		} catch (error) {
			return fail((error as Error).message);
		}
	}

	const isMetadata = entitySetOf(call.resource) === undefined && /\$metadata/.test(call.resource);
	const headers: Record<string, string> = {
		Accept: isMetadata ? 'application/xml' : 'application/json',
	};
	if (call.credentials && call.credentials.user !== '') {
		headers.Authorization = basicAuthorization(call.credentials.user, call.credentials.password);
	}
	if (body !== undefined) {
		headers['Content-Type'] = 'application/json;charset=utf-8';
	}

	const timeoutMs = call.timeoutMs ?? ODATA_TIMEOUT_MS;
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const combinedSignal = combineAbortSignals(call.signal, timeoutSignal);

	let response: FetchResponseLike;
	try {
		response = await transport(url, {
			method: call.method,
			headers,
			body,
			signal: combinedSignal,
		});
	} catch (error) {
		if (call.signal?.aborted) {
			return fail(`Запрос к ${call.serviceRoot} отменён.`);
		}
		const cause = networkCause(error);
		const reason =
			timeoutSignal.aborted || cause === 'TimeoutError' || /aborted|timeout/i.test(cause)
				? `нет ответа за ${Math.round(timeoutMs / 1000)} с`
				: cause;
		return fail(`Публикация по адресу ${call.serviceRoot} не отвечает: ${reason}. ${PUBLICATION_HINT}`);
	}

	const summary = `${call.method} ${url} → ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
	const byteLimit = isMetadata || call.fullBody ? ODATA_METADATA_BYTE_CAP : ODATA_RESPONSE_BYTE_CAP;
	let text = '';
	try {
		if (response.ok || declaresBody(response.headers)) {
			text = await readResponseTextWithCap(response, byteLimit);
		}
	} catch (error) {
		if (error instanceof ResponseSizeLimitError) {
			return fail(error.message, response.status, summary);
		}
		if (call.signal?.aborted) {
			return fail('Запрос OData отменён.', response.status, summary);
		}
		return fail(
			`Сервер ответил ${response.status}, но тело ответа не получено: ${networkCause(error)}. ` +
				'Проверьте результат повторным чтением.',
			response.status,
			summary
		);
	}

	if (response.ok) {
		const parsed = parseBody(text, response.headers.get('content-type') ?? '');
		if (call.fullBody) {
			return { success: true, url, status: response.status, summary, notes: [], data: parsed };
		}
		if (isMetadata && typeof parsed === 'string' && parsed.length > ODATA_PAYLOAD_LIMIT) {
			const entitySets = [...metadataEntitySets(parsed)];
			return {
				success: true,
				url,
				status: response.status,
				summary,
				data: { entitySets },
				notes: [
					`Схема длиннее ${ODATA_PAYLOAD_LIMIT} символов: показаны только наборы (${entitySets.length}). ` +
						'Поля набора видны в ответе на его запрос с top 1.',
				],
			};
		}

		const total = capped ? inlineCount(parsed) : undefined;
		const cleanedBody = capped ? withoutInlineCount(parsed) : parsed;
		const read = capped ? readCount(cleanedBody) : undefined;
		const limited = cleanedBody === undefined ? { data: undefined } : limitPayload(cleanedBody, ODATA_PAYLOAD_LIMIT);
		const shown = 'shown' in limited ? limited.shown : undefined;
		const notes: string[] = [];
		if (capped && read !== undefined) {
			const fits = shown ? `, в ответ поместились ${shown.returned}` : '';
			if (total !== undefined && total <= read && !shown) {
				notes.push(`Найдено записей: ${total}.`);
			} else {
				notes.push(
					`top не задан: прочитаны первые ${read}${total === undefined ? '' : ` из ${total}`}${fits}. ` +
						'Остальные - параметрами top и skip, поля - параметром select.'
				);
			}
		} else if (shown) {
			notes.push(
				`Показано записей: ${shown.returned} из ${shown.total}. ` +
					'Сузьте выборку параметрами top, select и filter.'
			);
		}
		if ('truncated' in limited && limited.truncated) {
			notes.push(`Ответ урезан до ${ODATA_PAYLOAD_LIMIT} символов.`);
		}
		return { success: true, url, status: response.status, summary, notes, data: limited.data };
	}

	const platformError = parseODataError(text);
	const details = platformError ?? text.replace(/^\uFEFF/, '').trim().slice(0, 2000);
	const withDetails = (message: string): string => (details ? `${message} Ответ сервера: ${details}` : message);

	if (response.status === 401) {
		const who =
			call.credentials && call.credentials.user !== ''
				? `пользователь «${call.credentials.user}» из профиля запуска не прошёл проверку`
				: 'в профиле запуска не заданы db-user и db-pwd';
		return fail(
			withDetails(
				`Нет доступа (401): ${who}. Проверьте учётную запись в файле настроек профиля (db-user, db-pwd) ` +
					'и право пользователя на стандартный интерфейс OData (обычно роль УдаленныйДоступOData).'
			),
			401,
			summary
		);
	}
	if (response.status === 405 && call.method === 'PATCH') {
		return patchViaPut(call, transport, summary);
	}
	if (response.status === 403) {
		return fail(
			withDetails(
				'Доступ запрещён (403): у пользователя нет права на этот объект или действие в стандартном интерфейсе OData.'
			),
			403,
			summary
		);
	}

	const entitySet = entitySetOf(call.resource);
	if (response.status === 400 || response.status === 404) {
		const metadata = await readMetadata(call, transport, headers.Authorization);
		if (metadata.status === 404 || (metadata.status === undefined && response.status === 404 && entitySet === undefined)) {
			return fail(
				withDetails(`Стандартный интерфейс OData по адресу ${call.serviceRoot} не найден (404). ${PUBLICATION_HINT}`),
				response.status,
				summary
			);
		}
		if (entitySet?.startsWith('Enum_')) {
			return fail(
				`Перечисление ${entitySet} стандартный интерфейс OData набором не отдаёт: ` +
					'значения перечислений видны в реквизитах объектов, которые на них ссылаются.',
				response.status,
				summary
			);
		}
		if (entitySet !== undefined && metadata.xml !== undefined && !metadataHasEntitySet(metadata.xml, entitySet)) {
			return fail(
				`Набор ${entitySet} не входит в состав стандартного интерфейса OData этой базы. ` +
					`Включите объект инструментом odata_setup (include: ["${entitySet}"]) и повторите запрос. ` +
					'Имена наборов видны в $metadata.',
				response.status,
				summary
			);
		}
	}

	return fail(
		withDetails(`Сервер вернул ошибку ${response.status}${response.statusText ? ` ${response.statusText}` : ''}.`),
		response.status,
		summary
	);
}

function inlineCount(data: unknown): number | undefined {
	const value = (data as Record<string, unknown> | null)?.['odata.count'];
	const count = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
	return Number.isFinite(count) ? count : undefined;
}

function withoutInlineCount(data: unknown): unknown {
	if (data === null || typeof data !== 'object' || !('odata.count' in data)) {
		return data;
	}
	const rest = { ...(data as Record<string, unknown>) };
	delete rest['odata.count'];
	return rest;
}

function readCount(data: unknown): number | undefined {
	const value = (data as Record<string, unknown> | null)?.value;
	return Array.isArray(value) ? value.length : undefined;
}

async function patchViaPut(call: ODataCall, transport: FetchLike, patchSummary: string): Promise<ODataOutcome> {
	const failed = (reason: string): ODataOutcome => ({
		success: false,
		url: buildODataUrl(call.serviceRoot, call.resource, call.options),
		status: 405,
		summary: patchSummary,
		notes: [],
		error: `Сервер не принимает PATCH (405), а заменить элемент целиком через PUT не удалось: ${reason}`,
	});

	let changes: unknown;
	try {
		changes = JSON.parse(serializeRequestBody(call.body));
	} catch (error) {
		return failed((error as Error).message);
	}
	if (!isPlainRecord(changes)) {
		return failed('тело запроса должно быть объектом с полями');
	}

	const read = await callOData({ ...call, method: 'GET', body: undefined, fullBody: true }, transport);
	if (!read.success) {
		return failed(`элемент не прочитан: ${read.error ?? read.summary}`);
	}
	if (!isPlainRecord(read.data)) {
		return failed('ответ на чтение элемента не объект: для PUT нужен ресурс одного элемента');
	}
	const current = Object.fromEntries(
		Object.entries(read.data).filter(([key]) => !key.startsWith('odata.') && !key.includes('@'))
	);

	const put = await callOData({ ...call, method: 'PUT', body: { ...current, ...changes } }, transport);
	return {
		...put,
		summary: `${patchSummary}\n${read.summary}\n${put.summary}`,
		notes: [
			'Сервер не принимает PATCH: элемент прочитан, изменены только переданные поля, записан целиком методом PUT.',
			...put.notes,
		],
	};
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readMetadata(
	call: ODataCall,
	transport: FetchLike,
	authorization: string | undefined
): Promise<{ status?: number; xml?: string }> {
	const headers: Record<string, string> = { Accept: 'application/xml' };
	if (authorization) {
		headers.Authorization = authorization;
	}
	const timeoutSignal = AbortSignal.timeout(call.timeoutMs ?? ODATA_TIMEOUT_MS);
	const signal = combineAbortSignals(call.signal, timeoutSignal);
	try {
		const response = await transport(`${call.serviceRoot}$metadata`, {
			method: 'GET',
			headers,
			signal,
		});
		if (!response.ok && !declaresBody(response.headers)) {
			return { status: response.status };
		}
		const text = await readResponseTextWithCap(response, ODATA_METADATA_BYTE_CAP);
		return response.ok ? { status: response.status, xml: text } : { status: response.status };
	} catch {
		return {};
	}
}
