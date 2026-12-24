/**
 * Pure-Node приёмочные и регрессионные тесты Block 3:
 * - умный подъём `solutionRoot` для Навигатора метаданных (`resolveMetadataSolutionRoot`, `loadProjectMetadataTree`);
 * - быстрое обнаружение CFE и `EPF`/`ERF` (`discoverEdtSourcesAsync`, `discoverEdtSources`, `discoverEdtExternalFoldersAsync`, `scanEdtProjectCompactAsync`);
 * - отсутствие ложного подъёма на CFE и конкурирующих конфигурациях (включая глубину 2–3);
 * - `MetadataTreeDataProvider` (`showsProject`, `refresh()`, `rebuildItemCache`, `bindIndexDeltaWatcher`);
 * - тёплый кэш `< 5 мс` и самовосстановление L2 `WorkspaceMetadataIndex` + `revalidateNow({ deep: true })`.
 *
 * Запуск: node --test out/test/metadata/metadataSolutionRoot.node.js
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, test } from 'node:test';

type Listener<T> = (e: T) => unknown;

class MockEventEmitter<T> {
	private readonly listeners = new Set<Listener<T>>();
	readonly event = (listener: Listener<T>): { dispose(): void } => {
		this.listeners.add(listener);
		return {
			dispose: () => {
				this.listeners.delete(listener);
			},
		};
	};
	fire(data: T): void {
		for (const listener of [...this.listeners]) {
			listener(data);
		}
	}
	dispose(): void {
		this.listeners.clear();
	}
}

class MockUri {
	readonly scheme = 'file';
	constructor(readonly fsPath: string) {}
	get path(): string {
		return this.fsPath.replace(/\\/g, '/');
	}
	toString(): string {
		return `file://${this.path}`;
	}
	static file(fsPath: string): MockUri {
		return new MockUri(path.resolve(fsPath));
	}
	static joinPath(base: { fsPath: string }, ...segments: string[]): MockUri {
		return MockUri.file(path.join(base.fsPath, ...segments));
	}
}

class MockThemeIcon {
	constructor(readonly id: string, readonly color?: unknown) {}
}

class MockThemeColor {
	constructor(readonly id: string) {}
}

class MockTreeItem {
	contextValue?: string;
	iconPath?: unknown;
	tooltip?: string;
	description?: string;
	resourceUri?: MockUri;
	command?: unknown;
	constructor(
		public label: string,
		public collapsibleState: number = 0
	) {}
}

class MockRelativePattern {
	constructor(readonly base: unknown, readonly pattern: string) {}
}

class MockDisposable {
	constructor(private readonly callOnDispose: () => void = () => undefined) {}
	dispose(): void {
		this.callOnDispose();
	}
	static from(...items: Array<{ dispose(): void }>): MockDisposable {
		return new MockDisposable(() => {
			for (const item of items) {
				try {
					item.dispose();
				} catch {
					// ignore
				}
			}
		});
	}
}

const workspaceFoldersChangedEmitter = new MockEventEmitter<void>();
const mockWorkspaceState = {
	folders: [] as Array<{ uri: MockUri; name: string; index: number }>,
	isTrusted: true,
};

const nodeRequire = createRequire(__filename);
const NodeModule = nodeRequire('node:module') as {
	_load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = NodeModule._load;
NodeModule._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
	if (request === 'vscode') {
		return {
			EventEmitter: MockEventEmitter,
			Disposable: MockDisposable,
			ExtensionMode: { Production: 1, Development: 2, Test: 3 },
			TreeItem: MockTreeItem,
			TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
			ThemeIcon: MockThemeIcon,
			ThemeColor: MockThemeColor,
			RelativePattern: MockRelativePattern,
			Uri: MockUri,
			window: {
				createOutputChannel: () => ({
					error: () => undefined,
					warn: () => undefined,
					info: () => undefined,
					debug: () => undefined,
					trace: () => undefined,
					appendLine: () => undefined,
					show: () => undefined,
					dispose: () => undefined,
				}),
				showWarningMessage: () => Promise.resolve(undefined),
			},
			workspace: {
				get workspaceFolders() {
					return mockWorkspaceState.folders;
				},
				get isTrusted() {
					return mockWorkspaceState.isTrusted;
				},
				onDidChangeWorkspaceFolders: workspaceFoldersChangedEmitter.event,
				onDidChangeConfiguration: () => ({ dispose: () => undefined }),
				onDidDeleteFiles: () => ({ dispose: () => undefined }),
				onDidRenameFiles: () => ({ dispose: () => undefined }),
				onDidGrantWorkspaceTrust: () => ({ dispose: () => undefined }),
				createFileSystemWatcher: () => ({
					onDidChange: () => ({ dispose: () => undefined }),
					onDidCreate: () => ({ dispose: () => undefined }),
					onDidDelete: () => ({ dispose: () => undefined }),
					dispose: () => undefined,
				}),
				getConfiguration: () => ({ get: () => undefined }),
			},
			commands: {
				executeCommand: () => Promise.resolve(undefined),
			},
			env: {},
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const {
	discoverEdtExternalFoldersAsync,
	discoverEdtSourcesAsync,
	scanEdtProjectCompactAsync,
} = require('../../features/metadata/edtFastScanner') as typeof import('../../features/metadata/edtFastScanner');
const { discoverEdtSources } = require('../../features/metadata/edtMetadataTree') as typeof import('../../features/metadata/edtMetadataTree');
const { isSameOrUnderSolutionPath } = require('../../features/metadata/metadataSolutionRoot') as typeof import('../../features/metadata/metadataSolutionRoot');
const {
	clearMetadataSolutionRootCache,
	loadProjectMetadataTree,
	resolveMetadataSolutionRoot,
} = require('../../features/metadata/metadataCatalogTree') as typeof import('../../features/metadata/metadataCatalogTree');
const { MetadataTreeDataProvider } = require('../../features/metadata/metadataNavigatorController') as typeof import('../../features/metadata/metadataNavigatorController');
const { WorkspaceMetadataIndex } = require('../../features/metadata/workspaceMetadataIndex') as typeof import('../../features/metadata/workspaceMetadataIndex');
const { WorkspaceMetadataIndexHost } = require('../../features/metadata/workspaceMetadataIndexHost') as typeof import('../../features/metadata/workspaceMetadataIndexHost');
const { invalidateProjectLayout } = require('../../shared/workspace/layoutScanner') as typeof import('../../shared/workspace/layoutScanner');
const { AGT_INFOBASE_LINKS_REL_PATH } = require('../../shared/projectStateDir') as typeof import('../../shared/projectStateDir');
const { initWorkspaceProjects, refreshProjects } = require('../../shared/workspace/workspaceProjectRegistry') as typeof import('../../shared/workspace/workspaceProjectRegistry');
const { createMockExtensionContext } = require('../fixtures/mocks/vscodeMocks') as typeof import('../fixtures/mocks/vscodeMocks');

function writeFileEnsureDir(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function writeEdtConfigProject(
	dir: string,
	opts: {
		readonly projectName: string;
		readonly cfgName?: string;
		readonly synonym?: string;
		readonly kind: 'main' | 'extension';
		readonly omitAdoptedInMdo?: boolean;
		readonly baseProject?: string;
		readonly nature?: 'configuration' | 'extension' | 'none';
		readonly catalogName?: string;
		readonly uuidSuffix?: string;
	}
): void {
	const uuidTail = opts.uuidSuffix ?? '000000000001';
	const nature = opts.nature ?? (opts.kind === 'extension' ? 'extension' : 'configuration');
	if (nature !== 'none') {
		const natureTag =
			nature === 'extension'
				? 'com._1c.g5.v8.dt.core.V8ExtensionNature'
				: 'com._1c.g5.v8.dt.core.V8ConfigurationNature';
		writeFileEnsureDir(
			path.join(dir, '.project'),
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<projectDescription>`,
				`  <name>${opts.projectName}</name>`,
				`  <natures><nature>${natureTag}</nature></natures>`,
				`</projectDescription>`,
			].join('\n')
		);
	}

	const pmfLines = ['Manifest-Version: 1.0', 'Runtime-Version: 8.3.27'];
	if (opts.baseProject) {
		pmfLines.push(`Base-Project: ${opts.baseProject}`);
	}
	writeFileEnsureDir(path.join(dir, 'DT-INF', 'PROJECT.PMF'), `${pmfLines.join('\n')}\n`);

	const catalogRef = opts.catalogName ? `  <catalogs>Catalog.${opts.catalogName}</catalogs>\n` : '';
	const belongingTag =
		opts.kind === 'extension' && !opts.omitAdoptedInMdo ? '  <objectBelonging>Adopted</objectBelonging>\n' : '';
	const synTag = opts.synonym
		? `  <synonym><key>ru</key><value>${opts.synonym}</value></synonym>\n`
		: '';
	writeFileEnsureDir(
		path.join(dir, 'src', 'Configuration', 'Configuration.mdo'),
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-${uuidTail}">`,
			belongingTag.trimEnd(),
			`  <name>${opts.cfgName ?? opts.projectName}</name>`,
			synTag.trimEnd(),
			`  <compatibilityMode>Version8_3_27</compatibilityMode>`,
			catalogRef.trimEnd(),
			`</mdclass:Configuration>`,
		]
			.filter(Boolean)
			.join('\n')
	);

	if (opts.catalogName) {
		writeFileEnsureDir(
			path.join(dir, 'src', 'Catalogs', opts.catalogName, `${opts.catalogName}.mdo`),
			[
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-${uuidTail}">`,
				`  <name>${opts.catalogName}</name>`,
				`  <synonym><key>ru</key><value>${opts.catalogName}</value></synonym>`,
				`</mdclass:Catalog>`,
			].join('\n')
		);
	}
}

function writeExternalMdo(
	dir: string,
	kind: 'ExternalDataProcessor' | 'ExternalReport',
	name: string,
	underSrc = true
): string {
	const folder = kind === 'ExternalDataProcessor' ? 'ExternalDataProcessors' : 'ExternalReports';
	const base = underSrc ? path.join(dir, 'src', folder, name) : path.join(dir, folder, name);
	const mdoPath = path.join(base, `${name}.mdo`);
	writeFileEnsureDir(
		mdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:${kind} xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="33333333-3333-3333-3333-000000000001">`,
			`  <name>${name}</name>`,
			`  <synonym><key>ru</key><value>${name}</value></synonym>`,
			`</mdclass:${kind}>`,
		].join('\n')
	);
	return mdoPath;
}

function createTestContext(tmpRoot: string) {
	const extRoot = path.resolve(__dirname, '../../..');
	const context = createMockExtensionContext(tmpRoot, extRoot);
	const mutable = context as unknown as {
		globalStorageUri: MockUri;
		globalStoragePath: string;
		storageUri: MockUri;
		storagePath: string;
	};
	const storageDir = path.join(tmpRoot, '.mock-storage');
	const globalDir = path.join(tmpRoot, '.mock-global-storage');
	fs.mkdirSync(storageDir, { recursive: true });
	fs.mkdirSync(globalDir, { recursive: true });
	mutable.storagePath = storageDir;
	mutable.storageUri = MockUri.file(storageDir);
	mutable.globalStoragePath = globalDir;
	mutable.globalStorageUri = MockUri.file(globalDir);
	return context;
}

function normEq(a: string, b: string): boolean {
	const ra = path.normalize(path.resolve(a));
	const rb = path.normalize(path.resolve(b));
	return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

const tempRoots: string[] = [];
function createTempRoot(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	tempRoots.push(dir);
	return dir;
}

let projectsInitialized = false;
async function setWorkspaceFoldersForTest(context: ReturnType<typeof createTestContext>, folders: readonly string[]): Promise<void> {
	mockWorkspaceState.folders = folders.map((f, index) => ({
		uri: MockUri.file(f),
		name: path.basename(f),
		index,
	}));
	if (!projectsInitialized) {
		projectsInitialized = true;
		initWorkspaceProjects(context);
	} else {
		workspaceFoldersChangedEmitter.fire();
	}
	await refreshProjects();
}

describe('metadataSolutionRoot (pure Node)', () => {
	afterEach(() => {
		WorkspaceMetadataIndexHost.disposeAll();
		clearMetadataSolutionRootCache();
		invalidateProjectLayout();
		mockWorkspaceState.folders = [];
		mockWorkspaceState.isTrusted = true;
		while (tempRoots.length > 0) {
			const dir = tempRoots.pop();
			if (dir) {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		}
	});

	test('поднимает DEMO27MRGEDT\\DEMO27MRGEDT -> DEMO27MRGEDT и классифицирует CFE через Base-Project / V8ExtensionNature (async + sync паритет)', async () => {
		const tmp = createTempRoot('agt-sol-mrg-');
		const wsRoot = path.join(tmp, 'DEMO27MRGEDT');
		const mainDir = path.join(wsRoot, 'DEMO27MRGEDT');
		const extWeight = path.join(wsRoot, 'DEMO27MRGEDT.ВесТоваров');
		const extHeader = path.join(wsRoot, 'DEMO27MRGEDT.Колонтитулы');

		fs.mkdirSync(path.join(wsRoot, '.metadata'), { recursive: true });
		writeEdtConfigProject(mainDir, {
			projectName: 'DEMO27MRGEDT',
			cfgName: 'ДемонстрационноеПриложение',
			synonym: 'Демонстрационное приложение',
			kind: 'main',
			catalogName: 'Номенклатура',
			uuidSuffix: '000000000001',
		});
		writeEdtConfigProject(extWeight, {
			projectName: 'DEMO27MRGEDT.ВесТоваров',
			cfgName: 'ВесТоваров',
			kind: 'extension',
			baseProject: 'DEMO27MRGEDT',
			catalogName: 'Номенклатура',
			uuidSuffix: '000000000002',
		});
		// Без <objectBelonging>Adopted</objectBelonging> в Configuration.mdo: классификация только по Base-Project / V8ExtensionNature
		writeEdtConfigProject(extHeader, {
			projectName: 'DEMO27MRGEDT.Колонтитулы',
			cfgName: 'Колонтитулы',
			kind: 'extension',
			omitAdoptedInMdo: true,
			baseProject: 'DEMO27MRGEDT',
			nature: 'extension',
			uuidSuffix: '000000000003',
		});

		const resolved = await resolveMetadataSolutionRoot(mainDir, [wsRoot]);
		assert.equal(normEq(resolved, wsRoot), true, `Ожидался подъём до ${wsRoot}, получено ${resolved}`);

		const [asyncSources, syncSources] = await Promise.all([
			discoverEdtSourcesAsync(wsRoot),
			Promise.resolve(discoverEdtSources(wsRoot)),
		]);
		assert.deepEqual(
			asyncSources.map((s) => ({ kind: s.kind, id: s.id })),
			syncSources.map((s) => ({ kind: s.kind, id: s.id }))
		);
		assert.equal(asyncSources.filter((s) => s.kind === 'main').length, 1);
		assert.equal(asyncSources.filter((s) => s.kind === 'extension').length, 2);

		const context = createTestContext(tmp);
		await setWorkspaceFoldersForTest(context, [mainDir]);
		const dto = await loadProjectMetadataTree(context, mainDir);
		assert.equal(normEq(dto.projectRoot, wsRoot), true);
		assert.equal(dto.sources.filter((s) => s.kind === 'main').length, 1);
		assert.equal(dto.sources.filter((s) => s.kind === 'extension').length, 2);
		assert.ok(dto.sources.some((s) => s.id === 'ext:ВесТоваров'));
		assert.ok(dto.sources.some((s) => s.id === 'ext:Колонтитулы'));
	});

	test('поднимает DEMOAI27\\cfg\\DEMOAI27 -> DEMOAI27 с .agt/infobase-links.json внутри cfg/DEMOAI27 и находит CFE + EPF + ERF', async () => {
		const tmp = createTempRoot('agt-sol-demoai-');
		const solRoot = path.join(tmp, 'DEMOAI27');
		const cfgDir = path.join(solRoot, 'cfg', 'DEMOAI27');
		const extOsn = path.join(solRoot, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');
		const extTest = path.join(solRoot, 'cfe', 'DEMOAI27.Тест');

		writeEdtConfigProject(cfgDir, {
			projectName: 'DEMOAI27',
			cfgName: 'ДемоКонфигурация',
			kind: 'main',
			catalogName: 'Организации',
			uuidSuffix: '000000000010',
		});
		writeFileEnsureDir(
			path.join(cfgDir, AGT_INFOBASE_LINKS_REL_PATH),
			JSON.stringify({ version: 1, defaultLinkId: 'dev', links: [{ id: 'dev', name: 'DEV', connect: 'File="db";' }] })
		);
		writeEdtConfigProject(extOsn, {
			projectName: 'DEMOAI27.ОсновноеРасширение',
			cfgName: 'ОсновноеРасширение',
			kind: 'extension',
			baseProject: 'DEMOAI27',
			uuidSuffix: '000000000011',
		});
		writeEdtConfigProject(extTest, {
			projectName: 'DEMOAI27.Тест',
			cfgName: 'Тест',
			kind: 'extension',
			omitAdoptedInMdo: true,
			baseProject: 'DEMOAI27',
			uuidSuffix: '000000000012',
		});
		writeExternalMdo(path.join(solRoot, 'epf', 'EPF'), 'ExternalDataProcessor', 'EPF', true);
		writeExternalMdo(path.join(solRoot, 'erf', 'ERF'), 'ExternalReport', 'ERF', true);

		const resolved = await resolveMetadataSolutionRoot(cfgDir, [solRoot]);
		assert.equal(normEq(resolved, solRoot), true);

		const context = createTestContext(tmp);
		await setWorkspaceFoldersForTest(context, [cfgDir]);
		const dto = await loadProjectMetadataTree(context, cfgDir);
		assert.equal(normEq(dto.projectRoot, solRoot), true);
		assert.equal(dto.sources.filter((s) => s.kind === 'main').length, 1);
		assert.equal(dto.sources.filter((s) => s.kind === 'extension').length, 2);

		const epfSource = dto.sources.find((s) => s.kind === 'externalEpf');
		const erfSource = dto.sources.find((s) => s.kind === 'externalErf');
		assert.ok(epfSource, 'Ожидался источник externalEpf');
		assert.ok(erfSource, 'Ожидался источник externalErf');
		assert.ok(epfSource.groups.some((g) => g.items.some((i) => i.name === 'EPF')));
		assert.ok(erfSource.groups.some((g) => g.items.some((i) => i.name === 'ERF')));
	});

	test('строго read-only проверка реального DEMOAI27 (если присутствует на диске): effectiveRoot, 1 main и CFE без записи .agt', async () => {
		const envRoot = process.env.DEMOAI27_ROOT?.trim();
		const repoParent = path.resolve(__dirname, '../../../..');
		const candidates: Array<{ sol: string; cfg: string; isLegacy: boolean }> = [
			...(envRoot
				? [
						{ sol: path.resolve(envRoot), cfg: path.resolve(envRoot, 'DEMOAI27'), isLegacy: false },
						{ sol: path.resolve(envRoot), cfg: path.resolve(envRoot, 'cfg', 'DEMOAI27'), isLegacy: true },
					]
				: []),
			{ sol: path.resolve('d:/DEV/EDT/DEMOAI27'), cfg: path.resolve('d:/DEV/EDT/DEMOAI27/DEMOAI27'), isLegacy: false },
			{ sol: path.join(repoParent, 'DEMOAI27'), cfg: path.join(repoParent, 'DEMOAI27', 'cfg', 'DEMOAI27'), isLegacy: true },
		];
		const match = candidates.find((c) => fs.existsSync(c.cfg));
		if (!match) {
			return;
		}
		const { sol: realDemoRoot, cfg: realCfgDir, isLegacy } = match;

		const effectiveRoot = await resolveMetadataSolutionRoot(realCfgDir, [realDemoRoot]);
		assert.equal(normEq(effectiveRoot, realDemoRoot), true);

		const [sources, externalFolders, scanResult] = await Promise.all([
			discoverEdtSourcesAsync(effectiveRoot),
			discoverEdtExternalFoldersAsync(effectiveRoot),
			scanEdtProjectCompactAsync(effectiveRoot, { useWorkers: false }),
		]);

		const mains = sources.filter((s) => s.kind === 'main');
		const extensions = sources.filter((s) => s.kind === 'extension');
		assert.equal(mains.length, 1);
		assert.ok(extensions.length >= (isLegacy ? 6 : 4), `Ожидалось >=${isLegacy ? 6 : 4} CFE, найдено ${extensions.length}`);

		if (isLegacy) {
			assert.ok(externalFolders.length >= 2);
			const extArtifactSource = scanResult.snapshot.sources.find((s) => s.kind === 'external');
			assert.ok(extArtifactSource, 'Ожидался источник external в scanEdtProjectCompactAsync');
			const epfItems = extArtifactSource.itemsByType.ExternalDataProcessor ?? [];
			const erfItems = extArtifactSource.itemsByType.ExternalReport ?? [];
			assert.ok(epfItems.some((it) => it.name === 'EPF'), 'Ожидалась обработка EPF');
			assert.ok(erfItems.some((it) => it.name === 'ERF'), 'Ожидался отчёт ERF');
		}
	});

	test('НЕ поднимает корень при явном выборе CFE-расширения (DEMO27MRGEDT и DEMOAI27)', async () => {
		const tmp = createTempRoot('agt-sol-cfe-');

		// 1. EDT Workspace CFE
		const mrgWs = path.join(tmp, 'DEMO27MRGEDT');
		const mrgMain = path.join(mrgWs, 'DEMO27MRGEDT');
		const mrgCfe = path.join(mrgWs, 'DEMO27MRGEDT.ВесТоваров');
		fs.mkdirSync(path.join(mrgWs, '.metadata'), { recursive: true });
		writeEdtConfigProject(mrgMain, { projectName: 'DEMO27MRGEDT', kind: 'main' });
		writeEdtConfigProject(mrgCfe, {
			projectName: 'DEMO27MRGEDT.ВесТоваров',
			cfgName: 'ВесТоваров',
			kind: 'extension',
			baseProject: 'DEMO27MRGEDT',
		});
		assert.equal(normEq(await resolveMetadataSolutionRoot(mrgCfe, [mrgWs]), mrgCfe), true);

		// 2. DEMOAI27 cfe/osn/DEMOAI27.ОсновноеРасширение (в том числе при классификации через V8ExtensionNature без Adopted)
		const demoSol = path.join(tmp, 'DEMOAI27');
		const demoMain = path.join(demoSol, 'cfg', 'DEMOAI27');
		const demoCfe = path.join(demoSol, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');
		writeEdtConfigProject(demoMain, { projectName: 'DEMOAI27', kind: 'main' });
		writeEdtConfigProject(demoCfe, {
			projectName: 'DEMOAI27.ОсновноеРасширение',
			cfgName: 'ОсновноеРасширение',
			kind: 'extension',
			omitAdoptedInMdo: true,
			nature: 'extension',
			baseProject: 'DEMOAI27',
		});
		assert.equal(normEq(await resolveMetadataSolutionRoot(demoCfe, [demoSol]), demoCfe), true);
	});

	test('НЕ поднимает корень при наличии 2+ конкурирующих основных конфигураций (включая Suite/cfg/App2 на глубине 2–3 в общей папке workspaceFolders)', async () => {
		const tmp = createTempRoot('agt-sol-competing-');

		// Случай 1: прямые соседи App1 + App2 в одной папке
		const flatParent = path.join(tmp, 'FlatParent');
		const sib1 = path.join(flatParent, 'App1');
		const sib2 = path.join(flatParent, 'App2');
		fs.mkdirSync(path.join(flatParent, '.metadata'), { recursive: true });
		writeEdtConfigProject(sib1, { projectName: 'App1', kind: 'main' });
		writeEdtConfigProject(sib2, { projectName: 'App2', kind: 'main' });
		assert.equal(normEq(await resolveMetadataSolutionRoot(sib1, [flatParent]), sib1), true);

		// Случай 2: общая папка Projects (в workspaceFolders) с App1, Tools (EPF) и глубоким Suite/cfg/App2
		const projectsDir = path.join(tmp, 'Projects');
		const app1 = path.join(projectsDir, 'App1');
		const tools = path.join(projectsDir, 'Tools');
		const suiteApp2 = path.join(projectsDir, 'Suite', 'cfg', 'App2');
		writeEdtConfigProject(app1, { projectName: 'App1', kind: 'main' });
		writeExternalMdo(tools, 'ExternalDataProcessor', 'UtilProc', true);
		writeEdtConfigProject(suiteApp2, { projectName: 'App2', kind: 'main' });

		assert.equal(normEq(await resolveMetadataSolutionRoot(app1, [projectsDir]), app1), true);
	});

	test('discoverEdtExternalFoldersAsync: находит epf/*, erf/*, прямые подкаталоги, игнорирует src/ и .agt, работает быстро', async () => {
		const tmp = createTempRoot('agt-sol-extfolders-');
		const sol = path.join(tmp, 'Solution');
		const cfg = path.join(sol, 'cfg', 'MainCfg');
		writeEdtConfigProject(cfg, { projectName: 'MainCfg', kind: 'main' });
		// Ложный внешний объект внутри src/ самой конфигурации и внутри .agt
		writeExternalMdo(path.join(cfg, 'src'), 'ExternalDataProcessor', 'NestedInSrc', false);
		writeExternalMdo(path.join(sol, '.agt', 'cache'), 'ExternalDataProcessor', 'HiddenInAgt', true);

		// Реальные внешние каталоги (глубина 1 и 2)
		const epfDir = path.join(sol, 'epf', 'EPF');
		const erfDir = path.join(sol, 'erf', 'ERF');
		const directDp = path.join(sol, 'dp');
		writeExternalMdo(epfDir, 'ExternalDataProcessor', 'EPF', true);
		writeExternalMdo(erfDir, 'ExternalReport', 'ERF', true);
		writeExternalMdo(directDp, 'ExternalDataProcessor', 'DirectTool', true);

		const t0 = performance.now();
		const found = await discoverEdtExternalFoldersAsync(sol);
		const elapsedMs = performance.now() - t0;

		assert.ok(elapsedMs < 100, `discoverEdtExternalFoldersAsync заняло слишком много времени: ${elapsedMs.toFixed(2)} мс`);
		assert.equal(found.length, 3);
		assert.ok(found.some((d) => normEq(d, epfDir)));
		assert.ok(found.some((d) => normEq(d, erfDir)));
		assert.ok(found.some((d) => normEq(d, directDp)));
		assert.equal(found.some((d) => d.includes('.agt')), false);
		assert.equal(found.some((d) => d.includes('MainCfg')), false);
	});

	test('MetadataTreeDataProvider (showsProject, refresh, rebuildItemCache, bindIndexDeltaWatcher) и тёплый кэш < 5 мс', async () => {
		const tmp = createTempRoot('agt-sol-provider-');
		const solRoot = path.join(tmp, 'DEMOAI27');
		const cfgDir = path.join(solRoot, 'cfg', 'DEMOAI27');
		const cfeDir = path.join(solRoot, 'cfe', 'osn', 'DEMOAI27.Ext');
		const weirdChild = path.join(solRoot, '..weirdName');
		const outsideSibling = path.join(tmp, 'OtherSolution');

		writeEdtConfigProject(cfgDir, {
			projectName: 'DEMOAI27',
			cfgName: 'Основная',
			kind: 'main',
			catalogName: 'Склады',
			uuidSuffix: '000000000020',
		});
		writeEdtConfigProject(cfeDir, {
			projectName: 'DEMOAI27.Ext',
			cfgName: 'Расширение1',
			kind: 'extension',
			baseProject: 'DEMOAI27',
			uuidSuffix: '000000000021',
		});
		writeExternalMdo(path.join(solRoot, 'epf', 'EPF'), 'ExternalDataProcessor', 'EPF', true);
		fs.mkdirSync(weirdChild, { recursive: true });
		fs.mkdirSync(outsideSibling, { recursive: true });

		const context = createTestContext(tmp);
		await setWorkspaceFoldersForTest(context, [cfgDir]);

		const provider = new MetadataTreeDataProvider(context);
		try {
			await provider.refresh();

			assert.ok(provider.projectRoot, 'Ожидался установленный _workspaceRoot после refresh()');
			assert.equal(normEq(provider.projectRoot, solRoot), true);
			assert.equal(provider.showsProject(solRoot), true);
			assert.equal(provider.showsProject(cfgDir), true);
			assert.equal(provider.showsProject(weirdChild), true);
			assert.equal(isSameOrUnderSolutionPath(weirdChild, solRoot), true);
			if (process.platform === 'win32') {
				assert.equal(provider.showsProject(cfgDir.toUpperCase()), true);
				assert.equal(provider.showsProject(cfgDir.toLowerCase()), true);
			}
			assert.equal(provider.showsProject(outsideSibling), false);
			assert.equal(provider.showsProject(tmp), false);
			assert.equal(provider.showsProject(''), false);
			assert.equal(provider.showsProject(undefined), false);

			const topSources = await provider.getChildren();
			assert.equal(topSources.length, 3, `Ожидались 3 источника (main + extension + externalEpf), получено ${topSources.length}`);
			assert.ok(provider.cachedTreeOf(cfgDir), 'cachedTreeOf должен работать для вложенного configRoot');

			// Проверка тёплого кэша (< 5 мс)
			const warmStart = performance.now();
			const warmDto = await loadProjectMetadataTree(context, cfgDir);
			const warmMs = performance.now() - warmStart;
			assert.equal(normEq(warmDto.projectRoot, solRoot), true);
			assert.ok(warmMs < 5, `Ожидалось < 5 мс на тёплом кэше, получено ${warmMs.toFixed(2)} мс`);

			// Регрессия locateFile: несуществующий объект в показанном configRoot -> undefined; вложенный чужой subProject -> { otherProject }
			assert.equal(
				await provider.locateFile(path.join(cfgDir, 'src', 'Catalogs', 'Missing.mdo'), cfgDir),
				undefined
			);
			const nestedSubProject = path.join(solRoot, 'src', 'cfe', 'subproj');
			assert.deepEqual(
				await provider.locateFile(path.join(nestedSubProject, 'src', 'cf', 'Configuration.xml'), nestedSubProject),
				{ otherProject: nestedSubProject }
			);

			// Проверка bindIndexDeltaWatcher на dto.projectRoot: добавляем новый объект в Configuration.mdo и перепроверяем индекс
			const deltaFired = new Promise<void>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error('Таймаут ожидания onDidChangeTreeData после delta')), 4000);
				const sub = provider.onDidChangeTreeData(() => {
					clearTimeout(timer);
					sub.dispose();
					resolve();
				});
			});
			writeFileEnsureDir(
				path.join(cfgDir, 'src', 'Catalogs', 'Валюты', 'Валюты.mdo'),
				[
					`<?xml version="1.0" encoding="UTF-8"?>`,
					`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="22222222-2222-2222-2222-000000000099">`,
					`  <name>Валюты</name>`,
					`</mdclass:Catalog>`,
				].join('\n')
			);
			const updatedCfgMdo = [
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-000000000020">`,
				`  <name>Основная</name>`,
				`  <compatibilityMode>Version8_3_27</compatibilityMode>`,
				`  <catalogs>Catalog.Склады</catalogs>`,
				`  <catalogs>Catalog.Валюты</catalogs>`,
				`</mdclass:Configuration>`,
			].join('\n');
			const cfgMdoPath = path.join(cfgDir, 'src', 'Configuration', 'Configuration.mdo');
			fs.writeFileSync(cfgMdoPath, updatedCfgMdo, 'utf8');
			const nextMtime = new Date(Date.now() + 5000);
			fs.utimesSync(cfgMdoPath, nextMtime, nextMtime);

			const changed = await WorkspaceMetadataIndexHost.revalidate(solRoot);
			assert.equal(changed, true);
			await deltaFired;
			const refreshedTree = provider.getCachedTree();
			const mainSrc = refreshedTree?.sources.find((s) => s.kind === 'main');
			const catalogs = mainSrc?.groups.find((g) => g.id === 'catalogs')?.items ?? [];
			assert.ok(catalogs.some((c) => c.name === 'Валюты'), 'Дельта-обновление дерева должно подтянуть новый справочник');
		} finally {
			provider.dispose();
		}
	});

	test('WorkspaceMetadataIndex: самовосстановление устаревшего L2 manifest.json и обнаружение нового CFE + EPF/ERF на revalidateNow({ deep: true })', async () => {
		const tmp = createTempRoot('agt-sol-l2heal-');
		const solRoot = path.join(tmp, 'Sol');
		const cfgDir = path.join(solRoot, 'cfg', 'MainCfg');
		const indexRoot = path.join(tmp, '.idx');

		writeEdtConfigProject(cfgDir, {
			projectName: 'MainCfg',
			cfgName: 'Основная',
			kind: 'main',
			uuidSuffix: '000000000030',
		});

		// 1. Первичная сборка L2 только с основной конфигурацией
		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: solRoot,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		try {
			const snap1 = await idx1.getCatalogSnapshot();
			assert.equal(snap1.sources.length, 1);
		} finally {
			idx1.dispose();
		}

		// 2. Пока индекс выгружен (имитация устаревшего L2 v0.9.88), добавляем на диск CFE и EPF
		const lateCfe = path.join(solRoot, 'cfe', 'LateExt');
		writeEdtConfigProject(lateCfe, {
			projectName: 'LateExt',
			cfgName: 'ПозднееРасширение',
			kind: 'extension',
			baseProject: 'MainCfg',
			uuidSuffix: '000000000031',
		});
		writeExternalMdo(path.join(solRoot, 'epf', 'EPF'), 'ExternalDataProcessor', 'EPF', true);

		// 3. Новый экземпляр WorkspaceMetadataIndex должен автоматически обнаружить расхождение L2 manifest.json и пересобраться
		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: solRoot,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		try {
			const tree2 = await idx2.getProjectMetadataTree();
			assert.equal(tree2.sources.filter((s) => s.kind === 'main').length, 1);
			assert.equal(tree2.sources.filter((s) => s.kind === 'extension').length, 1);
			assert.ok(tree2.sources.some((s) => s.kind === 'externalEpf'));

			// Повторный deep revalidate без изменений — подавление ложных срабатываний
			assert.equal(await idx2.revalidateNow({ deep: true }), false);

			// 4. Добавляем на лету ещё один CFE и внешний отчёт ERF -> revalidateNow({ deep: true }) должен вернуть true и обновить дерево
			writeEdtConfigProject(path.join(solRoot, 'cfe', 'SecondExt'), {
				projectName: 'SecondExt',
				cfgName: 'ВтороеРасширение',
				kind: 'extension',
				baseProject: 'MainCfg',
				uuidSuffix: '000000000032',
			});
			writeExternalMdo(path.join(solRoot, 'erf', 'ERF'), 'ExternalReport', 'ERF', true);

			assert.equal(await idx2.revalidateNow({ deep: true }), true);
			const tree3 = await idx2.getProjectMetadataTree();
			assert.equal(tree3.sources.filter((s) => s.kind === 'extension').length, 2);
			assert.ok(tree3.sources.some((s) => s.kind === 'externalErf'));
		} finally {
			idx2.dispose();
		}
	});

	test('loadProjectMetadataTree: тёплый кэш < 5 мс после forceRevalidate: true при добавлении CFE и EPF', async () => {
		const tmp = createTempRoot('agt-sol-forcereval-');
		const solRoot = path.join(tmp, 'Sol');
		const cfgDir = path.join(solRoot, 'cfg', 'MainCfg');

		writeEdtConfigProject(cfgDir, {
			projectName: 'MainCfg',
			cfgName: 'Основная',
			kind: 'main',
			uuidSuffix: '000000000040',
		});

		const context = createTestContext(tmp);
		await setWorkspaceFoldersForTest(context, [cfgDir]);

		const initial = await loadProjectMetadataTree(context, cfgDir);
		assert.equal(initial.sources.filter((s) => s.kind === 'main').length, 1);
		assert.equal(initial.sources.filter((s) => s.kind === 'extension').length, 0);

		// Добавляем CFE и EPF после первой загрузки, перестраиваем через forceRevalidate: true
		writeEdtConfigProject(path.join(solRoot, 'cfe', 'AddedExt'), {
			projectName: 'AddedExt',
			cfgName: 'ДобавленноеРасширение',
			kind: 'extension',
			baseProject: 'MainCfg',
			uuidSuffix: '000000000041',
		});
		writeExternalMdo(path.join(solRoot, 'epf', 'AddedEpf'), 'ExternalDataProcessor', 'AddedEpf', true);

		const revalidated = await loadProjectMetadataTree(context, cfgDir, { forceRevalidate: true });
		assert.equal(normEq(revalidated.projectRoot, solRoot), true);
		assert.equal(revalidated.sources.filter((s) => s.kind === 'extension').length, 1);
		assert.ok(revalidated.sources.some((s) => s.kind === 'externalEpf'));

		// Сразу после forceRevalidate: true повторный вызов должен попадать в тёплый кэш (< 5 мс)
		const t0 = performance.now();
		const warm = await loadProjectMetadataTree(context, cfgDir);
		const elapsedMs = performance.now() - t0;
		assert.equal(warm.sources.filter((s) => s.kind === 'extension').length, 1);
		assert.ok(warm.sources.some((s) => s.kind === 'externalEpf'));
		assert.ok(elapsedMs < 5, `Ожидалось < 5 мс после forceRevalidate: true, получено ${elapsedMs.toFixed(2)} мс`);
	});

	test('WorkspaceMetadataIndex: частичное L2 самовосстановление внешних отчётов/обработок (EPF -> EPF+ERF -> 0)', async () => {
		const tmp = createTempRoot('agt-sol-partialext-');
		const solRoot = path.join(tmp, 'Sol');
		const cfgDir = path.join(solRoot, 'cfg', 'MainCfg');
		const indexRoot = path.join(tmp, '.idx');
		const epfDir = path.join(solRoot, 'epf', 'EPF');
		const erfDir = path.join(solRoot, 'erf', 'ERF');

		writeEdtConfigProject(cfgDir, {
			projectName: 'MainCfg',
			cfgName: 'Основная',
			kind: 'main',
			uuidSuffix: '000000000050',
		});
		writeExternalMdo(epfDir, 'ExternalDataProcessor', 'EPF', true);

		// 1. Сборка L2 только с EPF
		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: solRoot,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		try {
			const tree1 = await idx1.getProjectMetadataTree();
			assert.ok(tree1.sources.some((s) => s.kind === 'externalEpf'));
			assert.equal(tree1.sources.some((s) => s.kind === 'externalErf'), false);
		} finally {
			idx1.dispose();
		}

		// 2. Пока индекс выгружен, добавляем ERF -> новый экземпляр должен самовосстановиться и показать EPF + ERF
		writeExternalMdo(erfDir, 'ExternalReport', 'ERF', true);
		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: solRoot,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		try {
			const tree2 = await idx2.getProjectMetadataTree();
			assert.ok(tree2.sources.some((s) => s.kind === 'externalEpf'), 'Ожидался EPF после частичного L2 self-heal');
			assert.ok(tree2.sources.some((s) => s.kind === 'externalErf'), 'Ожидался ERF после частичного L2 self-heal');
		} finally {
			idx2.dispose();
		}

		// 3. Пока индекс выгружен, удаляем оба epf/EPF и erf/ERF -> новый экземпляр должен самовосстановиться до 0 externals
		fs.rmSync(path.join(solRoot, 'epf'), { recursive: true, force: true });
		fs.rmSync(path.join(solRoot, 'erf'), { recursive: true, force: true });
		const idx3 = new WorkspaceMetadataIndex({
			projectRoot: solRoot,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		try {
			const tree3 = await idx3.getProjectMetadataTree();
			assert.equal(tree3.sources.some((s) => s.kind === 'externalEpf'), false);
			assert.equal(tree3.sources.some((s) => s.kind === 'externalErf'), false);
			assert.equal(tree3.sources.filter((s) => s.kind === 'main').length, 1);
		} finally {
			idx3.dispose();
		}
	});
});
