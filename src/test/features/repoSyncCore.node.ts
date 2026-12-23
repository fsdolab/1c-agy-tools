import * as assert from 'node:assert/strict';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	analyzeExclusiveLockFailure,
	buildDesignerDumpXmlArgs,
	buildDesignerLoadXmlArgs,
	buildDesignerRepoUpdateArgs,
	buildDesignerUpdateDbOnlyArgs,
	buildEdtExportArgs,
	buildEdtImportArgs,
	computeEdtSourceFingerprint,
	extractGitlabProjectPath,
	generateGitlabSyncYaml,
	isEdtFingerprintMatch,
	maskSecrets,
	normalizeConnectionKey,
	parseGitlabOriginInfo,
	parseIbConnectionArgs,
	projectSecretKey,
	readEdtProjectName,
	isPlaceholderIbConnection,
	repoExtEnabledEnvKey,
	repoExtSlugKey,
	repoExtUrlEnvKey,
	resolveRepoSyncExtensions,
	serializeRepoSyncExtensionsEnv,
} from '../../features/repoSync/repoSyncCore';

test('parseIbConnectionArgs: разбирает Srvr/Ref, File, прямую строку и файловые пути Windows/UNC/Linux', () => {
	assert.deepEqual(parseIbConnectionArgs('Srvr="127.0.0.1";Ref="MyBase-STR";'), [
		'/S',
		'127.0.0.1\\MyBase-STR',
	]);
	assert.deepEqual(parseIbConnectionArgs('127.0.0.1\\MyBase-DEV'), [
		'/S',
		'127.0.0.1\\MyBase-DEV',
	]);
	assert.deepEqual(parseIbConnectionArgs('127.0.0.1/MyBase-DEV'), [
		'/S',
		'127.0.0.1/MyBase-DEV',
	]);
	assert.deepEqual(parseIbConnectionArgs('/F ./build/ib'), ['/F', './build/ib']);
	assert.deepEqual(parseIbConnectionArgs('C:\\Bases\\DevBase'), ['/F', 'C:\\Bases\\DevBase']);
	assert.deepEqual(parseIbConnectionArgs('\\\\1c-srv\\bases\\DevBase'), ['/F', '\\\\1c-srv\\bases\\DevBase']);
	assert.deepEqual(parseIbConnectionArgs('/tmp/local_ib'), ['/F', '/tmp/local_ib']);
	assert.deepEqual(parseIbConnectionArgs('/srv/1c/devbase'), ['/F', '/srv/1c/devbase']);
	assert.deepEqual(parseIbConnectionArgs('/files/ib'), ['/F', '/files/ib']);
	assert.deepEqual(parseIbConnectionArgs('/F/tmp/ib'), ['/F', '/tmp/ib']);
	assert.deepEqual(parseIbConnectionArgs('/S127.0.0.1\\MyBase'), ['/S', '127.0.0.1\\MyBase']);
});

test('buildDesignerRepoUpdateArgs: строит неинтерактивные аргументы для конфигурации и расширения', () => {
	const cfgArgs = buildDesignerRepoUpdateArgs({
		connectionString: 'Srvr="127.0.0.1";Ref="MyBase-STR";',
		ibUser: 'AdminUser',
		ibPassword: 'secret-ib',
		repoUrl: 'tcp://1c-repo.example.local:2042/myproject/config',
		repoUser: 'dev_user',
		repoPassword: 'secret-repo',
		outLogPath: 'C:\\temp\\update.log',
	});
	assert.ok(cfgArgs.includes('/DisableStartupDialogs'));
	assert.ok(cfgArgs.includes('/ConfigurationRepositoryUpdateCfg'));
	assert.ok(cfgArgs.includes('-Server'));
	assert.ok(cfgArgs.includes('-Dynamic-'));
	assert.ok(!cfgArgs.includes('-Extension'));

	const extArgs = buildDesignerRepoUpdateArgs({
		connectionString: '127.0.0.1\\MyBase-DEV',
		ibUser: 'AdminUser',
		ibPassword: 'secret-ib',
		repoUrl: 'tcp://1c-repo.example.local:2042/myproject/ext/main',
		repoUser: 'dev_user',
		repoPassword: 'secret-repo',
		extensionName: 'ОсновноеРасширение',
	});
	const extIdx = extArgs.indexOf('-Extension');
	assert.ok(extIdx > 0);
	assert.equal(extArgs[extIdx + 1], 'ОсновноеРасширение');
});

test('buildDesignerDumpXmlArgs и buildEdtImportArgs поддерживают инкрементальность и --base-project', () => {
	const dumpArgs = buildDesignerDumpXmlArgs({
		connectionString: 'Srvr="127.0.0.1";Ref="MyBase-STR";',
		xmlDir: './build/xml-sync/ext',
		extensionName: 'ОсновноеРасширение',
		incremental: true,
	});
	assert.ok(dumpArgs.includes('/DumpConfigToFiles'));
	assert.ok(dumpArgs.includes('-update'));
	assert.ok(dumpArgs.includes('-force'));
	assert.ok(dumpArgs.includes('-Extension'));

	const edtArgs = buildEdtImportArgs({
		edtWorkspaceDir: './build/edt-workspace',
		xmlDir: './build/xml-sync/ext',
		edtProjectDir: './cfe/ext/MyConfig.Extension',
		baseProjectName: 'MyConfig',
	});
	assert.deepEqual(edtArgs, [
		'-data',
		'./build/edt-workspace',
		'-command',
		'import',
		'--configuration-files',
		'./build/xml-sync/ext',
		'--project',
		'./cfe/ext/MyConfig.Extension',
		'--base-project-name',
		'MyConfig',
	]);
});

test('maskSecrets, readEdtProjectName и generateGitlabSyncYaml работают корректно', () => {
	assert.equal(
		maskSecrets('/P "myPass1" /ConfigurationRepositoryP "repoPass2"', ['myPass1', 'repoPass2']),
		'/P "***" /ConfigurationRepositoryP "***"'
	);

	const tmpDir = fssync.mkdtempSync(path.join(os.tmpdir(), 'edt-proj-'));
	try {
		fssync.writeFileSync(
			path.join(tmpDir, '.project'),
			'<?xml version="1.0"?><projectDescription><name>MyConfig</name></projectDescription>',
			'utf8'
		);
		assert.equal(readEdtProjectName(tmpDir), 'MyConfig');
	} finally {
		fssync.rmSync(tmpDir, { recursive: true, force: true });
	}

	const yaml = generateGitlabSyncYaml({
		targetBranch: '1C-REP',
		scope: 'ext',
		incremental: true,
		repoExtUrl: 'tcp://1c-repo.example.local:2042/myproject/ext/main',
		repoExtName: 'ОсновноеРасширение',
	});
	assert.ok(yaml.includes('sync_1c_rep'));
	assert.ok(yaml.includes('SYNC_TARGET_BRANCH: "1C-REP"'));
	assert.ok(yaml.includes('Invoke-SyncTarget'));
	assert.ok(yaml.includes('$CI_PIPELINE_SOURCE == "pipeline"'));
	assert.ok(!yaml.includes('when: manual'));

	assert.deepEqual(parseGitlabOriginInfo('git@gitlab.example.com:myorg/cfg.git'), {
		baseUrl: 'http://gitlab.example.com',
		projectPath: 'myorg/cfg',
	});
	assert.equal(extractGitlabProjectPath('git@gitlab.example.com:myorg/cfe/ext.git'), 'myorg/cfe/ext');
	assert.equal(extractGitlabProjectPath('https://gitlab.example.com/myorg/cfe/ext.git'), 'myorg/cfe/ext');
	assert.equal(extractGitlabProjectPath(''), undefined);

	const cfgTriggerYaml = generateGitlabSyncYaml({
		targetBranch: '1C-REP',
		scope: 'cfg',
		triggerProjects: ['myorg/cfe/ext'],
	});
	assert.ok(cfgTriggerYaml.includes('- trigger_extensions'));
	assert.ok(cfgTriggerYaml.includes('project: myorg/cfe/ext'));
	assert.ok(cfgTriggerYaml.includes('strategy: depend'));
	assert.ok(cfgTriggerYaml.includes('yaml_variables: false'));

	const projAKey = projectSecretKey('1c-agy-tools.repoSync.ibPassword', 'D:\\DEV\\ProjA');
	const projBKey = projectSecretKey('1c-agy-tools.repoSync.ibPassword', 'D:\\DEV\\ProjB');
	assert.notEqual(projAKey, projBKey);
	assert.equal(projAKey, projectSecretKey('1c-agy-tools.repoSync.ibPassword', 'D:/DEV/ProjA'));

	assert.deepEqual(
		buildEdtExportArgs({
			edtWorkspaceDir: './build/edt-ws',
			edtProjectName: 'MyConfig.Extension',
			xmlDir: './build/xml-dev/ext',
		}),
		[
			'-data',
			'./build/edt-ws',
			'-command',
			'export',
			'--project-name',
			'MyConfig.Extension',
			'--configuration-files',
			'./build/xml-dev/ext',
		]
	);
	assert.deepEqual(
		buildDesignerLoadXmlArgs({
			connectionString: 'Srvr="127.0.0.1";Ref="MyBase";',
			ibUser: 'admin',
			ibPassword: '123',
			xmlDir: './build/xml-dev/ext',
			extensionName: 'ОсновноеРасширение',
		}),
		[
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\MyBase',
			'/N',
			'admin',
			'/P',
			'123',
			'/LoadConfigFromFiles',
			'./build/xml-dev/ext',
			'-Extension',
			'ОсновноеРасширение',
			'/UpdateDBCfg',
		]
	);
	assert.deepEqual(
		buildDesignerLoadXmlArgs({
			connectionString: 'Srvr="127.0.0.1";Ref="MyBase";',
			ibUser: 'admin',
			ibPassword: '123',
			xmlDir: './build/xml-dev/cfg',
			files: ['./build/xml-dev/cfg/Catalogs/Организации/Forms/ФормаЭлемента/Ext/Form/Module.bsl'],
		}),
		[
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\MyBase',
			'/N',
			'admin',
			'/P',
			'123',
			'/LoadConfigFromFiles',
			'./build/xml-dev/cfg',
			'-files',
			'./build/xml-dev/cfg/Catalogs/Организации/Forms/ФормаЭлемента/Ext/Form/Module.bsl',
			'-Format',
			'Hierarchical',
			'/UpdateDBCfg',
			'-Server',
			'-Dynamic-',
		]
	);
});

test('multi-extension helpers: ключи .env, плейсхолдер ИБ, resolve и serialize с приоритетом primary', () => {
	assert.equal(repoExtSlugKey('osn-1'), 'OSN_1');
	assert.equal(repoExtSlugKey('  '), 'EXT');
	assert.equal(repoExtUrlEnvKey('osn'), 'SYNC_EXT_OSN_REPO_URL');
	assert.equal(repoExtEnabledEnvKey('vt-main'), 'SYNC_EXT_VT_MAIN_ENABLED');

	assert.equal(isPlaceholderIbConnection(''), true);
	assert.equal(isPlaceholderIbConnection('Srvr="127.0.0.1";Ref="MyBase-STR";'), true);
	assert.equal(isPlaceholderIbConnection('Srvr="127.0.0.1";Ref="DEMOAI27-STR";'), false);

	const detected = [
		{ slug: 'vt', name: 'ВесТоваров', gitDirRel: './cfe/vt', projectDirRel: './cfe/vt/DEMOAI27.ВесТоваров', isPrimary: false },
		{ slug: 'osn', name: 'ОсновноеРасширение', gitDirRel: './cfe/osn', projectDirRel: './cfe/osn/DEMOAI27.ОсновноеРасширение', isPrimary: true },
		{ slug: 'kol', name: 'Колонтитулы', gitDirRel: './cfe/kol', projectDirRel: './cfe/kol/DEMOAI27.Колонтитулы', isPrimary: false },
	];
	const resolved = resolveRepoSyncExtensions(detected, {
		SYNC_REPO_EXT_URL: 'tcp://1c-repo.example.local:2042/proj/ext/osn',
		SYNC_EXT_VT_REPO_URL: 'tcp://1c-repo.example.local:2042/proj/ext/vt',
		SYNC_EXT_KOL_ENABLED: 'false',
	});
	assert.equal(resolved.length, 3);
	assert.equal(resolved[0].enabled, true);
	assert.equal(resolved[0].repoUrl, 'tcp://1c-repo.example.local:2042/proj/ext/vt');
	assert.equal(resolved[1].enabled, true);
	assert.equal(resolved[1].repoUrl, 'tcp://1c-repo.example.local:2042/proj/ext/osn');
	assert.equal(resolved[2].enabled, false);
	assert.equal(resolved[2].repoUrl, '');

	const resolvedOverride = resolveRepoSyncExtensions(detected, {
		SYNC_REPO_EXT_URL: 'tcp://1c-repo.example.local:2042/proj/ext/legacy',
		SYNC_EXT_OSN_REPO_URL: 'tcp://1c-repo.example.local:2042/proj/ext/osn-v2',
		SYNC_EXT_OSN_ENABLED: 'false',
	});
	assert.equal(resolvedOverride[1].repoUrl, 'tcp://1c-repo.example.local:2042/proj/ext/osn-v2');
	assert.equal(resolvedOverride[1].enabled, false);

	const serialized = serializeRepoSyncExtensionsEnv(resolved);
	assert.equal(serialized.SYNC_EXT_VT_REPO_URL, 'tcp://1c-repo.example.local:2042/proj/ext/vt');
	assert.equal(serialized.SYNC_EXT_VT_ENABLED, 'true');
	assert.equal(serialized.SYNC_EXT_OSN_REPO_URL, 'tcp://1c-repo.example.local:2042/proj/ext/osn');
	assert.equal(serialized.SYNC_EXT_OSN_ENABLED, 'true');
	assert.equal(serialized.SYNC_EXT_KOL_ENABLED, 'false');
	assert.equal(serialized.SYNC_REPO_EXT_NAME, 'ОсновноеРасширение');
	assert.equal(serialized.SYNC_EXT_GIT_DIR, './cfe/osn');
	assert.equal(serialized.SYNC_EXT_EDT_DIR, './cfe/osn/DEMOAI27.ОсновноеРасширение');
	assert.equal(serialized.SYNC_REPO_EXT_URL, 'tcp://1c-repo.example.local:2042/proj/ext/osn');
});

test('analyzeExclusiveLockFailure: различает только фоновые задания, пользовательские сеансы, английский лог и успех', () => {
	const bgOnly = analyzeExclusiveLockFailure(
		'Обновление конфигурации базы данных Обработка структуры базы данных... Сбор служебной информации... Ошибка исключительной блокировки информационной базы. База данных заблокирована: компьютер: pc-1c-ai, сеанс : 19163, начат: 22.12.2026 в 17:24:51, приложение: Фоновое задание; компьютер: pc-1c-ai, сеанс : 19162, начат: 22.12.2026 в 17:24:51, приложение: Фоновое задание'
	);
	assert.equal(bgOnly.isExclusiveLock, true);
	assert.equal(bgOnly.hasUpdateDbStage, true);
	assert.equal(bgOnly.onlyBackgroundJobs, true);
	assert.equal(bgOnly.hasUserSessions, false);
	assert.deepEqual(bgOnly.blockingApps, ['Фоновое задание', 'Фоновое задание']);

	const mixed = analyzeExclusiveLockFailure(
		'Ошибка исключительной блокировки информационной базы. База данных заблокирована: компьютер: pc-1, сеанс : 1, приложение: Фоновое задание; компьютер: pc-2, сеанс : 2, приложение: Тонкий клиент'
	);
	assert.equal(mixed.isExclusiveLock, true);
	assert.equal(mixed.onlyBackgroundJobs, false);
	assert.equal(mixed.hasUserSessions, true);
	assert.deepEqual(mixed.blockingApps, ['Фоновое задание', 'Тонкий клиент']);

	const english = analyzeExclusiveLockFailure(
		'Database configuration update. Exclusive lock error. Database is locked: computer: srv, session: 5, application: Background job'
	);
	assert.equal(english.isExclusiveLock, true);
	assert.equal(english.hasUpdateDbStage, true);
	assert.equal(english.onlyBackgroundJobs, true);
	assert.equal(english.hasUserSessions, false);

	const ok = analyzeExclusiveLockFailure('Обновление конфигурации базы данных успешно завершено.');
	assert.equal(ok.isExclusiveLock, false);
	assert.equal(ok.onlyBackgroundJobs, false);
	assert.equal(ok.hasUserSessions, false);
	assert.deepEqual(ok.blockingApps, []);
});

test('buildDesignerLoadXmlArgs (sessionTerminate) и buildDesignerUpdateDbOnlyArgs формируют -SessionTerminate force', () => {
	assert.deepEqual(
		buildDesignerLoadXmlArgs({
			connectionString: 'Srvr="127.0.0.1";Ref="MyBase";',
			ibUser: 'admin',
			ibPassword: '123',
			xmlDir: './build/xml-dev/cfg',
			sessionTerminate: 'force',
			outLogPath: './build/out.log',
		}),
		[
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\MyBase',
			'/N',
			'admin',
			'/P',
			'123',
			'/LoadConfigFromFiles',
			'./build/xml-dev/cfg',
			'/UpdateDBCfg',
			'-Server',
			'-Dynamic-',
			'-SessionTerminate',
			'force',
			'/Out',
			'./build/out.log',
		]
	);

	assert.deepEqual(
		buildDesignerUpdateDbOnlyArgs({
			connectionString: 'Srvr="127.0.0.1";Ref="MyBase";',
			ibUser: 'admin',
			ibPassword: '123',
			sessionTerminate: 'force',
			outLogPath: './build/out.log',
		}),
		[
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\MyBase',
			'/N',
			'admin',
			'/P',
			'123',
			'/UpdateDBCfg',
			'-Server',
			'-Dynamic-',
			'-SessionTerminate',
			'force',
			'/Out',
			'./build/out.log',
		]
	);

	assert.deepEqual(
		buildDesignerUpdateDbOnlyArgs({
			connectionString: 'Srvr="127.0.0.1";Ref="MyBase";',
			ibUser: 'admin',
			extensionName: 'ОсновноеРасширение',
			sessionTerminate: 'force',
		}),
		[
			'DESIGNER',
			'/DisableStartupDialogs',
			'/DisableStartupMessages',
			'/DisableSplash',
			'/S',
			'127.0.0.1\\MyBase',
			'/N',
			'admin',
			'/UpdateDBCfg',
			'-Extension',
			'ОсновноеРасширение',
			'-SessionTerminate',
			'force',
		]
	);
});

test('computeEdtSourceFingerprint и isEdtFingerprintMatch: стабильность, реакция на изменение, игнор .git и смены ИБ', () => {
	const tmp = fssync.mkdtempSync(path.join(os.tmpdir(), 'edt-fp-'));
	try {
		const srcDir = path.join(tmp, 'src', 'CommonModules', 'Test');
		fssync.mkdirSync(srcDir, { recursive: true });
		fssync.mkdirSync(path.join(tmp, 'src', '.git'), { recursive: true });
		fssync.mkdirSync(path.join(tmp, 'DT-INF'), { recursive: true });
		const modPath = path.join(srcDir, 'Module.bsl');
		fssync.writeFileSync(modPath, 'Процедура Тест() КонецПроцедуры\n', 'utf8');
		fssync.writeFileSync(path.join(tmp, 'DT-INF', 'PROJECT.PMF'), 'Runtime-Version: 8.3.27\n', 'utf8');
		fssync.writeFileSync(path.join(tmp, 'src', '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

		const fp1 = computeEdtSourceFingerprint(tmp);
		assert.ok(fp1.length === 64);
		assert.equal(computeEdtSourceFingerprint(tmp), fp1);

		// Changing ignored .git must NOT affect fingerprint
		fssync.writeFileSync(path.join(tmp, 'src', '.git', 'HEAD'), 'ref: refs/heads/dev\n', 'utf8');
		assert.equal(computeEdtSourceFingerprint(tmp), fp1);

		const saved = {
			fingerprint: fp1,
			connectionKey: normalizeConnectionKey('Srvr="127.0.0.1";Ref="DEMOAI27";'),
			updatedAt: new Date().toISOString(),
		};
		assert.equal(isEdtFingerprintMatch(saved, fp1, '/S 127.0.0.1\\DEMOAI27'), true);
		assert.equal(isEdtFingerprintMatch(saved, fp1, 'Srvr="127.0.0.1";Ref="OTHER";'), false);

		// Modifying BSL source changes fingerprint
		fssync.writeFileSync(modPath, 'Процедура Тест()\n\tСообщить(1);\nКонецПроцедуры\n', 'utf8');
		const fp2 = computeEdtSourceFingerprint(tmp);
		assert.notEqual(fp2, fp1);
		assert.equal(isEdtFingerprintMatch(saved, fp2, 'Srvr="127.0.0.1";Ref="DEMOAI27";'), false);
	} finally {
		fssync.rmSync(tmp, { recursive: true, force: true });
	}
});
