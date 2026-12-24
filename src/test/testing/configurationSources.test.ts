import * as assert from 'node:assert';
import * as path from 'node:path';
import { hasConfigurationSources } from '../../features/testing/vscodeTestController';
import { invalidateProjectLayout, setLayoutExclusions } from '../../shared/workspace/layoutScanner';
import type { ProjectRuntimeContext } from '../../shared/projectRuntimeContext';

const FIXTURES = path.resolve(__dirname, '../../../src/test/fixtures');

/** Контекст, знающий только корень рабочей области. */
function runtimeAt(workspaceRoot: string): ProjectRuntimeContext {
	return { getWorkspaceRoot: () => workspaceRoot } as unknown as ProjectRuntimeContext;
}

suite('конфигурация в рабочей области', () => {
	setup(() => {
		setLayoutExclusions(() => []);
		invalidateProjectLayout();
	});

	test('есть у выгрузки конфигуратора и у проекта EDT, нет там, где исходного кода нет', async () => {
		assert.strictEqual(await hasConfigurationSources(runtimeAt(path.join(FIXTURES, 'projectLayout', 'designer'))), true);
		assert.strictEqual(await hasConfigurationSources(runtimeAt(path.join(FIXTURES, 'projectLayout', 'edt-workspace'))), true);
		assert.strictEqual(await hasConfigurationSources(runtimeAt(path.join(FIXTURES, 'projectLayout', 'edt-workspace', 'ssl31'))), true);
		assert.strictEqual(await hasConfigurationSources(runtimeAt(path.join(FIXTURES, 'infobases'))), false);
	});
});
