import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { MODULE_PROPERTY_IDS, resolveModulePropertyId } from '../../features/debug/native/metadata/modulePropertyIds';
import { LazyModuleResolver } from '../../features/debug/native/metadata/lazyModuleResolver';

test('modulePropertyIds: все 12 слотов включая SettingsStorage.ManagerModule и Bot/IntegrationService', () => {
	assert.equal(
		resolveModulePropertyId('ManagerModule.bsl', 'SettingsStorages'),
		MODULE_PROPERTY_IDS.settingsStorageManagerModule
	);
	assert.equal(
		MODULE_PROPERTY_IDS.settingsStorageManagerModule,
		'0c8cad23-bf8c-468e-b49e-12f1927c048b'
	);
	assert.equal(resolveModulePropertyId('ManagerModule.bsl', 'Catalogs'), MODULE_PROPERTY_IDS.managerModule);
	assert.equal(resolveModulePropertyId('ObjectModule.bsl', 'Documents'), MODULE_PROPERTY_IDS.objectModule);
	assert.equal(resolveModulePropertyId('RecordSetModule.bsl', 'InformationRegisters'), MODULE_PROPERTY_IDS.recordSetModule);
	assert.equal(resolveModulePropertyId('ValueManagerModule.bsl', 'Constants'), MODULE_PROPERTY_IDS.valueManagerModule);
	assert.equal(resolveModulePropertyId('Module.bsl', 'Bots'), MODULE_PROPERTY_IDS.commonOrServiceModule);
	assert.equal(resolveModulePropertyId('Module.bsl', 'IntegrationServices'), MODULE_PROPERTY_IDS.commonOrServiceModule);
	assert.equal(resolveModulePropertyId('Module.bsl', 'WebSocketClients'), MODULE_PROPERTY_IDS.commonOrServiceModule);
	assert.equal(resolveModulePropertyId('Module.bsl', 'CommonForms', true), MODULE_PROPERTY_IDS.formModule);
	assert.equal(resolveModulePropertyId('CommandModule.bsl', 'CommonCommands', false, true), MODULE_PROPERTY_IDS.commandModule);
	assert.equal(resolveModulePropertyId('ManagedApplicationModule.bsl', 'Configuration'), MODULE_PROPERTY_IDS.managedApplicationModule);
	assert.equal(resolveModulePropertyId('SessionModule.bsl', 'Configuration'), MODULE_PROPERTY_IDS.sessionModule);
	assert.equal(resolveModulePropertyId('UnknownBackup.bsl', 'Catalogs'), undefined);
});

test('LazyModuleResolver: O(1) EDT + CFE + EPF + presentation hint без полного скана диска', () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), '1c-agy-lazy-resolver-'));
	try {
		const cfgRoot = path.join(tmp, 'cfg');
		const cfgSrc = path.join(cfgRoot, 'src');
		fs.mkdirSync(path.join(cfgSrc, 'Configuration'), { recursive: true });
		fs.writeFileSync(
			path.join(cfgSrc, 'Configuration', 'Configuration.mdo'),
			'<mdclass:Configuration uuid="10000000-0000-0000-0000-000000000001"><name>ТестКонф</name></mdclass:Configuration>'
		);
		const appMod = path.join(cfgSrc, 'Configuration', 'ManagedApplicationModule.bsl');
		fs.writeFileSync(appMod, 'Процедура ПриНачалеРаботыСистемы()\nКонецПроцедуры\n');

		// Catalog with Form and Command
		const catDir = path.join(cfgSrc, 'Catalogs', 'Номенклатура');
		fs.mkdirSync(path.join(catDir, 'Forms', 'ФормаЭлемента'), { recursive: true });
		fs.mkdirSync(path.join(catDir, 'Commands', 'Печать'), { recursive: true });
		fs.writeFileSync(
			path.join(catDir, 'Номенклатура.mdo'),
			`<mdclass:Catalog uuid="20000000-0000-0000-0000-000000000002">
  <name>Номенклатура</name>
  <forms uuid="20000000-0000-0000-0000-0000000000f1"><name>ФормаЭлемента</name></forms>
  <commands uuid="20000000-0000-0000-0000-0000000000c1"><name>Печать</name></commands>
</mdclass:Catalog>`
		);
		const catObj = path.join(catDir, 'ObjectModule.bsl');
		const catForm = path.join(catDir, 'Forms', 'ФормаЭлемента', 'Module.bsl');
		const catCmd = path.join(catDir, 'Commands', 'Печать', 'CommandModule.bsl');
		fs.writeFileSync(catObj, 'А = 1;\n');
		fs.writeFileSync(catForm, 'Б = 2;\n');
		fs.writeFileSync(catCmd, 'В = 3;\n');

		// SettingsStorage special managerModule UUID
		const ssDir = path.join(cfgSrc, 'SettingsStorages', 'МоиНастройки');
		fs.mkdirSync(ssDir, { recursive: true });
		fs.writeFileSync(
			path.join(ssDir, 'МоиНастройки.mdo'),
			'<mdclass:SettingsStorage uuid="30000000-0000-0000-0000-000000000003"><name>МоиНастройки</name></mdclass:SettingsStorage>'
		);
		const ssMgr = path.join(ssDir, 'ManagerModule.bsl');
		fs.writeFileSync(ssMgr, 'Г = 4;\n');

		// CFE Extension
		const extRoot = path.join(tmp, 'cfe');
		const extSrc = path.join(extRoot, 'src');
		fs.mkdirSync(path.join(extSrc, 'Configuration'), { recursive: true });
		fs.mkdirSync(path.join(extSrc, 'Catalogs', 'Номенклатура'), { recursive: true });
		fs.writeFileSync(
			path.join(extSrc, 'Configuration', 'Configuration.mdo'),
			'<mdclass:Configuration uuid="40000000-0000-0000-0000-000000000004"><name>МоеРасширение</name></mdclass:Configuration>'
		);
		fs.writeFileSync(
			path.join(extSrc, 'Catalogs', 'Номенклатура', 'Номенклатура.mdo'),
			'<mdclass:Catalog uuid="40000000-0000-0000-0000-000000000005"><name>Номенклатура</name></mdclass:Catalog>'
		);
		const extCatObj = path.join(extSrc, 'Catalogs', 'Номенклатура', 'ObjectModule.bsl');
		fs.writeFileSync(extCatObj, '&После("ПриЗаписи")\nПроцедура Расш_ПриЗаписи()\n\tД = 5;\nКонецПроцедуры\n');

		// External EPF
		const epfSrc = path.join(tmp, 'epfSrc');
		const epfBuilds = path.join(tmp, 'epfBuilds');
		const epfObjDir = path.join(epfSrc, 'src', 'ExternalDataProcessors', 'ТестОбработка');
		fs.mkdirSync(epfObjDir, { recursive: true });
		fs.mkdirSync(epfBuilds, { recursive: true });
		fs.writeFileSync(
			path.join(epfObjDir, 'ТестОбработка.mdo'),
			'<mdclass:ExternalDataProcessor uuid="50000000-0000-0000-0000-000000000006"><name>ТестОбработка</name></mdclass:ExternalDataProcessor>'
		);
		const epfMod = path.join(epfObjDir, 'ObjectModule.bsl');
		fs.writeFileSync(epfMod, 'Е = 6;\n');
		fs.writeFileSync(path.join(epfBuilds, 'ТестОбработка.epf'), 'stub');

		const resolver = new LazyModuleResolver({
			rootProject: cfgRoot,
			extensions: [extRoot],
			externalFilesSrc: [epfSrc],
			externalFilesBuilds: [epfBuilds],
		});

		assert.deepEqual(resolver.resolveModuleId(appMod), {
			type: 'ConfigModule',
			objectID: '10000000-0000-0000-0000-000000000001',
			propertyID: MODULE_PROPERTY_IDS.managedApplicationModule,
		});
		assert.deepEqual(resolver.resolveModuleId(catForm), {
			type: 'ConfigModule',
			objectID: '20000000-0000-0000-0000-0000000000f1',
			propertyID: MODULE_PROPERTY_IDS.formModule,
		});
		assert.deepEqual(resolver.resolveModuleId(catCmd), {
			type: 'ConfigModule',
			objectID: '20000000-0000-0000-0000-0000000000c1',
			propertyID: MODULE_PROPERTY_IDS.commandModule,
		});
		assert.equal(resolver.resolveModuleId(ssMgr)?.propertyID, MODULE_PROPERTY_IDS.settingsStorageManagerModule);

		const extResolved = resolver.resolveModuleId(extCatObj);
		assert.equal(extResolved?.type, 'ExtensionModule');
		assert.equal(extResolved?.extensionName, 'МоеРасширение');

		const epfResolved = resolver.resolveModuleId(epfMod);
		assert.equal(epfResolved?.type, 'ExtMDModule');
		assert.ok(epfResolved?.url?.startsWith('file://'));
		assert.ok(epfResolved?.url?.endsWith('/ТестОбработка.epf'));

		// O(1) counterpart lookup
		assert.deepEqual(resolver.findExtensionCounterparts(catObj), [extCatObj]);

		// Reverse lookup via presentation hint on a fresh resolver (0 full disk scan!)
		const freshResolver = new LazyModuleResolver({ rootProject: cfgRoot });
		const hintedPath = freshResolver.resolveSourcePath(
			{
				type: 'ConfigModule',
				objectID: '20000000-0000-0000-0000-0000000000f1',
				propertyID: MODULE_PROPERTY_IDS.formModule,
			},
			'Справочник.Номенклатура.Форма.ФормаЭлемента.Форма : 1'
		);
		assert.equal(path.resolve(hintedPath ?? ''), path.resolve(catForm));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
