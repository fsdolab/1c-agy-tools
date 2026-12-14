import * as assert from 'node:assert';
import type { MdObjectPropertiesDto } from '../../features/metadata/edtMdoParser';
import { getEdtEnumLabels, getEdtObjectEnums } from '../../features/metadata/edtEnumCatalog';
import {
	constToEdtLiteral,
	edtLiteralToConst,
	labelOf,
	type MetadataEditTabSpec,
} from '../../features/metadata/edtObjectFieldTypes';
import {
	applyEnumDictionary,
	buildEdtObjectTabs,
	ensureCurrentSelectValues,
	findUnknownEnumValues,
} from '../../features/metadata/edtObjectSchema';

function minimalDto(kind: string, internalName: string, extra: Record<string, unknown> = {}): MdObjectPropertiesDto {
	return {
		kind,
		internalName,
		synonym: internalName,
		comment: '',
		languageCode: 'ru',
		localStringProperties: {},
		attributes: [],
		tabularSections: [],
		enumValues: [],
		dimensions: [],
		resources: [],
		forms: [],
		commands: [],
		templates: [],
		columns: [],
		accountingFlags: [],
		extDimensionAccountingFlags: [],
		addressingAttributes: [],
		recalculations: [],
		operations: [],
		urlTemplates: [],
		channels: [],
		tables: [],
		cubes: [],
		functions: [],
		scalars: {},
		scalarMeta: {},
		...extra,
	} as unknown as MdObjectPropertiesDto;
}

const sampleTabs: MetadataEditTabSpec[] = [
	{
		id: 'edit_main',
		title: 'Основные',
		groups: [
			{
				title: 'Основные',
				fields: [
					{
						path: 'chartOfCharacteristicTypes.codeSeries',
						label: 'Серия кодов',
						control: 'select',
						options: [
							{ value: 'WHOLE_CHARACTERISTIC_KIND', label: 'Во всём плане видов характеристик' },
							{ value: 'WHOLE_CHART_OF_CHARACTERISTIC_TYPES', label: 'Опечатка' },
						],
					},
					{
						path: 'chartOfCharacteristicTypes.defaultObjectForm',
						label: 'Основная форма объекта',
						control: 'select',
						options: [{ value: '', label: '(не задана)' }, { value: 'Форма', label: 'Форма' }],
						clearable: true,
					},
					{ path: 'synonym', label: 'Синоним', control: 'text' },
				],
			},
		],
	},
];

const dictionary = {
	'chartOfCharacteristicTypes.codeSeries': ['WHOLE_CHARACTERISTIC_KIND', 'WITHIN_SUBORDINATION'],
};

suite('edtObjectSchema: словарь значений формата 1C:EDT', () => {
	test('значения не из словаря в список не попадают', () => {
		const applied = applyEnumDictionary(sampleTabs, dictionary);
		const field = applied[0].groups[0].fields[0];
		assert.deepStrictEqual(
			field.options?.map((option) => option.value),
			['WHOLE_CHARACTERISTIC_KIND', 'WITHIN_SUBORDINATION'],
		);
		assert.strictEqual(field.options?.[0].label, 'Во всём плане видов характеристик');
	});

	test('значение формата без подписи показывается константой', () => {
		const applied = applyEnumDictionary(sampleTabs, dictionary);
		assert.strictEqual(applied[0].groups[0].fields[0].options?.[1].label, 'WITHIN_SUBORDINATION');
	});

	test('свойства вне словаря с заданными опциями остаются как в спеке', () => {
		const applied = applyEnumDictionary(sampleTabs, dictionary);
		const formField = applied[0].groups[0].fields[1];
		assert.deepStrictEqual(
			formField.options?.map((option) => option.value),
			['', 'Форма'],
		);
		assert.strictEqual(formField.clearable, true);
		assert.strictEqual(applied[0].groups[0].fields[2].control, 'text');
	});

	test('findUnknownEnumValues перечисляет расхождения спеки со словарём', () => {
		assert.deepStrictEqual(findUnknownEnumValues(sampleTabs, dictionary), [
			'chartOfCharacteristicTypes.codeSeries: WHOLE_CHART_OF_CHARACTERISTIC_TYPES',
		]);
		assert.deepStrictEqual(findUnknownEnumValues(sampleTabs, {}), []);
	});

	test('edtEnumCatalog и конвертеры литералов согласованы', () => {
		const enums = getEdtObjectEnums();
		const labels = getEdtEnumLabels();
		assert.ok(Array.isArray(enums['catalog.codeType']));
		assert.ok(enums['catalog.codeType'].includes('STRING'));
		assert.strictEqual(edtLiteralToConst('DontUse'), 'DONT_USE');
		assert.strictEqual(constToEdtLiteral('DONT_USE'), 'DontUse');
		assert.strictEqual(labelOf({ values: labels.all, byProperty: labels.byProperty }, 'codeType', 'STRING'), 'Строка');
	});
});

suite('edtObjectSchema: значение из файла и общие формы', () => {
	const reportDto = minimalDto('report', 'ДинамикаФайлов', { report: {} });
	const reportTabs = buildEdtObjectTabs(reportDto, {
		internalName: 'ДинамикаФайлов',
		formNames: ['ФормаОтчёта'],
		commandNames: [],
		commonFormNames: ['ФормаОтчета'],
	});

	function options(tabs: readonly MetadataEditTabSpec[], path: string): Array<{ value: string; label: string }> {
		for (const tab of tabs) {
			for (const group of tab.groups) {
				for (const field of group.fields) {
					if (field.path === path) {
						return (field.options ?? []).map((option) => ({ value: option.value, label: option.label }));
					}
				}
			}
		}
		throw new Error(`нет поля ${path}`);
	}

	test('общие формы конфигурации идут кандидатами в основную форму', () => {
		const values = options(reportTabs, 'report.defaultForm').map((option) => option.value);
		assert.ok(values.includes('Report.ДинамикаФайлов.Form.ФормаОтчёта'));
		assert.ok(values.includes('CommonForm.ФормаОтчета'));
	});

	test('значение из файла попадает в список, даже если его нет среди кандидатов', () => {
		const applied = ensureCurrentSelectValues(reportTabs, {
			report: { defaultForm: 'CommonForm.ФормаОтчетаДругойПодсистемы' },
		});
		const found = options(applied, 'report.defaultForm').at(-1);
		assert.deepStrictEqual(found, {
			value: 'CommonForm.ФормаОтчетаДругойПодсистемы',
			label: 'ФормаОтчетаДругойПодсистемы',
		});
	});

	test('известное значение не задваивается', () => {
		const applied = ensureCurrentSelectValues(reportTabs, {
			report: { defaultForm: 'CommonForm.ФормаОтчета' },
		});
		assert.deepStrictEqual(options(applied, 'report.defaultForm'), options(reportTabs, 'report.defaultForm'));
	});

	test('пустое значение в select оставляет список без изменений', () => {
		const taskDto = minimalDto('task', 'ЗадачаИсполнителя', { task: { currentPerformer: '' } });
		const tabs = buildEdtObjectTabs(taskDto, {
			internalName: 'ЗадачаИсполнителя',
			sessionParameterNames: ['ТекущийПользователь'],
		});
		const performer = options(tabs, 'task.currentPerformer').map((o) => o.value);
		assert.deepStrictEqual(performer, ['', 'SessionParameter.ТекущийПользователь']);
	});
});
