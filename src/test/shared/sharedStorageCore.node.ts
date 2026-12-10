/**
 * Тесты общего межредакторного хранилища ~/.1c-agy-tools и автоподхвата
 * Python .venv / кэша компонентов из соседних IDE (VS Code, Antigravity IDE, Cursor).
 * Запуск: npm run test:node
 */
import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	AGY_VENV_SUBDIR,
	EXTENSION_STORAGE_ID,
	isSharedComponentsBaseDir,
	listComponentSearchDirs,
	listSiblingIdeGlobalStorageDirs,
	resolveAgyVenvDir,
	resolveConfiguredFileOrDir,
	resolveSharedComponentsDir,
	resolveSharedStorageRoot,
} from '../../shared/sharedStorageCore';

const tempRoots: string[] = [];

function makeTempDir(prefix = 'shared-storage-test-'): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

after(() => {
	for (const dir of tempRoots) {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function createFakeVenv(venvDir: string, platform: NodeJS.Platform): string {
	const pyPath = platform === 'win32'
		? path.join(venvDir, 'Scripts', 'python.exe')
		: path.join(venvDir, 'bin', 'python');
	fs.mkdirSync(path.dirname(pyPath), { recursive: true });
	fs.writeFileSync(pyPath, '', 'utf8');
	return venvDir;
}

describe('sharedStorageCore', () => {
	test('resolveSharedStorageRoot и resolveSharedComponentsDir уважают AGY_SHARED_STORAGE_DIR и homeDir', () => {
		const home = makeTempDir('home-');
		assert.equal(resolveSharedStorageRoot({ env: {}, homeDir: home }), path.join(home, '.1c-agy-tools'));
		assert.equal(
			resolveSharedComponentsDir({ env: {}, homeDir: home }),
			path.join(home, '.1c-agy-tools', 'components')
		);

		const custom = path.join(home, 'custom-shared');
		assert.equal(
			resolveSharedComponentsDir({ env: { AGY_SHARED_STORAGE_DIR: custom }, homeDir: home }),
			path.join(path.resolve(custom), 'components')
		);
	});

	test('listSiblingIdeGlobalStorageDirs исключает текущую IDE и формирует пути для win32/linux', () => {
		const home = makeTempDir('ide-list-');
		const appData = path.join(home, 'Roaming');
		const antigravityDir = path.join(appData, 'Antigravity', 'User', 'globalStorage', EXTENSION_STORAGE_ID);
		const winDirs = listSiblingIdeGlobalStorageDirs({
			platform: 'win32',
			env: { APPDATA: appData },
			homeDir: home,
			excludeDir: antigravityDir,
		});
		assert.ok(winDirs.includes(path.join(appData, 'Code', 'User', 'globalStorage', EXTENSION_STORAGE_ID)));
		assert.ok(!winDirs.includes(antigravityDir));

		const linuxDirs = listSiblingIdeGlobalStorageDirs({
			platform: 'linux',
			env: { XDG_CONFIG_HOME: path.join(home, '.xdg') },
			homeDir: home,
		});
		assert.ok(linuxDirs.includes(path.join(home, '.xdg', 'Code', 'User', 'globalStorage', EXTENSION_STORAGE_ID)));
		assert.ok(linuxDirs.includes(path.join(home, '.xdg', 'Antigravity', 'User', 'globalStorage', EXTENSION_STORAGE_ID)));
	});

	test('listComponentSearchDirs изолирует произвольные каталоги тестов и расширяет общий каталог', () => {
		const home = makeTempDir('comp-dirs-');
		const appData = path.join(home, 'Roaming');
		const testBase = makeTempDir('isolated-test-base-');

		assert.equal(isSharedComponentsBaseDir(testBase, { env: {}, homeDir: home }), false);
		assert.deepEqual(
			listComponentSearchDirs(testBase, { env: { APPDATA: appData }, homeDir: home }),
			[testBase]
		);

		const sharedBase = resolveSharedComponentsDir({ env: {}, homeDir: home });
		const currentIde = path.join(appData, 'Antigravity', 'User', 'globalStorage', EXTENSION_STORAGE_ID);
		const searchDirs = listComponentSearchDirs(sharedBase, {
			platform: 'win32',
			env: { APPDATA: appData },
			homeDir: home,
			currentGlobalStorageDir: currentIde,
		});
		assert.equal(searchDirs[0], sharedBase);
		assert.equal(searchDirs[1], currentIde);
		assert.ok(searchDirs.includes(path.join(appData, 'Code', 'User', 'globalStorage', EXTENSION_STORAGE_ID)));
		assert.equal(new Set(searchDirs.map((d) => d.toLowerCase())).size, searchDirs.length);
	});

	test('resolveAgyVenvDir: в test-mode изолирован, иначе подхватывает .venv из VS Code / общего каталога', () => {
		const home = makeTempDir('venv-resolve-');
		const appData = path.join(home, 'Roaming');
		const antigravityStorage = path.join(appData, 'Antigravity', 'User', 'globalStorage', EXTENSION_STORAGE_ID);
		const vscodeStorage = path.join(appData, 'Code', 'User', 'globalStorage', EXTENSION_STORAGE_ID);
		const env = { APPDATA: appData };

		// В тестовом режиме всегда используется globalStorage текущего окна
		assert.equal(
			resolveAgyVenvDir(antigravityStorage, { isTestMode: true, platform: 'win32', env, homeDir: home }),
			path.join(antigravityStorage, AGY_VENV_SUBDIR)
		);

		// Пока нигде нет .venv — целевой путь всегда в общем ~/.1c-agy-tools/agy-venv
		const expectedSharedVenv = path.join(home, '.1c-agy-tools', AGY_VENV_SUBDIR);
		assert.equal(
			resolveAgyVenvDir(antigravityStorage, { platform: 'win32', env, homeDir: home }),
			expectedSharedVenv
		);

		// Если .venv ранее создан в VS Code — Antigravity IDE подхватывает его на месте без дублирования
		const vscodeVenv = createFakeVenv(path.join(vscodeStorage, AGY_VENV_SUBDIR), 'win32');
		assert.equal(
			resolveAgyVenvDir(antigravityStorage, { platform: 'win32', env, homeDir: home }),
			vscodeVenv
		);

		// Если .venv есть и в общем каталоге ~/.1c-agy-tools — он приоритетнее
		const sharedVenv = createFakeVenv(expectedSharedVenv, 'win32');
		assert.equal(
			resolveAgyVenvDir(antigravityStorage, { platform: 'win32', env, homeDir: home }),
			sharedVenv
		);

		// Явный AGY_VENV_DIR перекрывает всё
		const forced = path.join(home, 'forced-venv');
		assert.equal(
			resolveAgyVenvDir(antigravityStorage, {
				platform: 'win32',
				env: { ...env, AGY_VENV_DIR: forced },
				homeDir: home,
			}),
			path.resolve(forced)
		);
	});

	test('resolveConfiguredFileOrDir проверяет абсолютные/относительные пути и игнорирует переменные', () => {
		const projectRoot = makeTempDir('project-');
		const epfDir = path.join(projectRoot, 'tools', 'va');
		fs.mkdirSync(epfDir, { recursive: true });
		const epfFile = path.join(epfDir, 'vanessa-automation-single.epf');
		fs.writeFileSync(epfFile, 'stub', 'utf8');

		assert.equal(resolveConfiguredFileOrDir('./tools/va', projectRoot), path.resolve(projectRoot, './tools/va'));
		assert.equal(resolveConfiguredFileOrDir(`"${epfFile}"`, projectRoot), epfFile);
		assert.equal(resolveConfiguredFileOrDir('./missing/path', projectRoot), undefined);
		assert.equal(resolveConfiguredFileOrDir('${workspaceFolder}/va', projectRoot), undefined);
		assert.equal(resolveConfiguredFileOrDir('   ', projectRoot), undefined);
	});
});
