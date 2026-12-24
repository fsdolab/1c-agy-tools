/* eslint-env browser */
(function () {
	'use strict';

	const vscode = acquireVsCodeApi();

	let lineRows = [];
	let procRows = [];
	let activeTab = 'lines';
	let filter = '';
	const sortState = {
		lines: { key: 'ms', desc: true },
		procedures: { key: 'ms', desc: true },
	};

	const totalPillEl = document.getElementById('totalPill');
	const counterEl = document.getElementById('counter');
	const filterEl = document.getElementById('filter');
	const linesTable = document.getElementById('linesTable');
	const procsTable = document.getElementById('procsTable');
	const linesBody = document.getElementById('linesBody');
	const procsBody = document.getElementById('procsBody');
	const emptyStateEl = document.getElementById('emptyState');

	function applyUiTheme(uiTheme) {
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

	function formatMs(ms) {
		return ms >= 1000 ? (ms / 1000).toFixed(2) + ' с' : ms.toFixed(1);
	}

	function compareValues(a, b, key, desc) {
		const x = a[key];
		const y = b[key];
		let cmp = 0;
		if (typeof x === 'string' && typeof y === 'string') {
			cmp = x.localeCompare(y);
		} else if (typeof x === 'boolean' && typeof y === 'boolean') {
			cmp = x === y ? 0 : (x ? 1 : -1);
		} else {
			cmp = x === y ? 0 : (x < y ? -1 : 1);
		}
		return desc ? -cmp : cmp;
	}

	function makeTextCell(text, className, title) {
		const td = document.createElement('td');
		if (className) {
			td.className = className;
		}
		if (title !== undefined) {
			td.title = title;
		}
		td.textContent = text;
		return td;
	}

	function makePercentCell(percent) {
		const td = document.createElement('td');
		td.className = 'num';
		td.appendChild(document.createTextNode(percent.toFixed(1)));
		const bar = document.createElement('div');
		bar.className = 'bar';
		bar.style.width = Math.min(100, Math.max(0, percent)) + '%';
		td.appendChild(bar);
		return td;
	}

	function updateHeaderDirs(tableEl, state) {
		tableEl.querySelectorAll('th').forEach((th) => {
			const dirEl = th.querySelector('.dir');
			if (dirEl) {
				dirEl.textContent = th.dataset.key === state.key ? (state.desc ? '↓' : '↑') : '';
			}
		});
	}

	function renderLines() {
		const needle = filter.toLowerCase();
		const state = sortState.lines;
		const filtered = lineRows
			.filter((r) => !needle || r.module.toLowerCase().includes(needle) || r.code.toLowerCase().includes(needle))
			.slice()
			.sort((a, b) => compareValues(a, b, state.key, state.desc));

		counterEl.textContent = 'строк: ' + filtered.length;
		const frag = document.createDocumentFragment();
		for (const r of filtered) {
			const tr = document.createElement('tr');
			tr.dataset.i = String(r._i);
			tr.appendChild(makeTextCell(r.module));
			tr.appendChild(makeTextCell(String(r.line), 'num'));
			tr.appendChild(makeTextCell(r.code, 'code', r.code));
			tr.appendChild(makeTextCell(String(r.count), 'num'));
			tr.appendChild(makeTextCell(formatMs(r.ms), 'num'));
			tr.appendChild(makeTextCell(formatMs(r.ownMs), 'num'));
			tr.appendChild(makePercentCell(r.percent));
			tr.appendChild(makeTextCell(r.server ? '✓' : ''));
			frag.appendChild(tr);
		}
		linesBody.replaceChildren(frag);
		updateHeaderDirs(linesTable, state);
		emptyStateEl.classList.toggle('hidden', filtered.length > 0);
	}

	function renderProcedures() {
		const needle = filter.toLowerCase();
		const state = sortState.procedures;
		const filtered = procRows
			.filter((r) => !needle || r.module.toLowerCase().includes(needle) || r.procedure.toLowerCase().includes(needle))
			.slice()
			.sort((a, b) => compareValues(a, b, state.key, state.desc));

		counterEl.textContent = 'процедур: ' + filtered.length;
		const frag = document.createDocumentFragment();
		for (const r of filtered) {
			const tr = document.createElement('tr');
			tr.dataset.i = String(r._i);
			tr.appendChild(makeTextCell(r.module));
			tr.appendChild(makeTextCell(r.procedure, 'proc', r.procedure));
			tr.appendChild(makeTextCell(String(r.line), 'num'));
			tr.appendChild(makeTextCell(String(r.count), 'num'));
			tr.appendChild(makeTextCell(formatMs(r.ms), 'num'));
			tr.appendChild(makeTextCell(formatMs(r.ownMs), 'num'));
			tr.appendChild(makePercentCell(r.percent));
			tr.appendChild(makeTextCell(r.serverCalls > 0 ? String(r.serverCalls) : '', 'num'));
			frag.appendChild(tr);
		}
		procsBody.replaceChildren(frag);
		updateHeaderDirs(procsTable, state);
		emptyStateEl.classList.toggle('hidden', filtered.length > 0);
	}

	function render() {
		const isLines = activeTab === 'lines';
		linesTable.classList.toggle('hidden', !isLines);
		procsTable.classList.toggle('hidden', isLines);
		if (isLines) {
			renderLines();
		} else {
			renderProcedures();
		}
	}

	document.querySelectorAll('.tab-btn').forEach((btn) => {
		btn.addEventListener('click', () => {
			const tab = btn.dataset.tab;
			if (!tab || tab === activeTab) {
				return;
			}
			activeTab = tab;
			document.querySelectorAll('.tab-btn').forEach((other) => {
				const active = other.dataset.tab === activeTab;
				other.classList.toggle('active', active);
				other.setAttribute('aria-selected', active ? 'true' : 'false');
			});
			render();
		});
	});

	function bindTableEvents(tableEl, bodyEl, getSourceRows, tabKey) {
		tableEl.querySelectorAll('th').forEach((th) => {
			th.addEventListener('click', () => {
				const key = th.dataset.key;
				if (!key) {
					return;
				}
				const state = sortState[tabKey];
				if (state.key === key) {
					state.desc = !state.desc;
				} else {
					state.key = key;
					state.desc = true;
				}
				render();
			});
		});

		bodyEl.addEventListener('click', (e) => {
			const tr = e.target.closest('tr');
			if (!tr) {
				return;
			}
			bodyEl.querySelectorAll('tr.selected').forEach((el) => el.classList.remove('selected'));
			tr.classList.add('selected');
		});

		bodyEl.addEventListener('dblclick', (e) => {
			const tr = e.target.closest('tr');
			if (!tr) {
				return;
			}
			const rows = getSourceRows();
			const row = rows[Number(tr.dataset.i)];
			if (row) {
				vscode.postMessage({ type: 'openLocation', path: row.path, line: row.line });
			}
		});
	}

	bindTableEvents(linesTable, linesBody, () => lineRows, 'lines');
	bindTableEvents(procsTable, procsBody, () => procRows, 'procedures');

	filterEl.addEventListener('input', (e) => {
		filter = e.target.value;
		render();
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg) {
			return;
		}
		if (msg.type === 'agyThemeChanged') {
			applyUiTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'state') {
			if (msg.uiTheme) {
				applyUiTheme(msg.uiTheme);
			}
			totalPillEl.textContent = 'Всего: ' + (msg.total || '—');
			lineRows = Array.isArray(msg.rows)
				? msg.rows.map((r, i) => ({ ...r, _i: i }))
				: [];
			procRows = Array.isArray(msg.procedures)
				? msg.procedures.map((r, i) => ({ ...r, _i: i }))
				: [];
			render();
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
