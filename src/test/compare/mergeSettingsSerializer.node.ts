import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	createCompareSession,
	expandNodeDeep,
	setCorrespondence,
	setNodeMergeRule,
	setNodeReviewed,
} from '../../features/compare/compareEngine';
import {
	applyImportedMergeSettings,
	exportEdtMergeSettingsToFile,
	getAppliedDeepSettings,
	importMergeSettingsFromPath,
	parseConfiguratorMergeSettingsXml,
	parseEdtMergeSettingsXml,
	serializeEdtMergeSettings,
} from '../../features/compare/mergeSettingsSerializer';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function writeConfigSkeleton(srcDir: string): void {
	writeFile(
		path.join(srcDir, 'Configuration', 'Configuration.mdo'),
		[
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cfg-1">',
			'  <name>Конфигурация</name>',
			'  <version>1.0.0.1</version>',
			'</mdclass:Configuration>',
		].join('\n')
	);
}

test('EDT <Settings Format_version="2.0"> round-trip preserves Correspondences, MergeSettings, deep rules, and CDATA custom BSL', async () => {
	const tmp = makeTempDir('agy-ms-edt-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		const ancSrc = path.join(tmp, 'anc', 'src');
		writeConfigSkeleton(mainSrc);
		writeConfigSkeleton(otherSrc);
		writeConfigSkeleton(ancSrc);

		// Переименованный объект для ручного соответствия
		writeFile(
			path.join(mainSrc, 'Catalogs', 'СтарыйСпр', 'СтарыйСпр.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-old"><name>СтарыйСпр</name><codeLength>9</codeLength></mdclass:Catalog>'
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'НовыйСпр', 'НовыйСпр.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-new"><name>НовыйСпр</name><codeLength>11</codeLength></mdclass:Catalog>'
		);

		// Конфликтный объект с BSL и реквизитами
		const makeCat = (len: number, attrType: string) =>
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="u-tov">',
				'  <name>Товары</name>',
				`  <codeLength>${len}</codeLength>`,
				`  <attributes uuid="a-1"><name>КодДоп</name><type><types>${attrType}</types></type></attributes>`,
				'</mdclass:Catalog>',
			].join('\n');

		writeFile(path.join(ancSrc, 'Catalogs', 'Товары', 'Товары.mdo'), makeCat(9, 'String'));
		writeFile(path.join(mainSrc, 'Catalogs', 'Товары', 'Товары.mdo'), makeCat(10, 'String'));
		writeFile(path.join(otherSrc, 'Catalogs', 'Товары', 'Товары.mdo'), makeCat(12, 'Number'));

		writeFile(path.join(ancSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 1;\nКонецПроцедуры');
		writeFile(path.join(mainSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 2;\nКонецПроцедуры');
		writeFile(path.join(otherSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 3;\nКонецПроцедуры');

		const session1 = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			ancestor: ancSrc,
			options: { mode: 'threeWay', matchingStrategy: 'NAME', useWorkers: false },
		});

		const paired = setCorrespondence(session1, 'Catalog.СтарыйСпр', 'Catalog.НовыйСпр');
		setNodeMergeRule(session1, paired.id, 'MERGE_PREFER_OTHER');
		setNodeReviewed(session1, paired.id, true);

		const tovDetail = await expandNodeDeep(session1, 'Catalog.Товары');
		const codeLenProp = tovDetail.properties.find((p) => p.key === 'codeLength');
		assert.ok(codeLenProp);
		codeLenProp.mergeRule = 'TAKE_OTHER';

		const bslSec = tovDetail.bslFiles[0].compare.sections[0];
		bslSec.mergeRule = 'TAKE_OTHER';

		const customBsl = 'Процедура Тест()\n    // ]]> тест CDATA\n    А = 42;\nКонецПроцедуры';
		setNodeMergeRule(session1, 'Catalog.Товары', 'CUSTOM_MERGE', customBsl, 'ObjectModule.bsl');
		setNodeReviewed(session1, 'Catalog.Товары', true);

		const settingsFile = path.join(tmp, 'merge-settings.xml');
		await exportEdtMergeSettingsToFile(session1, settingsFile);
		const xml = fs.readFileSync(settingsFile, 'utf8');
		assert.ok(xml.includes('<Settings Format_version="2.0"'));
		assert.ok(xml.includes('<Correspondences>'));
		assert.ok(xml.includes('<MergeSettings>'));

		const parsed = parseEdtMergeSettingsXml(xml);
		assert.equal(parsed.format, 'edt-v2');
		assert.equal(parsed.formatVersion, '2.0');
		assert.equal(parsed.correspondences.length, 1);
		assert.equal(parsed.correspondences[0].mainId, 'Catalog.СтарыйСпр');
		assert.equal(parsed.correspondences[0].otherId, 'Catalog.НовыйСпр');

		// Применяем в свежей сессии через importMergeSettingsFromPath
		const session2 = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			ancestor: ancSrc,
			options: { mode: 'threeWay', matchingStrategy: 'NAME', useWorkers: false },
		});
		const imported = await importMergeSettingsFromPath(settingsFile);
		const applyRes = applyImportedMergeSettings(session2, imported);

		assert.equal(applyRes.correspondencesApplied, 1);
		assert.ok(applyRes.objectsMatched >= 2);

		const restoredPair = session2.nodeById.get('Catalog.СтарыйСпр::Catalog.НовыйСпр');
		assert.ok(restoredPair);
		assert.equal(restoredPair.manualPaired, true);
		assert.equal(restoredPair.mergeRule, 'MERGE_PREFER_OTHER');
		assert.equal(restoredPair.reviewed, true);

		const restoredTov = session2.nodeById.get('Catalog.Товары');
		assert.ok(restoredTov);
		assert.equal(restoredTov.mergeRule, 'CUSTOM_MERGE');
		assert.equal(restoredTov.reviewed, true);
		assert.equal(restoredTov.customMergedFiles?.['ObjectModule.bsl'], customBsl);
		assert.equal(getAppliedDeepSettings(session2, 'Catalog.Товары')?.properties?.[0]?.mergeRule, 'TAKE_OTHER');

		// Также проверяем прямой serializeEdtMergeSettings
		const xml2 = serializeEdtMergeSettings(session2);
		assert.ok(xml2.includes('Catalog.СтарыйСпр::Catalog.НовыйСпр'));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('Configurator merge settings XML parses from single file and directory and maps onto CompareSession', async () => {
	const tmp = makeTempDir('agy-ms-cfg-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		writeConfigSkeleton(mainSrc);
		writeConfigSkeleton(otherSrc);

		writeFile(
			path.join(mainSrc, 'Catalogs', 'Валюты', 'Валюты.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-1"><name>Валюты</name><codeLength>3</codeLength></mdclass:Catalog>'
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Валюты', 'Валюты.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-1"><name>Валюты</name><codeLength>5</codeLength></mdclass:Catalog>'
		);
		writeFile(
			path.join(mainSrc, 'Documents', 'Заказ', 'Заказ.mdo'),
			'<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="d-1"><name>Заказ</name></mdclass:Document>'
		);
		writeFile(
			path.join(otherSrc, 'Documents', 'Заказ', 'Заказ.mdo'),
			'<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="d-1"><name>Заказ</name><numberLength>11</numberLength></mdclass:Document>'
		);
		writeFile(
			path.join(mainSrc, 'CommonModules', 'ОбщегоНазначения', 'ОбщегоНазначения.mdo'),
			'<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="m-1"><name>ОбщегоНазначения</name></mdclass:CommonModule>'
		);
		writeFile(
			path.join(otherSrc, 'CommonModules', 'ОбщегоНазначения', 'ОбщегоНазначения.mdo'),
			'<mdclass:CommonModule xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="m-1"><name>ОбщегоНазначения</name><server>true</server></mdclass:CommonModule>'
		);

		const singleFileXml = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<Settings>',
			'  <Objects>',
			'    <Object fullName="Справочник.Валюты" mode="GetFromFile" orderMode="GetFromFile" />',
			'    <Object fullName="Документ.Заказ" mode="MergePreferFile">',
			'      <Properties><Property name="numberLength" mode="TakeFromFile" /></Properties>',
			'    </Object>',
			'    <Object fullName="CommonModule.ОбщегоНазначения" mode="DoNotChange" />',
			'  </Objects>',
			'</Settings>',
		].join('\n');

		const parsedSingle = parseConfiguratorMergeSettingsXml(singleFileXml);
		assert.equal(parsedSingle.format, 'configurator');
		assert.equal(parsedSingle.objects.find((o) => o.id === 'Catalog.Валюты')?.mergeRule, 'TAKE_OTHER');
		assert.equal(parsedSingle.objects.find((o) => o.id === 'Catalog.Валюты')?.orderSide, 'other');
		assert.equal(parsedSingle.objects.find((o) => o.id === 'Document.Заказ')?.mergeRule, 'MERGE_PREFER_OTHER');
		assert.equal(parsedSingle.objects.find((o) => o.id === 'CommonModule.ОбщегоНазначения')?.mergeRule, 'SKIP');

		// Каталог настроек Конфигуратора с несколькими XML-файлами
		const settingsDir = path.join(tmp, 'cfg-settings-dir');
		writeFile(
			path.join(settingsDir, '01_catalogs.xml'),
			'<?xml version="1.0" encoding="UTF-8"?><MergeSettings><Rule object="Справочник.Валюты" action="TakeFromMain" /></MergeSettings>'
		);
		writeFile(
			path.join(settingsDir, 'sub', '02_docs.xml'),
			'<?xml version="1.0" encoding="UTF-8"?><MergeSettings><MetadataObject><FullName>Документ.Заказ</FullName><MergeMode>Merge</MergeMode></MetadataObject><Rule object="ОбщийМодуль.ОбщегоНазначения" action="GetFromFile" /></MergeSettings>'
		);

		const fromDir = await importMergeSettingsFromPath(settingsDir);
		assert.equal(fromDir.format, 'configurator');
		assert.equal(fromDir.objects.length, 3);

		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', matchingStrategy: 'UUID_THEN_NAME', useWorkers: false },
		});
		const applied = applyImportedMergeSettings(session, fromDir);
		assert.equal(applied.objectsMatched, 3);
		assert.equal(session.nodeById.get('Catalog.Валюты')?.mergeRule, 'TAKE_MAIN');
		assert.equal(session.nodeById.get('Document.Заказ')?.mergeRule, 'MERGE');
		assert.equal(session.nodeById.get('CommonModule.ОбщегоНазначения')?.mergeRule, 'TAKE_OTHER');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
