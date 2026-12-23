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
		'src/features/compare/compareMergePanel.ts',
		'src/features/debug/debugEvaluatePanel.ts',
		'src/features/debug/measureResultsPanel.ts',
		'src/features/spreadsheet/openSpreadsheetPanel.ts',
		'src/features/spreadsheet/spreadsheetEditorProvider.ts',
		'src/features/artifacts/artifactPreviewProvider.ts',
		'src/features/tools/getStartedView.ts',
		'src/features/odata/odataStudioPanel.ts',
		'src/features/projects/projectsStudioView.ts',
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
	const chromeTs = readRepoFile('src/features/editors/webviewChrome.ts');
	assert.ok(chromeTs.includes('export function chromeAssets'), 'webviewChrome.ts must export chromeAssets');
	const chromeCss = readRepoFile('resources/webview/editor-chrome.css');
	const chromeJs = readRepoFile('resources/webview/editor-chrome.js');
	assert.ok(chromeCss.includes('color-scheme: light'), 'editor-chrome.css must set color-scheme: light');
	assert.ok(chromeCss.includes('color-scheme: dark'), 'editor-chrome.css must set color-scheme: dark');
	assert.ok(chromeCss.includes('--vscode-contrastBorder'), 'editor-chrome.css must include HC contrastBorder rules');
	assert.ok(chromeJs.includes('agyThemeChanged'), 'editor-chrome.js must handle agyThemeChanged');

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
			name: 'compare-merge',
			files: ['resources/webview/compare-merge.html', 'resources/webview/compare-merge.css', 'resources/webview/compare-merge.js', 'resources/webview/agy-studio-ui.css'],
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
			files: [
				'resources/webview/agy-control-center.html',
				'resources/webview/agy-control-center.css',
				'resources/webview/agy-control-center.js',
				'resources/webview/agy-studio-ui.css',
			],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'cluster-studio',
			files: ['resources/webview/cluster-studio.html', 'resources/webview/cluster-studio.css', 'resources/webview/cluster-studio.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'cluster-sidebar',
			files: ['resources/webview/cluster-sidebar.html', 'resources/webview/cluster-sidebar.css', 'resources/webview/cluster-sidebar.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'sidebar',
		},
		{
			name: 'ibases-studio',
			files: ['resources/webview/ibases-studio.html', 'resources/webview/ibases-studio.css', 'resources/webview/ibases-studio.js', 'resources/webview/agy-studio-ui.css'],
			requireNonceCsp: true,
			expectedBodyBg: 'sidebar',
		},
		{
			name: 'pipeline-editor',
			files: ['resources/webview/pipeline-editor.html', 'resources/webview/pipeline-editor.css', 'resources/webview/editor-chrome.css', 'resources/webview/editor-chrome.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'hooks-editor',
			files: ['resources/webview/hooks-editor.html', 'resources/webview/hooks-editor.css', 'resources/webview/editor-chrome.css', 'resources/webview/editor-chrome.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'profile-editor',
			files: ['resources/webview/profile-editor.html', 'resources/webview/profile-editor.css', 'resources/webview/editor-chrome.css', 'resources/webview/editor-chrome.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'odata-studio',
			files: ['resources/webview/odata-studio.html', 'resources/webview/odata-studio.css', 'resources/webview/odata-studio.js', 'resources/webview/agy-studio-ui.css'],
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
			files: ['resources/webview/artifact-preview.html', 'resources/webview/artifact-preview.css', 'resources/webview/artifact-preview.js'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'get-started',
			files: ['resources/webview/get-started.html'],
			requireNonceCsp: true,
			expectedBodyBg: 'editor',
		},
		{
			name: 'projects-studio',
			files: [
				'resources/webview/projects-studio.html',
				'resources/webview/projects-studio.css',
				'resources/webview/projects-studio.js',
				'resources/webview/agy-studio-ui.css',
			],
			requireNonceCsp: true,
			expectedBodyBg: 'sidebar',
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
	assert.ok(spreadsheetProvider.includes('agyUiCssUri'), 'spreadsheetEditorProvider.ts must wire agyUiCssUri');
	assert.ok(spreadsheetProvider.includes('agyUiThemeHtmlAttrs'), 'spreadsheetEditorProvider.ts must set agyUiThemeHtmlAttrs');
	assert.ok(spreadsheetProvider.includes('spreadsheet.css'), 'spreadsheetEditorProvider.ts must link spreadsheet.css');
	assert.ok(spreadsheetProvider.includes('agy-page-body'), 'spreadsheetEditorProvider.ts messageHtml must use agy-page-body');
	assert.equal(spreadsheetProvider.includes("'unsafe-inline'"), false, 'spreadsheetEditorProvider.ts must not use unsafe-inline');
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

test('global Studio UI, strict CSP (zero unsafe-inline), and zero innerHTML gate across all webviews and non-test src', () => {
	const webviewDir = path.join(REPO_ROOT, 'resources', 'webview');
	const htmlFiles = fs.readdirSync(webviewDir).filter((f) => f.endsWith('.html'));
	assert.ok(htmlFiles.length >= 24, `Expected >=24 webview HTML files, found ${htmlFiles.length}`);

	for (const file of htmlFiles) {
		const content = fs.readFileSync(path.join(webviewDir, file), 'utf8');
		assert.ok(content.includes('{{AGY_UI_CSS_URI}}'), `${file} must wire {{AGY_UI_CSS_URI}}`);
		assert.equal(content.includes("'unsafe-inline'"), false, `${file} must not contain 'unsafe-inline' in CSP`);
	}

	const hostFiles = [
		'src/features/metadata/er/erCanvasPanel.ts',
		'src/features/pipelines/pipelineEditorProvider.ts',
		'src/features/hooks/hooksEditorProvider.ts',
		'src/features/artifacts/artifactPreviewProvider.ts',
		'src/features/clusters/clusterStudioPanel.ts',
		'src/features/clusters/clusterStudioSidebarView.ts',
		'src/features/ibases/ibasesStudioView.ts',
		'src/features/spreadsheet/spreadsheetHtml.ts',
		'src/features/spreadsheet/spreadsheetEditorProvider.ts',
		'src/features/debug/debugEvaluatePanel.ts',
		'src/features/debug/measureResultsPanel.ts',
		'src/features/tools/getStartedView.ts',
		'src/features/odata/odataStudioPanel.ts',
		'src/features/profileEditor/profileEditorProvider.ts',
		'src/features/projects/projectsStudioView.ts',
	];
	for (const relPath of hostFiles) {
		const src = readRepoFile(relPath);
		assert.ok(
			src.includes('agyUiCssUri') || src.includes('AGY_UI_CSS_URI') || src.includes('chromeAssets'),
			`${relPath} must wire agyUiCssUri / AGY_UI_CSS_URI / chromeAssets`
		);
		assert.ok(
			src.includes('AGY_UI_ATTRS') || src.includes('agyUiThemeHtmlAttrs') || src.includes('AGY_UI_STYLE') || src.includes('chromeAssets'),
			`${relPath} must wire AGY_UI_ATTRS / agyUiThemeHtmlAttrs / chromeAssets`
		);
		assert.equal(src.includes("'unsafe-inline'"), false, `${relPath} must not contain 'unsafe-inline'`);
		if (relPath !== 'src/features/spreadsheet/spreadsheetHtml.ts') {
			assert.ok(src.includes('onDidChangeAnyTheme'), `${relPath} must wire onDidChangeAnyTheme`);
			assert.ok(src.includes('agyThemeChanged'), `${relPath} must post agyThemeChanged`);
		}
	}

	const forbiddenDomRe = /innerHTML|outerHTML|insertAdjacentHTML/;
	const scanDir = (dir: string, skipSubdirs: Set<string>): string[] => {
		const hits: string[] = [];
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			const rel = path.relative(REPO_ROOT, full).replace(/\\/g, '/');
			if (entry.isDirectory()) {
				if (skipSubdirs.has(rel)) {
					continue;
				}
				hits.push(...scanDir(full, skipSubdirs));
			} else if (entry.isFile()) {
				const content = fs.readFileSync(full, 'utf8');
				if (forbiddenDomRe.test(content)) {
					hits.push(rel);
				}
			}
		}
		return hits;
	};

	const srcHits = scanDir(path.join(REPO_ROOT, 'src'), new Set(['src/test', 'src/private']));
	const webviewHits = scanDir(webviewDir, new Set());
	assert.deepStrictEqual(srcHits, [], `Forbidden innerHTML/outerHTML/insertAdjacentHTML in src/: ${srcHits.join(', ')}`);
	assert.deepStrictEqual(webviewHits, [], `Forbidden innerHTML/outerHTML/insertAdjacentHTML in resources/webview/: ${webviewHits.join(', ')}`);
});

test('projects-studio enforces unified flat list, 3 chips, green active accent, danger delete confirmation, hidden bar, and strict CSP', () => {
	const html = readRepoFile('resources/webview/projects-studio.html');
	const css = readRepoFile('resources/webview/projects-studio.css');
	const js = readRepoFile('resources/webview/projects-studio.js');
	const hostTs = readRepoFile('src/features/projects/projectsStudioView.ts');

	// Unified flat list: uses allSolutions, no legacy section headers
	assert.ok(js.includes('state.allSolutions'), 'projects-studio.js must render from state.allSolutions');
	for (const legacyHeader of ['В этом окне', 'На диске', 'В ЭТОМ ОКНЕ', 'НА ДИСКЕ']) {
		assert.equal(html.includes(legacyHeader), false, `projects-studio.html must not contain legacy header ${legacyHeader}`);
		assert.equal(js.includes(legacyHeader), false, `projects-studio.js must not contain legacy header ${legacyHeader}`);
	}

	// Exactly 3 chips (no 'В окне (')
	assert.ok(js.includes('Все (${state.totalCount})'), 'projects-studio.js must render Все chip');
	assert.ok(js.includes('★ Избранные (${state.favoriteCount})'), 'projects-studio.js must render Избранные chip');
	assert.ok(js.includes('CFE (${state.extensionCount})'), 'projects-studio.js must render CFE chip');
	assert.equal(js.includes('В окне ('), false, 'projects-studio.js must not render В окне chip');

	// No '+ В окно' / 'addToWorkspace' in webview JS
	assert.equal(js.includes('+ В окно'), false, 'projects-studio.js must not include + В окно action');
	assert.equal(js.includes('addToWorkspace'), false, 'projects-studio.js must not post addToWorkspace');

	// Green --agy-ok active card styling + 'Активный' badge
	assert.match(css, /\.ps-card\.is-current[\s\S]*--agy-ok/, 'projects-studio.css must style .ps-card.is-current with --agy-ok');
	assert.ok(js.includes('Активный'), 'projects-studio.js must render Активный badge');
	assert.ok(js.includes('hasCurrentChild'), 'projects-studio.js must distinguish hasCurrentChild from isCurrent');
	assert.ok(js.includes('Сделать активной основную конфигурацию'), 'projects-studio.js must allow switching back from active CFE to main config');
	assert.ok(js.includes('hasCurrentChild'), 'projects-studio.js must handle hasCurrentChild for active CFE');
	assert.ok(
		js.includes('Сделать активной основную конфигурацию'),
		'projects-studio.js must allow switching back from active CFE to main configuration'
	);

	// Danger delete action & inline confirmation card
	assert.match(css, /\.ps-ctx-item\.is-danger[\s\S]*--agy-danger/, 'projects-studio.css must style .ps-ctx-item.is-danger with --agy-danger');
	assert.match(css, /\.ps-delete-title[\s\S]*--agy-danger/, 'projects-studio.css must style .ps-delete-title with --agy-danger');
	assert.ok(css.includes('.ps-delete-confirm'), 'projects-studio.css must define .ps-delete-confirm');
	assert.ok(css.includes('.ps-btn-danger'), 'projects-studio.css must define .ps-btn-danger');
	assert.ok(js.includes('Удалить проект…'), 'projects-studio.js must include Удалить проект… menu item');
	assert.ok(js.includes('Удалить проект из списка'), 'projects-studio.js must include inline confirmation title');
	assert.ok(js.includes('Поместить файлы в корзину'), 'projects-studio.js must include move-to-trash checkbox label');

	// Bottom #hiddenBar and restore flow
	assert.ok(html.includes('id="hiddenBar"'), 'projects-studio.html must define #hiddenBar');
	assert.ok(html.includes('Восстановить…'), 'projects-studio.html must include Восстановить… button');
	assert.ok(js.includes('Скрыто проектов:'), 'projects-studio.js must render Скрыто проектов: text');

	// Webview <-> Host messaging contracts
	assert.ok(js.includes("'deleteProject'") || js.includes('"deleteProject"'), 'projects-studio.js must post deleteProject');
	assert.ok(js.includes("'restoreHiddenProjects'") || js.includes('"restoreHiddenProjects"'), 'projects-studio.js must post restoreHiddenProjects');
	assert.ok(hostTs.includes("case 'deleteProject':"), 'projectsStudioView.ts must handle deleteProject');
	assert.ok(hostTs.includes("case 'restoreHiddenProjects':"), 'projectsStudioView.ts must handle restoreHiddenProjects');

	// Zero innerHTML / unsafe-inline
	for (const [label, content] of [
		['projects-studio.html', html],
		['projects-studio.css', css],
		['projects-studio.js', js],
		['projectsStudioView.ts', hostTs],
	] as const) {
		assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/.test(content), false, `${label} must not contain innerHTML/outerHTML/insertAdjacentHTML`);
		assert.equal(content.includes("'unsafe-inline'"), false, `${label} must not contain 'unsafe-inline'`);
	}
});
