import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	agyUiThemeHtmlAttrs,
	applyAgyUiThemeToBody,
	DEFAULT_AGY_UI_THEME,
	normalizeAgyColorThemeKind,
	normalizeAgyUiTheme,
} from '../../shared/agyUiThemeCore';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function repoFileExists(relPath: string): boolean {
	return fs.existsSync(path.join(REPO_ROOT, relPath));
}

test('agyUiThemeCore supports light, dark, highContrast, and highContrastLight colorThemeKind', () => {
	assert.equal(normalizeAgyColorThemeKind('light'), 'light');
	assert.equal(normalizeAgyColorThemeKind('dark'), 'dark');
	assert.equal(normalizeAgyColorThemeKind('highContrast'), 'highContrast');
	assert.equal(normalizeAgyColorThemeKind('highContrastLight'), 'highContrastLight');
	assert.equal(normalizeAgyColorThemeKind('invalid'), undefined);

	const lightTheme = normalizeAgyUiTheme({ ...DEFAULT_AGY_UI_THEME, colorThemeKind: 'light' });
	assert.equal(lightTheme.colorThemeKind, 'light');
	assert.match(agyUiThemeHtmlAttrs(lightTheme), /data-agy-color-kind="light"/);

	const hcTheme = normalizeAgyUiTheme({ ...DEFAULT_AGY_UI_THEME, colorThemeKind: 'highContrast' });
	assert.match(agyUiThemeHtmlAttrs(hcTheme), /data-agy-color-kind="highContrast"/);

	const attrs = new Map<string, string>();
	const bodyStub = {
		setAttribute(name: string, value: string): void {
			attrs.set(name, value);
		},
		removeAttribute(name: string): void {
			attrs.delete(name);
		},
	};
	applyAgyUiThemeToBody(bodyStub, hcTheme);
	assert.equal(attrs.get('data-agy-color-kind'), 'highContrast');
	applyAgyUiThemeToBody(bodyStub, DEFAULT_AGY_UI_THEME);
	assert.equal(attrs.has('data-agy-color-kind'), false);

	const adapterSource = readRepoFile('src/shared/agyUiTheme.ts');
	assert.ok(adapterSource.includes('export function onDidChangeAnyTheme'));
	assert.ok(adapterSource.includes('onDidChangeAgyUiTheme'));
	assert.ok(adapterSource.includes('onDidChangeActiveColorTheme'));
});

test('all M3a and M3b Webview hosts wire onDidChangeAnyTheme and post agyThemeChanged', () => {
	const requiredHosts = [
		'src/features/metadata/formViewerPanel.ts',
		'src/features/metadata/metadataNavigatorView.ts',
		'src/features/metadata/queryBuilderHost.ts',
		'src/features/metadata/metadataSearchView.ts',
		'src/features/metadata/metadataFilterView.ts',
		'src/features/metadata/er/erCanvasPanel.ts',
		'src/features/agy/agyControlCenterProvider.ts',
		'src/features/pipelines/pipelineEditorProvider.ts',
		'src/features/hooks/hooksEditorProvider.ts',
		'src/features/profileEditor/profileEditorProvider.ts',
		'src/features/clusters/activityPanel.ts',
		'src/features/clusters/connectionsEditor.ts',
		'src/features/clusters/propertiesPanel.ts',
		'src/features/debug/debugEvaluatePanel.ts',
		'src/features/debug/measureResultsPanel.ts',
		'src/features/spreadsheet/openSpreadsheetPanel.ts',
		'src/features/spreadsheet/spreadsheetEditorProvider.ts',
		'src/features/artifacts/artifactPreviewProvider.ts',
		'src/features/tools/getStartedView.ts',
	];

	for (const relPath of requiredHosts) {
		const src = readRepoFile(relPath);
		assert.ok(src.includes('onDidChangeAnyTheme'), `${relPath} must subscribe to onDidChangeAnyTheme`);
		assert.ok(src.includes('agyThemeChanged'), `${relPath} must post agyThemeChanged`);
	}

	if (repoFileExists('src/features/metadata/studioObjectEditorPanel.ts')) {
		const m2Hosts = [
			'src/features/metadata/dcsEditorPanel.ts',
			'src/features/metadata/predefinedEditorPanel.ts',
			'src/features/metadata/roleRightsPanel.ts',
			'src/features/metadata/studioObjectEditorPanel.ts',
		];
		for (const relPath of m2Hosts) {
			const src = readRepoFile(relPath);
			assert.ok(src.includes('onDidChangeAnyTheme'), `${relPath} must subscribe to onDidChangeAnyTheme`);
			assert.ok(src.includes('agyThemeChanged'), `${relPath} must post agyThemeChanged`);
		}

		for (const jsRel of ['resources/webview/studio-object-editor.js', 'resources/webview/studio-object-widgets.js']) {
			const js = readRepoFile(jsRel);
			assert.equal(
				/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js),
				false,
				`${jsRel} must not use innerHTML/outerHTML/insertAdjacentHTML`,
			);
		}

		const studioHtml = readRepoFile('resources/webview/studio-object-editor.html');
		assert.ok(studioHtml.includes('Content-Security-Policy'), 'studio-object-editor.html must define CSP');
		assert.ok(studioHtml.includes("nonce-{{NONCE}}"), 'studio-object-editor.html must include CSP nonce');

		const studioCss = readRepoFile('resources/webview/agy-studio-ui.css');
		assert.match(
			studioCss,
			/body\.vscode-high-contrast\[data-agy-accent="amber-1c"[\s\S]*?--agy-accent-fg:\s*var\(--vscode-button-foreground\)/,
			'agy-studio-ui.css must override --agy-accent-fg for HC amber-1c',
		);
	}
});

test('all themed Webview templates and CSS support Light, Dark, High-Contrast, agyThemeChanged, and strict CSP nonce', () => {
	const chrome = readRepoFile('src/features/editors/webviewChrome.ts');
	assert.ok(chrome.includes('color-scheme: light'), 'webviewChrome.ts must set color-scheme: light');
	assert.ok(chrome.includes('color-scheme: dark'), 'webviewChrome.ts must set color-scheme: dark');
	assert.ok(chrome.includes('--vscode-contrastBorder'), 'webviewChrome.ts must include HC contrastBorder rules');
	assert.ok(chrome.includes('agyThemeChanged'), 'webviewChrome.ts must handle agyThemeChanged');

	const surfaces: Array<{ name: string; files: string[]; requireNonceCsp?: boolean; expectedBodyBg: 'editor' | 'sidebar' }> = [
		{
			name: 'form-viewer',
			files: ['resources/webview/form-viewer.html', 'resources/webview/form-viewer.css', 'resources/webview/form-viewer.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'metadata-navigator',
			files: ['resources/webview/metadata-navigator.html', 'resources/webview/metadata-navigator.css', 'resources/webview/metadata-navigator.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'sidebar',
		},
		{
			name: 'dcs-editor',
			files: ['resources/webview/dcs-editor.html', 'resources/webview/dcs-editor.css', 'resources/webview/dcs-editor.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'predefined-editor',
			files: ['resources/webview/predefined-editor.html', 'resources/webview/predefined-editor.css', 'resources/webview/predefined-editor.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'role-rights',
			files: ['resources/webview/role-rights.html', 'resources/webview/role-rights.css', 'resources/webview/role-rights.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'studio-object-editor',
			files: ['resources/webview/studio-object-editor.html', 'resources/webview/studio-object-editor.css', 'resources/webview/studio-object-editor.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'query-builder',
			files: ['resources/webview/query-builder.html', 'resources/webview/query-builder.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'metadata-search',
			files: ['resources/webview/metadata-search.html'],
			expectedBodyBg: 'sidebar',
		},
		{
			name: 'metadata-filters',
			files: ['resources/webview/metadata-filters.html'],
			expectedBodyBg: 'sidebar',
		},
		{
			name: 'er-canvas',
			files: ['resources/webview/metadata-er-canvas.html', 'resources/webview/metadata-er-canvas.css', 'src/webviews/metadataErCanvas/themeDom.ts'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'agy-control-center',
			files: ['resources/webview/agy-control-center.html'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'cluster-activity',
			files: ['resources/webview/cluster-activity.html', 'src/features/editors/webviewChrome.ts'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'cluster-properties',
			files: ['resources/webview/cluster-properties.html', 'src/features/editors/webviewChrome.ts'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'debug-evaluate',
			files: ['resources/webview/debug-evaluate.html', 'resources/webview/debug-evaluate.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'measure-results',
			files: ['resources/webview/measure-results.html'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'spreadsheet',
			files: ['resources/webview/spreadsheet.html', 'resources/webview/spreadsheet.css', 'resources/webview/spreadsheet.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'artifact-preview',
			files: ['resources/webview/artifact-preview.html'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'get-started',
			files: ['resources/webview/get-started.html'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
	];

	for (const surface of surfaces) {
		const combined = surface.files.map((f) => readRepoFile(f)).join('\n');
		const expectedBgVar = surface.expectedBodyBg === 'sidebar'
			? '--vscode-sideBar-background'
			: '--vscode-editor-background';
		const bgRegex = new RegExp(`body\\s*\\{[^}]*background(?:-color)?\\s*:[^}]*${expectedBgVar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
		assert.match(combined, bgRegex, `${surface.name} must explicitly define body background using ${expectedBgVar}`);
		assert.match(combined, /color-scheme:\s*light/, `${surface.name} must support color-scheme: light`);
		assert.match(combined, /color-scheme:\s*dark/, `${surface.name} must support color-scheme: dark`);
		assert.ok(
			combined.includes('vscode-light') || combined.includes('vscode-high-contrast-light'),
			`${surface.name} must scope light theme selectors`,
		);
		assert.ok(
			combined.includes('vscode-dark') || combined.includes('vscode-high-contrast'),
			`${surface.name} must scope dark theme selectors`,
		);
		assert.ok(combined.includes('--vscode-contrastBorder'), `${surface.name} must support --vscode-contrastBorder`);
		assert.ok(combined.includes('agyThemeChanged'), `${surface.name} must handle agyThemeChanged`);
		if (surface.requireNonceCsp) {
			const html = readRepoFile(surface.files[0]);
			assert.ok(html.includes('Content-Security-Policy'), `${surface.files[0]} must define CSP`);
			assert.ok(html.includes('{{NONCE}}'), `${surface.files[0]} must use {{NONCE}} in CSP/scripts`);
		}
	}

	const spreadsheetProvider = readRepoFile('src/features/spreadsheet/spreadsheetEditorProvider.ts');
	assert.match(
		spreadsheetProvider,
		/body\{[^}]*background-color:\s*var\(--vscode-editor-background\)/,
		'spreadsheetEditorProvider.ts messageHtml must set body background-color',
	);
	assert.match(spreadsheetProvider, /color-scheme:\s*light/, 'spreadsheetEditorProvider.ts messageHtml must set color-scheme: light');
	assert.match(spreadsheetProvider, /color-scheme:\s*dark/, 'spreadsheetEditorProvider.ts messageHtml must set color-scheme: dark');

	// Chrome-based HTML editors inherit color-scheme and agyThemeChanged from webviewChrome.ts
	for (const chromeHtml of [
		'resources/webview/pipeline-editor.html',
		'resources/webview/hooks-editor.html',
		'resources/webview/cluster-connections.html',
		'resources/webview/profile-editor.html',
	]) {
		const html = readRepoFile(chromeHtml);
		assert.ok(html.includes('Content-Security-Policy'), `${chromeHtml} must define CSP`);
		assert.ok(html.includes('{{NONCE}}'), `${chromeHtml} must preserve script nonce`);
		assert.ok(html.includes('--vscode-contrastBorder'), `${chromeHtml} must include HC contrastBorder rules`);
	}
});

test('metadata-navigator inline SVG icons use theme CSS variables instead of hardcoded hex colors', () => {
	const navJs = readRepoFile('resources/webview/metadata-navigator.js');
	const match = /const ICONS = \{([\s\S]*?)\n\t\};/.exec(navJs);
	assert.ok(match, 'Expected ICONS dictionary in metadata-navigator.js');
	assert.equal(
		/#[0-9a-fA-F]{3,8}/.test(match[1]),
		false,
		'metadata-navigator.js ICONS must not contain hardcoded hex colors',
	);
	assert.ok(match[1].includes('var(--nav-ico-'), 'metadata-navigator.js ICONS must reference --nav-ico-* CSS vars');

	const navCss = readRepoFile('resources/webview/metadata-navigator.css');
	assert.ok(navCss.includes('body.vscode-light'), 'metadata-navigator.css must define Light icon/theme tokens');
	assert.ok(navCss.includes('body.vscode-high-contrast'), 'metadata-navigator.css must define High Contrast tokens');
	assert.ok(navCss.includes('--agy-warn'), 'metadata-navigator.css must use --agy-warn token');
	assert.equal(navCss.includes('#e1b74d') && !navCss.includes('--agy-warn:'), false);
});

test('form-viewer derives default preview theme from host body classes and has no manual theme switcher', () => {
	const formHtml = readRepoFile('resources/webview/form-viewer.html');
	const formJs = readRepoFile('resources/webview/form-viewer.js');
	for (const forbidden of ['#themeTaxi', '#themeVscode', 'pv-theme-switch', 'THEME_STORAGE_KEY', 'previewTheme']) {
		assert.equal(formHtml.includes(forbidden), false, `form-viewer.html must not contain ${forbidden}`);
		assert.equal(formJs.includes(forbidden), false, `form-viewer.js must not contain ${forbidden}`);
	}
	assert.ok(
		formJs.includes("cls.contains('vscode-dark')") && formJs.includes("cls.contains('vscode-high-contrast-light')"),
		'form-viewer.js must derive initial preview theme from document.body.classList',
	);
	assert.ok(formJs.includes('agyThemeChanged'), 'form-viewer.js must handle agyThemeChanged');

	const formCss = readRepoFile('resources/webview/form-viewer.css');
	assert.ok(formCss.includes('.pane-preview.is-theme-taxi'), 'form-viewer.css must scope light Taxi swatches');
	assert.ok(formCss.includes('.pane-preview.is-theme-taxi-dark'), 'form-viewer.css must scope dark Taxi swatches');
	assert.ok(formCss.includes('color-scheme: light'), 'form-viewer.css must declare color-scheme: light');
	assert.ok(formCss.includes('--vscode-contrastBorder'), 'form-viewer.css must include HC contrastBorder rules');
});

test('editorWebviews.test.ts invariants and non-webview light/dark SVG pairs remain intact', () => {
	const chrome = readRepoFile('src/features/editors/webviewChrome.ts');
	for (const fn of ['export function chromeStyles', 'export function chromeScript', 'export function saveBarHtml']) {
		assert.ok(chrome.includes(fn), `webviewChrome.ts must export ${fn}`);
	}

	const lightDir = path.join(REPO_ROOT, 'resources', 'metadata-tree-icons');
	const darkDir = path.join(lightDir, 'dark');
	const lightSvgs = fs.readdirSync(lightDir).filter((f) => f.endsWith('.svg'));
	assert.ok(lightSvgs.length > 0, 'Expected metadata-tree-icons SVGs');
	for (const file of lightSvgs) {
		assert.ok(fs.existsSync(path.join(darkDir, file)), `Missing dark SVG pair for ${file}`);
	}
});
