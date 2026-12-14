import * as assert from 'node:assert';
import type { MdObjectPropertiesDto } from '../../features/metadata/edtMdoParser';
import type { MetadataEditTabSpec } from '../../features/metadata/edtObjectFieldTypes';
import {
	EDT_CHILD_DESCRIPTORS,
	EDT_OBJECT_DESCRIPTORS,
	EDT_SECTION_TITLES_RU,
	METADATA_OBJECT_NON_EXPANDABLE_TYPES,
	METADATA_OBJECT_SECTION_SOURCES_BY_TYPE,
	METADATA_SECTION_TITLE_BY_SOURCE,
	resolveEdtObjectDescriptor,
} from '../../features/metadata/edtObjectRegistry';
import {
	KNOWN_GROUP_TITLES,
	buildEdtObjectTabs,
	normalizeTabLayout,
} from '../../features/metadata/edtObjectSchema';

function minimalDto(kind: string, internalName = 'Объект'): MdObjectPropertiesDto {
	const desc = resolveEdtObjectDescriptor(kind);
	const dto: Record<string, unknown> = {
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
		forms: [{ name: 'ФормаОбъекта' }],
		commands: [{ name: 'Команда' }],
		templates: [{ name: 'Макет' }],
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
	};
	if (desc?.bridgeKey) {
		dto[desc.bridgeKey] = {};
	}
	return dto as unknown as MdObjectPropertiesDto;
}

const ctxBase = { formNames: ['ФормаОбъекта'], commandNames: ['Команда'], basedOnOptions: [{ value: 'Catalog.Контрагенты', label: 'Контрагенты' }] };
const byKind: ReadonlyArray<[string, MetadataEditTabSpec[]]> = [
	['catalog', buildEdtObjectTabs(minimalDto('catalog'), ctxBase)],
	['document', buildEdtObjectTabs(minimalDto('document'), ctxBase)],
	['enum', buildEdtObjectTabs(minimalDto('enum'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['constant', buildEdtObjectTabs(minimalDto('constant'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['commonModule', buildEdtObjectTabs(minimalDto('commonModule'))],
	['informationRegister', buildEdtObjectTabs(minimalDto('informationRegister'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['accumulationRegister', buildEdtObjectTabs(minimalDto('accumulationRegister'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['report', buildEdtObjectTabs(minimalDto('report'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'], templateNames: ['Схема'] })],
	['dataProcessor', buildEdtObjectTabs(minimalDto('dataProcessor'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['documentJournal', buildEdtObjectTabs(minimalDto('documentJournal'), { formNames: ['ФормаОбъекта'], commandNames: ['Команда'] })],
	['exchangePlan', buildEdtObjectTabs(minimalDto('exchangePlan'), ctxBase)],
	['chartOfCharacteristicTypes', buildEdtObjectTabs(minimalDto('chartOfCharacteristicTypes'), ctxBase)],
	['task', buildEdtObjectTabs(minimalDto('task'), ctxBase)],
	['businessProcess', buildEdtObjectTabs(minimalDto('businessProcess'), ctxBase)],
	['chartOfAccounts', buildEdtObjectTabs(minimalDto('chartOfAccounts'), ctxBase)],
	['chartOfCalculationTypes', buildEdtObjectTabs(minimalDto('chartOfCalculationTypes'), ctxBase)],
];

const CANONICAL_ORDER: Record<string, string[]> = {
	'Поле ввода': [
		'quickChoice',
		'choiceMode',
		'createOnInput',
		'inputByString',
		'searchStringModeOnInputByString',
		'fullTextSearchOnInputByString',
		'choiceDataGetModeOnInputByString',
		'choiceHistoryOnInput',
	],
	'Блокировка и история': [
		'dataLockFields',
		'dataLockControlMode',
		'fullTextSearch',
		'dataHistory',
		'updateDataHistoryImmediatelyAfterWrite',
		'executeAfterWriteDataHistoryVersionProcessing',
	],
	'Вспомогательные формы': [
		'auxiliaryObjectForm',
		'auxiliaryFolderForm',
		'auxiliaryListForm',
		'auxiliaryChoiceForm',
		'auxiliaryFolderChoiceForm',
		'auxiliaryRecordForm',
		'auxiliaryForm',
		'auxiliarySettingsForm',
		'auxiliaryVariantForm',
	],
	'Основные формы': [
		'defaultObjectForm',
		'defaultFolderForm',
		'defaultListForm',
		'defaultChoiceForm',
		'defaultFolderChoiceForm',
		'defaultRecordForm',
		'defaultForm',
		'defaultSettingsForm',
		'defaultVariantForm',
	],
};

function titles(tabs: readonly MetadataEditTabSpec[]): string[] {
	return tabs.map((tab) => tab.title);
}

suite('edtObjectRegistry & edtObjectSchema: канон раскладки', () => {
	test('реестр охватывает все 50+ видов МД, 26 дочерних видов и профили дерева', () => {
		assert.ok(Object.keys(EDT_OBJECT_DESCRIPTORS).length >= 50);
		assert.strictEqual(Object.keys(EDT_CHILD_DESCRIPTORS).length, 26);
		assert.strictEqual(Object.keys(EDT_SECTION_TITLES_RU).length, 44);
		assert.ok(METADATA_OBJECT_NON_EXPANDABLE_TYPES.includes('CommonModule'));
		assert.strictEqual(METADATA_SECTION_TITLE_BY_SOURCE.attributes, 'Реквизиты');
		assert.ok(METADATA_OBJECT_SECTION_SOURCES_BY_TYPE.Catalog.includes('tabularSections'));
	});

	test('все группы скалярных вкладок известны канону', () => {
		const unknown = new Set<string>();
		for (const [, tabs] of byKind) {
			for (const tab of tabs.filter((t) => t.kind === 'scalar')) {
				for (const group of tab.groups) {
					if (!KNOWN_GROUP_TITLES.includes(group.title)) {
						unknown.add(group.title);
					}
				}
			}
		}
		assert.deepStrictEqual([...unknown], [], 'группы вне канона попадут на «Основные»');
	});

	test('порядок вкладок при normalizeTabLayout соответствует канону и без дублей', () => {
		const canonical = [
			'Основные',
			'Данные',
			'Адресация',
			'Компоновка',
			'Субконто',
			'Расчёт',
			'Движения',
			'Регистрируемые документы',
			'Обмен данными',
			'Стандартные реквизиты',
			'Формы',
			'Команды',
			'Макеты',
			'Ввод на основании',
			'Состав',
		];

		for (const [kind, tabs] of byKind) {
			const scalarTabs = tabs.filter((t) => t.kind === 'scalar');
			const actual = titles(normalizeTabLayout(scalarTabs));
			const expected = canonical.filter((title) => actual.includes(title));
			assert.deepStrictEqual(actual, expected, `порядок вкладок: ${kind}`);
			assert.deepStrictEqual(actual, [...new Set(actual)], `вкладки не повторяются: ${kind}`);
		}
	});

	test('ссылки на модули у всех видов в группе «Модули» на вкладке «Основные»', () => {
		for (const [kind, tabs] of byKind) {
			const normalized = normalizeTabLayout(tabs.filter((t) => t.kind === 'scalar'));
			const modules = normalized
				.flatMap((tab) => tab.groups.map((group) => ({ tab: tab.title, group })))
				.filter((item) => item.group.fields.some((field) => field.control === 'moduleLink'));

			for (const item of modules) {
				assert.strictEqual(item.group.title, 'Модули', `модули вида ${kind}`);
				assert.strictEqual(item.tab, 'Основные', `вкладка модулей вида ${kind}`);
			}
		}
	});

	test('пустые вкладки не показываются, незнакомая группа переносится на «Основные»', () => {
		const normalized = normalizeTabLayout([
			{ id: 'edit_main', title: 'Основные', groups: [{ title: 'Основные', fields: [] }] },
			{
				id: 'edit_custom',
				title: 'Своё',
				groups: [{ title: 'Своя группа', fields: [{ path: 'x.y', label: 'Поле', control: 'text' }] }],
			},
		]);

		assert.deepStrictEqual(titles(normalized), ['Основные']);
		assert.deepStrictEqual(
			normalized[0].groups.map((group) => group.title),
			['Своя группа'],
		);
	});

	test('порядок свойств в типовых группах одинаковый у всех видов', () => {
		const order = (tabs: readonly MetadataEditTabSpec[], groupTitle: string): string[] =>
			normalizeTabLayout(tabs.filter((t) => t.kind === 'scalar'))
				.flatMap((tab) => tab.groups)
				.filter((group) => group.title === groupTitle)
				.flatMap((group) => group.fields.map((field) => field.path.slice(field.path.lastIndexOf('.') + 1)));

		for (const [kind, tabs] of byKind) {
			for (const groupTitle of ['Поле ввода', 'Блокировка и история', 'Основные формы', 'Вспомогательные формы']) {
				const canonical = CANONICAL_ORDER[groupTitle];
				const rank = (property: string): number => {
					const index = canonical.indexOf(property);
					return index === -1 ? canonical.length : index;
				};
				const actual = order(tabs, groupTitle);
				const sorted = actual
					.map((property, index) => ({ property, index }))
					.sort((a, b) => rank(a.property) - rank(b.property) || a.index - b.index)
					.map((item) => item.property);
				assert.deepStrictEqual(actual, sorted, `${kind}: порядок в группе «${groupTitle}»`);
			}
		}
	});
});

suite('edtObjectSchema: общие свойства ссылочных видов и виды без состава', () => {
	const referenceKinds = byKind.filter(([kind]) =>
		[
			'catalog',
			'document',
			'exchangePlan',
			'chartOfCharacteristicTypes',
			'task',
			'businessProcess',
			'chartOfAccounts',
			'chartOfCalculationTypes',
		].includes(kind),
	);

	test('поле ввода, история данных и вспомогательные формы есть у каждого ссылочного вида', () => {
		for (const [kind, tabs] of referenceKinds) {
			const paths = new Set(
				tabs
					.filter((t) => t.kind === 'scalar')
					.flatMap((tab) => tab.groups.flatMap((group) => group.fields.map((f) => f.path))),
			);
			const block = [...paths].find((path) => path.endsWith('.dataHistory'))?.split('.')[0];
			assert.ok(block, `${kind}: нет блока свойств`);
			for (const property of [
				'createOnInput',
				'searchStringModeOnInputByString',
				'fullTextSearchOnInputByString',
				'choiceDataGetModeOnInputByString',
				'fullTextSearch',
				'dataHistory',
				'updateDataHistoryImmediatelyAfterWrite',
				'executeAfterWriteDataHistoryVersionProcessing',
				'basedOn',
				'auxiliaryListForm',
			]) {
				assert.ok(paths.has(`${block}.${property}`), `${kind}: нет свойства ${property}`);
			}
		}
	});

	test('свойство не задваивается внутри скалярных вкладок', () => {
		for (const [kind, tabs] of referenceKinds) {
			const paths = tabs
				.filter((t) => t.kind === 'scalar')
				.flatMap((tab) => tab.groups.flatMap((group) => group.fields.map((field) => field.path)))
				.filter((path) => path.length > 0);

			assert.deepStrictEqual(paths, [...new Set(paths)], `${kind}: свойство встречается дважды`);
		}
	});

	test('раскладка видов без состава: имя, синоним и ключевые поля', () => {
		const cases: ReadonlyArray<[string, string]> = [
			['sessionParameter', 'sessionParameter.type'],
			['documentNumerator', 'documentNumerator.numberType'],
			['eventSubscription', 'eventSubscription.handler'],
			['scheduledJob', 'scheduledJob.methodName'],
			['commonCommand', 'commonCommand.representation'],
			['commonAttribute', 'commonAttribute.dataSeparation'],
			['commonPicture', 'commonPicture.availabilityForChoice'],
			['role', 'role.setForNewObjects'],
		];

		for (const [kind, keyPath] of cases) {
			const tabs = buildEdtObjectTabs(minimalDto(kind));
			const paths = tabs.flatMap((tab) => tab.groups.flatMap((group) => group.fields.map((f) => f.path)));
			assert.ok(paths.includes('internalName'), `${kind}: нет имени`);
			assert.ok(paths.includes('synonym'), `${kind}: нет синонима`);
			assert.ok(paths.includes(keyPath), `${kind}: нет свойства ${keyPath}`);
			assert.deepStrictEqual(paths, [...new Set(paths)], `${kind}: свойство встречается дважды`);
		}
	});
});
