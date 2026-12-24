import * as assert from 'node:assert';
import { SERVICE_FILES, serviceFileLabel } from '../../features/serviceFiles/serviceFilesCatalog';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

suite('serviceFiles/registry', () => {
	test('рекомендованный набор содержит базовые файлы EDT/AGY и Git', () => {
		const recommended = SERVICE_FILES.filter((spec) => spec.recommended).map((spec) => spec.relPath);
		assert.deepStrictEqual(recommended, [
			'.gitignore',
			'.gitattributes',
			AGT_INFOBASE_LINKS_REL_PATH,
			'.env',
		]);
	});

	test('файлы называются ролью или именем, своё имя варианта остаётся идентификатором', () => {
		assert.strictEqual(serviceFileLabel('.agt/infobase-links.json'), 'Привязки ИБ');
		assert.strictEqual(serviceFileLabel('.vscode/launch.json'), 'Отладка (launch.json)');
		assert.strictEqual(serviceFileLabel('DT-INF/PROJECT.PMF'), 'Манифест EDT (PROJECT.PMF)');
		assert.strictEqual(serviceFileLabel('.project'), 'Проект EDT (.project)');
		assert.strictEqual(serviceFileLabel('default.vrd'), 'Публикация HTTP (default.vrd)');
		assert.strictEqual(serviceFileLabel('.agt/pipelines.json'), 'agt: пайплайны');
		assert.strictEqual(serviceFileLabel('tools/VAParams.ci.json'), 'Прогон тестов');
		assert.strictEqual(serviceFileLabel('tools/VAParams.init.json'), 'Инициализация данных');
		assert.strictEqual(serviceFileLabel('tools/yaxunit.ci.json'), 'Прогон тестов');
		assert.strictEqual(serviceFileLabel('tools/yaxunit.init.json'), 'Инициализация данных');
		assert.strictEqual(serviceFileLabel('tools/syntax-check-excludes.txt'), 'Исключения');
		assert.strictEqual(serviceFileLabel('tools/VAParams.dev.json'), 'dev');
	});
});
