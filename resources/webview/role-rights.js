(function () {
	const vscode = acquireVsCodeApi();
	const init = window.__INITIAL_DATA__ || {};

	let doc = cloneDoc(init.document);
	let objectsCatalog = Array.isArray(init.objectsCatalog) ? init.objectsCatalog : [];
	const rightSpecsByKind = init.rightSpecsByKind || {};
	const rightLabelsRu = init.rightLabelsRu || {};
	const rlsSupportedSet = new Set(Array.isArray(init.rlsSupportedRights) ? init.rlsSupportedRights : ['Read', 'Insert', 'Update', 'Delete']);
	const categoryLabels = init.categoryLabels || {};
	const categoryOrder = Array.isArray(init.categoryOrder) ? init.categoryOrder : [];

	const READ_ONLY_RIGHT_NAMES = new Set(['Read', 'View', 'Get', 'Use']);

	let dirty = false;
	let saving = false;
	let activeTab = 'rights';
	let selectedFullName = '';
	let editingRls = null; // { fullName: string, rightName: string } | null
	const collapsedCategories = new Set();
	const expandedNodes = new Set();

	const dirtyBadge = document.getElementById('dirtyBadge');
	const saveStatus = document.getElementById('saveStatus');
	const saveBtn = document.getElementById('saveBtn');
	const reloadBtn = document.getElementById('reloadBtn');
	const externalBanner = document.getElementById('externalChangeBanner');

	const flagNewObjects = document.getElementById('flagSetForNewObjects');
	const flagAttributes = document.getElementById('flagSetForAttributesByDefault');
	const flagIndependent = document.getElementById('flagIndependentRightsOfChildObjects');

	const objectSearchInput = document.getElementById('objectSearch');
	const filterOnlyWithRights = document.getElementById('filterOnlyWithRights');
	const filterOnlyWithRls = document.getElementById('filterOnlyWithRls');
	const objectsTreeEl = document.getElementById('objectsTree');

	const tabRightsBtn = document.getElementById('tabRightsBtn');
	const tabTemplatesBtn = document.getElementById('tabTemplatesBtn');
	const rightsTabPane = document.getElementById('rightsTabPane');
	const templatesTabPane = document.getElementById('templatesTabPane');

	function cloneDoc(source) {
		const s = source && typeof source === 'object' ? source : {};
		return {
			setForNewObjects: Boolean(s.setForNewObjects),
			setForAttributesByDefault: Boolean(s.setForAttributesByDefault),
			independentRightsOfChildObjects: Boolean(s.independentRightsOfChildObjects),
			objects: Array.isArray(s.objects)
				? s.objects.map(function (obj) {
						return {
							name: String(obj.name || ''),
							rights: Array.isArray(obj.rights)
								? obj.rights.map(function (r) {
										return {
											name: String(r.name || ''),
											value: Boolean(r.value),
											restrictionsByCondition: Array.isArray(r.restrictionsByCondition)
												? r.restrictionsByCondition.map(function (rls) {
														return {
															fields: Array.isArray(rls.fields) ? rls.fields.map(String) : [],
															condition: String(rls.condition || ''),
														};
													})
												: [],
										};
									})
								: [],
						};
					})
				: [],
			restrictionTemplates: Array.isArray(s.restrictionTemplates)
				? s.restrictionTemplates.map(function (t) {
						return { name: String(t.name || ''), condition: String(t.condition || '') };
					})
				: [],
			...(typeof s.version === 'string' && s.version ? { version: s.version } : {}),
		};
	}

	function isAttributeLikeKind(kind) {
		return (
			kind === 'BasicFeature' ||
			kind === 'Attribute' ||
			kind === 'AccountingFlag' ||
			kind === 'ExtDimensionAccountingFlag' ||
			kind === 'AddressingAttribute' ||
			kind === 'Field' ||
			kind === 'StandardAttribute' ||
			kind === 'Column' ||
			kind === 'BasicTabularSection' ||
			kind === 'TabularSection' ||
			kind === 'StandardTabularPart' ||
			kind === 'StandardTabularSection' ||
			kind === 'Dimension' ||
			kind === 'Resource' ||
			kind === 'Function'
		);
	}

	function getDefaultRightValue(kind) {
		return isAttributeLikeKind(kind) ? doc.setForAttributesByDefault : doc.setForNewObjects;
	}

	function getSpecsForKind(kind) {
		const specs = rightSpecsByKind[kind];
		return Array.isArray(specs) ? specs : [];
	}

	function getObjectEntry(fullName) {
		return doc.objects.find(function (obj) {
			return obj.name === fullName;
		});
	}

	function getOrCreateObjectEntry(fullName) {
		let obj = getObjectEntry(fullName);
		if (!obj) {
			obj = { name: fullName, rights: [] };
			doc.objects.push(obj);
		}
		return obj;
	}

	function removeObjectEntryIfEmpty(fullName) {
		doc.objects = doc.objects.filter(function (obj) {
			return obj.name !== fullName || obj.rights.length > 0;
		});
	}

	function getEffectiveRightState(fullName, kind) {
		const specs = getSpecsForKind(kind);
		const defaultVal = getDefaultRightValue(kind);
		const entry = getObjectEntry(fullName);
		const explicitByName = new Map();
		if (entry) {
			for (const r of entry.rights) {
				explicitByName.set(r.name, r);
			}
		}

		const boolMap = new Map();
		const rlsByName = new Map();
		for (const spec of specs) {
			const explicit = explicitByName.get(spec.name);
			boolMap.set(spec.name, explicit ? Boolean(explicit.value) : defaultVal);
			rlsByName.set(spec.name, explicit ? explicit.restrictionsByCondition : []);
		}
		if (entry) {
			for (const r of entry.rights) {
				if (!boolMap.has(r.name)) {
					boolMap.set(r.name, Boolean(r.value));
					rlsByName.set(r.name, r.restrictionsByCondition);
				}
			}
		}
		return { boolMap, rlsByName };
	}

	function getObjectStats(item) {
		const specs = getSpecsForKind(item.kind);
		const { boolMap, rlsByName } = getEffectiveRightState(item.fullName, item.kind);
		let enabledCount = 0;
		for (const spec of specs) {
			if (boolMap.get(spec.name)) {
				enabledCount += 1;
			}
		}
		let rlsCount = 0;
		for (const list of rlsByName.values()) {
			rlsCount += list.length;
		}
		const entry = getObjectEntry(item.fullName);
		const hasExplicit = Boolean(entry && entry.rights.length > 0);
		return {
			enabledCount,
			totalCount: specs.length,
			rlsCount,
			hasExplicit,
		};
	}

	function applyDependencyChange(boolMap, kind, rightName, newValue) {
		const next = new Map(boolMap);
		const specs = getSpecsForKind(kind);
		const byName = new Map();
		for (const spec of specs) {
			byName.set(spec.name, spec);
		}
		next.set(rightName, newValue);
		const start = byName.get(rightName);
		if (!start) {
			return next;
		}
		const queue = [start];
		const visited = new Set([rightName]);
		while (queue.length > 0) {
			const current = queue.shift();
			const neighbors = newValue ? current.parentRights : current.childRights;
			if (!Array.isArray(neighbors)) {
				continue;
			}
			for (const neighborName of neighbors) {
				if (visited.has(neighborName)) {
					continue;
				}
				visited.add(neighborName);
				next.set(neighborName, newValue);
				const neighborSpec = byName.get(neighborName);
				if (neighborSpec) {
					queue.push(neighborSpec);
				}
			}
		}
		return next;
	}

	function commitObjectRights(fullName, kind, nextBoolMap, rlsByName) {
		const specs = getSpecsForKind(kind);
		const defaultVal = getDefaultRightValue(kind);
		const nextRights = [];
		const handled = new Set();

		for (const spec of specs) {
			handled.add(spec.name);
			const val = Boolean(nextBoolMap.get(spec.name));
			const rls = rlsByName.get(spec.name) || [];
			if (val !== defaultVal || rls.length > 0) {
				nextRights.push({
					name: spec.name,
					value: val,
					restrictionsByCondition: rls,
				});
			}
		}

		const existing = getObjectEntry(fullName);
		if (existing) {
			for (const r of existing.rights) {
				if (handled.has(r.name)) {
					continue;
				}
				const val = nextBoolMap.has(r.name) ? Boolean(nextBoolMap.get(r.name)) : Boolean(r.value);
				const rls = rlsByName.get(r.name) || r.restrictionsByCondition || [];
				if (val !== defaultVal || rls.length > 0) {
					nextRights.push({ name: r.name, value: val, restrictionsByCondition: rls });
				}
			}
		}

		if (nextRights.length === 0) {
			doc.objects = doc.objects.filter(function (obj) {
				return obj.name !== fullName;
			});
		} else {
			const target = getOrCreateObjectEntry(fullName);
			target.rights = nextRights;
		}
	}

	function setDirty(nextDirty) {
		dirty = nextDirty;
		dirtyBadge.classList.toggle('hidden', !dirty);
		saveBtn.disabled = !dirty || saving;
		if (dirty) {
			saveStatus.textContent = '';
			saveStatus.classList.remove('rr-status-error');
		}
	}

	function syncGlobalFlagInputs() {
		flagNewObjects.checked = Boolean(doc.setForNewObjects);
		flagAttributes.checked = Boolean(doc.setForAttributesByDefault);
		flagIndependent.checked = Boolean(doc.independentRightsOfChildObjects);
	}

	function buildCatalogIndex() {
		const byFullName = new Map();
		const childrenMap = new Map();
		const topItems = [];

		for (const item of objectsCatalog) {
			byFullName.set(item.fullName, item);
		}
		for (const item of objectsCatalog) {
			if (item.parentFullName && byFullName.has(item.parentFullName)) {
				let list = childrenMap.get(item.parentFullName);
				if (!list) {
					list = [];
					childrenMap.set(item.parentFullName, list);
				}
				list.push(item);
			} else {
				topItems.push(item);
			}
		}
		return { byFullName, childrenMap, topItems };
	}

	function renderTree() {
		const query = (objectSearchInput.value || '').trim().toLowerCase();
		const onlyRights = filterOnlyWithRights.checked;
		const onlyRls = filterOnlyWithRls.checked;
		const hasActiveFilter = Boolean(query || onlyRights || onlyRls);

		const { childrenMap, topItems } = buildCatalogIndex();
		const statsCache = new Map();

		function statsOf(item) {
			let st = statsCache.get(item.fullName);
			if (!st) {
				st = getObjectStats(item);
				statsCache.set(item.fullName, st);
			}
			return st;
		}

		function itemMatchesSelf(item) {
			const st = statsOf(item);
			if (onlyRights && st.enabledCount === 0 && !st.hasExplicit) {
				return false;
			}
			if (onlyRls && st.rlsCount === 0) {
				return false;
			}
			if (query) {
				const haystack = (item.fullName + ' ' + item.name + ' ' + (item.synonym || '')).toLowerCase();
				if (!haystack.includes(query)) {
					return false;
				}
			}
			return true;
		}

		function filterNode(item) {
			const rawChildren = childrenMap.get(item.fullName) || [];
			const visibleChildren = [];
			for (const ch of rawChildren) {
				const filtered = filterNode(ch);
				if (filtered) {
					visibleChildren.push(filtered);
				}
			}
			if (itemMatchesSelf(item) || visibleChildren.length > 0) {
				return { item, children: visibleChildren };
			}
			return null;
		}

		const byCategory = new Map();
		for (const top of topItems) {
			const node = filterNode(top);
			if (!node) {
				continue;
			}
			let list = byCategory.get(top.kind);
			if (!list) {
				list = [];
				byCategory.set(top.kind, list);
			}
			list.push(node);
		}

		const orderedKinds = [];
		for (const k of categoryOrder) {
			if (byCategory.has(k)) {
				orderedKinds.push(k);
			}
		}
		for (const k of byCategory.keys()) {
			if (!orderedKinds.includes(k)) {
				orderedKinds.push(k);
			}
		}

		objectsTreeEl.textContent = '';
		if (orderedKinds.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'empty';
			empty.style.padding = '12px';
			empty.textContent = 'Нет объектов, соответствующих фильтру.';
			objectsTreeEl.appendChild(empty);
			return;
		}

		function renderTreeNode(node) {
			const wrap = document.createElement('div');
			wrap.className = 'rr-tree-node';

			const row = document.createElement('div');
			row.className = 'rr-tree-row' + (node.item.fullName === selectedFullName ? ' active' : '');
			row.setAttribute('role', 'treeitem');
			row.title = node.item.fullName + (node.item.synonym ? ' — ' + node.item.synonym : '');

			const hasChildren = node.children.length > 0;
			const isExpanded = hasActiveFilter || expandedNodes.has(node.item.fullName);

			if (hasChildren) {
				const toggle = document.createElement('button');
				toggle.type = 'button';
				toggle.className = 'rr-tree-toggle';
				toggle.textContent = isExpanded ? '▾' : '▸';
				toggle.addEventListener('click', function (ev) {
					ev.stopPropagation();
					if (expandedNodes.has(node.item.fullName)) {
						expandedNodes.delete(node.item.fullName);
					} else {
						expandedNodes.add(node.item.fullName);
					}
					renderTree();
				});
				row.appendChild(toggle);
			} else {
				const spacer = document.createElement('span');
				spacer.className = 'rr-tree-toggle-spacer';
				row.appendChild(spacer);
			}

			const label = document.createElement('span');
			label.className = 'rr-tree-label';
			label.textContent = node.item.name;
			row.appendChild(label);

			const st = statsOf(node.item);
			const badges = document.createElement('span');
			badges.className = 'rr-tree-badges';
			if (st.rlsCount > 0) {
				const rlsBadge = document.createElement('span');
				rlsBadge.className = 'rr-badge rr-badge-rls';
				rlsBadge.textContent = 'RLS ' + st.rlsCount;
				badges.appendChild(rlsBadge);
			}
			if (st.totalCount > 0) {
				const countBadge = document.createElement('span');
				countBadge.className = 'rr-badge' + (st.enabledCount === 0 ? ' rr-badge-muted' : '');
				countBadge.textContent = st.enabledCount + '/' + st.totalCount;
				badges.appendChild(countBadge);
			}
			row.appendChild(badges);

			row.addEventListener('click', function () {
				selectedFullName = node.item.fullName;
				editingRls = null;
				activeTab = 'rights';
				updateTabButtons();
				renderTree();
				renderRightPane();
			});

			wrap.appendChild(row);

			if (hasChildren && isExpanded) {
				const childrenWrap = document.createElement('div');
				childrenWrap.className = 'rr-tree-children';
				for (const ch of node.children) {
					childrenWrap.appendChild(renderTreeNode(ch));
				}
				wrap.appendChild(childrenWrap);
			}
			return wrap;
		}

		for (const kind of orderedKinds) {
			const nodes = byCategory.get(kind);
			const catDiv = document.createElement('div');
			catDiv.className = 'rr-category';
			const isCollapsed = !hasActiveFilter && collapsedCategories.has(kind);

			const headerBtn = document.createElement('button');
			headerBtn.type = 'button';
			headerBtn.className = 'rr-cat-header';

			const leftSpan = document.createElement('span');
			leftSpan.className = 'rr-cat-left';
			const caret = document.createElement('span');
			caret.className = 'rr-caret';
			caret.textContent = isCollapsed ? '▸' : '▾';
			leftSpan.appendChild(caret);

			const catName = document.createElement('span');
			catName.textContent = categoryLabels[kind] || kind;
			leftSpan.appendChild(catName);
			headerBtn.appendChild(leftSpan);

			const catCount = document.createElement('span');
			catCount.className = 'rr-badge rr-badge-muted';
			catCount.textContent = String(nodes.length);
			headerBtn.appendChild(catCount);

			headerBtn.addEventListener('click', function () {
				if (collapsedCategories.has(kind)) {
					collapsedCategories.delete(kind);
				} else {
					collapsedCategories.add(kind);
				}
				renderTree();
			});
			catDiv.appendChild(headerBtn);

			if (!isCollapsed) {
				const itemsDiv = document.createElement('div');
				itemsDiv.className = 'rr-cat-items';
				for (const n of nodes) {
					itemsDiv.appendChild(renderTreeNode(n));
				}
				catDiv.appendChild(itemsDiv);
			}

			objectsTreeEl.appendChild(catDiv);
		}
	}

	function updateTabButtons() {
		const isRights = activeTab === 'rights';
		tabRightsBtn.classList.toggle('active', isRights);
		tabRightsBtn.setAttribute('aria-selected', String(isRights));
		tabTemplatesBtn.classList.toggle('active', !isRights);
		tabTemplatesBtn.setAttribute('aria-selected', String(!isRights));
		tabTemplatesBtn.textContent =
			doc.restrictionTemplates.length > 0
				? 'Шаблоны ограничений (RLS) (' + doc.restrictionTemplates.length + ')'
				: 'Шаблоны ограничений (RLS)';
		rightsTabPane.classList.toggle('hidden', !isRights);
		templatesTabPane.classList.toggle('hidden', isRights);
	}

	function findCatalogItem(fullName) {
		return objectsCatalog.find(function (item) {
			return item.fullName === fullName;
		});
	}

	function renderRlsInlineEditor(item, rightName, rlsByName, boolMap) {
		const box = document.createElement('div');
		box.className = 'rr-rls-editor';

		const head = document.createElement('div');
		head.className = 'rr-rls-editor-head';
		const title = document.createElement('div');
		title.className = 'rr-rls-editor-title';
		title.textContent =
			'Ограничения доступа (RLS) для права «' + (rightLabelsRu[rightName] || rightName) + '»';
		head.appendChild(title);

		const headActions = document.createElement('div');
		headActions.style.display = 'flex';
		headActions.style.gap = '6px';

		const addRuleBtn = document.createElement('button');
		addRuleBtn.type = 'button';
		addRuleBtn.className = 'ghost-btn rr-bulk-btn';
		addRuleBtn.textContent = '+ Добавить условие';
		addRuleBtn.addEventListener('click', function () {
			const list = (rlsByName.get(rightName) || []).slice();
			list.push({ fields: [], condition: '' });
			rlsByName.set(rightName, list);
			commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
			setDirty(true);
			renderTree();
			renderRightsTab();
		});
		headActions.appendChild(addRuleBtn);

		const closeBtn = document.createElement('button');
		closeBtn.type = 'button';
		closeBtn.className = 'ghost-btn rr-bulk-btn';
		closeBtn.textContent = 'Закрыть';
		closeBtn.addEventListener('click', function () {
			editingRls = null;
			renderRightsTab();
		});
		headActions.appendChild(closeBtn);
		head.appendChild(headActions);
		box.appendChild(head);

		const rules = rlsByName.get(rightName) || [];
		if (rules.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'empty';
			empty.textContent = 'Ограничения не заданы. Нажмите «+ Добавить условие».';
			box.appendChild(empty);
			return box;
		}

		const knownFields = Array.isArray(item.fields) ? item.fields : [];

		rules.forEach(function (rule, ruleIdx) {
			const ruleCard = document.createElement('div');
			ruleCard.className = 'rr-rls-rule';

			const ruleHead = document.createElement('div');
			ruleHead.className = 'rr-rls-rule-head';
			const ruleTitle = document.createElement('span');
			ruleTitle.className = 'rr-label-small';
			ruleTitle.textContent =
				'Условие #' +
				(ruleIdx + 1) +
				' • Поля: ' +
				(rule.fields.length > 0 ? rule.fields.join(', ') : '<Другие поля>');
			ruleHead.appendChild(ruleTitle);

			const removeRuleBtn = document.createElement('button');
			removeRuleBtn.type = 'button';
			removeRuleBtn.className = 'rr-danger-btn';
			removeRuleBtn.textContent = 'Удалить условие';
			removeRuleBtn.addEventListener('click', function () {
				const list = (rlsByName.get(rightName) || []).slice();
				list.splice(ruleIdx, 1);
				rlsByName.set(rightName, list);
				commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
				setDirty(true);
				renderTree();
				renderRightsTab();
			});
			ruleHead.appendChild(removeRuleBtn);
			ruleCard.appendChild(ruleHead);

			const allCheckFields = Array.from(new Set([...knownFields, ...rule.fields]));
			if (allCheckFields.length > 0) {
				const fieldsLabel = document.createElement('div');
				fieldsLabel.className = 'rr-label-small';
				fieldsLabel.textContent = 'Поля ограничения (пусто — <Другие поля>):';
				ruleCard.appendChild(fieldsLabel);

				const fieldsBox = document.createElement('div');
				fieldsBox.className = 'rr-rls-fields-box';
				for (const fieldName of allCheckFields) {
					const lbl = document.createElement('label');
					lbl.className = 'rr-rls-field-check';
					const cb = document.createElement('input');
					cb.type = 'checkbox';
					cb.checked = rule.fields.includes(fieldName);
					cb.addEventListener('change', function () {
						const list = (rlsByName.get(rightName) || []).slice();
						const target = { fields: list[ruleIdx].fields.slice(), condition: list[ruleIdx].condition };
						if (cb.checked) {
							if (!target.fields.includes(fieldName)) {
								target.fields.push(fieldName);
							}
						} else {
							target.fields = target.fields.filter(function (f) {
								return f !== fieldName;
							});
						}
						list[ruleIdx] = target;
						rlsByName.set(rightName, list);
						commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
						setDirty(true);
						ruleTitle.textContent =
							'Условие #' +
							(ruleIdx + 1) +
							' • Поля: ' +
							(target.fields.length > 0 ? target.fields.join(', ') : '<Другие поля>');
					});
					lbl.appendChild(cb);
					const sp = document.createElement('span');
					sp.textContent = fieldName;
					lbl.appendChild(sp);
					fieldsBox.appendChild(lbl);
				}
				ruleCard.appendChild(fieldsBox);
			}

			const customFieldsLabel = document.createElement('div');
			customFieldsLabel.className = 'rr-label-small';
			customFieldsLabel.textContent = 'Список полей вручную (через запятую):';
			ruleCard.appendChild(customFieldsLabel);

			const customFieldsInput = document.createElement('input');
			customFieldsInput.type = 'text';
			customFieldsInput.className = 'edit-input';
			customFieldsInput.placeholder = '<Другие поля> или например: Склад, Организация';
			customFieldsInput.value = rule.fields.join(', ');
			customFieldsInput.addEventListener('change', function () {
				const parsedFields = customFieldsInput.value
					.split(',')
					.map(function (s) {
						return s.trim();
					})
					.filter(Boolean);
				const list = (rlsByName.get(rightName) || []).slice();
				list[ruleIdx] = { fields: parsedFields, condition: list[ruleIdx].condition };
				rlsByName.set(rightName, list);
				commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
				setDirty(true);
				renderRightsTab();
			});
			ruleCard.appendChild(customFieldsInput);

			const condLabel = document.createElement('div');
			condLabel.className = 'rr-label-small';
			condLabel.textContent = 'Текст ограничения доступа (условие RLS):';
			ruleCard.appendChild(condLabel);

			const condArea = document.createElement('textarea');
			condArea.className = 'rr-rls-textarea';
			condArea.spellcheck = false;
			condArea.value = rule.condition;
			condArea.addEventListener('input', function () {
				const list = (rlsByName.get(rightName) || []).slice();
				list[ruleIdx] = { fields: list[ruleIdx].fields, condition: condArea.value };
				rlsByName.set(rightName, list);
				commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
				setDirty(true);
			});
			ruleCard.appendChild(condArea);

			const tplBar = document.createElement('div');
			tplBar.className = 'rr-rls-tpl-bar';
			const tplSelect = document.createElement('select');
			tplSelect.className = 'edit-input rr-rls-tpl-select';
			if (doc.restrictionTemplates.length === 0) {
				const opt = document.createElement('option');
				opt.value = '';
				opt.textContent = 'Нет шаблонов ограничений';
				tplSelect.appendChild(opt);
				tplSelect.disabled = true;
			} else {
				for (const tpl of doc.restrictionTemplates) {
					const opt = document.createElement('option');
					opt.value = tpl.name;
					opt.textContent = tpl.name;
					tplSelect.appendChild(opt);
				}
			}
			tplBar.appendChild(tplSelect);

			const insertTplBtn = document.createElement('button');
			insertTplBtn.type = 'button';
			insertTplBtn.className = 'ghost-btn rr-bulk-btn';
			insertTplBtn.textContent = 'Вставить шаблон';
			insertTplBtn.disabled = doc.restrictionTemplates.length === 0;
			insertTplBtn.addEventListener('click', function () {
				const tplName = tplSelect.value;
				if (!tplName) {
					return;
				}
				const snippet = tplName.includes('(') ? '#' + tplName : '#' + tplName + '()';
				const start = typeof condArea.selectionStart === 'number' ? condArea.selectionStart : condArea.value.length;
				const end = typeof condArea.selectionEnd === 'number' ? condArea.selectionEnd : condArea.value.length;
				condArea.value = condArea.value.slice(0, start) + snippet + condArea.value.slice(end);
				condArea.focus();
				condArea.selectionStart = condArea.selectionEnd = start + snippet.length;

				const list = (rlsByName.get(rightName) || []).slice();
				list[ruleIdx] = { fields: list[ruleIdx].fields, condition: condArea.value };
				rlsByName.set(rightName, list);
				commitObjectRights(item.fullName, item.kind, boolMap, rlsByName);
				setDirty(true);
			});
			tplBar.appendChild(insertTplBtn);
			ruleCard.appendChild(tplBar);

			box.appendChild(ruleCard);
		});

		return box;
	}

	function renderRightsTab() {
		rightsTabPane.textContent = '';
		const item = findCatalogItem(selectedFullName);
		if (!item) {
			const empty = document.createElement('div');
			empty.className = 'empty';
			empty.textContent = 'Выберите объект метаданных в дереве слева.';
			rightsTabPane.appendChild(empty);
			return;
		}

		const specs = getSpecsForKind(item.kind);
		const { boolMap, rlsByName } = getEffectiveRightState(item.fullName, item.kind);

		const head = document.createElement('div');
		head.className = 'rr-object-head';
		const headInfo = document.createElement('div');
		const objTitle = document.createElement('h2');
		objTitle.className = 'rr-object-title';
		objTitle.textContent = item.fullName;
		headInfo.appendChild(objTitle);
		const objSub = document.createElement('div');
		objSub.className = 'rr-object-sub';
		objSub.textContent =
			(categoryLabels[item.kind] || item.kind) + (item.synonym ? ' • ' + item.synonym : '');
		headInfo.appendChild(objSub);
		head.appendChild(headInfo);

		if (specs.length > 0) {
			const actions = document.createElement('div');
			actions.className = 'rr-bulk-actions';

			const btnAll = document.createElement('button');
			btnAll.type = 'button';
			btnAll.className = 'ghost-btn rr-bulk-btn';
			btnAll.textContent = 'Установить все';
			btnAll.addEventListener('click', function () {
				const next = new Map(boolMap);
				for (const spec of specs) {
					next.set(spec.name, true);
				}
				commitObjectRights(item.fullName, item.kind, next, rlsByName);
				setDirty(true);
				renderTree();
				renderRightsTab();
			});
			actions.appendChild(btnAll);

			const btnReadOnly = document.createElement('button');
			btnReadOnly.type = 'button';
			btnReadOnly.className = 'ghost-btn rr-bulk-btn';
			btnReadOnly.textContent = 'Только чтение';
			btnReadOnly.addEventListener('click', function () {
				const next = new Map();
				for (const spec of specs) {
					next.set(spec.name, READ_ONLY_RIGHT_NAMES.has(spec.name));
				}
				commitObjectRights(item.fullName, item.kind, next, rlsByName);
				setDirty(true);
				renderTree();
				renderRightsTab();
			});
			actions.appendChild(btnReadOnly);

			const btnNone = document.createElement('button');
			btnNone.type = 'button';
			btnNone.className = 'ghost-btn rr-bulk-btn';
			btnNone.textContent = 'Снять все';
			btnNone.addEventListener('click', function () {
				const next = new Map(boolMap);
				for (const spec of specs) {
					next.set(spec.name, false);
				}
				commitObjectRights(item.fullName, item.kind, next, rlsByName);
				setDirty(true);
				renderTree();
				renderRightsTab();
			});
			actions.appendChild(btnNone);

			head.appendChild(actions);
		}

		rightsTabPane.appendChild(head);

		if (specs.length === 0) {
			const noRights = document.createElement('div');
			noRights.className = 'empty';
			noRights.textContent = 'Для данного вида объекта собственные права не назначаются (раскройте дочерние элементы в дереве слева).';
			rightsTabPane.appendChild(noRights);
			return;
		}

		const table = document.createElement('table');
		table.className = 'rr-table';
		const thead = document.createElement('thead');
		const headRow = document.createElement('tr');
		for (const col of [
			{ text: 'Право', cls: '' },
			{ text: 'Значение', cls: 'rr-col-val' },
			{ text: 'RLS', cls: 'rr-col-rls' },
		]) {
			const th = document.createElement('th');
			th.textContent = col.text;
			if (col.cls) {
				th.className = col.cls;
			}
			headRow.appendChild(th);
		}
		thead.appendChild(headRow);
		table.appendChild(thead);

		const tbody = document.createElement('tbody');
		for (const spec of specs) {
			const tr = document.createElement('tr');

			const tdName = document.createElement('td');
			const nameWrap = document.createElement('div');
			nameWrap.className = 'rr-right-cell';
			const ruLabel = document.createElement('span');
			ruLabel.textContent = spec.label || rightLabelsRu[spec.name] || spec.name;
			nameWrap.appendChild(ruLabel);
			const techLabel = document.createElement('span');
			techLabel.className = 'rr-right-tech';
			techLabel.textContent = spec.name;
			nameWrap.appendChild(techLabel);
			tdName.appendChild(nameWrap);
			tr.appendChild(tdName);

			const tdVal = document.createElement('td');
			tdVal.className = 'rr-col-val';
			const checkbox = document.createElement('input');
			checkbox.type = 'checkbox';
			checkbox.className = 'rr-right-check';
			checkbox.checked = Boolean(boolMap.get(spec.name));
			checkbox.addEventListener('change', function () {
				const next = applyDependencyChange(boolMap, item.kind, spec.name, checkbox.checked);
				commitObjectRights(item.fullName, item.kind, next, rlsByName);
				setDirty(true);
				renderTree();
				renderRightsTab();
			});
			tdVal.appendChild(checkbox);
			tr.appendChild(tdVal);

			const tdRls = document.createElement('td');
			tdRls.className = 'rr-col-rls';
			const canRls = Boolean(spec.rlsSupported) || rlsSupportedSet.has(spec.name);
			const rules = rlsByName.get(spec.name) || [];
			if (canRls || rules.length > 0) {
				const rlsBtn = document.createElement('button');
				rlsBtn.type = 'button';
				rlsBtn.className = 'rr-rls-btn' + (rules.length > 0 ? ' has-rls' : '');
				rlsBtn.textContent = rules.length > 0 ? 'RLS (' + rules.length + ')' : '+ RLS';
				rlsBtn.addEventListener('click', function () {
					if (editingRls && editingRls.fullName === item.fullName && editingRls.rightName === spec.name) {
						editingRls = null;
					} else {
						if (rules.length === 0) {
							const nextBool = boolMap.get(spec.name)
								? boolMap
								: applyDependencyChange(boolMap, item.kind, spec.name, true);
							rlsByName.set(spec.name, [{ fields: [], condition: '' }]);
							commitObjectRights(item.fullName, item.kind, nextBool, rlsByName);
							setDirty(true);
							renderTree();
						}
						editingRls = { fullName: item.fullName, rightName: spec.name };
					}
					renderRightsTab();
				});
				tdRls.appendChild(rlsBtn);
			} else {
				const dash = document.createElement('span');
				dash.className = 'rr-label-small';
				dash.textContent = '—';
				tdRls.appendChild(dash);
			}
			tr.appendChild(tdRls);
			tbody.appendChild(tr);
		}
		table.appendChild(tbody);
		rightsTabPane.appendChild(table);

		if (editingRls && editingRls.fullName === item.fullName) {
			rightsTabPane.appendChild(renderRlsInlineEditor(item, editingRls.rightName, rlsByName, boolMap));
		}
	}

	function renderTemplatesTab() {
		templatesTabPane.textContent = '';
		const toolbar = document.createElement('div');
		toolbar.className = 'rr-templates-toolbar';

		const info = document.createElement('div');
		info.className = 'rr-label-small';
		info.textContent =
			'Шаблоны ограничений используются в условиях RLS через вызов #ИмяШаблона(Параметр1, ...).';
		toolbar.appendChild(info);

		const addBtn = document.createElement('button');
		addBtn.type = 'button';
		addBtn.className = 'primary-btn rr-bulk-btn';
		addBtn.textContent = '+ Добавить шаблон';
		addBtn.addEventListener('click', function () {
			doc.restrictionTemplates.push({ name: 'НовыйШаблон()', condition: '' });
			setDirty(true);
			updateTabButtons();
			renderTemplatesTab();
		});
		toolbar.appendChild(addBtn);
		templatesTabPane.appendChild(toolbar);

		if (doc.restrictionTemplates.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'empty';
			empty.textContent = 'Шаблоны ограничений доступа (RLS) отсутствуют.';
			templatesTabPane.appendChild(empty);
			return;
		}

		doc.restrictionTemplates.forEach(function (tpl, index) {
			const card = document.createElement('div');
			card.className = 'rr-template-card';

			const head = document.createElement('div');
			head.className = 'rr-template-card-head';

			const nameInput = document.createElement('input');
			nameInput.type = 'text';
			nameInput.className = 'edit-input';
			nameInput.placeholder = 'Имя шаблона (например, ДляОбъекта(Поле))';
			nameInput.value = tpl.name;
			nameInput.addEventListener('input', function () {
				doc.restrictionTemplates[index].name = nameInput.value;
				setDirty(true);
			});
			head.appendChild(nameInput);

			const delBtn = document.createElement('button');
			delBtn.type = 'button';
			delBtn.className = 'rr-danger-btn';
			delBtn.textContent = 'Удалить';
			delBtn.addEventListener('click', function () {
				doc.restrictionTemplates.splice(index, 1);
				setDirty(true);
				updateTabButtons();
				renderTemplatesTab();
			});
			head.appendChild(delBtn);
			card.appendChild(head);

			const area = document.createElement('textarea');
			area.className = 'rr-tpl-textarea';
			area.spellcheck = false;
			area.placeholder = 'Текст шаблона на языке запросов...';
			area.value = tpl.condition;
			area.addEventListener('input', function () {
				doc.restrictionTemplates[index].condition = area.value;
				setDirty(true);
			});
			card.appendChild(area);

			templatesTabPane.appendChild(card);
		});
	}

	function renderRightPane() {
		updateTabButtons();
		if (activeTab === 'rights') {
			renderRightsTab();
		} else {
			renderTemplatesTab();
		}
	}

	function requestSave() {
		if (saving) {
			return;
		}
		saving = true;
		saveBtn.disabled = true;
		saveStatus.textContent = 'Сохранение…';
		saveStatus.classList.remove('rr-status-error');
		vscode.postMessage({ type: 'save', document: doc });
	}

	flagNewObjects.addEventListener('change', function () {
		doc.setForNewObjects = flagNewObjects.checked;
		setDirty(true);
		renderTree();
		renderRightsTab();
	});
	flagAttributes.addEventListener('change', function () {
		doc.setForAttributesByDefault = flagAttributes.checked;
		setDirty(true);
		renderTree();
		renderRightsTab();
	});
	flagIndependent.addEventListener('change', function () {
		doc.independentRightsOfChildObjects = flagIndependent.checked;
		setDirty(true);
	});

	objectSearchInput.addEventListener('input', renderTree);
	filterOnlyWithRights.addEventListener('change', renderTree);
	filterOnlyWithRls.addEventListener('change', renderTree);

	tabRightsBtn.addEventListener('click', function () {
		activeTab = 'rights';
		renderRightPane();
	});
	tabTemplatesBtn.addEventListener('click', function () {
		activeTab = 'templates';
		renderRightPane();
	});

	saveBtn.addEventListener('click', requestSave);
	reloadBtn.addEventListener('click', function () {
		vscode.postMessage({ type: 'reload' });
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
					syncGlobalFlagInputs();
				}
				setDirty(false);
				externalBanner.classList.add('hidden');
				saveStatus.textContent = 'Сохранено';
				saveStatus.classList.remove('rr-status-error');
				renderTree();
				renderRightPane();
			} else {
				saveBtn.disabled = !dirty;
				saveStatus.textContent = String(msg.error || 'Ошибка сохранения');
				saveStatus.classList.add('rr-status-error');
			}
			return;
		}
		if (msg.type === 'reloaded') {
			externalBanner.classList.add('hidden');
			if (msg.ok && msg.document) {
				doc = cloneDoc(msg.document);
				if (Array.isArray(msg.objectsCatalog)) {
					objectsCatalog = msg.objectsCatalog;
				}
				syncGlobalFlagInputs();
				setDirty(false);
				saveStatus.textContent = 'Перезагружено с диска';
				saveStatus.classList.remove('rr-status-error');
				renderTree();
				renderRightPane();
			} else {
				saveStatus.textContent = String(msg.error || 'Ошибка перезагрузки');
				saveStatus.classList.add('rr-status-error');
			}
		}
	});

	function selectInitialObject() {
		const cfg = objectsCatalog.find(function (item) {
			return item.kind === 'Configuration';
		});
		if (cfg) {
			selectedFullName = cfg.fullName;
		} else if (objectsCatalog.length > 0) {
			selectedFullName = objectsCatalog[0].fullName;
		}
	}

	syncGlobalFlagInputs();
	selectInitialObject();
	setDirty(false);
	renderTree();
	renderRightPane();
})();
