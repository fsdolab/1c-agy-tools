import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectProjectKind, isOneCProjectKind, projectKindOf } from '../../shared/workspace/layoutScanner';
import type { ProjectLayout, SourceRoot } from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/workspaceProjects');
const EDT_WORKSPACE = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout/edt-workspace');

function layout(parts: Partial<ProjectLayout> = {}): ProjectLayout {
	return {
		extensions: [],
		testExtensions: [],
		others: [],
		processors: [],
		reports: [],
		testProcessors: [],
		externals: [],
		subProjects: [],
		...parts,
	};
}

const root = (format: SourceRoot['format'], isExtension = false): SourceRoot => ({ dir: '/p/src', format, name: 'Имя', isExtension });

suite('вид проекта', () => {
	test('конфигурация и расширение решают формат', () => {
		assert.strictEqual(projectKindOf(layout({ configuration: root('designer') })), 'designer');
		assert.strictEqual(projectKindOf(layout({ configuration: root('edt') })), 'edt');
		assert.strictEqual(projectKindOf(layout({ extensions: [root('edt', true)] })), 'edt');
		assert.strictEqual(projectKindOf(layout({ extensions: [root('designer', true)] })), 'designer');
	});

	test('внешний объект задаёт вид проекта по формату', () => {
		const processor = { dir: '/p/src/epf/Печать', format: 'designer' as const, kind: 'processor' as const, name: 'Печать', file: 'Печать' };
		const report = { dir: '/p/Отчет', format: 'edt' as const, kind: 'report' as const, name: 'Отчет', file: 'Отчет' };
		assert.strictEqual(projectKindOf(layout({ processors: [processor] })), 'designer');
		assert.strictEqual(projectKindOf(layout({ reports: [report] })), 'edt');
		assert.strictEqual(projectKindOf(layout()), undefined);
	});

	test('все виды проектов являются проектами 1С', () => {
		assert.deepStrictEqual(
			(['designer', 'edt', 'onec'] as const).map(isOneCProjectKind),
			[true, true, true]
		);
	});

	test('каталог: вид по раскладке, маркерам EDT и AGY (.agt/infobase-links.json, .env)', async () => {
		assert.strictEqual(await detectProjectKind(path.join(FIXTURES, 'проект')), 'designer');
		assert.strictEqual(await detectProjectKind(path.join(EDT_WORKSPACE, 'ssl31')), 'edt');
		assert.strictEqual(await detectProjectKind(path.join(EDT_WORKSPACE, 'dp')), 'edt');
		assert.strictEqual(await detectProjectKind(path.join(FIXTURES, 'пустая')), undefined);

		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'project-kind-agy-'));
		try {
			const linksPath = path.join(tmp, AGT_INFOBASE_LINKS_REL_PATH);
			fs.mkdirSync(path.dirname(linksPath), { recursive: true });
			fs.writeFileSync(linksPath, JSON.stringify({ version: 1, links: [] }), 'utf8');
			assert.strictEqual(await detectProjectKind(tmp), 'onec');
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
