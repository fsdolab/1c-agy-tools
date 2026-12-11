import * as assert from 'node:assert';
import {
	applyChildNodeEdits,
	childNodeDtoList,
	childNodeKindLabel,
	childNodeTabs,
	findChildNode,
} from '../../features/properties/childNodePropertiesSpec';
import { paletteGroupsFromSpec } from '../../features/properties/propertyPaletteSpec';

const objectDto = {
	kind: 'catalog',
	internalName: 'Валюты',
	attributes: [
		{ name: 'НаименованиеПолное', synonym: 'Наименование валюты', comment: '', type: { types: ['xs:string'] } },
		{ name: 'Наценка', synonym: 'Наценка', comment: 'процент', type: { types: ['xs:decimal'] } },
	],
	tabularSections: [{ name: 'Представления', synonym: 'Представления', comment: '' }],
};

suite('Свойства узлов состава объекта', () => {
	test('вид узла определяет список DTO и подпись', () => {
		assert.strictEqual(childNodeDtoList('attribute'), 'attributes');
		assert.strictEqual(childNodeDtoList('tabularSection'), 'tabularSections');
		assert.strictEqual(childNodeDtoList('value'), 'enumValues');
		assert.strictEqual(childNodeDtoList('form'), 'forms');
		assert.strictEqual(childNodeDtoList('template'), 'templates');
		assert.strictEqual(childNodeKindLabel('attribute'), 'Реквизит');
		assert.strictEqual(childNodeKindLabel('tabularAttribute'), 'Реквизит табличной части');
	});

	test('перерасчёт, таблица и куб описаны своими файлами: правки в палитре у них нет', () => {
		for (const kind of ['recalculation', 'table', 'cube']) {
			assert.strictEqual(childNodeDtoList(kind), undefined, kind);
		}
		assert.strictEqual(childNodeDtoList('command'), 'commands', 'команда лежит в составе целиком');
		const fields = childNodeTabs(false).flatMap((tab) => tab.groups.flatMap((group) => group.fields));
		assert.deepStrictEqual(
			fields.map((field) => [field.path, field.readonly]),
			[['name', true]],
			'видно только имя'
		);
	});

	test('узел находится по имени, один тип идёт значением для списка', () => {
		const node = findChildNode(objectDto, 'attributes', 'Наценка');

		assert.strictEqual(node?.synonym, 'Наценка');
		assert.strictEqual(node?.comment, 'процент');
		assert.strictEqual(node?.typeSingle, 'xs:decimal', 'тип правится списком, значение идёт как в XML');
	});

	test('нет такого узла - нет и свойств', () => {
		assert.strictEqual(findChildNode(objectDto, 'attributes', 'Нету'), undefined);
		assert.strictEqual(findChildNode(objectDto, 'dimensions', 'Наценка'), undefined);
	});

	test('правятся синоним, комментарий и тип, имя только показывается', () => {
		const node = findChildNode(objectDto, 'attributes', 'Наценка');
		const options = [{ value: 'xs:decimal', label: 'Число' }, { value: 'xs:string', label: 'Строка' }];
		const rows = new Map(
			paletteGroupsFromSpec(childNodeTabs(true, node, options), node).flatMap((g) => g.rows).map((r) => [r.key, r])
		);

		assert.strictEqual(rows.get('synonym')?.readonly, false);
		assert.strictEqual(rows.get('comment')?.readonly, false);
		assert.strictEqual(rows.get('name')?.readonly, true, 'переименование - отдельная операция');
		assert.strictEqual(rows.get('typeSingle')?.readonly, false, 'тип выбирается списком');
		assert.strictEqual(rows.get('typeSingle')?.kind, 'select');
	});

	test('у нередактируемого вида все строки только для чтения', () => {
		const rows = paletteGroupsFromSpec(childNodeTabs(false), { name: 'ФормаСписка' }).flatMap((g) => g.rows);

		assert.ok(rows.length > 0, 'имя всё равно показывается');
		assert.ok(rows.every((row) => row.readonly === true));
	});

	test('правка узла ложится в DTO объекта, остальное не трогается', () => {
		const next = applyChildNodeEdits(objectDto, 'attributes', 'Наценка', {
			synonym: 'Наценка на курс',
			comment: '',
			name: 'ДругоеИмя',
		}) as typeof objectDto;

		assert.strictEqual(next.attributes[1].synonym, 'Наценка на курс');
		assert.strictEqual(next.attributes[1].comment, '');
		assert.strictEqual(next.attributes[1].name, 'Наценка', 'имя через палитру не меняется');
		assert.strictEqual(next.attributes[0].synonym, 'Наименование валюты', 'соседний реквизит не тронут');
		assert.strictEqual(objectDto.attributes[1].synonym, 'Наценка', 'исходный DTO не меняется');
	});

	test('пропавший узел даёт пустой результат, а не порчу DTO', () => {
		assert.strictEqual(applyChildNodeEdits(objectDto, 'attributes', 'Нету', { synonym: 'X' }), undefined);
		assert.strictEqual(applyChildNodeEdits(objectDto, 'enumValues', 'Наценка', { synonym: 'X' }), undefined);
	});

	test('форма и макет читаются и редактируются через палитру узла', () => {
		const dto = {
			forms: [
				{
					name: 'ФормаЭлемента',
					synonym: 'Форма элемента',
					comment: '',
					formType: 'MANAGED',
					usePurposes: '',
					extendedPresentation: '',
					explanation: '',
				},
			],
			templates: [
				{
					name: 'ОсновнаяСхемаКомпоновкиДанных',
					synonym: 'СКД',
					comment: '',
					templateType: 'DATA_COMPOSITION_SCHEMA',
				},
			],
		};

		const formNode = findChildNode(dto, 'forms', 'ФормаЭлемента');
		assert.strictEqual(formNode?.formType, 'MANAGED');
		const formTabs = childNodeTabs(true, formNode);
		const formFields = formTabs[0].groups.flatMap((g) => g.fields);
		assert.ok(formFields.some((f) => f.path === 'formType' && f.control === 'select'));
		assert.ok(formFields.some((f) => f.path === 'usePurposes' && f.control === 'text'));
		assert.ok(formFields.some((f) => f.path === 'includeHelpInContents' && f.control === 'check'));
		assert.ok(formFields.some((f) => f.path === 'extendedPresentation' && f.control === 'text'));
		assert.ok(formFields.some((f) => f.path === 'explanation' && f.control === 'text'));

		const nextForm = applyChildNodeEdits(dto, 'forms', 'ФормаЭлемента', {
			formType: 'ORDINARY',
			usePurposes: 'PersonalComputer, MobileDevice',
			includeHelpInContents: 'true',
			extendedPresentation: 'Расш. представление',
			explanation: 'Пояснение формы',
		}) as typeof dto;
		assert.strictEqual(nextForm.forms[0].formType, 'ORDINARY');
		assert.strictEqual(nextForm.forms[0].usePurposes, 'PersonalComputer, MobileDevice');
		assert.strictEqual((nextForm.forms[0] as Record<string, unknown>).includeHelpInContents, true);
		assert.strictEqual(nextForm.forms[0].extendedPresentation, 'Расш. представление');
		assert.strictEqual(nextForm.forms[0].explanation, 'Пояснение формы');

		const tplNode = findChildNode(dto, 'templates', 'ОсновнаяСхемаКомпоновкиДанных');
		assert.strictEqual(tplNode?.templateType, 'DATA_COMPOSITION_SCHEMA');
		const tplFields = childNodeTabs(true, tplNode)[0].groups.flatMap((g) => g.fields);
		assert.ok(tplFields.some((f) => f.path === 'templateType' && f.control === 'select'));

		const nextTpl = applyChildNodeEdits(dto, 'templates', 'ОсновнаяСхемаКомпоновкиДанных', {
			templateType: 'HTML_DOCUMENT',
		}) as typeof dto;
		assert.strictEqual(nextTpl.templates[0].templateType, 'HTML_DOCUMENT');
	});
});
