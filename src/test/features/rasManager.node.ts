import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildRasClusterArgs,
	extractServersFromInfobases,
	pidFilePathForPort,
	probeTcpPort,
	RasManager,
	type ManagedRasChild,
} from '../../features/clusters/rasManager';
import type { InfobaseEntry } from '../../shared/infobaseList';

class FakeRasChild extends EventEmitter implements ManagedRasChild {
	exitCode: number | null = null;
	killed = false;
	killCount = 0;

	constructor(readonly pid: number) {
		super();
	}

	kill(): boolean {
		this.killed = true;
		this.killCount += 1;
		this.exitCode = 0;
		this.emit('exit', 0);
		return true;
	}
}

test('probeTcpPort: определяет открытый и закрытый TCP-порт', async () => {
	const server = net.createServer();
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	const openPort = address.port;

	try {
		assert.equal(await probeTcpPort('127.0.0.1', openPort, 600), true);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}

	assert.equal(await probeTcpPort('127.0.0.1', openPort, 300), false);
});

test('extractServersFromInfobases и buildRasClusterArgs: извлекает серверы и собирает аргументы', () => {
	const entries: InfobaseEntry[] = [
		{ name: 'FileDb', connect: 'File="C:\\Bases\\FileDb";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'DEMOAI27', connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'ERP', connect: 'Srvr="srv-1c:1640";Ref="erp";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'ERP2', connect: 'Srvr="srv-1c:1640";Ref="erp2";', folder: '/', orderInList: 0, orderInTree: 0 },
	];

	const servers = extractServersFromInfobases(entries);
	assert.deepEqual(servers, [
		{ host: '127.0.0.1', ragentPort: 1540, rasPort: 1545, infobaseNames: ['DEMOAI27'] },
		{ host: 'srv-1c', ragentPort: 1640, rasPort: 1545, infobaseNames: ['ERP', 'ERP2'] },
	]);

	assert.deepEqual(buildRasClusterArgs({ rasPort: 1545, ragentHost: 'srv-1c', ragentPort: 1640 }), [
		'cluster',
		'--port=1545',
		'srv-1c:1640',
	]);
});

test('RasManager: подключается read-only к внешнему процессу и никогда не убивает чужой RAS', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-ras-ext-'));
	let spawned = false;
	const manager = new RasManager({
		pidBaseDir: tmpDir,
		probePort: async () => true,
		spawnProcess: () => {
			spawned = true;
			return new FakeRasChild(99999);
		},
		resolveRas: () => 'C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ras.exe',
	});

	try {
		const res = await manager.startLocalRas({
			ragentHost: '127.0.0.1',
			rasPort: 1545,
			platformRoots: [],
		});
		assert.equal(res.ok, true);
		assert.equal(res.status, 'external');
		assert.equal(res.reused, true);
		assert.equal(spawned, false, 'не должен запускать дублирующий ras');

		const stopRes = await manager.stopLocalRas(1545);
		assert.deepEqual(stopRes.stoppedPorts, []);
		assert.deepEqual(stopRes.skippedExternalPorts, [1545]);
		manager.dispose();
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('RasManager: запускает собственный RAS, пишет PID-файл и останавливает только свой процесс в dispose()', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-ras-own-'));
	let portListening = false;
	let fakeChild: FakeRasChild | undefined;
	const capturedArgs: string[][] = [];

	const manager = new RasManager({
		pidBaseDir: tmpDir,
		probePort: async () => portListening,
		isPidAlive: () => Boolean(fakeChild && !fakeChild.killed),
		spawnProcess: (_cmd, args) => {
			capturedArgs.push([...args]);
			portListening = true;
			fakeChild = new FakeRasChild(424242);
			return fakeChild;
		},
		resolveRas: () => 'C:\\Program Files\\1cv8\\8.3.27.1936\\bin\\ras.exe',
		startupPollAttempts: 3,
		startupPollIntervalMs: 5,
	});

	try {
		const startRes = await manager.startLocalRas({
			ragentHost: '127.0.0.1',
			ragentPort: 1540,
			rasPort: 1545,
			platformRoots: ['C:\\Program Files\\1cv8'],
		});
		assert.equal(startRes.ok, true);
		assert.equal(startRes.status, 'owned');
		assert.equal(startRes.pid, 424242);
		assert.deepEqual(capturedArgs[0], ['cluster', '--port=1545', '127.0.0.1:1540']);

		const pidFile = pidFilePathForPort(1545, tmpDir);
		assert.ok(fs.existsSync(pidFile), 'PID-файл создан');
		const pidData = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as { pid: number; port: number };
		assert.equal(pidData.pid, 424242);
		assert.equal(pidData.port, 1545);

		manager.dispose();
		assert.equal(fakeChild?.killCount, 1, 'собственный процесс остановлен при dispose()');
		assert.equal(fs.existsSync(pidFile), false, 'PID-файл удалён при dispose()');
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
