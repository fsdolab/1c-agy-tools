import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

interface QueryBuilderWebviewExports {
	MAX_SDBL_HIGHLIGHT_CHARS: number;
	highlightSdblHtml: (text: string) => string;
}

function readRepoFile(relPath: string): string {
	return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function loadSdblHighlighter(): QueryBuilderWebviewExports {
	return require(path.join(REPO_ROOT, 'resources', 'webview', 'query-builder.js')) as QueryBuilderWebviewExports;
}

test('bsl and sdbl TextMate grammars support embedded multiline queries in BSL strings', () => {
	const bsl = JSON.parse(readRepoFile('resources/bsl/syntaxes/bsl.tmLanguage.json')) as {
		repository: {
			'query-strings': { begin: string; end: string; patterns: Array<{ include?: string }> };
			strings: {
				patterns: Array<{
					name?: string;
					begin?: string;
					end?: string;
					patterns?: Array<{ include?: string }>;
				}>;
			};
		};
	};
	const sdbl = JSON.parse(readRepoFile('resources/bsl/syntaxes/sdbl.tmLanguage.json')) as {
		scopeName: string;
		repository: Record<string, { patterns: Array<{ name?: string; match?: string; include?: string }> }>;
	};

	assert.equal(sdbl.scopeName, 'source.sdbl');
	assert.ok(sdbl.repository.embedded, 'sdbl.tmLanguage.json must define #embedded repository for BSL strings');
	assert.ok(sdbl.repository['embedded-comments'], 'sdbl.tmLanguage.json must define #embedded-comments');
	assert.ok(sdbl.repository['embedded-strings'], 'sdbl.tmLanguage.json must define #embedded-strings');
	assert.ok(sdbl.repository['dcs-braces'], 'sdbl.tmLanguage.json must define #dcs-braces');

	const qStrings = bsl.repository['query-strings'];
	assert.ok(qStrings.patterns.some((p) => p.include === 'source.sdbl#embedded'));

	const stringsBlock = bsl.repository.strings;
	const embeddedRule = stringsBlock.patterns.find((p) => p.name === 'meta.embedded.block.sdbl');
	assert.ok(embeddedRule, 'bsl.tmLanguage.json #strings must contain meta.embedded.block.sdbl');
	assert.ok(embeddedRule.begin, 'meta.embedded.block.sdbl must have begin pattern');
	assert.ok(embeddedRule.patterns?.some((p) => p.include === 'source.sdbl#embedded'));

	// Simulate line-start matching on typical 1C multiline query preceded by comment divider `|///...`
	const beginRe = new RegExp(embeddedRule.begin.replace(/\(\?i:/g, '(?:'), 'i');
	assert.ok(beginRe.test('|ВЫБРАТЬ'), 'must match Cyrillic |ВЫБРАТЬ continuation line');
	assert.ok(beginRe.test('\t|  SELECT'), 'must match indented English |  SELECT continuation line');
	assert.ok(beginRe.test('|УНИЧТОЖИТЬ ВТ'), 'must match |УНИЧТОЖИТЬ continuation line');
	assert.equal(beginRe.test('|ВЫБРАТЬСЯ'), false, 'must not false-match identifier starting with ВЫБРАТЬ');
	assert.equal(beginRe.test('|Поле = "Выбрать"'), false, 'must not match non-query continuation line');
});

test('highlightSdblHtml tokenizes SDBL constructs, avoids dot-property false positives, and escapes HTML', () => {
	const { highlightSdblHtml, MAX_SDBL_HIGHLIGHT_CHARS } = loadSdblHighlighter();
	assert.equal(MAX_SDBL_HIGHLIGHT_CHARS, 80000);

	const query = [
		'ВЫБРАТЬ',
		'\tТ.Ссылка,',
		'\tТ.Количество,',
		'\tКОЛИЧЕСТВО(РАЗЛИЧНЫЕ Т.Поле) КАК Кол,',
		'\tЕСТЬNULL(Т.Сумма, 0) КАК Сумма,',
		'\t"<script>alert(1)</script>" КАК Зло,',
		'\t\'20260101\' КАК Дата',
		'ИЗ',
		'\tДокумент.Приход КАК Т',
		'ГДЕ',
		'\tТ.Организация = &Организация',
		'\tИ Т.Проведен = ИСТИНА',
		'\t{ГДЕ Т.Склад.* КАК Склад} // комментарий <tag>',
		'',
	].join('\n');

	const html = highlightSdblHtml(query);

	assert.ok(html.includes('<span class="sdbl-kw">ВЫБРАТЬ</span>'));
	assert.ok(html.includes('<span class="sdbl-kw">РАЗЛИЧНЫЕ</span>'));
	assert.ok(html.includes('<span class="sdbl-kw">ИЗ</span>'));
	assert.ok(html.includes('<span class="sdbl-kw">ГДЕ</span>'));
	assert.ok(html.includes('<span class="sdbl-fn">КОЛИЧЕСТВО</span>'));
	assert.ok(html.includes('<span class="sdbl-fn">ЕСТЬNULL</span>'));
	assert.ok(html.includes('<span class="sdbl-param">&amp;Организация</span>'));
	assert.ok(html.includes('<span class="sdbl-const">ИСТИНА</span>'));
	assert.ok(html.includes('<span class="sdbl-num">0</span>'));
	assert.ok(html.includes('<span class="sdbl-dcs">{</span>'));
	assert.ok(html.includes('<span class="sdbl-dcs">}</span>'));
	assert.ok(html.includes('<span class="sdbl-comment">// комментарий &lt;tag&gt;</span>'));
	assert.ok(html.includes('<span class="sdbl-str">"&lt;script&gt;alert(1)&lt;/script&gt;"</span>'));
	assert.ok(html.includes('<span class="sdbl-str">\'20260101\'</span>'));

	// Identifiers accessed after `.` must stay plain text
	assert.equal(html.includes('<span class="sdbl-kw">Ссылка</span>'), false);
	assert.equal(html.includes('<span class="sdbl-fn">Количество</span>'), false);

	// Unescaped raw <script> must never appear
	assert.equal(html.includes('<script>'), false);

	// Trailing newline keeps pre height synchronized with textarea
	assert.ok(html.endsWith('\n '), 'trailing newline must append padding space');
});

test('highlightSdblHtml highlights 500-line query quickly without regex backtracking', () => {
	const { highlightSdblHtml } = loadSdblHighlighter();
	const chunk = [
		'ВЫБРАТЬ',
		'\tТ.Ссылка КАК Ссылка,',
		'\tСУММА(Т.Сумма) КАК Сумма,',
		'\tЕСТЬNULL(Т.Количество, 0) КАК Количество',
		'ИЗ',
		'\tРегистрНакопления.ТоварыНаСкладах КАК Т',
		'ГДЕ',
		'\tТ.Период МЕЖДУ &ДатаНач И &ДатаКон // фильтр',
		'СГРУППИРОВАТЬ ПО',
		'\tТ.Ссылка;',
	].join('\n');
	const bigQuery = Array.from({ length: 50 }, () => chunk).join('\n\n');

	const started = performance.now();
	const html = highlightSdblHtml(bigQuery);
	const elapsedMs = performance.now() - started;

	assert.ok(html.length > bigQuery.length);
	assert.ok(elapsedMs < 100, `Expected 500-line SDBL highlight under 100 ms, got ${elapsedMs.toFixed(1)} ms`);
});

test('Query Builder and DCS webviews wire attachSdblHighlight with CSP-clean CSS and 80KB fallback', () => {
	const qbJs = readRepoFile('resources/webview/query-builder.js');
	const dcsJs = readRepoFile('resources/webview/dcs-editor.js');
	const qbCss = readRepoFile('resources/webview/query-builder.css');

	assert.ok(qbJs.includes("attachSdblHighlight(fullQueryText, { wrapClass: 'sdbl-wrap-full' })"));
	assert.ok(qbJs.includes("attachSdblHighlight(previewText, { wrapClass: 'sdbl-wrap-preview' })"));
	assert.ok(dcsJs.includes("window.attachSdblHighlight(queryTa, { wrapClass: 'sdbl-wrap-dcs' })"));
	assert.ok(qbJs.includes('text.length > MAX_SDBL_HIGHLIGHT_CHARS'));
	assert.ok(qbJs.includes("wrap.classList.add('is-plain')"));

	// Verify no inline style="..." inside the SDBL helper section
	const helperEndIdx = qbJs.indexOf('window.createQueryBuilderController');
	const helperSlice = qbJs.slice(0, helperEndIdx);
	assert.equal(/style\s*=/.test(helperSlice), false, 'SDBL helper must never emit inline style attributes');

	// Verify Light/Dark/High-Contrast CSS coverage for backdrop wrapper
	assert.ok(qbCss.includes('.sdbl-editor-wrap.is-plain > .sdbl-editor-input'));
	assert.ok(qbCss.includes('body.vscode-light .sdbl-kw'));
	assert.ok(qbCss.includes('body.vscode-high-contrast .sdbl-kw'));
	assert.ok(qbCss.includes('body.vscode-high-contrast .sdbl-editor-wrap'));
});
