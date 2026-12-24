/**
 * Unit-тесты (чистый Node, без vscode) чистого ядра безопасного скрытия и удаления проектов 1С.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	addHiddenRoot,
	classifyTrashDeleteError,
	findEdtWorkspaceRootForProject,
	hiddenRootKey,
	isClosedEdtProjectDeleteError,
	isEdtProjectMissingError,
	isHiddenRoot,
	materializeMinimalEdtProjectStub,
	normalizeHiddenRoot,
	normalizeHiddenRoots,
	parseEclipseDotLocation,
	removeHiddenRoot,
	resolveEdtExtensionMetadataRegistrationDir,
	resolveEmptySchemeBSlugParent,
	resolveRegisteredEdtProjectLocation,
	validateExtensionRemovalTarget,
	validateProjectTrashTarget,
} from '../../features/projects/projectRemovalCore';

function withTempDir(fn: (dir: string) => void): void {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-removal-core-'));
	try {
		fn(dir);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

describe('projectRemovalCore (pure Node)', () => {
	test('normalizeHiddenRoot and hiddenRootKey handle whitespace, roots, slashes, and drive case', () => {
		assert.equal(normalizeHiddenRoot(''), '');
		assert.equal(normalizeHiddenRoot('   \t '), '');
		assert.equal(hiddenRootKey('   '), '');

		if (process.platform === 'win32') {
			assert.equal(normalizeHiddenRoot('D:'), 'd:\\');
			assert.equal(normalizeHiddenRoot('  D:\\Projects\\Demo\\  '), 'd:\\Projects\\Demo');
			assert.equal(normalizeHiddenRoot('D:/Projects/sub/../Demo/'), 'd:\\Projects\\Demo');
			assert.equal(
				hiddenRootKey('D:/Projects/DEMO/'),
				hiddenRootKey('d:\\projects\\demo')
			);
			assert.equal(hiddenRootKey('D:\\Projects\\Demo'), 'd:\\projects\\demo');
		} else {
			assert.equal(normalizeHiddenRoot('///'), '/');
			assert.equal(normalizeHiddenRoot('/tmp/projects/Demo/'), '/tmp/projects/Demo');
			assert.equal(normalizeHiddenRoot('/tmp/projects/sub/../Demo/'), '/tmp/projects/Demo');
			assert.equal(hiddenRootKey('/tmp/projects/Demo/'), '/tmp/projects/Demo');
			assert.notEqual(hiddenRootKey('/tmp/projects/Demo'), hiddenRootKey('/tmp/projects/demo'));
		}
	});

	test('normalizeHiddenRoots and addHiddenRoot deduplicate without mutating inputs', () => {
		assert.deepEqual(normalizeHiddenRoots(undefined), []);
		assert.deepEqual(normalizeHiddenRoots([]), []);

		const sampleA = process.platform === 'win32' ? 'D:\\Work\\ProjA\\' : '/tmp/Work/ProjA/';
		const sampleADup = process.platform === 'win32' ? 'd:/work/proja' : '/tmp/Work/sub/../ProjA';
		const sampleB = process.platform === 'win32' ? 'D:\\Work\\ProjB' : '/tmp/Work/ProjB';

		const input = [ '', '   ', sampleA, sampleADup, sampleB ];
		const snapshot = [...input];
		const normalized = normalizeHiddenRoots(input);
		assert.deepEqual(input, snapshot);
		assert.equal(normalized.length, 2);
		assert.equal(normalized[0], normalizeHiddenRoot(sampleA));
		assert.equal(normalized[1], normalizeHiddenRoot(sampleB));

		const beforeAdd = [normalizeHiddenRoot(sampleA)];
		const added = addHiddenRoot(beforeAdd, sampleADup, sampleB, '');
		assert.deepEqual(beforeAdd, [normalizeHiddenRoot(sampleA)]);
		assert.equal(added.length, 2);
		assert.equal(added[0], normalizeHiddenRoot(sampleA));
		assert.equal(added[1], normalizeHiddenRoot(sampleB));
	});

	test('removeHiddenRoot supports removeNested false vs true and isHiddenRoot matches normalized paths', () => {
		const rootA = process.platform === 'win32' ? 'D:\\Work\\SolutionA' : '/tmp/Work/SolutionA';
		const nestedA = process.platform === 'win32' ? 'D:\\Work\\SolutionA\\cfg\\Main' : '/tmp/Work/SolutionA/cfg/Main';
		const siblingA = process.platform === 'win32' ? 'D:\\Work\\SolutionA-backup' : '/tmp/Work/SolutionA-backup';
		const rootB = process.platform === 'win32' ? 'D:\\Work\\SolutionB' : '/tmp/Work/SolutionB';

		const list = normalizeHiddenRoots([rootA, nestedA, siblingA, rootB]);

		assert.equal(isHiddenRoot(rootA, list), true);
		assert.equal(
			isHiddenRoot(process.platform === 'win32' ? 'd:/work/solutiona/' : '/tmp/Work/SolutionA/', list),
			true
		);
		assert.equal(isHiddenRoot(siblingA, list), true);
		assert.equal(isHiddenRoot(process.platform === 'win32' ? 'D:\\Work\\Missing' : '/tmp/Work/Missing', list), false);
		assert.equal(isHiddenRoot('', list), false);
		assert.equal(isHiddenRoot(rootA, undefined), false);

		// removeNested: false (по умолчанию) удаляет только точный ключ
		const exactRemoved = removeHiddenRoot(
			list,
			process.platform === 'win32' ? 'd:/work/solutiona/' : '/tmp/Work/SolutionA/',
			{ removeNested: false }
		);
		assert.deepEqual(exactRemoved, normalizeHiddenRoots([nestedA, siblingA, rootB]));

		// removeNested: true удаляет цель и строго вложенные пути, но не соседа с общим префиксом
		const nestedRemoved = removeHiddenRoot(list, [rootA], { removeNested: true });
		assert.deepEqual(nestedRemoved, normalizeHiddenRoots([siblingA, rootB]));
	});

	test('validateProjectTrashTarget rejects empty, non-absolute, and filesystem roots', () => {
		for (const emptyCandidate of ['', '   ', '\t\n']) {
			const res = validateProjectTrashTarget(emptyCandidate, { checkExists: false });
			assert.equal(res.ok, false);
			assert.equal(res.reason, 'empty');
		}

		for (const relCandidate of ['.', 'projects/demo', 'C:foo', 'd:bar\\baz']) {
			const res = validateProjectTrashTarget(relCandidate, { checkExists: false });
			assert.equal(res.ok, false);
			assert.equal(res.reason, 'not_absolute', `Expected not_absolute for ${relCandidate}`);
		}

		const fsRoots = ['/', '///', 'C:', 'C:\\', 'C:/'];
		if (process.platform === 'win32') {
			fsRoots.push('\\\\server\\share', '\\\\server\\share\\');
		}
		for (const fsRoot of fsRoots) {
			const res = validateProjectTrashTarget(fsRoot, { checkExists: false });
			assert.equal(res.ok, false);
			assert.equal(res.reason, 'filesystem_root', `Expected filesystem_root for ${fsRoot}`);
		}
	});

	test('validateProjectTrashTarget rejects home_directory, ancestor_of_home, and protected_path', () => {
		withTempDir((tmp) => {
			const fakeHomeParent = path.join(tmp, 'Users');
			const fakeHome = path.join(fakeHomeParent, 'devuser');
			const subInsideHome = path.join(fakeHome, 'projects', 'Demo1C');
			const customProtected = path.join(tmp, 'ProtectedVault');
			const customProtectedChild = path.join(customProtected, 'nested');

			fs.mkdirSync(subInsideHome, { recursive: true });
			fs.mkdirSync(customProtectedChild, { recursive: true });

			const homeRes = validateProjectTrashTarget(fakeHome, { homeDir: fakeHome });
			assert.equal(homeRes.ok, false);
			assert.equal(homeRes.reason, 'home_directory');

			const ancHomeRes = validateProjectTrashTarget(fakeHomeParent, { homeDir: fakeHome });
			assert.equal(ancHomeRes.ok, false);
			assert.equal(ancHomeRes.reason, 'ancestor_of_home');

			const protExact = validateProjectTrashTarget(customProtected, {
				homeDir: fakeHome,
				protectedRoots: [customProtected],
			});
			assert.equal(protExact.ok, false);
			assert.equal(protExact.reason, 'protected_path');

			const protParent = validateProjectTrashTarget(customProtected, {
				homeDir: path.join(tmp, 'unrelated_home'),
				protectedRoots: [customProtectedChild],
			});
			assert.equal(protParent.ok, false);
			assert.equal(protParent.reason, 'protected_path');

			// Системные директории ОС
			const sysDir = process.platform === 'win32'
				? (process.env.SystemRoot || 'C:\\Windows')
				: '/etc';
			const sysRes = validateProjectTrashTarget(sysDir, {
				homeDir: fakeHome,
				checkExists: false,
			});
			assert.equal(sysRes.ok, false);
			assert.equal(sysRes.reason, 'protected_path');

			// Подкаталог внутри home разрешён, если проходит остальные проверки
			const allowedInsideHome = validateProjectTrashTarget(subInsideHome, { homeDir: fakeHome });
			assert.equal(allowedInsideHome.ok, true);
			assert.equal(allowedInsideHome.normalizedRoot, normalizeHiddenRoot(subInsideHome));
		});
	});

	test('validateProjectTrashTarget rejects ancestor_of_workspace_root and ancestor_of_other_project, including configRoot === solutionRoot regression', () => {
		withTempDir((tmp) => {
			const fakeHome = path.join(tmp, 'home');
			const workspaceParent = path.join(tmp, 'dev');
			const openWorkspaceFolder = path.join(workspaceParent, 'OpenApp');
			const otherProject = path.join(workspaceParent, 'Other1C');
			const currentProject = path.join(workspaceParent, 'Current1C');

			fs.mkdirSync(openWorkspaceFolder, { recursive: true });
			fs.mkdirSync(otherProject, { recursive: true });
			fs.mkdirSync(currentProject, { recursive: true });

			// 1. Строгий предок открытой папки workspaceFolderRoots запрещён
			const ancWf = validateProjectTrashTarget(workspaceParent, {
				homeDir: fakeHome,
				workspaceFolderRoots: [openWorkspaceFolder],
			});
			assert.equal(ancWf.ok, false);
			assert.equal(ancWf.reason, 'ancestor_of_workspace_root');

			// 2. Регрессия: configRoot === solutionRoot НЕ должен обходить проверки предков
			const regressionWf = validateProjectTrashTarget(workspaceParent, {
				homeDir: fakeHome,
				configRoot: workspaceParent,
				workspaceFolderRoots: [openWorkspaceFolder],
			});
			assert.equal(regressionWf.ok, false);
			assert.equal(regressionWf.reason, 'ancestor_of_workspace_root');

			const regressionOtherProj = validateProjectTrashTarget(workspaceParent, {
				homeDir: fakeHome,
				configRoot: workspaceParent,
				windowProjectRoots: [otherProject],
			});
			assert.equal(regressionOtherProj.ok, false);
			assert.equal(regressionOtherProj.reason, 'ancestor_of_other_project');

			const regressionCurrentProj = validateProjectTrashTarget(workspaceParent, {
				homeDir: fakeHome,
				configRoot: workspaceParent,
				currentProjectRoot: currentProject,
			});
			assert.equal(regressionCurrentProj.ok, false);
			assert.equal(regressionCurrentProj.reason, 'ancestor_of_other_project');

			// 3. Точное совпадение с openWorkspaceFolder разрешено (caller обрабатывает подтверждение)
			const exactWf = validateProjectTrashTarget(openWorkspaceFolder, {
				homeDir: fakeHome,
				workspaceFolderRoots: [openWorkspaceFolder],
				windowProjectRoots: [openWorkspaceFolder],
				currentProjectRoot: openWorkspaceFolder,
			});
			assert.equal(exactWf.ok, true);
		});
	});

	test('validateProjectTrashTarget exempts strictly nested configRoot and ownedChildRoots under solutionRoot', () => {
		withTempDir((tmp) => {
			const fakeHome = path.join(tmp, 'home');
			const solutionRoot = path.join(tmp, 'DEMOAI27');
			const configRoot = path.join(solutionRoot, 'cfg', 'DEMOAI27');
			const configSrc = path.join(configRoot, 'src');
			const ownedCfe = path.join(solutionRoot, 'cfe', 'osn');
			const foreignSibling = path.join(solutionRoot, 'external-unowned');

			fs.mkdirSync(configSrc, { recursive: true });
			fs.mkdirSync(ownedCfe, { recursive: true });
			fs.mkdirSync(foreignSibling, { recursive: true });

			// Собственные configRoot и ownedChildRoots (и вложенный в них configSrc) не блокируют удаление контейнера
			const ownedOk = validateProjectTrashTarget(solutionRoot, {
				homeDir: fakeHome,
				configRoot,
				ownedChildRoots: [ownedCfe],
				workspaceFolderRoots: [configRoot, ownedCfe],
				windowProjectRoots: [configSrc, ownedCfe],
				currentProjectRoot: configRoot,
			});
			assert.equal(ownedOk.ok, true);
			assert.equal(ownedOk.normalizedRoot, normalizeHiddenRoot(solutionRoot));

			// Но сторонний проект внутри того же каталога, не входящий в configRoot/ownedChildRoots, блокирует удаление
			const foreignBlocked = validateProjectTrashTarget(solutionRoot, {
				homeDir: fakeHome,
				configRoot,
				ownedChildRoots: [ownedCfe],
				windowProjectRoots: [configRoot, foreignSibling],
			});
			assert.equal(foreignBlocked.ok, false);
			assert.equal(foreignBlocked.reason, 'ancestor_of_other_project');
		});
	});

	test('validateProjectTrashTarget checks not_found, not_directory, and valid directory inside os.tmpdir()', () => {
		withTempDir((tmp) => {
			const fakeHome = path.join(tmp, 'home');
			const missingDir = path.join(tmp, 'does-not-exist');
			const filePath = path.join(tmp, 'file.txt');
			const validDir = path.join(tmp, 'ValidProject');

			fs.writeFileSync(filePath, 'hello', 'utf8');
			fs.mkdirSync(validDir, { recursive: true });

			const missingRes = validateProjectTrashTarget(missingDir, { homeDir: fakeHome });
			assert.equal(missingRes.ok, false);
			assert.equal(missingRes.reason, 'not_found');

			const fileRes = validateProjectTrashTarget(filePath, { homeDir: fakeHome });
			assert.equal(fileRes.ok, false);
			assert.equal(fileRes.reason, 'not_directory');

			const validRes = validateProjectTrashTarget(validDir, { homeDir: fakeHome });
			assert.equal(validRes.ok, true);
			assert.equal(validRes.normalizedRoot, normalizeHiddenRoot(validDir));
			assert.equal(validRes.reason, undefined);
		});
	});

	test('regression: ..-prefixed child directory name (..weirdName) is treated as nested, not parent traversal', () => {
		withTempDir((tmp) => {
			const fakeHome = path.join(tmp, 'home');
			const parentDir = path.join(tmp, 'ParentDir');
			const weirdChild = path.join(parentDir, '..weirdName');
			const outsideSibling = path.join(tmp, 'outside-sibling');

			fs.mkdirSync(weirdChild, { recursive: true });
			fs.mkdirSync(outsideSibling, { recursive: true });

			const trashCheck = validateProjectTrashTarget(parentDir, {
				homeDir: fakeHome,
				windowProjectRoots: [weirdChild],
			});
			assert.equal(trashCheck.ok, false);
			assert.equal(trashCheck.reason, 'ancestor_of_other_project');

			assert.deepEqual(
				removeHiddenRoot([parentDir, weirdChild], parentDir, { removeNested: true }),
				[]
			);
			assert.deepEqual(
				removeHiddenRoot([parentDir, weirdChild, outsideSibling], parentDir, { removeNested: true }),
				normalizeHiddenRoots([outsideSibling])
			);
		});
	});

	test('classifyTrashDeleteError accurately categorizes OS recycle bin failures', () => {
		const aborted = classifyTrashDeleteError(
			"Failed to move 'DEMOAI27' to the recycle bin (Operation was aborted)"
		);
		assert.equal(aborted.kind, 'aborted_or_shell_limit');
		assert.equal(aborted.recommendPermanentDelete, true);
		assert.ok(aborted.reasonRu.includes('Windows Shell'));

		const busy = classifyTrashDeleteError('EBUSY: resource busy or locked, rmdir D:\\DEV\\EDT\\DEMOAI27');
		assert.equal(busy.kind, 'locked_or_busy');
		assert.equal(busy.recommendPermanentDelete, false);

		const denied = classifyTrashDeleteError('EPERM: operation not permitted, unlink');
		assert.equal(denied.kind, 'permission_denied');
		assert.equal(denied.recommendPermanentDelete, false);

		const tooLong = classifyTrashDeleteError('ENAMETOOLONG: name too long (exceeds 260 chars)');
		assert.equal(tooLong.kind, 'long_path');
		assert.equal(tooLong.recommendPermanentDelete, true);

		const unknown = classifyTrashDeleteError('Some unexpected disk error');
		assert.equal(unknown.kind, 'unknown');
		assert.equal(unknown.recommendPermanentDelete, true);
		assert.ok(unknown.reasonRu.includes('Some unexpected disk error'));
	});

	test('findEdtWorkspaceRootForProject, resolveEdtExtensionMetadataRegistrationDir, resolveEmptySchemeBSlugParent и validateExtensionRemovalTarget', () => {
		withTempDir((tmp) => {
			const wsRoot = path.join(tmp, 'FSD');
			const metaDir = path.join(wsRoot, '.metadata');
			const cfgDir = path.join(wsRoot, 'cfg', 'FSD');
			const slugDir = path.join(wsRoot, 'cfe', 'fsd');
			const extDir = path.join(slugDir, 'FSD.ФСД');
			const outsideDir = path.join(tmp, 'OTHER');

			fs.mkdirSync(metaDir, { recursive: true });
			fs.mkdirSync(cfgDir, { recursive: true });
			fs.mkdirSync(extDir, { recursive: true });
			fs.mkdirSync(outsideDir, { recursive: true });

			assert.equal(findEdtWorkspaceRootForProject(extDir), path.resolve(wsRoot));
			assert.equal(findEdtWorkspaceRootForProject(extDir, cfgDir), path.resolve(wsRoot));
			assert.equal(findEdtWorkspaceRootForProject(outsideDir), undefined);

			const regDir = resolveEdtExtensionMetadataRegistrationDir(wsRoot, 'FSD.ФСД');
			assert.equal(
				regDir,
				path.join(path.resolve(wsRoot), '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects', 'FSD.ФСД')
			);
			assert.equal(resolveEdtExtensionMetadataRegistrationDir(wsRoot, '../evil'), undefined);
			assert.equal(resolveEdtExtensionMetadataRegistrationDir(wsRoot, 'a/b'), undefined);
			assert.equal(resolveEdtExtensionMetadataRegistrationDir(wsRoot, ''), undefined);

			// Непустой slug-каталог не удаляется
			assert.equal(resolveEmptySchemeBSlugParent(extDir, wsRoot), undefined);
			fs.rmSync(extDir, { recursive: true, force: true });
			assert.equal(resolveEmptySchemeBSlugParent(extDir, wsRoot), path.resolve(slugDir));

			// Восстанавливаем для validateExtensionRemovalTarget
			fs.mkdirSync(extDir, { recursive: true });
			assert.equal(
				validateExtensionRemovalTarget({ extRoot: extDir, solutionRoot: wsRoot, configRoot: cfgDir }).ok,
				true
			);
			assert.equal(
				validateExtensionRemovalTarget({ extRoot: wsRoot, solutionRoot: wsRoot, configRoot: cfgDir }).ok,
				false
			);
			assert.equal(
				validateExtensionRemovalTarget({ extRoot: cfgDir, solutionRoot: wsRoot, configRoot: cfgDir }).ok,
				false
			);
			assert.equal(
				validateExtensionRemovalTarget({ extRoot: outsideDir, solutionRoot: wsRoot, configRoot: cfgDir }).ok,
				false
			);
		});
	});

	const ECLIPSE_BEGIN = Buffer.from([
		0x40, 0xb1, 0x8b, 0x81, 0x23, 0xbc, 0x00, 0x14, 0x1a, 0x25, 0x96, 0xe7, 0xa3, 0x93, 0xbe, 0x1e,
	]);
	const ECLIPSE_END = Buffer.from([
		0xc0, 0x58, 0xfb, 0xf3, 0x23, 0xbc, 0x00, 0x14, 0x1a, 0x51, 0xf3, 0x8c, 0x7b, 0xbb, 0x77, 0xc6,
	]);
	function encodeEclipseLocation(utfString: string, trailer: Buffer = Buffer.alloc(0)): Buffer {
		const strBuf = Buffer.from(utfString, 'utf8');
		const lenBuf = Buffer.alloc(2);
		lenBuf.writeUInt16BE(strBuf.length, 0);
		return Buffer.concat([ECLIPSE_BEGIN, lenBuf, strBuf, trailer, ECLIPSE_END]);
	}

	test('parseEclipseDotLocation parses URI//file:, Cyrillic, POSIX, raw OS paths, multi-chunk, and rejects malformed/empty', () => {
		if (process.platform === 'win32') {
			assert.equal(
				parseEclipseDotLocation(encodeEclipseLocation('URI//file:/D:/DEV/EDT/FSD/FSD.%D0%A4%D0%A1%D0%94')),
				'D:\\DEV\\EDT\\FSD\\FSD.ФСД'
			);
			assert.equal(
				parseEclipseDotLocation(encodeEclipseLocation('URI//file:///D:/DEV/EDT/FSD/cfe/fsd/FSD.%D0%A4%D0%A1%D0%94')),
				'D:\\DEV\\EDT\\FSD\\cfe\\fsd\\FSD.ФСД'
			);
		}
		assert.equal(
			parseEclipseDotLocation(encodeEclipseLocation('URI//file:///home/dev/ws/FSD.%D0%A4%D0%A1%D0%94')),
			'/home/dev/ws/FSD.ФСД'
		);
		assert.equal(
			parseEclipseDotLocation(encodeEclipseLocation('D:\\DEV\\EDT\\FSD\\FSD.ФСД')),
			'D:\\DEV\\EDT\\FSD\\FSD.ФСД'
		);
		assert.equal(parseEclipseDotLocation(encodeEclipseLocation('')), undefined);
		assert.equal(parseEclipseDotLocation(Buffer.alloc(0)), undefined);
		assert.equal(parseEclipseDotLocation(Buffer.from('garbage')), undefined);
		assert.equal(parseEclipseDotLocation(Buffer.concat([ECLIPSE_BEGIN, Buffer.from([0x00, 0x50, 0x41]), ECLIPSE_END])), undefined);
		assert.equal(parseEclipseDotLocation(encodeEclipseLocation('URI//http://example.com/proj')), undefined);

		// Multi-chunk recovery (SafeChunkyInputStream.refineChunk): последний BEGIN_CHUNK перед END_CHUNK
		const stale = encodeEclipseLocation('URI//file:///old/stale').subarray(0, 20);
		const fresh = encodeEclipseLocation('URI//file:///fresh/path');
		assert.equal(parseEclipseDotLocation(Buffer.concat([stale, fresh])), '/fresh/path');
	});

	test('resolveRegisteredEdtProjectLocation checks .location, .location.bak, then falls back to workspace/projectName', () => {
		withTempDir((tmp) => {
			const ws = path.join(tmp, 'WS');
			const reg = resolveEdtExtensionMetadataRegistrationDir(ws, 'FSD.ФСД');
			assert.ok(reg);
			fs.mkdirSync(reg, { recursive: true });

			// Fallback без .location
			assert.equal(
				resolveRegisteredEdtProjectLocation(ws, 'FSD.ФСД'),
				path.join(path.resolve(ws), 'FSD.ФСД')
			);

			const targetPath = path.join(tmp, 'custom', 'FSD.ФСД');
			const fileUri =
				process.platform === 'win32'
					? `URI//file:/${targetPath.replace(/\\/g, '/')}`
					: `URI//file://${targetPath}`;

			// .location.bak
			fs.writeFileSync(path.join(reg, '.location.bak'), encodeEclipseLocation(fileUri));
			assert.equal(resolveRegisteredEdtProjectLocation(ws, 'FSD.ФСД'), path.resolve(targetPath));

			// .location имеет приоритет над .location.bak
			const primaryPath = path.join(tmp, 'primary', 'FSD.ФСД');
			const primaryUri =
				process.platform === 'win32'
					? `URI//file:/${primaryPath.replace(/\\/g, '/')}`
					: `URI//file://${primaryPath}`;
			fs.writeFileSync(path.join(reg, '.location'), encodeEclipseLocation(primaryUri));
			assert.equal(resolveRegisteredEdtProjectLocation(ws, 'FSD.ФСД'), path.resolve(primaryPath));
		});
	});

	test('isClosedEdtProjectDeleteError and isEdtProjectMissingError classify 1cedtcli output', () => {
		assert.equal(
			isClosedEdtProjectDeleteError('edtsh: org.eclipse.core.internal.resources.ResourceException: Проект "FSD.ФСД" не открыт.'),
			true
		);
		assert.equal(isClosedEdtProjectDeleteError('ResourceException: Project "Demo" is not open.'), true);
		assert.equal(isClosedEdtProjectDeleteError('DT project "Demo" not correctly started'), true);
		assert.equal(isClosedEdtProjectDeleteError('Some other error'), false);

		assert.equal(isEdtProjectMissingError('Project does not exist'), true);
		assert.equal(isEdtProjectMissingError('Project not found: FSD.ФСД'), true);
		assert.equal(isEdtProjectMissingError('Не найдено проекта FSD.ФСД'), true);
		assert.equal(isEdtProjectMissingError('Проект "FSD.ФСД" не существует.'), true);
		assert.equal(isEdtProjectMissingError('Проект "FSD.ФСД" не открыт.'), false);
	});

	test('materializeMinimalEdtProjectStub creates standalone stub, cleans up safely, preserves existing files, and guards workspace root', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'edt-stub-test-'));
		try {
			const ws = path.join(tmp, 'WS');
			const missingProj = path.join(ws, 'FSD.ФСД');
			fs.mkdirSync(ws, { recursive: true });

			// Защита: нельзя создавать заглушку в самом workspace или родителе workspace
			const onWs = await materializeMinimalEdtProjectStub({
				targetDir: ws,
				workspaceDir: ws,
				projectName: 'WS',
			});
			assert.equal(onWs.created, false);
			const onParent = await materializeMinimalEdtProjectStub({
				targetDir: tmp,
				workspaceDir: ws,
				projectName: 'TMP',
			});
			assert.equal(onParent.created, false);

			// Полное создание и удаление отсутствующего каталога
			const stub = await materializeMinimalEdtProjectStub({
				targetDir: missingProj,
				workspaceDir: ws,
				projectName: 'A&B<C>',
				runtimeVersion: '8.3.27',
			});
			assert.equal(stub.created, true);
			const dotProj = fs.readFileSync(path.join(missingProj, '.project'), 'utf8');
			assert.ok(dotProj.includes('<name>A&amp;B&lt;C&gt;</name>'));
			assert.ok(dotProj.includes('com._1c.g5.v8.dt.core.V8ConfigurationNature'));
			const pmf = fs.readFileSync(path.join(missingProj, 'DT-INF', 'PROJECT.PMF'), 'utf8');
			assert.ok(pmf.includes('Runtime-Version: 8.3.27'));
			assert.ok(!pmf.includes('Base-Project'));
			assert.ok(fs.existsSync(path.join(missingProj, 'src', 'Configuration', 'Configuration.mdo')));

			await stub.cleanup();
			await stub.cleanup(); // idempotent
			assert.equal(fs.existsSync(missingProj), false);

			// Частичное создание: существующие файлы не перезаписываются и не удаляются при cleanup
			const partialProj = path.join(ws, 'Partial');
			fs.mkdirSync(partialProj, { recursive: true });
			const userFile = path.join(partialProj, 'keep.txt');
			fs.writeFileSync(userFile, 'user-data', 'utf8');
			const existingPmfDir = path.join(partialProj, 'DT-INF');
			fs.mkdirSync(existingPmfDir, { recursive: true });
			const existingPmf = path.join(existingPmfDir, 'PROJECT.PMF');
			fs.writeFileSync(existingPmf, 'Manifest-Version: 1.0\nRuntime-Version: 8.5.1\n', 'utf8');

			const partialStub = await materializeMinimalEdtProjectStub({
				targetDir: partialProj,
				workspaceDir: ws,
				projectName: 'Partial',
			});
			assert.equal(partialStub.created, true);
			assert.ok(fs.readFileSync(existingPmf, 'utf8').includes('8.5.1'));

			await partialStub.cleanup();
			assert.equal(fs.existsSync(userFile), true);
			assert.equal(fs.existsSync(existingPmf), true);
			assert.equal(fs.existsSync(path.join(partialProj, '.project')), false);
			assert.equal(fs.existsSync(path.join(partialProj, 'src')), false);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
