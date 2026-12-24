/**
 * Unit-тесты (чистый Node, без vscode) для планирования Workspace 1C:EDT
 * и безопасной миграции плоских проектов (`edtWorkspaceLayout.ts`).
 *
 * Запуск: node --test out/test/ibases/createProjectFromInfobaseLayout.node.js
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fssync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	inspectFlatEdtProjectSync,
	isValidEdtWorkspaceDir,
	migrateFlatEdtProjectFiles,
	planEdtWorkspaceCreate,
	resolveWizardInfobaseLinkTargets,
	sanitizeEdtProjectName,
	suggestExtensionSlug,
	type FlatMigrationFsOps,
} from '../../features/ibases/edtWorkspaceLayout';
import { invalidateProjectLayout, resolveProjectLayout } from '../../shared/workspace/layoutScanner';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agt-edt-layout-'));
	try {
		await fn(dir);
	} finally {
		await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
	}
}

async function createFlatEdtFixture(
	root: string,
	options: {
		readonly projectName?: string;
		readonly withMetadata?: boolean;
		readonly foreignProjects?: readonly string[];
		readonly withInfobaseLinks?: boolean;
		readonly withOptionalEntries?: boolean;
	} = {}
): Promise<void> {
	const projectName = options.projectName ?? 'DEMO27-MRG';
	await fs.mkdir(path.join(root, 'DT-INF'), { recursive: true });
	await fs.mkdir(path.join(root, '.settings'), { recursive: true });
	await fs.mkdir(path.join(root, 'src', 'Configuration'), { recursive: true });

	await fs.writeFile(
		path.join(root, '.project'),
		`<?xml version="1.0" encoding="UTF-8"?>\n<projectDescription>\n\t<name>${projectName}</name>\n\t<natures>\n\t\t<nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature>\n\t</natures>\n</projectDescription>\n`,
		'utf8'
	);
	await fs.writeFile(
		path.join(root, 'DT-INF', 'PROJECT.PMF'),
		'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\n',
		'utf8'
	);
	await fs.writeFile(path.join(root, '.settings', 'org.eclipse.core.resources.prefs'), 'encoding//src=UTF-8\n', 'utf8');
	await fs.writeFile(
		path.join(root, 'src', 'Configuration', 'Configuration.mdo'),
		'<mdclass:Configuration><name>Конфигурация</name></mdclass:Configuration>\n',
		'utf8'
	);

	if (options.withOptionalEntries) {
		await fs.writeFile(path.join(root, '.classpath'), '<classpath/>\n', 'utf8');
		await fs.writeFile(path.join(root, '.buildpath'), '<buildpath/>\n', 'utf8');
		await fs.mkdir(path.join(root, 'META-INF'), { recursive: true });
		await fs.writeFile(path.join(root, 'META-INF', 'MANIFEST.MF'), 'Manifest-Version: 1.0\n', 'utf8');
	}

	if (options.withMetadata !== false) {
		const metaProjectsDir = path.join(root, '.metadata', '.plugins', 'org.eclipse.core.resources', '.projects');
		await fs.mkdir(path.join(metaProjectsDir, '.org.eclipse.egit.core.cmp'), { recursive: true });
		await fs.writeFile(path.join(root, '.metadata', '.lock'), '', 'utf8');
		for (const foreign of options.foreignProjects ?? []) {
			await fs.mkdir(path.join(metaProjectsDir, foreign), { recursive: true });
		}
	}

	if (options.withInfobaseLinks !== false) {
		await fs.mkdir(path.join(root, '.agt'), { recursive: true });
		await fs.writeFile(
			path.join(root, '.agt', 'infobase-links.json'),
			JSON.stringify(
				{
					version: 1,
					defaultLinkId: 'dev',
					links: [{ id: 'dev', name: 'DEMO27', connect: 'Srvr="127.0.0.1";Ref="DEMO27";', isDefault: true }],
				},
				null,
				2
			),
			'utf8'
		);
	}

	// Пользовательские каталоги/файлы, которые не должны переноситься в <dir>/<projectName>
	await fs.writeFile(path.join(root, '.env'), 'DEV_IB_CONNECTION=Srvr="127.0.0.1";Ref="DEMO27";\n', 'utf8');
	await fs.mkdir(path.join(root, '.git'), { recursive: true });
	await fs.writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
	await fs.mkdir(path.join(root, '.vscode'), { recursive: true });
	await fs.mkdir(path.join(root, 'docs'), { recursive: true });
	await fs.writeFile(path.join(root, 'docs', 'readme.md'), '# Docs\n', 'utf8');
	await fs.mkdir(path.join(root, 'vendor'), { recursive: true });
	await fs.writeFile(path.join(root, 'packagedef'), 'package\n', 'utf8');
}

describe('edtWorkspaceLayout (pure Node)', () => {
	test('sanitizeEdtProjectName: очищает спецсимволы и path traversal', () => {
		assert.equal(sanitizeEdtProjectName('  My:Bad/Proj*Name?  '), 'My_Bad_Proj_Name_');
		assert.equal(sanitizeEdtProjectName('..', 'Fallback'), 'Fallback');
		assert.equal(sanitizeEdtProjectName('   ', 'DemoCfg'), 'DemoCfg');
		assert.equal(sanitizeEdtProjectName('...///...'), 'EdtProject');
	});

	test('planEdtWorkspaceCreate: newWorkspace, existingWorkspace и расширения CFE <ProjectName>.<ExtName>', () => {
		const baseDir = path.resolve(os.tmpdir(), 'edt-plans');

		const newPlan = planEdtWorkspaceCreate({
			mode: 'newWorkspace',
			baseDir,
			projectName: 'DEMO27',
			extensionNames: ['ВесТоваров', ' Колонтитулы ', 'ВесТоваров', ''],
		});
		assert.equal(newPlan.mode, 'newWorkspace');
		assert.equal(newPlan.workspaceDir, path.resolve(baseDir, 'DEMO27'));
		assert.equal(newPlan.projectName, 'DEMO27');
		assert.equal(newPlan.projectDir, path.join(newPlan.workspaceDir, 'DEMO27'));
		assert.notEqual(path.resolve(newPlan.projectDir), path.resolve(newPlan.workspaceDir));
		assert.equal(path.dirname(newPlan.projectDir), path.resolve(newPlan.workspaceDir));
		assert.deepEqual(
			newPlan.extensions.map((e) => ({
				extName: e.extName,
				projectName: e.projectName,
				projectDir: e.projectDir,
				baseProjectName: e.baseProjectName,
			})),
			[
				{
					extName: 'ВесТоваров',
					projectName: 'DEMO27.ВесТоваров',
					projectDir: path.join(newPlan.workspaceDir, 'DEMO27.ВесТоваров'),
					baseProjectName: 'DEMO27',
				},
				{
					extName: 'Колонтитулы',
					projectName: 'DEMO27.Колонтитулы',
					projectDir: path.join(newPlan.workspaceDir, 'DEMO27.Колонтитулы'),
					baseProjectName: 'DEMO27',
				},
			]
		);

		const existingPlan = planEdtWorkspaceCreate({
			mode: 'existingWorkspace',
			baseDir: path.join(baseDir, 'SharedWs'),
			projectName: 'CRM',
			extensionNames: ['ExtOne'],
		});
		assert.equal(existingPlan.mode, 'existingWorkspace');
		assert.equal(existingPlan.workspaceDir, path.resolve(baseDir, 'SharedWs'));
		assert.equal(existingPlan.projectDir, path.join(existingPlan.workspaceDir, 'CRM'));
		assert.equal(existingPlan.extensions[0]?.projectName, 'CRM.ExtOne');
		assert.equal(existingPlan.extensions[0]?.projectDir, path.join(existingPlan.workspaceDir, 'CRM.ExtOne'));

		const customSpecsPlan = planEdtWorkspaceCreate({
			mode: 'newWorkspace',
			baseDir,
			projectName: 'DEMO27',
			extensionSpecs: [
				{ extName: 'ИнтеграцияБ24', projectName: 'CustomB24' },
				{ extName: 'ВесТоваров' },
			],
		});
		assert.deepEqual(
			customSpecsPlan.extensions.map((e) => ({ extName: e.extName, projectName: e.projectName })),
			[
				{ extName: 'ИнтеграцияБ24', projectName: 'CustomB24' },
				{ extName: 'ВесТоваров', projectName: 'DEMO27.ВесТоваров' },
			]
		);
	});

	test('isValidEdtWorkspaceDir: требует .metadata/ и отсутствие .project в корне', async () => {
		await withTempDir(async (tmp) => {
			const validWs = path.join(tmp, 'valid-ws');
			await fs.mkdir(path.join(validWs, '.metadata'), { recursive: true });
			assert.equal(isValidEdtWorkspaceDir(validWs), true);

			const emptyDir = path.join(tmp, 'no-metadata');
			await fs.mkdir(emptyDir, { recursive: true });
			assert.equal(isValidEdtWorkspaceDir(emptyDir), false);

			const flatProject = path.join(tmp, 'flat-with-metadata');
			await fs.mkdir(path.join(flatProject, '.metadata'), { recursive: true });
			await fs.writeFile(path.join(flatProject, '.project'), '<projectDescription><name>Flat</name></projectDescription>', 'utf8');
			assert.equal(isValidEdtWorkspaceDir(flatProject), false);

			assert.equal(isValidEdtWorkspaceDir(path.join(tmp, 'does-not-exist')), false);
			assert.equal(isValidEdtWorkspaceDir(''), false);
		});
	});

	test('inspectFlatEdtProjectSync: определяет плоский проект, чужие проекты в .metadata/ и конфликты', async () => {
		await withTempDir(async (tmp) => {
			const flatDir = path.join(tmp, 'DEMO27-MRG');
			await createFlatEdtFixture(flatDir, { projectName: 'DEMO27-MRG' });

			const clean = inspectFlatEdtProjectSync(flatDir);
			assert.equal(clean.isFlat, true);
			assert.equal(clean.projectName, 'DEMO27-MRG');
			assert.equal(clean.hasDotProject, true);
			assert.equal(clean.hasPmf, true);
			assert.equal(clean.hasSrc, true);
			assert.equal(clean.hasRootMetadata, true);
			assert.deepEqual(clean.foreignMetadataProjects, []);
			assert.deepEqual(clean.conflicts, []);
			assert.equal(clean.targetProjectDir, path.join(flatDir, 'DEMO27-MRG'));

			const withForeign = path.join(tmp, 'foreign-meta');
			await createFlatEdtFixture(withForeign, {
				projectName: 'MainProj',
				foreignProjects: ['MainProj', 'ForeignProj'],
			});
			const foreignInspection = inspectFlatEdtProjectSync(withForeign);
			assert.deepEqual(foreignInspection.foreignMetadataProjects, ['ForeignProj']);

			const notFlat = path.join(tmp, 'valid-ws');
			await fs.mkdir(path.join(notFlat, '.metadata'), { recursive: true });
			assert.equal(inspectFlatEdtProjectSync(notFlat).isFlat, false);
		});
	});

	test('migrateFlatEdtProjectFiles: happy path — перенос EDT-файлов, бэкап .metadata, копирование infobase-links.json и сохранение пользовательских каталогов', async () => {
		await withTempDir(async (tmp) => {
			const flatDir = path.join(tmp, 'DEMO27-MRG');
			await createFlatEdtFixture(flatDir, {
				projectName: 'DEMO27-MRG',
				withOptionalEntries: true,
			});

			let registeredArgs: { ws: string; proj: string } | undefined;
			const result = await migrateFlatEdtProjectFiles(flatDir, {
				registerProject: async (ws, proj) => {
					registeredArgs = { ws, proj };
					return { ok: true };
				},
			});

			assert.equal(result.ok, true);
			assert.equal(result.workspaceDir, flatDir);
			assert.equal(result.projectName, 'DEMO27-MRG');
			assert.equal(result.projectDir, path.join(flatDir, 'DEMO27-MRG'));
			assert.equal(result.registeredInEdt, true);
			assert.ok(result.metadataBackupDir && fssync.existsSync(result.metadataBackupDir));
			assert.deepEqual(registeredArgs, {
				ws: flatDir,
				proj: path.join(flatDir, 'DEMO27-MRG'),
			});
			assert.deepEqual(
				[...result.movedEntries].sort(),
				['.buildpath', '.classpath', '.project', '.settings', 'DT-INF', 'META-INF', 'src'].sort()
			);

			// EDT-файлы перенесены в <dir>/<projectName>/
			for (const entry of ['.project', '.settings', 'DT-INF', 'src', '.classpath', '.buildpath', 'META-INF']) {
				assert.equal(fssync.existsSync(path.join(flatDir, entry)), false, `не должно оставаться в корне: ${entry}`);
				assert.equal(fssync.existsSync(path.join(result.projectDir, entry)), true, `должно быть в проекте: ${entry}`);
			}
			assert.equal(fssync.existsSync(path.join(flatDir, '.metadata')), false);

			// Пользовательские каталоги/файлы и .agt сохранены в корне Workspace
			for (const keep of ['.agt', '.env', '.git', '.vscode', 'docs', 'vendor', 'packagedef']) {
				assert.equal(fssync.existsSync(path.join(flatDir, keep)), true, `должно сохраниться в корне: ${keep}`);
			}

			// .agt/infobase-links.json скопирован в подпроект и остался в корне Workspace
			assert.equal(fssync.existsSync(path.join(flatDir, '.agt', 'infobase-links.json')), true);
			assert.equal(fssync.existsSync(path.join(result.projectDir, '.agt', 'infobase-links.json')), true);
			const rootLinks = await fs.readFile(path.join(flatDir, '.agt', 'infobase-links.json'), 'utf8');
			const projLinks = await fs.readFile(path.join(result.projectDir, '.agt', 'infobase-links.json'), 'utf8');
			assert.equal(projLinks, rootLinks);
		});
	});

	test('migrateFlatEdtProjectFiles: отказ при чужих проектах в .metadata/ без изменения диска', async () => {
		await withTempDir(async (tmp) => {
			const flatDir = path.join(tmp, 'WithForeign');
			await createFlatEdtFixture(flatDir, {
				projectName: 'MyProj',
				foreignProjects: ['ForeignA', 'ForeignB'],
			});

			const result = await migrateFlatEdtProjectFiles(flatDir);
			assert.equal(result.ok, false);
			assert.equal(result.registeredInEdt, false);
			assert.ok(result.error?.includes('ForeignA'));
			assert.ok(result.error?.includes('ForeignB'));

			// Диск не изменён
			assert.equal(fssync.existsSync(path.join(flatDir, '.project')), true);
			assert.equal(fssync.existsSync(path.join(flatDir, '.metadata')), true);
			assert.equal(fssync.existsSync(path.join(flatDir, 'MyProj')), false);
		});
	});

	test('migrateFlatEdtProjectFiles: отказ при небезопасном имени проекта или непустом целевом каталоге', async () => {
		await withTempDir(async (tmp) => {
			const badNameDir = path.join(tmp, 'bad-name');
			await createFlatEdtFixture(badNameDir, { projectName: '../evil' });
			const badRes = await migrateFlatEdtProjectFiles(badNameDir);
			assert.equal(badRes.ok, false);
			assert.equal(fssync.existsSync(path.join(badNameDir, '.project')), true);
			assert.equal(fssync.existsSync(path.join(badNameDir, '.metadata')), true);

			const conflictDir = path.join(tmp, 'conflict');
			await createFlatEdtFixture(conflictDir, { projectName: 'TargetProj' });
			await fs.mkdir(path.join(conflictDir, 'TargetProj'), { recursive: true });
			await fs.writeFile(path.join(conflictDir, 'TargetProj', 'keep.txt'), 'occupied', 'utf8');
			const conflictRes = await migrateFlatEdtProjectFiles(conflictDir);
			assert.equal(conflictRes.ok, false);
			assert.equal(fssync.existsSync(path.join(conflictDir, '.project')), true);
			assert.equal(fssync.existsSync(path.join(conflictDir, '.metadata')), true);
			assert.equal(fssync.existsSync(path.join(conflictDir, 'TargetProj', 'keep.txt')), true);
		});
	});

	test('migrateFlatEdtProjectFiles: отказ при блокировке .metadata (EPERM/EBUSY) до переноса и полный откат при сбое на середине переноса', async () => {
		await withTempDir(async (tmp) => {
			// Сценарий 1: .metadata заблокирован EBUSY (запущена 1C:EDT с .metadata/.lock)
			const lockedMetaDir = path.join(tmp, 'locked-meta');
			await createFlatEdtFixture(lockedMetaDir, { projectName: 'LockedProj' });

			const lockedMetaFs: FlatMigrationFsOps = {
				rename: async (o, n) => {
					if (path.basename(o) === '.metadata') {
						const err = new Error('EBUSY: resource busy or locked') as NodeJS.ErrnoException;
						err.code = 'EBUSY';
						throw err;
					}
					return fs.rename(o, n);
				},
				cp: (s, d, opts) => fs.cp(s, d, opts),
				rm: (t, opts) => fs.rm(t, opts),
				mkdir: (t, opts) => fs.mkdir(t, opts),
				readdir: (t) => fs.readdir(t),
				rmdir: (t) => fs.rmdir(t),
				existsSync: (t) => fssync.existsSync(t),
			};

			const lockedRes = await migrateFlatEdtProjectFiles(lockedMetaDir, { fsOps: lockedMetaFs });
			assert.equal(lockedRes.ok, false);
			assert.ok(lockedRes.error?.includes('EBUSY'));
			assert.ok(lockedRes.error?.includes('1C:EDT'));
			assert.equal(fssync.existsSync(path.join(lockedMetaDir, '.metadata')), true);
			assert.equal(fssync.existsSync(path.join(lockedMetaDir, '.project')), true);
			assert.equal(fssync.existsSync(path.join(lockedMetaDir, 'LockedProj')), false);

			// Сценарий 2: сбой EPERM при переносе `src` после того, как `.project` и `DT-INF` уже перенесены -> полный откат
			const midFailDir = path.join(tmp, 'mid-fail');
			await createFlatEdtFixture(midFailDir, { projectName: 'RollbackProj' });

			const midFailFs: FlatMigrationFsOps = {
				rename: async (o, n) => {
					if (path.basename(o) === 'src' && path.dirname(o) === midFailDir) {
						const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
						err.code = 'EPERM';
						throw err;
					}
					return fs.rename(o, n);
				},
				cp: (s, d, opts) => fs.cp(s, d, opts),
				rm: (t, opts) => fs.rm(t, opts),
				mkdir: (t, opts) => fs.mkdir(t, opts),
				readdir: (t) => fs.readdir(t),
				rmdir: (t) => fs.rmdir(t),
				existsSync: (t) => fssync.existsSync(t),
			};

			const rollbackRes = await migrateFlatEdtProjectFiles(midFailDir, { fsOps: midFailFs });
			assert.equal(rollbackRes.ok, false);
			assert.ok(rollbackRes.error?.includes('EPERM'));
			// Все перенесённые записи и .metadata/ возвращены обратно в корень
			assert.equal(fssync.existsSync(path.join(midFailDir, '.project')), true);
			assert.equal(fssync.existsSync(path.join(midFailDir, '.settings')), true);
			assert.equal(fssync.existsSync(path.join(midFailDir, 'DT-INF', 'PROJECT.PMF')), true);
			assert.equal(fssync.existsSync(path.join(midFailDir, 'src', 'Configuration', 'Configuration.mdo')), true);
			assert.equal(fssync.existsSync(path.join(midFailDir, '.metadata', '.lock')), true);
			assert.equal(fssync.existsSync(path.join(midFailDir, 'RollbackProj')), false);
		});
	});

	test('migrateFlatEdtProjectFiles: без registerProject или при сбое регистрации структура на диске сохраняется и возвращается warning', async () => {
		await withTempDir(async (tmp) => {
			const dirNoReg = path.join(tmp, 'no-reg');
			await createFlatEdtFixture(dirNoReg, { projectName: 'NoRegProj' });

			const resNoReg = await migrateFlatEdtProjectFiles(dirNoReg);
			assert.equal(resNoReg.ok, true);
			assert.equal(resNoReg.registeredInEdt, false);
			assert.ok(resNoReg.warning && resNoReg.warning.length > 0);
			assert.equal(fssync.existsSync(path.join(dirNoReg, 'NoRegProj', '.project')), true);
			assert.equal(fssync.existsSync(path.join(dirNoReg, 'NoRegProj', 'src', 'Configuration', 'Configuration.mdo')), true);

			const dirFailReg = path.join(tmp, 'fail-reg');
			await createFlatEdtFixture(dirFailReg, { projectName: 'FailRegProj' });

			const resFailReg = await migrateFlatEdtProjectFiles(dirFailReg, {
				registerProject: async () => ({ ok: false, error: '1cedtcli exited with code 1' }),
			});
			assert.equal(resFailReg.ok, true);
			assert.equal(resFailReg.registeredInEdt, false);
			assert.ok(resFailReg.warning?.includes('1cedtcli exited with code 1'));
			assert.equal(fssync.existsSync(path.join(dirFailReg, 'FailRegProj', '.project')), true);
		});
	});

	test('resolveWizardInfobaseLinkTargets: newWorkspace пишет только в workspaceDir и не изолирует конфигурацию в subProjects', async () => {
		await withTempDir(async (tmp) => {
			// 1a. newWorkspace без расширений и с расширениями -> ТОЛЬКО [plan.workspaceDir]
			const planNoExt = planEdtWorkspaceCreate({
				mode: 'newWorkspace',
				baseDir: tmp,
				projectName: 'PureApp',
			});
			assert.deepEqual(resolveWizardInfobaseLinkTargets(planNoExt, []), [planNoExt.workspaceDir]);

			const planWithExt = planEdtWorkspaceCreate({
				mode: 'newWorkspace',
				baseDir: tmp,
				projectName: 'DemoApp',
				extensionNames: ['ExtA', 'ExtB'],
			});
			assert.deepEqual(
				resolveWizardInfobaseLinkTargets(
					planWithExt,
					planWithExt.extensions.map((e) => e.projectDir)
				),
				[planWithExt.workspaceDir]
			);

			// Создаём реальную раскладку newWorkspace на диске и пишем .agt/infobase-links.json только в targets
			await fs.mkdir(path.join(planWithExt.workspaceDir, '.metadata'), { recursive: true });
			await fs.mkdir(path.join(planWithExt.projectDir, 'DT-INF'), { recursive: true });
			await fs.mkdir(path.join(planWithExt.projectDir, 'src', 'Configuration'), { recursive: true });
			await fs.writeFile(
				path.join(planWithExt.projectDir, '.project'),
				'<projectDescription><name>DemoApp</name><natures><nature>com._1c.g5.v8.dt.core.V8ConfigurationNature</nature></natures></projectDescription>\n',
				'utf8'
			);
			await fs.writeFile(
				path.join(planWithExt.projectDir, 'DT-INF', 'PROJECT.PMF'),
				'Manifest-Version: 1.0\nRuntime-Version: 8.3.27\n',
				'utf8'
			);
			await fs.writeFile(
				path.join(planWithExt.projectDir, 'src', 'Configuration', 'Configuration.mdo'),
				'<mdclass:Configuration><name>DemoApp</name></mdclass:Configuration>\n',
				'utf8'
			);
			for (const ext of planWithExt.extensions) {
				await fs.mkdir(path.join(ext.projectDir, 'DT-INF'), { recursive: true });
				await fs.mkdir(path.join(ext.projectDir, 'src', 'Configuration'), { recursive: true });
				await fs.writeFile(
					path.join(ext.projectDir, '.project'),
					`<projectDescription><name>${ext.projectName}</name><natures><nature>com._1c.g5.v8.dt.core.V8ExtensionNature</nature></natures></projectDescription>\n`,
					'utf8'
				);
				await fs.writeFile(
					path.join(ext.projectDir, 'DT-INF', 'PROJECT.PMF'),
					`Manifest-Version: 1.0\nRuntime-Version: 8.3.27\nBase-Project: ${ext.baseProjectName}\n`,
					'utf8'
				);
				await fs.writeFile(
					path.join(ext.projectDir, 'src', 'Configuration', 'Configuration.mdo'),
					`<mdclass:Configuration><objectBelonging>Adopted</objectBelonging><name>${ext.extName}</name></mdclass:Configuration>\n`,
					'utf8'
				);
			}

			for (const target of resolveWizardInfobaseLinkTargets(
				planWithExt,
				planWithExt.extensions.map((e) => e.projectDir)
			)) {
				const linkFile = path.join(target, AGT_INFOBASE_LINKS_REL_PATH);
				await fs.mkdir(path.dirname(linkFile), { recursive: true });
				await fs.writeFile(linkFile, '{"version":1,"links":[]}', 'utf8');
			}

			assert.equal(fssync.existsSync(path.join(planWithExt.projectDir, AGT_INFOBASE_LINKS_REL_PATH)), false);

			invalidateProjectLayout(planWithExt.workspaceDir);
			const layout = await resolveProjectLayout(planWithExt.workspaceDir);
			assert.equal(
				path.resolve(layout.configuration?.dir ?? ''),
				path.resolve(planWithExt.projectDir)
			);
			assert.equal(layout.subProjects.length, 0);
			assert.equal(layout.extensions.length, 2);

			// 2. existingWorkspace -> [workspaceDir, projectDir, ...importedExtDirs] (только импортированные, без дублей)
			const existingPlan = planEdtWorkspaceCreate({
				mode: 'existingWorkspace',
				baseDir: path.join(tmp, 'SharedWs'),
				projectName: 'CrmApp',
				extensionNames: ['Ext1', 'Ext2'],
			});
			const ext1Dir = existingPlan.extensions[0].projectDir;
			assert.deepEqual(
				resolveWizardInfobaseLinkTargets(existingPlan, [ext1Dir, ext1Dir, path.join(tmp, 'Other')]),
				[existingPlan.workspaceDir, existingPlan.projectDir, ext1Dir]
			);
		});
	});

	test('planEdtWorkspaceCreate supports grouped Scheme B layout and suggestExtensionSlug', () => {
		const used = new Set<string>();
		assert.equal(suggestExtensionSlug('ОсновноеРасширение', used), 'osn');
		assert.equal(suggestExtensionSlug('AGY_КоннекторДанных', used), 'agy');
		assert.equal(suggestExtensionSlug('ВесТоваров', used), 'vt');
		assert.equal(suggestExtensionSlug('Колонтитулы', used), 'kol');
		const s1 = suggestExtensionSlug('ИнтеграцияБ24', used);
		const s2 = suggestExtensionSlug('ИнтеграцияБ24', used);
		assert.notEqual(s1, s2);
		assert.match(s1, /^[a-z0-9-]+$/);

		const groupedPlan = planEdtWorkspaceCreate({
			mode: 'newWorkspace',
			deploymentLayout: 'grouped',
			baseDir: path.join('D:', 'DEV', 'EDT'),
			projectName: 'DEMOAI27',
			extensionSpecs: [
				{ extName: 'ОсновноеРасширение' },
				{ extName: 'МоёРасширение', slug: 'custom_ext' },
			],
		});
		assert.equal(groupedPlan.deploymentLayout, 'grouped');
		assert.equal(groupedPlan.projectDir, path.join(groupedPlan.workspaceDir, 'cfg', 'DEMOAI27'));
		assert.equal(
			groupedPlan.extensions[0].projectDir,
			path.join(groupedPlan.workspaceDir, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение')
		);
		assert.equal(groupedPlan.extensions[0].slug, 'osn');
		assert.equal(
			groupedPlan.extensions[1].projectDir,
			path.join(groupedPlan.workspaceDir, 'cfe', 'custom-ext', 'DEMOAI27.МоёРасширение')
		);
	});
});
