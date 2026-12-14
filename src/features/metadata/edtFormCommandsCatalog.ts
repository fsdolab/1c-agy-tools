/**
 * Загрузка глобальных команд конфигурации (Независимые и Параметризуемые) из EDT `.mdo`
 * для подвкладки «Глобальные команды» редактора формы.
 * @module edtFormCommandsCatalog
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CommandsIndexSnapshot } from '../../shared/metadataIndexContract';

export interface LoadGlobalCommandsOptions {
	readonly commandsSnapshot?: CommandsIndexSnapshot;
}

export interface EdtGlobalCommandItem {
	/** Полная ссылка команды: `CommonCommand.Имя` или `Document.Заказ.Command.Имя`. */
	readonly id: string;
	readonly name: string;
	readonly title: string;
	readonly group: string;
	readonly representation: string;
	readonly toolTip: string;
	readonly parameterTypes: readonly string[];
	readonly ownerLabel?: string;
}

export interface EdtSubsystemCommandsGroup {
	readonly name: string;
	readonly title: string;
	readonly commands: readonly EdtGlobalCommandItem[];
}

export interface EdtGlobalCommandsCatalog {
	/** Независимые команды: по подсистемам (и группа «Прочие общие команды»). */
	readonly independentSubsystems: readonly EdtSubsystemCommandsGroup[];
	/** Параметризуемые команды, подходящие под типы основного реквизита (`Объект`), включая беспараметрические команды объекта-владельца. */
	readonly parameterizedObject: readonly EdtGlobalCommandItem[];
	/** Параметризуемые команды, подходящие под типы реквизитов элементов (`Элементы`). */
	readonly parameterizedItems: readonly EdtGlobalCommandItem[];
}

export interface EdtStandardCommandEntry {
	readonly command: string;
	readonly commandRef: string;
	readonly label: string;
	readonly scope: 'Form' | 'Table' | 'DynamicList' | 'FormField' | 'CommandBar';
	readonly representation?: 'Auto' | 'Picture' | 'Text' | 'PictureAndText';
	readonly defaultButton?: boolean;
	readonly atRight?: boolean;
}

export interface EdtStandardCommandsCatalog {
	readonly form: readonly EdtStandardCommandEntry[];
	readonly table: readonly EdtStandardCommandEntry[];
	readonly dynamicList: readonly EdtStandardCommandEntry[];
	readonly formField: readonly EdtStandardCommandEntry[];
	readonly commandBar: readonly EdtStandardCommandEntry[];
	readonly labels: Readonly<Record<string, string>>;
	readonly tableLabels: Readonly<Record<string, string>>;
	readonly atRight: readonly string[];
	readonly autoCommandBar: Readonly<Record<string, readonly { readonly command?: string; readonly label?: string; readonly defaultButton?: boolean; readonly representation?: string; readonly submenu?: boolean; readonly afterOwnButtons?: boolean }[]>>;
	readonly tableCommandBar: Readonly<Record<string, readonly { readonly command?: string; readonly label?: string; readonly defaultButton?: boolean; readonly representation?: string }[]>>;
}

const FORM_STANDARD_COMMANDS: readonly EdtStandardCommandEntry[] = [
	{ command: 'WriteAndClose', commandRef: 'Form.StandardCommand.WriteAndClose', label: 'Записать и закрыть', scope: 'Form', defaultButton: true, representation: 'Text' },
	{ command: 'Write', commandRef: 'Form.StandardCommand.Write', label: 'Записать', scope: 'Form', representation: 'Auto' },
	{ command: 'PostAndClose', commandRef: 'Form.StandardCommand.PostAndClose', label: 'Провести и закрыть', scope: 'Form', defaultButton: true, representation: 'Text' },
	{ command: 'Post', commandRef: 'Form.StandardCommand.Post', label: 'Провести', scope: 'Form', representation: 'PictureAndText' },
	{ command: 'UndoPosting', commandRef: 'Form.StandardCommand.UndoPosting', label: 'Отменить проведение', scope: 'Form', representation: 'Auto' },
	{ command: 'Reread', commandRef: 'Form.StandardCommand.Reread', label: 'Перечитать', scope: 'Form', representation: 'Auto' },
	{ command: 'Copy', commandRef: 'Form.StandardCommand.Copy', label: 'Скопировать', scope: 'Form', representation: 'Auto' },
	{ command: 'Delete', commandRef: 'Form.StandardCommand.Delete', label: 'Удалить', scope: 'Form', representation: 'Auto' },
	{ command: 'SetDeletionMark', commandRef: 'Form.StandardCommand.SetDeletionMark', label: 'Пометить на удаление / Снять пометку', scope: 'Form', representation: 'Auto' },
	{ command: 'ShowInList', commandRef: 'Form.StandardCommand.ShowInList', label: 'Показать в списке', scope: 'Form', representation: 'Text' },
	{ command: 'StartAndClose', commandRef: 'Form.StandardCommand.StartAndClose', label: 'Стартовать и закрыть', scope: 'Form', defaultButton: true, representation: 'Text' },
	{ command: 'Start', commandRef: 'Form.StandardCommand.Start', label: 'Старт', scope: 'Form', representation: 'PictureAndText' },
	{ command: 'ExecuteAndClose', commandRef: 'Form.StandardCommand.ExecuteAndClose', label: 'Выполнить и закрыть', scope: 'Form', defaultButton: true, representation: 'Text' },
	{ command: 'Execute', commandRef: 'Form.StandardCommand.Execute', label: 'Выполнить', scope: 'Form', representation: 'PictureAndText' },
	{ command: 'SaveValues', commandRef: 'Form.StandardCommand.SaveValues', label: 'Сохранить значения...', scope: 'Form', representation: 'Auto' },
	{ command: 'RestoreValues', commandRef: 'Form.StandardCommand.RestoreValues', label: 'Восстановить значения...', scope: 'Form', representation: 'Auto' },
	{ command: 'ChangeHistory', commandRef: 'Form.StandardCommand.ChangeHistory', label: 'История изменений', scope: 'Form', representation: 'Auto' },
	{ command: 'CustomizeForm', commandRef: 'Form.StandardCommand.CustomizeForm', label: 'Изменить форму...', scope: 'Form', representation: 'Auto', atRight: true },
	{ command: 'Help', commandRef: 'Form.StandardCommand.Help', label: 'Справка', scope: 'Form', representation: 'Picture', atRight: true },
	{ command: 'Close', commandRef: 'Form.StandardCommand.Close', label: 'Закрыть', scope: 'Form', representation: 'Auto' },
	{ command: 'OK', commandRef: 'Form.StandardCommand.OK', label: 'ОК', scope: 'Form', representation: 'Auto' },
	{ command: 'Cancel', commandRef: 'Form.StandardCommand.Cancel', label: 'Отмена', scope: 'Form', representation: 'Auto' },
	{ command: 'Yes', commandRef: 'Form.StandardCommand.Yes', label: 'Да', scope: 'Form', representation: 'Auto' },
	{ command: 'No', commandRef: 'Form.StandardCommand.No', label: 'Нет', scope: 'Form', representation: 'Auto' },
	{ command: 'Retry', commandRef: 'Form.StandardCommand.Retry', label: 'Повторить', scope: 'Form', representation: 'Auto' },
	{ command: 'Abort', commandRef: 'Form.StandardCommand.Abort', label: 'Прервать', scope: 'Form', representation: 'Auto' },
	{ command: 'Ignore', commandRef: 'Form.StandardCommand.Ignore', label: 'Пропустить', scope: 'Form', representation: 'Auto' },
];

const TABLE_STANDARD_COMMANDS: readonly EdtStandardCommandEntry[] = [
	{ command: 'Add', commandRef: 'Form.Item.<Table>.StandardCommand.Add', label: 'Добавить', scope: 'Table', representation: 'Auto' },
	{ command: 'Create', commandRef: 'Form.Item.<Table>.StandardCommand.Create', label: 'Создать', scope: 'Table', representation: 'Auto' },
	{ command: 'CreateByParameter', commandRef: 'Form.Item.<Table>.StandardCommand.CreateByParameter', label: 'Создать по параметру', scope: 'Table', representation: 'Auto' },
	{ command: 'CreateFolder', commandRef: 'Form.Item.<Table>.StandardCommand.CreateFolder', label: 'Создать группу', scope: 'Table', representation: 'Auto' },
	{ command: 'Copy', commandRef: 'Form.Item.<Table>.StandardCommand.Copy', label: 'Скопировать', scope: 'Table', representation: 'Auto' },
	{ command: 'Change', commandRef: 'Form.Item.<Table>.StandardCommand.Change', label: 'Изменить', scope: 'Table', representation: 'Auto' },
	{ command: 'Delete', commandRef: 'Form.Item.<Table>.StandardCommand.Delete', label: 'Удалить', scope: 'Table', representation: 'Auto' },
	{ command: 'SetDeletionMark', commandRef: 'Form.Item.<Table>.StandardCommand.SetDeletionMark', label: 'Пометить на удаление / Снять пометку', scope: 'Table', representation: 'Auto' },
	{ command: 'Find', commandRef: 'Form.Item.<Table>.StandardCommand.Find', label: 'Найти...', scope: 'Table', representation: 'Auto' },
	{ command: 'FindByCurrentValue', commandRef: 'Form.Item.<Table>.StandardCommand.FindByCurrentValue', label: 'Найти по текущему значению', scope: 'Table', representation: 'Auto' },
	{ command: 'CancelSearch', commandRef: 'Form.Item.<Table>.StandardCommand.CancelSearch', label: 'Отменить поиск', scope: 'Table', representation: 'Auto' },
	{ command: 'Refresh', commandRef: 'Form.Item.<Table>.StandardCommand.Refresh', label: 'Обновить', scope: 'Table', representation: 'Auto' },
	{ command: 'ListSettings', commandRef: 'Form.Item.<Table>.StandardCommand.ListSettings', label: 'Настроить список...', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'LoadDynamicListSettings', commandRef: 'Form.Item.<Table>.StandardCommand.LoadDynamicListSettings', label: 'Загрузить настройки...', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'SaveDynamicListSettings', commandRef: 'Form.Item.<Table>.StandardCommand.SaveDynamicListSettings', label: 'Сохранить настройки...', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'DynamicListStandardSettings', commandRef: 'Form.Item.<Table>.StandardCommand.DynamicListStandardSettings', label: 'Стандартные настройки', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'OutputList', commandRef: 'Form.Item.<Table>.StandardCommand.OutputList', label: 'Вывести список...', scope: 'Table', representation: 'Auto' },
	{ command: 'MoveUp', commandRef: 'Form.Item.<Table>.StandardCommand.MoveUp', label: 'Переместить вверх', scope: 'Table', representation: 'Auto' },
	{ command: 'MoveDown', commandRef: 'Form.Item.<Table>.StandardCommand.MoveDown', label: 'Переместить вниз', scope: 'Table', representation: 'Auto' },
	{ command: 'MoveItem', commandRef: 'Form.Item.<Table>.StandardCommand.MoveItem', label: 'Переместить в группу', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'LevelUp', commandRef: 'Form.Item.<Table>.StandardCommand.LevelUp', label: 'На уровень вверх', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'LevelDown', commandRef: 'Form.Item.<Table>.StandardCommand.LevelDown', label: 'На уровень вниз', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'SortListAsc', commandRef: 'Form.Item.<Table>.StandardCommand.SortListAsc', label: 'Сортировать по возрастанию', scope: 'Table', representation: 'Auto' },
	{ command: 'SortListDesc', commandRef: 'Form.Item.<Table>.StandardCommand.SortListDesc', label: 'Сортировать по убыванию', scope: 'Table', representation: 'Auto' },
	{ command: 'Choose', commandRef: 'Form.Item.<Table>.StandardCommand.Choose', label: 'Выбрать', scope: 'Table', representation: 'Auto' },
	{ command: 'EditList', commandRef: 'Form.Item.<Table>.StandardCommand.EditList', label: 'Редактировать список', scope: 'Table', representation: 'Auto' },
	{ command: 'HierarchicalList', commandRef: 'Form.Item.<Table>.StandardCommand.HierarchicalList', label: 'Иерархический список', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'List', commandRef: 'Form.Item.<Table>.StandardCommand.List', label: 'Список', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'Tree', commandRef: 'Form.Item.<Table>.StandardCommand.Tree', label: 'Дерево', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'CheckAll', commandRef: 'Form.Item.<Table>.StandardCommand.CheckAll', label: 'Отметить все', scope: 'Table', representation: 'Auto' },
	{ command: 'UncheckAll', commandRef: 'Form.Item.<Table>.StandardCommand.UncheckAll', label: 'Снять отметки', scope: 'Table', representation: 'Auto' },
	{ command: 'ShowMultipleSelection', commandRef: 'Form.Item.<Table>.StandardCommand.ShowMultipleSelection', label: 'Выбрать несколько', scope: 'Table', representation: 'Auto' },
	{ command: 'ShowRowRearrangement', commandRef: 'Form.Item.<Table>.StandardCommand.ShowRowRearrangement', label: 'Переставить строки', scope: 'Table', representation: 'Auto' },
	{ command: 'Post', commandRef: 'Form.Item.<Table>.StandardCommand.Post', label: 'Провести', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'UndoPosting', commandRef: 'Form.Item.<Table>.StandardCommand.UndoPosting', label: 'Отменить проведение', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'SetDateInterval', commandRef: 'Form.Item.<Table>.StandardCommand.SetDateInterval', label: 'Установить интервал дат...', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'ChangeHistory', commandRef: 'Form.Item.<Table>.StandardCommand.ChangeHistory', label: 'История изменений', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'GetURL', commandRef: 'Form.Item.<Table>.StandardCommand.GetURL', label: 'Получить ссылку', scope: 'DynamicList', representation: 'Auto' },
	{ command: 'ClearTableMarksAppearance', commandRef: 'Form.Item.<Table>.StandardCommand.ClearTableMarksAppearance', label: 'Сбросить оформление отметок', scope: 'Table', representation: 'Auto' },
	{ command: 'CopyToClipboard', commandRef: 'Form.Item.<Table>.StandardCommand.CopyToClipboard', label: 'Копировать в буфер обмена', scope: 'Table', representation: 'Auto' },
];

const FORM_FIELD_STANDARD_COMMANDS: readonly EdtStandardCommandEntry[] = [
	{ command: 'Find', commandRef: 'Form.Item.<Field>.StandardCommand.Find', label: 'Найти...', scope: 'FormField', representation: 'Auto' },
	{ command: 'FindNext', commandRef: 'Form.Item.<Field>.StandardCommand.FindNext', label: 'Найти далее', scope: 'FormField', representation: 'Auto' },
	{ command: 'FindPrevious', commandRef: 'Form.Item.<Field>.StandardCommand.FindPrevious', label: 'Найти ранее', scope: 'FormField', representation: 'Auto' },
	{ command: 'Print', commandRef: 'Form.Item.<Field>.StandardCommand.Print', label: 'Печать', scope: 'FormField', representation: 'Auto' },
	{ command: 'Preview', commandRef: 'Form.Item.<Field>.StandardCommand.Preview', label: 'Предварительный просмотр', scope: 'FormField', representation: 'Auto' },
	{ command: 'PageSetup', commandRef: 'Form.Item.<Field>.StandardCommand.PageSetup', label: 'Параметры страницы...', scope: 'FormField', representation: 'Auto' },
	{ command: 'Save', commandRef: 'Form.Item.<Field>.StandardCommand.Save', label: 'Сохранить', scope: 'FormField', representation: 'Auto' },
	{ command: 'SaveAs', commandRef: 'Form.Item.<Field>.StandardCommand.SaveAs', label: 'Сохранить как...', scope: 'FormField', representation: 'Auto' },
	{ command: 'CopyToClipboard', commandRef: 'Form.Item.<Field>.StandardCommand.CopyToClipboard', label: 'Копировать', scope: 'FormField', representation: 'Auto' },
	{ command: 'CutToClipboard', commandRef: 'Form.Item.<Field>.StandardCommand.CutToClipboard', label: 'Вырезать', scope: 'FormField', representation: 'Auto' },
	{ command: 'PasteFromClipboard', commandRef: 'Form.Item.<Field>.StandardCommand.PasteFromClipboard', label: 'Вставить', scope: 'FormField', representation: 'Auto' },
	{ command: 'Undo', commandRef: 'Form.Item.<Field>.StandardCommand.Undo', label: 'Отменить', scope: 'FormField', representation: 'Auto' },
	{ command: 'Redo', commandRef: 'Form.Item.<Field>.StandardCommand.Redo', label: 'Повторить', scope: 'FormField', representation: 'Auto' },
	{ command: 'SelectAll', commandRef: 'Form.Item.<Field>.StandardCommand.SelectAll', label: 'Выделить все', scope: 'FormField', representation: 'Auto' },
	{ command: 'ClearAll', commandRef: 'Form.Item.<Field>.StandardCommand.ClearAll', label: 'Очистить все', scope: 'FormField', representation: 'Auto' },
	{ command: 'ClearContent', commandRef: 'Form.Item.<Field>.StandardCommand.ClearContent', label: 'Очистить содержимое', scope: 'FormField', representation: 'Auto' },
];

const COMMAND_BAR_STANDARD_COMMANDS: readonly EdtStandardCommandEntry[] = [
	{ command: 'CustomizeForm', commandRef: 'Form.StandardCommand.CustomizeForm', label: 'Изменить форму...', scope: 'CommandBar', representation: 'Auto', atRight: true },
	{ command: 'Help', commandRef: 'Form.StandardCommand.Help', label: 'Справка', scope: 'CommandBar', representation: 'Picture', atRight: true },
	{ command: 'Refresh', commandRef: 'Form.StandardCommand.Refresh', label: 'Обновить', scope: 'CommandBar', representation: 'Auto' },
];

/** Полный встроенный каталог стандартных команд управляемой формы 1C:EDT. */
export const EDT_STANDARD_COMMANDS: EdtStandardCommandsCatalog = {
	form: FORM_STANDARD_COMMANDS,
	table: TABLE_STANDARD_COMMANDS,
	dynamicList: TABLE_STANDARD_COMMANDS,
	formField: FORM_FIELD_STANDARD_COMMANDS,
	commandBar: COMMAND_BAR_STANDARD_COMMANDS,
	labels: Object.fromEntries(FORM_STANDARD_COMMANDS.map((c) => [c.command, c.label])),
	tableLabels: Object.fromEntries(TABLE_STANDARD_COMMANDS.map((c) => [c.command, c.label])),
	atRight: ['CustomizeForm', 'Help'],
	autoCommandBar: {
		CatalogObject: [
			{ command: 'WriteAndClose', defaultButton: true },
			{ command: 'Write' },
			{ command: 'Help', representation: 'Picture' },
		],
		InformationRegisterRecordManager: [
			{ command: 'WriteAndClose', defaultButton: true },
			{ command: 'Write' },
			{ command: 'Help', representation: 'Picture' },
		],
		DocumentObject: [
			{ command: 'PostAndClose', defaultButton: true },
			{ command: 'Write' },
			{ command: 'Post' },
			{ label: 'Создать на основании', submenu: true, afterOwnButtons: true },
			{ command: 'Help', representation: 'Picture' },
		],
		ChartOfCharacteristicTypesObject: [
			{ command: 'WriteAndClose', defaultButton: true },
			{ command: 'Write' },
			{ command: 'Help', representation: 'Picture' },
		],
		DataProcessorObject: [{ command: 'Help', representation: 'Picture' }],
		ReportObject: [{ command: 'Help', representation: 'Picture' }],
		TaskObject: [
			{ command: 'Write' },
			{ label: 'Создать на основании', submenu: true, afterOwnButtons: true },
		],
		BusinessProcessObject: [{ command: 'StartAndClose' }, { command: 'WriteAndClose' }],
		DynamicList: [{ representation: 'Picture' }, { command: 'Help', representation: 'Picture' }],
	},
	tableCommandBar: {
		ObjectTablePart: [{ command: 'Add' }, { representation: 'Picture' }, { representation: 'Picture' }],
		DynamicList: [{ representation: 'Picture' }],
	},
};

/** Возвращает каталог стандартных команд формы, таблиц, динамических списков, полей и командных панелей. */
export function getStandardCommandsCatalog(): EdtStandardCommandsCatalog {
	return EDT_STANDARD_COMMANDS;
}

/** Строит список стандартных команд для конкретного элемента формы (`Table`, `FormField`, `CommandBar`). */
export function buildItemStandardCommands(
	itemName: string,
	itemType: string,
	isDynamicList = false
): EdtStandardCommandEntry[] {
	const safeName = itemName.trim();
	if (!safeName) {
		return [];
	}
	if (itemType === 'Table') {
		return TABLE_STANDARD_COMMANDS
			.filter((c) => isDynamicList || c.scope === 'Table')
			.map((c) => ({
				...c,
				commandRef: `Form.Item.${safeName}.StandardCommand.${c.command}`,
			}));
	}
	if (itemType === 'CommandBar' || itemType === 'AutoCommandBar') {
		return COMMAND_BAR_STANDARD_COMMANDS.map((c) => ({
			...c,
			commandRef:
				itemType === 'AutoCommandBar'
					? `Form.StandardCommand.${c.command}`
					: `Form.Item.${safeName}.StandardCommand.${c.command}`,
		}));
	}
	return FORM_FIELD_STANDARD_COMMANDS.map((c) => ({
		...c,
		commandRef: `Form.Item.${safeName}.StandardCommand.${c.command}`,
	}));
}

const OBJECT_FOLDER_TO_MD_TYPE: ReadonlyArray<readonly [string, string, string]> = [
	['Catalogs', 'Catalog', 'CatalogRef'],
	['Documents', 'Document', 'DocumentRef'],
	['DataProcessors', 'DataProcessor', 'DataProcessorObject'],
	['Reports', 'Report', 'ReportObject'],
	['BusinessProcesses', 'BusinessProcess', 'BusinessProcessRef'],
	['Tasks', 'Task', 'TaskRef'],
	['ChartsOfCharacteristicTypes', 'ChartOfCharacteristicTypes', 'ChartOfCharacteristicTypesRef'],
	['ChartsOfAccounts', 'ChartOfAccounts', 'ChartOfAccountsRef'],
	['ChartsOfCalculationTypes', 'ChartOfCalculationTypes', 'ChartOfCalculationTypesRef'],
	['ExchangePlans', 'ExchangePlan', 'ExchangePlanRef'],
	['InformationRegisters', 'InformationRegister', 'InformationRegisterRecordSet'],
	['AccumulationRegisters', 'AccumulationRegister', 'AccumulationRegisterRecordSet'],
];

function extractTag(block: string, tag: string): string {
	return new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block)?.[1]?.trim() ?? '';
}

function extractRuValue(block: string, tag: 'synonym' | 'toolTip'): string {
	return new RegExp(`<${tag}>[\\s\\S]*?<value>([^<]*)</value>[\\s\\S]*?</${tag}>`).exec(block)?.[1]?.trim() ?? '';
}

function extractCommandParameterTypes(block: string): string[] {
	const paramBlock = /<commandParameterType>([\s\S]*?)<\/commandParameterType>/.exec(block)?.[1];
	if (!paramBlock) {
		return [];
	}
	return [...paramBlock.matchAll(/<types>([^<]+)<\/types>/g)]
		.map((m) => m[1].trim().replace(/^cfg:/, ''))
		.filter(Boolean);
}

const FALLBACK_CONCURRENCY = 32;
const MAX_ROOT_CACHE_ENTRIES = 16;

interface RawGlobalCommandsData {
	readonly allCommonCommands: ReadonlyMap<string, EdtGlobalCommandItem>;
	readonly allParameterized: readonly EdtGlobalCommandItem[];
	readonly ownerNoParamByObject: ReadonlyMap<string, readonly EdtGlobalCommandItem[]>;
	readonly parsedSubs: ReadonlyArray<{
		readonly name: string;
		readonly title: string;
		readonly content: readonly string[];
		readonly desktop: boolean;
	}>;
}

interface CachedRootCommandsEntry {
	readonly size: number;
	readonly mtimeMs: number;
	readonly data: RawGlobalCommandsData;
}

const rawGlobalCommandsCache = new Map<string, CachedRootCommandsEntry>();

function normalizeRootKey(edtSrcRoot: string): string {
	const resolved = path.resolve(edtSrcRoot);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Сбрасывает fallback-кэш каталога глобальных команд для `edtSrcRoot` или всех корней. */
export function invalidateEdtGlobalCommandsCache(edtSrcRoot?: string): void {
	if (edtSrcRoot) {
		rawGlobalCommandsCache.delete(normalizeRootKey(edtSrcRoot));
		return;
	}
	rawGlobalCommandsCache.clear();
}

async function runWithConcurrency<T>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T) => Promise<void>
): Promise<void> {
	if (items.length === 0) {
		return;
	}
	const limit = Math.max(1, Math.min(concurrency, items.length));
	let nextIdx = 0;
	const runners = Array.from({ length: limit }, async () => {
		while (true) {
			const idx = nextIdx;
			nextIdx += 1;
			if (idx >= items.length) {
				return;
			}
			await worker(items[idx]);
		}
	});
	await Promise.all(runners);
}

function extractOwnerObjectIds(rawList: readonly string[]): Set<string> {
	const out = new Set<string>();
	for (const raw of rawList) {
		const cleaned = raw.trim().replace(/^cfg:/, '');
		if (!cleaned) {
			continue;
		}
		const m = /^([A-Za-z]+?)(?:Object|Ref|Manager|List|Selection|RecordSet|RecordManager|RecordKey)?\.(.+)$/.exec(cleaned);
		if (m) {
			out.add(`${m[1]}.${m[2]}`);
		}
	}
	return out;
}

function normalizeComparableTypes(rawList: readonly string[]): Set<string> {
	const out = new Set<string>();
	for (const raw of rawList) {
		const cleaned = raw.trim().replace(/^cfg:/, '');
		if (!cleaned) {
			continue;
		}
		out.add(cleaned);
		out.add(cleaned.replace(/^(\w+)Object\./, '$1Ref.'));
	}
	return out;
}

function buildCatalogFromRawData(
	raw: RawGlobalCommandsData,
	objectTypes: readonly string[],
	itemTypes: readonly string[]
): EdtGlobalCommandsCatalog {
	const ownerMdObjectSet = extractOwnerObjectIds(objectTypes);
	const independentSubsystems: EdtSubsystemCommandsGroup[] = [];
	const assignedCommonCmds = new Set<string>();

	const sortedSubs = [...raw.parsedSubs].sort((a, b) => {
		if (a.desktop !== b.desktop) {
			return a.desktop ? -1 : 1;
		}
		return a.title.localeCompare(b.title, 'ru');
	});

	for (const sub of sortedSubs) {
		const cmds: EdtGlobalCommandItem[] = [];
		for (const ref of sub.content) {
			const common = raw.allCommonCommands.get(ref);
			if (common) {
				cmds.push(common);
				assignedCommonCmds.add(ref);
			}
		}
		if (cmds.length > 0) {
			cmds.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
			independentSubsystems.push({ name: sub.name, title: sub.title, commands: cmds });
		}
	}

	const unassigned = [...raw.allCommonCommands.values()]
		.filter((cmd) => !assignedCommonCmds.has(cmd.id))
		.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
	if (unassigned.length > 0) {
		independentSubsystems.push({ name: 'Other', title: 'Прочие общие команды', commands: unassigned });
	}

	const objTypeSet = normalizeComparableTypes(objectTypes);
	const itemTypeSet = normalizeComparableTypes(itemTypes);

	const parameterizedObjMap = new Map<string, EdtGlobalCommandItem>();
	for (const cmd of raw.allParameterized) {
		if (cmd.parameterTypes.some((t) => objTypeSet.has(t))) {
			parameterizedObjMap.set(cmd.id, cmd);
		}
	}
	for (const ownerObj of ownerMdObjectSet) {
		const list = raw.ownerNoParamByObject.get(ownerObj);
		if (!list) {
			continue;
		}
		for (const cmd of list) {
			if (!parameterizedObjMap.has(cmd.id)) {
				parameterizedObjMap.set(cmd.id, cmd);
			}
		}
	}
	const parameterizedObject = [...parameterizedObjMap.values()].sort((a, b) => a.title.localeCompare(b.title, 'ru'));
	const parameterizedItems = raw.allParameterized
		.filter((c) => c.parameterTypes.some((t) => itemTypeSet.has(t)))
		.sort((a, b) => a.title.localeCompare(b.title, 'ru'));

	return {
		independentSubsystems,
		parameterizedObject,
		parameterizedItems,
	};
}

function rawDataFromSnapshot(snapshot: CommandsIndexSnapshot): RawGlobalCommandsData {
	const allCommonCommands = new Map<string, EdtGlobalCommandItem>();
	const allParameterized: EdtGlobalCommandItem[] = [];
	const ownerNoParamByObject = new Map<string, EdtGlobalCommandItem[]>();

	for (const entry of snapshot.commands) {
		const item: EdtGlobalCommandItem = {
			id: entry.command,
			name: entry.name,
			title: entry.title,
			group: entry.group,
			representation: entry.representation,
			toolTip: entry.toolTip,
			parameterTypes: entry.parameterTypes,
			ownerLabel: entry.sourceKind === 'CommonCommand' ? 'Общая команда' : entry.ownerTitle || entry.ownerObject,
		};
		if (entry.parameterTypes.length > 0) {
			allParameterized.push(item);
		} else if (entry.sourceKind === 'CommonCommand') {
			allCommonCommands.set(item.id, item);
		} else if (entry.ownerObject) {
			let list = ownerNoParamByObject.get(entry.ownerObject);
			if (!list) {
				list = [];
				ownerNoParamByObject.set(entry.ownerObject, list);
			}
			list.push(item);
		}
	}

	return {
		allCommonCommands,
		allParameterized,
		ownerNoParamByObject,
		parsedSubs: snapshot.subsystems,
	};
}

async function scanRawGlobalCommandsFromDisk(edtSrcRoot: string): Promise<RawGlobalCommandsData> {
	const allCommonCommands = new Map<string, EdtGlobalCommandItem>();
	const allParameterized: EdtGlobalCommandItem[] = [];
	const ownerNoParamByObject = new Map<string, EdtGlobalCommandItem[]>();

	// 1. Общие команды (`CommonCommands/*/*.mdo`)
	const commonCmdDir = path.join(edtSrcRoot, 'CommonCommands');
	try {
		const entries = await fs.readdir(commonCmdDir, { withFileTypes: true });
		const dirs = entries.filter((d) => d.isDirectory());
		await runWithConcurrency(dirs, FALLBACK_CONCURRENCY, async (d) => {
			const mdoPath = path.join(commonCmdDir, d.name, `${d.name}.mdo`);
			try {
				const xml = await fs.readFile(mdoPath, 'utf8');
				const name = extractTag(xml, 'name') || d.name;
				const paramTypes = extractCommandParameterTypes(xml);
				const item: EdtGlobalCommandItem = {
					id: `CommonCommand.${name}`,
					name,
					title: extractRuValue(xml, 'synonym') || name,
					group: extractTag(xml, 'group') || 'ActionsPanelTools',
					representation: extractTag(xml, 'representation') || 'Auto',
					toolTip: extractRuValue(xml, 'toolTip'),
					parameterTypes: paramTypes,
					ownerLabel: 'Общая команда',
				};
				if (paramTypes.length > 0) {
					allParameterized.push(item);
				} else {
					allCommonCommands.set(item.id, item);
				}
			} catch {
				// Пропускаем некорректные/отсутствующие файлы
			}
		});
	} catch {
		// В конфигурации нет общих команд
	}

	// 2. Команды объектов конфигурации (`<commands>` внутри `.mdo`)
	const objectTasks: Array<{ readonly folder: string; readonly mdKind: string; readonly objName: string }> = [];
	await runWithConcurrency(OBJECT_FOLDER_TO_MD_TYPE, FALLBACK_CONCURRENCY, async ([folder, mdKind]) => {
		const dir = path.join(edtSrcRoot, folder);
		try {
			const entries = await fs.readdir(dir, { withFileTypes: true });
			for (const d of entries) {
				if (d.isDirectory()) {
					objectTasks.push({ folder, mdKind, objName: d.name });
				}
			}
		} catch {
			// Нет каталога этого типа
		}
	});

	await runWithConcurrency(objectTasks, FALLBACK_CONCURRENCY, async ({ folder, mdKind, objName }) => {
		const mdoPath = path.join(edtSrcRoot, folder, objName, `${objName}.mdo`);
		try {
			const xml = await fs.readFile(mdoPath, 'utf8');
			if (!xml.includes('<commands')) {
				return;
			}
			const ownerName = extractTag(xml, 'name') || objName;
			const ownerSynonym = extractRuValue(xml, 'synonym') || ownerName;
			const ownerKey = `${mdKind}.${ownerName}`;
			for (const m of xml.matchAll(/<commands(?:\s+[^>]*)?>([\s\S]*?)<\/commands>/g)) {
				const block = m[1];
				const cmdName = extractTag(block, 'name');
				if (!cmdName) {
					continue;
				}
				const paramTypes = extractCommandParameterTypes(block);
				const item: EdtGlobalCommandItem = {
					id: `${ownerKey}.Command.${cmdName}`,
					name: cmdName,
					title: extractRuValue(block, 'synonym') || cmdName,
					group: extractTag(block, 'group') || 'FormCommandBarImportant',
					representation: extractTag(block, 'representation') || 'Auto',
					toolTip: extractRuValue(block, 'toolTip'),
					parameterTypes: paramTypes,
					ownerLabel: ownerSynonym,
				};
				if (paramTypes.length > 0) {
					allParameterized.push(item);
				} else {
					let list = ownerNoParamByObject.get(ownerKey);
					if (!list) {
						list = [];
						ownerNoParamByObject.set(ownerKey, list);
					}
					list.push(item);
				}
			}
		} catch {
			// Пропускаем
		}
	});

	// 3. Подсистемы (`Subsystems/*/*.mdo`) для группировки независимых команд
	const parsedSubs: Array<{ name: string; title: string; content: string[]; desktop: boolean }> = [];
	const subsystemsDir = path.join(edtSrcRoot, 'Subsystems');
	try {
		const subEntries = await fs.readdir(subsystemsDir, { withFileTypes: true });
		const subDirs = subEntries.filter((d) => d.isDirectory());
		await runWithConcurrency(subDirs, FALLBACK_CONCURRENCY, async (d) => {
			const mdoPath = path.join(subsystemsDir, d.name, `${d.name}.mdo`);
			try {
				const xml = await fs.readFile(mdoPath, 'utf8');
				if (/<includeInCommandInterface>false<\/includeInCommandInterface>/.test(xml)) {
					return;
				}
				const name = extractTag(xml, 'name') || d.name;
				const title = extractRuValue(xml, 'synonym') || name;
				const content = [...xml.matchAll(/<content>([^<]+)<\/content>/g)].map((m) => m[1].trim());
				parsedSubs.push({
					name,
					title,
					content,
					desktop: name === 'Главное' || name === 'Основная',
				});
			} catch {
				// Пропускаем
			}
		});
	} catch {
		// Подсистем нет
	}

	return {
		allCommonCommands,
		allParameterized,
		ownerNoParamByObject,
		parsedSubs,
	};
}

/**
 * Загружает независимые (по подсистемам) и параметризуемые глобальные команды из EDT `src/`.
 * @param edtSrcRoot Корень исходников EDT (содержит `CommonCommands/`, `Subsystems/`, `Documents/`, ...).
 * @param objectTypes Типы основного реквизита формы (например `['DocumentObject.Заказ', 'DocumentRef.Заказ']`).
 * @param itemTypes Типы полей на форме (из `dataPathTypes` и `attributes`).
 * @param options Опции: предзагруженный `commandsSnapshot` из `WorkspaceMetadataIndex`.
 */
export async function loadEdtGlobalCommandsCatalog(
	edtSrcRoot: string,
	objectTypes: readonly string[] = [],
	itemTypes: readonly string[] = [],
	options?: LoadGlobalCommandsOptions
): Promise<EdtGlobalCommandsCatalog> {
	if (options?.commandsSnapshot) {
		return buildCatalogFromRawData(rawDataFromSnapshot(options.commandsSnapshot), objectTypes, itemTypes);
	}

	const rootKey = normalizeRootKey(edtSrcRoot);
	const configMdoPath = path.join(edtSrcRoot, 'Configuration', 'Configuration.mdo');
	let cfgStat: { size: number; mtimeMs: number } | undefined;
	try {
		const st = await fs.stat(configMdoPath);
		cfgStat = { size: st.size, mtimeMs: st.mtimeMs };
	} catch {
		cfgStat = undefined;
	}

	if (cfgStat) {
		const cached = rawGlobalCommandsCache.get(rootKey);
		if (cached && cached.size === cfgStat.size && cached.mtimeMs === cfgStat.mtimeMs) {
			return buildCatalogFromRawData(cached.data, objectTypes, itemTypes);
		}
	}

	const raw = await scanRawGlobalCommandsFromDisk(edtSrcRoot);
	if (cfgStat) {
		if (rawGlobalCommandsCache.size >= MAX_ROOT_CACHE_ENTRIES) {
			const firstKey = rawGlobalCommandsCache.keys().next().value;
			if (firstKey !== undefined) {
				rawGlobalCommandsCache.delete(firstKey);
			}
		}
		rawGlobalCommandsCache.set(rootKey, {
			size: cfgStat.size,
			mtimeMs: cfgStat.mtimeMs,
			data: raw,
		});
	}

	return buildCatalogFromRawData(raw, objectTypes, itemTypes);
}
