import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	collectEnvValidationHints,
	executeFlatToGroupedMigration,
	inspectProjectStructure,
	planFlatToGroupedMigration,
} from '../../features/agy/projectExtensionsCore';

async function writeMdo(dir: string, xml: string): Promise<void> {
	const mdoDir = path.join(dir, 'src', 'Configuration');
	await fs.mkdir(mdoDir, { recursive: true });
	await fs.writeFile(path.join(mdoDir, 'Configuration.mdo'), xml, 'utf8');
}

test('collectEnvValidationHints catches real onboarding pitfalls', () => {
	const hints = collectEnvValidationHints({
		PROJECT_PREFIX: 'ии',
		ELEMENT_EXECUTOR_PATH: 'C:\\script\\bin\\executor-x.exe',
		RUNTIME_1C_ALLOWED_DBS: '127.0.0.1\\\\DEMOAI27',
		DEV_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		SYNC_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		SYNC_CFG_EDT_DIR: './cfg/DEMOAI27/src',
		SYNC_EXT_EDT_DIR: './cfe/osn/Ext/src',
	});
	const fields = new Set(hints.map((h) => h.field));
	assert.ok(fields.has('PROJECT_PREFIX'));
	assert.ok(fields.has('ELEMENT_EXECUTOR_PATH'));
	assert.ok(fields.has('RUNTIME_1C_ALLOWED_DBS'));
	assert.ok(fields.has('SYNC_IB_CONNECTION'));
	assert.ok(fields.has('SYNC_CFG_EDT_DIR'));
	assert.ok(fields.has('SYNC_EXT_EDT_DIR'));
	assert.equal(hints.find((h) => h.field === 'SYNC_IB_CONNECTION')?.severity, 'error');

	const clean = collectEnvValidationHints({
		PROJECT_PREFIX: 'ии_',
		ELEMENT_EXECUTOR_PATH: 'C:\\script\\executor.cmd',
		RUNTIME_1C_ALLOWED_DBS: '127.0.0.1\\DEMOAI27',
		DEV_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="DEMOAI27";',
		SYNC_IB_CONNECTION: 'Srvr="127.0.0.1";Ref="DEMOAI27-STR";',
		SYNC_CFG_EDT_DIR: './cfg/DEMOAI27',
		SYNC_EXT_EDT_DIR: './cfe/osn/DEMOAI27.ОсновноеРасширение',
	});
	assert.equal(clean.length, 0);
});

test('inspectProjectStructure detects flat layout and migrates cleanly to grouped Scheme B', async () => {
	const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'agy-proj-ext-'));
	try {
		await writeMdo(
			path.join(tmp, 'DEMO'),
			'<mdclass:Configuration><name>DEMO</name></mdclass:Configuration>'
		);
		await writeMdo(
			path.join(tmp, 'DEMO.ОсновноеРасширение'),
			'<mdclass:Configuration><name>ОсновноеРасширение</name><namePrefix>осн_</namePrefix><configurationExtensionPurpose>Customization</configurationExtensionPurpose></mdclass:Configuration>'
		);
		await writeMdo(
			path.join(tmp, 'DEMO.ВесТоваров'),
			'<mdclass:Configuration><name>ВесТоваров</name><namePrefix>ВТ_</namePrefix><configurationExtensionPurpose>AddOn</configurationExtensionPurpose></mdclass:Configuration>'
		);
		await fs.writeFile(path.join(tmp, '.env'), 'PROJECT_PREFIX=ии_\nPGPASSWORD=keep_me\n', 'utf8');

		const snapFlat = inspectProjectStructure(tmp, {
			EDT_EXT_SRC: './DEMO.ОсновноеРасширение/src',
		});
		assert.equal(snapFlat.detectedLayout, 'flat');
		assert.equal(snapFlat.configProjectDirRel, './DEMO');
		assert.equal(snapFlat.extensions.length, 2);
		const primary = snapFlat.extensions.find((e) => e.isPrimary);
		assert.equal(primary?.name, 'ОсновноеРасширение');
		assert.equal(primary?.namePrefix, 'осн_');
		assert.equal(primary?.slug, 'osn');

		const plan = planFlatToGroupedMigration(tmp, snapFlat);
		assert.equal(plan.conflicts.length, 0);
		assert.equal(plan.steps.length, 3);
		assert.equal(plan.envUpdates.EDT_PROJECT_SRC, './cfg/DEMO/src');
		assert.equal(plan.envUpdates.EDT_EXT_SRC, './cfe/osn/DEMO.ОсновноеРасширение/src');

		const res = await executeFlatToGroupedMigration(tmp, plan);
		assert.equal(res.ok, true);
		assert.equal(res.moved, 3);

		const snapGrouped = inspectProjectStructure(tmp, {
			EDT_EXT_SRC: './cfe/osn/DEMO.ОсновноеРасширение/src',
		});
		assert.equal(snapGrouped.detectedLayout, 'grouped');
		assert.equal(snapGrouped.configProjectDirRel, './cfg/DEMO');
		assert.equal(snapGrouped.extensions.find((e) => e.slug === 'osn')?.isPrimary, true);

		const envAfter = await fs.readFile(path.join(tmp, '.env'), 'utf8');
		assert.match(envAfter, /PGPASSWORD=keep_me/);
		assert.match(envAfter, /PROJECT_LAYOUT=grouped/);
		assert.match(envAfter, /SYNC_CFG_GIT_DIR=\.\/cfg/);
	} finally {
		await fs.rm(tmp, { recursive: true, force: true });
	}
});
