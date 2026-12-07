import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	collectSpprTestReportStatus,
	exportVanessaStepsForSppr,
	importSpprScenariosAndRequirements,
} from '../../features/sppr/spprCore';

test('spprCore: импорт сценариев/требований, выгрузка шагов VA и чтение spprreport', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), '1c-sppr-test-'));
	try {
		const spprDir = path.join(root, 'sppr');
		await fs.mkdir(spprDir, { recursive: true });

		const sampleFeature = [
			'# language: ru',
			'Функционал: Проверка документа ЗаказКлиента',
			'Сценарий: Создание и проведение заказа',
			'  Дано Я открываю форму списка ЗаказКлиента',
			'  Когда Я нажимаю кнопку "Провести и закрыть"',
			'  Тогда Документ проведён без ошибок',
			'',
		].join('\n');
		await fs.writeFile(path.join(spprDir, 'order.feature'), sampleFeature, 'utf8');
		await fs.writeFile(path.join(spprDir, 'requirements.md'), '# Требование REQ-001', 'utf8');

		const imported = await importSpprScenariosAndRequirements(root, './sppr', './docs/metadata');
		assert.strictEqual(imported.featuresCopied, 1);
		assert.strictEqual(imported.requirementFilesFound, 1);
		assert.ok(imported.requirementsMarkdownPath);
		const reqMd = await fs.readFile(imported.requirementsMarkdownPath!, 'utf8');
		assert.ok(reqMd.includes('Проверка документа ЗаказКлиента'));
		assert.ok(reqMd.includes('requirements.md'));

		const exported = await exportVanessaStepsForSppr(root, './sppr');
		assert.strictEqual(exported.stepsCount, 3);
		const stepsJson = JSON.parse(await fs.readFile(exported.outputFilePath, 'utf8')) as {
			steps: Array<{ name: string; kind: string }>;
		};
		assert.strictEqual(stepsJson.steps.length, 3);
		assert.strictEqual(stepsJson.steps[0].kind, 'Дано');

		const reportDir = path.join(spprDir, 'spprreport');
		await fs.mkdir(reportDir, { recursive: true });
		await fs.writeFile(path.join(reportDir, 'result.json'), '{}', 'utf8');
		const status = collectSpprTestReportStatus(root, './sppr');
		assert.strictEqual(status.exists, true);
		assert.strictEqual(status.reportFiles.length, 1);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
