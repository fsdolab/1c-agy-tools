import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildRasClusterArgs,
	evaluateConnectionRasStatus,
	extractServersFromInfobases,
	findFreeLocalRasPort,
	inferRagentPort,
	isLikelyRagentPort,
	pidFilePathForPort,
	probeTcpPort,
	RasManager,
	resolveConnectionEndpoints,
	suggestRasPort,
	type ManagedRasChild,
} from '../../features/clusters/rasManager';
import type { InfobaseEntry } from '../../shared/runtime/platformLocator';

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
		{ name: 'DEMO85', connect: 'Srvr="127.0.0.1:2040";Ref="DEMO85";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'ERP', connect: 'Srvr="srv-1c:1640";Ref="erp";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'ERP2', connect: 'Srvr="srv-1c:1640";Ref="erp2";', folder: '/', orderInList: 0, orderInTree: 0 },
	];

	const servers = extractServersFromInfobases(entries);
	assert.deepEqual(servers, [
		{ host: '127.0.0.1', ragentPort: 1540, rasPort: 1545, infobaseNames: ['DEMOAI27'] },
		{ host: '127.0.0.1', ragentPort: 2040, rasPort: 2045, infobaseNames: ['DEMO85'] },
		{ host: 'srv-1c', ragentPort: 1640, rasPort: 1645, infobaseNames: ['ERP', 'ERP2'] },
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

test('хэлперы портов и маршрутизации: 8.3 (1545↔1540), 8.5 (2045↔2040), direct и localProxy', () => {
	assert.equal(suggestRasPort(1540), 1545);
	assert.equal(suggestRasPort(1640), 1645);
	assert.equal(suggestRasPort(2040), 2045);
	assert.equal(suggestRasPort(1234), 1545);

	assert.equal(inferRagentPort(1545), 1540);
	assert.equal(inferRagentPort(1645), 1640);
	assert.equal(inferRagentPort(2045), 2040);
	assert.equal(inferRagentPort(3000), 1540);

	assert.equal(isLikelyRagentPort(1540), true);
	assert.equal(isLikelyRagentPort(2040), true);
	assert.equal(isLikelyRagentPort(1545), false);
	assert.equal(isLikelyRagentPort(2045), false);

	assert.deepEqual(resolveConnectionEndpoints({ host: '127.0.0.1', port: 1545 }), {
		rasMode: 'direct',
		rasHost: '127.0.0.1',
		rasPort: 1545,
		ragentHost: '127.0.0.1',
		ragentPort: 1540,
		isLocalRas: true,
	});
	assert.deepEqual(resolveConnectionEndpoints({ host: 'localhost', port: 2045 }), {
		rasMode: 'direct',
		rasHost: 'localhost',
		rasPort: 2045,
		ragentHost: 'localhost',
		ragentPort: 2040,
		isLocalRas: true,
	});
	assert.deepEqual(resolveConnectionEndpoints({ host: 'srv-remote', port: 2045 }), {
		rasMode: 'direct',
		rasHost: 'srv-remote',
		rasPort: 2045,
		ragentHost: 'srv-remote',
		ragentPort: 2040,
		isLocalRas: false,
	});
	assert.deepEqual(
		resolveConnectionEndpoints({
			host: '127.0.0.1',
			port: 2046,
			rasMode: 'localProxy',
			ragentHost: 'srv-remote',
			ragentPort: 2040,
		}),
		{
			rasMode: 'localProxy',
			rasHost: '127.0.0.1',
			rasPort: 2046,
			ragentHost: 'srv-remote',
			ragentPort: 2040,
			isLocalRas: true,
		}
	);
});

test('findFreeLocalRasPort: пропускает занятые 1545 и 2045 и возвращает 2046', async () => {
	const busyTcp = new Set([1545, 2045]);
	const free = await findFreeLocalRasPort(
		2045,
		new Set([1545]),
		async (_host, port) => busyTcp.has(port)
	);
	assert.equal(free, 2046);
});

test('RasManager: параллельный запуск 8.3 (:1545), 8.5 (:2045) и прокси (:2046) + защита от конфликтов', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-ras-multi-'));
	const listeningPorts = new Set<number>([2050]); // имитация внешней службы на 2050
	const children = new Map<number, FakeRasChild>();
	const capturedCalls: Array<{ cmd: string; args: string[] }> = [];
	let nextPid = 1001;

	const manager = new RasManager({
		pidBaseDir: tmpDir,
		probePort: async (_host, port) => listeningPorts.has(port),
		isPidAlive: (pid) => [...children.values()].some((c) => c.pid === pid && !c.killed),
		spawnProcess: (cmd, args) => {
			capturedCalls.push({ cmd, args: [...args] });
			const portArg = args.find((a) => a.startsWith('--port='));
			const port = Number(portArg?.slice('--port='.length));
			listeningPorts.add(port);
			const child = new FakeRasChild(nextPid++);
			children.set(port, child);
			return child;
		},
		resolveRas: (_roots, ver) => `C:\\1cv8\\${ver ?? '8.3.27.2214'}\\bin\\ras.exe`,
		startupPollAttempts: 3,
		startupPollIntervalMs: 5,
	});

	try {
		const res83 = await manager.startLocalRas({
			ragentHost: '127.0.0.1',
			ragentPort: 1540,
			rasPort: 1545,
			platformRoots: [],
			requestedVersion: '8.3.27',
		});
		const res85 = await manager.startLocalRas({
			ragentHost: '127.0.0.1',
			ragentPort: 2040,
			rasPort: 2045,
			platformRoots: [],
			requestedVersion: '8.5.1',
		});
		const resProxy = await manager.startLocalRas({
			ragentHost: 'srv-remote',
			ragentPort: 2040,
			rasPort: 2046,
			platformRoots: [],
			requestedVersion: '8.3.27',
		});

		assert.equal(res83.ok, true);
		assert.equal(res85.ok, true);
		assert.equal(resProxy.ok, true);
		assert.deepEqual(
			manager.listOwned().map((o) => ({ port: o.port, target: `${o.ragentHost}:${o.ragentPort}` })),
			[
				{ port: 1545, target: '127.0.0.1:1540' },
				{ port: 2045, target: '127.0.0.1:2040' },
				{ port: 2046, target: 'srv-remote:2040' },
			]
		);

		// Конфликт с собственным управляемым RAS на 2045
		const conflictOwned = await manager.startLocalRas({
			ragentHost: 'srv-remote',
			ragentPort: 2040,
			rasPort: 2045,
			platformRoots: [],
		});
		assert.equal(conflictOwned.ok, false);
		assert.match(conflictOwned.message, /127\.0\.0\.1:2040/);

		// Конфликт с внешним процессом для удалённого ragent
		const conflictExt = await manager.startLocalRas({
			ragentHost: 'srv-remote',
			ragentPort: 2040,
			rasPort: 2050,
			platformRoots: [],
		});
		assert.equal(conflictExt.ok, false);
		assert.match(conflictExt.message, /внешним процессом/);

		// evaluateConnectionRasStatus корректно видит owned / conflict / external
		const evalOk = evaluateConnectionRasStatus(
			{ host: '127.0.0.1', port: 2046, rasMode: 'localProxy', ragentHost: 'srv-remote', ragentPort: 2040 },
			'owned',
			manager
		);
		assert.equal(evalOk.status, 'owned');
		assert.equal(evalOk.conflict, undefined);

		const evalConflict = evaluateConnectionRasStatus(
			{ host: '127.0.0.1', port: 2045, rasMode: 'localProxy', ragentHost: 'srv-remote', ragentPort: 2040 },
			'owned',
			manager
		);
		assert.equal(evalConflict.status, 'stopped');
		assert.ok(evalConflict.conflict);

		const evalExtConflict = evaluateConnectionRasStatus(
			{ host: '127.0.0.1', port: 2050, rasMode: 'localProxy', ragentHost: 'srv-remote', ragentPort: 2040 },
			'external',
			manager
		);
		assert.equal(evalExtConflict.status, 'stopped');
		assert.ok(evalExtConflict.conflict);

		manager.dispose();
		for (const child of children.values()) {
			assert.equal(child.killCount, 1);
		}
		assert.equal(fs.existsSync(pidFilePathForPort(1545, tmpDir)), false);
		assert.equal(fs.existsSync(pidFilePathForPort(2045, tmpDir)), false);
		assert.equal(fs.existsSync(pidFilePathForPort(2046, tmpDir)), false);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
