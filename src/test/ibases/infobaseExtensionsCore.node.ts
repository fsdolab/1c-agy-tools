/**
 * Unit-тесты (чистый Node, без vscode) для ядра мастера импорта конфигурации и расширений из ИБ
 * (`infobaseExtensionsCore.ts`) и флага `--version` в `buildEdtImportArgs`.
 *
 * Запуск: node --test out/test/ibases/infobaseExtensionsCore.node.js
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import {
	HEAVY_IB_DUMP_TIMEOUT_MS,
	INDEPENDENT_EXTENSIONS_WARNING,
	buildDesignerDumpAllExtensionsArgs,
	buildDesignerListExtensionsArgs,
	buildIbcmdListExtensionsArgs,
	classifyExtensionRows,
	defaultExtensionProjectName,
	detectBaseProjectDeploymentLayout,
	extensionListCacheKey,
	findDumpedExtensionDir,
	formatDumpConfigFailure,
	formatElapsedDuration,
	isNonEmptyOrProjectDirectory,
	parseInfobaseExtensionsOutput,
	planEdtExtensionsImport,
	reclassifyExtensionRows,
	recomputeExtensionProjectNames,
	resolveExtensionTargetLayout,
	resolveStagingBaseDir,
	toEdtShortRuntimeVersion,
	validateImportForm,
	type BaseProjectOption,
	type InfobaseExtensionRow,
} from '../../features/ibases/infobaseExtensionsCore';
import { buildEdtImportArgs } from '../../features/repoSync/repoSyncCore';

function makeBaseProject(overrides: Partial<BaseProjectOption> = {}): BaseProjectOption {
	const solutionRoot = path.resolve('/ws/DEMOAI27');
	return {
		id: 'bp-demo',
		name: 'DEMOAI27',
		edtProjectName: 'DEMOAI27',
		solutionRoot,
		configRoot: path.join(solutionRoot, 'cfg', 'DEMOAI27'),
		edtWorkspaceDir: solutionRoot,
		defaultExtensionsDir: path.join(solutionRoot, 'cfe'),
		hasCfeDir: true,
		runtimeVersion: '8.3.27',
		existingExtensionNames: ['ОсновноеРасширение', 'ВесТоваров'],
		existingExtensionProjectNames: ['DEMOAI27.ОсновноеРасширение', 'DEMOAI27.ВесТоваров'],
		...overrides,
	};
}

describe('infobaseExtensionsCore (pure Node)', () => {
	test('parseInfobaseExtensionsOutput: BOM, CRLF, дедупликация, сортировка и ibcmd key:value', () => {
		const rawDesigner = '\uFEFFВесТоваров\r\nОсновноеРасширение\r\nвесТоваров\r\n\r\nИнтеграцияБ24\r\nКолонтитулы\r\n';
		const parsed = parseInfobaseExtensionsOutput(rawDesigner);
		assert.deepEqual(parsed, ['ВесТоваров', 'ИнтеграцияБ24', 'Колонтитулы', 'ОсновноеРасширение']);

		const rawIbcmd = [
			'name: Колонтитулы',
			'purpose: Customization',
			'---',
			'Имя: ИнтеграцияБ24',
			'name: Колонтитулы',
		].join('\n');
		assert.deepEqual(parseInfobaseExtensionsOutput(rawIbcmd), ['ИнтеграцияБ24', 'Колонтитулы']);
		assert.deepEqual(parseInfobaseExtensionsOutput('   \r\n  '), []);
	});

	test('CLI-билдеры: /DumpDBCfgList, ibcmd extension list, -AllExtensions и buildEdtImportArgs --version', () => {
		const listArgs = buildDesignerListExtensionsArgs({
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			creds: { user: 'admin', password: 'secret' },
			outLogPath: '/tmp/ext.log',
		});
		assert.deepEqual(listArgs, [
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\DEMOAI27',
			'/N',
			'admin',
			'/P',
			'secret',
			'/DumpDBCfgList',
			'-AllExtensions',
			'/Out',
			'/tmp/ext.log',
		]);

		const ibcmdArgs = buildIbcmdListExtensionsArgs({
			dbPath: 'C:\\Bases\\Demo',
			creds: { user: 'Админ', password: 'pw' },
		});
		assert.deepEqual(ibcmdArgs, [
			'extension',
			'list',
			'--db-path=C:\\Bases\\Demo',
			'--user=Админ',
			'--password=pw',
		]);

		const dumpAllArgs = buildDesignerDumpAllExtensionsArgs({
			connect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			creds: { user: 'admin' },
			dumpDir: '/tmp/all-ext',
			outLogPath: '/tmp/dump.log',
		});
		assert.ok(dumpAllArgs.includes('/DumpConfigToFiles'));
		assert.ok(dumpAllArgs.includes('-AllExtensions'));

		const edtArgs = buildEdtImportArgs({
			edtWorkspaceDir: '/ws',
			xmlDir: '/tmp/xml',
			edtProjectDir: '/ws/cfe/DEMOAI27.B24',
			baseProjectName: 'DEMOAI27',
			version: '8.3.27',
		});
		assert.deepEqual(edtArgs, [
			'-data',
			'/ws',
			'-command',
			'import',
			'--configuration-files',
			'/tmp/xml',
			'--project',
			'/ws/cfe/DEMOAI27.B24',
			'--version',
			'8.3.27',
			'--base-project-name',
			'DEMOAI27',
		]);

		const independentEdtArgs = buildEdtImportArgs({
			edtWorkspaceDir: '/ws',
			xmlDir: '/tmp/xml',
			edtProjectDir: '/ws/B24',
			version: '8.5.1',
		});
		assert.equal(independentEdtArgs.includes('--base-project-name'), false);
		assert.equal(toEdtShortRuntimeVersion('8.3.27.2214'), '8.3.27');
		assert.equal(toEdtShortRuntimeVersion('auto'), undefined);
	});

	test('defaultExtensionProjectName и recomputeExtensionProjectNames сохраняют ручные правки', () => {
		assert.equal(defaultExtensionProjectName('ВесТоваров', 'DEMO27'), 'DEMO27.ВесТоваров');
		assert.equal(defaultExtensionProjectName('ВесТоваров', ''), 'ВесТоваров');

		const rows: InfobaseExtensionRow[] = [
			{ extName: 'ВесТоваров', projectName: 'OLD.ВесТоваров', checked: true, manualProjectName: false, status: 'new' },
			{ extName: 'ИнтеграцияБ24', projectName: 'CustomB24', checked: true, manualProjectName: true, status: 'new' },
		];
		const updated = recomputeExtensionProjectNames(rows, 'NEW');
		assert.equal(updated[0].projectName, 'NEW.ВесТоваров');
		assert.equal(updated[1].projectName, 'CustomB24');
	});

	test('resolveExtensionTargetLayout и planEdtExtensionsImport: cfe/, Workspace EDT и независимый режим', () => {
		const cfeBase = makeBaseProject();
		const cfeLayout = resolveExtensionTargetLayout(cfeBase);
		assert.equal(cfeLayout.edtWorkspaceDir, cfeBase.solutionRoot);
		assert.equal(cfeLayout.targetExtensionsDir, path.join(cfeBase.solutionRoot, 'cfe'));
		assert.equal(cfeLayout.baseProjectName, 'DEMOAI27');

		const wsRoot = path.resolve('/edt/DEMO27MRGEDT');
		const wsBase = makeBaseProject({
			id: 'bp-mrg',
			name: 'DEMO27MRGEDT',
			edtProjectName: 'DEMO27MRGEDT',
			solutionRoot: wsRoot,
			configRoot: path.join(wsRoot, 'DEMO27MRGEDT'),
			edtWorkspaceDir: wsRoot,
			defaultExtensionsDir: wsRoot,
			hasCfeDir: false,
			runtimeVersion: '8.5.1',
		});
		const wsPlan = planEdtExtensionsImport({
			baseProject: wsBase,
			selectedExtensions: [{ extName: 'ИнтеграцияБ24', projectName: 'DEMO27MRGEDT.ИнтеграцияБ24' }],
		});
		assert.equal(wsPlan.edtWorkspaceDir, wsRoot);
		assert.equal(wsPlan.targetExtensionsDir, wsRoot);
		assert.equal(wsPlan.runtimeVersion, '8.5.1');
		assert.equal(wsPlan.extensions[0].projectDir, path.join(wsRoot, 'DEMO27MRGEDT.ИнтеграцияБ24'));
		assert.equal(wsPlan.extensions[0].baseProjectName, 'DEMO27MRGEDT');

		const indepDir = path.resolve('/edt/Standalone');
		const indepPlan = planEdtExtensionsImport({
			baseProject: undefined,
			customTargetDir: indepDir,
			runtimeVersion: '8.3.27.2214',
			selectedExtensions: [{ extName: 'ИнтеграцияБ24', projectName: 'ИнтеграцияБ24' }],
		});
		assert.equal(indepPlan.baseProjectName, undefined);
		assert.equal(indepPlan.extensions[0].baseProjectName, undefined);
		assert.equal(indepPlan.edtWorkspaceDir, indepDir);
		assert.equal(indepPlan.extensions[0].projectDir, path.join(indepDir, 'ИнтеграцияБ24'));
		assert.equal(indepPlan.runtimeVersion, '8.3.27');
	});

	test('classifyExtensionRows и reclassifyExtensionRows: режимы configuration / extensions, existing и conflict', () => {
		const bp = makeBaseProject();
		const cfgRows = classifyExtensionRows({
			ibExtensions: ['ВесТоваров', 'ИнтеграцияБ24'],
			mode: 'configuration',
			basePrefix: 'DEMO27',
		});
		assert.equal(cfgRows.every((r) => r.checked), true);
		assert.equal(cfgRows[0].projectName, 'DEMO27.ВесТоваров');

		const extRows = classifyExtensionRows({
			ibExtensions: ['ВесТоваров', 'ИнтеграцияБ24', 'Конфликт'],
			mode: 'extensions',
			basePrefix: bp.edtProjectName,
			existingExtensionNames: bp.existingExtensionNames,
			existingExtensionProjectNames: bp.existingExtensionProjectNames,
			targetExtensionsDir: bp.defaultExtensionsDir,
			edtWorkspaceDir: bp.edtWorkspaceDir,
			dirExists: (d) => d.endsWith('DEMOAI27.Конфликт'),
		});
		const byName = new Map(extRows.map((r) => [r.extName, r]));
		assert.equal(byName.get('ВесТоваров')?.status, 'existing');
		assert.equal(byName.get('ВесТоваров')?.checked, false);
		assert.equal(byName.get('ИнтеграцияБ24')?.status, 'new');
		assert.equal(byName.get('ИнтеграцияБ24')?.checked, true);
		assert.equal(byName.get('Конфликт')?.status, 'conflict');
		assert.equal(byName.get('Конфликт')?.checked, false);

		const reclassified = reclassifyExtensionRows({
			rows: extRows,
			basePrefix: undefined,
			resetCheckedByStatus: true,
		});
		assert.equal(reclassified.every((r) => r.status === 'new' && r.checked), true);
		assert.equal(reclassified.find((r) => r.extName === 'ВесТоваров')?.projectName, 'ВесТоваров');
	});

	test('validateImportForm: DEMOAI27-STR блок, предупреждение о независимых проектах, дубли и allowOverwrite', () => {
		const blocked = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
			checkInfobaseSafety: (c) => (c.includes('DEMOAI27-STR') ? 'Запрещён доступ к сервисной ИБ' : undefined),
			customTargetDir: '/edt/Standalone',
			extensions: [{ extName: 'B24', projectName: 'B24', checked: true, manualProjectName: false, status: 'new' }],
		});
		assert.equal(blocked.valid, false);
		assert.ok(blocked.errors.some((e) => e.includes('DEMOAI27-STR') || e.includes('сервисной')));

		const noBase = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			customTargetDir: '/edt/Standalone',
			extensions: [{ extName: 'B24', projectName: 'B24', checked: true, manualProjectName: false, status: 'new' }],
		});
		assert.equal(noBase.valid, true);
		assert.ok(noBase.warnings.includes(INDEPENDENT_EXTENSIONS_WARNING));

		const emptyChecked = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			baseProject: makeBaseProject(),
			extensions: [{ extName: 'B24', projectName: 'DEMOAI27.B24', checked: false, manualProjectName: false, status: 'new' }],
		});
		assert.equal(emptyChecked.valid, false);
		assert.ok(emptyChecked.errors.some((e) => e.includes('хотя бы одно')));

		const dup = validateImportForm({
			mode: 'configuration',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			projectName: 'DEMO27',
			workspaceMode: 'newWorkspace',
			baseDir: '/edt',
			extensions: [
				{ extName: 'A', projectName: 'Same', checked: true, manualProjectName: true, status: 'new' },
				{ extName: 'B', projectName: 'same', checked: true, manualProjectName: true, status: 'new' },
			],
		});
		assert.equal(dup.valid, false);
		assert.ok(dup.errors.some((e) => e.includes('Дублируется')));

		const conflictBlocked = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			baseProject: makeBaseProject(),
			extensions: [
				{ extName: 'B24', projectName: 'DEMOAI27.B24', checked: true, manualProjectName: false, status: 'conflict' },
			],
			allowOverwrite: false,
		});
		assert.equal(conflictBlocked.valid, false);
		assert.deepEqual(conflictBlocked.conflicts, ['DEMOAI27.B24']);
		assert.ok(
			conflictBlocked.warnings.some((w) => w.includes(path.join(path.resolve('/ws/DEMOAI27'), 'cfe'))),
			'предупреждение о конфликте должно содержать путь каталога на диске'
		);

		const conflictAllowed = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
			baseProject: makeBaseProject(),
			extensions: [
				{ extName: 'B24', projectName: 'DEMOAI27.B24', checked: true, manualProjectName: false, status: 'conflict' },
			],
			allowOverwrite: true,
		});
		assert.equal(conflictAllowed.valid, true);
	});

	test('findDumpedExtensionDir, extensionListCacheKey и isNonEmptyOrProjectDirectory', () => {
		const found = findDumpedExtensionDir('/tmp/dump', 'ВесТоваров', ['Колонтитулы', 'ВесТоваров']);
		assert.equal(found, path.join('/tmp/dump', 'ВесТоваров'));
		assert.equal(findDumpedExtensionDir('/tmp/dump', 'Отсутствует', ['Колонтитулы']), undefined);

		const k1 = extensionListCacheKey('Srvr="127.0.0.1"; Ref="DEMOAI27";', '8.3.27');
		const k2 = extensionListCacheKey('srvr="127.0.0.1"; ref="demoai27";', '8.3.27');
		assert.equal(k1, k2);

		// Несуществующий путь и пустая папка не считаются конфликтом перезаписи
		assert.equal(
			isNonEmptyOrProjectDirectory('/tmp/missing', {
				existsSync: () => false,
				statSync: () => {
					throw new Error('should not stat');
				},
				readdirSync: () => [],
			}),
			false
		);
		assert.equal(
			isNonEmptyOrProjectDirectory('/tmp/empty', {
				existsSync: () => true,
				statSync: () => ({ isDirectory: () => true }),
				readdirSync: () => [],
			}),
			false
		);
		assert.equal(
			isNonEmptyOrProjectDirectory('/tmp/nonempty', {
				existsSync: () => true,
				statSync: () => ({ isDirectory: () => true }),
				readdirSync: () => ['.project'],
			}),
			true
		);
		assert.equal(
			isNonEmptyOrProjectDirectory('/tmp/file.txt', {
				existsSync: () => true,
				statSync: () => ({ isDirectory: () => false }),
				readdirSync: () => [],
			}),
			true
		);
	});

	test('resolveStagingBaseDir, formatElapsedDuration и formatDumpConfigFailure (ERP/крупные ИБ)', () => {
		assert.equal(HEAVY_IB_DUMP_TIMEOUT_MS, 3_600_000);
		assert.equal(resolveStagingBaseDir('', '/fallback'), '/fallback');
		const wsDir = path.resolve('/work/ERP_Project');
		assert.equal(resolveStagingBaseDir(wsDir, '/fallback'), path.dirname(wsDir));

		assert.equal(formatElapsedDuration(0), '0 с');
		assert.equal(formatElapsedDuration(45_900), '45 с');
		assert.equal(formatElapsedDuration(195_000), '3 мин 15 с');

		assert.equal(
			formatDumpConfigFailure({
				operation: '1cv8 DumpConfigToFiles',
				exitCode: -1,
				timedOut: false,
				cancelled: true,
				output: '',
				durationMs: 12_000,
				timeoutMs: 3_600_000,
				binary: '1cv8.exe',
				xmlDir: 'D:\\._agytmp_1\\c',
			}),
			'Операция отменена пользователем.'
		);

		const timedOutMsg = formatDumpConfigFailure({
			operation: '1cv8 DumpConfigToFiles',
			exitCode: -1,
			timedOut: true,
			cancelled: false,
			output: '',
			durationMs: 600_000,
			timeoutMs: 600_000,
			binary: '1cv8.exe',
			xmlDir: 'D:\\._agytmp_1\\c',
			dumpedFileCount: 1234,
		});
		assert.match(timedOutMsg, /превысила лимит ожидания \(10 мин, прошло 10 мин 0 с\)/);
		assert.match(timedOutMsg, /1234/);
		assert.match(timedOutMsg, /edt\.timeoutSeconds/);

		assert.equal(
			formatDumpConfigFailure({
				operation: '1cv8 DumpConfigToFiles',
				exitCode: 1,
				timedOut: false,
				cancelled: false,
				output: '\uFEFFОшибка аутентификации\r\n',
				durationMs: 4_000,
				timeoutMs: 3_600_000,
				binary: '1cv8.exe',
				xmlDir: 'D:\\._agytmp_1\\c',
			}),
			'Ошибка аутентификации'
		);

		const emptyLogMsg = formatDumpConfigFailure({
			operation: '1cv8 DumpConfigToFiles',
			exitCode: 1,
			timedOut: false,
			cancelled: false,
			output: '\uFEFF   ',
			durationMs: 125_000,
			timeoutMs: 3_600_000,
			binary: 'C:\\Program Files\\1cv8\\8.3.27\\bin\\1cv8.exe',
			xmlDir: 'D:\\._agytmp_1\\c',
			dumpedFileCount: 879,
		});
		assert.match(emptyLogMsg, /кодом 1/);
		assert.match(emptyLogMsg, /2 мин 5 с/);
		assert.match(emptyLogMsg, /879/);
		assert.match(emptyLogMsg, /8\.3\.27\\bin\\1cv8\.exe/);
		assert.match(emptyLogMsg, /\._agytmp_1\\c/);
		assert.match(emptyLogMsg, /260 символов/);
	});

	test('Схема Б (grouped) без созданной cfe/: автоопределение по cfg/ и .env, путь cfe/<slug>/<Проект> и уникальность slug', () => {
		const fsdRoot = path.resolve('/ws/FSD');
		const cfgRoot = path.join(fsdRoot, 'cfg', 'FSD');

		assert.equal(
			detectBaseProjectDeploymentLayout({ solutionRoot: fsdRoot, configRoot: cfgRoot, hasCfeDir: false }),
			'grouped'
		);
		assert.equal(
			detectBaseProjectDeploymentLayout({
				solutionRoot: fsdRoot,
				configRoot: path.join(fsdRoot, 'FSD'),
				hasCfeDir: false,
				envProjectLayout: 'grouped',
			}),
			'grouped'
		);
		assert.equal(
			detectBaseProjectDeploymentLayout({
				solutionRoot: fsdRoot,
				configRoot: path.join(fsdRoot, 'FSD'),
				hasCfeDir: false,
			}),
			'flat'
		);

		const fsdBase = makeBaseProject({
			id: 'bp-fsd',
			name: 'FSD',
			edtProjectName: 'FSD',
			solutionRoot: fsdRoot,
			configRoot: cfgRoot,
			edtWorkspaceDir: fsdRoot,
			defaultExtensionsDir: fsdRoot,
			hasCfeDir: false,
			deploymentLayout: 'grouped',
			runtimeVersion: '8.3.27',
			existingExtensionNames: [],
			existingExtensionProjectNames: [],
		});

		const groupedLayout = resolveExtensionTargetLayout(fsdBase);
		assert.equal(groupedLayout.targetExtensionsDir, path.join(fsdRoot, 'cfe'));
		assert.equal(groupedLayout.deploymentLayout, 'grouped');

		const customSubdir = path.join(fsdRoot, 'cfe', 'custom');
		const customLayout = resolveExtensionTargetLayout(fsdBase, customSubdir);
		assert.equal(customLayout.targetExtensionsDir, customSubdir);
		assert.equal(customLayout.deploymentLayout, 'flat');

		const groupedPlan = planEdtExtensionsImport({
			baseProject: fsdBase,
			selectedExtensions: [
				{ extName: 'ФСД', projectName: 'FSD.ФСД' },
				{ extName: 'fsd', projectName: 'FSD.fsd' },
			],
		});
		assert.equal(groupedPlan.deploymentLayout, 'grouped');
		assert.equal(groupedPlan.extensions[0].slug, 'fsd');
		assert.equal(groupedPlan.extensions[0].projectDir, path.join(fsdRoot, 'cfe', 'fsd', 'FSD.ФСД'));
		assert.equal(groupedPlan.extensions[1].slug, 'fsd-2');
		assert.equal(groupedPlan.extensions[1].projectDir, path.join(fsdRoot, 'cfe', 'fsd-2', 'FSD.fsd'));

		const expectedExtDir = path.join(fsdRoot, 'cfe', 'fsd', 'FSD.ФСД');
		const rows = classifyExtensionRows({
			ibExtensions: ['ФСД'],
			mode: 'extensions',
			basePrefix: 'FSD',
			deploymentLayout: 'grouped',
			targetExtensionsDir: path.join(fsdRoot, 'cfe'),
			edtWorkspaceDir: fsdRoot,
			dirExists: (d) => d === expectedExtDir,
		});
		assert.equal(rows[0].slug, 'fsd');
		assert.equal(rows[0].status, 'conflict');
		assert.equal(rows[0].existingPath, expectedExtDir);

		const extConflictValidation = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="FSD";',
			baseProject: fsdBase,
			extensions: [{ extName: 'ФСД', projectName: 'FSD.ФСД', checked: true, manualProjectName: false, status: 'new' }],
			dirExists: (d) => d === expectedExtDir,
		});
		assert.equal(extConflictValidation.valid, false);
		assert.deepEqual(extConflictValidation.conflicts, ['FSD.ФСД']);

		const expectedCfgDir = path.join(fsdRoot, 'cfg', 'FSD');
		const cfgGroupedValidation = validateImportForm({
			mode: 'configuration',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="FSD";',
			projectName: 'FSD',
			workspaceMode: 'newWorkspace',
			deploymentLayout: 'grouped',
			baseDir: path.resolve('/ws'),
			extensions: [{ extName: 'ФСД', projectName: 'FSD.ФСД', checked: true, manualProjectName: false, status: 'new' }],
			dirExists: (d) => d === expectedCfgDir || d === expectedExtDir,
		});
		assert.equal(cfgGroupedValidation.valid, false);
		assert.deepEqual(cfgGroupedValidation.conflicts, ['FSD', 'FSD.ФСД']);

		// Конфликт только в .metadata/ (на диске папки нет) -> точное предупреждение
		const metaOnlyValidation = validateImportForm({
			mode: 'extensions',
			infobaseConnect: 'Srvr="127.0.0.1";Ref="FSD";',
			baseProject: fsdBase,
			extensions: [{ extName: 'ФСД', projectName: 'FSD.ФСД', checked: true, manualProjectName: false, status: 'conflict' }],
			dirExists: () => false,
			isRegistered: (_ws, proj) => proj === 'FSD.ФСД',
		});
		assert.equal(metaOnlyValidation.valid, false);
		assert.deepEqual(metaOnlyValidation.conflicts, ['FSD.ФСД']);
		assert.ok(metaOnlyValidation.warnings.some((w) => w.includes('.metadata/') && w.includes('на диске отсутствуют')));
	});
});
