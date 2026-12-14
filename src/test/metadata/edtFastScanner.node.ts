import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	WORKER_POOL_THRESHOLD,
	extractObjectStructureSummary,
	parseFastMdoHeaderFromXml,
	readMdoHeaderAsync,
	resolveDeterministicOpenDescriptor,
	resolveEdtScannerWorkerPath,
	scanCommandsIndexAsync,
	scanMdoHeadersAsync,
} from '../../features/metadata/edtFastScanner';
import {
	buildEdtProjectMetadataTree,
	buildEdtProjectMetadataTreeAsync,
} from '../../features/metadata/edtMetadataTree';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileEnsureDir(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function makeCatalogMdoXml(opts: {
	uuid: string;
	name: string;
	synonym?: string;
	objectBelonging?: string;
	extraHeaderPadding?: string;
	extraBody?: string;
}): string {
	const lines = [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${opts.uuid}">`,
	];
	if (opts.extraHeaderPadding) {
		lines.push(opts.extraHeaderPadding);
	}
	lines.push(`  <name>${opts.name}</name>`);
	if (opts.synonym !== undefined) {
		lines.push(`  <synonym>`, `    <key>ru</key>`, `    <value>${opts.synonym}</value>`, `  </synonym>`);
	}
	if (opts.objectBelonging) {
		lines.push(`  <objectBelonging>${opts.objectBelonging}</objectBelonging>`);
	}
	if (opts.extraBody) {
		lines.push(opts.extraBody);
	}
	lines.push(`</mdclass:Catalog>`, ``);
	return lines.join('\n');
}

test('readMdoHeaderAsync scans 4 KB headers, expands to 16 KB when needed, and exits early before child collections', async () => {
	const tmp = makeTempDir('edt-fast-hdr-');
	try {
		// 1. Standard < 4 KB .mdo with child collections after header
		const smallMdo = path.join(tmp, 'Small.mdo');
		const trailingCollection = [
			`  <attributes uuid="22222222-2222-2222-2222-222222222221">`,
			`    <name>ДочернийРеквизит</name>`,
			`    <synonym><key>ru</key><value>Дочерний синоним</value></synonym>`,
			`  </attributes>`,
			`  <tabularSections uuid="22222222-2222-2222-2222-222222222222">`,
			`    <name>ТабличнаяЧасть</name>`,
			`  </tabularSections>`,
			`  <forms uuid="22222222-2222-2222-2222-222222222223">`,
			`    <name>ФормаЭлемента</name>`,
			`  </forms>`,
		].join('\n');
		writeFileEnsureDir(
			smallMdo,
			makeCatalogMdoXml({
				uuid: '11111111-1111-1111-1111-111111111111',
				name: 'Номенклатура',
				synonym: 'Номенклатура &amp; Товары',
				objectBelonging: 'Adopted',
				extraBody: `${trailingCollection}\n${'<!-- pad -->\n'.repeat(1200)}`,
			})
		);

		const smallHdr = await readMdoHeaderAsync(smallMdo);
		assert.equal(smallHdr.exists, true);
		assert.equal(smallHdr.uuid, '11111111-1111-1111-1111-111111111111');
		assert.equal(smallHdr.name, 'Номенклатура');
		assert.equal(smallHdr.synonym, 'Номенклатура & Товары');
		assert.equal(smallHdr.objectBelonging, 'Adopted');
		assert.equal(smallHdr.rootTag, 'Catalog');
		assert.ok((smallHdr.size ?? 0) > 16384);

		// 2. Header pushed past 4 KB (around ~6 KB, within 16 KB) -> must expand from 4 KB to 16 KB
		const expandedMdo = path.join(tmp, 'Expanded16k.mdo');
		const commentPad = `  <!-- ${'X'.repeat(5200)} -->`;
		writeFileEnsureDir(
			expandedMdo,
			makeCatalogMdoXml({
				uuid: '33333333-3333-3333-3333-333333333333',
				name: 'Контрагенты',
				synonym: 'Контрагенты (16КБ)',
				extraHeaderPadding: commentPad,
				extraBody: `  <attributes uuid="44444444-4444-4444-4444-444444444444"><name>НеДолжноПеретереть</name></attributes>`,
			})
		);
		const expandedHdr = await readMdoHeaderAsync(expandedMdo);
		assert.equal(expandedHdr.exists, true);
		assert.equal(expandedHdr.uuid, '33333333-3333-3333-3333-333333333333');
		assert.equal(expandedHdr.name, 'Контрагенты');
		assert.equal(expandedHdr.synonym, 'Контрагенты (16КБ)');

		// 3. Early exit before child collections prevents child <name>/<synonym> from leaking if root synonym is omitted
		const noRootSynXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="55555555-5555-5555-5555-555555555555">`,
			`  <name>Заказ</name>`,
			`  <defaultForm>Document.Заказ.Form.ФормаДокумента</defaultForm>`,
			`  <attributes uuid="55555555-5555-5555-5555-555555555556">`,
			`    <name>Реквизит1</name>`,
			`    <synonym><key>ru</key><value>ЧужойСиноним</value></synonym>`,
			`  </attributes>`,
			`</mdclass:Document>`,
		].join('\n');
		const earlyHdr = parseFastMdoHeaderFromXml(noRootSynXml, 'Fallback');
		assert.equal(earlyHdr.name, 'Заказ');
		assert.equal(earlyHdr.synonym, '');
		assert.equal(earlyHdr.defaultForm, 'Document.Заказ.Form.ФормаДокумента');

		// 4. Non-existent file
		const missing = await readMdoHeaderAsync(path.join(tmp, 'MissingObj.mdo'));
		assert.equal(missing.exists, false);
		assert.equal(missing.name, 'MissingObj');
		assert.equal(missing.uuid, '');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('resolveDeterministicOpenDescriptor derives exact action and module/form paths across object types', () => {
	const root = path.resolve(os.tmpdir(), 'det-open-root');
	const check = (
		objectType: string,
		folder: string,
		objName: string,
		expectedAction: 'form' | 'module' | 'properties',
		expectedRelSuffix: string,
		expectedModSuffix: string,
		expectedFormSuffix?: string
	) => {
		const objDir = path.join(root, 'src', folder, objName);
		const mdoRel = `src/${folder}/${objName}/${objName}.mdo`;
		const info = resolveDeterministicOpenDescriptor(root, objectType, objDir, mdoRel);
		assert.equal(info.action, expectedAction, objectType);
		assert.equal(info.relativePath, expectedRelSuffix, objectType);
		assert.equal(info.moduleRelativePath, expectedModSuffix, objectType);
		assert.equal(info.formRelPath, expectedFormSuffix, objectType);
	};

	check(
		'CommonForm',
		'CommonForms',
		'ОбщаяФорма',
		'form',
		'src/CommonForms/ОбщаяФорма/Form.form',
		'src/CommonForms/ОбщаяФорма/Module.bsl',
		'src/CommonForms/ОбщаяФорма/Form.form'
	);
	check('CommonModule', 'CommonModules', 'ОбщийМодуль', 'module', 'src/CommonModules/ОбщийМодуль/ОбщийМодуль.mdo', 'src/CommonModules/ОбщийМодуль/Module.bsl');
	check('HTTPService', 'HTTPServices', 'Апи', 'module', 'src/HTTPServices/Апи/Апи.mdo', 'src/HTTPServices/Апи/Module.bsl');
	check('CommonCommand', 'CommonCommands', 'ПечатьЧека', 'module', 'src/CommonCommands/ПечатьЧека/ПечатьЧека.mdo', 'src/CommonCommands/ПечатьЧека/CommandModule.bsl');
	check('Constant', 'Constants', 'ВалютаУчета', 'properties', 'src/Constants/ВалютаУчета/ВалютаУчета.mdo', 'src/Constants/ВалютаУчета/ValueManagerModule.bsl');
	check('DocumentJournal', 'DocumentJournals', 'ВсеДокументы', 'properties', 'src/DocumentJournals/ВсеДокументы/ВсеДокументы.mdo', 'src/DocumentJournals/ВсеДокументы/ManagerModule.bsl');
	check('Enum', 'Enums', 'СтавкиНДС', 'properties', 'src/Enums/СтавкиНДС/СтавкиНДС.mdo', 'src/Enums/СтавкиНДС/ManagerModule.bsl');
	check('FilterCriterion', 'FilterCriteria', 'ПоКонтрагенту', 'properties', 'src/FilterCriteria/ПоКонтрагенту/ПоКонтрагенту.mdo', 'src/FilterCriteria/ПоКонтрагенту/ManagerModule.bsl');
	check('SettingsStorage', 'SettingsStorages', 'Настройки', 'properties', 'src/SettingsStorages/Настройки/Настройки.mdo', 'src/SettingsStorages/Настройки/ManagerModule.bsl');
	check('InformationRegister', 'InformationRegisters', 'Цены', 'properties', 'src/InformationRegisters/Цены/Цены.mdo', 'src/InformationRegisters/Цены/RecordSetModule.bsl');
	check('Document', 'Documents', 'Заказ', 'properties', 'src/Documents/Заказ/Заказ.mdo', 'src/Documents/Заказ/ObjectModule.bsl');
	check('Catalog', 'Catalogs', 'Товары', 'properties', 'src/Catalogs/Товары/Товары.mdo', 'src/Catalogs/Товары/ObjectModule.bsl');
});

test('extractObjectStructureSummary extracts all BSL-specific metadata fields and standard attributes', () => {
	// 1. CommonModule
	const cmSummary = extractObjectStructureSummary(
		`<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-cm">
			<name>СерверныйМодуль</name>
			<synonym><key>ru</key><value>Серверный модуль</value></synonym>
			<global>true</global>
			<server>true</server>
			<serverCall>true</serverCall>
			<clientManagedApplication>false</clientManagedApplication>
			<clientOrdinaryApplication>true</clientOrdinaryApplication>
			<externalConnection>true</externalConnection>
			<privileged>true</privileged>
			<returnValuesReuse>DuringSession</returnValuesReuse>
		</mdclass:CommonModule>`
	);
	assert.deepEqual(cmSummary.commonModule, {
		global: true,
		server: true,
		serverCall: true,
		clientManagedApplication: false,
		clientOrdinaryApplication: true,
		externalConnection: true,
		privileged: true,
		returnValuesReuse: 'DuringSession',
	});

	// 2. DefinedType
	const dtSummary = extractObjectStructureSummary(
		`<mdclass:DefinedType xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-dt">
			<name>ДенежнаяСумма</name>
			<type>
				<types>Number</types>
				<types>CatalogRef.Валюты</types>
			</type>
		</mdclass:DefinedType>`
	);
	assert.deepEqual(dtSummary.definedTypes, ['Number', 'CatalogRef.Валюты']);

	// 3. Document with registerRecords, attributes, tabularSections, forms, templates, commands
	const docSummary = extractObjectStructureSummary(
		`<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-doc">
			<name>Реализация</name>
			<synonym><key>ru</key><value>Реализация товаров</value></synonym>
			<registerRecords>AccumulationRegister.Продажи</registerRecords>
			<registerRecords>InformationRegister.Состояния</registerRecords>
			<attributes><name>Контрагент</name><synonym><key>ru</key><value>Контрагент</value></synonym><type><types>CatalogRef.Контрагенты</types></type></attributes>
			<tabularSections>
				<name>Товары</name>
				<synonym><key>ru</key><value>Товары</value></synonym>
				<attributes><name>Количество</name><type><types>Number</types></type></attributes>
			</tabularSections>
			<forms><name>ФормаДокумента</name></forms>
			<templates><name>Печать</name></templates>
			<commands><name>ПровестиДополнительно</name><synonym><key>ru</key><value>Провести доп.</value></synonym></commands>
		</mdclass:Document>`
	);
	assert.deepEqual(docSummary.registerRecords, ['AccumulationRegister.Продажи', 'InformationRegister.Состояния']);
	assert.equal(docSummary.attributes[0]?.name, 'Контрагент');
	assert.equal(docSummary.tabularSections[0]?.name, 'Товары');
	assert.deepEqual(docSummary.forms, ['ФормаДокумента']);
	assert.deepEqual(docSummary.templates, ['Печать']);
	assert.deepEqual(docSummary.commands, ['ПровестиДополнительно']);
	assert.equal(docSummary.commandSynonyms?.ПровестиДополнительно, 'Провести доп.');

	// 4. EventSubscription
	const esSummary = extractObjectStructureSummary(
		`<mdclass:EventSubscription xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-es">
			<name>ПриЗаписиДокументов</name>
			<source><types>DocumentObject.Заказ</types><types>DocumentObject.Реализация</types></source>
			<event>OnWrite</event>
			<handler>CommonModule.ОбработчикиСобытий.ПриЗаписи</handler>
		</mdclass:EventSubscription>`
	);
	assert.deepEqual(esSummary.eventSubscription, {
		source: ['DocumentObject.Заказ', 'DocumentObject.Реализация'],
		event: 'OnWrite',
		handler: 'CommonModule.ОбработчикиСобытий.ПриЗаписи',
	});

	// 5. ScheduledJob
	const sjSummary = extractObjectStructureSummary(
		`<mdclass:ScheduledJob xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-sj">
			<name>ОбменДанными</name>
			<methodName>CommonModule.ФоновыеЗадания.ВыполнитьОбмен</methodName>
			<use>true</use>
			<predefined>true</predefined>
			<key>EXCHANGE_JOB</key>
		</mdclass:ScheduledJob>`
	);
	assert.deepEqual(sjSummary.scheduledJob, {
		methodName: 'CommonModule.ФоновыеЗадания.ВыполнитьОбмен',
		use: true,
		predefined: true,
		key: 'EXCHANGE_JOB',
	});

	// 6. FunctionalOption
	const foSummary = extractObjectStructureSummary(
		`<mdclass:FunctionalOption xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-fo">
			<name>ИспользоватьСкидки</name>
			<location>Constant.ИспользоватьСкидки</location>
			<privilegedGetMode>true</privilegedGetMode>
			<content>Document.Заказ.Attribute.Скидка</content>
			<content>Catalog.Скидки</content>
		</mdclass:FunctionalOption>`
	);
	assert.deepEqual(foSummary.functionalOption, {
		location: 'Constant.ИспользоватьСкидки',
		privilegedGetMode: true,
		content: ['Document.Заказ.Attribute.Скидка', 'Catalog.Скидки'],
	});

	// 7. CommonAttribute
	const caSummary = extractObjectStructureSummary(
		`<mdclass:CommonAttribute xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-ca">
			<name>ОбластьДанных</name>
			<type><types>Number</types></type>
			<autoUse>Use</autoUse>
			<content><metadata>Catalog.Товары</metadata><use>DontUse</use></content>
		</mdclass:CommonAttribute>`
	);
	assert.deepEqual(caSummary.commonAttribute, {
		type: ['Number'],
		autoUse: 'Use',
		content: [{ mdObject: 'Catalog.Товары', use: 'DontUse' }],
	});

	// 8. HTTPService
	const hsSummary = extractObjectStructureSummary(
		`<mdclass:HTTPService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-hs">
			<name>ОбменAPI</name>
			<rootURL>exchange</rootURL>
			<urlTemplates>
				<name>Orders</name>
				<template>/orders/{id}</template>
				<methods>
					<name>GetOrder</name>
					<httpMethod>GET</httpMethod>
					<handler>GetOrderHandler</handler>
				</methods>
			</urlTemplates>
		</mdclass:HTTPService>`
	);
	assert.deepEqual(hsSummary.httpService, {
		rootURL: 'exchange',
		urlTemplates: [
			{
				name: 'Orders',
				template: '/orders/{id}',
				methods: [{ name: 'GetOrder', httpMethod: 'GET', handler: 'GetOrderHandler' }],
			},
		],
	});
});

test('scanCommandsIndexAsync and worker_threads path (>= 200 items) match in-process results', async () => {
	const tmp = makeTempDir('edt-fast-workers-');
	try {
		const srcDir = path.join(tmp, 'src');
		writeFileEnsureDir(
			path.join(srcDir, 'Configuration', 'Configuration.mdo'),
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001"><name>Cfg</name></mdclass:Configuration>`
		);
		writeFileEnsureDir(
			path.join(srcDir, 'CommandGroups', 'БыстрыеДействия', 'БыстрыеДействия.mdo'),
			`<mdclass:CommandGroup xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cg-1"><name>БыстрыеДействия</name><synonym><key>ru</key><value>Быстрые действия</value></synonym><category>FormNavigationPanel</category></mdclass:CommandGroup>`
		);
		writeFileEnsureDir(
			path.join(srcDir, 'CommonCommands', 'ОткрытьОтчет', 'ОткрытьОтчет.mdo'),
			`<mdclass:CommonCommand xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cc-1"><name>ОткрытьОтчет</name><synonym><key>ru</key><value>Открыть отчёт</value></synonym><group>CommandGroup.БыстрыеДействия</group></mdclass:CommonCommand>`
		);
		writeFileEnsureDir(
			path.join(srcDir, 'Subsystems', 'Продажи', 'Продажи.mdo'),
			`<mdclass:Subsystem xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="sub-1"><name>Продажи</name><synonym><key>ru</key><value>Продажи</value></synonym><content>CommonCommand.ОткрытьОтчет</content></mdclass:Subsystem>`
		);
		writeFileEnsureDir(
			path.join(srcDir, 'Subsystems', 'Скрытая', 'Скрытая.mdo'),
			`<mdclass:Subsystem xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="sub-2"><name>Скрытая</name><includeInCommandInterface>false</includeInCommandInterface><content>CommonCommand.ОткрытьОтчет</content></mdclass:Subsystem>`
		);

		// Create 210 Catalogs (>= WORKER_POOL_THRESHOLD = 200) to exercise worker_threads path
		const count = WORKER_POOL_THRESHOLD + 10;
		const headerInputs: Array<{ id: string; mdoPath: string }> = [];
		for (let i = 0; i < count; i += 1) {
			const name = `Справочник_${String(i).padStart(3, '0')}`;
			const mdoPath = path.join(srcDir, 'Catalogs', name, `${name}.mdo`);
			const cmdBlock =
				i % 50 === 0
					? `<commands uuid="cmd-${i}"><name>Печать_${i}</name><synonym><key>ru</key><value>Печать ${i}</value></synonym><commandParameterType><types>CatalogRef.${name}</types></commandParameterType></commands>`
					: '';
			writeFileEnsureDir(
				mdoPath,
				makeCatalogMdoXml({
					uuid: `10000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
					name,
					synonym: `Синоним ${i}`,
					extraBody: cmdBlock,
				})
			);
			if (i === 0) {
				// Also test separate Commands/<Cmd>/<Cmd>.mdo file
				writeFileEnsureDir(
					path.join(srcDir, 'Catalogs', name, 'Commands', 'ДопКоманда', 'ДопКоманда.mdo'),
					`<mdclass:Command xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="subcmd-1"><name>ДопКоманда</name><synonym><key>ru</key><value>Доп команда</value></synonym></mdclass:Command>`
				);
			}
			headerInputs.push({ id: `Catalog:${name}`, mdoPath });
		}

		// Worker path check (compiled worker exists in out/features/metadata/edtScannerWorker.js)
		const workerPath = resolveEdtScannerWorkerPath();
		assert.ok(workerPath && fs.existsSync(workerPath), 'Expected compiled edtScannerWorker.js to be resolvable');

		const [hdrWorkers, hdrInProc] = await Promise.all([
			scanMdoHeadersAsync(headerInputs, { useWorkers: true }),
			scanMdoHeadersAsync(headerInputs, { useWorkers: false }),
		]);
		assert.equal(hdrWorkers.length, count);
		assert.equal(hdrInProc.length, count);
		for (let i = 0; i < count; i += 1) {
			assert.equal(hdrWorkers[i].id, hdrInProc[i].id);
			assert.equal(hdrWorkers[i].header.name, hdrInProc[i].header.name);
			assert.equal(hdrWorkers[i].header.synonym, hdrInProc[i].header.synonym);
			assert.equal(hdrWorkers[i].header.uuid, hdrInProc[i].header.uuid);
		}

		const [cmdWorkers, cmdInProc] = await Promise.all([
			scanCommandsIndexAsync(srcDir, 'main', { useWorkers: true }),
			scanCommandsIndexAsync(srcDir, 'main', { useWorkers: false }),
		]);

		assert.equal(cmdWorkers.subsystems.length, 1);
		assert.equal(cmdWorkers.subsystems[0].name, 'Продажи');
		assert.equal(cmdWorkers.customGroups.length, 1);
		assert.equal(cmdWorkers.customGroups[0].section, 'navigationPanel');
		assert.ok(cmdWorkers.commands.some((c) => c.command === 'CommonCommand.ОткрытьОтчет' && c.suggestedSection === 'navigationPanel'));
		assert.ok(cmdWorkers.commands.some((c) => c.command === 'Catalog.Справочник_000.Command.Печать_0'));
		assert.ok(cmdWorkers.commands.some((c) => c.command === 'Catalog.Справочник_000.Command.ДопКоманда'));

		const sortIds = (s: typeof cmdWorkers) => s.commands.map((c) => c.command).sort();
		assert.deepEqual(sortIds(cmdWorkers), sortIds(cmdInProc));
		assert.deepEqual(cmdWorkers.objectTitles, cmdInProc.objectTitles);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('buildEdtProjectMetadataTreeAsync matches buildEdtProjectMetadataTree parity across main, CFE, and external artifacts', async () => {
	const tmp = makeTempDir('edt-tree-parity-');
	try {
		const mainSrc = path.join(tmp, 'cfg', 'MainCfg', 'src');
		const cfeSrc = path.join(tmp, 'cfe', 'MyExt', 'src');

		writeFileEnsureDir(
			path.join(mainSrc, 'Languages', 'Русский', 'Русский.mdo'),
			`<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="lang-1"><name>Русский</name><languageCode>ru</languageCode></mdclass:Language>`
		);
		writeFileEnsureDir(
			path.join(mainSrc, 'Configuration', 'Configuration.mdo'),
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">`,
				`  <name>MainCfg</name>`,
				`  <synonym><key>ru</key><value>Главная конфигурация</value></synonym>`,
				`  <version>1.2.3.4</version>`,
				`  <compatibilityMode>Version8_3_27</compatibilityMode>`,
				`  <languages>Language.Русский</languages>`,
				`  <commonModules>CommonModule.ОбщийМодуль</commonModules>`,
				`  <commonForms>CommonForm.ОбщаяФорма</commonForms>`,
				`  <commonCommands>CommonCommand.ОбщаяКоманда</commonCommands>`,
				`  <constants>Constant.Константа1</constants>`,
				`  <catalogs>Catalog.Товары</catalogs>`,
				`  <documents>Document.Заказ</documents>`,
				`  <informationRegisters>InformationRegister.Цены</informationRegisters>`,
				`</mdclass:Configuration>`,
			].join('\n')
		);
		writeFileEnsureDir(
			path.join(mainSrc, 'Configuration', 'Configuration.distr'),
			`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed"><parentConfigurationInfos providerName="AGY" configRelease="1.0" configName="Base"/><items userId="cat-1" userMode="ChangesNotAllowed"/></distributionSupport:DistributionSupport>`
		);

		writeFileEnsureDir(path.join(mainSrc, 'CommonModules', 'ОбщийМодуль', 'ОбщийМодуль.mdo'), `<mdclass:CommonModule uuid="cm-1"><name>ОбщийМодуль</name></mdclass:CommonModule>`);
		writeFileEnsureDir(path.join(mainSrc, 'CommonModules', 'ОбщийМодуль', 'Module.bsl'), '// mod');
		writeFileEnsureDir(path.join(mainSrc, 'CommonForms', 'ОбщаяФорма', 'ОбщаяФорма.mdo'), `<mdclass:CommonForm uuid="cf-1"><name>ОбщаяФорма</name></mdclass:CommonForm>`);
		writeFileEnsureDir(path.join(mainSrc, 'CommonForms', 'ОбщаяФорма', 'Form.form'), `<form:Form/>`);
		writeFileEnsureDir(path.join(mainSrc, 'CommonForms', 'ОбщаяФорма', 'Module.bsl'), '// form');
		writeFileEnsureDir(path.join(mainSrc, 'CommonCommands', 'ОбщаяКоманда', 'ОбщаяКоманда.mdo'), `<mdclass:CommonCommand uuid="cc-1"><name>ОбщаяКоманда</name></mdclass:CommonCommand>`);
		writeFileEnsureDir(path.join(mainSrc, 'CommonCommands', 'ОбщаяКоманда', 'CommandModule.bsl'), '// cmd');
		writeFileEnsureDir(path.join(mainSrc, 'Constants', 'Константа1', 'Константа1.mdo'), `<mdclass:Constant uuid="con-1"><name>Константа1</name></mdclass:Constant>`);
		writeFileEnsureDir(path.join(mainSrc, 'Constants', 'Константа1', 'ValueManagerModule.bsl'), '// val');
		writeFileEnsureDir(path.join(mainSrc, 'Catalogs', 'Товары', 'Товары.mdo'), makeCatalogMdoXml({ uuid: 'cat-1', name: 'Товары', synonym: 'Товары' }));
		writeFileEnsureDir(path.join(mainSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), '// cat');
		writeFileEnsureDir(path.join(mainSrc, 'Documents', 'Заказ', 'Заказ.mdo'), `<mdclass:Document uuid="doc-1"><name>Заказ</name><synonym><key>ru</key><value>Заказ</value></synonym></mdclass:Document>`);
		writeFileEnsureDir(path.join(mainSrc, 'Documents', 'Заказ', 'ObjectModule.bsl'), '// doc');
		writeFileEnsureDir(path.join(mainSrc, 'InformationRegisters', 'Цены', 'Цены.mdo'), `<mdclass:InformationRegister uuid="reg-1"><name>Цены</name></mdclass:InformationRegister>`);
		writeFileEnsureDir(path.join(mainSrc, 'InformationRegisters', 'Цены', 'RecordSetModule.bsl'), '// reg');

		// CFE Extension
		writeFileEnsureDir(
			path.join(cfeSrc, 'Configuration', 'Configuration.mdo'),
			[
				`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="ext-cfg-1">`,
				`  <name>MyExt</name>`,
				`  <synonym><key>ru</key><value>Мое расширение</value></synonym>`,
				`  <objectBelonging>Adopted</objectBelonging>`,
				`  <configurationExtensionCompatibilityMode>Version8_3_27</configurationExtensionCompatibilityMode>`,
				`  <catalogs>Catalog.Товары</catalogs>`,
				`</mdclass:Configuration>`,
			].join('\n')
		);
		writeFileEnsureDir(
			path.join(cfeSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeCatalogMdoXml({ uuid: 'ext-cat-1', name: 'Товары', synonym: 'Товары (CFE)', objectBelonging: 'Adopted' })
		);
		writeFileEnsureDir(path.join(cfeSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), '// ext');

		// External DataProcessor
		writeFileEnsureDir(
			path.join(tmp, 'ExternalDataProcessors', 'МояОбработка', 'МояОбработка.mdo'),
			`<mdclass:ExternalDataProcessor xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="epf-1"><name>МояОбработка</name><synonym><key>ru</key><value>Моя обработка</value></synonym></mdclass:ExternalDataProcessor>`
		);
		writeFileEnsureDir(path.join(tmp, 'ExternalDataProcessors', 'МояОбработка', 'ObjectModule.bsl'), '// epf');

		const syncTree = buildEdtProjectMetadataTree(tmp);
		const asyncTree = await buildEdtProjectMetadataTreeAsync(tmp);
		const stripUndefined = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

		assert.equal(asyncTree.projectRoot, syncTree.projectRoot);
		assert.equal(asyncTree.mainSchemaVersion, syncTree.mainSchemaVersion);
		assert.equal(asyncTree.mainSchemaVersionFlag, syncTree.mainSchemaVersionFlag);
		assert.equal(asyncTree.sources.length, syncTree.sources.length);

		for (let i = 0; i < syncTree.sources.length; i += 1) {
			const s = syncTree.sources[i];
			const a = asyncTree.sources[i];
			assert.equal(a.id, s.id);
			assert.equal(a.kind, s.kind);
			assert.equal(a.label, s.label);
			assert.equal(a.support, s.support);
			assert.equal(a.supportEditingEnabled, s.supportEditingEnabled);
			assert.equal(a.supportGeneration, s.supportGeneration);
			assert.deepEqual(stripUndefined(a.groups), stripUndefined(s.groups));
		}
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
