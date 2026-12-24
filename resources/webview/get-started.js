(function () {
	'use strict';

	const vscode = acquireVsCodeApi();
	const steps = document.querySelectorAll('.step-content');
	const navButtons = document.querySelectorAll('.nav-step');
	const rightMedia = document.getElementById('right-media');
	const zoom = document.getElementById('zoom');
	const zoomImg = zoom ? zoom.querySelector('img') : null;

	let imagesBase = '';
	let imageNames = [];
	let currentStep = 0;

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

	function renderMedia(stepIndex) {
		if (!rightMedia) {
			return;
		}
		rightMedia.replaceChildren();
		const imageName = imageNames[stepIndex];
		if (rightMedia.parentElement) {
			rightMedia.parentElement.hidden = !imageName || !imagesBase;
		}
		if (imageName && imagesBase) {
			const img = document.createElement('img');
			img.src = imagesBase + '/' + imageName;
			img.alt = 'Шаг ' + (stepIndex + 1);
			img.title = 'Открыть в полном размере';
			img.addEventListener('click', () => {
				if (zoom && zoomImg) {
					zoomImg.src = img.src;
					zoom.hidden = false;
				}
			});
			rightMedia.appendChild(img);
		}
	}

	function showStep(index) {
		const target = index >= 0 && index < steps.length ? index : 0;
		currentStep = target;
		steps.forEach((stepEl, idx) => {
			stepEl.hidden = idx !== target;
		});
		navButtons.forEach((btn, idx) => {
			btn.classList.toggle('active', idx === target);
		});
		renderMedia(target);
		vscode.setState({ step: target });
	}

	window.addEventListener('message', (event) => {
		const msg = event.data;
		if (!msg || typeof msg.type !== 'string') {
			return;
		}
		if (msg.type === 'agyThemeChanged' && msg.uiTheme) {
			applyTheme(msg.uiTheme);
			return;
		}
		if (msg.type === 'init') {
			imagesBase = typeof msg.imagesBase === 'string' ? msg.imagesBase : '';
			imageNames = Array.isArray(msg.imageNames) ? msg.imageNames : [];
			if (msg.uiTheme) {
				applyTheme(msg.uiTheme);
			}
			showStep(currentStep);
		}
	});

	if (zoom) {
		zoom.addEventListener('click', () => {
			zoom.hidden = true;
		});
	}

	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && zoom) {
			zoom.hidden = true;
		}
	});

	navButtons.forEach((btn, idx) => {
		btn.addEventListener('click', () => showStep(idx));
	});

	document.querySelectorAll('.cmd-btn, .cmd-btn-link').forEach((btn) => {
		btn.addEventListener('click', () => {
			if (btn.dataset.command) {
				vscode.postMessage({ type: 'runCommand', command: btn.dataset.command });
			}
		});
	});

	const saved = vscode.getState();
	const initialStep = saved && typeof saved.step === 'number' && saved.step >= 0 && saved.step < steps.length
		? saved.step
		: 0;
	showStep(initialStep);
	vscode.postMessage({ type: 'ready' });
})();
