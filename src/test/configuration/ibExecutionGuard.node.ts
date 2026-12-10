import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	acquireExclusiveLock,
	buildGetGenerationIdDesignerArgs,
	canonicalIbLockKey,
	generationTargetKey,
	parseConfigGenerationId,
	readIbGenerationState,
	resolveIbLockPath,
	writeIbGenerationState,
} from '../../features/configuration/ibExecutionGuard';

test('canonicalIbLockKey: нормализует регистр, слеши и разные формы строки подключения одинаково', () => {
	const k1 = canonicalIbLockKey('Srvr="127.0.0.1";Ref="DemoDev";');
	const k2 = canonicalIbLockKey('/S 127.0.0.1\\demodev');
	const k3 = canonicalIbLockKey('127.0.0.1/DemoDev/');
	assert.equal(k1.length, 16);
	assert.match(k1, /^[0-9a-f]{16}$/);
	assert.equal(k1, k2);
	assert.equal(k2, k3);

	const f1 = canonicalIbLockKey('File="C:\\Bases\\MyDev\\";');
	const f2 = canonicalIbLockKey('/F c:/bases/mydev');
	assert.equal(f1, f2);
	assert.notEqual(k1, f1);

	const lockPath = resolveIbLockPath('D:\\proj', 'Srvr="127.0.0.1";Ref="DemoDev";');
	assert.ok(lockPath.endsWith(path.join('.1cpt', 'locks', `ib-${k1}.lock.json`)));
});

test('acquireExclusiveLock: предотвращает гонку, восстанавливает stale-lock и освобождает только владелец', async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-lock-'));
	try {
		const lockPath = resolveIbLockPath(tmpDir, 'Srvr="127.0.0.1";Ref="DemoDev";');
		const handle = await acquireExclusiveLock(lockPath, {
			operation: 'testOp',
			targetLabel: 'DemoDev',
		});

		await assert.rejects(
			() => acquireExclusiveLock(lockPath, { operation: 'otherOp', targetLabel: 'DemoDev' }),
			/занята операцией «testOp»/
		);

		await handle.release();

		// Эмулируем умерший локальный процесс (stale lock)
		await fs.mkdir(path.dirname(lockPath), { recursive: true });
		await fs.writeFile(
			lockPath,
			JSON.stringify({
				pid: 999999999,
				host: os.hostname(),
				startedAt: new Date(0).toISOString(),
				operation: 'crashedOp',
				targetLabel: 'DemoDev',
			}),
			'utf8'
		);

		const recovered = await acquireExclusiveLock(lockPath, {
			operation: 'recoveredOp',
			targetLabel: 'DemoDev',
		});
		assert.equal(recovered.payload.operation, 'recoveredOp');
		await recovered.release();
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});

test('GetConfigGenerationID и атомарное сохранение ib-state', async () => {
	const args = buildGetGenerationIdDesignerArgs({
		connectionString: 'Srvr="127.0.0.1";Ref="DemoDev";',
		ibUser: 'Admin',
		ibPassword: 'pwd',
		extensionName: 'MyExt',
		outLogPath: 'C:\\Temp\\gen.log',
	});
	assert.deepEqual(args, [
		'DESIGNER',
		'/S',
		'127.0.0.1\\DemoDev',
		'/N',
		'Admin',
		'/P',
		'pwd',
		'/DisableStartupDialogs',
		'/DisableStartupMessages',
		'/DisableSplash',
		'/GetConfigGenerationID',
		'-Extension',
		'MyExt',
		'/Out',
		'C:\\Temp\\gen.log',
	]);

	const fakeGen = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
	assert.equal(parseConfigGenerationId(`Идентификатор поколения: ${fakeGen.toUpperCase()}\n`), fakeGen);
	assert.equal(parseConfigGenerationId('без хэша'), undefined);
	assert.equal(generationTargetKey(), 'cfg');
	assert.equal(generationTargetKey('MyExt'), 'ext:MyExt');

	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), '1c-agy-state-'));
	try {
		const ibKey = canonicalIbLockKey('File="C:\\DevBase";');
		const initial = await readIbGenerationState(tmpDir, ibKey);
		assert.deepEqual(initial, { version: 1, ibKey, targets: {} });

		await writeIbGenerationState(tmpDir, ibKey, 'cfg', {
			generationId: fakeGen,
			updatedAt: '2026-12-10T10:00:00.000Z',
			source: 'ide',
			filesCount: 3,
		});
		const saved = await readIbGenerationState(tmpDir, ibKey);
		assert.equal(saved.targets.cfg.generationId, fakeGen);
		assert.equal(saved.targets.cfg.source, 'ide');
		assert.equal(saved.targets.cfg.filesCount, 3);
	} finally {
		await fs.rm(tmpDir, { recursive: true, force: true });
	}
});
