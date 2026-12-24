import * as assert from 'node:assert';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { buildNavigatorContextMenu } from '../../features/metadata/metadataNavigatorCore';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');

interface MenuEntry {
	command?: string;
	when?: string;
	group?: string;
}

function contributes(): {
	commands: Array<{ command: string; title: string }>;
	views?: Record<string, Array<{ id: string }>>;
	menus: Record<string, MenuEntry[]>;
} {
	return JSON.parse(fs.readFileSync(path.join(EXTENSION_ROOT, 'package.json'), 'utf8')).contributes;
}

/** Пункты контекстного меню узла Studio-навигатора, в порядке групп. */
function menuFor(viewItem: string): string[] {
	return buildNavigatorContextMenu(viewItem).map((item) => item.label);
}

/** contextValue узлов дерева: собирается в metadataTreeView по виду объекта. */
const NODES = {
	source: 'metadataSourceConfigLike mdMainSource mdDesigner',
	externalRoot: 'metadataSourceExternalArtifact mdDesigner',
	group: 'metadataGroup_catalogs',
	groupWithoutCreate: 'metadataGroup_informationRegisters',
	catalog: 'metadataObjectProperties mdMainSource mdObjModule mdMgrModule mdDesigner',
	commonModule: 'metadataObjectProperties mdModule',
	commonForm: 'metadataObjectProperties mdFormModule',
	subsystem: 'metadataObjectPropertiesSubsystem',
	role: 'metadataObjectProperties',
	externalArtifact: 'metadataLeafFile',
	leafNoFile: 'metadataLeafNoFile',
	attributesSection: 'metadataObjectSection mdSectionAdd',
	otherSection: 'metadataObjectSection',
	dimensionsSection: 'metadataObjectSection mdSectionAdd',
	attribute: 'metadataChild_attribute mdChildEdit mdChildTyped mdChildDuplicate',
	tabularSection: 'metadataChild_tabularSection mdChildEdit mdChildDuplicate mdChildAdd',
	objectForm: 'metadataChild_form metadataObjectForm mdFormModule',
	readonlyChild: 'metadataChild_template',
	dimension: 'metadataChild_dimension mdChildEdit mdChildTyped mdChildDuplicate',
	command: 'metadataChild_command mdChildEdit',
	enumValue: 'metadataChild_value mdChildEdit mdChildDuplicate',
	edtSource: 'metadataSourceConfigLike mdMainSource mdEdt',
	edtCatalog: 'metadataObjectProperties mdMainSource mdObjModule mdMgrModule mdEdt',
	edtAttribute: 'metadataChild_attribute mdChildEdit mdChildTyped mdChildDuplicate mdEdt',
};

suite('контекстное меню дерева метаданных', () => {
	test('«Свойства» есть ровно у тех узлов, у которых свойства бывают', () => {
		const withProperties = [
			NODES.source,
			NODES.catalog,
			NODES.commonModule,
			NODES.commonForm,
			NODES.subsystem,
			NODES.role,
			NODES.externalArtifact,
			NODES.attribute,
			NODES.tabularSection,
			NODES.objectForm,
			NODES.readonlyChild,
		];
		for (const viewItem of withProperties) {
			assert.ok(menuFor(viewItem).includes('Свойства'), `нет «Свойства» у ${viewItem}`);
		}
		for (const viewItem of [
			NODES.externalRoot,
			NODES.group,
			NODES.groupWithoutCreate,
			NODES.leafNoFile,
			NODES.otherSection,
		]) {
			assert.ok(!menuFor(viewItem).includes('Свойства'), `лишние «Свойства» у ${viewItem}`);
		}
	});

	test('«Свойства» в меню одни: второго названия для того же действия нет', () => {
		for (const viewItem of Object.values(NODES)) {
			const properties = menuFor(viewItem).filter((title) => title.startsWith('Свойства'));
			assert.ok(properties.length <= 1, `у ${viewItem} несколько пунктов свойств: ${properties.join(', ')}`);
		}
	});

	test('«Добавить» живёт на разделе состава, а не на самом объекте', () => {
		// На объекте непонятно, что добавляют: реквизит, табличную часть, форму или макет.
		// Добавляют внутрь раздела, поэтому пункт стоит на нём.
		for (const viewItem of [NODES.attributesSection, NODES.tabularSection]) {
			assert.ok(menuFor(viewItem).includes('Добавить'), `нет «Добавить» у ${viewItem}`);
		}
		for (const viewItem of [NODES.catalog, NODES.role, NODES.commonModule, NODES.commonForm, NODES.subsystem]) {
			assert.ok(!menuFor(viewItem).includes('Добавить'), `лишнее «Добавить» у ${viewItem}`);
		}
	});

	test('ER-диаграмма у каждого объекта: связи бывают и входящие', () => {
		// Общий модуль виден в регламентном задании и подписке на событие, язык -
		// в объектах: отбирать по исходящим связям нельзя, диаграмма показывает обе стороны
		for (const viewItem of [
			NODES.catalog,
			NODES.subsystem,
			NODES.externalArtifact,
			NODES.commonModule,
			NODES.commonForm,
			NODES.role,
		]) {
			assert.ok(menuFor(viewItem).includes('Открыть ER-диаграмму объекта'), `нет ER у ${viewItem}`);
		}
	});

	test('измерение, ресурс, значение и команда правятся наравне с реквизитом', () => {
		// Поддерживаются все перечисленные виды; раньше в меню были подключены только три вида
		for (const viewItem of [NODES.attribute, NODES.dimension, NODES.command]) {
			const menu = menuFor(viewItem);
			assert.ok(menu.includes('Переименовать'), `нет «Переименовать» у ${viewItem}`);
			assert.ok(menu.includes('Удалить'), `нет «Удалить» у ${viewItem}`);
		}
		// Дублирования команды объекта нет: пункта меню нет
		assert.ok(menuFor(NODES.dimension).includes('Дублировать'));
		assert.ok(!menuFor(NODES.command).includes('Дублировать'));
		// Без вида макета команд открытия нет: схема и табличный документ — разные пункты
		assert.deepStrictEqual(menuFor(NODES.readonlyChild), ['Свойства']);
		assert.ok(menuFor('metadataChild_template mdSpreadsheet').includes('Открыть макет'));
		assert.ok(!menuFor('metadataChild_template mdSpreadsheet').includes('Открыть схему компоновки'));
		assert.ok(menuFor('metadataChild_template mdDcs').includes('Открыть схему компоновки'));
		assert.ok(!menuFor('metadataChild_template mdDcs').includes('Открыть макет'));
	});

	test('«Добавить» есть у каждого поддерживаемого раздела дочерних узлов', () => {
		for (const viewItem of [NODES.attributesSection, NODES.dimensionsSection, NODES.tabularSection]) {
			assert.ok(menuFor(viewItem).includes('Добавить'), `нет «Добавить» у ${viewItem}`);
		}
		assert.ok(!menuFor(NODES.otherSection).includes('Добавить'));
	});

	test('у формы два XML: описание и содержимое', () => {
		const form = menuFor(NODES.objectForm);
		assert.ok(form.includes('Открыть XML'), 'нет XML описания формы');
		assert.ok(form.includes('Открыть XML содержимого'), 'нет XML содержимого формы');
		// У обычного объекта содержимого формы нет
		assert.ok(!menuFor(NODES.catalog).includes('Открыть XML содержимого'));
	});

	test('«Открыть XML» у каждого узла с файлом', () => {
		for (const viewItem of [NODES.source, NODES.catalog, NODES.subsystem, NODES.role, NODES.externalArtifact]) {
			assert.ok(menuFor(viewItem).includes('Открыть XML'), `нет «Открыть XML» у ${viewItem}`);
		}
	});

	test('токен вида не ломает отбор по виду узла', () => {
		// Сравнение viewItem == вид на составной строке молча выключало бы пункт
		assert.deepStrictEqual(
			menuFor('metadataLeafFile mdEr').filter((title) => title !== 'Открыть модуль объекта'),
			menuFor(NODES.externalArtifact)
		);
		assert.ok(menuFor(NODES.subsystem).includes('Фильтр по подсистеме'));
	});

	test('корень чужой версии выгрузки: «Открыть XML» остаётся', () => {
		// Признак формата дописан к виду узла, а отбор велся сравнением целиком
		const unsupported = menuFor('metadataSourceUnsupported mdDesigner');
		assert.ok(unsupported.includes('Открыть XML'), unsupported.join(' → '));
	});

	test('на полной поддержке у корня нет лишнего «Собрать»', () => {
		for (const viewItem of [NODES.catalog, NODES.role, NODES.group, NODES.attribute]) {
			assert.ok(!menuFor(viewItem).includes('Собрать'), `лишнее «Собрать» у ${viewItem}`);
		}
	});

	test('«Удалить» у корня расширения и не у основной конфигурации', () => {
		for (const viewItem of [
			'metadataSourceConfigLike metadataExtensionRoot mdDesigner',
			'metadataSourceUnsupported metadataExtensionRoot mdDesigner',
			'metadataSourceConfigLike metadataExtensionRoot mdEdt',
		]) {
			assert.ok(menuFor(viewItem).includes('Удалить'), `нет «Удалить» у ${viewItem}`);
		}
		for (const viewItem of [NODES.source, NODES.edtSource, NODES.group, NODES.externalRoot]) {
			assert.ok(!menuFor(viewItem).includes('Удалить'), `лишнее «Удалить» у ${viewItem}`);
		}
	});

	test('на корне выгрузки: смотрим, создаём внешние, проверяем, свойства замыкают', () => {
		assert.deepStrictEqual(menuFor(NODES.source), [
			'Открыть модуль внешнего соединения',
			'Открыть модуль приложения',
			'Открыть модуль сеанса',
			'Открыть XML',
			'Создать внешний отчёт',
			'Создать внешнюю обработку',
			'Проверить выгрузку',
			'Свойства',
		]);
		const extMenu = menuFor('metadataSourceConfigLike metadataExtensionRoot mdEdt');
		assert.ok(!extMenu.includes('Создать внешний отчёт'), 'не должно быть на корне расширения');
		assert.ok(!extMenu.includes('Создать внешнюю обработку'), 'не должно быть на корне расширения');
	});

	test('у внешней обработки просмотр стоит до правок', () => {
		const menu = menuFor(NODES.externalArtifact);
		const xml = menu.indexOf('Открыть XML');
		const rename = menu.indexOf('Переименовать');
		assert.ok(xml >= 0 && rename >= 0, `меню внешней обработки: ${menu.join(' → ')}`);
		assert.ok(xml < rename, `ожидался XML → Переименовать, а не ${menu.join(' → ')}`);
	});

	test('порядок групп как в проводнике: открыть, показать, править, копировать, удалить, свойства', () => {
		const groups = (menus: string[]) => menus;
		const catalog = groups(menuFor(NODES.catalog));
		const order = [
			'Открыть модуль объекта',
			'Открыть XML',
			'Открыть ER-диаграмму объекта',
			'Переименовать',
			'Дублировать',
			'Копировать имя',
			'Копировать путь',
			'Удалить',
			'Свойства',
		];
		const positions = order.map((title) => catalog.indexOf(title));
		assert.ok(
			positions.every((value) => value >= 0),
			`в меню справочника не хватает пунктов: ${order.filter((_, i) => positions[i] < 0).join(', ')}`
		);
		const sorted = [...positions].sort((a, b) => a - b);
		assert.deepStrictEqual(positions, sorted, `порядок пунктов нарушен: ${catalog.join(' → ')}`);
	});

	test('поддержка стоит среди правок, а не среди копирования', () => {
		// Смена режима поддержки меняет объект: её место рядом с переименованием
		const supported = menuFor('metadataObjectProperties mdSupportRule');
		const order = ['Переименовать', 'Дублировать', 'Режим поддержки', 'Копировать имя', 'Удалить', 'Свойства'];
		const positions = order.map((title) => supported.indexOf(title));
		assert.ok(
			positions.every((value) => value >= 0),
			`в меню объекта на поддержке не хватает пунктов: ${supported.join(' → ')}`
		);
		assert.deepStrictEqual(positions, [...positions].sort((a, b) => a - b), supported.join(' → '));
	});

	test('на полной поддержке правило менять нечем: только снятие', () => {
		const locked = menuFor('metadataSourceConfigLike mdSupportRules mdDesigner');
		const order = ['Снять с поддержки', 'Проверить выгрузку', 'Свойства'];
		const positions = order.map((title) => locked.indexOf(title));
		assert.ok(positions.every((value) => value >= 0), locked.join(' → '));
		assert.deepStrictEqual(positions, [...positions].sort((a, b) => a - b), locked.join(' → '));
		assert.ok(!locked.includes('Режим поддержки'), 'правила ещё не включены');
	});

	test('у конфигурации с действующими правилами правило поддержки и снятие', () => {
		// Окно правила у конфигуратора одно на все субъекты, корень конфигурации в нём тоже узел
		const open = menuFor('metadataSourceConfigLike mdSupportRules mdSupportRule');
		const order = ['Режим поддержки', 'Снять с поддержки'];
		const positions = order.map((title) => open.indexOf(title));
		assert.ok(positions.every((value) => value >= 0), open.join(' → '));
		assert.deepStrictEqual(positions, [...positions].sort((a, b) => a - b), open.join(' → '));
		assert.ok(!open.includes('Включить возможность изменения'), 'правила уже действуют');
	});

	test('«Изменить тип» только у узлов, у которых есть тип', () => {
		for (const viewItem of [NODES.attribute, NODES.dimension, NODES.edtAttribute]) {
			assert.ok(menuFor(viewItem).includes('Изменить тип'), `нет «Изменить тип» у ${viewItem}`);
		}
		for (const viewItem of [NODES.tabularSection, NODES.command, NODES.enumValue, NODES.objectForm, NODES.catalog]) {
			assert.ok(!menuFor(viewItem).includes('Изменить тип'), `лишнее «Изменить тип» у ${viewItem}`);
		}
	});

	test('у проекта EDT есть проверка и заимствование в расширение', () => {
		const source = menuFor(NODES.edtSource);
		assert.ok(source.includes('Проверить выгрузку'), source.join(' → '));
		assert.ok(source.includes('Открыть модуль сеанса') && source.includes('Свойства'), source.join(' → '));
		const catalog = menuFor(NODES.edtCatalog);
		assert.ok(catalog.includes('Добавить объект в расширение'), catalog.join(' → '));
		assert.ok(catalog.includes('Открыть модуль объекта') && catalog.includes('Переименовать'), catalog.join(' → '));
		assert.ok(menuFor(NODES.source).includes('Проверить выгрузку'));
		assert.ok(menuFor(NODES.catalog).includes('Добавить объект в расширение'));
	});

	test('у ошибки дерева копирование и журнал, у остальных узлов их нет', () => {
		assert.deepStrictEqual(menuFor('metadataError'), ['Копировать текст ошибки', 'Показать журнал']);
		assert.deepStrictEqual(menuFor('metadataNotice'), ['Копировать текст ошибки', 'Показать журнал']);
		for (const viewItem of Object.values(NODES)) {
			const menu = menuFor(viewItem);
			assert.ok(!menu.includes('Копировать текст ошибки') && !menu.includes('Показать журнал'), `лишние пункты у ${viewItem}`);
		}
	});

	test('у группы и узла без файла меню пустое', () => {
		assert.deepStrictEqual(menuFor(NODES.groupWithoutCreate), []);
		assert.deepStrictEqual(menuFor(NODES.leafNoFile), []);
		assert.deepStrictEqual(menuFor(NODES.otherSection), []);
	});

	test('в package.json не осталось legacy записей 1c-agy-tools-metadata-{tree,search,filters}', () => {
		const { views, menus } = contributes();
		const metadataViews = views?.['1c-agy-tools-metadata'] ?? [];
		for (const legacyId of [
			'1c-agy-tools-metadata-tree',
			'1c-agy-tools-metadata-search',
			'1c-agy-tools-metadata-filters',
		]) {
			assert.strictEqual(metadataViews.some((v) => v.id === legacyId), false, `legacy view ${legacyId}`);
		}
		for (const [menuKey, entries] of Object.entries(menus)) {
			for (const entry of entries) {
				for (const legacyId of [
					'1c-agy-tools-metadata-tree',
					'1c-agy-tools-metadata-search',
					'1c-agy-tools-metadata-filters',
				]) {
					assert.strictEqual(
						(entry.when ?? '').includes(legacyId),
						false,
						`legacy view ${legacyId} in menus.${menuKey}`
					);
				}
			}
		}
	});
});
