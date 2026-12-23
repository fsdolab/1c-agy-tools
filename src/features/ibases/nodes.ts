/**
 * Узлы дерева списка информационных баз (в стиле 1C:EDT).
 *
 * Сверху отображаются закреплённые / привязанные к текущему проекту ИБ,
 * ниже — сворачиваемая папка «Информационные базы» из `ibases.v8i` и `CommonInfoBases`.
 */

import * as vscode from 'vscode';
import type { InfobaseLinkEntry } from '../../shared/infobaseLinksContract';
import {
	infobaseConnectionString,
	type InfobaseEntry,
	type InfobaseEntryWithOrigin,
} from '../../shared/infobaseList';

export interface IbaseItemOptions {
	readonly link?: InfobaseLinkEntry;
	readonly readOnly?: boolean;
	readonly section?: 'pinned' | 'all';
}

/** Корневой сворачиваемый узел общего списка `ibases.v8i`. */
export class IbaseAllGroupNode extends vscode.TreeItem {
	constructor(count: number, filterText?: string) {
		super('Информационные базы', vscode.TreeItemCollapsibleState.Expanded);
		this.id = 'ibase-all-group';
		this.contextValue = 'ibaseAllGroup';
		this.iconPath = new vscode.ThemeIcon('server');
		this.description = filterText?.trim()
			? `фильтр: «${filterText.trim()}» (${count})`
			: String(count);
		this.tooltip = 'Список информационных баз платформы (ibases.v8i)';
	}
}

/** Папка списка, как в окне запуска 1С. */
export class IbaseFolderItem extends vscode.TreeItem {
	/**
	 * Создаёт узел папки.
	 *
	 * @param folderPath - Путь папки (`/Демо`)
	 * @param label - Имя папки без пути
	 */
	constructor(
		readonly folderPath: string,
		label: string
	) {
		super(label, vscode.TreeItemCollapsibleState.Collapsed);
		this.contextValue = 'ibaseFolder';
		this.iconPath = new vscode.ThemeIcon('folder');
		this.id = `folder:${folderPath}`;
	}
}

/** Информационная база из списка платформы или привязок проекта. */
export class IbaseItem extends vscode.TreeItem {
	readonly link?: InfobaseLinkEntry;
	readonly readOnly: boolean;
	readonly section: 'pinned' | 'all';

	/**
	 * Создаёт узел базы.
	 *
	 * @param entry - Запись v8i
	 * @param options - Метаданные привязки и права редактирования
	 */
	constructor(
		readonly entry: InfobaseEntry | InfobaseEntryWithOrigin,
		options: IbaseItemOptions = {}
	) {
		super(entry.name, vscode.TreeItemCollapsibleState.None);
		this.link = options.link;
		this.readOnly = options.readOnly ?? ('readOnly' in entry ? entry.readOnly : false);
		this.section = options.section ?? 'all';

		const prefix = this.section === 'pinned' ? 'pinned' : 'ibase';
		this.id = `${prefix}:${entry.folder}:${entry.name}:${entry.connect}`;

		if (this.section === 'pinned') {
			this.contextValue = this.link?.pinned ? 'ibasePinned' : 'ibaseLinked';
			this.iconPath = new vscode.ThemeIcon(
				this.link?.isDefault ? 'star-full' : 'pinned'
			);
		} else if (this.readOnly) {
			this.contextValue = 'ibaseReadOnly';
			this.iconPath = new vscode.ThemeIcon('lock');
		} else if (this.link) {
			this.contextValue = 'ibaseLinked';
			this.iconPath = new vscode.ThemeIcon('database');
		} else {
			this.contextValue = 'ibase';
			this.iconPath = new vscode.ThemeIcon('database');
		}

		const connection = infobaseConnectionString(entry.connect);
		const badges: string[] = [];
		if (connection) {
			badges.push(connection);
		}
		if (this.link?.isDefault) {
			badges.push('основная');
		}
		if (this.readOnly) {
			badges.push('только чтение');
		}
		this.description = badges.join(' · ') || undefined;

		const tooltipLines = [entry.name];
		if (connection) {
			tooltipLines.push(connection);
		}
		if (entry.version) {
			tooltipLines.push(`Версия платформы: ${entry.version}`);
		}
		if (this.link?.ibUser) {
			tooltipLines.push(`Пользователь: ${this.link.ibUser}`);
		}
		if (this.readOnly) {
			tooltipLines.push('Источник: CommonInfoBases (только чтение)');
		}
		this.tooltip = tooltipLines.join('\n');
	}
}

/** Узел дерева списка баз. */
export type IbaseTreeElement = IbaseAllGroupNode | IbaseFolderItem | IbaseItem;
