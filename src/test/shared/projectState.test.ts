import * as assert from 'node:assert';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
	ACTIVE_ENVIRONMENT_STATE,
	PROJECT_STATE_PREFIX,
	WINDOW_STATE_PREFIX,
	projectMemento,
	projectStateKey,
	readProjectLaunch,
	windowMemento,
} from '../../shared/workspace/activeProjectState';
import { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';
import { projectRootKey } from '../../shared/workspace/projectDiscovery';
import { runWithProject } from '../../shared/workspace/activeProjectState';

suite('состояние проекта', () => {
	test('ключи разных проектов не пересекаются', async () => {
		const first = projectMemento(path.resolve('/w/первый'));
		const second = projectMemento(path.resolve('/w/второй'));

		await first.update('ключ', 'значение');

		assert.strictEqual(first.get('ключ'), 'значение');
		assert.strictEqual(second.get('ключ'), undefined);
		assert.strictEqual(second.get('ключ', 'нет'), 'нет');
		assert.deepStrictEqual(first.keys(), ['ключ']);
		assert.deepStrictEqual(second.keys(), []);

		await first.update('ключ', undefined);
		assert.deepStrictEqual(first.keys(), []);
	});

	test('полный ключ содержит закодированный корень проекта', () => {
		const root = path.resolve('/w/проект');

		assert.strictEqual(projectStateKey(root, 'ключ'), `${PROJECT_STATE_PREFIX}${encodeURIComponent(projectRootKey(root))}:ключ`);
	});

	test('корень с двоеточием не видит ключи соседнего проекта', async () => {
		const short = projectMemento(path.resolve('/w/a'));
		const long = projectMemento(path.resolve('/w/a:b'));

		await long.update('x:ключ', 1);

		assert.deepStrictEqual(short.keys(), []);
		assert.strictEqual(short.get('b:x:ключ'), undefined);
		assert.deepStrictEqual(long.keys(), ['x:ключ']);
	});

	test('на Windows корень с другим регистром даёт тот же ключ', () => {
		const root = path.resolve('/w/Проект');
		const other = process.platform === 'win32' ? root.toUpperCase() : root;

		assert.strictEqual(projectStateKey(other, 'ключ'), projectStateKey(root, 'ключ'));
	});

	test('без корня берётся проект вызова', async () => {
		const root = path.resolve('/w/вызов');
		await projectMemento(root).update('ключ', 1);

		assert.strictEqual(runWithProject(root, () => projectMemento().get('ключ')), 1);
	});

	test('без корня состояние принадлежит окну и хранится в том же workspaceState', async () => {
		const values = new Map<string, unknown>();
		const base = {
			keys: () => [...values.keys()],
			get: (key: string, defaultValue?: unknown) => (values.has(key) ? values.get(key) : defaultValue),
			update: async (key: string, value: unknown) => {
				values.set(key, value);
			},
		} as vscode.Memento;
		const root = path.resolve('/w/окно');

		await windowMemento(base).update(ACTIVE_ENVIRONMENT_STATE, 'dev');
		await projectMemento(root, base).update(ACTIVE_ENVIRONMENT_STATE, 'ci');

		assert.strictEqual(values.get(`${WINDOW_STATE_PREFIX}${ACTIVE_ENVIRONMENT_STATE}`), 'dev');
		assert.strictEqual(windowMemento(base).get(ACTIVE_ENVIRONMENT_STATE), 'dev');
		assert.deepStrictEqual(windowMemento(base).keys(), [ACTIVE_ENVIRONMENT_STATE]);
		assert.strictEqual(projectMemento(root, base).get(ACTIVE_ENVIRONMENT_STATE), 'ci');
		assert.deepStrictEqual(projectMemento(root, base).keys(), [ACTIVE_ENVIRONMENT_STATE]);
	});

	test('окружение другого проекта читается без кода запуска', async () => {
		const root = path.resolve('/w/окружения');
		const nothing = { environment: undefined };

		assert.deepStrictEqual(readProjectLaunch(root), nothing);
		await projectMemento(root).update(ACTIVE_ENVIRONMENT_STATE, 'ci');
		assert.deepStrictEqual(readProjectLaunch(root), { environment: 'ci' });
		assert.deepStrictEqual(readProjectLaunch(path.resolve('/w/другой')), nothing);
	});

	test('окружение, выбранное в контексте запуска, принадлежит проекту', async () => {
		const runtime = ProjectRuntimeContext.getInstance();
		const first = path.resolve('/w/запуск-первый');
		const second = path.resolve('/w/запуск-второй');

		await runtime.runWithProjectRoot(first, async () => {
			await runtime.setActiveEnvironmentId('ci');
		});

		assert.strictEqual(readProjectLaunch(first).environment, 'ci');
		assert.strictEqual(readProjectLaunch(second).environment, undefined);
		assert.strictEqual(
			await runtime.runWithProjectRoot(first, async () => runtime.getActiveEnvironmentId()),
			'ci'
		);
		assert.strictEqual(
			await runtime.runWithProjectRoot(second, async () => runtime.getActiveEnvironmentId()),
			undefined
		);
	});
});
