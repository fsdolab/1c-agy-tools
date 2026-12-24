/**
 * Процесс ibsrv, который держит каталог данных сервера.
 * Запуск: npm run test:node
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	buildServerUrls,
	createInitialIbsrvFsmSnapshot,
	DATA_LOCK_FILE,
	findDataDirHolder,
	fsmOwnerRoot,
	isIbsrvCommandFor,
	parseLockPid,
	transitionIbsrvFsm,
} from '../../features/launch/ibsrvCore';

/** Pid, которого не бывает: больше предела pid в Linux и macOS. */
const MISSING_PID = 2_147_483_646;

describe('parseLockPid', () => {
	test('pid читается с переводом строки и BOM', () => {
		assert.equal(parseLockPid('75466'), 75466);
		assert.equal(parseLockPid('75466\n'), 75466);
		assert.equal(parseLockPid('\uFEFF75466\r\n'), 75466);
	});

	test('не pid: пусто, текст, ноль, знак, несколько чисел', () => {
		for (const text of ['', '  ', 'pid', '0', '-75466', '+75466', '75466 75467', '7.5']) {
			assert.equal(parseLockPid(text), undefined, JSON.stringify(text));
		}
	});
});

describe('isIbsrvCommandFor', () => {
	const DATA = '/Users/dev/проект/build/ibsrv';

	test('ibsrv, запущенный расширением для этого каталога данных', () => {
		const command = `/opt/1cv8/8.3.27.2074/ibsrv --data=${DATA} --config=${DATA}/publication.yaml`;
		assert.equal(isIbsrvCommandFor(command, DATA), true);
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/8.3.27.2074/ibsrv --data=${DATA}`, DATA), true);
	});

	test('пробелы в пути программы и каталога данных', () => {
		const data = '/Users/dev/Мой проект/build/ibsrv';
		const command = `/Applications/1C Enterprise/8.3.27.2074/ibsrv --data=${data} --config=${data}/publication.yaml`;
		assert.equal(isIbsrvCommandFor(command, data), true);
	});

	test('ibsrv.exe на Windows', () => {
		const data = 'C:\\proj\\build\\ibsrv';
		const command = `C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ibsrv.exe --data=${data} --config=${data}\\publication.yaml`;
		assert.equal(isIbsrvCommandFor(command, data), true);
		const quoted = `"C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ibsrv.exe" --data=${data}`;
		assert.equal(isIbsrvCommandFor(quoted, data), true);
	});

	test('ibsrv.exe на Windows с пробелами в каталоге данных (кавычки CreateProcess / Win32_Process)', () => {
		const data = 'C:\\Мои проекты\\build\\ibsrv';
		const winSpawned = `"C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ibsrv.exe" "--data=${data}" "--config=${data}\\publication.yaml"`;
		assert.equal(isIbsrvCommandFor(winSpawned, data), true);
		const quotedValue = `"C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ibsrv.exe" --data="${data}"`;
		assert.equal(isIbsrvCommandFor(quotedValue, data), true);
		const spaceSeparated = `"C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ibsrv.exe" --data "${data}"`;
		assert.equal(isIbsrvCommandFor(spaceSeparated, data), true);
	});

	test('другой каталог данных не совпадает, даже если начинается так же', () => {
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/ibsrv --data=${DATA}2 --config=x`, DATA), false);
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/ibsrv --data=${DATA}`, `${DATA}/sub`), false);
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/ibsrv --config=${DATA}/publication.yaml`, DATA), false);
	});

	test('не ibsrv: каталог данных в аргументах другой программы не считается', () => {
		assert.equal(isIbsrvCommandFor(`/usr/bin/node -e setInterval(()=>{},1000) --data=${DATA}`, DATA), false);
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/ibsrv-tool --data=${DATA}`, DATA), false);
		assert.equal(isIbsrvCommandFor(`/opt/1cv8/8.3.27.2074/1cv8 --data=${DATA}`, DATA), false);
	});
});

describe('findDataDirHolder', () => {
	let root: string;
	let dataDir: string;
	const children: ChildProcess[] = [];

	before(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'ibsrv-lock-'));
		dataDir = path.join(root, 'build', 'ibsrv');
		fs.mkdirSync(dataDir, { recursive: true });
		// Сценарий называется ibsrv: так командная строка процесса похожа на настоящий сервер
		fs.mkdirSync(path.join(root, 'bin'));
		fs.writeFileSync(path.join(root, 'bin', 'ibsrv'), "setInterval(() => {}, 1000);\nconsole.log('ready');\n");
	});

	after(async () => {
		for (const child of children) {
			if (child.exitCode === null && child.signalCode === null) {
				const exit = new Promise((resolve) => child.once('exit', resolve));
				child.kill('SIGKILL');
				await exit;
			}
		}
		fs.rmSync(root, { recursive: true, force: true });
	});

	/** Запускает процесс и ждёт, пока он стартует: до этого его командная строка ещё не его. */
	async function startProcess(args: string[]): Promise<number> {
		const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
		children.push(child);
		await new Promise<void>((resolve, reject) => {
			child.stdout?.on('data', (chunk: Buffer) => {
				if (chunk.toString('utf8').includes('ready')) {
					resolve();
				}
			});
			child.once('exit', () => reject(new Error('процесс вышел до готовности')));
		});
		return child.pid as number;
	}

	function writeLock(content: string): void {
		fs.writeFileSync(path.join(dataDir, DATA_LOCK_FILE), content);
	}

	test('без lock.pid каталог свободен', async () => {
		fs.rmSync(path.join(dataDir, DATA_LOCK_FILE), { force: true });
		assert.equal(await findDataDirHolder(dataDir), undefined);
	});

	test('процесса из lock.pid уже нет', async () => {
		writeLock(String(MISSING_PID));
		assert.equal(await findDataDirHolder(dataDir), undefined);
	});

	test('lock.pid с pid самого расширения не считается', async () => {
		writeLock(String(process.pid));
		assert.equal(await findDataDirHolder(dataDir), undefined);
	});

	test('живой ibsrv с этим каталогом данных держит каталог', async () => {
		const pid = await startProcess([path.join(root, 'bin', 'ibsrv'), `--data=${dataDir}`, `--config=${dataDir}/publication.yaml`]);
		writeLock(`${pid}\n`);

		assert.equal(await findDataDirHolder(dataDir), pid);
	});

	test('живой ibsrv с другим каталогом данных каталог не держит', async () => {
		const pid = await startProcess([path.join(root, 'bin', 'ibsrv'), `--data=${path.join(root, 'другой')}`]);
		writeLock(String(pid));

		assert.equal(await findDataDirHolder(dataDir), undefined);
	});

	test('pid из lock.pid достался другой программе', async () => {
		const pid = await startProcess(['-e', "setInterval(() => {}, 1000); console.log('ready');", '--', `--data=${dataDir}`]);
		writeLock(String(pid));

		assert.equal(await findDataDirHolder(dataDir), undefined);
	});
});

describe('transitionIbsrvFsm', () => {
	const urls = buildServerUrls('localhost', 8314, 'ib');
	const activeConfig = { host: 'localhost', port: 8314, base: 'ib' };

	test('полный жизненный цикл: stopped → starting → running → stopping → stopped', () => {
		const initial = createInitialIbsrvFsmSnapshot();
		assert.equal(initial.phase, 'stopped');
		assert.equal(initial.state, 'stopped');
		assert.equal(fsmOwnerRoot(initial), undefined);

		const starting = transitionIbsrvFsm(initial, {
			type: 'BEGIN_START',
			ownerRoot: 'C:\\proj',
			runningIbPath: 'C:\\proj\\build\\ib',
		});
		assert.equal(starting.phase, 'starting');
		assert.equal(starting.state, 'starting');
		assert.equal(fsmOwnerRoot(starting), 'C:\\proj');

		const loaded = transitionIbsrvFsm(starting, {
			type: 'CONFIG_LOADED',
			urls,
			activeConfig,
			activeODataPublished: true,
			debugPort: 1550,
		});
		assert.equal(loaded.phase, 'starting');
		assert.deepEqual(loaded.urls, urls);
		assert.deepEqual(loaded.activeConfig, activeConfig);
		assert.equal(loaded.activeODataPublished, true);
		assert.equal(loaded.debugPort, 1550);

		const running = transitionIbsrvFsm(loaded, { type: 'READY' });
		assert.equal(running.phase, 'running');
		assert.equal(running.state, 'running');
		assert.equal(fsmOwnerRoot(running), 'C:\\proj');

		const stopping = transitionIbsrvFsm(running, { type: 'BEGIN_STOP' });
		assert.equal(stopping.phase, 'stopping');
		assert.equal(stopping.state, 'stopped');
		assert.equal(fsmOwnerRoot(stopping), undefined);
		assert.equal(stopping.urls, undefined);

		const stopped = transitionIbsrvFsm(stopping, { type: 'STOP_COMPLETE' });
		assert.deepEqual(stopped, initial);
	});

	test('PROCESS_EXIT во время stopping чисто переводит в stopped (не зависает в stopping)', () => {
		let s = createInitialIbsrvFsmSnapshot();
		s = transitionIbsrvFsm(s, { type: 'BEGIN_START', ownerRoot: '/p', runningIbPath: '/p/ib' });
		s = transitionIbsrvFsm(s, {
			type: 'CONFIG_LOADED',
			urls,
			activeConfig,
			activeODataPublished: false,
		});
		s = transitionIbsrvFsm(s, { type: 'READY' });
		s = transitionIbsrvFsm(s, { type: 'BEGIN_STOP' });
		assert.equal(s.phase, 'stopping');

		const exited = transitionIbsrvFsm(s, { type: 'PROCESS_EXIT', code: 0, signal: 'SIGTERM' });
		assert.equal(exited.phase, 'stopped');
		assert.equal(exited.state, 'stopped');
		assert.equal(fsmOwnerRoot(exited), undefined);
		assert.equal(exited.activeConfig, undefined);
		assert.equal(exited.runningIbPath, undefined);
	});

	test('START_FAILED и PROCESS_EXIT при старте переводят в error и скрывают ownerRoot', () => {
		let s = createInitialIbsrvFsmSnapshot();
		s = transitionIbsrvFsm(s, { type: 'BEGIN_START', ownerRoot: '/p', runningIbPath: '/p/ib' });
		s = transitionIbsrvFsm(s, {
			type: 'CONFIG_LOADED',
			urls,
			activeConfig,
			activeODataPublished: true,
			debugPort: 1550,
		});

		const failed = transitionIbsrvFsm(s, { type: 'START_FAILED', error: 'port busy' });
		assert.equal(failed.phase, 'error');
		assert.equal(failed.state, 'error');
		assert.equal(fsmOwnerRoot(failed), undefined);
		assert.equal(failed.urls, undefined);
		assert.equal(failed.activeConfig, undefined);
		assert.equal(failed.debugPort, undefined);
		assert.equal(failed.lastError, 'port busy');

		const crashed = transitionIbsrvFsm(s, { type: 'PROCESS_EXIT', code: 1, error: 'crashed' });
		assert.equal(crashed.phase, 'error');
		assert.equal(crashed.state, 'error');
		assert.equal(fsmOwnerRoot(crashed), undefined);
		assert.equal(crashed.lastError, 'crashed');
	});

	test('аварийный PROCESS_EXIT при running переводит в stopped и очищает состояние', () => {
		let s = createInitialIbsrvFsmSnapshot();
		s = transitionIbsrvFsm(s, { type: 'BEGIN_START', ownerRoot: '/p', runningIbPath: '/p/ib' });
		s = transitionIbsrvFsm(s, { type: 'CONFIG_LOADED', urls, activeConfig, activeODataPublished: true });
		s = transitionIbsrvFsm(s, { type: 'READY' });

		const crashed = transitionIbsrvFsm(s, { type: 'PROCESS_EXIT', code: 254 });
		assert.equal(crashed.phase, 'stopped');
		assert.equal(crashed.state, 'stopped');
		assert.equal(crashed.urls, undefined);
		assert.equal(crashed.activeConfig, undefined);
		assert.equal(fsmOwnerRoot(crashed), undefined);
	});

	test('STOP_FAILED переводит stopping → error, а повторный BEGIN_START сбрасывает lastError', () => {
		let s = createInitialIbsrvFsmSnapshot();
		s = transitionIbsrvFsm(s, { type: 'BEGIN_START', ownerRoot: '/p1', runningIbPath: '/p1/ib' });
		s = transitionIbsrvFsm(s, { type: 'READY' });
		s = transitionIbsrvFsm(s, { type: 'BEGIN_STOP' });

		const stopFailed = transitionIbsrvFsm(s, { type: 'STOP_FAILED', error: 'still alive' });
		assert.equal(stopFailed.phase, 'error');
		assert.equal(stopFailed.state, 'error');
		assert.equal(fsmOwnerRoot(stopFailed), undefined);
		assert.equal(stopFailed.lastError, 'still alive');

		const restarted = transitionIbsrvFsm(stopFailed, {
			type: 'BEGIN_START',
			ownerRoot: '/p2',
			runningIbPath: '/p2/ib',
		});
		assert.equal(restarted.phase, 'starting');
		assert.equal(restarted.state, 'starting');
		assert.equal(restarted.ownerRoot, '/p2');
		assert.equal(restarted.lastError, undefined);
		assert.equal(restarted.urls, undefined);
		assert.equal(restarted.activeConfig, undefined);
		assert.equal(restarted.debugPort, undefined);
	});

	test('STOP_COMPLETE переводит из error/starting/stopping в stopped и идемпотентен в stopped', () => {
		const initial = createInitialIbsrvFsmSnapshot();
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'STOP_COMPLETE' }), initial);

		const starting = transitionIbsrvFsm(initial, { type: 'BEGIN_START', ownerRoot: '/p', runningIbPath: '/p/ib' });
		const stoppedFromStarting = transitionIbsrvFsm(starting, { type: 'STOP_COMPLETE' });
		assert.deepEqual(stoppedFromStarting, initial);
	});

	test('недопустимые переходы не меняют снимок', () => {
		const initial = createInitialIbsrvFsmSnapshot();
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'READY' }), initial);
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'BEGIN_STOP' }), initial);
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'START_FAILED', error: 'x' }), initial);
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'STOP_FAILED', error: 'x' }), initial);
		assert.strictEqual(transitionIbsrvFsm(initial, { type: 'CONFIG_LOADED', urls, activeConfig, activeODataPublished: true }), initial);

		const starting = transitionIbsrvFsm(initial, { type: 'BEGIN_START', ownerRoot: '/p', runningIbPath: '/p/ib' });
		assert.strictEqual(
			transitionIbsrvFsm(starting, { type: 'BEGIN_START', ownerRoot: '/other', runningIbPath: '/other/ib' }),
			starting
		);
	});
});
