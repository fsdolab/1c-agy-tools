/* 1C-AGY Studio UI — Боковая панель «Информационные базы» (строгий CSP, безопасный DOM API) */
const vscode = acquireVsCodeApi();

const CHIPS = [
	{ id: 'all', label: 'Все' },
	{ id: 'pinned', label: '★ Закрепл.' },
	{ id: 'server', label: 'Серверные' },
	{ id: 'file', label: 'Файловые' },
];

let snapshot = {
	pinned: [],
	tree: [],
	flatFiltered: [],
	counts: { all: 0, pinned: 0, server: 0, file: 0 },
	filterText: '',
	activeChip: 'all',
};
const expandedFolders = new Set();

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) { node.className = className; }
	if (text !== undefined && text !== null) { node.textContent = String(text); }
	return node;
}

function post(msg) { vscode.postMessage(msg); }

function applyTheme(uiTheme) {
	if (!uiTheme || !document.body) { return; }
	document.body.dataset.agyStyle = uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
	document.body.dataset.agyAccent = uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
	if (uiTheme.colorThemeKind) { document.body.dataset.agyColorKind = uiTheme.colorThemeKind; }
	else { delete document.body.dataset.agyColorKind; }
}

const ctxMenu = document.getElementById('ctxMenu');
function hideMenu() { ctxMenu.classList.add('hidden'); }
document.addEventListener('click', hideMenu);
window.addEventListener('blur', hideMenu);

function showMenu(x, y, items) {
	ctxMenu.replaceChildren();
	for (const item of items) {
		if (item.sep) { ctxMenu.appendChild(el('div', 'ibs-ctx-sep')); continue; }
		const row = el('div', 'ibs-ctx-item', item.label);
		row.addEventListener('click', (e) => {
			e.stopPropagation();
			hideMenu();
			item.action();
		});
		ctxMenu.appendChild(row);
	}
	const left = Math.min(x, window.innerWidth - 210);
	const top = Math.min(y, Math.max(8, window.innerHeight - Math.min(360, items.length * 26)));
	ctxMenu.style.left = Math.max(4, left) + 'px';
	ctxMenu.style.top = Math.max(4, top) + 'px';
	ctxMenu.classList.remove('hidden');
}

function buildItemMenu(item, section) {
	const run = (cmd) => () => post({ type: 'runItemCommand', command: cmd, connect: item.connect, section });
	const menu = [
		{ label: '▶ Запустить 1С:Предприятие', action: run('1c-agy-tools.infobaseList.launchEnterprise') },
		{ label: '🔧 Открыть Конфигуратор', action: run('1c-agy-tools.infobaseList.launchDesigner') },
		{ label: '🐛 Запустить отладку RDBG', action: run('1c-agy-tools.infobaseList.debugRdbg') },
	];
	if (item.kind === 'server') {
		menu.push({ sep: true });
		menu.push({ label: '⚡ Открыть в консоли кластера', action: run('1c-agy-tools.infobaseList.openInClusterStudio') });
	}
	menu.push({ sep: true });
	menu.push({ label: 'Создать проект EDT из ИБ…', action: run('1c-agy-tools.infobaseList.createProject') });
	menu.push({ label: 'Импортировать расширения…', action: run('1c-agy-tools.infobaseList.importExtensions') });
	menu.push({ label: 'Сравнить с проектом…', action: run('1c-agy-tools.infobaseList.compareWithProject') });
	if (!item.readOnly) {
		menu.push({ label: 'Обновить ИБ из проекта…', action: run('1c-agy-tools.infobaseList.updateFromProject') });
		menu.push({ label: item.isLinked ? 'Отвязать от проекта' : 'Привязать к проекту', action: run(item.isLinked ? '1c-agy-tools.infobaseList.unlinkFromProject' : '1c-agy-tools.infobaseList.linkToProject') });
		menu.push({ label: item.isPinned ? 'Открепить' : 'Закрепить', action: run(item.isPinned ? '1c-agy-tools.infobaseList.unpinEntry' : '1c-agy-tools.infobaseList.pinEntry') });
	}
	menu.push({ sep: true });
	menu.push({ label: 'Выгрузить конфигурацию (.cf)…', action: run('1c-agy-tools.infobaseList.dumpCf') });
	if (!item.readOnly) { menu.push({ label: 'Загрузить .cf / .cfe…', action: run('1c-agy-tools.infobaseList.loadCf') }); }
	menu.push({ label: 'Выгрузить ИБ (.dt)…', action: run('1c-agy-tools.infobaseList.dumpDt') });
	if (!item.readOnly) { menu.push({ label: 'Восстановить ИБ из .dt…', action: run('1c-agy-tools.infobaseList.restoreDt') }); }
	menu.push({ label: 'Проверить конфигурацию…', action: run('1c-agy-tools.infobaseList.checkConfig') });
	menu.push({ sep: true });
	menu.push({ label: 'Учётные данные…', action: run('1c-agy-tools.infobaseList.setCredentials') });
	menu.push({ label: 'Параметры запуска ИБ…', action: run('1c-agy-tools.infobaseList.configureLaunch') });
	menu.push({ label: 'Копировать строку подключения', action: run('1c-agy-tools.infobaseList.copyConnectString') });
	if (!item.readOnly) {
		menu.push({ label: 'Свойства ИБ (v8i)…', action: run('1c-agy-tools.infobaseList.editEntry') });
		menu.push({ label: 'Переместить в папку…', action: run('1c-agy-tools.infobaseList.moveFolder') });
		menu.push({ sep: true });
		menu.push({ label: 'Удалить из списка', action: run('1c-agy-tools.infobaseList.deleteEntry') });
	}
	return menu;
}

function renderRow(item, section) {
	const row = el('div', 'ibs-row' + (item.isDefault && section === 'pinned' ? ' is-default' : ''));
	const icon = item.isDefault ? '★' : item.kind === 'server' ? '🗄' : item.kind === 'web' ? '🌐' : '📁';
	row.appendChild(el('span', '', icon));

	const meta = el('div', 'ibs-row-meta');
	const nameLine = el('div', 'ibs-row-name');
	nameLine.appendChild(el('span', '', item.name));
	if (item.isDefault && section === 'pinned') {
		nameLine.appendChild(el('span', 'ibs-pill is-ok', 'основная'));
	} else if (item.readOnly) {
		nameLine.appendChild(el('span', 'ibs-pill', 'RO'));
	}
	meta.appendChild(nameLine);
	meta.appendChild(el('div', 'ibs-row-sub', item.displayConnect));
	row.appendChild(meta);

	const acts = el('div', 'ibs-row-acts');
	const playBtn = el('button', 'ibs-act-btn', '▶');
	playBtn.title = 'Запустить Предприятие';
	playBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		post({ type: 'runItemCommand', command: '1c-agy-tools.infobaseList.launchEnterprise', connect: item.connect, section });
	});
	const cfgBtn = el('button', 'ibs-act-btn', '🔧');
	cfgBtn.title = 'Открыть Конфигуратор';
	cfgBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		post({ type: 'runItemCommand', command: '1c-agy-tools.infobaseList.launchDesigner', connect: item.connect, section });
	});
	const moreBtn = el('button', 'ibs-act-btn', '⋮');
	moreBtn.title = 'Действия';
	moreBtn.addEventListener('click', (e) => {
		e.stopPropagation();
		const rect = moreBtn.getBoundingClientRect();
		showMenu(rect.left, rect.bottom + 2, buildItemMenu(item, section));
	});
	acts.append(playBtn, cfgBtn, moreBtn);
	row.appendChild(acts);

	row.addEventListener('dblclick', () => {
		post({ type: 'runItemCommand', command: '1c-agy-tools.infobaseList.launchEnterprise', connect: item.connect, section });
	});
	row.addEventListener('contextmenu', (e) => {
		e.preventDefault();
		showMenu(e.clientX, e.clientY, buildItemMenu(item, section));
	});
	return row;
}

function renderFolderNode(node, container) {
	if (node.type === 'item') {
		container.appendChild(renderRow(node.item, 'all'));
		return;
	}
	const isOpen = expandedFolders.has(node.path);
	const row = el('div', 'ibs-folder-row');
	row.appendChild(el('span', 'ibs-chev', isOpen ? '▾' : '▸'));
	row.appendChild(el('span', '', node.name));
	row.appendChild(el('span', 'ibs-count', String(node.count)));
	row.addEventListener('click', () => {
		if (expandedFolders.has(node.path)) { expandedFolders.delete(node.path); }
		else { expandedFolders.add(node.path); }
		renderList();
	});
	container.appendChild(row);
	if (isOpen) {
		const children = el('div', 'ibs-folder-children');
		for (const child of node.children) { renderFolderNode(child, children); }
		container.appendChild(children);
	}
}

function renderChips() {
	const bar = document.getElementById('chipsBar');
	bar.replaceChildren();
	for (const c of CHIPS) {
		const count = snapshot.counts[c.id] ?? 0;
		const btn = el('button', 'ibs-chip' + (snapshot.activeChip === c.id ? ' is-active' : ''), c.label + ' ' + count);
		btn.addEventListener('click', () => post({ type: 'setChip', chip: c.id }));
		bar.appendChild(btn);
	}
}

function renderList() {
	const list = document.getElementById('ibasesList');
	list.replaceChildren();

	if (snapshot.pinned.length > 0) {
		list.appendChild(el('div', 'ibs-section-label', 'Закреплённые / Проект'));
		for (const item of snapshot.pinned) { list.appendChild(renderRow(item, 'pinned')); }
	}

	const useFlat = Boolean(snapshot.filterText) || snapshot.activeChip !== 'all';
	list.appendChild(el('div', 'ibs-section-label', useFlat ? 'Найденные базы' : 'Все базы (ibases.v8i)'));
	if (useFlat) {
		if (snapshot.flatFiltered.length === 0) {
			list.appendChild(el('div', 'ibs-empty', 'По фильтру баз не найдено.'));
			return;
		}
		for (const item of snapshot.flatFiltered) { list.appendChild(renderRow(item, 'all')); }
		return;
	}

	if (snapshot.tree.length === 0) {
		list.appendChild(el('div', 'ibs-empty', 'Список информационных баз пуст.'));
		return;
	}
	for (const node of snapshot.tree) { renderFolderNode(node, list); }
}

document.getElementById('btnAddIb').addEventListener('click', () => post({ type: 'runGlobalCommand', command: '1c-agy-tools.infobaseList.addEntry' }));
document.getElementById('btnStart1c').addEventListener('click', () => post({ type: 'runGlobalCommand', command: '1c-agy-tools.infobaseList.openStartWindow' }));
document.getElementById('btnStartEdt').addEventListener('click', () => post({ type: 'runGlobalCommand', command: '1c-agy-tools.infobaseList.openEdtStart' }));
document.getElementById('btnRefresh').addEventListener('click', () => post({ type: 'refresh' }));
const searchInput = document.getElementById('searchInput');
searchInput.addEventListener('input', (e) => post({ type: 'setFilter', query: e.target.value }));
searchInput.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') { searchInput.value = ''; post({ type: 'setFilter', query: '' }); }
});

window.addEventListener('message', (event) => {
	const msg = event.data;
	if (!msg) { return; }
	if (msg.type === 'agyThemeChanged') { applyTheme(msg.uiTheme); return; }
	if (msg.type === 'state') {
		if (msg.uiTheme) { applyTheme(msg.uiTheme); }
		snapshot = msg.snapshot || snapshot;
		renderChips();
		renderList();
	}
});

post({ type: 'ready' });
