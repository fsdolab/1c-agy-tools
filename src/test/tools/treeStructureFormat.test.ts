import * as assert from 'node:assert';
import {
	TREE_GROUPS,
	favoriteKey,
	favoriteVisibleFor,
	favoritesFromElsewhere,
	groupCommandsFor,
	groupVisibleFor,
	mergeFavorites,
	treeTraitsOf,
} from '../../features/tools/treeStructure';

const group = (sectionType: string) => {
	const found = TREE_GROUPS.find((item) => item.sectionType === sectionType);
	assert.ok(found, `группа ${sectionType} пропала из дерева`);
	return found;
};

const commands = (sectionType: string, format: 'designer' | 'edt' | undefined) =>
	groupCommandsFor(group(sectionType), format).map((entry) => entry.command);

suite('дерево команд под формат исходников', () => {
	test('у проекта EDT и выгрузки активны команды конвертации без устаревших команд по файлам выгрузки', () => {
		const edt = commands('configuration', 'edt');
		assert.ok(edt.includes('1c-agy-tools.cf.convert'));
		assert.ok(!edt.includes('1c-agy-tools.cf.loadByList'));
		assert.ok(!edt.includes('1c-agy-tools.cf.dumpIncrement'));
		assert.strictEqual(commands('extension', 'designer')[0], '1c-agy-tools.cfe.convert');
		assert.strictEqual(commands('extension', 'edt')[0], '1c-agy-tools.cfe.convert');
		assert.ok(!commands('extension', 'edt').includes('1c-agy-tools.cfe.loadByList'));
		assert.deepStrictEqual(commands('configuration', undefined), group('configuration').commands.map((c) => c.command));
	});

	test('в группе EDT импорт доступен выгрузке, а команды проекта — проекту EDT', () => {
		const designer = commands('edt', 'designer');
		const edt = commands('edt', 'edt');
		assert.ok(designer.includes('1c-agy-tools.edt.import'));
		assert.ok(!edt.includes('1c-agy-tools.edt.import'));
		assert.ok(!designer.includes('1c-agy-tools.edt.export'));
		assert.ok(!designer.includes('1c-agy-tools.edt.projectInfo'));
		assert.ok(edt.includes('1c-agy-tools.edt.export') && edt.includes('1c-agy-tools.edt.projectInfo'));
		// Запуск и проверка живут в своих группах рядом с Предприятием и тестами
		assert.ok(!edt.includes('1c-agy-tools.run.edt') && !edt.includes('1c-agy-tools.edt.validate'));
	});

	test('запуск EDT стоит в группе запуска только у проекта EDT', () => {
		assert.ok(commands('run', 'edt').includes('1c-agy-tools.run.edt'));
		assert.ok(!commands('run', 'designer').includes('1c-agy-tools.run.edt'));
	});

	test('в дереве проверка проекта EDT — edt.validate', () => {
		const allTreeCommands = TREE_GROUPS.flatMap((item) => item.commands.map((entry) => entry.command));
		assert.ok(allTreeCommands.includes('1c-agy-tools.edt.validate'));
		assert.ok(!allTreeCommands.includes('1c-agy-tools.test.validateEdt'));
		const testing = [
			'1c-agy-tools.test.vanessa',
			'1c-agy-tools.test.yaxunit',
			'1c-agy-tools.test.allure',
		];
		assert.deepStrictEqual(commands('test', 'designer'), testing);
		assert.deepStrictEqual(commands('test', 'edt'), [
			'1c-agy-tools.edt.validate',
			...testing,
		]);
	});

	test('подписи команд одни на оба формата и не называют раскладку исходников', () => {
		const entries = TREE_GROUPS.flatMap((item) => item.commands).filter((entry) => entry.formats === undefined);
		for (const entry of entries) {
			for (const layout of ['src/cf', 'src/cfe', 'tests/cfe', 'проект EDT', 'проекта EDT', 'проектов расширений']) {
				assert.ok(!entry.treeLabel.includes(layout), `${entry.command}: ${entry.treeLabel}`);
			}
		}
	});
});

suite('дерево команд под вид проекта', () => {
	const traits = treeTraitsOf('edt');
	const visibleGroups = (t: ReturnType<typeof treeTraitsOf>) =>
		TREE_GROUPS.filter((item) => item.sectionType !== 'helpAndSupport' && groupVisibleFor(item, t)).map((item) => item.sectionType);

	test('у проекта 1С (EDT/Конфигуратор/AGY) видны все группы платформы, тестов и AGY', () => {
		const onec = visibleGroups(traits);
		assert.ok(onec.includes('configuration') && onec.includes('run') && onec.includes('test') && onec.includes('agy'));
		assert.deepStrictEqual(visibleGroups(treeTraitsOf('designer')), onec);
		assert.deepStrictEqual(visibleGroups(treeTraitsOf(undefined)), onec);
	});

	test('в группах присутствуют команды тестирования и AGY', () => {
		const cmds = (sectionType: string) => groupCommandsFor(group(sectionType), undefined, traits).map((entry) => entry.command);
		assert.ok(cmds('test').includes('1c-agy-tools.test.vanessa'));
		assert.ok(cmds('test').includes('1c-agy-tools.test.yaxunit'));
		assert.ok(cmds('test').includes('1c-agy-tools.test.allure'));
		assert.ok(cmds('agy').includes('1c-agy-tools.agy.openControlCenter'));
		assert.ok(cmds('agy').includes('1c-agy-tools.sppr.syncAll'));
	});

	test('избранное: видны команды групп, цепочек и задач', () => {
		assert.strictEqual(favoriteVisibleFor('1c-agy-tools.cf.convert', 'configuration', traits), true);
		assert.strictEqual(favoriteVisibleFor('1c-agy-tools.components.update', 'agy', traits), true);
		assert.strictEqual(favoriteVisibleFor('1c-agy-tools.run.enterprise', 'run', traits), true);
		assert.strictEqual(favoriteVisibleFor('1c-agy-tools.pipelines.run', 'pipelines', traits), true);
		assert.strictEqual(favoriteVisibleFor('1c-agy-tools.tasks.run', 'launch', traits), true);
	});

	test('избранное: сохранение не теряет то, чего окно не показывало', () => {
		const load = { command: '1c-agy-tools.cf.load', sectionType: 'configuration' };
		const update = { command: '1c-agy-tools.components.update', sectionType: 'agy' };
		const allure = { command: '1c-agy-tools.test.allure', sectionType: 'test' };
		const edtRun = { command: '1c-agy-tools.run.edt', sectionType: 'run' };
		const release = { command: '1c-agy-tools.pipelines.run', sectionType: 'pipelines', arguments: [{ pipeline: 'release' }] };
		const nightly = { command: '1c-agy-tools.pipelines.run', sectionType: 'pipelines', arguments: [{ pipeline: 'nightly' }] };

		const offered = new Set([update, allure, release].map(favoriteKey));
		assert.deepStrictEqual(mergeFavorites([load, update, release, nightly], [allure], offered), [load, nightly, allure]);
		assert.deepStrictEqual(favoritesFromElsewhere([load, update, release, nightly], offered, traits), [load, nightly]);
		assert.deepStrictEqual(favoritesFromElsewhere([edtRun], new Set(), traits), [edtRun]);
		assert.deepStrictEqual(mergeFavorites([edtRun, allure], [], new Set([favoriteKey(allure)])), [edtRun]);
	});

	test('избранное: окно без правок порядок не меняет, новые отмеченные идут в конец', () => {
		const update = { command: '1c-agy-tools.components.update', sectionType: 'agy' };
		const load = { command: '1c-agy-tools.cf.load', sectionType: 'configuration' };
		const docs = { command: '1c-agy-tools.help.openDocs', sectionType: 'help' };
		const allure = { command: '1c-agy-tools.test.allure', sectionType: 'test' };
		const current = [update, load, docs];
		const offered = new Set([update, docs, allure].map(favoriteKey));

		assert.deepStrictEqual(mergeFavorites(current, [docs, update], offered), current);
		assert.deepStrictEqual(mergeFavorites(current, [docs, allure], offered), [load, docs, allure]);
	});
});
