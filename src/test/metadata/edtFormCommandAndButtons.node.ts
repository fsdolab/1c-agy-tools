/**
 * Node-тесты Milestone M2: команды формы, кнопки, служебные контейнеры (`autoCommandBar`, `contextMenu`, `*Addition`),
 * каталог стандартных и объектных команд, а также сложные свойства `Form.form` (`Picture`, `Shortcut`, `Color`, `Font`,
 * `Format`, `ChoiceParameterLinks`, `MinValue`/`MaxValue`, многоязычные `LocalString`).
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	addEdtFormCommand,
	deleteEdtFormCommand,
	findButtonsByCommandName,
	moveEdtFormCommand,
	readEdtFormCommands,
	removeTagBlock,
	renameCommandReferencesInForm,
	updateEdtFormCommand,
} from '../../features/metadata/edtFormCommandMutator';
import {
	buildItemStandardCommands,
	EDT_STANDARD_COMMANDS,
	getStandardCommandsCatalog,
	loadEdtGlobalCommandsCatalog,
} from '../../features/metadata/edtFormCommandsCatalog';
import {
	addEdtButtonForCommand,
	addEdtFormItem,
	canAcceptChildItem,
	deleteEdtFormItem,
	moveEdtFormItem,
	reparentEdtFormItem,
	scanEdtFormItems,
} from '../../features/metadata/edtFormItemMutator';
import {
	readEdtFormItemOwnProperties,
	updateEdtFormItemProperties,
} from '../../features/metadata/edtFormPropertyMutator';

const FORM_NO_CORE_NS = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
    <items xsi:type="form:Button">
      <name>КнопкаОбновить</name>
      <id>10</id>
      <extendedTooltip>
        <name>КнопкаОбновитьExtendedTooltip</name>
        <id>11</id>
        <type>Label</type>
      </extendedTooltip>
      <type>CommandBarButton</type>
      <commandName>Form.Command.ОбновитьСписок</commandName>
    </items>
    <horizontalAlign>Left</horizontalAlign>
    <autoFill>true</autoFill>
  </autoCommandBar>
  <items xsi:type="form:FormGroup">
    <name>ГруппаШапка</name>
    <id>20</id>
    <items xsi:type="form:FormField">
      <name>Контрагент</name>
      <id>21</id>
      <extendedTooltip>
        <name>КонтрагентExtendedTooltip</name>
        <id>22</id>
        <type>Label</type>
      </extendedTooltip>
      <contextMenu>
        <name>КонтрагентКонтекстноеМеню</name>
        <id>23</id>
        <items xsi:type="form:Button">
          <name>КонтекстОбновить</name>
          <id>24</id>
          <type>CommandBarButton</type>
          <commandName>Form.Command.ОбновитьСписок</commandName>
        </items>
        <autoFill>true</autoFill>
      </contextMenu>
      <type>InputField</type>
      <extInfo xsi:type="form:InputFieldExtInfo">
        <autoMaxWidth>true</autoMaxWidth>
      </extInfo>
    </items>
    <items xsi:type="form:Table">
      <name>Товары</name>
      <id>30</id>
      <searchStringAddition>
        <name>ТоварыСтрокаПоиска</name>
        <id>31</id>
        <type>SearchStringAddition</type>
        <extInfo xsi:type="form:SearchStringAdditionExtInfo">
          <autoMaxWidth>true</autoMaxWidth>
        </extInfo>
      </searchStringAddition>
      <viewStatusAddition>
        <name>ТоварыСостояниеПросмотра</name>
        <id>32</id>
        <type>ViewStatusAddition</type>
      </viewStatusAddition>
      <searchControlAddition>
        <name>ТоварыУправлениеПоиском</name>
        <id>33</id>
        <type>SearchControlAddition</type>
      </searchControlAddition>
      <type>Table</type>
    </items>
    <type>UsualGroup</type>
  </items>
  <items xsi:type="form:FormGroup">
    <name>СтраницыФормы</name>
    <id>40</id>
    <items xsi:type="form:FormGroup">
      <name>СтраницаОсновная</name>
      <id>41</id>
      <type>Page</type>
    </items>
    <type>Pages</type>
  </items>
  <formCommands>
    <name>ОбновитьСписок</name>
    <title>
      <key>ru</key>
      <value>Обновить</value>
    </title>
    <id>1</id>
    <picture xsi:type="core:PictureRef">
      <picture>StdPicture.Refresh</picture>
    </picture>
  </formCommands>
  <formCommands>
    <name>Печать</name>
    <title>
      <key>ru</key>
      <value>Печать</value>
    </title>
    <id>2</id>
  </formCommands>
  <formCommands>
    <name>Заполнить</name>
    <title>
      <key>ru</key>
      <value>Заполнить</value>
    </title>
    <id>3</id>
  </formCommands>
</form:Form>
`;

test('edtFormCommandMutator: сбалансированное удаление вложенного <picture>, xmlns:core и <functionalOptions>', () => {
	// 1. removeTagBlock не оставляет висячий </picture> при вложенном <picture xsi:type="core:PictureRef"><picture>...</picture></picture>
	const sampleBlock = [
		'<formCommands>',
		'  <name>Тест</name>',
		'  <picture xsi:type="core:PictureRef">',
		'    <picture>StdPicture.Refresh</picture>',
		'  </picture>',
		'  <comment>ok</comment>',
		'</formCommands>',
	].join('\n');
	const stripped = removeTagBlock(sampleBlock, 'picture');
	assert.ok(!stripped.includes('<picture'));
	assert.ok(!stripped.includes('</picture>'));
	assert.ok(stripped.includes('<comment>ok</comment>'));

	// 2. Очистка picture у команды не ломает XML, а установка picture добавляет xmlns:core
	const clearedPic = updateEdtFormCommand(FORM_NO_CORE_NS, 'ОбновитьСписок', { picture: '' });
	assert.ok(!clearedPic.includes('StdPicture.Refresh'));
	assert.ok(!clearedPic.includes('</picture>'));
	assert.equal(readEdtFormCommands(clearedPic).find((c) => c.name === 'ОбновитьСписок')?.picture, '');

	const addedPic = updateEdtFormCommand(clearedPic, 'Печать', {
		picture: 'CommonPicture.ПечатьДокумента',
		functionalOptions: ['FunctionalOption.ВалютныйУчет', 'ИспользоватьСкидки'],
	});
	assert.ok(addedPic.includes('xmlns:core="http://g5.1c.ru/v8/dt/mcore"'));
	const printCmd = readEdtFormCommands(addedPic).find((c) => c.name === 'Печать');
	assert.equal(printCmd?.picture, 'CommonPicture.ПечатьДокумента');
	assert.equal(printCmd?.functionalOptions, 'FunctionalOption.ВалютныйУчет, FunctionalOption.ИспользоватьСкидки');

	// Очистка functionalOptions
	const clearedFo = updateEdtFormCommand(addedPic, 'Печать', { functionalOptions: [] });
	assert.equal(readEdtFormCommands(clearedFo).find((c) => c.name === 'Печать')?.functionalOptions, '');

	// addEdtFormCommand с picture и functionalOptions
	const addedCmd = addEdtFormCommand(FORM_NO_CORE_NS, {
		name: 'НоваяКоманда',
		picture: 'StdPicture.Find',
		functionalOptions: 'FunctionalOption.Опция1',
	});
	assert.ok(addedCmd.includes('xmlns:core="http://g5.1c.ru/v8/dt/mcore"'));
	const newCmd = readEdtFormCommands(addedCmd).find((c) => c.name === 'НоваяКоманда');
	assert.equal(newCmd?.picture, 'StdPicture.Find');
	assert.equal(newCmd?.functionalOptions, 'FunctionalOption.Опция1');
	assert.equal(readEdtFormCommands(deleteEdtFormCommand(addedCmd, 'НоваяКоманда')).length, 3);
});

test('edtFormCommandMutator: moveEdtFormCommand, renameCommandReferencesInForm и findButtonsByCommandName', () => {
	const movedUp = moveEdtFormCommand(FORM_NO_CORE_NS, 'Заполнить', 'up');
	assert.deepEqual(
		readEdtFormCommands(movedUp).map((c) => c.name),
		['ОбновитьСписок', 'Заполнить', 'Печать']
	);
	const movedToTop = moveEdtFormCommand(movedUp, 'Печать', 0);
	assert.deepEqual(
		readEdtFormCommands(movedToTop).map((c) => c.name),
		['Печать', 'ОбновитьСписок', 'Заполнить']
	);
	const movedDown = moveEdtFormCommand(movedToTop, 'Печать', 'down');
	assert.deepEqual(
		readEdtFormCommands(movedDown).map((c) => c.name),
		['ОбновитьСписок', 'Печать', 'Заполнить']
	);

	// findButtonsByCommandName находит кнопки как в autoCommandBar, так и в contextMenu
	const foundBefore = findButtonsByCommandName(FORM_NO_CORE_NS, 'ОбновитьСписок');
	assert.equal(foundBefore.length, 2);
	assert.deepEqual(
		foundBefore.map((b) => ({ name: b.itemName, auxTag: b.auxTag, parent: b.parentName })),
		[
			{ name: 'КнопкаОбновить', auxTag: 'autoCommandBar', parent: 'ФормаКоманднаяПанель' },
			{ name: 'КонтекстОбновить', auxTag: 'contextMenu', parent: 'КонтрагентКонтекстноеМеню' },
		]
	);

	// renameCommandReferencesInForm обновляет все ссылки на команду
	const renamed = renameCommandReferencesInForm(FORM_NO_CORE_NS, 'ОбновитьСписок', 'ПеречитатьСписок');
	assert.equal(renamed.updatedCount, 2);
	assert.equal(findButtonsByCommandName(renamed.xml, 'ОбновитьСписок').length, 0);
	assert.equal(findButtonsByCommandName(renamed.xml, 'ПеречитатьСписок').length, 2);
});

test('edtFormItemMutator: сканирование AUX_CONTAINER_TAGS, защита isAuxNode и CRUD внутри autoCommandBar/contextMenu', () => {
	// По умолчанию children содержит только <items>, а auxChildren — служебные поддеревья
	const defaultTree = scanEdtFormItems(FORM_NO_CORE_NS);
	assert.equal(defaultTree.length, 2);
	assert.equal(defaultTree[0].tagName, 'items');
	assert.equal(defaultTree[0].isAuxNode, false);
	const tableNodeDefault = defaultTree[0].children.find((c) => c.name === 'Товары');
	assert.ok(tableNodeDefault);
	assert.equal(tableNodeDefault.auxChildren?.length, 3);
	assert.equal(tableNodeDefault.auxChildren?.[0].tagName, 'searchStringAddition');
	assert.equal(tableNodeDefault.auxChildren?.[0].isAuxNode, true);

	// С includeAux: true корень включает autoCommandBar, а узлы включают свои aux-контейнеры
	const fullTree = scanEdtFormItems(FORM_NO_CORE_NS, { includeAux: true });
	const rootCmdBar = fullTree.find((n) => n.tagName === 'autoCommandBar');
	assert.ok(rootCmdBar);
	assert.equal(rootCmdBar.isAuxNode, true);
	assert.equal(rootCmdBar.itemType, 'AutoCommandBar');
	assert.deepEqual(
		rootCmdBar.children.map((c) => c.name),
		['КнопкаОбновить']
	);

	// Защита isAuxNode от удаления, перемещения и переподчинения
	assert.throws(() => deleteEdtFormItem(FORM_NO_CORE_NS, 'ФормаКоманднаяПанель'), /служебный контейнер/i);
	assert.throws(() => moveEdtFormItem(FORM_NO_CORE_NS, 'КонтрагентКонтекстноеМеню', 'up'), /служебный контейнер/i);
	assert.throws(() => reparentEdtFormItem(FORM_NO_CORE_NS, 'ТоварыСтрокаПоиска', { targetParentName: 'ГруппаШапка' }), /служебный контейнер/i);

	// CRUD для <items> ВНУТРИ <autoCommandBar> и <contextMenu>
	const withBtnInBar = addEdtButtonForCommand(FORM_NO_CORE_NS, {
		commandName: 'Form.Command.Печать',
		targetAuxTag: 'autoCommandBar',
	});
	assert.ok(withBtnInBar.xml.includes('<type>CommandBarButton</type>'));
	assert.ok(withBtnInBar.xml.includes('<placementArea>UserCmds</placementArea>'));

	const fullAfterAdd = scanEdtFormItems(withBtnInBar.xml, { includeAux: true });
	const barAfterAdd = fullAfterAdd.find((n) => n.tagName === 'autoCommandBar');
	assert.deepEqual(
		barAfterAdd?.children.map((c) => c.name),
		['КнопкаОбновить', withBtnInBar.buttonName]
	);

	// Переупорядочивание внутри autoCommandBar
	const movedInsideBar = moveEdtFormItem(withBtnInBar.xml, withBtnInBar.buttonName, 'up');
	const barAfterMove = scanEdtFormItems(movedInsideBar, { includeAux: true }).find((n) => n.tagName === 'autoCommandBar');
	assert.deepEqual(
		barAfterMove?.children.map((c) => c.name),
		[withBtnInBar.buttonName, 'КнопкаОбновить']
	);

	// Перенос кнопки из contextMenu в autoCommandBar
	const reparented = reparentEdtFormItem(movedInsideBar, 'КонтекстОбновить', { targetParentName: 'ФормаКоманднаяПанель' });
	const barAfterReparent = scanEdtFormItems(reparented, { includeAux: true }).find((n) => n.tagName === 'autoCommandBar');
	assert.deepEqual(
		barAfterReparent?.children.map((c) => c.name),
		[withBtnInBar.buttonName, 'КнопкаОбновить', 'КонтекстОбновить']
	);

	// Удаление кнопки из autoCommandBar
	const afterDelete = deleteEdtFormItem(reparented, 'КонтекстОбновить');
	const barAfterDelete = scanEdtFormItems(afterDelete, { includeAux: true }).find((n) => n.tagName === 'autoCommandBar');
	assert.deepEqual(
		barAfterDelete?.children.map((c) => c.name),
		[withBtnInBar.buttonName, 'КнопкаОбновить']
	);
});

test('edtFormItemMutator: canAcceptChildItem и addEdtButtonForCommand (UsualButton без placementArea и dataPath)', () => {
	assert.equal(canAcceptChildItem({ itemType: 'AutoCommandBar', tagName: 'autoCommandBar', isAuxNode: true }, 'Button'), true);
	assert.equal(canAcceptChildItem({ itemType: 'AutoCommandBar', tagName: 'autoCommandBar', isAuxNode: true }, 'UsualGroup'), false);
	assert.equal(canAcceptChildItem({ itemType: 'ContextMenu', tagName: 'contextMenu', isAuxNode: true }, 'CommandBarButton'), true);
	assert.equal(canAcceptChildItem({ itemType: 'Pages', tagName: 'items', isAuxNode: false }, 'Page'), true);
	assert.equal(canAcceptChildItem({ itemType: 'Pages', tagName: 'items', isAuxNode: false }, 'Button'), false);
	assert.equal(canAcceptChildItem({ itemType: 'Table', tagName: 'items', isAuxNode: false }, 'Field'), true);
	assert.equal(canAcceptChildItem({ itemType: 'Table', tagName: 'items', isAuxNode: false }, 'Button'), false);
	assert.equal(canAcceptChildItem({ itemType: 'Label', tagName: 'extendedTooltip', isAuxNode: true }, 'Button'), false);
	assert.equal(canAcceptChildItem({ itemType: 'SearchStringAddition', tagName: 'searchStringAddition', isAuxNode: true }, 'Button'), false);
	assert.equal(canAcceptChildItem({ itemType: 'SearchControlAddition', tagName: 'searchControlAddition', isAuxNode: true }, 'Button'), true);
	assert.equal(canAcceptChildItem('Form', 'UsualButton'), true);

	// UsualButton в обычной группе: без <placementArea>UserCmds</placementArea> и с dataPath для параметризуемой команды
	const usualRes = addEdtButtonForCommand(FORM_NO_CORE_NS, {
		commandName: 'Document.Заказ.Command.Печать',
		name: 'КнопкаПечатьЗаказа',
		title: 'Печать заказа',
		dataPath: 'Объект.Ссылка',
		targetContainerName: 'ГруппаШапка',
		onlyInAllActions: false,
	});
	assert.equal(usualRes.buttonName, 'КнопкаПечатьЗаказа');
	const usualStart = usualRes.xml.indexOf('<name>КнопкаПечатьЗаказа</name>');
	const usualEnd = usualRes.xml.indexOf('</items>', usualStart);
	const usualBlock = usualRes.xml.slice(usualStart, usualEnd);
	assert.ok(usualBlock.includes('<type>UsualButton</type>'));
	assert.ok(!usualBlock.includes('<placementArea>'));
	assert.ok(usualBlock.includes('<segments>Объект.Ссылка</segments>'));
	assert.ok(usualBlock.includes('<commandName>Document.Заказ.Command.Печать</commandName>'));
	assert.ok(usualBlock.includes('<onlyInAllActions>false</onlyInAllActions>'));
	assert.ok(usualBlock.includes('<name>КнопкаПечатьЗаказаExtendedTooltip</name>'));

	// Проверка addEdtFormItem для Button вне командной панели тоже не пишет placementArea
	const formBtnXml = addEdtFormItem(FORM_NO_CORE_NS, {
		kind: 'Button',
		name: 'ОбычнаяКнопка',
		parentName: 'ГруппаШапка',
	});
	const btnIdx = formBtnXml.indexOf('<name>ОбычнаяКнопка</name>');
	const btnBlock = formBtnXml.slice(btnIdx, formBtnXml.indexOf('</items>', btnIdx));
	assert.ok(btnBlock.includes('<type>UsualButton</type>'));
	assert.ok(!btnBlock.includes('<placementArea>'));

	// Ошибка при попытке добавить кнопку в недопустимый контейнер (Table / Pages)
	assert.throws(
		() => addEdtButtonForCommand(FORM_NO_CORE_NS, { commandName: 'Печать', targetContainerName: 'Товары' }),
		/не принимает кнопки/
	);
	assert.throws(
		() => addEdtButtonForCommand(FORM_NO_CORE_NS, { commandName: 'Печать', targetContainerName: 'СтраницыФормы' }),
		/не принимает кнопки/
	);
});

test('edtFormCommandsCatalog: команды объекта-владельца без commandParameterType и стандартный каталог', async () => {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-cmd-owner-'));
	try {
		await fs.mkdir(path.join(tmpRoot, 'Catalogs', 'Номенклатура'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'Catalogs', 'Номенклатура', 'Номенклатура.mdo'),
			`<mdclass:Catalog>
  <name>Номенклатура</name>
  <synonym><key>ru</key><value>Номенклатура</value></synonym>
  <commands>
    <name>ОткрытьПрайс</name>
    <synonym><key>ru</key><value>Открыть прайс</value></synonym>
  </commands>
</mdclass:Catalog>`,
			'utf8'
		);
		await fs.mkdir(path.join(tmpRoot, 'Catalogs', 'Контрагенты'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
			`<mdclass:Catalog>
  <name>Контрагенты</name>
  <synonym><key>ru</key><value>Контрагенты</value></synonym>
  <commands>
    <name>ЧужаяКоманда</name>
    <synonym><key>ru</key><value>Чужая команда</value></synonym>
  </commands>
</mdclass:Catalog>`,
			'utf8'
		);

		const catalog = await loadEdtGlobalCommandsCatalog(tmpRoot, ['CatalogObject.Номенклатура'], []);
		assert.ok(catalog.parameterizedObject.some((c) => c.id === 'Catalog.Номенклатура.Command.ОткрытьПрайс'));
		assert.ok(!catalog.parameterizedObject.some((c) => c.name === 'ЧужаяКоманда'));

		const std = getStandardCommandsCatalog();
		assert.equal(std, EDT_STANDARD_COMMANDS);
		assert.ok(std.form.some((c) => c.command === 'Write'));
		assert.ok(std.form.some((c) => c.command === 'WriteAndClose'));
		assert.ok(std.dynamicList.some((c) => c.command === 'ListSettings'));
		assert.ok(std.table.some((c) => c.command === 'Add'));
		assert.ok(std.formField.some((c) => c.command === 'FindNext'));
		assert.ok(std.commandBar.some((c) => c.command === 'CustomizeForm'));

		const tableStd = buildItemStandardCommands('Список', 'Table', true);
		assert.ok(tableStd.some((c) => c.commandRef === 'Form.Item.Список.StandardCommand.ListSettings'));
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});

test('edtFormPropertyMutator: AutoCommandBar, многоязычный LocalString, Button, Picture, Shortcut, Color, Font, Format, ChoiceParameterLinks, MinValue/MaxValue', () => {
	// 1. Прямое редактирование свойств AutoCommandBar (id=-1) с вложенными <items>
	const cmdBarUpdated = updateEdtFormItemProperties(
		FORM_NO_CORE_NS,
		{ itemName: 'ФормаКоманднаяПанель' },
		{
			HorizontalAlign: 'Right',
			AutoFill: 'false',
			AppearanceMode: 'Compact',
		}
	);
	const cmdBarProps = readEdtFormItemOwnProperties(cmdBarUpdated.updatedXml, { itemId: '-1' });
	assert.equal(cmdBarProps.HorizontalAlign, 'Right');
	assert.equal(cmdBarProps.AutoFill, 'false');
	assert.equal(cmdBarProps.AppearanceMode, 'Compact');

	// 2. Многоязычный LocalString (сохраняет en при обновлении ru)
	const multiLangForm = FORM_NO_CORE_NS.replace(
		'<name>Контрагент</name>',
		`<name>Контрагент</name>\n      <title>\n        <key>ru</key>\n        <value>Контрагент</value>\n        <key>en</key>\n        <value>Counterparty</value>\n      </title>`
	);
	const updatedMultiTitle = updateEdtFormItemProperties(multiLangForm, { itemName: 'Контрагент' }, {
		Title: 'Покупатель',
		Format: 'ДЛФ=D',
		EditFormat: 'ДФ=dd.MM.yyyy',
		ChoiceParameterLinks: 'Владелец = Объект.ГоловнойКонтрагент',
		ChoiceParameters: 'Отбор.ПометкаУдаления = false',
		TypeRestriction: 'CatalogRef.Контрагенты, CatalogRef.Организации',
		MinValue: '1',
		MaxValue: '999',
		TextColor: '#1C55AE',
		BackColor: 'Style.FieldBackColor',
		Font: 'Style.NormalTextFont; bold=true; scale=120',
		Shortcut: 'F4',
		FunctionalOptions: 'FunctionalOption.ВалютныйУчет',
	});
	assert.ok(updatedMultiTitle.updatedXml.includes('<key>en</key>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<value>Counterparty</value>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<value>Покупатель</value>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<datapath xsi:type="form:DataPath">'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<segments>Объект.ГоловнойКонтрагент</segments>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<minValue xsi:type="core:NumberValue">'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<textColor xsi:type="core:ColorDef">'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<red>28</red>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<font xsi:type="core:FontRef">'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<scale>120</scale>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('<shortcut>F4</shortcut>'));
	assert.ok(updatedMultiTitle.updatedXml.includes('xmlns:core="http://g5.1c.ru/v8/dt/mcore"'));
	assert.deepEqual(updatedMultiTitle.unhandledEdits, {});

	const fieldProps = readEdtFormItemOwnProperties(updatedMultiTitle.updatedXml, { itemName: 'Контрагент' });
	assert.equal(fieldProps.Title, 'Покупатель');
	assert.equal(fieldProps.Format, 'ДЛФ=D');
	assert.equal(fieldProps.EditFormat, 'ДФ=dd.MM.yyyy');
	assert.equal(fieldProps.ChoiceParameterLinks, 'Владелец = Объект.ГоловнойКонтрагент');
	assert.equal(fieldProps.ChoiceParameters, 'Отбор.ПометкаУдаления = false');
	assert.equal(fieldProps.AvailableTypes, 'CatalogRef.Контрагенты, CatalogRef.Организации');
	assert.equal(fieldProps.TypeRestriction, 'CatalogRef.Контрагенты, CatalogRef.Организации');
	assert.equal(fieldProps.MinValue, '1');
	assert.equal(fieldProps.MaxValue, '999');
	assert.equal(fieldProps.TextColor, 'rgb(28,85,174)');
	assert.equal(fieldProps.BackColor, 'Style.FieldBackColor');
	assert.equal(fieldProps.Font, 'Style.NormalTextFont; scale=120; bold=true');
	assert.equal(fieldProps.Shortcut, 'F4');
	assert.equal(fieldProps.FunctionalOptions, 'FunctionalOption.ВалютныйУчет');

	// 3. Свойства кнопки и Picture (core:PictureRef) + безопасное удаление nested <picture>
	const btnUpdated = updateEdtFormItemProperties(updatedMultiTitle.updatedXml, { itemName: 'КнопкаОбновить' }, {
		CommandName: 'Form.Command.Печать',
		ButtonImportance: 'Important',
		LocationInCommandBar: 'InCommandBarAndInAdditionalSubmenu',
		CommandUniqueness: 'true',
		DefaultButton: 'true',
		Check: 'true',
		Shape: 'Oval',
		ShapeRepresentation: 'Always',
		PlacementArea: 'UserCmds',
		Picture: 'StdPicture.Print',
		Shortcut: 'Ctrl+P',
	});
	assert.deepEqual(btnUpdated.unhandledEdits, {});
	const btnProps = readEdtFormItemOwnProperties(btnUpdated.updatedXml, { itemName: 'КнопкаОбновить' });
	assert.equal(btnProps.CommandName, 'Form.Command.Печать');
	assert.equal(btnProps.ButtonImportance, 'Important');
	assert.equal(btnProps.LocationInCommandBar, 'InCommandBarAndInAdditionalSubmenu');
	assert.equal(btnProps.CommandUniqueness, 'true');
	assert.equal(btnProps.DefaultButton, 'true');
	assert.equal(btnProps.Check, 'true');
	assert.equal(btnProps.Shape, 'Oval');
	assert.equal(btnProps.ShapeRepresentation, 'Always');
	assert.equal(btnProps.PlacementArea, 'UserCmds');
	assert.equal(btnProps.Picture, 'StdPicture.Print');
	assert.equal(btnProps.Shortcut, 'Ctrl+P');

	const btnPicCleared = updateEdtFormItemProperties(btnUpdated.updatedXml, { itemName: 'КнопкаОбновить' }, { Picture: '' });
	assert.ok(!btnPicCleared.updatedXml.includes('StdPicture.Print'));
	assert.equal(readEdtFormItemOwnProperties(btnPicCleared.updatedXml, { itemName: 'КнопкаОбновить' }).Picture, undefined);

	// 4. ProgressBarField использует скалярный <minValue>/<maxValue>
	const withProgress = addEdtFormItem(FORM_NO_CORE_NS, {
		kind: 'Field',
		name: 'ИндикаторПрогресса',
		fieldType: 'ProgressBarField',
	});
	const progressUpdated = updateEdtFormItemProperties(withProgress, { itemName: 'ИндикаторПрогресса' }, {
		MinValue: '0',
		MaxValue: '100',
		ShowPercent: 'true',
	});
	assert.ok(progressUpdated.updatedXml.includes('<maxValue>100</maxValue>'));
	assert.equal(readEdtFormItemOwnProperties(progressUpdated.updatedXml, { itemName: 'ИндикаторПрогресса' }).MaxValue, '100');
});

test('Regression (Gate 2): <commands uuid="..."> в .mdo и вставка в пустой контейнер строго после <id> (после <name>)', async () => {
	// 1. <commands uuid="..."> в реальных EDT .mdo (с пустым commandParameterType и с указанным commandParameterType)
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-cmd-uuid-'));
	try {
		await fs.mkdir(path.join(tmpRoot, 'Catalogs', 'Встречи'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'Catalogs', 'Встречи', 'Встречи.mdo'),
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00c2f550-b728-41f3-b5f4-3f099adce85c">
  <name>Встречи</name>
  <synonym><key>ru</key><value>Встречи</value></synonym>
  <commands uuid="677e13a7-d382-4862-a616-2c845e6fd734">
    <name>ОткрытьКалендарь</name>
    <synonym><key>ru</key><value>Календарь</value></synonym>
    <group>NavigationPanelOrdinary</group>
    <representation>Auto</representation>
  </commands>
  <commands uuid="11111111-2222-3333-4444-555555555555">
    <name>СоздатьЗаметку</name>
    <synonym><key>ru</key><value>Создать заметку</value></synonym>
    <commandParameterType><types>CatalogRef.Встречи</types></commandParameterType>
  </commands>
</mdclass:Catalog>`,
			'utf8'
		);

		const catalog = await loadEdtGlobalCommandsCatalog(tmpRoot, ['CatalogObject.Встречи'], ['CatalogRef.Встречи']);
		assert.ok(
			catalog.parameterizedObject.some((c) => c.id === 'Catalog.Встречи.Command.ОткрытьКалендарь' && c.title === 'Календарь'),
			'команда владельца с uuid и без commandParameterType должна попадать в каталог'
		);
		assert.ok(
			catalog.parameterizedObject.some((c) => c.id === 'Catalog.Встречи.Command.СоздатьЗаметку'),
			'параметризованная команда с uuid должна попадать в parameterizedObject'
		);
		assert.ok(
			catalog.parameterizedItems.some((c) => c.id === 'Catalog.Встречи.Command.СоздатьЗаметку'),
			'параметризованная команда с uuid должна попадать в parameterizedItems'
		);
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}

	// 2. findEmptyContainerInsertOffset: если в пустом контейнере <name> идёт перед <id>, вставка идёт ПОСЛЕ <id>
	const emptyContainersForm = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <autoCommandBar>
    <name>ФормаКоманднаяПанель</name>
    <id>-1</id>
    <horizontalAlign>Left</horizontalAlign>
    <autoFill>true</autoFill>
  </autoCommandBar>
  <items xsi:type="form:FormGroup">
    <name>ПустаяГруппа</name>
    <id>5</id>
    <type>UsualGroup</type>
  </items>
</form:Form>
`;
	const withBarBtn = addEdtButtonForCommand(emptyContainersForm, {
		commandName: 'Form.StandardCommand.Refresh',
		targetAuxTag: 'autoCommandBar',
	});
	const barIdIdx = withBarBtn.xml.indexOf('<id>-1</id>');
	const barBtnIdx = withBarBtn.xml.indexOf(`<name>${withBarBtn.buttonName}</name>`);
	assert.ok(barIdIdx !== -1 && barBtnIdx > barIdIdx, 'кнопка в пустом autoCommandBar должна вставляться после <id>-1</id>');

	const withGroupChild = addEdtFormItem(withBarBtn.xml, {
		kind: 'Field',
		name: 'НовоеПоле',
		parentName: 'ПустаяГруппа',
	});
	const groupIdIdx = withGroupChild.indexOf('<id>5</id>');
	const fieldIdx = withGroupChild.indexOf('<name>НовоеПоле</name>');
	assert.ok(groupIdIdx !== -1 && fieldIdx > groupIdIdx, 'элемент в пустой FormGroup должен вставляться после <id>5</id>');
});
