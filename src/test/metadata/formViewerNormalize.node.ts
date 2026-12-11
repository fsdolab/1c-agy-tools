/**
 * Node-тесты нормализации EDT-форм (`normalizeFormContent`) и статических инвариантов превью формы.
 * Запуск: npm run compile && node --test out/test/metadata/formViewerNormalize.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { test } from 'node:test';
import type { FormContentDto } from '../../features/metadata/formViewerPanel';

const nodeRequire = createRequire(__filename);
const NodeModule = nodeRequire('node:module') as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = NodeModule._load;
NodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
	if (request === 'vscode') {
		class EventEmitter {
			event = () => ({ dispose: () => undefined });
			fire() {}
			dispose() {}
		}
		return {
			EventEmitter,
			Disposable: { from: () => ({ dispose: () => undefined }) },
			Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }) },
			window: {
				createOutputChannel: () => ({
					appendLine: () => undefined,
					show: () => undefined,
					dispose: () => undefined,
				}),
			},
			workspace: {
				workspaceFolders: [],
				onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
				onDidChangeConfiguration: () => ({ dispose: () => undefined }),
				getConfiguration: () => ({ get: () => undefined }),
			},
			commands: {},
			env: {},
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const { normalizeFormContent, layoutDefaults, formItemProperties, buildOwnerAttributeTree, mainAttributeKind } = require('../../features/metadata/formViewerPanel') as typeof import('../../features/metadata/formViewerPanel');
const { propertyLabel, propertyGroupName, enumValueLabel } = require('../../features/metadata/formItemPropertySpec') as typeof import('../../features/metadata/formItemPropertySpec');
const { updateEdtFormItemProperties, readEdtFormItemOwnProperties } = require('../../features/metadata/edtFormPropertyMutator') as typeof import('../../features/metadata/edtFormPropertyMutator');
const { getEdtFormItemPropertyDict } = require('../../features/metadata/edtFormPropertyDict') as typeof import('../../features/metadata/edtFormPropertyDict');
const { DATA_COMPOSITION_COMPARISON_TYPES } = require('../../features/metadata/edtConditionalAppearance') as typeof import('../../features/metadata/edtConditionalAppearance');

const ROOT = fs.existsSync(path.resolve(__dirname, '../../..', 'resources', 'webview'))
	? path.resolve(__dirname, '../../..')
	: process.cwd();
const WEBVIEW_ROOT = path.join(ROOT, 'resources', 'webview');

function readWebview(name: string): string {
	return fs.readFileSync(path.join(WEBVIEW_ROOT, name), 'utf8');
}

function listBetween(script: string, start: string, end: string, pattern: RegExp): string[] {
	const from = script.indexOf(start);
	assert.ok(from >= 0, `не найден фрагмент: ${start}`);
	const tail = script.slice(from + start.length);
	const to = tail.indexOf(end);
	assert.ok(to >= 0, `не найден конец фрагмента после ${start}: ${end}`);
	return [...tail.slice(0, to).matchAll(pattern)].map((match) => match[1]);
}

test('normalizeFormContent: переносит свойства раскладки EDT из properties (кейс Заказ.ФормаДокумента)', () => {
	const raw: FormContentDto = {
		title: 'Заказ (Документ)',
		items: [
			{
				type: 'UsualGroup',
				name: 'Шапка',
				properties: {
					Group: 'AlwaysHorizontal',
					Representation: 'None',
					ShowTitle: 'false',
				},
				items: [
					{
						type: 'UsualGroup',
						name: 'ЛеваяКолонка',
						properties: {
							Group: 'Vertical',
							Representation: 'WeakSeparation',
							ShowTitle: 'true',
							TitleLocation: 'Top',
							Width: '0',
						},
						items: [
							{
								type: 'InputField',
								name: 'Номер',
								properties: {
									Width: '12',
									HorizontalStretch: 'false',
									Visible: 'true',
									Enabled: 'false',
									ReadOnly: 'true',
								},
							},
						],
					},
					{
						type: 'UsualGroup',
						name: 'ПраваяКолонка',
						properties: {
							Group: 'Vertical',
							Visible: 'false',
						},
					},
				],
			},
			{
				type: 'Table',
				name: 'Товары',
				properties: {
					Width: '40',
					Height: '10',
					HorizontalStretch: 'true',
					VerticalStretch: 'true',
				},
			},
		],
	};

	const normalized = normalizeFormContent(raw);
	const header = normalized.items?.[0];
	assert.ok(header);
	assert.equal(header.group, 'AlwaysHorizontal');
	assert.equal(header.representation, 'None');
	assert.equal(header.showTitle, 'false');

	const leftCol = header.items?.[0];
	assert.ok(leftCol);
	assert.equal(leftCol.group, 'Vertical');
	assert.equal(leftCol.representation, 'WeakSeparation');
	assert.equal(leftCol.showTitle, 'true');
	assert.equal(leftCol.titleLocation, 'Top');
	assert.equal(leftCol.width, undefined, 'Width=0 не должен задавать фиксированную ширину');

	const numField = leftCol.items?.[0];
	assert.ok(numField);
	assert.equal(numField.width, '12');
	assert.equal(numField.horizontalStretch, 'false');
	assert.equal(numField.visible, true);
	assert.equal(numField.enabled, false);
	assert.equal(numField.readOnly, true);

	const rightCol = header.items?.[1];
	assert.ok(rightCol);
	assert.equal(rightCol.group, 'Vertical');
	assert.equal(rightCol.visible, false);

	const table = normalized.items?.[1];
	assert.ok(table);
	assert.equal(table.width, '40');
	assert.equal(table.height, '10');
	assert.equal(table.horizontalStretch, 'true');
	assert.equal(table.verticalStretch, 'true');
});

test('normalizeFormContent: не затирает уже заполненные верхнеуровневые поля', () => {
	const normalized = normalizeFormContent({
		items: [
			{
				type: 'UsualGroup',
				name: 'Группа',
				group: 'Horizontal',
				visible: false,
				properties: { Group: 'Vertical', Visible: 'true' },
			},
		],
	});

	const group = normalized.items?.[0];
	assert.equal(group?.group, 'Horizontal');
	assert.equal(group?.visible, false);
});

test('статические инварианты превью формы (HTML / JS / CSS / LAYOUT_PROPERTIES)', () => {
	const html = readWebview('form-viewer.html');
	const script = readWebview('form-viewer.js');
	const css = readWebview('form-viewer.css');

	// 1. Все getElementById есть в form-viewer.html
	const declaredIds = new Set([...html.matchAll(/id="([\w-]+)"/g)].map((m) => m[1]));
	const usedIds = [...script.matchAll(/getElementById\('([\w-]+)'\)/g)].map((m) => m[1]);
	assert.deepEqual(
		usedIds.filter((id) => !declaredIds.has(id)),
		[]
	);

	// 2. Все pv-* классы из form-viewer.js описаны в form-viewer.css
	const classes = new Set([
		...[...script.matchAll(/element\('\w+', '([\w -]+)'/g)].flatMap((m) => m[1].trim().split(' ')),
		...[...script.matchAll(/classList\.add\('([\w-]+)'\)/g)].map((m) => m[1]),
	]);
	assert.deepEqual(
		[...classes].filter((name) => name.startsWith('pv-') && !css.includes(`.${name}`)),
		[]
	);

	// 3. .pv-group.is-framed без border:, только border-left:
	const framed = /\.pv-group\.is-framed[^{]*\{([^}]*)\}/.exec(css);
	assert.ok(framed);
	assert.ok(!/(?:^|;)\s*border\s*:/.test(framed[1]));
	assert.ok(framed[1].includes('border-left'));

	// 4. .pv-label без width: / min-width:
	const labelRules = [...css.matchAll(/\.pv-label(?![\w-])[^{]*\{([^}]*)\}/g)].map((m) => m[1]);
	assert.ok(labelRules.length > 0);
	assert.deepEqual(
		labelRules.filter((rule) => /(?:min-)?width\s*:/.test(rule)),
		[]
	);

	// 5. Все written/effective/FIELD_BUTTONS/ADDITION_LOCATIONS/formProperty свойства есть в LAYOUT_PROPERTIES
	const usedProps = [
		...new Set([
			...[...script.matchAll(/(?:written|effective)\(\w+(?:\.\w+)*, '(\w+)'/g)].map((m) => m[1]),
			...[...script.matchAll(/formProperty\('(\w+)'/g)].map((m) => m[1]),
			...listBetween(script, 'const FIELD_BUTTONS', '];', /\['(\w+)'/g),
			...listBetween(script, 'const ADDITION_LOCATIONS', '\n\t};', /: '(\w+)'/g),
		]),
	];
	const defaults =
		layoutDefaults({ InputField: usedProps.map((name) => ({ name, kind: 'enum', defaultValue: 'auto' })) })
			.InputField ?? {};
	assert.deepEqual(
		usedProps.filter((name) => defaults[name] === undefined),
		[]
	);
});

test('formItemPropertySpec: переводит свойства и значения ExtInfo из модели EDT', () => {
	assert.equal(propertyLabel('ShowPercent'), 'Отображать проценты');
	assert.equal(propertyGroupName('ShowPercent'), 'Оформление');
	assert.equal(propertyLabel('TimeChoiceMode'), 'Режим выбора времени');
	assert.equal(propertyGroupName('TimeChoiceMode'), 'Использование');
	assert.equal(propertyLabel('AutoWidth'), 'Автоширина');
	assert.equal(propertyGroupName('AutoWidth'), 'Расположение');

	assert.equal(enumValueLabel('Importance', 'Main'), 'Основная');
	assert.equal(enumValueLabel('AppearanceMode', 'CommandBar'), 'Командная панель');
	assert.equal(enumValueLabel('TimeChoiceMode', 'Interval15Minutes'), '15 минут');
	assert.equal(enumValueLabel('WindowOpeningMode', 'LockOwnerWindow'), 'Блокировать окно владельца');
	assert.equal(enumValueLabel('AutoWidth', 'ByDataAndTitle'), 'По данным и заголовку');
});

test('formItemProperties: блокирует имя заимствованного элемента CFE и помечает заголовок', () => {
	const normalized = normalizeFormContent({
		items: [
			{
				type: 'InputField',
				name: 'Контрагент',
				properties: { objectBelonging: 'Adopted', Title: 'Контрагент' },
			},
		],
	});
	const item = normalized.items?.[0];
	assert.ok(item);
	assert.equal(item.objectBelonging, 'Adopted');

	const palette = formItemProperties(item, {
		InputField: [
			{ name: 'name', kind: 'string' },
			{ name: 'Title', kind: 'string' },
			{ name: 'DataPath', kind: 'string' },
		],
	});
	assert.equal(palette.subtitle, 'Поле ввода · Заимствован');
	const mainGroup = palette.groups.find((g) => g.title === 'Основные');
	assert.ok(mainGroup);
	const nameRow = mainGroup.rows.find((r) => r.key === 'name');
	const titleRow = mainGroup.rows.find((r) => r.key === 'Title');
	assert.equal(nameRow?.readonly, true);
	assert.equal(titleRow?.readonly, false);

	const dataGroup = palette.groups.find((g) => g.title === 'Данные');
	const dpRow = dataGroup?.rows.find((r) => r.key === 'DataPath');
	assert.equal(dpRow?.kind, 'dataPath');

	const editablePalette = formItemProperties(
		{ type: 'InputField', name: 'Поле2', properties: { name: 'Поле2', id: '129' } },
		{
			InputField: [
				{ name: 'name', kind: 'string', attribute: true },
				{ name: 'id', kind: 'number', attribute: true },
				{ name: 'DataPath', kind: 'string' },
			],
		},
		{ isEdtForm: true }
	);
	const edtMain = editablePalette.groups.find((g) => g.title === 'Основные');
	assert.equal(edtMain?.rows.find((r) => r.key === 'name')?.readonly, false);
	assert.equal(edtMain?.rows.find((r) => r.key === 'id')?.readonly, true);
});

test('formItemPropertySpec & formItemProperties: переводит свойства поля ввода со Скрина 2 и показывает все события в showAllEvents', () => {
	assert.equal(propertyLabel('MarkRequiredComplete'), 'Отметка обязательного заполнения');
	assert.equal(propertyLabel('AutoWidthInTable'), 'Авто ширина в таблице');
	assert.equal(propertyLabel('TypeDomainEnabled'), 'Разрешить составной тип');
	assert.equal(propertyLabel('TextSize'), 'Размер текста');
	assert.equal(enumValueLabel('TextSize', 'Enlarged'), 'Увеличенный');

	const state = formItemProperties(
		{
			type: 'InputField',
			name: 'Организация',
			events: [{ name: 'OnChange', handler: 'ОрганизацияПриИзменении' }],
		},
		undefined,
		{ showAllEvents: true, moduleHandlers: ['ОрганизацияПриИзменении', 'ПокупательПриИзменении'] }
	);
	const eventsGroup = state.groups.find((g) => g.title === 'События');
	assert.ok(eventsGroup);
	assert.equal(eventsGroup.rows.length, 16);
	const onChange = eventsGroup.rows.find((r) => r.key === 'event.OnChange');
	assert.equal(onChange?.kind, 'event');
	assert.equal(onChange?.label, 'При изменении');
	assert.equal(onChange?.value, 'ОрганизацияПриИзменении');
	assert.equal(onChange?.readonly, false);
	assert.equal(onChange?.options?.length, 2);
});

test('buildOwnerAttributeTree: строит раскрываемое дерево реквизитов и ТЧ для Объект', () => {
	const tree = buildOwnerAttributeTree(
		{
			standardAttributeSynonyms: { Ref: 'Ссылка', Number: 'Номер' },
			attributes: [{ name: 'Организация', synonym: 'Организация', type: { types: ['CatalogRef.Организации'] } }],
			tabularSections: [
				{
					name: 'Товары',
					synonym: 'Товары',
					standardAttributeSynonyms: { LineNumber: 'НомерСтроки' },
					attributes: [{ name: 'Товар', synonym: 'Товар', type: { types: ['CatalogRef.Номенклатура'] } }],
				},
			],
		},
		'Объект'
	);
	assert.equal(tree['Объект'].length, 4);
	const ts = tree['Объект'].find((n) => n.name === 'Товары');
	assert.equal(ts?.kind, 'tabularSection');
	assert.equal(ts?.children?.length, 2);

	const typedTree = buildOwnerAttributeTree(
		{
			standardAttributeSynonyms: { Ref: 'Ссылка', Date: 'Дата', DeletionMark: 'Пометка удаления' },
			attributes: [{ name: 'Покупатель', synonym: 'Покупатель', type: { types: ['CatalogRef.Контрагенты'] } }],
		},
		'Объект',
		'cfg:DocumentObject.Заказ'
	);
	const dateNode = typedTree['Объект'].find((n) => n.name === 'Date');
	assert.equal(dateNode?.displayName, 'Дата');
	assert.equal(dateNode?.type, 'Дата');
	const buyerNode = typedTree['Объект'].find((n) => n.name === 'Покупатель');
	assert.equal(buyerNode?.type, 'СправочникСсылка.Контрагенты');
	assert.equal(buyerNode?.refType, 'CatalogRef.Контрагенты');
	assert.equal(buyerNode?.expandable, true);
});

test('formItemPropertySpec: локализует DynamicList и дополнительные свойства формы', () => {
	assert.equal(propertyLabel('MainTable'), 'Основная таблица');
	assert.equal(propertyLabel('CustomQuery'), 'Произвольный запрос');
	assert.equal(propertyLabel('DynamicDataRead'), 'Динамическое считывание данных');
	assert.equal(propertyLabel('AutoFillAvailableFields'), 'Автоматическое заполнение доступных полей');
	assert.equal(propertyLabel('GetInvisibleFieldPresentations'), 'Получение представлений для невидимых полей');
	assert.equal(propertyLabel('AutoSaveUserSettings'), 'Автоматическое сохранение пользовательских настроек');
	assert.equal(propertyLabel('Action'), 'Действие');
	assert.equal(propertyLabel('ModifiesStoredData'), 'Изменяет сохраняемые данные');
	assert.equal(enumValueLabel('KeyType', 'FieldValue'), 'Значение поля');
	assert.equal(enumValueLabel('OnFormWindowOpenLockMode', 'LockWholeInterface'), 'Блокировать весь интерфейс');
});

test('mainAttributeKind: корректно работает и с cfg:-префиксом, и с EDT-форматом без префикса', () => {
	assert.equal(
		mainAttributeKind({ attributes: [{ name: 'Объект', main: true, type: { types: ['cfg:CatalogObject.Товары'] } }] }),
		'CatalogObject'
	);
	assert.equal(
		mainAttributeKind({ attributes: [{ name: 'Объект', main: true, type: { types: ['CatalogObject.Товары'] } }] }),
		'CatalogObject'
	);
	assert.equal(
		mainAttributeKind({ attributes: [{ name: 'Список', main: true, type: { types: ['v8:DynamicList'] } }] }),
		'DynamicList'
	);
	assert.equal(
		mainAttributeKind({ attributes: [{ name: 'Список', main: true, type: { types: ['DynamicList'] } }] }),
		'DynamicList'
	);
	assert.equal(mainAttributeKind({ attributes: [] }), '');
});

test('edtFormPropertyMutator: нативно обрабатывает Shortcut, Border, TypeLink, RowFilter, ChoiceList, ValuesPicture без unhandledEdits', () => {
	const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:Button">
    <name>КнопкаТест</name>
    <id>10</id>
    <type>UsualButton</type>
  </items>
  <items xsi:type="form:FormField">
    <name>ПолеТест</name>
    <id>11</id>
    <type>InputField</type>
  </items>
</form:Form>`;
	const btnRes = updateEdtFormItemProperties(sampleXml, { itemName: 'КнопкаТест' }, {
		Shortcut: 'Ctrl+Shift+A',
		Border: 'Single (2)',
	});
	assert.deepEqual(btnRes.unhandledEdits, {});
	assert.ok(btnRes.updatedXml.includes('<shortcut>Ctrl+Shift+A</shortcut>'));
	assert.ok(!btnRes.updatedXml.includes('<key>A</key>'));
	assert.ok(btnRes.updatedXml.includes('xsi:type="core:BorderDef"'));
	const btnProps = readEdtFormItemOwnProperties(btnRes.updatedXml, { itemName: 'КнопкаТест' });
	assert.equal(btnProps.Shortcut, 'Ctrl+Shift+A');
	assert.equal(btnProps.Border, 'Single (2)');
	assert.equal(btnProps.Width, undefined);

	const fieldRes = updateEdtFormItemProperties(btnRes.updatedXml, { itemName: 'ПолеТест' }, {
		TypeLink: 'Объект.ВидНоменклатуры (1)',
		RowFilter: 'ПометкаУдаления=false',
		ChoiceList: 'A=Первый; B=Второй',
		ValuesPicture: 'StdPicture.Refresh',
		TypeRestriction: 'CatalogRef.Контрагенты',
		InputHint: 'Цена $& $1 $\'',
	});
	assert.deepEqual(fieldRes.unhandledEdits, {});
	assert.ok(fieldRes.updatedXml.includes('<typeRestriction>'));
	assert.ok(!fieldRes.updatedXml.includes('<availableTypes>'));
	assert.equal((fieldRes.updatedXml.match(/<choiceList>/g) ?? []).length, 2);
	assert.ok(!/<choiceList>[\s\S]*?<items>/.test(fieldRes.updatedXml));
	const fieldProps = readEdtFormItemOwnProperties(fieldRes.updatedXml, { itemName: 'ПолеТест' });
	assert.equal(fieldProps.TypeLink, 'Объект.ВидНоменклатуры (1)');
	assert.equal(fieldProps.RowFilter, 'ПометкаУдаления=false');
	assert.equal(fieldProps.ChoiceList, 'A=Первый; B=Второй');
	assert.equal(fieldProps.ValuesPicture, 'StdPicture.Refresh');
	assert.equal(fieldProps.TypeRestriction, 'CatalogRef.Контрагенты');
	assert.equal(fieldProps.InputHint, 'Цена $& $1 $\'');

	// Проверка самозакрывающегося <userVisible/>: чтение 'false' и обновление без дубликата
	const uvSelfClosingXml = sampleXml.replace(
		'<type>UsualButton</type>',
		'<type>UsualButton</type>\n    <userVisible/>'
	);
	assert.equal(readEdtFormItemOwnProperties(uvSelfClosingXml, { itemName: 'КнопкаТест' }).UserVisible, 'false');
	const uvUpdated = updateEdtFormItemProperties(uvSelfClosingXml, { itemName: 'КнопкаТест' }, { UserVisible: 'true' });
	assert.equal((uvUpdated.updatedXml.match(/<userVisible\b/g) ?? []).length, 1);
	assert.equal(readEdtFormItemOwnProperties(uvUpdated.updatedXml, { itemName: 'КнопкаТест' }).UserVisible, 'true');

	// Регрессия <choiceList>: <presentation> перед <value> не должен подменять value
	const choicePresFirstXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>СостояниеЗаказа</name>
    <id>12</id>
    <type>InputField</type>
    <extInfo xsi:type="form:InputFieldExtInfo">
      <choiceList>
        <presentation>
          <key>ru</key>
          <value>В работе</value>
        </presentation>
        <value xsi:type="core:ReferenceValue">
          <value>Enum.СостоянияЗаказов.EnumValue.ВРаботе</value>
        </value>
      </choiceList>
    </extInfo>
  </items>
</form:Form>`;
	assert.equal(
		readEdtFormItemOwnProperties(choicePresFirstXml, { itemName: 'СостояниеЗаказа' }).ChoiceList,
		'Enum.СостоянияЗаказов.EnumValue.ВРаботе=В работе'
	);
});

test('formItemProperties CFE: отображает состояние строки и селектор <callType> для событий расширения', () => {
	const dict = getEdtFormItemPropertyDict();
	const state = formItemProperties(
		{
			type: 'InputField',
			name: 'ПолеКонтрагент',
			cfeState: 'adopted-modified',
			userChangedProperties: ['Title'],
			properties: { Title: 'Новый заголовок' },
			events: [{ name: 'OnChange', handler: 'Расш_ПриИзменении', callType: 'After' }],
		},
		dict,
		{ showAllEvents: true, isEdtForm: true, isExtensionForm: true, moduleHandlers: ['Расш_ПриИзменении'] }
	);
	assert.ok(state.subtitle?.includes('Заимствован'));
	const titleRow = state.groups.flatMap((g) => g.rows).find((r) => r.key === 'Title');
	assert.equal(titleRow?.state?.label, 'Изменено');
	assert.equal(titleRow?.state?.changed, true);
	const widthRow = state.groups.flatMap((g) => g.rows).find((r) => r.key === 'Width');
	assert.equal(widthRow?.state?.label, 'Заимствовано');
	assert.equal(widthRow?.state?.changed, false);
	const ctRow = state.groups.flatMap((g) => g.rows).find((r) => r.key === 'eventCallType.OnChange');
	assert.equal(ctRow?.kind, 'select');
	assert.equal(ctRow?.value, 'After');
	assert.equal(ctRow?.options?.some((o) => o.value === 'ChangeAndValidate'), true);
});

test('webview 3A/3B/3C: содержатся модалка УО, подвкладки ДС, командный интерфейс, CFE-баннер и все 20 comparisonType', () => {
	const html = readWebview('form-viewer.html');
	const js = readWebview('form-viewer.js');
	const css = readWebview('form-viewer.css');

	for (const id of [
		'conditionalAppearanceModal',
		'caRulesList',
		'caTabAppearance',
		'caTabFilter',
		'caTabSelection',
		'dlSubTabs',
		'dlSubTabContent',
		'leftTabElements',
		'leftTabCmdInterface',
		'cmdInterfacePane',
		'cmiTree',
		'cmiAvailList',
		'cfeBanner',
		'cfeFilterModifiedOnly',
		'cfeShowBaseItems',
		'cfeOpenBaseFormBtn',
	]) {
		assert.ok(html.includes(`id="${id}"`), `в form-viewer.html отсутствует #${id}`);
	}
	for (const cls of ['.pv-nav-panel', '.pv-ca-badge', '.cfe-banner', '.cmi-pane']) {
		assert.ok(css.includes(cls), `в form-viewer.css отсутствует ${cls}`);
	}
	for (const cmp of DATA_COMPOSITION_COMPARISON_TYPES) {
		assert.ok(js.includes(`'${cmp}'`), `в form-viewer.js отсутствует comparisonType ${cmp}`);
	}
	assert.ok(js.includes('MarkIncomplete') && js.includes('MarkNegatives'), 'MarkIncomplete и MarkNegatives должны быть раздельными');
});
