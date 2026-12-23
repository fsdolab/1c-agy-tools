const vscodeApi = acquireVsCodeApi();
const sheetState = (() => {
	try {
		return JSON.parse(document.body.dataset.sheetState || '{}');
	} catch {
		return {};
	}
})();
for (const col of document.querySelectorAll('col[data-col-width]')) {
	if (col.dataset.colWidth) {
		col.style.width = col.dataset.colWidth + 'px';
	}
}
for (const tr of document.querySelectorAll('tr[data-row-height]')) {
	if (tr.dataset.rowHeight) {
		tr.style.height = tr.dataset.rowHeight + 'px';
	}
}
for (const td of document.querySelectorAll('td[data-cell-style]')) {
	if (td.dataset.cellStyle) {
		td.style.cssText = td.dataset.cellStyle;
	}
}
const areas = sheetState.areas || [];
const rowCount = sheetState.rowCount || 0;
const columnCount = sheetState.columnCount || 0;
const saved = vscodeApi.getState() || {};

function remember(patch) {
	vscodeApi.setState(Object.assign({}, vscodeApi.getState() || {}, patch));
}

function clearClass(className) {
	for (const node of document.querySelectorAll('.' + className)) {
		node.classList.remove(className);
	}
}

function clamp(val, min, max) {
	return Math.max(min, Math.min(max, val));
}

function cellEl(row, col) {
	return document.querySelector('td[data-row="' + row + '"][data-col="' + col + '"]');
}

function normalizedRange() {
	const r1 = clamp(sel.r1, 0, Math.max(0, rowCount - 1));
	const r2 = clamp(sel.r2, 0, Math.max(0, rowCount - 1));
	const c1 = clamp(sel.c1, 0, Math.max(0, columnCount - 1));
	const c2 = clamp(sel.c2, 0, Math.max(0, columnCount - 1));
	return {
		rMin: Math.min(r1, r2),
		rMax: Math.max(r1, r2),
		cMin: Math.min(c1, c2),
		cMax: Math.max(c1, c2),
	};
}

let sel = saved.sel && typeof saved.sel.r1 === 'number'
	? {
		r1: clamp(saved.sel.r1, 0, Math.max(0, rowCount - 1)),
		c1: clamp(saved.sel.c1, 0, Math.max(0, columnCount - 1)),
		r2: clamp(saved.sel.r2, 0, Math.max(0, rowCount - 1)),
		c2: clamp(saved.sel.c2, 0, Math.max(0, columnCount - 1)),
	}
	: { r1: 0, c1: 0, r2: 0, c2: 0 };

let isDragging = false;
let editingCell = null;

const addrBadge = document.getElementById('addrBadge');
const fillTypeSelect = document.getElementById('fillTypeSelect');
const formulaInput = document.getElementById('formulaInput');
const formulaApply = document.getElementById('formulaApply');
const fontSizeSelect = document.getElementById('fontSizeSelect');
const searchInput = document.getElementById('searchInput');
const found = document.querySelector('.found');
const areaBar = document.getElementById('areaBar');
const areaNameInput = document.getElementById('areaNameInput');
const areaKindSelect = document.getElementById('areaKindSelect');
const undoBtn = document.querySelector('[data-action="undo"]');

if (undoBtn) {
	undoBtn.disabled = !sheetState.canUndo;
}

function updateSelectionUi() {
	clearClass('sel');
	clearClass('sel-active');
	clearClass('sel-head');
	const rng = normalizedRange();
	for (const td of document.querySelectorAll('td[data-row][data-col]')) {
		const r = Number(td.dataset.row);
		const c = Number(td.dataset.col);
		const rs = Number(td.getAttribute('rowspan') || '1');
		const cs = Number(td.getAttribute('colspan') || '1');
		const overlaps = r <= rng.rMax && r + rs - 1 >= rng.rMin && c <= rng.cMax && c + cs - 1 >= rng.cMin;
		if (overlaps) {
			td.classList.add('sel');
		}
		if (r === sel.r1 && c === sel.c1) {
			td.classList.add('sel-active');
		}
	}
	const headCols = document.querySelectorAll('thead th.col');
	for (let c = rng.cMin; c <= rng.cMax; c += 1) {
		headCols[c]?.classList.add('sel-head');
	}
	for (let r = rng.rMin; r <= rng.rMax; r += 1) {
		document.querySelector('tr[data-row="' + r + '"] td.rn')?.classList.add('sel-head');
	}
	const addr = (rng.rMin === rng.rMax && rng.cMin === rng.cMax)
		? 'R' + (rng.rMin + 1) + 'C' + (rng.cMin + 1)
		: 'R' + (rng.rMin + 1) + 'C' + (rng.cMin + 1) + ':R' + (rng.rMax + 1) + 'C' + (rng.cMax + 1);
	if (addrBadge) {
		addrBadge.textContent = addr;
	}
	const active = cellEl(sel.r1, sel.c1);
	if (active) {
		if (formulaInput && document.activeElement !== formulaInput) {
			formulaInput.value = active.dataset.text || '';
		}
		if (fillTypeSelect) {
			fillTypeSelect.value = active.dataset.fillType || 'text';
		}
		for (const btn of document.querySelectorAll('[data-fmt]')) {
			const k = btn.dataset.fmt;
			btn.classList.toggle('active', active.dataset[k] === '1');
		}
		for (const btn of document.querySelectorAll('[data-align]')) {
			btn.classList.toggle('active', (active.dataset.halign || '') === btn.dataset.align);
		}
		if (fontSizeSelect) {
			fontSizeSelect.value = active.dataset.fontSize ? String(Math.round(Number(active.dataset.fontSize))) : '';
		}
	}
	remember({ sel });
}

function setSelection(r1, c1, r2, c2, scrollIntoView) {
	sel = {
		r1: clamp(r1, 0, Math.max(0, rowCount - 1)),
		c1: clamp(c1, 0, Math.max(0, columnCount - 1)),
		r2: clamp(r2, 0, Math.max(0, rowCount - 1)),
		c2: clamp(c2, 0, Math.max(0, columnCount - 1)),
	};
	updateSelectionUi();
	if (scrollIntoView) {
		cellEl(sel.r1, sel.c1)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}
}

function commitCell(td, text, fillType) {
	if (!td) {
		return;
	}
	const srcRow = Number(td.dataset.srcRow ?? td.dataset.row);
	const srcCol = Number(td.dataset.srcCol ?? td.dataset.col);
	const resolvedFill = fillType || td.dataset.fillType || 'text';
	vscodeApi.postMessage({
		type: 'setCell',
		row: srcRow,
		column: srcCol,
		text: text,
		fillType: resolvedFill,
	});
}

function commitFormulaBar() {
	const active = cellEl(sel.r1, sel.c1);
	if (!active) {
		return;
	}
	commitCell(active, formulaInput ? formulaInput.value : '', fillTypeSelect ? fillTypeSelect.value : 'text');
}

function startInlineEdit(td, replaceText) {
	if (!td || editingCell) {
		return;
	}
	editingCell = td;
	const initialText = replaceText !== undefined ? replaceText : (td.dataset.text || '');
	const fillType = td.dataset.fillType || 'text';
	const editor = document.createElement('input');
	editor.className = 'cell-edit';
	editor.value = initialText;
	td.textContent = '';
	td.append(editor);
	editor.focus();
	if (replaceText === undefined) {
		editor.select();
	}
	let done = false;
	const restore = () => {
		const raw = td.dataset.text || '';
		td.textContent = fillType === 'parameter' && raw.length > 0 ? '<' + raw + '>' : raw;
	};
	const cancel = () => {
		if (done) {
			return;
		}
		done = true;
		editingCell = null;
		restore();
	};
	const commit = (moveDir) => {
		if (done) {
			return;
		}
		done = true;
		editingCell = null;
		const nextText = editor.value;
		td.dataset.text = nextText;
		td.textContent = fillType === 'parameter' && nextText.length > 0 ? '<' + nextText + '>' : nextText;
		if (moveDir === 'down') {
			remember({ sel: { r1: clamp(sel.r1 + 1, 0, Math.max(0, rowCount - 1)), c1: sel.c1, r2: clamp(sel.r1 + 1, 0, Math.max(0, rowCount - 1)), c2: sel.c1 } });
		} else if (moveDir === 'right') {
			remember({ sel: { r1: sel.r1, c1: clamp(sel.c1 + 1, 0, Math.max(0, columnCount - 1)), r2: sel.r1, c2: clamp(sel.c1 + 1, 0, Math.max(0, columnCount - 1)) } });
		}
		commitCell(td, nextText, fillType);
	};
	editor.addEventListener('keydown', (keyEvent) => {
		keyEvent.stopPropagation();
		if (keyEvent.key === 'Enter') {
			keyEvent.preventDefault();
			commit('down');
		} else if (keyEvent.key === 'Tab') {
			keyEvent.preventDefault();
			commit('right');
		} else if (keyEvent.key === 'Escape') {
			keyEvent.preventDefault();
			cancel();
		}
	});
	editor.addEventListener('blur', () => commit());
}

function sendFormat(patch) {
	const rng = normalizedRange();
	vscodeApi.postMessage({
		type: 'applyFormat',
		r1: rng.rMin,
		c1: rng.cMin,
		r2: rng.rMax,
		c2: rng.cMax,
		patch,
	});
}

// --- Toolbar actions ---
for (const btn of document.querySelectorAll('[data-fmt]')) {
	btn.addEventListener('click', () => {
		const key = btn.dataset.fmt;
		const active = cellEl(sel.r1, sel.c1);
		const isOn = active ? active.dataset[key] === '1' : false;
		const patch = {};
		patch[key] = !isOn;
		sendFormat(patch);
	});
}
for (const btn of document.querySelectorAll('[data-align]')) {
	btn.addEventListener('click', () => {
		const active = cellEl(sel.r1, sel.c1);
		const current = active ? (active.dataset.halign || '') : '';
		const next = current === btn.dataset.align ? '' : btn.dataset.align;
		sendFormat({ hAlign: next });
	});
}
for (const btn of document.querySelectorAll('[data-borders]')) {
	btn.addEventListener('click', () => {
		sendFormat({ borders: btn.dataset.borders });
	});
}
if (fontSizeSelect) {
	fontSizeSelect.addEventListener('change', () => {
		const val = Number(fontSizeSelect.value);
		if (Number.isFinite(val) && val > 0) {
			sendFormat({ fontSize: val });
		}
	});
}
for (const btn of document.querySelectorAll('[data-resize]')) {
	btn.addEventListener('click', () => {
		const op = btn.dataset.resize;
		const rng = normalizedRange();
		const index = (op === 'insertRow' || op === 'deleteRow') ? rng.rMin : rng.cMin;
		vscodeApi.postMessage({ type: 'resizeGrid', op, index });
	});
}
for (const btn of document.querySelectorAll('[data-action]')) {
	btn.addEventListener('click', () => {
		const action = btn.dataset.action;
		if (action === 'undo') {
			vscodeApi.postMessage({ type: 'undo' });
		} else if (action === 'merge') {
			const rng = normalizedRange();
			vscodeApi.postMessage({ type: 'toggleMerge', r1: rng.rMin, c1: rng.cMin, r2: rng.rMax, c2: rng.cMax });
		} else if (action === 'openRawXml') {
			vscodeApi.postMessage({ type: 'openRawXml' });
		} else if (action === 'toggleAreaForm' && areaBar) {
			areaBar.hidden = !areaBar.hidden;
			if (!areaBar.hidden && areaNameInput) {
				areaNameInput.focus();
				areaNameInput.select();
			}
		}
	});
}
if (formulaApply) {
	formulaApply.addEventListener('click', () => commitFormulaBar());
}
if (formulaInput) {
	formulaInput.addEventListener('keydown', (event) => {
		event.stopPropagation();
		if (event.key === 'Enter') {
			event.preventDefault();
			commitFormulaBar();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			const active = cellEl(sel.r1, sel.c1);
			formulaInput.value = active ? (active.dataset.text || '') : '';
			formulaInput.blur();
		}
	});
}
if (fillTypeSelect) {
	fillTypeSelect.addEventListener('change', () => {
		commitFormulaBar();
	});
}

// --- Named areas ---
function showArea(chip, scroll) {
	clearClass('mark');
	for (const item of document.querySelectorAll('.chip')) {
		item.classList.remove('active');
	}
	chip.classList.add('active');
	const area = areas[Number(chip.dataset.area)];
	if (!area) {
		return;
	}
	const beginRow = area.beginRow < 0 ? 0 : area.beginRow;
	const endRow = area.endRow < 0 ? rowCount - 1 : area.endRow;
	const beginColumn = area.beginColumn < 0 ? 0 : area.beginColumn;
	const endColumn = area.endColumn < 0 ? columnCount - 1 : area.endColumn;
	if (area.kind !== 'columns') {
		for (let row = beginRow; row <= endRow; row += 1) {
			document.querySelector('tr[data-row="' + row + '"]')?.classList.add('mark');
		}
	}
	if (area.kind !== 'rows') {
		for (const cell of document.querySelectorAll('td[data-col]')) {
			const column = Number(cell.dataset.col);
			const row = Number(cell.dataset.row);
			if (column >= beginColumn && column <= endColumn && (area.kind === 'columns' || (row >= beginRow && row <= endRow))) {
				cell.classList.add('mark');
			}
		}
	}
	const target = document.querySelector('tr[data-row="' + beginRow + '"]');
	if (target && scroll) {
		target.scrollIntoView({ block: 'center' });
	}
}

for (const chip of document.querySelectorAll('[data-area]')) {
	chip.addEventListener('click', () => {
		showArea(chip, true);
		remember({ area: chip.dataset.area });
	});
}
for (const delBtn of document.querySelectorAll('[data-area-delete]')) {
	delBtn.addEventListener('click', (event) => {
		event.stopPropagation();
		const name = delBtn.dataset.areaDelete;
		if (name) {
			vscodeApi.postMessage({ type: 'deleteArea', name });
		}
	});
}

document.getElementById('areaSaveBtn')?.addEventListener('click', () => {
	const name = areaNameInput ? areaNameInput.value.trim() : '';
	if (!name) {
		areaNameInput?.focus();
		return;
	}
	const kind = areaKindSelect ? areaKindSelect.value : 'Rows';
	const rng = normalizedRange();
	if (areaBar) {
		areaBar.hidden = true;
	}
	vscodeApi.postMessage({
		type: 'upsertArea',
		name,
		kind,
		r1: rng.rMin,
		c1: rng.cMin,
		r2: rng.rMax,
		c2: rng.cMax,
	});
});
document.getElementById('areaCancelBtn')?.addEventListener('click', () => {
	if (areaBar) {
		areaBar.hidden = true;
	}
});
areaNameInput?.addEventListener('keydown', (event) => {
	event.stopPropagation();
	if (event.key === 'Enter') {
		event.preventDefault();
		document.getElementById('areaSaveBtn')?.click();
	} else if (event.key === 'Escape') {
		event.preventDefault();
		if (areaBar) {
			areaBar.hidden = true;
		}
	}
});

// --- Search ---
let hits = [];
let hit = 0;

function search(next, scroll = true) {
	const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
	remember({ query: searchInput ? searchInput.value : '' });
	clearClass('hit');
	if (!query) {
		if (found) {
			found.textContent = '';
		}
		hits = [];
		return;
	}
	if (!next) {
		hits = [...document.querySelectorAll('tbody td[data-edit]')].filter((cell) => cell.textContent.toLowerCase().includes(query));
		hit = 0;
	} else if (hits.length) {
		hit = (hit + 1) % hits.length;
	}
	if (found) {
		found.textContent = hits.length ? (hit + 1) + ' из ' + hits.length : 'нет';
	}
	const cell = hits[hit];
	if (cell) {
		cell.classList.add('hit');
		if (scroll) {
			cell.scrollIntoView({ block: 'center', inline: 'center' });
		}
	}
}

searchInput?.addEventListener('input', () => search(false));
searchInput?.addEventListener('keydown', (event) => {
	event.stopPropagation();
	if (event.key === 'Enter') {
		search(true);
	}
});

// --- Grid selection & mouse editing ---
const table = document.querySelector('table');
table?.addEventListener('mousedown', (event) => {
	const target = event.target;
	if (!(target instanceof Element)) {
		return;
	}
	const colHead = target.closest('thead th.col');
	if (colHead) {
		const idx = [...colHead.parentElement.querySelectorAll('th.col')].indexOf(colHead);
		if (idx >= 0) {
			setSelection(0, idx, rowCount - 1, idx, false);
		}
		return;
	}
	const rowHead = target.closest('tbody td.rn');
	if (rowHead) {
		const r = Number(rowHead.parentElement?.dataset.row);
		if (Number.isFinite(r)) {
			setSelection(r, 0, r, columnCount - 1, false);
		}
		return;
	}
	const td = target.closest('td[data-edit]');
	if (!td || td.querySelector('input')) {
		return;
	}
	const r = Number(td.dataset.row);
	const c = Number(td.dataset.col);
	if (event.shiftKey) {
		setSelection(sel.r1, sel.c1, r, c, false);
	} else {
		isDragging = true;
		setSelection(r, c, r, c, false);
	}
});
table?.addEventListener('mouseover', (event) => {
	if (!isDragging) {
		return;
	}
	const target = event.target;
	if (!(target instanceof Element)) {
		return;
	}
	const td = target.closest('td[data-edit]');
	if (!td) {
		return;
	}
	setSelection(sel.r1, sel.c1, Number(td.dataset.row), Number(td.dataset.col), false);
});
window.addEventListener('mouseup', () => {
	isDragging = false;
});
table?.addEventListener('dblclick', (event) => {
	const target = event.target;
	if (!(target instanceof Element)) {
		return;
	}
	const td = target.closest('td[data-edit]');
	if (td) {
		startInlineEdit(td);
	}
});

// --- Keyboard navigation ---
document.addEventListener('keydown', (event) => {
	const activeTag = document.activeElement?.tagName;
	if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA') {
		return;
	}
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
		event.preventDefault();
		vscodeApi.postMessage({ type: 'undo' });
		return;
	}
	if (event.key === 'ArrowUp') {
		event.preventDefault();
		const r = sel.r1 - 1;
		setSelection(event.shiftKey ? sel.r1 : r, sel.c1, event.shiftKey ? sel.r2 - 1 : r, event.shiftKey ? sel.c2 : sel.c1, true);
	} else if (event.key === 'ArrowDown') {
		event.preventDefault();
		const r = sel.r1 + 1;
		setSelection(event.shiftKey ? sel.r1 : r, sel.c1, event.shiftKey ? sel.r2 + 1 : r, event.shiftKey ? sel.c2 : sel.c1, true);
	} else if (event.key === 'ArrowLeft') {
		event.preventDefault();
		const c = sel.c1 - 1;
		setSelection(sel.r1, event.shiftKey ? sel.c1 : c, event.shiftKey ? sel.r2 : sel.r1, event.shiftKey ? sel.c2 - 1 : c, true);
	} else if (event.key === 'ArrowRight') {
		event.preventDefault();
		const c = sel.c1 + 1;
		setSelection(sel.r1, event.shiftKey ? sel.c1 : c, event.shiftKey ? sel.r2 : sel.r1, event.shiftKey ? sel.c2 + 1 : c, true);
	} else if (event.key === 'Tab') {
		event.preventDefault();
		const delta = event.shiftKey ? -1 : 1;
		const c = sel.c1 + delta;
		setSelection(sel.r1, c, sel.r1, c, true);
	} else if (event.key === 'Enter' || event.key === 'F2') {
		event.preventDefault();
		const td = cellEl(sel.r1, sel.c1);
		if (td) {
			startInlineEdit(td);
		}
	} else if (event.key === 'Delete' || event.key === 'Backspace') {
		event.preventDefault();
		const rng = normalizedRange();
		vscodeApi.postMessage({ type: 'clearCells', r1: rng.rMin, c1: rng.cMin, r2: rng.rMax, c2: rng.cMax });
	}
});

// --- Scroll & Theme persistence ---
const scroller = document.querySelector('.scroll');
let scrollPending = false;
scroller?.addEventListener('scroll', () => {
	if (scrollPending) {
		return;
	}
	scrollPending = true;
	requestAnimationFrame(() => {
		scrollPending = false;
		remember({ top: scroller.scrollTop, left: scroller.scrollLeft });
	});
});

window.addEventListener('message', (event) => {
	const msg = event.data;
	if (!msg || msg.type !== 'agyThemeChanged' || !msg.uiTheme) {
		return;
	}
	document.body.dataset.agyStyle = msg.uiTheme.visualStyle === 'classic' ? 'classic' : 'agy-studio';
	document.body.dataset.agyAccent = msg.uiTheme.accentTheme === 'amber-1c' ? 'amber-1c' : 'teal-indigo';
	if (msg.uiTheme.colorThemeKind) {
		document.body.dataset.agyColorKind = msg.uiTheme.colorThemeKind;
	} else {
		delete document.body.dataset.agyColorKind;
	}
});

const savedChip = saved.area === undefined ? null : document.querySelector('[data-area="' + saved.area + '"]');
if (savedChip) {
	showArea(savedChip, false);
}
if (saved.query && searchInput) {
	searchInput.value = saved.query;
	search(false, false);
}
updateSelectionUi();
if (scroller) {
	scroller.scrollTop = saved.top || 0;
	scroller.scrollLeft = saved.left || 0;
}
