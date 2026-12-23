const vscodeApi = acquireVsCodeApi();
let saveStatus = '';
let saveStatusKind = '';
/** В поле набирают текст: значение ещё не ушло в модель */
let pendingEdit = false;

const CHROME_DIRTY_LABEL = 'Есть несохранённые изменения';
const CHROME_REMOVE_LABEL = 'Удалить';

function post(message) {
	vscodeApi.postMessage(message);
}

/** Правки живут в форме, пока их не сохранили: файл меняется только по кнопке */
function isDirty() {
	if (typeof draft === 'undefined' || typeof baseline === 'undefined') {
		return false;
	}
	return JSON.stringify(draft) !== JSON.stringify(baseline);
}

function commit() {
	pendingEdit = false;
	saveStatus = '';
	saveStatusKind = '';
	if (typeof renderAll === 'function') {
		renderAll();
	}
}

function save() {
	// Значение поля попадает в модель по потере фокуса: перед записью применяем набранное
	if (pendingEdit && document.activeElement && document.activeElement.blur) {
		document.activeElement.blur();
	}
	pendingEdit = false;
	if (typeof draft !== 'undefined') {
		post({ type: 'save', data: draft });
	}
}

function cancelChanges() {
	pendingEdit = false;
	if (typeof baseline !== 'undefined') {
		draft = JSON.parse(JSON.stringify(baseline));
	}
	saveStatus = '';
	saveStatusKind = '';
	if (typeof renderAll === 'function') {
		renderAll();
	}
}

function renderSaveBar() {
	const bar = document.getElementById('saveBar');
	const status = document.getElementById('saveStatus');
	const saveButton = document.getElementById('saveButton');
	const cancelButton = document.getElementById('cancelButton');
	if (!bar || !status || !saveButton || !cancelButton) {
		return;
	}
	const dirty = isDirty() || pendingEdit;
	bar.classList.toggle('hidden', !dirty && saveStatus === '');
	status.textContent = saveStatus || (dirty ? CHROME_DIRTY_LABEL : '');
	status.className = 'status' + (saveStatusKind ? ' ' + saveStatusKind : '');
	saveButton.disabled = !dirty;
	cancelButton.disabled = !dirty;
}

function listItem(options) {
	const item = document.createElement('div');
	item.className = 'list-item' + (options.active ? ' active' : '');
	const dot = document.createElement('span');
	dot.className = 'dot';
	if (options.color) {
		dot.style.background = options.color;
	}
	const text = document.createElement('div');
	text.className = 'text';
	const name = document.createElement('div');
	name.textContent = options.title;
	text.appendChild(name);
	if (options.subtitle) {
		const sub = document.createElement('div');
		sub.className = 'sub';
		sub.textContent = options.subtitle;
		text.appendChild(sub);
	}
	item.appendChild(dot);
	item.appendChild(text);
	if (options.onRemove) {
		const remove = document.createElement('button');
		remove.className = 'remove';
		remove.textContent = '✕';
		remove.title = CHROME_REMOVE_LABEL;
		remove.addEventListener('click', (event) => {
			event.stopPropagation();
			options.onRemove();
		});
		item.appendChild(remove);
	}
	item.addEventListener('click', options.onSelect);
	return item;
}

function field(labelText, value, onChange, kind) {
	const wrap = document.createElement('div');
	wrap.className = 'field';
	const label = document.createElement('label');
	label.textContent = labelText;
	const input = document.createElement(kind === 'textarea' ? 'textarea' : 'input');
	if (kind !== 'textarea') {
		input.type = kind === 'number' ? 'number' : 'text';
	}
	input.value = value === undefined || value === null ? '' : value;
	// По ходу набора показываем панель сохранения, но форму не перерисовываем:
	// иначе поле теряло бы фокус на каждом символе. Значение уходит в модель,
	// когда поле теряет фокус или когда нажали «Сохранить»
	input.addEventListener('input', () => {
		pendingEdit = true;
		renderSaveBar();
	});
	input.addEventListener('change', () => {
		pendingEdit = false;
		onChange(input.value);
	});
	wrap.appendChild(label);
	wrap.appendChild(input);
	return wrap;
}

/**
 * Поле с «живым» вводом: значение уходит в модель на каждый ввод, без blur.
 */
function liveField(labelText, value, onChange, kind) {
	const wrap = document.createElement('div');
	wrap.className = 'field';
	const label = document.createElement('label');
	label.textContent = labelText;
	const input = document.createElement(kind === 'textarea' ? 'textarea' : 'input');
	if (kind !== 'textarea') {
		input.type = kind === 'number' ? 'number' : (kind === 'password' ? 'password' : 'text');
	}
	input.value = value === undefined || value === null ? '' : value;
	input.addEventListener('input', () => onChange(input.value));
	wrap.appendChild(label);
	wrap.appendChild(input);
	return wrap;
}

function checkbox(labelText, checked, onChange) {
	const label = document.createElement('label');
	label.className = 'check';
	const box = document.createElement('input');
	box.type = 'checkbox';
	box.checked = checked;
	box.addEventListener('change', () => onChange(box.checked));
	label.appendChild(box);
	label.append(labelText);
	return label;
}

function hint(text) {
	const element = document.createElement('div');
	element.className = 'hint';
	element.textContent = text;
	return element;
}

function empty(text) {
	const element = document.createElement('div');
	element.className = 'empty';
	element.textContent = text;
	return element;
}

function applyChromeTheme(uiTheme) {
	if (!uiTheme || !document.body) {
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

window.addEventListener('message', (event) => {
	if (event.data && event.data.type === 'agyThemeChanged' && event.data.uiTheme) {
		applyChromeTheme(event.data.uiTheme);
		return;
	}
	// Ctrl+S приходит командой из расширения: внутри webview его перехватывает VS Code
	if (event.data && event.data.type === 'saveRequested' && (isDirty() || pendingEdit)) {
		save();
	}
});

window.addEventListener('error', (event) => {
	post({ type: 'error', message: event.message + ' (' + event.lineno + ':' + event.colno + ')' });
});

document.getElementById('saveButton')?.addEventListener('click', save);
document.getElementById('cancelButton')?.addEventListener('click', cancelChanges);
// Кнопка JSON есть только у редакторов служебных файлов: форме без файла её открывать нечем
document.getElementById('jsonButton')?.addEventListener('click', () => post({ type: 'openJson' }));
window.addEventListener('keydown', (event) => {
	if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
		event.preventDefault();
		if (isDirty() || pendingEdit) {
			save();
		}
	}
});
