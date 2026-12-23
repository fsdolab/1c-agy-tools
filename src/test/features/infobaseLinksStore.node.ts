import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	assertSafeInfobaseOperation,
	deleteInfobasePassword,
	detectDevInfobaseFromEnv,
	getInfobasePassword,
	infobaseSecretKey,
	readInfobaseLinks,
	removeInfobaseLink,
	resolveInfobasePassword,
	setDefaultInfobaseLink,
	storeInfobasePassword,
	syncDevInfobaseFromEnv,
	togglePinnedInfobaseLink,
	upsertInfobaseLink,
	type SecretStorageLike,
} from '../../features/ibases/infobaseLinksStore';
import { infobaseLinksFilePath } from '../../shared/projectStateDir';

class MemorySecretStorage implements SecretStorageLike {
	private readonly map = new Map<string, string>();

	get(key: string): Thenable<string | undefined> {
		return Promise.resolve(this.map.get(key));
	}

	store(key: string, value: string): Thenable<void> {
		this.map.set(key, value);
		return Promise.resolve();
	}

	delete(key: string): Thenable<void> {
		this.map.delete(key);
		return Promise.resolve();
	}
}

async function withTempProject(fn: (root: string) => Promise<void>): Promise<void> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), '1c-iblinks-'));
	try {
		await fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

test('infobaseLinksStore: CRUD по .agt/infobase-links.json без утечки паролей', async () => {
	await withTempProject(async (root) => {
		const afterAdd = await upsertInfobaseLink(root, {
			name: 'DEMOAI27',
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			ibUser: 'Admin',
			isDefault: true,
			pinned: true,
			source: 'manual',
		});
		assert.equal(afterAdd.links.length, 1);
		assert.equal(afterAdd.defaultLinkId, afterAdd.links[0].id);

		const second = await upsertInfobaseLink(root, {
			name: 'Sandbox',
			connect: 'File="C:\\Bases\\Sandbox";',
			isDefault: true,
			pinned: false,
			source: 'wizard',
		});
		assert.equal(second.links.length, 2);
		assert.equal(second.defaultLinkId, second.links[1].id);
		assert.equal(second.links[0].isDefault, undefined);

		const firstId = second.links[0].id;
		const afterDefault = await setDefaultInfobaseLink(root, firstId);
		assert.equal(afterDefault.defaultLinkId, firstId);

		const afterUnpin = await togglePinnedInfobaseLink(root, firstId, false);
		assert.equal(afterUnpin.links[0].pinned, undefined);

		const rawDisk = fs.readFileSync(infobaseLinksFilePath(root), 'utf8');
		assert.ok(!rawDisk.includes('password'));

		const afterRemove = await removeInfobaseLink(root, firstId);
		assert.equal(afterRemove.links.length, 1);
		assert.equal((await readInfobaseLinks(root)).links.length, 1);
	});
});

test('infobaseLinksStore: автодетект DEV_IB_CONNECTION из .env и хранение пароля только в SecretStorage', async () => {
	await withTempProject(async (root) => {
		fs.writeFileSync(
			path.join(root, '.env'),
			[
				'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
				'DEV_IB_USER=DevUser',
				'DEV_IB_PASSWORD=SuperSecretPass123!',
				'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
			].join('\n'),
			'utf8'
		);

		const detected = detectDevInfobaseFromEnv(root, {});
		assert.ok(detected);
		assert.equal(detected.entry.name, 'DEMOAI27');
		assert.equal(detected.entry.ibUser, 'DevUser');
		assert.equal(detected.password, 'SuperSecretPass123!');

		const secrets = new MemorySecretStorage();
		const synced = await syncDevInfobaseFromEnv(root, secrets, {});
		assert.equal(synced.links.length, 1);
		assert.equal(synced.links[0].source, 'env');

		const diskJson = fs.readFileSync(infobaseLinksFilePath(root), 'utf8');
		assert.ok(!diskJson.includes('SuperSecretPass123!'), 'пароль не попал в JSON');

		const storedPwd = await resolveInfobasePassword(secrets, synced.links[0]);
		assert.equal(storedPwd, 'SuperSecretPass123!');

		const key = infobaseSecretKey(synced.links[0].connect);
		assert.ok(key.startsWith('1c-agy-tools.ibases.pwd.'));
		assert.equal(await getInfobasePassword(secrets, synced.links[0].connect), 'SuperSecretPass123!');

		await storeInfobasePassword(secrets, synced.links[0].connect, 'UpdatedPass');
		assert.equal(await getInfobasePassword(secrets, synced.links[0].connect), 'UpdatedPass');

		await deleteInfobasePassword(secrets, synced.links[0].connect);
		assert.equal(await getInfobasePassword(secrets, synced.links[0].connect), undefined);
	});
});

test('infobaseLinksStore: assertSafeInfobaseOperation блокирует DEMOAI27-STR и SYNC_IB_CONNECTION', async () => {
	await withTempProject(async (root) => {
		fs.writeFileSync(
			path.join(root, '.env'),
			'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="CustomForbiddenDb";\n',
			'utf8'
		);

		assert.throws(
			() => assertSafeInfobaseOperation('Srvr="127.0.0.1";Ref="DEMOAI27-STR";', root, {}),
			/STR/i
		);
		assert.throws(
			() => assertSafeInfobaseOperation('/S 127.0.0.1\\DEMOAI27-STR', root, {}),
			/STR/i
		);
		assert.throws(
			() => assertSafeInfobaseOperation('Srvr="127.0.0.1";Ref="CustomForbiddenDb";', root, {}),
			/SYNC_IB_CONNECTION/i
		);
		await assert.rejects(
			() =>
				upsertInfobaseLink(
					root,
					{
						name: 'Bad',
						connect: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
					},
					{}
				),
			/STR/i
		);

		// Валидная ИБ разработки проходит
		assert.doesNotThrow(() =>
			assertSafeInfobaseOperation('Srvr="127.0.0.1";Ref="DEMOAI27";', root, {})
		);
	});
});
