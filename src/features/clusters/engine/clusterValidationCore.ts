/**
 * Чистые типы черновиков и правила валидации формы подключений и учётных данных кластера 1С.
 *
 * Чистый Node-модуль без импорта `vscode`.
 */

import type { CredentialRole, CredentialSet } from './clusterCredentialsCore';
import type { ClusterConnection, RasConnectionMode } from './clusterDomainModel';

/** Подключение в форме. */
export interface ConnectionDraft {
	/** Идентификатор сохранённого подключения; пусто у нового. */
	id: string;
	name: string;
	host: string;
	port: number;
	platformVersion: string;
	/** Режим подключения: 'direct' или 'localProxy'. */
	rasMode?: RasConnectionMode;
	/** Адрес центрального сервера (ragent) для localProxy или диагностики. */
	ragentHost?: string;
	/** Порт центрального сервера (ragent), например 1540 или 2040. */
	ragentPort?: number;
	/** Набор администратора кластера для этого подключения; пусто — не задан. */
	clusterSetId: string;
	/** Набор администратора центрального сервера; пусто — не задан. */
	agentSetId: string;
	/** Набор администратора ИБ по умолчанию для этого подключения; пусто — не задан. */
	defaultInfobaseSetId?: string;
}

/** Набор учётных данных в форме: без пароля, но со сведениями о нём. */
export interface CredentialSetDraft {
	id: string;
	name: string;
	user: string;
	/** Роль набора: она же группа в списке. */
	kind: CredentialRole;
	hasPassword: boolean;
	/** Введённый пароль; undefined — не трогали. */
	password?: string;
}

/** Что выбрано в форме: подключение или набор. */
export interface EditorSelection {
	kind: 'connection' | 'set' | '';
	id: string;
	/** Роль создаваемого набора, когда `id: 'new'`. */
	setKind?: CredentialRole;
}

/** На чём открыть форму; `id: 'new'` — добавить запись. */
export interface EditorTarget {
	kind: 'connection' | 'set';
	id?: string;
	/** Для наборов: какую группу открыть или какой роли запись создать. */
	setKind?: CredentialRole;
}

/** Пустая заготовка подключения: ещё не начали заполнять. */
export function isBlankConnectionDraft(draft: ConnectionDraft): boolean {
	if (draft.rasMode === 'localProxy') {
		return draft.name.trim() === '' && (draft.ragentHost ?? '').trim() === '';
	}
	return draft.name.trim() === '' && draft.host.trim() === '';
}

/** Пустая заготовка набора. */
export function isBlankSetDraft(draft: CredentialSetDraft): boolean {
	return draft.name.trim() === '' && draft.user.trim() === '' && !draft.password;
}

/** Проверяет заполненность подключения. */
export function validateConnectionDraft(draft: ConnectionDraft): string[] {
	const problems: string[] = [];
	if (draft.name.trim() === '') {
		problems.push('не задано название');
	}
	if (draft.rasMode === 'localProxy') {
		if ((draft.ragentHost ?? '').trim() === '') {
			problems.push('не задан адрес центрального сервера (ragent)');
		}
		if (
			typeof draft.ragentPort !== 'number' ||
			!Number.isInteger(draft.ragentPort) ||
			draft.ragentPort < 1 ||
			draft.ragentPort > 65535
		) {
			problems.push('порт ragent должен быть числом от 1 до 65535');
		}
	} else {
		if (draft.host.trim() === '') {
			problems.push('не задан адрес сервера администрирования');
		}
		if (
			draft.ragentPort !== undefined &&
			(!Number.isInteger(draft.ragentPort) || draft.ragentPort < 1 || draft.ragentPort > 65535)
		) {
			problems.push('порт ragent должен быть числом от 1 до 65535');
		}
	}
	if (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) {
		problems.push('порт должен быть числом от 1 до 65535');
	}
	if (draft.platformVersion.trim() !== '' && !/^\d+(\.\d+){0,3}$/.test(draft.platformVersion.trim())) {
		problems.push('версия платформы указывается цифрами, например 8.3.27');
	}
	return problems;
}

/** Собирает подключение формы из сохранённого. */
export function toConnectionDraft(connection: ClusterConnection): ConnectionDraft {
	return {
		id: connection.id,
		name: connection.name,
		host: connection.host,
		port: connection.port,
		platformVersion: connection.platformVersion ?? '',
		...(connection.rasMode ? { rasMode: connection.rasMode } : {}),
		...(connection.ragentHost ? { ragentHost: connection.ragentHost } : {}),
		...(connection.ragentPort !== undefined ? { ragentPort: connection.ragentPort } : {}),
		clusterSetId: '',
		agentSetId: '',
	};
}

/** Собирает набор формы из сохранённого. */
export function toCredentialSetDraft(set: CredentialSet, hasPassword: boolean): CredentialSetDraft {
	return {
		id: set.id,
		name: set.name,
		user: set.user,
		kind: set.kind,
		hasPassword,
	};
}

/** Решает, что выбрать в форме при открытии. */
export function resolveEditorSelection(
	target: EditorTarget | undefined,
	connectionIds: string[],
	setIds: string[]
): EditorSelection {
	const kind = target?.kind ?? 'connection';
	const ids = kind === 'set' ? setIds : connectionIds;
	if (target?.id === 'new') {
		return { kind, id: 'new' };
	}
	if (target?.id !== undefined && ids.includes(target.id)) {
		return { kind, id: target.id };
	}
	if (ids.length > 0) {
		return { kind, id: ids[0] };
	}
	return { kind, id: 'new' };
}
