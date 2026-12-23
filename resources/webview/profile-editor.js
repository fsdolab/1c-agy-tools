(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const SECRET_KEY_RE = /PASSWORD|PWD|SECRET|TOKEN|KEY|PASS/i;
	const BLOCKED_SYNC_RE = /^SYNC_IB_/i;

	const state = {
		model: null,
		activeTab: 'links',
		selectedLinkId: null,
		creatingNew: false,
		draftInfobaseId: undefined,
		filter: '',
	};

	const linksCountPill = document.getElementById('linksCountPill');
	const envStatusPill = document.getElementById('envStatusPill');
	const gitignorePill = document.getElementById('gitignorePill');
	const projectSubtitle = document.getElementById('projectSubtitle');
	const filterInput = document.getElementById('filterInput');
	const addLinkBtn = document.getElementById('addLinkBtn');
	const pickV8iBtn = document.getElementById('pickV8iBtn');
	const openJsonBtn = document.getElementById('openJsonBtn');

	const tabLinksBtn = document.getElementById('tabLinksBtn');
	const tabDotenvBtn = document.getElementById('tabDotenvBtn');
	const tabLinksCount = document.getElementById('tabLinksCount');
	const tabDotenvCount = document.getElementById('tabDotenvCount');
	const linksPanel = document.getElementById('linksPanel');
	const dotenvPanel = document.getElementById('dotenvPanel');

	const parseErrorBanner = document.getElementById('parseErrorBanner');
	const linksNotice = document.getElementById('linksNotice');
	const dotenvNotice = document.getElementById('dotenvNotice');

	const linksList = document.getElementById('linksList');
	const linkEmptyState = document.getElementById('linkEmptyState');
	const linkForm = document.getElementById('linkForm');
	const linkFormTitle = document.getElementById('linkFormTitle');
	const formPickV8iBtn = document.getElementById('formPickV8iBtn');
	const formDeleteBtn = document.getElementById('formDeleteBtn');
	const linkNameInput = document.getElementById('linkNameInput');
	const linkUserInput = document.getElementById('linkUserInput');
	const linkConnectInput = document.getElementById('linkConnectInput');
	const linkPlatformInput = document.getElementById('linkPlatformInput');
	const platformVersionsList = document.getElementById('platformVersionsList');
	const linkClientKindSelect = document.getElementById('linkClientKindSelect');
	const linkExtraArgsInput = document.getElementById('linkExtraArgsInput');
	const linkIsDefaultInput = document.getElementById('linkIsDefaultInput');
	const linkPinnedInput = document.getElementById('linkPinnedInput');
	const linkSecretCard = document.getElementById('linkSecretCard');
	const linkSecretStatus = document.getElementById('linkSecretStatus');
	const setLinkPwdBtn = document.getElementById('setLinkPwdBtn');
	const clearLinkPwdBtn = document.getElementById('clearLinkPwdBtn');

	const gitignoreBanner = document.getElementById('gitignoreBanner');
	const gitignoreBannerText = document.getElementById('gitignoreBannerText');
	const addGitignoreBtn = document.getElementById('addGitignoreBtn');
	const createDotEnvBtn = document.getElementById('createDotEnvBtn');
	const openDotEnvBtn = document.getElementById('openDotEnvBtn');
	const addEnvForm = document.getElementById('addEnvForm');
	const newEnvKeyInput = document.getElementById('newEnvKeyInput');
	const newEnvValueInput = document.getElementById('newEnvValueInput');
	const addEnvBtn = document.getElementById('addEnvBtn');
	const dotenvRows = document.getElementById('dotenvRows');

	function post(message) {
		vscode.postMessage(message);
	}

	function applyTheme(uiTheme) {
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

	function showNotice(scope, kind, text) {
		const el = scope === 'dotenv' ? dotenvNotice : linksNotice;
		el.textContent = text;
		el.className = 'pe-notice ' + (kind === 'error' ? 'is-error' : kind === 'warn' ? 'is-warn' : 'is-ok');
	}

	function clearNotice(scope) {
		const el = scope === 'dotenv' ? dotenvNotice : linksNotice;
		el.className = 'pe-notice hidden';
		el.textContent = '';
	}

	function setActiveTab(tab) {
		state.activeTab = tab === 'dotenv' ? 'dotenv' : 'links';
		tabLinksBtn.classList.toggle('active', state.activeTab === 'links');
		tabDotenvBtn.classList.toggle('active', state.activeTab === 'dotenv');
		linksPanel.classList.toggle('active', state.activeTab === 'links');
		dotenvPanel.classList.toggle('active', state.activeTab === 'dotenv');
	}

	function selectedLink() {
		if (!state.model || state.creatingNew || !state.selectedLinkId) {
			return null;
		}
		return state.model.links.find((item) => item.id === state.selectedLinkId) || null;
	}

	function matchesFilter(parts) {
		if (!state.filter) {
			return true;
		}
		const haystack = parts.filter(Boolean).join(' ').toLowerCase();
		return state.filter
			.toLowerCase()
			.split(/\s+/)
			.filter(Boolean)
			.every((token) => haystack.includes(token));
	}

	function createBadge(text, className) {
		const span = document.createElement('span');
		span.className = 'pe-mini-badge' + (className ? ' ' + className : '');
		span.textContent = text;
		return span;
	}

	function renderHeader() {
		const model = state.model;
		if (!model) {
			return;
		}
		const count = model.links.length;
		const envCount = model.dotEnv.entries.length;
		linksCountPill.textContent = count + ' ИБ';
		tabLinksCount.textContent = String(count);
		tabDotenvCount.textContent = String(envCount);
		projectSubtitle.textContent = model.projectRoot
			? model.projectRoot + ' · .agt/' + model.fileName
			: '.agt/' + model.fileName;

		if (model.dotEnv.exists) {
			envStatusPill.textContent = '.env (' + envCount + ')';
			envStatusPill.className = 'agy-pill is-accent';
		} else {
			envStatusPill.textContent = '.env отсутствует';
			envStatusPill.className = 'agy-pill';
		}

		if (model.dotEnv.exists && model.dotEnv.gitIgnored === false) {
			gitignorePill.textContent = '.env не в .gitignore';
			gitignorePill.className = 'agy-pill is-warn';
		} else if (model.dotEnv.exists && model.dotEnv.gitIgnored === true) {
			gitignorePill.textContent = '.env в .gitignore';
			gitignorePill.className = 'agy-pill is-ok';
		} else {
			gitignorePill.className = 'agy-pill hidden';
		}

		if (model.parseError) {
			parseErrorBanner.textContent = model.parseError;
			parseErrorBanner.className = 'pe-banner is-error';
		} else {
			parseErrorBanner.className = 'pe-banner hidden';
			parseErrorBanner.textContent = '';
		}
	}

	function renderLinksList() {
		const model = state.model;
		if (!model) {
			return;
		}

		const visible = model.links.filter((link) =>
			matchesFilter([link.name, link.connect, link.ibUser, link.platformVersion, link.source])
		);

		if (visible.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'pe-empty-card';
			empty.textContent = model.links.length === 0
				? 'Привязок ИБ пока нет. Нажмите «＋ Добавить ИБ» или «Из ibases.v8i…».'
				: 'Ни одна привязка не подходит под фильтр.';
			linksList.replaceChildren(empty);
			return;
		}

		const cards = [];
		for (const link of visible) {
			const card = document.createElement('button');
			card.type = 'button';
			const isActive = !state.creatingNew && state.selectedLinkId === link.id;
			card.className = 'pe-link-card' + (isActive ? ' active' : '');

			const top = document.createElement('div');
			top.className = 'pe-link-card-top';
			const nameEl = document.createElement('span');
			nameEl.className = 'pe-link-name';
			nameEl.textContent = link.name;
			top.appendChild(nameEl);

			const connectEl = document.createElement('div');
			connectEl.className = 'pe-link-connect';
			connectEl.textContent = link.connect;

			const badges = document.createElement('div');
			badges.className = 'pe-link-badges';
			if (link.id === model.defaultLinkId || link.isDefault) {
				badges.appendChild(createBadge('Основная', 'is-default'));
			}
			if (link.pinned) {
				badges.appendChild(createBadge('Закреплена', ''));
			}
			if (link.platformVersion) {
				badges.appendChild(createBadge(link.platformVersion, ''));
			}
			if (link.hasPassword) {
				badges.appendChild(createBadge('Пароль в SecretStorage', 'is-ok'));
			}
			if (link.source) {
				badges.appendChild(createBadge(link.source, ''));
			}

			card.appendChild(top);
			card.appendChild(connectEl);
			card.appendChild(badges);
			card.addEventListener('click', () => {
				state.creatingNew = false;
				state.selectedLinkId = link.id;
				state.draftInfobaseId = undefined;
				clearNotice('links');
				renderLinksList();
				renderLinkForm();
			});
			cards.push(card);
		}
		linksList.replaceChildren(...cards);
	}

	function renderPlatformDatalist() {
		const versions = (state.model && state.model.platformVersions) || [];
		const options = versions.map((ver) => {
			const opt = document.createElement('option');
			opt.value = ver;
			return opt;
		});
		platformVersionsList.replaceChildren(...options);
	}

	function renderLinkForm() {
		const model = state.model;
		if (!model) {
			return;
		}
		renderPlatformDatalist();

		if (state.creatingNew) {
			linkEmptyState.classList.add('hidden');
			linkForm.classList.remove('hidden');
			linkFormTitle.textContent = 'Новая привязка информационной базы';
			formDeleteBtn.classList.add('hidden');
			linkNameInput.value = '';
			linkUserInput.value = '';
			linkConnectInput.value = '';
			linkPlatformInput.value = '';
			linkClientKindSelect.value = 'auto';
			linkExtraArgsInput.value = '';
			linkIsDefaultInput.checked = model.links.length === 0;
			linkPinnedInput.checked = true;
			linkSecretCard.classList.add('hidden');
			return;
		}

		const current = selectedLink();
		if (!current) {
			linkForm.classList.add('hidden');
			linkEmptyState.classList.remove('hidden');
			return;
		}

		linkEmptyState.classList.add('hidden');
		linkForm.classList.remove('hidden');
		linkFormTitle.textContent = 'Привязка ИБ: ' + current.name;
		formDeleteBtn.classList.remove('hidden');
		linkNameInput.value = current.name || '';
		linkUserInput.value = current.ibUser || '';
		linkConnectInput.value = current.connect || '';
		linkPlatformInput.value = current.platformVersion || '';
		linkClientKindSelect.value = current.clientKind || 'auto';
		linkExtraArgsInput.value = current.extraArgs || '';
		linkIsDefaultInput.checked = current.id === model.defaultLinkId || current.isDefault === true;
		linkPinnedInput.checked = current.pinned === true;

		linkSecretCard.classList.remove('hidden');
		if (current.hasPassword) {
			linkSecretStatus.textContent = 'Пароль сохранён в SecretStorage (••••••••, ключ ' + current.secretKeyId + ').';
			setLinkPwdBtn.textContent = 'Изменить пароль…';
			clearLinkPwdBtn.classList.remove('hidden');
		} else {
			linkSecretStatus.textContent = 'Пароль не задан. Хранится только в VS Code SecretStorage.';
			setLinkPwdBtn.textContent = 'Задать пароль…';
			clearLinkPwdBtn.classList.add('hidden');
		}
	}

	function renderDotEnv() {
		const model = state.model;
		if (!model) {
			return;
		}
		const dotEnv = model.dotEnv;

		if (dotEnv.exists && dotEnv.gitIgnored === false) {
			gitignoreBanner.className = 'pe-banner is-warn';
			gitignoreBannerText.textContent =
				'Внимание: файл .env не исключён в .gitignore. Добавьте его в .gitignore, чтобы не допустить утечки секретов. Автокоммит отключён.';
			addGitignoreBtn.classList.remove('hidden');
		} else if (dotEnv.exists && dotEnv.gitIgnored === true) {
			gitignoreBanner.className = 'pe-banner is-ok';
			gitignoreBannerText.textContent = 'Файл .env игнорируется Git (.gitignore).';
			addGitignoreBtn.classList.add('hidden');
		} else {
			gitignoreBanner.className = 'pe-banner hidden';
			addGitignoreBtn.classList.add('hidden');
		}

		createDotEnvBtn.classList.toggle('hidden', dotEnv.exists);
		openDotEnvBtn.classList.toggle('hidden', !dotEnv.exists);
		addEnvForm.classList.toggle('hidden', !dotEnv.exists);

		if (dotEnv.error) {
			const errEl = document.createElement('div');
			errEl.className = 'pe-empty-card';
			errEl.textContent = dotEnv.error;
			dotenvRows.replaceChildren(errEl);
			return;
		}

		if (!dotEnv.exists) {
			const empty = document.createElement('div');
			empty.className = 'pe-empty-card';
			empty.textContent = 'Файл .env в корне проекта не найден. Нажмите «Создать .env».';
			dotenvRows.replaceChildren(empty);
			return;
		}

		const visible = dotEnv.entries.filter((entry) =>
			matchesFilter([entry.key, entry.isSecret ? '' : entry.value, entry.inlineComment])
		);

		if (visible.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'pe-empty-card';
			empty.textContent = dotEnv.entries.length === 0
				? 'В .env пока нет активных переменных (или все строки закомментированы).'
				: 'Нет переменных, подходящих под фильтр.';
			dotenvRows.replaceChildren(empty);
			return;
		}

		const rowElements = [];
		for (const entry of visible) {
			const row = document.createElement('div');
			row.className = 'pe-env-row';

			const main = document.createElement('div');
			main.className = 'pe-env-row-main';

			const keyWrap = document.createElement('div');
			keyWrap.className = 'pe-env-key-wrap';

			const keyEl = document.createElement('span');
			keyEl.className = 'pe-env-key';
			keyEl.textContent = entry.key;
			keyWrap.appendChild(keyEl);

			const badgeRow = document.createElement('div');
			badgeRow.className = 'pe-link-badges';
			if (entry.isReadOnlyBlocked) {
				badgeRow.appendChild(createBadge('Заблокировано (SYNC_IB_*)', 'is-blocked'));
			}
			if (entry.isSecret) {
				badgeRow.appendChild(createBadge('Секрет', 'is-default'));
			}
			if (badgeRow.childNodes.length > 0) {
				keyWrap.appendChild(badgeRow);
			}

			const control = document.createElement('div');
			control.className = 'pe-env-control';

			const actions = document.createElement('div');
			actions.className = 'pe-env-row-actions';

			if (entry.isReadOnlyBlocked) {
				const mask = document.createElement('span');
				mask.className = 'pe-env-mask';
				mask.textContent = entry.isSecret
					? (entry.hasValue ? entry.displayValue : '(не задано)')
					: (entry.displayValue || '(пусто)');
				control.appendChild(mask);
			} else if (entry.isSecret) {
				const mask = document.createElement('span');
				mask.className = 'pe-env-mask';
				mask.textContent = entry.hasValue ? entry.displayValue : '(не задано)';
				control.appendChild(mask);

				const setBtn = document.createElement('button');
				setBtn.type = 'button';
				setBtn.className = 'ghost-btn agy-btn';
				setBtn.textContent = entry.hasValue ? 'Изменить…' : 'Задать…';
				setBtn.addEventListener('click', () => post({ type: 'setEnvSecret', key: entry.key }));
				actions.appendChild(setBtn);

				if (entry.hasValue) {
					const clearBtn = document.createElement('button');
					clearBtn.type = 'button';
					clearBtn.className = 'ghost-btn agy-btn';
					clearBtn.textContent = 'Очистить';
					clearBtn.addEventListener('click', () => post({ type: 'clearEnvSecret', key: entry.key }));
					actions.appendChild(clearBtn);
				}

				const delBtn = document.createElement('button');
				delBtn.type = 'button';
				delBtn.className = 'ghost-btn agy-btn pe-danger-btn';
				delBtn.textContent = '✕';
				delBtn.title = 'Удалить переменную из .env';
				delBtn.addEventListener('click', () => post({ type: 'deleteEnvKey', key: entry.key }));
				actions.appendChild(delBtn);
			} else {
				const input = document.createElement('input');
				input.type = 'text';
				input.value = entry.value || '';
				input.setAttribute('aria-label', 'Значение ' + entry.key);
				control.appendChild(input);

				const saveBtn = document.createElement('button');
				saveBtn.type = 'button';
				saveBtn.className = 'ghost-btn agy-btn';
				saveBtn.textContent = 'Сохранить';
				const commit = () => {
					if (input.value !== (entry.value || '')) {
						post({ type: 'setEnvValue', key: entry.key, value: input.value });
					}
				};
				saveBtn.addEventListener('click', () => {
					post({ type: 'setEnvValue', key: entry.key, value: input.value });
				});
				input.addEventListener('keydown', (event) => {
					if (event.key === 'Enter') {
						event.preventDefault();
						commit();
					}
				});
				actions.appendChild(saveBtn);

				const delBtn = document.createElement('button');
				delBtn.type = 'button';
				delBtn.className = 'ghost-btn agy-btn pe-danger-btn';
				delBtn.textContent = '✕';
				delBtn.title = 'Удалить переменную из .env';
				delBtn.addEventListener('click', () => post({ type: 'deleteEnvKey', key: entry.key }));
				actions.appendChild(delBtn);
			}

			main.appendChild(keyWrap);
			main.appendChild(control);
			main.appendChild(actions);
			row.appendChild(main);

			if (entry.isReadOnlyBlocked && entry.blockReason) {
				const sub = document.createElement('div');
				sub.className = 'pe-env-sub is-blocked';
				sub.textContent = entry.blockReason;
				row.appendChild(sub);
			} else if (entry.inlineComment) {
				const sub = document.createElement('div');
				sub.className = 'pe-env-sub';
				sub.textContent = 'Строка ' + entry.lineNumber + ' · ' + entry.inlineComment;
				row.appendChild(sub);
			}

			rowElements.push(row);
		}
		dotenvRows.replaceChildren(...rowElements);
	}

	function syncAddEnvFormMode() {
		const key = newEnvKeyInput.value.trim();
		const blocked = BLOCKED_SYNC_RE.test(key);
		const isSecret = SECRET_KEY_RE.test(key);

		newEnvValueInput.disabled = blocked || isSecret;
		if (blocked) {
			newEnvValueInput.value = '';
			newEnvValueInput.placeholder = 'Переменные SYNC_IB_* заблокированы';
			addEnvBtn.disabled = true;
			addEnvBtn.textContent = 'Заблокировано';
		} else if (isSecret) {
			newEnvValueInput.value = '';
			newEnvValueInput.placeholder = 'Секрет задаётся через защищённое окно VS Code';
			addEnvBtn.disabled = false;
			addEnvBtn.textContent = '＋ Добавить секрет…';
		} else {
			newEnvValueInput.placeholder = 'Значение переменной';
			addEnvBtn.disabled = false;
			addEnvBtn.textContent = '＋ Добавить';
		}
	}

	function renderAll() {
		if (!state.model) {
			return;
		}
		if (!state.creatingNew) {
			const exists = state.selectedLinkId && state.model.links.some((item) => item.id === state.selectedLinkId);
			if (!exists) {
				state.selectedLinkId = state.model.defaultLinkId || (state.model.links[0] ? state.model.links[0].id : null);
			}
		}
		renderHeader();
		renderLinksList();
		renderLinkForm();
		renderDotEnv();
	}

	// Event Listeners
	tabLinksBtn.addEventListener('click', () => setActiveTab('links'));
	tabDotenvBtn.addEventListener('click', () => setActiveTab('dotenv'));
	filterInput.addEventListener('input', () => {
		state.filter = filterInput.value.trim();
		renderLinksList();
		renderDotEnv();
	});

	addLinkBtn.addEventListener('click', () => {
		setActiveTab('links');
		state.creatingNew = true;
		state.selectedLinkId = null;
		state.draftInfobaseId = undefined;
		clearNotice('links');
		renderLinksList();
		renderLinkForm();
		linkNameInput.focus();
	});

	pickV8iBtn.addEventListener('click', () => {
		setActiveTab('links');
		post({ type: 'pickFromV8i' });
	});

	formPickV8iBtn.addEventListener('click', () => {
		post({ type: 'pickFromV8i', targetLinkId: state.creatingNew ? '__new__' : state.selectedLinkId || '__new__' });
	});

	openJsonBtn.addEventListener('click', () => post({ type: 'openJson' }));

	formDeleteBtn.addEventListener('click', () => {
		const current = selectedLink();
		if (current) {
			post({ type: 'removeLink', linkId: current.id });
		}
	});

	setLinkPwdBtn.addEventListener('click', () => {
		const current = selectedLink();
		if (current) {
			post({ type: 'setLinkPassword', linkId: current.id });
		}
	});

	clearLinkPwdBtn.addEventListener('click', () => {
		const current = selectedLink();
		if (current) {
			post({ type: 'clearLinkPassword', linkId: current.id });
		}
	});

	linkForm.addEventListener('submit', (event) => {
		event.preventDefault();
		clearNotice('links');
		const current = selectedLink();
		const infobaseId = state.draftInfobaseId || (current ? current.infobaseId : undefined);
		const draft = {
			...(current ? { id: current.id, source: current.source } : { source: 'manual' }),
			...(infobaseId ? { infobaseId } : {}),
			name: linkNameInput.value.trim(),
			connect: linkConnectInput.value.trim(),
			ibUser: linkUserInput.value.trim(),
			platformVersion: linkPlatformInput.value.trim(),
			clientKind: linkClientKindSelect.value,
			extraArgs: linkExtraArgsInput.value.trim(),
			isDefault: linkIsDefaultInput.checked,
			pinned: linkPinnedInput.checked,
		};
		state.creatingNew = false;
		state.draftInfobaseId = undefined;
		post({ type: 'upsertLink', draft });
	});

	createDotEnvBtn.addEventListener('click', () => post({ type: 'createDotEnv' }));
	openDotEnvBtn.addEventListener('click', () => post({ type: 'openDotEnvText' }));
	addGitignoreBtn.addEventListener('click', () => post({ type: 'addEnvToGitignore' }));
	newEnvKeyInput.addEventListener('input', syncAddEnvFormMode);

	addEnvForm.addEventListener('submit', (event) => {
		event.preventDefault();
		clearNotice('dotenv');
		const key = newEnvKeyInput.value.trim();
		if (!key) {
			return;
		}
		if (BLOCKED_SYNC_RE.test(key)) {
			showNotice('dotenv', 'error', 'Добавление переменных SYNC_IB_* заблокировано политикой безопасности.');
			return;
		}
		if (SECRET_KEY_RE.test(key)) {
			post({ type: 'addEnvSecret', key });
			newEnvKeyInput.value = '';
			newEnvValueInput.value = '';
			syncAddEnvFormMode();
			return;
		}
		post({ type: 'setEnvValue', key, value: newEnvValueInput.value });
		newEnvKeyInput.value = '';
		newEnvValueInput.value = '';
		syncAddEnvFormMode();
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg) {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			applyTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'model' && msg.model) {
			state.model = msg.model;
			renderAll();
			return;
		}
		if (msg.type === 'notice') {
			showNotice(msg.scope, msg.kind, msg.message);
			return;
		}
		if (msg.type === 'v8iPicked' && msg.entry) {
			linkNameInput.value = msg.entry.name || '';
			linkConnectInput.value = msg.entry.connect || '';
			state.draftInfobaseId = msg.entry.infobaseId || undefined;
			if (msg.entry.platformVersion) {
				linkPlatformInput.value = msg.entry.platformVersion;
			}
		}
	});

	syncAddEnvFormMode();
	post({ type: 'ready' });
})();
