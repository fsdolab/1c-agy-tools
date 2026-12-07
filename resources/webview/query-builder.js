/* eslint-env browser */
(function () {
	'use strict';

	/**
	 * Общий контроллер Конструктора запросов (6 вкладок + предпросмотр/правка текста + опции обработки результата).
	 * Используется как в модальном окне `form-viewer.html`, так и в standalone-панели `query-builder.html`.
	 */
	window.createQueryBuilderController = function createQueryBuilderController(deps) {
		const vscode = deps.vscode;
		const element = deps.element;
		const showModal = deps.showModal || function () {};
		const hideModal = deps.hideModal || function () {};
		const isStandalone = Boolean(deps.isStandalone);

		const modal = document.getElementById('queryBuilderModal');
		const closeBtn = document.getElementById('qbCloseBtn');
		const cancelBtn = document.getElementById('qbCancelBtn');
		const okBtn = document.getElementById('qbOkBtn');
		const previewToggleBtn = document.getElementById('qbPreviewToggleBtn');
		const previewWrap = document.getElementById('qbPreviewWrap');
		const previewText = document.getElementById('qbPreviewText');
		const syncFromTextBtn = document.getElementById('qbSyncFromTextBtn');
		const resultOptionsBox = document.getElementById('qbResultOptionsBox');
		const resultKindSelect = document.getElementById('qbResultKind');
		const queryVarInput = document.getElementById('qbQueryVarName');
		const tabsWrap = document.getElementById('qbTabs');
		const tabPanels = {
			tables: document.getElementById('qbTabTables'),
			links: document.getElementById('qbTabLinks'),
			group: document.getElementById('qbTabGroup'),
			conditions: document.getElementById('qbTabConditions'),
			extra: document.getElementById('qbTabExtra'),
			order: document.getElementById('qbTabOrder'),
		};

		const dbSearch = document.getElementById('qbDbSearch');
		const dbTreeHost = document.getElementById('qbDbTree');
		const addTableBtn = document.getElementById('qbAddTableBtn');
		const removeTableBtn = document.getElementById('qbRemoveTableBtn');
		const clearTablesBtn = document.getElementById('qbClearTablesBtn');
		const editAliasBtn = document.getElementById('qbEditAliasBtn');
		const tableParamsBtn = document.getElementById('qbTableParamsBtn');
		const selectedTablesHost = document.getElementById('qbSelectedTables');
		const addFieldBtn = document.getElementById('qbAddFieldBtn');
		const addAllFieldsBtn = document.getElementById('qbAddAllFieldsBtn');
		const removeFieldBtn = document.getElementById('qbRemoveFieldBtn');
		const clearFieldsBtn = document.getElementById('qbClearFieldsBtn');
		const addCustomFieldBtn = document.getElementById('qbAddCustomFieldBtn');
		const editFieldBtn = document.getElementById('qbEditFieldBtn');
		const fieldUpBtn = document.getElementById('qbFieldUpBtn');
		const fieldDownBtn = document.getElementById('qbFieldDownBtn');
		const delFieldBtn = document.getElementById('qbDelFieldBtn');
		const selectedFieldsHost = document.getElementById('qbSelectedFields');
		const vparamsBox = document.getElementById('qbVirtualParamsBox');

		const linkAddBtn = document.getElementById('qbLinkAddBtn');
		const linksBody = document.getElementById('qbLinksBody');
		const groupFieldsList = document.getElementById('qbGroupFieldsList');
		const aggFieldsList = document.getElementById('qbAggFieldsList');
		const condAddBtn = document.getElementById('qbCondAddBtn');
		const condBody = document.getElementById('qbCondBody');
		const extraDistinct = document.getElementById('qbExtraDistinct');
		const extraAllowed = document.getElementById('qbExtraAllowed');
		const extraTopEnabled = document.getElementById('qbExtraTopEnabled');
		const extraTopN = document.getElementById('qbExtraTopN');
		const orderAddBtn = document.getElementById('qbOrderAddBtn');
		const orderBody = document.getElementById('qbOrderBody');

		let dbCatalog = [];
		const tableFieldsCache = new Map();
		const loadingTables = new Set();
		const expandedCats = new Set();
		const expandedDbTables = new Set();
		const expandedSelTables = new Set();

		let activeTab = 'tables';
		let selectedDbItem = null; // { kind: 'table' | 'field', queryTable, fieldName, defaultAlias }
		let selectedSelTableIdx = -1;
		let selectedSelTableField = null; // { tableAlias, fieldName }
		let selectedOutFieldIdx = -1;
		let onApplyCallback = null;
		let pendingApplyClose = false;
		let textEditedManually = false;

		let model = {
			tables: [],
			joins: [],
			fields: [],
			groupByFields: [],
			conditions: [],
			orderBy: [],
			options: { distinct: false, allowed: false, autoOrder: false, topCount: undefined },
		};

		const close = () => {
			if (!isStandalone && modal) {
				hideModal(modal);
			}
			onApplyCallback = null;
			pendingApplyClose = false;
			if (isStandalone) {
				vscode.postMessage({ type: 'cancelQueryBuilder' });
			}
		};

		const ensureFieldsLoaded = (queryTable) => {
			if (!queryTable || tableFieldsCache.has(queryTable) || loadingTables.has(queryTable)) { return; }
			loadingTables.add(queryTable);
			vscode.postMessage({ type: 'queryDbExpandTable', queryTable });
		};

		const uniqueAlias = (base) => {
			const clean = String(base || 'Таблица').replace(/[^А-Яа-яЁёA-Za-z0-9_]/g, '') || 'Таблица';
			const used = new Set(model.tables.map((t) => t.alias.toLowerCase()));
			if (!used.has(clean.toLowerCase())) { return clean; }
			let i = 1;
			while (used.has((clean + i).toLowerCase())) { i += 1; }
			return clean + i;
		};

		const addQueryTable = (queryTable, defaultAlias) => {
			if (!queryTable) { return; }
			const alias = uniqueAlias(defaultAlias || queryTable.split('.').pop());
			const entry = { table: queryTable, alias };
			model.tables.push(entry);
			selectedSelTableIdx = model.tables.length - 1;
			expandedSelTables.add(alias);
			textEditedManually = false;
			ensureFieldsLoaded(queryTable);
			renderAll();
		};

		const addOutField = (expression, alias) => {
			if (!expression) { return; }
			const cleanAlias = alias || (expression.includes('.') ? expression.split('.').pop() : expression);
			if (model.fields.some((f) => f.expression === expression)) { return; }
			model.fields.push({ expression, alias: cleanAlias, aggregate: '' });
			selectedOutFieldIdx = model.fields.length - 1;
			textEditedManually = false;
			renderAll();
		};

		const renderDbTree = () => {
			if (!dbTreeHost) { return; }
			dbTreeHost.textContent = '';
			const q = (dbSearch ? dbSearch.value : '').trim().toLowerCase();
			if (dbCatalog.length === 0) {
				dbTreeHost.append(element('div', 'empty-note', 'Загрузка базы данных...'));
				return;
			}
			for (const cat of dbCatalog) {
				const tables = (cat.tables || []).filter((t) =>
					!q ||
					(t.name || '').toLowerCase().includes(q) ||
					(t.synonym || '').toLowerCase().includes(q) ||
					(t.queryTable || '').toLowerCase().includes(q)
				);
				if (tables.length === 0 && q) { continue; }
				const catKey = cat.id || cat.label;
				const isCatExp = Boolean(q) || expandedCats.has(catKey);
				const catRow = element('div', 'qb-node-row');
				catRow.append(element('span', 'qb-node-toggle', isCatExp ? '▾' : '▸'));
				catRow.append(element('span', null, cat.label || cat.id));
				catRow.addEventListener('click', () => {
					if (expandedCats.has(catKey)) { expandedCats.delete(catKey); }
					else { expandedCats.add(catKey); }
					renderDbTree();
				});
				dbTreeHost.append(catRow);
				if (!isCatExp) { continue; }

				for (const tbl of tables) {
					const tblLabel = tbl.synonym && tbl.synonym !== tbl.name ? `${tbl.name} (${tbl.synonym})` : tbl.name;
					const isSelected = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === tbl.queryTable;
					const isTblExp = expandedDbTables.has(tbl.queryTable);
					const tRow = element('div', 'qb-node-row' + (isSelected ? ' is-selected' : ''));
					tRow.style.paddingLeft = '18px';
					const tw = element('span', 'qb-node-toggle', isTblExp ? '▾' : '▸');
					tw.addEventListener('click', (ev) => {
						ev.stopPropagation();
						if (expandedDbTables.has(tbl.queryTable)) { expandedDbTables.delete(tbl.queryTable); }
						else {
							expandedDbTables.add(tbl.queryTable);
							ensureFieldsLoaded(tbl.queryTable);
						}
						renderDbTree();
					});
					tRow.append(tw);
					tRow.append(element('span', null, tblLabel));
					tRow.addEventListener('click', () => {
						selectedDbItem = { kind: 'table', queryTable: tbl.queryTable, defaultAlias: tbl.name };
						ensureFieldsLoaded(tbl.queryTable);
						renderDbTree();
					});
					tRow.addEventListener('dblclick', () => {
						addQueryTable(tbl.queryTable, tbl.name);
					});
					dbTreeHost.append(tRow);

					if (isTblExp) {
						for (const vt of tbl.virtualTables || []) {
							const isVtSel = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === vt.queryTable;
							const vtRow = element('div', 'qb-node-row' + (isVtSel ? ' is-selected' : ''));
							vtRow.style.paddingLeft = '34px';
							vtRow.append(element('span', 'qb-node-toggle', '◆'));
							vtRow.append(element('span', null, vt.name));
							vtRow.append(element('span', 'qb-node-sub', 'вирт.'));
							vtRow.addEventListener('click', () => {
								selectedDbItem = { kind: 'table', queryTable: vt.queryTable, defaultAlias: tbl.name + vt.name };
								ensureFieldsLoaded(vt.queryTable);
								renderDbTree();
							});
							vtRow.addEventListener('dblclick', () => {
								addQueryTable(vt.queryTable, tbl.name + vt.name);
							});
							dbTreeHost.append(vtRow);
						}
						for (const ts of tbl.tabularSections || []) {
							const isTsSel = selectedDbItem && selectedDbItem.kind === 'table' && selectedDbItem.queryTable === ts.queryTable;
							const tsRow = element('div', 'qb-node-row' + (isTsSel ? ' is-selected' : ''));
							tsRow.style.paddingLeft = '34px';
							tsRow.append(element('span', 'qb-node-toggle', '▤'));
							tsRow.append(element('span', null, ts.name));
							tsRow.append(element('span', 'qb-node-sub', 'ТЧ'));
							tsRow.addEventListener('click', () => {
								selectedDbItem = { kind: 'table', queryTable: ts.queryTable, defaultAlias: ts.name };
								ensureFieldsLoaded(ts.queryTable);
								renderDbTree();
							});
							tsRow.addEventListener('dblclick', () => {
								addQueryTable(ts.queryTable, ts.name);
							});
							dbTreeHost.append(tsRow);
						}
						const fields = tableFieldsCache.get(tbl.queryTable) || [];
						if (fields.length === 0 && loadingTables.has(tbl.queryTable)) {
							const loadingRow = element('div', 'empty-note', 'Загрузка полей...');
							loadingRow.style.paddingLeft = '36px';
							dbTreeHost.append(loadingRow);
						} else {
							for (const f of fields) {
								if (f.isTabularSection) { continue; }
								const isFSel = selectedDbItem && selectedDbItem.kind === 'field' && selectedDbItem.queryTable === tbl.queryTable && selectedDbItem.fieldName === f.name;
								const fRow = element('div', 'qb-node-row' + (isFSel ? ' is-selected' : ''));
								fRow.style.paddingLeft = '34px';
								fRow.append(element('span', 'qb-node-toggle', '·'));
								fRow.append(element('span', null, f.name));
								if (f.type) {
									fRow.append(element('span', 'qb-node-sub', f.type));
								}
								fRow.addEventListener('click', () => {
									selectedDbItem = { kind: 'field', queryTable: tbl.queryTable, defaultAlias: tbl.name, fieldName: f.name };
									renderDbTree();
								});
								fRow.addEventListener('dblclick', () => {
									let existing = model.tables.find((t) => t.table === tbl.queryTable);
									if (!existing) {
										addQueryTable(tbl.queryTable, tbl.name);
										existing = model.tables[model.tables.length - 1];
									}
									addOutField(existing.alias + '.' + f.name, f.name);
								});
								dbTreeHost.append(fRow);
							}
						}
					}
				}
			}
		};

		const renderSelectedTables = () => {
			if (!selectedTablesHost) { return; }
			selectedTablesHost.textContent = '';
			if (model.tables.length === 0) {
				selectedTablesHost.append(element('div', 'empty-note', 'Перенесите таблицы из «Базы данных» →'));
			}
			model.tables.forEach((tbl, idx) => {
				const isExp = expandedSelTables.has(tbl.alias);
				const isSel = selectedSelTableIdx === idx && !selectedSelTableField;
				const tRow = element('div', 'qb-node-row' + (isSel ? ' is-selected' : ''));
				const tw = element('span', 'qb-node-toggle', isExp ? '▾' : '▸');
				tw.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (expandedSelTables.has(tbl.alias)) { expandedSelTables.delete(tbl.alias); }
					else {
						expandedSelTables.add(tbl.alias);
						ensureFieldsLoaded(tbl.table);
					}
					renderSelectedTables();
				});
				tRow.append(tw);
				const displayTitle = tbl.alias === tbl.table.split('.').pop() ? tbl.table : `${tbl.table} (${tbl.alias})`;
				tRow.append(element('span', null, displayTitle));
				tRow.addEventListener('click', () => {
					selectedSelTableIdx = idx;
					selectedSelTableField = null;
					ensureFieldsLoaded(tbl.table);
					renderSelectedTables();
					renderVirtualParams();
				});
				tRow.addEventListener('dblclick', () => {
					const fields = tableFieldsCache.get(tbl.table) || [];
					for (const f of fields) {
						addOutField(tbl.alias + '.' + f.name, f.name);
					}
				});
				selectedTablesHost.append(tRow);

				if (isExp) {
					const fields = tableFieldsCache.get(tbl.table) || [];
					if (fields.length === 0) {
						const note = element('div', 'empty-note', loadingTables.has(tbl.table) ? 'Загрузка...' : 'Нет полей');
						note.style.paddingLeft = '22px';
						selectedTablesHost.append(note);
					} else {
						for (const f of fields) {
							const isFSel = selectedSelTableField && selectedSelTableField.tableAlias === tbl.alias && selectedSelTableField.fieldName === f.name;
							const fRow = element('div', 'qb-node-row' + (isFSel ? ' is-selected' : ''));
							fRow.style.paddingLeft = '20px';
							fRow.append(element('span', 'qb-node-toggle', '·'));
							fRow.append(element('span', null, f.name));
							fRow.addEventListener('click', () => {
								selectedSelTableIdx = idx;
								selectedSelTableField = { tableAlias: tbl.alias, fieldName: f.name };
								renderSelectedTables();
								renderVirtualParams();
							});
							fRow.addEventListener('dblclick', () => {
								addOutField(tbl.alias + '.' + f.name, f.name);
							});
							selectedTablesHost.append(fRow);
						}
					}
				}
			});
			renderVirtualParams();
		};

		const renderVirtualParams = () => {
			if (!vparamsBox) { return; }
			const tbl = model.tables[selectedSelTableIdx];
			const isVirtual = tbl && /\.(?:СрезПоследних|СрезПервых|Остатки|Обороты|ОстаткиИОбороты|ДвиженияССубконто|Субконто)$/i.test(tbl.table);
			if (tableParamsBtn) { tableParamsBtn.classList.toggle('hidden', !isVirtual); }
			if (!isVirtual) {
				vparamsBox.classList.add('hidden');
				vparamsBox.textContent = '';
				return;
			}
			vparamsBox.classList.remove('hidden');
			vparamsBox.textContent = '';
			vparamsBox.append(element('div', 'dl-section-title', `Параметры виртуальной таблицы «${tbl.alias}»:`));
			const row = element('div', 'qb-vparams-grid');
			const lbl = element('label');
			lbl.append(element('span', null, 'Список параметров (через запятую):'));
			const inp = document.createElement('input');
			inp.type = 'text';
			inp.style.width = '340px';
			inp.value = tbl.virtualParams || '';
			inp.placeholder = '&Период, Товар = &Товар';
			inp.addEventListener('input', () => {
				tbl.virtualParams = inp.value;
				textEditedManually = false;
			});
			lbl.append(inp);
			row.append(lbl);
			vparamsBox.append(row);
		};

		const renderSelectedFields = () => {
			if (!selectedFieldsHost) { return; }
			selectedFieldsHost.textContent = '';
			if (model.fields.length === 0) {
				selectedFieldsHost.append(element('div', 'empty-note', 'Поля не выбраны (будет добавлено * при генерации)'));
				return;
			}
			model.fields.forEach((f, idx) => {
				const row = element('div', 'qb-node-row' + (selectedOutFieldIdx === idx ? ' is-selected' : ''));
				const label = f.aggregate ? `${f.aggregate}(${f.expression})` : f.expression;
				row.append(element('span', null, label));
				if (f.alias && f.alias !== f.expression.split('.').pop()) {
					row.append(element('span', 'qb-node-sub', 'КАК ' + f.alias));
				}
				row.addEventListener('click', () => {
					selectedOutFieldIdx = idx;
					renderSelectedFields();
				});
				selectedFieldsHost.append(row);
			});
		};

		const renderLinks = () => {
			if (!linksBody) { return; }
			linksBody.textContent = '';
			model.joins.forEach((j, idx) => {
				const tr = document.createElement('tr');
				const mkSelect = (val, onChange) => {
					const s = document.createElement('select');
					for (const tbl of model.tables) {
						const o = document.createElement('option');
						o.value = tbl.alias;
						o.textContent = tbl.alias;
						if (tbl.alias === val) { o.selected = true; }
						s.append(o);
					}
					s.addEventListener('change', () => {
						textEditedManually = false;
						onChange(s.value);
					});
					return s;
				};
				const tdL = document.createElement('td');
				tdL.append(mkSelect(j.leftTable, (v) => { j.leftTable = v; }));
				const tdT = document.createElement('td');
				const sType = document.createElement('select');
				for (const jt of [['LEFT', 'ЛЕВОЕ СОЕДИНЕНИЕ'], ['INNER', 'ВНУТРЕННЕЕ СОЕДИНЕНИЕ'], ['RIGHT', 'ПРАВОЕ СОЕДИНЕНИЕ'], ['FULL', 'ПОЛНОЕ СОЕДИНЕНИЕ']]) {
					const o = document.createElement('option');
					o.value = jt[0];
					o.textContent = jt[1];
					if (j.joinType === jt[0]) { o.selected = true; }
					sType.append(o);
				}
				sType.addEventListener('change', () => {
					textEditedManually = false;
					j.joinType = sType.value;
				});
				tdT.append(sType);
				const tdR = document.createElement('td');
				tdR.append(mkSelect(j.rightTable, (v) => { j.rightTable = v; }));
				const tdC = document.createElement('td');
				const cInp = document.createElement('input');
				cInp.type = 'text';
				cInp.value = j.condition || '';
				cInp.placeholder = 'Т1.Ссылка = Т2.Ссылка';
				cInp.addEventListener('input', () => {
					textEditedManually = false;
					j.condition = cInp.value;
				});
				tdC.append(cInp);
				const tdDel = document.createElement('td');
				const dBtn = element('button', 'data-tool-btn', '×');
				dBtn.type = 'button';
				dBtn.addEventListener('click', () => {
					textEditedManually = false;
					model.joins.splice(idx, 1);
					renderLinks();
				});
				tdDel.append(dBtn);
				tr.append(tdL, tdT, tdR, tdC, tdDel);
				linksBody.append(tr);
			});
		};

		const renderGrouping = () => {
			if (!groupFieldsList || !aggFieldsList) { return; }
			groupFieldsList.textContent = '';
			aggFieldsList.textContent = '';
			if (model.fields.length === 0) {
				groupFieldsList.append(element('div', 'empty-note', 'Сначала выберите поля'));
				return;
			}
			for (const f of model.fields) {
				const gRow = element('div', 'qb-node-row');
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = model.groupByFields.includes(f.expression);
				chk.addEventListener('change', () => {
					textEditedManually = false;
					if (chk.checked) {
						if (!model.groupByFields.includes(f.expression)) { model.groupByFields.push(f.expression); }
						f.aggregate = '';
					} else {
						model.groupByFields = model.groupByFields.filter((g) => g !== f.expression);
					}
					renderGrouping();
					renderSelectedFields();
				});
				gRow.append(chk, element('span', null, f.alias || f.expression));
				groupFieldsList.append(gRow);

				const aRow = element('div', 'qb-node-row');
				aRow.append(element('span', null, f.alias || f.expression));
				const sel = document.createElement('select');
				sel.style.marginLeft = 'auto';
				for (const ag of [['', '(нет)'], ['SUM', 'СУММА'], ['COUNT', 'КОЛИЧЕСТВО'], ['MAX', 'МАКСИМУМ'], ['MIN', 'МИНИМУМ'], ['AVG', 'СРЕДНЕЕ']]) {
					const o = document.createElement('option');
					o.value = ag[0];
					o.textContent = ag[1];
					if ((f.aggregate || '') === ag[0]) { o.selected = true; }
					sel.append(o);
				}
				sel.addEventListener('change', () => {
					textEditedManually = false;
					f.aggregate = sel.value;
					if (f.aggregate) {
						model.groupByFields = model.groupByFields.filter((g) => g !== f.expression);
					}
					renderGrouping();
					renderSelectedFields();
				});
				aRow.append(sel);
				aggFieldsList.append(aRow);
			}
		};

		const renderConditions = () => {
			if (!condBody) { return; }
			condBody.textContent = '';
			model.conditions.forEach((c, idx) => {
				const tr = document.createElement('tr');
				const tdE = document.createElement('td');
				const inp = document.createElement('input');
				inp.type = 'text';
				const displayExpr = c.raw !== undefined && c.raw !== ''
					? c.raw
					: [c.field, c.operator, c.value].filter(Boolean).join(' ');
				inp.value = displayExpr;
				inp.placeholder = 'Таблица.Поле = &Параметр';
				inp.addEventListener('input', () => {
					textEditedManually = false;
					c.raw = inp.value;
					c.field = inp.value;
					c.operator = '=';
					c.value = '';
				});
				tdE.append(inp);
				const tdC = document.createElement('td');
				tdC.className = 'dl-cell-center';
				const chk = document.createElement('input');
				chk.type = 'checkbox';
				chk.checked = c.active !== false;
				chk.addEventListener('change', () => {
					textEditedManually = false;
					c.active = chk.checked;
				});
				tdC.append(chk);
				const tdD = document.createElement('td');
				const b = element('button', 'data-tool-btn', '×');
				b.type = 'button';
				b.addEventListener('click', () => {
					textEditedManually = false;
					model.conditions.splice(idx, 1);
					renderConditions();
				});
				tdD.append(b);
				tr.append(tdE, tdC, tdD);
				condBody.append(tr);
			});
		};

		const renderExtra = () => {
			const opts = model.options || { distinct: false, allowed: false, autoOrder: false, topCount: undefined };
			if (extraDistinct) { extraDistinct.checked = Boolean(opts.distinct); }
			if (extraAllowed) { extraAllowed.checked = Boolean(opts.allowed); }
			const hasTop = typeof opts.topCount === 'number' && opts.topCount > 0;
			if (extraTopEnabled) { extraTopEnabled.checked = hasTop; }
			if (extraTopN) {
				extraTopN.disabled = !hasTop;
				extraTopN.value = hasTop ? String(opts.topCount) : '';
			}
		};

		const renderOrder = () => {
			if (!orderBody) { return; }
			orderBody.textContent = '';
			model.orderBy.forEach((oItem, idx) => {
				const tr = document.createElement('tr');
				const tdF = document.createElement('td');
				const inp = document.createElement('input');
				inp.type = 'text';
				inp.value = oItem.field || '';
				inp.placeholder = 'Поле сортировки';
				inp.addEventListener('input', () => {
					textEditedManually = false;
					oItem.field = inp.value;
				});
				tdF.append(inp);
				const tdDir = document.createElement('td');
				const sel = document.createElement('select');
				for (const d of [['ASC', 'ВОЗР'], ['DESC', 'УБЫВ']]) {
					const opt = document.createElement('option');
					opt.value = d[0];
					opt.textContent = d[1];
					if ((oItem.direction || 'ASC') === d[0]) { opt.selected = true; }
					sel.append(opt);
				}
				sel.addEventListener('change', () => {
					textEditedManually = false;
					oItem.direction = sel.value;
				});
				tdDir.append(sel);
				const tdD = document.createElement('td');
				const b = element('button', 'data-tool-btn', '×');
				b.type = 'button';
				b.addEventListener('click', () => {
					textEditedManually = false;
					model.orderBy.splice(idx, 1);
					renderOrder();
				});
				tdD.append(b);
				tr.append(tdF, tdDir, tdD);
				orderBody.append(tr);
			});
		};

		const renderAll = () => {
			renderDbTree();
			renderSelectedTables();
			renderSelectedFields();
			renderLinks();
			renderGrouping();
			renderConditions();
			renderExtra();
			renderOrder();
		};

		const switchTab = (tabName) => {
			activeTab = tabName;
			if (tabsWrap) {
				for (const btn of tabsWrap.querySelectorAll('.dl-tab')) {
					btn.classList.toggle('is-active', btn.dataset.qbTab === tabName);
				}
			}
			for (const [k, el] of Object.entries(tabPanels)) {
				if (el) { el.classList.toggle('hidden', k !== tabName); }
			}
		};

		if (tabsWrap) {
			tabsWrap.addEventListener('click', (ev) => {
				const btn = ev.target && ev.target.closest ? ev.target.closest('.dl-tab') : null;
				if (btn && btn.dataset.qbTab) { switchTab(btn.dataset.qbTab); }
			});
		}
		if (dbSearch) { dbSearch.addEventListener('input', renderDbTree); }
		if (addTableBtn) {
			addTableBtn.addEventListener('click', () => {
				if (selectedDbItem) {
					addQueryTable(selectedDbItem.queryTable, selectedDbItem.defaultAlias);
				}
			});
		}
		if (removeTableBtn) {
			removeTableBtn.addEventListener('click', () => {
				if (selectedSelTableIdx >= 0 && selectedSelTableIdx < model.tables.length) {
					const removed = model.tables.splice(selectedSelTableIdx, 1)[0];
					model.fields = model.fields.filter((f) => !f.expression.startsWith(removed.alias + '.'));
					selectedSelTableIdx = Math.min(selectedSelTableIdx, model.tables.length - 1);
					selectedSelTableField = null;
					textEditedManually = false;
					renderAll();
				}
			});
		}
		if (clearTablesBtn) {
			clearTablesBtn.addEventListener('click', () => {
				model.tables = [];
				model.joins = [];
				model.fields = [];
				model.groupByFields = [];
				selectedSelTableIdx = -1;
				selectedSelTableField = null;
				textEditedManually = false;
				renderAll();
			});
		}
		if (editAliasBtn) {
			editAliasBtn.addEventListener('click', () => {
				const tbl = model.tables[selectedSelTableIdx];
				if (!tbl) { return; }
				const next = window.prompt('Псевдоним таблицы:', tbl.alias);
				if (!next || !next.trim() || next.trim() === tbl.alias) { return; }
				const oldAlias = tbl.alias;
				const newAlias = next.trim();
				tbl.alias = newAlias;
				for (const f of model.fields) {
					if (f.expression.startsWith(oldAlias + '.')) {
						f.expression = newAlias + '.' + f.expression.slice(oldAlias.length + 1);
					}
				}
				textEditedManually = false;
				renderAll();
			});
		}
		if (addFieldBtn) {
			addFieldBtn.addEventListener('click', () => {
				if (selectedSelTableField) {
					addOutField(selectedSelTableField.tableAlias + '.' + selectedSelTableField.fieldName, selectedSelTableField.fieldName);
				} else if (selectedDbItem && selectedDbItem.kind === 'field') {
					let existing = model.tables.find((t) => t.table === selectedDbItem.queryTable);
					if (!existing) {
						addQueryTable(selectedDbItem.queryTable, selectedDbItem.defaultAlias);
						existing = model.tables[model.tables.length - 1];
					}
					addOutField(existing.alias + '.' + selectedDbItem.fieldName, selectedDbItem.fieldName);
				}
			});
		}
		if (addAllFieldsBtn) {
			addAllFieldsBtn.addEventListener('click', () => {
				const tbl = model.tables[selectedSelTableIdx];
				if (!tbl) { return; }
				const fields = tableFieldsCache.get(tbl.table) || [];
				for (const f of fields) {
					addOutField(tbl.alias + '.' + f.name, f.name);
				}
			});
		}
		if (removeFieldBtn) {
			removeFieldBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx < model.fields.length) {
					model.fields.splice(selectedOutFieldIdx, 1);
					selectedOutFieldIdx = Math.min(selectedOutFieldIdx, model.fields.length - 1);
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (clearFieldsBtn) {
			clearFieldsBtn.addEventListener('click', () => {
				model.fields = [];
				selectedOutFieldIdx = -1;
				textEditedManually = false;
				renderSelectedFields();
			});
		}
		if (addCustomFieldBtn) {
			addCustomFieldBtn.addEventListener('click', () => {
				const expr = window.prompt('Выражение поля:', '');
				if (!expr || !expr.trim()) { return; }
				const alias = window.prompt('Псевдоним (КАК):', 'Поле1');
				addOutField(expr.trim(), (alias || '').trim());
			});
		}
		if (editFieldBtn) {
			editFieldBtn.addEventListener('click', () => {
				const f = model.fields[selectedOutFieldIdx];
				if (!f) { return; }
				const expr = window.prompt('Выражение поля:', f.expression);
				if (expr === null || !expr.trim()) { return; }
				const alias = window.prompt('Псевдоним (КАК):', f.alias || '');
				f.expression = expr.trim();
				if (alias !== null) { f.alias = alias.trim(); }
				textEditedManually = false;
				renderSelectedFields();
			});
		}
		if (fieldUpBtn) {
			fieldUpBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx > 0) {
					const tmp = model.fields[selectedOutFieldIdx - 1];
					model.fields[selectedOutFieldIdx - 1] = model.fields[selectedOutFieldIdx];
					model.fields[selectedOutFieldIdx] = tmp;
					selectedOutFieldIdx -= 1;
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (fieldDownBtn) {
			fieldDownBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx + 1 < model.fields.length) {
					const tmp = model.fields[selectedOutFieldIdx + 1];
					model.fields[selectedOutFieldIdx + 1] = model.fields[selectedOutFieldIdx];
					model.fields[selectedOutFieldIdx] = tmp;
					selectedOutFieldIdx += 1;
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (delFieldBtn) {
			delFieldBtn.addEventListener('click', () => {
				if (selectedOutFieldIdx >= 0 && selectedOutFieldIdx < model.fields.length) {
					model.fields.splice(selectedOutFieldIdx, 1);
					selectedOutFieldIdx = Math.min(selectedOutFieldIdx, model.fields.length - 1);
					textEditedManually = false;
					renderSelectedFields();
				}
			});
		}
		if (linkAddBtn) {
			linkAddBtn.addEventListener('click', () => {
				const l = model.tables[0] ? model.tables[0].alias : '';
				const r = model.tables[1] ? model.tables[1].alias : l;
				model.joins.push({ leftTable: l, rightTable: r, joinType: 'LEFT', condition: l && r ? `${l}.Ссылка = ${r}.Ссылка` : '' });
				textEditedManually = false;
				renderLinks();
			});
		}
		if (condAddBtn) {
			condAddBtn.addEventListener('click', () => {
				const defField = model.fields[0] ? model.fields[0].expression : '';
				const rawExpr = defField ? `${defField} = &Параметр` : '';
				model.conditions.push({ active: true, field: defField, operator: '=', value: '&Параметр', raw: rawExpr });
				textEditedManually = false;
				renderConditions();
			});
		}
		if (orderAddBtn) {
			orderAddBtn.addEventListener('click', () => {
				const defField = model.fields[0] ? (model.fields[0].alias || model.fields[0].expression) : '';
				model.orderBy.push({ field: defField, direction: 'ASC' });
				textEditedManually = false;
				renderOrder();
			});
		}
		if (extraDistinct) {
			extraDistinct.addEventListener('change', () => {
				textEditedManually = false;
				model.options = Object.assign({}, model.options, { distinct: extraDistinct.checked });
			});
		}
		if (extraAllowed) {
			extraAllowed.addEventListener('change', () => {
				textEditedManually = false;
				model.options = Object.assign({}, model.options, { allowed: extraAllowed.checked });
			});
		}
		if (extraTopEnabled && extraTopN) {
			extraTopEnabled.addEventListener('change', () => {
				textEditedManually = false;
				extraTopN.disabled = !extraTopEnabled.checked;
				if (!extraTopEnabled.checked) {
					model.options = Object.assign({}, model.options, { topCount: undefined });
				} else {
					const v = Number(extraTopN.value) || 100;
					extraTopN.value = String(v);
					model.options = Object.assign({}, model.options, { topCount: v });
				}
			});
			extraTopN.addEventListener('input', () => {
				textEditedManually = false;
				const n = Math.max(1, Math.floor(Number(extraTopN.value) || 0));
				model.options = Object.assign({}, model.options, { topCount: n > 0 ? n : undefined });
			});
		}
		if (previewText) {
			previewText.addEventListener('input', () => {
				textEditedManually = true;
			});
		}
		if (syncFromTextBtn && previewText) {
			syncFromTextBtn.addEventListener('click', () => {
				const txt = String(previewText.value || '').trim();
				if (txt) {
					textEditedManually = false;
					vscode.postMessage({ type: 'parseQueryToAst', queryText: txt });
				}
			});
		}
		if (previewToggleBtn && previewWrap) {
			previewToggleBtn.addEventListener('click', () => {
				const willShow = previewWrap.classList.contains('hidden');
				previewWrap.classList.toggle('hidden', !willShow);
				if (willShow && !textEditedManually) {
					pendingApplyClose = false;
					vscode.postMessage({ type: 'buildQueryFromAst', queryModel: model });
				}
			});
		}
		if (okBtn) {
			okBtn.addEventListener('click', () => {
				const resultOpts = {
					resultKind: resultKindSelect ? resultKindSelect.value : 'iteration',
					queryVarName: queryVarInput ? (queryVarInput.value || 'Запрос').trim() : 'Запрос',
				};
				if (textEditedManually && previewText && previewText.value.trim()) {
					const data = {
						queryText: previewText.value,
						resultKind: resultOpts.resultKind,
						queryVarName: resultOpts.queryVarName,
					};
					const cb = onApplyCallback;
					if (!isStandalone) {
						close();
					}
					if (cb) { cb(data); }
					return;
				}
				pendingApplyClose = true;
				vscode.postMessage({
					type: 'buildQueryFromAst',
					queryModel: model,
					resultKind: resultOpts.resultKind,
					queryVarName: resultOpts.queryVarName,
				});
			});
		}
		if (closeBtn) { closeBtn.addEventListener('click', close); }
		if (cancelBtn) { cancelBtn.addEventListener('click', close); }
		if (!isStandalone && modal) {
			modal.addEventListener('click', (ev) => { if (ev.target === modal) { close(); } });
		}

		return {
			open: (opts) => {
				const o = opts || {};
				onApplyCallback = o.onApply || null;
				pendingApplyClose = false;
				textEditedManually = false;
				if (previewWrap) { previewWrap.classList.toggle('hidden', !o.showPreview); }
				if (previewText) { previewText.value = o.queryText || ''; }
				if (resultOptionsBox) {
					resultOptionsBox.classList.toggle('hidden', o.mode !== 'withResult');
				}
				if (resultKindSelect && o.resultKind) {
					resultKindSelect.value = o.resultKind;
				}
				if (queryVarInput && o.queryVarName) {
					queryVarInput.value = o.queryVarName;
				}
				switchTab('tables');
				if (dbCatalog.length === 0) {
					vscode.postMessage({ type: 'loadQueryDbCatalog' });
				}
				const initialText = String(o.queryText || '').trim();
				if (initialText) {
					vscode.postMessage({ type: 'parseQueryToAst', queryText: initialText });
				} else {
					model = {
						tables: [],
						joins: [],
						fields: [],
						groupByFields: [],
						conditions: [],
						orderBy: [],
						options: { distinct: false, allowed: false, autoOrder: false, topCount: undefined },
					};
					selectedSelTableIdx = -1;
					selectedSelTableField = null;
					selectedOutFieldIdx = -1;
					renderAll();
				}
				if (!isStandalone && modal) {
					showModal(modal);
				}
			},
			setDbCatalog: (cat) => {
				dbCatalog = Array.isArray(cat) ? cat : [];
				renderDbTree();
			},
			setTableFields: (queryTable, fields) => {
				loadingTables.delete(queryTable);
				tableFieldsCache.set(queryTable, Array.isArray(fields) ? fields : []);
				renderDbTree();
				renderSelectedTables();
			},
			applyParsedModel: (parsed) => {
				const parsedOpts = (parsed && parsed.options) || {};
				model = {
					tables: Array.isArray(parsed.tables) ? parsed.tables.map((t) => Object.assign({}, t)) : [],
					joins: Array.isArray(parsed.joins) ? parsed.joins.map((j) => Object.assign({}, j)) : [],
					fields: Array.isArray(parsed.fields) ? parsed.fields.map((f) => Object.assign({}, f)) : [],
					groupByFields: Array.isArray(parsed.groupByFields) ? [...parsed.groupByFields] : [],
					conditions: Array.isArray(parsed.conditions) ? parsed.conditions.map((c) => Object.assign({}, c)) : [],
					orderBy: Array.isArray(parsed.orderBy) ? parsed.orderBy.map((o) => Object.assign({}, o)) : [],
					options: {
						distinct: Boolean(parsedOpts.distinct),
						allowed: Boolean(parsedOpts.allowed),
						autoOrder: Boolean(parsedOpts.autoOrder),
						topCount: parsedOpts.topCount,
					},
				};
				selectedSelTableIdx = model.tables.length > 0 ? 0 : -1;
				selectedSelTableField = null;
				selectedOutFieldIdx = model.fields.length > 0 ? 0 : -1;
				for (const tbl of model.tables) {
					expandedSelTables.add(tbl.alias);
					ensureFieldsLoaded(tbl.table);
				}
				renderAll();
			},
			handleBuiltQuery: (data) => {
				const qText = (data && data.queryText) || '';
				if (previewText) { previewText.value = qText; }
				if (pendingApplyClose) {
					const payload = Object.assign({}, data, {
						resultKind: resultKindSelect ? resultKindSelect.value : 'iteration',
						queryVarName: queryVarInput ? (queryVarInput.value || 'Запрос').trim() : 'Запрос',
					});
					const cb = onApplyCallback;
					if (!isStandalone) {
						close();
					} else {
						pendingApplyClose = false;
					}
					if (cb) { cb(payload); }
				}
			},
		};
	};
})();
