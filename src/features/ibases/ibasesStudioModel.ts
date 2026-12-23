/**
 * Чистая Node-модель боковой Studio-панели «Информационные базы» (`1c-agy-tools-admin-infobases`).
 *
 * Не импортирует `vscode`. Строит сериализуемое представление:
 * - закреплённые / основные ИБ активного проекта (`.agt/infobase-links.json` / `.env`);
 * - дерево папок из `ibases.v8i` с сохранением порядка платформы (`childrenOf`);
 * - фильтрация по строке поиска и чипам (`all` | `pinned` | `server` | `file`);
 * - разбор адреса сервера/базы для моста в `Консоль кластеров 1С`.
 */

import type { InfobaseLinkEntry } from '../../shared/infobaseLinksContract';
import {
	infobaseConnectionString,
	parseServerConnectAddress,
	type InfobaseEntry,
	type InfobaseEntryWithOrigin,
} from '../../shared/infobaseList';
import { childrenOf } from './ibaseTree';

export type IbaseStudioKind = 'server' | 'file' | 'web';
export type IbaseStudioFilter = 'all' | 'pinned' | 'server' | 'file';

export interface IbaseStudioRow {
	readonly id: string;
	readonly name: string;
	readonly connect: string;
	readonly displayConnect: string;
	readonly folder: string;
	readonly version: string;
	readonly kind: IbaseStudioKind;
	readonly readOnly: boolean;
	readonly isPinned: boolean;
	readonly isDefault: boolean;
	readonly isLinked: boolean;
	readonly ibUser: string;
	readonly serverHost?: string;
	readonly infobaseRef?: string;
}

export type IbaseStudioTreeNode =
	| {
			readonly type: 'folder';
			readonly path: string;
			readonly name: string;
			readonly children: IbaseStudioTreeNode[];
			readonly count: number;
	  }
	| {
			readonly type: 'item';
			readonly item: IbaseStudioRow;
	  };

export interface IbaseStudioCounts {
	readonly all: number;
	readonly pinned: number;
	readonly server: number;
	readonly file: number;
}

export interface IbaseStudioSnapshot {
	readonly pinned: IbaseStudioRow[];
	readonly tree: IbaseStudioTreeNode[];
	readonly flatFiltered: IbaseStudioRow[];
	readonly counts: IbaseStudioCounts;
	readonly filterText: string;
	readonly activeChip: IbaseStudioFilter;
}

/** Определяет тип ИБ по строке подключения `v8i`. */
export function classifyInfobaseKind(connect: string): IbaseStudioKind {
	if (/^\s*ws\s*=|https?:\/\//i.test(connect)) {
		return 'web';
	}
	if (/Srvr\s*=/i.test(connect)) {
		return 'server';
	}
	return 'file';
}

/** Извлекает `serverHost` и `infobaseRef` из серверной строки подключения (`Srvr="...";Ref="...";`). */
export function extractServerTarget(connect: string): { serverHost?: string; infobaseRef?: string } {
	const parsed = parseServerConnectAddress(connect);
	const refMatch = /Ref\s*=\s*"?([^";]+)"?/i.exec(connect);
	return {
		...(parsed?.host ? { serverHost: parsed.host } : {}),
		...(refMatch?.[1]?.trim() ? { infobaseRef: refMatch[1].trim() } : {}),
	};
}

function toRow(
	entry: InfobaseEntry | InfobaseEntryWithOrigin,
	link: InfobaseLinkEntry | undefined,
	section: 'pinned' | 'all'
): IbaseStudioRow {
	const readOnly = 'readOnly' in entry ? entry.readOnly : false;
	const kind = classifyInfobaseKind(entry.connect);
	const serverTarget = kind === 'server' ? extractServerTarget(entry.connect) : {};
	const prefix = section === 'pinned' ? 'pinned' : 'ibase';
	return {
		id: `${prefix}:${entry.folder}:${entry.name}:${entry.connect}`,
		name: entry.name,
		connect: entry.connect,
		displayConnect: infobaseConnectionString(entry.connect) || entry.connect,
		folder: entry.folder || '/',
		version: entry.version || '',
		kind,
		readOnly,
		isPinned: link?.pinned === true,
		isDefault: link?.isDefault === true,
		isLinked: Boolean(link),
		ibUser: link?.ibUser || '',
		...serverTarget,
	};
}

function matchesSearch(row: IbaseStudioRow, queryLower: string): boolean {
	if (!queryLower) {
		return true;
	}
	return (
		row.name.toLowerCase().includes(queryLower) ||
		row.displayConnect.toLowerCase().includes(queryLower) ||
		row.connect.toLowerCase().includes(queryLower) ||
		row.folder.toLowerCase().includes(queryLower)
	);
}

function matchesChip(row: IbaseStudioRow, chip: IbaseStudioFilter): boolean {
	switch (chip) {
		case 'pinned':
			return row.isPinned || row.isDefault;
		case 'server':
			return row.kind === 'server';
		case 'file':
			return row.kind === 'file';
		default:
			return true;
	}
}

function buildTreeRecursive(
	parentPath: string,
	entries: readonly (InfobaseEntry | InfobaseEntryWithOrigin)[],
	linkByConnect: Map<string, InfobaseLinkEntry>
): IbaseStudioTreeNode[] {
	const nodes = childrenOf(parentPath, entries);
	const result: IbaseStudioTreeNode[] = [];
	for (const node of nodes) {
		if (node.kind === 'folder') {
			const children = buildTreeRecursive(node.path, entries, linkByConnect);
			const count = children.reduce(
				(acc, ch) => acc + (ch.type === 'folder' ? ch.count : 1),
				0
			);
			result.push({
				type: 'folder',
				path: node.path,
				name: node.name,
				children,
				count,
			});
		} else {
			const entry = node.entry as InfobaseEntry | InfobaseEntryWithOrigin;
			const link = linkByConnect.get(entry.connect.trim().toLowerCase());
			result.push({
				type: 'item',
				item: toRow(entry, link, 'all'),
			});
		}
	}
	return result;
}

/**
 * Собирает полный снимок для `IbasesStudioViewProvider`.
 */
export function buildIbasesStudioSnapshot(params: {
	readonly entries: readonly (InfobaseEntry | InfobaseEntryWithOrigin)[];
	readonly links: readonly InfobaseLinkEntry[];
	readonly filterText?: string;
	readonly activeChip?: IbaseStudioFilter;
	readonly linkToEntry?: (link: InfobaseLinkEntry) => InfobaseEntry;
}): IbaseStudioSnapshot {
	const filterText = (params.filterText ?? '').trim();
	const queryLower = filterText.toLowerCase();
	const activeChip = params.activeChip ?? 'all';

	const linkByConnect = new Map<string, InfobaseLinkEntry>();
	for (const link of params.links) {
		linkByConnect.set(link.connect.trim().toLowerCase(), link);
	}

	const allRows = params.entries.map((entry) =>
		toRow(entry, linkByConnect.get(entry.connect.trim().toLowerCase()), 'all')
	);

	const pinnedRows: IbaseStudioRow[] = params.links
		.filter((link) => link.pinned === true || link.isDefault === true)
		.map((link) => {
			const matchingV8i = params.entries.find(
				(e) => e.connect.trim().toLowerCase() === link.connect.trim().toLowerCase()
			);
			const entry: InfobaseEntry | InfobaseEntryWithOrigin =
				matchingV8i ??
				(params.linkToEntry
					? params.linkToEntry(link)
					: {
							name: link.name,
							connect: link.connect,
							folder: '/',
							orderInTree: 0,
							orderInList: 0,
							version: link.platformVersion,
							readOnly: false,
						});
			return toRow(entry, link, 'pinned');
		})
		.filter((row) => matchesSearch(row, queryLower) && matchesChip(row, activeChip))
		.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru'));

	const counts: IbaseStudioCounts = {
		all: allRows.length,
		pinned: params.links.filter((l) => l.pinned === true || l.isDefault === true).length,
		server: allRows.filter((r) => r.kind === 'server').length,
		file: allRows.filter((r) => r.kind === 'file').length,
	};

	const tree = buildTreeRecursive('/', params.entries, linkByConnect);
	const flatFiltered = allRows
		.filter((row) => matchesSearch(row, queryLower) && matchesChip(row, activeChip))
		.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

	return {
		pinned: pinnedRows,
		tree,
		flatFiltered,
		counts,
		filterText,
		activeChip,
	};
}
