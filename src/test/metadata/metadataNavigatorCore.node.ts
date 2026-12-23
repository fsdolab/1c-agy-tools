import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';
import {
	NAVIGATOR_CATEGORY_CHIPS,
	buildNavigatorContextMenu,
	buildNavigatorNodeId,
	buildNavigatorQuickActions,
	iconKeyForMetadataNode,
	matchesCategoryChip,
	resolveCategoryForMetadataNode,
	type NavigatorIconKey,
	type NavigatorNodeDto,
} from '../../features/metadata/metadataNavigatorCore';

const REPO_ROOT = fs.existsSync(path.join(path.resolve(__dirname, '..', '..', '..'), 'package.json'))
	? path.resolve(__dirname, '..', '..', '..')
	: process.cwd();

function makeNode(overrides: Partial<NavigatorNodeDto> = {}): NavigatorNodeDto {
	return {
		id: 'node-1',
		label: 'Node',
		nodeKind: 'object',
		category: 'all',
		iconKey: 'common',
		hasChildren: false,
		expanded: false,
		childrenLoaded: true,
		contextTokens: [],
		quickActions: [],
		...overrides,
	};
}

test('NAVIGATOR_CATEGORY_CHIPS defines expected 7 chips in order', () => {
	assert.deepEqual(
		NAVIGATOR_CATEGORY_CHIPS.map((c) => c.id),
		['all', 'catalog', 'document', 'register', 'reportProc', 'common', 'cfe']
	);
	assert.equal(NAVIGATOR_CATEGORY_CHIPS[0].label, 'Все');
	assert.equal(NAVIGATOR_CATEGORY_CHIPS[6].label, 'Расширения (CFE)');
});

test('resolveCategoryForMetadataNode resolves all categories including CFE and aliases', () => {
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Catalog' }), 'catalog');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Catalogs' }), 'catalog');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Enum' }), 'catalog');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Constant' }), 'catalog');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'ChartOfAccounts' }), 'catalog');
	assert.equal(resolveCategoryForMetadataNode({ groupId: 'chartOfCharacteristicTypes' }), 'catalog');

	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Document' }), 'document');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Documents' }), 'document');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'DocumentJournal' }), 'document');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'BusinessProcess' }), 'document');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Task' }), 'document');
	assert.equal(resolveCategoryForMetadataNode({ groupId: 'documents', subgroupId: 'sequences' }), 'document');

	assert.equal(resolveCategoryForMetadataNode({ objectType: 'InformationRegister' }), 'register');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'AccumulationRegister' }), 'register');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'AccountingRegister' }), 'register');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'CalculationRegister' }), 'register');
	assert.equal(resolveCategoryForMetadataNode({ groupId: 'informationRegisters' }), 'register');

	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Report' }), 'reportProc');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'DataProcessor' }), 'reportProc');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'ExternalReport' }), 'reportProc');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'ExternalDataProcessor' }), 'reportProc');
	assert.equal(resolveCategoryForMetadataNode({ sourceKind: 'externalErf' }), 'reportProc');
	assert.equal(resolveCategoryForMetadataNode({ sourceKind: 'externalEpf' }), 'reportProc');

	assert.equal(resolveCategoryForMetadataNode({ objectType: 'CommonModule' }), 'common');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'Subsystem' }), 'common');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'HTTPService' }), 'common');
	assert.equal(resolveCategoryForMetadataNode({ objectType: 'ExternalDataSource' }), 'common');
	assert.equal(resolveCategoryForMetadataNode({ groupId: 'common', subgroupId: 'common_role' }), 'common');

	assert.equal(resolveCategoryForMetadataNode({ sourceKind: 'extension', objectType: 'Catalog' }), 'cfe');
	assert.equal(resolveCategoryForMetadataNode({ objectBelonging: 'Adopted', objectType: 'Document' }), 'cfe');
	assert.equal(resolveCategoryForMetadataNode({ objectBelonging: 'adopted', objectType: 'Role' }), 'cfe');
	assert.equal(
		resolveCategoryForMetadataNode({ contextTokens: 'metadataSourceConfigLike metadataExtensionRoot' }),
		'cfe'
	);

	assert.equal(
		resolveCategoryForMetadataNode({ nodeKind: 'section', ownerCategory: 'document' }),
		'document'
	);
	assert.equal(resolveCategoryForMetadataNode({ nodeKind: 'source', sourceKind: 'main' }), 'all');
});

test('matchesCategoryChip handles direct, CFE, and nested children matching', () => {
	const catalogLeaf = makeNode({ id: 'cat', category: 'catalog', objectType: 'Catalog' });
	const docLeaf = makeNode({ id: 'doc', category: 'document', objectType: 'Document' });
	const adoptedLeaf = makeNode({ id: 'ad', category: 'catalog', isAdopted: true });
	const extRoot = makeNode({
		id: 'ext',
		nodeKind: 'source',
		category: 'all',
		contextTokens: ['metadataSourceConfigLike', 'metadataExtensionRoot'],
	});
	const mainRoot = makeNode({
		id: 'main',
		nodeKind: 'source',
		category: 'all',
		children: [
			makeNode({ id: 'grp-docs', nodeKind: 'group', category: 'document', children: [docLeaf] }),
			makeNode({ id: 'grp-cats', nodeKind: 'group', category: 'catalog', children: [catalogLeaf, adoptedLeaf] }),
		],
	});

	assert.equal(matchesCategoryChip(catalogLeaf, 'all'), true);
	assert.equal(matchesCategoryChip(catalogLeaf, 'catalog'), true);
	assert.equal(matchesCategoryChip(catalogLeaf, 'document'), false);

	assert.equal(matchesCategoryChip(adoptedLeaf, 'cfe'), true);
	assert.equal(matchesCategoryChip(extRoot, 'cfe'), true);
	assert.equal(matchesCategoryChip(mainRoot, 'document'), true);
	assert.equal(matchesCategoryChip(mainRoot, 'register'), false);
	assert.equal(matchesCategoryChip(mainRoot, 'cfe'), true);
});

test('iconKeyForMetadataNode covers all 23 navigator icon keys', () => {
	const produced = new Set<NavigatorIconKey>([
		iconKeyForMetadataNode({ objectType: 'Catalog' }),
		iconKeyForMetadataNode({ objectType: 'Document' }),
		iconKeyForMetadataNode({ objectType: 'InformationRegister' }),
		iconKeyForMetadataNode({ objectType: 'Report' }),
		iconKeyForMetadataNode({ objectType: 'DataProcessor' }),
		iconKeyForMetadataNode({ objectType: 'ExchangePlan' }),
		iconKeyForMetadataNode({ objectType: 'CommonModule' }),
		iconKeyForMetadataNode({ childKind: 'form' }),
		iconKeyForMetadataNode({ childKind: 'command' }),
		iconKeyForMetadataNode({ childKind: 'template' }),
		iconKeyForMetadataNode({ objectType: 'Role' }),
		iconKeyForMetadataNode({ objectType: 'Subsystem' }),
		iconKeyForMetadataNode({ isAdopted: true }),
		iconKeyForMetadataNode({ support: 'locked' }),
		iconKeyForMetadataNode({ support: 'editable' }),
		iconKeyForMetadataNode({ nodeKind: 'source', sourceKind: 'main' }),
		iconKeyForMetadataNode({ nodeKind: 'source', sourceKind: 'extension' }),
		iconKeyForMetadataNode({ nodeKind: 'source', sourceKind: 'externalEpf' }),
		iconKeyForMetadataNode({ nodeKind: 'group', groupId: 'unknownGroup' }),
		iconKeyForMetadataNode({ childKind: 'attribute' }),
		iconKeyForMetadataNode({ childKind: 'tabularSection' }),
		iconKeyForMetadataNode({ nodeKind: 'error' }),
		iconKeyForMetadataNode({ nodeKind: 'notice' }),
	]);

	const expected23: NavigatorIconKey[] = [
		'catalog',
		'document',
		'register',
		'report',
		'dataProcessor',
		'common',
		'module',
		'form',
		'command',
		'template',
		'role',
		'subsystem',
		'cfe',
		'locked',
		'editable',
		'source',
		'extension',
		'external',
		'folder',
		'attribute',
		'tabularSection',
		'error',
		'info',
	];

	for (const key of expected23) {
		assert.ok(produced.has(key), `Missing iconKey coverage for ${key}`);
	}
	assert.equal(produced.size, 23);
});

test('buildNavigatorQuickActions produces concise actions per token family', () => {
	assert.deepEqual(
		buildNavigatorQuickActions({ contextTokens: 'metadataChild_form metadataObjectForm mdFormModule' }).map(
			(a) => a.command
		),
		[
			'1c-agy-tools.metadata.openForm',
			'1c-agy-tools.metadata.openFormModule',
			'1c-agy-tools.metadata.openProperties',
		]
	);

	assert.deepEqual(
		buildNavigatorQuickActions({
			contextTokens: ['metadataObjectProperties', 'mdObjModule', 'mdMgrModule'],
		}).map((a) => a.command),
		['1c-agy-tools.metadata.openObjectModule', '1c-agy-tools.metadata.openProperties']
	);

	assert.deepEqual(
		buildNavigatorQuickActions({ contextTokens: 'metadataGroup_catalogs mdCanAdd' }).map((a) => a.command),
		['1c-agy-tools.metadata.addObject']
	);

	assert.deepEqual(
		buildNavigatorQuickActions({ contextTokens: 'metadataObjectSection mdSectionAdd' }).map((a) => a.command),
		['1c-agy-tools.metadata.addChildNode']
	);

	assert.deepEqual(
		buildNavigatorQuickActions({ contextTokens: 'metadataChild_template mdDcs' }).map((a) => a.command),
		['1c-agy-tools.metadata.openDcs', '1c-agy-tools.metadata.openProperties']
	);

	assert.deepEqual(
		buildNavigatorQuickActions({ contextTokens: 'metadataError' }).map((a) => a.command),
		['1c-agy-tools.metadata.copyError', '1c-agy-tools.metadata.showLog']
	);
});

test('buildNavigatorContextMenu covers all metadata-tree context menu token families and exclusions', () => {
	// Main config root
	const sourceMenu = buildNavigatorContextMenu('metadataSourceConfigLike mdMainSource mdEdt');
	assert.deepEqual(
		sourceMenu.map((i) => i.command),
		[
			'1c-agy-tools.metadata.openExternalConnectionModule',
			'1c-agy-tools.metadata.openApplicationModule',
			'1c-agy-tools.metadata.openSessionModule',
			'1c-agy-tools.metadata.openSourceXml',
			'1c-agy-tools.metadata.addExternalReport',
			'1c-agy-tools.metadata.addExternalProcessor',
			'1c-agy-tools.metadata.validateDump',
			'1c-agy-tools.metadata.openProperties',
		]
	);

	// Extension root (includes registerEdtProject and danger deleteExtension)
	const extMenu = buildNavigatorContextMenu('metadataSourceConfigLike metadataExtensionRoot mdEdt');
	assert.ok(extMenu.some((i) => i.command === '1c-agy-tools.metadata.registerEdtProject'));
	const delExt = extMenu.find((i) => i.command === '1c-agy-tools.metadata.deleteExtension');
	assert.ok(delExt && delExt.danger === true);

	// Main catalog object (borrow & adopt available only with mdMainSource + exact metadataObjectProperties)
	const mainCatalog = buildNavigatorContextMenu(
		'metadataObjectProperties mdMainSource mdObjModule mdMgrModule mdHasPredefined mdEdt'
	);
	const mainCmds = mainCatalog.map((i) => i.command);
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.openObjectModule'));
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.openManagerModule'));
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.openPredefined'));
	assert.ok(mainCmds.includes('1c-agy-tools.cfe.borrowObject'));
	assert.ok(mainCmds.includes('1c-agy-tools.cfe.adoptObjectWithModules'));
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.er.openForObject'));
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.copyObjectName'));
	assert.ok(mainCmds.includes('1c-agy-tools.metadata.copyObjectPath'));
	assert.equal(mainCatalog.find((i) => i.command === '1c-agy-tools.metadata.deleteObject')?.danger, true);

	// Subsystem in main source: must NOT get borrowObject / adoptObjectWithModules (token is metadataObjectPropertiesSubsystem)
	const subsystemMenu = buildNavigatorContextMenu('metadataObjectPropertiesSubsystem mdMainSource');
	const subCmds = subsystemMenu.map((i) => i.command);
	assert.ok(subCmds.includes('1c-agy-tools.metadata.openCommandInterface'));
	assert.ok(subCmds.includes('1c-agy-tools.metadata.filterBySubsystem'));
	assert.ok(!subCmds.includes('1c-agy-tools.cfe.borrowObject'));
	assert.ok(!subCmds.includes('1c-agy-tools.cfe.adoptObjectWithModules'));
	assert.ok(!subCmds.includes('1c-agy-tools.metadata.clearSubsystemFilter'));

	// subsystemFilterActive adds clearSubsystemFilter
	const withActiveFilter = buildNavigatorContextMenu('metadataObjectPropertiesSubsystem', {
		subsystemFilterActive: true,
	});
	assert.ok(withActiveFilter.some((i) => i.command === '1c-agy-tools.metadata.clearSubsystemFilter'));

	// Role, CommonModule, Form, Template (Spreadsheet vs DCS)
	assert.ok(
		buildNavigatorContextMenu('metadataObjectProperties mdRoleRights').some(
			(i) => i.command === '1c-agy-tools.metadata.openRoleRights'
		)
	);
	assert.ok(
		buildNavigatorContextMenu('metadataObjectProperties mdModule').some(
			(i) => i.command === '1c-agy-tools.metadata.openModule'
		)
	);
	const formMenu = buildNavigatorContextMenu('metadataChild_form metadataObjectForm mdFormModule mdChildDelete');
	assert.deepEqual(
		formMenu.map((i) => i.command),
		[
			'1c-agy-tools.metadata.openForm',
			'1c-agy-tools.metadata.openFormModule',
			'1c-agy-tools.metadata.openSourceXml',
			'1c-agy-tools.metadata.openFormContentXml',
			'1c-agy-tools.metadata.deleteChildNode',
			'1c-agy-tools.metadata.openProperties',
		]
	);
	assert.ok(
		!buildNavigatorContextMenu('metadataChild_form metadataObjectForm mdFormModule').some(
			(i) => i.command === '1c-agy-tools.metadata.deleteChildNode'
		)
	);
	assert.ok(
		buildNavigatorContextMenu('metadataChild_template mdSpreadsheet').some(
			(i) => i.command === '1c-agy-tools.metadata.openTemplate'
		)
	);
	assert.ok(
		!buildNavigatorContextMenu('metadataChild_template mdSpreadsheet').some(
			(i) => i.command === '1c-agy-tools.metadata.openDcs'
		)
	);
	assert.ok(
		buildNavigatorContextMenu('metadataChild_template mdDcs').some(
			(i) => i.command === '1c-agy-tools.metadata.openDcs'
		)
	);

	// Support rules
	const supportOpen = buildNavigatorContextMenu('metadataSourceConfigLike mdSupportRules mdSupportRule');
	assert.ok(supportOpen.some((i) => i.command === '1c-agy-tools.metadata.supportSetObjectMode'));
	assert.ok(supportOpen.some((i) => i.command === '1c-agy-tools.metadata.supportRemove'));
	const supportLocked = buildNavigatorContextMenu('metadataSourceConfigLike mdSupportRules');
	assert.ok(!supportLocked.some((i) => i.command === '1c-agy-tools.metadata.supportSetObjectMode'));
	assert.ok(supportLocked.some((i) => i.command === '1c-agy-tools.metadata.supportRemove'));

	// Child tokens: both package.json tokens and spec aliases
	const childByPkg = buildNavigatorContextMenu('metadataChild_attribute mdChildEdit mdChildTyped mdChildDuplicate');
	assert.deepEqual(
		childByPkg.map((i) => i.command),
		[
			'1c-agy-tools.metadata.renameChildNode',
			'1c-agy-tools.metadata.setChildNodeType',
			'1c-agy-tools.metadata.duplicateChildNode',
			'1c-agy-tools.metadata.deleteChildNode',
			'1c-agy-tools.metadata.openProperties',
		]
	);
	const childByAlias = buildNavigatorContextMenu(
		'metadataChild_attribute metadataChildMutatable metadataChildHasType metadataChildCanDuplicate'
	);
	assert.deepEqual(childByAlias, childByPkg);

	// External artifacts & BSP
	const epf = buildNavigatorContextMenu('metadataLeafFile mdObjModule');
	assert.ok(epf.some((i) => i.command === '1c-agy-tools.epf.addBspRegistration'));
	const extArtifactRoot = buildNavigatorContextMenu('metadataSourceExternalArtifact');
	assert.deepEqual(
		extArtifactRoot.map((i) => i.command),
		['1c-agy-tools.metadata.addObject']
	);
	const mainCfgRoot = buildNavigatorContextMenu('metadataSourceConfigLike mdMainSource mdEdt');
	assert.ok(mainCfgRoot.some((i) => i.command === '1c-agy-tools.metadata.addExternalReport'));
	assert.ok(mainCfgRoot.some((i) => i.command === '1c-agy-tools.metadata.addExternalProcessor'));
	const extCfgRoot = buildNavigatorContextMenu('metadataSourceConfigLike metadataExtensionRoot mdEdt');
	assert.ok(!extCfgRoot.some((i) => i.command === '1c-agy-tools.metadata.addExternalReport'));
	assert.ok(!extCfgRoot.some((i) => i.command === '1c-agy-tools.metadata.addExternalProcessor'));

	// Unsupported source
	assert.deepEqual(
		buildNavigatorContextMenu('metadataSourceUnsupported').map((i) => i.command),
		['1c-agy-tools.metadata.openSourceXml']
	);

	// Error & Notice
	assert.deepEqual(
		buildNavigatorContextMenu('metadataError').map((i) => i.command),
		['1c-agy-tools.metadata.copyError', '1c-agy-tools.metadata.showLog']
	);
	assert.deepEqual(
		buildNavigatorContextMenu('metadataNotice').map((i) => i.command),
		['1c-agy-tools.metadata.copyError', '1c-agy-tools.metadata.showLog']
	);

	// Deduplication: addObject appears only once even if multiple tokens match
	const multiAdd = buildNavigatorContextMenu('mdCanAdd metadataSourceExternalArtifact');
	assert.equal(multiAdd.filter((i) => i.command === '1c-agy-tools.metadata.addObject').length, 1);

	// Register recordset & Constant value manager
	assert.ok(
		buildNavigatorContextMenu('metadataObjectProperties mdRecModule').some(
			(i) => i.command === '1c-agy-tools.metadata.openRecordSetModule'
		)
	);
	assert.ok(
		buildNavigatorContextMenu('metadataObjectProperties mdValModule').some(
			(i) => i.command === '1c-agy-tools.metadata.openValueManagerModule'
		)
	);
});

test('buildNavigatorContextMenu stays aligned with package.json view/item/context commands', () => {
	const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
		contributes: {
			menus: Record<string, Array<{ command?: string; when?: string; group?: string }>>;
		};
	};
	const pkgCommands = new Set(
		(pkg.contributes.menus['view/item/context'] ?? [])
			.filter((m) => (m.when ?? '').includes('1c-agy-tools-metadata-tree') && m.group !== 'inline')
			.map((m) => m.command)
			.filter((c): c is string => typeof c === 'string')
	);

	const syntheticAll = buildNavigatorContextMenu(
		[
			'metadataSourceConfigLike',
			'metadataSourceUnsupported',
			'metadataSourceExternalArtifact',
			'metadataExtensionRoot',
			'metadataObjectProperties',
			'metadataObjectPropertiesSubsystem',
			'metadataLeafFile',
			'metadataObjectForm',
			'metadataChild_attribute',
			'mdMainSource',
			'mdCanAdd',
			'mdSectionAdd',
			'mdChildAdd',
			'mdChildEdit',
			'mdChildTyped',
			'mdChildDuplicate',
			'mdChildDelete',
			'mdFormModule',
			'mdObjModule',
			'mdRecModule',
			'mdValModule',
			'mdModule',
			'mdMgrModule',
			'mdSpreadsheet',
			'mdDcs',
			'mdRoleRights',
			'mdHasPredefined',
			'mdSupportRule',
			'mdSupportRules',
			'metadataError',
		],
		{ subsystemFilterActive: true }
	);
	const coreCommands = new Set(syntheticAll.map((i) => i.command));
	for (const cmd of pkgCommands) {
		assert.ok(coreCommands.has(cmd), `package.json command ${cmd} missing from buildNavigatorContextMenu`);
	}
});

test('buildNavigatorNodeId is deterministic and collision-resistant', () => {
	const mainCatalog = buildNavigatorNodeId('main::catalogs', 'Catalog.Номенклатура');
	const sub1Catalog = buildNavigatorNodeId('main::common::subsystems::Продажи', 'Catalog.Номенклатура');
	const sub2Catalog = buildNavigatorNodeId('main::common::subsystems::Закупки', 'Catalog.Номенклатура');

	assert.equal(mainCatalog, 'main::catalogs::Catalog.Номенклатура');
	assert.notEqual(mainCatalog, sub1Catalog);
	assert.notEqual(sub1Catalog, sub2Catalog);

	// Even segments containing "::" or "%" never collide across parent boundaries
	const a = buildNavigatorNodeId('root', 'a::b');
	const b = buildNavigatorNodeId('root::a', 'b');
	assert.notEqual(a, b);
	assert.equal(buildNavigatorNodeId(undefined, 'main'), 'main');
});

test('Studio navigator webview assets wire strict CSP, theme tokens, and all 23 icon keys', () => {
	const html = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.html'), 'utf8');
	assert.ok(html.includes("default-src 'none'; style-src {{CSP_SOURCE}}; script-src 'nonce-{{NONCE}}';"));
	assert.ok(html.includes('{{AGY_UI_CSS_URI}}'));
	assert.ok(html.includes('{{CSS_URI}}'));
	assert.ok(html.includes('{{JS_URI}}'));
	assert.ok(html.includes('data-agy-style="{{AGY_UI_STYLE}}"'));
	assert.ok(html.includes('data-agy-accent="{{AGY_UI_ACCENT}}"'));

	const js = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.js'), 'utf8');
	const expectedIcons: NavigatorIconKey[] = [
		'catalog',
		'document',
		'register',
		'report',
		'dataProcessor',
		'common',
		'module',
		'form',
		'command',
		'template',
		'role',
		'subsystem',
		'cfe',
		'locked',
		'editable',
		'source',
		'extension',
		'external',
		'folder',
		'attribute',
		'tabularSection',
		'error',
		'info',
	];
	for (const key of expectedIcons) {
		assert.ok(
			js.includes(`${key}: { viewBox:`) || js.includes(`${key}: '<svg`),
			`metadata-navigator.js missing SVG icon for ${key}`
		);
	}
});

test('webview metadata-navigator.js CONTEXT_MENU_RULES matches buildNavigatorContextMenu and package.json 100%', () => {
	const jsPath = path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.js');
	const jsSource = fs.readFileSync(jsPath, 'utf8');
	const marker = 'vscode.postMessage({ type: \'ready\' });';
	assert.ok(jsSource.includes(marker), 'Expected ready postMessage marker in metadata-navigator.js');

	const instrumented = jsSource.replace(
		marker,
		`${marker}\n\tglobalThis.__buildContextMenuItems = buildContextMenuItems;`
	);

	const sandbox: Record<string, unknown> = {
		acquireVsCodeApi: () => ({ postMessage: () => undefined }),
		document: {
			getElementById: () => null,
			addEventListener: () => undefined,
			body: { dataset: {} },
		},
		window: {
			addEventListener: () => undefined,
			innerWidth: 800,
			innerHeight: 600,
		},
		setTimeout,
		clearTimeout,
		Set,
		Map,
		Array,
		Boolean,
		String,
		Number,
	};
	sandbox.globalThis = sandbox;
	vm.runInNewContext(instrumented, sandbox, { filename: 'metadata-navigator.js' });

	const webviewBuild = sandbox.__buildContextMenuItems as (
		tokens: string[] | string,
		subsystemFilterActive?: boolean
	) => Array<{ command: string; label: string; group: string; danger?: boolean }>;
	assert.equal(typeof webviewBuild, 'function');

	const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as {
		contributes: {
			commands: Array<{ command: string; title: string }>;
			menus: Record<string, Array<{ command?: string; when?: string; group?: string }>>;
		};
	};
	const commandTitles = new Map(pkg.contributes.commands.map((c) => [c.command, c.title]));
	const pkgEntries = (pkg.contributes.menus['view/item/context'] ?? []).filter(
		(entry) => (entry.when ?? '').includes('1c-agy-tools-metadata-tree') && entry.group !== 'inline'
	);

	function evaluatePkgWhen(expression: string, viewItem: string, subsystemFilterActive: boolean): boolean {
		const regexLiteral = String.raw`\/(?:[^/\\]|\\.)*\/[a-z]*`;
		let code = expression;
		code = code.replace(/1c-agy-tools\.metadata\.subsystemFilterActive/g, subsystemFilterActive ? 'true' : 'false');
		code = code.replace(/1c-agy-tools\.[A-Za-z.]+/g, 'false');
		code = code.replace(new RegExp(`(\\S+)\\s*=~\\s*(${regexLiteral})`, 'g'), (_, left, re) => `(${re}.test(${left}))`);
		code = code.replace(new RegExp(`(\\S+)\\s*!~\\s*(${regexLiteral})`, 'g'), (_, left, re) => `(!${re}.test(${left}))`);
		code = code.replace(/(==|!=)\s*'([^']*)'/g, (_, op, value) => `${op} ${JSON.stringify(value)}`);
		code = code.replace(/(==|!=)\s*([A-Za-z0-9_.-]+)/g, (_, op, value) =>
			value === 'true' || value === 'false' ? `${op} ${value}` : `${op} ${JSON.stringify(value)}`
		);
		code = code.replace(/\bview\b(?!Item)/g, JSON.stringify('1c-agy-tools-metadata-tree'));
		code = code.replace(/\bviewItem\b/g, JSON.stringify(viewItem));
		code = code.replace(/([^=!<>])==([^=])/g, '$1===$2');
		code = code.replace(/([^!])!=([^=])/g, '$1!==$2');
		return Boolean(vm.runInNewContext(`(${code})`));
	}

	function pkgMenuFor(viewItem: string, subsystemFilterActive: boolean) {
		const seen = new Set<string>();
		const matched = pkgEntries
			.filter((entry) => typeof entry.command === 'string' && evaluatePkgWhen(entry.when ?? '', viewItem, subsystemFilterActive))
			.filter((entry) => {
				const cmd = entry.command as string;
				if (seen.has(cmd)) {
					return false;
				}
				seen.add(cmd);
				return true;
			})
			.sort((a, b) => {
				const ga = a.group ?? '';
				const gb = b.group ?? '';
				return ga < gb ? -1 : ga > gb ? 1 : 0;
			});
		return matched.map((entry) => ({
			command: entry.command as string,
			label: commandTitles.get(entry.command as string) ?? (entry.command as string),
			group: entry.group ?? '',
		}));
	}

	const tokenCases: readonly string[] = [
		'metadataSourceConfigLike mdEdt',
		'metadataSourceConfigLike mdMainSource mdEdt',
		'metadataSourceConfigLike metadataExtensionRoot mdSupportRules mdSupportRule',
		'metadataSourceUnsupported',
		'metadataSourceExternalArtifact',
		'metadataGroup_catalogs mdCanAdd',
		'metadataObjectSection mdSectionAdd',
		'metadataObjectProperties mdMainSource mdObjModule mdMgrModule mdHasPredefined',
		'metadataObjectProperties mdModule',
		'metadataObjectProperties mdRoleRights',
		'metadataObjectProperties mdRecModule mdMgrModule',
		'metadataObjectProperties mdValModule mdMgrModule',
		'metadataObjectPropertiesSubsystem mdMainSource',
		'metadataLeafFile mdObjModule',
		'metadataChild_form metadataObjectForm mdFormModule mdChildDelete',
		'metadataChild_template mdDcs',
		'metadataChild_template mdSpreadsheet',
		'metadataChild_attribute mdChildEdit mdChildTyped mdChildDuplicate',
		'metadataChild_tabularSection mdChildEdit mdChildDuplicate mdChildAdd',
		'metadataChild_command mdChildEdit',
		'metadataError',
		'metadataNotice',
	];

	for (const subsystemFilterActive of [false, true]) {
		for (const viewItem of tokenCases) {
			const coreItems = buildNavigatorContextMenu(viewItem, { subsystemFilterActive }).map((item) => ({
				command: item.command,
				label: item.label,
				group: item.group,
				danger: Boolean(item.danger),
			}));
			const rawWebviewItems = JSON.parse(
				JSON.stringify(webviewBuild(viewItem, subsystemFilterActive))
			) as Array<{ command: string; label: string; group: string; danger?: boolean }>;
			const webviewItems = rawWebviewItems.map((item) => ({
				command: item.command,
				label: item.label,
				group: item.group,
				danger: Boolean(item.danger),
			}));
			assert.deepEqual(
				webviewItems,
				coreItems,
				`Webview vs Core mismatch for "${viewItem}" (subsystemFilterActive=${String(subsystemFilterActive)})`
			);

			const expectedPkg = pkgMenuFor(viewItem, subsystemFilterActive);
			assert.deepEqual(
				coreItems.map(({ command, label, group }) => ({ command, label, group })),
				expectedPkg,
				`Core vs package.json mismatch for "${viewItem}" (subsystemFilterActive=${String(subsystemFilterActive)})`
			);
			assert.deepEqual(
				webviewItems.map(({ command, label, group }) => ({ command, label, group })),
				expectedPkg,
				`Webview vs package.json mismatch for "${viewItem}" (subsystemFilterActive=${String(subsystemFilterActive)})`
			);
		}
	}
});

test('metadata-navigator.js contains zero inline style= attributes and HTML keeps strict CSP without unsafe-inline', () => {
	const html = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.html'), 'utf8');
	assert.ok(html.includes("style-src {{CSP_SOURCE}};"));
	assert.ok(!html.includes("'unsafe-inline'"));

	const js = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.js'), 'utf8');
	assert.equal(js.includes('style='), false, 'metadata-navigator.js must not contain inline style= attributes');
	assert.equal(/\bstyle\s*=\s*['"]/i.test(js), false, 'metadata-navigator.js must not contain inline style="..." attributes');
});

test('metadata-navigator.js virtual scroller renders 1000 nodes, scrolls to 700 and 1000, handles loading/reattach, resets scrollTop, and indents subsystems without style=', () => {
	const jsSource = fs.readFileSync(path.join(REPO_ROOT, 'resources', 'webview', 'metadata-navigator.js'), 'utf8');

	interface MockElement {
		id?: string;
		tagName: string;
		className: string;
		style: Record<string, string>;
		dataset: Record<string, string>;
		attributes: Map<string, string>;
		listeners: Map<string, Array<(ev: unknown) => void>>;
		children: MockElement[];
		parentNode: MockElement | null;
		clientHeight: number;
		scrollTop: number;
		value: string;
		checked: boolean;
		textContent: string;
		title: string;
		readonly innerHTML: string;
		readonly scrollHeight: number;
		readonly classList: {
			add: (...cls: string[]) => void;
			remove: (...cls: string[]) => void;
			toggle: (cls: string, force?: boolean) => boolean;
			contains: (cls: string) => boolean;
			toString: () => string;
		};
		setAttribute: (k: string, v: string) => void;
		getAttribute: (k: string) => string | null;
		addEventListener: (type: string, fn: (ev: unknown) => void) => void;
		dispatch: (type: string, ev?: Record<string, unknown>) => void;
		appendChild: (child: MockElement) => MockElement;
		append: (...nodes: MockElement[]) => void;
		replaceChildren: (...nodes: MockElement[]) => void;
		contains: (target: unknown) => boolean;
		focus: () => void;
		select: () => void;
		querySelectorAll: (selector: string) => MockElement[];
		querySelector: (selector: string) => MockElement | null;
		closest: (selector: string) => MockElement | null;
		getBoundingClientRect: () => { left: number; top: number; right: number; bottom: number; width: number; height: number };
	}

	function matchesSimpleSelector(node: MockElement, selector: string): boolean {
		const trimmed = selector.trim();
		if (trimmed.startsWith('.')) {
			return trimmed
				.slice(1)
				.split('.')
				.every((cls) => node.classList.contains(cls));
		}
		if (trimmed.startsWith('#')) {
			return node.id === trimmed.slice(1);
		}
		return node.tagName.toLowerCase() === trimmed.toLowerCase();
	}

	function collectMatching(root: MockElement, selector: string, out: MockElement[]): void {
		for (const child of root.children) {
			if (matchesSimpleSelector(child, selector)) {
				out.push(child);
			}
			collectMatching(child, selector, out);
		}
	}

	function serializeMockElement(node: MockElement): string {
		const attrParts: string[] = [];
		const cls = node.classList.toString();
		if (cls) {
			attrParts.push(`class="${cls}"`);
		}
		for (const [k, v] of node.attributes) {
			attrParts.push(`${k}="${v}"`);
		}
		const styleEntries = Object.entries(node.style).filter(([, v]) => v !== '');
		if (styleEntries.length > 0) {
			attrParts.push(`style="${styleEntries.map(([k, v]) => `${k}:${v}`).join(';')}"`);
		}
		const open = attrParts.length > 0 ? `<${node.tagName} ${attrParts.join(' ')}>` : `<${node.tagName}>`;
		const body = node.children.length > 0 ? node.children.map(serializeMockElement).join('') : node.textContent;
		return `${open}${body}</${node.tagName}>`;
	}

	function createMockElement(tagName: string, id?: string): MockElement {
		const classes = new Set<string>();
		const el: MockElement = {
			id,
			tagName,
			get className() {
				return Array.from(classes).join(' ');
			},
			set className(val: string) {
				classes.clear();
				for (const c of String(val ?? '').trim().split(/\s+/)) {
					if (c) {
						classes.add(c);
					}
				}
			},
			style: {},
			dataset: {},
			attributes: new Map<string, string>(),
			listeners: new Map<string, Array<(ev: unknown) => void>>(),
			children: [],
			parentNode: null,
			clientHeight: 0,
			scrollTop: 0,
			value: '',
			checked: false,
			textContent: '',
			title: '',
			get innerHTML() {
				return this.children.map(serializeMockElement).join('');
			},
			get scrollHeight() {
				if (this.children.length > 0) {
					const h = parseInt(this.children[0].style.height || '0', 10);
					return h > 0 ? h + 11 : this.clientHeight;
				}
				return this.clientHeight;
			},
			classList: {
				add(...cls: string[]) {
					for (const c of cls) {
						if (c) {
							classes.add(c);
						}
					}
					el.className = Array.from(classes).join(' ');
				},
				remove(...cls: string[]) {
					for (const c of cls) {
						classes.delete(c);
					}
					el.className = Array.from(classes).join(' ');
				},
				toggle(cls: string, force?: boolean) {
					const next = force !== undefined ? Boolean(force) : !classes.has(cls);
					if (next) {
						classes.add(cls);
					} else {
						classes.delete(cls);
					}
					el.className = Array.from(classes).join(' ');
					return next;
				},
				contains(cls: string) {
					return classes.has(cls);
				},
				toString() {
					return Array.from(classes).join(' ');
				},
			},
			setAttribute(k: string, v: string) {
				this.attributes.set(k, String(v));
			},
			getAttribute(k: string) {
				return this.attributes.get(k) ?? null;
			},
			addEventListener(type: string, fn: (ev: unknown) => void) {
				const arr = this.listeners.get(type) ?? [];
				arr.push(fn);
				this.listeners.set(type, arr);
			},
			dispatch(type: string, ev: Record<string, unknown> = {}) {
				const arr = this.listeners.get(type) ?? [];
				const eventObj = {
					preventDefault: () => undefined,
					stopPropagation: () => undefined,
					target: this,
					...ev,
				};
				for (const fn of arr) {
					fn(eventObj);
				}
			},
			appendChild(child: MockElement) {
				child.parentNode = this;
				this.children.push(child);
				return child;
			},
			append(...nodes: MockElement[]) {
				for (const n of nodes) {
					this.appendChild(n);
				}
			},
			replaceChildren(...nodes: MockElement[]) {
				for (const ch of this.children) {
					ch.parentNode = null;
				}
				this.children = [];
				for (const n of nodes) {
					this.appendChild(n);
				}
			},
			contains(target: unknown) {
				return target === this;
			},
			focus: () => undefined,
			select: () => undefined,
			querySelectorAll(selector: string) {
				const out: MockElement[] = [];
				collectMatching(this, selector, out);
				return out;
			},
			querySelector(selector: string) {
				const out: MockElement[] = [];
				collectMatching(this, selector, out);
				return out[0] ?? null;
			},
			closest: () => null,
			getBoundingClientRect: () => ({ left: 0, top: 0, right: 200, bottom: 20, width: 200, height: 20 }),
		};
		return el;
	}

	const elements = new Map<string, MockElement>();
	const getEl = (id: string): MockElement => {
		let el = elements.get(id);
		if (!el) {
			el = createMockElement('div', id);
			elements.set(id, el);
		}
		return el;
	};

	const treeRoot = getEl('treeRoot');
	treeRoot.clientHeight = 400;
	const categoryChipsBar = getEl('categoryChipsBar');
	const collapseAllBtn = getEl('collapseAllBtn');
	const searchInput = getEl('searchInput');
	const searchClearBtn = getEl('searchClearBtn');
	const subsystemsBtn = getEl('subsystemsBtn');
	const subsystemsTree = getEl('subsystemsTree');
	const subsystemsDrawer = getEl('subsystemsDrawer');

	const windowListeners = new Map<string, Array<(ev: unknown) => void>>();
	const postedMessages: unknown[] = [];

	const sandbox: Record<string, unknown> = {
		acquireVsCodeApi: () => ({
			postMessage: (msg: unknown) => {
				postedMessages.push(msg);
			},
		}),
		document: {
			getElementById: (id: string) => getEl(id),
			createElement: (tag: string) => createMockElement(tag),
			createElementNS: (_ns: string, tag: string) => createMockElement(tag),
			addEventListener: () => undefined,
			activeElement: null,
			body: { dataset: {} },
		},
		window: {
			addEventListener: (type: string, fn: (ev: unknown) => void) => {
				const arr = windowListeners.get(type) ?? [];
				arr.push(fn);
				windowListeners.set(type, arr);
			},
			requestAnimationFrame: (cb: () => void) => {
				cb();
				return 1;
			},
			innerWidth: 800,
			innerHeight: 600,
		},
		setTimeout,
		clearTimeout,
		Set,
		Map,
		Array,
		Boolean,
		String,
		Number,
		Math,
		Object,
		JSON,
	};
	sandbox.globalThis = sandbox;
	vm.runInNewContext(jsSource, sandbox, { filename: 'metadata-navigator.js' });

	const sendWindowMessage = (data: Record<string, unknown>): void => {
		const handlers = windowListeners.get('message') ?? [];
		for (const h of handlers) {
			h({ data });
		}
	};

	// 1. Empty state with isLoading: true renders loading message
	sendWindowMessage({
		type: 'state',
		nodes: [],
		expandedIds: [],
		query: '',
		categoryChip: 'all',
		isLoading: true,
		totalObjects: 0,
	});
	assert.ok(treeRoot.querySelector('.nav-empty-state')?.textContent.includes('Загрузка метаданных проекта…'));
	assert.equal(treeRoot.innerHTML.includes('Метаданные не загружены'), false);

	// 2. Non-empty 1,000-node tree re-attaches virtual canvas + viewport and sets 24000px height
	const nodes1000: NavigatorNodeDto[] = [];
	for (let i = 1; i <= 1000; i += 1) {
		nodes1000.push(
			makeNode({
				id: `item-${i}`,
				label: `Документ_${i}`,
				category: i <= 500 ? 'document' : 'catalog',
				iconKey: i <= 500 ? 'document' : 'catalog',
			})
		);
	}
	sendWindowMessage({
		type: 'state',
		nodes: nodes1000,
		expandedIds: [],
		query: '',
		categoryChip: 'all',
		isLoading: false,
		totalObjects: 1000,
	});

	assert.equal(treeRoot.children.length, 1);
	const canvasEl = treeRoot.children[0];
	assert.equal(canvasEl.parentNode, treeRoot);
	assert.ok(canvasEl.classList.contains('nav-virtual-canvas') || canvasEl.className.includes('nav-virtual-canvas'));
	assert.ok(canvasEl.classList.contains('is-virtual'));
	assert.equal(canvasEl.style.height, '24000px');
	assert.equal(canvasEl.children.length, 1);
	const viewportEl = canvasEl.children[0];
	assert.equal(viewportEl.style.transform, 'translateY(0px)');
	assert.ok(viewportEl.querySelectorAll('.nav-row').some((r) => r.getAttribute('data-id') === 'item-1'));
	assert.equal(viewportEl.innerHTML.includes('style='), false);

	// 3. Scroll to index 700 (row 700)
	treeRoot.scrollTop = 700 * 24;
	treeRoot.dispatch('scroll');
	assert.notEqual(viewportEl.style.transform, 'translateY(0px)');
	assert.ok(
		viewportEl.querySelectorAll('.nav-row').some((r) => r.getAttribute('data-id') === 'item-700'),
		'Expected item-700 to be rendered at scroll index 700'
	);
	assert.ok(
		viewportEl.querySelectorAll('.nav-row').some((r) => r.getAttribute('data-id') === 'item-701'),
		'Expected item-701 to be rendered at scroll index 700'
	);

	// 4. Scroll to bottom (index 999 / 1,000th item, including bottom padding clamp)
	treeRoot.scrollTop = 24000;
	treeRoot.dispatch('scroll');
	assert.ok(treeRoot.scrollTop <= 24011 - 400);
	assert.ok(
		viewportEl.querySelectorAll('.nav-row').some((r) => r.getAttribute('data-id') === 'item-1000'),
		'Expected 1,000th item (item-1000) to be rendered at bottom'
	);

	// 5. scrollTop resets to 0 on category switch, collapseAll, and search change
	treeRoot.scrollTop = 5000;
	categoryChipsBar.dispatch('click', {
		target: {
			closest: () => ({ getAttribute: () => 'catalog' }),
		},
	});
	assert.equal(treeRoot.scrollTop, 0, 'Expected scrollTop reset to 0 on category switch');

	treeRoot.scrollTop = 4000;
	collapseAllBtn.dispatch('click');
	assert.equal(treeRoot.scrollTop, 0, 'Expected scrollTop reset to 0 on collapseAll');

	treeRoot.scrollTop = 3000;
	searchInput.value = 'Документ';
	searchClearBtn.dispatch('click');
	assert.equal(treeRoot.scrollTop, 0, 'Expected scrollTop reset to 0 on search clear');

	treeRoot.scrollTop = 2500;
	sendWindowMessage({
		type: 'state',
		nodes: nodes1000,
		expandedIds: [],
		query: 'Документ_10',
		categoryChip: 'all',
		isLoading: false,
		totalObjects: 1000,
	});
	assert.equal(treeRoot.scrollTop, 0, 'Expected scrollTop reset to 0 when query changes via state message');

	// 6. Subsystem drawer rows use .nav-indent-guides without inline style=
	sendWindowMessage({
		type: 'subsystemsData',
		nodes: [
			{
				key: 'Продажи',
				name: 'Продажи',
				children: [
					{
						key: 'Продажи.Опт',
						name: 'Опт',
						children: [],
					},
				],
			},
		],
		checked: [],
		options: { includeNested: true, includeParents: false },
	});
	subsystemsBtn.dispatch('click');
	assert.equal(subsystemsDrawer.classList.contains('hidden'), false);
	assert.ok(subsystemsTree.querySelectorAll('.nav-indent-guides').length > 0);
	assert.ok(subsystemsTree.querySelectorAll('.nav-indent-guide').length > 0);
	assert.equal(subsystemsTree.innerHTML.includes('style='), false);
});
