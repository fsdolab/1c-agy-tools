import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
	detectSourceDirectoryLayout,
	listContainerSources,
	resolveCompareSource,
} from '../../features/compare/compareSourceResolver';

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content, 'utf8');
}

function writeEdtProject(
	projectDir: string,
	opts: {
		readonly name: string;
		readonly configName?: string;
		readonly isExtension?: boolean;
		readonly adoptedTag?: boolean;
		readonly baseProject?: string;
		readonly runtimeVersion?: string;
		readonly includeDotProject?: boolean;
		readonly includePmf?: boolean;
	}
): void {
	const cfgName = opts.configName ?? opts.name;
	const adoptedLine = opts.adoptedTag ? '  <objectBelonging>Adopted</objectBelonging>\n' : '';
	writeFile(
		path.join(projectDir, 'src', 'Configuration', 'Configuration.mdo'),
		[
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<mdclass:Configuration xmlns:mdclass="http://g5.1c.ru/v8/dt/metadata/mdclass" uuid="00000000-0000-0000-0000-000000000001">',
			`  <name>${cfgName}</name>`,
			adoptedLine ? adoptedLine.trimEnd() : '',
			'  <version>1.0.0.1</version>',
			'</mdclass:Configuration>',
		]
			.filter(Boolean)
			.join('\n')
	);

	if (opts.includeDotProject !== false) {
		const nature = opts.isExtension
			? 'com._1c.g5.v8.dt.core.V8ExtensionNature'
			: 'com._1c.g5.v8.dt.core.V8ConfigurationNature';
		writeFile(
			path.join(projectDir, '.project'),
			[
				'<?xml version="1.0" encoding="UTF-8"?>',
				'<projectDescription>',
				`  <name>${opts.name}</name>`,
				'  <natures>',
				`    <nature>${nature}</nature>`,
				'  </natures>',
				'</projectDescription>',
			].join('\n')
		);
	}

	if (opts.includePmf !== false) {
		const pmfLines = [
			'Manifest-Version: 1.0',
			`Runtime-Version: ${opts.runtimeVersion ?? '8.3.27'}`,
		];
		if (opts.baseProject) {
			pmfLines.push(`Base-Project: ${opts.baseProject}`);
		}
		writeFile(path.join(projectDir, 'DT-INF', 'PROJECT.PMF'), pmfLines.join('\n'));
	}
}

function writeDesignerXml(
	xmlDir: string,
	opts: {
		readonly name: string;
		readonly isExtension?: boolean;
	}
): void {
	writeFile(
		path.join(xmlDir, 'Configuration.xml'),
		[
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<MetaDataObject xmlns="http://v8.1c.ru/8.3/MDClasses" version="2.17">',
			'  <Configuration uuid="00000000-0000-0000-0000-000000000002">',
			'    <Properties>',
			`      <Name>${opts.name}</Name>`,
			opts.isExtension ? '      <ObjectBelonging>Adopted</ObjectBelonging>' : '',
			'    </Properties>',
			'  </Configuration>',
			'</MetaDataObject>',
		]
			.filter(Boolean)
			.join('\n')
	);
}

test('level 0 detection: direct EDT src/, EDT project root, Designer XML, and src/cf XML', () => {
	const tmp = makeTempDir('agy-layout-l0-');
	try {
		const edtProj = path.join(tmp, 'EdtApp');
		writeEdtProject(edtProj, { name: 'EdtApp' });

		// Direct src/
		const directSrc = detectSourceDirectoryLayout(path.join(edtProj, 'src'));
		assert.deepStrictEqual(directSrc, {
			kind: 'edt',
			projectRoot: edtProj,
			srcDir: path.join(edtProj, 'src'),
		});

		// Project root
		const rootLayout = detectSourceDirectoryLayout(edtProj);
		assert.deepStrictEqual(rootLayout, {
			kind: 'edt',
			projectRoot: edtProj,
			srcDir: path.join(edtProj, 'src'),
		});
		assert.equal(listContainerSources(edtProj).length, 1);
		assert.equal(listContainerSources(edtProj)[0].depth, 0);

		// Designer XML direct
		const xmlDirect = path.join(tmp, 'XmlDirect');
		writeDesignerXml(xmlDirect, { name: 'XmlDirect' });
		assert.deepStrictEqual(detectSourceDirectoryLayout(xmlDirect), {
			kind: 'designerXml',
			projectRoot: xmlDirect,
			xmlDir: xmlDirect,
		});

		// Designer XML under src/cf
		const xmlSrcCf = path.join(tmp, 'XmlSrcCf');
		writeDesignerXml(path.join(xmlSrcCf, 'src', 'cf'), { name: 'XmlSrcCf' });
		assert.deepStrictEqual(detectSourceDirectoryLayout(xmlSrcCf), {
			kind: 'designerXml',
			projectRoot: xmlSrcCf,
			xmlDir: path.join(xmlSrcCf, 'src', 'cf'),
		});
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('.env EDT_PROJECT_SRC and SYNC_CFG_EDT_DIR resolve container and deduplicate candidates', () => {
	const tmp = makeTempDir('agy-layout-env-');
	try {
		const container = path.join(tmp, 'DEMOAI27');
		const cfgRoot = path.join(container, 'cfg', 'DEMOAI27');
		const cfeRoot = path.join(container, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');

		writeEdtProject(cfgRoot, { name: 'DEMOAI27', configName: 'DEMOAI27' });
		writeEdtProject(cfeRoot, {
			name: 'DEMOAI27.ОсновноеРасширение',
			configName: 'ОсновноеРасширение',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'DEMOAI27',
		});

		writeFile(path.join(container, '.env'), 'EDT_PROJECT_SRC=./cfg/DEMOAI27/src\n');

		const layout = detectSourceDirectoryLayout(container);
		assert.deepStrictEqual(layout, {
			kind: 'edt',
			projectRoot: cfgRoot,
			srcDir: path.join(cfgRoot, 'src'),
		});

		const list = listContainerSources(container);
		assert.equal(list.length, 2, 'Should deduplicate .env target against depth-2 walk');
		assert.equal(list[0].projectRoot, cfgRoot);
		assert.equal(list[0].isExtension, false);
		assert.equal(list[1].projectRoot, cfeRoot);
		assert.equal(list[1].isExtension, true);

		// SYNC_CFG_EDT_DIR fallback when EDT_PROJECT_SRC is missing
		const envFallbackContainer = path.join(tmp, 'FallbackEnv');
		const targetCfg = path.join(envFallbackContainer, 'nested', 'App');
		writeEdtProject(targetCfg, { name: 'App' });
		writeFile(path.join(envFallbackContainer, '.env'), 'SYNC_CFG_EDT_DIR=nested/App\n');

		assert.deepStrictEqual(detectSourceDirectoryLayout(envFallbackContainer), {
			kind: 'edt',
			projectRoot: targetCfg,
			srcDir: path.join(targetCfg, 'src'),
		});
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('depth 1 EDT workspace (DEMO27MRGEDT pattern): prioritizes base configuration over alphabetically earlier CFE', () => {
	const tmp = makeTempDir('agy-layout-ws-');
	try {
		const wsRoot = path.join(tmp, 'DEMO27MRGEDT');
		writeFile(path.join(wsRoot, '.metadata', '.lock'), '');

		// Alphabetically earlier CFE extension
		const extAaa = path.join(wsRoot, 'DEMO27MRGEDT.АааРасширение');
		writeEdtProject(extAaa, {
			name: 'DEMO27MRGEDT.АааРасширение',
			configName: 'АааРасширение',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'DEMO27MRGEDT',
			runtimeVersion: '8.3.27',
		});

		const baseProj = path.join(wsRoot, 'DEMO27MRGEDT');
		writeEdtProject(baseProj, {
			name: 'DEMO27MRGEDT',
			configName: 'DEMO27MRGEDT',
			isExtension: false,
			runtimeVersion: '8.3.27',
		});

		const extVes = path.join(wsRoot, 'DEMO27MRGEDT.ВесТоваров');
		writeEdtProject(extVes, {
			name: 'DEMO27MRGEDT.ВесТоваров',
			configName: 'ВесТоваров',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'DEMO27MRGEDT',
			runtimeVersion: '8.3.27',
		});

		const detected = detectSourceDirectoryLayout(wsRoot);
		assert.deepStrictEqual(detected, {
			kind: 'edt',
			projectRoot: baseProj,
			srcDir: path.join(baseProj, 'src'),
		});

		const candidates = listContainerSources(wsRoot);
		assert.equal(candidates.length, 3);
		assert.equal(candidates[0].projectRoot, baseProj);
		assert.equal(candidates[0].isExtension, false);
		assert.equal(candidates[0].depth, 1);
		assert.equal(candidates[0].runtimeVersion, '8.3.27');
		assert.equal(candidates[1].isExtension, true);
		assert.equal(candidates[2].isExtension, true);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('depth 2..3 multi-project container (DEMOAI27 pattern without .env) and resolveCompareSource', async () => {
	const tmp = makeTempDir('agy-layout-d3-');
	try {
		const container = path.join(tmp, 'DEMOAI27');
		const cfgProj = path.join(container, 'cfg', 'DEMOAI27');
		const cfeOsn = path.join(container, 'cfe', 'osn', 'DEMOAI27.ОсновноеРасширение');
		const cfeAgy = path.join(container, 'cfe', 'agy', 'DEMOAI27.AGY_КоннекторДанных');

		writeEdtProject(cfgProj, { name: 'DEMOAI27', configName: 'DEMOAI27' });
		writeEdtProject(cfeOsn, {
			name: 'DEMOAI27.ОсновноеРасширение',
			configName: 'ОсновноеРасширение',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'DEMOAI27',
		});
		writeEdtProject(cfeAgy, {
			name: 'DEMOAI27.AGY_КоннекторДанных',
			configName: 'AGY_КоннекторДанных',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'DEMOAI27',
		});

		// Ignored directories must not be scanned
		writeEdtProject(path.join(container, 'backups', 'OldCfg'), { name: 'OldCfg' });
		writeEdtProject(path.join(container, 'SRC', 'VendorCfg'), { name: 'VendorCfg' });
		writeEdtProject(path.join(container, 'docs', 'SampleCfg'), { name: 'SampleCfg' });
		writeEdtProject(path.join(container, '.git', 'HiddenCfg'), { name: 'HiddenCfg' });

		const layout = detectSourceDirectoryLayout(container);
		assert.deepStrictEqual(layout, {
			kind: 'edt',
			projectRoot: cfgProj,
			srcDir: path.join(cfgProj, 'src'),
		});

		const list = listContainerSources(container);
		assert.equal(list.length, 3);
		assert.equal(list[0].projectRoot, cfgProj);
		assert.equal(list[0].depth, 2);
		assert.equal(list[0].isExtension, false);
		assert.equal(list[1].depth, 3);
		assert.equal(list[1].isExtension, true);
		assert.equal(list[2].depth, 3);
		assert.equal(list[2].isExtension, true);

		const resolved = await resolveCompareSource({ kind: 'fileSystem', target: container });
		try {
			assert.equal(resolved.formatDetected, 'edt');
			assert.equal(resolved.isTemp, false);
			assert.equal(resolved.projectRoot, cfgProj);
			assert.equal(resolved.srcDir, path.join(cfgProj, 'src'));
		} finally {
			await resolved.dispose();
		}
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('CFE-only container fallback and Designer XML container priority', () => {
	const tmp = makeTempDir('agy-layout-xml-');
	try {
		// CFE-only container
		const cfeOnly = path.join(tmp, 'CfeOnly');
		const extDir = path.join(cfeOnly, 'cfe', 'MyExt');
		writeEdtProject(extDir, {
			name: 'MyExt',
			configName: 'MyExt',
			isExtension: true,
			adoptedTag: true,
			baseProject: 'MainCfg',
		});

		assert.deepStrictEqual(detectSourceDirectoryLayout(cfeOnly), {
			kind: 'edt',
			projectRoot: extDir,
			srcDir: path.join(extDir, 'src'),
		});

		// Designer XML container with Adopted extension + base configuration
		const xmlContainer = path.join(tmp, 'XmlContainer');
		const xmlExt = path.join(xmlContainer, 'cfe', 'AaaExt');
		const xmlBase = path.join(xmlContainer, 'cfg', 'BaseXml');
		writeDesignerXml(xmlExt, { name: 'AaaExt', isExtension: true });
		writeDesignerXml(xmlBase, { name: 'BaseXml', isExtension: false });

		assert.deepStrictEqual(detectSourceDirectoryLayout(xmlContainer), {
			kind: 'designerXml',
			projectRoot: xmlBase,
			xmlDir: xmlBase,
		});

		const xmlCandidates = listContainerSources(xmlContainer);
		assert.equal(xmlCandidates.length, 2);
		assert.equal(xmlCandidates[0].projectRoot, xmlBase);
		assert.equal(xmlCandidates[0].isExtension, false);
		assert.equal(xmlCandidates[1].projectRoot, xmlExt);
		assert.equal(xmlCandidates[1].isExtension, true);

		// Unknown empty directory
		const emptyDir = path.join(tmp, 'Empty');
		fs.mkdirSync(emptyDir, { recursive: true });
		assert.deepStrictEqual(detectSourceDirectoryLayout(emptyDir), { kind: 'unknown' });
		assert.deepStrictEqual(listContainerSources(emptyDir), []);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
