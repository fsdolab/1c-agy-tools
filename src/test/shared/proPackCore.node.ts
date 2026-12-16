import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';
import {
	BSL_PRO_MANIFEST_FILE,
	BSL_PRO_MODULE_ID,
	BSL_PRO_RECOMMENDED_VERSION,
	BSL_PRO_REQUIRED_PACK_FILES,
	compareSemverVersions,
	computeFileSha256,
	getBslProEntryPath,
	isProPackOutdated,
	loadExternalCjsModule,
	normalizeBslProRootPath,
	resolveBslProModuleLocation,
	resolveSharedProModuleDir,
	verifyProPackDirectory,
} from '../../shared/proPackCore';

const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

function createFakePackDir(
	rootDir: string,
	options?: { withManifest?: boolean; version?: string; moduleId?: string }
): void {
	const filesMap: Record<string, string> = {};
	for (const segments of BSL_PRO_REQUIRED_PACK_FILES) {
		const abs = path.join(rootDir, ...segments);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		const rel = segments.join('/');
		const content =
			rel.endsWith('index.js')
				? 'module.exports = { registerBslProEngine: () => ({ disposables: [] }) };\n'
				: `// fixture ${rel}\n`;
		fs.writeFileSync(abs, content, 'utf8');
		filesMap[rel] = computeFileSha256(abs);
	}
	if (options?.withManifest !== false) {
		const manifest = {
			schemaVersion: 1,
			moduleId: options?.moduleId ?? BSL_PRO_MODULE_ID,
			version: options?.version ?? '0.9.77',
			files: filesMap,
		};
		fs.writeFileSync(
			path.join(rootDir, BSL_PRO_MANIFEST_FILE),
			JSON.stringify(manifest, null, 2),
			'utf8'
		);
	}
}

describe('proPackCore', () => {
	after(() => {
		for (const dir of tempRoots) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('normalizeBslProRootPath strips quotes and resolves manifest/entry paths to pack root', () => {
		const root = makeTempDir('agy-pro-norm-');
		const manifestPath = path.join(root, BSL_PRO_MANIFEST_FILE);
		const entryPath = getBslProEntryPath(root);

		assert.equal(normalizeBslProRootPath(undefined), '');
		assert.equal(normalizeBslProRootPath('   '), '');
		assert.equal(normalizeBslProRootPath(`"${root}"`), path.resolve(root));
		assert.equal(normalizeBslProRootPath(`'${manifestPath}'`), path.resolve(root));
		assert.equal(normalizeBslProRootPath(entryPath), path.resolve(root));
	});

	it('resolveBslProModuleLocation enforces priority setting > extension > shared and isolates testMode', () => {
		const settingRoot = makeTempDir('agy-pro-set-');
		const extRoot = makeTempDir('agy-pro-ext-');
		const sharedBase = makeTempDir('agy-pro-shared-');
		const sharedPack = resolveSharedProModuleDir({ homeDir: sharedBase });

		createFakePackDir(extRoot, { withManifest: false });
		createFakePackDir(sharedPack, { withManifest: true });

		// 1. Global setting wins over extension and shared
		const bySetting = resolveBslProModuleLocation({
			globalSettingPath: settingRoot,
			extensionPath: extRoot,
			isTestMode: false,
			sharedStorageOptions: { homeDir: sharedBase },
		});
		assert.ok(bySetting);
		assert.equal(bySetting.source, 'setting');
		assert.equal(bySetting.rootDir, path.resolve(settingRoot));

		// 2. Extension bundle (F5 dev) wins over shared when setting is empty
		const byExt = resolveBslProModuleLocation({
			globalSettingPath: '',
			extensionPath: extRoot,
			isTestMode: false,
			sharedStorageOptions: { homeDir: sharedBase },
		});
		assert.ok(byExt);
		assert.equal(byExt.source, 'extension');
		assert.equal(byExt.rootDir, path.resolve(extRoot));

		// 3. Shared directory works when not in testMode and extension has no private bundle
		const emptyExt = makeTempDir('agy-pro-empty-ext-');
		const byShared = resolveBslProModuleLocation({
			extensionPath: emptyExt,
			isTestMode: false,
			sharedStorageOptions: { homeDir: sharedBase },
		});
		assert.ok(byShared);
		assert.equal(byShared.source, 'shared');
		assert.equal(byShared.rootDir, sharedPack);

		// 4. TestMode must NEVER pick up shared directory
		const blockedInTest = resolveBslProModuleLocation({
			extensionPath: emptyExt,
			isTestMode: true,
			sharedStorageOptions: { homeDir: sharedBase },
		});
		assert.equal(blockedInTest, undefined);
	});

	it('verifyProPackDirectory validates SHA-256 manifest, detects tampering, missing manifest, wrong moduleId, and traversal', () => {
		const validPack = makeTempDir('agy-pro-valid-');
		createFakePackDir(validPack, { withManifest: true, version: '0.9.77' });

		const okRes = verifyProPackDirectory(validPack, { requireManifest: true });
		assert.equal(okRes.valid, true);
		assert.equal(okRes.manifestPresent, true);
		assert.equal(okRes.version, '0.9.77');

		// Tamper with one byte in entry.js
		const entryPath = getBslProEntryPath(validPack);
		fs.appendFileSync(entryPath, '\n// tampered\n', 'utf8');
		const tamperedRes = verifyProPackDirectory(validPack, { requireManifest: true });
		assert.equal(tamperedRes.valid, false);
		assert.match(tamperedRes.reason ?? '', /SHA-256/i);

		// Missing manifest fails with requireManifest: true, passes with requireManifest: false
		const noManifestPack = makeTempDir('agy-pro-nomanifest-');
		createFakePackDir(noManifestPack, { withManifest: false });
		assert.equal(verifyProPackDirectory(noManifestPack, { requireManifest: true }).valid, false);
		const optionalRes = verifyProPackDirectory(noManifestPack, { requireManifest: false });
		assert.equal(optionalRes.valid, true);
		assert.equal(optionalRes.manifestPresent, false);

		// Wrong moduleId
		const wrongIdPack = makeTempDir('agy-pro-wrongid-');
		createFakePackDir(wrongIdPack, { withManifest: true, moduleId: 'other-module' });
		const wrongIdRes = verifyProPackDirectory(wrongIdPack, { requireManifest: true });
		assert.equal(wrongIdRes.valid, false);
		assert.match(wrongIdRes.reason ?? '', /moduleId/i);

		// Path traversal in manifest.files
		const traversalPack = makeTempDir('agy-pro-trav-');
		createFakePackDir(traversalPack, { withManifest: true });
		const outsideFile = path.join(path.dirname(traversalPack), 'outside-secret.js');
		fs.writeFileSync(outsideFile, 'secret', 'utf8');
		const manifestPath = path.join(traversalPack, BSL_PRO_MANIFEST_FILE);
		const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
			files: Record<string, string>;
		};
		manifest.files['../outside-secret.js'] = computeFileSha256(outsideFile);
		fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
		try {
			const travRes = verifyProPackDirectory(traversalPack, { requireManifest: true });
			assert.equal(travRes.valid, false);
			assert.match(travRes.reason ?? '', /выход за пределы|недопустимый/i);
		} finally {
			fs.rmSync(outsideFile, { force: true });
		}
	});

	it('loadExternalCjsModule loads an external bundle outside repo and injects vscode', () => {
		const extDir = makeTempDir('agy-pro-load-');
		const modFile = path.join(extDir, 'bundle.js');
		fs.writeFileSync(
			modFile,
			[
				"const vscode = require('vscode');",
				"const path = require('node:path');",
				'module.exports = {',
				'  greet(name) {',
				'    return `${vscode.mockBrand}:${name}:${path.basename(__filename)}`;',
				'  }',
				'};',
			].join('\n'),
			'utf8'
		);

		const loaded = loadExternalCjsModule<{ greet(name: string): string }>(modFile, {
			mockBrand: '1C-AGY-TEST',
		});
		assert.equal(typeof loaded.greet, 'function');
		assert.equal(loaded.greet('ok'), '1C-AGY-TEST:ok:bundle.js');
	});

	it('compareSemverVersions and isProPackOutdated detect outdated Pro-Pack accurately', () => {
		assert.equal(compareSemverVersions('0.9.77', '0.9.80'), -1);
		assert.equal(compareSemverVersions('v0.9.80', '0.9.80'), 0);
		assert.equal(compareSemverVersions('0.10.0', '0.9.80'), 1);
		assert.equal(compareSemverVersions('1.0.0-rc.1', '1.0.0'), 0);
		assert.equal(compareSemverVersions('invalid', '0.9.80'), undefined);

		assert.equal(isProPackOutdated('0.9.77', '0.9.81'), true);
		assert.equal(isProPackOutdated('0.9.81', '0.9.81'), false);
		assert.equal(isProPackOutdated('0.9.82', '0.9.81'), false);
		assert.equal(isProPackOutdated(undefined, '0.9.81'), false);
	});

	it('BSL_PRO_RECOMMENDED_VERSION is valid semver', () => {
		assert.equal(compareSemverVersions(BSL_PRO_RECOMMENDED_VERSION, BSL_PRO_RECOMMENDED_VERSION), 0);
	});

	it('BSL_PRO_RECOMMENDED_VERSION does not exceed package.json#version', () => {
		const pkgPath = path.resolve(__dirname, '../../../package.json');
		const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version: string };
		assert.notEqual(
			compareSemverVersions(BSL_PRO_RECOMMENDED_VERSION, pkg.version),
			1,
			`BSL_PRO_RECOMMENDED_VERSION (${BSL_PRO_RECOMMENDED_VERSION}) must not exceed package.json version (${pkg.version})`
		);
	});

	it('public VSIX version bump without changing BSL_PRO_RECOMMENDED_VERSION is not treated as outdated', () => {
		const bumpedExtensionVersion = '0.9.84';
		assert.equal(compareSemverVersions(bumpedExtensionVersion, BSL_PRO_RECOMMENDED_VERSION), 1);
		assert.equal(isProPackOutdated(BSL_PRO_RECOMMENDED_VERSION, BSL_PRO_RECOMMENDED_VERSION), false);
	});
});
