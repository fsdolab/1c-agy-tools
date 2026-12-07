/**
 * Node-тесты: переупорядочивание, перемещение по группам, добавление и удаление
 * элементов формы (`edtFormItemMutator`).
 */
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	addEdtFormItem,
	deleteEdtFormItem,
	moveEdtFormItem,
	reparentEdtFormItem,
	scanEdtFormItems,
} from '../../features/metadata/edtFormItemMutator';

const SAMPLE_ITEMS_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>Шапка</name>
    <id>1</id>
    <items xsi:type="form:FormField">
      <name>Номер</name>
      <id>2</id>
      <type>InputField</type>
    </items>
    <items xsi:type="form:FormField">
      <name>Дата</name>
      <id>3</id>
      <type>InputField</type>
    </items>
    <type>UsualGroup</type>
  </items>
  <items xsi:type="form:FormField">
    <name>Комментарий</name>
    <id>4</id>
    <type>InputField</type>
  </items>
</form:Form>
`;

test('moveEdtFormItem: меняет порядок элементов внутри группы и в корне формы', () => {
	const movedNested = moveEdtFormItem(SAMPLE_ITEMS_FORM, 'Дата', 'up');
	const tree1 = scanEdtFormItems(movedNested);
	assert.deepEqual(
		tree1[0].children.map((c) => c.name),
		['Дата', 'Номер']
	);

	const movedRoot = moveEdtFormItem(movedNested, 'Комментарий', 'up');
	const tree2 = scanEdtFormItems(movedRoot);
	assert.deepEqual(
		tree2.map((c) => c.name),
		['Комментарий', 'Шапка']
	);
});

test('reparentEdtFormItem: переносит элемент в группу и на верхний уровень, запрещает цикл', () => {
	const movedInto = reparentEdtFormItem(SAMPLE_ITEMS_FORM, 'Комментарий', { targetParentName: 'Шапка' });
	const tree1 = scanEdtFormItems(movedInto);
	assert.deepEqual(
		tree1.map((c) => c.name),
		['Шапка']
	);
	assert.deepEqual(
		tree1[0].children.map((c) => c.name),
		['Номер', 'Дата', 'Комментарий']
	);

	const movedToRoot = reparentEdtFormItem(movedInto, 'Номер', { afterItemName: 'Шапка' });
	const tree2 = scanEdtFormItems(movedToRoot);
	assert.deepEqual(
		tree2.map((c) => c.name),
		['Шапка', 'Номер']
	);
	assert.deepEqual(
		tree2[0].children.map((c) => c.name),
		['Дата', 'Комментарий']
	);

	assert.throws(() => reparentEdtFormItem(SAMPLE_ITEMS_FORM, 'Шапка', { targetParentName: 'Дата' }));
});

test('addEdtFormItem и deleteEdtFormItem: добавляют поле и группу с уникальными id и удаляют элемент', () => {
	const withGroup = addEdtFormItem(SAMPLE_ITEMS_FORM, { kind: 'UsualGroup', parentName: 'Шапка' });
	const withField = addEdtFormItem(withGroup, { kind: 'InputField', parentName: 'Группа1' });
	const tree = scanEdtFormItems(withField);
	const group1 = tree[0].children.find((c) => c.name === 'Группа1');
	assert.ok(group1);
	assert.deepEqual(
		group1.children.map((c) => c.name),
		['Поле1']
	);

	const afterDel = deleteEdtFormItem(withField, 'Группа1');
	assert.ok(!afterDel.includes('<name>Группа1</name>'));
	assert.ok(!afterDel.includes('<name>Поле1</name>'));
});
