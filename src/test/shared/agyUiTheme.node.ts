import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
	DEFAULT_AGY_UI_THEME,
	buildAgyEngineBadgeMeta,
	formatParseDurationMs,
	normalizeAgyAccentTheme,
	normalizeAgyUiTheme,
	normalizeAgyVisualStyle,
	normalizeFormLayoutPreset,
	normalizeMetadataNavigatorMode,
	normalizePropertyPaletteMode,
} from '../../shared/agyUiThemeCore';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('agyUiThemeCore normalizes theme options and preserves defaults', () => {
	assert.deepEqual(DEFAULT_AGY_UI_THEME, {
		visualStyle: 'agy-studio',
		accentTheme: 'teal-indigo',
		formLayoutPreset: 'studio',
		metadataNavigatorMode: 'studio',
		propertyPaletteMode: 'beside',
	});

	assert.equal(normalizeAgyVisualStyle('classic'), 'classic');
	assert.equal(normalizeAgyVisualStyle('agy-studio'), 'agy-studio');
	assert.equal(normalizeAgyVisualStyle('unknown'), 'agy-studio');
	assert.equal(normalizeAgyVisualStyle(undefined), 'agy-studio');

	assert.equal(normalizeAgyAccentTheme('amber-1c'), 'amber-1c');
	assert.equal(normalizeAgyAccentTheme('teal-indigo'), 'teal-indigo');
	assert.equal(normalizeAgyAccentTheme('invalid'), 'teal-indigo');

	assert.equal(normalizeFormLayoutPreset('edt-classic'), 'edt-classic');
	assert.equal(normalizeFormLayoutPreset('studio'), 'studio');
	assert.equal(normalizeFormLayoutPreset(null), 'studio');

	assert.equal(normalizeMetadataNavigatorMode('native'), 'native');
	assert.equal(normalizeMetadataNavigatorMode('studio'), 'studio');
	assert.equal(normalizeMetadataNavigatorMode('invalid'), 'studio');
	assert.equal(normalizeMetadataNavigatorMode(undefined), 'studio');
	assert.equal(normalizeMetadataNavigatorMode(null), 'studio');

	assert.equal(normalizePropertyPaletteMode('beside'), 'beside');
	assert.equal(normalizePropertyPaletteMode('sidebar'), 'sidebar');
	assert.equal(normalizePropertyPaletteMode('disabled'), 'disabled');
	assert.equal(normalizePropertyPaletteMode('invalid'), 'beside');
	assert.equal(normalizePropertyPaletteMode(undefined), 'beside');
	assert.equal(normalizePropertyPaletteMode(null), 'beside');

	assert.deepEqual(normalizeAgyUiTheme(), DEFAULT_AGY_UI_THEME);
	assert.deepEqual(
		normalizeAgyUiTheme({
			visualStyle: 'classic',
			accentTheme: 'amber-1c',
			formLayoutPreset: 'edt-classic',
		}),
		{
			visualStyle: 'classic',
			accentTheme: 'amber-1c',
			formLayoutPreset: 'edt-classic',
			metadataNavigatorMode: 'studio',
			propertyPaletteMode: 'beside',
		},
	);
	assert.deepEqual(
		normalizeAgyUiTheme({
			visualStyle: 'classic',
			accentTheme: 'amber-1c',
			formLayoutPreset: 'edt-classic',
			metadataNavigatorMode: 'native',
			propertyPaletteMode: 'disabled',
		}),
		{
			visualStyle: 'classic',
			accentTheme: 'amber-1c',
			formLayoutPreset: 'edt-classic',
			metadataNavigatorMode: 'native',
			propertyPaletteMode: 'disabled',
		},
	);
	assert.deepEqual(
		normalizeAgyUiTheme({
			metadataNavigatorMode: 'native',
			propertyPaletteMode: 'sidebar',
		}),
		{
			visualStyle: 'agy-studio',
			accentTheme: 'teal-indigo',
			formLayoutPreset: 'studio',
			metadataNavigatorMode: 'native',
			propertyPaletteMode: 'sidebar',
		},
	);
});

test('formatParseDurationMs formats positive finite durations and omits invalid ones', () => {
	assert.equal(formatParseDurationMs(undefined), undefined);
	assert.equal(formatParseDurationMs(-5), undefined);
	assert.equal(formatParseDurationMs(Number.NaN), undefined);
	assert.equal(formatParseDurationMs(0), '<1 мс');
	assert.equal(formatParseDurationMs(3.46), '3.5 мс');
	assert.equal(formatParseDurationMs(14.7), '15 мс');
	assert.equal(formatParseDurationMs(999), '999 мс');
	assert.equal(formatParseDurationMs(1250), '1250 мс');
});

test('buildAgyEngineBadgeMeta builds telemetry metadata for native-edt and legacy-xml', () => {
	const nativeMeta = buildAgyEngineBadgeMeta({
		engine: 'native-edt',
		parseMs: 12,
		details: ['Direct Form.form parser'],
	});
	assert.equal(nativeMeta.isNative, true);
	assert.equal(nativeMeta.engine, 'native-edt');
	assert.equal(nativeMeta.parseMs, 12);
	assert.match(nativeMeta.badgeText, /Native EDT/i);
	assert.match(nativeMeta.badgeText, /12 мс/);
	assert.match(nativeMeta.badgeText, /Без JRE/i);
	assert.match(nativeMeta.jreText, /нативный TypeScript/i);
	assert.deepEqual(nativeMeta.details, ['Direct Form.form parser']);

	const legacyMeta = buildAgyEngineBadgeMeta({
		engine: 'legacy-xml',
		label: 'Config XML',
	});
	assert.equal(legacyMeta.isNative, false);
	assert.equal(legacyMeta.engine, 'legacy-xml');
	assert.equal(legacyMeta.parseMs, undefined);
	assert.match(legacyMeta.badgeText, /Config XML/);
	assert.match(legacyMeta.badgeText, /md-sparrow/);
	assert.ok(legacyMeta.jreText.length > 0);
});

test('package.json declares Studio UI settings and preserves VS Code ^1.107.0 engine', () => {
	type ConfigSection = { properties?: Record<string, { default?: unknown; enum?: unknown[] }> };
	type ViewDecl = { id?: string; type?: string; when?: string };
	const pkg = JSON.parse(readRepoFile('package.json')) as {
		engines?: { vscode?: string };
		contributes?: {
			configuration?: ConfigSection | ConfigSection[];
			viewsContainers?: { activitybar?: Array<{ id?: string; when?: string }> };
			views?: Record<string, ViewDecl[]>;
		};
	};

	assert.equal(pkg.engines?.vscode, '^1.107.0');
	const rawConfig = pkg.contributes?.configuration;
	const sections = Array.isArray(rawConfig) ? rawConfig : rawConfig ? [rawConfig] : [];
	const props: Record<string, { default?: unknown; enum?: unknown[] }> = Object.assign(
		{},
		...sections.map((s) => s.properties ?? {}),
	);

	assert.equal(props['1c-agy-tools.ui.visualStyle']?.default, 'agy-studio');
	assert.deepEqual(props['1c-agy-tools.ui.visualStyle']?.enum, ['agy-studio', 'classic']);

	assert.equal(props['1c-agy-tools.ui.accentTheme']?.default, 'teal-indigo');
	assert.deepEqual(props['1c-agy-tools.ui.accentTheme']?.enum, ['teal-indigo', 'amber-1c']);

	assert.equal(props['1c-agy-tools.formEditor.layoutPreset']?.default, 'studio');
	assert.deepEqual(props['1c-agy-tools.formEditor.layoutPreset']?.enum, ['studio', 'edt-classic']);

	assert.equal(props['1c-agy-tools.metadata.navigatorMode']?.default, 'studio');
	assert.deepEqual(props['1c-agy-tools.metadata.navigatorMode']?.enum, ['studio', 'native']);

	assert.equal(props['1c-agy-tools.ui.propertyPaletteMode']?.default, 'beside');
	assert.deepEqual(props['1c-agy-tools.ui.propertyPaletteMode']?.enum, ['beside', 'sidebar', 'disabled']);

	const metadataViews = pkg.contributes?.views?.['1c-agy-tools-metadata'] ?? [];
	const navigatorView = metadataViews.find((v) => v.id === '1c-agy-tools-metadata-navigator');
	assert.ok(navigatorView, 'Expected 1c-agy-tools-metadata-navigator view in package.json');
	assert.equal(navigatorView.type, 'webview');
	assert.match(navigatorView.when ?? '', /navigatorMode\s*!=\s*'native'/);

	const propsContainer = (pkg.contributes?.viewsContainers?.activitybar ?? []).find(
		(c) => c.id === '1c-agy-tools-properties',
	);
	assert.ok(propsContainer, 'Expected 1c-agy-tools-properties container');
	assert.match(propsContainer.when ?? '', /propertyPaletteMode\s*==\s*'sidebar'/);
});

test('agy-studio-ui.css defines theme tokens and header/badge classes', () => {
	const css = readRepoFile('resources/webview/agy-studio-ui.css');
	for (const selector of [
		'[data-agy-accent="teal-indigo"]',
		'[data-agy-accent="amber-1c"]',
		'[data-agy-style="classic"]',
		'.agy-workbench-header',
		'.agy-engine-badge',
	]) {
		assert.ok(css.includes(selector), `Expected ${selector} in agy-studio-ui.css`);
	}
});

test('all 10 webview HTML templates wire Studio UI stylesheet and theme attributes', () => {
	const htmlFiles = [
		'resources/webview/form-viewer.html',
		'resources/webview/property-palette.html',
		'resources/webview/dcs-editor.html',
		'resources/webview/query-builder.html',
		'resources/webview/metadata-object.html',
		'resources/webview/role-rights.html',
		'resources/webview/predefined-editor.html',
		'resources/webview/metadata-navigator.html',
		'resources/webview/metadata-search.html',
		'resources/webview/metadata-filters.html',
	];

	for (const relPath of htmlFiles) {
		const html = readRepoFile(relPath);
		assert.ok(html.includes('{{AGY_UI_CSS_URI}}'), `${relPath} must include {{AGY_UI_CSS_URI}}`);
		assert.ok(html.includes('data-agy-style="{{AGY_UI_STYLE}}"'), `${relPath} must include data-agy-style`);
		assert.ok(html.includes('data-agy-accent="{{AGY_UI_ACCENT}}"'), `${relPath} must include data-agy-accent`);
	}

	const formViewerHtml = readRepoFile('resources/webview/form-viewer.html');
	for (const requiredToken of [
		'data-agy-layout="{{AGY_FORM_LAYOUT}}"',
		'id="studioDockRail"',
		'id="layoutPresetBtn"',
		'id="engineBadge"',
		'id="enginePopover"',
		'id="formBreadcrumbs"',
		'id="formStatusBar"',
		'id="propsFilterAll"',
		'id="propsFilterModified"',
		'id="propsFilterEvents"',
	]) {
		assert.ok(formViewerHtml.includes(requiredToken), `form-viewer.html must include ${requiredToken}`);
	}
});
