/**
 * Unit-тесты (чистый Node, без vscode) распознавания проектов 1C:EDT и Конфигуратора
 * без `packagedef` и асинхронного сканера проектов.
 * Запуск: npm run test:node
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readInfobaseLinksSync } from '../../shared/infobaseLinksContract';
import { detectProjectKind } from '../../shared/workspace/layoutScanner';
import {
	isEdtProject,
	parseDotProjectXml,
	parseProjectPmf,
	readEdtProjectMetadata,
	resolveProjectLayout,
	scanOneCProjectsAsync,
} from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

const WORKSPACE_FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/workspaceProjects');
const LAYOUT_FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures/projectLayout');
const EDT_WORKSPACE = path.join(LAYOUT_FIXTURES, 'edt-workspace');

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-detect-node-'));
	return Promise.resolve()
		.then(() => fn(dir))
		.finally(() => {
			fs.rmSync(dir, { recursive: true, force: true });
		});
}

describe('edtProjectDetection (pure Node)', () => {
	test('detectProjectKind: распознаёт EDT без packagedef (PMF, .project natures, MDO, внешние объекты)', async () => {
		await withTempDir(async (tmp) => {
			const byPmf = path.join(tmp, 'by-pmf');
			fs.mkdirSync(path.join(byPmf, 'DT-INF'), { recursive: true });
			fs.writeFileSync(path.join(byPmf, 'DT-INF', 'PROJECT.PMF'), 'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\n');
			assert.equal(await detectProjectKind(byPmf), 'edt');
			assert.equal(isEdtProject(byPmf), true);

			for (const nature of [
				'com._1c.g5.v8.dt.core.V8ConfigurationNature',
				'com._1c.g5.v8.dt.core.V8ExtensionNature',
				'com._1c.g5.v8.dt.core.V8ExternalObjectsNature',
			]) {
				const byNature = path.join(tmp, `by-${nature}`);
				fs.mkdirSync(byNature, { recursive: true });
				fs.writeFileSync(
					path.join(byNature, '.project'),
					`<?xml version="1.0" encoding="UTF-8"?><projectDescription><name>Test</name><natures><nature>${nature}</nature></natures></projectDescription>`
				);
				assert.equal(await detectProjectKind(byNature), 'edt', nature);
			}

			const byMdo = path.join(tmp, 'by-mdo');
			fs.mkdirSync(path.join(byMdo, 'src', 'Configuration'), { recursive: true });
			fs.writeFileSync(
				path.join(byMdo, 'src', 'Configuration', 'Configuration.mdo'),
				'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass"><name>Демо</name><version>1.2.3</version></mdclass:Configuration>'
			);
			assert.equal(await detectProjectKind(byMdo), 'edt');

			const byEp = path.join(tmp, 'by-ep');
			fs.mkdirSync(path.join(byEp, 'src', 'ExternalDataProcessors', 'Печать'), { recursive: true });
			fs.writeFileSync(path.join(byEp, 'src', 'ExternalDataProcessors', 'Печать', 'Печать.mdo'), '<mdclass:ExternalDataProcessor/>');
			assert.equal(await detectProjectKind(byEp), 'edt');

			const byEr = path.join(tmp, 'by-er');
			fs.mkdirSync(path.join(byEr, 'src', 'ExternalReports', 'Отчёт'), { recursive: true });
			fs.writeFileSync(path.join(byEr, 'src', 'ExternalReports', 'Отчёт', 'Отчёт.mdo'), '<mdclass:ExternalReport/>');
			assert.equal(await detectProjectKind(byEr), 'edt');
		});
	});

	test('detectProjectKind: распознаёт Конфигуратор по Configuration.xml, а каталог без 1С-маркеров возвращает undefined', async () => {
		assert.equal(await detectProjectKind(path.join(WORKSPACE_FIXTURES, 'без-packagedef')), 'designer');
		assert.equal(await detectProjectKind(path.join(WORKSPACE_FIXTURES, 'проект')), 'designer');
		assert.equal(await detectProjectKind(path.join(WORKSPACE_FIXTURES, 'инструменты', 'tools', 'deploy')), undefined);
		assert.equal(await detectProjectKind(path.join(WORKSPACE_FIXTURES, 'пустая')), undefined);
	});

	test('readEdtProjectMetadata и resolveProjectLayout: читают Runtime-Version, Base-Project, natures и version', async () => {
		const extMeta = await readEdtProjectMetadata(path.join(EDT_WORKSPACE, 'учёт.РасширениеУчёта'));
		assert.deepEqual(extMeta, {
			natures: [],
			runtimeVersion: '8.3.24',
			baseProject: 'УчётДемо',
			hasEdtNature: false,
			hasManifest: true,
		});

		const baseMeta = await readEdtProjectMetadata(path.join(EDT_WORKSPACE, 'учёт'));
		assert.deepEqual(baseMeta, {
			projectName: 'УчётДемо',
			natures: ['configuration'],
			hasEdtNature: true,
			hasManifest: false,
		});

		const layout = await resolveProjectLayout(path.join(EDT_WORKSPACE, 'ssl31'));
		assert.equal(layout.configuration?.format, 'edt');
		assert.equal(layout.configuration?.version, '3.1.11.392');

		assert.deepEqual(parseProjectPmf('Base-Project: Основная\r\nRuntime-Version: 8.3.27\r\n'), {
			baseProject: 'Основная',
			runtimeVersion: '8.3.27',
		});
		assert.deepEqual(
			parseDotProjectXml(
				'<projectDescription><name>MyCfg</name><natures><nature>com._1c.g5.v8.dt.core.V8ExtensionNature</nature></natures></projectDescription>'
			),
			{ projectName: 'MyCfg', natures: ['extension'], hasEdtNature: true }
		);
	});

	test('scanOneCProjectsAsync: асинхронно находит EDT (.project/PMF/MDO), Конфигуратор (Configuration.xml) и AGY (.agt/infobase-links.json)', async () => {
		await withTempDir(async (tmp) => {
			const edtCfg = path.join(tmp, 'edt-cfg');
			fs.mkdirSync(path.join(edtCfg, 'DT-INF'), { recursive: true });
			fs.mkdirSync(path.join(edtCfg, 'src', 'Configuration'), { recursive: true });
			fs.mkdirSync(path.join(edtCfg, 'src', 'Catalogs', 'Товары'), { recursive: true });
			fs.writeFileSync(path.join(edtCfg, 'DT-INF', 'PROJECT.PMF'), 'Runtime-Version: 8.3.27\n');
			fs.writeFileSync(path.join(edtCfg, 'src', 'Configuration', 'Configuration.mdo'), '<mdclass:Configuration><name>Cfg</name></mdclass:Configuration>');

			const edtExt = path.join(tmp, 'edt-ext');
			fs.mkdirSync(edtExt, { recursive: true });
			fs.writeFileSync(
				path.join(edtExt, '.project'),
				'<projectDescription><name>Ext</name><natures><nature>com._1c.g5.v8.dt.core.V8ExtensionNature</nature></natures></projectDescription>'
			);

			const designerSrcCf = path.join(tmp, 'designer-src-cf');
			fs.mkdirSync(path.join(designerSrcCf, 'src', 'cf'), { recursive: true });
			fs.writeFileSync(path.join(designerSrcCf, 'src', 'cf', 'Configuration.xml'), '<MetaDataObject><Configuration/></MetaDataObject>');

			const designerRoot = path.join(tmp, 'designer-root');
			fs.mkdirSync(designerRoot, { recursive: true });
			fs.writeFileSync(path.join(designerRoot, 'Configuration.xml'), '<MetaDataObject><Configuration/></MetaDataObject>');

			const agyLinked = path.join(tmp, 'agy-linked');
			fs.mkdirSync(path.join(agyLinked, '.agt'), { recursive: true });
			fs.writeFileSync(path.join(agyLinked, AGT_INFOBASE_LINKS_REL_PATH), '{"version":1,"links":[]}');

			const ignored = path.join(tmp, 'ignored-dir');
			fs.mkdirSync(path.join(ignored, '.agt'), { recursive: true });
			fs.writeFileSync(path.join(ignored, AGT_INFOBASE_LINKS_REL_PATH), '{"version":1,"links":[]}');

			const found = await scanOneCProjectsAsync([tmp], {
				isIgnored: (name) => name === 'ignored-dir',
			});

			assert.deepEqual(
				found.map((p) => path.basename(p)).sort(),
				['agy-linked', 'designer-root', 'designer-src-cf', 'edt-cfg', 'edt-ext'].sort()
			);
		});
	});

	test('readInfobaseLinksSync: читает привязку ИБ из .agt/infobase-links.json и безопасен при отсутствии файла', async () => {
		await withTempDir((tmp) => {
			assert.deepEqual(readInfobaseLinksSync(tmp), { version: 1, links: [] });

			const file = path.join(tmp, AGT_INFOBASE_LINKS_REL_PATH);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(
				file,
				JSON.stringify({
					version: 1,
					defaultLinkId: 'dev',
					links: [{ id: 'dev', name: 'DEMOAI27', connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";', isDefault: true }],
				}),
				'utf8'
			);
			const parsed = readInfobaseLinksSync(tmp);
			assert.equal(parsed.defaultLinkId, 'dev');
			assert.equal(parsed.links[0]?.name, 'DEMOAI27');
		});
	});
});
