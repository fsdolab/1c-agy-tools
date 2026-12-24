/**
 * Чистый Node-модуль разбора схемы `$metadata` (EDMX XML) стандартного интерфейса OData 1С,
 * проверки безопасности целевой ИБ (`DEMOAI27-STR` / `SYNC_IB_*`), построения URL-превью,
 * очистки истории и форматирования табличных ответов.
 *
 * Нулевая зависимость от `vscode`.
 *
 * @module odataMetadataParser
 */

import { XMLParser } from 'fast-xml-parser';
import {
	assertSafeDevIbConnection,
} from '../configuration/incrementalSyncCore';
import {
	assertSafeInfobaseOperation,
	readProjectDotEnvSync,
	resolveSafetyGuardConfig,
} from '../ibases/infobaseLinksStore';
import {
	buildODataUrl,
	serviceRootFromUrl,
	type ODataMethod,
	type ODataQueryOptions,
} from './odataQueryBuilder';

/** Категория набора сущностей OData 1С. */
export type ODataEntityCategory =
	| 'Catalog'
	| 'Document'
	| 'InformationRegister'
	| 'AccumulationRegister'
	| 'ExchangePlan'
	| 'Other';

/** Порядок отображения категорий в дереве `$metadata`. */
export const ODATA_CATEGORY_ORDER: readonly ODataEntityCategory[] = [
	'Catalog',
	'Document',
	'InformationRegister',
	'AccumulationRegister',
	'ExchangePlan',
	'Other',
];

/** Русские заголовки категорий дерева `$metadata`. */
export const ODATA_CATEGORY_LABELS: Readonly<Record<ODataEntityCategory, string>> = {
	Catalog: 'Справочники (Catalog_*)',
	Document: 'Документы (Document_*)',
	InformationRegister: 'Регистры сведений (InformationRegister_*)',
	AccumulationRegister: 'Регистры накопления (AccumulationRegister_*)',
	ExchangePlan: 'Планы обмена (ExchangePlan_*)',
	Other: 'Прочие наборы',
};

/** Свойство сущности EDMX (`<Property>`). */
export interface ODataEntityProperty {
	readonly name: string;
	readonly type: string;
	readonly nullable: boolean;
	readonly isKey: boolean;
}

/** Навигационное свойство сущности EDMX (`<NavigationProperty>`). */
export interface ODataNavigationProperty {
	readonly name: string;
	readonly relationship?: string;
	readonly toRole?: string;
	readonly fromRole?: string;
}

/** Описание типа сущности (`<EntityType>`). */
export interface ODataEntityType {
	readonly name: string;
	readonly fullName: string;
	readonly keys: readonly string[];
	readonly properties: readonly ODataEntityProperty[];
	readonly navigationProperties: readonly ODataNavigationProperty[];
}

/** Описание набора сущностей (`<EntitySet>`). */
export interface ODataEntitySet {
	readonly name: string;
	readonly entityTypeName: string;
	readonly category: ODataEntityCategory;
	readonly keys: readonly string[];
	readonly properties: readonly ODataEntityProperty[];
	readonly navigationProperties: readonly ODataNavigationProperty[];
}

/** Описание перечисления (`<EnumType>`). */
export interface ODataEnumType {
	readonly name: string;
	readonly fullName: string;
	readonly underlyingType?: string;
	readonly members: readonly { readonly name: string; readonly value?: string }[];
}

/** Разобранная схема `$metadata` EDMX. */
export interface ParsedODataMetadata {
	readonly namespaces: readonly string[];
	readonly entitySets: readonly ODataEntitySet[];
	readonly entityTypes: readonly ODataEntityType[];
	readonly enumTypes: readonly ODataEnumType[];
	readonly categories: Readonly<Record<ODataEntityCategory, readonly ODataEntitySet[]>>;
	readonly totalEntitySets: number;
}

/** Безопасное представление состояния учётных данных для Webview (без пароля). */
export interface ODataWebviewCredentialsState {
	readonly user: string;
	readonly hasPassword: boolean;
}

/** Элемент истории запросов OData (хранится в `workspaceState`, строго без паролей). */
export interface ODataHistoryEntry {
	readonly id: string;
	readonly timestamp: string;
	readonly targetId: string;
	readonly targetLabel: string;
	readonly serviceRoot: string;
	readonly method: ODataMethod;
	readonly resource: string;
	readonly filter?: string;
	readonly select?: string;
	readonly expand?: string;
	readonly orderby?: string;
	readonly top?: number;
	readonly skip?: number;
	readonly inlinecount?: boolean;
	readonly body?: string;
	readonly status?: number;
	readonly summary?: string;
}

const EDMX_ARRAY_TAGS = new Set([
	'Schema',
	'EntityType',
	'EnumType',
	'EntityContainer',
	'EntitySet',
	'Property',
	'NavigationProperty',
	'PropertyRef',
	'Member',
]);

const edmxParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	removeNSPrefix: true,
	trimValues: true,
	parseTagValue: false,
	parseAttributeValue: false,
	isArray: (tagName: string) => EDMX_ARRAY_TAGS.has(tagName),
});

function asArray<T>(value: T | readonly T[] | undefined | null): T[] {
	if (Array.isArray(value)) {
		return [...value];
	}
	if (value === undefined || value === null) {
		return [];
	}
	return [value as T];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function attrStr(node: Record<string, unknown> | undefined, name: string): string {
	const val = node?.[`@_${name}`];
	return typeof val === 'string' ? val.trim() : '';
}

function stripNamespace(fullOrShortName: string): string {
	const idx = fullOrShortName.lastIndexOf('.');
	return idx >= 0 ? fullOrShortName.slice(idx + 1) : fullOrShortName;
}

/**
 * Определяет категорию набора сущностей 1С OData по префиксу имени.
 */
export function classifyODataEntitySet(name: string): ODataEntityCategory {
	if (name.startsWith('Catalog_')) {
		return 'Catalog';
	}
	if (name.startsWith('Document_')) {
		return 'Document';
	}
	if (name.startsWith('InformationRegister_')) {
		return 'InformationRegister';
	}
	if (name.startsWith('AccumulationRegister_')) {
		return 'AccumulationRegister';
	}
	if (name.startsWith('ExchangePlan_')) {
		return 'ExchangePlan';
	}
	return 'Other';
}

/**
 * Разбирает XML-схему `$metadata` (EDMX 1.0 / 4.0) в структурированный объект {@link ParsedODataMetadata}.
 */
export function parseODataMetadataXml(xml: string): ParsedODataMetadata {
	const clean = xml.replace(/^\uFEFF/, '').trim();
	if (!clean) {
		throw new Error('Пустой XML-документ $metadata.');
	}

	const doc = asRecord(edmxParser.parse(clean));
	const edmx = asRecord(doc?.Edmx) ?? doc;
	const dataServices = asRecord(edmx?.DataServices) ?? edmx;
	const schemas = asArray<Record<string, unknown>>(
		dataServices?.Schema as Record<string, unknown> | Record<string, unknown>[] | undefined
	);

	if (schemas.length === 0) {
		throw new Error('В ответе $metadata не найден узел Schema EDMX.');
	}

	const namespaces: string[] = [];
	const entityTypes: ODataEntityType[] = [];
	const entityTypeByFull = new Map<string, ODataEntityType>();
	const entityTypeByShort = new Map<string, ODataEntityType>();
	const enumTypes: ODataEnumType[] = [];
	const rawSets: Array<{ name: string; entityTypeAttr: string }> = [];

	for (const schema of schemas) {
		const ns = attrStr(schema, 'Namespace') || 'StandardODATA';
		if (!namespaces.includes(ns)) {
			namespaces.push(ns);
		}

		for (const rawType of asArray<Record<string, unknown>>(schema.EntityType as Record<string, unknown>[] | undefined)) {
			const typeName = attrStr(rawType, 'Name');
			if (!typeName) {
				continue;
			}
			const keyContainer = asRecord(rawType.Key);
			const keys = asArray<Record<string, unknown>>(keyContainer?.PropertyRef as Record<string, unknown>[] | undefined)
				.map((ref) => attrStr(ref, 'Name'))
				.filter(Boolean);
			const keySet = new Set(keys);

			const properties: ODataEntityProperty[] = asArray<Record<string, unknown>>(
				rawType.Property as Record<string, unknown>[] | undefined
			)
				.map((prop) => {
					const name = attrStr(prop, 'Name');
					if (!name) {
						return undefined;
					}
					const type = attrStr(prop, 'Type') || 'Edm.String';
					const nullableRaw = attrStr(prop, 'Nullable');
					const nullable = nullableRaw.toLowerCase() !== 'false';
					return {
						name,
						type,
						nullable,
						isKey: keySet.has(name),
					} satisfies ODataEntityProperty;
				})
				.filter((p): p is ODataEntityProperty => p !== undefined);

			const navigationProperties: ODataNavigationProperty[] = asArray<Record<string, unknown>>(
				rawType.NavigationProperty as Record<string, unknown>[] | undefined
			)
				.map((nav) => {
					const name = attrStr(nav, 'Name');
					if (!name) {
						return undefined;
					}
					const relationship = attrStr(nav, 'Relationship') || undefined;
					const toRole = attrStr(nav, 'ToRole') || undefined;
					const fromRole = attrStr(nav, 'FromRole') || undefined;
					return {
						name,
						...(relationship ? { relationship } : {}),
						...(toRole ? { toRole } : {}),
						...(fromRole ? { fromRole } : {}),
					} satisfies ODataNavigationProperty;
				})
				.filter((n): n is ODataNavigationProperty => n !== undefined);

			const fullName = `${ns}.${typeName}`;
			const entityType: ODataEntityType = {
				name: typeName,
				fullName,
				keys,
				properties,
				navigationProperties,
			};
			entityTypes.push(entityType);
			entityTypeByFull.set(fullName, entityType);
			if (!entityTypeByShort.has(typeName)) {
				entityTypeByShort.set(typeName, entityType);
			}
		}

		for (const rawEnum of asArray<Record<string, unknown>>(schema.EnumType as Record<string, unknown>[] | undefined)) {
			const enumName = attrStr(rawEnum, 'Name');
			if (!enumName) {
				continue;
			}
			const underlyingType = attrStr(rawEnum, 'UnderlyingType') || undefined;
			const members = asArray<Record<string, unknown>>(rawEnum.Member as Record<string, unknown>[] | undefined)
				.map((m) => {
					const name = attrStr(m, 'Name');
					if (!name) {
						return undefined;
					}
					const value = attrStr(m, 'Value') || undefined;
					return value !== undefined ? { name, value } : { name };
				})
				.filter((m): m is { name: string; value?: string } => m !== undefined);

			enumTypes.push({
				name: enumName,
				fullName: `${ns}.${enumName}`,
				...(underlyingType ? { underlyingType } : {}),
				members,
			});
		}

		for (const container of asArray<Record<string, unknown>>(
			schema.EntityContainer as Record<string, unknown>[] | undefined
		)) {
			for (const rawSet of asArray<Record<string, unknown>>(
				container.EntitySet as Record<string, unknown>[] | undefined
			)) {
				const setName = attrStr(rawSet, 'Name');
				if (!setName) {
					continue;
				}
				const entityTypeAttr = attrStr(rawSet, 'EntityType');
				rawSets.push({ name: setName, entityTypeAttr });
			}
		}
	}

	const categories: Record<ODataEntityCategory, ODataEntitySet[]> = {
		Catalog: [],
		Document: [],
		InformationRegister: [],
		AccumulationRegister: [],
		ExchangePlan: [],
		Other: [],
	};

	const entitySets: ODataEntitySet[] = rawSets.map(({ name, entityTypeAttr }) => {
		const shortType = stripNamespace(entityTypeAttr || name);
		const matchedType = entityTypeByFull.get(entityTypeAttr) ?? entityTypeByShort.get(shortType);
		const category = classifyODataEntitySet(name);
		const setDto: ODataEntitySet = {
			name,
			entityTypeName: matchedType?.name ?? shortType,
			category,
			keys: matchedType?.keys ?? [],
			properties: matchedType?.properties ?? [],
			navigationProperties: matchedType?.navigationProperties ?? [],
		};
		categories[category].push(setDto);
		return setDto;
	});

	for (const cat of ODATA_CATEGORY_ORDER) {
		categories[cat].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
	}

	return {
		namespaces,
		entitySets: [...entitySets].sort((a, b) => a.name.localeCompare(b.name, 'ru')),
		entityTypes,
		enumTypes: [...enumTypes].sort((a, b) => a.name.localeCompare(b.name, 'ru')),
		categories,
		totalEntitySets: entitySets.length,
	};
}

function extractBaseNameFromSyncConnection(connect: string | undefined): string | undefined {
	if (!connect?.trim()) {
		return undefined;
	}
	const refMatch = /(?:^|;)\s*Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (refMatch?.[1]?.trim()) {
		return refMatch[1].trim();
	}
	const slashMatch = /^\/S\s*"?[^"\\]+\\([^"]+)"?/i.exec(connect.trim());
	if (slashMatch?.[1]?.trim()) {
		return slashMatch[1].trim();
	}
	const fileMatch = /(?:^|;)\s*File\s*=\s*"?([^";]+)"?/i.exec(connect);
	if (fileMatch?.[1]?.trim()) {
		const parts = fileMatch[1].trim().replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
		return parts.at(-1);
	}
	return undefined;
}

function safeDecodeComponent(value: string): string {
	return value.replace(/(?:%[0-9a-f]{2})+/gi, (seq) => {
		try {
			return decodeURIComponent(seq);
		} catch {
			return seq;
		}
	});
}

function assertNoStrTokenInODataUrl(value: string): void {
	const match = /(?:^|[\\/="?'&,\s(])([^\s\\/";'?&=%]+-STR)(?=$|[\\/";'?&=%\s),])/i.exec(value);
	if (match) {
		throw new Error(
			`Подключение заблокировано: адрес OData указывает на сервисную базу Хранилища (${match[1]}, шаблон *-STR).`
		);
	}
}

function normalizeUrlComparison(url: string): string {
	try {
		return serviceRootFromUrl(url).toLowerCase();
	} catch {
		return url.trim().replace(/\/+$/, '').toLowerCase();
	}
}

/**
 * Жёсткая проверка безопасности OData-адреса или строки подключения к ИБ:
 * блокирует `DEMOAI27-STR` (`*-STR`), `SYNC_IB_CONNECTION`, `SYNC_IB_ODATA_URL`, `SYNC_IB_URL`,
 * а также `PROTECTED_IB_PATTERNS` и `RUNTIME_1C_ALLOWED_DBS` (для строк подключения / параметра `Ref=`).
 */
export function assertSafeODataTarget(
	targetUrlOrConnect: string,
	projectRoot?: string,
	env: NodeJS.ProcessEnv = process.env
): void {
	const trimmed = targetUrlOrConnect.trim();
	if (!trimmed) {
		throw new Error('Не задан целевой адрес OData или строка подключения к информационной базе.');
	}

	const guard = resolveSafetyGuardConfig(projectRoot, env);
	const dotEnv = projectRoot ? readProjectDotEnvSync(projectRoot, env) : new Map<string, string>();
	const syncOdataUrl = dotEnv.get('SYNC_IB_ODATA_URL')?.trim() || env.SYNC_IB_ODATA_URL?.trim() || undefined;
	const syncIbUrl = dotEnv.get('SYNC_IB_URL')?.trim() || env.SYNC_IB_URL?.trim() || undefined;

	let parsedUrl: URL | undefined;
	try {
		if (/^https?:\/\//i.test(trimmed)) {
			parsedUrl = new URL(trimmed);
		}
	} catch {
		parsedUrl = undefined;
	}

	if (!parsedUrl) {
		assertSafeInfobaseOperation(trimmed, projectRoot, env);
		assertSafeDevIbConnection(
			trimmed,
			guard.forbiddenSyncConnection,
			guard.protectedPatterns,
			guard.allowedDbs
		);
		return;
	}

	// Не включаем user:password из URL в возможные тексты ошибок
	const sanitizedUrl = new URL(parsedUrl.toString());
	sanitizedUrl.username = '';
	sanitizedUrl.password = '';
	const safeRaw = sanitizedUrl.toString();

	if (syncOdataUrl && normalizeUrlComparison(safeRaw) === normalizeUrlComparison(syncOdataUrl)) {
		throw new Error('Подключение заблокировано: адрес OData совпадает с SYNC_IB_ODATA_URL.');
	}
	if (syncIbUrl && normalizeUrlComparison(safeRaw) === normalizeUrlComparison(syncIbUrl)) {
		throw new Error('Подключение заблокировано: адрес OData совпадает с SYNC_IB_URL.');
	}

	// 1. Проверка полной URL-строки на шаблон *-STR и PROTECTED_IB_PATTERNS (без allowedDbs, чтобы /ib не отсекался ложно)
	const decodedRaw = safeDecodeComponent(safeRaw);
	assertSafeDevIbConnection(
		decodedRaw,
		guard.forbiddenSyncConnection,
		guard.protectedPatterns,
		[]
	);
	assertNoStrTokenInODataUrl(decodedRaw);

	// 2. Проверка явных параметров query (?Ref=..., ?File=...)
	for (const [key, value] of parsedUrl.searchParams.entries()) {
		const lowerKey = key.toLowerCase();
		const decodedVal = safeDecodeComponent(value).trim();
		if (!decodedVal) {
			continue;
		}
		if (lowerKey === 'ref' || lowerKey === 'base' || lowerKey === 'infobase') {
			assertSafeInfobaseOperation(`Ref="${decodedVal}";`, projectRoot, env);
		} else if (lowerKey === 'file') {
			assertSafeInfobaseOperation(`File="${decodedVal}";`, projectRoot, env);
		} else {
			assertSafeDevIbConnection(
				decodedVal,
				guard.forbiddenSyncConnection,
				guard.protectedPatterns,
				[]
			);
			assertNoStrTokenInODataUrl(decodedVal);
		}
	}

	// 3. Проверка сегментов пути публикации (особенно перед /odata/standard.odata и последнего сегмента)
	const rawSegments = parsedUrl.pathname
		.split('/')
		.map((s) => safeDecodeComponent(s).trim())
		.filter(Boolean);
	const odataIdx = rawSegments.findIndex((s) => s.toLowerCase() === 'odata');
	const pubSegments = odataIdx >= 0 ? rawSegments.slice(0, odataIdx) : rawSegments;
	const candidateNames = new Set<string>(pubSegments);
	const lastSegment = rawSegments.at(-1);
	if (
		lastSegment &&
		lastSegment.toLowerCase() !== 'odata' &&
		lastSegment.toLowerCase() !== 'standard.odata' &&
		lastSegment !== '$metadata'
	) {
		candidateNames.add(lastSegment);
	}

	const forbiddenBaseName = extractBaseNameFromSyncConnection(guard.forbiddenSyncConnection);
	for (const segment of candidateNames) {
		if (!segment) {
			continue;
		}
		if (forbiddenBaseName && segment.toLowerCase() === forbiddenBaseName.toLowerCase()) {
			throw new Error(
				`Подключение заблокировано: публикация «${segment}» указывает на сервисную базу синхронизации SYNC_IB_CONNECTION.`
			);
		}
		assertSafeDevIbConnection(
			`Ref="${segment}";`,
			guard.forbiddenSyncConnection,
			guard.protectedPatterns,
			[]
		);
		assertNoStrTokenInODataUrl(segment);
	}
}

/**
 * Формирует безопасное состояние учётных данных для Webview без секрета.
 */
export function toWebviewCredentialsState(user?: string, password?: string): ODataWebviewCredentialsState {
	return {
		user: user?.trim() ?? '',
		hasPassword: typeof password === 'string' && password.length > 0,
	};
}

/**
 * Удаляет любые потенциальные секреты из записи истории OData перед сохранением в `workspaceState`.
 */
export function sanitizeODataHistoryEntry(entry: ODataHistoryEntry): ODataHistoryEntry {
	let safeServiceRoot = entry.serviceRoot;
	try {
		safeServiceRoot = serviceRootFromUrl(entry.serviceRoot);
	} catch {
		safeServiceRoot = entry.serviceRoot.replace(/\/\/[^@/]+@/, '//');
	}
	return {
		id: entry.id,
		timestamp: entry.timestamp,
		targetId: entry.targetId,
		targetLabel: entry.targetLabel,
		serviceRoot: safeServiceRoot,
		method: entry.method,
		resource: entry.resource,
		...(entry.filter ? { filter: entry.filter } : {}),
		...(entry.select ? { select: entry.select } : {}),
		...(entry.expand ? { expand: entry.expand } : {}),
		...(entry.orderby ? { orderby: entry.orderby } : {}),
		...(typeof entry.top === 'number' && Number.isInteger(entry.top) && entry.top >= 0 ? { top: entry.top } : {}),
		...(typeof entry.skip === 'number' && Number.isInteger(entry.skip) && entry.skip >= 0 ? { skip: entry.skip } : {}),
		...(entry.inlinecount === true ? { inlinecount: true } : {}),
		...(entry.body !== undefined && entry.body !== '' ? { body: entry.body } : {}),
		...(typeof entry.status === 'number' ? { status: entry.status } : {}),
		...(entry.summary ? { summary: entry.summary } : {}),
	};
}

/**
 * Строит превью URL для конструктора запросов OData Console.
 */
export function buildODataQueryPreviewUrl(
	serviceRoot: string,
	resource: string,
	options: ODataQueryOptions = {}
): string {
	const normalizedRoot = serviceRoot.trim()
		? serviceRootFromUrl(serviceRoot)
		: 'http://localhost/base/odata/standard.odata/';
	return buildODataUrl(normalizedRoot, resource || '$metadata', options);
}

/**
 * Извлекает табличные строки из ответа OData (`{ value: [...] }`, массив или одиночный объект).
 */
export function extractODataRows(data: unknown): Array<Record<string, unknown>> {
	if (Array.isArray(data)) {
		return data.map((item) =>
			item && typeof item === 'object' && !Array.isArray(item)
				? (item as Record<string, unknown>)
				: { value: item }
		);
	}
	if (data && typeof data === 'object') {
		const record = data as Record<string, unknown>;
		if (Array.isArray(record.value)) {
			return record.value.map((item) =>
				item && typeof item === 'object' && !Array.isArray(item)
					? (item as Record<string, unknown>)
					: { value: item }
			);
		}
		return [record];
	}
	if (data === undefined || data === null || data === '') {
		return [];
	}
	return [{ value: data }];
}

function escapeCsvCell(value: unknown): string {
	if (value === null || value === undefined) {
		return '';
	}
	const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
	if (/[",\r\n;]/.test(raw)) {
		return `"${raw.replace(/"/g, '""')}"`;
	}
	return raw;
}

/**
 * Форматирует ответ OData в CSV (UTF-8, разделитель `,`).
 */
export function formatODataRowsAsCsv(data: unknown): string {
	const rows = extractODataRows(data);
	if (rows.length === 0) {
		return '';
	}
	const columns: string[] = [];
	const seen = new Set<string>();
	for (const row of rows) {
		for (const key of Object.keys(row)) {
			if (key === 'odata.metadata' || key.endsWith('@odata.navigationLinkUrl')) {
				continue;
			}
			if (!seen.has(key)) {
				seen.add(key);
				columns.push(key);
			}
		}
	}
	if (columns.length === 0) {
		return '';
	}
	const lines = [
		columns.map(escapeCsvCell).join(','),
		...rows.map((row) => columns.map((col) => escapeCsvCell(row[col])).join(',')),
	];
	return lines.join('\r\n');
}
