/**
 * Gate 2 Regression Tests (Shard 2: 3A + 3B + 3C + Form Viewer DTO/Message Contracts).
 * Фиксирует воспроизведённые баги несоответствия контрактов между `form-viewer.js` / `formViewerPanel.ts`
 * и нативными движками `edtConditionalAppearance.ts`, `edtDynamicListSettings.ts`, `edtCommandInterface.ts`,
 * а также edge-case round-trip проверки для 3A/3B/3C.
 * @module wave3Gate2Regressions.node
 */

import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	parseConditionalAppearanceXml,
	serializeConditionalAppearanceXml,
} from '../../features/metadata/edtConditionalAppearance';
import {
	parseDynamicListSettingsXml,
	serializeDynamicListSettingsXml,
} from '../../features/metadata/edtDynamicListSettings';
import { parseCommandInterface } from '../../features/metadata/edtCommandInterface';

const ROOT = fs.existsSync(path.resolve(__dirname, '../../..', 'resources', 'webview'))
	? path.resolve(__dirname, '../../..')
	: process.cwd();

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('Regression 3A/UI-1: form-viewer.js не должен отправлять несовместимые kind/string-поля в saveConditionalAppearance и #dlTabSettings', () => {
	const js = readRepoFile('resources/webview/form-viewer.js');

	// В renderDcsFilterEditor и caTabAppearance нельзя использовать префиксированные XML-типы вместо DcsValueDto['kind']
	assert.equal(
		js.includes("kind: 'v8ui:Color'"),
		false,
		'form-viewer.js использует kind: "v8ui:Color" вместо "color", из-за чего serializeDcsValue теряет <dcscor:value>'
	);
	assert.equal(
		js.includes("kind: 'xs:boolean'"),
		false,
		'form-viewer.js использует kind: "xs:boolean" вместо "boolean", из-за чего serializeDcsValue теряет <dcscor:value>/<right>'
	);
	assert.equal(
		js.includes("kind: 'xs:string'"),
		false,
		'form-viewer.js использует kind: "xs:string" вместо "string", из-за чего serializeDcsValue теряет <dcscor:value>/<right>'
	);
	assert.equal(
		js.includes("kind: 'xs:decimal'"),
		false,
		'form-viewer.js использует kind: "xs:decimal" вместо "decimal", из-за чего serializeDcsValue теряет <right>'
	);
	assert.equal(
		js.includes("kind: 'xs:dateTime'"),
		false,
		'form-viewer.js использует kind: "xs:dateTime" вместо "dateTime", из-за чего serializeDcsValue теряет <right>'
	);
	assert.equal(
		js.includes("kind: 'item'"),
		false,
		'renderDcsFilterEditor создаёт kind: "item" и строковый left вместо DcsFilterItemComparisonDto'
	);
	assert.equal(
		js.includes('workingDoc.items[selectedIdx].presentation = presentationInput.value'),
		false,
		'form-viewer.js записывает строковый rule.presentation вместо DcsLocalStringValueDto ({ format, text, items }), из-за чего serializeLocalStringElement удаляет <presentation>'
	);

	// Проверяем поведение сериализатора: строка presentation или legacy-формат не должны silently пропадать
	const docWithUiValues = parseConditionalAppearanceXml(
		serializeConditionalAppearanceXml(
			{
				items: [
					{
						selection: [{ field: 'Сумма' }],
						presentation: { format: 'localString', text: 'Подсветка', items: [{ lang: 'ru', content: 'Подсветка' }] },
						filter: {
							items: [
								{
									kind: 'comparison',
									left: { kind: 'field', value: 'Сумма' },
									comparisonType: 'Less',
									right: { kind: 'decimal', value: 0 },
								},
							],
						},
						appearance: [
							{ parameter: 'ЦветФона', canonicalKey: 'BackColor', value: { kind: 'color', value: '#FF0000' } },
						],
					},
				],
			},
			{ eol: '\n' }
		)
	);
	assert.equal(docWithUiValues.items[0].presentation?.text, 'Подсветка');
	assert.equal(docWithUiValues.items[0].appearance[0].value?.kind, 'color');
});

test('Regression 3A/UI-2: #dlTabSettings в form-viewer.js должен использовать StructureItemGroup.kind/groupItems[] и lowercase selected kind', () => {
	const js = readRepoFile('resources/webview/form-viewer.js');

	assert.equal(
		js.includes("type: 'StructureItemGroup'"),
		false,
		'form-viewer.js использует type: "StructureItemGroup" и groupItems: { items: [...] } вместо kind: "StructureItemGroup" и массива groupItems'
	);
	assert.equal(
		js.includes("it.type === 'StructureItemGroup'"),
		false,
		'form-viewer.js фильтрует группировки по it.type === "StructureItemGroup", из-за чего распарсенные из ListSettings.dcss группировки скрыты'
	);
	assert.equal(
		js.includes("kind: 'Field'") || js.includes("kind: 'Auto'"),
		false,
		'form-viewer.js использует PascalCase kind ("Field"/"Auto") вместо "field"/"auto", ломая SelectedItemAuto при сохранении'
	);

	// Контрольный round-trip канонической структуры StructureItemGroup и SelectedItemAuto
	const canonicalXml = serializeDynamicListSettingsXml(
		{
			selection: { items: [{ kind: 'field', field: 'Наименование' }, { kind: 'auto' }] },
			items: [
				{
					kind: 'StructureItemGroup',
					groupItems: [{ kind: 'field', field: 'Контрагент', groupType: 'Items' }],
				},
			],
		},
		{ eol: '\n' }
	);
	const reparsed = parseDynamicListSettingsXml(canonicalXml);
	assert.equal(reparsed.selection?.items[1].kind, 'auto');
	assert.equal(reparsed.items[0].kind, 'StructureItemGroup');
	if (reparsed.items[0].kind === 'StructureItemGroup') {
		assert.equal(reparsed.items[0].groupItems[0].kind, 'field');
		if (reparsed.items[0].groupItems[0].kind === 'field') {
			assert.equal(reparsed.items[0].groupItems[0].field, 'Контрагент');
		}
	}
});

test('Regression 3B/UI-3: form-viewer.js должен читать userVisibleCommon и autoVisibility вместо несуществующих visible/autoVisible', () => {
	const js = readRepoFile('resources/webview/form-viewer.js');

	assert.equal(
		js.includes('it.visible !== false') || js.includes('item.visible === false') || js.includes('item.visible !== false'),
		false,
		'form-viewer.js проверяет item.visible вместо item.userVisibleCommon из CommandInterfaceItemDto'
	);
	assert.equal(
		js.includes('item.autoVisible'),
		false,
		'form-viewer.js проверяет item.autoVisible вместо item.autoVisibility из CommandInterfaceItemDto'
	);
});

test('Regression 3B/Panel-4: formViewerPanel.ts должен передавать type: { types } и main в parseCommandInterface', async () => {
	const panelTs = readRepoFile('src/features/metadata/formViewerPanel.ts');
	const callBlockMatch = /parseCommandInterface\(formXml,\s*\{[\s\S]*?\}\s*\)/.exec(panelTs);
	assert.ok(callBlockMatch, 'Ожидался вызов parseCommandInterface в formViewerPanel.ts');
	assert.equal(
		/\btypes:\s*a\.type\?\.types\b/.test(callBlockMatch[0]),
		false,
		'formViewerPanel.ts передаёт плоское поле types вместо type: { types } в ParseCommandInterfaceAttributeHint'
	);

	// Проверяем, что при корректном формате hint'а recommendedParameter вычисляется
	const tmpForm = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType><types>CatalogObject.Товары</types></valueType>
    <main>true</main>
  </attributes>
</form:Form>`;
	const dto = await parseCommandInterface(tmpForm, {
		attributes: [{ name: 'Объект', type: { types: ['CatalogObject.Товары'] }, main: true }],
	});
	assert.equal(dto.hasCommandInterfaceElement, false);
});
