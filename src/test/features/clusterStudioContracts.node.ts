import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { resolveDraftCredentialPassword } from '../../features/clusters/engine/clusterCredentialsCore';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');
const WEBVIEW = path.join('resources', 'webview');

const STUDIO_WEBVIEWS = [
	{
		name: 'Консоль кластеров 1С',
		host: path.join('src', 'features', 'clusters', 'clusterStudioPanel.ts'),
		html: path.join(WEBVIEW, 'cluster-studio.html'),
		css: path.join(WEBVIEW, 'cluster-studio.css'),
		js: path.join(WEBVIEW, 'cluster-studio.js'),
	},
	{
		name: 'Боковая панель Кластеры',
		host: path.join('src', 'features', 'clusters', 'clusterStudioSidebarView.ts'),
		html: path.join(WEBVIEW, 'cluster-sidebar.html'),
		css: path.join(WEBVIEW, 'cluster-sidebar.css'),
		js: path.join(WEBVIEW, 'cluster-sidebar.js'),
	},
	{
		name: 'Боковая панель Информационные базы',
		host: path.join('src', 'features', 'ibases', 'ibasesStudioView.ts'),
		html: path.join(WEBVIEW, 'ibases-studio.html'),
		css: path.join(WEBVIEW, 'ibases-studio.css'),
		js: path.join(WEBVIEW, 'ibases-studio.js'),
	},
];

function read(relPath: string): string {
	return fs.readFileSync(path.join(EXTENSION_ROOT, relPath), 'utf8');
}

test('Cluster & Ibases Studio Webviews: строгий CSP, Studio UI, 0 innerHTML и live theme sync', () => {
	for (const wv of STUDIO_WEBVIEWS) {
		const host = read(wv.host);
		const html = read(wv.html);
		const css = read(wv.css);
		const js = read(wv.js);

		assert.ok(host.includes('onDidChangeAnyTheme'), `${wv.name}: host должен подписываться на onDidChangeAnyTheme`);
		assert.ok(host.includes('agyThemeChanged'), `${wv.name}: host должен отправлять agyThemeChanged`);

		assert.ok(html.includes('Content-Security-Policy'), `${wv.name}: отсутствует CSP`);
		assert.ok(html.includes('style-src {{CSP_SOURCE}};'), `${wv.name}: нужен строгий style-src {{CSP_SOURCE}};`);
		assert.ok(html.includes("script-src 'nonce-{{NONCE}}';"), `${wv.name}: нужен строгий script-src nonce`);
		assert.ok(html.includes('{{AGY_UI_CSS_URI}}'), `${wv.name}: не подключён agy-studio-ui.css`);
		assert.ok(html.includes('{{AGY_UI_ATTRS}}'), `${wv.name}: отсутствуют {{AGY_UI_ATTRS}}`);
		assert.ok(!html.includes("'unsafe-inline'"), `${wv.name}: запрещён 'unsafe-inline'`);
		assert.ok(!/<style\b/i.test(html), `${wv.name}: запрещён инлайн <style>`);
		assert.ok(!/<script(?![^>]*src=)/i.test(html), `${wv.name}: запрещён инлайн <script>`);

		assert.ok(
			/high-contrast|contrastBorder/.test(css),
			`${wv.name}: в CSS отсутствуют правила для High Contrast темы`
		);

		assert.equal(
			/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js),
			false,
			`${wv.name}: запрещено использование innerHTML/outerHTML/insertAdjacentHTML`
		);
		assert.ok(js.includes('agyThemeChanged'), `${wv.name}: JS должен обрабатывать agyThemeChanged`);
	}
});

test('Cluster & Ibases Studio Webviews: все getElementById присутствуют в HTML или создаются в JS', () => {
	for (const wv of STUDIO_WEBVIEWS) {
		const html = read(wv.html);
		const js = read(wv.js);
		const declared = new Set([
			...[...html.matchAll(/id="([\w-]+)"/g)].map((m) => m[1]),
			...[...js.matchAll(/\.id\s*=\s*['"]([\w-]+)['"]/g)].map((m) => m[1]),
			...[...js.matchAll(/setAttribute\(\s*['"]id['"]\s*,\s*['"]([\w-]+)['"]/g)].map((m) => m[1]),
		]);
		const used = [...new Set([...js.matchAll(/getElementById\(\s*['"]([\w-]+)['"]\s*\)/g)].map((m) => m[1]))];
		const missing = used.filter((id) => !declared.has(id));
		assert.deepEqual(missing, [], `${wv.name}: отсутствуют элементы ${missing.join(', ')}`);
	}
});

test('Устаревшие донорские файлы кластеров и дерева ИБ удалены', () => {
	const deleted = [
		'src/features/clusters/connectionsEditor.ts',
		'src/features/clusters/activityPanel.ts',
		'src/features/clusters/propertiesPanel.ts',
		'src/features/clusters/clustersProvider.ts',
		'src/features/clusters/infobaseCredentialsPick.ts',
		'src/features/ibases/ibasesProvider.ts',
		'resources/webview/cluster-connections.html',
		'resources/webview/cluster-activity.html',
		'resources/webview/cluster-properties.html',
	];
	for (const rel of deleted) {
		assert.equal(fs.existsSync(path.join(EXTENSION_ROOT, rel)), false, `${rel} должен быть удалён`);
	}
});

test('Консоль кластеров 1С: фильтры по ИБ и сохранение пароля из SecretStorage при пустом вводе', () => {
	const html = read(path.join(WEBVIEW, 'cluster-studio.html'));
	const js = read(path.join(WEBVIEW, 'cluster-studio.js'));
	assert.ok(html.includes('id="sessInfobaseFilter"'), 'вкладка Сеансы должна содержать фильтр по ИБ');
	assert.ok(html.includes('id="clInfobaseFilter"'), 'вкладка Соединения/блокировки должна содержать фильтр по ИБ');
	assert.ok(js.includes('sessInfobaseFilter') && js.includes('clInfobaseFilter'));

	assert.equal(resolveDraftCredentialPassword('', 'secret'), 'secret');
	assert.equal(resolveDraftCredentialPassword(undefined, 'secret'), 'secret');
	assert.equal(resolveDraftCredentialPassword('new-pass', 'secret'), 'new-pass');
	assert.equal(resolveDraftCredentialPassword('', undefined), '');
	assert.equal(resolveDraftCredentialPassword(undefined, undefined), '');
});

test('Консоль кластеров 1С: контракт режима localProxy и автоподбора свободного порта RAS', () => {
	const panel = read(path.join('src', 'features', 'clusters', 'clusterStudioPanel.ts'));
	const js = read(path.join(WEBVIEW, 'cluster-studio.js'));
	const sidebarJs = read(path.join(WEBVIEW, 'cluster-sidebar.js'));

	assert.ok(panel.includes('suggestFreeRasPort'), 'host должен обрабатывать suggestFreeRasPort');
	assert.ok(panel.includes('freeRasPortSuggested'), 'host должен отправлять freeRasPortSuggested');
	assert.ok(panel.includes('draftProxyReady'), 'host должен отправлять draftProxyReady');
	assert.ok(js.includes('localProxy') && js.includes('suggestFreeRasPort') && js.includes('freeRasPortSuggested'));
	assert.ok(js.includes('draftProxyReady'));
	assert.ok(sidebarJs.includes('localProxy'));
});
