// 1C-AGY Studio UI — Единая панель «1C: AGY Фабрика & Настройка»
// Безопасное построение DOM исключительно через DOM API.

(function () {
	'use strict';

	const vscode = acquireVsCodeApi();

	const ENV_KEYS = [
		'PROJECT_PREFIX',
		'EDT_PROJECT_SRC',
		'EDT_OUTPUT_DIR',
		'EDT_EXT_SRC',
		'EDT_EXT_OUTPUT_DIR',
		'KB_1C_ROOT',
		'SPPR_EXCHANGE_DIR',
		'ELEMENT_EXECUTOR_PATH',
		'VANESSA_AUTOMATION_EPF',
		'VANESSA_EXT_PATH',
		'PGHOST',
		'PGPORT',
		'PGDATABASE',
		'PGUSER',
		'PGPASSWORD',
		'DATA_IB_URL',
		'DATA_IB_USER',
		'DATA_IB_PASSWORD',
		'DATA_IB_TIMEOUT',
		'TECHLOG_CH_URL',
		'TECHLOG_CH_USER',
		'TECHLOG_CH_PASSWORD',
		'TECHLOG_CH_DATABASE',
		'TECHLOG_CH_TIMEOUT',
		'TECHLOG_CH_PROCESS_NAME',
		'TECHLOG_REPORTS_DIR',
		'TECHLOG_ALL_REPORTS_DIR',
		'DEV_IB_CONNECTION',
		'DEV_IB_USER',
		'DEV_IB_PASSWORD',
		'ONEC_BIN_PATH',
		'EDT_CLI_PATH',
		'PROTECTED_IB_PATTERNS',
		'RUNTIME_1C_ALLOWED_DBS',
		'YAXUNIT_CONFIG_PATH',
		'GITLAB_URL',
		'GITLAB_GROUP_PATH',
		'GITLAB_RUNNER_DIR',
		'GITLAB_RUNNER_TAG',
		'GITLAB_RUNNER_DOWNLOAD_URL',
	];

	const DEFAULT_RUNNER_URL =
		'https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest/binaries/gitlab-runner-windows-amd64.exe';
	const DEFAULT_RUNNER_DIR = 'C:\\GitLab-Runner';

	let currentLayout = 'grouped';
	let currentProtocol = 'ssh';
	let currentRepoPlan = [];
	let currentImportItems = [];
	let currentImportLayout = 'grouped';
	let currentRepoSyncExtensions = [];
	let lastRunnerStatus = null;
	let lastRunnerScriptPath = '';
	let logLines = [];

	function byId(id) {
		return document.getElementById(id);
	}

	function setVal(id, val) {
		const el = byId(id);
		if (el && val !== undefined && document.activeElement !== el) {
			el.value = String(val);
		}
	}

	function activateTab(tabName) {
		document.querySelectorAll('.acc-tab-btn').forEach((btn) => {
			const active = btn.dataset.tab === tabName;
			btn.classList.toggle('is-active', active);
			btn.setAttribute('aria-selected', String(active));
		});
		document.querySelectorAll('.acc-tab-panel').forEach((panel) => {
			panel.classList.toggle('is-active', panel.id === 'tab-' + tabName);
		});
	}

	function setBadge(id, text, kind) {
		const el = byId(id);
		if (!el) return;
		el.textContent = text;
		el.className = 'acc-status-value ' + (kind === 'ok' ? 'is-ok' : kind === 'warn' ? 'is-warn' : 'is-muted');
	}

	function setPill(id, text, kind) {
		const el = byId(id);
		if (!el) return;
		el.textContent = text;
		el.className = 'acc-pill' + (kind ? ' is-' + kind : '');
	}

	function appendLog(text, level) {
		const clean = String(text || '').trimEnd();
		if (!clean) return;
		const container = byId('log-output');
		if (!container) return;
		logLines.push(clean);
		const lineEl = document.createElement('div');
		lineEl.className = 'acc-log-line' + (level === 'error' ? ' is-error' : level === 'warn' ? ' is-warn' : '');
		lineEl.textContent = clean;
		container.appendChild(lineEl);
		container.scrollTop = container.scrollHeight;
	}

	function renderAlerts(containerId, hints) {
		const box = byId(containerId);
		if (!box) return;
		if (!hints || hints.length === 0) {
			box.classList.add('hidden');
			box.replaceChildren();
			return;
		}
		const nodes = hints.map((h) => {
			const div = document.createElement('div');
			div.className = 'acc-alert' + (h.severity === 'error' ? ' is-error' : '');
			div.textContent = (h.severity === 'error' ? '✕ ' : '⚠ ') + h.message;
			return div;
		});
		box.replaceChildren(...nodes);
		box.classList.remove('hidden');
	}

	function renderLayoutButtons() {
		byId('btn-layout-grouped')?.classList.toggle('is-active', currentLayout === 'grouped');
		byId('btn-layout-flat')?.classList.toggle('is-active', currentLayout === 'flat');
		setPill('gl-plan-layout-pill', currentLayout === 'grouped' ? 'Схема Б (cfg + cfe)' : 'Схема А (плоская)', 'info');
	}

	function renderProtocolButtons() {
		byId('btn-gl-proto-ssh')?.classList.toggle('is-active', currentProtocol === 'ssh');
		byId('btn-gl-proto-http')?.classList.toggle('is-active', currentProtocol === 'http');
	}

	function collectEnv() {
		const out = {
			PROJECT_LAYOUT: currentLayout,
			GITLAB_REMOTE_PROTOCOL: currentProtocol,
		};
		for (const key of ENV_KEYS) {
			const el = byId('f-' + key);
			if (el) {
				out[key] = el.value;
			}
		}
		const anonEl = byId('f-DATA_IB_ANONYMIZE_chk');
		if (anonEl) out.DATA_IB_ANONYMIZE = anonEl.checked ? 'true' : 'false';
		const anonNerEl = byId('f-DATA_IB_ANONYMIZE_NER_chk');
		if (anonNerEl) out.DATA_IB_ANONYMIZE_NER = anonNerEl.checked ? 'true' : 'false';
		const edtPersEl = byId('f-RUNTIME_1C_EDT_PERSISTENT_chk');
		if (edtPersEl) out.RUNTIME_1C_EDT_PERSISTENT = edtPersEl.checked ? 'true' : 'false';
		const elPath = byId('s-elementPath')?.value;
		if (elPath !== undefined && !out.ELEMENT_EXECUTOR_PATH) {
			out.ELEMENT_EXECUTOR_PATH = elPath;
		}
		return out;
	}

	function collectSettings() {
		return {
			vanessaRunner: byId('s-vanessaRunner').value,
			useVanessaExt: byId('s-useVanessaExt').checked,
			elementPath: byId('s-elementPath').value,
			spprEnabled: byId('s-spprEnabled').checked,
			spprExchangePath: byId('f-SPPR_EXCHANGE_DIR').value,
			moduleRag: byId('s-moduleRag').value,
			moduleTechlogCh: byId('s-moduleTechlogCh').value,
			moduleDataConnector: byId('s-moduleDataConnector').value,
			moduleRepoSync: byId('s-moduleRepoSync').value,
			moduleRuntime: byId('s-moduleRuntime').value,
			agyPluginPath: byId('s-agyPluginPath').value,
		};
	}

	function collectRepoSyncPayload() {
		const primary =
			currentRepoSyncExtensions.find((e) => e.isPrimary) ||
			currentRepoSyncExtensions.find((e) => e.enabled) ||
			currentRepoSyncExtensions[0];
		return {
			repoSync: {
				scope: byId('rs-scope').value,
				onecBinPath: byId('rs-onecBinPath').value,
				edtCliPath: byId('rs-edtCliPath').value,
				ibConnection: byId('rs-ibConnection').value,
				ibUser: byId('rs-ibUser').value,
				repoCfgUrl: byId('rs-repoCfgUrl').value,
				repoExtUrl: primary ? primary.repoUrl : byId('rs-repoExtUrl').value,
				repoExtName: primary ? primary.name : byId('rs-repoExtName').value,
				repoUser: byId('rs-repoUser').value,
				cfgGitDir: byId('rs-cfgGitDir').value,
				cfgEdtDir: byId('rs-cfgEdtDir').value,
				extGitDir: primary ? primary.gitDir : byId('rs-extGitDir').value,
				extEdtDir: primary ? primary.edtDir : byId('rs-extEdtDir').value,
				targetBranch: byId('rs-targetBranch').value,
				runnerTag: byId('f-GITLAB_RUNNER_TAG').value || '1c-windows',
				incremental: byId('rs-incremental').checked,
				autoPush: byId('rs-autoPush').checked,
				updateAgyDocs: byId('rs-updateAgyDocs').checked,
				extensions: currentRepoSyncExtensions.map((ext) => ({ ...ext })),
			},
			ibPassword: byId('rs-ibPassword').value,
			repoPassword: byId('rs-repoPassword').value,
		};
	}

	function renderRepoSyncExtensions(extensions) {
		currentRepoSyncExtensions = Array.isArray(extensions) ? extensions.map((item) => ({ ...item })) : [];
		const wrap = byId('rs-ext-table-wrap');
		const body = byId('rs-ext-body');
		const fallback = byId('rs-ext-fallback-grid');
		if (!wrap || !body || !fallback) return;
		if (currentRepoSyncExtensions.length === 0) {
			body.replaceChildren();
			wrap.classList.add('hidden');
			fallback.classList.remove('hidden');
			return;
		}
		fallback.classList.add('hidden');
		wrap.classList.remove('hidden');
		const rows = currentRepoSyncExtensions.map((ext, idx) => {
			const tr = document.createElement('tr');

			const tdChk = document.createElement('td');
			const chk = document.createElement('input');
			chk.type = 'checkbox';
			chk.checked = Boolean(ext.enabled);
			chk.title = 'Участвует в синхронизации 1C-REP и каскаде GitLab CI';
			chk.addEventListener('change', () => {
				currentRepoSyncExtensions[idx].enabled = chk.checked;
			});
			tdChk.appendChild(chk);

			const tdName = document.createElement('td');
			const nameWrap = document.createElement('span');
			nameWrap.className = 'acc-ext-name-cell';
			const nameText = document.createElement('span');
			nameText.textContent = ext.name;
			nameWrap.appendChild(nameText);
			if (ext.isPrimary) {
				const badge = document.createElement('span');
				badge.className = 'acc-pill is-info';
				badge.textContent = 'Основное';
				nameWrap.appendChild(badge);
			}
			tdName.appendChild(nameWrap);

			const tdUrl = document.createElement('td');
			const urlInp = document.createElement('input');
			urlInp.type = 'text';
			urlInp.className = 'acc-input acc-code';
			urlInp.value = ext.repoUrl || '';
			urlInp.placeholder = `tcp://1c-repo.example.local:2042/myproject/ext/${ext.slug || 'ext'}`;
			urlInp.addEventListener('input', () => {
				const nextUrl = urlInp.value.trim();
				currentRepoSyncExtensions[idx].repoUrl = nextUrl;
				if (nextUrl.length > 0 && !chk.checked) {
					chk.checked = true;
					currentRepoSyncExtensions[idx].enabled = true;
				}
			});
			tdUrl.appendChild(urlInp);

			const tdGit = document.createElement('td');
			const gitCode = document.createElement('span');
			gitCode.className = 'acc-code';
			gitCode.textContent = ext.gitDir || '—';
			tdGit.appendChild(gitCode);

			const tdEdt = document.createElement('td');
			const edtCode = document.createElement('span');
			edtCode.className = 'acc-code';
			edtCode.textContent = ext.edtDir || '—';
			tdEdt.appendChild(edtCode);

			tr.append(tdChk, tdName, tdUrl, tdGit, tdEdt);
			return tr;
		});
		body.replaceChildren(...rows);
	}

	function renderGitlabPrereqBanner(repoSync) {
		const banner = byId('gl-prereq-banner');
		const textEl = byId('gl-prereq-text');
		if (!banner || !textEl) return;
		const missing = [];
		const ibConn = String(repoSync?.ibConnection || '').trim();
		if (!ibConn || /Ref\s*=\s*"?MyBase-STR"?/i.test(ibConn)) {
			missing.push('Сервисная ИБ (SYNC_IB_CONNECTION)');
		}
		if (!repoSync?.hasIbPassword) {
			missing.push('Пароль ИБ (SYNC_IB_PASS)');
		}
		if (!repoSync?.hasRepoPassword) {
			missing.push('Пароль Хранилища (SYNC_REPO_PASS)');
		}
		if (missing.length === 0) {
			banner.classList.add('hidden');
			textEl.textContent = '';
			return;
		}
		textEl.textContent =
			'Перед авторазворотом GitLab заполните на вкладке «6. Хранилище и 1C-REP»: ' + missing.join(', ') + '.';
		banner.classList.remove('hidden');
	}

	function renderCfeTable(extensions) {
		const body = byId('cfe-table-body');
		const emptyHint = byId('cfe-empty-hint');
		if (!body) return;
		const list = Array.isArray(extensions) ? extensions : [];
		if (list.length === 0) {
			body.replaceChildren();
			emptyHint?.classList.remove('hidden');
			return;
		}
		emptyHint?.classList.add('hidden');
		const rows = list.map((ext) => {
			const tr = document.createElement('tr');

			const tdPrio = document.createElement('td');
			const radio = document.createElement('input');
			radio.type = 'radio';
			radio.name = 'primaryCfeRadio';
			radio.checked = Boolean(ext.isPrimary);
			radio.title = 'Сделать основным расширением';
			radio.addEventListener('change', () => {
				vscode.postMessage({ type: 'selectPrimaryExtension', ext });
			});
			tdPrio.appendChild(radio);

			const tdName = document.createElement('td');
			tdName.textContent = ext.name;

			const tdPrefix = document.createElement('td');
			const prefCode = document.createElement('span');
			prefCode.className = 'acc-code';
			prefCode.textContent = ext.namePrefix || '—';
			tdPrefix.appendChild(prefCode);

			const tdPurpose = document.createElement('td');
			tdPurpose.textContent = ext.purpose || '—';

			const tdPath = document.createElement('td');
			const pathSpan = document.createElement('span');
			pathSpan.className = 'acc-code';
			pathSpan.textContent = ext.projectDirRel;
			tdPath.appendChild(pathSpan);

			const tdGit = document.createElement('td');
			const pill = document.createElement('span');
			pill.className = 'acc-pill ' + (ext.hasGit ? 'is-ok' : '');
			pill.textContent = ext.hasGit ? (ext.originUrl ? 'origin OK' : 'git init') : 'нет .git';
			if (ext.originUrl) pill.title = ext.originUrl;
			tdGit.appendChild(pill);

			tr.append(tdPrio, tdName, tdPrefix, tdPurpose, tdPath, tdGit);
			return tr;
		});
		body.replaceChildren(...rows);
	}

	function renderGitlabRepoPlan(plan) {
		currentRepoPlan = Array.isArray(plan) ? plan.map((item) => ({ ...item })) : [];
		const body = byId('gl-repos-body');
		if (!body) return;
		const rows = currentRepoPlan.map((spec, idx) => {
			const tr = document.createElement('tr');

			const tdChk = document.createElement('td');
			const chk = document.createElement('input');
			chk.type = 'checkbox';
			chk.checked = Boolean(spec.enabled);
			chk.disabled = spec.kind === 'cfg' || spec.kind === 'mono';
			chk.addEventListener('change', () => {
				currentRepoPlan[idx].enabled = chk.checked;
			});
			tdChk.appendChild(chk);

			const tdLabel = document.createElement('td');
			tdLabel.textContent = spec.label;

			const tdLocal = document.createElement('td');
			const lc = document.createElement('span');
			lc.className = 'acc-code';
			lc.textContent = spec.localGitDirRel;
			tdLocal.appendChild(lc);

			const tdRemote = document.createElement('td');
			const inp = document.createElement('input');
			inp.type = 'text';
			inp.className = 'acc-input acc-code';
			inp.value = spec.gitlabPath;
			inp.addEventListener('input', () => {
				currentRepoPlan[idx].gitlabPath = inp.value.trim();
			});
			tdRemote.appendChild(inp);

			const tdStatus = document.createElement('td');
			const pill = document.createElement('span');
			if (spec.existsOnServer === true) {
				pill.className = 'acc-pill is-ok';
				pill.textContent = 'Есть';
			} else if (spec.existsOnServer === false) {
				pill.className = 'acc-pill is-info';
				pill.textContent = 'Создать';
			} else {
				pill.className = 'acc-pill';
				pill.textContent = '—';
			}
			tdStatus.appendChild(pill);

			tr.append(tdChk, tdLabel, tdLocal, tdRemote, tdStatus);
			return tr;
		});
		body.replaceChildren(...rows);
	}

	function renderImportDiscovery(discovery) {
		const wrap = byId('gl-import-table-wrap');
		const body = byId('gl-import-body');
		const pill = byId('gl-import-layout-pill');
		if (!wrap || !body) return;
		if (!discovery || !Array.isArray(discovery.items) || discovery.items.length === 0) {
			wrap.classList.add('hidden');
			body.replaceChildren();
			pill?.classList.add('hidden');
			return;
		}
		currentImportLayout = discovery.detectedLayout || 'grouped';
		currentImportItems = discovery.items.map((item) => ({ ...item, checked: true }));
		setPill(
			'gl-import-layout-pill',
			currentImportLayout === 'grouped' ? 'Определена: Схема Б (cfg + cfe)' : 'Определена: Схема А (плоская)',
			'ok'
		);
		pill?.classList.remove('hidden');

		const rows = currentImportItems.map((item, idx) => {
			const tr = document.createElement('tr');
			const tdChk = document.createElement('td');
			const chk = document.createElement('input');
			chk.type = 'checkbox';
			chk.checked = true;
			chk.addEventListener('change', () => {
				currentImportItems[idx].checked = chk.checked;
			});
			tdChk.appendChild(chk);

			const tdRole = document.createElement('td');
			tdRole.textContent = item.role === 'cfg' ? 'Конфигурация' : item.role === 'mono' ? 'Монорепо' : 'Расширение';

			const tdPath = document.createElement('td');
			const pCode = document.createElement('span');
			pCode.className = 'acc-code';
			pCode.textContent = item.gitlabPath;
			tdPath.appendChild(pCode);

			const tdLocal = document.createElement('td');
			const lCode = document.createElement('span');
			lCode.className = 'acc-code';
			lCode.textContent = item.localRelDir;
			tdLocal.appendChild(lCode);

			const tdUrl = document.createElement('td');
			const uCode = document.createElement('span');
			uCode.className = 'acc-code';
			uCode.textContent = item.remoteUrl;
			tdUrl.appendChild(uCode);

			tr.append(tdChk, tdRole, tdPath, tdLocal, tdUrl);
			return tr;
		});
		body.replaceChildren(...rows);
		wrap.classList.remove('hidden');
	}

	function renderRunnerStatus(rs) {
		if (!rs) return;
		lastRunnerStatus = rs;
		const alerts = [];
		if (rs.exeExists) {
			const sizePart = rs.exeSizeMb ? ` (${rs.exeSizeMb} МБ)` : '';
			setPill('runner-status-pill', `EXE OK${sizePart} / служба: ${rs.serviceStatus}`, rs.serviceStatus === 'RUNNING' ? 'ok' : 'warn');
		} else {
			setPill('runner-status-pill', 'gitlab-runner.exe не найден', 'warn');
		}
		if (rs.config && Array.isArray(rs.config.warnings)) {
			for (const w of rs.config.warnings) {
				alerts.push({ severity: 'warn', message: w });
			}
		}
		renderAlerts('alerts-runner', alerts);
		const cmdEl = byId('runner-manual-cmd');
		if (cmdEl) {
			const dir = rs.runnerDir || DEFAULT_RUNNER_DIR;
			cmdEl.textContent = `cd "${dir}"; .\\install-runner.ps1`;
		}

		// 4-step checklist strip
		const hasToken = Boolean(byId('gl-runner-token')?.value.trim()) || Boolean(rs.configExists);
		const concurrentWarn = Boolean(rs.configExists && rs.config && rs.config.concurrent !== 1);
		const steps = [
			{
				id: 'runner-step-1',
				label: '1. gitlab-runner.exe',
				done: Boolean(rs.exeExists),
				warn: false,
				hint: 'Следующий шаг: нажмите «Скачать gitlab-runner.exe».',
			},
			{
				id: 'runner-step-2',
				label: '2. Токен glrt-...',
				done: hasToken,
				warn: false,
				hint: 'Следующий шаг: нажмите «Создать через API» или вставьте токен glrt-... из GitLab.',
			},
			{
				id: 'runner-step-3',
				label: '3. config.toml (concurrent=1)',
				done: Boolean(rs.configExists && !concurrentWarn),
				warn: concurrentWarn,
				hint: concurrentWarn
					? 'Внимание: в config.toml задано concurrent != 1. Исправьте значение на concurrent = 1 и перезапустите службу.'
					: 'Следующий шаг: нажмите «Создать install-runner.ps1», затем «Установить и запустить (UAC)».',
			},
			{
				id: 'runner-step-4',
				label: '4. Служба Windows',
				done: rs.serviceStatus === 'RUNNING',
				warn: false,
				hint: 'Следующий шаг: нажмите «Установить и запустить (UAC)» (или запустите службу gitlab-runner).',
			},
		];
		let nextHint = 'Всё готово: служба запущена и готова принимать джобы 1C-REP.';
		let nextMarked = false;
		for (const step of steps) {
			const el = byId(step.id);
			if (!el) continue;
			el.className = 'acc-step';
			if (step.warn) {
				el.classList.add('is-warn');
				el.textContent = '⚠ ' + step.label;
				if (!nextMarked) {
					nextHint = step.hint;
					nextMarked = true;
				}
			} else if (step.done) {
				el.classList.add('is-done');
				el.textContent = '✓ ' + step.label;
			} else if (!nextMarked) {
				el.classList.add('is-next');
				el.textContent = '→ ' + step.label;
				nextHint = step.hint;
				nextMarked = true;
			} else {
				el.textContent = '○ ' + step.label;
			}
		}
		const hintEl = byId('runner-next-hint');
		if (hintEl) {
			hintEl.textContent = nextHint;
		}
	}

	function applyState(st) {
		byId('hdr-subtitle').textContent = `Проект: ${st.projectRoot}`;
		for (const key of ENV_KEYS) {
			if (st.env[key] !== undefined) {
				setVal('f-' + key, st.env[key]);
			}
		}
		if (!byId('f-GITLAB_RUNNER_DIR').value) {
			setVal('f-GITLAB_RUNNER_DIR', DEFAULT_RUNNER_DIR);
		}
		if (!byId('f-GITLAB_RUNNER_DOWNLOAD_URL').value) {
			setVal('f-GITLAB_RUNNER_DOWNLOAD_URL', DEFAULT_RUNNER_URL);
		}
		if (!byId('f-GITLAB_RUNNER_TAG').value) {
			setVal('f-GITLAB_RUNNER_TAG', '1c-windows');
		}

		currentLayout = st.env.PROJECT_LAYOUT === 'flat' ? 'flat' : 'grouped';
		currentProtocol = st.env.GITLAB_REMOTE_PROTOCOL === 'http' ? 'http' : 'ssh';
		renderLayoutButtons();
		renderProtocolButtons();

		byId('f-DATA_IB_ANONYMIZE_chk').checked = /^(1|true|yes|on)$/i.test(String(st.env.DATA_IB_ANONYMIZE || ''));
		byId('f-DATA_IB_ANONYMIZE_NER_chk').checked = /^(1|true|yes|on)$/i.test(String(st.env.DATA_IB_ANONYMIZE_NER || ''));
		byId('f-RUNTIME_1C_EDT_PERSISTENT_chk').checked = !/^(0|false|no|off)$/i.test(String(st.env.RUNTIME_1C_EDT_PERSISTENT ?? 'true'));

		byId('s-vanessaRunner').value = st.settings.vanessaRunner || 'direct';
		byId('s-useVanessaExt').checked = Boolean(st.settings.useVanessaExt);
		setVal('s-elementPath', st.settings.elementPath || st.env.ELEMENT_EXECUTOR_PATH || '');
		byId('s-spprEnabled').checked = Boolean(st.settings.spprEnabled);
		if (st.settings.spprExchangePath) {
			setVal('f-SPPR_EXCHANGE_DIR', st.settings.spprExchangePath);
		}
		byId('s-moduleRag').value = st.settings.moduleRag || 'auto';
		byId('s-moduleTechlogCh').value = st.settings.moduleTechlogCh || 'auto';
		byId('s-moduleDataConnector').value = st.settings.moduleDataConnector || 'auto';
		byId('s-moduleRepoSync').value = st.settings.moduleRepoSync || 'auto';
		byId('s-moduleRuntime').value = st.settings.moduleRuntime || 'auto';
		setVal('s-agyPluginPath', st.settings.agyPluginPath || '');

		// Status cards
		setBadge('st-env', (st.envExists ? 'Найден: ' : 'Новый: ') + st.projectRoot, st.envExists ? 'ok' : 'warn');
		const struct = st.structure || { detectedLayout: 'unknown', extensions: [], hints: [] };
		const layoutLabel =
			struct.detectedLayout === 'grouped' ? 'Схема Б' : struct.detectedLayout === 'flat' ? 'Схема А' : 'Не определена';
		setBadge(
			'st-layout',
			`${layoutLabel} / CFE: ${struct.extensions.length}`,
			struct.detectedLayout !== 'unknown' ? 'ok' : 'warn'
		);
		setPill('edt-detected-layout-pill', `На диске: ${layoutLabel}`, struct.detectedLayout === 'grouped' ? 'ok' : 'warn');
		const migBanner = byId('layout-migration-banner');
		if (migBanner) {
			const needsMig = struct.detectedLayout === 'flat' && currentLayout === 'grouped';
			migBanner.classList.toggle('hidden', !needsMig);
		}

		renderCfeTable(struct.extensions);

		// Inline validation hints grouped by tab
		const hints = Array.isArray(struct.hints) ? struct.hints : [];
		renderAlerts('alerts-edt', hints.filter((h) => h.field === 'PROJECT_PREFIX'));
		renderAlerts('alerts-testing', hints.filter((h) => h.field === 'ELEMENT_EXECUTOR_PATH'));
		renderAlerts('alerts-runtime', hints.filter((h) => h.field === 'RUNTIME_1C_ALLOWED_DBS'));
		renderAlerts('alerts-reposync', hints.filter((h) => h.field === 'SYNC_IB_CONNECTION' || h.field === 'SYNC_CFG_EDT_DIR' || h.field === 'SYNC_EXT_EDT_DIR'));

		setBadge('st-venv', st.status.venvReady ? 'Готово' : 'Не создано', st.status.venvReady ? 'ok' : 'warn');
		setBadge('st-docker', st.status.dockerStatus, /up/i.test(st.status.dockerStatus) ? 'ok' : 'warn');
		setBadge(
			'st-va',
			(st.status.vanessaCached ? 'VA ' + st.status.vanessaTag : 'VA нет') + ' / ' + (st.status.vanessaExtCached ? 'Ext OK' : 'Ext нет'),
			st.status.vanessaCached && st.status.vanessaExtCached ? 'ok' : 'warn'
		);
		setBadge('st-element', st.status.executorPath || 'Не найден (автооткат)', st.status.executorPath ? 'ok' : 'warn');
		setBadge('st-plugin', st.status.pluginInstalled ? 'Установлен' : 'Не установлен', st.status.pluginInstalled ? 'ok' : 'warn');

		if (st.modules) {
			const fmtMod = (m) => m.status === 'active' ? `Активен (${m.mode})` : m.status === 'disabled' ? 'Отключён' : 'Не настроен';
			setBadge('st-mod-rag', fmtMod(st.modules.rag), st.modules.rag.status === 'active' ? 'ok' : 'warn');
			setBadge('st-mod-data', fmtMod(st.modules.dataConnector), st.modules.dataConnector.status === 'active' ? 'ok' : 'warn');
			setBadge('st-mod-techlog', fmtMod(st.modules.techlogCh), st.modules.techlogCh.status === 'active' ? 'ok' : 'warn');
			if (st.modules.runtime) {
				setBadge('st-mod-runtime', fmtMod(st.modules.runtime), st.modules.runtime.status === 'active' ? 'ok' : 'warn');
			}
		}

		if (st.gitlab) {
			setPill('gl-token-badge', st.gitlab.hasToken ? 'Сохранён' : 'Не задан', st.gitlab.hasToken ? 'ok' : 'warn');
			renderGitlabRepoPlan(st.gitlab.repoPlan);
			renderRunnerStatus(st.gitlab.runnerStatus);
			const runnerOk = Boolean(st.gitlab.runnerStatus?.exeExists && st.gitlab.runnerStatus?.serviceStatus === 'RUNNING');
			setBadge(
				'st-gitlab',
				st.gitlab.groupPath
					? `${st.gitlab.groupPath} · ${runnerOk ? 'Runner OK' : 'Runner?'}`
					: 'Не настроен',
				st.gitlab.hasToken && st.gitlab.groupPath ? 'ok' : 'warn'
			);
			const pPill = byId('rs-pipeline-pill');
			if (st.gitlab.latestPipeline) {
				const lp = st.gitlab.latestPipeline;
				const kind = lp.status === 'success' ? 'ok' : lp.status === 'failed' ? 'danger' : 'info';
				setPill('rs-pipeline-pill', `Pipeline #${lp.id}: ${lp.status}`, kind);
				pPill?.classList.remove('hidden');
			} else {
				pPill?.classList.add('hidden');
			}
		}

		if (st.repoSync) {
			const rs = st.repoSync;
			byId('rs-scope').value = rs.scope || 'ext';
			setVal('rs-onecBinPath', rs.onecBinPath || '');
			setVal('rs-edtCliPath', rs.edtCliPath || '');
			setVal('rs-ibConnection', rs.ibConnection || '');
			setVal('rs-ibUser', rs.ibUser || '');
			setVal('rs-repoCfgUrl', rs.repoCfgUrl || '');
			setVal('rs-repoExtUrl', rs.repoExtUrl || '');
			setVal('rs-repoExtName', rs.repoExtName || '');
			setVal('rs-repoUser', rs.repoUser || '');
			setVal('rs-cfgGitDir', rs.cfgGitDir || '');
			setVal('rs-cfgEdtDir', rs.cfgEdtDir || '');
			setVal('rs-extGitDir', rs.extGitDir || '');
			setVal('rs-extEdtDir', rs.extEdtDir || '');
			setVal('rs-targetBranch', rs.targetBranch || '1C-REP');
			byId('rs-incremental').checked = Boolean(rs.incremental);
			byId('rs-autoPush').checked = Boolean(rs.autoPush);
			byId('rs-updateAgyDocs').checked = Boolean(rs.updateAgyDocs);
			setPill('rs-ibPassBadge', rs.hasIbPassword ? 'Сохранён' : 'Не задан', rs.hasIbPassword ? 'ok' : 'warn');
			setPill('rs-repoPassBadge', rs.hasRepoPassword ? 'Сохранён' : 'Не задан', rs.hasRepoPassword ? 'ok' : 'warn');
			renderRepoSyncExtensions(rs.extensions);
			renderGitlabPrereqBanner(rs);
		}
	}

	// Bind tabs & status jumps
	document.querySelectorAll('.acc-tab-btn').forEach((btn) => {
		btn.addEventListener('click', () => activateTab(btn.dataset.tab));
	});
	document.querySelectorAll('[data-jump-tab]').forEach((card) => {
		card.addEventListener('click', () => activateTab(card.dataset.jumpTab));
	});

	// Header buttons
	byId('btn-hdr-from-ib').addEventListener('click', () => vscode.postMessage({ type: 'openCreateFromIb' }));
	byId('btn-hdr-from-gitlab').addEventListener('click', () => {
		activateTab('gitlab');
		byId('gl-import-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	});
	byId('btn-hdr-refresh').addEventListener('click', () => vscode.postMessage({ type: 'ready' }));

	// Folder & file pickers
	document.querySelectorAll('.pick-folder').forEach((btn) => {
		btn.addEventListener('click', () => vscode.postMessage({ type: 'pickFolder', targetField: btn.dataset.target }));
	});
	document.querySelectorAll('.pick-file').forEach((btn) => {
		btn.addEventListener('click', () => vscode.postMessage({ type: 'pickFile', targetField: btn.dataset.target }));
	});

	// Tab 1 controls
	byId('btn-layout-grouped').addEventListener('click', () => {
		currentLayout = 'grouped';
		renderLayoutButtons();
		vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() });
	});
	byId('btn-layout-flat').addEventListener('click', () => {
		currentLayout = 'flat';
		renderLayoutButtons();
		vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() });
	});
	byId('btn-migrate-to-grouped').addEventListener('click', () => {
		vscode.postMessage({ type: 'migrateLayoutToGrouped' });
	});
	byId('btn-clear-primary-ext').addEventListener('click', () => {
		vscode.postMessage({ type: 'selectPrimaryExtension', ext: null });
	});
	byId('btn-save-env').addEventListener('click', () => {
		vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() });
	});
	byId('btn-gen-ignores').addEventListener('click', () => {
		vscode.postMessage({ type: 'generateIgnores', env: collectEnv() });
	});

	// Tab 2
	byId('btn-sync-edt').addEventListener('click', () => vscode.postMessage({ type: 'syncEdtDocs', env: collectEnv() }));
	byId('btn-element-validate').addEventListener('click', () => vscode.postMessage({ type: 'runElementScript', scriptName: 'edt_automation.sbsl' }));

	// Tab 3
	byId('btn-save-rag-env').addEventListener('click', () => vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() }));
	byId('btn-setup-venv').addEventListener('click', () => vscode.postMessage({ type: 'setupPythonEnv' }));
	byId('btn-start-docker').addEventListener('click', () => vscode.postMessage({ type: 'startRagDocker', env: collectEnv() }));
	byId('btn-init-db').addEventListener('click', () => vscode.postMessage({ type: 'initRagDb', env: collectEnv() }));
	byId('btn-load-kb').addEventListener('click', () => vscode.postMessage({ type: 'loadRagKb', env: collectEnv() }));
	byId('btn-query-rag').addEventListener('click', () => vscode.postMessage({ type: 'queryRag', query: byId('f-rag-query').value }));

	// Tab 4
	byId('btn-save-testing').addEventListener('click', () => vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() }));
	byId('btn-download-va').addEventListener('click', () => vscode.postMessage({ type: 'downloadVanessa' }));
	byId('btn-sppr-import').addEventListener('click', () => vscode.postMessage({ type: 'spprImport' }));
	byId('btn-sppr-export').addEventListener('click', () => vscode.postMessage({ type: 'spprExport' }));
	byId('btn-sppr-sync').addEventListener('click', () => vscode.postMessage({ type: 'spprSyncAll' }));

	// Tab 5
	byId('btn-install-plugin').addEventListener('click', () => vscode.postMessage({ type: 'installPlugin', env: collectEnv(), settings: collectSettings() }));
	byId('btn-save-data-env').addEventListener('click', () => vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() }));
	byId('btn-test-data-ib').addEventListener('click', () => vscode.postMessage({ type: 'testDataIb', env: collectEnv() }));
	byId('btn-build-data-cfe').addEventListener('click', () => vscode.postMessage({ type: 'buildDataConnectorCfe' }));
	byId('btn-save-techlog-env').addEventListener('click', () => vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() }));
	byId('btn-test-techlog-ch').addEventListener('click', () => vscode.postMessage({ type: 'testTechlogCh', env: collectEnv() }));
	byId('btn-save-runtime-env').addEventListener('click', () => vscode.postMessage({ type: 'saveEnv', env: collectEnv(), settings: collectSettings() }));
	byId('btn-test-runtime-1c').addEventListener('click', () => vscode.postMessage({ type: 'testRuntime1c', env: collectEnv(), settings: collectSettings() }));

	// Tab 7: GitLab & Runner
	byId('btn-gl-proto-ssh').addEventListener('click', () => {
		currentProtocol = 'ssh';
		renderProtocolButtons();
		vscode.postMessage({ type: 'gitlabRefreshPlan', env: collectEnv() });
	});
	byId('btn-gl-proto-http').addEventListener('click', () => {
		currentProtocol = 'http';
		renderProtocolButtons();
		vscode.postMessage({ type: 'gitlabRefreshPlan', env: collectEnv() });
	});
	byId('btn-gl-save').addEventListener('click', () => {
		vscode.postMessage({
			type: 'gitlabSave',
			env: collectEnv(),
			token: byId('gl-admin-token').value,
		});
		byId('gl-admin-token').value = '';
	});
	byId('btn-gl-check').addEventListener('click', () => {
		vscode.postMessage({
			type: 'gitlabCheck',
			gitlabUrl: byId('f-GITLAB_URL').value,
			groupPath: byId('f-GITLAB_GROUP_PATH').value,
			protocol: currentProtocol,
			token: byId('gl-admin-token').value,
		});
		byId('gl-admin-token').value = '';
	});
	byId('btn-gl-trigger-pipeline').addEventListener('click', () => {
		vscode.postMessage({ type: 'gitlabTriggerPipeline' });
	});
	byId('btn-gl-provision').addEventListener('click', () => {
		vscode.postMessage({
			type: 'gitlabProvision',
			gitlabUrl: byId('f-GITLAB_URL').value,
			groupPath: byId('f-GITLAB_GROUP_PATH').value,
			protocol: currentProtocol,
			layout: currentLayout,
			token: byId('gl-admin-token').value,
			repos: currentRepoPlan,
			pushVariables: byId('gl-opt-vars').checked,
			initialCommitAndPush: byId('gl-opt-push').checked,
			createSchedule: byId('gl-opt-schedule').checked,
			createRunnerToken: byId('gl-opt-runner-tok').checked,
			runnerTag: byId('f-GITLAB_RUNNER_TAG').value || '1c-windows',
			targetBranch: byId('rs-targetBranch').value || '1C-REP',
		});
		byId('gl-admin-token').value = '';
	});
	byId('btn-gl-discover').addEventListener('click', () => {
		vscode.postMessage({
			type: 'gitlabDiscoverImport',
			gitlabUrl: byId('f-GITLAB_URL').value,
			groupPath: byId('f-GITLAB_GROUP_PATH').value,
			protocol: currentProtocol,
			token: byId('gl-admin-token').value,
		});
	});
	byId('btn-gl-import').addEventListener('click', () => {
		const selected = currentImportItems.filter((x) => x.checked);
		vscode.postMessage({
			type: 'gitlabImport',
			gitlabUrl: byId('f-GITLAB_URL').value,
			groupPath: byId('f-GITLAB_GROUP_PATH').value,
			protocol: currentProtocol,
			layout: currentImportLayout,
			targetDir: byId('gl-import-target').value,
			projectPrefix: byId('gl-import-prefix').value,
			items: selected,
			token: byId('gl-admin-token').value,
		});
	});
	byId('btn-gl-gen-runner-tok').addEventListener('click', () => {
		vscode.postMessage({
			type: 'gitlabCreateRunnerToken',
			gitlabUrl: byId('f-GITLAB_URL').value,
			groupPath: byId('f-GITLAB_GROUP_PATH').value,
			runnerTag: byId('f-GITLAB_RUNNER_TAG').value || '1c-windows',
			token: byId('gl-admin-token').value,
		});
	});
	byId('btn-runner-check').addEventListener('click', () => {
		vscode.postMessage({ type: 'runnerCheck', runnerDir: byId('f-GITLAB_RUNNER_DIR').value });
	});
	byId('btn-runner-download').addEventListener('click', () => {
		vscode.postMessage({
			type: 'runnerDownload',
			runnerDir: byId('f-GITLAB_RUNNER_DIR').value,
			downloadUrl: byId('f-GITLAB_RUNNER_DOWNLOAD_URL').value,
		});
	});
	byId('btn-runner-script').addEventListener('click', () => {
		vscode.postMessage({
			type: 'runnerWriteScript',
			runnerDir: byId('f-GITLAB_RUNNER_DIR').value,
			downloadUrl: byId('f-GITLAB_RUNNER_DOWNLOAD_URL').value,
			gitlabUrl: byId('f-GITLAB_URL').value,
			runnerToken: byId('gl-runner-token').value,
			runnerTag: byId('f-GITLAB_RUNNER_TAG').value || '1c-windows',
		});
	});
	byId('btn-runner-copy').addEventListener('click', () => {
		const cmd = byId('runner-manual-cmd')?.textContent || 'cd C:\\GitLab-Runner; .\\install-runner.ps1';
		vscode.postMessage({ type: 'copyText', text: cmd, label: 'Команда установки Runner скопирована' });
	});
	byId('btn-runner-elevated').addEventListener('click', () => {
		vscode.postMessage({
			type: 'runnerLaunchElevated',
			runnerDir: byId('f-GITLAB_RUNNER_DIR').value,
			downloadUrl: byId('f-GITLAB_RUNNER_DOWNLOAD_URL').value,
			gitlabUrl: byId('f-GITLAB_URL').value,
			runnerToken: byId('gl-runner-token').value,
			runnerTag: byId('f-GITLAB_RUNNER_TAG').value || '1c-windows',
			scriptPath: lastRunnerScriptPath,
		});
	});

	// Tab 6: RepoSync
	byId('btn-rs-save').addEventListener('click', () => vscode.postMessage({ type: 'saveRepoSync', ...collectRepoSyncPayload() }));
	byId('btn-rs-update-ib').addEventListener('click', () => vscode.postMessage({ type: 'repoSyncUpdateIb', ...collectRepoSyncPayload() }));
	byId('btn-rs-dump-edt').addEventListener('click', () => vscode.postMessage({ type: 'repoSyncDumpEdt', ...collectRepoSyncPayload() }));
	byId('btn-rs-full').addEventListener('click', () => vscode.postMessage({ type: 'repoSyncFull', ...collectRepoSyncPayload() }));
	byId('btn-rs-gen-ci').addEventListener('click', () => vscode.postMessage({ type: 'repoSyncGenCi', ...collectRepoSyncPayload() }));
	byId('btn-rs-trigger-ci').addEventListener('click', () => vscode.postMessage({ type: 'gitlabTriggerPipeline' }));

	// Tab 7: GitLab & Runner
	byId('btn-gl-goto-reposync')?.addEventListener('click', () => activateTab('reposync'));
	byId('gl-runner-token')?.addEventListener('input', () => {
		if (lastRunnerStatus) renderRunnerStatus(lastRunnerStatus);
	});

	// Log drawer controls
	byId('btn-clear-log').addEventListener('click', () => {
		logLines = [];
		byId('log-output').replaceChildren();
	});
	byId('btn-copy-log').addEventListener('click', () => {
		vscode.postMessage({ type: 'copyText', text: logLines.join('\n'), label: 'Журнал скопирован' });
	});
	byId('btn-toggle-log').addEventListener('click', () => {
		const body = byId('log-output');
		const collapsed = body.classList.toggle('is-collapsed');
		byId('btn-toggle-log').textContent = collapsed ? 'Развернуть' : 'Свернуть';
	});

	// Incoming messages
	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg) return;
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
		if (msg.type === 'activateTab' && msg.tab) {
			activateTab(msg.tab);
			if (msg.scrollToId) {
				byId(msg.scrollToId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}
			return;
		}
		if (msg.type === 'state' && msg.state) {
			applyState(msg.state);
			return;
		}
		if (msg.type === 'gitlabCheckResult') {
			const r = msg.result;
			if (r.ok) {
				setPill('gl-conn-pill', `${r.userLabel} · ${r.groupExists ? 'группа есть' : 'группа будет создана'}`, 'ok');
			} else {
				setPill('gl-conn-pill', 'Ошибка', 'danger');
			}
			return;
		}
		if (msg.type === 'gitlabDiscoveryResult') {
			renderImportDiscovery(msg.discovery);
			return;
		}
		if (msg.type === 'gitlabRunnerToken' && msg.token) {
			const inp = byId('gl-runner-token');
			if (inp) inp.value = msg.token;
			if (lastRunnerStatus) renderRunnerStatus(lastRunnerStatus);
			return;
		}
		if (msg.type === 'runnerScriptCreated' && msg.scriptPath) {
			lastRunnerScriptPath = msg.scriptPath;
			const cmdEl = byId('runner-manual-cmd');
			if (cmdEl) cmdEl.textContent = `powershell -ExecutionPolicy Bypass -File "${msg.scriptPath}"`;
			return;
		}
		if (msg.type === 'runnerStatus') {
			renderRunnerStatus(msg.status);
			return;
		}
		if (msg.type === 'pickedPath') {
			const map = {
				RS_ONEC_BIN: 'rs-onecBinPath',
				RS_EDT_CLI: 'rs-edtCliPath',
				RS_CFG_GIT: 'rs-cfgGitDir',
				RS_CFG_EDT: 'rs-cfgEdtDir',
				RS_EXT_GIT: 'rs-extGitDir',
				RS_EXT_EDT: 'rs-extEdtDir',
				AGY_PLUGIN_PATH: 's-agyPluginPath',
				GL_IMPORT_TARGET: 'gl-import-target',
			};
			if (map[msg.targetField]) {
				byId(map[msg.targetField]).value = msg.value;
			}
			if (msg.targetField === 'ELEMENT_EXECUTOR_PATH') {
				byId('s-elementPath').value = msg.value;
			}
			const el = byId('f-' + msg.targetField);
			if (el) el.value = msg.value;
			return;
		}
		if (msg.type === 'log') {
			appendLog(msg.text, msg.level);
			return;
		}
		if (msg.type === 'ragQueryResult') {
			appendLog('--- Результат RAG "' + msg.query + '" ---\n' + msg.output, 'info');
		}
	});

	vscode.postMessage({ type: 'ready' });
})();
