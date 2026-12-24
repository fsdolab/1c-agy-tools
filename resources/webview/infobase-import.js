// 1C-AGY Studio UI — Мастер импорта конфигурации и расширений из ИБ.
// Построение интерфейса выполняется строго через безопасный DOM API.

(function () {
	'use strict';

	const vscode = acquireVsCodeApi();

	const el = {
		pageTitle: document.getElementById('pageTitle'),
		pageSubtitle: document.getElementById('pageSubtitle'),
		modeCfgBtn: document.getElementById('modeCfgBtn'),
		modeExtBtn: document.getElementById('modeExtBtn'),
		bannerSlot: document.getElementById('bannerSlot'),
		baseProjectLabel: document.getElementById('baseProjectLabel'),
		baseProjectCell: document.getElementById('baseProjectCell'),
		baseProjectSelect: document.getElementById('baseProjectSelect'),
		projectNameLabel: document.getElementById('projectNameLabel'),
		projectNameCell: document.getElementById('projectNameCell'),
		projectNameInput: document.getElementById('projectNameInput'),
		versionSelect: document.getElementById('versionSelect'),
		infobaseSelect: document.getElementById('infobaseSelect'),
		refreshIbBtn: document.getElementById('refreshIbBtn'),
		manualIbBtn: document.getElementById('manualIbBtn'),
		manualIbRow: document.getElementById('manualIbRow'),
		manualIbName: document.getElementById('manualIbName'),
		manualIbConnect: document.getElementById('manualIbConnect'),
		applyManualIbBtn: document.getElementById('applyManualIbBtn'),
		wsModeLabel: document.getElementById('wsModeLabel'),
		wsModeCell: document.getElementById('wsModeCell'),
		layoutGroupedBtn: document.getElementById('layoutGroupedBtn'),
		layoutFlatBtn: document.getElementById('layoutFlatBtn'),
		wsNewBtn: document.getElementById('wsNewBtn'),
		wsExistingBtn: document.getElementById('wsExistingBtn'),
		baseDirInput: document.getElementById('baseDirInput'),
		browseBaseDirBtn: document.getElementById('browseBaseDirBtn'),
		wsPreviewHint: document.getElementById('wsPreviewHint'),
		extTargetLabel: document.getElementById('extTargetLabel'),
		extTargetCell: document.getElementById('extTargetCell'),
		customTargetInput: document.getElementById('customTargetInput'),
		browseCustomTargetBtn: document.getElementById('browseCustomTargetBtn'),
		extTargetHint: document.getElementById('extTargetHint'),
		credsBadge: document.getElementById('credsBadge'),
		ibUserInput: document.getElementById('ibUserInput'),
		ibPasswordInput: document.getElementById('ibPasswordInput'),
		savePasswordChk: document.getElementById('savePasswordChk'),
		loadExtBtn: document.getElementById('loadExtBtn'),
		extSectionTitle: document.getElementById('extSectionTitle'),
		extCountPill: document.getElementById('extCountPill'),
		extMetaText: document.getElementById('extMetaText'),
		extErrorBox: document.getElementById('extErrorBox'),
		extTableBody: document.getElementById('extTableBody'),
		extEmptyState: document.getElementById('extEmptyState'),
		selectAllBtn: document.getElementById('selectAllBtn'),
		deselectAllBtn: document.getElementById('deselectAllBtn'),
		onlyNewBtn: document.getElementById('onlyNewBtn'),
		refreshExtBtn: document.getElementById('refreshExtBtn'),
		addManualExtBtn: document.getElementById('addManualExtBtn'),
		manualExtRow: document.getElementById('manualExtRow'),
		manualExtNameInput: document.getElementById('manualExtNameInput'),
		confirmManualExtBtn: document.getElementById('confirmManualExtBtn'),
		cancelManualExtBtn: document.getElementById('cancelManualExtBtn'),
		bindIbWrap: document.getElementById('bindIbWrap'),
		bindIbChk: document.getElementById('bindIbChk'),
		starterEnvWrap: document.getElementById('starterEnvWrap'),
		starterEnvChk: document.getElementById('starterEnvChk'),
		extSlugHeader: document.getElementById('extSlugHeader'),
		extPrimaryHeader: document.getElementById('extPrimaryHeader'),
		postActionWrap: document.getElementById('postActionWrap'),
		postActionSelect: document.getElementById('postActionSelect'),
		refreshMetaWrap: document.getElementById('refreshMetaWrap'),
		refreshMetaChk: document.getElementById('refreshMetaChk'),
		overwriteWrap: document.getElementById('overwriteWrap'),
		allowOverwriteChk: document.getElementById('allowOverwriteChk'),
		overwriteLabel: document.getElementById('overwriteLabel'),
		validationBox: document.getElementById('validationBox'),
		footerHint: document.getElementById('footerHint'),
		runBtn: document.getElementById('runBtn'),
		cancelBtn: document.getElementById('cancelBtn'),
		progressCard: document.getElementById('progressCard'),
		progressMessage: document.getElementById('progressMessage'),
		cancelRunBtn: document.getElementById('cancelRunBtn'),
		progressFill: document.getElementById('progressFill'),
		runLogList: document.getElementById('runLogList'),
		resultCard: document.getElementById('resultCard'),
		resultTitle: document.getElementById('resultTitle'),
		resultDetail: document.getElementById('resultDetail'),
		resultFailures: document.getElementById('resultFailures'),
		resultActions: document.getElementById('resultActions'),
		resOpenWindowBtn: document.getElementById('resOpenWindowBtn'),
		resOpenNewWindowBtn: document.getElementById('resOpenNewWindowBtn'),
		resOpenEdtBtn: document.getElementById('resOpenEdtBtn'),
		resOpenControlCenterBtn: document.getElementById('resOpenControlCenterBtn'),
		resRevealBtn: document.getElementById('resRevealBtn'),
		resCompareBtn: document.getElementById('resCompareBtn'),
	};

	let state = null;
	let lastCredsUserSynced = '';

	function applyTheme(uiTheme) {
		if (!uiTheme) {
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

	function setInputIfIdle(inputEl, value) {
		if (!inputEl || document.activeElement === inputEl) {
			return;
		}
		const next = typeof value === 'string' ? value : '';
		if (inputEl.value !== next) {
			inputEl.value = next;
		}
	}

	function rebuildSelectOptions(selectEl, items, selectedValue) {
		const nodes = [];
		for (let i = 0; i < items.length; i += 1) {
			const opt = document.createElement('option');
			opt.value = items[i].value;
			opt.textContent = items[i].label;
			if (items[i].disabled) {
				opt.disabled = true;
			}
			nodes.push(opt);
		}
		selectEl.replaceChildren(...nodes);
		if (selectedValue !== undefined && selectedValue !== null) {
			selectEl.value = String(selectedValue);
		}
	}

	function statusLabel(status) {
		if (status === 'existing') {
			return { text: 'Уже в проекте', cls: 'is-info' };
		}
		if (status === 'conflict') {
			return { text: 'Конфликт', cls: 'is-danger' };
		}
		return { text: 'Новое в ИБ', cls: 'is-ok' };
	}

	function renderBanner(s) {
		el.bannerSlot.classList.add('hidden');
		el.bannerSlot.classList.remove('is-warn', 'is-danger', 'is-info');
		const selectedIb =
			s.selectedInfobaseId === '__manual__'
				? s.manualInfobase
				: (s.infobases || []).find((i) => i.id === s.selectedInfobaseId);

		if (selectedIb && selectedIb.blockedReason) {
			el.bannerSlot.textContent = `⛔ ${selectedIb.blockedReason}`;
			el.bannerSlot.classList.remove('hidden');
			el.bannerSlot.classList.add('is-danger');
			return;
		}

		if (s.mode === 'extensions') {
			if (!s.selectedBaseProjectId) {
				el.bannerSlot.textContent =
					'⚠ Если не выбрать базовый проект, то будут созданы независимые проекты расширений.';
				el.bannerSlot.classList.remove('hidden');
				el.bannerSlot.classList.add('is-warn');
				return;
			}
			const bp = (s.baseProjects || []).find((p) => p.id === s.selectedBaseProjectId);
			if (bp) {
				const verText = bp.runtimeVersion ? ` · Платформа: ${bp.runtimeVersion}` : '';
				const isGrouped =
					s.resolvedDeploymentLayout === 'grouped' || bp.deploymentLayout === 'grouped' || bp.hasCfeDir;
				const layoutText = isGrouped ? ' · Схема Б (cfg/ + cfe/<slug>/)' : ' · Workspace EDT';
				el.bannerSlot.textContent = `Базовый проект: ${bp.edtProjectName}${verText}${layoutText} · Каталог: ${s.resolvedExtensionsDir || bp.defaultExtensionsDir}`;
				el.bannerSlot.classList.remove('hidden');
				el.bannerSlot.classList.add('is-info');
			}
		}
	}

	function renderExtensionRows(s) {
		const rows = Array.isArray(s.extensionRows) ? s.extensionRows : [];
		const checkedCount = rows.filter((r) => r.checked).length;
		el.extCountPill.textContent = `Выбрано: ${checkedCount} из ${rows.length}`;
		el.extMetaText.textContent = s.extensionsLoading ? 'Загрузка списка расширений из ИБ…' : (s.extensionsMeta || '');

		if (s.extensionsLoadError) {
			el.extErrorBox.textContent = s.extensionsLoadError;
			el.extErrorBox.classList.remove('hidden');
		} else {
			el.extErrorBox.classList.add('hidden');
			el.extErrorBox.textContent = '';
		}

		const focusedExt =
			document.activeElement && document.activeElement.dataset
				? document.activeElement.dataset.projForExt
				: undefined;
		const focusedCaret =
			focusedExt && typeof document.activeElement.selectionStart === 'number'
				? document.activeElement.selectionStart
				: null;

		const trNodes = [];
		for (let i = 0; i < rows.length; i += 1) {
			const row = rows[i];
			const tr = document.createElement('tr');

			const tdChk = document.createElement('td');
			tdChk.className = 'ibi-col-chk';
			const chk = document.createElement('input');
			chk.type = 'checkbox';
			chk.checked = Boolean(row.checked);
			chk.disabled = Boolean(s.running);
			chk.addEventListener('change', () => {
				vscode.postMessage({ type: 'toggleExtension', extName: row.extName, checked: chk.checked });
			});
			tdChk.appendChild(chk);

			const tdName = document.createElement('td');
			tdName.className = 'ibi-col-name';
			const nameWrap = document.createElement('div');
			nameWrap.className = 'ibi-ext-name-cell';
			const cfeTag = document.createElement('span');
			cfeTag.className = 'ibi-cfe-tag';
			cfeTag.textContent = 'CFE';
			const nameSpan = document.createElement('span');
			nameSpan.textContent = row.extName;
			nameWrap.append(cfeTag, nameSpan);
			tdName.appendChild(nameWrap);

			const tdProj = document.createElement('td');
			tdProj.className = 'ibi-col-proj';
			const projInput = document.createElement('input');
			projInput.type = 'text';
			projInput.className = 'ibi-input ibi-proj-input';
			projInput.value = row.projectName || '';
			projInput.disabled = Boolean(s.running);
			projInput.dataset.projForExt = row.extName;
			projInput.addEventListener('input', () => {
				vscode.postMessage({
					type: 'editExtensionProjectName',
					extName: row.extName,
					value: projInput.value,
				});
			});
			tdProj.appendChild(projInput);

			const showGroupedCols = (s.resolvedDeploymentLayout || s.deploymentLayout) === 'grouped';
			const tdSlug = document.createElement('td');
			tdSlug.className = showGroupedCols ? 'ibi-col-slug' : 'ibi-col-slug hidden';
			const slugInput = document.createElement('input');
			slugInput.type = 'text';
			slugInput.className = 'ibi-input ibi-proj-input';
			slugInput.placeholder = 'osn';
			slugInput.value = row.slug || '';
			slugInput.disabled = Boolean(s.running);
			slugInput.addEventListener('change', () => {
				vscode.postMessage({ type: 'editExtensionSlug', extName: row.extName, value: slugInput.value });
			});
			tdSlug.appendChild(slugInput);

			const tdPrimary = document.createElement('td');
			tdPrimary.className = s.mode === 'configuration' ? 'ibi-col-primary' : 'ibi-col-primary hidden';
			const prioRadio = document.createElement('input');
			prioRadio.type = 'radio';
			prioRadio.name = 'primaryExt';
			prioRadio.checked = Boolean(row.isPrimary);
			prioRadio.disabled = Boolean(s.running);
			prioRadio.addEventListener('change', () => {
				vscode.postMessage({ type: 'setPrimaryExtension', extName: row.extName });
			});
			tdPrimary.appendChild(prioRadio);

			const tdStatus = document.createElement('td');
			tdStatus.className = 'ibi-col-status';
			const stInfo = statusLabel(row.status);
			const pill = document.createElement('span');
			pill.className = `ibi-pill ${stInfo.cls}`;
			pill.textContent = stInfo.text;
			if (row.conflictReason) {
				pill.title = row.conflictReason;
			}
			tdStatus.appendChild(pill);

			tr.append(tdChk, tdName, tdProj, tdSlug, tdPrimary, tdStatus);
			trNodes.push(tr);
		}

		el.extTableBody.replaceChildren(...trNodes);

		if (focusedExt) {
			const matchInput = el.extTableBody.querySelector(
				`input[data-proj-for-ext="${CSS.escape(focusedExt)}"]`
			);
			if (matchInput) {
				matchInput.focus();
				if (focusedCaret !== null) {
					try {
						matchInput.setSelectionRange(focusedCaret, focusedCaret);
					} catch {
						// ignore
					}
				}
			}
		}

		if (rows.length === 0) {
			el.extEmptyState.classList.remove('hidden');
			if (s.extensionsLoading) {
				el.extEmptyState.textContent = 'Загрузка списка расширений из информационной базы…';
			} else if (s.extensionsAuthNeeded) {
				el.extEmptyState.textContent = 'Укажите логин и пароль ИБ выше и нажмите «Загрузить расширения».';
			} else if (s.extensionsMeta && s.extensionsMeta.startsWith('В ИБ нет')) {
				el.extEmptyState.textContent = 'В выбранной информационной базе нет расширений конфигурации.';
			} else {
				el.extEmptyState.textContent = 'Нажмите «Загрузить расширения» или «+ Вручную».';
			}
		} else {
			el.extEmptyState.classList.add('hidden');
		}
	}

	function renderValidation(s) {
		const suppressAfterRun = Boolean(s.running || (s.lastResult && s.lastResult.ok));
		if (suppressAfterRun) {
			el.validationBox.classList.add('hidden');
			el.validationBox.replaceChildren();
			el.overwriteWrap.classList.add('hidden');
			el.allowOverwriteChk.checked = false;
			el.runBtn.disabled = Boolean(s.running);
			el.runBtn.textContent = s.mode === 'extensions' ? 'Импортировать расширения' : 'Импорт';
			el.footerHint.textContent =
				s.mode === 'extensions'
					? s.resolvedBaseProjectName
						? `Base-Project: ${s.resolvedBaseProjectName}`
						: 'Независимые проекты расширений (без Base-Project)'
					: s.resolvedWorkspaceDir
						? `Workspace: ${s.resolvedWorkspaceDir}`
						: '';
			return;
		}

		const v = s.validation || { valid: false, errors: [], warnings: [], conflicts: [] };
		const nodes = [];
		for (let i = 0; i < (v.errors || []).length; i += 1) {
			const div = document.createElement('div');
			div.className = 'ibi-val-error';
			div.textContent = `✕ ${v.errors[i]}`;
			nodes.push(div);
		}
		for (let i = 0; i < (v.warnings || []).length; i += 1) {
			const div = document.createElement('div');
			div.className = 'ibi-val-warn';
			div.textContent = `⚠ ${v.warnings[i]}`;
			nodes.push(div);
		}
		if (nodes.length > 0) {
			el.validationBox.replaceChildren(...nodes);
			el.validationBox.classList.remove('hidden');
		} else {
			el.validationBox.classList.add('hidden');
			el.validationBox.replaceChildren();
		}

		const hasConflicts = Array.isArray(v.conflicts) && v.conflicts.length > 0;
		el.overwriteWrap.classList.toggle('hidden', !hasConflicts);
		if (hasConflicts) {
			el.overwriteLabel.textContent = `Перезаписать существующие проекты (${v.conflicts.join(', ')})`;
		}
		el.allowOverwriteChk.checked = Boolean(s.allowOverwrite);

		el.runBtn.disabled = Boolean(s.running || !v.valid);
		el.runBtn.textContent = s.mode === 'extensions' ? 'Импортировать расширения' : 'Импорт';
		el.footerHint.textContent =
			s.mode === 'extensions'
				? s.resolvedBaseProjectName
					? `Base-Project: ${s.resolvedBaseProjectName}`
					: 'Независимые проекты расширений (без Base-Project)'
				: s.resolvedWorkspaceDir
					? `Workspace: ${s.resolvedWorkspaceDir}`
					: '';
	}

	function renderProgressAndResult(s) {
		el.progressCard.classList.toggle('hidden', !s.running);
		if (s.running) {
			el.progressMessage.textContent = s.progressMessage || 'Выполняется…';
			const pct = Math.max(2, Math.min(100, Number(s.progressPercent) || 2));
			el.progressFill.style.width = `${pct}%`;
			const items = (s.runLog || []).slice(-10).map((line) => {
				const li = document.createElement('li');
				li.textContent = line;
				return li;
			});
			el.runLogList.replaceChildren(...items);
		}

		const res = s.lastResult;
		if (!res || s.running) {
			el.resultCard.classList.add('hidden');
			return;
		}
		el.resultCard.classList.remove('hidden', 'is-ok', 'is-fail');
		el.resultCard.classList.add(res.ok ? 'is-ok' : 'is-fail');
		el.resultTitle.textContent = res.ok ? `✓ ${res.title}` : `✕ ${res.title}`;
		el.resultDetail.textContent = res.detail || '';

		const fails = Array.isArray(res.failedExtensions) ? res.failedExtensions : [];
		if (fails.length > 0) {
			const nodes = fails.map((f) => {
				const li = document.createElement('li');
				li.textContent = `${f.extName}: ${f.error}`;
				return li;
			});
			el.resultFailures.replaceChildren(...nodes);
			el.resultFailures.classList.remove('hidden');
		} else {
			el.resultFailures.classList.add('hidden');
			el.resultFailures.replaceChildren();
		}
		el.resultActions.classList.toggle('hidden', !res.ok);
	}

	function render(s) {
		state = s;
		applyTheme(s.uiTheme);

		const isExt = s.mode === 'extensions';
		el.pageTitle.textContent = isExt
			? 'Импорт расширений конфигурации из ИБ'
			: 'Импорт конфигурации и расширений из ИБ';
		el.pageSubtitle.textContent = isExt
			? 'Добавление расширений из информационной базы в существующий проект или создание независимых проектов'
			: 'Создание рабочей области 1C:EDT и выбор расширений из информационной базы';

		el.modeCfgBtn.classList.toggle('is-active', !isExt);
		el.modeCfgBtn.setAttribute('aria-selected', String(!isExt));
		el.modeExtBtn.classList.toggle('is-active', isExt);
		el.modeExtBtn.setAttribute('aria-selected', String(isExt));

		el.baseProjectLabel.classList.toggle('hidden', !isExt);
		el.baseProjectCell.classList.toggle('hidden', !isExt);
		el.projectNameLabel.classList.toggle('hidden', isExt);
		el.projectNameCell.classList.toggle('hidden', isExt);
		el.wsModeLabel.classList.toggle('hidden', isExt);
		el.wsModeCell.classList.toggle('hidden', isExt);
		el.extTargetLabel.classList.toggle('hidden', !isExt);
		el.extTargetCell.classList.toggle('hidden', !isExt);
		el.onlyNewBtn.classList.toggle('hidden', !isExt);
		el.bindIbWrap.classList.toggle('hidden', isExt);
		if (el.starterEnvWrap) el.starterEnvWrap.classList.toggle('hidden', isExt);
		if (el.extSlugHeader) el.extSlugHeader.classList.toggle('hidden', (s.resolvedDeploymentLayout || s.deploymentLayout) !== 'grouped');
		if (el.extPrimaryHeader) el.extPrimaryHeader.classList.toggle('hidden', isExt);
		el.postActionWrap.classList.toggle('hidden', isExt);
		el.refreshMetaWrap.classList.toggle('hidden', !isExt);

		el.extSectionTitle.textContent = isExt
			? 'Импортировать расширения конфигурации:'
			: 'Расширения конфигурации, дополнительно импортируемые в новые проекты:';

		// Базовые проекты
		const bpItems = [{ value: '', label: '— Не выбран (независимые проекты расширений) —' }];
		for (const bp of s.baseProjects || []) {
			const suffix = bp.runtimeVersion ? ` (${bp.runtimeVersion})` : '';
			const cfeCount = Array.isArray(bp.existingExtensionNames) ? bp.existingExtensionNames.length : 0;
			const tag = cfeCount > 0 ? ` · CFE: ${cfeCount}` : '';
			bpItems.push({ value: bp.id, label: `${bp.edtProjectName}${suffix}${tag}` });
		}
		rebuildSelectOptions(el.baseProjectSelect, bpItems, s.selectedBaseProjectId || '');

		// Версии платформы
		const shortSet = new Set();
		const verItems = [{ value: 'auto', label: 'Авто (определить из XML)' }];
		for (const v of s.platformVersions || []) {
			const short = String(v).split('.').slice(0, 3).join('.');
			if (!shortSet.has(short)) {
				shortSet.add(short);
				verItems.push({ value: short, label: short });
			}
		}
		if (s.platformVersion && s.platformVersion !== 'auto' && !shortSet.has(s.platformVersion)) {
			verItems.push({ value: s.platformVersion, label: s.platformVersion });
		}
		rebuildSelectOptions(el.versionSelect, verItems, s.platformVersion || 'auto');

		// Информационные базы
		const ibItems = [];
		if (s.manualInfobase) {
			ibItems.push({
				value: '__manual__',
				label: `${s.manualInfobase.name} (вручную)`,
			});
		}
		for (const ib of s.infobases || []) {
			const mark = ib.blockedReason ? ' ⛔' : '';
			ibItems.push({
				value: ib.id,
				label: `${ib.name}${mark} — ${ib.connect}`,
			});
		}
		if (ibItems.length === 0) {
			ibItems.push({ value: '', label: 'Список информационных баз пуст' });
		}
		rebuildSelectOptions(el.infobaseSelect, ibItems, s.selectedInfobaseId || '');

		setInputIfIdle(el.projectNameInput, s.projectName);
		setInputIfIdle(el.baseDirInput, s.baseDir);
		setInputIfIdle(el.customTargetInput, s.customTargetDir);

		if (el.layoutGroupedBtn) el.layoutGroupedBtn.classList.toggle('is-active', s.deploymentLayout !== 'flat');
		if (el.layoutFlatBtn) el.layoutFlatBtn.classList.toggle('is-active', s.deploymentLayout === 'flat');
		el.wsNewBtn.classList.toggle('is-active', s.workspaceMode !== 'existingWorkspace');
		el.wsExistingBtn.classList.toggle('is-active', s.workspaceMode === 'existingWorkspace');
		if (!isExt) {
			if (s.resolvedWorkspaceDir) {
				const initText = s.showInitWsHint ? ' (будет создана .metadata/)' : '';
				el.wsPreviewHint.textContent = `Рабочая область: ${s.resolvedWorkspaceDir}${initText}`;
			} else {
				el.wsPreviewHint.textContent = 'Укажите каталог и имя проекта для предпросмотра расположения';
			}
		} else {
			if (s.resolvedExtensionsDir) {
				const initText = s.showInitWsHint ? ' (будет инициализирована .metadata/)' : '';
				const prefixText =
					s.resolvedDeploymentLayout === 'grouped'
						? 'Целевой каталог (Схема Б, cfe/<slug>/): '
						: 'Целевой каталог: ';
				el.extTargetHint.textContent = `${prefixText}${s.resolvedExtensionsDir}${initText}`;
			} else {
				el.extTargetHint.textContent = 'Выберите базовый проект или укажите каталог для независимых расширений';
			}
		}

		// Учётные данные (пароль не приходит из host)
		const creds = s.credsState || { ibUser: '', hasSavedPassword: false, source: 'none' };
		if (creds.ibUser && lastCredsUserSynced !== creds.ibUser && document.activeElement !== el.ibUserInput) {
			el.ibUserInput.value = creds.ibUser;
			lastCredsUserSynced = creds.ibUser;
		} else if (!creds.ibUser && lastCredsUserSynced && document.activeElement !== el.ibUserInput) {
			el.ibUserInput.value = '';
			lastCredsUserSynced = '';
		}
		el.ibPasswordInput.placeholder = creds.hasSavedPassword
			? 'Сохранён в SecretStorage (оставьте пустым)'
			: 'Пароль';
		if (creds.hasSavedPassword) {
			el.credsBadge.textContent = creds.source === 'env' ? 'Из .env' : 'SecretStorage';
			el.credsBadge.className = 'ibi-pill is-ok';
		} else if (creds.ibUser) {
			el.credsBadge.textContent = 'Нужен пароль';
			el.credsBadge.className = 'ibi-pill is-warn';
		} else {
			el.credsBadge.textContent = 'Без пароля / не заданы';
			el.credsBadge.className = 'ibi-pill';
		}

		el.bindIbChk.checked = Boolean(s.bindInfobaseAfterImport);
		if (el.starterEnvChk) el.starterEnvChk.checked = s.createStarterEnv !== false;
		el.refreshMetaChk.checked = Boolean(s.refreshMetadataAfterImport);
		el.postActionSelect.value = s.postAction || 'openInWindow';

		const controlsDisabled = Boolean(s.running);
		el.loadExtBtn.disabled = controlsDisabled || Boolean(s.extensionsLoading);
		el.refreshExtBtn.disabled = controlsDisabled || Boolean(s.extensionsLoading);
		el.selectAllBtn.disabled = controlsDisabled;
		el.deselectAllBtn.disabled = controlsDisabled;
		el.onlyNewBtn.disabled = controlsDisabled;
		el.addManualExtBtn.disabled = controlsDisabled;

		renderBanner(s);
		renderExtensionRows(s);
		renderValidation(s);
		renderProgressAndResult(s);
	}

	// --- Подписки UI ---
	el.modeCfgBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'switchMode', mode: 'configuration' });
	});
	el.modeExtBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'switchMode', mode: 'extensions' });
	});
	el.baseProjectSelect.addEventListener('change', () => {
		vscode.postMessage({ type: 'selectBaseProject', baseProjectId: el.baseProjectSelect.value });
	});
	el.projectNameInput.addEventListener('input', () => {
		vscode.postMessage({ type: 'updateField', projectName: el.projectNameInput.value });
	});
	el.versionSelect.addEventListener('change', () => {
		vscode.postMessage({ type: 'updateField', platformVersion: el.versionSelect.value });
	});
	el.infobaseSelect.addEventListener('change', () => {
		vscode.postMessage({ type: 'selectInfobase', infobaseId: el.infobaseSelect.value });
	});
	el.refreshIbBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'refreshInfobases' });
	});
	el.manualIbBtn.addEventListener('click', () => {
		el.manualIbRow.classList.toggle('hidden');
	});
	el.applyManualIbBtn.addEventListener('click', () => {
		const connect = el.manualIbConnect.value.trim();
		if (!connect) {
			return;
		}
		vscode.postMessage({
			type: 'selectInfobase',
			infobaseId: '__manual__',
			manualName: el.manualIbName.value.trim(),
			manualConnect: connect,
		});
		el.manualIbRow.classList.add('hidden');
	});
	if (el.layoutGroupedBtn) {
		el.layoutGroupedBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'updateField', deploymentLayout: 'grouped' });
		});
	}
	if (el.layoutFlatBtn) {
		el.layoutFlatBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'updateField', deploymentLayout: 'flat' });
		});
	}
	el.wsNewBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'updateField', workspaceMode: 'newWorkspace' });
	});
	el.wsExistingBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'updateField', workspaceMode: 'existingWorkspace' });
	});
	el.baseDirInput.addEventListener('input', () => {
		vscode.postMessage({ type: 'updateField', baseDir: el.baseDirInput.value });
	});
	el.browseBaseDirBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'browseFolder', target: 'baseDir' });
	});
	el.customTargetInput.addEventListener('input', () => {
		vscode.postMessage({ type: 'updateField', customTargetDir: el.customTargetInput.value });
	});
	el.browseCustomTargetBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'browseFolder', target: 'customTargetDir' });
	});
	el.loadExtBtn.addEventListener('click', () => {
		vscode.postMessage({
			type: 'loadExtensions',
			ibUser: el.ibUserInput.value.trim(),
			ibPassword: el.ibPasswordInput.value,
			savePassword: el.savePasswordChk.checked,
			forceRefresh: false,
		});
		el.ibPasswordInput.value = '';
	});
	el.refreshExtBtn.addEventListener('click', () => {
		vscode.postMessage({
			type: 'loadExtensions',
			ibUser: el.ibUserInput.value.trim(),
			ibPassword: el.ibPasswordInput.value,
			savePassword: el.savePasswordChk.checked,
			forceRefresh: true,
		});
		el.ibPasswordInput.value = '';
	});
	el.selectAllBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'selectAllExtensions' });
	});
	el.deselectAllBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'deselectAllExtensions' });
	});
	el.onlyNewBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'selectOnlyNewExtensions' });
	});
	el.addManualExtBtn.addEventListener('click', () => {
		el.manualExtRow.classList.remove('hidden');
		el.manualExtNameInput.focus();
	});
	el.cancelManualExtBtn.addEventListener('click', () => {
		el.manualExtRow.classList.add('hidden');
		el.manualExtNameInput.value = '';
	});
	el.confirmManualExtBtn.addEventListener('click', () => {
		const name = el.manualExtNameInput.value.trim();
		if (!name) {
			return;
		}
		vscode.postMessage({ type: 'addManualExtension', extName: name });
		el.manualExtNameInput.value = '';
		el.manualExtRow.classList.add('hidden');
	});
	el.manualExtNameInput.addEventListener('keydown', (ev) => {
		if (ev.key === 'Enter') {
			el.confirmManualExtBtn.click();
		} else if (ev.key === 'Escape') {
			el.cancelManualExtBtn.click();
		}
	});
	el.bindIbChk.addEventListener('change', () => {
		vscode.postMessage({ type: 'updateField', bindInfobaseAfterImport: el.bindIbChk.checked });
	});
	if (el.starterEnvChk) {
		el.starterEnvChk.addEventListener('change', () => {
			vscode.postMessage({ type: 'updateField', createStarterEnv: el.starterEnvChk.checked });
		});
	}
	el.postActionSelect.addEventListener('change', () => {
		vscode.postMessage({ type: 'updateField', postAction: el.postActionSelect.value });
	});
	el.refreshMetaChk.addEventListener('change', () => {
		vscode.postMessage({ type: 'updateField', refreshMetadataAfterImport: el.refreshMetaChk.checked });
	});
	el.allowOverwriteChk.addEventListener('change', () => {
		vscode.postMessage({ type: 'updateField', allowOverwrite: el.allowOverwriteChk.checked });
	});
	el.runBtn.addEventListener('click', () => {
		if (!state || state.running) {
			return;
		}
		vscode.postMessage({
			type: 'runImport',
			ibUser: el.ibUserInput.value.trim(),
			ibPassword: el.ibPasswordInput.value,
			savePassword: el.savePasswordChk.checked,
		});
		el.ibPasswordInput.value = '';
	});
	el.cancelBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'close' });
	});
	el.cancelRunBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'cancelImport' });
	});
	el.resOpenWindowBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'postAction', action: 'openInCurrentWindow' });
	});
	el.resOpenNewWindowBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'postAction', action: 'openInNewWindow' });
	});
	el.resOpenEdtBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'postAction', action: 'openInEdt' });
	});
	if (el.resOpenControlCenterBtn) {
		el.resOpenControlCenterBtn.addEventListener('click', () => {
			vscode.postMessage({ type: 'postAction', action: 'openControlCenter' });
		});
	}
	el.resRevealBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'postAction', action: 'revealInExplorer' });
	});
	el.resCompareBtn.addEventListener('click', () => {
		vscode.postMessage({ type: 'postAction', action: 'compareWithCurrent' });
	});

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg || typeof msg !== 'object') {
			return;
		}
		if (msg.type === 'agyThemeChanged') {
			applyTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'stateUpdate' && msg.payload) {
			render(msg.payload);
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
