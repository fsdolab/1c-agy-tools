import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	AGT_CHANGED_FILES_REL_PATH,
	AGT_DEBUG_SNAPSHOT_REL_PATH,
	AGT_HOOKS_REL_PATH,
	AGT_INCREMENTAL_XML_REL_DIR,
	AGT_PIPELINES_REL_PATH,
	HOOKS_SCHEMA,
	PIPELINES_SCHEMA,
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

test('HOOKS_SCHEMA и PIPELINES_SCHEMA экспортируются из pure-Node projectStateDir, а pipelineEngine/hooksEngine не тянут vscode', () => {
	assert.match(HOOKS_SCHEMA, /\/resources\/schemas\/hooks\.schema\.json$/);
	assert.match(PIPELINES_SCHEMA, /\/resources\/schemas\/pipelines\.schema\.json$/);

	const repoRoot = path.resolve(__dirname, '..', '..', '..');
	const pureNodeFiles = [
		'src/shared/projectStateDir.ts',
		'src/shared/pipelines/pipelineEngine.ts',
		'src/shared/hooks/hooksEngine.ts',
	];
	for (const rel of pureNodeFiles) {
		const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
		assert.equal(
			/(?:from\s+['"]vscode['"]|require\(['"]vscode['"]\))/.test(content),
			false,
			`${rel} must not import or require vscode`
		);
		assert.equal(
			content.includes('serviceFilesCatalog'),
			false,
			`${rel} must not import vscode-dependent serviceFilesCatalog`
		);
	}
});
