// 1C-AGY Studio UI — Единая Studio-панель «1С: Проекты».
// Чистый DOM API (createElement / textContent / replaceChildren).

(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const MAX_COMPARE_CHECKED = 3;

	const createFromIbBtn = document.getElementById('createFromIbBtn');
	const importFromGitlabBtn = document.getElementById('importFromGitlabBtn');
	const createNewBtn = document.getElementById('createNewBtn');
	const compareSelectedBtn = document.getElementById('compareSelectedBtn');
	const compareSelectedBadge = document.getElementById('compareSelectedBadge');
	const refreshBtn = document.getElementById('refreshBtn');
	const settingsBtn = document.getElementById('settingsBtn');
	const searchInput = document.getElementById('searchInput');
	const searchClearBtn = document.getElementById('searchClearBtn');
	const chipsBar = document.getElementById('chipsBar');
	const compareStrip = document.getElementById('compareStrip');
	const compareStripText = document.getElementById('compareStripText');
	const clearCheckedBtn = document.getElementById('clearCheckedBtn');
	const solutionsList = document.getElementById('solutionsList');
	const hiddenBar = document.getElementById('hiddenBar');
	const hiddenBarText = document.getElementById('hiddenBarText');
	const restoreHiddenBtn = document.getElementById('restoreHiddenBtn');
	const contextMenuEl = document.getElementById('contextMenu');

	const state = {
		allSolutions: [],
		windowSolutions: [],
		diskSolutions: [],
		hiddenSolutions: [],
		hiddenCount: 0,
		totalCount: 0,
		windowCount: 0,
		favoriteCount: 0,
		extensionCount: 0,
		scanning: false,
		activeChip: 'all',
		query: '',
		expandedIds: new Set(),
		autoExpandedCurrentOnce: new Set(),
		checkedTargets: new Map(), // key -> { root, label }
		limitWarnTimer: undefined,
		showingLimitWarn: false,
		pendingDeleteId: null,
		pendingDeleteMoveToTrash: false,
		pendingDeleteExtKey: null,
	};

	function pathKey(raw) {
		return typeof raw === 'string' ? raw.trim().replace(/[\\/]+$/, '').toLowerCase() : '';
	}

	function applyAgyUiTheme(uiTheme) {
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

	function formatBadgeText(kind) {
		if (kind === 'edt') {
			return 'EDT';
		}
		if (kind === 'designer') {
			return 'XML';
		}
		return '1С';
	}

	function solutionMatchesQuery(sol, q) {
		if (!q) {
			return true;
		}
		const fields = [
			sol.name,
			sol.configurationName,
			sol.edtProjectName,
			sol.solutionRoot,
			sol.configRoot,
			sol.linkedInfobase && sol.linkedInfobase.name,
			sol.linkedInfobase && sol.linkedInfobase.connect,
		];
		for (let i = 0; i < fields.length; i += 1) {
			const val = fields[i];
			if (typeof val === 'string' && val.toLowerCase().includes(q)) {
				return true;
			}
		}
		const exts = Array.isArray(sol.extensions) ? sol.extensions : [];
		for (let i = 0; i < exts.length; i += 1) {
			const ext = exts[i];
			const extFields = [
				ext.name,
				ext.configurationName,
				ext.edtProjectName,
				ext.root,
				ext.linkedInfobase && ext.linkedInfobase.name,
			];
			for (let j = 0; j < extFields.length; j += 1) {
				const v = extFields[j];
				if (typeof v === 'string' && v.toLowerCase().includes(q)) {
					return true;
				}
			}
		}
		const externals = Array.isArray(sol.externals) ? sol.externals : [];
		for (let i = 0; i < externals.length; i += 1) {
			const item = externals[i];
			if (
				(typeof item.name === 'string' && item.name.toLowerCase().includes(q)) ||
				(typeof item.root === 'string' && item.root.toLowerCase().includes(q))
			) {
				return true;
			}
		}
		return false;
	}

	function filterSolutions(list, chip, q) {
		const out = [];
		for (let i = 0; i < list.length; i += 1) {
			const sol = list[i];
			if (chip === 'favorites' && !sol.isFavorite) {
				continue;
			}
			if (chip === 'cfe' && (!Array.isArray(sol.extensions) || sol.extensions.length === 0)) {
				continue;
			}
			if (!solutionMatchesQuery(sol, q)) {
				continue;
			}
			out.push(sol);
		}
		return out;
	}

	function showCompareLimitWarning() {
		state.showingLimitWarn = true;
		if (state.limitWarnTimer !== undefined) {
			clearTimeout(state.limitWarnTimer);
		}
		renderCompareControls();
		state.limitWarnTimer = setTimeout(() => {
			state.showingLimitWarn = false;
			state.limitWarnTimer = undefined;
			renderCompareControls();
		}, 3200);
	}

	function toggleCheckedTarget(root, label, checkboxEl) {
		const key = pathKey(root);
		if (!key) {
			return;
		}
		if (state.checkedTargets.has(key)) {
			state.checkedTargets.delete(key);
			state.showingLimitWarn = false;
			renderCompareControls();
			return;
		}
		if (state.checkedTargets.size >= MAX_COMPARE_CHECKED) {
			if (checkboxEl) {
				checkboxEl.checked = false;
			}
			showCompareLimitWarning();
			return;
		}
		state.checkedTargets.set(key, { root, label });
		state.showingLimitWarn = false;
		renderCompareControls();
	}

	function renderCompareControls() {
		const count = state.checkedTargets.size;
		if (compareSelectedBtn) {
			compareSelectedBtn.disabled = count < 1 || count > MAX_COMPARE_CHECKED;
		}
		if (compareSelectedBadge) {
			compareSelectedBadge.textContent = String(count);
			compareSelectedBadge.classList.toggle('hidden', count === 0);
		}
		if (compareStrip && compareStripText) {
			if (state.showingLimitWarn) {
				compareStrip.classList.remove('hidden');
				compareStrip.classList.add('is-warn');
				compareStripText.textContent = 'Можно отметить не более 3 элементов для сравнения';
			} else if (count > 0) {
				compareStrip.classList.remove('hidden', 'is-warn');
				const names = [...state.checkedTargets.values()].map((item) => item.label).join(' ↔ ');
				compareStripText.textContent = `К сравнению (${count}/3): ${names}`;
			} else {
				compareStrip.classList.add('hidden');
				compareStrip.classList.remove('is-warn');
				compareStripText.textContent = '';
			}
		}
	}

	function renderChips() {
		if (!chipsBar) {
			return;
		}
		const defs = [
			{ id: 'all', label: `Все (${state.totalCount})` },
			{ id: 'favorites', label: `★ Избранные (${state.favoriteCount})` },
			{ id: 'cfe', label: `CFE (${state.extensionCount})` },
		];
		const nodes = defs.map((def) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'ps-chip' + (state.activeChip === def.id ? ' is-active' : '');
			btn.textContent = def.label;
			btn.addEventListener('click', () => {
				state.activeChip = def.id;
				renderChips();
				renderSolutions();
			});
			return btn;
		});
		chipsBar.replaceChildren(...nodes);
	}

	function createActionButton(text, title, extraClass, onClick) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'ps-act-btn' + (extraClass ? ` ${extraClass}` : '');
		btn.textContent = text;
		btn.title = title;
		btn.setAttribute('aria-label', title);
		btn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			onClick(ev, btn);
		});
		return btn;
	}

	function closeContextMenu() {
		if (!contextMenuEl) {
			return;
		}
		contextMenuEl.classList.add('hidden');
		contextMenuEl.replaceChildren();
	}

	function openContextMenu(clientX, clientY, items) {
		if (!contextMenuEl || items.length === 0) {
			return;
		}
		const nodes = [];
		for (let i = 0; i < items.length; i += 1) {
			const item = items[i];
			if (item.separator) {
				const sep = document.createElement('div');
				sep.className = 'ps-ctx-sep';
				nodes.push(sep);
				continue;
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className =
				'ps-ctx-item' +
				(item.warn ? ' is-warn' : '') +
				(item.danger ? ' is-danger' : '');
			btn.setAttribute('role', 'menuitem');
			btn.textContent = item.label;
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				closeContextMenu();
				item.run();
			});
			nodes.push(btn);
		}
		contextMenuEl.replaceChildren(...nodes);
		contextMenuEl.classList.remove('hidden');

		const vw = window.innerWidth;
		const vh = window.innerHeight;
		const rect = contextMenuEl.getBoundingClientRect();
		const left = Math.max(4, Math.min(clientX, vw - rect.width - 6));
		const top = Math.max(4, Math.min(clientY, vh - rect.height - 6));
		contextMenuEl.style.left = `${left}px`;
		contextMenuEl.style.top = `${top}px`;
	}

	function buildSolutionContextItems(sol) {
		const isEdtCapable =
			sol.kind === 'edt' ||
			(Array.isArray(sol.extensions) && sol.extensions.some((ext) => ext.format === 'edt'));
		const openTarget = sol.solutionRoot || sol.configRoot;

		const items = [];

		if (!sol.inWindow || !sol.isCurrent) {
			items.push({
				label: sol.inWindow ? '✓ Сделать активным' : 'Открыть проект',
				run: () => {
					vscode.postMessage({ type: 'openProject', targetRoot: openTarget, name: sol.name });
				},
			});
		}

		items.push(
			{
				label: '↗ Открыть в новом окне',
				run: () => {
					vscode.postMessage({ type: 'openInNewWindow', targetRoot: sol.solutionRoot, name: sol.name });
				},
			},
			{
				label: '⇄ Сравнить…',
				run: () => {
					vscode.postMessage({
						type: 'compare',
						targets: [{ root: sol.configRoot, label: sol.configurationName || sol.name }],
					});
				},
			},
			{
				label: '🔗 Привязать к ИБ…',
				run: () => {
					vscode.postMessage({
						type: 'linkInfobase',
						targetRoot: sol.configRoot,
						configRoot: sol.configRoot,
						solutionRoot: sol.solutionRoot,
					});
				},
			},
			...(sol.kind === 'edt'
				? [
						{
							label: '+ Импортировать расширения из ИБ…',
							run: () => {
								vscode.postMessage({
									type: 'importExtensionsFromIb',
									solutionRoot: sol.solutionRoot,
									configRoot: sol.configRoot,
									linkedInfobase: sol.linkedInfobase || undefined,
								});
							},
						},
					]
				: []),
			{
				label: sol.isFavorite ? '★ Убрать из избранного' : '☆ Добавить в избранное',
				run: () => {
					vscode.postMessage({
						type: 'toggleFavorite',
						solutionRoot: sol.solutionRoot,
						configRoot: sol.configRoot,
						name: sol.name,
					});
				},
			}
		);

		if (isEdtCapable) {
			items.push({
				label: 'Открыть в 1C:EDT',
				run: () => {
					vscode.postMessage({
						type: 'openInEdt',
						solutionRoot: sol.solutionRoot,
						configRoot: sol.configRoot,
					});
				},
			});
		}

		items.push({
			label: 'Показать в проводнике',
			run: () => {
				vscode.postMessage({ type: 'revealInExplorer', targetRoot: sol.solutionRoot });
			},
		});

		if (sol.isFlatEdtProject === true) {
			items.push({
				label: '⚠ Мигрировать плоский EDT-проект',
				warn: true,
				run: () => {
					vscode.postMessage({ type: 'migrateFlatEdt', solutionRoot: sol.solutionRoot });
				},
			});
		}

		items.push({ separator: true });
		items.push({
			label: '🗑 Удалить проект…',
			danger: true,
			run: () => {
				state.pendingDeleteId = sol.id;
				state.pendingDeleteMoveToTrash = false;
				renderSolutions();
			},
		});

		return items;
	}

	function buildExtensionContextItems(sol, ext) {
		const items = [];
		if (sol.inWindow && !ext.isCurrent) {
			items.push({
				label: '✓ Сделать текущим',
				run: () => {
					vscode.postMessage({ type: 'openProject', targetRoot: ext.root, name: ext.name });
				},
			});
		}
		if (
			sol.inWindow &&
			ext.isCurrent &&
			pathKey(sol.solutionRoot) !== pathKey(ext.root) &&
			pathKey(sol.configRoot) !== pathKey(ext.root)
		) {
			const mainTarget = sol.solutionRoot || sol.configRoot;
			items.push({
				label: '↩ Сделать активной основную конфигурацию',
				run: () => {
					vscode.postMessage({ type: 'openProject', targetRoot: mainTarget, name: sol.name });
				},
			});
		}
		items.push(
			{
				label: '⇄ Сравнить…',
				run: () => {
					vscode.postMessage({
						type: 'compare',
						targets: [{ root: ext.root, label: ext.configurationName || ext.name }],
					});
				},
			},
			{
				label: '🔗 Привязать к ИБ…',
				run: () => {
					vscode.postMessage({ type: 'linkInfobase', targetRoot: ext.root });
				},
			},
			{
				label: '↗ Открыть в новом окне',
				run: () => {
					vscode.postMessage({ type: 'openInNewWindow', targetRoot: ext.root, name: ext.name });
				},
			},
			{
				label: 'Показать в проводнике',
				run: () => {
					vscode.postMessage({ type: 'revealInExplorer', targetRoot: ext.root });
				},
			},
			{ separator: true },
			{
				label: '🗑 Удалить расширение…',
				danger: true,
				run: () => {
					state.pendingDeleteId = null;
					state.pendingDeleteExtKey = pathKey(ext.root);
					renderSolutions();
				},
			}
		);
		return items;
	}

	function renderExtensionRow(sol, ext) {
		const row = document.createElement('div');
		row.className = 'ps-child-row' + (ext.isCurrent ? ' is-current' : '');
		row.title = ext.root;

		const cb = document.createElement('input');
		cb.type = 'checkbox';
		cb.className = 'ps-check';
		cb.checked = state.checkedTargets.has(pathKey(ext.root));
		cb.title = 'Отметить расширение для сравнения';
		cb.addEventListener('click', (ev) => {
			ev.stopPropagation();
			toggleCheckedTarget(ext.root, `${sol.name} → ${ext.name}`, cb);
		});

		const main = document.createElement('div');
		main.className = 'ps-child-main';

		const tag = document.createElement('span');
		tag.className = 'ps-child-tag';
		tag.textContent = 'CFE';

		const nameEl = document.createElement('span');
		nameEl.className = 'ps-child-name';
		nameEl.textContent = ext.name;

		main.append(tag, nameEl);

		if (ext.isCurrent) {
			const curBadge = document.createElement('span');
			curBadge.className = 'ps-badge is-current-pill';
			curBadge.textContent = 'Активный';
			main.appendChild(curBadge);
		}

		if (ext.runtimeVersion) {
			const ver = document.createElement('span');
			ver.className = 'ps-badge';
			ver.textContent = ext.runtimeVersion;
			main.appendChild(ver);
		}
		if (ext.linkedInfobase && ext.linkedInfobase.name) {
			const ib = document.createElement('span');
			ib.className = 'ps-badge is-ib';
			ib.textContent = `🔗 ${ext.linkedInfobase.name}`;
			main.appendChild(ib);
		}

		const actions = document.createElement('div');
		actions.className = 'ps-actions';
		actions.append(
			createActionButton('⇄', 'Сравнить расширение', 'ps-act-hover', () => {
				vscode.postMessage({
					type: 'compare',
					targets: [{ root: ext.root, label: ext.configurationName || ext.name }],
				});
			}),
			createActionButton('🔗', 'Привязать к ИБ', 'ps-act-hover', () => {
				vscode.postMessage({ type: 'linkInfobase', targetRoot: ext.root });
			}),
			createActionButton('🗑', 'Удалить расширение', 'ps-act-hover', () => {
				state.pendingDeleteId = null;
				state.pendingDeleteExtKey = pathKey(ext.root);
				renderSolutions();
			}),
			createActionButton('⋯', 'Действия', 'ps-act-hover', (ev) => {
				openContextMenu(ev.clientX, ev.clientY, buildExtensionContextItems(sol, ext));
			})
		);

		row.addEventListener('click', () => {
			if (sol.inWindow) {
				vscode.postMessage({ type: 'openProject', targetRoot: ext.root, name: ext.name });
			}
		});
		row.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			openContextMenu(ev.clientX, ev.clientY, buildExtensionContextItems(sol, ext));
		});

		row.append(cb, main, actions);
		return row;
	}

	function renderExternalRow(extObj) {
		const row = document.createElement('div');
		row.className = 'ps-child-row';
		row.title = extObj.root;

		const main = document.createElement('div');
		main.className = 'ps-child-main';

		const tag = document.createElement('span');
		tag.className = 'ps-child-tag is-ext';
		tag.textContent = extObj.kind === 'report' ? 'ERF' : extObj.kind === 'mixed' ? 'EPF/ERF' : 'EPF';

		const nameEl = document.createElement('span');
		nameEl.className = 'ps-child-name';
		nameEl.textContent = extObj.name;

		main.append(tag, nameEl);

		const actions = document.createElement('div');
		actions.className = 'ps-actions';
		actions.append(
			createActionButton('📂', 'Показать в проводнике', 'ps-act-hover', () => {
				vscode.postMessage({ type: 'revealInExplorer', targetRoot: extObj.root });
			})
		);

		row.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			openContextMenu(ev.clientX, ev.clientY, [
				{
					label: 'Показать в проводнике',
					run: () => {
						vscode.postMessage({ type: 'revealInExplorer', targetRoot: extObj.root });
					},
				},
			]);
		});

		row.append(main, actions);
		return row;
	}

	function renderSolutionCard(sol) {
		const wrap = document.createElement('div');
		wrap.className = 'ps-solution-wrap';

		const exts = Array.isArray(sol.extensions) ? sol.extensions : [];
		const externals = Array.isArray(sol.externals) ? sol.externals : [];
		const hasChildren = exts.length > 0 || externals.length > 0;

		if (
			hasChildren &&
			(sol.isCurrent || sol.hasCurrentChild === true) &&
			!state.autoExpandedCurrentOnce.has(sol.id)
		) {
			state.autoExpandedCurrentOnce.add(sol.id);
			state.expandedIds.add(sol.id);
		}
		const forceExpandByFilter =
			hasChildren && (state.activeChip === 'cfe' || state.query.length > 0);
		const isExpanded = hasChildren && (state.expandedIds.has(sol.id) || forceExpandByFilter);

		const card = document.createElement('div');
		card.className =
			'ps-card' +
			(sol.isCurrent ? ' is-current' : sol.hasCurrentChild ? ' has-current-child' : '');
		card.title = sol.solutionRoot !== sol.configRoot
			? `${sol.solutionRoot}\nКонфигурация: ${sol.configRoot}`
			: sol.configRoot;

		if (hasChildren) {
			const chev = document.createElement('button');
			chev.type = 'button';
			chev.className = 'ps-chevron';
			chev.textContent = isExpanded ? '▾' : '▸';
			chev.title = isExpanded ? 'Свернуть дочерние элементы' : 'Развернуть CFE и внешние объекты';
			chev.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (state.expandedIds.has(sol.id)) {
					state.expandedIds.delete(sol.id);
				} else {
					state.expandedIds.add(sol.id);
				}
				renderSolutions();
			});
			card.appendChild(chev);
		} else {
			const spacer = document.createElement('span');
			spacer.className = 'ps-chevron-spacer';
			card.appendChild(spacer);
		}

		const cb = document.createElement('input');
		cb.type = 'checkbox';
		cb.className = 'ps-check';
		cb.checked = state.checkedTargets.has(pathKey(sol.configRoot));
		cb.title = 'Отметить решение для сравнения';
		cb.addEventListener('click', (ev) => {
			ev.stopPropagation();
			toggleCheckedTarget(sol.configRoot, sol.name, cb);
		});
		card.appendChild(cb);

		const main = document.createElement('div');
		main.className = 'ps-card-main';

		const titleRow = document.createElement('div');
		titleRow.className = 'ps-title-row';

		const nameEl = document.createElement('span');
		nameEl.className = 'ps-name';
		nameEl.textContent = sol.name;
		titleRow.appendChild(nameEl);

		const kindBadge = document.createElement('span');
		kindBadge.className = 'ps-badge' + (sol.kind === 'edt' ? ' is-edt' : '');
		kindBadge.textContent = formatBadgeText(sol.kind);
		titleRow.appendChild(kindBadge);

		if (sol.isCurrent) {
			const curBadge = document.createElement('span');
			curBadge.className = 'ps-badge is-current-pill';
			curBadge.textContent = 'Активный';
			titleRow.appendChild(curBadge);
		} else if (sol.inWindow) {
			const winBadge = document.createElement('span');
			winBadge.className = 'ps-badge is-in-window';
			winBadge.textContent = 'В окне';
			titleRow.appendChild(winBadge);
		}

		if (sol.isFlatEdtProject) {
			const flatBadge = document.createElement('span');
			flatBadge.className = 'ps-badge is-flat-warn';
			flatBadge.textContent = 'Плоский EDT';
			flatBadge.title = 'Рекомендуется мигрировать в стандартную структуру Workspace 1C:EDT';
			titleRow.appendChild(flatBadge);
		}

		main.appendChild(titleRow);

		const metaRow = document.createElement('div');
		metaRow.className = 'ps-meta-row';

		if (sol.linkedInfobase && sol.linkedInfobase.name) {
			const ibBadge = document.createElement('span');
			ibBadge.className = 'ps-badge is-ib';
			ibBadge.textContent = `🔗 ${sol.linkedInfobase.name}`;
			ibBadge.title = sol.linkedInfobase.connect || sol.linkedInfobase.name;
			metaRow.appendChild(ibBadge);
		}

		if (sol.runtimeVersion) {
			const rtBadge = document.createElement('span');
			rtBadge.className = 'ps-badge';
			rtBadge.textContent = sol.runtimeVersion;
			metaRow.appendChild(rtBadge);
		}

		if (exts.length > 0) {
			const cfeBadge = document.createElement('span');
			cfeBadge.className = 'ps-badge';
			cfeBadge.textContent = `CFE: ${exts.length}`;
			metaRow.appendChild(cfeBadge);
		}

		if (externals.length > 0) {
			const extBadge = document.createElement('span');
			extBadge.className = 'ps-badge';
			extBadge.textContent = `EPF/ERF: ${externals.length}`;
			metaRow.appendChild(extBadge);
		}

		if (metaRow.childNodes.length > 0) {
			main.appendChild(metaRow);
		}

		const pathEl = document.createElement('div');
		pathEl.className = 'ps-path';
		pathEl.textContent = sol.solutionRoot;
		main.appendChild(pathEl);

		card.appendChild(main);

		const actions = document.createElement('div');
		actions.className = 'ps-actions';

		const starBtn = createActionButton(
			sol.isFavorite ? '★' : '☆',
			sol.isFavorite ? 'Убрать из избранного' : 'Добавить в избранное',
			'ps-star-btn' + (sol.isFavorite ? ' is-fav' : ' ps-act-hover'),
			() => {
				vscode.postMessage({
					type: 'toggleFavorite',
					solutionRoot: sol.solutionRoot,
					configRoot: sol.configRoot,
					name: sol.name,
				});
			}
		);
		actions.appendChild(starBtn);

		actions.appendChild(
			createActionButton('⇄', 'Сравнить', 'ps-act-hover', () => {
				vscode.postMessage({
					type: 'compare',
					targets: [{ root: sol.configRoot, label: sol.configurationName || sol.name }],
				});
			})
		);

		actions.appendChild(
			createActionButton('🔗', 'Привязать к ИБ', 'ps-act-hover', () => {
				vscode.postMessage({
					type: 'linkInfobase',
					targetRoot: sol.configRoot,
					configRoot: sol.configRoot,
					solutionRoot: sol.solutionRoot,
				});
			})
		);

		actions.appendChild(
			createActionButton('↗', 'Открыть в новом окне', 'ps-act-hover', () => {
				vscode.postMessage({ type: 'openInNewWindow', targetRoot: sol.solutionRoot, name: sol.name });
			})
		);

		actions.appendChild(
			createActionButton('⋯', 'Дополнительные действия', 'ps-act-hover', (ev) => {
				openContextMenu(ev.clientX, ev.clientY, buildSolutionContextItems(sol));
			})
		);

		card.appendChild(actions);

		card.addEventListener('click', () => {
			const targetRoot = sol.solutionRoot || sol.configRoot;
			vscode.postMessage({ type: 'openProject', targetRoot, name: sol.name });
		});

		card.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			openContextMenu(ev.clientX, ev.clientY, buildSolutionContextItems(sol));
		});

		wrap.appendChild(card);

		if (state.pendingDeleteId === sol.id) {
			wrap.appendChild(renderDeleteConfirmPanel(sol, exts.length));
		}

		if (isExpanded) {
			const childrenBox = document.createElement('div');
			childrenBox.className = 'ps-children';
			for (let i = 0; i < exts.length; i += 1) {
				childrenBox.appendChild(renderExtensionRow(sol, exts[i]));
				if (state.pendingDeleteExtKey === pathKey(exts[i].root)) {
					childrenBox.appendChild(renderExtensionDeleteConfirmPanel(sol, exts[i]));
				}
			}
			for (let i = 0; i < externals.length; i += 1) {
				childrenBox.appendChild(renderExternalRow(externals[i]));
			}
			wrap.appendChild(childrenBox);
		}

		return wrap;
	}

	function renderExtensionDeleteConfirmPanel(sol, ext) {
		const panel = document.createElement('div');
		panel.className = 'ps-delete-confirm';
		panel.setAttribute('role', 'region');
		panel.setAttribute('aria-label', 'Подтверждение удаления расширения');
		panel.addEventListener('click', (ev) => {
			ev.stopPropagation();
		});

		const title = document.createElement('div');
		title.className = 'ps-delete-title';
		title.textContent = `Удалить расширение «${ext.name}»`;
		panel.appendChild(title);

		const pathEl = document.createElement('div');
		pathEl.className = 'ps-delete-path';
		pathEl.textContent = ext.root;
		panel.appendChild(pathEl);

		const note = document.createElement('div');
		note.className = 'ps-delete-note';
		note.textContent = 'Расширение будет отвязано от 1C:EDT (.metadata/) и перемещено в корзину ОС.';
		panel.appendChild(note);

		const actionsRow = document.createElement('div');
		actionsRow.className = 'ps-delete-actions';

		const confirmBtn = document.createElement('button');
		confirmBtn.type = 'button';
		confirmBtn.className = 'ps-btn-danger';
		confirmBtn.textContent = 'Удалить';
		confirmBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			state.pendingDeleteExtKey = null;
			renderSolutions();
			vscode.postMessage({
				type: 'deleteExtension',
				solutionRoot: sol.solutionRoot,
				configRoot: sol.configRoot,
				targetRoot: ext.root,
				name: ext.name,
			});
		});

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'ps-tool-btn';
		cancelBtn.textContent = 'Отмена';
		cancelBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			state.pendingDeleteExtKey = null;
			renderSolutions();
		});

		actionsRow.append(confirmBtn, cancelBtn);
		panel.appendChild(actionsRow);
		return panel;
	}

	function renderDeleteConfirmPanel(sol, extCount) {
		const panel = document.createElement('div');
		panel.className = 'ps-delete-confirm';
		panel.setAttribute('role', 'region');
		panel.setAttribute('aria-label', 'Подтверждение удаления проекта');
		panel.addEventListener('click', (ev) => {
			ev.stopPropagation();
		});

		const title = document.createElement('div');
		title.className = 'ps-delete-title';
		title.textContent = 'Удалить проект из списка';
		panel.appendChild(title);

		const pathEl = document.createElement('div');
		pathEl.className = 'ps-delete-path';
		pathEl.textContent = sol.solutionRoot;
		panel.appendChild(pathEl);

		if (extCount > 0) {
			const note = document.createElement('div');
			note.className = 'ps-delete-note';
			note.textContent = `При перемещении в корзину затронет вложенных CFE: ${extCount}`;
			panel.appendChild(note);
		}

		const checkLabel = document.createElement('label');
		checkLabel.className = 'ps-delete-check-label';
		const trashCb = document.createElement('input');
		trashCb.type = 'checkbox';
		trashCb.checked = state.pendingDeleteMoveToTrash === true;
		trashCb.addEventListener('change', () => {
			state.pendingDeleteMoveToTrash = trashCb.checked;
		});
		const checkText = document.createElement('span');
		checkText.textContent = 'Поместить файлы в корзину';
		checkLabel.append(trashCb, checkText);
		panel.appendChild(checkLabel);

		const actionsRow = document.createElement('div');
		actionsRow.className = 'ps-delete-actions';

		const confirmBtn = document.createElement('button');
		confirmBtn.type = 'button';
		confirmBtn.className = 'ps-btn-danger';
		confirmBtn.textContent = 'Подтвердить';
		confirmBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			const moveToTrash = state.pendingDeleteMoveToTrash === true;
			state.pendingDeleteId = null;
			state.pendingDeleteMoveToTrash = false;
			renderSolutions();
			vscode.postMessage({
				type: 'deleteProject',
				solutionRoot: sol.solutionRoot,
				configRoot: sol.configRoot,
				name: sol.name,
				moveToTrash,
			});
		});

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'ps-tool-btn';
		cancelBtn.textContent = 'Отмена';
		cancelBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			state.pendingDeleteId = null;
			state.pendingDeleteMoveToTrash = false;
			renderSolutions();
		});

		actionsRow.append(confirmBtn, cancelBtn);
		panel.appendChild(actionsRow);
		return panel;
	}

	function renderEmptyState() {
		const box = document.createElement('div');
		box.className = 'ps-empty';

		const msg = document.createElement('div');
		const hasAny = state.totalCount > 0;
		if (state.scanning && !hasAny) {
			msg.textContent = 'Поиск проектов 1С на диске…';
		} else if (hasAny) {
			msg.textContent = 'По текущему фильтру или запросу решения не найдены.';
		} else {
			msg.textContent = 'Решения 1С пока не найдены. Откройте папку, создайте проект из ИБ или укажите папки поиска в настройках.';
		}
		box.appendChild(msg);

		const actions = document.createElement('div');
		actions.className = 'ps-empty-actions';

		if (hasAny) {
			const resetBtn = document.createElement('button');
			resetBtn.type = 'button';
			resetBtn.className = 'ps-tool-btn';
			resetBtn.textContent = 'Сбросить фильтр';
			resetBtn.addEventListener('click', () => {
				state.activeChip = 'all';
				state.query = '';
				if (searchInput) {
					searchInput.value = '';
				}
				if (searchClearBtn) {
					searchClearBtn.classList.add('hidden');
				}
				renderChips();
				renderSolutions();
			});
			actions.appendChild(resetBtn);
		} else {
			const ibBtn = document.createElement('button');
			ibBtn.type = 'button';
			ibBtn.className = 'agy-btn-primary ps-tool-btn ps-tool-primary';
			ibBtn.textContent = '+ Создать из ИБ';
			ibBtn.addEventListener('click', () => {
				vscode.postMessage({ type: 'toolbarAction', action: 'createFromIb' });
			});
			const cfgBtn = document.createElement('button');
			cfgBtn.type = 'button';
			cfgBtn.className = 'ps-tool-btn';
			cfgBtn.textContent = 'Настройки папок';
			cfgBtn.addEventListener('click', () => {
				vscode.postMessage({ type: 'toolbarAction', action: 'openSettings' });
			});
			actions.append(ibBtn, cfgBtn);
		}

		box.appendChild(actions);
		return box;
	}

	function renderSolutions() {
		if (!solutionsList) {
			return;
		}
		const q = state.query.trim().toLowerCase();
		const filtered = filterSolutions(state.allSolutions, state.activeChip, q);

		if (filtered.length > 0) {
			const cards = document.createElement('div');
			cards.className = 'ps-group-cards';
			for (let i = 0; i < filtered.length; i += 1) {
				cards.appendChild(renderSolutionCard(filtered[i]));
			}
			solutionsList.replaceChildren(cards);
		} else {
			solutionsList.replaceChildren(renderEmptyState());
		}
	}

	function renderHiddenBar() {
		if (!hiddenBar || !hiddenBarText) {
			return;
		}
		if (state.hiddenCount > 0) {
			hiddenBar.classList.remove('hidden');
			hiddenBarText.textContent = `Скрыто проектов: ${state.hiddenCount}`;
		} else {
			hiddenBar.classList.add('hidden');
			hiddenBarText.textContent = '';
		}
	}

	// Toolbar events
	if (createFromIbBtn) {
		createFromIbBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'toolbarAction', action: 'createFromIb' });
		});
	}
	if (importFromGitlabBtn) {
		importFromGitlabBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'toolbarAction', action: 'importFromGitlab' });
		});
	}
	if (createNewBtn) {
		createNewBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'toolbarAction', action: 'createNew' });
		});
	}
	if (compareSelectedBtn) {
		compareSelectedBtn.addEventListener('click', () => {
			const targets = [...state.checkedTargets.values()];
			if (targets.length === 0 || targets.length > MAX_COMPARE_CHECKED) {
				return;
			}
			vscode.postMessage({ type: 'compare', targets });
		});
	}
	if (refreshBtn) {
		refreshBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'toolbarAction', action: 'refresh' });
		});
	}
	if (settingsBtn) {
		settingsBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'toolbarAction', action: 'openSettings' });
		});
	}
	if (clearCheckedBtn) {
		clearCheckedBtn.addEventListener('click', () => {
			state.checkedTargets.clear();
			state.showingLimitWarn = false;
			renderCompareControls();
			renderSolutions();
		});
	}
	if (restoreHiddenBtn) {
		restoreHiddenBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'restoreHiddenProjects' });
		});
	}

	// Search events
	if (searchInput) {
		searchInput.addEventListener('input', () => {
			state.query = searchInput.value;
			if (searchClearBtn) {
				searchClearBtn.classList.toggle('hidden', state.query.length === 0);
			}
			renderSolutions();
		});
		searchInput.addEventListener('keydown', (ev) => {
			if (ev.key === 'Escape' && searchInput.value) {
				ev.preventDefault();
				state.query = '';
				searchInput.value = '';
				if (searchClearBtn) {
					searchClearBtn.classList.add('hidden');
				}
				renderSolutions();
			}
		});
	}
	if (searchClearBtn && searchInput) {
		searchClearBtn.addEventListener('click', () => {
			state.query = '';
			searchInput.value = '';
			searchClearBtn.classList.add('hidden');
			searchInput.focus();
			renderSolutions();
		});
	}

	// Global context menu & delete confirmation dismissal
	document.addEventListener('click', () => closeContextMenu());
	document.addEventListener('keydown', (ev) => {
		if (ev.key === 'Escape') {
			closeContextMenu();
			if (state.pendingDeleteId !== null) {
				state.pendingDeleteId = null;
				state.pendingDeleteMoveToTrash = false;
				renderSolutions();
			}
		}
	});
	if (solutionsList) {
		solutionsList.addEventListener('scroll', () => closeContextMenu(), { passive: true });
	}

	// Extension host messages
	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.type === 'agyThemeChanged') {
			applyAgyUiTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'focusSearch' && searchInput) {
			searchInput.focus();
			searchInput.select();
			return;
		}
		if (msg.type === 'stateUpdate' && msg.payload) {
			const payload = msg.payload;
			applyAgyUiTheme(payload.uiTheme);
			state.windowSolutions = Array.isArray(payload.windowSolutions) ? payload.windowSolutions : [];
			state.diskSolutions = Array.isArray(payload.diskSolutions) ? payload.diskSolutions : [];
			state.allSolutions = Array.isArray(payload.allSolutions)
				? payload.allSolutions
				: [...state.windowSolutions, ...state.diskSolutions];
			state.hiddenSolutions = Array.isArray(payload.hiddenSolutions) ? payload.hiddenSolutions : [];
			state.hiddenCount = Number(payload.hiddenCount) || state.hiddenSolutions.length;
			state.totalCount = Number(payload.totalCount) || state.allSolutions.length;
			state.windowCount = Number(payload.windowCount) || state.windowSolutions.length;
			state.favoriteCount = Number(payload.favoriteCount) || 0;
			state.extensionCount = Number(payload.extensionCount) || 0;
			state.scanning = payload.scanning === true;

			if (
				state.pendingDeleteId !== null &&
				!state.allSolutions.some((sol) => sol && sol.id === state.pendingDeleteId)
			) {
				state.pendingDeleteId = null;
				state.pendingDeleteMoveToTrash = false;
			}

			const validCompareKeys = new Set();
			for (let i = 0; i < state.allSolutions.length; i += 1) {
				const sol = state.allSolutions[i];
				const cfgKey = pathKey(sol.configRoot);
				if (cfgKey) {
					validCompareKeys.add(cfgKey);
				}
				const exts = Array.isArray(sol.extensions) ? sol.extensions : [];
				for (let j = 0; j < exts.length; j += 1) {
					const extKey = pathKey(exts[j].root);
					if (extKey) {
						validCompareKeys.add(extKey);
					}
				}
			}
			for (const key of [...state.checkedTargets.keys()]) {
				if (!validCompareKeys.has(key)) {
					state.checkedTargets.delete(key);
				}
			}
			if (state.checkedTargets.size < MAX_COMPARE_CHECKED) {
				state.showingLimitWarn = false;
			}

			renderChips();
			renderCompareControls();
			renderSolutions();
			renderHiddenBar();
		}
	});

	renderChips();
	renderCompareControls();
	renderSolutions();
	renderHiddenBar();
	vscode.postMessage({ type: 'ready' });
})();
