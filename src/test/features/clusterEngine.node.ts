import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	applyBatchClusterBindings,
	applyBatchInfobaseBindings,
	buildBindingCandidates,
	extractEnvInfobaseCredentialCandidate,
	isInfobaseRejection,
	resolveInfobaseSetId,
} from '../../features/clusters/engine/clusterCredentialsCore';
import {
	ClusterSnapshotCache,
	clustersCacheKey,
	infobaseRecordCacheKey,
	infobasesCacheKey,
} from '../../features/clusters/engine/clusterSnapshotCache';
import {
	FastRacTransport,
	mapParallel,
	parseTargetAddress,
	type FastRacExecuteRequest,
	type TransportRacResult,
} from '../../features/clusters/engine/clusterTransport';
import {
	RacClient,
	buildClusterListArgs,
	parseRacRecords,
} from '../../features/clusters/engine/racProtocol';
import {
	RacRuntimeCache,
	selectFallbackRacVersions,
} from '../../features/clusters/engine/racRuntimeCache';
import type {
	ClusterConnection,
	ClusterInfo,
	InfobaseInfo,
} from '../../features/clusters/engine/clusterDomainModel';
import type {
	ClusterBinding,
	CredentialSet,
	InfobaseBinding,
} from '../../features/clusters/engine/clusterCredentialsCore';
import type { InfobaseEntry } from '../../shared/runtime/platformLocator';

function makeRuntimeCache(versions: readonly string[]): RacRuntimeCache {
	return new RacRuntimeCache({
		resolveBinary: (_roots, tool, reqVer) => {
			const picked = reqVer && versions.includes(reqVer) ? reqVer : versions[0];
			return picked ? `C:\\1cv8\\${picked}\\bin\\${tool}.exe` : undefined;
		},
		listVersions: () => [...versions],
	});
}

test('parseTargetAddress: корректно разбирает IPv4, hostname и IPv6 с портом и без', () => {
	assert.deepEqual(parseTargetAddress('127.0.0.1:1545'), { host: '127.0.0.1', port: 1545 });
	assert.deepEqual(parseTargetAddress('srv-1c'), { host: 'srv-1c', port: 1545 });
	assert.deepEqual(parseTargetAddress('[::1]:1645'), { host: '::1', port: 1645 });
	assert.equal(parseTargetAddress('--cluster=abc'), undefined);
	assert.equal(parseTargetAddress(''), undefined);
});

test('mapParallel: ограничивает параллелизм и сохраняет порядок результатов', async () => {
	let active = 0;
	let peak = 0;
	const items = [10, 20, 30, 40, 50, 60];
	const results = await mapParallel(items, 2, async (item) => {
		active += 1;
		peak = Math.max(peak, active);
		await new Promise((r) => setTimeout(r, 15));
		active -= 1;
		return item * 2;
	});
	assert.deepEqual(results, [20, 40, 60, 80, 100, 120]);
	assert.ok(peak <= 2, `ожидался параллелизм <= 2, фактически ${peak}`);
});

test('FastRacTransport: быстрый отказ TCP pre-flight, negative health cache и сброс', async () => {
	let nowMs = 1_000;
	let probeCalls = 0;
	let execCalls = 0;
	let reachable = false;

	const transport = new FastRacTransport({
		now: () => nowMs,
		negativeHealthTtlMs: 5_000,
		runtimeCache: makeRuntimeCache(['8.5.1.1529']),
		probePort: async () => {
			probeCalls += 1;
			return reachable;
		},
	});

	const runOnce = (bypassHealthCache?: boolean): Promise<TransportRacResult> =>
		transport.run({
			args: ['127.0.0.1:1545', 'cluster', 'list'],
			roots: ['C:\\1cv8'],
			timeoutMs: 1_000,
			bypassHealthCache,
			execute: async () => {
				execCalls += 1;
				return { ok: true, records: [{ cluster: 'c1' }], stdout: '' };
			},
		});

	const r1 = await runOnce();
	assert.equal(r1.ok, false);
	assert.equal(r1.failure.kind, 'connection');
	assert.equal(probeCalls, 1);
	assert.equal(execCalls, 0, 'при закрытом TCP-порте rac.exe не должен запускаться');
	assert.equal(transport.isMarkedUnreachable('127.0.0.1', 1545), true);

	// Повторный вызов в пределах TTL мгновенно получает отказ из negative health cache
	const r2 = await runOnce();
	assert.equal(r2.ok, false);
	assert.equal(probeCalls, 1);
	assert.equal(execCalls, 0);

	// После invalidateHostHealth / bypassHealthCache сервер снова опрашивается
	reachable = true;
	transport.invalidateHostHealth('localhost', 1545);
	assert.equal(transport.isMarkedUnreachable('127.0.0.1', 1545), false);
	const r3 = await runOnce();
	assert.equal(r3.ok, true);
	assert.equal(probeCalls, 2);
	assert.equal(execCalls, 1);

	// Проверка истечения TTL
	reachable = false;
	nowMs += 6_000;
	const r4 = await runOnce(true);
	assert.equal(r4.ok, false);
	nowMs += 6_000;
	assert.equal(transport.isMarkedUnreachable('127.0.0.1', 1545), false);
});

test('FastRacTransport: singleflight-дедупликация одновременных одинаковых запросов', async () => {
	let execCalls = 0;
	const transport = new FastRacTransport({
		runtimeCache: makeRuntimeCache(['8.5.1.1529']),
		probePort: async () => true,
	});

	const execute = async (): Promise<TransportRacResult> => {
		execCalls += 1;
		await new Promise((r) => setTimeout(r, 25));
		return { ok: true, records: [{ cluster: 'c1' }], stdout: '' };
	};

	const [a, b, c] = await Promise.all([
		transport.run({ args: ['127.0.0.1:1545', 'cluster', 'list'], roots: ['C:\\1cv8'], timeoutMs: 1_000, execute }),
		transport.run({ args: ['127.0.0.1:1545', 'cluster', 'list'], roots: ['C:\\1cv8'], timeoutMs: 1_000, execute }),
		transport.run({ args: ['127.0.0.1:1545', 'cluster', 'list'], roots: ['C:\\1cv8'], timeoutMs: 1_000, execute }),
	]);
	assert.equal(a.ok && b.ok && c.ok, true);
	assert.equal(execCalls, 1, 'три одинаковых параллельных вызова должны объединиться в один');
});

test('FastRacTransport: автопереключение версии rac при version mismatch (8.5.1 → 8.3.27) и кэширование', async () => {
	const runtimeCache = makeRuntimeCache(['8.5.1.1529', '8.3.27.2214']);
	const calls: FastRacExecuteRequest[] = [];
	const transport = new FastRacTransport({
		runtimeCache,
		probePort: async () => true,
	});

	const execute = async (req: FastRacExecuteRequest): Promise<TransportRacResult> => {
		calls.push(req);
		if (req.args.includes('version')) {
			return { ok: true, records: [], stdout: '8.3.27.2214\r\n' };
		}
		if (req.binary.includes('8.5.1.1529')) {
			return { ok: false, failure: { kind: 'version', message: 'version mismatch' } };
		}
		return { ok: true, records: [{ cluster: 'c-old' }], stdout: '' };
	};

	const r1 = await transport.run({
		args: ['srv-1c.example.local:1545', 'cluster', 'list'],
		roots: ['C:\\1cv8'],
		timeoutMs: 1_000,
		execute,
	});
	assert.equal(r1.ok, true);
	assert.equal(runtimeCache.getResolvedVersion('srv-1c.example.local:1545'), '8.3.27.2214');

	// Следующий запрос сразу стартует с 8.3.27.2214 без повторного промаха
	const beforeSecond = calls.length;
	const r2 = await transport.run({
		args: ['srv-1c.example.local:1545', 'cluster', 'list'],
		roots: ['C:\\1cv8'],
		timeoutMs: 1_000,
		execute,
	});
	assert.equal(r2.ok, true);
	assert.equal(calls.length - beforeSecond, 1);
	assert.ok(calls[beforeSecond].binary.includes('8.3.27.2214'));
});

test('selectFallbackRacVersions: приоритет совпадения мажор.минор.релиз и исключение отказавшей версии', () => {
	assert.deepEqual(
		selectFallbackRacVersions(['8.5.1.1529', '8.3.27.2214', '8.3.27.1936', '8.3.25.1394'], '8.5.1.1529', '8.3.27.1936'),
		['8.3.27.1936', '8.3.27.2214', '8.3.25.1394']
	);
});

test('ClusterSnapshotCache: TTL, stale, точечная инвалидация и listCachedTopology', () => {
	let nowMs = 1_000;
	const cache = new ClusterSnapshotCache({ now: () => nowMs });

	const cluster1: ClusterInfo = { id: 'cl1', name: 'Кластер 1', host: 'srv1', port: '1541', record: {} };
	const ib1: InfobaseInfo = { id: 'ib1', name: 'DEMOAI27', descr: '', record: {} };
	const ib2: InfobaseInfo = { id: 'ib2', name: 'ERP', descr: '', record: {} };

	cache.set(clustersCacheKey('c1'), { ok: true, value: [cluster1] }, 60_000);
	cache.set(infobasesCacheKey('c1', 'cl1'), { ok: true, value: [ib1, ib2] }, 60_000);
	cache.set(infobaseRecordCacheKey('c1', 'cl1', 'ib1'), { ok: true, value: { name: 'DEMOAI27' } }, 5_000);
	cache.set(infobaseRecordCacheKey('c1', 'cl1', 'ib2'), { ok: true, value: { name: 'ERP' } }, 5_000);
	cache.set(clustersCacheKey('c2'), { ok: true, value: [] }, 60_000);
	cache.recordTopologyClusters('c1', [cluster1]);
	cache.recordTopologyInfobases('c1', 'cl1', [ib1, ib2]);

	assert.equal(cache.get(infobaseRecordCacheKey('c1', 'cl1', 'ib1'))?.stale, false);
	nowMs += 6_000;
	assert.equal(cache.get(infobaseRecordCacheKey('c1', 'cl1', 'ib1'))?.stale, true);
	assert.equal(cache.get(clustersCacheKey('c1'))?.stale, false);

	const topo = cache.listCachedTopology(['c1']);
	assert.equal(topo.clustersByConnection.c1.length, 1);
	assert.equal(topo.infobasesByCluster['c1::cl1'].length, 2);

	// Точечная инвалидация ИБ не трогает карточку другой ИБ и другое подключение
	cache.invalidateInfobase('c1', 'cl1', 'ib1');
	assert.equal(cache.get(infobaseRecordCacheKey('c1', 'cl1', 'ib1')), undefined);
	assert.ok(cache.get(infobaseRecordCacheKey('c1', 'cl1', 'ib2')));
	assert.ok(cache.get(clustersCacheKey('c2')));

	// Инвалидация подключения очищает и топологию
	cache.invalidateConnection('c1');
	assert.deepEqual(cache.listCachedTopology(['c1']), {
		clustersByConnection: {},
		infobasesByCluster: {},
	});
	assert.ok(cache.get(clustersCacheKey('c2')));
});

test('clusterCredentialsCore: каскадный приоритет, батч-привязки, кандидаты с v8i и isInfobaseRejection', () => {
	const sets: CredentialSet[] = [
		{ id: 's-conn', name: 'ConnDefault', user: 'u1', kind: 'infobase' },
		{ id: 's-cluster', name: 'ClusterDefault', user: 'u2', kind: 'infobase' },
		{ id: 's-explicit', name: 'Explicit', user: 'u3', kind: 'infobase' },
		{ id: 's-cl-admin', name: 'ClAdmin', user: 'ca', kind: 'cluster' },
	];
	const bindings: InfobaseBinding[] = [
		{ connectionId: 'c1', clusterId: 'cl1', infobaseId: 'ib1', setId: 's-explicit', connectionName: 'Local', infobaseName: 'DEMOAI27' },
	];
	const defaultBindings = [
		{ connectionId: 'c1', setId: 's-conn' },
		{ connectionId: 'c1', clusterId: 'cl1', setId: 's-cluster' },
	];
	const clusterBindings: ClusterBinding[] = [
		{ connectionId: 'c1', clusterId: 'cl1', setId: 's-cl-admin', connectionName: 'Local', clusterName: 'Main' },
	];

	assert.deepEqual(
		resolveInfobaseSetId('c1', 'cl1', 'ib1', { bindings, defaultBindings, sets }),
		{ setId: 's-explicit', source: 'explicit' }
	);
	assert.deepEqual(
		resolveInfobaseSetId('c1', 'cl1', 'ib2', { bindings, defaultBindings, sets }),
		{ setId: 's-cluster', source: 'clusterDefault' }
	);
	assert.deepEqual(
		resolveInfobaseSetId('c1', 'cl2', 'ib3', { bindings, defaultBindings, sets }),
		{ setId: 's-conn', source: 'connectionDefault' }
	);

	// Батч-обновление перезаписывает конфликтующую ИБ и снимает снятые галочки у текущего набора
	const nextIb = applyBatchInfobaseBindings(bindings, 's-conn', [
		{ connectionId: 'c1', clusterId: 'cl1', infobaseId: 'ib1', connectionName: 'Local', infobaseName: 'DEMOAI27' },
		{ connectionId: 'c1', clusterId: 'cl1', infobaseId: 'ib2', connectionName: 'Local', infobaseName: 'ERP' },
	]);
	assert.equal(nextIb.length, 2);
	assert.ok(nextIb.every((b) => b.setId === 's-conn'));

	const nextCl = applyBatchClusterBindings(clusterBindings, 's-cl-admin', []);
	assert.equal(nextCl.length, 0);

	// Кандидаты Binding Drawer 2.0 + подсказки из ibases.v8i (localhost ↔ 127.0.0.1)
	const connections: ClusterConnection[] = [
		{ id: 'c1', name: 'Local', host: 'localhost', port: 1545 },
	];
	const v8i: InfobaseEntry[] = [
		{ name: 'DEMOAI27', connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";', folder: '/', orderInList: 0, orderInTree: 0 },
		{ name: 'FileDb', connect: 'File="C:\\tmp\\db";', folder: '/', orderInList: 0, orderInTree: 0 },
	];
	const groups = buildBindingCandidates({
		connections,
		cachedClustersByConn: { c1: [{ id: 'cl1', name: 'Main', host: 'srv', port: '1541', record: {} }] },
		cachedInfobasesByCluster: { 'c1::cl1': [{ id: 'ib1', name: 'DEMOAI27', descr: 'Dev', record: {} }] },
		v8iEntries: v8i,
		existingBindings: bindings,
		clusterBindings,
		defaultBindings,
		sets,
	});
	assert.equal(groups.length, 1);
	assert.deepEqual(groups[0].v8iHints, ['DEMOAI27']);
	assert.equal(groups[0].clusters[0].infobases[0].boundSource, 'explicit');

	// isInfobaseRejection отличает отказ ИБ от отказа кластера/агента
	assert.equal(isInfobaseRejection({ kind: 'auth', role: 'infobase', message: 'bad' }), true);
	assert.equal(isInfobaseRejection({ kind: 'auth', message: 'bad' }), true);
	assert.equal(isInfobaseRejection({ kind: 'auth', role: 'cluster', message: 'bad' }), false);
	assert.equal(isInfobaseRejection({ kind: 'auth', role: 'agent', message: 'bad' }), false);
	assert.equal(isInfobaseRejection({ kind: 'connection', message: 'down' }), false);
});

test('extractEnvInfobaseCredentialCandidate: читает DEV_IB_* и строго блокирует DEMOAI27-STR', () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-cluster-env-'));
	try {
		// Безопасная база разработки
		fs.writeFileSync(
			path.join(tmpDir, '.env'),
			[
				'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
				'DEV_IB_USER=admin',
				'DEV_IB_PASSWORD=secret',
			].join('\n'),
			'utf8'
		);
		const safe = extractEnvInfobaseCredentialCandidate(tmpDir, {});
		assert.ok(safe);
		assert.equal(safe.name, 'DEMOAI27_admin');
		assert.equal(safe.user, 'admin');
		assert.equal(safe.serverHost, '127.0.0.1');
		assert.equal(safe.infobaseRef, 'DEMOAI27');

		// Запрещённая сервисная база DEMOAI27-STR должна быть отброшена
		fs.writeFileSync(
			path.join(tmpDir, '.env'),
			[
				'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
				'DEV_IB_USER=sync',
				'DEV_IB_PASSWORD=secret',
			].join('\n'),
			'utf8'
		);
		const blocked = extractEnvInfobaseCredentialCandidate(tmpDir, {});
		assert.equal(blocked, undefined);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('RacClient: работает в чистом Node с 0 аргументов и модули engine/ не имеют top-level vscode импортов', async () => {
	const client = new RacClient({
		probePort: async () => false,
		runtimeCache: makeRuntimeCache(['8.5.1.1529']),
	});
	const res = await client.run(buildClusterListArgs({ address: '127.0.0.1:1545' }));
	assert.equal(res.ok, false);
	if (!res.ok) {
		assert.equal(res.failure.kind, 'connection');
	}
	assert.deepEqual(parseRacRecords('cluster : c1\nname : Main\n'), [{ cluster: 'c1', name: 'Main' }]);

	const engineDir = path.resolve(__dirname, '../../../src/features/clusters/engine');
	const engineFiles = fs.readdirSync(engineDir).filter((name) => name.endsWith('.ts'));
	assert.ok(engineFiles.length >= 9);
	for (const file of engineFiles) {
		const content = fs.readFileSync(path.join(engineDir, file), 'utf8');
		assert.equal(
			/^\s*import\s+[^;]*['"]vscode['"]/m.test(content),
			false,
			`engine/${file} не должен содержать top-level импорт vscode`
		);
	}
});
