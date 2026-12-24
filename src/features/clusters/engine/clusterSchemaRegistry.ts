/**
 * Декларативный реестр схем свойств и карточек объектов кластера 1С.
 *
 * Чистый Node-модуль без импорта `vscode`.
 * Объединяет описание редактируемых карточек (кластер, информационная база,
 * рабочий сервер, администратор) и карточек только для чтения (процесс,
 * менеджер, сеанс, соединение), их гидратацию из `RacRecord`, диффинг и валидацию.
 *
 * @module clusterSchemaRegistry
 */

import {
	appTitle,
	formatBytes,
	formatMillis,
	formatRacDateTime,
	isRacFlagOn,
	type AdminInfo,
} from './clusterDomainModel';
import type { AdminRegistration, ClusterUpdate, InfobaseUpdate, RacRecord } from './racProtocol';

export type PropertyKind = 'readonly' | 'text' | 'number' | 'flag' | 'date' | 'select' | 'password';

export interface PropertyField {
	key: string;
	title: string;
	kind: PropertyKind;
	hint?: string;
	options?: Array<[string, string]>;
}

export interface PropertySection {
	title: string;
	fields: PropertyField[];
}

export type PropertyValues = Record<string, string>;
export type InfobaseFormValues = PropertyValues;
export type ReadonlyCardKind = 'process' | 'manager' | 'session' | 'connection';

type CardValueFormat = 'text' | 'bytes' | 'millis' | 'date' | 'app' | 'flag' | 'seconds';

interface ReadonlyFieldSchema {
	readonly key: string;
	readonly title: string;
	readonly format?: CardValueFormat;
}

interface ReadonlySectionSchema {
	readonly title: string;
	readonly fields: readonly ReadonlyFieldSchema[];
}

// ============================================================================
// Декларативные схемы редактируемых карточек и карточек просмотра
// ============================================================================

export const CLUSTER_SECTIONS: PropertySection[] = [
	{
		title: 'Кластер',
		fields: [
			{ key: 'cluster', title: 'Идентификатор', kind: 'readonly' },
			{ key: 'host', title: 'Центральный сервер', kind: 'readonly' },
			{ key: 'port', title: 'Порт менеджера', kind: 'readonly' },
			{ key: 'name', title: 'Имя кластера', kind: 'text' },
		],
	},
	{
		title: 'Перезапуск рабочих процессов',
		fields: [
			{
				key: 'lifetime-limit',
				title: 'Период перезапуска, с',
				kind: 'number',
				hint: 'Значение 0 отключает перезапуск по расписанию.',
			},
			{
				key: 'max-memory-size',
				title: 'Порог памяти процесса, КБ',
				kind: 'number',
				hint: 'Превышение дольше указанного времени приводит к перезапуску процесса.',
			},
			{ key: 'max-memory-time-limit', title: 'Время превышения, с', kind: 'number' },
			{ key: 'errors-count-threshold', title: 'Порог ошибок, %', kind: 'number' },
			{ key: 'kill-problem-processes', title: 'Завершать зависшие процессы', kind: 'flag' },
			{ key: 'kill-by-memory-with-dump', title: 'Снимать дамп при превышении памяти', kind: 'flag' },
		],
	},
	{
		title: 'Сеансы и отказоустойчивость',
		fields: [
			{
				key: 'expiration-timeout',
				title: 'Принудительное завершение, с',
				kind: 'number',
				hint: 'Через сколько секунд неактивный сеанс завершается принудительно.',
			},
			{ key: 'session-fault-tolerance-level', title: 'Уровень отказоустойчивости', kind: 'number' },
			{
				key: 'load-balancing-mode',
				title: 'Балансировка нагрузки',
				kind: 'select',
				options: [
					['performance', 'По производительности'],
					['memory', 'По памяти'],
				],
			},
			{ key: 'security-level', title: 'Уровень безопасности соединений', kind: 'number' },
		],
	},
	{
		title: 'Дополнительно',
		fields: [
			{ key: 'ping-period', title: 'Период проверки связи, мс', kind: 'number' },
			{ key: 'ping-timeout', title: 'Таймаут проверки связи, мс', kind: 'number' },
			{
				key: 'allow-access-right-audit-events-recording',
				title: 'Записывать события аудита прав доступа',
				kind: 'flag',
			},
			{
				key: 'restart-schedule',
				title: 'Расписание перезапуска',
				kind: 'text',
				hint: 'Формат расписания платформы. Пустое значение отключает перезапуск по расписанию.',
			},
		],
	},
];

export const INFOBASE_SECTIONS: PropertySection[] = [
	{
		title: 'Размещение',
		fields: [
			{ key: 'name', title: 'Имя базы', kind: 'readonly' },
			{ key: 'dbms', title: 'СУБД', kind: 'readonly' },
			{ key: 'db-server', title: 'Сервер баз данных', kind: 'readonly' },
			{ key: 'db-name', title: 'База данных', kind: 'readonly' },
			{ key: 'db-user', title: 'Пользователь СУБД', kind: 'readonly' },
		],
	},
	{
		title: 'Блокировка сеансов',
		fields: [
			{ key: 'sessions-deny', title: 'Начало сеансов запрещено', kind: 'flag' },
			{
				key: 'denied-message',
				title: 'Сообщение пользователю',
				kind: 'text',
				hint: 'Текст увидит тот, кто попробует войти в базу во время блокировки.',
			},
			{
				key: 'permission-code',
				title: 'Код разрешения',
				kind: 'text',
				hint: 'Позволяет войти вопреки блокировке: указывается в параметре запуска /UC.',
			},
			{
				key: 'denied-from',
				title: 'Блокировка с',
				kind: 'date',
				hint: 'Пустое значение включает блокировку сразу.',
			},
			{ key: 'denied-to', title: 'Блокировка по', kind: 'date' },
		],
	},
	{
		title: 'Режим работы',
		fields: [
			{ key: 'scheduled-jobs-deny', title: 'Регламентные задания запрещены', kind: 'flag' },
			{
				key: 'license-distribution',
				title: 'Выдача лицензий сервером',
				kind: 'select',
				options: [
					['allow', 'Разрешена'],
					['deny', 'Запрещена'],
				],
				hint: 'Запрет заставляет клиентов искать лицензию самостоятельно.',
			},
			{ key: 'descr', title: 'Описание', kind: 'text' },
		],
	},
	{
		title: 'Профили безопасности',
		fields: [
			{ key: 'security-profile-name', title: 'Профиль безопасности', kind: 'text' },
			{
				key: 'safe-mode-security-profile-name',
				title: 'Профиль безопасного режима',
				kind: 'text',
				hint: 'Применяется к внешнему коду: обработкам, отчётам, расширениям.',
			},
		],
	},
];

export const SERVER_SECTIONS: PropertySection[] = [
	{
		title: 'Размещение',
		fields: [
			{ key: 'name', title: 'Имя сервера', kind: 'readonly' },
			{ key: 'agent-host', title: 'Компьютер', kind: 'readonly' },
			{ key: 'agent-port', title: 'Порт агента', kind: 'readonly' },
			{ key: 'cluster-port', title: 'Порт главного менеджера', kind: 'readonly' },
			{
				key: 'port-range',
				title: 'Диапазон портов процессов',
				kind: 'text',
				hint: 'Формат: 1560:1591. Несколько диапазонов перечисляются через запятую.',
			},
			{
				key: 'using',
				title: 'Использование',
				kind: 'select',
				options: [
					['main', 'Центральный сервер'],
					['normal', 'Обычный сервер'],
				],
			},
		],
	},
	{
		title: 'Память рабочих процессов',
		fields: [
			{
				key: 'safe-call-memory-limit',
				title: 'Безопасный расход за вызов, байт',
				kind: 'number',
				hint: 'Значение 0 отключает ограничение.',
			},
			{ key: 'safe-working-processes-memory-limit', title: 'Предел памяти процессов, байт', kind: 'number' },
			{ key: 'critical-total-memory', title: 'Критический объём памяти, байт', kind: 'number' },
			{ key: 'temporary-allowed-total-memory', title: 'Временно допустимый объём, байт', kind: 'number' },
			{
				key: 'temporary-allowed-total-memory-time-limit',
				title: 'Интервал превышения, с',
				kind: 'number',
			},
			{ key: 'memory-limit', title: 'Предел памяти на процесс, КБ', kind: 'number' },
		],
	},
	{
		title: 'Ограничения на процесс',
		fields: [
			{ key: 'infobases-limit', title: 'Информационных баз на процесс', kind: 'number' },
			{ key: 'connections-limit', title: 'Соединений на процесс', kind: 'number' },
			{
				key: 'dedicate-managers',
				title: 'Менеджер под каждый сервис',
				kind: 'select',
				options: [
					['none', 'Все сервисы в одном менеджере'],
					['all', 'Отдельный менеджер на сервис'],
				],
			},
		],
	},
	{
		title: 'Дополнительно',
		fields: [
			{ key: 'service-principal-name', title: 'Имя службы (SPN)', kind: 'text' },
			{
				key: 'restart-schedule',
				title: 'Расписание перезапуска',
				kind: 'text',
				hint: 'Формат расписания платформы. Пустое значение отключает перезапуск по расписанию.',
			},
		],
	},
];

const READONLY_CARD_SCHEMAS: Record<ReadonlyCardKind, readonly ReadonlySectionSchema[]> = {
	process: [
		{
			title: 'Рабочий процесс',
			fields: [
				{ key: 'host', title: 'Компьютер' },
				{ key: 'port', title: 'Порт' },
				{ key: 'pid', title: 'Процесс операционной системы' },
				{ key: 'use', title: 'Использование' },
				{ key: 'running', title: 'Активен', format: 'flag' },
				{ key: 'turned-on', title: 'Включён', format: 'flag' },
				{ key: 'started-at', title: 'Запущен', format: 'date' },
			],
		},
		{
			title: 'Нагрузка',
			fields: [
				{ key: 'connections', title: 'Соединений' },
				{ key: 'memory-size', title: 'Занято памяти', format: 'bytes' },
				{ key: 'memory-excess-time', title: 'Превышение памяти', format: 'seconds' },
				{ key: 'available-perfomance', title: 'Доступная производительность' },
				{ key: 'capacity', title: 'Производительность сервера' },
				{ key: 'avg-server-call-time', title: 'Реакция сервера, с' },
				{ key: 'avg-call-time', title: 'Затрачено сервером, с' },
				{ key: 'avg-db-call-time', title: 'Затрачено СУБД, с' },
				{ key: 'avg-lock-call-time', title: 'Затрачено менеджером блокировок, с' },
				{ key: 'selection-size', title: 'Объём выборки', format: 'bytes' },
			],
		},
	],
	manager: [
		{
			title: 'Менеджер кластера',
			fields: [
				{ key: 'descr', title: 'Описание' },
				{ key: 'host', title: 'Компьютер' },
				{ key: 'port', title: 'Основной порт' },
				{ key: 'pid', title: 'Процесс операционной системы' },
				{ key: 'using', title: 'Назначение' },
			],
		},
	],
	session: [
		{
			title: 'Сеанс',
			fields: [
				{ key: 'session-id', title: 'Номер сеанса' },
				{ key: 'started-at', title: 'Начало сеанса', format: 'date' },
				{ key: 'last-active-at', title: 'Последнее обращение', format: 'date' },
				{ key: 'hibernate', title: 'Спящий', format: 'flag' },
				{ key: 'passive-session-hibernate-time', title: 'Засыпание через', format: 'seconds' },
				{ key: 'hibernate-session-terminate-time', title: 'Завершение спящего через', format: 'seconds' },
			],
		},
		{
			title: 'Клиентское приложение',
			fields: [
				{ key: 'user-name', title: 'Пользователь' },
				{ key: 'host', title: 'Компьютер' },
				{ key: 'client-ip', title: 'IP клиента' },
				{ key: 'app-id', title: 'Приложение', format: 'app' },
				{ key: 'locale', title: 'Язык интерфейса' },
			],
		},
		{
			title: 'Нагрузка',
			fields: [
				{ key: 'memory-current', title: 'Память за вызов', format: 'bytes' },
				{ key: 'memory-total', title: 'Память всего', format: 'bytes' },
				{ key: 'duration-current', title: 'Текущий вызов', format: 'millis' },
				{ key: 'duration-all', title: 'Время вызовов', format: 'millis' },
				{ key: 'calls-all', title: 'Вызовов' },
				{ key: 'cpu-time-total', title: 'Процессорное время', format: 'millis' },
				{ key: 'dbms-bytes-all', title: 'Объём данных СУБД', format: 'bytes' },
				{ key: 'duration-all-dbms', title: 'Время СУБД', format: 'millis' },
				{ key: 'bytes-all', title: 'Объём обмена', format: 'bytes' },
				{ key: 'read-total', title: 'Чтение с диска', format: 'bytes' },
				{ key: 'write-total', title: 'Запись на диск', format: 'bytes' },
				{ key: 'blocked-by-dbms', title: 'Заблокировано СУБД' },
				{ key: 'blocked-by-ls', title: 'Заблокировано менеджером блокировок' },
			],
		},
	],
	connection: [
		{
			title: 'Соединение',
			fields: [
				{ key: 'conn-id', title: 'Номер соединения' },
				{ key: 'session-number', title: 'Номер сеанса' },
				{ key: 'application', title: 'Приложение', format: 'app' },
				{ key: 'host', title: 'Компьютер' },
				{ key: 'connected-at', title: 'Начало работы', format: 'date' },
				{ key: 'blocked-by-ls', title: 'Заблокировано' },
			],
		},
		{
			title: 'Нагрузка',
			fields: [
				{ key: 'memory-current', title: 'Память текущая', format: 'bytes' },
				{ key: 'memory-total', title: 'Память всего', format: 'bytes' },
				{ key: 'duration-current', title: 'Текущий вызов', format: 'millis' },
				{ key: 'duration-all', title: 'Время вызовов', format: 'millis' },
				{ key: 'calls-all', title: 'Вызовов' },
				{ key: 'bytes-all', title: 'Объём данных', format: 'bytes' },
				{ key: 'dbms-bytes-all', title: 'Объём данных СУБД', format: 'bytes' },
				{ key: 'duration-all-dbms', title: 'Время СУБД', format: 'millis' },
				{ key: 'read-total', title: 'Чтение с диска', format: 'bytes' },
				{ key: 'write-total', title: 'Запись на диск', format: 'bytes' },
			],
		},
	],
};

/** Табличный реестр схем редактируемых карточек. */
export const SCHEMA_DEFINITIONS = {
	cluster: CLUSTER_SECTIONS,
	infobase: INFOBASE_SECTIONS,
	server: SERVER_SECTIONS,
	readonly: READONLY_CARD_SCHEMAS,
} as const;

// ============================================================================
// Общие операции с формами и диффингом
// ============================================================================

export function toPropertyValues(record: Record<string, string>, sections: PropertySection[]): PropertyValues {
	const result: PropertyValues = {};
	for (const section of sections) {
		for (const field of section.fields) {
			result[field.key] = record[field.key] ?? '';
		}
	}
	return result;
}

export function changedValues(
	before: PropertyValues,
	after: PropertyValues,
	sections: PropertySection[]
): PropertyValues {
	const diff: PropertyValues = {};
	for (const section of sections) {
		for (const field of section.fields) {
			if (field.kind === 'readonly') {
				continue;
			}
			const prev = before[field.key] ?? '';
			const next = after[field.key] ?? '';
			if (prev !== next) {
				diff[field.key] = next;
			}
		}
	}
	return diff;
}

export function validateNumbers(values: PropertyValues, sections: PropertySection[]): string[] {
	const issues: string[] = [];
	for (const section of sections) {
		for (const field of section.fields) {
			if (field.kind !== 'number') {
				continue;
			}
			const raw = (values[field.key] ?? '').trim();
			if (raw !== '' && !/^\d+$/.test(raw)) {
				issues.push(`«${field.title}»: ожидается целое число`);
			}
		}
	}
	return issues;
}

export function unappliedFields(
	sections: PropertySection[],
	requested: PropertyValues,
	actual: PropertyValues
): string[] {
	const unapplied: string[] = [];
	for (const section of sections) {
		for (const field of section.fields) {
			if (field.kind === 'readonly') {
				continue;
			}
			if ((requested[field.key] ?? '').trim() !== (actual[field.key] ?? '').trim()) {
				unapplied.push(field.title);
			}
		}
	}
	return unapplied;
}

// ============================================================================
// Кластер
// ============================================================================

export function toClusterForm(record: RacRecord): PropertyValues {
	const values: PropertyValues = {};
	for (const section of CLUSTER_SECTIONS) {
		for (const field of section.fields) {
			const raw = record[field.key] ?? '';
			values[field.key] = field.kind === 'flag' ? (isRacFlagOn(raw) ? 'on' : 'off') : raw;
		}
	}
	return values;
}

export function buildClusterChange(before: PropertyValues, after: PropertyValues): ClusterUpdate {
	const flagKeys = new Set(
		CLUSTER_SECTIONS.flatMap((s) => s.fields)
			.filter((f) => f.kind === 'flag')
			.map((f) => f.key)
	);
	const diff = changedValues(before, after, CLUSTER_SECTIONS);
	const change: ClusterUpdate = {};
	for (const [key, val] of Object.entries(diff)) {
		change[key] = flagKeys.has(key) ? (isRacFlagOn(val) ? 'yes' : 'no') : val;
	}
	return change;
}

export function validateClusterForm(values: PropertyValues): string[] {
	const issues = validateNumbers(values, CLUSTER_SECTIONS);
	if ((values.name ?? '').trim() === '') {
		issues.unshift('«Имя кластера»: не может быть пустым');
	}
	return issues;
}

// ============================================================================
// Информационная база
// ============================================================================

const INFOBASE_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

export function toInfobaseForm(record: RacRecord): InfobaseFormValues {
	return toPropertyValues(record, INFOBASE_SECTIONS);
}

export function buildInfobaseChange(before: InfobaseFormValues, after: InfobaseFormValues): InfobaseUpdate {
	const diff = changedValues(before, after, INFOBASE_SECTIONS);
	const change: InfobaseUpdate = {};
	for (const [key, val] of Object.entries(diff)) {
		switch (key) {
			case 'sessions-deny':
				change.sessionsDeny = val === 'on';
				break;
			case 'scheduled-jobs-deny':
				change.scheduledJobsDeny = val === 'on';
				break;
			case 'denied-message':
				change.deniedMessage = val;
				break;
			case 'permission-code':
				change.permissionCode = val;
				break;
			case 'denied-from':
				change.deniedFrom = val;
				break;
			case 'denied-to':
				change.deniedTo = val;
				break;
			case 'license-distribution':
				change.licenseDistribution = val === 'deny' ? 'deny' : 'allow';
				break;
			case 'descr':
				change.descr = val;
				break;
			case 'security-profile-name':
				change.securityProfile = val;
				break;
			case 'safe-mode-security-profile-name':
				change.safeModeSecurityProfile = val;
				break;
			default:
				break;
		}
	}
	return change;
}

export function isEmptyInfobaseChange(change: InfobaseUpdate): boolean {
	return Object.keys(change).length === 0;
}

export function validateInfobaseForm(values: InfobaseFormValues): string[] {
	const issues: string[] = [];
	for (const [key, title] of [
		['denied-from', 'Блокировка с'],
		['denied-to', 'Блокировка по'],
	] as const) {
		const raw = (values[key] ?? '').trim();
		if (raw !== '' && !INFOBASE_DATE_RE.test(raw)) {
			issues.push(`«${title}»: укажите дату и время`);
		}
	}
	return issues;
}

// ============================================================================
// Рабочий сервер
// ============================================================================

const PORT_RANGE_RE = /^\d{1,5}:\d{1,5}(\s*,\s*\d{1,5}:\d{1,5})*$/;

export function toServerForm(record: RacRecord): PropertyValues {
	return toPropertyValues(record, SERVER_SECTIONS);
}

export function buildServerChange(before: PropertyValues, after: PropertyValues): Record<string, string> {
	return changedValues(before, after, SERVER_SECTIONS);
}

export function validateServerForm(values: PropertyValues): string[] {
	const issues = validateNumbers(values, SERVER_SECTIONS);
	const range = (values['port-range'] ?? '').trim();
	if (range !== '' && !PORT_RANGE_RE.test(range)) {
		issues.push('«Диапазон портов процессов»: ожидается 1560:1591');
	}
	return issues;
}

// ============================================================================
// Администратор кластера / агента
// ============================================================================

export function adminSections(editing: boolean): PropertySection[] {
	return [
		{
			title: 'Администратор',
			fields: [
				{ key: 'name', title: 'Имя', kind: editing ? 'readonly' : 'text' },
				{ key: 'descr', title: 'Описание', kind: 'text' },
			],
		},
		{
			title: 'Способы входа',
			fields: [
				{ key: 'auth-pwd', title: 'Аутентификация паролем', kind: 'flag' },
				{
					key: 'pwd',
					title: 'Пароль',
					kind: 'password',
					hint: editing
						? 'Платформа не отдаёт сохранённый пароль: оставьте пустым, чтобы задать вход без пароля, или введите новый.'
						: 'Пароль администратора.',
				},
				{ key: 'auth-os', title: 'Аутентификация средствами ОС', kind: 'flag' },
				{
					key: 'os-user',
					title: 'Пользователь операционной системы',
					kind: 'text',
					hint: 'Имя учётной записи ОС, например DOMAIN\\user.',
				},
			],
		},
	];
}

export function toAdminForm(admin?: AdminInfo): PropertyValues {
	return {
		name: admin?.name ?? '',
		descr: admin?.descr ?? '',
		'auth-pwd': !admin || admin.auth.includes('pwd') ? 'on' : 'off',
		'auth-os': admin?.auth.includes('os') ? 'on' : 'off',
		'os-user': admin?.osUser ?? '',
		pwd: '',
	};
}

export function validateAdminForm(values: PropertyValues): string[] {
	const issues: string[] = [];
	if ((values.name ?? '').trim() === '') {
		issues.push('«Имя»: не может быть пустым');
	}
	const usePwd = values['auth-pwd'] === 'on';
	const useOs = values['auth-os'] === 'on';
	if (!usePwd && !useOs) {
		issues.push('Выберите хотя бы один способ входа: пароль или средства операционной системы');
	}
	if (useOs && (values['os-user'] ?? '').trim() === '') {
		issues.push('«Пользователь операционной системы»: обязателен при входе средствами ОС');
	}
	return issues;
}

export function toAdminRegistration(values: PropertyValues): AdminRegistration {
	const usePwd = values['auth-pwd'] === 'on';
	const useOs = values['auth-os'] === 'on';
	const auth: AdminRegistration['auth'] = usePwd && useOs ? 'pwd,os' : useOs ? 'os' : 'pwd';
	return {
		name: (values.name ?? '').trim(),
		auth,
		password: usePwd ? (values.pwd ?? '') : undefined,
		descr: values.descr ?? '',
		osUser: useOs ? (values['os-user'] ?? '').trim() : undefined,
	};
}

// ============================================================================
// Карточки объектов только для чтения
// ============================================================================

export function formatCardValue(value: string, format: CardValueFormat = 'text'): string {
	if (value === '') {
		return '';
	}
	switch (format) {
		case 'bytes':
			return value === '0' ? '0' : formatBytes(value);
		case 'millis':
			return formatMillis(value);
		case 'date':
			return formatRacDateTime(value);
		case 'app':
			return appTitle(value);
		case 'flag':
			return isRacFlagOn(value) ? 'да' : 'нет';
		case 'seconds':
			return value === '0' ? '' : `${value} с`;
		default:
			return value;
	}
}

export function readonlySections(kind: ReadonlyCardKind): PropertySection[] {
	return READONLY_CARD_SCHEMAS[kind].map((section) => ({
		title: section.title,
		fields: section.fields.map((field) => ({
			key: field.key,
			title: field.title,
			kind: 'readonly' as const,
		})),
	}));
}

export function toReadonlyValues(kind: ReadonlyCardKind, record: RacRecord): PropertyValues {
	const values: PropertyValues = {};
	for (const section of READONLY_CARD_SCHEMAS[kind]) {
		for (const field of section.fields) {
			values[field.key] = formatCardValue(record[field.key] ?? '', field.format);
		}
	}
	return values;
}
