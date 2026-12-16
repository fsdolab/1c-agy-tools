/* eslint-env browser */
(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const initData = window.__INITIAL_DATA__ || {};
	const state = {
		schema: normalizeSchema(initData.schema),
		fsPath: initData.fsPath || '',
		title: initData.title || '',
		qbOpenMode: initData.qbOpenMode || 'modal',
		qlFunctions: Array.isArray(initData.qlFunctions) ? initData.qlFunctions : [],
		activeTabId: 'dataSets',
		selectedDataSetPath: null, // array of indices e.g. [0] or [1, 0]
		dirty: false,
		saving: false,
	};

	const tabsRoot = document.getElementById('tabs');
	const contentRoot = document.getElementById('content');
	const statusEl = document.getElementById('status');
	const saveBtn = document.getElementById('dcsSaveBtn');
	const validateBtn = document.getElementById('dcsValidateBtn');
	const errorBar = document.getElementById('dcsErrorBar');
	const pageTitleEl = document.getElementById('dcsPageTitle');

	function element(tag, cls, text) {
		const el = document.createElement(tag);
		if (cls) {
			el.className = cls;
		}
		if (text !== undefined && text !== null) {
			el.textContent = String(text);
		}
		return el;
	}

	function showModal(el) {
		if (el) {
			el.classList.remove('hidden');
		}
	}

	function hideModal(el) {
		if (el) {
			el.classList.add('hidden');
		}
	}

	function normalizeSchema(raw) {
		const s = raw && typeof raw === 'object' ? raw : {};
		return {
			format: s.format || 'edt-dcs',
			dataSources: Array.isArray(s.dataSources) ? s.dataSources : [],
			dataSets: Array.isArray(s.dataSets) ? s.dataSets : [],
			dataSetLinks: Array.isArray(s.dataSetLinks) ? s.dataSetLinks : [],
			calculatedFields: Array.isArray(s.calculatedFields) ? s.calculatedFields : [],
			totalFields: Array.isArray(s.totalFields) ? s.totalFields : [],
			parameters: Array.isArray(s.parameters) ? s.parameters : [],
			preservedSections: s.preservedSections && typeof s.preservedSections === 'object'
				? {
					templatesXml: Array.isArray(s.preservedSections.templatesXml) ? s.preservedSections.templatesXml : [],
					defaultSettingsXml: s.preservedSections.defaultSettingsXml,
				}
				: { templatesXml: [] },
			nestedSchemas: Array.isArray(s.nestedSchemas) ? s.nestedSchemas : [],
			settingsVariants: Array.isArray(s.settingsVariants) ? s.settingsVariants : [],
		};
	}

	function list(key) {
		return Array.isArray(state.schema[key]) ? state.schema[key] : [];
	}

	function templatesList() {
		return state.schema.preservedSections && Array.isArray(state.schema.preservedSections.templatesXml)
			? state.schema.preservedSections.templatesXml
			: [];
	}

	function defaultSettingsXml() {
		return state.schema.preservedSections && state.schema.preservedSections.defaultSettingsXml
			? state.schema.preservedSections.defaultSettingsXml
			: '';
	}

	function setDirty(flag) {
		const next = Boolean(flag);
		const changed = state.dirty !== next;
		state.dirty = next;
		if (statusEl) {
			statusEl.classList.toggle('save-status-dirty', state.dirty);
			if (state.dirty && !state.saving) {
				statusEl.textContent = 'Есть несохранённые изменения';
			}
		}
		if (saveBtn) {
			saveBtn.textContent = state.dirty ? 'Сохранить *' : 'Сохранить';
		}
		if (changed) {
			vscode.postMessage({ type: 'setDirtyState', dirty: state.dirty });
		}
	}

	function setStatus(text, isError) {
		if (!statusEl) {
			return;
		}
		statusEl.classList.toggle('save-status-error', Boolean(isError));
		statusEl.textContent = text || '';
	}

	function showErrorBar(kind, titleText, items) {
		if (!errorBar) {
			return;
		}
		errorBar.textContent = '';
		errorBar.classList.remove('hidden', 'is-error', 'is-warning', 'is-ok');
		if (!titleText && (!items || items.length === 0)) {
			errorBar.classList.add('hidden');
			return;
		}
		errorBar.classList.add(kind === 'error' ? 'is-error' : (kind === 'warning' ? 'is-warning' : 'is-ok'));
		if (titleText) {
			errorBar.appendChild(element('div', null, titleText));
		}
		if (Array.isArray(items) && items.length > 0) {
			const ul = element('ul', 'dcs-error-list');
			for (const msg of items) {
				ul.appendChild(element('li', null, msg));
			}
			errorBar.appendChild(ul);
		}
	}

	function clearErrorBar() {
		showErrorBar('', '', []);
	}

	function findDataSetByPath(items, pathArr) {
		if (!Array.isArray(items) || !Array.isArray(pathArr) || pathArr.length === 0) {
			return null;
		}
		const idx = pathArr[0];
		if (idx < 0 || idx >= items.length) {
			return null;
		}
		const node = items[idx];
		if (pathArr.length === 1) {
			return node;
		}
		if (node && node.kind === 'DataSetUnion' && Array.isArray(node.items)) {
			return findDataSetByPath(node.items, pathArr.slice(1));
		}
		return null;
	}

	function findPathByName(items, name, prefix) {
		if (!Array.isArray(items) || !name) {
			return null;
		}
		const target = String(name).trim().toLowerCase();
		for (let i = 0; i < items.length; i += 1) {
			const ds = items[i];
			const nextPath = (prefix || []).concat([i]);
			if ((ds.name || '').trim().toLowerCase() === target) {
				return nextPath;
			}
			if (ds.kind === 'DataSetUnion' && Array.isArray(ds.items)) {
				const nested = findPathByName(ds.items, name, nextPath);
				if (nested) {
					return nested;
				}
			}
		}
		return null;
	}

	function getSelectedDataSet() {
		if (state.selectedDataSetPath) {
			const found = findDataSetByPath(list('dataSets'), state.selectedDataSetPath);
			if (found) {
				return found;
			}
		}
		const sets = list('dataSets');
		if (sets.length > 0) {
			state.selectedDataSetPath = [0];
			return sets[0];
		}
		state.selectedDataSetPath = null;
		return null;
	}

	function collectAllDataSetNames(items, acc) {
		const out = acc || [];
		for (const ds of items || []) {
			if (ds.name) {
				out.push(ds.name);
			}
			if (ds.kind === 'DataSetUnion' && Array.isArray(ds.items)) {
				collectAllDataSetNames(ds.items, out);
			}
		}
		return out;
	}

	function createUniqueDataSetName(baseName) {
		const existing = new Set(collectAllDataSetNames(list('dataSets')).map((n) => n.toLowerCase()));
		if (!existing.has(baseName.toLowerCase())) {
			return baseName;
		}
		let i = 1;
		while (existing.has((baseName + i).toLowerCase())) {
			i += 1;
		}
		return baseName + i;
	}

	function commitOrSaveTargeted(msgPayload, autoFillDataSetName) {
		if (state.saving) {
			return;
		}
		state.saving = true;
		setStatus('Сохраняем…', false);
		if (state.dirty) {
			vscode.postMessage({
				type: 'saveSchema',
				schema: state.schema,
				autoFillDataSetName: autoFillDataSetName || undefined,
			});
		} else {
			vscode.postMessage(msgPayload);
		}
	}

	function saveFullSchema() {
		if (state.saving) {
			return;
		}
		state.saving = true;
		setStatus('Сохраняем схему…', false);
		vscode.postMessage({ type: 'saveSchema', schema: state.schema });
	}

	const qbController = window.createQueryBuilderController({
		vscode: vscode,
		element: element,
		showModal: showModal,
		hideModal: hideModal,
		isStandalone: false,
		isDcsMode: true,
		supportsBatches: true,
		qlFunctions: state.qlFunctions,
	});

	function openQueryBuilderForDataSet(ds, queryText, autoFillChecked) {
		const dsName = (ds && ds.name) || '';
		qbController.open({
			queryText: queryText || '',
			isDcsMode: true,
			showOpenInTab: true,
			qlFunctions: state.qlFunctions,
			onApply: function (data) {
				const nextQuery = (data && data.queryText) || '';
				if (ds) {
					ds.query = nextQuery;
				}
				const ta = document.getElementById('dcsQueryTextarea');
				if (ta) {
					ta.value = nextQuery;
				}
				if (state.dirty) {
					state.saving = true;
					setStatus('Применяем запрос…', false);
					vscode.postMessage({
						type: 'saveSchema',
						schema: state.schema,
						autoFillDataSetName: autoFillChecked ? dsName : undefined,
					});
				} else {
					state.saving = true;
					setStatus('Применяем запрос…', false);
					vscode.postMessage({
						type: 'setDataSetQuery',
						dataSetName: dsName,
						queryText: nextQuery,
						autoFillFields: Boolean(autoFillChecked),
					});
				}
			},
			onOpenInTab: function (transferData) {
				vscode.postMessage({
					type: 'openQueryBuilderInTab',
					dataSetName: dsName,
					queryText: (transferData && transferData.queryText) || '',
					autoFillFields: Boolean(autoFillChecked),
					isDcsMode: true,
				});
			},
		});
	}

	function kindBadgeLabel(kind) {
		if (kind === 'DataSetQuery') { return 'Запрос'; }
		if (kind === 'DataSetObject') { return 'Объект'; }
		if (kind === 'DataSetUnion') { return 'Объединение'; }
		return kind || 'Набор';
	}

	function renderDataSetTreeNodes(host, items, prefix, depth) {
		for (let i = 0; i < items.length; i += 1) {
			const ds = items[i];
			const pathArr = prefix.concat([i]);
			const isSelected = state.selectedDataSetPath
				&& state.selectedDataSetPath.length === pathArr.length
				&& state.selectedDataSetPath.every((v, idx) => v === pathArr[idx]);

			const row = element('div', 'dcs-tree-row' + (isSelected ? ' is-selected' : ''));
			row.style.paddingLeft = (8 + depth * 16) + 'px';
			row.appendChild(element('span', 'dcs-tree-name', ds.name || '(без имени)'));
			row.appendChild(element('span', 'dcs-tree-badge', kindBadgeLabel(ds.kind)));
			row.addEventListener('click', function () {
				state.selectedDataSetPath = pathArr;
				renderContent();
			});
			host.appendChild(row);

			if (ds.kind === 'DataSetUnion' && Array.isArray(ds.items) && ds.items.length > 0) {
				renderDataSetTreeNodes(host, ds.items, pathArr, depth + 1);
			}
		}
	}

	function renderDataSetFieldsTable(host, ds) {
		const headBar = element('div', 'dcs-section-bar');
		headBar.appendChild(element('div', 'section-title', 'Поля набора данных'));
		const addFieldBtn = element('button', 'data-tool-btn', '+ Поле');
		addFieldBtn.type = 'button';
		addFieldBtn.addEventListener('click', function () {
			if (!Array.isArray(ds.fields)) {
				ds.fields = [];
			}
			const base = 'Поле';
			const used = new Set(ds.fields.map((f) => (f.dataPath || '').toLowerCase()));
			let idx = ds.fields.length + 1;
			while (used.has((base + idx).toLowerCase())) {
				idx += 1;
			}
			const newField = {
				xsiType: 'DataSetFieldField',
				dataPath: base + idx,
				field: base + idx,
				title: base + idx,
			};
			ds.fields.push(newField);
			commitOrSaveTargeted({
				type: 'upsertDataSetField',
				dataSetName: ds.name,
				field: newField,
			});
			renderDataSetsTabOnlyDetail();
		});
		headBar.appendChild(addFieldBtn);
		host.appendChild(headBar);

		const fields = Array.isArray(ds.fields) ? ds.fields : [];
		if (fields.length === 0) {
			host.appendChild(element('div', 'empty', 'Полей пока нет. Добавьте вручную или заполните из запроса.'));
			return;
		}

		const wrap = element('div', 'dcs-table-wrap');
		const table = element('table', 'dcs-crud-table');
		const thead = document.createElement('thead');
		const htr = document.createElement('tr');
		for (const col of ['Путь к данным', 'Поле', 'Заголовок', 'Ограничения (П/У/Г/С)', '']) {
			htr.appendChild(element('th', null, col));
		}
		thead.appendChild(htr);
		table.appendChild(thead);

		const tbody = document.createElement('tbody');
		fields.forEach(function (fld, fIdx) {
			const tr = document.createElement('tr');

			const tdDp = document.createElement('td');
			const inpDp = element('input', 'dcs-input');
			inpDp.type = 'text';
			inpDp.value = fld.dataPath || '';
			inpDp.addEventListener('input', function () {
				fld.dataPath = inpDp.value;
				setDirty(true);
			});
			tdDp.appendChild(inpDp);

			const tdF = document.createElement('td');
			const inpF = element('input', 'dcs-input');
			inpF.type = 'text';
			inpF.value = fld.field || '';
			inpF.addEventListener('input', function () {
				fld.field = inpF.value;
				setDirty(true);
			});
			tdF.appendChild(inpF);

			const tdT = document.createElement('td');
			const inpT = element('input', 'dcs-input');
			inpT.type = 'text';
			inpT.value = fld.title || '';
			inpT.addEventListener('input', function () {
				const nextText = inpT.value;
				fld.title = nextText;
				if (fld.titleValue) {
					if (fld.titleValue.format === 'localString') {
						const baseStrings = Array.isArray(fld.titleValue.localStrings)
							? fld.titleValue.localStrings.slice()
							: [];
						let nextStrings;
						if (nextText === '') {
							nextStrings = baseStrings.filter(function (ls) {
								return String(ls.lang || '').toLowerCase() !== 'ru';
							});
						} else {
							const ruIdx = baseStrings.findIndex(function (ls) {
								return String(ls.lang || '').toLowerCase() === 'ru';
							});
							if (ruIdx >= 0) {
								nextStrings = baseStrings.map(function (ls, i) {
									return i === ruIdx ? { lang: ls.lang, content: nextText } : ls;
								});
							} else {
								nextStrings = [{ lang: 'ru', content: nextText }].concat(baseStrings);
							}
						}
						fld.titleValue = Object.assign({}, fld.titleValue, {
							text: nextText,
							localStrings: nextStrings,
						});
					} else {
						fld.titleValue = Object.assign({}, fld.titleValue, { text: nextText });
					}
				}
				setDirty(true);
			});
			tdT.appendChild(inpT);

			const tdR = document.createElement('td');
			const restrGroup = element('div', 'dcs-restr-group');
			const flags = [
				['field', 'П', 'Ограничение использования как поля'],
				['condition', 'У', 'Ограничение использования в условии'],
				['group', 'Г', 'Ограничение использования в группировке'],
				['order', 'С', 'Ограничение использования в сортировке'],
			];
			for (const pair of flags) {
				const lbl = document.createElement('label');
				lbl.title = pair[2];
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = Boolean(fld.useRestriction && fld.useRestriction[pair[0]]);
				chk.addEventListener('change', function () {
					if (!fld.useRestriction) {
						fld.useRestriction = {};
					}
					fld.useRestriction[pair[0]] = chk.checked;
					setDirty(true);
				});
				lbl.appendChild(chk);
				lbl.appendChild(element('span', null, pair[1]));
				restrGroup.appendChild(lbl);
			}
			tdR.appendChild(restrGroup);

			const tdAct = document.createElement('td');
			const delBtn = element('button', 'data-tool-btn', '×');
			delBtn.type = 'button';
			delBtn.title = 'Удалить поле';
			delBtn.addEventListener('click', function () {
				const removedPath = fld.dataPath;
				ds.fields.splice(fIdx, 1);
				commitOrSaveTargeted({
					type: 'deleteDataSetField',
					dataSetName: ds.name,
					dataPath: removedPath,
				});
				renderDataSetsTabOnlyDetail();
			});
			tdAct.appendChild(delBtn);

			tr.append(tdDp, tdF, tdT, tdR, tdAct);
			tbody.appendChild(tr);
		});
		table.appendChild(tbody);
		wrap.appendChild(table);
		host.appendChild(wrap);
	}

	function renderDataSetDetail(detailHost, ds) {
		detailHost.textContent = '';
		if (!ds) {
			detailHost.appendChild(element('div', 'empty', 'Выберите или создайте набор данных слева.'));
			return;
		}

		// Основные свойства набора
		const meta = element('div', 'dcs-meta-grid');

		const colName = element('div', 'dcs-field-col');
		colName.appendChild(element('label', null, 'Имя набора (' + kindBadgeLabel(ds.kind) + ')'));
		const nameInp = element('input', 'dcs-input');
		nameInp.type = 'text';
		nameInp.value = ds.name || '';
		nameInp.addEventListener('input', function () {
			ds.name = nameInp.value;
			setDirty(true);
		});
		colName.appendChild(nameInp);
		meta.appendChild(colName);

		if (ds.kind === 'DataSetQuery' || ds.kind === 'DataSetObject') {
			const colSrc = element('div', 'dcs-field-col');
			colSrc.appendChild(element('label', null, 'Источник данных'));
			const srcInp = element('input', 'dcs-input');
			srcInp.type = 'text';
			srcInp.value = ds.dataSource || '';
			srcInp.placeholder = 'ИсточникДанных1';
			srcInp.addEventListener('input', function () {
				ds.dataSource = srcInp.value;
				setDirty(true);
			});
			colSrc.appendChild(srcInp);
			meta.appendChild(colSrc);
		}

		if (ds.kind === 'DataSetObject') {
			const colObj = element('div', 'dcs-field-col');
			colObj.appendChild(element('label', null, 'Имя объекта'));
			const objInp = element('input', 'dcs-input');
			objInp.type = 'text';
			objInp.value = ds.objectName || '';
			objInp.placeholder = 'ТаблицаЗначений';
			objInp.addEventListener('input', function () {
				ds.objectName = objInp.value;
				setDirty(true);
			});
			colObj.appendChild(objInp);
			meta.appendChild(colObj);
		}

		detailHost.appendChild(meta);

		if (ds.kind === 'DataSetQuery') {
			const qWrap = element('div', 'dcs-section');
			const toolbar = element('div', 'dcs-query-toolbar');

			const qbBtn = element('button', 'primary-btn', 'Конструктор запроса…');
			qbBtn.type = 'button';
			qbBtn.id = 'dcsOpenQbBtn';

			const fillBtn = element('button', 'ghost-btn', 'Заполнить поля из запроса');
			fillBtn.type = 'button';
			fillBtn.id = 'dcsFillFieldsBtn';

			const autoFillLbl = element('label', 'dcs-check');
			const autoFillChk = document.createElement('input');
			autoFillChk.type = 'checkbox';
			autoFillChk.id = 'dcsAutoFillFields';
			autoFillChk.checked = ds.autoFillFields !== false;
			autoFillChk.addEventListener('change', function () {
				ds.autoFillFields = autoFillChk.checked;
				setDirty(true);
			});
			autoFillLbl.appendChild(autoFillChk);
			autoFillLbl.appendChild(element('span', null, 'Автозаполнение полей'));

			toolbar.append(qbBtn, fillBtn, autoFillLbl);
			qWrap.appendChild(toolbar);

			const queryTa = document.createElement('textarea');
			queryTa.id = 'dcsQueryTextarea';
			queryTa.className = 'dcs-query';
			queryTa.spellcheck = false;
			queryTa.value = ds.query || '';
			queryTa.addEventListener('input', function () {
				ds.query = queryTa.value;
				setDirty(true);
			});
			qWrap.appendChild(queryTa);
			if (typeof window.attachSdblHighlight === 'function') {
				window.attachSdblHighlight(queryTa, { wrapClass: 'sdbl-wrap-dcs' });
			}

			qbBtn.addEventListener('click', function () {
				ds.query = queryTa.value;
				vscode.postMessage({
					type: 'openQueryBuilder',
					dataSetName: ds.name || '',
					queryText: queryTa.value,
					autoFillFields: Boolean(autoFillChk.checked),
				});
			});

			fillBtn.addEventListener('click', function () {
				ds.query = queryTa.value;
				commitOrSaveTargeted({
					type: 'fillFieldsFromQuery',
					dataSetName: ds.name || '',
					queryText: queryTa.value,
				}, ds.name || '');
			});

			detailHost.appendChild(qWrap);
		} else if (ds.kind === 'DataSetUnion') {
			const unionInfo = element('div', 'dcs-viewer-card');
			const uHead = element('div', 'dcs-section-bar');
			uHead.appendChild(element('div', 'section-title', 'Вложенные наборы объединения (' + ((ds.items || []).length) + ')'));
			const uActions = element('div', 'dcs-tree-actions');
			const addNestedQ = element('button', 'data-tool-btn', '+ Влож. запрос');
			addNestedQ.type = 'button';
			addNestedQ.addEventListener('click', function () {
				if (!Array.isArray(ds.items)) { ds.items = []; }
				ds.items.push({
					kind: 'DataSetQuery',
					name: createUniqueDataSetName('НаборДанных'),
					fields: [],
					query: 'ВЫБРАТЬ\n\t1 КАК Поле1',
					autoFillFields: true,
				});
				commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: ds, prevName: ds.name });
				renderContent();
			});
			const addNestedO = element('button', 'data-tool-btn', '+ Влож. объект');
			addNestedO.type = 'button';
			addNestedO.addEventListener('click', function () {
				if (!Array.isArray(ds.items)) { ds.items = []; }
				ds.items.push({
					kind: 'DataSetObject',
					name: createUniqueDataSetName('НаборОбъект'),
					objectName: 'ТаблицаЗначений',
					fields: [],
				});
				commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: ds, prevName: ds.name });
				renderContent();
			});
			uActions.append(addNestedQ, addNestedO);
			uHead.appendChild(uActions);
			unionInfo.appendChild(uHead);
			detailHost.appendChild(unionInfo);
		}

		renderDataSetFieldsTable(detailHost, ds);
	}

	let currentDetailHost = null;
	function renderDataSetsTabOnlyDetail() {
		if (currentDetailHost && state.activeTabId === 'dataSets') {
			renderDataSetDetail(currentDetailHost, getSelectedDataSet());
		}
	}

	function renderDataSets(host) {
		const split = element('div', 'dcs-split');
		const leftPane = element('div', 'dcs-pane');
		const rightDetail = element('div', 'dcs-detail');
		currentDetailHost = rightDetail;

		const leftHead = element('div', 'dcs-pane-head');
		leftHead.appendChild(element('span', null, 'Наборы данных'));
		const treeActions = element('div', 'dcs-tree-actions');

		const addQueryBtn = element('button', 'data-tool-btn', '+ Запрос');
		addQueryBtn.type = 'button';
		addQueryBtn.addEventListener('click', function () {
			const newDs = {
				kind: 'DataSetQuery',
				name: createUniqueDataSetName('НаборДанных'),
				dataSource: list('dataSources')[0] ? list('dataSources')[0].name : '',
				fields: [],
				query: '',
				autoFillFields: true,
			};
			state.schema.dataSets.push(newDs);
			state.selectedDataSetPath = [state.schema.dataSets.length - 1];
			commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: newDs });
			renderTabs();
			renderContent();
		});

		const addObjBtn = element('button', 'data-tool-btn', '+ Объект');
		addObjBtn.type = 'button';
		addObjBtn.addEventListener('click', function () {
			const newDs = {
				kind: 'DataSetObject',
				name: createUniqueDataSetName('НаборОбъект'),
				dataSource: list('dataSources')[0] ? list('dataSources')[0].name : '',
				objectName: 'ТаблицаЗначений',
				fields: [],
			};
			state.schema.dataSets.push(newDs);
			state.selectedDataSetPath = [state.schema.dataSets.length - 1];
			commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: newDs });
			renderTabs();
			renderContent();
		});

		const addUnionBtn = element('button', 'data-tool-btn', '+ Объед.');
		addUnionBtn.type = 'button';
		addUnionBtn.addEventListener('click', function () {
			const newDs = {
				kind: 'DataSetUnion',
				name: createUniqueDataSetName('Объединение'),
				fields: [],
				items: [],
			};
			state.schema.dataSets.push(newDs);
			state.selectedDataSetPath = [state.schema.dataSets.length - 1];
			commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: newDs });
			renderTabs();
			renderContent();
		});

		const delDsBtn = element('button', 'data-tool-btn', '×');
		delDsBtn.type = 'button';
		delDsBtn.title = 'Удалить выбранный набор данных';
		delDsBtn.addEventListener('click', function () {
			const ds = getSelectedDataSet();
			if (!ds || !state.selectedDataSetPath) {
				return;
			}
			if (state.selectedDataSetPath.length === 1) {
				const idx = state.selectedDataSetPath[0];
				const removedName = ds.name;
				state.schema.dataSets.splice(idx, 1);
				state.selectedDataSetPath = state.schema.dataSets.length > 0 ? [Math.max(0, idx - 1)] : null;
				commitOrSaveTargeted({ type: 'deleteDataSet', name: removedName });
			} else {
				const parentPath = state.selectedDataSetPath.slice(0, -1);
				const childIdx = state.selectedDataSetPath[state.selectedDataSetPath.length - 1];
				const parentDs = findDataSetByPath(list('dataSets'), parentPath);
				if (parentDs && Array.isArray(parentDs.items)) {
					parentDs.items.splice(childIdx, 1);
					state.selectedDataSetPath = parentPath;
					commitOrSaveTargeted({ type: 'upsertDataSet', dataSet: parentDs, prevName: parentDs.name });
				}
			}
			renderTabs();
			renderContent();
		});

		treeActions.append(addQueryBtn, addObjBtn, addUnionBtn, delDsBtn);
		leftHead.appendChild(treeActions);
		leftPane.appendChild(leftHead);

		const treeBody = element('div', 'dcs-tree');
		const sets = list('dataSets');
		if (sets.length === 0) {
			treeBody.appendChild(element('div', 'empty', 'Наборов данных нет.'));
		} else {
			renderDataSetTreeNodes(treeBody, sets, [], 0);
		}
		leftPane.appendChild(treeBody);

		const sources = list('dataSources');
		if (sources.length > 0) {
			const srcBox = element('div', 'dcs-sources-box');
			srcBox.appendChild(element('div', 'section-title', 'Источники данных'));
			for (const src of sources) {
				const row = element('div', 'struct-item');
				row.appendChild(element('span', 'struct-item-name', src.name || ''));
				row.appendChild(element('span', 'struct-item-syn', src.dataSourceType || src.type || ''));
				srcBox.appendChild(row);
			}
			leftPane.appendChild(srcBox);
		}

		renderDataSetDetail(rightDetail, getSelectedDataSet());
		split.append(leftPane, rightDetail);
		host.appendChild(split);
	}

	function renderLinks(host) {
		const links = list('dataSetLinks');
		if (links.length === 0) {
			host.appendChild(element('div', 'empty', 'Связей между наборами нет.'));
		} else {
			const wrap = element('div', 'dcs-table-wrap');
			const table = element('table', 'dcs-crud-table');
			const thead = document.createElement('thead');
			const htr = document.createElement('tr');
			for (const col of ['Источник', 'Приёмник', 'Выражение источника', 'Выражение приёмника', 'Параметр', 'Список', 'Обяз.', '']) {
				htr.appendChild(element('th', null, col));
			}
			thead.appendChild(htr);
			table.appendChild(thead);

			const tbody = document.createElement('tbody');
			links.forEach(function (link, idx) {
				const tr = document.createElement('tr');
				const mkInp = function (key) {
					const td = document.createElement('td');
					const inp = element('input', 'dcs-input');
					inp.type = 'text';
					inp.value = link[key] || '';
					inp.addEventListener('input', function () {
						link[key] = inp.value;
						setDirty(true);
					});
					td.appendChild(inp);
					return td;
				};
				const mkChk = function (key) {
					const td = document.createElement('td');
					const chk = document.createElement('input');
					chk.type = 'checkbox';
					chk.checked = Boolean(link[key]);
					chk.addEventListener('change', function () {
						link[key] = chk.checked;
						setDirty(true);
					});
					td.appendChild(chk);
					return td;
				};
				const tdDel = document.createElement('td');
				const del = element('button', 'data-tool-btn', '×');
				del.type = 'button';
				del.addEventListener('click', function () {
					state.schema.dataSetLinks.splice(idx, 1);
					commitOrSaveTargeted({ type: 'deleteLink', index: idx });
					renderTabs();
					renderContent();
				});
				tdDel.appendChild(del);

				tr.append(
					mkInp('sourceDataSet'),
					mkInp('destinationDataSet'),
					mkInp('sourceExpression'),
					mkInp('destinationExpression'),
					mkInp('parameter'),
					mkChk('parameterListAllowed'),
					mkChk('required'),
					tdDel
				);
				tbody.appendChild(tr);
			});
			table.appendChild(tbody);
			wrap.appendChild(table);
			host.appendChild(wrap);
		}

		const card = element('div', 'dcs-add-card');
		card.appendChild(element('div', 'section-title', 'Добавить связь наборов'));
		const grid = element('div', 'dcs-add-grid');
		const inputs = {};
		const dsNames = collectAllDataSetNames(list('dataSets'));
		for (const pair of [
			['sourceDataSet', 'Набор-источник', dsNames[0] || ''],
			['destinationDataSet', 'Набор-приёмник', dsNames[1] || dsNames[0] || ''],
			['sourceExpression', 'Выражение источника', ''],
			['destinationExpression', 'Выражение приёмника', ''],
			['parameter', 'Параметр (опц.)', ''],
		]) {
			const col = element('div', 'dcs-field-col');
			col.appendChild(element('label', null, pair[1]));
			const inp = element('input', 'dcs-input');
			inp.type = 'text';
			inp.value = pair[2];
			inputs[pair[0]] = inp;
			col.appendChild(inp);
			grid.appendChild(col);
		}
		card.appendChild(grid);
		const actions = element('div', 'dcs-actions');
		const addBtn = element('button', 'primary-btn', 'Добавить связь');
		addBtn.type = 'button';
		addBtn.addEventListener('click', function () {
			const nextLink = {
				sourceDataSet: inputs.sourceDataSet.value.trim(),
				destinationDataSet: inputs.destinationDataSet.value.trim(),
				sourceExpression: inputs.sourceExpression.value.trim(),
				destinationExpression: inputs.destinationExpression.value.trim(),
			};
			if (inputs.parameter.value.trim()) {
				nextLink.parameter = inputs.parameter.value.trim();
			}
			if (!nextLink.sourceDataSet || !nextLink.destinationDataSet || !nextLink.sourceExpression || !nextLink.destinationExpression) {
				setStatus('Заполните источник, приёмник и оба выражения связи.', true);
				return;
			}
			state.schema.dataSetLinks.push(nextLink);
			commitOrSaveTargeted({ type: 'upsertLink', link: nextLink });
			renderTabs();
			renderContent();
		});
		actions.appendChild(addBtn);
		card.appendChild(actions);
		host.appendChild(card);
	}

	function renderCalculated(host) {
		const fields = list('calculatedFields');
		if (fields.length === 0) {
			host.appendChild(element('div', 'empty', 'Вычисляемых полей нет.'));
		} else {
			const wrap = element('div', 'dcs-table-wrap');
			const table = element('table', 'dcs-crud-table');
			const thead = document.createElement('thead');
			const htr = document.createElement('tr');
			for (const col of ['Путь к данным', 'Выражение', 'Заголовок', 'Выражение представления', '']) {
				htr.appendChild(element('th', null, col));
			}
			thead.appendChild(htr);
			table.appendChild(thead);

			const tbody = document.createElement('tbody');
			fields.forEach(function (cf, idx) {
				const tr = document.createElement('tr');
				const mkInp = function (key) {
					const td = document.createElement('td');
					const inp = element('input', 'dcs-input');
					inp.type = 'text';
					inp.value = cf[key] || '';
					inp.addEventListener('input', function () {
						cf[key] = inp.value;
						setDirty(true);
					});
					td.appendChild(inp);
					return td;
				};
				const tdDel = document.createElement('td');
				const del = element('button', 'data-tool-btn', '×');
				del.type = 'button';
				del.addEventListener('click', function () {
					const dp = cf.dataPath;
					state.schema.calculatedFields.splice(idx, 1);
					commitOrSaveTargeted({ type: 'deleteCalculatedField', dataPath: dp });
					renderTabs();
					renderContent();
				});
				tdDel.appendChild(del);
				tr.append(mkInp('dataPath'), mkInp('expression'), mkInp('title'), mkInp('presentationExpression'), tdDel);
				tbody.appendChild(tr);
			});
			table.appendChild(tbody);
			wrap.appendChild(table);
			host.appendChild(wrap);
		}

		const card = element('div', 'dcs-add-card');
		card.appendChild(element('div', 'section-title', 'Добавить вычисляемое поле'));
		const grid = element('div', 'dcs-add-grid');
		const inputs = {};
		for (const pair of [
			['dataPath', 'Путь к данным'],
			['expression', 'Выражение'],
			['title', 'Заголовок'],
		]) {
			const col = element('div', 'dcs-field-col');
			col.appendChild(element('label', null, pair[1]));
			const inp = element('input', 'dcs-input');
			inp.type = 'text';
			inputs[pair[0]] = inp;
			col.appendChild(inp);
			grid.appendChild(col);
		}
		card.appendChild(grid);
		const actions = element('div', 'dcs-actions');
		const addBtn = element('button', 'primary-btn', 'Добавить поле');
		addBtn.type = 'button';
		addBtn.addEventListener('click', function () {
			const dp = inputs.dataPath.value.trim();
			const expr = inputs.expression.value.trim();
			if (!dp || !expr) {
				setStatus('Заполните путь к данным и выражение.', true);
				return;
			}
			const cf = {
				dataPath: dp,
				expression: expr,
				title: inputs.title.value.trim() || undefined,
			};
			state.schema.calculatedFields.push(cf);
			commitOrSaveTargeted({ type: 'upsertCalculatedField', field: cf });
			renderTabs();
			renderContent();
		});
		actions.appendChild(addBtn);
		card.appendChild(actions);
		host.appendChild(card);
	}

	function renderResources(host) {
		const totals = list('totalFields');
		if (totals.length === 0) {
			host.appendChild(element('div', 'empty', 'Ресурсов (итоговых полей) нет.'));
		} else {
			const wrap = element('div', 'dcs-table-wrap');
			const table = element('table', 'dcs-crud-table');
			const thead = document.createElement('thead');
			const htr = document.createElement('tr');
			for (const col of ['Путь к данным', 'Выражение итога', 'Группы (через запятую)', '']) {
				htr.appendChild(element('th', null, col));
			}
			thead.appendChild(htr);
			table.appendChild(thead);

			const tbody = document.createElement('tbody');
			totals.forEach(function (tf, idx) {
				const tr = document.createElement('tr');

				const tdDp = document.createElement('td');
				const inpDp = element('input', 'dcs-input');
				inpDp.type = 'text';
				inpDp.value = tf.dataPath || '';
				inpDp.addEventListener('input', function () {
					tf.dataPath = inpDp.value;
					setDirty(true);
				});
				tdDp.appendChild(inpDp);

				const tdExpr = document.createElement('td');
				const inpExpr = element('input', 'dcs-input');
				inpExpr.type = 'text';
				inpExpr.value = tf.expression || '';
				inpExpr.addEventListener('input', function () {
					tf.expression = inpExpr.value;
					setDirty(true);
				});
				tdExpr.appendChild(inpExpr);

				const tdGrp = document.createElement('td');
				const inpGrp = element('input', 'dcs-input');
				inpGrp.type = 'text';
				inpGrp.value = Array.isArray(tf.groups) ? tf.groups.join(', ') : '';
				inpGrp.addEventListener('input', function () {
					tf.groups = inpGrp.value.split(',').map((s) => s.trim()).filter(Boolean);
					setDirty(true);
				});
				tdGrp.appendChild(inpGrp);

				const tdDel = document.createElement('td');
				const del = element('button', 'data-tool-btn', '×');
				del.type = 'button';
				del.addEventListener('click', function () {
					state.schema.totalFields.splice(idx, 1);
					commitOrSaveTargeted({ type: 'deleteTotalField', index: idx });
					renderTabs();
					renderContent();
				});
				tdDel.appendChild(del);

				tr.append(tdDp, tdExpr, tdGrp, tdDel);
				tbody.appendChild(tr);
			});
			table.appendChild(tbody);
			wrap.appendChild(table);
			host.appendChild(wrap);
		}

		const card = element('div', 'dcs-add-card');
		card.appendChild(element('div', 'section-title', 'Добавить ресурс'));
		const grid = element('div', 'dcs-add-grid');
		const inputs = {};
		for (const pair of [
			['dataPath', 'Путь к данным', ''],
			['expression', 'Выражение', 'Сумма()'],
			['groups', 'Группы (опц.)', ''],
		]) {
			const col = element('div', 'dcs-field-col');
			col.appendChild(element('label', null, pair[1]));
			const inp = element('input', 'dcs-input');
			inp.type = 'text';
			inp.placeholder = pair[2];
			inputs[pair[0]] = inp;
			col.appendChild(inp);
			grid.appendChild(col);
		}
		card.appendChild(grid);
		const actions = element('div', 'dcs-actions');
		const addBtn = element('button', 'primary-btn', 'Добавить ресурс');
		addBtn.type = 'button';
		addBtn.addEventListener('click', function () {
			const dp = inputs.dataPath.value.trim();
			const expr = inputs.expression.value.trim();
			if (!dp || !expr) {
				setStatus('Заполните путь к данным и выражение ресурса.', true);
				return;
			}
			const tf = {
				dataPath: dp,
				expression: expr,
				groups: inputs.groups.value.split(',').map((s) => s.trim()).filter(Boolean),
			};
			state.schema.totalFields.push(tf);
			commitOrSaveTargeted({ type: 'upsertTotalField', totalField: tf });
			renderTabs();
			renderContent();
		});
		actions.appendChild(addBtn);
		card.appendChild(actions);
		host.appendChild(card);
	}

	function renderParameters(host) {
		const params = list('parameters');
		if (params.length === 0) {
			host.appendChild(element('div', 'empty', 'Параметров нет.'));
		} else {
			const wrap = element('div', 'dcs-table-wrap');
			const table = element('table', 'dcs-crud-table');
			const thead = document.createElement('thead');
			const htr = document.createElement('tr');
			for (const col of ['Имя', 'Заголовок', 'Тип значения', 'Значение', 'Выражение', 'Ограничение', 'Использование', '']) {
				htr.appendChild(element('th', null, col));
			}
			thead.appendChild(htr);
			table.appendChild(thead);

			const tbody = document.createElement('tbody');
			params.forEach(function (p, idx) {
				const tr = document.createElement('tr');

				const tdName = document.createElement('td');
				const inpName = element('input', 'dcs-input');
				inpName.type = 'text';
				inpName.value = p.name || '';
				inpName.addEventListener('input', function () {
					p.name = inpName.value;
					setDirty(true);
				});
				tdName.appendChild(inpName);

				const tdTitle = document.createElement('td');
				const inpTitle = element('input', 'dcs-input');
				inpTitle.type = 'text';
				inpTitle.value = p.title || '';
				inpTitle.addEventListener('input', function () {
					p.title = inpTitle.value;
					setDirty(true);
				});
				tdTitle.appendChild(inpTitle);

				const tdType = document.createElement('td');
				const inpType = element('input', 'dcs-input');
				inpType.type = 'text';
				inpType.value = Array.isArray(p.valueType) ? p.valueType.join(', ') : '';
				inpType.addEventListener('input', function () {
					p.valueType = inpType.value.split(',').map((s) => s.trim()).filter(Boolean);
					setDirty(true);
				});
				tdType.appendChild(inpType);

				const tdVal = document.createElement('td');
				const inpVal = element('input', 'dcs-input');
				inpVal.type = 'text';
				inpVal.value = Array.isArray(p.values) ? p.values.join(', ') : '';
				inpVal.addEventListener('input', function () {
					const vals = inpVal.value.split(',').map((s) => s.trim()).filter(Boolean);
					p.values = vals.length > 0 ? vals : undefined;
					setDirty(true);
				});
				tdVal.appendChild(inpVal);

				const tdExpr = document.createElement('td');
				const inpExpr = element('input', 'dcs-input');
				inpExpr.type = 'text';
				inpExpr.value = p.expression || '';
				inpExpr.addEventListener('input', function () {
					p.expression = inpExpr.value || undefined;
					setDirty(true);
				});
				tdExpr.appendChild(inpExpr);

				const tdRestr = document.createElement('td');
				const chkRestr = document.createElement('input');
				chkRestr.type = 'checkbox';
				chkRestr.checked = Boolean(p.useRestriction);
				chkRestr.addEventListener('change', function () {
					p.useRestriction = chkRestr.checked;
					setDirty(true);
				});
				tdRestr.appendChild(chkRestr);

				const tdUse = document.createElement('td');
				const selUse = element('select', 'dcs-select');
				for (const pair of [['', '(по ум.)'], ['Auto', 'Авто'], ['Always', 'Всегда'], ['Never', 'Никогда']]) {
					const opt = document.createElement('option');
					opt.value = pair[0];
					opt.textContent = pair[1];
					if ((p.use || '') === pair[0]) {
						opt.selected = true;
					}
					selUse.appendChild(opt);
				}
				selUse.addEventListener('change', function () {
					p.use = selUse.value || undefined;
					setDirty(true);
				});
				tdUse.appendChild(selUse);

				const tdDel = document.createElement('td');
				const del = element('button', 'data-tool-btn', '×');
				del.type = 'button';
				del.addEventListener('click', function () {
					const pName = p.name;
					state.schema.parameters.splice(idx, 1);
					commitOrSaveTargeted({ type: 'deleteParameter', name: pName });
					renderTabs();
					renderContent();
				});
				tdDel.appendChild(del);

				tr.append(tdName, tdTitle, tdType, tdVal, tdExpr, tdRestr, tdUse, tdDel);
				tbody.appendChild(tr);
			});
			table.appendChild(tbody);
			wrap.appendChild(table);
			host.appendChild(wrap);
		}

		const card = element('div', 'dcs-add-card');
		card.appendChild(element('div', 'section-title', 'Добавить параметр'));
		const grid = element('div', 'dcs-add-grid');
		const inputs = {};
		for (const pair of [
			['name', 'Имя параметра', ''],
			['title', 'Заголовок', ''],
			['valueType', 'Тип (напр. xs:string)', 'xs:string'],
			['values', 'Значение (опц.)', ''],
			['expression', 'Выражение (опц.)', ''],
		]) {
			const col = element('div', 'dcs-field-col');
			col.appendChild(element('label', null, pair[1]));
			const inp = element('input', 'dcs-input');
			inp.type = 'text';
			inp.placeholder = pair[2];
			inputs[pair[0]] = inp;
			col.appendChild(inp);
			grid.appendChild(col);
		}
		card.appendChild(grid);
		const actions = element('div', 'dcs-actions');
		const addBtn = element('button', 'primary-btn', 'Добавить параметр');
		addBtn.type = 'button';
		addBtn.addEventListener('click', function () {
			const name = inputs.name.value.trim();
			if (!name) {
				setStatus('Укажите имя параметра.', true);
				return;
			}
			const types = inputs.valueType.value.split(',').map((s) => s.trim()).filter(Boolean);
			const vals = inputs.values.value.split(',').map((s) => s.trim()).filter(Boolean);
			const param = {
				name: name,
				title: inputs.title.value.trim() || name,
				valueType: types.length > 0 ? types : undefined,
				values: vals.length > 0 ? vals : undefined,
				expression: inputs.expression.value.trim() || undefined,
				useRestriction: false,
			};
			state.schema.parameters.push(param);
			commitOrSaveTargeted({ type: 'upsertParameter', parameter: param });
			renderTabs();
			renderContent();
		});
		actions.appendChild(addBtn);
		card.appendChild(actions);
		host.appendChild(card);
	}

	function extractXmlTagSnippetLabel(xmlStr, idx) {
		const tagMatch = /^<\s*([^\s>/]+)/.exec(String(xmlStr || '').trim());
		const tag = tagMatch ? tagMatch[1] : 'template';
		const nameMatch = /<name>([^<]+)<\/name>/.exec(xmlStr);
		const fieldMatch = /<field>([^<]+)<\/field>/.exec(xmlStr);
		const suffix = nameMatch ? nameMatch[1] : (fieldMatch ? fieldMatch[1] : '#' + (idx + 1));
		return `${tag}: ${suffix}`;
	}

	function renderTemplates(host) {
		const templates = templatesList();
		if (templates.length === 0) {
			host.appendChild(element('div', 'empty', 'Макетов СКД нет.'));
			return;
		}
		const container = element('div', 'dcs-viewer-list');
		templates.forEach(function (rawXml, idx) {
			const card = element('div', 'dcs-viewer-card');
			const head = element('div', 'dcs-viewer-head');
			head.appendChild(element('span', null, extractXmlTagSnippetLabel(rawXml, idx)));
			card.appendChild(head);
			const details = document.createElement('details');
			details.appendChild(element('summary', null, 'XML макета (только чтение)'));
			details.appendChild(element('pre', 'code dcs-viewer-xml', rawXml));
			card.appendChild(details);
			container.appendChild(card);
		});
		host.appendChild(container);
	}

	function renderNested(host) {
		const nested = list('nestedSchemas');
		if (nested.length === 0) {
			host.appendChild(element('div', 'empty', 'Вложенных схем нет.'));
			return;
		}
		const container = element('div', 'dcs-viewer-list');
		nested.forEach(function (item) {
			const card = element('div', 'dcs-viewer-card');
			const head = element('div', 'dcs-viewer-head');
			head.appendChild(element('span', null, item.name || '(без имени)'));
			const inner = item.schema || {};
			const summary = [
				'Наборов: ' + (Array.isArray(inner.dataSets) ? inner.dataSets.length : 0),
				'Параметров: ' + (Array.isArray(inner.parameters) ? inner.parameters.length : 0),
			].join(' • ');
			head.appendChild(element('span', 'struct-item-syn', summary));
			card.appendChild(head);
			if (Array.isArray(inner.dataSets) && inner.dataSets.length > 0) {
				for (const ds of inner.dataSets) {
					const row = element('div', 'struct-item');
					row.appendChild(element('span', 'struct-item-name', ds.name || ''));
					row.appendChild(element('span', 'struct-item-syn', kindBadgeLabel(ds.kind)));
					card.appendChild(row);
				}
			}
			container.appendChild(card);
		});
		host.appendChild(container);
	}

	function renderVariants(host) {
		const defXml = defaultSettingsXml();
		const variants = list('settingsVariants');
		if (!defXml && variants.length === 0) {
			host.appendChild(element('div', 'empty', 'Настроек и вариантов настроек нет.'));
			return;
		}
		const container = element('div', 'dcs-viewer-list');
		if (defXml) {
			const card = element('div', 'dcs-viewer-card');
			card.appendChild(element('div', 'dcs-viewer-head', 'Настройки по умолчанию (<defaultSettings>)'));
			const details = document.createElement('details');
			details.appendChild(element('summary', null, 'XML настроек по умолчанию'));
			details.appendChild(element('pre', 'code dcs-viewer-xml', defXml));
			card.appendChild(details);
			container.appendChild(card);
		}
		for (const item of variants) {
			const card = element('div', 'dcs-viewer-card');
			const head = element('div', 'dcs-viewer-head');
			head.appendChild(element('span', null, item.name || '(без имени)'));
			if (item.presentation) {
				head.appendChild(element('span', 'struct-item-syn', item.presentation));
			}
			card.appendChild(head);
			if (item.rawXml) {
				const details = document.createElement('details');
				details.appendChild(element('summary', null, 'XML варианта настроек'));
				details.appendChild(element('pre', 'code dcs-viewer-xml', item.rawXml));
				card.appendChild(details);
			}
			container.appendChild(card);
		}
		host.appendChild(container);
	}

	const TABS = [
		{ id: 'dataSets', title: 'Наборы данных', count: () => list('dataSets').length, render: renderDataSets, always: true },
		{ id: 'links', title: 'Связи наборов', count: () => list('dataSetLinks').length, render: renderLinks, always: true },
		{ id: 'calculated', title: 'Вычисляемые поля', count: () => list('calculatedFields').length, render: renderCalculated, always: true },
		{ id: 'resources', title: 'Ресурсы', count: () => list('totalFields').length, render: renderResources, always: true },
		{ id: 'parameters', title: 'Параметры', count: () => list('parameters').length, render: renderParameters, always: true },
		{ id: 'templates', title: 'Макеты', count: () => templatesList().length, render: renderTemplates },
		{ id: 'nested', title: 'Вложенные схемы', count: () => list('nestedSchemas').length, render: renderNested },
		{ id: 'variants', title: 'Настройки / Варианты', count: () => list('settingsVariants').length + (defaultSettingsXml() ? 1 : 0), render: renderVariants },
	];

	function visibleTabs() {
		return TABS.filter((tab) => tab.always === true || tab.count() > 0);
	}

	function renderTabs() {
		const tabs = visibleTabs();
		if (!tabs.some((tab) => tab.id === state.activeTabId)) {
			state.activeTabId = tabs[0] ? tabs[0].id : 'dataSets';
		}
		tabsRoot.textContent = '';
		for (const tab of tabs) {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'tab' + (tab.id === state.activeTabId ? ' active' : '');
			const cnt = tab.count();
			button.textContent = cnt > 0 ? tab.title + ' (' + cnt + ')' : tab.title;
			button.addEventListener('click', function () {
				state.activeTabId = tab.id;
				renderTabs();
				renderContent();
			});
			tabsRoot.appendChild(button);
		}
	}

	function renderContent() {
		currentDetailHost = null;
		contentRoot.textContent = '';
		const tab = visibleTabs().find((candidate) => candidate.id === state.activeTabId);
		if (!tab) {
			contentRoot.appendChild(element('div', 'empty', 'Схема пуста.'));
			return;
		}
		tab.render(contentRoot);
	}

	if (saveBtn) {
		saveBtn.addEventListener('click', saveFullSchema);
	}
	if (validateBtn) {
		validateBtn.addEventListener('click', function () {
			setStatus('Проверяем схему…', false);
			vscode.postMessage({ type: 'validateSchema', schema: state.schema });
		});
	}

	document.addEventListener('keydown', function (ev) {
		const qbModal = document.getElementById('queryBuilderModal');
		const qbOpen = qbModal && !qbModal.classList.contains('hidden');
		if (qbOpen) {
			return;
		}
		if ((ev.ctrlKey || ev.metaKey) && (ev.key === 's' || ev.key === 'S' || ev.key === 'ы' || ev.key === 'Ы')) {
			ev.preventDefault();
			saveFullSchema();
		}
	});

	function applyAgyTheme(uiTheme) {
		const t = uiTheme || initData.uiTheme || {};
		document.body.dataset.agyStyle = t.visualStyle === 'classic' ? 'classic' : 'agy-studio';
		document.body.dataset.agyAccent = t.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
		if (t.colorThemeKind) {
			document.body.dataset.agyColorKind = t.colorThemeKind;
		} else {
			delete document.body.dataset.agyColorKind;
		}
	}

	function renderEngineBadge() {
		const meta = initData.engineMeta || { isNative: true, badgeText: '⚡ Native DCS · Без JRE', jreText: 'Не требуется', details: [] };
		const badgeBtn = document.getElementById('engineBadge');
		const popover = document.getElementById('enginePopover');
		if (badgeBtn) {
			badgeBtn.textContent = meta.badgeText || '⚡ Native DCS';
			badgeBtn.classList.toggle('is-native', Boolean(meta.isNative));
		}
		if (popover) {
			popover.textContent = '';
			const title = element('div', 'agy-engine-popover-title');
			title.append(element('span', null, 'Нативный редактор СКД 1C-AGY Studio'));
			title.append(element('span', 'agy-pill is-accent', 'Без JVM'));
			popover.append(title);
			const addRow = (k, v) => {
				const row = element('div', 'agy-engine-popover-row');
				row.append(element('span', 'agy-engine-popover-key', k));
				row.append(element('span', 'agy-engine-popover-val', v));
				popover.append(row);
			};
			addRow('Движок', 'Native TypeScript DCS Parser');
			addRow('Java / JRE', meta.jreText || 'Не требуется');
			addRow('Время чтения', typeof meta.parseMs === 'number' ? (meta.parseMs < 1 ? '<1 мс' : meta.parseMs.toFixed(1) + ' мс') : '—');
			if (Array.isArray(meta.details) && meta.details.length > 0) {
				const ul = element('ul', 'agy-engine-popover-list');
				for (const d of meta.details) {
					ul.append(element('li', null, String(d)));
				}
				popover.append(ul);
			}
		}
	}

	const engineBadgeBtn = document.getElementById('engineBadge');
	const enginePopoverEl = document.getElementById('enginePopover');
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
	applyAgyTheme(initData.uiTheme);
	renderEngineBadge();

	window.addEventListener('message', function (event) {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			applyAgyTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'init') {
			if (msg.schema) {
				const prevSel = getSelectedDataSet();
				const prevSelName = prevSel ? prevSel.name : null;
				state.schema = normalizeSchema(msg.schema);
				if (prevSelName) {
					state.selectedDataSetPath = findPathByName(list('dataSets'), prevSelName, []) || [0];
				}
			}
			if (msg.fsPath) { state.fsPath = msg.fsPath; }
			if (msg.title) {
				state.title = msg.title;
				if (pageTitleEl) { pageTitleEl.textContent = msg.title; }
			}
			if (msg.qbOpenMode) { state.qbOpenMode = msg.qbOpenMode; }
			if (Array.isArray(msg.qlFunctions)) {
				state.qlFunctions = msg.qlFunctions;
				qbController.setQlFunctions(msg.qlFunctions);
			}
			renderTabs();
			renderContent();
			return;
		}
		if (msg.type === 'saved') {
			state.saving = false;
			if (msg.ok) {
				const prevSel = getSelectedDataSet();
				const prevSelName = prevSel ? prevSel.name : null;
				if (msg.schema) {
					state.schema = normalizeSchema(msg.schema);
					if (prevSelName) {
						state.selectedDataSetPath = findPathByName(list('dataSets'), prevSelName, []) || [0];
					}
				}
				setDirty(false);
				setStatus('Сохранено', false);
				if (msg.validation && (!msg.validation.ok || (msg.validation.warnings && msg.validation.warnings.length > 0))) {
					const allNotes = [].concat(msg.validation.errors || [], msg.validation.warnings || []);
					showErrorBar(msg.validation.ok ? 'warning' : 'error', msg.validation.ok ? 'Сохранено с предупреждениями:' : 'Сохранено с замечаниями:', allNotes);
				} else {
					clearErrorBar();
				}
				renderTabs();
				renderContent();
			} else {
				const errText = String(msg.error || 'Ошибка сохранения');
				setStatus(errText, true);
				showErrorBar('error', 'Ошибка сохранения:', [errText]);
			}
			return;
		}
		if (msg.type === 'validationResult') {
			const errors = Array.isArray(msg.errors) ? msg.errors : [];
			const warnings = Array.isArray(msg.warnings) ? msg.warnings : [];
			if (msg.ok && warnings.length === 0) {
				setStatus('Проверка пройдена без ошибок', false);
				showErrorBar('ok', 'Схема компоновки данных корректна.', []);
			} else if (msg.ok) {
				setStatus('Проверка пройдена с предупреждениями (' + warnings.length + ')', false);
				showErrorBar('warning', 'Предупреждения проверки:', warnings);
			} else {
				setStatus('Обнаружены ошибки (' + errors.length + ')', true);
				showErrorBar('error', 'Ошибки проверки схемы:', errors.concat(warnings));
			}
			return;
		}
		if (msg.type === 'openQueryBuilderModal') {
			const targetPath = findPathByName(list('dataSets'), msg.dataSetName, []);
			if (targetPath) {
				state.selectedDataSetPath = targetPath;
			}
			const ds = getSelectedDataSet();
			const autoFillChk = document.getElementById('dcsAutoFillFields');
			openQueryBuilderForDataSet(ds, msg.queryText || (ds ? ds.query : ''), autoFillChk ? autoFillChk.checked : true);
			return;
		}
		if (msg.type === 'qbApplyToDataSet') {
			let targetPath = findPathByName(list('dataSets'), msg.dataSetName, []);
			let ds = targetPath ? findDataSetByPath(list('dataSets'), targetPath) : null;
			if (!ds || ds.kind !== 'DataSetQuery') {
				const activeDs = getSelectedDataSet();
				if (activeDs && activeDs.kind === 'DataSetQuery') {
					ds = activeDs;
					targetPath = state.selectedDataSetPath;
				} else {
					const firstQueryPath = (function findFirstQuery(items, prefix) {
						for (let i = 0; i < items.length; i += 1) {
							const item = items[i];
							const p = prefix.concat([i]);
							if (item.kind === 'DataSetQuery') {
								return p;
							}
							if (item.kind === 'DataSetUnion' && Array.isArray(item.items)) {
								const nested = findFirstQuery(item.items, p);
								if (nested) {
									return nested;
								}
							}
						}
						return null;
					})(list('dataSets'), []);
					if (firstQueryPath) {
						targetPath = firstQueryPath;
						ds = findDataSetByPath(list('dataSets'), firstQueryPath);
					}
				}
			}
			if (targetPath) {
				state.selectedDataSetPath = targetPath;
			}
			if (ds && typeof msg.queryText === 'string') {
				ds.query = msg.queryText;
				if (msg.autoFillFields) {
					if (!Array.isArray(ds.fields)) {
						ds.fields = [];
					}
					const selectedFields = Array.isArray(msg.selectedFields) ? msg.selectedFields : [];
					for (const sf of selectedFields) {
						const dp = String(sf.dataPath || '').trim();
						if (!dp) { continue; }
						const exists = ds.fields.some(function (f) {
							return String(f.dataPath || '').trim().toLowerCase() === dp.toLowerCase();
						});
						if (!exists) {
							ds.fields.push({
								xsiType: 'DataSetFieldField',
								dataPath: dp,
								field: sf.field || dp,
								...(sf.title ? { title: sf.title } : {}),
							});
						}
					}
					const extractedParams = Array.isArray(msg.extractedParams) ? msg.extractedParams : [];
					for (const pName of extractedParams) {
						const trimmed = String(pName || '').trim();
						if (!trimmed) { continue; }
						const exists = state.schema.parameters.some(function (p) {
							return String(p.name || '').trim().toLowerCase() === trimmed.toLowerCase();
						});
						if (!exists) {
							state.schema.parameters.push({
								name: trimmed,
								title: trimmed,
								useRestriction: false,
							});
						}
					}
				}
			}
			if (msg.persisted && !state.dirty) {
				setDirty(false);
				setStatus('Запрос применён и сохранён', false);
			} else {
				setDirty(true);
				setStatus('Запрос применён в черновик (Ctrl+S для сохранения)', false);
			}
			clearErrorBar();
			renderTabs();
			renderContent();
			return;
		}
		if (msg.type === 'queryDbCatalogLoaded') {
			qbController.setDbCatalog(msg.catalog || []);
		} else if (msg.type === 'queryDbTableFieldsLoaded') {
			qbController.setTableFields(msg.queryTable, msg.fields || []);
		} else if (msg.type === 'queryBatchesParsed' && Array.isArray(msg.batches)) {
			qbController.applyParsedBatches(msg.batches, msg.extractedParams || []);
		} else if (msg.type === 'queryAstParsed' && msg.queryModel) {
			qbController.applyParsedModel(msg.queryModel);
		} else if (msg.type === 'queryTextBuiltFromAst') {
			qbController.handleBuiltQuery(msg);
		}
	});

	renderTabs();
	renderContent();
	vscode.postMessage({ type: 'ready' });
})();
