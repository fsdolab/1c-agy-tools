/* 1C-AGY Cluster Studio Controller (строгий CSP, безопасный DOM API) */
const vscode = acquireVsCodeApi();

const state = {
	tab: 'infobases',
	subTab: 'connections',
	activeConnectionId: '',
	activeClusterId: '',
	defaultPort: 1545,
	versions: [],
	setColors: {},
	connections: [],
	clusters: [],
	sets: [],
	bindings: [],
	clusterBindings: [],
	defaultBindings: [],
	serverBindings: [],
	hasEnvCandidate: false,
	envCandidateLabel: '',
	rasOwnedPorts: [],
	autoRefreshSeconds: 0,

	// context data
	contextOk: false,
	contextError: '',
	contextCanStartRas: false,
	contextLoading: false,
	infobases: [],
	sessionColumns: [],
	sessions: [],
	connectionColumns: [],
	connectionsData: [],
	lockColumns: [],
	locks: [],
	servers: [],
	processes: [],
	managers: [],
	clusterAdmins: [],
	agentAdmins: [],
	kpi: null,

	// UI state
	ibSearch: '',
	ibFilter: 'all',
	sessSearch: '',
	sessInfobaseFilter: '',
	sessFilter: 'all',
	sessSortIdx: 0,
	sessSortAsc: true,
	sessPicked: new Set(),
	clSearch: '',
	clInfobaseFilter: '',
	clSortIdx: 0,
	clSortAsc: true,
	clPicked: new Set(),

	selectedConnId: '',
	connDraft: null,
	diagResult: null,

	setRoleFilter: 'all',
	selectedSetId: '',
	setDraft: null,
	setCheckResults: {},

	// binding drawer
	bindingOpen: false,
	bindingSetId: '',
	bindingMode: 'infobase',
	bindingGroups: [],
	bindingRefreshing: false,
	bindingSearch: '',
	bindingCheckedIb: new Map(), // key -> target
	bindingCheckedCluster: new Map(), // key -> target
	bindingDefaultClusters: new Map(), // key -> target
	bindingDefaultConns: new Map(), // key -> target

	// inspector drawer
	inspectorOpen: false,
	inspectorTitle: '',
	inspectorSub: '',
	inspectorSections: [],
	inspectorValues: {},
	inspectorReadonly: false,
	inspectorError: '',
	inspectorAccess: null,
	inspectorNewSet: false,
	inspectorNewUser: '',
	inspectorNewPwd: '',
	inspectorNewName: '',
	inspectorStatus: '',
};

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) { node.className = className; }
	if (text !== undefined && text !== null) { node.textContent = String(text); }
	return node;
}

function post(msg) { vscode.postMessage(msg); }

function formatBytes(raw) {
	const n = Number(raw);
	if (!Number.isFinite(n) || n <= 0) { return '0 МБ'; }
	const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
	let size = n;
	let u = 0;
	while (size >= 1024 && u < units.length - 1) { size /= 1024; u += 1; }
	return (u === 0 ? Math.round(size) : size.toFixed(size < 10 ? 1 : 0)) + ' ' + units[u];
}

function applyTheme(uiTheme) {
	if (!uiTheme || !document.body) { return; }
	document.body.dataset.agyStyle = uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
	document.body.dataset.agyAccent = uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
	if (uiTheme.colorThemeKind) {
		document.body.dataset.agyColorKind = uiTheme.colorThemeKind;
	} else {
		delete document.body.dataset.agyColorKind;
	}
}

let toastTimer = null;
function showToast(message, ok) {
	const node = document.getElementById('toastBanner');
	if (!node) { return; }
	node.textContent = message;
	node.className = 'cs-toast ' + (ok === true ? 'is-ok' : ok === false ? 'is-fail' : '');
	if (toastTimer) { clearTimeout(toastTimer); }
	toastTimer = setTimeout(() => node.classList.add('hidden'), 6000);
}

function setActiveTab(tab, subTab) {
	state.tab = tab;
	if (subTab) { state.subTab = subTab; }
	for (const btn of document.querySelectorAll('.cs-tab')) {
		btn.classList.toggle('is-active', btn.dataset.tab === tab);
	}
	for (const panel of document.querySelectorAll('.cs-panel')) {
		panel.classList.toggle('is-active', panel.id === 'panel-' + tab);
	}
	if (tab === 'connectionsLocks') {
		document.getElementById('subTabConnections').classList.toggle('is-active', state.subTab === 'connections');
		document.getElementById('subTabLocks').classList.toggle('is-active', state.subTab === 'locks');
		renderConnectionsLocksTab();
	} else if (tab === 'connections') {
		renderConnectionsTab();
	} else if (tab === 'credentials') {
		renderCredentialsTab();
	}
}

function inferRagentPort(rasPort) {
	const p = Number(rasPort);
	if (Number.isInteger(p) && p >= 1005 && p <= 65535 && p % 100 === 45) { return p - 5; }
	return 1540;
}

function suggestRasPort(ragentPort) {
	const p = Number(ragentPort);
	if (Number.isInteger(p) && p >= 1000 && p <= 65530 && p % 100 === 40) { return p + 5; }
	return state.defaultPort || 1545;
}

function isLikelyRagentPort(port) {
	const p = Number(port);
	return Number.isInteger(p) && p >= 1000 && p <= 65535 && p % 100 === 40;
}

function isLocalHost(host) {
	const norm = String(host || '').trim().toLowerCase();
	return norm === 'localhost' || norm === '127.0.0.1' || norm === '::1' || norm === '[::1]';
}

function formatConnAddress(c) {
	if (c.rasMode === 'localProxy') {
		return '127.0.0.1:' + c.port + ' → ' + (c.ragentHost || c.host) + ':' + (c.ragentPort || inferRagentPort(c.port));
	}
	if (c.ragentPort && Number(c.ragentPort) !== 1540) {
		return c.host + ':' + c.port + ' · ragent :' + c.ragentPort;
	}
	return c.host + ':' + c.port;
}

function renderHeader() {
	const connSel = document.getElementById('ctxConnection');
	connSel.replaceChildren();
	if (state.connections.length === 0) {
		const opt = el('option', '', 'Нет подключений');
		opt.value = '';
		connSel.appendChild(opt);
	} else {
		for (const c of state.connections) {
			const opt = el('option', '', c.name + ' (' + formatConnAddress(c) + ')');
			opt.value = c.id;
			opt.selected = c.id === state.activeConnectionId;
			connSel.appendChild(opt);
		}
	}

	const clusterSel = document.getElementById('ctxCluster');
	clusterSel.replaceChildren();
	if (state.clusters.length === 0) {
		const opt = el('option', '', 'Кластеры не загружены');
		opt.value = '';
		clusterSel.appendChild(opt);
	} else {
		for (const cl of state.clusters) {
			const opt = el('option', '', cl.name || cl.host);
			opt.value = cl.id;
			opt.selected = cl.id === state.activeClusterId;
			clusterSel.appendChild(opt);
		}
	}

	const activeConn = state.connections.find((c) => c.id === state.activeConnectionId);
	const pill = document.getElementById('hdrRasPill');
	const btn = document.getElementById('hdrRasBtn');
	const status = activeConn ? activeConn.rasStatus : 'stopped';
	if (status === 'owned') {
		pill.className = 'cs-pill is-ok';
		pill.textContent = 'RAS локальный';
		btn.textContent = '■ Стоп RAS';
	} else if (status === 'external') {
		pill.className = 'cs-pill is-info';
		pill.textContent = 'RAS подключён';
		btn.textContent = '▶ Запустить RAS';
		btn.disabled = true;
	} else {
		pill.className = 'cs-pill is-danger';
		pill.textContent = activeConn ? 'RAS не отвечает' : 'RAS: —';
		btn.textContent = '▶ Запустить RAS';
		btn.disabled = false;
	}
	if (status !== 'external') { btn.disabled = false; }
	document.getElementById('autoRefreshSelect').value = String(state.autoRefreshSeconds || 0);
}

function renderKpi() {
	const k = state.kpi;
	const srvEl = document.getElementById('kpiServers');
	const ibEl = document.getElementById('kpiInfobases');
	const sessEl = document.getElementById('kpiSessions');
	const connEl = document.getElementById('kpiConnections');
	const lockEl = document.getElementById('kpiLocks');
	const procEl = document.getElementById('kpiProcesses');

	srvEl.textContent = state.connections.length + ' / ' + (k ? k.clustersCount : state.clusters.length);
	if (!k) {
		ibEl.textContent = '—';
		sessEl.textContent = '—';
		connEl.textContent = '—';
		lockEl.textContent = '—';
		procEl.textContent = '—';
		return;
	}
	const lockedCount = state.infobases.filter((ib) => ib.state && (ib.state.sessionsDeny || ib.state.scheduledJobsDeny)).length;
	ibEl.textContent = lockedCount > 0 ? k.infobasesCount + ' (забл: ' + lockedCount + ')' : String(k.infobasesCount);
	ibEl.className = 'cs-kpi-value' + (lockedCount > 0 ? ' is-warn' : '');

	sessEl.textContent = k.sessionsBlocked > 0 ? k.sessionsCount + ' (блок: ' + k.sessionsBlocked + ')' : String(k.sessionsCount);
	sessEl.className = 'cs-kpi-value' + (k.sessionsBlocked > 0 ? ' is-danger' : '');

	connEl.textContent = String(k.connectionsCount);
	lockEl.textContent = String(k.locksCount);
	lockEl.className = 'cs-kpi-value' + (k.locksCount > 0 ? ' is-warn' : '');
	procEl.textContent = k.processesCount + ' (' + formatBytes(k.totalMemoryBytes) + ')';
}

function renderInfobasesTab() {
	const stateBox = document.getElementById('ibState');
	const wrap = document.getElementById('ibTableWrap');
	const tbody = document.getElementById('ibTableBody');
	tbody.replaceChildren();

	if (state.contextLoading && state.infobases.length === 0) {
		stateBox.replaceChildren(el('div', '', 'Загружаю список баз кластера…'));
		stateBox.classList.remove('hidden');
		wrap.classList.add('hidden');
		return;
	}
	if (!state.contextOk && state.infobases.length === 0) {
		stateBox.replaceChildren(el('div', '', state.contextError || 'Нет данных о кластере.'));
		if (state.contextCanStartRas) {
			const startBtn = el('button', 'cs-btn cs-btn-primary cs-btn-sm', '▶ Запустить локальный RAS');
			startBtn.addEventListener('click', () => post({ type: 'startLocalRas', connectionId: state.activeConnectionId }));
			stateBox.appendChild(startBtn);
		}
		stateBox.classList.remove('hidden');
		wrap.classList.add('hidden');
		return;
	}

	const q = state.ibSearch.trim().toLowerCase();
	const filtered = state.infobases.filter((ib) => {
		if (q && !(ib.name + ' ' + (ib.descr || '')).toLowerCase().includes(q)) { return false; }
		if (state.ibFilter === 'locked') { return Boolean(ib.state && (ib.state.sessionsDeny || ib.state.scheduledJobsDeny)); }
		if (state.ibFilter === 'withCreds') { return Boolean(ib.boundSetId); }
		if (state.ibFilter === 'withoutCreds') { return !ib.boundSetId; }
		return true;
	});

	if (filtered.length === 0) {
		stateBox.replaceChildren(el('div', '', 'Информационные базы не найдены.'));
		stateBox.classList.remove('hidden');
		wrap.classList.add('hidden');
		return;
	}

	stateBox.classList.add('hidden');
	wrap.classList.remove('hidden');
	const ibSets = state.sets.filter((s) => s.kind === 'infobase');

	for (const ib of filtered) {
		const tr = el('tr');
		tr.appendChild(el('td', '', ib.name));
		tr.appendChild(el('td', 'cs-muted-label', ib.descr || '—'));

		const sessTd = el('td');
		if (!ib.hasStatus) {
			sessTd.appendChild(el('span', 'cs-pill', '—'));
		} else if (ib.state && ib.state.sessionsDeny) {
			sessTd.appendChild(el('span', 'cs-pill is-danger', 'Запрещено'));
		} else {
			sessTd.appendChild(el('span', 'cs-pill is-ok', 'Открыто'));
		}
		tr.appendChild(sessTd);

		const jobsTd = el('td');
		if (!ib.hasStatus) {
			jobsTd.appendChild(el('span', 'cs-pill', '—'));
		} else if (ib.state && ib.state.scheduledJobsDeny) {
			jobsTd.appendChild(el('span', 'cs-pill is-warn', 'Запрещены'));
		} else {
			jobsTd.appendChild(el('span', 'cs-pill is-ok', 'Вкл'));
		}
		tr.appendChild(jobsTd);

		// Inline credential picker
		const credTd = el('td');
		const credWrap = el('div', 'cs-inline-cred');
		const sel = el('select', 'cs-select');
		const noneOpt = el('option', '', '— не задан —');
		noneOpt.value = '';
		sel.appendChild(noneOpt);
		for (const s of ibSets) {
			const opt = el('option', '', s.name + ' (' + s.user + ')');
			opt.value = s.id;
			opt.selected = ib.boundSource === 'explicit' && ib.boundSetId === s.id;
			sel.appendChild(opt);
		}
		sel.addEventListener('change', () => {
			post({ type: 'assignInfobaseSetInline', infobaseId: ib.id, infobaseName: ib.name, setId: sel.value });
		});
		credWrap.appendChild(sel);
		if (ib.boundSource === 'clusterDefault' || ib.boundSource === 'connectionDefault') {
			const tag = ib.boundSource === 'clusterDefault' ? 'по умолч. кластера' : 'по умолч. сервера';
			credWrap.appendChild(el('span', 'cs-pill is-info', tag + ': ' + (ib.boundSetName || '')));
		}
		credTd.appendChild(credWrap);
		tr.appendChild(credTd);

		const actTd = el('td', 'cs-col-actions');
		const acts = el('div', 'cs-row-actions');
		const lockBtn = el('button', 'cs-btn cs-btn-sm', ib.state && ib.state.sessionsDeny ? '🔓' : '🔒');
		lockBtn.title = ib.state && ib.state.sessionsDeny ? 'Разрешить сеансы' : 'Запретить сеансы';
		lockBtn.addEventListener('click', () => post({ type: ib.state && ib.state.sessionsDeny ? 'unlockSessions' : 'lockSessions', infobaseId: ib.id, infobaseName: ib.name }));

		const jobBtn = el('button', 'cs-btn cs-btn-sm', ib.state && ib.state.scheduledJobsDeny ? '▶' : '⏸');
		jobBtn.title = ib.state && ib.state.scheduledJobsDeny ? 'Разрешить рег. задания' : 'Запретить рег. задания';
		jobBtn.addEventListener('click', () => post({ type: ib.state && ib.state.scheduledJobsDeny ? 'unlockJobs' : 'lockJobs', infobaseId: ib.id, infobaseName: ib.name }));

		const kickBtn = el('button', 'cs-btn cs-btn-sm', '⚡');
		kickBtn.title = 'Завершить все сеансы базы';
		kickBtn.addEventListener('click', () => post({ type: 'terminateInfobaseSessions', infobaseId: ib.id, infobaseName: ib.name }));

		const propBtn = el('button', 'cs-btn cs-btn-sm', '⚙');
		propBtn.title = 'Свойства базы';
		propBtn.addEventListener('click', () => post({
			type: 'openInspector',
			target: { kind: 'infobase', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, infobaseId: ib.id, infobaseName: ib.name },
		}));

		const delBtn = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '🗑');
		delBtn.title = 'Удалить базу из кластера';
		delBtn.addEventListener('click', () => post({ type: 'dropInfobase', infobaseId: ib.id, infobaseName: ib.name }));

		acts.append(lockBtn, jobBtn, kickBtn, propBtn, delBtn);
		actTd.appendChild(acts);
		tr.appendChild(actTd);
		tbody.appendChild(tr);
	}
}

function sortAndFilterActivityRows(rawRows, query, sortIdx, sortAsc) {
	const needle = query.trim().toLowerCase();
	const filtered = needle
		? rawRows.filter((r) => r.cells.some((c) => String(c.text || '').toLowerCase().includes(needle)))
		: rawRows;
	const sorted = filtered.slice().sort((a, b) => {
		const left = a.cells[sortIdx] ? a.cells[sortIdx].sort : '';
		const right = b.cells[sortIdx] ? b.cells[sortIdx].sort : '';
		if (typeof left === 'number' && typeof right === 'number') { return left - right; }
		return String(left).localeCompare(String(right), 'ru');
	});
	return sortAsc ? sorted : sorted.reverse();
}

function findInfobaseColIndex(columns) {
	if (!Array.isArray(columns)) { return -1; }
	return columns.findIndex((c) => c && (c.key === 'infobase' || c.key === 'infobase-name' || c.title === 'База'));
}

function rowInfobaseName(row, ibIdx) {
	if (ibIdx < 0 || !row || !Array.isArray(row.cells) || !row.cells[ibIdx]) { return ''; }
	return String(row.cells[ibIdx].text || '').trim();
}

function populateInfobaseFilterSelect(selectEl, rows, ibIdx, selectedValue) {
	if (!selectEl) { return ''; }
	const counts = new Map();
	for (const ib of state.infobases || []) {
		if (ib && ib.name) { counts.set(String(ib.name), 0); }
	}
	if (ibIdx >= 0) {
		for (const row of rows || []) {
			const name = rowInfobaseName(row, ibIdx);
			if (name) { counts.set(name, (counts.get(name) || 0) + 1); }
		}
	}
	const names = [...counts.keys()].sort((a, b) => a.localeCompare(b, 'ru'));
	const nextSelected = selectedValue && counts.has(selectedValue) ? selectedValue : '';
	selectEl.replaceChildren();
	const allOpt = el('option', '', 'Все базы (' + (rows ? rows.length : 0) + ')');
	allOpt.value = '';
	allOpt.selected = nextSelected === '';
	selectEl.appendChild(allOpt);
	for (const name of names) {
		const opt = el('option', '', name + ' (' + (counts.get(name) || 0) + ')');
		opt.value = name;
		opt.selected = nextSelected === name;
		selectEl.appendChild(opt);
	}
	return nextSelected;
}

function renderSessionsTab() {
	const stateBox = document.getElementById('sessState');
	const wrap = document.getElementById('sessTableWrap');
	const head = document.getElementById('sessTableHead');
	const body = document.getElementById('sessTableBody');
	const bulkBtn = document.getElementById('btnSessBulkTerminate');
	const ibSelect = document.getElementById('sessInfobaseFilter');
	head.replaceChildren();
	body.replaceChildren();

	const ibIdx = findInfobaseColIndex(state.sessionColumns);
	state.sessInfobaseFilter = populateInfobaseFilterSelect(ibSelect, state.sessions, ibIdx, state.sessInfobaseFilter);

	let filtered = state.sessions;
	if (state.sessInfobaseFilter && ibIdx >= 0) {
		filtered = filtered.filter((r) => rowInfobaseName(r, ibIdx) === state.sessInfobaseFilter);
	}
	if (state.sessFilter === 'blocked') {
		filtered = filtered.filter((r) => r.cells.some((c) => String(c.text).toLowerCase().includes('блок')));
	} else if (state.sessFilter === 'hibernate') {
		filtered = filtered.filter((r) => r.cells.some((c) => String(c.text).toLowerCase().includes('спящ')));
	}
	const rows = sortAndFilterActivityRows(filtered, state.sessSearch, state.sessSortIdx, state.sessSortAsc);
	document.getElementById('sessCount').textContent = rows.length + ' из ' + state.sessions.length;
	bulkBtn.classList.toggle('hidden', state.sessPicked.size === 0);
	if (state.sessPicked.size > 0) {
		bulkBtn.textContent = 'Завершить выбранные (' + state.sessPicked.size + ')';
	}

	if (rows.length === 0) {
		stateBox.textContent = state.contextOk ? 'Активных сеансов нет.' : (state.contextError || 'Кластер не загружен.');
		stateBox.classList.remove('hidden');
		wrap.classList.add('hidden');
		return;
	}
	stateBox.classList.add('hidden');
	wrap.classList.remove('hidden');

	const htr = el('tr');
	state.sessionColumns.forEach((col, idx) => {
		const isNum = col.kind === 'number' || col.kind === 'bytes' || col.kind === 'millis';
		const th = el('th', isNum ? 'num' : '', col.title + (idx === state.sessSortIdx ? (state.sessSortAsc ? ' ▲' : ' ▼') : ''));
		th.addEventListener('click', () => {
			if (state.sessSortIdx === idx) { state.sessSortAsc = !state.sessSortAsc; }
			else { state.sessSortIdx = idx; state.sessSortAsc = true; }
			renderSessionsTab();
		});
		htr.appendChild(th);
	});
	htr.appendChild(el('th', 'cs-col-actions', 'Действия'));
	head.appendChild(htr);

	for (const row of rows) {
		const tr = el('tr', state.sessPicked.has(row.id) ? 'picked' : '');
		tr.addEventListener('click', (event) => {
			if (event.target.closest('button')) { return; }
			if (event.ctrlKey || event.metaKey) {
				if (state.sessPicked.has(row.id)) { state.sessPicked.delete(row.id); } else { state.sessPicked.add(row.id); }
			} else {
				state.sessPicked = new Set([row.id]);
			}
			renderSessionsTab();
		});
		row.cells.forEach((cell, cIdx) => {
			const col = state.sessionColumns[cIdx];
			const isNum = col && (col.kind === 'number' || col.kind === 'bytes' || col.kind === 'millis');
			tr.appendChild(el('td', isNum ? 'num' : '', cell.text));
		});
		const actTd = el('td', 'cs-col-actions');
		const acts = el('div', 'cs-row-actions');
		const propBtn = el('button', 'cs-btn cs-btn-sm', '⚙');
		propBtn.title = 'Свойства сеанса';
		propBtn.addEventListener('click', () => post({
			type: 'openInspector',
			target: { kind: 'session', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, sessionId: row.id, title: row.label },
		}));
		const intBtn = el('button', 'cs-btn cs-btn-sm', 'Прервать');
		intBtn.addEventListener('click', () => post({ type: 'interruptSession', id: row.id, label: row.label }));
		const termBtn = el('button', 'cs-btn cs-btn-sm cs-btn-danger', 'Завершить');
		termBtn.addEventListener('click', () => post({ type: 'terminateSession', id: row.id, label: row.label }));
		acts.append(propBtn, intBtn, termBtn);
		actTd.appendChild(acts);
		tr.appendChild(actTd);
		body.appendChild(tr);
	}
}

function renderConnectionsLocksTab() {
	const stateBox = document.getElementById('clState');
	const wrap = document.getElementById('clTableWrap');
	const head = document.getElementById('clTableHead');
	const body = document.getElementById('clTableBody');
	const bulkBtn = document.getElementById('btnClBulkDisconnect');
	head.replaceChildren();
	body.replaceChildren();

	const isConn = state.subTab === 'connections';
	const cols = isConn ? state.connectionColumns : state.lockColumns;
	const srcRows = isConn ? state.connectionsData : state.locks;
	const ibIdx = findInfobaseColIndex(cols);
	state.clInfobaseFilter = populateInfobaseFilterSelect(
		document.getElementById('clInfobaseFilter'),
		srcRows,
		ibIdx,
		state.clInfobaseFilter
	);
	const ibFiltered = state.clInfobaseFilter && ibIdx >= 0
		? srcRows.filter((r) => rowInfobaseName(r, ibIdx) === state.clInfobaseFilter)
		: srcRows;
	const rows = sortAndFilterActivityRows(ibFiltered, state.clSearch, state.clSortIdx, state.clSortAsc);
	document.getElementById('clCount').textContent = rows.length + ' из ' + srcRows.length;
	bulkBtn.classList.toggle('hidden', !isConn || state.clPicked.size === 0);
	if (isConn && state.clPicked.size > 0) {
		bulkBtn.textContent = 'Разорвать выбранные (' + state.clPicked.size + ')';
	}

	if (rows.length === 0) {
		stateBox.textContent = isConn ? 'Соединений нет.' : 'Блокировок нет.';
		stateBox.classList.remove('hidden');
		wrap.classList.add('hidden');
		return;
	}
	stateBox.classList.add('hidden');
	wrap.classList.remove('hidden');

	const htr = el('tr');
	cols.forEach((col, idx) => {
		const isNum = col.kind === 'number' || col.kind === 'bytes' || col.kind === 'millis';
		const th = el('th', isNum ? 'num' : '', col.title + (idx === state.clSortIdx ? (state.clSortAsc ? ' ▲' : ' ▼') : ''));
		th.addEventListener('click', () => {
			if (state.clSortIdx === idx) { state.clSortAsc = !state.clSortAsc; }
			else { state.clSortIdx = idx; state.clSortAsc = true; }
			renderConnectionsLocksTab();
		});
		htr.appendChild(th);
	});
	if (isConn) { htr.appendChild(el('th', 'cs-col-actions', 'Действия')); }
	head.appendChild(htr);

	for (const row of rows) {
		const tr = el('tr', isConn && state.clPicked.has(row.id) ? 'picked' : '');
		if (isConn) {
			tr.addEventListener('click', (event) => {
				if (event.target.closest('button')) { return; }
				if (event.ctrlKey || event.metaKey) {
					if (state.clPicked.has(row.id)) { state.clPicked.delete(row.id); } else { state.clPicked.add(row.id); }
				} else {
					state.clPicked = new Set([row.id]);
				}
				renderConnectionsLocksTab();
			});
		}
		row.cells.forEach((cell, cIdx) => {
			const col = cols[cIdx];
			const isNum = col && (col.kind === 'number' || col.kind === 'bytes' || col.kind === 'millis');
			tr.appendChild(el('td', isNum ? 'num' : '', cell.text));
		});
		if (isConn) {
			const actTd = el('td', 'cs-col-actions');
			const acts = el('div', 'cs-row-actions');
			const propBtn = el('button', 'cs-btn cs-btn-sm', '⚙');
			propBtn.addEventListener('click', () => post({
				type: 'openInspector',
				target: { kind: 'connection', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, connectionItemId: row.id, title: row.label },
			}));
			const discBtn = el('button', 'cs-btn cs-btn-sm cs-btn-danger', 'Разорвать');
			discBtn.addEventListener('click', () => post({ type: 'disconnectConnection', id: row.id, processId: row.processId, label: row.label }));
			acts.append(propBtn, discBtn);
			actTd.appendChild(acts);
			tr.appendChild(actTd);
		}
		body.appendChild(tr);
	}
}

function renderInfraTab() {
	const grid = document.getElementById('infraGrid');
	grid.replaceChildren();

	// 1. Рабочие серверы
	const srvCard = el('div', 'cs-card');
	srvCard.appendChild(el('div', 'cs-card-head')).appendChild(el('h3', '', 'Рабочие серверы (' + state.servers.length + ')'));
	if (state.servers.length === 0) {
		srvCard.appendChild(el('div', 'cs-muted-label', 'Серверы не загружены.'));
	} else {
		for (const srv of state.servers) {
			const row = el('div', 'cs-binding-row');
			row.appendChild(el('span', '', (srv.name || srv.host) + ' · ' + srv.host + (srv.port ? ':' + srv.port : '') + (srv.using === 'main' ? ' (центральный)' : '')));
			const btn = el('button', 'cs-btn cs-btn-sm', 'Свойства');
			btn.addEventListener('click', () => post({
				type: 'openInspector',
				target: { kind: 'server', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, serverId: srv.id, title: srv.name || srv.host },
			}));
			row.appendChild(btn);
			srvCard.appendChild(row);
		}
	}
	grid.appendChild(srvCard);

	// 2. Рабочие процессы
	const procCard = el('div', 'cs-card');
	procCard.appendChild(el('div', 'cs-card-head')).appendChild(el('h3', '', 'Рабочие процессы (' + state.processes.length + ')'));
	if (state.processes.length === 0) {
		procCard.appendChild(el('div', 'cs-muted-label', 'Рабочие процессы не найдены.'));
	} else {
		for (const p of state.processes) {
			const row = el('div', 'cs-binding-row');
			const main = el('div', 'cs-binding-row-main');
			main.appendChild(el('span', 'cs-pill ' + (p.running ? 'is-ok' : 'is-danger'), p.running ? 'Работает' : 'Стоп'));
			main.appendChild(el('span', '', p.host + ':' + p.port + ' · pid ' + (p.pid || '—') + ' · ' + formatBytes(p.memorySize)));
			row.appendChild(main);
			const acts = el('div', 'cs-row-actions');
			const propBtn = el('button', 'cs-btn cs-btn-sm', '⚙');
			propBtn.addEventListener('click', () => post({
				type: 'openInspector',
				target: { kind: 'process', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, processId: p.id, title: p.host + ':' + p.port },
			}));
			const offBtn = el('button', 'cs-btn cs-btn-sm cs-btn-danger', 'Выключить');
			offBtn.addEventListener('click', () => post({ type: 'turnOffProcess', processId: p.id, label: p.host + ':' + p.port }));
			acts.append(propBtn, offBtn);
			row.appendChild(acts);
			procCard.appendChild(row);
		}
	}
	grid.appendChild(procCard);

	// 3. Менеджеры кластера
	const mgrCard = el('div', 'cs-card');
	mgrCard.appendChild(el('div', 'cs-card-head')).appendChild(el('h3', '', 'Менеджеры кластера (' + state.managers.length + ')'));
	for (const m of state.managers) {
		const row = el('div', 'cs-binding-row');
		row.appendChild(el('span', '', (m.descr || m.host + ':' + m.port) + (m.using === 'main' ? ' (главный)' : '')));
		const btn = el('button', 'cs-btn cs-btn-sm', '⚙');
		btn.addEventListener('click', () => post({
			type: 'openInspector',
			target: { kind: 'manager', connectionId: state.activeConnectionId, clusterId: state.activeClusterId, managerId: m.id, title: m.descr || m.host },
		}));
		row.appendChild(btn);
		mgrCard.appendChild(row);
	}
	grid.appendChild(mgrCard);

	// 4. Администраторы кластера и центрального сервера
	const renderAdminCard = (title, list, clusterId) => {
		const card = el('div', 'cs-card');
		const head = el('div', 'cs-card-head');
		head.appendChild(el('h3', '', title + ' (' + list.length + ')'));
		const addBtn = el('button', 'cs-btn cs-btn-sm cs-btn-primary', '+ Добавить');
		addBtn.addEventListener('click', () => post({
			type: 'openInspector',
			target: { kind: 'admin', connectionId: state.activeConnectionId, clusterId },
		}));
		head.appendChild(addBtn);
		card.appendChild(head);
		if (list.length === 0) {
			card.appendChild(el('div', 'cs-muted-label', 'Список пуст (или недостаточно прав для просмотра).'));
		} else {
			for (const a of list) {
				const row = el('div', 'cs-binding-row');
				row.appendChild(el('span', '', a.name + (a.descr ? ' · ' + a.descr : '')));
				const acts = el('div', 'cs-row-actions');
				const editBtn = el('button', 'cs-btn cs-btn-sm', '⚙');
				editBtn.addEventListener('click', () => post({
					type: 'openInspector',
					target: { kind: 'admin', connectionId: state.activeConnectionId, clusterId, admin: a },
				}));
				const delBtn = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '✕');
				delBtn.addEventListener('click', () => post({ type: 'removeAdmin', clusterId, name: a.name }));
				acts.append(editBtn, delBtn);
				row.appendChild(acts);
				card.appendChild(row);
			}
		}
		return card;
	};
	grid.appendChild(renderAdminCard('Администраторы кластера', state.clusterAdmins, state.activeClusterId));
	grid.appendChild(renderAdminCard('Администраторы центрального сервера', state.agentAdmins, undefined));
}

function makeField(labelText, control) {
	const lbl = el('label', '', labelText);
	return [lbl, control];
}

function renderConnectionsTab() {
	const list = document.getElementById('connList');
	list.replaceChildren();
	for (const c of state.connections) {
		const card = el('div', 'cs-list-card' + (c.id === state.selectedConnId ? ' is-active' : ''));
		const dotClass = c.rasConflict ? 'is-fail' : c.rasStatus === 'owned' ? 'is-ok' : c.rasStatus === 'external' ? 'is-info' : 'is-fail';
		card.appendChild(el('span', 'cs-dot ' + dotClass));
		const meta = el('div', 'cs-list-meta');
		meta.appendChild(el('div', 'cs-list-title', c.name));
		meta.appendChild(el('div', 'cs-list-sub', formatConnAddress(c)));
		card.appendChild(meta);
		if (c.rasConflict) {
			card.appendChild(el('span', 'cs-pill is-danger', 'Конфликт порта'));
		}
		card.addEventListener('click', () => {
			state.selectedConnId = c.id;
			state.connDraft = Object.assign({}, c);
			state.diagResult = null;
			renderConnectionsTab();
		});
		list.appendChild(card);
	}

	const pane = document.getElementById('connDetailPane');
	pane.replaceChildren();
	if (!state.connDraft) {
		pane.appendChild(el('div', 'cs-empty-card', 'Выберите подключение слева или нажмите «+ Новый».'));
		return;
	}
	const d = state.connDraft;
	const savedConn = state.connections.find((c) => c.id === d.id);
	const rasStatus = savedConn?.rasStatus;
	const rasConflict = savedConn?.rasConflict || '';
	const isProxy = d.rasMode === 'localProxy';

	const card = el('div', 'cs-card');
	const head = el('div', 'cs-card-head');
	head.appendChild(el('h3', '', d.id ? 'Подключение: ' + (d.name || d.ragentHost || d.host) : 'Новое подключение к RAS'));
	if (rasConflict) { head.appendChild(el('span', 'cs-pill is-danger', 'Конфликт порта')); }
	else if (rasStatus === 'owned') { head.appendChild(el('span', 'cs-pill is-ok', 'RAS локальный')); }
	else if (rasStatus === 'external') { head.appendChild(el('span', 'cs-pill is-info', 'RAS подключён')); }
	else if (d.id) { head.appendChild(el('span', 'cs-pill is-danger', 'Не отвечает')); }
	card.appendChild(head);

	const grid = el('div', 'cs-form-grid');
	const nameInp = el('input', 'cs-input'); nameInp.type = 'text'; nameInp.value = d.name || ''; nameInp.placeholder = 'Например: DEMOAI27 (локальный)';
	nameInp.addEventListener('input', () => { d.name = nameInp.value; });
	grid.append(...makeField('Название', nameInp));

	const modeGroup = el('div', 'cs-seg-group');
	const directBtn = el('button', 'cs-seg' + (!isProxy ? ' is-active' : ''), 'Прямой RAS');
	directBtn.type = 'button';
	directBtn.addEventListener('click', () => {
		if (d.rasMode !== 'localProxy') { return; }
		d.rasMode = 'direct';
		if (d.ragentHost) { d.host = d.ragentHost; }
		renderConnectionsTab();
	});
	const proxyBtn = el('button', 'cs-seg' + (isProxy ? ' is-active' : ''), 'Локальный RAS-прокси → ragent');
	proxyBtn.type = 'button';
	proxyBtn.addEventListener('click', () => {
		if (d.rasMode === 'localProxy') { return; }
		d.rasMode = 'localProxy';
		if (!d.ragentHost && d.host) { d.ragentHost = d.host; }
		if (isLikelyRagentPort(d.port)) {
			d.ragentPort = Number(d.port);
			d.port = suggestRasPort(d.port);
			post({ type: 'suggestFreeRasPort', preferredPort: d.port, excludeConnectionId: d.id });
		} else {
			d.ragentPort = d.ragentPort || inferRagentPort(d.port || state.defaultPort);
			if (d.ragentHost && !isLocalHost(d.ragentHost)) {
				post({ type: 'suggestFreeRasPort', preferredPort: d.port || state.defaultPort, excludeConnectionId: d.id });
			}
		}
		d.host = '127.0.0.1';
		renderConnectionsTab();
	});
	modeGroup.append(directBtn, proxyBtn);
	grid.append(...makeField('Режим подключения', modeGroup));

	if (isProxy) {
		const ragentWrap = el('div', 'cs-addr-row');
		const ragentHostInp = el('input', 'cs-input'); ragentHostInp.type = 'text'; ragentHostInp.value = d.ragentHost || ''; ragentHostInp.placeholder = 'srv-1c.example.local';
		const ragentPortInp = el('input', 'cs-input'); ragentPortInp.type = 'number'; ragentPortInp.value = String(d.ragentPort || inferRagentPort(d.port || state.defaultPort)); ragentPortInp.placeholder = '2040';
		const proxyHint = el('div', 'cs-field-hint');
		const updateProxyHint = () => {
			const rh = (d.ragentHost || '').trim() || '<ragentHost>';
			const rp = d.ragentPort || inferRagentPort(d.port || state.defaultPort);
			const lp = d.port || state.defaultPort;
			proxyHint.textContent = 'ras cluster --port=' + lp + ' ' + rh + ':' + rp + '  →  rac к 127.0.0.1:' + lp;
		};
		ragentHostInp.addEventListener('input', () => { d.ragentHost = ragentHostInp.value; updateProxyHint(); });
		ragentPortInp.addEventListener('input', () => { d.ragentPort = Number(ragentPortInp.value) || 0; updateProxyHint(); });
		ragentWrap.append(ragentHostInp, ragentPortInp);
		grid.append(...makeField('Центральный сервер (ragent)', ragentWrap));

		const portWrap = el('div', 'cs-port-row');
		const portInp = el('input', 'cs-input'); portInp.type = 'number'; portInp.value = String(d.port || state.defaultPort);
		portInp.addEventListener('input', () => { d.port = Number(portInp.value) || state.defaultPort; updateProxyHint(); });
		const pickPortBtn = el('button', 'cs-btn', 'Подобрать');
		pickPortBtn.type = 'button';
		pickPortBtn.addEventListener('click', () => {
			post({ type: 'suggestFreeRasPort', preferredPort: d.port || state.defaultPort, excludeConnectionId: d.id });
		});
		portWrap.append(portInp, pickPortBtn);
		grid.append(...makeField('Локальный порт RAS (127.0.0.1)', portWrap));

		updateProxyHint();
		grid.appendChild(proxyHint);
	} else {
		const addrWrap = el('div', 'cs-addr-row');
		const hostInp = el('input', 'cs-input'); hostInp.type = 'text'; hostInp.value = d.host || ''; hostInp.placeholder = '127.0.0.1';
		hostInp.addEventListener('input', () => { d.host = hostInp.value; });
		const portInp = el('input', 'cs-input'); portInp.type = 'number'; portInp.value = String(d.port || state.defaultPort);
		const ragentPortInp = el('input', 'cs-input'); ragentPortInp.type = 'number';
		ragentPortInp.value = d.ragentPort ? String(d.ragentPort) : '';
		ragentPortInp.placeholder = 'Авто (' + inferRagentPort(d.port || state.defaultPort) + ')';
		portInp.addEventListener('input', () => {
			d.port = Number(portInp.value) || state.defaultPort;
			ragentPortInp.placeholder = 'Авто (' + inferRagentPort(d.port) + ')';
		});
		ragentPortInp.addEventListener('input', () => {
			d.ragentPort = ragentPortInp.value.trim() ? Number(ragentPortInp.value) : undefined;
		});
		addrWrap.append(hostInp, portInp);
		grid.append(...makeField('Адрес и порт RAS', addrWrap));
		grid.append(...makeField('Порт ragent (опц.)', ragentPortInp));
	}

	const verInp = el('input', 'cs-input'); verInp.type = 'text'; verInp.value = d.platformVersion || ''; verInp.placeholder = state.versions[0] ? 'Авто (' + state.versions[0] + ')' : '8.3.27';
	verInp.setAttribute('list', 'csPlatformVersions');
	verInp.addEventListener('input', () => { d.platformVersion = verInp.value; });
	const dl = el('datalist'); dl.id = 'csPlatformVersions';
	for (const v of state.versions) { const o = el('option'); o.value = v; dl.appendChild(o); }
	grid.append(...makeField('Версия платформы (опц.)', verInp));
	card.appendChild(grid);
	card.appendChild(dl);

	if (rasConflict) {
		const warnBox = el('div', 'cs-diag-box');
		warnBox.appendChild(el('div', 'cs-diag-fail', rasConflict));
		const fixBtn = el('button', 'cs-btn', 'Подобрать свободный порт');
		fixBtn.type = 'button';
		fixBtn.addEventListener('click', () => {
			post({ type: 'suggestFreeRasPort', preferredPort: (d.port || state.defaultPort) + 1, excludeConnectionId: d.id });
		});
		warnBox.appendChild(fixBtn);
		card.appendChild(warnBox);
	}

	// Direct access roles card right on the server!
	const accCard = el('div', 'cs-card');
	accCard.appendChild(el('div', 'cs-card-head')).appendChild(el('h3', '', 'Учётные данные по умолчанию для этого сервера'));
	const accGrid = el('div', 'cs-form-grid');
	const makeRoleSelect = (role, key, label) => {
		const sel = el('select', 'cs-select');
		const none = el('option', '', 'не использовать'); none.value = ''; sel.appendChild(none);
		for (const s of state.sets.filter((x) => x.kind === role)) {
			const opt = el('option', '', s.name + ' (' + s.user + ')');
			opt.value = s.id;
			opt.selected = d[key] === s.id;
			sel.appendChild(opt);
		}
		sel.addEventListener('change', () => { d[key] = sel.value; });
		accGrid.append(...makeField(label, sel));
	};
	makeRoleSelect('cluster', 'clusterSetId', 'Администратор кластера');
	makeRoleSelect('agent', 'agentSetId', 'Администратор центрального сервера');
	makeRoleSelect('infobase', 'defaultInfobaseSetId', 'Администратор ИБ по умолчанию');
	accCard.appendChild(accGrid);

	const btnRow = el('div', 'cs-btn-row');
	const saveBtn = el('button', 'cs-btn cs-btn-primary', 'Сохранить подключение');
	saveBtn.addEventListener('click', () => post({ type: 'saveConnection', data: d }));
	const checkBtn = el('button', 'cs-btn', 'Проверить (4 шага)');
	checkBtn.addEventListener('click', () => {
		state.diagResult = { pending: true, message: 'Выполняю диагностику…', steps: [] };
		renderConnectionsTab();
		post({ type: 'checkConnection', data: d });
	});
	const isLocalTarget = isProxy || isLocalHost(d.host);
	const rasBtnLabel = rasStatus === 'owned'
		? '■ Остановить локальный RAS'
		: isLocalTarget
			? '▶ Запустить локальный RAS'
			: '▶ Локальный RAS-прокси';
	const rasBtn = el('button', 'cs-btn', rasBtnLabel);
	rasBtn.addEventListener('click', () => {
		if (rasStatus === 'owned') { post({ type: 'stopLocalRas', port: d.port }); }
		else {
			post({
				type: 'startLocalRas',
				connectionId: d.id,
				host: d.host,
				port: d.port,
				rasMode: d.rasMode || 'direct',
				ragentHost: d.ragentHost,
				ragentPort: d.ragentPort,
				platformVersion: d.platformVersion,
			});
		}
	});
	btnRow.append(saveBtn, checkBtn, rasBtn);
	if (d.id) {
		const delBtn = el('button', 'cs-btn cs-btn-danger', 'Удалить');
		delBtn.addEventListener('click', () => post({ type: 'deleteConnection', id: d.id }));
		btnRow.appendChild(delBtn);
	}
	card.appendChild(btnRow);

	if (state.diagResult) {
		const box = el('div', 'cs-diag-box');
		box.appendChild(el('div', state.diagResult.pending ? '' : (state.diagResult.ok ? 'cs-diag-ok' : 'cs-diag-fail'), state.diagResult.message));
		for (const step of state.diagResult.steps || []) {
			const row = el('div', 'cs-diag-step');
			row.appendChild(el('span', step.ok ? 'cs-diag-ok' : 'cs-diag-fail', step.ok ? '✓' : '✗'));
			row.appendChild(el('span', '', step.step + '. ' + step.name + ': ' + step.detail));
			box.appendChild(row);
		}
		card.appendChild(box);
	}

	pane.append(card, accCard);
}

function renderCredentialsTab() {
	const list = document.getElementById('setList');
	list.replaceChildren();
	const envBtn = document.getElementById('btnImportEnvSet');
	envBtn.disabled = !state.hasEnvCandidate;
	envBtn.title = state.hasEnvCandidate ? 'Создать набор из .env: ' + state.envCandidateLabel : 'В .env не заданы DEV_IB_CONNECTION / DEV_IB_USER';

	const filtered = state.sets.filter((s) => state.setRoleFilter === 'all' || s.kind === state.setRoleFilter);
	for (const s of filtered) {
		const card = el('div', 'cs-list-card' + (s.id === state.selectedSetId ? ' is-active' : ''));
		const dot = el('span', 'cs-dot');
		dot.style.background = state.setColors[s.kind] || '';
		card.appendChild(dot);
		const meta = el('div', 'cs-list-meta');
		meta.appendChild(el('div', 'cs-list-title', s.name));
		meta.appendChild(el('div', 'cs-list-sub', s.user + ' · привязок: ' + s.bindingCount));
		card.appendChild(meta);
		const chk = state.setCheckResults[s.id];
		if (chk) {
			card.appendChild(el('span', 'cs-pill ' + (chk.ok ? 'is-ok' : 'is-danger'), chk.ok ? '✓' : '✗'));
		}
		card.addEventListener('click', () => {
			state.selectedSetId = s.id;
			state.setDraft = Object.assign({}, s, { password: '' });
			renderCredentialsTab();
		});
		list.appendChild(card);
	}

	const pane = document.getElementById('setDetailPane');
	pane.replaceChildren();
	if (!state.setDraft) {
		pane.appendChild(el('div', 'cs-empty-card', 'Выберите набор слева, создайте новый или импортируйте из .env.'));
		return;
	}
	const d = state.setDraft;
	const card = el('div', 'cs-card');
	const head = el('div', 'cs-card-head');
	head.appendChild(el('h3', '', d.id ? 'Набор: ' + (d.name || d.user) : 'Новый набор учётных данных'));
	const roleTitle = d.kind === 'cluster' ? 'Администратор кластера' : d.kind === 'agent' ? 'Администратор центр. сервера' : 'Администратор ИБ';
	head.appendChild(el('span', 'cs-pill is-info', roleTitle));
	card.appendChild(head);

	const grid = el('div', 'cs-form-grid');
	const nameInp = el('input', 'cs-input'); nameInp.type = 'text'; nameInp.value = d.name || '';
	nameInp.addEventListener('input', () => { d.name = nameInp.value; });
	const roleSel = el('select', 'cs-select');
	for (const [val, txt] of [['infobase', 'Администратор ИБ'], ['cluster', 'Администратор кластера'], ['agent', 'Администратор центрального сервера']]) {
		const o = el('option', '', txt); o.value = val; o.selected = d.kind === val; roleSel.appendChild(o);
	}
	roleSel.addEventListener('change', () => { d.kind = roleSel.value; });
	const userInp = el('input', 'cs-input'); userInp.type = 'text'; userInp.value = d.user || '';
	userInp.addEventListener('input', () => { d.user = userInp.value; });
	const pwdInp = el('input', 'cs-input'); pwdInp.type = 'password'; pwdInp.value = d.password || '';
	pwdInp.placeholder = d.hasPassword ? 'сохранён, оставьте пустым' : 'не задан';
	pwdInp.addEventListener('input', () => { d.password = pwdInp.value; });

	grid.append(...makeField('Название', nameInp));
	grid.append(...makeField('Роль', roleSel));
	grid.append(...makeField('Пользователь', userInp));
	grid.append(...makeField('Пароль', pwdInp));
	card.appendChild(grid);

	const btnRow = el('div', 'cs-btn-row');
	const saveBtn = el('button', 'cs-btn cs-btn-primary', 'Сохранить');
	saveBtn.addEventListener('click', () => post({ type: 'saveSet', data: d }));
	const chkBtn = el('button', 'cs-btn', 'Проверить');
	chkBtn.addEventListener('click', () => post({ type: 'checkSet', data: d }));
	btnRow.append(saveBtn, chkBtn);
	if (d.id) {
		const delBtn = el('button', 'cs-btn cs-btn-danger', 'Удалить');
		delBtn.addEventListener('click', () => post({ type: 'deleteSet', id: d.id }));
		btnRow.appendChild(delBtn);
	}
	card.appendChild(btnRow);

	const chkRes = d.id ? state.setCheckResults[d.id] : null;
	if (chkRes) {
		card.appendChild(el('div', 'cs-pill ' + (chkRes.ok ? 'is-ok' : 'is-danger'), chkRes.message));
	}

	pane.appendChild(card);

	// Bindings 2.0 card
	if (d.id) {
		const bindCard = el('div', 'cs-card');
		const bHead = el('div', 'cs-card-head');
		bHead.appendChild(el('h3', '', 'Привязки 2.0'));
		if (d.kind === 'infobase' || d.kind === 'cluster') {
			const openBtn = el('button', 'cs-btn cs-btn-primary cs-btn-sm', d.kind === 'cluster' ? 'Привязать кластеры…' : 'Привязать базы / дефолт…');
			openBtn.addEventListener('click', () => post({ type: 'openBindingDrawer', setId: d.id, mode: d.kind === 'cluster' ? 'cluster' : 'infobase' }));
			bHead.appendChild(openBtn);
		}
		bindCard.appendChild(bHead);

		let any = false;
		if (d.kind === 'infobase') {
			for (const def of state.defaultBindings.filter((b) => b.setId === d.id)) {
				any = true;
				const row = el('div', 'cs-binding-row');
				const label = def.clusterId ? 'По умолч. для кластера: ' + (def.clusterName || def.clusterId) : 'По умолч. для сервера: ' + (def.connectionName || def.connectionId);
				row.appendChild(el('span', '', label));
				const rm = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '✕');
				rm.addEventListener('click', () => post({ type: 'unbindDefault', connectionId: def.connectionId, clusterId: def.clusterId, setId: d.id }));
				row.appendChild(rm);
				bindCard.appendChild(row);
			}
			for (const b of state.bindings.filter((x) => x.setId === d.id)) {
				any = true;
				const row = el('div', 'cs-binding-row');
				row.appendChild(el('span', '', (b.infobaseName || b.infobaseId) + (b.connectionName ? ' · ' + b.connectionName : '')));
				const rm = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '✕');
				rm.addEventListener('click', () => post({ type: 'unbindInfobase', connectionId: b.connectionId, infobaseId: b.infobaseId, setId: d.id }));
				row.appendChild(rm);
				bindCard.appendChild(row);
			}
		} else if (d.kind === 'cluster') {
			for (const b of state.clusterBindings.filter((x) => x.setId === d.id)) {
				any = true;
				const row = el('div', 'cs-binding-row');
				row.appendChild(el('span', '', (b.clusterName || b.clusterId) + (b.connectionName ? ' · ' + b.connectionName : '')));
				const rm = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '✕');
				rm.addEventListener('click', () => post({ type: 'unbindCluster', connectionId: b.connectionId, clusterId: b.clusterId, setId: d.id }));
				row.appendChild(rm);
				bindCard.appendChild(row);
			}
		} else {
			for (const b of state.serverBindings.filter((x) => x.setId === d.id && x.role === 'agent')) {
				any = true;
				const row = el('div', 'cs-binding-row');
				row.appendChild(el('span', '', b.connectionName));
				const rm = el('button', 'cs-btn cs-btn-sm cs-btn-danger', '✕');
				rm.addEventListener('click', () => post({ type: 'unbindServerAgent', connectionId: b.connectionId, setId: d.id }));
				row.appendChild(rm);
				bindCard.appendChild(row);
			}
		}
		if (!any) {
			bindCard.appendChild(el('div', 'cs-muted-label', 'Набор пока нигде не используется. Нажмите «Привязать…» выше — откроется мгновенный мультивыбор.'));
		}
		pane.appendChild(bindCard);
	}
}

function renderBindingDrawer() {
	const drawer = document.getElementById('bindingDrawer');
	const backdrop = document.getElementById('bindingBackdrop');
	drawer.classList.toggle('hidden', !state.bindingOpen);
	backdrop.classList.toggle('hidden', !state.bindingOpen);
	if (!state.bindingOpen) { return; }

	const set = state.sets.find((s) => s.id === state.bindingSetId);
	document.getElementById('bindingDrawerTitle').textContent = state.bindingMode === 'cluster' ? 'Привязка к кластерам' : 'Привязка баз (Binding Drawer 2.0)';
	document.getElementById('bindingDrawerSub').textContent = set ? 'Набор: ' + set.name + ' (' + set.user + ')' : '';
	const badge = document.getElementById('bindingStatusBadge');
	badge.className = 'cs-pill ' + (state.bindingRefreshing ? 'is-warn' : 'is-ok');
	badge.textContent = state.bindingRefreshing ? 'Опрос живых серверов…' : 'Готово';

	const body = document.getElementById('bindingDrawerBody');
	body.replaceChildren();
	const q = state.bindingSearch.trim().toLowerCase();

	for (const group of state.bindingGroups) {
		const gCard = el('div', 'cs-bind-group');
		const gHead = el('div', 'cs-card-head');
		gHead.appendChild(el('h3', '', group.connectionName + ' (' + group.host + ':' + group.port + ')'));
		if (state.bindingMode === 'infobase') {
			const connDefChk = el('input');
			connDefChk.type = 'checkbox';
			connDefChk.checked = state.bindingDefaultConns.get(group.connectionId)?.enabled === true;
			connDefChk.addEventListener('change', () => {
				state.bindingDefaultConns.set(group.connectionId, {
					connectionId: group.connectionId,
					connectionName: group.connectionName,
					enabled: connDefChk.checked,
				});
				updateBindingSummary();
			});
			const lbl = el('label', 'cs-bind-check-row');
			lbl.append(connDefChk, el('span', '', 'По умолчанию для всего сервера'));
			gHead.appendChild(lbl);
		}
		gCard.appendChild(gHead);

		if (group.clusters.length === 0) {
			const hintText = group.v8iHints.length > 0
				? 'Кластеры не опрошены (возможно RAS выключен). Базы в ibases.v8i: ' + group.v8iHints.join(', ')
				: 'Нет кэшированных кластеров (проверьте доступность RAS).';
			gCard.appendChild(el('div', 'cs-bind-hint', hintText));
		}

		for (const cl of group.clusters) {
			const clBox = el('div', 'cs-bind-cluster');
			const clHead = el('div', 'cs-card-head');
			clHead.appendChild(el('strong', '', cl.clusterName + (cl.port ? ' :' + cl.port : '')));

			if (state.bindingMode === 'cluster') {
				const key = group.connectionId + '::' + cl.clusterId;
				const chk = el('input'); chk.type = 'checkbox';
				chk.checked = state.bindingCheckedCluster.has(key);
				chk.addEventListener('change', () => {
					if (chk.checked) {
						state.bindingCheckedCluster.set(key, {
							connectionId: group.connectionId,
							clusterId: cl.clusterId,
							connectionName: group.connectionName,
							clusterName: cl.clusterName,
						});
					} else {
						state.bindingCheckedCluster.delete(key);
					}
					updateBindingSummary();
				});
				const lbl = el('label', 'cs-bind-check-row');
				lbl.append(chk, el('span', '', 'Назначить набор'));
				clHead.appendChild(lbl);
				clBox.appendChild(clHead);
			} else {
				const acts = el('div', 'cs-row-actions');
				const defKey = group.connectionId + '::' + cl.clusterId;
				const defChk = el('input'); defChk.type = 'checkbox';
				defChk.checked = state.bindingDefaultClusters.get(defKey)?.enabled === true;
				defChk.addEventListener('change', () => {
					state.bindingDefaultClusters.set(defKey, {
						connectionId: group.connectionId,
						clusterId: cl.clusterId,
						connectionName: group.connectionName,
						clusterName: cl.clusterName,
						enabled: defChk.checked,
					});
					updateBindingSummary();
				});
				const defLbl = el('label', 'cs-bind-check-row');
				defLbl.append(defChk, el('span', '', 'По умолч. для кластера'));

				const allBtn = el('button', 'cs-btn cs-btn-sm', 'Все');
				allBtn.addEventListener('click', () => {
					for (const ib of cl.infobases) {
						state.bindingCheckedIb.set(group.connectionId + '::' + ib.infobaseId, {
							connectionId: group.connectionId,
							clusterId: cl.clusterId,
							infobaseId: ib.infobaseId,
							connectionName: group.connectionName,
							infobaseName: ib.infobaseName,
						});
					}
					renderBindingDrawer();
				});
				const noneBtn = el('button', 'cs-btn cs-btn-sm', 'Снять');
				noneBtn.addEventListener('click', () => {
					for (const ib of cl.infobases) {
						state.bindingCheckedIb.delete(group.connectionId + '::' + ib.infobaseId);
					}
					renderBindingDrawer();
				});
				acts.append(defLbl, allBtn, noneBtn);
				clHead.appendChild(acts);
				clBox.appendChild(clHead);

				for (const ib of cl.infobases) {
					if (q && !(ib.infobaseName + ' ' + cl.clusterName + ' ' + group.connectionName).toLowerCase().includes(q)) {
						continue;
					}
					const key = group.connectionId + '::' + ib.infobaseId;
					const row = el('label', 'cs-bind-check-row');
					const chk = el('input'); chk.type = 'checkbox';
					chk.checked = state.bindingCheckedIb.has(key);
					chk.addEventListener('change', () => {
						if (chk.checked) {
							state.bindingCheckedIb.set(key, {
								connectionId: group.connectionId,
								clusterId: cl.clusterId,
								infobaseId: ib.infobaseId,
								connectionName: group.connectionName,
								infobaseName: ib.infobaseName,
							});
						} else {
							state.bindingCheckedIb.delete(key);
						}
						updateBindingSummary();
					});
					row.append(chk, el('span', '', ib.infobaseName));
					if (ib.boundSetName && ib.boundSetId !== state.bindingSetId) {
						row.appendChild(el('span', 'cs-pill', 'сейчас: ' + ib.boundSetName));
					}
					clBox.appendChild(row);
				}
			}
			gCard.appendChild(clBox);
		}
		body.appendChild(gCard);
	}
	updateBindingSummary();
}

function updateBindingSummary() {
	const count = state.bindingMode === 'cluster' ? state.bindingCheckedCluster.size : state.bindingCheckedIb.size;
	document.getElementById('bindingSummary').textContent = 'Отмечено: ' + count;
	document.getElementById('btnBindingApply').textContent = 'Применить (' + count + ')';
}

function renderInspector() {
	const drawer = document.getElementById('inspectorDrawer');
	const backdrop = document.getElementById('inspectorBackdrop');
	drawer.classList.toggle('hidden', !state.inspectorOpen);
	backdrop.classList.toggle('hidden', !state.inspectorOpen);
	if (!state.inspectorOpen) { return; }

	document.getElementById('inspectorTitle').textContent = state.inspectorTitle;
	document.getElementById('inspectorSub').textContent = state.inspectorSub;
	document.getElementById('inspectorStatus').textContent = state.inspectorStatus;
	document.getElementById('btnInspectorSave').classList.toggle('hidden', state.inspectorReadonly);

	const body = document.getElementById('inspectorBody');
	body.replaceChildren();

	if (state.inspectorError) {
		body.appendChild(el('div', 'cs-toast is-fail', state.inspectorError));
	}

	if (state.inspectorAccess) {
		const acc = state.inspectorAccess;
		const aCard = el('div', 'cs-card');
		aCard.appendChild(el('h3', '', 'Учётные данные ИБ'));
		const sel = el('select', 'cs-select');
		const noneOpt = el('option', '', '— не назначен —'); noneOpt.value = ''; sel.appendChild(noneOpt);
		for (const s of acc.sets || []) {
			const opt = el('option', '', s.name + ' (' + s.user + ')');
			opt.value = s.id;
			opt.selected = !state.inspectorNewSet && acc.boundId === s.id;
			sel.appendChild(opt);
		}
		const newOpt = el('option', '', '+ Новый набор…'); newOpt.value = ':new'; newOpt.selected = state.inspectorNewSet; sel.appendChild(newOpt);
		sel.addEventListener('change', () => {
			if (sel.value === ':new') {
				state.inspectorNewSet = true;
				renderInspector();
			} else if (sel.value === '') {
				state.inspectorNewSet = false;
				post({ type: 'revokeInspectorAccess' });
			} else {
				state.inspectorNewSet = false;
				post({ type: 'grantInspectorAccess', setId: sel.value });
			}
		});
		aCard.appendChild(sel);
		if (state.inspectorNewSet) {
			const uInp = el('input', 'cs-input'); uInp.placeholder = 'Пользователь'; uInp.value = state.inspectorNewUser;
			uInp.addEventListener('input', () => { state.inspectorNewUser = uInp.value; });
			const pInp = el('input', 'cs-input'); pInp.type = 'password'; pInp.placeholder = 'Пароль'; pInp.value = state.inspectorNewPwd;
			pInp.addEventListener('input', () => { state.inspectorNewPwd = pInp.value; });
			const nInp = el('input', 'cs-input'); nInp.placeholder = 'Название набора'; nInp.value = state.inspectorNewName;
			nInp.addEventListener('input', () => { state.inspectorNewName = nInp.value; });
			const goBtn = el('button', 'cs-btn cs-btn-primary cs-btn-sm', 'Проверить и привязать');
			goBtn.addEventListener('click', () => post({ type: 'grantInspectorAccess', user: state.inspectorNewUser, password: state.inspectorNewPwd, name: state.inspectorNewName }));
			aCard.append(uInp, pInp, nInp, goBtn);
		}
		body.appendChild(aCard);
	}

	for (const section of state.inspectorSections || []) {
		const card = el('div', 'cs-card');
		card.appendChild(el('h3', '', section.title));
		const grid = el('div', 'cs-form-grid');
		for (const f of section.fields || []) {
			const val = state.inspectorValues[f.key] ?? '';
			let ctrl;
			if (f.kind === 'readonly') {
				ctrl = el('div', 'cs-muted-label', val || '—');
			} else if (f.kind === 'flag') {
				ctrl = el('input'); ctrl.type = 'checkbox'; ctrl.checked = val === 'on';
				ctrl.addEventListener('change', () => { state.inspectorValues[f.key] = ctrl.checked ? 'on' : 'off'; });
			} else if (f.kind === 'select') {
				ctrl = el('select', 'cs-select');
				for (const [ov, ol] of f.options || []) {
					const o = el('option', '', ol); o.value = ov; o.selected = val === ov; ctrl.appendChild(o);
				}
				ctrl.addEventListener('change', () => { state.inspectorValues[f.key] = ctrl.value; });
			} else {
				ctrl = el('input', 'cs-input');
				ctrl.type = f.kind === 'password' ? 'password' : f.kind === 'number' ? 'number' : f.kind === 'date' ? 'datetime-local' : 'text';
				ctrl.value = val;
				ctrl.addEventListener('input', () => { state.inspectorValues[f.key] = ctrl.value; });
			}
			grid.append(...makeField(f.title, ctrl));
		}
		card.appendChild(grid);
		body.appendChild(card);
	}
}

function renderAll() {
	renderHeader();
	renderKpi();
	setActiveTab(state.tab, state.subTab);
	renderInfobasesTab();
	renderSessionsTab();
	renderConnectionsLocksTab();
	renderInfraTab();
	renderConnectionsTab();
	renderCredentialsTab();
	renderBindingDrawer();
	renderInspector();
}

// Wire top controls
document.getElementById('ctxConnection').addEventListener('change', (e) => {
	post({ type: 'selectContext', connectionId: e.target.value, force: false });
});
document.getElementById('ctxCluster').addEventListener('change', (e) => {
	post({ type: 'selectContext', connectionId: state.activeConnectionId, clusterId: e.target.value, force: false });
});
document.getElementById('hdrRasBtn').addEventListener('click', () => {
	const activeConn = state.connections.find((c) => c.id === state.activeConnectionId);
	if (activeConn && activeConn.rasStatus === 'owned') {
		post({ type: 'stopLocalRas', port: activeConn.port });
	} else {
		post({ type: 'startLocalRas', connectionId: state.activeConnectionId });
	}
});
document.getElementById('autoRefreshSelect').addEventListener('change', (e) => {
	post({ type: 'setAutoRefreshInterval', seconds: Number(e.target.value) || 0 });
});
document.getElementById('btnRefreshAll').addEventListener('click', () => post({ type: 'refreshAll', force: true }));
document.getElementById('btnAddServerTop').addEventListener('click', () => {
	state.selectedConnId = '';
	state.connDraft = { id: '', name: '', host: '127.0.0.1', port: state.defaultPort, rasMode: 'direct', ragentHost: '', ragentPort: undefined, platformVersion: '', clusterSetId: '', agentSetId: '', defaultInfobaseSetId: '' };
	state.diagResult = null;
	setActiveTab('connections');
	renderConnectionsTab();
});

for (const btn of document.querySelectorAll('.cs-kpi-card')) {
	btn.addEventListener('click', () => setActiveTab(btn.dataset.jumpTab, btn.dataset.jumpSub));
}
for (const btn of document.querySelectorAll('.cs-tab')) {
	btn.addEventListener('click', () => {
		setActiveTab(btn.dataset.tab);
		post({ type: 'switchTab', tab: btn.dataset.tab });
	});
}

// Tab 1 controls
document.getElementById('ibSearch').addEventListener('input', (e) => { state.ibSearch = e.target.value; renderInfobasesTab(); });
for (const chip of document.querySelectorAll('#ibChips .cs-chip')) {
	chip.addEventListener('click', () => {
		state.ibFilter = chip.dataset.filter;
		for (const c of document.querySelectorAll('#ibChips .cs-chip')) { c.classList.toggle('is-active', c === chip); }
		renderInfobasesTab();
	});
}
document.getElementById('btnCheckAllIbStatuses').addEventListener('click', () => post({ type: 'loadInfobaseStatusesAll' }));

// Tab 2 controls
document.getElementById('sessSearch').addEventListener('input', (e) => { state.sessSearch = e.target.value; renderSessionsTab(); });
document.getElementById('sessInfobaseFilter').addEventListener('change', (e) => { state.sessInfobaseFilter = e.target.value; renderSessionsTab(); });
for (const chip of document.querySelectorAll('#sessChips .cs-chip')) {
	chip.addEventListener('click', () => {
		state.sessFilter = chip.dataset.filter;
		for (const c of document.querySelectorAll('#sessChips .cs-chip')) { c.classList.toggle('is-active', c === chip); }
		renderSessionsTab();
	});
}
document.getElementById('btnSessBulkTerminate').addEventListener('click', () => {
	post({ type: 'terminateMany', ids: [...state.sessPicked] });
});
document.getElementById('btnSessCsv').addEventListener('click', () => {
	post({ type: 'copyCsv', kind: 'sessions', rows: state.sessions });
});

// Tab 3 controls
document.getElementById('subTabConnections').addEventListener('click', () => { state.subTab = 'connections'; state.clPicked.clear(); setActiveTab('connectionsLocks', 'connections'); });
document.getElementById('subTabLocks').addEventListener('click', () => { state.subTab = 'locks'; state.clPicked.clear(); setActiveTab('connectionsLocks', 'locks'); });
document.getElementById('clSearch').addEventListener('input', (e) => { state.clSearch = e.target.value; renderConnectionsLocksTab(); });
document.getElementById('clInfobaseFilter').addEventListener('change', (e) => { state.clInfobaseFilter = e.target.value; renderConnectionsLocksTab(); });
document.getElementById('btnClBulkDisconnect').addEventListener('click', () => {
	const items = state.connectionsData.filter((r) => state.clPicked.has(r.id)).map((r) => ({ id: r.id, processId: r.processId }));
	post({ type: 'disconnectMany', items });
});
document.getElementById('btnClCsv').addEventListener('click', () => {
	post({ type: 'copyCsv', kind: state.subTab, rows: state.subTab === 'connections' ? state.connectionsData : state.locks });
});

// Tab 5 controls
document.getElementById('btnNewConnection').addEventListener('click', () => {
	state.selectedConnId = '';
	state.connDraft = { id: '', name: '', host: '127.0.0.1', port: state.defaultPort, rasMode: 'direct', ragentHost: '', ragentPort: undefined, platformVersion: '', clusterSetId: '', agentSetId: '', defaultInfobaseSetId: '' };
	state.diagResult = null;
	renderConnectionsTab();
});
document.getElementById('btnImportV8i').addEventListener('click', () => post({ type: 'importServersFromV8i' }));

// Tab 6 controls
document.getElementById('btnNewSet').addEventListener('click', () => {
	const role = state.setRoleFilter === 'all' ? 'infobase' : state.setRoleFilter;
	state.selectedSetId = '';
	state.setDraft = { id: '', name: '', user: '', kind: role, hasPassword: false, password: '' };
	renderCredentialsTab();
});
for (const chip of document.querySelectorAll('#setRoleChips .cs-chip')) {
	chip.addEventListener('click', () => {
		state.setRoleFilter = chip.dataset.role;
		for (const c of document.querySelectorAll('#setRoleChips .cs-chip')) { c.classList.toggle('is-active', c === chip); }
		renderCredentialsTab();
	});
}
document.getElementById('btnImportEnvSet').addEventListener('click', () => post({ type: 'importSetFromEnv' }));
document.getElementById('btnCheckAllSets').addEventListener('click', () => post({ type: 'checkAllSets' }));

// Binding Drawer controls
document.getElementById('btnBindingClose').addEventListener('click', () => { state.bindingOpen = false; renderBindingDrawer(); });
document.getElementById('btnBindingCancel').addEventListener('click', () => { state.bindingOpen = false; renderBindingDrawer(); });
document.getElementById('bindingBackdrop').addEventListener('click', () => { state.bindingOpen = false; renderBindingDrawer(); });
document.getElementById('btnBindingRefresh').addEventListener('click', () => {
	state.bindingRefreshing = true;
	renderBindingDrawer();
	post({ type: 'refreshBindingTopology' });
});
document.getElementById('bindingSearch').addEventListener('input', (e) => { state.bindingSearch = e.target.value; renderBindingDrawer(); });
document.getElementById('btnBindingApply').addEventListener('click', () => {
	post({
		type: 'applyBindings',
		setId: state.bindingSetId,
		mode: state.bindingMode,
		infobaseTargets: [...state.bindingCheckedIb.values()],
		clusterTargets: [...state.bindingCheckedCluster.values()],
		defaultClusterTargets: [...state.bindingDefaultClusters.values()],
		defaultConnectionTargets: [...state.bindingDefaultConns.values()],
	});
});

// Inspector controls
document.getElementById('btnInspectorClose').addEventListener('click', () => { state.inspectorOpen = false; post({ type: 'closeInspector' }); renderInspector(); });
document.getElementById('btnInspectorCancel').addEventListener('click', () => { state.inspectorOpen = false; post({ type: 'closeInspector' }); renderInspector(); });
document.getElementById('inspectorBackdrop').addEventListener('click', () => { state.inspectorOpen = false; post({ type: 'closeInspector' }); renderInspector(); });
document.getElementById('btnInspectorReload').addEventListener('click', () => post({ type: 'reloadInspector' }));
document.getElementById('btnInspectorSave').addEventListener('click', () => post({ type: 'saveInspector', data: state.inspectorValues }));

// Incoming messages
window.addEventListener('message', (event) => {
	const msg = event.data;
	if (!msg) { return; }
	if (msg.type === 'agyThemeChanged') { applyTheme(msg.uiTheme); return; }
	if (msg.type === 'toast') { showToast(msg.message, msg.ok); return; }
	if (msg.type === 'autoRefreshChanged') { state.autoRefreshSeconds = msg.seconds || 0; renderHeader(); return; }
	if (msg.type === 'tabChanged') { setActiveTab(msg.tab, msg.subTab); return; }
	if (msg.type === 'baseState') {
		state.tab = msg.tab || state.tab;
		state.subTab = msg.subTab || state.subTab;
		state.activeConnectionId = msg.activeConnectionId || '';
		state.activeClusterId = msg.activeClusterId || '';
		state.defaultPort = msg.defaultPort || 1545;
		state.versions = msg.versions || [];
		state.setColors = msg.setColors || {};
		state.connections = msg.connections || [];
		state.clusters = msg.clusters || [];
		state.sets = msg.sets || [];
		state.bindings = msg.bindings || [];
		state.clusterBindings = msg.clusterBindings || [];
		state.defaultBindings = msg.defaultBindings || [];
		state.serverBindings = msg.serverBindings || [];
		state.hasEnvCandidate = Boolean(msg.hasEnvCandidate);
		state.envCandidateLabel = msg.envCandidateLabel || '';
		state.rasOwnedPorts = msg.rasOwnedPorts || [];
		state.autoRefreshSeconds = msg.autoRefreshSeconds || 0;

		if (msg.target && msg.target.kind === 'connection') {
			state.selectedConnId = msg.target.id === 'new' ? '' : (msg.target.id || state.activeConnectionId);
		}
		if (!state.selectedConnId && state.connections.length > 0 && (!state.connDraft || state.connDraft.id)) {
			state.selectedConnId = state.activeConnectionId || state.connections[0].id;
		}
		const foundConn = state.connections.find((c) => c.id === state.selectedConnId);
		if (foundConn) { state.connDraft = Object.assign({}, foundConn); }
		else if (!state.connDraft) { state.connDraft = { id: '', name: '', host: '127.0.0.1', port: state.defaultPort, platformVersion: '', clusterSetId: '', agentSetId: '', defaultInfobaseSetId: '' }; }

		if (msg.target && msg.target.kind === 'set') {
			state.selectedSetId = msg.target.id === 'new' ? '' : (msg.target.id || '');
		}
		if (!state.selectedSetId && state.sets.length > 0 && (!state.setDraft || state.setDraft.id)) {
			state.selectedSetId = state.sets[0].id;
		}
		const foundSet = state.sets.find((s) => s.id === state.selectedSetId);
		if (foundSet) { state.setDraft = Object.assign({}, foundSet, { password: '' }); }
		else if (!state.setDraft) { state.setDraft = { id: '', name: '', user: '', kind: 'infobase', hasPassword: false, password: '' }; }

		renderAll();
		return;
	}
	if (msg.type === 'contextLoading') {
		state.contextLoading = true;
		renderInfobasesTab();
		return;
	}
	if (msg.type === 'contextData') {
		state.contextLoading = false;
		state.contextOk = Boolean(msg.ok);
		state.contextError = msg.error || '';
		state.contextCanStartRas = Boolean(msg.canStartRas);
		if (Array.isArray(msg.clusters)) { state.clusters = msg.clusters; }
		if (msg.clusterId) { state.activeClusterId = msg.clusterId; }
		state.infobases = msg.infobases || [];
		state.sessionColumns = msg.sessionColumns || [];
		state.sessions = msg.sessions || [];
		state.connectionColumns = msg.connectionColumns || [];
		state.connectionsData = msg.connections || [];
		state.lockColumns = msg.lockColumns || [];
		state.locks = msg.locks || [];
		state.servers = msg.servers || [];
		state.processes = msg.processes || [];
		state.managers = msg.managers || [];
		state.clusterAdmins = msg.clusterAdmins || [];
		state.agentAdmins = msg.agentAdmins || [];
		state.kpi = msg.kpi || null;
		state.sessPicked.clear();
		state.clPicked.clear();
		renderHeader();
		renderKpi();
		renderInfobasesTab();
		renderSessionsTab();
		renderConnectionsLocksTab();
		renderInfraTab();
		return;
	}
	if (msg.type === 'infobaseStatusUpdate') {
		if (msg.connectionId === state.activeConnectionId && msg.clusterId === state.activeClusterId) {
			const target = state.infobases.find((ib) => ib.id === msg.infobaseId);
			if (target) {
				target.state = msg.state;
				target.hasStatus = true;
				renderKpi();
				renderInfobasesTab();
			}
		}
		return;
	}
	if (msg.type === 'connectionSaveResult') {
		showToast(msg.message, msg.ok);
		if (msg.ok && msg.id) { state.selectedConnId = msg.id; }
		return;
	}
	if (msg.type === 'diagResult') {
		state.diagResult = { ok: msg.ok, message: msg.message, steps: msg.steps || [] };
		renderConnectionsTab();
		return;
	}
	if (msg.type === 'freeRasPortSuggested') {
		if (state.connDraft && typeof msg.port === 'number') {
			state.connDraft.port = msg.port;
			renderConnectionsTab();
		}
		return;
	}
	if (msg.type === 'draftProxyReady') {
		if (state.connDraft) {
			state.connDraft.rasMode = msg.rasMode || 'localProxy';
			state.connDraft.host = msg.host || '127.0.0.1';
			state.connDraft.port = msg.port;
			state.connDraft.ragentHost = msg.ragentHost;
			state.connDraft.ragentPort = msg.ragentPort;
			renderConnectionsTab();
		}
		return;
	}
	if (msg.type === 'setSaveResult') {
		showToast(msg.message, msg.ok);
		if (msg.ok && msg.id) { state.selectedSetId = msg.id; }
		return;
	}
	if (msg.type === 'setCheckResult') {
		state.setCheckResults[msg.id] = { ok: msg.ok, message: msg.message };
		renderCredentialsTab();
		return;
	}
	if (msg.type === 'setCheckAllResult') {
		for (const r of msg.results || []) { state.setCheckResults[r.id] = { ok: r.ok, message: r.message }; }
		renderCredentialsTab();
		return;
	}
	if (msg.type === 'bindingDrawerData') {
		const isFreshOpen = !state.bindingOpen || state.bindingSetId !== msg.setId;
		state.bindingOpen = true;
		state.bindingSetId = msg.setId;
		state.bindingMode = msg.mode;
		state.bindingGroups = msg.groups || [];
		state.bindingRefreshing = Boolean(msg.refreshing);
		if (isFreshOpen) {
			state.bindingCheckedIb.clear();
			state.bindingCheckedCluster.clear();
			state.bindingDefaultClusters.clear();
			state.bindingDefaultConns.clear();
			for (const b of state.bindings.filter((x) => x.setId === msg.setId)) {
				state.bindingCheckedIb.set(b.connectionId + '::' + b.infobaseId, b);
			}
			for (const b of state.clusterBindings.filter((x) => x.setId === msg.setId)) {
				state.bindingCheckedCluster.set(b.connectionId + '::' + b.clusterId, b);
			}
			for (const b of state.defaultBindings.filter((x) => x.setId === msg.setId)) {
				if (b.clusterId) {
					state.bindingDefaultClusters.set(b.connectionId + '::' + b.clusterId, Object.assign({}, b, { enabled: true }));
				} else {
					state.bindingDefaultConns.set(b.connectionId, Object.assign({}, b, { enabled: true }));
				}
			}
		}
		renderBindingDrawer();
		return;
	}
	if (msg.type === 'bindingApplied') {
		state.bindingOpen = false;
		renderBindingDrawer();
		showToast(msg.message || 'Привязки сохранены.', true);
		return;
	}
	if (msg.type === 'inspectorLoading') {
		state.inspectorOpen = true;
		state.inspectorTitle = msg.title || 'Свойства';
		state.inspectorSub = msg.subtitle || '';
		state.inspectorSections = [];
		state.inspectorError = '';
		state.inspectorStatus = 'Читаю…';
		state.inspectorNewSet = false;
		renderInspector();
		return;
	}
	if (msg.type === 'inspectorModel') {
		state.inspectorOpen = true;
		state.inspectorTitle = msg.title;
		state.inspectorSub = msg.subtitle;
		state.inspectorSections = msg.sections || [];
		state.inspectorValues = Object.assign({}, msg.values || {});
		state.inspectorReadonly = Boolean(msg.readonly);
		state.inspectorAccess = msg.access || null;
		state.inspectorError = '';
		state.inspectorStatus = '';
		renderInspector();
		return;
	}
	if (msg.type === 'inspectorFailed') {
		state.inspectorOpen = true;
		state.inspectorTitle = msg.title;
		state.inspectorSub = msg.subtitle;
		state.inspectorSections = [];
		state.inspectorAccess = msg.access || null;
		state.inspectorError = msg.message || 'Ошибка чтения объекта.';
		state.inspectorStatus = '';
		renderInspector();
		return;
	}
	if (msg.type === 'inspectorAccessFailed') {
		state.inspectorError = msg.message || 'Отказано в доступе.';
		renderInspector();
		return;
	}
	if (msg.type === 'inspectorSaveResult') {
		state.inspectorStatus = msg.message || (msg.ok ? 'Сохранено' : 'Ошибка');
		if (!msg.ok) { state.inspectorError = msg.message; }
		renderInspector();
	}
});

post({ type: 'ready' });
