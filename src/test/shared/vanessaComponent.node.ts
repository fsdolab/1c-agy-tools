import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildVanessaParamsJson,
	findVanessaEpf,
	findVanessaExtBinary,
	needsXvfbWrapper,
	PINNED_VANESSA_TAG,
} from '../../shared/vanessaConfigBuilder';

test('PINNED_VANESSA_TAG зафиксирован на 1.2.043.1', () => {
	assert.strictEqual(PINNED_VANESSA_TAG, '1.2.043.1');
});

test('buildVanessaParamsJson: формирует VAParams.json с VanessaExt и 1С:СППР', () => {
	const params = buildVanessaParamsJson({
		featurePath: '/proj/features',
		junitReportDir: '/proj/build/junit',
		vanessaExtPath: '/cache/VanessaExt.zip',
		sppr: {
			enabled: true,
			exchangeDir: '/proj/sppr',
		},
	});

	assert.strictEqual(params['КаталогФич'], '/proj/features');
	assert.strictEqual(params['ДелатьОтчетВФорматеjUnit'], true);
	assert.deepStrictEqual(params['ОтчетJUnit'], { КаталогВыгрузкиJUnit: '/proj/build/junit' });
	assert.strictEqual(params['ИспользоватьВнешнююКомпоненту'], true);
	assert.strictEqual(params['ПутьКВнешнейКомпоненте'], '/cache/VanessaExt.zip');
	assert.strictEqual(params['ВыгружатьСтатусВыполненияСценариевВСППР'], true);
	assert.strictEqual(params['КаталогВыгрузкиСППР'], path.join('/proj/sppr', 'spprreport'));
});

test('findVanessaEpf и findVanessaExtBinary находят артефакты под Windows и Linux', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '1c-va-test-'));
	try {
		const singleEpf = path.join(tmp, 'va', 'vanessa-automation-single.epf');
		const winExt = path.join(tmp, 'ext', 'VanessaExt_win_x64.zip');
		const linExt = path.join(tmp, 'ext', 'VanessaExt_linux_x64.so');
		await fs.mkdir(path.dirname(singleEpf), { recursive: true });
		await fs.mkdir(path.dirname(winExt), { recursive: true });
		await fs.writeFile(singleEpf, 'epf', 'utf8');
		await fs.writeFile(winExt, 'zip', 'utf8');
		await fs.writeFile(linExt, 'so', 'utf8');

		assert.strictEqual(findVanessaEpf(tmp), singleEpf);
		assert.strictEqual(findVanessaExtBinary(tmp, 'win32'), winExt);
		assert.strictEqual(findVanessaExtBinary(tmp, 'linux'), linExt);
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});

test('needsXvfbWrapper: включает xvfb-run только на headless Linux', () => {
	assert.strictEqual(needsXvfbWrapper('win32', {}), false);
	assert.strictEqual(needsXvfbWrapper('linux', {}), true);
	assert.strictEqual(needsXvfbWrapper('linux', { DISPLAY: ':0' }), false);
	assert.strictEqual(needsXvfbWrapper('linux', { WAYLAND_DISPLAY: 'wayland-0' }), false);
});
