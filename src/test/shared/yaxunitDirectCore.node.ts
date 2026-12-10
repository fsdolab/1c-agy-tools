import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildYaxunitDirectConfig,
	buildYaxunitDirectProgramCall,
	parseAdditionalCliArgs,
	readYaxunitExitCode,
	resolveDirectPlatformBinary,
} from '../../shared/yaxunitDirectCore';

test('parseAdditionalCliArgs: разбирает кавычки, пробелы и массивы без shell', () => {
	assert.deepEqual(
		parseAdditionalCliArgs('/TESTMANAGER -Custom "value with spaces" \'single arg\''),
		['/TESTMANAGER', '-Custom', 'value with spaces', 'single arg']
	);
	assert.deepEqual(parseAdditionalCliArgs([' /A ', '', ' /B ']), ['/A', '/B']);
	assert.deepEqual(parseAdditionalCliArgs(undefined), []);
});

test('buildYaxunitDirectConfig: сохраняет пользовательский конфиг и подставляет фильтр и пути отчётов', () => {
	const cfg = buildYaxunitDirectConfig({
		baseConfig: {
			reportPath: 'old/report.xml',
			filter: { extensions: ['Чужое'] },
			logging: { level: 'debug', console: false },
			settings: { customFlag: true },
		},
		filter: { extensions: ['Тесты'], modules: ['ОМ_Тест'] },
		reportPath: '/tmp/run/junit.xml',
		logFilePath: '/tmp/run/yaxunit.log',
		exitCodePath: '/tmp/run/exit.txt',
		projectPath: '/proj',
	});

	assert.equal(cfg.reportFormat, 'jUnit');
	assert.equal(cfg.reportPath, '/tmp/run/junit.xml');
	assert.equal(cfg.closeAfterTests, true);
	assert.equal(cfg.exitCode, '/tmp/run/exit.txt');
	assert.equal(cfg.projectPath, '/proj');
	assert.deepEqual(cfg.settings, { customFlag: true });
	assert.deepEqual(cfg.logging, { level: 'debug', console: false, file: '/tmp/run/yaxunit.log' });
	assert.deepEqual(cfg.filter, { extensions: ['Тесты'], modules: ['ОМ_Тест'], tests: null });
});

test('buildYaxunitDirectProgramCall: формирует argv, xvfb-run и блокирует сервисные/защищённые ИБ', () => {
	const call = buildYaxunitDirectProgramCall({
		platformBin: 'C:\\1cv8\\bin\\1cv8c.exe',
		connectionString: 'Srvr="127.0.0.1";Ref="DemoDev";',
		ibUser: 'Tester',
		ibPassword: 'secret',
		configPath: 'C:\\tmp\\yaxunit-config.json',
		outLogPath: 'C:\\tmp\\out.log',
		additionalArgs: '/Custom "a b"',
		useXvfb: false,
	});
	assert.equal(call.file, 'C:\\1cv8\\bin\\1cv8c.exe');
	assert.deepEqual(call.args, [
		'ENTERPRISE',
		'/S',
		'127.0.0.1\\DemoDev',
		'/N',
		'Tester',
		'/P',
		'secret',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		'/C',
		'RunUnitTests=C:\\tmp\\yaxunit-config.json',
		'/Out',
		'C:\\tmp\\out.log',
		'/Custom',
		'a b',
	]);

	const xvfbCall = buildYaxunitDirectProgramCall({
		platformBin: '/opt/1cv8/1cv8c',
		connectionString: 'File="/tmp/base";',
		configPath: '/tmp/cfg.json',
		ordinaryApp: true,
		useXvfb: true,
	});
	assert.equal(xvfbCall.file, 'xvfb-run');
	assert.equal(xvfbCall.args[0], '-a');
	assert.equal(xvfbCall.args[1], '/opt/1cv8/1cv8c');
	assert.ok(xvfbCall.args.includes('/RunModeOrdinaryApplication'));

	assert.throws(
		() =>
			buildYaxunitDirectProgramCall({
				platformBin: '1cv8c',
				connectionString: 'Srvr="127.0.0.1";Ref="DEMO-STR";',
				configPath: 'cfg.json',
			}),
		/сервисную базу|\*-STR/i
	);
	assert.throws(
		() =>
			buildYaxunitDirectProgramCall({
				platformBin: '1cv8c',
				connectionString: 'Srvr="127.0.0.1";Ref="PROD_ERP";',
				configPath: 'cfg.json',
				protectedPatterns: ['PROD_*'],
			}),
		/PROTECTED_IB_PATTERNS/
	);
	assert.throws(
		() =>
			buildYaxunitDirectProgramCall({
				platformBin: '1cv8c',
				connectionString: 'Srvr="127.0.0.1";Ref="OTHER_DEV";',
				configPath: 'cfg.json',
				allowedDbs: ['127.0.0.1\\DemoDev'],
			}),
		/RUNTIME_1C_ALLOWED_DBS/
	);
	assert.doesNotThrow(() =>
		buildYaxunitDirectProgramCall({
			platformBin: '1cv8c',
			connectionString: 'Srvr="127.0.0.1";Ref="DemoDev";',
			configPath: 'cfg.json',
			allowedDbs: ['127.0.0.1\\DemoDev'],
		})
	);
});

test('resolveDirectPlatformBinary и readYaxunitExitCode', async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-yaxbin-'));
	try {
		const binName = process.platform === 'win32' ? '1cv8c.exe' : '1cv8c';
		const binPath = path.join(tmpDir, binName);
		await fs.writeFile(binPath, 'dummy', 'utf8');

		assert.equal(resolveDirectPlatformBinary([], '1cv8c', tmpDir), binPath);
		assert.equal(resolveDirectPlatformBinary([], '1cv8c', binPath), binPath);

		const exitPath = path.join(tmpDir, 'exit.txt');
		await fs.writeFile(exitPath, '\uFEFF0\r\n', 'utf8');
		assert.equal(await readYaxunitExitCode(exitPath), 0);

		await fs.writeFile(exitPath, '2', 'utf8');
		assert.equal(await readYaxunitExitCode(exitPath), 2);
		assert.equal(await readYaxunitExitCode(path.join(tmpDir, 'missing.txt')), undefined);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
