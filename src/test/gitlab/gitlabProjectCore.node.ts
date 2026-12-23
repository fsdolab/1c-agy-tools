import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	buildGitlabRepoPlan,
	buildRemoteUrl,
	buildWindowsRunnerInstallScript,
	classifyImportedGitlabRepos,
	DEFAULT_GITLAB_RUNNER_URL,
	generateStandard1cGitignore,
	inspectRunnerConfigToml,
} from '../../features/gitlab/gitlabProjectCore';
import { generateGitlabSyncYaml } from '../../features/repoSync/repoSyncCore';

test('buildRemoteUrl generates SSH and HTTP URLs accurately including non-standard ports', () => {
	assert.equal(buildRemoteUrl('http://gitlab.example.local', 'demoai27/cfg', 'ssh'), 'git@gitlab.example.local:demoai27/cfg.git');
	assert.equal(buildRemoteUrl('http://gitlab.example.local:8080', 'demoai27/cfg', 'ssh'), 'ssh://git@gitlab.example.local:8080/demoai27/cfg.git');
	assert.equal(buildRemoteUrl('https://gitlab.example.com/', 'demoai27/cfg', 'http'), 'https://gitlab.example.com/demoai27/cfg.git');
});

test('buildGitlabRepoPlan adapts to Scheme B (grouped) and Scheme A (flat)', () => {
	const extensions = [
		{
			name: 'ОсновноеРасширение',
			synonym: 'ОсновноеРасширение',
			namePrefix: 'осн_',
			purpose: 'Customization',
			projectDirRel: './cfe/osn/DEMO.ОсновноеРасширение',
			srcDirRel: './cfe/osn/DEMO.ОсновноеРасширение/src',
			gitDirRel: './cfe/osn',
			slug: 'osn',
			hasGit: false,
			isPrimary: true,
		},
	];
	const grouped = buildGitlabRepoPlan({
		baseUrl: 'http://gitlab.example.local',
		groupPath: 'demoai27',
		protocol: 'ssh',
		layout: 'grouped',
		projectSlug: 'demo',
		configProjectDirRel: './cfg/DEMO',
		extensions,
	});
	assert.equal(grouped.length, 2);
	assert.equal(grouped[0].gitlabPath, 'demoai27/cfg');
	assert.equal(grouped[0].remoteUrl, 'git@gitlab.example.local:demoai27/cfg.git');
	assert.equal(grouped[1].gitlabPath, 'demoai27/cfe/osn');
	assert.equal(grouped[1].enabled, true);

	const flat = buildGitlabRepoPlan({
		baseUrl: 'http://gitlab.example.local',
		groupPath: 'demoai27',
		protocol: 'ssh',
		layout: 'flat',
		projectSlug: 'DEMO',
		configProjectDirRel: './DEMO',
		extensions,
	});
	assert.equal(flat.length, 1);
	assert.equal(flat[0].kind, 'mono');
	assert.equal(flat[0].localGitDirRel, '.');
	assert.equal(flat[0].gitlabPath, 'demoai27/demo');
});

test('classifyImportedGitlabRepos detects grouped Scheme B layout automatically', () => {
	const discovery = classifyImportedGitlabRepos(
		[
			{
				id: 2,
				name: 'osn',
				path: 'osn',
				path_with_namespace: 'demoai27/cfe/osn',
				http_url_to_repo: 'http://git/demoai27/cfe/osn.git',
				ssh_url_to_repo: 'git@git:demoai27/cfe/osn.git',
				web_url: 'http://git/demoai27/cfe/osn',
			},
			{
				id: 1,
				name: 'cfg',
				path: 'cfg',
				path_with_namespace: 'demoai27/cfg',
				http_url_to_repo: 'http://git/demoai27/cfg.git',
				ssh_url_to_repo: 'git@git:demoai27/cfg.git',
				web_url: 'http://git/demoai27/cfg',
			},
		],
		'demoai27',
		'ssh'
	);
	assert.equal(discovery.detectedLayout, 'grouped');
	assert.equal(discovery.items[0].localRelDir, './cfg');
	assert.equal(discovery.items[0].remoteUrl, 'git@git:demoai27/cfg.git');
	assert.equal(discovery.items[1].localRelDir, './cfe/osn');
	assert.equal(discovery.items[1].slug, 'osn');
});

test('runner script, gitignore and config.toml inspector behave as expected', () => {
	const ps = buildWindowsRunnerInstallScript({
		runnerDir: 'C:\\GitLab-Runner',
		downloadUrl: DEFAULT_GITLAB_RUNNER_URL,
		gitlabUrl: 'http://gitlab.example.local',
		runnerToken: 'glrt-test-123',
		runnerTag: '1c-windows',
	});
	assert.match(ps, /concurrent = 1/);
	assert.match(ps, /--executor/);
	assert.match(ps, /powershell/);
	assert.ok(!ps.includes('"--tag-list"'), 'glrt- tokens must not pass --tag-list');
	assert.doesNotMatch(ps, /[—\u2013\u2014“”«»]/, 'PowerShell 5.1 script must not contain typographic dashes or quotes');
	assert.match(ps, /UTF8Encoding\(\$false\)/, 'config.toml must be written as UTF-8 without BOM');

	if (process.platform === 'win32') {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ps-parse-'));
		try {
			for (const [label, payload] of [['bom', `\uFEFF${ps}`], ['nobom', ps]] as const) {
				const filePath = path.join(tmpDir, `install-${label}.ps1`);
				fs.writeFileSync(filePath, payload, 'utf8');
				const escaped = filePath.replaceAll("'", "''");
				const out = execFileSync(
					'powershell.exe',
					[
						'-NoProfile',
						'-Command',
						`$errs = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${escaped}', [ref]$null, [ref]$errs); Write-Output $errs.Count`,
					],
					{ encoding: 'utf8' }
				).trim();
				assert.equal(out, '0', `PowerShell 5.1 parser errors for ${label}: ${out}`);
			}
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	}

	const gi = generateStandard1cGitignore('grouped');
	assert.match(gi, /^\.env$/m);
	assert.match(gi, /^\.agt\/$/m);

	const inspected = inspectRunnerConfigToml('concurrent = 4\n[[runners]]\n  url = "http://git"\n  executor = "docker"\n');
	assert.equal(inspected.concurrent, 4);
	assert.equal(inspected.warnings.length, 2);
});

test('generateGitlabSyncYaml preserves http/https scheme dynamically and emits multiple cascade triggers', () => {
	const yaml = generateGitlabSyncYaml({
		runnerTag: '1c-win-custom',
		scope: 'cfg',
		triggerProjects: ['demoai27/cfe/osn', 'demoai27/cfe/agy'],
	});
	assert.match(yaml, /- 1c-win-custom/);
	assert.match(yaml, /\$proto = if \(\$env:CI_REPOSITORY_URL -match '\^\(https\?\):\/\/'\)/);
	assert.match(yaml, /trigger_ext_sync_1:/);
	assert.match(yaml, /trigger_ext_sync_2:/);
	assert.match(yaml, /project: demoai27\/cfe\/osn/);
	assert.match(yaml, /project: demoai27\/cfe\/agy/);
	assert.match(yaml, /yaml_variables: false/);
});
