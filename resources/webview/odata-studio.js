/* eslint-env browser */
(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const PAGE_LIMIT = 200;

	const state = {
		targets: [],
		selectedTargetId: '',
		serviceRoot: '',
		categoryOrder: ['Catalog', 'Document', 'InformationRegister', 'AccumulationRegister', 'ExchangePlan', 'Other'],
		categoryLabels: {
			Catalog: 'Справочники (Catalog_*)',
			Document: 'Документы (Document_*)',
			InformationRegister: 'Регистры сведений (InformationRegister_*)',
			AccumulationRegister: 'Регистры накопления (AccumulationRegister_*)',
			ExchangePlan: 'Планы обмена (ExchangePlan_*)',
			Other: 'Прочие наборы',
		},
		categories: {},
		totalEntitySets: 0,
		expandedCategories: new Set(['Catalog', 'Document']),
		categoryLimits: new Map(),
		metadataSearch: '',
		selectedEntityName: '',
		selectedEntityDetail: null,
		activeTab: 'query',
		viewMode: 'table',
		lastResponseData: undefined,
		lastResponseIsResult: false,
		sortColumn: '',
		sortDesc: false,
		tableFilter: '',
		history: [],
		composition: {
			included: [],
			available: [],
			canApplyDirect: false,
			hasMetadata: false,
			pendingInclude: new Set(),
			pendingExclude: new Set(),
		},
	};

	const targetSelect = document.getElementById('targetSelect');
	const urlInput = document.getElementById('urlInput');
	const userInput = document.getElementById('userInput');
	const passwordBadge = document.getElementById('passwordBadge');
	const setPasswordBtn = document.getElementById('setPasswordBtn');
	const clearPasswordBtn = document.getElementById('clearPasswordBtn');
	const refreshTargetsBtn = document.getElementById('refreshTargetsBtn');
	const loadMetadataBtn = document.getElementById('loadMetadataBtn');
	const refreshMetadataBtn = document.getElementById('refreshMetadataBtn');
	const cancelMetadataBtn = document.getElementById('cancelMetadataBtn');
	const metadataStatusPill = document.getElementById('metadataStatusPill');
	const toggleCompositionTabBtn = document.getElementById('toggleCompositionTabBtn');
	const globalBanner = document.getElementById('globalBanner');

	const entityTotalBadge = document.getElementById('entityTotalBadge');
	const metadataSearchInput = document.getElementById('metadataSearchInput');
	const metadataTree = document.getElementById('metadataTree');

	const tabQueryBtn = document.getElementById('tabQueryBtn');
	const tabHistoryBtn = document.getElementById('tabHistoryBtn');
	const tabCompositionBtn = document.getElementById('tabCompositionBtn');
	const historyCountLabel = document.getElementById('historyCountLabel');
	const panelQuery = document.getElementById('panelQuery');
	const panelHistory = document.getElementById('panelHistory');
	const panelComposition = document.getElementById('panelComposition');

	const methodSelect = document.getElementById('methodSelect');
	const resourceInput = document.getElementById('resourceInput');
	const executeQueryBtn = document.getElementById('executeQueryBtn');
	const cancelQueryBtn = document.getElementById('cancelQueryBtn');
	const selectInput = document.getElementById('selectInput');
	const filterInput = document.getElementById('filterInput');
	const orderbyInput = document.getElementById('orderbyInput');
	const expandInput = document.getElementById('expandInput');
	const topInput = document.getElementById('topInput');
	const skipInput = document.getElementById('skipInput');
	const inlinecountCheck = document.getElementById('inlinecountCheck');

	const entityInspector = document.getElementById('entityInspector');
	const selectedEntityLabel = document.getElementById('selectedEntityLabel');
	const selectedEntityKeys = document.getElementById('selectedEntityKeys');
	const propertyChips = document.getElementById('propertyChips');
	const navChips = document.getElementById('navChips');

	const bodyWrap = document.getElementById('bodyWrap');
	const bodyTextarea = document.getElementById('bodyTextarea');
	const urlPreviewCode = document.getElementById('urlPreviewCode');

	const responseStatusPill = document.getElementById('responseStatusPill');
	const responseDurationLabel = document.getElementById('responseDurationLabel');
	const responseNotesLabel = document.getElementById('responseNotesLabel');
	const tableFilterInput = document.getElementById('tableFilterInput');
	const viewTableBtn = document.getElementById('viewTableBtn');
	const viewJsonBtn = document.getElementById('viewJsonBtn');
	const copyJsonBtn = document.getElementById('copyJsonBtn');
	const copyCsvBtn = document.getElementById('copyCsvBtn');
	const exportJsonBtn = document.getElementById('exportJsonBtn');
	const exportCsvBtn = document.getElementById('exportCsvBtn');
	const responseErrorBox = document.getElementById('responseErrorBox');
	const responseTableWrap = document.getElementById('responseTableWrap');
	const responseTableHead = document.getElementById('responseTableHead');
	const responseTableBody = document.getElementById('responseTableBody');
	const responseEmptyState = document.getElementById('responseEmptyState');
	const responseJsonWrap = document.getElementById('responseJsonWrap');
	const responseJsonPre = document.getElementById('responseJsonPre');

	const historyList = document.getElementById('historyList');
	const clearHistoryBtn = document.getElementById('clearHistoryBtn');

	const compositionSubtitle = document.getElementById('compositionSubtitle');
	const compositionBanner = document.getElementById('compositionBanner');
	const reloadCompositionBtn = document.getElementById('reloadCompositionBtn');
	const copyCompositionReqBtn = document.getElementById('copyCompositionReqBtn');
	const applyCompositionBtn = document.getElementById('applyCompositionBtn');
	const compositionManualInput = document.getElementById('compositionManualInput');
	const compositionManualIncludeBtn = document.getElementById('compositionManualIncludeBtn');
	const compositionManualExcludeBtn = document.getElementById('compositionManualExcludeBtn');
	const compIncludedCount = document.getElementById('compIncludedCount');
	const compAvailableCount = document.getElementById('compAvailableCount');
	const compIncludedSearch = document.getElementById('compIncludedSearch');
	const compAvailableSearch = document.getElementById('compAvailableSearch');
	const compIncludedList = document.getElementById('compIncludedList');
	const compAvailableList = document.getElementById('compAvailableList');

	function applyTheme(uiTheme) {
		if (!uiTheme) {
			return;
		}
		document.body.dataset.agyStyle = uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
		document.body.dataset.agyAccent = uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
		if (uiTheme.colorThemeKind) {
			document.body.dataset.agyColorKind = uiTheme.colorThemeKind;
		} else {
			delete document.body.dataset.agyColorKind;
		}
	}

	function showGlobalBanner(text, isOk) {
		if (!text) {
			globalBanner.classList.add('hidden');
			globalBanner.textContent = '';
			globalBanner.classList.remove('is-ok');
			return;
		}
		globalBanner.textContent = text;
		globalBanner.classList.remove('hidden');
		globalBanner.classList.toggle('is-ok', Boolean(isOk));
	}

	function showCompositionBanner(text, isOk) {
		if (!text) {
			compositionBanner.classList.add('hidden');
			compositionBanner.textContent = '';
			compositionBanner.classList.remove('is-ok');
			return;
		}
		compositionBanner.textContent = text;
		compositionBanner.classList.remove('hidden');
		compositionBanner.classList.toggle('is-ok', Boolean(isOk));
	}

	function currentTarget() {
		return state.targets.find((t) => t.id === state.selectedTargetId);
	}

	function syncTargetFields() {
		const target = currentTarget();
		if (!target) {
			return;
		}
		if (target.serviceRoot && (target.id !== 'custom' || !urlInput.value.trim())) {
			urlInput.value = target.serviceRoot;
		} else if (target.id !== 'custom') {
			urlInput.value = target.serviceRoot || '';
		}
		userInput.value = target.user || '';
		passwordBadge.textContent = target.hasPassword ? 'Задан' : 'Не задан';
		passwordBadge.className = target.hasPassword ? 'agy-pill is-ok' : 'agy-pill';
		clearPasswordBtn.disabled = !target.hasPassword;
		updateUrlPreview();
	}

	function renderTargets() {
		const frag = document.createDocumentFragment();
		for (const target of state.targets) {
			const opt = document.createElement('option');
			opt.value = target.id;
			opt.textContent = target.label;
			if (target.id === state.selectedTargetId) {
				opt.selected = true;
			}
			frag.appendChild(opt);
		}
		targetSelect.replaceChildren(frag);
		syncTargetFields();
	}

	function normalizePreviewRoot(raw) {
		const trimmed = (raw || '').trim();
		if (!trimmed) {
			return 'http://localhost/base/odata/standard.odata/';
		}
		const lower = trimmed.toLowerCase();
		const marker = '/odata/standard.odata';
		const idx = lower.indexOf(marker);
		if (idx >= 0) {
			return trimmed.slice(0, idx + marker.length) + '/';
		}
		return trimmed.replace(/\/+$/, '') + '/odata/standard.odata/';
	}

	function updateUrlPreview() {
		const root = normalizePreviewRoot(urlInput.value);
		const resource = (resourceInput.value || '$metadata').trim().replace(/^\/+/, '');
		const params = [];
		const addParam = (key, val) => {
			if (val !== undefined && val !== '') {
				params.push(key + '=' + val);
			}
		};
		addParam('$filter', filterInput.value.trim());
		addParam('$select', selectInput.value.trim());
		addParam('$expand', expandInput.value.trim());
		addParam('$orderby', orderbyInput.value.trim());
		addParam('$top', topInput.value.trim());
		addParam('$skip', skipInput.value.trim());
		if (inlinecountCheck.checked) {
			params.push('$inlinecount=allpages');
		}
		if (resource !== '$metadata' && !resource.includes('$format=')) {
			params.push('$format=json');
		}
		const sep = resource.includes('?') ? '&' : '?';
		urlPreviewCode.textContent = root + resource + (params.length > 0 ? sep + params.join('&') : '');
	}

	function updateBodyVisibility() {
		const method = methodSelect.value;
		const showBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
		bodyWrap.classList.toggle('hidden', !showBody);
	}

	function setActiveTab(tabName) {
		state.activeTab = tabName;
		tabQueryBtn.classList.toggle('active', tabName === 'query');
		tabHistoryBtn.classList.toggle('active', tabName === 'history');
		tabCompositionBtn.classList.toggle('active', tabName === 'composition');
		tabQueryBtn.setAttribute('aria-selected', String(tabName === 'query'));
		tabHistoryBtn.setAttribute('aria-selected', String(tabName === 'history'));
		tabCompositionBtn.setAttribute('aria-selected', String(tabName === 'composition'));
		panelQuery.classList.toggle('hidden', tabName !== 'query');
		panelHistory.classList.toggle('hidden', tabName !== 'history');
		panelComposition.classList.toggle('hidden', tabName !== 'composition');
		if (tabName === 'composition') {
			vscode.postMessage({
				type: 'loadComposition',
				targetId: state.selectedTargetId,
				serviceRoot: urlInput.value.trim(),
			});
		}
	}

	function renderMetadataTree() {
		const needle = state.metadataSearch.trim().toLowerCase();
		const frag = document.createDocumentFragment();
		let matchedTotal = 0;

		for (const cat of state.categoryOrder) {
			const allItems = state.categories[cat] || [];
			const filtered = needle
				? allItems.filter((item) => item.name.toLowerCase().includes(needle))
				: allItems;
			if (filtered.length === 0) {
				continue;
			}
			matchedTotal += filtered.length;

			const group = document.createElement('div');
			group.className = 'odata-cat-group';

			const isExpanded = needle ? true : state.expandedCategories.has(cat);
			const header = document.createElement('button');
			header.type = 'button';
			header.className = 'odata-cat-header';

			const titleSpan = document.createElement('span');
			titleSpan.textContent = (isExpanded ? '▾ ' : '▸ ') + (state.categoryLabels[cat] || cat);

			const countSpan = document.createElement('span');
			countSpan.className = 'odata-entity-count';
			countSpan.textContent = String(filtered.length);

			header.appendChild(titleSpan);
			header.appendChild(countSpan);
			header.addEventListener('click', () => {
				if (state.expandedCategories.has(cat)) {
					state.expandedCategories.delete(cat);
				} else {
					state.expandedCategories.add(cat);
				}
				renderMetadataTree();
			});
			group.appendChild(header);

			if (isExpanded) {
				const list = document.createElement('div');
				list.className = 'odata-cat-items';
				const cap = state.categoryLimits.get(cat) || PAGE_LIMIT;
				const visible = filtered.slice(0, cap);

				for (const item of visible) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'odata-entity-btn' + (item.name === state.selectedEntityName ? ' is-active' : '');
					btn.title = item.name + ' (' + item.propCount + ' полей)';

					const nameSpan = document.createElement('span');
					nameSpan.className = 'odata-entity-name';
					nameSpan.textContent = item.name;

					const metaSpan = document.createElement('span');
					metaSpan.className = 'odata-entity-count';
					metaSpan.textContent = String(item.propCount);

					btn.appendChild(nameSpan);
					btn.appendChild(metaSpan);
					btn.addEventListener('click', () => {
						selectEntity(item.name);
					});
					list.appendChild(btn);
				}

				if (filtered.length > visible.length) {
					const moreBtn = document.createElement('button');
					moreBtn.type = 'button';
					moreBtn.className = 'odata-show-more-btn';
					const rest = filtered.length - visible.length;
					moreBtn.textContent = 'Показать ещё (' + Math.min(PAGE_LIMIT, rest) + ' из ' + rest + ')';
					moreBtn.addEventListener('click', () => {
						state.categoryLimits.set(cat, cap + PAGE_LIMIT);
						renderMetadataTree();
					});
					list.appendChild(moreBtn);
				}

				group.appendChild(list);
			}

			frag.appendChild(group);
		}

		if (matchedTotal === 0) {
			const empty = document.createElement('div');
			empty.className = 'odata-empty';
			empty.textContent = state.totalEntitySets === 0
				? 'Нажмите «Загрузить $metadata» для просмотра сущностей.'
				: 'Ничего не найдено по фильтру.';
			frag.appendChild(empty);
		}

		metadataTree.replaceChildren(frag);
		entityTotalBadge.textContent = needle ? matchedTotal + ' / ' + state.totalEntitySets : String(state.totalEntitySets);
	}

	function selectEntity(entityName) {
		state.selectedEntityName = entityName;
		resourceInput.value = entityName;
		setActiveTab('query');
		updateUrlPreview();
		renderMetadataTree();
		vscode.postMessage({
			type: 'selectEntity',
			serviceRoot: state.serviceRoot || urlInput.value.trim(),
			entitySetName: entityName,
		});
	}

	function appendSelectToken(fieldName) {
		const parts = selectInput.value
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const idx = parts.indexOf(fieldName);
		if (idx >= 0) {
			parts.splice(idx, 1);
		} else {
			parts.push(fieldName);
		}
		selectInput.value = parts.join(',');
		updateUrlPreview();
	}

	function appendExpandToken(navName) {
		const parts = expandInput.value
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const idx = parts.indexOf(navName);
		if (idx >= 0) {
			parts.splice(idx, 1);
		} else {
			parts.push(navName);
		}
		expandInput.value = parts.join(',');
		updateUrlPreview();
	}

	function renderEntityDetail(entity) {
		state.selectedEntityDetail = entity;
		if (!entity) {
			entityInspector.classList.add('hidden');
			return;
		}
		entityInspector.classList.remove('hidden');
		selectedEntityLabel.textContent = entity.name;
		selectedEntityKeys.textContent = entity.keys && entity.keys.length > 0 ? 'Ключ: ' + entity.keys.join(', ') : '';

		const propFrag = document.createDocumentFragment();
		for (const prop of (entity.properties || []).slice(0, 120)) {
			const chip = document.createElement('button');
			chip.type = 'button';
			chip.className = 'odata-chip' + (prop.isKey ? ' is-key' : '');
			chip.title = prop.type + (prop.nullable ? '' : ' (обязательное)') + ' — клик добавит/уберёт в $select';
			chip.textContent = prop.name + ' : ' + prop.type.replace(/^Edm\./, '');
			chip.addEventListener('click', () => appendSelectToken(prop.name));
			propFrag.appendChild(chip);
		}
		propertyChips.replaceChildren(propFrag);

		const navFrag = document.createDocumentFragment();
		for (const nav of (entity.navigationProperties || []).slice(0, 60)) {
			const chip = document.createElement('button');
			chip.type = 'button';
			chip.className = 'odata-chip is-nav';
			chip.title = 'Навигация — клик добавит/уберёт в $expand';
			chip.textContent = '↗ ' + nav.name;
			chip.addEventListener('click', () => appendExpandToken(nav.name));
			navFrag.appendChild(chip);
		}
		navChips.replaceChildren(navFrag);
	}

	function extractRowsFromData(data) {
		if (Array.isArray(data)) {
			return data.map((item) => (item && typeof item === 'object' && !Array.isArray(item) ? item : { value: item }));
		}
		if (data && typeof data === 'object') {
			if (Array.isArray(data.value)) {
				return data.value.map((item) => (item && typeof item === 'object' && !Array.isArray(item) ? item : { value: item }));
			}
			return [data];
		}
		if (data === undefined || data === null || data === '') {
			return [];
		}
		return [{ value: data }];
	}

	function formatCellValue(val) {
		if (val === null || val === undefined) {
			return '';
		}
		if (typeof val === 'object') {
			return JSON.stringify(val);
		}
		return String(val);
	}

	function compareValues(a, b) {
		const sa = formatCellValue(a);
		const sb = formatCellValue(b);
		const na = Number(sa);
		const nb = Number(sb);
		if (sa !== '' && sb !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
			return na === nb ? 0 : na < nb ? -1 : 1;
		}
		return sa.localeCompare(sb, 'ru');
	}

	function renderResponse() {
		const hasData = state.lastResponseIsResult;
		copyJsonBtn.disabled = !hasData;
		copyCsvBtn.disabled = !hasData;
		exportJsonBtn.disabled = !hasData;
		exportCsvBtn.disabled = !hasData;

		responseTableWrap.classList.toggle('hidden', state.viewMode !== 'table');
		responseJsonWrap.classList.toggle('hidden', state.viewMode !== 'json');
		viewTableBtn.classList.toggle('is-active', state.viewMode === 'table');
		viewJsonBtn.classList.toggle('is-active', state.viewMode === 'json');

		if (!hasData) {
			responseTableHead.replaceChildren();
			responseTableBody.replaceChildren();
			responseEmptyState.classList.remove('hidden');
			responseJsonPre.textContent = '';
			return;
		}

		const data = state.lastResponseData;
		responseJsonPre.textContent = typeof data === 'string' ? data : JSON.stringify(data ?? null, null, 2);

		let rows = extractRowsFromData(data);
		const needle = state.tableFilter.trim().toLowerCase();
		const columns = [];
		const seenCols = new Set();
		for (const row of rows) {
			for (const key of Object.keys(row)) {
				if (key === 'odata.metadata' || key.endsWith('@odata.navigationLinkUrl')) {
					continue;
				}
				if (!seenCols.has(key)) {
					seenCols.add(key);
					columns.push(key);
				}
			}
		}

		if (needle && columns.length > 0) {
			rows = rows.filter((row) =>
				columns.some((col) => formatCellValue(row[col]).toLowerCase().includes(needle))
			);
		}

		if (state.sortColumn && columns.includes(state.sortColumn)) {
			const col = state.sortColumn;
			const dir = state.sortDesc ? -1 : 1;
			rows = [...rows].sort((left, right) => compareValues(left[col], right[col]) * dir);
		}

		if (columns.length === 0 || rows.length === 0) {
			responseTableHead.replaceChildren();
			responseTableBody.replaceChildren();
			responseEmptyState.textContent = needle ? 'Нет строк по фильтру.' : 'Ответ не содержит табличных строк.';
			responseEmptyState.classList.remove('hidden');
			return;
		}
		responseEmptyState.classList.add('hidden');

		const headRow = document.createElement('tr');
		for (const col of columns) {
			const th = document.createElement('th');
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'odata-th-btn';
			const marker = state.sortColumn === col ? (state.sortDesc ? ' ↓' : ' ↑') : '';
			btn.textContent = col + marker;
			btn.addEventListener('click', () => {
				if (state.sortColumn === col) {
					state.sortDesc = !state.sortDesc;
				} else {
					state.sortColumn = col;
					state.sortDesc = false;
				}
				renderResponse();
			});
			th.appendChild(btn);
			headRow.appendChild(th);
		}
		responseTableHead.replaceChildren(headRow);

		const bodyFrag = document.createDocumentFragment();
		for (const row of rows.slice(0, 500)) {
			const tr = document.createElement('tr');
			for (const col of columns) {
				const td = document.createElement('td');
				const text = formatCellValue(row[col]);
				td.textContent = text.length > 240 ? text.slice(0, 240) + '…' : text;
				if (text.length > 240) {
					td.title = text;
				}
				tr.appendChild(td);
			}
			bodyFrag.appendChild(tr);
		}
		responseTableBody.replaceChildren(bodyFrag);
	}

	function renderHistory() {
		historyCountLabel.textContent = String(state.history.length);
		if (state.history.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'odata-empty';
			empty.textContent = 'История запросов пока пуста.';
			historyList.replaceChildren(empty);
			return;
		}

		const frag = document.createDocumentFragment();
		for (const item of state.history) {
			const row = document.createElement('div');
			row.className = 'odata-history-item';

			const main = document.createElement('div');
			main.className = 'odata-history-main';

			const title = document.createElement('div');
			title.className = 'odata-history-title';
			title.textContent = item.method + ' ' + item.resource;

			const sub = document.createElement('div');
			sub.className = 'odata-muted';
			sub.textContent = (item.targetLabel || item.serviceRoot) + (item.status ? ' · HTTP ' + item.status : '') + ' · ' + item.timestamp.slice(0, 19).replace('T', ' ');

			main.appendChild(title);
			main.appendChild(sub);

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'ghost-btn';
			btn.textContent = 'Повторить';
			btn.addEventListener('click', () => {
				if (item.targetId && state.targets.some((t) => t.id === item.targetId)) {
					state.selectedTargetId = item.targetId;
					renderTargets();
				}
				urlInput.value = item.serviceRoot || '';
				methodSelect.value = item.method || 'GET';
				resourceInput.value = item.resource || '$metadata';
				filterInput.value = item.filter || '';
				selectInput.value = item.select || '';
				expandInput.value = item.expand || '';
				orderbyInput.value = item.orderby || '';
				topInput.value = item.top !== undefined ? String(item.top) : '';
				skipInput.value = item.skip !== undefined ? String(item.skip) : '';
				inlinecountCheck.checked = Boolean(item.inlinecount);
				bodyTextarea.value = item.body || '';
				updateBodyVisibility();
				updateUrlPreview();
				setActiveTab('query');
			});

			row.appendChild(main);
			row.appendChild(btn);
			frag.appendChild(row);
		}
		historyList.replaceChildren(frag);
	}

	function renderCompositionLists() {
		const incFilter = compIncludedSearch.value.trim().toLowerCase();
		const availFilter = compAvailableSearch.value.trim().toLowerCase();

		const incItems = state.composition.included.filter((name) => !incFilter || name.toLowerCase().includes(incFilter));
		const availItems = state.composition.available.filter(
			(obj) =>
				!availFilter ||
				obj.entitySet.toLowerCase().includes(availFilter) ||
				obj.name.toLowerCase().includes(availFilter)
		);

		compIncludedCount.textContent = String(state.composition.included.length);
		compAvailableCount.textContent = String(state.composition.available.length);

		const incFrag = document.createDocumentFragment();
		for (const name of incItems.slice(0, 300)) {
			const row = document.createElement('div');
			row.className = 'odata-comp-row';

			const label = document.createElement('span');
			label.textContent = name;

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'ghost-btn';
			const marked = state.composition.pendingExclude.has(name);
			btn.textContent = marked ? 'Отменить исключение' : 'Исключить';
			btn.addEventListener('click', () => {
				if (state.composition.pendingExclude.has(name)) {
					state.composition.pendingExclude.delete(name);
				} else {
					state.composition.pendingExclude.add(name);
					state.composition.pendingInclude.delete(name);
				}
				renderCompositionLists();
			});

			row.appendChild(label);
			row.appendChild(btn);
			incFrag.appendChild(row);
		}
		if (incItems.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'odata-empty';
			empty.textContent = state.composition.hasMetadata
				? 'Нет совпадений.'
				: 'Загрузите $metadata выбранной ИБ для просмотра текущего состава.';
			incFrag.appendChild(empty);
		}
		compIncludedList.replaceChildren(incFrag);

		const availFrag = document.createDocumentFragment();
		for (const obj of availItems.slice(0, 300)) {
			const row = document.createElement('div');
			row.className = 'odata-comp-row';

			const label = document.createElement('span');
			label.textContent = obj.name + ' (' + obj.entitySet + ')';

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'ghost-btn';
			const marked = state.composition.pendingInclude.has(obj.entitySet);
			btn.textContent = marked ? 'Отменить включение' : 'Включить';
			btn.addEventListener('click', () => {
				if (state.composition.pendingInclude.has(obj.entitySet)) {
					state.composition.pendingInclude.delete(obj.entitySet);
				} else {
					state.composition.pendingInclude.add(obj.entitySet);
					state.composition.pendingExclude.delete(obj.entitySet);
				}
				renderCompositionLists();
			});

			row.appendChild(label);
			row.appendChild(btn);
			availFrag.appendChild(row);
		}
		if (availItems.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'odata-empty';
			empty.textContent = 'Нет доступных объектов проекта EDT.';
			availFrag.appendChild(empty);
		}
		compAvailableList.replaceChildren(availFrag);

		const changesCount = state.composition.pendingInclude.size + state.composition.pendingExclude.size;
		applyCompositionBtn.textContent =
			changesCount > 0 ? 'Применить состав (' + changesCount + ')' : 'Применить состав (1С)';
		applyCompositionBtn.disabled = changesCount === 0;
	}

	function executeCurrentQuery() {
		showGlobalBanner('', false);
		responseErrorBox.classList.add('hidden');
		vscode.postMessage({
			type: 'executeQuery',
			targetId: state.selectedTargetId,
			serviceRoot: urlInput.value.trim(),
			user: userInput.value.trim(),
			method: methodSelect.value,
			resource: resourceInput.value.trim(),
			filter: filterInput.value.trim(),
			select: selectInput.value.trim(),
			expand: expandInput.value.trim(),
			orderby: orderbyInput.value.trim(),
			top: topInput.value.trim(),
			skip: skipInput.value.trim(),
			inlinecount: inlinecountCheck.checked,
			body: bodyTextarea.value,
		});
	}

	// Event Listeners
	targetSelect.addEventListener('change', () => {
		state.selectedTargetId = targetSelect.value;
		vscode.postMessage({ type: 'selectTarget', targetId: state.selectedTargetId });
		syncTargetFields();
	});

	for (const el of [urlInput, resourceInput, selectInput, filterInput, orderbyInput, expandInput, topInput, skipInput]) {
		el.addEventListener('input', updateUrlPreview);
	}
	inlinecountCheck.addEventListener('change', updateUrlPreview);
	methodSelect.addEventListener('change', updateBodyVisibility);

	resourceInput.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			executeCurrentQuery();
		}
	});

	refreshTargetsBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'refreshTargets' });
	});

	setPasswordBtn.addEventListener('click', () => {
		vscode.postMessage({
			type: 'promptPassword',
			targetId: state.selectedTargetId,
			user: userInput.value.trim(),
		});
	});

	clearPasswordBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'clearPassword', targetId: state.selectedTargetId });
	});

	loadMetadataBtn.addEventListener('click', () => {
		showGlobalBanner('', false);
		vscode.postMessage({
			type: 'loadMetadata',
			targetId: state.selectedTargetId,
			serviceRoot: urlInput.value.trim(),
			user: userInput.value.trim(),
			refresh: false,
		});
	});

	refreshMetadataBtn.addEventListener('click', () => {
		showGlobalBanner('', false);
		vscode.postMessage({
			type: 'loadMetadata',
			targetId: state.selectedTargetId,
			serviceRoot: urlInput.value.trim(),
			user: userInput.value.trim(),
			refresh: true,
		});
	});

	cancelMetadataBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'cancelMetadata' });
	});

	executeQueryBtn.addEventListener('click', executeCurrentQuery);
	cancelQueryBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'cancelQuery' });
	});

	metadataSearchInput.addEventListener('input', () => {
		state.metadataSearch = metadataSearchInput.value;
		renderMetadataTree();
	});

	tableFilterInput.addEventListener('input', () => {
		state.tableFilter = tableFilterInput.value;
		renderResponse();
	});

	viewTableBtn.addEventListener('click', () => {
		state.viewMode = 'table';
		renderResponse();
	});

	viewJsonBtn.addEventListener('click', () => {
		state.viewMode = 'json';
		renderResponse();
	});

	copyJsonBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'copyText', data: state.lastResponseData });
	});

	copyCsvBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'copyCsv', data: state.lastResponseData });
	});

	exportJsonBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'exportResult', format: 'json', data: state.lastResponseData });
	});

	exportCsvBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'exportResult', format: 'csv', data: state.lastResponseData });
	});

	tabQueryBtn.addEventListener('click', () => setActiveTab('query'));
	tabHistoryBtn.addEventListener('click', () => setActiveTab('history'));
	tabCompositionBtn.addEventListener('click', () => setActiveTab('composition'));
	toggleCompositionTabBtn.addEventListener('click', () => setActiveTab('composition'));

	clearHistoryBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'clearHistory' });
	});

	reloadCompositionBtn.addEventListener('click', () => {
		showCompositionBanner('', false);
		vscode.postMessage({
			type: 'loadComposition',
			targetId: state.selectedTargetId,
			serviceRoot: urlInput.value.trim(),
		});
	});

	compIncludedSearch.addEventListener('input', renderCompositionLists);
	compAvailableSearch.addEventListener('input', renderCompositionLists);

	compositionManualIncludeBtn.addEventListener('click', () => {
		const val = compositionManualInput.value.trim();
		if (val) {
			state.composition.pendingInclude.add(val);
			state.composition.pendingExclude.delete(val);
			compositionManualInput.value = '';
			renderCompositionLists();
		}
	});

	compositionManualExcludeBtn.addEventListener('click', () => {
		const val = compositionManualInput.value.trim();
		if (val) {
			state.composition.pendingExclude.add(val);
			state.composition.pendingInclude.delete(val);
			compositionManualInput.value = '';
			renderCompositionLists();
		}
	});

	copyCompositionReqBtn.addEventListener('click', () => {
		const payload = {
			include: Array.from(state.composition.pendingInclude),
			exclude: Array.from(state.composition.pendingExclude),
		};
		vscode.postMessage({ type: 'copyText', data: payload });
	});

	applyCompositionBtn.addEventListener('click', () => {
		showCompositionBanner('Применение состава standard.odata в 1С…', true);
		vscode.postMessage({
			type: 'applyComposition',
			targetId: state.selectedTargetId,
			serviceRoot: urlInput.value.trim(),
			user: userInput.value.trim(),
			include: Array.from(state.composition.pendingInclude),
			exclude: Array.from(state.composition.pendingExclude),
		});
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		switch (msg.type) {
			case 'agyThemeChanged': {
				applyTheme(msg.uiTheme);
				break;
			}
			case 'bootstrap': {
				state.targets = Array.isArray(msg.targets) ? msg.targets : [];
				if (msg.selectedTargetId) {
					state.selectedTargetId = msg.selectedTargetId;
				}
				if (Array.isArray(msg.categoryOrder)) {
					state.categoryOrder = msg.categoryOrder;
				}
				if (msg.categoryLabels) {
					state.categoryLabels = msg.categoryLabels;
				}
				state.history = Array.isArray(msg.history) ? msg.history : [];
				renderTargets();
				renderHistory();
				renderMetadataTree();
				break;
			}
			case 'credentialsUpdated': {
				const target = state.targets.find((t) => t.id === msg.targetId);
				if (target && msg.credentials) {
					target.user = msg.credentials.user || '';
					target.hasPassword = Boolean(msg.credentials.hasPassword);
					syncTargetFields();
				}
				break;
			}
			case 'metadataLoading': {
				const loading = Boolean(msg.loading);
				loadMetadataBtn.disabled = loading;
				refreshMetadataBtn.disabled = loading;
				cancelMetadataBtn.classList.toggle('hidden', !loading);
				if (loading) {
					metadataStatusPill.textContent = 'Загрузка $metadata…';
					metadataStatusPill.className = 'agy-pill is-accent';
				}
				break;
			}
			case 'metadataLoaded': {
				state.serviceRoot = msg.serviceRoot || '';
				state.categories = msg.categories || {};
				state.totalEntitySets = msg.totalEntitySets || 0;
				state.categoryLimits.clear();
				metadataStatusPill.textContent =
					state.totalEntitySets + ' наборов' + (msg.fromCache ? ' (кэш)' : '');
				metadataStatusPill.className = 'agy-pill is-ok';
				showGlobalBanner('', false);
				renderMetadataTree();
				if (state.activeTab === 'composition') {
					vscode.postMessage({
						type: 'loadComposition',
						targetId: state.selectedTargetId,
						serviceRoot: state.serviceRoot,
					});
				}
				break;
			}
			case 'metadataError': {
				metadataStatusPill.textContent = msg.cancelled ? 'Отменено' : 'Ошибка $metadata';
				metadataStatusPill.className = 'agy-pill is-error';
				showGlobalBanner(msg.error || 'Не удалось загрузить $metadata.', false);
				break;
			}
			case 'entityDetail': {
				renderEntityDetail(msg.entity);
				break;
			}
			case 'queryLoading': {
				const loading = Boolean(msg.loading);
				executeQueryBtn.disabled = loading;
				cancelQueryBtn.classList.toggle('hidden', !loading);
				if (loading) {
					responseStatusPill.textContent = 'Выполняется…';
					responseStatusPill.className = 'agy-pill is-accent';
				}
				break;
			}
			case 'queryResult': {
				if (Array.isArray(msg.history)) {
					state.history = msg.history;
					renderHistory();
				}
				responseDurationLabel.textContent =
					typeof msg.durationMs === 'number' ? msg.durationMs + ' мс' : '';
				responseNotesLabel.textContent = Array.isArray(msg.notes) ? msg.notes.join(' ') : '';
				if (msg.success) {
					responseStatusPill.textContent = 'HTTP ' + (msg.status || 200);
					responseStatusPill.className = 'agy-pill is-ok';
					responseErrorBox.classList.add('hidden');
					responseErrorBox.textContent = '';
					state.lastResponseIsResult = true;
					state.lastResponseData = msg.data;
					state.sortColumn = '';
					state.sortDesc = false;
					renderResponse();
				} else {
					responseStatusPill.textContent = msg.status ? 'HTTP ' + msg.status : 'Ошибка';
					responseStatusPill.className = 'agy-pill is-error';
					responseErrorBox.textContent = msg.error || 'Запрос завершился ошибкой.';
					responseErrorBox.classList.remove('hidden');
					state.lastResponseIsResult = false;
					state.lastResponseData = undefined;
					renderResponse();
				}
				break;
			}
			case 'historyUpdated': {
				state.history = Array.isArray(msg.history) ? msg.history : [];
				renderHistory();
				break;
			}
			case 'compositionState': {
				state.composition.included = Array.isArray(msg.included) ? msg.included : [];
				state.composition.available = Array.isArray(msg.available) ? msg.available : [];
				state.composition.canApplyDirect = Boolean(msg.canApplyDirect);
				state.composition.hasMetadata = Boolean(msg.hasMetadata);
				compositionSubtitle.textContent = msg.canApplyDirect
					? 'Целевая ИБ: ' + msg.connect
					: 'Только просмотр: для изменения состава выберите привязанную ИБ (.agt/infobase-links.json или DEV_IB_CONNECTION).';
				renderCompositionLists();
				break;
			}
			case 'compositionApplied': {
				state.composition.pendingInclude.clear();
				state.composition.pendingExclude.clear();
				const addedText = Array.isArray(msg.added) && msg.added.length > 0 ? 'Включено: ' + msg.added.join(', ') + '. ' : '';
				const removedText = Array.isArray(msg.removed) && msg.removed.length > 0 ? 'Исключено: ' + msg.removed.join(', ') + '.' : '';
				showCompositionBanner(addedText + removedText || 'Состав обновлён.', true);
				renderCompositionLists();
				break;
			}
			case 'compositionError': {
				showCompositionBanner(msg.error || 'Ошибка изменения состава OData.', false);
				break;
			}
			default:
				break;
		}
	});

	updateBodyVisibility();
	updateUrlPreview();
	vscode.postMessage({ type: 'ready' });
})();
