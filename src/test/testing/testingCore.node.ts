/**
 * Pure-Node модульные тесты для `src/features/testing/core/*` (M10.1):
 * - bslTestScanner (потоковый сканер xunit/yaxunit/OneUnit, кэш mtimeMs+size, инвалидация),
 * - gherkinScanner (RU/EN Gherkin, @теги, BOM, кэш mtimeMs+size),
 * - reportParsers (JUnit XML, malformed XML, Cucumber JSON, expected/actual, readRunSummary),
 * - testPlanScheduler (RunQueue, ID/сортировка дерева, VAParams, profileLinks, formatLaunchPreface),
 * - testResultCorrelator (mapResults, routeReportCases).
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	clearBslTestScannerCache,
	invalidateBslTestScannerCache,
	isBslTestModule,
	parseBslTestModule,
	scanBslTestFile,
} from '../../features/testing/core/bslTestScanner';
import {
	clearGherkinScannerCache,
	invalidateGherkinScannerCache,
	parseFeatureFile,
	scanFeatureFile,
} from '../../features/testing/core/gherkinScanner';
import {
	extractExpectedActual,
	formatRunSummary,
	parseCucumberJson,
	parseJUnitXml,
	readRunSummary,
	splitReportMessageLines,
} from '../../features/testing/core/reportParsers';
import {
	RunQueue,
	buildCaseDescriptors,
	caseItemId,
	caseSortKey,
	dedupedCaseId,
	directoryNodeFsPath,
	directoryNodeId,
	directorySortKey,
	fileItemId,
	fileSortKey,
	formatLaunchPreface,
	formatProfileLinks,
	frameworkRootId,
	normalizeTestName,
	profileLinks,
	resolveConfigPath,
	serviceFileClauses,
	vanessaReportTarget,
	vanessaResultDirs,
} from '../../features/testing/core/testPlanScheduler';
import {
	mapResults,
	routeReportCases,
} from '../../features/testing/core/testResultCorrelator';
import {
	buildMetadataTargetIndex,
	resolveMetadataFromIndex,
} from '../../features/diagnostics/syntaxCheckEngine';
import type { CompactCatalogSnapshot } from '../../shared/metadataIndexContract';

describe('testing/core/bslTestScanner', () => {
	test('yaxunit: multiline, comments, string literals with //, and exported lines', () => {
		const content = [
			'Процедура ИсполняемыеСценарии() Экспорт',
			'\tЮТТесты',
			'\t\t.ДобавитьТестовыйНабор("Набор")',
			'\t\t\t.ДобавитьСерверныйТест(',
			'\t\t\t\t"ТестСПереносом")',
			'\t\t\t// .ДобавитьСерверныйТест("Отключенный")',
			'\t\t\t.ДобавитьКлиентскийТест("ЗагрузкаПоАдресу", "http://localhost");',
			'КонецПроцедуры',
			'',
			'Процедура ТестСПереносом(',
			'\tПараметр',
			') Экспорт',
			'КонецПроцедуры',
		].join('\n');

		assert.strictEqual(isBslTestModule(content, 'yaxunit'), true);
		const parsed = parseBslTestModule(content, 'yaxunit');
		assert.ok(parsed);
		assert.deepStrictEqual(
			parsed.cases.map((c) => ({ name: c.name, line: c.line })),
			[
				{ name: 'ТестСПереносом', line: 9 },
				{ name: 'ЗагрузкаПоАдресу', line: 6 },
			]
		);
	});

	test('xunit: OneUnit annotations, parameterized tests, suite tags, and SERVICE_METHOD_NAMES', () => {
		const annotated = [
			'&Тест',
			'&Тег("Быстрый")',
			'Процедура Сложение() Экспорт',
			'КонецПроцедуры',
			'',
			'&ПараметризованныйТест("{ОтображаемоеИмя}({Параметры})")',
			'&ОтображаемоеИмя("Режим")',
			'&ИсточникЗначение("ibcmd")',
			'&ИсточникЗначение("designer")',
			'Процедура ТестРежима(Р) Экспорт',
			'КонецПроцедуры',
			'',
			'&ТестовыйНабор',
			'&Тег("Набор")',
			'Процедура ПриСозданииОбъекта()',
			'КонецПроцедуры',
		].join('\n');

		const parsedAnnotated = parseBslTestModule(annotated, 'xunit');
		assert.ok(parsedAnnotated);
		assert.deepStrictEqual(
			parsedAnnotated.cases.map((c) => ({
				name: c.name,
				methodName: c.methodName,
				groupName: c.groupName,
				tags: c.tags,
			})),
			[
				{ name: 'Сложение', methodName: 'Сложение', groupName: undefined, tags: ['Быстрый', 'Набор'] },
				{ name: 'Режим([ibcmd])', methodName: 'ТестРежима', groupName: 'Режим', tags: ['Набор'] },
				{ name: 'Режим([designer])', methodName: 'ТестРежима', groupName: 'Режим', tags: ['Набор'] },
			]
		);

		const classic = [
			'Функция ИсполняемыеСценарии() Экспорт',
			'КонецФункции',
			'Процедура ПередВсемиТестами() Экспорт',
			'КонецПроцедуры',
			'Процедура Тест1(',
			'\tА',
			') Экспорт',
			'КонецПроцедуры',
		].join('\n');
		const parsedClassic = parseBslTestModule(classic, 'xunit');
		assert.ok(parsedClassic);
		assert.deepStrictEqual(parsedClassic.cases.map((c) => c.name), ['Тест1']);
	});

	test('scanBslTestFile caches by (mtimeMs, size) and invalidates cleanly', async () => {
		clearBslTestScannerCache();
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bsl-scan-'));
		const file = path.join(dir, 'Test.bsl');
		try {
			await fs.writeFile(file, '&Тест\nПроцедура Первый() Экспорт\nКонецПроцедуры\n', 'utf8');
			const first = await scanBslTestFile(file, 'xunit');
			assert.deepStrictEqual(first?.cases.map((c) => c.name), ['Первый']);

			const second = await scanBslTestFile(file, 'xunit');
			assert.strictEqual(second, first, 'кэш возвращает тот же объект при неизменных mtimeMs и size');

			await fs.writeFile(file, '&Тест\nПроцедура ВторойТест() Экспорт\nКонецПроцедуры\n', 'utf8');
			const third = await scanBslTestFile(file, 'xunit');
			assert.deepStrictEqual(third?.cases.map((c) => c.name), ['ВторойТест']);

			invalidateBslTestScannerCache(file);
			const fourth = await scanBslTestFile(file, 'xunit');
			assert.notStrictEqual(fourth, third);
		} finally {
			clearBslTestScannerCache();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe('testing/core/gherkinScanner', () => {
	test('parses RU/EN feature files with BOM and @tags, caches by mtimeMs+size', async () => {
		clearGherkinScannerCache();
		const raw = '\uFEFF# language: ru\r\nФункционал: Фича\r\n\r\n@smoke @fast\r\nСценарий: Первый\r\n';
		const parsed = parseFeatureFile(raw);
		assert.ok(parsed);
		assert.strictEqual(parsed.label, 'Фича');
		assert.strictEqual(parsed.labelLine, 1);
		assert.deepStrictEqual(parsed.cases, [{ name: 'Первый', line: 4, tags: ['smoke', 'fast'] }]);

		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gherkin-scan-'));
		const file = path.join(dir, 'test.feature');
		try {
			await fs.writeFile(file, raw, 'utf8');
			const a = await scanFeatureFile(file);
			const b = await scanFeatureFile(file);
			assert.strictEqual(a, b);
			invalidateGherkinScannerCache(file);
			const c = await scanFeatureFile(file);
			assert.notStrictEqual(c, a);
		} finally {
			clearGherkinScannerCache();
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe('testing/core/reportParsers', () => {
	test('parseJUnitXml handles valid, BOM, LINE_BREAK entities, and rejects malformed XML', () => {
		const xml = '\uFEFF<testsuites><testsuite name="S" package="EXT"><testcase classname="C" name="T" time="0,5"><failure message="A&#xA;B"><![CDATA[details]]></failure></testcase></testsuite></testsuites>';
		const cases = parseJUnitXml(xml);
		assert.strictEqual(cases.length, 1);
		assert.strictEqual(cases[0].suitePackage, 'EXT');
		assert.strictEqual(cases[0].timeMs, 500);
		assert.deepStrictEqual(splitReportMessageLines(cases[0].message), ['A', 'B']);

		assert.throws(() => parseJUnitXml('<root/>'), /testsuites\/testsuite/);
		assert.throws(() => parseJUnitXml('<testsuite><testcase></testsuite>'), /jUnit XML/);

		// Пустой 0-test набор без атрибутов должен возвращать [], а не падать
		assert.deepStrictEqual(parseJUnitXml('<testsuite/>'), []);
		assert.deepStrictEqual(parseJUnitXml('<testsuite></testsuite>'), []);
		assert.deepStrictEqual(parseJUnitXml('<testsuites/>'), []);
		assert.deepStrictEqual(parseJUnitXml('<?xml version="1.0" encoding="utf-8"?><testsuites/>'), []);
	});

	test('parseCucumberJson, extractExpectedActual, and readRunSummary', async () => {
		assert.deepStrictEqual(extractExpectedActual('expected:<1> but was:<2>'), { expected: '1', actual: '2' });
		const cucumber = parseCucumberJson(
			JSON.stringify([{ name: 'F', elements: [{ type: 'scenario', name: 'S', steps: [{ keyword: 'Тогда ', name: 'x', result: { status: 'failed', error_message: 'Ожидали: 1, получили: 2', duration: 2_000_000 } }] }] }])
		);
		assert.strictEqual(cucumber[0].expected, '1');
		assert.strictEqual(cucumber[0].actual, '2');
		assert.strictEqual(cucumber[0].timeMs, 2);

		const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'report-summary-'));
		try {
			const file = path.join(dir, 'junit.xml');
			await fs.writeFile(file, '<testsuite name="S"><testcase name="T"><failure message="bad"/></testcase></testsuite>', 'utf8');
			const stats = await readRunSummary(file, Date.now() - 60_000);
			assert.ok(stats);
			assert.strictEqual(stats.failed, 1);
			assert.ok(formatRunSummary(stats).includes('S: T'));
		} finally {
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
});

describe('testing/core/testPlanScheduler & testResultCorrelator', () => {
	test('IDs, layout sorting, RunQueue, VAParams, profileLinks, and result correlation', async () => {
		assert.strictEqual(normalizeTestName('  А  Б '), 'А Б');
		assert.strictEqual(frameworkRootId('vanessa'), 'framework:vanessa');
		const uri = 'file:///c%3A/proj/a.feature';
		assert.strictEqual(fileItemId('vanessa', uri), `vanessa|${uri}`);
		assert.strictEqual(caseItemId('vanessa', uri, 'Тест'), `vanessa|${uri}#Тест`);
		assert.strictEqual(directoryNodeId('vanessa', ['a', 'b']), 'vanessa|dir|a/b');
		assert.ok(directoryNodeFsPath('C:\\proj\\features\\a\\f.feature', 1, 0).endsWith('a'));
		const seen = new Set<string>();
		assert.strictEqual(dedupedCaseId('id', 1, seen), 'id');
		assert.strictEqual(dedupedCaseId('id', 2, seen), 'id@2');
		assert.ok(caseSortKey(fileSortKey(['a'], 'f'), '000001').startsWith(directorySortKey(['a'])));
		assert.strictEqual(buildCaseDescriptors('yaxunit', uri, [{ name: 'Т', line: 3 }])[0].sortText, '000003');

		const queue = new RunQueue();
		const order: number[] = [];
		await Promise.all([
			queue.enqueue(async () => { order.push(1); }),
			queue.enqueue(async () => { order.push(2); }),
		]);
		assert.deepStrictEqual(order, [1, 2]);

		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'sched-'));
		try {
			assert.strictEqual(resolveConfigPath('$workspaceRoot/out', root), path.join(root, 'out'));
			assert.strictEqual(vanessaReportTarget({ 'ДелатьОтчетВФорматеjUnit': 'Истина', 'КаталогВыгрузкиJUnit': 'out/j' }, root)?.path, path.join(root, 'out', 'j'));
			assert.strictEqual(vanessaResultDirs({ 'ДелатьОтчетВФорматеАллюр': true, 'КаталогВыгрузкиAllure': 'out/a' }, root).length, 1);

			await fs.mkdir(path.join(root, 'tools'), { recursive: true });
			await fs.writeFile(path.join(root, 'tools', 'yaxunit.json'), JSON.stringify({ reportPath: 'build/y.xml' }), 'utf8');
			const links = await profileLinks(root);
			assert.deepStrictEqual(serviceFileClauses(links, ['yaxunit']), ['YAxUnit: tools/yaxunit.json']);
			assert.ok(formatProfileLinks('.agt/infobase-links.json', links).includes('YAxUnit'));
			const preface = await formatLaunchPreface(
				{
					launchSummary: () => ({ infobaseName: 'Demo', envFiles: ['.env'] }),
					activeEnvironment: () => ({ files: ['.env'], variables: {} }),
				},
				root,
				['yaxunit']
			);
			assert.ok(preface.includes('YAxUnit: tools/yaxunit.json'));
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}

		const routed = routeReportCases(
			[{ suiteName: 'Фича', className: 'К.Фича', name: 'С1', status: 'passed' }],
			[{ id: 'f1', fsPath: '/proj/features/F1.feature', label: 'Фича' }]
		);
		assert.strictEqual(routed.byFile.get('f1')?.length, 1);
		const mapped = mapResults(
			[{ suiteName: 'Фича', className: 'К.Фича', name: '001. Сценарий: С1', status: 'failed', message: 'err' }],
			[{ id: 'c1', caseName: 'С1' }]
		);
		assert.strictEqual(mapped.results.get('c1')?.status, 'failed');
	});
});

describe('diagnostics/syntaxCheckEngine (Wave 10 regression)', () => {
	test('resolveMetadataFromIndex preserves canonical item.name casing on case-insensitive lookup', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'syn-case-'));
		try {
			const formFile = path.join(root, 'cfg', 'src', 'Catalogs', 'Валюты', 'Forms', 'ФормаЭлемента', 'Module.bsl');
			await fs.mkdir(path.dirname(formFile), { recursive: true });
			await fs.writeFile(formFile, '// bsl\n', 'utf8');

			const snapshot: CompactCatalogSnapshot = {
				version: 1,
				projectRoot: root,
				mainSchemaVersion: '8.3.27',
				mainSchemaVersionFlag: 'Version8_3_27',
				generatedAt: 1,
				sources: [
					{
						kind: 'main',
						id: 'main',
						label: 'cfg',
						configurationXmlRelativePath: 'cfg/src/Configuration/Configuration.mdo',
						metadataRootRelativePath: 'cfg/src',
						itemsByType: {
							Catalog: [
								{
									objectType: 'Catalog',
									name: 'Валюты',
									relativePath: 'cfg/src/Catalogs/Валюты/Валюты.mdo',
									moduleRelPath: 'cfg/src/Catalogs/Валюты/ObjectModule.bsl',
								},
							],
						},
					},
				],
			};

			const index = buildMetadataTargetIndex(snapshot);
			const resolved = await resolveMetadataFromIndex('Справочник.валюты.Форма.ФормаЭлемента.Форма', index);
			assert.strictEqual(resolved, formFile);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
