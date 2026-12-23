/* 1C-AGY Studio UI — Боковая панель «Кластеры» (строгий CSP, безопасный DOM API) */
const vscode = acquireVsCodeApi();

let servers = [];
let v8iServerCount = 0;
let searchText = '';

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
		if (item.sep) {
			ctxMenu.appendChild(el('div', 'clb-ctx-sep'));
			continue;
		}
		const row = el('div', 'clb-ctx-item', item.label);
		row.addEventListener('click', (e) => {
			e.stopPropagation();
			hideMenu();
			item.action();
		});
		ctxMenu.appendChild(row);
	}
	ctxMenu.style.left = Math.min(x, window.innerWidth - 180) + 'px';
	ctxMenu.style.top = Math.min(y, window.innerHeight - 160) + 'px';
	ctxMenu.classList.remove('hidden');
}

function render() {
	const list = document.getElementById('serversList');
	list.replaceChildren();

	if (servers.length === 0) {
		const box = el('div', 'clb-empty');
		box.appendChild(el('div', '', 'Подключения к кластерам 1С (RAS) пока не добавлены.'));
		if (v8iServerCount > 0) {
			const impBtn = el('button', 'clb-btn clb-btn-primary', 'Найти серверы из ibases.v8i (' + v8iServerCount + ')');
			impBtn.addEventListener('click', () => post({ type: 'importV8i' }));
			box.appendChild(impBtn);
		}
		const addBtn = el('button', 'clb-btn', '+ Добавить сервер вручную');
		addBtn.addEventListener('click', () => post({ type: 'addConnection' }));
		box.appendChild(addBtn);
		list.appendChild(box);
		return;
	}

	const q = searchText.trim().toLowerCase();
	for (const srv of servers) {
		const searchTarget = (srv.name + ' ' + srv.host + ':' + srv.port + ' ' + (srv.ragentHost || '') + ':' + (srv.ragentPort || '')).toLowerCase();
		const matchesServer = !q || searchTarget.includes(q);
		const matchingClusters = srv.clusters.filter((cl) => {
			if (!q || matchesServer) { return true; }
			if ((cl.name + ' ' + cl.address).toLowerCase().includes(q)) { return true; }
			return cl.infobases.some((ib) => ib.name.toLowerCase().includes(q));
		});
		if (!matchesServer && matchingClusters.length === 0) { continue; }

		const card = el('div', 'clb-card');
		const head = el('div', 'clb-card-head');
		const chev = el('span', 'clb-chev', srv.expanded ? '▾' : '▸');
		const dotClass = srv.rasConflict ? 'is-fail' : srv.status === 'owned' ? 'is-ok' : srv.status === 'external' ? 'is-info' : 'is-fail';
		const dot = el('span', 'clb-dot ' + dotClass);
		const meta = el('div', 'clb-meta');
		meta.appendChild(el('div', 'clb-title', srv.name));
		const subAddr = srv.rasMode === 'localProxy'
			? '127.0.0.1:' + srv.port + ' → ' + srv.ragentHost + ':' + srv.ragentPort
			: (srv.ragentPort && Number(srv.ragentPort) !== 1540
				? srv.host + ':' + srv.port + ' (ragent :' + srv.ragentPort + ')'
				: srv.host + ':' + srv.port);
		meta.appendChild(el('div', 'clb-sub', subAddr));

		const pillClass = srv.rasConflict ? 'is-fail' : srv.status === 'owned' ? 'is-ok' : srv.status === 'external' ? 'is-info' : 'is-fail';
		const pillText = srv.rasConflict ? 'Конфликт' : srv.status === 'owned' ? 'RAS лок.' : srv.status === 'external' ? 'RAS' : 'Оффлайн';
		const pill = el('span', 'clb-pill ' + pillClass, pillText);

		head.append(chev, dot, meta, pill);
		head.addEventListener('click', () => post({ type: 'toggleConnection', connectionId: srv.id }));
		head.addEventListener('contextmenu', (e) => {
			e.preventDefault();
			const menu = [
				{ label: 'Открыть в консоли', action: () => post({ type: 'openStudio', connectionId: srv.id, tab: 'infobases' }) },
				{ label: 'Настройки сервера', action: () => post({ type: 'editConnection', connectionId: srv.id }) },
				{ sep: true },
				srv.status === 'owned'
					? { label: '■ Остановить локальный RAS', action: () => post({ type: 'stopLocalRas', connectionId: srv.id }) }
					: { label: '▶ Запустить локальный RAS', action: () => post({ type: 'startLocalRas', connectionId: srv.id }) },
				{ sep: true },
				{ label: 'Удалить подключение', action: () => post({ type: 'deleteConnection', connectionId: srv.id }) },
			];
			showMenu(e.clientX, e.clientY, menu);
		});
		card.appendChild(head);

		// 1-клик запуск RAS прямо на оффлайн-карточке!
		if (srv.status === 'stopped') {
			const bar = el('div', 'clb-inline-bar');
			const startLabel = (!srv.isLocal && srv.rasMode !== 'localProxy') ? '▶ Лок. RAS-прокси' : '▶ Запустить RAS';
			const startBtn = el('button', 'clb-btn clb-btn-sm clb-btn-primary', startLabel);
			startBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				post({ type: 'startLocalRas', connectionId: srv.id });
			});
			const openBtn = el('button', 'clb-btn clb-btn-sm', '⚙');
			openBtn.title = 'Настроить подключение';
			openBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				post({ type: 'editConnection', connectionId: srv.id });
			});
			bar.append(startBtn, openBtn);
			card.appendChild(bar);
		} else if (srv.status === 'owned') {
			const bar = el('div', 'clb-inline-bar');
			const stopBtn = el('button', 'clb-btn clb-btn-sm', '■ Стоп RAS');
			stopBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				post({ type: 'stopLocalRas', connectionId: srv.id });
			});
			const consoleBtn = el('button', 'clb-btn clb-btn-sm', '⚡ Консоль');
			consoleBtn.addEventListener('click', (e) => {
				e.stopPropagation();
				post({ type: 'openStudio', connectionId: srv.id, tab: 'infobases' });
			});
			bar.append(consoleBtn, stopBtn);
			card.appendChild(bar);
		}

		if (srv.error) {
			card.appendChild(el('div', 'clb-err', srv.error));
		} else if (srv.rasConflict) {
			card.appendChild(el('div', 'clb-err', srv.rasConflict));
		}

		if (srv.expanded && matchingClusters.length > 0) {
			const children = el('div', 'clb-children');
			for (const cl of matchingClusters) {
				const clRow = el('div', 'clb-cluster-row');
				clRow.appendChild(el('span', 'clb-chev', cl.expanded ? '▾' : '▸'));
				clRow.appendChild(el('span', 'clb-title', cl.name));
				if (cl.infobases.length > 0) {
					clRow.appendChild(el('span', 'clb-pill is-info', String(cl.infobases.length)));
				}
				clRow.addEventListener('click', () => post({ type: 'toggleCluster', connectionId: srv.id, clusterId: cl.id }));
				clRow.addEventListener('dblclick', () => post({ type: 'openStudio', connectionId: srv.id, clusterId: cl.id, tab: 'infobases' }));
				clRow.addEventListener('contextmenu', (e) => {
					e.preventDefault();
					showMenu(e.clientX, e.clientY, [
						{ label: 'Базы кластера', action: () => post({ type: 'openStudio', connectionId: srv.id, clusterId: cl.id, tab: 'infobases' }) },
						{ label: 'Сеансы кластера', action: () => post({ type: 'openStudio', connectionId: srv.id, clusterId: cl.id, tab: 'sessions' }) },
						{ label: 'Инфраструктура', action: () => post({ type: 'openStudio', connectionId: srv.id, clusterId: cl.id, tab: 'infra' }) },
					]);
				});
				children.appendChild(clRow);

				if (cl.expanded) {
					for (const ib of cl.infobases) {
						if (q && !matchesServer && !cl.name.toLowerCase().includes(q) && !ib.name.toLowerCase().includes(q)) {
							continue;
						}
						const ibRow = el('div', 'clb-ib-row');
						ibRow.appendChild(el('span', 'clb-ib-name', ib.name));
						if (ib.hasCreds) {
							ibRow.appendChild(el('span', 'clb-pill is-ok', '🔑'));
						}
						ibRow.addEventListener('click', () => post({
							type: 'openStudio',
							connectionId: srv.id,
							clusterId: cl.id,
							infobaseId: ib.id,
							infobaseName: ib.name,
							tab: 'sessions',
						}));
						children.appendChild(ibRow);
					}
				}
			}
			card.appendChild(children);
		}

		list.appendChild(card);
	}
}

document.getElementById('btnAdd').addEventListener('click', () => post({ type: 'addConnection' }));
document.getElementById('btnOpenConsole').addEventListener('click', () => post({ type: 'openStudio', tab: 'infobases' }));
document.getElementById('btnCreds').addEventListener('click', () => post({ type: 'editCredentials' }));
document.getElementById('btnRefresh').addEventListener('click', () => post({ type: 'refresh' }));
document.getElementById('searchInput').addEventListener('input', (e) => {
	searchText = e.target.value;
	render();
});

window.addEventListener('message', (event) => {
	const msg = event.data;
	if (!msg) { return; }
	if (msg.type === 'agyThemeChanged') { applyTheme(msg.uiTheme); return; }
	if (msg.type === 'state') {
		servers = msg.servers || [];
		v8iServerCount = msg.v8iServerCount || 0;
		if (msg.uiTheme) { applyTheme(msg.uiTheme); }
		render();
	}
});

post({ type: 'ready' });
