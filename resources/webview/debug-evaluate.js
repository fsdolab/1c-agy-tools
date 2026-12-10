(function () {
	const vscode = acquireVsCodeApi();

	const KIND_LABELS = {
		ValueTable: 'ТаблицаЗначений',
		ValueTree: 'ДеревоЗначений',
		Structure: 'Структура',
		Map: 'Соответствие',
		Array: 'Массив',
		ValueList: 'СписокЗначений',
		TempTablesManager: 'МенеджерВременныхТаблиц',
		Object: 'Объект',
		Scalar: 'Значение',
	};

	const sessionBadge = document.getElementById('sessionBadge');
	const evalForm = document.getElementById('evalForm');
	const expressionInput = document.getElementById('expressionInput');
	const historySelect = document.getElementById('historySelect');
	const frameSelect = document.getElementById('frameSelect');
	const refreshFramesBtn = document.getElementById('refreshFramesBtn');
	const evaluateBtn = document.getElementById('evaluateBtn');
	const errorBanner = document.getElementById('errorBanner');
	const kindBadge = document.getElementById('kindBadge');
	const typeBadge = document.getElementById('typeBadge');
	const summaryText = document.getElementById('summaryText');
	const viewTableBtn = document.getElementById('viewTableBtn');
	const viewTextBtn = document.getElementById('viewTextBtn');
	const breadcrumbsBar = document.getElementById('breadcrumbsBar');
	const filterInput = document.getElementById('filterInput');
	const rowCountLabel = document.getElementById('rowCountLabel');
	const copyCsvBtn = document.getElementById('copyCsvBtn');
	const copyJsonBtn = document.getElementById('copyJsonBtn');
	const copyMdBtn = document.getElementById('copyMdBtn');
	const openTextBtn = document.getElementById('openTextBtn');
	const tableContainer = document.getElementById('tableContainer');
	const textContainer = document.getElementById('textContainer');
	const tableHead = document.getElementById('tableHead');
	const tableBody = document.getElementById('tableBody');
	const emptyState = document.getElementById('emptyState');
	const loadMoreWrap = document.getElementById('loadMoreWrap');
	const loadMoreBtn = document.getElementById('loadMoreBtn');
	const fullTextPre = document.getElementById('fullTextPre');

	let currentState = null;
	let viewMode = 'table';
	let lastAutoDefaultKey = '';
	let sortColumn = '';
	let sortDesc = false;
	let filterNeedle = '';

	function compareCellValues(left, right) {
		const a = String(left ?? '');
		const b = String(right ?? '');
		const numA = Number(a.replace(/\s+/g, '').replace(',', '.'));
		const numB = Number(b.replace(/\s+/g, '').replace(',', '.'));
		if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(numA) && Number.isFinite(numB)) {
			return numA === numB ? 0 : numA < numB ? -1 : 1;
		}
		return a.localeCompare(b, 'ru');
	}

	function renderHistory(history) {
		const frag = document.createDocumentFragment();
		const placeholder = document.createElement('option');
		placeholder.value = '';
		placeholder.textContent = history.length > 0 ? 'История (' + history.length + ')…' : 'История пуста';
		frag.appendChild(placeholder);

		for (const item of history) {
			const opt = document.createElement('option');
			opt.value = item;
			opt.textContent = item;
			frag.appendChild(opt);
		}
		historySelect.replaceChildren(frag);
		historySelect.value = '';
	}

	function renderFrames(frames, selectedFrameId) {
		const frag = document.createDocumentFragment();
		if (!frames || frames.length === 0) {
			const opt = document.createElement('option');
			opt.value = '';
			opt.textContent = 'Нет кадров стека';
			frag.appendChild(opt);
			frameSelect.replaceChildren(frag);
			frameSelect.disabled = true;
			return;
		}

		frameSelect.disabled = false;
		for (const frame of frames) {
			const opt = document.createElement('option');
			opt.value = String(frame.id);
			opt.textContent = frame.label;
			if (frame.id === selectedFrameId) {
				opt.selected = true;
			}
			frag.appendChild(opt);
		}
		frameSelect.replaceChildren(frag);
	}

	function renderBreadcrumbs(breadcrumbs) {
		if (!breadcrumbs || breadcrumbs.length === 0) {
			breadcrumbsBar.classList.add('hidden');
			breadcrumbsBar.replaceChildren();
			return;
		}

		breadcrumbsBar.classList.remove('hidden');
		const frag = document.createDocumentFragment();
		breadcrumbs.forEach((crumb, idx) => {
			if (idx > 0) {
				const sep = document.createElement('span');
				sep.className = 'de-crumb-sep';
				sep.textContent = '→';
				frag.appendChild(sep);
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'de-crumb-btn';
			btn.textContent = crumb.label;
			btn.title = crumb.expression;
			if (idx === breadcrumbs.length - 1) {
				btn.classList.add('is-current');
				btn.disabled = true;
			} else {
				btn.addEventListener('click', () => {
					vscode.postMessage({ type: 'navigateBreadcrumb', breadcrumbIndex: idx });
				});
			}
			frag.appendChild(btn);
		});
		breadcrumbsBar.replaceChildren(frag);
	}

	function canDrillRow(model, row) {
		if (!row) {
			return false;
		}
		if (model.kind === 'TempTablesManager' && row.evaluateName) {
			return true;
		}
		return Boolean((row.childVariablesReference && row.childVariablesReference > 0) || row.evaluateName);
	}

	function renderTable(model, canLoadMore) {
		if (!model) {
			tableHead.replaceChildren();
			tableBody.replaceChildren();
			emptyState.textContent = currentState && currentState.loading
				? 'Вычисляется…'
				: 'Введите выражение и нажмите «Рассчитать» (Enter).';
			emptyState.classList.remove('hidden');
			loadMoreWrap.classList.add('hidden');
			rowCountLabel.textContent = '';
			return;
		}

		const columns = Array.isArray(model.columns) ? model.columns : [];
		const rawRows = Array.isArray(model.rows) ? model.rows : [];
		const hasDrillCol = rawRows.some((r) => canDrillRow(model, r));

		const headRow = document.createElement('tr');
		for (const col of columns) {
			const th = document.createElement('th');
			th.appendChild(document.createTextNode(col));
			const dir = document.createElement('span');
			dir.className = 'de-sort-dir';
			dir.textContent = sortColumn === col ? (sortDesc ? '↓' : '↑') : '';
			th.appendChild(dir);
			th.addEventListener('click', () => {
				if (sortColumn === col) {
					sortDesc = !sortDesc;
				} else {
					sortColumn = col;
					sortDesc = false;
				}
				renderResult();
			});
			headRow.appendChild(th);
		}
		if (hasDrillCol) {
			const thAction = document.createElement('th');
			thAction.className = 'de-action-col';
			thAction.textContent = '';
			headRow.appendChild(thAction);
		}
		tableHead.replaceChildren(headRow);

		const needle = filterNeedle.trim().toLowerCase();
		const indexedRows = rawRows.map((row, origIndex) => ({ row, origIndex }));
		const filtered = indexedRows.filter(({ row }) => {
			if (!needle) {
				return true;
			}
			return columns.some((col) => String((row.cells && row.cells[col]) ?? '').toLowerCase().includes(needle));
		});

		if (sortColumn && columns.includes(sortColumn)) {
			filtered.sort((a, b) => {
				const cmp = compareCellValues(
					a.row.cells ? a.row.cells[sortColumn] : '',
					b.row.cells ? b.row.cells[sortColumn] : ''
				);
				return sortDesc ? -cmp : cmp;
			});
		}

		const bodyFrag = document.createDocumentFragment();
		for (const item of filtered) {
			const row = item.row;
			const tr = document.createElement('tr');
			const drillable = canDrillRow(model, row);

			for (const col of columns) {
				const td = document.createElement('td');
				td.className = 'de-cell';
				const val = row.cells ? String(row.cells[col] ?? '') : '';
				td.textContent = val;
				td.title = val;
				tr.appendChild(td);
			}

			if (hasDrillCol) {
				const tdAct = document.createElement('td');
				tdAct.className = 'de-action-col';
				if (drillable) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'de-drill-btn';
					btn.textContent = model.kind === 'TempTablesManager' ? 'Выгрузить' : 'Раскрыть';
					btn.addEventListener('click', (e) => {
						e.stopPropagation();
						vscode.postMessage({ type: 'drillDown', rowIndex: item.origIndex });
					});
					tdAct.appendChild(btn);
				}
				tr.appendChild(tdAct);
			}

			if (drillable) {
				tr.addEventListener('dblclick', () => {
					vscode.postMessage({ type: 'drillDown', rowIndex: item.origIndex });
				});
			}
			bodyFrag.appendChild(tr);
		}
		tableBody.replaceChildren(bodyFrag);

		if (filtered.length === 0) {
			emptyState.textContent = rawRows.length === 0 ? 'Коллекция не содержит элементов.' : 'Нет строк, подходящих под фильтр.';
			emptyState.classList.remove('hidden');
		} else {
			emptyState.classList.add('hidden');
		}

		const totalText = typeof model.totalHint === 'number'
			? filtered.length + ' из ' + model.totalHint
			: String(filtered.length);
		rowCountLabel.textContent = 'Строк: ' + totalText + (model.truncated ? ' (показана часть)' : '');
		loadMoreWrap.classList.toggle('hidden', !canLoadMore);
	}

	function updateViewModeButtons() {
		const isTable = viewMode === 'table';
		viewTableBtn.classList.toggle('is-active', isTable);
		viewTextBtn.classList.toggle('is-active', !isTable);
		tableContainer.classList.toggle('hidden', !isTable);
		textContainer.classList.toggle('hidden', isTable);
	}

	function renderResult() {
		if (!currentState) {
			return;
		}
		const model = currentState.model || null;
		const hasResult = Boolean(model);

		copyCsvBtn.disabled = !hasResult;
		copyJsonBtn.disabled = !hasResult;
		copyMdBtn.disabled = !hasResult;
		openTextBtn.disabled = !hasResult;

		if (model) {
			kindBadge.textContent = KIND_LABELS[model.kind] || model.kind;
			kindBadge.classList.remove('hidden');
			if (model.type) {
				typeBadge.textContent = model.type;
				typeBadge.classList.remove('hidden');
			} else {
				typeBadge.classList.add('hidden');
			}
			summaryText.textContent = model.summary || '';
		} else {
			kindBadge.classList.add('hidden');
			typeBadge.classList.add('hidden');
			summaryText.textContent = '';
		}

		fullTextPre.textContent = currentState.fullText || '';
		updateViewModeButtons();
		renderTable(model, Boolean(currentState.canLoadMore));
	}

	function applyState(state) {
		currentState = state;

		sessionBadge.textContent = state.hasSession
			? 'Сессия: ' + state.sessionName
			: 'Нет активной сессии';
		sessionBadge.classList.toggle('is-offline', !state.hasSession);
		evaluateBtn.disabled = Boolean(state.loading);

		if (typeof state.expression === 'string' && document.activeElement !== expressionInput) {
			expressionInput.value = state.expression;
		}

		if (state.error) {
			errorBanner.textContent = state.error;
			errorBanner.classList.remove('hidden');
		} else {
			errorBanner.classList.add('hidden');
			errorBanner.textContent = '';
		}

		const breadcrumbTail = state.breadcrumbs && state.breadcrumbs.length > 0
			? state.breadcrumbs[state.breadcrumbs.length - 1].expression + '#' + state.breadcrumbs.length
			: '';
		if (breadcrumbTail && breadcrumbTail !== lastAutoDefaultKey) {
			lastAutoDefaultKey = breadcrumbTail;
			viewMode = state.defaultViewMode === 'text' ? 'text' : 'table';
			sortColumn = '';
			sortDesc = false;
		}

		renderHistory(state.history || []);
		renderFrames(state.frames || [], state.selectedFrameId);
		renderBreadcrumbs(state.breadcrumbs || []);
		renderResult();
	}

	evalForm.addEventListener('submit', (e) => {
		e.preventDefault();
		const expression = expressionInput.value.trim();
		const frameId = frameSelect.value ? Number(frameSelect.value) : undefined;
		vscode.postMessage({ type: 'evaluate', expression, frameId });
	});

	historySelect.addEventListener('change', () => {
		const chosen = historySelect.value;
		if (!chosen) {
			return;
		}
		expressionInput.value = chosen;
		historySelect.value = '';
		const frameId = frameSelect.value ? Number(frameSelect.value) : undefined;
		vscode.postMessage({ type: 'evaluate', expression: chosen, frameId });
	});

	frameSelect.addEventListener('change', () => {
		if (!frameSelect.value) {
			return;
		}
		vscode.postMessage({ type: 'selectFrame', frameId: Number(frameSelect.value) });
	});

	refreshFramesBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'refreshFrames' });
	});

	viewTableBtn.addEventListener('click', () => {
		viewMode = 'table';
		updateViewModeButtons();
	});

	viewTextBtn.addEventListener('click', () => {
		viewMode = 'text';
		updateViewModeButtons();
	});

	filterInput.addEventListener('input', (e) => {
		filterNeedle = e.target.value;
		renderResult();
	});

	loadMoreBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'loadMore' });
	});

	copyCsvBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'copyCsv' });
	});

	copyJsonBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'copyJson' });
	});

	copyMdBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'copyMarkdown', viewMode });
	});

	openTextBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'openAsText', viewMode });
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (msg && msg.type === 'state' && msg.payload) {
			applyState(msg.payload);
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
