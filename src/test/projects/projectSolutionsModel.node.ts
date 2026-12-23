/**
 * Unit-тесты (чистый Node, без vscode) модели решений 1С:
 * схлопывание контейнер ↔ конфигурация, группировка CFE и EPF/ERF,
 * дедупликация окно/диск, флаг плоского EDT-проекта, mtimeMs-кэш и decideProjectOpenAction.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	buildProjectSolutionsModel,
	clearProjectSolutionsModelCache,
	decideProjectOpenAction,
	isSameOrUnderPath,
	normalizeSolutionPath,
	sameSolutionPath,
} from '../../features/projects/projectSolutionsModel';
import { AGT_INFOBASE_LINKS_REL_PATH } from '../../shared/projectStateDir';

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
	clearProjectSolutionsModelCache();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'solutions-model-node-'));
	try {
		await fn(dir);
	} finally {
		clearProjectSolutionsModelCache();
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

function writeEdtProject(
	dir: string,
	opts: {
		readonly projectName: string;
		readonly nature: 'configuration' | 'extension' | 'externalObjects';
		readonly cfgName?: string;
		readonly version?: string;
		readonly runtimeVersion?: string;
		readonly baseProject?: string;
		readonly externalProcessorName?: string;
	}
): void {
	fs.mkdirSync(dir, { recursive: true });
	const natureId =
		opts.nature === 'configuration'
			? 'com._1c.g5.v8.dt.core.V8ConfigurationNature'
			: opts.nature === 'extension'
				? 'com._1c.g5.v8.dt.core.V8ExtensionNature'
				: 'com._1c.g5.v8.dt.core.V8ExternalObjectsNature';
	fs.writeFileSync(
		path.join(dir, '.project'),
		`<?xml version="1.0" encoding="UTF-8"?>\n<projectDescription><name>${opts.projectName}</name><natures><nature>${natureId}</nature></natures></projectDescription>\n`,
		'utf8'
	);
	if (opts.runtimeVersion || opts.baseProject) {
		fs.mkdirSync(path.join(dir, 'DT-INF'), { recursive: true });
		const lines = ['Manifest-Version: 1.0'];
		if (opts.runtimeVersion) {
			lines.push(`Runtime-Version: ${opts.runtimeVersion}`);
		}
		if (opts.baseProject) {
			lines.push(`Base-Project: ${opts.baseProject}`);
		}
		fs.writeFileSync(path.join(dir, 'DT-INF', 'PROJECT.PMF'), `${lines.join('\n')}\n`, 'utf8');
	}
	if (opts.nature === 'configuration' || opts.nature === 'extension') {
		fs.mkdirSync(path.join(dir, 'src', 'Configuration'), { recursive: true });
		const belonging = opts.nature === 'extension' ? '<objectBelonging>Adopted</objectBelonging>' : '';
		const ver = opts.version ? `<version>${opts.version}</version>` : '';
		fs.writeFileSync(
			path.join(dir, 'src', 'Configuration', 'Configuration.mdo'),
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass">${belonging}<name>${opts.cfgName ?? opts.projectName}</name>${ver}</mdclass:Configuration>\n`,
			'utf8'
		);
	} else if (opts.externalProcessorName) {
		const epDir = path.join(dir, 'src', 'ExternalDataProcessors', opts.externalProcessorName);
		fs.mkdirSync(epDir, { recursive: true });
		fs.writeFileSync(
			path.join(epDir, `${opts.externalProcessorName}.mdo`),
			`<mdclass:ExternalDataProcessor><name>${opts.externalProcessorName}</name></mdclass:ExternalDataProcessor>\n`,
			'utf8'
		);
	}
}

function writeInfobaseLink(dir: string, name: string, connect: string): void {
	const file = path.join(dir, AGT_INFOBASE_LINKS_REL_PATH);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(
		file,
		JSON.stringify({
			version: 1,
			defaultLinkId: 'dev',
			links: [{ id: 'dev', name, connect, isDefault: true }],
		}),
		'utf8'
	);
}

describe('projectSolutionsModel (pure Node)', () => {
	test('схлопывает контейнер DEMOAI27 (A) + cfg/DEMOAI27 (B) и группирует CFE глубины 3 и EPF', async () => {
		await withTempDir(async (tmp) => {
			const containerA = path.join(tmp, 'DEMOAI27');
			const configB = path.join(containerA, 'cfg', 'DEMOAI27');
			const extOsn = path.join(containerA, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');
			const epfProj = path.join(containerA, 'tools', 'ПечатьЧека');

			writeEdtProject(configB, {
				projectName: 'DEMOAI27',
				nature: 'configuration',
				cfgName: 'ДемоКонфигурация',
				version: '2.5.10.1',
				runtimeVersion: '8.3.27',
			});
			writeEdtProject(extOsn, {
				projectName: 'DEMOAI27.ОсновноеРасширение',
				nature: 'extension',
				cfgName: 'ОсновноеРасширение',
				version: '1.0.2',
				runtimeVersion: '8.3.27',
				baseProject: 'DEMOAI27',
			});
			writeEdtProject(epfProj, {
				projectName: 'ПечатьЧека',
				nature: 'externalObjects',
				runtimeVersion: '8.3.27',
				externalProcessorName: 'ПечатьЧека',
			});

			// Двойная привязка ИБ: у B приоритет над A; .env указывает на ./cfg/DEMOAI27/src
			writeInfobaseLink(containerA, 'LEGACY_A', 'Srvr="127.0.0.1";Ref="LEGACY_A";');
			writeInfobaseLink(configB, 'DEMOAI27_DEV', 'Srvr="127.0.0.1";Ref="DEMOAI27";');
			fs.writeFileSync(path.join(containerA, '.env'), 'EDT_PROJECT_SRC=./cfg/DEMOAI27/src\n', 'utf8');

			const model = await buildProjectSolutionsModel({
				windowProjects: [
					{ root: containerA, name: 'DEMOAI27', folder: containerA, kind: 'onec' },
					{ root: configB, name: 'DEMOAI27', folder: configB, kind: 'edt', edtProjectName: 'DEMOAI27' },
				],
				diskProjectRoots: [containerA, configB, extOsn],
				workspaceFolderRoots: [containerA],
				currentProjectRoot: configB,
				favoriteRoots: [containerA],
			});

			assert.equal(model.windowSolutions.length, 1);
			assert.equal(model.diskSolutions.length, 0);
			assert.equal(model.totalCount, 1);
			assert.equal(model.windowCount, 1);
			assert.equal(model.favoriteCount, 1);
			assert.equal(model.extensionCount, 1);

			const sol = model.windowSolutions[0];
			assert.equal(sameSolutionPath(sol.solutionRoot, containerA), true);
			assert.equal(sameSolutionPath(sol.configRoot, configB), true);
			assert.equal(sameSolutionPath(sol.srcDir ?? '', path.join(configB, 'src')), true);
			assert.equal(sol.kind, 'edt');
			assert.equal(sol.configurationName, 'ДемоКонфигурация');
			assert.equal(sol.version, '2.5.10.1');
			assert.equal(sol.runtimeVersion, '8.3.27');
			assert.equal(sol.linkedInfobase?.name, 'DEMOAI27_DEV');
			assert.equal(sol.inWindow, true);
			assert.equal(sol.isCurrent, true);
			assert.equal(sol.isFavorite, true);
			assert.equal(sol.isFlatEdtProject, false);
			assert.equal(sol.extensions.length, 1);
			assert.equal(sameSolutionPath(sol.extensions[0].root, extOsn), true);
			assert.equal(sol.extensions[0].baseProject, 'DEMOAI27');
			assert.equal(sol.externals.length, 1);
			assert.equal(sol.externals[0].kind, 'processor');
			assert.equal(sol.externals[0].name, 'ПечатьЧека');
		});
	});

	test('схлопывает EDT Workspace глубины 1 (DEMO27MRGEDT) и группирует дочернее расширение CFE', async () => {
		await withTempDir(async (tmp) => {
			const wsRoot = path.join(tmp, 'DEMO27MRGEDT');
			const mainCfg = path.join(wsRoot, 'DEMO27MRGEDT');
			const ext = path.join(wsRoot, 'DEMO27MRGEDT.ВесТоваров');

			fs.mkdirSync(path.join(wsRoot, '.metadata'), { recursive: true });
			writeInfobaseLink(wsRoot, 'MRG_IB', 'Srvr="127.0.0.1";Ref="MRG_IB";');
			writeEdtProject(mainCfg, {
				projectName: 'DEMO27MRGEDT',
				nature: 'configuration',
				cfgName: 'Розница',
				runtimeVersion: '8.3.27',
			});
			writeEdtProject(ext, {
				projectName: 'DEMO27MRGEDT.ВесТоваров',
				nature: 'extension',
				cfgName: 'ВесТоваров',
				runtimeVersion: '8.3.27',
				baseProject: 'DEMO27MRGEDT',
			});

			const model = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [wsRoot, mainCfg, ext],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});

			assert.equal(model.windowSolutions.length, 0);
			assert.equal(model.diskSolutions.length, 1);
			const sol = model.diskSolutions[0];
			assert.equal(sameSolutionPath(sol.solutionRoot, wsRoot), true);
			assert.equal(sameSolutionPath(sol.configRoot, mainCfg), true);
			assert.equal(sol.linkedInfobase?.name, 'MRG_IB');
			assert.equal(sol.isFlatEdtProject, false);
			assert.equal(sol.extensions.length, 1);
			assert.equal(sol.extensions[0].name, 'DEMO27MRGEDT.ВесТоваров');
		});
	});

	test('НЕ схлопывает монорепозиторий с 2+ независимыми основными конфигурациями', async () => {
		await withTempDir(async (tmp) => {
			const mono = path.join(tmp, 'monorepo');
			const app1 = path.join(mono, 'app1');
			const app2 = path.join(mono, 'app2');

			writeInfobaseLink(mono, 'MONO_LINK', 'File="C:\\db\\mono";');
			writeEdtProject(app1, { projectName: 'AppOne', nature: 'configuration', cfgName: 'Первая' });
			writeEdtProject(app2, { projectName: 'AppTwo', nature: 'configuration', cfgName: 'Вторая' });

			const model = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [mono],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});

			assert.equal(model.diskSolutions.length, 2);
			assert.deepEqual(
				model.diskSolutions.map((s) => s.name).sort(),
				['AppOne', 'AppTwo']
			);
			assert.equal(sameSolutionPath(model.diskSolutions[0].solutionRoot, model.diskSolutions[0].configRoot), true);
			assert.equal(sameSolutionPath(model.diskSolutions[1].solutionRoot, model.diskSolutions[1].configRoot), true);
		});
	});

	test('дедупликация window vs disk и вычисление isFlatEdtProject', async () => {
		await withTempDir(async (tmp) => {
			// Плоский EDT-проект (внутри лежит .metadata и .project рядом)
			const flatDir = path.join(tmp, 'DEMO27-MRG');
			fs.mkdirSync(path.join(flatDir, '.metadata'), { recursive: true });
			writeEdtProject(flatDir, {
				projectName: 'DEMO27-MRG',
				nature: 'configuration',
				cfgName: 'Плоская',
				runtimeVersion: '8.3.27',
			});

			// Валидный проект внутри EDT Workspace (родитель содержит .metadata)
			const validWs = path.join(tmp, 'VALID-WS');
			fs.mkdirSync(path.join(validWs, '.metadata'), { recursive: true });
			const nestedValid = path.join(validWs, 'MainCfg');
			writeEdtProject(nestedValid, {
				projectName: 'MainCfg',
				nature: 'configuration',
				cfgName: 'Валидная',
				runtimeVersion: '8.3.27',
			});

			const model = await buildProjectSolutionsModel({
				windowProjects: [
					{ root: flatDir, name: 'DEMO27-MRG', folder: flatDir, kind: 'edt', edtProjectName: 'DEMO27-MRG' },
				],
				diskProjectRoots: [flatDir, nestedValid],
				workspaceFolderRoots: [flatDir],
				currentProjectRoot: flatDir,
				favoriteRoots: [],
			});

			assert.equal(model.windowSolutions.length, 1);
			assert.equal(model.windowSolutions[0].isFlatEdtProject, true);
			// flatDir не дублируется в diskSolutions
			assert.equal(model.diskSolutions.length, 1);
			assert.equal(sameSolutionPath(model.diskSolutions[0].configRoot, nestedValid), true);
			assert.equal(model.diskSolutions[0].isFlatEdtProject, false);
		});
	});

	test('mtimeMs-кэш: тёплый прогон < 15 мс и сброс при изменении файла', async () => {
		await withTempDir(async (tmp) => {
			const ws = path.join(tmp, 'FAST-WS');
			const cfg = path.join(ws, 'Cfg');
			writeEdtProject(cfg, { projectName: 'Cfg', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeInfobaseLink(cfg, 'IB_ONE', 'Srvr="127.0.0.1";Ref="IB_ONE";');

			// Холодный прогон
			const cold = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [ws],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});
			assert.equal(cold.diskSolutions[0].linkedInfobase?.name, 'IB_ONE');

			// Тёплый прогон
			const warm = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [ws],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});
			assert.ok(warm.buildDurationMs < 15, `Ожидалось < 15 мс, получено ${warm.buildDurationMs} мс`);

			// Обновляем файл с гарантированно другим mtimeMs
			const linkFile = path.join(cfg, AGT_INFOBASE_LINKS_REL_PATH);
			writeInfobaseLink(cfg, 'IB_TWO', 'Srvr="127.0.0.1";Ref="IB_TWO";');
			const nextTime = new Date(Date.now() + 5000);
			fs.utimesSync(linkFile, nextTime, nextTime);

			const updated = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [ws],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});
			assert.equal(updated.diskSolutions[0].linkedInfobase?.name, 'IB_TWO');
		});
	});

	test('decideProjectOpenAction: in-window приоритет solutionRoot A (и fallback на configRoot B), CFE без подъёма и без ложного срабатывания на общую папку', () => {
		const devRoot = normalizeSolutionPath('D:\\DEV');
		const containerA = normalizeSolutionPath('D:\\DEV\\DEMOAI27');
		const configB = normalizeSolutionPath('D:\\DEV\\DEMOAI27\\cfg\\DEMOAI27');
		const extC = normalizeSolutionPath('D:\\DEV\\DEMOAI27\\cfe\\osn\\Ext');
		const diskOther = normalizeSolutionPath('D:\\DEV\\AnotherProject');

		const windowSolutions = [{ projectRoot: containerA, solutionRoot: containerA, configRoot: configB }];
		const windowProjectRoots = [containerA, configB, extC];

		// 1a. Когда solutionRoot A есть в windowProjectRoots -> и A, и B (configRoot) выбирают A
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: containerA,
				workspaceFolderRoots: [devRoot],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
			}),
			{ action: 'selectInWindow', targetRoot: containerA }
		);
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: configB,
				workspaceFolderRoots: [devRoot],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
			}),
			{ action: 'selectInWindow', targetRoot: containerA }
		);

		// 1b. Когда solutionRoot (чистый EDT Workspace DEMO27MRGEDT) отсутствует в windowProjectRoots -> fallback на configRoot
		const mrgWs = normalizeSolutionPath('D:\\DEV\\DEMO27MRGEDT');
		const mrgConfig = normalizeSolutionPath('D:\\DEV\\DEMO27MRGEDT\\DEMO27MRGEDT');
		const mrgExt = normalizeSolutionPath('D:\\DEV\\DEMO27MRGEDT\\DEMO27MRGEDT.ВесТоваров');
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: mrgWs,
				workspaceFolderRoots: [mrgWs],
				windowProjectRoots: [mrgConfig, mrgExt],
				windowSolutions: [{ projectRoot: mrgConfig, solutionRoot: mrgWs, configRoot: mrgConfig }],
				hasWorkspaceFile: false,
			}),
			{ action: 'selectInWindow', targetRoot: mrgConfig }
		);

		// 2. Клик по расширению C -> selectInWindow на само расширение C
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: extC,
				workspaceFolderRoots: [devRoot],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
			}),
			{ action: 'selectInWindow', targetRoot: extC }
		);

		// 3. Открытие стороннего проекта D:\DEV\AnotherProject под общей папкой D:\DEV -> НЕ selectInWindow!
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: diskOther,
				workspaceFolderRoots: [devRoot],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
			}),
			{ action: 'openFolder', folderUriPath: diskOther, forceNewWindow: false }
		);

		// 4. Несохранённый Untitled Multi-Root Workspace -> promptUntitledMultiRoot
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: diskOther,
				workspaceFolderRoots: [containerA, normalizeSolutionPath('D:\\DEV\\KDM')],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
			}),
			{ action: 'promptUntitledMultiRoot', folderUriPath: diskOther }
		);

		// 5. Сохранённый .code-workspace (hasWorkspaceFile: true) -> openFolder(..., false)
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: diskOther,
				workspaceFolderRoots: [containerA, normalizeSolutionPath('D:\\DEV\\KDM')],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: true,
			}),
			{ action: 'openFolder', folderUriPath: diskOther, forceNewWindow: false }
		);

		// 6. forceNewWindow: true всегда открывает в новом окне
		assert.deepEqual(
			decideProjectOpenAction({
				targetPath: containerA,
				workspaceFolderRoots: [devRoot],
				windowProjectRoots,
				windowSolutions,
				hasWorkspaceFile: false,
				forceNewWindow: true,
			}),
			{ action: 'openFolder', folderUriPath: containerA, forceNewWindow: true }
		);
	});

	test('standalone CFE без базовой конфигурации и внешний отчёт ExternalReports', async () => {
		await withTempDir(async (tmp) => {
			const standaloneCfe = path.join(tmp, 'StandaloneCfe');
			writeEdtProject(standaloneCfe, {
				projectName: 'StandaloneCfe',
				nature: 'extension',
				cfgName: 'ОтдельноеРасширение',
				baseProject: 'MissingBase',
				runtimeVersion: '8.3.27',
			});

			const solutionWithReport = path.join(tmp, 'SolutionWithReport');
			const cfg = path.join(solutionWithReport, 'MainCfg');
			writeInfobaseLink(solutionWithReport, 'REPORT_IB', 'Srvr="127.0.0.1";Ref="REPORT_IB";');
			writeEdtProject(cfg, {
				projectName: 'MainCfg',
				nature: 'configuration',
				cfgName: 'Основная',
				runtimeVersion: '8.3.27',
			});
			const reportProj = path.join(solutionWithReport, 'ext_reports', 'СверкаОстатков');
			writeEdtProject(reportProj, {
				projectName: 'СверкаОстатков',
				nature: 'externalObjects',
				runtimeVersion: '8.3.27',
			});
			const erfDir = path.join(reportProj, 'src', 'ExternalReports', 'СверкаОстатков');
			fs.mkdirSync(erfDir, { recursive: true });
			fs.writeFileSync(
				path.join(erfDir, 'СверкаОстатков.mdo'),
				'<mdclass:ExternalReport><name>СверкаОстатков</name></mdclass:ExternalReport>\n',
				'utf8'
			);

			const model = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [standaloneCfe, solutionWithReport],
				workspaceFolderRoots: [],
				favoriteRoots: [],
			});

			assert.equal(model.diskSolutions.length, 2);
			const reportSol = model.diskSolutions.find((s) => sameSolutionPath(s.configRoot, cfg));
			assert.ok(reportSol, 'Ожидалось решение с основной конфигурацией');
			assert.equal(reportSol.externals.length, 1);
			assert.equal(reportSol.externals[0].kind, 'report');
			assert.equal(reportSol.externals[0].name, 'СверкаОстатков');

			const cfeSol = model.diskSolutions.find((s) => sameSolutionPath(s.configRoot, standaloneCfe));
			assert.ok(cfeSol, 'Standalone CFE должен отображаться как отдельное решение при отсутствии базовой конфигурации');
			assert.equal(cfeSol.extensions.length, 1);
			assert.equal(model.extensionCount, 1);
		});
	});

	test('allSolutions сохраняет единую сортировку (isCurrent -> inWindow -> isFavorite -> алфавит) и обратную совместимость windowSolutions/diskSolutions', async () => {
		await withTempDir(async (tmp) => {
			const zetaCurrent = path.join(tmp, 'ZetaCurrent');
			const betaInWin = path.join(tmp, 'BetaInWindow');
			const alphaFav = path.join(tmp, 'AlphaFavorite');
			const deltaDisk = path.join(tmp, 'DeltaDisk');
			const gammaDisk = path.join(tmp, 'GammaDisk');

			writeEdtProject(zetaCurrent, { projectName: 'ZetaCurrent', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(betaInWin, { projectName: 'BetaInWindow', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(alphaFav, { projectName: 'AlphaFavorite', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(deltaDisk, { projectName: 'DeltaDisk', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(gammaDisk, { projectName: 'GammaDisk', nature: 'configuration', runtimeVersion: '8.3.27' });

			const model = await buildProjectSolutionsModel({
				windowProjects: [
					{ root: betaInWin, name: 'BetaInWindow', folder: betaInWin, kind: 'edt', edtProjectName: 'BetaInWindow' },
					{ root: zetaCurrent, name: 'ZetaCurrent', folder: zetaCurrent, kind: 'edt', edtProjectName: 'ZetaCurrent' },
				],
				diskProjectRoots: [gammaDisk, alphaFav, deltaDisk, zetaCurrent, betaInWin],
				workspaceFolderRoots: [betaInWin, zetaCurrent],
				currentProjectRoot: zetaCurrent,
				favoriteRoots: [alphaFav, deltaDisk.replace(/DeltaDisk$/, 'NON_EXISTENT')],
			});

			assert.deepEqual(
				model.allSolutions.map((s) => s.name),
				['ZetaCurrent', 'BetaInWindow', 'AlphaFavorite', 'DeltaDisk', 'GammaDisk']
			);
			assert.deepEqual(
				model.windowSolutions.map((s) => s.name),
				['ZetaCurrent', 'BetaInWindow']
			);
			assert.deepEqual(
				model.diskSolutions.map((s) => s.name),
				['AlphaFavorite', 'DeltaDisk', 'GammaDisk']
			);
			assert.equal(model.totalCount, 5);
			assert.equal(model.windowCount, 2);
			assert.equal(model.favoriteCount, 1);
		});
	});

	test('hiddenRoots исключает проекты на диске, пересчитывает счётчики, но никогда не прячет inWindow', async () => {
		await withTempDir(async (tmp) => {
			const openSol = path.join(tmp, 'OpenInWin');
			const visibleDisk = path.join(tmp, 'VisibleDisk');
			const hiddenDisk = path.join(tmp, 'HiddenDisk');
			const hiddenCfe = path.join(hiddenDisk, 'cfe', 'HiddenExt');
			const hiddenCfg = path.join(hiddenDisk, 'cfg', 'HiddenMain');

			writeEdtProject(openSol, { projectName: 'OpenInWin', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(visibleDisk, { projectName: 'VisibleDisk', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeInfobaseLink(hiddenDisk, 'HIDDEN_IB', 'Srvr="127.0.0.1";Ref="HIDDEN_IB";');
			writeEdtProject(hiddenCfg, { projectName: 'HiddenMain', nature: 'configuration', runtimeVersion: '8.3.27' });
			writeEdtProject(hiddenCfe, {
				projectName: 'HiddenExt',
				nature: 'extension',
				baseProject: 'HiddenMain',
				runtimeVersion: '8.3.27',
			});

			const model = await buildProjectSolutionsModel({
				windowProjects: [
					{ root: openSol, name: 'OpenInWin', folder: openSol, kind: 'edt', edtProjectName: 'OpenInWin' },
				],
				diskProjectRoots: [openSol, visibleDisk, hiddenDisk],
				workspaceFolderRoots: [openSol],
				currentProjectRoot: openSol,
				favoriteRoots: [visibleDisk, hiddenDisk],
				hiddenRoots: [openSol, hiddenDisk],
			});

			// inWindow === true НИКОГДА не скрывается даже при наличии в hiddenRoots
			assert.deepEqual(
				model.allSolutions.map((s) => s.name),
				['OpenInWin', 'VisibleDisk']
			);
			assert.deepEqual(
				model.windowSolutions.map((s) => s.name),
				['OpenInWin']
			);
			assert.deepEqual(
				model.diskSolutions.map((s) => s.name),
				['VisibleDisk']
			);

			// Счётчики пересчитаны только по видимым решениям (скрытый CFE и скрытый избранный исключены)
			assert.equal(model.totalCount, 2);
			assert.equal(model.windowCount, 1);
			assert.equal(model.favoriteCount, 1);
			assert.equal(model.extensionCount, 0);

			// hiddenSolutions содержит только действительно скрытый проект, без openSol
			assert.equal(model.hiddenCount, 1);
			assert.equal(model.hiddenSolutions.length, 1);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].solutionRoot, hiddenDisk), true);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].configRoot, hiddenCfg), true);
			assert.equal(model.hiddenSolutions[0].name, 'HiddenMain');
		});
	});

	test('схлопывание пары (solutionRoot, configRoot) в hiddenSolutions даже после удаления из diskProjectRoots', async () => {
		await withTempDir(async (tmp) => {
			const containerA = path.join(tmp, 'ContainerA');
			const configB = path.join(containerA, 'cfg', 'ConfigB');

			const model = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [],
				workspaceFolderRoots: [],
				favoriteRoots: [],
				// Переданы в обратном порядке (configB раньше containerA), чтобы проверить сортировку shortest-first
				hiddenRoots: [configB, containerA],
			});

			assert.equal(model.totalCount, 0);
			assert.equal(model.hiddenCount, 1);
			assert.equal(model.hiddenSolutions.length, 1);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].solutionRoot, containerA), true);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].configRoot, configB), true);
			assert.equal(model.hiddenSolutions[0].name, 'ContainerA');
		});
	});

	test('регрессия: каталог с префиксом .. (..weirdName) корректно определяется как вложенный и скрывается под родителем', async () => {
		await withTempDir(async (tmp) => {
			const parentDir = path.join(tmp, 'ParentDir');
			const weirdChild = path.join(parentDir, '..weirdName');
			const outsideSibling = path.join(parentDir, '..', 'other');

			assert.equal(isSameOrUnderPath(weirdChild, parentDir), true);
			assert.equal(isSameOrUnderPath(outsideSibling, parentDir), false);

			writeInfobaseLink(parentDir, 'PARENT_IB', 'Srvr="127.0.0.1";Ref="PARENT_IB";');
			writeEdtProject(weirdChild, {
				projectName: '..weirdName',
				nature: 'configuration',
				cfgName: 'WeirdCfg',
				runtimeVersion: '8.3.27',
			});

			const model = await buildProjectSolutionsModel({
				windowProjects: [],
				diskProjectRoots: [parentDir, weirdChild],
				workspaceFolderRoots: [],
				favoriteRoots: [],
				hiddenRoots: [parentDir],
			});

			assert.equal(model.totalCount, 0);
			assert.equal(model.allSolutions.length, 0);
			assert.equal(model.hiddenCount, 1);
			assert.equal(model.hiddenSolutions.length, 1);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].solutionRoot, parentDir), true);
			assert.equal(sameSolutionPath(model.hiddenSolutions[0].configRoot, weirdChild), true);
		});
	});

	test('активное дочернее расширение выставляет hasCurrentChild (не isCurrent) и позволяет вернуть основную конфигурацию', async () => {
		await withTempDir(async (tmp) => {
			const containerA = path.join(tmp, 'DEMOAI27');
			const configB = path.join(containerA, 'cfg', 'DEMOAI27');
			const extOsn = path.join(containerA, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');
			const otherProj = path.join(tmp, 'AAA_Other');

			writeEdtProject(configB, {
				projectName: 'DEMOAI27',
				nature: 'configuration',
				cfgName: 'ДемоКонфигурация',
				runtimeVersion: '8.3.27',
			});
			writeEdtProject(extOsn, {
				projectName: 'DEMOAI27.ОсновноеРасширение',
				nature: 'extension',
				cfgName: 'ОсновноеРасширение',
				runtimeVersion: '8.3.27',
				baseProject: 'DEMOAI27',
			});
			writeEdtProject(otherProj, {
				projectName: 'AAA_Other',
				nature: 'configuration',
				runtimeVersion: '8.3.27',
			});

			const model = await buildProjectSolutionsModel({
				windowProjects: [
					{ root: containerA, name: 'DEMOAI27', folder: containerA, kind: 'onec' },
					{ root: configB, name: 'DEMOAI27', folder: configB, kind: 'edt', edtProjectName: 'DEMOAI27' },
					{ root: extOsn, name: 'DEMOAI27.ОсновноеРасширение', folder: extOsn, kind: 'edt', baseProject: 'DEMOAI27' },
					{ root: otherProj, name: 'AAA_Other', folder: otherProj, kind: 'edt', edtProjectName: 'AAA_Other' },
				],
				diskProjectRoots: [containerA, otherProj],
				workspaceFolderRoots: [containerA, otherProj],
				currentProjectRoot: extOsn,
				favoriteRoots: [],
			});

			const sol = model.windowSolutions.find((s) => sameSolutionPath(s.solutionRoot, containerA));
			assert.ok(sol, 'Ожидалось решение DEMOAI27');
			assert.equal(sol.isCurrent, false, 'Основная конфигурация не должна помечаться активной, когда активно CFE');
			assert.equal(sol.hasCurrentChild, true, 'Решение должно иметь hasCurrentChild === true');
			assert.equal(sol.extensions.length, 1);
			assert.equal(sol.extensions[0].isCurrent, true);

			// Решение с активным дочерним расширением всё равно остаётся первым в списке
			assert.equal(sameSolutionPath(model.allSolutions[0].solutionRoot, containerA), true);

			// Переключение обратно на containerA или configB выбирает основное решение в окне
			const windowSolutions = [{ projectRoot: containerA, solutionRoot: containerA, configRoot: configB }];
			assert.deepEqual(
				decideProjectOpenAction({
					targetPath: containerA,
					workspaceFolderRoots: [containerA, otherProj],
					windowProjectRoots: [containerA, configB, extOsn, otherProj],
					windowSolutions,
					hasWorkspaceFile: false,
				}),
				{ action: 'selectInWindow', targetRoot: normalizeSolutionPath(containerA) }
			);
			assert.deepEqual(
				decideProjectOpenAction({
					targetPath: configB,
					workspaceFolderRoots: [containerA, otherProj],
					windowProjectRoots: [containerA, configB, extOsn, otherProj],
					windowSolutions,
					hasWorkspaceFile: false,
				}),
				{ action: 'selectInWindow', targetRoot: normalizeSolutionPath(containerA) }
			);

			// Если окно открыто напрямую на папке расширения (без родителя), клик по родителю открывает папку,
			// а не возвращает selectInWindow на это же расширение
			assert.deepEqual(
				decideProjectOpenAction({
					targetPath: containerA,
					workspaceFolderRoots: [extOsn],
					windowProjectRoots: [extOsn],
					windowSolutions: [],
					hasWorkspaceFile: false,
				}),
				{ action: 'openFolder', folderUriPath: normalizeSolutionPath(containerA), forceNewWindow: false }
			);
		});
	});
});
