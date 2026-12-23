import * as assert from 'node:assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { formatLaunchPreface } from '../../features/testing/launchPreface';
import {
	formatProfileLinks,
	profileLinks,
	serviceFileClauses,
} from '../../features/testing/profileLinks';

suite('проверка связей конфигурации и тестов', () => {
	test('пустой проект показывает отсутствие привязок ИБ и прямые запуски тестов', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'links-empty-'));
		try {
			const links = await profileLinks(root);
			assert.strictEqual(links[0].short, 'IB');
			assert.strictEqual(links[0].ok, false);
			assert.strictEqual(links[1].short, 'VA');
			assert.strictEqual(links[1].ok, true);
			assert.strictEqual(links[2].short, 'YAxUnit');
			assert.strictEqual(links[2].ok, true);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('читает .agt/infobase-links.json, tools/VAParams.json и tools/yaxunit.json', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'links-full-'));
		await fs.mkdir(path.join(root, '.agt'), { recursive: true });
		await fs.mkdir(path.join(root, 'tools'), { recursive: true });
		await fs.writeFile(
			path.join(root, '.agt', 'infobase-links.json'),
			JSON.stringify({ version: 1, links: [{ id: '1', name: 'Dev', connect: '/F./build/ib' }] })
		);
		await fs.writeFile(
			path.join(root, 'tools', 'VAParams.json'),
			JSON.stringify({
				'ДелатьОтчетВФорматеjUnit': true,
				'КаталогВыгрузкиJUnit': '$workspaceRoot/build/junit',
			})
		);
		await fs.writeFile(
			path.join(root, 'tools', 'yaxunit.json'),
			JSON.stringify({ reportPath: 'build/yax.xml' })
		);
		try {
			const links = await profileLinks(root);
			assert.strictEqual(links[0].ok, true);
			assert.strictEqual(links[0].file, '.agt/infobase-links.json');
			assert.strictEqual(links[1].ok, true);
			assert.strictEqual(links[1].file, 'tools/VAParams.json');
			assert.strictEqual(links[2].ok, true);
			assert.strictEqual(links[2].file, 'tools/yaxunit.json');

			assert.deepStrictEqual(serviceFileClauses(links, ['yaxunit']), [
				'YAxUnit: tools/yaxunit.json',
			]);

			const formatted = formatProfileLinks('.agt/infobase-links.json', links);
			assert.ok(formatted.startsWith('.agt/infobase-links.json\n'));
			assert.ok(formatted.includes('Vanessa'));
			assert.ok(formatted.includes('YAxUnit'));
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});

	test('первая строка прогона указывает ИБ, файл фреймворка и окружение', async () => {
		const root = await fs.mkdtemp(path.join(os.tmpdir(), 'links-preface-'));
		await fs.mkdir(path.join(root, 'tools'), { recursive: true });
		await fs.writeFile(path.join(root, 'tools', 'yaxunit.json'), JSON.stringify({ reportPath: 'build/yax.xml' }));
		try {
			const text = await formatLaunchPreface({
				launchSummary: () => ({
					infobaseName: 'DemoDev',
					connect: '/S127.0.0.1\\DemoDev',
					envFiles: ['.env'],
				}),
				activeEnvironment: () => ({ files: ['.env'], variables: {} }),
			}, root, ['yaxunit']);
			assert.strictEqual(
				text,
				'ИБ: DemoDev; YAxUnit: tools/yaxunit.json; окружение: По умолчанию (.env)'
			);
		} finally {
			await fs.rm(root, { recursive: true, force: true });
		}
	});
});
