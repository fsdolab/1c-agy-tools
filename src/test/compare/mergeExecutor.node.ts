import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	createCompareSession,
	setNodeMergeRule,
} from '../../features/compare/compareEngine';
import {
	exportCompareReportHtml,
	exportCompareReportMarkdown,
	writeCompareReportToFile,
} from '../../features/compare/compareReportExporter';
import { executeMerge, isMergeInFlight } from '../../features/compare/mergeExecutor';
import { AGT_METADATA_INDEX_V1_REL_DIR } from '../../shared/projectStateDir';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function writeConfigMdo(srcDir: string, catalogNames: readonly string[], roleNames: readonly string[] = []): void {
	const catLines = catalogNames.map((n) => `  <catalogs>Catalog.${n}</catalogs>`).join('\n');
	const roleLines = roleNames.map((n) => `  <roles>Role.${n}</roles>`).join('\n');
	writeFile(
		path.join(srcDir, 'Configuration', 'Configuration.mdo'),
		[
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cfg-1">',
			'  <name>ТестКонфигурация</name>',
			'  <version>1.0.0.1</version>',
			catLines,
			roleLines,
			'</mdclass:Configuration>',
		]
			.filter(Boolean)
			.join('\n')
	);
}

test('executeMerge atomically adds/deletes objects, updates Configuration.mdo, merges .mdo/Rights/Predefined/BSL, respects locked safety, and invalidates .agt/metadata-index/v1/', async () => {
	const tmp = makeTempDir('agy-mexec-ok-');
	try {
		const mainProj = path.join(tmp, 'main');
		const mainSrc = path.join(mainProj, 'src');
		const otherSrc = path.join(tmp, 'other', 'src');
		const ancSrc = path.join(tmp, 'anc', 'src');

		const distrXml = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">',
			'  <parentConfigurationInfos providerName="1C" configRelease="2.5.17" configName="ERP"/>',
			'  <items userId="lock-1111-1111-1111-111111111111" userMode="ChangesNotAllowed"/>',
			'</distributionSupport:DistributionSupport>',
		].join('\n');

		writeConfigMdo(ancSrc, ['Товары', 'Устаревший', 'Замкнутый', 'ВидыЦен'], ['Менеджер']);
		writeConfigMdo(mainSrc, ['Товары', 'Устаревший', 'Замкнутый', 'ВидыЦен'], ['Менеджер']);
		writeConfigMdo(otherSrc, ['Товары', 'НовыйСправочник', 'Замкнутый', 'ВидыЦен'], ['Менеджер']);
		writeFile(path.join(ancSrc, 'Configuration', 'Configuration.distr'), distrXml);
		writeFile(path.join(mainSrc, 'Configuration', 'Configuration.distr'), distrXml);
		writeFile(path.join(otherSrc, 'Configuration', 'Configuration.distr'), distrXml);

		// 1. Объект Товары: конфликт .mdo + структурный BSL + CUSTOM_MERGE
		const makeTovMdo = (codeLen: number, attrs: Array<{ id: string; name: string }>) =>
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cat-tov">',
				'  <name>Товары</name>',
				`  <codeLength>${codeLen}</codeLength>`,
				...attrs.map((a) => `  <attributes uuid="${a.id}"><name>${a.name}</name></attributes>`),
				'</mdclass:Catalog>',
			].join('\n');

		writeFile(path.join(ancSrc, 'Catalogs', 'Товары', 'Товары.mdo'), makeTovMdo(9, [{ id: 'a1', name: 'Артикул' }]));
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeTovMdo(10, [{ id: 'a1', name: 'Артикул' }, { id: 'a2', name: 'НашРеквизит' }])
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Товары', 'Товары.mdo'),
			makeTovMdo(12, [{ id: 'a1', name: 'Артикул' }, { id: 'a3', name: 'РеквизитВендора' }])
		);

		writeFile(path.join(ancSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи()\n    А = 1;\nКонецПроцедуры');
		writeFile(path.join(mainSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи()\n    А = 2;\nКонецПроцедуры');
		writeFile(path.join(otherSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'Процедура ПриЗаписи()\n    А = 3;\nКонецПроцедуры');

		// 2. Новый объект в Other
		writeFile(
			path.join(otherSrc, 'Catalogs', 'НовыйСправочник', 'НовыйСправочник.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cat-new"><name>НовыйСправочник</name></mdclass:Catalog>'
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'НовыйСправочник', 'Templates', 'Макет1', 'Template.txt'),
			'Текст нового макета'
		);

		// 3. Удалённый в Other объект (Устаревший)
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Устаревший', 'Устаревший.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cat-old"><name>Устаревший</name></mdclass:Catalog>'
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Устаревший', 'Устаревший.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cat-old"><name>Устаревший</name></mdclass:Catalog>'
		);

		// 4. Замкнутый (locked) объект
		writeFile(
			path.join(ancSrc, 'Catalogs', 'Замкнутый', 'Замкнутый.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="lock-1111-1111-1111-111111111111"><name>Замкнутый</name><codeLength>5</codeLength></mdclass:Catalog>'
		);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Замкнутый', 'Замкнутый.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="lock-1111-1111-1111-111111111111"><name>Замкнутый</name><codeLength>5</codeLength></mdclass:Catalog>'
		);
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Замкнутый', 'Замкнутый.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="lock-1111-1111-1111-111111111111"><name>Замкнутый</name><codeLength>8</codeLength></mdclass:Catalog>'
		);

		// 5. Роль с Rights.rights и Справочник с Predefined.xml
		const roleMdo = '<mdclass:Role xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="role-1"><name>Менеджер</name></mdclass:Role>';
		const makeRights = (read: boolean) =>
			`<?xml version="1.0" encoding="UTF-8"?>\n<Rights xmlns="http://v8.1c.ru/8.2/roles">\n  <setForNewObjects>false</setForNewObjects>\n  <object>\n    <name>Catalog.Товары</name>\n    <right><name>Read</name><value>${read}</value></right>\n  </object>\n</Rights>`;
		writeFile(path.join(ancSrc, 'Roles', 'Менеджер', 'Менеджер.mdo'), roleMdo);
		writeFile(path.join(ancSrc, 'Roles', 'Менеджер', 'Rights.rights'), makeRights(false));
		writeFile(path.join(mainSrc, 'Roles', 'Менеджер', 'Менеджер.mdo'), roleMdo);
		writeFile(path.join(mainSrc, 'Roles', 'Менеджер', 'Rights.rights'), makeRights(false));
		writeFile(path.join(otherSrc, 'Roles', 'Менеджер', 'Менеджер.mdo'), roleMdo);
		writeFile(path.join(otherSrc, 'Roles', 'Менеджер', 'Rights.rights'), makeRights(true));

		const predMdo = '<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="cat-vc"><name>ВидыЦен</name></mdclass:Catalog>';
		const makePred = (code: string) =>
			`<?xml version="1.0" encoding="UTF-8"?><PredefinedData xmlns="http://v8.1c.ru/8.3/xcf/predef"><Item id="p1"><Name>Базовая</Name><Code>${code}</Code><Description>Базовая</Description></Item></PredefinedData>`;
		writeFile(path.join(ancSrc, 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo'), predMdo);
		writeFile(path.join(ancSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), makePred('01'));
		writeFile(path.join(mainSrc, 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo'), predMdo);
		writeFile(path.join(mainSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), makePred('01'));
		writeFile(path.join(otherSrc, 'Catalogs', 'ВидыЦен', 'ВидыЦен.mdo'), predMdo);
		writeFile(path.join(otherSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), makePred('02'));

		// Заполняем фейковый индекс .agt/metadata-index/v1/, чтобы проверить его сброс
		const indexV1Dir = path.join(mainProj, AGT_METADATA_INDEX_V1_REL_DIR);
		writeFile(path.join(indexV1Dir, 'manifest.json'), '{"formatVersion":1}');
		writeFile(path.join(indexV1Dir, 'sources', 'main', 'catalog.v1.json.gz'), 'dummy');

		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			ancestor: ancSrc,
			options: {
				mode: 'threeWay',
				matchingStrategy: 'UUID_THEN_NAME',
				allowDeleteMainObjects: true,
				preset: 'erpUpgrade3Way',
				useWorkers: false,
			},
		});

		// Товары: ставим MERGE_PREFER_OTHER для .mdo и CUSTOM_MERGE текст для ObjectModule.bsl
		const customBslText = 'Процедура ПриЗаписи()\n    А = 999;\nКонецПроцедуры';
		setNodeMergeRule(session, 'Catalog.Товары', 'MERGE_PREFER_OTHER', customBslText, 'ObjectModule.bsl');
		setNodeMergeRule(session, 'Role.Менеджер', 'MERGE_PREFER_OTHER');
		setNodeMergeRule(session, 'Catalog.ВидыЦен', 'MERGE_PREFER_OTHER');
		setNodeMergeRule(session, 'Catalog.Устаревший', 'TAKE_OTHER');

		// strictLockedGuard должен падать, т.к. Замкнутый locked и имеет TAKE_OTHER
		await assert.rejects(
			() => executeMerge(session, { strictLockedGuard: true }),
			/locked|поддержк/i
		);

		// По умолчанию locked-объект пропускается с предупреждением
		let invalidatedRoot = '';
		const res = await executeMerge(session, {
			allowMainDelete: true,
			onInvalidateCache: (root) => {
				invalidatedRoot = root;
			},
		});

		assert.equal(res.addedCount, 1);
		assert.equal(res.deletedCount, 1);
		assert.ok(res.updatedCount >= 3);
		assert.deepEqual(res.skippedLockedNodeIds, ['Catalog.Замкнутый']);
		assert.equal(invalidatedRoot, mainProj);

		// Проверяем ФС после слияния
		assert.equal(fs.existsSync(path.join(mainSrc, 'Catalogs', 'НовыйСправочник', 'Templates', 'Макет1', 'Template.txt')), true);
		assert.equal(fs.existsSync(path.join(mainSrc, 'Catalogs', 'Устаревший')), false);

		const cfgMdoAfter = fs.readFileSync(path.join(mainSrc, 'Configuration', 'Configuration.mdo'), 'utf8');
		assert.ok(cfgMdoAfter.includes('<catalogs>Catalog.НовыйСправочник</catalogs>'));
		assert.ok(!cfgMdoAfter.includes('<catalogs>Catalog.Устаревший</catalogs>'));

		const tovMdoAfter = fs.readFileSync(path.join(mainSrc, 'Catalogs', 'Товары', 'Товары.mdo'), 'utf8');
		assert.ok(tovMdoAfter.includes('<codeLength>12</codeLength>'));
		assert.ok(tovMdoAfter.includes('РеквизитВендора'));
		assert.ok(tovMdoAfter.includes('НашРеквизит'));

		const tovBslAfter = fs.readFileSync(path.join(mainSrc, 'Catalogs', 'Товары', 'ObjectModule.bsl'), 'utf8');
		assert.equal(tovBslAfter, customBslText);

		const roleRightsAfter = fs.readFileSync(path.join(mainSrc, 'Roles', 'Менеджер', 'Rights.rights'), 'utf8');
		assert.ok(roleRightsAfter.includes('<value>true</value>'));

		const predAfter = fs.readFileSync(path.join(mainSrc, 'Catalogs', 'ВидыЦен', 'Ext', 'Predefined.xml'), 'utf8');
		assert.ok(predAfter.includes('<Code>02</Code>'));

		// Замкнутый не изменился, т.к. allowLockedEdits не был задан
		const lockedAfter = fs.readFileSync(path.join(mainSrc, 'Catalogs', 'Замкнутый', 'Замкнутый.mdo'), 'utf8');
		assert.ok(lockedAfter.includes('<codeLength>5</codeLength>'));

		// Индекс .agt/metadata-index/v1/ сброшен
		assert.equal(fs.existsSync(path.join(indexV1Dir, 'manifest.json')), false);

		// Проверка экспорта аудит-отчётов (HTML без внешних CDN/скриптов и Markdown)
		const mdReport = exportCompareReportMarkdown(session, { mergeResult: res });
		assert.ok(mdReport.includes('Товары'));
		assert.ok(mdReport.includes('НовыйСправочник'));
		assert.ok(mdReport.includes('Результат выполнения объединения'));

		const htmlPath = path.join(tmp, 'report.html');
		await writeCompareReportToFile(session, htmlPath, 'html', { mergeResult: res });
		const html = fs.readFileSync(htmlPath, 'utf8');
		const htmlDirect = exportCompareReportHtml(session, { includeIdentical: true });
		assert.ok(htmlDirect.includes('<!DOCTYPE html>'));
		assert.ok(html.includes('<!DOCTYPE html>'));
		assert.ok(html.includes('Товары'));
		assert.equal(/https?:\/\//i.test(html), false, 'HTML report must be self-contained with zero external URLs');
		assert.equal(/<script\b/i.test(html), false, 'HTML report must not contain scripts');
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('executeMerge rolls back atomically on write failure, enforces mutex, and blocks dirty editor files', async () => {
	const tmp = makeTempDir('agy-mexec-rb-');
	try {
		const mainProj = path.join(tmp, 'main');
		const mainSrc = path.join(mainProj, 'src');
		const otherSrc = path.join(tmp, 'other', 'src');

		writeConfigMdo(mainSrc, ['Альфа', 'Удаляемый']);
		writeConfigMdo(otherSrc, ['Альфа', 'Бета']);

		const origAlfaBsl = 'Процедура Оригинал()\nКонецПроцедуры';
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Альфа', 'Альфа.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-a"><name>Альфа</name></mdclass:Catalog>'
		);
		writeFile(path.join(mainSrc, 'Catalogs', 'Альфа', 'ObjectModule.bsl'), origAlfaBsl);
		writeFile(
			path.join(mainSrc, 'Catalogs', 'Удаляемый', 'Удаляемый.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-del"><name>Удаляемый</name></mdclass:Catalog>'
		);

		writeFile(
			path.join(otherSrc, 'Catalogs', 'Альфа', 'Альфа.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-a"><name>Альфа</name></mdclass:Catalog>'
		);
		writeFile(path.join(otherSrc, 'Catalogs', 'Альфа', 'ObjectModule.bsl'), 'Процедура Новая()\nКонецПроцедуры');
		writeFile(
			path.join(otherSrc, 'Catalogs', 'Бета', 'Бета.mdo'),
			'<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="c-b"><name>Бета</name></mdclass:Catalog>'
		);

		const session = await createCompareSession({
			main: mainSrc,
			other: otherSrc,
			options: { mode: 'twoWay', allowDeleteMainObjects: true, useWorkers: false },
		});

		setNodeMergeRule(session, 'Catalog.Альфа', 'CUSTOM_MERGE', 'Процедура Измененная()\nКонецПроцедуры', 'ObjectModule.bsl');
		setNodeMergeRule(session, 'Catalog.Бета', 'TAKE_OTHER');
		setNodeMergeRule(session, 'Catalog.Удаляемый', 'TAKE_OTHER');

		// 1. Dirty-editor pre-flight guard: блокирует до записи на диск
		await assert.rejects(
			() =>
				executeMerge(session, {
					checkDirtyFiles: () => [path.join(mainSrc, 'Catalogs', 'Альфа', 'ObjectModule.bsl')],
				}),
			/несохранённые файлы/i
		);
		assert.equal(fs.readFileSync(path.join(mainSrc, 'Catalogs', 'Альфа', 'ObjectModule.bsl'), 'utf8'), origAlfaBsl);

		// 2. Симуляция сбоя записи в середине транзакции -> полный откат
		await assert.rejects(
			() =>
				executeMerge(session, {
					allowMainDelete: true,
					onBeforeWriteFile: (_absPath, relPath) => {
						if (relPath.includes('Configuration.mdo')) {
							throw new Error('Simulated I/O failure on Configuration.mdo');
						}
					},
				}),
			/Simulated I\/O failure/
		);

		// Проверяем полный откат: Альфа восстановлен, Бета удалён, Удаляемый восстановлен
		assert.equal(fs.readFileSync(path.join(mainSrc, 'Catalogs', 'Альфа', 'ObjectModule.bsl'), 'utf8'), origAlfaBsl);
		assert.equal(fs.existsSync(path.join(mainSrc, 'Catalogs', 'Бета')), false);
		assert.equal(fs.existsSync(path.join(mainSrc, 'Catalogs', 'Удаляемый', 'Удаляемый.mdo')), true);
		const cfgAfterRollback = fs.readFileSync(path.join(mainSrc, 'Configuration', 'Configuration.mdo'), 'utf8');
		assert.ok(cfgAfterRollback.includes('Catalog.Удаляемый'));
		assert.ok(!cfgAfterRollback.includes('Catalog.Бета'));

		// 3. Проверка мьютекса параллельного запуска
		let releaseGate: (() => void) | undefined;
		const gate = new Promise<void>((resolve) => {
			releaseGate = resolve;
		});
		let enteredWrite = false;
		let notifyEntered: (() => void) | undefined;
		const enteredPromise = new Promise<void>((resolve) => {
			notifyEntered = resolve;
		});

		const firstRun = executeMerge(session, {
			allowMainDelete: true,
			onBeforeWriteFile: async () => {
				if (!enteredWrite) {
					enteredWrite = true;
					notifyEntered?.();
					await gate;
				}
			},
		});

		await enteredPromise;
		assert.equal(isMergeInFlight(mainSrc), true);
		await assert.rejects(() => executeMerge(session), /уже выполняется/i);
		releaseGate?.();

		const firstRes = await firstRun;
		assert.equal(isMergeInFlight(mainSrc), false);
		assert.ok(firstRes.appliedCount >= 3);
		assert.ok(fs.existsSync(firstRes.backupDir));
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
