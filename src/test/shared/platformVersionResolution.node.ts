import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
	computeFileSha256,
	stripCrossOriginAuthHeaders,
} from '../../shared/runtime/componentDownloaderCore';
import {
	findEdtInstallations,
	findEdtInstallationsAsync,
	resetEdtLocatorCache,
} from '../../shared/runtime/edtInstallLocator';
import {
	listPlatformVersionsAsync,
	parseServerVersionMismatch,
	platformInstallRoots,
	readCestartDefaultVersion,
	readProjectPmfPlatformVersionInDir,
	readProjectPmfPlatformVersionInDirAsync,
	resetPlatformLocatorCache,
	resolveEffectivePlatformVersion,
} from '../../shared/runtime/platformLocator';
import { normalizeLinkEntry } from '../../shared/infobaseLinksContract';

describe('platformVersionResolution', () => {
	it('resolves effective platform version by strict priority chain', () => {
		assert.equal(
			resolveEffectivePlatformVersion({
				ibLaunchVersion: '8.3.27.2214',
				v8iVersion: '8.3.25.1374',
				settingVersion: '8.3.24.1667',
				projectPmfVersion: '8.3.23.1997',
				cestartDefaultVersion: '8.5.1.1529',
			}),
			'8.3.27.2214'
		);
		assert.equal(
			resolveEffectivePlatformVersion({
				ibLaunchVersion: '   ',
				v8iVersion: '8.3.25.1374',
				settingVersion: '8.3.24.1667',
				projectPmfVersion: '8.3.23.1997',
				cestartDefaultVersion: '8.5.1.1529',
			}),
			'8.3.25.1374'
		);
		assert.equal(
			resolveEffectivePlatformVersion({
				settingVersion: '8.3.24.1667',
				projectPmfVersion: '8.3.23.1997',
				cestartDefaultVersion: '8.5.1.1529',
			}),
			'8.3.24.1667'
		);
		assert.equal(
			resolveEffectivePlatformVersion({
				projectPmfVersion: '8.3.23.1997',
				cestartDefaultVersion: '8.5.1.1529',
			}),
			'8.3.23.1997'
		);
		assert.equal(
			resolveEffectivePlatformVersion({
				cestartDefaultVersion: '8.5.1.1529',
			}),
			'8.5.1.1529'
		);
		assert.equal(resolveEffectivePlatformVersion({}), undefined);
	});

	it('reads DefaultVersion from user 1cestart.cfg with precedence over global', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cestart-'));
		try {
			const globalCfgDir = path.join(tmp, 'ProgramData', '1C', '1CEStart');
			const userCfgDir = path.join(tmp, 'AppData', '1C', '1CEStart');
			fs.mkdirSync(globalCfgDir, { recursive: true });
			fs.mkdirSync(userCfgDir, { recursive: true });
			fs.writeFileSync(path.join(globalCfgDir, '1cestart.cfg'), 'DefaultVersion=8.5.1.1529\r\n', 'utf8');
			fs.writeFileSync(path.join(userCfgDir, '1cestart.cfg'), 'DefaultVersion=8.3.27.2214\r\n', 'utf8');

			const env: NodeJS.ProcessEnv = {
				ALLUSERSPROFILE: path.join(tmp, 'ProgramData'),
				APPDATA: path.join(tmp, 'AppData'),
			};
			assert.equal(readCestartDefaultVersion('win32', env, tmp), '8.3.27.2214');
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it('parses RU and EN server version mismatch messages', () => {
		const ru = parseServerVersionMismatch(
			'Несоответствие версий клиента и сервера 1С:Предприятия\nРазличаются версии клиента и сервера (8.5.1.1529 - 8.3.27.2214), клиентское приложение: Конфигуратор'
		);
		assert.deepEqual(ru, { clientVersion: '8.5.1.1529', serverVersion: '8.3.27.2214' });

		const en = parseServerVersionMismatch(
			'Client and server versions differ (8.5.1.1529 - 8.3.27.2214), client application: Designer'
		);
		assert.deepEqual(en, { clientVersion: '8.5.1.1529', serverVersion: '8.3.27.2214' });

		assert.equal(parseServerVersionMismatch('Проверка выполнена успешно'), undefined);
		assert.equal(parseServerVersionMismatch(''), undefined);
	});

	it('normalizes optional launch profile fields on InfobaseLinkEntry', () => {
		const entry = normalizeLinkEntry({
			id: 'link-1',
			name: 'DEMOAI27',
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			platformVersion: '8.3.27.2214',
			clientKind: 'thin',
			extraArgs: '/Lru',
		});
		assert.ok(entry);
		assert.equal(entry?.platformVersion, '8.3.27.2214');
		assert.equal(entry?.clientKind, 'thin');
		assert.equal(entry?.extraArgs, '/Lru');

		const fallback = normalizeLinkEntry({
			id: 'link-2',
			name: 'DEMOAI27',
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			clientKind: 'invalid' as unknown as 'auto',
		});
		assert.ok(fallback);
		assert.equal(fallback?.clientKind, undefined);
	});

	it('scans Scheme B cfg/* DT-INF/PROJECT.PMF both sync and async', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-scheme-b-pmf-'));
		try {
			const pmfDir = path.join(tmp, 'cfg', 'Конфигурация', 'DT-INF');
			fs.mkdirSync(pmfDir, { recursive: true });
			fs.writeFileSync(path.join(pmfDir, 'PROJECT.PMF'), 'Manifest-Version: 1.0\nRuntime-Version: 8.3.27.1936\n', 'utf8');

			assert.equal(readProjectPmfPlatformVersionInDir(tmp), '8.3.27.1936');
			assert.equal(await readProjectPmfPlatformVersionInDirAsync(tmp), '8.3.27.1936');
			assert.equal(await readProjectPmfPlatformVersionInDirAsync(undefined), undefined);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it('caches platformInstallRoots and listPlatformVersions with resetPlatformLocatorCache and override bypass', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-platform-cache-'));
		try {
			resetPlatformLocatorCache();
			const baseDefault = platformInstallRoots();
			assert.ok(baseDefault.length > 0);
			assert.deepEqual(platformInstallRoots({ configured: tmp }), [tmp]);

			const binName = process.platform === 'win32' ? 'ibsrv.exe' : 'ibsrv';
			const v1 = path.join(tmp, '8.3.27.1936', 'bin', binName);
			fs.mkdirSync(path.dirname(v1), { recursive: true });
			fs.writeFileSync(v1, '', 'utf8');

			assert.deepEqual(await listPlatformVersionsAsync(tmp, 'ibsrv'), ['8.3.27.1936']);
			const v2 = path.join(tmp, '8.5.1.1150', 'bin', binName);
			fs.mkdirSync(path.dirname(v2), { recursive: true });
			fs.writeFileSync(v2, '', 'utf8');
			// Within 30s TTL cache returns cached list until resetPlatformLocatorCache()
			assert.deepEqual(await listPlatformVersionsAsync(tmp, 'ibsrv'), ['8.3.27.1936']);
			resetPlatformLocatorCache();
			assert.deepEqual(await listPlatformVersionsAsync(tmp, 'ibsrv'), ['8.5.1.1150', '8.3.27.1936']);
		} finally {
			resetPlatformLocatorCache();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it('finds EDT installations asynchronously and respects 30s TTL cache and override bypass', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-edt-cache-'));
		try {
			resetEdtLocatorCache();
			const cliName = process.platform === 'win32' ? '1cedtcli.exe' : '1cedtcli';
			const edtDir1 = path.join(tmp, '1C_EDT 2025.2', '1cedt');
			fs.mkdirSync(edtDir1, { recursive: true });
			fs.writeFileSync(path.join(edtDir1, cliName), '', 'utf8');

			const first = await findEdtInstallationsAsync(tmp);
			assert.deepEqual(first.installations.map((i) => i.version), ['2025.2']);

			const edtDir2 = path.join(tmp, '1C_EDT 2026.2', '1cedt');
			fs.mkdirSync(edtDir2, { recursive: true });
			fs.writeFileSync(path.join(edtDir2, cliName), '', 'utf8');

			// Cached without override
			assert.deepEqual(findEdtInstallations(tmp).installations.map((i) => i.version), ['2025.2']);
			// Override bypasses cache
			assert.deepEqual(
				(await findEdtInstallationsAsync(tmp, { platform: process.platform })).installations.map((i) => i.version),
				['2026.2', '2025.2']
			);
			// Reset clears cache
			resetEdtLocatorCache();
			assert.deepEqual((await findEdtInstallationsAsync(tmp)).installations.map((i) => i.version), ['2026.2', '2025.2']);
		} finally {
			resetEdtLocatorCache();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it('strips Authorization and PRIVATE-TOKEN on cross-origin redirects and computes SHA-256', async () => {
		const headers = {
			Authorization: 'Bearer secret-token',
			'PRIVATE-TOKEN': 'glpat-secret',
			Accept: 'application/octet-stream',
		};
		const sameOrigin = stripCrossOriginAuthHeaders(
			headers,
			'https://api.github.com/repos/a/b/releases/assets/1',
			'https://api.github.com/repos/a/b/releases/assets/2'
		);
		assert.equal(sameOrigin.Authorization, 'Bearer secret-token');
		assert.equal(sameOrigin['PRIVATE-TOKEN'], 'glpat-secret');

		const crossOrigin = stripCrossOriginAuthHeaders(
			headers,
			'https://api.github.com/repos/a/b/releases/assets/1',
			'https://objects.githubusercontent.com/github-production-release-asset/123'
		);
		assert.equal(crossOrigin.Authorization, undefined);
		assert.equal(crossOrigin['PRIVATE-TOKEN'], undefined);
		assert.equal(crossOrigin.Accept, 'application/octet-stream');

		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sha-'));
		try {
			const file = path.join(tmp, 'sample.bin');
			const payload = Buffer.from('1c-agy-tools-sha256-payload');
			fs.writeFileSync(file, payload);
			const expected = crypto.createHash('sha256').update(payload).digest('hex');
			assert.equal(await computeFileSha256(file), expected);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
