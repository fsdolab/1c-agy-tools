/**
 * Чистый Node-резолвер путей исходников объектов метаданных 1С для раскладок 1C:EDT и Конфигуратора
 * (0 импортов `vscode`, без обращений к файловой системе).
 *
 * @module workspace/metadataPaths
 */

import * as path from 'node:path';
import {
	EDT_EXTERNAL_DIRECTORIES,
	type ExternalKind,
	type SourceFormat,
	type SourceRoot,
} from './layoutScanner';

const METADATA_DIRECTORY_MAP: Readonly<Record<string, string>> = {
	ОбщийМодуль: 'CommonModules',
	HTTPСервис: 'HTTPServices',
	WebСервис: 'WebServices',
	ОбщаяФорма: 'CommonForms',
	ОбщаяКоманда: 'CommonCommands',
	Справочник: 'Catalogs',
	Документ: 'Documents',
	Обработка: 'DataProcessors',
	Отчет: 'Reports',
	РегистрСведений: 'InformationRegisters',
	РегистрНакопления: 'AccumulationRegisters',
	РегистрБухгалтерии: 'AccountingRegisters',
	РегистрРасчета: 'CalculationRegisters',
	ПланВидовХарактеристик: 'ChartsOfCharacteristicTypes',
	ПланСчетов: 'ChartsOfAccounts',
	ПланВидовРасчета: 'ChartsOfCalculationTypes',
	ПланОбмена: 'ExchangePlans',
	БизнесПроцесс: 'BusinessProcesses',
	Задача: 'Tasks',
	Перечисление: 'Enums',
	Константа: 'Constants',
	ЖурналДокументов: 'DocumentJournals',
	Подсистема: 'Subsystems',
	Роль: 'Roles',
	ОбщаяКартинка: 'CommonPictures',
	ОбщийМакет: 'CommonTemplates',
	ОпределяемыйТип: 'DefinedTypes',
	ЭлементСтиля: 'StyleItems',
	ХранилищеНастроек: 'SettingsStorages',
	WSСсылка: 'WSReferences',
	ПодпискаНаСобытие: 'EventSubscriptions',
	РегламентноеЗадание: 'ScheduledJobs',
	ОбщийРеквизит: 'CommonAttributes',
	ФункциональнаяОпция: 'FunctionalOptions',
	ПараметрФункциональнойОпции: 'FunctionalOptionsParameters',
	ПараметрСеанса: 'SessionParameters',
	КритерийОтбора: 'FilterCriteria',
	Последовательность: 'Sequences',
	Нумератор: 'DocumentNumerators',
	ПакетXDTO: 'XDTOPackages',
	Язык: 'Languages',
	Стиль: 'Styles',
	ГруппаКоманд: 'CommandGroups',
};

const MODULE_FILE_NAMES = {
	object: 'ObjectModule.bsl',
	manager: 'ManagerModule.bsl',
	recordSet: 'RecordSetModule.bsl',
	valueManager: 'ValueManagerModule.bsl',
	command: 'CommandModule.bsl',
	module: 'Module.bsl',
} as const;

/** Вид модуля объекта метаданных. */
export type ModuleKind = keyof typeof MODULE_FILE_NAMES;

/** Все известные русскоязычные имена типов метаданных. */
export const METADATA_TYPES: readonly string[] = Object.keys(METADATA_DIRECTORY_MAP);

/** Возвращает имя каталога типа метаданных (`Справочник` -> `Catalogs`). */
export function typeDirectory(type: string): string | undefined {
	return METADATA_DIRECTORY_MAP[type];
}

/** Возвращает каталог исходников корня (`<dir>/src` для EDT, `<dir>` для Конфигуратора). */
export function sourceDirectory(root: SourceRoot): string {
	return root.format === 'edt' ? path.join(root.dir, 'src') : root.dir;
}

/** Возвращает относительный каталог объекта (`Catalogs/Валюты`). */
export function objectDirectory(type: string, name: string): string | undefined {
	const dir = typeDirectory(type);
	return dir ? `${dir}/${name}` : undefined;
}

/** Возвращает относительный путь к файлу описания объекта (`.mdo` для EDT, `.xml` для Конфигуратора). */
export function objectFile(format: SourceFormat, type: string, name: string): string | undefined {
	const dir = typeDirectory(type);
	if (!dir) {
		return undefined;
	}
	return format === 'edt' ? `${dir}/${name}/${name}.mdo` : `${dir}/${name}.xml`;
}

/** Возвращает относительный путь к файлу модуля объекта. */
export function moduleFile(
	format: SourceFormat,
	type: string,
	name: string,
	kind: ModuleKind
): string | undefined {
	const objDir = objectDirectory(type, name);
	if (!objDir) {
		return undefined;
	}
	const fileName = MODULE_FILE_NAMES[kind];
	return format === 'edt' ? `${objDir}/${fileName}` : `${objDir}/Ext/${fileName}`;
}

/** Возвращает относительный каталог форм объекта. */
export function formsDirectory(type: string, name: string): string | undefined {
	const objDir = objectDirectory(type, name);
	return objDir ? `${objDir}/Forms` : undefined;
}

/** Возвращает относительный путь к модулю формы (подчинённой или общей при `formName === undefined`). */
export function formModuleFile(
	format: SourceFormat,
	type: string,
	name: string,
	formName?: string
): string | undefined {
	const objDir = objectDirectory(type, name);
	if (!objDir) {
		return undefined;
	}
	if (formName === undefined) {
		return format === 'edt' ? `${objDir}/Module.bsl` : `${objDir}/Ext/Form/Module.bsl`;
	}
	return format === 'edt'
		? `${objDir}/Forms/${formName}/Module.bsl`
		: `${objDir}/Forms/${formName}/Ext/Form/Module.bsl`;
}

/** Строит полный путь к файлу исходников внутри корня конфигурации или расширения. */
export function sourcePath(root: SourceRoot, relative: string): string {
	return path.join(sourceDirectory(root), ...relative.split('/'));
}

/** Определяет формат исходников по расширению файла (`.mdo`/`.form` -> `'edt'`, иначе `'designer'`). */
export function formatOfFile(file: string): SourceFormat {
	const ext = path.extname(file).toLowerCase();
	return ext === '.mdo' || ext === '.form' ? 'edt' : 'designer';
}

/** Возвращает каталог объекта по полному пути к файлу его описания. */
export function objectDirectoryOf(objectDescriptorFile: string): string {
	if (formatOfFile(objectDescriptorFile) === 'edt') {
		return path.dirname(objectDescriptorFile);
	}
	const ext = path.extname(objectDescriptorFile);
	return path.join(path.dirname(objectDescriptorFile), path.basename(objectDescriptorFile, ext));
}

/** Вычисляет путь к файлу описания объекта после переименования в `newName`. */
export function renamedObjectFileOf(objectDescriptorFile: string, newName: string): string {
	const ext = path.extname(objectDescriptorFile);
	if (formatOfFile(objectDescriptorFile) === 'edt') {
		const parentOfObjDir = path.dirname(path.dirname(objectDescriptorFile));
		return path.join(parentOfObjDir, newName, `${newName}${ext}`);
	}
	return path.join(path.dirname(objectDescriptorFile), `${newName}${ext}`);
}

/** Возвращает полный путь к модулю объекта по файлу его описания. */
export function moduleFileOf(objectDescriptorFile: string, kind: ModuleKind): string {
	const objDir = objectDirectoryOf(objectDescriptorFile);
	const fileName = MODULE_FILE_NAMES[kind];
	return formatOfFile(objectDescriptorFile) === 'edt'
		? path.join(objDir, fileName)
		: path.join(objDir, 'Ext', fileName);
}

/** Возвращает полный путь к описанию содержимого формы (`Form.form` или `Ext/Form.xml`). */
export function formContentFileOf(objectDescriptorFile: string, formName?: string): string {
	const baseDir = objectDirectoryOf(objectDescriptorFile);
	const formDir = formName === undefined ? baseDir : path.join(baseDir, 'Forms', formName);
	return formatOfFile(objectDescriptorFile) === 'edt'
		? path.join(formDir, 'Form.form')
		: path.join(formDir, 'Ext', 'Form.xml');
}

/** Возвращает путь к модулю формы рядом с её файлом содержимого. */
export function formModuleNextTo(formContentFile: string): string {
	const dir = path.dirname(formContentFile);
	return formatOfFile(formContentFile) === 'edt'
		? path.join(dir, 'Module.bsl')
		: path.join(dir, 'Form', 'Module.bsl');
}

/** Возвращает полный путь к модулю формы объекта (или общей формы при `formName === undefined`). */
export function formModuleFileOf(objectDescriptorFile: string, formName?: string): string {
	return formModuleNextTo(formContentFileOf(objectDescriptorFile, formName));
}

/** Возвращает полный путь к модулю команды объекта. */
export function commandModuleFileOf(objectDescriptorFile: string, commandName: string): string {
	const cmdDir = path.join(objectDirectoryOf(objectDescriptorFile), 'Commands', commandName);
	return formatOfFile(objectDescriptorFile) === 'edt'
		? path.join(cmdDir, MODULE_FILE_NAMES.command)
		: path.join(cmdDir, 'Ext', MODULE_FILE_NAMES.command);
}

/** Находит файл описания объекта-владельца по файлу содержимого подчинённой формы. */
export function formOwnerFileOf(formContentFile: string): string | undefined {
	const segments = formContentFile.split(/[\\/]/);
	const formsIdx = segments.lastIndexOf('Forms');
	if (formsIdx < 1) {
		return undefined;
	}
	const ownerDir = path.join(...segments.slice(0, formsIdx));
	return formatOfFile(formContentFile) === 'edt'
		? path.join(ownerDir, `${path.basename(ownerDir)}.mdo`)
		: `${ownerDir}.xml`;
}

/** Возвращает путь к XML-дескриптору формы для выгрузки Конфигуратора (`undefined` для EDT). */
export function formDescriptorFileOf(objectDescriptorFile: string, formName: string): string | undefined {
	if (formatOfFile(objectDescriptorFile) === 'edt') {
		return undefined;
	}
	return path.join(objectDirectoryOf(objectDescriptorFile), 'Forms', `${formName}.xml`);
}

/** Возвращает каталог справки объекта. */
export function helpDirectoryOf(objectDescriptorFile: string): string {
	const objDir = objectDirectoryOf(objectDescriptorFile);
	return formatOfFile(objectDescriptorFile) === 'edt'
		? path.join(objDir, 'Help')
		: path.join(objDir, 'Ext', 'Help');
}

/** Возвращает путь к модулю уровня конфигурации или расширения. */
export function configurationModuleFile(sourceDir: string, format: SourceFormat, fileName: string): string {
	return format === 'edt'
		? path.join(sourceDir, 'Configuration', fileName)
		: path.join(sourceDir, 'Ext', fileName);
}

/** Возвращает путь к содержимому макета объекта или общего макета. */
export function templateContentFileOf(
	objectDescriptorFile: string,
	templateName?: string,
	edtFileName = 'Template.dcs'
): string {
	const baseDir = objectDirectoryOf(objectDescriptorFile);
	let templateDir: string;
	if (templateName === undefined) {
		templateDir = baseDir;
	} else if (templateName.includes('/') || templateName.includes('\\')) {
		templateDir = path.join(baseDir, templateName);
	} else {
		templateDir = path.join(baseDir, 'Templates', templateName);
	}
	return formatOfFile(objectDescriptorFile) === 'edt'
		? path.join(templateDir, edtFileName)
		: path.join(templateDir, 'Ext', 'Template.xml');
}

/** Возвращает путь к XML-дескриптору макета для выгрузки Конфигуратора (`undefined` для EDT). */
export function templateDescriptorFileOf(objectDescriptorFile: string, templateName: string): string | undefined {
	if (formatOfFile(objectDescriptorFile) === 'edt') {
		return undefined;
	}
	return path.join(objectDirectoryOf(objectDescriptorFile), 'Templates', `${templateName}.xml`);
}

/** Возвращает каталог вложенных подсистем. */
export function nestedSubsystemsDirectoryOf(subsystemDescriptorFile: string): string {
	return path.join(objectDirectoryOf(subsystemDescriptorFile), 'Subsystems');
}

/** Возвращает путь к файлу описания вложенной подсистемы. */
export function nestedSubsystemFileOf(subsystemDescriptorFile: string, name: string): string {
	const dir = nestedSubsystemsDirectoryOf(subsystemDescriptorFile);
	return formatOfFile(subsystemDescriptorFile) === 'edt'
		? path.join(dir, name, `${name}.mdo`)
		: path.join(dir, `${name}.xml`);
}

/** Возвращает путь к файлу описания внешней обработки или отчёта. */
export function externalDescriptorFile(root: {
	dir: string;
	format: SourceFormat;
	kind: ExternalKind;
	file: string;
}): string {
	return root.format === 'edt'
		? path.join(root.dir, 'src', EDT_EXTERNAL_DIRECTORIES[root.kind], root.file, `${root.file}.mdo`)
		: path.join(root.dir, `${root.file}.xml`);
}

/** Возвращает путь к файлу описания конфигурации или расширения. */
export function configurationDescriptorFile(root: SourceRoot): string {
	return root.format === 'edt'
		? path.join(sourceDirectory(root), 'Configuration', 'Configuration.mdo')
		: path.join(sourceDirectory(root), 'Configuration.xml');
}
