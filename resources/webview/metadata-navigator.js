// 1C-AGY Studio — Webview-навигатор метаданных.
// Работает поверх MetadataTreeDataProvider через postMessage без дублирования парсинга.

(function () {
	'use strict';

	const vscode = acquireVsCodeApi();

	const DEFAULT_CATEGORY_CHIPS = [
		{ id: 'all', label: 'Все' },
		{ id: 'catalog', label: 'Справочники' },
		{ id: 'document', label: 'Документы' },
		{ id: 'register', label: 'Регистры' },
		{ id: 'reportProc', label: 'Отчёты и обработки' },
		{ id: 'common', label: 'Общие' },
		{ id: 'cfe', label: 'Расширения (CFE)' },
	];

	const SVG_NS = 'http://www.w3.org/2000/svg';

	// Словарь адаптивных векторных SVG-иконок для всех 23 iconKey навигатора (цвета через CSS-переменные темы).
	const ICONS = {
		catalog: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.6', fill: 'var(--nav-ico-catalog)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-catalog)', 'stroke-width': '1.3' }],
			['path', { d: 'M5 6h6M5 9h6M5 11.5h4', stroke: 'var(--nav-ico-catalog)', 'stroke-width': '1.3', 'stroke-linecap': 'round' }],
		] },
		document: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M3.5 2h6.2L13 5.3V14H3.5z', fill: 'var(--nav-ico-document)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-document)', 'stroke-width': '1.3', 'stroke-linejoin': 'round' }],
			['path', { d: 'M9.5 2v3.5H13M5.5 8h5M5.5 10.7h3.8', stroke: 'var(--nav-ico-document)', 'stroke-width': '1.2', 'stroke-linecap': 'round' }],
		] },
		register: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.5', fill: 'var(--nav-ico-register)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-register)', 'stroke-width': '1.3' }],
			['path', { d: 'M2 6.2h12M2 9.8h12M6.2 6.2v7.3', stroke: 'var(--nav-ico-register)', 'stroke-width': '1.15' }],
		] },
		report: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2.5', y: '2', width: '11', height: '12', rx: '1.5', fill: 'var(--nav-ico-report)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-report)', 'stroke-width': '1.3' }],
			['path', { d: 'M5.5 11V8M8 11V5.5M10.5 11V7', stroke: 'var(--nav-ico-report)', 'stroke-width': '1.5', 'stroke-linecap': 'round' }],
		] },
		dataProcessor: { viewBox: '0 0 16 16', shapes: [
			['circle', { cx: '8', cy: '8', r: '2.3', fill: 'var(--nav-ico-dataprocessor)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-dataprocessor)', 'stroke-width': '1.3' }],
			['path', { d: 'M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1', stroke: 'var(--nav-ico-dataprocessor)', 'stroke-width': '1.3', 'stroke-linecap': 'round' }],
		] },
		common: { viewBox: '0 0 16 16', shapes: [
			['circle', { cx: '5.2', cy: '5.5', r: '2.3', fill: 'var(--nav-ico-common)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-common)', 'stroke-width': '1.25' }],
			['circle', { cx: '10.8', cy: '5.5', r: '2.3', fill: 'var(--nav-ico-common)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-common)', 'stroke-width': '1.25' }],
			['circle', { cx: '8', cy: '10.8', r: '2.3', fill: 'var(--nav-ico-common)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-common)', 'stroke-width': '1.25' }],
		] },
		module: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.6', fill: 'var(--nav-ico-module)', 'fill-opacity': '0.15', stroke: 'var(--nav-ico-module)', 'stroke-width': '1.25' }],
			['path', { d: 'M6.2 5.6L4 8l2.2 2.4M9.8 5.6L12 8l-2.2 2.4M8.5 5.2l-1 5.6', stroke: 'var(--nav-ico-module)', 'stroke-width': '1.25', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }],
		] },
		form: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.5', fill: 'var(--nav-ico-form)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-form)', 'stroke-width': '1.3' }],
			['path', { d: 'M2 5.8h12M5.5 8.5h5M5.5 11h3.5', stroke: 'var(--nav-ico-form)', 'stroke-width': '1.2', 'stroke-linecap': 'round' }],
		] },
		command: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M9 1.8L3.8 8.7H8L7 14.2L12.2 7.3H8L9 1.8z', fill: 'var(--nav-ico-command)', 'fill-opacity': '0.25', stroke: 'var(--nav-ico-command)', 'stroke-width': '1.2', 'stroke-linejoin': 'round' }],
		] },
		template: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '12', height: '11', rx: '1.5', fill: 'var(--nav-ico-template)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-template)', 'stroke-width': '1.25' }],
			['path', { d: 'M2 6h12M6 6v7.5M10 6v7.5M2 9.8h12', stroke: 'var(--nav-ico-template)', 'stroke-width': '1.05' }],
		] },
		role: { viewBox: '0 0 16 16', shapes: [
			['circle', { cx: '8', cy: '5.3', r: '2.4', fill: 'var(--nav-ico-role)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-role)', 'stroke-width': '1.25' }],
			['path', { d: 'M3.2 13.5c.6-2.4 2.5-3.6 4.8-3.6s4.2 1.2 4.8 3.6', fill: 'var(--nav-ico-role)', 'fill-opacity': '0.15', stroke: 'var(--nav-ico-role)', 'stroke-width': '1.25', 'stroke-linecap': 'round' }],
		] },
		subsystem: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2', y: '2.5', width: '5', height: '4.2', rx: '1', fill: 'var(--nav-ico-subsystem)', 'fill-opacity': '0.22', stroke: 'var(--nav-ico-subsystem)', 'stroke-width': '1.2' }],
			['rect', { x: '9', y: '2.5', width: '5', height: '4.2', rx: '1', fill: 'var(--nav-ico-subsystem)', 'fill-opacity': '0.22', stroke: 'var(--nav-ico-subsystem)', 'stroke-width': '1.2' }],
			['rect', { x: '5.5', y: '9.5', width: '5', height: '4.2', rx: '1', fill: 'var(--nav-ico-subsystem)', 'fill-opacity': '0.22', stroke: 'var(--nav-ico-subsystem)', 'stroke-width': '1.2' }],
			['path', { d: 'M4.5 6.7v1.4h7V6.7M8 8.1v1.4', stroke: 'var(--nav-ico-subsystem)', 'stroke-width': '1.15', fill: 'none' }],
		] },
		cfe: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M8 1.8l5.2 3v6.4L8 14.2l-5.2-3V4.8z', fill: 'var(--nav-ico-cfe)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-cfe)', 'stroke-width': '1.25', 'stroke-linejoin': 'round' }],
			['path', { d: 'M6.2 10.2L8 5.4l1.8 4.8M6.8 8.9h2.4', stroke: 'var(--nav-ico-cfe)', 'stroke-width': '1.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }],
		] },
		locked: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '3.5', y: '7', width: '9', height: '6.5', rx: '1.3', fill: 'var(--nav-ico-locked)', 'fill-opacity': '0.22', stroke: 'var(--nav-ico-locked)', 'stroke-width': '1.25' }],
			['path', { d: 'M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7', stroke: 'var(--nav-ico-locked)', 'stroke-width': '1.25', fill: 'none' }],
		] },
		editable: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '3.5', y: '7', width: '9', height: '6.5', rx: '1.3', fill: 'var(--nav-ico-editable)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-editable)', 'stroke-width': '1.25' }],
			['path', { d: 'M5.5 7V5.2a2.5 2.5 0 0 1 4.6-1.3', stroke: 'var(--nav-ico-editable)', 'stroke-width': '1.25', 'stroke-linecap': 'round', fill: 'none' }],
		] },
		source: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M8 2l5.5 2.8v6.4L8 14l-5.5-2.8V4.8z', fill: 'var(--nav-ico-source)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-source)', 'stroke-width': '1.25', 'stroke-linejoin': 'round' }],
			['path', { d: 'M2.5 4.8L8 7.6l5.5-2.8M8 7.6V14', stroke: 'var(--nav-ico-source)', 'stroke-width': '1.15', fill: 'none' }],
		] },
		extension: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M3 4.5h4.2a1.4 1.4 0 0 1 2.8 0H13v3.8a1.4 1.4 0 0 0 0 2.6V13.5H3V4.5z', fill: 'var(--nav-ico-extension)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-extension)', 'stroke-width': '1.25', 'stroke-linejoin': 'round' }],
		] },
		external: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2.5', y: '3', width: '11', height: '10', rx: '1.6', fill: 'var(--nav-ico-external)', 'fill-opacity': '0.18', stroke: 'var(--nav-ico-external)', 'stroke-width': '1.25' }],
			['path', { d: 'M6.5 9.5l4-4M7.8 5.5h2.7v2.7', stroke: 'var(--nav-ico-external)', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' }],
		] },
		folder: { viewBox: '0 0 16 16', shapes: [
			['path', { d: 'M2 4.2c0-.7.5-1.2 1.2-1.2h3.2l1.3 1.4h5.1c.7 0 1.2.5 1.2 1.2v6.2c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2V4.2z', fill: 'var(--nav-ico-folder)', 'fill-opacity': '0.18', stroke: 'var(--nav-ico-folder)', 'stroke-width': '1.2' }],
		] },
		attribute: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '3', y: '4', width: '10', height: '8', rx: '1.5', fill: 'var(--nav-ico-attribute)', 'fill-opacity': '0.18', stroke: 'var(--nav-ico-attribute)', 'stroke-width': '1.25' }],
			['circle', { cx: '6', cy: '8', r: '1.2', fill: 'var(--nav-ico-attribute)' }],
			['path', { d: 'M8.5 8h2.8', stroke: 'var(--nav-ico-attribute)', 'stroke-width': '1.25', 'stroke-linecap': 'round' }],
		] },
		tabularSection: { viewBox: '0 0 16 16', shapes: [
			['rect', { x: '2.2', y: '2.8', width: '11.6', height: '10.4', rx: '1.4', fill: 'var(--nav-ico-tabular)', 'fill-opacity': '0.16', stroke: 'var(--nav-ico-tabular)', 'stroke-width': '1.25' }],
			['path', { d: 'M2.2 6.2h11.6M6.5 6.2v7M10.2 6.2v7', stroke: 'var(--nav-ico-tabular)', 'stroke-width': '1.1' }],
		] },
		error: { viewBox: '0 0 16 16', shapes: [
			['circle', { cx: '8', cy: '8', r: '5.8', fill: 'var(--nav-ico-error)', 'fill-opacity': '0.2', stroke: 'var(--nav-ico-error)', 'stroke-width': '1.3' }],
			['path', { d: 'M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6', stroke: 'var(--nav-ico-error)', 'stroke-width': '1.35', 'stroke-linecap': 'round' }],
		] },
		info: { viewBox: '0 0 16 16', shapes: [
			['circle', { cx: '8', cy: '8', r: '5.8', fill: 'var(--nav-ico-info)', 'fill-opacity': '0.18', stroke: 'var(--nav-ico-info)', 'stroke-width': '1.25' }],
			['path', { d: 'M8 7.3v3.8M8 4.8v.6', stroke: 'var(--nav-ico-info)', 'stroke-width': '1.4', 'stroke-linecap': 'round' }],
		] },
	};

	const QUICK_ACTION_ICONS = {
		form: { viewBox: '0 0 24 24', shapes: [['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }], ['path', { d: 'M3 9h18' }]] },
		module: { viewBox: '0 0 24 24', shapes: [['path', { d: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 5l-4 14' }]] },
		properties: { viewBox: '0 0 24 24', shapes: [['circle', { cx: '12', cy: '12', r: '3' }], ['path', { d: 'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1' }]] },
		add: { viewBox: '0 0 24 24', shapes: [['path', { d: 'M12 5v14M5 12h14' }]] },
		run: { viewBox: '0 0 24 24', shapes: [['polygon', { points: '6 4 20 12 6 20 6 4' }]] },
		copy: { viewBox: '0 0 24 24', shapes: [['rect', { x: '9', y: '9', width: '11', height: '11', rx: '2' }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]] },
		log: { viewBox: '0 0 24 24', shapes: [['path', { d: 'M4 6h16M4 12h16M4 18h10' }]] },
	};

	const CHEVRON_RIGHT = { viewBox: '0 0 16 16', shapes: [['path', { d: 'M5.7 13.7L5 13l5-5-5-5 .7-.7L11.4 8z' }]] };
	const CHEVRON_DOWN = { viewBox: '0 0 16 16', shapes: [['path', { d: 'M7.976 10.072l4.357-4.357.62.618L8.284 11h-.618L3 6.333l.619-.618 4.357 4.357z' }]] };

	function buildSvg(spec) {
		const createNs = typeof document.createElementNS === 'function'
			? (tag) => document.createElementNS(SVG_NS, tag)
			: (tag) => document.createElement(tag);
		const svg = createNs('svg');
		svg.setAttribute('viewBox', spec.viewBox);
		for (let i = 0; i < spec.shapes.length; i += 1) {
			const [tag, attrs] = spec.shapes[i];
			const el = createNs(tag);
			for (const [k, v] of Object.entries(attrs)) {
				el.setAttribute(k, v);
			}
			svg.appendChild(el);
		}
		return svg;
	}
	const ROW_HEIGHT = 24;
	const OVERSCAN = 15;
	const VIRTUAL_THRESHOLD = 100;

	const engineBadge = document.getElementById('engineBadge');
	const enginePopover = document.getElementById('enginePopover');
	const objectCountPill = document.getElementById('objectCountPill');
	const subsystemsBtn = document.getElementById('subsystemsBtn');
	const subsystemsCountBadge = document.getElementById('subsystemsCountBadge');
	const collapseAllBtn = document.getElementById('collapseAllBtn');
	const toggleModeBtn = document.getElementById('toggleModeBtn');
	const searchInput = document.getElementById('searchInput');
	const searchClearBtn = document.getElementById('searchClearBtn');
	const categoryChipsBar = document.getElementById('categoryChipsBar');
	const subsystemFilterStrip = document.getElementById('subsystemFilterStrip');
	const subsystemFilterCaption = document.getElementById('subsystemFilterCaption');
	const subsystemFilterClearBtn = document.getElementById('subsystemFilterClearBtn');
	const treeRoot = document.getElementById('treeRoot');
	const subsystemsDrawer = document.getElementById('subsystemsDrawer');
	const subsystemsCloseBtn = document.getElementById('subsystemsCloseBtn');
	const subsystemsSearchInput = document.getElementById('subsystemsSearchInput');
	const subsystemsSearchClear = document.getElementById('subsystemsSearchClear');
	const subsystemsTree = document.getElementById('subsystemsTree');
	const subsystemsIncludeNested = document.getElementById('subsystemsIncludeNested');
	const subsystemsIncludeParents = document.getElementById('subsystemsIncludeParents');
	const subsystemsApplyBtn = document.getElementById('subsystemsApplyBtn');
	const subsystemsResetBtn = document.getElementById('subsystemsResetBtn');
	const contextMenuEl = document.getElementById('contextMenu');

	const state = {
		nodes: [],
		expandedIds: new Set(),
		loadingIds: new Set(),
		selectedId: undefined,
		query: '',
		categoryChip: 'all',
		categoryChips: DEFAULT_CATEGORY_CHIPS,
		engineMeta: null,
		totalObjects: 0,
		subsystemFilterCaption: '',
		subsystemFilterCount: 0,
		subsystemFilterActive: false,
		isLoading: false,
		visibleRows: [],
		nodeIndex: new Map(),
		parentIndex: new Map(),
		renderWindow: { start: -1, end: -1, total: 0, virtual: false },
		subsystems: {
			open: false,
			nodes: [],
			checked: new Set(),
			collapsed: new Set(),
			query: '',
			includeNested: true,
			includeParents: false,
		},
		contextMenu: {
			open: false,
			nodeId: undefined,
			items: [],
			focusIndex: -1,
		},
	};

	let searchTimer = null;
	let scrollRaf = 0;
	let lastSentQuery = '';
	let virtualCanvasEl = null;
	let virtualViewportEl = null;

	function ensureVirtualLayers() {
		if (!treeRoot || typeof document.createElement !== 'function') {
			return null;
		}
		if (!virtualCanvasEl) {
			virtualCanvasEl = document.createElement('div');
			virtualCanvasEl.className = 'nav-virtual-canvas';
			virtualViewportEl = document.createElement('div');
			virtualViewportEl.className = 'nav-virtual-viewport';
			virtualCanvasEl.appendChild(virtualViewportEl);
		}
		if (virtualCanvasEl.parentNode !== treeRoot) {
			treeRoot.replaceChildren(virtualCanvasEl);
		}
		return { canvasEl: virtualCanvasEl, viewportEl: virtualViewportEl };
	}

	function parseTokens(tokens) {
		if (!tokens) {
			return new Set();
		}
		if (typeof tokens === 'string') {
			return new Set(tokens.trim().split(/\s+/).filter(Boolean));
		}
		const set = new Set();
		for (let i = 0; i < tokens.length; i += 1) {
			const parts = String(tokens[i]).trim().split(/\s+/);
			for (let j = 0; j < parts.length; j += 1) {
				if (parts[j]) {
					set.add(parts[j]);
				}
			}
		}
		return set;
	}

	function hasTokenPrefix(tokens, prefix) {
		for (const t of tokens) {
			if (t.startsWith(prefix)) {
				return true;
			}
		}
		return false;
	}

	function hasAnyObjectLike(tokens) {
		return (
			tokens.has('metadataObjectProperties') ||
			tokens.has('metadataObjectPropertiesSubsystem') ||
			tokens.has('metadataLeafFile')
		);
	}

	// Синхронно с buildNavigatorContextMenu в metadataNavigatorCore.ts
	const CONTEXT_MENU_RULES = [
		{ command: '1c-agy-tools.metadata.openForm', label: 'Открыть форму', group: '1_open@1', test: (t) => t.has('mdFormModule') },
		{ command: '1c-agy-tools.metadata.openTemplate', label: 'Открыть макет', group: '1_open@1', test: (t) => t.has('mdSpreadsheet') },
		{ command: '1c-agy-tools.metadata.openRoleRights', label: 'Редактор прав роли', group: '1_open@1', test: (t) => t.has('mdRoleRights') },
		{ command: '1c-agy-tools.metadata.openExternalConnectionModule', label: 'Открыть модуль внешнего соединения', group: '1_open@2', test: (t) => t.has('metadataSourceConfigLike') },
		{ command: '1c-agy-tools.metadata.openObjectModule', label: 'Открыть модуль объекта', group: '1_open@2', test: (t) => t.has('mdObjModule') },
		{ command: '1c-agy-tools.metadata.openRecordSetModule', label: 'Открыть модуль набора записей', group: '1_open@2', test: (t) => t.has('mdRecModule') },
		{ command: '1c-agy-tools.metadata.openValueManagerModule', label: 'Открыть модуль менеджера значения', group: '1_open@2', test: (t) => t.has('mdValModule') },
		{ command: '1c-agy-tools.metadata.openModule', label: 'Открыть модуль', group: '1_open@2', test: (t) => t.has('mdModule') },
		{ command: '1c-agy-tools.metadata.openApplicationModule', label: 'Открыть модуль приложения', group: '1_open@3', test: (t) => t.has('metadataSourceConfigLike') },
		{ command: '1c-agy-tools.metadata.openManagerModule', label: 'Открыть модуль менеджера', group: '1_open@3', test: (t) => t.has('mdMgrModule') },
		{ command: '1c-agy-tools.metadata.openSessionModule', label: 'Открыть модуль сеанса', group: '1_open@4', test: (t) => t.has('metadataSourceConfigLike') },
		{ command: '1c-agy-tools.metadata.openFormModule', label: 'Открыть модуль формы', group: '1_open@4', test: (t) => t.has('mdFormModule') },
		{ command: '1c-agy-tools.metadata.openDcs', label: 'Открыть схему компоновки', group: '1_open@5', test: (t) => t.has('mdDcs') },
		{ command: '1c-agy-tools.metadata.openCommandInterface', label: 'Командный интерфейс', group: '1_open@6', test: (t) => t.has('metadataObjectPropertiesSubsystem') },
		{ command: '1c-agy-tools.metadata.openPredefined', label: 'Предопределённые элементы', group: '1_open@7', test: (t) => t.has('mdHasPredefined') },
		{
			command: '1c-agy-tools.metadata.openSourceXml',
			label: 'Открыть XML',
			group: '2_reveal@1',
			test: (t) => t.has('metadataSourceConfigLike') || t.has('metadataSourceUnsupported') || hasAnyObjectLike(t) || t.has('metadataObjectForm'),
		},
		{ command: '1c-agy-tools.metadata.openFormContentXml', label: 'Открыть XML содержимого', group: '2_reveal@2', test: (t) => t.has('metadataObjectForm') || t.has('mdFormModule') },
		{ command: '1c-agy-tools.metadata.er.openForObject', label: 'Открыть ER-диаграмму объекта', group: '2_reveal@3', test: (t) => hasAnyObjectLike(t) },
		{
			command: '1c-agy-tools.metadata.addObject',
			label: 'Добавить объект',
			group: '3_create@1',
			test: (t) =>
				t.has('mdCanAdd') ||
				t.has('metadataSourceExternalArtifact'),
		},
		{ command: '1c-agy-tools.metadata.addChildNode', label: 'Добавить', group: '3_create@2', test: (t) => t.has('mdSectionAdd') || t.has('mdChildAdd') },
		{ command: '1c-agy-tools.metadata.addExternalReport', label: 'Создать внешний отчёт', group: '3_create@5', test: (t) => t.has('metadataSourceConfigLike') && t.has('mdMainSource') },
		{ command: '1c-agy-tools.metadata.addExternalProcessor', label: 'Создать внешнюю обработку', group: '3_create@6', test: (t) => t.has('metadataSourceConfigLike') && t.has('mdMainSource') },
		{ command: '1c-agy-tools.epf.addBspRegistration', label: 'Добавить регистрацию БСП', group: '3_create@8', test: (t) => t.has('metadataLeafFile') },
		{ command: '1c-agy-tools.cfe.borrowObject', label: 'Добавить объект в расширение', group: '3_create@9', test: (t) => t.has('metadataObjectProperties') && t.has('mdMainSource') },
		{ command: '1c-agy-tools.cfe.adoptObjectWithModules', label: 'Добавить объект с модулями в расширение (EDT)', group: '3_create@10', test: (t) => t.has('metadataObjectProperties') && t.has('mdMainSource') },
		{ command: '1c-agy-tools.metadata.renameChildNode', label: 'Переименовать', group: '5_edit@1', test: (t) => t.has('mdChildEdit') || t.has('metadataChildMutatable') },
		{ command: '1c-agy-tools.metadata.renameObject', label: 'Переименовать', group: '5_edit@1', test: (t) => hasAnyObjectLike(t) },
		{ command: '1c-agy-tools.metadata.setChildNodeType', label: 'Изменить тип', group: '5_edit@2', test: (t) => t.has('mdChildTyped') || t.has('metadataChildHasType') },
		{ command: '1c-agy-tools.metadata.duplicateChildNode', label: 'Дублировать', group: '5_edit@2', test: (t) => t.has('mdChildDuplicate') || t.has('metadataChildCanDuplicate') },
		{ command: '1c-agy-tools.metadata.duplicateObject', label: 'Дублировать', group: '5_edit@2', test: (t) => hasAnyObjectLike(t) },
		{ command: '1c-agy-tools.metadata.supportSetObjectMode', label: 'Режим поддержки', group: '5_support@1', test: (t) => t.has('mdSupportRule') },
		{ command: '1c-agy-tools.metadata.supportRemove', label: 'Снять с поддержки', group: '5_support@2', test: (t) => t.has('mdSupportRules') },
		{ command: '1c-agy-tools.metadata.copyObjectName', label: 'Копировать имя', group: '6_copy@1', test: (t) => hasAnyObjectLike(t) },
		{ command: '1c-agy-tools.metadata.copyError', label: 'Копировать текст ошибки', group: '6_copy@1', test: (t) => t.has('metadataError') || t.has('metadataNotice') },
		{ command: '1c-agy-tools.metadata.copyObjectPath', label: 'Копировать путь', group: '6_copy@2', test: (t) => hasAnyObjectLike(t) },
		{ command: '1c-agy-tools.metadata.registerEdtProject', label: 'Подключить к рабочей области 1С:EDT', group: '7_delete@0', test: (t) => t.has('metadataExtensionRoot') },
		{ command: '1c-agy-tools.metadata.deleteChildNode', label: 'Удалить', group: '7_delete@1', danger: true, test: (t) => t.has('mdChildEdit') || t.has('metadataChildMutatable') || t.has('mdChildDelete') },
		{ command: '1c-agy-tools.metadata.deleteObject', label: 'Удалить', group: '7_delete@1', danger: true, test: (t) => hasAnyObjectLike(t) },
		{ command: '1c-agy-tools.metadata.deleteExtension', label: 'Удалить', group: '7_delete@1', danger: true, test: (t) => t.has('metadataExtensionRoot') },
		{ command: '1c-agy-tools.metadata.showLog', label: 'Показать журнал', group: '7_log@1', test: (t) => t.has('metadataError') || t.has('metadataNotice') },
		{ command: '1c-agy-tools.metadata.filterBySubsystem', label: 'Фильтр по подсистеме', group: '8_filter@1', test: (t) => t.has('metadataObjectPropertiesSubsystem') },
		{ command: '1c-agy-tools.metadata.clearSubsystemFilter', label: 'Сбросить фильтр подсистемы', group: '8_filter@2', test: (_t, active) => active === true },
		{ command: '1c-agy-tools.metadata.validateDump', label: 'Проверить выгрузку', group: '9_check@1', test: (t) => t.has('metadataSourceConfigLike') },
		{
			command: '1c-agy-tools.metadata.openProperties',
			label: 'Свойства',
			group: '9_properties@1',
			test: (t) => t.has('metadataSourceConfigLike') || hasAnyObjectLike(t) || t.has('metadataChild') || hasTokenPrefix(t, 'metadataChild_'),
		},
	];

	function buildContextMenuItems(contextTokens, subsystemFilterActive) {
		const tokens = parseTokens(contextTokens);
		const items = [];
		const seen = new Set();
		for (let i = 0; i < CONTEXT_MENU_RULES.length; i += 1) {
			const rule = CONTEXT_MENU_RULES[i];
			if (!rule.test(tokens, subsystemFilterActive)) {
				continue;
			}
			if (seen.has(rule.command)) {
				continue;
			}
			seen.add(rule.command);
			items.push({
				command: rule.command,
				label: rule.label,
				group: rule.group,
				danger: Boolean(rule.danger),
			});
		}
		items.sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0));
		return items;
	}

	function applyAgyUiTheme(uiTheme) {
		if (!uiTheme) {
			return;
		}
		const style = uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
		const accent = uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
		document.body.dataset.agyStyle = style;
		document.body.dataset.agyAccent = accent;
		if (uiTheme.colorThemeKind) {
			document.body.dataset.agyColorKind = uiTheme.colorThemeKind;
		} else {
			delete document.body.dataset.agyColorKind;
		}
	}

	function renderEngineBadge() {
		if (!engineBadge || !enginePopover) {
			return;
		}
		const meta = state.engineMeta;
		if (!meta) {
			engineBadge.textContent = '⚡ Native EDT';
			engineBadge.classList.add('is-native');
			engineBadge.classList.remove('is-legacy');
			enginePopover.replaceChildren();
			return;
		}
		const isNative = meta.isNative !== false && meta.engine !== 'legacy-xml';
		engineBadge.textContent = meta.badgeText || (isNative ? '⚡ Native EDT' : 'Legacy XML');
		engineBadge.classList.toggle('is-native', isNative);
		engineBadge.classList.toggle('is-legacy', !isNative);

		const titleEl = document.createElement('div');
		titleEl.className = 'agy-engine-popover-title';
		const titleLabel = document.createElement('span');
		titleLabel.textContent = isNative ? 'Нативный движок 1C-AGY' : 'Совместимый движок XML';
		const titlePill = document.createElement('span');
		titlePill.className = 'agy-pill' + (isNative ? ' is-accent' : '');
		titlePill.textContent = isNative ? 'Без JRE' : 'Стандартный XML';
		titleEl.append(titleLabel, titlePill);

		const envRow = document.createElement('div');
		envRow.className = 'agy-engine-popover-row';
		const envKey = document.createElement('span');
		envKey.className = 'agy-engine-popover-key';
		envKey.textContent = 'Среда';
		const envVal = document.createElement('span');
		envVal.className = 'agy-engine-popover-val';
		envVal.textContent = meta.jreText || (isNative ? '100% нативный TypeScript' : 'Нативный TypeScript');
		envRow.append(envKey, envVal);

		const nodes = [titleEl, envRow];
		if (meta.parseMs !== undefined) {
			const msRow = document.createElement('div');
			msRow.className = 'agy-engine-popover-row';
			const msKey = document.createElement('span');
			msKey.className = 'agy-engine-popover-key';
			msKey.textContent = 'Чтение дерева';
			const msVal = document.createElement('span');
			msVal.className = 'agy-engine-popover-val';
			msVal.textContent = String(meta.parseMs) + ' мс';
			msRow.append(msKey, msVal);
			nodes.push(msRow);
		}
		if (Array.isArray(meta.details) && meta.details.length > 0) {
			const listEl = document.createElement('ul');
			listEl.className = 'agy-engine-popover-list';
			for (const detail of meta.details) {
				const li = document.createElement('li');
				li.textContent = String(detail);
				listEl.appendChild(li);
			}
			nodes.push(listEl);
		}
		enginePopover.replaceChildren(...nodes);
	}

	function formatObjectCount(count) {
		const n = Number(count) || 0;
		const mod10 = n % 10;
		const mod100 = n % 100;
		if (mod10 === 1 && mod100 !== 11) {
			return n + ' объект';
		}
		if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
			return n + ' объекта';
		}
		return n + ' объектов';
	}

	function renderHeader() {
		renderEngineBadge();
		if (objectCountPill) {
			objectCountPill.textContent = formatObjectCount(state.totalObjects);
			objectCountPill.title = 'Всего объектов в дереве: ' + String(state.totalObjects || 0);
		}
		if (subsystemsBtn) {
			subsystemsBtn.classList.toggle('is-active', Boolean(state.subsystemFilterActive || state.subsystems.open));
			subsystemsBtn.setAttribute('aria-expanded', state.subsystems.open ? 'true' : 'false');
			subsystemsBtn.classList.remove('hidden');
		}
		if (subsystemsCountBadge) {
			const c = Number(state.subsystemFilterCount) || 0;
			subsystemsCountBadge.textContent = String(c);
			subsystemsCountBadge.classList.toggle('hidden', !state.subsystemFilterActive || c <= 0);
		}
		if (subsystemFilterStrip && subsystemFilterCaption) {
			const active = Boolean(state.subsystemFilterActive);
			subsystemFilterStrip.classList.toggle('hidden', !active);
			subsystemFilterCaption.textContent = active
				? (state.subsystemFilterCaption || 'Фильтр по подсистемам активен')
				: '';
		}
	}

	function renderCategoryChips() {
		if (!categoryChipsBar) {
			return;
		}
		categoryChipsBar.classList.remove('hidden');
		const chips = Array.isArray(state.categoryChips) && state.categoryChips.length > 0
			? state.categoryChips
			: DEFAULT_CATEGORY_CHIPS;
		const nodes = chips.map((chip) => {
			const active = chip.id === state.categoryChip;
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'nav-chip' + (active ? ' is-active' : '');
			btn.setAttribute('data-chip', String(chip.id));
			btn.setAttribute('aria-pressed', active ? 'true' : 'false');
			btn.textContent = String(chip.label ?? '');
			return btn;
		});
		categoryChipsBar.replaceChildren(...nodes);
	}

	function nodeMatchesCategory(node, chipId, ancestorMatched) {
		if (!chipId || chipId === 'all') {
			return true;
		}
		if (ancestorMatched && (node.nodeKind === 'section' || node.nodeKind === 'childNode')) {
			return true;
		}
		const tokens = parseTokens(node.contextTokens);
		if (chipId === 'cfe') {
			if (node.category === 'cfe' || node.isAdopted === true || tokens.has('metadataExtensionRoot')) {
				return true;
			}
			return Array.isArray(node.children) && node.children.some((c) => nodeMatchesCategory(c, 'cfe', false));
		}
		if (node.category === chipId) {
			return true;
		}
		return Array.isArray(node.children) && node.children.some((c) => nodeMatchesCategory(c, chipId, false));
	}

	function indexNodes(nodes, parentId) {
		for (let i = 0; i < nodes.length; i += 1) {
			const node = nodes[i];
			state.nodeIndex.set(node.id, node);
			if (parentId !== undefined) {
				state.parentIndex.set(node.id, parentId);
			}
			if (Array.isArray(node.children) && node.children.length > 0) {
				indexNodes(node.children, node.id);
			}
		}
	}

	function findNodeById(id) {
		return id ? state.nodeIndex.get(id) : undefined;
	}

	function flattenVisibleNodes(nodes, depth, ancestorMatched, out) {
		for (let i = 0; i < nodes.length; i += 1) {
			const node = nodes[i];
			const selfMatched = ancestorMatched || node.category === state.categoryChip;
			if (!nodeMatchesCategory(node, state.categoryChip, ancestorMatched)) {
				continue;
			}
			out.push({ node, depth });
			const isExpanded = state.expandedIds.has(node.id);
			if (isExpanded && Array.isArray(node.children) && node.children.length > 0) {
				flattenVisibleNodes(node.children, depth + 1, selfMatched, out);
			}
		}
	}

	function createIndentGuides(depth) {
		if (depth <= 0) {
			return null;
		}
		const guides = document.createElement('span');
		guides.className = 'nav-indent-guides';
		guides.setAttribute('aria-hidden', 'true');
		for (let i = 0; i < depth; i += 1) {
			const g = document.createElement('span');
			g.className = 'nav-indent-guide';
			guides.appendChild(g);
		}
		return guides;
	}

	function createQuickActionIcon(iconKey) {
		return buildSvg(QUICK_ACTION_ICONS[iconKey] || QUICK_ACTION_ICONS.properties);
	}

	function renderRowElement(entry) {
		const node = entry.node;
		const depth = entry.depth;
		const isExpanded = state.expandedIds.has(node.id);
		const isLoading = state.loadingIds.has(node.id);
		const isSelected = state.selectedId === node.id;

		const row = document.createElement('div');
		row.className = 'nav-row' + (isSelected ? ' is-selected' : '');
		row.setAttribute('role', 'treeitem');
		row.setAttribute('data-id', String(node.id));
		row.setAttribute('aria-level', String(depth + 1));
		if (node.hasChildren) {
			row.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
		}
		row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
		if (node.tooltip) {
			row.title = String(node.tooltip);
		}

		const guides = createIndentGuides(depth);
		if (guides) {
			row.appendChild(guides);
		}

		if (!node.hasChildren) {
			const twistyEmpty = document.createElement('span');
			twistyEmpty.className = 'nav-twisty is-empty';
			twistyEmpty.setAttribute('aria-hidden', 'true');
			row.appendChild(twistyEmpty);
		} else if (isLoading) {
			const twistyLoading = document.createElement('button');
			twistyLoading.type = 'button';
			twistyLoading.className = 'nav-twisty is-loading';
			twistyLoading.setAttribute('data-twisty', String(node.id));
			twistyLoading.setAttribute('aria-label', 'Загрузка');
			twistyLoading.setAttribute('tabindex', '-1');
			row.appendChild(twistyLoading);
		} else {
			const twistyBtn = document.createElement('button');
			twistyBtn.type = 'button';
			twistyBtn.className = 'nav-twisty';
			twistyBtn.setAttribute('data-twisty', String(node.id));
			twistyBtn.setAttribute('aria-label', isExpanded ? 'Свернуть' : 'Развернуть');
			twistyBtn.setAttribute('tabindex', '-1');
			twistyBtn.appendChild(buildSvg(isExpanded ? CHEVRON_DOWN : CHEVRON_RIGHT));
			row.appendChild(twistyBtn);
		}

		const iconWrap = document.createElement('span');
		iconWrap.className = 'nav-node-icon';
		iconWrap.setAttribute('aria-hidden', 'true');
		iconWrap.appendChild(buildSvg(ICONS[node.iconKey] || ICONS.common));
		row.appendChild(iconWrap);

		const labelEl = document.createElement('span');
		labelEl.className = 'nav-row-label';
		labelEl.textContent = String(node.label ?? '');
		row.appendChild(labelEl);

		if (node.description) {
			const descEl = document.createElement('span');
			descEl.className = 'nav-row-desc';
			descEl.textContent = String(node.description);
			row.appendChild(descEl);
		}

		const badgeNodes = [];
		if (typeof node.count === 'number') {
			const countEl = document.createElement('span');
			countEl.className = 'nav-row-count';
			countEl.textContent = String(node.count);
			badgeNodes.push(countEl);
		}
		if (node.badge) {
			const badgeEl = document.createElement('span');
			badgeEl.className = 'nav-row-badge';
			badgeEl.textContent = String(node.badge);
			badgeNodes.push(badgeEl);
		}
		if (node.isAdopted) {
			const cfeEl = document.createElement('span');
			cfeEl.className = 'nav-state-ico';
			cfeEl.title = 'Заимствован в расширение (CFE)';
			cfeEl.appendChild(buildSvg(ICONS.cfe));
			badgeNodes.push(cfeEl);
		}
		if (node.support === 'locked') {
			const lockEl = document.createElement('span');
			lockEl.className = 'nav-state-ico';
			lockEl.title = 'На поддержке, изменение запрещено';
			lockEl.appendChild(buildSvg(ICONS.locked));
			badgeNodes.push(lockEl);
		} else if (node.support === 'editable') {
			const editEl = document.createElement('span');
			editEl.className = 'nav-state-ico';
			editEl.title = 'На поддержке, изменение разрешено';
			editEl.appendChild(buildSvg(ICONS.editable));
			badgeNodes.push(editEl);
		}
		if (badgeNodes.length > 0) {
			const badgesWrap = document.createElement('span');
			badgesWrap.className = 'nav-row-badges';
			badgesWrap.append(...badgeNodes);
			row.appendChild(badgesWrap);
		}

		if (Array.isArray(node.quickActions) && node.quickActions.length > 0) {
			const qaWrap = document.createElement('span');
			qaWrap.className = 'nav-quick-actions';
			for (let i = 0; i < node.quickActions.length; i += 1) {
				const qa = node.quickActions[i];
				const qaBtn = document.createElement('button');
				qaBtn.type = 'button';
				qaBtn.className = 'nav-qa-btn';
				qaBtn.setAttribute('data-qa-cmd', String(qa.command));
				qaBtn.setAttribute('data-qa-id', String(node.id));
				qaBtn.title = String(qa.label ?? '');
				qaBtn.setAttribute('tabindex', '-1');
				qaBtn.appendChild(createQuickActionIcon(qa.icon));
				const qaLabel = document.createElement('span');
				qaLabel.textContent = String(qa.label ?? '');
				qaBtn.appendChild(qaLabel);
				qaWrap.appendChild(qaBtn);
			}
			row.appendChild(qaWrap);
		}

		return row;
	}

	function renderVisibleSlice(forceRender) {
		if (!treeRoot) {
			return;
		}
		const visible = state.visibleRows;
		const total = visible.length;
		if (total === 0) {
			return;
		}
		const layers = ensureVirtualLayers();
		if (!layers) {
			return;
		}
		const canvasEl = layers.canvasEl;
		const viewportEl = layers.viewportEl;
		const viewportH = treeRoot.clientHeight || 0;
		const useVirtual = total > VIRTUAL_THRESHOLD && viewportH > 0;

		if (!useVirtual) {
			if (
				!forceRender &&
				!state.renderWindow.virtual &&
				state.renderWindow.total === total &&
				state.renderWindow.start === 0 &&
				state.renderWindow.end === total
			) {
				return;
			}
			state.renderWindow = { start: 0, end: total, total, virtual: false };
			canvasEl.classList.remove('is-virtual');
			canvasEl.style.height = '';
			viewportEl.style.transform = '';
			const rowNodes = [];
			for (let i = 0; i < total; i += 1) {
				rowNodes.push(renderRowElement(visible[i]));
			}
			viewportEl.replaceChildren(...rowNodes);
			return;
		}

		const totalHeight = total * ROW_HEIGHT;
		canvasEl.classList.add('is-virtual');
		canvasEl.style.height = String(totalHeight) + 'px';
		const scrollHeight = Math.max(totalHeight, treeRoot.scrollHeight || totalHeight);
		const maxScrollTop = Math.max(0, scrollHeight - viewportH);
		const rawScrollTop = treeRoot.scrollTop || 0;
		const effectiveScrollTop = Math.min(rawScrollTop, maxScrollTop);
		if (rawScrollTop > maxScrollTop) {
			treeRoot.scrollTop = effectiveScrollTop;
		}
		const scrollTop = Math.max(0, effectiveScrollTop - 3);
		const firstVisible = Math.floor(scrollTop / ROW_HEIGHT);
		const visibleCount = Math.ceil(viewportH / ROW_HEIGHT);
		const startIdx = Math.max(0, firstVisible - OVERSCAN);
		const endIdx = Math.min(total, firstVisible + visibleCount + OVERSCAN);

		if (
			!forceRender &&
			state.renderWindow.virtual &&
			state.renderWindow.total === total &&
			state.renderWindow.start === startIdx &&
			state.renderWindow.end === endIdx
		) {
			return;
		}

		state.renderWindow = { start: startIdx, end: endIdx, total, virtual: true };
		viewportEl.style.transform = 'translateY(' + String(startIdx * ROW_HEIGHT) + 'px)';
		const rowNodes = [];
		for (let i = startIdx; i < endIdx; i += 1) {
			rowNodes.push(renderRowElement(visible[i]));
		}
		viewportEl.replaceChildren(...rowNodes);
	}

	function renderTree() {
		if (!treeRoot) {
			return;
		}
		state.nodeIndex.clear();
		state.parentIndex.clear();
		indexNodes(state.nodes, undefined);

		const visible = [];
		flattenVisibleNodes(state.nodes, 0, false, visible);
		state.visibleRows = visible;

		if (visible.length === 0) {
			state.renderWindow = { start: -1, end: -1, total: 0, virtual: false };
			if (virtualCanvasEl) {
				virtualCanvasEl.style.height = '';
				virtualCanvasEl.classList.remove('is-virtual');
			}
			if (virtualViewportEl) {
				virtualViewportEl.style.transform = '';
				virtualViewportEl.replaceChildren();
			}
			const msg = state.query
				? 'Ничего не найдено: «' + state.query + '»'
				: state.isLoading
					? 'Загрузка метаданных проекта…'
					: state.categoryChip !== 'all'
						? 'В выбранной категории нет объектов'
						: 'Метаданные не загружены';
			const emptyEl = document.createElement('div');
			emptyEl.className = 'nav-empty-state';
			emptyEl.textContent = msg;
			treeRoot.replaceChildren(emptyEl);
			return;
		}

		ensureVirtualLayers();
		renderVisibleSlice(true);
	}

	function findVisibleRowIndex(nodeId) {
		for (let i = 0; i < state.visibleRows.length; i += 1) {
			if (state.visibleRows[i].node.id === nodeId) {
				return i;
			}
		}
		return -1;
	}

	function selectNode(nodeId, emitSelect, scrollIntoView) {
		if (!nodeId || !findNodeById(nodeId)) {
			return;
		}
		const changed = state.selectedId !== nodeId;
		state.selectedId = nodeId;
		const targetIdx = findVisibleRowIndex(nodeId);
		if (scrollIntoView && targetIdx >= 0 && treeRoot) {
			const viewportH = treeRoot.clientHeight || 0;
			if (viewportH > 0 && state.visibleRows.length > VIRTUAL_THRESHOLD) {
				const rowTop = 3 + targetIdx * ROW_HEIGHT;
				const rowBottom = rowTop + ROW_HEIGHT;
				const curTop = treeRoot.scrollTop || 0;
				const curBottom = curTop + viewportH;
				if (rowTop < curTop) {
					treeRoot.scrollTop = Math.max(0, rowTop - 3);
					renderVisibleSlice(true);
				} else if (rowBottom > curBottom) {
					treeRoot.scrollTop = Math.max(0, rowBottom - viewportH + 4);
					renderVisibleSlice(true);
				} else if (targetIdx < state.renderWindow.start || targetIdx >= state.renderWindow.end) {
					renderVisibleSlice(true);
				}
			}
		}
		const rows = treeRoot ? treeRoot.querySelectorAll('.nav-row') : [];
		for (let i = 0; i < rows.length; i += 1) {
			const row = rows[i];
			const active = row.getAttribute('data-id') === nodeId;
			row.classList.toggle('is-selected', active);
			row.setAttribute('aria-selected', active ? 'true' : 'false');
			if (active && scrollIntoView && typeof row.scrollIntoView === 'function') {
				row.scrollIntoView({ block: 'nearest' });
			}
		}
		if (emitSelect && changed) {
			vscode.postMessage({ type: 'select', id: nodeId });
		}
	}

	function expandNode(node, expanded) {
		if (!node || !node.hasChildren) {
			return;
		}
		if (expanded) {
			state.expandedIds.add(node.id);
			if (!node.childrenLoaded) {
				state.loadingIds.add(node.id);
			}
		} else {
			state.expandedIds.delete(node.id);
			state.loadingIds.delete(node.id);
		}
		renderTree();
		vscode.postMessage({ type: 'expand', id: node.id, expanded: Boolean(expanded) });
	}

	function toggleExpandNode(node) {
		if (!node || !node.hasChildren) {
			return;
		}
		expandNode(node, !state.expandedIds.has(node.id));
	}

	function activateNode(nodeId) {
		if (!nodeId) {
			return;
		}
		selectNode(nodeId, true, false);
		vscode.postMessage({ type: 'activate', id: nodeId });
	}

	// Subsystems Drawer
	function subsystemMatches(node, terms) {
		if (terms.length === 0) {
			return true;
		}
		const name = String(node.name || '').toLowerCase();
		return terms.every((t) => name.includes(t));
	}

	function subsystemSubtreeMatches(node, terms) {
		if (subsystemMatches(node, terms)) {
			return true;
		}
		return Array.isArray(node.children) && node.children.some((c) => subsystemSubtreeMatches(c, terms));
	}

	function appendSubsystemRowElements(out, node, depth, terms) {
		const children = Array.isArray(node.children)
			? node.children.filter((c) => subsystemSubtreeMatches(c, terms))
			: [];
		const hasChildren = children.length > 0;
		const isCollapsed = terms.length > 0 ? false : state.subsystems.collapsed.has(node.key);

		const row = document.createElement('div');
		row.className = 'nav-sub-row';

		const guides = createIndentGuides(depth);
		if (guides) {
			row.appendChild(guides);
		}

		if (hasChildren) {
			const twisty = document.createElement('button');
			twisty.type = 'button';
			twisty.className = 'nav-twisty';
			twisty.setAttribute('data-sub-twisty', String(node.key));
			twisty.setAttribute('aria-label', 'Развернуть');
			twisty.appendChild(buildSvg(isCollapsed ? CHEVRON_RIGHT : CHEVRON_DOWN));
			row.appendChild(twisty);
		} else {
			const emptyTwisty = document.createElement('span');
			emptyTwisty.className = 'nav-twisty is-empty';
			row.appendChild(emptyTwisty);
		}

		const box = document.createElement('input');
		box.type = 'checkbox';
		box.setAttribute('data-sub-key', String(node.key));
		box.checked = state.subsystems.checked.has(node.key);
		row.appendChild(box);

		const label = document.createElement('label');
		label.className = 'nav-sub-label';
		label.title = String(node.name ?? '');
		const icoSpan = document.createElement('span');
		icoSpan.className = 'nav-node-icon';
		icoSpan.appendChild(buildSvg(ICONS.subsystem));
		const nameSpan = document.createElement('span');
		nameSpan.textContent = String(node.name ?? '');
		label.append(icoSpan, nameSpan);
		row.appendChild(label);

		out.push(row);
		if (hasChildren && !isCollapsed) {
			for (let i = 0; i < children.length; i += 1) {
				appendSubsystemRowElements(out, children[i], depth + 1, terms);
			}
		}
	}

	function renderSubsystemsDrawer() {
		if (!subsystemsDrawer || !subsystemsTree) {
			return;
		}
		subsystemsDrawer.classList.toggle('hidden', !state.subsystems.open);
		renderHeader();
		if (!state.subsystems.open) {
			return;
		}
		const q = state.subsystems.query.trim().toLowerCase();
		const terms = q ? q.split(/\s+/).filter(Boolean) : [];
		const visible = state.subsystems.nodes.filter((n) => subsystemSubtreeMatches(n, terms));
		if (visible.length === 0) {
			const emptyEl = document.createElement('div');
			emptyEl.className = 'nav-empty-state';
			emptyEl.textContent = terms.length > 0 ? 'Подсистемы не найдены' : 'Подсистемы не найдены в проекте';
			subsystemsTree.replaceChildren(emptyEl);
			return;
		}
		const rowNodes = [];
		for (let i = 0; i < visible.length; i += 1) {
			appendSubsystemRowElements(rowNodes, visible[i], 0, terms);
		}
		subsystemsTree.replaceChildren(...rowNodes);
	}

	function openSubsystemsDrawer() {
		state.subsystems.open = true;
		renderSubsystemsDrawer();
		vscode.postMessage({ type: 'openSubsystems' });
		if (subsystemsSearchInput) {
			subsystemsSearchInput.focus();
		}
	}

	function closeSubsystemsDrawer() {
		if (!state.subsystems.open) {
			return;
		}
		state.subsystems.open = false;
		renderSubsystemsDrawer();
	}

	// Custom Context Menu
	function closeContextMenu() {
		if (!state.contextMenu.open || !contextMenuEl) {
			return;
		}
		state.contextMenu.open = false;
		state.contextMenu.nodeId = undefined;
		state.contextMenu.items = [];
		state.contextMenu.focusIndex = -1;
		contextMenuEl.classList.add('hidden');
		contextMenuEl.replaceChildren();
	}

	function openContextMenuForNode(nodeId, clientX, clientY) {
		const node = findNodeById(nodeId);
		if (!node || !contextMenuEl) {
			return;
		}
		selectNode(nodeId, true, false);
		const items = Array.isArray(node.contextMenu) && node.contextMenu.length > 0
			? node.contextMenu
			: buildContextMenuItems(node.contextTokens, state.subsystemFilterActive);
		if (items.length === 0) {
			closeContextMenu();
			return;
		}

		state.contextMenu.open = true;
		state.contextMenu.nodeId = nodeId;
		state.contextMenu.items = items;
		state.contextMenu.focusIndex = -1;

		const menuNodes = [];
		let lastMajorGroup = '';
		for (let i = 0; i < items.length; i += 1) {
			const item = items[i];
			const majorGroup = String(item.group || '').split('@')[0];
			if (i > 0 && majorGroup !== lastMajorGroup) {
				const sep = document.createElement('div');
				sep.className = 'nav-ctx-sep';
				sep.setAttribute('role', 'separator');
				menuNodes.push(sep);
			}
			lastMajorGroup = majorGroup;
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'nav-ctx-item' + (item.danger ? ' is-danger' : '');
			btn.setAttribute('role', 'menuitem');
			btn.setAttribute('data-ctx-index', String(i));
			const labelSpan = document.createElement('span');
			labelSpan.textContent = String(item.label ?? '');
			btn.appendChild(labelSpan);
			menuNodes.push(btn);
		}
		contextMenuEl.replaceChildren(...menuNodes);
		contextMenuEl.style.left = '0px';
		contextMenuEl.style.top = '0px';
		contextMenuEl.classList.remove('hidden');

		const rect = contextMenuEl.getBoundingClientRect();
		const pad = 6;
		const maxLeft = Math.max(pad, window.innerWidth - rect.width - pad);
		const maxTop = Math.max(pad, window.innerHeight - rect.height - pad);
		const left = Math.min(Math.max(pad, clientX), maxLeft);
		const top = Math.min(Math.max(pad, clientY), maxTop);
		contextMenuEl.style.left = String(left) + 'px';
		contextMenuEl.style.top = String(top) + 'px';
	}

	function emitSearchQuery(query) {
		state.query = query;
		if (searchClearBtn) {
			searchClearBtn.classList.toggle('hidden', query.length === 0);
		}
		clearTimeout(searchTimer);
		searchTimer = setTimeout(function () {
			if (state.query !== lastSentQuery) {
				if (treeRoot) {
					treeRoot.scrollTop = 0;
				}
				lastSentQuery = state.query;
			}
			vscode.postMessage({ type: 'search', query: state.query });
		}, 150);
	}

	function triggerRenameForNode(node) {
		if (!node) {
			return;
		}
		const tokens = parseTokens(node.contextTokens);
		if (tokens.has('mdChildEdit') || tokens.has('metadataChildMutatable')) {
			vscode.postMessage({ type: 'runCommand', command: '1c-agy-tools.metadata.renameChildNode', id: node.id });
			return;
		}
		if (hasAnyObjectLike(tokens)) {
			vscode.postMessage({ type: 'runCommand', command: '1c-agy-tools.metadata.renameObject', id: node.id });
		}
	}

	function triggerDeleteForNode(node) {
		if (!node) {
			return;
		}
		const tokens = parseTokens(node.contextTokens);
		if (tokens.has('mdChildEdit') || tokens.has('metadataChildMutatable') || tokens.has('mdChildDelete')) {
			vscode.postMessage({ type: 'runCommand', command: '1c-agy-tools.metadata.deleteChildNode', id: node.id });
			return;
		}
		if (hasAnyObjectLike(tokens)) {
			vscode.postMessage({ type: 'runCommand', command: '1c-agy-tools.metadata.deleteObject', id: node.id });
			return;
		}
		if (tokens.has('metadataExtensionRoot')) {
			vscode.postMessage({ type: 'runCommand', command: '1c-agy-tools.metadata.deleteExtension', id: node.id });
		}
	}

	// Event Bindings
	if (engineBadge && enginePopover) {
		engineBadge.addEventListener('click', function (ev) {
			ev.stopPropagation();
			enginePopover.classList.toggle('hidden');
		});
	}

	if (subsystemsBtn) {
		subsystemsBtn.addEventListener('click', function () {
			if (state.subsystems.open) {
				closeSubsystemsDrawer();
			} else {
				openSubsystemsDrawer();
			}
		});
	}

	if (subsystemsCloseBtn) {
		subsystemsCloseBtn.addEventListener('click', closeSubsystemsDrawer);
	}

	if (collapseAllBtn) {
		collapseAllBtn.addEventListener('click', function () {
			state.expandedIds.clear();
			state.loadingIds.clear();
			if (treeRoot) {
				treeRoot.scrollTop = 0;
			}
			renderTree();
			vscode.postMessage({ type: 'collapseAll' });
		});
	}

	if (toggleModeBtn) {
		toggleModeBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'toggleMode' });
		});
	}

	if (searchInput) {
		searchInput.addEventListener('input', function () {
			emitSearchQuery(searchInput.value);
		});
		searchInput.addEventListener('keydown', function (ev) {
			if (ev.key === 'Escape') {
				if (searchInput.value.length > 0) {
					ev.preventDefault();
					searchInput.value = '';
					clearTimeout(searchTimer);
					state.query = '';
					lastSentQuery = '';
					if (treeRoot) {
						treeRoot.scrollTop = 0;
					}
					if (searchClearBtn) {
						searchClearBtn.classList.add('hidden');
					}
					vscode.postMessage({ type: 'search', query: '' });
				} else if (treeRoot) {
					treeRoot.focus();
				}
			} else if (ev.key === 'ArrowDown' && state.visibleRows.length > 0) {
				ev.preventDefault();
				if (!state.selectedId) {
					selectNode(state.visibleRows[0].node.id, true, true);
				}
				if (treeRoot) {
					treeRoot.focus();
				}
			}
		});
	}

	if (searchClearBtn && searchInput) {
		searchClearBtn.addEventListener('click', function () {
			searchInput.value = '';
			clearTimeout(searchTimer);
			state.query = '';
			lastSentQuery = '';
			if (treeRoot) {
				treeRoot.scrollTop = 0;
			}
			searchClearBtn.classList.add('hidden');
			searchInput.focus();
			vscode.postMessage({ type: 'search', query: '' });
		});
	}

	if (categoryChipsBar) {
		categoryChipsBar.addEventListener('click', function (ev) {
			const btn = ev.target.closest('[data-chip]');
			if (!btn) {
				return;
			}
			const chip = btn.getAttribute('data-chip');
			if (!chip || chip === state.categoryChip) {
				return;
			}
			state.categoryChip = chip;
			if (treeRoot) {
				treeRoot.scrollTop = 0;
			}
			renderCategoryChips();
			renderTree();
			vscode.postMessage({ type: 'selectCategory', chip: chip });
		});
	}

	if (subsystemFilterClearBtn) {
		subsystemFilterClearBtn.addEventListener('click', function () {
			state.subsystems.checked.clear();
			vscode.postMessage({ type: 'clearSubsystemFilter' });
		});
	}

	if (treeRoot) {
		treeRoot.addEventListener('click', function (ev) {
			closeContextMenu();
			const qaBtn = ev.target.closest('[data-qa-cmd]');
			if (qaBtn) {
				ev.stopPropagation();
				const cmd = qaBtn.getAttribute('data-qa-cmd');
				const id = qaBtn.getAttribute('data-qa-id');
				if (cmd && id) {
					selectNode(id, true, false);
					vscode.postMessage({ type: 'runCommand', command: cmd, id: id });
				}
				return;
			}
			const twisty = ev.target.closest('[data-twisty]');
			if (twisty) {
				ev.stopPropagation();
				const id = twisty.getAttribute('data-twisty');
				const node = findNodeById(id);
				if (node) {
					toggleExpandNode(node);
				}
				return;
			}
			const row = ev.target.closest('.nav-row');
			if (row) {
				const id = row.getAttribute('data-id');
				const node = findNodeById(id);
				if (!node) {
					return;
				}
				selectNode(id, true, false);
				if (node.nodeKind === 'group' || node.nodeKind === 'subgroup' || node.nodeKind === 'source' || node.nodeKind === 'section') {
					if (node.hasChildren) {
						toggleExpandNode(node);
					}
				}
			}
		});

		treeRoot.addEventListener('dblclick', function (ev) {
			if (ev.target.closest('[data-qa-cmd]') || ev.target.closest('[data-twisty]')) {
				return;
			}
			const row = ev.target.closest('.nav-row');
			if (!row) {
				return;
			}
			const id = row.getAttribute('data-id');
			const node = findNodeById(id);
			if (!node) {
				return;
			}
			if (node.hasChildren && !node.defaultCommand) {
				toggleExpandNode(node);
			} else {
				activateNode(id);
			}
		});

		treeRoot.addEventListener('contextmenu', function (ev) {
			const row = ev.target.closest('.nav-row');
			if (!row) {
				return;
			}
			ev.preventDefault();
			ev.stopPropagation();
			const id = row.getAttribute('data-id');
			if (id) {
				openContextMenuForNode(id, ev.clientX, ev.clientY);
			}
		});

		treeRoot.addEventListener('scroll', function () {
			closeContextMenu();
			if (!state.visibleRows || state.visibleRows.length <= VIRTUAL_THRESHOLD) {
				return;
			}
			if (scrollRaf) {
				return;
			}
			const raf = typeof window.requestAnimationFrame === 'function'
				? window.requestAnimationFrame
				: function (cb) { return setTimeout(cb, 16); };
			let firedSync = false;
			scrollRaf = 1;
			const rafId = raf(function () {
				firedSync = true;
				scrollRaf = 0;
				renderVisibleSlice(false);
			});
			if (!firedSync) {
				scrollRaf = rafId || 1;
			}
		});

		treeRoot.addEventListener('keydown', function (ev) {
			if (state.visibleRows.length === 0) {
				return;
			}
			const currentIdx = state.visibleRows.findIndex((r) => r.node.id === state.selectedId);
			const selectedEntry = currentIdx >= 0 ? state.visibleRows[currentIdx] : undefined;

			if (ev.key === 'ArrowDown') {
				ev.preventDefault();
				const nextIdx = currentIdx < 0 ? 0 : Math.min(state.visibleRows.length - 1, currentIdx + 1);
				selectNode(state.visibleRows[nextIdx].node.id, true, true);
			} else if (ev.key === 'ArrowUp') {
				ev.preventDefault();
				const prevIdx = currentIdx < 0 ? 0 : Math.max(0, currentIdx - 1);
				selectNode(state.visibleRows[prevIdx].node.id, true, true);
			} else if (ev.key === 'ArrowRight' && selectedEntry) {
				ev.preventDefault();
				const node = selectedEntry.node;
				if (node.hasChildren) {
					if (!state.expandedIds.has(node.id)) {
						expandNode(node, true);
					} else if (currentIdx + 1 < state.visibleRows.length && state.visibleRows[currentIdx + 1].depth > selectedEntry.depth) {
						selectNode(state.visibleRows[currentIdx + 1].node.id, true, true);
					}
				}
			} else if (ev.key === 'ArrowLeft' && selectedEntry) {
				ev.preventDefault();
				const node = selectedEntry.node;
				if (node.hasChildren && state.expandedIds.has(node.id)) {
					expandNode(node, false);
				} else {
					const parentId = state.parentIndex.get(node.id);
					if (parentId) {
						selectNode(parentId, true, true);
					}
				}
			} else if (ev.key === 'Enter' && selectedEntry) {
				ev.preventDefault();
				const node = selectedEntry.node;
				if (node.hasChildren && !node.defaultCommand) {
					toggleExpandNode(node);
				} else {
					activateNode(node.id);
				}
			} else if (ev.key === 'F2' && selectedEntry) {
				ev.preventDefault();
				triggerRenameForNode(selectedEntry.node);
			} else if (ev.key === 'Delete' && selectedEntry) {
				ev.preventDefault();
				triggerDeleteForNode(selectedEntry.node);
			} else if ((ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) && selectedEntry) {
				ev.preventDefault();
				selectNode(selectedEntry.node.id, false, true);
				const rowEl = treeRoot.querySelector('.nav-row.is-selected');
				if (rowEl) {
					const rect = rowEl.getBoundingClientRect();
					openContextMenuForNode(selectedEntry.node.id, rect.left + 24, rect.bottom - 2);
				} else {
					const treeRect = typeof treeRoot.getBoundingClientRect === 'function'
						? treeRoot.getBoundingClientRect()
						: { left: 0, top: 0 };
					const relY = Math.max(0, 3 + currentIdx * ROW_HEIGHT - (treeRoot.scrollTop || 0));
					openContextMenuForNode(selectedEntry.node.id, treeRect.left + 24, treeRect.top + relY + ROW_HEIGHT - 2);
				}
			}
		});
	}

	if (contextMenuEl) {
		contextMenuEl.addEventListener('click', function (ev) {
			const btn = ev.target.closest('[data-ctx-index]');
			if (!btn) {
				return;
			}
			const idx = Number(btn.getAttribute('data-ctx-index'));
			const item = state.contextMenu.items[idx];
			const nodeId = state.contextMenu.nodeId;
			closeContextMenu();
			if (item && nodeId) {
				vscode.postMessage({ type: 'runCommand', command: item.command, id: nodeId });
			}
		});
	}

	// Subsystems Drawer Events
	if (subsystemsSearchInput) {
		subsystemsSearchInput.addEventListener('input', function () {
			state.subsystems.query = subsystemsSearchInput.value;
			if (subsystemsSearchClear) {
				subsystemsSearchClear.classList.toggle('hidden', state.subsystems.query.length === 0);
			}
			renderSubsystemsDrawer();
		});
	}

	if (subsystemsSearchClear && subsystemsSearchInput) {
		subsystemsSearchClear.addEventListener('click', function () {
			subsystemsSearchInput.value = '';
			state.subsystems.query = '';
			subsystemsSearchClear.classList.add('hidden');
			subsystemsSearchInput.focus();
			renderSubsystemsDrawer();
		});
	}

	if (subsystemsTree) {
		subsystemsTree.addEventListener('change', function (ev) {
			const box = ev.target.closest('input[data-sub-key]');
			if (!box) {
				return;
			}
			const key = box.getAttribute('data-sub-key');
			if (!key) {
				return;
			}
			if (box.checked) {
				state.subsystems.checked.add(key);
			} else {
				state.subsystems.checked.delete(key);
			}
		});

		subsystemsTree.addEventListener('click', function (ev) {
			const twisty = ev.target.closest('[data-sub-twisty]');
			if (twisty) {
				const key = twisty.getAttribute('data-sub-twisty');
				if (!key) {
					return;
				}
				if (state.subsystems.collapsed.has(key)) {
					state.subsystems.collapsed.delete(key);
				} else {
					state.subsystems.collapsed.add(key);
				}
				renderSubsystemsDrawer();
				return;
			}
			const label = ev.target.closest('.nav-sub-label');
			if (label) {
				const row = label.closest('.nav-sub-row');
				const box = row ? row.querySelector('input[data-sub-key]') : null;
				if (box) {
					box.checked = !box.checked;
					const key = box.getAttribute('data-sub-key');
					if (key) {
						if (box.checked) {
							state.subsystems.checked.add(key);
						} else {
							state.subsystems.checked.delete(key);
						}
					}
				}
			}
		});
	}

	if (subsystemsIncludeNested) {
		subsystemsIncludeNested.addEventListener('change', function () {
			state.subsystems.includeNested = Boolean(subsystemsIncludeNested.checked);
		});
	}

	if (subsystemsIncludeParents) {
		subsystemsIncludeParents.addEventListener('change', function () {
			state.subsystems.includeParents = Boolean(subsystemsIncludeParents.checked);
		});
	}

	if (subsystemsApplyBtn) {
		subsystemsApplyBtn.addEventListener('click', function () {
			vscode.postMessage({
				type: 'applySubsystemFilter',
				checked: Array.from(state.subsystems.checked),
				includeNested: state.subsystems.includeNested,
				includeParents: state.subsystems.includeParents,
			});
			closeSubsystemsDrawer();
		});
	}

	if (subsystemsResetBtn) {
		subsystemsResetBtn.addEventListener('click', function () {
			state.subsystems.checked.clear();
			renderSubsystemsDrawer();
			vscode.postMessage({ type: 'clearSubsystemFilter' });
			closeSubsystemsDrawer();
		});
	}

	// Global dismiss & shortcuts
	document.addEventListener('click', function (ev) {
		if (state.contextMenu.open && contextMenuEl && !contextMenuEl.contains(ev.target)) {
			closeContextMenu();
		}
		if (enginePopover && !enginePopover.classList.contains('hidden') && engineBadge && !engineBadge.contains(ev.target) && !enginePopover.contains(ev.target)) {
			enginePopover.classList.add('hidden');
		}
	});

	window.addEventListener('blur', closeContextMenu);
	window.addEventListener('resize', function () {
		if (state.visibleRows && state.visibleRows.length > VIRTUAL_THRESHOLD) {
			renderVisibleSlice(false);
		}
	});

	document.addEventListener('keydown', function (ev) {
		if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === 'f' || ev.key === 'F' || ev.key === 'а' || ev.key === 'А')) {
			ev.preventDefault();
			closeContextMenu();
			if (searchInput) {
				searchInput.focus();
				searchInput.select();
			}
			return;
		}
		if (ev.key === 'Escape') {
			if (state.contextMenu.open) {
				ev.preventDefault();
				closeContextMenu();
				return;
			}
			if (enginePopover && !enginePopover.classList.contains('hidden')) {
				ev.preventDefault();
				enginePopover.classList.add('hidden');
				return;
			}
			if (state.subsystems.open) {
				ev.preventDefault();
				closeSubsystemsDrawer();
				return;
			}
		}
		if (state.contextMenu.open && contextMenuEl) {
			const btns = contextMenuEl.querySelectorAll('.nav-ctx-item');
			if (btns.length === 0) {
				return;
			}
			if (ev.key === 'ArrowDown') {
				ev.preventDefault();
				state.contextMenu.focusIndex = (state.contextMenu.focusIndex + 1) % btns.length;
			} else if (ev.key === 'ArrowUp') {
				ev.preventDefault();
				state.contextMenu.focusIndex = (state.contextMenu.focusIndex - 1 + btns.length) % btns.length;
			} else if (ev.key === 'Enter' && state.contextMenu.focusIndex >= 0) {
				ev.preventDefault();
				btns[state.contextMenu.focusIndex].click();
				return;
			} else {
				return;
			}
			for (let i = 0; i < btns.length; i += 1) {
				btns[i].classList.toggle('is-focused', i === state.contextMenu.focusIndex);
			}
		}
	});

	function attachChildrenToNode(nodes, parentId, children) {
		for (let i = 0; i < nodes.length; i += 1) {
			const n = nodes[i];
			if (n.id === parentId) {
				n.children = children;
				n.childrenLoaded = true;
				n.hasChildren = children.length > 0;
				return true;
			}
			if (Array.isArray(n.children) && n.children.length > 0) {
				if (attachChildrenToNode(n.children, parentId, children)) {
					return true;
				}
			}
		}
		return false;
	}

	window.addEventListener('message', function (event) {
		const msg = event.data;
		if (!msg || typeof msg.type !== 'string') {
			return;
		}
		if (msg.type === 'state') {
			state.nodes = Array.isArray(msg.nodes) ? msg.nodes : [];
			state.expandedIds = new Set(Array.isArray(msg.expandedIds) ? msg.expandedIds : []);
			state.loadingIds.clear();
			state.selectedId = msg.selectedId;
			state.categoryChip = msg.categoryChip || 'all';
			if (Array.isArray(msg.categoryChips) && msg.categoryChips.length > 0) {
				state.categoryChips = msg.categoryChips;
			}
			state.engineMeta = msg.engineMeta || null;
			state.totalObjects = typeof msg.totalObjects === 'number' ? msg.totalObjects : 0;
			state.subsystemFilterCaption = msg.subsystemFilterCaption || '';
			state.subsystemFilterCount = typeof msg.subsystemFilterCount === 'number' ? msg.subsystemFilterCount : 0;
			state.subsystemFilterActive = Boolean(msg.subsystemFilterActive);
			state.isLoading = Boolean(msg.isLoading);
			if (msg.uiTheme) {
				applyAgyUiTheme(msg.uiTheme);
			}
			const prevQuery = state.query;
			const nextQuery = typeof msg.query === 'string' ? msg.query : '';
			state.query = nextQuery;
			lastSentQuery = nextQuery;
			if (treeRoot && nextQuery !== prevQuery) {
				treeRoot.scrollTop = 0;
			}
			if (searchInput && (document.activeElement !== searchInput || nextQuery === '')) {
				searchInput.value = nextQuery;
				if (searchClearBtn) {
					searchClearBtn.classList.toggle('hidden', nextQuery.length === 0);
				}
			}
			renderHeader();
			renderCategoryChips();
			renderTree();
			return;
		}
		if (msg.type === 'childrenLoaded') {
			state.loadingIds.delete(msg.parentId);
			attachChildrenToNode(state.nodes, msg.parentId, Array.isArray(msg.children) ? msg.children : []);
			state.expandedIds.add(msg.parentId);
			renderTree();
			return;
		}
		if (msg.type === 'reveal') {
			if (Array.isArray(msg.nodes)) {
				state.nodes = msg.nodes;
			}
			if (Array.isArray(msg.expandedIds)) {
				state.expandedIds = new Set(msg.expandedIds);
			}
			if (msg.categoryChip) {
				state.categoryChip = msg.categoryChip;
				renderCategoryChips();
			}
			state.loadingIds.clear();
			state.selectedId = msg.nodeId;
			renderTree();
			selectNode(msg.nodeId, false, true);
			return;
		}
		if (msg.type === 'subsystemsData') {
			state.subsystems.nodes = Array.isArray(msg.nodes) ? msg.nodes : [];
			state.subsystems.checked = new Set(Array.isArray(msg.checked) ? msg.checked : []);
			state.subsystems.includeNested = msg.options ? Boolean(msg.options.includeNested) : true;
			state.subsystems.includeParents = msg.options ? Boolean(msg.options.includeParents) : false;
			if (subsystemsIncludeNested) {
				subsystemsIncludeNested.checked = state.subsystems.includeNested;
			}
			if (subsystemsIncludeParents) {
				subsystemsIncludeParents.checked = state.subsystems.includeParents;
			}
			renderSubsystemsDrawer();
			return;
		}
		if (msg.type === 'agyThemeChanged') {
			applyAgyUiTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'focusSearch') {
			if (searchInput) {
				searchInput.focus();
				searchInput.select();
			}
		}
	});

	renderHeader();
	renderCategoryChips();
	vscode.postMessage({ type: 'ready' });
})();
