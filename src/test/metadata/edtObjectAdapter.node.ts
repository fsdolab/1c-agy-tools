import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';

import {
	addEdtChildItem,
	deleteEdtChildItem,
	duplicateEdtChildItem,
	getEdtEnumValueLabels,
	readEdtConfigurationViewModel,
	readEdtExternalArtifactViewModel,
	readEdtObjectViewModel,
	readEdtRefTypesDictionary,
	readEdtSourceProperties,
	renameEdtChildItem,
	reorderEdtChildItems,
	saveEdtConfigurationEdits,
	saveEdtExternalArtifactEdits,
	saveEdtObjectEdits,
	updateEdtChildScalars,
} from '../../features/metadata/edtObjectAdapter';

function resolveDemoRoot(): string | undefined {
	const candidate = process.env.DEMO_EDT_ROOT
		? path.resolve(process.env.DEMO_EDT_ROOT)
		: path.resolve(__dirname, '../../../../DEMOAI27');
	return fs.existsSync(candidate) ? candidate : undefined;
}

describe('edtObjectAdapter (Pure Node 1C:EDT engine)', () => {
	it('round-trips Catalog, CFE Adopted object propertyStates/standardAttributes, and child CRUD in temp workspace', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-adapter-roundtrip-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const catDir = path.join(srcDir, 'Catalogs', 'Товары');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(catDir, { recursive: true });

			const cfgMdo = path.join(cfgDir, 'Configuration.mdo');
			fs.writeFileSync(
				cfgMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Configuration xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" xmlns:mdclassExtension="http://g5.1c.ru/v8/dt/metadata/mdclass/extension" uuid="11111111-1111-1111-1111-111111111111">',
					'  <name>ТестРасширение</name>',
					'  <objectBelonging>Adopted</objectBelonging>',
					'  <extension xsi:type="mdclassExtension:ConfigurationExtension">',
					'    <defaultRunMode>Checked</defaultRunMode>',
					'  </extension>',
					'  <configurationExtensionCompatibilityMode>Version8_3_24</configurationExtensionCompatibilityMode>',
					'  <configurationExtensionPurpose>Customization</configurationExtensionPurpose>',
					'  <namePrefix>тест_</namePrefix>',
					'  <keepMappingToExtendedConfigurationObjectsByIDs>true</keepMappingToExtendedConfigurationObjectsByIDs>',
					'  <defaultRunMode>ManagedApplication</defaultRunMode>',
					'  <usePurposes>PlatformApplication</usePurposes>',
					'  <scriptVariant>Russian</scriptVariant>',
					'  <interfaceCompatibilityMode>Taxi</interfaceCompatibilityMode>',
					'</mdclass:Configuration>',
					'',
				].join('\n'),
				'utf8',
			);

			const catMdo = path.join(catDir, 'Товары.mdo');
			fs.writeFileSync(
				catMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Catalog xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" xmlns:mdclassExtension="http://g5.1c.ru/v8/dt/metadata/mdclass/extension" uuid="22222222-2222-2222-2222-222222222222">',
					'  <name>Товары</name>',
					'  <objectBelonging>Adopted</objectBelonging>',
					'  <extension xsi:type="mdclassExtension:CatalogExtension">',
					'    <hierarchical>Checked</hierarchical>',
					'  </extension>',
					'  <extendedConfigurationObject>33333333-3333-3333-3333-333333333333</extendedConfigurationObject>',
					'  <hierarchical>false</hierarchical>',
					'  <codeLength>9</codeLength>',
					'  <codeType>String</codeType>',
					'  <choiceMode>BothWays</choiceMode>',
					'  <standardAttributes>',
					'    <name>Code</name>',
					'    <fillChecking>DontCheck</fillChecking>',
					'  </standardAttributes>',
					'  <attributes uuid="44444444-4444-4444-4444-444444444444">',
					'    <name>Артикул</name>',
					'    <type>',
					'      <types>String</types>',
					'      <stringQualifiers><length>25</length></stringQualifiers>',
					'    </type>',
					'  </attributes>',
					'</mdclass:Catalog>',
					'',
				].join('\n'),
				'utf8',
			);

			const bslPath = path.join(catDir, 'ObjectModule.bsl');
			fs.writeFileSync(bslPath, '\uFEFFПроцедура ПриЗаписи(Отказ)\r\nКонецПроцедуры\r\n', 'utf8');

			const cfgVm = readEdtConfigurationViewModel(cfgMdo);
			assert.equal(cfgVm.ok, true);
			assert.equal(cfgVm.isExtension, true);
			assert.equal(cfgVm.dto.keepMappingToExtendedConfigurationObjectsByIDs, true);

			const savedCfg = saveEdtConfigurationEdits(cfgMdo, {
				keepMappingToExtendedConfigurationObjectsByIDs: false,
				version: '2.0.1',
				propertyStates: { defaultRunMode: 'Extended' },
			});
			assert.equal(savedCfg.dto.keepMappingToExtendedConfigurationObjectsByIDs, false);
			assert.equal(savedCfg.dto.version, '2.0.1');
			assert.equal(savedCfg.dto.propertyStates?.defaultRunMode, 'Extended');

			const catVm = readEdtObjectViewModel(catMdo);
			assert.equal(catVm.ok, true);
			assert.equal(catVm.dto.objectBelonging, 'Adopted');
			assert.equal(catVm.dto.propertyStates?.hierarchical, 'Checked');
			assert.ok(catVm.dto.standardAttributes?.some((sa) => sa.name === 'Code'));

			const savedCat = saveEdtObjectEdits(catMdo, {
				synonym: 'Номенклатура (расширение)',
				catalog: { hierarchical: true, codeType: 'STRING' },
				propertyStates: { hierarchical: 'Extended' },
				standardAttributes: [{ name: 'Code', synonym: 'Код товара', fillChecking: 'ShowError' }],
			});
			assert.equal(savedCat.dto.synonym, 'Номенклатура (расширение)');
			assert.equal((savedCat.dto.catalog as Record<string, unknown>)?.hierarchical, true);
			assert.equal(savedCat.dto.propertyStates?.hierarchical, 'Extended');
			assert.equal(
				savedCat.dto.standardAttributes?.find((sa) => sa.name === 'Code')?.fillChecking,
				'ShowError',
			);

			addEdtChildItem(catMdo, 'attribute', 'Штрихкод', {
				synonym: 'Штрихкод',
				type: { types: ['xs:string'], stringQualifiers: { length: 30, allowedLength: 'VARIABLE' } },
			});
			duplicateEdtChildItem(catMdo, 'attribute', 'Штрихкод', 'ДопШтрихкод');
			renameEdtChildItem(catMdo, 'attribute', 'ДопШтрихкод', 'ВторойШтрихкод');
			reorderEdtChildItems(catMdo, 'attribute', ['ВторойШтрихкод', 'Штрихкод', 'Артикул']);
			updateEdtChildScalars(catMdo, 'attribute', 'Штрихкод', { indexing: 'INDEX' });
			deleteEdtChildItem(catMdo, 'attribute', 'ВторойШтрихкод');

			const afterCrud = readEdtObjectViewModel(catMdo);
			const attrNames = afterCrud.dto.attributes.map((a) => a.name);
			assert.deepEqual(attrNames, ['Штрихкод', 'Артикул']);

			const refTypes = readEdtRefTypesDictionary(srcDir);
			assert.deepEqual(refTypes.catalog, ['CatalogRef.Товары']);

			const srcProps = readEdtSourceProperties(bslPath);
			assert.equal(srcProps.exists, true);
			assert.equal(srcProps.encoding, 'UTF-8-BOM');
			assert.equal(srcProps.eol, 'CRLF');
			assert.equal(srcProps.isBsl, true);
			assert.equal(srcProps.ownerKind, 'catalog');
			assert.equal(srcProps.ownerName, 'Товары');
			assert.equal(srcProps.moduleType, 'Модуль объекта');

			const labels = getEdtEnumValueLabels('catalog.codeType');
			assert.ok(Object.keys(labels).length >= 2);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('round-trips ExternalDataProcessor in temp workspace', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-adapter-epf-'));
		try {
			const epfDir = path.join(tmpDir, 'ExternalDataProcessors', 'МояОбработка');
			fs.mkdirSync(epfDir, { recursive: true });
			const epfMdo = path.join(epfDir, 'МояОбработка.mdo');
			fs.writeFileSync(
				epfMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:ExternalDataProcessor xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="55555555-5555-5555-5555-555555555555">',
					'  <name>МояОбработка</name>',
					'  <synonym><key>ru</key><value>Моя обработка</value></synonym>',
					'</mdclass:ExternalDataProcessor>',
					'',
				].join('\n'),
				'utf8',
			);
			const vm = readEdtExternalArtifactViewModel(epfMdo);
			assert.equal(vm.ok, true);
			assert.equal(vm.dto.kind, 'ExternalDataProcessor');

			const saved = saveEdtExternalArtifactEdits(epfMdo, { comment: 'Обновлено из теста' });
			assert.equal(saved.dto.comment, 'Обновлено из теста');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('reads live workspace fixtures in read-only mode when available', () => {
		const demoRoot = resolveDemoRoot();
		if (!demoRoot) {
			return;
		}
		const mainCfgMdo = path.join(demoRoot, 'cfg', 'DEMOAI27', 'src', 'Configuration', 'Configuration.mdo');
		if (fs.existsSync(mainCfgMdo)) {
			const cfgVm = readEdtConfigurationViewModel(mainCfgMdo);
			assert.equal(cfgVm.ok, true);
			assert.equal(cfgVm.isExtension, false);
			assert.ok(cfgVm.tabs.length >= 2);
			assert.ok((cfgVm.refTypes.catalog?.length ?? 0) > 0);
		}

		const currencyMdo = path.join(demoRoot, 'cfg', 'DEMOAI27', 'src', 'Catalogs', 'Валюты', 'Валюты.mdo');
		if (fs.existsSync(currencyMdo)) {
			const catVm = readEdtObjectViewModel(currencyMdo);
			assert.equal(catVm.ok, true);
			assert.equal(catVm.dto.internalName, 'Валюты');
			assert.ok(catVm.tabs.length >= 2);
			for (const tab of catVm.tabs) {
				for (const grp of tab.groups) {
					for (const field of grp.fields) {
						if (field.control !== 'select') {
							continue;
						}
						for (const opt of field.options ?? []) {
							assert.equal(
								/^(Catalog|Document|CommonForm|ChartOf[A-Za-z]+|InformationRegister|DocumentNumerator|SettingsStorage|Task)\.\1\./.test(opt.value),
								false,
								`Double prefix in select option ${field.path}: ${opt.value}`,
							);
							assert.equal(
								/^[^.]+\.[^.]+\.Form\.[^.]+\.[^.]+\.Form\./.test(opt.value),
								false,
								`Double form prefix in select option ${field.path}: ${opt.value}`,
							);
						}
					}
				}
			}
		}

		const cfeCatMdo = path.join(demoRoot, 'cfe', 'vt', 'DEMOAI27.ВесТоваров', 'src', 'Catalogs', 'Товары', 'Товары.mdo');
		if (fs.existsSync(cfeCatMdo)) {
			const cfeVm = readEdtObjectViewModel(cfeCatMdo);
			assert.equal(cfeVm.ok, true);
			assert.equal(cfeVm.dto.objectBelonging, 'Adopted');
		}
	});

	it('Gate 2 Regression: root attribute add/reorder/update does not corrupt <tabularSections> nested <attributes>', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-adapter-tabular-nesting-'));
		try {
			const docDir = path.join(tmpDir, 'Documents', 'ТестЗаказ');
			fs.mkdirSync(docDir, { recursive: true });
			const mdoPath = path.join(docDir, 'ТестЗаказ.mdo');
			fs.writeFileSync(
				mdoPath,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Document xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="66666666-6666-6666-6666-666666666660">',
					'  <name>ТестЗаказ</name>',
					'  <attributes uuid="66666666-6666-6666-6666-666666666661">',
					'    <name>Контрагент</name>',
					'  </attributes>',
					'  <attributes uuid="66666666-6666-6666-6666-666666666662">',
					'    <name>Цена</name>',
					'  </attributes>',
					'  <tabularSections uuid="66666666-6666-6666-6666-666666666663">',
					'    <name>Товары</name>',
					'    <standardAttributes>',
					'      <name>LineNumber</name>',
					'      <fillChecking>DontCheck</fillChecking>',
					'    </standardAttributes>',
					'    <attributes uuid="66666666-6666-6666-6666-666666666664">',
					'      <name>Товар</name>',
					'    </attributes>',
					'    <attributes uuid="66666666-6666-6666-6666-666666666665">',
					'      <name>Цена</name>',
					'    </attributes>',
					'  </tabularSections>',
					'</mdclass:Document>',
					'',
				].join('\n'),
				'utf8',
			);

			// Adding a top-level attribute must place it outside <tabularSections>, not inside it
			addEdtChildItem(mdoPath, 'attribute', 'Комментарий', { synonym: 'Комментарий' });
			// Reordering top-level attributes must preserve <tabularSections> and all nested columns intact
			reorderEdtChildItems(mdoPath, 'attribute', ['Комментарий', 'Цена', 'Контрагент']);
			// Updating scalar on top-level attribute "Цена" must not mutate nested tabular column "Цена"
			updateEdtChildScalars(mdoPath, 'attribute', 'Цена', { comment: 'Цена шапки' });

			const afterVm = readEdtObjectViewModel(mdoPath);
			assert.equal(afterVm.ok, true, `Corrupted XML after attribute add/reorder: ${afterVm.error}`);
			assert.deepEqual(
				afterVm.dto.attributes.map((a) => a.name),
				['Комментарий', 'Цена', 'Контрагент'],
			);
			assert.equal(afterVm.dto.tabularSections.length, 1);
			assert.equal(afterVm.dto.tabularSections[0].name, 'Товары');
			assert.deepEqual(
				afterVm.dto.tabularSections[0].attributes.map((a) => a.name),
				['Товар', 'Цена'],
			);
			const topPrice = afterVm.dto.attributes.find((a) => a.name === 'Цена');
			const tabPrice = afterVm.dto.tabularSections[0].attributes.find((a) => a.name === 'Цена');
			assert.equal(topPrice?.comment, 'Цена шапки');
			assert.equal(tabPrice?.comment ?? '', '');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('Gate 2 Regression: nested CRUD/reorder for operationParameter and httpMethod', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-adapter-nested-ops-'));
		try {
			const wsDir = path.join(tmpDir, 'WebServices', 'МойWS');
			const httpDir = path.join(tmpDir, 'HTTPServices', 'МойHTTP');
			fs.mkdirSync(wsDir, { recursive: true });
			fs.mkdirSync(httpDir, { recursive: true });

			const wsMdo = path.join(wsDir, 'МойWS.mdo');
			fs.writeFileSync(
				wsMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:WebService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="77777777-7777-7777-7777-777777777770">',
					'  <name>МойWS</name>',
					'  <operations uuid="77777777-7777-7777-7777-777777777771">',
					'    <name>Операция1</name>',
					'    <parameters uuid="77777777-7777-7777-7777-777777777772">',
					'      <name>Параметр1</name>',
					'    </parameters>',
					'  </operations>',
					'</mdclass:WebService>',
					'',
				].join('\n'),
				'utf8',
			);

			addEdtChildItem(wsMdo, 'operationParameter', 'Параметр2', { tabularName: 'Операция1' });
			reorderEdtChildItems(wsMdo, 'operationParameter', ['Параметр2', 'Параметр1'], 'Операция1');
			updateEdtChildScalars(wsMdo, 'operationParameter', 'Параметр2', { comment: 'Входной параметр' }, 'Операция1');

			const wsVm = readEdtObjectViewModel(wsMdo);
			assert.equal(wsVm.ok, true);
			const params = wsVm.dto.operations[0].parameters as Array<{ name: string; comment?: string }>;
			assert.deepEqual(params.map((p) => p.name), ['Параметр2', 'Параметр1']);
			assert.equal(params[0].comment, 'Входной параметр');

			deleteEdtChildItem(wsMdo, 'operationParameter', 'Параметр1', 'Операция1');
			const wsVmAfterDel = readEdtObjectViewModel(wsMdo);
			assert.deepEqual(
				(wsVmAfterDel.dto.operations[0].parameters as Array<{ name: string }>).map((p) => p.name),
				['Параметр2'],
			);

			const httpMdo = path.join(httpDir, 'МойHTTP.mdo');
			fs.writeFileSync(
				httpMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:HTTPService xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="88888888-8888-8888-8888-888888888880">',
					'  <name>МойHTTP</name>',
					'  <rootURL>api</rootURL>',
					'  <urlTemplates uuid="88888888-8888-8888-8888-888888888881">',
					'    <name>Шаблон1</name>',
					'    <template>/items</template>',
					'    <methods uuid="88888888-8888-8888-8888-888888888882">',
					'      <name>Получить</name>',
					'      <httpMethod>GET</httpMethod>',
					'    </methods>',
					'  </urlTemplates>',
					'</mdclass:HTTPService>',
					'',
				].join('\n'),
				'utf8',
			);

			addEdtChildItem(httpMdo, 'httpMethod', 'Создать', { tabularName: 'Шаблон1' });
			updateEdtChildScalars(httpMdo, 'httpMethod', 'Создать', { httpMethod: 'POST' }, 'Шаблон1');
			const httpVm = readEdtObjectViewModel(httpMdo);
			assert.equal(httpVm.ok, true);
			const methods = httpVm.dto.urlTemplates[0].methods as Array<{ name: string; httpMethod?: string }>;
			assert.deepEqual(methods.map((m) => m.name), ['Получить', 'Создать']);
			assert.equal(methods[1].httpMethod, 'POST');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('Gate 2 Regression: CommonAttribute <content><metadata>...</metadata><use>...</use></content> and AccountingRegister.chartOfAccounts round-trip', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-adapter-ca-acc-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const caDir = path.join(srcDir, 'CommonAttributes', 'ОбщийРеквизит');
			const coaDir = path.join(srcDir, 'ChartsOfAccounts', 'Основной');
			const accRegDir = path.join(srcDir, 'AccountingRegisters', 'Хозрасчетный');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(caDir, { recursive: true });
			fs.mkdirSync(coaDir, { recursive: true });
			fs.mkdirSync(accRegDir, { recursive: true });

			fs.writeFileSync(
				path.join(cfgDir, 'Configuration.mdo'),
				'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="99999999-9999-9999-9999-999999999990"><name>Тест</name></mdclass:Configuration>\n',
				'utf8',
			);
			fs.writeFileSync(
				path.join(coaDir, 'Основной.mdo'),
				'<mdclass:ChartOfAccounts xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="99999999-9999-9999-9999-999999999991"><name>Основной</name></mdclass:ChartOfAccounts>\n',
				'utf8',
			);
			const accRegMdo = path.join(accRegDir, 'Хозрасчетный.mdo');
			fs.writeFileSync(
				accRegMdo,
				'<mdclass:AccountingRegister xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="99999999-9999-9999-9999-999999999992"><name>Хозрасчетный</name></mdclass:AccountingRegister>\n',
				'utf8',
			);

			const accVm = readEdtObjectViewModel(accRegMdo);
			assert.equal(accVm.ok, true);
			const coaField = accVm.tabs
				.flatMap((t) => t.groups.flatMap((g) => g.fields))
				.find((f) => f.path === 'scalars.chartOfAccounts' || f.path === 'register.chartOfAccounts');
			assert.ok(coaField?.options?.some((o) => o.value === 'ChartOfAccounts.Основной'));

			const caMdo = path.join(caDir, 'ОбщийРеквизит.mdo');
			fs.writeFileSync(
				caMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:CommonAttribute xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="99999999-9999-9999-9999-999999999993">',
					'  <name>ОбщийРеквизит</name>',
					'  <type><types>String</types><stringQualifiers><length>10</length></stringQualifiers></type>',
					'  <content>',
					'    <metadata>Catalog.Товары</metadata>',
					'    <use>Use</use>',
					'  </content>',
					'</mdclass:CommonAttribute>',
					'',
				].join('\n'),
				'utf8',
			);

			const savedCa = saveEdtObjectEdits(caMdo, {
				commonAttribute: {
					content: [
						{ mdObject: 'Catalog.Товары', use: 'Use' },
						{ mdObject: 'Document.Заказ', use: 'DontUse' },
					],
				},
			});
			assert.equal(savedCa.ok, true);
			assert.deepEqual(savedCa.dto.contentMembers, [
				{ mdObject: 'Catalog.Товары', use: 'USE' },
				{ mdObject: 'Document.Заказ', use: 'DONT_USE' },
			]);
			const rawXml = fs.readFileSync(caMdo, 'utf8');
			assert.ok(rawXml.includes('<metadata>Document.Заказ</metadata>'));
			assert.ok(rawXml.includes('<use>DontUse</use>'));

			// contentMembers from UI ('USE'/'DONT_USE') must take precedence over stale commonAttribute.content
			const savedOverride = saveEdtObjectEdits(caMdo, {
				contentMembers: [{ mdObject: 'Catalog.Товары', use: 'DONT_USE' }],
				commonAttribute: {
					content: [{ mdObject: 'Catalog.Товары', use: 'USE' }],
				},
			});
			assert.equal(savedOverride.ok, true);
			assert.deepEqual(savedOverride.dto.contentMembers, [
				{ mdObject: 'Catalog.Товары', use: 'DONT_USE' },
			]);
			const overrideXml = fs.readFileSync(caMdo, 'utf8');
			assert.ok(overrideXml.includes('<metadata>Catalog.Товары</metadata>'));
			assert.ok(overrideXml.includes('<use>DontUse</use>'));
			assert.ok(!overrideXml.includes('<use>Use</use>'));
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	it('Gate 2 Regression (Iteration 1): studio-object-editor.js handles non-tabular nested collections (WebService operationParameter / HTTPService httpMethod)', () => {
		const repoRoot = path.resolve(__dirname, '..', '..', '..');
		const widgetsCode = fs.readFileSync(path.join(repoRoot, 'resources', 'webview', 'studio-object-widgets.js'), 'utf8');
		const editorCode = fs.readFileSync(path.join(repoRoot, 'resources', 'webview', 'studio-object-editor.js'), 'utf8');

		interface MockNode {
			tagName: string;
			className: string;
			textContent: string;
			value: string;
			checked: boolean;
			disabled: boolean;
			type: string;
			title: string;
			dataset: Record<string, string>;
			style: Record<string, string>;
			children: MockNode[];
			classList: {
				add: (...cls: string[]) => void;
				remove: (...cls: string[]) => void;
				toggle: (c: string, force?: boolean) => void;
				contains: (c: string) => boolean;
			};
			setAttribute: () => void;
			appendChild: (c: MockNode) => MockNode;
			replaceChildren: (...c: MockNode[]) => void;
			addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
			dispatchEvent: (e: unknown) => void;
			contains: () => boolean;
			querySelector: () => null;
		}

		const elementsById = new Map<string, MockNode>();
		const makeEl = (tag: string): MockNode => {
			const listeners: Record<string, Array<(e?: unknown) => void>> = {};
			const clsSet = new Set<string>();
			const node: MockNode = {
				tagName: tag.toUpperCase(),
				className: '',
				textContent: '',
				value: '',
				checked: false,
				disabled: false,
				type: '',
				title: '',
				dataset: {},
				style: {},
				children: [],
				classList: {
					add: (...cls) => cls.forEach((c) => clsSet.add(c)),
					remove: (...cls) => cls.forEach((c) => clsSet.delete(c)),
					toggle: (c, force) => {
						if (force === undefined) {
							if (clsSet.has(c)) {
								clsSet.delete(c);
							} else {
								clsSet.add(c);
							}
						} else if (force) {
							clsSet.add(c);
						} else {
							clsSet.delete(c);
						}
					},
					contains: (c) => clsSet.has(c),
				},
				setAttribute: () => {},
				appendChild: (c) => {
					node.children.push(c);
					return c;
				},
				replaceChildren: (...c) => {
					node.children = [...c];
				},
				addEventListener: (ev, fn) => {
					if (!listeners[ev]) {
						listeners[ev] = [];
					}
					listeners[ev].push(fn);
				},
				dispatchEvent: (e) => {
					const evType = (e as { type: string }).type;
					for (const fn of listeners[evType] ?? []) {
						fn(e);
					}
				},
				contains: () => false,
				querySelector: () => null,
			};
			return node;
		};

		for (const id of [
			'kindBadge', 'originBadges', 'engineBadge', 'enginePopover', 'dirtyBadge',
			'pageTitle', 'pageSubtitle', 'modulesBar', 'openMdoBtn', 'openRightsBtn',
			'openPredefinedBtn', 'openDcsBtn', 'revealTreeBtn', 'undoBtn', 'redoBtn',
			'discardBtn', 'saveBtn', 'externalChangeBanner', 'externalChangeText',
			'externalReloadBtn', 'externalKeepBtn', 'externalOverwriteBtn',
			'validationBanner', 'filterBar', 'propSearchInput', 'propSearchClearBtn',
			'cfeModifiedOnlyWrap', 'cfeModifiedOnlyChk', 'editLangBadge',
			'validationSummaryPill', 'tabs', 'content', 'statusText', 'undoDepthText',
			'saveBar', 'saveStatus', 'saveBarDiscardBtn', 'saveBarSaveBtn',
		]) {
			elementsById.set(id, makeEl('div'));
		}

		const posted: Array<Record<string, unknown>> = [];
		const sandbox: Record<string, unknown> = {
			window: null,
			document: {
				body: makeEl('body'),
				createElement: makeEl,
				createTextNode: (t: string) => ({ textContent: t }),
				getElementById: (id: string) => elementsById.get(id) ?? null,
				addEventListener: () => {},
			},
			acquireVsCodeApi: () => ({
				postMessage: (m: Record<string, unknown>) => {
					posted.push(m);
				},
			}),
			CSS: { escape: (s: string) => s },
			setTimeout,
			clearTimeout,
			addEventListener: () => {},
		};
		sandbox.window = sandbox;
		sandbox.__INITIAL_DATA__ = {
			mode: 'object',
			objectType: 'WebService',
			objectKind: 'webService',
			internalName: 'MAExchange',
			dto: {
				kind: 'WebService',
				internalName: 'MAExchange',
				operations: [
					{
						name: 'Op1',
						synonym: 'Op1',
						parameters: [{ name: 'P1', synonym: 'P1', type: { types: ['xs:string'] } }],
					},
				],
			},
			tabs: [
				{
					id: 'edit_operations',
					title: 'Операции',
					kind: 'children',
					childSection: {
						kind: 'operation',
						collectionKey: 'operations',
						nestedCollectionKey: 'parameters',
						title: 'Операции',
						reorderable: true,
						fields: [{ path: 'name', label: 'Имя', control: 'text' }],
					},
					groups: [],
				},
			],
			initialSelectChild: 'Op1',
			capabilities: { modules: [] },
		};

		vm.createContext(sandbox);
		vm.runInContext(widgetsCode, sandbox);
		vm.runInContext(editorCode, sandbox);

		const findButtonByText = (node: MockNode, text: string): MockNode | undefined => {
			if (node.tagName === 'BUTTON' && node.textContent === text) {
				return node;
			}
			for (const child of node.children ?? []) {
				const hit = findButtonByText(child, text);
				if (hit) {
					return hit;
				}
			}
			return undefined;
		};

		const contentNode = elementsById.get('content')!;
		const addParamBtn = findButtonByText(contentNode, '+ Параметр');
		assert.ok(addParamBtn, 'Expected + Параметр button for WebService operation');
		addParamBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });

		const saveBtn = elementsById.get('saveBtn')!;
		assert.equal(saveBtn.disabled, false, 'Adding nested operationParameter must mark editor dirty and enable Save');

		saveBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
		const saveMsg = posted.find((m) => m.type === 'save');
		assert.ok(saveMsg, 'Expected save message to be posted');
		const childOps = saveMsg.childOps as Array<{ op: string; childKind: string; tabularName?: string }>;
		assert.ok(
			childOps.some((op) => op.op === 'add' && op.childKind === 'operationParameter' && op.tabularName === 'Op1'),
			`Expected buffered add op for operationParameter, got ${JSON.stringify(childOps)}`,
		);
	});

	it('renders 10 UPPER_SNAKE_CASE templateType options, ignores #text scalars, and buffers templateType on add', () => {
		const repoRoot = path.resolve(__dirname, '../../../');
		const widgetsCode = fs.readFileSync(path.join(repoRoot, 'resources', 'webview', 'studio-object-widgets.js'), 'utf8');
		const editorCode = fs.readFileSync(path.join(repoRoot, 'resources', 'webview', 'studio-object-editor.js'), 'utf8');
		assert.ok(!widgetsCode.includes('innerHTML'), 'studio-object-widgets.js must stay CSP-safe without innerHTML');
		assert.ok(!editorCode.includes('innerHTML'), 'studio-object-editor.js must stay CSP-safe without innerHTML');

		interface MockEl {
			tagName: string;
			className: string;
			textContent: string;
			value: string;
			disabled: boolean;
			type: string;
			children: MockEl[];
			dataset: Record<string, string>;
			style: Record<string, string>;
			classList: { add: () => void; remove: () => void; toggle: () => void; contains: () => boolean };
			setAttribute: () => void;
			appendChild: (c: MockEl) => MockEl;
			replaceChildren: (...c: MockEl[]) => void;
			addEventListener: (ev: string, fn: (e?: unknown) => void) => void;
			dispatchEvent: (e: unknown) => void;
			contains: () => boolean;
			querySelector: () => null;
		}
		const byId = new Map<string, MockEl>();
		const makeEl = (tag: string): MockEl => {
			const listeners: Record<string, Array<(e?: unknown) => void>> = {};
			const node: MockEl = {
				tagName: tag.toUpperCase(),
				className: '',
				textContent: '',
				value: '',
				disabled: false,
				type: '',
				children: [],
				dataset: {},
				style: {},
				classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
				setAttribute: () => {},
				appendChild: (c) => {
					node.children.push(c);
					return c;
				},
				replaceChildren: (...c) => {
					node.children = [...c];
				},
				addEventListener: (ev, fn) => {
					listeners[ev] = listeners[ev] ?? [];
					listeners[ev].push(fn);
				},
				dispatchEvent: (e) => {
					for (const fn of listeners[(e as { type: string }).type] ?? []) {
						fn(e);
					}
				},
				contains: () => false,
				querySelector: () => null,
			};
			return node;
		};
		for (const id of [
			'kindBadge', 'originBadges', 'engineBadge', 'enginePopover', 'dirtyBadge',
			'pageTitle', 'pageSubtitle', 'modulesBar', 'openMdoBtn', 'openRightsBtn',
			'openPredefinedBtn', 'openDcsBtn', 'revealTreeBtn', 'undoBtn', 'redoBtn',
			'discardBtn', 'saveBtn', 'externalChangeBanner', 'externalChangeText',
			'externalReloadBtn', 'externalKeepBtn', 'externalOverwriteBtn',
			'validationBanner', 'filterBar', 'propSearchInput', 'propSearchClearBtn',
			'cfeModifiedOnlyWrap', 'cfeModifiedOnlyChk', 'editLangBadge',
			'validationSummaryPill', 'tabs', 'content', 'statusText', 'undoDepthText',
			'saveBar', 'saveStatus', 'saveBarDiscardBtn', 'saveBarSaveBtn',
		]) {
			byId.set(id, makeEl('div'));
		}
		const posted: Array<Record<string, unknown>> = [];
		const sandbox: Record<string, unknown> = {
			window: null,
			document: {
				body: makeEl('body'),
				createElement: makeEl,
				createTextNode: (t: string) => ({ textContent: t }),
				getElementById: (id: string) => byId.get(id) ?? null,
				addEventListener: () => {},
			},
			acquireVsCodeApi: () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }),
			CSS: { escape: (s: string) => s },
			setTimeout,
			clearTimeout,
			addEventListener: () => {},
		};
		sandbox.window = sandbox;
		sandbox.__INITIAL_DATA__ = {
			mode: 'object',
			objectType: 'Report',
			objectKind: 'report',
			internalName: 'ОтчётТест',
			dto: {
				kind: 'Report',
				internalName: 'ОтчётТест',
				templates: [
					{
						name: 'Макет1',
						synonym: 'Макет1',
						scalars: { templateType: 'SPREADSHEET_DOCUMENT', '#text': 'leak', '@_nil': 'true' },
					},
				],
			},
			tabs: [
				{
					id: 'section_templates',
					title: 'Макеты',
					kind: 'templates',
					childSection: { kind: 'template', collectionKey: 'templates', title: 'Макеты', itemTitle: 'Макет' },
					groups: [],
				},
			],
			initialSelectChild: 'Макет1',
			capabilities: { modules: [] },
		};
		vm.createContext(sandbox);
		vm.runInContext(widgetsCode, sandbox);
		vm.runInContext(editorCode, sandbox);

		const collectTexts = (n: MockEl): string[] => [n.textContent, ...n.children.flatMap(collectTexts)];
		const contentNode = byId.get('content')!;
		const texts = collectTexts(contentNode);
		assert.ok(!texts.includes('#text'), 'studio-object-widgets must filter #text scalar keys');
		assert.ok(!texts.includes('@_nil'), 'studio-object-widgets must filter @_ scalar keys');

		const findSelects = (n: MockEl): MockEl[] => [
			...(n.tagName === 'SELECT' ? [n] : []),
			...n.children.flatMap(findSelects),
		];
		const selects = findSelects(contentNode);
		const tplTypeSelect = selects.find((s) => s.children.some((o) => o.value === 'DATA_COMPOSITION_APPEARANCE_TEMPLATE'));
		assert.ok(tplTypeSelect, 'Expected templateType select with 10 UPPER_SNAKE_CASE options');
		assert.equal(tplTypeSelect.children.length, 10);

		// Select HTML_DOCUMENT in the toolbar add select and click '+ Добавить'
		const toolbarSelect = selects[0];
		toolbarSelect.value = 'HTML_DOCUMENT';
		const findBtn = (n: MockEl, label: string): MockEl | undefined =>
			n.tagName === 'BUTTON' && n.textContent === label ? n : n.children.map((c) => findBtn(c, label)).find(Boolean);
		const addBtn = findBtn(contentNode, '+ Добавить')!;
		assert.ok(addBtn);
		addBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
		byId.get('saveBtn')!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
		const saveMsg = posted.find((m) => m.type === 'save')!;
		const childOps = saveMsg.childOps as Array<{ op: string; childKind: string; templateType?: string }>;
		assert.ok(childOps.some((op) => op.op === 'add' && op.childKind === 'template' && op.templateType === 'HTML_DOCUMENT'));
	});
});
