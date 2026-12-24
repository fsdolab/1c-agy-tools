import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { runWithLaunchSelection } from '../../shared/runtime/executionContracts';
import { outsideProject } from '../../shared/workspace/activeProjectState';

const INHERITED = 'ONECPT_ENVIRONMENT_TEST_INHERITED';

/**
 * Окружение запуска: какие переменные получит процесс и когда запуск не начинается.
 */
suite('окружение запуска', () => {
	const runtime = ProjectRuntimeContext.getInstance();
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
		write('.env', `SHARED=база\n${INHERITED}=из-окружения\n`);
		write('.env.local', 'SHARED=лично\n');
		write('.env.dev', 'RUN_INTEGRATION=true\nRUN_SLOW=false\nURL=${SHARED}/db\n');
		write('.env.dev.local', 'RUN_SLOW=true\n');
		await runtime.runWithProjectRoot(root, async () => {
			await runtime.setActiveEnvironmentId('dev');
			const environment = runtime.activeEnvironment();
			assert.deepStrictEqual(environment.files, ['.env', '.env.local', '.env.dev', '.env.dev.local']);
			assert.deepStrictEqual(environment.variables, {
				SHARED: 'лично',
				[INHERITED]: 'из-окружения',
				RUN_INTEGRATION: 'true',
				RUN_SLOW: 'true',
				URL: 'лично/db',
			});
			const env = runtime.launchEnv({ CALL: 'вызов' });
			assert.strictEqual(env[INHERITED], 'из-окружения');
			assert.strictEqual(env.RUN_INTEGRATION, 'true');
			assert.strictEqual(env.CALL, 'вызов');
		});
	});

	test('выбранного окружения нет в проекте: команды и прогоны не начинаются', async () => {
		await runtime.runWithProjectRoot(root, async () => {
			await runtime.setActiveEnvironmentId('stage');
			assert.match(runtime.launchProblem() ?? '', /Окружение «stage» не найдено/);
			assert.strictEqual(runtime.ensureLaunchReady(), false);
			assert.strictEqual(runtime.ensureEnvironmentReady(), false);
			await runtime.setActiveEnvironmentId(undefined);
			assert.strictEqual(runtime.launchProblem(), undefined);
			assert.strictEqual(runtime.ensureLaunchReady(), true);
			assert.strictEqual(runtime.ensureEnvironmentReady(), true);
		});
	});

	test('шаг со своим окружением не меняет выбор редактора', async () => {
		write('.env.dev', 'DB=dev\n');
		write('.env.test', 'DB=test\n');
		await runtime.runWithProjectRoot(root, async () => {
			await runtime.setActiveEnvironmentId('dev');

			await runWithLaunchSelection({ environment: 'test' }, async () => {
				assert.strictEqual(runtime.launchEnv().DB, 'test');
				assert.strictEqual(outsideProject(() => runtime.getActiveEnvironmentId()), undefined, 'вне вызова — выбранный проект и его выбор');
			});
			await runWithLaunchSelection({ environment: null }, async () => {
				assert.strictEqual(runtime.getActiveEnvironmentId(), undefined);
				assert.strictEqual(runtime.launchEnv().DB, undefined);
			});
			assert.strictEqual(runtime.getActiveEnvironmentId(), 'dev');
		});
	});
});
