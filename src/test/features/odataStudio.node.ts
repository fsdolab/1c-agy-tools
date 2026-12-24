/**
 * Pure Node tests for OData Studio Console (`odataMetadataParser`, safety guards,
 * zero-secret serialization, Webview Studio UI/CSP/zero-innerHTML invariants, and MCP policy).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	assertSafeODataTarget,
	buildODataQueryPreviewUrl,
	classifyODataEntitySet,
	formatODataRowsAsCsv,
	parseODataMetadataXml,
	sanitizeODataHistoryEntry,
	toWebviewCredentialsState,
} from '../../features/odata/odataMetadataParser';
import { isCommandExposedToPipeline } from '../../shared/pipelineCommandCatalog';

const candidateRoot = path.resolve(__dirname, '../../..');
const EXTENSION_ROOT = fs.existsSync(path.join(candidateRoot, 'package.json')) ? candidateRoot : process.cwd();

const SAMPLE_EDMX = `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
  <edmx:DataServices m:DataServiceVersion="3.0" xmlns:m="http://schemas.microsoft.com/ado/2007/06/dataservices/metadata">
    <Schema Namespace="StandardODATA" xmlns="http://schemas.microsoft.com/ado/2009/11/edm">
      <EntityType Name="Catalog_Номенклатура">
        <Key>
          <PropertyRef Name="Ref_Key" />
        </Key>
        <Property Name="Ref_Key" Type="Edm.Guid" Nullable="false" />
        <Property Name="Description" Type="Edm.String" />
        <Property Name="DeletionMark" Type="Edm.Boolean" Nullable="false" />
        <NavigationProperty Name="Parent" Relationship="StandardODATA.Catalog_Номенклатура_Parent" ToRole="Parent" FromRole="Catalog_Номенклатура" />
      </EntityType>
      <EntityType Name="Document_ЗаказКлиента">
        <Key>
          <PropertyRef Name="Ref_Key" />
        </Key>
        <Property Name="Ref_Key" Type="Edm.Guid" Nullable="false" />
        <Property Name="Number" Type="Edm.String" />
        <Property Name="Date" Type="Edm.DateTime" />
      </EntityType>
      <EntityType Name="InformationRegister_ЦеныНоменклатуры">
        <Key>
          <PropertyRef Name="Period" />
          <PropertyRef Name="Номенклатура_Key" />
        </Key>
        <Property Name="Period" Type="Edm.DateTime" Nullable="false" />
        <Property Name="Номенклатура_Key" Type="Edm.Guid" Nullable="false" />
        <Property Name="Цена" Type="Edm.Double" />
      </EntityType>
      <EntityType Name="AccumulationRegister_ОстаткиТоваров">
        <Key>
          <PropertyRef Name="Recorder" />
          <PropertyRef Name="LineNumber" />
        </Key>
        <Property Name="Recorder" Type="Edm.Guid" Nullable="false" />
        <Property Name="LineNumber" Type="Edm.Int64" Nullable="false" />
      </EntityType>
      <EntityType Name="ExchangePlan_Полный">
        <Key>
          <PropertyRef Name="Ref_Key" />
        </Key>
        <Property Name="Ref_Key" Type="Edm.Guid" Nullable="false" />
      </EntityType>
      <EntityType Name="Constant_ВалютаУчета">
        <Property Name="Value" Type="Edm.Guid" />
      </EntityType>
      <EnumType Name="ВидыНоменклатуры" UnderlyingType="Edm.Int32">
        <Member Name="Товар" Value="0" />
        <Member Name="Услуга" Value="1" />
      </EnumType>
      <EntityContainer Name="EnterpriseV8" m:IsDefaultEntityContainer="true">
        <EntitySet Name="Catalog_Номенклатура" EntityType="StandardODATA.Catalog_Номенклатура" />
        <EntitySet Name="Document_ЗаказКлиента" EntityType="StandardODATA.Document_ЗаказКлиента" />
        <EntitySet Name="InformationRegister_ЦеныНоменклатуры" EntityType="StandardODATA.InformationRegister_ЦеныНоменклатуры" />
        <EntitySet Name="AccumulationRegister_ОстаткиТоваров" EntityType="StandardODATA.AccumulationRegister_ОстаткиТоваров" />
        <EntitySet Name="ExchangePlan_Полный" EntityType="StandardODATA.ExchangePlan_Полный" />
        <EntitySet Name="Constant_ВалютаУчета" EntityType="StandardODATA.Constant_ВалютаУчета" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

describe('odataMetadataParser: EDMX parsing & categorization', () => {
	test('разбирает EDMX XML, свойства, ключи, навигацию, перечисления и категории', () => {
		const parsed = parseODataMetadataXml(`\uFEFF${SAMPLE_EDMX}`);
		assert.deepEqual(parsed.namespaces, ['StandardODATA']);
		assert.equal(parsed.totalEntitySets, 6);
		assert.equal(parsed.enumTypes.length, 1);
		assert.equal(parsed.enumTypes[0].name, 'ВидыНоменклатуры');
		assert.equal(parsed.enumTypes[0].members.length, 2);

		assert.equal(parsed.categories.Catalog.length, 1);
		assert.equal(parsed.categories.Document.length, 1);
		assert.equal(parsed.categories.InformationRegister.length, 1);
		assert.equal(parsed.categories.AccumulationRegister.length, 1);
		assert.equal(parsed.categories.ExchangePlan.length, 1);
		assert.equal(parsed.categories.Other.length, 1);

		const catalog = parsed.categories.Catalog[0];
		assert.equal(catalog.name, 'Catalog_Номенклатура');
		assert.deepEqual(catalog.keys, ['Ref_Key']);
		assert.equal(catalog.properties.length, 3);
		assert.equal(catalog.properties[0].isKey, true);
		assert.equal(catalog.properties[0].nullable, false);
		assert.equal(catalog.properties[1].nullable, true);
		assert.equal(catalog.navigationProperties.length, 1);
		assert.equal(catalog.navigationProperties[0].name, 'Parent');
	});

	test('classifyODataEntitySet корректно классифицирует префиксы', () => {
		assert.equal(classifyODataEntitySet('Catalog_Товары'), 'Catalog');
		assert.equal(classifyODataEntitySet('Document_Реализация'), 'Document');
		assert.equal(classifyODataEntitySet('InformationRegister_КурсыВалют'), 'InformationRegister');
		assert.equal(classifyODataEntitySet('AccumulationRegister_Продажи'), 'AccumulationRegister');
		assert.equal(classifyODataEntitySet('ExchangePlan_Обмен'), 'ExchangePlan');
		assert.equal(classifyODataEntitySet('ChartOfAccounts_Хозрасчетный'), 'Other');
	});

	test('обрабатывает большую схему (5000 EntitySet) без ошибок', () => {
		const types: string[] = [];
		const sets: string[] = [];
		for (let i = 0; i < 5000; i++) {
			const name = `Catalog_Entity_${i}`;
			types.push(`<EntityType Name="${name}"><Key><PropertyRef Name="Ref_Key"/></Key><Property Name="Ref_Key" Type="Edm.Guid" Nullable="false"/></EntityType>`);
			sets.push(`<EntitySet Name="${name}" EntityType="StandardODATA.${name}"/>`);
		}
		const xml = `<edmx:Edmx><edmx:DataServices><Schema Namespace="StandardODATA">${types.join('')}<EntityContainer>${sets.join('')}</EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;
		const parsed = parseODataMetadataXml(xml);
		assert.equal(parsed.totalEntitySets, 5000);
		assert.equal(parsed.categories.Catalog.length, 5000);
	});

	test('отклоняет пустой или некорректный XML', () => {
		assert.throws(() => parseODataMetadataXml(''), /Пустой/);
		assert.throws(() => parseODataMetadataXml('<root><foo/></root>'), /Schema/);
	});
});

describe('odataMetadataParser: защита DEMOAI27-STR и SYNC_IB_*', () => {
	test('блокирует DEMOAI27-STR и *-STR в строках подключения и HTTP URL', () => {
		assert.throws(() => assertSafeODataTarget('Srvr="127.0.0.1";Ref="DEMOAI27-STR";'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://127.0.0.1/DEMOAI27-STR/odata/standard.odata/'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://127.0.0.1/DEMOAI27%2DSTR/odata/standard.odata/'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://127.0.0.1/base/odata/standard.odata/?Ref=DEMOAI27-STR'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://localhost/DEMOAI27%2DSTR%ZZ/odata/standard.odata'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://localhost/base/odata/standard.odata/?$filter=DEMOAI27%2DSTR%ZZ'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://localhost/DEMOAI27%2DSTR/odata/%ZZ'), /-STR/);
		assert.throws(() => assertSafeODataTarget('http://localhost/DEMOAI27%2DSTR%/odata/standard.odata'), /-STR/);
	});

	test('блокирует SYNC_IB_CONNECTION / SYNC_IB_ODATA_URL / SYNC_IB_URL из .env и не светит пароли из URL', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-odata-guard-'));
		try {
			fs.writeFileSync(
				path.join(tmpDir, '.env'),
				[
					'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="ServiceSyncDb";',
					'SYNC_IB_ODATA_URL=http://127.0.0.1/CustomSyncPub/odata/standard.odata/',
					'PROTECTED_IB_PATTERNS=PROD_*',
				].join('\n'),
				'utf8'
			);

			assert.throws(
				() => assertSafeODataTarget('http://127.0.0.1/ServiceSyncDb/odata/standard.odata/', tmpDir, {}),
				/SYNC_IB_CONNECTION/
			);
			assert.throws(
				() => assertSafeODataTarget('http://127.0.0.1/CustomSyncPub/odata/standard.odata', tmpDir, {}),
				/SYNC_IB_ODATA_URL/
			);
			assert.throws(
				() => assertSafeODataTarget('http://127.0.0.1/PROD_ERP/odata/standard.odata/', tmpDir, {}),
				/PROTECTED_IB_PATTERNS/
			);

			let thrownMsg = '';
			try {
				assertSafeODataTarget('http://admin:MegaSecretPass99@127.0.0.1/DEMOAI27-STR/odata/standard.odata/', tmpDir, {});
			} catch (err) {
				thrownMsg = (err as Error).message;
			}
			assert.ok(thrownMsg.length > 0);
			assert.equal(thrownMsg.includes('MegaSecretPass99'), false);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('разрешает безопасные URL и строки подключения', () => {
		assert.doesNotThrow(() => assertSafeODataTarget('http://localhost:8314/ib/odata/standard.odata/', undefined, {}));
		assert.doesNotThrow(() => assertSafeODataTarget('http://127.0.0.1/DEMOAI27/odata/standard.odata/', undefined, {}));
		assert.doesNotThrow(() => assertSafeODataTarget('Srvr="127.0.0.1";Ref="DEMOAI27";', undefined, {}));
	});
});

describe('odataMetadataParser: секреты, история, URL и CSV', () => {
	test('toWebviewCredentialsState никогда не включает пароль', () => {
		const state = toWebviewCredentialsState('Admin', 'Secret123') as unknown as Record<string, unknown>;
		assert.deepEqual(state, { user: 'Admin', hasPassword: true });
		assert.equal('password' in state, false);
		assert.deepEqual(toWebviewCredentialsState('', ''), { user: '', hasPassword: false });
	});

	test('sanitizeODataHistoryEntry очищает учётные данные из serviceRoot', () => {
		const sanitized = sanitizeODataHistoryEntry({
			id: '1',
			timestamp: '2026-12-20T00:00:00.000Z',
			targetId: 'custom',
			targetLabel: 'Custom',
			serviceRoot: 'http://admin:secret@127.0.0.1/DEMOAI27/odata/standard.odata/$metadata',
			method: 'GET',
			resource: 'Catalog_Номенклатура',
			top: 10,
		});
		assert.equal(sanitized.serviceRoot, 'http://127.0.0.1/DEMOAI27/odata/standard.odata/');
		assert.equal(JSON.stringify(sanitized).includes('secret'), false);
	});

	test('buildODataQueryPreviewUrl и formatODataRowsAsCsv', () => {
		const url = buildODataQueryPreviewUrl('http://localhost:8314/ib', 'Catalog_Товары', {
			select: 'Ref_Key,Description',
			top: 5,
			count: true,
		});
		assert.match(url, /^http:\/\/localhost:8314\/ib\/odata\/standard\.odata\/Catalog_/);
		assert.match(url, /\$top=5/);
		assert.match(url, /\$inlinecount=allpages/);

		const csv = formatODataRowsAsCsv({
			'odata.metadata': 'http://x',
			value: [
				{ Ref_Key: '1', Description: 'Товар, "А"', 'Parent@odata.navigationLinkUrl': 'skip' },
				{ Ref_Key: '2', Description: 'Б' },
			],
		});
		assert.equal(csv, 'Ref_Key,Description\r\n1,"Товар, ""А"""\r\n2,Б');
	});
});

describe('OData Studio Console: Studio UI, CSP, zero innerHTML и MCP policy', () => {
	test('odata-studio.{html,css,js} и odataStudioPanel.ts соблюдают Studio UI и zero innerHTML', () => {
		const html = fs.readFileSync(path.join(EXTENSION_ROOT, 'resources/webview/odata-studio.html'), 'utf8');
		const css = fs.readFileSync(path.join(EXTENSION_ROOT, 'resources/webview/odata-studio.css'), 'utf8');
		const js = fs.readFileSync(path.join(EXTENSION_ROOT, 'resources/webview/odata-studio.js'), 'utf8');
		const host = fs.readFileSync(path.join(EXTENSION_ROOT, 'src/features/odata/odataStudioPanel.ts'), 'utf8');

		assert.ok(html.includes('Content-Security-Policy'));
		assert.equal(html.includes('unsafe-inline'), false);
		assert.ok(html.includes('{{AGY_UI_CSS_URI}}'));
		assert.ok(html.includes("script-src 'nonce-{{NONCE}}'"));

		assert.ok(css.includes('color-scheme: light'));
		assert.ok(css.includes('color-scheme: dark'));
		assert.ok(css.includes('--vscode-editor-background'));
		assert.ok(css.includes('--vscode-contrastBorder'));

		assert.equal(/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js), false);
		assert.ok(js.includes('agyThemeChanged'));
		assert.ok(host.includes('onDidChangeAnyTheme'));
		assert.ok(host.includes('agyThemeChanged'));
		assert.ok(host.includes('agyUiCssUri'));
	});

	test('1c-agy-tools.odata.openConsole скрыта из каталога автоматизации, а 1c-agy-tools.odata.query открыта', () => {
		assert.equal(isCommandExposedToPipeline('1c-agy-tools.odata.openConsole'), false);
		assert.equal(isCommandExposedToPipeline('1c-agy-tools.odata.query'), true);
	});

	test('odataHttpEngine, odataQueryBuilder, odataSchemaNavigator и odataMetadataParser не зависят от vscode; odataStudioPanel без sync_fs', () => {
		const pureNodeFiles = [
			'src/features/odata/odataHttpEngine.ts',
			'src/features/odata/odataQueryBuilder.ts',
			'src/features/odata/odataSchemaNavigator.ts',
			'src/features/odata/odataMetadataParser.ts',
		];
		for (const rel of pureNodeFiles) {
			const code = fs.readFileSync(path.join(EXTENSION_ROOT, rel), 'utf8');
			assert.equal(/(?:from\s+['"]vscode['"]|require\(\s*['"]vscode['"]\s*\))/.test(code), false, `${rel} must not import vscode`);
		}

		const panelSrc = fs.readFileSync(path.join(EXTENSION_ROOT, 'src/features/odata/odataStudioPanel.ts'), 'utf8');
		assert.equal(/from\s+['"]node:fs['"]/.test(panelSrc), false, 'odataStudioPanel.ts must not import sync node:fs');
		assert.equal(/\b(?:existsSync|readFileSync|writeFileSync|statSync|accessSync|readdirSync|mkdirSync|rmSync|cpSync)\b/.test(panelSrc), false, 'odataStudioPanel.ts must have 0 sync_fs calls');
	});
});
