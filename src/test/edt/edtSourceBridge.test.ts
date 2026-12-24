import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
	baseProjectOfManifest,
	edtBaseProjectOf,
	edtBaseProjectOfAsync,
	edtProjectName,
	withBaseProject,
} from '../../features/edt/edtCliEngine';

/** Рабочая область с исходным кодом в формате EDT. */
const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout');
const EDT_WORKSPACE = path.join(FIXTURES, 'edt-workspace');

suite('базовый проект и манифест EDT', () => {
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

	test('базовый проект берётся из манифеста, затем по имени проекта, затем у активной конфигурации (async и pure)', async () => {
		const at = (...parts: string[]) => path.join(EDT_WORKSPACE, ...parts);
		const configurations = [at('ssl31'), at('учёт')];
		const lookup = { configurations, projectName: edtProjectName, active: at('ssl31') };

		// Манифест называет проект его именем в EDT, а не каталогом
		assert.strictEqual(await edtBaseProjectOfAsync(at('учёт.РасширениеУчёта'), lookup), at('учёт'));
		assert.strictEqual(
			await edtBaseProjectOfAsync(at('tests', 'cfe', 'yaxunit-test'), { ...lookup, active: at('учёт') }),
			at('ssl31')
		);
		// Без манифеста расширение выдаёт себя именем каталога <конфигурация>.<расширение>
		assert.strictEqual(
			await edtBaseProjectOfAsync(at('ssl31._ДемоРасширение'), { ...lookup, active: at('учёт') }),
			at('ssl31')
		);
		// Проект внешних объектов ни на кого не ссылается: базовым служит активная конфигурация
		assert.strictEqual(await edtBaseProjectOfAsync(at('dp'), { ...lookup, active: at('учёт') }), at('учёт'));
		assert.strictEqual(await edtBaseProjectOfAsync(at('dp'), { ...lookup, active: undefined }), undefined);
		assert.strictEqual(await edtBaseProjectOfAsync(at('ssl31'), lookup), undefined);

		// Чистая синхронная версия по заранее прочитанному манифесту и карте имён
		const projectNames = new Map<string, string>(
			await Promise.all(configurations.map(async (dir) => [dir, await edtProjectName(dir)] as const))
		);
		const manifest = await fs.readFile(path.join(at('учёт.РасширениеУчёта'), 'DT-INF', 'PROJECT.PMF'), 'utf8');
		assert.strictEqual(
			edtBaseProjectOf(manifest, at('учёт.РасширениеУчёта'), { configurations, projectNames, active: at('ssl31') }),
			at('учёт')
		);

		assert.strictEqual(baseProjectOfManifest('Runtime-Version: 8.3.24\r\nBase-Project: Основа\r\n'), 'Основа');
		assert.strictEqual(baseProjectOfManifest('\uFEFFBase-Project: Основа\r\nRuntime-Version: 8.3.24\r\n'), 'Основа');
		assert.strictEqual(
			withBaseProject('\uFEFFBase-Project: Основа\nRuntime-Version: 8.3.24\n', 'Основа'),
			'\uFEFFBase-Project: Основа\nRuntime-Version: 8.3.24\n'
		);
		assert.strictEqual(baseProjectOfManifest('Runtime-Version: 8.3.24\n'), undefined);
	});
});
