/* eslint-env browser */
(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const initData = window.__COMPARE_INITIAL_DATA__ || {};
	const ROW_HEIGHT = 24;
	const CODE_LINE_HEIGHT = 20;
	const OVERSCAN = 8;

	const MERGE_RULE_OPTIONS = [
		{ value: 'TAKE_MAIN', label: 'Взять из главного' },
		{ value: 'TAKE_OTHER', label: 'Взять из второго' },
		{ value: 'MERGE', label: 'Объединить' },
		{ value: 'MERGE_PREFER_MAIN', label: 'Объединить (приор. главного)' },
		{ value: 'MERGE_PREFER_OTHER', label: 'Объединить (приор. второго)' },
		{ value: 'CUSTOM_MERGE', label: 'Ручное объединение' },
		{ value: 'SKIP', label: 'Пропустить' },
		{ value: 'UNDECIDED', label: 'Не решено' },
	];

	const STATUS_LABELS = {
		IDENTICAL: 'Идентичен',
		MODIFIED: 'Изменён',
		ONLY_MAIN: 'Только в главном',
		ONLY_OTHER: 'Только во втором',
		ADDED_IN_OTHER: 'Добавлен во втором',
		DELETED_IN_OTHER: 'Удалён во втором',
		CONFLICT: 'Конфликт',
	};

	const BSL_KEYWORDS = new Set([
		'процедура', 'конецпроцедуры', 'функция', 'конецфункции', 'если', 'тогда',
		'иначеесли', 'иначе', 'конецесли', 'для', 'каждого', 'из', 'по', 'цикл',
		'пока', 'конеццикла', 'возврат', 'прервать', 'продолжить', 'попытка',
		'исключение', 'конецпопытки', 'вызватьисключение', 'перем', 'экспорт',
		'знач', 'новый', 'не', 'и', 'или', 'истина', 'ложь', 'неопределено',
		'null', 'асинх', 'ждать', 'перейти',
		'procedure', 'endprocedure', 'function', 'endfunction', 'if', 'then',
		'elsif', 'else', 'endif', 'for', 'each', 'in', 'to', 'do', 'while',
		'enddo', 'return', 'break', 'continue', 'try', 'except', 'endtry',
		'raise', 'var', 'export', 'val', 'new', 'not', 'and', 'or', 'true',
		'false', 'undefined', 'async', 'await', 'goto',
	]);

	const state = {
		uiTheme: initData.uiTheme || {},
		availableSources: Array.isArray(initData.availableSources) ? initData.availableSources : [],
		setupExpanded: true,
		preset: 'default',
		session: initData.session || null,
		filteredNodes: [],
		activeFilter: 'DIFFS_ONLY',
		extraFilter: '',
		subsystemFilter: '',
		supportFilter: '',
		searchQuery: '',
		selectedNodeId: '',
		detailCache: new Map(),
		activeSubtab: 'bsl',
		activeBslRelPath: '',
		activeHunks: [],
		activeHunkIndex: -1,
		layoutMode: 'horizontal',
		showAncestorPane: false,
		scrollSyncing: false,
		ribbonRafId: 0,
		autosaveTimerId: 0,
		running: false,
	};

	// DOM Elements
	const setupPanelEl = document.getElementById('setupPanel');
	const toggleSetupBtn = document.getElementById('toggleSetupBtn');
	const presetErp3WayBtn = document.getElementById('presetErp3WayBtn');
	const runCompareBtn = document.getElementById('runCompareBtn');
	const cancelCompareBtn = document.getElementById('cancelCompareBtn');
	const applyErpPresetBtn = document.getElementById('applyErpPresetBtn');
	const importSettingsBtn = document.getElementById('importSettingsBtn');
	const exportSettingsBtn = document.getElementById('exportSettingsBtn');
	const exportHtmlBtn = document.getElementById('exportHtmlBtn');
	const exportMdBtn = document.getElementById('exportMdBtn');
	const executeMergeBtn = document.getElementById('executeMergeBtn');

	const sessionModePillEl = document.getElementById('sessionModePill');
	const sessionStatsPillEl = document.getElementById('sessionStatsPill');
	const sessionSourcesSubtitleEl = document.getElementById('sessionSourcesSubtitle');

	const useAncestorChk = document.getElementById('useAncestorChk');
	const allowDeleteMainChk = document.getElementById('allowDeleteMainChk');
	const compareBslStructureChk = document.getElementById('compareBslStructureChk');
	const readOnlyChk = document.getElementById('readOnlyChk');
	const matchingStrategySelect = document.getElementById('matchingStrategySelect');
	const externalSettingsInput = document.getElementById('externalSettingsInput');
	const browseSettingsFileBtn = document.getElementById('browseSettingsFileBtn');
	const browseSettingsDirBtn = document.getElementById('browseSettingsDirBtn');
	const setupValidationMsgEl = document.getElementById('setupValidationMsg');
	const progressWrapEl = document.getElementById('progressWrap');
	const progressFillEl = document.getElementById('progressFill');
	const progressTextEl = document.getElementById('progressText');

	const sideInputs = {
		main: {
			card: document.querySelector('.cm-source-card[data-side="main"]'),
			kind: document.getElementById('mainKindSelect'),
			preset: document.getElementById('mainSourcePresetSelect'),
			target: document.getElementById('mainTargetInput'),
			browse: document.getElementById('mainBrowseBtn'),
			extraRow: document.getElementById('mainExtraRow'),
			gitRef: document.getElementById('mainGitRefInput'),
			ibUser: document.getElementById('mainIbUserInput'),
			extName: document.getElementById('mainExtNameInput'),
		},
		other: {
			card: document.querySelector('.cm-source-card[data-side="other"]'),
			kind: document.getElementById('otherKindSelect'),
			preset: document.getElementById('otherSourcePresetSelect'),
			target: document.getElementById('otherTargetInput'),
			browse: document.getElementById('otherBrowseBtn'),
			extraRow: document.getElementById('otherExtraRow'),
			gitRef: document.getElementById('otherGitRefInput'),
			ibUser: document.getElementById('otherIbUserInput'),
			extName: document.getElementById('otherExtNameInput'),
		},
		ancestor: {
			card: document.getElementById('ancestorCard'),
			kind: document.getElementById('ancestorKindSelect'),
			preset: document.getElementById('ancestorSourcePresetSelect'),
			target: document.getElementById('ancestorTargetInput'),
			browse: document.getElementById('ancestorBrowseBtn'),
			extraRow: document.getElementById('ancestorExtraRow'),
			gitRef: document.getElementById('ancestorGitRefInput'),
			ibUser: document.getElementById('ancestorIbUserInput'),
			extName: document.getElementById('ancestorExtNameInput'),
		},
	};

	const filterChipsEl = document.getElementById('filterChips');
	const extraFilterSelect = document.getElementById('extraFilterSelect');
	const subsystemFilterSelect = document.getElementById('subsystemFilterSelect');
	const supportFilterSelect = document.getElementById('supportFilterSelect');
	const searchInput = document.getElementById('searchInput');
	const reviewTrackerEl = document.getElementById('reviewTracker');
	const pairManualBtn = document.getElementById('pairManualBtn');
	const breakPairBtn = document.getElementById('breakPairBtn');

	const compareSplitEl = document.getElementById('compareSplit');
	const treePaneEl = document.getElementById('treePane');
	const splitResizerEl = document.getElementById('splitResizer');
	const treeViewportEl = document.getElementById('treeViewport');
	const treeSpacerEl = document.getElementById('treeSpacer');
	const treeRowsEl = document.getElementById('treeRows');
	const treeEmptyStateEl = document.getElementById('treeEmptyState');

	const viewerObjectTitleEl = document.getElementById('viewerObjectTitle');
	const bslFileSelect = document.getElementById('bslFileSelect');
	const bslSectionJump = document.getElementById('bslSectionJump');
	const showAncestorPaneChk = document.getElementById('showAncestorPaneChk');
	const prevHunkBtn = document.getElementById('prevHunkBtn');
	const nextHunkBtn = document.getElementById('nextHunkBtn');
	const openVscodeDiffBtn = document.getElementById('openVscodeDiffBtn');

	const bslViewContainerEl = document.getElementById('bslViewContainer');
	const ancestorDrawerEl = document.getElementById('ancestorDrawer');
	const ancestorCodeBodyEl = document.getElementById('ancestorCodeBody');
	const ancestorLineCountEl = document.getElementById('ancestorLineCount');
	const mainCodeScrollEl = document.getElementById('mainCodeScroll');
	const mainLineCountEl = document.getElementById('mainLineCount');
	const resultHighlightBackdropEl = document.getElementById('resultHighlightBackdrop');
	const resultCodeEditorEl = document.getElementById('resultCodeEditor');
	const resultLineCountEl = document.getElementById('resultLineCount');
	const resultDirtyBadgeEl = document.getElementById('resultDirtyBadge');
	const otherCodeScrollEl = document.getElementById('otherCodeScroll');
	const otherLineCountEl = document.getElementById('otherLineCount');
	const ribbonLeftSvgEl = document.getElementById('ribbonLeftSvg');
	const ribbonLeftActionsEl = document.getElementById('ribbonLeftActions');
	const ribbonRightSvgEl = document.getElementById('ribbonRightSvg');
	const ribbonRightActionsEl = document.getElementById('ribbonRightActions');
	const bslMinimapEl = document.getElementById('bslMinimap');

	const mdoTableContainerEl = document.getElementById('mdoTableContainer');
	const rightsTableContainerEl = document.getElementById('rightsTableContainer');
	const predefinedTableContainerEl = document.getElementById('predefinedTableContainer');
	const otherFilesContainerEl = document.getElementById('otherFilesContainer');

	const statusMessageEl = document.getElementById('statusMessage');
	const fastSkipStatsEl = document.getElementById('fastSkipStats');

	const correspondenceModalEl = document.getElementById('correspondenceModal');
	const closeCorrespondenceModalBtn = document.getElementById('closeCorrespondenceModalBtn');
	const cancelCorrespondenceBtn = document.getElementById('cancelCorrespondenceBtn');
	const confirmCorrespondenceBtn = document.getElementById('confirmCorrespondenceBtn');
	const corrMainSelect = document.getElementById('corrMainSelect');
	const corrOtherSelect = document.getElementById('corrOtherSelect');
	const corrAncestorWrap = document.getElementById('corrAncestorWrap');
	const corrAncestorSelect = document.getElementById('corrAncestorSelect');

	function clearElement(el) {
		while (el.firstChild) {
			el.removeChild(el.firstChild);
		}
	}

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined) {
			node.textContent = text;
		}
		return node;
	}

	function applyTheme(uiTheme) {
		if (!uiTheme || typeof uiTheme !== 'object') {
			return;
		}
		state.uiTheme = uiTheme;
		if (uiTheme.visualStyle) {
			document.body.setAttribute('data-agy-style', uiTheme.visualStyle);
		}
		if (uiTheme.accentTheme) {
			document.body.setAttribute('data-agy-accent', uiTheme.accentTheme);
		}
		if (uiTheme.colorThemeKind) {
			document.body.setAttribute('data-agy-color-kind', uiTheme.colorThemeKind);
		} else {
			document.body.removeAttribute('data-agy-color-kind');
		}
	}

	function normalizeSourceKey(value) {
		return String(value || '').trim().replace(/[\\/]+$/, '').toLowerCase();
	}

	function syncSourcePresetSelection(side) {
		const ui = sideInputs[side];
		if (!ui || !ui.preset) {
			return;
		}
		const targetKey = normalizeSourceKey(ui.target.value);
		const kind = ui.kind.value;
		if (!targetKey || (kind !== 'workspaceProject' && kind !== 'fileSystem')) {
			ui.preset.value = '';
			return;
		}
		const items = state.availableSources || [];
		let matchedIdx = -1;
		for (let i = 0; i < items.length; i += 1) {
			if (normalizeSourceKey(items[i].target) === targetKey && items[i].kind === kind) {
				matchedIdx = i;
				break;
			}
		}
		if (matchedIdx < 0) {
			for (let i = 0; i < items.length; i += 1) {
				if (normalizeSourceKey(items[i].target) === targetKey) {
					matchedIdx = i;
					break;
				}
			}
		}
		ui.preset.value = matchedIdx >= 0 ? String(matchedIdx) : '';
	}

	function populateSourcePresetSelect(side) {
		const ui = sideInputs[side];
		if (!ui || !ui.preset) {
			return;
		}
		const selectEl = ui.preset;
		clearElement(selectEl);

		const defaultOpt = el('option', '', 'Быстрый выбор конфигурации или CFE…');
		defaultOpt.value = '';
		selectEl.appendChild(defaultOpt);

		const items = state.availableSources || [];
		const wsGroup = document.createElement('optgroup');
		wsGroup.label = 'В окне';
		const diskGroup = document.createElement('optgroup');
		diskGroup.label = 'На диске (все проекты)';

		let wsCount = 0;
		let diskCount = 0;
		for (let i = 0; i < items.length; i += 1) {
			const item = items[i];
			const opt = el('option', '', item.label);
			opt.value = String(i);
			opt.title = item.target;
			if (item.group === 'workspace') {
				wsGroup.appendChild(opt);
				wsCount += 1;
			} else {
				diskGroup.appendChild(opt);
				diskCount += 1;
			}
		}

		if (wsCount > 0) {
			selectEl.appendChild(wsGroup);
		}
		if (diskCount > 0) {
			selectEl.appendChild(diskGroup);
		}
		syncSourcePresetSelection(side);
	}

	function populateAllSourcePresets() {
		populateSourcePresetSelect('main');
		populateSourcePresetSelect('other');
		populateSourcePresetSelect('ancestor');
	}

	function updateSideExtraVisibility(side) {
		const ui = sideInputs[side];
		const kind = ui.kind.value;
		const enabled = side !== 'ancestor' || useAncestorChk.checked;

		ui.kind.disabled = !enabled;
		if (ui.preset) {
			ui.preset.disabled = !enabled;
		}
		ui.target.disabled = !enabled;
		ui.browse.disabled = !enabled;
		ui.gitRef.disabled = !enabled;
		ui.ibUser.disabled = !enabled;
		ui.extName.disabled = !enabled;
		ui.card.classList.toggle('is-disabled', !enabled);

		const showGit = kind === 'gitRef';
		const showIb = kind === 'infobase';
		const showCfe = kind === 'configFile' || kind === 'infobase';

		ui.gitRef.classList.toggle('hidden', !showGit);
		ui.ibUser.classList.toggle('hidden', !showIb);
		ui.extName.classList.toggle('hidden', !showCfe);
		ui.extraRow.classList.toggle('hidden', !showGit && !showIb && !showCfe);
	}

	function readSideSpec(side) {
		const ui = sideInputs[side];
		const kind = ui.kind.value;
		const target = ui.target.value.trim();
		const spec = { kind, target };
		if (kind === 'gitRef' && ui.gitRef.value.trim()) {
			spec.gitRef = ui.gitRef.value.trim();
		}
		if (kind === 'infobase' && ui.ibUser.value.trim()) {
			spec.ibUser = ui.ibUser.value.trim();
		}
		if ((kind === 'configFile' || kind === 'infobase') && ui.extName.value.trim()) {
			spec.extensionName = ui.extName.value.trim();
		}
		return spec;
	}

	function applySourceToSide(side, src) {
		if (!src) {
			return;
		}
		const ui = sideInputs[side];
		if (src.kind) {
			ui.kind.value = src.kind;
		}
		if (src.target !== undefined) {
			ui.target.value = src.target;
		}
		if (src.gitRef !== undefined) {
			ui.gitRef.value = src.gitRef;
		}
		if (src.ibUser !== undefined) {
			ui.ibUser.value = src.ibUser;
		}
		updateSideExtraVisibility(side);
		syncSourcePresetSelection(side);
		validateSetup();
	}

	function applyOpenArgs(openArgs) {
		if (!openArgs) {
			return;
		}
		const is3Way = openArgs.mode === 'threeWay' || openArgs.preset === 'erpUpgrade3Way' || Boolean(openArgs.ancestor);
		useAncestorChk.checked = is3Way;
		if (openArgs.preset === 'erpUpgrade3Way') {
			state.preset = 'erpUpgrade3Way';
			matchingStrategySelect.value = 'UUID_THEN_NAME';
			compareBslStructureChk.checked = true;
		}
		if (openArgs.main) {
			applySourceToSide('main', openArgs.main);
		}
		if (openArgs.other) {
			applySourceToSide('other', openArgs.other);
		}
		if (openArgs.ancestor) {
			applySourceToSide('ancestor', openArgs.ancestor);
		}
		updateSideExtraVisibility('main');
		updateSideExtraVisibility('other');
		updateSideExtraVisibility('ancestor');
		validateSetup();
	}

	function validateSetup() {
		const errors = [];
		const mainTarget = sideInputs.main.target.value.trim();
		const otherTarget = sideInputs.other.target.value.trim();
		if (!mainTarget) {
			errors.push('укажите главный источник');
		}
		if (!otherTarget) {
			errors.push('укажите второй источник');
		}
		if (useAncestorChk.checked && !sideInputs.ancestor.target.value.trim()) {
			errors.push('укажите общего предка (или снимите флажок 3-Way)');
		}
		for (const side of ['main', 'other', 'ancestor']) {
			if (side === 'ancestor' && !useAncestorChk.checked) {
				continue;
			}
			const ui = sideInputs[side];
			if (ui.kind.value === 'infobase' && /DEMOAI27-STR/i.test(ui.target.value)) {
				errors.push('подключение к сервисной базе DEMOAI27-STR запрещено');
			}
		}

		if (errors.length > 0) {
			setupValidationMsgEl.textContent = 'Проверьте параметры: ' + errors.join('; ') + '.';
			setupValidationMsgEl.classList.remove('hidden');
			runCompareBtn.disabled = true;
			return false;
		}
		setupValidationMsgEl.classList.add('hidden');
		runCompareBtn.disabled = state.running;
		return true;
	}

	function setRunningState(running, message) {
		state.running = running;
		runCompareBtn.disabled = running;
		cancelCompareBtn.classList.toggle('hidden', !running);
		progressWrapEl.classList.toggle('hidden', !running);
		if (message) {
			progressTextEl.textContent = message;
			statusMessageEl.textContent = message;
		}
	}

	function setSetupExpanded(expanded) {
		state.setupExpanded = expanded;
		setupPanelEl.classList.toggle('hidden', !expanded);
		toggleSetupBtn.textContent = expanded ? 'Скрыть параметры' : 'Параметры сравнения';
		scheduleRibbonRedraw();
	}

	function matchesFilterClient(node, filter, mode) {
		switch (filter) {
			case 'ALL':
				return true;
			case 'DIFFS_ONLY':
				return node.status !== 'IDENTICAL';
			case 'TWICE_CHANGED':
				return node.twiceChanged;
			case 'CONFLICTING_CHANGES':
				return node.conflicting;
			case 'TWICE_CHANGED_SAME':
				return node.twiceChangedSame;
			case 'ONLY_OTHER_CHANGED':
				return node.status === 'MODIFIED' && !node.mainChanged && node.otherChanged;
			case 'ONLY_MAIN_CHANGED':
				return node.status === 'MODIFIED' && node.mainChanged && !node.otherChanged;
			case 'ONLY_MAIN':
				return node.status === 'ONLY_MAIN';
			case 'ONLY_OTHER':
				return node.status === 'ONLY_OTHER' || node.status === 'ADDED_IN_OTHER';
			case 'ADDED_IN_OTHER':
				return node.status === 'ADDED_IN_OTHER' || (mode === 'twoWay' && node.status === 'ONLY_OTHER');
			case 'DELETED_IN_OTHER':
				return node.status === 'DELETED_IN_OTHER' || (mode === 'twoWay' && node.status === 'ONLY_MAIN');
			case 'SUPPORTED_CHANGED':
				return node.status !== 'IDENTICAL' && (node.supportState !== 'custom' || (node.supportStateOther && node.supportStateOther !== 'custom'));
			case 'ORDER_CHANGED':
				return node.orderChanged;
			case 'BSL_ONLY':
				return node.status !== 'IDENTICAL' && node.hasBslDiff;
			case 'METADATA_ONLY':
				return node.status !== 'IDENTICAL' && node.hasMetadataDiff;
			default:
				return true;
		}
	}

	function applyClientFilters() {
		const session = state.session;
		if (!session) {
			state.filteredNodes = [];
			renderVirtualTree();
			return;
		}
		const activeFilter = state.extraFilter || state.activeFilter || 'DIFFS_ONLY';
		const q = state.searchQuery.trim().toLowerCase();
		const sub = state.subsystemFilter;
		const sup = state.supportFilter;

		state.filteredNodes = session.nodes.filter(function (node) {
			if (!matchesFilterClient(node, activeFilter, session.mode)) {
				return false;
			}
			if (sub && (!Array.isArray(node.subsystemIds) || node.subsystemIds.indexOf(sub) < 0)) {
				return false;
			}
			if (sup && node.supportState !== sup) {
				return false;
			}
			if (q) {
				const hay = (node.mdType + '.' + node.name + ' ' + (node.label || '') + ' ' + (node.otherName || '')).toLowerCase();
				if (hay.indexOf(q) < 0) {
					return false;
				}
			}
			return true;
		});

		renderVirtualTree();
	}

	function updateHeaderAndToolbar() {
		const session = state.session;
		const hasSession = Boolean(session);
		const isReadOnly = Boolean(session && session.options && session.options.readOnly);

		applyErpPresetBtn.disabled = !hasSession || isReadOnly;
		importSettingsBtn.disabled = !hasSession || isReadOnly;
		exportSettingsBtn.disabled = !hasSession;
		exportHtmlBtn.disabled = !hasSession;
		exportMdBtn.disabled = !hasSession;
		executeMergeBtn.disabled = !hasSession || isReadOnly;
		pairManualBtn.disabled = !hasSession || isReadOnly;

		if (!session) {
			sessionModePillEl.textContent = '2-Way';
			sessionStatsPillEl.classList.add('hidden');
			sessionSourcesSubtitleEl.textContent = 'Выберите источники сравнения или примените пресет ERP/КА';
			reviewTrackerEl.textContent = 'Проверено: 0 / 0';
			fastSkipStatsEl.textContent = 'Fast-Path Skip (SHA-1): —';
			return;
		}

		const is3Way = session.mode === 'threeWay';
		sessionModePillEl.textContent = is3Way ? '3-Way (ERP/КА)' : '2-Way';
		compareSplitEl.classList.toggle('is-two-way', !is3Way);

		const diffsTotal = Math.max(0, session.stats.total - session.stats.identical);
		sessionStatsPillEl.textContent = session.stats.total + ' объектов · ' + diffsTotal + ' отличий';
		sessionStatsPillEl.classList.remove('hidden');

		const mainLbl = (session.mainSource && session.mainSource.label) || 'Главный';
		const otherLbl = (session.otherSource && session.otherSource.label) || 'Второй';
		const ancLbl = session.ancestorSource && session.ancestorSource.label;
		sessionSourcesSubtitleEl.textContent = ancLbl
			? mainLbl + '  ⇄  ' + otherLbl + '  (предок: ' + ancLbl + ')'
			: mainLbl + '  ⇄  ' + otherLbl;

		reviewTrackerEl.textContent = 'Проверено: ' + session.stats.reviewed + ' / ' + diffsTotal;
		fastSkipStatsEl.textContent =
			'Fast-Path Skip (SHA-1): ' + session.stats.fastSkipped + ' из ' + session.stats.total +
			' · Время: ' + session.stats.durationMs + ' мс';

		const countBadges = filterChipsEl.querySelectorAll('.cm-chip-count');
		for (let i = 0; i < countBadges.length; i += 1) {
			const badge = countBadges[i];
			const fk = badge.getAttribute('data-count-for');
			badge.textContent = String((session.filterCounts && session.filterCounts[fk]) || 0);
		}

		// Подсистемы
		const prevSub = subsystemFilterSelect.value;
		clearElement(subsystemFilterSelect);
		subsystemFilterSelect.appendChild(el('option', '', 'Все подсистемы'));
		subsystemFilterSelect.firstChild.value = '';
		for (const s of session.subsystems || []) {
			const opt = el('option', '', s.title || s.name);
			opt.value = s.id;
			subsystemFilterSelect.appendChild(opt);
		}
		subsystemFilterSelect.value = prevSub;

		// Обновление состояния кнопки разрыва соответствия
		const selected = findNodeById(state.selectedNodeId);
		breakPairBtn.disabled = !selected || isReadOnly || !(selected.hasMain && selected.hasOther);
	}

	function findNodeById(nodeId) {
		if (!state.session || !nodeId) {
			return undefined;
		}
		return state.session.nodes.find(function (n) {
			return n.id === nodeId;
		});
	}

	function supportLabelText(supportState) {
		if (supportState === 'locked') {
			return '🔒 Замкнут';
		}
		if (supportState === 'editable') {
			return '🔓 Изменяем';
		}
		return '✦ Свой';
	}

	function statusBadgeClass(status) {
		if (status === 'CONFLICT') {
			return 'cm-status-badge is-conflict';
		}
		if (status === 'MODIFIED') {
			return 'cm-status-badge is-modified';
		}
		if (status === 'ADDED_IN_OTHER' || status === 'ONLY_OTHER') {
			return 'cm-status-badge is-added';
		}
		if (status === 'DELETED_IN_OTHER' || status === 'ONLY_MAIN') {
			return 'cm-status-badge is-deleted';
		}
		return 'cm-status-badge';
	}

	function buildTreeRowElement(node) {
		const row = el('div', 'cm-tree-row');
		if (node.id === state.selectedNodeId) {
			row.classList.add('is-selected');
		}
		row.setAttribute('data-node-id', node.id);

		// Col 1: quick check
		const cCheck = el('div', 'cm-col-check');
		const chk = document.createElement('input');
		chk.type = 'checkbox';
		chk.checked = Boolean(node.reviewed);
		chk.title = 'Отметить как проверенный';
		chk.addEventListener('click', function (ev) {
			ev.stopPropagation();
		});
		chk.addEventListener('change', function () {
			vscode.postMessage({ type: 'setReviewed', nodeId: node.id, reviewed: chk.checked });
		});
		cCheck.appendChild(chk);
		row.appendChild(cCheck);

		// Col 2: Object
		const cObj = el('div', 'cm-col-obj');
		cObj.appendChild(el('span', 'cm-obj-type', node.mdType));
		const nameText = node.otherName && node.otherName !== node.name
			? node.name + ' ↔ ' + node.otherName
			: node.name;
		const nameSpan = el('span', '', nameText);
		nameSpan.title = node.id + (node.twiceChanged ? ' · ⚡ Изменён дважды' : '');
		cObj.appendChild(nameSpan);
		if (node.twiceChanged) {
			cObj.appendChild(el('span', '', '⚡'));
		}
		row.appendChild(cObj);

		// Col 3: Support
		row.appendChild(el('div', 'cm-col-support', supportLabelText(node.supportState)));

		// Col 4: Status
		const cStatus = el('div', 'cm-col-status');
		cStatus.appendChild(el('span', statusBadgeClass(node.status), STATUS_LABELS[node.status] || node.status));
		row.appendChild(cStatus);

		// Col 5: Main
		row.appendChild(el('div', 'cm-col-side', node.hasMain ? (node.mainChanged ? 'Изменён' : 'Есть') : '—'));

		// Col 6: Other
		row.appendChild(el('div', 'cm-col-side', node.hasOther ? (node.otherChanged ? 'Изменён' : 'Есть') : '—'));

		// Col 7: Ancestor
		row.appendChild(el('div', 'cm-col-side cm-col-ancestor', node.hasAncestor ? 'Есть' : '—'));

		// Col 8: Merge rule select
		const cRule = el('div', 'cm-col-rule');
		const sel = el('select', 'cm-select cm-rule-select');
		const isReadOnly = Boolean(state.session && state.session.options && state.session.options.readOnly);
		sel.disabled = isReadOnly;
		for (const optDef of MERGE_RULE_OPTIONS) {
			const opt = el('option', '', optDef.label);
			opt.value = optDef.value;
			sel.appendChild(opt);
		}
		sel.value = node.mergeRule;
		sel.addEventListener('click', function (ev) {
			ev.stopPropagation();
		});
		sel.addEventListener('change', function () {
			vscode.postMessage({ type: 'setMergeRule', nodeId: node.id, rule: sel.value });
		});
		cRule.appendChild(sel);
		row.appendChild(cRule);

		// Col 9: Reviewed label
		row.appendChild(el('div', 'cm-col-reviewed', node.reviewed ? '✓ Да' : 'Нет'));

		row.addEventListener('click', function () {
			selectNode(node.id);
		});

		return row;
	}

	function renderVirtualTree() {
		const nodes = state.filteredNodes;
		treeEmptyStateEl.classList.toggle('hidden', nodes.length > 0);
		if (nodes.length === 0) {
			treeSpacerEl.style.height = '0px';
			clearElement(treeRowsEl);
			return;
		}

		const totalHeight = nodes.length * ROW_HEIGHT;
		treeSpacerEl.style.height = totalHeight + 'px';

		const viewportHeight = treeViewportEl.clientHeight || 260;
		const scrollTop = treeViewportEl.scrollTop;
		const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
		const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
		const endIdx = Math.min(nodes.length, startIdx + visibleCount);

		treeRowsEl.style.transform = 'translateY(' + (startIdx * ROW_HEIGHT) + 'px)';
		clearElement(treeRowsEl);

		const frag = document.createDocumentFragment();
		for (let i = startIdx; i < endIdx; i += 1) {
			frag.appendChild(buildTreeRowElement(nodes[i]));
		}
		treeRowsEl.appendChild(frag);
	}

	function selectNode(nodeId) {
		state.selectedNodeId = nodeId;
		state.activeHunkIndex = -1;
		renderVirtualTree();
		const node = findNodeById(nodeId);
		viewerObjectTitleEl.textContent = node ? node.mdType + '.' + node.name : 'Выберите объект';
		openVscodeDiffBtn.disabled = !node;
		breakPairBtn.disabled = !node || Boolean(state.session && state.session.options && state.session.options.readOnly) || !(node.hasMain && node.hasOther);

		const cached = state.detailCache.get(nodeId);
		if (cached) {
			renderNodeDetail(node, cached);
		} else if (node) {
			clearDetailViews('Загрузка детального сравнения…');
			vscode.postMessage({ type: 'expandNode', nodeId });
		}
	}

	function clearDetailViews(placeholder) {
		clearElement(mainCodeScrollEl);
		clearElement(otherCodeScrollEl);
		clearElement(ancestorCodeBodyEl);
		clearElement(resultHighlightBackdropEl);
		clearElement(bslMinimapEl);
		clearElement(ribbonLeftSvgEl);
		clearElement(ribbonLeftActionsEl);
		clearElement(ribbonRightSvgEl);
		clearElement(ribbonRightActionsEl);
		resultCodeEditorEl.value = placeholder || '';
		clearElement(mdoTableContainerEl);
		clearElement(rightsTableContainerEl);
		clearElement(predefinedTableContainerEl);
		clearElement(otherFilesContainerEl);
		prevHunkBtn.disabled = true;
		nextHunkBtn.disabled = true;
	}

	// Легковесная токенизация BSL через DOM <span> (без небезопасной вставки HTML-строк)
	function appendBslHighlightedText(container, lineText, inlineTokens) {
		if (Array.isArray(inlineTokens) && inlineTokens.length > 0) {
			for (const tok of inlineTokens) {
				if (tok.kind === 'added') {
					container.appendChild(el('span', 'cm-inline-add', tok.text));
				} else if (tok.kind === 'removed') {
					container.appendChild(el('span', 'cm-inline-del', tok.text));
				} else {
					appendBslTokensPlain(container, tok.text);
				}
			}
			return;
		}
		appendBslTokensPlain(container, lineText);
	}

	function appendBslTokensPlain(container, text) {
		if (!text) {
			return;
		}
		const trimmed = text.trimStart();
		if (trimmed.startsWith('//')) {
			container.appendChild(el('span', 'cm-tok-comment', text));
			return;
		}
		if (trimmed.startsWith('#') || trimmed.startsWith('&')) {
			container.appendChild(el('span', 'cm-tok-preproc', text));
			return;
		}

		const tokenRe = /("(?:""|[^"])*")|(\/\/.*$)|([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*)|(\b\d+(?:\.\d+)?\b)/g;
		let lastIdx = 0;
		let m;
		while ((m = tokenRe.exec(text)) !== null) {
			if (m.index > lastIdx) {
				container.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
			}
			if (m[1]) {
				container.appendChild(el('span', 'cm-tok-str', m[1]));
			} else if (m[2]) {
				container.appendChild(el('span', 'cm-tok-comment', m[2]));
			} else if (m[3]) {
				if (BSL_KEYWORDS.has(m[3].toLowerCase())) {
					container.appendChild(el('span', 'cm-tok-kw', m[3]));
				} else {
					container.appendChild(document.createTextNode(m[3]));
				}
			} else if (m[4]) {
				container.appendChild(el('span', 'cm-tok-num', m[4]));
			}
			lastIdx = m.index + m[0].length;
		}
		if (lastIdx < text.length) {
			container.appendChild(document.createTextNode(text.slice(lastIdx)));
		}
	}

	function buildHunkLineMaps(hunks) {
		const mainMap = new Map();
		const otherMap = new Map();
		const resultMap = new Map();
		for (let hi = 0; hi < hunks.length; hi += 1) {
			const h = hunks[hi];
			const inlineMainByLine = new Map();
			for (const il of h.inlineMain || []) {
				inlineMainByLine.set(il.lineOffset, il.oldTokens);
			}
			const inlineOtherByLine = new Map();
			for (const il of h.inlineOther || []) {
				inlineOtherByLine.set(il.lineOffset, il.newTokens);
			}
			for (let l = h.mainStart; l < h.mainEnd; l += 1) {
				mainMap.set(l, { hunkIndex: hi, kind: h.kind, inlineTokens: inlineMainByLine.get(l - h.mainStart) });
			}
			for (let l = h.otherStart; l < h.otherEnd; l += 1) {
				otherMap.set(l, { hunkIndex: hi, kind: h.kind, inlineTokens: inlineOtherByLine.get(l - h.otherStart) });
			}
			for (let l = h.curResultStart; l < h.curResultEnd; l += 1) {
				resultMap.set(l, { hunkIndex: hi, kind: h.kind });
			}
		}
		return { mainMap, otherMap, resultMap };
	}

	function renderReadonlyCodePane(paneEl, text, lineMap) {
		clearElement(paneEl);
		const lines = text ? text.split('\n') : [''];
		const frag = document.createDocumentFragment();
		for (let i = 0; i < lines.length; i += 1) {
			const info = lineMap ? lineMap.get(i) : undefined;
			const row = el('div', 'cm-code-line');
			if (info) {
				row.classList.add('is-hunk-' + info.kind);
				if (info.hunkIndex === state.activeHunkIndex) {
					row.classList.add('is-active-hunk');
				}
			}
			row.appendChild(el('span', 'cm-ln', String(i + 1)));
			const codeSpan = el('span', 'cm-code-text');
			appendBslHighlightedText(codeSpan, lines[i], info && info.inlineTokens);
			row.appendChild(codeSpan);
			frag.appendChild(row);
		}
		paneEl.appendChild(frag);
		return lines.length;
	}

	function renderResultBackdrop(text, resultMap) {
		clearElement(resultHighlightBackdropEl);
		const lines = text ? text.split('\n') : [''];
		const frag = document.createDocumentFragment();
		for (let i = 0; i < lines.length; i += 1) {
			const info = resultMap ? resultMap.get(i) : undefined;
			const row = el('div', 'cm-code-line');
			if (info) {
				row.classList.add('is-hunk-' + info.kind);
				if (info.hunkIndex === state.activeHunkIndex) {
					row.classList.add('is-active-hunk');
				}
			}
			row.appendChild(el('span', 'cm-ln', String(i + 1)));
			frag.appendChild(row);
		}
		resultHighlightBackdropEl.appendChild(frag);
		resultHighlightBackdropEl.scrollTop = resultCodeEditorEl.scrollTop;
		return lines.length;
	}

	function renderMinimap(totalLines, hunks) {
		clearElement(bslMinimapEl);
		if (!totalLines || !hunks || hunks.length === 0) {
			return;
		}
		const frag = document.createDocumentFragment();
		for (let i = 0; i < hunks.length; i += 1) {
			const h = hunks[i];
			const start = Math.max(0, h.curResultStart);
			const end = Math.max(start + 1, h.curResultEnd);
			const topPct = (start / totalLines) * 100;
			const heightPct = Math.max(1.2, ((end - start) / totalLines) * 100);
			const mark = el('div', 'cm-minimap-mark is-' + h.kind);
			mark.style.top = topPct.toFixed(2) + '%';
			mark.style.height = heightPct.toFixed(2) + '%';
			frag.appendChild(mark);
		}
		bslMinimapEl.appendChild(frag);
	}

	function createSvgPath(d, className) {
		const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		pathEl.setAttribute('d', d);
		pathEl.setAttribute('class', className);
		return pathEl;
	}

	function drawRibbonsNow() {
		state.ribbonRafId = 0;
		clearElement(ribbonLeftSvgEl);
		clearElement(ribbonLeftActionsEl);
		clearElement(ribbonRightSvgEl);
		clearElement(ribbonRightActionsEl);

		const hunks = state.activeHunks;
		if (!hunks || hunks.length === 0) {
			return;
		}

		const leftW = ribbonLeftSvgEl.clientWidth || 44;
		const leftH = ribbonLeftSvgEl.clientHeight || 300;
		const rightW = ribbonRightSvgEl.clientWidth || 44;
		const rightH = ribbonRightSvgEl.clientHeight || 300;

		const mainTop = mainCodeScrollEl.scrollTop;
		const resTop = resultCodeEditorEl.scrollTop;
		const otherTop = otherCodeScrollEl.scrollTop;

		const isReadOnly = Boolean(state.session && state.session.options && state.session.options.readOnly);

		for (let i = 0; i < hunks.length; i += 1) {
			const h = hunks[i];
			const cls = 'cm-ribbon-path is-' + h.kind;

			// Left: Main -> Result
			const mY1 = 4 + h.mainStart * CODE_LINE_HEIGHT - mainTop;
			const mY2 = 4 + Math.max(h.mainStart + 0.25, h.mainEnd) * CODE_LINE_HEIGHT - mainTop;
			const rY1 = 4 + h.curResultStart * CODE_LINE_HEIGHT - resTop;
			const rY2 = 4 + Math.max(h.curResultStart + 0.25, h.curResultEnd) * CODE_LINE_HEIGHT - resTop;

			if ((mY2 >= -20 || rY2 >= -20) && (mY1 <= leftH + 20 || rY1 <= leftH + 20)) {
				const cx = leftW * 0.5;
				const dLeft =
					'M 0 ' + mY1 +
					' C ' + cx + ' ' + mY1 + ', ' + cx + ' ' + rY1 + ', ' + leftW + ' ' + rY1 +
					' L ' + leftW + ' ' + rY2 +
					' C ' + cx + ' ' + rY2 + ', ' + cx + ' ' + mY2 + ', 0 ' + mY2 + ' Z';
				ribbonLeftSvgEl.appendChild(createSvgPath(dLeft, cls));

				if (!isReadOnly) {
					const midLeftY = Math.max(2, Math.min(leftH - 40, ((mY1 + rY1) * 0.5) - 9));
					const grpL = el('div', 'cm-hunk-btn-group');
					grpL.style.top = midLeftY + 'px';

					const takeMainBtn = el('button', 'cm-hunk-btn', '→');
					takeMainBtn.type = 'button';
					takeMainBtn.title = 'Принять блок из Главного в Результат';
					takeMainBtn.addEventListener('click', function () {
						applyHunkAction(i, 'takeMain');
					});
					grpL.appendChild(takeMainBtn);

					const resetBtn = el('button', 'cm-hunk-btn', '↺');
					resetBtn.type = 'button';
					resetBtn.title = 'Сбросить блок к автослиянию';
					resetBtn.addEventListener('click', function () {
						applyHunkAction(i, 'reset');
					});
					grpL.appendChild(resetBtn);

					ribbonLeftActionsEl.appendChild(grpL);
				}
			}

			// Right: Result <- Other
			const oY1 = 4 + h.otherStart * CODE_LINE_HEIGHT - otherTop;
			const oY2 = 4 + Math.max(h.otherStart + 0.25, h.otherEnd) * CODE_LINE_HEIGHT - otherTop;

			if ((rY2 >= -20 || oY2 >= -20) && (rY1 <= rightH + 20 || oY1 <= rightH + 20)) {
				const cxR = rightW * 0.5;
				const dRight =
					'M 0 ' + rY1 +
					' C ' + cxR + ' ' + rY1 + ', ' + cxR + ' ' + oY1 + ', ' + rightW + ' ' + oY1 +
					' L ' + rightW + ' ' + oY2 +
					' C ' + cxR + ' ' + oY2 + ', ' + cxR + ' ' + rY2 + ', 0 ' + rY2 + ' Z';
				ribbonRightSvgEl.appendChild(createSvgPath(dRight, cls));

				if (!isReadOnly) {
					const midRightY = Math.max(2, Math.min(rightH - 40, ((rY1 + oY1) * 0.5) - 9));
					const grpR = el('div', 'cm-hunk-btn-group');
					grpR.style.top = midRightY + 'px';

					const takeOtherBtn = el('button', 'cm-hunk-btn', '←');
					takeOtherBtn.type = 'button';
					takeOtherBtn.title = 'Принять блок из Второго в Результат';
					takeOtherBtn.addEventListener('click', function () {
						applyHunkAction(i, 'takeOther');
					});
					grpR.appendChild(takeOtherBtn);

					const mergeBothBtn = el('button', 'cm-hunk-btn', '⇄');
					mergeBothBtn.type = 'button';
					mergeBothBtn.title = 'Объединить оба блока (Главный + Второй)';
					mergeBothBtn.addEventListener('click', function () {
						applyHunkAction(i, 'mergeBoth');
					});
					grpR.appendChild(mergeBothBtn);

					ribbonRightActionsEl.appendChild(grpR);
				}
			}
		}
	}

	function scheduleRibbonRedraw() {
		if (state.ribbonRafId) {
			return;
		}
		state.ribbonRafId = window.requestAnimationFrame(drawRibbonsNow);
	}

	function applyHunkAction(hunkIdx, action) {
		const h = state.activeHunks[hunkIdx];
		if (!h || !state.selectedNodeId) {
			return;
		}
		let replacementLines = [];
		if (action === 'takeMain') {
			replacementLines = h.mainLines.slice();
		} else if (action === 'takeOther') {
			replacementLines = h.otherLines.slice();
		} else if (action === 'mergeBoth') {
			replacementLines = h.mainLines.concat(h.otherLines);
		} else {
			replacementLines = h.resultLines.slice();
		}

		const lines = resultCodeEditorEl.value.split('\n');
		const start = Math.max(0, Math.min(lines.length, h.curResultStart));
		const oldCount = Math.max(0, h.curResultEnd - start);
		const delta = replacementLines.length - oldCount;

		lines.splice(start, oldCount, ...replacementLines);
		h.curResultEnd = start + replacementLines.length;
		for (let j = hunkIdx + 1; j < state.activeHunks.length; j += 1) {
			state.activeHunks[j].curResultStart += delta;
			state.activeHunks[j].curResultEnd += delta;
		}

		const nextText = lines.join('\n');
		resultCodeEditorEl.value = nextText;
		resultDirtyBadgeEl.classList.remove('hidden');

		const maps = buildHunkLineMaps(state.activeHunks);
		const totalResLines = renderResultBackdrop(nextText, maps.resultMap);
		resultLineCountEl.textContent = totalResLines + ' стр.';
		renderMinimap(Math.max(totalResLines, 1), state.activeHunks);
		scheduleRibbonRedraw();

		saveCustomBslNow(state.selectedNodeId, state.activeBslRelPath, nextText);
	}

	function saveCustomBslNow(nodeId, fileRelPath, text) {
		if (!nodeId || !fileRelPath) {
			return;
		}
		const node = findNodeById(nodeId);
		if (node) {
			node.mergeRule = 'CUSTOM_MERGE';
			node.hasCustomMerge = true;
		}
		const detailEntry = state.detailCache.get(nodeId);
		if (detailEntry) {
			detailEntry.customMergedFiles = Object.assign({}, detailEntry.customMergedFiles || {}, { [fileRelPath]: text });
		}
		vscode.postMessage({
			type: 'saveCustomBsl',
			nodeId,
			fileRelPath,
			text,
		});
	}

	function renderActiveBslFile(node, entry) {
		const bslFiles = (entry && entry.detail && entry.detail.bslFiles) || [];
		clearElement(bslFileSelect);
		clearElement(bslSectionJump);

		if (bslFiles.length === 0) {
			bslFileSelect.classList.add('hidden');
			bslSectionJump.classList.add('hidden');
			state.activeBslRelPath = '';
			state.activeHunks = [];
			clearReadonlyBslMessage('У выбранного объекта нет изменений в BSL-модулях.');
			return;
		}

		bslFileSelect.classList.remove('hidden');
		for (const f of bslFiles) {
			const opt = el('option', '', f.relPath + (f.status !== 'IDENTICAL' ? ' (' + (STATUS_LABELS[f.status] || f.status) + ')' : ''));
			opt.value = f.relPath;
			bslFileSelect.appendChild(opt);
		}
		if (!state.activeBslRelPath || !bslFiles.some(function (f) { return f.relPath === state.activeBslRelPath; })) {
			const firstChanged = bslFiles.find(function (f) { return f.status !== 'IDENTICAL'; }) || bslFiles[0];
			state.activeBslRelPath = firstChanged.relPath;
		}
		bslFileSelect.value = state.activeBslRelPath;

		const bsl = bslFiles.find(function (f) { return f.relPath === state.activeBslRelPath; }) || bslFiles[0];
		const cmp = bsl.compare;

		// Секции для быстрого перехода
		const sections = cmp.sections || [];
		if (sections.length > 0) {
			bslSectionJump.classList.remove('hidden');
			const defOpt = el('option', '', 'Перейти к секции / процедуре…');
			defOpt.value = '';
			bslSectionJump.appendChild(defOpt);
			for (const sec of sections) {
				const sOpt = el('option', '', sec.name + (sec.status !== 'IDENTICAL' ? ' [' + (STATUS_LABELS[sec.status] || sec.status) + ']' : ''));
				sOpt.value = String(sec.mainStartLine || 0);
				bslSectionJump.appendChild(sOpt);
			}
		} else {
			bslSectionJump.classList.add('hidden');
		}

		state.activeHunks = (cmp.hunks || [])
			.filter(function (h) { return h.kind !== 'equal'; })
			.map(function (h) {
				return Object.assign({}, h, {
					curResultStart: h.resultStart,
					curResultEnd: h.resultEnd,
				});
			});

		const customFiles = (entry && entry.customMergedFiles) || {};
		const initialResult = customFiles[bsl.relPath] !== undefined
			? customFiles[bsl.relPath]
			: cmp.autoMergedText;
		const isCustom = customFiles[bsl.relPath] !== undefined || (node && node.mergeRule === 'CUSTOM_MERGE');
		resultDirtyBadgeEl.classList.toggle('hidden', !isCustom);

		const maps = buildHunkLineMaps(state.activeHunks);
		const mCount = renderReadonlyCodePane(mainCodeScrollEl, cmp.mainText, maps.mainMap);
		const oCount = renderReadonlyCodePane(otherCodeScrollEl, cmp.otherText, maps.otherMap);
		const aCount = renderReadonlyCodePane(ancestorCodeBodyEl, cmp.ancestorText || '', null);

		resultCodeEditorEl.value = initialResult || '';
		resultCodeEditorEl.readOnly = Boolean(state.session && state.session.options && state.session.options.readOnly);
		const rCount = renderResultBackdrop(resultCodeEditorEl.value, maps.resultMap);

		mainLineCountEl.textContent = mCount + ' стр.';
		otherLineCountEl.textContent = oCount + ' стр.';
		ancestorLineCountEl.textContent = aCount + ' стр.';
		resultLineCountEl.textContent = rCount + ' стр.';

		prevHunkBtn.disabled = state.activeHunks.length === 0;
		nextHunkBtn.disabled = state.activeHunks.length === 0;
		renderMinimap(Math.max(mCount, oCount, rCount, 1), state.activeHunks);
		scheduleRibbonRedraw();
	}

	function clearReadonlyBslMessage(text) {
		clearElement(mainCodeScrollEl);
		clearElement(otherCodeScrollEl);
		clearElement(ancestorCodeBodyEl);
		clearElement(resultHighlightBackdropEl);
		clearElement(bslMinimapEl);
		clearElement(ribbonLeftSvgEl);
		clearElement(ribbonLeftActionsEl);
		clearElement(ribbonRightSvgEl);
		clearElement(ribbonRightActionsEl);
		resultCodeEditorEl.value = text || '';
		prevHunkBtn.disabled = true;
		nextHunkBtn.disabled = true;
	}

	function buildTableRuleControls(nodeId, scope, itemId, currentRule, collectionKey) {
		const wrap = el('div', 'cm-row-arrow-btns');
		const isReadOnly = Boolean(state.session && state.session.options && state.session.options.readOnly);

		const leftArrow = el('button', 'cm-arrow-btn', '→');
		leftArrow.type = 'button';
		leftArrow.disabled = isReadOnly;
		leftArrow.title = 'Взять из главного';
		if (currentRule === 'TAKE_MAIN') {
			leftArrow.classList.add('is-active');
		}
		leftArrow.addEventListener('click', function () {
			vscode.postMessage({ type: 'setSubMergeRule', nodeId, scope, collectionKey, itemId, rule: 'TAKE_MAIN' });
		});

		const rightArrow = el('button', 'cm-arrow-btn', '←');
		rightArrow.type = 'button';
		rightArrow.disabled = isReadOnly;
		rightArrow.title = 'Взять из второго';
		if (currentRule === 'TAKE_OTHER') {
			rightArrow.classList.add('is-active');
		}
		rightArrow.addEventListener('click', function () {
			vscode.postMessage({ type: 'setSubMergeRule', nodeId, scope, collectionKey, itemId, rule: 'TAKE_OTHER' });
		});

		wrap.appendChild(leftArrow);
		wrap.appendChild(rightArrow);
		return wrap;
	}

	function renderMdoDiffTab(nodeId, detail) {
		clearElement(mdoTableContainerEl);
		const is3Way = state.session && state.session.mode === 'threeWay';
		const changedProps = (detail.properties || []).filter(function (p) { return p.changed; });
		const colls = detail.childCollections || [];

		if (changedProps.length === 0 && colls.length === 0) {
			mdoTableContainerEl.appendChild(el('div', 'cm-empty-state', 'Свойства и дочерние коллекции .mdo идентичны.'));
			return;
		}

		if (changedProps.length > 0) {
			mdoTableContainerEl.appendChild(el('h3', '', 'Свойства метаданных (.mdo)'));
			const tbl = el('table', 'cm-diff-table');
			const thead = document.createElement('thead');
			const hr = document.createElement('tr');
			hr.appendChild(el('th', '', 'Свойство'));
			hr.appendChild(el('th', '', 'Главный'));
			if (is3Way) {
				hr.appendChild(el('th', '', 'Предок'));
			}
			hr.appendChild(el('th', '', 'Второй'));
			hr.appendChild(el('th', '', 'Выбор (→ / ←)'));
			hr.appendChild(el('th', '', 'Правило'));
			thead.appendChild(hr);
			tbl.appendChild(thead);

			const tbody = document.createElement('tbody');
			for (const p of changedProps) {
				const tr = document.createElement('tr');
				if (p.conflicting) {
					tr.classList.add('is-conflict');
				} else if (p.changed) {
					tr.classList.add('is-changed');
				}
				tr.appendChild(el('td', '', p.label + ' (' + p.key + ')'));
				tr.appendChild(el('td', '', p.mainValue !== undefined ? p.mainValue : '—'));
				if (is3Way) {
					tr.appendChild(el('td', '', p.ancestorValue !== undefined ? p.ancestorValue : '—'));
				}
				tr.appendChild(el('td', '', p.otherValue !== undefined ? p.otherValue : '—'));
				const tdArrows = document.createElement('td');
				tdArrows.appendChild(buildTableRuleControls(nodeId, 'property', p.key, p.mergeRule));
				tr.appendChild(tdArrows);
				tr.appendChild(el('td', '', p.mergeRule));
				tbody.appendChild(tr);
			}
			tbl.appendChild(tbody);
			mdoTableContainerEl.appendChild(tbl);
		}

		for (const col of colls) {
			const changedItems = (col.items || []).filter(function (it) { return it.status !== 'IDENTICAL'; });
			if (changedItems.length === 0 && !col.orderChanged) {
				continue;
			}
			mdoTableContainerEl.appendChild(el('h3', '', col.label + (col.orderChanged ? ' (порядок изменён)' : '')));
			const tbl = el('table', 'cm-diff-table');
			const thead = document.createElement('thead');
			const hr = document.createElement('tr');
			hr.appendChild(el('th', '', 'Элемент'));
			hr.appendChild(el('th', '', 'Статус'));
			hr.appendChild(el('th', '', 'Выбор (→ / ←)'));
			hr.appendChild(el('th', '', 'Правило'));
			thead.appendChild(hr);
			tbl.appendChild(thead);

			const tbody = document.createElement('tbody');
			for (const it of changedItems) {
				const tr = document.createElement('tr');
				if (it.conflicting) {
					tr.classList.add('is-conflict');
				} else {
					tr.classList.add('is-changed');
				}
				tr.appendChild(el('td', '', it.name));
				tr.appendChild(el('td', '', STATUS_LABELS[it.status] || it.status));
				const tdArrows = document.createElement('td');
				tdArrows.appendChild(buildTableRuleControls(nodeId, 'childItem', it.id, it.mergeRule, col.collectionKey));
				tr.appendChild(tdArrows);
				tr.appendChild(el('td', '', it.mergeRule));
				tbody.appendChild(tr);
			}
			tbl.appendChild(tbody);
			mdoTableContainerEl.appendChild(tbl);
		}
	}

	function renderRightsDiffTab(nodeId, detail) {
		clearElement(rightsTableContainerEl);
		const rd = detail.rightsDiff;
		if (!rd || (!rd.hasChanges && rd.rows.length === 0 && rd.flags.length === 0)) {
			rightsTableContainerEl.appendChild(el('div', 'cm-empty-state', 'Нет изменений прав доступа (Rights.rights).'));
			return;
		}
		const is3Way = state.session && state.session.mode === 'threeWay';
		const changedFlags = (rd.flags || []).filter(function (f) { return f.changed; });
		if (changedFlags.length > 0) {
			rightsTableContainerEl.appendChild(el('h3', '', 'Флаги роли'));
			const tbl = el('table', 'cm-diff-table');
			const tbody = document.createElement('tbody');
			for (const f of changedFlags) {
				const tr = document.createElement('tr');
				tr.classList.add(f.conflicting ? 'is-conflict' : 'is-changed');
				tr.appendChild(el('td', '', f.label));
				tr.appendChild(el('td', '', String(f.mainValue ?? '—')));
				if (is3Way) {
					tr.appendChild(el('td', '', String(f.ancestorValue ?? '—')));
				}
				tr.appendChild(el('td', '', String(f.otherValue ?? '—')));
				const tdArrows = document.createElement('td');
				tdArrows.appendChild(buildTableRuleControls(nodeId, 'rightsFlag', f.key, f.mergeRule));
				tr.appendChild(tdArrows);
				tbody.appendChild(tr);
			}
			tbl.appendChild(tbody);
			rightsTableContainerEl.appendChild(tbl);
		}

		const rows = (rd.rows || []).filter(function (r) { return r.status !== 'IDENTICAL'; });
		if (rows.length > 0) {
			rightsTableContainerEl.appendChild(el('h3', '', 'Права на объекты (Rights.rights)'));
			const tbl = el('table', 'cm-diff-table');
			const thead = document.createElement('thead');
			const hr = document.createElement('tr');
			hr.appendChild(el('th', '', 'Объект'));
			hr.appendChild(el('th', '', 'Право'));
			hr.appendChild(el('th', '', 'Главный'));
			if (is3Way) {
				hr.appendChild(el('th', '', 'Предок'));
			}
			hr.appendChild(el('th', '', 'Второй'));
			hr.appendChild(el('th', '', 'Выбор (→ / ←)'));
			hr.appendChild(el('th', '', 'Правило'));
			thead.appendChild(hr);
			tbl.appendChild(thead);

			const tbody = document.createElement('tbody');
			for (const r of rows) {
				const tr = document.createElement('tr');
				tr.classList.add(r.conflicting ? 'is-conflict' : 'is-changed');
				tr.appendChild(el('td', '', r.objectName));
				tr.appendChild(el('td', '', r.rightName));
				tr.appendChild(el('td', '', (r.mainValue ? '✓' : '—') + (r.mainRls ? ' [RLS]' : '')));
				if (is3Way) {
					tr.appendChild(el('td', '', (r.ancestorValue ? '✓' : '—') + (r.ancestorRls ? ' [RLS]' : '')));
				}
				tr.appendChild(el('td', '', (r.otherValue ? '✓' : '—') + (r.otherRls ? ' [RLS]' : '')));
				const tdArrows = document.createElement('td');
				tdArrows.appendChild(buildTableRuleControls(nodeId, 'rightsRow', r.id, r.mergeRule));
				tr.appendChild(tdArrows);
				tr.appendChild(el('td', '', r.mergeRule));
				tbody.appendChild(tr);
			}
			tbl.appendChild(tbody);
			rightsTableContainerEl.appendChild(tbl);
		}
	}

	function renderPredefinedDiffTab(nodeId, detail) {
		clearElement(predefinedTableContainerEl);
		const pd = detail.predefinedDiff;
		const rows = (pd && pd.rows ? pd.rows : []).filter(function (r) { return r.status !== 'IDENTICAL'; });
		if (rows.length === 0) {
			predefinedTableContainerEl.appendChild(el('div', 'cm-empty-state', 'Предопределённые элементы (Predefined.xml) не изменились.'));
			return;
		}
		const is3Way = state.session && state.session.mode === 'threeWay';
		const tbl = el('table', 'cm-diff-table');
		const thead = document.createElement('thead');
		const hr = document.createElement('tr');
		hr.appendChild(el('th', '', 'Элемент'));
		hr.appendChild(el('th', '', 'Главный (Код / Наим.)'));
		if (is3Way) {
			hr.appendChild(el('th', '', 'Предок'));
		}
		hr.appendChild(el('th', '', 'Второй (Код / Наим.)'));
		hr.appendChild(el('th', '', 'Выбор (→ / ←)'));
		hr.appendChild(el('th', '', 'Правило'));
		thead.appendChild(hr);
		tbl.appendChild(thead);

		const tbody = document.createElement('tbody');
		for (const r of rows) {
			const tr = document.createElement('tr');
			tr.classList.add(r.conflicting ? 'is-conflict' : 'is-changed');
			tr.appendChild(el('td', '', r.path || r.name));
			tr.appendChild(el('td', '', [r.codeMain, r.descriptionMain].filter(Boolean).join(' · ') || '—'));
			if (is3Way) {
				tr.appendChild(el('td', '', [r.codeAncestor, r.descriptionAncestor].filter(Boolean).join(' · ') || '—'));
			}
			tr.appendChild(el('td', '', [r.codeOther, r.descriptionOther].filter(Boolean).join(' · ') || '—'));
			const tdArrows = document.createElement('td');
			tdArrows.appendChild(buildTableRuleControls(nodeId, 'predefinedRow', r.id, r.mergeRule));
			tr.appendChild(tdArrows);
			tr.appendChild(el('td', '', r.mergeRule));
			tbody.appendChild(tr);
		}
		tbl.appendChild(tbody);
		predefinedTableContainerEl.appendChild(tbl);
	}

	function renderOtherFilesTab(nodeId, detail) {
		clearElement(otherFilesContainerEl);
		const files = detail.otherFilesDiff || [];
		if (files.length === 0) {
			otherFilesContainerEl.appendChild(el('div', 'cm-empty-state', 'Прочие файлы объекта (формы, макеты, справка) идентичны.'));
			return;
		}
		const tbl = el('table', 'cm-diff-table');
		const thead = document.createElement('thead');
		const hr = document.createElement('tr');
		hr.appendChild(el('th', '', 'Файл'));
		hr.appendChild(el('th', '', 'Статус'));
		hr.appendChild(el('th', '', 'Сравнить'));
		thead.appendChild(hr);
		tbl.appendChild(thead);

		const tbody = document.createElement('tbody');
		for (const f of files) {
			const tr = document.createElement('tr');
			tr.classList.add(f.conflicting ? 'is-conflict' : 'is-changed');
			tr.appendChild(el('td', '', f.relPath));
			tr.appendChild(el('td', '', STATUS_LABELS[f.status] || f.status));
			const tdAction = document.createElement('td');
			const diffBtn = el('button', 'ghost-btn', 'VS Code Diff');
			diffBtn.type = 'button';
			diffBtn.addEventListener('click', function () {
				vscode.postMessage({ type: 'openVscodeDiff', nodeId, relPath: f.relPath });
			});
			tdAction.appendChild(diffBtn);
			tr.appendChild(tdAction);
			tbody.appendChild(tr);
		}
		tbl.appendChild(tbody);
		otherFilesContainerEl.appendChild(tbl);
	}

	function renderNodeDetail(node, entry) {
		if (!entry || !entry.detail) {
			return;
		}
		renderActiveBslFile(node, entry);
		renderMdoDiffTab(node ? node.id : entry.detail.nodeId, entry.detail);
		renderRightsDiffTab(node ? node.id : entry.detail.nodeId, entry.detail);
		renderPredefinedDiffTab(node ? node.id : entry.detail.nodeId, entry.detail);
		renderOtherFilesTab(node ? node.id : entry.detail.nodeId, entry.detail);
	}

	function switchSubtab(tabId) {
		state.activeSubtab = tabId;
		const tabs = document.querySelectorAll('.cm-subtab');
		for (let i = 0; i < tabs.length; i += 1) {
			tabs[i].classList.toggle('is-active', tabs[i].getAttribute('data-subtab') === tabId);
		}
		bslViewContainerEl.classList.toggle('hidden', tabId !== 'bsl');
		mdoTableContainerEl.classList.toggle('hidden', tabId !== 'mdo');
		rightsTableContainerEl.classList.toggle('hidden', tabId !== 'rights');
		predefinedTableContainerEl.classList.toggle('hidden', tabId !== 'predefined');
		otherFilesContainerEl.classList.toggle('hidden', tabId !== 'otherFiles');
		if (tabId === 'bsl') {
			scheduleRibbonRedraw();
		}
	}

	function switchLayout(layout) {
		state.layoutMode = layout;
		compareSplitEl.classList.remove('layout-horizontal', 'layout-vertical', 'layout-fullscreen');
		compareSplitEl.classList.add('layout-' + layout);
		treePaneEl.style.flexBasis = '';
		const btns = document.querySelectorAll('.cm-layout-btn');
		for (let i = 0; i < btns.length; i += 1) {
			btns[i].classList.toggle('is-active', btns[i].getAttribute('data-layout') === layout);
		}
		renderVirtualTree();
		scheduleRibbonRedraw();
	}

	function jumpToHunk(direction) {
		const hunks = state.activeHunks;
		if (!hunks || hunks.length === 0) {
			return;
		}
		let next = state.activeHunkIndex + direction;
		if (next < 0) {
			next = hunks.length - 1;
		} else if (next >= hunks.length) {
			next = 0;
		}
		state.activeHunkIndex = next;
		const h = hunks[next];
		const targetTop = Math.max(0, (h.curResultStart - 3) * CODE_LINE_HEIGHT);
		resultCodeEditorEl.scrollTop = targetTop;
		mainCodeScrollEl.scrollTop = Math.max(0, (h.mainStart - 3) * CODE_LINE_HEIGHT);
		otherCodeScrollEl.scrollTop = Math.max(0, (h.otherStart - 3) * CODE_LINE_HEIGHT);
		resultHighlightBackdropEl.scrollTop = targetTop;
		scheduleRibbonRedraw();
	}

	function syncScrollFrom(sourceEl) {
		if (state.scrollSyncing) {
			return;
		}
		state.scrollSyncing = true;
		const top = sourceEl.scrollTop;
		const left = sourceEl.scrollLeft;

		if (sourceEl !== mainCodeScrollEl) {
			mainCodeScrollEl.scrollTop = top;
			mainCodeScrollEl.scrollLeft = left;
		}
		if (sourceEl !== resultCodeEditorEl) {
			resultCodeEditorEl.scrollTop = top;
			resultCodeEditorEl.scrollLeft = left;
		}
		if (sourceEl !== otherCodeScrollEl) {
			otherCodeScrollEl.scrollTop = top;
			otherCodeScrollEl.scrollLeft = left;
		}
		resultHighlightBackdropEl.scrollTop = top;

		scheduleRibbonRedraw();
		window.requestAnimationFrame(function () {
			state.scrollSyncing = false;
		});
	}

	function openCorrespondenceModal() {
		if (!state.session) {
			return;
		}
		clearElement(corrMainSelect);
		clearElement(corrOtherSelect);
		clearElement(corrAncestorSelect);

		const mainCandidates = state.session.nodes.filter(function (n) { return n.hasMain; });
		const otherCandidates = state.session.nodes.filter(function (n) { return n.hasOther; });
		const ancCandidates = state.session.nodes.filter(function (n) { return n.hasAncestor; });

		for (const n of mainCandidates) {
			const opt = el('option', '', n.mdType + '.' + n.name + ' (' + (STATUS_LABELS[n.status] || n.status) + ')');
			opt.value = n.mdType + '.' + n.name;
			corrMainSelect.appendChild(opt);
		}
		for (const n of otherCandidates) {
			const otherKey = n.mdType + '.' + (n.otherName || n.name);
			const opt = el('option', '', otherKey + ' (' + (STATUS_LABELS[n.status] || n.status) + ')');
			opt.value = otherKey;
			corrOtherSelect.appendChild(opt);
		}
		const emptyAnc = el('option', '', '(не указывать)');
		emptyAnc.value = '';
		corrAncestorSelect.appendChild(emptyAnc);
		for (const n of ancCandidates) {
			const ancKey = n.mdType + '.' + (n.ancestorName || n.name);
			const opt = el('option', '', ancKey);
			opt.value = ancKey;
			corrAncestorSelect.appendChild(opt);
		}
		corrAncestorWrap.classList.toggle('hidden', state.session.mode !== 'threeWay');
		correspondenceModalEl.classList.remove('hidden');
	}

	function closeCorrespondenceModal() {
		correspondenceModalEl.classList.add('hidden');
	}

	// Event Wiring
	toggleSetupBtn.addEventListener('click', function () {
		setSetupExpanded(!state.setupExpanded);
	});

	presetErp3WayBtn.addEventListener('click', function () {
		state.preset = 'erpUpgrade3Way';
		useAncestorChk.checked = true;
		matchingStrategySelect.value = 'UUID_THEN_NAME';
		compareBslStructureChk.checked = true;
		updateSideExtraVisibility('ancestor');
		validateSetup();
		statusMessageEl.textContent = 'Применён пресет «Обновление конфигурации ERP/КА (3-Way)»';
	});

	useAncestorChk.addEventListener('change', function () {
		updateSideExtraVisibility('ancestor');
		validateSetup();
	});

	for (const side of ['main', 'other', 'ancestor']) {
		const ui = sideInputs[side];
		ui.kind.addEventListener('change', function () {
			updateSideExtraVisibility(side);
			syncSourcePresetSelection(side);
			validateSetup();
		});
		if (ui.preset) {
			ui.preset.addEventListener('change', function () {
				const rawIdx = ui.preset.value;
				if (!rawIdx) {
					return;
				}
				const idx = Number.parseInt(rawIdx, 10);
				const item = Number.isFinite(idx) ? (state.availableSources || [])[idx] : undefined;
				if (item) {
					applySourceToSide(side, { kind: item.kind, target: item.target, label: item.label });
				}
			});
		}
		ui.target.addEventListener('input', function () {
			syncSourcePresetSelection(side);
			validateSetup();
		});
		ui.browse.addEventListener('click', function () {
			vscode.postMessage({
				type: 'browseSource',
				side,
				kind: ui.kind.value,
				target: ui.target.value.trim(),
			});
		});
	}

	browseSettingsFileBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'browseSettingsPath', settingsKind: 'file' });
	});
	browseSettingsDirBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'browseSettingsPath', settingsKind: 'dir' });
	});

	runCompareBtn.addEventListener('click', function () {
		if (!validateSetup()) {
			return;
		}
		state.detailCache.clear();
		state.selectedNodeId = '';
		const useAnc = useAncestorChk.checked;
		const payload = {
			mode: useAnc ? 'threeWay' : 'twoWay',
			preset: useAnc && state.preset === 'erpUpgrade3Way' ? 'erpUpgrade3Way' : 'default',
			matchingStrategy: matchingStrategySelect.value,
			allowDeleteMainObjects: allowDeleteMainChk.checked,
			compareBslWithStructure: compareBslStructureChk.checked,
			readOnly: readOnlyChk.checked,
			main: readSideSpec('main'),
			other: readSideSpec('other'),
			...(useAnc ? { ancestor: readSideSpec('ancestor') } : {}),
			...(externalSettingsInput.value.trim() ? { externalSettingsPath: externalSettingsInput.value.trim() } : {}),
		};
		setRunningState(true, 'Запуск сравнения источников…');
		vscode.postMessage({ type: 'runCompare', payload });
	});

	cancelCompareBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'cancelCompare' });
	});

	applyErpPresetBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'applyErpPreset' });
	});
	importSettingsBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'importSettings', settingsKind: 'file' });
	});
	exportSettingsBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'exportSettings' });
	});
	exportHtmlBtn.addEventListener('click', function () {
		vscode.postMessage({
			type: 'exportReport',
			format: 'html',
			filter: state.extraFilter || state.activeFilter,
			search: state.searchQuery,
			subsystemId: state.subsystemFilter || undefined,
			supportState: state.supportFilter || undefined,
		});
	});
	exportMdBtn.addEventListener('click', function () {
		vscode.postMessage({
			type: 'exportReport',
			format: 'markdown',
			filter: state.extraFilter || state.activeFilter,
			search: state.searchQuery,
			subsystemId: state.subsystemFilter || undefined,
			supportState: state.supportFilter || undefined,
		});
	});
	executeMergeBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'executeMerge' });
	});

	// Filter Chips
	filterChipsEl.addEventListener('click', function (ev) {
		const btn = ev.target && ev.target.closest ? ev.target.closest('.cm-chip') : null;
		if (!btn) {
			return;
		}
		const filter = btn.getAttribute('data-filter');
		if (!filter) {
			return;
		}
		state.activeFilter = filter;
		state.extraFilter = '';
		extraFilterSelect.value = '';
		const allChips = filterChipsEl.querySelectorAll('.cm-chip');
		for (let i = 0; i < allChips.length; i += 1) {
			allChips[i].classList.toggle('is-active', allChips[i] === btn);
		}
		applyClientFilters();
	});

	extraFilterSelect.addEventListener('change', function () {
		state.extraFilter = extraFilterSelect.value;
		if (state.extraFilter) {
			const allChips = filterChipsEl.querySelectorAll('.cm-chip');
			for (let i = 0; i < allChips.length; i += 1) {
				allChips[i].classList.remove('is-active');
			}
		}
		applyClientFilters();
	});

	subsystemFilterSelect.addEventListener('change', function () {
		state.subsystemFilter = subsystemFilterSelect.value;
		applyClientFilters();
	});

	supportFilterSelect.addEventListener('change', function () {
		state.supportFilter = supportFilterSelect.value;
		applyClientFilters();
	});

	searchInput.addEventListener('input', function () {
		state.searchQuery = searchInput.value;
		applyClientFilters();
	});

	treeViewportEl.addEventListener('scroll', renderVirtualTree);
	window.addEventListener('resize', function () {
		renderVirtualTree();
		scheduleRibbonRedraw();
	});

	// Subtabs & Layout Switcher
	document.querySelector('.cm-viewer-subtabs').addEventListener('click', function (ev) {
		const btn = ev.target && ev.target.closest ? ev.target.closest('.cm-subtab') : null;
		if (btn) {
			switchSubtab(btn.getAttribute('data-subtab'));
		}
	});

	document.querySelector('.cm-layout-switcher').addEventListener('click', function (ev) {
		const btn = ev.target && ev.target.closest ? ev.target.closest('.cm-layout-btn') : null;
		if (btn) {
			switchLayout(btn.getAttribute('data-layout'));
		}
	});

	showAncestorPaneChk.addEventListener('change', function () {
		state.showAncestorPane = showAncestorPaneChk.checked;
		ancestorDrawerEl.classList.toggle('hidden', !state.showAncestorPane);
		scheduleRibbonRedraw();
	});

	bslFileSelect.addEventListener('change', function () {
		state.activeBslRelPath = bslFileSelect.value;
		state.activeHunkIndex = -1;
		const node = findNodeById(state.selectedNodeId);
		const entry = state.detailCache.get(state.selectedNodeId);
		if (entry) {
			renderActiveBslFile(node, entry);
		}
	});

	bslSectionJump.addEventListener('change', function () {
		const line = Number.parseInt(bslSectionJump.value, 10);
		if (Number.isFinite(line)) {
			const y = Math.max(0, (line - 2) * CODE_LINE_HEIGHT);
			mainCodeScrollEl.scrollTop = y;
			resultCodeEditorEl.scrollTop = y;
			otherCodeScrollEl.scrollTop = y;
			resultHighlightBackdropEl.scrollTop = y;
			scheduleRibbonRedraw();
		}
	});

	prevHunkBtn.addEventListener('click', function () {
		jumpToHunk(-1);
	});
	nextHunkBtn.addEventListener('click', function () {
		jumpToHunk(1);
	});
	openVscodeDiffBtn.addEventListener('click', function () {
		if (!state.selectedNodeId) {
			return;
		}
		vscode.postMessage({
			type: 'openVscodeDiff',
			nodeId: state.selectedNodeId,
			relPath: state.activeSubtab === 'bsl' ? state.activeBslRelPath : undefined,
		});
	});

	// Synchronized Scrolling & Autosave Result
	mainCodeScrollEl.addEventListener('scroll', function () { syncScrollFrom(mainCodeScrollEl); });
	otherCodeScrollEl.addEventListener('scroll', function () { syncScrollFrom(otherCodeScrollEl); });
	resultCodeEditorEl.addEventListener('scroll', function () { syncScrollFrom(resultCodeEditorEl); });

	resultCodeEditorEl.addEventListener('input', function () {
		if (!state.selectedNodeId || !state.activeBslRelPath) {
			return;
		}
		resultDirtyBadgeEl.classList.remove('hidden');
		const text = resultCodeEditorEl.value;
		const maps = buildHunkLineMaps(state.activeHunks);
		const lineCount = renderResultBackdrop(text, maps.resultMap);
		resultLineCountEl.textContent = lineCount + ' стр.';
		scheduleRibbonRedraw();

		window.clearTimeout(state.autosaveTimerId);
		const nodeId = state.selectedNodeId;
		const relPath = state.activeBslRelPath;
		state.autosaveTimerId = window.setTimeout(function () {
			saveCustomBslNow(nodeId, relPath, text);
		}, 280);
	});

	bslMinimapEl.addEventListener('click', function (ev) {
		const rect = bslMinimapEl.getBoundingClientRect();
		const ratio = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
		const maxScroll = Math.max(0, resultCodeEditorEl.scrollHeight - resultCodeEditorEl.clientHeight);
		const y = ratio * maxScroll;
		resultCodeEditorEl.scrollTop = y;
		syncScrollFrom(resultCodeEditorEl);
	});

	// Resizer Drag
	(function initSplitter() {
		let dragging = false;
		splitResizerEl.addEventListener('mousedown', function (ev) {
			ev.preventDefault();
			dragging = true;
		});
		window.addEventListener('mousemove', function (ev) {
			if (!dragging) {
				return;
			}
			const rect = compareSplitEl.getBoundingClientRect();
			if (state.layoutMode === 'vertical') {
				const pct = Math.max(20, Math.min(75, ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100));
				treePaneEl.style.flexBasis = pct.toFixed(1) + '%';
			} else {
				const pct = Math.max(18, Math.min(75, ((ev.clientY - rect.top) / Math.max(1, rect.height)) * 100));
				treePaneEl.style.flexBasis = pct.toFixed(1) + '%';
			}
			renderVirtualTree();
			scheduleRibbonRedraw();
		});
		window.addEventListener('mouseup', function () {
			dragging = false;
		});
	})();

	// Manual Correspondence
	pairManualBtn.addEventListener('click', openCorrespondenceModal);
	closeCorrespondenceModalBtn.addEventListener('click', closeCorrespondenceModal);
	cancelCorrespondenceBtn.addEventListener('click', closeCorrespondenceModal);
	confirmCorrespondenceBtn.addEventListener('click', function () {
		const mainId = corrMainSelect.value;
		const otherId = corrOtherSelect.value;
		const ancestorId = corrAncestorSelect.value || undefined;
		closeCorrespondenceModal();
		if (mainId && otherId) {
			vscode.postMessage({ type: 'setCorrespondence', mainId, otherId, ancestorId });
		}
	});
	breakPairBtn.addEventListener('click', function () {
		if (state.selectedNodeId) {
			vscode.postMessage({ type: 'breakCorrespondence', nodeId: state.selectedNodeId });
		}
	});

	// Keyboard Shortcuts (Ctrl+F, F7, Shift+F7)
	window.addEventListener('keydown', function (ev) {
		if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'f' || ev.key === 'F')) {
			ev.preventDefault();
			searchInput.focus();
			searchInput.select();
			return;
		}
		if (ev.key === 'F7') {
			ev.preventDefault();
			jumpToHunk(ev.shiftKey ? -1 : 1);
		}
	});

	// Host Messages
	window.addEventListener('message', function (event) {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}

		if (msg.type === 'agyThemeChanged') {
			applyTheme(msg.uiTheme || msg.theme);
			scheduleRibbonRedraw();
			return;
		}

		if (msg.type === 'stateInit') {
			applyTheme(msg.uiTheme);
			if (Array.isArray(msg.availableSources)) {
				state.availableSources = msg.availableSources;
				populateAllSourcePresets();
			}
			if (msg.openArgs) {
				applyOpenArgs(msg.openArgs);
			}
			if (msg.session) {
				state.session = msg.session;
				setSetupExpanded(false);
				updateHeaderAndToolbar();
				applyClientFilters();
			}
			return;
		}

		if (msg.type === 'availableSourcesUpdated' && Array.isArray(msg.availableSources)) {
			state.availableSources = msg.availableSources;
			populateAllSourcePresets();
			return;
		}

		if (msg.type === 'applyOpenArgs' && msg.openArgs) {
			applyOpenArgs(msg.openArgs);
			setSetupExpanded(true);
			return;
		}

		if (msg.type === 'sourcePicked' && msg.side && msg.source) {
			applySourceToSide(msg.side, msg.source);
			return;
		}

		if (msg.type === 'settingsPathPicked' && msg.path) {
			externalSettingsInput.value = msg.path;
			return;
		}

		if (msg.type === 'compareProgress') {
			progressTextEl.textContent = msg.message || 'Выполняется сравнение…';
			if (typeof msg.completed === 'number' && typeof msg.total === 'number' && msg.total > 0) {
				const pct = Math.max(5, Math.min(100, Math.round((msg.completed / msg.total) * 100)));
				progressFillEl.style.width = pct + '%';
			}
			statusMessageEl.textContent = progressTextEl.textContent;
			return;
		}

		if (msg.type === 'compareResult' && msg.session) {
			setRunningState(false);
			state.session = msg.session;
			state.detailCache.clear();
			setSetupExpanded(false);
			updateHeaderAndToolbar();
			applyClientFilters();
			statusMessageEl.textContent = 'Сравнение завершено за ' + msg.session.stats.durationMs + ' мс';
			if (state.filteredNodes.length > 0) {
				selectNode(state.filteredNodes[0].id);
			}
			return;
		}

		if (msg.type === 'sessionNodesUpdated' && msg.session) {
			state.session = msg.session;
			state.detailCache.clear();
			updateHeaderAndToolbar();
			applyClientFilters();
			if (msg.selectedNodeId) {
				selectNode(msg.selectedNodeId);
			}
			return;
		}

		if (msg.type === 'nodeDetail' && msg.nodeId && msg.detail) {
			const entry = {
				detail: msg.detail,
				customMergedText: msg.customMergedText,
				customMergedFiles: msg.customMergedFiles || {},
			};
			state.detailCache.set(msg.nodeId, entry);
			if (msg.node && state.session) {
				const idx = state.session.nodes.findIndex(function (n) { return n.id === msg.node.id; });
				if (idx >= 0) {
					state.session.nodes[idx] = msg.node;
				}
			}
			if (msg.stats && state.session) {
				state.session.stats = msg.stats;
			}
			if (msg.filterCounts && state.session) {
				state.session.filterCounts = msg.filterCounts;
			}
			updateHeaderAndToolbar();
			if (state.selectedNodeId === msg.nodeId) {
				renderNodeDetail(findNodeById(msg.nodeId), entry);
			}
			return;
		}

		if ((msg.type === 'nodeUpdated' || msg.type === 'nodeDetailUpdated' || msg.type === 'customBslSaved') && state.session) {
			if (msg.node) {
				const idx = state.session.nodes.findIndex(function (n) { return n.id === msg.node.id; });
				if (idx >= 0) {
					state.session.nodes[idx] = msg.node;
				}
			}
			if (msg.stats) {
				state.session.stats = msg.stats;
			}
			if (msg.filterCounts) {
				state.session.filterCounts = msg.filterCounts;
			}
			if (msg.type === 'nodeDetailUpdated' && msg.nodeId && msg.detail) {
				const prev = state.detailCache.get(msg.nodeId) || {};
				state.detailCache.set(msg.nodeId, Object.assign({}, prev, { detail: msg.detail }));
				if (state.selectedNodeId === msg.nodeId) {
					renderNodeDetail(findNodeById(msg.nodeId), state.detailCache.get(msg.nodeId));
				}
			}
			updateHeaderAndToolbar();
			applyClientFilters();
			if (msg.type === 'customBslSaved') {
				statusMessageEl.textContent = 'Ручная правка сохранена в сессию (CUSTOM_MERGE)';
			}
			return;
		}

		if (msg.type === 'mergeProgress') {
			statusMessageEl.textContent = msg.message || 'Применение объединения…';
			return;
		}

		if (msg.type === 'mergeExecuted' && msg.result) {
			statusMessageEl.textContent =
				'Объединение применено: ' + msg.result.appliedCount + ' объектов, ' +
				msg.result.touchedFiles.length + ' файлов';
			return;
		}

		if (msg.type === 'error') {
			setRunningState(false);
			statusMessageEl.textContent = 'Ошибка: ' + (msg.message || 'неизвестная ошибка');
		}
	});

	// Initial Boot
	applyTheme(state.uiTheme);
	populateAllSourcePresets();
	if (initData.openArgs) {
		applyOpenArgs(initData.openArgs);
	} else {
		updateSideExtraVisibility('main');
		updateSideExtraVisibility('other');
		updateSideExtraVisibility('ancestor');
		validateSetup();
	}
	updateHeaderAndToolbar();
	applyClientFilters();
	vscode.postMessage({ type: 'ready' });
})();
