/**
 * Навигатор схемы и состав стандартного интерфейса OData 1С:
 * - разбор `$metadata` (EDMX / фрагменты XML) через `fast-xml-parser` (`XMLParser`);
 * - сопоставление имён объектов метаданных (RU/EN, `Catalog_Имя` ↔ `Справочник.Имя`);
 * - генератор исходников служебной внешней обработки `ODataComposition`.
 *
 * Нулевая зависимость от `vscode`.
 *
 * @module odataSchemaNavigator
 */

import { createHash } from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import type { ProjectMetadataTreeDto } from '../metadata/metadataCatalogTree';

/** Вид объекта метаданных: имя в русском и английском вариантах встроенного языка. */
interface MetadataKind {
	readonly ru: string;
	readonly en: string;
}

/** Виды объектов, которые могут входить в стандартный интерфейс OData. */
const METADATA_KINDS: readonly MetadataKind[] = [
	{ ru: 'Константа', en: 'Constant' },
	{ ru: 'Справочник', en: 'Catalog' },
	{ ru: 'Документ', en: 'Document' },
	{ ru: 'ЖурналДокументов', en: 'DocumentJournal' },
	{ ru: 'Перечисление', en: 'Enum' },
	{ ru: 'ПланВидовХарактеристик', en: 'ChartOfCharacteristicTypes' },
	{ ru: 'ПланСчетов', en: 'ChartOfAccounts' },
	{ ru: 'ПланВидовРасчета', en: 'ChartOfCalculationTypes' },
	{ ru: 'РегистрСведений', en: 'InformationRegister' },
	{ ru: 'РегистрНакопления', en: 'AccumulationRegister' },
	{ ru: 'РегистрБухгалтерии', en: 'AccountingRegister' },
	{ ru: 'РегистрРасчета', en: 'CalculationRegister' },
	{ ru: 'БизнесПроцесс', en: 'BusinessProcess' },
	{ ru: 'Задача', en: 'Task' },
	{ ru: 'ПланОбмена', en: 'ExchangePlan' },
];

const fragmentXmlParser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	removeNSPrefix: true,
	trimValues: true,
	parseTagValue: false,
	parseAttributeValue: false,
});

function findKindByName(name: string): MetadataKind | undefined {
	const normalized = name.trim().toLowerCase();
	return METADATA_KINDS.find((kind) => kind.ru.toLowerCase() === normalized || kind.en.toLowerCase() === normalized);
}

/** Объект, который просят включить в состав OData или исключить из него. */
export interface CompositionTarget {
	/** Имя, как его передали в запросе: для сообщения «не найден». */
	name: string;
	/** Полные имена для `Метаданные.НайтиПоПолномуИмени`: первое найденное побеждает. */
	candidates: string[];
}

/**
 * Вычисляет кандидаты полного имени объекта метаданных по переданному имени.
 *
 * Принимаются полное имя (`Справочник.Номенклатура`, `Catalog.Номенклатура`) и
 * имя набора OData (`Catalog_Номенклатура`, `Catalog_Номенклатура_Товары`).
 */
export function compositionTarget(name: string): CompositionTarget {
	const trimmed = name.trim();
	const dotIdx = trimmed.indexOf('.');
	if (dotIdx > 0) {
		const kind = findKindByName(trimmed.slice(0, dotIdx));
		const objectName = trimmed.slice(dotIdx + 1).split('.')[0];
		if (kind && objectName) {
			return { name: trimmed, candidates: [`${kind.ru}.${objectName}`, `${kind.en}.${objectName}`] };
		}
		return { name: trimmed, candidates: [trimmed] };
	}

	const underscoreIdx = trimmed.indexOf('_');
	if (underscoreIdx > 0) {
		const kind = findKindByName(trimmed.slice(0, underscoreIdx));
		const tail = trimmed.slice(underscoreIdx + 1);
		if (kind && tail) {
			const segments = tail.split('_');
			const candidates: string[] = [];
			for (let len = segments.length; len > 0; len--) {
				const objectName = segments.slice(0, len).join('_');
				if (objectName !== '') {
					candidates.push(`${kind.ru}.${objectName}`, `${kind.en}.${objectName}`);
				}
			}
			return { name: trimmed, candidates };
		}
	}

	return { name: trimmed, candidates: [trimmed] };
}

/**
 * Возвращает имя набора OData для полного имени объекта (`Справочник.Номенклатура` → `Catalog_Номенклатура`).
 */
export function entitySetName(fullName: string): string | undefined {
	const dotIdx = fullName.indexOf('.');
	if (dotIdx <= 0) {
		return undefined;
	}
	const kind = findKindByName(fullName.slice(0, dotIdx));
	return kind ? `${kind.en}_${fullName.slice(dotIdx + 1)}` : undefined;
}

/** Запрос к служебной обработке изменения состава OData. */
export interface CompositionRequest {
	/** Объекты для включения в состав. */
	include: CompositionTarget[];
	/** Объекты для исключения из состава. */
	exclude: CompositionTarget[];
}

/**
 * Собирает запрос к служебной обработке из списков имён.
 */
export function buildCompositionRequest(include: readonly string[], exclude: readonly string[]): CompositionRequest {
	const toTargets = (names: readonly string[]): CompositionTarget[] =>
		names
			.map((name) => name.trim())
			.filter((name) => name !== '')
			.map(compositionTarget);
	return {
		include: toTargets(include),
		exclude: toTargets(exclude),
	};
}

/** Объект проекта, доступный для включения в состав стандартного интерфейса OData. */
export interface CompositionObject {
	/** Полное имя, например `Справочник.Номенклатура`. */
	name: string;
	/** Имя набора OData, например `Catalog_Номенклатура`. */
	entitySet: string;
}

/**
 * Извлекает перечень объектов основной конфигурации и собственных объектов расширений,
 * которые могут входить в стандартный интерфейс OData.
 */
export function compositionObjects(tree: ProjectMetadataTreeDto): CompositionObject[] {
	const unique = new Map<string, CompositionObject>();
	for (const source of tree.sources ?? []) {
		if (source.kind !== 'main' && source.kind !== 'extension') {
			continue;
		}
		const items = (source.groups ?? []).flatMap((group) => [
			...(group.items ?? []),
			...(group.subgroups ?? []).flatMap((subgroup) => subgroup.items ?? []),
		]);
		for (const item of items) {
			const kind = findKindByName(item.objectType);
			if (!kind || item.objectBelonging === 'Adopted') {
				continue;
			}
			const fullName = `${kind.ru}.${item.name}`;
			if (!unique.has(fullName)) {
				unique.set(fullName, { name: fullName, entitySet: `${kind.en}_${item.name}` });
			}
		}
	}
	return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

/**
 * Сопоставляет переданные имена с объектами проекта (полное имя RU/EN или имя набора OData).
 */
export function resolveTargets(
	names: readonly string[],
	objects: readonly CompositionObject[]
): { found: Map<string, CompositionObject>; notFound: string[] } {
	const lookup = new Map<string, CompositionObject>();
	for (const obj of objects) {
		lookup.set(obj.name, obj);
		const underscoreIdx = obj.entitySet.indexOf('_');
		if (underscoreIdx > 0) {
			const enFullName = `${obj.entitySet.slice(0, underscoreIdx)}.${obj.entitySet.slice(underscoreIdx + 1)}`;
			lookup.set(enFullName, obj);
		}
	}

	const found = new Map<string, CompositionObject>();
	const notFound: string[] = [];
	for (const rawName of names) {
		const matched = compositionTarget(rawName)
			.candidates
			.map((candidate) => lookup.get(candidate))
			.find((item): item is CompositionObject => item !== undefined);
		if (matched) {
			found.set(rawName, matched);
		} else {
			notFound.push(rawName);
		}
	}
	return { found, notFound };
}

/** Предел размера ответа о составе, символов. */
export const COMPOSITION_DATA_LIMIT = 80_000;

/** Данные ответа о составе и пояснения к ним. */
export interface CompositionData {
	data: { composition: string[]; available?: string[] };
	notes: string[];
}

/**
 * Формирует компактное представление состава и доступных объектов в пределах заданного лимита символов.
 */
export function compositionData(
	composition: readonly string[],
	objects: readonly CompositionObject[] | undefined,
	limit: number = COMPOSITION_DATA_LIMIT
): CompositionData {
	const notes: string[] = [];
	const fitWithin = (names: readonly string[], budget: number): string[] => {
		const kept: string[] = [];
		let used = 2;
		for (const name of names) {
			used += JSON.stringify(name).length + 1;
			if (used > budget) {
				break;
			}
			kept.push(name);
		}
		return kept;
	};

	const sorted = [...composition].sort((a, b) => a.localeCompare(b, 'ru'));
	const shownComposition = fitWithin(sorted, limit);
	if (shownComposition.length < sorted.length) {
		notes.push(`Состав показан не целиком: ${shownComposition.length} из ${sorted.length} наборов.`);
	}
	const data: CompositionData['data'] = { composition: shownComposition };

	if (objects) {
		const included = new Set(composition);
		const available = objects.map((obj) => obj.entitySet).filter((setName) => !included.has(setName));
		const budget = limit - JSON.stringify({ ...data, available: [] }).length + 2;
		const shownAvailable = fitWithin(available, budget);
		data.available = shownAvailable;
		notes.push(
			shownAvailable.length < available.length
				? `Объекты вне состава показаны не целиком: ${shownAvailable.length} из ${available.length}. Имя для include можно задать и без списка: Справочник.Имя или Catalog_Имя.`
				: `Объектов вне состава: ${available.length}.`
		);
	}
	return { data, notes };
}

function extractEdmxNamedElements(metadataXml: string): { entitySets: Set<string>; enumTypes: Set<string> } {
	const entitySets = new Set<string>();
	const enumTypes = new Set<string>();
	const clean = metadataXml.replace(/^\uFEFF/, '').trim();
	if (!clean) {
		return { entitySets, enumTypes };
	}

	let parsed: unknown;
	try {
		parsed = fragmentXmlParser.parse(`<_root>${clean}</_root>`);
	} catch {
		return { entitySets, enumTypes };
	}

	const stack: unknown[] = [parsed];
	while (stack.length > 0) {
		const current = stack.pop();
		if (Array.isArray(current)) {
			for (let i = current.length - 1; i >= 0; i--) {
				stack.push(current[i]);
			}
			continue;
		}
		if (!current || typeof current !== 'object') {
			continue;
		}

		const record = current as Record<string, unknown>;
		const entries = Object.entries(record);
		for (const [key, value] of entries) {
			if (key === 'EntitySet' || key === 'EnumType') {
				const nodes = Array.isArray(value) ? value : [value];
				const targetSet = key === 'EntitySet' ? entitySets : enumTypes;
				for (const node of nodes) {
					if (node && typeof node === 'object' && !Array.isArray(node)) {
						const nameAttr = (node as Record<string, unknown>)['@_Name'];
						if (typeof nameAttr === 'string' && nameAttr.trim() !== '') {
							targetSet.add(nameAttr.trim());
						}
					}
				}
			}
		}
		for (let i = entries.length - 1; i >= 0; i--) {
			const child = entries[i][1];
			if (child && typeof child === 'object') {
				stack.push(child);
			}
		}
	}

	return { entitySets, enumTypes };
}

/**
 * Извлекает имена наборов сущностей (`EntitySet/@Name`) из схемы `$metadata` или XML-фрагмента.
 */
export function metadataEntitySets(metadataXml: string): Set<string> {
	return extractEdmxNamedElements(metadataXml).entitySets;
}

/**
 * Извлекает полный состав интерфейса из `$metadata`: наборы сущностей и перечисления (`Enum_*`).
 */
export function metadataComposition(metadataXml: string): Set<string> {
	const { entitySets, enumTypes } = extractEdmxNamedElements(metadataXml);
	const names = new Set<string>(entitySets);
	for (const enumName of enumTypes) {
		names.add(`Enum_${enumName}`);
	}
	return names;
}

/** Ответ служебной обработки `ODataComposition`. */
export interface CompositionResponse {
	success: boolean;
	error?: string;
	composition: string[];
	added: string[];
	removed: string[];
	notFound: string[];
}

/**
 * Разбирает содержимое `response.json` служебной обработки (с учётом BOM).
 */
export function parseCompositionResponse(text: string): CompositionResponse {
	const json = JSON.parse(text.replace(/^\uFEFF/, '')) as Record<string, unknown>;
	const toStrings = (value: unknown): string[] =>
		Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
	return {
		success: json.success === true,
		error: typeof json.error === 'string' && json.error !== '' ? json.error : undefined,
		composition: toStrings(json.composition),
		added: toStrings(json.added),
		removed: toStrings(json.removed),
		notFound: toStrings(json.notFound),
	};
}

/** Имя служебной внешней обработки: каталог исходников и собранный `.epf`. */
export const PROCESSOR_NAME = 'ODataComposition';

/** Имя файла запроса в рабочем каталоге обработки. */
export const REQUEST_FILE = 'request.json';

/** Имя файла ответа в рабочем каталоге обработки. */
export const RESPONSE_FILE = 'response.json';

const XML_NAMESPACES =
	'xmlns="http://v8.1c.ru/8.3/MDClasses" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" ' +
	'xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:cmi="http://v8.1c.ru/8.2/managed-application/cmi" ' +
	'xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" ' +
	'xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" ' +
	'xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" ' +
	'xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" ' +
	'xmlns:xen="http://v8.1c.ru/8.3/xcf/enums" xmlns:xpr="http://v8.1c.ru/8.3/xcf/predef" ' +
	'xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" ' +
	'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

const FORM_NAMESPACES =
	'xmlns="http://v8.1c.ru/8.3/xcf/logform" xmlns:app="http://v8.1c.ru/8.2/managed-application/core" ' +
	'xmlns:cfg="http://v8.1c.ru/8.1/data/enterprise/current-config" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" ' +
	'xmlns:dcssch="http://v8.1c.ru/8.1/data-composition-system/schema" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings" ' +
	'xmlns:ent="http://v8.1c.ru/8.1/data/enterprise" xmlns:lf="http://v8.1c.ru/8.2/managed-application/logform" ' +
	'xmlns:style="http://v8.1c.ru/8.1/data/ui/style" xmlns:sys="http://v8.1c.ru/8.1/data/ui/fonts/system" ' +
	'xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" ' +
	'xmlns:web="http://v8.1c.ru/8.1/data/ui/colors/web" xmlns:win="http://v8.1c.ru/8.1/data/ui/colors/windows" ' +
	'xmlns:xr="http://v8.1c.ru/8.3/xcf/readable" xmlns:xs="http://www.w3.org/2001/XMLSchema" ' +
	'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"';

const FORMAT_VERSION = '2.10';

const PROCESSOR_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject ${XML_NAMESPACES} version="${FORMAT_VERSION}">
	<ExternalDataProcessor uuid="cf585cfa-e5dc-4fcb-a897-0de020330d61">
		<InternalInfo>
			<xr:ContainedObject>
				<xr:ClassId>c3831ec8-d8d5-4f93-8a22-f9bfae07327f</xr:ClassId>
				<xr:ObjectId>34f51292-2d46-4756-914f-475b034bcd5b</xr:ObjectId>
			</xr:ContainedObject>
			<xr:GeneratedType name="ExternalDataProcessorObject.${PROCESSOR_NAME}" category="Object">
				<xr:TypeId>a8da0842-090c-4a15-9048-bdb2493d1ca9</xr:TypeId>
				<xr:ValueId>146bed0a-9de3-46e7-9382-5ebdbadc0b5f</xr:ValueId>
			</xr:GeneratedType>
		</InternalInfo>
		<Properties>
			<Name>${PROCESSOR_NAME}</Name>
			<Synonym>
				<v8:item>
					<v8:lang>ru</v8:lang>
					<v8:content>Состав стандартного интерфейса OData (1C-AGY Tools)</v8:content>
				</v8:item>
			</Synonym>
			<Comment/>
			<DefaultForm>ExternalDataProcessor.${PROCESSOR_NAME}.Form.Форма</DefaultForm>
			<AuxiliaryForm/>
		</Properties>
		<ChildObjects>
			<Form>Форма</Form>
		</ChildObjects>
	</ExternalDataProcessor>
</MetaDataObject>
`;

const FORM_METADATA_XML = `<?xml version="1.0" encoding="UTF-8"?>
<MetaDataObject ${XML_NAMESPACES} version="${FORMAT_VERSION}">
	<Form uuid="9f2dac1c-02a0-4915-8d48-952ddf712229">
		<Properties>
			<Name>Форма</Name>
			<Synonym/>
			<Comment/>
			<FormType>Managed</FormType>
			<IncludeHelpInContents>false</IncludeHelpInContents>
			<UsePurposes>
				<v8:Value xsi:type="app:ApplicationUsePurpose">PlatformApplication</v8:Value>
			</UsePurposes>
		</Properties>
	</Form>
</MetaDataObject>
`;

const FORM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Form ${FORM_NAMESPACES} version="${FORMAT_VERSION}">
	<AutoCommandBar name="ФормаКоманднаяПанель" id="-1"/>
	<Events>
		<Event name="OnOpen">ПриОткрытии</Event>
	</Events>
	<Attributes>
		<Attribute name="Объект" id="1">
			<Type>
				<v8:Type>cfg:ExternalDataProcessorObject.${PROCESSOR_NAME}</v8:Type>
			</Type>
			<MainAttribute>true</MainAttribute>
		</Attribute>
	</Attributes>
</Form>
`;

const FORM_MODULE = `// Служебная обработка 1C-AGY Tools: читает и меняет состав стандартного
// интерфейса OData. Параметр запуска /C - каталог с файлом ${REQUEST_FILE},
// ответ пишется в ${RESPONSE_FILE} того же каталога, после чего сеанс завершается.
// Файлы читаются на клиенте: у серверной базы сервер 1С их не увидит.

&НаКлиенте
Процедура ПриОткрытии(Отказ)

	Каталог = СокрЛП(СтрЗаменить(ПараметрЗапуска, """", ""));
	Если ПустаяСтрока(Каталог) Тогда
		Возврат;
	КонецЕсли;
	Если Прав(Каталог, 1) <> "/" И Прав(Каталог, 1) <> "\\" Тогда
		Каталог = Каталог + ПолучитьРазделительПути();
	КонецЕсли;

	Попытка
		Чтение = Новый ЧтениеТекста(Каталог + "${REQUEST_FILE}", КодировкаТекста.UTF8);
		ТекстЗапроса = Чтение.Прочитать();
		Чтение.Закрыть();
		ТекстОтвета = ВыполнитьЗапрос(ТекстЗапроса);
	Исключение
		ТекстОтвета = ОтветСОшибкой(ПодробноеПредставлениеОшибки(ИнформацияОбОшибке()));
	КонецПопытки;

	Попытка
		Запись = Новый ЗаписьТекста(Каталог + "${RESPONSE_FILE}", КодировкаТекста.UTF8);
		Запись.Записать(ТекстОтвета);
		Запись.Закрыть();
	Исключение
		// Без файла ответа расширение сообщит, что обработка результата не вернула
	КонецПопытки;

	ПодключитьОбработчикОжидания("ЗавершитьСеанс", 0.1, Истина);

КонецПроцедуры

&НаКлиенте
Процедура ЗавершитьСеанс()

	ЗавершитьРаботуСистемы(Ложь);

КонецПроцедуры

&НаКлиенте
Функция ОтветСОшибкой(ТекстОшибки)

	Ответ = Новый Структура("success,error", Ложь, ТекстОшибки);
	Запись = Новый ЗаписьJSON;
	Запись.УстановитьСтроку();
	ЗаписатьJSON(Запись, Ответ);
	Возврат Запись.Закрыть();

КонецФункции

&НаСервереБезКонтекста
Функция ВыполнитьЗапрос(ТекстЗапроса)

	Чтение = Новый ЧтениеJSON;
	Чтение.УстановитьСтроку(ТекстЗапроса);
	Запрос = ПрочитатьJSON(Чтение);
	Чтение.Закрыть();

	НеНайдены = Новый Массив;
	Включить = НайтиОбъекты(ЗначениеСвойства(Запрос, "include"), НеНайдены);
	Исключить = НайтиОбъекты(ЗначениеСвойства(Запрос, "exclude"), НеНайдены);

	Добавлены = Новый Массив;
	Удалены = Новый Массив;

	Если НеНайдены.Количество() = 0 И (Включить.Количество() > 0 Или Исключить.Количество() > 0) Тогда

		Состав = Новый Соответствие;
		Для Каждого Объект Из ПолучитьСоставСтандартногоИнтерфейсаOData() Цикл
			Состав.Вставить(Объект.ПолноеИмя(), Объект);
		КонецЦикла;

		Для Каждого Объект Из Включить Цикл
			Имя = Объект.ПолноеИмя();
			Если Состав.Получить(Имя) = Неопределено Тогда
				Состав.Вставить(Имя, Объект);
				Добавлены.Добавить(Имя);
			КонецЕсли;
		КонецЦикла;

		Для Каждого Объект Из Исключить Цикл
			Имя = Объект.ПолноеИмя();
			Если Состав.Получить(Имя) <> Неопределено Тогда
				Состав.Удалить(Имя);
				Удалены.Добавить(Имя);
			КонецЕсли;
		КонецЦикла;

		Если Добавлены.Количество() > 0 Или Удалены.Количество() > 0 Тогда
			Объекты = Новый Массив;
			Для Каждого Элемент Из Состав Цикл
				Объекты.Добавить(Элемент.Значение);
			КонецЦикла;
			УстановитьСоставСтандартногоИнтерфейсаOData(Объекты);
		КонецЕсли;

	КонецЕсли;

	Ответ = Новый Структура;
	Ответ.Вставить("success", НеНайдены.Количество() = 0);
	Ответ.Вставить("notFound", НеНайдены);
	Ответ.Вставить("added", Добавлены);
	Ответ.Вставить("removed", Удалены);
	Ответ.Вставить("composition", ПолныеИмена(ПолучитьСоставСтандартногоИнтерфейсаOData()));

	Запись = Новый ЗаписьJSON;
	Запись.УстановитьСтроку();
	ЗаписатьJSON(Запись, Ответ);
	Возврат Запись.Закрыть();

КонецФункции

&НаСервереБезКонтекста
Функция НайтиОбъекты(Элементы, НеНайдены)

	Объекты = Новый Массив;
	Если ТипЗнч(Элементы) <> Тип("Массив") Тогда
		Возврат Объекты;
	КонецЕсли;

	Для Каждого Элемент Из Элементы Цикл
		Объект = Неопределено;
		Кандидаты = ЗначениеСвойства(Элемент, "candidates");
		Если ТипЗнч(Кандидаты) = Тип("Массив") Тогда
			Для Каждого Кандидат Из Кандидаты Цикл
				Попытка
					Объект = Метаданные.НайтиПоПолномуИмени(Кандидат);
				Исключение
					Объект = Неопределено;
				КонецПопытки;
				Если Объект <> Неопределено Тогда
					Прервать;
				КонецЕсли;
			КонецЦикла;
		КонецЕсли;
		Если Объект = Неопределено Тогда
			НеНайдены.Добавить(Строка(ЗначениеСвойства(Элемент, "name")));
		Иначе
			Объекты.Добавить(Объект);
		КонецЕсли;
	КонецЦикла;

	Возврат Объекты;

КонецФункции

&НаСервереБезКонтекста
Функция ЗначениеСвойства(Значение, Ключ)

	Результат = Неопределено;
	Если ТипЗнч(Значение) = Тип("Структура") Тогда
		Значение.Свойство(Ключ, Результат);
	КонецЕсли;
	Возврат Результат;

КонецФункции

&НаСервереБезКонтекста
Функция ПолныеИмена(Объекты)

	Имена = Новый Массив;
	Для Каждого Объект Из Объекты Цикл
		Имена.Добавить(Объект.ПолноеИмя());
	КонецЦикла;
	Возврат Имена;

КонецФункции
`;

/**
 * Возвращает исходники служебной внешней обработки в формате выгрузки конфигуратора.
 */
export function processorSourceFiles(): Record<string, string> {
	return {
		[`${PROCESSOR_NAME}.xml`]: PROCESSOR_XML,
		[`${PROCESSOR_NAME}/Forms/Форма.xml`]: FORM_METADATA_XML,
		[`${PROCESSOR_NAME}/Forms/Форма/Ext/Form.xml`]: FORM_XML,
		[`${PROCESSOR_NAME}/Forms/Форма/Ext/Form/Module.bsl`]: FORM_MODULE,
	};
}

/**
 * Возвращает SHA-256 отпечаток исходников служебной обработки.
 */
export function processorSourceHash(): string {
	const hash = createHash('sha256');
	for (const [file, content] of Object.entries(processorSourceFiles())) {
		hash.update(file).update('\0').update(content).update('\0');
	}
	return hash.digest('hex');
}
