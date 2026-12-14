import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { MdObjectPropertiesDto } from '../../features/metadata/edtMdoParser';
import {
	edtTypeToUiType,
	typeDisplayText,
	uiTypeToEdtType,
	type MetadataEditField,
	type MetadataEditTabSpec,
} from '../../features/metadata/edtObjectFieldTypes';
import { resolveEdtObjectDescriptor } from '../../features/metadata/edtObjectRegistry';
import { evaluateEdtObjectRules, validateEdtObject } from '../../features/metadata/edtObjectRules';
import {
	applyEditedScalars,
	applyTypeOptions,
	buildEdtObjectTabs,
} from '../../features/metadata/edtObjectSchema';
import {
	addEdtChildItem,
	deleteEdtChildItem,
	duplicateEdtChildItem,
	readEdtObjectViewModel,
	renameEdtChildItem,
	reorderEdtChildItems,
	updateEdtChildScalars,
} from '../../features/metadata/edtObjectAdapter';

function makeDto(kind: string, internalName: string, extra: Record<string, unknown> = {}): MdObjectPropertiesDto {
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
	};
	if (desc?.bridgeKey && !(desc.bridgeKey in dto)) {
		dto[desc.bridgeKey] = {};
	}
	return dto as unknown as MdObjectPropertiesDto;
}

function allFields(tabs: readonly MetadataEditTabSpec[]): MetadataEditField[] {
	return tabs.flatMap((tab) => tab.groups.flatMap((group) => [...group.fields]));
}

function fieldByPath(tabs: readonly MetadataEditTabSpec[], dotPath: string): MetadataEditField | undefined {
	return allFields(tabs).find((f) => f.path === dotPath);
}

suite('edtObjectSchema: справочник, документ, перечисление, константа, общий модуль', () => {
	test('справочник: вкладки EDT, формы, владельцы и поля блокировки', () => {
		const props = makeDto('catalog', 'Номенклатура', {
			attributes: [{ name: 'Артикул', synonym: 'Артикул', comment: '' }],
			catalog: {
				hierarchical: false,
				codeLength: 9,
				choiceMode: 'BOTH_WAYS',
				owners: ['Catalog.Организации'],
			},
		});
		const tabs = buildEdtObjectTabs(props, {
			internalName: 'Номенклатура',
			formNames: ['ФормаСписка'],
			commandNames: [],
			catalogNames: ['Организации', 'Контрагенты'],
			documentNames: ['ЗаказПокупателя'],
			basedOnOptions: [
				{ value: 'Document.ЗаказПокупателя', label: 'Документ: ЗаказПокупателя' },
				{ value: 'Catalog.Организации', label: 'Справочник: Организации' },
			],
			hasStandardAttributes: true,
		});
		const titles = tabs.map((t) => t.title);
		assert.ok(titles.includes('Основные'));
		assert.ok(titles.includes('Данные'));
		assert.ok(titles.includes('Стандартные реквизиты'));
		assert.ok(titles.includes('Формы'));
		assert.ok(titles.includes('Команды'));
		assert.ok(titles.includes('Макеты'));

		const objectForm = fieldByPath(tabs, 'catalog.defaultObjectForm');
		assert.ok(objectForm?.options?.some((o) => o.value === 'Catalog.Номенклатура.Form.ФормаСписка'));

		const owners = fieldByPath(tabs, 'catalog.owners');
		assert.ok(owners?.options?.some((o) => o.value === 'Catalog.Контрагенты'));
		assert.ok(owners?.options?.some((o) => o.value === 'Catalog.Организации'));

		const basedOn = fieldByPath(tabs, 'catalog.basedOn');
		assert.ok(basedOn?.options?.some((o) => o.value === 'Document.ЗаказПокупателя'));
		assert.ok(basedOn?.options?.some((o) => o.value === 'Catalog.Организации'));

		const lock = fieldByPath(tabs, 'catalog.dataLockFields');
		assert.strictEqual(lock?.control, 'refList');
		assert.ok(lock?.options?.some((o) => o.value === 'Catalog.Номенклатура.Attribute.Артикул'));
	});

	test('applyEditedScalars сохраняет структуру и применяет только редактируемые скаляры', () => {
		const raw = makeDto('catalog', 'Номенклатура', {
			attributes: [{ name: 'Артикул', synonym: 'Артикул', comment: '' }],
			commands: [{ name: 'Печать', synonym: 'Печать', comment: '' }],
			comment: 'из git',
			catalog: {
				hierarchical: false,
				choiceMode: 'BOTH_WAYS',
				codeLength: 9,
				defaultObjectForm: 'Catalog.Номенклатура.Form.ФормаЭлемента',
			},
		});
		const tabs = buildEdtObjectTabs(raw, { internalName: 'Номенклатура', formNames: ['ФормаЭлемента'] });
		const dto = applyEditedScalars(
			raw as unknown as Record<string, unknown>,
			{
				internalName: 'Взлом',
				synonym: 'Товары',
				attributes: [],
				catalog: {
					choiceMode: 'QUICK_CHOICE',
					codeLength: 11,
					defaultObjectForm: '',
				},
			},
			tabs,
		);
		const cat = dto.catalog as Record<string, unknown>;
		assert.strictEqual(dto.internalName, 'Номенклатура');
		assert.strictEqual(dto.synonym, 'Товары');
		assert.strictEqual(dto.comment, 'из git');
		assert.strictEqual((dto.attributes as unknown[]).length, 1);
		assert.strictEqual((dto.commands as unknown[]).length, 1);
		assert.strictEqual(cat.choiceMode, 'QUICK_CHOICE');
		assert.strictEqual(cat.codeLength, 11);
		assert.strictEqual(cat.defaultObjectForm, '');
	});

	test('документ: движения, нумератор и проведение', () => {
		const doc = makeDto('document', 'ЗаказПокупателя', {
			document: { posting: 'ALLOW', numberType: 'STRING', numberLength: 11 },
		});
		const tabs = buildEdtObjectTabs(doc, {
			internalName: 'ЗаказПокупателя',
			formNames: ['ФормаДокумента'],
			numeratorNames: ['ОбщийНумератор'],
			registerOptions: [{ value: 'AccumulationRegister.Остатки', label: 'Остатки', hint: 'Регистр накопления' }],
		});
		assert.ok(tabs.some((t) => t.id === 'edit_movements'));
		const rr = fieldByPath(tabs, 'document.registerRecords');
		assert.strictEqual(rr?.control, 'refList');
		assert.ok(rr?.options?.some((o) => o.value === 'AccumulationRegister.Остатки'));
		const numerator = fieldByPath(tabs, 'document.numerator');
		assert.ok(numerator?.options?.some((o) => o.value === 'DocumentNumerator.ОбщийНумератор'));
	});

	test('перечисление, константа, общий модуль: поля, типы и ограничения CFE', () => {
		const enumDto = makeDto('enum', 'СтатусыЗаказов', {
			objectBelonging: 'Adopted',
			propertyStates: { synonym: 'Extended' },
			extendable: ['synonym', 'defaultListForm', 'defaultChoiceForm', 'managerModule'],
			enumeration: { objectBelonging: 'ADOPTED', choiceMode: 'BOTH_WAYS' },
		});
		const enumTabs = buildEdtObjectTabs(enumDto, { formNames: ['ФормаСписка'], isExtension: true });
		const syn = fieldByPath(enumTabs, 'synonym');
		assert.strictEqual(syn?.state?.label, 'изменено');
		assert.notStrictEqual(syn?.readonly, true);
		assert.strictEqual(fieldByPath(enumTabs, 'enumeration.choiceMode')?.readonly, true);

		const constTabs = buildEdtObjectTabs(makeDto('constant', 'ВалютаУчета', { constant: {} }));
		assert.strictEqual(fieldByPath(constTabs, 'constant.type')?.control, 'type');

		const cmDto = makeDto('commonModule', 'ОбщегоНазначения', {
			commonModule: { server: false, serverCall: true, global: true, privileged: true, returnValuesReuse: 'DONT_USE' },
		});
		const cmTabs = buildEdtObjectTabs(cmDto);
		assert.strictEqual(fieldByPath(cmTabs, 'commonModule.serverCall')?.control, 'check');
		assert.strictEqual(fieldByPath(cmTabs, 'commonModule.returnValuesReuse')?.control, 'select');
		const cmIssues = validateEdtObject(cmDto, { isExtension: true });
		assert.ok(cmIssues.some((i) => i.code === 'common-module-server-call-without-server'));
		assert.ok(cmIssues.some((i) => i.code === 'cfe-common-module-privileged'));
	});
});

suite('edtObjectSchema: регистры, отчёты, планы и общие реквизиты', () => {
	test('регистры сведений, накопления, отчёты и обработки', () => {
		const infoTabs = buildEdtObjectTabs(makeDto('informationRegister', 'ГрафикиРаботы', { register: {} }), {
			internalName: 'ГрафикиРаботы',
			formNames: ['ФормаСписка'],
		});
		assert.strictEqual(fieldByPath(infoTabs, 'register.informationRegisterPeriodicity')?.control, 'select');
		assert.strictEqual(fieldByPath(infoTabs, 'register.writeMode')?.control, 'select');
		assert.ok(fieldByPath(infoTabs, 'register.recordPresentation'));
		assert.ok(
			fieldByPath(infoTabs, 'register.defaultRecordForm')?.options?.some(
				(o) => o.value === 'InformationRegister.ГрафикиРаботы.Form.ФормаСписка',
			),
		);

		const accumDto = makeDto('accumulationRegister', 'Остатки', {
			register: { registerType: 'BALANCE' },
		});
		const accumTabs = evaluateEdtObjectRules(
			accumDto,
			buildEdtObjectTabs(accumDto, { internalName: 'Остатки' }),
			{ v8Version: '8.3.27', isExtension: false },
		);
		assert.strictEqual(fieldByPath(accumTabs, 'register.registerType')?.control, 'select');
		assert.ok(fieldByPath(accumTabs, 'register.enableTotalsSplitting'));
		assert.strictEqual(fieldByPath(accumTabs, 'register.aggregates'), undefined);

		const reportTabs = buildEdtObjectTabs(makeDto('report', 'ДинамикаПродаж', { report: {} }), {
			internalName: 'ДинамикаПродаж',
			templateNames: ['ОсновнаяСхемаКомпоновкиДанных'],
			settingsStorageNames: ['ХранилищеВариантовОтчетов'],
		});
		assert.ok(
			fieldByPath(reportTabs, 'report.mainDataCompositionSchema')?.options?.some(
				(o) => o.value === 'Report.ДинамикаПродаж.Template.ОсновнаяСхемаКомпоновкиДанных',
			),
		);
		assert.ok(
			fieldByPath(reportTabs, 'report.variantsStorage')?.options?.some(
				(o) => o.value === 'SettingsStorage.ХранилищеВариантовОтчетов',
			),
		);
	});

	test('журнал документов, план обмена, ПВХ, задача, БП, план счетов, ПВР, общий реквизит', () => {
		const journalTabs = buildEdtObjectTabs(makeDto('documentJournal', 'СкладскиеДокументы', { documentJournal: {} }), {
			documentNames: ['ПоступлениеТоваров', 'СписаниеТоваров'],
		});
		assert.deepStrictEqual(
			fieldByPath(journalTabs, 'documentJournal.registeredDocuments')?.options?.map((o) => o.value),
			['Document.ПоступлениеТоваров', 'Document.СписаниеТоваров'],
		);

		const exchTabs = buildEdtObjectTabs(
			makeDto('exchangePlan', 'ОбменСФилиалами', {
				attributes: [{ name: 'ВерсияФормата', synonym: 'Версия формата', comment: '' }],
				exchangePlan: {},
			}),
			{
				internalName: 'ОбменСФилиалами',
				catalogNames: ['Организации'],
				documentNames: ['ПоступлениеТоваров'],
			},
		);
		assert.ok(fieldByPath(exchTabs, 'exchangePlan.distributedInfoBase'));
		assert.ok(fieldByPath(exchTabs, 'exchangePlan.includeConfigurationExtensions'));

		const chCharTabs = buildEdtObjectTabs(makeDto('chartOfCharacteristicTypes', 'ВидыСубконто', { chartOfCharacteristicTypes: {} }));
		assert.strictEqual(fieldByPath(chCharTabs, 'chartOfCharacteristicTypes.type')?.control, 'type');

		const taskTabs = buildEdtObjectTabs(makeDto('task', 'ЗадачаИсполнителя', { task: {} }), {
			informationRegisterNames: ['ЗадачиИсполнителей'],
			sessionParameterNames: ['ТекущийПользователь'],
		});
		assert.ok(fieldByPath(taskTabs, 'task.addressing')?.options?.some((o) => o.value === 'InformationRegister.ЗадачиИсполнителей'));
		assert.deepStrictEqual(
			fieldByPath(taskTabs, 'task.currentPerformer')?.options?.map((o) => o.value),
			['', 'SessionParameter.ТекущийПользователь'],
		);

		const bpTabs = buildEdtObjectTabs(makeDto('businessProcess', 'Согласование', { businessProcess: {} }), {
			taskNames: ['ЗадачаИсполнителя'],
		});
		assert.ok(fieldByPath(bpTabs, 'businessProcess.task')?.options?.some((o) => o.value === 'Task.ЗадачаИсполнителя'));

		const coaTabs = buildEdtObjectTabs(makeDto('chartOfAccounts', 'Хозрасчетный', { chartOfAccounts: {} }), {
			characteristicTypeNames: ['ВидыСубконто'],
		});
		assert.ok(
			fieldByPath(coaTabs, 'chartOfAccounts.extDimensionTypes')?.options?.some(
				(o) => o.value === 'ChartOfCharacteristicTypes.ВидыСубконто',
			),
		);
		assert.strictEqual(fieldByPath(coaTabs, 'chartOfAccounts.maxExtDimensionCount')?.control, 'number');

		const calcTabs = buildEdtObjectTabs(makeDto('chartOfCalculationTypes', 'ОсновныеНачисления', { chartOfCalculationTypes: {} }), {
			calculationTypeNames: ['ОсновныеНачисления', 'ДополнительныеНачисления'],
		});
		assert.deepStrictEqual(
			fieldByPath(calcTabs, 'chartOfCalculationTypes.baseCalculationTypes')?.options?.map((o) => o.value),
			['ChartOfCalculationTypes.ОсновныеНачисления', 'ChartOfCalculationTypes.ДополнительныеНачисления'],
		);

		const caTabs = buildEdtObjectTabs(makeDto('commonAttribute', 'Организация', { commonAttribute: { usersSeparation: 'DONT_USE' } }));
		const usersSep = fieldByPath(caTabs, 'commonAttribute.usersSeparation');
		assert.deepStrictEqual(
			(usersSep?.options ?? []).map((o) => o.value).sort(),
			['DONT_USE', 'SEPARATE'],
		);
		assert.strictEqual(usersSep?.options?.find((o) => o.value === 'DONT_USE')?.label, 'Не использовать');
	});
});

suite('edtObjectFieldTypes & edtObjectAdapter: типы, квалификаторы и дочерний CRUD', () => {
	test('applyTypeOptions и преобразования EDT <-> UI типов', () => {
		const tabs = buildEdtObjectTabs(makeDto('constant', 'ВалютаУчета', { constant: {} }));
		const withTypes = applyTypeOptions(
			tabs,
			{ Catalog: ['cfg:CatalogRef.Валюты'], Document: ['cfg:DocumentRef.Заказ'] },
			{ Catalog: 'Справочник', Document: 'Документ' },
		);
		const options = fieldByPath(withTypes, 'constant.type')?.options ?? [];
		assert.ok(options.some((o) => o.value === 'xs:string' && o.label === 'Строка'));
		assert.strictEqual(options.find((o) => o.value === 'cfg:CatalogRef.Валюты')?.label, 'Валюты');
		assert.strictEqual(typeDisplayText('cfg:CatalogRef.Валюты', { CatalogRef: 'Справочник' }), 'Справочник: Валюты');

		const edtType = uiTypeToEdtType({
			types: ['xs:string', 'cfg:CatalogRef.Валюты'],
			stringQualifiers: { length: 25, allowedLength: 'VARIABLE' },
		});
		assert.deepStrictEqual(edtType.types, ['String', 'CatalogRef.Валюты']);
		assert.strictEqual(edtType.stringQualifiers?.length, 25);
		assert.strictEqual(edtType.stringQualifiers?.allowedLength, 'Variable');

		const uiType = edtTypeToUiType(edtType);
		assert.deepStrictEqual(uiType?.types, ['xs:string', 'cfg:CatalogRef.Валюты']);
		assert.strictEqual(uiType?.stringQualifiers?.allowedLength, 'VARIABLE');
	});

	test('CRUD и переупорядочивание дочерних элементов в .mdo через edtObjectAdapter', () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-spec-crud-'));
		try {
			const srcDir = path.join(tmpDir, 'src');
			const cfgDir = path.join(srcDir, 'Configuration');
			const catDir = path.join(srcDir, 'Catalogs', 'ТестСправочник');
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(catDir, { recursive: true });
			fs.writeFileSync(
				path.join(cfgDir, 'Configuration.mdo'),
				'<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">\n  <name>Тест</name>\n</mdclass:Configuration>\n',
				'utf8',
			);
			const mdoPath = path.join(catDir, 'ТестСправочник.mdo');
			fs.writeFileSync(
				mdoPath,
				'<?xml version="1.0" encoding="UTF-8"?>\n<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-222222222222">\n  <name>ТестСправочник</name>\n</mdclass:Catalog>\n',
				'utf8',
			);

			addEdtChildItem(mdoPath, 'attribute', 'Первый', { synonym: 'Первый' });
			addEdtChildItem(mdoPath, 'attribute', 'Второй', { synonym: 'Второй' });
			duplicateEdtChildItem(mdoPath, 'attribute', 'Второй', 'Копия');
			renameEdtChildItem(mdoPath, 'attribute', 'Копия', 'Третий');
			reorderEdtChildItems(mdoPath, 'attribute', ['Третий', 'Первый', 'Второй']);
			updateEdtChildScalars(mdoPath, 'attribute', 'Третий', { synonym: 'Обновлённый третий' });
			deleteEdtChildItem(mdoPath, 'attribute', 'Второй');

			const vm = readEdtObjectViewModel(mdoPath);
			assert.strictEqual(vm.ok, true);
			assert.deepStrictEqual(
				vm.dto.attributes.map((a) => [a.name, a.synonym]),
				[
					['Третий', 'Обновлённый третий'],
					['Первый', 'Первый'],
				],
			);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
