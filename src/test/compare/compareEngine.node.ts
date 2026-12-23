import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	applyErpUpgradePreset,
	breakCorrespondence,
	createCompareSession,
	expandNodeDeep,
	filterCompareNodes,
	setCorrespondence,
	setNodeMergeRule,
	setNodeReviewed,
} from '../../features/compare/compareEngine';
import {
	resolveCompareSource,
	type CompareCommandExecutor,
} from '../../features/compare/compareSourceResolver';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function writeEdtConfigSkeleton(
	srcDir: string,
	opts: {
		readonly name?: string;
		readonly version?: string;
		readonly distrXml?: string;
	} = {}
): void {
	writeFile(
		path.join(srcDir, 'Configuration', 'Configuration.mdo'),
		[
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">',
			`  <name>${opts.name ?? 'ТестКонфигурация'}</name>`,
			`  <version>${opts.version ?? '1.0.0.1'}</version>`,
			'</mdclass:Configuration>',
		].join('\n')
	);
	if (opts.distrXml) {
		writeFile(path.join(srcDir, 'Configuration', 'Configuration.distr'), opts.distrXml);
	}
}

function makeCatalogMdo(opts: {
	readonly uuid: string;
	readonly name: string;
	readonly synonym?: string;
	readonly codeLength?: number;
	readonly attributes?: ReadonlyArray<{ readonly uuid: string; readonly name: string; readonly type?: string }>;
	readonly predefinedItems?: ReadonlyArray<{ readonly id: string; readonly name: string; readonly code: string; readonly description: string }>;
}): string {
	const attrs = (opts.attributes ?? [])
		.map(
			(a) =>
				`  <attributes uuid="${a.uuid}">\n    <name>${a.name}</name>\n    <type><types>${a.type ?? 'String'}</types></type>\n  </attributes>`
		)
		.join('\n');
	const pred =
		opts.predefinedItems && opts.predefinedItems.length > 0
			? `  <predefined>\n${opts.predefinedItems
					.map(
						(p) =>
							`    <items id="${p.id}">\n      <name>${p.name}</name>\n      <description>${p.description}</description>\n      <code>${p.code}</code>\n    </items>`
					)
					.join('\n')}\n  </predefined>`
			: '';

	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="${opts.uuid}">`,
		`  <name>${opts.name}</name>`,
		`  <synonym><key>ru</key><value>${opts.synonym ?? opts.name}</value></synonym>`,
		`  <codeLength>${opts.codeLength ?? 9}</codeLength>`,
		attrs,
		pred,
		'</mdclass:Catalog>',
	]
		.filter(Boolean)
		.join('\n');
}

test('3-way compare classifies twiceChanged conflicts vs same, support rules, ERP preset, and filter counts', async () => {
	const tmp = makeTempDir('agy-cmp-3way-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		const ancSrc = path.join(tmp, 'anc', 'src');

		const distrXml = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">',
			'  <parentConfigurationInfos providerName="1C" configRelease="2.5.17" configName="ERP"/>',
			'  <items userId="11111111-1111-1111-1111-111111111111" userMode="ChangesNotAllowed"/>',
			'  <items userId="22222222-2222-2222-2222-222222222222" userMode="ChangesAllowed"/>',
			'  <items userId="33333333-3333-3333-3333-333333333333" userMode="ChangesAllowed"/>',
			'  <items userId="44444444-4444-4444-4444-444444444444" userMode="ChangesNotAllowed"/>',
			'  <items userId="55555555-5555-5555-5555-555555555555" userMode="ChangesAllowed"/>',
			'</distributionSupport:DistributionSupport>',
		].join('\n');

		writeEdtConfigSkeleton(ancSrc, { distrXml });
		writeEdtConfigSkeleton(mainSrc, { distrXml });
		writeEdtConfigSkeleton(otherSrc, { distrXml });

		// 1. ONLY_OTHER_CHANGED (locked vendor object updated in Other, untouched in Main)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Валюты', 'Валюты.mdo'),
			makeCatalogMdo({ uuid: '11111111-1111-1111-1111-111111111111', name: 'Валюты', codeLength: 3 })
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Валюты', 'Валюты.mdo'),
			makeCatalogMdo({ uuid: '11111111-1111-1111-1111-111111111111', name: 'Валюты', codeLength: 3 })
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Валюты', 'Валюты.mdo'),
			makeCatalogMdo({ uuid: '11111111-1111-1111-1111-111111111111', name: 'Валюты', codeLength: 5 })
		);

		// 2. CONFLICTING_CHANGES (twiceChanged: Main != Ancestor && Other != Ancestor && Main != Other)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Номенклатура', 'Номенклатура.mdo'),
			makeCatalogMdo({ uuid: '22222222-2222-2222-2222-222222222222', name: 'Номенклатура' })
		);
		writeFile(path.join(ancSrc, 'Catalogs', 'Номенклатура', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 1;\nКонецПроцедуры');
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Номенклатура', 'Номенклатура.mdo'),
			makeCatalogMdo({ uuid: '22222222-2222-2222-2222-222222222222', name: 'Номенклатура' })
		);
		writeFile(path.join(mainSrc, 'Catalogs', 'Номенклатура', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 2;\nКонецПроцедуры');
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Номенклатура', 'Номенклатура.mdo'),
			makeCatalogMdo({ uuid: '22222222-2222-2222-2222-222222222222', name: 'Номенклатура' })
		);
		writeFile(path.join(otherSrc, 'Catalogs', 'Номенклатура', 'ObjectModule.bsl'), 'Процедура Тест()\n    А = 3;\nКонецПроцедуры');

		// 3. TWICE_CHANGED_SAME (Main == Other != Ancestor)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
			makeCatalogMdo({ uuid: '33333333-3333-3333-3333-333333333333', name: 'Контрагенты', codeLength: 9 })
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
			makeCatalogMdo({ uuid: '33333333-3333-3333-3333-333333333333', name: 'Контрагенты', codeLength: 11 })
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Контрагенты', 'Контрагенты.mdo'),
			makeCatalogMdo({ uuid: '33333333-3333-3333-3333-333333333333', name: 'Контрагенты', codeLength: 11 })
		);

		// 4. ONLY_MAIN (custom object created only in Main)
		writeFile(
			path.join(mainSrc, 'Catalogs', 'аги_Настройки', 'аги_Настройки.mdo'),
			makeCatalogMdo({ uuid: '66666666-6666-6666-6666-666666666666', name: 'аги_Настройки' })
		);

		// 5. ADDED_IN_OTHER (new vendor object in Other)
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Маркировка', 'Маркировка.mdo'),
			makeCatalogMdo({ uuid: '77777777-7777-7777-7777-777777777777', name: 'Маркировка' })
		);

		// 6. DELETED_IN_OTHER (present in Ancestor & Main, removed in Other)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Устаревший', 'Устаревший.mdo'),
			makeCatalogMdo({ uuid: '44444444-4444-4444-4444-444444444444', name: 'Устаревший' })
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Устаревший', 'Устаревший.mdo'),
			makeCatalogMdo({ uuid: '44444444-4444-4444-4444-444444444444', name: 'Устаревший' })
		);

		// 7. IDENTICAL (Fast-Path Skip)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Склады', 'Склады.mdo'),
			makeCatalogMdo({ uuid: '55555555-5555-5555-5555-555555555555', name: 'Склады' })
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Склады', 'Склады.mdo'),
			makeCatalogMdo({ uuid: '55555555-5555-5555-5555-555555555555', name: 'Склады' })
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Склады', 'Склады.mdo'),
			makeCatalogMdo({ uuid: '55555555-5555-5555-5555-555555555555', name: 'Склады' })
		);

		// Подсистема для проверки subsystemIds
		const subXml =
			'<mdclass:Subsystem xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="sub-1"><name>Продажи</name><synonym><key>ru</key><value>Продажи</value></synonym><content>Catalog.Номенклатура</content></mdclass:Subsystem>';
		writeFile(path.join(ancSrc, 'Subsystems', 'Продажи', 'Продажи.mdo'), subXml);
		writeFile(path.join(mainSrc, 'Subsystems', 'Продажи', 'Продажи.mdo'), subXml);
		writeFile(path.join(otherSrc, 'Subsystems', 'Продажи', 'Продажи.mdo'), subXml);

		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			ancestor: ancSrc,
			options: { mode: 'threeWay', matchingStrategy: 'UUID_THEN_NAME', preset: 'erpUpgrade3Way', useWorkers: false },
		});

		const cur = session.nodeById.get('Catalog.Валюты');
		assert.ok(cur);
		assert.equal(cur.supportState, 'locked');
		assert.equal(cur.twiceChanged, false);
		assert.equal(cur.otherChanged, true);
		assert.equal(cur.mainChanged, false);
		assert.equal(cur.mergeRule, 'TAKE_OTHER');

		const nom = session.nodeById.get('Catalog.Номенклатура');
		assert.ok(nom);
		assert.equal(nom.supportState, 'editable');
		assert.equal(nom.twiceChanged, true);
		assert.equal(nom.conflicting, true);
		assert.equal(nom.status, 'CONFLICT');
		assert.equal(nom.mergeRule, 'UNDECIDED');
		assert.equal(nom.hasBslDiff, true);
		assert.deepEqual(nom.subsystemIds, ['Продажи']);

		const kontr = session.nodeById.get('Catalog.Контрагенты');
		assert.ok(kontr);
		assert.equal(kontr.twiceChanged, true);
		assert.equal(kontr.twiceChangedSame, true);
		assert.equal(kontr.conflicting, false);
		assert.equal(kontr.mergeRule, 'TAKE_MAIN');

		const customObj = session.nodeById.get('Catalog.аги_Настройки');
		assert.ok(customObj);
		assert.equal(customObj.supportState, 'custom');
		assert.equal(customObj.status, 'ONLY_MAIN');
		assert.equal(customObj.mergeRule, 'TAKE_MAIN');

		const addedObj = session.nodeById.get('Catalog.Маркировка');
		assert.ok(addedObj);
		assert.equal(addedObj.status, 'ADDED_IN_OTHER');
		assert.equal(addedObj.mergeRule, 'TAKE_OTHER');

		const delObj = session.nodeById.get('Catalog.Устаревший');
		assert.ok(delObj);
		assert.equal(delObj.status, 'DELETED_IN_OTHER');
		assert.equal(delObj.mergeRule, 'TAKE_MAIN');

		const skl = session.nodeById.get('Catalog.Склады');
		assert.ok(skl);
		assert.equal(skl.status, 'IDENTICAL');
		assert.equal(skl.fastSkipped, true);
		assert.equal(skl.mergeRule, 'SKIP');

		assert.equal(session.filterCounts.TWICE_CHANGED, 2);
		assert.equal(session.filterCounts.CONFLICTING_CHANGES, 1);
		assert.equal(session.filterCounts.TWICE_CHANGED_SAME, 1);
		assert.equal(session.filterCounts.ONLY_OTHER_CHANGED, 1);
		assert.equal(session.filterCounts.ADDED_IN_OTHER, 1);
		assert.equal(session.filterCounts.DELETED_IN_OTHER, 1);

		assert.equal(filterCompareNodes(session, { filter: 'BSL_ONLY' }).map((n) => n.id).includes('Catalog.Номенклатура'), true);
		assert.equal(filterCompareNodes(session, { subsystemId: 'Продажи' }).length, 1);

		setNodeReviewed(session, 'Catalog.Номенклатура', true);
		setNodeMergeRule(session, 'Catalog.Номенклатура', 'CUSTOM_MERGE', '// merged', 'ObjectModule.bsl');
		assert.equal(session.stats.reviewed, 1);
		assert.equal(nom.customMergedFiles?.['ObjectModule.bsl'], '// merged');

		applyErpUpgradePreset(session);
		assert.equal(nom.mergeRule, 'CUSTOM_MERGE');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('MatchingStrategy (UUID, NAME, UUID_THEN_NAME) and setCorrespondence / breakCorrespondence work accurately', async () => {
	const tmp = makeTempDir('agy-cmp-match-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		writeEdtConfigSkeleton(mainSrc);
		writeEdtConfigSkeleton(otherSrc);

		// Одинаковый UUID, но разные имена (переименование)
		writeFile(
			path.join(mainSrc, 'Catalogs', 'СтароеИмя', 'СтароеИмя.mdo'),
			makeCatalogMdo({ uuid: 'aaaaaaaa-1111-1111-1111-111111111111', name: 'СтароеИмя' })
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'НовоеИмя', 'НовоеИмя.mdo'),
			makeCatalogMdo({ uuid: 'aaaaaaaa-1111-1111-1111-111111111111', name: 'НовоеИмя' })
		);

		// Одинаковое имя, но разные UUID
		writeFile(
			path.join(mainSrc, 'Catalogs', 'ОбщийСправочник', 'ОбщийСправочник.mdo'),
			makeCatalogMdo({ uuid: 'bbbbbbbb-1111-1111-1111-111111111111', name: 'ОбщийСправочник' })
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'ОбщийСправочник', 'ОбщийСправочник.mdo'),
			makeCatalogMdo({ uuid: 'cccccccc-1111-1111-1111-111111111111', name: 'ОбщийСправочник' })
		);

		// 1. UUID: сопоставит СтароеИмя <-> НовоеИмя, НЕ сопоставит ОбщийСправочник
		const sUuid = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', matchingStrategy: 'UUID', useWorkers: false },
		});
		const renamedNode = sUuid.nodeById.get('Catalog.СтароеИмя::Catalog.НовоеИмя');
		assert.ok(renamedNode);
		assert.equal(renamedNode.matchedBy, 'UUID');
		assert.equal(sUuid.nodeById.get('Catalog.ОбщийСправочник')?.status, 'ONLY_MAIN');
		assert.equal(sUuid.nodeById.get('Catalog.ОбщийСправочник::other')?.status, 'ONLY_OTHER');

		// 2. NAME: сопоставит ОбщийСправочник, НЕ сопоставит СтароеИмя <-> НовоеИмя
		const sName = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', matchingStrategy: 'NAME', useWorkers: false },
		});
		assert.equal(sName.nodeById.get('Catalog.ОбщийСправочник')?.matchedBy, 'NAME');
		assert.equal(sName.nodeById.get('Catalog.СтароеИмя')?.status, 'ONLY_MAIN');
		assert.equal(sName.nodeById.get('Catalog.НовоеИмя')?.status, 'ONLY_OTHER');

		// Ручное сопоставление и разрыв
		const paired = setCorrespondence(sName, 'Catalog.СтароеИмя', 'Catalog.НовоеИмя');
		assert.equal(paired.matchedBy, 'MANUAL');
		assert.equal(paired.manualPaired, true);
		assert.equal(sName.nodeById.get('Catalog.СтароеИмя'), undefined);

		breakCorrespondence(sName, paired.id);
		assert.equal(sName.nodeById.get('Catalog.СтароеИмя')?.status, 'ONLY_MAIN');
		assert.equal(sName.nodeById.get('Catalog.НовоеИмя')?.status, 'ONLY_OTHER');

		// 3. UUID_THEN_NAME: сопоставит оба!
		const sBoth = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', matchingStrategy: 'UUID_THEN_NAME', useWorkers: false },
		});
		assert.equal(sBoth.nodeById.get('Catalog.СтароеИмя::Catalog.НовоеИмя')?.matchedBy, 'UUID');
		assert.equal(sBoth.nodeById.get('Catalog.ОбщийСправочник')?.matchedBy, 'NAME');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('expandNodeDeep loads .mdo properties, child collections, Rights.rights, Predefined.xml / EDT <predefined>, and BSL diff', async () => {
	const tmp = makeTempDir('agy-cmp-deep-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		const ancSrc = path.join(tmp, 'anc', 'src');
		writeEdtConfigSkeleton(ancSrc);
		writeEdtConfigSkeleton(mainSrc);
		writeEdtConfigSkeleton(otherSrc);

		// Роль с Rights.rights
		const writeRole = (src: string, readVal: boolean, insertVal: boolean, rlsCond: string) => {
			writeFile(
				path.join(src, 'Roles', 'Менеджер', 'Менеджер.mdo'),
				'<mdclass:Role xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="role-1"><name>Менеджер</name></mdclass:Role>'
			);
			writeFile(
				path.join(src, 'Roles', 'Менеджер', 'Rights.rights'),
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<Rights xmlns="http://v8.1c.ru/8.2/roles">',
					'  <setForNewObjects>false</setForNewObjects>',
					'  <setForAttributesByDefault>true</setForAttributesByDefault>',
					'  <independentRightsOfChildObjects>false</independentRightsOfChildObjects>',
					'  <object>',
					'    <name>Catalog.Товары</name>',
					`    <right><name>Read</name><value>${readVal}</value><restrictionByCondition><condition>${rlsCond}</condition></restrictionByCondition></right>`,
					`    <right><name>Insert</name><value>${insertVal}</value></right>`,
					'  </object>',
					'</Rights>',
				].join('\n')
			);
		};
		writeRole(ancSrc, true, false, 'Истина');
		writeRole(mainSrc, true, true, 'Истина');
		writeRole(otherSrc, false, false, 'Организация = &ТекущаяОрганизация');

		// Справочник с реквизитами, Predefined (в .mdo) + Predefined.xml + ObjectModule.bsl
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeCatalogMdo({
				uuid: 'cat-1',
				name: 'Товары',
				codeLength: 9,
				attributes: [{ uuid: 'attr-1', name: 'Артикул', type: 'String' }],
				predefinedItems: [{ id: 'p-1', name: 'Услуга', code: '001', description: 'Услуга' }],
			})
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeCatalogMdo({
				uuid: 'cat-1',
				name: 'Товары',
				codeLength: 11,
				attributes: [
					{ uuid: 'attr-1', name: 'Артикул', type: 'String' },
					{ uuid: 'attr-2', name: 'Вес', type: 'Number' },
				],
				predefinedItems: [{ id: 'p-1', name: 'Услуга', code: '001', description: 'Услуга (наша)' }],
			})
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeCatalogMdo({
				uuid: 'cat-1',
				name: 'Товары',
				codeLength: 12,
				attributes: [{ uuid: 'attr-1', name: 'Артикул', type: 'String' }],
				predefinedItems: [{ id: 'p-1', name: 'Услуга', code: '002', description: 'Услуга' }],
			})
		);

		// Также проверим парсинг Predefined.xml на отдельном справочнике
		const predXml = (code: string): string =>
			`<?xml version="1.0" encoding="UTF-8"?><PredefinedData xmlns="http://v8.1c.ru/8.3/xcf/predef"><Item id="x1"><Name>Основной</Name><Code>${code}</Code><Description>Основной элемент</Description><IsFolder>false</IsFolder></Item></PredefinedData>`;
		writeFile(path.join(mainSrc, 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo'), makeCatalogMdo({ uuid: 'cat-2', name: 'ВидыЦен' }));
		writeFile(path.join(mainSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), predXml('01'));
		writeFile(path.join(otherSrc, 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo'), makeCatalogMdo({ uuid: 'cat-2', name: 'ВидыЦен' }));
		writeFile(path.join(otherSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), predXml('02'));

		writeFile(path.join(ancSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи(Отказ)\n    А = 1;\nКонецПроцедуры');
		writeFile(path.join(mainSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи(Отказ)\n    А = 2;\nКонецПроцедуры');
		writeFile(path.join(otherSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи(Отказ)\n    А = 1;\nКонецПроцедуры');

		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			ancestor: ancSrc,
			options: { mode: 'threeWay', matchingStrategy: 'UUID_THEN_NAME', useWorkers: false },
		});

		const roleDeep = await expandNodeDeep(session, 'Role.Менеджер');
		assert.ok(roleDeep.rightsDiff);
		assert.equal(roleDeep.rightsDiff.hasChanges, true);
		const readRow = roleDeep.rightsDiff.rows.find((r) => r.rightName === 'Read');
		assert.ok(readRow);
		assert.equal(readRow.mainValue, true);
		assert.equal(readRow.otherValue, false);
		assert.equal(readRow.otherRls, 'Организация = &ТекущаяОрганизация');

		const insertRow = roleDeep.rightsDiff.rows.find((r) => r.rightName === 'Insert');
		assert.ok(insertRow);
		assert.equal(insertRow.mainValue, true);
		assert.equal(insertRow.otherValue, false);

		const catDeep = await expandNodeDeep(session, 'Catalog.Товары');
		const codeLenProp = catDeep.properties.find((p) => p.key === 'codeLength');
		assert.ok(codeLenProp);
		assert.equal(codeLenProp.twiceChanged, true);
		assert.equal(codeLenProp.conflicting, true);

		const attrsCol = catDeep.childCollections.find((c) => c.collectionKey === 'attributes');
		assert.ok(attrsCol);
		assert.equal(attrsCol.items.some((i) => i.name === 'Вес' && i.status === 'ONLY_MAIN'), true);

		assert.ok(catDeep.predefinedDiff);
		assert.equal(catDeep.predefinedDiff.rows[0].twiceChanged, true);
		assert.equal(catDeep.predefinedDiff.rows[0].conflicting, true);

		assert.equal(catDeep.bslFiles.length, 1);
		assert.equal(catDeep.bslFiles[0].relPath, 'ObjectModule.bsl');
		assert.equal(catDeep.bslFiles[0].compare.sections[0].name, 'ПриЗаписи');

		const pricesDeep = await expandNodeDeep(session, 'Catalog.ВидыЦен');
		assert.ok(pricesDeep.predefinedDiff);
		assert.equal(pricesDeep.predefinedDiff.rows[0].codeMain, '01');
		assert.equal(pricesDeep.predefinedDiff.rows[0].codeOther, '02');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('compareSourceResolver guards DEMOAI27-STR, masks passwords, resolves gitRef worktree and disposes temp dirs', async () => {
	const tmp = makeTempDir('agy-cmp-res-');
	try {
		// 1. Блокировка DEMOAI27-STR
		await assert.rejects(
			() =>
				resolveCompareSource({
					kind: 'infobase',
					target: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
					ibUser: 'Admin',
					ibPassword: 'SecretPassword123',
				}),
			/DEMOAI27-STR|\*-STR/i
		);

		// 2. Маскирование пароля при ошибке 1cv8
		const fakePlatformDir = path.join(tmp, '1cv8', '8.3.27.1936', 'bin');
		const fakeEdtDir = path.join(tmp, 'edt', '2026.2');
		writeFile(path.join(fakePlatformDir, process.platform === 'win32' ? '1cv8.exe' : '1cv8'), '');
		writeFile(path.join(fakeEdtDir, process.platform === 'win32' ? '1cedtcli.exe' : '1cedtcli'), '');

		const secret = 'SuperSecretPwd999';
		const failingExec: CompareCommandExecutor = async () => ({
			exitCode: 1,
			stdout: '',
			stderr: `Auth failed with /P ${secret}`,
			timedOut: false,
			aborted: false,
		});

		await assert.rejects(
			async () =>
				resolveCompareSource(
					{
						kind: 'infobase',
						target: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
						ibUser: 'Админ',
						ibPassword: secret,
					},
					{
						platformPath: path.join(tmp, '1cv8'),
						edtPath: fakeEdtDir,
						tempBaseDir: path.join(tmp, 'tmp-res'),
						execCommand: failingExec,
					}
				),
			(err: Error) => {
				assert.ok(!err.message.includes(secret), 'Пароль не должен попадать в текст ошибки');
				assert.ok(err.message.includes('***'));
				return true;
			}
		);

		// 3. Проверка configFile (.cfe) через мок execCommand + очистка tempDir
		const cfePath = path.join(tmp, 'MyExt.cfe');
		writeFile(cfePath, 'dummy-cfe');
		const calls: string[][] = [];
		const mockCfExec: CompareCommandExecutor = async (_file, args) => {
			calls.push([...args]);
			const projIdx = args.indexOf('--project');
			if (projIdx >= 0 && args[projIdx + 1]) {
				writeEdtConfigSkeleton(path.join(args[projIdx + 1], 'src'), { name: 'MyExt' });
			}
			return { exitCode: 0, stdout: 'OK', stderr: '', timedOut: false, aborted: false };
		};

		const resolvedCfe = await resolveCompareSource(
			{ kind: 'configFile', target: cfePath, extensionName: 'МоеРасширение' },
			{
				platformPath: path.join(tmp, '1cv8'),
				edtPath: fakeEdtDir,
				tempBaseDir: path.join(tmp, 'tmp-res'),
				execCommand: mockCfExec,
			}
		);
		assert.equal(resolvedCfe.formatDetected, 'configFile');
		assert.equal(resolvedCfe.isTemp, true);
		assert.ok(calls.some((c) => c.includes('CREATEINFOBASE')));
		assert.ok(calls.some((c) => c.includes('/LoadCfg') && c.includes('-Extension') && c.includes('МоеРасширение')));
		assert.ok(calls.some((c) => c.includes('/DumpConfigToFiles') && c.includes('-Extension')));
		assert.ok(calls.some((c) => c.includes('import')));
		await resolvedCfe.dispose();
		assert.equal(resolvedCfe.tempDir ? fs.existsSync(resolvedCfe.tempDir) : false, false);

		// 4. Реальный gitRef (git worktree add --detach + dispose)
		const repoDir = path.join(tmp, 'git-repo');
		writeEdtConfigSkeleton(path.join(repoDir, 'src'), { name: 'GitCfg', version: '1.0.0.1' });
		execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
		execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
		execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
		execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
		execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

		writeEdtConfigSkeleton(path.join(repoDir, 'src'), { name: 'GitCfg', version: '2.0.0.0' });
		execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
		execFileSync('git', ['commit', '-m', 'v2'], { cwd: repoDir, stdio: 'ignore' });

		const resolvedGit = await resolveCompareSource(
			{ kind: 'gitRef', target: repoDir, gitRef: 'HEAD~1' },
			{ tempBaseDir: path.join(tmp, 'tmp-res') }
		);
		assert.equal(resolvedGit.formatDetected, 'gitRef');
		const cfgXml = fs.readFileSync(path.join(resolvedGit.srcDir, 'Configuration', 'Configuration.mdo'), 'utf8');
		assert.ok(cfgXml.includes('<version>1.0.0.1</version>'));
		const wtTempDir = resolvedGit.tempDir;
		await resolvedGit.dispose();
		assert.equal(wtTempDir ? fs.existsSync(wtTempDir) : false, false);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('benchmark: 5,050 synthetic EDT objects verify Fast-Path Skip via aggregateHash', async () => {
	const tmp = makeTempDir('agy-cmp-bench-5k-');
	try {
		const mainSrc = path.join(tmp, 'main', 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		writeEdtConfigSkeleton(mainSrc);
		writeEdtConfigSkeleton(otherSrc);

		const TOTAL_CATALOGS = 5050;
		const MODIFIED_COUNT = 5;

		for (let i = 0; i < TOTAL_CATALOGS; i += 1) {
			const name = `Справочник_${String(i).padStart(4, '0')}`;
			const uuid = `00000000-0000-0000-0001-${String(i).padStart(12, '0')}`;
			const mainXml = makeCatalogMdo({ uuid, name, codeLength: 9 });
			const otherXml =
				i < MODIFIED_COUNT ? makeCatalogMdo({ uuid, name, codeLength: 12 }) : mainXml;

			const mDir = path.join(mainSrc, 'Catalogs', name);
			const oDir = path.join(otherSrc, 'Catalogs', name);
			fs.mkdirSync(mDir, { recursive: true });
			fs.mkdirSync(oDir, { recursive: true });
			fs.writeFileSync(path.join(mDir, `${name}.mdo`), mainXml, 'utf8');
			fs.writeFileSync(path.join(oDir, `${name}.mdo`), otherXml, 'utf8');
		}

		const t0 = Date.now();
		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', matchingStrategy: 'UUID_THEN_NAME', useWorkers: true },
		});
		const elapsedMs = Date.now() - t0;

		assert.ok(session.stats.total >= TOTAL_CATALOGS + 1);
		assert.equal(session.stats.modified, MODIFIED_COUNT);
		assert.ok(session.stats.fastSkipped >= TOTAL_CATALOGS - MODIFIED_COUNT + 1);
		assert.equal(session.filterCounts.DIFFS_ONLY, MODIFIED_COUNT);
		assert.ok(elapsedMs < 30_000, `Expected 5,050-object compare under 30s, got ${elapsedMs}ms`);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
