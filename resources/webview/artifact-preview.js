(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const app = document.getElementById('app');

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

	function renderModel(model) {
		if (!model) {
			return;
		}
		const titleEl = document.getElementById('artifactTitle');
		const kindEl = document.getElementById('artifactKind');
		const extPill = document.getElementById('artifactExtPill');
		const iconSlot = document.getElementById('iconSlot');
		const missingEl = document.getElementById('missingBanner');
		const metaList = document.getElementById('metaList');
		const compareBtn = document.getElementById('openCompareBtn');
		const loadBtn = document.getElementById('loadIntoIbBtn');
		const unpackBtn = document.getElementById('unpackToEdtBtn');

		if (titleEl) {
			titleEl.textContent = model.fileName || '';
		}
		if (kindEl) {
			kindEl.textContent = model.kindLabel || 'Файл 1С';
		}
		if (extPill) {
			const extText = (model.ext || '').replace(/^\./, '').toUpperCase();
			extPill.textContent = extText || '1С';
			extPill.classList.toggle('hidden', !extText);
		}
		if (iconSlot) {
			const imgs = [];
			if (model.lightIconUri) {
				const light = document.createElement('img');
				light.className = 'ap-icon-light';
				light.src = model.lightIconUri;
				light.alt = '';
				imgs.push(light);
			}
			if (model.darkIconUri) {
				const dark = document.createElement('img');
				dark.className = 'ap-icon-dark';
				dark.src = model.darkIconUri;
				dark.alt = '';
				imgs.push(dark);
			}
			iconSlot.replaceChildren(...imgs);
			iconSlot.classList.toggle('hidden', imgs.length === 0);
		}
		if (missingEl) {
			missingEl.classList.toggle('hidden', model.exists !== false);
		}
		if (metaList) {
			const nodes = [];
			for (const row of model.rows || []) {
				const dt = document.createElement('dt');
				dt.textContent = row.label || '';
				const dd = document.createElement('dd');
				dd.textContent = row.value || '';
				nodes.push(dt, dd);
			}
			metaList.replaceChildren(...nodes);
		}
		if (compareBtn) {
			compareBtn.disabled = !model.canCompare;
			compareBtn.classList.toggle('hidden', !model.canCompare);
		}
		if (loadBtn) {
			loadBtn.disabled = !model.canLoadIntoIb;
			loadBtn.classList.toggle('hidden', !model.canLoadIntoIb);
		}
		if (unpackBtn) {
			unpackBtn.disabled = !model.canUnpackToEdt;
			unpackBtn.classList.toggle('hidden', !model.canUnpackToEdt);
		}
	}

	for (const button of document.querySelectorAll('button[data-message]')) {
		button.addEventListener('click', () => {
			if (!button.disabled && button.dataset.message) {
				vscode.postMessage({ type: button.dataset.message });
			}
		});
	}

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg) {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			applyTheme(msg.uiTheme);
		}
	});

	if (app && app.dataset.model) {
		try {
			renderModel(JSON.parse(app.dataset.model));
		} catch {
			// ignore invalid initial payload
		}
	}
})();
