/**
 * Node-тесты Milestone M3 (3B Core): парсер `<commandInterface>`, обнаружение команд
 * и мутатор командного интерфейса формы 1C:EDT (`edtCommandInterface.ts`).
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	applyCommandInterfaceMutation,
	parseCommandInterface,
	resolveCommandInterfaceGroupTitle,
} from '../../features/metadata/edtCommandInterface';

async function resolveDemoCfgSrc(): Promise<string | undefined> {
	const envRoot = process.env.DEMOAI27_ROOT?.trim();
	const candidates = [
		...(envRoot
			? [
					path.resolve(envRoot, 'DEMOAI27', 'src'),
					path.resolve(envRoot, 'cfg', 'DEMOAI27', 'src'),
				]
			: []),
		path.resolve('d:/DEV/EDT/DEMOAI27/DEMOAI27/src'),
		path.resolve(__dirname, '../../../..', 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
		path.resolve(process.cwd(), '..', 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
		path.resolve(process.cwd(), 'DEMOAI27', 'cfg', 'DEMOAI27', 'src'),
	];
	for (const candidate of candidates) {
		if (await pathExists(candidate)) {
			return candidate;
		}
	}
	return undefined;
}

async function pathExists(p: string): Promise<boolean> {
	try {
		await fs.access(p);
		return true;
	} catch {
		return false;
	}
}

const SAMPLE_MINIMAL_FORM = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <attributes>
    <name>Объект</name>
    <id>1</id>
    <valueType>
      <types>CatalogObject.Товары</types>
    </valueType>
    <main>true</main>
  </attributes>
  <formCommands>
    <name>ЛокальнаяКоманда</name>
    <title>
      <key>ru</key>
      <value>Выполнить локально</value>
    </title>
    <id>1</id>
  </formCommands>
  <commandInterface>
    <navigationPanel>
      <cmiFragmentRecord>
        <command>InformationRegister.Цены.StandardCommand.OpenByValue</command>
        <userVisible/>
      </cmiFragmentRecord>
      <cmiFragmentRecord>
        <command>AccumulationRegister.Остатки.StandardCommand.OpenByRecorder</command>
        <userVisible>
          <common>true</common>
          <for>
            <role>Role.Продавец</role>
          </for>
          <for>
            <value>true</value>
            <role>Role.Администратор</role>
          </for>
        </userVisible>
      </cmiFragmentRecord>
      <cmiFragmentRecord>
        <command>CommonCommand.ВажнаяНавигация</command>
        <type>Added</type>
        <group>FormNavigationPanelImportant</group>
        <index>0</index>
        <userVisible>
          <common>true</common>
        </userVisible>
      </cmiFragmentRecord>
      <cmiFragmentRecord>
        <command>CommonCommand.ДопСведения</command>
        <type>Added</type>
        <group>FormNavigationPanelSeeAlso</group>
        <index>0</index>
        <userVisible>
          <common>false</common>
        </userVisible>
      </cmiFragmentRecord>
    </navigationPanel>
    <commandBar>
      <cmiFragmentRecord>
        <command>Document.Счет.StandardCommand.CreateBasedOn</command>
        <userVisible>
          <common>true</common>
        </userVisible>
      </cmiFragmentRecord>
      <cmiFragmentRecord>
        <command>Form.Command.ЛокальнаяКоманда</command>
        <type>Added</type>
        <group>FormCommandBarImportant</group>
        <index>0</index>
        <userVisible>
          <common>true</common>
        </userVisible>
      </cmiFragmentRecord>
    </commandBar>
  </commandInterface>
  <extInfo xsi:type="form:CatalogFormExtInfo"/>
</form:Form>`;

test('parseCommandInterface разбирает стандартные группы, <userVisible/>, <for> роли и автопозиционирование', async () => {
	const dto = await parseCommandInterface(SAMPLE_MINIMAL_FORM);

	assert.equal(dto.hasCommandInterfaceElement, true);
	assert.equal(dto.navigationPanel.length, 4);
	assert.equal(dto.commandBar.length, 2);

	const nav0 = dto.navigationPanel[0];
	assert.equal(nav0.command, 'InformationRegister.Цены.StandardCommand.OpenByValue');
	assert.equal(nav0.type, 'Auto');
	assert.equal(nav0.group, 'FormNavigationPanelGoTo');
	assert.equal(nav0.groupTitle, 'Перейти');
	assert.equal(nav0.hasExplicitGroup, false);
	assert.equal(nav0.autoPosition, true);
	assert.equal(nav0.autoVisibility, false);
	assert.equal(nav0.userVisibleCommon, false);

	const nav1 = dto.navigationPanel[1];
	assert.equal(nav1.userVisibleCommon, true);
	assert.deepEqual(nav1.userVisibleFor, [
		{ role: 'Role.Продавец', value: false },
		{ role: 'Role.Администратор', value: true },
	]);

	assert.deepEqual(
		dto.navigationGroups.map((g) => [g.id, g.title, g.items.length]),
		[
			['FormNavigationPanelImportant', 'Важное', 1],
			['FormNavigationPanelGoTo', 'Перейти', 2],
			['FormNavigationPanelSeeAlso', 'См. также', 1],
		]
	);

	assert.deepEqual(
		dto.commandBarGroups.map((g) => [g.id, g.title, g.items.length]),
		[
			['FormCommandBarImportant', 'Важное', 1],
			['FormCommandBarCreateBasedOn', 'Создать на основании', 1],
		]
	);

	const localAvail = dto.availableCommands.find((c) => c.command === 'Form.Command.ЛокальнаяКоманда');
	assert.ok(localAvail);
	assert.equal(localAvail.title, 'Выполнить локально');
	assert.equal(localAvail.alreadyAdded, true);
});

test('resolveCommandInterfaceGroupTitle поддерживает стандартные, пользовательские и alias-группы', () => {
	assert.equal(resolveCommandInterfaceGroupTitle('FormNavigationPanelImportant'), 'Важное');
	assert.equal(resolveCommandInterfaceGroupTitle('FormNavigationPanelGoTo'), 'Перейти');
	assert.equal(resolveCommandInterfaceGroupTitle('FormNavigationPanelSeeAlso'), 'См. также');
	assert.equal(resolveCommandInterfaceGroupTitle('FormCommandBarImportant'), 'Важное');
	assert.equal(resolveCommandInterfaceGroupTitle('FormCommandBarCreateBasedOn'), 'Создать на основании');
	assert.equal(resolveCommandInterfaceGroupTitle('NavigationPanelImportant'), 'Важное');
	assert.equal(resolveCommandInterfaceGroupTitle('CommandBarCreateBasedOn'), 'Создать на основании');
	assert.equal(resolveCommandInterfaceGroupTitle('ActionsPanelTools'), 'Сервис');
	assert.equal(resolveCommandInterfaceGroupTitle('ActionsPanelReports'), 'Отчёты');
	assert.equal(resolveCommandInterfaceGroupTitle('CommandGroup.Печать'), 'Печать');

	const custom = new Map([['CommandGroup.МоиОтчеты', 'Отчёты по продажам']]);
	assert.equal(resolveCommandInterfaceGroupTitle('CommandGroup.МоиОтчеты', custom), 'Отчёты по продажам');
});

test('Configurator <defaultVisible> поддерживается только для чтения, запись всегда использует <userVisible>', async () => {
	const legacyXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <commandInterface>
    <navigationPanel>
      <cmiFragmentRecord>
        <command>Catalog.Валюты.StandardCommand.OpenList</command>
        <defaultVisible>false</defaultVisible>
      </cmiFragmentRecord>
    </navigationPanel>
    <commandBar/>
  </commandInterface>
</form:Form>`;

	const beforeDto = await parseCommandInterface(legacyXml);
	assert.equal(beforeDto.navigationPanel[0].userVisibleCommon, false);
	assert.equal(beforeDto.navigationPanel[0].autoVisibility, false);

	const mutated = applyCommandInterfaceMutation(legacyXml, {
		op: 'setVisibility',
		section: 'navigationPanel',
		target: 0,
		visible: true,
	});
	assert.equal(mutated.changed, true);
	assert.equal(mutated.xml.includes('<defaultVisible'), false);
	assert.ok(mutated.xml.includes('<userVisible>'));
	assert.ok(mutated.xml.includes('<common>true</common>'));

	const afterDto = await parseCommandInterface(mutated.xml);
	assert.equal(afterDto.navigationPanel[0].userVisibleCommon, true);
});

test('setVisibility сохраняет <for><role>...</role><value>...</value></for>, а setAutoVisibility и setAutoPosition управляют авто-режимами', async () => {
	const visRes = applyCommandInterfaceMutation(SAMPLE_MINIMAL_FORM, {
		op: 'setVisibility',
		section: 'navigationPanel',
		target: 'navigationPanel:1',
		visible: false,
	});
	assert.equal(visRes.changed, true);
	const visDto = await parseCommandInterface(visRes.xml);
	assert.equal(visDto.navigationPanel[1].userVisibleCommon, false);
	assert.deepEqual(visDto.navigationPanel[1].userVisibleFor, [
		{ role: 'Role.Продавец', value: false },
		{ role: 'Role.Администратор', value: true },
	]);

	const autoVisRes = applyCommandInterfaceMutation(visRes.xml, {
		op: 'setAutoVisibility',
		section: 'navigationPanel',
		target: 0,
		autoVisibility: true,
	});
	assert.equal(autoVisRes.changed, true);
	const autoVisDto = await parseCommandInterface(autoVisRes.xml);
	assert.equal(autoVisDto.navigationPanel[0].autoVisibility, true);
	assert.equal(autoVisDto.navigationPanel[0].userVisibleCommon, true);

	const addedAutoVisRes = applyCommandInterfaceMutation(autoVisRes.xml, {
		op: 'setAutoVisibility',
		section: 'navigationPanel',
		target: 2,
		autoVisibility: true,
	});
	assert.equal(addedAutoVisRes.changed, false);

	const fixPosRes = applyCommandInterfaceMutation(autoVisRes.xml, {
		op: 'setAutoPosition',
		section: 'navigationPanel',
		target: 0,
		autoPosition: false,
	});
	assert.equal(fixPosRes.changed, true);
	const fixPosDto = await parseCommandInterface(fixPosRes.xml);
	assert.equal(fixPosDto.navigationPanel[0].autoPosition, false);
	assert.equal(fixPosDto.navigationPanel[0].group, 'FormNavigationPanelGoTo');
	assert.equal(typeof fixPosDto.navigationPanel[0].index, 'number');

	const resetPosRes = applyCommandInterfaceMutation(fixPosRes.xml, {
		op: 'setAutoPosition',
		section: 'navigationPanel',
		target: 0,
		autoPosition: true,
	});
	assert.equal(resetPosRes.changed, true);
	const resetPosDto = await parseCommandInterface(resetPosRes.xml);
	assert.equal(resetPosDto.navigationPanel[0].autoPosition, true);
});

test('move up/down переупорядочивает <cmiFragmentRecord> и пересчитывает смежные <index>, а add/remove/setGroup/setCommandParameter работают чисто', async () => {
	let xml = SAMPLE_MINIMAL_FORM;
	const add1 = applyCommandInterfaceMutation(xml, {
		op: 'add',
		section: 'commandBar',
		command: 'CommonCommand.Первая',
		group: 'FormCommandBarImportant',
		commandParameter: 'Объект',
		visible: true,
	});
	assert.equal(add1.changed, true);
	xml = add1.xml;

	const add2 = applyCommandInterfaceMutation(xml, {
		op: 'add',
		section: 'commandBar',
		command: 'CommonCommand.Вторая',
		group: 'FormCommandBarImportant',
		visible: false,
	});
	assert.equal(add2.changed, true);
	xml = add2.xml;

	let dto = await parseCommandInterface(xml);
	const impGroup = dto.commandBarGroups.find((g) => g.id === 'FormCommandBarImportant');
	assert.ok(impGroup);
	assert.deepEqual(
		impGroup.items.map((i) => [i.command, i.index]),
		[
			['Form.Command.ЛокальнаяКоманда', 0],
			['CommonCommand.Первая', 1],
			['CommonCommand.Вторая', 2],
		]
	);

	const moveUp = applyCommandInterfaceMutation(xml, {
		op: 'move',
		section: 'commandBar',
		target: 'CommonCommand.Вторая',
		direction: 'up',
	});
	assert.equal(moveUp.changed, true);
	xml = moveUp.xml;

	dto = await parseCommandInterface(xml);
	const impAfterUp = dto.commandBarGroups.find((g) => g.id === 'FormCommandBarImportant')!;
	assert.deepEqual(
		impAfterUp.items.map((i) => [i.command, i.index]),
		[
			['Form.Command.ЛокальнаяКоманда', 0],
			['CommonCommand.Вторая', 1],
			['CommonCommand.Первая', 2],
		]
	);
	const posSecond = xml.indexOf('<command>CommonCommand.Вторая</command>');
	const posFirst = xml.indexOf('<command>CommonCommand.Первая</command>');
	assert.ok(posSecond > 0 && posFirst > posSecond);

	const setParam = applyCommandInterfaceMutation(xml, {
		op: 'setCommandParameter',
		section: 'commandBar',
		target: 'CommonCommand.Вторая',
		commandParameter: 'Объект.Ссылка',
	});
	assert.equal(setParam.changed, true);
	xml = setParam.xml;
	dto = await parseCommandInterface(xml);
	assert.equal(
		dto.commandBar.find((i) => i.command === 'CommonCommand.Вторая')?.commandParameter,
		'Объект.Ссылка'
	);

	const setGrp = applyCommandInterfaceMutation(xml, {
		op: 'setGroup',
		section: 'commandBar',
		target: 'CommonCommand.Вторая',
		group: 'FormCommandBarCreateBasedOn',
	});
	assert.equal(setGrp.changed, true);
	xml = setGrp.xml;
	dto = await parseCommandInterface(xml);
	assert.deepEqual(
		dto.commandBarGroups.find((g) => g.id === 'FormCommandBarImportant')!.items.map((i) => [i.command, i.index]),
		[
			['Form.Command.ЛокальнаяКоманда', 0],
			['CommonCommand.Первая', 1],
		]
	);
	assert.equal(
		dto.commandBar.find((i) => i.command === 'CommonCommand.Вторая')?.group,
		'FormCommandBarCreateBasedOn'
	);

	const rem = applyCommandInterfaceMutation(xml, {
		op: 'remove',
		section: 'commandBar',
		target: 'Form.Command.ЛокальнаяКоманда',
	});
	assert.equal(rem.changed, true);
	xml = rem.xml;
	dto = await parseCommandInterface(xml);
	assert.deepEqual(
		dto.commandBarGroups.find((g) => g.id === 'FormCommandBarImportant')!.items.map((i) => [i.command, i.index]),
		[['CommonCommand.Первая', 0]]
	);
});

test('add работает на форме без <commandInterface> и с самозакрывающимся <commandInterface/>, а remove сворачивает пустую секцию', async () => {
	const withoutCmi = `<?xml version="1.0" encoding="UTF-8"?>\r\n<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">\r\n  <extInfo xsi:type="form:CatalogFormExtInfo"/>\r\n</form:Form>`;
	const added = applyCommandInterfaceMutation(withoutCmi, {
		op: 'add',
		section: 'navigationPanel',
		command: 'CommonCommand.БыстрыйПереход',
		group: 'FormNavigationPanelImportant',
	});
	assert.equal(added.changed, true);
	assert.ok(added.xml.includes('\r\n'));
	assert.ok(added.xml.indexOf('<commandInterface>') < added.xml.indexOf('<extInfo'));

	const dto1 = await parseCommandInterface(added.xml);
	assert.equal(dto1.hasCommandInterfaceElement, true);
	assert.equal(dto1.navigationPanel.length, 1);

	const removed = applyCommandInterfaceMutation(added.xml, {
		op: 'remove',
		section: 'navigationPanel',
		target: 0,
	});
	assert.equal(removed.changed, true);
	assert.ok(removed.xml.includes('<navigationPanel/>'));
	const dto2 = await parseCommandInterface(removed.xml);
	assert.equal(dto2.navigationPanel.length, 0);

	const selfClosingCmi = `<?xml version="1.0" encoding="UTF-8"?>\n<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">\n  <commandInterface/>\n</form:Form>`;
	const addedSc = applyCommandInterfaceMutation(selfClosingCmi, {
		op: 'add',
		section: 'commandBar',
		command: 'CommonCommand.Печать',
		group: 'CommandGroup.Печать',
	});
	assert.equal(addedSc.changed, true);
	const dtoSc = await parseCommandInterface(addedSc.xml);
	assert.equal(dtoSc.commandBar.length, 1);
	assert.equal(dtoSc.commandBar[0].groupTitle, 'Печать');
});

test('обнаружение availableCommands сканирует CommonCommands/*.mdo, <Obj>/Commands/*.mdo, <Obj>.mdo и CommandGroups/*.mdo', async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'edt-cmi-disc-'));
	try {
		await fs.mkdir(path.join(tmpDir, 'CommonCommands', 'ОбщаяПечать'), { recursive: true });
		await fs.writeFile(
			path.join(tmpDir, 'CommonCommands', 'ОбщаяПечать', 'ОбщаяПечать.mdo'),
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:CommonCommand xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">
  <name>ОбщаяПечать</name>
  <synonym><key>ru</key><value>Печать универсальная</value></synonym>
  <group>CommandGroup.Отчёты</group>
  <commandParameterType>
    <types>CatalogRef.Товары</types>
  </commandParameterType>
</mdclass:CommonCommand>`,
			'utf8'
		);

		await fs.mkdir(path.join(tmpDir, 'CommandGroups', 'Отчёты'), { recursive: true });
		await fs.writeFile(
			path.join(tmpDir, 'CommandGroups', 'Отчёты', 'Отчёты.mdo'),
			`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:CommandGroup xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-222222222222">
  <name>Отчёты</name>
  <synonym><key>ru</key><value>Отчёты</value></synonym>
  <category>FormCommandBar</category>
</mdclass:CommandGroup>`,
			'utf8'
		);

		const objectFolders: Array<[string, string, string]> = [
			['Catalogs', 'Товары', 'Этикетка'],
			['Documents', 'Заказ', 'СчетНаОплату'],
			['InformationRegisters', 'Цены', 'ИсторияЦен'],
			['AccumulationRegisters', 'Остатки', 'ДвиженияПоСкладам'],
			['DataProcessors', 'Загрузка', 'ВыполнитьЗагрузку'],
			['Reports', 'Продажи', 'СформироватьОтчет'],
		];
		for (const [folder, objName, cmdName] of objectFolders) {
			const cmdDir = path.join(tmpDir, folder, objName, 'Commands');
			await fs.mkdir(cmdDir, { recursive: true });
			await fs.writeFile(
				path.join(tmpDir, folder, objName, `${objName}.mdo`),
				`<mdclass:Object><name>${objName}</name><synonym><key>ru</key><value>${objName} (синоним)</value></synonym></mdclass:Object>`,
				'utf8'
			);
			await fs.writeFile(
				path.join(cmdDir, `${cmdName}.mdo`),
				`<?xml version="1.0" encoding="UTF-8"?>
<mdclass:Command xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="33333333-3333-3333-3333-333333333333">
  <name>${cmdName}</name>
  <synonym><key>ru</key><value>Команда ${cmdName}</value></synonym>
  <group>FormCommandBarImportant</group>
</mdclass:Command>`,
				'utf8'
			);
		}

		const dto = await parseCommandInterface(SAMPLE_MINIMAL_FORM, {
			edtSrcRoot: tmpDir,
			mdoPath: path.join(tmpDir, 'Catalogs', 'Товары', 'Товары.mdo'),
		});

		const commonCmd = dto.availableCommands.find((c) => c.command === 'CommonCommand.ОбщаяПечать');
		assert.ok(commonCmd);
		assert.equal(commonCmd.title, 'Печать универсальная');
		assert.equal(commonCmd.recommendedParameter, 'Объект');

		for (const expectedId of [
			'Catalog.Товары.Command.Этикетка',
			'Document.Заказ.Command.СчетНаОплату',
			'InformationRegister.Цены.Command.ИсторияЦен',
			'AccumulationRegister.Остатки.Command.ДвиженияПоСкладам',
			'DataProcessor.Загрузка.Command.ВыполнитьЗагрузку',
			'Report.Продажи.Command.СформироватьОтчет',
		]) {
			assert.ok(
				dto.availableCommands.some((c) => c.command === expectedId),
				`Ожидалась обнаруженная команда ${expectedId}`
			);
		}

		assert.ok(dto.commandBarGroups.some((g) => g.id === 'CommandGroup.Отчёты' && g.title === 'Отчёты'));
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});

test('сохраняет XML-комментарии вне <commandInterface> и неизвестные дочерние теги внутри <cmiFragmentRecord>', () => {
	const xmlWithCommentAndExtra = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">
  <!-- <commandInterface><navigationPanel><cmiFragmentRecord><command>Fake</command></cmiFragmentRecord></navigationPanel></commandInterface> -->
  <commandInterface>
    <navigationPanel>
      <cmiFragmentRecord>
        <command>CommonCommand.Тест</command>
        <type>Added</type>
        <group>FormNavigationPanelGoTo</group>
        <index>0</index>
        <userVisible>
          <common>true</common>
        </userVisible>
        <customVendorTag>keep-me</customVendorTag>
      </cmiFragmentRecord>
    </navigationPanel>
    <commandBar/>
  </commandInterface>
</form:Form>`;

	const res = applyCommandInterfaceMutation(xmlWithCommentAndExtra, {
		op: 'setVisibility',
		section: 'navigationPanel',
		target: 0,
		visible: false,
	});
	assert.equal(res.changed, true);
	assert.ok(res.xml.includes('<command>Fake</command>'));
	assert.ok(res.xml.includes('<customVendorTag>keep-me</customVendorTag>'));
	assert.ok(res.xml.includes('<common>false</common>'));
});

test('DEMOAI27/cfg: парсинг и round-trip мутации на временных копиях реальных Form.form', async (t) => {
	const DEMOAI27_CFG_SRC = await resolveDemoCfgSrc();
	if (!DEMOAI27_CFG_SRC) {
		t.skip('DEMOAI27/cfg отсутствует в рабочем окружении');
		return;
	}

	const zakazFormPath = path.join(DEMOAI27_CFG_SRC, 'Documents', 'Заказ', 'Forms', 'ФормаДокумента', 'Form.form');
	const rashodFormPath = path.join(DEMOAI27_CFG_SRC, 'Documents', 'РасходТовара', 'Forms', 'ФормаДокумента', 'Form.form');
	const prihodFormPath = path.join(DEMOAI27_CFG_SRC, 'Documents', 'ПриходТовара', 'Forms', 'ФормаДокумента', 'Form.form');
	const regFormPath = path.join(DEMOAI27_CFG_SRC, 'AccumulationRegisters', 'Взаиморасчеты', 'Forms', 'ТекущиеВзаиморасчеты', 'Form.form');

	const [zakazXml, rashodXml, prihodXml, regXml] = await Promise.all([
		fs.readFile(zakazFormPath, 'utf8'),
		fs.readFile(rashodFormPath, 'utf8'),
		fs.readFile(prihodFormPath, 'utf8'),
		fs.readFile(regFormPath, 'utf8'),
	]);

	const zakazDto = await parseCommandInterface(zakazXml, {
		edtSrcRoot: DEMOAI27_CFG_SRC,
		mdoPath: path.join(DEMOAI27_CFG_SRC, 'Documents', 'Заказ', 'Заказ.mdo'),
	});
	assert.equal(zakazDto.hasCommandInterfaceElement, true);
	assert.equal(zakazDto.navigationPanel.length, 3);
	assert.equal(zakazDto.navigationPanel[0].command, 'AccumulationRegister.ТоварныеЗапасы.StandardCommand.OpenByRecorder');
	assert.equal(zakazDto.navigationPanel[0].group, 'FormNavigationPanelGoTo');
	assert.deepEqual(zakazDto.navigationPanel[0].userVisibleFor, [{ role: 'Role.Продавец', value: false }]);
	assert.equal(zakazDto.commandBar.length, 1);
	assert.equal(zakazDto.commandBar[0].command, 'Document.РасходТовара.Command.ПечатьРасходнойНакладной');
	assert.equal(zakazDto.commandBar[0].presentation, 'Печать расходной накладной');
	assert.equal(zakazDto.commandBar[0].group, 'CommandGroup.Печать');
	assert.equal(zakazDto.commandBar[0].groupTitle, 'Печать');
	assert.ok(zakazDto.availableCommands.some((c) => c.command === 'CommonCommand.НастроитьСканерШтрихКодов'));
	assert.ok(zakazDto.availableCommands.some((c) => c.command === 'Document.РасходТовара.Command.ПечатьРасходнойНакладной'));

	const rashodDto = await parseCommandInterface(rashodXml, { edtSrcRoot: DEMOAI27_CFG_SRC });
	assert.equal(rashodDto.commandBar.length, 2);
	const printGroup = rashodDto.commandBarGroups.find((g) => g.id === 'CommandGroup.Печать');
	assert.ok(printGroup);
	assert.equal(printGroup.items[0].command, 'Document.РасходТовара.Command.ПечатьРасходнойНакладной');
	assert.equal(printGroup.items[0].index, 0);
	assert.equal(printGroup.items[1].command, 'Form.Command.ОформитьДоставку');
	assert.equal(printGroup.items[1].index, 1);

	const prihodDto = await parseCommandInterface(prihodXml, { edtSrcRoot: DEMOAI27_CFG_SRC });
	assert.equal(prihodDto.commandBar.length, 2);
	assert.equal(prihodDto.commandBar[0].group, 'FormCommandBarImportant');
	assert.equal(prihodDto.commandBar[0].groupTitle, 'Важное');

	const regDto = await parseCommandInterface(regXml, { edtSrcRoot: DEMOAI27_CFG_SRC });
	assert.equal(regDto.navigationPanel.length, 2);
	assert.equal(regDto.navigationPanel[0].userVisibleCommon, false);
	assert.equal(regDto.navigationPanel[0].autoVisibility, false);
	assert.equal(regDto.commandBar.length, 4);
	assert.ok(regDto.commandBar.every((item) => item.group === 'FormCommandBarCreateBasedOn'));

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'demoai27-cmi-rt-'));
	try {
		const tmpZakaz = path.join(tmpDir, 'Заказ_ФормаДокумента.form');
		const tmpRashod = path.join(tmpDir, 'РасходТовара_ФормаДокумента.form');
		await fs.writeFile(tmpZakaz, zakazXml, 'utf8');
		await fs.writeFile(tmpRashod, rashodXml, 'utf8');

		let curZakaz = await fs.readFile(tmpZakaz, 'utf8');
		const m1 = applyCommandInterfaceMutation(curZakaz, {
			op: 'setVisibility',
			section: 'navigationPanel',
			target: 0,
			visible: false,
		});
		assert.equal(m1.changed, true);
		curZakaz = m1.xml;

		const m2 = applyCommandInterfaceMutation(curZakaz, {
			op: 'add',
			section: 'commandBar',
			command: 'CommonCommand.УстановитьСканерШтрихкодов',
			group: 'FormCommandBarImportant',
			commandParameter: 'Объект',
		});
		assert.equal(m2.changed, true);
		curZakaz = m2.xml;
		await fs.writeFile(tmpZakaz, curZakaz, 'utf8');

		const zakazAfter = await parseCommandInterface(await fs.readFile(tmpZakaz, 'utf8'), {
			edtSrcRoot: DEMOAI27_CFG_SRC,
		});
		assert.equal(zakazAfter.navigationPanel[0].userVisibleCommon, false);
		assert.deepEqual(zakazAfter.navigationPanel[0].userVisibleFor, [{ role: 'Role.Продавец', value: false }]);
		assert.equal(zakazAfter.commandBar.length, 2);
		assert.equal(zakazAfter.commandBar[1].command, 'CommonCommand.УстановитьСканерШтрихкодов');
		assert.equal(zakazAfter.commandBar[1].commandParameter, 'Объект');

		const curRashod = await fs.readFile(tmpRashod, 'utf8');
		const moved = applyCommandInterfaceMutation(curRashod, {
			op: 'move',
			section: 'commandBar',
			target: 'Form.Command.ОформитьДоставку',
			direction: 'up',
		});
		assert.equal(moved.changed, true);
		await fs.writeFile(tmpRashod, moved.xml, 'utf8');

		const rashodAfter = await parseCommandInterface(await fs.readFile(tmpRashod, 'utf8'), {
			edtSrcRoot: DEMOAI27_CFG_SRC,
		});
		const printAfter = rashodAfter.commandBarGroups.find((g) => g.id === 'CommandGroup.Печать')!;
		assert.deepEqual(
			printAfter.items.map((i) => [i.command, i.index]),
			[
				['Form.Command.ОформитьДоставку', 0],
				['Document.РасходТовара.Command.ПечатьРасходнойНакладной', 1],
			]
		);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
