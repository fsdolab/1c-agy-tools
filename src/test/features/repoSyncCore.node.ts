import * as assert from 'node:assert/strict';
import * as fssync from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	buildDesignerDumpXmlArgs,
	buildDesignerLoadXmlArgs,
	buildDesignerRepoUpdateArgs,
	buildEdtExportArgs,
	buildEdtImportArgs,
	extractGitlabProjectPath,
	generateGitlabSyncYaml,
	maskSecrets,
	parseGitlabOriginInfo,
	parseIbConnectionArgs,
	projectSecretKey,
	readEdtProjectName,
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
