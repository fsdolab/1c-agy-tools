/**
 * Node-тесты: парсер/сериализатор прав ролей (`roleRightsXml`) и спецификация матрицы прав (`roleRightsSpec`).
 */
import * as assert from 'node:assert/strict';
import * as fssync from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	applyRightDependencyChange,
	getRightLabelRu,
	getRightsForObjectKind,
	parseObjectKindFromFullName,
	RIGHT_LABELS_RU,
	RLS_SUPPORTED_RIGHTS,
} from '../../features/metadata/roleRightsSpec';
import {
	parseRoleRightsXml,
	resolveRoleRightsFilePath,
	serializeRoleRightsXml,
	type RoleRightsDocument,
} from '../../features/metadata/roleRightsXml';

test('roleRightsXml: парсинг и round-trip сериализация реального Rights.rights из DEMOAI27', () => {
	const realPath = path.resolve(
		__dirname,
		'..',
		'..',
		'..',
		'..',
		'DEMOAI27',
		'cfg',
		'DEMOAI27',
		'src',
		'Roles',
		'МенеджерПоПродажам',
		'Rights.rights'
	);
	if (!fssync.existsSync(realPath)) {
		return;
	}

	const rawXml = fssync.readFileSync(realPath, 'utf8');
	const parsed = parseRoleRightsXml(rawXml);
	assert.equal(parsed.setForNewObjects, false);
	assert.equal(parsed.setForAttributesByDefault, true);
	assert.equal(parsed.independentRightsOfChildObjects, true);
	assert.ok(parsed.objects.length > 20);

	const cfgObj = parsed.objects.find((o) => o.name === 'Configuration.ДемонстрационноеПриложение');
	assert.ok(cfgObj, 'Должен присутствовать объект Configuration.ДемонстрационноеПриложение');
	assert.ok(cfgObj.rights.some((r) => r.name === 'UpdateDataBaseConfiguration' && r.value === true));

	const tsAttrObj = parsed.objects.find(
		(o) => o.name === 'Document.ПриходТовара.TabularSection.Товары.Attribute.Товар'
	);
	assert.ok(tsAttrObj, 'Должен присутствовать подчинённый реквизит табличной части');
	assert.deepEqual(tsAttrObj.rights, [{ name: 'Edit', value: false, restrictionsByCondition: [] }]);

	const serialized = serializeRoleRightsXml(parsed);
	assert.ok(serialized.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
	assert.ok(serialized.includes('<Rights xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://v8.1c.ru/8.2/roles" xsi:type="Rights">'));

	const reparsed = parseRoleRightsXml(serialized);
	assert.deepEqual(reparsed, parsed);
});

test('roleRightsXml: синтетический round-trip с RLS, спецсимволами (<, >, &, сущностями) и restrictionTemplate', () => {
	const sampleXml = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<Rights xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns="http://v8.1c.ru/8.2/roles" xsi:type="Rights">',
		'\t<setForNewObjects>false</setForNewObjects>',
		'\t<setForAttributesByDefault>true</setForAttributesByDefault>',
		'\t<independentRightsOfChildObjects>false</independentRightsOfChildObjects>',
		'\t<object>',
		'\t\t<name>Document.РасходТовара</name>',
		'\t\t<right>',
		'\t\t\t<name>Read</name>',
		'\t\t\t<value>true</value>',
		'\t\t\t<restrictionByCondition>',
		'\t\t\t\t<condition>Где Дата &gt;= &amp;ДатаНачала И Сумма &lt; 1000&#13;&#10;И Ответственный = &quot;Иванов&quot;</condition>',
		'\t\t\t\t<field>Склад</field>',
		'\t\t\t\t<field>Покупатель</field>',
		'\t\t\t</restrictionByCondition>',
		'\t\t</right>',
		'\t</object>',
		'\t<restrictionTemplate>',
		'\t\t<name>ДляОбъекта(Поле)</name>',
		'\t\t<condition>Где #Параметр(1) &lt;&gt; Неопределено И Флаг = &amp;Истина</condition>',
		'\t</restrictionTemplate>',
		'</Rights>',
	].join('\r\n');

	const parsed = parseRoleRightsXml(sampleXml);
	assert.equal(parsed.objects.length, 1);
	const rls = parsed.objects[0].rights[0].restrictionsByCondition[0];
	assert.equal(rls.condition, 'Где Дата >= &ДатаНачала И Сумма < 1000\nИ Ответственный = "Иванов"');
	assert.deepEqual(rls.fields, ['Склад', 'Покупатель']);
	assert.equal(parsed.restrictionTemplates.length, 1);
	assert.equal(parsed.restrictionTemplates[0].name, 'ДляОбъекта(Поле)');
	assert.equal(parsed.restrictionTemplates[0].condition, 'Где #Параметр(1) <> Неопределено И Флаг = &Истина');

	// Пустой <object> не должен попадать в сериализованный XML
	const withEmpty: RoleRightsDocument = {
		...parsed,
		objects: [...parsed.objects, { name: 'Catalog.Пустой', rights: [] }],
	};
	const serialized = serializeRoleRightsXml(withEmpty);
	assert.ok(!serialized.includes('Catalog.Пустой'), 'Пустые <object> не должны записываться');
	assert.ok(serialized.includes('&lt;'), 'Символ < должен экранироваться');
	assert.ok(serialized.includes('&gt;'), 'Символ > должен экранироваться');
	assert.ok(serialized.includes('&amp;'), 'Символ & должен экранироваться');

	const reparsed = parseRoleRightsXml(serialized);
	assert.deepEqual(reparsed, parsed);
});

test('roleRightsXml: resolveRoleRightsFilePath для форматов EDT и Конфигуратора XML', () => {
	const edtRes = resolveRoleRightsFilePath(path.join('D:', 'proj', 'src', 'Roles', 'Менеджер', 'Менеджер.mdo'));
	assert.equal(edtRes.format, 'edt');
	assert.equal(edtRes.filePath, path.join('D:', 'proj', 'src', 'Roles', 'Менеджер', 'Rights.rights'));

	const xmlRes = resolveRoleRightsFilePath(path.join('D:', 'proj', 'xml', 'Roles', 'Менеджер.xml'));
	assert.equal(xmlRes.format, 'xml');
	assert.equal(xmlRes.filePath, path.join('D:', 'proj', 'xml', 'Roles', 'Менеджер', 'Ext', 'Rights.xml'));

	const directEdt = resolveRoleRightsFilePath(path.join('D:', 'proj', 'src', 'Roles', 'Менеджер', 'Rights.rights'));
	assert.equal(directEdt.format, 'edt');
	assert.equal(directEdt.filePath, path.join('D:', 'proj', 'src', 'Roles', 'Менеджер', 'Rights.rights'));

	const directXml = resolveRoleRightsFilePath(path.join('D:', 'proj', 'xml', 'Roles', 'Менеджер', 'Ext', 'Rights.xml'));
	assert.equal(directXml.format, 'xml');
	assert.equal(directXml.filePath, path.join('D:', 'proj', 'xml', 'Roles', 'Менеджер', 'Ext', 'Rights.xml'));
});

test('roleRightsSpec: каскадные зависимости applyRightDependencyChange', () => {
	// Включение Edit на Document включает View, Update, Read
	const empty = new Map<string, boolean>();
	const afterEditOn = applyRightDependencyChange(empty, 'Document', 'Edit', true);
	assert.equal(afterEditOn.get('Edit'), true);
	assert.equal(afterEditOn.get('View'), true);
	assert.equal(afterEditOn.get('Update'), true);
	assert.equal(afterEditOn.get('Read'), true);
	assert.equal(afterEditOn.get('Delete'), undefined);

	// Включение InteractiveInsert на Catalog включает Insert, Edit, Update, View, Read
	const afterInteractiveInsert = applyRightDependencyChange(empty, 'Catalog', 'InteractiveInsert', true);
	assert.equal(afterInteractiveInsert.get('InteractiveInsert'), true);
	assert.equal(afterInteractiveInsert.get('Insert'), true);
	assert.equal(afterInteractiveInsert.get('Edit'), true);
	assert.equal(afterInteractiveInsert.get('Update'), true);
	assert.equal(afterInteractiveInsert.get('View'), true);
	assert.equal(afterInteractiveInsert.get('Read'), true);

	// Выключение Read на Document каскадно снимает все зависимые права
	const fullDoc = new Map<string, boolean>(
		getRightsForObjectKind('Document').map((spec) => [spec.name, true])
	);
	const afterReadOff = applyRightDependencyChange(fullDoc, 'Document', 'Read', false);
	assert.equal(afterReadOff.get('Read'), false);
	assert.equal(afterReadOff.get('Insert'), false);
	assert.equal(afterReadOff.get('Update'), false);
	assert.equal(afterReadOff.get('Delete'), false);
	assert.equal(afterReadOff.get('Posting'), false);
	assert.equal(afterReadOff.get('InteractivePosting'), false);
	assert.equal(afterReadOff.get('View'), false);
	assert.equal(afterReadOff.get('Edit'), false);
	assert.equal(afterReadOff.get('ReadDataHistory'), false);
	assert.equal(afterReadOff.get('UpdateDataHistoryOfMissingData'), false);
	// UpdateDataHistorySettings не зависит от Read
	assert.equal(afterReadOff.get('UpdateDataHistorySettings'), true);

	// Configuration: Administration <-> DataAdministration
	const afterAdminOn = applyRightDependencyChange(empty, 'Configuration', 'Administration', true);
	assert.equal(afterAdminOn.get('Administration'), true);
	assert.equal(afterAdminOn.get('DataAdministration'), true);

	const afterDataAdminOff = applyRightDependencyChange(afterAdminOn, 'Configuration', 'DataAdministration', false);
	assert.equal(afterDataAdminOff.get('DataAdministration'), false);
	assert.equal(afterDataAdminOff.get('Administration'), false);
});

test('roleRightsSpec: полнота getRightsForObjectKind, RLS, подписи и parseObjectKindFromFullName', () => {
	assert.equal(parseObjectKindFromFullName('Configuration'), 'Configuration');
	assert.equal(parseObjectKindFromFullName('Configuration.ДемонстрационноеПриложение'), 'Configuration');
	assert.equal(parseObjectKindFromFullName('Document.РасходТовара'), 'Document');
	assert.equal(parseObjectKindFromFullName('Document.РасходТовара.Attribute.Склад'), 'Attribute');
	assert.equal(parseObjectKindFromFullName('Document.РасходТовара.TabularSection.Товары'), 'TabularSection');
	assert.equal(parseObjectKindFromFullName('Document.РасходТовара.TabularSection.Товары.Attribute.Цена'), 'Attribute');
	assert.equal(parseObjectKindFromFullName('Subsystem.Финансы.Subsystem.Банк'), 'Subsystem');
	assert.equal(parseObjectKindFromFullName('WebService.MAExchange.Operation.НачатьОбмен'), 'Operation');
	assert.equal(parseObjectKindFromFullName('HTTPService.Srv.URLTemplate.V1.Method.POST'), 'Method');
	assert.equal(parseObjectKindFromFullName('ExternalDataSource.ВнешБД.Cube.Продажи.Dimension.Период'), 'Dimension');

	// Проверка ключевых видов метаданных
	const expectedCounts: Array<[string, number]> = [
		['Configuration', 26],
		['Subsystem', 1],
		['Catalog', 25],
		['Document', 27],
		['DocumentJournal', 2],
		['InformationRegister', 14],
		['AccumulationRegister', 5],
		['AccountingRegister', 5],
		['CalculationRegister', 4],
		['Report', 2],
		['DataProcessor', 2],
		['Constant', 11],
		['CommonCommand', 1],
		['CommonForm', 1],
		['ExchangePlan', 21],
		['FilterCriterion', 1],
		['SettingsStorage', 0],
		['BusinessProcess', 24],
		['Task', 24],
		['ChartOfCharacteristicTypes', 25],
		['ChartOfAccounts', 25],
		['ChartOfCalculationTypes', 25],
		['Sequence', 2],
		['HTTPService', 0],
		['WebService', 0],
		['SessionParameter', 2],
		['IntegrationService', 0],
		['Bot', 0],
		['Attribute', 2],
		['BasicFeature', 2],
		['TabularSection', 2],
		['Command', 1],
		['Table', 9],
		['Cube', 2],
		['DimensionTable', 2],
	];

	for (const [kind, expectedLen] of expectedCounts) {
		const specs = getRightsForObjectKind(kind);
		assert.equal(specs.length, expectedLen, `Ожидалось ${expectedLen} прав для ${kind}, получено ${specs.length}`);
		for (let i = 0; i < specs.length; i += 1) {
			assert.equal(specs[i].order, i, `Нарушен order для ${kind}.${specs[i].name}`);
			assert.ok(RIGHT_LABELS_RU[specs[i].name], `Отсутствует русская подпись для ${specs[i].name}`);
			assert.equal(specs[i].rlsSupported, RLS_SUPPORTED_RIGHTS.has(specs[i].name));
		}
	}

	assert.equal(getRightLabelRu('Read'), 'Чтение');
	assert.equal(getRightLabelRu('InteractiveInsert'), 'Интерактивное добавление');
	assert.deepEqual(Array.from(RLS_SUPPORTED_RIGHTS).sort(), ['Delete', 'Insert', 'Read', 'Update']);
});
