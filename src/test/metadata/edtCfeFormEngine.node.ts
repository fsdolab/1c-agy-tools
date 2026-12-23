/**
 * Node-тесты движка CFE-форм 1C:EDT (`edtCfeFormEngine.ts`).
 *
 * Покрывают:
 * 1) Точное определение CFE-форм на реальном корпусе `DEMOAI27/cfe/vt`, `DEMOAI27/cfe/kol`
 *    и негативный тест на собственные формы расширения `DEMOAI27/cfe/agy` (`аги_ПанельФронтШлюза`);
 * 2) Разрешение базовой формы (`BaseForm/Form.form` и родительской конфигурации `cfg/src`);
 * 3) Diff-движок по `items`, `attributes`, `commands`, `parameters`, `events` (включая отсутствие ложного
 *    `adopted-modified` для обычного `<action xsi:type="form:FormCommandHandlerContainer">`);
 * 4) Мутации `borrowEntity`, `resetEntity`, `unadoptEntity` на копиях в `os.tmpdir()`
 *    (без невалидного `<objectBelonging>Adopted</objectBelonging>` внутри `<items>`);
 * 5) Атомарную round-trip синхронизацию `<callType>` (`Before` | `After` | `Override` | `ChangeAndValidate`)
 *    в `Form.form` и `&Перед`/`&После`/`&Вместо`/`&ИзменениеИКонтроль` в `Module.bsl`.
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	borrowEntity,
	computeCfeFormDiff,
	detectCfeExtensionForm,
	eventDiffKey,
	isFormAdoptedInMdoXml,
	resetEntity,
	resolveCfeBaseFormPath,
	setCallType,
	unadoptEntity,
} from '../../features/extensions/edtCfeFormEngine';
import { validateEdtForm } from '../../features/metadata/edtFormValidator';

async function findDemoAi27Root(): Promise<string | undefined> {
	const envRoot = process.env.DEMOAI27_ROOT?.trim();
	const candidates = [
		...(envRoot ? [path.resolve(envRoot)] : []),
		path.resolve('d:/DEV/EDT/DEMOAI27'),
		path.resolve(process.cwd(), 'DEMOAI27'),
		path.resolve(process.cwd(), '..', 'DEMOAI27'),
		path.resolve(process.cwd(), '..', '..', 'DEMOAI27'),
	];
	for (const candidate of candidates) {
		try {
			const stat = await fs.stat(path.join(candidate, 'cfe', 'vt', 'DEMOAI27.ВесТоваров'));
			if (stat.isDirectory()) {
				return candidate;
			}
		} catch {
			// пробуем следующий
		}
	}
	return undefined;
}

async function copyDirRecursive(srcDir: string, dstDir: string): Promise<void> {
	await fs.mkdir(dstDir, { recursive: true });
	const entries = await fs.readdir(srcDir, { withFileTypes: true });
	for (const entry of entries) {
		const srcPath = path.join(srcDir, entry.name);
		const dstPath = path.join(dstDir, entry.name);
		if (entry.isDirectory()) {
			await copyDirRecursive(srcPath, dstPath);
		} else {
			await fs.copyFile(srcPath, dstPath);
		}
	}
}

test('detectCfeExtensionForm: реальный корпус vt, kol и негативный тест на собственные формы agy', async () => {
	const demoRoot = await findDemoAi27Root();
	if (!demoRoot) {
		return;
	}

	// 1. DEMOAI27/cfe/vt: Товары/ФормаЭлемента и РасходТовара/ОформлениеДоставки
	const vtItemForm = path.join(
		demoRoot,
		'cfe',
		'vt',
		'DEMOAI27.ВесТоваров',
		'src',
		'Catalogs',
		'Товары',
		'Forms',
		'ФормаЭлемента',
		'Form.form'
	);
	const vtItemRes = await detectCfeExtensionForm(vtItemForm);
	assert.equal(vtItemRes.isExtensionForm, true);
	assert.equal(vtItemRes.objectBelonging, 'Adopted');
	assert.equal(vtItemRes.detectionReason, 'baseFormFile');
	assert.equal(vtItemRes.baseFormSource, 'BaseForm');
	assert.ok(vtItemRes.baseFormPath?.endsWith(path.join('BaseForm', 'Form.form')));
	assert.equal(vtItemRes.extensionInfo?.name, 'ВесТоваров');
	assert.equal(vtItemRes.extensionInfo?.prefix, 'ВТ_');
	assert.equal(vtItemRes.extensionInfo?.purpose, 'Customization');

	const vtDeliveryForm = path.join(
		demoRoot,
		'cfe',
		'vt',
		'DEMOAI27.ВесТоваров',
		'src',
		'Documents',
		'РасходТовара',
		'Forms',
		'ОформлениеДоставки',
		'Form.form'
	);
	const vtDeliveryRes = await detectCfeExtensionForm(vtDeliveryForm);
	assert.equal(vtDeliveryRes.isExtensionForm, true);
	assert.equal(vtDeliveryRes.objectBelonging, 'Adopted');

	// 2. DEMOAI27/cfe/kol: РасходТовара/ОформлениеДоставки
	const kolDeliveryForm = path.join(
		demoRoot,
		'cfe',
		'kol',
		'DEMOAI27.Колонтитулы',
		'src',
		'Documents',
		'РасходТовара',
		'Forms',
		'ОформлениеДоставки',
		'Form.form'
	);
	const kolRes = await detectCfeExtensionForm(kolDeliveryForm);
	assert.equal(kolRes.isExtensionForm, true);
	assert.equal(kolRes.objectBelonging, 'Adopted');
	assert.equal(kolRes.extensionInfo?.name, 'Колонтитулы');
	assert.equal(kolRes.extensionInfo?.prefix, 'КОЛ_');
	assert.equal(kolRes.extensionInfo?.purpose, 'AddOn');

	// 3. НЕГАТИВНЫЙ ТЕСТ: собственные формы расширения DEMOAI27/cfe/agy НЕ должны определяться как заимствованные!
	const agyPanelForm = path.join(
		demoRoot,
		'cfe',
		'agy',
		'DEMOAI27.AGY_КоннекторДанных',
		'src',
		'DataProcessors',
		'аги_ПанельФронтШлюза',
		'Forms',
		'Форма',
		'Form.form'
	);
	const agyPanelRes = await detectCfeExtensionForm(agyPanelForm);
	assert.equal(agyPanelRes.isExtensionForm, false);
	assert.equal(agyPanelRes.objectBelonging, 'Own');
	assert.equal(agyPanelRes.baseFormPath, undefined);
	assert.equal(agyPanelRes.extensionInfo?.name, 'AGY_КоннекторДанных');
	assert.equal(agyPanelRes.extensionInfo?.prefix, 'аги_');
	assert.equal(agyPanelRes.extensionInfo?.purpose, 'AddOn');

	const agyRegForm = path.join(
		demoRoot,
		'cfe',
		'agy',
		'DEMOAI27.AGY_КоннекторДанных',
		'src',
		'InformationRegisters',
		'аги_НастройкиФронтШлюза',
		'Forms',
		'ФормаЗаписи',
		'Form.form'
	);
	const agyRegRes = await detectCfeExtensionForm(agyRegForm);
	assert.equal(agyRegRes.isExtensionForm, false);
	assert.equal(agyRegRes.objectBelonging, 'Own');

	const agyCommonForm = path.join(
		demoRoot,
		'cfe',
		'agy',
		'DEMOAI27.AGY_КоннекторДанных',
		'src',
		'CommonForms',
		'аги_ОбщаяФорма1',
		'Form.form'
	);
	const agyCommonRes = await detectCfeExtensionForm(agyCommonForm);
	assert.equal(agyCommonRes.isExtensionForm, false);
	assert.equal(agyCommonRes.objectBelonging, 'Own');
});

test('detectCfeExtensionForm и resolveCfeBaseFormPath: .mdo-детекция, <baseForm>, родительский cfg и собственная форма в заимствованном объекте', async () => {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cfe-detect-'));
	try {
		// Родительская конфигурация cfg/src
		const cfgFormPath = path.join(
			tmpRoot,
			'cfg',
			'src',
			'Catalogs',
			'Товары',
			'Forms',
			'ФормаЭлемента',
			'Form.form'
		);
		await fs.mkdir(path.dirname(cfgFormPath), { recursive: true });
		await fs.writeFile(cfgFormPath, '<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>', 'utf8');
		const cfgMdoPath = path.join(tmpRoot, 'cfg', 'src', 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(cfgMdoPath), { recursive: true });
		await fs.writeFile(
			cfgMdoPath,
			'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Основная</name></mdclass:Configuration>',
			'utf8'
		);

		// Расширение без BaseForm/Form.form, но с objectBelonging=Adopted в .mdo для ФормаЭлемента
		// и собственной формой ВТ_ФормаВыбора внутри того же заимствованного справочника Товары
		const extSrc = path.join(tmpRoot, 'cfe', 'ext1', 'src');
		const extCfgMdo = path.join(extSrc, 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(extCfgMdo), { recursive: true });
		await fs.writeFile(
			extCfgMdo,
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">
  <name>ТестРасширение</name>
  <namePrefix>ТСТ_</namePrefix>
  <configurationExtensionPurpose>Customization</configurationExtensionPurpose>
</mdclass:Configuration>`,
			'utf8'
		);

		const objMdoPath = path.join(extSrc, 'Catalogs', 'Товары', 'Товары.mdo');
		await fs.mkdir(path.dirname(objMdoPath), { recursive: true });
		const objMdoXml = `<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" xmlns:mdclassExtension="http://g5.1c.ru/v8/dt/metadata/mdclass/extension" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <name>Товары</name>
  <objectBelonging>Adopted</objectBelonging>
  <forms>
    <name>ФормаЭлемента</name>
    <objectBelonging>Adopted</objectBelonging>
  </forms>
  <forms>
    <name>ТСТ_ФормаВыбора</name>
  </forms>
</mdclass:Catalog>`;
		await fs.writeFile(objMdoPath, objMdoXml, 'utf8');

		assert.equal(isFormAdoptedInMdoXml(objMdoXml, 'ФормаЭлемента', 'Catalog'), true);
		assert.equal(isFormAdoptedInMdoXml(objMdoXml, 'ТСТ_ФормаВыбора', 'Catalog'), false);

		const adoptedFormPath = path.join(extSrc, 'Catalogs', 'Товары', 'Forms', 'ФормаЭлемента', 'Form.form');
		await fs.mkdir(path.dirname(adoptedFormPath), { recursive: true });
		await fs.writeFile(adoptedFormPath, '<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>', 'utf8');

		const ownFormPath = path.join(extSrc, 'Catalogs', 'Товары', 'Forms', 'ТСТ_ФормаВыбора', 'Form.form');
		await fs.mkdir(path.dirname(ownFormPath), { recursive: true });
		await fs.writeFile(ownFormPath, '<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"/>', 'utf8');

		const detectedAdopted = await detectCfeExtensionForm(adoptedFormPath, {
			workspaceRoots: [tmpRoot],
		});
		assert.equal(detectedAdopted.isExtensionForm, true);
		assert.equal(detectedAdopted.detectionReason, 'mdoFormAdopted');
		assert.equal(detectedAdopted.baseFormSource, 'ParentConfig');
		assert.equal(detectedAdopted.baseFormPath, cfgFormPath);

		const detectedOwn = await detectCfeExtensionForm(ownFormPath, {
			workspaceRoots: [tmpRoot],
		});
		assert.equal(detectedOwn.isExtensionForm, false);
		assert.equal(detectedOwn.objectBelonging, 'Own');

		// Вариант с явным <baseForm> в XML даже без .mdo
		const tagOnlyForm = path.join(tmpRoot, 'tagOnly', 'Form.form');
		await fs.mkdir(path.dirname(tagOnlyForm), { recursive: true });
		await fs.writeFile(
			tagOnlyForm,
			'<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"><baseForm/></form:Form>',
			'utf8'
		);
		const detectedTag = await detectCfeExtensionForm(tagOnlyForm);
		assert.equal(detectedTag.isExtensionForm, true);
		assert.equal(detectedTag.detectionReason, 'baseFormXmlTag');
		assert.deepEqual(await resolveCfeBaseFormPath(tagOnlyForm), {});
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});

test('computeCfeFormDiff: реальные формы vt (Товары/ФормаЭлемента и РасходТовара/ОформлениеДоставки)', async () => {
	const demoRoot = await findDemoAi27Root();
	if (!demoRoot) {
		return;
	}

	const vtItemDir = path.join(
		demoRoot,
		'cfe',
		'vt',
		'DEMOAI27.ВесТоваров',
		'src',
		'Catalogs',
		'Товары',
		'Forms',
		'ФормаЭлемента'
	);
	const extItemXml = await fs.readFile(path.join(vtItemDir, 'Form.form'), 'utf8');
	const baseItemXml = await fs.readFile(path.join(vtItemDir, 'BaseForm', 'Form.form'), 'utf8');

	const itemDiff = computeCfeFormDiff(extItemXml, baseItemXml, { namePrefix: 'ВТ_' });
	assert.equal(itemDiff.items['ВТ_Вес']?.cfeState, 'extension-own');
	assert.equal(itemDiff.items['Родитель']?.cfeState, 'adopted-unchanged');
	assert.equal(itemDiff.items['Код']?.cfeState, 'adopted-unchanged');
	assert.equal(itemDiff.items['Наименование']?.cfeState, 'adopted-unchanged');
	assert.ok(itemDiff.counters.own >= 1);
	assert.ok(itemDiff.counters.adopted >= 5);

	const vtDeliveryDir = path.join(
		demoRoot,
		'cfe',
		'vt',
		'DEMOAI27.ВесТоваров',
		'src',
		'Documents',
		'РасходТовара',
		'Forms',
		'ОформлениеДоставки'
	);
	const extDelivXml = await fs.readFile(path.join(vtDeliveryDir, 'Form.form'), 'utf8');
	const baseDelivXml = await fs.readFile(path.join(vtDeliveryDir, 'BaseForm', 'Form.form'), 'utf8');

	const delivDiff = computeCfeFormDiff(extDelivXml, baseDelivXml, { namePrefix: 'ВТ_' });
	const overrideKey = eventDiffKey('Form', 'OnCreateAtServer', 'ВТ_ПриСозданииНаСервереВместо');
	const afterKey = eventDiffKey('Form', 'OnCreateAtServer', 'ВТ_ПриСозданииНаСервереПосле');
	assert.equal(delivDiff.events[overrideKey]?.cfeState, 'adopted-modified');
	assert.equal(delivDiff.events[overrideKey]?.callType, 'Override');
	assert.equal(delivDiff.events[afterKey]?.cfeState, 'adopted-modified');
	assert.equal(delivDiff.events[afterKey]?.callType, 'After');
	assert.equal(delivDiff.items['ТабличныйДокумент']?.cfeState, 'adopted-unchanged');
	assert.equal(delivDiff.attributes['ТабличныйДокумент']?.cfeState, 'adopted-unchanged');
});

test('computeCfeFormDiff: items, attributes, commands (FormCommandHandlerContainer без callType не ложно-modified), parameters, events и fallback без BaseForm', () => {
	const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>Поле1</name>
    <id>1</id>
    <visible>true</visible>
    <dataPath xsi:type="form:DataPath"><segments>Объект.Поле1</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>Поле2</name>
    <id>2</id>
    <visible>true</visible>
    <dataPath xsi:type="form:DataPath"><segments>Объект.Поле2</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>ПолеБазовоеТолько</name>
    <id>3</id>
    <visible>true</visible>
    <dataPath xsi:type="form:DataPath"><segments>Объект.ПолеБазовоеТолько</segments></dataPath>
    <type>InputField</type>
  </items>
  <handlers>
    <event>OnOpen</event>
    <name>ПриОткрытии</name>
  </handlers>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>CatalogObject.Товары</types></valueType>
    <main>true</main>
  </attributes>
  <attributes>
    <name>БазовыйРеквизит</name>
    <id>2</id>
    <valueType><types>String</types></valueType>
  </attributes>
  <formCommands>
    <name>КомандаНеизменная</name>
    <id>1</id>
    <title><key>ru</key><value>Команда 1</value></title>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>КомандаНеизменнаяОбработчик</name>
      </handler>
    </action>
  </formCommands>
  <formCommands>
    <name>КомандаПерехваченная</name>
    <id>2</id>
    <title><key>ru</key><value>Команда 2</value></title>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>КомандаПерехваченнаяОбработчик</name>
      </handler>
    </action>
  </formCommands>
  <formCommands>
    <name>КомандаБазоваяТолько</name>
    <id>3</id>
    <title><key>ru</key><value>Только база</value></title>
  </formCommands>
  <parameters>
    <name>ПараметрБазовый</name>
    <valueType><types>String</types></valueType>
  </parameters>
  <parameters>
    <name>ПараметрНезаимствованный</name>
    <valueType><types>Number</types></valueType>
  </parameters>
</form:Form>`;

	const extXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>Поле2</name>
    <id>2</id>
    <visible>false</visible>
    <dataPath xsi:type="form:DataPath"><segments>Объект.Поле2</segments></dataPath>
    <type>InputField</type>
    <userChangedProperties><key>visible</key><value>true</value></userChangedProperties>
  </items>
  <items xsi:type="form:FormField">
    <name>Поле1</name>
    <id>1</id>
    <visible>true</visible>
    <dataPath xsi:type="form:DataPath"><segments>Объект.Поле1</segments></dataPath>
    <type>InputField</type>
  </items>
  <items xsi:type="form:FormField">
    <name>Расш_ПолеСвое</name>
    <id>1000001</id>
    <visible>true</visible>
    <dataPath xsi:type="form:DataPath"><segments>Расш_Реквизит</segments></dataPath>
    <type>InputField</type>
  </items>
  <handlers>
    <event>OnOpen</event>
    <name>ПриОткрытии</name>
  </handlers>
  <handlers xsi:type="form:EventHandlerExtension">
    <event>OnCreateAtServer</event>
    <name>Расш_ПриСозданииНаСервереПосле</name>
    <callType>After</callType>
  </handlers>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>CatalogObject.Товары</types></valueType>
    <main>true</main>
  </attributes>
  <attributes>
    <name>Расш_Реквизит</name>
    <id>1000001</id>
    <valueType><types>String</types></valueType>
  </attributes>
  <formCommands>
    <name>КомандаНеизменная</name>
    <id>1</id>
    <title><key>ru</key><value>Команда 1</value></title>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>КомандаНеизменнаяОбработчик</name>
      </handler>
    </action>
  </formCommands>
  <formCommands>
    <name>КомандаПерехваченная</name>
    <id>2</id>
    <title><key>ru</key><value>Команда 2</value></title>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>Расш_КомандаПерехваченная</name>
        <callType>Before</callType>
      </handler>
    </action>
  </formCommands>
  <formCommands>
    <name>Расш_СвояКоманда</name>
    <id>1000001</id>
    <title><key>ru</key><value>Своя</value></title>
  </formCommands>
  <parameters>
    <name>ПараметрБазовый</name>
    <valueType><types>Boolean</types></valueType>
  </parameters>
  <parameters>
    <name>Расш_Параметр</name>
    <valueType><types>Date</types></valueType>
  </parameters>
</form:Form>`;

	const diff = computeCfeFormDiff(extXml, baseXml, { namePrefix: 'Расш_' });

	// Items
	assert.equal(diff.items['Поле2'].cfeState, 'adopted-modified');
	assert.ok(diff.items['Поле2'].changedProperties?.includes('visible'));
	assert.ok(diff.items['Поле2'].changedProperties?.includes('order'));
	assert.equal(diff.items['Поле1'].cfeState, 'adopted-modified'); // order relative to Поле2
	assert.equal(diff.items['Расш_ПолеСвое'].cfeState, 'extension-own');
	assert.equal(diff.items['ПолеБазовоеТолько'].cfeState, 'base-unadopted');
	assert.deepEqual(
		diff.baseOnlyItems.map((i) => i.name),
		['ПолеБазовоеТолько']
	);

	// Attributes
	assert.equal(diff.attributes['Объект'].cfeState, 'adopted-unchanged');
	assert.equal(diff.attributes['Расш_Реквизит'].cfeState, 'extension-own');
	assert.equal(diff.attributes['БазовыйРеквизит'].cfeState, 'base-unadopted');

	// Commands: КомандаНеизменная с обычным FormCommandHandlerContainer (без callType) обязана быть adopted-unchanged!
	assert.equal(diff.commands['КомандаНеизменная'].cfeState, 'adopted-unchanged');
	assert.equal(diff.commands['КомандаПерехваченная'].cfeState, 'adopted-modified');
	assert.equal(diff.commands['КомандаПерехваченная'].callType, 'Before');
	assert.equal(diff.commands['Расш_СвояКоманда'].cfeState, 'extension-own');
	assert.equal(diff.commands['КомандаБазоваяТолько'].cfeState, 'base-unadopted');

	// Parameters
	assert.equal(diff.parameters['ПараметрБазовый'].cfeState, 'adopted-modified');
	assert.equal(diff.parameters['Расш_Параметр'].cfeState, 'extension-own');
	assert.equal(diff.parameters['ПараметрНезаимствованный'].cfeState, 'base-unadopted');

	// Events
	assert.equal(diff.events[eventDiffKey('Form', 'OnOpen', 'ПриОткрытии')].cfeState, 'adopted-unchanged');
	assert.equal(
		diff.events[eventDiffKey('Form', 'OnCreateAtServer', 'Расш_ПриСозданииНаСервереПосле')].cfeState,
		'adopted-modified'
	);

	// Fallback без BaseForm: id >= 1000001 -> extension-own, plain FormCommandHandlerContainer -> adopted-unchanged
	const fallbackDiff = computeCfeFormDiff(extXml, undefined, { namePrefix: 'Расш_' });
	assert.equal(fallbackDiff.items['Расш_ПолеСвое'].cfeState, 'extension-own');
	assert.equal(fallbackDiff.items['Поле1'].cfeState, 'adopted-unchanged');
	assert.equal(fallbackDiff.items['Поле2'].cfeState, 'adopted-modified');
	assert.equal(fallbackDiff.commands['КомандаНеизменная'].cfeState, 'adopted-unchanged');
	assert.equal(fallbackDiff.commands['КомандаПерехваченная'].cfeState, 'adopted-modified');
	assert.equal(fallbackDiff.commands['Расш_СвояКоманда'].cfeState, 'extension-own');
});

test('borrowEntity, resetEntity, unadoptEntity на копии DEMOAI27/cfe/vt в os.tmpdir()', async () => {
	const demoRoot = await findDemoAi27Root();
	if (!demoRoot) {
		return;
	}

	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cfe-mutate-'));
	try {
		const srcObjDir = path.join(demoRoot, 'cfe', 'vt', 'DEMOAI27.ВесТоваров', 'src', 'Catalogs', 'Товары');
		const dstObjDir = path.join(tmpRoot, 'Catalogs', 'Товары');
		await copyDirRecursive(srcObjDir, dstObjDir);

		const formPath = path.join(dstObjDir, 'Forms', 'ФормаЭлемента', 'Form.form');
		const baseFormPath = path.join(dstObjDir, 'Forms', 'ФормаЭлемента', 'BaseForm', 'Form.form');
		const mdoPath = path.join(dstObjDir, 'Товары.mdo');

		let formXml = await fs.readFile(formPath, 'utf8');
		const baseXml = await fs.readFile(baseFormPath, 'utf8');

		// 1. Удаляем заимствованный элемент Код и проверяем base-unadopted
		formXml = unadoptEntity(formXml, 'item', 'Код');
		let diff = computeCfeFormDiff(formXml, baseXml, { namePrefix: 'ВТ_' });
		assert.equal(diff.items['Код']?.cfeState, 'base-unadopted');
		assert.ok(diff.baseOnlyItems.some((i) => i.name === 'Код'));

		// 2. Заимствуем Код обратно — должен встать после Родитель, до Наименование, и БЕЗ <objectBelonging> внутри <items>
		formXml = await borrowEntity(formXml, baseXml, 'item', 'Код', {
			mdoPath,
			formName: 'ФормаЭлемента',
		});
		assert.equal(
			/<items\b[^>]*>[\s\S]*?<objectBelonging>/i.test(formXml),
			false,
			'Внутри <items> Form.form никогда не должно быть <objectBelonging>'
		);
		const posRoditel = formXml.indexOf('<name>Родитель</name>');
		const posKod = formXml.indexOf('<name>Код</name>');
		const posNaim = formXml.indexOf('<name>Наименование</name>');
		assert.ok(posRoditel < posKod && posKod < posNaim, 'Код должен восстановиться между Родитель и Наименование');
		diff = computeCfeFormDiff(formXml, baseXml, { namePrefix: 'ВТ_' });
		assert.equal(diff.items['Код']?.cfeState, 'adopted-unchanged');

		// 3. Изменяем Наименование (visible -> false) и проверяем adopted-modified -> resetEntity возвращает adopted-unchanged
		const modifiedXml = formXml.replace(
			/(<name>Наименование<\/name>\s*\r?\n\s*<id>3<\/id>\s*\r?\n\s*)<visible>true<\/visible>/,
			'$1<visible>false</visible>'
		);
		assert.notEqual(modifiedXml, formXml);
		diff = computeCfeFormDiff(modifiedXml, baseXml, { namePrefix: 'ВТ_' });
		assert.equal(diff.items['Наименование']?.cfeState, 'adopted-modified');
		assert.ok(diff.items['Наименование']?.changedProperties?.includes('visible'));

		const resetXml = resetEntity(modifiedXml, baseXml, 'item', 'Наименование');
		diff = computeCfeFormDiff(resetXml, baseXml, { namePrefix: 'ВТ_' });
		assert.equal(diff.items['Наименование']?.cfeState, 'adopted-unchanged');

		// Проверяем структурную валидность формы после round-trip через edtFormValidator
		const valRes = validateEdtForm(resetXml);
		const structuralErrors = valRes.issues.filter(
			(i) => i.severity === 'error' && i.code !== 'invalid-data-path' && i.code !== 'missing-handler'
		);
		assert.deepEqual(structuralErrors, []);
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});

test('borrowEntity, resetEntity, unadoptEntity: реквизиты, команды, параметры, события и защита от удаления используемого реквизита', async () => {
	const baseXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>ГруппаШапка</name>
    <id>1</id>
    <items xsi:type="form:FormField">
      <name>ПолеБазовое</name>
      <id>2</id>
      <dataPath xsi:type="form:DataPath"><segments>Объект</segments></dataPath>
      <type>InputField</type>
    </items>
    <visible>true</visible>
    <title><key>ru</key><value>Шапка</value></title>
    <type>UsualGroup</type>
  </items>
  <handlers>
    <event>OnOpen</event>
    <name>ПриОткрытии</name>
  </handlers>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>String</types></valueType>
    <main>true</main>
  </attributes>
  <attributes>
    <name>ДопРеквизит</name>
    <id>2</id>
    <valueType><types>Boolean</types></valueType>
  </attributes>
  <formCommands>
    <name>Выполнить</name>
    <id>1</id>
    <title><key>ru</key><value>Выполнить</value></title>
  </formCommands>
  <parameters>
    <name>Ключ</name>
    <valueType><types>String</types></valueType>
    <keyParameter>true</keyParameter>
  </parameters>
</form:Form>`;

	let extXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormGroup">
    <name>ГруппаШапка</name>
    <id>1</id>
    <items xsi:type="form:FormField">
      <name>ПолеБазовое</name>
      <id>2</id>
      <dataPath xsi:type="form:DataPath"><segments>Объект</segments></dataPath>
      <type>InputField</type>
    </items>
    <items xsi:type="form:FormField">
      <name>Расш_СвоеПоле</name>
      <id>1000001</id>
      <dataPath xsi:type="form:DataPath"><segments>ДопРеквизит</segments></dataPath>
      <type>CheckBoxField</type>
    </items>
    <visible>true</visible>
    <title><key>ru</key><value>Изменённая шапка</value></title>
    <type>UsualGroup</type>
  </items>
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>String</types></valueType>
    <main>true</main>
  </attributes>
</form:Form>`;

	// Borrow attribute, command, parameter, event
	extXml = await borrowEntity(extXml, baseXml, 'attribute', 'ДопРеквизит');
	extXml = await borrowEntity(extXml, baseXml, 'command', 'Выполнить');
	extXml = await borrowEntity(extXml, baseXml, 'parameter', 'Ключ');
	extXml = await borrowEntity(extXml, baseXml, 'event', 'Form::OnOpen');

	let diff = computeCfeFormDiff(extXml, baseXml, { namePrefix: 'Расш_' });
	assert.equal(diff.attributes['ДопРеквизит']?.cfeState, 'adopted-unchanged');
	assert.equal(diff.commands['Выполнить']?.cfeState, 'adopted-unchanged');
	assert.equal(diff.parameters['Ключ']?.cfeState, 'adopted-unchanged');
	assert.equal(diff.events[eventDiffKey('Form', 'OnOpen', 'ПриОткрытии')]?.cfeState, 'adopted-unchanged');

	// Reset ГруппаШапка сохраняет собственное Расш_СвоеПоле внутри, сбрасывая заголовок
	assert.equal(diff.items['ГруппаШапка']?.cfeState, 'adopted-modified');
	extXml = resetEntity(extXml, baseXml, 'item', 'ГруппаШапка');
	diff = computeCfeFormDiff(extXml, baseXml, { namePrefix: 'Расш_' });
	assert.equal(diff.items['ГруппаШапка']?.cfeState, 'adopted-unchanged');
	assert.equal(diff.items['Расш_СвоеПоле']?.cfeState, 'extension-own');

	// Защита от удаления реквизита ДопРеквизит, пока на него ссылается Расш_СвоеПоле
	assert.throws(() => unadoptEntity(extXml, 'attribute', 'ДопРеквизит', { baseFormXml: baseXml }), /Расш_СвоеПоле/);
	const forcedXml = unadoptEntity(extXml, 'attribute', 'ДопРеквизит', { baseFormXml: baseXml, force: true });
	assert.equal(computeCfeFormDiff(forcedXml, baseXml).attributes['ДопРеквизит']?.cfeState, 'base-unadopted');
});

test('setCallType: атомарная синхронизация <callType> в Form.form и &Перед/&После/&Вместо/&ИзменениеИКонтроль в Module.bsl', () => {
	const initialForm = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <handlers xsi:type="form:EventHandlerExtension">
    <event>OnCreateAtServer</event>
    <name>ВТ_ПриСозданииНаСервереПосле</name>
    <callType>After</callType>
  </handlers>
  <formCommands>
    <name>Печать</name>
    <id>1</id>
    <action xsi:type="form:FormCommandHandlerContainer">
      <handler>
        <name>ВТ_Печать</name>
        <callType>Before</callType>
      </handler>
    </action>
  </formCommands>
</form:Form>`;

	// Начальный Module.bsl без аннотации &После (как в реальном DEMOAI27/cfe/vt) и с &Перед для команды
	const initialBsl = `&НаСервере
Процедура ВТ_ПриСозданииНаСервереПосле(Отказ, СтандартнаяОбработка)
	// тело
КонецПроцедуры

&Перед("Печать")
&НаКлиенте
Процедура ВТ_Печать(Команда)
	// тело команды
КонецПроцедуры
`;

	// 1. Переключаем событие OnCreateAtServer -> Before, потом Override, потом ChangeAndValidate
	let res = setCallType({
		formXml: initialForm,
		moduleBslText: initialBsl,
		entityKind: 'event',
		targetName: 'Form',
		eventOrAction: 'OnCreateAtServer',
		callType: 'Before',
		handlerName: 'ВТ_ПриСозданииНаСервереПосле',
		baseHandlerName: 'ПриСозданииНаСервере',
	});
	assert.match(res.formXml, /<callType>Before<\/callType>/);
	assert.match(res.moduleBslText, /&Перед\("ПриСозданииНаСервере"\)\r?\n&НаСервере\r?\nПроцедура ВТ_ПриСозданииНаСервереПосле/);
	assert.equal(res.createdStub, false);

	res = setCallType({
		formXml: res.formXml,
		moduleBslText: res.moduleBslText,
		entityKind: 'event',
		targetName: 'Form',
		eventOrAction: 'OnCreateAtServer',
		callType: 'Override',
		handlerName: 'ВТ_ПриСозданииНаСервереПосле',
	});
	assert.match(res.formXml, /<callType>Override<\/callType>/);
	assert.match(res.moduleBslText, /&Вместо\("ПриСозданииНаСервере"\)\r?\n&НаСервере/);

	res = setCallType({
		formXml: res.formXml,
		moduleBslText: res.moduleBslText,
		entityKind: 'event',
		targetName: 'Form',
		eventOrAction: 'OnCreateAtServer',
		callType: 'ChangeAndValidate',
		handlerName: 'ВТ_ПриСозданииНаСервереПосле',
	});
	assert.match(res.formXml, /<callType>ChangeAndValidate<\/callType>/);
	assert.match(res.moduleBslText, /&ИзменениеИКонтроль\("ПриСозданииНаСервере"\)\r?\n&НаСервере/);

	// 2. Переключаем команду Печать: Before -> After
	res = setCallType({
		formXml: res.formXml,
		moduleBslText: res.moduleBslText,
		entityKind: 'command',
		targetName: 'Печать',
		eventOrAction: 'Печать',
		callType: 'After',
		handlerName: 'ВТ_Печать',
	});
	assert.match(res.formXml, /<name>ВТ_Печать<\/name>\s*<callType>After<\/callType>/);
	assert.match(res.moduleBslText, /&После\("Печать"\)\r?\n&НаКлиенте\r?\nПроцедура ВТ_Печать/);

	// 3. Отсутствующая процедура-обработчик события -> создаёт заготовку через bslRegionInserter
	const stubRes = setCallType({
		formXml: res.formXml,
		moduleBslText: res.moduleBslText,
		entityKind: 'event',
		targetName: 'Form',
		eventOrAction: 'OnOpen',
		callType: 'After',
		handlerName: 'ВТ_ПриОткрытииПосле',
		baseHandlerName: 'ПриОткрытии',
	});
	assert.equal(stubRes.createdStub, true);
	assert.match(stubRes.formXml, /<event>OnOpen<\/event>\s*<name>ВТ_ПриОткрытииПосле<\/name>\s*<callType>After<\/callType>/);
	assert.match(stubRes.moduleBslText, /#Область ОбработчикиСобытийФормы/);
	assert.match(stubRes.moduleBslText, /&После\("ПриОткрытии"\)\r?\n&НаКлиенте\r?\nПроцедура ВТ_ПриОткрытииПосле\(Отказ\)/);
});
