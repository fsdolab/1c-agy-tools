import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import {
	EDT_MODE_EDITABLE,
	decodeSupportRulesBinary,
	encodeSupportRulesBinary,
	invalidateEdtSupportRulesCache,
	parseEdtSupportRulesXml,
	readEdtSupportRules,
	setEdtSupportObjectMode,
} from '../../features/metadata/edtSupportRules';
import {
	LocalShardedIndexStore,
	atomicWriteFile,
	compactCatalogToProjectTree,
	projectTreeToCompactCatalog,
	sanitizeSourceId,
} from '../../features/metadata/localShardedIndexStore';
import { WorkspaceMetadataIndex } from '../../features/metadata/workspaceMetadataIndex';
import {
	METADATA_INDEX_FORMAT_VERSION,
	type CommandsIndexSnapshot,
	type CompactCatalogSnapshot,
	type MetadataIndexDeltaEvent,
	type MetadataIndexManifest,
	type ObjectStructureSummary,
} from '../../shared/metadataIndexContract';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFileEnsureDir(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function createSampleEdtWorkspace(rootDir: string, opts?: { distrXml?: string }): {
	srcDir: string;
	configMdoPath: string;
	distrPath: string;
	catalogMdoPath: string;
} {
	const srcDir = path.join(rootDir, 'src');
	const configMdoPath = path.join(srcDir, 'Configuration', 'Configuration.mdo');
	const distrPath = path.join(srcDir, 'Configuration', 'Configuration.distr');
	const catalogMdoPath = path.join(srcDir, 'Catalogs', 'Товары', 'Товары.mdo');

	writeFileEnsureDir(
		path.join(srcDir, 'Languages', 'Русский', 'Русский.mdo'),
		`<mdclass:Language xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111"><name>Русский</name><languageCode>ru</languageCode></mdclass:Language>`
	);
	writeFileEnsureDir(
		configMdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">`,
			`  <name>TestIdxCfg</name>`,
			`  <synonym><key>ru</key><value>Тест индекса</value></synonym>`,
			`  <compatibilityMode>Version8_3_27</compatibilityMode>`,
			`  <languages>Language.Русский</languages>`,
			`  <catalogs>Catalog.Товары</catalogs>`,
			`  <commonCommands>CommonCommand.Печать</commonCommands>`,
			`</mdclass:Configuration>`,
		].join('\n')
	);
	writeFileEnsureDir(
		catalogMdoPath,
		[
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">`,
			`  <name>Товары</name>`,
			`  <synonym><key>ru</key><value>Товары</value></synonym>`,
			`</mdclass:Catalog>`,
		].join('\n')
	);
	writeFileEnsureDir(
		path.join(srcDir, 'CommonCommands', 'Печать', 'Печать.mdo'),
		`<mdclass:CommonCommand xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"><name>Печать</name><synonym><key>ru</key><value>Печать</value></synonym></mdclass:CommonCommand>`
	);

	if (opts?.distrXml !== undefined) {
		writeFileEnsureDir(distrPath, opts.distrXml);
	}

	return { srcDir, configMdoPath, distrPath, catalogMdoPath };
}

test('encodeSupportRulesBinary / decodeSupportRulesBinary roundtrips UUIDs and non-UUID IDs and rejects invalid magic', () => {
	const uuidA = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
	const uuidB = '12345678-1234-5678-90ab-cdef12345678';
	const uuidC = '99999999-9999-9999-9999-999999999999';
	const xml = [
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
		`  <parentConfigurationInfos providerName="AGY Corp" configRelease="2.5.1.10" configName="ERP_Test"/>`,
		`  <items userId="${uuidA.toUpperCase()}" userMode="ChangesNotAllowed"/>`,
		`  <items userId="${uuidB}" userMode="ChangesAllowed"/>`,
		`  <items userId="${uuidC}" userMode="NotSupported"/>`,
		`  <items userId="non-uuid-legacy-id" userMode="ChangesNotAllowed"/>`,
		`  <items userId="Another_Custom_Key" userMode="ChangesAllowed"/>`,
		`</distributionSupport:DistributionSupport>`,
	].join('\n');

	const model = parseEdtSupportRulesXml(Buffer.from(xml, 'utf8'));
	const bin = encodeSupportRulesBinary(model);
	assert.equal(bin.toString('ascii', 0, 8), 'AGYSUP01');

	const decoded = decodeSupportRulesBinary(bin);
	assert.equal(decoded.vendor, 'AGY Corp');
	assert.equal(decoded.version, '2.5.1.10');
	assert.equal(decoded.name, 'ERP_Test');
	assert.equal(decoded.editingEnabled, true);
	assert.equal(decoded.generationId, model.generationId);
	assert.equal(decoded.isEmpty(), false);
	assert.equal(decoded.configurationState(), 'editable');
	assert.equal(decoded.effectiveState(uuidA), 'locked');
	assert.equal(decoded.effectiveState(uuidB), 'editable');
	assert.equal(decoded.effectiveState(uuidC), undefined);
	assert.equal(decoded.effectiveState('NON-UUID-LEGACY-ID'), 'locked');
	assert.equal(decoded.effectiveState('another_custom_key'), 'editable');

	// Reject invalid magic, truncated header, and unsupported version
	const badMagic = Buffer.from(bin);
	badMagic.write('BADMAGIC', 0, 8, 'ascii');
	assert.throws(() => decodeSupportRulesBinary(badMagic), /AGYSUP01/);

	assert.throws(() => decodeSupportRulesBinary(Buffer.from('AGY', 'ascii')), /размер меньше/);

	const badVersion = Buffer.from(bin);
	badVersion.writeUInt8(99, 8);
	assert.throws(() => decodeSupportRulesBinary(badVersion), /версия/);
});

test('edtSupportRules L1 cache, invalidateEdtSupportRulesCache, and >4 KB header parsing work accurately', async () => {
	const tmp = makeTempDir('edt-sup-l1-');
	try {
		invalidateEdtSupportRulesCache();
		const parentInfosPad = Array.from(
			{ length: 65 },
			(_, i) => `  <parentConfigurationInfos providerName="Vendor${i}" configRelease="1.0.${i}" configName="Cfg_${'X'.repeat(45)}_${i}"/>`
		).join('\n');
		const distrXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
			parentInfosPad,
			`  <!-- pad1 -->`,
			`  <items userId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" userMode="ChangesNotAllowed"/>`,
			`</distributionSupport:DistributionSupport>`,
		].join('\n');
		assert.ok(Buffer.byteLength(distrXml, 'utf8') > 4096, 'Header before <items> should exceed 4 KB');

		const { configMdoPath, distrPath, catalogMdoPath } = createSampleEdtWorkspace(tmp, { distrXml });
		// Quantize mtime to Date (ms) precision before first read so fs.utimesSync can preserve exact mtimeMs
		const initStat = fs.statSync(distrPath);
		fs.utimesSync(distrPath, new Date(Math.floor(initStat.atimeMs)), new Date(Math.floor(initStat.mtimeMs)));

		const first = await readEdtSupportRules(configMdoPath);
		assert.equal(first.vendor, 'Vendor0');
		assert.equal(first.editingEnabled, true);
		assert.equal(first.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'locked');

		// Modify file while keeping exact same byte size and mtimeMs -> L1 cache hit returns previous model
		const origStat = fs.statSync(distrPath);
		const sameSizeXml = distrXml
			.replace('<!-- pad1 -->', '<!-- pad1234 -->')
			.replace('ChangesNotAllowed', 'ChangesAllowed');
		assert.equal(Buffer.byteLength(sameSizeXml, 'utf8'), origStat.size);
		fs.writeFileSync(distrPath, sameSizeXml, 'utf8');
		fs.utimesSync(distrPath, origStat.atime, origStat.mtime);
		const cachedHit = await readEdtSupportRules(configMdoPath);
		assert.equal(cachedHit, first);

		// Explicit invalidation forces re-read of disk changes
		invalidateEdtSupportRulesCache(distrPath);
		const afterInvalidate = await readEdtSupportRules(configMdoPath);
		assert.notEqual(afterInvalidate, first);
		assert.equal(afterInvalidate.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'editable');

		// Restore locked state and verify setEdtSupportObjectMode invalidates L1 automatically
		fs.writeFileSync(distrPath, distrXml, 'utf8');
		invalidateEdtSupportRulesCache(distrPath);
		const lockedAgain = await readEdtSupportRules(configMdoPath);
		assert.equal(lockedAgain.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'locked');

		await setEdtSupportObjectMode(catalogMdoPath, EDT_MODE_EDITABLE, false);
		const updated = await readEdtSupportRules(configMdoPath);
		assert.equal(updated.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'editable');
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('LocalShardedIndexStore writes atomically with gzip Z_BEST_SPEED, NTFS-safe sourceId, and roundtrips Catalog <-> ProjectTree', async () => {
	const tmp = makeTempDir('edt-store-');
	try {
		const indexRoot = path.join(tmp, '.agt', 'metadata-index', 'v1');
		const store = new LocalShardedIndexStore(indexRoot);

		// 1. Windows NTFS-safe sanitizeSourceId
		assert.equal(sanitizeSourceId('main'), 'main');
		assert.equal(sanitizeSourceId('external'), 'external');
		const extSlug = sanitizeSourceId('ext:MyExt:Sub/Name?*');
		assert.ok(!/[:/\\<>|?*"]/.test(extSlug), `Unsafe NTFS chars in slug: ${extSlug}`);
		assert.equal(extSlug, sanitizeSourceId('ext:MyExt:Sub/Name?*'));

		// 2. Atomic write leaves no leftover .tmp.* files
		const testTarget = path.join(indexRoot, 'atomic-test.txt');
		await atomicWriteFile(testTarget, 'hello-atomic');
		assert.equal(fs.readFileSync(testTarget, 'utf8'), 'hello-atomic');
		const leftoverTmp = fs.readdirSync(indexRoot).filter((f) => f.includes('.tmp.'));
		assert.deepEqual(leftoverTmp, []);

		// 3. Store manifest, gzipped catalog/commands/shard, and AGYSUP01 binary support rules
		const manifest: MetadataIndexManifest = {
			formatVersion: METADATA_INDEX_FORMAT_VERSION,
			projectRoot: tmp,
			updatedAt: 1700000000000,
			sources: [
				{
					id: 'ext:MyExt',
					kind: 'extension',
					configMdoRelPath: 'cfe/MyExt/src/Configuration/Configuration.mdo',
					configMdoMtimeMs: 123,
					configMdoSize: 456,
					objectCount: 1,
					shardKinds: ['catalog'],
				},
			],
		};
		await store.writeManifest(manifest);
		assert.deepEqual(await store.readManifest(), manifest);

		const catalogSrc: CompactCatalogSnapshot['sources'][number] = {
			kind: 'extension',
			id: 'ext:MyExt',
			label: 'Моё расширение',
			configurationXmlRelativePath: 'cfe/MyExt/src/Configuration/Configuration.mdo',
			metadataRootRelativePath: 'cfe/MyExt/src',
			schemaVersion: '8.3.27',
			compatMode: 'Version8_3_27',
			schemaSupported: true,
			support: 'editable',
			supportEditingEnabled: true,
			supportGeneration: 'gen123',
			itemsByType: {
				Catalog: [
					{
						objectType: 'Catalog',
						name: 'Товары',
						relativePath: 'cfe/MyExt/src/Catalogs/Товары/Товары.mdo',
						uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
						synonym: 'Товары (CFE)',
						objectBelonging: 'Adopted',
						support: 'editable',
						moduleRelPath: 'cfe/MyExt/src/Catalogs/Товары/ObjectModule.bsl',
					},
				],
			},
		};
		await store.writeCatalog('ext:MyExt', catalogSrc);
		const catGzFile = path.join(indexRoot, 'sources', sanitizeSourceId('ext:MyExt'), 'catalog.v1.json.gz');
		const gzBytes = fs.readFileSync(catGzFile);
		assert.equal(gzBytes[0], 0x1f);
		assert.equal(gzBytes[1], 0x8b);
		assert.equal(JSON.parse(zlib.gunzipSync(gzBytes).toString('utf8')).id, 'ext:MyExt');
		assert.deepEqual(await store.readCatalog('ext:MyExt'), catalogSrc);

		const rules = parseEdtSupportRulesXml(
			Buffer.from(
				`<distributionSupport:DistributionSupport fileState="DistributiveWithChangesAllowed"><items userId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" userMode="ChangesAllowed"/></distributionSupport:DistributionSupport>`,
				'utf8'
			)
		);
		await store.writeSupportRules('ext:MyExt', rules);
		const supportBinFile = path.join(indexRoot, 'sources', sanitizeSourceId('ext:MyExt'), 'support.v1.bin');
		assert.equal(fs.readFileSync(supportBinFile).toString('ascii', 0, 8), 'AGYSUP01');
		const readRules = await store.readSupportRules('ext:MyExt');
		assert.equal(readRules?.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'editable');

		const cmdSnap: CommandsIndexSnapshot = {
			version: METADATA_INDEX_FORMAT_VERSION,
			sourceId: 'ext:MyExt',
			generatedAt: 1700000000001,
			commands: [],
			objectTitles: { 'Catalog.Товары': 'Товары (CFE)' },
			customGroups: [],
			subsystems: [],
		};
		await store.writeCommands('ext:MyExt', cmdSnap);
		assert.deepEqual(await store.readCommands('ext:MyExt'), cmdSnap);

		const shard: Record<string, ObjectStructureSummary> = {
			Товары: {
				kind: 'catalog',
				internalName: 'Товары',
				attributes: [],
				tabularSections: [],
				forms: [],
				templates: [],
				commands: [],
			},
		};
		await store.writeShard('ext:MyExt', 'catalog', shard);
		assert.deepEqual(await store.readShard('ext:MyExt', 'catalog'), shard);

		// 4. CompactCatalogSnapshot <-> ProjectMetadataTreeDto roundtrip with externalErf / externalEpf
		const snapshotWithExt: CompactCatalogSnapshot = {
			version: METADATA_INDEX_FORMAT_VERSION,
			projectRoot: tmp,
			mainSchemaVersion: '8.3.27',
			mainSchemaVersionFlag: 'Version8_3_27',
			generatedAt: 1700000000002,
			sources: [
				catalogSrc,
				{
					kind: 'external',
					id: 'external',
					label: 'Внешние обработки и отчеты',
					configurationXmlRelativePath: '',
					metadataRootRelativePath: '.',
					schemaSupported: true,
					itemsByType: {
						ExternalReport: [
							{
								objectType: 'ExternalReport',
								name: 'ОтчётПродажи',
								relativePath: 'ExternalReports/ОтчётПродажи/ОтчётПродажи.mdo',
								synonym: 'Отчёт по продажам',
								moduleRelPath: 'ExternalReports/ОтчётПродажи/ObjectModule.bsl',
							},
						],
						ExternalDataProcessor: [
							{
								objectType: 'ExternalDataProcessor',
								name: 'ЗагрузкаПрайса',
								relativePath: 'ExternalDataProcessors/ЗагрузкаПрайса/ЗагрузкаПрайса.mdo',
								synonym: 'Загрузка прайса',
								moduleRelPath: 'ExternalDataProcessors/ЗагрузкаПрайса/ObjectModule.bsl',
							},
						],
					},
				},
			],
		};

		const treeNormalized = compactCatalogToProjectTree(snapshotWithExt, tmp, {
			normalizeExternalSources: true,
			supportEnabled: true,
		});
		assert.equal(treeNormalized.sources.some((s) => s.kind === 'externalErf'), true);
		assert.equal(treeNormalized.sources.some((s) => s.kind === 'externalEpf'), true);
		assert.equal(treeNormalized.sources.find((s) => s.kind === 'extension')?.support, 'editable');

		const backToCompact = projectTreeToCompactCatalog(treeNormalized, tmp);
		const backTree = compactCatalogToProjectTree(backToCompact, tmp, {
			normalizeExternalSources: true,
			supportEnabled: true,
		});
		assert.deepEqual(backTree, treeNormalized);

		await store.clear();
		assert.equal(fs.existsSync(indexRoot), false);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('WorkspaceMetadataIndex lifecycle: cold build -> warm L2 -> .distr invalidation -> applyDelta -> no-op SWR suppression -> dispose', async () => {
	const tmp = makeTempDir('edt-ws-idx-');
	try {
		const initialDistr = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
			`  <parentConfigurationInfos providerName="AGY" configRelease="1.0.0.1" configName="Base"/>`,
			`  <items userId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" userMode="ChangesNotAllowed"/>`,
			`</distributionSupport:DistributionSupport>`,
		].join('\n');

		const { srcDir, distrPath, catalogMdoPath } = createSampleEdtWorkspace(tmp, { distrXml: initialDistr });
		const indexRoot = path.join(tmp, '.agt', 'metadata-index', 'v1');

		// 1. Cold build
		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree1 = await idx1.getProjectMetadataTree();
		const main1 = tree1.sources.find((s) => s.kind === 'main');
		const cat1 = main1?.groups.find((g) => g.id === 'catalogs')?.items.find((i) => i.name === 'Товары');
		assert.equal(cat1?.support, 'locked');
		assert.ok(fs.existsSync(path.join(indexRoot, 'manifest.json')));
		assert.ok(fs.existsSync(path.join(indexRoot, 'sources', 'main', 'support.v1.bin')));

		const cmd1 = await idx1.getCommandsIndex('main');
		assert.ok(cmd1?.commands.some((c) => c.command === 'CommonCommand.Печать'));
		assert.equal(idx1.tryGetCommandsSnapshot(srcDir)?.commands.length, cmd1?.commands.length);
		const catStruct = await idx1.getObjectStructure('main', 'catalog', 'Товары', catalogMdoPath);
		assert.equal(catStruct?.internalName, 'Товары');
		idx1.dispose();

		// 2. Warm L2 hit on fresh instance
		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree2 = await idx2.getProjectMetadataTree();
		const cat2 = tree2.sources.find((s) => s.kind === 'main')?.groups.find((g) => g.id === 'catalogs')?.items.find((i) => i.name === 'Товары');
		assert.equal(cat2?.support, 'locked');
		idx2.dispose();

		// 3. External .distr modification between sessions -> must invalidate support.v1.bin & update catalog
		const updatedDistr = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
			`  <parentConfigurationInfos providerName="AGY" configRelease="1.0.0.2" configName="Base"/>`,
			`  <items userId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" userMode="ChangesAllowed"/>`,
			`</distributionSupport:DistributionSupport>`,
		].join('\n');
		fs.writeFileSync(distrPath, updatedDistr, 'utf8');
		const future = new Date(Date.now() + 5000);
		fs.utimesSync(distrPath, future, future);

		const idx3 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree3 = await idx3.getProjectMetadataTree();
		const cat3 = tree3.sources.find((s) => s.kind === 'main')?.groups.find((g) => g.id === 'catalogs')?.items.find((i) => i.name === 'Товары');
		assert.equal(cat3?.support, 'editable');
		const rules3 = await idx3.getSupportRules('main');
		assert.equal(rules3?.effectiveState('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'), 'editable');

		// 4. No-op SWR suppression: unchanged revalidateNow() emits zero delta events
		const events: MetadataIndexDeltaEvent[] = [];
		const sub = idx3.onDidChangeDelta((e) => events.push(e));
		const changedNoop = await idx3.revalidateNow();
		assert.equal(changedNoop, false);
		assert.equal(events.length, 0);

		// 5. Incremental 1-file applyDelta update (< 10 ms on fixture when not contended)
		const updatedCatalogXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">`,
			`  <name>Товары</name>`,
			`  <synonym><key>ru</key><value>Товары Обновлённые</value></synonym>`,
			`</mdclass:Catalog>`,
		].join('\n');
		fs.writeFileSync(catalogMdoPath, updatedCatalogXml, 'utf8');
		const futureCat = new Date(Date.now() + 8000);
		fs.utimesSync(catalogMdoPath, futureCat, futureCat);

		const deltaT0 = performance.now();
		const deltaEvt = await idx3.applyDelta([catalogMdoPath]);
		const deltaMs = performance.now() - deltaT0;

		assert.ok(deltaEvt);
		assert.equal(deltaEvt.kind, 'delta');
		assert.equal(events.length, 1);
		const deltaBudgetMs = process.env.npm_lifecycle_event === 'test:node' ? 100 : 50;
		assert.ok(deltaMs < deltaBudgetMs, `1-file applyDelta took ${deltaMs.toFixed(2)}ms (budget ${deltaBudgetMs}ms)`);

		const treeAfterDelta = await idx3.getProjectMetadataTree();
		const catAfterDelta = treeAfterDelta.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары');
		assert.equal(catAfterDelta?.synonym, 'Товары Обновлённые');

		// Repeat revalidateNow() after delta -> again zero events (no-op suppressed)
		events.length = 0;
		assert.equal(await idx3.revalidateNow(), false);
		assert.equal(events.length, 0);

		sub.dispose();
		idx3.dispose();
		assert.equal(await idx3.revalidateNow(), false);
		assert.equal(await idx3.applyDelta([catalogMdoPath]), undefined);
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('Gate 2 regression: getProjectMetadataTree({ forceRevalidate: true }) on cold L1 + warm L2 revalidates external .mdo changes', async () => {
	const tmp = makeTempDir('edt-ws-force-reval-');
	try {
		const { catalogMdoPath } = createSampleEdtWorkspace(tmp);
		const indexRoot = path.join(tmp, '.agt', 'metadata-index', 'v1');

		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree1 = await idx1.getProjectMetadataTree();
		const syn1 = tree1.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары')?.synonym;
		assert.equal(syn1, 'Товары');
		idx1.dispose();

		// Modify Товары.mdo externally between sessions while L2 index already exists on disk
		const updatedCatalogXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">`,
			`  <name>Товары</name>`,
			`  <synonym><key>ru</key><value>Товары_ВнешнееИзменение</value></synonym>`,
			`</mdclass:Catalog>`,
		].join('\n');
		fs.writeFileSync(catalogMdoPath, updatedCatalogXml, 'utf8');
		const futureCat = new Date(Date.now() + 10_000);
		fs.utimesSync(catalogMdoPath, futureCat, futureCat);

		// Fresh instance (cold L1, warm L2) with explicit forceRevalidate: true must not return stale L2 synonym
		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree2 = await idx2.getProjectMetadataTree({ forceRevalidate: true });
		const syn2 = tree2.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары')?.synonym;
		assert.equal(syn2, 'Товары_ВнешнееИзменение');
		idx2.dispose();
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('Gate 2 regression: metadataRootRelativePath === "" supports getCommandsIndex and applyDelta', async () => {
	const tmp = makeTempDir('edt-ws-direct-src-');
	try {
		const { srcDir, catalogMdoPath } = createSampleEdtWorkspace(tmp);
		const indexRoot = path.join(tmp, '.agt-idx-direct');

		const idx = new WorkspaceMetadataIndex({
			projectRoot: srcDir,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});

		const snap = await idx.getCatalogSnapshot();
		const mainSrc = snap.sources.find((s) => s.id === 'main');
		assert.equal(mainSrc?.metadataRootRelativePath, '');

		const cmdSnap = await idx.getCommandsIndex('main');
		assert.ok(cmdSnap, 'getCommandsIndex("main") must succeed when metadataRootRelativePath === ""');
		assert.ok(cmdSnap.commands.some((c) => c.command === 'CommonCommand.Печать'));

		const updatedCatalogXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">`,
			`  <name>Товары</name>`,
			`  <synonym><key>ru</key><value>Товары_DirectSrc</value></synonym>`,
			`</mdclass:Catalog>`,
		].join('\n');
		fs.writeFileSync(catalogMdoPath, updatedCatalogXml, 'utf8');
		const future = new Date(Date.now() + 5000);
		fs.utimesSync(catalogMdoPath, future, future);

		const deltaEvt = await idx.applyDelta([catalogMdoPath]);
		assert.equal(deltaEvt?.kind, 'delta');
		const tree = await idx.getProjectMetadataTree();
		const syn = tree.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары')?.synonym;
		assert.equal(syn, 'Товары_DirectSrc');

		idx.dispose();
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('Gate 2 regression: applyDelta invalidates L2 commands.v1.json.gz on CommonCommand edit across fresh WorkspaceMetadataIndex', async () => {
	const tmp = makeTempDir('edt-ws-cmd-inval-');
	try {
		const { srcDir } = createSampleEdtWorkspace(tmp);
		const indexRoot = path.join(tmp, '.agt', 'metadata-index', 'v1');
		const commonCmdPath = path.join(srcDir, 'CommonCommands', 'Печать', 'Печать.mdo');

		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const cmd1 = await idx1.getCommandsIndex('main');
		assert.equal(cmd1?.commands.find((c) => c.command === 'CommonCommand.Печать')?.title, 'Печать');
		assert.ok(fs.existsSync(path.join(indexRoot, 'sources', 'main', 'commands.v1.json.gz')));

		// Ensure timestamp advances past cmd1.generatedAt
		await new Promise((r) => setTimeout(r, 15));
		fs.writeFileSync(
			commonCmdPath,
			`<mdclass:CommonCommand xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"><name>Печать</name><synonym><key>ru</key><value>Печать_Обновлена</value></synonym></mdclass:CommonCommand>`,
			'utf8'
		);
		const future = new Date(Date.now() + 5000);
		fs.utimesSync(commonCmdPath, future, future);

		const deltaEvt = await idx1.applyDelta([commonCmdPath]);
		assert.equal(deltaEvt?.kind, 'delta');
		idx1.dispose();

		// Fresh instance reading L2 must not serve stale commands.v1.json.gz
		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const cmd2 = await idx2.getCommandsIndex('main');
		assert.equal(cmd2?.commands.find((c) => c.command === 'CommonCommand.Печать')?.title, 'Печать_Обновлена');
		idx2.dispose();
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('L2 startup defers support.v1.bin decode until getSupportRules/applyDelta and non-Git SWR respects deep flag above 2000 objects', async () => {
	const tmp = makeTempDir('edt-ws-lazy-sup-');
	try {
		const distrXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<distributionSupport:DistributionSupport xmlns:distributionSupport="http://g5.1c.ru/v8/dt/distributionSupport" fileState="DistributiveWithChangesAllowed">`,
			`  <items userId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" userMode="ChangesNotAllowed"/>`,
			`</distributionSupport:DistributionSupport>`,
		].join('\n');
		const { srcDir, configMdoPath, catalogMdoPath } = createSampleEdtWorkspace(tmp, { distrXml });
		const indexRoot = path.join(tmp, '.agt', 'metadata-index', 'v1');

		// 1. Cold build populates L2 catalog.v1.json.gz + support.v1.bin
		const idx1 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		await idx1.getProjectMetadataTree();
		idx1.dispose();

		// 2. Wrap LocalShardedIndexStore to spy on readSupportRules during L2 startup
		const innerStore = new LocalShardedIndexStore(indexRoot);
		let readSupportCount = 0;
		const spyStore: typeof innerStore = Object.assign(Object.create(Object.getPrototypeOf(innerStore)), innerStore, {
			readSupportRules: async (sourceId: string) => {
				readSupportCount += 1;
				return innerStore.readSupportRules(sourceId);
			},
		});

		const idx2 = new WorkspaceMetadataIndex({
			projectRoot: tmp,
			indexRoot,
			store: spyStore,
			useWorkers: false,
			backgroundRevalidate: false,
		});
		const tree2 = await idx2.getProjectMetadataTree();
		assert.equal(readSupportCount, 0, 'L2 tree startup must NOT eagerly decode support.v1.bin');
		const catItem = tree2.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары');
		assert.equal(catItem?.support, 'locked');

		// applyDelta on an unchanged-distr .mdo must lazily load support.v1.bin so support badge is preserved
		const updatedCatalogXml = [
			`<?xml version="1.0" encoding="UTF-8"?>`,
			`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa">`,
			`  <name>Товары</name>`,
			`  <synonym><key>ru</key><value>Товары_ПослеДельты</value></synonym>`,
			`</mdclass:Catalog>`,
		].join('\n');
		fs.writeFileSync(catalogMdoPath, updatedCatalogXml, 'utf8');
		const future = new Date(Date.now() + 5000);
		fs.utimesSync(catalogMdoPath, future, future);

		await idx2.applyDelta([catalogMdoPath]);
		assert.equal(readSupportCount, 1, 'applyDelta should lazily load support.v1.bin once');
		const treeAfterDelta = await idx2.getProjectMetadataTree();
		const catAfterDelta = treeAfterDelta.sources
			.find((s) => s.kind === 'main')
			?.groups.find((g) => g.id === 'catalogs')
			?.items.find((i) => i.name === 'Товары');
		assert.equal(catAfterDelta?.synonym, 'Товары_ПослеДельты');
		assert.equal(catAfterDelta?.support, 'locked');
		idx2.dispose();

		// 3. Large non-Git catalog (> 2000 objects): deep=false skips 2000+ .mdo stat walk, deep=true detects external edit
		const bigTmp = makeTempDir('edt-ws-big-nongit-');
		try {
			const bigSrc = path.join(bigTmp, 'src');
			fs.mkdirSync(path.join(bigSrc, 'Configuration'), { recursive: true });
			fs.mkdirSync(path.join(bigSrc, 'Catalogs', 'Спр0'), { recursive: true });
			const realMdo = path.join(bigSrc, 'Catalogs', 'Спр0', 'Спр0.mdo');
			fs.writeFileSync(
				realMdo,
				`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001"><name>Спр0</name><synonym><key>ru</key><value>Спр0</value></synonym></mdclass:Catalog>`,
				'utf8'
			);
			const cfgLines = [
				`<?xml version="1.0" encoding="UTF-8"?>`,
				`<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="11111111-1111-1111-1111-111111111111">`,
				`  <name>BigCfg</name>`,
				`  <defaultLanguage>Language.Русский</defaultLanguage>`,
				`  <compatibilityMode>Version8_3_27</compatibilityMode>`,
				`  <catalogs>Catalog.Спр0</catalogs>`,
			];
			const syntheticItems = [
				{
					objectType: 'Catalog',
					name: 'Спр0',
					relativePath: 'src/Catalogs/Спр0/Спр0.mdo',
					uuid: '00000000-0000-0000-0000-000000000001',
					synonym: 'Спр0',
					mtimeMs: fs.statSync(realMdo).mtimeMs,
					size: fs.statSync(realMdo).size,
				},
			];
			for (let i = 1; i <= 2005; i += 1) {
				syntheticItems.push({
					objectType: 'Catalog',
					name: `Спр${i}`,
					relativePath: `src/Catalogs/Спр${i}/Спр${i}.mdo`,
					uuid: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
					synonym: `Спр${i}`,
					mtimeMs: 1,
					size: 10,
				});
			}
			cfgLines.push(`</mdclass:Configuration>`);
			const bigCfgMdo = path.join(bigSrc, 'Configuration', 'Configuration.mdo');
			fs.writeFileSync(bigCfgMdo, cfgLines.join('\n'), 'utf8');
			const bigCfgStat = fs.statSync(bigCfgMdo);

			const bigIndexRoot = path.join(bigTmp, '.agt', 'metadata-index', 'v1');
			const bigStore = new LocalShardedIndexStore(bigIndexRoot);
			await bigStore.writeCatalog('main', {
				kind: 'main',
				id: 'main',
				label: 'BigCfg',
				configurationXmlRelativePath: 'src/Configuration/Configuration.mdo',
				metadataRootRelativePath: 'src',
				schemaVersion: '8.3.27',
				compatMode: 'Version8_3_27',
				schemaSupported: true,
				itemsByType: { Catalog: syntheticItems },
			});
			await bigStore.writeManifest({
				formatVersion: METADATA_INDEX_FORMAT_VERSION,
				projectRoot: bigTmp,
				updatedAt: Date.now(),
				sources: [
					{
						id: 'main',
						kind: 'main',
						configMdoRelPath: 'src/Configuration/Configuration.mdo',
						configMdoMtimeMs: bigCfgStat.mtimeMs,
						configMdoSize: bigCfgStat.size,
						objectCount: syntheticItems.length,
						shardKinds: ['Catalog'],
					},
				],
			});

			const bigIdx = new WorkspaceMetadataIndex({
				projectRoot: bigTmp,
				indexRoot: bigIndexRoot,
				useWorkers: false,
				backgroundRevalidate: false,
			});
			await bigIdx.getProjectMetadataTree();

			// Modify realMdo without changing Configuration.mdo
			fs.writeFileSync(
				realMdo,
				`<mdclass:Catalog xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001"><name>Спр0</name><synonym><key>ru</key><value>Спр0_Обновлен</value></synonym></mdclass:Catalog>`,
				'utf8'
			);
			const fTime = new Date(Date.now() + 5000);
			fs.utimesSync(realMdo, fTime, fTime);

			const shallowChanged = await bigIdx.revalidateNow({ deep: false });
			assert.equal(shallowChanged, false, 'Shallow SWR must skip 2000+ non-Git stat walk');

			const deepChanged = await bigIdx.revalidateNow({ deep: true });
			assert.equal(deepChanged, true, 'Explicit deep revalidate must detect external edit');
			const bigTreeAfter = await bigIdx.getProjectMetadataTree();
			const updatedItem = bigTreeAfter.sources[0]?.groups
				.find((g) => g.id === 'catalogs')
				?.items.find((i) => i.name === 'Спр0');
			assert.equal(updatedItem?.synonym, 'Спр0_Обновлен');
			bigIdx.dispose();
		} finally {
			fs.rmSync(bigTmp, { recursive: true, force: true });
		}
		void configMdoPath;
		void srcDir;
	} finally {
		invalidateEdtSupportRulesCache();
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
