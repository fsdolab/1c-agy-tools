/* eslint-env browser */
(function (globalScope) {
	'use strict';

	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) {
			node.className = className;
		}
		if (text !== undefined && text !== null) {
			node.textContent = String(text);
		}
		return node;
	}

	function readPath(obj, dotPath) {
		if (!obj || typeof obj !== 'object' || !dotPath) {
			return undefined;
		}
		let cur = obj;
		const parts = dotPath.split('.');
		for (let i = 0; i < parts.length; i += 1) {
			if (cur === null || typeof cur !== 'object') {
				return undefined;
			}
			cur = cur[parts[i]];
		}
		return cur;
	}

	function propKeyOf(pathStr) {
		if (!pathStr) {
			return '';
		}
		const idx = pathStr.lastIndexOf('.');
		return idx < 0 ? pathStr : pathStr.slice(idx + 1);
	}

	function isFieldEnabled(field, dto) {
		if (field.enabled === false || field.readonly === true) {
			return false;
		}
		if (!Array.isArray(field.enabledWhen) || field.enabledWhen.length === 0) {
			return true;
		}
		return field.enabledWhen.every(function (cond) {
			const v = readPath(dto, cond.path);
			if (Object.prototype.hasOwnProperty.call(cond, 'equals')) {
				return v === cond.equals;
			}
			if (Object.prototype.hasOwnProperty.call(cond, 'notEquals')) {
				return v !== cond.notEquals;
			}
			if (cond.truthy) {
				return Boolean(v);
			}
			return true;
		});
	}

	function propertyStateTitle(state) {
		switch (state) {
			case 'Checked':
				return 'Checked (контролируется в расширяемой конфигурации)';
			case 'Extended':
				return 'Extended (изменено в расширении)';
			case 'Notify':
				return 'Notify (предупреждать при изменении в базе)';
			default:
				return 'None (не контролируется)';
		}
	}

	function propertyStateClass(state) {
		switch (state) {
			case 'Checked':
				return 'so-cfe-pill is-checked';
			case 'Extended':
				return 'so-cfe-pill is-extended';
			case 'Notify':
				return 'so-cfe-pill is-notify';
			default:
				return 'so-cfe-pill';
		}
	}

	function renderCfeStatePill(field, ctx) {
		if (!ctx.isExtension && !field.propertyState && !field.state) {
			return null;
		}
		const currentState = field.propertyState || 'None';
		const pill = el('button', propertyStateClass(currentState), currentState);
		pill.type = 'button';
		pill.title = propertyStateTitle(currentState);
		const canToggle = Boolean(ctx.isExtension && field.extendable !== false && !ctx.isReadonlyAll);
		if (!canToggle) {
			pill.disabled = true;
			return pill;
		}
		pill.addEventListener('click', function () {
			const order = ['None', 'Checked', 'Extended', 'Notify'];
			const idx = order.indexOf(currentState);
			const nextState = order[(idx + 1) % order.length];
			ctx.onPropertyStateChange(field, nextState);
		});
		return pill;
	}

	function toTypeUiValue(raw) {
		if (!raw || typeof raw !== 'object') {
			return { types: [] };
		}
		const types = Array.isArray(raw.types) ? raw.types.slice() : [];
		return {
			types: types,
			stringQualifiers: raw.stringQualifiers ? Object.assign({}, raw.stringQualifiers) : undefined,
			numberQualifiers: raw.numberQualifiers ? Object.assign({}, raw.numberQualifiers) : undefined,
			dateQualifiers: raw.dateQualifiers ? Object.assign({}, raw.dateQualifiers) : undefined,
			binaryDataQualifiers: raw.binaryDataQualifiers ? Object.assign({}, raw.binaryDataQualifiers) : undefined,
		};
	}

	function formatTypeSummaryText(val, refLabelsMap) {
		const list = Array.isArray(val && val.types) ? val.types : [];
		if (list.length === 0) {
			return '(тип не задан)';
		}
		return list
			.map(function (t) {
				if (refLabelsMap && refLabelsMap.has(t)) {
					return refLabelsMap.get(t);
				}
				const clean = String(t).replace(/^cfg:/, '');
				const dot = clean.indexOf('.');
				return dot >= 0 ? clean.slice(dot + 1) + ' (' + clean.slice(0, dot) + ')' : clean;
			})
			.join(', ');
	}

	function renderTypePicker(field, value, enabled, ctx) {
		const box = el('div', 'so-type-box');
		const current = toTypeUiValue(value);

		const allOptions = [];
		const labelMap = new Map();
		const primitives = Array.isArray(ctx.primitiveTypes) && ctx.primitiveTypes.length > 0
			? ctx.primitiveTypes
			: [
				{ value: 'xs:string', label: 'Строка' },
				{ value: 'xs:decimal', label: 'Число' },
				{ value: 'xs:dateTime', label: 'Дата' },
				{ value: 'xs:boolean', label: 'Булево' },
				{ value: 'v8:ValueStorage', label: 'Хранилище значения' },
				{ value: 'v8:UUID', label: 'Уникальный идентификатор' },
			];
		primitives.forEach(function (opt) {
			allOptions.push({ value: opt.value, label: opt.label, hint: 'Примитивный' });
			labelMap.set(opt.value, opt.label);
		});

		const refTypes = ctx.refTypes || {};
		const kindLabels = ctx.objectKindLabels || {};
		Object.keys(refTypes).forEach(function (kindKey) {
			const list = Array.isArray(refTypes[kindKey]) ? refTypes[kindKey] : [];
			const hint = kindLabels[kindKey] || kindKey;
			list.forEach(function (refVal) {
				const dot = refVal.indexOf('.');
				const shortName = dot >= 0 ? refVal.slice(dot + 1) : refVal;
				const cfgVal = refVal.startsWith('cfg:') ? refVal : 'cfg:' + refVal;
				allOptions.push({ value: cfgVal, label: shortName, hint: hint });
				labelMap.set(cfgVal, shortName);
				labelMap.set(refVal, shortName);
			});
		});

		if (Array.isArray(field.options)) {
			field.options.forEach(function (opt) {
				if (!labelMap.has(opt.value)) {
					allOptions.push({ value: opt.value, label: opt.label, hint: opt.hint || '' });
					labelMap.set(opt.value, opt.label);
				}
			});
		}

		const head = el('div', 'so-type-head');
		const summary = el('span', 'so-type-summary', formatTypeSummaryText(current, labelMap));
		head.appendChild(summary);

		const toggleBtn = el('button', 'ghost-btn', 'Выбрать типы…');
		toggleBtn.type = 'button';
		toggleBtn.disabled = !enabled;
		head.appendChild(toggleBtn);
		box.appendChild(head);

		const hasStr = current.types.some(function (t) {
			return t === 'xs:string' || t === 'String';
		});
		const hasNum = current.types.some(function (t) {
			return t === 'xs:decimal' || t === 'Number';
		});
		const hasDate = current.types.some(function (t) {
			return t === 'xs:dateTime' || t === 'Date';
		});

		if (hasStr || hasNum || hasDate) {
			const qualBox = el('div', 'so-type-qualifiers');
			if (hasStr) {
				const sq = current.stringQualifiers || { length: 10, allowedLength: 'VARIABLE' };
				const lenLbl = el('label', 'so-qual-field', 'Длина строки:');
				const lenInp = el('input', 'edit-input');
				lenInp.type = 'number';
				lenInp.min = '0';
				lenInp.max = '1024';
				lenInp.value = String(sq.length !== undefined ? sq.length : 10);
				lenInp.disabled = !enabled;
				lenInp.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.stringQualifiers = {
						length: Number(lenInp.value || 0),
						allowedLength: (sq && sq.allowedLength) || 'VARIABLE',
					};
					ctx.onChange(field, next);
				});
				lenLbl.appendChild(lenInp);
				qualBox.appendChild(lenLbl);

				const alLbl = el('label', 'so-qual-field', 'Допустимая:');
				const alSel = el('select', 'edit-select');
				alSel.disabled = !enabled;
				[
					{ value: 'VARIABLE', label: 'Переменная' },
					{ value: 'FIXED', label: 'Фиксированная' },
				].forEach(function (o) {
					const opt = el('option', null, o.label);
					opt.value = o.value;
					alSel.appendChild(opt);
				});
				alSel.value = String(sq.allowedLength || 'VARIABLE').toUpperCase() === 'FIXED' ? 'FIXED' : 'VARIABLE';
				alSel.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.stringQualifiers = {
						length: Number((sq && sq.length) !== undefined ? sq.length : 10),
						allowedLength: alSel.value,
					};
					ctx.onChange(field, next);
				});
				alLbl.appendChild(alSel);
				qualBox.appendChild(alLbl);
			}
			if (hasNum) {
				const nq = current.numberQualifiers || { digits: 10, fractionDigits: 0, allowedSign: 'ANY' };
				const digLbl = el('label', 'so-qual-field', 'Разрядность:');
				const digInp = el('input', 'edit-input');
				digInp.type = 'number';
				digInp.min = '1';
				digInp.max = '38';
				digInp.value = String(nq.digits !== undefined ? nq.digits : 10);
				digInp.disabled = !enabled;
				digInp.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.numberQualifiers = {
						digits: Number(digInp.value || 10),
						fractionDigits: Number(nq.fractionDigits || 0),
						allowedSign: nq.allowedSign || 'ANY',
					};
					ctx.onChange(field, next);
				});
				digLbl.appendChild(digInp);
				qualBox.appendChild(digLbl);

				const fracLbl = el('label', 'so-qual-field', 'Точность:');
				const fracInp = el('input', 'edit-input');
				fracInp.type = 'number';
				fracInp.min = '0';
				fracInp.max = '15';
				fracInp.value = String(nq.fractionDigits !== undefined ? nq.fractionDigits : 0);
				fracInp.disabled = !enabled;
				fracInp.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.numberQualifiers = {
						digits: Number(nq.digits || 10),
						fractionDigits: Number(fracInp.value || 0),
						allowedSign: nq.allowedSign || 'ANY',
					};
					ctx.onChange(field, next);
				});
				fracLbl.appendChild(fracInp);
				qualBox.appendChild(fracLbl);

				const signLbl = el('label', 'so-qual-field');
				const signChk = el('input', 'edit-check');
				signChk.type = 'checkbox';
				signChk.checked = String(nq.allowedSign || '').toUpperCase() === 'NONNEGATIVE';
				signChk.disabled = !enabled;
				signChk.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.numberQualifiers = {
						digits: Number(nq.digits || 10),
						fractionDigits: Number(nq.fractionDigits || 0),
						allowedSign: signChk.checked ? 'NONNEGATIVE' : 'ANY',
					};
					ctx.onChange(field, next);
				});
				signLbl.appendChild(signChk);
				signLbl.appendChild(document.createTextNode('Неотрицательное'));
				qualBox.appendChild(signLbl);
			}
			if (hasDate) {
				const dq = current.dateQualifiers || { dateFractions: 'DATE' };
				const dfLbl = el('label', 'so-qual-field', 'Состав даты:');
				const dfSel = el('select', 'edit-select');
				dfSel.disabled = !enabled;
				[
					{ value: 'DATE', label: 'Дата' },
					{ value: 'TIME', label: 'Время' },
					{ value: 'DATE_TIME', label: 'Дата и время' },
				].forEach(function (o) {
					const opt = el('option', null, o.label);
					opt.value = o.value;
					dfSel.appendChild(opt);
				});
				const rawDf = String(dq.dateFractions || 'DATE').toUpperCase();
				dfSel.value = rawDf === 'DATETIME' ? 'DATE_TIME' : (rawDf === 'TIME' || rawDf === 'DATE_TIME' ? rawDf : 'DATE');
				dfSel.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					next.dateQualifiers = { dateFractions: dfSel.value };
					ctx.onChange(field, next);
				});
				dfLbl.appendChild(dfSel);
				qualBox.appendChild(dfLbl);
			}
			box.appendChild(qualBox);
		}

		const pickerPanel = el('div', 'so-type-picker-panel hidden');
		const searchInp = el('input', 'edit-input');
		searchInp.type = 'search';
		searchInp.placeholder = 'Фильтр типов (например, Строка, Справочник...)';
		pickerPanel.appendChild(searchInp);

		const listEl = el('div', 'so-type-list');
		pickerPanel.appendChild(listEl);

		function renderOptionsList() {
			const q = searchInp.value.trim().toLowerCase();
			listEl.replaceChildren();
			const selectedSet = new Set(current.types);
			let shown = 0;
			allOptions.forEach(function (opt) {
				if (q && opt.label.toLowerCase().indexOf(q) === -1 && opt.value.toLowerCase().indexOf(q) === -1 && (opt.hint || '').toLowerCase().indexOf(q) === -1) {
					return;
				}
				shown += 1;
				if (shown > 250) {
					return;
				}
				const row = el('label', 'so-type-opt');
				const left = el('span', 'so-type-opt-left');
				const chk = el('input', 'edit-check');
				chk.type = 'checkbox';
				chk.checked = selectedSet.has(opt.value) || selectedSet.has(opt.value.replace(/^cfg:/, ''));
				chk.disabled = !enabled;
				chk.addEventListener('change', function () {
					const next = toTypeUiValue(current);
					const cleanAlt = opt.value.replace(/^cfg:/, '');
					let nextTypes = next.types.filter(function (t) {
						return t !== opt.value && t !== cleanAlt;
					});
					if (chk.checked) {
						nextTypes.push(opt.value);
					}
					next.types = nextTypes;
					if ((opt.value === 'xs:string' || opt.value === 'String') && chk.checked && !next.stringQualifiers) {
						next.stringQualifiers = { length: 10, allowedLength: 'VARIABLE' };
					}
					if ((opt.value === 'xs:decimal' || opt.value === 'Number') && chk.checked && !next.numberQualifiers) {
						next.numberQualifiers = { digits: 10, fractionDigits: 0, allowedSign: 'ANY' };
					}
					if ((opt.value === 'xs:dateTime' || opt.value === 'Date') && chk.checked && !next.dateQualifiers) {
						next.dateQualifiers = { dateFractions: 'DATE' };
					}
					ctx.onChange(field, next);
				});
				left.appendChild(chk);
				left.appendChild(el('span', null, opt.label));
				row.appendChild(left);
				if (opt.hint) {
					row.appendChild(el('span', 'so-type-opt-hint', opt.hint));
				}
				listEl.appendChild(row);
			});
			if (shown === 0) {
				listEl.appendChild(el('div', 'empty', 'Подходящих типов не найдено.'));
			}
		}

		toggleBtn.addEventListener('click', function () {
			const hidden = pickerPanel.classList.toggle('hidden');
			toggleBtn.textContent = hidden ? 'Выбрать типы…' : 'Скрыть типы';
			if (!hidden) {
				renderOptionsList();
				searchInp.focus();
			}
		});
		searchInp.addEventListener('input', renderOptionsList);

		box.appendChild(pickerPanel);
		return box;
	}

	function renderLocalStringControl(field, value, enabled, ctx) {
		const box = el('div', 'so-localstring-box');
		const propKey = propKeyOf(field.path);
		const langsMap = (ctx.dto && ctx.dto.localStringProperties && ctx.dto.localStringProperties[propKey]) || [];
		const entries = Array.isArray(langsMap)
			? langsMap.map(function (e) {
				return { key: String(e.key || 'ru'), value: String(e.value || '') };
			})
			: [];
		const activeLang = ctx.editLanguage || (ctx.dto && ctx.dto.languageCode) || 'ru';

		const mainRow = el('div', 'so-localstring-main');
		const input = el('input', 'edit-input');
		input.type = 'text';
		input.value = typeof value === 'string' ? value : '';
		input.disabled = !enabled;
		input.addEventListener('change', function () {
			ctx.onLocalStringChange(field, activeLang, input.value);
		});
		mainRow.appendChild(input);

		const langBtn = el('button', 'so-mini-btn', '🌐 ' + (entries.length > 0 ? entries.length : 1));
		langBtn.type = 'button';
		langBtn.title = 'Редактировать локализованные строки по языкам';
		mainRow.appendChild(langBtn);
		box.appendChild(mainRow);

		const langsBox = el('div', 'so-localstring-langs hidden');
		function renderLangRows() {
			langsBox.replaceChildren();
			const list = entries.length > 0 ? entries : [{ key: activeLang, value: input.value }];
			list.forEach(function (entry, idx) {
				const row = el('div', 'so-localstring-row');
				const codeInp = el('input', 'edit-input');
				codeInp.type = 'text';
				codeInp.value = entry.key;
				codeInp.disabled = !enabled;
				codeInp.placeholder = 'ru';

				const valInp = el('input', 'edit-input');
				valInp.type = 'text';
				valInp.value = entry.value;
				valInp.disabled = !enabled;

				function commitRow() {
					const nextList = list.map(function (item, j) {
						return j === idx
							? { key: codeInp.value.trim() || 'ru', value: valInp.value }
							: item;
					});
					ctx.onLocalStringEntriesChange(field, nextList);
				}

				codeInp.addEventListener('change', commitRow);
				valInp.addEventListener('change', commitRow);

				const delBtn = el('button', 'so-mini-btn danger', '×');
				delBtn.type = 'button';
				delBtn.disabled = !enabled || list.length <= 1;
				delBtn.addEventListener('click', function () {
					const nextList = list.filter(function (_item, j) { return j !== idx; });
					ctx.onLocalStringEntriesChange(field, nextList);
				});

				row.appendChild(codeInp);
				row.appendChild(valInp);
				row.appendChild(delBtn);
				langsBox.appendChild(row);
			});

			const addRow = el('div', 'struct-add-row');
			const addBtn = el('button', 'struct-add-btn', '+ Язык');
			addBtn.type = 'button';
			addBtn.disabled = !enabled;
			addBtn.addEventListener('click', function () {
				const nextLang = list.some(function (x) { return x.key === 'en'; }) ? 'uk' : 'en';
				const nextList = list.concat([{ key: nextLang, value: '' }]);
				ctx.onLocalStringEntriesChange(field, nextList);
			});
			addRow.appendChild(addBtn);
			langsBox.appendChild(addRow);
		}

		langBtn.addEventListener('click', function () {
			const isHidden = langsBox.classList.toggle('hidden');
			if (!isHidden) {
				renderLangRows();
			}
		});

		box.appendChild(langsBox);
		return box;
	}

	function renderRefListControl(field, value, enabled, ctx) {
		const wrap = el('div', 'edit-ref-list');
		const selected = Array.isArray(value) ? value.map(String).filter(Boolean) : [];
		const allOpts = Array.isArray(field.options) ? field.options : [];
		const labelByVal = new Map();
		allOpts.forEach(function (o) {
			labelByVal.set(o.value, o);
		});

		const itemsBox = el('div', 'edit-ref-items');
		if (selected.length === 0) {
			itemsBox.appendChild(el('div', 'edit-ref-empty', '(список пуст)'));
		} else {
			selected.forEach(function (refVal, idx) {
				const row = el('div', 'edit-ref-item');
				const opt = labelByVal.get(refVal);
				const lbl = el('span', 'edit-ref-item-label', opt ? opt.label : refVal);
				lbl.title = refVal;
				row.appendChild(lbl);
				if (opt && opt.hint) {
					row.appendChild(el('span', 'edit-ref-item-hint', opt.hint));
				}
				const actions = el('span', 'edit-ref-item-actions');
				const upBtn = el('button', 'edit-ref-move', '↑');
				upBtn.type = 'button';
				upBtn.disabled = !enabled || idx === 0;
				upBtn.addEventListener('click', function () {
					const next = selected.slice();
					const tmp = next[idx - 1];
					next[idx - 1] = next[idx];
					next[idx] = tmp;
					ctx.onChange(field, next);
				});

				const downBtn = el('button', 'edit-ref-move', '↓');
				downBtn.type = 'button';
				downBtn.disabled = !enabled || idx === selected.length - 1;
				downBtn.addEventListener('click', function () {
					const next = selected.slice();
					const tmp = next[idx + 1];
					next[idx + 1] = next[idx];
					next[idx] = tmp;
					ctx.onChange(field, next);
				});

				const remBtn = el('button', 'edit-ref-remove', '×');
				remBtn.type = 'button';
				remBtn.disabled = !enabled;
				remBtn.addEventListener('click', function () {
					ctx.onChange(field, selected.filter(function (_x, j) { return j !== idx; }));
				});

				actions.appendChild(upBtn);
				actions.appendChild(downBtn);
				actions.appendChild(remBtn);
				row.appendChild(actions);
				itemsBox.appendChild(row);
			});
		}
		wrap.appendChild(itemsBox);

		const remaining = allOpts.filter(function (o) {
			return o.value && selected.indexOf(o.value) === -1;
		});
		if (enabled && remaining.length > 0) {
			const addSel = el('select', 'edit-ref-add-select');
			const ph = el('option', null, '+ Добавить…');
			ph.value = '';
			addSel.appendChild(ph);
			remaining.forEach(function (o) {
				const opt = el('option', null, o.hint ? o.label + ' (' + o.hint + ')' : o.label);
				opt.value = o.value;
				addSel.appendChild(opt);
			});
			addSel.addEventListener('change', function () {
				if (!addSel.value) {
					return;
				}
				ctx.onChange(field, selected.concat([addSel.value]));
			});
			wrap.appendChild(addSel);
		}
		return wrap;
	}

	function renderFieldControl(field, value, enabled, ctx) {
		switch (field.control) {
			case 'check': {
				const chk = el('input', 'edit-check');
				chk.type = 'checkbox';
				chk.checked = Boolean(value);
				chk.disabled = !enabled;
				chk.addEventListener('change', function () {
					ctx.onChange(field, chk.checked);
				});
				return chk;
			}
			case 'number': {
				const inp = el('input', 'edit-input');
				inp.type = 'number';
				inp.value = value !== undefined && value !== null ? String(value) : '';
				inp.disabled = !enabled;
				inp.addEventListener('change', function () {
					const num = inp.value === '' ? 0 : Number(inp.value);
					ctx.onChange(field, Number.isFinite(num) ? num : 0);
				});
				return inp;
			}
			case 'textarea': {
				const ta = el('textarea', 'edit-input edit-textarea');
				ta.rows = 3;
				ta.value = value !== undefined && value !== null ? String(value) : '';
				ta.disabled = !enabled;
				ta.addEventListener('change', function () {
					ctx.onChange(field, ta.value);
				});
				return ta;
			}
			case 'select':
			case 'ref': {
				const sel = el('select', 'edit-select');
				const opts = Array.isArray(field.options) ? field.options.slice() : [];
				const currentStr = value !== undefined && value !== null ? String(value) : '';
				if (field.clearable && !opts.some(function (o) { return o.value === ''; })) {
					opts.unshift({ value: '', label: '(не задано)' });
				}
				if (currentStr && !opts.some(function (o) { return o.value === currentStr; })) {
					opts.push({ value: currentStr, label: currentStr });
				}
				opts.forEach(function (o) {
					const opt = el('option', null, o.hint ? o.label + ' (' + o.hint + ')' : o.label);
					opt.value = o.value;
					sel.appendChild(opt);
				});
				sel.value = currentStr;
				sel.disabled = !enabled;
				sel.addEventListener('change', function () {
					ctx.onChange(field, sel.value);
				});
				return sel;
			}
			case 'multiEnum': {
				const box = el('div', 'so-multi-enum');
				const selected = Array.isArray(value) ? value.map(String) : [];
				const opts = Array.isArray(field.options) && field.options.length > 0
					? field.options
					: selected.map(function (v) { return { value: v, label: v }; });
				if (opts.length === 0) {
					box.appendChild(el('span', 'edit-static-empty', '(нет доступных значений)'));
				} else {
					opts.forEach(function (o) {
						const lbl = el('label', 'so-multi-enum-opt');
						const chk = el('input', 'edit-check');
						chk.type = 'checkbox';
						chk.checked = selected.indexOf(o.value) >= 0;
						chk.disabled = !enabled;
						chk.addEventListener('change', function () {
							const next = selected.filter(function (v) { return v !== o.value; });
							if (chk.checked) {
								next.push(o.value);
							}
							ctx.onChange(field, next);
						});
						lbl.appendChild(chk);
						lbl.appendChild(el('span', null, o.label));
						box.appendChild(lbl);
					});
				}
				return box;
			}
			case 'staticList': {
				const chips = el('div', 'edit-chips');
				const items = Array.isArray(field.items) ? field.items : (Array.isArray(value) ? value : []);
				if (items.length === 0) {
					chips.appendChild(el('span', 'edit-static-empty', '(пусто)'));
				} else {
					items.forEach(function (item) {
						chips.appendChild(el('span', 'edit-chip', String(item)));
					});
				}
				return chips;
			}
			case 'type':
				return renderTypePicker(field, value, enabled, ctx);
			case 'localString':
				return renderLocalStringControl(field, value, enabled, ctx);
			case 'refList':
				return renderRefListControl(field, value, enabled, ctx);
			case 'moduleLink': {
				const modKey = propKeyOf(field.feature || field.path);
				const modInfo = (ctx.modules || []).find(function (m) {
					return m.key === modKey;
				});
				const labelText = modInfo
					? (modInfo.exists ? 'Открыть ' + modInfo.label : 'Создать и открыть ' + modInfo.label)
					: 'Открыть модуль';
				const btn = el('button', 'edit-module-link', labelText);
				btn.type = 'button';
				btn.addEventListener('click', function () {
					ctx.onAction('openModule', { moduleKey: modKey });
				});
				return btn;
			}
			case 'codePreview': {
				const pre = el('pre', 'code', value !== undefined && value !== null ? String(value) : '');
				return pre;
			}
			case 'action': {
				const key = propKeyOf(field.path);
				const btn = el('button', 'ghost-btn', field.label || 'Открыть');
				btn.type = 'button';
				btn.disabled = field.enabled === false;
				btn.addEventListener('click', function () {
					ctx.onAction('fieldAction', { path: field.path, key: key });
				});
				return btn;
			}
			default: {
				const inp = el('input', 'edit-input');
				inp.type = 'text';
				inp.value = value !== undefined && value !== null ? String(value) : '';
				inp.disabled = !enabled;
				inp.addEventListener('change', function () {
					ctx.onChange(field, inp.value);
				});
				return inp;
			}
		}
	}

	function renderFieldRow(field, value, ctx) {
		const enabled = isFieldEnabled(field, ctx.dto);
		const matchingIssues = (ctx.issues || []).filter(function (iss) {
			return iss.path && (iss.path === field.path || iss.path === propKeyOf(field.path));
		});
		const primaryIssue = field.diagnostic || matchingIssues[0];
		const isDirty = ctx.dirtyPaths && ctx.dirtyPaths.has(field.path);

		let rowClass = 'so-field-row';
		if (isDirty) {
			rowClass += ' edit-row-changed';
		}
		if (primaryIssue) {
			rowClass += primaryIssue.severity === 'error' ? ' has-error' : ' has-warning';
		}
		if (ctx.focusedPath && ctx.focusedPath === field.path) {
			rowClass += ' is-focused';
		}

		const row = el('div', rowClass);
		row.dataset.fieldPath = field.path;

		const metaCol = el('div', 'so-field-meta');
		const labelLine = el('div', 'so-field-label-line');
		const lbl = el('label', 'edit-label', field.label);
		lbl.title = field.path;
		labelLine.appendChild(lbl);

		const cfePill = renderCfeStatePill(field, ctx);
		if (cfePill) {
			labelLine.appendChild(cfePill);
		}
		metaCol.appendChild(labelLine);

		if (field.disabledReason && !enabled) {
			metaCol.appendChild(el('span', 'so-field-hint', field.disabledReason));
		}
		row.appendChild(metaCol);

		const ctrlCol = el('div', 'edit-control');
		ctrlCol.appendChild(renderFieldControl(field, value, enabled, ctx));
		if (primaryIssue) {
			const diagEl = el(
				'div',
				'so-field-diag' + (primaryIssue.severity === 'warning' ? ' is-warning' : ''),
				primaryIssue.message
			);
			ctrlCol.appendChild(diagEl);
		}
		row.appendChild(ctrlCol);

		return row;
	}

	function renderContentMatrixTab(dto, ctx) {
		const wrap = el('div', 'so-matrix-wrap');
		const toolbar = el('div', 'so-matrix-toolbar');
		const filterInp = el('input', 'edit-input so-search-input');
		filterInp.type = 'search';
		filterInp.placeholder = 'Фильтр объектов состава...';
		toolbar.appendChild(filterInp);

		const candidates = Array.isArray(ctx.contentCandidates) ? ctx.contentCandidates : [];
		const isExchangePlan = ctx.objectKind === 'exchangePlan' || ctx.objectType === 'ExchangePlan';
		const isCommonAttr = ctx.objectKind === 'commonAttribute' || ctx.objectType === 'CommonAttribute';

		const currentRefs = new Set(Array.isArray(dto.contentRefs) ? dto.contentRefs : []);
		const exchangeMap = new Map();
		if (Array.isArray(dto.exchangePlanContent)) {
			dto.exchangePlanContent.forEach(function (item) {
				exchangeMap.set(item.mdObject, item.autoRecord || 'ALLOW');
			});
		}
		const memberUseMap = new Map();
		if (Array.isArray(dto.contentMembers)) {
			dto.contentMembers.forEach(function (item) {
				memberUseMap.set(item.mdObject, item.use || 'USE');
			});
		}

		const countBadge = el('span', 'agy-pill is-accent', 'Выбрано: ' + (isExchangePlan ? exchangeMap.size : (isCommonAttr && memberUseMap.size ? memberUseMap.size : currentRefs.size)));
		toolbar.appendChild(countBadge);
		wrap.appendChild(toolbar);

		const scroll = el('div', 'so-table-scroll');
		const table = el('table', 'data-table');
		const thead = el('thead');
		const htr = el('tr');
		htr.appendChild(el('th', null, 'Вкл.'));
		htr.appendChild(el('th', null, 'Объект метаданных'));
		htr.appendChild(el('th', null, 'Вид'));
		if (isExchangePlan) {
			htr.appendChild(el('th', null, 'Авторегистрация'));
		} else if (isCommonAttr) {
			htr.appendChild(el('th', null, 'Использование'));
		}
		thead.appendChild(htr);
		table.appendChild(thead);

		const tbody = el('tbody');
		table.appendChild(tbody);
		scroll.appendChild(table);
		wrap.appendChild(scroll);

		function renderRows() {
			const q = filterInp.value.trim().toLowerCase();
			tbody.replaceChildren();
			const rowsData = [];
			candidates.forEach(function (grp) {
				(grp.items || []).forEach(function (it) {
					rowsData.push({
						ref: it.ref,
						name: it.name,
						groupLabel: grp.label || grp.group || '',
					});
				});
			});
			// Preserve entries present in DTO even if missing from candidates
			const knownRefs = new Set(rowsData.map(function (r) { return r.ref; }));
			currentRefs.forEach(function (r) {
				if (!knownRefs.has(r)) {
					rowsData.push({ ref: r, name: r, groupLabel: 'В файле' });
				}
			});
			exchangeMap.forEach(function (_v, r) {
				if (!knownRefs.has(r)) {
					rowsData.push({ ref: r, name: r, groupLabel: 'В файле' });
				}
			});

			let rendered = 0;
			rowsData.forEach(function (item) {
				if (q && item.ref.toLowerCase().indexOf(q) === -1 && item.name.toLowerCase().indexOf(q) === -1 && item.groupLabel.toLowerCase().indexOf(q) === -1) {
					return;
				}
				rendered += 1;
				const tr = el('tr');
				const checked = isExchangePlan
					? exchangeMap.has(item.ref)
					: (isCommonAttr && memberUseMap.size > 0 ? memberUseMap.has(item.ref) : currentRefs.has(item.ref));

				const tdChk = el('td');
				const chk = el('input', 'edit-check');
				chk.type = 'checkbox';
				chk.checked = checked;
				chk.disabled = Boolean(ctx.isReadonlyAll);
				chk.addEventListener('change', function () {
					if (isExchangePlan) {
						const nextList = Array.isArray(dto.exchangePlanContent) ? dto.exchangePlanContent.slice() : [];
						const filtered = nextList.filter(function (x) { return x.mdObject !== item.ref; });
						if (chk.checked) {
							filtered.push({ mdObject: item.ref, autoRecord: 'ALLOW' });
						}
						ctx.onContentMatrixChange('exchangePlanContent', filtered);
					} else if (isCommonAttr) {
						const nextMembers = Array.isArray(dto.contentMembers) ? dto.contentMembers.slice() : [];
						const filtered = nextMembers.filter(function (x) { return x.mdObject !== item.ref; });
						if (chk.checked) {
							filtered.push({ mdObject: item.ref, use: 'USE' });
						}
						ctx.onContentMatrixChange('contentMembers', filtered);
					} else {
						const nextRefs = Array.isArray(dto.contentRefs) ? dto.contentRefs.slice() : [];
						const filtered = nextRefs.filter(function (r) { return r !== item.ref; });
						if (chk.checked) {
							filtered.push(item.ref);
						}
						ctx.onContentMatrixChange('contentRefs', filtered);
					}
				});
				tdChk.appendChild(chk);
				tr.appendChild(tdChk);
				tr.appendChild(el('td', null, item.name));
				tr.appendChild(el('td', null, item.groupLabel));

				if (isExchangePlan) {
					const tdMode = el('td');
					const sel = el('select', 'edit-select');
					sel.disabled = !checked || Boolean(ctx.isReadonlyAll);
					[
						{ value: 'ALLOW', label: 'Разрешить' },
						{ value: 'DENY', label: 'Запретить' },
					].forEach(function (o) {
						const opt = el('option', null, o.label);
						opt.value = o.value;
						sel.appendChild(opt);
					});
					sel.value = (exchangeMap.get(item.ref) || 'ALLOW').toUpperCase() === 'DENY' ? 'DENY' : 'ALLOW';
					sel.addEventListener('change', function () {
						const nextList = (Array.isArray(dto.exchangePlanContent) ? dto.exchangePlanContent : []).map(function (x) {
							return x.mdObject === item.ref ? { mdObject: x.mdObject, autoRecord: sel.value } : x;
						});
						ctx.onContentMatrixChange('exchangePlanContent', nextList);
					});
					tdMode.appendChild(sel);
					tr.appendChild(tdMode);
				} else if (isCommonAttr) {
					const tdUse = el('td');
					const sel = el('select', 'edit-select');
					sel.disabled = !checked || Boolean(ctx.isReadonlyAll);
					[
						{ value: 'USE', label: 'Использовать' },
						{ value: 'DONT_USE', label: 'Не использовать' },
					].forEach(function (o) {
						const opt = el('option', null, o.label);
						opt.value = o.value;
						sel.appendChild(opt);
					});
					sel.value = (memberUseMap.get(item.ref) || 'USE').toUpperCase() === 'DONT_USE' ? 'DONT_USE' : 'USE';
					sel.addEventListener('change', function () {
						const nextList = (Array.isArray(dto.contentMembers) ? dto.contentMembers : []).map(function (x) {
							return x.mdObject === item.ref ? { mdObject: x.mdObject, use: sel.value } : x;
						});
						ctx.onContentMatrixChange('contentMembers', nextList);
					});
					tdUse.appendChild(sel);
					tr.appendChild(tdUse);
				}
				tbody.appendChild(tr);
			});
			if (rendered === 0) {
				const tr = el('tr');
				const td = el('td', 'empty', 'Объекты состава не найдены.');
				td.colSpan = isExchangePlan || isCommonAttr ? 4 : 3;
				tr.appendChild(td);
				tbody.appendChild(tr);
			}
		}

		filterInp.addEventListener('input', renderRows);
		renderRows();
		return wrap;
	}

	function renderStandardAttributesTab(dto, ctx) {
		const list = Array.isArray(dto.standardAttributes) ? dto.standardAttributes : [];
		if (list.length === 0) {
			return el('div', 'empty', 'Стандартные реквизиты не переопределены в данном файле .mdo.');
		}
		const scroll = el('div', 'so-table-scroll');
		const table = el('table', 'data-table');
		const thead = el('thead');
		const htr = el('tr');
		['Имя', 'Синоним', 'Проверка заполнения', 'История данных', 'Формат', 'Комментарий'].forEach(function (h) {
			htr.appendChild(el('th', null, h));
		});
		thead.appendChild(htr);
		table.appendChild(thead);

		const tbody = el('tbody');
		list.forEach(function (sa, idx) {
			const tr = el('tr');
			tr.appendChild(el('td', null, sa.name));

			const tdSyn = el('td');
			const synInp = el('input', 'edit-input');
			synInp.type = 'text';
			synInp.value = sa.synonym || '';
			synInp.disabled = Boolean(ctx.isReadonlyAll);
			synInp.addEventListener('change', function () {
				ctx.onStandardAttributeChange(idx, 'synonym', synInp.value);
			});
			tdSyn.appendChild(synInp);
			tr.appendChild(tdSyn);

			const tdFill = el('td');
			const fillSel = el('select', 'edit-select');
			fillSel.disabled = Boolean(ctx.isReadonlyAll);
			[
				{ value: '', label: '(по умолчанию)' },
				{ value: 'DontCheck', label: 'Не проверять' },
				{ value: 'ShowError', label: 'Выдавать ошибку' },
			].forEach(function (o) {
				const opt = el('option', null, o.label);
				opt.value = o.value;
				fillSel.appendChild(opt);
			});
			fillSel.value = sa.fillChecking || '';
			fillSel.addEventListener('change', function () {
				ctx.onStandardAttributeChange(idx, 'fillChecking', fillSel.value);
			});
			tdFill.appendChild(fillSel);
			tr.appendChild(tdFill);

			const tdDh = el('td');
			const dhSel = el('select', 'edit-select');
			dhSel.disabled = Boolean(ctx.isReadonlyAll);
			[
				{ value: '', label: '(по умолчанию)' },
				{ value: 'Use', label: 'Использовать' },
				{ value: 'DontUse', label: 'Не использовать' },
			].forEach(function (o) {
				const opt = el('option', null, o.label);
				opt.value = o.value;
				dhSel.appendChild(opt);
			});
			dhSel.value = sa.dataHistory || '';
			dhSel.addEventListener('change', function () {
				ctx.onStandardAttributeChange(idx, 'dataHistory', dhSel.value);
			});
			tdDh.appendChild(dhSel);
			tr.appendChild(tdDh);

			const tdFmt = el('td');
			const fmtInp = el('input', 'edit-input');
			fmtInp.type = 'text';
			fmtInp.value = sa.format || '';
			fmtInp.disabled = Boolean(ctx.isReadonlyAll);
			fmtInp.addEventListener('change', function () {
				ctx.onStandardAttributeChange(idx, 'format', fmtInp.value);
			});
			tdFmt.appendChild(fmtInp);
			tr.appendChild(tdFmt);

			const tdCmt = el('td');
			const cmtInp = el('input', 'edit-input');
			cmtInp.type = 'text';
			cmtInp.value = sa.comment || '';
			cmtInp.disabled = Boolean(ctx.isReadonlyAll);
			cmtInp.addEventListener('change', function () {
				ctx.onStandardAttributeChange(idx, 'comment', cmtInp.value);
			});
			tdCmt.appendChild(cmtInp);
			tr.appendChild(tdCmt);

			tbody.appendChild(tr);
		});
		table.appendChild(tbody);
		scroll.appendChild(table);
		return scroll;
	}

	function buildChildFields(childKind, item) {
		const fields = [
			{ path: 'name', label: 'Имя', control: 'text', readonly: false },
			{ path: 'synonym', label: 'Синоним', control: 'text' },
			{ path: 'comment', label: 'Комментарий', control: 'text' },
		];
		if (childKind === 'attribute' || childKind === 'tabularAttribute' || childKind === 'dimension' || childKind === 'resource' || childKind === 'addressingAttribute' || childKind === 'command') {
			fields.push({ path: 'type', label: 'Тип', control: 'type' });
		}
		if (childKind === 'attribute' || childKind === 'tabularAttribute' || childKind === 'dimension' || childKind === 'resource' || childKind === 'addressingAttribute') {
			fields.push(
				{
					path: 'scalars.fillChecking',
					label: 'Проверка заполнения',
					control: 'select',
					clearable: true,
					options: [
						{ value: 'DontCheck', label: 'Не проверять' },
						{ value: 'ShowError', label: 'Выдавать ошибку' },
					],
				},
				{
					path: 'scalars.indexing',
					label: 'Индексировать',
					control: 'select',
					clearable: true,
					options: [
						{ value: 'DontIndex', label: 'Не индексировать' },
						{ value: 'Index', label: 'Индексировать' },
						{ value: 'IndexWithAdditionalOrder', label: 'Индексировать с доп. упорядочиванием' },
					],
				},
				{
					path: 'scalars.fullTextSearch',
					label: 'Полнотекстовый поиск',
					control: 'select',
					clearable: true,
					options: [
						{ value: 'Use', label: 'Использовать' },
						{ value: 'DontUse', label: 'Не использовать' },
					],
				}
			);
		}
		if (childKind === 'attribute') {
			fields.push({
				path: 'scalars.use',
				label: 'Использование',
				control: 'select',
				clearable: true,
				options: [
					{ value: 'ForItem', label: 'Для элемента' },
					{ value: 'ForFolder', label: 'Для группы' },
					{ value: 'ForFolderAndItem', label: 'Для группы и элемента' },
				],
			});
		}
		if (childKind === 'form') {
			fields.push({
				path: 'scalars.formType',
				label: 'Тип формы',
				control: 'select',
				clearable: true,
				options: [
					{ value: 'Managed', label: 'Управляемая' },
					{ value: 'Ordinary', label: 'Обычная' },
				],
			});
		}
		if (childKind === 'template') {
			fields.push({
				path: 'scalars.templateType',
				label: 'Тип макета',
				control: 'select',
				clearable: false,
				options: [
					{ value: 'SPREADSHEET_DOCUMENT', label: 'Табличный документ' },
					{ value: 'BINARY_DATA', label: 'Двоичные данные' },
					{ value: 'ACTIVE_DOCUMENT', label: 'Active document' },
					{ value: 'HTML_DOCUMENT', label: 'HTML-документ' },
					{ value: 'TEXT_DOCUMENT', label: 'Текстовый документ' },
					{ value: 'GEOGRAPHICAL_SCHEMA', label: 'Географическая схема' },
					{ value: 'GRAPHICAL_SCHEMA', label: 'Графическая схема' },
					{ value: 'DATA_COMPOSITION_SCHEMA', label: 'Схема компоновки данных' },
					{ value: 'DATA_COMPOSITION_APPEARANCE_TEMPLATE', label: 'Макет оформления компоновки данных' },
					{ value: 'ADD_IN', label: 'Внешняя компонента' },
				],
			});
		}
		if (childKind === 'urlTemplate') {
			fields.push({ path: 'scalars.template', label: 'Шаблон URL', control: 'text' });
		}
		if (childKind === 'command') {
			fields.push(
				{ path: 'scalars.group', label: 'Группа команд', control: 'text' },
				{ path: 'scalars.modifiesData', label: 'Изменяет данные', control: 'check' }
			);
		}
		// Include any extra scalar properties already parsed from .mdo
		if (item && item.scalars && typeof item.scalars === 'object') {
			const known = new Set(fields.map(function (f) { return propKeyOf(f.path); }));
			Object.keys(item.scalars).forEach(function (k) {
				if (known.has(k) || k === 'uuid' || k.startsWith('#') || k.startsWith('@_')) {
					return;
				}
				const val = item.scalars[k];
				fields.push({
					path: 'scalars.' + k,
					label: k,
					control: typeof val === 'boolean' ? 'check' : (typeof val === 'number' ? 'number' : 'text'),
				});
			});
		}
		return fields;
	}

	function renderChildMasterDetail(tab, dto, ctx) {
		const spec = tab.childSection || {
			kind: 'attribute',
			collectionKey: 'attributes',
			title: tab.title,
			itemTitle: 'Элемент',
			reorderable: true,
		};
		const collectionKey = spec.collectionKey;
		const items = Array.isArray(dto[collectionKey]) ? dto[collectionKey] : [];
		const canMutate = !ctx.isReadonlyAll && spec.kind !== 'standardAttribute';

		const split = el('div', 'so-md-split');
		const listPane = el('div', 'so-md-list-pane');
		const detailPane = el('div', 'so-md-detail-pane');

		const head = el('div', 'so-md-pane-head');
		head.appendChild(el('span', null, spec.title + ' (' + items.length + ')'));

		const toolbar = el('div', 'so-md-toolbar');
		let newTemplateTypeSelect = null;
		if (spec.kind === 'template') {
			newTemplateTypeSelect = el('select', 'edit-select');
			newTemplateTypeSelect.disabled = !canMutate;
			[
				['SPREADSHEET_DOCUMENT', 'Табличный документ'],
				['DATA_COMPOSITION_SCHEMA', 'СКД'],
				['TEXT_DOCUMENT', 'Текст'],
				['HTML_DOCUMENT', 'HTML'],
				['BINARY_DATA', 'Двоичные данные'],
				['ACTIVE_DOCUMENT', 'Active document'],
				['GEOGRAPHICAL_SCHEMA', 'Геосхема'],
				['GRAPHICAL_SCHEMA', 'Графсхема'],
				['DATA_COMPOSITION_APPEARANCE_TEMPLATE', 'Оформление СКД'],
				['ADD_IN', 'Внешняя компонента'],
			].forEach(function (pair) {
				const opt = el('option', null, pair[1]);
				opt.value = pair[0];
				newTemplateTypeSelect.appendChild(opt);
			});
			newTemplateTypeSelect.value = 'SPREADSHEET_DOCUMENT';
			toolbar.appendChild(newTemplateTypeSelect);
		}
		const addBtn = el('button', 'so-mini-btn', '+ Добавить');
		addBtn.type = 'button';
		addBtn.disabled = !canMutate;
		addBtn.addEventListener('click', function () {
			const payload = { childKind: spec.kind, collectionKey: collectionKey };
			if (newTemplateTypeSelect) {
				payload.templateType = newTemplateTypeSelect.value || 'SPREADSHEET_DOCUMENT';
			}
			ctx.onChildAction('add', payload);
		});
		toolbar.appendChild(addBtn);
		head.appendChild(toolbar);
		listPane.appendChild(head);

		const filterBox = el('div', 'so-md-filter');
		const filterInp = el('input', 'edit-input');
		filterInp.type = 'search';
		filterInp.placeholder = 'Фильтр...';
		filterInp.value = ctx.childFilter || '';
		filterBox.appendChild(filterInp);
		listPane.appendChild(filterBox);

		const listBody = el('div', 'so-md-items');
		listPane.appendChild(listBody);

		function selectedItem() {
			if (!items.length) {
				return null;
			}
			const found = items.find(function (it) { return it.name === ctx.selectedChildName; });
			return found || items[0];
		}

		function renderList() {
			const q = filterInp.value.trim().toLowerCase();
			listBody.replaceChildren();
			const active = selectedItem();
			let countShown = 0;

			items.forEach(function (item, idx) {
				const nameStr = String(item.name || '');
				const synStr = String(item.synonym || '');
				if (q && nameStr.toLowerCase().indexOf(q) === -1 && synStr.toLowerCase().indexOf(q) === -1) {
					return;
				}
				countShown += 1;
				const isSel = active && active.name === item.name;
				const row = el('div', 'so-md-row' + (isSel ? ' is-selected' : ''));
				row.addEventListener('click', function () {
					ctx.onSelectChild(collectionKey, item.name);
				});

				const main = el('div', 'so-md-row-main');
				main.appendChild(el('div', 'so-md-row-name', nameStr || '(без имени)'));
				const subParts = [];
				if (synStr && synStr !== nameStr) {
					subParts.push(synStr);
				}
				if (item.type && Array.isArray(item.type.types) && item.type.types.length > 0) {
					subParts.push(item.type.types.map(function (t) {
						return String(t).replace(/^cfg:/, '');
					}).join(', '));
				}
				if (subParts.length > 0) {
					main.appendChild(el('div', 'so-md-row-sub', subParts.join(' · ')));
				}
				row.appendChild(main);

				if (canMutate) {
					const acts = el('div', 'so-md-row-actions');
					if (spec.reorderable !== false) {
						const up = el('button', 'so-mini-btn', '↑');
						up.type = 'button';
						up.title = 'Переместить вверх';
						up.disabled = idx === 0;
						up.addEventListener('click', function (ev) {
							ev.stopPropagation();
							ctx.onChildAction('moveUp', { childKind: spec.kind, collectionKey: collectionKey, name: item.name, index: idx });
						});
						const dn = el('button', 'so-mini-btn', '↓');
						dn.type = 'button';
						dn.title = 'Переместить вниз';
						dn.disabled = idx === items.length - 1;
						dn.addEventListener('click', function (ev) {
							ev.stopPropagation();
							ctx.onChildAction('moveDown', { childKind: spec.kind, collectionKey: collectionKey, name: item.name, index: idx });
						});
						acts.appendChild(up);
						acts.appendChild(dn);
					}
					const dup = el('button', 'so-mini-btn', '⧉');
					dup.type = 'button';
					dup.title = 'Дублировать';
					dup.addEventListener('click', function (ev) {
						ev.stopPropagation();
						ctx.onChildAction('duplicate', { childKind: spec.kind, collectionKey: collectionKey, name: item.name });
					});
					const del = el('button', 'so-mini-btn danger', '×');
					del.type = 'button';
					del.title = 'Удалить';
					del.addEventListener('click', function (ev) {
						ev.stopPropagation();
						ctx.onChildAction('delete', { childKind: spec.kind, collectionKey: collectionKey, name: item.name });
					});
					acts.appendChild(dup);
					acts.appendChild(del);
					row.appendChild(acts);
				}

				listBody.appendChild(row);
			});

			if (countShown === 0) {
				listBody.appendChild(el('div', 'empty', items.length === 0 ? 'Элементов нет.' : 'Совпадений не найдено.'));
			}
		}

		function renderDetail() {
			detailPane.replaceChildren();
			const active = selectedItem();
			if (!active) {
				detailPane.appendChild(el('div', 'empty', 'Выберите элемент слева или нажмите «+ Добавить».'));
				return;
			}
			const dHead = el('div', 'so-md-detail-head');
			dHead.appendChild(el('strong', null, spec.itemTitle + ': ' + active.name));
			const dActions = el('div', 'so-md-toolbar');
			if (spec.kind === 'form') {
				const openFormBtn = el('button', 'ghost-btn', 'Открыть форму');
				openFormBtn.type = 'button';
				openFormBtn.addEventListener('click', function () {
					ctx.onAction('openForm', { name: active.name });
				});
				dActions.appendChild(openFormBtn);
			} else if (spec.kind === 'template') {
				const openTplBtn = el('button', 'ghost-btn', 'Открыть макет');
				openTplBtn.type = 'button';
				openTplBtn.addEventListener('click', function () {
					ctx.onAction('openTemplate', { name: active.name });
				});
				dActions.appendChild(openTplBtn);
				const tplTypeStr = String((active.scalars && active.scalars.templateType) || active.templateType || '').toUpperCase();
				if (
					(ctx.objectType === 'Report' || ctx.objectType === 'ExternalReport') &&
					(tplTypeStr === 'DATA_COMPOSITION_SCHEMA' || tplTypeStr === 'DATACOMPOSITIONSCHEMA')
				) {
					const mainDcsBtn = el('button', 'ghost-btn', 'Назначить основной СКД');
					mainDcsBtn.type = 'button';
					mainDcsBtn.addEventListener('click', function () {
						ctx.onAction('setMainDataCompositionSchema', { name: active.name });
					});
					dActions.appendChild(mainDcsBtn);
				}
			} else if (spec.kind === 'command') {
				const openModBtn = el('button', 'ghost-btn', 'Модуль команды');
				openModBtn.type = 'button';
				openModBtn.addEventListener('click', function () {
					ctx.onAction('openCommandModule', { name: active.name });
				});
				dActions.appendChild(openModBtn);
			}
			dHead.appendChild(dActions);
			detailPane.appendChild(dHead);

			const childFields = buildChildFields(spec.kind, active);
			const fieldsWrap = el('div', 'edit-fields');
			childFields.forEach(function (cf) {
				const val = cf.path === 'name'
					? active.name
					: (cf.path === 'synonym'
						? active.synonym
						: (cf.path === 'comment'
							? active.comment
							: (cf.path === 'type' ? active.type : readPath(active, cf.path))));
				const childCtx = Object.assign({}, ctx, {
					isExtension: false,
					focusedPath: null,
					onChange: function (_f, nextVal) {
						ctx.onChildFieldChange(spec.kind, collectionKey, active.name, cf.path, nextVal);
					},
				});
				fieldsWrap.appendChild(renderFieldRow(cf, val, childCtx));
			});
			detailPane.appendChild(fieldsWrap);

			// Nested collection (e.g. TabularSection.attributes, WebService.operations.parameters, HTTPService.urlTemplates.methods, etc.)
			if (spec.nestedCollectionKey) {
				const nestedKey = spec.nestedCollectionKey;
				const nestedMetaByParent = {
					tabularSection: { kind: 'tabularAttribute', title: 'Реквизиты табличной части', addLabel: '+ Колонка', showType: true },
					operation: { kind: 'operationParameter', title: 'Параметры операции', addLabel: '+ Параметр', showType: true },
					urlTemplate: { kind: 'httpMethod', title: 'Методы HTTP', addLabel: '+ Метод', showType: false },
					table: { kind: 'tableField', title: 'Поля таблицы', addLabel: '+ Поле', showType: true },
					cube: { kind: 'dimensionTable', title: 'Таблицы измерений', addLabel: '+ Таблица', showType: false },
				};
				const nestedMetaByKey = {
					attributes: nestedMetaByParent.tabularSection,
					parameters: nestedMetaByParent.operation,
					methods: nestedMetaByParent.urlTemplate,
					fields: nestedMetaByParent.table,
					dimensionTables: nestedMetaByParent.cube,
				};
				const nestedMeta = nestedMetaByParent[spec.kind] || nestedMetaByKey[nestedKey] || {
					kind: 'tabularAttribute',
					title: 'Вложенные элементы',
					addLabel: '+ Добавить',
					showType: false,
				};
				const nestedKind = nestedMeta.kind;
				const nestedItems = Array.isArray(active[nestedKey]) ? active[nestedKey] : [];
				const nestedBox = el('div', 'so-nested-box');
				const nHead = el('div', 'so-md-pane-head');
				nHead.appendChild(el('span', null, nestedMeta.title + ' (' + nestedItems.length + ')'));
				const nAddBtn = el('button', 'so-mini-btn', nestedMeta.addLabel);
				nAddBtn.type = 'button';
				nAddBtn.disabled = !canMutate;
				nAddBtn.addEventListener('click', function () {
					ctx.onChildAction('addNested', {
						childKind: nestedKind,
						collectionKey: nestedKey,
						parentCollectionKey: collectionKey,
						nestedCollectionKey: nestedKey,
						tabularName: active.name,
					});
				});
				nHead.appendChild(nAddBtn);
				nestedBox.appendChild(nHead);

				if (nestedItems.length === 0) {
					nestedBox.appendChild(el('div', 'empty', 'Вложенных элементов нет.'));
				} else {
					const tbl = el('table', 'data-table');
					const th = el('thead');
					const htr = el('tr');
					const colHeaders = nestedMeta.showType
						? ['Имя', 'Синоним', 'Тип', 'Действия']
						: ['Имя', 'Синоним', 'Действия'];
					colHeaders.forEach(function (h) {
						htr.appendChild(el('th', null, h));
					});
					th.appendChild(htr);
					tbl.appendChild(th);
					const tb = el('tbody');
					nestedItems.forEach(function (ni, nIdx) {
						const tr = el('tr');
						const tdN = el('td');
						const inpN = el('input', 'edit-input');
						inpN.type = 'text';
						inpN.value = ni.name || '';
						inpN.disabled = !canMutate;
						inpN.addEventListener('change', function () {
							ctx.onNestedChildFieldChange(nestedKind, active.name, ni.name, 'name', inpN.value, {
								parentCollectionKey: collectionKey,
								nestedCollectionKey: nestedKey,
							});
						});
						tdN.appendChild(inpN);
						tr.appendChild(tdN);

						const tdS = el('td');
						const inpS = el('input', 'edit-input');
						inpS.type = 'text';
						inpS.value = ni.synonym || '';
						inpS.disabled = !canMutate;
						inpS.addEventListener('change', function () {
							ctx.onNestedChildFieldChange(nestedKind, active.name, ni.name, 'synonym', inpS.value, {
								parentCollectionKey: collectionKey,
								nestedCollectionKey: nestedKey,
							});
						});
						tdS.appendChild(inpS);
						tr.appendChild(tdS);

						if (nestedMeta.showType) {
							const tdT = el('td');
							tdT.appendChild(renderTypePicker({ path: 'type', label: 'Тип', control: 'type' }, ni.type, canMutate, Object.assign({}, ctx, {
								onChange: function (_f, nextType) {
									ctx.onNestedChildFieldChange(nestedKind, active.name, ni.name, 'type', nextType, {
										parentCollectionKey: collectionKey,
										nestedCollectionKey: nestedKey,
									});
								},
							})));
							tr.appendChild(tdT);
						}

						const tdA = el('td');
						const actWrap = el('div', 'so-md-row-actions');
						const upN = el('button', 'so-mini-btn', '↑');
						upN.type = 'button';
						upN.disabled = !canMutate || nIdx === 0;
						upN.addEventListener('click', function () {
							ctx.onChildAction('moveUpNested', {
								childKind: nestedKind,
								parentCollectionKey: collectionKey,
								nestedCollectionKey: nestedKey,
								tabularName: active.name,
								name: ni.name,
								index: nIdx,
							});
						});
						const dnN = el('button', 'so-mini-btn', '↓');
						dnN.type = 'button';
						dnN.disabled = !canMutate || nIdx === nestedItems.length - 1;
						dnN.addEventListener('click', function () {
							ctx.onChildAction('moveDownNested', {
								childKind: nestedKind,
								parentCollectionKey: collectionKey,
								nestedCollectionKey: nestedKey,
								tabularName: active.name,
								name: ni.name,
								index: nIdx,
							});
						});
						const delN = el('button', 'so-mini-btn danger', '×');
						delN.type = 'button';
						delN.disabled = !canMutate;
						delN.addEventListener('click', function () {
							ctx.onChildAction('deleteNested', {
								childKind: nestedKind,
								parentCollectionKey: collectionKey,
								nestedCollectionKey: nestedKey,
								tabularName: active.name,
								name: ni.name,
							});
						});
						actWrap.appendChild(upN);
						actWrap.appendChild(dnN);
						actWrap.appendChild(delN);
						tdA.appendChild(actWrap);
						tr.appendChild(tdA);
						tb.appendChild(tr);
					});
					tbl.appendChild(tb);
					nestedBox.appendChild(tbl);
				}
				detailPane.appendChild(nestedBox);
			}
		}

		filterInp.addEventListener('input', function () {
			ctx.setChildFilter(filterInp.value);
			renderList();
		});

		renderList();
		renderDetail();
		split.appendChild(listPane);
		split.appendChild(detailPane);
		return split;
	}

	globalScope.StudioObjectWidgets = {
		el: el,
		readPath: readPath,
		propKeyOf: propKeyOf,
		renderFieldRow: renderFieldRow,
		renderContentMatrixTab: renderContentMatrixTab,
		renderStandardAttributesTab: renderStandardAttributesTab,
		renderChildMasterDetail: renderChildMasterDetail,
	};
})(window);
