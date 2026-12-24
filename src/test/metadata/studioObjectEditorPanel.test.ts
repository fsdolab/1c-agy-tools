import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildAgyEngineBadgeMeta } from '../../shared/agyUiThemeCore';
import {
	readEdtConfigurationViewModel,
	readEdtExternalArtifactViewModel,
	readEdtObjectViewModel,
	readEdtSourceProperties,
	withEditLanguage,
} from '../../features/metadata/edtObjectAdapter';
import { STUDIO_OBJECT_EDITOR_VIEW_TYPE } from '../../features/metadata/studioObjectEditorPanel';
import {
	classifyTemplateContent,
	findTemplateContent,
	templateMenuTokenAsync,
} from '../../features/spreadsheet/spreadsheetTemplateCatalog';

const REPO_ROOT = path.resolve(__dirname, '../../..');

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

suite('studioObjectEditorPanel: единая панель 1C-AGY Studio и контракты', () => {
	test('сохраняет viewType 1cMetadataObjectProperties для привязки Ctrl+S в package.json', () => {
		assert.strictEqual(STUDIO_OBJECT_EDITOR_VIEW_TYPE, '1cMetadataObjectProperties');
		const pkg = JSON.parse(readRepoFile('package.json')) as {
			contributes: { keybindings: Array<{ command: string; key: string; when?: string }> };
		};
		const saveBinding = pkg.contributes.keybindings.find((k) => k.command === '1c-agy-tools.editors.save');
		assert.ok(saveBinding?.when?.includes(STUDIO_OBJECT_EDITOR_VIEW_TYPE));
	});

	test('buildAgyEngineBadgeMeta формирует телеметрию Native EDT без JRE', () => {
		const meta = buildAgyEngineBadgeMeta({
			engine: 'native-edt',
			parseMs: 7,
			details: ['Native EDT .mdo parser'],
		});
		assert.strictEqual(meta.isNative, true);
		assert.match(meta.badgeText, /Native EDT/);
		assert.match(meta.badgeText, /7\.0 мс/);
		assert.match(meta.badgeText, /Без JRE/);
	});

	test('studio-object-editor.html содержит строгий CSP nonce, Undo/Redo, поиск, фильтр CFE и кнопки Studio', () => {
		const html = readRepoFile('resources/webview/studio-object-editor.html');
		for (const token of [
			'Content-Security-Policy',
			"nonce-{{NONCE}}",
			'{{AGY_UI_CSS_URI}}',
			'{{CSS_URI}}',
			'data-agy-style="{{AGY_UI_STYLE}}"',
			'data-agy-accent="{{AGY_UI_ACCENT}}"',
			'data-agy-color-kind="{{AGY_UI_COLOR_KIND}}"',
			'id="engineBadge"',
			'id="enginePopover"',
			'id="undoBtn"',
			'id="redoBtn"',
			'id="discardBtn"',
			'id="saveBtn"',
			'id="propSearchInput"',
			'id="cfeModifiedOnlyChk"',
			'id="openMdoBtn"',
			'id="openRightsBtn"',
			'id="openPredefinedBtn"',
			'id="openDcsBtn"',
			'{{WIDGETS_JS_URI}}',
			'{{JS_URI}}',
		]) {
			assert.ok(html.includes(token), `studio-object-editor.html должен содержать ${token}`);
		}
	});

	test('webview JS не использует innerHTML/outerHTML/insertAdjacentHTML и поддерживает Undo/Redo, CFE фильтр и темы', () => {
		for (const rel of ['resources/webview/studio-object-editor.js', 'resources/webview/studio-object-widgets.js']) {
			const js = readRepoFile(rel);
			assert.strictEqual(
				/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js),
				false,
				`${rel} не должен использовать innerHTML/outerHTML/insertAdjacentHTML`,
			);
		}
		const editorJs = readRepoFile('resources/webview/studio-object-editor.js');
		for (const token of ['undoStack', 'redoStack', 'filterModifiedOnly', 'agyThemeChanged', 'saveRequested']) {
			assert.ok(editorJs.includes(token), `studio-object-editor.js должен содержать ${token}`);
		}

		const css = readRepoFile('resources/webview/studio-object-editor.css');
		for (const token of ['.mo-workspace', '.so-header', '.so-filter-bar', '.so-cfe-pill', '--vscode-contrastBorder']) {
			assert.ok(css.includes(token), `studio-object-editor.css должен содержать ${token}`);
		}
	});
});

suite('edtObjectAdapter: загрузка объектов, Configuration.mdo, внешних отчётов и исходников', () => {
	test('читает объект, конфигурацию CFE, внешний отчёт и свойства исходного файла нативно', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-panel-adapter-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const catDir = path.join(srcDir, 'Catalogs', 'Контрагенты');
			const extDir = path.join(tmpDir, 'ext', 'ExternalReports', 'ВнешнийОтчет');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(catDir, { recursive: true });
			fs.mkdirSync(extDir, { recursive: true });

			const cfgMdo = path.join(cfgDir, 'Configuration.mdo');
			fs.writeFileSync(
				cfgMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">',
					'  <name>РасширениеУчета</name>',
					'  <objectBelonging>Adopted</objectBelonging>',
					'  <configurationExtensionPurpose>AddOn</configurationExtensionPurpose>',
					'  <namePrefix>доп_</namePrefix>',
					'</mdclass:Configuration>',
					'',
				].join('\n'),
				'utf8',
			);

			const catMdo = path.join(catDir, 'Контрагенты.mdo');
			fs.writeFileSync(
				catMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-222222222222">',
					'  <name>Контрагенты</name>',
					'  <synonym><key>ru</key><value>Контрагенты</value></synonym>',
					'  <synonym><key>en</key><value>Counterparties</value></synonym>',
					'</mdclass:Catalog>',
					'',
				].join('\n'),
				'utf8',
			);

			const bslFile = path.join(catDir, 'ObjectModule.bsl');
			fs.writeFileSync(bslFile, '\uFEFFПроцедура ПриЗаписи(Отказ)\r\nКонецПроцедуры\r\n', 'utf8');

			const extMdo = path.join(extDir, 'ВнешнийОтчет.mdo');
			fs.writeFileSync(
				extMdo,
				[
					'<?xml version="1.0" encoding="UTF-8"?>',
					'<mdclass:ExternalReport xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="33333333-3333-3333-3333-333333333333">',
					'  <name>ВнешнийОтчет</name>',
					'</mdclass:ExternalReport>',
					'',
				].join('\n'),
				'utf8',
			);

			const cfgVm = readEdtConfigurationViewModel(cfgMdo);
			assert.strictEqual(cfgVm.ok, true);
			assert.strictEqual(cfgVm.isExtension, true);

			const catVm = readEdtObjectViewModel(catMdo);
			assert.strictEqual(catVm.ok, true);
			const enTabs = withEditLanguage(catVm.tabs, 'en');
			const synField = enTabs.flatMap((t) => t.groups).flatMap((g) => g.fields).find((f) => f.path === 'synonym');
			assert.strictEqual(synField?.feature, 'synonym');

			const extVm = readEdtExternalArtifactViewModel(extMdo);
			assert.strictEqual(extVm.ok, true);
			assert.ok(extVm.tabs.some((t) => t.id === 'edit_dcs'));

			const srcProps = readEdtSourceProperties(bslFile);
			assert.strictEqual(srcProps.isBsl, true);
			assert.strictEqual(srcProps.encoding, 'UTF-8-BOM');
			assert.strictEqual(srcProps.ownerName, 'Контрагенты');
			assert.strictEqual(srcProps.moduleType, 'Модуль объекта');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});

	test('поддерживает navigateTarget при повторном открытии и маршрутизирует макеты .mxlx/.mxl/.dcs', async () => {
		const panelSrc = readRepoFile('src/features/metadata/studioObjectEditorPanel.ts');
		assert.ok(panelSrc.includes("const existingPanel = revealOpenPanel(panelKind, targetPath);"));
		assert.ok(panelSrc.includes("type: 'navigateTarget'"));
		assert.ok(panelSrc.includes("if (kind === 'spreadsheet')"));
		assert.ok(panelSrc.includes('openSpreadsheetPanel(context,'));

		const webviewJs = readRepoFile('resources/webview/studio-object-editor.js');
		assert.ok(webviewJs.includes("if (msg.type === 'navigateTarget')"));
		assert.ok(webviewJs.includes('applyNavigationTarget(msg);'));

		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-tpl-routing-'));
		try {
			const catDir = path.join(tmpDir, 'src', 'Catalogs', 'Товары');
			const mxlxDir = path.join(catDir, 'Templates', 'ПечатьЭТ');
			const mxlDir = path.join(catDir, 'Templates', 'ДвоичныйМакет');
			const dcsDir = path.join(catDir, 'Templates', 'ОсновнаяСхема');
			fs.mkdirSync(mxlxDir, { recursive: true });
			fs.mkdirSync(mxlDir, { recursive: true });
			fs.mkdirSync(dcsDir, { recursive: true });

			const catMdo = path.join(catDir, 'Товары.mdo');
			fs.writeFileSync(catMdo, '<mdclass:Catalog><name>Товары</name></mdclass:Catalog>', 'utf8');
			const mxlxFile = path.join(mxlxDir, 'Template.mxlx');
			const mxlFile = path.join(mxlDir, 'Template.mxl');
			const dcsFile = path.join(dcsDir, 'Template.dcs');
			fs.writeFileSync(mxlxFile, '<document xmlns="http://v8.1c.ru/8.2/data/spreadsheet"/>', 'utf8');
			fs.writeFileSync(mxlFile, Buffer.from('MOXEL\x00\x01', 'binary'));
			fs.writeFileSync(dcsFile, '<DataCompositionSchema/>', 'utf8');

			assert.strictEqual(await findTemplateContent(catMdo, 'ПечатьЭТ'), mxlxFile);
			assert.strictEqual(await classifyTemplateContent(mxlxFile), 'spreadsheet');
			assert.strictEqual(await templateMenuTokenAsync(catMdo, 'ПечатьЭТ'), 'mdSpreadsheet');

			assert.strictEqual(await findTemplateContent(catMdo, 'ДвоичныйМакет'), mxlFile);
			assert.strictEqual(await classifyTemplateContent(mxlFile), 'binary');
			assert.strictEqual(await templateMenuTokenAsync(catMdo, 'ДвоичныйМакет'), undefined);

			assert.strictEqual(await findTemplateContent(catMdo, 'ОсновнаяСхема'), dcsFile);
			assert.strictEqual(await classifyTemplateContent(dcsFile), 'dcs');
			assert.strictEqual(await templateMenuTokenAsync(catMdo, 'ОсновнаяСхема'), 'mdDcs');
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
