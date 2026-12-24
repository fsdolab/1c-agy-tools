/**
 * Pure-Node тесты `buildErGraphFromIndex` над `WorkspaceMetadataIndex` / `IMetadataIndexReader`
 * и обхода Focus Depth 0..3 на временной EDT-фикстуре.
 *
 * Запуск: npm run compile && node --test out/test/metadata/erGraphBuilder.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, test } from 'node:test';
import { buildErGraphFromIndex, detectErProjectFormats } from '../../features/metadata/erGraphBuilder';
import { buildSubgraph, type ErScope } from '../../features/metadata/erModel';
import { WorkspaceMetadataIndex } from '../../features/metadata/workspaceMetadataIndex';
import {
	METADATA_INDEX_FORMAT_VERSION,
	type CommandsIndexSnapshot,
	type CompactCatalogSource,
	type IMetadataIndexReader,
	type MetadataIndexManifest,
	type ObjectStructureSummary,
} from '../../shared/metadataIndexContract';

function writeFileEnsureDir(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function createEdtFixtureProject(rootDir: string): void {
	const srcDir = path.join(rootDir, 'src');

	writeFileEnsureDir(
		path.join(srcDir, 'Languages', 'Русский', 'Русский.mdo'),
		`<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000002"><name>Русский</name><languageCode>ru</languageCode></mdclass:Language>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Configuration', 'Configuration.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">
  <name>ErFixtureCfg</name>
  <synonym><key>ru</key><value>Тест ER</value></synonym>
  <compatibilityMode>Version8_3_27</compatibilityMode>
  <languages>Language.Русский</languages>
  <subsystems>Subsystem.Продажи</subsystems>
  <roles>Role.Менеджер</roles>
  <commonModules>CommonModule.ОбработкаСобытий</commonModules>
  <commonAttributes>CommonAttribute.Организация</commonAttributes>
  <exchangePlans>ExchangePlan.ОбменСФилиалом</exchangePlans>
  <filterCriteria>FilterCriterion.ОтборПоКонтрагенту</filterCriteria>
  <eventSubscriptions>EventSubscription.ПриЗаписиЗаказа</eventSubscriptions>
  <scheduledJobs>ScheduledJob.РегламентноеОбновление</scheduledJobs>
  <functionalOptions>FunctionalOption.ИспользоватьЗаказы</functionalOptions>
  <definedTypes>DefinedType.КонтрагентИлиДоговор</definedTypes>
  <commonCommands>CommonCommand.ПечатьЗаказа</commonCommands>
  <constants>Constant.ИспользоватьЗаказы</constants>
  <catalogs>Catalog.Контрагенты</catalogs>
  <catalogs>Catalog.Валюты</catalogs>
  <catalogs>Catalog.Договоры</catalogs>
  <documents>Document.Заказ</documents>
  <documents>Document.Счет</documents>
  <documentJournals>DocumentJournal.ЖурналЗаказов</documentJournals>
  <sequences>Sequence.ПоследовательностьЗаказов</sequences>
  <enums>Enum.ВидыКонтактов</enums>
  <accumulationRegisters>AccumulationRegister.ОстаткиТоваров</accumulationRegisters>
</mdclass:Configuration>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Catalogs', 'Валюты', 'Валюты.mdo'),
		`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="10000000-0000-0000-0000-000000000001"><name>Валюты</name><synonym><key>ru</key><value>Валюты</value></synonym></mdclass:Catalog>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Enums', 'ВидыКонтактов', 'ВидыКонтактов.mdo'),
		`<mdclass:Enum xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="10000000-0000-0000-0000-000000000002"><name>ВидыКонтактов</name><synonym><key>ru</key><value>Виды контактов</value></synonym></mdclass:Enum>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="10000000-0000-0000-0000-000000000003">
  <name>Контрагенты</name>
  <synonym><key>ru</key><value>Контрагенты</value></synonym>
  <attributes uuid="10000000-0000-0000-0000-000000000103">
    <name>ОсновнаяВалюта</name>
    <type><types>CatalogRef.Валюты</types></type>
  </attributes>
  <tabularSections uuid="10000000-0000-0000-0000-000000000203">
    <name>Контакты</name>
    <attributes uuid="10000000-0000-0000-0000-000000000303">
      <name>ВидКонтакта</name>
      <type><types>EnumRef.ВидыКонтактов</types></type>
    </attributes>
  </tabularSections>
</mdclass:Catalog>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Catalogs', 'Договоры', 'Договоры.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="10000000-0000-0000-0000-000000000004">
  <name>Договоры</name>
  <owners>Catalog.Контрагенты</owners>
</mdclass:Catalog>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Documents', 'Счет', 'Счет.mdo'),
		`<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="20000000-0000-0000-0000-000000000001"><name>Счет</name></mdclass:Document>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Documents', 'Заказ', 'Заказ.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="20000000-0000-0000-0000-000000000002">
  <name>Заказ</name>
  <synonym><key>ru</key><value>Заказ клиента</value></synonym>
  <attributes uuid="20000000-0000-0000-0000-000000000102">
    <name>Контрагент</name>
    <type><types>CatalogRef.Контрагенты</types></type>
  </attributes>
  <basedOn>Document.Счет</basedOn>
  <registerRecords>AccumulationRegister.ОстаткиТоваров</registerRecords>
</mdclass:Document>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'AccumulationRegisters', 'ОстаткиТоваров', 'ОстаткиТоваров.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:AccumulationRegister xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="30000000-0000-0000-0000-000000000001">
  <name>ОстаткиТоваров</name>
  <dimensions uuid="30000000-0000-0000-0000-000000000101">
    <name>Контрагент</name>
    <type><types>CatalogRef.Контрагенты</types></type>
  </dimensions>
  <resources uuid="30000000-0000-0000-0000-000000000201">
    <name>Валюта</name>
    <type><types>CatalogRef.Валюты</types></type>
  </resources>
</mdclass:AccumulationRegister>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'DocumentJournals', 'ЖурналЗаказов', 'ЖурналЗаказов.mdo'),
		`<mdclass:DocumentJournal xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000001"><name>ЖурналЗаказов</name><registeredDocuments>Document.Заказ</registeredDocuments></mdclass:DocumentJournal>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Sequences', 'ПоследовательностьЗаказов', 'ПоследовательностьЗаказов.mdo'),
		`<mdclass:Sequence xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000002"><name>ПоследовательностьЗаказов</name><documents>Document.Заказ</documents></mdclass:Sequence>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'DefinedTypes', 'КонтрагентИлиДоговор', 'КонтрагентИлиДоговор.mdo'),
		`<mdclass:DefinedType xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000003"><name>КонтрагентИлиДоговор</name><type><types>CatalogRef.Контрагенты</types><types>CatalogRef.Договоры</types></type></mdclass:DefinedType>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'FilterCriteria', 'ОтборПоКонтрагенту', 'ОтборПоКонтрагенту.mdo'),
		`<mdclass:FilterCriterion xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000004"><name>ОтборПоКонтрагенту</name><type><types>CatalogRef.Контрагенты</types></type><content>Document.Заказ.Attribute.Контрагент</content></mdclass:FilterCriterion>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'ExchangePlans', 'ОбменСФилиалом', 'ОбменСФилиалом.mdo'),
		`<mdclass:ExchangePlan xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000005"><name>ОбменСФилиалом</name><content><mdObject>Catalog.Контрагенты</mdObject><autoRecord>Allow</autoRecord></content></mdclass:ExchangePlan>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'CommonAttributes', 'Организация', 'Организация.mdo'),
		`<mdclass:CommonAttribute xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000006"><name>Организация</name><content><metadata>Document.Заказ</metadata><use>Use</use></content></mdclass:CommonAttribute>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'CommonModules', 'ОбработкаСобытий', 'ОбработкаСобытий.mdo'),
		`<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000007"><name>ОбработкаСобытий</name><server>true</server></mdclass:CommonModule>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'EventSubscriptions', 'ПриЗаписиЗаказа', 'ПриЗаписиЗаказа.mdo'),
		`<mdclass:EventSubscription xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000008"><name>ПриЗаписиЗаказа</name><source><types>DocumentObject.Заказ</types></source><event>OnWrite</event><handler>CommonModule.ОбработкаСобытий.Обработать</handler></mdclass:EventSubscription>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'ScheduledJobs', 'РегламентноеОбновление', 'РегламентноеОбновление.mdo'),
		`<mdclass:ScheduledJob xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000009"><name>РегламентноеОбновление</name><methodName>CommonModule.ОбработкаСобытий.Выполнить</methodName><use>true</use></mdclass:ScheduledJob>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Constants', 'ИспользоватьЗаказы', 'ИспользоватьЗаказы.mdo'),
		`<mdclass:Constant xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000010"><name>ИспользоватьЗаказы</name></mdclass:Constant>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'FunctionalOptions', 'ИспользоватьЗаказы', 'ИспользоватьЗаказы.mdo'),
		`<mdclass:FunctionalOption xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000011"><name>ИспользоватьЗаказы</name><location>Constant.ИспользоватьЗаказы</location><content>Document.Заказ</content></mdclass:FunctionalOption>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'CommonCommands', 'ПечатьЗаказа', 'ПечатьЗаказа.mdo'),
		`<mdclass:CommonCommand xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000012"><name>ПечатьЗаказа</name><commandParameterType><types>DocumentRef.Заказ</types></commandParameterType></mdclass:CommonCommand>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Roles', 'Менеджер', 'Менеджер.mdo'),
		`<mdclass:Role xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="40000000-0000-0000-0000-000000000013"><name>Менеджер</name></mdclass:Role>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Roles', 'Менеджер', 'Rights.rights'),
		`<?xml version="1.0" encoding="UTF-8"?>
<Rights xmlns="http://v8.1c.ru/8.2/roles" xsi:type="Rights" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <setForNewObjects>false</setForNewObjects>
  <setForAttributesByDefault>true</setForAttributesByDefault>
  <independentRightsOfChildObjects>false</independentRightsOfChildObjects>
  <object>
    <name>Document.Заказ</name>
    <right><name>Read</name><value>true</value></right>
  </object>
</Rights>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Subsystems', 'Продажи', 'Продажи.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Subsystem xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="50000000-0000-0000-0000-000000000001">
  <name>Продажи</name>
  <synonym><key>ru</key><value>Продажи</value></synonym>
  <includeInCommandInterface>true</includeInCommandInterface>
  <content>Document.Заказ</content>
  <content>Catalog.Контрагенты</content>
  <subsystems>Subsystem.Продажи.Subsystem.СкрытаяПодсистема</subsystems>
</mdclass:Subsystem>`
	);

	writeFileEnsureDir(
		path.join(srcDir, 'Subsystems', 'Продажи', 'Subsystems', 'СкрытаяПодсистема', 'СкрытаяПодсистема.mdo'),
		`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Subsystem xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="50000000-0000-0000-0000-000000000002">
  <name>СкрытаяПодсистема</name>
  <synonym><key>ru</key><value>Скрытая подсистема</value></synonym>
  <includeInCommandInterface>false</includeInCommandInterface>
  <content>Catalog.Договоры</content>
</mdclass:Subsystem>`
	);
}

describe('erGraphBuilder: построение ER-графа из индекса', () => {
	test('buildErGraphFromIndex строит полный граф над WorkspaceMetadataIndex и раскрывает Focus Depth 0..3', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'er-graph-builder-'));
		try {
			const projectRoot = path.join(tmp, 'proj');
			const indexRoot = path.join(tmp, 'idx');
			createEdtFixtureProject(projectRoot);

			const formats = await detectErProjectFormats(projectRoot);
			assert.equal(formats.hasEdt, true);
			assert.equal(formats.hasDesigner, false);

			const index = new WorkspaceMetadataIndex({
				projectRoot,
				indexRoot,
				useWorkers: false,
				backgroundRevalidate: false,
			});

			const graph = await buildErGraphFromIndex(index, { projectRoot });
			assert.equal(graph.mainSchemaVersion, '8.3.27');
			assert.ok(graph.nodeCount >= 21, `Ожидалось >=21 узлов, получено ${graph.nodeCount}`);

			const nodeKeys = new Set(graph.nodes.map((n) => n.key));
			assert.ok(nodeKeys.has('Subsystem.СкрытаяПодсистема'), 'вложенная подсистема с includeInCommandInterface=false должна попасть в граф');
			assert.ok(nodeKeys.has('CommonCommand.ПечатьЗаказа'));

			const contractsNode = graph.nodes.find((n) => n.key === 'Catalog.Договоры');
			assert.ok(contractsNode?.subsystemKeys.includes('Subsystem.СкрытаяПодсистема'));

			const hasEdge = (src: string, tgt: string, kind: string): boolean =>
				graph.edges.some((e) => e.sourceKey === src && e.targetKey === tgt && e.kind === kind);

			assert.ok(hasEdge('Catalog.Контрагенты', 'Catalog.Валюты', 'typeComposite'));
			assert.ok(hasEdge('Catalog.Контрагенты', 'Enum.ВидыКонтактов', 'typeComposite'));
			assert.ok(hasEdge('Catalog.Договоры', 'Catalog.Контрагенты', 'catalogOwners'));
			assert.ok(hasEdge('Document.Заказ', 'AccumulationRegister.ОстаткиТоваров', 'documentPostingRegisters'));
			assert.ok(hasEdge('Document.Заказ', 'Document.Счет', 'documentBasedOn'));
			assert.ok(hasEdge('AccumulationRegister.ОстаткиТоваров', 'Catalog.Контрагенты', 'registerDimensionType'));
			assert.ok(hasEdge('AccumulationRegister.ОстаткиТоваров', 'Catalog.Валюты', 'registerResourceType'));
			assert.ok(hasEdge('DocumentJournal.ЖурналЗаказов', 'Document.Заказ', 'documentJournalEntries'));
			assert.ok(hasEdge('Sequence.ПоследовательностьЗаказов', 'Document.Заказ', 'sequenceDocuments'));
			assert.ok(hasEdge('FilterCriterion.ОтборПоКонтрагенту', 'Catalog.Контрагенты', 'filterCriterionType'));
			assert.ok(hasEdge('FilterCriterion.ОтборПоКонтрагенту', 'Document.Заказ', 'filterCriterionContent'));
			assert.ok(hasEdge('ExchangePlan.ОбменСФилиалом', 'Catalog.Контрагенты', 'exchangePlanContent'));
			assert.ok(hasEdge('CommonAttribute.Организация', 'Document.Заказ', 'commonAttributeUsage'));
			assert.ok(hasEdge('EventSubscription.ПриЗаписиЗаказа', 'Document.Заказ', 'subscriptionSource'));
			assert.ok(hasEdge('EventSubscription.ПриЗаписиЗаказа', 'CommonModule.ОбработкаСобытий', 'subscriptionHandler'));
			assert.ok(hasEdge('ScheduledJob.РегламентноеОбновление', 'CommonModule.ОбработкаСобытий', 'scheduledJobHandler'));
			assert.ok(hasEdge('FunctionalOption.ИспользоватьЗаказы', 'Constant.ИспользоватьЗаказы', 'functionalOptionLocation'));
			assert.ok(hasEdge('FunctionalOption.ИспользоватьЗаказы', 'Document.Заказ', 'functionalOptionAffected'));
			assert.ok(hasEdge('CommonCommand.ПечатьЗаказа', 'Document.Заказ', 'commandParameterType'));
			assert.ok(hasEdge('Role.Менеджер', 'Document.Заказ', 'roleObjectRights'));
			assert.ok(hasEdge('Subsystem.Продажи', 'Document.Заказ', 'subsystemMembership'));
			assert.ok(hasEdge('Subsystem.Продажи', 'Subsystem.СкрытаяПодсистема', 'subsystemNesting'));
			assert.ok(hasEdge('Subsystem.СкрытаяПодсистема', 'Catalog.Договоры', 'subsystemMembership'));

			// Проверка Focus Depth 0..3
			const makeScope = (hops: number): ErScope => ({
				kind: 'selection',
				label: 'Enum.ВидыКонтактов',
				seeds: ['Enum.ВидыКонтактов'],
				hops,
				objectTypes: [],
				relationKinds: null,
			});
			const sub0 = buildSubgraph(graph, makeScope(0));
			const sub1 = buildSubgraph(graph, makeScope(1));
			const sub2 = buildSubgraph(graph, makeScope(2));
			const sub3 = buildSubgraph(graph, makeScope(3));

			assert.deepEqual(sub0.nodes.map((n) => n.key), ['Enum.ВидыКонтактов']);
			assert.ok(sub1.nodes.some((n) => n.key === 'Catalog.Контрагенты'));
			assert.ok(sub2.nodes.some((n) => n.key === 'Document.Заказ'));
			assert.ok(sub3.nodes.some((n) => n.key === 'Document.Счет'));
			assert.ok(sub0.nodes.length < sub1.nodes.length);
			assert.ok(sub1.nodes.length < sub2.nodes.length);
			assert.ok(sub2.nodes.length <= sub3.nodes.length);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('buildErGraphFromIndex использует шарды ObjectStructureSummary и CommandsIndexSnapshot без файлов на диске', async () => {
		const catalog: CompactCatalogSource = {
			kind: 'main',
			id: 'main',
			label: 'Mock',
			configurationXmlRelativePath: 'src/Configuration/Configuration.mdo',
			metadataRootRelativePath: 'src',
			schemaVersion: '8.3.27',
			compatMode: 'Version8_3_27',
			itemsByType: {
				Document: [{ objectType: 'Document', name: 'АвансовыйОтчет', relativePath: 'src/Documents/АвансовыйОтчет/АвансовыйОтчет.mdo' }],
				Catalog: [{ objectType: 'Catalog', name: 'Сотрудники', relativePath: 'src/Catalogs/Сотрудники/Сотрудники.mdo' }],
				CommonCommand: [{ objectType: 'CommonCommand', name: 'Выгрузить', relativePath: 'src/CommonCommands/Выгрузить/Выгрузить.mdo' }],
			},
		};
		const manifest: MetadataIndexManifest = {
			formatVersion: METADATA_INDEX_FORMAT_VERSION,
			projectRoot: 'virtual://proj',
			updatedAt: 1,
			sources: [
				{
					id: 'main',
					kind: 'main',
					configMdoRelPath: 'src/Configuration/Configuration.mdo',
					configMdoMtimeMs: 1,
					configMdoSize: 1,
					objectCount: 3,
					shardKinds: ['Document'],
				},
			],
		};
		const docSummary: ObjectStructureSummary = {
			kind: 'document',
			internalName: 'АвансовыйОтчет',
			attributes: [{ name: 'Подотчетник', type: 'CatalogRef.Сотрудники' }],
			tabularSections: [],
			forms: [],
			templates: [],
			commands: [],
		};
		const commandsSnap: CommandsIndexSnapshot = {
			version: METADATA_INDEX_FORMAT_VERSION,
			sourceId: 'main',
			generatedAt: 1,
			commands: [
				{
					command: 'CommonCommand.Выгрузить',
					name: 'Выгрузить',
					title: 'Выгрузить',
					sourceKind: 'CommonCommand',
					group: 'ActionsPanelTools',
					representation: 'Auto',
					toolTip: '',
					suggestedSection: 'commandBar',
					parameterTypes: ['DocumentRef.АвансовыйОтчет'],
				},
			],
			objectTitles: {},
			customGroups: [],
			subsystems: [],
		};

		const reader: IMetadataIndexReader = {
			readManifest: async () => manifest,
			readCatalog: async (id) => (id === 'main' ? catalog : undefined),
			readSupportRules: async () => undefined,
			readCommands: async (id) => (id === 'main' ? commandsSnap : undefined),
			readShard: async (id, kind) =>
				id === 'main' && kind === 'Document' ? { АвансовыйОтчет: docSummary } : undefined,
		};

		const graph = await buildErGraphFromIndex(reader, { projectRoot: 'virtual://proj' });
		assert.equal(graph.nodeCount, 3);
		assert.ok(
			graph.edges.some(
				(e) =>
					e.sourceKey === 'Document.АвансовыйОтчет' &&
					e.targetKey === 'Catalog.Сотрудники' &&
					e.kind === 'typeComposite'
			)
		);
		assert.ok(
			graph.edges.some(
				(e) =>
					e.sourceKey === 'CommonCommand.Выгрузить' &&
					e.targetKey === 'Document.АвансовыйОтчет' &&
					e.kind === 'commandParameterType'
			)
		);
	});
});
