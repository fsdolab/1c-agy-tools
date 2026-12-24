/**
 * Clean-room генераторы шаблонов БСП, BSL-модулей и интерактивных заготовок макетов (`0 sync_fs`).
 *
 * @module metadataTemplateGenerators
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { classifyTemplateContent, findTemplateContent } from '../spreadsheet/spreadsheetTemplateCatalog';
import { openSpreadsheetPanel } from '../spreadsheet/spreadsheetStudioPanel';
import { openDcsEditorPanel } from './dcsStudioPanel';
import { TEMPLATE_TYPE_SPECS, type TemplateTypeSpec } from './edtTemplateScaffold';

/** UTF-8 BOM для файлов BSL-модулей. */
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/** Имя функции регистрации БСП в объектном модуле внешней обработки/отчёта. */
export const BSP_REGISTRATION_MARKER = 'СведенияОВнешнейОбработке';

/** Параметры генерации регистрации БСП. */
export interface BspRegistrationInput {
	readonly report: boolean;
	readonly presentation: string;
	readonly commandId: string;
}

/** Состояние файла BSL-модуля на диске. */
export type ModuleFileState = 'exists' | 'created' | 'binary';

/** Экранирует текст для записи внутрь XML-элемента 1C:EDT. */
export function escapeEdtXmlText(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Генерирует BSL-фрагмент `СведенияОВнешнейОбработке()` (и `ВыполнитьКоманду` для обработки). */
export function buildBspRegistration(input: BspRegistrationInput): string {
	const kindCall = input.report
		? 'ДополнительныеОтчетыИОбработкиКлиентСервер.ВидОбработкиДополнительныйОтчет()'
		: 'ДополнительныеОтчетыИОбработкиКлиентСервер.ВидОбработкиДополнительнаяОбработка()';
	const useCall = input.report
		? 'ДополнительныеОтчетыИОбработкиКлиентСервер.ТипКомандыОткрытиеФормы()'
		: 'ДополнительныеОтчетыИОбработкиКлиентСервер.ТипКомандыВызовСерверногоМетода()';

	const lines = [
		'#Если Сервер Или ТолстыйКлиентОбычноеПриложение Или ВнешнееСоединение Тогда',
		'',
		'#Область ПрограммныйИнтерфейс',
		'',
		`// Возвращает сведения о внешн${input.report ? 'ем отчёте' : 'ей обработке'}.`,
		'//',
		'// Возвращаемое значение:',
		'//   Структура - Подробнее см. ДополнительныеОтчетыИОбработки.СведенияОВнешнейОбработке().',
		'//',
		'Функция СведенияОВнешнейОбработке() Экспорт',
		'\tПараметрыРегистрации = ДополнительныеОтчетыИОбработки.СведенияОВнешнейОбработке();',
		`\tПараметрыРегистрации.Вид = ${kindCall};`,
		'\tПараметрыРегистрации.Версия = "1.0";',
		'\tПараметрыРегистрации.Информация = НСтр("ru = \'\'");',
		'',
		'\tКоманда = ПараметрыРегистрации.Команды.Добавить();',
		`\tКоманда.Представление = НСтр("ru = '${input.presentation}'");`,
		`\tКоманда.Идентификатор = "${input.commandId}";`,
		`\tКоманда.Использование = ${useCall};`,
		'\tКоманда.ПоказыватьОповещение = Ложь;',
		'',
		'\tВозврат ПараметрыРегистрации;',
		'КонецФункции',
		'',
		'#КонецОбласти',
	];

	if (!input.report) {
		lines.push(
			'',
			'#Область ОбработчикиСобытий',
			'',
			'// Выполняет команду обработки.',
			'//',
			'// Параметры:',
			'//   ИдентификаторКоманды - Строка - идентификатор из СведенияОВнешнейОбработке().',
			'//   ПараметрыВыполнения - Структура - контекст выполнения команды.',
			'//',
			'Процедура ВыполнитьКоманду(ИдентификаторКоманды, ПараметрыВыполнения) Экспорт',
			`\tЕсли ИдентификаторКоманды = "${input.commandId}" Тогда`,
			'\t\t// Код команды.',
			'\tКонецЕсли;',
			'КонецПроцедуры',
			'',
			'#КонецОбласти'
		);
	}

	lines.push('', '#КонецЕсли', '');
	return lines.join('\r\n');
}

/**
 * Гарантирует наличие `.bsl` файла модуля рядом с объектом; не перезаписывает `.bin` модули.
 */
export async function ensureBslModuleFile(modulePath: string): Promise<ModuleFileState> {
	try {
		await fs.access(modulePath);
		return 'exists';
	} catch {
		// файла нет — проверяем двоичный вариант
	}

	const binaryPath = path.join(path.dirname(modulePath), `${path.basename(modulePath, '.bsl')}.bin`);
	try {
		await fs.access(binaryPath);
		return 'binary';
	} catch {
		// двоичного файла нет — создаём пустой .bsl с UTF-8 BOM
	}

	await fs.mkdir(path.dirname(modulePath), { recursive: true });
	await fs.writeFile(modulePath, UTF8_BOM);
	return 'created';
}

/** Запрашивает тип макета из спецификации EDT (`TEMPLATE_TYPE_SPECS`). */
export async function pickTemplateTypeSpec(): Promise<TemplateTypeSpec | undefined> {
	const picked = await vscode.window.showQuickPick(
		TEMPLATE_TYPE_SPECS.map((spec) => ({
			label: spec.labelRu,
			description: spec.xmlValue,
			spec,
		})),
		{ title: 'Тип макета', placeHolder: 'Выберите тип макета' }
	);
	return picked?.spec;
}

/** Запрашивает источник содержимого (пустой или файл с диска) для поддерживаемых типов макетов. */
export async function pickTemplateSourceFile(
	spec: TemplateTypeSpec
): Promise<{ cancelled: boolean; sourceFilePath?: string }> {
	if (!spec.supportsSourceFile) {
		return { cancelled: false };
	}
	const choice = await vscode.window.showQuickPick(
		[
			{ label: 'Создать пустой макет', value: 'empty' as const },
			{ label: 'Выбрать файл с диска...', value: 'file' as const },
		],
		{ title: 'Источник содержимого макета', placeHolder: 'Выберите способ создания макета' }
	);
	if (!choice) {
		return { cancelled: true };
	}
	if (choice.value !== 'file') {
		return { cancelled: false };
	}
	const pickedFiles = await vscode.window.showOpenDialog({
		canSelectMany: false,
		openLabel: 'Выбрать файл макета',
	});
	return { cancelled: false, sourceFilePath: pickedFiles?.[0]?.fsPath };
}

/** Открывает созданный небинарный макет в редакторе СКД, табличного документа или текста. */
export async function openCreatedTemplateContent(params: {
	readonly context: vscode.ExtensionContext;
	readonly ownerMdoPath: string;
	readonly templateName?: string;
	readonly relTemplateDir?: string;
	readonly title: string;
	readonly cwd: string;
	readonly edtSrcRoot?: string;
}): Promise<void> {
	const contentPath = await findTemplateContent(
		params.ownerMdoPath,
		params.templateName,
		params.relTemplateDir
	);
	if (!contentPath) {
		return;
	}
	const contentKind = await classifyTemplateContent(contentPath);
	if (contentKind === 'dcs') {
		await openDcsEditorPanel(params.context, {
			templateXmlFsPath: contentPath,
			title: params.title,
			cwd: params.cwd,
			edtSrcRoot: params.edtSrcRoot,
		});
	} else if (contentKind === 'spreadsheet') {
		await openSpreadsheetPanel(params.context, {
			templateXmlFsPath: contentPath,
			title: params.title,
			cwd: params.cwd,
		});
	} else if (contentKind === 'text') {
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(contentPath));
		await vscode.window.showTextDocument(doc, { preview: false });
	}
}
