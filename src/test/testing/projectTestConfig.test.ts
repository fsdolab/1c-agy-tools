import * as assert from 'node:assert';
import * as path from 'node:path';
import {
	resolveConfigPath,
	vanessaReportTarget,
	vanessaResultDirs,
} from '../../features/testing/core/testPlanScheduler';

const ROOT = path.resolve(path.sep, 'proj');

suite('projectTestConfig', () => {
	test('resolveConfigPath подставляет $workspaceRoot и разрешает относительные пути', () => {
		assert.strictEqual(
			resolveConfigPath('$workspaceRoot/build/out/cucumber', ROOT),
			path.join(ROOT, 'build', 'out', 'cucumber')
		);
		assert.strictEqual(
			resolveConfigPath('./tools/VAParams.json', ROOT),
			path.join(ROOT, 'tools', 'VAParams.json')
		);
		assert.strictEqual(
			resolveConfigPath(path.join(ROOT, 'abs.xml'), ROOT),
			path.join(ROOT, 'abs.xml')
		);
	});

	test('vanessaReportTarget: jUnit выключен, Cucumber включён', () => {
		const vaParams = {
			'ДелатьОтчетВФорматеjUnit': false,
			'ДелатьОтчетВФорматеCucumberJson': true,
			'ОтчетCucumber': { 'КаталогВыгрузкиCucumberJson': '$workspaceRoot/build/out/cucumber' }
		};
		const target = vanessaReportTarget(vaParams, ROOT);
		assert.ok(target);
		assert.strictEqual(target.format, 'cucumber');
		assert.strictEqual(target.path, path.join(ROOT, 'build', 'out', 'cucumber'));
	});

	test('vanessaReportTarget: приоритет у включённого jUnit', () => {
		const vaParams = {
			'ДелатьОтчетВФорматеjUnit': true,
			'ОтчетjUnit': { 'КаталогВыгрузкиjUnit': '$workspaceRoot/build/out/junit' },
			'ДелатьОтчетВФорматеCucumberJson': true,
			'ОтчетCucumber': { 'КаталогВыгрузкиCucumberJson': '$workspaceRoot/build/out/cucumber' }
		};
		const target = vanessaReportTarget(vaParams, ROOT);
		assert.ok(target);
		assert.strictEqual(target.format, 'junit');
		assert.strictEqual(target.path, path.join(ROOT, 'build', 'out', 'junit'));
	});

	test('vanessaReportTarget: отчёты не настроены — undefined', () => {
		assert.strictEqual(vanessaReportTarget({}, ROOT), undefined);
		assert.strictEqual(
			vanessaReportTarget({ 'ДелатьОтчетВФорматеjUnit': true }, ROOT),
			undefined,
			'jUnit включён, но каталог не задан'
		);
	});

	test('vanessaResultDirs собирает включённые каталоги отчётов', () => {
		const dirs = vanessaResultDirs({
			'ДелатьОтчетВФорматеjUnit': true,
			'КаталогВыгрузкиJUnit': 'build/junit',
			'ДелатьОтчетВФорматеАллюр': true,
			'ОтчетAllure': { 'КаталогВыгрузкиAllure': 'build/allure' },
		}, ROOT);
		assert.deepStrictEqual(dirs, [
			path.join(ROOT, 'build', 'junit'),
			path.join(ROOT, 'build', 'allure'),
		]);
	});
});
