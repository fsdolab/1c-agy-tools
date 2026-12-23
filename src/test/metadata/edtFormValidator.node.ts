/**
 * Node-тесты Milestone M3b: структурный и семантический валидатор форм (`edtFormValidator`).
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { validateEdtForm } from '../../features/metadata/edtFormValidator';

const VALID_FORM_XML = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>Шапка</name>
    <id>1</id>
    <items xsi:type="form:FormField">
      <name>Контрагент</name>
      <id>2</id>
      <dataPath xsi:type="form:DataPath">
        <segments>Объект.Контрагент</segments>
      </dataPath>
      <handlers>
        <event>OnChange</event>
        <name>КонтрагентПриИзменении</name>
      </handlers>
      <extendedTooltip>
        <name>КонтрагентExtendedTooltip</name>
        <id>3</id>
        <type>Label</type>
      </extendedTooltip>
      <contextMenu>
        <name>КонтрагентКонтекстноеМеню</name>
        <id>4</id>
        <items xsi:type="form:Button">
          <name>КнопкаКонтекст</name>
          <id>5</id>
          <type>CommandBarButton</type>
          <commandName>Form.Command.Заполнить</commandName>
        </items>
      </contextMenu>
      <type>InputField</type>
    </items>
    <type>UsualGroup</type>
  </items>
  <items xsi:type="form:Table">
    <name>Строки</name>
    <id>10</id>
    <dataPath xsi:type="form:DataPath">
      <segments>ТаблицаДанных</segments>
    </dataPath>
    <items xsi:type="form:FormField">
      <name>СтрокиТовар</name>
      <id>11</id>
      <dataPath xsi:type="form:DataPath">
        <segments>ТаблицаДанных.Товар</segments>
      </dataPath>
      <type>InputField</type>
    </items>
    <autoCommandBar>
      <name>СтрокиКоманднаяПанель</name>
      <id>12</id>
      <items xsi:type="form:Button">
        <name>СтрокиДобавить</name>
        <id>13</id>
        <type>CommandBarButton</type>
        <commandName>Form.Item.Строки.StandardCommand.Add</commandName>
      </items>
    </autoCommandBar>
    <type>Table</type>
  </items>
  <items xsi:type="form:FormField">
    <name>ИтогКоличество</name>
    <id>14</id>
    <dataPath xsi:type="form:DataPath">
      <segments>Объект.Товары.TotalКоличество</segments>
    </dataPath>
    <type>LabelField</type>
  </items>
  <items xsi:type="form:Button">
    <name>НеназначеннаяКнопка</name>
    <id>15</id>
    <type>UsualButton</type>
    <commandName>0</commandName>
  </items>
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
    <items xsi:type="form:FormGroup">
      <name>ГруппаКнопокНавигации</name>
      <id>20</id>
      <items xsi:type="form:Button">
        <name>ФормаЗаписать</name>
        <id>21</id>
        <type>CommandBarButton</type>
        <commandName>Form.StandardCommand.Write</commandName>
      </items>
      <extInfo xsi:type="form:ButtonGroupExtInfo"/>
    </items>
  </autoCommandBar>
  <handlers>
    <event>OnCreateAtServer</event>
    <name>ПриСозданииНаСервере</name>
  </handlers>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType>
      <types>DocumentObject.Заказ</types>
    </valueType>
    <main>true</main>
    <additionalColumns>
      <tablePath xsi:type="form:DataPath">
        <segments>Объект.Товары</segments>
      </tablePath>
      <columns>
        <name>ЭтоУслуга</name>
        <id>1</id>
        <valueType><types>Boolean</types></valueType>
      </columns>
    </additionalColumns>
  </attributes>
  <attributes>
    <name>ТаблицаДанных</name>
    <id>2</id>
    <valueType>
      <types>ValueTable</types>
    </valueType>
    <columns>
      <name>Товар</name>
      <id>1</id>
      <valueType><types>CatalogRef.Товары</types></valueType>
    </columns>
  </attributes>
  <attributes>
    <name>Список</name>
    <id>3</id>
    <valueType>
      <types>DynamicList</types>
    </valueType>
    <extInfo xsi:type="form:DynamicListExtInfo">
      <mainTable>Document.Заказ</mainTable>
    </extInfo>
  </attributes>
  <formCommands>
    <name>Заполнить</name>
    <id>1</id>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>ЗаполнитьКоманда</name>
      </handler>
    </action>
  </formCommands>
  <parameters>
    <name>Ключ</name>
    <valueType/>
  </parameters>
  <extInfo xsi:type="form:DocumentFormExtInfo">
    <handlers>
      <event>AfterWriteAtServer</event>
      <name>ПослеЗаписиНаСервере</name>
    </handlers>
  </extInfo>
</form:Form>
`;

const VALID_BSL = `
&НаСервере
Процедура ПриСозданииНаСервере(Отказ, СтандартнаяОбработка)
КонецПроцедуры

&НаСервере
Процедура ПослеЗаписиНаСервере(ТекущийОбъект, ПараметрыЗаписи)
КонецПроцедуры

&НаКлиенте
Процедура КонтрагентПриИзменении(Элемент)
КонецПроцедуры

&НаКлиенте
Асинх Процедура ЗаполнитьКоманда(Команда)
КонецПроцедуры
`;

test('edtFormValidator: валидная форма с main, ValueTable, DynamicList, aux-контейнерами и BSL проходит без замечаний', () => {
	const res = validateEdtForm(VALID_FORM_XML, {
		moduleBslText: VALID_BSL,
		knownObjectAttributes: ['Контрагент', 'Товары', 'Товары.Количество'],
	});
	assert.equal(res.ok, true);
	assert.deepEqual(res.issues, []);
});

test('edtFormValidator: обнаруживает дубликаты ID и имён во всех пространствах (items/aux/attributes/columns/commands/parameters)', () => {
	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>Поле1</name>
    <id>10</id>
    <extendedTooltip>
      <name>Поле1</name>
      <id>10</id>
      <type>Label</type>
    </extendedTooltip>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>1НеверныйИдентификатор</name>
    <id>11</id>
    <type>InputField</type>
  </items>
  <attributes>
    <name>Рекв1</name>
    <id>1</id>
    <valueType><types>ValueTable</types></valueType>
    <columns><name>Кол1</name><id>1</id><valueType><types>String</types></valueType></columns>
    <columns><name>Кол1</name><id>1</id><valueType><types>String</types></valueType></columns>
  </attributes>
  <attributes>
    <name>Рекв1</name>
    <id>1</id>
    <valueType><types>String</types></valueType>
  </attributes>
  <formCommands>
    <name>Кмд1</name>
    <id>1</id>
  </formCommands>
  <formCommands>
    <name>кмд1</name>
    <id>1</id>
  </formCommands>
  <parameters>
    <name>9Парам</name>
    <id>1</id>
  </parameters>
</form:Form>`;

	const res = validateEdtForm(xml);
	assert.equal(res.ok, false);
	const dupIds = res.issues.filter((i) => i.code === 'duplicate-item-id');
	const dupNames = res.issues.filter((i) => i.code === 'duplicate-item-name');
	const invalidIds = res.issues.filter((i) => i.code === 'invalid-identifier');
	assert.equal(dupIds.length, 4, 'ожидались дубли ID: item/aux, column, attribute, command');
	assert.equal(dupNames.length, 4, 'ожидались дубли имён: item/aux, column, attribute, command');
	assert.equal(invalidIds.length, 2, 'ожидались невалидные идентификаторы: item и parameter');
});

test('edtFormValidator: проверяет dataPath (отсутствующий реквизит, колонка ValueTable, примитив с точкой, knownObjectAttributes, несогласованная колонка Table)', () => {
	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>ПолеПризрак</name>
    <id>1</id>
    <dataPath xsi:type="form:DataPath"><segments>НесуществующийРеквизит</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>ПолеПримитивТочка</name>
    <id>2</id>
    <dataPath xsi:type="form:DataPath"><segments>Строка1.Подполе</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>ПолеНеизвестныйОбъект</name>
    <id>3</id>
    <dataPath xsi:type="form:DataPath"><segments>Объект.НеизвестныйРеквизит</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:Table">
    <name>Табл</name>
    <id>4</id>
    <dataPath xsi:type="form:DataPath"><segments>ТаблРекв</segments></dataPath>
    <items xsi:type="form:FormField">
      <name>ТаблНетКолонки</name>
      <id>5</id>
      <dataPath xsi:type="form:DataPath"><segments>ТаблРекв.НетКолонки</segments></dataPath>
      <type>InputField</type>
    </items>
    <items xsi:type="form:FormField">
      <name>ТаблЧужойПуть</name>
      <id>6</id>
      <dataPath xsi:type="form:DataPath"><segments>Строка1</segments></dataPath>
      <type>InputField</type>
    </items>
    <type>Table</type>
  </items>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>CatalogObject.Товары</types></valueType>
    <main>true</main>
  </attributes>
  <attributes>
    <name>Строка1</name>
    <id>2</id>
    <valueType><types>String</types></valueType>
  </attributes>
  <attributes>
    <name>ТаблРекв</name>
    <id>3</id>
    <valueType><types>ValueTable</types></valueType>
    <columns><name>Колонка1</name><id>1</id><valueType><types>String</types></valueType></columns>
  </attributes>
</form:Form>`;

	const res = validateEdtForm(xml, { knownObjectAttributes: ['Код', 'Наименование'] });
	assert.equal(res.ok, false);
	const dpIssues = res.issues.filter((i) => i.code === 'invalid-data-path');
	assert.deepEqual(
		dpIssues.map((i) => i.targetName),
		['ПолеПризрак', 'ПолеПримитивТочка', 'ПолеНеизвестныйОбъект', 'ТаблНетКолонки', 'ТаблЧужойПуть']
	);
});

test('edtFormValidator: missing-command, missing-handler (warning), DynamicList extInfo/source и invalid-hierarchy', () => {
	const xml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>СтраницаНаКорне</name>
    <id>1</id>
    <type>Page</type>
  </items>
  <items xsi:type="form:FormGroup">
    <name>Страницы1</name>
    <id>2</id>
    <items xsi:type="form:FormGroup">
      <name>ОбычнаяВСтраницах</name>
      <id>3</id>
      <type>UsualGroup</type>
    </items>
    <type>Pages</type>
  </items>
  <items xsi:type="form:Table">
    <name>Таблица1</name>
    <id>4</id>
    <items xsi:type="form:Button">
      <name>КнопкаВТаблице</name>
      <id>5</id>
      <type>UsualButton</type>
      <commandName>Form.Command.НетТакойКоманды</commandName>
    </items>
    <type>Table</type>
  </items>
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
    <items xsi:type="form:FormField">
      <name>ПолеВКоманднойПанели</name>
      <id>6</id>
      <type>InputField</type>
    </items>
  </autoCommandBar>
  <handlers>
    <event>OnCreateAtServer</event>
    <name>НетПроцедурыВМодуле</name>
  </handlers>
  <attributes>
    <name>СписокБезExtInfo</name>
    <id>1</id>
    <valueType><types>DynamicList</types></valueType>
  </attributes>
  <attributes>
    <name>СписокБезИсточника</name>
    <id>2</id>
    <valueType><types>DynamicList</types></valueType>
    <extInfo xsi:type="form:DynamicListExtInfo">
      <dynamicDataRead>true</dynamicDataRead>
    </extInfo>
  </attributes>
  <formCommands>
    <name>СуществующаяКоманда</name>
    <id>1</id>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler><name>КомандаНетОбработчика</name></handler>
    </action>
  </formCommands>
</form:Form>`;

	const res = validateEdtForm(xml, { moduleBslText: '// пустой модуль\n' });
	assert.equal(res.ok, false);

	const hierarchyTargets = res.issues.filter((i) => i.code === 'invalid-hierarchy').map((i) => i.targetName);
	assert.deepEqual(hierarchyTargets, ['СтраницаНаКорне', 'ОбычнаяВСтраницах', 'КнопкаВТаблице', 'ПолеВКоманднойПанели']);

	assert.equal(res.issues.filter((i) => i.code === 'missing-command').length, 1);
	assert.equal(res.issues.find((i) => i.code === 'missing-command')?.targetName, 'КнопкаВТаблице');

	const handlerWarnings = res.issues.filter((i) => i.code === 'missing-handler');
	assert.equal(handlerWarnings.length, 2);
	assert.ok(handlerWarnings.every((w) => w.severity === 'warning'));

	const dlMissingExt = res.issues.filter((i) => i.code === 'dynamic-list-missing-extinfo');
	assert.equal(dlMissingExt.length, 1);
	assert.equal(dlMissingExt[0].severity, 'error');
	assert.equal(dlMissingExt[0].targetName, 'СписокБезExtInfo');

	const dlMissingSrc = res.issues.filter((i) => i.code === 'dynamic-list-missing-source');
	assert.equal(dlMissingSrc.length, 2);
	assert.ok(dlMissingSrc.every((w) => w.severity === 'warning'));

	// Форма только с warning (missing-handler / dynamic-list-missing-source) должна давать ok: true
	const warnOnlyXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <handlers>
    <event>OnOpen</event>
    <name>ПриОткрытии</name>
  </handlers>
  <attributes>
    <name>Список</name>
    <id>1</id>
    <valueType><types>DynamicList</types></valueType>
    <extInfo xsi:type="form:DynamicListExtInfo"/>
  </attributes>
</form:Form>`;
	const warnRes = validateEdtForm(warnOnlyXml, { moduleBslText: '' });
	assert.equal(warnRes.ok, true);
	assert.equal(warnRes.issues.length, 2);
	assert.ok(warnRes.issues.every((i) => i.severity === 'warning'));
});

test('edtFormValidator: все реальные Form.form из DEMOAI27 проходят без ложных error-ошибок', () => {
	const envRoot = process.env.DEMOAI27_ROOT?.trim();
	const candidates = [
		...(envRoot
			? [
					path.resolve(envRoot, 'DEMOAI27', 'src'),
					path.resolve(envRoot, 'cfg', 'DEMOAI27', 'src'),
				]
			: []),
		path.resolve('d:/DEV/EDT/DEMOAI27/DEMOAI27/src'),
		path.resolve(__dirname, '../../../../DEMOAI27/cfg/DEMOAI27/src'),
	];
	const demoCfgSrc = candidates.find((p) => fs.existsSync(p));
	if (!demoCfgSrc) {
		return;
	}
	const formFiles: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile() && entry.name === 'Form.form') {
				formFiles.push(full);
			}
		}
	};
	walk(demoCfgSrc);
	assert.ok(formFiles.length > 0);

	for (const formPath of formFiles) {
		const formXml = fs.readFileSync(formPath, 'utf8');
		const bslPath = path.join(path.dirname(formPath), 'Module.bsl');
		const moduleBslText = fs.existsSync(bslPath) ? fs.readFileSync(bslPath, 'utf8') : undefined;
		const res = validateEdtForm(formXml, { moduleBslText });
		const errors = res.issues.filter((i) => i.severity === 'error');
		assert.deepEqual(
			errors,
			[],
			`Ложные error-ошибки на ${path.relative(demoCfgSrc, formPath)}: ${JSON.stringify(errors)}`
		);
		assert.equal(res.ok, true);
	}
});
