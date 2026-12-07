/**
 * Node-тесты: чтение и запись свойств элементов формы и их ExtInfo в EDT Form.form (`edtFormPropertyMutator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	readEdtFormItemOwnProperties,
	updateEdtFormItemProperties,
} from '../../features/metadata/edtFormPropertyMutator';

const SAMPLE_EDT_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>Группа2</name>
    <items xsi:type="form:FormField">
      <name>Поле2</name>
      <id>129</id>
      <visible>true</visible>
      <enabled>true</enabled>
      <extendedTooltip>
        <name>Поле2ExtendedTooltip</name>
        <id>130</id>
        <type>Label</type>
      </extendedTooltip>
      <type>InputField</type>
      <extInfo xsi:type="form:InputFieldExtInfo">
        <autoMaxWidth>true</autoMaxWidth>
        <textEdit>true</textEdit>
      </extInfo>
    </items>
    <id>127</id>
    <title>
      <key>ru</key>
      <value>Группа2</value>
    </title>
    <type>UsualGroup</type>
    <extInfo xsi:type="form:UsualGroupExtInfo">
      <group>Vertical</group>
      <showLeftMargin>true</showLeftMargin>
    </extInfo>
  </items>
</form:Form>
`;

test('edtFormPropertyMutator: переименовывает элемент, сохраняет Title, DataPath и ExtInfo (Группа2 -> Поле2)', () => {
	const res = updateEdtFormItemProperties(SAMPLE_EDT_FORM, { itemId: '129', itemName: 'Поле2' }, {
		name: 'Поле222',
		Title: 'Мой заголовок',
		DataPath: 'Объект.Покупатель',
		Width: '25',
		HorizontalStretch: 'false',
		ReadOnly: 'true',
	});
	assert.equal(res.itemName, 'Поле222');
	assert.deepEqual(res.unhandledEdits, {});

	// Имя Группа2 и Поле2ExtendedTooltip не должны затронуться
	assert.ok(res.updatedXml.includes('<name>Группа2</name>'));
	assert.ok(res.updatedXml.includes('<name>Поле2ExtendedTooltip</name>'));

	const readBack = readEdtFormItemOwnProperties(res.updatedXml, { itemId: '129' });
	assert.equal(readBack.name, 'Поле222');
	assert.equal(readBack.Title, 'Мой заголовок');
	assert.equal(readBack.DataPath, 'Объект.Покупатель');
	assert.equal(readBack.Width, '25');
	assert.equal(readBack.HorizontalStretch, 'false');
	assert.equal(readBack.ReadOnly, 'true');

	// Очистка DataPath и смена группировки у Группа2 (где <id> стоит после вложенных <items>)
	const cleared = updateEdtFormItemProperties(res.updatedXml, { itemId: '129' }, { DataPath: '' });
	assert.equal(readEdtFormItemOwnProperties(cleared.updatedXml, { itemId: '129' }).DataPath, undefined);

	const groupUpdated = updateEdtFormItemProperties(cleared.updatedXml, { itemId: '127', itemName: 'Группа2' }, {
		name: 'ГруппаШапка',
		Group: 'Horizontal',
		ShowTitle: 'false',
	});
	const groupProps = readEdtFormItemOwnProperties(groupUpdated.updatedXml, { itemId: '127' });
	assert.equal(groupProps.name, 'ГруппаШапка');
	assert.equal(groupProps.Group, 'Horizontal');
	assert.equal(groupProps.ShowTitle, 'false');
});

test('edtFormPropertyMutator: отклоняет дублирующееся или некорректное имя элемента', () => {
	assert.throws(() =>
		updateEdtFormItemProperties(SAMPLE_EDT_FORM, { itemId: '129', itemName: 'Поле2' }, { name: 'Группа2' })
	);
	assert.throws(() =>
		updateEdtFormItemProperties(SAMPLE_EDT_FORM, { itemId: '129', itemName: 'Поле2' }, { name: '123Невалид' })
	);
});

const SAMPLE_DYNAMIC_LIST_TABLE_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:Table">
    <name>СписокЗаказов</name>
    <id>20</id>
    <visible>true</visible>
    <items xsi:type="form:FormField">
      <name>СписокЗаказовДата</name>
      <id>21</id>
      <dataPath xsi:type="form:DataPath">
        <segments>Список.Date</segments>
      </dataPath>
      <type>LabelField</type>
    </items>
  </items>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType>
      <types>DocumentObject.Заказ</types>
    </valueType>
    <main>true</main>
  </attributes>
  <attributes>
    <name>Список</name>
    <id>2</id>
    <valueType>
      <types>DynamicList</types>
    </valueType>
    <extInfo xsi:type="form:DynamicListExtInfo">
      <mainTable>Document.Заказ</mainTable>
    </extInfo>
  </attributes>
</form:Form>
`;

test('edtFormPropertyMutator: Table при привязке DataPath к DynamicList создаёт, правит и очищает DynamicListTableExtInfo', () => {
	const bound = updateEdtFormItemProperties(SAMPLE_DYNAMIC_LIST_TABLE_FORM, { itemId: '20' }, {
		DataPath: 'Список',
		AutoRefresh: 'true',
		AutoRefreshPeriod: '30',
		UserSettingsGroup: 'ГруппаНастроек',
		ShowRoot: 'true',
	});
	assert.ok(bound.updatedXml.includes('<extInfo xsi:type="form:DynamicListTableExtInfo">'));
	const props = readEdtFormItemOwnProperties(bound.updatedXml, { itemId: '20' });
	assert.equal(props.DataPath, 'Список');
	assert.equal(props.AutoRefresh, 'true');
	assert.equal(props.AutoRefreshPeriod, '30');
	assert.equal(props.UserSettingsGroup, 'ГруппаНастроек');
	assert.equal(props.ShowRoot, 'true');

	const unbound = updateEdtFormItemProperties(bound.updatedXml, { itemId: '20' }, {
		DataPath: 'Объект.Товары',
	});
	assert.ok(!unbound.updatedXml.includes('form:DynamicListTableExtInfo'));
	assert.equal(readEdtFormItemOwnProperties(unbound.updatedXml, { itemId: '20' }).DataPath, 'Объект.Товары');
});
