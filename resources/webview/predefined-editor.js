(function () {
	const vscode = acquireVsCodeApi();
	const init = window.__INITIAL_DATA__ || {};

	let doc = cloneDoc(init.document);
	let dirty = false;
	let saving = false;
	let selectedId = '';
	const expandedIds = new Set();

	const IDENTIFIER_1C_RE = /^[A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё0-9_]*$/;
	const ACCOUNT_TYPE_LABELS = {
		Active: 'Активный',
		Passive: 'Пассивный',
		ActivePassive: 'Активно-пассивный',
	};

	const countBadge = document.getElementById('countBadge');
	const dirtyBadge = document.getElementById('dirtyBadge');
	const saveStatus = document.getElementById('saveStatus');
	const constraintsBar = document.getElementById('constraintsBar');
	const addItemBtn = document.getElementById('addItemBtn');
	const addFolderBtn = document.getElementById('addFolderBtn');
	const saveBtn = document.getElementById('saveBtn');
	const reloadBtn = document.getElementById('reloadBtn');
	const externalBanner = document.getElementById('externalChangeBanner');
	const searchInput = document.getElementById('searchInput');
	const expandAllBtn = document.getElementById('expandAllBtn');
	const collapseAllBtn = document.getElementById('collapseAllBtn');
	const validationSummary = document.getElementById('validationSummary');
	const itemsHead = document.getElementById('itemsHead');
	const itemsBody = document.getElementById('itemsBody');
	const emptyState = document.getElementById('emptyState');
	const inspectorPane = document.getElementById('inspectorPane');

	function createUuid() {
		if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
			return crypto.randomUUID();
		}
		return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
			const r = (Math.random() * 16) | 0;
			const v = c === 'x' ? r : (r & 0x3) | 0x8;
			return v.toString(16);
		});
	}

	function cloneItem(item) {
		const src = item && typeof item === 'object' ? item : {};
		const out = {
			id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : createUuid(),
			name: typeof src.name === 'string' ? src.name : '',
			description: typeof src.description === 'string' ? src.description : '',
			code: typeof src.code === 'string' ? src.code : '',
			children: Array.isArray(src.children) ? src.children.map(cloneItem) : [],
		};
		if (typeof src.isFolder === 'boolean') {
			out.isFolder = src.isFolder;
		}
		if (Array.isArray(src.types)) {
			out.types = src.types.map(String);
		}
		if (typeof src.accountType === 'string') {
			out.accountType = src.accountType;
		}
		if (typeof src.offBalance === 'boolean') {
			out.offBalance = src.offBalance;
		}
		if (typeof src.order === 'string') {
			out.order = src.order;
		}
		if (Array.isArray(src.accountingFlags)) {
			out.accountingFlags = src.accountingFlags.map(String);
		}
		if (Array.isArray(src.extDimensionTypes)) {
			out.extDimensionTypes = src.extDimensionTypes.map(function (dim) {
				return {
					name: String((dim && dim.name) || ''),
					turnoversOnly: Boolean(dim && dim.turnoversOnly),
					accountingFlags: Array.isArray(dim && dim.accountingFlags) ? dim.accountingFlags.map(String) : [],
				};
			});
		}
		if (typeof src.actionPeriodIsBase === 'boolean') {
			out.actionPeriodIsBase = src.actionPeriodIsBase;
		}
		if (Array.isArray(src.base)) {
			out.base = src.base.map(String);
		}
		if (Array.isArray(src.leading)) {
			out.leading = src.leading.map(String);
		}
		if (Array.isArray(src.displaced)) {
			out.displaced = src.displaced.map(String);
		}
		return out;
	}

	function cloneDoc(source) {
		const s = source && typeof source === 'object' ? source : {};
		const meta = s.meta && typeof s.meta === 'object' ? Object.assign({}, s.meta) : {};
		return {
			meta: meta,
			items: Array.isArray(s.items) ? s.items.map(cloneItem) : [],
		};
	}

	function supportsFolders() {
		const m = doc.meta || {};
		return Boolean(
			m.hierarchical &&
			(m.kind === 'Catalog' || m.kind === 'ChartOfCharacteristicTypes') &&
			m.hierarchyType !== 'HierarchyOfItems'
		);
	}

	function canItemHaveChildren(item, depth) {
		const m = doc.meta || {};
		if (!m.hierarchical) {
			return false;
		}
		if (m.limitLevelCount && m.levelCount > 0 && depth >= m.levelCount) {
			return false;
		}
		if (supportsFolders()) {
			return Boolean(item.isFolder);
		}
		return m.kind === 'ChartOfAccounts' || m.hierarchyType === 'HierarchyOfItems';
	}

	function countItems(list) {
		let total = 0;
		for (const item of list) {
			total += 1 + countItems(item.children || []);
		}
		return total;
	}

	function expandInitialTree(list) {
		for (const item of list) {
			if (item.children && item.children.length > 0) {
				expandedIds.add(item.id);
				expandInitialTree(item.children);
			}
		}
	}

	function findItemLoc(list, id, parent, depth) {
		for (let i = 0; i < list.length; i += 1) {
			const item = list[i];
			if (item.id === id) {
				return { item: item, list: list, index: i, parent: parent, depth: depth };
			}
			if (item.children && item.children.length > 0) {
				const found = findItemLoc(item.children, id, item, depth + 1);
				if (found) {
					return found;
				}
			}
		}
		return null;
	}

	function collectAllNames(list, out) {
		for (const item of list) {
			if (item.name) {
				out.add(item.name);
			}
			collectAllNames(item.children || [], out);
		}
	}

	function generateUniqueName(isFolder) {
		const prefix = isFolder ? 'Группа' : 'Элемент';
		const existing = new Set();
		collectAllNames(doc.items, existing);
		let idx = 1;
		while (existing.has(prefix + idx)) {
			idx += 1;
		}
		return prefix + idx;
	}

	function createNewItem(isFolder) {
		const kind = doc.meta.kind;
		const item = {
			id: createUuid(),
			name: generateUniqueName(Boolean(isFolder)),
			description: '',
			code: '',
			children: [],
		};
		if (kind === 'Catalog' || kind === 'ChartOfCharacteristicTypes') {
			item.isFolder = Boolean(isFolder);
			if (kind === 'ChartOfCharacteristicTypes' && !isFolder) {
				item.types = ['String'];
			}
		} else if (kind === 'ChartOfAccounts') {
			item.accountType = 'Active';
			item.offBalance = false;
			item.order = '';
			item.accountingFlags = [];
			item.extDimensionTypes = [];
		} else if (kind === 'ChartOfCalculationTypes') {
			item.actionPeriodIsBase = false;
			item.base = [];
			item.leading = [];
			item.displaced = [];
		}
		return item;
	}

	function validateAll() {
		const issues = [];
		const seenNames = new Map();
		const seenCodes = new Map();
		const m = doc.meta || {};
		const allowFolders = supportsFolders();

		function walk(list, level) {
			for (const item of list) {
				const trimmed = String(item.name || '').trim();
				if (!trimmed) {
					issues.push({ itemId: item.id, message: 'Имя предопределённого элемента не может быть пустым.' });
				} else {
					if (!IDENTIFIER_1C_RE.test(trimmed)) {
						issues.push({
							itemId: item.id,
							message: 'Имя «' + trimmed + '» не является допустимым идентификатором 1С.',
						});
					}
					const lower = trimmed.toLowerCase();
					if (seenNames.has(lower)) {
						issues.push({
							itemId: item.id,
							message: 'Дублирующееся имя «' + trimmed + '» (совпадает с «' + seenNames.get(lower) + '»).',
						});
					} else {
						seenNames.set(lower, trimmed);
					}
				}

				const desc = String(item.description || '');
				if (m.descriptionLength > 0 && desc.length > m.descriptionLength) {
					issues.push({
						itemId: item.id,
						message: 'Длина наименования (' + desc.length + ') превышает допустимую (' + m.descriptionLength + ').',
					});
				}

				const code = String(item.code || '');
				if (m.codeLength > 0 && code.length > m.codeLength) {
					issues.push({
						itemId: item.id,
						message: 'Длина кода (' + code.length + ') превышает допустимую (' + m.codeLength + ').',
					});
				}
				if (m.codeType === 'Number' && code.length > 0 && !/^\d+$/.test(code)) {
					issues.push({
						itemId: item.id,
						message: 'Код «' + code + '» должен содержать только цифры.',
					});
				}
				if (m.checkUnique && code.trim().length > 0) {
					const codeKey = m.codeType === 'Number' ? String(Number.parseInt(code, 10)) : code.trim();
					if (seenCodes.has(codeKey)) {
						issues.push({
							itemId: item.id,
							message: 'Неуникальный код «' + code + '» (уже у «' + seenCodes.get(codeKey) + '»).',
						});
					} else {
						seenCodes.set(codeKey, trimmed || item.id);
					}
				}
				if (item.isFolder && !allowFolders) {
					issues.push({
						itemId: item.id,
						message: 'Группа (папка) запрещена настройками иерархии объекта.',
					});
				}
				if (m.limitLevelCount && m.levelCount > 0 && level > m.levelCount) {
					issues.push({
						itemId: item.id,
						message: 'Глубина иерархии (' + level + ') превышает допустимую (' + m.levelCount + ').',
					});
				}
				if (item.children && item.children.length > 0) {
					if (!m.hierarchical) {
						issues.push({
							itemId: item.id,
							message: 'У неиерархического объекта не допускаются дочерние элементы.',
						});
					} else if (allowFolders && !item.isFolder) {
						issues.push({
							itemId: item.id,
							message: 'Дочерние элементы допустимы только внутри группы (папки).',
						});
					}
					walk(item.children, level + 1);
				}
			}
		}

		walk(doc.items, 1);
		return issues;
	}

	function setDirty(nextDirty) {
		dirty = nextDirty;
		dirtyBadge.classList.toggle('hidden', !dirty);
		saveBtn.disabled = !dirty || saving;
		if (dirty) {
			saveStatus.textContent = '';
			saveStatus.classList.remove('pe-status-error');
		}
	}

	function updateHeaderAndConstraints() {
		const m = doc.meta || {};
		countBadge.textContent = 'Элементов: ' + countItems(doc.items);

		const parts = [];
		const codeTypeLabel = m.codeType === 'Number' ? 'Число' : 'Строка';
		parts.push('Длина кода: ' + (m.codeLength || 0) + ' (' + codeTypeLabel + ')');
		parts.push('Длина наименования: ' + (m.descriptionLength || 0));
		if (m.checkUnique) {
			parts.push('Контроль уникальности кода');
		}
		if (m.hierarchical) {
			const hierLabel =
				m.hierarchyType === 'HierarchyOfItems' ? 'Иерархия элементов' : 'Иерархия групп и элементов';
			parts.push(hierLabel);
			if (m.limitLevelCount && m.levelCount > 0) {
				parts.push('Макс. уровней: ' + m.levelCount);
			}
		} else {
			parts.push('Неиерархический');
		}
		if (m.kind === 'ChartOfAccounts' && m.maxExtDimensionCount !== undefined) {
			parts.push('Макс. субконто: ' + m.maxExtDimensionCount);
		}
		constraintsBar.textContent = parts.join(' · ');

		addFolderBtn.classList.toggle('hidden', !supportsFolders());
		const isHier = Boolean(m.hierarchical);
		expandAllBtn.classList.toggle('hidden', !isHier);
		collapseAllBtn.classList.toggle('hidden', !isHier);
	}

	function updateValidationDisplays(issues) {
		const errorIds = new Set();
		for (const issue of issues) {
			if (issue.itemId) {
				errorIds.add(issue.itemId);
			}
		}
		if (issues.length > 0) {
			validationSummary.textContent = 'Ошибок проверки: ' + issues.length;
			validationSummary.classList.remove('hidden');
		} else {
			validationSummary.textContent = '';
			validationSummary.classList.add('hidden');
		}
		const inspectorIssuesBox = document.getElementById('inspectorIssuesBox');
		if (inspectorIssuesBox) {
			const selectedIssues = issues.filter(function (issue) {
				return issue.itemId === selectedId;
			});
			inspectorIssuesBox.replaceChildren();
			if (selectedIssues.length > 0) {
				inspectorIssuesBox.classList.remove('hidden');
				for (const issue of selectedIssues) {
					const row = document.createElement('div');
					row.className = 'pe-issue-item';
					row.textContent = issue.message;
					inspectorIssuesBox.appendChild(row);
				}
			} else {
				inspectorIssuesBox.classList.add('hidden');
			}
		}
		return errorIds;
	}

	function getColumnsSpec() {
		const kind = doc.meta.kind;
		if (kind === 'Catalog') {
			return ['Код', 'Наименование', 'Имя', 'Папка', 'Действия'];
		}
		if (kind === 'ChartOfCharacteristicTypes') {
			return ['Код', 'Наименование', 'Имя', 'Тип значения', 'Папка', 'Действия'];
		}
		if (kind === 'ChartOfAccounts') {
			return ['Код', 'Наименование', 'Имя', 'Вид', 'Забалансовый', 'Порядок', 'Признаки учёта', 'Действия'];
		}
		return ['Код', 'Наименование', 'Имя', 'Период действия базовый', 'Базовые / Ведущие / Вытесняющие', 'Действия'];
	}

	function itemMatchesQuery(item, q) {
		if (!q) {
			return true;
		}
		const hay = [
			item.code || '',
			item.description || '',
			item.name || '',
		]
			.join(' ')
			.toLowerCase();
		return hay.includes(q);
	}

	function filterTree(list, q) {
		if (!q) {
			return list.map(function (item) {
				return { item: item, children: filterTree(item.children || [], '') };
			});
		}
		const result = [];
		for (const item of list) {
			const filteredChildren = filterTree(item.children || [], q);
			if (itemMatchesQuery(item, q) || filteredChildren.length > 0) {
				result.push({ item: item, children: filteredChildren });
			}
		}
		return result;
	}

	function renderTable() {
		const issues = validateAll();
		const errorIds = updateValidationDisplays(issues);
		updateHeaderAndConstraints();

		const cols = getColumnsSpec();
		const headRow = document.createElement('tr');
		for (const title of cols) {
			const th = document.createElement('th');
			th.textContent = title;
			headRow.appendChild(th);
		}
		itemsHead.replaceChildren(headRow);

		const q = searchInput.value.trim().toLowerCase();
		const filtered = filterTree(doc.items, q);

		itemsBody.replaceChildren();
		const totalCount = countItems(doc.items);
		emptyState.classList.toggle('hidden', totalCount > 0);

		const kind = doc.meta.kind;

		function appendRows(nodes, depth) {
			for (let i = 0; i < nodes.length; i += 1) {
				const node = nodes[i];
				const item = node.item;
				const visibleChildren = node.children;
				const hasRealChildren = Boolean(item.children && item.children.length > 0);
				const isExpanded = q ? visibleChildren.length > 0 : expandedIds.has(item.id);

				const tr = document.createElement('tr');
				if (item.id === selectedId) {
					tr.classList.add('selected');
				}
				if (errorIds.has(item.id)) {
					tr.classList.add('has-error');
				}
				tr.addEventListener('click', function () {
					selectItem(item.id, false);
				});

				// 1. Код (с отступом дерева и кнопкой сворачивания)
				const tdCode = document.createElement('td');
				const treeCell = document.createElement('div');
				treeCell.className = 'pe-tree-cell';
				treeCell.style.paddingLeft = (depth - 1) * 18 + 'px';

				if (hasRealChildren) {
					const toggleBtn = document.createElement('button');
					toggleBtn.type = 'button';
					toggleBtn.className = 'pe-toggle-btn';
					toggleBtn.textContent = isExpanded ? '▾' : '▸';
					toggleBtn.title = isExpanded ? 'Свернуть' : 'Развернуть';
					toggleBtn.addEventListener('click', function (ev) {
						ev.stopPropagation();
						if (expandedIds.has(item.id)) {
							expandedIds.delete(item.id);
						} else {
							expandedIds.add(item.id);
						}
						renderTable();
					});
					treeCell.appendChild(toggleBtn);
				} else if (doc.meta.hierarchical) {
					const spacer = document.createElement('span');
					spacer.className = 'pe-toggle-placeholder';
					treeCell.appendChild(spacer);
				}

				const codeSpan = document.createElement('span');
				codeSpan.textContent = item.code || '—';
				treeCell.appendChild(codeSpan);
				tdCode.appendChild(treeCell);
				tr.appendChild(tdCode);

				// 2. Наименование
				const tdDesc = document.createElement('td');
				tdDesc.textContent = item.description || '';
				tr.appendChild(tdDesc);

				// 3. Имя
				const tdName = document.createElement('td');
				tdName.textContent = item.name || '';
				tr.appendChild(tdName);

				// Полиморфные колонки
				if (kind === 'Catalog') {
					const tdFolder = document.createElement('td');
					if (item.isFolder) {
						const pill = document.createElement('span');
						pill.className = 'pe-kind-pill folder';
						pill.textContent = 'Папка';
						tdFolder.appendChild(pill);
					} else {
						tdFolder.textContent = 'Элемент';
					}
					tr.appendChild(tdFolder);
				} else if (kind === 'ChartOfCharacteristicTypes') {
					const tdTypes = document.createElement('td');
					tdTypes.textContent = Array.isArray(item.types) && item.types.length > 0 ? item.types.join(', ') : '—';
					tr.appendChild(tdTypes);

					const tdFolder = document.createElement('td');
					if (item.isFolder) {
						const pill = document.createElement('span');
						pill.className = 'pe-kind-pill folder';
						pill.textContent = 'Папка';
						tdFolder.appendChild(pill);
					} else {
						tdFolder.textContent = 'Элемент';
					}
					tr.appendChild(tdFolder);
				} else if (kind === 'ChartOfAccounts') {
					const tdAccType = document.createElement('td');
					tdAccType.textContent = ACCOUNT_TYPE_LABELS[item.accountType] || item.accountType || 'Активный';
					tr.appendChild(tdAccType);

					const tdOff = document.createElement('td');
					tdOff.textContent = item.offBalance ? 'Да' : 'Нет';
					tr.appendChild(tdOff);

					const tdOrder = document.createElement('td');
					tdOrder.textContent = item.order || '—';
					tr.appendChild(tdOrder);

					const tdFlags = document.createElement('td');
					const flagsText =
						Array.isArray(item.accountingFlags) && item.accountingFlags.length > 0
							? item.accountingFlags.join(', ')
							: '—';
					const dimsCount = Array.isArray(item.extDimensionTypes) ? item.extDimensionTypes.length : 0;
					tdFlags.textContent = dimsCount > 0 ? flagsText + ' (Субконто: ' + dimsCount + ')' : flagsText;
					tr.appendChild(tdFlags);
				} else if (kind === 'ChartOfCalculationTypes') {
					const tdAction = document.createElement('td');
					tdAction.textContent = item.actionPeriodIsBase ? 'Да' : 'Нет';
					tr.appendChild(tdAction);

					const tdDeps = document.createElement('td');
					const parts = [];
					if (Array.isArray(item.base) && item.base.length > 0) {
						parts.push('Баз: ' + item.base.length);
					}
					if (Array.isArray(item.leading) && item.leading.length > 0) {
						parts.push('Вед: ' + item.leading.length);
					}
					if (Array.isArray(item.displaced) && item.displaced.length > 0) {
						parts.push('Выт: ' + item.displaced.length);
					}
					tdDeps.textContent = parts.length > 0 ? parts.join(' · ') : '—';
					tr.appendChild(tdDeps);
				}

				// Действия
				const tdActions = document.createElement('td');
				const actionsBox = document.createElement('div');
				actionsBox.className = 'pe-row-actions';

				const loc = findItemLoc(doc.items, item.id, null, 1);
				const canAddChild = canItemHaveChildren(item, depth);
				if (doc.meta.hierarchical) {
					const addChildBtn = document.createElement('button');
					addChildBtn.type = 'button';
					addChildBtn.className = 'pe-icon-btn';
					addChildBtn.textContent = '+';
					addChildBtn.title = 'Добавить дочерний элемент';
					addChildBtn.disabled = !canAddChild;
					addChildBtn.addEventListener('click', function (ev) {
						ev.stopPropagation();
						addChildItem(item.id);
					});
					actionsBox.appendChild(addChildBtn);
				}

				const editBtn = document.createElement('button');
				editBtn.type = 'button';
				editBtn.className = 'pe-icon-btn';
				editBtn.textContent = 'Изм.';
				editBtn.title = 'Изменить';
				editBtn.addEventListener('click', function (ev) {
					ev.stopPropagation();
					selectItem(item.id, true);
				});
				actionsBox.appendChild(editBtn);

				const upBtn = document.createElement('button');
				upBtn.type = 'button';
				upBtn.className = 'pe-icon-btn';
				upBtn.textContent = '↑';
				upBtn.title = 'Переместить вверх';
				upBtn.disabled = !loc || loc.index <= 0;
				upBtn.addEventListener('click', function (ev) {
					ev.stopPropagation();
					moveItem(item.id, -1);
				});
				actionsBox.appendChild(upBtn);

				const downBtn = document.createElement('button');
				downBtn.type = 'button';
				downBtn.className = 'pe-icon-btn';
				downBtn.textContent = '↓';
				downBtn.title = 'Переместить вниз';
				downBtn.disabled = !loc || loc.index >= loc.list.length - 1;
				downBtn.addEventListener('click', function (ev) {
					ev.stopPropagation();
					moveItem(item.id, 1);
				});
				actionsBox.appendChild(downBtn);

				const delBtn = document.createElement('button');
				delBtn.type = 'button';
				delBtn.className = 'pe-icon-btn danger';
				delBtn.textContent = '✕';
				delBtn.title = 'Удалить';
				delBtn.addEventListener('click', function (ev) {
					ev.stopPropagation();
					deleteItem(item.id);
				});
				actionsBox.appendChild(delBtn);

				tdActions.appendChild(actionsBox);
				tr.appendChild(tdActions);

				itemsBody.appendChild(tr);

				if (visibleChildren.length > 0 && isExpanded) {
					appendRows(visibleChildren, depth + 1);
				}
			}
		}

		appendRows(filtered, 1);
	}

	function createTextField(label, value, placeholder, onInput, idAttr) {
		const field = document.createElement('div');
		field.className = 'pe-form-field';
		const lbl = document.createElement('label');
		lbl.className = 'pe-form-label';
		lbl.textContent = label;
		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'edit-input';
		if (idAttr) {
			input.id = idAttr;
			lbl.setAttribute('for', idAttr);
		}
		input.value = value || '';
		if (placeholder) {
			input.placeholder = placeholder;
		}
		input.addEventListener('input', function () {
			onInput(input.value);
		});
		field.appendChild(lbl);
		field.appendChild(input);
		return field;
	}

	function createTextareaLinesField(label, itemsArray, placeholder, onUpdate) {
		const field = document.createElement('div');
		field.className = 'pe-form-field';
		const lbl = document.createElement('label');
		lbl.className = 'pe-form-label';
		lbl.textContent = label + ' (по одному в строке)';
		const area = document.createElement('textarea');
		area.className = 'pe-textarea';
		area.spellcheck = false;
		area.placeholder = placeholder || '';
		area.value = Array.isArray(itemsArray) ? itemsArray.join('\n') : '';
		area.addEventListener('input', function () {
			const parsed = area.value
				.split(/\r?\n/)
				.map(function (s) {
					return s.trim();
				})
				.filter(Boolean);
			onUpdate(parsed);
		});
		field.appendChild(lbl);
		field.appendChild(area);
		return field;
	}

	function renderInspector(focusName) {
		inspectorPane.replaceChildren();
		const loc = selectedId ? findItemLoc(doc.items, selectedId, null, 1) : null;
		if (!loc) {
			const title = document.createElement('h2');
			title.className = 'pe-inspector-title';
			title.textContent = 'Свойства элемента';
			const hint = document.createElement('div');
			hint.className = 'empty';
			hint.textContent = 'Выберите предопределённый элемент в таблице или добавьте новый.';
			inspectorPane.appendChild(title);
			inspectorPane.appendChild(hint);
			return;
		}

		const item = loc.item;
		const kind = doc.meta.kind;

		const title = document.createElement('h2');
		title.className = 'pe-inspector-title';
		title.textContent = item.isFolder ? 'Свойства группы' : 'Свойства элемента';
		inspectorPane.appendChild(title);

		const idEl = document.createElement('div');
		idEl.className = 'pe-inspector-id';
		idEl.textContent = 'ID: ' + item.id;
		inspectorPane.appendChild(idEl);

		const issuesBox = document.createElement('div');
		issuesBox.id = 'inspectorIssuesBox';
		issuesBox.className = 'pe-issues-box hidden';
		inspectorPane.appendChild(issuesBox);

		inspectorPane.appendChild(
			createTextField(
				'Имя (идентификатор 1С)',
				item.name,
				'Например, Закупочная',
				function (val) {
					item.name = val;
					setDirty(true);
					renderTable();
				},
				'inspectorNameInput'
			)
		);

		inspectorPane.appendChild(
			createTextField(
				'Наименование',
				item.description,
				'Представление элемента',
				function (val) {
					item.description = val;
					setDirty(true);
					renderTable();
				},
				'inspectorDescInput'
			)
		);

		inspectorPane.appendChild(
			createTextField(
				'Код',
				item.code,
				doc.meta.codeType === 'Number' ? 'Числовой код' : 'Строковый код',
				function (val) {
					item.code = val;
					setDirty(true);
					renderTable();
				},
				'inspectorCodeInput'
			)
		);

		if (supportsFolders()) {
			const folderLabel = document.createElement('label');
			folderLabel.className = 'pe-form-check';
			const folderCheck = document.createElement('input');
			folderCheck.type = 'checkbox';
			folderCheck.checked = Boolean(item.isFolder);
			folderCheck.disabled = Boolean(item.children && item.children.length > 0);
			folderCheck.addEventListener('change', function () {
				item.isFolder = folderCheck.checked;
				setDirty(true);
				renderTable();
				renderInspector(false);
			});
			const folderText = document.createElement('span');
			folderText.textContent = 'Это группа (папка)';
			folderLabel.appendChild(folderCheck);
			folderLabel.appendChild(folderText);
			inspectorPane.appendChild(folderLabel);
		}

		if (kind === 'ChartOfCharacteristicTypes' && !item.isFolder) {
			inspectorPane.appendChild(
				createTextareaLinesField(
					'Типы значения характеристики',
					item.types,
					'String\nNumber\nCatalogRef.Товары',
					function (list) {
						item.types = list;
						setDirty(true);
						renderTable();
					}
				)
			);
		}

		if (kind === 'ChartOfAccounts') {
			const accTypeField = document.createElement('div');
			accTypeField.className = 'pe-form-field';
			const accTypeLbl = document.createElement('label');
			accTypeLbl.className = 'pe-form-label';
			accTypeLbl.textContent = 'Вид счёта';
			const accSelect = document.createElement('select');
			accSelect.className = 'edit-input';
			for (const optVal of ['Active', 'Passive', 'ActivePassive']) {
				const opt = document.createElement('option');
				opt.value = optVal;
				opt.textContent = ACCOUNT_TYPE_LABELS[optVal];
				if ((item.accountType || 'Active') === optVal) {
					opt.selected = true;
				}
				accSelect.appendChild(opt);
			}
			accSelect.addEventListener('change', function () {
				item.accountType = accSelect.value;
				setDirty(true);
				renderTable();
			});
			accTypeField.appendChild(accTypeLbl);
			accTypeField.appendChild(accSelect);
			inspectorPane.appendChild(accTypeField);

			const offLabel = document.createElement('label');
			offLabel.className = 'pe-form-check';
			const offCheck = document.createElement('input');
			offCheck.type = 'checkbox';
			offCheck.checked = Boolean(item.offBalance);
			offCheck.addEventListener('change', function () {
				item.offBalance = offCheck.checked;
				setDirty(true);
				renderTable();
			});
			const offSpan = document.createElement('span');
			offSpan.textContent = 'Забалансовый счёт';
			offLabel.appendChild(offCheck);
			offLabel.appendChild(offSpan);
			inspectorPane.appendChild(offLabel);

			inspectorPane.appendChild(
				createTextField('Порядок', item.order || '', 'Порядок счёта', function (val) {
					item.order = val;
					setDirty(true);
					renderTable();
				})
			);

			// Признаки учёта счёта
			const flagsBox = document.createElement('div');
			flagsBox.className = 'pe-sub-box';
			const flagsHead = document.createElement('div');
			flagsHead.className = 'pe-sub-head';
			const flagsLbl = document.createElement('span');
			flagsLbl.className = 'pe-form-label';
			flagsLbl.textContent = 'Признаки учёта';
			flagsHead.appendChild(flagsLbl);
			flagsBox.appendChild(flagsHead);

			const knownFlags = new Set(doc.meta.availableAccountingFlags || []);
			for (const existing of item.accountingFlags || []) {
				knownFlags.add(existing);
			}

			if (knownFlags.size > 0) {
				const wrap = document.createElement('div');
				wrap.className = 'pe-flags-wrap';
				for (const flagName of knownFlags) {
					const checkLbl = document.createElement('label');
					checkLbl.className = 'pe-form-check';
					const cb = document.createElement('input');
					cb.type = 'checkbox';
					cb.checked = Array.isArray(item.accountingFlags) && item.accountingFlags.includes(flagName);
					cb.addEventListener('change', function () {
						const current = new Set(item.accountingFlags || []);
						if (cb.checked) {
							current.add(flagName);
						} else {
							current.delete(flagName);
						}
						item.accountingFlags = Array.from(current);
						setDirty(true);
						renderTable();
					});
					const txt = document.createElement('span');
					txt.textContent = flagName;
					checkLbl.appendChild(cb);
					checkLbl.appendChild(txt);
					wrap.appendChild(checkLbl);
				}
				flagsBox.appendChild(wrap);
			}

			const customFlagRow = document.createElement('div');
			customFlagRow.className = 'pe-extdim-top';
			const customFlagInput = document.createElement('input');
			customFlagInput.type = 'text';
			customFlagInput.className = 'edit-input';
			customFlagInput.placeholder = 'Добавить признак учёта...';
			const addFlagBtn = document.createElement('button');
			addFlagBtn.type = 'button';
			addFlagBtn.className = 'pe-icon-btn';
			addFlagBtn.textContent = '+';
			addFlagBtn.addEventListener('click', function () {
				const nextFlag = customFlagInput.value.trim();
				if (!nextFlag) {
					return;
				}
				const current = new Set(item.accountingFlags || []);
				current.add(nextFlag);
				item.accountingFlags = Array.from(current);
				setDirty(true);
				renderTable();
				renderInspector(false);
			});
			customFlagRow.appendChild(customFlagInput);
			customFlagRow.appendChild(addFlagBtn);
			flagsBox.appendChild(customFlagRow);
			inspectorPane.appendChild(flagsBox);

			// Виды субконто
			const dimsBox = document.createElement('div');
			dimsBox.className = 'pe-sub-box';
			const dimsHead = document.createElement('div');
			dimsHead.className = 'pe-sub-head';
			const dimsLbl = document.createElement('span');
			dimsLbl.className = 'pe-form-label';
			dimsLbl.textContent = 'Виды субконто';
			const addDimBtn = document.createElement('button');
			addDimBtn.type = 'button';
			addDimBtn.className = 'pe-icon-btn';
			addDimBtn.textContent = '+ Субконто';
			const dimsList = Array.isArray(item.extDimensionTypes) ? item.extDimensionTypes : [];
			const maxDims = doc.meta.maxExtDimensionCount;
			if (maxDims !== undefined && maxDims >= 0 && dimsList.length >= maxDims) {
				addDimBtn.disabled = true;
			}
			addDimBtn.addEventListener('click', function () {
				if (!Array.isArray(item.extDimensionTypes)) {
					item.extDimensionTypes = [];
				}
				item.extDimensionTypes.push({ name: '', turnoversOnly: false, accountingFlags: [] });
				setDirty(true);
				renderTable();
				renderInspector(false);
			});
			dimsHead.appendChild(dimsLbl);
			dimsHead.appendChild(addDimBtn);
			dimsBox.appendChild(dimsHead);

			dimsList.forEach(function (dim, idx) {
				const dimRow = document.createElement('div');
				dimRow.className = 'pe-extdim-row';

				const top = document.createElement('div');
				top.className = 'pe-extdim-top';
				const dimInput = document.createElement('input');
				dimInput.type = 'text';
				dimInput.className = 'edit-input';
				dimInput.placeholder = 'ChartOfCharacteristicTypes.ВидыСубконто.Элемент';
				dimInput.value = dim.name || '';
				dimInput.addEventListener('input', function () {
					dim.name = dimInput.value;
					setDirty(true);
					renderTable();
				});
				const rmBtn = document.createElement('button');
				rmBtn.type = 'button';
				rmBtn.className = 'pe-icon-btn danger';
				rmBtn.textContent = '✕';
				rmBtn.addEventListener('click', function () {
					item.extDimensionTypes.splice(idx, 1);
					setDirty(true);
					renderTable();
					renderInspector(false);
				});
				top.appendChild(dimInput);
				top.appendChild(rmBtn);
				dimRow.appendChild(top);

				const turnLbl = document.createElement('label');
				turnLbl.className = 'pe-form-check';
				const turnCb = document.createElement('input');
				turnCb.type = 'checkbox';
				turnCb.checked = Boolean(dim.turnoversOnly);
				turnCb.addEventListener('change', function () {
					dim.turnoversOnly = turnCb.checked;
					setDirty(true);
					renderTable();
				});
				const turnSpan = document.createElement('span');
				turnSpan.textContent = 'Только обороты';
				turnLbl.appendChild(turnCb);
				turnLbl.appendChild(turnSpan);
				dimRow.appendChild(turnLbl);

				const dimKnownFlags = new Set(doc.meta.availableExtDimensionAccountingFlags || []);
				for (const ef of dim.accountingFlags || []) {
					dimKnownFlags.add(ef);
				}
				if (dimKnownFlags.size > 0) {
					const dimFlagsWrap = document.createElement('div');
					dimFlagsWrap.className = 'pe-flags-wrap';
					for (const flagName of dimKnownFlags) {
						const cbLbl = document.createElement('label');
						cbLbl.className = 'pe-form-check';
						const cb = document.createElement('input');
						cb.type = 'checkbox';
						cb.checked = Array.isArray(dim.accountingFlags) && dim.accountingFlags.includes(flagName);
						cb.addEventListener('change', function () {
							const set = new Set(dim.accountingFlags || []);
							if (cb.checked) {
								set.add(flagName);
							} else {
								set.delete(flagName);
							}
							dim.accountingFlags = Array.from(set);
							setDirty(true);
							renderTable();
						});
						const span = document.createElement('span');
						span.textContent = flagName;
						cbLbl.appendChild(cb);
						cbLbl.appendChild(span);
						dimFlagsWrap.appendChild(cbLbl);
					}
					dimRow.appendChild(dimFlagsWrap);
				}

				dimsBox.appendChild(dimRow);
			});

			inspectorPane.appendChild(dimsBox);
		}

		if (kind === 'ChartOfCalculationTypes') {
			const actionLbl = document.createElement('label');
			actionLbl.className = 'pe-form-check';
			const actionCb = document.createElement('input');
			actionCb.type = 'checkbox';
			actionCb.checked = Boolean(item.actionPeriodIsBase);
			actionCb.addEventListener('change', function () {
				item.actionPeriodIsBase = actionCb.checked;
				setDirty(true);
				renderTable();
			});
			const actionSpan = document.createElement('span');
			actionSpan.textContent = 'Период действия базовый';
			actionLbl.appendChild(actionCb);
			actionLbl.appendChild(actionSpan);
			inspectorPane.appendChild(actionLbl);

			inspectorPane.appendChild(
				createTextareaLinesField(
					'Базовые виды расчёта',
					item.base,
					'ChartOfCalculationTypes.ОсновныеНачисления.Оклад',
					function (list) {
						item.base = list;
						setDirty(true);
						renderTable();
					}
				)
			);
			inspectorPane.appendChild(
				createTextareaLinesField(
					'Ведущие виды расчёта',
					item.leading,
					'ChartOfCalculationTypes.ОсновныеНачисления.Оклад',
					function (list) {
						item.leading = list;
						setDirty(true);
						renderTable();
					}
				)
			);
			inspectorPane.appendChild(
				createTextareaLinesField(
					'Вытесняющие виды расчёта',
					item.displaced,
					'ChartOfCalculationTypes.ОсновныеНачисления.Больничный',
					function (list) {
						item.displaced = list;
						setDirty(true);
						renderTable();
					}
				)
			);
		}

		updateValidationDisplays(validateAll());

		if (focusName) {
			const nameInput = document.getElementById('inspectorNameInput');
			if (nameInput) {
				nameInput.focus();
				nameInput.select();
			}
		}
	}

	function selectItem(id, focusName) {
		selectedId = id;
		renderTable();
		renderInspector(focusName);
	}

	function addRootItem(isFolder) {
		const newItem = createNewItem(isFolder);
		doc.items.push(newItem);
		setDirty(true);
		selectItem(newItem.id, true);
	}

	function addChildItem(parentId) {
		const loc = findItemLoc(doc.items, parentId, null, 1);
		if (!loc || !canItemHaveChildren(loc.item, loc.depth)) {
			return;
		}
		const newItem = createNewItem(false);
		if (!Array.isArray(loc.item.children)) {
			loc.item.children = [];
		}
		loc.item.children.push(newItem);
		expandedIds.add(loc.item.id);
		setDirty(true);
		selectItem(newItem.id, true);
	}

	function moveItem(id, delta) {
		const loc = findItemLoc(doc.items, id, null, 1);
		if (!loc) {
			return;
		}
		const targetIdx = loc.index + delta;
		if (targetIdx < 0 || targetIdx >= loc.list.length) {
			return;
		}
		const tmp = loc.list[loc.index];
		loc.list[loc.index] = loc.list[targetIdx];
		loc.list[targetIdx] = tmp;
		setDirty(true);
		renderTable();
	}

	function deleteItem(id) {
		const loc = findItemLoc(doc.items, id, null, 1);
		if (!loc) {
			return;
		}
		loc.list.splice(loc.index, 1);
		if (selectedId === id || !findItemLoc(doc.items, selectedId, null, 1)) {
			selectedId = doc.items.length > 0 ? doc.items[0].id : '';
		}
		setDirty(true);
		renderTable();
		renderInspector(false);
	}

	function requestSave() {
		if (saving) {
			return;
		}
		const issues = validateAll();
		if (issues.length > 0) {
			saveStatus.textContent = issues[0].message;
			saveStatus.classList.add('pe-status-error');
			if (issues[0].itemId && issues[0].itemId !== selectedId) {
				selectItem(issues[0].itemId, false);
			}
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		saveStatus.textContent = 'Сохранение…';
		saveStatus.classList.remove('pe-status-error');
		vscode.postMessage({ type: 'save', items: doc.items });
	}

	addItemBtn.addEventListener('click', function () {
		addRootItem(false);
	});
	addFolderBtn.addEventListener('click', function () {
		addRootItem(true);
	});
	saveBtn.addEventListener('click', requestSave);
	reloadBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'reload' });
	});
	searchInput.addEventListener('input', renderTable);
	expandAllBtn.addEventListener('click', function () {
		expandInitialTree(doc.items);
		renderTable();
	});
	collapseAllBtn.addEventListener('click', function () {
		expandedIds.clear();
		renderTable();
	});

	window.addEventListener('message', function (event) {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			document.body.dataset.agyStyle = msg.uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
			document.body.dataset.agyAccent = msg.uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
			if (msg.uiTheme.colorThemeKind) {
				document.body.dataset.agyColorKind = msg.uiTheme.colorThemeKind;
			} else {
				delete document.body.dataset.agyColorKind;
			}
			return;
		}
		if (msg.type === 'saveRequested') {
			requestSave();
			return;
		}
		if (msg.type === 'externalChange') {
			externalBanner.classList.remove('hidden');
			return;
		}
		if (msg.type === 'saved') {
			saving = false;
			if (msg.ok) {
				if (msg.document) {
					doc = cloneDoc(msg.document);
				}
				setDirty(false);
				externalBanner.classList.add('hidden');
				saveStatus.textContent = 'Сохранено';
				saveStatus.classList.remove('pe-status-error');
				renderTable();
				renderInspector(false);
			} else {
				saveBtn.disabled = !dirty;
				saveStatus.textContent = String(msg.error || 'Ошибка сохранения');
				saveStatus.classList.add('pe-status-error');
			}
			return;
		}
		if (msg.type === 'reloaded') {
			externalBanner.classList.add('hidden');
			if (msg.ok && msg.document) {
				doc = cloneDoc(msg.document);
				expandedIds.clear();
				expandInitialTree(doc.items);
				if (!findItemLoc(doc.items, selectedId, null, 1)) {
					selectedId = doc.items.length > 0 ? doc.items[0].id : '';
				}
				setDirty(false);
				saveStatus.textContent = 'Перезагружено с диска';
				saveStatus.classList.remove('pe-status-error');
				renderTable();
				renderInspector(false);
			} else {
				saveStatus.textContent = String(msg.error || 'Ошибка перезагрузки');
				saveStatus.classList.add('pe-status-error');
			}
		}
	});

	expandInitialTree(doc.items);
	if (doc.items.length > 0) {
		selectedId = doc.items[0].id;
	}
	setDirty(false);
	renderTable();
	renderInspector(false);
})();
