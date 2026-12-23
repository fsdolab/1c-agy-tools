import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';

const candidateRoot = path.resolve(__dirname, '..', '..', '..');
const REPO_ROOT = fs.existsSync(path.join(candidateRoot, 'resources', 'webview', 'compare-merge.html'))
	? candidateRoot
	: process.cwd();

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('compare-merge.html enforces strict CSP nonce and Studio UI theme attributes', () => {
	const html = readRepoFile('resources/webview/compare-merge.html');

	assert.ok(html.includes('Content-Security-Policy'), 'compare-merge.html must define CSP');
	assert.ok(
		html.includes("default-src 'none'; img-src {{CSP_SOURCE}} data:; style-src {{CSP_SOURCE}} 'nonce-{{NONCE}}'; script-src 'nonce-{{NONCE}}';"),
		'compare-merge.html must use strict CSP with {{CSP_SOURCE}} and {{NONCE}}',
	);
	assert.ok(html.includes('{{AGY_UI_CSS_URI}}'), 'compare-merge.html must load agy-studio-ui.css');
	assert.ok(html.includes('data-agy-style="{{AGY_UI_STYLE}}"'), 'compare-merge.html must bind data-agy-style');
	assert.ok(html.includes('data-agy-accent="{{AGY_UI_ACCENT}}"'), 'compare-merge.html must bind data-agy-accent');
	assert.ok(html.includes('data-agy-color-kind="{{AGY_UI_COLOR_KIND}}"'), 'compare-merge.html must bind data-agy-color-kind');

	// Key UI elements: ERP/KA preset, all 5 source kinds, virtualized tree, Araxis 3-pane + layout switcher
	for (const expectedId of [
		'presetErp3WayBtn',
		'useAncestorChk',
		'allowDeleteMainChk',
		'compareBslStructureChk',
		'readOnlyChk',
		'matchingStrategySelect',
		'externalSettingsInput',
		'filterChips',
		'reviewTracker',
		'treeViewport',
		'treeSpacer',
		'treeRows',
		'ribbonLeftSvg',
		'ribbonRightSvg',
		'resultCodeEditor',
		'bslMinimap',
		'openVscodeDiffBtn',
	]) {
		assert.ok(html.includes(`id="${expectedId}"`), `compare-merge.html must contain #${expectedId}`);
	}

	for (const kind of ['workspaceProject', 'fileSystem', 'infobase', 'configFile', 'gitRef']) {
		assert.ok(html.includes(`value="${kind}"`), `compare-merge.html must expose source kind ${kind}`);
	}
	for (const layout of ['horizontal', 'vertical', 'fullscreen']) {
		assert.ok(html.includes(`data-layout="${layout}"`), `compare-merge.html must include layout switcher ${layout}`);
	}
});

test('compare-merge.css uses Studio UI tokens, Light/Dark/High-Contrast rules, and 24px virtual rows', () => {
	const css = readRepoFile('resources/webview/compare-merge.css');
	const agyCss = readRepoFile('resources/webview/agy-studio-ui.css');
	const combined = `${agyCss}\n${css}`;

	assert.match(
		combined,
		/body\s*\{[^}]*background(?:-color)?\s*:[^}]*--vscode-editor-background/,
		'compare-merge.css must define body background using --vscode-editor-background',
	);
	assert.match(css, /color-scheme:\s*light/, 'compare-merge.css must declare color-scheme: light');
	assert.match(css, /color-scheme:\s*dark/, 'compare-merge.css must declare color-scheme: dark');
	assert.ok(css.includes('body.vscode-light'), 'compare-merge.css must scope Light theme rules');
	assert.ok(css.includes('body.vscode-dark'), 'compare-merge.css must scope Dark theme rules');
	assert.ok(css.includes('--vscode-contrastBorder'), 'compare-merge.css must include High-Contrast --vscode-contrastBorder rules');
	assert.ok(css.includes('@media (forced-colors: active)'), 'compare-merge.css must include @media (forced-colors: active)');
	assert.ok(css.includes('--agy-'), 'compare-merge.css must use --agy-* Studio UI variables');
	assert.match(css, /--cm-row-h:\s*24px/, 'compare-merge.css must define fixed 24px row height');
	assert.match(css, /\.cm-tree-row\s*\{[^}]*height:\s*24px/, 'compare-merge.css .cm-tree-row must be 24px');
});

test('compare-merge.js has zero innerHTML/eval and implements all Wave D interactive workflows', () => {
	const js = readRepoFile('resources/webview/compare-merge.js');

	assert.equal(
		/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|\beval\s*\(|new\s+Function\s*\(/.test(js),
		false,
		'compare-merge.js must never use innerHTML, outerHTML, insertAdjacentHTML, eval, or new Function',
	);

	assert.ok(js.includes('agyThemeChanged'), 'compare-merge.js must handle agyThemeChanged');
	assert.ok(
		js.includes('msg.uiTheme || msg.theme') || js.includes('msg.uiTheme ?? msg.theme'),
		'compare-merge.js must read msg.uiTheme or msg.theme',
	);
	assert.match(js, /const ROW_HEIGHT = 24;/, 'compare-merge.js must virtualize rows at 24px height');
	assert.ok(js.includes('requestAnimationFrame'), 'compare-merge.js must redraw SVG Bezier ribbons via requestAnimationFrame');
	assert.ok(js.includes('CUSTOM_MERGE'), 'compare-merge.js must autosave CUSTOM_MERGE edits');
	assert.ok(js.includes("'F7'") || js.includes('"F7"'), 'compare-merge.js must bind F7/Shift+F7 hunk navigation');
	assert.ok(js.includes('BSL_KEYWORDS'), 'compare-merge.js must tokenize BSL syntax via DOM spans');
	assert.ok(js.includes('Проверено:'), 'compare-merge.js must update Проверено review tracker');
	assert.ok(js.includes('setCorrespondence') && js.includes('breakCorrespondence'), 'compare-merge.js must wire manual correspondence');
	for (const arrow of ['→', '←', '⇄', '↺']) {
		assert.ok(js.includes(arrow), `compare-merge.js must include hunk action ${arrow}`);
	}
});

test('compareMergePanel.ts and registerCompareFeature.ts satisfy theme, trust, secret, and infobase guards', () => {
	const panelSrc = readRepoFile('src/features/compare/compareMergePanel.ts');
	const regSrc = readRepoFile('src/features/compare/registerCompareFeature.ts');

	assert.ok(panelSrc.includes("'1cAgyCompareMerge'"), 'compareMergePanel.ts must use viewType 1cAgyCompareMerge');
	assert.ok(panelSrc.includes('retainContextWhenHidden: true'), 'compareMergePanel.ts must set retainContextWhenHidden: true');
	assert.ok(panelSrc.includes('enableScripts: true'), 'compareMergePanel.ts must set enableScripts: true');
	assert.ok(panelSrc.includes('onDidChangeAnyTheme'), 'compareMergePanel.ts must subscribe to onDidChangeAnyTheme');
	assert.ok(panelSrc.includes('agyThemeChanged'), 'compareMergePanel.ts must post agyThemeChanged');
	assert.ok(panelSrc.includes('assertSafeDevIbConnection'), 'compareMergePanel.ts must enforce assertSafeDevIbConnection');
	assert.ok(panelSrc.includes('infobaseSecretKey'), 'compareMergePanel.ts must read secrets via infobaseSecretKey');
	assert.ok(panelSrc.includes('context.secrets'), 'compareMergePanel.ts must read passwords from context.secrets');
	assert.ok(panelSrc.includes('checkDirtyFiles'), 'compareMergePanel.ts must pass checkDirtyFiles to executeMerge');
	assert.ok(panelSrc.includes('ensureWorkspaceTrusted'), 'compareMergePanel.ts must check ensureWorkspaceTrusted');
	assert.ok(panelSrc.includes('cleanupSessionResources'), 'compareMergePanel.ts must dispose temp sources on close');

	assert.ok(regSrc.includes('export function registerCompareFeature'), 'registerCompareFeature.ts must export registerCompareFeature');
	for (const cmd of [
		'COMPARE_OPEN_COMMAND',
		'1c-agy-tools.compare.withGitRef',
		'1c-agy-tools.compare.withDirectory',
		'1c-agy-tools.compare.withInfobase',
		'1c-agy-tools.compare.executeMerge',
	]) {
		assert.ok(regSrc.includes(cmd), `registerCompareFeature.ts must register ${cmd}`);
	}
});

test('M1: compare-merge exposes source preset selectors, narrow-card CSS rules, and container resolution', () => {
	const html = readRepoFile('resources/webview/compare-merge.html');
	const css = readRepoFile('resources/webview/compare-merge.css');
	const js = readRepoFile('resources/webview/compare-merge.js');
	const panelSrc = readRepoFile('src/features/compare/compareMergePanel.ts');

	for (const id of ['mainSourcePresetSelect', 'otherSourcePresetSelect', 'ancestorSourcePresetSelect']) {
		assert.ok(html.includes(`id="${id}"`), `compare-merge.html must contain #${id}`);
	}
	assert.match(css, /\.cm-source-card\s*\{[^}]*min-width:\s*0[^}]*overflow:\s*hidden/);
	assert.match(css, /\.cm-source-badge\s*\{[^}]*overflow-wrap:\s*anywhere/);
	assert.ok(js.includes('availableSourcesUpdated'), 'compare-merge.js must handle availableSourcesUpdated');
	assert.ok(panelSrc.includes('listContainerSources'), 'compareMergePanel.ts must use listContainerSources');
	assert.ok(panelSrc.includes('availableSourcesUpdated'), 'compareMergePanel.ts must post availableSourcesUpdated');
});
