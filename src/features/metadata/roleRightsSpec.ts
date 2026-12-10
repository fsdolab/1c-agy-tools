/**
 * Спецификация прав ролей 1С:Предприятие 8.3.27 (формат 1C:EDT).
 *
 * Содержит:
 * - человекочитаемые русские подписи всех прав;
 * - матрицу доступных прав для каждого вида метаданных с порядком (`order`)
 *   и графом зависимостей (`parentRights` / `childRights`);
 * - признак поддержки RLS (`Read`, `Insert`, `Update`, `Delete`);
 * - функции разрешения вида объекта по полному имени и каскадного изменения прав.
 *
 * @module roleRightsSpec
 */

/** Описание одного права применительно к конкретному виду метаданных. */
export interface RightSpec {
	readonly name: string;
	readonly label: string;
	readonly order: number;
	readonly rlsSupported: boolean;
	readonly parentRights: readonly string[];
	readonly childRights: readonly string[];
}

/** Внутреннее компактное описание права до материализации `RightSpec`. */
interface CompactRightEntry {
	readonly name: string;
	readonly order: number;
	readonly parents?: readonly string[];
	readonly children?: readonly string[];
}

/** Права, поддерживающие ограничение доступа на уровне записей (RLS). */
export const RLS_SUPPORTED_RIGHTS: ReadonlySet<string> = new Set([
	'Read',
	'Insert',
	'Update',
	'Delete',
]);

/** Русские человекочитаемые подписи всех прав платформы 8.3.27. */
export const RIGHT_LABELS_RU: Readonly<Record<string, string>> = {
	ActiveUsers: 'Активные пользователи',
	Administration: 'Администрирование',
	AllFunctionsMode: 'Режим "Все функции"',
	AnalyticsSystemClient: 'Клиент системы аналитики',
	Automation: 'Automation',
	CollaborationSystemInfoBaseRegistration: 'Регистрация системы взаимодействия',
	ConfigurationExtensionsAdministration: 'Администрирование расширений конфигурации',
	DataAdministration: 'Администрирование данных',
	Delete: 'Удаление',
	Edit: 'Редактирование',
	EditDataHistoryVersionComment: 'Редактирование комментария версии истории данных',
	EventLog: 'Журнал регистрации',
	ExclusiveMode: 'Монопольный режим',
	ExclusiveModeTerminationAtSessionStart: 'Завершение монопольного режима при начале сеанса',
	Execute: 'Выполнение',
	ExternalConnection: 'Внешнее соединение',
	Get: 'Получение',
	InputByString: 'Ввод по строке',
	Insert: 'Добавление',
	InteractiveActivate: 'Интерактивная активация',
	InteractiveChangeOfPosted: 'Интерактивное изменение проведенных',
	InteractiveClearDeletionMark: 'Интерактивное снятие пометки удаления',
	InteractiveClearDeletionMarkPredefinedData: 'Интерактивное снятие пометки удаления предопределенных',
	InteractiveDelete: 'Интерактивное удаление',
	InteractiveDeleteMarked: 'Интерактивное удаление помеченных',
	InteractiveDeleteMarkedPredefinedData: 'Интерактивное удаление помеченных предопределенных',
	InteractiveDeletePredefinedData: 'Интерактивное удаление предопределенных',
	InteractiveExecute: 'Интерактивное выполнение',
	InteractiveInsert: 'Интерактивное добавление',
	InteractiveOpenExtDataProcessors: 'Интерактивное открытие внешних обработок',
	InteractiveOpenExtReports: 'Интерактивное открытие внешних отчетов',
	InteractivePosting: 'Интерактивное проведение',
	InteractivePostingRegular: 'Интерактивное проведение неоперативное',
	InteractiveSetDeletionMark: 'Интерактивная пометка на удаление',
	InteractiveSetDeletionMarkPredefinedData: 'Интерактивная пометка на удаление предопределенных',
	InteractiveStart: 'Интерактивный старт',
	InteractiveUndoPosting: 'Интерактивная отмена проведения',
	MainWindowModeEmbeddedWorkplace: 'Режим основного окна "Встроенное рабочее место"',
	MainWindowModeFullscreenWorkplace: 'Режим основного окна "Полноэкранное рабочее место"',
	MainWindowModeKiosk: 'Режим основного окна "Киоск"',
	MainWindowModeNormal: 'Режим основного окна "Обычный"',
	MainWindowModeWorkplace: 'Режим основного окна "Рабочее место"',
	MobileClient: 'Мобильный клиент',
	Output: 'Вывод',
	Posting: 'Проведение',
	Read: 'Чтение',
	ReadDataHistory: 'Чтение истории данных',
	ReadDataHistoryOfMissingData: 'Чтение истории данных отсутствующих данных',
	SaveUserData: 'Сохранение данных пользователя',
	SessionOSAuthenticationChange: 'Изменение аутентификации операционной системы сеанса',
	SessionStandardAuthenticationChange: 'Изменение стандартной аутентификации сеанса',
	Set: 'Установка',
	StandardAuthenticationChange: 'Изменение стандартной аутентификации текущего пользователя',
	Start: 'Старт',
	SwitchToDataHistoryVersion: 'Переход на версию истории данных',
	TechnicalSpecialistMode: 'Режим технического специалиста',
	ThickClient: 'Толстый клиент',
	ThinClient: 'Тонкий клиент',
	TotalsControl: 'Управление итогами',
	UndoPosting: 'Отмена проведения',
	Update: 'Изменение',
	UpdateDataBaseConfiguration: 'Обновление конфигурации базы данных',
	UpdateDataHistory: 'Изменение истории данных',
	UpdateDataHistoryOfMissingData: 'Изменение истории данных отсутствующих данных',
	UpdateDataHistorySettings: 'Изменение настроек истории данных',
	UpdateDataHistoryVersionComment: 'Изменение комментария версии истории данных',
	Use: 'Использование',
	View: 'Просмотр',
	ViewDataHistory: 'Просмотр истории данных',
	WebClient: 'Веб-клиент',
};

/**
 * Возвращает человекочитаемую русскую подпись права.
 */
export function getRightLabelRu(rightName: string): string {
	return RIGHT_LABELS_RU[rightName] ?? rightName;
}

function buildRightSpecs(entries: readonly CompactRightEntry[]): readonly RightSpec[] {
	return entries
		.map((entry) => ({
			name: entry.name,
			label: getRightLabelRu(entry.name),
			order: entry.order,
			rlsSupported: RLS_SUPPORTED_RIGHTS.has(entry.name),
			parentRights: entry.parents ?? [],
			childRights: entry.children ?? [],
		}))
		.sort((a, b) => a.order - b.order);
}

const CONFIGURATION_RIGHTS = buildRightSpecs([
	{ name: 'Administration', order: 0, parents: ['DataAdministration'] },
	{ name: 'DataAdministration', order: 1, children: ['Administration'] },
	{ name: 'UpdateDataBaseConfiguration', order: 2 },
	{ name: 'ExclusiveMode', order: 3 },
	{ name: 'ActiveUsers', order: 4 },
	{ name: 'EventLog', order: 5 },
	{ name: 'ThinClient', order: 6 },
	{ name: 'WebClient', order: 7 },
	{ name: 'MobileClient', order: 8 },
	{ name: 'ThickClient', order: 9 },
	{ name: 'ExternalConnection', order: 10 },
	{ name: 'Automation', order: 11 },
	{ name: 'TechnicalSpecialistMode', order: 12 },
	{ name: 'CollaborationSystemInfoBaseRegistration', order: 13 },
	{ name: 'MainWindowModeNormal', order: 14 },
	{ name: 'MainWindowModeWorkplace', order: 15 },
	{ name: 'MainWindowModeEmbeddedWorkplace', order: 16 },
	{ name: 'MainWindowModeFullscreenWorkplace', order: 17 },
	{ name: 'MainWindowModeKiosk', order: 18 },
	{ name: 'AnalyticsSystemClient', order: 19 },
	{ name: 'ExclusiveModeTerminationAtSessionStart', order: 20 },
	{ name: 'SaveUserData', order: 21 },
	{ name: 'ConfigurationExtensionsAdministration', order: 22 },
	{ name: 'InteractiveOpenExtDataProcessors', order: 23 },
	{ name: 'InteractiveOpenExtReports', order: 24 },
	{ name: 'Output', order: 25 },
]);

const VIEW_ONLY_RIGHTS = buildRightSpecs([
	{ name: 'View', order: 0 },
]);

const USE_ONLY_RIGHTS = buildRightSpecs([
	{ name: 'Use', order: 0 },
]);

const VIEW_EDIT_RIGHTS = buildRightSpecs([
	{ name: 'View', order: 0, children: ['Edit'] },
	{ name: 'Edit', order: 1, parents: ['View'] },
]);

const USE_VIEW_RIGHTS = buildRightSpecs([
	{ name: 'Use', order: 0, children: ['View'] },
	{ name: 'View', order: 1, parents: ['Use'] },
]);

const READ_VIEW_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['View'] },
	{ name: 'View', order: 1, parents: ['Read'] },
]);

const READ_UPDATE_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Update'] },
	{ name: 'Update', order: 1, parents: ['Read'] },
]);

const SESSION_PARAMETER_RIGHTS = buildRightSpecs([
	{ name: 'Get', order: 0 },
	{ name: 'Set', order: 1 },
]);

const CONSTANT_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Update', 'View', 'ReadDataHistory'] },
	{ name: 'Update', order: 1, parents: ['Read'], children: ['Edit'] },
	{ name: 'View', order: 2, parents: ['Read'], children: ['Edit', 'ViewDataHistory', 'EditDataHistoryVersionComment', 'SwitchToDataHistoryVersion'] },
	{ name: 'Edit', order: 3, parents: ['Update', 'View'] },
	{ name: 'ReadDataHistory', order: 4, parents: ['Read'], children: ['UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'UpdateDataHistory', order: 5, parents: ['ReadDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 6 },
	{ name: 'UpdateDataHistoryVersionComment', order: 7, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 8, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 9, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 10, parents: ['View'] },
]);

const EXCHANGE_PLAN_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'View', 'InputByString', 'ReadDataHistory'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete', 'InteractiveDeleteMarked'] },
	{
		name: 'View',
		order: 4,
		parents: ['Read'],
		children: [
			'InteractiveInsert',
			'Edit',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InputByString',
			'ViewDataHistory',
			'EditDataHistoryVersionComment',
			'SwitchToDataHistoryVersion',
		],
	},
	{ name: 'InteractiveInsert', order: 5, parents: ['Insert', 'View', 'Edit'] },
	{
		name: 'Edit',
		order: 6,
		parents: ['Update', 'View'],
		children: [
			'InteractiveInsert',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
		],
	},
	{ name: 'InteractiveDelete', order: 7, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InteractiveSetDeletionMark', order: 8, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveClearDeletionMark', order: 9, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveDeleteMarked', order: 10, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InputByString', order: 11, parents: ['Read', 'View'] },
	{ name: 'ReadDataHistory', order: 12, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 13, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistory', order: 14, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 15, parents: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 16 },
	{ name: 'UpdateDataHistoryVersionComment', order: 17, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 18, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 19, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 20, parents: ['View'] },
]);

/** Общая матрица прав для справочников, ПВХ, планов счетов и планов видов расчёта. */
const CATALOG_LIKE_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'View', 'InputByString', 'ReadDataHistory'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete', 'InteractiveDeleteMarked'] },
	{
		name: 'View',
		order: 4,
		parents: ['Read'],
		children: [
			'InteractiveInsert',
			'Edit',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InputByString',
			'ViewDataHistory',
			'EditDataHistoryVersionComment',
			'SwitchToDataHistoryVersion',
		],
	},
	{ name: 'InteractiveInsert', order: 5, parents: ['Insert', 'View', 'Edit'] },
	{
		name: 'Edit',
		order: 6,
		parents: ['Update', 'View'],
		children: [
			'InteractiveInsert',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
		],
	},
	{ name: 'InteractiveDelete', order: 7, parents: ['Delete', 'View', 'Edit'], children: ['InteractiveDeletePredefinedData'] },
	{ name: 'InteractiveSetDeletionMark', order: 8, parents: ['Update', 'View', 'Edit'], children: ['InteractiveSetDeletionMarkPredefinedData'] },
	{ name: 'InteractiveClearDeletionMark', order: 9, parents: ['Update', 'View', 'Edit'], children: ['InteractiveClearDeletionMarkPredefinedData'] },
	{ name: 'InteractiveDeleteMarked', order: 10, parents: ['Delete', 'View', 'Edit'], children: ['InteractiveDeleteMarkedPredefinedData'] },
	{ name: 'InputByString', order: 11, parents: ['Read', 'View'] },
	{ name: 'InteractiveDeletePredefinedData', order: 12, parents: ['InteractiveDelete'] },
	{ name: 'InteractiveSetDeletionMarkPredefinedData', order: 13, parents: ['InteractiveSetDeletionMark'] },
	{ name: 'InteractiveClearDeletionMarkPredefinedData', order: 14, parents: ['InteractiveClearDeletionMark'] },
	{ name: 'InteractiveDeleteMarkedPredefinedData', order: 15, parents: ['InteractiveDeleteMarked'] },
	{ name: 'ReadDataHistory', order: 16, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 17, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistory', order: 18, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 19, parents: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 20 },
	{ name: 'UpdateDataHistoryVersionComment', order: 21, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 22, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 23, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 24, parents: ['View'] },
]);

const DOCUMENT_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'Posting', 'UndoPosting', 'View', 'InputByString', 'ReadDataHistory'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Posting', 'UndoPosting', 'Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark', 'InteractiveChangeOfPosted'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete', 'InteractiveDeleteMarked'] },
	{ name: 'Posting', order: 4, parents: ['Read', 'Update'], children: ['InteractivePosting', 'InteractivePostingRegular'] },
	{ name: 'UndoPosting', order: 5, parents: ['Read', 'Update'], children: ['InteractiveUndoPosting'] },
	{
		name: 'View',
		order: 6,
		parents: ['Read'],
		children: [
			'InteractiveInsert',
			'Edit',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InteractivePosting',
			'InteractiveUndoPosting',
			'InteractiveChangeOfPosted',
			'InputByString',
			'ViewDataHistory',
			'EditDataHistoryVersionComment',
			'SwitchToDataHistoryVersion',
		],
	},
	{ name: 'InteractiveInsert', order: 7, parents: ['Insert', 'View', 'Edit'] },
	{
		name: 'Edit',
		order: 8,
		parents: ['Update', 'View'],
		children: [
			'InteractiveInsert',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InteractivePosting',
			'InteractiveUndoPosting',
			'InteractiveChangeOfPosted',
		],
	},
	{ name: 'InteractiveDelete', order: 9, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InteractiveSetDeletionMark', order: 10, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveClearDeletionMark', order: 11, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveDeleteMarked', order: 12, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InteractivePosting', order: 13, parents: ['Posting', 'View', 'Edit'], children: ['InteractivePostingRegular'] },
	{ name: 'InteractivePostingRegular', order: 14, parents: ['Posting', 'InteractivePosting'] },
	{ name: 'InteractiveUndoPosting', order: 15, parents: ['UndoPosting', 'View', 'Edit'] },
	{ name: 'InteractiveChangeOfPosted', order: 16, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InputByString', order: 17, parents: ['Read', 'View'] },
	{ name: 'ReadDataHistory', order: 18, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 19, parents: ['ReadDataHistory'] },
	{ name: 'UpdateDataHistory', order: 20, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 21, parents: ['UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 22 },
	{ name: 'UpdateDataHistoryVersionComment', order: 23, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 24, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 25, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 26, parents: ['View'] },
]);

const INFORMATION_REGISTER_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Update', 'View', 'ReadDataHistory'] },
	{ name: 'Update', order: 1, parents: ['Read'], children: ['Edit'] },
	{ name: 'View', order: 2, parents: ['Read'], children: ['Edit', 'ViewDataHistory', 'EditDataHistoryVersionComment', 'SwitchToDataHistoryVersion'] },
	{ name: 'Edit', order: 3, parents: ['Update', 'View'] },
	{ name: 'TotalsControl', order: 4 },
	{ name: 'ReadDataHistory', order: 5, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 6, parents: ['ReadDataHistory'] },
	{ name: 'UpdateDataHistory', order: 7, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 8, parents: ['UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 9 },
	{ name: 'UpdateDataHistoryVersionComment', order: 10, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 11, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 12, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 13, parents: ['View'] },
]);

const ACCUMULATION_OR_ACCOUNTING_REGISTER_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Update', 'View'] },
	{ name: 'Update', order: 1, parents: ['Read'], children: ['Edit'] },
	{ name: 'View', order: 2, parents: ['Read'], children: ['Edit'] },
	{ name: 'Edit', order: 3, parents: ['Update', 'View'] },
	{ name: 'TotalsControl', order: 4 },
]);

const CALCULATION_REGISTER_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Update', 'View'] },
	{ name: 'Update', order: 1, parents: ['Read'], children: ['Edit'] },
	{ name: 'View', order: 2, parents: ['Read'], children: ['Edit'] },
	{ name: 'Edit', order: 3, parents: ['Update', 'View'] },
]);

const BUSINESS_PROCESS_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'View', 'InputByString', 'InteractiveActivate', 'Start', 'InteractiveStart', 'ReadDataHistory'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark', 'InteractiveActivate', 'Start', 'InteractiveStart'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete', 'InteractiveDeleteMarked'] },
	{
		name: 'View',
		order: 4,
		parents: ['Read'],
		children: [
			'InteractiveInsert',
			'Edit',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InputByString',
			'ViewDataHistory',
			'EditDataHistoryVersionComment',
			'SwitchToDataHistoryVersion',
		],
	},
	{ name: 'InteractiveInsert', order: 5, parents: ['Insert', 'View', 'Edit'] },
	{
		name: 'Edit',
		order: 6,
		parents: ['Update', 'View'],
		children: [
			'InteractiveInsert',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
		],
	},
	{ name: 'InteractiveDelete', order: 7, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InteractiveSetDeletionMark', order: 8, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveClearDeletionMark', order: 9, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveDeleteMarked', order: 10, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InputByString', order: 11, parents: ['Read', 'View'] },
	{ name: 'InteractiveActivate', order: 12, parents: ['Read', 'Update'] },
	{ name: 'Start', order: 13, parents: ['Read', 'Update'], children: ['InteractiveStart'] },
	{ name: 'InteractiveStart', order: 14, parents: ['Read', 'Update', 'Start'] },
	{ name: 'ReadDataHistory', order: 15, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 16, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistory', order: 17, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 18, parents: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 19 },
	{ name: 'UpdateDataHistoryVersionComment', order: 20, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 21, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 22, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 23, parents: ['View'] },
]);

const TASK_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'View', 'InputByString', 'InteractiveActivate', 'Execute', 'InteractiveExecute', 'ReadDataHistory'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Edit', 'InteractiveSetDeletionMark', 'InteractiveClearDeletionMark', 'InteractiveActivate', 'Execute', 'InteractiveExecute'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete', 'InteractiveDeleteMarked'] },
	{
		name: 'View',
		order: 4,
		parents: ['Read'],
		children: [
			'InteractiveInsert',
			'Edit',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
			'InputByString',
			'ViewDataHistory',
			'EditDataHistoryVersionComment',
			'SwitchToDataHistoryVersion',
		],
	},
	{ name: 'InteractiveInsert', order: 5, parents: ['Insert', 'View', 'Edit'] },
	{
		name: 'Edit',
		order: 6,
		parents: ['Update', 'View'],
		children: [
			'InteractiveInsert',
			'InteractiveDelete',
			'InteractiveSetDeletionMark',
			'InteractiveClearDeletionMark',
			'InteractiveDeleteMarked',
		],
	},
	{ name: 'InteractiveDelete', order: 7, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InteractiveSetDeletionMark', order: 8, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveClearDeletionMark', order: 9, parents: ['Update', 'View', 'Edit'] },
	{ name: 'InteractiveDeleteMarked', order: 10, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InputByString', order: 11, parents: ['Read', 'View'] },
	{ name: 'InteractiveActivate', order: 12, parents: ['Read', 'Update'] },
	{ name: 'Execute', order: 13, parents: ['Read', 'Update'], children: ['InteractiveExecute'] },
	{ name: 'InteractiveExecute', order: 14, parents: ['Read', 'Update', 'Execute'] },
	{ name: 'ReadDataHistory', order: 15, parents: ['Read'], children: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory', 'UpdateDataHistoryVersionComment', 'ViewDataHistory'] },
	{ name: 'ReadDataHistoryOfMissingData', order: 16, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistory', order: 17, parents: ['ReadDataHistory'], children: ['UpdateDataHistoryOfMissingData'] },
	{ name: 'UpdateDataHistoryOfMissingData', order: 18, parents: ['ReadDataHistoryOfMissingData', 'UpdateDataHistory'] },
	{ name: 'UpdateDataHistorySettings', order: 19 },
	{ name: 'UpdateDataHistoryVersionComment', order: 20, parents: ['ReadDataHistory'], children: ['EditDataHistoryVersionComment'] },
	{ name: 'ViewDataHistory', order: 21, parents: ['View', 'ReadDataHistory'] },
	{ name: 'EditDataHistoryVersionComment', order: 22, parents: ['View', 'UpdateDataHistoryVersionComment'] },
	{ name: 'SwitchToDataHistoryVersion', order: 23, parents: ['View'] },
]);

const EXTERNAL_DATA_SOURCE_RIGHTS = buildRightSpecs([
	{ name: 'Use', order: 0 },
	{ name: 'Administration', order: 1 },
	{ name: 'StandardAuthenticationChange', order: 2 },
	{ name: 'SessionStandardAuthenticationChange', order: 3 },
	{ name: 'SessionOSAuthenticationChange', order: 4 },
]);

const TABLE_RIGHTS = buildRightSpecs([
	{ name: 'Read', order: 0, children: ['Insert', 'Update', 'Delete', 'View', 'InputByString'] },
	{ name: 'Insert', order: 1, parents: ['Read'], children: ['InteractiveInsert'] },
	{ name: 'Update', order: 2, parents: ['Read'], children: ['Edit'] },
	{ name: 'Delete', order: 3, parents: ['Read'], children: ['InteractiveDelete'] },
	{ name: 'View', order: 4, parents: ['Read'], children: ['InteractiveInsert', 'Edit', 'InteractiveDelete', 'InputByString'] },
	{ name: 'InteractiveInsert', order: 5, parents: ['Insert', 'View', 'Edit'] },
	{ name: 'Edit', order: 6, parents: ['Update', 'View'], children: ['InteractiveInsert', 'InteractiveDelete'] },
	{ name: 'InteractiveDelete', order: 7, parents: ['Delete', 'View', 'Edit'] },
	{ name: 'InputByString', order: 8, parents: ['Read', 'View'] },
]);

const EMPTY_RIGHTS: readonly RightSpec[] = [];

/**
 * Матрица доступных прав по виду объекта метаданных (eClass / тип FQN).
 * Согласовано с `rightInfos.xml` и `RightsInfoService` в 1C:EDT 2026.2.2.
 */
export const RIGHTS_BY_OBJECT_KIND: Readonly<Record<string, readonly RightSpec[]>> = {
	Configuration: CONFIGURATION_RIGHTS,
	Subsystem: VIEW_ONLY_RIGHTS,
	SessionParameter: SESSION_PARAMETER_RIGHTS,
	CommonAttribute: VIEW_EDIT_RIGHTS,
	ExchangePlan: EXCHANGE_PLAN_RIGHTS,
	FilterCriterion: VIEW_ONLY_RIGHTS,
	CommonForm: VIEW_ONLY_RIGHTS,
	CommonCommand: VIEW_ONLY_RIGHTS,
	Constant: CONSTANT_RIGHTS,
	Catalog: CATALOG_LIKE_RIGHTS,
	Document: DOCUMENT_RIGHTS,
	Sequence: READ_UPDATE_RIGHTS,
	DocumentJournal: READ_VIEW_RIGHTS,
	Enum: EMPTY_RIGHTS,
	Report: USE_VIEW_RIGHTS,
	DataProcessor: USE_VIEW_RIGHTS,
	ChartOfCharacteristicTypes: CATALOG_LIKE_RIGHTS,
	ChartOfAccounts: CATALOG_LIKE_RIGHTS,
	ChartOfCalculationTypes: CATALOG_LIKE_RIGHTS,
	InformationRegister: INFORMATION_REGISTER_RIGHTS,
	AccumulationRegister: ACCUMULATION_OR_ACCOUNTING_REGISTER_RIGHTS,
	AccountingRegister: ACCUMULATION_OR_ACCOUNTING_REGISTER_RIGHTS,
	CalculationRegister: CALCULATION_REGISTER_RIGHTS,
	BusinessProcess: BUSINESS_PROCESS_RIGHTS,
	Task: TASK_RIGHTS,
	SettingsStorage: EMPTY_RIGHTS,
	HTTPService: EMPTY_RIGHTS,
	WebService: EMPTY_RIGHTS,
	IntegrationService: EMPTY_RIGHTS,
	Bot: EMPTY_RIGHTS,
	ExternalDataSource: EXTERNAL_DATA_SOURCE_RIGHTS,
	// Подчинённые объекты
	BasicFeature: VIEW_EDIT_RIGHTS,
	Attribute: VIEW_EDIT_RIGHTS,
	AccountingFlag: VIEW_EDIT_RIGHTS,
	ExtDimensionAccountingFlag: VIEW_EDIT_RIGHTS,
	AddressingAttribute: VIEW_EDIT_RIGHTS,
	Field: VIEW_EDIT_RIGHTS,
	StandardAttribute: VIEW_EDIT_RIGHTS,
	Column: VIEW_EDIT_RIGHTS,
	BasicTabularSection: VIEW_EDIT_RIGHTS,
	TabularSection: VIEW_EDIT_RIGHTS,
	StandardTabularPart: VIEW_EDIT_RIGHTS,
	StandardTabularSection: VIEW_EDIT_RIGHTS,
	BasicCommand: VIEW_ONLY_RIGHTS,
	Command: VIEW_ONLY_RIGHTS,
	Operation: USE_ONLY_RIGHTS,
	Method: USE_ONLY_RIGHTS,
	IntegrationServiceChannel: USE_ONLY_RIGHTS,
	Recalculation: READ_UPDATE_RIGHTS,
	Table: TABLE_RIGHTS,
	Cube: READ_VIEW_RIGHTS,
	DimensionTable: READ_VIEW_RIGHTS,
	Dimension: VIEW_ONLY_RIGHTS,
	Resource: VIEW_ONLY_RIGHTS,
	Function: USE_VIEW_RIGHTS,
};

/**
 * Возвращает список доступных прав для указанного вида объекта метаданных
 * в порядке `order`. Для неизвестных видов возвращает пустой массив.
 */
export function getRightsForObjectKind(objectKind: string): readonly RightSpec[] {
	return RIGHTS_BY_OBJECT_KIND[objectKind] ?? EMPTY_RIGHTS;
}

/**
 * Изменяет значение права с каскадным применением зависимостей:
 * - при включении (`true`) включает все родительские права (`parentRights` транзитивно);
 * - при выключении (`false`) выключает все дочерние права (`childRights` транзитивно).
 */
export function applyRightDependencyChange(
	currentRights: ReadonlyMap<string, boolean>,
	objectKind: string,
	rightName: string,
	newValue: boolean
): Map<string, boolean> {
	const next = new Map<string, boolean>(currentRights);
	const specs = getRightsForObjectKind(objectKind);
	const byName = new Map<string, RightSpec>();
	for (const spec of specs) {
		byName.set(spec.name, spec);
	}

	next.set(rightName, newValue);
	const start = byName.get(rightName);
	if (!start) {
		return next;
	}

	const queue: RightSpec[] = [start];
	const visited = new Set<string>([rightName]);
	while (queue.length > 0) {
		const current = queue.shift()!;
		const neighbors = newValue ? current.parentRights : current.childRights;
		for (const neighborName of neighbors) {
			if (visited.has(neighborName)) {
				continue;
			}
			visited.add(neighborName);
			next.set(neighborName, newValue);
			const neighborSpec = byName.get(neighborName);
			if (neighborSpec) {
				queue.push(neighborSpec);
			}
		}
	}

	return next;
}

/**
 * Извлекает вид объекта метаданных по его полному имени из `Rights.rights`.
 *
 * Примеры:
 * - `Configuration` -> `Configuration`
 * - `Configuration.ДемонстрационноеПриложение` -> `Configuration`
 * - `Document.РасходТовара` -> `Document`
 * - `Document.РасходТовара.Attribute.Склад` -> `Attribute`
 * - `Document.РасходТовара.TabularSection.Товары` -> `TabularSection`
 * - `Subsystem.Финансы.Subsystem.Банк` -> `Subsystem`
 */
export function parseObjectKindFromFullName(fullName: string): string {
	const trimmed = fullName.trim();
	if (!trimmed) {
		return '';
	}
	const parts = trimmed.split('.');
	if (parts[0] === 'Configuration') {
		return 'Configuration';
	}
	if (parts.length === 3 && (parts[2] === 'ExtDimensionTypes' || parts[2] === 'BaseCalculationTypes')) {
		return 'StandardTabularPart';
	}
	if (parts.length >= 2) {
		const kind = parts[parts.length - 2];
		if (parts[0] !== 'ExternalDataSource' && (kind === 'Dimension' || kind === 'Resource')) {
			return 'BasicFeature';
		}
		return kind;
	}
	return parts[0];
}

/**
 * Является ли объект подчинённым реквизитом/табличной частью, для которого
 * значение по умолчанию определяется флагом `setForAttributesByDefault`.
 */
export function usesAttributeDefaultFlag(objectKind: string): boolean {
	return (
		objectKind === 'BasicFeature' ||
		objectKind === 'Attribute' ||
		objectKind === 'AccountingFlag' ||
		objectKind === 'ExtDimensionAccountingFlag' ||
		objectKind === 'AddressingAttribute' ||
		objectKind === 'Field' ||
		objectKind === 'StandardAttribute' ||
		objectKind === 'Column' ||
		objectKind === 'BasicTabularSection' ||
		objectKind === 'TabularSection' ||
		objectKind === 'StandardTabularPart' ||
		objectKind === 'StandardTabularSection' ||
		objectKind === 'Dimension' ||
		objectKind === 'Resource' ||
		objectKind === 'Function'
	);
}
