import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	AGT_CHANGED_FILES_REL_PATH,
	AGT_DEBUG_SNAPSHOT_REL_PATH,
	AGT_HOOKS_REL_PATH,
	AGT_INCREMENTAL_XML_REL_DIR,
	AGT_PIPELINES_REL_PATH,
	PROJECT_STATE_DIR,
	projectStatePath,
} from '../../shared/projectStateDir';

test('PROJECT_STATE_DIR и относительные пути AGT_* указывают на .agt', () => {
	assert.strictEqual(PROJECT_STATE_DIR, '.agt');
	assert.strictEqual(AGT_HOOKS_REL_PATH, '.agt/hooks.json');
	assert.strictEqual(AGT_PIPELINES_REL_PATH, '.agt/pipelines.json');
	assert.strictEqual(AGT_CHANGED_FILES_REL_PATH, '.agt/changed-files.txt');
	assert.strictEqual(AGT_DEBUG_SNAPSHOT_REL_PATH, '.agt/debug-snapshot.json');
	assert.strictEqual(AGT_INCREMENTAL_XML_REL_DIR, '.agt/incremental-xml');
});

test('projectStatePath собирает путь внутри <projectRoot>/.agt', () => {
	assert.strictEqual(
		projectStatePath('/workspace/proj'),
		path.join('/workspace/proj', '.agt')
	);
	assert.strictEqual(
		projectStatePath('/workspace/proj', 'locks', 'ib-1234.lock.json'),
		path.join('/workspace/proj', '.agt', 'locks', 'ib-1234.lock.json')
	);
	assert.strictEqual(
		projectStatePath(String.raw`C:\proj`, 'ib-state', 'abcd.json'),
		path.join(String.raw`C:\proj`, '.agt', 'ib-state', 'abcd.json')
	);
});
