/**
 * Node-тесты: команды формы, параметры, исключённые команды, каталог типов и глобальных команд.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	addEdtFormCommand,
	addEdtFormParameter,
	deleteEdtFormCommand,
	deleteEdtFormParameter,
	readEdtFormCommands,
	readEdtFormParameters,
	suggestEdtFormCommandName,
	toggleEdtExcludedCommand,
	updateEdtFormCommand,
	updateEdtFormParameter,
} from '../../features/metadata/edtFormCommandMutator';
import { buildEdtFormTypeCatalog } from '../../features/metadata/edtFormTypeCatalog';
import { loadEdtGlobalCommandsCatalog } from '../../features/metadata/edtFormCommandsCatalog';

const BASE_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>Объект</name>
    <id>1</id>
  </attributes>
</form:Form>
`;

test('edtFormCommandMutator: CRUD команд формы, параметров и excludedCommands', () => {
	assert.equal(suggestEdtFormCommandName(BASE_FORM), 'Команда1');
	const withCmd = addEdtFormCommand(BASE_FORM, { name: 'Команда1', title: 'Выполнить' });
	assert.equal(readEdtFormCommands(withCmd).length, 1);

	const updatedCmd = updateEdtFormCommand(withCmd, 'Команда1', {
		name: 'Подбор',
		title: 'Подбор товаров',
		action: 'ПодборТоваров',
		shortcut: 'F7',
		modifiesStoredData: true,
		representation: 'PictureAndText',
	});
	const details = readEdtFormCommands(updatedCmd).find((c) => c.name === 'Подбор');
	assert.ok(details);
	assert.equal(details.title, 'Подбор товаров');
	assert.equal(details.action, 'ПодборТоваров');
	assert.equal(details.shortcut, 'F7');
	assert.equal(details.modifiesStoredData, true);
	assert.equal(details.representation, 'PictureAndText');

	const withParam = addEdtFormParameter(updatedCmd, { name: 'КлючОтбора', types: ['String'], keyParameter: true });
	const updatedParam = updateEdtFormParameter(withParam, 'КлючОтбора', {
		types: ['CatalogRef.Контрагенты'],
		comment: 'Фильтр',
	});
	const params = readEdtFormParameters(updatedParam);
	assert.equal(params.length, 1);
	assert.deepEqual(params[0].valueType.types, ['CatalogRef.Контрагенты']);
	assert.equal(params[0].keyParameter, true);
	assert.equal(params[0].comment, 'Фильтр');

	const withExcl = toggleEdtExcludedCommand(updatedParam, 'Form.StandardCommand.Write', true);
	assert.ok(withExcl.includes('<excludedCommands>Form.StandardCommand.Write</excludedCommands>'));
	const withoutExcl = toggleEdtExcludedCommand(withExcl, 'Form.StandardCommand.Write', false);
	assert.ok(!withoutExcl.includes('<excludedCommands>Form.StandardCommand.Write</excludedCommands>'));

	const afterDelCmd = deleteEdtFormCommand(withoutExcl, 'Подбор');
	assert.equal(readEdtFormCommands(afterDelCmd).length, 0);
	const afterDelParam = deleteEdtFormParameter(afterDelCmd, 'КлючОтбора');
	assert.equal(readEdtFormParameters(afterDelParam).length, 0);
});

test('buildEdtFormTypeCatalog & loadEdtGlobalCommandsCatalog: собирают типы и глобальные команды из EDT src/', async () => {
	const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-cmd-cat-'));
	try {
		await fs.mkdir(path.join(tmpRoot, 'Catalogs', 'Контрагенты'), { recursive: true });
		await fs.mkdir(path.join(tmpRoot, 'CommonCommands', 'ОбщиеНастройки'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'CommonCommands', 'ОбщиеНастройки', 'ОбщиеНастройки.mdo'),
			`<mdclass:CommonCommand><name>ОбщиеНастройки</name><synonym><key>ru</key><value>Общие настройки</value></synonym><group>ActionsPanelTools</group></mdclass:CommonCommand>`,
			'utf8'
		);
		await fs.mkdir(path.join(tmpRoot, 'Subsystems', 'Продажи'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'Subsystems', 'Продажи', 'Продажи.mdo'),
			`<mdclass:Subsystem><name>Продажи</name><synonym><key>ru</key><value>Продажи</value></synonym><includeInCommandInterface>true</includeInCommandInterface><content>CommonCommand.ОбщиеНастройки</content></mdclass:Subsystem>`,
			'utf8'
		);
		await fs.mkdir(path.join(tmpRoot, 'Documents', 'Заказ'), { recursive: true });
		await fs.writeFile(
			path.join(tmpRoot, 'Documents', 'Заказ', 'Заказ.mdo'),
			`<mdclass:Document><name>Заказ</name><synonym><key>ru</key><value>Заказ</value></synonym><commands><name>Печать</name><synonym><key>ru</key><value>Печать заказа</value></synonym><commandParameterType><types>DocumentRef.Заказ</types></commandParameterType></commands></mdclass:Document>`,
			'utf8'
		);

		const typeCatalog = await buildEdtFormTypeCatalog(tmpRoot, {
			Enum: ['cfg:EnumRef.ВидыЦен'],
		});
		assert.ok(typeCatalog.primitives.some((p) => p.value === 'String' && p.label === 'Строка'));
		assert.ok(typeCatalog.categories.some((c) => c.prefix === 'CatalogRef' && c.items.some((i) => i.value === 'CatalogRef.Контрагенты')));
		assert.ok(typeCatalog.categories.some((c) => c.prefix === 'EnumRef' && c.items.some((i) => i.value === 'EnumRef.ВидыЦен')));

		const globalCmds = await loadEdtGlobalCommandsCatalog(tmpRoot, ['DocumentObject.Заказ'], ['CatalogRef.Контрагенты']);
		assert.equal(globalCmds.independentSubsystems.length, 1);
		assert.equal(globalCmds.independentSubsystems[0].title, 'Продажи');
		assert.equal(globalCmds.independentSubsystems[0].commands[0].name, 'ОбщиеНастройки');
		assert.equal(globalCmds.parameterizedObject.length, 1);
		assert.equal(globalCmds.parameterizedObject[0].name, 'Печать');
	} finally {
		await fs.rm(tmpRoot, { recursive: true, force: true });
	}
});
