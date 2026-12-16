import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	baseProjectOfManifest,
	designerExternalsUnder,
	edtBaseProjectOf,
	edtExternalProjectsOf,
	edtProjectOfExternal,
	edtStagingTarget,
	sourceFormatOfDirectory,
	withBaseProject,
} from '../../features/edt/edtSourceBridge';
import { edtProjectName } from '../../features/edt/edtRunner';
import { invalidateProjectLayout, resolveProjectLayout, setLayoutExclusions } from '../../shared/projectLayout';

/** Рабочие области с исходным кодом в обоих форматах. */
const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout');
const DESIGNER_WORKSPACE = path.join(FIXTURES, 'designer');
const EDT_WORKSPACE = path.join(FIXTURES, 'edt-workspace');
const MIXED_WORKSPACE = path.join(FIXTURES, 'mixed-externals');

suite('мост между проектом EDT и базовыми проектами', () => {
	setup(() => {
		setLayoutExclusions(() => []);
		invalidateProjectLayout();
	});

	test('манифест внешнего объекта получает базовый проект первой строкой', () => {
		assert.strictEqual(
			withBaseProject('Runtime-Version: 8.3.10\nManifest-Version: 1.0\n', 'ssl31'),
			'Base-Project: ssl31\nRuntime-Version: 8.3.10\nManifest-Version: 1.0\n'
		);
		assert.strictEqual(
			withBaseProject('Runtime-Version: 8.3.10\r\nManifest-Version: 1.0\r\n', 'ssl31'),
			'Base-Project: ssl31\r\nRuntime-Version: 8.3.10\r\nManifest-Version: 1.0\r\n'
		);
		const kept = 'Base-Project: другой\nRuntime-Version: 8.3.10\n';
		assert.strictEqual(withBaseProject(kept, 'ssl31'), kept);
	});

	test('проекты внешних объектов в корне рабочей области получают свой промежуточный каталог', () => {
		assert.strictEqual(edtStagingTarget('build', '.'), 'build/edt-export/workspace');
		assert.strictEqual(edtStagingTarget('build', 'dp'), 'build/edt-export/dp');
		assert.strictEqual(edtStagingTarget('build', 'src\\epf'), 'build/edt-export/epf');
	});

	test('базовый проект берётся из манифеста, затем по имени проекта, затем у активной конфигурации', () => {
		const at = (...parts: string[]) => path.join(EDT_WORKSPACE, ...parts);
		const lookup = { configurations: [at('ssl31'), at('учёт')], projectName: edtProjectName, active: at('ssl31') };

		// Манифест называет проект его именем в EDT, а не каталогом
		assert.strictEqual(edtBaseProjectOf(at('учёт.РасширениеУчёта'), lookup), at('учёт'));
		assert.strictEqual(edtBaseProjectOf(at('tests', 'cfe', 'yaxunit-test'), { ...lookup, active: at('учёт') }), at('ssl31'));
		// Без манифеста расширение выдаёт себя именем каталога <конфигурация>.<расширение>
		assert.strictEqual(edtBaseProjectOf(at('ssl31._ДемоРасширение'), { ...lookup, active: at('учёт') }), at('ssl31'));
		// Проект внешних объектов ни на кого не ссылается: базовым служит активная конфигурация
		assert.strictEqual(edtBaseProjectOf(at('dp'), { ...lookup, active: at('учёт') }), at('учёт'));
		assert.strictEqual(edtBaseProjectOf(at('dp'), { ...lookup, active: undefined }), undefined);
		assert.strictEqual(edtBaseProjectOf(at('ssl31'), lookup), undefined);

		assert.strictEqual(baseProjectOfManifest('Runtime-Version: 8.3.24\r\nBase-Project: Основа\r\n'), 'Основа');
		assert.strictEqual(baseProjectOfManifest('Runtime-Version: 8.3.24\n'), undefined);
	});

	test('внешний объект знает свой проект EDT по имени', async () => {
		const found = await resolveProjectLayout(EDT_WORKSPACE);

		assert.strictEqual(edtProjectOfExternal(found, 'ТестоваяВнешняяОбработка')?.dir, path.join(EDT_WORKSPACE, 'dp'));
		assert.strictEqual(edtProjectOfExternal(found, 'ТестовыйВнешнийОтчет')?.kind, 'report');
		assert.strictEqual(
			edtProjectOfExternal(found, 'Тесты_Арифметика')?.dir,
			path.join(EDT_WORKSPACE, 'tests', 'epf', 'Тесты_Арифметика')
		);
		assert.strictEqual(edtProjectOfExternal(found, 'Нет'), undefined);
	});

	test('объекты выгрузки конфигуратора берутся из каталога команды по его виду', async () => {
		const designer = await resolveProjectLayout(DESIGNER_WORKSPACE);
		const names = (dir: string) => designerExternalsUnder(designer, DESIGNER_WORKSPACE, dir).map((root) => root.name).sort();

		assert.deepStrictEqual(names('src/epf'), ['ПечатьСчёта']);
		assert.deepStrictEqual(names('src/erf'), ['ОстаткиТоваров', 'ОтчётПоОстаткам']);
		// Рабочая область как каталог: объекты решения без тестовых
		assert.deepStrictEqual(names('.'), ['ОстаткиТоваров', 'ОтчётПоОстаткам', 'ПечатьСчёта']);
		assert.deepStrictEqual(names('tests/epf'), ['Тесты_Арифметика']);

		const mixed = await resolveProjectLayout(MIXED_WORKSPACE);
		assert.deepStrictEqual(
			designerExternalsUnder(mixed, MIXED_WORKSPACE, 'src/epf').map((root) => root.dir),
			[path.join(MIXED_WORKSPACE, 'src', 'epf', 'Печать')]
		);
		assert.deepStrictEqual(designerExternalsUnder(await resolveProjectLayout(EDT_WORKSPACE), EDT_WORKSPACE, '.'), []);
	});

	test('формат каталога обработок виден по файлам описаний', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-bridge-'));
		try {
			// Разложенная раннером обработка: описание в .xml рядом с каталогом
			const designer = path.join(root, 'tests', 'epf', 'Тест');
			fs.mkdirSync(designer, { recursive: true });
			fs.writeFileSync(path.join(root, 'tests', 'epf', 'Тест.xml'), '<MetaDataObject/>');
			// Обработка в проекте EDT: описание глубже, в src/ExternalDataProcessors
			const edt = path.join(root, 'edt', 'src', 'ExternalDataProcessors', 'Тест');
			fs.mkdirSync(edt, { recursive: true });
			fs.writeFileSync(path.join(edt, 'Тест.mdo'), '<mdclass:ExternalDataProcessor/>');
			fs.mkdirSync(path.join(root, 'пусто'));
			assert.strictEqual(sourceFormatOfDirectory(path.join(root, 'tests', 'epf')), 'designer');
			assert.strictEqual(sourceFormatOfDirectory(path.join(root, 'edt')), 'edt');
			assert.strictEqual(sourceFormatOfDirectory(path.join(root, 'пусто')), undefined);
			assert.strictEqual(sourceFormatOfDirectory(path.join(root, 'нет')), undefined);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('проекты внешних объектов находятся по каталогу объекта, проекту и их корню', () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-bridge-'));
		try {
			for (const [project, kind, name] of [
				['Загрузка', 'ExternalDataProcessors', 'Загрузка'],
				['Отчет', 'ExternalReports', 'Отчет'],
			]) {
				const objectDir = path.join(root, 'src', 'epf', project, 'src', kind, name);
				fs.mkdirSync(objectDir, { recursive: true });
				fs.writeFileSync(path.join(root, 'src', 'epf', project, '.project'), '<projectDescription/>');
				fs.writeFileSync(path.join(objectDir, `${name}.mdo`), '<mdclass:ExternalDataProcessor/>');
			}
			fs.mkdirSync(path.join(root, 'src', 'epf', 'мусор'));

			assert.deepStrictEqual(edtExternalProjectsOf(root, 'src/epf'), [
				{ name: 'Загрузка', projectDir: 'src/epf/Загрузка' },
				{ name: 'Отчет', projectDir: 'src/epf/Отчет' },
			]);
			assert.deepStrictEqual(edtExternalProjectsOf(root, 'src/epf/Отчет'), [{ name: 'Отчет', projectDir: 'src/epf/Отчет' }]);
			assert.deepStrictEqual(edtExternalProjectsOf(root, 'src/epf/Отчет/src/ExternalReports/Отчет'), [
				{ name: 'Отчет', projectDir: 'src/epf/Отчет' },
			]);

			// в одном проекте живут и обработка, и отчёт: команде нужны оба
			const second = path.join(root, 'src', 'epf', 'Отчет', 'src', 'ExternalDataProcessors', 'Выгрузка');
			fs.mkdirSync(second, { recursive: true });
			fs.writeFileSync(path.join(second, 'Выгрузка.mdo'), '<mdclass:ExternalDataProcessor/>');
			assert.deepStrictEqual(edtExternalProjectsOf(root, 'src/epf/Отчет'), [
				{ name: 'Выгрузка', projectDir: 'src/epf/Отчет' },
				{ name: 'Отчет', projectDir: 'src/epf/Отчет' },
			]);
			assert.deepStrictEqual(edtExternalProjectsOf(root, 'src/epf/Отчет/src/ExternalReports/Отчет'), [
				{ name: 'Отчет', projectDir: 'src/epf/Отчет' },
			]);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});
