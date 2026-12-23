import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import * as vm from 'node:vm';
import { parseCommandInterface } from '../../features/metadata/edtCommandInterface';
import { loadEdtGlobalCommandsCatalog } from '../../features/metadata/edtFormCommandsCatalog';
import {
	parseEdtFormFileWithXml,
	parseEdtFormXml,
	parseEdtFormXmlWithSiblings,
} from '../../features/metadata/edtFormParser';
import {
	readAllEdtFormItemOwnProperties,
	readEdtFormItemOwnProperties,
} from '../../features/metadata/edtFormPropertyMutator';
import { buildEdtFormTypeCatalog } from '../../features/metadata/edtFormTypeCatalog';
import {
	METADATA_INDEX_FORMAT_VERSION,
	type CommandsIndexSnapshot,
	type CompactCatalogSnapshot,
} from '../../shared/metadataIndexContract';

const REPO_ROOT = fs.existsSync(path.join(path.resolve(__dirname, '..', '..', '..'), 'package.json'))
	? path.resolve(__dirname, '..', '..', '..')
	: process.cwd();

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('parseEdtFormXml, parseEdtFormXmlWithSiblings, and parseEdtFormFileWithXml handle edge cases and preserve sibling paths', async () => {
	const tmp = makeTempDir('edt-form-perf-');
	try {
		const formDir = path.join(tmp, 'Documents', 'Заказ', 'Forms', 'ФормаДокумента');
		const baseFormDir = path.join(formDir, 'BaseForm');
		fs.mkdirSync(baseFormDir, { recursive: true });
		const formPath = path.join(formDir, 'Form.form');
		const caPath = path.join(formDir, 'ConditionalAppearance.dcssca');
		const baseFormPath = path.join(baseFormDir, 'Form.form');

		const formXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <items xsi:type="form:FormField">
    <name>ПолеСкрытое</name>
    <id>1</id>
    <userVisible/>
    <type>InputField</type>
    <functionalOptions>FunctionalOption.Опция1</functionalOptions>
    <backColor xsi:type="core:AutoColor"/>
    <extInfo xsi:type="form:InputFieldExtInfo">
      <minValue xsi:type="core:FixedValue">
        <value>0</value>
      </minValue>
      <maxValue xsi:type="core:UndefinedValue"/>
    </extInfo>
  </items>
  <items xsi:type="form:FormField">
    <name>ПолеМультиОпции</name>
    <id>2</id>
    <userVisible>
      <common>true</common>
    </userVisible>
    <type>InputField</type>
    <functionalOptions>FunctionalOption.ОпцияА</functionalOptions>
    <functionalOptions>FunctionalOption.ОпцияБ</functionalOptions>
  </items>
</form:Form>`;

		fs.writeFileSync(formPath, formXml, 'utf8');
		fs.writeFileSync(caPath, '<ConditionalAppearance/>', 'utf8');
		fs.writeFileSync(baseFormPath, '<form:Form/>', 'utf8');

		// 1. Direct parseEdtFormXml edge cases
		const syncDto = parseEdtFormXml(formXml);
		const f1 = syncDto.items?.find((i) => i.name === 'ПолеСкрытое');
		const f2 = syncDto.items?.find((i) => i.name === 'ПолеМультиОпции');
		assert.equal(f1?.properties?.UserVisible, 'false');
		assert.equal(f1?.properties?.FunctionalOptions, 'FunctionalOption.Опция1');
		assert.equal(f1?.properties?.BackColor, 'Auto');
		assert.equal(f1?.properties?.MinValue, '0');
		assert.equal(f1?.properties?.MaxValue, 'Undefined');
		assert.equal(f2?.properties?.UserVisible, 'true');
		assert.equal(f2?.properties?.FunctionalOptions, 'FunctionalOption.ОпцияА, FunctionalOption.ОпцияБ');

		// 2. parseEdtFormFileWithXml returns dto + raw formXml and resolves siblings
		const { dto: fileDto, formXml: loadedXml } = await parseEdtFormFileWithXml(formPath);
		assert.equal(loadedXml, formXml);
		assert.equal(fileDto.conditionalAppearancePath, caPath);
		assert.equal(fileDto.baseFormPath, baseFormPath);
		assert.equal(fileDto.isExtensionForm, true);

		// 3. parseEdtFormXmlWithSiblings preserves sibling paths when reusing mutated in-memory XML buffer
		const mutatedXml = loadedXml.replace('FunctionalOption.Опция1', 'FunctionalOption.Опция2');
		const mutatedDto = await parseEdtFormXmlWithSiblings(formPath, mutatedXml);
		assert.equal(mutatedDto.conditionalAppearancePath, caPath);
		assert.equal(mutatedDto.baseFormPath, baseFormPath);
		assert.equal(mutatedDto.isExtensionForm, true);
		assert.equal(
			mutatedDto.items?.find((i) => i.name === 'ПолеСкрытое')?.properties?.FunctionalOptions,
			'FunctionalOption.Опция2'
		);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test('readAllEdtFormItemOwnProperties matches readEdtFormItemOwnProperties across nested levels and scales O(N) for 600+ items', () => {
	const nestedXml = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:core="http://g5.1c.ru/v8/dt/mcore" xmlns:form="http://g5.1c.ru/v8/dt/form">
  <autoCommandBar name="ФормаКоманднаяПанель" id="-1">
    <autofill>true</autofill>
  </autoCommandBar>
  <items xsi:type="form:FormGroup">
    <name>ГруппаШапка</name>
    <id>10</id>
    <type>UsualGroup</type>
    <userVisible/>
    <extendedTooltip><name>ГруппаШапкаРасширеннаяПодсказка</name><id>11</id><title><key>ru</key><value>Подсказка</value></title></extendedTooltip>
    <items xsi:type="form:FormField">
      <name>Контрагент</name>
      <id>12</id>
      <type>InputField</type>
      <dataPath><segments>Объект.Контрагент</segments></dataPath>
      <functionalOptions>FunctionalOption.ИспользоватьКонтрагентов</functionalOptions>
      <backColor xsi:type="core:AutoColor"/>
      <extendedTooltip><name>КонтрагентРасширеннаяПодсказка</name><id>13</id></extendedTooltip>
      <contextMenu><name>КонтрагентКонтекстноеМеню</name><id>14</id></contextMenu>
      <extInfo xsi:type="form:InputFieldExtInfo">
        <minValue><value>1</value></minValue>
        <maxValue><value>999</value></maxValue>
        <choiceParameterLinks>
          <name>Отбор.Владелец</name>
          <datapath xsi:type="form:DataPath"><segments>Объект.Организация</segments></datapath>
        </choiceParameterLinks>
      </extInfo>
    </items>
    <items xsi:type="form:Table">
      <name>Товары</name>
      <id>20</id>
      <dataPath><segments>Объект.Товары</segments></dataPath>
      <autoCommandBar><name>ТоварыКоманднаяПанель</name><id>21</id><autofill>true</autofill></autoCommandBar>
      <items xsi:type="form:FormField">
        <name>ТоварыНоменклатура</name>
        <id>22</id>
        <type>InputField</type>
        <dataPath><segments>Объект.Товары.Номенклатура</segments></dataPath>
      </items>
    </items>
  </items>
</form:Form>`;

	const all = readAllEdtFormItemOwnProperties(nestedXml);
	for (const name of [
		'ФормаКоманднаяПанель',
		'ГруппаШапка',
		'ГруппаШапкаРасширеннаяПодсказка',
		'Контрагент',
		'КонтрагентРасширеннаяПодсказка',
		'КонтрагентКонтекстноеМеню',
		'Товары',
		'ТоварыКоманднаяПанель',
		'ТоварыНоменклатура',
	]) {
		const single = readEdtFormItemOwnProperties(nestedXml, { itemName: name });
		assert.deepEqual(all.byName.get(name) ?? {}, single, `Mismatch for ${name}`);
		if (single.id) {
			assert.deepEqual(all.byId.get(single.id), single, `Mismatch by id for ${name}`);
		}
	}

	// Scale test: 600 items
	const itemBlocks: string[] = [];
	for (let i = 1; i <= 600; i += 1) {
		itemBlocks.push(
			`  <items xsi:type="form:FormField">\n    <name>Поле_${i}</name>\n    <id>${i}</id>\n    <type>InputField</type>\n    <dataPath><segments>Объект.Реквизит_${i}</segments></dataPath>\n    <extendedTooltip name="Поле_${i}Подсказка" id="${1000 + i}"/>\n  </items>`
		);
	}
	const largeFormXml = `<?xml version="1.0" encoding="UTF-8"?>\n<form:Form xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:form="http://g5.1c.ru/v8/dt/form">\n${itemBlocks.join('\n')}\n</form:Form>`;

	const t0 = performance.now();
	const largeProps = readAllEdtFormItemOwnProperties(largeFormXml);
	const elapsed = performance.now() - t0;

	assert.equal(largeProps.byName.size, 600);
	assert.equal(largeProps.byName.get('Поле_600')?.DataPath, 'Объект.Реквизит_600');
	const budgetMs = process.env.npm_lifecycle_event === 'test:node' ? 500 : 200;
	assert.ok(elapsed < budgetMs, `readAllEdtFormItemOwnProperties(600 items) took ${elapsed.toFixed(2)}ms (budget ${budgetMs}ms)`);
});

test('Zero-disk snapshot fast paths: loadEdtGlobalCommandsCatalog, parseCommandInterface, and buildEdtFormTypeCatalog', async () => {
	// Non-existent edtSrcRoot guarantees zero disk reads are needed when snapshots are provided
	const nonExistentRoot = path.join(os.tmpdir(), `non-existent-edt-${Date.now()}`);

	const commandsSnapshot: CommandsIndexSnapshot = {
		version: METADATA_INDEX_FORMAT_VERSION,
		sourceId: 'main',
		generatedAt: Date.now(),
		commands: [
			{
				command: 'CommonCommand.ОткрытьНастройки',
				name: 'ОткрытьНастройки',
				title: 'Открыть настройки',
				sourceKind: 'CommonCommand',
				defaultGroup: 'ActionsPanelTools',
				group: 'ActionsPanelTools',
				representation: 'Auto',
				toolTip: 'Открывает настройки',
				suggestedSection: 'commandBar',
				parameterTypes: [],
			},
			{
				command: 'Document.Заказ.Command.ПечатьСчета',
				name: 'ПечатьСчета',
				title: 'Печать счёта',
				sourceKind: 'ObjectCommand',
				ownerObject: 'Document.Заказ',
				ownerTitle: 'Заказ клиента',
				defaultGroup: 'FormCommandBarImportant',
				group: 'FormCommandBarImportant',
				representation: 'PictureAndText',
				toolTip: '',
				suggestedSection: 'commandBar',
				parameterTypes: ['DocumentRef.Заказ'],
			},
		],
		objectTitles: {
			'Document.Заказ': 'Заказ клиента',
			'AccumulationRegister.Остатки': 'Остатки товаров',
		},
		customGroups: [
			{ id: 'CommandGroup.ДопПечать', title: 'Дополнительная печать', section: 'commandBar' },
		],
		subsystems: [
			{ name: 'Продажи', title: 'Продажи', desktop: true, content: ['CommonCommand.ОткрытьНастройки'] },
		],
	};

	// 1. loadEdtGlobalCommandsCatalog zero-disk fast path
	const globalCatalog = await loadEdtGlobalCommandsCatalog(
		nonExistentRoot,
		['DocumentObject.Заказ'],
		[],
		{ commandsSnapshot }
	);
	assert.equal(globalCatalog.independentSubsystems[0]?.name, 'Продажи');
	assert.equal(globalCatalog.independentSubsystems[0]?.commands[0]?.id, 'CommonCommand.ОткрытьНастройки');
	assert.equal(globalCatalog.parameterizedObject[0]?.id, 'Document.Заказ.Command.ПечатьСчета');

	// 2. parseCommandInterface fast path (includeAvailableCommands: false + commandsSnapshot)
	const formXmlWithCi = `<?xml version="1.0" encoding="UTF-8"?>
<form:Form xmlns:form="http://g5.1c.ru/v8/dt/form">
  <formCommands>
    <name>ЛокальнаяКоманда</name>
    <title><key>ru</key><value>Локальная команда</value></title>
    <id>1</id>
  </formCommands>
  <commandInterface>
    <navigationPanel>
      <cmiFragmentRecord>
        <command>AccumulationRegister.Остатки.StandardCommand.OpenByRecorder</command>
        <type>Auto</type>
      </cmiFragmentRecord>
    </navigationPanel>
    <commandBar>
      <cmiFragmentRecord>
        <command>Document.Заказ.Command.ПечатьСчета</command>
        <group>CommandGroup.ДопПечать</group>
        <type>Added</type>
      </cmiFragmentRecord>
    </commandBar>
  </commandInterface>
</form:Form>`;

	const ciFast = await parseCommandInterface(formXmlWithCi, {
		edtSrcRoot: nonExistentRoot,
		includeAvailableCommands: false,
		commandsSnapshot,
		attributes: [{ name: 'Объект', type: { types: ['DocumentObject.Заказ'] }, main: true }],
	});
	assert.equal(ciFast.hasCommandInterfaceElement, true);
	assert.equal(ciFast.navigationPanel[0]?.presentation, 'Остатки товаров');
	assert.equal(ciFast.commandBar[0]?.presentation, 'Печать счёта');
	assert.equal(ciFast.commandBar[0]?.groupTitle, 'Дополнительная печать');
	assert.deepEqual(ciFast.availableCommands.map((c) => c.sourceKind), ['FormCommand']);

	const ciFull = await parseCommandInterface(formXmlWithCi, {
		edtSrcRoot: nonExistentRoot,
		includeAvailableCommands: true,
		commandsSnapshot,
		attributes: [{ name: 'Объект', type: { types: ['DocumentObject.Заказ'] }, main: true }],
	});
	assert.ok(ciFull.availableCommands.some((c) => c.command === 'CommonCommand.ОткрытьНастройки'));
	assert.equal(
		ciFull.availableCommands.find((c) => c.command === 'Document.Заказ.Command.ПечатьСчета')?.recommendedParameter,
		'Объект'
	);

	// 3. buildEdtFormTypeCatalog zero-disk fast path
	const catalogSnapshot: CompactCatalogSnapshot = {
		version: METADATA_INDEX_FORMAT_VERSION,
		projectRoot: nonExistentRoot,
		mainSchemaVersion: '8.3.27',
		mainSchemaVersionFlag: 'Version8_3_27',
		generatedAt: Date.now(),
		sources: [
			{
				kind: 'main',
				id: 'main',
				label: 'Main',
				configurationXmlRelativePath: 'src/Configuration/Configuration.mdo',
				metadataRootRelativePath: 'src',
				itemsByType: {
					Catalog: [{ objectType: 'Catalog', name: 'Контрагенты', relativePath: 'src/Catalogs/Контрагенты/Контрагенты.mdo' }],
					Document: [{ objectType: 'Document', name: 'Заказ', relativePath: 'src/Documents/Заказ/Заказ.mdo' }],
				},
			},
		],
	};

	const typeCatalog = await buildEdtFormTypeCatalog(nonExistentRoot, undefined, { catalogSnapshot });
	const catRef = typeCatalog.categories.find((c) => c.prefix === 'CatalogRef');
	const docObj = typeCatalog.categories.find((c) => c.prefix === 'DocumentObject');
	assert.ok(catRef?.items.some((i) => i.value === 'CatalogRef.Контрагенты'));
	assert.ok(docObj?.items.some((i) => i.value === 'DocumentObject.Заказ'));
});

test('formViewerPanel.ts / form-viewer.js / metadataNavigatorView.ts / metadata-navigator.{js,css} uphold lazy protocol and virtual-scroll contracts', () => {
	const panelTs = readRepoFile('src/features/metadata/formViewerPanel.ts');
	const formJs = readRepoFile('resources/webview/form-viewer.js');
	const navViewTs = readRepoFile('src/features/metadata/metadataNavigatorView.ts');
	const navJs = readRepoFile('resources/webview/metadata-navigator.js');
	const navCss = readRepoFile('resources/webview/metadata-navigator.css');

	// Form viewer lazy protocol invariants
	assert.ok(panelTs.includes("message?.type === 'requestTypeCatalog'"));
	assert.ok(panelTs.includes("type: 'typeCatalogLoaded'"));
	assert.ok(panelTs.includes("message?.type === 'requestGlobalCommands'"));
	assert.ok(panelTs.includes("type: 'globalCommandsLoaded'"));
	assert.ok(panelTs.includes("message?.type === 'requestCommandInterfaceAvailable'"));
	assert.ok(panelTs.includes("type: 'commandInterfaceAvailableLoaded'"));
	assert.ok(panelTs.includes('let ciAvailableRequested = false;'));
	assert.ok(panelTs.includes('parseCommandInterfaceForForm(formXml, base.attributes, ciAvailableRequested)'));
	assert.ok(/\bincludeAvailableCommands\s*,/.test(panelTs));

	// Both CommandName picker entry points must await ensureGlobalCommandsLoaded()
	const ensureCmdMatches = panelTs.match(/await ensureGlobalCommandsLoaded\(\);/g) ?? [];
	assert.ok(ensureCmdMatches.length >= 2, 'Expected await ensureGlobalCommandsLoaded() in both command pickers');

	assert.ok(formJs.includes("vscode.postMessage({ type: 'requestTypeCatalog' })"));
	assert.ok(formJs.includes("vscode.postMessage({ type: 'requestGlobalCommands' })"));
	assert.ok(formJs.includes("vscode.postMessage({ type: 'requestCommandInterfaceAvailable' })"));
	assert.ok(formJs.includes("event.data.type === 'typeCatalogLoaded'"));
	assert.ok(formJs.includes("event.data.type === 'globalCommandsLoaded'"));
	assert.ok(formJs.includes("event.data.type === 'commandInterfaceAvailableLoaded'"));
	assert.ok(formJs.includes('let typeCatalog ='));
	assert.ok(formJs.includes('let globalCommands ='));
	assert.ok(formJs.includes('refreshOpenTypeEditorModal'));

	// Navigator lazy skeleton + host search + 24px CSS/JS virtual-scroll alignment
	assert.ok(navViewTs.includes('this._treeProvider.getSourceCount('));
	assert.ok(navViewTs.includes('this._treeProvider.getGroupCount('));
	assert.ok(navViewTs.includes('this._treeProvider.getSubgroupCount('));
	assert.ok(navViewTs.includes('this._treeProvider.collectNavigatorSearchMatches('));

	assert.ok(/\.nav-row\s*\{[\s\S]*?height:\s*24px;/.test(navCss), 'Expected .nav-row height: 24px in metadata-navigator.css');
	assert.ok(navJs.includes('const ROW_HEIGHT = 24;'));
	assert.ok(navJs.includes('const OVERSCAN = 15;'));
	assert.ok(navJs.includes('const VIRTUAL_THRESHOLD = 100;'));

	// Execute metadata-navigator.js in VM with minimal DOM to verify windowed virtual rendering
	const postedMessages: unknown[] = [];
	const messageHandlers: Array<(ev: { data: unknown }) => void> = [];

	class MockClassList {
		private readonly set = new Set<string>();
		toggle(name: string, force?: boolean): boolean {
			const next = force !== undefined ? force : !this.set.has(name);
			if (next) {
				this.set.add(name);
			} else {
				this.set.delete(name);
			}
			return next;
		}
		add(...names: string[]): void {
			for (const n of names) {
				if (n) {
					this.set.add(n);
				}
			}
		}
		remove(...names: string[]): void {
			for (const n of names) {
				this.set.delete(n);
			}
		}
		contains(name: string): boolean {
			return this.set.has(name);
		}
		clear(): void {
			this.set.clear();
		}
		toString(): string {
			return Array.from(this.set).join(' ');
		}
	}

	interface MockEl {
		id: string;
		tagName: string;
		className: string;
		innerHTML: string;
		textContent: string;
		value: string;
		checked: boolean;
		scrollTop: number;
		clientHeight: number;
		readonly scrollHeight: number;
		dataset: Record<string, string>;
		style: Record<string, string>;
		attributes: Map<string, string>;
		classList: MockClassList;
		parentNode: MockEl | null;
		children: MockEl[];
		setAttribute: (k: string, v: string) => void;
		getAttribute: (k: string) => string | null;
		addEventListener: () => void;
		querySelectorAll: (selector: string) => MockEl[];
		querySelector: (selector: string) => MockEl | null;
		appendChild: (child: MockEl) => MockEl;
		replaceChildren: (...nodes: MockEl[]) => void;
		append: (...nodes: MockEl[]) => void;
		focus: () => void;
		select: () => void;
		contains: (target: unknown) => boolean;
		scrollIntoView: () => void;
		getBoundingClientRect: () => { left: number; top: number; width: number; height: number; bottom: number };
	}

	const matchesSimpleSelector = (node: MockEl, selector: string): boolean => {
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
	};

	const collectMatching = (root: MockEl, selector: string, out: MockEl[]): void => {
		for (const child of root.children) {
			if (matchesSimpleSelector(child, selector)) {
				out.push(child);
			}
			collectMatching(child, selector, out);
		}
	};

	const serializeMockNode = (node: MockEl): string => {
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
		const body = node.children.length > 0 ? node.children.map(serializeMockNode).join('') : node.textContent;
		return `${open}${body}</${node.tagName}>`;
	};

	const createMockEl = (id: string, tagName = 'div'): MockEl => {
		const attrs = new Map<string, string>();
		const classList = new MockClassList();

		const el: MockEl = {
			id,
			tagName,
			get className() {
				return classList.toString();
			},
			set className(val: string) {
				classList.clear();
				for (const part of String(val ?? '').trim().split(/\s+/)) {
					if (part) {
						classList.add(part);
					}
				}
			},
			get innerHTML() {
				return el.children.map(serializeMockNode).join('');
			},
			set innerHTML(_val: string) {
				throw new Error('innerHTML setter must not be used');
			},
			textContent: '',
			value: '',
			checked: false,
			scrollTop: 0,
			clientHeight: id === 'treeRoot' ? 240 : 0,
			get scrollHeight() {
				if (el.children.length > 0) {
					const h = parseInt(el.children[0].style.height || '0', 10);
					return h > 0 ? h : el.clientHeight;
				}
				return el.clientHeight;
			},
			dataset: {} as Record<string, string>,
			style: {} as Record<string, string>,
			attributes: attrs,
			classList,
			parentNode: null,
			children: [],
			setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
			getAttribute: (k: string) => attrs.get(k) ?? null,
			addEventListener: () => undefined,
			querySelectorAll: (selector: string) => {
				const out: MockEl[] = [];
				collectMatching(el, selector, out);
				return out;
			},
			querySelector: (selector: string) => {
				const out: MockEl[] = [];
				collectMatching(el, selector, out);
				return out[0] ?? null;
			},
			appendChild: (child: MockEl) => {
				child.parentNode = el;
				el.children.push(child);
				return child;
			},
			replaceChildren: (...nodes: MockEl[]) => {
				for (const ch of el.children) {
					ch.parentNode = null;
				}
				el.children = [];
				for (const n of nodes) {
					el.appendChild(n);
				}
			},
			append: (...nodes: MockEl[]) => {
				for (const n of nodes) {
					el.appendChild(n);
				}
			},
			focus: () => undefined,
			select: () => undefined,
			scrollIntoView: () => undefined,
			contains: (target: unknown) => target === el,
			getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 240, bottom: 240 }),
		};
		return el;
	};

	const elements = new Map<string, ReturnType<typeof createMockEl>>();
	const getEl = (id: string) => {
		let found = elements.get(id);
		if (!found) {
			found = createMockEl(id);
			elements.set(id, found);
		}
		return found;
	};
	const treeRoot = getEl('treeRoot');

	const sandbox = {
		acquireVsCodeApi: () => ({
			postMessage: (msg: unknown) => postedMessages.push(msg),
		}),
		document: {
			body: createMockEl('body'),
			activeElement: null,
			getElementById: (id: string) => getEl(id),
			createElement: (tag: string) => createMockEl('', tag),
			createElementNS: (_ns: string, tag: string) => createMockEl('', tag),
			addEventListener: () => undefined,
		},
		window: {
			innerWidth: 400,
			innerHeight: 600,
			addEventListener: (ev: string, fn: (e: { data: unknown }) => void) => {
				if (ev === 'message') {
					messageHandlers.push(fn);
				}
			},
			requestAnimationFrame: (cb: () => void) => {
				cb();
				return 1;
			},
		},
		setTimeout,
		clearTimeout,
	};

	vm.runInNewContext(navJs, sandbox);
	assert.deepEqual(JSON.parse(JSON.stringify(postedMessages[0])), { type: 'ready' });
	assert.equal(messageHandlers.length, 1);

	const nodes = Array.from({ length: 250 }, (_, i) => ({
		id: `row-${i}`,
		label: `Объект_${i}`,
		nodeKind: 'object',
		category: 'catalog',
		iconKey: 'catalog',
		hasChildren: false,
		expanded: false,
		childrenLoaded: true,
		contextTokens: [],
		quickActions: [],
	}));

	// Send initial 250-row state -> 2-layer CSSOM virtual window renders 25 rows (10 visible + 15 overscan)
	messageHandlers[0]({
		data: {
			type: 'state',
			nodes,
			expandedIds: [],
			totalObjects: 250,
		},
	});

	const canvasEl = treeRoot.children[0];
	assert.ok(canvasEl && canvasEl.classList.contains('nav-virtual-canvas') && canvasEl.classList.contains('is-virtual'));
	assert.equal(canvasEl.style.height, `${250 * 24}px`);
	const viewportEl = canvasEl.children[0];
	assert.ok(viewportEl && viewportEl.classList.contains('nav-virtual-viewport'));
	assert.equal(viewportEl.style.transform, 'translateY(0px)');

	const renderedRowsTop = viewportEl.querySelectorAll('.nav-row');
	assert.equal(renderedRowsTop.length, 25);
	assert.equal(renderedRowsTop.some((r) => r.getAttribute('data-id') === 'row-200'), false);
	assert.equal(viewportEl.innerHTML.includes('style='), false);

	// Reveal row-200 -> scrollTop jumps, transform shifts, and row-200 is mounted inside viewportEl
	messageHandlers[0]({
		data: {
			type: 'reveal',
			nodeId: 'row-200',
		},
	});
	assert.ok(treeRoot.scrollTop > 0);
	assert.ok(viewportEl.querySelectorAll('.nav-row').some((r) => r.getAttribute('data-id') === 'row-200'));
	assert.ok(viewportEl.style.transform.startsWith('translateY(') && viewportEl.style.transform !== 'translateY(0px)');
	assert.equal(viewportEl.innerHTML.includes('style='), false);

	// Gate 2 regression: scrollTop clamping when scrolled deep (72000) on 4000 rows and narrowed to 150 rows (> VIRTUAL_THRESHOLD)
	const makeNodes = (count: number) =>
		Array.from({ length: count }, (_, i) => ({
			id: `big-${i}`,
			label: `БольшойОбъект_${i}`,
			nodeKind: 'object',
			category: 'catalog',
			iconKey: 'catalog',
			hasChildren: false,
			expanded: false,
			childrenLoaded: true,
			contextTokens: [],
			quickActions: [],
		}));

	messageHandlers[0]({
		data: {
			type: 'state',
			nodes: makeNodes(4000),
			expandedIds: [],
			totalObjects: 4000,
		},
	});
	treeRoot.scrollTop = 72000;

	messageHandlers[0]({
		data: {
			type: 'state',
			nodes: makeNodes(150),
			expandedIds: [],
			totalObjects: 150,
		},
	});

	const maxExpectedScrollTop = 150 * 24 - treeRoot.clientHeight;
	assert.ok(
		treeRoot.scrollTop <= maxExpectedScrollTop,
		`Expected scrollTop (${treeRoot.scrollTop}) to be clamped <= ${maxExpectedScrollTop}`
	);
	assert.equal(canvasEl.style.height, `${150 * 24}px`);
	const clampedRows = viewportEl.querySelectorAll('.nav-row');
	assert.ok(clampedRows.length > 0, 'Expected .nav-row elements to be mounted instead of blank viewport');
	assert.ok(clampedRows.some((r) => r.getAttribute('data-id') === 'big-149'));
});
