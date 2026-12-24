import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseDotEnv } from '../../shared/runtime/envConfigStore';
import {
	appendGitignoreRuleIfMissing,
	EMPTY_INFOBASE_LINKS_SCAFFOLD,
	isBlockedDotEnvKey,
	isSecretDotEnvKey,
	parseDotEnvEntries,
	parseInfobaseLinksDocument,
	removeInfobaseLinkFromModel,
	SECRET_MASK_VALUE,
	serializeInfobaseLinksDocument,
	setDefaultInfobaseLinkInModel,
	togglePinnedInfobaseLinkInModel,
	updateDotEnvPreservingLines,
	upsertInfobaseLinkInModel,
} from '../../features/profileEditor/profileEditorCore';

const candidateRoot = path.resolve(__dirname, '..', '..', '..');
const REPO_ROOT = fs.existsSync(path.join(candidateRoot, 'resources', 'webview'))
	? candidateRoot
	: process.cwd();

test('parseDotEnvEntries masks all secret keys and never exposes plaintext secrets', () => {
	const envText = [
		'# Основные параметры проекта',
		'EDT_PROJECT_SRC=./cfg',
		'EDT_OUTPUT_DIR="./docs/metadata"',
		'DEV_IB_CONNECTION=\'Srvr="127.0.0.1";Ref="DEMOAI27";\'',
		'DEV_IB_USER=Developer',
		'DEV_IB_PASSWORD="TopSecretPassword123!"',
		'DB_PWD=AnotherSecret',
		'SYNC_SECRET=SyncSecretVal',
		'GITHUB_TOKEN=ghp_super_token_value',
		'API_KEY=key_secret_999',
		'EMPTY_PASS=',
		'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
		'SYNC_IB_PASS="SyncIbPassword!"',
		'',
	].join('\n');

	const parsed = parseDotEnvEntries(envText);
	const serialized = JSON.stringify(parsed);

	// Ни один секрет не должен утечь в DTO
	for (const leak of ['TopSecretPassword123!', 'AnotherSecret', 'SyncSecretVal', 'ghp_super_token_value', 'key_secret_999', 'SyncIbPassword!']) {
		assert.equal(serialized.includes(leak), false, `Secret "${leak}" leaked into DTO`);
	}

	const byKey = new Map(parsed.entries.map((entry) => [entry.key, entry]));

	assert.equal(byKey.get('EDT_PROJECT_SRC')?.isSecret, false);
	assert.equal(byKey.get('EDT_PROJECT_SRC')?.value, './cfg');
	assert.equal(byKey.get('EDT_OUTPUT_DIR')?.quoteStyle, 'double');
	assert.equal(byKey.get('DEV_IB_CONNECTION')?.quoteStyle, 'single');

	for (const secretKey of ['DEV_IB_PASSWORD', 'DB_PWD', 'SYNC_SECRET', 'GITHUB_TOKEN', 'API_KEY', 'SYNC_IB_PASS']) {
		const entry = byKey.get(secretKey);
		assert.ok(entry, `Expected ${secretKey}`);
		assert.equal(entry.isSecret, true);
		assert.equal(entry.hasValue, true);
		assert.equal(entry.value, undefined);
		assert.equal(entry.displayValue, SECRET_MASK_VALUE);
	}

	const emptyPass = byKey.get('EMPTY_PASS');
	assert.ok(emptyPass);
	assert.equal(emptyPass.isSecret, true);
	assert.equal(emptyPass.hasValue, false);
	assert.equal(emptyPass.displayValue, '');
	assert.equal(emptyPass.value, undefined);

	const syncConn = byKey.get('SYNC_IB_CONNECTION');
	assert.ok(syncConn);
	assert.equal(syncConn.isReadOnlyBlocked, true);
	assert.ok(syncConn.blockReason);

	const syncPass = byKey.get('SYNC_IB_PASS');
	assert.ok(syncPass);
	assert.equal(syncPass.isReadOnlyBlocked, true);
	assert.equal(syncPass.isSecret, true);
});

test('isSecretDotEnvKey and isBlockedDotEnvKey match specification patterns', () => {
	assert.equal(isSecretDotEnvKey('DEV_IB_PASSWORD'), true);
	assert.equal(isSecretDotEnvKey('DB_PWD'), true);
	assert.equal(isSecretDotEnvKey('MY_SECRET'), true);
	assert.equal(isSecretDotEnvKey('AUTH_TOKEN'), true);
	assert.equal(isSecretDotEnvKey('OPENAI_KEY'), true);
	assert.equal(isSecretDotEnvKey('USER_PASS'), true);
	assert.equal(isSecretDotEnvKey('EDT_PROJECT_SRC'), false);
	assert.equal(isSecretDotEnvKey('DEV_IB_CONNECTION'), false);

	assert.equal(isBlockedDotEnvKey('SYNC_IB_CONNECTION'), true);
	assert.equal(isBlockedDotEnvKey('sync_ib_user'), true);
	assert.equal(isBlockedDotEnvKey('DEV_IB_CONNECTION'), false);
});

test('updateDotEnvPreservingLines preserves comments, blank lines, order, quoting, BOM and CRLF', () => {
	const original = [
		'\uFEFF# Заголовок файла окружения',
		'',
		'EDT_PROJECT_SRC="./cfg" # путь к исходникам',
		"DEV_IB_CONNECTION='Srvr=\"127.0.0.1\";Ref=\"DEMOAI27\";'",
		'export DEV_IB_USER=Admin',
		'MULTILINE="first',
		'second"',
		'KEEP_ME=`raw-value`',
		'',
	].join('\r\n');

	const updated = updateDotEnvPreservingLines(
		original,
		[
			{ type: 'set', key: 'EDT_PROJECT_SRC', value: './src/cfg' },
			{ type: 'set', key: 'DEV_IB_USER', value: 'Developer' },
			{ type: 'set', key: 'NEW_VAR', value: 'hello world' },
			{ type: 'set', key: 'WITH_HASH', value: 'a # b' },
			{ type: 'delete', key: 'MULTILINE' },
		],
		{ env: {} }
	);

	assert.ok(updated.startsWith('\uFEFF# Заголовок файла окружения\r\n\r\n'));
	assert.ok(updated.includes('EDT_PROJECT_SRC="./src/cfg" # путь к исходникам\r\n'));
	assert.ok(updated.includes("DEV_IB_CONNECTION='Srvr=\"127.0.0.1\";Ref=\"DEMOAI27\";'\r\n"));
	assert.ok(updated.includes('export DEV_IB_USER=Developer\r\n'));
	assert.equal(updated.includes('MULTILINE'), false);
	assert.ok(updated.includes('KEEP_ME=`raw-value`\r\n'));
	assert.ok(updated.includes('NEW_VAR=hello world\r\n'));
	assert.ok(updated.includes('WITH_HASH="a # b"\r\n'));

	const reparsed = parseDotEnv(updated);
	assert.equal(reparsed.get('EDT_PROJECT_SRC'), './src/cfg');
	assert.equal(reparsed.get('DEV_IB_USER'), 'Developer');
	assert.equal(reparsed.get('NEW_VAR'), 'hello world');
	assert.equal(reparsed.get('WITH_HASH'), 'a # b');
	assert.equal(reparsed.get('KEEP_ME'), 'raw-value');
	assert.equal(reparsed.has('MULTILINE'), false);
});

test('updateDotEnvPreservingLines blocks SYNC_IB_* edits/deletes and rejects DEMOAI27-STR', () => {
	const baseEnv = [
		'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
		'SYNC_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
		'SYNC_IB_USER=SyncAdmin',
		'',
	].join('\n');

	assert.throws(
		() => updateDotEnvPreservingLines(baseEnv, [{ type: 'set', key: 'SYNC_IB_USER', value: 'Other' }], { env: {} }),
		/SYNC_IB_/
	);
	assert.throws(
		() => updateDotEnvPreservingLines(baseEnv, [{ type: 'delete', key: 'SYNC_IB_CONNECTION' }], { env: {} }),
		/SYNC_IB_/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				baseEnv,
				[{ type: 'set', key: 'DEV_IB_CONNECTION', value: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				baseEnv,
				[{ type: 'set', key: 'IB_CONNECTION', value: '/S 127.0.0.1\\DEMOAI27-STR' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'SYNC_IB_CONNECTION=Srvr="10.0.0.5";Ref="MirrorDb";\n',
				[{ type: 'set', key: 'DEV_IB_CONNECTION', value: 'Srvr="10.0.0.5";Ref="MirrorDb";' }],
				{ env: {} }
			),
		/SYNC_IB_CONNECTION/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				baseEnv,
				[{ type: 'set', key: 'DEV_IB_ODATA_URL', value: 'http://127.0.0.1/DEMOAI27-STR/odata/standard.odata' }],
				{ env: {} }
			),
		/-STR/
	);
});

test('updateDotEnvPreservingLines blocks encoded -STR URLs (Probe A), SYNC_IB_CONNECTION base matches (Probe B), and ${VAR} expansion (Probe C)', () => {
	// Probe A: %2DSTR / %2dSTR в IB_URL_ENV_KEYS
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'',
				[{ type: 'set', key: 'DEV_IB_ODATA_URL', value: 'http://127.0.0.1/DEMOAI27%2DSTR/odata/standard.odata' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'',
				[{ type: 'set', key: 'DEV_IB_URL', value: 'http://127.0.0.1/DEMOAI27%2dSTR/ru_RU/' }],
				{ env: {} }
			),
		/-STR/
	);

	// Probe B: совпадение имени базы из SYNC_IB_CONNECTION без суффикса -STR
	const mirrorEnv = [
		'SYNC_IB_CONNECTION=Srvr="10.0.0.5";Ref="MirrorDb";',
		'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMOAI27";',
		'',
	].join('\n');

	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				mirrorEnv,
				[{ type: 'set', key: 'DEV_IB_URL', value: 'http://10.0.0.5/MirrorDb' }],
				{ env: {} }
			),
		/SYNC_IB_CONNECTION/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				mirrorEnv,
				[{ type: 'set', key: 'DATA_IB_URL', value: 'http://10.0.0.5/MirrorDb/hs/agydata' }],
				{ env: {} }
			),
		/SYNC_IB_CONNECTION/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				mirrorEnv,
				[{ type: 'set', key: 'DEV_IB_NAME', value: 'MirrorDb' }],
				{ env: {} }
			),
		/SYNC_IB_CONNECTION/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'',
				[{ type: 'set', key: 'DEV_IB_URL', value: 'http://10.0.0.5/SlashMirrorDb/odata/standard.odata' }],
				{ env: { SYNC_IB_CONNECTION: '/S 10.0.0.5\\SlashMirrorDb' } }
			),
		/SYNC_IB_CONNECTION/
	);

	// Probe C: подстановка ${VAR} в значениях CONNECTION / URL / DEV_IB_NAME
	const templateEnv = [
		'SYNC_BASE=DEMOAI27-STR',
		'MIRROR_BASE=MirrorDb',
		'SYNC_IB_CONNECTION=Srvr="10.0.0.5";Ref="MirrorDb";',
		'',
	].join('\n');

	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				templateEnv,
				[{ type: 'set', key: 'DEV_IB_CONNECTION', value: 'Srvr="127.0.0.1";Ref="${SYNC_BASE}";' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				templateEnv,
				[{ type: 'set', key: 'DEV_IB_ODATA_URL', value: 'http://127.0.0.1/${SYNC_BASE}/odata/standard.odata' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				templateEnv,
				[{ type: 'set', key: 'DEV_IB_NAME', value: '${SYNC_BASE}' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				templateEnv,
				[{ type: 'set', key: 'DEV_IB_URL', value: 'http://10.0.0.5/${MIRROR_BASE}' }],
				{ env: {} }
			),
		/SYNC_IB_CONNECTION/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'TARGET_BASE=DEMOAI27\nDEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="${TARGET_BASE}";\n',
				[{ type: 'set', key: 'TARGET_BASE', value: 'DEMOAI27-STR' }],
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			updateDotEnvPreservingLines(
				'',
				[{ type: 'set', key: 'DEV_IB_ODATA_URL', value: 'http://127.0.0.1/${ENV_SYNC_BASE}/odata/standard.odata' }],
				{ env: { ENV_SYNC_BASE: 'DEMOAI27-STR' } }
			),
		/-STR/
	);

	// Безопасные значения по-прежнему разрешены
	const safeUpdated = updateDotEnvPreservingLines(
		templateEnv,
		[
			{ type: 'set', key: 'DEV_BASE', value: 'DEMOAI27' },
			{ type: 'set', key: 'DEV_IB_URL', value: 'http://127.0.0.1/${DEV_BASE}' },
		],
		{ env: {} }
	);
	assert.ok(safeUpdated.includes('DEV_IB_URL=http://127.0.0.1/${DEV_BASE}'));
});

test('.agt/infobase-links.json parsing, CRUD, serialization and DEMOAI27-STR guard', () => {
	const scaffold = parseInfobaseLinksDocument(EMPTY_INFOBASE_LINKS_SCAFFOLD);
	assert.equal(scaffold.ok, true);
	if (scaffold.ok) {
		assert.deepEqual(scaffold.file, { version: 1, links: [] });
	}

	const invalidJson = parseInfobaseLinksDocument('{ broken');
	assert.equal(invalidJson.ok, false);

	const invalidRoot = parseInfobaseLinksDocument('"just a string"');
	assert.equal(invalidRoot.ok, false);

	// Блокировка DEMOAI27-STR и SYNC_IB_CONNECTION
	assert.throws(
		() =>
			upsertInfobaseLinkInModel(
				{ version: 1, links: [] },
				{ name: 'Storage', connect: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";' },
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			upsertInfobaseLinkInModel(
				{ version: 1, links: [] },
				{ name: 'DEMOAI27-STR', connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";' },
				{ env: {} }
			),
		/-STR/
	);
	assert.throws(
		() =>
			upsertInfobaseLinkInModel(
				{ version: 1, links: [] },
				{ name: 'Mirror', connect: 'Srvr="10.0.0.5";Ref="MirrorDb";' },
				{ env: { SYNC_IB_CONNECTION: 'Srvr="10.0.0.5";Ref="MirrorDb";' } }
			),
		/SYNC_IB_CONNECTION/
	);

	// CRUD
	let model = upsertInfobaseLinkInModel(
		{ version: 1, links: [] },
		{
			name: 'DEMOAI27',
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			ibUser: 'DevUser',
			platformVersion: '8.3.27.1936',
			clientKind: 'thin',
			extraArgs: '/Debug -http',
			isDefault: true,
			pinned: true,
			source: 'manual',
		},
		{ env: {}, nowIso: '2026-12-20T12:00:00.000Z' }
	);
	assert.equal(model.links.length, 1);
	assert.equal(model.defaultLinkId, model.links[0].id);
	assert.equal(model.links[0].platformVersion, '8.3.27.1936');
	assert.equal(model.links[0].clientKind, 'thin');
	assert.equal(model.links[0].extraArgs, '/Debug -http');

	const firstId = model.links[0].id;
	model = upsertInfobaseLinkInModel(
		model,
		{
			name: 'FileBase',
			connect: 'File="C:\\Bases\\FileBase";',
			clientKind: 'thick',
			isDefault: false,
			pinned: false,
			source: 'wizard',
		},
		{ env: {}, nowIso: '2026-12-20T12:01:00.000Z' }
	);
	assert.equal(model.links.length, 2);
	assert.equal(model.defaultLinkId, firstId);

	const secondId = model.links[1].id;
	model = setDefaultInfobaseLinkInModel(model, secondId);
	assert.equal(model.defaultLinkId, secondId);
	assert.equal(model.links[0].isDefault, undefined);
	assert.equal(model.links[1].isDefault, true);

	model = togglePinnedInfobaseLinkInModel(model, secondId, true);
	assert.equal(model.links[1].pinned, true);

	const json = serializeInfobaseLinksDocument(model);
	assert.equal(json.includes('password'), false);
	const reparsed = parseInfobaseLinksDocument(json);
	assert.equal(reparsed.ok, true);
	if (reparsed.ok) {
		assert.equal(reparsed.file.links.length, 2);
		assert.equal(reparsed.file.links[0].platformVersion, '8.3.27.1936');
		assert.equal(reparsed.file.links[1].clientKind, 'thick');
	}

	model = removeInfobaseLinkFromModel(model, secondId);
	assert.equal(model.links.length, 1);
	assert.equal(model.defaultLinkId, firstId);
});

test('appendGitignoreRuleIfMissing adds .env once without duplicating existing rule', () => {
	const emptyAdd = appendGitignoreRuleIfMissing('', '.env');
	assert.equal(emptyAdd.changed, true);
	assert.match(emptyAdd.updated, /^\#.*\n\.env\n$/);

	const existing = 'node_modules/\n.env\n';
	const noOp = appendGitignoreRuleIfMissing(existing, '.env');
	assert.equal(noOp.changed, false);
	assert.equal(noOp.updated, existing);

	const appendToExisting = appendGitignoreRuleIfMissing('out/\n', '.env');
	assert.equal(appendToExisting.changed, true);
	assert.ok(appendToExisting.updated.startsWith('out/\n\n'));
	assert.ok(appendToExisting.updated.endsWith('\n.env\n'));
});

test('profileEditor Webview enforces Studio UI, strict CSP, agyThemeChanged, and zero innerHTML', () => {
	const html = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'profile-editor.html'), 'utf8');
	const css = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'profile-editor.css'), 'utf8');
	const js = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'profile-editor.js'), 'utf8');
	const provider = fs.readFileSync(
		path.join(REPO_ROOT, 'src', 'features', 'profileEditor', 'profileStudioProvider.ts'),
		'utf8'
	);

	assert.ok(html.includes('default-src \'none\'; style-src {{CSP_SOURCE}}; script-src \'nonce-{{NONCE}}\';'));
	assert.equal(html.includes('unsafe-inline'), false);
	assert.ok(html.includes('{{AGY_UI_CSS_URI}}'));
	assert.ok(html.includes('{{AGY_UI_ATTRS}}'));
	assert.ok(html.includes('{{CSS_URI}}'));
	assert.ok(html.includes('nonce="{{NONCE}}" src="{{JS_URI}}"'));

	assert.ok(css.includes('color-scheme: light'));
	assert.ok(css.includes('color-scheme: dark'));
	assert.ok(css.includes('--vscode-contrastBorder'));
	assert.ok(css.includes('--vscode-editor-background'));

	assert.equal(/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js), false);
	assert.equal(/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(provider), false);
	assert.ok(js.includes('agyThemeChanged'));
	assert.ok(provider.includes('onDidChangeAnyTheme'));
	assert.ok(provider.includes('agyThemeChanged'));
	assert.ok(provider.includes('agyUiCssUri'));
	assert.equal(provider.includes('vrunner'), false);
	assert.equal(provider.includes('optionsCatalog'), false);
});
