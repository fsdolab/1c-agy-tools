import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

const EXTENSION_ROOT = path.resolve(__dirname, '../../..');
const WEBVIEW = path.join('resources', 'webview');

/** Редакторы служебных файлов: правят файл, поэтому у них есть кнопка JSON. */
const FILE_EDITORS = [
	{
		name: 'пайплайны',
		file: path.join('src', 'features', 'pipelines', 'pipelineStudioProvider.ts'),
		page: path.join(WEBVIEW, 'pipeline-editor.html'),
		script: path.join(WEBVIEW, 'pipeline-editor.js'),
		css: path.join(WEBVIEW, 'pipeline-editor.css'),
	},
	{
		name: 'хуки',
		file: path.join('src', 'features', 'hooks', 'hooksStudioProvider.ts'),
		page: path.join(WEBVIEW, 'hooks-editor.html'),
		script: path.join(WEBVIEW, 'hooks-editor.js'),
		css: path.join(WEBVIEW, 'hooks-editor.css'),
	},
];

/**
 * Все формы на общем каркасе сохранения (`chromeAssets` + `saveBarHtml` + `editor-chrome.{css,js}`).
 */
const EDITORS = [...FILE_EDITORS];

const PROFILE_EDITOR = path.join('src', 'features', 'profileEditor', 'profileStudioProvider.ts');
const PROFILE_PAGE = path.join(WEBVIEW, 'profile-editor.html');

const CHROME = path.join('src', 'shared', 'studio', 'studioPanelRegistry.ts');
const CHROME_JS = path.join(WEBVIEW, 'editor-chrome.js');
const CHROME_CSS = path.join(WEBVIEW, 'editor-chrome.css');

/** Исходник модуля. */
function source(relPath: string): string {
	return fs.readFileSync(path.join(EXTENSION_ROOT, relPath), 'utf8');
}

/** Разметка и внешний скрипт формы из ресурсов webview. */
function parts(pageRel: string, scriptRel: string): { html: string; script: string } {
	return { html: source(pageRel), script: source(scriptRel) };
}

/** Имена, которые определяет общий каркас. */
function chromeFunctions(): Set<string> {
	return new Set([...source(CHROME_JS).matchAll(/function (\w+)\(/g)].map((match) => match[1]));
}

/** Идентификаторы элементов из разметки каркаса. */
function chromeIds(): Set<string> {
	return new Set([...source(CHROME).matchAll(/id="([\w-]+)"/g)].map((match) => match[1]));
}

/** Слова, которые выглядят как вызов функции, но ей не являются. */
const NOT_FUNCTIONS = new Set([
	'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function',
	'JSON', 'Math', 'Number', 'String', 'Object', 'Array', 'Map', 'Set',
	'parseInt', 'parseFloat', 'isNaN', 'document', 'window', 'acquireVsCodeApi',
	'setTimeout', 'requestAnimationFrame',
	// части css-значений в строках стиля
	'scale', 'translate', 'url', 'var',
]);

suite('редакторы служебных файлов: общий каркас', () => {
	test('форма не обращается к элементам, которых нет в разметке', () => {
		const ids = chromeIds();
		for (const editor of EDITORS) {
			const { html, script } = parts(editor.page, editor.script);
			const declared = new Set([
				...[...html.matchAll(/id="([\w-]+)"/g)].map((match) => match[1]),
				...[...script.matchAll(/\.id\s*=\s*'([\w-]+)'/g)].map((match) => match[1]),
			]);
			const used = [...script.matchAll(/getElementById\('([\w-]+)'\)/g)].map((match) => match[1]);
			const missing = used.filter((id) => !declared.has(id) && !ids.has(id));
			assert.deepStrictEqual(missing, [], `${editor.name}: нет элементов ${missing.join(', ')}`);
		}
	});

	test('форма не вызывает функций, которых нет ни в ней, ни в каркасе', () => {
		const shared = chromeFunctions();
		for (const editor of EDITORS) {
			const { script } = parts(editor.page, editor.script);
			const defined = new Set([...script.matchAll(/function (\w+)\(/g)].map((match) => match[1]));
			for (const match of script.matchAll(/function \w+\(([^)]*)\)/g)) {
				for (const param of match[1].split(',').map((p) => p.trim()).filter(Boolean)) {
					defined.add(param);
				}
			}
			const called = new Set([...script.matchAll(/(?<![\w.$])(\w+)\(/g)].map((match) => match[1]));
			const missing = [...called].filter(
				(name) =>
					name[0] === name[0].toLowerCase() &&
					name.length > 2 &&
					!defined.has(name) &&
					!shared.has(name) &&
					!NOT_FUNCTIONS.has(name)
			);
			assert.deepStrictEqual(missing, [], `${editor.name}: не определены ${missing.join(', ')}`);
		}
	});

	test('формы собраны на общем внешнем каркасе с Studio UI и строгим CSP', () => {
		const chromeCss = source(CHROME_CSS);
		const chromeJs = source(CHROME_JS);
		assert.ok(chromeCss.includes('color-scheme: light'), 'editor-chrome.css must define color-scheme: light');
		assert.ok(chromeCss.includes('color-scheme: dark'), 'editor-chrome.css must define color-scheme: dark');
		assert.ok(chromeCss.includes('--vscode-contrastBorder'), 'editor-chrome.css must include HC contrastBorder');
		assert.ok(chromeJs.includes('agyThemeChanged'), 'editor-chrome.js must handle agyThemeChanged');

		for (const editor of EDITORS) {
			const ts = source(editor.file);
			const html = source(editor.page);
			const js = source(editor.script);
			assert.ok(ts.includes('chromeAssets('), `${editor.name}: не использует chromeAssets()`);
			assert.ok(html.includes('{{AGY_UI_CSS_URI}}'), `${editor.name}: не подключает {{AGY_UI_CSS_URI}}`);
			assert.ok(html.includes('{{AGY_UI_ATTRS}}'), `${editor.name}: не задаёт {{AGY_UI_ATTRS}}`);
			assert.ok(html.includes('{{CHROME_CSS_URI}}'), `${editor.name}: не подключает {{CHROME_CSS_URI}}`);
			assert.ok(html.includes('{{CHROME_JS_URI}}'), `${editor.name}: не подключает {{CHROME_JS_URI}}`);
			assert.ok(html.includes('style-src {{CSP_SOURCE}};'), `${editor.name}: не использует строгий CSP style-src`);
			assert.ok(!html.includes("'unsafe-inline'"), `${editor.name}: содержит запрещённый 'unsafe-inline'`);
			assert.ok(!html.includes('<style'), `${editor.name}: содержит инлайн <style>`);
			assert.equal(/\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/.test(js), false, `${editor.name}: использует innerHTML`);
		}

		for (const editor of EDITORS) {
			const ts = source(editor.file);
			assert.ok(ts.includes('saveBarHtml()'), `${editor.name}: не использует saveBarHtml()`);
		}
	});

	test('редактор профиля использует CHROME_LABELS.json и строгий CSP', () => {
		const text = source(PROFILE_EDITOR);
		assert.ok(text.includes('CHROME_LABELS.json'), 'подпись JSON задана мимо каркаса');
		const html = source(PROFILE_PAGE);
		assert.ok(html.includes('Content-Security-Policy'), 'profile-editor.html must define CSP');
		assert.ok(html.includes('{{NONCE}}'), 'profile-editor.html must preserve script nonce');
	});

	test('панель сохранения одна на всех и подписи берутся из каркаса', () => {
		const chrome = source(CHROME);
		assert.ok(chrome.includes('id="saveButton"'), 'в каркасе нет кнопки сохранения');
		assert.ok(chrome.includes('id="cancelButton"'), 'в каркасе нет кнопки отмены');
		for (const editor of EDITORS) {
			const html = source(editor.page);
			assert.ok(
				!/>\s*(Сохранить|Отменить)\s*</.test(html),
				`${editor.name}: подписи сохранения заданы мимо каркаса`
			);
		}
		for (const editor of FILE_EDITORS) {
			const html = source(editor.page);
			assert.ok(html.includes('{{JSON_LABEL}}'), `${editor.name}: подпись JSON задана мимо каркаса`);
		}
	});

	test('удаление сущности живёт в списке, а не в панели действий', () => {
		for (const editor of EDITORS) {
			const html = source(editor.page);
			assert.ok(
				!html.includes('{{REMOVE_LABEL}}'),
				`${editor.name}: кнопка удаления вернулась в панель действий`
			);
		}
		assert.ok(source(CHROME_JS).includes('options.onRemove'), 'в каркасе нет крестика удаления в строке списка');
	});
});
