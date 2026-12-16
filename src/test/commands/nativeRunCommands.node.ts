import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildNative1cRunCall } from '../../commands/runCommandsCore';

test('buildNative1cRunCall: формирует прямой вызов 1cv8c для ENTERPRISE с /N, /P, /Execute, /C', () => {
	const call = buildNative1cRunCall({
		mode: 'ENTERPRISE',
		platformBin: 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8c.exe',
		connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		ibUser: 'Администратор',
		ibPassword: 'secret',
		executePath: 'build/tool.epf',
		cParam: 'RunMode',
		additionalArgs: '/DisableStartupMessages "/TESTMANAGER"',
	});

	assert.equal(call.file, 'C:\\Program Files\\1cv8\\8.3.27.1859\\bin\\1cv8c.exe');
	assert.deepEqual(call.args, [
		'ENTERPRISE',
		'/S',
		'127.0.0.1\\DEMOAI27',
		'/N',
		'Администратор',
		'/P',
		'secret',
		'/Execute',
		'build/tool.epf',
		'/C',
		'RunMode',
		'/DisableStartupMessages',
		'/TESTMANAGER',
	]);
});

test('buildNative1cRunCall: формирует прямой вызов 1cv8 для DESIGNER и файловой ИБ', () => {
	const call = buildNative1cRunCall({
		mode: 'DESIGNER',
		platformBin: '/opt/1cv8/x86_64/8.3.27.1859/1cv8',
		connectionString: '/F build/ib',
		useXvfb: true,
	});

	assert.equal(call.file, 'xvfb-run');
	assert.deepEqual(call.args, [
		'-a',
		'/opt/1cv8/x86_64/8.3.27.1859/1cv8',
		'DESIGNER',
		'/F',
		'build/ib',
	]);
});

test('buildNative1cRunCall: блокирует запуск в сервисной базе DEMOAI27-STR', () => {
	assert.throws(
		() =>
			buildNative1cRunCall({
				mode: 'DESIGNER',
				platformBin: '1cv8.exe',
				connectionString: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
				forbiddenSyncConnection: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
			}),
		/DEMOAI27-STR|сервисн|синхронизац/i
	);
});

test('non-test src/ не содержит спавнов и проверок версии vanessa-runner (vrunner)', () => {
	const srcRoot = path.resolve(__dirname, '../../../src');
	const forbidden = [
		'vrunner --version',
		'vrunner version',
		'executeVRunner',
		'getVRunnerVersion',
		'detectVRunnerVersion',
		'watchVRunnerInstallation',
		'1c-vrunner',
		'VRUNNER_TASK_SOURCE',
	];
	const hits: string[] = [];

	function walk(dir: string): void {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			const rel = path.relative(srcRoot, full).replace(/\\/g, '/');
			if (rel.startsWith('test/') || rel.startsWith('private/') || rel === 'test' || rel === 'private') {
				continue;
			}
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile() && entry.name.endsWith('.ts')) {
				const content = fs.readFileSync(full, 'utf8');
				for (const needle of forbidden) {
					if (content.includes(needle)) {
						hits.push(`${rel}: ${needle}`);
					}
				}
			}
		}
	}

	walk(srcRoot);
	assert.deepEqual(hits, [], `Найдены запрещённые упоминания vrunner: ${hits.join(', ')}`);
});
