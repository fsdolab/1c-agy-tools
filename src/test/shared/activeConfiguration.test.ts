import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { configurationScope } from '../../shared/workspace/layoutScanner';
import { invalidateProjectLayout, setLayoutExclusions } from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures');

/** Две конфигурации в формате EDT в одном корне. */
const EDT_WORKSPACE = path.join(FIXTURES, 'projectLayout', 'edt-workspace');

/** Проекты с подпроектом и лишними конфигурациями. */
const PROJECTS = path.join(FIXTURES, 'workspaceProjects');

function seedInfobaseLinks(dir: string): void {
	const file = path.join(dir, AGT_INFOBASE_LINKS_REL_PATH);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ version: 1, links: [] }), 'utf8');
}

suite('область проекта', () => {
	setup(() => {
		setLayoutExclusions(() => []);
		invalidateProjectLayout();
	});

	test('конфигурация проекта первая найденная, расширения все, остальные конфигурации лишние', async () => {
		const scope = await configurationScope(EDT_WORKSPACE);

		assert.strictEqual(scope.configuration?.name, 'БиблиотекаСтандартныхПодсистемДемо');
		assert.deepStrictEqual(scope.extensions.map((root) => root.name), ['_ДемоРасширение', 'РасширениеУчёта']);
		assert.deepStrictEqual(scope.testExtensions.map((root) => root.name), ['Тесты']);
		assert.deepStrictEqual(scope.extraConfigurations.map((root) => root.name), ['УчётДемо']);
	});

	test('из подпроекта в область родителя входят только расширения', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'active-cfg-proj-'));
		const projectRoot = path.join(tmp, 'проект');
		const subRoot = path.join(projectRoot, 'src', 'cfe', 'подпроект');
		try {
			fs.cpSync(path.join(PROJECTS, 'проект'), projectRoot, { recursive: true });
			seedInfobaseLinks(subRoot);

			const parent = await configurationScope(projectRoot);
			const child = await configurationScope(subRoot);

			assert.strictEqual(parent.configuration?.name, 'Основная');
			assert.deepStrictEqual(parent.extensions.map((root) => root.name), ['РасширениеПодпроекта']);
			assert.deepStrictEqual(parent.extraConfigurations, []);
			assert.strictEqual(child.configuration?.name, 'Подпроект');
			assert.deepStrictEqual(child.extensions.map((root) => root.name), ['РасширениеПодпроекта']);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('расширения подпроектов принадлежат проекту, тестовые расширения подпроекта нет', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'active-cfg-retail-'));
		const retailRoot = path.join(tmp, 'розница');
		try {
			fs.cpSync(path.join(PROJECTS, 'розница'), retailRoot, { recursive: true });
			seedInfobaseLinks(path.join(retailRoot, 'src', 'cfe', 'менеджер-пакетов'));
			seedInfobaseLinks(path.join(retailRoot, 'src', 'cfe', 'метрики'));
			seedInfobaseLinks(path.join(retailRoot, 'src', 'cfe', 'метрики', 'src', 'cfe', 'экспорт'));

			const retail = await configurationScope(retailRoot);

			assert.strictEqual(retail.configuration?.name, 'Розница');
			assert.deepStrictEqual(retail.extensions.map((root) => root.name), [
				'Адаптер',
				'Доработки',
				'МенеджерПакетов',
				'КлиентМетрик',
				'ЭкспортМетрик',
			]);
			assert.deepStrictEqual(retail.testExtensions, []);
			assert.deepStrictEqual(retail.extraConfigurations, []);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	test('без исходного кода конфигурации нет', async () => {
		const scope = await configurationScope(path.join(PROJECTS, 'пустая'));

		assert.strictEqual(scope.configuration, undefined);
		assert.deepStrictEqual(scope.extraConfigurations, []);
	});
});
