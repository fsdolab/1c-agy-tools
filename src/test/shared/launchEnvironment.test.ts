import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { VRunnerManager } from '../../shared/vrunnerManager';
import { DEFAULT_PROFILE_ID } from '../../shared/envProfiles';
import { runWithLaunchSelection } from '../../shared/launchSelection';
import { outsideProject } from '../../shared/workspaceProjects';

const INHERITED = 'ONECPT_ENVIRONMENT_TEST_INHERITED';

/**
 * Окружение запуска: какие переменные получит процесс, как оно сочетается с
 * профилем и когда запуск не начинается.
 */
suite('окружение запуска', () => {
	const vrunner = VRunnerManager.getInstance();
	let root: string;

	setup(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), 'launch-env-'));
		process.env[INHERITED] = 'наследованное';
	});

	teardown(() => {
		delete process.env[INHERITED];
		fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
	});

	function write(file: string, text: string): void {
		fs.writeFileSync(path.join(root, file), text, 'utf8');
	}

	test('файлы окружения поверх общих, личный поверх общего, переменная окружения сильнее унаследованной', async () => {
		write('env.json', '{"default": {}}');
		write('.env', `SHARED=база\n${INHERITED}=из-окружения\n`);
		write('.env.local', 'SHARED=лично\n');
		write('.env.dev', 'RUN_INTEGRATION=true\nRUN_SLOW=false\nURL=${SHARED}/db\n');
		write('.env.dev.local', 'RUN_SLOW=true\n');
		await vrunner.runWithProjectRoot(root, async () => {
			await vrunner.setActiveEnvironmentId('dev');
			const environment = vrunner.activeEnvironment();
			assert.deepStrictEqual(environment.files, ['.env', '.env.local', '.env.dev', '.env.dev.local']);
			assert.deepStrictEqual(environment.variables, {
				SHARED: 'лично',
				[INHERITED]: 'из-окружения',
				RUN_INTEGRATION: 'true',
				RUN_SLOW: 'true',
				URL: 'лично/db',
			});
			const env = vrunner.launchEnv({ CALL: 'вызов' });
			assert.strictEqual(env[INHERITED], 'из-окружения');
			assert.strictEqual(env.RUN_INTEGRATION, 'true');
			assert.strictEqual(env.CALL, 'вызов');
		});
	});

	test('окружение выбирается отдельно от профиля: .env.<имя> профилем не становится', async () => {
		write('env.json', '{"default": {}}');
		write('env.dev.json', '{"default": {}}');
		write('.env.ci', 'VRUNNER_IBCMD=true\n');
		await vrunner.runWithProjectRoot(root, async () => {
			assert.deepStrictEqual(vrunner.discoverEnvProfiles().map((profile) => profile.id), [DEFAULT_PROFILE_ID, 'dev']);
			assert.deepStrictEqual(vrunner.discoverEnvironments(), [{ id: 'ci', files: ['.env.ci'] }]);
			await vrunner.setActiveEnvProfileId('dev');
			await vrunner.setActiveEnvironmentId('ci');
			assert.deepStrictEqual(vrunner.getActiveSettingsParamIfExists(), ['--settings', 'env.dev.json']);
			assert.strictEqual(vrunner.launchEnv().VRUNNER_IBCMD, 'true');
			assert.strictEqual(vrunner.launchProblem(), undefined);
		});
	});

	test('выбранного окружения нет в проекте: команды и прогоны не начинаются, и с явным файлом настроек тоже', async () => {
		write('env.json', '{"default": {}}');
		await vrunner.runWithProjectRoot(root, async () => {
			await vrunner.setActiveEnvironmentId('stage');
			assert.match(vrunner.launchProblem() ?? '', /Окружение «stage» не найдено/);
			const state = vrunner.describeSettingsState();
			assert.strictEqual(state.ready, false);
			assert.strictEqual(state.fileReady, true, 'файл настроек годен: отказ из-за окружения');
			assert.strictEqual(vrunner.profileProblem(), undefined);
			assert.match(vrunner.settingsProblemMessage(state), /«stage» не найдено/);
			assert.strictEqual(vrunner.launchFix(vrunner.launchProblem() ?? '').command, '1c-agy-tools.env.selectEnvironment');
			assert.strictEqual(vrunner.describeSettingsState('env.json').ready, false);
			assert.strictEqual(await vrunner.ensureProfileSettingsFile(false), false);
			await vrunner.setActiveEnvironmentId(undefined);
			assert.strictEqual(vrunner.launchProblem(), undefined);
			assert.strictEqual(vrunner.ensureLaunchReady(), true);
			assert.strictEqual(vrunner.ensureEnvironmentReady(), true);
		});
	});

	test('выбранного профиля нет в проекте: команды не начинаются, явный файл настроек вызова его заменяет', async () => {
		write('env.json', '{"default": {}}');
		await vrunner.runWithProjectRoot(root, async () => {
			await vrunner.setActiveEnvProfileId('dev');
			assert.match(vrunner.launchProblem() ?? '', /Профиль запуска «dev» не найден/);
			assert.strictEqual(vrunner.launchFix(vrunner.launchProblem() ?? '').command, '1c-agy-tools.env.selectProfile');
			assert.strictEqual(vrunner.describeSettingsState().ready, false);
			assert.strictEqual(vrunner.describeSettingsState('env.json').ready, true);
			assert.strictEqual(vrunner.ensureEnvironmentReady(), true, 'запуску без профиля пропавший профиль не мешает');
		});
	});

	test('база из окружения сильнее env.json', async () => {
		write('env.json', '{"default": {"--ibconnection": "/F./build/ib", "--db-user": "Админ"}}');
		write('.env.ci', 'RUNNER_IBCONNECTION=/F./build/ci\nVRUNNER_DBUSER=из-3.x\n');
		await vrunner.runWithProjectRoot(root, async () => {
			await vrunner.setActiveEnvironmentId('ci');
			assert.strictEqual(await vrunner.getActiveIbConnectionValue(), '/F./build/ci');
			assert.deepStrictEqual(await vrunner.getIbCredentials(), { user: 'Админ', password: '' });
		});
	});

	test('шаг со своими профилем и окружением не меняет выбор редактора, явный профиль — без временных параметров', async () => {
		write('env.json', '{"default": {}}');
		write('env.ci.json', '{"default": {}}');
		write('.env.dev', 'DB=dev\n');
		write('.env.test', 'DB=test\n');
		write('env.local.json', '{"--db-user": "локальный"}');
		await vrunner.runWithProjectRoot(root, async () => {
			await vrunner.setActiveEnvironmentId('dev');
			await vrunner.setActiveEnvOverrides({ ibConnection: '/F./build/temp' });

			await runWithLaunchSelection({ profile: 'ci', environment: 'test' }, async () => {
				assert.strictEqual(vrunner.getActiveEnvProfileId(), 'ci');
				assert.deepStrictEqual(vrunner.getActiveSettingsParamIfExists(), ['--settings', 'env.ci.json']);
				assert.strictEqual(vrunner.launchEnv().DB, 'test');
				assert.strictEqual(vrunner.getEffectiveEnvOverrides(), undefined, 'временные параметры и env.local.json — к профилю редактора');
				assert.strictEqual(outsideProject(() => vrunner.getActiveEnvironmentId()), undefined, 'вне вызова — выбранный проект и его выбор');
			});
			await runWithLaunchSelection({ environment: null }, async () => {
				assert.strictEqual(vrunner.getActiveEnvironmentId(), undefined);
				assert.strictEqual(vrunner.launchEnv().DB, undefined);
				assert.strictEqual(vrunner.getEffectiveEnvOverrides()?.ibConnection, '/F./build/temp', 'профиль редактора — с его временными параметрами');
			});
			assert.strictEqual(vrunner.getActiveEnvProfileId(), DEFAULT_PROFILE_ID);
			assert.strictEqual(vrunner.getActiveEnvironmentId(), 'dev');
			await vrunner.setActiveEnvOverrides(undefined);
		});
	});
});
