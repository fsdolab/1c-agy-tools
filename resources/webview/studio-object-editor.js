/* eslint-env browser */
(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const W = window.StudioObjectWidgets;
	const initData = window.__INITIAL_DATA__ || {};

	function deepClone(val) {
		if (val === undefined) {
			return undefined;
		}
		return JSON.parse(JSON.stringify(val));
	}

	function writePath(target, dotPath, value) {
		if (!target || typeof target !== 'object' || !dotPath) {
			return;
		}
		const parts = dotPath.split('.');
		let cur = target;
		for (let i = 0; i < parts.length - 1; i += 1) {
			const part = parts[i];
			if (!cur[part] || typeof cur[part] !== 'object') {
				cur[part] = {};
			}
			cur = cur[part];
		}
		cur[parts[parts.length - 1]] = value;
	}

	function suggestUniqueName(items, basePrefix) {
		const existing = new Set(
			(items || []).map(function (it) {
				return String((it && it.name) || '').trim().toLowerCase();
			})
		);
		let idx = 1;
		while (existing.has((basePrefix + idx).toLowerCase())) {
			idx += 1;
		}
		return basePrefix + idx;
	}

	function defaultChildPrefix(childKind) {
		switch (childKind) {
			case 'attribute':
			case 'tabularAttribute':
				return 'Реквизит';
			case 'tabularSection':
				return 'ТабличнаяЧасть';
			case 'dimension':
				return 'Измерение';
			case 'resource':
				return 'Ресурс';
			case 'form':
				return 'Форма';
			case 'template':
				return 'Макет';
			case 'command':
				return 'Команда';
			case 'enumValue':
				return 'Значение';
			case 'column':
				return 'Графа';
			case 'recalculation':
				return 'Перерасчет';
			case 'addressingAttribute':
				return 'РеквизитАдресации';
			case 'operation':
				return 'Операция';
			case 'operationParameter':
				return 'Параметр';
			case 'urlTemplate':
				return 'ШаблонURL';
			case 'httpMethod':
				return 'Метод';
			case 'tableField':
				return 'Поле';
			case 'dimensionTable':
				return 'ТаблицаИзмерений';
			default:
				return 'Элемент';
		}
	}

	const state = {
		mode: initData.mode || 'object',
		mdoPath: initData.mdoPath || '',
		title: initData.title || '',
		kindLabel: initData.kindLabel || '',
		objectType: initData.objectType || '',
		objectKind: initData.objectKind || '',
		internalName: initData.internalName || '',
		uiTheme: initData.uiTheme || {},
		engineMeta: initData.engineMeta || {},
		support: initData.support || null,
		isExtension: Boolean(initData.isExtension),
		isAdopted: Boolean(initData.isAdopted),
		extendedConfigurationObject: initData.extendedConfigurationObject || '',
		dto: deepClone(initData.dto || {}),
		savedDto: deepClone(initData.dto || {}),
		tabs: Array.isArray(initData.tabs) ? initData.tabs : [],
		issues: Array.isArray(initData.issues) ? initData.issues : [],
		refTypes: initData.refTypes || {},
		enums: initData.enums || {},
		objectKindLabels: initData.objectKindLabels || {},
		primitiveTypes: initData.primitiveTypes || [],
		capabilities: initData.capabilities || {},
		contentCandidates: initData.contentCandidates || [],
		sourceProps: initData.sourceProps || null,
		sourcePreview: initData.sourcePreview || '',
		editLanguage: (initData.dto && initData.dto.languageCode) || 'ru',
		activeTabId: '',
		searchQuery: '',
		filterModifiedOnly: false,
		focusedPath: initData.initialFocusPath || '',
		selectedChildByCollection: {},
		childFilter: '',
		childOps: [],
		dirtyPaths: new Set(),
		undoStack: [],
		redoStack: [],
		saving: false,
		externalChanged: false,
		conflictOverwriteReady: false,
	};

	const kindBadgeEl = document.getElementById('kindBadge');
	const originBadgesEl = document.getElementById('originBadges');
	const engineBadgeBtn = document.getElementById('engineBadge');
	const enginePopoverEl = document.getElementById('enginePopover');
	const dirtyBadgeEl = document.getElementById('dirtyBadge');
	const pageTitleEl = document.getElementById('pageTitle');
	const pageSubtitleEl = document.getElementById('pageSubtitle');
	const modulesBarEl = document.getElementById('modulesBar');
	const openMdoBtn = document.getElementById('openMdoBtn');
	const openRightsBtn = document.getElementById('openRightsBtn');
	const openPredefinedBtn = document.getElementById('openPredefinedBtn');
	const openDcsBtn = document.getElementById('openDcsBtn');
	const revealTreeBtn = document.getElementById('revealTreeBtn');
	const undoBtn = document.getElementById('undoBtn');
	const redoBtn = document.getElementById('redoBtn');
	const discardBtn = document.getElementById('discardBtn');
	const saveBtn = document.getElementById('saveBtn');

	const externalBannerEl = document.getElementById('externalChangeBanner');
	const externalChangeTextEl = document.getElementById('externalChangeText');
	const externalReloadBtn = document.getElementById('externalReloadBtn');
	const externalKeepBtn = document.getElementById('externalKeepBtn');
	const externalOverwriteBtn = document.getElementById('externalOverwriteBtn');

	const validationBannerEl = document.getElementById('validationBanner');
	const filterBarEl = document.getElementById('filterBar');
	const propSearchInput = document.getElementById('propSearchInput');
	const propSearchClearBtn = document.getElementById('propSearchClearBtn');
	const cfeModifiedOnlyWrap = document.getElementById('cfeModifiedOnlyWrap');
	const cfeModifiedOnlyChk = document.getElementById('cfeModifiedOnlyChk');
	const editLangBadgeEl = document.getElementById('editLangBadge');
	const validationSummaryPillEl = document.getElementById('validationSummaryPill');

	const tabsEl = document.getElementById('tabs');
	const contentEl = document.getElementById('content');
	const statusTextEl = document.getElementById('statusText');
	const undoDepthTextEl = document.getElementById('undoDepthText');
	const saveBarEl = document.getElementById('saveBar');
	const saveStatusEl = document.getElementById('saveStatus');
	const saveBarDiscardBtn = document.getElementById('saveBarDiscardBtn');
	const saveBarSaveBtn = document.getElementById('saveBarSaveBtn');

	function isDirty() {
		return state.dirtyPaths.size > 0 || state.childOps.length > 0;
	}

	function isReadonlyAll() {
		if (state.mode === 'source') {
			return true;
		}
		if (state.support && (state.support.state === 'locked' || state.support.editable === false)) {
			return true;
		}
		return false;
	}

	function applyTheme(uiTheme) {
		const t = uiTheme || state.uiTheme || {};
		state.uiTheme = t;
		document.body.dataset.agyStyle = t.visualStyle === 'classic' ? 'classic' : 'agy-studio';
		document.body.dataset.agyAccent = t.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
		if (t.colorThemeKind) {
			document.body.dataset.agyColorKind = t.colorThemeKind;
		} else {
			delete document.body.dataset.agyColorKind;
		}
	}

	function renderEngineBadge() {
		const meta = state.engineMeta || {};
		if (engineBadgeBtn) {
			engineBadgeBtn.textContent = meta.badgeText || '⚡ · Native EDT · Без JRE';
			engineBadgeBtn.classList.toggle('is-native', meta.isNative !== false);
		}
		if (enginePopoverEl) {
			enginePopoverEl.replaceChildren();
			const titleRow = W.el('div', 'agy-engine-popover-title');
			titleRow.appendChild(W.el('span', null, '1C-AGY Studio · Native EDT'));
			titleRow.appendChild(W.el('span', 'agy-pill is-accent', 'Без JRE'));
			enginePopoverEl.appendChild(titleRow);

			const addRow = function (k, v) {
				const r = W.el('div', 'agy-engine-popover-row');
				r.appendChild(W.el('span', 'agy-engine-popover-key', k));
				r.appendChild(W.el('span', 'agy-engine-popover-val', v));
				enginePopoverEl.appendChild(r);
			};
			addRow('Движок', 'Нативный парсер 1C:EDT 2026.2');
			addRow('Java / JVM', meta.jreText || 'Не требуется');
			if (typeof meta.parseMs === 'number') {
				addRow('Чтение .mdo', meta.parseMs < 1 ? '<1 мс' : Math.round(meta.parseMs) + ' мс');
			}
			if (Array.isArray(meta.details) && meta.details.length > 0) {
				const ul = W.el('ul', 'agy-engine-popover-list');
				meta.details.forEach(function (d) {
					ul.appendChild(W.el('li', null, String(d)));
				});
				enginePopoverEl.appendChild(ul);
			}
		}
	}

	function renderHeader() {
		if (kindBadgeEl) {
			kindBadgeEl.textContent = state.kindLabel || state.objectType || 'Объект';
		}
		if (pageTitleEl) {
			pageTitleEl.textContent = state.title || state.internalName || 'Объект метаданных';
		}
		if (pageSubtitleEl) {
			const sub = state.extendedConfigurationObject
				? state.mdoPath + '  ←  ' + state.extendedConfigurationObject
				: state.mdoPath;
			pageSubtitleEl.textContent = sub;
			pageSubtitleEl.title = sub;
		}
		if (originBadgesEl) {
			originBadgesEl.replaceChildren();
			if (state.isAdopted) {
				originBadgesEl.appendChild(W.el('span', 'origin-badge origin-badge-adopted', 'Расширение (Заимствован)'));
			} else if (state.isExtension) {
				originBadgesEl.appendChild(W.el('span', 'origin-badge origin-badge-adopted', 'Расширение (CFE)'));
			} else if (state.mode === 'configuration') {
				originBadgesEl.appendChild(W.el('span', 'origin-badge origin-badge-support', 'Основная конфигурация'));
			}
			if (state.support && state.support.state) {
				const locked = state.support.state === 'locked' || state.support.editable === false;
				const sText = locked ? 'На поддержке (только чтение)' : 'На поддержке (редактируется)';
				const badge = W.el('span', 'origin-badge ' + (locked ? 'origin-badge-locked' : 'origin-badge-support'), sText);
				if (state.support.vendor || state.support.version) {
					badge.title = [state.support.vendor, state.support.version].filter(Boolean).join(' · ');
				}
				originBadgesEl.appendChild(badge);
			}
		}

		if (modulesBarEl) {
			modulesBarEl.replaceChildren();
			const mods = Array.isArray(state.capabilities.modules) ? state.capabilities.modules : [];
			mods.forEach(function (m) {
				const btn = W.el('button', 'ghost-btn', m.label);
				btn.type = 'button';
				btn.title = m.exists ? 'Открыть ' + m.fsPath : 'Создать и открыть ' + m.fsPath;
				btn.addEventListener('click', function () {
					vscode.postMessage({ type: 'openModule', moduleKey: m.key });
				});
				modulesBarEl.appendChild(btn);
			});
		}

		if (openMdoBtn) {
			openMdoBtn.classList.toggle('hidden', state.capabilities.hasMdo === false);
		}
		if (openRightsBtn) {
			openRightsBtn.classList.toggle('hidden', !state.capabilities.hasRights);
		}
		if (openPredefinedBtn) {
			openPredefinedBtn.classList.toggle('hidden', !state.capabilities.hasPredefined);
		}
		if (openDcsBtn) {
			openDcsBtn.classList.toggle('hidden', !state.capabilities.hasDcs);
		}
		if (revealTreeBtn) {
			revealTreeBtn.classList.toggle('hidden', !state.capabilities.hasTreeReveal);
		}

		if (cfeModifiedOnlyWrap) {
			cfeModifiedOnlyWrap.classList.toggle('hidden', !(state.isExtension || state.isAdopted));
		}
		if (editLangBadgeEl) {
			if (state.editLanguage) {
				editLangBadgeEl.classList.remove('hidden');
				editLangBadgeEl.textContent = 'Язык: ' + state.editLanguage;
			} else {
				editLangBadgeEl.classList.add('hidden');
			}
		}
		if (filterBarEl) {
			filterBarEl.classList.toggle('hidden', state.mode === 'source');
		}
	}

	function updateDirtyAndHistoryUi() {
		const dirty = isDirty();
		const readonly = isReadonlyAll();
		if (dirtyBadgeEl) {
			dirtyBadgeEl.classList.toggle('hidden', !dirty);
		}
		if (saveBtn) {
			saveBtn.disabled = state.saving || readonly || !dirty;
			saveBtn.textContent = state.saving ? 'Сохранение...' : (dirty ? 'Сохранить *' : 'Сохранить');
		}
		if (discardBtn) {
			discardBtn.disabled = state.saving || !dirty;
		}
		if (undoBtn) {
			undoBtn.disabled = state.saving || state.undoStack.length === 0;
		}
		if (redoBtn) {
			redoBtn.disabled = state.saving || state.redoStack.length === 0;
		}
		if (undoDepthTextEl) {
			undoDepthTextEl.textContent = 'История: ' + state.undoStack.length + ' / ' + state.redoStack.length;
		}
		if (saveBarEl) {
			saveBarEl.classList.toggle('hidden', !dirty || readonly);
		}
		if (saveBarSaveBtn) {
			saveBarSaveBtn.disabled = state.saving || !dirty;
		}
		if (saveBarDiscardBtn) {
			saveBarDiscardBtn.disabled = state.saving || !dirty;
		}
		if (saveStatusEl && dirty && !state.saving) {
			saveStatusEl.textContent = 'Изменений: ' + (state.dirtyPaths.size + state.childOps.length);
			saveStatusEl.className = 'save-status save-status-dirty';
		}
	}

	function findTabForIssue(issue) {
		if (!issue) {
			return null;
		}
		if (issue.section) {
			const bySec = state.tabs.find(function (t) {
				return t.sectionKey === issue.section || (t.childSection && t.childSection.collectionKey === issue.section);
			});
			if (bySec) {
				return bySec.id;
			}
		}
		if (issue.path) {
			const clean = String(issue.path).split('[')[0];
			for (let i = 0; i < state.tabs.length; i += 1) {
				const tab = state.tabs[i];
				if (tab.childSection && tab.childSection.collectionKey === clean) {
					return tab.id;
				}
				for (let g = 0; g < (tab.groups || []).length; g += 1) {
					const grp = tab.groups[g];
					for (let f = 0; f < (grp.fields || []).length; f += 1) {
						const fp = grp.fields[f].path;
						if (fp === issue.path || W.propKeyOf(fp) === issue.path || fp === clean) {
							return tab.id;
						}
					}
				}
			}
		}
		return state.tabs[0] ? state.tabs[0].id : null;
	}

	function renderValidationBanner() {
		const issues = Array.isArray(state.issues) ? state.issues : [];
		const errors = issues.filter(function (i) { return i.severity === 'error'; });
		const warnings = issues.filter(function (i) { return i.severity !== 'error'; });

		if (validationSummaryPillEl) {
			validationSummaryPillEl.classList.remove('is-ok', 'is-warn');
			if (errors.length > 0) {
				validationSummaryPillEl.classList.add('is-warn');
				validationSummaryPillEl.textContent = '✕ Ошибок: ' + errors.length + (warnings.length ? ', пред.: ' + warnings.length : '');
			} else if (warnings.length > 0) {
				validationSummaryPillEl.classList.add('is-warn');
				validationSummaryPillEl.textContent = '⚠ Предупреждений: ' + warnings.length;
			} else {
				validationSummaryPillEl.classList.add('is-ok');
				validationSummaryPillEl.textContent = '✓ Без ошибок';
			}
		}

		if (!validationBannerEl) {
			return;
		}
		validationBannerEl.replaceChildren();
		if (issues.length === 0) {
			validationBannerEl.classList.add('hidden');
			return;
		}
		validationBannerEl.classList.remove('hidden');
		validationBannerEl.classList.toggle('is-warn-only', errors.length === 0);

		const head = W.el('div', 'so-validation-head');
		head.appendChild(
			W.el(
				'span',
				null,
				'Проверка модели: ' + errors.length + ' ошибок, ' + warnings.length + ' предупреждений'
			)
		);
		validationBannerEl.appendChild(head);

		const ul = W.el('ul', 'so-validation-list');
		issues.forEach(function (iss) {
			const li = W.el('li', 'so-validation-item');
			li.appendChild(W.el('span', null, iss.severity === 'error' ? '✕' : '⚠'));
			const link = W.el('button', 'so-validation-link', iss.message);
			link.type = 'button';
			link.addEventListener('click', function () {
				const targetTab = findTabForIssue(iss);
				if (targetTab) {
					state.activeTabId = targetTab;
				}
				state.focusedPath = iss.path || '';
				renderWorkspace();
				if (iss.path) {
					const targetRow = contentEl.querySelector('[data-field-path="' + CSS.escape(iss.path) + '"]');
					if (targetRow && typeof targetRow.scrollIntoView === 'function') {
						targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
					}
				}
			});
			li.appendChild(link);
			ul.appendChild(li);
		});
		validationBannerEl.appendChild(ul);
	}

	function pushUndoSnapshot() {
		state.undoStack.push({
			dto: deepClone(state.dto),
			childOps: deepClone(state.childOps),
			dirtyPaths: Array.from(state.dirtyPaths),
		});
		if (state.undoStack.length > 100) {
			state.undoStack.shift();
		}
		state.redoStack = [];
	}

	function applySnapshot(snap) {
		state.dto = deepClone(snap.dto);
		state.childOps = deepClone(snap.childOps);
		state.dirtyPaths = new Set(snap.dirtyPaths || []);
		requestRecompute();
		updateDirtyAndHistoryUi();
		renderWorkspace();
	}

	function undo() {
		if (state.undoStack.length === 0) {
			return;
		}
		state.redoStack.push({
			dto: deepClone(state.dto),
			childOps: deepClone(state.childOps),
			dirtyPaths: Array.from(state.dirtyPaths),
		});
		const prev = state.undoStack.pop();
		applySnapshot(prev);
	}

	function redo() {
		if (state.redoStack.length === 0) {
			return;
		}
		state.undoStack.push({
			dto: deepClone(state.dto),
			childOps: deepClone(state.childOps),
			dirtyPaths: Array.from(state.dirtyPaths),
		});
		const next = state.redoStack.pop();
		applySnapshot(next);
	}

	function discardAll() {
		pushUndoSnapshot();
		state.dto = deepClone(state.savedDto);
		state.childOps = [];
		state.dirtyPaths.clear();
		state.conflictOverwriteReady = false;
		requestRecompute();
		updateDirtyAndHistoryUi();
		renderWorkspace();
		if (statusTextEl) {
			statusTextEl.textContent = 'Изменения отменены';
		}
	}

	function requestRecompute() {
		if (state.mode === 'source') {
			return;
		}
		vscode.postMessage({
			type: 'recompute',
			draftDto: state.dto,
			filterModifiedOnly: state.filterModifiedOnly,
		});
	}

	function handleScalarChange(field, nextVal) {
		if (isReadonlyAll()) {
			return;
		}
		pushUndoSnapshot();
		writePath(state.dto, field.path, nextVal);
		state.dirtyPaths.add(field.path);
		if (state.isExtension && field.extendable !== false) {
			if (!state.dto.propertyStates || typeof state.dto.propertyStates !== 'object') {
				state.dto.propertyStates = {};
			}
			const key = W.propKeyOf(field.feature || field.path);
			state.dto.propertyStates[key] = 'Extended';
		}
		updateDirtyAndHistoryUi();
		if (field.rebuilds || state.isExtension) {
			requestRecompute();
		} else {
			requestRecompute();
			renderWorkspace();
		}
	}

	function handlePropertyStateChange(field, nextState) {
		if (isReadonlyAll() || !state.isExtension) {
			return;
		}
		pushUndoSnapshot();
		if (!state.dto.propertyStates || typeof state.dto.propertyStates !== 'object') {
			state.dto.propertyStates = {};
		}
		const key = W.propKeyOf(field.feature || field.path);
		state.dto.propertyStates[key] = nextState;
		state.dirtyPaths.add('propertyStates.' + key);
		updateDirtyAndHistoryUi();
		requestRecompute();
	}

	function promoteCfePropertyState(field) {
		if (state.isExtension && field && field.extendable !== false) {
			if (!state.dto.propertyStates || typeof state.dto.propertyStates !== 'object') {
				state.dto.propertyStates = {};
			}
			const key = W.propKeyOf(field.feature || field.path);
			state.dto.propertyStates[key] = 'Extended';
		}
	}

	function handleLocalStringChange(field, lang, text) {
		if (isReadonlyAll()) {
			return;
		}
		pushUndoSnapshot();
		const propKey = W.propKeyOf(field.path);
		writePath(state.dto, field.path, text);
		if (!state.dto.localStringProperties || typeof state.dto.localStringProperties !== 'object') {
			state.dto.localStringProperties = {};
		}
		const existing = Array.isArray(state.dto.localStringProperties[propKey])
			? state.dto.localStringProperties[propKey].slice()
			: [];
		const idx = existing.findIndex(function (e) { return e.key === lang; });
		if (idx >= 0) {
			existing[idx] = { key: lang, value: text };
		} else {
			existing.push({ key: lang, value: text });
		}
		state.dto.localStringProperties[propKey] = existing;
		promoteCfePropertyState(field);
		state.dirtyPaths.add(field.path);
		updateDirtyAndHistoryUi();
		requestRecompute();
	}

	function handleLocalStringEntriesChange(field, nextEntries) {
		if (isReadonlyAll()) {
			return;
		}
		pushUndoSnapshot();
		const propKey = W.propKeyOf(field.path);
		if (!state.dto.localStringProperties || typeof state.dto.localStringProperties !== 'object') {
			state.dto.localStringProperties = {};
		}
		state.dto.localStringProperties[propKey] = nextEntries;
		const mainEntry = nextEntries.find(function (e) { return e.key === state.editLanguage; }) || nextEntries[0];
		if (mainEntry) {
			writePath(state.dto, field.path, mainEntry.value);
		}
		promoteCfePropertyState(field);
		state.dirtyPaths.add(field.path);
		updateDirtyAndHistoryUi();
		if (state.isExtension) {
			requestRecompute();
		} else {
			renderWorkspace();
		}
	}

	function handleContentMatrixChange(key, nextList) {
		if (isReadonlyAll()) {
			return;
		}
		pushUndoSnapshot();
		state.dto[key] = nextList;
		if (key === 'exchangePlanContent') {
			state.dto.contentRefs = nextList.map(function (x) { return x.mdObject; });
		} else if (key === 'contentMembers') {
			state.dto.contentRefs = nextList.map(function (x) { return x.mdObject; });
			if (state.dto.commonAttribute && typeof state.dto.commonAttribute === 'object') {
				state.dto.commonAttribute.content = deepClone(nextList);
			}
		}
		state.dirtyPaths.add(key);
		updateDirtyAndHistoryUi();
		renderWorkspace();
	}

	function handleStandardAttributeChange(idx, prop, value) {
		if (isReadonlyAll() || !Array.isArray(state.dto.standardAttributes)) {
			return;
		}
		pushUndoSnapshot();
		state.dto.standardAttributes[idx][prop] = value;
		state.dirtyPaths.add('standardAttributes');
		updateDirtyAndHistoryUi();
	}

	function resolveNestedCollectionContext(childKind, parentCollectionKey, nestedCollectionKey) {
		const fallbackByKind = {
			tabularAttribute: { parentKey: 'tabularSections', nestedKey: 'attributes' },
			operationParameter: { parentKey: 'operations', nestedKey: 'parameters' },
			httpMethod: { parentKey: 'urlTemplates', nestedKey: 'methods' },
			tableField: { parentKey: 'tables', nestedKey: 'fields' },
			dimensionTable: { parentKey: 'cubes', nestedKey: 'dimensionTables' },
		};
		const fb = fallbackByKind[childKind] || { parentKey: 'tabularSections', nestedKey: 'attributes' };
		return {
			parentKey: parentCollectionKey || fb.parentKey,
			nestedKey: nestedCollectionKey || fb.nestedKey,
		};
	}

	function handleChildAction(action, info) {
		if (isReadonlyAll()) {
			return;
		}
		const colKey = info.collectionKey;
		if (action === 'add') {
			pushUndoSnapshot();
			if (!Array.isArray(state.dto[colKey])) {
				state.dto[colKey] = [];
			}
			const list = state.dto[colKey];
			const newName = suggestUniqueName(list, defaultChildPrefix(info.childKind));
			const newItem = { name: newName, synonym: newName, comment: '', scalars: {} };
			const addOp = {
				op: 'add',
				childKind: info.childKind,
				name: newName,
				synonym: newName,
			};
			if (info.childKind === 'tabularSection') {
				newItem.attributes = [];
			} else if (info.childKind === 'operation') {
				newItem.parameters = [];
			} else if (info.childKind === 'urlTemplate') {
				newItem.methods = [];
			} else if (info.childKind === 'table') {
				newItem.fields = [];
			} else if (info.childKind === 'cube') {
				newItem.dimensionTables = [];
			} else if (info.childKind === 'template') {
				const templateType = info.templateType || 'SPREADSHEET_DOCUMENT';
				newItem.scalars.templateType = templateType;
				newItem.templateType = templateType;
				addOp.templateType = templateType;
			}
			list.push(newItem);
			state.childOps.push(addOp);
			state.selectedChildByCollection[colKey] = newName;
			updateDirtyAndHistoryUi();
			requestRecompute();
			renderWorkspace();
			return;
		}

		if (action === 'duplicate') {
			const list = Array.isArray(state.dto[colKey]) ? state.dto[colKey] : [];
			const src = list.find(function (it) { return it.name === info.name; });
			if (!src) {
				return;
			}
			pushUndoSnapshot();
			const newName = suggestUniqueName(list, info.name + '_Копия');
			const copy = deepClone(src);
			copy.name = newName;
			list.push(copy);
			state.childOps.push({
				op: 'duplicate',
				childKind: info.childKind,
				sourceName: info.name,
				newName: newName,
			});
			state.selectedChildByCollection[colKey] = newName;
			updateDirtyAndHistoryUi();
			requestRecompute();
			renderWorkspace();
			return;
		}

		if (action === 'delete') {
			const list = Array.isArray(state.dto[colKey]) ? state.dto[colKey] : [];
			pushUndoSnapshot();
			state.dto[colKey] = list.filter(function (it) { return it.name !== info.name; });
			state.childOps.push({
				op: 'delete',
				childKind: info.childKind,
				name: info.name,
			});
			if (state.selectedChildByCollection[colKey] === info.name) {
				state.selectedChildByCollection[colKey] = (state.dto[colKey][0] && state.dto[colKey][0].name) || '';
			}
			updateDirtyAndHistoryUi();
			requestRecompute();
			renderWorkspace();
			return;
		}

		if (action === 'moveUp' || action === 'moveDown') {
			const list = Array.isArray(state.dto[colKey]) ? state.dto[colKey] : [];
			const i = info.index;
			const j = action === 'moveUp' ? i - 1 : i + 1;
			if (i < 0 || j < 0 || j >= list.length) {
				return;
			}
			pushUndoSnapshot();
			const tmp = list[i];
			list[i] = list[j];
			list[j] = tmp;
			state.childOps.push({
				op: 'reorder',
				childKind: info.childKind,
				orderedNames: list.map(function (it) { return it.name; }),
			});
			updateDirtyAndHistoryUi();
			renderWorkspace();
			return;
		}

		if (action === 'addNested') {
			const nestedCtx = resolveNestedCollectionContext(info.childKind, info.parentCollectionKey, info.nestedCollectionKey || info.collectionKey);
			const parentList = Array.isArray(state.dto[nestedCtx.parentKey]) ? state.dto[nestedCtx.parentKey] : [];
			const parentItem = parentList.find(function (t) { return t.name === info.tabularName; });
			if (!parentItem) {
				return;
			}
			pushUndoSnapshot();
			if (!Array.isArray(parentItem[nestedCtx.nestedKey])) {
				parentItem[nestedCtx.nestedKey] = [];
			}
			const nestedList = parentItem[nestedCtx.nestedKey];
			const newName = suggestUniqueName(nestedList, defaultChildPrefix(info.childKind));
			nestedList.push({ name: newName, synonym: newName, comment: '', scalars: {} });
			state.childOps.push({
				op: 'add',
				childKind: info.childKind,
				tabularName: info.tabularName,
				name: newName,
				synonym: newName,
			});
			updateDirtyAndHistoryUi();
			requestRecompute();
			renderWorkspace();
			return;
		}

		if (action === 'deleteNested') {
			const nestedCtx = resolveNestedCollectionContext(info.childKind, info.parentCollectionKey, info.nestedCollectionKey);
			const parentList = Array.isArray(state.dto[nestedCtx.parentKey]) ? state.dto[nestedCtx.parentKey] : [];
			const parentItem = parentList.find(function (t) { return t.name === info.tabularName; });
			if (!parentItem || !Array.isArray(parentItem[nestedCtx.nestedKey])) {
				return;
			}
			pushUndoSnapshot();
			parentItem[nestedCtx.nestedKey] = parentItem[nestedCtx.nestedKey].filter(function (a) { return a.name !== info.name; });
			state.childOps.push({
				op: 'delete',
				childKind: info.childKind,
				tabularName: info.tabularName,
				name: info.name,
			});
			updateDirtyAndHistoryUi();
			requestRecompute();
			renderWorkspace();
			return;
		}

		if (action === 'moveUpNested' || action === 'moveDownNested') {
			const nestedCtx = resolveNestedCollectionContext(info.childKind, info.parentCollectionKey, info.nestedCollectionKey);
			const parentList = Array.isArray(state.dto[nestedCtx.parentKey]) ? state.dto[nestedCtx.parentKey] : [];
			const parentItem = parentList.find(function (t) { return t.name === info.tabularName; });
			if (!parentItem || !Array.isArray(parentItem[nestedCtx.nestedKey])) {
				return;
			}
			const nestedList = parentItem[nestedCtx.nestedKey];
			const i = info.index;
			const j = action === 'moveUpNested' ? i - 1 : i + 1;
			if (i < 0 || j < 0 || j >= nestedList.length) {
				return;
			}
			pushUndoSnapshot();
			const tmp = nestedList[i];
			nestedList[i] = nestedList[j];
			nestedList[j] = tmp;
			state.childOps.push({
				op: 'reorder',
				childKind: info.childKind,
				tabularName: info.tabularName,
				orderedNames: nestedList.map(function (a) { return a.name; }),
			});
			updateDirtyAndHistoryUi();
			renderWorkspace();
		}
	}

	function handleChildFieldChange(childKind, collectionKey, itemName, pathStr, nextVal) {
		if (isReadonlyAll()) {
			return;
		}
		const list = Array.isArray(state.dto[collectionKey]) ? state.dto[collectionKey] : [];
		const item = list.find(function (it) { return it.name === itemName; });
		if (!item) {
			return;
		}
		if (pathStr === 'name') {
			const trimmed = String(nextVal || '').trim();
			if (!trimmed || trimmed === itemName) {
				return;
			}
			pushUndoSnapshot();
			item.name = trimmed;
			state.childOps.push({
				op: 'rename',
				childKind: childKind,
				oldName: itemName,
				newName: trimmed,
			});
			state.selectedChildByCollection[collectionKey] = trimmed;
		} else {
			pushUndoSnapshot();
			writePath(item, pathStr, nextVal);
			if (childKind === 'template' && pathStr === 'scalars.templateType') {
				item.templateType = nextVal;
				const pendingAdd = state.childOps.find(function (op) {
					return op.op === 'add' && op.childKind === 'template' && op.name === item.name;
				});
				if (pendingAdd) {
					pendingAdd.templateType = nextVal;
					updateDirtyAndHistoryUi();
					requestRecompute();
					renderWorkspace();
					return;
				}
			}
			const patch = {};
			if (pathStr.startsWith('scalars.')) {
				patch[pathStr.slice('scalars.'.length)] = nextVal;
			} else {
				patch[pathStr] = nextVal;
			}
			state.childOps.push({
				op: 'updateScalars',
				childKind: childKind,
				name: item.name,
				patch: patch,
			});
		}
		updateDirtyAndHistoryUi();
		requestRecompute();
		renderWorkspace();
	}

	function handleNestedChildFieldChange(nestedKind, tabularName, itemName, pathStr, nextVal, meta) {
		if (isReadonlyAll()) {
			return;
		}
		const nestedCtx = resolveNestedCollectionContext(
			nestedKind,
			meta && meta.parentCollectionKey,
			meta && meta.nestedCollectionKey
		);
		const parentList = Array.isArray(state.dto[nestedCtx.parentKey]) ? state.dto[nestedCtx.parentKey] : [];
		const parentItem = parentList.find(function (t) { return t.name === tabularName; });
		if (!parentItem || !Array.isArray(parentItem[nestedCtx.nestedKey])) {
			return;
		}
		const item = parentItem[nestedCtx.nestedKey].find(function (a) { return a.name === itemName; });
		if (!item) {
			return;
		}
		if (pathStr === 'name') {
			const trimmed = String(nextVal || '').trim();
			if (!trimmed || trimmed === itemName) {
				return;
			}
			pushUndoSnapshot();
			item.name = trimmed;
			state.childOps.push({
				op: 'rename',
				childKind: nestedKind,
				tabularName: tabularName,
				oldName: itemName,
				newName: trimmed,
			});
		} else {
			pushUndoSnapshot();
			writePath(item, pathStr, nextVal);
			state.childOps.push({
				op: 'updateScalars',
				childKind: nestedKind,
				tabularName: tabularName,
				name: item.name,
				patch: { [pathStr]: nextVal },
			});
		}
		updateDirtyAndHistoryUi();
		requestRecompute();
		renderWorkspace();
	}

	function tabCountLabel(tab) {
		if (tab.childSection) {
			const list = state.dto[tab.childSection.collectionKey];
			return Array.isArray(list) ? String(list.length) : '0';
		}
		if (tab.kind === 'standardAttributes') {
			return Array.isArray(state.dto.standardAttributes) ? String(state.dto.standardAttributes.length) : '0';
		}
		if (tab.kind === 'content') {
			if (Array.isArray(state.dto.exchangePlanContent)) {
				return String(state.dto.exchangePlanContent.length);
			}
			if (Array.isArray(state.dto.contentRefs)) {
				return String(state.dto.contentRefs.length);
			}
		}
		return '';
	}

	function tabDiagnosticState(tab) {
		const issues = state.issues || [];
		let hasErr = false;
		let hasWarn = false;
		issues.forEach(function (iss) {
			if (findTabForIssue(iss) === tab.id) {
				if (iss.severity === 'error') {
					hasErr = true;
				} else {
					hasWarn = true;
				}
			}
		});
		if (hasErr) {
			return 'is-error';
		}
		if (hasWarn) {
			return 'is-warn';
		}
		return '';
	}

	function renderSourceMode() {
		tabsEl.replaceChildren();
		const tabBtn = W.el('button', 'tab active', 'Свойства файла');
		tabBtn.type = 'button';
		tabsEl.appendChild(tabBtn);

		contentEl.replaceChildren();
		const sp = state.sourceProps || {};
		const grid = W.el('div', 'so-source-grid');
		const addKv = function (k, v) {
			const card = W.el('div', 'so-source-kv');
			card.appendChild(W.el('div', 'so-source-k', k));
			card.appendChild(W.el('div', 'so-source-v', v));
			grid.appendChild(card);
		};
		addKv('Файл', sp.fileName || state.mdoPath);
		addKv('Размер', typeof sp.sizeBytes === 'number' ? sp.sizeBytes + ' байт' : '—');
		addKv('Строк', typeof sp.lineCount === 'number' ? String(sp.lineCount) : '—');
		addKv('Кодировка', (sp.encoding || 'UTF-8') + (sp.hasBom ? ' (BOM)' : ''));
		addKv('Перевод строк', sp.eol || 'None');
		addKv('Тип модуля', sp.moduleType || (sp.isMdo ? 'Метаданные EDT (.mdo)' : (sp.isForm ? 'Форма 1C:EDT' : (sp.isDcs ? 'Схема СКД (.dcs)' : 'Исходный файл'))));
		if (sp.ownerName) {
			addKv('Владелец', (sp.ownerKind ? sp.ownerKind + '.' : '') + sp.ownerName);
		}
		contentEl.appendChild(grid);

		if (sp.ownerMdoPath) {
			const actBar = W.el('div', 'dcs-actions');
			const openOwnerBtn = W.el('button', 'primary-btn', 'Открыть свойства владельца (' + (sp.ownerName || '.mdo') + ')');
			openOwnerBtn.type = 'button';
			openOwnerBtn.addEventListener('click', function () {
				vscode.postMessage({ type: 'openOwnerMdo', mdoPath: sp.ownerMdoPath });
			});
			actBar.appendChild(openOwnerBtn);
			contentEl.appendChild(actBar);
		}

		if (state.sourcePreview) {
			contentEl.appendChild(W.el('div', 'section-title section-title-spaced', 'Предпросмотр содержимого'));
			contentEl.appendChild(W.el('pre', 'code', state.sourcePreview));
		}
	}

	function renderWorkspace() {
		if (state.mode === 'source') {
			renderSourceMode();
			return;
		}
		if (!state.tabs || state.tabs.length === 0) {
			tabsEl.replaceChildren();
			contentEl.replaceChildren(W.el('div', 'empty', 'Нет доступных секций для отображения.'));
			return;
		}

		if (!state.activeTabId || !state.tabs.some(function (t) { return t.id === state.activeTabId; })) {
			state.activeTabId = state.tabs[0].id;
		}

		const q = state.searchQuery.trim().toLowerCase();
		tabsEl.replaceChildren();
		state.tabs.forEach(function (tab) {
			const isActive = tab.id === state.activeTabId;
			const btn = W.el('button', 'tab' + (isActive ? ' active' : ''));
			btn.type = 'button';
			btn.setAttribute('role', 'tab');
			btn.setAttribute('aria-selected', isActive ? 'true' : 'false');

			const left = W.el('span', 'so-tab-label');
			const dotCls = tabDiagnosticState(tab);
			if (dotCls) {
				left.appendChild(W.el('span', 'so-tab-dot ' + dotCls));
			}
			left.appendChild(W.el('span', null, tab.title));
			btn.appendChild(left);

			const cnt = tabCountLabel(tab);
			if (cnt !== '') {
				btn.appendChild(W.el('span', 'tab-count', cnt));
			}
			btn.addEventListener('click', function () {
				state.activeTabId = tab.id;
				state.focusedPath = '';
				renderWorkspace();
			});
			tabsEl.appendChild(btn);
		});

		const activeTab = state.tabs.find(function (t) { return t.id === state.activeTabId; }) || state.tabs[0];
		contentEl.replaceChildren();

		const widgetCtx = {
			dto: state.dto,
			issues: state.issues,
			refTypes: state.refTypes,
			enums: state.enums,
			objectKindLabels: state.objectKindLabels,
			primitiveTypes: state.primitiveTypes,
			objectType: state.objectType,
			objectKind: state.objectKind,
			isExtension: state.isExtension || state.isAdopted,
			isReadonlyAll: isReadonlyAll(),
			editLanguage: state.editLanguage,
			modules: state.capabilities.modules || [],
			contentCandidates: state.contentCandidates,
			dirtyPaths: state.dirtyPaths,
			focusedPath: state.focusedPath,
			childFilter: state.childFilter,
			selectedChildName: activeTab.childSection ? state.selectedChildByCollection[activeTab.childSection.collectionKey] : '',
			onChange: handleScalarChange,
			onPropertyStateChange: handlePropertyStateChange,
			onLocalStringChange: handleLocalStringChange,
			onLocalStringEntriesChange: handleLocalStringEntriesChange,
			onContentMatrixChange: handleContentMatrixChange,
			onStandardAttributeChange: handleStandardAttributeChange,
			onChildAction: handleChildAction,
			onChildFieldChange: handleChildFieldChange,
			onNestedChildFieldChange: handleNestedChildFieldChange,
			onSelectChild: function (colKey, childName) {
				state.selectedChildByCollection[colKey] = childName;
				renderWorkspace();
			},
			setChildFilter: function (txt) {
				state.childFilter = txt;
			},
			onAction: function (actionType, payload) {
				vscode.postMessage(Object.assign({ type: actionType }, payload || {}));
			},
		};

		if (activeTab.kind === 'children' || activeTab.kind === 'templates' || activeTab.childSection) {
			contentEl.appendChild(W.renderChildMasterDetail(activeTab, state.dto, widgetCtx));
			return;
		}
		if (activeTab.kind === 'content') {
			contentEl.appendChild(W.renderContentMatrixTab(state.dto, widgetCtx));
			return;
		}
		if (activeTab.kind === 'standardAttributes') {
			contentEl.appendChild(W.renderStandardAttributesTab(state.dto, widgetCtx));
			return;
		}

		// Scalar groups (or search across all scalar tabs when query is active)
		const tabsToSearch = q ? state.tabs.filter(function (t) { return !t.childSection && t.kind !== 'content' && t.kind !== 'standardAttributes'; }) : [activeTab];
		let renderedGroups = 0;

		tabsToSearch.forEach(function (tab) {
			(tab.groups || []).forEach(function (grp) {
				const fields = (grp.fields || []).filter(function (f) {
					if (!q) {
						return true;
					}
					return (
						String(f.label || '').toLowerCase().indexOf(q) >= 0 ||
						String(f.path || '').toLowerCase().indexOf(q) >= 0
					);
				});
				if (fields.length === 0) {
					return;
				}
				renderedGroups += 1;
				const card = W.el('section', 'so-group-card');
				const titleText = q && tab.id !== activeTab.id ? tab.title + ' · ' + grp.title : grp.title;
				card.appendChild(W.el('h2', 'card-title', titleText));
				const fieldsWrap = W.el('div', 'edit-fields');
				fields.forEach(function (field) {
					const val = W.readPath(state.dto, field.path);
					fieldsWrap.appendChild(W.renderFieldRow(field, val, widgetCtx));
				});
				card.appendChild(fieldsWrap);
				contentEl.appendChild(card);
			});
		});

		if (renderedGroups === 0) {
			contentEl.appendChild(
				W.el('div', 'empty', q ? 'По запросу «' + state.searchQuery + '» свойств не найдено.' : 'В этой секции нет свойств.')
			);
		}
	}

	function triggerSave(forceOverwrite) {
		if (state.saving || isReadonlyAll() || !isDirty()) {
			return;
		}
		state.saving = true;
		updateDirtyAndHistoryUi();
		if (statusTextEl) {
			statusTextEl.textContent = 'Сохранение...';
		}
		vscode.postMessage({
			type: 'save',
			draftDto: state.dto,
			childOps: state.childOps,
			forceOverwrite: Boolean(forceOverwrite),
			filterModifiedOnly: state.filterModifiedOnly,
		});
	}

	// Event listeners
	if (engineBadgeBtn && enginePopoverEl) {
		engineBadgeBtn.addEventListener('click', function (ev) {
			ev.stopPropagation();
			enginePopoverEl.classList.toggle('hidden');
		});
		document.addEventListener('click', function (ev) {
			if (!enginePopoverEl.classList.contains('hidden') && !enginePopoverEl.contains(ev.target)) {
				enginePopoverEl.classList.add('hidden');
			}
		});
	}

	if (openMdoBtn) {
		openMdoBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'openMdo' });
		});
	}
	if (openRightsBtn) {
		openRightsBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'openRights' });
		});
	}
	if (openPredefinedBtn) {
		openPredefinedBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'openPredefined' });
		});
	}
	if (openDcsBtn) {
		openDcsBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'openDcs' });
		});
	}
	if (revealTreeBtn) {
		revealTreeBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'revealInTree' });
		});
	}

	if (undoBtn) { undoBtn.addEventListener('click', undo); }
	if (redoBtn) { redoBtn.addEventListener('click', redo); }
	if (discardBtn) { discardBtn.addEventListener('click', discardAll); }
	if (saveBtn) { saveBtn.addEventListener('click', function () { triggerSave(false); }); }
	if (saveBarSaveBtn) { saveBarSaveBtn.addEventListener('click', function () { triggerSave(false); }); }
	if (saveBarDiscardBtn) { saveBarDiscardBtn.addEventListener('click', discardAll); }

	if (externalReloadBtn) {
		externalReloadBtn.addEventListener('click', function () {
			vscode.postMessage({ type: 'reload', filterModifiedOnly: state.filterModifiedOnly });
		});
	}
	if (externalKeepBtn) {
		externalKeepBtn.addEventListener('click', function () {
			if (externalBannerEl) {
				externalBannerEl.classList.add('hidden');
			}
		});
	}
	if (externalOverwriteBtn) {
		externalOverwriteBtn.addEventListener('click', function () {
			triggerSave(true);
		});
	}

	if (propSearchInput) {
		propSearchInput.addEventListener('input', function () {
			state.searchQuery = propSearchInput.value;
			if (propSearchClearBtn) {
				propSearchClearBtn.classList.toggle('hidden', !state.searchQuery);
			}
			renderWorkspace();
		});
	}
	if (propSearchClearBtn) {
		propSearchClearBtn.addEventListener('click', function () {
			state.searchQuery = '';
			if (propSearchInput) {
				propSearchInput.value = '';
				propSearchInput.focus();
			}
			propSearchClearBtn.classList.add('hidden');
			renderWorkspace();
		});
	}
	if (cfeModifiedOnlyChk) {
		cfeModifiedOnlyChk.addEventListener('change', function () {
			state.filterModifiedOnly = Boolean(cfeModifiedOnlyChk.checked);
			requestRecompute();
		});
	}

	document.addEventListener('keydown', function (ev) {
		const isCtrl = ev.ctrlKey || ev.metaKey;
		if (!isCtrl) {
			return;
		}
		const tag = (ev.target && ev.target.tagName) ? String(ev.target.tagName).toLowerCase() : '';
		const inText = tag === 'input' || tag === 'textarea' || tag === 'select';
		const k = ev.key.toLowerCase();
		if (k === 's' || k === 'ы') {
			ev.preventDefault();
			triggerSave(false);
			return;
		}
		if (!inText && (k === 'z' || k === 'я')) {
			ev.preventDefault();
			if (ev.shiftKey) {
				redo();
			} else {
				undo();
			}
			return;
		}
		if (!inText && (k === 'y' || k === 'н')) {
			ev.preventDefault();
			redo();
		}
	});

	window.addEventListener('message', function (event) {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			applyTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'saveRequested') {
			triggerSave(false);
			return;
		}
		if (msg.type === 'recomputed') {
			if (Array.isArray(msg.tabs)) {
				state.tabs = msg.tabs;
			}
			if (Array.isArray(msg.issues)) {
				state.issues = msg.issues;
			}
			renderValidationBanner();
			renderWorkspace();
			return;
		}
		if (msg.type === 'externalChange') {
			state.externalChanged = true;
			if (externalBannerEl) {
				externalBannerEl.classList.remove('hidden');
			}
			if (externalChangeTextEl) {
				externalChangeTextEl.textContent = 'Файл .mdo был изменён на диске внешним процессом.';
			}
			if (externalOverwriteBtn) {
				externalOverwriteBtn.classList.toggle('hidden', !isDirty());
			}
			return;
		}
		if (msg.type === 'saveConflict') {
			state.saving = false;
			updateDirtyAndHistoryUi();
			if (externalBannerEl) {
				externalBannerEl.classList.remove('hidden');
			}
			if (externalChangeTextEl) {
				externalChangeTextEl.textContent = 'Конфликт сохранения: файл .mdo изменился на диске с момента открытия.';
			}
			if (externalOverwriteBtn) {
				externalOverwriteBtn.classList.remove('hidden');
			}
			if (statusTextEl) {
				statusTextEl.textContent = 'Конфликт сохранения на диске';
			}
			return;
		}
		if (msg.type === 'saved') {
			state.saving = false;
			if (msg.ok && msg.payload) {
				const p = msg.payload;
				state.dto = deepClone(p.dto || {});
				state.savedDto = deepClone(p.dto || {});
				state.tabs = Array.isArray(p.tabs) ? p.tabs : state.tabs;
				state.issues = Array.isArray(p.issues) ? p.issues : state.issues;
				state.engineMeta = p.engineMeta || state.engineMeta;
				state.capabilities = p.capabilities || state.capabilities;
				state.childOps = [];
				state.dirtyPaths.clear();
				state.undoStack = [];
				state.redoStack = [];
				state.conflictOverwriteReady = false;
				if (externalBannerEl) {
					externalBannerEl.classList.add('hidden');
				}
				if (statusTextEl) {
					statusTextEl.textContent = 'Сохранено';
				}
				if (saveStatusEl) {
					saveStatusEl.textContent = 'Сохранено';
					saveStatusEl.className = 'save-status save-status-ok';
				}
				renderHeader();
				renderEngineBadge();
				renderValidationBanner();
				updateDirtyAndHistoryUi();
				renderWorkspace();
			} else {
				updateDirtyAndHistoryUi();
				const errText = String(msg.error || 'Ошибка сохранения');
				if (statusTextEl) {
					statusTextEl.textContent = errText;
				}
				if (saveStatusEl) {
					saveStatusEl.textContent = errText;
					saveStatusEl.className = 'save-status save-status-error';
				}
			}
			return;
		}
		if (msg.type === 'navigateTarget') {
			applyNavigationTarget(msg);
			renderWorkspace();
			const selectedRow = contentEl ? contentEl.querySelector('.so-md-row.is-selected') : null;
			if (selectedRow && typeof selectedRow.scrollIntoView === 'function') {
				selectedRow.scrollIntoView({ block: 'nearest' });
			} else if (state.focusedPath && contentEl) {
				const targetField = contentEl.querySelector('[data-field-path="' + CSS.escape(state.focusedPath) + '"]');
				if (targetField && typeof targetField.scrollIntoView === 'function') {
					targetField.scrollIntoView({ block: 'center' });
				}
			}
			return;
		}
		if (msg.type === 'reloaded' && msg.ok && msg.payload) {
			const p = msg.payload;
			state.dto = deepClone(p.dto || {});
			state.savedDto = deepClone(p.dto || {});
			state.tabs = Array.isArray(p.tabs) ? p.tabs : state.tabs;
			state.issues = Array.isArray(p.issues) ? p.issues : state.issues;
			state.engineMeta = p.engineMeta || state.engineMeta;
			state.capabilities = p.capabilities || state.capabilities;
			state.childOps = [];
			state.dirtyPaths.clear();
			state.undoStack = [];
			state.redoStack = [];
			if (externalBannerEl) {
				externalBannerEl.classList.add('hidden');
			}
			if (statusTextEl) {
				statusTextEl.textContent = 'Перезагружено с диска';
			}
			renderHeader();
			renderEngineBadge();
			renderValidationBanner();
			updateDirtyAndHistoryUi();
			renderWorkspace();
		}
	});

	function applyNavigationTarget(target) {
		if (!target || typeof target !== 'object') {
			return;
		}
		if (target.section) {
			const secLower = String(target.section).toLowerCase();
			const matchTab = state.tabs.find(function (t) {
				return (
					t.id.toLowerCase() === secLower ||
					String(t.sectionKey || '').toLowerCase() === secLower ||
					(t.childSection && t.childSection.collectionKey.toLowerCase() === secLower)
				);
			});
			if (matchTab) {
				state.activeTabId = matchTab.id;
			}
		}
		const rawSelectChild = target.selectChild;
		if (rawSelectChild) {
			const targetColKey = rawSelectChild && typeof rawSelectChild === 'object' ? String(rawSelectChild.collectionKey || '') : '';
			const targetChildName = rawSelectChild && typeof rawSelectChild === 'object'
				? String(rawSelectChild.name || '')
				: String(rawSelectChild);
			if (targetChildName) {
				let matchChildTab = null;
				if (targetColKey) {
					const currentActive = state.tabs.find(function (t) { return t.id === state.activeTabId; });
					if (!currentActive || !currentActive.childSection || currentActive.childSection.collectionKey !== targetColKey) {
						matchChildTab = state.tabs.find(function (t) {
							return t.childSection && t.childSection.collectionKey === targetColKey;
						}) || null;
					}
				}
				if (!matchChildTab && (!target.section || !state.activeTabId)) {
					matchChildTab = state.tabs.find(function (t) {
						if (!t.childSection || !t.childSection.collectionKey) {
							return false;
						}
						const items = state.dto && state.dto[t.childSection.collectionKey];
						return Array.isArray(items) && items.some(function (it) {
							return it && it.name === targetChildName;
						});
					}) || state.tabs.find(function (t) { return Boolean(t.childSection); }) || null;
				}
				if (matchChildTab) {
					state.activeTabId = matchChildTab.id;
				}
				const activeTab = state.tabs.find(function (t) { return t.id === state.activeTabId; });
				if (activeTab && activeTab.childSection) {
					state.selectedChildByCollection[activeTab.childSection.collectionKey] = targetChildName;
				} else if (targetColKey) {
					state.selectedChildByCollection[targetColKey] = targetChildName;
				}
			}
		}
		if (target.focusPath !== undefined) {
			state.focusedPath = target.focusPath ? String(target.focusPath) : '';
		}
	}

	// Initial section & child selection
	applyNavigationTarget({
		section: initData.initialSection,
		selectChild: initData.initialSelectChild !== undefined ? initData.initialSelectChild : initData.selectChild,
		focusPath: initData.initialFocusPath,
	});

	applyTheme(state.uiTheme);
	renderHeader();
	renderEngineBadge();
	renderValidationBanner();
	updateDirtyAndHistoryUi();
	renderWorkspace();
})();
