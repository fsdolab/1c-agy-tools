/**
 * Node-тесты нативного парсера, валидатора, сериализатора и точечных XML-мутаторов СКД (`edtDcsModel`).
 * @module edtDcsModel.node
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	deleteDcsCalculatedField,
	deleteDcsCalculatedFieldXml,
	deleteDcsDataSet,
	deleteDcsDataSetField,
	deleteDcsDataSetFieldXml,
	deleteDcsDataSetLink,
	deleteDcsDataSetLinkXml,
	deleteDcsDataSetXml,
	deleteDcsParameter,
	deleteDcsParameterXml,
	deleteDcsTotalField,
	deleteDcsTotalFieldXml,
	detectDcsFormat,
	escapeDcsText,
	parseDcsXml,
	resolveDcsTemplatePath,
	serializeDcsXml,
	setDcsDataSetQuery,
	unescapeDcsText,
	upsertDcsCalculatedField,
	upsertDcsCalculatedFieldXml,
	upsertDcsDataSet,
	upsertDcsDataSetField,
	upsertDcsDataSetFieldXml,
	upsertDcsDataSetLink,
	upsertDcsDataSetLinkXml,
	upsertDcsDataSetXml,
	upsertDcsParameter,
	upsertDcsParameterXml,
	upsertDcsTotalField,
	upsertDcsTotalFieldXml,
	validateDcsSchema,
	type DcsSchemaDto,
} from '../../features/metadata/edtDcsModel';

const SAMPLE_COMPLEX_DCS = `<?xml version="1.0" encoding="UTF-8"?>
<DataCompositionSchema xmlns="http://v8.1c.ru/8.1/data-composition-system/schema" xmlns:dcscom="http://v8.1c.ru/8.1/data-composition-system/common" xmlns:dcscor="http://v8.1c.ru/8.1/data-composition-system/core" xmlns:dcsset="http://v8.1c.ru/8.1/data-composition-system/settings" xmlns:v8="http://v8.1c.ru/8.1/data/core" xmlns:v8ui="http://v8.1c.ru/8.1/data/ui" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
	<dataSource>
		<name>ИсточникДанных1</name>
		<dataSourceType>Local</dataSourceType>
	</dataSource>
	<dataSet xsi:type="DataSetQuery">
		<name>НаборЗапроса</name>
		<field xsi:type="DataSetFieldField">
			<dataPath>Товар</dataPath>
			<field>Товар</field>
			<title xsi:type="v8:LocalStringType">
				<v8:item>
					<v8:lang>ru</v8:lang>
					<v8:content>Номенклатура</v8:content>
				</v8:item>
				<v8:item>
					<v8:lang>en</v8:lang>
					<v8:content>Product</v8:content>
				</v8:item>
			</title>
			<useRestriction>
				<field>false</field>
				<condition>true</condition>
				<group>false</group>
				<order>true</order>
			</useRestriction>
			<role>
				<dcscom:dimension>true</dcscom:dimension>
			</role>
		</field>
		<field xsi:type="DataSetFieldField">
			<dataPath>Сумма</dataPath>
			<field>Сумма</field>
			<title xsi:type="xs:string">Сумма документа</title>
			<appearance>
				<dcscor:item xsi:type="dcsset:SettingsParameterValue">
					<dcscor:parameter>ГоризонтальноеПоложение</dcscor:parameter>
					<dcscor:value xsi:type="v8ui:HorizontalAlign">Right</dcscor:value>
				</dcscor:item>
			</appearance>
		</field>
		<dataSource>ИсточникДанных1</dataSource>
		<query>ВЫБРАТЬ
	Т.Товар КАК Товар,
	Т.Сумма КАК Сумма
ИЗ
	Документ.Заказ.Товары КАК Т
ГДЕ
	Т.Сумма &lt;&gt; 0 И Т.Количество &gt;= &amp;МинКол</query>
		<autoFillFields>false</autoFillFields>
	</dataSet>
	<dataSet xsi:type="DataSetUnion">
		<name>НаборОбъединение</name>
		<field xsi:type="DataSetFieldField">
			<dataPath>Код</dataPath>
			<field>Код</field>
		</field>
		<item xsi:type="DataSetObject">
			<name>ВложенныйОбъект</name>
			<field xsi:type="DataSetFieldField">
				<dataPath>Код</dataPath>
				<field>Код</field>
			</field>
			<dataSource>ИсточникДанных1</dataSource>
			<objectName>ТаблицаЗначений</objectName>
		</item>
		<item xsi:type="DataSetQuery">
			<name>ВложенныйЗапрос</name>
			<field xsi:type="DataSetFieldField">
				<dataPath>Код</dataPath>
				<field>Код</field>
			</field>
			<dataSource>ИсточникДанных1</dataSource>
			<query>ВЫБРАТЬ С.Код КАК Код ИЗ Справочник.Товары КАК С</query>
		</item>
	</dataSet>
	<dataSetLink>
		<sourceDataSet>НаборЗапроса</sourceDataSet>
		<destinationDataSet>НаборОбъединение</destinationDataSet>
		<sourceExpression>Товар</sourceExpression>
		<destinationExpression>Код</destinationExpression>
		<parameter>ПараметрСвязи</parameter>
		<parameterListAllowed>true</parameterListAllowed>
		<required>false</required>
	</dataSetLink>
	<calculatedField>
		<dataPath>Наценка</dataPath>
		<expression>Сумма * 0.2</expression>
		<title xsi:type="xs:string">Наценка 20%</title>
	</calculatedField>
	<totalField>
		<dataPath>Сумма</dataPath>
		<expression>Сумма(Сумма)</expression>
		<group>Товар</group>
	</totalField>
	<parameter>
		<name>МинКол</name>
		<title xsi:type="v8:LocalStringType">
			<v8:item>
				<v8:lang>ru</v8:lang>
				<v8:content>Минимальное количество</v8:content>
			</v8:item>
		</title>
		<valueType>
			<v8:Type>xs:decimal</v8:Type>
			<v8:NumberQualifiers>
				<v8:Digits>10</v8:Digits>
				<v8:FractionDigits>0</v8:FractionDigits>
				<v8:AllowedSign>Any</v8:AllowedSign>
			</v8:NumberQualifiers>
		</valueType>
		<value xsi:type="xs:decimal">1</value>
		<useRestriction>false</useRestriction>
	</parameter>
	<template>
		<name>Макет1</name>
	</template>
	<fieldTemplate>
		<field>Товар</field>
		<template>Макет1</template>
	</fieldTemplate>
	<defaultSettings>
		<dcsset:selection/>
	</defaultSettings>
	<nestedSchema>
		<name>ВложеннаяСхема1</name>
		<schema>
			<dataSource>
				<name>ВложИсточник</name>
				<dataSourceType>Local</dataSourceType>
			</dataSource>
		</schema>
	</nestedSchema>
	<settingsVariant>
		<dcsset:name>Основной</dcsset:name>
		<dcsset:presentation xsi:type="xs:string">Основной</dcsset:presentation>
		<dcsset:settings>
			<dcsset:selection>
				<dcsset:item xsi:type="dcsset:SelectedItemField">
					<dcsset:field>Товар</dcsset:field>
				</dcsset:item>
			</dcsset:selection>
		</dcsset:settings>
	</settingsVariant>
</DataCompositionSchema>`;

test('edtDcsModel: парсинг и сериализация DataSetQuery, DataSetObject, рекурсивного DataSetUnion и полиморфного title', () => {
	const schema = parseDcsXml(SAMPLE_COMPLEX_DCS, 'edt-dcs');
	assert.equal(schema.format, 'edt-dcs');
	assert.equal(schema.dataSources.length, 1);
	assert.equal(schema.dataSources[0].name, 'ИсточникДанных1');

	assert.equal(schema.dataSets.length, 2);
	const dsQuery = schema.dataSets[0];
	assert.equal(dsQuery.kind, 'DataSetQuery');
	assert.equal(dsQuery.autoFillFields, false);
	assert.ok(dsQuery.query.includes('Т.Сумма <> 0 И Т.Количество >= &МинКол'));
	assert.equal(dsQuery.fields.length, 2);
	assert.equal(dsQuery.fields[0].xsiType, 'DataSetFieldField');
	assert.equal(dsQuery.fields[0].titleValue?.format, 'localString');
	assert.equal(dsQuery.fields[0].titleValue?.localStrings?.length, 2);
	assert.equal(dsQuery.fields[0].titleValue?.localStrings?.[1].lang, 'en');
	assert.equal(dsQuery.fields[0].titleValue?.localStrings?.[1].content, 'Product');
	assert.deepEqual(dsQuery.fields[0].useRestriction, {
		field: false,
		condition: true,
		group: false,
		order: true,
	});
	assert.ok(dsQuery.fields[0].roleXml?.includes('dcscom:dimension'));

	assert.equal(dsQuery.fields[1].titleValue?.format, 'string');
	assert.equal(dsQuery.fields[1].titleValue?.text, 'Сумма документа');
	assert.ok(dsQuery.fields[1].extraXml?.includes('dcscor:parameter'));

	const dsUnion = schema.dataSets[1];
	assert.equal(dsUnion.kind, 'DataSetUnion');
	assert.equal(dsUnion.items.length, 2);
	assert.equal(dsUnion.items[0].kind, 'DataSetObject');
	if (dsUnion.items[0].kind === 'DataSetObject') {
		assert.equal(dsUnion.items[0].objectName, 'ТаблицаЗначений');
	}
	assert.equal(dsUnion.items[1].kind, 'DataSetQuery');

	assert.equal(schema.dataSetLinks.length, 1);
	assert.equal(schema.dataSetLinks[0].parameterListAllowed, true);
	assert.equal(schema.dataSetLinks[0].required, false);
	assert.equal(schema.calculatedFields.length, 1);
	assert.equal(schema.totalFields.length, 1);
	assert.deepEqual(schema.totalFields[0].groups, ['Товар']);
	assert.equal(schema.parameters.length, 1);
	assert.deepEqual(schema.parameters[0].valueType, ['xs:decimal']);
	assert.deepEqual(schema.parameters[0].values, ['1']);

	assert.equal(schema.preservedSections.templatesXml.length, 2);
	assert.ok(schema.preservedSections.defaultSettingsXml?.includes('<dcsset:selection/>'));
	assert.equal(schema.nestedSchemas.length, 1);
	assert.equal(schema.nestedSchemas[0].schema.dataSources[0].name, 'ВложИсточник');
	assert.equal(schema.settingsVariants.length, 1);
	assert.equal(schema.settingsVariants[0].name, 'Основной');

	// Round-trip serialization: strict XSD order and lossless preserved sections
	const serialized = serializeDcsXml(schema);
	const reparsed = parseDcsXml(serialized, 'edt-dcs');
	assert.equal(reparsed.dataSets.length, 2);
	assert.equal(reparsed.dataSets[0].fields[0].titleValue?.localStrings?.[1].content, 'Product');
	assert.equal(reparsed.dataSets[0].fields[1].titleValue?.format, 'string');
	assert.ok(reparsed.dataSets[0].fields[1].extraXml?.includes('dcscor:parameter'));
	assert.ok(reparsed.preservedSections.defaultSettingsXml?.includes('<dcsset:selection/>'));
	assert.equal(reparsed.settingsVariants.length, 1);
	assert.equal(reparsed.nestedSchemas[0].schema.dataSources[0].name, 'ВложИсточник');

	// Verify XSD top-level order in serialized XML
	const orderTags = [
		'\n\t<dataSource>',
		'\n\t<dataSet ',
		'\n\t<dataSetLink>',
		'\n\t<calculatedField>',
		'\n\t<totalField>',
		'\n\t<parameter>',
		'\n\t<template>',
		'\n\t<fieldTemplate>',
		'\n\t<defaultSettings>',
		'\n\t<nestedSchema>',
		'\n\t<settingsVariant>',
	];
	let prevPos = -1;
	for (const tag of orderTags) {
		const pos = serialized.indexOf(tag);
		assert.ok(pos > prevPos, `Ожидался порядок XSD для тега ${tag}`);
		prevPos = pos;
	}
});

test('edtDcsModel: setDcsDataSetQuery сохраняет окружение, экранирует &/<>/, автозаполняет поля и параметры', () => {
	const newQuery = [
		'ВЫБРАТЬ',
		'\tТ.Товар КАК Товар,',
		'\tТ.Сумма КАК Сумма,',
		'\tТ.Количество КАК Количество',
		'ИЗ',
		'\tДокумент.Заказ.Товары КАК Т',
		'ГДЕ',
		'\tТ.Количество > &НовыйПараметр И Т.Сумма < 1000',
	].join('\n');

	const updated = setDcsDataSetQuery(SAMPLE_COMPLEX_DCS, 'НаборЗапроса', newQuery, {
		autoFillFields: true,
		autoFillParameters: true,
	});

	// Untouched sections remain intact
	assert.ok(updated.includes('<defaultSettings>\n\t\t<dcsset:selection/>\n\t</defaultSettings>'));
	assert.ok(updated.includes('<settingsVariant>\n\t\t<dcsset:name>Основной</dcsset:name>'));
	// Customized field Товар preserves its multilingual title and role
	assert.ok(updated.includes('<v8:content>Product</v8:content>'));
	assert.ok(updated.includes('<dcscom:dimension>true</dcscom:dimension>'));
	// Query text escaped
	assert.ok(updated.includes('&gt; &amp;НовыйПараметр И Т.Сумма &lt; 1000'));
	// New field Количество added with xsi:type="DataSetFieldField"
	const parsed = parseDcsXml(updated);
	const ds = parsed.dataSets[0];
	assert.equal(ds.fields.length, 3);
	assert.equal(ds.fields[2].dataPath, 'Количество');
	assert.equal(ds.fields[2].xsiType, 'DataSetFieldField');
	// New parameter added without duplicating existing ones
	assert.equal(parsed.parameters.length, 2);
	assert.equal(parsed.parameters[1].name, 'НовыйПараметр');

	// Verify escapeDcsText / unescapeDcsText round-trip
	const rawExpr = 'А < Б И В > Г & "Тест"';
	assert.equal(unescapeDcsText(escapeDcsText(rawExpr)), rawExpr);
});

test('edtDcsModel: точечные XML-мутаторы CRUD для наборов, полей, связей, вычисляемых полей, ресурсов и параметров', () => {
	let xml = SAMPLE_COMPLEX_DCS;

	// Upsert & delete field
	xml = upsertDcsDataSetFieldXml(xml, 'НаборЗапроса', {
		xsiType: 'DataSetFieldField',
		dataPath: 'Скидка',
		field: 'Скидка',
		title: 'Скидка %',
	});
	assert.ok(parseDcsXml(xml).dataSets[0].fields.some((f) => f.dataPath === 'Скидка'));
	xml = deleteDcsDataSetFieldXml(xml, 'НаборЗапроса', 'Скидка');
	assert.ok(!parseDcsXml(xml).dataSets[0].fields.some((f) => f.dataPath === 'Скидка'));

	// Upsert & delete dataSet
	xml = upsertDcsDataSetXml(xml, {
		kind: 'DataSetObject',
		name: 'ВнешнийНабор',
		objectName: 'ТЗ_Доп',
		fields: [{ xsiType: 'DataSetFieldField', dataPath: 'Ключ', field: 'Ключ' }],
	});
	assert.equal(parseDcsXml(xml).dataSets.length, 3);
	xml = deleteDcsDataSetXml(xml, 'ВнешнийНабор');
	assert.equal(parseDcsXml(xml).dataSets.length, 2);

	// Upsert & delete dataSetLink
	xml = upsertDcsDataSetLinkXml(xml, {
		sourceDataSet: 'НаборЗапроса',
		destinationDataSet: 'НаборОбъединение',
		sourceExpression: 'Сумма',
		destinationExpression: 'Код',
		required: true,
	});
	assert.equal(parseDcsXml(xml).dataSetLinks.length, 2);
	xml = deleteDcsDataSetLinkXml(xml, 1);
	assert.equal(parseDcsXml(xml).dataSetLinks.length, 1);

	// Upsert & delete calculatedField
	xml = upsertDcsCalculatedFieldXml(xml, {
		dataPath: 'НДС',
		expression: 'Сумма * 0.2 / 1.2',
		title: 'НДС',
	});
	assert.equal(parseDcsXml(xml).calculatedFields.length, 2);
	xml = deleteDcsCalculatedFieldXml(xml, 'НДС');
	assert.equal(parseDcsXml(xml).calculatedFields.length, 1);

	// Upsert & delete totalField
	xml = upsertDcsTotalFieldXml(xml, {
		dataPath: 'Наценка',
		expression: 'Сумма(Наценка)',
		groups: [],
	});
	assert.equal(parseDcsXml(xml).totalFields.length, 2);
	xml = deleteDcsTotalFieldXml(xml, 1);
	assert.equal(parseDcsXml(xml).totalFields.length, 1);

	// Upsert & delete parameter
	xml = upsertDcsParameterXml(xml, {
		name: 'Валюта',
		title: 'Валюта отчёта',
		valueType: ['xs:string'],
		values: ['RUB'],
		useRestriction: false,
	});
	assert.equal(parseDcsXml(xml).parameters.length, 2);
	xml = deleteDcsParameterXml(xml, 'Валюта');
	assert.equal(parseDcsXml(xml).parameters.length, 1);

	// SettingsVariant & defaultSettings preserved throughout all targeted mutations
	assert.ok(xml.includes('<settingsVariant>'));
	assert.ok(xml.includes('<defaultSettings>'));
});

test('edtDcsModel: чистые DTO CRUD-хелперы и validateDcsSchema', () => {
	let schema: DcsSchemaDto = parseDcsXml(SAMPLE_COMPLEX_DCS, 'edt-dcs');
	assert.equal(validateDcsSchema(schema).ok, true);

	schema = upsertDcsDataSet(schema, {
		kind: 'DataSetQuery',
		name: 'ДопНабор',
		fields: [],
		query: 'ВЫБРАТЬ 1 КАК А',
	});
	schema = upsertDcsDataSetField(schema, 'ДопНабор', {
		xsiType: 'DataSetFieldField',
		dataPath: 'А',
		field: 'А',
	});
	assert.equal(schema.dataSets[2].fields.length, 1);
	schema = deleteDcsDataSetField(schema, 'ДопНабор', 'А');
	assert.equal(schema.dataSets[2].fields.length, 0);
	schema = deleteDcsDataSet(schema, 'ДопНабор');
	assert.equal(schema.dataSets.length, 2);

	schema = upsertDcsDataSetLink(schema, {
		sourceDataSet: 'НесуществующийНабор',
		destinationDataSet: 'НаборЗапроса',
		sourceExpression: 'А',
		destinationExpression: 'Товар',
	});
	const invalidLinkRes = validateDcsSchema(schema);
	assert.equal(invalidLinkRes.ok, false);
	assert.ok(invalidLinkRes.errors.some((e) => e.includes('НесуществующийНабор')));

	schema = deleteDcsDataSetLink(schema, 1);
	schema = upsertDcsCalculatedField(schema, { dataPath: 'ТестВыч', expression: '1 + 1' });
	assert.equal(schema.calculatedFields.length, 2);
	schema = deleteDcsCalculatedField(schema, 'ТестВыч');
	schema = upsertDcsTotalField(schema, { dataPath: 'Товар', expression: 'Количество(Товар)', groups: [] });
	assert.equal(schema.totalFields.length, 2);
	schema = deleteDcsTotalField(schema, 1);
	schema = upsertDcsParameter(schema, { name: 'Новый', title: 'Новый' });
	assert.equal(schema.parameters.length, 2);
	schema = deleteDcsParameter(schema, 'Новый');
	assert.equal(validateDcsSchema(schema).ok, true);
});

test('edtDcsModel: detectDcsFormat и resolveDcsTemplatePath для EDT (.dcs / .mdo) и Конфигуратора (Ext/Template.xml)', async () => {
	assert.equal(detectDcsFormat('C:/Proj/Templates/Main/Template.dcs', '<DataCompositionSchema/>'), 'edt-dcs');
	assert.equal(detectDcsFormat('C:/Proj/Templates/Main/Ext/Template.xml', '<DataCompositionSchema/>'), 'configurator-dcs');

	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dcs-resolve-'));
	try {
		// EDT layout: Report.mdo -> Templates/ОсновнаяСхема/Template.dcs
		const edtReportDir = path.join(tmpRoot, 'edt', 'Reports', 'МойОтчет');
		const edtTmplDir = path.join(edtReportDir, 'Templates', 'ОсновнаяСхема');
		await fs.mkdir(edtTmplDir, { recursive: true });
		const edtDcsPath = path.join(edtTmplDir, 'Template.dcs');
		const edtMdoPath = path.join(edtReportDir, 'МойОтчет.mdo');
		await fs.writeFile(edtDcsPath, SAMPLE_COMPLEX_DCS, 'utf8');
		await fs.writeFile(
			edtMdoPath,
			`<mdclass:Report xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">
				<name>МойОтчет</name>
				<mainDataCompositionSchema>Report.МойОтчет.Template.ОсновнаяСхема</mainDataCompositionSchema>
				<templates><name>ОсновнаяСхема</name><templateType>DataCompositionSchema</templateType></templates>
			</mdclass:Report>`,
			'utf8'
		);

		const resDirectEdt = await resolveDcsTemplatePath(edtDcsPath);
		assert.equal(resDirectEdt?.format, 'edt-dcs');
		assert.equal(resDirectEdt?.dcsFsPath, edtDcsPath);

		const resMdoEdt = await resolveDcsTemplatePath(edtMdoPath);
		assert.equal(resMdoEdt?.format, 'edt-dcs');
		assert.equal(resMdoEdt?.dcsFsPath, edtDcsPath);
		assert.equal(resMdoEdt?.title, 'МойОтчет.ОсновнаяСхема');

		// Configurator layout: Templates/Схема/Ext/Template.xml & Templates/Схема.xml
		const cfgTmplDir = path.join(tmpRoot, 'cfg', 'Reports', 'МойОтчет', 'Templates');
		const cfgExtDir = path.join(cfgTmplDir, 'Схема', 'Ext');
		await fs.mkdir(cfgExtDir, { recursive: true });
		const cfgXmlPath = path.join(cfgExtDir, 'Template.xml');
		const cfgDescPath = path.join(cfgTmplDir, 'Схема.xml');
		await fs.writeFile(cfgXmlPath, SAMPLE_COMPLEX_DCS, 'utf8');
		await fs.writeFile(cfgDescPath, '<MetaDataObject><Template><Properties><Name>Схема</Name></Properties></Template></MetaDataObject>', 'utf8');

		const resCfgXml = await resolveDcsTemplatePath(cfgXmlPath);
		assert.equal(resCfgXml?.format, 'configurator-dcs');
		assert.equal(resCfgXml?.dcsFsPath, cfgXmlPath);

		const resCfgDesc = await resolveDcsTemplatePath(cfgDescPath);
		assert.equal(resCfgDesc?.format, 'configurator-dcs');
		assert.equal(resCfgDesc?.dcsFsPath, cfgXmlPath);
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});

test('edtDcsModel (Repair 1): JSON round-trip (postMessage), LocalStringType sync и 2-уровневый DataSetUnion CRUD', () => {
	// 1. JSON.parse(JSON.stringify(schema)) сохраняет NumberQualifiers, xs:string title и все локали
	const parsed = parseDcsXml(SAMPLE_COMPLEX_DCS, 'edt-dcs');
	const jsonRoundTripped = JSON.parse(JSON.stringify(parsed)) as DcsSchemaDto;

	// Правка title на LocalStringType-поле: синхронизирует 'ru', сохраняет 'en'
	const ds0 = jsonRoundTripped.dataSets[0];
	const editedField = {
		...ds0.fields[0],
		title: 'Товар обновлённый',
	};
	// Очистка title на LocalStringType-поле с 'en' локалью: удаляет 'ru', но оставляет 'en'
	const clearedRuField = {
		...ds0.fields[0],
		title: '',
	};
	// Правка title у параметра с <title xsi:type="v8:LocalStringType"> и NumberQualifiers
	const editedParam = {
		...jsonRoundTripped.parameters[0],
		title: 'Мин. количество',
	};
	// Правка title у вычисляемого поля с <title xsi:type="xs:string"> сохраняет формат xs:string
	const editedCalc = {
		...jsonRoundTripped.calculatedFields[0],
		title: 'Наценка 25%',
	};

	const updatedSchema: DcsSchemaDto = {
		...jsonRoundTripped,
		dataSets: [
			{ ...ds0, fields: [editedField, ds0.fields[1]] },
			...jsonRoundTripped.dataSets.slice(1),
		],
		parameters: [editedParam],
		calculatedFields: [editedCalc],
	};

	const xmlOut = serializeDcsXml(updatedSchema);
	assert.ok(xmlOut.includes('<v8:NumberQualifiers>'), 'NumberQualifiers должны сохраняться после JSON round-trip');
	assert.ok(xmlOut.includes('<v8:content>Товар обновлённый</v8:content>'));
	assert.ok(xmlOut.includes('<v8:content>Product</v8:content>'));
	assert.ok(!xmlOut.includes('<v8:content>Номенклатура</v8:content>'));
	assert.ok(xmlOut.includes('<title xsi:type="xs:string">Наценка 25%</title>'));
	assert.ok(xmlOut.includes('<v8:content>Мин. количество</v8:content>'));

	// Проверка очистки 'ru' при сохранении 'en' и полной очистки при отсутствии других локалей
	const clearedSchema = upsertDcsDataSetField(jsonRoundTripped, 'НаборЗапроса', clearedRuField);
	const clearedXml = serializeDcsXml(clearedSchema);
	assert.ok(!clearedXml.includes('<v8:lang>ru</v8:lang>\n\t\t\t\t\t<v8:content>Номенклатура'));
	assert.ok(clearedXml.includes('<v8:lang>en</v8:lang>'));
	assert.ok(clearedXml.includes('<v8:content>Product</v8:content>'));

	// 2. 2-уровневый DataSetUnion CRUD (XML и DTO) без дублирования на верхнем уровне
	const nestedUnionXml = SAMPLE_COMPLEX_DCS.replace(
		'<name>ВложенныйЗапрос</name>',
		'<name>ВложенныйЗапрос</name>'
	);
	const updatedNestedXml = upsertDcsDataSetXml(
		nestedUnionXml,
		{
			kind: 'DataSetQuery',
			name: 'ВложенныйЗапросОбновлённый',
			dataSource: 'ИсточникДанных1',
			fields: [{ xsiType: 'DataSetFieldField', dataPath: 'Код', field: 'Код' }],
			query: 'ВЫБРАТЬ С.Артикул КАК Код ИЗ Справочник.Товары КАК С',
		},
		'ВложенныйЗапрос'
	);
	const reparsedNested = parseDcsXml(updatedNestedXml);
	assert.equal(reparsedNested.dataSets.length, 2, 'Вложенный набор не должен дублироваться на верхнем уровне');
	const unionDs = reparsedNested.dataSets[1];
	assert.equal(unionDs.kind, 'DataSetUnion');
	if (unionDs.kind === 'DataSetUnion') {
		assert.equal(unionDs.items.length, 2);
		assert.equal(unionDs.items[1].name, 'ВложенныйЗапросОбновлённый');
	}

	const deletedNestedXml = deleteDcsDataSetXml(updatedNestedXml, 'ВложенныйЗапросОбновлённый');
	const afterDeleteNested = parseDcsXml(deletedNestedXml);
	assert.equal(afterDeleteNested.dataSets.length, 2);
	if (afterDeleteNested.dataSets[1].kind === 'DataSetUnion') {
		assert.equal(afterDeleteNested.dataSets[1].items.length, 1);
	}

	// DTO-хелперы на 2-м уровне вложенности
	let dtoNested = parseDcsXml(SAMPLE_COMPLEX_DCS);
	dtoNested = upsertDcsDataSet(
		dtoNested,
		{
			kind: 'DataSetObject',
			name: 'ВложенныйОбъект2',
			objectName: 'ТЗ_2',
			fields: [],
		},
		'ВложенныйОбъект'
	);
	assert.equal(dtoNested.dataSets.length, 2);
	if (dtoNested.dataSets[1].kind === 'DataSetUnion') {
		assert.equal(dtoNested.dataSets[1].items[0].name, 'ВложенныйОбъект2');
	}
	dtoNested = deleteDcsDataSet(dtoNested, 'ВложенныйОбъект2');
	if (dtoNested.dataSets[1].kind === 'DataSetUnion') {
		assert.equal(dtoNested.dataSets[1].items.length, 1);
	}
});

