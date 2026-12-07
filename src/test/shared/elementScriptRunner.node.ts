import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildElementExecutorArgs,
	defaultExecutorCandidates,
	findElementExecutor,
} from '../../shared/elementScriptCore';

test('buildElementExecutorArgs: формирует вызов метода и аргументов по спецификации 1С:Элемент', () => {
	const args = buildElementExecutorArgs('/work/vanessa_runner.sbsl', {
		locale: 'ru',
		debugPort: 9229,
		modulesPath: '/work/modules',
		method: 'ЗапуститьТесты',
		args: ['1cv8c', '/F./ib', 'epf'],
	});

	assert.deepStrictEqual(args, [
		'-l', 'ru',
		'-d', '9229',
		'--modules-path', '/work/modules',
		'/work/vanessa_runner.sbsl::ЗапуститьТесты',
		'--', '1cv8c', '/F./ib', 'epf',
	]);
});

test('findElementExecutor: находит явно заданный файл и executor в PATH', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '1c-elem-test-'));
	try {
		const fakeBinName = process.platform === 'win32' ? 'executor.cmd' : 'executor';
		const fakeBin = path.join(tmp, fakeBinName);
		await fs.writeFile(fakeBin, 'echo ok', 'utf8');
		if (process.platform !== 'win32') {
			await fs.chmod(fakeBin, 0o755);
		}

		assert.strictEqual(findElementExecutor(fakeBin, {}, tmp), fakeBin);
		const fromPath = findElementExecutor(undefined, { PATH: tmp }, tmp, process.platform);
		assert.strictEqual(path.basename(fromPath ?? ''), fakeBinName);
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});

test('defaultExecutorCandidates: различает пути Windows 11 и Ubuntu 24.04', () => {
	const win = defaultExecutorCandidates('win32', { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'C:\\Users\\u');
	const lin = defaultExecutorCandidates('linux', {}, '/home/dev');

	assert.ok(win.some((p) => p.endsWith('executor.cmd')));
	assert.ok(lin.some((p) => p.startsWith('/opt/1C/') && p.endsWith('/executor')));
});
