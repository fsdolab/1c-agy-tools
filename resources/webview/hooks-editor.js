const PHASES = [
	{ id: 'pre', title: 'До команды', note: 'Выполняется перед запуском команды. Ошибка шага отменяет команду.', color: 'var(--vscode-charts-green, #4EC9B0)' },
	{ id: 'post', title: 'После команды', note: 'Выполняется после успешного завершения команды.', color: 'var(--vscode-charts-blue, #569CD6)' },
	{ id: 'onError', title: 'При ошибке', note: 'Выполняется, если команда завершилась с ошибкой.', color: 'var(--fail)' },
];

let catalog = [];
let modelError;
let baseline = {};
let draft = {};
let selectedCommand;
/** Итог проверки фазы: показывается под её шагами */
let dryRunPhase;
let dryRunOutput;

window.addEventListener('message', (event) => {
	const data = event.data;
	if (!data) { return; }
	if (data.type === 'model') {
		catalog = data.model.catalog;
		modelError = data.model.error;
		const dirty = isDirty();
		baseline = cloneHooks(data.model.hooks);
		if (!dirty) { draft = cloneHooks(baseline); }
		renderAll();
		return;
	}
	if (data.type === 'dryRunResult') {
		dryRunOutput = { phase: dryRunPhase, success: data.success, output: data.output };
		renderAll();
		return;
	}
	if (data.type === 'saved') {
		saveStatus = 'Сохранено';
		saveStatusKind = 'ok';
		renderAll();
		return;
	}
	if (data.type === 'select') {
		if (draft[data.commandId]) {
			selectedCommand = data.commandId;
			renderAll();
		}
		return;
	}
	if (data.type === 'addCommand') {
		if (!draft[data.commandId]) { draft[data.commandId] = cloneHookEntry({ pre: [{ command: '' }] }); }
		selectedCommand = data.commandId;
		commit();
	}
});

document.getElementById('addButton').addEventListener('click', () => post({ type: 'pickCommand' }));

function entry() {
	if (!selectedCommand || selectedCommand === '__proto__' || selectedCommand === 'constructor' || selectedCommand === 'prototype') { return undefined; }
	return Object.hasOwn(draft, selectedCommand) ? draft[selectedCommand] : undefined;
}

function cloneHookEntry(hookEntry) {
	return Object.assign(Object.create(null), JSON.parse(JSON.stringify(hookEntry)));
}

function cloneHooks(hooks) {
	const copy = Object.create(null);
	for (const [commandId, hookEntry] of Object.entries(hooks)) {
		copy[commandId] = cloneHookEntry(hookEntry);
	}
	return copy;
}

function setPhaseSteps(hookEntry, phaseId, steps) {
	switch (phaseId) {
		case 'pre': hookEntry.pre = steps; break;
		case 'post': hookEntry.post = steps; break;
		case 'onError': hookEntry.onError = steps; break;
	}
}

function clearPhaseSteps(hookEntry, phaseId) {
	switch (phaseId) {
		case 'pre': delete hookEntry.pre; break;
		case 'post': delete hookEntry.post; break;
		case 'onError': delete hookEntry.onError; break;
	}
}

function commandTitle(commandId) {
	if (commandId === '*') { return 'Все команды'; }
	const found = catalog.find((item) => item.id === commandId);
	return (found && found.title) || commandId;
}

function removeCommand(commandId) {
	delete draft[commandId];
	if (selectedCommand === commandId) {
		const ids = Object.keys(draft);
		selectedCommand = ids.length ? ids[0] : undefined;
	}
	commit();
}

function fieldEdited() {
	saveStatus = '';
	saveStatusKind = '';
	renderSaveBar();
}

function renderAll() {
	const ids = Object.keys(draft);
	if (selectedCommand && !draft[selectedCommand]) { selectedCommand = undefined; }
	if (!selectedCommand && ids.length > 0) { selectedCommand = ids[0]; }
	document.getElementById('title').textContent = selectedCommand ? commandTitle(selectedCommand) : 'Хуки команд';
	renderList(ids);
	renderDetails();
	renderSaveBar();
}

function renderList(ids) {
	const host = document.getElementById('list');
	host.replaceChildren();
	if (ids.length === 0) {
		host.appendChild(hint('Хуков нет. Добавьте команду кнопкой ＋: к ней можно прицепить шаги до, после и при ошибке.'));
		return;
	}
	for (const commandId of ids) {
		host.appendChild(listItem({
			title: commandTitle(commandId),
			subtitle: describe(draft[commandId]) || commandId,
			active: commandId === selectedCommand,
			onSelect: () => { selectedCommand = commandId; renderAll(); },
			onRemove: () => removeCommand(commandId),
		}));
	}
}

function describe(hookEntry) {
	const labels = { pre: 'до', post: 'после', onError: 'при ошибке' };
	return PHASES
		.filter((phase) => (hookEntry[phase.id] || []).length > 0)
		.map((phase) => labels[phase.id] + ' ' + hookEntry[phase.id].length)
		.join(', ');
}

function renderDetails() {
	const host = document.getElementById('details');
	host.replaceChildren();

	if (modelError) {
		const error = document.createElement('div');
		error.className = 'error';
		error.textContent = modelError;
		host.appendChild(error);
		return;
	}

	const hookEntry = entry();
	if (!hookEntry) {
		host.appendChild(hint('Хуки выполняются вокруг команд расширения: подготовить каталог перед сборкой, отправить уведомление после прогона тестов, собрать артефакты при ошибке. Шаг - командная строка, выполняется в корне проекта.'));
		return;
	}

	const id = document.createElement('div');
	id.className = 'command-id';
	id.textContent = selectedCommand;
	host.appendChild(id);

	for (const phase of PHASES) { host.appendChild(renderPhase(phase, hookEntry)); }
	host.appendChild(hint('Шаг выполняется в оболочке из корня проекта. Переменные окружения команды доступны шагу: путь проекта, идентификатор команды и её аргументы.'));
}

function renderPhase(phase, hookEntry) {
	const block = document.createElement('div');
	block.className = 'phase';
	block.style.setProperty('--phase', phase.color);

	const caption = document.createElement('h3');
	caption.textContent = phase.title;
	const check = document.createElement('button');
	check.textContent = 'Проверить';
	check.title = 'Выполнить шаги этой фазы, не запуская саму команду';
	check.addEventListener('click', () => {
		if (isDirty() || pendingEdit) { save(); }
		dryRunPhase = phase.id;
		post({ type: 'dryRun', commandId: selectedCommand, phase: phase.id });
	});
	caption.appendChild(check);

	const add = document.createElement('button');
	add.textContent = '＋ Шаг';
	add.addEventListener('click', () => {
		setPhaseSteps(hookEntry, phase.id, [...(hookEntry[phase.id] || []), { command: '' }]);
		commit();
	});
	caption.appendChild(add);
	block.appendChild(caption);

	const note = document.createElement('div');
	note.className = 'note';
	note.textContent = phase.note;
	block.appendChild(note);

	const steps = hookEntry[phase.id] || [];
	if (steps.length === 0) {
		block.appendChild(empty('Шагов нет'));
		return block;
	}

	steps.forEach((step, index) => block.appendChild(renderStep(phase, hookEntry, step, index)));
	if (dryRunOutput && dryRunOutput.phase === phase.id) {
		const result = document.createElement('pre');
		result.className = 'dry-run' + (dryRunOutput.success ? '' : ' failed');
		result.textContent = dryRunOutput.output;
		block.appendChild(result);
	}
	return block;
}

function renderStep(phase, hookEntry, step, index) {
	const row = document.createElement('div');
	row.className = 'step';

	const order = document.createElement('span');
	order.className = 'order';
	order.textContent = index + 1;
	row.appendChild(order);

	const grow = document.createElement('div');
	grow.className = 'grow';
	const input = document.createElement('input');
	input.type = 'text';
	input.value = step.command || '';
	input.placeholder = 'Командная строка, например npm run build';
	input.addEventListener('input', () => { step.command = input.value; fieldEdited(); });
	grow.appendChild(input);

	const options = document.createElement('div');
	options.className = 'options';

	const continueLabel = document.createElement('label');
	const continueBox = document.createElement('input');
	continueBox.type = 'checkbox';
	continueBox.checked = step.continueOnError === true;
	continueBox.addEventListener('change', () => {
		if (continueBox.checked) { step.continueOnError = true; } else { delete step.continueOnError; }
		fieldEdited();
	});
	continueLabel.appendChild(continueBox);
	continueLabel.append('продолжать после ошибки');
	options.appendChild(continueLabel);

	const timeoutLabel = document.createElement('label');
	const timeoutInput = document.createElement('input');
	timeoutInput.type = 'number';
	timeoutInput.value = step.timeout === undefined ? '' : step.timeout;
	timeoutInput.placeholder = '30';
	timeoutInput.addEventListener('input', () => {
		const parsed = Number(timeoutInput.value);
		if (Number.isFinite(parsed) && parsed > 0) { step.timeout = parsed; } else { delete step.timeout; }
		fieldEdited();
	});
	timeoutLabel.append('таймаут, с');
	timeoutLabel.appendChild(timeoutInput);
	options.appendChild(timeoutLabel);

	grow.appendChild(options);
	row.appendChild(grow);

	row.appendChild(iconButton('↑', 'Выше', () => move(phase, hookEntry, index, -1)));
	row.appendChild(iconButton('↓', 'Ниже', () => move(phase, hookEntry, index, 1)));
	const remove = iconButton('✕', 'Удалить шаг', () => {
		hookEntry[phase.id].splice(index, 1);
		if (hookEntry[phase.id].length === 0) { clearPhaseSteps(hookEntry, phase.id); }
		commit();
	});
	remove.classList.add('danger');
	row.appendChild(remove);
	return row;
}

function move(phase, hookEntry, index, delta) {
	const steps = hookEntry[phase.id];
	const target = index + delta;
	if (!steps || target < 0 || target >= steps.length) { return; }
	const [step] = steps.splice(index, 1);
	steps.splice(target, 0, step);
	commit();
}

function iconButton(text, title, onClick) {
	const button = document.createElement('button');
	button.className = 'icon';
	button.textContent = text;
	button.title = title;
	button.addEventListener('click', onClick);
	return button;
}
