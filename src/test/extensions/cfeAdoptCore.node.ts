/**
 * Node-тесты ТЗ-3: нативное заимствование объектов в CFE-расширение (1C:EDT)
 * и генератор перехвата методов BSL (&Перед, &После, &Вместо, &ИзменениеИКонтроль).
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	adoptObjectToEdtExtension,
	allowedInterceptKindsForMethod,
	buildMethodInterceptSnippet,
	discoverEdtExtensionsInRoots,
	findExistingIntercept,
	findMethodAtLine,
	getAvailableModulesForObjectKind,
	parseBslMethods,
	parseExtensionConfigurationMdo,
	resolveBslLocationInEdt,
	type EdtExtensionInfo,
} from '../../features/extensions/cfeAdoptCore';

test('parseExtensionConfigurationMdo и discoverEdtExtensionsInRoots распознают CFE-расширения и пропускают служебные папки', async () => {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cfe-discover-'));
	try {
		const baseCfgMdo = path.join(tmpRoot, 'cfg', 'src', 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(baseCfgMdo), { recursive: true });
		await fs.writeFile(
			baseCfgMdo,
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">
  <name>ОсновнаяКонфигурация</name>
</mdclass:Configuration>`,
			'utf8'
		);

		const extCfgMdo = path.join(tmpRoot, 'cfe', 'vt', 'src', 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(extCfgMdo), { recursive: true });
		await fs.writeFile(
			extCfgMdo,
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-222222222222">
  <name>ВесТоваров</name>
  <objectBelonging>Adopted</objectBelonging>
  <namePrefix>ВТ_</namePrefix>
  <configurationExtensionPurpose>Customization</configurationExtensionPurpose>
</mdclass:Configuration>`,
			'utf8'
		);

		const skippedMdo = path.join(tmpRoot, 'node_modules', 'ignored', 'src', 'Configuration', 'Configuration.mdo');
		await fs.mkdir(path.dirname(skippedMdo), { recursive: true });
		await fs.writeFile(
			skippedMdo,
			`<mdclass:Configuration><name>IgnoredExt</name><configurationExtensionPurpose>Patch</configurationExtensionPurpose></mdclass:Configuration>`,
			'utf8'
		);

		assert.equal(parseExtensionConfigurationMdo(await fs.readFile(baseCfgMdo, 'utf8'), baseCfgMdo), undefined);

		const found = await discoverEdtExtensionsInRoots([tmpRoot]);
		assert.equal(found.length, 1);
		assert.equal(found[0].name, 'ВесТоваров');
		assert.equal(found[0].namePrefix, 'ВТ_');
		assert.equal(found[0].purpose, 'Customization');
		assert.equal(found[0].srcRoot, path.join(tmpRoot, 'cfe', 'vt', 'src'));
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});

test('resolveBslLocationInEdt корректно определяет модули объектов, форм и общих форм', () => {
	const src = path.resolve(os.tmpdir(), 'cfe-adopt-unit', 'proj', 'src');

	const docObj = resolveBslLocationInEdt(path.join(src, 'Documents', 'РасходТовара', 'ObjectModule.bsl'));
	assert.deepEqual(docObj, {
		srcRoot: src,
		collectionDir: 'Documents',
		objectKind: 'Document',
		objectName: 'РасходТовара',
		objectMdoPath: path.join(src, 'Documents', 'РасходТовара', 'РасходТовара.mdo'),
		moduleKind: 'ObjectModule',
	});

	const docForm = resolveBslLocationInEdt(
		path.join(src, 'Documents', 'РасходТовара', 'Forms', 'ОформлениеДоставки', 'Module.bsl')
	);
	assert.deepEqual(docForm, {
		srcRoot: src,
		collectionDir: 'Documents',
		objectKind: 'Document',
		objectName: 'РасходТовара',
		objectMdoPath: path.join(src, 'Documents', 'РасходТовара', 'РасходТовара.mdo'),
		moduleKind: 'FormModule',
		formName: 'ОформлениеДоставки',
	});

	const commonForm = resolveBslLocationInEdt(path.join(src, 'CommonForms', 'Настройки', 'Module.bsl'));
	assert.deepEqual(commonForm, {
		srcRoot: src,
		collectionDir: 'CommonForms',
		objectKind: 'CommonForm',
		objectName: 'Настройки',
		objectMdoPath: path.join(src, 'CommonForms', 'Настройки', 'Настройки.mdo'),
		moduleKind: 'FormModule',
	});

	const regSet = resolveBslLocationInEdt(
		path.join(src, 'InformationRegisters', 'ЦеныТоваров', 'RecordSetModule.bsl')
	);
	assert.equal(regSet?.objectKind, 'InformationRegister');
	assert.equal(regSet?.moduleKind, 'RecordSetModule');

	const appModule = resolveBslLocationInEdt(path.join(src, 'Configuration', 'ManagedApplicationModule.bsl'));
	assert.equal(appModule?.objectKind, 'Configuration');
	assert.equal(appModule?.moduleKind, 'Module');
});

test('parseBslMethods разбирает многострочные заголовки, Знач, дефолтные строки с запятыми, Асинх и аннотации', () => {
	const bsl = [
		'&НаСервереБезКонтекста',
		'Процедура ЗаполнитьТаблицу(',
		'\tЗнач Параметр1, // комментарий с запятой, не ломает разбор',
		'\tПараметр2 = "a, b, c",',
		'\tПараметр3 = "",',
		'\tПараметр4 = Неопределено',
		') Экспорт',
		'\tТекст = "Строка',
		'\t|КонецПроцедуры',
		'\t|ЕщёСтрока";',
		'\t// КонецПроцедуры',
		'\tСообщить(Параметр1);',
		'КонецПроцедуры',
		'',
		'&НаКлиенте',
		'&После("ПриОткрытии")',
		'Асинх Функция ВТ_ПриОткрытии(Знач Отказ, СтандартнаяОбработка = Истина)',
		'\tВозврат Ждать ПолучитьДанныеАсинх();',
		'КонецФункции',
	].join('\n');

	const methods = parseBslMethods(bsl);
	assert.equal(methods.length, 2);

	const proc = methods[0];
	assert.equal(proc.kind, 'Procedure');
	assert.equal(proc.isAsync, false);
	assert.equal(proc.name, 'ЗаполнитьТаблицу');
	assert.equal(proc.isExport, true);
	assert.deepEqual(proc.directives, ['&НаСервереБезКонтекста']);
	assert.equal(proc.startLine, 1);
	assert.equal(proc.headerEndLine, 6);
	assert.equal(proc.endLine, 12);
	assert.equal(proc.params.length, 4);
	assert.deepEqual(proc.params[0], { raw: 'Знач Параметр1', name: 'Параметр1', byVal: true });
	assert.deepEqual(proc.params[1], {
		raw: 'Параметр2 = "a, b, c"',
		name: 'Параметр2',
		byVal: false,
		defaultValue: '"a, b, c"',
	});
	assert.deepEqual(proc.params[2], {
		raw: 'Параметр3 = ""',
		name: 'Параметр3',
		byVal: false,
		defaultValue: '""',
	});
	assert.deepEqual(proc.params[3], {
		raw: 'Параметр4 = Неопределено',
		name: 'Параметр4',
		byVal: false,
		defaultValue: 'Неопределено',
	});

	assert.equal(findMethodAtLine(methods, 8)?.name, 'ЗаполнитьТаблицу');
	assert.equal(findMethodAtLine(methods, 13), undefined);

	const func = methods[1];
	assert.equal(func.kind, 'Function');
	assert.equal(func.isAsync, true);
	assert.equal(func.name, 'ВТ_ПриОткрытии');
	assert.deepEqual(func.directives, ['&НаКлиенте']);
	assert.deepEqual(func.annotations, [{ kind: 'After', target: 'ПриОткрытии' }]);
	assert.deepEqual(allowedInterceptKindsForMethod(proc), ['Before', 'After', 'Around', 'ChangeAndValidate']);
	assert.deepEqual(allowedInterceptKindsForMethod(func), ['Around', 'ChangeAndValidate']);
});

test('buildMethodInterceptSnippet генерирует корректный BSL для всех аннотаций, async и коллизий имён', () => {
	const procText = [
		'&НаСервере',
		'Процедура ОбработкаПроведения(Отказ, Знач РежимПроведения = Неопределено) Экспорт',
		'\tДвижения.Записать();',
		'КонецПроцедуры',
	].join('\n');
	const [proc] = parseBslMethods(procText);

	const before = buildMethodInterceptSnippet(proc, {
		kind: 'Before',
		namePrefix: 'ВТ_',
		existingExtensionBslText: '',
	});
	assert.equal(before.generatedMethodName, 'ВТ_ОбработкаПроведения');
	assert.ok(before.code.includes('&НаСервере\n&Перед("ОбработкаПроведения")\nПроцедура ВТ_ОбработкаПроведения(Отказ, Знач РежимПроведения = Неопределено)'));
	assert.ok(!before.code.includes('Экспорт'));

	const afterWithCollision = buildMethodInterceptSnippet(proc, {
		kind: 'After',
		namePrefix: 'ВТ_',
		existingExtensionBslText:
			'Процедура ВТ_ОбработкаПроведения()\nКонецПроцедуры\nПроцедура ВТ_ОбработкаПроведения_После()\nКонецПроцедуры',
	});
	assert.equal(afterWithCollision.generatedMethodName, 'ВТ_ОбработкаПроведения_После_2');

	const aroundProc = buildMethodInterceptSnippet(proc, {
		kind: 'Around',
		namePrefix: 'ВТ_',
		existingExtensionBslText: '',
	});
	assert.ok(aroundProc.code.includes('&Вместо("ОбработкаПроведения")'));
	assert.ok(aroundProc.code.includes('\tПродолжитьВызов(Отказ, РежимПроведения);'));

	const changeAndValidate = buildMethodInterceptSnippet(proc, {
		kind: 'ChangeAndValidate',
		namePrefix: 'ВТ_',
		existingExtensionBslText: '',
	});
	assert.ok(changeAndValidate.code.includes('&ИзменениеИКонтроль("ОбработкаПроведения")'));
	assert.ok(changeAndValidate.code.includes('#Вставка'));
	assert.ok(changeAndValidate.code.includes('#КонецВставки'));
	assert.ok(changeAndValidate.code.includes('Движения.Записать();'));

	const [asyncFunc] = parseBslMethods(
		'Асинх Функция ПолучитьВес(Знач Товар, Склад = Неопределено) Экспорт\n\tВозврат 0;\nКонецФункции'
	);
	const aroundAsyncFunc = buildMethodInterceptSnippet(asyncFunc, {
		kind: 'Around',
		namePrefix: 'ВТ_',
		existingExtensionBslText: '',
	});
	assert.ok(aroundAsyncFunc.code.includes('Асинх Функция ВТ_ПолучитьВес(Знач Товар, Склад = Неопределено)'));
	assert.ok(aroundAsyncFunc.code.includes('\tРезультат = Ждать ПродолжитьВызов(Товар, Склад);'));
	assert.ok(aroundAsyncFunc.code.includes('\tВозврат Результат;'));
});

test('findExistingIntercept находит перехватчик без учёта регистра', () => {
	const extText = `
&после("печатнаяФорма")
Процедура ВТ_ПечатнаяФорма(ТабДок)
КонецПроцедуры
`;
	const found = findExistingIntercept(extText, 'ПечатнаяФорма', 'After');
	assert.equal(found?.name, 'ВТ_ПечатнаяФорма');
	assert.equal(findExistingIntercept(extText, 'ПечатнаяФорма', 'Before'), undefined);
});

test('adoptObjectToEdtExtension: Document + Form, CommonModule, InformationRegister, DefinedType и идемпотентность', async () => {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cfe-adopt-'));
	try {
		const baseSrc = path.join(tmpRoot, 'cfg', 'src');
		const extSrc = path.join(tmpRoot, 'cfe', 'src');
		const extCfgPath = path.join(extSrc, 'Configuration', 'Configuration.mdo');

		await fs.mkdir(path.dirname(extCfgPath), { recursive: true });
		await fs.writeFile(
			extCfgPath,
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">
  <name>ТестРасширение</name>
  <objectBelonging>Adopted</objectBelonging>
  <namePrefix>ТС_</namePrefix>
  <configurationExtensionPurpose>Customization</configurationExtensionPurpose>
</mdclass:Configuration>
`,
			'utf8'
		);

		const extension: EdtExtensionInfo = {
			name: 'ТестРасширение',
			namePrefix: 'ТС_',
			purpose: 'Customization',
			srcRoot: extSrc,
			configurationMdoPath: extCfgPath,
		};

		// 1. Document + идемпотентное добавление формы
		const srcDocDir = path.join(baseSrc, 'Documents', 'РасходТовара');
		const srcDocMdo = path.join(srcDocDir, 'РасходТовара.mdo');
		const srcFormPath = path.join(srcDocDir, 'Forms', 'ФормаДокумента', 'Form.form');
		await fs.mkdir(path.dirname(srcFormPath), { recursive: true });
		await fs.writeFile(
			srcDocMdo,
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="10000000-0000-0000-0000-000000000001">
  <producedTypes>
    <objectType typeId="10000000-0000-0000-0000-000000000002" valueTypeId="10000000-0000-0000-0000-000000000003"/>
    <refType typeId="10000000-0000-0000-0000-000000000004" valueTypeId="10000000-0000-0000-0000-000000000005"/>
  </producedTypes>
  <name>РасходТовара</name>
</mdclass:Document>`,
			'utf8'
		);
		await fs.writeFile(srcFormPath, '<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form"><items/></form:Form>', 'utf8');

		const docRes1 = await adoptObjectToEdtExtension({
			sourceObjectMdoPath: srcDocMdo,
			objectKind: 'Document',
			objectName: 'РасходТовара',
			extension,
			modulesToExtend: ['ObjectModule'],
		});
		assert.equal(docRes1.createdMdo, true);
		assert.equal(docRes1.updatedConfigurationMdo, true);
		assert.equal(docRes1.createdModules.length, 1);

		const extDocMdoText1 = await fs.readFile(docRes1.objectMdoPath, 'utf8');
		assert.ok(extDocMdoText1.includes('<objectBelonging>Adopted</objectBelonging>'));
		assert.ok(extDocMdoText1.includes('mdclassExtension:DocumentExtension'));
		assert.ok(extDocMdoText1.includes('<objectModule>Extended</objectModule>'));
		assert.ok(!extDocMdoText1.includes('<managerModule>Extended</managerModule>'));
		assert.ok(extDocMdoText1.includes('<producedTypes>'));
		assert.ok(!extDocMdoText1.includes('10000000-0000-0000-0000-000000000002'));

		// Повторный вызов с ManagerModule и формой должен сохранить имеющееся и добавить <managerModule> + <forms> + файлы формы
		const docRes2 = await adoptObjectToEdtExtension({
			sourceObjectMdoPath: srcDocMdo,
			objectKind: 'Document',
			objectName: 'РасходТовара',
			extension,
			modulesToExtend: ['ObjectModule', 'ManagerModule', 'FormModule'],
			formName: 'ФормаДокумента',
		});
		assert.equal(docRes2.createdMdo, false);
		assert.equal(docRes2.updatedConfigurationMdo, false);
		assert.equal(docRes2.createdModules.length, 2);

		const extDocMdoText2 = await fs.readFile(docRes2.objectMdoPath, 'utf8');
		assert.ok(extDocMdoText2.includes('<objectModule>Extended</objectModule>'));
		assert.ok(extDocMdoText2.includes('<managerModule>Extended</managerModule>'));
		assert.ok(extDocMdoText2.includes('mdclassExtension:BasicFormExtension'));
		assert.ok(extDocMdoText2.includes('<form>Extended</form>'));

		const copiedBaseForm = await fs.readFile(
			path.join(extSrc, 'Documents', 'РасходТовара', 'Forms', 'ФормаДокумента', 'BaseForm', 'Form.form'),
			'utf8'
		);
		assert.ok(copiedBaseForm.includes('<items/>'));
		const extForm = await fs.readFile(
			path.join(extSrc, 'Documents', 'РасходТовара', 'Forms', 'ФормаДокумента', 'Form.form'),
			'utf8'
		);
		assert.ok(extForm.includes('<form:Form'));

		// 2. CommonModule
		const srcCmMdo = path.join(baseSrc, 'CommonModules', 'ОбменОбщее', 'ОбменОбщее.mdo');
		await fs.mkdir(path.dirname(srcCmMdo), { recursive: true });
		await fs.writeFile(
			srcCmMdo,
			`<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="20000000-0000-0000-0000-000000000001">
  <name>ОбменОбщее</name>
  <server>true</server>
  <serverCall>true</serverCall>
</mdclass:CommonModule>`,
			'utf8'
		);
		const cmRes = await adoptObjectToEdtExtension({
			sourceObjectMdoPath: srcCmMdo,
			objectKind: 'CommonModule',
			objectName: 'ОбменОбщее',
			extension,
			modulesToExtend: getAvailableModulesForObjectKind('CommonModule'),
		});
		const cmMdoText = await fs.readFile(cmRes.objectMdoPath, 'utf8');
		assert.ok(cmMdoText.includes('<module>Extended</module>'));
		assert.ok(cmMdoText.includes('<server>Checked</server>'));
		assert.ok(cmMdoText.includes('<serverCall>Checked</serverCall>'));
		assert.ok(cmMdoText.includes('<server>true</server>'));
		assert.ok(cmMdoText.includes('<serverCall>true</serverCall>'));

		// 3. InformationRegister
		const srcIrMdo = path.join(baseSrc, 'InformationRegisters', 'ЦеныТоваров', 'ЦеныТоваров.mdo');
		await fs.mkdir(path.dirname(srcIrMdo), { recursive: true });
		await fs.writeFile(
			srcIrMdo,
			`<mdclass:InformationRegister xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="30000000-0000-0000-0000-000000000001">
  <name>ЦеныТоваров</name>
  <informationRegisterPeriodicity>Day</informationRegisterPeriodicity>
  <writeMode>RecorderSubordinate</writeMode>
</mdclass:InformationRegister>`,
			'utf8'
		);
		const irRes = await adoptObjectToEdtExtension({
			sourceObjectMdoPath: srcIrMdo,
			objectKind: 'InformationRegister',
			objectName: 'ЦеныТоваров',
			extension,
			modulesToExtend: ['RecordSetModule'],
		});
		const irMdoText = await fs.readFile(irRes.objectMdoPath, 'utf8');
		assert.ok(irMdoText.includes('<recordSetModule>Extended</recordSetModule>'));
		assert.ok(irMdoText.includes('<informationRegisterPeriodicity>Checked</informationRegisterPeriodicity>'));
		assert.ok(irMdoText.includes('<writeMode>Checked</writeMode>'));
		assert.ok(irMdoText.includes('<informationRegisterPeriodicity>Day</informationRegisterPeriodicity>'));
		assert.ok(irMdoText.includes('<writeMode>RecorderSubordinate</writeMode>'));

		// 4. DefinedType
		const srcDtMdo = path.join(baseSrc, 'DefinedTypes', 'ДенежнаяСумма', 'ДенежнаяСумма.mdo');
		await fs.mkdir(path.dirname(srcDtMdo), { recursive: true });
		await fs.writeFile(
			srcDtMdo,
			`<mdclass:DefinedType xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000001">
  <name>ДенежнаяСумма</name>
  <type>
    <types>Number</types>
  </type>
</mdclass:DefinedType>`,
			'utf8'
		);
		const dtRes = await adoptObjectToEdtExtension({
			sourceObjectMdoPath: srcDtMdo,
			objectKind: 'DefinedType',
			objectName: 'ДенежнаяСумма',
			extension,
			modulesToExtend: [],
		});
		const dtMdoText = await fs.readFile(dtRes.objectMdoPath, 'utf8');
		assert.ok(dtMdoText.includes('mdclassExtension:DefinedTypeExtension'));
		assert.ok(dtMdoText.includes('<type>Checked</type>'));
		assert.ok(dtMdoText.includes('<types>Number</types>'));

		// Проверяем Configuration.mdo расширения: все 4 объекта, без дублей
		const cfgFinal = await fs.readFile(extCfgPath, 'utf8');
		assert.equal(cfgFinal.match(/<documents>Document\.РасходТовара<\/documents>/g)?.length, 1);
		assert.ok(cfgFinal.includes('<commonModules>CommonModule.ОбменОбщее</commonModules>'));
		assert.ok(cfgFinal.includes('<informationRegisters>InformationRegister.ЦеныТоваров</informationRegisters>'));
		assert.ok(cfgFinal.includes('<definedTypes>DefinedType.ДенежнаяСумма</definedTypes>'));
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});
