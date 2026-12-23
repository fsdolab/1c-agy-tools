import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
	parseServerVersionMismatch,
	readCestartDefaultVersion,
	resolveEffectivePlatformVersion,
} from '../../shared/platformBinary';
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
});
