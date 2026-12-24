/**
 * Конструктор URL, параметров выборки и разбор ответов/ошибок стандартного интерфейса OData 1С.
 *
 * Нулевая зависимость от `vscode`.
 *
 * @module odataQueryBuilder
 */

import { metadataEntitySets } from './odataSchemaNavigator';

/** Путь стандартного интерфейса OData от корня публикации 1С. */
export const ODATA_SERVICE_PATH = 'odata/standard.odata/';

/** Допустимые HTTP-методы запросов OData. */
export const ODATA_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Метод HTTP-запроса к OData. */
export type ODataMethod = (typeof ODATA_METHODS)[number];

/** Параметры выборки, передаваемые в URL как `$filter`, `$select` и т.д. */
export interface ODataQueryOptions {
	filter?: string;
	select?: string;
	expand?: string;
	orderby?: string;
	top?: number;
	skip?: number;
	/** Запросить общее число записей выборки (`$inlinecount=allpages`). */
	count?: boolean;
}

const QUERY_OPTION_KEYS: readonly (keyof ODataQueryOptions)[] = [
	'filter',
	'select',
	'expand',
	'orderby',
	'top',
	'skip',
];

/**
 * Нормализует адрес публикации или вложенного ресурса к корню интерфейса OData:
 * `http://host/base/odata/standard.odata/`.
 */
export function serviceRootFromUrl(url: string): string {
	const trimmed = url.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`Некорректный адрес публикации: ${trimmed || '(пусто)'}. Ожидается http://сервер/публикация`);
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Адрес публикации должен начинаться с http:// или https://: ${trimmed}`);
	}
	parsed.search = '';
	parsed.hash = '';
	parsed.username = '';
	parsed.password = '';

	const marker = '/odata/standard.odata';
	const pathname = parsed.pathname;
	const markerIndex = pathname.toLowerCase().indexOf(marker);
	parsed.pathname =
		markerIndex === -1
			? `${pathname.replace(/\/+$/, '')}/${ODATA_SERVICE_PATH}`
			: `${pathname.slice(0, markerIndex + marker.length)}/`;
	return parsed.toString();
}

/**
 * Разбирает HTTP-метод (по умолчанию `GET`; неизвестные значения отклоняются).
 */
export function parseODataMethod(value: unknown): ODataMethod | undefined {
	if (value === undefined || value === null || value === '') {
		return 'GET';
	}
	if (typeof value !== 'string') {
		return undefined;
	}
	const upper = value.trim().toUpperCase();
	return (ODATA_METHODS as readonly string[]).includes(upper) ? (upper as ODataMethod) : undefined;
}

function encodePreservingDecoded(text: string, encoder: (raw: string) => string): string {
	let decoded = text;
	try {
		decoded = decodeURIComponent(text);
	} catch {
		// Одиночный '%' без hex-пары кодируется напрямую.
	}
	return encoder(decoded);
}

/**
 * Извлекает имя набора сущностей из начала пути ресурса (`Catalog_Товары`), либо `undefined` для `$metadata`.
 */
export function entitySetOf(resource: string): string | undefined {
	const pathPart = resource.trim().replace(/^\/+/, '').split('?')[0];
	const head = pathPart.split(/[(/]/)[0].trim();
	if (head === '' || head.startsWith('$')) {
		return undefined;
	}
	try {
		return decodeURIComponent(head);
	} catch {
		return head;
	}
}

/**
 * Проверяет, читает ли запрос весь набор целиком (нет ключа элемента и нет `$top`).
 */
export function readsWholeSet(resource: string, options: ODataQueryOptions = {}): boolean {
	const trimmed = resource.trim().replace(/^\/+/, '');
	const [resourcePath, inlineQuery = ''] = trimmed.split('?', 2);
	if (entitySetOf(resourcePath) === undefined || /[(/]/.test(resourcePath)) {
		return false;
	}
	return options.top === undefined && !/(^|&)\$top=/.test(inlineQuery);
}

/**
 * Собирает полный URL запроса OData, объединяя встроенные параметры ресурса и `options`
 * и добавляя `$format=json` для всех ресурсов, кроме `$metadata`.
 */
export function buildODataUrl(serviceRoot: string, resource: string, options: ODataQueryOptions = {}): string {
	const trimmed = resource.trim().replace(/^\/+/, '');
	const qIdx = trimmed.indexOf('?');
	const resourcePath = qIdx === -1 ? trimmed : trimmed.slice(0, qIdx);
	const inlineQuery = qIdx === -1 ? '' : trimmed.slice(qIdx + 1);

	const params = new Map<string, string>();
	for (const segment of inlineQuery.split('&')) {
		if (segment === '') {
			continue;
		}
		const eqIdx = segment.indexOf('=');
		const key = eqIdx === -1 ? segment : segment.slice(0, eqIdx);
		const value = eqIdx === -1 ? '' : segment.slice(eqIdx + 1);
		params.set(key, value);
	}

	for (const key of QUERY_OPTION_KEYS) {
		const value = options[key];
		if (value !== undefined && value !== '') {
			params.set(`$${key}`, String(value));
		}
	}

	if (options.count && !params.has('$inlinecount')) {
		params.set('$inlinecount', 'allpages');
	}

	const isMetadata = resourcePath === '$metadata' || resourcePath.endsWith('/$metadata');
	if (!isMetadata && !params.has('$format')) {
		params.set('$format', 'json');
	}

	const query = [...params.entries()]
		.map(([key, value]) => (value === '' ? key : `${key}=${encodePreservingDecoded(value, encodeURIComponent)}`))
		.join('&');
	const encodedPath = encodePreservingDecoded(resourcePath, encodeURI);
	return `${serviceRoot}${encodedPath}${query ? `?${query}` : ''}`;
}

/**
 * Формирует заголовок HTTP Basic-авторизации в UTF-8.
 */
export function basicAuthorization(user: string, password: string): string {
	return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`;
}

function decodeXmlEntities(text: string): string {
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

/**
 * Извлекает сообщение об ошибке платформы 1С из JSON (`odata.error`) или XML (`<m:message>`).
 */
export function parseODataError(body: string): string | undefined {
	const clean = body.replace(/^\uFEFF/, '').trim();
	if (clean === '') {
		return undefined;
	}
	if (clean.startsWith('{')) {
		try {
			const json = JSON.parse(clean) as Record<string, unknown>;
			const errObj = (json['odata.error'] ?? json.error) as Record<string, unknown> | undefined;
			if (errObj && typeof errObj === 'object') {
				const rawMsg = errObj.message;
				const text =
					typeof rawMsg === 'string'
						? rawMsg
						: typeof (rawMsg as { value?: unknown })?.value === 'string'
							? (rawMsg as { value: string }).value
							: undefined;
				const codeSuffix = typeof errObj.code === 'string' && errObj.code !== '' ? ` (код ${errObj.code})` : '';
				return text === undefined ? undefined : `${text}${codeSuffix}`;
			}
		} catch {
			return undefined;
		}
		return undefined;
	}
	const xmlMatch = /<(?:\w+:)?message[^>]*>([\s\S]*?)<\/(?:\w+:)?message>/i.exec(clean);
	return xmlMatch ? decodeXmlEntities(xmlMatch[1]).trim() : undefined;
}

/**
 * Проверяет наличие набора сущностей в схеме `$metadata` через `fast-xml-parser`.
 */
export function metadataHasEntitySet(metadataXml: string, entitySet: string): boolean {
	return metadataEntitySets(metadataXml).has(entitySet);
}

/** Результат ограничения размера ответа OData. */
export interface LimitedPayload {
	data: unknown;
	shown?: { returned: number; total: number };
	truncated?: boolean;
}

/**
 * Ограничивает размер ответа по числу символов, отбрасывая целые записи массива `value`.
 */
export function limitPayload(data: unknown, limit: number): LimitedPayload {
	if (typeof data === 'string') {
		return data.length <= limit ? { data } : { data: data.slice(0, limit), truncated: true };
	}
	const serialized = JSON.stringify(data) ?? '';
	if (serialized.length <= limit) {
		return { data };
	}
	const record = data as Record<string, unknown> | null;
	if (record && typeof record === 'object' && Array.isArray(record.value)) {
		const allItems = record.value as unknown[];
		const kept: unknown[] = [];
		let used = JSON.stringify({ ...record, value: [] }).length;
		for (const item of allItems) {
			const itemLen = (JSON.stringify(item) ?? '').length + 1;
			if (used + itemLen > limit) {
				break;
			}
			kept.push(item);
			used += itemLen;
		}
		return {
			data: { ...record, value: kept },
			shown: { returned: kept.length, total: allItems.length },
		};
	}
	return { data: serialized.slice(0, limit), truncated: true };
}

/**
 * Проверяет и сериализует тело JSON-запроса (`POST` / `PUT` / `PATCH`).
 */
export function serializeRequestBody(body: unknown): string {
	if (typeof body === 'string') {
		try {
			JSON.parse(body);
		} catch (error) {
			throw new Error(`Тело запроса не JSON: ${(error as Error).message}`);
		}
		return body;
	}
	return JSON.stringify(body);
}
