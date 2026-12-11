import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import {
	getEdtFormItemPropertyDict,
	findEdtFormItemProperty,
	resolveEdtFormPropertyByEdtName,
	normalizeEdtFormPropertyValue,
} from '../../features/metadata/edtFormPropertyDict';
import {
	getEdtObjectEnums,
	getEdtEnumLabels,
	getEdtEnumValueLabel,
	toConstantName,
	toEdtEnumLiteral,
} from '../../features/metadata/edtEnumCatalog';
import {
	parseEdtFormXml,
	parseEdtFormFile,
	pickLocalizedValue,
	toDesignerTypeName,
} from '../../features/metadata/edtFormParser';
import {
	EDT_MODE_EDITABLE,
	EDT_MODE_NOT_EDITABLE,
	parseEdtSupportRulesXml,
	readEdtSupportRules,
	readEdtObjectSupport,
	readEdtObjectSupportStates,
	setEdtSupportObjectMode,
	setEdtSupportElementMode,
	removeEdtSupport,
} from '../../features/metadata/edtSupportRules';
import {
	parseEdtSubsystemCmiXml,
	readEdtSubsystemCmi,
	writeEdtSubsystemCmiVisibility,
	writeEdtSubsystemCmiPlacement,
	writeEdtSubsystemCmiOrder,
	writeEdtSubsystemCmiSubsystemsOrder,
	writeEdtSubsystemCmiGroupsOrder,
} from '../../features/metadata/edtSubsystemCmi';
import {
	readEdtObjectStructure,
	readEdtObjectProperties,
	readEdtConfigurationProperties,
	readEdtExternalArtifactProperties,
	readEdtHttpServiceRootUrl,
	readEdtExchangePlanContent,
	buildEdtSubsystemTree,
	listEdtChildObjectNames,
	listAllEdtChildObjects,
} from '../../features/metadata/edtMdoParser';
import {
	writeEdtObjectProperties,
	writeEdtConfigurationProperties,
	setEdtConfigurationVersion,
	writeEdtExchangePlanContent,
	writeEdtExternalArtifactProperties,
	addEdtMdObject,
	renameEdtMdObject,
	duplicateEdtMdObject,
	deleteEdtMdObject,
	addEdtMdChildNode,
	renameEdtMdChildNode,
	deleteEdtMdChildNode,
	duplicateEdtMdChildNode,
	reorderEdtMdChildNodes,
	addEdtObjectForm,
	renameEdtObjectForm,
	deleteEdtObjectForm,
	initEmptyEdtCfe,
	addEdtExternalArtifact,
} from '../../features/metadata/edtMdoMutator';
import { buildEdtProjectMetadataTree } from '../../features/metadata/edtMetadataTree';
import { buildEdtErGraph } from '../../features/metadata/edtErGraph';
import { applyChildNodeEdits } from '../../features/properties/childNodePropertiesSpec';

const DEMO_ROOT = path.resolve('d:/DEV/AI/1C-AGY-TOOLS/DEMOAI27');
const DEMO_CFG_SRC = path.join(DEMO_ROOT, 'cfg', 'DEMOAI27', 'src');
const HAS_DEMO = fs.existsSync(DEMO_CFG_SRC);

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function collectFilesNamed(rootDir: string, fileName: string): string[] {
	const out: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.name === fileName) {
				out.push(full);
			}
		}
	};
	walk(rootDir);
	return out;
}

function createSampleEdtProject(rootDir: string): { srcDir: string; configMdoPath: string } {
	const srcDir = path.join(rootDir, 'src');
	const cfgDir = path.join(srcDir, 'Configuration');
	const langDir = path.join(srcDir, 'Languages', 'Русский');
	fs.mkdirSync(cfgDir, { recursive: true });
	fs.mkdirSync(langDir, { recursive: true });

	fs.writeFileSync(
		path.join(langDir, 'Русский.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">\n  <name>Русский</name>\n  <languageCode>ru</languageCode>\n</mdclass:Language>\n`,
		'utf8',
	);

	const configMdoPath = path.join(cfgDir, 'Configuration.mdo');
	fs.writeFileSync(
		configMdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Configuration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">`,
			`  <name>TestConfig</name>`,
			`  <synonym>`,
			`    <key>ru</key>`,
			`    <value>Тестовая конфигурация</value>`,
			`  </synonym>`,
			`  <version>1.0.0.1</version>`,
			`  <compatibilityMode>Version8_3_24</compatibilityMode>`,
			`  <defaultRunMode>ManagedApplication</defaultRunMode>`,
			`  <usePurposes>PlatformApplication</usePurposes>`,
			`  <scriptVariant>Russian</scriptVariant>`,
			`  <languages>Language.Русский</languages>`,
			`</mdclass:Configuration>`,
			``,
		].join('\n'),
		'utf8',
	);

	return { srcDir, configMdoPath };
}

test('edtFormPropertyDict exposes full form property schema and lookup helpers', () => {
	const dict = getEdtFormItemPropertyDict();
	assert.ok(Array.isArray(dict.Form) && dict.Form.length > 5);
	assert.ok(Array.isArray(dict.InputField) && dict.InputField.length > 10);
	assert.ok(Array.isArray(dict.Table) && dict.Table.length > 10);
	assert.ok(Array.isArray(dict.Button));
	assert.ok(Array.isArray(dict.AutoCommandBar));
	assert.ok(Array.isArray(dict.SearchStringAddition));

	const vis = findEdtFormItemProperty('InputField', 'Visible');
	assert.equal(vis?.kind, 'boolean');

	const resolved = resolveEdtFormPropertyByEdtName('InputField', 'autoMaxWidth');
	assert.equal(resolved?.kind, 'boolean');

	const titleLoc = findEdtFormItemProperty('InputField', 'TitleLocation');
	assert.equal(normalizeEdtFormPropertyValue(titleLoc, 'auto'), 'Auto');
	assert.equal(normalizeEdtFormPropertyValue(vis, 'true'), 'true');
});

test('edtEnumCatalog provides enums, Russian labels, and bidirectional naming', () => {
	const allEnums = getEdtObjectEnums();
	assert.ok(allEnums && Object.keys(allEnums).length > 10);
	assert.deepEqual(allEnums['commonAttribute.dataSeparation'], ['DONT_USE', 'SEPARATE']);
	assert.deepEqual(allEnums['commonAttribute.separatedDataUse'], ['INDEPENDENTLY_AND_SIMULTANEOUSLY', 'INDEPENDENTLY']);
	assert.equal(allEnums['commonCommand.group'], undefined);

	const labels = getEdtEnumLabels();
	assert.ok(labels.all && labels.all.PLATFORM_APPLICATION);
	assert.equal(getEdtEnumValueLabel(undefined, 'PLATFORM_APPLICATION'), labels.all.PLATFORM_APPLICATION);

	assert.equal(toConstantName('PlatformApplication'), 'PLATFORM_APPLICATION');
	assert.equal(toEdtEnumLiteral('PLATFORM_APPLICATION'), 'PlatformApplication');

	assert.deepEqual(allEnums['form.formType'], ['MANAGED', 'ORDINARY']);
	assert.ok(Array.isArray(allEnums['template.templateType']));
	assert.ok(allEnums['template.templateType'].includes('HTML_DOCUMENT'));
	assert.ok(allEnums['template.templateType'].includes('DATA_COMPOSITION_SCHEMA'));
	assert.equal(toConstantName('HTMLDocument'), 'HTML_DOCUMENT');
	assert.equal(toEdtEnumLiteral('HTML_DOCUMENT'), 'HTMLDocument');
	assert.equal(getEdtEnumValueLabel('formType', 'MANAGED'), 'Управляемая');
	assert.equal(getEdtEnumValueLabel('formType', 'ORDINARY'), 'Обычная');
	assert.equal(getEdtEnumValueLabel('form.formType', 'MANAGED'), 'Управляемая');
	assert.equal(getEdtEnumValueLabel('template.templateType', 'HTML_DOCUMENT'), 'HTML-документ');
});

test('edtFormParser parses Form.form XML keeping aux nodes and DynamicListExtInfo', () => {
	const sampleFormXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <title>
    <key>ru</key>
    <value>Заказ покупателя</value>
  </title>
  <handlers>
    <event>OnCreateAtServer</event>
    <name>ПриСозданииНаСервере</name>
  </handlers>
  <autoCommandBar name="ФормаКоманднаяПанель" id="-1">
    <autofill>true</autofill>
  </autoCommandBar>
  <items xsi:type="form:FormField">
    <name>Контрагент</name>
    <id>1</id>
    <visible>true</visible>
    <enabled>true</enabled>
    <dataPath>
      <segments>Объект.Контрагент</segments>
    </dataPath>
    <extendedTooltip name="КонтрагентРасширеннаяПодсказка" id="2"/>
    <contextMenu name="КонтрагентКонтекстноеМеню" id="3"/>
    <type>InputField</type>
    <functionalOptions>FunctionalOption.Опция1</functionalOptions>
    <functionalOptions>FunctionalOption.Опция2</functionalOptions>
    <extInfo xsi:type="form:InputFieldExtInfo">
      <autoMaxWidth>true</autoMaxWidth>
      <border xsi:type="core:BorderDef">
        <style>Single</style>
        <width>1</width>
      </border>
      <choiceList>
        <value xsi:type="core:ReferenceValue">
          <value>Enum.Состояния.Открыт</value>
        </value>
        <presentation>
          <key>ru</key>
          <value>Открыт</value>
        </presentation>
      </choiceList>
      <choiceList>
        <value xsi:type="core:ReferenceValue">
          <value>Enum.Состояния.Закрыт</value>
        </value>
        <presentation>
          <key>ru</key>
          <value>Закрыт</value>
        </presentation>
      </choiceList>
      <choiceParameterLinks>
        <name>Отбор.Владелец</name>
        <datapath xsi:type="form:DataPath">
          <segments>Объект.Владелец</segments>
        </datapath>
      </choiceParameterLinks>
    </extInfo>
  </items>
  <items xsi:type="form:Table">
    <name>Список</name>
    <id>10</id>
    <dataPath>
      <segments>Список</segments>
    </dataPath>
    <autoCommandBar name="СписокКоманднаяПанель" id="11"/>
    <searchStringAddition name="СписокСтрокаПоиска" id="12"/>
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
      <dynamicDataRead>true</dynamicDataRead>
      <autoFillAvailableFields>true</autoFillAvailableFields>
    </extInfo>
  </attributes>
  <attributes>
    <name>СписокЗначений</name>
    <id>3</id>
    <valueType>
      <types>ValueList</types>
    </valueType>
    <extInfo xsi:type="form:ValueListExtInfo">
      <itemValueType>
        <types>CatalogRef.Товары</types>
      </itemValueType>
    </extInfo>
  </attributes>
  <formCommands>
    <name>ПровестиИЗакрыть</name>
    <title>
      <key>ru</key>
      <value>Провести и закрыть</value>
    </title>
    <id>1</id>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>ПровестиИЗакрытьВыполнить</name>
      </handler>
    </action>
    <modifiesStoredData>true</modifiesStoredData>
  </formCommands>
  <parameters>
    <name>Ключ</name>
    <valueType>
      <types>DocumentRef.Заказ</types>
    </valueType>
    <keyParameter>true</keyParameter>
  </parameters>
</form:Form>`;

	const dto = parseEdtFormXml(sampleFormXml, { lang: 'ru' });
	assert.equal(dto.title ?? dto.properties?.title, 'Заказ покупателя');
	assert.equal(dto.events?.length, 1);
	assert.equal(dto.events?.[0].name, 'OnCreateAtServer');
	assert.equal(dto.events?.[0].handler, 'ПриСозданииНаСервере');

	assert.ok((dto.items?.length ?? 0) >= 2);
	const field = dto.items?.find((i) => i.name === 'Контрагент');
	assert.ok(field);
	assert.equal(field.type, 'InputField');
	assert.equal(field.dataPath, 'Объект.Контрагент');
	assert.equal(field.properties?.FunctionalOptions, 'FunctionalOption.Опция1, FunctionalOption.Опция2');
	assert.equal(field.properties?.Border, 'Single (1)');
	assert.equal(field.properties?.ChoiceList, 'Enum.Состояния.Открыт=Открыт; Enum.Состояния.Закрыт=Закрыт');
	assert.equal(field.properties?.ChoiceParameterLinks, 'Отбор.Владелец=Объект.Владелец');
	const tooltip = field.items?.find((aux) => aux.type === 'ExtendedTooltip');
	assert.equal(tooltip?.name, 'КонтрагентРасширеннаяПодсказка');
	assert.equal(tooltip?.id, '2');
	const ctxMenu = field.items?.find((aux) => aux.type === 'ContextMenu');
	assert.equal(ctxMenu?.name, 'КонтрагентКонтекстноеМеню');
	assert.equal(ctxMenu?.id, '3');

	const table = dto.items?.find((i) => i.name === 'Список');
	assert.ok(table);
	assert.equal(table.type, 'Table');
	const tableBar = table.items?.find((aux) => aux.type === 'AutoCommandBar');
	assert.equal(tableBar?.name, 'СписокКоманднаяПанель');
	assert.equal(tableBar?.id, '11');
	const searchAdd = table.items?.find((aux) => aux.type === 'SearchStringAddition');
	assert.equal(searchAdd?.name, 'СписокСтрокаПоиска');
	assert.equal(searchAdd?.id, '12');

	const valListAttr = dto.attributes?.find((a) => a.name === 'СписокЗначений');
	assert.deepEqual(valListAttr?.valueListItemTypes, ['cfg:CatalogRef.Товары']);

	const mainAttr = dto.attributes?.find((a) => a.name === 'Объект');
	assert.equal(mainAttr?.main, true);
	assert.deepEqual(mainAttr?.type?.types, ['cfg:DocumentObject.Заказ']);

	const dynAttr = dto.attributes?.find((a) => a.name === 'Список');
	assert.equal(dynAttr?.extInfo?.mainTable, 'Document.Заказ');
	assert.equal(dynAttr?.extInfo?.dynamicDataRead, true);

	assert.equal(dto.commands?.length, 1);
	assert.equal(dto.commands?.[0].modifiesStoredData, true);
	assert.equal(dto.commands?.[0].action, 'ПровестиИЗакрытьВыполнить');

	assert.equal(dto.parameters?.length, 1);
	assert.equal(dto.parameters?.[0].key, true);
	assert.deepEqual(dto.parameters?.[0].type?.types, ['cfg:DocumentRef.Заказ']);

	assert.equal(toDesignerTypeName('String'), 'xs:string');
	assert.equal(toDesignerTypeName('CatalogRef.Товары'), 'cfg:CatalogRef.Товары');
	assert.equal(pickLocalizedValue([{ key: 'en', value: 'Hello' }, { key: 'ru', value: 'Привет' }], 'ru'), 'Привет');
});

test('edtFormParser resolves sibling ConditionalAppearance and ListSettings hooks', async () => {
	const tmp = makeTempDir('edt-form-siblings-');
	try {
		const formDir = path.join(tmp, 'Forms', 'ФормаСписка');
		const listExtDir = path.join(formDir, 'Attributes', 'Список', 'ExtInfo');
		fs.mkdirSync(listExtDir, { recursive: true });
		const formPath = path.join(formDir, 'Form.form');
		fs.writeFileSync(
			formPath,
			`<?xml version="1.0" encoding="UTF-8"?>\n<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">\n  <attributes><name>Список</name><id>1</id><valueType><types>DynamicList</types></valueType></attributes>\n</form:Form>`,
			'utf8',
		);
		fs.writeFileSync(path.join(formDir, 'ConditionalAppearance.dcssca'), '<ConditionalAppearance/>', 'utf8');
		fs.writeFileSync(path.join(listExtDir, 'ListSettings.dcss'), '<Settings/>', 'utf8');

		let caLoaded = false;
		let lsLoaded = false;
		const dto = await parseEdtFormFile(formPath, {
			parseConditionalAppearance: () => {
				caLoaded = true;
				return { items: [], source: 'dcssca' };
			},
			parseListSettings: () => {
				lsLoaded = true;
				return { filter: [] };
			},
		});
		assert.equal(caLoaded, true);
		assert.equal(lsLoaded, true);
		assert.deepEqual(dto.conditionalAppearance, { items: [], source: 'dcssca' });
		assert.deepEqual(dto.dynamicListSettings, { Список: { filter: [] } });
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('edtSupportRules reads and mutates Configuration.distr', async () => {
	const tmp = makeTempDir('edt-support-');
	try {
		const { srcDir, configMdoPath } = createSampleEdtProject(tmp);
		const cat = addEdtMdObject(srcDir, 'CATALOG', 'Товары', { synonym: 'Товары' });
		addEdtMdChildNode(cat.mdoPath, 'attribute', 'Артикул', { synonym: 'Артикул' });
		addEdtMdChildNode(cat.mdoPath, 'tabularSection', 'Состав', { synonym: 'Состав' });
		addEdtMdChildNode(cat.mdoPath, 'tabularAttribute', 'Артикул', { tabularName: 'Состав', synonym: 'АртикулТЧ' });

		const catXml = fs.readFileSync(cat.mdoPath, 'utf8');
		const catUuidMatch = /<mdclass:Catalog\b[^>]*\buuid="([^"]+)"/.exec(catXml);
		const attrUuidMatch = /<attributes\b[^>]*\buuid="([^"]+)"[\s\S]*?<name>Артикул<\/name>/.exec(catXml);
		const tsAttrUuidMatch = /<tabularSections\b[\s\S]*?<attributes\b[^>]*\buuid="([^"]+)"/.exec(catXml);
		assert.ok(catUuidMatch);
		assert.ok(attrUuidMatch);
		assert.ok(tsAttrUuidMatch);
		const catUuid = catUuidMatch[1];
		const attrUuid = attrUuidMatch[1];
		const tsAttrUuid = tsAttrUuidMatch[1];

		const distrPath = path.join(srcDir, 'Configuration', 'Configuration.distr');
		fs.writeFileSync(
			distrPath,
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
				`  <parentConfigurationInfos providerName="AGY" configRelease="1.0.0.1" configName="BaseCfg"/>`,
				`  <items userMode="ChangesAllowed" userId="00000000-0000-0000-0000-000000000001"/>`,
				`  <items userId="${catUuid}" userMode="ChangesNotAllowed"/>`,
				`  <items userMode="ChangesNotAllowed" userId="${attrUuid}"/>`,
				`  <items userId="${tsAttrUuid}" userMode="ChangesAllowed"/>`,
				`</distributionSupport:DistributionSupport>`,
				``,
			].join('\n'),
			'utf8',
		);

		const rules = await readEdtSupportRules(configMdoPath);
		assert.equal(rules.editingEnabled, true);
		assert.equal(rules.configurationState(), 'editable');
		assert.equal(rules.effectiveState(catUuid), 'locked');

		await setEdtSupportObjectMode(cat.mdoPath, EDT_MODE_EDITABLE, false);
		const info = await readEdtObjectSupport(cat.mdoPath);
		assert.equal(info.state, 'editable');

		await setEdtSupportElementMode(cat.mdoPath, 'element:cf-md-attribute:Артикул', EDT_MODE_NOT_EDITABLE);
		const states = await readEdtObjectSupportStates(cat.mdoPath);
		assert.equal(states['Catalogs/Товары/Товары.mdo'], 'editable');
		assert.equal(states['element:cf-md-attribute:Артикул'], 'locked');
		assert.equal(states['element:cf-md-tabular-attribute:Состав/Артикул'], 'editable');

		await removeEdtSupport(cat.mdoPath);
		assert.equal(fs.existsSync(distrPath), false);
		const parsedEmpty = parseEdtSupportRulesXml(Buffer.from('<distributionSupport:DistributionSupport/>', 'utf8'));
		assert.equal(parsedEmpty.isEmpty(), true);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('edtSubsystemCmi reads and mutates CommandInterface.cmi', async () => {
	const tmp = makeTempDir('edt-cmi-');
	try {
		const subDir = path.join(tmp, 'src', 'Subsystems', 'Продажи');
		fs.mkdirSync(subDir, { recursive: true });
		const subMdo = path.join(subDir, 'Продажи.mdo');
		fs.writeFileSync(subMdo, '<mdclass:Subsystem uuid="1"><name>Продажи</name></mdclass:Subsystem>', 'utf8');

		// Verify EDT <for><role> omitted=<value>true</value> and <value>false</value> semantics & preservation
		const cmiPath = path.join(subDir, 'CommandInterface.cmi');
		fs.writeFileSync(
			cmiPath,
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<cmi:CommandInterface xmlns:cmi="http://g5.1c.ru/v8/dt/cmi">`,
				`  <commandsVisibility>`,
				`    <visibilityFragments>`,
				`      <command>Document.Заказ.StandardCommand.Create</command>`,
				`      <visible>`,
				`        <common>true</common>`,
				`        <for>`,
				`          <role>Role.Менеджер</role>`,
				`        </for>`,
				`        <for>`,
				`          <value>false</value>`,
				`          <role>Role.Гость</role>`,
				`        </for>`,
				`      </visible>`,
				`    </visibilityFragments>`,
				`  </commandsVisibility>`,
				`</cmi:CommandInterface>`,
			].join('\n'),
			'utf8',
		);
		const parsedRoles = await readEdtSubsystemCmi(subMdo);
		assert.deepEqual(parsedRoles.visibility[0].roles, [
			{ role: 'Role.Менеджер', value: 'true' },
			{ role: 'Role.Гость', value: 'false' },
		]);

		// Save visibility from UI without roles: existing <for><role> must be preserved
		await writeEdtSubsystemCmiVisibility(subMdo, [
			{ command: 'Document.Заказ.StandardCommand.Create', value: 'false' },
		]);
		const afterSaveXml = fs.readFileSync(cmiPath, 'utf8');
		assert.ok(afterSaveXml.includes('<role>Role.Менеджер</role>'));
		assert.ok(!afterSaveXml.includes('<value>true</value>'));
		assert.ok(afterSaveXml.includes('<value>false</value>'));
		await writeEdtSubsystemCmiVisibility(subMdo, [
			{ command: 'Document.Заказ.StandardCommand.Create', value: 'true' },
		]);
		await writeEdtSubsystemCmiPlacement(subMdo, [
			{ command: 'Document.Заказ.StandardCommand.Create', value: '', place: 'CommandGroup.БыстрыеДействия' },
		]);
		await writeEdtSubsystemCmiOrder(subMdo, [
			{ command: 'Document.Заказ.StandardCommand.Create', value: '', place: 'NavigationPanelOrdinary' },
		]);
		await writeEdtSubsystemCmiSubsystemsOrder(subMdo, ['Subsystem.Продажи.Subsystem.Розница']);
		await writeEdtSubsystemCmiGroupsOrder(subMdo, ['NavigationPanelOrdinary', 'ActionsPanelCreate']);

		const model = await readEdtSubsystemCmi(subMdo);
		assert.equal(model.visibility.length, 1);
		assert.equal(model.visibility[0].command, 'Document.Заказ.StandardCommand.Create');
		assert.equal(model.visibility[0].roles?.length, 2);
		assert.equal(model.placement.length, 1);
		assert.equal(model.order.length, 1);
		assert.deepEqual(model.subsystemsOrder, ['Subsystem.Продажи.Subsystem.Розница']);
		assert.deepEqual(model.groupsOrder, ['NavigationPanelOrdinary', 'ActionsPanelCreate']);

		const parsedRaw = parseEdtSubsystemCmiXml(fs.readFileSync(cmiPath, 'utf8'));
		assert.equal(parsedRaw.visibility.length, 1);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('edtMdoParser, edtMdoMutator, edtMetadataTree, and edtErGraph handle full lifecycle in temp dir', () => {
	const tmp = makeTempDir('edt-lifecycle-');
	try {
		const { srcDir, configMdoPath } = createSampleEdtProject(tmp);

		const cat = addEdtMdObject(srcDir, 'CATALOG', 'Товары', { synonym: 'Товары' });
		const doc = addEdtMdObject(srcDir, 'DOCUMENT', 'Заказ', { synonym: 'Заказ' });
		const sub = addEdtMdObject(srcDir, 'SUBSYSTEM', 'Торговля', { synonym: 'Торговля' });
		const ep = addEdtMdObject(srcDir, 'EXCHANGE_PLAN', 'Обмен', { synonym: 'Обмен' });
		const http = addEdtMdObject(srcDir, 'HTTP_SERVICE', 'Api', { synonym: 'API' });
		void ep;

		addEdtMdChildNode(cat.mdoPath, 'attribute', 'Артикул', {
			synonym: 'Артикул',
			type: { types: ['String'], stringQualifiers: { length: 50, allowedLength: 'Variable' } },
		});
		addEdtMdChildNode(cat.mdoPath, 'attribute', 'Комментарий', { synonym: 'Комментарий' });
		duplicateEdtMdChildNode(cat.mdoPath, 'attribute', 'Артикул', 'АртикулДоп');
		reorderEdtMdChildNodes(cat.mdoPath, 'attribute', ['АртикулДоп', 'Комментарий', 'Артикул']);
		assert.deepEqual(listEdtChildObjectNames(cat.mdoPath, 'attribute'), ['АртикулДоп', 'Комментарий', 'Артикул']);
		renameEdtMdChildNode(cat.mdoPath, 'attribute', 'АртикулДоп', 'Штрихкод');
		deleteEdtMdChildNode(cat.mdoPath, 'attribute', 'Комментарий');
		assert.deepEqual(listEdtChildObjectNames(cat.mdoPath, 'attribute'), ['Штрихкод', 'Артикул']);

		const formCreated = addEdtObjectForm(cat.mdoPath, 'ФормаЭлемента', { synonym: 'Форма элемента' });
		assert.ok(fs.existsSync(formCreated.formXmlPath));
		const parsedCreatedForm = parseEdtFormXml(fs.readFileSync(formCreated.formXmlPath, 'utf8'));
		assert.equal(parsedCreatedForm.items?.[0]?.name, 'ФормаКоманднаяПанель');
		assert.equal(parsedCreatedForm.items?.[0]?.id, '-1');
		renameEdtObjectForm(cat.mdoPath, 'ФормаЭлемента', 'ФормаЭлементаНовая');
		assert.ok(fs.existsSync(path.join(path.dirname(cat.mdoPath), 'Forms', 'ФормаЭлементаНовая', 'Form.form')));
		deleteEdtObjectForm(cat.mdoPath, 'ФормаЭлементаНовая');
		assert.equal(fs.existsSync(path.join(path.dirname(cat.mdoPath), 'Forms', 'ФормаЭлементаНовая')), false);

		addEdtMdChildNode(doc.mdoPath, 'attribute', 'Товар', {
			synonym: 'Товар',
			type: { types: ['CatalogRef.Товары'] },
		});
		writeEdtObjectProperties(doc.mdoPath, {
			synonym: 'Заказ $& $1 клиента',
			comment: 'Тест $$',
			localStringProperties: {
				explanation: [{ key: 'ru', value: 'Пояснение заказа' }],
				objectPresentation: [{ key: 'ru', value: 'Заказ клиента (объект)' }],
			},
			document: { registerRecords: ['AccumulationRegister.Остатки'] },
			attributes: [{
				name: 'Товар',
				fillChecking: 'ShowError',
				toolTip: 'Подсказка товара',
				scalars: { fillChecking: 'DontCheck' },
			}],
		});
		writeEdtObjectProperties(sub.mdoPath, { contentRefs: ['Catalog.Товары', 'Document.Заказ'] });

		const docProps = readEdtObjectProperties(doc.mdoPath);
		assert.equal(docProps.synonym, 'Заказ $& $1 клиента');
		assert.equal(docProps.comment, 'Тест $$');
		assert.equal(docProps.scalars?.explanation, 'Пояснение заказа');
		assert.equal(docProps.scalars?.objectPresentation, 'Заказ клиента (объект)');
		assert.equal(docProps.document?.explanation, 'Пояснение заказа');
		assert.equal(docProps.document?.objectPresentation, 'Заказ клиента (объект)');
		assert.equal(docProps.localStringProperties.explanation?.[0]?.value, 'Пояснение заказа');
		assert.equal(docProps.localStringProperties.objectPresentation?.[0]?.value, 'Заказ клиента (объект)');
		assert.deepEqual(docProps.registerRecords, ['AccumulationRegister.Остатки']);
		assert.equal(docProps.attributes[0].synonym, 'Товар');
		assert.equal(docProps.attributes[0].type?.types[0], 'CatalogRef.Товары');
		assert.equal(docProps.attributes[0].fillChecking, 'ShowError');
		assert.equal(docProps.attributes[0].toolTip, 'Подсказка товара');

		const catStruct = readEdtObjectStructure(cat.mdoPath);
		assert.equal(catStruct.kind, 'catalog');
		assert.ok(catStruct.standardAttributes.includes('Description'));
		assert.equal(catStruct.standardAttributeSynonyms.Description, 'Наименование');

		const allChildren = listAllEdtChildObjects(cat.mdoPath);
		assert.deepEqual(allChildren.attribute, ['Штрихкод', 'Артикул']);

		setEdtConfigurationVersion(configMdoPath, '2.3.4.5');
		writeEdtConfigurationProperties(configMdoPath, { vendor: 'AGY' });
		const cfgProps = readEdtConfigurationProperties(configMdoPath);
		assert.equal(cfgProps.version, '2.3.4.5');
		assert.equal(cfgProps.vendor, 'AGY');

		assert.equal(readEdtHttpServiceRootUrl(http.mdoPath), 'api');
		const epMdo = path.join(srcDir, 'ExchangePlans', 'Обмен', 'Обмен.mdo');
		writeEdtExchangePlanContent(epMdo, [{ mdObject: 'Document.Заказ', autoRecord: 'Allow' }]);
		assert.deepEqual(readEdtExchangePlanContent(epMdo), [{ mdObject: 'Document.Заказ', autoRecord: 'Allow' }]);
		const subTree = buildEdtSubsystemTree(configMdoPath);
		assert.equal(subTree.length, 1);
		assert.deepEqual(subTree[0].contentRefs, ['Catalog.Товары', 'Document.Заказ']);

		const dup = duplicateEdtMdObject(srcDir, 'CATALOG', 'Товары', 'ТоварыКопия');
		assert.ok(fs.existsSync(dup.mdoPath));
		const ren = renameEdtMdObject(srcDir, 'CATALOG', 'ТоварыКопия', 'ТоварыАрхив');
		assert.ok(fs.existsSync(ren.mdoPath));
		deleteEdtMdObject(srcDir, 'CATALOG', 'ТоварыАрхив');
		assert.equal(fs.existsSync(ren.mdoPath), false);

		const cfeDir = path.join(tmp, 'cfe', 'MyExt');
		const cfe = initEmptyEdtCfe(cfeDir, { name: 'МоеРасширение', namePrefix: 'мр_' });
		assert.ok(fs.existsSync(cfe.configMdoPath));
		const extArt = addEdtExternalArtifact(tmp, 'ExternalDataProcessor', 'МояОбработка', { synonym: 'Моя обработка' });
		writeEdtExternalArtifactProperties(extArt.mdoPath, { comment: 'ExtTest' });
		const extProps = readEdtExternalArtifactProperties(extArt.mdoPath);
		assert.equal(extProps.comment, 'ExtTest');
		assert.equal(extProps.forms.length, 1);

		// Root without synonym + child with synonym & XML entity in root synonym
		const noRootSyn = addEdtMdObject(srcDir, 'CATALOG', 'БезСинонима', { synonym: '' });
		addEdtMdChildNode(noRootSyn.mdoPath, 'attribute', 'Поле1', { synonym: 'СинонимПоля' });
		addEdtMdObject(srcDir, 'CATALOG', 'Сущности', { synonym: 'A & B "Test"' });

		const tree = buildEdtProjectMetadataTree(tmp);
		assert.ok(tree.sources.some((s) => s.kind === 'main'));
		assert.ok(tree.sources.some((s) => s.kind === 'extension'));
		assert.ok(tree.sources.some((s) => s.kind === 'external'));
		const mainSrc = tree.sources.find((s) => s.kind === 'main');
		const catGroup = mainSrc?.groups.find((g) => g.id === 'catalogs');
		const noSynItem = catGroup?.items.find((i) => i.name === 'БезСинонима');
		assert.equal(noSynItem?.synonym, undefined);
		const entItem = catGroup?.items.find((i) => i.name === 'Сущности');
		assert.equal(entItem?.synonym, 'A & B "Test"');

		const er = buildEdtErGraph(tmp, { tree });
		assert.ok(er.nodeCount >= 4);
		assert.ok(er.edges.some((e) => e.sourceKey === 'Document.Заказ' && e.targetKey === 'Catalog.Товары' && e.kind === 'typeComposite'));
		assert.ok(er.edges.some((e) => e.sourceKey === 'Subsystem.Торговля' && e.targetKey === 'Document.Заказ' && e.kind === 'subsystemMembership'));
		const docNode = er.nodes.find((n) => n.key === 'Document.Заказ');
		assert.deepEqual(docNode?.subsystemKeys, ['Subsystem.Торговля']);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('DEMOAI27 real corpus benchmark: 74 Form.form files, metadata tree, ER graph, zero spawns', { skip: !HAS_DEMO }, async () => {
	const formFiles = collectFilesNamed(DEMO_CFG_SRC, 'Form.form');
	assert.ok(formFiles.length >= 70, `Expected >= 70 Form.form files, got ${formFiles.length}`);

	const timings: number[] = [];
	const totalStart = performance.now();
	for (const filePath of formFiles) {
		const t0 = performance.now();
		const dto = await parseEdtFormFile(filePath);
		const elapsed = performance.now() - t0;
		timings.push(elapsed);
		assert.ok(dto && typeof dto === 'object');
		assert.ok(Array.isArray(dto.items));
		assert.ok(Array.isArray(dto.attributes));
		assert.ok(Array.isArray(dto.commands));
	}
	const totalMs = performance.now() - totalStart;
	const sorted = [...timings].sort((a, b) => a - b);
	const medianMs = sorted[Math.floor(sorted.length / 2)];

	const isParallelNpmRun = process.env.npm_lifecycle_event === 'test:node';
	const medianCeilingMs = isParallelNpmRun ? 45 : 15;
	const totalCeilingMs = isParallelNpmRun ? 4500 : 1500;
	const treeCeilingMs = isParallelNpmRun ? 1200 : 500;

	assert.ok(medianMs < medianCeilingMs, `Median form parse ${medianMs.toFixed(2)}ms exceeded ${medianCeilingMs}ms`);
	assert.ok(totalMs < totalCeilingMs, `Total form parse ${totalMs.toFixed(2)}ms exceeded ${totalCeilingMs}ms`);

	const treeStart = performance.now();
	const tree = buildEdtProjectMetadataTree(DEMO_ROOT);
	const treeMs = performance.now() - treeStart;
	assert.ok(treeMs < treeCeilingMs, `Metadata tree build ${treeMs.toFixed(2)}ms exceeded ${treeCeilingMs}ms`);
	assert.ok(tree.sources.some((s) => s.kind === 'main'));
	assert.ok(tree.sources.some((s) => s.kind === 'extension'));

	const erStart = performance.now();
	const er = buildEdtErGraph(DEMO_ROOT, { tree });
	const erMs = performance.now() - erStart;
	assert.ok(er.nodeCount > 20, `Expected > 20 ER nodes, got ${er.nodeCount}`);
	assert.ok(er.edgeCount > 20, `Expected > 20 ER edges, got ${er.edgeCount}`);

	const catStruct = readEdtObjectStructure(path.join(DEMO_CFG_SRC, 'Catalogs', 'Товары', 'Товары.mdo'));
	assert.equal(catStruct.internalName, 'Товары');
	const docProps = readEdtObjectProperties(path.join(DEMO_CFG_SRC, 'Documents', 'Заказ', 'Заказ.mdo'));
	assert.equal(docProps.kind, 'document');
	assert.ok(docProps.tabularSections.length > 0);
	const httpRoot = readEdtHttpServiceRootUrl(path.join(DEMO_CFG_SRC, 'HTTPServices', 'Товары', 'Товары.mdo'));
	assert.ok(httpRoot.length > 0);

	console.log(
		`[M1 DEMOAI27 Benchmark] forms=${formFiles.length}, median=${medianMs.toFixed(2)}ms, total=${totalMs.toFixed(2)}ms, tree=${treeMs.toFixed(2)}ms, er=${erMs.toFixed(2)}ms (nodes=${er.nodeCount}, edges=${er.edgeCount})`,
	);
});

test('edtMdoParser and edtMdoMutator handle <forms> and <templates> preserving uuid, <help>, and omitted defaults', () => {
	const tmp = makeTempDir('edt-forms-templates-');
	try {
		const { srcDir } = createSampleEdtProject(tmp);
		const catDir = path.join(srcDir, 'Catalogs', 'Номенклатура');
		fs.mkdirSync(catDir, { recursive: true });
		const mdoPath = path.join(catDir, 'Номенклатура.mdo');
		const form1Uuid = 'aaaaaaaa-1111-2222-3333-444444444441';
		const form2Uuid = 'aaaaaaaa-1111-2222-3333-444444444442';
		const tpl1Uuid = 'bbbbbbbb-1111-2222-3333-444444444441';
		const tpl2Uuid = 'bbbbbbbb-1111-2222-3333-444444444442';

		fs.writeFileSync(
			mdoPath,
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cccccccc-1111-2222-3333-444444444441">`,
				`  <name>Номенклатура</name>`,
				`  <synonym>`,
				`    <key>ru</key>`,
				`    <value>Номенклатура</value>`,
				`  </synonym>`,
				`  <forms uuid="${form1Uuid}">`,
				`    <name>ФормаЭлемента</name>`,
				`    <synonym>`,
				`      <key>ru</key>`,
				`      <value>Форма элемента</value>`,
				`    </synonym>`,
				`    <objectBelonging>Adopted</objectBelonging>`,
				`    <includeHelpInContents>true</includeHelpInContents>`,
				`    <help>`,
				`      <pages>`,
				`        <lang>ru</lang>`,
				`      </pages>`,
				`    </help>`,
				`    <usePurposes>PersonalComputer</usePurposes>`,
				`    <usePurposes>MobileDevice</usePurposes>`,
				`    <extendedPresentation>`,
				`      <key>ru</key>`,
				`      <value>Карточка товара</value>`,
				`    </extendedPresentation>`,
				`    <explanation>`,
				`      <key>ru</key>`,
				`      <value>Подробное пояснение</value>`,
				`    </explanation>`,
				`  </forms>`,
				`  <forms uuid="${form2Uuid}">`,
				`    <name>ФормаСписка</name>`,
				`    <synonym>`,
				`      <key>ru</key>`,
				`      <value>Форма списка</value>`,
				`    </synonym>`,
				`  </forms>`,
				`  <templates uuid="${tpl1Uuid}">`,
				`    <name>Этикетка</name>`,
				`    <synonym>`,
				`      <key>ru</key>`,
				`      <value>Этикетка</value>`,
				`    </synonym>`,
				`  </templates>`,
				`  <templates uuid="${tpl2Uuid}">`,
				`    <name>МакетHTML</name>`,
				`    <synonym>`,
				`      <key>ru</key>`,
				`      <value>Макет HTML</value>`,
				`    </synonym>`,
				`    <templateType>HTMLDocument</templateType>`,
				`  </templates>`,
				`</mdclass:Catalog>`,
				``,
			].join('\n'),
			'utf8',
		);

		const props = readEdtObjectProperties(mdoPath);
		assert.equal(props.forms.length, 2);
		assert.equal(props.forms[0].name, 'ФормаЭлемента');
		assert.equal(props.forms[0].synonym, 'Форма элемента');
		assert.equal(props.forms[0].objectBelonging, 'Adopted');
		assert.equal(props.forms[0].formType, 'Managed');
		assert.equal(props.forms[0].usePurposes, 'PersonalComputer, MobileDevice');
		assert.equal(props.forms[0].scalars?.usePurposes, 'PersonalComputer, MobileDevice');
		assert.equal(props.forms[0].includeHelpInContents, true);
		assert.equal(props.forms[0].extendedPresentation, 'Карточка товара');
		assert.equal(props.forms[0].explanation, 'Подробное пояснение');
		assert.equal(props.forms[0].localStringProperties?.extendedPresentation?.[0]?.value, 'Карточка товара');
		assert.equal(props.forms[0].localStringProperties?.explanation?.[0]?.value, 'Подробное пояснение');

		assert.equal(props.forms[1].name, 'ФормаСписка');
		assert.equal(props.forms[1].formType, 'Managed');
		assert.equal(props.forms[1].usePurposes, '');
		assert.equal(props.forms[1].includeHelpInContents, undefined);

		assert.equal(props.templates.length, 2);
		assert.equal(props.templates[0].name, 'Этикетка');
		assert.equal(props.templates[0].templateType, 'SpreadsheetDocument');
		assert.equal(props.templates[1].name, 'МакетHTML');
		assert.equal(props.templates[1].templateType, 'HTMLDocument');

		writeEdtObjectProperties(mdoPath, {
			forms: [
				{
					name: 'ФормаЭлемента',
					synonym: 'Форма карточки',
					comment: 'Комментарий формы',
					formType: 'Managed',
					usePurposes: 'PersonalComputer',
					includeHelpInContents: false,
					extendedPresentation: 'Новое представление',
					explanation: '',
					localStringProperties: {
						extendedPresentation: [{ key: 'ru', value: 'Старое представление' }],
						explanation: [{ key: 'ru', value: 'Старое пояснение' }],
					},
				},
			],
			templates: [
				{
					name: 'Этикетка',
					synonym: 'Ценник',
					templateType: 'SpreadsheetDocument',
				},
				{
					name: 'МакетHTML',
					templateType: 'DataCompositionSchema',
				},
			],
		});

		const updatedXml = fs.readFileSync(mdoPath, 'utf8');
		assert.ok(updatedXml.includes(`<forms uuid="${form1Uuid}">`));
		assert.ok(updatedXml.includes(`<forms uuid="${form2Uuid}">`));
		assert.ok(updatedXml.includes(`<templates uuid="${tpl1Uuid}">`));
		assert.ok(updatedXml.includes(`<templates uuid="${tpl2Uuid}">`));
		assert.ok(updatedXml.includes('<help>\n      <pages>\n        <lang>ru</lang>\n      </pages>\n    </help>'));
		assert.ok(!updatedXml.includes('<formType>Managed</formType>'), 'default Managed must not be injected when omitted');
		assert.ok(!updatedXml.includes('<templateType>SpreadsheetDocument</templateType>'), 'default SpreadsheetDocument must not be injected when omitted');
		assert.ok(!updatedXml.includes('Старое представление'));
		assert.ok(!updatedXml.includes('<explanation>'), 'empty explanation must be removed cleanly');
		assert.ok(!updatedXml.includes('<usePurposes>MobileDevice</usePurposes>'));

		const afterProps = readEdtObjectProperties(mdoPath);
		assert.equal(afterProps.forms[0].synonym, 'Форма карточки');
		assert.equal(afterProps.forms[0].comment, 'Комментарий формы');
		assert.equal(afterProps.forms[0].usePurposes, 'PersonalComputer');
		assert.equal(afterProps.forms[0].includeHelpInContents, false);
		assert.equal(afterProps.forms[0].extendedPresentation, 'Новое представление');
		assert.equal(afterProps.forms[0].explanation, '');
		assert.equal(afterProps.forms[0].objectBelonging, 'Adopted');
		assert.equal(afterProps.templates[0].synonym, 'Ценник');
		assert.equal(afterProps.templates[0].templateType, 'SpreadsheetDocument');
		assert.equal(afterProps.templates[1].templateType, 'DataCompositionSchema');

		// Clearing all usePurposes removes all <usePurposes> tags
		writeEdtObjectProperties(mdoPath, {
			forms: [{ name: 'ФормаЭлемента', usePurposes: '' }],
		});
		const clearedXml = fs.readFileSync(mdoPath, 'utf8');
		assert.ok(!clearedXml.includes('<usePurposes>'));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

function loadPropertiesPanelAdapterForNode(): {
	readEdtObjectPropertiesAdapted: (mdoPath: string) => Promise<Record<string, unknown>>;
	writeEdtObjectPropertiesAdapted: (mdoPath: string, uiDto: Record<string, unknown>) => Promise<void>;
} {
	const Module = require('node:module') as {
		_load: (request: string, parent: unknown, isMain: boolean) => unknown;
	};
	const originalLoad = Module._load;
	const vscodeStub = {
		EventEmitter: class {
			event = () => ({ dispose: () => undefined });
			fire(): void {}
			dispose(): void {}
		},
		Uri: {
			file: (fsPath: string) => ({ fsPath, toString: () => fsPath }),
			joinPath: (...parts: unknown[]) => ({ fsPath: parts.join('/'), toString: () => parts.join('/') }),
		},
		workspace: {
			getConfiguration: () => ({ get: (_k: string, def: unknown) => def }),
			onDidChangeConfiguration: () => ({ dispose: () => undefined }),
			createFileSystemWatcher: () => ({
				onDidChange: () => ({ dispose: () => undefined }),
				onDidCreate: () => ({ dispose: () => undefined }),
				onDidDelete: () => ({ dispose: () => undefined }),
				dispose: () => undefined,
			}),
			workspaceFolders: [],
		},
		window: {
			createOutputChannel: () => ({
				error: () => undefined,
				warn: () => undefined,
				info: () => undefined,
				debug: () => undefined,
				trace: () => undefined,
				show: () => undefined,
				dispose: () => undefined,
			}),
			showWarningMessage: async () => undefined,
			showInformationMessage: async () => undefined,
			showErrorMessage: async () => undefined,
		},
		commands: {
			executeCommand: async () => undefined,
			getCommands: async () => [],
		},
		RelativePattern: class {
			constructor(public base: unknown, public pattern: string) {}
		},
		ViewColumn: { Beside: -2, Active: -1, One: 1 },
		ConfigurationTarget: { Global: 1, Workspace: 2 },
	};
	Module._load = function (request: string, parent: unknown, isMain: boolean): unknown {
		if (request === 'vscode') {
			return vscodeStub;
		}
		return originalLoad.call(this, request, parent, isMain);
	};
	try {
		return require('../../features/metadata/metadataObjectPropertiesPanel') as {
			readEdtObjectPropertiesAdapted: (mdoPath: string) => Promise<Record<string, unknown>>;
			writeEdtObjectPropertiesAdapted: (mdoPath: string, uiDto: Record<string, unknown>) => Promise<void>;
		};
	} finally {
		Module._load = originalLoad;
	}
}

test('Gate 2 Regression: multi-language <forms> LocalString entries survive adapted roundtrip', async () => {
	const tmp = makeTempDir('edt-forms-multilang-');
	try {
		const { srcDir } = createSampleEdtProject(tmp);
		const catDir = path.join(srcDir, 'Catalogs', 'Товары');
		fs.mkdirSync(catDir, { recursive: true });
		const mdoPath = path.join(catDir, 'Товары.mdo');

		fs.writeFileSync(
			mdoPath,
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="dddddddd-1111-2222-3333-444444444441">`,
				`  <name>Товары</name>`,
				`  <forms uuid="eeeeeeee-1111-2222-3333-444444444441">`,
				`    <name>ФормаЭлемента</name>`,
				`    <synonym>`,
				`      <key>ru</key>`,
				`      <value>Форма элемента</value>`,
				`    </synonym>`,
				`    <synonym>`,
				`      <key>en</key>`,
				`      <value>Item form</value>`,
				`    </synonym>`,
				`    <extendedPresentation>`,
				`      <key>ru</key>`,
				`      <value>Расширенное</value>`,
				`    </extendedPresentation>`,
				`    <extendedPresentation>`,
				`      <key>en</key>`,
				`      <value>Extended item</value>`,
				`    </extendedPresentation>`,
				`    <explanation>`,
				`      <key>en</key>`,
				`      <value>English explanation only</value>`,
				`    </explanation>`,
				`  </forms>`,
				`</mdclass:Catalog>`,
				``,
			].join('\n'),
			'utf8',
		);

		const adapter = loadPropertiesPanelAdapterForNode();

		// 1. Edit unrelated property (comment) only via adapted roundtrip
		const uiDto1 = await adapter.readEdtObjectPropertiesAdapted(mdoPath);
		const edited1 = applyChildNodeEdits(uiDto1, 'forms', 'ФормаЭлемента', { comment: 'Только комментарий' });
		assert.ok(edited1);
		await adapter.writeEdtObjectPropertiesAdapted(mdoPath, edited1);

		const rawAfterComment = readEdtObjectProperties(mdoPath);
		assert.equal(rawAfterComment.forms[0].comment, 'Только комментарий');
		assert.deepEqual(rawAfterComment.forms[0].localStringProperties?.synonym, [
			{ key: 'ru', value: 'Форма элемента' },
			{ key: 'en', value: 'Item form' },
		]);
		assert.deepEqual(rawAfterComment.forms[0].localStringProperties?.extendedPresentation, [
			{ key: 'ru', value: 'Расширенное' },
			{ key: 'en', value: 'Extended item' },
		]);
		assert.deepEqual(rawAfterComment.forms[0].localStringProperties?.explanation, [
			{ key: 'en', value: 'English explanation only' },
		]);

		// 2. Edit ru text via adapted roundtrip and verify en entries remain intact
		const uiDto2 = await adapter.readEdtObjectPropertiesAdapted(mdoPath);
		const edited2 = applyChildNodeEdits(uiDto2, 'forms', 'ФормаЭлемента', {
			synonym: 'Форма карточки',
			extendedPresentation: 'Карточка',
			explanation: 'Пояснение на русском',
		});
		assert.ok(edited2);
		await adapter.writeEdtObjectPropertiesAdapted(mdoPath, edited2);

		const rawAfterRuEdit = readEdtObjectProperties(mdoPath);
		assert.deepEqual(rawAfterRuEdit.forms[0].localStringProperties?.synonym, [
			{ key: 'ru', value: 'Форма карточки' },
			{ key: 'en', value: 'Item form' },
		]);
		assert.deepEqual(rawAfterRuEdit.forms[0].localStringProperties?.extendedPresentation, [
			{ key: 'ru', value: 'Карточка' },
			{ key: 'en', value: 'Extended item' },
		]);
		assert.deepEqual(rawAfterRuEdit.forms[0].localStringProperties?.explanation, [
			{ key: 'en', value: 'English explanation only' },
			{ key: 'ru', value: 'Пояснение на русском' },
		]);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('Gate 2 Regression: updating Ordinary formType back to MANAGED writes Managed without injecting into sibling form', async () => {
	const tmp = makeTempDir('edt-forms-ordinary-to-managed-');
	try {
		const { srcDir } = createSampleEdtProject(tmp);
		const catDir = path.join(srcDir, 'Catalogs', 'Номенклатура');
		fs.mkdirSync(catDir, { recursive: true });
		const mdoPath = path.join(catDir, 'Номенклатура.mdo');

		fs.writeFileSync(
			mdoPath,
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="dddddddd-1111-2222-3333-444444444442">`,
				`  <name>Номенклатура</name>`,
				`  <forms uuid="eeeeeeee-1111-2222-3333-444444444442">`,
				`    <name>ОбычнаяФорма</name>`,
				`    <formType>Ordinary</formType>`,
				`  </forms>`,
				`  <forms uuid="eeeeeeee-1111-2222-3333-444444444443">`,
				`    <name>УправляемаяПоУмолчанию</name>`,
				`  </forms>`,
				`</mdclass:Catalog>`,
				``,
			].join('\n'),
			'utf8',
		);

		const adapter = loadPropertiesPanelAdapterForNode();
		const uiDto = await adapter.readEdtObjectPropertiesAdapted(mdoPath);
		const edited = applyChildNodeEdits(uiDto, 'forms', 'ОбычнаяФорма', { formType: 'MANAGED' });
		assert.ok(edited);
		await adapter.writeEdtObjectPropertiesAdapted(mdoPath, edited);

		const updatedXml = fs.readFileSync(mdoPath, 'utf8');
		const blocks = updatedXml.match(/<forms\b[\s\S]*?<\/forms>/g) ?? [];
		assert.equal(blocks.length, 2);
		assert.ok(blocks[0].includes('<formType>Managed</formType>'));
		assert.ok(!blocks[1].includes('<formType>'), 'sibling form without <formType> must not get <formType>Managed</formType>');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
